/**
 * Communications setup.
 *
 * Three subjects the original spread across five screens: the template approval
 * lifecycle, India's DLT registry, and which template the system sends for each
 * event it triggers itself.
 *
 * The addition the teardown asked for is on the first tab: send volume per
 * template. Twenty email templates and no visibility into which ones work is
 * twenty templates nobody can prune, and this tenant was at 98% of its email
 * quota with no idea what was filling it.
 */
import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Stats, Empty, Flash, fmtDateTime, relative } from '@/components/ui';
import { pool } from '@/db/client';
import { SYSTEM_EVENTS } from '@/lib/messaging/events';
import {
  submitTemplate, syncTemplates, archiveTemplate,
  saveDlt, deleteDlt, saveBinding,
} from './actions';

export const dynamic = 'force-dynamic';

const BASE = '/admin/communications';
const TABS = ['templates', 'events', 'dlt'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  templates: 'Template lifecycle', events: 'System messages', dlt: 'DLT registry',
};

const STATE_PILL: Record<string, { cls: string; label: string }> = {
  approved: { cls: 'pill ok', label: 'approved' },
  pending: { cls: 'pill warn', label: 'awaiting Meta' },
  rejected: { cls: 'pill danger', label: 'rejected' },
  local: { cls: 'pill', label: 'not submitted' },
};

export default async function CommunicationsPage({ searchParams }: {
  searchParams: Promise<{ tab?: string; ok?: string; error?: string; ch?: string }>;
}) {
  const p = await requirePermission('config.manage');
  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(sp.tab ?? '') ? sp.tab as Tab : 'templates';
  const href = (t: Tab) => `${BASE}?tab=${t}`;

  /* Send volume per template, from the activity log rather than a counter — a
     counter drifts the moment a send fails halfway. */
  const templates = (await pool.query(
    `SELECT t.*,
            coalesce((SELECT count(*) FROM lead_activities a
                       WHERE a.organization_id = t.organization_id
                         AND a.type::text = t.channel
                         AND a.body ILIKE '%' || t.name || '%'),0)::int AS sent
       FROM templates t
      WHERE t.organization_id=$1
      ORDER BY t.archived_at NULLS FIRST, t.channel, t.name`, [p.organizationId])).rows;

  const channel = ['email', 'sms', 'whatsapp'].includes(sp.ch ?? '') ? sp.ch : null;
  const shown = channel ? templates.filter((t) => t.channel === channel) : templates;

  const bindings = (await pool.query(
    `SELECT b.event_key, b.channel, b.template_id, t.name AS template_name,
            t.archived_at, t.approval_status
       FROM template_bindings b
       LEFT JOIN templates t ON t.id = b.template_id
      WHERE b.organization_id=$1`, [p.organizationId])).rows;
  const boundTo = new Map(bindings.map((b) => [`${b.event_key}|${b.channel}`, b]));

  const dlt = (await pool.query(
    `SELECT d.*, t.name AS template_name FROM dlt_registrations d
       LEFT JOIN templates t ON t.id = d.template_id
      WHERE d.organization_id=$1 ORDER BY d.kind, d.value`, [p.organizationId])).rows;

  const smsTemplates = templates.filter((t) => t.channel === 'sms' && !t.archived_at);
  const waTemplates = templates.filter((t) => t.channel === 'whatsapp');
  const pending = waTemplates.filter((t) => t.approval_status === 'pending').length;
  const rejected = waTemplates.filter((t) => t.approval_status === 'rejected').length;
  const unused = templates.filter((t) => !t.archived_at && Number(t.sent ?? 0) === 0).length;
  const unregistered = smsTemplates.filter((t) => !t.dlt_template_id).length;
  const lastSync = templates
    .map((t) => (t.last_synced_at ? new Date(t.last_synced_at as string) : null))
    .filter(Boolean)
    .sort((a, b) => (b as Date).getTime() - (a as Date).getTime())[0] as Date | undefined;

  return (
    <Shell active={BASE} principal={p} title="Communications"
      subtitle={`${templates.filter((t) => !t.archived_at).length} live templates`}>

      <Flash ok={sp.ok} error={sp.error} back={href(tab)} />

      <Stats items={[
        { label: 'Live templates', value: templates.filter((t) => !t.archived_at).length },
        { label: 'Awaiting Meta', value: pending, tone: pending ? 'warn' : undefined },
        { label: 'Rejected by Meta', value: rejected, tone: rejected ? 'danger' : undefined },
        { label: 'Never used', value: unused, tone: unused ? 'warn' : undefined },
      ]} />

      {rejected ? (
        <Note tone="danger">
          <strong>{rejected} WhatsApp templates were rejected by Meta.</strong> Every send through
          one of these fails at the provider, and a counsellor sees only that the message did not
          go. The reason Meta gave is on each row.
        </Note>
      ) : null}
      {unregistered ? (
        <Note tone="warn">
          <strong>{unregistered} SMS templates have no DLT registration.</strong> In India the
          operator rejects an unregistered template outright — the send appears to leave and
          never arrives. <Link href={href('dlt')}>Register them</Link>.
        </Note>
      ) : null}

      <div className="views">
        {TABS.map((t) => (
          <a key={t} href={href(t)} className={t === tab ? 'on' : ''}>{TAB_LABEL[t]}</a>
        ))}
      </div>

      {/* ── TEMPLATES ─────────────────────────────────────────────────── */}
      {tab === 'templates' ? (
        <Card title="Templates and their approval state"
          note={lastSync ? `Last reconciled with Meta ${relative(lastSync)}.` : 'Never reconciled with Meta.'}
          actions={
            <>
              <form action={syncTemplates} style={{ display: 'inline' }}>
                <button className="btn" type="submit">Sync with Meta</button>
              </form>{' '}
              <Link className="btn" href="/admin/templates">Edit content</Link>
            </>
          }>
          <Note>
            WhatsApp approval happens at Meta, not here: a template is submitted, and Meta
            answers hours or days later. Until it is approved a send through it fails at the
            provider, so the state on this screen is worth keeping current.
          </Note>

          <div className="views">
            <a href={href('templates')} className={!channel ? 'on' : ''}>All ({templates.length})</a>
            {['email', 'sms', 'whatsapp'].map((c) => (
              <a key={c} href={`${href('templates')}&ch=${c}`} className={channel === c ? 'on' : ''}>
                {c} ({templates.filter((t) => t.channel === c).length})
              </a>
            ))}
          </div>

          {shown.length === 0 ? (
            <Empty title="No templates"
              action={<Link className="btn primary" href="/admin/templates">Write one</Link>}>
              A template is what a bulk send and an automation both merge against.
            </Empty>
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>Template</th><th>Channel</th><th>State</th><th>DLT</th>
                    <th>Sent</th><th>Synced</th><th />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((t) => {
                    const state = STATE_PILL[t.approval_status as string] ?? STATE_PILL.local;
                    return (
                      <tr key={t.id} style={{ opacity: t.archived_at ? 0.5 : 1 }}>
                        <td>
                          <strong>{t.name}</strong>
                          {t.archived_at ? <span className="pill" style={{ marginLeft: 6 }}>archived</span> : null}
                          {t.description ? <div className="muted" style={{ fontSize: 12 }}>{t.description}</div> : null}
                          {t.rejection_reason ? (
                            <div className="danger" style={{ fontSize: 12 }}>Meta said: {t.rejection_reason}</div>
                          ) : null}
                        </td>
                        <td className="muted">{t.channel}</td>
                        <td>
                          {t.channel === 'whatsapp'
                            ? <span className={state.cls}>{state.label}</span>
                            : <span className="muted">—</span>}
                        </td>
                        <td className="muted">
                          {t.channel === 'sms'
                            ? (t.dlt_template_id
                                ? <code>{t.dlt_template_id}</code>
                                : <span className="warn">not registered</span>)
                            : '—'}
                        </td>
                        <td className="right">
                          {Number(t.sent ?? 0) === 0 && !t.archived_at
                            ? <span className="warn">0</span>
                            : Number(t.sent ?? 0)}
                        </td>
                        <td className="muted">
                          {t.last_synced_at ? relative(t.last_synced_at) : '—'}
                        </td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {t.channel === 'whatsapp' && t.approval_status !== 'approved' && !t.archived_at ? (
                            <form action={submitTemplate} style={{ display: 'inline' }}>
                              <input type="hidden" name="id" value={t.id} />
                              <button className="btn" type="submit">Submit to Meta</button>
                            </form>
                          ) : null}{' '}
                          <form action={archiveTemplate} style={{ display: 'inline' }}>
                            <input type="hidden" name="id" value={t.id} />
                            <input type="hidden" name="restore" value={t.archived_at ? '1' : '0'} />
                            <button className="btn" type="submit">{t.archived_at ? 'Restore' : 'Archive'}</button>
                          </form>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {unused ? (
            <Note tone="warn">
              {unused} live templates have never been used. That is not automatically wrong — a
              seasonal one waits all year — but it is the list worth reading before anybody writes
              a twenty-first.
            </Note>
          ) : null}
        </Card>
      ) : null}

      {/* ── SYSTEM EVENTS ─────────────────────────────────────────────── */}
      {tab === 'events' ? (
        <Card title="What the system sends on its own"
          note="Each of these has a built-in message, so nothing is ever unsent. Binding a template replaces the built-in.">
          <Note tone="ok">
            Unset is a working state, not a gap. The product always has something to send; a
            binding is an improvement. A system that cannot issue a receipt until somebody
            configures a receipt template is a system that silently sends nothing.
          </Note>
          {SYSTEM_EVENTS.map((e) => (
            <div key={e.key} style={{ borderTop: '1px solid var(--line)', paddingTop: 12, marginTop: 12 }}>
              <div className="bar" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <span>
                  <strong>{e.label}</strong>
                  <div className="muted" style={{ fontSize: 12 }}>{e.when}</div>
                </span>
              </div>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                {e.channels.map((ch) => {
                  const b = boundTo.get(`${e.key}|${ch}`);
                  const options = templates.filter((t) => t.channel === ch && !t.archived_at && t.active
                    && (ch !== 'whatsapp' || t.approval_status === 'approved'));
                  return (
                    <form action={saveBinding} className="bar" key={ch}
                      style={{ flex: '1 1 260px', gap: 6, alignItems: 'end' }}>
                      <input type="hidden" name="eventKey" value={e.key} />
                      <input type="hidden" name="channel" value={ch} />
                      <label style={{ flex: 1 }}>{ch}
                        <select name="templateId" defaultValue={b?.template_id ?? ''}>
                          <option value="">built-in message</option>
                          {options.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                        </select>
                      </label>
                      <button className="btn sm" type="submit">Set</button>
                    </form>
                  );
                })}
              </div>
              <details style={{ marginTop: 6 }}>
                <summary className="muted" style={{ fontSize: 12, cursor: 'pointer' }}>
                  What the built-in says
                </summary>
                <pre className="muted" style={{ fontSize: 12, whiteSpace: 'pre-wrap', margin: '6px 0 0' }}>
                  {e.fallback.subject ? `Subject: ${e.fallback.subject}\n\n` : ''}{e.fallback.body}
                </pre>
              </details>
            </div>
          ))}
        </Card>
      ) : null}

      {/* ── DLT ───────────────────────────────────────────────────────── */}
      {tab === 'dlt' ? (
        <Card title="DLT registry"
          note="India's TRAI requires every commercial SMS sender ID and template to be pre-registered against a principal entity.">
          <Note>
            This is not optional paperwork. An unregistered sender ID or template is rejected by
            the operator, not by us — the message appears to leave and never arrives, and nothing
            in a normal send log explains why.
          </Note>

          <form action={saveDlt} className="form">
            <div className="row">
              <label style={{ flex: 1 }}>What is registered
                <select name="kind" defaultValue="template">
                  <option value="entity">Principal entity ID</option>
                  <option value="sender">Sender ID (six letters)</option>
                  <option value="template">Template ID</option>
                </select>
              </label>
              <label style={{ flex: 1 }}>The registered value
                <input type="text" name="value" required placeholder="1107xxxxxxxxxxxxxxx" />
              </label>
              <label style={{ flex: 1 }}>Route
                <select name="route" defaultValue="">
                  <option value="">—</option>
                  <option value="transactional">transactional</option>
                  <option value="promotional">promotional</option>
                  <option value="service">service</option>
                </select>
              </label>
              <label style={{ flex: 1 }}>For which template
                <select name="templateId" defaultValue="">
                  <option value="">— not a template —</option>
                  {smsTemplates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
              <label style={{ flex: 1 }}>Note
                <input type="text" name="label" placeholder="Registered 12 Aug" />
              </label>
            </div>
            <div><button className="btn p" type="submit">Save registration</button></div>
          </form>

          {dlt.length === 0 ? (
            <Empty title="Nothing registered yet">
              Start with the principal entity ID, then the sender ID, then one row per SMS
              template.
            </Empty>
          ) : (
            <div className="tablewrap" style={{ marginTop: 12 }}>
              <table>
                <thead>
                  <tr><th>Type</th><th>Value</th><th>Template</th><th>Route</th><th>Registered</th><th /></tr>
                </thead>
                <tbody>
                  {dlt.map((d) => (
                    <tr key={d.id}>
                      <td>{d.kind}</td>
                      <td><code>{d.value}</code>{d.label ? <div className="muted" style={{ fontSize: 12 }}>{d.label}</div> : null}</td>
                      <td className="muted">{d.template_name ?? '—'}</td>
                      <td className="muted">{d.route ?? '—'}</td>
                      <td className="muted">{d.registered_at ? fmtDateTime(d.registered_at) : '—'}</td>
                      <td style={{ textAlign: 'right' }}>
                        <form action={deleteDlt} style={{ display: 'inline' }}>
                          <input type="hidden" name="id" value={d.id} />
                          <button className="btn danger" type="submit">Remove</button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {unregistered ? (
            <Note tone="warn">
              Still unregistered:{' '}
              {smsTemplates.filter((t) => !t.dlt_template_id).map((t) => t.name).join(', ')}.
            </Note>
          ) : null}
        </Card>
      ) : null}
    </Shell>
  );
}
