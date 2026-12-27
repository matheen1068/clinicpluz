import {
  DynamoDBClient, GetItemCommand, QueryCommand, TransactWriteItemsCommand, type AttributeValue,
  type TransactWriteItem,
} from '@aws-sdk/client-dynamodb';
import { CognitoIdentityProviderClient, AdminGetUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import type {
  Appointment, AuthStore, Clinic, Doctor, DoctorDetails, Entitlements, Membership, MedicineCatalogItem, Patient,
  Role, Session, StaffIdentity, WorkflowStore, Sex, Source, AppointmentStatus, Schedule,
} from './core.js';
import type { Encounter } from './consultation.js';
import { historyIdFor, type HistoryEntry } from './history.js';
import { randomUUID } from 'node:crypto';
import type { ClinicProfile, LogoContentType } from './profile.js';

type Item = Record<string, AttributeValue>;
const s = (value: string): AttributeValue => ({ S: value });
const n = (value: number): AttributeValue => ({ N: String(value) });
const b = (value: boolean): AttributeValue => ({ BOOL: value });
const roles = new Set<Role>(['clinic_admin', 'doctor', 'receptionist', 'nurse', 'lab_tech', 'billing', 'pharmacist']);
const sexes = new Set<Sex>(['female', 'male', 'other', 'undisclosed']);
const sources = new Set<Source>(['phone', 'walk_in']);
const statuses = new Set<AppointmentStatus>(['booked', 'checked_in']);

function string(item: Item, name: string): string {
  const value = (item[name] as { S?: string } | undefined)?.S;
  if (!value) throw new Error(`Invalid ${name}`);
  return value;
}
function maybeString(item: Item, name: string): string | null {
  const field = item[name];
  if ((field as { NULL?: boolean } | undefined)?.NULL === true) return null;
  return string(item, name);
}
function integer(item: Item, name: string): number {
  const value = Number((item[name] as { N?: string } | undefined)?.N);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid ${name}`);
  return value;
}
function bool(item: Item, name: string): boolean {
  const value = (item[name] as { BOOL?: boolean } | undefined)?.BOOL;
  if (typeof value !== 'boolean') throw new Error(`Invalid ${name}`);
  return value;
}
function optionalBool(item: Item, name: string): boolean {
  return item[name] === undefined ? false : bool(item, name);
}
function patient(item: Item): Patient {
  const sex = string(item, 'sex') as Sex;
  if (!sexes.has(sex)) throw new Error('Invalid sex');
  const contactPatientId = item.contactPatientId === undefined ? null : maybeString(item, 'contactPatientId');
  if (contactPatientId !== null && !/^[A-Za-z0-9_-]{1,64}$/.test(contactPatientId)) {
    throw new Error('Invalid contactPatientId');
  }
  let allergies: string[] | undefined;
  if (item.allergies !== undefined) {
    const list = item.allergies.L;
    if (!list || list.length > 10 || list.some((entry) => typeof entry.S !== 'string')) throw new Error('Invalid allergies');
    allergies = list.map((entry) => entry.S as string);
  }
  return { id: string(item, 'id'), fullName: string(item, 'fullName'), phone: string(item, 'phone'),
    ageYears: integer(item, 'ageYears'), sex, email: maybeString(item, 'email'), contactPatientId,
    registeredAt: string(item, 'registeredAt'), ...(allergies ? { allergies } : {}) };
}
function patientFields(value: Patient): Item {
  return { id: s(value.id), fullName: s(value.fullName), phone: s(value.phone),
    ageYears: n(value.ageYears), sex: s(value.sex), email: value.email ? s(value.email) : { NULL: true },
    contactPatientId: value.contactPatientId ? s(value.contactPatientId) : { NULL: true },
    registeredAt: s(value.registeredAt),
    ...(value.allergies ? { allergies: { L: value.allergies.map(s) } } : {}) };
}
function doctor(item: Item): Doctor {
  const staffSub = (item.staffSub as { S?: string } | undefined)?.S;
  const detail = (name: string) => item[name] === undefined ? {} : { [name]: (item[name] as { S?: string }).S ?? '' };
  return { id: string(item, 'id'), displayName: string(item, 'displayName'), active: bool(item, 'active'),
    ...(staffSub ? { staffSub } : {}), ...detail('qualifications'), ...detail('specialization'),
    ...detail('registrationNumber'), ...detail('registrationCouncil'),
    ...(item.detailsRevision === undefined ? {} : { detailsRevision: integer(item, 'detailsRevision') }) };
}
function medicine(item: Item): MedicineCatalogItem {
  const id = string(item, 'id');
  const name = string(item, 'name');
  const strength = string(item, 'strength');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || string(item, 'sk') !== `MEDICINE#${id}` ||
      name.length > 160 || strength.length > 160) {
    throw new Error('Invalid medicine catalog item');
  }
  return { id, name, strength, active: bool(item, 'active'), favorite: optionalBool(item, 'favorite') };
}
function appointment(item: Item): Appointment {
  const source = string(item, 'source') as Source;
  const status = string(item, 'status') as AppointmentStatus;
  if (!sources.has(source) || !statuses.has(status)) throw new Error('Invalid appointment state');
  return { id: string(item, 'id'), patientId: string(item, 'patientId'), patientName: string(item, 'patientName'),
    doctorId: string(item, 'doctorId'), doctorName: string(item, 'doctorName'),
    startAt: string(item, 'startAt'), startUtc: string(item, 'startUtc'), clinicDate: string(item, 'clinicDate'),
    source, status, createdAt: string(item, 'createdAt'), createdBySub: string(item, 'createdBySub') };
}
function historyEntry(item: Item, slug: string, patientId: string): HistoryEntry {
  const appointmentId = string(item, 'appointmentId');
  const visitUtc = string(item, 'visitUtc');
  const historyId = historyIdFor(visitUtc, appointmentId);
  const visitAt = string(item, 'visitAt');
  const finalizedAt = string(item, 'finalizedAt');
  const displayName = string(item, 'finalizedByDisplayName');
  if (string(item, 'pk') !== `CLINIC#${slug}#PATIENT#${patientId}#HISTORY` ||
      string(item, 'sk') !== historyId || string(item, 'clinicSlug') !== slug ||
      string(item, 'patientId') !== patientId || string(item, 'status') !== 'finalized' ||
      Number.isNaN(Date.parse(visitAt)) || new Date(visitAt).toISOString() !== visitUtc ||
      Number.isNaN(Date.parse(finalizedAt)) || displayName.length > 160) {
    throw new Error('Invalid history index');
  }
  return { historyId, clinicSlug: slug, patientId, appointmentId,
    clinicDate: string(item, 'clinicDate'), visitAt, visitUtc, finalizedAt, status: 'finalized',
    doctor: { id: string(item, 'finalizedDoctorId'), displayName } };
}
function clinicProfile(item: Item, slug: string): ClinicProfile {
  if (string(item, 'clinicSlug') !== slug || string(item, 'pk') !== `CLINIC#${slug}#CONFIG` ||
      string(item, 'sk') !== 'PROFILE') throw new Error('Clinic profile key mismatch');
  const revision = integer(item, 'revision');
  if (revision < 1) throw new Error('Invalid clinic profile revision');
  const logoKey = maybeString(item, 'logoKey');
  const logoContentType = maybeString(item, 'logoContentType');
  const logoSha256 = maybeString(item, 'logoSha256');
  if (Boolean(logoKey) !== Boolean(logoContentType) || Boolean(logoKey) !== Boolean(logoSha256) ||
      logoContentType && logoContentType !== 'image/png' && logoContentType !== 'image/jpeg' ||
      logoSha256 && !/^[0-9a-f]{64}$/.test(logoSha256)) throw new Error('Invalid clinic logo metadata');
  return { slug, displayName: string(item, 'displayName'),
    address: maybeString(item, 'address'), phone: maybeString(item, 'phone'),
    email: maybeString(item, 'email'), revision,
    logo: logoKey ? { key: logoKey, contentType: logoContentType as LogoContentType,
      sha256: logoSha256! } : null };
}

export class DynamoAuthStore implements AuthStore {
  constructor(private readonly client: DynamoDBClient, private readonly table: string) {}
  private async get(pk: string, sk: string): Promise<Item | null> {
    const response = await this.client.send(new GetItemCommand({
      TableName: this.table, Key: { pk: s(pk), sk: s(sk) }, ConsistentRead: true,
    }));
    return response.Item ?? null;
  }
  async getSession(hash: string): Promise<Session | null> {
    const item = await this.get(`SESSION#${hash}`, 'META');
    return item ? { clinicSlug: string(item, 'clinicSlug'), username: string(item, 'username'),
      sub: string(item, 'sub'), csrfToken: string(item, 'csrfToken'), expiresAt: integer(item, 'expiresAt') } : null;
  }
  async getClinic(slug: string): Promise<Clinic | null> {
    const item = await this.get(`CLINIC#${slug}`, 'META');
    if (!item) return null;
    if (string(item, 'slug') !== slug) throw new Error('Clinic key mismatch');
    return { slug, active: bool(item, 'active'), displayName: string(item, 'displayName') };
  }
  async getMembership(slug: string, username: string): Promise<Membership | null> {
    const item = await this.get(`CLINIC#${slug}`, `STAFF#${username}`);
    if (!item) return null;
    const role = string(item, 'role') as Role;
    if (string(item, 'clinicSlug') !== slug || string(item, 'username') !== username || !roles.has(role)) {
      throw new Error('Membership key mismatch');
    }
    return { clinicSlug: slug, username, cognitoUsername: string(item, 'cognitoUsername'),
      sub: string(item, 'sub'), role, active: bool(item, 'active'), displayName: string(item, 'displayName') };
  }
  async getEntitlements(slug: string): Promise<Entitlements | null> {
    const item = await this.get(`CLINIC#${slug}`, 'ENTITLEMENTS');
    if (!item) return null;
    if (string(item, 'clinicSlug') !== slug) throw new Error('Entitlement key mismatch');
    const map = (item.modules as { M?: Item } | undefined)?.M;
    if (!map) throw new Error('Invalid entitlements');
    return { clinicSlug: slug, patient_intake: bool(map, 'patient_intake'),
      appointments: bool(map, 'appointments'), consultations: optionalBool(map, 'consultations'),
      billing: optionalBool(map, 'billing'),
      ...(map.pharmacy === undefined ? {} : { pharmacy: bool(map, 'pharmacy') }) };
  }
  async getProfileAccess(slug: string): Promise<{ editRoles: Role[]; version: number } | null> {
    const item = await this.get(`CLINIC#${slug}`, 'PROFILE_ACCESS');
    if (!item) return null;
    const list = (item.editRoles as { L?: AttributeValue[] } | undefined)?.L;
    if (!list || list.length > roles.size) throw new Error('Invalid profile access');
    const editRoles = list.map((value) => (value as { S?: string }).S as Role);
    if (editRoles.some((role) => !role || !roles.has(role)) || new Set(editRoles).size !== editRoles.length) {
      throw new Error('Invalid profile access roles');
    }
    const version = integer(item, 'version');
    if (version < 1) throw new Error('Invalid profile access version');
    return { editRoles, version };
  }
}

export class CognitoStaffStatus implements StaffIdentity {
  constructor(private readonly client: CognitoIdentityProviderClient, private readonly userPoolId: string) {}
  async isActive(username: string, sub: string): Promise<boolean> {
    try {
      const user = await this.client.send(new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: username }));
      return Boolean(user.Enabled && user.UserStatus === 'CONFIRMED' &&
        user.UserAttributes?.some((attribute: { Name?: string; Value?: string }) =>
          attribute.Name === 'sub' && attribute.Value === sub));
    } catch (error) {
      if (error instanceof Error && error.name === 'UserNotFoundException') return false;
      throw error;
    }
  }
}

export class DynamoWorkflowStore implements WorkflowStore {
  constructor(private readonly client: DynamoDBClient, private readonly table: string) {}
  private async get(pk: string, sk: string): Promise<Item | null> {
    const response = await this.client.send(new GetItemCommand({
      TableName: this.table, Key: { pk: s(pk), sk: s(sk) }, ConsistentRead: true,
    }));
    return response.Item ?? null;
  }
  private async query(pk: string, prefix: string, max: number): Promise<Item[]> {
    const response = await this.client.send(new QueryCommand({
      TableName: this.table, ConsistentRead: true,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: { ':pk': s(pk), ':prefix': s(prefix) }, Limit: max + 1,
    }));
    if (response.LastEvaluatedKey || (response.Items?.length ?? 0) > max) throw new Error('Result limit exceeded');
    return response.Items ?? [];
  }
  async getClinicProfile(slug: string): Promise<ClinicProfile | null> {
    const item = await this.get(`CLINIC#${slug}#CONFIG`, 'PROFILE');
    return item ? clinicProfile(item, slug) : null;
  }
  async saveClinicProfile(slug: string, profile: ClinicProfile, expectedRevision: number,
    actorSub: string, at: string, action: 'profile.updated' | 'profile.logo_added' | 'profile.logo_removed'):
    Promise<boolean> {
    if (profile.slug !== slug || profile.revision !== expectedRevision + 1) throw new Error('Invalid profile revision');
    const item: Item = { pk: s(`CLINIC#${slug}#CONFIG`), sk: s('PROFILE'),
      clinicSlug: s(slug), displayName: s(profile.displayName),
      address: profile.address ? s(profile.address) : { NULL: true },
      phone: profile.phone ? s(profile.phone) : { NULL: true },
      email: profile.email ? s(profile.email) : { NULL: true },
      logoKey: profile.logo ? s(profile.logo.key) : { NULL: true },
      logoContentType: profile.logo ? s(profile.logo.contentType) : { NULL: true },
      logoSha256: profile.logo ? s(profile.logo.sha256) : { NULL: true },
      revision: n(profile.revision), updatedAt: s(at), updatedBySub: s(actorSub) };
    try {
      await this.client.send(new TransactWriteItemsCommand({ TransactItems: [
        { Put: { TableName: this.table, Item: item,
          ConditionExpression: expectedRevision === 0 ? 'attribute_not_exists(pk)' :
            '#revision = :expected AND #clinicSlug = :slug',
          ...(expectedRevision === 0 ? {} : {
            ExpressionAttributeNames: { '#revision': 'revision', '#clinicSlug': 'clinicSlug' },
            ExpressionAttributeValues: { ':expected': n(expectedRevision), ':slug': s(slug) },
          }) } },
        { Put: { TableName: this.table, Item: {
          pk: s(`CLINIC#${slug}#AUDIT`), sk: s(`${at}#${randomUUID()}`),
          action: s(action), actorSub: s(actorSub), at: s(at), targetId: s('PROFILE'),
          revision: n(profile.revision),
        }, ConditionExpression: 'attribute_not_exists(pk)' } },
      ] }));
      return true;
    } catch (error) {
      if (error instanceof Error && error.name === 'TransactionCanceledException') {
        const reasons = (error as Error & { CancellationReasons?: Array<{ Code?: string }> }).CancellationReasons;
        if (reasons?.some((reason) => reason.Code === 'ConditionalCheckFailed')) return false;
      }
      throw error;
    }
  }
  async getSchedule(slug: string): Promise<Schedule | null> {
    const item = await this.get(`CLINIC#${slug}#CONFIG`, 'SCHEDULE');
    if (!item) return null;
    const sessions = item.sessions?.L?.map((row) => {
      if (!row.M) throw new Error('Invalid clinic hours');
      return { openMinute: integer(row.M, 'openMinute'), closeMinute: integer(row.M, 'closeMinute') };
    });
    const closedWeekdays = item.closedWeekdays?.L?.map((day) => {
      const value = Number(day.N);
      if (!Number.isInteger(value) || value < 0 || value > 6) throw new Error('Invalid clinic hours');
      return value;
    });
    return { timezone: string(item, 'timezone'), openMinute: integer(item, 'openMinute'),
      closeMinute: integer(item, 'closeMinute'), slotMinutes: integer(item, 'slotMinutes'),
      ...(sessions ? { sessions } : {}), ...(closedWeekdays ? { closedWeekdays } : {}),
      ...(item.revision === undefined ? {} : { revision: integer(item, 'revision') }) };
  }
  async saveSchedule(slug: string, value: Schedule, expectedRevision: number, actorSub: string, at: string): Promise<boolean> {
    return this.writeWithAudit(slug, { Put: { TableName: this.table, Item: {
      pk: s(`CLINIC#${slug}#CONFIG`), sk: s('SCHEDULE'), timezone: s(value.timezone), slotMinutes: n(value.slotMinutes),
      openMinute: n(value.openMinute), closeMinute: n(value.closeMinute), revision: n(expectedRevision + 1), updatedAt: s(at),
      sessions: { L: (value.sessions ?? []).map((row) => ({ M: { openMinute: n(row.openMinute), closeMinute: n(row.closeMinute) } })) },
      closedWeekdays: { L: (value.closedWeekdays ?? []).map(n) },
    }, ConditionExpression: expectedRevision === 0 ? 'attribute_not_exists(#revision)' : '#revision = :expected',
      ExpressionAttributeNames: { '#revision': 'revision' },
      ...(expectedRevision === 0 ? {} : { ExpressionAttributeValues: { ':expected': n(expectedRevision) } }),
    } }, 'clinic.hours_updated', actorSub, at, 'SCHEDULE');
  }
  async listDoctors(slug: string): Promise<Doctor[]> {
    const rows = await this.query(`CLINIC#${slug}#DOCTORS`, 'DOCTOR#', 100);
    return rows.map(doctor);
  }
  async listMedicines(slug: string): Promise<MedicineCatalogItem[]> {
    const rows = await this.query(`CLINIC#${slug}#MEDICINES`, 'MEDICINE#', 200);
    return rows.map(medicine);
  }
  async getDoctor(slug: string, id: string): Promise<Doctor | null> {
    const item = await this.get(`CLINIC#${slug}#DOCTORS`, `DOCTOR#${id}`);
    return item ? doctor(item) : null;
  }
  private async writeWithAudit(slug: string, write: TransactWriteItem, action: string, actorSub: string, at: string, targetId: string): Promise<boolean> {
    try {
      await this.client.send(new TransactWriteItemsCommand({ TransactItems: [write,
        { Put: { TableName: this.table, Item: {
          pk: s(`CLINIC#${slug}#AUDIT`), sk: s(`${at}#${randomUUID()}`),
          action: s(action), actorSub: s(actorSub), targetId: s(targetId), at: s(at),
        }, ConditionExpression: 'attribute_not_exists(pk)' } },
      ] }));
      return true;
    } catch (error) {
      if (error instanceof Error && error.name === 'TransactionCanceledException') {
        const reasons = (error as Error & { CancellationReasons?: Array<{ Code?: string }> }).CancellationReasons;
        if (reasons?.some((reason) => reason.Code === 'ConditionalCheckFailed')) return false;
      }
      throw error;
    }
  }
  async createDoctor(slug: string, value: Doctor, actorSub: string, at: string): Promise<boolean> {
    if (!value.staffSub) throw new Error('Doctor needs a staff sign-in');
    return this.writeWithAudit(slug, { Put: { TableName: this.table, Item: {
      pk: s(`CLINIC#${slug}#DOCTORS`), sk: s(`DOCTOR#${value.id}`), id: s(value.id),
      displayName: s(value.displayName), active: { BOOL: value.active }, staffSub: s(value.staffSub),
    }, ConditionExpression: 'attribute_not_exists(pk)' } }, 'doctor.added', actorSub, at, value.id);
  }
  async saveDoctorDetails(slug: string, id: string, details: DoctorDetails, expectedRevision: number,
    actorSub: string, at: string): Promise<boolean> {
    return this.writeWithAudit(slug, { Update: { TableName: this.table,
      Key: { pk: s(`CLINIC#${slug}#DOCTORS`), sk: s(`DOCTOR#${id}`) },
      UpdateExpression: 'SET qualifications = :q, specialization = :s, registrationNumber = :n, registrationCouncil = :c, detailsRevision = :next',
      ConditionExpression: `id = :id AND ${expectedRevision === 0 ? 'attribute_not_exists(detailsRevision)' : 'detailsRevision = :expected'}`,
      ExpressionAttributeValues: { ':q': s(details.qualifications), ':s': s(details.specialization),
        ':n': s(details.registrationNumber), ':c': s(details.registrationCouncil), ':next': n(expectedRevision + 1), ':id': s(id),
        ...(expectedRevision === 0 ? {} : { ':expected': n(expectedRevision) }) },
    } }, 'doctor.details_updated', actorSub, at, id);
  }
  async searchPatients(slug: string, kind: 'name' | 'phone', prefix: string): Promise<Patient[]> {
    const partition = kind === 'name' ? 'PATIENT_NAME' : 'PATIENT_PHONE';
    // A bounded, tenant-scoped lookup; no table Scan and no search term in URL.
    const response = await this.client.send(new QueryCommand({
      TableName: this.table, ConsistentRead: true,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: { ':pk': s(`CLINIC#${slug}#${partition}`), ':prefix': s(prefix) }, Limit: 20,
    }));
    return (response.Items ?? []).map(patient);
  }
  async getPatient(slug: string, id: string): Promise<Patient | null> {
    const item = await this.get(`CLINIC#${slug}#PATIENTS`, `PATIENT#${id}`);
    return item ? patient(item) : null;
  }
  async createPatient(slug: string, value: Patient, nameKey: string, phoneKey: string, actorSub: string,
    contact: Pick<Patient, 'id' | 'phone'> | null): Promise<void> {
    if (value.contactPatientId !== (contact?.id ?? null)) throw new Error('Invalid contact link');
    const record = patientFields(value);
    const contactCheck: TransactWriteItem[] = contact ? [{ ConditionCheck: {
      TableName: this.table,
      Key: { pk: s(`CLINIC#${slug}#PATIENTS`), sk: s(`PATIENT#${contact.id}`) },
      ConditionExpression: 'attribute_exists(pk) AND #phone = :phone',
      ExpressionAttributeNames: { '#phone': 'phone' }, ExpressionAttributeValues: { ':phone': s(contact.phone) },
    } }] : [];
    await this.client.send(new TransactWriteItemsCommand({ TransactItems: [
      ...contactCheck,
      { Put: { TableName: this.table, Item: {
        pk: s(`CLINIC#${slug}#PATIENTS`), sk: s(`PATIENT#${value.id}`), ...record,
      }, ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: {
        pk: s(`CLINIC#${slug}#PATIENT_NAME`), sk: s(`${nameKey}#${value.id}`), ...record,
      }, ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: {
        pk: s(`CLINIC#${slug}#PATIENT_PHONE`), sk: s(`${phoneKey}#${value.id}`), ...record,
      }, ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: {
        pk: s(`CLINIC#${slug}#AUDIT`), sk: s(`${value.registeredAt}#${value.id}`),
        action: s('patient.registered'), actorSub: s(actorSub), targetId: s(value.id), at: s(value.registeredAt),
      }, ConditionExpression: 'attribute_not_exists(pk)' } },
    ] }));
  }
  async updatePatientAllergies(slug: string, value: Patient, allergies: string[], nameKey: string, phoneKey: string,
    actorSub: string, at: string): Promise<boolean> {
    const before = value.allergies ?? null;
    // The name and phone search rows carry a copy of the patient, so all three change together.
    const update = (pk: string, sk: string): TransactWriteItem => ({ Update: {
      TableName: this.table, Key: { pk: s(pk), sk: s(sk) },
      UpdateExpression: 'SET #allergies = :next',
      ConditionExpression: `#id = :id AND ${before ? '#allergies = :before' : 'attribute_not_exists(#allergies)'}`,
      ExpressionAttributeNames: { '#allergies': 'allergies', '#id': 'id' },
      ExpressionAttributeValues: { ':next': { L: allergies.map(s) }, ':id': s(value.id),
        ...(before ? { ':before': { L: before.map(s) } } : {}) },
    } });
    try {
      await this.client.send(new TransactWriteItemsCommand({ TransactItems: [
        update(`CLINIC#${slug}#PATIENTS`, `PATIENT#${value.id}`),
        update(`CLINIC#${slug}#PATIENT_NAME`, `${nameKey}#${value.id}`),
        update(`CLINIC#${slug}#PATIENT_PHONE`, `${phoneKey}#${value.id}`),
        { Put: { TableName: this.table, Item: {
          pk: s(`CLINIC#${slug}#AUDIT`), sk: s(`${at}#${randomUUID()}`),
          action: s('patient.allergies_updated'), actorSub: s(actorSub), targetId: s(value.id), at: s(at),
        }, ConditionExpression: 'attribute_not_exists(pk)' } },
      ] }));
      return true;
    } catch (error) {
      if (error instanceof Error && error.name === 'TransactionCanceledException') {
        const reasons = (error as Error & { CancellationReasons?: Array<{ Code?: string }> }).CancellationReasons;
        if (reasons?.some((reason) => reason.Code === 'ConditionalCheckFailed')) return false;
      }
      throw error;
    }
  }
  async listAppointments(slug: string, clinicDate: string): Promise<Appointment[]> {
    const rows = await this.query(`CLINIC#${slug}#APPOINTMENTS#${clinicDate}`, 'AT#', 200);
    return rows.map(appointment);
  }
  async createAppointment(slug: string, value: Appointment): Promise<boolean> {
    try {
      await this.client.send(new TransactWriteItemsCommand({ TransactItems: [
        { ConditionCheck: { TableName: this.table,
          Key: { pk: s(`CLINIC#${slug}#PATIENTS`), sk: s(`PATIENT#${value.patientId}`) },
          ConditionExpression: 'attribute_exists(pk)',
        } },
        { ConditionCheck: { TableName: this.table,
          Key: { pk: s(`CLINIC#${slug}#DOCTORS`), sk: s(`DOCTOR#${value.doctorId}`) },
          ConditionExpression: 'attribute_exists(pk) AND #active = :true',
          ExpressionAttributeNames: { '#active': 'active' }, ExpressionAttributeValues: { ':true': b(true) },
        } },
        { Put: { TableName: this.table, Item: {
          pk: s(`CLINIC#${slug}#SLOTS#${value.doctorId}`), sk: s(`UTC#${value.startUtc}`),
          appointmentId: s(value.id), clinicDate: s(value.clinicDate),
        }, ConditionExpression: 'attribute_not_exists(pk)' } },
        { Put: { TableName: this.table, Item: {
          pk: s(`CLINIC#${slug}#APPOINTMENTS#${value.clinicDate}`), sk: s(`AT#${value.startUtc}#${value.id}`),
          id: s(value.id), patientId: s(value.patientId), patientName: s(value.patientName),
          doctorId: s(value.doctorId), doctorName: s(value.doctorName),
          startAt: s(value.startAt), startUtc: s(value.startUtc), clinicDate: s(value.clinicDate),
          source: s(value.source), status: s(value.status), createdAt: s(value.createdAt), createdBySub: s(value.createdBySub),
        }, ConditionExpression: 'attribute_not_exists(pk)' } },
        { Put: { TableName: this.table, Item: {
          pk: s(`CLINIC#${slug}#AUDIT`), sk: s(`${value.createdAt}#${value.id}`),
          action: s('appointment.created'), actorSub: s(value.createdBySub), targetId: s(value.id), at: s(value.createdAt),
        }, ConditionExpression: 'attribute_not_exists(pk)' } },
      ] }));
      return true;
    } catch (error) {
      if (error instanceof Error && error.name === 'TransactionCanceledException') {
        const reasons = (error as Error & { CancellationReasons?: Array<{ Code?: string }> }).CancellationReasons;
        if (reasons?.[2]?.Code === 'ConditionalCheckFailed' &&
            reasons.every((reason, index) => index === 2 || !reason.Code || reason.Code === 'None')) return false;
      }
      throw error;
    }
  }
  async getEncounter(slug: string, clinicDate: string, appointmentId: string): Promise<Encounter | null> {
    const item = await this.get(`CLINIC#${slug}#ENCOUNTERS#${clinicDate}`, `APPOINTMENT#${appointmentId}`);
    if (!item) return null;
    const parsed: unknown = JSON.parse(string(item, 'document'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid encounter');
    const encounter = parsed as Encounter;
    if (encounter.appointmentId !== appointmentId || encounter.clinicDate !== clinicDate ||
        encounter.patientId !== string(item, 'patientId') || encounter.doctorId !== string(item, 'doctorId') ||
        encounter.revision !== integer(item, 'revision') || encounter.status !== string(item, 'status') ||
        (encounter.status !== 'draft' && encounter.status !== 'finalized') ||
        (encounter.status === 'finalized' && (!encounter.finalizedAt || !encounter.finalizedBySub ||
          !encounter.finalizedByDisplayName || encounter.finalizedDoctorId !== encounter.doctorId)) ||
        !encounter.note || !Array.isArray(encounter.medications)) throw new Error('Invalid encounter');
    return encounter;
  }
  async listPatientHistory(slug: string, patientId: string, before: string, limit: number): Promise<HistoryEntry[]> {
    if (limit !== 11) throw new Error('Invalid history page size');
    const response = await this.client.send(new QueryCommand({
      TableName: this.table, ConsistentRead: true,
      KeyConditionExpression: 'pk = :pk AND sk < :before',
      ExpressionAttributeValues: {
        ':pk': s(`CLINIC#${slug}#PATIENT#${patientId}#HISTORY`), ':before': s(before),
      }, ScanIndexForward: false, Limit: limit,
    }));
    const rows = response.Items ?? [];
    if (rows.length > limit || (response.LastEvaluatedKey && rows.length < limit)) {
      throw new Error('Incomplete history page');
    }
    return rows.map((item) => historyEntry(item, slug, patientId));
  }
  async getHistoryEntry(slug: string, patientId: string, historyId: string): Promise<HistoryEntry | null> {
    const item = await this.get(`CLINIC#${slug}#PATIENT#${patientId}#HISTORY`, historyId);
    return item ? historyEntry(item, slug, patientId) : null;
  }
  async listEncounterStatuses(slug: string, clinicDate: string): Promise<Map<string, 'draft' | 'finalized'>> {
    const rows = await this.query(`CLINIC#${slug}#ENCOUNTERS#${clinicDate}`, 'APPOINTMENT#', 200);
    const statuses = new Map<string, 'draft' | 'finalized'>();
    for (const row of rows) {
      const status = string(row, 'status');
      if (status !== 'draft' && status !== 'finalized') throw new Error('Invalid encounter status');
      statuses.set(string(row, 'appointmentId'), status);
    }
    return statuses;
  }
  async saveEncounter(slug: string, appointment: Appointment, encounter: Encounter,
    expectedRevision: number, actorSub: string, action: 'vitals.saved' | 'draft.saved' | 'encounter.finalized',
    assignedDoctorSub?: string): Promise<boolean> {
    const finalized = action === 'encounter.finalized';
    if ((encounter.status === 'finalized') !== finalized ||
        (finalized && (!encounter.finalizedAt || !encounter.finalizedBySub ||
          !encounter.finalizedByDisplayName || encounter.finalizedDoctorId !== appointment.doctorId))) {
      throw new Error('Invalid encounter transition');
    }
    const checks: TransactWriteItem[] = [
      { ConditionCheck: { TableName: this.table,
        Key: { pk: s(`CLINIC#${slug}#APPOINTMENTS#${appointment.clinicDate}`),
          sk: s(`AT#${appointment.startUtc}#${appointment.id}`) },
        ConditionExpression: 'attribute_exists(pk) AND #id = :id AND patientId = :patient AND doctorId = :doctor',
        ExpressionAttributeNames: { '#id': 'id' },
        ExpressionAttributeValues: { ':id': s(appointment.id), ':patient': s(appointment.patientId),
          ':doctor': s(appointment.doctorId) },
      } },
      { ConditionCheck: { TableName: this.table,
        Key: { pk: s(`CLINIC#${slug}#PATIENTS`), sk: s(`PATIENT#${appointment.patientId}`) },
        ConditionExpression: 'attribute_exists(pk)',
      } },
    ];
    if (assignedDoctorSub) {
      checks.push({ ConditionCheck: { TableName: this.table,
        Key: { pk: s(`CLINIC#${slug}#DOCTORS`), sk: s(`DOCTOR#${appointment.doctorId}`) },
        ConditionExpression: 'attribute_exists(pk) AND #active = :active AND staffSub = :sub',
        ExpressionAttributeNames: { '#active': 'active' },
        ExpressionAttributeValues: { ':active': b(true), ':sub': s(assignedDoctorSub) },
      } });
    }
    const encounterWriteIndex = checks.length;
    const condition = expectedRevision === 0 ? 'attribute_not_exists(pk)' : '#revision = :expected AND #status = :draft';
    const conditionNames = expectedRevision === 0 ? undefined : { '#revision': 'revision', '#status': 'status' };
    const conditionValues = expectedRevision === 0 ? undefined : { ':expected': n(expectedRevision), ':draft': s('draft') };
    const at = encounter.updatedAt ?? new Date().toISOString();
    try {
      await this.client.send(new TransactWriteItemsCommand({ TransactItems: [
        ...checks,
        { Put: { TableName: this.table, Item: {
          pk: s(`CLINIC#${slug}#ENCOUNTERS#${encounter.clinicDate}`),
          sk: s(`APPOINTMENT#${encounter.appointmentId}`),
          appointmentId: s(encounter.appointmentId), patientId: s(encounter.patientId), doctorId: s(encounter.doctorId),
          status: s(encounter.status), revision: n(encounter.revision), document: s(JSON.stringify(encounter)),
        }, ConditionExpression: condition, ExpressionAttributeNames: conditionNames,
        ExpressionAttributeValues: conditionValues } },
        { Put: { TableName: this.table, Item: {
          pk: s(`CLINIC#${slug}#AUDIT`), sk: s(`${at}#${randomUUID()}`),
          action: s(action), actorSub: s(actorSub), targetId: s(encounter.appointmentId),
          at: s(at), revision: n(encounter.revision),
        }, ConditionExpression: 'attribute_not_exists(pk)' } },
        ...(finalized ? [{ Put: { TableName: this.table, Item: {
          pk: s(`CLINIC#${slug}#PATIENT#${appointment.patientId}#HISTORY`),
          sk: s(historyIdFor(appointment.startUtc, appointment.id)), clinicSlug: s(slug),
          patientId: s(appointment.patientId), appointmentId: s(appointment.id),
          clinicDate: s(appointment.clinicDate), visitAt: s(appointment.startAt),
          visitUtc: s(appointment.startUtc), status: s('finalized'),
          finalizedAt: s(encounter.finalizedAt!), finalizedDoctorId: s(encounter.finalizedDoctorId!),
          finalizedByDisplayName: s(encounter.finalizedByDisplayName!),
        }, ConditionExpression: 'attribute_not_exists(pk)' } } satisfies TransactWriteItem] : []),
      ] }));
      return true;
    } catch (error) {
      if (error instanceof Error && error.name === 'TransactionCanceledException') {
        const reasons = (error as Error & { CancellationReasons?: Array<{ Code?: string }> }).CancellationReasons;
        if (reasons?.[encounterWriteIndex]?.Code === 'ConditionalCheckFailed' &&
            reasons.every((reason, index) => index === encounterWriteIndex ||
              (finalized && index === encounterWriteIndex + 2 && reason.Code === 'ConditionalCheckFailed') ||
              !reason.Code || reason.Code === 'None')) return false;
      }
      throw error;
    }
  }
  async claimPrescriptionEmail(slug: string, appointmentId: string, revision: number,
    recipientHash: string, actorSub: string, at: string,
    context: { clinicDate: string; patientId: string; doctorId: string; storedEmail: string }):
    Promise<'claimed' | 'pending' | 'accepted' | 'unknown' | 'recipient_changed' | 'stored_email_changed'> {
    const pk = `CLINIC#${slug}#PRESCRIPTION_EMAIL`;
    const sk = `APPOINTMENT#${appointmentId}#REV#${revision}`;
    try {
      await this.client.send(new TransactWriteItemsCommand({ TransactItems: [
        { ConditionCheck: { TableName: this.table,
          Key: { pk: s(`CLINIC#${slug}#PATIENTS`), sk: s(`PATIENT#${context.patientId}`) },
          ConditionExpression: 'attribute_exists(pk) AND id = :patient AND #email = :email',
          ExpressionAttributeNames: { '#email': 'email' },
          ExpressionAttributeValues: { ':patient': s(context.patientId), ':email': s(context.storedEmail) },
        } },
        { ConditionCheck: { TableName: this.table,
          Key: { pk: s(`CLINIC#${slug}#ENCOUNTERS#${context.clinicDate}`), sk: s(`APPOINTMENT#${appointmentId}`) },
          ConditionExpression: 'attribute_exists(pk) AND appointmentId = :appointment AND patientId = :patient AND doctorId = :doctor AND #status = :finalized AND #revision = :revision',
          ExpressionAttributeNames: { '#status': 'status', '#revision': 'revision' },
          ExpressionAttributeValues: { ':appointment': s(appointmentId), ':patient': s(context.patientId),
            ':doctor': s(context.doctorId), ':finalized': s('finalized'), ':revision': n(revision) },
        } },
        { Put: { TableName: this.table, Item: { pk: s(pk), sk: s(sk),
          appointmentId: s(appointmentId), revision: n(revision), recipientHash: s(recipientHash),
          status: s('pending'), claimedAt: s(at), actorSub: s(actorSub),
        }, ConditionExpression: 'attribute_not_exists(pk)' } },
        { Put: { TableName: this.table, Item: {
          pk: s(`CLINIC#${slug}#AUDIT`), sk: s(`${at}#${randomUUID()}`),
          action: s('prescription.email.requested'), actorSub: s(actorSub), targetId: s(appointmentId),
          at: s(at), revision: n(revision),
        }, ConditionExpression: 'attribute_not_exists(pk)' } },
      ] }));
      return 'claimed';
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'TransactionCanceledException') throw error;
      const reasons = (error as Error & { CancellationReasons?: Array<{ Code?: string }> }).CancellationReasons;
      if (reasons?.[0]?.Code === 'ConditionalCheckFailed') return 'stored_email_changed';
      const existing = await this.get(pk, sk);
      if (!existing) throw error;
      if (string(existing, 'recipientHash') !== recipientHash) return 'recipient_changed';
      const status = string(existing, 'status');
      if (status !== 'pending' && status !== 'accepted' && status !== 'unknown') throw error;
      return status;
    }
  }
  async markPrescriptionEmail(slug: string, appointmentId: string, revision: number,
    status: 'accepted' | 'unknown', at: string, messageId?: string): Promise<void> {
    const values: Item = { ':pending': s('pending'), ':status': s(status), ':at': s(at) };
    if (messageId) values[':messageId'] = s(messageId);
    await this.client.send(new TransactWriteItemsCommand({ TransactItems: [
      { Update: { TableName: this.table,
        Key: { pk: s(`CLINIC#${slug}#PRESCRIPTION_EMAIL`),
          sk: s(`APPOINTMENT#${appointmentId}#REV#${revision}`) },
        UpdateExpression: `SET #status = :status, updatedAt = :at${messageId ? ', messageId = :messageId' : ''}`,
        ConditionExpression: '#status = :pending', ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: values,
      } },
      { Put: { TableName: this.table, Item: {
        pk: s(`CLINIC#${slug}#AUDIT`), sk: s(`${at}#${randomUUID()}`),
        action: s(status === 'accepted' ? 'prescription.email.accepted' : 'prescription.email.unknown'),
        actorSub: s('system'), targetId: s(appointmentId), at: s(at), revision: n(revision),
      }, ConditionExpression: 'attribute_not_exists(pk)' } },
    ] }));
  }
}
