/**
 * Machine authentication: an API key in a header, never in a URL.
 *
 * The product this replaced put its keys in the query string, so every one of them ended up
 * in an access log, and showed its outbound key in plain text to every admin. Here a key is
 * shown once when it is made, only its SHA-256 is stored, it carries scopes, it can expire
 * and be revoked, and the last time it was used is recorded.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { pool } from '@/db/client';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function newKey(prefix = 'bk'): { key: string; prefix: string; hash: string } {
  const body = randomBytes(24).toString('base64url');
  const key = `${prefix}_${body}`;
  return { key, prefix: key.slice(0, 10), hash: sha256(key) };
}

export function readKey(req: Request): string | null {
  const h = req.headers.get('x-api-key') ?? req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? null;
  return h && h.length > 12 ? h : null;
}

export interface KeyAuth { organizationId: string; keyId: string; scopes: string[] }

export async function authenticateKey(req: Request, scope: string): Promise<KeyAuth | null> {
  const given = readKey(req);
  if (!given) return null;
  const hash = sha256(given);
  const row = (await pool.query(
    `SELECT id, organization_id, scopes, key_hash FROM api_keys
      WHERE key_hash=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`, [hash])).rows[0];
  if (!row) return null;
  const a = Buffer.from(String(row.key_hash)); const b = Buffer.from(hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const scopes = row.scopes as string[];
  if (!scopes.includes(scope) && !scopes.includes('*')) return null;
  await pool.query(`UPDATE api_keys SET last_used_at=now() WHERE id=$1`, [row.id]);
  return { organizationId: row.organization_id, keyId: row.id, scopes };
}
