'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireChildAccess } from '@/lib/auth/guard';
import { pool } from '@/db/client';

/**
 * Working a follow-up from the calendar.
 *
 * The calendar is where someone reviews their day, which makes it the place
 * they most want to tick something off or push it to tomorrow — and until now
 * the only way to do either was to open the lead, find the tab and come back.
 *
 * Both actions go through `requireChildAccess`, so a follow-up belonging to a
 * lead outside the caller's scope cannot be completed by pasting its id, even
 * though it was never rendered for them.
 */

function back(to: string, msg: string, bad = false): never {
  redirect(`${to}${to.includes('?') ? '&' : '?'}${bad ? 'error' : 'ok'}=${encodeURIComponent(msg)}`);
}

export async function completeFollowUp(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const to = String(formData.get('back') ?? '/calendar');
  const { p } = await requireChildAccess('lead.edit', 'followups', id);
  const { completeFollowupRow } = await import('@/lib/followups/engine');
  const done = await completeFollowupRow({ organizationId: p.organizationId, id, completedById: p.membershipId });
  if (done) {
    const { recordActivity } = await import('@/lib/activity/record');
    await recordActivity({ organizationId: p.organizationId, leadId: done.lead_id, type: 'followup_completed', actorId: p.membershipId });
  }
  revalidatePath('/calendar');
  back(to, done ? 'Follow-up marked done.' : 'That follow-up was already done.');
}

/**
 * Push a follow-up. Not a silent edit: the old row is kept, marked rescheduled, and the
 * new one carries a count and a reason, so "backlog-kicking" is something a manager can see.
 */
export async function snoozeFollowUp(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const to = String(formData.get('back') ?? '/calendar');
  const days = Math.min(30, Math.max(1, Number(formData.get('days') ?? 1) || 1));
  const reason = String(formData.get('reason') ?? '') || 'lead_asked_later';
  const { p } = await requireChildAccess('lead.edit', 'followups', id);
  // Pushed from now rather than from the original time: a follow-up that was due
  // last Tuesday and is snoozed "by a day" means tomorrow, not last Wednesday.
  const { rescheduleFollowup } = await import('@/lib/followups/engine');
  const r = await rescheduleFollowup({
    organizationId: p.organizationId, id, newDue: new Date(Date.now() + days * 86_400_000), reason, byId: p.membershipId,
  });
  revalidatePath('/calendar');
  back(to, r
    ? `Pushed to ${days === 1 ? 'tomorrow' : `${days} days from now`} (reschedule ${r.count}).`
    : 'That follow-up is already done.');
}
