'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireLeadAccess } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { isDisposition, dispositionMeta } from '@/lib/telephony/dispositions';

/** Give a provider-logged call (IVR, click-to-call, app sync) its outcome. */
export async function setCallEventDisposition(formData: FormData) {
  const leadId = String(formData.get('leadId'));
  const { p } = await requireLeadAccess('lead.contact', leadId);
  const id = String(formData.get('callEventId'));
  const disp = String(formData.get('disposition') ?? '');
  const back = `/leads/${leadId}?tab=calls`;
  if (!isDisposition(disp)) redirect(`${back}&blocked=${encodeURIComponent('Choose what the call achieved.')}`);
  const meta = dispositionMeta(disp)!;
  const nextRaw = String(formData.get('nextFollowUp') ?? '');
  const next = nextRaw ? new Date(nextRaw) : null;
  if ('needsFollowUp' in meta && meta.needsFollowUp && (!next || Number.isNaN(next.getTime()))) {
    redirect(`${back}&blocked=${encodeURIComponent('A callback request needs a date and time.')}`);
  }

  let followupId: string | null = null;
  if (next && !Number.isNaN(next.getTime())) {
    followupId = (await pool.query(
      `INSERT INTO followups (organization_id, lead_id, assignee_id, due_at, message, status, created_by_id, created_via)
       VALUES ($1,$2,$3,$4,$5,'pending',$6,'ui') RETURNING id`,
      [p.organizationId, leadId, p.membershipId, next, `After call: ${meta.label}`, p.membershipId])).rows[0].id;
    await pool.query(
      `UPDATE leads SET next_follow_up_at = (SELECT min(due_at) FROM followups WHERE lead_id=$1 AND status='pending') WHERE id=$1`,
      [leadId]);
  }
  const done = await pool.query(
    `UPDATE call_events SET disposition=$3, disposition_at=now(), disposition_by_id=$4, followup_id=$5
      WHERE id=$1 AND organization_id=$2 AND lead_id=$6 AND disposition IS NULL`,
    [id, p.organizationId, disp, p.membershipId, followupId, leadId]);
  if (done.rowCount && 'withdrawsCalling' in meta && meta.withdrawsCalling) {
    const { recordConsent } = await import('@/lib/consent/ledger');
    await recordConsent({
      organizationId: p.organizationId, leadId, purposes: ['calling'], status: 'withdrawn',
      channel: 'call_verbal', recordedById: p.membershipId, evidenceRef: `call_event:${id}`,
    });
  }
  const { recordActivity } = await import('@/lib/activity/record');
  if (done.rowCount) {
    await recordActivity({
      organizationId: p.organizationId, leadId, type: 'note_added', actorId: p.membershipId,
      body: `Call outcome recorded: ${meta.label}.`, callDisposition: disp,
    });
  }
  revalidatePath(`/leads/${leadId}`);
  redirect(back);
}
