/**
 * A gateway told us a payment's outcome. Record it the same way a person marking it would —
 * timeline entry, audit row, automation trigger — and, when it is the registration, open the
 * finance case so the hand-off no longer depends on someone posting it in a chat.
 */
import { pool } from '@/db/client';

export async function settleByRef(
  organizationId: string, providerRef: string, outcome: 'paid' | 'failed' | 'cancelled' | 'refunded', note?: string,
): Promise<{ ok: boolean; reason?: string }> {
  const pay = (await pool.query(
    `SELECT id, lead_id, status::text AS status, amount, component::text AS component FROM payments
      WHERE organization_id=$1 AND provider_ref=$2 ORDER BY created_at DESC LIMIT 1`, [organizationId, providerRef])).rows[0];
  if (!pay) return { ok: false, reason: 'No payment carries that reference.' };
  if (pay.status === outcome) return { ok: true, reason: 'already recorded' }; // gateways retry
  await pool.query(
    `UPDATE payments SET status=$3::payment_status, paid_at = CASE WHEN $3='paid' THEN now() ELSE paid_at END WHERE id=$1 AND organization_id=$2`,
    [pay.id, organizationId, outcome]);
  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({
    organizationId, leadId: pay.lead_id, type: 'payment', actorKind: 'system', origin: 'webhook',
    body: `Gateway reported payment ${outcome}: ${pay.amount}${note ? ` (${note})` : ''}`,
    payload: { paymentId: pay.id, from: pay.status, to: outcome, providerRef },
  });
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_kind, changes, reason)
     VALUES ($1,'Payment','Updated',$2,'system',$3::jsonb,'gateway webhook')`,
    [organizationId, pay.id, JSON.stringify([{ field: 'status', from: pay.status, to: outcome }])]);
  const { dispatch } = await import('@/lib/automation/ports');
  await dispatch({ trigger: outcome === 'paid' ? 'payment_succeeded' : 'payment_failed', organizationId, leadId: pay.lead_id });
  if (outcome === 'paid' && ['registration', 'course', 'application'].includes(pay.component)) {
    const { openFinanceCase } = await import('@/lib/finance/cases');
    await openFinanceCase(organizationId, pay.lead_id);
  }
  return { ok: true };
}
