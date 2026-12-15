'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';

export async function saveTargets(formData: FormData) {
  const p = await requirePermission('target.manage');
  const member = String(formData.get('membership_id') ?? '');
  if (!isUuid(member)) redirect('/targets?error=Pick+a+counsellor');
  for (const metric of ['calls', 'followups', 'meetings', 'applications', 'enrolled']) {
    const v = Math.max(0, Math.trunc(Number(formData.get(metric) ?? 0) || 0));
    if (v === 0) await pool.query(`DELETE FROM counsellor_targets WHERE membership_id=$1 AND metric=$2 AND organization_id=$3`, [member, metric, p.organizationId]);
    else await pool.query(
      `INSERT INTO counsellor_targets (organization_id, membership_id, metric, per_day) VALUES ($1,$2,$3,$4)
       ON CONFLICT (membership_id, metric) DO UPDATE SET per_day=EXCLUDED.per_day`, [p.organizationId, member, metric, v]);
  }
  await pool.query(`INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason) VALUES ($1,'Target','Updated',$2,$3,'[]'::jsonb,'daily targets set')`, [p.organizationId, member, p.membershipId]);
  revalidatePath('/targets');
  redirect('/targets?ok=Targets+saved');
}
