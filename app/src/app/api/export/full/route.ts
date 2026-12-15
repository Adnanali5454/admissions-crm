import { requirePermission } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { csvResponse } from '@/lib/export/csv';

export const dynamic = 'force-dynamic';

/**
 * GET /api/export/full?id= — the one export that is not capped: leads with contact details,
 * available only against an approved request (approved by someone other than the requester),
 * to the requester, for 24 hours after approval, once. Logged with the address it went to.
 */
export async function GET(req: Request) {
  const p = await requirePermission('export.full');
  const id = new URL(req.url).searchParams.get('id') ?? '';
  const r = (await pool.query(
    `SELECT id, membership_id, approved_by_id, filter FROM export_log
      WHERE id=$1 AND organization_id=$2 AND entity='FULL EXPORT REQUEST'`, [id, p.organizationId])).rows[0];
  if (!r || r.membership_id !== p.membershipId) return Response.json({ error: 'Not your request.' }, { status: 403 });
  if (!r.approved_by_id || r.filter?.status !== 'approved') return Response.json({ error: 'Not approved yet.' }, { status: 403 });
  const approvedAt = (await pool.query(
    `SELECT at FROM audit_log WHERE entity_id=$1 AND action='Approved' ORDER BY occurred_at DESC LIMIT 1`.replace('at FROM', 'occurred_at AS at FROM'), [id])).rows[0]?.at;
  if (!approvedAt || Date.now() - new Date(approvedAt).getTime() > 24 * 3_600_000) return Response.json({ error: 'The approval has expired. Ask again.' }, { status: 410 });
  const rows = (await pool.query(
    `SELECT l.reference, l.first_name, l.last_name, l.email, l.phone, l.alternate_phone, st.name AS stage, ss.name AS sub_stage,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS owner, l.creation_source, l.is_reenquiry, l.created_at
       FROM leads l LEFT JOIN stages st ON st.id=l.stage_id LEFT JOIN sub_stages ss ON ss.id=l.sub_stage_id
       LEFT JOIN user_org_memberships m ON m.id=l.assignee_id LEFT JOIN users u ON u.id=m.user_id
      WHERE l.organization_id=$1 AND l.deleted_at IS NULL ORDER BY l.created_at`, [p.organizationId])).rows;
  await pool.query(`UPDATE export_log SET filter = filter || '{"status":"downloaded"}'::jsonb, row_count=$2 WHERE id=$1`, [id, rows.length]);
  await pool.query(`INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason, ip) VALUES ($1,'Export','Exported',$2,$3,'[]'::jsonb,$4,$5)`,
    [p.organizationId, id, p.membershipId, `FULL export: ${rows.length} leads`, req.headers.get('x-forwarded-for')?.split(',')[0] ?? null]);
  const mark = `Full export for ${p.firstName} ${new Date().toISOString()}`;
  return csvResponse('crm-full-export',
    ['Watermark', 'Reference', 'First name', 'Last name', 'Email', 'Phone', 'Alternate phone', 'Stage', 'Sub-stage', 'Owner', 'Created via', 'Re-enquiry', 'Created'],
    rows.map((x) => [mark, x.reference, x.first_name, x.last_name, x.email, x.phone, x.alternate_phone, x.stage, x.sub_stage, x.owner, x.creation_source, x.is_reenquiry, x.created_at]));
}
