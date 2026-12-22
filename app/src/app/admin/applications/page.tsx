/**
 * The application layer, on one screen.
 *
 * The previous CRM spread this across seven: application forms, application fields,
 * application payment, course fee, application setup, editable fields and portal
 * setup. They are six tabs here rather than seven routes, because they are one
 * subject — what an applicant fills in, what it costs, when it closes, and what
 * they see while they do it — and because two of the seven (application fields
 * and the CRM's own fields) were the same registry described twice.
 */
import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Stats, Empty, Flash, fmtDate, fmtDateTime, fmtMoney, relative } from '@/components/ui';
import { pool } from '@/db/client';
import { renderReference, TOKENS } from '@/lib/applications/reference';
import { unconfigured, orderComponents } from '@/lib/fees/resolve';
import {
  saveApplicationForm, publishApplicationForm, saveCycle, saveFeeSchedule,
  saveNumberFormat, reopenApplications, savePortalSettings,
} from './actions';

export const dynamic = 'force-dynamic';

const BASE = '/admin/applications';
const TABS = ['forms', 'fees', 'cycle', 'numbering', 'reopen', 'portal'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  forms: 'Forms', fees: 'Fees', cycle: 'Admissions cycle',
  numbering: 'Numbering', reopen: 'Re-open fields', portal: 'Student portal',
};
const COMPONENTS = ['application', 'registration', 'course', 'installment'] as const;

export default async function ApplicationsAdminPage({ searchParams }: {
  searchParams: Promise<{ tab?: string; edit?: string; ok?: string; error?: string }>;
}) {
  const p = await requirePermission('config.manage');
  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(sp.tab ?? '') ? sp.tab as Tab : 'forms';
  const href = (t: Tab) => `${BASE}?tab=${t}`;

  const org = (await pool.query(
    `SELECT name, application_number_format AS fmt, application_number_next AS next,
            portal_settings AS portal
       FROM organizations WHERE id=$1`, [p.organizationId])).rows[0];
  const portal = (org?.portal ?? {}) as Record<string, unknown>;

  const forms = (await pool.query(
    `SELECT f.*,
            (SELECT count(*)::int FROM applications a WHERE a.form_id = f.id) AS submissions
       FROM application_forms f WHERE f.organization_id=$1 ORDER BY f.active DESC, f.name`,
    [p.organizationId])).rows;

  const courses = (await pool.query(
    `SELECT tn.id, tn.name FROM taxonomy_nodes tn
      WHERE tn.organization_id=$1 AND tn.active
        AND NOT EXISTS (SELECT 1 FROM taxonomy_nodes c WHERE c.parent_id = tn.id)
      ORDER BY tn.name`, [p.organizationId])).rows as { id: string; name: string }[];

  const schedules = (await pool.query(
    `SELECT id, taxonomy_node_id AS "taxonomyNodeId", component::text AS component,
            amount, currency, varies_by_field_ids AS "variesByFieldIds", variants, active
       FROM fee_schedules WHERE organization_id=$1`, [p.organizationId])).rows;

  const cycles = (await pool.query(
    `SELECT * FROM application_cycles WHERE organization_id=$1`, [p.organizationId])).rows;
  const cycleFor = new Map(cycles.map((c) => [c.taxonomy_node_id as string, c]));

  const appFields = (await pool.query(
    `SELECT id, label, key, type::text AS type, validation
       FROM fields WHERE organization_id=$1 AND active
         AND contexts @> '["application"]'::jsonb
      ORDER BY label`, [p.organizationId])).rows;
  const allFields = (await pool.query(
    `SELECT id, label, key FROM fields WHERE organization_id=$1 AND active ORDER BY label`,
    [p.organizationId])).rows;
  // Only a field with a fixed option list can price anything — a free-text answer
  // cannot be matched against a variant without inviting a typo to change a price.
  const priceable = appFields.filter((f) => ['select', 'boolean', 'taxonomy'].includes(f.type as string));

  const reopens = (await pool.query(
    `SELECT r.*, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS actor
       FROM application_reopens r
       LEFT JOIN user_org_memberships m ON m.id=r.actor_id
       LEFT JOIN users u ON u.id=m.user_id
      WHERE r.organization_id=$1 ORDER BY r.created_at DESC LIMIT 25`, [p.organizationId])).rows;

  const templates = (await pool.query(
    `SELECT id, name, channel FROM templates WHERE organization_id=$1 AND active ORDER BY channel, name`,
    [p.organizationId])).rows;
  const enquiryForms = (await pool.query(
    `SELECT slug, name FROM public_forms WHERE organization_id=$1 AND active ORDER BY name`,
    [p.organizationId])).rows;

  const editing = sp.edit === 'new' ? 'new' : forms.find((f) => f.id === sp.edit) ?? null;
  const form = typeof editing === 'object' ? editing : null;
  const pages = ((form?.pages ?? []) as { title: string; fields: { fieldId: string; required: boolean }[] }[]);

  const gaps = unconfigured(courses, schedules);
  const live = forms.filter((f) => f.published_at && f.active).length;
  const noExpiry = courses.filter((c) => !cycleFor.get(c.id)?.expires_at).length;

  return (
    <Shell active={BASE} principal={p} title="Applications"
      subtitle="What an applicant fills in, what it costs, and when it closes">

      <Flash ok={sp.ok} error={sp.error} back={href(tab)} />

      <Stats items={[
        { label: 'Live forms', value: live },
        { label: 'Courses', value: courses.length },
        { label: 'Fees not set', value: gaps.length, tone: gaps.length ? 'warn' : undefined },
        { label: 'No closing date', value: noExpiry, tone: noExpiry ? 'warn' : undefined },
      ]} />

      {/* The incomplete-config banner, which the original did well: name the gap at
          the top of the screen and link straight to the fix. */}
      {gaps.length ? (
        <Note tone="warn">
          <strong>{gaps.length} course{gaps.length === 1 ? ' has' : 's have'} no fee set.</strong>{' '}
          {gaps.slice(0, 4).map((g) => `${g.course} (${g.missing.join(', ')})`).join(' · ')}
          {gaps.length > 4 ? ` and ${gaps.length - 4} more` : ''}.{' '}
          <Link href={href('fees')}>Set them</Link> — an applicant reaching a course with no fee
          cannot be asked for money, and nobody finds out until they try.
        </Note>
      ) : null}

      <div className="views">
        {TABS.map((t) => (
          <a key={t} href={href(t)} className={t === tab ? 'on' : ''}>{TAB_LABEL[t]}</a>
        ))}
      </div>

      {/* ── FORMS ─────────────────────────────────────────────────────── */}
      {tab === 'forms' ? (
        <>
          <Card title={editing ? (form ? `Edit ${form.name}` : 'New application form') : 'Application forms'}
            note="Fields come from the one registry the CRM uses. A field appears here because it is marked for the application context on the Fields screen — there is deliberately no second registry to drift out of step."
            actions={editing
              ? <Link className="btn" href={href('forms')}>Cancel</Link>
              : <Link className="btn primary" href={`${href('forms')}&edit=new`}>New form</Link>}>

            {editing ? (
              appFields.length === 0 ? (
                <Note tone="warn">
                  No field is marked for the application context yet. Open{' '}
                  <Link href="/admin/fields">Fields</Link> and tick <code>application</code> on the
                  ones an applicant should fill in.
                </Note>
              ) : (
                <form action={saveApplicationForm} className="form">
                  {form ? <input type="hidden" name="id" value={form.id} /> : null}
                  <div className="row">
                    <label style={{ flex: 2 }}>Name
                      <input type="text" name="name" defaultValue={form?.name ?? ''} required
                        placeholder="UI/UX Admission Application" />
                    </label>
                    <label style={{ flex: 1 }}>Web address<span>Left blank, it follows the name.</span>
                      <input type="text" name="slug" defaultValue={form?.slug ?? ''} placeholder="ui-ux-admission" />
                    </label>
                  </div>
                  <label>Description<span>Internal note.</span>
                    <input type="text" name="description" defaultValue={form?.description ?? ''} />
                  </label>
                  <label>Introduction<span>Shown to the applicant before the first question.</span>
                    <textarea name="intro" rows={2} defaultValue={form?.intro ?? ''} />
                  </label>
                  <label>After they submit
                    <textarea name="successMessage" rows={2} defaultValue={form?.success_message ?? ''}
                      placeholder="Thank you. We will review your application and be in touch within five working days." />
                  </label>

                  <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
                    <span className="muted" style={{ fontSize: 12 }}>Courses this form accepts:</span>
                    {courses.map((c) => (
                      <label className="inline" key={c.id}>
                        <input type="checkbox" name="node" value={c.id}
                          defaultChecked={((form?.applies_to_node_ids ?? []) as string[]).includes(c.id)} /> {c.name}
                      </label>
                    ))}
                    <span className="muted" style={{ fontSize: 12 }}>None ticked means every course.</span>
                  </div>

                  <h3 style={{ fontSize: 14, margin: '16px 0 2px' }}>Pages</h3>
                  <p className="muted" style={{ fontSize: 12, margin: 0 }}>
                    A page is a step the applicant sees. A page with nothing ticked disappears
                    rather than becoming an empty step to click through.
                  </p>
                  {[0, 1, 2, 3].map((n) => {
                    const pg = pages[n];
                    return (
                      <div key={n} style={{ border: '1px solid var(--line)', borderRadius: 8, padding: 10, marginTop: 8 }}>
                        <label>Page {n + 1} heading
                          <input type="text" name={`p${n}title`} defaultValue={pg?.title ?? ''}
                            placeholder={n === 0 ? 'About you' : ''} />
                        </label>
                        <div style={{ marginTop: 6, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 4 }}>
                          {appFields.map((f) => {
                            const on = pg?.fields.some((x) => x.fieldId === f.id) ?? false;
                            const req = pg?.fields.find((x) => x.fieldId === f.id)?.required ?? false;
                            return (
                              <span key={f.id} className="bar" style={{ gap: 6 }}>
                                <label className="inline">
                                  <input type="checkbox" name={`p${n}field`} value={f.id} defaultChecked={on} />
                                  <span>{f.label}</span>
                                </label>
                                <label className="inline muted" style={{ fontSize: 11 }}>
                                  <input type="checkbox" name={`p${n}required`} value={f.id} defaultChecked={req} />
                                  <span>required</span>
                                </label>
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}

                  <div className="row" style={{ gap: 16, marginTop: 10 }}>
                    <label className="inline">
                      <input type="checkbox" name="showOnPortal" defaultChecked={form ? form.show_on_portal : true} />
                      <span>List it on the student portal</span>
                    </label>
                    <label className="inline">
                      <input type="checkbox" name="active" defaultChecked={form ? form.active : true} />
                      <span>Active</span>
                    </label>
                  </div>

                  <div className="formacts">
                    <button className="btn primary" type="submit">Save form</button>
                    {form ? (
                      <a className="btn" target="_blank" rel="noreferrer" href={`/apply/${form.slug}`}>Preview</a>
                    ) : null}
                  </div>
                </form>
              )
            ) : forms.length === 0 ? (
              <Empty title="No application forms yet"
                action={<Link className="btn primary" href={`${href('forms')}&edit=new`}>Build one</Link>}>
                An application form is the step between an enquiry and an offer.
              </Empty>
            ) : (
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr><th>Form</th><th>Address</th><th>Status</th><th>Fields</th><th>Applications</th><th /></tr>
                  </thead>
                  <tbody>
                    {forms.map((f) => {
                      const edited = f.published_at && new Date(f.updated_at as string) > new Date(f.published_at as string);
                      const count = ((f.pages ?? []) as { fields: unknown[] }[]).reduce((n, pg) => n + pg.fields.length, 0);
                      return (
                        <tr key={f.id} style={{ opacity: f.active ? 1 : 0.55 }}>
                          <td>
                            <strong>{f.name}</strong>
                            {f.description ? <div className="muted" style={{ fontSize: 12 }}>{f.description}</div> : null}
                          </td>
                          <td className="muted"><code>/apply/{f.slug}</code></td>
                          <td>
                            {!f.published_at ? <span className="pill">draft</span>
                              : edited ? <span className="pill warn">edited since publishing</span>
                              : <span className="pill ok">latest changes are live</span>}
                            {!f.show_on_portal ? <span className="pill" style={{ marginLeft: 6 }}>hidden from portal</span> : null}
                          </td>
                          <td className="right">{count}</td>
                          <td className="right">{Number(f.submissions ?? 0)}</td>
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <Link className="btn" href={`${href('forms')}&edit=${f.id}`}>Edit</Link>{' '}
                            <form action={publishApplicationForm} style={{ display: 'inline' }}>
                              <input type="hidden" name="id" value={f.id} />
                              <input type="hidden" name="down" value={f.published_at ? '1' : '0'} />
                              <button className="btn" type="submit">{f.published_at ? 'Unpublish' : 'Publish'}</button>
                            </form>{' '}
                            <a className="btn" target="_blank" rel="noreferrer" href={`/apply/${f.slug}`}>Open</a>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      ) : null}

      {/* ── FEES ──────────────────────────────────────────────────────── */}
      {tab === 'fees' ? (
        <Card title="Fees, per course"
          note="Application fee, registration amount and course fee are three components of one model, not three screens. A fee may vary by an applicant's own answers.">
          <Note>
            <strong>A fee can be a function of the form.</strong> Tick the fields it varies by,
            then add the special rates underneath — a working professional paying a different
            application fee from a student is a rule, not a manual edit. Leaving it as a rule is
            what stops a ₹1 test fee surviving into production because somebody edited a price by
            hand and never edited it back.
          </Note>
          {courses.length === 0 ? (
            <Empty title="No courses yet"
              action={<Link className="btn primary" href="/admin/taxonomy">Add courses</Link>}>
              Fees hang off the course they are charged for.
            </Empty>
          ) : courses.map((c) => {
            const mine = orderComponents(schedules.filter((s) => s.taxonomyNodeId === c.id));
            return (
              <div key={c.id} style={{ borderTop: '1px solid var(--line)', paddingTop: 12, marginTop: 12 }}>
                <h3 style={{ fontSize: 14, margin: '0 0 6px' }}>{c.name}</h3>
                <div className="bar" style={{ gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
                  {COMPONENTS.map((comp) => {
                    const row = mine.find((s) => s.component === comp);
                    return (
                      <span key={comp} className="pill" title={comp}>
                        {comp}: {row ? fmtMoney(Number(row.amount), row.currency as string) : <span className="warn">not set</span>}
                        {row && (row.variants as unknown[]).length
                          ? <span className="muted"> · {(row.variants as unknown[]).length} special rates</span>
                          : null}
                      </span>
                    );
                  })}
                </div>
                <form action={saveFeeSchedule} className="form">
                  <input type="hidden" name="nodeId" value={c.id} />
                  <div className="row">
                    <label style={{ flex: 1 }}>Fee type
                      <select name="component" defaultValue="application">
                        {COMPONENTS.map((x) => <option key={x} value={x}>{x}</option>)}
                      </select>
                    </label>
                    <label style={{ flex: 1 }}>Standard amount
                      <input type="number" name="amount" min={0} step="0.01" required placeholder="1000.00" />
                    </label>
                  </div>
                  {priceable.length ? (
                    <>
                      <div className="row" style={{ gap: 14, flexWrap: 'wrap' }}>
                        <span className="muted" style={{ fontSize: 12 }}>Varies by:</span>
                        {priceable.map((f) => (
                          <label className="inline" key={f.id}>
                            <input type="checkbox" name="variesBy" value={f.id} /> {f.label}
                          </label>
                        ))}
                      </div>
                      {[0, 1, 2].map((n) => (
                        <div className="row" key={n}>
                          <label style={{ flex: 2 }}>When
                            <select name={`v${n}field`} defaultValue="">
                              <option value="">— no special rate —</option>
                              {priceable.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                            </select>
                          </label>
                          <label style={{ flex: 2 }}>is
                            <input type="text" name={`v${n}value`} placeholder="working_professional" />
                          </label>
                          <label style={{ flex: 1 }}>charge
                            <input type="number" name={`v${n}amount`} min={0} step="0.01" />
                          </label>
                        </div>
                      ))}
                    </>
                  ) : (
                    <p className="muted" style={{ fontSize: 12 }}>
                      No application field has a fixed option list yet, so there is nothing a fee
                      could vary by. A free-text answer cannot price anything without letting a
                      typo change what somebody is charged.
                    </p>
                  )}
                  <div><button className="btn p" type="submit">Save this fee</button></div>
                </form>
              </div>
            );
          })}
        </Card>
      ) : null}

      {/* ── CYCLE ─────────────────────────────────────────────────────── */}
      {tab === 'cycle' ? (
        <Card title="Admissions cycle"
          note="When applications open and close for each course, and how many seats there are.">
          <Note>
            A closing date is not decoration: it closes the form, it is what reminder automations
            count down to, and it is the cut-off every intake report is measured against. Every
            course in the product we replaced had this unset.
          </Note>
          {courses.map((c) => {
            const cy = cycleFor.get(c.id);
            const expired = cy?.expires_at && new Date(cy.expires_at as string) < new Date();
            return (
              <form action={saveCycle} className="form" key={c.id}
                style={{ borderTop: '1px solid var(--line)', paddingTop: 10, marginTop: 10 }}>
                <input type="hidden" name="nodeId" value={c.id} />
                <div className="row" style={{ alignItems: 'end' }}>
                  <span style={{ flex: 2 }}>
                    <strong>{c.name}</strong>
                    {expired ? <span className="pill warn" style={{ marginLeft: 6 }}>closed</span> : null}
                    {cy?.expires_at && !expired
                      ? <div className="muted" style={{ fontSize: 12 }}>closes {relative(cy.expires_at as Date)}</div>
                      : null}
                  </span>
                  <label style={{ flex: 1 }}>Opens
                    <input type="datetime-local" name="opensAt"
                      defaultValue={cy?.opens_at ? new Date(cy.opens_at as string).toISOString().slice(0, 16) : ''} />
                  </label>
                  <label style={{ flex: 1 }}>Closes
                    <input type="datetime-local" name="expiresAt"
                      defaultValue={cy?.expires_at ? new Date(cy.expires_at as string).toISOString().slice(0, 16) : ''} />
                  </label>
                  <label style={{ flex: 1 }}>Seats
                    <input type="number" name="seats" min={0} defaultValue={cy?.seats ?? ''} />
                  </label>
                  <button className="btn" type="submit">Save</button>
                </div>
              </form>
            );
          })}
        </Card>
      ) : null}

      {/* ── NUMBERING ─────────────────────────────────────────────────── */}
      {tab === 'numbering' ? (
        <Card title="Application numbers"
          note="What an applicant quotes on the phone. A uuid is not that.">
          <form action={saveNumberFormat} className="form">
            <label>Format
              <span>
                Tokens: {TOKENS.map((t) => <code key={t.token} style={{ marginRight: 8 }}>{t.token}</code>)}
              </span>
              <input type="text" name="format" defaultValue={org?.fmt ?? 'APP-{YYYY}-{00000}'} required />
            </label>
            <div className="kvrow">
              <span>Next application will be</span>
              <span><strong>{renderReference(String(org?.fmt ?? 'APP-{YYYY}-{00000}'), Number(org?.next ?? 1))}</strong></span>
            </div>
            <Note>
              Changing the format changes the <strong>next</strong> number. References already
              issued keep the number the applicant was given — renumbering somebody&rsquo;s
              application after they have written it on a form is not a rename, it is a different
              application.
            </Note>
            <div><button className="btn primary" type="submit">Save format</button></div>
          </form>
        </Card>
      ) : null}

      {/* ── REOPEN ────────────────────────────────────────────────────── */}
      {tab === 'reopen' ? (
        <>
          <Card title="Re-open fields on submitted applications"
            note="A submitted application is locked. This unlocks named fields for a named cohort — nothing wider.">
            <Note>
              The case this exists for: a board changes its mark-sheet format and three hundred
              applicants need to re-enter one field. The alternatives are reopening everything or
              editing three hundred records by hand, and both are worse. Every unlock is counted,
              attributed and kept below.
            </Note>
            <form action={reopenApplications} className="form">
              <div className="row" style={{ gap: 14, flexWrap: 'wrap' }}>
                <span className="muted" style={{ fontSize: 12 }}>Unlock:</span>
                {allFields.map((f) => (
                  <label className="inline" key={f.id}>
                    <input type="checkbox" name="field" value={f.id} /> {f.label}
                  </label>
                ))}
              </div>
              <div className="row">
                <label style={{ flex: 1 }}>Applications with status
                  <select name="status" defaultValue="">
                    <option value="">any submitted status</option>
                    {['submitted', 'under_review', 'offered', 'accepted'].map((s) => (
                      <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>
                    ))}
                  </select>
                </label>
                <label style={{ flex: 1 }}>On course
                  <select name="nodeId" defaultValue="">
                    <option value="">every course</option>
                    {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </label>
                <label style={{ flex: 1 }}>Tell them<span>Optional, and governed like any send.</span>
                  <select name="templateId" defaultValue="">
                    <option value="">do not notify</option>
                    {templates.map((t) => <option key={t.id} value={t.id}>{t.channel} · {t.name}</option>)}
                  </select>
                </label>
              </div>
              <label>Why<span>Recorded against the unlock. Required.</span>
                <input type="text" name="reason" required
                  placeholder="CBSE changed the mark-sheet format for the 2026 cohort" />
              </label>
              <div><button className="btn primary" type="submit">Unlock these fields</button></div>
            </form>
          </Card>

          <Card title="Re-open history" note="Every unlock, who did it and why.">
            {reopens.length === 0 ? (
              <Empty title="Nothing re-opened yet">
                When an unlock happens it is recorded here permanently.
              </Empty>
            ) : (
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr><th>When</th><th>Fields</th><th>Cohort</th><th>Applications</th><th>Notified</th><th>By</th><th>Why</th></tr>
                  </thead>
                  <tbody>
                    {reopens.map((r) => (
                      <tr key={r.id}>
                        <td className="muted">{fmtDateTime(r.created_at)}</td>
                        <td>{((r.field_ids ?? []) as string[]).map((id) =>
                          allFields.find((f) => f.id === id)?.label ?? id).join(', ')}</td>
                        <td className="muted">{r.cohort_label}</td>
                        <td className="right">{r.application_count}</td>
                        <td className="right">{r.notified_count}</td>
                        <td className="muted">{r.actor ?? 'system'}</td>
                        <td className="muted">{r.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      ) : null}

      {/* ── PORTAL ────────────────────────────────────────────────────── */}
      {tab === 'portal' ? (
        <Card title="Student portal"
          note="What an applicant sees when they sign in to check on their own application."
          actions={<a className="btn" target="_blank" rel="noreferrer" href="/portal">Open it</a>}>
          <Note>
            Sign-in is a one-time code to the email or phone already on the lead — no password.
            A portal that stores an applicant&rsquo;s password is a portal that eventually leaks
            one, and they already proved they hold that address when they enquired.
          </Note>
          <form action={savePortalSettings} className="form">
            <label className="inline">
              <input type="checkbox" name="portalEnabled" defaultChecked={portal.enabled === true} />
              <span>The portal is open to applicants</span>
            </label>
            <div className="row">
              <label style={{ flex: 2 }}>Name shown to applicants
                <span>On the sign-in page, on receipts, and throughout.</span>
                <input type="text" name="displayName" defaultValue={String(portal.displayName ?? org?.name ?? '')} />
              </label>
              <label className="inline" style={{ alignSelf: 'end', paddingBottom: 10 }}>
                <input type="checkbox" name="showLogo" defaultChecked={portal.showLogo !== false} />
                <span>Show the logo</span>
              </label>
            </div>
            <label>Heading
              <input type="text" name="heading" defaultValue={String(portal.heading ?? '')}
                placeholder="Your application" />
            </label>
            <label>Introduction
              <textarea name="portalIntro" rows={2} defaultValue={String(portal.intro ?? '')} />
            </label>
            <div className="row">
              <label style={{ flex: 1 }}>Help heading
                <input type="text" name="helpTitle" defaultValue={String(portal.helpTitle ?? '')}
                  placeholder="Need a hand?" />
              </label>
              <label style={{ flex: 1 }}>Support email
                <input type="text" name="supportEmail" defaultValue={String(portal.supportEmail ?? '')} />
              </label>
              <label style={{ flex: 1 }}>Support phone
                <input type="text" name="supportPhone" defaultValue={String(portal.supportPhone ?? '')} />
              </label>
            </div>
            <label>Help text
              <textarea name="helpBody" rows={3} defaultValue={String(portal.helpBody ?? '')} />
            </label>
            <label>Register button points at
              <span>
                So a self-registration is attributed through the same channel, source and medium
                model as every other lead rather than arriving with no attribution at all.
              </span>
              <select name="registerFormSlug" defaultValue={String(portal.registerFormSlug ?? '')}>
                <option value="">no register button</option>
                {enquiryForms.map((f) => <option key={f.slug} value={f.slug}>{f.name} (/f/{f.slug})</option>)}
              </select>
            </label>
            <div className="row" style={{ gap: 16 }}>
              <label className="inline">
                <input type="checkbox" name="showPayments" defaultChecked={portal.showPayments !== false} />
                <span>Show fees and let them pay</span>
              </label>
              <label className="inline">
                <input type="checkbox" name="showDocuments" defaultChecked={portal.showDocuments !== false} />
                <span>Show their documents</span>
              </label>
            </div>
            <div><button className="btn primary" type="submit">Save portal settings</button></div>
          </form>
        </Card>
      ) : null}
    </Shell>
  );
}
