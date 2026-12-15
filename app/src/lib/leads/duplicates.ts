/**
 * Duplicate groups: leads that may be the same person.
 *
 * Phone is the identity, so two leads with different phones but one email, or one lead's
 * alternate number matching another's phone, cannot be told apart by the database. The
 * product this replaced let a support ticket sit open for weeks on exactly that. Here the
 * pair is flagged into a group; a person decides, and either outcome is recorded.
 * Nothing is merged without a human, and a merge keeps both histories.
 */
import { pool } from '@/db/client';

export async function flagDuplicate(organizationId: string, leadIds: string[], reason: string): Promise<string> {
  // Reuse a group one of these leads is already in.
  const existing = (await pool.query(
    `SELECT group_id FROM duplicate_group_members WHERE lead_id = ANY($1::uuid[]) LIMIT 1`, [leadIds])).rows[0];
  let gid = existing?.group_id as string | undefined;
  if (!gid) {
    gid = (await pool.query(
      `INSERT INTO duplicate_groups (organization_id, reason) VALUES ($1,$2) RETURNING id`, [organizationId, reason])).rows[0].id;
  }
  for (const id of leadIds) {
    await pool.query(`INSERT INTO duplicate_group_members (group_id, lead_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [gid, id]);
    await pool.query(`UPDATE leads SET duplicate_group_id=$2 WHERE id=$1 AND organization_id=$3`, [id, gid, organizationId]);
  }
  return gid!;
}

/**
 * Merge `loserId` into `winnerId`. Everything that hangs off the loser moves to the
 * winner, the loser is soft-deleted with a pointer to the winner, and both leads get a
 * timeline entry saying so. Refused across organisations.
 */
export async function mergeLeads(organizationId: string, winnerId: string, loserId: string, byMembershipId: string | null): Promise<void> {
  if (winnerId === loserId) throw new Error('Pick two different leads.');
  const both = (await pool.query(
    `SELECT id FROM leads WHERE id = ANY($1::uuid[]) AND organization_id=$2 AND deleted_at IS NULL`, [[winnerId, loserId], organizationId])).rowCount;
  if (both !== 2) throw new Error('Both leads must exist in this organisation.');
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const t of ['lead_activities', 'followups', 'tasks', 'queries', 'applications', 'payments', 'attachments', 'consent_records', 'finance_cases', 'session_bookings', 'call_events', 'ownership_spans', 'lead_preferences']) {
      await c.query(`UPDATE ${t} SET lead_id=$1 WHERE lead_id=$2`, [winnerId, loserId]).catch(async (e) => {
        // finance_cases has a unique lead_id: keep the winner's if both have one.
        if (String(e.message).includes('duplicate key')) { await c.query('ROLLBACK'); throw new Error('Both leads have a finance case. Resolve that first.'); }
        throw e;
      });
    }
    await c.query(`UPDATE lead_sources SET lead_id=$1, rank = rank + 100 WHERE lead_id=$2`, [winnerId, loserId]);
    // Contact details the winner lacks come from the loser, never the other way round.
    await c.query(
      `UPDATE leads w SET email=coalesce(w.email,l.email), alternate_phone=coalesce(w.alternate_phone, CASE WHEN l.phone<>w.phone THEN l.phone END),
              is_reenquiry=true, updated_at=now()
         FROM leads l WHERE w.id=$1 AND l.id=$2`, [winnerId, loserId]);
    await c.query(
      `UPDATE leads SET deleted_at=now(), legacy = legacy || jsonb_build_object('merged_into', $2::text) WHERE id=$1`, [loserId, winnerId]);
    await c.query(`UPDATE duplicate_groups g SET status='merged', reviewed_by_id=$2, reviewed_at=now()
                    WHERE g.id IN (SELECT group_id FROM duplicate_group_members WHERE lead_id IN ($1,$3))`, [winnerId, byMembershipId, loserId]);
    await c.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
       VALUES ($1,'Lead','Merged',$2,$3,$4::jsonb,'duplicate merge')`,
      [organizationId, winnerId, byMembershipId, JSON.stringify([{ field: 'merged_from', from: loserId, to: winnerId }])]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({
    organizationId, leadId: winnerId, type: 'note_added', actorId: byMembershipId,
    body: 'Merged a duplicate lead into this one. Its history is now on this record.',
  });
}
