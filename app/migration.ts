/**
 * Data migration, end to end.
 *
 * The parts that are pure — parsing, mapping, the dedupe rules — are unit-tested.
 * What is proved here is the part that writes: that a dry run really writes
 * nothing, that a commit creates exactly what the dry run predicted, that the
 * error file is a CSV somebody can correct and re-upload, and that an undo removes
 * what the run created and nothing a person has since worked.
 */
import { randomUUID, createHmac, randomBytes } from 'node:crypto';
import { Pool } from 'pg';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const SECRET = process.env.SESSION_SECRET ?? 'smoke-secret';
// Test cleanup removes the audit rows the suite itself produced; the application never sets this.
const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: '-c crm.allow_audit_delete=on' });
const sign = (id: string) => `${id}.${createHmac('sha256', SECRET).update(id).digest('base64url')}`;

let pass = 0; const failures: string[] = [];
const check = (n: string, ok: boolean, d = '') => {
  if (ok) { pass++; console.log(`  ok   ${n}`); }
  else { failures.push(`${n} — ${d}`); console.log(`  FAIL ${n} — ${d}`); }
};

(async () => {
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

  const journey = (await pool.query(
    `SELECT id FROM journeys WHERE organization_id=$1 AND key='raw'`, [org])).rows[0];

  const { plan, execute } = await import('@/lib/import/run');
  const stamp = Date.now().toString().slice(-7);
  const opts = {
    fileName: `probe-${stamp}.csv`,
    mapping: { first_name: '0', last_name: '1', email: '2', phone: '3' },
    dedupeOn: 'phone' as const, onDuplicate: 'skip' as const,
    journeyId: journey?.id ?? null, stageId: null, channelGroupId: null, campaign: null,
    assignMode: 'none' as const, assignTo: null, dryRun: true,
  };

  /* Four good rows, one with a comma inside a quoted name, plus three that must be
     rejected for three different reasons. */
  const csv = [
    'first_name,last_name,email,phone',
    `Asha,Rao,asha${stamp}@example.com,+9190${stamp}01`,
    `"Sharma, Bilal",Khan,,+9190${stamp}02`,
    `Chandni,Patel,chandni${stamp}@example.com,+9190${stamp}03`,
    `Dev,Iyer,dev${stamp}@example.com,+9190${stamp}04`,
    `,Nameless,x${stamp}@example.com,+9190${stamp}05`,     // no first name
    `Ella,Fitz,not-an-email,`,                              // bad email, no phone
    `Asha,Rao,asha${stamp}@example.com,+9190${stamp}01`,    // duplicate of line 2
  ].join('\n');

  const before = Number((await pool.query(
    `SELECT count(*)::int n FROM leads WHERE organization_id=$1 AND deleted_at IS NULL`, [org])).rows[0].n);

  /* ── the dry run ────────────────────────────────────────────────── */
  const dry = plan(csv, opts, () => null);
  check('the dry run plans four creates', dry.counts.create === 4, JSON.stringify(dry.counts));
  check('and rejects the three bad rows', dry.counts.error === 3, JSON.stringify(dry.counts));
  check('a quoted comma in a name does not shift the phone column',
    dry.rows[1].values.phone === `+9190${stamp}02`, dry.rows[1].values.phone);

  const dryId = await execute(org, null, opts, dry);
  const after = Number((await pool.query(
    `SELECT count(*)::int n FROM leads WHERE organization_id=$1 AND deleted_at IS NULL`, [org])).rows[0].n);
  check('a dry run writes no leads at all', before === after, `${before} → ${after}`);

  const dryRun = (await pool.query(`SELECT * FROM migration_runs WHERE id=$1`, [dryId])).rows[0];
  check('but it is recorded, with what it would have done', Number(dryRun.created_count) === 4);
  check('and the rejected rows are kept', Number(dryRun.error_count) === 3);

  /* ── the error file, which has to be re-uploadable ──────────────── */
  {
    const r = await fetch(`${BASE}/api/import/${dryId}/errors`, { headers: { cookie } });
    check('the rejected rows download as CSV', r.status === 200, `got ${r.status}`);
    check('as an attachment named for the file',
      (r.headers.get('content-disposition') ?? '').includes(`error_probe-${stamp}`),
      r.headers.get('content-disposition') ?? '');
    const text = await r.text();
    const { parseCsv } = await import('@/lib/import/csv');
    const back = parseCsv(text);
    check('and it parses back as a real CSV', back.rows.length === 3, `${back.rows.length} rows`);
    check('carrying the original columns', back.header.slice(0, 4).join(',') === 'first_name,last_name,email,phone',
      back.header.join(','));
    check('with a reason against each row',
      back.rows.every((row) => (row[row.length - 1] ?? '').length > 5));
    check('naming the row that was already in the file',
      text.includes('already on line'));
  }
  {
    const anon = await fetch(`${BASE}/api/import/${dryId}/errors`, { redirect: 'manual' });
    check('the error file is not public', anon.status !== 200, `got ${anon.status}`);
  }

  /* ── the commit ─────────────────────────────────────────────────── */
  const wet = plan(csv, { ...opts, dryRun: false }, () => null);
  const runId = await execute(org, null, { ...opts, dryRun: false }, wet);
  const run = (await pool.query(`SELECT * FROM migration_runs WHERE id=$1`, [runId])).rows[0];
  check('the commit creates exactly what the dry run predicted',
    Number(run.created_count) === Number(dryRun.created_count),
    `${dryRun.created_count} → ${run.created_count}`);

  const made = (run.created_ids ?? []) as string[];
  check('and records the ids it created', made.length === 4, `${made.length}`);

  const landed = (await pool.query(
    `SELECT first_name, phone FROM leads WHERE id = ANY($1::uuid[]) ORDER BY first_name`, [made])).rows;
  check('the quoted name landed whole', landed.some((l) => l.first_name === 'Sharma, Bilal'),
    landed.map((l) => l.first_name).join(' / '));

  /* ── running the same file again ────────────────────────────────── */
  {
    const byPhone = new Map<string, string>();
    for (const r of (await pool.query(
      `SELECT id, right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) AS ph
         FROM leads WHERE organization_id=$1 AND deleted_at IS NULL`, [org])).rows) {
      if (r.ph) byPhone.set(r.ph as string, r.id as string);
    }
    const { phoneKey } = await import('@/lib/phone');
    const again = plan(csv, { ...opts, dryRun: false },
      (phone) => byPhone.get(phoneKey(phone)) ?? null);
    check('re-running the same file creates nothing', again.counts.create === 0,
      JSON.stringify(again.counts));
    check('and reports every row as already present', again.counts.skip === 4, JSON.stringify(again.counts));
  }

  /* ── the undo ───────────────────────────────────────────────────── */
  {
    // One of the four is "worked" first: a note is logged against it, which is
    // exactly the case an undo must not silently delete.
    const worked = made[0];
    await pool.query(
      `INSERT INTO lead_activities (organization_id, lead_id, type, body)
       VALUES ($1,$2,'note_added','Spoke to them.')`, [org, worked]);

    const { rollback } = await import('@/lib/import/run');
    const undone = await rollback(org, runId);
    check('the undo reports what it did', undone.ok, undone.reason ?? '');

    const alive = (await pool.query(
      `SELECT id FROM leads WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`, [made])).rows;
    check('the undo removes the leads the run created', alive.length === 1, `${alive.length} left`);
    check('and keeps the one somebody had already worked', alive[0]?.id === worked);

    const state = (await pool.query(`SELECT status, rolled_back_at FROM migration_runs WHERE id=$1`, [runId])).rows[0];
    check('the run is marked rolled back', state.status === 'rolled_back' && !!state.rolled_back_at);

  }

  /* ── cleanup ────────────────────────────────────────────────────── */
  for (const t of ['lead_activities', 'lead_sources', 'lead_preferences', 'lead_counters', 'lead_scores']) {
    await pool.query(`DELETE FROM ${t} WHERE lead_id = ANY($1::uuid[])`, [made]);
  }
  await pool.query(`DELETE FROM leads WHERE id = ANY($1::uuid[])`, [made]);
  await pool.query(`DELETE FROM migration_runs WHERE id = ANY($1::uuid[])`, [[dryId, runId]]);
  await pool.query(`DELETE FROM sessions WHERE id=$1`, [sid]);
  await pool.query(
    `DELETE FROM audit_log WHERE organization_id=$1 AND reason LIKE '%import%' AND occurred_at > now() - interval '5 minutes'`,
    [org]);

  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) { console.log('\nFailures:'); failures.forEach((f) => console.log('  - ' + f)); }
  await pool.end();
  process.exit(failures.length ? 1 : 0);
})();
