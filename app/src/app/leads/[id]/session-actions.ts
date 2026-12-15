'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireLeadAccess } from '@/lib/auth/guard';
import { pool } from '@/db/client';

const back = (id: string, m: string, bad = false): never => redirect(`/leads/${id}?tab=sessions&${bad ? 'error' : 'ok'}=${encodeURIComponent(m)}`);

export async function bookSession(formData: FormData) {
  const leadId = String(formData.get('leadId'));
  const { p } = await requireLeadAccess('session.book', leadId);
  const at = new Date(String(formData.get('scheduled_at')));
  if (Number.isNaN(at.getTime()) || at.getTime() < Date.now() - 60_000) back(leadId, 'Pick a time in the future.', true);
  const lead = (await pool.query(`SELECT first_name, reference FROM leads WHERE id=$1`, [leadId])).rows[0];
  let url: string | null = String(formData.get('meeting_url') ?? '').trim() || null;
  let note = '';
  if (!url) {
    try {
      const { createMeeting } = await import('@/lib/sessions/meetings');
      const m = await createMeeting(p.organizationId, `Counselling — ${lead.first_name ?? lead.reference}`, at);
      if (m) { url = m.url; note = ` (${m.provider.replace('_', ' ')} link created)`; }
      else note = ' (no meeting provider connected; add a link by hand)';
    } catch (e) { note = ` (link not created: ${(e as Error).message})`; }
  }
  await pool.query(
    `INSERT INTO session_bookings (organization_id, lead_id, host_id, scheduled_at, meeting_url, recording_consent_logged) VALUES ($1,$2,$3,$4,$5,$6)`,
    [p.organizationId, leadId, p.membershipId, at, url, formData.get('recording_consent') === 'on']);
  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({ organizationId: p.organizationId, leadId, type: 'meeting', actorId: p.membershipId, body: `Counselling session booked for ${at.toISOString()}${note}.`, payload: { url } });
  const { createFollowup } = await import('@/lib/followups/engine');
  await createFollowup({ organizationId: p.organizationId, leadId, dueAt: at, message: 'Counselling session', assigneeId: p.membershipId, createdById: p.membershipId });
  revalidatePath(`/leads/${leadId}`); back(leadId, `Session booked${note}.`);
}

export async function recordOutcome(formData: FormData) {
  const leadId = String(formData.get('leadId'));
  const { p } = await requireLeadAccess('session.book', leadId);
  const id = String(formData.get('id'));
  const status = ['held', 'no_show', 'cancelled'].includes(String(formData.get('status'))) ? String(formData.get('status')) : 'held';
  await pool.query(`UPDATE session_bookings SET status=$3, outcome=$4, recording_ref=nullif($5,'') WHERE id=$1 AND organization_id=$2 AND lead_id=$6`,
    [id, p.organizationId, status, String(formData.get('outcome') ?? '').trim() || null, String(formData.get('recording_ref') ?? '').trim(), leadId]);
  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({ organizationId: p.organizationId, leadId, type: 'meeting', actorId: p.membershipId, body: `Session ${status.replace('_', ' ')}.` });
  revalidatePath(`/leads/${leadId}`); back(leadId, 'Outcome recorded.');
}
