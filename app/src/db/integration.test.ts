/**
 * Integration check: the compiled SQL must run against the real schema, and must
 * agree with in-memory evaluation on the same records. If these two ever diverge,
 * an automation would fire on a lead a filter would not show — the exact class of
 * bug that made the old product's two condition builders untrustworthy.
 *
 * The whole check runs inside one transaction that is rolled back at the end, so it
 * can be re-run any number of times against a live database without disturbing it.
 */
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { buildCatalogue, compileToSql, evaluateConditionSet, type ConditionSet } from '../lib/conditions/index';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const catalogue = buildCatalogue();

async function main() {
  const client = await pool.connect();
  await client.query('BEGIN');
  const org = (await client.query(`SELECT id FROM organizations LIMIT 1`)).rows[0].id;
  const journey = (await client.query(`SELECT id FROM journeys WHERE key='lead' AND organization_id=$1`, [org])).rows[0].id;
  const stages = (await client.query(`SELECT id, name FROM stages WHERE organization_id=$1 ORDER BY sort_order`, [org])).rows;
  const fresh = stages.find((s: any) => s.name === 'Fresh Lead').id;
  const negative = stages.find((s: any) => s.name === 'Negative').id;
  const src = (await client.query(`SELECT id FROM sources WHERE organization_id=$1 AND name='Website'`, [org])).rows[0].id;

  // Three leads chosen to exercise the rules the old engine could not express.
  // The tag keeps the fixtures separable from live rows, so nothing has to be deleted.
  const tag = 'IT' + randomBytes(3).toString('hex').toUpperCase();
  const fixtures = [
    { ref: `${tag}-1`, first: 'Asha',  stage: fresh,    engagement: 120, fit: 40, out_un: 11, in_ans: 0, c24: 9, nf: '2026-09-10T10:00:00Z' },
    { ref: `${tag}-2`, first: 'Bilal', stage: fresh,    engagement: 30,  fit: 20, out_un: 2,  in_ans: 3, c24: 1, nf: '2026-12-01T10:00:00Z' },
    { ref: `${tag}-3`, first: 'Chitra',stage: negative, engagement: 5,   fit: 10, out_un: 40, in_ans: 0, c24: 0, nf: null },
  ];

  const records: any[] = [];
  for (const f of fixtures) {
    const lead = (await client.query(
      `INSERT INTO leads (organization_id, reference, journey_id, stage_id, first_name, email, phone,
         primary_source_id, email_verified, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,now() - interval '11 days') RETURNING id`,
      [org, f.ref, journey, f.stage, f.first, `${f.first.toLowerCase()}@example.com`, '+9190000000' + f.ref.slice(-1), src],
    )).rows[0];
    await client.query(
      `INSERT INTO lead_counters (lead_id, organization_id, outgoing_unanswered, incoming_answered,
         contacts_last_24h, next_follow_up_at) VALUES ($1,$2,$3,$4,$5,$6)`,
      [lead.id, org, f.out_un, f.in_ans, f.c24, f.nf],
    );
    await client.query(
      `INSERT INTO lead_scores (lead_id, organization_id, fit, engagement) VALUES ($1,$2,$3,$4)`,
      [lead.id, org, f.fit, f.engagement],
    );
    records.push({
      reference: f.ref, first_name: f.first, stage: f.stage, email_verified: true,
      email: `${f.first.toLowerCase()}@example.com`,
      created_at: new Date(Date.now() - 11 * 86400000).toISOString(),
      score: { fit: f.fit, engagement: f.engagement },
      counters: { outgoing_unanswered: f.out_un, incoming_answered: f.in_ans,
                  contacts_last_24h: f.c24, next_follow_up_at: f.nf },
    });
  }

  const cases: { name: string; set: ConditionSet }[] = [
    { name: 'overdue follow-up',            set: { any: [{ all: [{ key: 'counters.next_follow_up_at', op: 'is_overdue' }] as never }] } },
    { name: 'over-contacted (>5 in 24h)',   set: { any: [{ all: [{ key: 'counters.contacts_last_24h', op: 'gt', value: 5 }] as never }] } },
    { name: 'chased but never reached',     set: { any: [{ all: [
        { key: 'counters.outgoing_unanswered', op: 'gte', value: 8 },
        { key: 'counters.incoming_answered', op: 'eq', value: 0 }] as never }] } },
    { name: 'engagement >= 60',             set: { any: [{ all: [{ key: 'score.engagement', op: 'gte', value: 60 }] as never }] } },
    { name: 'name contains "a"',            set: { any: [{ all: [{ key: 'first_name', op: 'contains', value: 'a' }] as never }] } },
    { name: 'stage is Negative',            set: { any: [{ all: [{ key: 'stage', op: 'is', value: negative }] as never }] } },
    { name: 'stage not Negative OR hot',    set: { any: [
        { all: [{ key: 'stage', op: 'is_not', value: negative }] as never },
        { all: [{ key: 'score.engagement', op: 'gt', value: 100 }] as never }] } },
    { name: 'created in last 30 days',      set: { any: [{ all: [{ key: 'created_at', op: 'in_last_days', value: 30 }] as never }] } },
    { name: 'email is not empty',           set: { any: [{ all: [{ key: 'email', op: 'is_not_empty' }] as never }] } },
  ];

  let pass = 0, fail = 0;
  for (const c of cases) {
    const { sql, params } = compileToSql(c.set, catalogue);
    const q = `SELECT l.reference FROM leads l
               LEFT JOIN lead_counters c ON c.lead_id = l.id
               LEFT JOIN lead_scores  s ON s.lead_id = l.id
               WHERE l.organization_id = $${params.length + 1}
                 AND l.reference LIKE $${params.length + 2} AND ${sql}
               ORDER BY l.reference`;
    const sqlRows = (await client.query(q, [...params, org, `${tag}-%`]))
      .rows.map((r: any) => r.reference).sort();
    const memRows = records.filter((r) => evaluateConditionSet(c.set, r, catalogue)).map((r) => r.reference).sort();
    const agree = JSON.stringify(sqlRows) === JSON.stringify(memRows);
    if (agree) { pass++; console.log(`  ok   ${c.name.padEnd(32)} → [${sqlRows.join(', ') || '—'}]`); }
    else { fail++; console.log(`  FAIL ${c.name.padEnd(32)} sql=[${sqlRows}] memory=[${memRows}]`); }
  }

  console.log(`\n${pass} agreed, ${fail} diverged`);
  await client.query('ROLLBACK');   // leave the database exactly as we found it
  client.release();
  await pool.end();
  if (fail) process.exit(1);
}
main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
