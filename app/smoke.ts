/**
 * End-to-end smoke test.
 *
 * Creates a real session, then requests every route as an authenticated user and
 * asserts a 200 with page content and no server-error markup. This is the check
 * that distinguishes "it compiles" from "it works".
 */
import { createHmac, randomBytes } from 'node:crypto';
import { Pool } from 'pg';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const SECRET = process.env.SESSION_SECRET ?? 'smoke-secret';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

function sign(id: string) {
  return `${id}.${createHmac('sha256', SECRET).update(id).digest('base64url')}`;
}

interface Case { path: string; expect?: string; name?: string }

async function main() {
  const org = (await pool.query(`SELECT id FROM organizations LIMIT 1`)).rows[0].id;
  const user = (await pool.query(
    `SELECT u.id FROM users u JOIN user_org_memberships m ON m.user_id=u.id
      JOIN roles r ON r.id=m.role_id WHERE r.name='Admin' AND m.organization_id=$1 AND u.password_hash IS NOT NULL
      LIMIT 1`, [org])).rows[0];
  if (!user) throw new Error('No admin user — run the demo seed first.');

  const sid = randomBytes(24).toString('base64url');
  await pool.query(
    `INSERT INTO sessions (id, user_id, organization_id, expires_at) VALUES ($1,$2,$3, now() + interval '1 hour')`,
    [sid, user.id, org],
  );
  const cookie = `crm_session=${sign(sid)}`;

  const lead = (await pool.query(
    `SELECT l.id FROM leads l JOIN lead_counters c ON c.lead_id=l.id
      WHERE l.organization_id=$1 ORDER BY c.outgoing_unanswered DESC LIMIT 1`, [org])).rows[0];
  const app = (await pool.query(`SELECT id FROM applications WHERE organization_id=$1 LIMIT 1`, [org])).rows[0];
  const view = (await pool.query(`SELECT id FROM saved_views WHERE organization_id=$1 LIMIT 1`, [org])).rows[0];
  const report = (await pool.query(`SELECT id FROM report_definitions WHERE organization_id=$1 LIMIT 1`, [org])).rows[0];
  const applyForm = (await pool.query(`SELECT slug FROM application_forms WHERE organization_id=$1 AND active LIMIT 1`, [org])).rows[0];

  const tabs = ['overview', 'interests', 'timeline', 'notes', 'calls', 'followups',
    'tasks', 'attachments', 'queries', 'applications', 'payments'];

  const cases: Case[] = [
    { path: '/reports', expect: 'Dashboard' },
    { path: '/reports?tab=pipeline', expect: 'Why we lose', name: 'dashboard · pipeline analytics' },
    { path: '/reports?tab=team', expect: 'Counsellor performance', name: 'dashboard · team analytics' },
    { path: '/reports?tab=sources', expect: 'Source by stage', name: 'dashboard · source analytics' },
    { path: '/reports?tab=quality', expect: 'Over-contacted', name: 'dashboard · data quality' },
    { path: '/leads', expect: 'Leads' },
    { path: `/leads?view=${view?.id ?? ''}`, name: 'leads · saved view' },
    { path: '/leads?q=a', name: 'leads · search' },
    { path: '/leads?sort=score.engagement&dir=desc', name: 'leads · sort by score' },
    { path: '/leads?page=2', name: 'leads · page 2' },
    { path: '/leads/new', expect: 'New lead' },
    ...tabs.map((t) => ({ path: `/leads/${lead.id}?tab=${t}`, name: `lead detail · ${t}` })),
    { path: '/raw-leads', expect: 'Raw Leads' },
    { path: '/applications', expect: 'Applications' },
    ...(app ? [{ path: `/applications/${app.id}`, name: 'application detail' }] : []),
    { path: '/payments', expect: 'Payments' },
    { path: '/coupons', expect: 'Coupons' },
    { path: '/coupons?tab=scholarship', expect: 'Scholarships', name: 'coupons · scholarships tab' },
    { path: '/coupons?tab=redemptions', expect: 'Redemption history', name: 'coupons · redemption audit' },
    { path: '/payments?tab=upcoming', name: 'payments · upcoming' },
    { path: '/payments?tab=links', name: 'payments · links' },
    { path: '/calendar', expect: 'Calendar' },
    { path: '/calendar?kind=tasks', name: 'calendar · tasks' },
    { path: '/calendar?kind=payments', name: 'calendar · payments' },
    { path: '/queries', expect: 'Queries' },
    { path: '/queries?status=open', name: 'queries · open' },
    { path: '/communications', expect: 'Communications' },
    { path: '/communications?type=call', name: 'communications · calls' },
    { path: '/inbox', expect: 'WhatsApp' },
    { path: '/chat', expect: 'Chatbot' },
    { path: '/bulk-actions', expect: 'Bulk Actions' },
    { path: '/audit', expect: 'Audit Log' },
    { path: '/support', expect: 'System Health' },
    { path: '/admin', expect: 'Organization' },
    { path: '/admin/stages', expect: 'Pipeline' },
    { path: '/admin/taxonomy', expect: 'Taxonomy' },
    { path: '/admin/channels', expect: 'Attribution' },
    { path: '/admin/fields', expect: 'Fields' },
    { path: '/admin/automations', expect: 'Automation' },
    { path: '/admin/scoring', expect: 'Lead Scoring' },
    { path: '/admin/templates', expect: 'Templates' },
    { path: '/admin/templates?channel=whatsapp', name: 'templates · whatsapp' },
    { path: '/admin/fees', expect: 'Fees' },
    { path: '/admin/forms', expect: 'Forms' },
    { path: '/admin/integrations', expect: 'Integrations' },
    { path: '/admin/variables', expect: 'Variables' },
    { path: '/admin/variables?edit=new', expect: 'New value', name: 'variables · new' },
    { path: '/admin/printables', expect: 'Printable Templates' },
    { path: '/admin/printables?edit=new', expect: 'New template', name: 'printables · new' },
    { path: '/admin/fields?groups=1', expect: 'Field groups', name: 'fields · manage groups' },
    { path: '/admin/reports', expect: 'Reports' },
    { path: '/admin/reports?edit=new', expect: 'New report', name: 'reports · new' },
    { path: '/admin/applications', expect: 'Applications' },
    { path: '/admin/applications?tab=fees', expect: 'Fees, per course', name: 'applications · fees' },
    { path: '/admin/applications?tab=cycle', expect: 'Admissions cycle', name: 'applications · cycle' },
    { path: '/admin/applications?tab=numbering', expect: 'Application numbers', name: 'applications · numbering' },
    { path: '/admin/applications?tab=reopen', expect: 'Re-open fields', name: 'applications · reopen' },
    { path: '/admin/applications?tab=portal', expect: 'Student portal', name: 'applications · portal' },
    { path: '/admin/telephony', expect: 'Telephony' },
    { path: '/admin/telephony?tab=numbers', expect: 'Numbers and who', name: 'telephony · numbers' },
    { path: '/admin/telephony?tab=calls', expect: 'Call events', name: 'telephony · call log' },
    { path: '/admin/import', expect: 'Data migration' },
    { path: '/admin/import?headers=first_name%2Cphone', expect: 'columns read', name: 'import · header mapping' },
    { path: '/admin/landing', expect: 'Landing pages' },
    { path: '/admin/landing?tab=templates', expect: 'Course page', name: 'landing · templates' },
    { path: '/admin/landing?tab=domains', expect: 'Custom domains', name: 'landing · domains' },
    { path: '/admin/landing?tab=sharing', expect: 'QR', name: 'landing · QR codes' },
    { path: '/api/qr?for=%2Fportal', expect: '<svg', name: 'a QR code renders' },
    { path: '/admin/communications', expect: 'Communications' },
    { path: '/admin/communications?tab=events', expect: 'What the system sends', name: 'communications · system messages' },
    { path: '/admin/communications?tab=dlt', expect: 'DLT registry', name: 'communications · DLT' },
    { path: '/reports?tab=saved', expect: 'Saved reports', name: 'dashboard · saved reports' },
    ...(report ? [{ path: `/reports/r/${report.id}`, expect: 'What this report says', name: 'a saved report opens' }] : []),
    { path: '/admin/users', expect: 'Users' },
    { path: '/admin/permissions', expect: 'Roles' },
    { path: '/admin/groups', expect: 'Hierarchical View' },
    { path: '/admin/import', expect: 'Import' },
    { path: '/admin/jobs', expect: 'Jobs' },
  ];

  let pass = 0; const failures: string[] = [];
  for (const c of cases) {
    const label = c.name ?? c.path;
    try {
      const res = await fetch(BASE + c.path, { headers: { cookie }, redirect: 'manual' });
      const body = res.status === 200 ? await res.text() : '';
      const problems: string[] = [];
      if (res.status !== 200) problems.push(`status ${res.status}`);
      if (res.status === 200) {
        if (body.length < 500) problems.push(`body only ${body.length} bytes`);
        if (/Application error|Internal Server Error|__NEXT_ERROR/i.test(body)) problems.push('error markup in page');
        if (c.expect && !body.includes(c.expect)) problems.push(`missing expected text "${c.expect}"`);
      }
      if (problems.length) { failures.push(`${label} — ${problems.join(', ')}`); console.log(`  FAIL ${label} — ${problems.join(', ')}`); }
      else { pass++; console.log(`  ok   ${label}`); }
    } catch (e) {
      failures.push(`${label} — ${e}`);
      console.log(`  FAIL ${label} — ${e}`);
    }
  }

  // CSV export, one route per entity.
  for (const entity of ['leads', 'raw-leads', 'applications', 'payments', 'communications', 'queries', 'audit']) {
    const r = await fetch(`${BASE}/api/export?entity=${entity}`, { headers: { cookie } });
    const ct = r.headers.get('content-type') ?? '';
    if (r.status === 200 && ct.includes('text/csv')) { pass++; console.log(`  ok   export · ${entity}`); }
    else { failures.push(`export ${entity} — ${r.status} ${ct}`); console.log(`  FAIL export · ${entity} — ${r.status} ${ct}`); }
  }

  // API endpoints
  for (const [name, path, init] of [
    ['API · conditions catalogue', '/api/conditions', { headers: { cookie } }],
    ['API · leads query', '/api/leads', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ conditions: { any: [{ all: [{ key: 'score.engagement', op: 'gt', value: 0 }] }] } }),
    }],
    ['API · rejects an invalid operator', '/api/leads', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ conditions: { any: [{ all: [{ key: 'email_verified', op: 'contains', value: 'x' }] }] } }),
    }],
  ] as [string, string, RequestInit][]) {
    const res = await fetch(BASE + path, init);
    const expectStatus = name.includes('rejects') ? 400 : 200;
    if (res.status === expectStatus) { pass++; console.log(`  ok   ${name} (${res.status})`); }
    else { failures.push(`${name} — status ${res.status}`); console.log(`  FAIL ${name} — status ${res.status}`); }
  }

  // The public form is the one route that must work with no session at all. Asserting
  // it here as well as in the security suite is deliberate: this is the suite that runs
  // first, and a public page that has started redirecting to /login is a total outage
  // for every campaign pointing at it.
  {
    const form = (await pool.query(
      `SELECT slug FROM public_forms WHERE organization_id=$1 AND active = true LIMIT 1`,
      [org])).rows[0];
    if (form) {
      const r = await fetch(`${BASE}/f/${form.slug}`, { redirect: 'manual' });
      if (r.status === 200) { pass++; console.log(`  ok   /f/${form.slug} renders with no session`); }
      else { failures.push(`/f/${form.slug} — status ${r.status}`); console.log(`  FAIL /f/${form.slug} — status ${r.status}`); }
      const missing = await fetch(`${BASE}/f/no-such-form-here`, { redirect: 'manual' });
      if (missing.status === 404) { pass++; console.log('  ok   an unknown form slug is a 404'); }
      else { failures.push(`unknown slug — status ${missing.status}`); console.log(`  FAIL unknown slug — status ${missing.status}`); }
    }
  }

  // Static assets must actually be served. A standalone build needs .next/static copied
  // next to server.js; when that is missing every page still returns 200 and renders
  // unstyled, which no HTML assertion above would catch.
  {
    const html = await (await fetch(BASE + '/leads', { headers: { cookie } })).text();
    const assets = [...html.matchAll(/(?:href|src)="(\/_next\/static\/[^"]+)"/g)].map((m) => m[1]);
    const css = assets.filter((a) => a.endsWith('.css'));
    const js = assets.filter((a) => a.endsWith('.js'));
    if (!css.length) { failures.push('page references no stylesheet'); console.log('  FAIL page references no stylesheet'); }
    else { pass++; console.log(`  ok   page references ${css.length} stylesheet(s) and ${js.length} script(s)`); }
    const bad: string[] = [];
    for (const a of [...css, ...js]) {
      const r = await fetch(BASE + a, { method: 'HEAD' });
      if (r.status !== 200) bad.push(`${a} → ${r.status}`);
    }
    if (bad.length) { failures.push(`static assets missing: ${bad.join(', ')}`); console.log(`  FAIL static assets missing — ${bad.join(', ')}`); }
    else { pass++; console.log(`  ok   every referenced static asset is served (${css.length + js.length} files)`); }

    // Files from /public are copied by the same postbuild step and fail the same way —
    // a missing logo is the first thing anyone notices and the last thing a 200 reveals.
    const pub = [...new Set([...html.matchAll(/(?:href|src)="(\/[a-zA-Z0-9._-]+\.(?:png|svg|ico|webp|jpg))"/g)]
      .map((m) => m[1]))];
    const badPub: string[] = [];
    for (const a of pub) {
      const r = await fetch(BASE + a, { method: 'HEAD' });
      if (r.status !== 200) badPub.push(`${a} → ${r.status}`);
    }
    // The browser asks for /favicon.ico whether or not the markup mentions it, so a
    // missing one is a 404 on every first page view — invisible to a check that only
    // follows references. It cost a battery run to find that out.
    const fav = await fetch(`${BASE}/favicon.ico`, { method: 'HEAD' });
    if (fav.status === 200) { pass++; console.log('  ok   /favicon.ico is served'); }
    else { failures.push(`/favicon.ico → ${fav.status}`); console.log(`  FAIL /favicon.ico → ${fav.status}`); }

    if (!pub.length) { failures.push('page references no public asset — the brand mark is missing'); console.log('  FAIL page references no public asset'); }
    else if (badPub.length) { failures.push(`public assets missing: ${badPub.join(', ')}`); console.log(`  FAIL public assets missing — ${badPub.join(', ')}`); }
    else { pass++; console.log(`  ok   every referenced public asset is served (${pub.length} files)`); }
  }

  // Every permission string referenced in the code must exist in the catalogue.
  // requirePermission denies an unknown id silently, so a typo does not fail loudly —
  // it quietly turns a working feature into one nobody can reach.
  {
    const { readFileSync, readdirSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => {
      const full = join(d, f);
      return statSync(full).isDirectory() ? walk(full)
        : /\.tsx?$/.test(f) && !/\.test\./.test(f) ? [full] : [];
    });
    const used = new Set<string>();
    for (const f of walk('src')) {
      const text = readFileSync(f, 'utf8');
      for (const m of text.matchAll(/require(?:Permission|LeadAccess|ChildAccess)\(\s*'([a-z_.]+)'/g)) used.add(m[1]);
      for (const m of text.matchAll(/\bcan\(\s*p\s*,\s*'([a-z_.]+)'/g)) used.add(m[1]);
      for (const m of text.matchAll(/permissions\.has\(\s*'([a-z_.]+)'/g)) used.add(m[1]);
    }
    const known = new Set((await pool.query(`SELECT id FROM permissions`)).rows.map((r) => r.id));
    const unknown = [...used].filter((u) => !known.has(u));
    if (unknown.length) {
      failures.push(`permissions referenced but not defined: ${unknown.join(', ')}`);
      console.log(`  FAIL permissions referenced but not defined — ${unknown.join(', ')}`);
    } else {
      pass++; console.log(`  ok   all ${used.size} referenced permissions exist in the catalogue`);
    }
  }

  // Every pgEnum the app declares must match the labels actually in the database.
  // A hand-written list that drifts does not fail type-check — it reaches Postgres as
  // an invalid cast and surfaces as a 500 on a form the user just submitted.
  {
    const schema = await import('./src/db/schema');
    const declared = (Object.values(schema) as unknown[])
      .filter((v): v is { enumName: string; enumValues: readonly string[] } =>
        !!v && typeof v === 'object' && 'enumName' in (v as object) && 'enumValues' in (v as object));
    const actual = new Map<string, string[]>();
    for (const r of (await pool.query(
      `SELECT t.typname, e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid
        ORDER BY t.typname, e.enumsortorder`)).rows) {
      if (!actual.has(r.typname)) actual.set(r.typname, []);
      actual.get(r.typname)!.push(r.enumlabel);
    }
    const drift: string[] = [];
    for (const e of declared) {
      const db = actual.get(e.enumName);
      if (!db) { drift.push(`${e.enumName} is not in the database`); continue; }
      const missing = e.enumValues.filter((v) => !db.includes(v));
      const extra = db.filter((v) => !e.enumValues.includes(v));
      if (missing.length) drift.push(`${e.enumName} declares ${missing.join('/')} which the database lacks`);
      if (extra.length) drift.push(`${e.enumName} is missing ${extra.join('/')} that the database has`);
    }
    if (drift.length) {
      failures.push(`enum drift: ${drift.join('; ')}`);
      console.log(`  FAIL enum drift — ${drift.join('; ')}`);
    } else { pass++; console.log(`  ok   all ${declared.length} enums match the database`); }
  }

  // The login page renders for anonymous visitors and redirects authenticated ones.
  const loginAnon = await fetch(BASE + '/login', { redirect: 'manual' });
  const loginBody = loginAnon.status === 200 ? await loginAnon.text() : '';
  if (loginAnon.status === 200 && loginBody.includes('Sign in')) { pass++; console.log('  ok   login page renders for anonymous visitors'); }
  else { failures.push(`login page returned ${loginAnon.status}`); console.log(`  FAIL login page returned ${loginAnon.status}`); }

  const loginAuthed = await fetch(BASE + '/login', { headers: { cookie }, redirect: 'manual' });
  if (loginAuthed.status === 307 || loginAuthed.status === 302) { pass++; console.log('  ok   login page redirects an authenticated user away'); }
  else { failures.push(`authenticated /login returned ${loginAuthed.status}`); console.log(`  FAIL authenticated /login returned ${loginAuthed.status}`); }

  /* The applicant-facing pages, which a stranger reaches with no session at all.
     They must render rather than redirect — a portal that bounces an applicant to
     a staff login is a portal nobody uses twice. */
  for (const [path, want, name] of [
    ['/portal', 'code', 'the portal sign-in page renders for a stranger'],
    ...(applyForm ? [[`/apply/${applyForm.slug}`, 'How to reach you', 'the application form renders for a stranger']] : []),
  ] as [string, string, string][]) {
    const r = await fetch(BASE + path, { redirect: 'manual' });
    const body = r.status === 200 ? await r.text() : '';
    if (r.status === 200 && body.includes(want)) { pass++; console.log(`  ok   ${name}`); }
    else { failures.push(`${name} — ${r.status}`); console.log(`  FAIL ${name} — ${r.status}`); }
  }
  {
    const r = await fetch(BASE + '/apply/definitely-not-a-form', { redirect: 'manual' });
    if (r.status === 404) { pass++; console.log('  ok   an unknown application slug is a 404'); }
    else { failures.push(`unknown apply slug returned ${r.status}`); console.log(`  FAIL unknown apply slug → ${r.status}`); }
  }

  // Unauthenticated access must redirect, not leak.
  const anon = await fetch(BASE + '/leads', { redirect: 'manual' });
  if (anon.status === 307 || anon.status === 302) { pass++; console.log('  ok   unauthenticated /leads redirects to login'); }
  else { failures.push(`anon /leads returned ${anon.status}`); console.log(`  FAIL anon /leads returned ${anon.status}`); }

  await pool.query(`DELETE FROM sessions WHERE id=$1`, [sid]);
  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) { console.log('\nFailures:'); failures.forEach((f) => console.log('  - ' + f)); }
  await pool.end();
  process.exit(failures.length ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
