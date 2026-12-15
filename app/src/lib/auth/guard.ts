import { notFound, redirect } from 'next/navigation';
import { pool } from '@/db/client';
import { currentPrincipal, type Principal } from './session';
import { teamMembersSql } from './team';

/** Every authenticated page starts here. */
export async function requirePrincipal(): Promise<Principal> {
  const p = await currentPrincipal();
  if (!p) redirect('/login');
  return p;
}

export async function requirePermission(permission: string): Promise<Principal> {
  const p = await requirePrincipal();
  if (!p.permissions.has(permission)) redirect('/leads?denied=' + encodeURIComponent(permission));
  return p;
}

/** SQL fragment restricting leads to the principal's scope. */
export function scopeClause(p: Principal, alias = 'l', paramIndex: number): { sql: string; params: unknown[] } {
  // Accessible stages: a finance user sees Payment and Converted only. The ids were validated as
  // UUIDs when the principal was built, so they can be written into the statement as literals —
  // which keeps every caller's parameter numbering unchanged.
  const stageSql = p.stageIds.length
    ? ` AND ${alias}.stage_id IN (${p.stageIds.map((x) => `'${x}'::uuid`).join(',')})` : '';
  if (p.scope === 'own') return { sql: `(${alias}.assignee_id = $${paramIndex}${stageSql})`, params: [p.membershipId] };
  if (p.scope === 'team') {
    return {
      sql: `((${alias}.assignee_id = $${paramIndex} OR ${alias}.assignee_id IN
              ${teamMembersSql(`$${paramIndex}`)})${stageSql})`,
      params: [p.membershipId],
    };
  }
  return { sql: stageSql ? `(TRUE${stageSql})` : 'TRUE', params: [] };
}

/**
 * Resolve a lead the principal is actually allowed to act on.
 *
 * Every mutating action reached a lead by an id taken from a hidden form field.
 * Checking only that the caller is signed in is not enough: the id is client-supplied,
 * so the lead must be re-fetched under the caller's own organization AND record scope
 * before anything is written. A lead outside either boundary must be indistinguishable
 * from one that does not exist, so this returns null rather than explaining the refusal.
 */
export async function leadInScope(
  p: Principal,
  leadId: string,
): Promise<{ id: string; assigneeId: string | null } | null> {
  if (!isUuid(leadId)) return null;
  // $1 is the lead, $2 the organization, so the scope predicate starts at $3.
  const scope = scopeClause(p, 'l', 3);
  const row = (await pool.query(
    `SELECT l.id, l.assignee_id AS "assigneeId" FROM leads l
      WHERE l.id = $1 AND l.organization_id = $2 AND l.deleted_at IS NULL AND ${scope.sql}
      LIMIT 1`,
    [leadId, p.organizationId, ...scope.params],
  )).rows[0];
  if (row) return row;
  // The finance desk works cases for students whose counsellor is someone else, and a
  // case list that links to a record its reader cannot open is a list of dead ends.
  // So a lead with a finance case is reachable by anyone who manages finance.
  if (p.permissions.has('finance.manage')) {
    const fin = (await pool.query(
      `SELECT l.id, l.assignee_id AS "assigneeId" FROM leads l
        WHERE l.id = $1 AND l.organization_id = $2 AND l.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM finance_cases f WHERE f.lead_id = l.id)
        LIMIT 1`, [leadId, p.organizationId])).rows[0];
    if (fin) return fin;
  }
  return null;
}

/**
 * The guard every lead-scoped server action starts with: the caller must hold the
 * permission AND the lead must be inside their organization and record scope.
 */
export async function requireLeadAccess(
  permission: string,
  leadId: string,
): Promise<{ p: Principal; lead: { id: string; assigneeId: string | null } }> {
  const p = await requirePermission(permission);
  const lead = await leadInScope(p, leadId);
  if (!lead) notFound();
  return { p, lead };
}

/**
 * Same idea for a child record addressed by its own id (a follow-up, a task, a query).
 * Returns the row's lead_id so the caller can revalidate and record activity against it.
 */
export async function requireChildAccess(
  permission: string,
  table: 'followups' | 'tasks' | 'queries',
  id: string,
): Promise<{ p: Principal; leadId: string | null }> {
  const p = await requirePermission(permission);
  if (!isUuid(id)) notFound();
  const row = (await pool.query(
    `SELECT lead_id AS "leadId" FROM ${table} WHERE id = $1 AND organization_id = $2 LIMIT 1`,
    [id, p.organizationId],
  )).rows[0];
  if (!row) notFound();
  // A child hanging off a lead inherits that lead's scope; a lead-less one is org-wide.
  if (row.leadId && !(await leadInScope(p, row.leadId))) notFound();
  return { p, leadId: row.leadId ?? null };
}

/** Postgres raises 22P02 on a malformed uuid, which would surface as a 500. */
export function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}
