/**
 * The HTTP API, audited.
 *
 * Three endpoints are reachable without going through a screen, so they are the
 * surfaces most likely to be handed to an integration — and the ones where a
 * missing check is a data leak rather than a broken page. Each is examined for the
 * same four things:
 *
 *   authentication — an anonymous caller gets nothing,
 *   authorisation  — a signed-in caller without the permission gets nothing,
 *   input          — malformed, hostile and out-of-range input is refused with a
 *                    4xx that says why, never a 500 and never a silently wrong
 *                    default,
 *   isolation      — what comes back belongs to the caller's organisation and to
 *                    their scope, and nothing else.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const SECRET = process.env.SESSION_SECRET ?? 'smoke-secret';
// Test cleanup removes the audit rows the suite itself produced; the application never sets this.
const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: '-c crm.allow_audit_delete=on' });
const sign = (id: string) => `${id}.${createHmac('sha256', SECRET).update(id).digest('base64url')}`;

let pass = 0; const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log(`  ok   ${name}`); }
  else { failures.push(`${name} — ${detail}`); console.log(`  FAIL ${name} — ${detail}`); }
}

/** A throwaway member of `org` in `roleName`, and the cookie that signs them in. */
async function signInAs(org: string, roleId: string, tag: string) {
  const userId = randomUUID(); const memId = randomUUID();
  await pool.query(`INSERT INTO users (id,email,first_name,last_name) VALUES ($1,$2,$3,'Probe')`,
    [userId, `apiprobe-${Date.now().toString().slice(-6)}-${tag}@example.com`, tag]);
  await pool.query(
    `INSERT INTO user_org_memberships (id,user_id,organization_id,role_id,state)
     VALUES ($1,$2,$3,$4,'active')`, [memId, userId, org, roleId]);
  const sid = randomBytes(24).toString('base64url');
  await pool.query(
    `INSERT INTO sessions (id,user_id,organization_id,expires_at)
     VALUES ($1,$2,$3, now()+interval '1 hour')`, [sid, userId, org]);
  return { cookie: `crm_session=${sign(sid)}`, userId };
}

const postLeads = (body: unknown, cookie?: string) => fetch(`${BASE}/api/leads`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
  body: typeof body === 'string' ? body : JSON.stringify(body),
  redirect: 'manual',
});

async function main() {
  const org = (await pool.query(`SELECT id FROM organizations ORDER BY created_at LIMIT 1`)).rows[0].id;

  // Left-over probes from an interrupted run, swept before this one builds its own.
  await pool.query(
    `DELETE FROM audit_log WHERE actor_id IN
       (SELECT m.id FROM user_org_memberships m JOIN users u ON u.id=m.user_id
         WHERE u.email LIKE 'apiprobe-%@example.com')`);
  await pool.query(
    `DELETE FROM printable_issues WHERE actor_id IN
       (SELECT m.id FROM user_org_memberships m JOIN users u ON u.id=m.user_id
         WHERE u.email LIKE 'apiprobe-%@example.com')`);
  await pool.query(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'apiprobe-%@example.com')`);
  await pool.query(`DELETE FROM user_org_memberships WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'apiprobe-%@example.com')`);
  await pool.query(`DELETE FROM users WHERE email LIKE 'apiprobe-%@example.com'`);

  await pool.query(`DELETE FROM roles WHERE organization_id=$1 AND name LIKE 'API probe %'`, [org]);

  const roles = (await pool.query(
    `SELECT r.id, r.name,
            coalesce(array_agg(rp.permission_id) FILTER (WHERE rp.permission_id IS NOT NULL), '{}') AS perms
       FROM roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id
      WHERE r.organization_id = $1 GROUP BY r.id, r.name`, [org])).rows as
    { id: string; name: string; perms: string[] }[];

  const admin = roles.find((r) => r.name === 'Admin')!;
  // Every role the product ships with can view leads, so the 403 branch has nothing
  // to exercise it. A throwaway role holding no permissions at all is made for the
  // duration of the run: it is the only way to prove that "signed in" and "allowed"
  // are separate questions, which is exactly the distinction an API gets wrong.
  const outsiderId = randomUUID();
  await pool.query(`INSERT INTO roles (id, organization_id, name) VALUES ($1,$2,$3)`,
    [outsiderId, org, `API probe ${Date.now().toString().slice(-6)}`]);
  const noExport = roles.find((r) => r.perms.includes('lead.view') && !r.perms.includes('lead.export'));

  const a = await signInAs(org, admin.id, 'admin');
  const o = await signInAs(org, outsiderId, 'outsider');
  const ne = noExport ? await signInAs(org, noExport.id, 'noexport') : null;
  const made = [a.userId, o.userId, ...(ne ? [ne.userId] : [])];

  console.log('\n— GET /api/conditions —');
  {
    const anon = await fetch(`${BASE}/api/conditions`, { redirect: 'manual' });
    check('anonymous is refused', anon.status === 401, `got ${anon.status}`);

    const res = await fetch(`${BASE}/api/conditions`, { headers: { cookie: a.cookie } });
    const body = await res.json().catch(() => null) as
      { fields?: { key: string; label: string; kind: string }[]; operators?: unknown } | null;
    check('signed in gets the catalogue', res.status === 200 && !!body?.fields?.length,
      `status ${res.status}, ${body?.fields?.length ?? 0} fields`);
    check('every field is fully described',
      !!body?.fields?.every((f) => f.key && f.label && f.kind),
      'a field is missing key, label or kind');
    check('operators are published with it', !!body?.operators);
  }

  console.log('\n— POST /api/leads —');
  {
    const anon = await postLeads({});
    check('anonymous is refused', anon.status === 401, `got ${anon.status}`);

    const forbidden = await postLeads({}, o.cookie);
    check('a signed-in caller with no permissions is refused', forbidden.status === 403, `got ${forbidden.status}`);

    const get = await fetch(`${BASE}/api/leads`, { headers: { cookie: a.cookie }, redirect: 'manual' });
    check('GET is not an accepted method', get.status === 405, `got ${get.status}`);

    const junk = await postLeads('{not json', a.cookie);
    check('unparseable body is a 400', junk.status === 400, `got ${junk.status}`);

    const arr = await postLeads([1, 2, 3], a.cookie);
    check('a JSON array body is a 400', arr.status === 400, `got ${arr.status}`);

    const nan = await postLeads({ page: 'two' }, a.cookie);
    check('a non-numeric page is a 400', nan.status === 400, `got ${nan.status}`);

    const huge = await postLeads({ pageSize: 100000 }, a.cookie);
    const hugeBody = await huge.json() as { rows?: unknown[] };
    check('an enormous pageSize is clamped, not honoured',
      huge.status === 200 && (hugeBody.rows?.length ?? 0) <= 200,
      `status ${huge.status}, ${hugeBody.rows?.length} rows`);

    const unknown = await postLeads(
      { conditions: { any: [{ all: [{ key: 'no.such.field', op: 'eq', value: 'x' }] }] } }, a.cookie);
    check('an unknown condition key is a 400 with reasons',
      unknown.status === 400 && Array.isArray((await unknown.json()).issues), `got ${unknown.status}`);

    const badOp = await postLeads(
      { conditions: { any: [{ all: [{ key: 'lead.stage', op: 'drop', value: 'x' }] }] } }, a.cookie);
    check('an unknown operator is a 400', badOp.status === 400, `got ${badOp.status}`);

    // The value is the one part of a condition that is caller-supplied text. It must
    // reach Postgres as a parameter and nothing else.
    const inject = await postLeads({
      conditions: { any: [{ all: [{ key: 'lead.first_name', op: 'contains', value: "'; DROP TABLE leads; --" }] }] },
    }, a.cookie);
    check('a SQL payload in a condition value is handled, not executed',
      inject.status === 200 || inject.status === 400, `got ${inject.status}`);
    const leadsAlive = (await pool.query(`SELECT count(*)::int AS n FROM leads WHERE organization_id=$1`, [org])).rows[0].n;
    check('the leads table is still there', leadsAlive > 0, `${leadsAlive} rows`);

    const search = await postLeads({ search: "%' OR 1=1 --", pageSize: 5 }, a.cookie);
    check('a SQL payload in the search box is handled', search.status === 200, `got ${search.status}`);

    const ok = await postLeads({ pageSize: 10 }, a.cookie);
    const okBody = await ok.json() as { rows?: { id: string }[]; total?: number };
    check('a valid request returns rows and a total',
      ok.status === 200 && Array.isArray(okBody.rows) && typeof okBody.total === 'number',
      `status ${ok.status}`);

    // Isolation. Every id that came back must belong to this organisation — the one
    // assertion that catches a scope clause dropped from a query.
    if (okBody.rows?.length) {
      const ids = okBody.rows.map((r) => r.id);
      const mine = (await pool.query(
        `SELECT count(*)::int AS n FROM leads WHERE id = ANY($1::uuid[]) AND organization_id=$2`,
        [ids, org])).rows[0].n;
      check('every row returned belongs to the caller\'s organisation', mine === ids.length,
        `${mine} of ${ids.length}`);
    }
  }

  console.log('\n— GET /api/export —');
  {
    const anon = await fetch(`${BASE}/api/export?entity=leads`, { redirect: 'manual' });
    check('anonymous is turned away', anon.status !== 200, `got ${anon.status}`);

    const unknown = await fetch(`${BASE}/api/export?entity=everything`, { headers: { cookie: a.cookie }, redirect: 'manual' });
    check('an unknown entity is a 400', unknown.status === 400, `got ${unknown.status}`);

    if (ne) {
      const refused = await fetch(`${BASE}/api/export?entity=leads`, { headers: { cookie: ne.cookie }, redirect: 'manual' });
      check(`${noExport!.name} without lead.export cannot export leads`, refused.status !== 200, `got ${refused.status}`);
    }

    const before = (await pool.query(
      `SELECT count(*)::int AS n FROM audit_log WHERE organization_id=$1 AND category='Export'`, [org])).rows[0].n;

    for (const entity of ['leads', 'raw-leads', 'applications', 'payments', 'communications', 'audit', 'queries']) {
      const res = await fetch(`${BASE}/api/export?entity=${entity}`, { headers: { cookie: a.cookie }, redirect: 'manual' });
      const type = res.headers.get('content-type') ?? '';
      const disp = res.headers.get('content-disposition') ?? '';
      // Read the bytes, not the decoded string: Response.text() strips a leading
      // byte-order mark, which is precisely the thing being checked for.
      const bytes = res.status === 200 ? new Uint8Array(await res.arrayBuffer()) : new Uint8Array();
      const text = new TextDecoder().decode(bytes);
      check(`${entity} exports as a downloadable CSV`,
        res.status === 200 && type.startsWith('text/csv') && disp.includes('attachment') && bytes.length > 0,
        `status ${res.status}, type ${type}`);
      if (bytes.length) {
        // Excel needs the BOM to read Indian names correctly, and a leading = in a
        // cell is a formula waiting to run on someone else's machine.
        check(`${entity} CSV is Excel-safe`,
          bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF, 'no UTF-8 BOM');
        const cells = text.split(/\r?\n/).flatMap((l) => l.split(','));
        check(`${entity} CSV has no unescaped formula`,
          !cells.some((c) => /^[=+@]/.test(c)), 'a cell begins with a formula character');
      }
    }

    const after = (await pool.query(
      `SELECT count(*)::int AS n FROM audit_log WHERE organization_id=$1 AND category='Export'`, [org])).rows[0].n;
    check('every export is written to the audit log', after - before === 7, `${after - before} of 7 recorded`);

    // Redaction. Call notes are the one exported field that carries what was said, so
    // they are withheld from anyone who cannot already read the audit trail.
    if (ne) {
      const theirs = await fetch(`${BASE}/api/export?entity=communications`, { headers: { cookie: ne.cookie }, redirect: 'manual' });
      if (theirs.status === 200) {
        const text = await theirs.text();
        // Notes are the last column. Every data row must carry the redaction marker
        // or nothing at all; a row with anything else in it is a leak. An export with
        // no rows in that role's scope proves nothing either way, so it passes.
        const rows = text.split(/\r?\n/).slice(1).filter((l) => l.trim());
        const leaked = rows.filter((l) => {
          const last = l.split(',').pop() ?? '';
          return last.trim() !== '' && last.trim() !== '[redacted]';
        });
        check('call notes are redacted for a caller without audit.view',
          leaked.length === 0, `${leaked.length} of ${rows.length} rows carry a note`);
      } else { pass++; console.log('  ok   communications export is refused outright for that role'); }
    }
  }

  console.log('\n— GET /api/print/{template} —');
  {
    const tpl = (await pool.query(
      `SELECT id, key FROM printable_templates WHERE organization_id=$1 AND active LIMIT 1`, [org])).rows[0];
    const lead = (await pool.query(
      `SELECT id FROM leads WHERE organization_id=$1 AND deleted_at IS NULL LIMIT 1`, [org])).rows[0];

    if (!tpl || !lead) {
      pass++; console.log('  ok   no printable template or lead seeded — nothing to exercise');
    } else {
      const anon = await fetch(`${BASE}/api/print/${tpl.id}?lead=${lead.id}`, { redirect: 'manual' });
      check('anonymous cannot produce a document', anon.status !== 200, `got ${anon.status}`);

      const refused = await fetch(`${BASE}/api/print/${tpl.id}?lead=${lead.id}`,
        { headers: { cookie: o.cookie }, redirect: 'manual' });
      check('a signed-in caller with no permissions is refused', refused.status !== 200, `got ${refused.status}`);

      const unknown = await fetch(`${BASE}/api/print/00000000-0000-0000-0000-000000000000?lead=${lead.id}`,
        { headers: { cookie: a.cookie }, redirect: 'manual' });
      check('an unknown template is a 404', unknown.status === 404, `got ${unknown.status}`);

      const malformed = await fetch(`${BASE}/api/print/not-a-uuid?lead=${lead.id}`,
        { headers: { cookie: a.cookie }, redirect: 'manual' });
      check('a malformed template id is a 404, not a 500', malformed.status === 404, `got ${malformed.status}`);

      const noLead = await fetch(`${BASE}/api/print/${tpl.id}`,
        { headers: { cookie: a.cookie }, redirect: 'manual' });
      check('producing a document with no lead named is a 400', noLead.status === 400, `got ${noLead.status}`);

      const foreign = await fetch(`${BASE}/api/print/${tpl.id}?lead=00000000-0000-0000-0000-000000000000`,
        { headers: { cookie: a.cookie }, redirect: 'manual' });
      check('a lead id that reaches nothing is refused, not rendered',
        foreign.status === 403, `got ${foreign.status}`);

      const issuedBefore = Number((await pool.query(
        `SELECT count(*)::int AS n FROM printable_issues WHERE template_id=$1`, [tpl.id])).rows[0].n);

      const res = await fetch(`${BASE}/api/print/${tpl.id}?lead=${lead.id}`,
        { headers: { cookie: a.cookie }, redirect: 'manual' });
      const html = res.status === 200 ? await res.text() : '';
      check('an admin gets the merged document', res.status === 200, `got ${res.status}`);
      check('it is served as HTML', (res.headers.get('content-type') ?? '').includes('text/html'));
      // A printable document is per-lead and per-moment. A cached copy is one
      // student's offer letter served to whoever asks next.
      check('it is never cached', (res.headers.get('cache-control') ?? '').includes('no-store'),
        res.headers.get('cache-control') ?? 'absent');
      check('it carries a real @page rule rather than a pixel width', html.includes('@page'));
      check('no script survives into the document', !/<script\b/i.test(html));
      check('no inline event handler survives', !/\son[a-z]+\s*=/i.test(html.replace(/onclick="window\.print\(\)"/g, '')));

      const issuedAfter = Number((await pool.query(
        `SELECT count(*)::int AS n FROM printable_issues WHERE template_id=$1`, [tpl.id])).rows[0].n);
      check('the issue is recorded against the lead', issuedAfter === issuedBefore + 1,
        `${issuedAfter - issuedBefore} recorded`);

      const stored = (await pool.query(
        `SELECT rendered FROM printable_issues WHERE template_id=$1 ORDER BY created_at DESC LIMIT 1`,
        [tpl.id])).rows[0];
      check('a copy of what was issued is kept, not just a reference',
        !!stored?.rendered && String(stored.rendered).length > 100);

      // A batch, the way the bulk action creates one. The list lives in a row rather
      // than the URL — the first version put it in the query string and a large
      // selection was rejected with a 431 before the route ran at all.
      const batch = (await pool.query(
        `INSERT INTO print_batches (organization_id, template_id, lead_ids)
         VALUES ($1,$2,$3::jsonb) RETURNING id`,
        [org, tpl.id, JSON.stringify([lead.id, lead.id])])).rows[0];
      const bulk = await fetch(`${BASE}/api/print/${tpl.id}?download=1&batch=${batch.id}`,
        { headers: { cookie: a.cookie }, redirect: 'manual' });
      check('a bulk download is offered as an attachment',
        (bulk.headers.get('content-disposition') ?? '').includes('attachment'),
        bulk.headers.get('content-disposition') ?? 'absent');
      const bulkHtml = bulk.status === 200 ? await bulk.text() : '';
      check('a bulk download breaks the page between documents',
        bulkHtml.includes('page-break'));

      const bigBatch = (await pool.query(
        `INSERT INTO print_batches (organization_id, template_id, lead_ids)
         VALUES ($1,$2,$3::jsonb) RETURNING id`,
        [org, tpl.id, JSON.stringify(Array.from({ length: 501 }, () => lead.id))])).rows[0];
      const tooMany = await fetch(`${BASE}/api/print/${tpl.id}?batch=${bigBatch.id}`,
        { headers: { cookie: a.cookie }, redirect: 'manual' });
      check('an unbounded bulk request is refused', tooMany.status === 413, `got ${tooMany.status}`);

      // A batch belongs to one organisation and one template. Pointing a template at
      // somebody else's batch is the obvious way to read a selection you were never
      // shown, so it is checked in the same statement that loads it.
      const otherTpl = (await pool.query(
        `SELECT id FROM printable_templates WHERE organization_id=$1 AND id <> $2 LIMIT 1`,
        [org, tpl.id])).rows[0];
      if (otherTpl) {
        const crossed = await fetch(`${BASE}/api/print/${otherTpl.id}?batch=${batch.id}`,
          { headers: { cookie: a.cookie }, redirect: 'manual' });
        check('a batch cannot be replayed against a different template',
          crossed.status === 404, `got ${crossed.status}`);
      }

      await pool.query(`DELETE FROM print_batches WHERE id = ANY($1::uuid[])`, [[batch.id, bigBatch.id]]);
    }
  }

  // The exports this suite ran wrote audit rows that point at these memberships, and
  // the audit log is deliberately not cascade-deleted — so the probe's own trail goes
  // first, in the order the foreign keys allow.
  await pool.query(
    `DELETE FROM audit_log WHERE actor_id IN
       (SELECT id FROM user_org_memberships WHERE user_id = ANY($1::uuid[]))`, [made]);
  // Documents the probe produced point at the probe's membership, and the issue log
  // is deliberately not cascade-deleted — an offer letter outliving the account that
  // sent it is the whole point of keeping it.
  await pool.query(
    `DELETE FROM printable_issues WHERE actor_id IN
       (SELECT id FROM user_org_memberships WHERE user_id = ANY($1::uuid[]))`, [made]);
  await pool.query(`DELETE FROM sessions WHERE user_id = ANY($1::uuid[])`, [made]);
  await pool.query(`DELETE FROM user_org_memberships WHERE user_id = ANY($1::uuid[])`, [made]);
  await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [made]);
  await pool.query(`DELETE FROM roles WHERE id=$1`, [outsiderId]);

  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) { console.log('\nFailures:'); failures.forEach((f) => console.log('  - ' + f)); }
  await pool.end();
  process.exit(failures.length ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
