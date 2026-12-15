'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireLeadAccess } from '@/lib/auth/guard';
import { sendMessage } from '@/lib/messaging/outbound';

/**
 * Replying from the inbox.
 *
 * This used to carry its own copy of the governance checks and its own enqueue. It
 * now goes through the one outbound path, so a rule added there — the merge check,
 * the length limit, the audited override — applies here without anyone remembering
 * to copy it across. That duplication is exactly how the product we replaced ended
 * up with caps on one channel and not the others.
 */
export async function replyOnWhatsapp(formData: FormData) {
  const leadId = String(formData.get('leadId') ?? '');
  const { p } = await requireLeadAccess('lead.contact', leadId);

  const r = await sendMessage({
    organizationId: p.organizationId,
    leadId,
    channel: 'whatsapp',
    body: String(formData.get('body') ?? ''),
    actorId: p.membershipId,
    override: formData.get('override') === 'on',
  });

  if (!r.ok) redirect(`/inbox?error=${encodeURIComponent(r.message)}&lead=${leadId}`);

  revalidatePath('/inbox');
  revalidatePath(`/leads/${leadId}`);
}
