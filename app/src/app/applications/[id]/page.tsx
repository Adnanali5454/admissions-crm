import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { and, eq } from 'drizzle-orm';
import { db, pool } from '@/db/client';
import * as s from '@/db/schema';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, DataTable, Note, Flash, Stats, fmtDate, fmtDateTime, fmtMoney, StatusPill } from '@/components/ui';

export const dynamic = 'force-dynamic';

async function setStatus(formData: FormData) {
  'use server';
  const p = await requirePermission('application.manage');
  const id = String(formData.get('id'));
  const status = String(formData.get('status'));
  const { pool: d } = await import('@/db/client');
  const before = (await d.query(`SELECT status FROM applications WHERE id=$1`, [id])).rows[0];
  const sets: string[] = ['status=$2', 'updated_at=now()'];
  if (status === 'offered') sets.push('offer_letter_at=coalesce(offer_letter_at, now())');
  if (status === 'accepted') sets.push('offer_accepted_at=coalesce(offer_accepted_at, now())');
  await d.query(`UPDATE applications SET ${sets.join(', ')} WHERE id=$1 AND organization_id=$3`,
    [id, status, p.organizationId]);
  await d.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Student Application','Status Changed',$2,$3,$4::jsonb)`,
    [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'status', from: before?.status, to: status }])]);
  revalidatePath(`/applications/${id}`);
}

/**
 * The steps an application moves through, and the selection decision.
 *
 * Both were on the record and on no screen: `current_step_key`, its title and
 * the time it was entered were displayed but could never be changed, and
 * `is_selected` — the outcome of an interview, which is the thing the whole
 * process exists to decide — was written by nothing at all.
 *
 * The step list is the applicant journey as this tenant runs it. Advancing
 * stamps the time, because "how long has this one been sitting on documents"
 * is the question a review meeting actually asks.
 */
const APPLICATION_STEPS: { key: string; title: string }[] = [
  { key: 'personal', title: 'Personal details' },
  { key: 'education', title: 'Education details' },
  { key: 'documents', title: 'Documents' },
  { key: 'interview', title: 'Interview' },
  { key: 'review', title: 'Review' },
  { key: 'decision', title: 'Decision' },
];

async function setStep(formData: FormData) {
  'use server';
  const p = await requirePermission('application.manage');
  const id = String(formData.get('id'));
  const key = String(formData.get('stepKey') ?? '');
  const step = APPLICATION_STEPS.find((x) => x.key === key);
  if (!step) redirect(`/applications/${id}?error=` + encodeURIComponent('That is not a step in this journey.'));
  const { pool: d } = await import('@/db/client');
  const before = (await d.query(
    `SELECT current_step_key FROM applications WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId])).rows[0];
  if (!before) redirect('/applications?error=' + encodeURIComponent('That application no longer exists.'));
  // The clock restarts only when the step actually changes, so re-saving the
  // same step does not make a stalled application look freshly moved.
  if (before.current_step_key === key) {
    redirect(`/applications/${id}?ok=` + encodeURIComponent('Already on that step.'));
  }
  await d.query(
    `UPDATE applications SET current_step_key=$2, current_step_title=$3, step_entered_at=now(), updated_at=now()
      WHERE id=$1 AND organization_id=$4`,
    [id, step!.key, step!.title, p.organizationId]);
  await d.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Student Application','Updated',$2,$3,$4::jsonb)`,
    [p.organizationId, id, p.membershipId,
      JSON.stringify([{ field: 'step', from: before.current_step_key, to: step!.key }])]);
  revalidatePath(`/applications/${id}`);
  redirect(`/applications/${id}?ok=` + encodeURIComponent(`Moved to ${step!.title}.`));
}

/**
 * Selected, or not.
 *
 * A reason is mandatory. This is the decision a candidate is told about, and
 * "why" is the first thing they ask — so it is recorded against the person who
 * made it at the moment they make it, not reconstructed afterwards.
 */
async function setSelection(formData: FormData) {
  'use server';
  const p = await requirePermission('application.manage');
  const id = String(formData.get('id'));
  const selected = formData.get('selected') === 'yes';
  const reason = String(formData.get('reason') ?? '').trim();
  if (!reason) {
    redirect(`/applications/${id}?error=` + encodeURIComponent('Record why. A selection decision without a reason is one nobody can explain later.'));
  }
  const { pool: d } = await import('@/db/client');
  const before = (await d.query(
    `SELECT is_selected FROM applications WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId])).rows[0];
  if (!before) redirect('/applications?error=' + encodeURIComponent('That application no longer exists.'));
  await d.query(
    `UPDATE applications SET is_selected=$2, updated_at=now() WHERE id=$1 AND organization_id=$3`,
    [id, selected, p.organizationId]);
  await d.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Student Application','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, id, p.membershipId,
      JSON.stringify([{ field: 'selected', from: before.is_selected, to: selected }]), reason]);
  revalidatePath(`/applications/${id}`);
  redirect(`/applications/${id}?ok=` + encodeURIComponent(selected ? 'Marked as selected.' : 'Marked as not selected.'));
}

async function unlockField(formData: FormData) {
  'use server';
  const p = await requirePermission('application.manage');
  const id = String(formData.get('id'));
  const field = String(formData.get('field') ?? '').trim();
  const reason = String(formData.get('reason') ?? '').trim();
  if (!field || !reason) return;
  const { pool: d } = await import('@/db/client');
  await d.query(
    `UPDATE applications SET unlocked_fields = coalesce(unlocked_fields,'[]'::jsonb) || to_jsonb($2::text)
      WHERE id=$1 AND organization_id=$3`, [id, field, p.organizationId]);
  await d.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Application Field','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, id, p.membershipId, JSON.stringify([{ field, from: 'locked', to: 'unlocked' }]), reason]);
  revalidatePath(`/applications/${id}`);
}

export default async function ApplicationDetail({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const sp = await searchParams;
  const p = await requirePermission('application.view');
  const { id } = await params;

  const [app] = await db.select().from(s.applications)
    .where(and(eq(s.applications.id, id), eq(s.applications.organizationId, p.organizationId))).limit(1);
  if (!app) notFound();

  // An application inherits the scope of the lead behind it.
  const { leadInScope } = await import('@/lib/auth/guard');
  if (app.leadId && !(await leadInScope(p, app.leadId))) notFound();

  const printables = (await pool.query(
    `SELECT id, name FROM printable_templates
      WHERE organization_id=$1 AND active = true ORDER BY kind, name`,
    [p.organizationId])).rows as { id: string; name: string }[];
  const issuedDocs = (await pool.query(
    `SELECT i.id, i.created_at, t.name,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS actor
       FROM printable_issues i
       JOIN printable_templates t ON t.id = i.template_id
       LEFT JOIN user_org_memberships m ON m.id = i.actor_id
       LEFT JOIN users u ON u.id = m.user_id
      WHERE i.organization_id=$1 AND i.lead_id=$2
      ORDER BY i.created_at DESC LIMIT 10`,
    [p.organizationId, app.leadId])).rows as
      { id: string; created_at: Date; name: string; actor: string | null }[];
  const [lead] = await db.select().from(s.leads)
    .where(and(eq(s.leads.id, app.leadId), eq(s.leads.organizationId, p.organizationId))).limit(1);
  const pays = await db.select().from(s.payments).where(eq(s.payments.applicationId, id));
  const course = app.taxonomyNodeId
    ? (await pool.query(`SELECT name FROM taxonomy_nodes WHERE id=$1`, [app.taxonomyNodeId])).rows[0]?.name
    : null;
  const fees = (await pool.query(
    `SELECT component::text AS component, amount FROM fee_schedules
      WHERE organization_id=$1 AND (taxonomy_node_id=$2 OR taxonomy_node_id IS NULL) AND active`,
    [p.organizationId, app.taxonomyNodeId])).rows;

  const paid = pays.filter((x) => x.status === 'paid').reduce((n, x) => n + Number(x.amount), 0);
  const due = pays.filter((x) => x.status === 'pending').reduce((n, x) => n + Number(x.amount), 0);

  return (
    <Shell active="/applications" title={app.reference ?? app.formName} principal={p}
      subtitle={`${course ?? 'no course'} · ${lead ? [lead.firstName, lead.lastName].filter(Boolean).join(' ') : ''}`}>
      <Stats items={[
        { label: 'Status', value: app.status },
        { label: 'Collected', value: fmtMoney(paid) },
        { label: 'Outstanding', value: fmtMoney(due), tone: due ? 'warn' : undefined },
        { label: 'Offer accepted', value: app.offerAcceptedAt ? fmtDate(app.offerAcceptedAt) : '—' },
      ]} />

      <Flash ok={sp.ok} error={sp.error} back={`/applications/${id}`} />

      <Card title="Progress">
        <div className="kvrow"><span>Applicant</span>
          <span>{lead ? <Link href={`/leads/${lead.id}`}>{[lead.firstName, lead.lastName].filter(Boolean).join(' ')}</Link> : '—'}</span></div>
        <div className="kvrow"><span>Form</span><span>{app.formName}</span></div>
        <div className="kvrow"><span>Current step</span><span>{app.currentStepTitle ?? '—'}
          {app.stepEnteredAt ? <span className="muted"> since {fmtDate(app.stepEnteredAt)}</span> : null}</span></div>
        <div className="kvrow"><span>Selected</span><span>
          {app.isSelected
            ? <span className="pill ok">selected</span>
            : <span className="muted">not yet decided</span>}
        </span></div>
        <div className="kvrow"><span>Offer issued</span><span>{fmtDate(app.offerLetterAt)}</span></div>
        <div className="kvrow"><span>Offer expires</span><span>{fmtDate(app.offerExpiresAt)}</span></div>
        <div className="kvrow"><span>Created</span><span>{fmtDateTime(app.createdAt)}</span></div>
      </Card>

      {/* Documents.
          The old product could produce an offer letter only from a bulk menu on the
          lead list, which is the wrong place: the decision to issue one is taken here,
          on the application, and the person taking it should not have to go and tick a
          checkbox on another screen to act on it. Every document produced is recorded
          against the lead with a copy of what was rendered. */}
      {printables.length ? (
        <Card title="Documents"
          note="Merged against this applicant's real values. A variable nothing can supply is named at the top of the page rather than printed as braces.">
          <div className="bar" style={{ gap: 8, flexWrap: 'wrap' }}>
            {printables.map((t) => (
              <a key={t.id} className="btn" target="_blank" rel="noreferrer"
                href={`/api/print/${t.id}?lead=${app.leadId}`}>
                {t.name}
              </a>
            ))}
          </div>
          {issuedDocs.length ? (
            <div style={{ marginTop: 12, borderTop: '1px solid var(--line)', paddingTop: 10 }}>
              <span className="muted" style={{ fontSize: 12 }}>Already issued:</span>
              {issuedDocs.map((d) => (
                <div className="kvrow" key={d.id}>
                  <span>{d.name}</span>
                  <span className="muted">{fmtDateTime(d.created_at)}{d.actor ? ` · ${d.actor}` : ''}</span>
                </div>
              ))}
            </div>
          ) : null}
        </Card>
      ) : null}

      <Card title="Move it on"
        note="Status is where the application sits overall; the step is where the applicant is inside it.">
        <div className="row">
          <form action={setStatus} className="inline">
            <input type="hidden" name="id" value={id} />
            <select name="status" aria-label="Application status" defaultValue={app.status}>
              {['started', 'submitted', 'under_review', 'offered', 'accepted', 'rejected', 'withdrawn']
                .map((x) => <option key={x} value={x}>{x.replace(/_/g, ' ')}</option>)}
            </select>
            <button className="btn" type="submit">Set status</button>
          </form>

          {/* The step was displayed and could never be moved, so an application
              sat on "Documents" until somebody edited the database. */}
          <form action={setStep} className="inline">
            <input type="hidden" name="id" value={id} />
            <select name="stepKey" aria-label="Current step" defaultValue={app.currentStepKey ?? ''}>
              <option value="" disabled>— which step? —</option>
              {APPLICATION_STEPS.map((x) => <option key={x.key} value={x.key}>{x.title}</option>)}
            </select>
            <button className="btn" type="submit">Move to step</button>
          </form>
        </div>
      </Card>

      {/* The interview outcome. Written by nothing until now, which meant the
          one decision the whole process exists to reach was not in the product. */}
      <Card title="Selection decision"
        note={app.isSelected
          ? 'This applicant is marked selected. Recording it again replaces the reason on the trail.'
          : 'Record the outcome once it is made. The reason is mandatory and goes on the audit trail.'}>
        <form action={setSelection} className="form" style={{ maxWidth: 620 }}>
          <input type="hidden" name="id" value={id} />
          <div className="row">
            <label style={{ flex: 1 }}>Outcome
              <select name="selected" defaultValue={app.isSelected ? 'yes' : 'no'}>
                <option value="yes">Selected</option>
                <option value="no">Not selected</option>
              </select>
            </label>
            <label style={{ flex: 3 }}>Reason <span>Required</span>
              <input type="text" name="reason" required maxLength={300}
                placeholder="Interview panel score 8/10, portfolio strong" />
            </label>
          </div>
          <div><button className="btn p" type="submit">Record the decision</button></div>
        </form>
      </Card>

      <Card title="Fee schedule for this course">
        <DataTable rows={fees} getKey={(f, i) => String(i)} empty="No fees configured for this course."
          columns={[
            { header: 'Component', cell: (f) => f.component },
            { header: 'Amount', align: 'right', cell: (f) => fmtMoney(f.amount) },
          ]} />
      </Card>

      <Card title="Payments">
        <DataTable rows={pays} getKey={(x) => x.id} empty="No payments recorded."
          columns={[
            { header: 'Component', cell: (x) => x.component },
            { header: 'Amount', align: 'right', cell: (x) => fmtMoney(x.amount, x.currency) },
            { header: 'Status', cell: (x) => <StatusPill status={x.status} /> },
            { header: 'Due', cell: (x) => fmtDate(x.dueAt) },
            { header: 'Paid', cell: (x) => fmtDate(x.paidAt) },
          ]} />
      </Card>

      <Card title="Re-open a locked field"
        note="A submitted application locks. This unlocks one named field, records who did it and why, and shows in the audit trail.">
        <Note tone="ok">
          Scoped, audited and reasoned. One named field is reopened for this applicant, the
          reason is mandatory, and both appear in the audit trail against your name.
        </Note>
        {(app.unlockedFields ?? []).length ? (
          <p className="muted">Currently unlocked: {(app.unlockedFields ?? []).join(', ')}</p>
        ) : null}
        <form action={unlockField} className="form">
          <input type="hidden" name="id" value={id} />
          <div className="row">
            <label style={{ flex: 1 }}>Field key<input type="text" name="field" required placeholder="e.g. last_ed_qualification" /></label>
            <label style={{ flex: 2 }}>Reason<span>Required</span><input type="text" name="reason" required /></label>
          </div>
          <div><button className="btn" type="submit">Unlock field</button></div>
        </form>
      </Card>
    </Shell>
  );
}
