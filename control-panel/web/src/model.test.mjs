import test from 'node:test';
import assert from 'node:assert/strict';
import { MODULES, activityText, daysLeft, doorState, featureNames, isOn, needsYou, noModules, setFeature, statusText, suggestUsername, validWebName, webName } from './model.ts';

const on = (...ids) => ids.reduce((saved, id) => setFeature(saved, id, true), noModules());
const clinic = (extra = {}) => ({ slug: 'a', displayName: 'A', active: true, activeAdmins: 1, modules: on('desk'), offboarding: null, ...extra });
const leaving = (extra = {}) => ({ status: 'waiting', requestedAt: '', deleteAfter: new Date(Date.now() + 2.5 * 86400000).toISOString(), version: 1, canDelete: false, ...extra });

test('features bring what they need and take what relies on them, leaving other settings alone', () => {
  assert.deepEqual(featureNames(on('pharmacy')), ['Front desk', 'Doctor visits', 'Billing', 'Pharmacy']);
  const saved = { ...on('pharmacy'), email_notifications: true };
  assert.deepEqual(featureNames(setFeature(saved, 'billing', false)), ['Front desk', 'Doctor visits']);
  const empty = setFeature(saved, 'desk', false);
  assert.deepEqual(MODULES.filter((name) => empty[name]), ['email_notifications']);
  assert.equal(isOn({ ...noModules(), consultations: true }, 'visits'), false);
  assert.equal(setFeature({ ...noModules(), consultations: true, patient_intake: true }, 'desk', false).consultations, false);
});
test('a door says what is true about the clinic', () => {
  assert.equal(doorState(clinic()), 'open'); assert.equal(doorState(clinic({ active: false })), 'closed');
  assert.equal(doorState(clinic({ active: false, activeAdmins: 0 })), 'setup'); assert.equal(doorState(clinic({ active: false, offboarding: leaving() })), 'leaving');
  assert.equal(statusText(clinic({ offboarding: leaving() })), 'Leaving, 3 days left'); assert.equal(daysLeft(leaving({ deleteAfter: '2020-01-01' })), 0);
  assert.equal(needsYou(clinic({ offboarding: leaving() })), null); assert.match(needsYou(clinic({ offboarding: leaving({ canDelete: true }) })), /over/);
  assert.equal(statusText(clinic({ offboarding: leaving({ status: 'deleting' }) })), 'Deleting');
});
test('names become safe web names and usernames', () => {
  assert.equal(webName(' Dr. Śrīnivāsan & Sons Clinic! '), 'dr-srinivasan-sons-clinic'); assert.equal(suggestUsername('Dr Ravi Kumar'), 'ravi'); assert.equal(suggestUsername('K Anand'), 'kanand'); assert.equal(suggestUsername('Jo'), '');
  assert.ok(validWebName('city-north')); for (const bad of ['', '-a', 'A', 'admin', 'a b', 'x'.repeat(64)]) assert.ok(!validWebName(bad), bad);
});
test('activity reads as a sentence', () => {
  const say = (action, changes) => activityText({ action, target: 'ravi', changes });
  assert.equal(say('staff.updated', { name: 'Ravi', role: 'doctor', wasRole: 'nurse', active: true, wasActive: true }), 'changed Ravi from nurse to doctor');
  assert.equal(say('modules.replaced', { turnedOn: 'consultations,vitals,prescriptions', turnedOff: '' }), 'turned on doctor visits');
  assert.equal(activityText({ action: 'clinic.state_changed', target: 'a', changes: { active: true } }, 'Goodwell'), 'opened Goodwell');
  assert.equal(say('clinic.deleted', { name: 'City', records: 1200, logins: 3 }), 'permanently deleted City: 1,200 records and 3 logins');
});
