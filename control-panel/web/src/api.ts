import type { Activity, Clinic, ClinicSummary, Login, Modules, Offboarding, Overview, Owner, Person, Role } from './model.ts';

export class Problem extends Error { constructor(readonly code: string) { super(code); } }
type Page<T> = { items: T[]; nextCursor: string | null };
const e = encodeURIComponent;

export function createApi(token: () => string | null, onExpired: () => void) {
  async function send<T>(method: string, path: string, key: string, body?: unknown): Promise<T> {
    const bearer = token();
    if (!bearer) { onExpired(); throw new Problem('expired'); }
    let response: Response;
    try {
      response = await fetch(`/api/control/${path}`, { method, cache: 'no-store', credentials: 'omit',
        headers: { authorization: `Bearer ${bearer}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    } catch { throw new Problem('network'); }
    if (response.status === 401) { onExpired(); throw new Problem('expired'); }
    const data: unknown = await response.json().catch(() => null);
    const value = data && typeof data === 'object' ? data as Record<string, unknown> : {};
    if (!response.ok) throw new Problem(typeof value.code === 'string' ? value.code : response.status === 403 ? 'denied' : response.status === 409 ? 'version_conflict' : 'server');
    if (!(key in value)) throw new Problem('server');
    return data as T;
  }
  const clinic = (slug: string) => `clinics/${e(slug)}`;
  const person = (who: Person) => `${clinic(who.clinicSlug)}/staff/${e(who.username)}`;
  async function everyPage<T>(path: string): Promise<T[]> {
    const items: T[] = []; let cursor: string | null = null;
    do {
      const page: Page<T> = await send('GET', cursor ? `${path}?cursor=${e(cursor)}` : path, 'items');
      items.push(...page.items); cursor = page.nextCursor;
    } while (cursor);
    return items;
  }
  return {
    overview: () => send<Overview>('GET', 'overview', 'clinics'),
    onboard: (body: { owner: { id: string } | { displayName: string }; slug: string; displayName: string; branchName: string; modules: Modules;
      admin: { displayName: string; username: string; email: string }; open: boolean }) =>
      send<{ slug: string; open: boolean; inviteProblem: string | null }>('POST', 'onboarding', 'slug', body),
    connectExisting: async (slug: string, ownerId: string, branchName: string) => {
      const found = await send<{ clinic: Clinic; entitlements: { modules: Modules; version: number } }>('GET', clinic(slug), 'clinic');
      return send('POST', `customers/${e(ownerId)}/branches/adopt`, 'branch', { slug, branchName, expectedDisplayName: found.clinic.displayName,
        expectedActive: found.clinic.active, expectedClinicVersion: found.clinic.version,
        expectedEntitlementsVersion: found.entitlements.version, expectedModules: found.entitlements.modules });
    },
    setOpen: (item: Clinic, active: boolean, adminUsername: string | null) =>
      send('PATCH', `${clinic(item.slug)}/state`, 'clinic', { expectedVersion: item.version, active, adminUsername }),
    details: (item: Clinic, displayName: string, branchName: string) =>
      send('PATCH', `${clinic(item.slug)}/details`, 'clinic', { expectedVersion: item.version, displayName, branchName }),
    features: async (slug: string, change: (saved: Modules) => Modules) => {
      const { entitlements } = await send<{ entitlements: { modules: Modules; version: number } }>('GET', clinic(slug), 'entitlements');
      return send('PUT', `${clinic(slug)}/modules`, 'entitlements', { expectedVersion: entitlements.version, modules: change(entitlements.modules) });
    },
    profileAccess: (slug: string) => send<{ profileAccess: { editRoles: Role[]; version: number } }>('GET', `${clinic(slug)}/profile-access`, 'profileAccess'),
    setProfileAccess: (slug: string, expectedVersion: number, editRoles: Role[]) =>
      send('PUT', `${clinic(slug)}/profile-access`, 'profileAccess', { expectedVersion, editRoles }),
    startLeaving: (item: Clinic) => send<{ offboarding: Offboarding }>('POST', `${clinic(item.slug)}/offboarding`, 'offboarding', { expectedVersion: item.version }),
    keep: (slug: string) => send('POST', `${clinic(slug)}/offboarding/cancel`, 'cancelled', {}),
    deleteForGood: (slug: string, confirmSlug: string) => send('POST', `${clinic(slug)}/offboarding/delete`, 'offboarding', { confirmSlug }),

    people: () => everyPage<Person>('people'),
    staff: (slug: string) => everyPage<Person>(`${clinic(slug)}/staff`),
    logins: (slug: string) => send<{ logins: Record<string, Login> }>('GET', `${clinic(slug)}/logins`, 'logins'),
    invite: (slug: string, body: { username: string; email: string; displayName: string; role: Role }) => send('POST', `${clinic(slug)}/staff`, 'staff', body),
    update: (who: Person, change: Partial<Pick<Person, 'displayName' | 'role' | 'active'>>) => send('PATCH', person(who), 'staff',
      { expectedVersion: who.version, displayName: who.displayName, role: who.role, active: who.active, ...change }),
    resendInvite: (who: Person) => send('POST', `${person(who)}/resend-invite`, 'sent', {}),
    resetPassword: (who: Person) => send<{ sent: boolean }>('POST', `${person(who)}/reset-password`, 'sent', {}),
    changeEmail: (who: Person, email: string) => send<{ resent: boolean }>('POST', `${person(who)}/email`, 'resent', { email }),
    remove: (who: Person) => send('POST', `${person(who)}/remove`, 'staff', { expectedVersion: who.version }),

    activity: (slug: string | null, cursor: string | null) =>
      send<Page<Activity>>('GET', `${slug ? `${clinic(slug)}/` : ''}activity${cursor ? `?cursor=${e(cursor)}` : ''}`, 'items'),
    renameOwner: (owner: Owner, displayName: string) => send('PATCH', `customers/${e(owner.id)}`, 'customer', { expectedVersion: owner.version, displayName }),
    removeOwner: (owner: Owner) => send('POST', `customers/${e(owner.id)}`, 'removed', { expectedVersion: owner.version, remove: true }),
  };
}
export type Api = ReturnType<typeof createApi>;
export type { ClinicSummary };
