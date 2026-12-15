'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { randomUUID } from 'node:crypto';
import { ACTION_SPECS, TRIGGER_SPECS, MINUTES_TO_MS } from '@/lib/automation/catalogue';
import type { ActionType, TriggerKey } from '@/lib/automation/engine';
import { loadCatalogue, validateConditionSet, type ConditionSet } from '@/lib/conditions';

/**
 * Operating the automation engine.
 *
 * Authoring an automation's action graph is still API-driven, but the two controls an
 * operator needs at three in the morning — switch it off, and change which rule wins —
 * belong on the screen. Previously the page could only be read, so a misfiring
 * automation could not be stopped without a deployment.
 */

function bad(msg: string): never {
  redirect('/admin/automations?error=' + encodeURIComponent(msg));
}

export async function toggleAutomation(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown automation.');

  const row = (await pool.query(
    `UPDATE automations SET active = NOT active WHERE id=$1 AND organization_id=$2
     RETURNING name, active`, [id, p.organizationId])).rows[0];
  if (!row) bad('That automation is not in this organization.');

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Automation','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, id, p.membershipId,
      JSON.stringify([{ field: 'active', from: !row.active, to: row.active }]),
      `${row.active ? 'enabled' : 'disabled'} "${row.name}"`]);

  revalidatePath('/admin/automations');
}

export async function setAutomationPriority(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  const n = Number(formData.get('priority'));
  if (!isUuid(id)) bad('Unknown automation.');
  if (!Number.isInteger(n) || n < 0 || n > 10000) bad('Priority must be a whole number between 0 and 10000.');

  const before = (await pool.query(
    `SELECT priority, name FROM automations WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId])).rows[0];
  if (!before) bad('That automation is not in this organization.');

  await pool.query(`UPDATE automations SET priority=$3 WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId, n]);
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Automation','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, id, p.membershipId,
      JSON.stringify([{ field: 'priority', from: before.priority, to: n }]),
      `priority of "${before.name}" changed`]);

  revalidatePath('/admin/automations');
}

/* ────────────────────────── authoring ─────────────────────────── */

/**
 * Building an automation from the screen.
 *
 * Everything the engine will be asked to do is checked here, before it is stored,
 * for one reason: the engine runs against a lead at three in the morning with nobody
 * watching. An action whose target was deleted, or which names another organization's
 * stage, fails silently in a run nobody reads. So a rule cannot be saved naming a
 * member, stage, field, template or integration that this organization does not have.
 *
 * The condition set goes through the same validator the saved views and the reports
 * use, against the same catalogue — a rule and a filter describe an audience in
 * exactly one language, which is the whole point of the engine.
 */

const editBad = (id: string, msg: string): never =>
  redirect(`/admin/automations?edit=${id}&error=${encodeURIComponent(msg)}`);

/** Ids this organization actually has, for every kind of thing an action can name. */
async function ownedIds(organizationId: string) {
  const set = async (sql: string) =>
    new Set(((await pool.query(sql, [organizationId])).rows).map((r) => String(r.id)));
  return {
    member: await set(`SELECT id FROM user_org_memberships WHERE organization_id=$1 AND state='active'`),
    stage: await set(`SELECT id FROM stages WHERE organization_id=$1`),
    sub_stage: await set(`SELECT id FROM sub_stages WHERE organization_id=$1`),
    field: await set(`SELECT id FROM fields WHERE organization_id=$1 AND active = true`),
    template: await set(`SELECT id FROM templates WHERE organization_id=$1 AND active = true`),
    integration: await set(`SELECT id FROM integrations WHERE organization_id=$1`),
  };
}

function parseConditions(raw: FormDataEntryValue | null): ConditionSet {
  const text = String(raw ?? '').trim();
  if (!text) return { any: [] };
  try {
    const parsed = JSON.parse(text) as ConditionSet;
    if (!parsed || !Array.isArray(parsed.any)) return { any: [] };
    // An empty group compiles to TRUE and would silently widen the rule to every lead.
    return { any: parsed.any.filter((g) => Array.isArray(g.all) && g.all.length > 0) };
  } catch {
    return { any: [] };
  }
}

export async function saveAutomation(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '').trim();
  const key = id || 'new';
  const name = String(formData.get('name') ?? '').trim().slice(0, 120);
  const trigger = String(formData.get('trigger') ?? '') as TriggerKey;
  if (!name) editBad(key, 'A rule needs a name — someone will have to recognise it in a run history.');
  // The trigger has to be one the engine actually dispatches. A rule waiting on an
  // event that is never raised looks configured and does nothing, forever.
  if (!TRIGGER_SPECS.some((t) => t.key === trigger)) {
    editBad(key, 'Choose what sets this rule off.');
  }

  const priority = Number(formData.get('priority') ?? 100);
  if (!Number.isInteger(priority) || priority < 0 || priority > 10000) {
    editBad(key, 'Priority must be a whole number between 0 and 10000.');
  }

  /* ── the action list ──────────────────────────────────────────── */
  const order = formData.getAll('actionId').map(String);
  const owned = await ownedIds(p.organizationId);
  // A branch has no form fields of its own: its paths come with the rule. Saving the rule keeps them as they were.
  const savedBranches = new Map<string, Record<string, unknown>>();
  if (id) {
    const prev = (await pool.query(`SELECT actions FROM automations WHERE id=$1 AND organization_id=$2`, [id, p.organizationId])).rows[0];
    for (const a of ((prev?.actions ?? []) as { id: string; type: string; config: Record<string, unknown> }[])) {
      if (a.type === 'branch') savedBranches.set(a.id, a.config);
    }
  }
  const actions: { id: string; type: ActionType; config: Record<string, unknown> }[] = [];

  for (const aid of order) {
    if (formData.get(`a.${aid}.remove`) === 'on') continue;
    const type = String(formData.get(`a.${aid}.type`) ?? '') as ActionType;
    const spec = ACTION_SPECS[type];
    if (!spec) editBad(key, 'One of the steps is not an action this engine can run.');

    if (type === 'branch') {
      actions.push({ id: aid, type, config: savedBranches.get(aid) ?? { paths: [], otherwise: [] } });
      continue;
    }
    const config: Record<string, unknown> = {};
    for (const f of spec.fields) {
      const field = `a.${aid}.${f.key}`;

      if (f.kind === 'member_pool') {
        const picked = formData.getAll(field).map(String).filter(Boolean);
        for (const m of picked) {
          if (!owned.member.has(m)) editBad(key, `"${spec.label}" names someone who is not an active member here.`);
        }
        if (f.required && picked.length === 0) {
          editBad(key, `"${spec.label}" needs at least one person in the pool — an empty pool assigns nobody.`);
        }
        config.pool = picked;
        continue;
      }

      const raw = String(formData.get(field) ?? '').trim();
      if (!raw) {
        if (f.required) editBad(key, `"${spec.label}" needs ${f.label.toLowerCase()}.`);
        continue;
      }

      // A reference must be something this organization has. The engine would skip a
      // dangling id with a note in a run nobody reads; refusing it here is the point.
      if (f.kind === 'member' || f.kind === 'stage' || f.kind === 'sub_stage'
        || f.kind === 'field' || f.kind === 'template' || f.kind === 'integration') {
        if (!owned[f.kind].has(raw)) {
          editBad(key, `"${spec.label}" names a ${f.label.toLowerCase()} that does not exist in this organization.`);
        }
      }
      if (f.kind === 'url' && !/^https?:\/\//i.test(raw)) {
        editBad(key, `"${spec.label}" needs a full http(s) address.`);
      }
      if (f.kind === 'hours' || f.kind === 'minutes' || f.kind === 'number') {
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0) editBad(key, `"${spec.label}" needs a number of ${f.kind === 'hours' ? 'hours' : f.kind === 'minutes' ? 'minutes' : 'units'}.`);
      }

      // The engine counts a wait in milliseconds; nobody thinks in milliseconds.
      if (f.kind === 'minutes') config.delayMs = Math.round(Number(raw) * MINUTES_TO_MS);
      else if (f.kind === 'hours') config[f.key] = Number(raw);
      else if (f.kind === 'number') config[f.key] = Number(raw);
      else config[f.key] = raw;
    }

    // A sub-stage only exists inside its own stage: "Onboarded" with a Negative sub-stage is a rule that can never run.
    if (type === 'move_stage' && config.subStageId) {
      const ok = (await pool.query(
        `SELECT 1 FROM sub_stages WHERE id=$1 AND stage_id=$2 AND organization_id=$3`,
        [config.subStageId, config.stageId, p.organizationId])).rowCount;
      if (!ok) editBad(key, `"${ACTION_SPECS[type].label}": that sub-stage does not belong to the stage chosen above it.`);
    }

    // A template belongs to the channel it was written for. Sending an SMS template
    // over WhatsApp is the kind of mistake that only shows up in someone's inbox.
    if (type === 'send_email' || type === 'send_sms' || type === 'send_whatsapp') {
      const channel = type.replace('send_', '');
      const t = (await pool.query(
        `SELECT channel FROM templates WHERE id=$1 AND organization_id=$2`,
        [config.templateId, p.organizationId])).rows[0];
      if (t && t.channel !== channel) {
        editBad(key, `That template is a ${t.channel} template and cannot be sent as ${channel}.`);
      }
    }

    actions.push({ id: aid, type, config });
  }

  if (!actions.length) editBad(key, 'A rule with no actions does nothing. Add at least one step.');

  /* ── the conditions ───────────────────────────────────────────── */
  const conditions = parseConditions(formData.get('conditions'));
  const issues = validateConditionSet(conditions, await loadCatalogue(p.organizationId));
  if (issues.length) editBad(key, issues.map((i) => i.message).join(' '));

  const triggerConfig: Record<string, unknown> = {};
  if (trigger === 'stage_changed') {
    for (const k of ['fromStage', 'toStage'] as const) {
      const v = String(formData.get(k) ?? '').trim();
      if (!v) continue;
      if (!owned.stage.has(v)) editBad(key, 'That stage does not belong to this organization.');
      triggerConfig[k] = v;
    }
  }

  const isRouting = formData.get('isRouting') === 'on';
  const active = formData.get('active') === 'on';

  let savedId = id;
  if (id) {
    const owns = (await pool.query(
      `SELECT 1 FROM automations WHERE id=$1 AND organization_id=$2`, [id, p.organizationId])).rowCount;
    if (!owns) bad('That automation is not in this organization.');
    await pool.query(
      `UPDATE automations SET name=$3, description=$4, trigger=$5, trigger_config=$6::jsonb,
              conditions=$7::jsonb, actions=$8::jsonb, priority=$9, is_routing=$10, active=$11
        WHERE id=$1 AND organization_id=$2`,
      [id, p.organizationId, name, String(formData.get('description') ?? '').trim() || null,
        trigger, JSON.stringify(triggerConfig),
        conditions.any.length ? JSON.stringify(conditions) : null,
        JSON.stringify(actions), priority, isRouting, active]);
  } else {
    savedId = (await pool.query(
      `INSERT INTO automations (organization_id, name, description, trigger, trigger_config,
                                conditions, actions, priority, is_routing, active)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9,$10) RETURNING id`,
      [p.organizationId, name, String(formData.get('description') ?? '').trim() || null,
        trigger, JSON.stringify(triggerConfig),
        conditions.any.length ? JSON.stringify(conditions) : null,
        JSON.stringify(actions), priority, isRouting, active])).rows[0].id;
  }

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Automation',$2,$3,$4,$5::jsonb,$6)`,
    [p.organizationId, id ? 'Updated' : 'Created', savedId, p.membershipId,
      JSON.stringify([
        { field: 'trigger', to: trigger },
        { field: 'actions', to: actions.map((a) => a.type).join(' → ') },
        { field: 'conditions', to: conditions.any.length ? `${conditions.any.length} group(s)` : 'always' },
      ]),
      active ? 'live' : 'saved but not running'],
  );

  revalidatePath('/admin/automations');
  redirect(`/admin/automations?edit=${savedId}&ok=${encodeURIComponent(id ? 'Saved.' : 'Created.')}`);
}

/**
 * Add a step, then reload into the editor.
 *
 * Appending server-side rather than in the browser keeps the whole builder working
 * without client-side state — and means the row that appears is rendered from the
 * same action catalogue that will validate it on save.
 */
export async function addAutomationAction(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '').trim();
  const type = String(formData.get('newActionType') ?? '') as ActionType;
  if (!ACTION_SPECS[type]) editBad(id || 'new', 'That is not an action this engine can run.');
  if (!id) editBad('new', 'Save the rule first, then add its steps.');

  const row = (await pool.query(
    `SELECT actions FROM automations WHERE id=$1 AND organization_id=$2`, [id, p.organizationId])).rows[0];
  if (!row) bad('That automation is not in this organization.');

  const actions = [...((row.actions ?? []) as unknown[]), { id: randomUUID(), type, config: {} }];
  await pool.query(`UPDATE automations SET actions=$3::jsonb WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId, JSON.stringify(actions)]);

  revalidatePath('/admin/automations');
  redirect(`/admin/automations?edit=${id}`);
}

/**
 * Deleting a rule is refused once it has run.
 *
 * Those run rows are the explanation for things that happened to real leads —
 * why one was reassigned, why another got a message. Removing the rule to tidy a
 * list would leave the history pointing at nothing. Switching it off does
 * everything deleting it would, without the damage.
 */
export async function deleteAutomation(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown automation.');
  const runs = Number((await pool.query(
    `SELECT count(*)::int AS n FROM automation_runs WHERE automation_id=$1`, [id])).rows[0].n);
  if (runs > 0) {
    bad(`This rule has run ${runs} time(s), and those runs explain things that happened to real leads. `
      + 'Switch it off instead — the history stays readable.');
  }
  const row = (await pool.query(
    `DELETE FROM automations WHERE id=$1 AND organization_id=$2 RETURNING name`,
    [id, p.organizationId])).rows[0];
  if (row) {
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
       VALUES ($1,'Automation','Deleted',$2,$3,$4::jsonb,'rule had never run')`,
      [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'name', from: row.name, to: null }])]);
  }
  revalidatePath('/admin/automations');
  redirect('/admin/automations');
}

/**
 * Try a rule against a lead, changing nothing.
 *
 * The result goes back through the URL rather than into a table: a dry run is a
 * question someone asked once, not a record of anything that happened.
 */
export async function tryAutomation(formData: FormData) {
  const p = await requirePermission('config.view');
  const id = String(formData.get('id') ?? '');
  const leadId = String(formData.get('leadId') ?? '');
  if (!isUuid(id) || !isUuid(leadId)) editBad(id || 'new', 'Choose a lead to try this against.');
  redirect(`/admin/automations?edit=${id}&try=${leadId}`);
}
