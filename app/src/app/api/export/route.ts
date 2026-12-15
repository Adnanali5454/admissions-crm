import { requirePermission, scopeClause } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { csvResponse } from '@/lib/export/csv';
import { queryLeads } from '@/lib/leads/query';
import { loadCatalogue, validateConditionSet, type ConditionSet } from '@/lib/conditions';

export const dynamic = 'force-dynamic';

/**
 * GET /api/export?entity=…  — a CSV of whatever the caller can already see.
 *
 * The export runs the same scoped query the screen does, so it can never contain a
 * row the person could not open, and every export is recorded in the audit log with
 * the row count. In the product this replaces, "Lead Bulk Download" was one of
 * eighteen bulk actions and left no trace of who downloaded what.
 */
const ENTITIES = ['leads', 'raw-leads', 'applications', 'payments', 'communications', 'audit', 'queries'] as const;
type Entity = (typeof ENTITIES)[number];

const PERMISSION: Record<Entity, string> = {
  leads: 'lead.export', 'raw-leads': 'lead.export', applications: 'application.view',
  payments: 'payment.view', communications: 'lead.view', audit: 'audit.view', queries: 'lead.view',
};

export async function GET(req: Request) {
  const url = new URL(req.url);
  const entity = (url.searchParams.get('entity') ?? 'leads') as Entity;
  if (!ENTITIES.includes(entity)) {
    return Response.json({ error: `Unknown entity. One of: ${ENTITIES.join(', ')}` }, { status: 400 });
  }
  const p = await requirePermission(PERMISSION[entity]);
  const org = p.organizationId;
  // Call notes are the one exported column that carries what was actually said, so
  // they are withheld unless the caller can already read the audit trail. Export is
  // the easiest way for a conversation to leave the building.
  const full = p.permissions.has('audit.view');

  let headers: string[] = [];
  let rows: unknown[][] = [];

  // A ticked selection from a list screen. Ids that are not uuids are dropped here
  // rather than handed to Postgres, where they would be a 500 instead of an empty
  // export. Shared by every entity so "export what I ticked" means the same thing
  // on each of them.
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const selectedIds = (url.searchParams.get('ids') ?? '')
    .split(',').map((x) => x.trim()).filter((x) => UUID.test(x));

  if (entity === 'leads') {
    const rawConditions = url.searchParams.get('conditions');
    let conditions: ConditionSet | null = null;
    if (rawConditions) {
      try { conditions = JSON.parse(rawConditions) as ConditionSet; } catch {
        return Response.json({ error: 'conditions must be valid JSON' }, { status: 400 });
      }
      const issues = validateConditionSet(conditions, await loadCatalogue(org));
      if (issues.length) return Response.json({ error: 'Invalid conditions', issues }, { status: 400 });
    }
    const result = await queryLeads(p, {
      conditions,
      search: url.searchParams.get('q') ?? undefined,
      ids: selectedIds.length ? selectedIds : undefined,
      page: 1,
      pageSize: 5000,
      maxPageSize: 5000,
    });
    headers = ['Reference', 'First name', 'Last name', 'Email', 'Phone', 'Stage', 'Sub-stage',
      'Owner', 'Source', 'Medium', 'Engagement', 'Band', 'Next follow-up', '24h contacts', 'Created', 'Updated'];
    rows = result.rows.map((l) => [
      l.reference, l.firstName, l.lastName, l.email, l.phone, l.stageName, l.subStageName,
      l.assigneeName, l.sourceName, l.mediumName, l.engagement, l.band,
      l.nextFollowUpAt, l.contactsLast24h, l.createdAt, l.updatedAt,
    ]);
  }

  if (entity === 'raw-leads') {
    const scope = scopeClause(p, 'l', 2);
    const { rows: r } = await pool.query(
      `SELECT l.reference, l.first_name, l.last_name, l.email, l.phone, l.created_at,
              src.name AS source
         FROM leads l
         JOIN journeys j ON j.id = l.journey_id AND j.key = 'raw'
         LEFT JOIN sources src ON src.id = l.primary_source_id
        WHERE l.organization_id = $1 AND l.deleted_at IS NULL AND ${scope.sql}
        ORDER BY l.created_at DESC LIMIT 5000`, [org, ...scope.params]);
    headers = ['Reference', 'First name', 'Last name', 'Email', 'Phone', 'Source', 'Arrived'];
    rows = r.map((x) => [x.reference, x.first_name, x.last_name, x.email, x.phone, x.source, x.created_at]);
  }

  if (entity === 'applications') {
    const scope = scopeClause(p, 'l', 2);
    const { rows: r } = await pool.query(
      `SELECT a.reference, a.status::text AS status, a.current_step_title, a.offer_letter_at,
              a.offer_accepted_at, a.created_at, l.reference AS lead_reference,
              l.first_name, l.last_name, l.email, l.phone
         FROM applications a JOIN leads l ON l.id = a.lead_id
        WHERE a.organization_id = $1 AND ${scope.sql}
        ORDER BY a.created_at DESC LIMIT 5000`, [org, ...scope.params]);
    headers = ['Application', 'Lead', 'First name', 'Last name', 'Email', 'Phone', 'Status', 'Step', 'Offer sent', 'Offer accepted', 'Created'];
    rows = r.map((a) => [a.reference, a.lead_reference, a.first_name, a.last_name, a.email, a.phone,
      a.status, a.current_step_title, a.offer_letter_at, a.offer_accepted_at, a.created_at]);
  }

  if (entity === 'payments') {
    const scope = scopeClause(p, 'l', 2);
    // The finance reconciliation needs the discount alongside the amount, or the
    // sheet says 40,000 where the bank says 32,000 and somebody has to open the CRM
    // lead by lead to find out why.
    const idFilter = selectedIds.length
      ? `AND pm.lead_id = ANY($${2 + scope.params.length}::uuid[])` : '';
    const { rows: r } = await pool.query(
      `SELECT pm.component::text AS component, pm.amount, pm.currency, pm.status::text AS status,
              pm.provider, pm.provider_ref, pm.due_at, pm.paid_at, pm.link_expires_at,
              pm.reminders_sent, pm.created_at,
              l.reference, l.first_name, l.last_name,
              NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS owner,
              (SELECT string_agg(coalesce(fa.code, fa.name), ' + ')
                 FROM fee_adjustments fa
                WHERE fa.id::text = ANY(SELECT jsonb_array_elements_text(pm.adjustment_ids))) AS adjustments,
              coalesce((SELECT sum(r2.discount) FROM fee_adjustment_redemptions r2
                         WHERE r2.payment_id = pm.id AND r2.action = 'applied'), 0) AS discount
         FROM payments pm
         JOIN leads l ON l.id = pm.lead_id
         LEFT JOIN user_org_memberships m ON m.id = l.assignee_id
         LEFT JOIN users u ON u.id = m.user_id
        WHERE pm.organization_id = $1 AND ${scope.sql} ${idFilter}
        ORDER BY coalesce(pm.paid_at, pm.due_at, pm.created_at) DESC LIMIT 5000`,
      selectedIds.length ? [org, ...scope.params, selectedIds] : [org, ...scope.params]);
    headers = ['Lead', 'First name', 'Last name', 'Owner', 'Component', 'Amount', 'Discount',
      'Net', 'Currency', 'Status', 'Adjustments', 'Method', 'Reference', 'Due', 'Paid',
      'Link expires', 'Reminders', 'Created'];
    rows = r.map((x) => [x.reference, x.first_name, x.last_name, x.owner, x.component,
      x.amount, x.discount, (Number(x.amount) - Number(x.discount)).toFixed(2), x.currency,
      x.status, x.adjustments, x.provider, x.provider_ref, x.due_at, x.paid_at,
      x.link_expires_at, x.reminders_sent, x.created_at]);
  }

  if (entity === 'communications') {
    const scope = scopeClause(p, 'l', 2);
    const { rows: r } = await pool.query(
      `SELECT a.occurred_at, a.type::text AS type, a.direction::text AS direction,
              a.call_status::text AS call_status, a.duration_seconds, a.phone_used, a.body,
              l.reference, l.first_name, l.last_name,
              NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS performed_by
         FROM lead_activities a JOIN leads l ON l.id = a.lead_id
         LEFT JOIN user_org_memberships m ON m.id = a.actor_id
         LEFT JOIN users u ON u.id = m.user_id
        WHERE a.organization_id = $1 AND a.type IN ('call','sms','email','whatsapp') AND ${scope.sql}
        ORDER BY a.occurred_at DESC LIMIT 5000`, [org, ...scope.params]);
    headers = ['When', 'Lead', 'First name', 'Last name', 'Channel', 'Direction', 'Outcome',
      'Duration (s)', 'Number', 'Performed by', 'Body'];
    rows = r.map((x) => [x.occurred_at, x.reference, x.first_name, x.last_name, x.type, x.direction,
      x.call_status, x.duration_seconds, x.phone_used, x.performed_by, full ? x.body : '[redacted]']);
  }

  if (entity === 'queries') {
    const scope = scopeClause(p, 'l', 2);
    const { rows: r } = await pool.query(
      `SELECT q.subject, q.category, q.status, q.created_at, q.first_response_at, q.closed_at,
              l.reference, l.first_name, l.last_name
         FROM queries q LEFT JOIN leads l ON l.id = q.lead_id
        WHERE q.organization_id = $1 AND (l.id IS NULL OR ${scope.sql})
        ORDER BY q.created_at DESC LIMIT 5000`, [org, ...scope.params]);
    headers = ['Subject', 'Category', 'Status', 'Lead', 'First name', 'Last name', 'Raised', 'First response', 'Closed'];
    rows = r.map((x) => [x.subject, x.category, x.status, x.reference, x.first_name, x.last_name,
      x.created_at, x.first_response_at, x.closed_at]);
  }

  if (entity === 'audit') {
    const { rows: r } = await pool.query(
      `SELECT a.occurred_at, a.category, a.action, a.entity_id, a.reason, a.changes, a.ip,
              a.device_class, a.actor_kind,
              NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS actor
         FROM audit_log a
         LEFT JOIN user_org_memberships m ON m.id = a.actor_id
         LEFT JOIN users u ON u.id = m.user_id
        WHERE a.organization_id = $1 ORDER BY a.occurred_at DESC LIMIT 5000`, [org]);
    headers = ['When', 'Category', 'Action', 'Entity', 'Actor', 'Actor kind', 'Reason', 'Changes', 'IP', 'Device'];
    rows = r.map((x) => [x.occurred_at, x.category, x.action, x.entity_id, x.actor, x.actor_kind,
      x.reason, JSON.stringify(x.changes ?? []), x.ip, x.device_class]);
  }

  // ── export controls ───────────────────────────────────────────────────────
  // The whole CRM was once exported in a single file by someone with no reason to. So: a cap per
  // export and per person per day (the organisation sets them; the defaults start low), contact
  // details only for people holding pii.export, a watermark on every row, and a log line with
  // the address it came from. A full-database export is a different, approved path.
  const orgSettings = (await pool.query(`SELECT settings FROM organizations WHERE id=$1`, [org])).rows[0]?.settings ?? {};
  const perExport = Number(orgSettings.export_row_cap ?? 1000);
  const perDay = Number(orgSettings.export_row_cap_per_day ?? 5000);
  const fullRights = p.permissions.has('export.full');
  if (!fullRights && rows.length > perExport) {
    return Response.json({
      error: `This export has ${rows.length} rows; the limit is ${perExport} per export. Narrow the filter, or ask for a full export to be approved.`,
    }, { status: 413 });
  }
  const usedToday = Number((await pool.query(
    `SELECT coalesce(sum(row_count),0)::int AS n FROM export_log
      WHERE organization_id=$1 AND membership_id=$2 AND at > now() - interval '24 hours'`,
    [org, p.membershipId])).rows[0].n);
  if (!fullRights && usedToday + rows.length > perDay) {
    return Response.json({ error: `Daily export limit reached (${perDay} rows; ${usedToday} already exported in the last 24 hours).` }, { status: 429 });
  }
  const PII_HEADERS = new Set(['Email', 'Phone', 'Number']);
  const piiCols = headers.map((h, i) => (PII_HEADERS.has(h) ? i : -1)).filter((i) => i >= 0);
  const mayExportPii = p.permissions.has('pii.export');
  if (piiCols.length && !mayExportPii) {
    const { maskPhone, maskEmail } = await import('@/lib/privacy/mask');
    rows = rows.map((r) => r.map((v, i) => (piiCols.includes(i) ? (headers[i] === 'Email' ? maskEmail(String(v ?? '')) : maskPhone(String(v ?? ''))) : v)));
  }
  const who = (await pool.query(
    `SELECT concat(u.first_name,' ',coalesce(u.last_name,'')) AS n FROM user_org_memberships m JOIN users u ON u.id=m.user_id WHERE m.id=$1`,
    [p.membershipId])).rows[0]?.n ?? 'user';
  const mark = `Exported by ${String(who).trim()} ${new Date().toISOString()}`;
  headers = ['Watermark', ...headers];
  rows = rows.map((r) => [mark, ...r]);
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null;
  await pool.query(
    `INSERT INTO export_log (organization_id, membership_id, entity, filter, row_count, includes_pii, ip)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7)`,
    [org, p.membershipId, entity, JSON.stringify(Object.fromEntries(url.searchParams)), rows.length,
      piiCols.length > 0 && mayExportPii, ip]);
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, actor_id, changes, reason, ip)
     VALUES ($1,'Export','Exported',$2,'[]'::jsonb,$3,$4)`,
    [org, p.membershipId, `${entity}: ${rows.length} rows exported as CSV${piiCols.length && !mayExportPii ? ' (contact details masked)' : ''}`, ip],
  );

  return csvResponse(`crm-${entity}-${String(who).trim().replace(/\s+/g, '-').toLowerCase()}`, headers, rows);
}
