'use server';
import { isMoney } from '@/lib/money';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireLeadAccess } from '@/lib/auth/guard';
import { pool } from '@/db/client';

const COMPONENTS = ['application', 'registration', 'course', 'installment', 'custom'];
const back = (leadId: string, m: string, bad = false): never =>
  redirect(`/leads/${leadId}?tab=payments&${bad ? 'error' : 'ok'}=${encodeURIComponent(m)}`);

/**
 * Make a payment link, record who made it, and (optionally) send it.
 * The link expires in seven days and the row remembers its sender — the old payment report
 * showed clicked links and no counsellor.
 */
export async function createLink(formData: FormData) {
  const leadId = String(formData.get('leadId'));
  const { p } = await requireLeadAccess('payment.manage', leadId);
  const component = String(formData.get('component') ?? 'registration');
  const amount = String(formData.get('amount') ?? '').trim();
  const description = String(formData.get('description') ?? '').trim() || 'Course fee';
  if (!COMPONENTS.includes(component)) back(leadId, 'Pick a fee component.', true);
  if (!isMoney(amount) || Number(amount) <= 0) back(leadId, 'Amount must be a positive number.', true);
  const lead = (await pool.query(`SELECT first_name, last_name, email, phone FROM leads WHERE id=$1`, [leadId])).rows[0];
  let url: string; let ref: string; let provider = 'gateway';
  try {
    const { createPaymentLink } = await import('@/lib/integrations/send');
    const r = await createPaymentLink(p.organizationId, amount, description, {
      name: [lead.first_name, lead.last_name].filter(Boolean).join(' '), email: lead.email, phone: lead.phone });
    url = r.url; ref = r.ref;
    provider = (await pool.query(`SELECT provider FROM integrations WHERE organization_id=$1 AND provider LIKE 'payments_%' AND enabled ORDER BY updated_at DESC LIMIT 1`, [p.organizationId])).rows[0]?.provider ?? 'gateway';
  } catch (e) {
    back(leadId, `The gateway did not make a link: ${(e as Error).message}`, true);
  }
  const row = (await pool.query(
    `INSERT INTO payments (organization_id, lead_id, component, amount, status, provider, provider_ref, link_url, link_expires_at, created_by_id)
     VALUES ($1,$2,$3::fee_component,$4,'pending',$5,$6,$7, now() + interval '7 days', $8) RETURNING id`,
    [p.organizationId, leadId, component, amount, provider.replace(/^payments_/, ''), ref!, url!, p.membershipId])).rows[0];
  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({
    organizationId: p.organizationId, leadId, type: 'payment', actorId: p.membershipId,
    body: `Payment link sent: ${amount} (${component}), expires in 7 days.`, payload: { paymentId: row.id, link: url! },
  });
  if (formData.get('send') === 'on') {
    const { sendMessage } = await import('@/lib/messaging/outbound');
    const out = await sendMessage({
      organizationId: p.organizationId, leadId, channel: String(formData.get('channel') ?? 'whatsapp') as 'whatsapp' | 'sms' | 'email',
      actorId: p.membershipId, body: `Hi ${lead.first_name ?? ''}, here is your payment link for ${description}: ${url!}\n(valid for 7 days)`, promotional: false,
    });
    if (!out.ok) back(leadId, `Link created, but not sent: ${out.message}`, true);
  }
  revalidatePath(`/leads/${leadId}`); revalidatePath('/payments');
  back(leadId, 'Payment link created.');
}

/** An installment plan: n payments, one due each month from the first due date, each its own row with its own reminders. */
export async function createPlan(formData: FormData) {
  const leadId = String(formData.get('leadId'));
  const { p } = await requireLeadAccess('payment.manage', leadId);
  const total = Number(formData.get('total'));
  const n = Math.trunc(Number(formData.get('count')));
  const first = new Date(String(formData.get('first_due')));
  if (!(total > 0) || !(n >= 2 && n <= 24) || Number.isNaN(first.getTime())) back(leadId, 'Give a total, 2–24 installments and the first due date.', true);
  const plan = (await pool.query(
    `INSERT INTO installment_plans (organization_id, lead_id, total, created_by_id) VALUES ($1,$2,$3,$4) RETURNING id`,
    [p.organizationId, leadId, total.toFixed(2), p.membershipId])).rows[0];
  const each = Math.floor((total / n) * 100) / 100;
  for (let i = 0; i < n; i++) {
    const due = new Date(first); due.setMonth(due.getMonth() + i);
    const amount = i === n - 1 ? (total - each * (n - 1)).toFixed(2) : each.toFixed(2);
    await pool.query(
      `INSERT INTO payments (organization_id, lead_id, component, amount, status, due_at, created_by_id, installment_no, plan_id)
       VALUES ($1,$2,'installment',$3,'pending',$4,$5,$6,$7)`, [p.organizationId, leadId, amount, due, p.membershipId, i + 1, plan.id]);
  }
  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({ organizationId: p.organizationId, leadId, type: 'payment', actorId: p.membershipId, body: `Installment plan created: ${n} × ${each.toFixed(2)} from ${first.toISOString().slice(0, 10)}.` });
  revalidatePath(`/leads/${leadId}`); back(leadId, `Plan created: ${n} installments.`);
}
