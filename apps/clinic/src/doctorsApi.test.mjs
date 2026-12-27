import test from 'node:test';
import assert from 'node:assert/strict';
import { detailsProblem, saveDoctorDetails } from './doctorsApi.ts';
const details = { qualifications: ' MBBS, MD (General Medicine) ', specialization: '', registrationNumber: 'TNMC/123', registrationCouncil: '' };
test('doctor details allow normal degrees and refuse markup or long text', () => {
  assert.equal(detailsProblem(details), '');
  assert.notEqual(detailsProblem({ ...details, qualifications: '<b>' }), '');
  assert.notEqual(detailsProblem({ ...details, registrationNumber: '1'.repeat(41) }), '');
});
test('saving sends trimmed fields with the revision the admin saw', async () => {
  const original = globalThis.fetch; let seen;
  const doctor = { id: 'd1', displayName: 'Dr Demo', active: true, linked: true, detailsRevision: 2, qualifications: '', specialization: '', registrationNumber: '', registrationCouncil: '' };
  globalThis.fetch = async (url, init) => { seen = [url, JSON.parse(init.body)]; return new Response(JSON.stringify({ doctor: { ...doctor, detailsRevision: 3 } }), { headers: { 'content-type': 'application/json' } }); };
  try { assert.equal((await saveDoctorDetails('goodwell', doctor, details, 'csrf')).detailsRevision, 3); } finally { globalThis.fetch = original; }
  assert.equal(seen[0], '/api/workflow/clinics/goodwell/doctors/details');
  assert.deepEqual(seen[1], { doctorId: 'd1', expectedRevision: 2, ...details, qualifications: 'MBBS, MD (General Medicine)' });
});
