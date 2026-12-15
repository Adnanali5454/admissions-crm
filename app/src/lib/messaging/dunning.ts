/**
 * The dunning ladder — what to say to someone who owes money, and when.
 *
 * The product we replaced sent one payment reminder, manually, when a counsellor
 * remembered. `payments.reminders_sent` existed in its schema and was never once
 * incremented. The column is kept here because it is the right marker: it is the
 * ladder's position, it is written only when a message actually goes out, and a
 * payment that settles leaves the ladder by changing status rather than by anyone
 * remembering to stop it.
 *
 * The rungs escalate in tone and in channel. WhatsApp first because it is read;
 * email in the middle because it carries a record; SMS at the end because it
 * arrives even when nothing else does.
 */

export interface DunningRung {
  /** 1-based position. `reminders_sent` holds the number of rungs already sent. */
  step: number;
  /** Days after the due date this rung becomes due. Negative is before it. */
  afterDays: number;
  channel: 'whatsapp' | 'sms' | 'email';
  /** Template key within that channel. A missing template skips the rung, loudly. */
  templateKey: string;
  label: string;
}

export const DUNNING_LADDER: DunningRung[] = [
  { step: 1, afterDays: -2, channel: 'whatsapp', templateKey: 'payment_due_soon', label: 'Courtesy reminder' },
  { step: 2, afterDays: 1, channel: 'whatsapp', templateKey: 'payment_overdue', label: 'Overdue notice' },
  { step: 3, afterDays: 5, channel: 'email', templateKey: 'payment_overdue_email', label: 'In writing' },
  { step: 4, afterDays: 12, channel: 'sms', templateKey: 'payment_final_notice', label: 'Final notice' },
];

export interface DunnablePayment {
  status: string;
  dueAt: Date | string | null;
  remindersSent: number;
}

/**
 * The next rung owed to this payment right now, or null.
 *
 * Exactly one rung at a time: a payment that has been ignored for a month gets the
 * next message in the sequence, not all four at once because the sweep noticed late.
 */
export function nextRung(p: DunnablePayment, now: Date = new Date()): DunningRung | null {
  if (p.status !== 'pending') return null;
  if (!p.dueAt) return null;
  const sent = Number(p.remindersSent ?? 0);
  if (sent >= DUNNING_LADDER.length) return null;

  const rung = DUNNING_LADDER[sent];
  const due = new Date(p.dueAt);
  if (Number.isNaN(due.getTime())) return null;
  const fireAt = new Date(due.getTime() + rung.afterDays * 86_400_000);
  return now >= fireAt ? rung : null;
}

/** Human summary of where a payment sits on the ladder, for the payments screen. */
export function ladderPosition(p: DunnablePayment): string {
  if (p.status !== 'pending') return '—';
  if (!p.dueAt) return 'no due date, not chased';
  const sent = Number(p.remindersSent ?? 0);
  if (sent >= DUNNING_LADDER.length) return `all ${DUNNING_LADDER.length} reminders sent`;
  return sent === 0
    ? `not yet chased · next: ${DUNNING_LADDER[0].label.toLowerCase()}`
    : `${sent} sent · next: ${DUNNING_LADDER[sent].label.toLowerCase()}`;
}
