import {
  DynamoDBClient, GetItemCommand, QueryCommand, TransactWriteItemsCommand, type AttributeValue,
} from '@aws-sdk/client-dynamodb';
import { CognitoIdentityProviderClient, AdminGetUserCommand, AdminCreateUserCommand, AdminDeleteUserCommand,
  AdminSetUserPasswordCommand, AdminUpdateUserAttributesCommand } from '@aws-sdk/client-cognito-identity-provider';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { randomInt } from 'node:crypto';
import {
  MODULES, ROLES, type ActivityRecord, type AdminGuard, type DeletedClinic, type DeletionStarter, type LoginInfo, type OffboardingRecord, type AuditEvent, type ClinicRecord, type ControlRepository,
  type BranchRecord, type CustomerRecord, type Entitlements, type EntitlementsRecord, type Page,
  type Role, type StaffIdentity, type StaffRecord, type DiagnosticChangePage,
  type ProfileAccessRecord,
} from './core.js';

type Item = Record<string, AttributeValue>;
type Writes = NonNullable<ConstructorParameters<typeof TransactWriteItemsCommand>[0]['TransactItems']>;
const s = (value: string): AttributeValue => ({ S: value });
const n = (value: number): AttributeValue => ({ N: String(value) });
const b = (value: boolean): AttributeValue => ({ BOOL: value });
const nameKey = (value: string): string => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
const DIAGNOSTIC_ACTIONS = new Set([
  'branch.created', 'branch.legacy_adopted', 'clinic.state_changed',
  'staff.created', 'staff.invited', 'staff.updated', 'staff.removed', 'modules.replaced',
  'profile_access.replaced',
]);
function string(item: Item, field: string): string {
  const value = (item[field] as { S?: string } | undefined)?.S;
  if (!value) throw new Error(`Invalid ${field}`);
  return value;
}
function integer(item: Item, field: string): number {
  const value = Number((item[field] as { N?: string } | undefined)?.N);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid ${field}`);
  return value;
}
function recordVersion(item: Item): number { return item.version === undefined ? 1 : integer(item, 'version'); }
function boolean(item: Item, field: string): boolean {
  const value = (item[field] as { BOOL?: boolean } | undefined)?.BOOL;
  if (typeof value !== 'boolean') throw new Error(`Invalid ${field}`);
  return value;
}
function optionalString(item: Item, field: string): string | undefined {
  return item[field] === undefined ? undefined : string(item, field);
}
function moduleMap(modules: Entitlements): AttributeValue {
  return { M: Object.fromEntries(MODULES.map((name) => [name, b(modules[name])])) };
}
function parseModules(item: Item): Entitlements {
  const map = (item.modules as { M?: Item } | undefined)?.M;
  if (!map) throw new Error('Invalid entitlements');
  if (Object.keys(map).some((name) => !MODULES.includes(name as (typeof MODULES)[number]))) {
    throw new Error('Unknown entitlement');
  }
  const modules = Object.fromEntries(MODULES.map((name) => [name, map[name] === undefined ? false : boolean(map, name)])) as Entitlements;
  // Clinics saved before the pharmacy switch existed had a pharmacy whenever billing and visits were on.
  if (map.pharmacy === undefined) modules.pharmacy = modules.billing && modules.consultations;
  return modules;
}
function auditItem(audit: AuditEvent): Item {
  return {
    pk: s(`AUDIT#${audit.clinicSlug}`), sk: s(`${audit.at}#${audit.id}`),
    actorSub: s(audit.actorSub), action: s(audit.action), target: s(audit.target), at: s(audit.at),
    changes: { M: Object.fromEntries(Object.entries(audit.changes).map(([key, value]) =>
      [key, typeof value === 'boolean' ? b(value) : typeof value === 'number' ? n(value) : s(value)])) },
  };
}
function activity(item: Item): ActivityRecord {
  const map = (item.changes as { M?: Item } | undefined)?.M ?? {};
  const changes = Object.fromEntries(Object.entries(map).map(([key, value]) => {
    const raw = value as { S?: string; N?: string; BOOL?: boolean };
    return [key, raw.BOOL ?? (raw.N === undefined ? raw.S ?? '' : Number(raw.N))];
  }));
  const at = string(item, 'at');
  return { id: string(item, 'sk').slice(at.length + 1), scope: optionalString(item, 'scope') ?? string(item, 'pk').slice(6),
    at, actorSub: string(item, 'actorSub'), action: string(item, 'action'), target: string(item, 'target'), changes };
}
function offboarding(item: Item): OffboardingRecord {
  const status = string(item, 'status');
  if (status !== 'waiting' && status !== 'deleting' && status !== 'failed') throw new Error('Invalid offboarding status');
  return { slug: string(item, 'slug'), status, requestedAt: string(item, 'requestedAt'),
    deleteAfter: string(item, 'deleteAfter'), startedAt: optionalString(item, 'startedAt') ?? null, version: integer(item, 'version') };
}
function customer(item: Item): CustomerRecord {
  const value = { id: string(item, 'id'), displayName: string(item, 'displayName'),
    createdAt: string(item, 'createdAt'), version: integer(item, 'version') };
  if (Number.isNaN(Date.parse(value.createdAt))) throw new Error('Invalid customer date');
  return value;
}
function branch(item: Item): BranchRecord {
  return { slug: string(item, 'slug'), customerId: string(item, 'customerId'),
    branchName: string(item, 'branchName'), displayName: string(item, 'displayName'),
    active: boolean(item, 'active'), version: integer(item, 'version') };
}
function branchFields(value: BranchRecord): Item {
  return { slug: s(value.slug), customerId: s(value.customerId), branchName: s(value.branchName),
    displayName: s(value.displayName), active: b(value.active), version: n(value.version) };
}
function conditionalFailure(error: unknown): boolean {
  if (!(error instanceof Error) || error.name !== 'TransactionCanceledException') return false;
  const reasons = (error as Error & { CancellationReasons?: Array<{ Code?: string }> }).CancellationReasons;
  return Boolean(reasons?.some((reason) => reason.Code === 'ConditionalCheckFailed') &&
    reasons.every((reason) => !reason.Code || ['None', 'ConditionalCheckFailed'].includes(reason.Code)));
}

export class DynamoControlRepository implements ControlRepository {
  constructor(private readonly client: DynamoDBClient, private readonly table: string) {}

  private async get(pk: string, sk: string): Promise<Item | null> {
    const result = await this.client.send(new GetItemCommand({
      TableName: this.table, Key: { pk: s(pk), sk: s(sk) }, ConsistentRead: true,
    }));
    return result.Item ?? null;
  }
  private async transact(items: ConstructorParameters<typeof TransactWriteItemsCommand>[0]['TransactItems']): Promise<boolean> {
    try {
      await this.client.send(new TransactWriteItemsCommand({ TransactItems: items }));
      return true;
    } catch (error) {
      if (conditionalFailure(error)) return false;
      throw error;
    }
  }
  /** One row in the clinic's own history and one in the shared activity feed, in the same transaction as the change. */
  private log(audit: AuditEvent): Writes {
    const item = auditItem(audit);
    return [item, { ...item, pk: s('CONTROL#ACTIVITY'), scope: s(audit.clinicSlug) }].map((Item) => (
      { Put: { TableName: this.table, Item, ConditionExpression: 'attribute_not_exists(pk)' } }));
  }
  private branchKeys(clinic: ClinicRecord): { pk: string; sk: string }[] {
    return clinic.customerId && clinic.branchName ? [
      { pk: `CUSTOMER#${clinic.customerId}`, sk: `BRANCH#${nameKey(clinic.branchName)}` },
      { pk: 'CONTROL#BRANCHES', sk: `SLUG#${clinic.slug}` },
    ] : [];
  }
  private stateWrites(clinic: ClinicRecord, expectedVersion: number): Writes {
    return [{ pk: `CLINIC#${clinic.slug}`, sk: 'META' }, ...this.branchKeys(clinic)].map((key) => ({ Update: {
      TableName: this.table, Key: { pk: s(key.pk), sk: s(key.sk) },
      UpdateExpression: 'SET #active = :active, #version = :next',
      ConditionExpression: '#slug = :slug AND #version = :expected' + (clinic.customerId ? ' AND #customerId = :customer' : ''),
      ExpressionAttributeNames: { '#active': 'active', '#version': 'version', '#slug': 'slug',
        ...(clinic.customerId ? { '#customerId': 'customerId' } : {}) },
      ExpressionAttributeValues: { ':active': b(clinic.active), ':next': n(clinic.version),
        ':expected': n(expectedVersion), ':slug': s(clinic.slug),
        ...(clinic.customerId ? { ':customer': s(clinic.customerId) } : {}) },
    } }));
  }
  private async page<T>(pk: string, prefix: string, after: string | null,
    parse: (item: Item) => T): Promise<Page<T>> {
    if (after !== null && !after.startsWith(prefix)) throw new Error('Invalid directory cursor');
    const result = await this.client.send(new QueryCommand({
      TableName: this.table, ConsistentRead: true,
      KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
      ExpressionAttributeValues: { ':pk': s(pk), ':prefix': s(prefix) },
      Limit: 21,
      ...(after ? { ExclusiveStartKey: { pk: s(pk), sk: s(after) } } : {}),
    }));
    const rows = result.Items ?? [];
    if (rows.length > 21 || rows.some((item) => string(item, 'pk') !== pk || !string(item, 'sk').startsWith(prefix))) {
      throw new Error('Invalid directory page');
    }
    const visible = rows.slice(0, 20);
    const nextKey = rows.length > 20 ? string(visible.at(-1)!, 'sk')
      : result.LastEvaluatedKey ? string(result.LastEvaluatedKey as Item, 'sk') : null;
    return { items: visible.map(parse), nextKey };
  }
  async getCustomer(id: string): Promise<CustomerRecord | null> {
    const item = await this.get(`CUSTOMER#${id}`, 'META');
    if (!item) return null;
    const record = customer(item);
    if (record.id !== id) throw new Error('Customer key mismatch');
    return record;
  }
  async listCustomers(prefix: string, after: string | null): Promise<Page<CustomerRecord>> {
    return this.page('CONTROL#CUSTOMERS', `NAME#${prefix}`, after, (item) => {
      const record = customer(item);
      if (string(item, 'sk') !== `NAME#${nameKey(record.displayName)}#${record.id}`) {
        throw new Error('Invalid customer directory');
      }
      return record;
    });
  }
  private customerPuts(value: CustomerRecord): Writes {
    const fields = { id: s(value.id), displayName: s(value.displayName), createdAt: s(value.createdAt), version: n(value.version) };
    return [{ pk: `CUSTOMER#${value.id}`, sk: 'META' }, this.customerNameKey(value)].map((key) => ({ Put: {
      TableName: this.table, Item: { pk: s(key.pk), sk: s(key.sk), ...fields }, ConditionExpression: 'attribute_not_exists(pk)' } }));
  }
  private customerNameKey(value: CustomerRecord): { pk: string; sk: string } {
    return { pk: 'CONTROL#CUSTOMERS', sk: `NAME#${nameKey(value.displayName)}#${value.id}` };
  }
  async createCustomer(value: CustomerRecord, audit: AuditEvent): Promise<boolean> {
    return this.transact([...this.customerPuts(value), ...this.log(audit)]);
  }
  async renameCustomer(previous: CustomerRecord, updated: CustomerRecord, audit: AuditEvent): Promise<boolean> {
    const [before, after] = [this.customerNameKey(previous), this.customerNameKey(updated)];
    const fields = { id: s(updated.id), displayName: s(updated.displayName), createdAt: s(updated.createdAt), version: n(updated.version) };
    const sameVersion = { ConditionExpression: '#version = :expected', ExpressionAttributeNames: { '#version': 'version' },
      ExpressionAttributeValues: { ':expected': n(previous.version) } };
    return this.transact([
      { Put: { TableName: this.table, Item: { pk: s(`CUSTOMER#${updated.id}`), sk: s('META'), ...fields }, ...sameVersion } },
      ...(before.sk === after.sk
        ? [{ Put: { TableName: this.table, Item: { pk: s(after.pk), sk: s(after.sk), ...fields }, ...sameVersion } }]
        : [{ Delete: { TableName: this.table, Key: { pk: s(before.pk), sk: s(before.sk) }, ...sameVersion } },
          { Put: { TableName: this.table, Item: { pk: s(after.pk), sk: s(after.sk), ...fields }, ConditionExpression: 'attribute_not_exists(pk)' } }]),
      ...this.log(audit),
    ]);
  }
  async deleteCustomer(value: CustomerRecord, audit: AuditEvent): Promise<boolean> {
    return this.transact([
      ...[{ pk: `CUSTOMER#${value.id}`, sk: 'META' }, this.customerNameKey(value)].map((key) => ({ Delete: {
        TableName: this.table, Key: { pk: s(key.pk), sk: s(key.sk) }, ConditionExpression: '#version = :expected',
        ExpressionAttributeNames: { '#version': 'version' }, ExpressionAttributeValues: { ':expected': n(value.version) } } })),
      ...this.log(audit),
    ]);
  }
  async getCustomerBranch(customerId: string, branchNameKey: string): Promise<BranchRecord | null> {
    const item = await this.get(`CUSTOMER#${customerId}`, `BRANCH#${branchNameKey}`);
    if (!item) return null;
    const record = branch(item);
    if (record.customerId !== customerId || nameKey(record.branchName) !== branchNameKey) {
      throw new Error('Branch key mismatch');
    }
    return record;
  }
  async listCustomerBranches(customerId: string, after: string | null): Promise<Page<BranchRecord>> {
    return this.page(`CUSTOMER#${customerId}`, 'BRANCH#', after, (item) => {
      const record = branch(item);
      if (record.customerId !== customerId || string(item, 'sk') !== `BRANCH#${nameKey(record.branchName)}`) {
        throw new Error('Invalid branch directory');
      }
      return record;
    });
  }
  async listBranches(prefix: string, after: string | null): Promise<Page<BranchRecord>> {
    return this.page('CONTROL#BRANCHES', `SLUG#${prefix}`, after, (item) => {
      const record = branch(item);
      if (string(item, 'sk') !== `SLUG#${record.slug}`) throw new Error('Invalid branch directory');
      return record;
    });
  }
  async createBranch(value: BranchRecord, entitlements: EntitlementsRecord, audit: AuditEvent,
    newCustomer: CustomerRecord | null = null): Promise<boolean> {
    const fields = branchFields(value);
    return this.transact([
      ...(newCustomer ? this.customerPuts(newCustomer) : [{ ConditionCheck: { TableName: this.table,
        Key: { pk: s(`CUSTOMER#${value.customerId}`), sk: s('META') },
        ConditionExpression: '#id = :id', ExpressionAttributeNames: { '#id': 'id' },
        ExpressionAttributeValues: { ':id': s(value.customerId) } } }]),
      // A deleted clinic's web name stays retired, so old links and logins cannot reach a new clinic.
      { ConditionCheck: { TableName: this.table, Key: { pk: s('CONTROL#DELETED'), sk: s(`SLUG#${value.slug}`) },
        ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: {
        pk: s(`CLINIC#${value.slug}`), sk: s('META'), ...fields,
      }, ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: {
        pk: s(`CLINIC#${value.slug}`), sk: s('ENTITLEMENTS'), clinicSlug: s(value.slug),
        modules: moduleMap(entitlements.modules), version: n(1),
      }, ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: {
        pk: s(`CUSTOMER#${value.customerId}`), sk: s(`BRANCH#${nameKey(value.branchName)}`), ...fields,
      }, ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: {
        pk: s('CONTROL#BRANCHES'), sk: s(`SLUG#${value.slug}`), ...fields,
      }, ConditionExpression: 'attribute_not_exists(pk)' } },
      ...this.log(audit),
    ]);
  }
  async adoptLegacyBranch(value: BranchRecord, entitlements: EntitlementsRecord, audit: AuditEvent): Promise<boolean> {
    const [meta, currentEntitlements] = await Promise.all([
      this.get(`CLINIC#${value.slug}`, 'META'), this.get(`CLINIC#${value.slug}`, 'ENTITLEMENTS'),
    ]);
    if (!meta || !currentEntitlements || meta.customerId !== undefined ||
        string(meta, 'slug') !== value.slug || string(meta, 'displayName') !== value.displayName ||
        boolean(meta, 'active') !== value.active || recordVersion(meta) !== value.version ||
        string(currentEntitlements, 'clinicSlug') !== value.slug ||
        recordVersion(currentEntitlements) !== entitlements.version) return false;
    const oldModules = (currentEntitlements.modules as { M?: Item } | undefined)?.M;
    if (!oldModules) return false;
    const parsed = parseModules(currentEntitlements);
    if (MODULES.some((name) => parsed[name] !== entitlements.modules[name])) return false;
    const fields = branchFields(value);
    const legacyVersion = (actual: Item) => actual.version === undefined
      ? '(attribute_not_exists(#version))' : '#version = :expected';
    return this.transact([
      { ConditionCheck: { TableName: this.table,
        Key: { pk: s(`CUSTOMER#${value.customerId}`), sk: s('META') },
        ConditionExpression: '#id = :id', ExpressionAttributeNames: { '#id': 'id' },
        ExpressionAttributeValues: { ':id': s(value.customerId) } } },
      { Update: { TableName: this.table,
        Key: { pk: s(`CLINIC#${value.slug}`), sk: s('META') },
        UpdateExpression: 'SET #customerId = :customer, #branchName = :branch, #version = :expected',
        ConditionExpression: `#slug = :slug AND #displayName = :display AND #active = :active AND ` +
          `attribute_not_exists(#customerId) AND ${legacyVersion(meta)}`,
        ExpressionAttributeNames: { '#customerId': 'customerId', '#branchName': 'branchName',
          '#version': 'version', '#slug': 'slug', '#displayName': 'displayName', '#active': 'active' },
        ExpressionAttributeValues: { ':customer': s(value.customerId), ':branch': s(value.branchName),
          ':expected': n(value.version), ':slug': s(value.slug), ':display': s(value.displayName),
          ':active': b(value.active) } } },
      { Update: { TableName: this.table,
        Key: { pk: s(`CLINIC#${value.slug}`), sk: s('ENTITLEMENTS') },
        UpdateExpression: 'SET #modules = :modules, #version = :expected',
        ConditionExpression: `#clinicSlug = :slug AND #modules = :oldModules AND ${legacyVersion(currentEntitlements)}`,
        ExpressionAttributeNames: { '#clinicSlug': 'clinicSlug', '#modules': 'modules', '#version': 'version' },
        ExpressionAttributeValues: { ':slug': s(value.slug), ':oldModules': currentEntitlements.modules,
          ':modules': moduleMap(entitlements.modules), ':expected': n(entitlements.version) } } },
      { Put: { TableName: this.table, Item: {
        pk: s(`CUSTOMER#${value.customerId}`), sk: s(`BRANCH#${nameKey(value.branchName)}`), ...fields,
      }, ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: this.table, Item: {
        pk: s('CONTROL#BRANCHES'), sk: s(`SLUG#${value.slug}`), ...fields,
      }, ConditionExpression: 'attribute_not_exists(pk)' } },
      ...this.log(audit),
    ]);
  }
  async getClinic(slug: string): Promise<ClinicRecord | null> {
    const item = await this.get(`CLINIC#${slug}`, 'META');
    if (!item) return null;
    if (string(item, 'slug') !== slug) throw new Error('Clinic key mismatch');
    const customerId = optionalString(item, 'customerId');
    const branchName = optionalString(item, 'branchName');
    if (Boolean(customerId) !== Boolean(branchName)) throw new Error('Incomplete branch ownership');
    return { slug, displayName: string(item, 'displayName'), active: boolean(item, 'active'),
      version: recordVersion(item), ...(customerId ? { customerId, branchName } : {}) };
  }
  async getStaff(slug: string, username: string): Promise<StaffRecord | null> {
    const item = await this.get(`CLINIC#${slug}`, `STAFF#${username}`);
    if (!item) return null;
    if (string(item, 'clinicSlug') !== slug || string(item, 'username') !== username) throw new Error('Staff key mismatch');
    const role = string(item, 'role') as Role;
    if (!ROLES.includes(role)) throw new Error('Invalid staff role');
    return {
      clinicSlug: slug, username, cognitoUsername: string(item, 'cognitoUsername'),
      sub: string(item, 'sub'), displayName: string(item, 'displayName'), role,
      active: boolean(item, 'active'), version: recordVersion(item),
      ...(item.removedAt ? { removed: true } : {}),
    };
  }
  async listStaff(slug: string, after: string | null): Promise<Page<StaffRecord>> {
    return this.page(`CLINIC#${slug}`, 'STAFF#', after, (item) => {
      const username = string(item, 'username');
      if (string(item, 'sk') !== `STAFF#${username}` || string(item, 'clinicSlug') !== slug) {
        throw new Error('Invalid staff directory');
      }
      const role = string(item, 'role') as Role;
      if (!ROLES.includes(role)) throw new Error('Invalid staff role');
      return { clinicSlug: slug, username, cognitoUsername: string(item, 'cognitoUsername'),
        sub: string(item, 'sub'), displayName: string(item, 'displayName'), role,
        active: boolean(item, 'active'), version: recordVersion(item), ...(item.removedAt ? { removed: true } : {}) };
    });
  }
  async getEntitlements(slug: string): Promise<EntitlementsRecord | null> {
    const item = await this.get(`CLINIC#${slug}`, 'ENTITLEMENTS');
    if (!item) return null;
    if (string(item, 'clinicSlug') !== slug) throw new Error('Entitlements key mismatch');
    return { clinicSlug: slug, modules: parseModules(item), version: recordVersion(item) };
  }
  async getProfileAccess(slug: string): Promise<ProfileAccessRecord | null> {
    const item = await this.get(`CLINIC#${slug}`, 'PROFILE_ACCESS');
    if (!item) return null;
    const roles = (item.editRoles as { L?: AttributeValue[] } | undefined)?.L;
    if (!Array.isArray(roles) || roles.length > ROLES.length ||
        roles.some((role) => !role.S || !ROLES.includes(role.S as Role)) ||
        new Set(roles.map((role) => role.S)).size !== roles.length) {
      throw new Error('Invalid profile access roles');
    }
    return { clinicSlug: slug, editRoles: roles.map((role) => role.S as Role), version: integer(item, 'version') };
  }
  async replaceProfileAccess(record: ProfileAccessRecord, expectedVersion: number, audit: AuditEvent): Promise<boolean> {
    const key = { pk: s(`CLINIC#${record.clinicSlug}`), sk: s('PROFILE_ACCESS') };
    const write = expectedVersion === 0
      ? { Put: { TableName: this.table, Item: { ...key,
          editRoles: { L: record.editRoles.map(s) }, version: n(record.version) },
          ConditionExpression: 'attribute_not_exists(pk)' } }
      : { Update: { TableName: this.table, Key: key,
          UpdateExpression: 'SET editRoles = :roles, #version = :next',
          ConditionExpression: '#version = :expected',
          ExpressionAttributeNames: { '#version': 'version' },
          ExpressionAttributeValues: { ':roles': { L: record.editRoles.map(s) },
            ':next': n(record.version), ':expected': n(expectedVersion) } } };
    return this.transact([
      { ConditionCheck: { TableName: this.table,
        Key: { pk: s(`CLINIC#${record.clinicSlug}`), sk: s('META') },
        ConditionExpression: 'attribute_exists(pk)' } },
      write,
      ...this.log(audit),
    ]);
  }
  async listRecentChanges(slug: string, from: string, to: string): Promise<DiagnosticChangePage> {
    const pk = `AUDIT#${slug}`;
    const result = await this.client.send(new QueryCommand({
      TableName: this.table, ConsistentRead: true,
      KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
      ExpressionAttributeValues: { ':pk': s(pk), ':from': s(from), ':to': s(`${to}~`) },
      ProjectionExpression: 'pk, sk, #at, #action',
      ExpressionAttributeNames: { '#at': 'at', '#action': 'action' },
      ScanIndexForward: false, Limit: 21,
    }));
    const rows = result.Items ?? [];
    if (rows.length > 21) throw new Error('Invalid audit page');
    const items = rows.map((item) => {
      const key = string(item, 'sk');
      const at = string(item, 'at');
      const action = string(item, 'action');
      const id = key.slice(at.length + 1);
      if (string(item, 'pk') !== pk || !key.startsWith(`${at}#`) || at < from || at > to ||
          !/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Invalid audit record');
      return { id, at, action: DIAGNOSTIC_ACTIONS.has(action) ? action : 'other_change' };
    }).slice(0, 20);
    return { items, hasMore: rows.length > 20 || Boolean(result.LastEvaluatedKey) };
  }
  async createStaff(staff: StaffRecord, audit: AuditEvent): Promise<boolean> {
    return this.transact([
      { ConditionCheck: { TableName: this.table, Key: { pk: s(`CLINIC#${staff.clinicSlug}`), sk: s('META') },
        ConditionExpression: 'attribute_exists(pk)' } },
      { Put: { TableName: this.table, Item: {
        pk: s(`CLINIC#${staff.clinicSlug}`), sk: s(`STAFF#${staff.username}`),
        clinicSlug: s(staff.clinicSlug), username: s(staff.username),
        cognitoUsername: s(staff.cognitoUsername), sub: s(staff.sub), displayName: s(staff.displayName),
        role: s(staff.role), active: b(staff.active), version: n(1),
      }, ConditionExpression: 'attribute_not_exists(pk)' } },
      ...this.log(audit),
    ]);
  }
  async replaceStaff(staff: StaffRecord, expectedVersion: number, guard: AdminGuard | null, audit: AuditEvent): Promise<boolean> {
    const pk = s(`CLINIC#${staff.clinicSlug}`);
    return this.transact([
      ...(!guard ? [] : guard.otherAdmin ? [this.adminCheck(staff.clinicSlug, guard.otherAdmin)] : [{ ConditionCheck: {
        TableName: this.table, Key: { pk, sk: s('META') }, ConditionExpression: '#active = :false',
        ExpressionAttributeNames: { '#active': 'active' }, ExpressionAttributeValues: { ':false': b(false) } } }]),
      { Update: { TableName: this.table, Key: { pk, sk: s(`STAFF#${staff.username}`) },
        UpdateExpression: 'SET #name = :name, #role = :role, #active = :active, #version = :next' + (staff.removed ? ', removedAt = :at' : ''),
        ConditionExpression: '#clinicSlug = :slug AND attribute_not_exists(removedAt) AND ' +
          (expectedVersion === 1 ? '(#version = :expected OR attribute_not_exists(#version))' : '#version = :expected'),
        ExpressionAttributeNames: { '#name': 'displayName', '#role': 'role', '#active': 'active',
          '#version': 'version', '#clinicSlug': 'clinicSlug' },
        ExpressionAttributeValues: {
          ':name': s(staff.displayName), ':role': s(staff.role), ':active': b(staff.active),
          ':next': n(staff.version), ':expected': n(expectedVersion), ':slug': s(staff.clinicSlug),
          ...(staff.removed ? { ':at': s(audit.at) } : {}),
        } } },
      ...this.log(audit),
    ]);
  }
  private adminCheck(slug: string, username: string): Writes[number] {
    return { ConditionCheck: { TableName: this.table, Key: { pk: s(`CLINIC#${slug}`), sk: s(`STAFF#${username}`) },
      ConditionExpression: '#clinicSlug = :slug AND #role = :admin AND #active = :true',
      ExpressionAttributeNames: { '#clinicSlug': 'clinicSlug', '#role': 'role', '#active': 'active' },
      ExpressionAttributeValues: { ':slug': s(slug), ':admin': s('clinic_admin'), ':true': b(true) } } };
  }
  async replaceEntitlements(record: EntitlementsRecord, expectedVersion: number, audit: AuditEvent): Promise<boolean> {
    return this.transact([
      { Update: { TableName: this.table, Key: { pk: s(`CLINIC#${record.clinicSlug}`), sk: s('ENTITLEMENTS') },
        UpdateExpression: 'SET #modules = :modules, #version = :next',
        ConditionExpression: '#clinicSlug = :slug AND #version = :expected',
        ExpressionAttributeNames: { '#modules': 'modules', '#version': 'version', '#clinicSlug': 'clinicSlug' },
        ExpressionAttributeValues: {
          ':modules': moduleMap(record.modules), ':next': n(record.version),
          ':expected': n(expectedVersion), ':slug': s(record.clinicSlug),
        } } },
      ...this.log(audit),
    ]);
  }
  async setClinicState(clinic: ClinicRecord, expectedVersion: number, adminUsername: string | null, audit: AuditEvent): Promise<boolean> {
    return this.transact([
      ...(clinic.active && adminUsername ? [this.adminCheck(clinic.slug, adminUsername)] : []),
      ...(clinic.active ? [{ ConditionCheck: { TableName: this.table, Key: this.offboardingKey(clinic.slug),
        ConditionExpression: 'attribute_not_exists(pk)' } }] : []),
      ...this.stateWrites(clinic, expectedVersion), ...this.log(audit),
    ]);
  }
  async updateBranchDetails(previous: BranchRecord, updated: BranchRecord, audit: AuditEvent): Promise<boolean> {
    const fields = branchFields(updated);
    const guard = { ConditionExpression: '#slug = :slug AND #version = :expected',
      ExpressionAttributeNames: { '#slug': 'slug', '#version': 'version' },
      ExpressionAttributeValues: { ':slug': s(previous.slug), ':expected': n(previous.version) } };
    const [oldOwnerKey] = this.branchKeys(previous);
    const [ownerKey, directoryKey] = this.branchKeys(updated);
    const moved = oldOwnerKey.sk !== ownerKey.sk;
    return this.transact([
      { Update: { TableName: this.table, Key: { pk: s(`CLINIC#${updated.slug}`), sk: s('META') },
        UpdateExpression: 'SET #name = :name, #branch = :branch, #version = :next', ConditionExpression: guard.ConditionExpression,
        ExpressionAttributeNames: { ...guard.ExpressionAttributeNames, '#name': 'displayName', '#branch': 'branchName' },
        ExpressionAttributeValues: { ...guard.ExpressionAttributeValues, ':name': s(updated.displayName),
          ':branch': s(updated.branchName), ':next': n(updated.version) } } },
      { Put: { TableName: this.table, Item: { pk: s(directoryKey.pk), sk: s(directoryKey.sk), ...fields }, ...guard } },
      ...(moved ? [{ Delete: { TableName: this.table, Key: { pk: s(oldOwnerKey.pk), sk: s(oldOwnerKey.sk) }, ...guard } }] : []),
      { Put: { TableName: this.table, Item: { pk: s(ownerKey.pk), sk: s(ownerKey.sk), ...fields },
        ...(moved ? { ConditionExpression: 'attribute_not_exists(pk)' } : guard) } },
      ...this.log(audit),
    ]);
  }

  private offboardingKey(slug: string): Item { return { pk: s('CONTROL#OFFBOARDING'), sk: s(`SLUG#${slug}`) }; }
  async getOffboarding(slug: string): Promise<OffboardingRecord | null> {
    const item = await this.get('CONTROL#OFFBOARDING', `SLUG#${slug}`);
    return item ? offboarding(item) : null;
  }
  async listOffboarding(after: string | null): Promise<Page<OffboardingRecord>> {
    return this.page('CONTROL#OFFBOARDING', 'SLUG#', after, offboarding);
  }
  async listDeleted(after: string | null): Promise<Page<DeletedClinic>> {
    return this.page('CONTROL#DELETED', 'SLUG#', after, (item) => ({ slug: string(item, 'slug'),
      displayName: string(item, 'displayName'), deletedAt: string(item, 'deletedAt') }));
  }
  async startOffboarding(clinic: ClinicRecord, expectedVersion: number, record: OffboardingRecord, audit: AuditEvent): Promise<boolean> {
    return this.transact([...this.stateWrites(clinic, expectedVersion),
      { Put: { TableName: this.table, Item: { ...this.offboardingKey(clinic.slug), slug: s(clinic.slug), status: s(record.status),
        requestedAt: s(record.requestedAt), deleteAfter: s(record.deleteAfter), version: n(record.version) },
      ConditionExpression: 'attribute_not_exists(pk)' } }, ...this.log(audit)]);
  }
  async cancelOffboarding(record: OffboardingRecord, audit: AuditEvent): Promise<boolean> {
    return this.transact([{ Delete: { TableName: this.table, Key: this.offboardingKey(record.slug),
      ConditionExpression: '#status = :waiting AND #version = :expected',
      ExpressionAttributeNames: { '#status': 'status', '#version': 'version' },
      ExpressionAttributeValues: { ':waiting': s('waiting'), ':expected': n(record.version) } } }, ...this.log(audit)]);
  }
  async setOffboardingStatus(record: OffboardingRecord, expectedVersion: number, audit: AuditEvent): Promise<boolean> {
    return this.transact([{ Update: { TableName: this.table, Key: this.offboardingKey(record.slug),
      UpdateExpression: 'SET #status = :status, startedAt = :started, #version = :next', ConditionExpression: '#version = :expected',
      ExpressionAttributeNames: { '#status': 'status', '#version': 'version' },
      ExpressionAttributeValues: { ':status': s(record.status), ':started': s(record.startedAt ?? audit.at),
        ':next': n(record.version), ':expected': n(expectedVersion) } } }, ...this.log(audit)]);
  }
  async listActivity(slug: string | null, before: string | null): Promise<Page<ActivityRecord>> {
    const pk = slug === null ? 'CONTROL#ACTIVITY' : `AUDIT#${slug}`;
    const result = await this.client.send(new QueryCommand({ TableName: this.table, ConsistentRead: true,
      KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': s(pk) }, ScanIndexForward: false, Limit: 31,
      ...(before ? { ExclusiveStartKey: { pk: s(pk), sk: s(before) } } : {}) }));
    const rows = result.Items ?? [];
    return { items: rows.slice(0, 30).map(activity), nextKey: rows.length > 30 ? string(rows[29], 'sk') : null };
  }
}

/** Hands the permanent delete to its own function, which holds the only permission to remove clinical rows. */
export class LambdaDeletionStarter implements DeletionStarter {
  constructor(private readonly client: LambdaClient, private readonly functionName: string) {}
  async start(slug: string): Promise<void> {
    await this.client.send(new InvokeCommand({ FunctionName: this.functionName, InvocationType: 'Event',
      Payload: new TextEncoder().encode(JSON.stringify({ slug })) }));
  }
}

function temporaryPassword(): string {
  // Only characters that survive inside a link: the invite email carries this in its button, never as text.
  const sets = ['abcdefghjkmnpqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '-_'];
  const all = sets.join('');
  const chars = Array.from({ length: 20 }, (_, index) => { const set = sets[index] ?? all; return set[randomInt(set.length)]; });
  for (let i = chars.length - 1; i > 0; i -= 1) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}

export class CognitoStaffLookup implements StaffIdentity {
  constructor(private readonly client: CognitoIdentityProviderClient, private readonly userPoolId: string) {}
  async lookup(cognitoUsername: string): Promise<{ sub: string } | null> {
    try {
      const user = await this.client.send(new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: cognitoUsername }));
      const sub = user.UserAttributes?.find((attribute) => attribute.Name === 'sub')?.Value;
      return user.Enabled && user.UserStatus === 'CONFIRMED' && sub ? { sub } : null;
    } catch (error) {
      if (error instanceof Error && error.name === 'UserNotFoundException') return null;
      throw error;
    }
  }
  async invite(cognitoUsername: string, email: string): Promise<{ sub: string } | 'exists'> {
    try {
      const created = await this.client.send(new AdminCreateUserCommand({
        UserPoolId: this.userPoolId, Username: cognitoUsername, DesiredDeliveryMediums: ['EMAIL'],
        TemporaryPassword: temporaryPassword(),
        UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }],
      }));
      const sub = created.User?.Attributes?.find((attribute) => attribute.Name === 'sub')?.Value;
      if (!sub) throw new Error('Cognito did not return a user id');
      return { sub };
    } catch (error) {
      if (error instanceof Error && error.name === 'UsernameExistsException') return 'exists';
      throw error;
    }
  }
  async resendInvite(cognitoUsername: string): Promise<boolean> {
    try {
      const user = await this.client.send(new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: cognitoUsername }));
      if (user.UserStatus !== 'FORCE_CHANGE_PASSWORD') return false;
      await this.client.send(new AdminCreateUserCommand({
        UserPoolId: this.userPoolId, Username: cognitoUsername, MessageAction: 'RESEND', DesiredDeliveryMediums: ['EMAIL'],
        TemporaryPassword: temporaryPassword(),
      }));
      return true;
    } catch (error) {
      if (error instanceof Error && error.name === 'UserNotFoundException') return false;
      throw error;
    }
  }
  async describe(cognitoUsername: string): Promise<LoginInfo> {
    try {
      const user = await this.client.send(new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: cognitoUsername }));
      return { status: !user.Enabled ? 'disabled' : user.UserStatus === 'CONFIRMED' ? 'ready'
        : user.UserStatus === 'FORCE_CHANGE_PASSWORD' ? 'invited' : 'needs_reset',
      email: user.UserAttributes?.find((attribute) => attribute.Name === 'email')?.Value ?? null,
      since: user.UserLastModifiedDate?.toISOString() ?? null };
    } catch (error) {
      if (error instanceof Error && error.name === 'UserNotFoundException') return { status: 'missing', email: null, since: null };
      throw error;
    }
  }
  async setEmail(cognitoUsername: string, email: string): Promise<void> {
    await this.client.send(new AdminUpdateUserAttributesCommand({ UserPoolId: this.userPoolId, Username: cognitoUsername,
      UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }] }));
  }
  async resetPassword(cognitoUsername: string): Promise<boolean> {
    // The old password stops working at once; the resend then emails a link with a new one-time password.
    await this.client.send(new AdminSetUserPasswordCommand({ UserPoolId: this.userPoolId, Username: cognitoUsername,
      Password: temporaryPassword(), Permanent: false }));
    return this.resendInvite(cognitoUsername);
  }
  async remove(cognitoUsername: string): Promise<void> {
    try { await this.client.send(new AdminDeleteUserCommand({ UserPoolId: this.userPoolId, Username: cognitoUsername })); }
    catch (error) { if (!(error instanceof Error && error.name === 'UserNotFoundException')) throw error; }
  }
}

