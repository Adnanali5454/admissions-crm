'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { cleanColumns } from '@/lib/leads/columns';
import { ensureFieldColumns } from '@/lib/leads/field-columns';

const back = (formData: FormData, notice?: string) => {
  const raw = String(formData.get('back') ?? '/leads');
  const to = raw.startsWith('/leads') ? raw : '/leads';
  redirect(notice ? `${to}${to.includes('?') ? '&' : '?'}viewError=${encodeURIComponent(notice)}` : to);
};

/** Save this person's columns, in the order submitted. Keys are checked against the registry; nothing else is stored. */
export async function saveColumns(formData: FormData) {
  const p = await requirePermission('lead.view');
  await ensureFieldColumns(p.organizationId);
  const keys = cleanColumns(formData.getAll('col').map(String));
  await pool.query(
    `INSERT INTO list_column_prefs (membership_id, entity, columns) VALUES ($1,'lead',$2)
     ON CONFLICT (membership_id, entity) DO UPDATE SET columns=EXCLUDED.columns, updated_at=now()`,
    [p.membershipId, keys]);
  revalidatePath('/leads');
  back(formData);
}

export async function resetColumns(formData: FormData) {
  const p = await requirePermission('lead.view');
  await pool.query(`DELETE FROM list_column_prefs WHERE membership_id=$1 AND entity='lead'`, [p.membershipId]);
  revalidatePath('/leads');
  back(formData);
}
