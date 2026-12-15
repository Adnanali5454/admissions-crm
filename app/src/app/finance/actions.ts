'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requirePermission, isUuid, leadInScope } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { FINANCE_STATUSES, DROP_REASONS, REFUND_REASONS, openFinanceCase } from '@/lib/finance/cases';
import { consentState } from '@/lib/consent/ledger';

const to = (leadId: string | null, m: string, bad = false): never =>
  redirect(`${leadId ? `/leads/${leadId}?tab=finance&` : '/finance?'}${bad ? 'error' : 'ok'}=${encodeURIComponent(m)}`);

async function load(formData: FormData) {
  const p = await requirePermission('finance.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) to(null, 'Unknown case.', true);
  const c = (await pool.query(`SELECT * FROM finance_cases WHERE id=$1 AND organization_id=$2`, [id, p.organizationId])).rows[0];
  if (!c) to(null, 'Unknown case.', true);
  if (!(await leadInScope(p, c.lead_id))) to(null, 'That case belongs to a lead outside your scope.', true);
  return { p, c };
}
async function audit(orgId: string, memberId: string, id: string, field: string, from: unknown, toV: unknown, why: string) {
  await pool.query(`INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason) VALUES ($1,'Finance','Updated',$2,$3,$4::jsonb,$5)`,
    [orgId, id, memberId, JSON.stringify([{ field, from, to: toV }]), why]);
}
async function note(orgId: string, leadId: string, memberId: string, body: string) {
  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({ organizationId: orgId, leadId, type: 'note_added', actorId: memberId, body });
}

export async function startCase(formData: FormData) {
  const p = await requirePermission('finance.manage');
  const leadId = String(formData.get('leadId'));
  if (!(await leadInScope(p, leadId))) to(null, 'Not available to you.', true);
  await openFinanceCase(p.organizationId, leadId);
  revalidatePath(`/leads/${leadId}`); to(leadId, 'Finance case opened.');
}

export async function setStatus(formData: FormData) {
  const { p, c } = await load(formData);
  const status = String(formData.get('status'));
  if (!(FINANCE_STATUSES as readonly string[]).includes(status)) to(c.lead_id, 'Unknown status.', true);
  if (status === 'drop' && !c.drop_reason) to(c.lead_id, 'Record the drop reason first.', true);
  await pool.query(
    `UPDATE finance_cases SET status=$2, completed_at = CASE WHEN $2='done' THEN now() ELSE completed_at END,
            payment_plan = coalesce(nullif($3,''), payment_plan), documents_status = coalesce(nullif($4,''), documents_status) WHERE id=$1`,
    [c.id, status, String(formData.get('payment_plan') ?? ''), String(formData.get('documents_status') ?? '')]);
  await audit(p.organizationId, p.membershipId, c.id, 'status', c.status, status, 'finance status');
  if (status === 'done') {
    const { dispatch } = await import('@/lib/automation/ports');
    await dispatch({ trigger: 'payment_succeeded', organizationId: p.organizationId, leadId: c.lead_id });
  }
  revalidatePath('/finance'); revalidatePath(`/leads/${c.lead_id}`); to(c.lead_id, 'Status updated.');
}

export async function addNbfcAttempt(formData: FormData) {
  const { p, c } = await load(formData);
  const partner = String(formData.get('partner') ?? '').trim();
  const outcome = String(formData.get('outcome') ?? 'applied');
  if (!partner) to(c.lead_id, 'Name the lender.', true);
  // Sharing a borrower's data with a lender needs its own consent, on file, before an attempt is recorded.
  const consent = (await consentState(c.lead_id, p.organizationId))['nbfc_data_sharing'];
  if (consent?.status !== 'given') to(c.lead_id, 'No consent to share this person’s data with a lender is on record. Record it on the Privacy tab first.', true);
  const attempts = [...(c.nbfc_attempts ?? []), { partner, outcome, at: new Date().toISOString() }];
  const status = outcome === 'approved' ? 'approved' : outcome === 'rejected' ? 'rejected_try_next' : 'nbfc_in_progress';
  await pool.query(`UPDATE finance_cases SET nbfc_attempts=$2::jsonb, status=$3, nbfc_consent_id=(SELECT id FROM consent_records WHERE lead_id=$4 AND purpose='nbfc_data_sharing' ORDER BY created_at DESC LIMIT 1) WHERE id=$1`,
    [c.id, JSON.stringify(attempts), status, c.lead_id]);
  await audit(p.organizationId, p.membershipId, c.id, 'nbfc_attempt', null, `${partner}: ${outcome}`, 'lender attempt');
  revalidatePath('/finance'); revalidatePath(`/leads/${c.lead_id}`); to(c.lead_id, 'Attempt recorded.');
}

export async function recordDrop(formData: FormData) {
  const { p, c } = await load(formData);
  const reason = String(formData.get('drop_reason'));
  if (!(DROP_REASONS as readonly string[]).includes(reason)) to(c.lead_id, 'Pick a drop reason.', true);
  await pool.query(`UPDATE finance_cases SET status='drop', drop_reason=$2, dropped_at=now() WHERE id=$1`, [c.id, reason]);
  await audit(p.organizationId, p.membershipId, c.id, 'drop_reason', null, reason, 'dropped');
  await note(p.organizationId, c.lead_id, p.membershipId, `Dropped after registration: ${reason.replace(/_/g, ' ')}.`);
  revalidatePath('/finance'); revalidatePath(`/leads/${c.lead_id}`); to(c.lead_id, 'Drop recorded.');
}

export async function recordRefund(formData: FormData) {
  const { p, c } = await load(formData);
  const reason = String(formData.get('refund_reason'));
  if (!(REFUND_REASONS as readonly string[]).includes(reason)) to(c.lead_id, 'Pick a refund reason.', true);
  const promise = formData.get('promise_coded') === 'on';
  await pool.query(`UPDATE finance_cases SET status='refunded', refund_reason=$2, promise_coded=$3 WHERE id=$1`, [c.id, reason, promise]);
  await audit(p.organizationId, p.membershipId, c.id, 'refund_reason', null, reason, promise ? 'refund tied to a sales promise' : 'refund');
  await note(p.organizationId, c.lead_id, p.membershipId, `Refunded: ${reason.replace(/_/g, ' ')}${promise ? ' (tied to a sales promise)' : ''}.`);
  revalidatePath('/finance'); revalidatePath(`/leads/${c.lead_id}`); to(c.lead_id, 'Refund recorded.');
}

export async function assignFinanceOwner(formData: FormData) {
  const { p, c } = await load(formData);
  const who = String(formData.get('owner') ?? '');
  await pool.query(`UPDATE finance_cases SET finance_owner_id=$2, assigned_at=now() WHERE id=$1`, [c.id, isUuid(who) ? who : null]);
  await audit(p.organizationId, p.membershipId, c.id, 'finance_owner', c.finance_owner_id, who || null, 'reassigned');
  revalidatePath('/finance'); to(c.lead_id, 'Owner changed.');
}
