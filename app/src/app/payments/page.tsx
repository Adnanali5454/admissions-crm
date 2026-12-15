import Link from 'next/link';
import { pageNum } from '@/lib/paging';
import { scopeClause, requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { IconDownload } from '@/components/icons';
import { Flash, DataTable, Stats, Note, Pager, fmtDate, fmtMoney, StatusPill } from '@/components/ui';
import { recordOfflinePayment, markPaymentPaid, applyAdjustment, removeAdjustment } from './actions';
import { compute, type Adjustment, type Line } from '@/lib/fees/adjustments';
import { feeComponentEnum } from '@/db/schema';
import { pool } from '@/db/client';
import { ladderPosition } from '@/lib/messaging/dunning';

export const dynamic = 'force-dynamic';

/** Straight from the schema, so the options can never drift from the database enum. */
const FEE_COMPONENTS = feeComponentEnum.enumValues;

const TABS = ['transactions', 'upcoming', 'links'] as const;

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<{ tab?: string; page?: string; error?: string }> }) {
  const p = await requirePermission('payment.view');
  const sp = await searchParams;
  const canManage = p.permissions.has('payment.manage');
  const tab = (TABS as readonly string[]).includes(sp.tab ?? '') ? sp.tab! : 'transactions';
  // Where an action returns to, so a result lands on the view it came from
  // rather than resetting the tab and the page underneath the reader.
  const backTo = `/payments?tab=${tab}${sp.page ? `&page=${sp.page}` : ''}`;
  const page = pageNum(sp.page);
  const size = 25;

  const params: unknown[] = [p.organizationId];
  const scope = scopeClause(p, 'l', 2);
  if (scope.params.length) params.push(...scope.params);
  let where = `pm.organization_id = $1 AND ${scope.sql}`;
  if (tab === 'upcoming') where += ` AND pm.status = 'pending' AND pm.due_at IS NOT NULL`;
  if (tab === 'links') where += ` AND pm.link_url IS NOT NULL`;

  const rows = (await pool.query(
    `SELECT pm.id, pm.component, pm.amount, pm.currency, pm.status, pm.provider, pm.provider_ref,
            pm.link_url, pm.link_expires_at, pm.due_at, pm.paid_at, pm.reminders_sent,
            pm.created_at, pm.adjustment_ids,
            pm.installment_no, NULLIF(trim(concat(su.first_name,' ',coalesce(su.last_name,''))),'') AS sent_by,
            l.id AS lead_id, l.first_name, l.last_name
       FROM payments pm JOIN leads l ON l.id = pm.lead_id
       LEFT JOIN user_org_memberships sm ON sm.id = pm.created_by_id LEFT JOIN users su ON su.id = sm.user_id
      WHERE ${where}
      ORDER BY coalesce(pm.paid_at, pm.due_at, pm.created_at) DESC
      LIMIT ${size} OFFSET ${(page - 1) * size}`, params)).rows;

  // The adjustments on the fees in view, so each row can show what came off it
  // and what is actually owed. One query for the page rather than one per row.
  const adjIds = [...new Set(rows.flatMap((r) => (r.adjustment_ids as string[]) ?? []))];
  const adjById = new Map<string, Adjustment>(
    adjIds.length
      ? (await pool.query(
          `SELECT * FROM fee_adjustments WHERE organization_id=$1 AND id = ANY($2::uuid[])`,
          [p.organizationId, adjIds])).rows.map((r) => [r.id as string, {
            id: r.id as string, kind: r.kind as string, code: r.code as string | null,
            name: r.name as string, basis: r.basis as string, value: Number(r.value),
            maxCap: r.max_cap === null ? null : Number(r.max_cap),
            appliesToNodeIds: (r.applies_to_node_ids as string[]) ?? [],
            validFrom: null, validTo: null, usageLimitTotal: null,
            usageLimitPerLead: 1, requiresApproval: false,
            stackable: r.stackable === true, active: r.active === true,
          } as Adjustment])
      : []);
  const netOf = (r: Record<string, unknown>) =>
    compute(Number(r.amount), ((r.adjustment_ids as string[]) ?? [])
      .map((id) => adjById.get(id)).filter((a): a is Adjustment => !!a));

  // What may be offered on this screen: live adjustments, newest first.
  const offerable = canManage
    ? (await pool.query(
        `SELECT id, kind, name, code, basis, value FROM fee_adjustments
          WHERE organization_id=$1 AND active
            AND (valid_from IS NULL OR valid_from <= now())
            AND (valid_to IS NULL OR valid_to >= now())
          ORDER BY kind, name`, [p.organizationId])).rows
    : [];

  const total = Number((await pool.query(
    `SELECT count(*)::int AS n FROM payments pm JOIN leads l ON l.id=pm.lead_id WHERE ${where}`, params)).rows[0].n);

  const agg = (await pool.query(
    `SELECT coalesce(sum(pm.amount) FILTER (WHERE pm.status='paid'),0) AS collected,
            coalesce(sum(pm.amount) FILTER (WHERE pm.status='pending'),0) AS outstanding,
            count(*) FILTER (WHERE pm.status='pending' AND pm.due_at < now())::int AS overdue
       FROM payments pm JOIN leads l ON l.id=pm.lead_id
      WHERE pm.organization_id = $1 AND ${scope.sql}`, params.slice(0, 1 + scope.params.length))).rows[0];

  // Candidate payers: leads already in the caller's scope, most recently active first.
  const payers = canManage
    ? (await pool.query(
        `SELECT l.id, l.reference, l.first_name, l.last_name FROM leads l
          WHERE l.organization_id=$1 AND l.deleted_at IS NULL AND ${scope.sql}
          ORDER BY l.updated_at DESC LIMIT 200`,
        [p.organizationId, ...scope.params])).rows
    : [];

  return (
    <Shell active="/payments" title="Payments" principal={p} subtitle={`${total} records`}
      actions={<a className="btn" href="/api/export?entity=payments"><IconDownload size={14} /> Export CSV</a>}>
      <Stats items={[
        { label: 'Collected', value: fmtMoney(agg.collected) },
        { label: 'Outstanding', value: fmtMoney(agg.outstanding) },
        { label: 'Overdue', value: Number(agg.overdue), tone: Number(agg.overdue) ? 'danger' : undefined },
      ]} />
      <div className="views">
        {TABS.map((t) => (
          <Link key={t} href={`/payments?tab=${t}`} className={t === tab ? 'on' : ''}>
            {t === 'links' ? 'Payment links' : t.charAt(0).toUpperCase() + t.slice(1)}
          </Link>
        ))}
      </div>
      <Flash error={sp.error} back="/payments" />
      {Number(agg.overdue) > 0 ? (
        <Note tone="danger">
          {agg.overdue} {Number(agg.overdue) === 1 ? 'payment is' : 'payments are'} past their due date. The dunning ladder runs from the
          automation engine on the <code>payment_failed</code> and installment-due triggers, so a
          fee that goes quiet is chased rather than forgotten.
        </Note>
      ) : null}

      {canManage ? (
        <div className="card" style={{ marginBottom: 12 }}>
          <strong>Record a payment taken offline</strong>
          <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            Cash, bank transfer, anything settled outside the online flow. Without this the
            collected figure on every report is only the online subset.
          </p>
          <form action={recordOfflinePayment} className="bar" style={{ marginTop: 8, marginBottom: 0 }}>
            <select name="leadId" required defaultValue="" aria-label="Payer">
              <option value="">Select a lead…</option>
              {payers.map((l) => (
                <option key={l.id} value={l.id}>
                  {[l.first_name, l.last_name].filter(Boolean).join(' ') || l.reference} · {l.reference}
                </option>
              ))}
            </select>
            <select name="component" defaultValue="course" aria-label="Fee component">
              {FEE_COMPONENTS.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <input type="text" name="amount" aria-label="Amount" placeholder="Amount" required inputMode="decimal" />
            <input type="text" name="provider" aria-label="Payment method" placeholder="Method (cash, NEFT…)" />
            <input type="text" name="providerRef" aria-label="Payment reference" placeholder="Reference" />
            <button className="btn p" type="submit">Record payment</button>
          </form>
        </div>
      ) : null}
      <DataTable
        rows={rows} getKey={(r) => r.id} empty="Nothing in this view."
        columns={[
          { header: 'Payer', cell: (r) => <Link href={`/leads/${r.lead_id}`}>{[r.first_name, r.last_name].filter(Boolean).join(' ')}</Link> },
          { header: 'Component', cell: (r) => r.component + (r.installment_no ? ` #${r.installment_no}` : '') },
          { header: 'Sent by', cell: (r) => r.sent_by ?? '—' },
          // The original, what came off it, and what is actually owed. A fee with
          // no adjustment shows one number; a discounted one shows its working,
          // because "why is this ₹32,000 when the course is ₹40,000" is the
          // question this column exists to answer without a phone call.
          { header: 'Amount', align: 'right', cell: (r) => {
            const c = netOf(r);
            if (!c.lines.length) return fmtMoney(r.amount, r.currency);
            return (
              <span className="feecalc">
                <s className="muted">{fmtMoney(c.original, r.currency)}</s>
                <b>{fmtMoney(c.net, r.currency)}</b>
                <span className="muted">
                  {c.lines.map((l: Line) => l.name).join(' · ')} · −{fmtMoney(c.discount, r.currency)}
                </span>
              </span>
            );
          } },
          { header: 'Status', cell: (r) => <StatusPill status={r.status} /> },
          { header: 'Due', cell: (r) => fmtDate(r.due_at) },
          { header: 'Paid', cell: (r) => fmtDate(r.paid_at) },
          { header: 'Chasing', cell: (r) => (
            <span className={r.status === 'pending' && Number(r.reminders_sent) >= 3 ? 'warn' : 'muted'}>
              {ladderPosition({ status: r.status, dueAt: r.due_at, remindersSent: Number(r.reminders_sent ?? 0) })}
            </span>
          ) },
          { header: 'Reference', cell: (r) => <code>{r.provider_ref ?? '—'}</code> },
          // What has come off this fee, and the control to take it back off. An
          // adjustment that cannot be reversed is one nobody dares apply.
          { header: 'Adjustments', cell: (r) => {
            const ids = (r.adjustment_ids as string[]) ?? [];
            if (!ids.length) return <span className="muted">—</span>;
            return (
              <span className="inline">
                {ids.map((id) => {
                  const a = adjById.get(id);
                  if (!a) return null;
                  return (
                    <span className="chip" key={id} title={a.code ? `Code ${a.code}` : a.kind}>
                      {a.name}
                      {canManage && r.status !== 'paid' ? (
                        <form action={removeAdjustment} style={{ display: 'inline-flex' }}>
                          <input type="hidden" name="paymentId" value={r.id} />
                          <input type="hidden" name="adjustmentId" value={id} />
                          <input type="hidden" name="back" value={backTo} />
                          <button className="chipx" type="submit"
                            aria-label={`Remove ${a.name} from this fee`} title="Remove">×</button>
                        </form>
                      ) : null}
                    </span>
                  );
                })}
              </span>
            );
          } },
          ...(canManage ? [{
            header: '',
            cell: (r: (typeof rows)[number]) => (r.status === 'paid' ? <span className="muted">—</span> : (
              <div className="inline nowrap" style={{ flexWrap: 'nowrap' }}>
                <form action={markPaymentPaid} className="inline nowrap">
                  <input type="hidden" name="id" value={r.id} />
                  <input type="text" name="providerRef" aria-label="Payment reference" placeholder="Ref" style={{ width: 84 }} />
                  <button className="btn sm" type="submit">Mark paid</button>
                </form>
                {/* A coupon arrives as a code the student quotes, or as a
                    scholarship somebody decided. One control takes both. */}
                <form action={applyAdjustment} className="inline nowrap">
                  <input type="hidden" name="paymentId" value={r.id} />
                  <input type="hidden" name="back" value={backTo} />
                  <select name="adjustmentId" defaultValue="" style={{ maxWidth: 150 }}
                    aria-label={`Apply a coupon or scholarship to this ${r.component} fee`}>
                    <option value="">— discount —</option>
                    {offerable.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}{a.code ? ` (${a.code})` : ''} · {a.basis === 'percent' ? `${Number(a.value)}%` : fmtMoney(a.value)}
                      </option>
                    ))}
                  </select>
                  <label className="inline" title="Some adjustments need approval before they can be applied">
                    <input type="checkbox" name="override" />
                    <span className="muted" style={{ fontSize: 'var(--t-xs)' }}>approve</span>
                  </label>
                  <button className="btn sm" type="submit">Apply</button>
                </form>
              </div>
            )),
          }] : []),
          // A link nobody can tell the expiry of is a link somebody sends after it
          // has died. The date was on the record all along and on no screen.
          { header: 'Link', cell: (r) => {
            if (!r.link_url) return <span className="muted">—</span>;
            const dead = r.link_expires_at && new Date(r.link_expires_at as string) < new Date();
            return (
              <span className="nowrap">
                <a href={r.link_url as string} target="_blank" rel="noreferrer">open</a>
                {r.link_expires_at ? (
                  <span className={dead ? 'danger' : 'muted'} style={{ marginLeft: 6, fontSize: 'var(--t-sm)' }}>
                    {dead ? 'expired' : `until ${fmtDate(r.link_expires_at)}`}
                  </span>
                ) : null}
              </span>
            );
          } },
        ]}
      />
      <Pager page={page} pages={Math.ceil(total / size)} href={(n) => `/payments?tab=${tab}&page=${n}`} />
    </Shell>
  );
}
