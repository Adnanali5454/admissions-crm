import Link from 'next/link';
import { pageNum } from '@/lib/paging';
import { redirect } from 'next/navigation';
import { and, eq, or, isNull, sql as sqlRaw } from 'drizzle-orm';
import { db } from '@/db/client';
import * as s from '@/db/schema';
import { currentPrincipal } from '@/lib/auth/session';
import { queryLeads } from '@/lib/leads/query';
import { Shell } from '@/components/Shell';
import { IconDownload, IconPhone, IconChat, IconExternal } from '@/components/icons';
import { Avatar, SortHead } from '@/components/ui';
import { FilterBuilder, type BuilderField } from '@/components/FilterBuilder';
import { loadCatalogue, validateConditionSet, type ConditionSet } from '@/lib/conditions';
import { loadFieldOptions } from '@/lib/conditions/options';
import { SelectAll } from '@/components/SelectAll';
import { SelectMatching } from '@/components/SelectMatching';
import { ColumnPicker } from '@/components/ColumnPicker';
import type { ReactNode } from 'react';
import { COLUMN_BY_KEY, cleanColumns } from '@/lib/leads/columns';
import { columnsFor } from '@/lib/leads/field-columns';
import { loadColumns } from '@/lib/leads/column-prefs';
import { saveColumns, resetColumns } from './column-actions';
import { MATCHING_LIMIT } from '@/lib/leads/selection';
import {
  bulkReassign, bulkChangeStage, bulkRechurn, bulkExport, bulkSendMessage,
  bulkUpdateField, bulkPushLead, bulkMetaCapi, bulkRetarget, bulkAiCall,
  bulkPaymentExport, bulkOfferLetters,
} from './actions';
import { RETARGETING, BULK_APPROVAL_THRESHOLD } from '@/lib/leads/bulk';
import { saveView, deleteView, duplicateView, renameView, setViewVisibility } from './view-actions';
import { OWNERSHIP_REASONS } from '@/lib/leads/ownership';
import { showPhone, showEmail } from '@/lib/privacy/mask';

export const dynamic = 'force-dynamic';

function fmt(d: Date | null): string {
  if (!d) return '—';
  return new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

type SP = {
  view?: string; q?: string; page?: string; sort?: string; dir?: string;
  f?: string; viewError?: string; bulkError?: string; bulkOk?: string; per?: string;
};

export default async function LeadsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const p = await currentPrincipal();
  if (!p) redirect('/login');
  const sp = await searchParams;

  // Personal views belong to their owner. Listing every view in the org, as this
  // page first did, quietly published one counsellor's working set to everyone.
  const views = await db.select().from(s.savedViews).where(and(
    eq(s.savedViews.organizationId, p.organizationId),
    eq(s.savedViews.entity, 'lead'),
    or(
      eq(s.savedViews.isShared, true),
      eq(s.savedViews.isSystem, true),
      eq(s.savedViews.ownerId, p.membershipId),
      isNull(s.savedViews.ownerId),
    ),
  ));

  const active = views.find((v) => v.id === sp.view);

  // An ad-hoc filter from the builder wins over the saved view it was opened from,
  // so "open a view, tweak it, apply" behaves the way it reads.
  const catalogue = await loadCatalogue(p.organizationId);
  let adhoc: ConditionSet | null = null;
  let filterError: string | null = null;
  if (sp.f) {
    try {
      const parsed = JSON.parse(sp.f) as ConditionSet;
      const cleaned: ConditionSet = {
        any: (Array.isArray(parsed?.any) ? parsed.any : []).filter((g) => Array.isArray(g.all) && g.all.length > 0),
      };
      const issues = validateConditionSet(cleaned, catalogue);
      if (issues.length) filterError = issues.map((i) => i.message).join(' ');
      else if (cleaned.any.length) adhoc = cleaned;
    } catch {
      filterError = 'That filter could not be read, so every lead is shown.';
    }
  }

  const conditions = adhoc ?? (active?.conditions as ConditionSet | undefined) ?? null;

  // The columns shown: a saved view's own set when it has one, otherwise this person's choice, otherwise the standard nine.
  const myColumns = await loadColumns(p.membershipId, p.organizationId);
  const cols = active?.columns && Array.isArray(active.columns) && (active.columns as unknown[]).length
    ? cleanColumns(active.columns) : myColumns;
  const per = [25, 50, 100].includes(Number(sp.per)) ? Number(sp.per) : 100;

  const { rows, total } = await queryLeads(p, {
    conditions,
    search: sp.q,
    page: pageNum(sp.page),
    pageSize: per,
    extraColumns: cols,
    sortKey: sp.sort,
    sortDir: sp.dir === 'asc' ? 'asc' : 'desc',
  }, catalogue);

  const options = await loadFieldOptions(p.organizationId);
  const builderFields: BuilderField[] = [...catalogue.values()].map((f) => ({
    key: f.key, label: f.label, kind: f.kind, group: f.group, optionsSource: f.optionsSource,
  }));

  const qs = (patch: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    const merged = { view: sp.view, q: sp.q, sort: sp.sort, dir: sp.dir, f: sp.f, per: sp.per, ...patch };
    for (const [k, v] of Object.entries(merged)) if (v) u.set(k, v);
    const str = u.toString();
    return str ? `/leads?${str}` : '/leads';
  };

  // Sorting is a link, not a control: it survives a refresh, it can be sent to
  // a colleague, and it needs no client component to work.
  const dir: 'asc' | 'desc' = sp.dir === 'asc' ? 'asc' : 'desc';
  const sortHref = (sort: string, d: 'asc' | 'desc') => qs({ sort, dir: d, page: undefined });

  const exportHref = (() => {
    const u = new URLSearchParams({ entity: 'leads' });
    if (sp.q) u.set('q', sp.q);
    if (conditions) u.set('conditions', JSON.stringify(conditions));
    return `/api/export?${u.toString()}`;
  })();

  // Owners available for a bulk reassign. Paused members are shown but flagged, because
  // a manager reassigning by hand is allowed to override an automation pause.
  const members = p.permissions.has('lead.bulk')
    ? (await db.execute<{ id: string; first_name: string; last_name: string | null; astate: string }>(
        sqlRaw`SELECT m.id, u.first_name, u.last_name, m.assignment_state AS astate
                 FROM user_org_memberships m JOIN users u ON u.id = m.user_id
                WHERE m.organization_id = ${p.organizationId} AND m.state = 'active'
                ORDER BY u.first_name`,
      )).rows
    : [];

  const canBulk = p.permissions.has('lead.bulk');
  const canMessage = canBulk && p.permissions.has('lead.contact');
  const { templatesFor } = await import('@/lib/messaging/outbound');
  const messageTemplates = canMessage ? await templatesFor(p.organizationId) : [];
  const canMove = canBulk && p.permissions.has('lead.change_stage');
  const canExport = p.permissions.has('lead.export');
  const stages = canMove
    ? (await db.execute<{ id: string; name: string }>(
        sqlRaw`SELECT id, name FROM stages WHERE organization_id = ${p.organizationId}
                ORDER BY sort_order, name`,
      )).rows
    : [];

  // Editable fields for the bulk update control, and the providers that are actually
  // connected for the outward ones. Offering a Snapchat push on an organisation that
  // has never connected Snapchat is an invitation to queue four hundred failures.
  const canEdit = canBulk && p.permissions.has('lead.edit');
  const bulkFields = canEdit
    ? (await db.execute<{ id: string; label: string; type: string; validation: { options?: { value: string; label: string }[] } }>(
        sqlRaw`SELECT id, label, type::text AS type, validation FROM fields
                 WHERE organization_id = ${p.organizationId} AND type <> 'file'
                 ORDER BY label`,
      )).rows
    : [];

  const { loadForAdmin } = await import('@/lib/integrations/store');
  const connected = canBulk ? await loadForAdmin(p.organizationId) : new Map();
  const isLive = (key: string) => {
    const row = connected.get(key);
    return !!row && row.enabled && row.status !== 'failed';
  };
  const pushTargets = canBulk
    ? ['meta_audiences', 'google_ads', 'snapchat_ads', 'inbound_webhook'].filter(isLive)
    : [];
  const retargetTargets = canBulk ? RETARGETING.filter((t) => isLive(t.provider)) : [];

  // Documents that can be produced for a batch. Only the ones actually written —
  // offering "Offer Letter Bulk Download" on an organisation with no offer letter
  // is a button whose only outcome is a 404.
  const printables = canBulk
    ? (await db.execute<{ id: string; name: string; kind: string }>(
        sqlRaw`SELECT id, name, kind FROM printable_templates
                 WHERE organization_id = ${p.organizationId} AND active = true
                 ORDER BY kind, name`,
      )).rows
    : [];
  const capiLive = canBulk && isLive('meta_capi');
  const voiceLive = canMessage && isLive('ai_voice_agent');

  const page = pageNum(sp.page);
  const pages = Math.max(1, Math.ceil(total / per));
  const mayDeleteActive = !!active && !active.isSystem
    && (active.ownerId === p.membershipId || p.permissions.has('report.manage') || p.permissions.has('config.manage'));

  // Core columns keep the layout the list has always had (they combine several values); everything else is one plain value.
  const SORT_FOR: Record<string, string> = { lead: 'first_name', score: 'score.engagement', followup: 'counters.next_follow_up_at', updated: 'updated_at' };
  const headCell = (k: string): ReactNode => {
    const c = COLUMN_BY_KEY.get(k)!;
    const sortKey = SORT_FOR[k] ?? (c.core ? undefined : (c.sort ? k : undefined));
    const right = c.kind === 'number';
    return (
      <th key={k} className={right ? 'right' : undefined} style={{ minWidth: k === 'lead' || k === 'contact' ? 180 : undefined }}
        title={k === 'contacts24h' ? 'Contacts in the last 24 hours' : undefined}>
        {sortKey ? <SortHead label={c.label} column={sortKey} current={sp.sort} dir={dir} href={sortHref} align={right ? 'right' : undefined} /> : c.label}
      </th>
    );
  };
  const extraValue = (k: string, l: (typeof rows)[number]): ReactNode => {
    const c = COLUMN_BY_KEY.get(k)!;
    const v = l.extra[k];
    if (v === null || v === undefined || v === '') return <span className="muted">—</span>;
    if (c.pii === 'phone') return showPhone(p.permissions, String(v));
    if (c.pii === 'email') return showEmail(p.permissions, String(v));
    if (c.kind === 'date') return fmt(v as Date);
    if (c.kind === 'bool') return v ? 'Yes' : 'No';
    if (c.kind === 'number') return Number(v).toLocaleString();
    return <span className="ellipsis" title={String(v)}>{String(v)}</span>;
  };
  const bodyCell = (k: string, l: (typeof rows)[number]): ReactNode => {
    const overdue = l.nextFollowUpAt && new Date(l.nextFollowUpAt) < new Date();
    const over = (l.contactsLast24h ?? 0) > 5;
    switch (k) {
      case 'lead': return (
        <td key={k}>
          <Link href={`/leads/${l.id}`} className="leadname">{[l.firstName, l.lastName].filter(Boolean).join(' ') || 'Unnamed'}</Link>
          <div className="muted mono">{l.reference}</div>
        </td>);
      case 'contact': return (
        <td key={k}>
          <div className="nowrap">{showPhone(p.permissions, l.phone)}</div>
          <div className="muted ellipsis">{showEmail(p.permissions, l.email)}</div>
        </td>);
      case 'stage': return (
        <td key={k}>
          <span className="chip"><span className="dot" style={{ background: l.stageColor ?? 'var(--ink-3)' }} />{l.stageName ?? 'No stage'}</span>
          {l.subStageName ? <div className="muted" style={{ marginTop: 2 }}>{l.subStageName}</div> : null}
        </td>);
      case 'owner': return (
        <td key={k}>
          {l.assigneeName ? (<span className="owner"><Avatar name={l.assigneeName} /><span className="ellipsis">{l.assigneeName}</span></span>) : <span className="muted">Unassigned</span>}
        </td>);
      case 'source': return (
        <td key={k}>
          <div className="ellipsis" title={l.sourceName ?? ''}>{l.sourceName ?? '—'}</div>
          {l.mediumName ? <div className="muted ellipsis">{l.mediumName}</div> : null}
        </td>);
      case 'score': return (
        <td key={k} className="right">
          <strong>{l.engagement ?? 0}</strong>
          {l.band ? <div><span className={`pill ${l.band === 'hot' ? 'danger' : l.band === 'warm' ? 'warn' : ''}`}>{l.band}</span></div> : null}
        </td>);
      case 'followup': return <td key={k} className={`nowrap ${overdue ? 'danger' : ''}`}>{fmt(l.nextFollowUpAt)}</td>;
      case 'contacts24h': return (
        <td key={k} className={`right ${over ? 'warn' : 'muted'}`}>{over ? <strong>{l.contactsLast24h}</strong> : (l.contactsLast24h ?? 0)}</td>);
      case 'updated': return <td key={k} className="muted nowrap">{fmt(l.updatedAt)}</td>;
      default: return <td key={k} className={COLUMN_BY_KEY.get(k)?.kind === 'number' ? 'right' : undefined}>{extraValue(k, l)}</td>;
    }
  };

  return (
    <Shell
      active="/leads" principal={p}
      title="Leads"
      subtitle={`${total.toLocaleString()} matching · signed in as ${p.firstName} (${p.roleName}, ${p.scope} scope)`}
      actions={<>
        {sp.q ? (
          <Link className="btn" href={qs({ q: undefined, page: undefined })}>
            Clear &ldquo;{sp.q}&rdquo;
          </Link>
        ) : null}
        {p.permissions.has('lead.export') ? (
          <a className="btn" href={exportHref}>
            <IconDownload size={14} /> Export CSV
          </a>
        ) : null}
      </>}
    >
      <div className="views">
        <Link href={qs({ view: undefined, f: undefined, page: undefined })} className={!sp.view && !sp.f ? 'on' : ''}>
          All leads
        </Link>
        {views.map((v) => (
          <Link
            key={v.id} href={`/leads?view=${v.id}`}
            className={sp.view === v.id ? 'on' : ''}
            title={v.isShared ? 'Shared with the team' : 'Your personal view'}
          >
            {v.name}{v.isShared ? '' : ' ·'}
          </Link>
        ))}
      </div>

      {sp.viewError ? <div className="note danger">{sp.viewError}</div> : null}
      {sp.bulkError ? <div className="note danger">{sp.bulkError}</div> : null}
      {sp.bulkOk ? <div className="note ok">{sp.bulkOk}</div> : null}
      {filterError ? <div className="note warn">{filterError}</div> : null}

      {active ? (
        <div className="note">
          <strong>{active.name}</strong> — {active.isShared ? 'shared with the team' : 'a personal view'},
          built on the shared condition engine. The same definition drives filters, automation
          and reports, so a rule can act on exactly the leads this view shows.
          {adhoc ? <> Showing an edited filter that has not been saved to this view.</> : null}
          <div className="viewtools">
            <form action={duplicateView} className="inline">
              <input type="hidden" name="viewId" value={active.id} />
              <button className="btn sm ghost" type="submit" title="Make a personal copy to change freely">Duplicate</button>
            </form>
            {!active.isSystem && (active.ownerId === p.membershipId || p.permissions.has('report.manage')) ? (
              <details className="inline renamer">
                <summary className="btn sm ghost">Rename</summary>
                <form action={renameView} className="inline">
                  <input type="hidden" name="viewId" value={active.id} />
                  <input type="text" name="name" defaultValue={active.name} maxLength={80} required aria-label="View name" />
                  <button className="btn sm" type="submit">Save</button>
                </form>
              </details>
            ) : null}
            {!active.isSystem && (active.isShared ? (active.ownerId === p.membershipId || p.permissions.has('report.manage')) : p.permissions.has('report.manage')) ? (
              <form action={setViewVisibility} className="inline">
                <input type="hidden" name="viewId" value={active.id} />
                <input type="hidden" name="share" value={active.isShared ? '0' : '1'} />
                <button className="btn sm ghost" type="submit">{active.isShared ? 'Make personal' : 'Share with team'}</button>
              </form>
            ) : null}
            {mayDeleteActive ? (
              <form action={deleteView} className="inline">
                <input type="hidden" name="viewId" value={active.id} />
                <button className="btn sm ghost destructive" type="submit">Delete view</button>
              </form>
            ) : null}
          </div>
        </div>
      ) : null}

      <FilterBuilder
        fields={builderFields}
        options={options}
        initial={conditions ?? { any: [] }}
        search={sp.q}
        viewId={active?.id}
        viewName={active?.name}
        canShare={p.permissions.has('report.manage')}
        canSave={p.permissions.has('lead.view')}
        saveAction={saveView}
        startOpen={!!adhoc || !!filterError}
      />

      <div className="listbar">
        <details className="colmenu">
          <summary className="btn">Columns <span className="muted">({cols.length})</span></summary>
          <div className="panel colpanel">
            <form action={saveColumns}>
              <input type="hidden" name="back" value={qs({})} />
              <ColumnPicker all={columnsFor(p.organizationId).map((c) => ({ key: c.key, label: c.label, group: c.group }))} initial={cols} />
              <div className="inline" style={{ marginTop: 10 }}>
                <button className="btn p" type="submit">Save columns</button>
                <button className="btn" type="submit" formAction={resetColumns}>Reset to standard</button>
              </div>
            </form>
          </div>
        </details>
        <span className="perpage" role="group" aria-label="Rows per page">
          Rows:{' '}
          {[25, 50, 100].map((n) => (
            <Link key={n} href={qs({ per: String(n), page: undefined })} className={n === per ? 'on' : ''} aria-current={n === per ? 'true' : undefined}>{n}</Link>
          ))}
        </span>
        {canBulk || p.permissions.has('lead.create') ? (
          <details className="colmenu">
            <summary className="btn">Upload</summary>
            <div className="panel colpanel narrow">
              {canBulk ? <>
                <Link href="/admin/import" className="menuitem">Create leads via upload</Link>
                <Link href="/admin/import?mode=update" className="menuitem">Update leads via upload</Link>
              </> : null}
              {p.permissions.has('lead.create') ? <Link href="/leads/new" className="menuitem">Add one lead by hand</Link> : null}
            </div>
          </details>
        ) : null}
        <Link className="btn" href={qs({})} title="Reload the list">Refresh</Link>
      </div>

      <form action={bulkReassign}>
      <input type="hidden" name="m_q" value={sp.q ?? ''} />
      <input type="hidden" name="m_f" value={adhoc ? JSON.stringify(adhoc) : ''} />
      <input type="hidden" name="m_view" value={adhoc ? '' : (active?.id ?? '')} />
      {canBulk ? <SelectMatching total={total} pageRows={rows.length} limit={MATCHING_LIMIT} /> : null}
      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              {canBulk ? <th style={{ width: 28 }}><SelectAll /></th> : null}
              {cols.map((k) => headCell(k))}
              <th style={{ width: 92 }}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={cols.length + (canBulk ? 2 : 1)}><div className="empty">No leads match this view.</div></td></tr>
            ) : rows.map((l) => {
              return (
                <tr key={l.id}>
                  {canBulk ? (
                    <td><input type="checkbox" name="leadIds" value={l.id} aria-label={`Select ${l.reference}`} /></td>
                  ) : null}
                  {cols.map((k) => bodyCell(k, l))}
                  <td>
                    <span className="rowacts">
                      {l.contactSuppressed ? (
                        <>
                          <span className="rowact" aria-disabled="true"
                            title={`Contact suppressed — ${l.subStageName ?? 'this sub-stage'} blocks outbound contact`}>
                            <IconPhone size={13} />
                          </span>
                          <span className="rowact" aria-disabled="true"
                            title={`Contact suppressed — ${l.subStageName ?? 'this sub-stage'} blocks outbound contact`}>
                            <IconChat size={13} />
                          </span>
                        </>
                      ) : (
                        <>
                          <Link className="rowact" href={`/leads/${l.id}?tab=calls`}
                            title={`Log a call with ${[l.firstName, l.lastName].filter(Boolean).join(' ') || l.reference}`}
                            aria-label={`Log a call with ${l.reference}`}><IconPhone size={13} /></Link>
                          <Link className="rowact" href={`/leads/${l.id}?tab=messages`}
                            title="Send a message" aria-label={`Message ${l.reference}`}><IconChat size={13} /></Link>
                        </>
                      )}
                      <Link className="rowact" href={`/leads/${l.id}`}
                        title="Open the record" aria-label={`Open ${l.reference}`}><IconExternal size={13} /></Link>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {canBulk ? (
        <div className="bulkbar">
          <div className="bulkhead">
            <strong>With the ticked leads</strong>
            <span className="muted">
              Every run below stores the prior values and can be reversed from
              {' '}<Link href="/bulk-actions">Bulk Actions</Link>.
            </span>
          </div>
          <div className="bulkgrid">
            {members.length ? (
              <div className="bulkop">
                <label className="bulklabel" htmlFor="bulk-assignee">Reassign to</label>
                <div className="bar" style={{ gap: 6 }}>
                  <select id="bulk-assignee" name="assigneeId" defaultValue="">
                    <option value="">— unassigned —</option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {[m.first_name, m.last_name].filter(Boolean).join(' ')}
                        {m.astate === 'paused' ? ' (paused)' : ''}
                      </option>
                    ))}
                  </select>
                  {/* Not `required`: this form is shared by every bulk action, and the browser would then refuse
                      Move, Re-churn, Send, Set and Export until a reassignment reason was picked. bulkReassign
                      checks the reason on the server. */}
                  <select name="reason" aria-label="Reason" defaultValue="">
                    <option value="" disabled>Why?</option>
                    {OWNERSHIP_REASONS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                  </select>
                  <input name="note" placeholder="Note" aria-label="Reassignment note" style={{ width: 130 }} />
                  <button className="btn sm" type="submit" formAction={bulkReassign}>Reassign</button>
                </div>
              </div>
            ) : null}

            {canMove ? (
              <div className="bulkop">
                <label className="bulklabel" htmlFor="bulk-stage">Move to stage</label>
                <div className="bar" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <select id="bulk-stage" name="bulkStageId" defaultValue="">
                    <option value="">— choose a stage —</option>
                    {stages.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
                  </select>
                  <input name="bulkNote" placeholder="Note (required by some stages)" aria-label="Note" />
                  <input type="datetime-local" name="bulkFollowUpAt" aria-label="Follow-up" />
                  <button className="btn sm" type="submit" formAction={bulkChangeStage}>Move</button>
                </div>
                <span className="muted bulkhint">
                  Each lead goes through the same transition rules a manual move does; any the
                  pipeline refuses are reported rather than forced.
                </span>
              </div>
            ) : null}

            {canMove ? (
              <div className="bulkop">
                <label className="bulklabel" htmlFor="bulk-rechurn">Re-churn into</label>
                <div className="bar" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <select id="bulk-rechurn" name="rechurnStageId" defaultValue="">
                    <option value="">— choose a stage —</option>
                    {stages.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
                  </select>
                  <input name="rechurnReason" placeholder="Reason (recorded on every lead)" aria-label="Re-churn reason" />
                  <button className="btn sm" type="submit" formAction={bulkRechurn}>Re-churn</button>
                </div>
                <span className="muted bulkhint">
                  Flags them as re-enquiries, lifts contact suppression, unfreezes the score and
                  fires the re-enquiry automations.
                </span>
              </div>
            ) : null}

            {canMessage && messageTemplates.length ? (
              <div className="bulkop">
                <label className="bulklabel" htmlFor="bulk-template">Send a template</label>
                <div className="bar" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <select id="bulk-template" name="messageTemplateId" defaultValue="">
                    <option value="">— choose a template —</option>
                    {messageTemplates.map((t) => (
                      <option key={t.id} value={t.id}>{t.channel} · {t.name}</option>
                    ))}
                  </select>
                  <button className="btn sm" type="submit" formAction={bulkSendMessage}>Send</button>
                </div>
                <span className="muted bulkhint">
                  Merged and governed per lead. A lead at its cap, in a suppressed stage, or whose
                  merge leaves a placeholder is skipped and counted — never sent a half-filled
                  message. A sent message cannot be recalled, so this run has no undo.
                </span>
              </div>
            ) : null}

            {canEdit && bulkFields.length ? (
              <div className="bulkop">
                <label className="bulklabel" htmlFor="bulk-field">Set a field</label>
                <div className="bar" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <select id="bulk-field" name="bulkFieldId" defaultValue="">
                    <option value="">— choose a field —</option>
                    {bulkFields.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                  </select>
                  <input name="bulkFieldValue" placeholder="Value (blank clears it)" aria-label="Value" />
                  <button className="btn sm" type="submit" formAction={bulkUpdateField}>Set</button>
                </div>
                <span className="muted bulkhint">
                  One field at a time, on purpose. The prior value of every lead is stored, so this
                  run reverses exactly — a multi-field editor is how a column nobody meant to touch
                  gets overwritten across the whole database.
                </span>
              </div>
            ) : null}

            {canExport ? (
              <div className="bulkop">
                <span className="bulklabel">Export</span>
                <div className="bar" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <button className="btn sm" type="submit" formAction={bulkExport}>
                    <IconDownload size={14} /> Leads
                  </button>
                  <button className="btn sm" type="submit" formAction={bulkPaymentExport}>
                    <IconDownload size={14} /> Payments
                  </button>
                </div>
                <span className="muted bulkhint">
                  Same scoping, redaction and audit entry as any other export. The payment sheet
                  carries the discount and the net beside the amount, so it reconciles against the
                  bank without opening the CRM.
                </span>
              </div>
            ) : null}

            {printables.length ? (
              <div className="bulkop">
                <label className="bulklabel" htmlFor="bulk-printable">Produce documents</label>
                <div className="bar" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <select id="bulk-printable" name="printableId" defaultValue={printables[0].id}>
                    {printables.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                  <button className="btn sm" type="submit" formAction={bulkOfferLetters}>
                    <IconDownload size={14} /> Download
                  </button>
                </div>
                <span className="muted bulkhint">
                  One file, one page per lead, ready to print in a single pass. Every letter is
                  recorded against its lead with a copy of what was produced, so a later edit to
                  the template cannot change what a student was sent.
                </span>
              </div>
            ) : null}

            {capiLive ? (
              <div className="bulkop">
                <label className="bulklabel" htmlFor="bulk-capi">Report to Meta</label>
                <div className="bar" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <select id="bulk-capi" name="capiEvent" defaultValue="Lead">
                    <option value="Lead">Lead</option>
                    <option value="CompleteRegistration">CompleteRegistration</option>
                    <option value="Purchase">Purchase</option>
                    <option value="Schedule">Schedule</option>
                  </select>
                  <button className="btn sm" type="submit" formAction={bulkMetaCapi}>Send conversions</button>
                </div>
                <span className="muted bulkhint">
                  Closes the loop on paid spend: Meta optimises towards the leads that actually
                  enrolled rather than the ones that filled in a form. Cannot be undone — a
                  reported conversion is not retractable.
                </span>
              </div>
            ) : null}

            {retargetTargets.length ? (
              <div className="bulkop">
                <label className="bulklabel" htmlFor="bulk-retarget">Add to an ad audience</label>
                <div className="bar" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <select id="bulk-retarget" name="retargetPlatform" defaultValue={retargetTargets[0].key}>
                    {retargetTargets.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                  </select>
                  <input name="retargetAudience" placeholder="Audience / segment id" aria-label="Audience" />
                  <button className="btn sm" type="submit" formAction={bulkRetarget}>Push audience</button>
                </div>
                <span className="muted bulkhint">
                  Email and phone are hashed before they leave this server; the platform never
                  receives a plaintext list.
                </span>
              </div>
            ) : null}

            {pushTargets.length ? (
              <div className="bulkop">
                <label className="bulklabel" htmlFor="bulk-push">Push to a system</label>
                <div className="bar" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <select id="bulk-push" name="pushIntegrationId" defaultValue={pushTargets[0]}>
                    {pushTargets.map((k) => <option key={k} value={k}>{k.replace(/_/g, ' ')}</option>)}
                  </select>
                  <button className="btn sm" type="submit" formAction={bulkPushLead}>Push</button>
                </div>
                <span className="muted bulkhint">
                  Queued one job per lead, so a provider that rejects three of four hundred tells
                  you which three.
                </span>
              </div>
            ) : null}

            {voiceLive ? (
              <div className="bulkop">
                <label className="bulklabel" htmlFor="bulk-aicall">AI agent calls</label>
                <div className="bar" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <input id="bulk-aicall" name="aiCallScript" placeholder="Script or campaign name" aria-label="Call script" />
                  <button className="btn sm" type="submit" formAction={bulkAiCall}>Queue calls</button>
                </div>
                <span className="muted bulkhint">
                  Every call is checked against the same contact policy a counsellor is held to,
                  before the job is created. A lead at its cap is skipped and counted, not dialled.
                </span>
              </div>
            ) : null}

            <div className="bulkop">
              <span className="bulklabel">Large runs</span>
              <label className="inline">
                <input type="checkbox" name="bulkConfirm" />
                <span>I have checked the selection</span>
              </label>
              <span className="muted bulkhint">
                Required above {BULK_APPROVAL_THRESHOLD} leads for a field update or a call
                campaign. A mis-targeted run across the whole database has no recovery path worth
                relying on, so the threshold asks once.
              </span>
            </div>
          </div>
        </div>
      ) : null}
      </form>

      <div className="bar" style={{ marginTop: 12, justifyContent: 'space-between' }}>
        <span className="muted">Page {page} of {pages}</span>
        <span style={{ display: 'flex', gap: 6 }}>
          {page > 1 ? <Link className="btn" href={qs({ page: String(page - 1) })}>Previous</Link> : null}
          {page < pages ? <Link className="btn" href={qs({ page: String(page + 1) })}>Next</Link> : null}
        </span>
      </div>
    </Shell>
  );
}
