/**
 * Domain integration test: activity → counters → score → stage rules,
 * exercised against a real Postgres with the real seed.
 */
import { Pool } from 'pg';
import { recordActivity, changeStage, refreshCounters } from '@/lib/activity/record';
import { canContact } from '@/lib/governance/contact';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
let pass = 0, fail = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${detail}`); }
};

async function main() {
  const org = (await pool.query(`SELECT id FROM organizations LIMIT 1`)).rows[0].id;
  const journey = (await pool.query(`SELECT id FROM journeys WHERE key='lead' AND organization_id=$1`, [org])).rows[0].id;
  const st = (n: string) => pool.query(`SELECT id, is_done FROM stages WHERE organization_id=$1 AND name=$2`, [org, n]).then(r => r.rows[0]);
  const fresh = await st('Fresh Lead');
  const negative = await st('Negative');
  const converted = await st('Converted');
  const notInService = (await pool.query(
    `SELECT id FROM sub_stages WHERE organization_id=$1 AND name='Not in Service'`, [org])).rows[0];

  await pool.query(`DELETE FROM leads WHERE organization_id=$1 AND reference LIKE 'T-%'`, [org]);
  const lead = (await pool.query(
    `INSERT INTO leads (organization_id, reference, journey_id, stage_id, first_name, phone, email)
     VALUES ($1,'T-001',$2,$3,'Test','+919000000000','t@example.com') RETURNING id`,
    [org, journey, fresh.id])).rows[0];

  /* ── counters derive from the event log ── */
  for (let i = 0; i < 3; i++) {
    await recordActivity({ organizationId: org, leadId: lead.id, type: 'call',
      direction: 'outgoing', callStatus: 'unanswered', durationSeconds: 0 });
  }
  await recordActivity({ organizationId: org, leadId: lead.id, type: 'call',
    direction: 'incoming', callStatus: 'answered', durationSeconds: 95 });

  let c = (await pool.query(`SELECT * FROM lead_counters WHERE lead_id=$1`, [lead.id])).rows[0];
  check('outgoing unanswered counted', Number(c.outgoing_unanswered) === 3, `got ${c.outgoing_unanswered}`);
  check('incoming answered counted', Number(c.incoming_answered) === 1, `got ${c.incoming_answered}`);
  check('talk time summed', Number(c.total_call_seconds) === 95, `got ${c.total_call_seconds}`);
  check('contacts in last 24h tracked', Number(c.contacts_last_24h) === 4, `got ${c.contacts_last_24h}`);

  /* ── scoring ── */
  let sc = (await pool.query(`SELECT * FROM lead_scores WHERE lead_id=$1`, [lead.id])).rows[0];
  check('engagement accrued from answered inbound', Number(sc.engagement) > 0, `got ${sc.engagement}`);
  const engagementBefore = Number(sc.engagement);

  /* ── stage gates ── */
  const missingNote = await changeStage({ organizationId: org, leadId: lead.id, stageId: negative.id });
  check('note-required stage rejects a move without a note', missingNote.ok === false,
    JSON.stringify(missingNote));

  const moved = await changeStage({ organizationId: org, leadId: lead.id, stageId: negative.id,
    subStageId: notInService.id, note: 'Number disconnected on three attempts.' });
  check('move succeeds once the note is supplied', moved.ok === true, JSON.stringify(moved));

  /* ── suppression ── */
  const l = (await pool.query(`SELECT contact_suppressed_at FROM leads WHERE id=$1`, [lead.id])).rows[0];
  check('uncontactable sub-stage sets contact suppression', l.contact_suppressed_at !== null);

  c = (await pool.query(`SELECT * FROM lead_counters WHERE lead_id=$1`, [lead.id])).rows[0];
  const decision = canContact({
    contactsLast24h: Number(c.contacts_last_24h), contactsLast7d: Number(c.contacts_last_7d),
    lastContactAt: c.last_contact_at, suppressed: l.contact_suppressed_at !== null, localHour: 14,
  });
  check('governance blocks further outreach', decision.allowed === false &&
    'code' in decision && decision.code === 'suppressed');

  /* ── the inversion, closed ── */
  sc = (await pool.query(`SELECT * FROM lead_scores WHERE lead_id=$1`, [lead.id])).rows[0];
  check('score freezes in a terminal stage', sc.frozen === true);

  for (let i = 0; i < 50; i++) {
    await recordActivity({ organizationId: org, leadId: lead.id, type: 'call',
      direction: 'outgoing', callStatus: 'unanswered' });
  }
  sc = (await pool.query(`SELECT * FROM lead_scores WHERE lead_id=$1`, [lead.id])).rows[0];
  check('50 further calls do not move a frozen score',
    Number(sc.engagement) === engagementBefore, `before ${engagementBefore}, after ${sc.engagement}`);

  c = (await pool.query(`SELECT * FROM lead_counters WHERE lead_id=$1`, [lead.id])).rows[0];
  check('calls are still counted even while the score is frozen',
    Number(c.outgoing_unanswered) === 53, `got ${c.outgoing_unanswered}`);

  /* ── transition blacklist ── */
  await pool.query(`UPDATE stages SET cannot_move_to = $1 WHERE id = $2`,
    [JSON.stringify([converted.id]), negative.id]);
  const blocked = await changeStage({ organizationId: org, leadId: lead.id, stageId: converted.id, note: 'x' });
  check('transition blacklist is enforced', blocked.ok === false, JSON.stringify(blocked));
  await pool.query(`UPDATE stages SET cannot_move_to = '[]'::jsonb WHERE id = $1`, [negative.id]);

  /* ── timeline explains the score ── */
  const withDelta = (await pool.query(
    `SELECT count(*)::int AS n FROM lead_activities WHERE lead_id=$1 AND score_delta <> 0`, [lead.id])).rows[0].n;
  check('activities carry their score contribution', Number(withDelta) > 0, `got ${withDelta}`);

  /* ── counters are rebuildable ── */
  await pool.query(`UPDATE lead_counters SET outgoing_unanswered = 999 WHERE lead_id=$1`, [lead.id]);
  await refreshCounters(lead.id, org);
  c = (await pool.query(`SELECT * FROM lead_counters WHERE lead_id=$1`, [lead.id])).rows[0];
  check('counters rebuild from the log after corruption', Number(c.outgoing_unanswered) === 53,
    `got ${c.outgoing_unanswered}`);

  await pool.query(`DELETE FROM leads WHERE id=$1`, [lead.id]);
  console.log(`\n${pass} passed, ${fail} failed`);
  await pool.end();
  if (fail) process.exit(1);
}
main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
