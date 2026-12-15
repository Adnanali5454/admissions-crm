/**
 * Variables and secrets, resolved as `{{vars.KEY}}`.
 *
 * Two problems this solves. Automation actions and message templates both need
 * configuration values — a support number, a campus address, a webhook token —
 * and without somewhere to put them those values get typed into the workflow
 * itself, which means they end up in every export, every backup and every
 * screenshot of the builder. And a credential pasted into an action's config is
 * a credential nobody can rotate, because nobody can find every copy.
 *
 * So: one namespace, two classes. A variable is stored in the clear and may be
 * printed in a run log. A secret is encrypted with the same AES-256-GCM key that
 * protects integration credentials, is never returned to a screen, and is masked
 * in anything that renders it.
 *
 * The reads are stamped. A value nobody uses looks exactly like a value the
 * whole business depends on until somebody deletes one of them and finds out
 * which it was.
 */
import { pool } from '@/db/client';
import { encryptSecret, decryptSecret } from '@/lib/integrations/crypto';

export interface VarRow {
  id: string;
  key: string;
  description: string | null;
  secret: boolean;
  /** Plain for a variable; never populated for a secret on its way to a screen. */
  value: string;
  /** Last four characters of a secret, so it can be recognised without exposure. */
  hint: string | null;
  lastUsedAt: Date | null;
  updatedAt: Date;
}

/** Upper snake case. It is referenced by name, so it has to be typeable. */
export const KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

export function keyProblem(key: string): string | null {
  if (!key) return 'Give the variable a key.';
  if (!KEY_PATTERN.test(key)) {
    return 'A key is upper snake case — letters, digits and underscores, starting with a letter.';
  }
  return null;
}

/** Everything, for the admin screen. Secret values are replaced by a hint. */
export async function listForAdmin(organizationId: string): Promise<VarRow[]> {
  const rows = (await pool.query(
    `SELECT id, key, description, secret, value, last_used_at, updated_at
       FROM automation_variables WHERE organization_id=$1 ORDER BY secret, key`,
    [organizationId])).rows;
  return rows.map((r) => {
    const isSecret = r.secret === true;
    const plain = isSecret ? decryptSecret(r.value as string) : (r.value as string);
    return {
      id: r.id as string,
      key: r.key as string,
      description: (r.description as string) ?? null,
      secret: isSecret,
      // A secret never leaves this function with its value attached, even to a
      // screen only an administrator can open. There is no reason to read one
      // back — it is written once and used by the engine.
      value: isSecret ? '' : (plain ?? ''),
      hint: isSecret && plain ? `••••${plain.slice(-4)}` : null,
      lastUsedAt: r.last_used_at ? new Date(r.last_used_at as string) : null,
      updatedAt: new Date(r.updated_at as string),
    };
  });
}

/**
 * The resolved map for a render or a workflow run: every key, plain value.
 *
 * This is the only place a secret is decrypted for use, and calling it stamps
 * every key it returns as used.
 */
export async function resolveAll(organizationId: string): Promise<Record<string, string>> {
  const rows = (await pool.query(
    `SELECT id, key, secret, value FROM automation_variables WHERE organization_id=$1`,
    [organizationId])).rows;
  const out: Record<string, string> = {};
  for (const r of rows) {
    const plain = r.secret === true ? decryptSecret(r.value as string) : (r.value as string);
    if (plain !== null) out[r.key as string] = plain;
  }
  return out;
}

/**
 * Stamp the keys a render actually used.
 *
 * Deliberately fire-and-forget and deliberately narrow: only the keys that were
 * referenced, not every key that existed. Failing to record a read must never
 * fail the send that did the reading.
 */
export async function markUsed(organizationId: string, keys: string[]): Promise<void> {
  const wanted = keys.filter((k) => k.startsWith('vars.')).map((k) => k.slice(5));
  if (!wanted.length) return;
  try {
    await pool.query(
      `UPDATE automation_variables SET last_used_at = now()
        WHERE organization_id=$1 AND key = ANY($2::text[])`,
      [organizationId, wanted]);
  } catch { /* a missed timestamp is not worth failing a message over */ }
}

export async function upsert(
  organizationId: string,
  input: { id?: string; key: string; description: string | null; secret: boolean; value: string },
  membershipId: string | null,
): Promise<void> {
  // A secret with a blank value on an edit means "leave it alone", the same
  // convention the integrations screen uses — otherwise saving a description
  // would quietly wipe the credential.
  const keepExisting = input.secret && input.id && input.value === '';
  const stored = input.secret
    ? (keepExisting ? null : encryptSecret(input.value))
    : input.value;

  if (input.id) {
    await pool.query(
      `UPDATE automation_variables
          SET key=$3, description=$4, secret=$5,
              value = CASE WHEN $6::text IS NULL THEN value ELSE $6::text END,
              updated_at = now()
        WHERE id=$1 AND organization_id=$2`,
      [input.id, organizationId, input.key, input.description, input.secret, stored]);
    return;
  }
  await pool.query(
    `INSERT INTO automation_variables (organization_id, key, description, secret, value, created_by_id)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [organizationId, input.key, input.description, input.secret, stored ?? '', membershipId]);
}

export async function remove(organizationId: string, id: string): Promise<string | null> {
  const r = (await pool.query(
    `DELETE FROM automation_variables WHERE id=$1 AND organization_id=$2 RETURNING key`,
    [id, organizationId])).rows[0];
  return (r?.key as string) ?? null;
}
