/**
 * Printable documents — offer letters, receipts, ID cards.
 *
 * Three decisions worth stating, because each one is a trap somebody walks into
 * the first time they build this.
 *
 * **The body is HTML written by an administrator, and it is sanitised anyway.**
 * An administrator is trusted to write a letter, not to be the last line of
 * defence against a pasted `<script>` from a Word document or a template copied
 * off the internet. The document is also served to the browser from our own
 * origin, so an injected script would run with the session's cookies. Allow-list,
 * not deny-list: anything not named is dropped.
 *
 * **Merged values are escaped; the template is not.** A lead called
 * `Sons & Daughters Ltd` must not break the markup, and a lead whose name someone
 * has set to `<img onerror=…>` must not execute. So the template's own tags
 * survive sanitisation and every substituted value is escaped on the way in.
 *
 * **What was issued is stored, not regenerated.** An offer letter is a
 * commitment. Regenerating it from the current template next March would show
 * this March's fees, and the only person who would notice is the one holding the
 * printed copy.
 */
import { render, type LeadMergeContext, type RenderedMessage } from '@/lib/messaging/render';

/** Tags a letter legitimately needs. Everything else is dropped, contents kept. */
const ALLOWED_TAGS = new Set([
  'p', 'br', 'hr', 'div', 'span', 'section', 'article', 'header', 'footer',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'strong', 'b', 'em', 'i', 'u', 's', 'small', 'sub', 'sup', 'blockquote', 'pre', 'code',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'img', 'figure', 'figcaption', 'a',
]);

/** Attributes that cannot carry script. `on*` is excluded by construction. */
const ALLOWED_ATTRS = new Set([
  'class', 'style', 'align', 'width', 'height', 'colspan', 'rowspan',
  'src', 'alt', 'href', 'title', 'id', 'dir', 'lang',
]);

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/**
 * Strip everything not on the allow-list.
 *
 * A regex sanitiser is the wrong tool for untrusted input from the open web, and
 * the right one here: the input is a stored template from an administrator, the
 * grammar accepted is deliberately tiny, and the alternative is a DOM parser
 * dependency in a deployment contract that is meant to read "Node, Postgres,
 * somewhere to put files".
 */
export function sanitiseHtml(input: string): string {
  // Whole elements whose content is executable or fetchable go, contents and all.
  let out = input.replace(
    /<\s*(script|style|iframe|object|embed|link|meta|form|input|button|textarea|select|base|svg|math)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  out = out.replace(/<\s*(script|style|iframe|object|embed|link|meta|base|input|br\s*\/?)\b[^>]*>/gi,
    (m, tag: string) => (tag.toLowerCase().startsWith('br') ? '<br>' : ''));

  out = out.replace(/<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^<>]*)?)\/?\s*>/g,
    (_m, slash: string, tag: string, attrs: string) => {
      const name = tag.toLowerCase();
      if (!ALLOWED_TAGS.has(name)) return '';
      if (slash) return `</${name}>`;

      const kept: string[] = [];
      const ATTR = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
      let m2: RegExpExecArray | null;
      while ((m2 = ATTR.exec(attrs)) !== null) {
        const key = m2[1].toLowerCase();
        const value = m2[3] ?? m2[4] ?? m2[5] ?? '';
        if (!ALLOWED_ATTRS.has(key)) continue;
        // A javascript: or data: URL in href or src is the whole attack in one
        // attribute, so URLs are checked rather than trusted for being on a
        // permitted attribute. data:image is allowed — a logo has to come from
        // somewhere and a base64 PNG cannot execute.
        if (key === 'href' || key === 'src') {
          const v = value.trim().toLowerCase();
          const safe = v.startsWith('http://') || v.startsWith('https://')
            || v.startsWith('mailto:') || v.startsWith('/')
            || (key === 'src' && v.startsWith('data:image/'));
          if (!safe) continue;
        }
        // `style` is allowed for layout but not for anything that loads or runs.
        if (key === 'style' && /expression\s*\(|url\s*\(\s*['"]?\s*javascript:/i.test(value)) continue;
        kept.push(`${key}="${escapeHtml(value)}"`);
      }
      return `<${name}${kept.length ? ' ' + kept.join(' ') : ''}>`;
    });

  // Comments can hide conditional-comment script in some renderers and carry
  // nothing a letter needs.
  return out.replace(/<!--[\s\S]*?-->/g, '');
}

export interface PrintableTemplate {
  name: string;
  kind: string;
  body: string;
  header?: string | null;
  footer?: string | null;
  pageSize?: string | null;
}

export interface RenderedDocument {
  html: string;
  missing: string[];
}

/**
 * Merge one document for one lead.
 *
 * `extra` carries what a letter needs and a message does not — the fee, the
 * intake, the receipt number — supplied by the caller that knows the context.
 */
export function renderDocument(
  template: PrintableTemplate,
  ctx: LeadMergeContext,
  extra: Record<string, string | null | undefined> = {},
): RenderedDocument {
  const missing = new Set<string>();

  const part = (raw: string | null | undefined): string => {
    if (!raw) return '';
    // Values are escaped before they are merged; the template's own markup is not,
    // and is sanitised separately below.
    const escaped: Record<string, string | null | undefined> = {};
    for (const [k, v] of Object.entries(extra)) {
      escaped[k] = v === null || v === undefined ? v : escapeHtml(String(v));
    }
    const safeCtx: LeadMergeContext = {
      ...ctx,
      first_name: ctx.first_name && escapeHtml(ctx.first_name),
      last_name: ctx.last_name && escapeHtml(ctx.last_name),
      full_name: escapeHtml(ctx.full_name),
      email: ctx.email && escapeHtml(ctx.email),
      phone: ctx.phone && escapeHtml(ctx.phone),
      reference: escapeHtml(ctx.reference),
      stage: ctx.stage && escapeHtml(ctx.stage),
      sub_stage: ctx.sub_stage && escapeHtml(ctx.sub_stage),
      counsellor: ctx.counsellor && escapeHtml(ctx.counsellor),
      counsellor_first_name: ctx.counsellor_first_name && escapeHtml(ctx.counsellor_first_name),
      org_name: escapeHtml(ctx.org_name),
      course: ctx.course && escapeHtml(ctx.course),
      custom: Object.fromEntries(Object.entries(ctx.custom).map(([k, v]) => [k, escapeHtml(v)])),
      vars: ctx.vars && Object.fromEntries(Object.entries(ctx.vars).map(([k, v]) => [k, escapeHtml(v)])),
    };
    const r: RenderedMessage = render({ body: raw }, safeCtx, escaped);
    for (const m of r.missing) missing.add(m);
    return sanitiseHtml(r.body);
  };

  const header = part(template.header);
  const body = part(template.body);
  const footer = part(template.footer);

  return { html: page(template, header, body, footer), missing: [...missing] };
}

/**
 * The printable page itself.
 *
 * Self-contained by necessity: it is opened in a new tab and printed, often on a
 * machine that has nothing else of ours loaded, so the styles travel with it. The
 * page size is a real `@page` rule rather than a fixed pixel width, because a
 * letter laid out in pixels prints with a different margin on every printer.
 */
function page(t: PrintableTemplate, header: string, body: string, footer: string): string {
  const size = (t.pageSize ?? 'a4').toLowerCase() === 'letter' ? 'letter' : 'A4';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>${escapeHtml(t.name)}</title>
<style>
  @page { size: ${size}; margin: 18mm 16mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 11pt/1.55 Georgia, 'Times New Roman', serif; color: #111; background: #f4f4f5; }
  .sheet { background: #fff; max-width: 190mm; margin: 12mm auto; padding: 18mm 16mm; box-shadow: 0 1px 12px rgba(0,0,0,.14); }
  .doc-header { border-bottom: 1px solid #ddd; padding-bottom: 10mm; margin-bottom: 10mm; }
  .doc-footer { border-top: 1px solid #ddd; padding-top: 8mm; margin-top: 12mm; font-size: 9pt; color: #555; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #ccc; padding: 6px 8px; text-align: left; font-size: 10pt; }
  th { background: #f3f3f3; }
  img { max-width: 100%; }
  h1, h2, h3 { font-family: Helvetica, Arial, sans-serif; }
  .printbar { position: sticky; top: 0; background: #001F31; color: #fff; padding: 8px 14px;
              font: 13px/1.4 system-ui, sans-serif; display: flex; gap: 10px; align-items: center; }
  .printbar button { font: inherit; background: #FED942; color: #001F31; border: 0;
                     border-radius: 6px; padding: 5px 12px; cursor: pointer; }
  @media print {
    body { background: #fff; }
    .printbar { display: none; }
    .sheet { margin: 0; padding: 0; box-shadow: none; max-width: none; }
    .page-break { page-break-after: always; }
  }
</style></head>
<body>
<div class="printbar"><span>${escapeHtml(t.name)}</span><button onclick="window.print()">Print or save as PDF</button></div>
<div class="sheet">
${header ? `<div class="doc-header">${header}</div>` : ''}
<div class="doc-body">${body}</div>
${footer ? `<div class="doc-footer">${footer}</div>` : ''}
</div>
</body></html>`;
}

/**
 * Many documents in one file, one page each.
 *
 * This is what "Offer Letter Bulk Download" has to produce to be useful: a single
 * thing somebody can send to a printer once. Producing a zip of separate files
 * means opening and printing each one, which for a batch of two hundred is not a
 * feature, it is a punishment.
 */
export function combine(t: PrintableTemplate, documents: { header: string; body: string; footer: string }[]): string {
  const sheets = documents.map((d, i) => `
<div class="sheet${i < documents.length - 1 ? ' page-break' : ''}">
${d.header ? `<div class="doc-header">${d.header}</div>` : ''}
<div class="doc-body">${d.body}</div>
${d.footer ? `<div class="doc-footer">${d.footer}</div>` : ''}
</div>`).join('\n');
  return page(t, '', '', '').replace(
    /<div class="sheet">[\s\S]*<\/div>\n<\/body>/,
    `${sheets}\n</body>`);
}
