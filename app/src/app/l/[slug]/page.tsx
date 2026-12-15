/**
 * A landing page, as a visitor sees it.
 *
 * Self-contained: the stylesheet is inline, there is no script, and the only
 * dynamic part is the enquiry form — which is rendered by the same form engine
 * every other capture surface uses, so a landing page cannot reimplement
 * validation, attribution or spam protection differently from the rest of the
 * product.
 *
 * The view count is incremented in one statement per render. A row per visitor
 * would be a tracking database nobody asked for; a daily count is what a funnel
 * actually needs.
 */
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import Link from 'next/link';
import { pool } from '@/db/client';
import { normaliseBlocks, renderBlocks, renderTheme, escapeHtml, type Theme } from '@/lib/landing/blocks';
import { loadFormById } from '@/lib/forms/definition';

export const dynamic = 'force-dynamic';

async function load(slug: string) {
  return (await pool.query(
    `SELECT p.*, o.name AS organization_name, d.host AS domain_host
       FROM landing_pages p
       JOIN organizations o ON o.id = p.organization_id
       LEFT JOIN custom_domains d ON d.id = p.domain_id
      WHERE p.slug = $1`, [slug])).rows[0];
}

export async function generateMetadata(
  { params }: { params: Promise<{ slug: string }> },
): Promise<Metadata> {
  const page = await load((await params).slug);
  if (!page) return { title: 'Not found' };
  const first = normaliseBlocks(page.blocks)[0];
  return {
    title: `${page.name} · ${page.organization_name}`,
    description: first?.body?.slice(0, 160),
    // A landing page IS meant to be found, unlike a raw capture form — it is the
    // page a campaign points at, and indexing it is usually the point.
    robots: { index: !!page.published_at, follow: true },
  };
}

export default async function LandingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await load(slug);
  if (!page || !page.active) notFound();

  if (!page.published_at) {
    return (
      <main className="pf">
        <div className="pf-card pf-done">
          <h1>Not published</h1>
          <p>This page is still a draft.</p>
        </div>
      </main>
    );
  }

  // One upsert per render rather than a row per visitor.
  await pool.query(
    `INSERT INTO landing_page_stats (organization_id, page_id, day, views)
     VALUES ($1,$2,current_date,1)
     ON CONFLICT (page_id, day) DO UPDATE SET views = landing_page_stats.views + 1`,
    [page.organization_id, page.id]);
  await pool.query(`UPDATE landing_pages SET views = views + 1 WHERE id=$1`, [page.id]);

  const blocks = normaliseBlocks(page.blocks);
  const theme = (page.theme ?? {}) as Theme;

  const form = page.form_id
    ? await loadFormById(page.form_id as string, page.organization_id as string)
    : null;

  /* The form block's slot. The form itself is a link through to the capture page
     rather than a copy of its markup: one definition of a form, rendered in one
     place, is the only way its validation and its spam defences stay in step. */
  const slot = form
    ? `<a class="lp-cta" href="/f/${escapeHtml(form.slug)}?from=${escapeHtml(slug)}">${escapeHtml(form.submitLabel || 'Enquire now')}</a>`
    : '<p class="lp-dim">No enquiry form is attached to this page yet.</p>';

  const html = renderBlocks(blocks, slot);

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: `${renderTheme(theme)}${LP_CSS}` }} />
      <main className="lp">
        <div dangerouslySetInnerHTML={{ __html: html }} />
        <footer className="lp-foot">
          <span>{page.organization_name as string}</span>
          {form ? <Link href={`/f/${form.slug}`}>Enquire</Link> : null}
        </footer>
      </main>
    </>
  );
}

/**
 * The page's stylesheet.
 *
 * Inline and complete. A landing page is opened once, from an ad, often on a
 * phone on mobile data — a second request for a stylesheet is a second chance for
 * the page to appear unstyled, and this one is smaller than the request would be.
 */
const LP_CSS = `
.lp{margin:0;color:var(--lp-ink);background:var(--lp-bg);font-family:var(--lp-font);line-height:1.6}
.lp section{max-width:760px;margin:0 auto;padding:44px 20px}
.lp h1{font-size:clamp(28px,6vw,46px);line-height:1.15;margin:0 0 14px;letter-spacing:-.02em}
.lp h2{font-size:clamp(20px,4vw,28px);line-height:1.25;margin:0 0 12px;letter-spacing:-.01em}
.lp p{margin:0 0 14px;font-size:17px}
.lp-hero{padding-top:72px;padding-bottom:40px}
.lp-hero p{font-size:19px;color:color-mix(in srgb,var(--lp-ink) 78%,transparent)}
.lp-cta{display:inline-block;margin-top:10px;padding:13px 26px;border-radius:8px;
  background:var(--lp-accent);color:#fff;text-decoration:none;font-weight:650;font-size:17px}
.lp-cta:hover{filter:brightness(1.1)}
.lp-points ul{margin:0;padding:0;list-style:none}
.lp-points li{padding:12px 0;border-bottom:1px solid color-mix(in srgb,var(--lp-ink) 12%,transparent);font-size:17px}
.lp-points li:last-child{border-bottom:0}
.lp-statrow{display:flex;flex-wrap:wrap;gap:28px}
.lp-statrow > div{display:flex;flex-direction:column}
.lp-statv{font-size:34px;font-weight:700;color:var(--lp-accent);letter-spacing:-.02em}
.lp-statl{font-size:14px;color:color-mix(in srgb,var(--lp-ink) 65%,transparent)}
.lp-quote blockquote{margin:0;font-size:21px;line-height:1.5;font-style:italic}
.lp-quote cite{display:block;margin-top:10px;font-size:14px;font-style:normal;
  color:color-mix(in srgb,var(--lp-ink) 65%,transparent)}
.lp-image img{width:100%;height:auto;border-radius:12px;display:block}
.lp-faq details{border-bottom:1px solid color-mix(in srgb,var(--lp-ink) 12%,transparent);padding:12px 0}
.lp-faq summary{cursor:pointer;font-weight:620;font-size:17px}
.lp-faq p{margin:8px 0 0;color:color-mix(in srgb,var(--lp-ink) 78%,transparent)}
.lp-ctablock,.lp-form{background:color-mix(in srgb,var(--lp-accent) 7%,transparent);border-radius:14px;
  max-width:800px;margin:20px auto;padding:36px 24px;text-align:center}
.lp-dim{color:color-mix(in srgb,var(--lp-ink) 55%,transparent);font-size:14px}
.lp-foot{max-width:760px;margin:0 auto;padding:28px 20px 56px;display:flex;gap:14px;
  font-size:13px;color:color-mix(in srgb,var(--lp-ink) 55%,transparent)}
.lp-foot a{color:inherit}
@media (max-width:560px){.lp section{padding:32px 18px}.lp-hero{padding-top:44px}}
`;
