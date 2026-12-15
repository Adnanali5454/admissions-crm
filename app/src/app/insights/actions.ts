'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';

export async function scheduleReport(formData: FormData) {
  const p = await requirePermission('report.schedule');
  const rid = String(formData.get('report_id'));
  const recipients = formData.getAll('recipients').map(String).filter(isUuid);
  if (!isUuid(rid) || !recipients.length) redirect('/insights?error=Pick+a+report+and+at+least+one+recipient');
  const sendTime = String(formData.get('send_time') ?? '08:00');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(sendTime)) redirect('/insights?error=Send+time+must+look+like+08:00');
  await pool.query(
    `INSERT INTO report_schedules (organization_id, report_id, frequency, send_time, range_days, recipients, created_by_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [p.organizationId, rid, ['daily', 'weekly', 'monthly'].includes(String(formData.get('frequency'))) ? String(formData.get('frequency')) : 'daily',
      sendTime, Math.max(1, Math.min(365, Number(formData.get('range_days') ?? 7) || 7)), recipients, p.membershipId]);
  revalidatePath('/insights'); redirect('/insights?ok=Scheduled');
}
export async function unschedule(formData: FormData) {
  const p = await requirePermission('report.schedule');
  await pool.query(`DELETE FROM report_schedules WHERE id=$1 AND organization_id=$2`, [String(formData.get('id')), p.organizationId]);
  revalidatePath('/insights'); redirect('/insights?ok=Stopped');
}
