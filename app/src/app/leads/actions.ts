'use server';

import { selectedLeadIds } from '@/lib/leads/selection';
import { revalidatePath } from 'next/cache';
import { requirePermission, scopeClause } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { redirect } from 'next/navigation';
import { RETARGETING, BULK_APPROVAL_THRESHOLD } from '@/lib/leads/bulk';

/**
 * Reassign many leads at once, recording the prior owner of every lead so the run
 * can be reversed from the Bulk Actions screen. The product we replaced logged
 * eighteen kinds of bulk action and offered undo for none of them; here the undo
 * payload is written in the same statement path that performs the change, so a
 * reversible action cannot be recorded as irreversible by omission.
 */
export async function bulkReassign(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  const ids = await selectedLeadIds(formData);
  const to = String(formData.get('assigneeId') ?? '') || null;
  if (ids.length === 0) redirect('/leads?bulkError=' + encodeURIComponent('Tick the leads to reassign first.'));

  // A reshuffle without a reason is how 130 leads moved in three minutes with nobody
  // able to say why. The reason is mandatory and stored on the batch and on every lead.
  const { isOwnershipReason, changeOwner } = await import('@/lib/leads/ownership');
  const reasonRaw = String(formData.get('reason') ?? '');
  const reason = isOwnershipReason(reasonRaw) ? reasonRaw : null;
  const note = String(formData.get('note') ?? '').trim() || null;
  if (!reason || (reason === 'manual' && !note)) {
    redirect(`/leads?error=${encodeURIComponent('A bulk reassignment needs a reason (and a note when the reason is "Other").')}`);
  }

  const scope = scopeClause(p, 'l', 3);
  const before = (await pool.query(
    `SELECT l.id, l.assignee_id FROM leads l
      WHERE l.id = ANY($1::uuid[]) AND l.organization_id = $2 AND l.deleted_at IS NULL AND ${scope.sql}`,
    [ids, p.organizationId, ...scope.params],
  )).rows;

  // Only leads the principal may actually see are touched; the rest are counted as errors
  // rather than silently dropped, so the run history tells the truth about what happened.
  const undo = before.map((r) => ({ leadId: r.id, previousAssigneeId: r.assignee_id }));
  const run = (await pool.query(
    `INSERT INTO bulk_actions (organization_id, type, actor_id, target_count, success_count,
                               error_count, status, undo_data, reason, filter_snapshot, reversible_until)
     VALUES ($1,'lead_bulk_reassign',$2,$3,$4,$5,'completed',$6::jsonb,$7,$8::jsonb, now() + interval '7 days')
     RETURNING id`,
    [p.organizationId, p.membershipId, ids.length, before.length, ids.length - before.length,
      JSON.stringify(undo), `${reason}${note ? ': ' + note : ''}`,
      JSON.stringify({ leadIds: ids.length, toMembershipId: to })],
  )).rows[0];

  for (const r of before) {
    await changeOwner({
      organizationId: p.organizationId, leadId: r.id, toMembershipId: to,
      actorId: p.membershipId, actorKind: 'user', reason: reason!, note, bulkActionId: run.id,
    });
  }

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Bulk Action','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, run.id, p.membershipId,
      JSON.stringify([{ field: 'assignee_id', to, count: before.length }]), `bulk reassign — ${reason}`],
  );

  revalidatePath('/leads');
  revalidatePath('/bulk-actions');
}

/* ─────────────────────────── bulk operations ──────────────────────────── */

/**
 * The three bulk operations a counsellor actually runs on a working list: move a
 * batch through the pipeline, push a stale batch back into it, and take a batch
 * away as a spreadsheet.
 *
 * Every one of them goes through the same three rules:
 *  - the selection is re-checked against the principal's data scope in SQL, so a
 *    tampered checkbox value cannot reach a lead the person could not open;
 *  - per-lead refusals (a transition the pipeline forbids, a stage that requires a
 *    note) are counted as errors on the run rather than aborting the batch or,
 *    worse, being swallowed;
 *  - the prior values are written into the same statement path that performs the
 *    change, so the run is reversible by construction rather than by remembering.
 */

/** The leads out of a submitted selection that this principal may actually act on. */
async function permittedSelection(
  p: Awaited<ReturnType<typeof requirePermission>>,
  ids: string[],
): Promise<{ id: string; stage_id: string | null; sub_stage_id: string | null;
             stage_entered_at: Date; is_reenquiry: boolean; assignee_id: string | null }[]> {
  if (ids.length === 0) return [];
  const scope = scopeClause(p, 'l', 3);
  return (await pool.query(
    `SELECT l.id, l.stage_id, l.sub_stage_id, l.stage_entered_at, l.is_reenquiry, l.assignee_id
       FROM leads l
      WHERE l.id = ANY($1::uuid[]) AND l.organization_id = $2 AND l.deleted_at IS NULL AND ${scope.sql}`,
    [ids, p.organizationId, ...scope.params],
  )).rows;
}

async function recordRun(
  p: Awaited<ReturnType<typeof requirePermission>>,
  type: string, targets: number, succeeded: number,
  undo: unknown[], reason: string, changes: unknown[],
): Promise<string> {
  const run = (await pool.query(
    `INSERT INTO bulk_actions (organization_id, type, actor_id, target_count, success_count,
                               error_count, status, undo_data)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING id`,
    [p.organizationId, type, p.membershipId, targets, succeeded, targets - succeeded,
      succeeded === 0 ? 'failed' : succeeded === targets ? 'completed' : 'partial',
      JSON.stringify(undo)],
  )).rows[0];
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Bulk Action','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, run.id, p.membershipId, JSON.stringify(changes), reason],
  );
  return run.id;
}

export async function bulkChangeStage(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  await requirePermission('lead.change_stage');
  const ids = await selectedLeadIds(formData);
  const stageId = String(formData.get('bulkStageId') ?? '').trim();
  const note = String(formData.get('bulkNote') ?? '').trim() || null;
  const followUpRaw = String(formData.get('bulkFollowUpAt') ?? '').trim();
  const followUpAt = followUpRaw ? new Date(followUpRaw) : null;
  if (ids.length === 0 || !stageId) {
    redirect('/leads?bulkError=' + encodeURIComponent('Select at least one lead and a target stage.'));
  }

  const stage = (await pool.query(
    `SELECT id, name FROM stages WHERE id=$1 AND organization_id=$2`, [stageId, p.organizationId])).rows[0];
  if (!stage) redirect('/leads?bulkError=' + encodeURIComponent('That stage does not belong to this organization.'));

  const before = await permittedSelection(p, ids);
  const { changeStage } = await import('@/lib/activity/record');
  const { dispatch } = await import('@/lib/automation/ports');

  const undo: unknown[] = [];
  const refusals: string[] = [];
  for (const l of before) {
    // Each lead goes through the single-lead path, so a bulk move obeys exactly the
    // transition rules, note requirements and suppression behaviour a manual move does.
    const r = await changeStage({
      organizationId: p.organizationId, leadId: l.id, stageId,
      subStageId: null, actorId: p.membershipId, note, followUpAt,
    });
    if (!r.ok) { refusals.push(r.error); continue; }
    undo.push({
      leadId: l.id, previousStageId: l.stage_id, previousSubStageId: l.sub_stage_id,
      previousStageEnteredAt: l.stage_entered_at,
    });
    await dispatch({
      trigger: 'stage_changed', organizationId: p.organizationId, leadId: l.id,
      fromStageId: l.stage_id, toStageId: stageId,
    });
  }

  await recordRun(p, 'lead_bulk_stage_change', ids.length, undo.length, undo,
    `moved to ${stage.name}${refusals.length ? ` — ${refusals.length} refused: ${[...new Set(refusals)].slice(0, 3).join('; ')}` : ''}`,
    [{ field: 'stage_id', to: stageId, count: undo.length }]);

  revalidatePath('/leads');
  revalidatePath('/bulk-actions');
  if (refusals.length) {
    redirect('/leads?bulkError=' + encodeURIComponent(
      `${undo.length} of ${ids.length} moved. ${[...new Set(refusals)].slice(0, 2).join(' ')}`));
  }
  redirect('/leads?bulkOk=' + encodeURIComponent(`${undo.length} lead(s) moved to ${stage.name}.`));
}

/**
 * Re-churn: push a batch of stale leads back into the pipeline as fresh enquiries.
 *
 * This is the one bulk action in the old system with no record of what it changed —
 * it flipped the re-enquiry flag and moved the stage with no timeline entry, so a
 * lead's history simply jumped. Here it writes an activity, fires the `reenquiry`
 * trigger so nurture automations start, and stores the prior stage and flag.
 */
export async function bulkRechurn(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  await requirePermission('lead.change_stage');
  const ids = await selectedLeadIds(formData);
  const stageId = String(formData.get('rechurnStageId') ?? '').trim();
  const reason = String(formData.get('rechurnReason') ?? '').trim();
  if (ids.length === 0 || !stageId) {
    redirect('/leads?bulkError=' + encodeURIComponent('Select at least one lead and the stage to re-churn them into.'));
  }
  // A re-churn rewrites a lead's history, so it is not permitted to be anonymous.
  if (!reason) redirect('/leads?bulkError=' + encodeURIComponent('A re-churn needs a reason — it is recorded on every lead it touches.'));

  const stage = (await pool.query(
    `SELECT id, name FROM stages WHERE id=$1 AND organization_id=$2`, [stageId, p.organizationId])).rows[0];
  if (!stage) redirect('/leads?bulkError=' + encodeURIComponent('That stage does not belong to this organization.'));

  const before = await permittedSelection(p, ids);
  const { recordActivity } = await import('@/lib/activity/record');
  const { dispatch } = await import('@/lib/automation/ports');

  const undo: unknown[] = [];
  for (const l of before) {
    await pool.query(
      `UPDATE leads SET stage_id=$2, sub_stage_id=NULL, stage_entered_at=now(),
              is_reenquiry=true, contact_suppressed_at=NULL, sla_breach_raised_at=NULL,
              updated_at=now()
        WHERE id=$1`, [l.id, stageId]);
    // The score is unfrozen: a re-churned lead is live again, and leaving it frozen
    // is how a re-engaged lead stays permanently cold in every report.
    await pool.query(`UPDATE lead_scores SET frozen=false WHERE lead_id=$1`, [l.id]);
    await recordActivity({
      organizationId: p.organizationId, leadId: l.id, type: 'reenquiry',
      actorId: p.membershipId, body: reason,
      fromStageId: l.stage_id, toStageId: stageId,
      scoringKey: 'lead_reenquiry',
    });
    await dispatch({
      trigger: 'reenquiry', organizationId: p.organizationId, leadId: l.id,
      fromStageId: l.stage_id, toStageId: stageId,
    });
    undo.push({
      leadId: l.id, previousStageId: l.stage_id, previousSubStageId: l.sub_stage_id,
      previousStageEnteredAt: l.stage_entered_at, previousIsReenquiry: l.is_reenquiry,
    });
  }

  await recordRun(p, 'lead_bulk_rechurn', ids.length, undo.length, undo, reason,
    [{ field: 'is_reenquiry', to: true, count: undo.length },
      { field: 'stage_id', to: stageId, count: undo.length }]);

  revalidatePath('/leads');
  revalidatePath('/bulk-actions');
  redirect('/leads?bulkOk=' + encodeURIComponent(`${undo.length} lead(s) re-churned into ${stage.name}.`));
}

/**
 * Export exactly the ticked rows. It hands off to the same export endpoint every
 * other list uses, so the selection is scoped, redacted and audited identically —
 * there is no second export path that could quietly behave differently.
 */
export async function bulkExport(formData: FormData) {
  const p = await requirePermission('lead.export');
  const ids = await selectedLeadIds(formData);
  if (ids.length === 0) redirect('/leads?bulkError=' + encodeURIComponent('Tick the leads to export first.'));
  redirect(`/api/export?entity=leads&ids=${encodeURIComponent(ids.join(','))}`);
}

/**
 * Send a template to every ticked lead.
 *
 * Bulk outreach is where a CRM does the most damage fastest, so three things hold:
 *
 *  - governance is applied per lead, not once for the batch. A lead at its daily cap,
 *    in a suppressed stage, or with no number is skipped and counted, while the rest
 *    go. The alternative — check once, send to all — is precisely how one lead in the
 *    old system collected 676 attempts.
 *  - the template is merged per lead, and a lead whose merge leaves a hole is skipped
 *    rather than sent a message with braces in it.
 *  - the run is recorded as NOT reversible, because it isn't. A message that has left
 *    cannot be recalled, and offering an undo button that only tidies the database
 *    would be a lie told by the interface.
 */
export async function bulkSendMessage(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  await requirePermission('lead.contact');
  const ids = await selectedLeadIds(formData);
  const templateId = String(formData.get('messageTemplateId') ?? '').trim();
  if (ids.length === 0 || !templateId) {
    redirect('/leads?bulkError=' + encodeURIComponent('Tick some leads and choose a template to send.'));
  }

  const tpl = (await pool.query(
    `SELECT id, name, channel FROM templates
      WHERE id=$1 AND organization_id=$2 AND active = true`, [templateId, p.organizationId])).rows[0];
  if (!tpl) redirect('/leads?bulkError=' + encodeURIComponent('That template is not available here.'));

  const before = await permittedSelection(p, ids);
  const { sendMessage } = await import('@/lib/messaging/outbound');

  let sent = 0;
  const skipped = new Map<string, number>();
  for (const l of before) {
    const r = await sendMessage({
      organizationId: p.organizationId,
      leadId: l.id,
      channel: tpl.channel,
      templateId: tpl.id,
      actorId: p.membershipId,
      // A bulk run never overrides a cap. One counsellor deciding to call a lead once
      // more is a judgement; a loop deciding it three hundred times is an incident.
      override: false,
      reason: `bulk send: ${tpl.name}`,
    });
    if (r.ok) sent++;
    else skipped.set(r.message, (skipped.get(r.message) ?? 0) + 1);
  }

  const summary = [...skipped.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([msg, n]) => `${n}× ${msg}`)
    .join(' ');

  // undo_data is deliberately empty: the Bulk Actions screen reads an empty payload as
  // "not reversible", which is the truth about a message that has already gone.
  await recordRun(p, 'lead_bulk_message', ids.length, sent, [],
    `${tpl.channel} template "${tpl.name}"${summary ? ` — skipped: ${summary}` : ''}`,
    [{ field: 'template', to: tpl.name, count: sent }]);

  revalidatePath('/leads');
  revalidatePath('/bulk-actions');
  revalidatePath('/communications');
  const note = `${sent} of ${ids.length} queued on ${tpl.channel}.`;
  redirect(sent === ids.length
    ? '/leads?bulkOk=' + encodeURIComponent(note)
    : '/leads?bulkError=' + encodeURIComponent(`${note} ${summary}`));
}

/* ────────────── bulk field update, push, and paid-media loop ─────────────
 *
 * The bulk-action vocabulary of the product we replaced ran to eighteen entries.
 * Five of them were operations on our own records — assign, transfer, stage
 * change, rechurn, bulk update — and the rest moved data outward: to a provider,
 * to an ad platform's audience, to a conversions endpoint, to an outbound dialler.
 *
 * The outward ones are the commercially important half. A CRM that can push a
 * segment into Meta as an audience AND report the conversion back through CAPI is
 * both the targeting source and the outcome source for paid spend, which is what
 * makes a cost-per-admission number real rather than modelled. That loop is the
 * single most valuable mechanism in the old product and it survives here.
 *
 * Everything outward is queued rather than called inline. Four hundred synchronous
 * HTTP calls inside a server action is a request that times out halfway, leaving
 * nobody able to say which half went. A job row per lead can be retried, counted
 * and seen.
 */


/**
 * Set one field across a selection.
 *
 * Deliberately one field at a time. A multi-field bulk editor reads as more
 * capable and is how somebody overwrites a column they did not mean to touch on
 * thirty thousand records; the undo payload here carries the prior value of the
 * single field that changed, so the reversal is exact.
 */
export async function bulkUpdateField(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  await requirePermission('lead.edit');
  const ids = await selectedLeadIds(formData);
  const fieldId = String(formData.get('bulkFieldId') ?? '').trim();
  const raw = String(formData.get('bulkFieldValue') ?? '');
  const confirm = formData.get('bulkConfirm') === 'on';

  if (ids.length === 0 || !fieldId) {
    redirect('/leads?bulkError=' + encodeURIComponent('Tick some leads and choose a field to set.'));
  }
  if (ids.length > BULK_APPROVAL_THRESHOLD && !confirm) {
    redirect('/leads?bulkError=' + encodeURIComponent(
      `${ids.length} leads is above the ${BULK_APPROVAL_THRESHOLD} review threshold. Tick "I have checked the selection" to proceed.`));
  }

  const field = (await pool.query(
    `SELECT id, key, label, type::text AS type, validation FROM fields
      WHERE id=$1 AND organization_id=$2`, [fieldId, p.organizationId])).rows[0];
  if (!field) redirect('/leads?bulkError=' + encodeURIComponent('That field does not exist here.'));

  // A value outside a select's option list would be written and then render as a raw
  // token forever. Refusing here costs one redirect; not refusing costs a cleanup.
  const opts = (field.validation?.options ?? []) as { value: string; label: string }[];
  if (opts.length && raw !== '' && !opts.some((o) => String(o.value) === raw)) {
    redirect('/leads?bulkError=' + encodeURIComponent(
      `"${raw}" is not one of the options for ${field.label}.`));
  }

  const scope = scopeClause(p, 'l', 3);
  const before = (await pool.query(
    `SELECT l.id, l.data -> $4 AS previous FROM leads l
      WHERE l.id = ANY($1::uuid[]) AND l.organization_id = $2 AND l.deleted_at IS NULL AND ${scope.sql}`,
    [ids, p.organizationId, ...scope.params, field.id])).rows;

  const permitted = before.map((r) => r.id as string);
  if (permitted.length) {
    if (raw === '') {
      await pool.query(
        `UPDATE leads SET data = data - $2, updated_at=now() WHERE id = ANY($1::uuid[])`,
        [permitted, field.id]);
    } else {
      await pool.query(
        `UPDATE leads SET data = coalesce(data,'{}'::jsonb) || jsonb_build_object($2::text, $3::text),
                          updated_at=now()
          WHERE id = ANY($1::uuid[])`,
        [permitted, field.id, raw]);
    }
  }

  const undo = before.map((r) => ({
    leadId: r.id as string,
    previousData: { [field.id as string]: r.previous ?? null },
  }));

  await recordRun(p, 'lead_bulk_update', ids.length, permitted.length, undo,
    `set ${field.label} to ${raw === '' ? '(cleared)' : raw}`,
    [{ field: field.key, to: raw, count: permitted.length }]);

  revalidatePath('/leads');
  revalidatePath('/bulk-actions');
  redirect('/leads?bulkOk=' + encodeURIComponent(
    `${field.label} set on ${permitted.length} of ${ids.length} leads.`));
}

/**
 * Queue one outbound job per lead and record the run.
 *
 * Shared by push, CAPI, retargeting and the dialler because they differ only in
 * the job kind and what goes in the payload — and because a per-action copy of
 * this is how one of them ends up not writing a run row.
 */
async function queueOutward(
  p: Awaited<ReturnType<typeof requirePermission>>,
  opts: {
    ids: string[]; kind: string; type: string; reason: string;
    payload: (leadId: string) => Record<string, unknown>;
    /** A provider that must be connected before the run is worth queueing. */
    requires?: string;
    requiresLabel?: string;
  },
): Promise<{ queued: number; targets: number }> {
  const permitted = await permittedSelection(p, opts.ids);

  if (opts.requires) {
    const { credentialsFor } = await import('@/lib/integrations/store');
    const c = await credentialsFor(p.organizationId, opts.requires);
    if (!c) {
      // Refused before anything is queued. Queueing four hundred jobs against a
      // provider nobody has connected produces four hundred retrying failures and a
      // support ticket, where one sentence here produces a connected provider.
      redirect('/leads?bulkError=' + encodeURIComponent(
        `${opts.requiresLabel ?? opts.requires} is not connected yet. Connect it under Integrations first — nothing has been queued.`));
    }
  }

  for (const l of permitted) {
    await pool.query(
      `INSERT INTO jobs (organization_id, kind, payload) VALUES ($1,$2,$3::jsonb)`,
      [p.organizationId, opts.kind, JSON.stringify(opts.payload(l.id))]);
  }

  // Outward runs are not reversible: a conversion reported to Meta cannot be taken
  // back, and an audience membership can only be removed by another push. Recording
  // an empty undo payload is what makes the Bulk Actions screen say so.
  await recordRun(p, opts.type, opts.ids.length, permitted.length, [], opts.reason,
    [{ field: opts.kind, count: permitted.length }]);

  revalidatePath('/bulk-actions');
  revalidatePath('/admin/jobs');
  return { queued: permitted.length, targets: opts.ids.length };
}

/** Push the ticked leads into a connected system — a partner CRM, an ERP, a dialler list. */
export async function bulkPushLead(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  const ids = await selectedLeadIds(formData);
  const integrationId = String(formData.get('pushIntegrationId') ?? '').trim();
  if (ids.length === 0 || !integrationId) {
    redirect('/leads?bulkError=' + encodeURIComponent('Tick some leads and choose where to push them.'));
  }

  const r = await queueOutward(p, {
    ids, kind: 'push_integration', type: 'lead_bulk_push',
    reason: `pushed to ${integrationId}`,
    requires: integrationId, requiresLabel: integrationId.replace(/_/g, ' '),
    payload: (leadId) => ({ leadId, integrationId }),
  });
  redirect('/leads?bulkOk=' + encodeURIComponent(
    `${r.queued} of ${r.targets} leads queued for ${integrationId.replace(/_/g, ' ')}.`));
}

/**
 * Report the ticked leads to Meta as conversions.
 *
 * This is the half of the loop that makes paid spend measurable: the audience goes
 * out through retargeting, the outcome comes back through here, and Meta can
 * optimise against an admission rather than against a form fill.
 */
export async function bulkMetaCapi(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  const ids = await selectedLeadIds(formData);
  const eventName = String(formData.get('capiEvent') ?? 'Lead').trim() || 'Lead';
  if (ids.length === 0) {
    redirect('/leads?bulkError=' + encodeURIComponent('Tick the leads to report first.'));
  }

  const r = await queueOutward(p, {
    ids, kind: 'meta_capi', type: 'lead_bulk_meta_capi',
    reason: `reported "${eventName}" to Meta`,
    requires: 'meta_capi', requiresLabel: 'Meta Conversions API',
    payload: (leadId) => ({ leadId, eventName }),
  });
  redirect('/leads?bulkOk=' + encodeURIComponent(
    `${r.queued} of ${r.targets} "${eventName}" conversions queued for Meta.`));
}

/**
 * Push the ticked leads into an ad platform's custom audience.
 *
 * Hashing is the provider adapter's job, not this one's — but it is worth saying
 * where it happens, because a bulk audience push is the one place a CRM can leak a
 * plaintext list of every applicant's phone number to a third party. The job
 * carries lead ids; the adapter reads the contact details and hashes them before
 * they leave the process.
 */
export async function bulkRetarget(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  await requirePermission('lead.export');
  const ids = await selectedLeadIds(formData);
  const platform = String(formData.get('retargetPlatform') ?? '').trim();
  const audience = String(formData.get('retargetAudience') ?? '').trim();
  const target = RETARGETING.find((t) => t.key === platform);
  if (ids.length === 0 || !target) {
    redirect('/leads?bulkError=' + encodeURIComponent('Tick some leads and choose a platform.'));
  }
  if (!audience) {
    redirect('/leads?bulkError=' + encodeURIComponent('Name the audience these leads should join.'));
  }

  const r = await queueOutward(p, {
    ids, kind: 'retarget_audience', type: `lead_bulk_retarget_${target.key}`,
    reason: `added to "${audience}" on ${target.label}`,
    requires: target.provider, requiresLabel: target.label,
    payload: (leadId) => ({ leadId, platform: target.key, audience }),
  });
  redirect('/leads?bulkOk=' + encodeURIComponent(
    `${r.queued} of ${r.targets} leads queued for the "${audience}" audience on ${target.label}.`));
}

/**
 * Hand the ticked leads to an outbound AI voice agent.
 *
 * Governed exactly like a human contact attempt. An autonomous dialler exempt from
 * the contact policy is the fastest way to reproduce the 676-attempt lead the old
 * system produced, except faster and without anyone deciding to do it.
 */
export async function bulkAiCall(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  await requirePermission('lead.contact');
  const ids = await selectedLeadIds(formData);
  const script = String(formData.get('aiCallScript') ?? '').trim();
  const confirm = formData.get('bulkConfirm') === 'on';
  if (ids.length === 0 || !script) {
    redirect('/leads?bulkError=' + encodeURIComponent('Tick some leads and choose a call script.'));
  }
  if (ids.length > BULK_APPROVAL_THRESHOLD && !confirm) {
    redirect('/leads?bulkError=' + encodeURIComponent(
      `${ids.length} calls is above the ${BULK_APPROVAL_THRESHOLD} review threshold. Tick "I have checked the selection" to proceed.`));
  }

  // Governance is checked here, per lead, before the job exists — so a lead at its
  // cap never reaches the dialler at all rather than being refused inside it.
  const permitted = await permittedSelection(p, ids);
  const { makePorts } = await import('@/lib/automation/ports');
  const ports = makePorts(p.organizationId);
  let queued = 0; let blocked = 0;
  for (const l of permitted) {
    if (!(await ports.canContact(l.id))) { blocked++; continue; }
    await pool.query(
      `INSERT INTO jobs (organization_id, kind, payload) VALUES ($1,'ai_agent_call',$2::jsonb)`,
      [p.organizationId, JSON.stringify({ leadId: l.id, script })]);
    queued++;
  }

  await recordRun(p, 'lead_bulk_ai_call', ids.length, queued, [],
    `AI agent calls queued with script "${script}"${blocked ? ` — ${blocked} blocked by contact governance` : ''}`,
    [{ field: 'ai_agent_call', to: script, count: queued }]);

  revalidatePath('/bulk-actions');
  redirect('/leads?bulkOk=' + encodeURIComponent(
    `${queued} of ${ids.length} calls queued${blocked ? `; ${blocked} blocked by contact governance` : ''}.`));
}

/** Take the payments for the ticked leads away as a spreadsheet. */
export async function bulkPaymentExport(formData: FormData) {
  const p = await requirePermission('lead.export');
  await requirePermission('payment.view');
  const ids = await selectedLeadIds(formData);
  if (ids.length === 0) redirect('/leads?bulkError=' + encodeURIComponent('Tick the leads first.'));
  redirect(`/api/export?entity=payments&ids=${encodeURIComponent(ids.join(','))}`);
}

/**
 * Offer Letter Bulk Download.
 *
 * One file, one page per lead, so it goes to a printer once. The route does the
 * scoping, the merge and the issue record; this action exists only to turn a
 * ticked selection into that URL, and to refuse early when no offer-letter
 * template has been written yet — which is otherwise a 404 with no explanation.
 */
export async function bulkOfferLetters(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  const ids = await selectedLeadIds(formData);
  const templateId = String(formData.get('printableId') ?? '').trim();
  if (ids.length === 0) {
    redirect('/leads?bulkError=' + encodeURIComponent('Tick the leads whose letters you want.'));
  }
  if (!templateId) {
    redirect('/leads?bulkError=' + encodeURIComponent(
      'No document template has been written yet. An administrator can add one under Printable Templates.'));
  }

  const tpl = (await pool.query(
    `SELECT id, name FROM printable_templates WHERE id=$1 AND organization_id=$2 AND active`,
    [templateId, p.organizationId])).rows[0];
  if (!tpl) redirect('/leads?bulkError=' + encodeURIComponent('That template is not available here.'));

  // The selection goes in a row rather than the query string. Five hundred uuids in
  // a URL is about 18 KB of request line and is rejected by the server before the
  // route runs — which looks to the user like the button doing nothing.
  const batch = (await pool.query(
    `INSERT INTO print_batches (organization_id, template_id, actor_id, lead_ids)
     VALUES ($1,$2,$3,$4::jsonb) RETURNING id`,
    [p.organizationId, tpl.id, p.membershipId, JSON.stringify(ids)])).rows[0];

  await recordRun(p, 'offer_letter_bulk_download', ids.length, ids.length, [],
    `"${tpl.name}" produced for ${ids.length} leads`,
    [{ field: 'template', to: tpl.name, count: ids.length }]);

  revalidatePath('/bulk-actions');
  redirect(`/api/print/${tpl.id}?download=1&batch=${batch.id}`);
}
