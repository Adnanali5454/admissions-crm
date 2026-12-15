/**
 * Telephony, end to end.
 *
 * The inbound webhook is the only endpoint in the product that a stranger can
 * POST to and have a lead come out the other end, so the checks here are mostly
 * about what it refuses. The routing rules themselves are unit-tested; this
 * proves the endpoint that wraps them authenticates, deduplicates, and writes
 * down the calls it cannot place.
 */
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
let pass = 0; const failures: string[] = [];
const check = (n: string, ok: boolean, d = '') => {
  if (ok) { pass++; console.log(`  ok   ${n}`); }
  else { failures.push(`${n} — ${d}`); console.log(`  FAIL ${n} — ${d}`); }
};

const SECRET = `probe-${randomUUID()}`;
const PROVIDER = 'telephony_exotel';

async function post(body: Record<string, string>, opts: { org?: string; secret?: string | null } = {}) {
  const url = new URL(`${BASE}/api/telephony/${PROVIDER}`);
  if (opts.org !== undefined) url.searchParams.set('org', opts.org);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.secret) headers['x-webhook-secret'] = opts.secret;
  const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) as Record<string, unknown> };
}

(async () => {
  const org = (await pool.query(`SELECT id FROM organizations ORDER BY created_at LIMIT 1`)).rows[0].id;

  // A throwaway integration so the probe never touches a real credential.
  const { encryptSecret } = await import('@/lib/integrations/crypto');
  await pool.query(`DELETE FROM integrations WHERE organization_id=$1 AND provider=$2`, [org, PROVIDER]);
  await pool.query(
    `INSERT INTO integrations (organization_id, provider, name, enabled, config, secrets, status)
     VALUES ($1,$2,'probe',true,'{}'::jsonb,$3::jsonb,'ok')`,
    [org, PROVIDER, JSON.stringify({ webhook_secret: encryptSecret(SECRET) })]);

  const stage = (await pool.query(
    `SELECT id FROM stages WHERE organization_id=$1 AND is_default=true LIMIT 1`, [org])).rows[0];
  const did = `+9180${Date.now().toString().slice(-8)}`;
  const didRow = (await pool.query(
    `INSERT INTO did_numbers (organization_id, provider, number, label, inbound_stage_id, creates_leads, last_synced_at)
     VALUES ($1,$2,$3,'Probe line',$4,true, now()) RETURNING id`,
    [org, PROVIDER, did, stage?.id ?? null])).rows[0];

  const caller = `+9198${Date.now().toString().slice(-8)}`;
  const made: string[] = [];

  /* ── refusals ───────────────────────────────────────────────────── */
  {
    const r = await post({ From: caller, To: did }, { org, secret: null });
    check('a call event with no secret is refused', r.status === 401, `got ${r.status}`);
  }
  {
    const r = await post({ From: caller, To: did }, { org, secret: 'not-the-secret' });
    check('a wrong secret is refused', r.status === 401, `got ${r.status}`);
  }
  {
    const r = await post({ From: caller, To: did }, { secret: SECRET });
    check('a call event naming no organisation is refused', r.status === 400, `got ${r.status}`);
  }
  {
    const url = `${BASE}/api/telephony/not_a_provider?org=${org}`;
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    check('an unknown provider is a 404', r.status === 404, `got ${r.status}`);
  }
  {
    const r = await post({ From: caller, To: did }, { org: randomUUID(), secret: SECRET });
    check('an organisation with no such provider connected is a 404', r.status === 404, `got ${r.status}`);
  }
  {
    const before = Number((await pool.query(`SELECT count(*)::int n FROM call_events WHERE organization_id=$1`, [org])).rows[0].n);
    await post({ From: caller, To: did }, { org, secret: 'wrong' });
    const after = Number((await pool.query(`SELECT count(*)::int n FROM call_events WHERE organization_id=$1`, [org])).rows[0].n);
    check('a refused call writes nothing at all', before === after, `${before} → ${after}`);
  }

  /* ── an unknown caller becomes a lead ───────────────────────────── */
  const callId = `probe-${Date.now()}`;
  {
    const r = await post({
      CallSid: callId, From: caller, To: did, Direction: 'incoming',
      Status: 'completed', DialCallDuration: '84',
    }, { org, secret: SECRET });
    check('a call from an unknown number creates a lead', r.status === 200 && r.body.outcome === 'created_lead',
      JSON.stringify(r.body).slice(0, 160));
    if (r.body.leadId) made.push(r.body.leadId as string);
  }

  const lead = (await pool.query(
    `SELECT id, stage_id FROM leads WHERE organization_id=$1 AND phone=$2 AND deleted_at IS NULL`,
    [org, caller])).rows[0];
  check('the lead carries the number that called', !!lead);
  check('and lands in the stage the number is configured for',
    !stage || lead?.stage_id === stage.id);

  const act = (await pool.query(
    `SELECT type::text AS t, direction::text AS d, duration_seconds AS s
       FROM lead_activities WHERE lead_id=$1 AND type='call'`, [lead.id])).rows[0];
  check('the call is on the lead timeline as an incoming call', act?.t === 'call' && act?.d === 'incoming');
  check('with the duration the provider reported', Number(act?.s) === 84, `${act?.s}`);

  /* ── idempotency ────────────────────────────────────────────────── */
  {
    const r = await post({
      CallSid: callId, From: caller, To: did, Direction: 'incoming', Status: 'completed',
    }, { org, secret: SECRET });
    check('a retried webhook is recognised rather than duplicated', r.body.duplicate === true);
    const n = Number((await pool.query(
      `SELECT count(*)::int n FROM call_events WHERE organization_id=$1 AND provider_call_id=$2`,
      [org, callId])).rows[0].n);
    check('and only one call event exists for it', n === 1, `${n} events`);
    const leads = Number((await pool.query(
      `SELECT count(*)::int n FROM leads WHERE organization_id=$1 AND phone=$2 AND deleted_at IS NULL`,
      [org, caller])).rows[0].n);
    check('and no second lead was created', leads === 1, `${leads} leads`);
  }

  /* ── a known caller is matched, not duplicated ──────────────────── */
  {
    const r = await post({
      CallSid: `probe-${Date.now()}-b`, From: caller, To: did, Direction: 'incoming', Status: 'no-answer',
    }, { org, secret: SECRET });
    check('a call from a number we know is matched to that lead',
      r.body.outcome === 'matched_lead' && r.body.leadId === lead.id);
  }

  /* ── the calls that cannot be placed ────────────────────────────── */
  {
    const r = await post({
      CallSid: `probe-${Date.now()}-c`, From: caller, To: '+919999999999', Direction: 'incoming',
    }, { org, secret: SECRET });
    check('a call to a number we do not know is recorded, not dropped',
      r.status === 200 && r.body.outcome === 'unattributed');
    check('and the reason names the fix', String(r.body.reason ?? '').includes('Sync the DID list'),
      String(r.body.reason));
  }
  {
    const r = await post({
      CallSid: `probe-${Date.now()}-d`, To: did, Direction: 'incoming',
    }, { org, secret: SECRET });
    check('a withheld caller id is recorded against the number it reached',
      r.body.outcome === 'unattributed' && String(r.body.reason ?? '').includes('withheld'));
  }
  {
    await pool.query(`UPDATE did_numbers SET creates_leads=false WHERE id=$1`, [didRow.id]);
    const stranger = `+9197${Date.now().toString().slice(-8)}`;
    const r = await post({
      CallSid: `probe-${Date.now()}-e`, From: stranger, To: did, Direction: 'incoming',
    }, { org, secret: SECRET });
    check('a number set not to create leads records the call and says so',
      r.body.outcome === 'unattributed' && String(r.body.reason ?? '').includes('not to create leads'));
    const n = Number((await pool.query(
      `SELECT count(*)::int n FROM leads WHERE organization_id=$1 AND phone=$2`, [org, stranger])).rows[0].n);
    check('and really did not create one', n === 0, `${n} leads`);

    // A known caller on that same number is still matched — the rule is about strangers.
    const r2 = await post({
      CallSid: `probe-${Date.now()}-f`, From: caller, To: did, Direction: 'incoming',
    }, { org, secret: SECRET });
    check('but somebody already in the pipeline still reaches their own record',
      r2.body.outcome === 'matched_lead');
    await pool.query(`UPDATE did_numbers SET creates_leads=true WHERE id=$1`, [didRow.id]);
  }

  /* ── provider vocabularies ──────────────────────────────────────── */
  {
    // A form-encoded body with a different provider's key names must still land.
    const url = `${BASE}/api/telephony/${PROVIDER}?org=${org}`;
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-webhook-secret': SECRET },
      body: new URLSearchParams({
        call_id: `probe-${Date.now()}-g`, caller_id_number: caller,
        did, call_type: 'inbound', call_status: 'answered', call_duration: '12',
      }).toString(),
    });
    const b = await r.json() as Record<string, unknown>;
    check('a form-encoded event using another provider\'s key names is understood',
      r.status === 200 && b.outcome === 'matched_lead', JSON.stringify(b).slice(0, 120));
  }

  /* ── cleanup ────────────────────────────────────────────────────── */
  await pool.query(`DELETE FROM call_events WHERE organization_id=$1 AND provider=$2`, [org, PROVIDER]);
  await pool.query(`DELETE FROM did_numbers WHERE id=$1`, [didRow.id]);
  await pool.query(`DELETE FROM integrations WHERE organization_id=$1 AND provider=$2`, [org, PROVIDER]);
  const ids = [...new Set([lead.id, ...made])];
  for (const t of ['lead_activities', 'lead_sources', 'lead_preferences', 'lead_counters', 'lead_scores']) {
    await pool.query(`DELETE FROM ${t} WHERE lead_id = ANY($1::uuid[])`, [ids]);
  }
  await pool.query(`DELETE FROM leads WHERE id = ANY($1::uuid[])`, [ids]);

  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) { console.log('\nFailures:'); failures.forEach((f) => console.log('  - ' + f)); }
  await pool.end();
  process.exit(failures.length ? 1 : 0);
})();
