import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Stats, fmtDateTime } from '@/components/ui';
import { IconCheck, IconAlert, IconPlug, IconX } from '@/components/icons';
import { PROVIDERS, GROUPS, PROVIDER_BY_KEY } from '@/lib/integrations/catalogue';
import { loadForAdmin, missingFields } from '@/lib/integrations/store';
import { saveIntegration, testIntegration, toggleIntegration, disconnectIntegration, generateSecret } from './actions';

export const dynamic = 'force-dynamic';

export default async function IntegrationsPage({ searchParams }: {
  searchParams: Promise<{ open?: string; error?: string; ok?: string; view?: string; filter?: string }>;
}) {
  // Credentials. Even the redacted view names which providers are connected and who
  // last touched them, so it is gated on the permission that can change them.
  const p = await requirePermission('config.manage');
  const sp = await searchParams;
  const editable = p.permissions.has('config.manage');
  const saved = await loadForAdmin(p.organizationId);
  const open = sp.open && PROVIDER_BY_KEY.has(sp.open) ? sp.open : null;

  const connected = PROVIDERS.filter((pr) => saved.get(pr.key)?.status === 'ok' && saved.get(pr.key)?.enabled).length;
  const failing = PROVIDERS.filter((pr) => saved.get(pr.key)?.status === 'failed').length;
  const started = PROVIDERS.filter((pr) => saved.has(pr.key)).length;

  // Outbound work waiting on a provider that is not connected yet.
  const { rows: queued } = await (await import('@/db/client')).pool.query(
    `SELECT kind, count(*)::int AS n FROM jobs
      WHERE organization_id=$1 AND state IN ('queued','failed')
        AND kind IN ('send_email','send_sms','send_whatsapp','meta_capi','push_integration')
      GROUP BY kind ORDER BY kind`,
    [p.organizationId],
  );
  const waiting = queued.reduce((a, r) => a + Number(r.n), 0);

  const providerCard = (pr: (typeof PROVIDERS)[number]) => {
            const row = saved.get(pr.key);
            const isOpen = open === pr.key;
            const missing = row ? missingFields(pr, row.config, Object.keys(row.secretHints)) : pr.fields.filter((f) => f.required).map((f) => f.label);
            const state = !row ? 'none' : row.status === 'failed' ? 'failed' : missing.length ? 'incomplete' : row.enabled ? 'live' : 'off';

            return (
              <Card key={pr.key}
                title={pr.name}
                note={pr.unlocks}
                actions={
                  <>
                    {state === 'live' ? <span className="pill ok"><IconCheck size={12} /> live</span> : null}
                    {state === 'off' ? <span className="pill">configured, switched off</span> : null}
                    {state === 'incomplete' ? <span className="pill warn">incomplete</span> : null}
                    {state === 'failed' ? <span className="pill danger"><IconAlert size={12} /> failing</span> : null}
                    {state === 'none' ? <span className="pill">not connected</span> : null}
                    {editable ? (
                      <Link className="btn" href={isOpen ? base : `${base}${sep}open=${pr.key}`}>
                        {isOpen ? 'Close' : row ? 'Edit' : 'Connect'}
                      </Link>
                    ) : null}
                  </>
                }
              >
                <div className="kvrow">
                  <span>Status</span>
                  <span>
                    {row?.lastTestedAt
                      ? <>Last tested {fmtDateTime(row.lastTestedAt)}</>
                      : <span className="muted">Never tested</span>}
                  </span>
                </div>
                {row?.lastError ? (
                  <div className="kvrow"><span>Last error</span><span className="danger">{row.lastError}</span></div>
                ) : null}
                {missing.length && row ? (
                  <div className="kvrow"><span>Still needed</span><span className="warn">{missing.join(', ')}</span></div>
                ) : null}

                {editable && isOpen ? (
                  <div style={{ marginTop: 14, borderTop: '1px solid var(--line)', paddingTop: 14 }}>
                    <form action={saveIntegration} className="form">
                      <input type="hidden" name="provider" value={pr.key} />
                      <label>Label<span>Optional. Useful when you run more than one account.</span>
                        <input type="text" name="name" defaultValue={row?.name ?? ''} placeholder={pr.name} />
                      </label>

                      <div className="row">
                        {pr.fields.map((f) => {
                          const storedHint = row?.secretHints[f.key];
                          const wide = f.type === 'textarea' || f.key.includes('token') || f.key.includes('secret');
                          return (
                            <label key={f.key} style={{ flex: wide ? '1 1 320px' : '1 1 210px' }}>
                              {f.label}{f.required ? <span style={{ color: 'var(--danger)' }}> *</span> : null}
                              {f.help ? <span>{f.help}</span> : null}
                              {f.type === 'select' ? (
                                <select name={f.key} defaultValue={row?.config[f.key] ?? ''}>
                                  <option value="">— choose —</option>
                                  {f.options?.map((o) => <option key={o} value={o}>{o}</option>)}
                                </select>
                              ) : f.type === 'secret' ? (
                                <input type="password" name={f.key} autoComplete="new-password"
                                  placeholder={storedHint ? `${storedHint} — leave blank to keep` : f.placeholder ?? 'Paste the value'} />
                              ) : f.type === 'textarea' ? (
                                <textarea name={f.key} rows={3} defaultValue={row?.config[f.key] ?? ''} />
                              ) : (
                                <input type={f.type === 'number' ? 'number' : 'text'} name={f.key}
                                  defaultValue={row?.config[f.key] ?? ''} placeholder={f.placeholder} />
                              )}
                            </label>
                          );
                        })}
                      </div>

                      <div className="bar" style={{ marginBottom: 0 }}>
                        <button className="btn p" type="submit">Save and test</button>
                        {pr.docs ? (
                          <a className="btn ghost" href={pr.docs} target="_blank" rel="noreferrer noopener">
                            Provider documentation
                          </a>
                        ) : null}
                      </div>
                    </form>

                    <div className="bar" style={{ marginTop: 12, marginBottom: 0, paddingTop: 12, borderTop: '1px solid var(--line)' }}>
                      {row ? (
                        <>
                          <form action={testIntegration}>
                            <input type="hidden" name="provider" value={pr.key} />
                            <button className="btn" type="submit"><IconPlug size={14} /> Test connection</button>
                          </form>
                          <form action={toggleIntegration}>
                            <input type="hidden" name="provider" value={pr.key} />
                            <button className={`btn${row.enabled ? '' : ' navy'}`} type="submit">
                              {row.enabled ? 'Switch off' : 'Switch on'}
                            </button>
                          </form>
                        </>
                      ) : null}
                      {pr.fields.some((f) => f.key === 'signing_secret' || f.key === 'verify_token') ? (
                        <form action={generateSecret} className="inline">
                          <input type="hidden" name="provider" value={pr.key} />
                          <input type="hidden" name="field"
                            value={pr.fields.some((f) => f.key === 'signing_secret') ? 'signing_secret' : 'verify_token'} />
                          <button className="btn" type="submit">Generate a secret for me</button>
                        </form>
                      ) : null}
                      {row ? (
                        <form action={disconnectIntegration} className="inline" style={{ marginLeft: 'auto' }}>
                          <input type="hidden" name="provider" value={pr.key} />
                          <input type="text" name="confirm" placeholder="Type DISCONNECT" style={{ width: 150 }} />
                          <button className="btn destructive" type="submit"><IconX size={14} /> Disconnect</button>
                        </form>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </Card>
            );
  };

  const view = sp.view === 'ads' || sp.view === 'payments' ? sp.view : null;
  const base = view ? `/admin/integrations?view=${view}` : '/admin/integrations';
  const sep = view ? '&' : '?';
  if (view) {
    const group = view === 'ads' ? 'Advertising' : 'Payments';
    const list = PROVIDERS.filter((pr) => pr.group === group);
    const isLive = (key: string) => saved.get(key)?.status === 'ok' && saved.get(key)?.enabled === true;
    const filter = sp.filter === 'connected' || sp.filter === 'disconnected' ? sp.filter : 'all';
    const nConn = list.filter((pr) => isLive(pr.key)).length;
    const shown = list.filter((pr) => filter === 'all' || (filter === 'connected') === isLive(pr.key));
    return (
      <Shell active={`/admin/integrations?view=${view}`} principal={p}
        title={view === 'ads' ? 'Ads Integration' : 'Payment'}>
        {sp.ok ? <Note tone="ok">{sp.ok}</Note> : null}
        {sp.error ? <Note tone="danger">{sp.error}</Note> : null}
        <div className="panel">
          <h2 style={{ margin: '0 0 12px', fontSize: 14.5, fontWeight: 600 }}>
            {view === 'ads' ? 'Ads Integrations List' : 'Payment Integration List'}
          </h2>

          {open && PROVIDER_BY_KEY.get(open)?.group === group ? (
            <div style={{ marginBottom: 14 }}>
              {providerCard(PROVIDER_BY_KEY.get(open)!)}
            </div>
          ) : null}

          {view === 'ads' ? (
            <div className="link-list">
              {list.map((pr) => (
                <Link key={pr.key} href={`${base}&open=${pr.key}`} className={open === pr.key ? 'on' : ''}>
                  <span>{pr.name}</span>
                  <span className="hash">
                    {isLive(pr.key) ? <span className="tag green">Connected</span> : null} ›
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <>
              <div className="tabs-line" role="tablist">
                <Link role="tab" aria-selected={filter === 'all'} className={filter === 'all' ? 'on' : ''} href={base}>
                  All <span className="count-chip">{list.length}</span></Link>
                <Link role="tab" aria-selected={filter === 'connected'} className={filter === 'connected' ? 'on' : ''}
                  href={`${base}&filter=connected`}>Connected <span className="count-chip" style={{ color: 'var(--ok)' }}>{nConn}</span></Link>
                <Link role="tab" aria-selected={filter === 'disconnected'} className={filter === 'disconnected' ? 'on' : ''}
                  href={`${base}&filter=disconnected`}>Disconnected <span className="count-chip" style={{ color: 'var(--danger)' }}>{list.length - nConn}</span></Link>
              </div>
              <div className="prov-grid">
                {shown.map((pr) => {
                  const live = isLive(pr.key);
                  return (
                    <div className={`prov${live ? ' live' : ''}`} key={pr.key}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <h3>{pr.name}</h3>
                        {live ? <span className="tag green">✓ Connected</span> : null}
                      </div>
                      <p>{pr.unlocks}</p>
                      {editable ? (
                        <Link className="btn p" style={{ alignSelf: 'flex-start' }}
                          href={`${base}&open=${pr.key}`}>{live || saved.has(pr.key) ? 'Configure' : 'Connect'}</Link>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </Shell>
    );
  }

  return (
    <Shell active={view ? `/admin/integrations?view=${view}` : '/admin/integrations'} principal={p} title="Integrations"
      subtitle="Connect a provider here and it starts working immediately — no redeploy.">

      {sp.ok ? <Note tone="ok">{sp.ok}</Note> : null}
      {sp.error ? <Note tone="danger">{sp.error}</Note> : null}

      <Stats items={[
        { label: 'Connected and live', value: connected, tone: connected ? 'ok' : undefined },
        { label: 'Configured', value: started },
        { label: 'Failing', value: failing, tone: failing ? 'danger' : undefined },
        { label: 'Messages waiting to send', value: waiting, tone: waiting ? 'warn' : undefined },
      ]} />

      <Note>
        Credentials are encrypted before they are written to the database and never sent back to
        this page — a stored secret shows only its last four characters. Saving runs a real
        read-only call against the provider, so a green tick means it genuinely answered, not
        that a field was filled in.
      </Note>

      {waiting > 0 ? (
        <Note tone="warn">
          <strong>{waiting} outbound messages are queued</strong> and will send the moment the
          provider they need is switched on: {queued.map((r) => `${r.n} × ${r.kind.replace('send_', '')}`).join(', ')}.
          Nothing has been lost.
        </Note>
      ) : null}

      {GROUPS.map((group) => (
        <div key={group}>
          <h2 style={{ fontSize: 15, fontWeight: 640, margin: '26px 0 10px' }}>{group}</h2>

          {PROVIDERS.filter((pr) => pr.group === group).map((pr) => providerCard(pr))}
        </div>
      ))}
    </Shell>
  );
}
