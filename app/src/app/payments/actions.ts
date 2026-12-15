'use server';

import { isMoney } from '@/lib/money';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, leadInScope, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { feeComponentEnum } from '@/db/schema';

/**
 * Recording money that arrived outside the online flow.
 *
 * Fees, payment records and links all rendered, and an operator who took a cash or
 * bank-transfer payment had nowhere to put it — so the collected figure on every
 * report was only ever the online subset.
 */

/** Read from the schema so it can never drift from the database enum — a hand-written
 *  list here produced a 500 from Postgres instead of a validation message. */
const COMPONENTS: readonly string[] = feeComponentEnum.enumValues;

function bad(msg: string): never {
  redirect('/payments?error=' + encodeURIComponent(msg));
}

export async function recordOfflinePayment(formData: FormData) {
  const p = await requirePermission('payment.manage');
  const leadId = String(formData.get('leadId') ?? '');
  const component = String(formData.get('component') ?? '');
  const amount = String(formData.get('amount') ?? '').trim();
  const provider = String(formData.get('provider') ?? '').trim() || 'offline';
  const providerRef = String(formData.get('providerRef') ?? '').trim() || null;

  if (!isUuid(leadId)) bad('Pick the lead this payment belongs to.');
  if (!COMPONENTS.includes(component)) bad('Pick a fee component.');
  if (!isMoney(amount) || Number(amount) <= 0) bad('Amount must be a positive number.');

  const lead = await leadInScope(p, leadId);
  if (!lead) bad('That lead is not available to you.');

  const row = (await pool.query(
    `INSERT INTO payments (organization_id, lead_id, component, amount, status, provider, provider_ref, paid_at)
     VALUES ($1,$2,$3::fee_component,$4,'paid',$5,$6, now()) RETURNING id`,
    [p.organizationId, leadId, component, amount, provider, providerRef])).rows[0];

  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({
    organizationId: p.organizationId, leadId, type: 'payment', actorId: p.membershipId,
    body: `Offline payment recorded: ${amount} (${component})`,
    payload: { paymentId: row.id, component, amount, provider, providerRef },
  });

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Payment','Created',$2,$3,$4::jsonb,'recorded outside the online flow')`,
    [p.organizationId, row.id, p.membershipId,
      JSON.stringify([{ field: 'amount', from: null, to: amount }, { field: 'status', from: null, to: 'paid' }])]);

  const { dispatch } = await import('@/lib/automation/ports');
  await dispatch({ trigger: 'payment_succeeded', organizationId: p.organizationId, leadId });

  revalidatePath('/payments');
  revalidatePath(`/leads/${leadId}`);
}

export async function markPaymentPaid(formData: FormData) {
  const p = await requirePermission('payment.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown payment.');
  const ref = String(formData.get('providerRef') ?? '').trim() || null;

  const before = (await pool.query(
    `SELECT lead_id, status::text AS status, amount FROM payments WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId])).rows[0];
  if (!before) bad('That payment is not in this organization.');
  if (before.status === 'paid') bad('That payment is already settled.');
  if (!(await leadInScope(p, before.lead_id))) bad('That payment belongs to a lead outside your scope.');

  await pool.query(
    `UPDATE payments SET status='paid', paid_at=now(), provider_ref=COALESCE($3, provider_ref)
      WHERE id=$1 AND organization_id=$2`, [id, p.organizationId, ref]);

  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({
    organizationId: p.organizationId, leadId: before.lead_id, type: 'payment',
    actorId: p.membershipId, body: `Payment marked paid: ${before.amount}`,
    payload: { paymentId: id, from: before.status, to: 'paid' },
  });
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Payment','Updated',$2,$3,$4::jsonb)`,
    [p.organizationId, id, p.membershipId,
      JSON.stringify([{ field: 'status', from: before.status, to: 'paid' }])]);

  const { dispatch } = await import('@/lib/automation/ports');
  await dispatch({ trigger: 'payment_succeeded', organizationId: p.organizationId, leadId: before.lead_id });

  revalidatePath('/payments');
  revalidatePath(`/leads/${before.lead_id}`);
}

/* ─────────────────────── coupons and scholarships ─────────────────────── */

import {
  compute, refuse, needsApproval, toAdjustment,
} from '@/lib/fees/adjustments';


/**
 * Put a coupon or a scholarship on an unpaid fee.
 *
 * Every rule the adjustment carries is enforced here rather than by what the
 * screen chose to offer: validity, course scope, stackability, usage limits and
 * approval. A discount is the one number on a financial record that somebody
 * will check by hand, so a refusal names the rule that refused.
 *
 * Applying is an audited act. It changes what a student owes, and "who gave
 * them that discount, and when" is a question finance eventually asks about
 * every one of them.
 */
export async function applyAdjustment(formData: FormData) {
  const p = await requirePermission('payment.manage');
  const paymentId = String(formData.get('paymentId') ?? '');
  const back = String(formData.get('back') ?? '/payments');
  const raw = String(formData.get('adjustmentId') ?? '').trim();
  const code = String(formData.get('code') ?? '').trim();
  const override = formData.get('override') === 'on';

  const fail = (msg: string): never => {
    redirect(`${back}${back.includes('?') ? '&' : '?'}error=${encodeURIComponent(msg)}`);
  };
  const done = (msg: string): never => {
    redirect(`${back}${back.includes('?') ? '&' : '?'}ok=${encodeURIComponent(msg)}`);
  };

  if (!isUuid(paymentId)) fail('That fee no longer exists.');

  // The fee, its lead and its course — re-fetched under this organisation, so an
  // id pasted from elsewhere reaches nothing.
  const pay = (await pool.query(
    `SELECT pm.id, pm.lead_id, pm.amount, pm.currency, pm.status::text AS status,
            pm.adjustment_ids, pm.component::text AS component, pm.application_id,
            a.taxonomy_node_id
       FROM payments pm
       LEFT JOIN applications a ON a.id = pm.application_id
      WHERE pm.id=$1 AND pm.organization_id=$2`, [paymentId, p.organizationId])).rows[0];
  if (!pay) fail('That fee no longer exists.');
  if (!(await leadInScope(p, pay.lead_id as string))) fail('That fee belongs to a lead you cannot reach.');
  if (pay.status === 'paid') fail('That fee is already paid. Adjust it before it settles, or record a refund.');

  // Either a chosen adjustment or a typed code. The code path is what a student
  // holding a coupon actually produces.
  const found = raw
    ? (await pool.query(
        `SELECT * FROM fee_adjustments WHERE id=$1 AND organization_id=$2`, [raw, p.organizationId])).rows[0]
    : code
      ? (await pool.query(
          `SELECT * FROM fee_adjustments WHERE organization_id=$1 AND upper(code)=upper($2)`,
          [p.organizationId, code])).rows[0]
      : null;
  if (!found) fail(code ? `No coupon with the code "${code}".` : 'Choose a coupon or a scholarship.');

  const adjustment = toAdjustment(found);
  const existingIds = (pay.adjustment_ids as string[]) ?? [];
  const existing = existingIds.length
    ? (await pool.query(
        `SELECT * FROM fee_adjustments WHERE organization_id=$1 AND id = ANY($2::uuid[])`,
        [p.organizationId, existingIds])).rows.map(toAdjustment)
    : [];

  // Usage is counted from the payments that carry it, so the count cannot drift
  // from reality the way a stored counter does.
  const usage = (await pool.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE lead_id = $3)::int AS by_lead
       FROM payments
      WHERE organization_id=$1 AND adjustment_ids @> $2::jsonb`,
    [p.organizationId, JSON.stringify([adjustment.id]), pay.lead_id])).rows[0];

  const current = compute(Number(pay.amount), existing);
  const problem = refuse(adjustment, {
    amount: current.net,
    taxonomyNodeId: (pay.taxonomy_node_id as string) ?? null,
    existing,
    usedTotal: Number(usage.total),
    usedByLead: Number(usage.by_lead),
  });
  if (problem) fail(problem);

  // Approval is a decision, not a hidden control: it can be granted here by
  // someone who may manage payments, and the fact that it was overridden is
  // what goes on the audit trail.
  if (needsApproval(adjustment) && !override) {
    fail(`"${adjustment.name}" needs approval. Tick "approve this" to grant it yourself — it is recorded against your name.`);
  }

  const next = compute(Number(pay.amount), [...existing, adjustment]);

  await pool.query(
    `UPDATE payments SET adjustment_ids = adjustment_ids || $3::jsonb
      WHERE id=$1 AND organization_id=$2`,
    [paymentId, p.organizationId, JSON.stringify([adjustment.id])]);

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Payment','Adjusted',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, paymentId, p.membershipId,
      JSON.stringify([{ field: adjustment.name, from: current.net, to: next.net }]),
      `${adjustment.kind} "${adjustment.name}" applied${needsApproval(adjustment) ? ' with approval overridden' : ''}`]);

  // The redemption ledger. The audit log records that a payment changed; this
  // records that a specific code was spent, by whom, on whom, for how much — which
  // is the only view in which a leaked code looks different from a popular one.
  await pool.query(
    `INSERT INTO fee_adjustment_redemptions
       (organization_id, adjustment_id, lead_id, payment_id, application_id, actor_id,
        code, amount_before, amount_after, discount, currency, approval_overridden, action)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'applied')`,
    [p.organizationId, adjustment.id, pay.lead_id, paymentId, pay.application_id ?? null,
     p.membershipId, adjustment.code ?? null,
     current.net, next.net, Number((current.net - next.net).toFixed(2)),
     pay.currency, needsApproval(adjustment) && override]);

  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({
    organizationId: p.organizationId, leadId: pay.lead_id as string,
    type: 'payment', actorId: p.membershipId,
    body: `${adjustment.kind === 'scholarship' ? 'Scholarship' : 'Coupon'} "${adjustment.name}" applied to the ${pay.component} fee — now ${next.net} ${pay.currency}.`,
  });

  revalidatePath('/payments');
  revalidatePath(`/leads/${pay.lead_id}`);
  done(`"${adjustment.name}" applied. ${pay.component} fee is now ${next.net} ${pay.currency}.`);
}

/** Take one back off. Also audited: removing a discount changes what is owed. */
export async function removeAdjustment(formData: FormData) {
  const p = await requirePermission('payment.manage');
  const paymentId = String(formData.get('paymentId') ?? '');
  const adjustmentId = String(formData.get('adjustmentId') ?? '');
  const back = String(formData.get('back') ?? '/payments');
  const fail = (msg: string): never => {
    redirect(`${back}${back.includes('?') ? '&' : '?'}error=${encodeURIComponent(msg)}`);
  };

  if (!isUuid(paymentId) || !isUuid(adjustmentId)) fail('That adjustment no longer exists.');
  const pay = (await pool.query(
    `SELECT lead_id, amount, currency, adjustment_ids, status::text AS status, component::text AS component
       FROM payments WHERE id=$1 AND organization_id=$2`, [paymentId, p.organizationId])).rows[0];
  if (!pay) fail('That fee no longer exists.');
  if (!(await leadInScope(p, pay.lead_id as string))) fail('That fee belongs to a lead you cannot reach.');
  if (pay.status === 'paid') fail('That fee is already paid.');

  const keep = ((pay.adjustment_ids as string[]) ?? []).filter((id) => id !== adjustmentId);
  await pool.query(
    `UPDATE payments SET adjustment_ids = $3::jsonb WHERE id=$1 AND organization_id=$2`,
    [paymentId, p.organizationId, JSON.stringify(keep)]);

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Payment','Adjusted',$2,$3,'[]'::jsonb,$4)`,
    [p.organizationId, paymentId, p.membershipId, 'An adjustment was removed']);

  // Recorded rather than erased. Apply-then-remove is a pattern worth being able
  // to see; deleting the original row would hide it.
  await pool.query(
    `INSERT INTO fee_adjustment_redemptions
       (organization_id, adjustment_id, lead_id, payment_id, actor_id, code, currency, action)
     SELECT $1, fa.id, $3, $2, $4, fa.code, $5, 'removed'
       FROM fee_adjustments fa WHERE fa.id=$6 AND fa.organization_id=$1`,
    [p.organizationId, paymentId, pay.lead_id, p.membershipId, pay.currency ?? 'INR', adjustmentId]);

  revalidatePath('/payments');
  revalidatePath(`/leads/${pay.lead_id}`);
  redirect(`${back}${back.includes('?') ? '&' : '?'}ok=${encodeURIComponent('Adjustment removed.')}`);
}
