/**
 * Finance cases: what happens after a lead registers.
 *
 * In the product this replaced, the hand-off lived in a team chat and a spreadsheet: a
 * counsellor posted the registration, a coordinator assigned it by hand (sometimes late),
 * and drops and refunds were tracked in monthly sheets. A case here is opened by the
 * payment itself, assigned to the next finance owner in turn, and carries the loan
 * attempts, the drop reason and the refund reason as fields rather than as email.
 */
import { pool } from '@/db/client';

export const FINANCE_STATUSES = ['pending', 'documents_requested', 'nbfc_in_progress', 'approved', 'rejected_try_next', 'done', 'drop', 'refunded'] as const;
export const DROP_REASONS = ['family_said_no', 'loan_rejected', 'credit_default', 'found_job', 'changed_mind', 'other'] as const;
export const REFUND_REASONS = ['promise_not_met', 'personal', 'duplicate_payment', 'other'] as const;

export async function openFinanceCase(organizationId: string, leadId: string): Promise<string | null> {
  const existing = (await pool.query(`SELECT id FROM finance_cases WHERE lead_id=$1`, [leadId])).rows[0];
  if (existing) return existing.id;
  // Next finance owner in turn: the active member of a finance role with the fewest open cases.
  const owner = (await pool.query(
    `SELECT m.id FROM user_org_memberships m
       JOIN roles r ON r.id = m.role_id
       LEFT JOIN finance_cases c ON c.finance_owner_id = m.id AND c.status NOT IN ('done','drop','refunded')
      WHERE m.organization_id=$1 AND m.state='active' AND m.assignment_state='active' AND r.name IN ('Finance','Loan Team')
      GROUP BY m.id ORDER BY count(c.id), m.joined_at LIMIT 1`, [organizationId])).rows[0];
  const row = (await pool.query(
    `INSERT INTO finance_cases (organization_id, lead_id, finance_owner_id, assigned_at)
     VALUES ($1,$2,$3, CASE WHEN $3::uuid IS NULL THEN NULL ELSE now() END) ON CONFLICT (lead_id) DO NOTHING RETURNING id`,
    [organizationId, leadId, owner?.id ?? null])).rows[0];
  if (!row) return null;
  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({
    organizationId, leadId, type: 'note_added', actorKind: 'system', origin: 'system_schedule',
    body: owner ? 'Finance case opened and assigned.' : 'Finance case opened — no finance owner is available to assign.',
  });
  if (owner) {
    const { notify } = await import('@/lib/notifications/notify');
    await notify({ organizationId, membershipId: owner.id, kind: 'lead_assigned', title: 'A finance case was assigned to you', link: `/leads/${leadId}?tab=finance` });
  }
  return row.id;
}
