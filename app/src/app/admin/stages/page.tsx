import { redirect } from 'next/navigation';
import { asc, eq } from 'drizzle-orm';
import { db } from '@/db/client';
import * as s from '@/db/schema';
import { currentPrincipal, can } from '@/lib/auth/session';
import { Shell } from '@/components/Shell';
import { Note } from '@/components/ui';
import { addStage, updateStage, setDefaultStage, addSubStage, updateSubStage } from './actions';

export const dynamic = 'force-dynamic';

const CATEGORIES: [string, string][] = [
  ['', '— not a loss —'],
  ['contactability', 'contactability'],
  ['qualification', 'qualification'],
  ['genuine_loss', 'genuine loss'],
  ['competitive', 'competitive'],
];

export default async function StagesPage({ searchParams }: {
  searchParams: Promise<{ error?: string; edit?: string }>;
}) {
  const p = await currentPrincipal();
  if (!p) redirect('/login');
  if (!can(p, 'config.view')) redirect('/leads?denied=config.view');
  const sp = await searchParams;
  const editable = p.permissions.has('config.manage');

  const stages = await db.select().from(s.stages)
    .where(eq(s.stages.organizationId, p.organizationId)).orderBy(asc(s.stages.sortOrder));
  const subs = await db.select().from(s.subStages)
    .where(eq(s.subStages.organizationId, p.organizationId)).orderBy(asc(s.subStages.sortOrder));
  const byStage = new Map<string, typeof subs>();
  for (const ss of subs) {
    if (!byStage.has(ss.stageId)) byStage.set(ss.stageId, []);
    byStage.get(ss.stageId)!.push(ss);
  }

  const def = stages.find((x) => x.isDefault);
  const shortId = (id: string) => `#${id.slice(0, 6)}`;
  const flags = (st: (typeof stages)[number]) => [
    st.followUpRequired ? 'Follow up required' : null,
    st.noteRequired ? 'Note required' : null,
    st.isDone ? 'Done Stage' : null,
    st.isEnrollment ? 'Enrolment' : null,
    st.suppressesContact ? 'Suppresses contact' : null,
    st.slaHours ? `SLA ${st.slaHours}h` : null,
    !st.active ? 'Inactive' : null,
  ].filter(Boolean) as string[];

  return (
    <Shell active="/admin/stages" principal={p} title="Stages"
      subtitle={`${stages.length} stages · ${subs.length} sub-stages. Required-input gates, transition blacklists and SLAs are set per stage.`}>
      {sp.error ? <Note tone="danger">{sp.error}</Note> : null}

      <div className="adm-sub" style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <span className="tag blue">Default</span><span>–</span>
          {def ? (
            <span className="tag"><span className="dot" style={{ background: def.color }} />{def.name}</span>
          ) : <span className="muted">none set</span>}
        </div>
        {editable ? (
          <details className="adm-create">
            <summary className="btn p">+ Create New Stage</summary>
            <form action={addStage} className="panel adm-pop">
              <input type="text" name="name" aria-label="Stage name" placeholder="Stage name" required />
              <input type="color" name="color" defaultValue="#3b82f6" aria-label="Stage colour" />
              <button className="btn p" type="submit">Add stage</button>
            </form>
          </details>
        ) : null}
      </div>

      {stages.map((st) => {
        const children = byStage.get(st.id) ?? [];
        const open = sp.edit === st.id;
        return (
          <div className="row-card" key={st.id} id={`stage-${st.id}`}>
            <div className="rc-head" style={{ justifyContent: 'space-between' }}>
              <div className="rc-head">
                <span className="tag"><span className="dot" style={{ background: st.color }} />{st.name}</span>
                <span className="hash">({shortId(st.id)})</span>
                {flags(st).map((f) => <span key={f} className="hash" style={{ paddingLeft: 8, borderLeft: '1px solid var(--line-2)' }}>{f}</span>)}
              </div>
              {editable ? (
                <a className="icon-btn" href={open ? "/admin/stages" : `/admin/stages?edit=${st.id}`}
                  aria-label={open ? `Close ${st.name}` : `Edit ${st.name}`} title={open ? 'Close' : 'Edit'}>
                  {open ? '×' : '✎'}
                </a>
              ) : null}
            </div>

            <div className="adm-subbox">
              <div className="adm-subhead">Sub-Stages <span className="count-chip">{String(children.length).padStart(2, '0')}</span></div>
              <div className="adm-sublist">
                {children.map((ss) => (
                  <div className="adm-subitem" key={ss.id}>
                    <span className="tag" style={{ opacity: ss.active ? 1 : .55 }}>
                      <span className="dot" style={{ background: st.color }} />{ss.name}
                    </span>
                    <span className="hash">({shortId(ss.id)})</span>
                    {ss.lossCategory ? <span className="hash">· {CATEGORIES.find(([k]) => k === ss.lossCategory)?.[1] ?? ss.lossCategory}</span> : null}
                    {ss.suppressesContact ? <span className="hash" style={{ color: 'var(--danger)' }}>· no contact</span> : null}
                    {editable ? (
                      <form action={updateSubStage} className="adm-deact">
                        <input type="hidden" name="id" value={ss.id} />
                        <input type="hidden" name="name" value={ss.name} />
                        <input type="hidden" name="lossCategory" value={ss.lossCategory ?? ''} />
                        {ss.suppressesContact ? <input type="hidden" name="suppressesContact" value="on" /> : null}
                        {!ss.active ? <input type="hidden" name="active" value="on" /> : null}
                        <button type="submit" className="linkbtn">{ss.active ? 'Deactivate' : 'Activate'}</button>
                      </form>
                    ) : null}
                  </div>
                ))}
                {children.length === 0 ? <span className="muted" style={{ fontSize: 12 }}>No sub-stages yet.</span> : null}
              </div>
            </div>

            {editable && open ? (
              <div style={{ marginTop: 14, borderTop: '1px solid var(--line)', paddingTop: 12 }}>
                <form action={updateStage} className="form">
                  <input type="hidden" name="id" value={st.id} />
                  <div className="row">
                    <label style={{ flex: 2 }}>Name<input type="text" name="name" defaultValue={st.name} required /></label>
                    <label style={{ flex: 1 }}>Colour<input type="color" name="color" defaultValue={st.color} /></label>
                    <label style={{ flex: 1 }}>Order<input type="number" name="sortOrder" defaultValue={st.sortOrder} /></label>
                    <label style={{ flex: 1 }}>SLA hours<span>Blank for none</span>
                      <input type="number" name="slaHours" min="1" defaultValue={st.slaHours ?? ''} /></label>
                  </div>
                  <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
                    <label className="inline"><input type="checkbox" name="noteRequired" defaultChecked={st.noteRequired} /> Note required</label>
                    <label className="inline"><input type="checkbox" name="followUpRequired" defaultChecked={st.followUpRequired} /> Follow-up required</label>
                    <label className="inline"><input type="checkbox" name="followUpMessageRequired" defaultChecked={st.followUpMessageRequired} /> Follow-up message required</label>
                    <label className="inline"><input type="checkbox" name="suppressesContact" defaultChecked={st.suppressesContact} /> Suppresses contact</label>
                    <label className="inline"><input type="checkbox" name="isDone" defaultChecked={st.isDone} /> Terminal</label>
                    <label className="inline"><input type="checkbox" name="isEnrollment" defaultChecked={st.isEnrollment} /> Enrolment</label>
                    <label className="inline"><input type="checkbox" name="active" defaultChecked={st.active} /> Active</label>
                  </div>
                  {/* Checkboxes rather than a multi-select: a control that needs the
                      instruction "hold ctrl or cmd" is a control most people get wrong,
                      and a <select multiple defaultValue> is a hydration hazard besides. */}
                  <fieldset style={{ border: '1px solid var(--line)', borderRadius: 8, padding: 12, margin: 0 }}>
                    <legend style={{ fontSize: 12.5, fontWeight: 550, color: 'var(--ink-2)', padding: '0 6px' }}>
                      Cannot move to
                    </legend>
                    <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                      A lead in <strong>{st.name}</strong> may not be moved to any stage ticked here.
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 6 }}>
                      {stages.filter((o) => o.id !== st.id).map((o) => (
                        <label className="inline" key={o.id}>
                          <input type="checkbox" name="cannotMoveTo" value={o.id}
                            defaultChecked={((st.cannotMoveTo ?? []) as string[]).includes(o.id)} />
                          <span className="chip"><span className="dot" style={{ background: o.color }} />{o.name}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <div className="bar" style={{ marginBottom: 0 }}>
                    <button className="btn p" type="submit">Save stage</button>
                  </div>
                </form>

                {!st.isDefault ? (
                  <form action={setDefaultStage} style={{ marginTop: 8 }}>
                    <input type="hidden" name="id" value={st.id} />
                    <button className="btn" type="submit">Make this the default stage</button>
                  </form>
                ) : null}

                <div style={{ marginTop: 14 }}>
                  <strong>Sub-stages</strong>
                  {children.map((ss) => (
                    <form action={updateSubStage} className="bar" key={ss.id} style={{ marginTop: 8, marginBottom: 0 }}>
                      <input type="hidden" name="id" value={ss.id} />
                      <input type="text" name="name" aria-label={`Name of sub-stage ${ss.name}`} defaultValue={ss.name} />
                      <select name="lossCategory" aria-label={`Loss category for ${ss.name}`} defaultValue={ss.lossCategory ?? ''}>
                        {CATEGORIES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                      </select>
                      <label className="inline"><input type="checkbox" name="suppressesContact" defaultChecked={ss.suppressesContact} /> No contact</label>
                      <label className="inline"><input type="checkbox" name="active" defaultChecked={ss.active} /> Active</label>
                      <button className="btn" type="submit">Save</button>
                    </form>
                  ))}
                  <form action={addSubStage} className="bar" style={{ marginTop: 10, marginBottom: 0 }}>
                    <input type="hidden" name="stageId" value={st.id} />
                    <input type="text" name="name" aria-label="New sub-stage name" placeholder="New sub-stage" required />
                    <select name="lossCategory" aria-label="Loss category for the new sub-stage" defaultValue="">
                      {CATEGORIES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                    </select>
                    <label className="inline"><input type="checkbox" name="suppressesContact" /> No contact</label>
                    <button className="btn" type="submit">Add sub-stage</button>
                  </form>
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
    </Shell>
  );
}
