import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { and, eq, gt } from 'drizzle-orm';
import { db } from '@/db/client';
import * as s from '@/db/schema';

const COOKIE = 'crm_session';
const TTL_MS = 12 * 60 * 60 * 1000;
const secret = () => process.env.SESSION_SECRET ?? 'dev-secret-change-me';

/**
 * Whether to mark the session cookie `Secure`.
 *
 * This follows how the app is *served*, not NODE_ENV. Tying it to NODE_ENV is a
 * common and nasty bug: a production build served over plain HTTP sets a Secure
 * cookie that browsers will return on top-level navigations but withhold from
 * fetch-based POSTs, so pages render while every form submission silently fails
 * authentication. Behind a TLS-terminating proxy set APP_URL to its https:// URL,
 * or force it with COOKIE_SECURE.
 */
function cookieSecure(): boolean {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  return (process.env.APP_URL ?? '').startsWith('https://');
}

function sign(id: string) {
  return `${id}.${createHmac('sha256', secret()).update(id).digest('base64url')}`;
}
export function unsign(token: string): string | null {
  const i = token.lastIndexOf('.');
  if (i < 0) return null;
  const id = token.slice(0, i);
  const want = Buffer.from(createHmac('sha256', secret()).update(id).digest('base64url'));
  const got = Buffer.from(token.slice(i + 1));
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return id;
}

export async function createSession(userId: string, organizationId: string, meta: { ip?: string; userAgent?: string } = {}) {
  const id = randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + TTL_MS);
  await db.insert(s.sessions).values({
    id, userId, organizationId, expiresAt,
    ip: meta.ip ?? null, userAgent: meta.userAgent ?? null,
    deviceClass: /mobile/i.test(meta.userAgent ?? '') ? 'mobile' : 'desktop',
  });
  (await cookies()).set(COOKIE, sign(id), {
    httpOnly: true, sameSite: 'lax', path: '/',
    secure: cookieSecure(), expires: expiresAt,
  });
  return id;
}

/**
 * Read the session cookie.
 *
 * `cookies()` is the normal path, but in a Server Action under this Next version
 * the cookie store can come back empty even though the request carries the header,
 * so we fall back to parsing `cookie` from `headers()`. Without this, every page
 * renders correctly while every form submission silently fails authentication.
 */
export async function readSessionCookie(): Promise<string | null> {
  try {
    const v = (await cookies()).get(COOKIE)?.value;
    if (v) return v;
  } catch { /* not available in this context */ }
  try {
    const header = (await headers()).get('cookie');
    if (!header) return null;
    for (const part of header.split(';')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      if (part.slice(0, i).trim() === COOKIE) return decodeURIComponent(part.slice(i + 1).trim());
    }
  } catch { /* ignore */ }
  return null;
}

export interface Principal {
  userId: string; organizationId: string; membershipId: string;
  /** The role itself, not only its name — role-scoped sharing needs the id. */
  roleId: string;
  roleName: string; firstName: string; lastName: string | null;
  permissions: Set<string>; scope: string;
  /** Empty = every stage. Otherwise the only stages this person may see. */
  stageIds: string[];
}

export async function currentPrincipal(): Promise<Principal | null> {
  const raw = await readSessionCookie();
  if (!raw) return null;
  const id = unsign(raw);
  if (!id) return null;

  const [row] = await db.select({
    userId: s.sessions.userId,
    organizationId: s.sessions.organizationId,
    firstName: s.users.firstName,
    lastName: s.users.lastName,
  }).from(s.sessions)
    .innerJoin(s.users, eq(s.users.id, s.sessions.userId))
    .where(and(eq(s.sessions.id, id), gt(s.sessions.expiresAt, new Date())))
    .limit(1);
  if (!row || !row.organizationId) return null;

  const [m] = await db.select({
    id: s.memberships.id, roleId: s.memberships.roleId, roleName: s.roles.name,
    stageIds: s.memberships.accessibleStageIds, expiresAt: s.memberships.expiresAt,
  }).from(s.memberships)
    .innerJoin(s.roles, eq(s.roles.id, s.memberships.roleId))
    .where(and(
      eq(s.memberships.userId, row.userId),
      eq(s.memberships.organizationId, row.organizationId),
      eq(s.memberships.state, 'active'),
    )).limit(1);
  if (!m) return null;
  // Time-boxed access ends on its own, without waiting for the sweep to suspend the account.
  if (m.expiresAt && m.expiresAt.getTime() < Date.now()) return null;

  const perms = await db.select({ id: s.rolePermissions.permissionId, scope: s.rolePermissions.scope })
    .from(s.rolePermissions).where(eq(s.rolePermissions.roleId, m.roleId));

  // Record scope is a property of lead visibility, so it comes from the scope attached
  // to lead.view. Taking whichever row Postgres returned first made a role with mixed
  // scopes resolve differently between requests — silently widening or narrowing what
  // a user could see, with no error to notice. Falling back to the narrowest granted
  // scope keeps an unconfigured role from accidentally seeing the whole organization.
  const RANK = { own: 0, team: 1, org: 2 } as const;
  const leadView = perms.find((x) => x.id === 'lead.view')?.scope;
  const narrowest = perms.length
    ? perms.reduce((a, b) => (RANK[a.scope as keyof typeof RANK] <= RANK[b.scope as keyof typeof RANK] ? a : b)).scope
    : 'own';

  return {
    userId: row.userId, organizationId: row.organizationId, membershipId: m.id,
    roleId: m.roleId, roleName: m.roleName, firstName: row.firstName, lastName: row.lastName,
    permissions: new Set(perms.map((p) => p.id)),
    scope: (leadView ?? narrowest ?? 'own') as 'own' | 'team' | 'org',
    stageIds: ((m.stageIds ?? []) as string[]).filter((x) => /^[0-9a-f-]{36}$/i.test(x)),
  };
}

export async function destroySession() {
  const jar = await cookies();
  const raw = jar.get(COOKIE)?.value;
  if (raw) {
    const id = unsign(raw);
    if (id) await db.delete(s.sessions).where(eq(s.sessions.id, id));
  }
  jar.delete(COOKIE);
}

export function can(p: Principal | null, permission: string): boolean {
  return !!p && p.permissions.has(permission);
}
