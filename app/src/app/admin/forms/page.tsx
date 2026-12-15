import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, DataTable, Note, fmtDateTime, StatusPill } from '@/components/ui';
import { pool, db } from '@/db/client';
import * as s from '@/db/schema';
import { eq } from 'drizzle-orm';
import { CORE_FORM_FIELDS } from '@/lib/forms/definition';
import { saveForm, toggleForm, deleteForm } from './actions';

export const dynamic = 'force-dynamic';

type SP = { edit?: string; error?: string; ok?: string };

export default async function FormsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const p = await requirePermission('config.view');
  const sp = await searchParams;
  const canEdit = p.permissions.has('config.manage');

  const fields = await db.select().from(s.fields).where(eq(s.fields.organizationId, p.organizationId));
  const active = fields.filter((f) => f.active);

  const forms = (await pool.query(
    `SELECT f.*,
            (SELECT count(*)::int FROM form_submissions x WHERE x.form_id = f.id) AS total,
            (SELECT count(*)::int FROM form_submissions x WHERE x.form_id = f.id AND x.outcome IN ('created','reenquiry')) AS leads,
            (SELECT count(*)::int FROM form_submissions x WHERE x.form_id = f.id AND x.outcome = 'rejected') AS rejected,
            (SELECT max(created_at) FROM form_submissions x WHERE x.form_id = f.id) AS last_at
       FROM public_forms f WHERE f.organization_id = $1 ORDER BY f.created_at DESC`,
    [p.organizationId])).rows;

  const editing = sp.edit === 'new' ? null : forms.find((f) => f.id === sp.edit);
  const isEditing = sp.edit === 'new' || !!editing;

  const groups = (await pool.query(
    `SELECT g.id, c.name AS channel, src.name AS source
       FROM channel_groups g
       JOIN channels c ON c.id = g.channel_id
       JOIN sources src ON src.id = g.source_id
      WHERE g.organization_id = $1 AND g.active = true
      ORDER BY c.name, src.name`, [p.organizationId])).rows;
  const stages = (await pool.query(
    `SELECT id, name FROM stages WHERE organization_id=$1 ORDER BY sort_order, name`,
    [p.organizationId])).rows;
  const members = (await pool.query(
    `SELECT m.id, u.first_name, u.last_name FROM user_org_memberships m
       JOIN users u ON u.id = m.user_id
      WHERE m.organization_id=$1 AND m.state='active' ORDER BY u.first_name`,
    [p.organizationId])).rows;
  const levels = (await pool.query(
    `SELECT ordinal, name FROM taxonomy_levels WHERE organization_id=$1 ORDER BY ordinal`,
    [p.organizationId])).rows;

  const recent = (await pool.query(
    `SELECT x.*, f.name AS form_name, l.reference
       FROM form_submissions x
       JOIN public_forms f ON f.id = x.form_id
       LEFT JOIN leads l ON l.id = x.lead_id
      WHERE x.organization_id = $1 ${editing ? 'AND x.form_id = $2' : ''}
      ORDER BY x.created_at DESC LIMIT 25`,
    editing ? [p.organizationId, editing.id] : [p.organizationId])).rows;

  const chosen = new Map<string, boolean>(
    ((editing?.fields ?? []) as { fieldId: string; required?: boolean }[])
      .map((f) => [f.fieldId, f.required === true]));
  const order = new Map<string, number>(
    ((editing?.fields ?? []) as { fieldId: string }[]).map((f, i) => [f.fieldId, i + 1]));

  const candidates = [
    ...Object.entries(CORE_FORM_FIELDS).map(([key, def]) => ({
      id: key, label: def.label, type: def.type, group: 'Contact details',
    })),
    ...active
      .filter((f) => (f.contexts ?? []).includes('public_form') || (f.contexts ?? []).includes('crm'))
      .map((f) => ({ id: f.id, label: f.label, type: f.type, group: 'From the field registry' })),
  ];

  return (
    <Shell
      active="/admin/forms" title="Forms" principal={p}
      subtitle={isEditing ? 'Building a public enquiry form' : `${forms.length} public form(s) · one field registry, four rendering surfaces`}
      actions={canEdit && !isEditing
        ? <Link className="btn p" href="/admin/forms?edit=new">New public form</Link>
        : <Link className="btn" href="/admin/forms">Back to forms</Link>}
    >
      {sp.error ? <Note tone="danger">{sp.error}</Note> : null}
      {sp.ok ? <Note tone="ok">{sp.ok}</Note> : null}

      {isEditing ? (
        <>
          <Note>
            A form is a <strong>selection from the field registry</strong>, not a second definition
            of the same fields. Relabel a field once and it is relabelled here; retire it and it
            stops appearing on this page rather than quietly collecting into a column nothing reads.
          </Note>

          <form action={saveForm} className="form">
            {editing ? <input type="hidden" name="id" value={editing.id} /> : null}

            <Card title="The page itself">
              <div className="row">
                <label style={{ flex: 1 }}>Internal name
                  <input name="name" defaultValue={editing?.name ?? ''} required maxLength={120}
                    placeholder="UI/UX enquiry — website" />
                </label>
                <label style={{ flex: 1 }}>Web address
                  <input name="slug" defaultValue={editing?.slug ?? ''} placeholder="ui-ux-enquiry" />
                  <span className="muted">Published at <code>/f/…</code>. Letters, numbers and dashes.</span>
                </label>
              </div>
              <label>Headline
                <input name="headline" defaultValue={editing?.headline ?? ''} required maxLength={200}
                  placeholder="Tell us about yourself" />
              </label>
              <label>Introduction
                <textarea name="intro" rows={3} defaultValue={editing?.intro ?? ''}
                  placeholder="Why filling this in is worth two minutes of their time." />
              </label>
              <div className="row">
                <label style={{ flex: 1 }}>Button
                  <input name="submitLabel" defaultValue={editing?.submit_label ?? 'Request a callback'} />
                </label>
                <label className="inline" style={{ alignSelf: 'end', paddingBottom: 8 }}>
                  <input type="checkbox" name="active" defaultChecked={editing ? editing.active : true} />
                  <span>Accepting submissions</span>
                </label>
              </div>
            </Card>

            <Card title="What it asks for"
              note="Tick a field to put it on the page, tick Required to insist on it, and number the fields to order them. A form must collect a phone number or an email address — a submission nobody can reply to is not a lead.">
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: 60 }}>On form</th>
                      <th style={{ width: 76 }}>Required</th>
                      <th style={{ width: 70 }}>Order</th>
                      <th>Field</th>
                      <th style={{ width: 110 }}>Type</th>
                      <th style={{ width: 180 }}>Where it comes from</th>
                    </tr>
                  </thead>
                  <tbody>
                    {candidates.map((c) => (
                      <tr key={c.id}>
                        <td><input type="checkbox" name="include" value={c.id}
                          defaultChecked={chosen.has(c.id)} aria-label={`Include ${c.label}`} /></td>
                        <td><input type="checkbox" name="required" value={c.id}
                          defaultChecked={chosen.get(c.id) === true} aria-label={`${c.label} required`} /></td>
                        <td><input type="number" name={`pos.${c.id}`} min={1} max={99}
                          defaultValue={order.get(c.id) ?? ''} style={{ width: 56 }}
                          aria-label={`${c.label} position`} /></td>
                        <td>{c.label}</td>
                        <td className="muted">{c.type}</td>
                        <td className="muted">{c.group}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card title="Where a submission lands"
              note="Attribution is bound to the form, never supplied by the page. A page that could name its own source would let anyone with the URL forge the numbers every marketing decision is made on.">
              <div className="row">
                <label style={{ flex: 1 }}>Attribution
                  <select name="channelGroupId" defaultValue={editing?.channel_group_id ?? ''}>
                    <option value="">— none —</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>{g.channel} › {g.source}</option>
                    ))}
                  </select>
                </label>
                <label style={{ flex: 1 }}>Campaign
                  <input name="campaign" defaultValue={editing?.campaign ?? ''} placeholder="spring-intake" />
                </label>
              </div>
              <div className="row">
                <label style={{ flex: 1 }}>Opening stage
                  <select name="stageId" defaultValue={editing?.stage_id ?? ''}>
                    <option value="">— the pipeline default —</option>
                    {stages.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
                  </select>
                </label>
                <label style={{ flex: 1 }}>Owner
                  <select name="assigneeId" defaultValue={editing?.assignee_id ?? ''}>
                    <option value="">— leave to the routing rules —</option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {[m.first_name, m.last_name].filter(Boolean).join(' ')}
                      </option>
                    ))}
                  </select>
                </label>
                <label style={{ flex: 1 }}>Course picker
                  <select name="taxonomyLevelOrdinal" defaultValue={editing?.taxonomy_level_ordinal ?? ''}>
                    <option value="">— do not ask —</option>
                    {levels.map((l) => (
                      <option key={l.ordinal} value={l.ordinal}>Ask at level {l.ordinal}: {l.name}</option>
                    ))}
                  </select>
                </label>
              </div>
            </Card>

            <Card title="Consent and what they see afterwards">
              <label>Consent wording
                <input name="consentText" defaultValue={editing?.consent_text ?? 'I agree to be contacted about this enquiry.'} />
              </label>
              <div className="row">
                <label style={{ flex: 1 }}>Thank-you headline
                  <input name="successHeadline" defaultValue={editing?.success_headline ?? 'Thank you — we have your details.'} />
                </label>
                <label style={{ flex: 1 }}>Redirect instead (optional)
                  <input name="redirectUrl" defaultValue={editing?.redirect_url ?? ''} placeholder="https://…/thank-you" />
                </label>
              </div>
              <label>Thank-you text
                <textarea name="successBody" rows={2} defaultValue={editing?.success_body ?? ''}
                  placeholder="What happens next, and when." />
              </label>
            </Card>

            <div className="bar">
              <button className="btn p" type="submit" disabled={!canEdit}>
                {editing ? 'Save form' : 'Create form'}
              </button>
              {editing ? (
                <a className="btn" href={`/f/${editing.slug}`} target="_blank" rel="noreferrer">
                  Open the live page ↗
                </a>
              ) : null}
            </div>
          </form>

          {editing ? (
            <>
              <Card title="Put it on the website"
                note="An iframe rather than a script: it needs no build step on the marketing site, it cannot be broken by their CSS, and it carries no third-party JavaScript onto their pages.">
                <pre className="snippet">{`<iframe
  src="/f/${editing.slug}"
  title="${editing.headline.replace(/"/g, '&quot;')}"
  style="width:100%;max-width:560px;height:760px;border:0"
  loading="lazy"></iframe>`}</pre>
                <span className="muted">
                  Replace <code>/f/{editing.slug}</code> with the full address this CRM is served
                  from. The page is marked <code>noindex</code>, so it will not compete with the
                  marketing site in search results.
                </span>
              </Card>

              <Card title={`Submissions (${recent.length} most recent)`}>
                <DataTable
                  rows={recent} getKey={(r) => r.id}
                  empty="Nothing has come through this form yet."
                  columns={[
                    { header: 'When', cell: (r) => fmtDateTime(r.created_at) },
                    { header: 'Outcome', cell: (r) => <StatusPill status={r.outcome} /> },
                    { header: 'Lead', cell: (r) => (r.lead_id
                      ? <Link href={`/leads/${r.lead_id}`}>{r.reference ?? 'open'}</Link>
                      : <span className="muted">—</span>) },
                    { header: 'Why not', cell: (r) => r.reason ?? <span className="muted">—</span> },
                    { header: 'Sent', cell: (r) => (
                      <span className="muted" style={{ whiteSpace: 'normal' }}>
                        {Object.entries(r.payload ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ') || '—'}
                      </span>
                    ) },
                  ]}
                />
              </Card>

              {canEdit ? (
                <div className="bar">
                  <form action={toggleForm} className="inline">
                    <input type="hidden" name="id" value={editing.id} />
                    <button className="btn" type="submit">
                      {editing.active ? 'Close this form' : 'Reopen this form'}
                    </button>
                  </form>
                  <form action={deleteForm} className="inline">
                    <input type="hidden" name="id" value={editing.id} />
                    <button className="btn destructive" type="submit">Delete</button>
                  </form>
                  <span className="muted">
                    A form with submissions on record cannot be deleted — that history is the
                    evidence behind every attribution report that touches it. Close it instead.
                  </span>
                </div>
              ) : null}
            </>
          ) : null}
        </>
      ) : (
        <>
          <Card title="Public forms"
            note="Each one is a page a stranger can open, bound to an attribution combination so every submission through it is attributed without anyone tagging anything by hand.">
            <DataTable
              rows={forms} getKey={(f) => f.id}
              empty="No public forms yet. Create one and it is live immediately."
              columns={[
                { header: 'Form', cell: (f) => (canEdit
                  ? <Link href={`/admin/forms?edit=${f.id}`} className="leadname">{f.name}</Link>
                  : f.name) },
                { header: 'Address', cell: (f) => (
                  <a href={`/f/${f.slug}`} target="_blank" rel="noreferrer"><code>/f/{f.slug}</code></a>
                ) },
                { header: 'State', cell: (f) => <StatusPill status={f.active ? 'open' : 'closed'} /> },
                { header: 'Fields', align: 'right', cell: (f) => (f.fields ?? []).length },
                { header: 'Submissions', align: 'right', cell: (f) => f.total },
                { header: 'Leads', align: 'right', cell: (f) => f.leads },
                { header: 'Refused', align: 'right', cell: (f) => (Number(f.rejected)
                  ? <span className="warn">{f.rejected}</span> : 0) },
                { header: 'Last', cell: (f) => (f.last_at ? fmtDateTime(f.last_at) : <span className="muted">—</span>) },
              ]}
            />
          </Card>

          {recent.length ? (
            <Card title="Everything that has come through, lately"
              note="Refusals are kept, not dropped. A form that silently discards what it does not like is indistinguishable from one that is broken, and the person who filled it in is gone either way.">
              <DataTable
                rows={recent} getKey={(r) => r.id} empty="Nothing yet."
                columns={[
                  { header: 'When', cell: (r) => fmtDateTime(r.created_at) },
                  { header: 'Form', cell: (r) => r.form_name },
                  { header: 'Outcome', cell: (r) => <StatusPill status={r.outcome} /> },
                  { header: 'Lead', cell: (r) => (r.lead_id
                    ? <Link href={`/leads/${r.lead_id}`}>{r.reference ?? 'open'}</Link>
                    : <span className="muted">—</span>) },
                  { header: 'Why not', cell: (r) => r.reason ?? <span className="muted">—</span> },
                ]}
              />
            </Card>
          ) : null}

          <Note tone="ok">
            There is no separate form builder per surface. A form is the field registry filtered by
            context, which is why a field can be mandatory in one journey and optional in another
            without being duplicated.
          </Note>

          {([
            ['public_form', 'Enquiry form', 'The public capture surface. Bound to an attribution combination, so every submission is attributed.'],
            ['quick_add', 'Quick add', 'The abbreviated in-CRM creation form.'],
            ['application', 'Application', 'The applicant-facing multi-step application.'],
            ['crm', 'CRM record', 'Everything visible on the lead record itself.'],
          ] as [string, string, string][]).map(([ctx, title, note]) => {
            const list = active.filter((f) => (f.contexts ?? []).includes(ctx));
            return (
              <Card key={ctx} title={`${title} — ${list.length} fields`} note={note}>
                <DataTable
                  rows={list} getKey={(f) => f.id} empty="No fields on this surface."
                  columns={[
                    { header: 'Label', cell: (f) => f.label },
                    { header: 'Key', cell: (f) => <code>{f.key}</code> },
                    { header: 'Type', cell: (f) => f.type },
                    { header: 'Required in', cell: (f) => {
                      const req = ((f.validation ?? {}) as { required?: Record<string, boolean> }).required ?? {};
                      const on = Object.entries(req).filter(([, v]) => v).map(([k]) => k);
                      return on.length ? on.join(', ') : <span className="muted">optional</span>;
                    } },
                    { header: 'PII', cell: (f) => (f.piiClass === 'none' ? <span className="muted">—</span> : f.piiClass) },
                  ]}
                />
              </Card>
            );
          })}
        </>
      )}
    </Shell>
  );
}
