import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { EMPTY_NOTE, medicationForDisplay, parseFollowUp, parseMedications, parseNote, parseVitals, readyToFinalize,
  type Encounter } from './consultation.ts';
import { historyIdFor, validHistoryId, type HistoryEntry } from './history.ts';
import { renderPrescriptionPdf, UnsupportedPrescriptionText } from './prescription-pdf.ts';
import { handleBilling } from './billing-routes.ts';
import type { BillingStore } from './billing.ts';
import { clinicForPrint, defaultProfile, parseLogoBytes, parseLogoUpload, profileFields, profileForClient,
  type ClinicProfile, type LogoContentType, type LogoUpload } from './profile.ts';

export type Role = 'clinic_admin' | 'doctor' | 'receptionist' | 'nurse' | 'lab_tech' | 'billing' | 'pharmacist';
export type Sex = 'female' | 'male' | 'other' | 'undisclosed';
export type Source = 'phone' | 'walk_in';
export type AppointmentStatus = 'booked' | 'checked_in';
export interface Session { clinicSlug: string; username: string; sub: string; csrfToken: string; expiresAt: number }
export interface Clinic { slug: string; active: boolean; displayName?: string }
export interface Membership { clinicSlug: string; username: string; cognitoUsername: string; sub: string; role: Role; active: boolean; displayName?: string }
export interface Entitlements { clinicSlug: string; patient_intake: boolean; appointments: boolean; consultations: boolean; billing?: boolean;
  /** Control Panel switch. Missing on clinics saved before it existed, which keep their pharmacy. */
  pharmacy?: boolean }
/** Printed under the doctor's name. Empty fields are left out, never guessed. */
export interface DoctorDetails { qualifications: string; specialization: string; registrationNumber: string; registrationCouncil: string }
export interface Doctor extends Partial<DoctorDetails> { id: string; displayName: string; active: boolean; staffSub?: string; detailsRevision?: number }
export interface MedicineCatalogItem { id: string; name: string; strength: string; active: boolean; favorite: boolean }
export interface ClinicSession { openMinute: number; closeMinute: number }
/** openMinute/closeMinute span the whole day; sessions, when present, are the bookable parts of it. */
export interface Schedule { timezone: string; openMinute: number; closeMinute: number; slotMinutes: number;
  sessions?: ClinicSession[]; closedWeekdays?: number[]; revision?: number }
export interface Patient {
  id: string; fullName: string; phone: string; ageYears: number; sex: Sex;
  email: string | null; contactPatientId: string | null; registeredAt: string;
  /** undefined/null = not recorded; [] = recorded as no known allergies. */
  allergies?: string[] | null;
}
export interface Appointment {
  id: string; patientId: string; patientName: string; doctorId: string; doctorName: string;
  startAt: string; startUtc: string; clinicDate: string; source: Source; status: AppointmentStatus;
  createdAt: string; createdBySub: string;
}
export interface AuthStore {
  getSession(hash: string): Promise<Session | null>;
  getClinic(slug: string): Promise<Clinic | null>;
  getMembership(slug: string, username: string): Promise<Membership | null>;
  getEntitlements(slug: string): Promise<Entitlements | null>;
  getProfileAccess(slug: string): Promise<{ editRoles: Role[]; version: number } | null>;
}
export interface StaffIdentity { isActive(cognitoUsername: string, sub: string): Promise<boolean> }
export interface WorkflowStore {
  getClinicProfile(slug: string): Promise<ClinicProfile | null>;
  saveClinicProfile(slug: string, profile: ClinicProfile, expectedRevision: number,
    actorSub: string, at: string, action: 'profile.updated' | 'profile.logo_added' | 'profile.logo_removed'):
    Promise<boolean>;
  getSchedule(slug: string): Promise<Schedule | null>;
  /** Fails when the saved hours are no longer at expectedRevision (0 = never saved from the app). */
  saveSchedule(slug: string, schedule: Schedule, expectedRevision: number, actorSub: string, at: string): Promise<boolean>;
  listDoctors(slug: string): Promise<Doctor[]>;
  listMedicines(slug: string): Promise<MedicineCatalogItem[]>;
  getDoctor(slug: string, id: string): Promise<Doctor | null>;
  createDoctor(slug: string, doctor: Doctor, actorSub: string, at: string): Promise<boolean>;
  saveDoctorDetails(slug: string, id: string, details: DoctorDetails, expectedRevision: number,
    actorSub: string, at: string): Promise<boolean>;
  searchPatients(slug: string, kind: 'name' | 'phone', prefix: string): Promise<Patient[]>;
  getPatient(slug: string, id: string): Promise<Patient | null>;
  createPatient(slug: string, patient: Patient, nameKey: string, phoneKey: string, actorSub: string,
    contact: Pick<Patient, 'id' | 'phone'> | null): Promise<void>;
  /** Replaces the list only if it still equals what the caller saw (null = never recorded). */
  updatePatientAllergies(slug: string, patient: Patient, allergies: string[], nameKey: string, phoneKey: string,
    actorSub: string, at: string): Promise<boolean>;
  listAppointments(slug: string, clinicDate: string): Promise<Appointment[]>;
  createAppointment(slug: string, appointment: Appointment): Promise<boolean>;
  getEncounter(slug: string, clinicDate: string, appointmentId: string): Promise<Encounter | null>;
  listPatientHistory(slug: string, patientId: string, before: string, limit: number): Promise<HistoryEntry[]>;
  getHistoryEntry(slug: string, patientId: string, historyId: string): Promise<HistoryEntry | null>;
  listEncounterStatuses(slug: string, clinicDate: string): Promise<Map<string, 'draft' | 'finalized'>>;
  saveEncounter(slug: string, appointment: Appointment, encounter: Encounter,
    expectedRevision: number, actorSub: string, action: 'vitals.saved' | 'draft.saved' | 'encounter.finalized',
    assignedDoctorSub?: string): Promise<boolean>;
  claimPrescriptionEmail(slug: string, appointmentId: string, revision: number,
    recipientHash: string, actorSub: string, at: string,
    context: { clinicDate: string; patientId: string; doctorId: string; storedEmail: string }):
    Promise<'claimed' | 'pending' | 'accepted' | 'unknown' | 'recipient_changed' | 'stored_email_changed'>;
  markPrescriptionEmail(slug: string, appointmentId: string, revision: number,
    status: 'accepted' | 'unknown', at: string, messageId?: string): Promise<void>;
}
export interface HttpInput {
  method: string; path: string; queryString?: string; headers: Record<string, string | undefined>;
  cookies?: string[]; body?: string; isBase64Encoded?: boolean;
}
export interface HttpResult { statusCode: number; headers: Record<string, string>; body: string; isBase64Encoded?: boolean }
export interface LogoStore {
  preparePending(slug: string, contentType: LogoContentType): Promise<{
    uploadId: string; url: string; fields: Record<string, string> }>;
  readPending(slug: string, uploadId: string, contentType: LogoContentType): Promise<Uint8Array | null>;
  removePending(slug: string, uploadId: string, contentType: LogoContentType): Promise<void>;
  put(slug: string, upload: LogoUpload): Promise<string>;
  get(slug: string, logo: NonNullable<ClinicProfile['logo']>): Promise<{ bytes: Uint8Array; contentType: LogoContentType }>;
  removeStaged(key: string): Promise<void>;
}
export interface PrescriptionEmailConfig {
  allowedRecipient: string;
  send(to: string, pdf: Uint8Array): Promise<string>;
}
export interface Config { publicOrigin: string; edgeKey: string; now?: () => Date; prescriptionEmail?: PrescriptionEmailConfig }

const ROLES = new Set<Role>(['clinic_admin', 'doctor', 'receptionist', 'nurse', 'lab_tech', 'billing', 'pharmacist']);
const PRESCRIPTION_ROLES = new Set<Role>(['clinic_admin', 'receptionist', 'pharmacist']);
const PRESCRIPTION_EMAIL_ROLES = new Set<Role>(['clinic_admin', 'receptionist']);
const DEFAULT_PROFILE_EDIT_ROLES = new Set<Role>(['clinic_admin', 'receptionist', 'doctor']);

function emailFailureMetadata(error: unknown): { name: string; httpStatusCode?: number; requestId?: string } {
  if (!error || typeof error !== 'object') return { name: 'UnknownError' };
  const candidate = error as { name?: unknown; $metadata?: { httpStatusCode?: unknown; requestId?: unknown } };
  const name = typeof candidate.name === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(candidate.name)
    ? candidate.name : 'UnknownError';
  const httpStatusCode = typeof candidate.$metadata?.httpStatusCode === 'number'
    ? candidate.$metadata.httpStatusCode : undefined;
  const requestId = typeof candidate.$metadata?.requestId === 'string' &&
    /^[A-Za-z0-9-]{1,128}$/.test(candidate.$metadata.requestId)
    ? candidate.$metadata.requestId : undefined;
  return { name, ...(httpStatusCode ? { httpStatusCode } : {}), ...(requestId ? { requestId } : {}) };
}
const VIEW_ROLES = new Set<Role>(['clinic_admin', 'receptionist', 'nurse']);
const WRITE_ROLES = new Set<Role>(['clinic_admin', 'receptionist', 'nurse']);
const RESERVED = new Set(['admin', 'api', 'app', 'control', 'controlpanel', 'staging', 'www']);
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SESSION_COOKIE = '__Host-cpz_session';
const SEXES = new Set<Sex>(['female', 'male', 'other', 'undisclosed']);
const SOURCE = new Set<Source>(['phone', 'walk_in']);

function result(statusCode: number, value: unknown): HttpResult {
  return { statusCode, headers: {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  }, body: JSON.stringify(value) };
}
function binaryImage(bytes: Uint8Array, contentType: LogoContentType): HttpResult {
  return { statusCode: 200, headers: {
    'content-type': contentType, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'content-disposition': 'inline', 'referrer-policy': 'no-referrer',
  }, body: Buffer.from(bytes).toString('base64'), isBase64Encoded: true };
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function hasOnly(value: Record<string, unknown>, required: string[], optional: string[] = []): boolean {
  return required.every((key) => key in value) && Object.keys(value).every((key) => [...required, ...optional].includes(key));
}
function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}
function readCookie(input: HttpInput): string | null {
  const header = input.cookies ? input.cookies.join('; ') : input.headers.cookie ?? '';
  let found: string | null = null;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 0 || part.slice(0, at).trim() !== SESSION_COOKIE) continue;
    const value = part.slice(at + 1).trim();
    if (found !== null || !/^[A-Za-z0-9_-]{32,128}$/.test(value)) return null;
    found = value;
  }
  return found;
}
function slug(value: string): boolean {
  return value.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value) && !RESERVED.has(value);
}
function body(input: HttpInput, maxLength = 4096): Record<string, unknown> | null {
  if (input.isBase64Encoded || !input.headers['content-type']?.toLowerCase().startsWith('application/json') ||
      !input.body || input.body.length > maxLength) return null;
  try { const value: unknown = JSON.parse(input.body); return object(value) ? value : null; }
  catch { return null; }
}
function singleQuery(raw: string | undefined, name: string): string | null {
  const query = new URLSearchParams(raw ?? '');
  return [...query.keys()].length === 1 && query.getAll(name).length === 1 ? query.get(name) : null;
}
function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim().replace(/\s+/g, ' ');
  return clean.length >= 2 && clean.length <= 120 && /^[\p{L}\p{M}][\p{L}\p{M}\p{N} .'-]*$/u.test(clean) ? clean : null;
}
/** Returns undefined when absent, null when invalid, otherwise a cleaned, de-duplicated list (max 10 items, 2-60 chars). */
function cleanAllergies(value: unknown): string[] | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 10) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') return null;
    const clean = raw.trim().replace(/\s+/g, ' ');
    if (clean.length < 2 || clean.length > 60 || !/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,'()/+-]*$/u.test(clean)) return null;
    const key = clean.toLocaleLowerCase('en-US');
    if (!seen.has(key)) { seen.add(key); out.push(clean); }
  }
  return out;
}
function nameIndex(value: string): string { return value.normalize('NFKC').toLocaleLowerCase('en-US'); }
function phone(value: unknown): { display: string; digits: string } | null {
  if (typeof value !== 'string' || !/^\+?[0-9][0-9 ()-]{5,22}$/.test(value.trim())) return null;
  const digits = value.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15 ? { display: value.trim(), digits } : null;
}
function email(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const clean = value.trim().toLowerCase();
  return clean.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) ? clean : undefined;
}
function profileRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < 1_000_000_000;
}
async function currentProfile(store: WorkflowStore, clinic: Clinic): Promise<ClinicProfile> {
  const saved = await store.getClinicProfile(clinic.slug);
  if (saved && saved.slug !== clinic.slug) throw new Error('Clinic profile mismatch');
  return saved ?? defaultProfile(clinic.slug, clinic.displayName ?? clinic.slug);
}
function calendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
const sessionsOf = (schedule: Schedule): ClinicSession[] =>
  schedule.sessions?.length ? schedule.sessions : [{ openMinute: schedule.openMinute, closeMinute: schedule.closeMinute }];
/** One or two half-hour-aligned sessions in order, and up to six weekly holidays (0 = Sunday). */
function parseHours(sessions: unknown, closedWeekdays: unknown): { sessions: ClinicSession[]; closedWeekdays: number[] } | null {
  if (!Array.isArray(sessions) || sessions.length < 1 || sessions.length > 2 || !Array.isArray(closedWeekdays) ||
      closedWeekdays.length > 6 || new Set(closedWeekdays).size !== closedWeekdays.length ||
      closedWeekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) return null;
  const out: ClinicSession[] = [];
  for (const row of sessions) {
    if (!object(row) || !hasOnly(row, ['openMinute', 'closeMinute'])) return null;
    const { openMinute, closeMinute } = row;
    if (typeof openMinute !== 'number' || typeof closeMinute !== 'number' || !Number.isInteger(openMinute) || !Number.isInteger(closeMinute) ||
        openMinute % 30 !== 0 || closeMinute % 30 !== 0 || openMinute < 0 || closeMinute > 1440 || openMinute >= closeMinute ||
        (out.length > 0 && openMinute < out[0].closeMinute)) return null;
    out.push({ openMinute, closeMinute });
  }
  return { sessions: out, closedWeekdays: [...(closedWeekdays as number[])].sort() };
}
function shownHours(schedule: Schedule | null) {
  return schedule ? { sessions: sessionsOf(schedule).map(({ openMinute, closeMinute }) => ({ openMinute, closeMinute })),
    closedWeekdays: schedule.closedWeekdays ?? [], revision: schedule.revision ?? 0 } : null;
}
function startTime(value: unknown, schedule: Schedule): { startAt: string; startUtc: string; clinicDate: string } | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):00(?:\.0{1,3})?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match || !calendarDate(match[1]) || Number(match[2]) > 23 || Number(match[3]) > 59) return null;
  if (match[4] && (Number(match[5]) > 14 || Number(match[6]) > 59 ||
      (Number(match[5]) === 14 && Number(match[6]) !== 0))) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || schedule.slotMinutes !== 30 ||
      !Number.isInteger(schedule.openMinute) || !Number.isInteger(schedule.closeMinute) ||
      schedule.openMinute < 0 || schedule.closeMinute > 1440 || schedule.openMinute >= schedule.closeMinute) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: schedule.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(parsed);
  const field = (name: string) => parts.find((part) => part.type === name)?.value ?? '';
  const localDate = `${field('year')}-${field('month')}-${field('day')}`;
  const hour = Number(field('hour'));
  const minute = Number(field('minute'));
  const localMinute = hour * 60 + minute;
  if (localMinute % 30 !== 0 || (schedule.closedWeekdays ?? []).includes(new Date(`${localDate}T00:00:00Z`).getUTCDay()) ||
      !sessionsOf(schedule).some((session) => localMinute >= session.openMinute && localMinute + 30 <= session.closeMinute)) return null;
  return { startAt: value, startUtc: parsed.toISOString(), clinicDate: localDate };
}
function publicPatient(patient: Patient) {
  const { id, fullName, phone, ageYears, sex, email, contactPatientId, allergies } = patient;
  return { id, fullName, phone, ageYears, sex, email, contactPatientId: contactPatientId ?? null, allergies: allergies ?? null };
}
function publicAppointment(appointment: Appointment) {
  const { id, patientId, patientName, doctorId, doctorName, startAt, source, status } = appointment;
  return { id, patientId, patientName, doctorId, doctorName, startAt, source, status };
}
const DETAIL_LIMITS: Record<keyof DoctorDetails, number> = { qualifications: 120, specialization: 80, registrationNumber: 40, registrationCouncil: 80 };
const DETAIL_FIELDS = Object.keys(DETAIL_LIMITS) as (keyof DoctorDetails)[];
/** Plain ASCII so the emailed PDF can always print it. Empty text clears a field; null means invalid. */
function doctorDetails(value: Record<string, unknown>): DoctorDetails | null {
  const out = {} as DoctorDetails;
  for (const field of DETAIL_FIELDS) {
    const raw = value[field];
    if (typeof raw !== 'string') return null;
    const clean = raw.trim().replace(/\s+/g, ' ');
    if (clean.length > DETAIL_LIMITS[field] || !/^[A-Za-z0-9 .,()&/'+-]*$/.test(clean)) return null;
    out[field] = clean;
  }
  return out;
}
function doctorForAdmin(doctor: Doctor) {
  return { id: doctor.id, displayName: doctor.displayName, active: doctor.active, linked: Boolean(doctor.staffSub),
    detailsRevision: doctor.detailsRevision ?? 0,
    ...Object.fromEntries(DETAIL_FIELDS.map((field) => [field, doctor[field] ?? ''])) };
}
/** Credentials are shown only when the roster entry still belongs to the person who finalized the visit. */
function finalizedDoctor(encounter: Encounter, doctor: Doctor | null) {
  const own = doctor && doctor.id === encounter.finalizedDoctorId && doctor.staffSub === encounter.finalizedBySub;
  return { id: encounter.finalizedDoctorId!, displayName: encounter.finalizedByDisplayName!,
    ...(own ? Object.fromEntries(DETAIL_FIELDS.filter((field) => doctor[field]).map((field) => [field, doctor[field]])) : {}) } as
    { id: string; displayName: string } & Partial<DoctorDetails>;
}
function printablePrescription(encounter: Encounter, profile: ClinicProfile, patient: Patient, doctor: Doctor | null) {
  if (encounter.status !== 'finalized' || encounter.medications.length === 0) return undefined;
  if (!encounter.finalizedAt || !encounter.finalizedBySub || !encounter.finalizedByDisplayName ||
      encounter.finalizedDoctorId !== encounter.doctorId) throw new Error('Finalized clinician identity unavailable');
  return {
    clinic: clinicForPrint(profile),
    doctor: finalizedDoctor(encounter, doctor),
    patient: { id: patient.id, fullName: patient.fullName, ageYears: patient.ageYears, sex: patient.sex },
    appointmentDate: encounter.clinicDate, finalizedAt: encounter.finalizedAt,
    medications: encounter.medications.map(medicationForDisplay),
    followUp: encounter.followUp ?? null,
  };
}
function finalizedPrescriptionMatches(encounter: Encounter | null, appointment: Appointment): encounter is Encounter {
  return Boolean(encounter && encounter.appointmentId === appointment.id &&
    encounter.clinicDate === appointment.clinicDate && encounter.patientId === appointment.patientId &&
    encounter.doctorId === appointment.doctorId && encounter.status === 'finalized' &&
    encounter.finalizedAt && encounter.finalizedBySub && encounter.finalizedByDisplayName &&
    encounter.finalizedDoctorId === appointment.doctorId && Array.isArray(encounter.medications) &&
    encounter.medications.every((medication) => medication.encounterAppointmentId === appointment.id &&
      medication.prescriberSub === encounter.finalizedBySub));
}
async function resolveFinalizedPrescription(store: WorkflowStore, clinicSlug: string,
  appointmentId: string, clinicDate: string): Promise<{ appointment: Appointment; patient: Patient; encounter: Encounter; doctor: Doctor | null } | null> {
  const appointments = await store.listAppointments(clinicSlug, clinicDate);
  const appointment = appointments.find((row) => row.id === appointmentId && row.clinicDate === clinicDate);
  if (!appointment) return null;
  const [patient, encounter] = await Promise.all([
    store.getPatient(clinicSlug, appointment.patientId),
    store.getEncounter(clinicSlug, appointment.clinicDate, appointment.id),
  ]);
  if (!patient || patient.id !== appointment.patientId) throw new Error('Invalid patient link');
  if (!encounter || encounter.status !== 'finalized' || encounter.medications.length === 0) return null;
  if (!finalizedPrescriptionMatches(encounter, appointment)) throw new Error('Invalid finalized prescription');
  return { appointment, patient, encounter, doctor: await store.getDoctor(clinicSlug, appointment.doctorId) };
}
function maskEmail(value: string): string {
  const at = value.lastIndexOf('@');
  return `${value[0]}***${value.slice(at)}`;
}
function consultationResponse(encounter: Encounter, profile: ClinicProfile, patient: Patient, doctor: Doctor, role: Role) {
  if (encounter.status === 'finalized' && (!encounter.finalizedBySub || !encounter.finalizedByDisplayName ||
      encounter.finalizedDoctorId !== encounter.doctorId)) throw new Error('Finalized clinician identity unavailable');
  const shownDoctor = encounter.status === 'finalized' ?
    finalizedDoctor(encounter, doctor) :
    { id: doctor.id, displayName: doctor.displayName };
  const publicEncounter: Record<string, unknown> = {
    appointmentId: encounter.appointmentId, clinicDate: encounter.clinicDate,
    status: encounter.status, revision: encounter.revision, vitals: encounter.vitals,
    finalizedAt: encounter.finalizedAt, followUp: encounter.followUp ?? null,
    patient: { id: patient.id, fullName: patient.fullName, ageYears: patient.ageYears, sex: patient.sex, allergies: patient.allergies ?? null },
    doctor: shownDoctor,
    clinic: { slug: profile.slug, displayName: profile.displayName },
  };
  if (role !== 'doctor') return { encounter: publicEncounter };
  publicEncounter.note = encounter.note;
  publicEncounter.medications = encounter.medications.map(medicationForDisplay);
  const prescription = printablePrescription(encounter, profile, patient, doctor);
  return prescription ? { encounter: publicEncounter, printablePrescription: prescription } : { encounter: publicEncounter };
}

interface HistoryCursor {
  v: 1; clinicSlug: string; patientId: string; appointmentId: string;
  cutoff: string; before: string; expiresAt: number;
}
function encodeHistoryCursor(cursor: HistoryCursor, key: string): string {
  const payload = Buffer.from(JSON.stringify(cursor)).toString('base64url');
  const signature = createHmac('sha256', key).update(`patient-history-cursor-v1:${payload}`).digest('base64url');
  return `${payload}.${signature}`;
}
function decodeHistoryCursor(token: unknown, key: string, context: Omit<HistoryCursor, 'v' | 'before' | 'expiresAt'>,
  nowSeconds: number): string | null {
  if (typeof token !== 'string' || token.length > 1024 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return null;
  const [payload, signature] = token.split('.');
  const expected = createHmac('sha256', key).update(`patient-history-cursor-v1:${payload}`).digest('base64url');
  if (!safeEqual(signature, expected)) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); }
  catch { return null; }
  if (!object(parsed) || !hasOnly(parsed, ['v', 'clinicSlug', 'patientId', 'appointmentId',
    'cutoff', 'before', 'expiresAt']) || parsed.v !== 1 || parsed.clinicSlug !== context.clinicSlug ||
      parsed.patientId !== context.patientId || parsed.appointmentId !== context.appointmentId ||
      parsed.cutoff !== context.cutoff || !validHistoryId(parsed.before) ||
      parsed.before >= context.cutoff || !Number.isSafeInteger(parsed.expiresAt) ||
      typeof parsed.expiresAt !== 'number' || parsed.expiresAt <= nowSeconds ||
      parsed.expiresAt > nowSeconds + 900) return null;
  return parsed.before;
}
function historySummary(entry: HistoryEntry) {
  return { historyId: entry.historyId, clinicSlug: entry.clinicSlug, patientId: entry.patientId,
    status: entry.status, visitAt: entry.visitAt, finalizedAt: entry.finalizedAt, doctor: entry.doctor };
}
function historyMatchesEncounter(entry: HistoryEntry, encounter: Encounter | null): encounter is Encounter {
  return Boolean(encounter && encounter.status === 'finalized' && encounter.patientId === entry.patientId &&
    encounter.appointmentId === entry.appointmentId && encounter.clinicDate === entry.clinicDate &&
    encounter.finalizedAt === entry.finalizedAt && encounter.finalizedDoctorId === entry.doctor.id &&
    encounter.finalizedByDisplayName === entry.doctor.displayName);
}

export function createWorkflowApp(auth: AuthStore, identity: StaffIdentity, store: WorkflowStore, config: Config,
  billing?: BillingStore, logos?: LogoStore) {
  const origin = new URL(config.publicOrigin);
  if (origin.protocol !== 'https:' || origin.origin !== config.publicOrigin ||
      !/^[a-z0-9-]+\.cloudfront\.net$/.test(origin.hostname) || config.edgeKey.length < 32) {
    throw new Error('Invalid staging workflow configuration');
  }
  if (config.prescriptionEmail && (email(config.prescriptionEmail.allowedRecipient) !==
      config.prescriptionEmail.allowedRecipient || typeof config.prescriptionEmail.send !== 'function')) {
    throw new Error('Invalid staging prescription email configuration');
  }
  const now = config.now ?? (() => new Date());

  return {
    async handle(input: HttpInput): Promise<HttpResult> {
      try {
        if (!safeEqual(input.headers['x-clinicpluz-edge-key'] ?? '', config.edgeKey)) return result(403, { error: 'Forbidden' });
        if (input.headers.origin && input.headers.origin !== config.publicOrigin) return result(403, { error: 'Origin rejected' });
        const match = /^\/api\/workflow\/clinics\/([a-z0-9-]+)\/(profile(?:\/logo(?:\/(?:prepare|complete))?)?|dashboard|daybook|hours|doctors(?:\/(?:details|add))?|patients(?:\/search)?|appointments(?:\/check-in)?|billing\/(?:config|episodes|read|consultation-fee\/read|consultation-charge|fulfillment(?:\/read)?|payments|receipt)|consultations(?:\/(?:read|vitals|allergies|draft|finalize|medicines\/search|history\/(?:list|detail)|prescriptions(?:\/read|\/email(?:\/preview)?)?))?)$/.exec(input.path);
        if (!match || !slug(match[1])) return result(404, { error: 'Not found' });
        const clinicSlug = match[1];
        const endpoint = match[2];
        const isProfile = endpoint === 'profile' || endpoint.startsWith('profile/logo');
        if (input.method !== 'GET' && input.method !== 'POST' &&
            !(isProfile && (input.method === 'PUT' || input.method === 'DELETE'))) {
          return result(404, { error: 'Not found' });
        }

        const cookie = readCookie(input);
        if (!cookie) return result(401, { error: 'Not signed in' });
        const session = await auth.getSession(createHash('sha256').update(cookie).digest('hex'));
        if (!session || session.expiresAt <= Math.floor(now().getTime() / 1000)) return result(401, { error: 'Not signed in' });
        if (session.clinicSlug !== clinicSlug) return result(403, { error: 'Clinic session mismatch' });
        const [clinic, member, modules] = await Promise.all([
          auth.getClinic(clinicSlug), auth.getMembership(clinicSlug, session.username),
          isProfile ? Promise.resolve(null) : auth.getEntitlements(clinicSlug),
        ]);
        if (!clinic?.active || clinic.slug !== clinicSlug || !member?.active || member.clinicSlug !== clinicSlug ||
            member.username !== session.username || member.sub !== session.sub || !ROLES.has(member.role) ||
            !(await identity.isActive(member.cognitoUsername, member.sub))) return result(403, { error: 'Clinic access denied' });
        const isConsultation = endpoint.startsWith('consultations');
        const isPrescriptionHandoff = endpoint === 'consultations/prescriptions' ||
          endpoint === 'consultations/prescriptions/read';
        const isPrescriptionEmail = endpoint === 'consultations/prescriptions/email' ||
          endpoint === 'consultations/prescriptions/email/preview';
        const isBilling = endpoint.startsWith('billing/') || endpoint === 'appointments/check-in';
        const module = isBilling ? 'billing' : isConsultation ? 'consultations' : endpoint.startsWith('patients') ? 'patient_intake' : 'appointments';
        if (!isProfile && (!modules || modules.clinicSlug !== clinicSlug || modules[module] !== true)) {
          return result(403, { error: 'Module unavailable' });
        }
        if (isProfile) {
          // The profile is clinic identity, separate from feature entitlements. Edit rights are
          // checked against the Control Panel-owned PROFILE_ACCESS record below.
        } else if (isBilling) {
          const doctorFee = endpoint === 'billing/consultation-fee/read' || endpoint === 'billing/consultation-charge';
          // Reception/admin may call only the plain close route (never fulfillment/read); billing-routes.ts
          // further limits them to closing with no items and the explicit patient_buys_outside reason.
          const receptionOutsideClose = endpoint === 'billing/fulfillment' &&
            (member.role === 'clinic_admin' || member.role === 'receptionist');
          if (endpoint.startsWith('billing/fulfillment') ? member.role !== 'pharmacist' && !receptionOutsideClose :
              member.role !== 'clinic_admin' && member.role !== 'receptionist' &&
              !(doctorFee && member.role === 'doctor')) {
            return result(403, { error: 'Role not allowed' });
          }
          if (endpoint.startsWith('billing/fulfillment') && modules?.consultations !== true) {
            return result(403, { error: 'Module unavailable' });
          }
          // Without a pharmacy nobody gives out medicines, but reception can still finish the visit as "patient buys outside".
          if (endpoint.startsWith('billing/fulfillment') && member.role === 'pharmacist' && modules?.pharmacy === false) {
            return result(403, { error: 'Module unavailable' });
          }
        } else if (isConsultation) {
          const vitalStaff = (member.role === 'receptionist' || member.role === 'clinic_admin') &&
            (endpoint === 'consultations' || endpoint === 'consultations/read' || endpoint === 'consultations/vitals' ||
              endpoint === 'consultations/allergies');
          if (isPrescriptionEmail ? !PRESCRIPTION_EMAIL_ROLES.has(member.role) :
              isPrescriptionHandoff ? !PRESCRIPTION_ROLES.has(member.role) :
                member.role !== 'nurse' && member.role !== 'doctor' && !vitalStaff) {
            return result(403, { error: 'Role not allowed' });
          }
          if ((endpoint === 'consultations/draft' || endpoint === 'consultations/finalize' ||
              endpoint === 'consultations/medicines/search' || endpoint.startsWith('consultations/history/')) &&
              member.role !== 'doctor') {
            return result(403, { error: 'Role not allowed' });
          }
        } else if (endpoint === 'hours') {
          // Everyone who sees a day's slots may read the hours; only the clinic admin changes them.
          if (input.method === 'GET' ? !VIEW_ROLES.has(member.role) && member.role !== 'doctor' : member.role !== 'clinic_admin') {
            return result(403, { error: 'Role not allowed' });
          }
        } else if (endpoint.startsWith('doctors/')) {
          if (member.role !== 'clinic_admin') return result(403, { error: 'Role not allowed' });
        } else if (endpoint === 'dashboard' || endpoint === 'daybook') {
          if (member.role !== 'clinic_admin' && member.role !== 'receptionist' && member.role !== 'doctor') {
            return result(403, { error: 'Role not allowed' });
          }
          if (member.role === 'doctor' && modules?.consultations !== true) {
            return result(403, { error: 'Module unavailable' });
          }
        } else {
          const viewing = input.method === 'GET' || endpoint === 'patients/search';
          if (!(viewing ? VIEW_ROLES : WRITE_ROLES).has(member.role)) return result(403, { error: 'Role not allowed' });
        }
        if (input.method !== 'GET' && (input.headers.origin !== config.publicOrigin ||
            !safeEqual(input.headers['x-csrf-token'] ?? '', session.csrfToken))) return result(403, { error: 'CSRF rejected' });
        if (isPrescriptionEmail && input.method !== 'POST') return result(404, { error: 'Not found' });
        if (isPrescriptionHandoff &&
            (endpoint === 'consultations/prescriptions' ? input.method !== 'GET' : input.method !== 'POST')) {
          return result(404, { error: 'Not found' });
        }

        if (isProfile) {
          if (input.queryString) return result(400, { error: 'Invalid clinic profile query' });
          const access = await auth.getProfileAccess(clinicSlug);
          const canEdit = (access ? new Set(access.editRoles) : DEFAULT_PROFILE_EDIT_ROLES).has(member.role);
          const current = await currentProfile(store, clinic);
          const shown = (profile: ClinicProfile) => ({ profile: profileForClient(profile), canEdit });
          if (input.method === 'GET' && endpoint === 'profile') return result(200, shown(current));
          if (input.method === 'GET' && endpoint === 'profile/logo') {
            if (!current.logo) return result(404, { error: 'Clinic logo not found' });
            if (!logos) return result(503, { error: 'Clinic logo unavailable' });
            const image = await logos.get(clinicSlug, current.logo);
            return binaryImage(image.bytes, image.contentType);
          }
          if (!canEdit) return result(403, { error: 'Profile edit denied' });
          if (input.method === 'POST' && endpoint === 'profile/logo/prepare') {
            const request = body(input, 512);
            if (!request || !hasOnly(request, ['expectedRevision', 'contentType']) ||
                !profileRevision(request.expectedRevision) ||
                (request.contentType !== 'image/png' && request.contentType !== 'image/jpeg')) {
              return result(400, { error: 'Invalid clinic logo request' });
            }
            if (current.revision !== request.expectedRevision) return result(409, { error: 'Clinic profile changed; reload' });
            if (!logos) return result(503, { error: 'Clinic logo unavailable' });
            return result(200, await logos.preparePending(clinicSlug, request.contentType));
          }
          if (input.method === 'POST' && endpoint === 'profile/logo/complete') {
            const request = body(input, 512);
            if (!request || !hasOnly(request, ['expectedRevision', 'contentType', 'uploadId']) ||
                !profileRevision(request.expectedRevision) ||
                (request.contentType !== 'image/png' && request.contentType !== 'image/jpeg') ||
                typeof request.uploadId !== 'string' ||
                !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(request.uploadId)) {
              return result(400, { error: 'Invalid clinic logo request' });
            }
            if (current.revision !== request.expectedRevision) return result(409, { error: 'Clinic profile changed; reload' });
            if (!logos) return result(503, { error: 'Clinic logo unavailable' });
            const contentType = request.contentType;
            const bytes = await logos.readPending(clinicSlug, request.uploadId, contentType);
            const upload = bytes && await parseLogoBytes(contentType, bytes);
            if (!upload) return result(400, { error: 'Invalid or expired clinic logo upload' });
            const key = await logos.put(clinicSlug, upload);
            let saved: boolean;
            try {
              const next: ClinicProfile = { ...current, revision: current.revision + 1,
                logo: { key, contentType: upload.contentType, sha256: upload.sha256 } };
              saved = await store.saveClinicProfile(clinicSlug, next, current.revision,
                member.sub, now().toISOString(), 'profile.logo_added');
              if (saved) {
                await logos.removePending(clinicSlug, request.uploadId, contentType).catch(() => undefined);
                return result(200, shown(next));
              }
            } catch (error) {
              await logos.removeStaged(key).catch(() => undefined);
              throw error;
            }
            await logos.removeStaged(key).catch(() => undefined);
            return result(409, { error: 'Clinic profile changed; reload' });
          }
          if (input.method === 'PUT' && endpoint === 'profile') {
            const request = body(input, 4096);
            if (!request || !hasOnly(request, ['expectedRevision', 'displayName', 'address', 'phone', 'email']) ||
                !profileRevision(request.expectedRevision)) return result(400, { error: 'Invalid clinic profile' });
            const fields = profileFields(request);
            if (!fields) return result(400, { error: 'Invalid clinic profile' });
            if (current.revision !== request.expectedRevision) return result(409, { error: 'Clinic profile changed; reload' });
            const next = { ...current, ...fields, revision: current.revision + 1 };
            const saved = await store.saveClinicProfile(clinicSlug, next, current.revision,
              member.sub, now().toISOString(), 'profile.updated');
            return saved ? result(200, shown(next)) : result(409, { error: 'Clinic profile changed; reload' });
          }
          if (input.method === 'POST' && endpoint === 'profile/logo') {
            const request = body(input, 4_100_000);
            if (!request || !hasOnly(request, ['expectedRevision', 'contentType', 'dataBase64']) ||
                !profileRevision(request.expectedRevision)) return result(400, { error: 'Invalid clinic logo' });
            if (current.revision !== request.expectedRevision) return result(409, { error: 'Clinic profile changed; reload' });
            if (!logos) return result(503, { error: 'Clinic logo unavailable' });
            const upload = await parseLogoUpload(request.contentType, request.dataBase64);
            if (!upload) return result(400, { error: 'Invalid clinic logo' });
            const key = await logos.put(clinicSlug, upload);
            let saved: boolean;
            try {
              const next: ClinicProfile = { ...current, revision: current.revision + 1,
                logo: { key, contentType: upload.contentType, sha256: upload.sha256 } };
              saved = await store.saveClinicProfile(clinicSlug, next, current.revision,
                member.sub, now().toISOString(), 'profile.logo_added');
              if (saved) return result(200, shown(next));
            } catch (error) {
              await logos.removeStaged(key).catch(() => undefined);
              throw error;
            }
            await logos.removeStaged(key).catch(() => undefined);
            return result(409, { error: 'Clinic profile changed; reload' });
          }
          if (input.method === 'DELETE' && endpoint === 'profile/logo') {
            const request = body(input, 1024);
            if (!request || !hasOnly(request, ['expectedRevision']) ||
                !profileRevision(request.expectedRevision)) return result(400, { error: 'Invalid clinic logo change' });
            if (current.revision !== request.expectedRevision) return result(409, { error: 'Clinic profile changed; reload' });
            if (!current.logo) return result(409, { error: 'Clinic logo already absent' });
            const next: ClinicProfile = { ...current, revision: current.revision + 1, logo: null };
            const saved = await store.saveClinicProfile(clinicSlug, next, current.revision,
              member.sub, now().toISOString(), 'profile.logo_removed');
            return saved ? result(200, shown(next)) : result(409, { error: 'Clinic profile changed; reload' });
          }
          return result(404, { error: 'Not found' });
        }

        if (isBilling) return handleBilling(input, endpoint, clinicSlug, clinic, member, store, billing, now());

        if (endpoint === 'dashboard' && input.method === 'GET') {
          const date = singleQuery(input.queryString, 'date');
          if (!date || !calendarDate(date)) return result(400, { error: 'Invalid date' });
          const [appointments, statuses] = await Promise.all([
            store.listAppointments(clinicSlug, date), store.listEncounterStatuses(clinicSlug, date),
          ]);
          let visible = appointments;
          if (member.role === 'doctor') {
            const assigned = new Set((await store.listDoctors(clinicSlug))
              .filter((doctor) => doctor.active && doctor.staffSub === member.sub).map((doctor) => doctor.id));
            visible = appointments.filter((appointment) => assigned.has(appointment.doctorId));
          }
          const counts = { total: visible.length, booked: 0, checkedIn: 0, pending: 0,
            completed: 0, phone: 0, walkIn: 0 };
          for (const appointment of visible) {
            const finalized = statuses.get(appointment.id) === 'finalized';
            if (appointment.status === 'checked_in') counts.checkedIn += 1;
            if (appointment.source === 'phone') counts.phone += 1;
            else counts.walkIn += 1;
            if (finalized) counts.completed += 1;
            else if (appointment.status === 'checked_in') counts.pending += 1;
            else counts.booked += 1;
          }
          return result(200, { date, scope: member.role === 'doctor' ? 'doctor' : 'clinic', counts });
        }

        if (endpoint === 'daybook' && input.method === 'GET') {
          // Read-only day-by-day record of visits and money for up to 31 clinic days.
          const query = new URLSearchParams(input.queryString ?? '');
          const from = query.get('from'); const to = query.get('to');
          if ([...query.keys()].length !== 2 || !from || !to || !calendarDate(from) || !calendarDate(to)) {
            return result(400, { error: 'Invalid date range' });
          }
          const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
          if (span < 0 || span > 30) return result(400, { error: 'Choose a range of up to 31 days' });
          const days = Array.from({ length: span + 1 }, (_, index) =>
            new Date(Date.parse(`${from}T00:00:00Z`) + index * 86_400_000).toISOString().slice(0, 10));
          const doctorScope = member.role === 'doctor';
          const withMoney = modules?.billing === true && !!billing;
          const assigned = doctorScope ? new Set((await store.listDoctors(clinicSlug))
            .filter((doctor) => doctor.active && doctor.staffSub === member.sub).map((doctor) => doctor.id)) : null;
          const perDay = await Promise.all(days.map(async (day) => {
            const [appointments, statuses, episodes] = await Promise.all([
              store.listAppointments(clinicSlug, day), store.listEncounterStatuses(clinicSlug, day),
              withMoney ? billing!.listEpisodes(clinicSlug, day) : Promise.resolve([]),
            ]);
            return { appointments, statuses, episodes: new Map(episodes.map((episode) => [episode.appointmentId, episode])) };
          }));
          const rows: Record<string, unknown>[] = [];
          const needMethods: { row: Record<string, unknown>; appointmentId: string }[] = [];
          for (const { appointments, statuses, episodes } of perDay) {
            for (const appointment of appointments) {
              if (assigned && !assigned.has(appointment.doctorId)) continue;
              const episode = episodes.get(appointment.id);
              const completed = statuses.get(appointment.id) === 'finalized';
              const row: Record<string, unknown> = {
                clinicDate: appointment.clinicDate, appointmentId: appointment.id, patientId: appointment.patientId,
                patientName: appointment.patientName, doctorId: appointment.doctorId, doctorName: appointment.doctorName,
                startAt: appointment.startAt, source: appointment.source,
                attended: completed || appointment.status === 'checked_in', completed,
                consultationPaise: episode ? episode.consultationTotalPaise : null,
              };
              // A doctor sees only the consultation fee for their own visits; clinic money stays with reception/admin.
              if (!doctorScope) {
                row.pharmacyPaise = episode ? episode.pharmacyTotalPaise : null;
                row.paidPaise = episode ? episode.paidPaise : null;
                row.receiptIssued = episode ? episode.receiptIssued : null;
                row.methods = episode ? { cash: 0, upi: 0, card: 0 } : null;
                if (episode && episode.paymentCount > 0) needMethods.push({ row, appointmentId: appointment.id });
              }
              rows.push(row);
            }
          }
          for (let start = 0; start < needMethods.length; start += 25) {
            await Promise.all(needMethods.slice(start, start + 25).map(async ({ row, appointmentId }) => {
              const methods = { cash: 0, upi: 0, card: 0 };
              for (const payment of (await billing!.load(clinicSlug, appointmentId)).payments) methods[payment.method] += payment.amountPaise;
              row.methods = methods;
            }));
          }
          return result(200, { from, to, scope: doctorScope ? 'doctor' : 'clinic', money: withMoney, rows });
        }

        if (input.method === 'GET' && endpoint === 'doctors' && !(input.queryString ?? '')) {
          const doctors = await store.listDoctors(clinicSlug);
          return result(200, { items: doctors.filter((doctor) => doctor.active).map(({ id, displayName }) => ({ id, displayName })) });
        }
        if (input.method === 'GET' && endpoint === 'hours' && !(input.queryString ?? '')) {
          return result(200, { hours: shownHours(await store.getSchedule(clinicSlug)) });
        }
        if (input.method === 'POST' && endpoint === 'hours' && !(input.queryString ?? '')) {
          const request = body(input, 1024);
          const parsed = request && hasOnly(request, ['expectedRevision', 'sessions', 'closedWeekdays']) ? parseHours(request.sessions, request.closedWeekdays) : null;
          if (!request || !parsed || !profileRevision(request.expectedRevision)) return result(400, { error: 'Invalid clinic hours' });
          const current = await store.getSchedule(clinicSlug);
          const next: Schedule = { timezone: current?.timezone ?? 'Asia/Kolkata', slotMinutes: 30,
            openMinute: parsed.sessions[0].openMinute, closeMinute: parsed.sessions[parsed.sessions.length - 1].closeMinute,
            ...parsed, revision: request.expectedRevision + 1 };
          if ((current?.revision ?? 0) !== request.expectedRevision ||
              !await store.saveSchedule(clinicSlug, next, request.expectedRevision, session.sub, now().toISOString())) {
            return result(409, { error: 'Clinic hours changed; reload' });
          }
          return result(200, { hours: shownHours(next) });
        }
        if (input.method === 'GET' && endpoint === 'doctors/details' && !(input.queryString ?? '')) {
          return result(200, { items: (await store.listDoctors(clinicSlug)).map(doctorForAdmin) });
        }
        if (input.method === 'POST' && endpoint === 'doctors/details' && !(input.queryString ?? '')) {
          const request = body(input, 2048);
          const details = request && hasOnly(request, ['doctorId', 'expectedRevision', ...DETAIL_FIELDS]) ? doctorDetails(request) : null;
          if (!request || !details || typeof request.doctorId !== 'string' || !ID.test(request.doctorId) ||
              !profileRevision(request.expectedRevision)) return result(400, { error: 'Invalid doctor details' });
          const current = await store.getDoctor(clinicSlug, request.doctorId);
          if (!current) return result(404, { error: 'Doctor not found' });
          if ((current.detailsRevision ?? 0) !== request.expectedRevision || !await store.saveDoctorDetails(clinicSlug, current.id,
            details, request.expectedRevision, session.sub, now().toISOString())) return result(409, { error: 'Doctor details changed; reload' });
          return result(200, { doctor: doctorForAdmin({ ...current, ...details, detailsRevision: request.expectedRevision + 1 }) });
        }
        if (input.method === 'POST' && endpoint === 'doctors/add' && !(input.queryString ?? '')) {
          const request = body(input, 512);
          const username = request && hasOnly(request, ['username']) && typeof request.username === 'string' ? request.username.trim().toLowerCase() : '';
          if (!/^[a-z0-9._@+-]{3,128}$/.test(username)) return result(400, { error: 'Invalid doctor username' });
          // Only a person already given a doctor sign-in for this clinic can become bookable.
          const staff = await auth.getMembership(clinicSlug, username);
          if (!staff?.active || staff.clinicSlug !== clinicSlug || staff.role !== 'doctor' || !staff.displayName?.trim()) {
            return result(404, { error: 'No active doctor sign-in with that username' });
          }
          if ((await store.listDoctors(clinicSlug)).some((row) => row.staffSub === staff.sub)) return result(409, { error: 'Doctor already added' });
          // The id comes from the sign-in, so two people adding the same doctor at once cannot create two.
          const doctor: Doctor = { id: `dr-${createHash('sha256').update(`${clinicSlug}\n${staff.sub}`).digest('hex').slice(0, 24)}`,
            displayName: staff.displayName.trim(), active: true, staffSub: staff.sub };
          if (!await store.createDoctor(clinicSlug, doctor, session.sub, now().toISOString())) return result(409, { error: 'Doctor already added' });
          return result(201, { doctor: doctorForAdmin(doctor) });
        }
        if (input.method === 'POST' && endpoint === 'consultations/medicines/search' && !(input.queryString ?? '')) {
          const request = body(input, 256);
          if (!request || !hasOnly(request, ['query']) || typeof request.query !== 'string') {
            return result(400, { error: 'Invalid medicine search' });
          }
          const query = request.query.trim().replace(/\s+/g, ' ').normalize('NFKC').toLocaleLowerCase('en-US');
          if (query.length < 2 || query.length > 64 || !/^[\p{L}\p{M}\p{N} .'-]+$/u.test(query)) {
            return result(400, { error: 'Invalid medicine search' });
          }
          const medicines = await store.listMedicines(clinicSlug);
          const items = medicines.filter((item) => item.active &&
            `${item.name} ${item.strength}`.normalize('NFKC').toLocaleLowerCase('en-US').includes(query))
            .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name) || a.strength.localeCompare(b.strength))
            .slice(0, 20)
            .map(({ id, name, strength, favorite }) => ({ id, name, strength, favorite }));
          return result(200, { items });
        }
        if (input.method === 'POST' && endpoint === 'patients/search' && !(input.queryString ?? '')) {
          const request = body(input);
          if (!request || !hasOnly(request, ['query']) || typeof request.query !== 'string') {
            return result(400, { error: 'Invalid patient search' });
          }
          const raw = request.query;
          if (!raw || raw.length > 80) return result(400, { error: 'Invalid patient search' });
          const digits = raw.replace(/\D/g, '');
          const isPhone = /^[+0-9 ()-]+$/.test(raw);
          const term = isPhone ? digits : nameIndex(raw.trim().replace(/\s+/g, ' '));
          if (term.length < 2 || term.length > 80 || (!isPhone && !/^[\p{L}\p{M}\p{N} .'-]+$/u.test(term))) {
            return result(400, { error: 'Invalid patient search' });
          }
          const patients = await store.searchPatients(clinicSlug, isPhone ? 'phone' : 'name', term);
          return result(200, { items: patients.map(publicPatient) });
        }
        if (input.method === 'POST' && endpoint === 'patients' && !(input.queryString ?? '')) {
          const request = body(input);
          if (!request || !hasOnly(request, ['fullName', 'phone', 'ageYears', 'sex'], ['email', 'contactPatientId', 'allergies'])) {
            return result(400, { error: 'Invalid patient' });
          }
          const fullName = cleanName(request.fullName);
          const number = phone(request.phone);
          const patientEmail = email(request.email);
          const allergies = cleanAllergies(request.allergies);
          if (!fullName || !number || patientEmail === undefined || allergies === null ||
              !Number.isInteger(request.ageYears) || typeof request.ageYears !== 'number' ||
              request.ageYears < 0 || request.ageYears > 130 || !SEXES.has(request.sex as Sex) ||
              (request.contactPatientId !== undefined && request.contactPatientId !== null &&
                (typeof request.contactPatientId !== 'string' || !ID.test(request.contactPatientId)))) {
            return result(400, { error: 'Invalid patient' });
          }
          // This is a shared-contact reference only. It grants no guardianship rights and does not copy email.
          const contactPatientId = request.contactPatientId as string | null | undefined;
          const contact = contactPatientId ? await store.getPatient(clinicSlug, contactPatientId) : null;
          if (contactPatientId && (!contact || phone(contact.phone)?.digits !== number.digits)) {
            return result(400, { error: 'Invalid patient' });
          }
          const patient: Patient = {
            id: randomUUID(), fullName, phone: number.display, ageYears: request.ageYears,
            sex: request.sex as Sex, email: patientEmail, contactPatientId: contact?.id ?? null,
            registeredAt: now().toISOString(),
            ...(allergies !== undefined ? { allergies } : {}),
          };
          await store.createPatient(clinicSlug, patient, nameIndex(fullName), number.digits, session.sub,
            contact ? { id: contact.id, phone: contact.phone } : null);
          return result(201, { patient: publicPatient(patient) });
        }
        if (input.method === 'GET' && endpoint === 'appointments') {
          const date = singleQuery(input.queryString, 'date');
          if (!date || !calendarDate(date)) return result(400, { error: 'Invalid date' });
          const appointments = await store.listAppointments(clinicSlug, date);
          return result(200, { items: appointments.map(publicAppointment) });
        }
        if (input.method === 'POST' && endpoint === 'appointments' && !(input.queryString ?? '')) {
          const request = body(input);
          if (!request || !hasOnly(request, ['patientId', 'doctorId', 'startAt', 'source']) ||
              typeof request.patientId !== 'string' || !ID.test(request.patientId) ||
              typeof request.doctorId !== 'string' || !ID.test(request.doctorId) ||
              !SOURCE.has(request.source as Source)) return result(400, { error: 'Invalid appointment' });
          const schedule = await store.getSchedule(clinicSlug);
          if (!schedule) return result(503, { error: 'Clinic schedule unavailable' });
          const start = startTime(request.startAt, schedule);
          if (!start) return result(400, { error: 'Invalid clinic slot' });
          if (Date.parse(start.startUtc) + 30 * 60 * 1000 <= now().getTime()) {
            return result(400, { error: 'Slot has already ended' });
          }
          const [patient, doctor] = await Promise.all([
            store.getPatient(clinicSlug, request.patientId), store.getDoctor(clinicSlug, request.doctorId),
          ]);
          if (!patient || !doctor?.active) return result(400, { error: 'Patient or doctor unavailable' });
          const appointment: Appointment = {
            id: randomUUID(), patientId: patient.id, patientName: patient.fullName,
            doctorId: doctor.id, doctorName: doctor.displayName,
            ...start, source: request.source as Source,
            status: request.source === 'walk_in' ? 'checked_in' : 'booked',
            createdAt: now().toISOString(), createdBySub: session.sub,
          };
          const booked = await store.createAppointment(clinicSlug, appointment);
          return booked ? result(201, { appointment: publicAppointment(appointment) }) : result(409, { error: 'Doctor slot already booked' });
        }
        if (input.method === 'GET' && endpoint === 'consultations/prescriptions') {
          const date = singleQuery(input.queryString, 'date');
          if (!date || !calendarDate(date)) return result(400, { error: 'Invalid date' });
          const [appointments, statuses] = await Promise.all([
            store.listAppointments(clinicSlug, date), store.listEncounterStatuses(clinicSlug, date),
          ]);
          const finalized = appointments.filter((appointment) => statuses.get(appointment.id) === 'finalized');
          const items = [];
          // The clinic-date partition is capped at 200 appointments; limit concurrent canonical reads.
          for (let offset = 0; offset < finalized.length; offset += 20) {
            const batch = finalized.slice(offset, offset + 20);
            const encounters = await Promise.all(batch.map((appointment) =>
              store.getEncounter(clinicSlug, date, appointment.id)));
            for (let index = 0; index < batch.length; index += 1) {
              const appointment = batch[index];
              const encounter = encounters[index];
              if (!finalizedPrescriptionMatches(encounter, appointment)) throw new Error('Invalid finalized prescription');
              if (encounter.medications.length === 0) continue;
              items.push({ appointmentId: appointment.id, clinicDate: appointment.clinicDate,
                patientId: appointment.patientId, patientName: appointment.patientName,
                doctorId: encounter.finalizedDoctorId, doctorName: encounter.finalizedByDisplayName,
                startAt: appointment.startAt, finalizedAt: encounter.finalizedAt });
            }
          }
          return result(200, { items });
        }
        if (input.method === 'POST' && endpoint === 'consultations/prescriptions/read' && !(input.queryString ?? '')) {
          const request = body(input, 2048);
          if (!request || !hasOnly(request, ['appointmentId', 'clinicDate']) ||
              typeof request.appointmentId !== 'string' || !ID.test(request.appointmentId) ||
              typeof request.clinicDate !== 'string' || !calendarDate(request.clinicDate)) {
            return result(400, { error: 'Invalid prescription request' });
          }
          const found = await resolveFinalizedPrescription(store, clinicSlug, request.appointmentId, request.clinicDate);
          if (!found) return result(404, { error: 'Prescription not found' });
          const profile = await currentProfile(store, clinic);
          return result(200, { status: 'finalized', prescriptionRevision: found.encounter.revision,
            printablePrescription: printablePrescription(found.encounter, profile, found.patient, found.doctor) });
        }
        if (input.method === 'POST' && isPrescriptionEmail && !(input.queryString ?? '')) {
          const preview = endpoint.endsWith('/preview');
          const request = body(input, 2048);
          if (!request || !hasOnly(request, ['appointmentId', 'clinicDate',
            ...(preview ? [] : ['confirmPatientEmail', 'expectedRecipientEmail'])]) ||
              typeof request.appointmentId !== 'string' || !ID.test(request.appointmentId) ||
              typeof request.clinicDate !== 'string' || !calendarDate(request.clinicDate) ||
              (!preview && (request.confirmPatientEmail !== true ||
                typeof request.expectedRecipientEmail !== 'string' ||
                email(request.expectedRecipientEmail) !== request.expectedRecipientEmail))) {
            return result(400, { error: 'Invalid prescription email request' });
          }
          if (!config.prescriptionEmail) return result(503, { error: 'Demo prescription email unavailable' });
          const found = await resolveFinalizedPrescription(store, clinicSlug, request.appointmentId, request.clinicDate);
          if (!found) return result(404, { error: 'Prescription not found' });
          const recipient = email(found.patient.email);
          if (!recipient) return result(409, { error: 'Patient email unavailable' });
          if (!preview && request.expectedRecipientEmail !== recipient) {
            return result(409, { error: 'Patient email changed; review again' });
          }
          if (recipient !== config.prescriptionEmail.allowedRecipient) {
            return result(409, { error: 'Demo email is limited to the configured test recipient' });
          }
          const recipientMasked = maskEmail(recipient);
          if (preview) return result(200, { status: 'ready', recipientEmail: recipient, recipientMasked });
          const profile = await currentProfile(store, clinic);
          const prescription = printablePrescription(found.encounter, profile, found.patient, found.doctor);
          if (!prescription) return result(404, { error: 'Prescription not found' });
          let pdf: Uint8Array;
          try {
            const logo = profile.logo ? await logos?.get(clinicSlug, profile.logo) : undefined;
            if (profile.logo && !logo) return result(503, { error: 'Clinic logo unavailable' });
            pdf = await renderPrescriptionPdf(prescription, logo);
          }
          catch (error) {
            if (error instanceof UnsupportedPrescriptionText) {
              return result(422, { error: 'Prescription cannot be rendered for demo email' });
            }
            throw error;
          }
          const recipientHash = createHash('sha256').update(recipient).digest('hex');
          const claimed = await store.claimPrescriptionEmail(clinicSlug, found.appointment.id,
            found.encounter.revision, recipientHash, session.sub, now().toISOString(), {
              clinicDate: found.appointment.clinicDate, patientId: found.patient.id,
              doctorId: found.appointment.doctorId, storedEmail: found.patient.email!,
            });
          if (claimed === 'stored_email_changed') return result(409, { error: 'Patient email changed; review again' });
          if (claimed === 'recipient_changed') return result(409, { error: 'Prescription email already requested' });
          if (claimed === 'accepted') return result(200, { status: 'accepted', recipientMasked });
          if (claimed === 'pending') return result(202, { status: 'pending', recipientMasked });
          if (claimed === 'unknown') return result(409, { status: 'unknown', recipientMasked });
          let stage: 'ses_send' | 'record_acceptance' = 'ses_send';
          let acceptedMessageId: string | undefined;
          try {
            const messageId = await config.prescriptionEmail.send(recipient, pdf);
            if (!messageId || messageId.length > 256) throw new Error('Invalid SES acceptance');
            acceptedMessageId = messageId;
            stage = 'record_acceptance';
            await store.markPrescriptionEmail(clinicSlug, found.appointment.id,
              found.encounter.revision, 'accepted', now().toISOString(), messageId);
            return result(202, { status: 'accepted', recipientMasked });
          } catch (error) {
            // Log only the failure stage and AWS request metadata; never log patient details or PDF bytes.
            console.error('prescription_email_outcome_unknown', {
              stage, ...emailFailureMetadata(error),
              ...(acceptedMessageId ? { messageId: acceptedMessageId } : {}),
            });
            // SES acceptance may be ambiguous after a timeout. Never automatically send again.
            try { await store.markPrescriptionEmail(clinicSlug, found.appointment.id,
              found.encounter.revision, 'unknown', now().toISOString()); }
            catch (recordError) {
              console.error('prescription_email_record_unknown_failed', emailFailureMetadata(recordError));
              // The claim remains pending until manually reconciled.
            }
            return result(503, { error: 'Demo email outcome unknown; do not resend automatically' });
          }
        }
        if (input.method === 'GET' && endpoint === 'consultations') {
          const date = singleQuery(input.queryString, 'date');
          if (!date || !calendarDate(date)) return result(400, { error: 'Invalid date' });
          const appointments = await store.listAppointments(clinicSlug, date);
          let visible = appointments;
          if (member.role === 'doctor') {
            const assigned = new Set((await store.listDoctors(clinicSlug))
              .filter((doctor) => doctor.active && doctor.staffSub === member.sub).map((doctor) => doctor.id));
            visible = appointments.filter((appointment) => assigned.has(appointment.doctorId));
          }
          const statuses = await store.listEncounterStatuses(clinicSlug, date);
          return result(200, { items: visible.map((appointment) => ({
            appointmentId: appointment.id, clinicDate: appointment.clinicDate,
            patientId: appointment.patientId, patientName: appointment.patientName,
            doctorId: appointment.doctorId, doctorName: appointment.doctorName,
            startAt: appointment.startAt, appointmentStatus: appointment.status,
            encounterStatus: statuses.get(appointment.id) ?? 'draft',
          })) });
        }
        if (input.method === 'POST' && endpoint.startsWith('consultations/history/') && !(input.queryString ?? '')) {
          const request = body(input, 2048);
          const listing = endpoint === 'consultations/history/list';
          if (!request || !hasOnly(request, ['appointmentId', 'clinicDate',
            ...(listing ? [] : ['historyId'])], listing ? ['cursor'] : []) ||
              typeof request.appointmentId !== 'string' || !ID.test(request.appointmentId) ||
              typeof request.clinicDate !== 'string' || !calendarDate(request.clinicDate) ||
              (!listing && !validHistoryId(request.historyId))) {
            return result(400, { error: 'Invalid patient history request' });
          }
          const appointments = await store.listAppointments(clinicSlug, request.clinicDate);
          const appointment = appointments.find((row) => row.id === request.appointmentId &&
            row.clinicDate === request.clinicDate);
          if (!appointment) return result(404, { error: 'Appointment not found' });
          const [patient, doctor, currentEncounter] = await Promise.all([
            store.getPatient(clinicSlug, appointment.patientId), store.getDoctor(clinicSlug, appointment.doctorId),
            store.getEncounter(clinicSlug, appointment.clinicDate, appointment.id),
          ]);
          if (!patient || patient.id !== appointment.patientId || !doctor || doctor.id !== appointment.doctorId) {
            return result(503, { error: 'Clinic record unavailable' });
          }
          if (!doctor.active || !doctor.staffSub || doctor.staffSub !== member.sub) {
            return result(403, { error: 'Doctor assignment denied' });
          }
          if (currentEncounter && (currentEncounter.appointmentId !== appointment.id ||
              currentEncounter.clinicDate !== appointment.clinicDate ||
              currentEncounter.patientId !== patient.id || currentEncounter.doctorId !== doctor.id)) {
            return result(503, { error: 'Clinic record unavailable' });
          }
          if (currentEncounter?.status === 'finalized' && currentEncounter.finalizedBySub !== member.sub) {
            return result(403, { error: 'Doctor assignment denied' });
          }
          // The selected appointment, never a browser-supplied patient ID, defines the history partition.
          historyIdFor(appointment.startUtc, appointment.id);
          const cutoff = `VISIT#${appointment.startUtc}`;
          const cursorContext = { clinicSlug, patientId: patient.id, appointmentId: appointment.id, cutoff };
          if (listing) {
            const before = request.cursor === undefined ? cutoff :
              decodeHistoryCursor(request.cursor, config.edgeKey, cursorContext, Math.floor(now().getTime() / 1000));
            if (!before) return result(400, { error: 'Invalid history cursor' });
            const rows = await store.listPatientHistory(clinicSlug, patient.id, before, 11);
            if (rows.some((entry) => entry.clinicSlug !== clinicSlug || entry.patientId !== patient.id ||
                entry.status !== 'finalized' || entry.historyId >= before || entry.historyId >= cutoff ||
                entry.appointmentId === appointment.id)) throw new Error('Invalid history index');
            const canonical = await Promise.all(rows.map((entry) =>
              store.getEncounter(clinicSlug, entry.clinicDate, entry.appointmentId)));
            if (rows.some((entry, index) => !historyMatchesEncounter(entry, canonical[index]))) {
              throw new Error('History index mismatch');
            }
            const items = rows.slice(0, 10);
            const nextCursor = rows.length > 10 ? encodeHistoryCursor({ v: 1, ...cursorContext,
              before: items[items.length - 1].historyId, expiresAt: Math.floor(now().getTime() / 1000) + 900 },
            config.edgeKey) : null;
            return result(200, { items: items.map(historySummary), nextCursor,
              coverage: 'indexed_finalizations_only' });
          }
          const historyId = request.historyId as string;
          if (historyId >= cutoff) return result(404, { error: 'History not found' });
          const entry = await store.getHistoryEntry(clinicSlug, patient.id, historyId);
          if (!entry || entry.clinicSlug !== clinicSlug || entry.patientId !== patient.id ||
              entry.historyId !== historyId || entry.status !== 'finalized' ||
              entry.appointmentId === appointment.id || entry.historyId >= cutoff) {
            return result(404, { error: 'History not found' });
          }
          const historical = await store.getEncounter(clinicSlug, entry.clinicDate, entry.appointmentId);
          if (!historical || historical.status !== 'finalized' || historical.patientId !== patient.id ||
              historical.appointmentId !== entry.appointmentId || historical.clinicDate !== entry.clinicDate) {
            return result(404, { error: 'History not found' });
          }
          if (!historyMatchesEncounter(entry, historical)) {
            throw new Error('History index mismatch');
          }
          return result(200, { history: { ...historySummary(entry), vitals: historical.vitals,
            note: historical.note, medications: historical.medications.map(medicationForDisplay) } });
        }
        if (input.method === 'POST' && endpoint.startsWith('consultations/') && !(input.queryString ?? '')) {
          const request = body(input, endpoint === 'consultations/draft' ? 18_000 : 4096);
          const action = endpoint.split('/')[1];
          const fields = ['appointmentId', 'clinicDate'];
          const required = action === 'read' ? fields : action === 'allergies' ? [...fields, 'allergies', 'expectedAllergies'] : [...fields, 'expectedRevision',
            ...(action === 'vitals' ? ['vitals'] : action === 'draft' ? ['note', 'medications'] : [])];
          if (!request || !hasOnly(request, required, action === 'draft' ? ['followUp'] : []) ||
              typeof request.appointmentId !== 'string' || !ID.test(request.appointmentId) ||
              typeof request.clinicDate !== 'string' || !calendarDate(request.clinicDate)) {
            return result(400, { error: 'Invalid consultation request' });
          }
          const appointments = await store.listAppointments(clinicSlug, request.clinicDate);
          const appointment = appointments.find((row) => row.id === request.appointmentId && row.clinicDate === request.clinicDate);
          if (!appointment) return result(404, { error: 'Appointment not found' });
          const [patient, doctor, stored] = await Promise.all([
            store.getPatient(clinicSlug, appointment.patientId),
            store.getDoctor(clinicSlug, appointment.doctorId),
            store.getEncounter(clinicSlug, request.clinicDate, appointment.id),
          ]);
          if (!patient || patient.id !== appointment.patientId || !doctor || doctor.id !== appointment.doctorId) {
            return result(503, { error: 'Clinic record unavailable' });
          }
          if (member.role === 'doctor' && (!doctor.active || !doctor.staffSub || doctor.staffSub !== member.sub)) {
            return result(403, { error: 'Doctor assignment denied' });
          }
          if (stored && (stored.appointmentId !== appointment.id || stored.clinicDate !== request.clinicDate ||
              stored.patientId !== patient.id || stored.doctorId !== doctor.id)) {
            return result(503, { error: 'Clinic record unavailable' });
          }
          if (member.role === 'doctor' && stored?.status === 'finalized' && stored.finalizedBySub !== member.sub) {
            return result(403, { error: 'Doctor assignment denied' });
          }
          const current: Encounter = stored ?? {
            appointmentId: appointment.id, clinicDate: request.clinicDate,
            patientId: patient.id, doctorId: doctor.id, status: 'draft', revision: 0,
            vitals: null, note: { ...EMPTY_NOTE }, medications: [], noteAuthorSub: null,
            updatedAt: null, finalizedAt: null, finalizedBySub: null,
            finalizedByDisplayName: null, finalizedDoctorId: null,
          };
          if (action === 'read') return result(200, consultationResponse(current,
            await currentProfile(store, clinic), patient, doctor, member.role));
          if (action === 'allergies') {
            // Patient-level fact, reached only through a visit this staff member may open.
            const allergies = cleanAllergies(request.allergies);
            const seen = request.expectedAllergies;
            if (!allergies || (seen !== null && (!Array.isArray(seen) || seen.length > 10 ||
                seen.some((item) => typeof item !== 'string')))) return result(400, { error: 'Invalid allergies' });
            if (JSON.stringify(patient.allergies ?? null) !== JSON.stringify(seen)) {
              return result(409, { error: 'Allergies changed; reload' });
            }
            const number = phone(patient.phone);
            if (!number) return result(503, { error: 'Clinic record unavailable' });
            const updated = await store.updatePatientAllergies(clinicSlug, patient, allergies,
              nameIndex(patient.fullName), number.digits, session.sub, now().toISOString());
            if (!updated) return result(409, { error: 'Allergies changed; reload' });
            return result(200, consultationResponse(current, await currentProfile(store, clinic),
              { ...patient, allergies }, doctor, member.role));
          }
          if (typeof request.expectedRevision !== 'number' || !Number.isSafeInteger(request.expectedRevision) ||
              request.expectedRevision < 0 || request.expectedRevision > 1_000_000) {
            return result(400, { error: 'Invalid revision' });
          }
          if (current.revision !== request.expectedRevision || current.status === 'finalized') {
            return result(409, { error: 'Encounter changed or finalized' });
          }
          const timestamp = now();
          let next: Encounter;
          let auditAction: 'vitals.saved' | 'draft.saved' | 'encounter.finalized';
          if (action === 'vitals') {
            const vitals = parseVitals(request.vitals, timestamp, session.sub, member.displayName ?? member.username);
            if (!vitals) return result(400, { error: 'Invalid vitals' });
            next = { ...current, vitals, revision: current.revision + 1, updatedAt: timestamp.toISOString() };
            auditAction = 'vitals.saved';
          } else if (action === 'draft') {
            const note = parseNote(request.note);
            const medications = parseMedications(request.medications, session.sub, appointment.id, timestamp);
            if (!note || !medications) return result(400, { error: 'Invalid consultation draft' });
            // Omitted followUp keeps what is saved; null clears it.
            const followUp = 'followUp' in request ? parseFollowUp(request.followUp, request.clinicDate) : (current.followUp ?? null);
            if (followUp === false) return result(400, { error: 'Invalid follow-up plan' });
            next = { ...current, note, medications, followUp, noteAuthorSub: session.sub,
              revision: current.revision + 1, updatedAt: timestamp.toISOString() };
            auditAction = 'draft.saved';
          } else if (action === 'finalize') {
            if (!stored || current.noteAuthorSub !== session.sub || !readyToFinalize(current)) {
              return result(400, { error: 'Draft is incomplete' });
            }
            if (!member.displayName?.trim() || member.displayName.length > 160) {
              return result(503, { error: 'Clinician identity unavailable' });
            }
            next = { ...current, status: 'finalized', revision: current.revision + 1,
              finalizedAt: timestamp.toISOString(), updatedAt: timestamp.toISOString(),
              finalizedBySub: session.sub, finalizedByDisplayName: member.displayName,
              finalizedDoctorId: appointment.doctorId };
            auditAction = 'encounter.finalized';
          } else {
            return result(404, { error: 'Not found' });
          }
          const saved = await store.saveEncounter(clinicSlug, appointment, next, request.expectedRevision,
            session.sub, auditAction, member.role === 'doctor' ? session.sub : undefined);
          return saved ? result(200, consultationResponse(next,
            await currentProfile(store, clinic), patient, doctor, member.role)) :
            result(409, { error: 'Encounter changed or finalized' });
        }
        return result(404, { error: 'Not found' });
      } catch {
        // Never serialize database exceptions, cookies, tokens, or patient details.
        return result(503, { error: 'Clinic workflow temporarily unavailable' });
      }
    },
  };
}
