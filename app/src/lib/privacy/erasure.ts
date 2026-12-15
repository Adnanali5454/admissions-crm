/**
 * Erasure and retention (DPDP).
 *
 * A request is verified by a person, the data principal is warned 48 hours ahead (the Rules'
 * advance-notice step), and then the personal data is removed while the skeleton — a reference,
 * a stage history and the counts reports are built from — stays so that aggregates do not move.
 * Backups expire the rest on their own schedule; the 30-day backup retention is the outer limit.
 */
import { pool } from '@/db/client';

export async function eraseLead(organizationId: string, leadId: string, byMembershipId: string | null, reason: string): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      `UPDATE leads SET first_name='Erased', last_name=NULL, email=NULL, phone=NULL, alternate_phone=NULL,
              date_of_birth=NULL, data='{}'::jsonb, pii_purged_at=now(), updated_at=now(),
              legacy='{}'::jsonb, external_ids='{}'::jsonb
        WHERE id=$1 AND organization_id=$2`, [leadId, organizationId]);
    // What was said, and to whom, goes; that it happened (type, time, outcome) stays.
    await c.query(`UPDATE lead_activities SET body=NULL, payload='{}'::jsonb, phone_used=NULL WHERE lead_id=$1 AND organization_id=$2`, [leadId, organizationId]);
    await c.query(`UPDATE call_events SET from_number=NULL, to_number=NULL, recording_url=NULL, payload='{}'::jsonb WHERE lead_id=$1 AND organization_id=$2`, [leadId, organizationId]);
    await c.query(`UPDATE followups SET message=NULL WHERE lead_id=$1 AND organization_id=$2`, [leadId, organizationId]);
    await c.query(`UPDATE tasks SET description=NULL WHERE lead_id=$1 AND organization_id=$2`, [leadId, organizationId]);
    await c.query(`DELETE FROM attachments WHERE lead_id=$1 AND organization_id=$2`, [leadId, organizationId]);
    await c.query(`DELETE FROM form_submissions WHERE lead_id=$1 AND organization_id=$2`, [leadId, organizationId]).catch(() => {});
    await c.query(
      `INSERT INTO consent_records (organization_id, lead_id, purpose, status, capture_channel, notice_version, recorded_by_id)
       SELECT $1,$2,p,'withdrawn','call_verbal','erasure',$3 FROM unnest(ARRAY['calling','whatsapp','sms','email_marketing','capi_meta_sharing','nbfc_data_sharing','call_recording','reactivation']) AS p`,
      [organizationId, leadId, byMembershipId]);
    await c.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
       VALUES ($1,'Privacy','Erased',$2,$3,'[]'::jsonb,$4)`, [organizationId, leadId, byMembershipId, reason]);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

/** Advance the erasure queue: warn the verified, erase the warned whose notice has passed. */
export async function sweepErasures(): Promise<number> {
  await pool.query(`UPDATE erasure_requests SET status='warned', warned_at=now(), erase_after=now() + interval '48 hours' WHERE status='verified'`);
  const ready = (await pool.query(
    `SELECT id, organization_id, lead_id FROM erasure_requests WHERE status='warned' AND erase_after <= now() AND lead_id IS NOT NULL`)).rows;
  for (const r of ready) {
    await eraseLead(r.organization_id, r.lead_id, null, 'erasure request');
    await pool.query(`UPDATE erasure_requests SET status='erased', erased_at=now() WHERE id=$1`, [r.id]);
  }
  return ready.length;
}
