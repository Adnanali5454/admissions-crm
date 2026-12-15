import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Flash, Avatar } from '@/components/ui';
import { pool } from '@/db/client';
import { addGroup, saveHeads, addMembers, removeMember, renameGroup, deleteGroup } from './actions';

export const dynamic = 'force-dynamic';
const BASE = '/admin/groups';

type G = { id: string; name: string; parent_id: string | null; is_default: boolean };
type P = { id: string; name: string; role: string };

export default async function GroupsPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; view?: string }> }) {
  const p = await requirePermission('group.manage');
  const sp = await searchParams;
  const org = p.organizationId;
  const tree = sp.view === 'tree';

  const groups = (await pool.query(`SELECT id, name, parent_id, is_default FROM groups WHERE organization_id=$1 ORDER BY is_default DESC, created_at, name`, [org])).rows as G[];
  const people = (await pool.query(
    `SELECT m.id, concat(u.first_name,' ',coalesce(u.last_name,'')) AS name, r.name AS role
       FROM user_org_memberships m JOIN users u ON u.id=m.user_id JOIN roles r ON r.id=m.role_id
      WHERE m.organization_id=$1 AND NOT u.is_system AND m.state <> 'suspended' ORDER BY u.first_name`, [org])).rows as P[];
  const heads = (await pool.query(`SELECT h.group_id, h.membership_id, h.sibling_visibility FROM group_heads h JOIN groups g ON g.id=h.group_id WHERE g.organization_id=$1`, [org])).rows;
  const members = (await pool.query(`SELECT x.group_id, x.membership_id FROM group_members x JOIN groups g ON g.id=x.group_id WHERE g.organization_id=$1`, [org])).rows;
  // The system user can head or sit in a group but is never offered as a choice.
  const everyone = (await pool.query(`SELECT m.id, concat(u.first_name,' ',coalesce(u.last_name,'')) AS name FROM user_org_memberships m JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1`, [org])).rows as { id: string; name: string }[];
  const nameOf = new Map(everyone.map((x) => [x.id, x.name.trim()]));
  const level = (g: G): number => { let n = 1; let cur = g; const seen = new Set<string>(); while (cur.parent_id && !seen.has(cur.id)) { seen.add(cur.id); const up = groups.find((x) => x.id === cur.parent_id); if (!up) break; cur = up; n++; } return n; };
  const ordered: G[] = [];
  const walk = (parent: string | null) => { for (const g of groups.filter((x) => x.parent_id === parent)) { ordered.push(g); walk(g.id); } };
  walk(null);
  for (const g of groups) if (!ordered.includes(g)) ordered.push(g);

  return (
    <Shell active="/admin/groups" title="Groups" principal={p} subtitle="Teams, their heads and who sits in them">
      <Flash ok={sp.ok} error={sp.error} back={BASE} />
      <Note>
        A head sees the leads of everyone in their group and in the groups below it, when their role reads at team level.
        Roles that read at organisation level already see everything.
      </Note>
      <div className="listbar" style={{ marginBottom: 12 }}>
        <Link className={tree ? 'btn sm' : 'btn sm primary'} href={BASE}>List View</Link>
        <Link className={tree ? 'btn sm primary' : 'btn sm'} href={`${BASE}?view=tree`}>Hierarchical View</Link>
      </div>

      <Card title="Add group" note="Leave the parent empty for a top-level group.">
        <form action={addGroup} className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input name="name" placeholder="Group name" maxLength={80} required />
          <select name="parent_id" defaultValue=""><option value="">— top level —</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
          <button className="btn primary" type="submit">Add Group</button>
        </form>
      </Card>

      {ordered.map((g) => {
        const gh = heads.filter((h) => h.group_id === g.id);
        const gm = members.filter((m) => m.group_id === g.id);
        const lv = level(g);
        return (
          <Card key={g.id} title={`L${lv} · ${g.name}`} note={`${gm.length} direct report${gm.length === 1 ? '' : 's'}`}>
            <div style={tree ? { marginLeft: (lv - 1) * 24 } : undefined}>
              <div className="muted" style={{ marginBottom: 6 }}>Head</div>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                {gh.length ? gh.map((h) => <span key={h.membership_id} className="pill"><Avatar name={nameOf.get(h.membership_id) ?? '?'} /> {nameOf.get(h.membership_id) ?? 'Unknown'}</span>) : <span className="muted">No head yet</span>}
              </div>
              <details>
                <summary>Edit heads</summary>
                <form action={saveHeads} style={{ marginTop: 8 }}>
                  <input type="hidden" name="group_id" value={g.id} />
                  {people.map((x) => {
                    const h = gh.find((y) => y.membership_id === x.id);
                    return (
                      <label key={x.id} className="row" style={{ gap: 8, padding: '2px 0' }}>
                        <input type="checkbox" name="head" value={x.id} defaultChecked={!!h} />
                        <span style={{ flex: 1 }}>{x.name.trim()} <span className="muted">· {x.role}</span></span>
                        <label className="muted"><input type="checkbox" name="sibling" value={x.id} defaultChecked={!!h?.sibling_visibility} /> Colleague access</label>
                      </label>
                    );
                  })}
                  <button className="btn primary sm" type="submit">Save</button>
                </form>
              </details>
              <details>
                <summary>Add User</summary>
                <form action={addMembers} style={{ marginTop: 8 }}>
                  <input type="hidden" name="group_id" value={g.id} />
                  <select name="member" multiple size={6} style={{ minWidth: 260 }}>
                    {people.filter((x) => !gm.some((m) => m.membership_id === x.id)).map((x) => <option key={x.id} value={x.id}>{x.name.trim()} · {x.role}</option>)}
                  </select>
                  <div><button className="btn primary sm" type="submit">Add</button></div>
                </form>
              </details>
              {gm.length ? (
                <ul style={{ margin: '8px 0', paddingLeft: 18 }}>
                  {gm.map((m) => (
                    <li key={m.membership_id}>
                      {nameOf.get(m.membership_id) ?? 'Unknown'}{' '}
                      <form action={removeMember} style={{ display: 'inline' }}>
                        <input type="hidden" name="group_id" value={g.id} /><input type="hidden" name="membership_id" value={m.membership_id} />
                        <button className="btn sm" type="submit">Remove</button>
                      </form>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <form action={renameGroup} className="row" style={{ gap: 6 }}>
                  <input type="hidden" name="group_id" value={g.id} />
                  <input name="name" defaultValue={g.name} maxLength={80} aria-label="Group name" />
                  <button className="btn sm" type="submit">Rename</button>
                </form>
                {g.is_default ? null : (
                  <form action={deleteGroup}><input type="hidden" name="group_id" value={g.id} /><button className="btn sm danger" type="submit">Delete</button></form>
                )}
              </div>
            </div>
          </Card>
        );
      })}
    </Shell>
  );
}
