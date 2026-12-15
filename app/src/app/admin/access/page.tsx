import { cookies } from 'next/headers';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, DataTable, Flash, fmtDateTime, relative } from '@/components/ui';
import { pool } from '@/db/client';
import {
  createApiKey, revokeApiKey, createIntakeSource, rotateIntakeKey, toggleIntakeSource, createWebhook,
  toggleWebhook, redeliver, grantAccess, revokeAccess, saveGroup, assignGroup,
} from './actions';

export const dynamic = 'force-dynamic';
const BASE = '/admin/access';

export default async function AccessPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const p = await requirePermission('config.manage');
  const sp = await searchParams;
  const org = p.organizationId;
  const once = (() => { try { const v = (cookies as unknown) && null; return v; } catch { return null; } })();
  void once;
  const jar = await cookies();
  let shown: { label: string; value: string } | null = null;
  try { const c = jar.get('show_once')?.value; if (c) shown = JSON.parse(c); } catch { /* ignore */ }

  const keys = (await pool.query(`SELECT id, name, prefix, scopes, last_used_at, expires_at, revoked_at, created_at FROM api_keys WHERE organization_id=$1 ORDER BY created_at DESC`, [org])).rows;
  const sources = (await pool.query(
    `SELECT s.*, (SELECT count(*)::int FROM intake_log l WHERE l.source_id=s.id AND l.at > now() - interval '24 hours' AND l.outcome IN ('created','reenquiry')) AS today
       FROM intake_sources s WHERE s.organization_id=$1 ORDER BY s.created_at DESC`, [org])).rows;
  const groups = (await pool.query(`SELECT g.id, g.name, g.parent_id, g.vertical, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS head,
        (SELECT count(*)::int FROM user_org_memberships m WHERE m.group_id=g.id) AS members
       FROM groups g LEFT JOIN user_org_memberships hm ON hm.id=g.head_id LEFT JOIN users u ON u.id=hm.user_id WHERE g.organization_id=$1 ORDER BY g.name`, [org])).rows;
  const channelGroups = (await pool.query(`SELECT g.id, concat(s.name,' / ',c.name) AS label FROM channel_groups g JOIN sources s ON s.id=g.source_id JOIN channels c ON c.id=g.channel_id WHERE g.organization_id=$1 AND g.active ORDER BY 2`, [org])).rows;
  const members = (await pool.query(`SELECT m.id, concat(u.first_name,' ',coalesce(u.last_name,''),' · ',r.name) AS label, m.group_id, m.expires_at, m.state FROM user_org_memberships m JOIN users u ON u.id=m.user_id JOIN roles r ON r.id=m.role_id WHERE m.organization_id=$1 ORDER BY u.first_name`, [org])).rows;
  const hooks = (await pool.query(`SELECT * FROM webhook_subscriptions WHERE organization_id=$1 ORDER BY created_at DESC`, [org])).rows;
  const deliveries = (await pool.query(
    `SELECT d.id, d.event, d.state, d.status, d.attempts, d.at, d.response, s.name FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id=d.subscription_id
      WHERE d.organization_id=$1 ORDER BY d.at DESC LIMIT 30`, [org])).rows;
  const intakeLog = (await pool.query(`SELECT l.at, l.outcome, l.kind, s.name, l.ip FROM intake_log l LEFT JOIN intake_sources s ON s.id=l.source_id WHERE l.organization_id=$1 ORDER BY l.at DESC LIMIT 25`, [org])).rows;
  const grants = (await pool.query(
    `SELECT g.id, g.kind, g.expires_at, g.revoked_at, g.starts_at, concat(u.first_name,' ',coalesce(u.last_name,'')) AS who FROM access_grants g
       JOIN user_org_memberships m ON m.id=g.membership_id JOIN users u ON u.id=m.user_id WHERE g.organization_id=$1 ORDER BY g.starts_at DESC LIMIT 20`, [org])).rows;

  return (
    <Shell active="/admin/access" title="Access, intake & webhooks" principal={p}
      subtitle="Keys, endpoints and who is let in, for how long">
      <Flash ok={sp.ok} error={sp.error} back={BASE} />
      {shown ? (
        <Note tone="warn">
          <b>{shown.label}</b> — copy it now, it is not shown again:<br />
          <code style={{ userSelect: 'all', wordBreak: 'break-all' }}>{shown.value}</code>
        </Note>
      ) : null}

      <Card title="API keys" note="For other systems reading or writing leads. Sent in the x-api-key header, never in a URL. Only a hash is stored.">
        <DataTable rows={keys} getKey={(k) => k.id} empty="No keys." columns={[
          { header: 'Name', cell: (k) => k.name }, { header: 'Starts', cell: (k) => <code>{k.prefix}…</code> },
          { header: 'Scopes', cell: (k) => (k.scopes as string[]).join(', ') },
          { header: 'Last used', cell: (k) => (k.last_used_at ? relative(k.last_used_at) : 'never') },
          { header: 'Expires', cell: (k) => (k.expires_at ? fmtDateTime(k.expires_at) : 'never') },
          { header: '', cell: (k) => k.revoked_at ? <span className="pill danger">revoked</span> : (
            <form action={revokeApiKey}><input type="hidden" name="id" value={k.id} /><button className="btn sm" type="submit">Revoke</button></form>) },
        ]} />
        <form action={createApiKey} className="form" style={{ marginTop: 10 }}>
          <div className="row">
            <label style={{ flex: 2 }}>Name<input name="name" placeholder="Command Center dashboard" required /></label>
            <label style={{ flex: 1 }}>Expires in (days, 0 = never)<input name="days" type="number" defaultValue={0} min={0} /></label>
          </div>
          <div className="inline">
            {['leads:read', 'leads:write', 'leads:pii'].map((s) => <label key={s} className="inline"><input type="checkbox" name="scopes" value={s} defaultChecked={s === 'leads:read'} /> {s}</label>)}
            <button className="btn p" type="submit">Create key</button>
          </div>
        </form>
        <p className="muted">Read endpoint: <code>GET /api/v1/leads</code> (page, limit ≤ 200, stage, subStage, source, counsellor, courseType, channel, event, created/updated/stageChanged From/To, search). Unknown parameters are refused with 400.</p>
      </Card>

      <Card title="Intake sources" note="One endpoint per source. Each has its own key, a default medium and campaign, and a daily cap. Every request is logged.">
        <DataTable rows={sources} getKey={(s) => s.id} empty="No sources." columns={[
          { header: 'Source', cell: (s) => s.name }, { header: 'Endpoint', cell: (s) => <code>POST /api/intake/{s.slug}</code> },
          { header: 'Key', cell: (s) => <code>{s.key_prefix}…</code> }, { header: 'Lands in', cell: (s) => s.journey },
          { header: 'Today / cap', cell: (s) => `${s.today} / ${s.daily_cap ?? '∞'}` },
          { header: '', cell: (s) => (
            <span className="inline">
              <form action={rotateIntakeKey}><input type="hidden" name="id" value={s.id} /><button className="btn sm" type="submit">New key</button></form>
              <form action={toggleIntakeSource}><input type="hidden" name="id" value={s.id} /><button className="btn sm" type="submit">{s.active ? 'Pause' : 'Resume'}</button></form>
            </span>) },
        ]} />
        <form action={createIntakeSource} className="form" style={{ marginTop: 10 }}>
          <div className="row">
            <label>Name<input name="name" required placeholder="Webinar registrations" /></label>
            <label>Slug<input name="slug" required placeholder="webinar" /></label>
            <label>Attribution<select name="channel_group_id" defaultValue=""><option value="">— none —</option>{channelGroups.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}</select></label>
          </div>
          <div className="row">
            <label>Default medium<input name="default_medium" /></label>
            <label>Default campaign<input name="default_campaign" /></label>
            <label>Daily cap<input name="daily_cap" type="number" min={0} /></label>
            <label>Land in<select name="journey"><option value="lead">Lead pipeline</option><option value="raw">Raw (triage first)</option></select></label>
          </div>
          <div><button className="btn p" type="submit">Create source</button></div>
        </form>
        <h4 style={{ marginTop: 14 }}>Sync log</h4>
        <DataTable rows={intakeLog.map((r, i) => ({ ...r, id: String(i) }))} getKey={(r) => r.id} empty="Nothing received yet." columns={[
          { header: 'When', cell: (r) => fmtDateTime(r.at) }, { header: 'Source', cell: (r) => r.name ?? r.kind },
          { header: 'Outcome', cell: (r) => r.outcome }, { header: 'From', cell: (r) => r.ip ?? '—' },
        ]} />
      </Card>

      <Card title="Outbound webhooks" note="Signed (HMAC-SHA256 over sent-at.key.body), idempotent, retried at 10 s, 60 s and 5 min, and logged. Private addresses are refused.">
        <DataTable rows={hooks} getKey={(h) => h.id} empty="None." columns={[
          { header: 'Name', cell: (h) => h.name }, { header: 'URL', cell: (h) => <code>{h.url}</code> },
          { header: 'Events', cell: (h) => (h.events as string[]).join(', ') }, { header: 'Active', cell: (h) => (h.active ? 'yes' : 'paused') },
          { header: '', cell: (h) => <form action={toggleWebhook}><input type="hidden" name="id" value={h.id} /><button className="btn sm" type="submit">{h.active ? 'Pause' : 'Resume'}</button></form> },
        ]} />
        <form action={createWebhook} className="form" style={{ marginTop: 10 }}>
          <div className="row"><label>Name<input name="name" required /></label><label style={{ flex: 2 }}>URL<input name="url" type="url" required placeholder="https://…" /></label><label>Per second<input name="rate" type="number" defaultValue={1} min={1} /></label></div>
          <div className="inline">{['lead_created', 'lead_updated'].map((e) => <label key={e} className="inline"><input type="checkbox" name="events" value={e} defaultChecked /> {e}</label>)}</div>
          <label>Field map (optional JSON, our field → their name)<input name="field_map" placeholder='{"first_name":"name","counsellor_name":"owner"}' /></label>
          <div><button className="btn p" type="submit">Create webhook</button></div>
        </form>
        <h4 style={{ marginTop: 14 }}>Delivery log</h4>
        <DataTable rows={deliveries} getKey={(d) => d.id} empty="No deliveries yet." columns={[
          { header: 'When', cell: (d) => fmtDateTime(d.at) }, { header: 'Webhook', cell: (d) => d.name }, { header: 'Event', cell: (d) => d.event },
          { header: 'State', cell: (d) => d.state }, { header: 'HTTP', cell: (d) => d.status ?? '—' }, { header: 'Tries', align: 'right', cell: (d) => d.attempts },
          { header: '', cell: (d) => d.state === 'failed' ? <form action={redeliver}><input type="hidden" name="id" value={d.id} /><button className="btn sm" type="submit">Retry</button></form> : null },
        ]} />
      </Card>

      <Card title="Time-boxed access" note="Vendor support (1–24 hours) and commission partners. The grant ends on its own; the account is suspended when it does.">
        <DataTable rows={grants} getKey={(g) => g.id} empty="None granted." columns={[
          { header: 'Who', cell: (g) => g.who }, { header: 'Kind', cell: (g) => String(g.kind).replace(/_/g, ' ') },
          { header: 'Until', cell: (g) => fmtDateTime(g.expires_at) },
          { header: '', cell: (g) => g.revoked_at ? <span className="pill">ended</span> : <form action={revokeAccess}><input type="hidden" name="id" value={g.id} /><button className="btn sm" type="submit">End now</button></form> },
        ]} />
        <form action={grantAccess} className="form inline" style={{ marginTop: 10 }}>
          <select name="membership_id" required defaultValue="">{<option value="" disabled>Member…</option>}{members.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select>
          <select name="kind"><option value="vendor_support">Vendor support (≤ 24 h)</option><option value="external_partner">External partner</option></select>
          <label className="inline">Hours <input name="hours" type="number" defaultValue={4} min={1} style={{ width: 70 }} /></label>
          <button className="btn p" type="submit">Grant</button>
        </form>
      </Card>

      <Card title="Groups" note="The reporting tree. A group has a head and members; team-scoped roles see their group.">
        <DataTable rows={groups} getKey={(g) => g.id} empty="No groups yet." columns={[
          { header: 'Group', cell: (g) => g.name }, { header: 'Head', cell: (g) => g.head ?? '—' }, { header: 'Vertical', cell: (g) => g.vertical ?? '—' },
          { header: 'Members', align: 'right', cell: (g) => g.members },
        ]} />
        <form action={saveGroup} className="form inline" style={{ marginTop: 10 }}>
          <input name="name" placeholder="Group name" required />
          <select name="parent_id" defaultValue=""><option value="">— top level —</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
          <select name="head_id" defaultValue=""><option value="">— head —</option>{members.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select>
          <input name="vertical" placeholder="Vertical (e.g. Online Programs)" />
          <button className="btn p" type="submit">Add group</button>
        </form>
        <form action={assignGroup} className="form inline" style={{ marginTop: 8 }}>
          <select name="membership_id" required defaultValue="">{<option value="" disabled>Move member…</option>}{members.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select>
          <select name="group_id" defaultValue=""><option value="">— no group —</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
          <button className="btn" type="submit">Move</button>
        </form>
      </Card>
    </Shell>
  );
}
