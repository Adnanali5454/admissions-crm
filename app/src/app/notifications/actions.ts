'use server';
import { revalidatePath } from 'next/cache';
import { requirePrincipal } from '@/lib/auth/guard';
import { pool } from '@/db/client';

export async function markRead(formData: FormData) {
  const p = await requirePrincipal();
  const id = String(formData.get('id') ?? '');
  await pool.query(
    id === 'all'
      ? `UPDATE notifications SET read_at=now() WHERE membership_id=$1 AND read_at IS NULL`
      : `UPDATE notifications SET read_at=now() WHERE membership_id=$1 AND id=$2 AND read_at IS NULL`,
    id === 'all' ? [p.membershipId] : [p.membershipId, id]);
  revalidatePath('/notifications');
}

export async function savePrefs(formData: FormData) {
  const p = await requirePrincipal();
  for (const kind of ['followup_missed', 'sla_breached', 'lead_assigned', 'approval', 'consent_withdrawn', 'call_outcome_due', 'report_ready']) {
    await pool.query(
      `INSERT INTO notification_prefs (membership_id, kind, in_app, push) VALUES ($1,$2,$3,$4)
       ON CONFLICT (membership_id, kind) DO UPDATE SET in_app=EXCLUDED.in_app, push=EXCLUDED.push`,
      [p.membershipId, kind, formData.get(`app_${kind}`) === 'on', formData.get(`push_${kind}`) === 'on']);
  }
  revalidatePath('/notifications');
}
