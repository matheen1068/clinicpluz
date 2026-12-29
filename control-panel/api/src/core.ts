import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

// These staff roles and record fields intentionally match clinic-auth-aws.
export const ROLES = ['clinic_admin', 'doctor', 'receptionist', 'nurse', 'lab_tech', 'billing', 'pharmacist'] as const;
export type Role = (typeof ROLES)[number];
export const MODULES = ['patient_intake', 'appointments', 'vitals', 'consultations', 'prescriptions', 'lab_reports', 'billing', 'email_notifications', 'pharmacy'] as const;
export type Module = (typeof MODULES)[number];
export type Entitlements = Record<Module, boolean>;

export interface CustomerRecord { id: string; displayName: string; createdAt: string; version: number }
export interface ClinicRecord {
  slug: string; displayName: string; active: boolean; version: number;
  customerId?: string; branchName?: string;
}
export interface BranchRecord extends ClinicRecord { customerId: string; branchName: string }
export interface Page<T> { items: T[]; nextKey: string | null }
export interface StaffRecord {
  clinicSlug: string; username: string; cognitoUsername: string; sub: string;
  displayName: string; role: Role; active: boolean; version: number;
  /** Set once the person is removed for good. The row stays so the username is never handed to someone else. */
  removed?: boolean;
}
export interface EntitlementsRecord { clinicSlug: string; modules: Entitlements; version: number }
export interface ProfileAccessRecord { clinicSlug: string; editRoles: Role[]; version: number }
export interface AuditEvent {
  id: string; clinicSlug: string; actorSub: string; action: string; target: string;
  at: string; changes: Record<string, string | boolean | number>;
}
export interface ActivityRecord {
  id: string; scope: string; at: string; actorSub: string; action: string; target: string;
  changes: Record<string, string | boolean | number>;
}
export interface OffboardingRecord {
  slug: string; status: 'waiting' | 'deleting' | 'failed'; requestedAt: string; deleteAfter: string;
  startedAt: string | null; version: number;
}
export interface DeletedClinic { slug: string; displayName: string; deletedAt: string }
/** An open clinic must keep an admin: either it is paused, or this other admin is still active. */
export interface AdminGuard { otherAdmin: string | null }
export type LoginInfo = { status: 'invited' | 'ready' | 'disabled' | 'needs_reset' | 'missing'; email: string | null; since: string | null };
export interface DeletionStarter { start(slug: string): Promise<void> }
export interface DiagnosticChange { id: string; at: string; action: string }
export interface DiagnosticChangePage { items: DiagnosticChange[]; hasMore: boolean }

export interface ControlRepository {
  getCustomer(id: string): Promise<CustomerRecord | null>;
  listCustomers(prefix: string, after: string | null): Promise<Page<CustomerRecord>>;
  createCustomer(customer: CustomerRecord, audit: AuditEvent): Promise<boolean>;
  getCustomerBranch(customerId: string, branchName: string): Promise<BranchRecord | null>;
  listCustomerBranches(customerId: string, after: string | null): Promise<Page<BranchRecord>>;
  listBranches(prefix: string, after: string | null): Promise<Page<BranchRecord>>;
  renameCustomer(previous: CustomerRecord, updated: CustomerRecord, audit: AuditEvent): Promise<boolean>;
  deleteCustomer(customer: CustomerRecord, audit: AuditEvent): Promise<boolean>;
  createBranch(branch: BranchRecord, entitlements: EntitlementsRecord, audit: AuditEvent, newCustomer?: CustomerRecord | null): Promise<boolean>;
  updateBranchDetails(previous: BranchRecord, updated: BranchRecord, audit: AuditEvent): Promise<boolean>;
  getOffboarding(slug: string): Promise<OffboardingRecord | null>;
  listOffboarding(after: string | null): Promise<Page<OffboardingRecord>>;
  listDeleted(after: string | null): Promise<Page<DeletedClinic>>;
  startOffboarding(clinic: ClinicRecord, expectedVersion: number, record: OffboardingRecord, audit: AuditEvent): Promise<boolean>;
  cancelOffboarding(record: OffboardingRecord, audit: AuditEvent): Promise<boolean>;
  setOffboardingStatus(record: OffboardingRecord, expectedVersion: number, audit: AuditEvent): Promise<boolean>;
  listActivity(slug: string | null, before: string | null): Promise<Page<ActivityRecord>>;
  adoptLegacyBranch(branch: BranchRecord, entitlements: EntitlementsRecord, audit: AuditEvent): Promise<boolean>;
  getClinic(slug: string): Promise<ClinicRecord | null>;
  getStaff(slug: string, username: string): Promise<StaffRecord | null>;
  listStaff(slug: string, after: string | null): Promise<Page<StaffRecord>>;
  getEntitlements(slug: string): Promise<EntitlementsRecord | null>;
  getProfileAccess(slug: string): Promise<ProfileAccessRecord | null>;
  replaceProfileAccess(record: ProfileAccessRecord, expectedVersion: number, audit: AuditEvent): Promise<boolean>;
  listRecentChanges(slug: string, from: string, to: string): Promise<DiagnosticChangePage>;
  createStaff(staff: StaffRecord, audit: AuditEvent): Promise<boolean>;
  replaceStaff(staff: StaffRecord, expectedVersion: number, guard: AdminGuard | null, audit: AuditEvent): Promise<boolean>;
  replaceEntitlements(record: EntitlementsRecord, expectedVersion: number, audit: AuditEvent): Promise<boolean>;
  setClinicState(clinic: ClinicRecord, expectedVersion: number, adminUsername: string | null, audit: AuditEvent): Promise<boolean>;
}
export interface StaffIdentity {
  lookup(cognitoUsername: string): Promise<{ sub: string } | null>;
  /** Creates a Cognito login and emails the invite; 'exists' when the username is taken. */
  invite(cognitoUsername: string, email: string): Promise<{ sub: string } | 'exists'>;
  /** Sends a fresh temporary password while the user has not yet set one. */
  resendInvite(cognitoUsername: string): Promise<boolean>;
  describe(cognitoUsername: string): Promise<LoginInfo>;
  setEmail(cognitoUsername: string, email: string): Promise<void>;
  /** Ends the current password and emails a new temporary one; false when the email could not be sent. */
  resetPassword(cognitoUsername: string): Promise<boolean>;
  /** Rolls back an invite whose membership record could not be written. */
  remove(cognitoUsername: string): Promise<void>;
}
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,63}$/;
export interface HttpInput {
  method: string; path: string; queryString?: string; headers: Record<string, string | undefined>;
  body?: string; isBase64Encoded?: boolean;
  // Only the API Gateway JWT authorizer adapter may populate these claims.
  verifiedJwtClaims?: Record<string, unknown>;
}
export interface HttpResult { statusCode: number; headers: Record<string, string>; body: string }
export interface AppConfig {
  publicOrigin: string; operatorIssuer: string; operatorClientId: string;
  allowedOperatorSubs: ReadonlySet<string>; cursorSigningKey: string; now?: () => Date;
}

const RESERVED = new Set(['admin', 'api', 'app', 'control', 'controlpanel', 'go', 'staging', 'www']);
const SLUG = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const USERNAME = /^[a-z0-9._@+-]{3,128}$/;
const COGNITO_USERNAME = /^[A-Za-z0-9._@+-]{3,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isRole = (value: unknown): value is Role => typeof value === 'string' && ROLES.some((role) => role === value);
const validSlug = (value: string): boolean => value.length <= 63 && SLUG.test(value) && !RESERVED.has(value);
const validUsername = (value: string): boolean => USERNAME.test(value);

function respond(statusCode: number, value: unknown): HttpResult {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    },
    body: JSON.stringify(value),
  };
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function hasOnly(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key)) && keys.every((key) => key in value);
}
function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim();
  return clean.length > 0 && clean.length <= max && !/[\u0000-\u001f\u007f]/.test(clean) ? clean : null;
}
function version(value: unknown): value is number {
  return Number.isSafeInteger(value) && typeof value === 'number' && value >= 1 && value < 1_000_000_000;
}
function body(input: HttpInput): Record<string, unknown> | null {
  if (input.isBase64Encoded || !input.headers['content-type']?.toLowerCase().startsWith('application/json') ||
      !input.body || input.body.length > 8192) return null;
  try { const parsed: unknown = JSON.parse(input.body); return object(parsed) ? parsed : null; }
  catch { return null; }
}
function entitlements(value: unknown): Entitlements | null {
  if (!object(value) || !hasOnly(value, [...MODULES])) return null;
  for (const module of MODULES) if (typeof value[module] !== 'boolean') return null;
  return value as Entitlements;
}
function noModules(): Entitlements {
  return Object.fromEntries(MODULES.map((module) => [module, false])) as Entitlements;
}
function validModules(modules: Entitlements): boolean {
  // Existing records can be used after intake/booking is disabled. Pharmacy's billing route
  // checks consultations separately, while a consultation fee can still be billed alone.
  return (!modules.vitals || modules.consultations) &&
    (!modules.prescriptions || modules.consultations) &&
    (!modules.pharmacy || (modules.billing && modules.consultations));
}
const DAY = 24 * 60 * 60 * 1000;
export const WAIT_DAYS = 7;
/** A delete that has run longer than this has died; the function itself is limited to 15 minutes. */
const DELETE_STALLED = 20 * 60 * 1000;
export function isInviteLogin(staff: StaffRecord): boolean { return staff.cognitoUsername === `${staff.clinicSlug}.${staff.username}`; }
async function everyPage<T>(load: (after: string | null) => Promise<Page<T>>, limit = 1000): Promise<T[]> {
  const items: T[] = [];
  let after: string | null = null;
  do {
    const page: Page<T> = await load(after);
    items.push(...page.items); after = page.nextKey;
    if (items.length > limit) throw new Error('Directory too large for one view');
  } while (after);
  return items;
}
async function eachLimited<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const index = next++; results[index] = await work(items[index]); }
  }));
  return results;
}
function moduleChanges(before: Entitlements, after: Entitlements): Record<string, string> {
  const changed = (on: boolean) => MODULES.filter((name) => before[name] !== after[name] && after[name] === on).join(',');
  return { turnedOn: changed(true), turnedOff: changed(false) };
}
function nameKey(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
}
function query(input: HttpInput, keys: string[]): Record<string, string> | null {
  const params = new URLSearchParams(input.queryString ?? '');
  if ([...params.keys()].some((key) => !keys.includes(key) || params.getAll(key).length !== 1)) return null;
  return Object.fromEntries(params);
}
function signCursor(config: AppConfig, scope: string, filter: string, lastKey: string): string {
  const payload = Buffer.from(JSON.stringify({ v: 1, scope, filter, lastKey })).toString('base64url');
  const mac = createHmac('sha256', config.cursorSigningKey).update(`control-cursor-v1:${payload}`).digest('base64url');
  return `${payload}.${mac}`;
}
function readCursor(config: AppConfig, cursor: string | undefined, scope: string, filter: string): string | null | undefined {
  if (cursor === undefined) return null;
  if (cursor.length > 512 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(cursor)) return undefined;
  const [payload, mac] = cursor.split('.');
  const expected = createHmac('sha256', config.cursorSigningKey).update(`control-cursor-v1:${payload}`).digest();
  const actual = Buffer.from(mac, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return undefined;
  try {
    const decoded: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return object(decoded) && decoded.v === 1 && decoded.scope === scope && decoded.filter === filter &&
      typeof decoded.lastKey === 'string' && decoded.lastKey.length > 0 && decoded.lastKey.length <= 256
      ? decoded.lastKey : undefined;
  } catch { return undefined; }
}
function publicStaff(staff: StaffRecord) {
  return { clinicSlug: staff.clinicSlug, username: staff.username, displayName: staff.displayName,
    role: staff.role, active: staff.active, version: staff.version, removed: staff.removed === true };
}
function matchesBranch(clinic: ClinicRecord, indexed: BranchRecord | null): boolean {
  return indexed !== null && indexed.slug === clinic.slug && indexed.customerId === clinic.customerId &&
    indexed.branchName === clinic.branchName && indexed.displayName === clinic.displayName &&
    indexed.active === clinic.active && indexed.version === clinic.version;
}

export function createControlApp(repo: ControlRepository, identity: StaffIdentity, config: AppConfig, deletion: DeletionStarter) {
  const origin = new URL(config.publicOrigin);
  const issuer = new URL(config.operatorIssuer);
  if (origin.protocol !== 'https:' || origin.origin !== config.publicOrigin ||
      issuer.protocol !== 'https:' || issuer.href !== config.operatorIssuer ||
      !config.operatorClientId || config.allowedOperatorSubs.size === 0 ||
      config.cursorSigningKey.length < 32) {
    throw new Error('Invalid Control Panel configuration');
  }
  const now = config.now ?? (() => new Date());
  const audit = (actorSub: string, slug: string, action: string, target: string,
    changes: AuditEvent['changes']): AuditEvent => ({
    id: randomUUID(), clinicSlug: slug, actorSub, action, target, at: now().toISOString(), changes,
  });
  const paged = <T>(scope: string, filter: string, page: Page<T>) => ({
    items: page.items,
    nextCursor: page.nextKey ? signCursor(config, scope, filter, page.nextKey) : null,
  });

  const showActivity = (actor: string) => ({ id, scope, at, actorSub, action, target, changes }: ActivityRecord) => ({
    id, at, action, target, changes, byYou: actorSub === actor, clinicSlug: scope.startsWith('CUSTOMER#') ? null : scope,
  });
  const showOffboarding = (record: OffboardingRecord) => ({ status: record.status, requestedAt: record.requestedAt,
    deleteAfter: record.deleteAfter, version: record.version,
    canDelete: Date.parse(record.deleteAfter) <= now().getTime() && (record.status !== 'deleting' ||
      now().getTime() - Date.parse(record.startedAt ?? record.requestedAt) > DELETE_STALLED) });

  async function invite(actor: string, slug: string, request: Record<string, unknown>):
  Promise<{ staff: StaffRecord } | { status: number; error: string; code: string }> {
    const displayName = text(request.displayName, 120);
    if (typeof request.username !== 'string' || !validUsername(request.username) ||
        typeof request.email !== 'string' || !EMAIL.test(request.email.trim()) || request.email.length > 254 ||
        !displayName || !isRole(request.role)) return { status: 400, error: 'Invalid staff invite', code: 'invalid' };
    if (await repo.getStaff(slug, request.username)) return { status: 409, error: 'Username already used in this clinic', code: 'staff_exists' };
    // Clinic-prefixed Cognito username keeps logins unique across clinics.
    const cognitoUsername = `${slug}.${request.username}`;
    if (!COGNITO_USERNAME.test(cognitoUsername)) return { status: 400, error: 'Invalid staff invite', code: 'invalid' };
    const invited = await identity.invite(cognitoUsername, request.email.trim().toLowerCase());
    if (invited === 'exists') return { status: 409, error: 'Login already exists', code: 'login_exists' };
    const staff: StaffRecord = { clinicSlug: slug, username: request.username, cognitoUsername, sub: invited.sub,
      displayName, role: request.role, active: true, version: 1 };
    let created = false;
    try {
      created = await repo.createStaff(staff, audit(actor, slug, 'staff.invited', staff.username, { role: staff.role, active: true, name: displayName }));
    } finally {
      if (!created) await identity.remove(cognitoUsername).catch(() => undefined);
    }
    return created ? { staff } : { status: 409, error: 'Staff already exists or clinic changed', code: 'staff_exists' };
  }

  async function overview() {
    const [branches, customers, leaving, deleted] = await Promise.all([
      everyPage((after) => repo.listBranches('', after)), everyPage((after) => repo.listCustomers('', after)),
      everyPage((after) => repo.listOffboarding(after)), everyPage((after) => repo.listDeleted(after)),
    ]);
    const clinics = await eachLimited(branches, 8, async (branch) => {
      const [saved, staff] = await Promise.all([repo.getEntitlements(branch.slug),
        everyPage((after) => repo.listStaff(branch.slug, after))]);
      const record = leaving.find((item) => item.slug === branch.slug);
      if (!saved && !record) {
        if (await repo.getClinic(branch.slug)) throw new Error('Missing entitlements');
        return null; // Deleted between the two reads.
      }
      const active = staff.filter((person) => person.active);
      return { ...branch, customerName: customers.find((item) => item.id === branch.customerId)?.displayName ?? '',
        // A clinic that is being deleted right now loses this row before its own.
        modules: saved?.modules ?? noModules(), activePeople: active.length,
        activeAdmins: active.filter((person) => person.role === 'clinic_admin').length,
        offboarding: record ? showOffboarding(record) : null };
    });
    return { clinics: clinics.filter((item) => item !== null), customers, deleted, waitDays: WAIT_DAYS };
  }

  return {
    async handle(input: HttpInput): Promise<HttpResult> {
      try {
        // API Gateway must verify the JWT signature, issuer and audience before
        // its authorizer claims reach this adapter. Headers never supply identity.
        const claims = input.verifiedJwtClaims;
        if (!claims || claims.token_use !== 'access' || claims.iss !== config.operatorIssuer ||
            claims.client_id !== config.operatorClientId || typeof claims.sub !== 'string' ||
            !config.allowedOperatorSubs.has(claims.sub)) return respond(403, { error: 'Operator access denied' });
        const actor = claims.sub;
        if (input.headers.origin && input.headers.origin !== config.publicOrigin) return respond(403, { error: 'Origin rejected' });
        if (input.method !== 'GET' && input.headers.origin !== config.publicOrigin) return respond(403, { error: 'Origin rejected' });

        if (input.method === 'GET' && input.path === '/api/control/overview') return respond(200, await overview());
        if (input.method === 'GET' && input.path === '/api/control/people') {
          const params = query(input, ['cursor']);
          const after = params ? readCursor(config, params.cursor, 'people', '') : undefined;
          if (after === undefined) return respond(400, { error: 'Invalid cursor' });
          const page = await repo.listBranches('', after);
          const people = await eachLimited(page.items, 8, (branch) => everyPage((next) => repo.listStaff(branch.slug, next)));
          return respond(200, paged('people', '', { items: people.flat().map(publicStaff), nextKey: page.nextKey }));
        }
        if (input.method === 'GET' && input.path === '/api/control/activity') {
          const params = query(input, ['cursor']);
          const before = params ? readCursor(config, params.cursor, 'activity', '') : undefined;
          if (before === undefined) return respond(400, { error: 'Invalid cursor' });
          const page = await repo.listActivity(null, before);
          return respond(200, paged('activity', '', { items: page.items.map(showActivity(actor)), nextKey: page.nextKey }));
        }
        if (input.method === 'POST' && input.path === '/api/control/onboarding') {
          const request = body(input);
          const owner = request && object(request.owner) ? request.owner : null;
          const admin = request && object(request.admin) ? request.admin : null;
          const displayName = request && text(request.displayName, 120);
          const branchName = request && text(request.branchName, 120);
          const modules = request && entitlements(request.modules);
          const ownerName = owner && hasOnly(owner, ['displayName']) ? text(owner.displayName, 120) : null;
          const ownerId = owner && hasOnly(owner, ['id']) && typeof owner.id === 'string' && UUID.test(owner.id) ? owner.id : null;
          if (!request || !hasOnly(request, ['owner', 'slug', 'displayName', 'branchName', 'modules', 'admin', 'open']) ||
              (!ownerName && !ownerId) || typeof request.slug !== 'string' || !validSlug(request.slug) || !displayName || !branchName ||
              !modules || !validModules(modules) || typeof request.open !== 'boolean' || !admin ||
              !hasOnly(admin, ['displayName', 'username', 'email']) || !text(admin.displayName, 120) ||
              typeof admin.username !== 'string' || !validUsername(admin.username) || typeof admin.email !== 'string' ||
              !EMAIL.test(admin.email.trim()) || admin.email.length > 254) return respond(400, { error: 'Invalid clinic', code: 'invalid' });
          const existing = ownerId ? await repo.getCustomer(ownerId) : null;
          if (ownerId && !existing) return respond(404, { error: 'Customer not found', code: 'owner_missing' });
          if (existing && await repo.getCustomerBranch(existing.id, nameKey(branchName))) {
            return respond(409, { error: 'Branch name already used', code: 'branch_exists' });
          }
          const customer: CustomerRecord = existing ?? { id: randomUUID(), displayName: ownerName!, createdAt: now().toISOString(), version: 1 };
          const branch: BranchRecord = { slug: request.slug, customerId: customer.id, branchName, displayName, active: false, version: 1 };
          const saved: EntitlementsRecord = { clinicSlug: branch.slug, modules, version: 1 };
          const created = await repo.createBranch(branch, saved, audit(actor, branch.slug, 'branch.created', branch.slug,
            { name: displayName, owner: customer.displayName, turnedOn: MODULES.filter((name) => modules[name]).join(',') }), existing ? null : customer);
          if (!created) return respond(409, { error: 'Web name already used', code: 'slug_exists' });
          // From here the clinic exists. A problem with the invite is reported, and finished from the clinic's page.
          let invited: Awaited<ReturnType<typeof invite>>;
          try { invited = await invite(actor, branch.slug, { ...admin, role: 'clinic_admin' }); }
          catch { invited = { status: 503, error: 'Invite failed', code: 'invite_failed' }; }
          let open = false;
          if ('staff' in invited && request.open) {
            open = await repo.setClinicState({ ...branch, active: true, version: 2 }, 1, invited.staff.username,
              audit(actor, branch.slug, 'clinic.state_changed', branch.slug, { active: true, version: 2 })).catch(() => false);
          }
          return respond(201, { slug: branch.slug, customerId: customer.id, open, inviteProblem: 'staff' in invited ? null : invited.code });
        }

        if (input.method === 'POST' && input.path === '/api/control/customers') {
          const request = body(input);
          if (!request || !hasOnly(request, ['displayName']) || !text(request.displayName, 120)) {
            return respond(400, { error: 'Invalid customer' });
          }
          const customer: CustomerRecord = {
            id: randomUUID(), displayName: text(request.displayName, 120)!,
            createdAt: now().toISOString(), version: 1,
          };
          const created = await repo.createCustomer(customer,
            audit(actor, `CUSTOMER#${customer.id}`, 'customer.created', customer.id, { name: customer.displayName }));
          return created ? respond(201, { customer }) : respond(409, { error: 'Customer changed; retry' });
        }
        if (input.method === 'GET' && input.path === '/api/control/customers') {
          const params = query(input, ['prefix', 'cursor']);
          if (!params || (params.prefix !== undefined && params.prefix.length > 80)) return respond(400, { error: 'Invalid search' });
          const prefix = nameKey(params.prefix ?? '');
          if (prefix && !text(prefix, 80)) return respond(400, { error: 'Invalid search' });
          const after = readCursor(config, params.cursor, 'customers', prefix);
          if (after === undefined) return respond(400, { error: 'Invalid cursor' });
          return respond(200, paged('customers', prefix, await repo.listCustomers(prefix, after)));
        }
        if (input.method === 'GET' && input.path === '/api/control/branches') {
          const params = query(input, ['prefix', 'cursor']);
          const prefix = params?.prefix ?? '';
          if (!params || prefix.length > 63 || !/^[a-z0-9-]*$/.test(prefix)) return respond(400, { error: 'Invalid search' });
          const after = readCursor(config, params.cursor, 'branches', prefix);
          if (after === undefined) return respond(400, { error: 'Invalid cursor' });
          return respond(200, paged('branches', prefix, await repo.listBranches(prefix, after)));
        }
        const customerRoute = /^\/api\/control\/customers\/([0-9a-f-]+)(?:\/branches(?:\/([a-z0-9-]+))?)?$/.exec(input.path);
        if (customerRoute && UUID.test(customerRoute[1])) {
          const customerId = customerRoute[1];
          const customer = await repo.getCustomer(customerId);
          if (!customer) return respond(404, { error: 'Customer not found' });
          if (!input.path.includes('/branches')) {
            if (input.method === 'GET') return respond(200, { customer });
            const request = body(input);
            if (input.method !== 'PATCH' && input.method !== 'POST') return respond(404, { error: 'Not found' });
            if (!request || !version(request.expectedVersion)) return respond(400, { error: 'Invalid customer change' });
            if (customer.version !== request.expectedVersion) return respond(409, { error: 'Customer changed; refresh and retry', code: 'version_conflict' });
            if (input.method === 'PATCH') {
              const displayName = text(request.displayName, 120);
              if (!hasOnly(request, ['expectedVersion', 'displayName']) || !displayName) return respond(400, { error: 'Invalid customer change' });
              const updated: CustomerRecord = { ...customer, displayName, version: customer.version + 1 };
              return await repo.renameCustomer(customer, updated, audit(actor, `CUSTOMER#${customer.id}`, 'customer.renamed', customer.id,
                { name: displayName, was: customer.displayName })) ? respond(200, { customer: updated })
                : respond(409, { error: 'Customer changed; refresh and retry', code: 'version_conflict' });
            }
            if (!hasOnly(request, ['expectedVersion', 'remove']) || request.remove !== true) return respond(400, { error: 'Invalid customer change' });
            if ((await repo.listCustomerBranches(customerId, null)).items.length) return respond(409, { error: 'Customer still has clinics', code: 'has_clinics' });
            return await repo.deleteCustomer(customer, audit(actor, `CUSTOMER#${customer.id}`, 'customer.removed', customer.id,
              { name: customer.displayName })) ? respond(200, { removed: true })
              : respond(409, { error: 'Customer changed; refresh and retry', code: 'version_conflict' });
          }
          const branchSlug = customerRoute[2];
          if (branchSlug && validSlug(branchSlug) && input.method === 'GET') {
            const clinic = await repo.getClinic(branchSlug);
            if (!clinic || clinic.customerId !== customerId || !clinic.branchName) return respond(404, { error: 'Branch not found' });
            const indexed = await repo.getCustomerBranch(customerId, nameKey(clinic.branchName));
            if (!matchesBranch(clinic, indexed)) throw new Error('Broken branch index');
            const modules = await repo.getEntitlements(branchSlug);
            if (!modules) throw new Error('Missing entitlements');
            return respond(200, { branch: clinic as BranchRecord, entitlements: modules });
          }
          if (branchSlug === 'adopt' && input.method === 'POST') {
            const request = body(input);
            if (!request || !hasOnly(request, ['slug', 'branchName', 'expectedDisplayName', 'expectedActive',
              'expectedClinicVersion', 'expectedEntitlementsVersion', 'expectedModules']) ||
                typeof request.slug !== 'string' || !validSlug(request.slug) ||
                !text(request.branchName, 120) || !text(request.expectedDisplayName, 120) ||
                typeof request.expectedActive !== 'boolean' || !version(request.expectedClinicVersion) ||
                !version(request.expectedEntitlementsVersion) || !entitlements(request.expectedModules)) {
              return respond(400, { error: 'Invalid legacy branch snapshot' });
            }
            const legacy = await repo.getClinic(request.slug);
            const existingModules = await repo.getEntitlements(request.slug);
            if (!legacy || legacy.customerId || !existingModules ||
                legacy.displayName !== request.expectedDisplayName || legacy.active !== request.expectedActive ||
                legacy.version !== request.expectedClinicVersion ||
                existingModules.version !== request.expectedEntitlementsVersion ||
                MODULES.some((name) => existingModules.modules[name] !== (request.expectedModules as Entitlements)[name])) {
              return respond(409, { error: 'Legacy clinic changed; review and retry' });
            }
            const branch: BranchRecord = { ...legacy, customerId, branchName: text(request.branchName, 120)! };
            const applied = await repo.adoptLegacyBranch(branch, existingModules,
              audit(actor, branch.slug, 'branch.legacy_adopted', branch.slug,
                { customerId, active: branch.active, version: branch.version }));
            return applied ? respond(200, { branch, entitlements: existingModules })
              : respond(409, { error: 'Legacy clinic or branch name changed; review and retry' });
          }
          if (!branchSlug && input.method === 'GET') {
            const params = query(input, ['cursor']);
            if (!params) return respond(400, { error: 'Invalid search' });
            const after = readCursor(config, params.cursor, `customer-branches:${customerId}`, '');
            if (after === undefined) return respond(400, { error: 'Invalid cursor' });
            return respond(200, paged(`customer-branches:${customerId}`, '', await repo.listCustomerBranches(customerId, after)));
          }
          if (!branchSlug && input.method === 'POST') {
            const request = body(input);
            const branchName = request && text(request.branchName, 120);
            const displayName = request && text(request.displayName, 120);
            if (!request || !hasOnly(request, ['slug', 'branchName', 'displayName']) ||
                typeof request.slug !== 'string' || !validSlug(request.slug) || !branchName || !displayName) {
              return respond(400, { error: 'Invalid branch' });
            }
            const branch: BranchRecord = { slug: request.slug, customerId, branchName,
              displayName, active: false, version: 1 };
            const modules: EntitlementsRecord = { clinicSlug: branch.slug, modules: noModules(), version: 1 };
            const created = await repo.createBranch(branch, modules,
              audit(actor, branch.slug, 'branch.created', branch.slug, { customerId, active: false }));
            return created ? respond(201, { branch, entitlements: modules })
              : respond(409, { error: 'Branch name or slug already exists' });
          }
          return respond(404, { error: 'Not found' });
        }
        const globalBranchRoute = /^\/api\/control\/branches\/([a-z0-9-]+)$/.exec(input.path);
        if (globalBranchRoute && validSlug(globalBranchRoute[1]) && input.method === 'GET') {
          const branch = await repo.getClinic(globalBranchRoute[1]);
          if (!branch?.customerId || !branch.branchName) return respond(404, { error: 'Branch not found' });
          const indexed = await repo.getCustomerBranch(branch.customerId, nameKey(branch.branchName));
          if (!matchesBranch(branch, indexed)) throw new Error('Broken branch index');
          const modules = await repo.getEntitlements(branch.slug);
          if (!modules) throw new Error('Missing entitlements');
          return respond(200, { branch, entitlements: modules });
        }

        const diagnosticsRoute = /^\/api\/control\/branches\/([a-z0-9-]+)\/diagnostics$/.exec(input.path);
        if (diagnosticsRoute && validSlug(diagnosticsRoute[1]) && input.method === 'GET') {
          if (!query(input, [])) return respond(400, { error: 'Invalid diagnostics query' });
          const slug = diagnosticsRoute[1];
          const branch = await repo.getClinic(slug);
          if (!branch?.customerId || !branch.branchName) return respond(404, { error: 'Branch not found' });
          const indexed = await repo.getCustomerBranch(branch.customerId, nameKey(branch.branchName));
          if (!matchesBranch(branch, indexed)) throw new Error('Broken branch index');
          const checkedAt = now().toISOString();
          const from = new Date(Date.parse(checkedAt) - 7 * 24 * 60 * 60 * 1000).toISOString();
          const [modules, staff, recentChanges] = await Promise.all([
            repo.getEntitlements(slug), repo.listStaff(slug, null), repo.listRecentChanges(slug, from, checkedAt),
          ]);
          const activeAdmin = staff.items.some((member) => member.active && member.role === 'clinic_admin')
            ? 'present' : staff.nextKey ? 'unknown' : 'missing';
          return respond(200, {
            branch, checkedAt,
            configuration: {
              entitlements: { state: modules ? 'present' : 'missing', version: modules?.version ?? null,
                enabledModules: MODULES.filter((name) => modules?.modules[name] === true) },
              staff: { sampledCount: staff.items.length, hasMore: staff.nextKey !== null, activeAdmin },
            },
            recentChanges: { from, to: checkedAt, ...recentChanges },
            telemetry: {
              clinicAuth: { state: 'not_instrumented' },
              clinicWorkflow: { state: 'not_instrumented' },
              emailDelivery: { state: 'not_instrumented' },
            },
          });
        }

        const route = /^\/api\/control\/clinics\/([a-z0-9-]+)(?:\/(staff(?:\/([a-z0-9._@+-]+)(?:\/(resend-invite|reset-password|email|remove))?)?|modules|state|profile-access|details|activity|logins|offboarding(?:\/(?:cancel|delete))?))?$/.exec(input.path);
        if (!route || !validSlug(route[1])) return respond(404, { error: 'Not found' });
        const slug = route[1];
        const endpoint = route[2] ?? '';
        const username = route[3];
        const personAction = route[4];
        const clinic = await repo.getClinic(slug);
        if (!clinic) return respond(404, { error: 'Clinic not found' });
        const leaving = await repo.getOffboarding(slug);
        if (input.method !== 'GET' && leaving && !endpoint.startsWith('offboarding')) {
          return respond(409, { error: 'Clinic is being off-boarded', code: 'offboarding' });
        }

        if (input.method === 'GET' && endpoint === 'activity') {
          const params = query(input, ['cursor']);
          const before = params ? readCursor(config, params.cursor, `activity:${slug}`, '') : undefined;
          if (before === undefined) return respond(400, { error: 'Invalid cursor' });
          const page = await repo.listActivity(slug, before);
          return respond(200, paged(`activity:${slug}`, '', { items: page.items.map(showActivity(actor)), nextKey: page.nextKey }));
        }
        if (input.method === 'GET' && endpoint === 'logins') {
          const people = (await everyPage((after) => repo.listStaff(slug, after))).filter((person) => !person.removed);
          const logins = await eachLimited(people, 5, async (person) => [person.username, await identity.describe(person.cognitoUsername)] as const);
          return respond(200, { logins: Object.fromEntries(logins) });
        }
        if (input.method === 'PATCH' && endpoint === 'details') {
          const request = body(input);
          const displayName = request && text(request.displayName, 120);
          const branchName = request && text(request.branchName, 120);
          if (!request || !hasOnly(request, ['expectedVersion', 'displayName', 'branchName']) || !version(request.expectedVersion) ||
              !displayName || !branchName) return respond(400, { error: 'Invalid clinic details' });
          if (!clinic.customerId || !clinic.branchName) return respond(409, { error: 'Clinic has no owner yet', code: 'no_owner' });
          if (clinic.version !== request.expectedVersion) return respond(409, { error: 'Clinic changed; refresh and retry', code: 'version_conflict' });
          if (nameKey(branchName) !== nameKey(clinic.branchName) && await repo.getCustomerBranch(clinic.customerId, nameKey(branchName))) {
            return respond(409, { error: 'Branch name already used', code: 'branch_exists' });
          }
          const updated = { ...clinic, displayName, branchName, version: clinic.version + 1 } as BranchRecord;
          return await repo.updateBranchDetails(clinic as BranchRecord, updated, audit(actor, slug, 'branch.renamed', slug,
            { name: displayName, was: clinic.displayName, branch: branchName })) ? respond(200, { clinic: updated })
            : respond(409, { error: 'Clinic changed; refresh and retry', code: 'version_conflict' });
        }
        if (input.method === 'POST' && endpoint === 'offboarding') {
          const request = body(input);
          if (!request || !hasOnly(request, ['expectedVersion']) || !version(request.expectedVersion)) return respond(400, { error: 'Invalid off-boarding' });
          if (!clinic.customerId) return respond(409, { error: 'Clinic has no owner yet', code: 'no_owner' });
          if (leaving) return respond(409, { error: 'Already off-boarding', code: 'offboarding' });
          if (clinic.version !== request.expectedVersion) return respond(409, { error: 'Clinic changed; refresh and retry', code: 'version_conflict' });
          const record: OffboardingRecord = { slug, status: 'waiting', requestedAt: now().toISOString(),
            deleteAfter: new Date(now().getTime() + WAIT_DAYS * DAY).toISOString(), startedAt: null, version: 1 };
          const paused: ClinicRecord = { ...clinic, active: false, version: clinic.version + 1 };
          return await repo.startOffboarding(paused, clinic.version, record, audit(actor, slug, 'offboarding.started', slug,
            { deleteAfter: record.deleteAfter })) ? respond(200, { clinic: paused, offboarding: showOffboarding(record) })
            : respond(409, { error: 'Clinic changed; refresh and retry', code: 'version_conflict' });
        }
        if (input.method === 'POST' && endpoint === 'offboarding/cancel') {
          if (!leaving) return respond(409, { error: 'Not off-boarding', code: 'not_offboarding' });
          return leaving.status === 'waiting' && await repo.cancelOffboarding(leaving, audit(actor, slug, 'offboarding.cancelled', slug, {}))
            ? respond(200, { cancelled: true }) : respond(409, { error: 'Deletion already started', code: 'deleting' });
        }
        if (input.method === 'POST' && endpoint === 'offboarding/delete') {
          const request = body(input);
          if (!request || !hasOnly(request, ['confirmSlug']) || request.confirmSlug !== slug) return respond(400, { error: 'Type the web name to confirm', code: 'confirm' });
          if (!leaving) return respond(409, { error: 'Not off-boarding', code: 'not_offboarding' });
          if (clinic.active || !showOffboarding(leaving).canDelete) return respond(409, { error: 'Not ready to delete', code: 'too_early' });
          const started: OffboardingRecord = { ...leaving, status: 'deleting', startedAt: now().toISOString(), version: leaving.version + 1 };
          if (!await repo.setOffboardingStatus(started, leaving.version, audit(actor, slug, 'deletion.started', slug, { name: clinic.displayName }))) {
            return respond(409, { error: 'Off-boarding changed; refresh and retry', code: 'version_conflict' });
          }
          try { await deletion.start(slug); } catch {
            await repo.setOffboardingStatus({ ...started, status: 'failed', version: started.version + 1 }, started.version,
              audit(actor, slug, 'deletion.failed', slug, {}));
            return respond(503, { error: 'Deletion could not start', code: 'delete_failed' });
          }
          return respond(202, { offboarding: showOffboarding(started) });
        }

        if (input.method === 'GET' && endpoint === '') {
          const modules = await repo.getEntitlements(slug);
          if (!modules) throw new Error('Missing entitlements');
          return respond(200, { clinic, entitlements: modules, offboarding: leaving ? showOffboarding(leaving) : null });
        }
        if (input.method === 'GET' && endpoint === 'profile-access') {
          const saved = await repo.getProfileAccess(slug);
          return respond(200, { profileAccess: saved ?? {
            clinicSlug: slug, editRoles: ['clinic_admin', 'receptionist', 'doctor'], version: 0,
          } });
        }
        if (input.method === 'PUT' && endpoint === 'profile-access') {
          const request = body(input);
          if (!request || !hasOnly(request, ['expectedVersion', 'editRoles']) ||
              !Number.isSafeInteger(request.expectedVersion) || (request.expectedVersion as number) < 0 ||
              !Array.isArray(request.editRoles) || request.editRoles.length > ROLES.length ||
              request.editRoles.some((role: unknown) => !isRole(role)) ||
              new Set(request.editRoles).size !== request.editRoles.length) {
            return respond(400, { error: 'Invalid clinic profile access' });
          }
          const previous = await repo.getProfileAccess(slug);
          if ((previous?.version ?? 0) !== request.expectedVersion) {
            return respond(409, { error: 'Clinic profile access changed; refresh and retry' });
          }
          const updated: ProfileAccessRecord = { clinicSlug: slug,
            editRoles: request.editRoles as Role[], version: (request.expectedVersion as number) + 1 };
          const applied = await repo.replaceProfileAccess(updated, request.expectedVersion as number,
            audit(actor, slug, 'profile_access.replaced', slug,
              { version: updated.version, editRoles: updated.editRoles.join(',') }));
          return applied ? respond(200, { profileAccess: updated })
            : respond(409, { error: 'Clinic profile access changed; refresh and retry' });
        }
        if (input.method === 'GET' && endpoint === 'staff') {
          const params = query(input, ['cursor']);
          if (!params) return respond(400, { error: 'Invalid search' });
          const after = readCursor(config, params.cursor, `staff:${slug}`, '');
          if (after === undefined) return respond(400, { error: 'Invalid cursor' });
          const page = await repo.listStaff(slug, after);
          return respond(200, paged(`staff:${slug}`, '', {
            items: page.items.map(publicStaff), nextKey: page.nextKey,
          }));
        }
        if (input.method === 'GET' && endpoint === `staff/${username}` && username && validUsername(username)) {
          const staff = await repo.getStaff(slug, username);
          return staff ? respond(200, { staff: publicStaff(staff) }) : respond(404, { error: 'Staff not found' });
        }
        if (input.method === 'POST' && endpoint === 'staff') {
          const request = body(input);
          if (request && Object.prototype.hasOwnProperty.call(request, 'email')) {
            // Invite flow: the platform creates the login and emails a temporary password.
            if (!hasOnly(request, ['username', 'email', 'displayName', 'role'])) return respond(400, { error: 'Invalid staff invite', code: 'invalid' });
            const outcome = await invite(actor, slug, request);
            return 'staff' in outcome ? respond(201, { staff: publicStaff(outcome.staff), clinicLoginPath: `/clinic/${slug}/login/` })
              : respond(outcome.status, { error: outcome.error, code: outcome.code });
          }
          if (!request || !hasOnly(request, ['username', 'cognitoUsername', 'displayName', 'role']) ||
              typeof request.username !== 'string' || !validUsername(request.username) ||
              typeof request.cognitoUsername !== 'string' || !COGNITO_USERNAME.test(request.cognitoUsername) ||
              !text(request.displayName, 120) || !isRole(request.role)) return respond(400, { error: 'Invalid staff member', code: 'invalid' });
          const found = await identity.lookup(request.cognitoUsername);
          if (!found || !found.sub) return respond(409, { error: 'Staff identity is not active and confirmed', code: 'identity_not_found' });
          const staff: StaffRecord = {
            clinicSlug: slug, username: request.username, cognitoUsername: request.cognitoUsername,
            sub: found.sub, displayName: text(request.displayName, 120)!, role: request.role,
            active: true, version: 1,
          };
          const created = await repo.createStaff(staff, audit(actor, slug, 'staff.created', staff.username,
            { role: staff.role, active: true }));
          return created ? respond(201, { staff: publicStaff(staff) }) : respond(409, { error: 'Staff already exists or clinic changed', code: 'staff_exists' });
        }
        const protectAdmin = async (person: StaffRecord): Promise<AdminGuard | null | 'last_admin'> => {
          if (!person.active || person.role !== 'clinic_admin') return null;
          const other = (await everyPage((after) => repo.listStaff(slug, after))).find((item) =>
            item.active && item.role === 'clinic_admin' && item.username !== person.username);
          if (other) return { otherAdmin: other.username };
          return clinic.active ? 'last_admin' : { otherAdmin: null };
        };
        const lastAdmin = () => respond(409, { error: 'This is the only admin of an open clinic', code: 'last_admin' });
        if (input.method === 'POST' && personAction && username && validUsername(username)) {
          const person = await repo.getStaff(slug, username);
          if (!person || person.removed) return respond(404, { error: 'Staff not found' });
          const request = body(input);
          if (!request) return respond(400, { error: 'Invalid staff change' });
          const note = (action: string, changes: AuditEvent['changes'] = {}) => audit(actor, slug, action, username, { name: person.displayName, ...changes });
          const bump = (action: string) => repo.replaceStaff({ ...person, version: person.version + 1 }, person.version, null, note(action));
          if (personAction === 'remove') {
            if (!hasOnly(request, ['expectedVersion']) || !version(request.expectedVersion)) return respond(400, { error: 'Invalid staff change' });
            if (person.version !== request.expectedVersion) return respond(409, { error: 'Staff changed; refresh and retry', code: 'version_conflict' });
            const guard = await protectAdmin(person);
            if (guard === 'last_admin') return lastAdmin();
            const removed: StaffRecord = { ...person, active: false, removed: true, version: person.version + 1 };
            if (!await repo.replaceStaff(removed, person.version, guard, note('staff.removed'))) {
              return respond(409, { error: 'Staff changed; refresh and retry', code: 'version_conflict' });
            }
            // Access is already gone. A shared login that ClinicPluz did not create for this clinic is left alone.
            const loginDeleted = isInviteLogin(person) && await identity.remove(person.cognitoUsername).then(() => true, () => false);
            return respond(200, { staff: publicStaff(removed), loginDeleted });
          }
          if (!person.active) return respond(409, { error: 'Access is off', code: 'access_off' });
          if (personAction === 'resend-invite') {
            if (!hasOnly(request, [])) return respond(400, { error: 'Invalid staff change' });
            const sent = await identity.resendInvite(person.cognitoUsername);
            if (sent) await bump('staff.invite_resent');
            return sent ? respond(200, { sent: true }) : respond(409, { error: 'This person already set a password', code: 'already_set' });
          }
          if (!isInviteLogin(person)) return respond(409, { error: 'This login is managed outside this clinic', code: 'external_login' });
          if (personAction === 'reset-password') {
            if (!hasOnly(request, [])) return respond(400, { error: 'Invalid staff change' });
            const sent = await identity.resetPassword(person.cognitoUsername);
            await bump('staff.password_reset');
            return respond(200, { sent });
          }
          if (!hasOnly(request, ['email']) || typeof request.email !== 'string' || !EMAIL.test(request.email.trim()) || request.email.length > 254) {
            return respond(400, { error: 'Invalid email', code: 'invalid' });
          }
          await identity.setEmail(person.cognitoUsername, request.email.trim().toLowerCase());
          // Someone who never signed in is waiting for an email that went to the wrong address, so send it again.
          const resent = await identity.resendInvite(person.cognitoUsername);
          await bump('staff.email_changed');
          return respond(200, { resent });
        }
        if (input.method === 'PATCH' && endpoint === `staff/${username}` && username && validUsername(username)) {
          const request = body(input);
          if (!request || !hasOnly(request, ['expectedVersion', 'displayName', 'role', 'active']) ||
              !version(request.expectedVersion) || !text(request.displayName, 120) ||
              !isRole(request.role) || typeof request.active !== 'boolean') return respond(400, { error: 'Invalid staff change' });
          const previous = await repo.getStaff(slug, username);
          if (!previous || previous.removed) return respond(404, { error: 'Staff not found' });
          if (previous.version !== request.expectedVersion) return respond(409, { error: 'Staff changed; refresh and retry', code: 'version_conflict' });
          const updated: StaffRecord = { ...previous, displayName: text(request.displayName, 120)!,
            role: request.role, active: request.active, version: previous.version + 1 };
          const guard = !updated.active || updated.role !== 'clinic_admin' ? await protectAdmin(previous) : null;
          if (guard === 'last_admin') return lastAdmin();
          const applied = await repo.replaceStaff(updated, previous.version, guard, audit(actor, slug, 'staff.updated', username,
            { name: updated.displayName, role: updated.role, active: updated.active, wasRole: previous.role, wasActive: previous.active }));
          return applied ? respond(200, { staff: publicStaff(updated) }) : respond(409, { error: 'Staff changed; refresh and retry', code: 'version_conflict' });
        }
        if (input.method === 'PUT' && endpoint === 'modules') {
          const request = body(input);
          if (!request || !hasOnly(request, ['expectedVersion', 'modules']) ||
              !version(request.expectedVersion) || !entitlements(request.modules) ||
              !validModules(entitlements(request.modules)!)) return respond(400, { error: 'Invalid entitlements' });
          const previous = await repo.getEntitlements(slug);
          if (!previous) throw new Error('Missing entitlements');
          if (previous.version !== request.expectedVersion) return respond(409, { error: 'Entitlements changed; refresh and retry', code: 'version_conflict' });
          const updated: EntitlementsRecord = { clinicSlug: slug, modules: entitlements(request.modules)!, version: previous.version + 1 };
          const applied = await repo.replaceEntitlements(updated, previous.version,
            audit(actor, slug, 'modules.replaced', slug, { version: updated.version, ...moduleChanges(previous.modules, updated.modules) }));
          return applied ? respond(200, { entitlements: updated }) : respond(409, { error: 'Entitlements changed; refresh and retry' });
        }
        if (input.method === 'PATCH' && endpoint === 'state') {
          const request = body(input);
          if (!request || !hasOnly(request, ['expectedVersion', 'active', 'adminUsername']) ||
              !version(request.expectedVersion) || typeof request.active !== 'boolean' ||
              (request.adminUsername !== null && (typeof request.adminUsername !== 'string' || !validUsername(request.adminUsername)))) {
            return respond(400, { error: 'Invalid clinic state' });
          }
          if (clinic.version !== request.expectedVersion) return respond(409, { error: 'Clinic changed; refresh and retry', code: 'version_conflict' });
          const adminUsername = request.active ? request.adminUsername as string | null : null;
          if (request.active) {
            if (!adminUsername) return respond(400, { error: 'Active clinic admin required' });
            const admin = await repo.getStaff(slug, adminUsername);
            if (!admin?.active || admin.role !== 'clinic_admin') return respond(409, { error: 'Active clinic admin required', code: 'admin_required' });
          }
          const updated: ClinicRecord = { ...clinic, active: request.active, version: clinic.version + 1 };
          const applied = await repo.setClinicState(updated, clinic.version, adminUsername,
            audit(actor, slug, 'clinic.state_changed', slug, { active: updated.active, version: updated.version }));
          return applied ? respond(200, { clinic: updated }) : respond(409, { error: 'Clinic changed; refresh and retry' });
        }
        return respond(404, { error: 'Not found' });
      } catch {
        // Never serialize AWS errors, user records or access tokens to the caller.
        return respond(503, { error: 'Control Panel temporarily unavailable' });
      }
    },
  };
}

