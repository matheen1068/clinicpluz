import { validClinicSlug } from './tenant.ts';

export interface ClinicSession { openMinute: number; closeMinute: number }
export interface ClinicHours { sessions: ClinicSession[]; closedWeekdays: number[]; revision: number }
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export class ClinicHoursError extends Error {
  readonly status: number | null;
  constructor(status: number | null, message: string) { super(message); this.name = 'ClinicHoursError'; this.status = status; }
}
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const minute = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1440 && value % 30 === 0;

export function clock(value: number): string {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}
export function clockLabel(value: number): string {
  const hour = Math.floor(value / 60) % 24;
  return value === 1440 ? '12:00 midnight' : `${hour % 12 || 12}:${String(value % 60).padStart(2, '0')} ${hour < 12 ? 'am' : 'pm'}`;
}
/** "17:00" as "5:00 pm". */
export function slotLabel(slot: string): string {
  const [hour, part] = slot.split(':').map(Number);
  return clockLabel(hour * 60 + part);
}
export function hoursLabel(hours: ClinicHours): string {
  const open = hours.sessions.map((row) => `${clockLabel(row.openMinute)} to ${clockLabel(row.closeMinute)}`).join(' and ');
  return `${open}${hours.closedWeekdays.length ? `. Closed on ${hours.closedWeekdays.map((day) => WEEKDAYS[day]).join(', ')}` : ', every day'}`;
}
export function closedOn(hours: ClinicHours, date: string): boolean {
  return hours.closedWeekdays.includes(new Date(`${date}T00:00:00Z`).getUTCDay());
}
/** Half-hour start times on that date; none on a weekly holiday. */
export function slotsFor(hours: ClinicHours | null, date: string): string[] {
  if (!hours || closedOn(hours, date)) return [];
  return hours.sessions.flatMap(({ openMinute, closeMinute }) =>
    Array.from({ length: (closeMinute - openMinute) / 30 }, (_, index) => clock(openMinute + index * 30)));
}
export function hoursProblem(sessions: ClinicSession[]): string {
  if (sessions.some((row) => row.openMinute >= row.closeMinute)) return 'Closing time must be after opening time.';
  if (sessions.length === 2 && sessions[1].openMinute < sessions[0].closeMinute) return 'The second session must start after the first one ends.';
  return '';
}
function parse(value: unknown): ClinicHours | null {
  if (!record(value) || !('hours' in value)) throw new ClinicHoursError(null, 'Invalid clinic hours response');
  const hours = value.hours;
  if (hours === null) return null;
  if (!record(hours) || !Array.isArray(hours.sessions) || hours.sessions.length < 1 || hours.sessions.length > 2 ||
      !hours.sessions.every((row) => record(row) && minute(row.openMinute) && minute(row.closeMinute) && row.openMinute < row.closeMinute) ||
      !Array.isArray(hours.closedWeekdays) || !hours.closedWeekdays.every((day) => Number.isInteger(day) && day >= 0 && day <= 6) ||
      !Number.isSafeInteger(hours.revision)) throw new ClinicHoursError(null, 'Invalid clinic hours response');
  return hours as unknown as ClinicHours;
}
async function request(slug: string, init: RequestInit): Promise<ClinicHours | null> {
  if (!validClinicSlug(slug)) throw new ClinicHoursError(null, 'Invalid clinic');
  let response: Response;
  try {
    response = await fetch(`/api/workflow/clinics/${slug}/hours`, { ...init, credentials: 'include', cache: 'no-store', mode: 'same-origin', redirect: 'error',
      signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000), headers: { Accept: 'application/json', ...init.headers } });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ClinicHoursError(null, 'Clinic hours unavailable');
  }
  const json = response.headers.get('content-type')?.toLowerCase().startsWith('application/json') ?? false;
  if (!response.ok) throw new ClinicHoursError(json ? response.status : null, 'Clinic hours request failed');
  return parse(json ? await response.json().catch(() => null) : null);
}
export async function getClinicHours(slug: string, signal?: AbortSignal): Promise<ClinicHours | null> { return request(slug, { signal }); }
export async function saveClinicHours(slug: string, hours: ClinicHours, csrfToken: string): Promise<ClinicHours> {
  const saved = await request(slug, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
    body: JSON.stringify({ expectedRevision: hours.revision, sessions: hours.sessions, closedWeekdays: hours.closedWeekdays }) });
  if (!saved) throw new ClinicHoursError(null, 'Invalid clinic hours response');
  return saved;
}
