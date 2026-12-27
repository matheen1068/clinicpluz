import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPatientCopy } from './patientCopy.ts';

const at = '2026-12-27T19:20:00.000Z';
const encounter = { appointmentId: 'a1', clinicDate: '2026-12-28', status: 'finalized', revision: 3, vitals: null, finalizedAt: at,
  patient: { id: 'p1', fullName: 'Demo', ageYears: 34, sex: 'male', allergies: ['Latex'] }, doctor: { id: 'd1', displayName: 'Dr Demo' }, clinic: { slug: 'goodwell', displayName: 'Goodwell' } };
const detail = (pharmacyDisposition) => ({ episode: { pharmacyDisposition }, receipt: { id: 'r1', appointmentId: 'a1', clinicDate: '2026-12-28', patient: { id: 'p1', fullName: 'Demo' } } });
async function withApi(routes, run) {
  const original = globalThis.fetch; const calls = [];
  globalThis.fetch = async (url) => { const key = String(url).split('/consultations/')[1]; calls.push(key); const [status, body] = routes[key];
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }); };
  try { await run(calls); } finally { globalThis.fetch = original; }
}

test('a visit without medicines never asks for a prescription', () => withApi({ read: [200, { encounter }] }, async (calls) => {
  const copy = await loadPatientCopy('goodwell', detail('not_required'), 'csrf');
  assert.equal(copy.prescription, null); assert.deepEqual(copy.encounter.patient.allergies, ['Latex']); assert.deepEqual(calls, ['read']);
}));
test('a prescription that cannot be loaded stops the copy instead of being left out', () => withApi({
  read: [200, { encounter }], 'prescriptions/read': [404, { error: 'x' }] }, async () => {
  await assert.rejects(loadPatientCopy('goodwell', detail('closed'), 'csrf'));
}));
test('a visit that is not finished or belongs to someone else is refused', async () => {
  await withApi({ read: [200, { encounter: { ...encounter, status: 'draft', finalizedAt: null } }] }, () => assert.rejects(loadPatientCopy('goodwell', detail('not_required'), 'csrf')));
  await withApi({ read: [200, { encounter: { ...encounter, patient: { ...encounter.patient, id: 'p2' } } }] }, () => assert.rejects(loadPatientCopy('goodwell', detail('not_required'), 'csrf')));
});
