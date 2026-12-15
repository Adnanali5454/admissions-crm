/**
 * The role matrix, walked.
 *
 * The other suites sign in as an Admin, who can see everything. This one signs in as
 * every role the product ships with and opens every screen, because the failures that
 * matter here are invisible to an Admin: a page that 500s when a counsellor opens it
 * because it assumes a permission they lack; a navigation item that leads to a
 * redirect; a control offered to someone who cannot use it, so the only way to find
 * out is to press it and get an error.
 *
 * Three things are asserted for every role and every route:
 *
 *   1. it answers — 200 if the role may see it, a redirect if not. Never a 500, and
 *      never a 200 that is really an error page.
 *   2. the navigation does not lie. Every link the sidebar offers that role must lead
 *      somewhere that role can actually open.
 *   3. no screen offers a control the role is not permitted to use. A disabled-looking
 *      button that returns "Not permitted" is a worse answer than no button.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const SECRET = process.env.SESSION_SECRET ?? 'smoke-secret';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let pass = 0; const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log(`  ok   ${name}`); }
  else { failures.push(`${name} — ${detail}`); console.log(`  FAIL ${name} ${detail}`); }
}
const sign = (id: string) => `${id}.${createHmac('sha256', SECRET).update(id).digest('base64url')}`;

/** Which permission each route needs to be openable at all. */
const ROUTE_PERMISSION: Record<string, string> = {
  '/leads': 'lead.view',
  '/leads/new': 'lead.create',
  '/raw-leads': 'lead.view',
  '/reports': 'report.view',
  '/applications': 'application.view',
  '/payments': 'payment.view',
  '/calendar': 'lead.view',
  '/queries': 'lead.view',
  '/communications': 'lead.view',
  '/inbox': 'lead.view',
  '/chat': 'lead.view',
  '/bulk-actions': 'lead.bulk',
  '/audit': 'audit.view',
  '/support': 'config.view',
  '/admin': 'config.view',
  '/admin/stages': 'config.view',
  '/admin/taxonomy': 'config.view',
  '/admin/channels': 'config.view',
  '/admin/fields': 'config.view',
  '/admin/automations': 'config.view',
  '/admin/scoring': 'config.view',
  '/admin/templates': 'config.view',
  '/admin/fees': 'config.view',
  '/admin/forms': 'config.view',
  '/admin/integrations': 'config.manage',
  '/admin/users': 'user.manage',
  '/admin/permissions': 'user.manage',
  '/admin/groups': 'group.manage',
  '/admin/import': 'lead.bulk',
  '/admin/jobs': 'config.manage',
};

/**
 * Controls that must only appear for someone who may use them.
 *
 * The text is what a person sees, so that is what is searched for. A button whose
 * only feedback is "Not permitted" after it is pressed is worse than no button:
 * it teaches people that the product is unreliable rather than that they lack access.
 */
const GATED_CONTROLS: { path: string; text: string; permission: string }[] = [
  { path: '/leads', text: 'Export CSV', permission: 'lead.export' },
  { path: '/leads', text: 'Reassign', permission: 'lead.bulk' },
  { path: '/leads', text: 'Re-churn', permission: 'lead.bulk' },
  { path: '/admin/stages', text: 'Add stage', permission: 'config.manage' },
  { path: '/admin/fields', text: 'Add field', permission: 'config.manage' },
  { path: '/admin/templates', text: 'Save template', permission: 'config.manage' },
  { path: '/admin/automations', text: 'New rule', permission: 'config.manage' },
  { path: '/admin/forms', text: 'New public form', permission: 'config.manage' },
];

async function main() {
  const org = (await pool.query(`SELECT id FROM organizations ORDER BY created_at LIMIT 1`)).rows[0].id;
  const stamp = Date.now().toString().slice(-6);

  // Sweep any fixture left by an interrupted run before building this one's.
  await pool.query(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'rolewalk-%@example.com')`);
  await pool.query(`DELETE FROM user_org_memberships WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'rolewalk-%@example.com')`);
  await pool.query(`DELETE FROM users WHERE email LIKE 'rolewalk-%@example.com'`);

  const roles = (await pool.query(
    `SELECT r.id, r.name,
            coalesce(min(rp.scope), 'own') AS scope,
            coalesce(array_agg(rp.permission_id) FILTER (WHERE rp.permission_id IS NOT NULL), '{}') AS perms
       FROM roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id
      WHERE r.organization_id = $1
      GROUP BY r.id, r.name ORDER BY r.name`, [org])).rows as
    { id: string; name: string; scope: string; perms: string[] }[];

  console.log(`\nWalking ${roles.length} roles over ${Object.keys(ROUTE_PERMISSION).length} routes.`);

  const made: string[] = [];
  for (const role of roles) {
    const perms = new Set(role.perms);
    const userId = randomUUID(); const memId = randomUUID();
    await pool.query(`INSERT INTO users (id,email,first_name,last_name) VALUES ($1,$2,$3,'Walker')`,
      [userId, `rolewalk-${stamp}-${role.name.replace(/\W+/g, '')}@example.com`, role.name]);
    await pool.query(
      `INSERT INTO user_org_memberships (id,user_id,organization_id,role_id,state)
       VALUES ($1,$2,$3,$4,'active')`, [memId, userId, org, role.id]);
    made.push(userId);

    const sid = randomBytes(24).toString('base64url');
    await pool.query(
      `INSERT INTO sessions (id,user_id,organization_id,expires_at)
       VALUES ($1,$2,$3, now()+interval '1 hour')`, [sid, userId, org]);
    const cookie = `crm_session=${sign(sid)}`;

    console.log(`\n— ${role.name} (${role.scope} scope, ${perms.size} permissions) —`);

    let opened = 0; let turnedAway = 0;
    const wrong: string[] = [];
    const bodies = new Map<string, string>();

    for (const [path, needed] of Object.entries(ROUTE_PERMISSION)) {
      const res = await fetch(BASE + path, { headers: { cookie }, redirect: 'manual' });
      const allowed = perms.has(needed);
      const body = res.status === 200 ? await res.text() : '';
      if (res.status === 200) bodies.set(path, body);

      if (res.status >= 500) { wrong.push(`${path} → ${res.status}`); continue; }
      // A 200 carrying Next's error shell is a crash wearing a success code.
      if (res.status === 200 && /Application error|digest&quot;|Internal Server Error/.test(body)) {
        wrong.push(`${path} → error page with a 200`);
        continue;
      }
      if (allowed && res.status === 200) { opened++; continue; }
      if (!allowed && (res.status === 307 || res.status === 302)) { turnedAway++; continue; }
      if (allowed) wrong.push(`${path} → ${res.status}, but ${role.name} has ${needed}`);
      else wrong.push(`${path} → ${res.status}, but ${role.name} lacks ${needed}`);
    }

    check(`${role.name}: every route answers correctly (${opened} opened, ${turnedAway} refused)`,
      wrong.length === 0, wrong.slice(0, 4).join('; '));

    /* ── the navigation must not offer a dead end ──────────────── */
    const home = bodies.get('/leads') ?? bodies.get('/') ?? '';
    if (home) {
      const navLinks = [...new Set([...home.matchAll(/<a[^>]+class="nav[^"]*"[^>]+href="([^"]+)"/g)]
        .map((m) => m[1]))];
      const alt = [...new Set([...home.matchAll(/href="(\/[a-z][^"#?]*)"/g)].map((m) => m[1]))];
      const links = navLinks.length ? navLinks : alt.filter((l) => ROUTE_PERMISSION[l] !== undefined);
      const dead: string[] = [];
      for (const l of links) {
        const r = await fetch(BASE + l, { headers: { cookie }, redirect: 'manual' });
        if (r.status !== 200) dead.push(`${l} → ${r.status}`);
      }
      check(`${role.name}: every navigation link leads somewhere they can open (${links.length} links)`,
        dead.length === 0, dead.slice(0, 4).join('; '));
    }

    /* ── no screen offers a control they cannot use ───────────── */
    const offered: string[] = [];
    for (const g of GATED_CONTROLS) {
      const body = bodies.get(g.path);
      if (!body) continue;                       // they cannot open the page at all
      if (body.includes(g.text) && !perms.has(g.permission)) {
        offered.push(`"${g.text}" on ${g.path} without ${g.permission}`);
      }
    }
    check(`${role.name}: no screen offers a control they are not permitted to use`,
      offered.length === 0, offered.slice(0, 3).join('; '));

    await pool.query(`DELETE FROM sessions WHERE id=$1`, [sid]);
  }

  /* ── cleanup ─────────────────────────────────────────────────── */
  await pool.query(`DELETE FROM user_org_memberships WHERE user_id = ANY($1::uuid[])`, [made]);
  await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [made]);

  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) { console.log('\nFailures:'); failures.forEach((f) => console.log('  - ' + f)); }
  await pool.end();
  process.exit(failures.length ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
