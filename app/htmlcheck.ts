/**
 * Structural validity of every server-rendered page.
 *
 * React hydrates against the DOM the browser built from our HTML. If the markup is
 * invalid — a block element inside a phrasing one, a stray cell outside a row — the
 * parser silently rearranges it, the client tree no longer matches, and hydration
 * fails. That shows up as an intermittent minified React error rather than anything
 * that points at the offending element, so it is worth checking the markup directly.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { HtmlValidate } from 'html-validate';
import { allRoutes } from './src/lib/testing/routes';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const SECRET = process.env.SESSION_SECRET ?? 'smoke-secret';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const sign = (id: string) => `${id}.${createHmac('sha256', SECRET).update(id).digest('base64url')}`;

// Only rules about tree structure. Accessibility and style rules are a separate concern
// and would drown the signal we are actually after here.
const validator = new HtmlValidate({
  root: true,
  rules: {
    'element-permitted-content': 'error',
    'element-permitted-parent': 'error',
    'close-order': 'error',
    'no-dup-id': 'error',
    // Repeated control names are deliberate: that is how a checkbox group reaches
    // formData.getAll(). Structure, not naming, is what breaks hydration.
    'form-dup-name': 'off',
    'void-style': 'off',
  },
});

async function main() {
  const org = (await pool.query(`SELECT id FROM organizations ORDER BY created_at LIMIT 1`)).rows[0].id;
  const user = (await pool.query(
    `SELECT u.id FROM users u JOIN user_org_memberships m ON m.user_id=u.id
      JOIN roles r ON r.id=m.role_id WHERE r.name='Admin' AND m.organization_id=$1 LIMIT 1`,
    [org])).rows[0];
  const sid = randomBytes(24).toString('base64url');
  await pool.query(
    `INSERT INTO sessions (id,user_id,organization_id,expires_at) VALUES ($1,$2,$3, now()+interval '1 hour')`,
    [sid, user.id, org]);
  const cookie = `crm_session=${sign(sid)}`;
  // The page states are the shared list: one suite adding a screen adds it for all.
  const paths = await allRoutes(pool, org);


  let pass = 0; const failures: string[] = [];
  for (const path of paths) {
    const res = await fetch(BASE + path, { headers: { cookie } });
    if (res.status !== 200) { failures.push(`${path} — status ${res.status}`); console.log(`  FAIL ${path} — status ${res.status}`); continue; }
    const html = await res.text();
    const report = await validator.validateString(html, 'page.html');
    const problems = report.results.flatMap((r) => r.messages)
      .filter((m) => m.severity >= 2)
      // One framework artefact, scoped as narrowly as it can be. A route whose metadata
      // comes from an async generateMetadata streams that metadata after the shell has
      // flushed, so the served HTML carries <title>, <meta> and <link> at the end of
      // <body>; the browser's parser and React both hoist them into <head>. Which of
      // the three appears, and which rule it trips, varies run to run with where the
      // stream broke — so the exception names the cause rather than chasing each
      // symptom. It applies only to /f/ pages, which are the only routes in the product
      // that generate metadata asynchronously, and only to those three elements. Every
      // other rule, and every other element, still fails on those pages.
      .filter((m) => !(
        path.startsWith('/f/')
        && (m.ruleId === 'element-permitted-content' || m.ruleId === 'element-permitted-parent')
        && /<(title|meta|link)> element/.test(m.message)))
      .map((m) => `${m.ruleId} at ${m.line}:${m.column} — ${m.message}`);
    if (problems.length) {
      failures.push(`${path} — ${problems[0]}`);
      console.log(`  FAIL ${path}`);
      for (const pr of problems.slice(0, 3)) console.log(`        ${pr}`);
    } else { pass++; console.log(`  ok   ${path}`); }
  }

  await pool.query(`DELETE FROM sessions WHERE id=$1`, [sid]);
  console.log(`\n${pass} pages structurally valid, ${failures.length} with problems`);
  if (failures.length) { console.log('\nProblems:'); failures.forEach((f) => console.log('  - ' + f)); }
  await pool.end();
  process.exit(failures.length ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
