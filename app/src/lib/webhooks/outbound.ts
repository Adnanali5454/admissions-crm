/**
 * Outbound webhooks: tell other systems (the dashboard, the LMS, a partner CRM) what happened.
 *
 * Every delivery is signed — HMAC-SHA256 over `<sent-at>.<idempotency-key>.<body>` — carries an
 * idempotency key (so a retry is recognisable) and a sent-at (so a replay is rejectable), is
 * retried at 10 seconds, 60 seconds and 5 minutes, and is kept in a log with the response, so
 * "did it arrive?" is a lookup rather than a support ticket. The target may never be a private
 * address: a webhook URL is configuration, and configuration must not be able to reach the
 * cloud metadata endpoint.
 */
import { createHmac } from 'node:crypto';
import { pool } from '@/db/client';
import { decryptSecret } from '@/lib/integrations/crypto';

export function assertPublicUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('Not a valid URL.'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Must be http(s).');
  const h = u.hostname.toLowerCase();
  const blocked = h === 'localhost' || h === '::1' || h.endsWith('.localhost') || h.endsWith('.internal') ||
    /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^169\.254\./.test(h) || /^0\./.test(h);
  if (blocked) throw new Error('That address is private.');
  return u;
}

const BACKOFF_SECONDS = [10, 60, 300];

export async function emitEvent(organizationId: string, event: string, leadId: string, extra: Record<string, unknown> = {}): Promise<void> {
  const subs = (await pool.query(
    `SELECT id, field_map FROM webhook_subscriptions WHERE organization_id=$1 AND active AND $2 = ANY(events)`,
    [organizationId, event])).rows;
  if (!subs.length) return;
  const lead = (await pool.query(
    `SELECT l.id, l.reference, l.first_name, l.last_name, l.email, l.phone, l.alternate_phone, l.created_at, l.updated_at,
            l.next_follow_up_at, l.last_touch_at, l.is_reenquiry, l.creation_source,
            st.name AS stage, ss.name AS sub_stage, src.name AS source, md.name AS medium, ch.name AS channel, l.primary_campaign AS campaign,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS counsellor_name
       FROM leads l LEFT JOIN stages st ON st.id=l.stage_id LEFT JOIN sub_stages ss ON ss.id=l.sub_stage_id
       LEFT JOIN sources src ON src.id=l.primary_source_id LEFT JOIN mediums md ON md.id=l.primary_medium_id
       LEFT JOIN channels ch ON ch.id=l.primary_channel_id
       LEFT JOIN user_org_memberships m ON m.id=l.assignee_id LEFT JOIN users u ON u.id=m.user_id
      WHERE l.id=$1 AND l.organization_id=$2`, [leadId, organizationId])).rows[0];
  if (!lead) return;
  for (const s of subs) {
    const map = (s.field_map ?? {}) as Record<string, string>;
    const data = Object.keys(map).length
      ? Object.fromEntries(Object.entries(map).map(([from, to]) => [to, (lead as Record<string, unknown>)[from] ?? null]))
      : lead;
    const key = `${leadId}:${event}:${Date.now()}`;
    await pool.query(
      `INSERT INTO webhook_deliveries (organization_id, subscription_id, event, idempotency_key, request)
       VALUES ($1,$2,$3,$4,$5::jsonb)`,
      [organizationId, s.id, event, key, JSON.stringify({ event, data, ...extra })]);
  }
}

export async function deliverQueued(limit = 25): Promise<number> {
  const due = (await pool.query(
    `SELECT d.*, s.url, s.secret FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id=d.subscription_id
      WHERE d.state='queued' AND d.next_attempt_at <= now() AND s.active ORDER BY d.next_attempt_at LIMIT $1
      FOR UPDATE OF d SKIP LOCKED`, [limit])).rows;
  let ok = 0;
  for (const d of due) {
    const body = JSON.stringify(d.request);
    const sentAt = new Date().toISOString();
    const secret = decryptSecret(d.secret) ?? d.secret;
    const sig = createHmac('sha256', secret).update(`${sentAt}.${d.idempotency_key}.${body}`).digest('hex');
    let status: number | null = null; let text = '';
    try {
      const u = assertPublicUrl(d.url);
      const res = await fetch(u, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5000),
        headers: { 'content-type': 'application/json', 'x-idempotency-key': d.idempotency_key, 'x-sent-at': sentAt, 'x-signature': sig },
        body,
      });
      status = res.status; text = (await res.text()).slice(0, 500);
    } catch (e) { text = String((e as Error).message).slice(0, 300); }
    const attempts = Number(d.attempts) + 1;
    if (status && status >= 200 && status < 300) {
      await pool.query(`UPDATE webhook_deliveries SET state='delivered', status=$2, response=$3, attempts=$4 WHERE id=$1`, [d.id, status, text, attempts]);
      ok++;
    } else if (attempts > BACKOFF_SECONDS.length) {
      await pool.query(`UPDATE webhook_deliveries SET state='failed', status=$2, response=$3, attempts=$4 WHERE id=$1`, [d.id, status, text, attempts]);
    } else {
      await pool.query(
        `UPDATE webhook_deliveries SET status=$2, response=$3, attempts=$4, next_attempt_at = now() + ($5 || ' seconds')::interval WHERE id=$1`,
        [d.id, status, text, attempts, String(BACKOFF_SECONDS[attempts - 1])]);
    }
  }
  return ok;
}
