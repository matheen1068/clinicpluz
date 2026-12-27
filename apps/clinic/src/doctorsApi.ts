import { validClinicSlug } from './tenant.ts';

export interface DoctorDetails { qualifications: string; specialization: string; registrationNumber: string; registrationCouncil: string }
export interface ClinicDoctor extends DoctorDetails { id: string; displayName: string; active: boolean; linked: boolean; detailsRevision: number }
export const DETAIL_LIMITS: Record<keyof DoctorDetails, number> = { qualifications: 120, specialization: 80, registrationNumber: 40, registrationCouncil: 80 };
export const DETAIL_FIELDS = Object.keys(DETAIL_LIMITS) as (keyof DoctorDetails)[];

export class DoctorsApiError extends Error {
  readonly status: number | null;
  constructor(status: number | null, message: string) { super(message); this.name = 'DoctorsApiError'; this.status = status; }
}
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function detailsProblem(details: DoctorDetails): string {
  for (const field of DETAIL_FIELDS) {
    if (details[field].trim().length > DETAIL_LIMITS[field]) return `Keep each field short (up to ${DETAIL_LIMITS[field]} characters here).`;
    if (!/^[A-Za-z0-9 .,()&/'+-]*$/.test(details[field].trim())) return "Use English letters, numbers and . , ( ) & / ' + - only.";
  }
  return '';
}
function parseDoctor(value: unknown): ClinicDoctor {
  if (!record(value) || typeof value.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value.id) || typeof value.displayName !== 'string' || !value.displayName.trim() ||
      typeof value.active !== 'boolean' || typeof value.linked !== 'boolean' || !Number.isSafeInteger(value.detailsRevision) ||
      DETAIL_FIELDS.some((field) => typeof value[field] !== 'string')) throw new DoctorsApiError(null, 'Invalid doctor response');
  return value as unknown as ClinicDoctor;
}
async function request(slug: string, endpoint: 'details' | 'add', init: RequestInit): Promise<Record<string, unknown>> {
  if (!validClinicSlug(slug)) throw new DoctorsApiError(null, 'Invalid clinic');
  let response: Response;
  try {
    response = await fetch(`/api/workflow/clinics/${slug}/doctors/${endpoint}`, { ...init, credentials: 'include', cache: 'no-store', mode: 'same-origin', redirect: 'error',
      signal: init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000), headers: { Accept: 'application/json', ...init.headers } });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new DoctorsApiError(null, 'Doctor service unavailable');
  }
  const json = response.headers.get('content-type')?.toLowerCase().startsWith('application/json') ?? false;
  if (!response.ok) throw new DoctorsApiError(json ? response.status : null, 'Doctor request failed');
  const value: unknown = json ? await response.json().catch(() => null) : null;
  if (!record(value)) throw new DoctorsApiError(null, 'Invalid doctor response');
  return value;
}
const post = (csrfToken: string, body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken }, body: JSON.stringify(body) });

export async function listClinicDoctors(slug: string, signal?: AbortSignal): Promise<ClinicDoctor[]> {
  const value = await request(slug, 'details', { signal });
  if (!Array.isArray(value.items)) throw new DoctorsApiError(null, 'Invalid doctor response');
  return value.items.map(parseDoctor);
}
export async function saveDoctorDetails(slug: string, doctor: ClinicDoctor, details: DoctorDetails, csrfToken: string): Promise<ClinicDoctor> {
  const fields = Object.fromEntries(DETAIL_FIELDS.map((field) => [field, details[field].trim()]));
  return parseDoctor((await request(slug, 'details', post(csrfToken, { doctorId: doctor.id, expectedRevision: doctor.detailsRevision, ...fields }))).doctor);
}
export async function addClinicDoctor(slug: string, username: string, csrfToken: string): Promise<ClinicDoctor> {
  return parseDoctor((await request(slug, 'add', post(csrfToken, { username: username.trim().toLowerCase() }))).doctor);
}
