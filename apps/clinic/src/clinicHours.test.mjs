import test from 'node:test';
import assert from 'node:assert/strict';
import { clockLabel, hoursLabel, hoursProblem, slotsFor } from './clinicHours.ts';
const hours = { sessions: [{ openMinute: 600, closeMinute: 780 }, { openMinute: 1020, closeMinute: 1440 }], closedWeekdays: [0], revision: 1 };
test('slots follow both sessions, skip the break and the weekly holiday', () => {
  const monday = slotsFor(hours, '2026-12-28');
  assert.deepEqual(monday.slice(0, 7), ['10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '17:00']);
  assert.equal(monday.at(-1), '23:30');
  assert.deepEqual(slotsFor(hours, '2026-12-27'), []);
  assert.deepEqual(slotsFor(null, '2026-12-28'), []);
});
test('labels are plain and overlapping sessions are refused', () => {
  assert.equal(clockLabel(720), '12:00 pm'); assert.equal(clockLabel(0), '12:00 am'); assert.equal(clockLabel(1440), '12:00 midnight');
  assert.equal(hoursLabel(hours), '10:00 am to 1:00 pm and 5:00 pm to 12:00 midnight. Closed on Sunday');
  assert.equal(hoursProblem(hours.sessions), '');
  assert.notEqual(hoursProblem([{ openMinute: 600, closeMinute: 780 }, { openMinute: 750, closeMinute: 900 }]), '');
  assert.notEqual(hoursProblem([{ openMinute: 600, closeMinute: 600 }]), '');
});
