import { redirect } from 'next/navigation';
import { asc, eq } from 'drizzle-orm';
import { db } from '@/db/client';
import * as s from '@/db/schema';
import { currentPrincipal, can } from '@/lib/auth/session';
import { Shell } from '@/components/Shell';
import { Note } from '@/components/ui';
import {
  addField, updateField,
  saveFieldGroup, moveFieldGroup, deleteFieldGroup, setFieldGroup,
} from './actions';
import { FIELD_TYPES, CONTEXTS, PII_CLASSES } from './constants';

export const dynamic = 'force-dynamic';

export default async function FieldsPage({ searchParams }: {
  searchParams: Promise<{ error?: string; edit?: string; groups?: string }>;
}) {
  const p = await currentPrincipal();
  if (!p) redirect('/login');
  if (!can(p, 'config.view')) redirect('/leads?denied=config.view');
  const sp = await searchParams;
  const editable = p.permissions.has('config.manage');

  const groups = await db.select().from(s.fieldGroups)
    .where(eq(s.fieldGroups.organizationId, p.organizationId)).orderBy(asc(s.fieldGroups.sortOrder));
  const fields = await db.select().from(s.fields)
    .where(eq(s.fields.organizationId, p.organizationId));

  const byGroup = new Map<string, typeof fields>();
  for (const f of fields) {
    const k = f.groupId ?? 'none';
    if (!byGroup.has(k)) byGroup.set(k, []);
    byGroup.get(k)!.push(f);
  }

  const active = fields.filter((f) => f.active).length;

  return (
    <Shell
      active="/admin/fields" principal={p}
      title="Fields"
      subtitle={`${active} active of ${fields.length} · one registry, four surfaces`}
    >
      {sp.error ? <Note tone="danger">{sp.error}</Note> : null}
      <div className="note">
        One registry with a <code>contexts</code> list, so a field defined once appears on the
        CRM record, the application and the public form without being redefined. Keys are
        immutable and sanitised, because a key becomes a JSON path in generated SQL. A key is fixed
        once written for exactly that reason; everything else about a field can change.
      </div>

      {editable ? (
        <div className="card" style={{ marginBottom: 14 }}>
          <strong>Add a field</strong>
          <form action={addField} className="form" style={{ marginTop: 8 }}>
            <div className="row">
              <label style={{ flex: 2 }}>Label<input type="text" name="label" required placeholder="Current CTC" /></label>
              <label style={{ flex: 2 }}>Key<span>Permanent. Lowercase, letters, numbers, underscores.</span>
                <input type="text" name="key" required pattern="[a-z][a-z0-9_]{0,47}" placeholder="current_ctc" /></label>
              <label style={{ flex: 1 }}>Type
                <select name="type" defaultValue="textbox">
                  {FIELD_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
              <label style={{ flex: 1 }}>PII
                <select name="piiClass" defaultValue="none">
                  {PII_CLASSES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
            </div>
            <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
              <span className="muted" style={{ fontSize: 12 }}>Surfaces:</span>
              {CONTEXTS.map((c) => (
                <label className="inline" key={c}>
                  <input type="checkbox" name="contexts" value={c} defaultChecked={c === 'crm'} /> {c}
                </label>
              ))}
            </div>
            <div><button className="btn p" type="submit">Add field</button></div>
          </form>
        </div>
      ) : null}

      {/* Group management.
          The old product gave this its own admin route — five names and a drag handle —
          and stored the order as array position, so two administrators reordering at the
          same time overwrote each other. It is a panel here rather than a second route
          for one concept, the order is an explicit integer swapped inside a transaction,
          and a group can be removed once it is empty. */}
      {editable ? (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="bar" style={{ justifyContent: 'space-between' }}>
            <strong>Field groups</strong>
            <a className="btn" href={sp.groups ? '/admin/fields' : '/admin/fields?groups=1'}>
              {sp.groups ? 'Close' : `Manage ${groups.length} groups`}
            </a>
          </div>
          {sp.groups ? (
            <>
              <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
                Groups are the sections of the lead edit page, in this order. A group set to
                collapse by default keeps a form with twenty-five fields readable — the fields
                are still there, just not all shouting at once.
              </p>
              <div className="tablewrap" style={{ marginTop: 8 }}>
                <table>
                  <thead>
                    <tr><th>Order</th><th>Name</th><th>Fields</th><th>On the form</th><th /></tr>
                  </thead>
                  <tbody>
                    {groups.map((g, i) => (
                      <tr key={g.id}>
                        <td className="muted">{i + 1}</td>
                        <td>
                          <form action={saveFieldGroup} className="bar" style={{ gap: 6 }}>
                            <input type="hidden" name="id" value={g.id} />
                            <input type="text" name="name" defaultValue={g.name}
                              aria-label={`Name of group ${g.name}`} required />
                            <label className="inline">
                              <input type="checkbox" name="collapsed" defaultChecked={g.collapsedByDefault} />
                              <span>collapsed</span>
                            </label>
                            <button className="btn sm" type="submit">Save</button>
                          </form>
                        </td>
                        <td className="muted">{(byGroup.get(g.id) ?? []).length}</td>
                        <td className="muted">{g.collapsedByDefault ? 'collapsed by default' : 'open'}</td>
                        <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                          <form action={moveFieldGroup} style={{ display: 'inline' }}>
                            <input type="hidden" name="id" value={g.id} />
                            <input type="hidden" name="dir" value="up" />
                            <button className="btn sm" type="submit" disabled={i === 0}
                              aria-label={`Move ${g.name} up`}>↑</button>
                          </form>{' '}
                          <form action={moveFieldGroup} style={{ display: 'inline' }}>
                            <input type="hidden" name="id" value={g.id} />
                            <input type="hidden" name="dir" value="down" />
                            <button className="btn sm" type="submit" disabled={i === groups.length - 1}
                              aria-label={`Move ${g.name} down`}>↓</button>
                          </form>{' '}
                          <form action={deleteFieldGroup} style={{ display: 'inline' }}>
                            <input type="hidden" name="id" value={g.id} />
                            <button className="btn sm danger" type="submit"
                              disabled={(byGroup.get(g.id) ?? []).length > 0}
                              title={(byGroup.get(g.id) ?? []).length > 0
                                ? 'Move its fields elsewhere first' : 'Delete this group'}>
                              Delete
                            </button>
                          </form>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <form action={saveFieldGroup} className="bar" style={{ gap: 6, marginTop: 10 }}>
                <input type="text" name="name" placeholder="New group name" aria-label="New group name" required />
                <label className="inline">
                  <input type="checkbox" name="collapsed" />
                  <span>collapsed by default</span>
                </label>
                <button className="btn p" type="submit">Add group</button>
              </form>
            </>
          ) : null}
        </div>
      ) : null}

      {/* A field with no group used to render nowhere at all, so anything added here
          vanished from the screen the moment it was saved. Ungrouped is a real bucket. */}
      {[...groups.map((g) => ({ id: g.id, name: g.name })),
        { id: 'none', name: 'Ungrouped' }].map((g) => {
        const fs = (byGroup.get(g.id) ?? []).sort((a, b) => a.label.localeCompare(b.label));
        if (!fs.length) return null;
        return (
          <div className="card" key={g.id} style={{ marginBottom: 12 }}>
            <h3 style={{ marginTop: 0, fontSize: 14 }}>{g.name}</h3>
            <div className="tablewrap">
              <table>
                <thead>
                  <tr><th>Label</th><th>Key</th><th>Type</th><th>Surfaces</th><th>Required in</th><th>Flags</th><th>PII</th>{editable ? <th /> : null}</tr>
                </thead>
                <tbody>
                  {fs.map((f) => {
                    const v = (f.validation ?? {}) as Record<string, unknown>;
                    const req = (v.required ?? {}) as Record<string, boolean>;
                    const requiredIn = Object.entries(req).filter(([, on]) => on).map(([k]) => k);
                    return (
                      <tr key={f.id} style={{ opacity: f.active ? 1 : 0.5 }}>
                        <td>{f.label}{f.isSystem ? <span className="chip" style={{ marginLeft: 6 }}>system</span> : null}</td>
                        <td className="muted"><code>{f.key}</code></td>
                        <td>{f.type}</td>
                        <td className="muted">{(f.contexts ?? []).join(', ')}</td>
                        <td>{requiredIn.length ? requiredIn.join(', ') : <span className="muted">—</span>}</td>
                        <td className="muted">
                          {v.oneTimeEdit ? 'write-once ' : ''}
                          {v.feeVariesByThisField ? 'affects fee ' : ''}
                          {v.pattern ? 'pattern ' : ''}
                          {!f.active ? 'inactive' : ''}
                        </td>
                        <td className={f.piiClass === 'sensitive' || f.piiClass === 'financial' ? 'warn' : 'muted'}>
                          {f.piiClass}
                        </td>
                        {editable ? (
                          <td>
                            <a className="btn" href={sp.edit === f.id ? '/admin/fields' : `/admin/fields?edit=${f.id}`}>
                              {sp.edit === f.id ? 'Close' : 'Edit'}
                            </a>
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {editable && fs.some((f) => f.id === sp.edit) ? (() => {
              const f = fs.find((x) => x.id === sp.edit)!;
              return (
                <form action={updateField} className="form" style={{ marginTop: 12, borderTop: '1px solid var(--line)', paddingTop: 12 }}>
                  <input type="hidden" name="id" value={f.id} />
                  <div className="row">
                    <label style={{ flex: 2 }}>Label<input type="text" name="label" defaultValue={f.label} required /></label>
                    <label style={{ flex: 1 }}>Key<span>Immutable</span>
                      <input type="text" value={f.key} readOnly disabled /></label>
                    <label style={{ flex: 1 }}>PII
                      <select name="piiClass" defaultValue={f.piiClass}>
                        {PII_CLASSES.map((t) => <option key={t} value={t}>{t}</option>)}
                      </select>
                    </label>
                  </div>
                  <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
                    <span className="muted" style={{ fontSize: 12 }}>Surfaces:</span>
                    {CONTEXTS.map((c) => (
                      <label className="inline" key={c}>
                        <input type="checkbox" name="contexts" value={c}
                          defaultChecked={(f.contexts ?? []).includes(c)} /> {c}
                      </label>
                    ))}
                    <label className="inline">
                      <input type="checkbox" name="active" defaultChecked={f.active} /> Active
                    </label>
                  </div>
                  <div><button className="btn p" type="submit">Save field</button></div>
                </form>
                );
              })() : null}
            {editable && fs.some((x) => x.id === sp.edit) ? (() => {
              const f = fs.find((x) => x.id === sp.edit)!;
              return (
                <form action={setFieldGroup} className="bar" style={{ gap: 6, marginTop: 10 }}>
                  <input type="hidden" name="id" value={f.id} />
                  <span className="muted" style={{ fontSize: 12 }}>Section on the form:</span>
                  <select name="groupId" defaultValue={f.groupId ?? ''} aria-label="Field group">
                    <option value="">— ungrouped —</option>
                    {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                  <button className="btn sm" type="submit">Move</button>
                </form>
              );
            })() : null}
          </div>
        );
      })}
    </Shell>
  );
}
