'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { newKey, sha256 } from '@/lib/auth/apikey';
import { encryptSecret } from '@/lib/integrations/crypto';
import { assertPublicUrl } from '@/lib/webhooks/outbound';
import { randomBytes } from 'node:crypto';

const BASE = '/admin/access';
const bad = (m: string): never => redirect(`${BASE}?error=${encodeURIComponent(m)}`);
const ok = (m: string): never => redirect(`${BASE}?ok=${encodeURIComponent(m)}`);

/** A secret is shown once. It travels in a short-lived HttpOnly cookie, never in a URL. */
async function showOnce(label: string, value: string) {
  (await cookies()).set('show_once', JSON.stringify({ label, value }), { httpOnly: true, maxAge: 60, path: '/admin/access', sameSite: 'strict' });
}

export async function createApiKey(formData: FormData) {
  const p = await requirePermission('intake.manage');
  const name = String(formData.get('name') ?? '').trim();
  if (!name) bad('Name the key after what will use it.');
  const scopes = formData.getAll('scopes').map(String).filter((s) => ['leads:read', 'leads:write', 'leads:pii'].includes(s));
  if (!scopes.length) bad('Pick at least one scope.');
  const days = Number(formData.get('days') ?? 0);
  const k = newKey('bk');
  await pool.query(
    `INSERT INTO api_keys (organization_id, name, prefix, key_hash, scopes, created_by_id, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $7 > 0 THEN now() + ($7 || ' days')::interval END)`,
    [p.organizationId, name, k.prefix, k.hash, scopes, p.membershipId, days]);
  await pool.query(`INSERT INTO audit_log (organization_id, category, action, actor_id, changes, reason) VALUES ($1,'API key','Created',$2,'[]'::jsonb,$3)`, [p.organizationId, p.membershipId, `key "${name}" created`]);
  await showOnce(`API key "${name}"`, k.key);
  revalidatePath(BASE); ok('Key created. Copy it now — it is not shown again.');
}

export async function revokeApiKey(formData: FormData) {
  const p = await requirePermission('intake.manage');
  await pool.query(`UPDATE api_keys SET revoked_at=now() WHERE id=$1 AND organization_id=$2`, [String(formData.get('id')), p.organizationId]);
  await pool.query(`INSERT INTO audit_log (organization_id, category, action, actor_id, changes, reason) VALUES ($1,'API key','Revoked',$2,'[]'::jsonb,'key revoked')`, [p.organizationId, p.membershipId]);
  revalidatePath(BASE); ok('Key revoked.');
}

export async function createIntakeSource(formData: FormData) {
  const p = await requirePermission('intake.manage');
  const name = String(formData.get('name') ?? '').trim();
  const slug = String(formData.get('slug') ?? '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40);
  if (!name || !slug) bad('A source needs a name and a slug.');
  const cap = Number(formData.get('daily_cap') ?? 0) || null;
  const k = newKey('is');
  try {
    await pool.query(
      `INSERT INTO intake_sources (organization_id, name, slug, key_hash, key_prefix, channel_group_id, default_medium, default_campaign, daily_cap, journey)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [p.organizationId, name, slug, k.hash, k.prefix, String(formData.get('channel_group_id') ?? '') || null,
        String(formData.get('default_medium') ?? '').trim() || null, String(formData.get('default_campaign') ?? '').trim() || null,
        cap, formData.get('journey') === 'raw' ? 'raw' : 'lead']);
  } catch { bad(`The slug "${slug}" is already used.`); }
  await showOnce(`Key for intake source "${name}" (POST /api/intake/${slug}, header x-api-key)`, k.key);
  revalidatePath(BASE); ok('Source created. Copy its key now.');
}

export async function rotateIntakeKey(formData: FormData) {
  const p = await requirePermission('intake.manage');
  const id = String(formData.get('id'));
  const k = newKey('is');
  const r = await pool.query(`UPDATE intake_sources SET key_hash=$3, key_prefix=$4 WHERE id=$1 AND organization_id=$2 RETURNING name`, [id, p.organizationId, k.hash, k.prefix]);
  if (!r.rowCount) bad('Unknown source.');
  await pool.query(`INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason) VALUES ($1,'Intake','Updated',$2,$3,'[]'::jsonb,'intake key regenerated')`, [p.organizationId, id, p.membershipId]);
  await showOnce(`New key for "${r.rows[0].name}"`, k.key);
  revalidatePath(BASE); ok('Key regenerated. The old one no longer works.');
}

export async function toggleIntakeSource(formData: FormData) {
  const p = await requirePermission('intake.manage');
  await pool.query(`UPDATE intake_sources SET active = NOT active WHERE id=$1 AND organization_id=$2`, [String(formData.get('id')), p.organizationId]);
  revalidatePath(BASE); ok('Updated.');
}

export async function createWebhook(formData: FormData) {
  const p = await requirePermission('webhook.manage');
  const name = String(formData.get('name') ?? '').trim();
  const url = String(formData.get('url') ?? '').trim();
  if (!name) bad('Name the webhook.');
  try { assertPublicUrl(url); } catch (e) { bad(`URL refused: ${(e as Error).message}`); }
  const events = formData.getAll('events').map(String);
  if (!events.length) bad('Pick at least one event.');
  let fieldMap: Record<string, string> = {};
  const raw = String(formData.get('field_map') ?? '').trim();
  if (raw) { try { fieldMap = JSON.parse(raw); } catch { bad('The field map must be JSON like {"first_name":"name"}.'); } }
  const secret = randomBytes(24).toString('base64url');
  await pool.query(
    `INSERT INTO webhook_subscriptions (organization_id, name, url, secret, events, rate_per_second, field_map)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
    [p.organizationId, name, url, encryptSecret(secret), events, Math.max(1, Number(formData.get('rate') ?? 1) || 1), JSON.stringify(fieldMap)]);
  await showOnce(`Signing secret for webhook "${name}"`, secret);
  revalidatePath(BASE); ok('Webhook created. Copy the signing secret now.');
}

export async function toggleWebhook(formData: FormData) {
  const p = await requirePermission('webhook.manage');
  await pool.query(`UPDATE webhook_subscriptions SET active = NOT active WHERE id=$1 AND organization_id=$2`, [String(formData.get('id')), p.organizationId]);
  revalidatePath(BASE); ok('Updated.');
}

export async function redeliver(formData: FormData) {
  const p = await requirePermission('webhook.manage');
  await pool.query(`UPDATE webhook_deliveries SET state='queued', attempts=0, next_attempt_at=now() WHERE id=$1 AND organization_id=$2`, [String(formData.get('id')), p.organizationId]);
  revalidatePath(BASE); ok('Queued again.');
}

export async function grantAccess(formData: FormData) {
  const p = await requirePermission('support.grant');
  const memberId = String(formData.get('membership_id') ?? '');
  const kind = formData.get('kind') === 'external_partner' ? 'external_partner' : 'vendor_support';
  const hours = Math.max(1, Math.min(kind === 'vendor_support' ? 24 : 24 * 90, Number(formData.get('hours') ?? 4) || 4));
  const m = (await pool.query(`SELECT id FROM user_org_memberships WHERE id=$1 AND organization_id=$2`, [memberId, p.organizationId])).rows[0];
  if (!m) bad('Pick a member.');
  await pool.query(
    `INSERT INTO access_grants (organization_id, membership_id, kind, granted_by_id, expires_at) VALUES ($1,$2,$3,$4, now() + ($5 || ' hours')::interval)`,
    [p.organizationId, memberId, kind, p.membershipId, String(hours)]);
  await pool.query(`UPDATE user_org_memberships SET state='active', expires_at = now() + ($2 || ' hours')::interval WHERE id=$1`, [memberId, String(hours)]);
  await pool.query(`INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason) VALUES ($1,'Access','Granted',$2,$3,'[]'::jsonb,$4)`, [p.organizationId, memberId, p.membershipId, `${kind} access for ${hours}h`]);
  revalidatePath(BASE); ok(`Access granted for ${hours} hours; it ends on its own.`);
}

export async function revokeAccess(formData: FormData) {
  const p = await requirePermission('support.grant');
  const g = (await pool.query(`UPDATE access_grants SET revoked_at=now() WHERE id=$1 AND organization_id=$2 RETURNING membership_id`, [String(formData.get('id')), p.organizationId])).rows[0];
  if (g) await pool.query(`UPDATE user_org_memberships SET state='suspended', expires_at=now() WHERE id=$1`, [g.membership_id]);
  revalidatePath(BASE); ok('Access revoked.');
}

export async function saveGroup(formData: FormData) {
  const p = await requirePermission('group.manage');
  const name = String(formData.get('name') ?? '').trim();
  if (!name) bad('Name the group.');
  await pool.query(
    `INSERT INTO groups (organization_id, name, parent_id, head_id, vertical) VALUES ($1,$2,$3,$4,$5)`,
    [p.organizationId, name, String(formData.get('parent_id') ?? '') || null, String(formData.get('head_id') ?? '') || null, String(formData.get('vertical') ?? '').trim() || null]);
  revalidatePath(BASE); ok('Group added.');
}

export async function assignGroup(formData: FormData) {
  const p = await requirePermission('group.manage');
  await pool.query(`UPDATE user_org_memberships SET group_id=$3 WHERE id=$1 AND organization_id=$2`,
    [String(formData.get('membership_id')), p.organizationId, String(formData.get('group_id') ?? '') || null]);
  revalidatePath(BASE); ok('Member moved.');
}
