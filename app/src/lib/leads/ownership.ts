/**
 * Changing who owns a lead — the one path every reassignment goes through.
 *
 * The product this replaced recorded an owner change as a push with no actor, so
 * "who moved these 130 leads in three minutes?" had no answer, and a counsellor
 * could say their history was wiped on reassignment with nothing to contradict
 * them. Here a change closes the owner's span, opens the next one, stamps who did
 * it and why, and writes the same fact to the lead's timeline. The previous owner
 * stays on the lead and every note, call and follow-up stays with it.
 */
import { pool } from '@/db/client';
import { recordActivity } from '@/lib/activity/record';

export const OWNERSHIP_REASONS = [
  { key: 'new_lead_allocation', label: 'New lead allocation' },
  { key: 'reenquiry_to_last_owner', label: 'Re-enquiry returned to last owner' },
  { key: 'reenquiry_owner_off_duty', label: 'Re-enquiry — owner off duty' },
  { key: 'manager_reshuffle', label: 'Manager reshuffle' },
  { key: 'sla_escalation_repool', label: 'SLA escalation / re-pool' },
  { key: 'leaver', label: 'Owner has left' },
  { key: 'capacity_rebalance', label: 'Capacity rebalance' },
  { key: 'bulk_import', label: 'Import' },
  { key: 'manual', label: 'Other (say why in the note)' },
] as const;
export type OwnershipReason = typeof OWNERSHIP_REASONS[number]['key'];
export const isOwnershipReason = (v: string): v is OwnershipReason =>
  OWNERSHIP_REASONS.some((r) => r.key === v);

export interface ChangeOwnerInput {
  organizationId: string;
  leadId: string;
  toMembershipId: string | null;
  actorId?: string | null;
  actorKind?: 'user' | 'automation' | 'system' | 'import';
  reason: OwnershipReason;
  note?: string | null;
  approverId?: string | null;
  bulkActionId?: string | null;
}

export async function changeOwner(i: ChangeOwnerInput): Promise<{ changed: boolean; from: string | null }> {
  const cur = (await pool.query(
    `SELECT assignee_id FROM leads WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL`,
    [i.leadId, i.organizationId])).rows[0];
  if (!cur) return { changed: false, from: null };
  const from = (cur.assignee_id as string | null) ?? null;
  if (from === i.toMembershipId) return { changed: false, from };

  const open = Number((await pool.query(
    `SELECT count(*)::int AS n FROM followups WHERE lead_id=$1 AND status='pending'`, [i.leadId])).rows[0].n);

  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      `UPDATE leads SET assignee_id=$3, previous_assignee_id=$4, owner_since=now(), updated_at=now()
        WHERE id=$1 AND organization_id=$2`,
      [i.leadId, i.organizationId, i.toMembershipId, from]);
    await c.query(`UPDATE ownership_spans SET to_at=now() WHERE lead_id=$1 AND to_at IS NULL`, [i.leadId]);
    await c.query(
      `INSERT INTO ownership_spans (organization_id, lead_id, owner_id, reason, note, assigned_by_id,
                                    assigned_by_kind, approver_id, bulk_action_id, open_followups_at_change)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [i.organizationId, i.leadId, i.toMembershipId, i.reason, i.note ?? null, i.actorId ?? null,
        i.actorKind ?? 'user', i.approverId ?? null, i.bulkActionId ?? null, open]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }

  await recordActivity({
    organizationId: i.organizationId, leadId: i.leadId, type: 'assigned',
    actorId: i.actorId ?? null,
    actorKind: i.actorKind === 'import' ? 'system' : (i.actorKind ?? 'user'),
    reasonCode: i.reason,
    origin: i.bulkActionId ? 'ui' : undefined,
    bulkActionId: i.bulkActionId ?? null,
    body: i.note ?? null,
    payload: { to: i.toMembershipId, from, reason: i.reason, openFollowups: open },
  });
  if (i.toMembershipId && i.toMembershipId !== i.actorId) {
    const { notify } = await import('@/lib/notifications/notify');
    await notify({
      organizationId: i.organizationId, membershipId: i.toMembershipId, kind: 'lead_assigned',
      title: 'A lead was assigned to you', body: String(i.reason).replace(/_/g, ' '), link: `/leads/${i.leadId}`,
    });
  }
  return { changed: true, from };
}

/** Everything a lead's owner has ever been, newest first. */
export async function ownershipHistory(leadId: string, organizationId: string) {
  return (await pool.query(
    `SELECT s.id, s.from_at, s.to_at, s.reason, s.note, s.assigned_by_kind, s.open_followups_at_change,
            NULLIF(trim(concat(ou.first_name,' ',coalesce(ou.last_name,''))),'') AS owner,
            NULLIF(trim(concat(au.first_name,' ',coalesce(au.last_name,''))),'') AS assigned_by
       FROM ownership_spans s
       LEFT JOIN user_org_memberships om ON om.id = s.owner_id LEFT JOIN users ou ON ou.id = om.user_id
       LEFT JOIN user_org_memberships am ON am.id = s.assigned_by_id LEFT JOIN users au ON au.id = am.user_id
      WHERE s.lead_id=$1 AND s.organization_id=$2
      ORDER BY s.from_at DESC`, [leadId, organizationId])).rows;
}
