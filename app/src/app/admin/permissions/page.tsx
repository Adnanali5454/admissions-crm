import React from 'react';
import { eq, inArray } from 'drizzle-orm';
import { db, pool } from '@/db/client';
import * as s from '@/db/schema';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Note } from '@/components/ui';
import { PermGroup, type PermItem } from '@/components/PermGroup';
import { saveEdmRole, duplicateRole, addRole } from './actions';

export const dynamic = 'force-dynamic';

/** edMission calls these roles by their longer names; the short ones are what the code keys on. */
const SHOWN_AS: Record<string, string> = { Manager: 'Manager Role', Counsellor: 'Counselor Role' };
const shown = (name: string) => SHOWN_AS[name] ?? name;

function ScopeSelect({ id, value }: { id: string; value: string }) {
  return (
    <select name={`scope:${id}`} aria-label={`Scope of ${id}`} defaultValue={value}>
      <option value="own">own</option>
      <option value="team">team</option>
      <option value="org">org</option>
    </select>
  );
}

export default async function PermissionsPage({ searchParams }: {
  searchParams: Promise<{ error?: string; role?: string; saved?: string }>;
}) {
  // The role matrix decides what everyone else can do. Reading it and rewriting it
  // are the same screen, so both need the permission that governs people.
  const p = await requirePermission('user.manage');
  const sp = await searchParams;

  const roles = await db.select().from(s.roles).where(eq(s.roles.organizationId, p.organizationId));
  const perms = await db.select().from(s.permissions);
  const rp = roles.length
    ? await db.select().from(s.rolePermissions).where(inArray(s.rolePermissions.roleId, roles.map((r) => r.id)))
    : [];
  const catalogue = (await pool.query(
    `SELECT id, grp, label, description, kind, is_new, maps_to FROM edm_permissions ORDER BY sort`)).rows;
  const grants = (await pool.query(
    `SELECT role_id, edm_permission_id FROM role_edm_permissions
      WHERE role_id = ANY($1::uuid[])`, [roles.map((r) => r.id)])).rows;
  const counts = (await pool.query(
    `SELECT role_id, count(*)::int AS n FROM user_org_memberships
      WHERE organization_id=$1 GROUP BY role_id`, [p.organizationId])).rows;
  const userCount = new Map<string, number>(counts.map((c) => [c.role_id as string, Number(c.n)]));
  const granted = new Set(rp.map((r) => `${r.roleId}|${r.permissionId}`));
  const scopeAt = new Map(rp.map((r) => [`${r.roleId}|${r.permissionId}`, r.scope]));
  const scopeOf = new Map(roles.map((r) => [r.id, scopeAt.get(`${r.id}|lead.view`) ?? '—']));
  const edmGranted = new Set(grants.map((g) => `${g.role_id}|${g.edm_permission_id}`));
  const editing = roles.find((r) => r.id === sp.role) ?? null;

  const mappedAll = new Set(catalogue.flatMap((c) => c.maps_to as string[]));
  const extras = perms.filter((x) => !mappedAll.has(x.id));
  const sorted = [...roles].sort((a, b) => Number(b.isSystem) - Number(a.isSystem) || a.name.localeCompare(b.name));

  // The portal tags on a role card: Admin when it holds any Admin Console permission, CRM for the rest.
  const portals = (roleId: string, userType: string, name: string): string[] => {
    if (userType !== 'internal') return [name];
    const mine = catalogue.filter((c) => c.kind === 'internal' && edmGranted.has(`${roleId}|${c.id}`));
    const out: string[] = [];
    if (mine.some((c) => c.grp === 'Admin Console')) out.push('Admin');
    if (mine.some((c) => c.grp !== 'Admin Console')) out.push('CRM');
    return out;
  };

  const groupsFor = (kind: string, roleId: string) => {
    const by = new Map<string, PermItem[]>();
    for (const c of catalogue.filter((x) => x.kind === kind)) {
      if (!by.has(c.grp)) by.set(c.grp, []);
      by.get(c.grp)!.push({ id: c.id, label: c.label, description: c.description, isNew: c.is_new, checked: edmGranted.has(`${roleId}|${c.id}`) });
    }
    return [...by.entries()];
  };

  return (
    <Shell
      active="/admin/permissions" principal={p}
      title="User Roles"
      subtitle={`${roles.length} roles · ${catalogue.filter((c) => c.kind === 'internal').length} permissions. Record scope (own / team / org) is enforced in the query, not by a toggle the client sets.`}
    >
      {sp.error ? <Note tone="danger">{sp.error}</Note> : null}
      {sp.saved ? <Note tone="info">Role updated.</Note> : null}

      {!editing ? (
        <>
          <div className="adm-sub">
            <span />
            <details className="adm-create">
              <summary className="btn p">+ Create New Role</summary>
              <form action={addRole} className="panel adm-pop">
                <input type="text" name="name" aria-label="New role name" placeholder="New role name" required />
                <button className="btn p" type="submit">Add role</button>
              </form>
            </details>
          </div>

          {sorted.map((r) => {
            const n = userCount.get(r.id) ?? 0;
            return (
              <div className="row-card adm-role" key={r.id}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>{shown(r.name)}</div>
                  <div className="muted" style={{ fontSize: 12 }}>{r.description ?? shown(r.name)}</div>
                </div>
                <span className="tag grey">{n} {n === 1 ? 'User' : 'Users'}</span>
                {portals(r.id, r.userType, r.name).map((t) => <span className="tag blue" key={t}>{t}</span>)}
                <span className="tag">{scopeOf.get(r.id) ?? '—'} scope</span>
                <a className="btn" href={`/admin/permissions?role=${r.id}`} aria-label={`Edit ${shown(r.name)}`}>Edit</a>
                <form action={duplicateRole}>
                  <input type="hidden" name="roleId" value={r.id} />
                  <button className="btn" type="submit" aria-label={`Duplicate ${shown(r.name)}`}>Duplicate</button>
                </form>
              </div>
            );
          })}
        </>
      ) : (
        <form action={saveEdmRole} className="card" style={{ marginBottom: 14 }}>
          <input type="hidden" name="roleId" value={editing.id} />
          <div className="adm-sub">
            <h2 style={{ margin: 0, fontSize: 16 }}>Edit User Role</h2>
            <a className="btn" href="/admin/permissions">Back to roles</a>
          </div>

          <h3 style={{ fontSize: 14, margin: '8px 0 2px' }}>Role Information</h3>
          <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>Enter basic details about the role</p>
          <div className="adm-pgrid" style={{ marginBottom: 14 }}>
            <label>Role Name*<input type="text" name="name" defaultValue={editing.name} required aria-label="Role Name" /></label>
            <label>Description*<input type="text" name="description" defaultValue={editing.description ?? ''} aria-label="Description" /></label>
            <label>Role Type*
              <input type="text" value={editing.userType === 'internal' ? 'Internal' : editing.name} readOnly aria-label="Role Type" />
            </label>
            <label>Users
              <input type="text" value={String(userCount.get(editing.id) ?? 0).padStart(2, '0')} readOnly aria-label="Users" />
            </label>
            <label>Lead visibility scope
              <select name="scope:lead.view" defaultValue={scopeOf.get(editing.id) === '—' ? 'own' : scopeOf.get(editing.id)} aria-label="Record scope">
                <option value="own">own — the user&rsquo;s own leads</option>
                <option value="team">team — adds everyone reporting to them</option>
                <option value="org">org — every lead</option>
              </select>
            </label>
          </div>

          {editing.userType === 'internal' ? (
            <>
              <h3 style={{ fontSize: 14, margin: '8px 0 2px' }}>Permissions <span className="hash">{catalogue.filter((c) => c.kind === 'internal' && edmGranted.has(`${editing.id}|${c.id}`)).length}</span></h3>
              <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>Select which permissions to grant to this role</p>
              <div className="adm-pgrid">
                {groupsFor('internal', editing.id).map(([g, items]) => <PermGroup key={g} title={g} items={items} />)}
              </div>
              {extras.length ? (
                <fieldset className="adm-pgroup" style={{ marginTop: 6 }}>
                  <legend><span>Custom extras</span><span className="hash">{extras.filter((x) => granted.has(`${editing.id}|${x.id}`)).length}</span></legend>
                  <p className="muted" style={{ fontSize: 12, margin: '0 0 6px' }}>Controls edMission does not have: privacy, consent, erasure, duplicates, finance and exports.</p>
                  {extras.map((x) => (
                    <label className="adm-pitem" key={x.id}>
                      <input type="checkbox" name="extra" value={x.id} defaultChecked={granted.has(`${editing.id}|${x.id}`)} />
                      <span><strong>{x.description ?? x.id}</strong> <code className="muted">{x.id}</code></span>
                      <ScopeSelect id={x.id} value={scopeAt.get(`${editing.id}|${x.id}`) ?? 'own'} />
                    </label>
                  ))}
                </fieldset>
              ) : null}
              <details className="adm-acc" style={{ marginTop: 6 }}>
                <summary><span className="adm-acc-title">Enforced permissions</span><span className="hash">what the catalogue ticks grant, and how far each one reaches</span><span className="adm-acc-caret" aria-hidden="true">⌄</span></summary>
                <p className="muted" style={{ fontSize: 12, margin: '6px 0' }}>
                  Ticks above decide which of these a role holds. The scope of each decides which records it reaches: own, team or org.
                  Lead visibility scope (above) is the one that governs record visibility, and new grants follow it.
                </p>
                {perms.filter((x) => mappedAll.has(x.id)).map((x) => (
                  <div className="adm-pitem" key={x.id}>
                    <input type="checkbox" value={x.id} checked={granted.has(`${editing.id}|${x.id}`)} disabled readOnly aria-label={`${x.id} (set by the ticks above)`} />
                    <span style={{ flex: 1 }}><strong>{x.description ?? x.id}</strong> <code className="muted">{x.id}</code></span>
                    {x.id === 'lead.view' ? <span className="muted" style={{ fontSize: 12 }}>set by Lead visibility scope</span>
                      : <ScopeSelect id={x.id} value={scopeAt.get(`${editing.id}|${x.id}`) ?? 'own'} />}
                  </div>
                ))}
              </details>
            </>
          ) : (
            <>
              <Note tone="info">
                {editing.name === 'Interviewer'
                  ? 'This role is an Interviewer role. Users with it can only access the Interviewer portal and will not receive Admin or CRM permissions.'
                  : 'This role is a Publisher role. You can modify Publisher permissions for this role.'}
              </Note>
              {groupsFor('publisher', editing.id).map(([g, items]) => <PermGroup key={g} title={g} items={items} />)}
            </>
          )}
          <button className="btn p" type="submit" style={{ marginTop: 10 }}>Update Role</button>
        </form>
      )}

      <details className="adm-acc" style={{ marginTop: 14 }}>
        <summary><span className="adm-acc-title">Permission matrix</span><span className="hash">every role against every permission</span><span className="adm-acc-caret" aria-hidden="true">⌄</span></summary>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Permission</th>
                {sorted.map((r) => (
                  <th key={r.id} className="right">
                    {shown(r.name)}
                    <div className="muted" style={{ fontWeight: 400, textTransform: 'none' }}>
                      {r.userType} · {scopeOf.get(r.id) ?? '—'}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...new Set(catalogue.filter((c) => c.kind === 'internal').map((c) => c.grp as string))].map((g) => (
                <React.Fragment key={g}>
                  <tr><td colSpan={sorted.length + 1} className="muted"><strong>{g}</strong></td></tr>
                  {catalogue.filter((c) => c.kind === 'internal' && c.grp === g).map((c) => (
                    <tr key={c.id}>
                      <td>{c.label}</td>
                      {sorted.map((r) => (
                        <td key={r.id} className="right">
                          {edmGranted.has(`${r.id}|${c.id}`) ? <span>●</span> : <span className="muted">·</span>}
                        </td>
                      ))}
                    </tr>
                  ))}
                </React.Fragment>
              ))}
              <tr><td colSpan={sorted.length + 1} className="muted"><strong>Custom extras</strong></td></tr>
              {extras.map((x) => (
                <tr key={x.id}>
                  <td>{x.description ?? x.id}<div className="muted"><code>{x.id}</code></div></td>
                  {sorted.map((r) => (
                    <td key={r.id} className="right">
                      {granted.has(`${r.id}|${x.id}`) ? <span>●</span> : <span className="muted">·</span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </Shell>
  );
}
