/**
 * Follow-ups: a promise to contact a lead at a time.
 *
 * What the product this replaced got wrong, and what each function here does about it:
 *  - Rescheduling overwrote the date, so "kicking the backlog forward" was invisible
 *    (two counsellors showed 71–83% of their follow-ups rescheduled and nothing counted
 *    it). A reschedule here is a new row linked to the old one, with a reason and a count.
 *  - The lead's next-follow-up date emptied itself once the date passed, so open leads
 *    showed a date on only 52–84% of rows. `next_follow_up_at` is recomputed from the
 *    follow-ups themselves and never cleared by the clock.
 *  - Nothing recorded who made a follow-up or who finished it, or who owned the lead
 *    when it fell due — which is what an "incomplete follow-ups reassigned" dispute needs.
 */
import { pool } from '@/db/client';

interface Q { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> }

export async function syncNextFollowUp(leadId: string, db: Q = pool): Promise<void> {
  await db.query(
    `UPDATE leads SET next_follow_up_at = (
        SELECT min(due_at) FROM followups WHERE lead_id=$1 AND status IN ('pending','missed'))
      WHERE id=$1`, [leadId]);
}

export async function createFollowup(i: {
  organizationId: string; leadId: string; dueAt: Date; message?: string | null;
  assigneeId: string | null; createdById?: string | null; createdVia?: string;
}): Promise<string> {
  const id = (await pool.query(
    `INSERT INTO followups (organization_id, lead_id, assignee_id, due_at, message, status, created_by_id, created_via)
     VALUES ($1,$2,$3,$4,$5,'pending',$6,$7) RETURNING id`,
    [i.organizationId, i.leadId, i.assigneeId, i.dueAt, i.message ?? null, i.createdById ?? null, i.createdVia ?? 'ui'])).rows[0].id as string;
  await syncNextFollowUp(i.leadId);
  return id;
}

export async function completeFollowupRow(i: { organizationId: string; id: string; completedById: string | null }) {
  const r = await pool.query(
    `UPDATE followups SET status='completed', completed_at=now(), completed_by_id=$3
      WHERE id=$1 AND organization_id=$2 AND status IN ('pending','missed') RETURNING lead_id, assignee_id, due_at`,
    [i.id, i.organizationId, i.completedById]);
  if (r.rows[0]) await syncNextFollowUp(r.rows[0].lead_id);
  return r.rows[0] ?? null;
}

export const RESCHEDULE_REASONS = [
  'lead_asked_later', 'not_reachable', 'owner_busy', 'waiting_on_documents', 'waiting_on_payment', 'other',
] as const;

/** Move a follow-up. The old row stays, marked rescheduled, and the new one points back at it. */
export async function rescheduleFollowup(i: {
  organizationId: string; id: string; newDue: Date; reason: string; byId: string | null;
}): Promise<{ id: string; count: number } | null> {
  const old = (await pool.query(
    `SELECT * FROM followups WHERE id=$1 AND organization_id=$2 AND status IN ('pending','missed')`,
    [i.id, i.organizationId])).rows[0];
  if (!old) return null;
  const count = Number(old.reschedule_count) + 1;
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`UPDATE followups SET status='rescheduled', reason=$2 WHERE id=$1`, [i.id, i.reason]);
    const n = (await c.query(
      `INSERT INTO followups (organization_id, lead_id, assignee_id, due_at, message, status,
                              created_by_id, rescheduled_from_id, reschedule_count, reason, created_via)
       VALUES ($1,$2,$3,$4,$5,'pending',$6,$7,$8,$9,'ui') RETURNING id`,
      [i.organizationId, old.lead_id, old.assignee_id, i.newDue, old.message, i.byId, i.id, count, i.reason])).rows[0];
    await syncNextFollowUp(old.lead_id, c);
    await c.query('COMMIT');
    return { id: n.id, count };
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

/**
 * Whether a person may schedule a follow-up for this moment. A date in the past is an instantly overdue task (the previous CRM's own form
 * disables past dates), and a date years away is a typo that hides the lead from every "due soon" view. System automations do not
 * pass through this: they may legitimately schedule "now".
 */
export function followupDateProblem(due: Date | null | undefined, now: Date = new Date()): string | null {
  if (!due) return null;
  if (Number.isNaN(due.getTime())) return 'That follow-up date is not valid.';
  if (due.getTime() < now.getTime() - 5 * 60_000) return 'A follow-up cannot be set in the past.';
  if (due.getTime() > now.getTime() + 2 * 365 * 86_400_000) return 'A follow-up cannot be more than two years ahead.';
  return null;
}
