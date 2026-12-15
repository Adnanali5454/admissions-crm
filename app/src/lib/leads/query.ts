import { pool } from '@/db/client';
import { pageNum } from '@/lib/paging';
import { buildCatalogue, compileToSql, type ConditionSet, type FieldDescriptor } from '@/lib/conditions';
import type { Principal } from '@/lib/auth/session';
import { teamMembersSql } from '@/lib/auth/team';
import { extraSelect, sortExprFor } from '@/lib/leads/columns';

/**
 * The one place leads are queried from.
 *
 * Data scope is applied here, server side, from the principal's role — never
 * inferred from a query parameter. The product we replaced exposed an "own vs
 * team" toggle in the UI; scope belongs in the query, not in a switch the client
 * is trusted to set.
 */

export interface LeadRow {
  id: string; reference: string;
  firstName: string | null; lastName: string | null;
  email: string | null; phone: string | null;
  stageName: string | null; stageColor: string | null; subStageName: string | null;
  assigneeName: string | null;
  sourceName: string | null; mediumName: string | null;
  engagement: number | null; fit: number | null; band: string | null;
  nextFollowUpAt: Date | null; lastContactAt: Date | null; contactsLast24h: number | null;
  /** The lead's sub-stage forbids outbound contact. Carried on the row so the
   *  list can refuse a call the same way the record does, rather than offering
   *  a button that dials someone the policy says to leave alone. */
  contactSuppressed: boolean;
  createdAt: Date; updatedAt: Date;
  /** Values of the extra columns the caller asked for, by column key. */
  extra: Record<string, unknown>;
}

export interface LeadQueryOptions {
  /** Non-core column keys to select (see lib/leads/columns). */
  extraColumns?: string[];
  conditions?: ConditionSet | null;
  search?: string;
  page?: number;
  pageSize?: number;
  /** Raise the page ceiling. Only the CSV export does this. */
  maxPageSize?: number;
  /** Restrict to an explicit set of leads — a ticked selection, not a filter. */
  ids?: string[];
  sortKey?: string;
  sortDir?: 'asc' | 'desc';
}

const SORTABLE: Record<string, string> = {
  created_at: 'l.created_at',
  updated_at: 'l.updated_at',
  first_name: 'l.first_name',
  reference: 'l.reference',
  'score.engagement': 's.engagement',
  'counters.next_follow_up_at': 'c.next_follow_up_at',
  'counters.contacts_last_24h': 'c.contacts_last_24h',
  'counters.outgoing_unanswered': 'c.outgoing_unanswered',
};

export async function queryLeads(
  principal: Principal,
  opts: LeadQueryOptions = {},
  catalogue?: Map<string, FieldDescriptor>,
): Promise<{ rows: LeadRow[]; total: number }> {
  const cat = catalogue ?? buildCatalogue();
  const page = pageNum(opts.page);
  // 200 is the interactive ceiling; an export asks for more deliberately.
  const pageSize = Math.min(opts.maxPageSize ?? 200, Math.max(1, opts.pageSize ?? 25));

  const where: string[] = [];
  const params: unknown[] = [];
  const bind = (v: unknown) => { params.push(v); return `$${params.length}`; };

  where.push(`l.organization_id = ${bind(principal.organizationId)}`);
  where.push('l.deleted_at IS NULL');

  if (principal.scope === 'own') {
    where.push(`l.assignee_id = ${bind(principal.membershipId)}`);
  } else if (principal.scope === 'team') {
    const me = bind(principal.membershipId);
    where.push(`(l.assignee_id = ${me} OR l.assignee_id IN ${teamMembersSql(me)})`);
  }

  // An explicit selection still passes through the scope clause above, so a tampered
  // id in the list narrows the result rather than widening it.
  if (opts.ids) where.push(`l.id = ANY(${bind(opts.ids)}::uuid[])`);

  if (opts.search && opts.search.trim()) {
    // No name, number or address is longer than this; an unbounded pattern only makes the scan slower (5,000 characters took 2.4 s).
    const q = `%${opts.search.trim().slice(0, 100).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const p = bind(q);
    where.push(`(l.first_name ILIKE ${p} OR l.last_name ILIKE ${p} OR l.email ILIKE ${p} OR l.phone ILIKE ${p} OR l.reference ILIKE ${p})`);
  }

  if (opts.conditions && opts.conditions.any && opts.conditions.any.length) {
    const compiled = compileToSql(opts.conditions, cat, params.length + 1);
    if (compiled.sql !== 'TRUE') {
      where.push(compiled.sql);
      for (const p of compiled.params) params.push(p);
    }
  }

  const from = `
    FROM leads l
    LEFT JOIN lead_counters c ON c.lead_id = l.id
    LEFT JOIN lead_scores   s ON s.lead_id = l.id
    LEFT JOIN stages     st ON st.id = l.stage_id
    LEFT JOIN sub_stages ss ON ss.id = l.sub_stage_id
    LEFT JOIN user_org_memberships m ON m.id = l.assignee_id
    LEFT JOIN users u ON u.id = m.user_id
    LEFT JOIN sources src ON src.id = l.primary_source_id
    LEFT JOIN mediums med ON med.id = l.primary_medium_id
    WHERE ${where.join(' AND ')}`;

  const countParams = [...params];
  const extras = extraSelect(opts.extraColumns ?? []);
  const orderCol = SORTABLE[opts.sortKey ?? 'updated_at'] ?? sortExprFor(opts.sortKey ?? '') ?? 'l.updated_at';
  const orderDir = opts.sortDir === 'asc' ? 'ASC' : 'DESC';

  const rowsQ = `
    SELECT l.id, l.reference, l.first_name, l.last_name, l.email, l.phone,
           st.name AS stage_name, st.color AS stage_color, ss.name AS sub_stage_name,
           coalesce(ss.suppresses_contact, false) AS contact_suppressed,
           NULLIF(trim(concat(u.first_name, ' ', coalesce(u.last_name, ''))), '') AS assignee_name,
           src.name AS source_name, med.name AS medium_name,
           s.engagement, s.fit, s.band,
           c.next_follow_up_at, c.last_contact_at, c.contacts_last_24h,
           l.created_at, l.updated_at${extras ? ', ' + extras : ''}
    ${from}
    ORDER BY ${orderCol} ${orderDir} NULLS LAST
    LIMIT ${bind(pageSize)} OFFSET ${bind((page - 1) * pageSize)}`;

  const [rowsRes, countRes] = await Promise.all([
    pool.query(rowsQ, params),
    pool.query(`SELECT count(*)::int AS n ${from}`, countParams),
  ]);

  return {
    total: countRes.rows[0] ? Number(countRes.rows[0].n) : 0,
    rows: rowsRes.rows.map((r: Record<string, unknown>) => ({
      id: r.id as string, reference: r.reference as string,
      firstName: r.first_name as string | null, lastName: r.last_name as string | null,
      email: r.email as string | null, phone: r.phone as string | null,
      stageName: r.stage_name as string | null, stageColor: r.stage_color as string | null,
      subStageName: r.sub_stage_name as string | null,
      contactSuppressed: r.contact_suppressed === true,
      assigneeName: r.assignee_name as string | null,
      sourceName: r.source_name as string | null, mediumName: r.medium_name as string | null,
      engagement: r.engagement as number | null, fit: r.fit as number | null, band: r.band as string | null,
      nextFollowUpAt: r.next_follow_up_at as Date | null,
      lastContactAt: r.last_contact_at as Date | null,
      contactsLast24h: r.contacts_last_24h as number | null,
      createdAt: r.created_at as Date, updatedAt: r.updated_at as Date,
      extra: Object.fromEntries(Object.entries(r).filter(([k]) => k.startsWith('x_')).map(([k, v]) => [k.slice(2), v])),
    })),
  };
}

/**
 * Every id that matches a filter, for "select all N matching leads". It goes through queryLeads, so the principal's scope and the same
 * condition engine apply, and it stops at `limit` so a mistake cannot select the whole database into one request.
 */
export async function queryLeadIds(
  principal: Principal,
  opts: Omit<LeadQueryOptions, 'page' | 'pageSize' | 'extraColumns'> = {},
  catalogue?: Map<string, FieldDescriptor>,
  limit = 10_000,
): Promise<{ ids: string[]; total: number }> {
  const ids: string[] = [];
  let total = 0;
  const step = 200;
  for (let page = 1; ids.length < limit; page++) {
    const { rows, total: t } = await queryLeads(principal, { ...opts, page, pageSize: step }, catalogue);
    total = t;
    for (const r of rows) ids.push(r.id);
    if (rows.length < step) break;
  }
  return { ids: ids.slice(0, limit), total };
}
