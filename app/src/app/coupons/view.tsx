/**
 * Coupons & Scholarships — the operational view.
 *
 * The product we replaced carried this as a top-level CRM module, and it belongs
 * there: a counsellor asking "is WELCOME25 still live, and how many are left"
 * should not have to open an administration screen to find out.
 *
 * The part that did not exist anywhere is the redemption ledger below. Until now
 * the only trace of a code being spent was its id inside a payment's adjustment
 * list, which answers what a student owes and nothing else. Discount codes leak —
 * a staff-only code circulating on a forum looks exactly like a popular campaign
 * in a usage count. It only looks different when you can see that four hundred
 * redemptions came from eleven leads no counsellor ever spoke to.
 *
 * So this screen answers three questions and stops: what is live, how much has it
 * cost us, and who has been spending it.
 */
import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Stats, Empty, Chip, DataTable, fmtDateTime, fmtMoney, relative } from '@/components/ui';
import { pool } from '@/db/client';
import { refuse, toAdjustment } from '@/lib/fees/adjustments';


type Tab = 'coupon' | 'scholarship' | 'redemptions';

export async function CouponsView({ searchParams }: {
  searchParams: Promise<{ tab?: string; adj?: string; q?: string }>;
}, base: string) {
  const p = await requirePermission('payment.view');
  const sp = await searchParams;
  const tab: Tab = sp.tab === 'scholarship' ? 'scholarship' : sp.tab === 'redemptions' ? 'redemptions' : 'coupon';
  const canConfigure = p.permissions.has('config.manage');

  /* Usage is counted from the payments that actually carry each adjustment rather
     than from a stored tally. A counter drifts the first time a payment is voided;
     a count cannot. */
  const rows = (await pool.query(
    `SELECT fa.*,
            (SELECT count(*)::int FROM payments pm
              WHERE pm.organization_id = fa.organization_id
                AND pm.adjustment_ids @> to_jsonb(ARRAY[fa.id::text])) AS used_total,
            (SELECT count(DISTINCT lead_id)::int FROM fee_adjustment_redemptions r
              WHERE r.adjustment_id = fa.id AND r.action = 'applied') AS leads,
            (SELECT coalesce(sum(discount),0) FROM fee_adjustment_redemptions r
              WHERE r.adjustment_id = fa.id AND r.action = 'applied') AS given,
            (SELECT max(created_at) FROM fee_adjustment_redemptions r
              WHERE r.adjustment_id = fa.id AND r.action = 'applied') AS last_used
       FROM fee_adjustments fa
      WHERE fa.organization_id = $1
      ORDER BY fa.active DESC, fa.kind, fa.name`,
    [p.organizationId])).rows;

  const coupons = rows.filter((r) => r.kind === 'coupon');
  const scholarships = rows.filter((r) => r.kind !== 'coupon');

  /* One month of redemptions, with the lead and the counsellor resolved. Capped:
     this is an audit view, not an export — the export route is what handles volume. */
  const redemptions = (await pool.query(
    `SELECT r.id, r.created_at, r.code, r.action, r.discount, r.currency,
            r.approval_overridden, r.amount_before, r.amount_after,
            fa.name AS adjustment_name, fa.kind,
            l.id AS lead_id, l.reference,
            NULLIF(trim(concat(l.first_name,' ',coalesce(l.last_name,''))),'') AS lead_name,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS actor,
            r.payment_id
       FROM fee_adjustment_redemptions r
       JOIN fee_adjustments fa ON fa.id = r.adjustment_id
       JOIN leads l ON l.id = r.lead_id
       LEFT JOIN user_org_memberships m ON m.id = r.actor_id
       LEFT JOIN users u ON u.id = m.user_id
      WHERE r.organization_id = $1
        ${sp.adj ? 'AND r.adjustment_id = $2::uuid' : ''}
      ORDER BY r.created_at DESC
      LIMIT 200`,
    sp.adj ? [p.organizationId, sp.adj] : [p.organizationId])).rows;

  const applied = redemptions.filter((r) => r.action === 'applied');
  const removed = redemptions.filter((r) => r.action === 'removed');
  const givenTotal = rows.reduce((n, r) => n + Number(r.given ?? 0), 0);
  const liveCoupons = coupons.filter((c) => c.active).length;

  /* A code that is switched on but that nothing can redeem — expired, exhausted,
     or scoped to a course nobody is applying to — is worse than a switched-off one,
     because the screen says live and the student is told no. Surfacing it here is
     the whole reason for re-running the refusal rules on a list page. */
  const stale = rows.filter((r) => {
    if (!r.active) return false;
    const problem = refuse(toAdjustment(r), {
      amount: Number.MAX_SAFE_INTEGER / 4,
      taxonomyNodeId: null,
      existing: [],
      usedTotal: Number(r.used_total ?? 0),
      usedByLead: 0,
    });
    return !!problem && !/course/i.test(problem);
  });

  const tabHref = (t: Tab) => `${base}?tab=${t}`;

  const list = tab === 'scholarship' ? scholarships : coupons;

  return (
    <Shell active={base} principal={p} title="Coupons & Scholarships"
      subtitle={`${liveCoupons} live coupons · ${scholarships.filter((s) => s.active).length} live scholarships`}
      actions={canConfigure
        ? <Link className="btn primary" href="/admin/fees">Create or edit</Link>
        : undefined}>

      <Stats items={[
        { label: 'Live coupons', value: liveCoupons },
        { label: 'Live scholarships', value: scholarships.filter((s) => s.active).length },
        { label: 'Redemptions', value: applied.length },
        { label: 'Discount given', value: fmtMoney(givenTotal) },
      ]} />

      {stale.length ? (
        <Note tone="warn">
          <strong>{stale.length} switched on but unredeemable.</strong>{' '}
          {stale.map((r) => r.code || r.name).join(', ')} — expired or at their usage limit.
          A student presenting one of these is refused at the payment screen while this list
          still shows them as live. {canConfigure
            ? <>Switch them off under <Link href="/admin/fees">Fees &amp; Discounts</Link>.</>
            : 'Ask an administrator to switch them off.'}
        </Note>
      ) : null}

      {removed.length ? (
        <Note>
          <strong>{removed.length} adjustments were applied and then taken back off.</strong>{' '}
          Removals are kept rather than deleted, so the pattern is visible — a code applied and
          reversed repeatedly against the same lead is worth a question.
        </Note>
      ) : null}

      <div className="views">
        <a href={tabHref('coupon')} className={tab === 'coupon' ? 'on' : ''}>Coupons ({coupons.length})</a>
        <a href={tabHref('scholarship')} className={tab === 'scholarship' ? 'on' : ''}>Scholarships ({scholarships.length})</a>
        <a href={tabHref('redemptions')} className={tab === 'redemptions' ? 'on' : ''}>Redemption history ({redemptions.length})</a>
      </div>

      {tab === 'redemptions' ? (
        <Card title={sp.adj ? 'Redemptions for one code' : 'Redemption history'}
          note="Who applied what, to whom, for how much. Last 200."
          actions={sp.adj ? <Link className="btn" href={tabHref('redemptions')}>Show all</Link> : undefined}>
          {redemptions.length === 0 ? (
            <Empty title="Nothing redeemed yet">
              The moment a coupon or a scholarship is applied to a fee it is recorded here, with
              the counsellor who applied it.
            </Empty>
          ) : (
            <DataTable
              getKey={(r: (typeof redemptions)[number]) => r.id as string}
              rows={redemptions}
              columns={[
                { header: 'When', cell: (r) => <span title={fmtDateTime(r.created_at)}>{relative(r.created_at)}</span> },
                {
                  header: 'Code', cell: (r) => (
                    <>
                      {r.code ? <code>{r.code}</code> : <span className="muted">{r.adjustment_name}</span>}
                      {r.kind === 'scholarship' ? <Chip>scholarship</Chip> : null}
                    </>
                  ),
                },
                {
                  header: 'Lead', cell: (r) => (
                    <Link href={`/leads/${r.lead_id}`}>{r.lead_name || r.reference}</Link>
                  ),
                },
                { header: 'Counsellor', cell: (r) => r.actor ?? <span className="muted">automatic</span> },
                {
                  header: 'Discount', align: 'right' as const,
                  cell: (r) => r.action === 'removed'
                    ? <span className="muted">reversed</span>
                    : <>{fmtMoney(Number(r.discount ?? 0), r.currency)}</>,
                },
                {
                  header: '', cell: (r) => (
                    <>
                      {r.approval_overridden ? <span className="pill warn">approval overridden</span> : null}
                      {r.action === 'removed' ? <span className="pill">removed</span> : null}
                    </>
                  ),
                },
              ]}
            />
          )}
        </Card>
      ) : (
        <Card title={tab === 'coupon' ? 'Coupons' : 'Scholarships'}
          note={tab === 'coupon'
            ? 'Redeemed by presenting a code. Applied on the payment screen.'
            : 'Granted by decision rather than by code. Most require approval.'}>
          {list.length === 0 ? (
            <Empty title={tab === 'coupon' ? 'No coupons yet' : 'No scholarships yet'}
              action={canConfigure
                ? <Link className="btn primary" href="/admin/fees">Create the first one</Link>
                : undefined}>
              Both are the same underlying object — a reduction against a fee — differing only in
              how they are granted.
            </Empty>
          ) : (
            <DataTable
              getKey={(r: (typeof list)[number]) => r.id as string}
              rows={list}
              columns={[
                {
                  header: 'Name', cell: (r) => (
                    <>
                      <strong>{r.name}</strong>
                      {r.code ? <> · <code>{r.code}</code></> : null}
                      {!r.active ? <span className="pill" style={{ marginLeft: 6 }}>off</span> : null}
                      {r.requires_approval ? <span className="pill warn" style={{ marginLeft: 6 }}>needs approval</span> : null}
                      {r.stackable ? <span className="pill" style={{ marginLeft: 6 }}>stackable</span> : null}
                    </>
                  ),
                },
                {
                  header: 'Value', cell: (r) => (
                    <>
                      {r.basis === 'percent' ? `${Number(r.value)}%` : fmtMoney(Number(r.value))}
                      {r.max_cap ? <span className="muted"> capped at {fmtMoney(Number(r.max_cap))}</span> : null}
                    </>
                  ),
                },
                {
                  header: 'Valid', cell: (r) => (
                    r.valid_from || r.valid_to
                      ? <span className="muted">
                          {r.valid_from ? fmtDateTime(r.valid_from) : 'always'} → {r.valid_to ? fmtDateTime(r.valid_to) : 'no end'}
                        </span>
                      : <span className="muted">no window</span>
                  ),
                },
                {
                  header: 'Used', align: 'right' as const,
                  cell: (r) => (
                    <>
                      {Number(r.used_total ?? 0)}
                      {r.usage_limit_total ? <span className="muted"> / {r.usage_limit_total}</span> : null}
                      <span className="muted"> · {Number(r.leads ?? 0)} leads</span>
                    </>
                  ),
                },
                {
                  header: 'Given', align: 'right' as const,
                  cell: (r) => fmtMoney(Number(r.given ?? 0)),
                },
                {
                  header: 'Last used', cell: (r) => r.last_used
                    ? <span title={fmtDateTime(r.last_used)}>{relative(r.last_used)}</span>
                    : <span className="muted">never</span>,
                },
                {
                  header: '', align: 'right' as const,
                  cell: (r) => (
                    <Link className="btn" href={`${base}?tab=redemptions&adj=${r.id}`}>History</Link>
                  ),
                },
              ]}
            />
          )}
        </Card>
      )}
    </Shell>
  );
}
