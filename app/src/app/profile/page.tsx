import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requirePrincipal } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, DataTable, Flash, fmtDateTime } from '@/components/ui';
import { pool } from '@/db/client';
import { readSessionCookie, unsign } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

async function signOutDevice(formData: FormData) {
  'use server';
  const p = await requirePrincipal();
  await pool.query(`DELETE FROM sessions WHERE id=$1 AND user_id=$2`, [String(formData.get('id')), p.userId]);
  await pool.query(`INSERT INTO audit_log (organization_id, category, action, actor_id, changes, reason) VALUES ($1,'Session','Logged out',$2,'[]'::jsonb,'device signed out remotely')`, [p.organizationId, p.membershipId]);
  revalidatePath('/profile'); redirect('/profile?ok=Device+signed+out');
}
async function signOutOthers() {
  'use server';
  const p = await requirePrincipal();
  const raw = await readSessionCookie();
  const mine = (raw && unsign(raw)) || '';
  await pool.query(`DELETE FROM sessions WHERE user_id=$1 AND id <> $2`, [p.userId, mine]);
  revalidatePath('/profile'); redirect('/profile?ok=Every+other+device+signed+out');
}

export default async function ProfilePage({ searchParams }: { searchParams: Promise<{ ok?: string }> }) {
  const p = await requirePrincipal();
  const sp = await searchParams;
  void cookies;
  const me = (await pool.query(
    `SELECT u.email, m.joined_at, r.name AS role, NULLIF(trim(concat(mu.first_name,' ',coalesce(mu.last_name,''))),'') AS manager, g.name AS grp
       FROM user_org_memberships m JOIN users u ON u.id=m.user_id JOIN roles r ON r.id=m.role_id
       LEFT JOIN user_org_memberships mm ON mm.id=m.manager_membership_id LEFT JOIN users mu ON mu.id=mm.user_id LEFT JOIN groups g ON g.id=m.group_id
      WHERE m.id=$1`, [p.membershipId])).rows[0];
  const sessions = (await pool.query(`SELECT id, ip, user_agent, device_class, created_at, expires_at FROM sessions WHERE user_id=$1 AND expires_at > now() ORDER BY created_at DESC`, [p.userId])).rows;
  const recent = (await pool.query(`SELECT at, ip, success FROM login_attempts WHERE email=$1 ORDER BY at DESC LIMIT 10`, [me.email])).rows;
  return (
    <Shell active="/profile" title="My profile" principal={p} subtitle={`${p.firstName} ${p.lastName ?? ''} · ${me.role}`}>
      <Flash ok={sp.ok} back="/profile" />
      <Card title="About you">
        <div className="kvrow"><span>Email</span><span>{me.email}</span></div>
        <div className="kvrow"><span>Role</span><span>{me.role}</span></div>
        <div className="kvrow"><span>Reports to</span><span>{me.manager ?? '—'}</span></div>
        <div className="kvrow"><span>Group</span><span>{me.grp ?? '—'}</span></div>
        <div className="kvrow"><span>Joined</span><span>{fmtDateTime(me.joined_at)}</span></div>
      </Card>
      <Card title={`Signed-in devices (${sessions.length})`} note="Sign out any you do not recognise.">
        <DataTable rows={sessions} getKey={(s) => s.id} empty="None." columns={[
          { header: 'Device', cell: (s) => `${s.device_class ?? 'unknown'} — ${String(s.user_agent ?? '').slice(0, 60)}` },
          { header: 'From', cell: (s) => s.ip ?? '—' }, { header: 'Since', cell: (s) => fmtDateTime(s.created_at) }, { header: 'Until', cell: (s) => fmtDateTime(s.expires_at) },
          { header: '', cell: (s) => <form action={signOutDevice}><input type="hidden" name="id" value={s.id} /><button className="btn sm" type="submit">Sign out</button></form> },
        ]} />
        <form action={signOutOthers} style={{ marginTop: 8 }}><button className="btn" type="submit">Sign out everywhere else</button></form>
      </Card>
      <Card title="Recent sign-in attempts">
        <DataTable rows={recent.map((r, i) => ({ ...r, id: String(i) }))} getKey={(r) => r.id} empty="None." columns={[
          { header: 'When', cell: (r) => fmtDateTime(r.at) }, { header: 'From', cell: (r) => r.ip ?? '—' }, { header: 'Result', cell: (r) => (r.success ? 'signed in' : 'failed') },
        ]} />
      </Card>
    </Shell>
  );
}
