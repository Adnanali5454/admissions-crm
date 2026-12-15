/**
 * In-app notifications: a row per person per thing, read or unread.
 *
 * The product this replaced had a bell with an unread count and browser push, and
 * this build had a bell that only linked to the calendar. Anything that wants a
 * person's attention — a missed follow-up, an SLA breach, a lead assigned to them —
 * writes here, and the header shows the unread count and the list.
 */
import { pool } from '@/db/client';

export type NotificationKind =
  'followup_missed' | 'sla_breached' | 'lead_assigned' | 'approval' | 'consent_withdrawn' | 'system' | 'report_ready' | 'call_outcome_due';

export async function notify(i: {
  organizationId: string; membershipId: string | null; kind: NotificationKind;
  title: string; body?: string | null; link?: string | null;
}): Promise<void> {
  if (!i.membershipId) return;
  const pref = (await pool.query(
    `SELECT in_app FROM notification_prefs WHERE membership_id=$1 AND kind=$2`, [i.membershipId, i.kind])).rows[0];
  if (pref && pref.in_app === false) return;
  await pool.query(
    `INSERT INTO notifications (organization_id, membership_id, kind, title, body, link) VALUES ($1,$2,$3,$4,$5,$6)`,
    [i.organizationId, i.membershipId, i.kind, i.title, i.body ?? null, i.link ?? null]);
}

export async function unreadCount(membershipId: string): Promise<number> {
  return Number((await pool.query(
    `SELECT count(*)::int AS n FROM notifications WHERE membership_id=$1 AND read_at IS NULL`, [membershipId])).rows[0].n);
}
