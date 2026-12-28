import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startLocalAws } from './local-aws.mjs';

const none = { patient_intake: false, appointments: false, vitals: false, consultations: false, prescriptions: false, lab_reports: false, billing: false, email_notifications: false, pharmacy: false };
const all = { ...none, patient_intake: true, appointments: true, vitals: true, consultations: true, prescriptions: true, billing: true, pharmacy: true };
const DAY = 86400000;
let aws;
before(async () => { aws = await startLocalAws(); });
after(() => aws?.stop());
const api = '/api/control';
const onboard = (slug, extra = {}) => aws.call('POST', `${api}/onboarding`, { owner: { displayName: `${slug} group` }, slug, displayName: `${slug} clinic`,
  branchName: 'Main', modules: all, admin: { displayName: 'Asha Rao', username: 'asha', email: 'Asha@example.com' }, open: true, ...extra });
const clinic = async (slug) => (await aws.call('GET', `${api}/clinics/${slug}`)).body;
const staff = async (slug, name) => (await aws.call('GET', `${api}/clinics/${slug}/staff/${name}`)).body.staff;

test('one onboarding call creates the owner, clinic, features, admin login and opens it', async () => {
  const made = await onboard('sunrise');
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual([made.body.open, made.body.inviteProblem], [true, null]);
  const login = await aws.login('sunrise.asha');
  assert.equal(login.UserStatus, 'FORCE_CHANGE_PASSWORD');
  assert.equal(login.UserAttributes.find((item) => item.Name === 'email').Value, 'asha@example.com');
  const { clinics, customers } = (await aws.call('GET', `${api}/overview`)).body;
  assert.equal(customers[0].displayName, 'sunrise group');
  assert.deepEqual([clinics[0].active, clinics[0].activeAdmins, clinics[0].customerName, clinics[0].modules.pharmacy], [true, 1, 'sunrise group', true]);
  assert.equal((await onboard('sunrise')).body.code, 'slug_exists');
  const second = await onboard('sunrise-west', { owner: { id: made.body.customerId }, branchName: ' main ' });
  assert.equal(second.body.code, 'branch_exists');
  assert.equal((await onboard('sunrise-west', { owner: { id: made.body.customerId }, branchName: 'West' })).status, 201);
});

test('a taken login leaves a closed clinic to finish, never an open clinic without an admin', async () => {
  await aws.makeLogin('halfway.asha');
  const made = await onboard('halfway');
  assert.deepEqual([made.status, made.body.open, made.body.inviteProblem], [201, false, 'login_exists']);
  assert.equal((await clinic('halfway')).clinic.active, false);
});

test('onboarding refuses bad input and impossible features', async () => {
  for (const bad of [{ slug: 'Bad Name' }, { slug: 'admin' }, { modules: { ...none, pharmacy: true } }, { owner: {} }, { open: 'yes' },
    { admin: { displayName: 'A', username: 'asha', email: 'nope' } }, { extra: 1 }]) {
    assert.equal((await onboard('refused', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await aws.call('GET', `${api}/clinics/refused`)).status, 404);
});

test('pharmacy is its own switch; clinics saved before it existed keep their pharmacy', async () => {
  const { entitlements } = await clinic('sunrise');
  const off = await aws.call('PUT', `${api}/clinics/sunrise/modules`, { expectedVersion: entitlements.version, modules: { ...all, pharmacy: false } });
  assert.deepEqual([off.body.entitlements.modules.pharmacy, off.body.entitlements.modules.billing], [false, true]);
  assert.equal((await aws.call('PUT', `${api}/clinics/sunrise/modules`, { expectedVersion: 2, modules: { ...all, billing: false } })).status, 400);
  const row = await aws.get('auth', 'CLINIC#sunrise-west', 'ENTITLEMENTS');
  delete row.modules.M.pharmacy; await aws.put('auth', row);
  assert.equal((await clinic('sunrise-west')).entitlements.modules.pharmacy, true);
  const [latest] = (await aws.call('GET', `${api}/clinics/sunrise/activity`)).body.items;
  assert.deepEqual([latest.action, latest.changes.turnedOff, latest.byYou], ['modules.replaced', 'pharmacy', true]);
});

test('clinic and owner names can change; the web name and links stay', async () => {
  const before_ = (await clinic('sunrise-west')).clinic;
  const renamed = await aws.call('PATCH', `${api}/clinics/sunrise-west/details`, { expectedVersion: before_.version, displayName: 'Sunrise West', branchName: 'Westside' });
  assert.equal(renamed.status, 200);
  assert.equal((await aws.call('GET', `${api}/branches/sunrise-west`)).body.branch.branchName, 'Westside');
  assert.equal((await aws.call('PATCH', `${api}/clinics/sunrise-west/details`, { expectedVersion: before_.version, displayName: 'X', branchName: 'Y' })).body.code, 'version_conflict');
  assert.equal((await aws.call('PATCH', `${api}/clinics/sunrise-west/details`, { expectedVersion: renamed.body.clinic.version, displayName: 'X', branchName: 'MAIN' })).body.code, 'branch_exists');
  const owner = (await aws.call('GET', `${api}/customers?prefix=sunrise`)).body.items[0];
  const changed = await aws.call('PATCH', `${api}/customers/${owner.id}`, { expectedVersion: owner.version, displayName: 'Sunrise Health' });
  assert.equal(changed.body.customer.version, 2);
  assert.deepEqual((await aws.call('GET', `${api}/customers?prefix=sunrise`)).body.items.map((item) => item.displayName), ['Sunrise Health']);
  assert.equal((await aws.call('POST', `${api}/customers/${owner.id}`, { expectedVersion: 2, remove: true })).body.code, 'has_clinics');
});

test('people: invite, correct the email, reset, change role, switch off, remove for good', async () => {
  const path = `${api}/clinics/sunrise/staff`;
  assert.equal((await aws.call('POST', path, { username: 'ravi', email: 'wrong@example.com', displayName: 'Dr Ravi', role: 'doctor' })).status, 201);
  assert.deepEqual((await aws.call('POST', `${path}/ravi/email`, { email: 'Ravi@example.com' })).body, { resent: true });
  let { logins } = (await aws.call('GET', `${api}/clinics/sunrise/logins`)).body;
  assert.deepEqual([logins.ravi.status, logins.ravi.email], ['invited', 'ravi@example.com']);
  assert.deepEqual((await aws.call('POST', `${path}/ravi/resend-invite`, {})).body, { sent: true });
  await aws.setPassword('sunrise.ravi');
  assert.equal((await aws.call('POST', `${path}/ravi/resend-invite`, {})).body.code, 'already_set');
  assert.deepEqual((await aws.call('POST', `${path}/ravi/reset-password`, {})).body, { sent: true });
  ({ logins } = (await aws.call('GET', `${api}/clinics/sunrise/logins`)).body);
  assert.equal(logins.ravi.status, 'invited');
  let person = await staff('sunrise', 'ravi');
  person = (await aws.call('PATCH', `${path}/ravi`, { expectedVersion: person.version, displayName: 'Dr Ravi K', role: 'doctor', active: false })).body.staff;
  assert.equal(person.active, false);
  assert.equal((await aws.call('POST', `${path}/ravi/reset-password`, {})).body.code, 'access_off');
  const removed = await aws.call('POST', `${path}/ravi/remove`, { expectedVersion: person.version });
  assert.deepEqual([removed.body.staff.removed, removed.body.loginDeleted], [true, true]);
  assert.equal(await aws.login('sunrise.ravi'), null);
  assert.equal((await aws.call('PATCH', `${path}/ravi`, { expectedVersion: person.version + 1, displayName: 'Back', role: 'doctor', active: true })).status, 404);
  assert.equal((await aws.call('POST', path, { username: 'ravi', email: 'new@example.com', displayName: 'Another Ravi', role: 'doctor' })).body.code, 'staff_exists');
  assert.ok(!JSON.stringify((await aws.rows('auth')).filter((row) => /AUDIT|ACTIVITY/.test(row.pk.S))).includes('@example.com'), 'emails stay out of the log');
});

test('an open clinic never loses its last admin, even when two changes race', async () => {
  const path = `${api}/clinics/sunrise/staff`;
  const asha = await staff('sunrise', 'asha');
  assert.equal((await aws.call('POST', `${path}/asha/remove`, { expectedVersion: asha.version })).body.code, 'last_admin');
  assert.equal((await aws.call('PATCH', `${path}/asha`, { expectedVersion: asha.version, displayName: 'Asha', role: 'nurse', active: true })).body.code, 'last_admin');
  await aws.call('POST', path, { username: 'meena', email: 'meena@example.com', displayName: 'Meena', role: 'clinic_admin' });
  const meena = await staff('sunrise', 'meena');
  await Promise.all([aws.call('PATCH', `${path}/asha`, { expectedVersion: asha.version, displayName: 'Asha', role: 'nurse', active: true }),
    aws.call('PATCH', `${path}/meena`, { expectedVersion: meena.version, displayName: 'Meena', role: 'nurse', active: true })]);
  assert.ok((await aws.call('GET', `${api}/overview`)).body.clinics.find((item) => item.slug === 'sunrise').activeAdmins >= 1);
});

test('off-boarding pauses, waits 7 days, can be cancelled, and blocks other changes meanwhile', async () => {
  const { clinic: open } = await clinic('sunrise');
  const started = await aws.call('POST', `${api}/clinics/sunrise/offboarding`, { expectedVersion: open.version });
  assert.deepEqual([started.body.clinic.active, started.body.offboarding.status, started.body.offboarding.canDelete], [false, 'waiting', false]);
  assert.equal((await aws.call('POST', `${api}/clinics/sunrise/offboarding/delete`, { confirmSlug: 'sunrise' })).body.code, 'too_early');
  assert.equal((await aws.call('PATCH', `${api}/clinics/sunrise/state`, { expectedVersion: open.version + 1, active: true, adminUsername: 'asha' })).body.code, 'offboarding');
  assert.equal((await aws.call('POST', `${api}/clinics/sunrise/staff`, { username: 'new', email: 'n@example.com', displayName: 'N', role: 'nurse' })).body.code, 'offboarding');
  assert.equal((await aws.call('POST', `${api}/clinics/sunrise/offboarding/cancel`, {})).status, 200);
  const admin = (await aws.call('GET', `${api}/clinics/sunrise/staff`)).body.items.find((item) => item.active && item.role === 'clinic_admin');
  assert.equal((await aws.call('PATCH', `${api}/clinics/sunrise/state`, { expectedVersion: open.version + 1, active: true, adminUsername: admin.username })).status, 200);
});

test('permanent delete removes exactly one clinic and nothing of its neighbours', async () => {
  const S = (value) => ({ S: value });
  await onboard('city'); await onboard('city-north');
  for (const slug of ['city', 'city-north']) {
    for (const part of ['#PATIENTS', '#PATIENT#p1#HISTORY', '#BILL#b1', '#AUDIT', '#APPOINTMENTS#2026-12-28', '#CONFIG']) {
      for (let i = 0; i < 9; i += 1) await aws.put('clinical', { pk: S(`CLINIC#${slug}${part}`), sk: S(`ROW#${i}`), secret: S('patient data') });
    }
    await aws.logo(`clinics/${slug}/logo.png`);
  }
  await aws.makeLogin('shared-login'); await aws.setPassword('shared-login');
  assert.equal((await aws.call('POST', `${api}/clinics/city/staff`, { username: 'shared', cognitoUsername: 'shared-login', displayName: 'Shared', role: 'nurse' })).status, 201);
  // The function refuses on its own, whoever calls it.
  await aws.worker('city'); assert.match(aws.state.workerError.message, /not ready/);
  await aws.call('POST', `${api}/clinics/city/offboarding`, { expectedVersion: (await clinic('city')).clinic.version });
  await aws.worker('city'); assert.match(aws.state.workerError.message, /not ready/);
  assert.equal((await aws.rows('clinical')).length, 108);

  aws.state.now = new Date(Date.now() + 7 * DAY + 60000);
  assert.equal((await aws.call('POST', `${api}/clinics/city/offboarding/delete`, { confirmSlug: 'city-north' })).body.code, 'confirm');
  aws.state.failDeletion = true;
  assert.equal((await aws.call('POST', `${api}/clinics/city/offboarding/delete`, { confirmSlug: 'city' })).body.code, 'delete_failed');
  assert.deepEqual((({ status, canDelete }) => [status, canDelete])((await clinic('city')).offboarding), ['failed', true]);
  aws.state.failDeletion = false; aws.state.workerError = null;
  assert.equal((await aws.call('POST', `${api}/clinics/city/offboarding/delete`, { confirmSlug: 'city' })).status, 202);
  await aws.state.pending;
  assert.equal(aws.state.workerError, null);
  assert.deepEqual(aws.state.result, { records: 54, files: 1, logins: 1, sharedLogins: 1 });

  const left = await aws.rows('clinical');
  assert.equal(left.length, 54); assert.ok(left.every((row) => row.pk.S.startsWith('CLINIC#city-north#')));
  assert.deepEqual(await aws.logos(), ['clinics/city-north/logo.png']);
  assert.equal(await aws.login('city.asha'), null);
  assert.ok(await aws.login('shared-login')); assert.ok(await aws.login('city-north.asha'));
  assert.ok(!(await aws.rows('auth')).some((row) => row.pk.S === 'CLINIC#city' || (row.sk.S === 'SLUG#city' && row.pk.S !== 'CONTROL#DELETED')));
  assert.equal((await aws.call('GET', `${api}/clinics/city`)).status, 404);
  const view = (await aws.call('GET', `${api}/overview`)).body;
  assert.deepEqual(view.deleted.map((item) => item.slug), ['city']);
  assert.equal(view.clinics.find((item) => item.slug === 'city-north').active, true);
  assert.equal((await onboard('city')).body.code, 'slug_exists', 'a deleted web name is never reused');
  const feed = (await aws.call('GET', `${api}/activity`)).body.items;
  const gone = feed.find((item) => item.action === 'clinic.deleted');
  assert.deepEqual([gone.target, gone.byYou, gone.changes.records], ['city', false, 54]);
  const owner = view.customers.find((item) => item.displayName === 'city group');
  assert.equal((await aws.call('POST', `${api}/customers/${owner.id}`, { expectedVersion: 1, remove: true })).status, 200);
  aws.state.now = null;
});

test('a delete that dies can be pressed again after it has clearly stopped', async () => {
  await onboard('stuck');
  await aws.call('POST', `${api}/clinics/stuck/offboarding`, { expectedVersion: 2 });
  aws.state.now = new Date(Date.now() + 8 * DAY); aws.state.holdDeletion = true;
  assert.equal((await aws.call('POST', `${api}/clinics/stuck/offboarding/delete`, { confirmSlug: 'stuck' })).status, 202);
  assert.equal((await aws.call('POST', `${api}/clinics/stuck/offboarding/delete`, { confirmSlug: 'stuck' })).body.code, 'too_early');
  assert.equal((await aws.call('POST', `${api}/clinics/stuck/offboarding/cancel`, {})).body.code, 'deleting');
  // Halfway through, the overview still loads and shows the clinic as leaving.
  await aws.dynamo.send(new aws.DeleteItemCommand({ TableName: 'auth', Key: { pk: { S: 'CLINIC#stuck' }, sk: { S: 'ENTITLEMENTS' } } }));
  const midway = await aws.call('GET', `${api}/overview`);
  assert.deepEqual([midway.status, midway.body.clinics.find((item) => item.slug === 'stuck').offboarding.status], [200, 'deleting']);
  aws.state.holdDeletion = false; aws.state.now = new Date(Date.now() + 8 * DAY + 21 * 60000);
  assert.equal((await aws.call('POST', `${api}/clinics/stuck/offboarding/delete`, { confirmSlug: 'stuck' })).status, 202);
  await aws.state.pending;
  assert.equal((await aws.call('GET', `${api}/clinics/stuck`)).status, 404);
  aws.state.now = null;
});

test('many clinics and long history page correctly; strangers get nothing', async () => {
  for (let i = 0; i < 23; i += 1) await onboard(`many-${String(i).padStart(2, '0')}`);
  const view = (await aws.call('GET', `${api}/overview`)).body;
  assert.ok(view.clinics.length >= 26);
  let people = []; let cursor = null;
  do { const page = (await aws.call('GET', `${api}/people${cursor ? `?cursor=${cursor}` : ''}`)).body; people.push(...page.items); cursor = page.nextCursor; } while (cursor);
  assert.equal(people.filter((person) => person.clinicSlug.startsWith('many-')).length, 23);
  const ids = new Set(); cursor = null; let last = '9999';
  do { const page = (await aws.call('GET', `${api}/activity${cursor ? `?cursor=${cursor}` : ''}`)).body;
    for (const item of page.items) { assert.ok(item.at <= last); last = item.at; assert.ok(!ids.has(item.id)); ids.add(item.id); } cursor = page.nextCursor; } while (cursor);
  assert.ok(ids.size > 75);
  for (const path of ['overview', 'people', 'activity', 'clinics/sunrise', 'clinics/sunrise/logins']) assert.equal((await aws.call('GET', `${api}/${path}`, undefined, 'stranger')).status, 403);
  assert.equal((await aws.call('GET', `${api}/activity`, undefined, 'operator-2')).body.items[0].byYou, false);
});
