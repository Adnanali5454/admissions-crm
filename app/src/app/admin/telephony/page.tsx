/**
 * Telephony and IVR.
 *
 * Six providers, the numbers they give us, who each number belongs to, and what a
 * call arriving on one should do. The last of those is the promise the original
 * screen made — "control how calls create leads" — and the first is the one it
 * quietly broke: its DID list was 52 days stale while call volume was the most
 * reported number in the entire product.
 *
 * So staleness is the first thing on this page, in days, per provider. A DID that
 * has been reassigned keeps attributing calls to whoever used to own it, and every
 * counsellor-performance figure drifts with it — silently, which is the whole
 * problem.
 */
import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Stats, Empty, Flash, fmtDateTime, relative } from '@/components/ui';
import { pool } from '@/db/client';
import { PROVIDERS } from '@/lib/integrations/catalogue';
import { loadForAdmin } from '@/lib/integrations/store';
import { syncStaleness, STALE_SYNC_DAYS } from '@/lib/telephony/inbound';
import { saveDid, deleteDid, syncDids } from './actions';

export const dynamic = 'force-dynamic';

const BASE = '/admin/telephony';
const TABS = ['providers', 'numbers', 'calls'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  providers: 'Providers', numbers: 'Numbers & agents', calls: 'Call log',
};

export default async function TelephonyPage({ searchParams }: {
  searchParams: Promise<{ tab?: string; edit?: string; ok?: string; error?: string }>;
}) {
  const p = await requirePermission('config.manage');
  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(sp.tab ?? '') ? sp.tab as Tab : 'providers';
  const href = (t: Tab) => `${BASE}?tab=${t}`;

  const telephony = PROVIDERS.filter((pr) => pr.group === 'Telephony');
  const saved = await loadForAdmin(p.organizationId);

  const dids = (await pool.query(
    `SELECT d.*, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS agent,
            st.name AS stage_name,
            concat(gch.name, ' · ', gsrc.name) AS group_name,
            (SELECT count(*)::int FROM call_events ce WHERE ce.did_id = d.id) AS calls
       FROM did_numbers d
       LEFT JOIN user_org_memberships m ON m.id = d.membership_id
       LEFT JOIN users u ON u.id = m.user_id
       LEFT JOIN stages st ON st.id = d.inbound_stage_id
       LEFT JOIN channel_groups cg ON cg.id = d.inbound_channel_group_id
       LEFT JOIN channels gch ON gch.id = cg.channel_id
       LEFT JOIN sources gsrc ON gsrc.id = cg.source_id
      WHERE d.organization_id=$1 ORDER BY d.active DESC, d.provider, d.number`,
    [p.organizationId])).rows;

  const members = (await pool.query(
    `SELECT m.id, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS name
       FROM user_org_memberships m JOIN users u ON u.id=m.user_id
      WHERE m.organization_id=$1 AND m.state='active' ORDER BY u.first_name`,
    [p.organizationId])).rows;
  const stages = (await pool.query(
    `SELECT id, name FROM stages WHERE organization_id=$1 ORDER BY sort_order, name`,
    [p.organizationId])).rows;
  const groups = (await pool.query(
    `SELECT g.id, concat(c.name, ' · ', src.name) AS name
       FROM channel_groups g
       JOIN channels c ON c.id = g.channel_id
       JOIN sources src ON src.id = g.source_id
      WHERE g.organization_id = $1 AND g.active = true
      ORDER BY c.name, src.name`, [p.organizationId])).rows;

  const calls = (await pool.query(
    `SELECT ce.*, d.number AS did_number, l.reference AS lead_reference,
            NULLIF(trim(concat(l.first_name,' ',coalesce(l.last_name,''))),'') AS lead_name
       FROM call_events ce
       LEFT JOIN did_numbers d ON d.id = ce.did_id
       LEFT JOIN leads l ON l.id = ce.lead_id
      WHERE ce.organization_id=$1 ORDER BY ce.occurred_at DESC LIMIT 100`,
    [p.organizationId])).rows;

  const editing = sp.edit === 'new' ? 'new' : dids.find((d) => d.id === sp.edit) ?? null;
  const did = typeof editing === 'object' ? editing : null;

  const connected = telephony.filter((pr) => saved.get(pr.key)?.enabled && saved.get(pr.key)?.status !== 'failed');
  const unmapped = dids.filter((d) => d.active && !d.membership_id).length;
  const staleDids = dids.filter((d) => d.active
    && syncStaleness(d.last_synced_at ? new Date(d.last_synced_at as string) : null).stale).length;
  const unattributed = calls.filter((c) => c.outcome === 'unattributed').length;

  return (
    <Shell active={BASE} principal={p} title="IVR & Calling"
      subtitle="Connect a telephony or AI calling provider, map agents, and control how calls create leads.">

      <Flash ok={sp.ok} error={sp.error} back={href(tab)} />

      <Stats items={[
        { label: 'Providers connected', value: connected.length },
        { label: 'Numbers', value: dids.filter((d) => d.active).length },
        { label: 'Not mapped to an agent', value: unmapped, tone: unmapped ? 'warn' : undefined },
        { label: 'Stale', value: staleDids, tone: staleDids ? 'warn' : undefined },
      ]} />

      {staleDids ? (
        <Note tone="warn">
          <strong>{staleDids} number{staleDids === 1 ? ' has' : 's have'} not been confirmed for{' '}
          {STALE_SYNC_DAYS} days or more.</strong>{' '}
          A DID that has been reassigned at the provider keeps attributing calls to whoever used
          to own it here, and nothing else in the product will say so — every counsellor call
          figure drifts with it. <Link href={href('numbers')}>Sync the list</Link>.
        </Note>
      ) : null}

      {unmapped ? (
        <Note tone="warn">
          <strong>{unmapped} active number{unmapped === 1 ? ' is' : 's are'} not mapped to anyone.</strong>{' '}
          Calls on an unmapped number are recorded but belong to no counsellor, so they are
          missing from every activity report that reads them.
        </Note>
      ) : null}

      <div className="views">
        {TABS.map((t) => (
          <a key={t} href={href(t)} className={t === tab ? 'on' : ''}>{TAB_LABEL[t]}</a>
        ))}
      </div>

      {/* ── PROVIDERS ─────────────────────────────────────────────────── */}
      {tab === 'providers' ? (
        <>
          <div className="prov-grid">
            {telephony.map((pr) => {
              const row = saved.get(pr.key);
              const mine = dids.filter((d) => d.provider === pr.key);
              const live = !!row && row.enabled && row.status !== 'failed';
              const newest = mine
                .map((d) => (d.last_synced_at ? new Date(d.last_synced_at as string) : null))
                .filter(Boolean)
                .sort((a, b) => (b as Date).getTime() - (a as Date).getTime())[0] ?? null;
              const st = syncStaleness(newest as Date | null);
              return (
                <div className={`prov${live ? ' live' : ''}`} key={pr.key}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <div>
                      <h3>{pr.name}</h3>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {!row ? 'Not configured' : row.status === 'failed' ? 'Failing' : row.enabled ? 'Connected' : 'Switched off'}
                      </div>
                    </div>
                    <Link className="icon-btn" href={`/admin/integrations?open=${pr.key}`}
                      aria-label={`Configure ${pr.name}`} title="Configure">›</Link>
                  </div>
                  <p>{pr.unlocks}</p>
                  <div className="foot">
                    {live
                      ? <span className="tag green">✓ Connected</span>
                      : row?.status === 'failed' ? <span className="tag red">Failing</span>
                      : <span className="tag">Setup required</span>}
                    <div>
                      {mine.length
                        ? <span className={st.stale ? 'warn' : ''}>{mine.length} DIDs{st.days === null ? ' · never synced' : ` · ${st.days}d ago`}</span>
                        : null}
                      {' '}
                      {live ? (
                        <form action={syncDids} style={{ display: 'inline' }}>
                          <input type="hidden" name="provider" value={pr.key} />
                          <button className="linkbtn" type="submit">Sync numbers</button>
                        </form>
                      ) : <Link href={`/admin/integrations?open=${pr.key}`}>Configure</Link>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <Note>
            <strong>Inbound webhook:</strong>{' '}
            <code>/api/telephony/&lt;provider&gt;</code> — point each provider&rsquo;s call-event
            webhook here. A call arriving on a number this screen does not know is recorded as
            unattributed with the number it was dialled on, rather than dropped.
          </Note>
        </>
      ) : null}

      {/* ── NUMBERS ───────────────────────────────────────────────────── */}
      {tab === 'numbers' ? (
        <Card title={editing ? (did ? `Edit ${did.number}` : 'Add a number') : 'Numbers and who they belong to'}
          note="A DID carries the counsellor, the stage and the attribution for every call that arrives on it."
          actions={editing
            ? <Link className="btn" href={href('numbers')}>Cancel</Link>
            : <Link className="btn primary" href={`${href('numbers')}&edit=new`}>Add a number</Link>}>

          {editing ? (
            <form action={saveDid} className="form">
              {did ? <input type="hidden" name="id" value={did.id} /> : null}
              <div className="row">
                <label style={{ flex: 1 }}>Provider
                  <select name="provider" defaultValue={did?.provider ?? telephony[0]?.key}>
                    {telephony.map((pr) => <option key={pr.key} value={pr.key}>{pr.name}</option>)}
                  </select>
                </label>
                <label style={{ flex: 1 }}>Number
                  <input type="text" name="number" defaultValue={did?.number ?? ''} required
                    placeholder="+91 80 0000 0100" />
                </label>
                <label style={{ flex: 1 }}>Label<span>What people call it.</span>
                  <input type="text" name="label" defaultValue={did?.label ?? ''} placeholder="Admissions line" />
                </label>
              </div>
              <div className="row">
                <label style={{ flex: 1 }}>Belongs to
                  <span>Calls on this number are that counsellor&rsquo;s activity.</span>
                  <select name="membershipId" defaultValue={did?.membership_id ?? ''}>
                    <option value="">— nobody —</option>
                    {members.map((m) => <option key={m.id} value={m.id}>{m.name ?? 'Unnamed'}</option>)}
                  </select>
                </label>
                <label style={{ flex: 1 }}>New callers land in
                  <select name="inboundStageId" defaultValue={did?.inbound_stage_id ?? ''}>
                    <option value="">— the default stage —</option>
                    {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </label>
                <label style={{ flex: 1 }}>Attributed to
                  <select name="inboundChannelGroupId" defaultValue={did?.inbound_channel_group_id ?? ''}>
                    <option value="">— unattributed —</option>
                    {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                </label>
                <label style={{ flex: 1 }}>Campaign
                  <input type="text" name="inboundCampaign" defaultValue={did?.inbound_campaign ?? ''} />
                </label>
              </div>
              <div className="row" style={{ gap: 16 }}>
                <label className="inline">
                  <input type="checkbox" name="createsLeads" defaultChecked={did ? did.creates_leads : true} />
                  <span>An unknown caller on this number becomes a lead</span>
                </label>
                <label className="inline">
                  <input type="checkbox" name="active" defaultChecked={did ? did.active : true} />
                  <span>Active</span>
                </label>
              </div>
              <p className="muted" style={{ fontSize: 12 }}>
                Leave lead creation off for a finance or support line. Somebody already in the
                pipeline calling it is still matched to their record — the rule only governs
                strangers.
              </p>
              <div className="formacts">
                <button className="btn primary" type="submit">Save number</button>
              </div>
            </form>
          ) : dids.length === 0 ? (
            <Empty title="No numbers yet"
              action={<Link className="btn primary" href={`${href('numbers')}&edit=new`}>Add the first</Link>}>
              A call cannot be attributed to a counsellor, a stage or a campaign until the number
              it arrived on is known.
            </Empty>
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>Number</th><th>Provider</th><th>Agent</th><th>Inbound</th>
                    <th>Calls</th><th>Confirmed</th><th />
                  </tr>
                </thead>
                <tbody>
                  {dids.map((d) => {
                    const st = syncStaleness(d.last_synced_at ? new Date(d.last_synced_at as string) : null);
                    return (
                      <tr key={d.id} style={{ opacity: d.active ? 1 : 0.55 }}>
                        <td>
                          <strong>{d.number}</strong>
                          {d.label ? <div className="muted" style={{ fontSize: 12 }}>{d.label}</div> : null}
                        </td>
                        <td className="muted">{String(d.provider).replace(/_/g, ' ')}</td>
                        <td>{d.agent ?? <span className="warn">not mapped</span>}</td>
                        <td className="muted">
                          {d.creates_leads
                            ? <>creates leads{d.stage_name ? ` in ${d.stage_name}` : ''}{d.group_name ? ` · ${d.group_name}` : ''}</>
                            : 'records only'}
                        </td>
                        <td className="right">{Number(d.calls ?? 0)}</td>
                        <td className={st.stale ? 'warn' : 'muted'}>
                          {st.days === null ? 'never' : `${st.days}d ago`}
                        </td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <Link className="btn" href={`${href('numbers')}&edit=${d.id}`}>Edit</Link>{' '}
                          <form action={deleteDid} style={{ display: 'inline' }}>
                            <input type="hidden" name="id" value={d.id} />
                            <button className="btn danger" type="submit" disabled={Number(d.calls ?? 0) > 0}
                              title={Number(d.calls ?? 0) > 0 ? 'Calls are recorded against this number' : 'Remove'}>
                              Remove
                            </button>
                          </form>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}

      {/* ── CALL LOG ──────────────────────────────────────────────────── */}
      {tab === 'calls' ? (
        <Card title="Call events"
          note="Everything the providers pushed, including the calls that could not be placed.">
          {unattributed ? (
            <Note tone="warn">
              <strong>{unattributed} of the last {calls.length} calls could not be attributed.</strong>{' '}
              Each one names why. A call to a number this screen does not know is the usual
              cause, and it is why a stale DID list matters.
            </Note>
          ) : null}
          {calls.length === 0 ? (
            <Empty title="No call events yet">
              Point a provider&rsquo;s webhook at <code>/api/telephony/&lt;provider&gt;</code> and
              every call it reports appears here, attributed or not.
            </Empty>
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>When</th><th>Direction</th><th>From</th><th>On</th>
                    <th>Lead</th><th>Result</th><th>Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {calls.map((c) => (
                    <tr key={c.id}>
                      <td className="muted" title={fmtDateTime(c.occurred_at)}>{relative(c.occurred_at)}</td>
                      <td>{c.direction}</td>
                      <td className="muted">{c.from_number ?? 'withheld'}</td>
                      <td className="muted">{c.did_number ?? c.to_number ?? '—'}</td>
                      <td>
                        {c.lead_id
                          ? <Link href={`/leads/${c.lead_id}`}>{c.lead_name || c.lead_reference}</Link>
                          : <span className="muted">—</span>}
                      </td>
                      <td>
                        {c.outcome === 'unattributed'
                          ? <span className="warn" title={c.reason ?? ''}>unattributed</span>
                          : <span className="muted">{String(c.outcome).replace(/_/g, ' ')}</span>}
                        {c.reason ? <div className="muted" style={{ fontSize: 11 }}>{c.reason}</div> : null}
                      </td>
                      <td className="right muted">
                        {c.duration_seconds ? `${c.duration_seconds}s` : (c.status ?? '—')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}
    </Shell>
  );
}
