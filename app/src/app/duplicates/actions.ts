'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { flagDuplicate, mergeLeads } from '@/lib/leads/duplicates';

const back = (m: string, bad = false): never => redirect(`/duplicates?${bad ? 'error' : 'ok'}=${encodeURIComponent(m)}`);

/** Look for leads that share an email or whose alternate number is another lead's phone. Flags them; merges nothing. */
export async function scanDuplicates() {
  const p = await requirePermission('duplicate.manage');
  const org = p.organizationId;
  let found = 0;
  const byEmail = (await pool.query(
    `SELECT lower(email) AS k, array_agg(id) AS ids FROM leads WHERE organization_id=$1 AND deleted_at IS NULL AND email IS NOT NULL AND email <> ''
      GROUP BY lower(email) HAVING count(*) > 1 LIMIT 500`, [org])).rows;
  for (const r of byEmail) { await flagDuplicate(org, r.ids, 'same_email'); found++; }
  const byAlt = (await pool.query(
    `SELECT a.id AS a, b.id AS b FROM leads a JOIN leads b ON b.organization_id=a.organization_id AND b.id <> a.id AND b.deleted_at IS NULL
        AND right(regexp_replace(coalesce(a.alternate_phone,''),'\\D','','g'),10) <> ''
        AND right(regexp_replace(coalesce(a.alternate_phone,''),'\\D','','g'),10) = right(regexp_replace(coalesce(b.phone,''),'\\D','','g'),10)
      WHERE a.organization_id=$1 AND a.deleted_at IS NULL AND a.id < b.id LIMIT 500`, [org])).rows;
  for (const r of byAlt) { await flagDuplicate(org, [r.a, r.b], 'same_alt_phone'); found++; }
  revalidatePath('/duplicates');
  back(found ? `${found} possible duplicate groups flagged for review.` : 'No new duplicates found.');
}

export async function markDifferent(formData: FormData) {
  const p = await requirePermission('duplicate.manage');
  const id = String(formData.get('id'));
  if (!isUuid(id)) back('Unknown group.', true);
  await pool.query(`UPDATE duplicate_groups SET status='confirmed_different', reviewed_by_id=$3, reviewed_at=now() WHERE id=$1 AND organization_id=$2`, [id, p.organizationId, p.membershipId]);
  revalidatePath('/duplicates'); back('Marked as different people. They will not be flagged again.');
}

export async function mergeGroup(formData: FormData) {
  const p = await requirePermission('duplicate.manage');
  const winner = String(formData.get('winner'));
  const loser = String(formData.get('loser'));
  if (!isUuid(winner) || !isUuid(loser)) back('Pick which lead survives.', true);
  try { await mergeLeads(p.organizationId, winner, loser, p.membershipId); } catch (e) { back((e as Error).message, true); }
  revalidatePath('/duplicates'); back('Merged. Both histories are on the surviving lead.');
}
