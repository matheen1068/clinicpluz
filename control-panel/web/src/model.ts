export const MODULES = ['patient_intake', 'appointments', 'vitals', 'consultations', 'prescriptions', 'lab_reports', 'billing', 'email_notifications', 'pharmacy'] as const;
export type Module = (typeof MODULES)[number];
export type Modules = Record<Module, boolean>;
export type Role = 'clinic_admin' | 'doctor' | 'receptionist' | 'nurse' | 'lab_tech' | 'billing' | 'pharmacist';
export interface Offboarding { status: 'waiting' | 'deleting' | 'failed'; requestedAt: string; deleteAfter: string; version: number; canDelete: boolean }
export interface Clinic { slug: string; displayName: string; branchName: string; customerId: string; active: boolean; version: number }
export interface ClinicSummary extends Clinic { customerName: string; modules: Modules; activePeople: number; activeAdmins: number; offboarding: Offboarding | null }
export interface Owner { id: string; displayName: string; createdAt: string; version: number }
export interface Overview { clinics: ClinicSummary[]; customers: Owner[]; deleted: { slug: string; displayName: string; deletedAt: string }[]; waitDays: number }
export interface Person { clinicSlug: string; username: string; displayName: string; role: Role; active: boolean; version: number; removed: boolean }
export interface Login { status: 'invited' | 'ready' | 'disabled' | 'needs_reset' | 'missing'; email: string | null; since: string | null }
export interface Activity { id: string; at: string; action: string; target: string; clinicSlug: string | null; byYou: boolean; changes: Record<string, string | number | boolean> }

export const ROLES: { id: Role; name: string; does: string }[] = [
  { id: 'clinic_admin', name: 'Clinic admin', does: 'Runs the clinic: doctors, hours, front desk and billing' },
  { id: 'doctor', name: 'Doctor', does: 'Sees patients and writes prescriptions' },
  { id: 'receptionist', name: 'Receptionist', does: 'Books visits, checks patients in, takes payment' },
  { id: 'nurse', name: 'Nurse', does: 'Records vitals and allergies' },
  { id: 'pharmacist', name: 'Pharmacist', does: 'Gives out medicines from the prescription' },
];
const ROLE_NAMES: Record<Role, string> = { clinic_admin: 'Clinic admin', doctor: 'Doctor', receptionist: 'Receptionist', nurse: 'Nurse', pharmacist: 'Pharmacist', lab_tech: 'Lab technician', billing: 'Billing' };
export const roleName = (role: string): string => ROLE_NAMES[role as Role] ?? role;

export type FeatureId = 'desk' | 'visits' | 'billing' | 'pharmacy';
export const FEATURES: { id: FeatureId; name: string; does: string; modules: Module[]; needs: FeatureId[] }[] = [
  { id: 'desk', name: 'Front desk', does: 'Patients, bookings and check-in', modules: ['patient_intake', 'appointments'], needs: [] },
  { id: 'visits', name: 'Doctor visits', does: 'Vitals, allergies, consultations and prescriptions', modules: ['vitals', 'consultations', 'prescriptions'], needs: ['desk'] },
  { id: 'billing', name: 'Billing', does: 'Consultation fees, payments and receipts', modules: ['billing'], needs: ['desk'] },
  { id: 'pharmacy', name: 'Pharmacy', does: 'Giving out medicines and adding them to the bill', modules: ['pharmacy'], needs: ['visits', 'billing'] },
];
const feature = (id: FeatureId) => FEATURES.find((item) => item.id === id)!;
export const noModules = (): Modules => Object.fromEntries(MODULES.map((name) => [name, false])) as Modules;
export const isOn = (modules: Modules, id: FeatureId): boolean => feature(id).modules.every((name) => modules[name]);
/** Turning a feature on brings what it needs; turning one off takes what relies on it. Other saved settings are untouched. */
export function setFeature(modules: Modules, id: FeatureId, on: boolean): Modules {
  let next = { ...modules };
  for (const name of feature(id).modules) next[name] = on;
  for (const other of FEATURES) {
    if (on ? feature(id).needs.includes(other.id) : other.needs.includes(id)) {
      if (isOn(next, other.id) !== on || (!on && other.modules.some((name) => next[name]))) next = setFeature(next, other.id, on);
    }
  }
  return next;
}
export const featureNames = (modules: Modules): string[] => FEATURES.filter((item) => isOn(modules, item.id)).map((item) => item.name);

export type DoorState = 'open' | 'closed' | 'setup' | 'leaving';
export function doorState(clinic: Pick<ClinicSummary, 'active' | 'activeAdmins' | 'modules' | 'offboarding'>): DoorState {
  if (clinic.offboarding) return 'leaving';
  if (clinic.active) return 'open';
  return clinic.activeAdmins === 0 || !featureNames(clinic.modules).length ? 'setup' : 'closed';
}
export function daysLeft(offboarding: Offboarding, now = Date.now()): number {
  return Math.max(0, Math.ceil((Date.parse(offboarding.deleteAfter) - now) / 86400000));
}
export function statusText(clinic: ClinicSummary, now = Date.now()): string {
  const state = doorState(clinic);
  if (state === 'open') return 'Open';
  if (state === 'closed') return 'Closed';
  if (state === 'setup') return 'Needs setup';
  if (clinic.offboarding!.status === 'deleting') return clinic.offboarding!.canDelete ? 'Delete did not finish' : 'Deleting';
  if (clinic.offboarding!.status === 'failed') return 'Delete did not finish';
  const days = daysLeft(clinic.offboarding!, now);
  return days && !clinic.offboarding!.canDelete ? `Leaving, ${days} ${days === 1 ? 'day' : 'days'} left` : 'Leaving, ready to delete';
}
/** What an operator should do next for this clinic, or null when nothing is waiting on them. */
export function needsYou(clinic: ClinicSummary): string | null {
  if (clinic.offboarding) {
    if (!clinic.offboarding.canDelete) return null;
    return clinic.offboarding.status === 'waiting' ? 'The waiting time is over. Delete it, or keep the clinic.' : 'Deleting stopped halfway. Press delete again to finish.';
  }
  if (clinic.active) return null;
  if (!clinic.activeAdmins) return 'Invite a clinic admin so it can open.';
  if (!featureNames(clinic.modules).length) return 'Choose its features so it can open.';
  return null;
}

export function webName(value: string): string {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/, '');
}
export function suggestUsername(name: string): string {
  const words = webName(name).split('-').filter((word) => word && word !== 'dr');
  const joined = words[0] && words[0].length < 3 ? words.join('') : words[0] ?? '';
  return joined.length >= 3 ? joined : '';
}
export const validWebName = (value: string): boolean => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value) && value.length <= 63 &&
  !['admin', 'api', 'app', 'control', 'controlpanel', 'go', 'staging', 'www'].includes(value);
export const validUsername = (value: string): boolean => /^[a-z0-9._@+-]{3,128}$/.test(value);
export const validEmail = (value: string): boolean => /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,63}$/.test(value.trim());

const CLINIC_ACTIONS = new Set(['branch.created', 'branch.legacy_adopted', 'branch.renamed', 'clinic.state_changed', 'offboarding.started', 'offboarding.cancelled', 'deletion.started', 'deletion.failed', 'clinic.deleted']);
/** True when the sentence already names the clinic, so the list does not add "at …". */
export const namesClinic = (action: string): boolean => CLINIC_ACTIONS.has(action);
const list = (value: unknown): string => {
  const names = String(value ?? '').split(',').filter(Boolean);
  return FEATURES.filter((item) => item.modules.some((name) => names.includes(name))).map((item) => item.name.toLowerCase()).join(' and ');
};
/** `clinic` is the clinic's name in the shared list, or "the clinic" on its own page. */
export function activityText(item: Activity, clinic = 'the clinic'): string {
  const c = item.changes; const name = c.name ? String(c.name) : item.target;
  switch (item.action) {
    case 'branch.created': return `added ${clinic}`;
    case 'branch.legacy_adopted': return `connected ${clinic} to its owner`;
    case 'branch.renamed': return c.was && c.was !== c.name ? `renamed ${c.was} to ${c.name}` : `changed the branch name of ${clinic}`;
    case 'clinic.state_changed': return `${c.active ? 'opened' : 'closed'} ${clinic}`;
    case 'modules.replaced': { const on = list(c.turnedOn); const off = list(c.turnedOff);
      return on && off ? `turned on ${on} and turned off ${off}` : on ? `turned on ${on}` : off ? `turned off ${off}` : 'changed the features'; }
    case 'profile_access.replaced': return 'changed who can edit the clinic profile';
    case 'staff.invited': return `invited ${name} as ${roleName(String(c.role)).toLowerCase()}`;
    case 'staff.created': return `connected the login of ${name}`;
    case 'staff.invite_resent': return `sent the invite to ${name} again`;
    case 'staff.password_reset': return `reset the password of ${name}`;
    case 'staff.email_changed': return `changed the email of ${name}`;
    case 'staff.removed': return `removed ${name}`;
    case 'staff.updated': return c.wasActive === true && c.active === false ? `turned off access for ${name}` :
      c.wasActive === false && c.active === true ? `turned access back on for ${name}` :
        c.wasRole && c.wasRole !== c.role ? `changed ${name} from ${roleName(String(c.wasRole)).toLowerCase()} to ${roleName(String(c.role)).toLowerCase()}` : `updated ${name}`;
    case 'offboarding.started': return `started off-boarding ${clinic}`;
    case 'offboarding.cancelled': return `kept ${clinic} and stopped the off-boarding`;
    case 'deletion.started': return `confirmed the permanent delete of ${name}`;
    case 'deletion.failed': return `could not finish deleting ${clinic}`;
    case 'clinic.deleted': return `permanently deleted ${name}: ${Number(c.records ?? 0).toLocaleString('en-IN')} records and ${c.logins ?? 0} ${c.logins === 1 ? 'login' : 'logins'}`;
    case 'customer.created': return `added the owner ${name}`;
    case 'customer.renamed': return c.was ? `renamed the owner ${c.was} to ${c.name}` : 'renamed an owner';
    case 'customer.removed': return `removed the owner ${name}`;
    default: return item.action;
  }
}

const PROBLEMS: Record<string, string> = {
  invalid: 'Some details are not valid. Check them and try again.',
  slug_exists: 'That web name is already used, or belonged to a deleted clinic. Choose another.',
  branch_exists: 'This owner already has a branch with that name. Choose another.',
  owner_missing: 'That owner was removed. Reload and choose another.',
  no_owner: 'Connect this clinic to an owner first.',
  staff_exists: 'That username was already used in this clinic. Choose another.',
  login_exists: 'A login with that username already exists. Choose another username.',
  version_conflict: 'This was changed somewhere else in the meantime. The latest is now shown, so try again.',
  offboarding: 'This clinic is being off-boarded. Keep the clinic first, then make changes.',
  not_offboarding: 'This clinic is not being off-boarded any more.',
  too_early: 'It is too early to delete this clinic, or a delete is already running.',
  deleting: 'Deleting has already started, so it cannot be cancelled.',
  confirm: 'The web name does not match.',
  delete_failed: 'Deleting could not start. Nothing was deleted. Try again in a minute.',
  last_admin: 'This is the only admin of an open clinic. Invite another admin first, or close the clinic.',
  admin_required: 'The clinic needs an active admin before it can open.',
  already_set: 'This person has already chosen a password. Use "Reset password" instead.',
  access_off: 'Turn this person’s access on first.',
  external_login: 'This login was created outside the control panel, so its email and password cannot be changed here.',
  has_clinics: 'This owner still has clinics. Off-board them first.',
  invite_failed: 'The invite email could not be sent. Try again.',
  denied: 'Your login is not allowed to use the control panel.',
  network: 'No connection to the server. Check your internet and try again.',
};
export const problemText = (code: string): string => PROBLEMS[code] ?? 'The server could not do that right now. Nothing was changed. Try again in a minute.';
