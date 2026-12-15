import Link from 'next/link';
import { redirect } from 'next/navigation';
import { asc, desc, eq } from 'drizzle-orm';
import { db, pool } from '@/db/client';
import * as s from '@/db/schema';
import { currentPrincipal, can } from '@/lib/auth/session';
import { Shell } from '@/components/Shell';
import { OPERATOR_LABELS, loadCatalogue } from '@/lib/conditions';
import { loadFieldOptions } from '@/lib/conditions/options';
import { Card, Note, StatusPill, fmtDateTime } from '@/components/ui';
import { FilterBuilder, type BuilderField } from '@/components/FilterBuilder';
import { ACTION_SPECS, ACTION_ORDER, TRIGGER_SPECS } from '@/lib/automation/catalogue';
import type { ActionType } from '@/lib/automation/engine';
import { ActionRow, type BuilderOptions } from './ActionRow';
import {
  toggleAutomation, setAutomationPriority,
  saveAutomation, addAutomationAction, deleteAutomation, tryAutomation,
} from './actions';

export const dynamic = 'force-dynamic';

function describeConditions(c: unknown, names: Record<string, string>): string {
  const set = c as { any?: { all?: { key: string; op: string; value?: unknown }[] }[] } | null;
  if (!set?.any?.length) return 'Always';
  // Conditions store ids; people read names.
  const show = (v: unknown): string => Array.isArray(v) ? v.map(show).join(', ') : typeof v === 'string' && names[v] ? names[v] : JSON.stringify(v);
  return set.any
    .map((g) => (g.all ?? [])
      .map((l) => `${l.key} ${OPERATOR_LABELS[l.op]?.toLowerCase() ?? l.op}${l.value !== undefined ? ` ${show(l.value)}` : ''}`)
      .join(' and '))
    .join('  OR  ');
}

export default async function AutomationsPage({ searchParams }: {
  searchParams: Promise<{ error?: string; ok?: string; edit?: string; try?: string; tab?: string }>;
}) {
  const p = await currentPrincipal();
  if (!p) redirect('/login');
  if (!can(p, 'config.view')) redirect('/leads?denied=config.view');
  const sp = await searchParams;
  const editable = p.permissions.has('config.manage');

  const rows = await db.select().from(s.automations)
    .where(eq(s.automations.organizationId, p.organizationId))
    .orderBy(asc(s.automations.priority));
  const runs = await db.select().from(s.automationRuns)
    .where(eq(s.automationRuns.organizationId, p.organizationId))
    .orderBy(desc(s.automationRuns.startedAt)).limit(20);

  const names: Record<string, string> = {};
  for (const r of (await pool.query(
    `SELECT id, name FROM stages WHERE organization_id=$1
     UNION ALL SELECT ss.id, st.name || ' › ' || ss.name FROM sub_stages ss JOIN stages st ON st.id=ss.stage_id WHERE ss.organization_id=$1
     UNION ALL SELECT id, name FROM sources WHERE organization_id=$1
     UNION ALL SELECT id, name FROM mediums WHERE organization_id=$1
     UNION ALL SELECT id, name FROM channels WHERE organization_id=$1
     UNION ALL SELECT m.id, concat(u.first_name,' ',coalesce(u.last_name,'')) FROM user_org_memberships m JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1`,
    [p.organizationId])).rows) names[r.id as string] = String(r.name).trim();

  const editing = sp.edit === 'new' ? null : rows.find((r) => r.id === sp.edit);
  const isEditing = sp.edit === 'new' || !!editing;

  if (isEditing) {
    const q = async (sql: string) => (await pool.query(sql, [p.organizationId])).rows;
    const options: BuilderOptions = {
      members: (await q(`SELECT m.id,
                                NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS label,
                                (m.assignment_state = 'paused') AS paused
                           FROM user_org_memberships m JOIN users u ON u.id=m.user_id
                          WHERE m.organization_id=$1 AND m.state='active'
                          ORDER BY u.first_name`)) as BuilderOptions['members'],
      stages: (await q(`SELECT id, name AS label FROM stages WHERE organization_id=$1
                         ORDER BY sort_order, name`)) as BuilderOptions['stages'],
      subStages: (await q(`SELECT ss.id, coalesce(st.name || ' › ', '') || ss.name AS label
                             FROM sub_stages ss LEFT JOIN stages st ON st.id=ss.stage_id
                            WHERE ss.organization_id=$1
                            ORDER BY st.sort_order, ss.sort_order`)) as BuilderOptions['subStages'],
      fields: (await q(`SELECT id, label FROM fields WHERE organization_id=$1 AND active = true
                         ORDER BY label`)) as BuilderOptions['fields'],
      templates: (await q(`SELECT id, name AS label, channel FROM templates
                            WHERE organization_id=$1 AND active = true
                            ORDER BY channel, name`)) as BuilderOptions['templates'],
      integrations: (await q(`SELECT id, coalesce(name, provider) AS label FROM integrations
                               WHERE organization_id=$1 ORDER BY provider`)) as BuilderOptions['integrations'],
      names,
    };

    const catalogue = await loadCatalogue(p.organizationId);
    const builderFields: BuilderField[] = [...catalogue.values()].map((f) => ({
      key: f.key, label: f.label, kind: f.kind, group: f.group, optionsSource: f.optionsSource,
    }));
    const conditionOptions = await loadFieldOptions(p.organizationId);
    const actions = ((editing?.actions ?? []) as { id: string; type: ActionType; config: Record<string, unknown> }[]);
    const trigger = (editing?.trigger ?? 'lead_created') as string;
    const triggerSpec = TRIGGER_SPECS.find((t) => t.key === trigger);

    // The dry run happens on render: it is a question someone asked, not a record of
    // anything, so nothing is stored and a refresh simply asks it again.
    let tried: Awaited<ReturnType<typeof import('@/lib/automation/dryrun').dryRun>> | null = null;
    let triedLead: { id: string; label: string } | null = null;
    if (editing && sp.try) {
      const { dryRun } = await import('@/lib/automation/dryrun');
      const row = (await pool.query(
        `SELECT id, reference, first_name, last_name FROM leads
          WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL`,
        [sp.try, p.organizationId])).rows[0];
      if (row) {
        triedLead = {
          id: row.id,
          label: `${[row.first_name, row.last_name].filter(Boolean).join(' ') || 'Unnamed'} (${row.reference})`,
        };
        tried = await dryRun({
          id: editing.id, name: editing.name, trigger: editing.trigger as never,
          triggerConfig: (editing.triggerConfig ?? {}) as Record<string, unknown>,
          conditions: editing.conditions as never, actions: actions as never,
          priority: editing.priority, isRouting: editing.isRouting, active: editing.active,
        }, row.id, p.organizationId);
      }
    }

    const recentLeads = (await pool.query(
      `SELECT id, reference, first_name, last_name FROM leads
        WHERE organization_id=$1 AND deleted_at IS NULL
        ORDER BY updated_at DESC LIMIT 40`, [p.organizationId])).rows;

    const grouped = new Map<string, ActionType[]>();
    for (const t of ACTION_ORDER) {
      const g = ACTION_SPECS[t].group;
      grouped.set(g, [...(grouped.get(g) ?? []), t]);
    }

    return (
      <Shell
        active="/admin/automations" principal={p}
        title={editing ? editing.name : 'New rule'}
        subtitle="One trigger, one condition language, seventeen actions"
        actions={<Link className="btn" href="/admin/automations">Back to automation</Link>}
      >
        {sp.error ? <Note tone="danger">{sp.error}</Note> : null}
        {sp.ok ? <Note tone="ok">{sp.ok}</Note> : null}

        <form action={saveAutomation} className="form">
          {editing ? <input type="hidden" name="id" value={editing.id} /> : null}

          <Card title="What sets it off"
            note="The event that starts this rule, and how narrowly it applies.">
            <div className="row">
              <label style={{ flex: 2 }}>Name
                <input name="name" defaultValue={editing?.name ?? ''} required maxLength={120}
                  placeholder="Route fresh website leads" />
              </label>
              <label style={{ flex: 1 }}>Priority
                <input type="number" name="priority" min={0} max={10000}
                  defaultValue={editing?.priority ?? 100} />
                <span className="muted">Lower runs first.</span>
              </label>
            </div>
            <label>What it is for
              <input name="description" defaultValue={editing?.description ?? ''}
                placeholder="So the next person knows why this exists" />
            </label>
            <label>Trigger
              <select name="trigger" defaultValue={trigger}>
                {TRIGGER_SPECS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
              {triggerSpec ? <span className="muted">{triggerSpec.blurb}</span> : null}
            </label>
            {trigger === 'stage_changed' ? (
              <div className="row">
                <label style={{ flex: 1 }}>Moving from
                  <select name="fromStage" defaultValue={String((editing?.triggerConfig as Record<string, string>)?.fromStage ?? '')}>
                    <option value="">— any stage —</option>
                    {options.stages.map((st) => <option key={st.id} value={st.id}>{st.label}</option>)}
                  </select>
                </label>
                <label style={{ flex: 1 }}>Moving to
                  <select name="toStage" defaultValue={String((editing?.triggerConfig as Record<string, string>)?.toStage ?? '')}>
                    <option value="">— any stage —</option>
                    {options.stages.map((st) => <option key={st.id} value={st.id}>{st.label}</option>)}
                  </select>
                </label>
              </div>
            ) : null}
            <div className="row" style={{ gap: 20 }}>
              <label className="inline">
                <input type="checkbox" name="active" defaultChecked={editing ? editing.active : false} />
                <span>Running</span>
              </label>
              <label className="inline">
                <input type="checkbox" name="isRouting" defaultChecked={editing?.isRouting ?? false} />
                <span>This is a routing rule</span>
              </label>
            </div>
            <span className="muted">
              A new rule starts switched off, so it can be tried before it touches anything.
              Routing rules are first-match-wins: once a lead has an owner, a second rule must
              not silently reassign it.
            </span>
          </Card>

          <Card title="Which leads"
            note="The same builder, the same operators and the same language as a saved view or a report. A set of leads someone can describe on the list is, by construction, an audience this rule can act on.">
            <FilterBuilder
              fields={builderFields}
              options={conditionOptions}
              initial={(editing?.conditions as never) ?? { any: [] }}
              canShare={false}
              canSave={false}
              startOpen
              embedded
            />
            <span className="muted">
              No conditions means every lead on this trigger.
            </span>
          </Card>

          <Card title="What it does"
            note="Steps run top to bottom. A step that cannot run is skipped with a reason rather than failing the rest of the rule.">
            {actions.length === 0 ? (
              <div className="empty">
                {editing
                  ? 'No steps yet. Add one below.'
                  : 'Save the rule first, then add its steps.'}
              </div>
            ) : actions.map((a, i) => (
              <ActionRow key={a.id} action={a} index={i} options={options} />
            ))}
          </Card>

          <div className="bar">
            <button className="btn p" type="submit" disabled={!editable}>
              {editing ? 'Save rule' : 'Create rule'}
            </button>
            {editing ? <span className="muted">Removing a step takes effect when you save.</span> : null}
          </div>
        </form>

        {editing ? (
          <>
            <Card title="Add a step">
              <form action={addAutomationAction} className="bar" style={{ gap: 8, flexWrap: 'wrap' }}>
                <input type="hidden" name="id" value={editing.id} />
                <select name="newActionType" defaultValue="" aria-label="Action to add">
                  <option value="" disabled>— choose an action —</option>
                  {[...grouped.entries()].map(([group, types]) => (
                    <optgroup key={group} label={group}>
                      {types.map((t) => (
                        <option key={t} value={t}>{ACTION_SPECS[t].label}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <button className="btn" type="submit" disabled={!editable}>Add step</button>
                <span className="muted">
                  Adding a step saves the rule’s current steps first, so nothing typed above is lost.
                </span>
              </form>
            </Card>

            <Card title="Try it against a real lead"
              note="Runs the engine with every side effect replaced by a recorder. Nothing is assigned, moved, messaged or scheduled — the round-robin cursor is not even advanced, because a dry run that moved it would change who the next real lead goes to.">
              <form action={tryAutomation} className="bar" style={{ gap: 8, flexWrap: 'wrap' }}>
                <input type="hidden" name="id" value={editing.id} />
                <select name="leadId" defaultValue={sp.try ?? ''} aria-label="Lead to try">
                  <option value="">— choose a lead —</option>
                  {recentLeads.map((l) => (
                    <option key={l.id} value={l.id}>
                      {[l.first_name, l.last_name].filter(Boolean).join(' ') || 'Unnamed'} · {l.reference}
                    </option>
                  ))}
                </select>
                <button className="btn" type="submit">Dry run</button>
              </form>

              {tried ? (
                <div className="dryrun">
                  <Note tone={tried.matched ? 'ok' : 'warn'}>
                    <strong>{triedLead?.label}</strong> — {tried.verdict}
                  </Note>
                  {tried.steps.length ? (
                    <ol className="dry-steps">
                      {tried.steps.map((st, i) => (
                        <li key={i} className={st.status === 'skipped' ? 'muted' : ''}>
                          <strong>{st.label}</strong>
                          <span className="dry-would"> would {st.wouldHave}</span>
                        </li>
                      ))}
                    </ol>
                  ) : null}
                  {tried.error ? <Note tone="danger">It stopped here: {tried.error}</Note> : null}
                </div>
              ) : null}
            </Card>

            {editable ? (
              <div className="bar">
                <form action={toggleAutomation} className="inline">
                  <input type="hidden" name="id" value={editing.id} />
                  <button className="btn" type="submit">
                    {editing.active ? 'Switch this rule off' : 'Switch this rule on'}
                  </button>
                </form>
                <form action={deleteAutomation} className="inline">
                  <input type="hidden" name="id" value={editing.id} />
                  <button className="btn destructive" type="submit">Delete</button>
                </form>
                <span className="muted">
                  A rule that has run cannot be deleted — those runs explain things that happened
                  to real leads. Switching it off does everything deleting it would.
                </span>
              </div>
            ) : null}

            <Card title="What this rule has done">
              {runs.filter((r) => r.automationId === editing.id).length === 0 ? (
                <div className="empty">It has never run.</div>
              ) : (
                <ol className="dry-steps">
                  {runs.filter((r) => r.automationId === editing.id).map((r) => (
                    <li key={r.id}>
                      <StatusPill status={r.status} />{' '}
                      <span className="muted">{fmtDateTime(r.startedAt)} — </span>
                      {(r.steps ?? []).map((st) => `${ACTION_SPECS[st.type as ActionType]?.label ?? st.type}: ${st.status}`).join(', ') || '—'}
                      {r.error ? <div className="danger">{r.error}</div> : null}
                    </li>
                  ))}
                </ol>
              )}
            </Card>
          </>
        ) : null}
      </Shell>
    );
  }

  const tab = sp.tab === 'inactive' ? 'inactive' : 'active';
  const nActive = rows.filter((r) => r.active).length;
  const nInactive = rows.length - nActive;
  const shown = rows.filter((r) => (tab === 'active') === r.active);
  const triggerLabel = (k: string) => TRIGGER_SPECS.find((t) => t.key === k)?.label ?? k.replace(/_/g, ' ');

  return (
    <Shell
      active="/admin/automations" principal={p}
      title="Automation"
      subtitle="One engine for everything that happens on its own: lead arrival is a trigger like any other, and every trigger reaches the same condition engine and the same actions."
    >
      {sp.error ? <Note tone="danger">{sp.error}</Note> : null}
      {sp.ok ? <Note tone="ok">{sp.ok}</Note> : null}

      <div className="panel">
        <div className="adm-sub" style={{ marginBottom: 10 }}>
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>Automation</h2>
          <div className="adm-actions">
            <a className="btn" href="#runs">Execution Logs</a>
            {editable ? <Link className="btn p" href="/admin/automations?edit=new">+ Create Workflow</Link> : null}
          </div>
        </div>

        <div className="tabs-line" role="tablist">
          <Link role="tab" aria-selected={tab === 'active'} className={tab === 'active' ? 'on' : ''}
            href="/admin/automations">Active <span className="count-chip">{String(nActive).padStart(2, '0')}</span></Link>
          <Link role="tab" aria-selected={tab === 'inactive'} className={tab === 'inactive' ? 'on' : ''}
            href="/admin/automations?tab=inactive">Deactive <span className="count-chip">{String(nInactive).padStart(2, '0')}</span></Link>
        </div>

        {shown.length === 0 ? (
          <div className="empty">
            {rows.length === 0
              ? 'No automations yet. Create one to route new leads or follow up on a stage change.'
              : `No ${tab} automations.`}
          </div>
        ) : shown.map((a) => (
          <div className="row-card adm-auto" key={a.id}>
            <div className="adm-auto-title">
              {editable
                ? <Link href={`/admin/automations?edit=${a.id}`} style={{ fontWeight: 600 }}>{a.name}</Link>
                : <b>{a.name}</b>}
              {a.isRouting ? <span className="tag blue" style={{ marginLeft: 8 }}>routing</span> : null}
              {a.description ? <div className="muted" style={{ fontSize: 12.5, textTransform: 'uppercase' }}>{a.description}</div> : null}
            </div>
            <div className="adm-auto-meta">
              <div><div>{triggerLabel(a.trigger)}</div><div className="muted">Trigger</div></div>
              <div><div className={a.active ? 'adm-ok' : 'muted'}>{a.active ? 'Active' : 'Inactive'}</div><div className="muted">Status</div></div>
              <div><div>{(a.actions ?? []).length} action{(a.actions ?? []).length === 1 ? '' : 's'}</div><div className="muted">{describeConditions(a.conditions, names)}</div></div>
              <div><div>{new Date(a.createdAt).toLocaleDateString('en-GB')}</div><div className="muted">Created On</div></div>
            </div>
            {editable ? (
              <div className="adm-auto-tools">
                <form action={setAutomationPriority} className="inline">
                  <input type="hidden" name="id" value={a.id} />
                  <input type="number" name="priority" defaultValue={a.priority}
                    min="0" max="10000" style={{ width: 64 }} aria-label={`Priority for ${a.name}`} />
                  <button className="btn" type="submit">Set</button>
                </form>
                <Link className="icon-btn" href={`/admin/automations?edit=${a.id}`} aria-label={`Edit ${a.name}`} title="Edit">✎</Link>
                <form action={toggleAutomation}>
                  <input type="hidden" name="id" value={a.id} />
                  <button className="icon-btn" type="submit" title={a.active ? 'Deactivate' : 'Activate'}
                    aria-label={`${a.active ? 'Deactivate' : 'Activate'} ${a.name}`}>{a.active ? '▣' : '▶'}</button>
                </form>
              </div>
            ) : null}
          </div>
        ))}
      </div>

      <div className="panel" id="runs" style={{ marginTop: 14 }}>
        <h3 style={{ marginTop: 0, fontSize: 14 }}>Execution Logs</h3>
        {runs.length === 0 ? <div className="empty">Nothing has run yet.</div> : (
          <div className="tablewrap">
            <table>
              <thead><tr><th>Started</th><th>Status</th><th>Steps</th><th>Error</th></tr></thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="muted">{new Date(r.startedAt).toLocaleString('en-GB')}</td>
                    <td className={r.status === 'failed' ? 'danger' : ''}>{r.status}</td>
                    <td className="muted">
                      {(r.steps ?? []).map((st) => `${st.type}:${st.status}`).join(', ') || '—'}
                    </td>
                    <td className="muted" style={{ whiteSpace: 'normal' }}>{r.error ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Shell>
  );
}
