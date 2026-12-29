const RESERVED_SLUGS = new Set(['admin', 'api', 'app', 'control', 'controlpanel', 'go', 'staging', 'www']);

export interface ClinicRouteContext {
  slug: string;
  mode: 'subdomain' | 'demo-path';
}

export function validClinicSlug(value: string): boolean {
  return value.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value) && !RESERVED_SLUGS.has(value);
}

function normalizeHost(value: string | undefined): string | null {
  if (!value) return null;
  const host = value.toLowerCase().replace(/\.$/, '');
  return /^[a-z0-9.-]+$/.test(host) ? host : null;
}

/**
 * Invite emails carry one fixed link, /clinic/go/login/#<clinic>.<username>/<one-time password>, because Cognito can only
 * fill in those two values. This turns it into the clinic's own sign-in address. The part after # never reaches a server.
 */
export function clinicLinkFromInvite(pathname: string, hash: string): string | null {
  if (!/^\/clinic\/go\/login\/?$/.test(pathname)) return null;
  const match = /^#([a-z0-9-]+)\.([a-z0-9._@+-]{3,128})((?:\/.{8,300})?)$/.exec(hash);
  return match && validClinicSlug(match[1]) ? `/clinic/${match[1]}/login/#${match[2]}${match[3]}` : null;
}
export function inviteFromHash(hash: string): { username: string; oneTimePassword: string } {
  const match = /^#([a-z0-9._@+-]{3,128})(?:\/(.{8,300}))?$/.exec(hash);
  if (!match) return { username: '', oneTimePassword: '' };
  let oneTimePassword = match[2] ?? '';
  // ClinicPluz makes link-safe passwords; anything else may have been escaped by the mail app or browser.
  if (!/^[A-Za-z0-9_-]*$/.test(oneTimePassword)) { try { oneTimePassword = decodeURIComponent(oneTimePassword); } catch { /* use it as it came */ } }
  return { username: match[1], oneTimePassword };
}
/** The email shows the full account name, "clinic.username". Both forms sign in. */
export function shortUsername(value: string, slug: string): string {
  const typed = value.trim();
  const rest = typed.toLowerCase().startsWith(`${slug}.`) ? typed.slice(slug.length + 1) : typed;
  return rest.length >= 3 ? rest : typed;
}

/** The URL selects a clinic context. It never grants access to that clinic. */
export function resolveClinicContext(
  hostname: string,
  pathname: string,
  baseDomain: string | undefined,
  demoHostname: string | undefined,
  isDev: boolean,
): ClinicRouteContext | null {
  const host = normalizeHost(hostname);
  if (!host) return null;

  const demo = normalizeHost(demoHostname);
  const approvedCloudFrontHost = demo && /^[a-z0-9-]+\.cloudfront\.net$/.test(demo) && host === demo;
  if (approvedCloudFrontHost || (isDev && host === 'localhost')) {
    const match = /^\/clinic\/([a-z0-9-]+)\/login\/?$/.exec(pathname);
    const slug = match?.[1];
    return slug && validClinicSlug(slug) ? { slug, mode: 'demo-path' } : null;
  }

  if (pathname !== '/login/' && pathname !== '/login') return null;

  if (isDev && host.endsWith('.localhost')) {
    const slug = host.slice(0, -'.localhost'.length);
    return validClinicSlug(slug) ? { slug, mode: 'subdomain' } : null;
  }

  const base = normalizeHost(baseDomain);
  if (!base || !host.endsWith(`.${base}`)) return null;
  const slug = host.slice(0, -(base.length + 1));
  return validClinicSlug(slug) ? { slug, mode: 'subdomain' } : null;
}
