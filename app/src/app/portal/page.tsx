/**
 * The student portal.
 *
 * What an applicant can see about their own application, and nothing else. Every
 * query on this page is bound to the signed-in lead, not filtered down to it —
 * the difference matters, because a filter is one forgotten clause away from
 * showing somebody else's offer letter.
 *
 * Deliberately one page. An applicant opens this perhaps four times: to check
 * their status, to pay, to fix a field somebody asked them to fix, and to find
 * the phone number. Making those four things four routes serves the builder, not
 * the applicant.
 */
import Link from 'next/link';
import { pool } from '@/db/client';
import { portalPrincipal, portalSettings } from '@/lib/portal/session';
import { requestCode, signIn, signOut, updateUnlockedField } from './actions';

export const dynamic = 'force-dynamic';

type SP = Record<string, string | string[] | undefined>;

const money = (a: unknown, c: unknown) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: String(c ?? 'INR'), maximumFractionDigits: 0 })
    .format(Number(a ?? 0));
const day = (d: unknown) =>
  d ? new Date(d as string).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '—';

const STATUS_WORDS: Record<string, string> = {
  started: 'Started, not yet submitted',
  submitted: 'Submitted — with us now',
  under_review: 'Being reviewed',
  offered: 'You have an offer',
  accepted: 'Offer accepted',
  rejected: 'Not successful this time',
  withdrawn: 'Withdrawn',
};

export default async function PortalPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const one = (k: string) => {
    const v = sp[k];
    return Array.isArray(v) ? v[0] ?? '' : v ?? '';
  };

  const me = await portalPrincipal();

  /* ── signed out ─────────────────────────────────────────────────── */
  if (!me) {
    // The organisation is unknown before sign-in, so the sign-in page uses the
    // only organisation this deployment serves. A multi-tenant deployment would
    // reach it by domain; single-tenant is the honest default here.
    const org = (await pool.query(
      `SELECT id FROM organizations ORDER BY created_at LIMIT 1`)).rows[0];
    const settings = org ? await portalSettings(org.id as string) : { enabled: false, displayName: 'Admissions' };

    if (!settings.enabled) {
      return (
        <main className="pf">
          <div className="pf-card pf-done">
            <h1>Not open</h1>
            <p>The applicant portal is not available at the moment.</p>
          </div>
        </main>
      );
    }

    const sent = one('sent') === '1';
    return (
      <main className="pf">
        <div className="pf-card">
          <header className="pf-head">
            {settings.showLogo !== false ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src="/logo-128.png" alt="" width={34} height={34} />
            ) : null}
            <span>{String(settings.displayName)}</span>
          </header>

          <h1>{String(settings.heading || 'Your application')}</h1>
          {settings.intro ? <p className="pf-intro">{String(settings.intro)}</p> : (
            <p className="pf-intro">
              Sign in with the email address or phone number you applied with. We will send you a
              code — there is no password to remember.
            </p>
          )}

          {one('err') ? (
            <div className="pf-errors" role="alert"><ul><li>{one('err')}</li></ul></div>
          ) : null}

          {sent ? (
            <>
              <p className="pf-intro">
                If <strong>{one('c')}</strong> matches an application, a six-digit code is on its
                way. It expires in ten minutes.
              </p>
              <form action={signIn} className="pf-form">
                <input type="hidden" name="contact" value={one('c')} />
                <label className="pf-label" htmlFor="code">
                  <span className="pf-labeltext">Your code</span>
                  <input id="code" name="code" inputMode="numeric" autoComplete="one-time-code"
                    pattern="[0-9]{6}" maxLength={6} required autoFocus />
                </label>
                <button className="pf-submit" type="submit">Sign in</button>
              </form>
              <form action={requestCode} className="pf-form" style={{ marginTop: 8 }}>
                <input type="hidden" name="contact" value={one('c')} />
                <button className="pf-submit" type="submit" style={{ background: 'transparent', color: 'inherit' }}>
                  Send another code
                </button>
              </form>
            </>
          ) : (
            <form action={requestCode} className="pf-form">
              <label className="pf-label" htmlFor="contact">
                <span className="pf-labeltext">Email or phone</span>
                <input id="contact" name="contact" required autoFocus
                  autoComplete="email" placeholder="you@example.com" />
              </label>
              <button className="pf-submit" type="submit">Send me a code</button>
            </form>
          )}

          {settings.registerFormSlug ? (
            <p className="pf-intro" style={{ marginTop: 14 }}>
              Not applied yet? <Link href={`/f/${String(settings.registerFormSlug)}`}>Start here</Link>.
            </p>
          ) : null}
        </div>
        <p className="pf-foot">{String(settings.displayName)}</p>
      </main>
    );
  }

  /* ── signed in ──────────────────────────────────────────────────── */
  const settings = await portalSettings(me.organizationId);

  const apps = (await pool.query(
    `SELECT a.id, a.reference, a.status, a.current_step_title, a.submitted_at, a.created_at,
            a.offer_letter_at, a.offer_expires_at, a.unlocked_fields, a.data,
            tn.name AS course
       FROM applications a
       LEFT JOIN taxonomy_nodes tn ON tn.id = a.taxonomy_node_id
      WHERE a.lead_id=$1 AND a.organization_id=$2
      ORDER BY a.created_at DESC`, [me.leadId, me.organizationId])).rows;

  const payments = settings.showPayments !== false ? (await pool.query(
    `SELECT pm.id, pm.component::text AS component, pm.amount, pm.currency,
            pm.status::text AS status, pm.due_at, pm.paid_at, pm.link_url, pm.link_expires_at,
            coalesce((SELECT sum(r.discount) FROM fee_adjustment_redemptions r
                       WHERE r.payment_id = pm.id AND r.action='applied'), 0) AS discount
       FROM payments pm
      WHERE pm.lead_id=$1 AND pm.organization_id=$2
      ORDER BY pm.status, pm.due_at NULLS LAST`, [me.leadId, me.organizationId])).rows : [];

  const docs = settings.showDocuments !== false ? (await pool.query(
    `SELECT i.id, i.created_at, t.name, t.kind
       FROM printable_issues i JOIN printable_templates t ON t.id = i.template_id
      WHERE i.lead_id=$1 AND i.organization_id=$2
      ORDER BY i.created_at DESC LIMIT 20`, [me.leadId, me.organizationId])).rows : [];

  const unlockedIds = apps.flatMap((a) => (a.unlocked_fields ?? []) as string[]);
  const unlockedFields = unlockedIds.length ? (await pool.query(
    `SELECT id, label, type::text AS type, validation FROM fields
      WHERE organization_id=$1 AND id = ANY($2::uuid[]) AND active`,
    [me.organizationId, unlockedIds])).rows : [];

  const owing = payments.filter((p) => p.status === 'pending' || p.status === 'failed');

  return (
    <main className="pf">
      <div className="pf-card">
        <header className="pf-head">
          {settings.showLogo !== false ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src="/logo-128.png" alt="" width={34} height={34} />
          ) : null}
          <span>{String(settings.displayName)}</span>
          <form action={signOut} style={{ marginLeft: 'auto' }}>
            <button type="submit" className="pf-link">Sign out</button>
          </form>
        </header>

        <h1>
          {me.firstName ? `Hello, ${me.firstName}` : 'Your application'}
        </h1>
        <p className="pf-intro">Your reference is <strong>{me.reference}</strong>.</p>

        {one('ok') ? <div className="pf-note" role="status">{one('ok')}</div> : null}
        {one('err') ? <div className="pf-errors" role="alert"><ul><li>{one('err')}</li></ul></div> : null}

        {/* Anything the office has asked them to fix comes first: it is the only
            thing on this page that is waiting on them rather than on us. */}
        {unlockedFields.length ? (
          <section className="pf-sec">
            <h2 className="pf-step">We need one thing from you</h2>
            <p className="pf-intro">
              These fields have been opened for you to correct. Each one locks again once you
              save it.
            </p>
            {apps.map((a) => ((a.unlocked_fields ?? []) as string[]).map((fid) => {
              const f = unlockedFields.find((x) => x.id === fid);
              if (!f) return null;
              const options = (f.validation as { options?: { value: string; label: string }[] })?.options ?? [];
              const current = ((a.data ?? {}) as Record<string, string>)[fid] ?? '';
              return (
                <form action={updateUnlockedField} className="pf-form" key={`${a.id}-${fid}`}>
                  <input type="hidden" name="applicationId" value={a.id as string} />
                  <input type="hidden" name="fieldId" value={fid} />
                  <label className="pf-label" htmlFor={`u-${fid}`}>
                    <span className="pf-labeltext">{f.label as string}</span>
                    {options.length ? (
                      <select id={`u-${fid}`} name="value" defaultValue={current} required>
                        <option value="">Please choose…</option>
                        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                    ) : (
                      <input id={`u-${fid}`} name="value" defaultValue={current} required />
                    )}
                  </label>
                  <button className="pf-submit" type="submit">Save</button>
                </form>
              );
            }))}
          </section>
        ) : null}

        <section className="pf-sec">
          <h2 className="pf-step">Your applications</h2>
          {apps.length === 0 ? (
            <p className="pf-intro">
              Nothing has been submitted under this record yet.
              {settings.registerFormSlug ? (
                <> <Link href={`/f/${String(settings.registerFormSlug)}`}>Start an enquiry</Link>.</>
              ) : null}
            </p>
          ) : apps.map((a) => (
            <div className="pf-row" key={a.id as string}>
              <div>
                <strong>{(a.course as string) ?? 'Application'}</strong>
                <div className="pf-dim">{a.reference as string}</div>
              </div>
              <div>
                <strong>{STATUS_WORDS[a.status as string] ?? (a.status as string)}</strong>
                <div className="pf-dim">
                  {a.submitted_at ? `Submitted ${day(a.submitted_at)}` : `Started ${day(a.created_at)}`}
                  {a.offer_expires_at ? ` · offer valid to ${day(a.offer_expires_at)}` : ''}
                </div>
              </div>
            </div>
          ))}
        </section>

        {settings.showPayments !== false ? (
          <section className="pf-sec">
            <h2 className="pf-step">Fees</h2>
            {payments.length === 0 ? (
              <p className="pf-intro">Nothing to pay at the moment.</p>
            ) : (
              <>
                {owing.length ? (
                  <p className="pf-intro">
                    <strong>
                      {money(owing.reduce((n, x) => n + Number(x.amount) - Number(x.discount ?? 0), 0),
                        owing[0].currency)} outstanding.
                    </strong>
                  </p>
                ) : null}
                {payments.map((x) => {
                  const net = Number(x.amount) - Number(x.discount ?? 0);
                  const expired = x.link_expires_at && new Date(x.link_expires_at as string) < new Date();
                  return (
                    <div className="pf-row" key={x.id as string}>
                      <div>
                        <strong>{String(x.component).replace(/_/g, ' ')} fee</strong>
                        <div className="pf-dim">
                          {Number(x.discount) > 0
                            ? <>{money(x.amount, x.currency)} less {money(x.discount, x.currency)} discount</>
                            : null}
                          {x.due_at ? ` due ${day(x.due_at)}` : ''}
                        </div>
                      </div>
                      <div>
                        <strong>{money(net, x.currency)}</strong>
                        <div className="pf-dim">
                          {x.status === 'paid' ? `Paid ${day(x.paid_at)}` : String(x.status)}
                        </div>
                        {x.status !== 'paid' && x.link_url && !expired ? (
                          <a className="pf-pay" href={String(x.link_url)}>Pay now</a>
                        ) : null}
                        {x.status !== 'paid' && (!x.link_url || expired) ? (
                          <div className="pf-dim">
                            {expired ? 'The payment link has expired — ask us for a new one.' : 'A payment link will follow.'}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </>
            )}
          </section>
        ) : null}

        {settings.showDocuments !== false && docs.length ? (
          <section className="pf-sec">
            <h2 className="pf-step">Your documents</h2>
            {docs.map((d) => (
              <div className="pf-row" key={d.id as string}>
                <div><strong>{d.name as string}</strong></div>
                <div className="pf-dim">Issued {day(d.created_at)}</div>
              </div>
            ))}
            <p className="pf-dim" style={{ marginTop: 6 }}>
              Ask us if you need another copy — we keep the exact version you were sent.
            </p>
          </section>
        ) : null}

        <section className="pf-sec">
          <h2 className="pf-step">{String(settings.helpTitle || 'Need a hand?')}</h2>
          {settings.helpBody ? <p className="pf-intro">{String(settings.helpBody)}</p> : null}
          <p className="pf-intro">
            {settings.supportEmail ? <>Email <a href={`mailto:${String(settings.supportEmail)}`}>{String(settings.supportEmail)}</a>. </> : null}
            {settings.supportPhone ? <>Call {String(settings.supportPhone)}. </> : null}
            Quote <strong>{me.reference}</strong> and we will find you straight away.
          </p>
        </section>
      </div>
      <p className="pf-foot">{String(settings.displayName)}</p>
    </main>
  );
}
