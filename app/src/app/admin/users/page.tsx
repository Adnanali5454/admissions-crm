import { redirect } from 'next/navigation';
import { saveLimits } from './actions';
import { requirePermission } from '@/lib/auth/guard';
import { inviteUser, changeMembership } from './actions';
import { Shell } from '@/components/Shell';
import { Flash, Card, DataTable, Note, Stats, fmtDate, relative, Chip } from '@/components/ui';
import { db, pool } from '@/db/client';
import * as s from '@/db/schema';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';

export const dynamic = 'force-dynamic';

async function setState(formData: FormData) {
  'use server';
  const p = await requirePermission('user.manage');
  const id = String(formData.get('id'));
  const action = String(formData.get('action'));
  const reason = String(formData.get('reason') ?? '') || null;
  const { pool: d } = await import('@/db/client');
  const before = (await d.query(
    `SELECT state::text, assignment_state::text FROM user_org_memberships WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId])).rows[0];
  if (!before) return;

  let field = '', from = '', to = '';
  if (action === 'suspend' && id === p.membershipId) {
    redirect('/admin/users?error=' + encodeURIComponent('You cannot suspend your own account — you would lock yourself out. Ask another administrator.'));
  }
  if (action === 'suspend') {
    // Never remove the last person who can manage users: nobody could undo it.
    const others = (await d.query(
      `SELECT count(*)::int AS n FROM user_org_memberships m
         JOIN role_permissions rp ON rp.role_id = m.role_id AND rp.permission_id = 'user.manage'
        WHERE m.organization_id=$1 AND m.state='active' AND m.id <> $2`, [p.organizationId, id])).rows[0].n;
    if (others === 0) {
      redirect('/admin/users?error=' + encodeURIComponent('That is the last active administrator. Make someone else an administrator first.'));
    }
  }
  if (action === 'suspend' || action === 'reactivate') {
    to = action === 'suspend' ? 'suspended' : 'active';
    field = 'state'; from = before.state;
    await d.query(`UPDATE user_org_memberships SET state=$2::membership_state WHERE id=$1`, [id, to]);
    // A suspension that leaves their open sessions alive is not a suspension.
    if (to === 'suspended') {
      await d.query(`DELETE FROM sessions WHERE user_id = (SELECT user_id FROM user_org_memberships WHERE id=$1)`, [id]);
    }
  } else {
    to = action === 'pause' ? 'paused' : 'active';
    field = 'assignmentState'; from = before.assignment_state;
    await d.query(`UPDATE user_org_memberships SET assignment_state=$2::assignment_state WHERE id=$1`, [id, to]);
  }
  await d.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'User',$2,$3,$4,$5::jsonb,$6)`,
    [p.organizationId,
      action === 'suspend' ? 'Suspended / Disabled User'
        : action === 'reactivate' ? 'Reactivated User'
        : action === 'pause' ? 'Paused Assignment' : 'Resumed Assignment',
      id, p.membershipId, JSON.stringify([{ field, from, to }]), reason],
  );
  revalidatePath('/admin/users');
}

export default async function UsersPage({ searchParams }: {
  searchParams: Promise<{ error?: string; edit?: string }>;
}) {
  // This screen invites people, suspends them and changes what they can do. Seeing it
  // and using it are the same act, so it is gated on the permission that governs both.
  const p = await requirePermission('user.manage');
  const rows = (await pool.query(
    `SELECT m.id, m.state::text AS state, m.assignment_state::text AS assignment_state,
            m.is_default_assignee, m.last_active_at, m.joined_at,
            m.allocation_weight, m.on_duty, m.max_open_leads, m.accessible_stage_ids, m.message_limits,
            u.first_name, u.last_name, u.email, u.is_system,
            r.name AS role, r.user_type::text AS user_type,
            (SELECT count(*)::int FROM leads l WHERE l.assignee_id=m.id AND l.deleted_at IS NULL) AS leads,
            mgr_u.first_name AS manager
       FROM user_org_memberships m
       JOIN users u ON u.id=m.user_id
       JOIN roles r ON r.id=m.role_id
       LEFT JOIN user_org_memberships mgr ON mgr.id=m.manager_membership_id
       LEFT JOIN users mgr_u ON mgr_u.id=mgr.user_id
      WHERE m.organization_id=$1 ORDER BY r.name, u.first_name`, [p.organizationId])).rows;

  const sp = await searchParams;
  const canManage = p.permissions.has('user.manage');
  const roles = canManage
    ? (await pool.query(`SELECT id, name FROM roles WHERE organization_id=$1 ORDER BY name`,
        [p.organizationId])).rows
    : [];
  const stageList = (await pool.query(`SELECT id, name FROM stages WHERE organization_id=$1 ORDER BY sort_order`, [p.organizationId])).rows;
  const editing = canManage ? rows.find((r) => r.id === sp.edit) ?? null : null;

  const active = rows.filter((r) => r.state === 'active').length;
  const paused = rows.filter((r) => r.assignment_state === 'paused').length;
  const internal = rows.filter((r) => r.user_type === 'internal' && r.state !== 'suspended').length;
  const external = rows.filter((r) => r.user_type === 'external' && r.state !== 'suspended').length;

  return (
    <Shell active="/admin/users" title="Users" principal={p} subtitle={`${rows.length} memberships`}>
      <Stats items={[
        { label: 'Active', value: active },
        { label: 'Internal seats in use', value: internal },
        { label: 'External seats in use', value: external },
        { label: 'Assignment paused', value: paused, tone: paused ? 'warn' : undefined },
      ]} />
      <Flash error={sp.error} back="/admin/users" />
      <Note tone="ok">
        <strong>Pause assignment</strong> is a first-class control here. It stops a user receiving
        new leads while they keep their login and their existing pipeline — exactly what you need
        for someone on leave, without reassigning their book of work.
      </Note>
      <DataTable
        rows={rows} getKey={(r) => r.id} empty="No users."
        columns={[
          { header: 'Name', cell: (r) => <>{[r.first_name, r.last_name].filter(Boolean).join(' ')}
            {r.is_default_assignee ? <span className="pill" style={{ marginLeft: 6 }}>default</span> : null}
            {r.is_system ? <span className="pill" style={{ marginLeft: 6 }}>system</span> : null}
            <div className="muted">{r.email}</div></> },
          { header: 'Role', cell: (r) => <Chip>{r.role}</Chip> },
          { header: 'Type', cell: (r) => r.user_type },
          { header: 'Reports to', cell: (r) => r.manager ?? <span className="muted">—</span> },
          { header: 'State', cell: (r) => r.state },
          { header: 'Assignment', cell: (r) => (r.assignment_state === 'paused'
            ? <span className="warn">paused</span> : 'active') },
          { header: 'Open leads', align: 'right', cell: (r) => Number(r.leads) },
          { header: 'Last active', cell: (r) => relative(r.last_active_at) },
          { header: 'Joined', cell: (r) => fmtDate(r.joined_at) },
          { header: '', cell: (r) => (r.is_system ? null : (
            <div className="inline">
              <form action={setState}>
                <input type="hidden" name="id" value={r.id} />
                <input type="hidden" name="action" value={r.assignment_state === 'paused' ? 'resume' : 'pause'} />
                <button className="btn" type="submit">{r.assignment_state === 'paused' ? 'Resume' : 'Pause'}</button>
              </form>
              <form action={setState}>
                <input type="hidden" name="id" value={r.id} />
                <input type="hidden" name="action" value={r.state === 'suspended' ? 'reactivate' : 'suspend'} />
                <button className="btn" type="submit">{r.state === 'suspended' ? 'Reactivate' : 'Suspend'}</button>
              </form>
              {canManage ? (
                <a className="btn" href={sp.edit === r.id ? '/admin/users' : `/admin/users?edit=${r.id}`}>
                  {sp.edit === r.id ? 'Close' : 'Role'}
                </a>
              ) : null}
            </div>
          )) },
        ]}
      />
      {editing ? (
        <Card title={`${[editing.first_name, editing.last_name].filter(Boolean).join(' ')} — role and reporting line`}
          note="'team' scope is built on the reporting line, so this is what decides whose book a manager can see.">
          <form action={changeMembership} className="bar" style={{ marginBottom: 0 }}>
            <input type="hidden" name="id" value={editing.id} />
            <span className="muted">Role</span>
            <select name="roleId" aria-label="Role" defaultValue={roles.find((x) => x.name === editing.role)?.id ?? ''}>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            <span className="muted">Reports to</span>
            <select name="managerId" aria-label="Reports to" defaultValue="">
              <option value="">— nobody —</option>
              {rows.filter((r) => r.id !== editing.id).map((r) => (
                <option key={r.id} value={r.id}>
                  {[r.first_name, r.last_name].filter(Boolean).join(' ')} · {r.role}
                </option>
              ))}
            </select>
            <button className="btn p" type="submit">Save</button>
          </form>
        </Card>
      ) : null}

      {editing ? (
        <Card title={`${[editing.first_name, editing.last_name].filter(Boolean).join(' ')} — allocation, capacity and limits`}
          note="A share of 0 means no new leads and no re-enquiries. Capacity is the number of open leads after which routing skips this person. Message limits are per sender.">
          <form action={saveLimits} className="form">
            <input type="hidden" name="id" value={editing.id} />
            <div className="row">
              <label>Share (0 = none)<input name="weight" type="number" min={0} max={10} defaultValue={editing.allocation_weight ?? 1} /></label>
              <label>Max open leads<input name="max_open" type="number" min={0} defaultValue={editing.max_open_leads ?? ''} placeholder="no cap" /></label>
              <label className="inline"><input type="checkbox" name="on_duty" defaultChecked={editing.on_duty !== false} /> On duty</label>
            </div>
            <div className="row">
              {['whatsapp', 'sms', 'email'].map((ch) => (
                <fieldset key={ch} style={{ border: 0, padding: 0 }}>
                  <legend className="muted">{ch} per</legend>
                  {['day', 'week', 'month'].map((per) => (
                    <label key={per} className="inline">{per} <input name={`${ch}_${per}`} type="number" min={0} style={{ width: 70 }}
                      defaultValue={(editing.message_limits ?? {})[ch]?.[per] ?? ''} /></label>
                  ))}
                </fieldset>
              ))}
            </div>
            <fieldset style={{ border: 0, padding: 0 }}>
              <legend className="muted">Stages this person may see (none ticked = all)</legend>
              <div className="inline" style={{ flexWrap: 'wrap' }}>
                {stageList.map((st) => (
                  <label key={st.id} className="inline"><input type="checkbox" name="stages" value={st.id}
                    defaultChecked={(editing.accessible_stage_ids ?? []).includes(st.id)} /> {st.name}</label>
                ))}
              </div>
            </fieldset>
            <div><button className="btn p" type="submit">Save</button></div>
          </form>
        </Card>
      ) : null}

      {canManage ? (
        <Card title="Invite someone"
          note="Creates the membership only. No password is set here, so the account cannot sign in until one is provisioned.">
          <form action={inviteUser} className="bar" style={{ marginBottom: 0 }}>
            <input type="text" name="firstName" aria-label="First name" placeholder="First name" required />
            <input type="text" name="lastName" aria-label="Last name" placeholder="Last name" />
            <input type="email" name="email" aria-label="Work email" placeholder="name@example.com" required />
            <select name="roleId" required aria-label="Role" defaultValue="">
              {/* Not disabled: a browser refuses to select a disabled option, so the DOM
                  resolves differently from the server HTML and hydration fails. `required`
                  on the select already stops an empty value being submitted. */}
              <option value="">Role…</option>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            <button className="btn p" type="submit">Invite</button>
          </form>
        </Card>
      ) : null}

      <Card title="Seat model"
        note="Suspending frees a seat; pausing does not. Users are never deleted — deleting one would orphan every record they touched.">
        <div className="kvrow"><span>Internal users</span><span>{internal} in use</span></div>
        <div className="kvrow"><span>External users (publishers, interviewers)</span><span>{external} in use</span></div>
      </Card>
    </Shell>
  );
}
