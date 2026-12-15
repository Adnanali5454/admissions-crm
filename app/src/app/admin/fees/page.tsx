import Link from 'next/link';
import { isMoney } from '@/lib/money';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, DataTable, Note, Flash, fmtDate, fmtMoney } from '@/components/ui';
import { pool } from '@/db/client';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

async function setFee(formData: FormData) {
  'use server';
  const p = await requirePermission('config.manage');
  const nodeId = String(formData.get('nodeId'));
  const component = String(formData.get('component'));
  const amount = String(formData.get('amount') ?? '0');
  // Mirrors the fee_component enum in the schema. Inventing labels here produced a
  // 500 from Postgres rather than a validation message, because the cast happens
  // in the database, not in this function.
  const { feeComponentEnum } = await import('@/db/schema');
  const VALID: readonly string[] = feeComponentEnum.enumValues;
  if (!nodeId || !VALID.includes(component)) {
    redirect('/admin/fees?error=' + encodeURIComponent('Pick a course and a fee component.'));
  }
  if (!isMoney(amount)) {
    redirect('/admin/fees?error=' + encodeURIComponent('Amount must be a number.'));
  }
  const { pool: d } = await import('@/db/client');
  const ours = await d.query(
    `SELECT 1 FROM taxonomy_nodes WHERE id=$1 AND organization_id=$2`, [nodeId, p.organizationId]);
  if (!ours.rowCount) {
    redirect('/admin/fees?error=' + encodeURIComponent('That course does not belong to this organization.'));
  }
  await d.query(
    `INSERT INTO fee_schedules (organization_id, taxonomy_node_id, component, amount)
     VALUES ($1,$2,$3::fee_component,$4)`,
    [p.organizationId, nodeId, component, amount],
  );
  await d.query(
    `INSERT INTO audit_log (organization_id, category, action, actor_id, changes)
     VALUES ($1,'Payment Course Config','Created',$2,$3::jsonb)`,
    [p.organizationId, p.membershipId, JSON.stringify([{ field: component, from: null, to: amount }])],
  );
  revalidatePath('/admin/fees');
}

/**
 * Creating a coupon or a scholarship.
 *
 * The two are the same object: an amount off a fee. They differ only in how
 * they are granted — a coupon by a code the student quotes, a scholarship by a
 * decision somebody made — which is why they share one form and one table
 * rather than becoming two screens that drift apart.
 *
 * The rules are recorded here and enforced where the adjustment is applied, in
 * `src/lib/fees/adjustments.ts`, so a discount cannot be talked onto a fee by a
 * screen that forgot a check.
 */
async function saveAdjustment(formData: FormData) {
  'use server';
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '').trim();
  const kind = String(formData.get('kind') ?? 'coupon');
  const name = String(formData.get('name') ?? '').trim();
  const code = String(formData.get('code') ?? '').trim().toUpperCase() || null;
  const basis = String(formData.get('basis') ?? 'percent');
  const value = String(formData.get('value') ?? '').trim();
  const maxCap = String(formData.get('maxCap') ?? '').trim();
  const nodeIds = formData.getAll('nodeIds').filter((v): v is string => typeof v === 'string' && !!v);
  const validFrom = String(formData.get('validFrom') ?? '').trim() || null;
  const validTo = String(formData.get('validTo') ?? '').trim() || null;
  const limitTotal = String(formData.get('usageLimitTotal') ?? '').trim();
  const limitPerLead = String(formData.get('usageLimitPerLead') ?? '1').trim();

  const bad = (m: string): never => redirect('/admin/fees?error=' + encodeURIComponent(m));
  if (!['coupon', 'scholarship'].includes(kind)) bad('An adjustment is either a coupon or a scholarship.');
  if (!name) bad('Give the adjustment a name people will recognise on a fee.');
  if (!['percent', 'fixed'].includes(basis)) bad('An adjustment is a percentage or a fixed amount.');
  if (!isMoney(value) || Number(value) <= 0) bad('The value must be a number above zero.');
  if (basis === 'percent' && Number(value) > 100) bad('A percentage cannot be more than 100.');
  if (maxCap && !isMoney(maxCap)) bad('The cap must be a number.');
  if (limitTotal && !/^\d+$/.test(limitTotal)) bad('The total usage limit must be a whole number.');
  if (!/^\d+$/.test(limitPerLead) || Number(limitPerLead) < 1) bad('A lead may use an adjustment at least once.');
  // A coupon without a code cannot be quoted, which is the only thing that
  // distinguishes it from a scholarship.
  if (kind === 'coupon' && !code) bad('A coupon needs a code for the student to quote.');
  if (validFrom && validTo && new Date(validFrom) > new Date(validTo)) {
    bad('The valid-from date is after the valid-to date.');
  }

  const { pool: d } = await import('@/db/client');
  // Codes are how a coupon is found, so two live coupons cannot share one.
  if (code) {
    const clash = await d.query(
      `SELECT id FROM fee_adjustments
        WHERE organization_id=$1 AND upper(code)=upper($2) AND ($3::uuid IS NULL OR id <> $3::uuid)`,
      [p.organizationId, code, id || null]);
    if (clash.rowCount) bad(`The code "${code}" is already in use.`);
  }
  if (nodeIds.length) {
    const ours = await d.query(
      `SELECT count(*)::int AS n FROM taxonomy_nodes WHERE organization_id=$1 AND id = ANY($2::uuid[])`,
      [p.organizationId, nodeIds]);
    if (Number(ours.rows[0].n) !== nodeIds.length) bad('One of those courses does not belong to this organization.');
  }

  const cols = [kind, name, code, basis, value, maxCap || null, JSON.stringify(nodeIds),
    validFrom, validTo, limitTotal || null, limitPerLead,
    formData.get('requiresApproval') === 'on', formData.get('stackable') === 'on',
    formData.get('active') !== null ? formData.get('active') === 'on' : true];

  if (id) {
    await d.query(
      `UPDATE fee_adjustments SET kind=$3, name=$4, code=$5, basis=$6, value=$7, max_cap=$8,
              applies_to_node_ids=$9::jsonb, valid_from=$10, valid_to=$11,
              usage_limit_total=$12, usage_limit_per_lead=$13,
              requires_approval=$14, stackable=$15, active=$16
        WHERE id=$1 AND organization_id=$2`, [id, p.organizationId, ...cols]);
  } else {
    await d.query(
      `INSERT INTO fee_adjustments
        (organization_id, kind, name, code, basis, value, max_cap, applies_to_node_ids,
         valid_from, valid_to, usage_limit_total, usage_limit_per_lead,
         requires_approval, stackable, active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,$15)`,
      [p.organizationId, ...cols]);
  }
  await d.query(
    `INSERT INTO audit_log (organization_id, category, action, actor_id, changes, reason)
     VALUES ($1,'Payment Course Config',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, id ? 'Updated' : 'Created', p.membershipId,
      JSON.stringify([{ field: name, to: `${value}${basis === 'percent' ? '%' : ''}` }]),
      `${kind} "${name}"`]);
  revalidatePath('/admin/fees');
  redirect('/admin/fees?ok=' + encodeURIComponent(`${id ? 'Updated' : 'Created'} "${name}".`));
}

export default async function FeesPage({ searchParams }: {
  searchParams: Promise<{ ok?: string; error?: string; adj?: string }>;
}) {
  const p = await requirePermission('config.view');
  const sp = await searchParams;
  const canEdit = p.permissions.has('config.manage');

  const fees = (await pool.query(
    `SELECT f.id, f.component::text AS component, f.amount, f.currency, f.active,
            f.varies_by_field_ids, f.variants, tn.name AS course
       FROM fee_schedules f
       LEFT JOIN taxonomy_nodes tn ON tn.id=f.taxonomy_node_id AND tn.organization_id=f.organization_id
      WHERE f.organization_id=$1 ORDER BY tn.name, f.component`, [p.organizationId])).rows;

  const adjustments = (await pool.query(
    `SELECT * FROM fee_adjustments WHERE organization_id=$1 ORDER BY kind, name`, [p.organizationId])).rows;

  // How many fees each adjustment is actually on. Counted from the payments that
  // carry it rather than from a stored tally, which is the only version that
  // cannot drift away from the truth.
  const used = new Map<string, number>(
    (await pool.query(
      `SELECT adj AS id, count(*)::int AS n
         FROM payments p, jsonb_array_elements_text(p.adjustment_ids) AS adj
        WHERE p.organization_id=$1 GROUP BY adj`, [p.organizationId])).rows
      .map((r) => [r.id as string, Number(r.n)]));

  const editingAdj = sp.adj && sp.adj !== 'new'
    ? adjustments.find((a) => a.id === sp.adj)
    : undefined;

  const courses = (await pool.query(
    `SELECT id, name FROM taxonomy_nodes WHERE organization_id=$1 AND level_ordinal=2 AND active ORDER BY name`,
    [p.organizationId])).rows;

  const unpriced = courses.filter((c) => !fees.some((f) => f.course === c.name && f.component === 'course'));

  return (
    <Shell active="/admin/fees" title="Fees & Discounts" principal={p}
      subtitle={`${fees.length} fee lines · ${adjustments.length} adjustments`}>
      <Flash ok={sp.ok} error={sp.error} back="/admin/fees" />
      <Note tone="ok">
        One money model. Application fee, registration amount, course fee, installments, coupons
        and scholarships are all components of a single fee schedule rather than five screens and
        a <code>Custom Fee</code> escape hatch that bypasses this configuration, because money
        collected outside the structured fields never reaches the revenue reports.
      </Note>

      {unpriced.length ? (
        <Note>
          {unpriced.length} course{unpriced.length > 1 ? 's have' : ' has'} no course fee set:{' '}
          {unpriced.map((c) => c.name).join(', ')}. The old system showed the same warning and the
          fees stayed unset for months.
        </Note>
      ) : null}

      <Card title="Fee schedule">
        <DataTable
          rows={fees} getKey={(r) => r.id} empty="No fees configured."
          columns={[
            { header: 'Course', cell: (r) => r.course ?? <span className="muted">all courses</span> },
            { header: 'Component', cell: (r) => r.component },
            { header: 'Amount', align: 'right', cell: (r) => fmtMoney(r.amount, r.currency) },
            { header: 'Varies by field', cell: (r) => ((r.varies_by_field_ids ?? []).length
              ? <span className="warn">yes · {(r.variants ?? []).length} variants</span>
              : <span className="muted">no</span>) },
            { header: 'Active', cell: (r) => (r.active ? 'yes' : 'no') },
          ]}
        />
      </Card>

      <Card title="Coupons and scholarships"
        note="Both are fee adjustments. They differ only in how they are granted: a coupon by code, a scholarship by decision."
        actions={canEdit ? (
          <Link className="btn p" href={sp.adj ? '/admin/fees' : '/admin/fees?adj=new'}>
            {sp.adj ? 'Cancel' : 'Add an adjustment'}
          </Link>
        ) : undefined}>
        <DataTable
          rows={adjustments} getKey={(r) => r.id} empty="No coupons or scholarships yet."
          columns={[
            { header: 'Kind', cell: (r) => <span className="pill">{r.kind}</span> },
            { header: 'Name', cell: (r) => (r.active
              ? r.name
              : <span className="muted">{r.name} · retired</span>) },
            { header: 'Code', cell: (r) => (r.code ? <code>{r.code}</code> : <span className="muted">—</span>) },
            { header: 'Value', align: 'right', cell: (r) => (r.basis === 'percent' ? `${Number(r.value)}%` : fmtMoney(r.value)) },
            { header: 'Cap', align: 'right', cell: (r) => (r.max_cap ? fmtMoney(r.max_cap) : '—') },
            { header: 'Courses', cell: (r) => {
              const ids = (r.applies_to_node_ids as string[]) ?? [];
              if (!ids.length) return <span className="muted">every course</span>;
              return ids.map((i) => courses.find((c) => c.id === i)?.name ?? '—').join(', ');
            } },
            { header: 'Valid', cell: (r) => ((r.valid_from || r.valid_to)
              ? `${r.valid_from ? fmtDate(r.valid_from) : 'any time'} → ${r.valid_to ? fmtDate(r.valid_to) : 'no end'}`
              : <span className="muted">always</span>) },
            { header: 'Used', align: 'right', cell: (r) => Number(used.get(r.id as string) ?? 0) },
            { header: 'Limit', align: 'right', cell: (r) => (r.usage_limit_total
              ? `${r.usage_limit_total} total · ${r.usage_limit_per_lead}/lead`
              : `${r.usage_limit_per_lead}/lead`) },
            { header: 'Approval', cell: (r) => (r.requires_approval
              ? <span className="pill warn">required</span> : <span className="muted">automatic</span>) },
            { header: 'Stacks', cell: (r) => (r.stackable ? 'yes' : <span className="muted">no</span>) },
            ...(canEdit ? [{
              header: '',
              cell: (r: (typeof adjustments)[number]) => (
                <Link className="btn sm" href={`/admin/fees?adj=${r.id}`}>Edit</Link>
              ),
            }] : []),
          ]}
        />
      </Card>

      {/* The editor. One form for both kinds, because they are the same object
          granted two different ways — and every rule on it is enforced where the
          adjustment is applied rather than by what this screen happens to show. */}
      {canEdit && sp.adj ? (
        <Card title={editingAdj ? `Edit "${editingAdj.name}"` : 'New coupon or scholarship'}
          actions={<Link className="btn ghost" href="/admin/fees">Cancel</Link>}>
          <form action={saveAdjustment} className="form">
            {editingAdj ? <input type="hidden" name="id" value={editingAdj.id} /> : null}
            <div className="row">
              <label style={{ flex: 1 }}>Kind
                <select name="kind" defaultValue={editingAdj?.kind ?? 'coupon'}>
                  <option value="coupon">Coupon — the student quotes a code</option>
                  <option value="scholarship">Scholarship — granted by decision</option>
                </select>
              </label>
              <label style={{ flex: 2 }}>Name <span>What appears on the fee</span>
                <input type="text" name="name" required maxLength={120}
                  defaultValue={editingAdj?.name ?? ''} placeholder="Early bird — spring intake" />
              </label>
              <label style={{ flex: 1 }}>Code <span>Coupons only</span>
                <input type="text" name="code" maxLength={40} style={{ textTransform: 'uppercase' }}
                  defaultValue={editingAdj?.code ?? ''} placeholder="SPRING20" />
              </label>
            </div>

            <div className="row">
              <label style={{ flex: 1 }}>Basis
                <select name="basis" defaultValue={editingAdj?.basis ?? 'percent'}>
                  <option value="percent">a percentage</option>
                  <option value="fixed">a fixed amount</option>
                </select>
              </label>
              <label style={{ flex: 1 }}>Value
                <input type="text" name="value" required inputMode="decimal"
                  defaultValue={editingAdj ? String(Number(editingAdj.value)) : ''} placeholder="20" />
              </label>
              <label style={{ flex: 1 }}>Cap <span>Most a percentage may take</span>
                <input type="text" name="maxCap" inputMode="decimal"
                  defaultValue={editingAdj?.max_cap ? String(Number(editingAdj.max_cap)) : ''} placeholder="5000" />
              </label>
            </div>

            <label>Courses <span>Leave everything unticked to apply to every course</span>
              <span className="inline" role="group" aria-label="Courses this applies to">
                {courses.map((c) => (
                  <label key={c.id} className="inline" style={{ marginRight: 12 }}>
                    <input type="checkbox" name="nodeIds" value={c.id}
                      defaultChecked={((editingAdj?.applies_to_node_ids as string[]) ?? []).includes(c.id)} />
                    <span className="muted">{c.name}</span>
                  </label>
                ))}
              </span>
            </label>

            <div className="row">
              <label style={{ flex: 1 }}>Valid from
                <input type="date" name="validFrom"
                  defaultValue={editingAdj?.valid_from ? String(editingAdj.valid_from).slice(0, 10) : ''} />
              </label>
              <label style={{ flex: 1 }}>Valid to
                <input type="date" name="validTo"
                  defaultValue={editingAdj?.valid_to ? String(editingAdj.valid_to).slice(0, 10) : ''} />
              </label>
              <label style={{ flex: 1 }}>Total uses <span>Blank for unlimited</span>
                <input type="text" name="usageLimitTotal" inputMode="numeric"
                  defaultValue={editingAdj?.usage_limit_total ?? ''} placeholder="100" />
              </label>
              <label style={{ flex: 1 }}>Uses per lead
                <input type="text" name="usageLimitPerLead" inputMode="numeric" required
                  defaultValue={editingAdj?.usage_limit_per_lead ?? 1} />
              </label>
            </div>

            <div className="row">
              <label className="inline">
                <input type="checkbox" name="requiresApproval"
                  defaultChecked={editingAdj?.requires_approval ?? false} />
                <span>Needs approval before it can be applied</span>
              </label>
              <label className="inline">
                <input type="checkbox" name="stackable" defaultChecked={editingAdj?.stackable ?? false} />
                <span>May be combined with other adjustments</span>
              </label>
              <label className="inline">
                <input type="checkbox" name="active" defaultChecked={editingAdj?.active ?? true} />
                <span>Available to apply</span>
              </label>
            </div>

            <div><button className="btn p" type="submit">
              {editingAdj ? 'Save the adjustment' : 'Create it'}
            </button></div>
          </form>
        </Card>
      ) : null}

      <Card title="Add a fee">
        <form action={setFee} className="form">
          <div className="row">
            <label style={{ flex: 2 }}>Course
              <select name="nodeId" required>{courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            </label>
            <label style={{ flex: 1 }}>Component
              <select name="component">
                <option value="application">application</option>
                <option value="registration">registration</option>
                <option value="course">course</option>
                <option value="installment">installment</option>
              </select>
            </label>
            <label style={{ flex: 1 }}>Amount<input type="number" name="amount" step="0.01" min="0" required /></label>
          </div>
          <div><button className="btn p" type="submit">Add fee</button></div>
        </form>
      </Card>
    </Shell>
  );
}
