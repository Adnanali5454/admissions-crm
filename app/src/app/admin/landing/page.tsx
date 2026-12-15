/**
 * Landing pages.
 *
 * Three things from the original worth copying: a two-tier template model, custom
 * domains, and the distinction between published and published-but-edited-since.
 * One thing it had none of and the teardown asked for: per-page numbers. A capture
 * page with no funnel data is a black box, and that tenant was at 98% of its email
 * quota with no idea which page was filling it.
 *
 * The editor is rows of fields rather than a canvas. A landing page is edited a
 * handful of times and read by thousands of people — the editor being plain costs
 * far less than the page being fragile, and this one needs no client JavaScript.
 */
import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Stats, Empty, Flash, fmtDateTime, relative } from '@/components/ui';
import { pool } from '@/db/client';
import { BLOCK_TYPES, normaliseBlocks } from '@/lib/landing/blocks';
import {
  savePage, publishPage, deletePage, pageFromTemplate,
  addDomain, verifyDomain, removeDomain,
} from './actions';

export const dynamic = 'force-dynamic';

const BASE = '/admin/landing';
const TABS = ['pages', 'templates', 'domains', 'sharing'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  pages: 'Pages', templates: 'Templates', domains: 'Domains', sharing: 'Links & QR codes',
};

const BLOCK_HELP: Record<string, string> = {
  hero: 'The first thing they see: one headline, one sentence, one button.',
  text: 'A heading and some paragraphs.',
  points: 'A list of short claims, one per line.',
  stats: 'Numbers with labels — placements, salary, cohort size.',
  quote: 'A testimonial. The body is the quote; the heading is who said it.',
  image: 'One image, full width.',
  form: 'Where the enquiry form goes.',
  faq: 'Questions that open and close, with no JavaScript.',
  cta: 'A last push, with a button.',
};

export default async function LandingAdminPage({ searchParams }: {
  searchParams: Promise<{ tab?: string; edit?: string; ok?: string; error?: string }>;
}) {
  const p = await requirePermission('config.manage');
  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(sp.tab ?? '') ? sp.tab as Tab : 'pages';
  const href = (t: Tab) => `${BASE}?tab=${t}`;

  const pages = (await pool.query(
    `SELECT p.*, f.name AS form_name, f.slug AS form_slug, d.host AS domain_host,
            coalesce((SELECT sum(s.views) FROM landing_page_stats s WHERE s.page_id=p.id),0)::int AS views30,
            coalesce((SELECT count(*) FROM form_submissions fs
                       WHERE fs.form_id = p.form_id AND fs.outcome IN ('created','reenquiry')),0)::int AS leads
       FROM landing_pages p
       LEFT JOIN public_forms f ON f.id = p.form_id
       LEFT JOIN custom_domains d ON d.id = p.domain_id
      WHERE p.organization_id=$1 ORDER BY p.active DESC, p.name`, [p.organizationId])).rows;

  const templates = (await pool.query(
    `SELECT * FROM landing_templates
      WHERE (organization_id IS NULL OR organization_id=$1) AND published
      ORDER BY organization_id NULLS FIRST, name`, [p.organizationId])).rows;

  const domains = (await pool.query(
    `SELECT d.*, (SELECT count(*)::int FROM landing_pages lp WHERE lp.domain_id=d.id) AS pages
       FROM custom_domains d WHERE d.organization_id=$1 ORDER BY d.host`, [p.organizationId])).rows;

  const forms = (await pool.query(
    `SELECT id, slug, name FROM public_forms WHERE organization_id=$1 AND active ORDER BY name`,
    [p.organizationId])).rows;
  const applyForms = (await pool.query(
    `SELECT slug, name FROM application_forms WHERE organization_id=$1 AND active ORDER BY name`,
    [p.organizationId])).rows;

  const editing = sp.edit === 'new' ? 'new' : pages.find((x) => x.id === sp.edit) ?? null;
  const page = typeof editing === 'object' ? editing : null;
  const blocks = normaliseBlocks(page?.blocks);
  const theme = (page?.theme ?? {}) as Record<string, string>;

  const live = pages.filter((x) => x.published_at && x.active).length;
  const totalViews = pages.reduce((n, x) => n + Number(x.views ?? 0), 0);
  const unverified = domains.filter((d) => !d.verified_at).length;

  return (
    <Shell active={BASE} principal={p} title="Landing pages"
      subtitle={`${live} live · ${totalViews} views`}>

      <Flash ok={sp.ok} error={sp.error} back={href(tab)} />

      <Stats items={[
        { label: 'Live pages', value: live },
        { label: 'Drafts', value: pages.length - live },
        { label: 'Views', value: totalViews },
        { label: 'Domains awaiting DNS', value: unverified, tone: unverified ? 'warn' : undefined },
      ]} />

      <div className="views">
        {TABS.map((t) => (
          <a key={t} href={href(t)} className={t === tab ? 'on' : ''}>{TAB_LABEL[t]}</a>
        ))}
      </div>

      {/* ── PAGES ─────────────────────────────────────────────────────── */}
      {tab === 'pages' ? (
        <Card title={editing ? (page ? `Edit ${page.name}` : 'New page') : 'Pages'}
          actions={editing
            ? <Link className="btn" href={href('pages')}>Cancel</Link>
            : <>
                <Link className="btn" href={href('templates')}>Start from a template</Link>{' '}
                <Link className="btn primary" href={`${href('pages')}&edit=new`}>Blank page</Link>
              </>}>

          {editing ? (
            <form action={savePage} className="form">
              {page ? <input type="hidden" name="id" value={page.id} /> : null}
              <div className="row">
                <label style={{ flex: 2 }}>Name
                  <input type="text" name="name" defaultValue={page?.name ?? ''} required
                    placeholder="UI/UX September intake" />
                </label>
                <label style={{ flex: 1 }}>Address<span>Left blank, it follows the name.</span>
                  <input type="text" name="slug" defaultValue={page?.slug ?? ''} />
                </label>
                <label style={{ flex: 1 }}>Enquiry form
                  <select name="formId" defaultValue={page?.form_id ?? ''}>
                    <option value="">— none —</option>
                    {forms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>
                </label>
                <label style={{ flex: 1 }}>Served on
                  <select name="domainId" defaultValue={page?.domain_id ?? ''}>
                    <option value="">— this site —</option>
                    {domains.filter((d) => d.verified_at).map((d) => (
                      <option key={d.id} value={d.id}>{d.host}</option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="row">
                <label style={{ flex: 1 }}>Accent colour
                  <input type="text" name="accent" defaultValue={theme.accent ?? '#001F31'} placeholder="#001F31" />
                </label>
                <label style={{ flex: 1 }}>Text colour
                  <input type="text" name="ink" defaultValue={theme.ink ?? '#101418'} />
                </label>
                <label style={{ flex: 1 }}>Background
                  <input type="text" name="background" defaultValue={theme.background ?? '#ffffff'} />
                </label>
                <label style={{ flex: 1 }}>Typeface
                  <select name="font" defaultValue={theme.font ?? 'sans'}>
                    <option value="sans">Sans</option>
                    <option value="serif">Serif</option>
                  </select>
                </label>
              </div>
              <p className="muted" style={{ fontSize: 12 }}>
                Colours are checked against a shape before they reach the stylesheet — anything
                that is not a colour is dropped and the default applies, rather than being
                pasted into CSS.
              </p>

              <h3 style={{ fontSize: 14, margin: '16px 0 2px' }}>Blocks</h3>
              <p className="muted" style={{ fontSize: 12, margin: 0 }}>
                In order, top to bottom. Leave a type unset to skip that slot.
              </p>
              {[0, 1, 2, 3, 4, 5].map((n) => {
                const b = blocks[n];
                return (
                  <div key={n} style={{ border: '1px solid var(--line)', borderRadius: 8, padding: 10, marginTop: 8 }}>
                    <div className="row">
                      <label style={{ flex: 1 }}>Block {n + 1}
                        <select name={`b${n}type`} defaultValue={b?.type ?? (n === 0 ? 'hero' : '')}>
                          <option value="">— nothing —</option>
                          {BLOCK_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                        </select>
                      </label>
                      <label style={{ flex: 2 }}>Heading
                        <input type="text" name={`b${n}heading`} defaultValue={b?.heading ?? ''} />
                      </label>
                      <label style={{ flex: 1 }}>Button
                        <input type="text" name={`b${n}btn`} defaultValue={b?.buttonLabel ?? ''} placeholder="Apply now" />
                      </label>
                      <label style={{ flex: 1 }}>Button link
                        <input type="text" name={`b${n}href`} defaultValue={b?.buttonHref ?? ''} placeholder="/f/enquiry" />
                      </label>
                    </div>
                    <label>Body
                      <textarea name={`b${n}body`} rows={2} defaultValue={b?.body ?? ''} />
                    </label>
                    <div className="row">
                      <label style={{ flex: 2 }}>Image URL
                        <input type="text" name={`b${n}image`} defaultValue={b?.imageUrl ?? ''} />
                      </label>
                      {[0, 1, 2].map((i) => (
                        <span key={i} className="row" style={{ flex: 2, gap: 4 }}>
                          <label style={{ flex: 1 }}>Item {i + 1}
                            <input type="text" name={`b${n}i${i}label`} defaultValue={b?.items?.[i]?.label ?? ''} />
                          </label>
                          <label style={{ flex: 1 }}>&nbsp;
                            <input type="text" name={`b${n}i${i}value`} defaultValue={b?.items?.[i]?.value ?? ''} />
                          </label>
                        </span>
                      ))}
                    </div>
                    {b?.type ? <p className="muted" style={{ fontSize: 11, margin: 0 }}>{BLOCK_HELP[b.type]}</p> : null}
                  </div>
                );
              })}

              <label className="inline" style={{ marginTop: 10 }}>
                <input type="checkbox" name="active" defaultChecked={page ? page.active : true} />
                <span>Active</span>
              </label>

              <div className="formacts">
                <button className="btn primary" type="submit">Save page</button>
                {page ? (
                  <a className="btn" target="_blank" rel="noreferrer" href={`/l/${page.slug}`}>Preview</a>
                ) : null}
              </div>
            </form>
          ) : pages.length === 0 ? (
            <Empty title="No landing pages yet"
              action={<Link className="btn primary" href={href('templates')}>Start from a template</Link>}>
              A landing page is where a campaign sends people. Without one, an ad points at a bare
              form and converts like a bare form.
            </Empty>
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr><th>Page</th><th>Address</th><th>Form</th><th>Status</th><th>Views</th><th /></tr>
                </thead>
                <tbody>
                  {pages.map((x) => {
                    const edited = x.published_at
                      && new Date(x.updated_at as string) > new Date(x.published_at as string);
                    return (
                      <tr key={x.id} style={{ opacity: x.active ? 1 : 0.55 }}>
                        <td><strong>{x.name}</strong></td>
                        <td className="muted">
                          <code>{x.domain_host ? `${x.domain_host}/l/${x.slug}` : `/l/${x.slug}`}</code>
                        </td>
                        <td className="muted">{x.form_name ?? <span className="warn">none</span>}</td>
                        <td>
                          {!x.published_at ? <span className="pill">draft</span>
                            : edited ? <span className="pill warn">edited since publishing</span>
                            : <span className="pill ok">latest changes are live</span>}
                        </td>
                        <td className="right">{Number(x.views ?? 0)}</td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <Link className="btn" href={`${href('pages')}&edit=${x.id}`}>Edit</Link>{' '}
                          <form action={publishPage} style={{ display: 'inline' }}>
                            <input type="hidden" name="id" value={x.id} />
                            <input type="hidden" name="down" value={x.published_at ? '1' : '0'} />
                            <button className="btn" type="submit">{x.published_at ? 'Unpublish' : 'Publish'}</button>
                          </form>{' '}
                          <a className="btn" target="_blank" rel="noreferrer" href={`/l/${x.slug}`}>Open</a>{' '}
                          <form action={deletePage} style={{ display: 'inline' }}>
                            <input type="hidden" name="id" value={x.id} />
                            <button className="btn danger" type="submit"
                              disabled={Number(x.views ?? 0) > 0}>Delete</button>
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

      {/* ── TEMPLATES ─────────────────────────────────────────────────── */}
      {tab === 'templates' ? (
        <Card title="Templates"
          note="Built-in templates are available to everyone; anything you save becomes yours alone.">
          {templates.length === 0 ? (
            <Empty title="No templates">Start a page blank instead.</Empty>
          ) : templates.map((t) => (
            <form action={pageFromTemplate} className="form" key={t.id}
              style={{ borderTop: '1px solid var(--line)', paddingTop: 12, marginTop: 12 }}>
              <input type="hidden" name="templateId" value={t.id} />
              <div className="row" style={{ alignItems: 'end' }}>
                <span style={{ flex: 2 }}>
                  <strong>{t.name}</strong>
                  {!t.organization_id ? <span className="pill" style={{ marginLeft: 6 }}>built in</span> : null}
                  {t.description ? <div className="muted" style={{ fontSize: 12 }}>{t.description}</div> : null}
                  <div className="muted" style={{ fontSize: 11 }}>
                    {normaliseBlocks(t.blocks).map((b) => b.type).join(' · ')}
                  </div>
                </span>
                <label style={{ flex: 2 }}>Call the new page
                  <input type="text" name="name" required placeholder="September intake" />
                </label>
                <button className="btn p" type="submit">Use this</button>
              </div>
            </form>
          ))}
        </Card>
      ) : null}

      {/* ── DOMAINS ───────────────────────────────────────────────────── */}
      {tab === 'domains' ? (
        <Card title="Custom domains"
          note="So a campaign page carries your name rather than ours.">
          <Note>
            A domain is not served until somebody confirms the DNS record is in place. Without
            that step anyone could claim a domain they do not control and have this deployment
            answer for it.
          </Note>
          <form action={addDomain} className="bar" style={{ gap: 8, marginBottom: 12 }}>
            <input type="text" name="host" placeholder="apply.yourdomain.com" required
              aria-label="Domain" style={{ flex: 1 }} />
            <button className="btn p" type="submit">Add domain</button>
          </form>
          {domains.length === 0 ? (
            <Empty title="No custom domains">Pages are served from this site until you add one.</Empty>
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr><th>Domain</th><th>DNS record to add</th><th>Status</th><th>Pages</th><th /></tr>
                </thead>
                <tbody>
                  {domains.map((d) => (
                    <tr key={d.id}>
                      <td><strong>{d.host}</strong></td>
                      <td className="muted" style={{ fontSize: 12 }}>
                        <code>TXT {d.host} → {d.verify_token}</code>
                      </td>
                      <td>
                        {d.verified_at
                          ? <span className="pill ok">verified {relative(d.verified_at)}</span>
                          : <span className="pill warn">awaiting DNS</span>}
                      </td>
                      <td className="right">{Number(d.pages ?? 0)}</td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {!d.verified_at ? (
                          <form action={verifyDomain} style={{ display: 'inline' }}>
                            <input type="hidden" name="id" value={d.id} />
                            <button className="btn" type="submit">I have added it</button>
                          </form>
                        ) : null}{' '}
                        <form action={removeDomain} style={{ display: 'inline' }}>
                          <input type="hidden" name="id" value={d.id} />
                          <button className="btn danger" type="submit"
                            disabled={Number(d.pages ?? 0) > 0}>Remove</button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}

      {/* ── SHARING ───────────────────────────────────────────────────── */}
      {tab === 'sharing' ? (
        <Card title="Links and QR codes"
          note="Every capture surface, with a code for print. The attribution model already has Walk-In mediums waiting for these.">
          <div className="tablewrap">
            <table>
              <thead><tr><th>What</th><th>Address</th><th>QR</th></tr></thead>
              <tbody>
                {[
                  ...pages.filter((x) => x.published_at).map((x) => [x.name as string, `/l/${x.slug}`]),
                  ...forms.map((f) => [`${f.name} (enquiry form)`, `/f/${f.slug}`]),
                  ...applyForms.map((f) => [`${f.name} (application)`, `/apply/${f.slug}`]),
                  ['Student portal', '/portal'],
                ].map(([label, path]) => (
                  <tr key={path as string}>
                    <td>{label}</td>
                    <td className="muted"><code>{path}</code></td>
                    <td>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`/api/qr?for=${encodeURIComponent(path as string)}`} alt=""
                        width={68} height={68} style={{ background: '#fff', borderRadius: 4 }} />
                      {' '}
                      <a className="btn" href={`/api/qr?for=${encodeURIComponent(path as string)}&download=1`}>
                        Download
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      {tab === 'pages' && pages.length ? (
        <Card title="How they are doing" note="Views since each page went up, and leads from its form.">
          <div className="tablewrap">
            <table>
              <thead><tr><th>Page</th><th>Views</th><th>Leads from its form</th><th>Last edited</th></tr></thead>
              <tbody>
                {pages.map((x) => (
                  <tr key={x.id}>
                    <td>{x.name}</td>
                    <td className="right">{Number(x.views ?? 0)}</td>
                    <td className="right">{x.form_id ? Number(x.leads ?? 0) : <span className="muted">—</span>}</td>
                    <td className="muted" title={fmtDateTime(x.updated_at)}>{relative(x.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
    </Shell>
  );
}
