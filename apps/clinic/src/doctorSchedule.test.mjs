import assert from 'node:assert/strict';
import test from 'node:test';
import { doctorDaySlots } from './scheduleGrid.ts';
import { slotsFor } from './clinicHours.ts';

const TIMES = slotsFor({ sessions: [{ openMinute: 570, closeMinute: 1110 }], closedWeekdays: [], revision: 0 }, '2026-10-13');

const visit = (appointmentId, startAt) => ({
  appointmentId, clinicDate: '2026-10-13', patientId: `patient-${appointmentId}`,
  patientName: `Synthetic ${appointmentId}`, doctorId: 'doctor-1', doctorName: 'Dr Synthetic',
  startAt, appointmentStatus: 'booked', encounterStatus: 'draft',
});

test('doctor day cards use the clinic hours without inventing appointments', () => {
  assert.equal(TIMES.length, 18);
  assert.equal(TIMES[0], '09:30');
  assert.equal(TIMES.at(-1), '18:00');
  const planned = doctorDaySlots([visit('a', '2026-10-13T09:30:00+05:30')], TIMES);
  assert.deepEqual(planned.slots[0].visits.map((item) => item.appointmentId), ['a']);
  assert.equal(planned.slots[1].visits.length, 0);
  assert.deepEqual(planned.outside, []);
});

test('all recorded visits remain visible, including duplicate or off-hours times', () => {
  const planned = doctorDaySlots([
    visit('a', '2026-10-13T04:00:00Z'), visit('b', '2026-10-13T09:30:00+05:30'),
    visit('c', '2026-10-13T18:30:00+05:30'),
  ], TIMES);
  assert.deepEqual(planned.slots[0].visits.map((item) => item.appointmentId), ['a', 'b']);
  assert.deepEqual(planned.outside.map((item) => item.appointmentId), ['c']);
});
