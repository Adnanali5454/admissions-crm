import { pool } from '@/db/client';
import { cleanColumns, DEFAULT_COLUMNS } from '@/lib/leads/columns';
import { ensureFieldColumns } from '@/lib/leads/field-columns';

/** The columns this person chose for the lead list, or the standard ones. */
export async function loadColumns(membershipId: string, organizationId: string): Promise<string[]> {
  await ensureFieldColumns(organizationId);
  const r = await pool.query(`SELECT columns FROM list_column_prefs WHERE membership_id=$1 AND entity='lead'`, [membershipId]);
  return r.rows[0] ? cleanColumns(r.rows[0].columns) : [...DEFAULT_COLUMNS];
}
