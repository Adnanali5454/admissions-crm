/**
 * A landing page as a list of blocks.
 *
 * Not raw HTML, deliberately. The product we replaced let a landing page be
 * arbitrary markup, which means two things: a marketer editing a page can break it
 * in ways nobody can review, and anything pasted from elsewhere runs on our origin
 * with our cookies. A block list is a small vocabulary that renders to markup we
 * wrote, and every value inside it is escaped on the way out.
 *
 * The vocabulary is deliberately short. Eight blocks cover every page the teardown
 * found, and a ninth would be one more thing to style, test and keep readable on a
 * phone.
 */

export const BLOCK_TYPES = [
  'hero', 'text', 'points', 'stats', 'quote', 'image', 'form', 'faq', 'cta',
] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];

export interface Block {
  type: BlockType;
  heading?: string;
  body?: string;
  /** Bullet points, stat pairs, or FAQ entries depending on the block. */
  items?: { label?: string; value?: string }[];
  imageUrl?: string;
  buttonLabel?: string;
  buttonHref?: string;
}

export interface Theme {
  accent?: string;
  ink?: string;
  background?: string;
  font?: 'sans' | 'serif';
}

export function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/**
 * A colour a marketer typed, or nothing.
 *
 * It is interpolated into a stylesheet, so it is checked against a shape rather
 * than escaped: `#fff`, `#ffffff` and a short list of named colours. Anything else
 * is dropped and the default applies, because `red; } body { display:none` is a
 * valid-looking value that is not a colour.
 */
export function safeColour(v: unknown): string | null {
  const s = String(v ?? '').trim();
  if (/^#[0-9a-f]{3}$/i.test(s) || /^#[0-9a-f]{6}$/i.test(s)) return s;
  if (/^[a-z]{3,20}$/i.test(s)) return s.toLowerCase();
  return null;
}

/** A link a marketer typed. Same reasoning: shape-checked, not escaped. */
export function safeHref(v: unknown): string | null {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^mailto:|^tel:/i.test(s)) return s;
  return null;
}

/** An image URL. `data:image` is allowed so a logo can be inlined. */
export function safeImage(v: unknown): string | null {
  const s = String(v ?? '').trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (/^data:image\//i.test(s)) return s;
  if (s.startsWith('/') && !s.startsWith('//')) return s;
  return null;
}

export function normaliseBlocks(raw: unknown): Block[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((b): b is Record<string, unknown> => !!b && typeof b === 'object')
    .filter((b) => (BLOCK_TYPES as readonly string[]).includes(String(b.type)))
    .map((b) => ({
      type: String(b.type) as BlockType,
      heading: b.heading ? String(b.heading) : undefined,
      body: b.body ? String(b.body) : undefined,
      items: Array.isArray(b.items)
        ? b.items.slice(0, 12).map((i) => {
            const o = (i ?? {}) as Record<string, unknown>;
            return { label: o.label ? String(o.label) : undefined, value: o.value ? String(o.value) : undefined };
          })
        : undefined,
      imageUrl: b.imageUrl ? String(b.imageUrl) : undefined,
      buttonLabel: b.buttonLabel ? String(b.buttonLabel) : undefined,
      buttonHref: b.buttonHref ? String(b.buttonHref) : undefined,
    }));
}

/**
 * Render the blocks to markup.
 *
 * Every value is escaped; only the shape-checked colours and URLs above are not,
 * and those are validated rather than trusted. The result is a fragment — the page
 * shell around it carries the stylesheet and the form.
 */
export function renderBlocks(blocks: Block[], formSlot: string): string {
  return blocks.map((b) => {
    const h = b.heading ? `<h2>${escapeHtml(b.heading)}</h2>` : '';
    const p = b.body
      ? b.body.split(/\n{2,}/).map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br>')}</p>`).join('')
      : '';
    const cta = b.buttonLabel && safeHref(b.buttonHref)
      ? `<a class="lp-cta" href="${escapeHtml(safeHref(b.buttonHref)!)}">${escapeHtml(b.buttonLabel)}</a>`
      : '';

    switch (b.type) {
      case 'hero':
        return `<section class="lp-hero">${b.heading ? `<h1>${escapeHtml(b.heading)}</h1>` : ''}${p}${cta}</section>`;
      case 'text':
        return `<section class="lp-text">${h}${p}</section>`;
      case 'points':
        return `<section class="lp-points">${h}<ul>${(b.items ?? [])
          .map((i) => `<li><strong>${escapeHtml(i.label ?? '')}</strong>${i.value ? ` ${escapeHtml(i.value)}` : ''}</li>`)
          .join('')}</ul></section>`;
      case 'stats':
        return `<section class="lp-stats">${h}<div class="lp-statrow">${(b.items ?? [])
          .map((i) => `<div><span class="lp-statv">${escapeHtml(i.value ?? '')}</span><span class="lp-statl">${escapeHtml(i.label ?? '')}</span></div>`)
          .join('')}</div></section>`;
      case 'quote':
        return `<section class="lp-quote"><blockquote>${escapeHtml(b.body ?? '')}</blockquote>${
          b.heading ? `<cite>${escapeHtml(b.heading)}</cite>` : ''}</section>`;
      case 'image': {
        const src = safeImage(b.imageUrl);
        return src ? `<section class="lp-image"><img src="${escapeHtml(src)}" alt="${escapeHtml(b.heading ?? '')}"></section>` : '';
      }
      case 'faq':
        return `<section class="lp-faq">${h}${(b.items ?? [])
          .map((i) => `<details><summary>${escapeHtml(i.label ?? '')}</summary><p>${escapeHtml(i.value ?? '')}</p></details>`)
          .join('')}</section>`;
      case 'cta':
        return `<section class="lp-ctablock">${h}${p}${cta}</section>`;
      case 'form':
        // The one block whose content is not ours: the enquiry form is rendered by
        // the form engine and dropped in here, so a landing page cannot reimplement
        // validation, attribution or spam protection differently.
        return `<section class="lp-form">${h}${p}${formSlot}</section>`;
      default:
        return '';
    }
  }).join('\n');
}

/** The page's own stylesheet, with only shape-checked values interpolated. */
export function renderTheme(theme: Theme): string {
  const accent = safeColour(theme.accent) ?? '#001F31';
  const ink = safeColour(theme.ink) ?? '#101418';
  const bg = safeColour(theme.background) ?? '#ffffff';
  const font = theme.font === 'serif'
    ? 'Georgia, "Times New Roman", serif'
    : 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  return `:root{--lp-accent:${accent};--lp-ink:${ink};--lp-bg:${bg};--lp-font:${font}}`;
}
