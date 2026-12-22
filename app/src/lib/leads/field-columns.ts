import { pool } from '@/db/client';
import { LEAD_COLUMNS, COLUMN_BY_KEY, type LeadColumn } from '@/lib/leads/columns';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Fields the list already draws in a column of its own. */
const HAVE = new Set(['first_name', 'last_name', 'email', 'phone', 'alternate_phone']);

/**
 * Every active form field is a column too, as in the previous CRM. Registered once per organization and kept in the shared registry, so the
 * column picker, the saved choices and the query all see the same list. The value comes from the lead's stored data by field id;
 * the id is checked to be a UUID before it is written into the expression.
 */
export async function ensureFieldColumns(organizationId: string): Promise<void> {
  if (LEAD_COLUMNS.some((c) => c.orgId === organizationId)) return;
  const rows = (await pool.query(
    `SELECT id, key, label FROM fields WHERE organization_id=$1 AND active ORDER BY label`, [organizationId])).rows as { id: string; key: string; label: string }[];
  for (const f of rows) {
    if (HAVE.has(f.key) || !UUID.test(f.id)) continue;
    const col: LeadColumn = {
      key: `f_${f.id}`, label: f.label, group: 'Form fields', kind: 'text', orgId: organizationId,
      expr: `NULLIF(l.data->>'${f.id}','')`, sort: `l.data->>'${f.id}'`,
    };
    LEAD_COLUMNS.push(col);
    COLUMN_BY_KEY.set(col.key, col);
  }
}

/** The columns one organization may choose from. */
export function columnsFor(organizationId: string): LeadColumn[] {
  return LEAD_COLUMNS.filter((c) => !c.orgId || c.orgId === organizationId);
}
