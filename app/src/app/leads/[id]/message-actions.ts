'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireLeadAccess } from '@/lib/auth/guard';
import { sendMessage, CHANNEL_LABEL, type Channel } from '@/lib/messaging/outbound';

/**
 * Sending from a lead record.
 *
 * The counsellor sees the merged message before it goes, edits it if they want, and
 * sends what is on the screen. The preview is produced by the same merge the send
 * uses rather than an approximation of it, so "what you saw" and "what went out"
 * cannot differ — which is the only version of a preview worth having.
 */
export async function sendFromLead(formData: FormData) {
  const leadId = String(formData.get('leadId') ?? '');
  const { p } = await requireLeadAccess('lead.contact', leadId);
  const channel = String(formData.get('channel') ?? '') as Channel;
  const back = (q: string) => `/leads/${leadId}?tab=messages&ch=${channel}&${q}`;

  if (!CHANNEL_LABEL[channel]) redirect(back(`error=${encodeURIComponent('Pick a channel.')}`));

  const r = await sendMessage({
    organizationId: p.organizationId,
    leadId,
    channel,
    body: String(formData.get('body') ?? ''),
    subject: channel === 'email' ? String(formData.get('subject') ?? '') || null : null,
    // The template is recorded on the job for reporting, but the text that goes out is
    // the text on the screen: a counsellor who edited the merge gets what they edited.
    templateId: null,
    actorId: p.membershipId,
    override: formData.get('override') === 'on',
    reason: String(formData.get('templateName') ?? '') || null,
  });

  if (!r.ok) {
    redirect(back(`error=${encodeURIComponent(r.message)}${r.overridable ? '&canOverride=1' : ''}`));
  }

  revalidatePath(`/leads/${leadId}`);
  revalidatePath('/communications');
  redirect(back(`ok=${encodeURIComponent(`${CHANNEL_LABEL[channel]} message queued for sending.`)}`));
}
