/**
 * Load edMission's message templates and automation workflows into this CRM.
 *
 *   npx tsx scripts/import-edmission-config.ts <folder>            dry run: prints what it would write
 *   npx tsx scripts/import-edmission-config.ts <folder> --commit   writes it
 *
 * The folder holds the files captured from the live admin: edm-bundle.json (workflows, stages, email
 * templates, users), edm-whatsapp-templates.json and edm-wa-ids.json. Nothing in them is a lead.
 * Safe to run again: templates are keyed by name and automations are matched by name.
 * Needs DATABASE_URL.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pool } from '../src/db/client';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const dir = process.argv[2];
const commit = process.argv.includes('--commit');
if (!dir || dir.startsWith('--')) throw new Error('Usage: npx tsx scripts/import-edmission-config.ts <folder> [--commit]');
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 60) || 'x';

/** Automations of our own that edMission has no counterpart for. They stay, switched off, so nothing messages a lead that edMission would not. */
const OURS_ONLY = [
  'Route new leads (round robin)', 'SLA breach → escalate to team leader', 'Callback requested → schedule follow-up',
  'Greet high-intent leads on WhatsApp', 'Chased five times, never answered → flag for review',
  'Push converted leads to Meta (conversion feedback)', 'CRM to LMS', 'Open finance case on registration',
];

async function main() {
  const bundle = read('edm-bundle.json');
  const waRaw: Any[] = read('edm-whatsapp-templates.json');
  const waIds: Any[] = read('edm-wa-ids.json');
  const org = (await pool.query(`SELECT id FROM organizations ORDER BY created_at LIMIT 1`)).rows[0].id as string;
  const q = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows;

  // ---- our side: names to ids -------------------------------------------------------------
  const stageByName = new Map<string, string>((await q(`SELECT id, name FROM stages WHERE organization_id=$1 AND active`, [org])).map((r) => [r.name, r.id]));
  const subByKey = new Map<string, string>((await q(`SELECT ss.id, st.name || '/' || ss.name AS k FROM sub_stages ss JOIN stages st ON st.id=ss.stage_id WHERE ss.organization_id=$1 AND ss.active AND st.active`, [org])).map((r) => [r.k, r.id]));
  const sourceByName = new Map<string, string>((await q(`SELECT id, name FROM sources WHERE organization_id=$1`, [org])).map((r) => [r.name, r.id]));
  const memberByEmail = new Map<string, string>((await q(`SELECT m.id, u.email FROM user_org_memberships m JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1`, [org])).map((r) => [String(r.email).toLowerCase(), r.id]));

  // ---- live side: ids to names ------------------------------------------------------------
  const liveStage = new Map<string, string>(); const liveSub = new Map<string, string>();
  for (const s of bundle.stages) { liveStage.set(s.id, s.name); for (const ss of s.sub_stage ?? []) liveSub.set(ss.id, `${s.name}/${ss.name}`); }
  const liveEmail = new Map<string, string>(bundle.emails.map((e: Any) => [e.id, e.n]));
  const liveWa = new Map<string, string>(waIds.map((w) => [w.id, w.n]));
  const liveUser = new Map<string, string>();
  for (const u of bundle.users) { liveUser.set(u.id, String(u.email).toLowerCase()); liveUser.set(u.user_id, String(u.email).toLowerCase()); }

  // ---- templates --------------------------------------------------------------------------
  const tpl: Any[] = [];
  for (const e of bundle.emails as Any[]) {
    const tags = new Map<string, string>();
    for (const g of e.fb ?? []) for (const m of g.merge_tags ?? []) tags.set(String(m.merge_tag).replace(/[{}]/g, '').trim(), m.fallback_value);
    tpl.push({
      channel: 'email', key: slug(e.n), name: e.n, subject: e.subject ?? null, body: e.html, active: e.active !== false,
      variables: [...tags].map(([name, fallback]) => ({ name, ...(fallback ? { fallback } : {}) })),
      buttons: [], description: null, external_id: null, waba_id: null, category: null, purpose: 'transactional', archived: false,
    });
  }
  const fieldKey = (f: string) => (f === 'lead.first_name' ? 'first_name' : f.endsWith('user.first_name') ? 'counsellor_first_name' : undefined);
  for (const w of waRaw) {
    const body = (w.comp as Any[]).find((c) => c.type === 'BODY');
    const head = (w.comp as Any[]).find((c) => c.type === 'HEADER');
    const foot = (w.comp as Any[]).find((c) => c.type === 'FOOTER');
    const btns = ((w.comp as Any[]).find((c) => c.type === 'BUTTONS')?.buttons ?? []) as Any[];
    const note = [head ? `Header: ${head.format === 'TEXT' ? head.text : head.format}` : '', foot ? `Footer: ${foot.text}` : ''].filter(Boolean).join(' · ');
    tpl.push({
      channel: 'whatsapp', key: slug(w.n), name: w.n, subject: null, body: body?.text ?? '', active: !w.arch,
      variables: [...w.vars, ...w.hv].map(([id, field, fb]: [number, string, string]) => ({ name: String(id), ...(fieldKey(field) ? { fieldKey: fieldKey(field) } : {}), ...(fb && fb !== '-' ? { fallback: fb } : {}) })),
      buttons: btns.map((b) => ({ text: b.text, type: String(b.type).toLowerCase() === 'url' ? 'url' : String(b.type).toLowerCase() === 'phone_number' ? 'phone' : 'quick_reply', ...(b.url ? { url: b.url } : {}) })),
      description: note || null, external_id: w.t, waba_id: w.waba, category: w.c, purpose: w.c === 'MARKETING' ? 'marketing' : 'transactional', archived: !!w.arch,
    });
  }

  // ---- workflows --------------------------------------------------------------------------
  const wanted = new Map<string, string>(); // live template id -> key
  for (const e of bundle.emails as Any[]) wanted.set(e.id, `email:${slug(e.n)}`);
  for (const w of waIds) wanted.set(w.id, `whatsapp:${slug(w.n)}`);

  let n = 0; const notes: string[] = [];
  const stageId = (liveId: string) => stageByName.get(liveStage.get(liveId) ?? '') ?? null;
  const subId = (liveId: string) => subByKey.get(liveSub.get(liveId) ?? '') ?? null;

  const leaf = (c: Any): Any | null => {
    const f = String(c.field ?? '');
    const raw = String(c.value ?? '');
    const idm = raw.match(/\|\|([0-9a-f-]{36})\)/);
    const liveId = idm ? idm[1] : raw;
    const eq = c.operator === 'equals', ne = c.operator === 'not_equals';
    if (!eq && !ne) return null;
    if (/newSubStage|sub_stage_id/.test(f)) { const id = subId(liveId); return id ? { key: 'sub_stage', op: eq ? 'is' : 'is_not', value: id } : null; }
    if (/newStage|journey\.stage_id/.test(f)) { const id = stageId(liveId); return id ? { key: 'stage', op: eq ? 'is' : 'is_not', value: id } : null; }
    if (/meta\.sources/.test(f)) { const nm = (raw.match(/\{\(([^|]+)\|\|/) ?? [])[1]; const id = nm ? sourceByName.get(nm) : null; return id ? { key: 'source', op: eq ? 'is' : 'is_not', value: id } : null; }
    if (/payment_status/.test(f)) return { key: 'data.payment_status', op: eq ? 'equals' : 'not_equals', value: raw.replace(/[{}]/g, '') };
    return null;
  };
  const condSet = (p: Any): Any | null => {
    const all = (p.conditions ?? []) as Any[];
    const leaves = all.map(leaf).filter(Boolean) as Any[];
    // A condition we could not translate must stop the import: dropping it would turn "only these leads" into "every lead".
    if (leaves.length !== all.length) throw new Error(`A condition could not be translated: ${JSON.stringify(all.map((c) => [c.field, c.operator, c.value]))}`);
    if (!leaves.length) return null;
    return p.matchType === 'any' ? { any: leaves.map((l) => ({ all: [l] })) } : { any: [{ all: leaves }] };
  };

  const convertWorkflow = (w: Any) => {
    const byId = new Map<string, Any>((w.actions as Any[]).map((a) => [a.id, a]));
    const needs: string[] = [];
    let seq = 0;
    const nextId = () => `a${++seq}`;
    const walk = (ids: string[] | undefined): Any[] => {
      const out: Any[] = [];
      for (const id of ids ?? []) {
        const a = byId.get(id); if (!a) continue;
        const cfg = a.config ?? {};
        if (a.type === 'get_lead_details') { out.push(...walk(Array.isArray(a.nextActions) ? a.nextActions : [])); continue; }
        if (a.type === 'update_lead_stage') {
          const st = stageId(cfg.stageId); const sub = cfg.subStageId ? subId(cfg.subStageId) : null;
          if (st) out.push({ id: nextId(), type: 'move_stage', config: { stageId: st, ...(sub ? { subStageId: sub } : {}) } }); else notes.push(`${w.name}: stage not found`);
        } else if (a.type === 'send_email' || a.type === 'send_whatsapp') {
          const live = String(cfg.template ?? ''); const ref = wanted.get(live);
          const ours = ref ? ref : `${a.type === 'send_email' ? 'email' : 'whatsapp'}:${slug(liveEmail.get(live) ?? liveWa.get(live) ?? live)}`;
          out.push({ id: nextId(), type: a.type, config: { templateKey: ours, ...(cfg.fromEmail ? { fromEmail: cfg.fromEmail } : {}) } });
        } else if (a.type === 'push_lead') {
          needs.push('integration'); out.push({ id: nextId(), type: String(cfg.integrationId).startsWith('053ec108') ? 'enrol_lms' : 'push_integration', config: String(cfg.integrationId).startsWith('053ec108') ? {} : { integrationId: 'outward_api' } });
        } else if (a.type === 'meta_capi_2') {
          needs.push('integration'); out.push({ id: nextId(), type: 'meta_capi', config: { eventName: 'Lead' } });
        } else if (a.type === 'wait_until') {
          const t = cfg.timeout ?? {}; out.push({ id: nextId(), type: 'wait', config: { delayMinutes: (t.unit === 'hours' ? 60 : 1) * Number(t.duration ?? 1) } });
          out.push(...walk(Array.isArray(a.nextActions) ? a.nextActions : a.nextActions?.timeout ? [a.nextActions.timeout] : []));
        } else if (a.type === 'update_lead_assignee') {
          const pool_ = (cfg.assigneeId as string[]).map((x) => memberByEmail.get(liveUser.get(x) ?? '')).filter(Boolean);
          out.push({ id: nextId(), type: 'assign_round_robin', config: { pool: pool_ } });
        } else if (a.type === 'conditional_path') {
          const paths: Any[] = []; const next = (a.nextActions ?? {}) as Record<string, string>;
          for (const p of cfg.paths as Any[]) {
            // Time-of-day conditions have no equivalent in our condition language; the one workflow that uses them is switched off.
            if ((p.conditions ?? []).some((c: Any) => /system\.local_time/.test(String(c.field)))) { notes.push(`${w.name}: working-hours condition left out (workflow is off in edMission too)`); continue; }
            const target = next[p.id ?? p.key]; const nested = target ? walk([target]) : [];
            paths.push({ label: p.label || p.key || 'Path', conditions: condSet(p), actions: nested });
          }
          const otherwise = next[cfg.defaultPath ?? 'default'] ? walk([next[cfg.defaultPath ?? 'default']]) : [];
          // A branch with one path and nothing else to do reads better as the plain action under a condition, but live shows a path, so keep it.
          out.push({ id: nextId(), type: 'branch', config: { paths, otherwise } });
          continue; // the paths already followed their own successors
        }
        if (a.type !== 'wait_until' && Array.isArray(a.nextActions)) out.push(...walk(a.nextActions));
      }
      return out;
    };
    const t = w.trigger; const tc = t.config ?? {};
    let trigger = 'lead_created'; let triggerConfig: Any = {};
    if (t.type === 'lead_stage_changed') { trigger = 'stage_changed'; if (tc.toStage && tc.toStage !== 'any') { const id = stageId(tc.toStage); if (id) triggerConfig.toStage = id; } }
    else if (t.type === 'lead_updated') trigger = tc.updateType === 'journey' ? 'stage_changed' : 'lead_updated';
    else if (t.type === 'lead_created') trigger = 'lead_created';
    else if (t.type === 'lead_reenquiry') trigger = 'reenquiry';
    else if (t.type === 'payment_failed') { trigger = 'payment_failed'; triggerConfig = { payment_type: tc.payment_type }; }
    else if (t.type === 'payment_successful') { trigger = 'payment_succeeded'; triggerConfig = { payment_type: tc.payment_type, ...(tc.min_amount ? { min_amount: tc.min_amount } : {}) }; }
    const actions = walk(t.nextActions);
    return { trigger, triggerConfig, actions, needs };
  };

  const out: Any[] = [];
  for (const w of bundle.workflows as Any[]) {
    const c = convertWorkflow(w);
    out.push({
      name: w.name, description: [w.description, c.needs.length ? 'Needs its integration connected before it can run.' : ''].filter(Boolean).join(' ') || null,
      trigger: c.trigger, triggerConfig: c.triggerConfig, actions: c.actions, active: w.active && !c.needs.length, liveActive: w.active, createdAt: w.created_at,
    });
  }

  console.log(commit ? 'COMMIT' : 'DRY RUN', JSON.stringify({
    templates: { email: tpl.filter((t) => t.channel === 'email').length, whatsapp: tpl.filter((t) => t.channel === 'whatsapp').length, archived: tpl.filter((t) => t.archived).length },
    automations: out.map((o) => `${o.active ? 'ON ' : o.liveActive ? 'ON* ' : 'off'} ${o.trigger} ${o.name} (${o.actions.length} actions)`), notes,
  }, null, 1));
  if (!commit) { await pool.end(); return; }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const idByKey = new Map<string, string>();
    for (const t of tpl) {
      const r = (await client.query(
        `INSERT INTO templates (organization_id, channel, key, name, description, subject, body, variables, buttons, approval_status, external_id, waba_id, category, purpose, active, archived_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,'approved',$10,$11,$12,$13,$14, CASE WHEN $15 THEN now() END)
         ON CONFLICT (organization_id, channel, key) DO UPDATE SET name=EXCLUDED.name, description=EXCLUDED.description, subject=EXCLUDED.subject, body=EXCLUDED.body,
           variables=EXCLUDED.variables, buttons=EXCLUDED.buttons, external_id=EXCLUDED.external_id, waba_id=EXCLUDED.waba_id, category=EXCLUDED.category, purpose=EXCLUDED.purpose,
           active=EXCLUDED.active, archived_at=EXCLUDED.archived_at
         RETURNING id`,
        [org, t.channel, t.key, t.name, t.description, t.subject, t.body, JSON.stringify(t.variables), JSON.stringify(t.buttons), t.external_id, t.waba_id, t.category, t.purpose, t.active, t.archived])).rows[0];
      idByKey.set(`${t.channel}:${t.key}`, r.id);
    }
    const resolveTpl = (acts: Any[]): void => {
      for (const a of acts) {
        if (a.config?.templateKey) { a.config.templateId = idByKey.get(a.config.templateKey) ?? null; delete a.config.templateKey; }
        if (a.type === 'branch') { for (const p of a.config.paths) resolveTpl(p.actions); resolveTpl(a.config.otherwise); }
      }
    };
    for (const o of out) {
      resolveTpl(o.actions);
      const ex = (await client.query(`SELECT id FROM automations WHERE organization_id=$1 AND name=$2`, [org, o.name])).rows[0];
      if (ex) await client.query(`UPDATE automations SET description=$2, trigger=$3, trigger_config=$4::jsonb, actions=$5::jsonb, active=$6, is_routing=false WHERE id=$1`, [ex.id, o.description, o.trigger, JSON.stringify(o.triggerConfig), JSON.stringify(o.actions), o.active]);
      else await client.query(`INSERT INTO automations (organization_id, name, description, trigger, trigger_config, actions, priority, is_routing, active, created_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,false,$8,$9)`, [org, o.name, o.description, o.trigger, JSON.stringify(o.triggerConfig), JSON.stringify(o.actions), 100 + (n++), o.active, o.createdAt]);
    }
    const off = await client.query(`UPDATE automations SET active=false WHERE organization_id=$1 AND name = ANY($2::text[]) AND active`, [org, OURS_ONLY]);
    await client.query('COMMIT');
    console.log(`wrote ${tpl.length} templates and ${out.length} automations; switched off ${off.rowCount} of our own`);
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  await pool.end();
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
