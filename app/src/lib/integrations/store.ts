/**
 * Reading and writing integration credentials.
 *
 * The rule this file exists to enforce: decrypted secrets never leave the server.
 * `loadForAdmin` returns hints only, so an admin can see that a token is stored and
 * what its last four characters are, without the value ever reaching the browser.
 * `credentialsFor` returns the real thing and is only called from the worker and
 * from server actions that make an outbound request.
 */
import { pool } from '@/db/client';
import { decryptSecret, encryptSecret, hint } from './crypto';
import { PROVIDER_BY_KEY, type Provider } from './catalogue';

export interface IntegrationRow {
  id: string;
  provider: string;
  name: string | null;
  enabled: boolean;
  config: Record<string, string>;
  status: string;
  lastTestedAt: Date | null;
  lastError: string | null;
  /** field key → masked hint. Never the value. */
  secretHints: Record<string, string>;
  updatedAt: Date;
}

export async function loadForAdmin(organizationId: string): Promise<Map<string, IntegrationRow>> {
  const { rows } = await pool.query(
    `SELECT id, provider, name, enabled, config, secrets, status,
            last_tested_at AS "lastTestedAt", last_error AS "lastError", updated_at AS "updatedAt"
       FROM integrations WHERE organization_id = $1`,
    [organizationId],
  );
  const out = new Map<string, IntegrationRow>();
  for (const r of rows) {
    const secrets = (r.secrets ?? {}) as Record<string, string>;
    out.set(r.provider, {
      id: r.id, provider: r.provider, name: r.name, enabled: r.enabled,
      config: (r.config ?? {}) as Record<string, string>,
      status: r.status, lastTestedAt: r.lastTestedAt, lastError: r.lastError, updatedAt: r.updatedAt,
      secretHints: Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, hint(v)])),
    });
  }
  return out;
}

export interface Credentials {
  provider: Provider;
  enabled: boolean;
  config: Record<string, string>;
  secrets: Record<string, string>;
  /** Config and decrypted secrets merged — what a send actually needs. */
  all: Record<string, string>;
}

/** Decrypted credentials for one provider. Server-side callers only. */
export async function credentialsFor(
  organizationId: string, providerKey: string, opts: { requireEnabled?: boolean } = {},
): Promise<Credentials | null> {
  const provider = PROVIDER_BY_KEY.get(providerKey);
  if (!provider) return null;
  const r = (await pool.query(
    `SELECT enabled, config, secrets FROM integrations WHERE organization_id=$1 AND provider=$2`,
    [organizationId, providerKey],
  )).rows[0];
  if (!r) return null;
  if (opts.requireEnabled !== false && !r.enabled) return null;

  const config = (r.config ?? {}) as Record<string, string>;
  const secrets: Record<string, string> = {};
  for (const [k, v] of Object.entries((r.secrets ?? {}) as Record<string, string>)) {
    const plain = decryptSecret(v);
    if (plain !== null) secrets[k] = plain;
  }
  return { provider, enabled: r.enabled, config, secrets, all: { ...config, ...secrets } };
}

/** The first enabled, fully configured provider that serves a job kind. */
export async function credentialsForJob(organizationId: string, jobKind: string): Promise<Credentials | null> {
  const { providersFor } = await import('./catalogue');
  for (const p of providersFor(jobKind)) {
    const c = await credentialsFor(organizationId, p.key);
    if (c && isComplete(c)) return c;
  }
  return null;
}

/** Every required field present — the difference between "saved" and "usable". */
export function isComplete(c: Credentials): boolean {
  return c.provider.fields
    .filter((f) => f.required)
    .every((f) => (c.all[f.key] ?? '').trim().length > 0);
}

export function missingFields(provider: Provider, config: Record<string, string>, secretKeys: string[]): string[] {
  return provider.fields
    .filter((f) => f.required)
    .filter((f) => (f.type === 'secret' ? !secretKeys.includes(f.key) : !(config[f.key] ?? '').trim()))
    .map((f) => f.label);
}

export { encryptSecret };
