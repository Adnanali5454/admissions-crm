'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { randomBytes } from 'node:crypto';
import { requirePermission } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { PROVIDER_BY_KEY } from '@/lib/integrations/catalogue';
import { encryptSecret, credentialsFor, isComplete } from '@/lib/integrations/store';
import { testConnection } from '@/lib/integrations/test';

function back(provider: string, msg: string, kind: 'error' | 'ok' = 'error'): never {
  redirect(`/admin/integrations?open=${provider}&${kind}=${encodeURIComponent(msg)}`);
}

async function audit(orgId: string, actorId: string, provider: string, action: string, changed: string[], reason?: string) {
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, actor_id, changes, reason)
     VALUES ($1,'Integration',$2,$3,$4::jsonb,$5)`,
    // Field NAMES are recorded, never values — an audit log is not a place to leak a token.
    [orgId, action, actorId, JSON.stringify(changed.map((f) => ({ field: f, from: null, to: 'updated' }))),
      reason ?? `${provider} ${action.toLowerCase()}`],
  );
}

export async function saveIntegration(formData: FormData) {
  const p = await requirePermission('config.manage');
  const providerKey = String(formData.get('provider') ?? '');
  const provider = PROVIDER_BY_KEY.get(providerKey);
  if (!provider) back(providerKey, 'Unknown provider.');

  const existing = (await pool.query(
    `SELECT config, secrets FROM integrations WHERE organization_id=$1 AND provider=$2`,
    [p.organizationId, providerKey],
  )).rows[0];

  const config: Record<string, string> = { ...((existing?.config ?? {}) as Record<string, string>) };
  const secrets: Record<string, string> = { ...((existing?.secrets ?? {}) as Record<string, string>) };
  const changed: string[] = [];

  for (const f of provider.fields) {
    const raw = formData.get(f.key);
    if (raw === null) continue;
    const value = String(raw).trim();

    if (f.type === 'secret') {
      // A blank secret field means "leave what is stored alone" — otherwise every save
      // from a form that masks secrets would wipe them.
      if (!value) continue;
      if (value === '__CLEAR__') { delete secrets[f.key]; changed.push(f.key); continue; }
      secrets[f.key] = encryptSecret(value);
      changed.push(f.key);
      continue;
    }

    if (f.type === 'select' && value && f.options && !f.options.includes(value)) {
      back(providerKey, `${f.label} must be one of: ${f.options.join(', ')}.`);
    }
    if (f.type === 'number' && value && !/^\d+$/.test(value)) {
      back(providerKey, `${f.label} must be a number.`);
    }
    if (f.type === 'url' && value && !/^https?:\/\//i.test(value)) {
      back(providerKey, `${f.label} must start with http:// or https://`);
    }
    if (config[f.key] !== value) changed.push(f.key);
    if (value) config[f.key] = value; else delete config[f.key];
  }

  const name = String(formData.get('name') ?? '').trim() || null;

  await pool.query(
    `INSERT INTO integrations (organization_id, provider, name, config, secrets, updated_by_id, updated_at)
     VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6, now())
     ON CONFLICT (organization_id, provider) DO UPDATE
       SET name = EXCLUDED.name, config = EXCLUDED.config, secrets = EXCLUDED.secrets,
           updated_by_id = EXCLUDED.updated_by_id, updated_at = now(),
           status = CASE WHEN integrations.status = 'ok' THEN 'ok' ELSE 'unconfigured' END`,
    [p.organizationId, providerKey, name, JSON.stringify(config), JSON.stringify(secrets), p.membershipId],
  );

  if (changed.length) await audit(p.organizationId, p.membershipId, providerKey, 'Updated', changed);

  // Saving and testing are one motion: nobody wants to save, then remember to test.
  const creds = await credentialsFor(p.organizationId, providerKey, { requireEnabled: false });
  if (creds && isComplete(creds)) {
    const result = await testConnection(creds);
    await pool.query(
      `UPDATE integrations SET status=$3, last_tested_at=now(), last_error=$4
        WHERE organization_id=$1 AND provider=$2`,
      [p.organizationId, providerKey, result.ok ? 'ok' : 'failed', result.ok ? null : result.message],
    );
    revalidatePath('/admin/integrations');
    back(providerKey, result.ok ? `Saved. ${result.message}` : `Saved, but the test failed: ${result.message}`,
      result.ok ? 'ok' : 'error');
  }

  revalidatePath('/admin/integrations');
  back(providerKey, 'Saved. Fill in the remaining required fields to connect it.', 'ok');
}

export async function testIntegration(formData: FormData) {
  const p = await requirePermission('config.manage');
  const providerKey = String(formData.get('provider') ?? '');
  if (!PROVIDER_BY_KEY.has(providerKey)) back(providerKey, 'Unknown provider.');

  const creds = await credentialsFor(p.organizationId, providerKey, { requireEnabled: false });
  if (!creds) back(providerKey, 'Nothing is saved for this provider yet.');
  if (!isComplete(creds)) back(providerKey, 'Some required fields are still empty.');

  const result = await testConnection(creds);
  await pool.query(
    `UPDATE integrations SET status=$3, last_tested_at=now(), last_error=$4
      WHERE organization_id=$1 AND provider=$2`,
    [p.organizationId, providerKey, result.ok ? 'ok' : 'failed', result.ok ? null : result.message],
  );
  revalidatePath('/admin/integrations');
  back(providerKey, result.message, result.ok ? 'ok' : 'error');
}

export async function toggleIntegration(formData: FormData) {
  const p = await requirePermission('config.manage');
  const providerKey = String(formData.get('provider') ?? '');
  if (!PROVIDER_BY_KEY.has(providerKey)) back(providerKey, 'Unknown provider.');

  const creds = await credentialsFor(p.organizationId, providerKey, { requireEnabled: false });
  if (!creds) back(providerKey, 'Save the credentials before switching this on.');

  const row = (await pool.query(
    `UPDATE integrations SET enabled = NOT enabled, updated_at = now(), updated_by_id = $3
      WHERE organization_id=$1 AND provider=$2 RETURNING enabled`,
    [p.organizationId, providerKey, p.membershipId],
  )).rows[0];

  if (row.enabled && !isComplete(creds)) {
    await pool.query(`UPDATE integrations SET enabled = false WHERE organization_id=$1 AND provider=$2`,
      [p.organizationId, providerKey]);
    back(providerKey, 'Cannot switch on until every required field is filled in.');
  }

  await audit(p.organizationId, p.membershipId, providerKey, 'Updated', ['enabled'],
    `${providerKey} ${row.enabled ? 'enabled' : 'disabled'}`);
  revalidatePath('/admin/integrations');
  back(providerKey, row.enabled ? 'Switched on. Queued work for this provider will start sending.' : 'Switched off.', 'ok');
}

export async function disconnectIntegration(formData: FormData) {
  const p = await requirePermission('config.manage');
  const providerKey = String(formData.get('provider') ?? '');
  const confirm = String(formData.get('confirm') ?? '');
  if (confirm !== 'DISCONNECT') back(providerKey, 'Type DISCONNECT to confirm removing the credentials.');

  await pool.query(`DELETE FROM integrations WHERE organization_id=$1 AND provider=$2`,
    [p.organizationId, providerKey]);
  await audit(p.organizationId, p.membershipId, providerKey, 'Deleted', ['credentials'],
    `${providerKey} disconnected and its stored secrets removed`);
  revalidatePath('/admin/integrations');
  back(providerKey, 'Disconnected. The stored secrets have been deleted.', 'ok');
}

/** Generate a signing secret in place, so nobody has to invent one. */
export async function generateSecret(formData: FormData) {
  const p = await requirePermission('config.manage');
  const providerKey = String(formData.get('provider') ?? '');
  const field = String(formData.get('field') ?? '');
  const provider = PROVIDER_BY_KEY.get(providerKey);
  if (!provider || !provider.fields.some((f) => f.key === field && f.type === 'secret')) {
    back(providerKey, 'Unknown field.');
  }
  const value = randomBytes(24).toString('base64url');

  const existing = (await pool.query(
    `SELECT secrets FROM integrations WHERE organization_id=$1 AND provider=$2`,
    [p.organizationId, providerKey],
  )).rows[0];
  const secrets = { ...((existing?.secrets ?? {}) as Record<string, string>), [field]: encryptSecret(value) };

  await pool.query(
    `INSERT INTO integrations (organization_id, provider, secrets, updated_by_id, updated_at)
     VALUES ($1,$2,$3::jsonb,$4, now())
     ON CONFLICT (organization_id, provider) DO UPDATE
       SET secrets = EXCLUDED.secrets, updated_by_id = EXCLUDED.updated_by_id, updated_at = now()`,
    [p.organizationId, providerKey, JSON.stringify(secrets), p.membershipId],
  );
  await audit(p.organizationId, p.membershipId, providerKey, 'Updated', [field], `${field} generated`);
  revalidatePath('/admin/integrations');
  // Shown once, in the banner, because it has to be copied somewhere else to be useful.
  back(providerKey, `Generated. Copy it now — it is not shown again: ${value}`, 'ok');
}
