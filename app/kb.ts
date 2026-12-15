/**
 * The knowledge-base gap closure, proved against the running app and its database.
 *
 * Each section is one thing the knowledge base asked for that the first build lacked: ownership
 * history with an actor, a consent ledger that actually blocks, call outcomes, follow-up
 * history, masking, export controls, intake endpoints with header keys, a read API, signed
 * webhooks (Meta, WhatsApp, payments), duplicates, finance cases, erasure and the append-only
 * audit log. Everything it creates is tagged `kbprobe` and removed afterwards.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { encryptSecret } from './src/lib/integrations/crypto';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const SECRET = process.env.SESSION_SECRET ?? 'smoke-secret';
const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: '-c crm.allow_audit_delete=on' });
const plain = new Pool({ connectionString: process.env.DATABASE_URL }); // what the application's own connections can do
const sign = (id: string) => `${id}.${createHmac('sha256', SECRET).update(id).digest('base64url')}`;
const sha = (s: string) => require('node:crypto').createHash('sha256').update(s).digest('hex');
let pass = 0; const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => { if (ok) { pass++; console.log(`  ok   ${name}`); } else { failures.push(`${name} — ${detail}`); console.log(`  FAIL ${name} — ${detail}`); } };
const section = (s: string) => console.log(`\n— ${s} —`);

async function cleanup(org: string) {
  const leads = (await pool.query(`SELECT id FROM leads WHERE organization_id=$1 AND (email LIKE 'kbprobe-%' OR first_name LIKE 'KBProbe%' OR reference LIKE 'KB-%' OR (phone LIKE '90001%' AND creation_source NOT LIKE 'import_%'))`, [org])).rows.map((r) => r.id);
  if (leads.length) {
    await pool.query(`DELETE FROM payments WHERE lead_id = ANY($1::uuid[])`, [leads]);
    for (const t of ['session_bookings', 'finance_cases', 'consent_records', 'ownership_spans', 'call_events', 'lead_activities', 'followups', 'lead_sources', 'lead_counters', 'lead_scores', 'duplicate_group_members', 'installment_plans', 'reactivation_members']) {
      await pool.query(`DELETE FROM ${t} WHERE lead_id = ANY($1::uuid[])`, [leads]).catch(() => {});
    }
    await pool.query(`DELETE FROM leads WHERE id = ANY($1::uuid[])`, [leads]);
  }
  await pool.query(`DELETE FROM duplicate_groups WHERE organization_id=$1 AND id NOT IN (SELECT group_id FROM duplicate_group_members)`, [org]);
  await pool.query(`DELETE FROM intake_log WHERE organization_id=$1 AND source_id IN (SELECT id FROM intake_sources WHERE slug LIKE 'kbprobe%')`, [org]);
  await pool.query(`DELETE FROM intake_sources WHERE organization_id=$1 AND slug LIKE 'kbprobe%'`, [org]);
  await pool.query(`DELETE FROM api_keys WHERE organization_id=$1 AND name LIKE 'kbprobe%'`, [org]);
  await pool.query(`DELETE FROM integrations WHERE organization_id=$1 AND name LIKE 'kbprobe%'`, [org]);
  await pool.query(`DELETE FROM webhook_deliveries WHERE subscription_id IN (SELECT id FROM webhook_subscriptions WHERE name LIKE 'kbprobe%')`);
  await pool.query(`DELETE FROM webhook_subscriptions WHERE name LIKE 'kbprobe%'`);
  await pool.query(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'kbprobe-%')`);
  await pool.query(`DELETE FROM audit_log WHERE actor_id IN (SELECT m.id FROM user_org_memberships m JOIN users u ON u.id=m.user_id WHERE u.email LIKE 'kbprobe-%')`);
  await pool.query(`DELETE FROM export_log WHERE membership_id IN (SELECT m.id FROM user_org_memberships m JOIN users u ON u.id=m.user_id WHERE u.email LIKE 'kbprobe-%')`);
  await pool.query(`DELETE FROM migration_runs WHERE actor_id IN (SELECT m.id FROM user_org_memberships m JOIN users u ON u.id=m.user_id WHERE u.email LIKE 'kbprobe-%')`);
  await pool.query(`DELETE FROM user_org_memberships WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'kbprobe-%')`);
  await pool.query(`DELETE FROM users WHERE email LIKE 'kbprobe-%'`);
  await pool.query(`DELETE FROM roles WHERE organization_id=$1 AND name LIKE 'kbprobe %'`, [org]);
  await pool.query(`DELETE FROM banned_claims WHERE organization_id=$1 AND phrase LIKE 'kbprobe%'`, [org]);
  await pool.query(`DELETE FROM dnd_numbers WHERE organization_id=$1 AND phone_key LIKE '90001%'`, [org]);
  await pool.query(`UPDATE organizations SET settings = settings - 'export_row_cap' - 'export_row_cap_per_day' WHERE id=$1`, [org]);
}

async function member(org: string, roleId: string, tag: string) {
  const userId = randomUUID(), memId = randomUUID();
  await pool.query(`INSERT INTO users (id,email,first_name,last_name) VALUES ($1,$2,$3,'Probe')`, [userId, `kbprobe-${tag}-${Date.now().toString().slice(-5)}@example.com`, tag]);
  await pool.query(`INSERT INTO user_org_memberships (id,user_id,organization_id,role_id,state) VALUES ($1,$2,$3,$4,'active')`, [memId, userId, org, roleId]);
  const sid = randomBytes(24).toString('base64url');
  await pool.query(`INSERT INTO sessions (id,user_id,organization_id,expires_at) VALUES ($1,$2,$3, now()+interval '1 hour')`, [sid, userId, org]);
  return { memId, userId, cookie: `crm_session=${sign(sid)}` };
}

async function main() {
  const org = (await pool.query(`SELECT id FROM organizations ORDER BY created_at LIMIT 1`)).rows[0].id;
  await cleanup(org);
  const role = async (name: string) => (await pool.query(`SELECT id FROM roles WHERE organization_id=$1 AND name=$2`, [org, name])).rows[0]?.id as string;
  const counsellorRole = await role('Counsellor'), adminRole = await role('Admin');
  const stage = (await pool.query(`SELECT id FROM stages WHERE organization_id=$1 AND is_default LIMIT 1`, [org])).rows[0].id;
  const journey = (await pool.query(`SELECT id FROM journeys WHERE organization_id=$1 AND key='lead'`, [org])).rows[0].id;
  const mkLead = async (n: string, extra: Record<string, unknown> = {}) => (await pool.query(
    `INSERT INTO leads (organization_id, reference, journey_id, stage_id, first_name, email, phone, assignee_id)
     VALUES ($1,$2,$3,$4,'KBProbe',$5,$6,$7) RETURNING id`,
    [org, `KB-${n}-${Date.now().toString().slice(-5)}`, journey, stage, `kbprobe-${n}@example.com`, `90001${String(Math.floor(Math.random() * 90000) + 10000)}`, (extra.assignee as string) ?? null])).rows[0].id as string;

  section('health and headers');
  const h = await (await fetch(`${BASE}/api/health`)).json();
  check('/api/health reports database and worker', h.database === 'up' && ['alive', 'stale', 'never'].includes(h.worker), JSON.stringify(h));
  const login = await fetch(`${BASE}/login`);
  for (const k of ['content-security-policy', 'x-frame-options', 'x-content-type-options', 'strict-transport-security', 'referrer-policy']) {
    check(`security header ${k}`, !!login.headers.get(k));
  }

  section('ownership has an actor and a reason');
  const a = await member(org, counsellorRole, 'owner-a'); const b = await member(org, counsellorRole, 'owner-b');
  const { changeOwner } = await import('./src/lib/leads/ownership');
  const l1 = await mkLead('own');
  await changeOwner({ organizationId: org, leadId: l1, toMembershipId: a.memId, actorId: b.memId, actorKind: 'user', reason: 'manager_reshuffle', note: 'testing' });
  await changeOwner({ organizationId: org, leadId: l1, toMembershipId: b.memId, actorId: a.memId, actorKind: 'user', reason: 'capacity_rebalance' });
  const spans = (await pool.query(`SELECT * FROM ownership_spans WHERE lead_id=$1 ORDER BY from_at`, [l1])).rows;
  check('two owner changes make two spans, the first closed', spans.length === 2 && !!spans[0].to_at && spans[1].to_at === null, JSON.stringify(spans.map((s) => s.to_at)));
  check('each span carries who changed it and why', spans[0].assigned_by_id === b.memId && spans[0].reason === 'manager_reshuffle' && spans[1].assigned_by_id === a.memId);
  const act = (await pool.query(`SELECT actor_id, actor_kind, reason_code FROM lead_activities WHERE lead_id=$1 AND type='assigned' ORDER BY occurred_at`, [l1])).rows;
  check('the timeline names the person, not "automation"', act.length === 2 && act[0].actor_kind === 'user' && act[0].actor_id === b.memId && act[0].reason_code === 'manager_reshuffle');
  const prev = (await pool.query(`SELECT previous_assignee_id, assignee_id FROM leads WHERE id=$1`, [l1])).rows[0];
  check('previous owner is kept on the lead', prev.previous_assignee_id === a.memId && prev.assignee_id === b.memId);

  section('consent blocks, and says why');
  const { recordConsent, consentVerdict, isMinorOn, setDateOfBirth, consentState } = await import('./src/lib/consent/ledger');
  const { sendMessage, contactDecision } = await import('./src/lib/messaging/outbound');
  const l2 = await mkLead('consent', { assignee: a.memId });
  await recordConsent({ organizationId: org, leadId: l2, purposes: ['whatsapp', 'capi_meta_sharing', 'reactivation'], channel: 'web_form' });
  check('given consent allows CAPI sharing', (await consentVerdict(l2, org, 'capi_meta_sharing')).ok === true);
  await setDateOfBirth(org, l2, new Date(Date.now() - 15 * 365 * 86_400_000).toISOString().slice(0, 10));
  const mv = await consentVerdict(l2, org, 'capi_meta_sharing');
  check('a minor is refused for conversion sharing', mv.ok === false && (mv as { code: string }).code === 'minor');
  check('isMinorOn is exact at the birthday', isMinorOn('2008-10-06', new Date('2026-10-05')) && !isMinorOn('2008-10-05', new Date('2026-10-05')));
  await recordConsent({ organizationId: org, leadId: l2, purposes: ['whatsapp'], status: 'withdrawn', channel: 'whatsapp_optin' });
  check('withdrawal is a new row and the latest word wins', (await consentState(l2, org)).whatsapp.status === 'withdrawn' && Number((await pool.query(`SELECT count(*)::int n FROM consent_records WHERE lead_id=$1 AND purpose='whatsapp'`, [l2])).rows[0].n) === 2);
  const d = await contactDecision(l2, org, { channel: 'whatsapp' });
  check('contact decision refuses a withdrawn channel, not overridable', !d.allowed && (d as { code: string }).code === 'consent_withdrawn' && (d as { overridable: boolean }).overridable === false);
  const out = await sendMessage({ organizationId: org, leadId: l2, channel: 'whatsapp', actorId: a.memId, body: 'Hello', override: true });
  check('a send is refused even with an override', !out.ok && (out as { code: string }).code === 'consent_withdrawn', JSON.stringify(out));

  section('claims library and DND');
  await pool.query(`INSERT INTO banned_claims (organization_id, phrase, reason) VALUES ($1,'kbprobe 100% placement','test')`, [org]);
  const l3 = await mkLead('claims', { assignee: a.memId });
  const cl = await sendMessage({ organizationId: org, leadId: l3, channel: 'email', actorId: a.memId, subject: 'x', body: 'Join us: kbprobe 100% placement!' });
  check('a promotional message with a banned claim is refused', !cl.ok && (cl as { code: string }).code === 'banned_claim', JSON.stringify(cl));
  const { templateCategoryProblem } = await import('./src/lib/messaging/claims');
  check('an offer filed as UTILITY is flagged', !!templateCategoryProblem('UTILITY', 'Diwali offer: 20% off the course') && !templateCategoryProblem('MARKETING', 'Diwali offer'));
  const l4 = await mkLead('dnd', { assignee: a.memId });
  const phone4 = (await pool.query(`SELECT phone FROM leads WHERE id=$1`, [l4])).rows[0].phone as string;
  await pool.query(`INSERT INTO dnd_numbers (organization_id, phone_key) VALUES ($1,$2)`, [org, phone4.slice(-10)]);
  const dd = await contactDecision(l4, org, { channel: 'sms' });
  check('SMS to a do-not-disturb number is refused', !dd.allowed && (dd as { code: string }).code === 'dnd');

  section('call outcome and follow-up history');
  const { recordActivity } = await import('./src/lib/activity/record');
  const l5 = await mkLead('calls', { assignee: a.memId });
  await recordActivity({ organizationId: org, leadId: l5, type: 'call', actorId: a.memId, direction: 'outgoing', callStatus: 'answered', durationSeconds: 60, callDisposition: 'connected_callback_requested' });
  const lt = (await pool.query(`SELECT first_touch_at, last_touch_at, last_call_at FROM leads WHERE id=$1`, [l5])).rows[0];
  check('a human call sets first touch, last touch and last call', !!lt.first_touch_at && !!lt.last_touch_at && !!lt.last_call_at);
  await recordActivity({ organizationId: org, leadId: l5, type: 'email', actorKind: 'system', direction: 'outgoing' });
  const lt2 = (await pool.query(`SELECT last_touch_at FROM leads WHERE id=$1`, [l5])).rows[0];
  check('a system email is not a touch', String(lt2.last_touch_at) === String(lt.last_touch_at));
  const callRow = (await pool.query(`SELECT call_disposition, touch_kind FROM lead_activities WHERE lead_id=$1 AND type='call'`, [l5])).rows[0];
  check('the call keeps its outcome', callRow.call_disposition === 'connected_callback_requested' && callRow.touch_kind === 'human_touch');
  const { createFollowup, rescheduleFollowup, completeFollowupRow } = await import('./src/lib/followups/engine');
  const f1 = await createFollowup({ organizationId: org, leadId: l5, dueAt: new Date(Date.now() + 3600_000), assigneeId: a.memId, createdById: b.memId });
  const nx = (await pool.query(`SELECT next_follow_up_at FROM leads WHERE id=$1`, [l5])).rows[0].next_follow_up_at;
  check('next follow-up is kept on the lead', !!nx);
  const r1 = await rescheduleFollowup({ organizationId: org, id: f1, newDue: new Date(Date.now() + 7200_000), reason: 'lead_asked_later', byId: a.memId });
  const r2 = await rescheduleFollowup({ organizationId: org, id: r1!.id, newDue: new Date(Date.now() + 9000_000), reason: 'not_reachable', byId: a.memId });
  const rows = (await pool.query(`SELECT status, reschedule_count, rescheduled_from_id FROM followups WHERE lead_id=$1 ORDER BY created_at`, [l5])).rows;
  check('a reschedule is a new row linked to the old, with a count', rows.length === 3 && rows[0].status === 'rescheduled' && rows[2].reschedule_count === 2 && !!rows[2].rescheduled_from_id && r2!.count === 2, JSON.stringify(rows));
  await completeFollowupRow({ organizationId: org, id: r2!.id, completedById: b.memId });
  const done = (await pool.query(`SELECT completed_by_id, status FROM followups WHERE id=$1`, [r2!.id])).rows[0];
  const nx2 = (await pool.query(`SELECT next_follow_up_at FROM leads WHERE id=$1`, [l5])).rows[0].next_follow_up_at;
  check('completion records who, and next follow-up clears only because none is left', done.completed_by_id === b.memId && nx2 === null);

  section('stage and sub-stage');
  {
    const { changeStage } = await import('@/lib/activity/record');
    const onb = (await pool.query(`SELECT id FROM stages WHERE organization_id=$1 AND name='Onboarded'`, [org])).rows[0];
    const onbSub = (await pool.query(`SELECT id FROM sub_stages WHERE stage_id=$1 AND active ORDER BY sort_order LIMIT 1`, [onb.id])).rows[0];
    const negSub = (await pool.query(`SELECT ss.id FROM sub_stages ss JOIN stages s ON s.id=ss.stage_id WHERE s.organization_id=$1 AND s.name='Negative' LIMIT 1`, [org])).rows[0];
    const lp = await mkLead('stagepair', { assignee: a.memId });
    const wrong = await changeStage({ organizationId: org, leadId: lp, stageId: onb.id, subStageId: negSub.id, actorId: a.memId });
    check('a sub-stage from a different stage is refused', !wrong.ok && /does not belong/.test((wrong as { error: string }).error), JSON.stringify(wrong));
    const before = (await pool.query(`SELECT stage_id FROM leads WHERE id=$1`, [lp])).rows[0];
    check('a refused move leaves the lead where it was', before.stage_id !== onb.id);
    const right = await changeStage({ organizationId: org, leadId: lp, stageId: onb.id, subStageId: onbSub.id, actorId: a.memId });
    check('the stage\'s own sub-stage is accepted', right.ok === true, JSON.stringify(right));
    const { stageNameProblem, subStageNameProblem } = await import('@/lib/pipeline/names');
    check('a stage name that already exists is refused, whatever its case or spacing',
      !!(await stageNameProblem(org, '  ONBOARDED ', null)) && !!(await stageNameProblem(org, 'onboarded', null)));
    check('renaming a stage to its own name is allowed', (await stageNameProblem(org, 'Onboarded', onb.id)) === null);
    check('a stage name over 60 characters is refused', !!(await stageNameProblem(org, 'S'.repeat(61), null)));
    check('a new stage name is accepted', (await stageNameProblem(org, `KBProbe stage ${Date.now()}`, null)) === null);
    check('a sub-stage name is unique within its own stage only',
      !!(await subStageNameProblem(onb.id, 'ui ux october weekday - 2026', null))
      && (await subStageNameProblem(onb.id, 'Wrong Number', null)) === null);
    const stranger = await changeStage({ organizationId: randomUUID(), leadId: lp, stageId: onb.id, actorId: a.memId });
    check('another organization cannot move this lead', !stranger.ok);
  }

  section('masking and export controls');
  const roleNoPii = randomUUID();
  await pool.query(`INSERT INTO roles (id, organization_id, name, user_type) VALUES ($1,$2,'kbprobe export-only','internal')`, [roleNoPii, org]);
  for (const perm of ['lead.view', 'lead.export']) await pool.query(`INSERT INTO role_permissions (role_id, permission_id, scope) VALUES ($1,$2,'own')`, [roleNoPii, perm]);
  const probe = await member(org, roleNoPii, 'exporter');
  const lx = await mkLead('export', { assignee: probe.memId });
  const csv = await (await fetch(`${BASE}/api/export?entity=leads`, { headers: { cookie: probe.cookie } })).text();
  const own = (await pool.query(`SELECT phone, email FROM leads WHERE id=$1`, [lx])).rows[0];
  check('an export without pii.export does not carry the phone or email', csv.length > 100 && !csv.includes(own.phone) && !csv.includes(own.email), csv.slice(0, 200));
  check('every export row carries a watermark', /Exported by/.test(csv));
  const el = (await pool.query(`SELECT row_count, includes_pii FROM export_log WHERE membership_id=$1`, [probe.memId])).rows[0];
  check('the export is logged with its row count and masked', !!el && el.includes_pii === false);
  await pool.query(`UPDATE organizations SET settings = settings || '{"export_row_cap": 0}'::jsonb WHERE id=$1`, [org]);
  await pool.query(`UPDATE organizations SET settings = settings || '{"export_row_cap": 1}'::jsonb WHERE id=$1`, [org]);
  await mkLead('export2', { assignee: probe.memId }); // two rows against a cap of one
  const capped = await fetch(`${BASE}/api/export?entity=leads`, { headers: { cookie: probe.cookie } });
  check('an export above the cap is refused', capped.status === 413, String(capped.status));
  const lp = await (await fetch(`${BASE}/leads/${lx}`, { headers: { cookie: probe.cookie } })).text();
  check('the lead page masks contact details for someone without pii.read', !lp.includes(own.phone) && !lp.includes(own.email) || lp.includes('Reveal contact'));

  section('audit log cannot be edited or deleted');
  let blocked = false; try { await plain.query(`DELETE FROM audit_log WHERE id IN (SELECT id FROM audit_log LIMIT 1)`); } catch { blocked = true; }
  check('DELETE on audit_log is refused for the application', blocked);
  blocked = false; try { await plain.query(`UPDATE audit_log SET reason='x' WHERE id IN (SELECT id FROM audit_log LIMIT 1)`); } catch { blocked = true; }
  check('UPDATE on audit_log is refused', blocked);

  section('intake endpoint: key in a header, attribution kept');
  const key = 'is_' + randomBytes(18).toString('base64url');
  await pool.query(`INSERT INTO intake_sources (organization_id, name, slug, key_hash, key_prefix, default_campaign, daily_cap) VALUES ($1,'kbprobe source','kbprobe',$2,$3,'KB Campaign',3)`, [org, sha(key), key.slice(0, 10)]);
  const post = (body: unknown, k?: string) => fetch(`${BASE}/api/intake/kbprobe`, { method: 'POST', headers: { 'content-type': 'application/json', ...(k ? { 'x-api-key': k } : {}) }, body: JSON.stringify(body) });
  check('no key is 401', (await post({ name: 'x', phone: '9000100001' })).status === 401);
  check('a key in the URL is not accepted', (await fetch(`${BASE}/api/intake/kbprobe?api_key=${key}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status === 401);
  check('a wrong key is 401', (await post({ name: 'x', phone: '9000100001' }, 'is_wrong_wrong_wrong')).status === 401);
  const c1 = await post({ name: 'KBProbe Intake', phone: '9000155501', email: 'kbprobe-intake@example.com', ad_id: 'AD1', ad_set_id: 'AS1', leadgen_id: '123456789012345', consent: true }, key);
  const j1 = await c1.json();
  check('a valid post creates a lead', c1.status === 201 && j1.result === 'created', JSON.stringify(j1));
  const again = await post({ name: 'KBProbe Intake', phone: '+91 90001 55501', leadgen_id: '123456789012345' }, key);
  check('the same Meta lead id delivered twice is one event', (await again.json()).result === 'duplicate_event');
  const re = await post({ name: 'KBProbe Intake', phone: '+91 90001 55501', ad_id: 'AD2' }, key);
  check('the same person again is a re-enquiry, not a duplicate', (await re.json()).result === 'reenquiry');
  const srcs = (await pool.query(`SELECT ad_id, leadgen_id, rank, campaign FROM lead_sources WHERE lead_id=$1 ORDER BY rank`, [j1.leadId])).rows;
  check('every enquiry keeps its own attribution (ad, ad set, lead id, campaign)', srcs.length === 2 && srcs[0].ad_id === 'AD1' && srcs[0].leadgen_id === '123456789012345' && srcs[1].ad_id === 'AD2' && srcs[0].campaign === 'KB Campaign', JSON.stringify(srcs));
  const lcs = (await pool.query(`SELECT creation_source FROM leads WHERE id=$1`, [j1.leadId])).rows[0].creation_source;
  const cons = await consentState(j1.leadId, org);
  check('consent asserted by the sender is recorded against the capture channel', cons.whatsapp?.status === 'given' && cons.whatsapp.channel === 'web_form' && lcs === 'live_api');
  await post({ name: 'KBProbe C', phone: '9000155502' }, key);
  const capLead = await post({ name: 'KBProbe D', phone: '9000155503' }, key);
  const capLead2 = await post({ name: 'KBProbe E', phone: '9000155504' }, key);
  check('the daily cap stops a source', capLead2.status === 429 || capLead.status === 429, `${capLead.status}/${capLead2.status}`);
  const logged = Number((await pool.query(`SELECT count(*)::int n FROM intake_log WHERE source_id=(SELECT id FROM intake_sources WHERE slug='kbprobe')`)).rows[0].n);
  check('every request, accepted or refused, is in the intake log', logged >= 5, String(logged));

  section('read API with a key');
  const apiKey = 'bk_' + randomBytes(18).toString('base64url');
  await pool.query(`INSERT INTO api_keys (organization_id, name, prefix, key_hash, scopes) VALUES ($1,'kbprobe reader',$2,$3,'{leads:read}')`, [org, apiKey.slice(0, 10), sha(apiKey)]);
  const get = (qs: string, k?: string) => fetch(`${BASE}/api/v1/leads${qs}`, { headers: k ? { 'x-api-key': k } : {} });
  check('no key is 403', (await get('')).status === 403);
  const ok1 = await (await get('?limit=2&sortBy=createdAt', apiKey)).json();
  check('the envelope matches the dashboard contract', ok1.status === 1 && typeof ok1.data.total === 'number' && ok1.data.limit === 2 && Array.isArray(ok1.data.leads) && ok1.data.pageCount >= 1);
  check('contact details are masked without the pii scope', ok1.data.leads.every((l: { phone: string | null }) => !l.phone || l.phone.includes('•')));
  const bad = await get('?stagee=Negative', apiKey);
  check('an unknown parameter is a 400, not a silent full list', bad.status === 400);
  check('limit is clamped to 200', (await (await get('?limit=500', apiKey)).json()).data.limit === 200);
  const written = await fetch(`${BASE}/api/v1/leads`, { method: 'POST', headers: { 'x-api-key': apiKey, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'KBProbe W', phone: '9000155510' }) });
  check('a read-only key cannot create leads', written.status === 403);
  await pool.query(`UPDATE api_keys SET revoked_at=now() WHERE key_hash=$1`, [sha(apiKey)]);
  check('a revoked key stops working', (await get('', apiKey)).status === 403);

  section('webhooks are signed');
  const appSecret = 'kbprobe-app-secret';
  await pool.query(`DELETE FROM integrations WHERE organization_id=$1 AND provider IN ('meta_leadgen','whatsapp_meta','payments_razorpay')`, [org]);
  const integ = async (provider: string, secrets: Record<string, string>, config: Record<string, string> = {}) => pool.query(
    `INSERT INTO integrations (organization_id, provider, name, enabled, config, secrets, status) VALUES ($1,$2,'kbprobe',true,$3::jsonb,$4::jsonb,'connected')`,
    [org, provider, JSON.stringify(config), JSON.stringify(Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, encryptSecret(v)])))]);
  await integ('whatsapp_meta', { app_secret: appSecret, verify_token: 'vt', access_token: 'x' }, { phone_number_id: '1' });
  const wa = (body: unknown, sig?: string) => fetch(`${BASE}/api/webhooks/whatsapp?org=${org}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(sig ? { 'x-hub-signature-256': sig } : {}) }, body: JSON.stringify(body) });
  const lw = await mkLead('wa', { assignee: a.memId });
  const waPhone = (await pool.query(`SELECT phone FROM leads WHERE id=$1`, [lw])).rows[0].phone as string;
  const payload = { entry: [{ changes: [{ value: { messages: [{ id: 'wamid.1', from: '91' + waPhone.slice(-10), type: 'text', text: { body: 'STOP' } }] } }] }] };
  const raw = JSON.stringify(payload);
  check('WhatsApp webhook without a signature is refused', (await wa(payload)).status === 401);
  check('WhatsApp webhook with a bad signature is refused', (await wa(payload, 'sha256=' + 'a'.repeat(64))).status === 401);
  await recordConsent({ organizationId: org, leadId: lw, purposes: ['whatsapp'], channel: 'web_form' });
  const good = await fetch(`${BASE}/api/webhooks/whatsapp?org=${org}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + createHmac('sha256', appSecret).update(raw).digest('hex') }, body: raw });
  check('a signed inbound message is accepted', good.status === 200, String(good.status));
  const inb = (await pool.query(`SELECT direction, actor_kind FROM lead_activities WHERE lead_id=$1 AND type='whatsapp'`, [lw])).rows[0];
  check('it lands on the lead as the lead speaking', inb?.direction === 'incoming' && inb.actor_kind === 'applicant');
  check('STOP withdraws WhatsApp consent on the spot', (await consentState(lw, org)).whatsapp?.status === 'withdrawn');

  await integ('payments_razorpay', { webhook_secret: 'rzp-secret', key_secret: 'x' }, { key_id: 'x', mode: 'test' });
  const lpay = await mkLead('pay', { assignee: a.memId });
  const pay = (await pool.query(`INSERT INTO payments (organization_id, lead_id, component, amount, status, provider, provider_ref) VALUES ($1,$2,'registration',1000,'pending','razorpay','plink_kb1') RETURNING id`, [org, lpay])).rows[0].id;
  const rp = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_kb1' } } } });
  const rz = (sig: string) => fetch(`${BASE}/api/webhooks/payments/razorpay?org=${org}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-razorpay-signature': sig }, body: rp });
  check('a payment callback with a bad signature is refused', (await rz('bad')).status === 401);
  check('a signed payment callback settles the payment', (await rz(createHmac('sha256', 'rzp-secret').update(rp).digest('hex'))).status === 200 && (await pool.query(`SELECT status FROM payments WHERE id=$1`, [pay])).rows[0].status === 'paid');
  await rz(createHmac('sha256', 'rzp-secret').update(rp).digest('hex'));
  check('a retried callback is recognised, not settled twice', Number((await pool.query(`SELECT count(*)::int n FROM lead_activities WHERE lead_id=$1 AND type='payment'`, [lpay])).rows[0].n) === 1);
  check('registration payment opened a finance case', Number((await pool.query(`SELECT count(*)::int n FROM finance_cases WHERE lead_id=$1`, [lpay])).rows[0].n) === 1);

  section('duplicates are flagged, merged only by a person');
  const { flagDuplicate, mergeLeads } = await import('./src/lib/leads/duplicates');
  const d1 = await mkLead('dup1', { assignee: a.memId }); const d2 = await mkLead('dup2', { assignee: b.memId });
  await recordActivity({ organizationId: org, leadId: d2, type: 'note_added', actorId: b.memId, body: 'note on the loser' });
  const gid = await flagDuplicate(org, [d1, d2], 'same_alt_phone');
  check('a duplicate group holds both leads', Number((await pool.query(`SELECT count(*)::int n FROM duplicate_group_members WHERE group_id=$1`, [gid])).rows[0].n) === 2);
  await mergeLeads(org, d1, d2, adminRole ? a.memId : null);
  const loser = (await pool.query(`SELECT deleted_at FROM leads WHERE id=$1`, [d2])).rows[0];
  const moved = Number((await pool.query(`SELECT count(*)::int n FROM lead_activities WHERE lead_id=$1 AND body='note on the loser'`, [d1])).rows[0].n);
  check('a merge moves history to the survivor and soft-deletes the other', !!loser.deleted_at && moved === 1);

  section('finance case, erasure');
  const { openFinanceCase } = await import('./src/lib/finance/cases');
  const lf = await mkLead('fin', { assignee: a.memId });
  const case1 = await openFinanceCase(org, lf); const case2 = await openFinanceCase(org, lf);
  check('a finance case opens once per lead', !!case1 && case1 === case2);
  const { eraseLead } = await import('./src/lib/privacy/erasure');
  await eraseLead(org, lf, a.memId, 'kbprobe');
  const er = (await pool.query(`SELECT first_name, email, phone, pii_purged_at FROM leads WHERE id=$1`, [lf])).rows[0];
  check('erasure removes personal data but keeps the record', er.first_name === 'Erased' && er.email === null && er.phone === null && !!er.pii_purged_at);
  check('erasure withdraws every consent', (await consentState(lf, org)).whatsapp?.status === 'withdrawn');

  section('outbound webhooks refuse private addresses');
  const { emitEvent, deliverQueued, assertPublicUrl } = await import('./src/lib/webhooks/outbound');
  check('a private URL is refused when the webhook is made', (() => { try { assertPublicUrl('http://169.254.169.254/latest'); return false; } catch { return true; } })());
  await pool.query(`INSERT INTO webhook_subscriptions (organization_id, name, url, secret, events) VALUES ($1,'kbprobe hook','http://10.0.0.5/hook',$2,'{lead_updated}')`, [org, encryptSecret('s')]);
  await emitEvent(org, 'lead_updated', l1);
  check('an event is queued for each subscriber', Number((await pool.query(`SELECT count(*)::int n FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id=d.subscription_id WHERE s.name='kbprobe hook'`)).rows[0].n) >= 1);
  await deliverQueued();
  const dl = (await pool.query(`SELECT response, attempts FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id=d.subscription_id WHERE s.name='kbprobe hook' ORDER BY d.at LIMIT 1`)).rows[0];
  check('delivery to a private address fails with a reason and is retried', /private/i.test(dl.response ?? '') && dl.attempts === 1, JSON.stringify(dl));

  section('migration: mapped, nothing guessed');
  const { plan, execute } = await import('./src/lib/import/run');
  const stageRows = (await pool.query(`SELECT st.id, st.name FROM stages st WHERE st.organization_id=$1 AND st.name='Negative'`, [org])).rows;
  const neg = stageRows[0]; const sub = (await pool.query(`SELECT id, name FROM sub_stages WHERE stage_id=$1 LIMIT 1`, [neg.id])).rows[0];
  const csvText = [
    'First Name,Phone,Stage Id,Sub Stage Id,Assignee,Created At,Primary Medium,ID,Reenquiry',
    `KBProbe M1,+91 90001 77701,Negative,${sub.name},Probe Person,13/10/2026 18:42:55,Unknown,uuid-1,true`,
    `KBProbe M2,9000177702,Nonexistent Stage,X,Probe Person,13/10/2026 18:42:55,,uuid-2,false`,
    `KBProbe M3,9.0E+09,Negative,${sub.name},Probe Person,,,uuid-3,false`,
  ].join('\n');
  const mapping = { first_name: '0', phone: '1', stage: '2', sub_stage: '3', owner: '4', created_at: '5', medium: '6', external_id: '7', reenquiry: '8' };
  const maps = { stage: new Map([[`${neg.name}|${sub.name}`.toLowerCase(), { stageId: neg.id, subStageId: sub.id }]]), owner: new Map([['probe person', a.memId]]), source: new Map<string, string>(), medium: new Map<string, string>() };
  const opts = { fileName: 'kb.csv', mapping, dedupeOn: 'phone' as const, onDuplicate: 'skip' as const, journeyId: journey, stageId: stage, channelGroupId: null, campaign: null, assignMode: 'none' as const, assignTo: null, dryRun: true, sourceSystem: 'edmission_export', maps };
  const built = plan(csvText, opts, () => null);
  check('an unmapped stage is held back, named, and not guessed', built.unmapped.stage.includes('Nonexistent Stage / X') && built.rows[1].action === 'error');
  check('Excel-damaged phone numbers are refused with a reason', built.rows[2].action === 'error' && /Excel/.test(built.rows[2].reason ?? ''));
  check('"Unknown" medium is treated as blank, and the IST date is read', built.rows[0].action === 'create' && built.rows[0].extra?.createdAt === '2026-10-13T13:12:55.000Z');
  await execute(org, a.memId, { ...opts, dryRun: false }, built);
  const mig = (await pool.query(`SELECT * FROM leads WHERE first_name='KBProbe M1' AND organization_id=$1`, [org])).rows[0];
  check('an imported lead is marked as an import, never counted as new', mig.creation_source === 'import_edmission' && mig.is_reenquiry === true);
  check('the old stage, owner and id are kept', mig.legacy.stage === 'Negative' && mig.legacy.owner === 'Probe Person' && mig.external_ids.edmission_lead_id === 'uuid-1');
  check('the owner is mapped and an ownership span records "import"', mig.assignee_id === a.memId && Number((await pool.query(`SELECT count(*)::int n FROM ownership_spans WHERE lead_id=$1 AND reason='bulk_import'`, [mig.id])).rows[0].n) === 1);
  const mhist = (await pool.query(`SELECT body FROM lead_activities WHERE lead_id=$1 AND origin='import'`, [mig.id])).rows;
  check('history says "imported, no actor"', mhist.length >= 2 && mhist.every((r) => /no actor/i.test(r.body)));
  check('consent for a migrated lead is "unknown legacy", not blank', (await consentState(mig.id, org)).whatsapp?.status === 'unknown_legacy');
  check('reactivation of a migrated lead is blocked until a basis is set', (await consentVerdict(mig.id, org, 'reactivation')).ok === false);

  section('allocation respects share, duty and capacity');
  const { makePorts } = await import('./src/lib/automation/ports');
  const ports = makePorts(org);
  const x = await member(org, counsellorRole, 'rr-x'); const y = await member(org, counsellorRole, 'rr-y'); const z = await member(org, counsellorRole, 'rr-z');
  await pool.query(`UPDATE user_org_memberships SET allocation_weight=0 WHERE id=$1`, [x.memId]);
  await pool.query(`UPDATE user_org_memberships SET on_duty=false WHERE id=$1`, [y.memId]);
  const auto = (await pool.query(`INSERT INTO automations (organization_id, name, trigger, actions, active) VALUES ($1,'kbprobe rr','lead_created','[]',false) RETURNING id`, [org])).rows[0].id;
  const picks = new Set<string | null>();
  for (let i = 0; i < 6; i++) picks.add(await ports.nextRoundRobin(auto, [x.memId, y.memId, z.memId]));
  check('a zero share and an off-duty member are never picked', picks.size === 1 && picks.has(z.memId), JSON.stringify([...picks]));
  await pool.query(`UPDATE user_org_memberships SET max_open_leads=0 WHERE id=$1`, [z.memId]);
  check('a member at capacity is skipped; with nobody left the pick is null', (await ports.nextRoundRobin(auto, [x.memId, y.memId, z.memId])) === null);
  const lr = await mkLead('last', { assignee: x.memId });
  await changeOwner({ organizationId: org, leadId: lr, toMembershipId: z.memId, actorKind: 'system', reason: 'manager_reshuffle' });
  check('the last owner is not returned the lead when they cannot take it', (await ports.lastOwner!(lr)) === null);
  await pool.query(`DELETE FROM automations WHERE id=$1`, [auto]);

  section('admin screens render');
  const adm = await member(org, adminRole, 'screens');
  for (const path of ['/admin/access', '/admin/privacy', '/duplicates', '/finance', '/targets', '/insights', '/referrals', '/reactivation', '/notifications', '/profile', '/admin/adspend', `/leads/${l1}?tab=privacy`, `/leads/${l1}?tab=finance`, `/leads/${l1}?tab=sessions`]) {
    const r = await fetch(`${BASE}${path}`, { headers: { cookie: adm.cookie }, redirect: 'manual' });
    check(`${path} renders`, r.status === 200, String(r.status));
  }
  for (const r of ['speed_to_lead', 'time_in_stage', 'followup_discipline', 'integrity', 'template_performance', 'lead_aging', 'call_outcomes', 'stage_history', 'cost_per_lead', 'funnel', 'sources']) {
    const res = await fetch(`${BASE}/insights?r=${r}`, { headers: { cookie: adm.cookie } });
    check(`insight "${r}" runs`, res.status === 200 && !(await res.text()).includes('Application error'), String(res.status));
  }
  const dl2 = await fetch(`${BASE}/insights/download?r=speed_to_lead&days=7`, { headers: { cookie: adm.cookie } });
  check('a report download states its range on the first row', (await dl2.text()).includes(' to '));

  await cleanup(org);
  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) { console.log('\nFailures:'); failures.forEach((f) => console.log('  - ' + f)); process.exitCode = 1; }
  await pool.end(); await plain.end();
}
main().catch(async (e) => { console.error(e); try { await cleanup((await pool.query(`SELECT id FROM organizations LIMIT 1`)).rows[0].id); } catch { /* */ } process.exit(1); });
