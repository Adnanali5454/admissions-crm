/**
 * GET /api/print/{templateId}?lead=…               — one merged document
 * GET /api/print/{templateId}?batch=…&download=1   — many, one page each
 *
 * The bulk form is what "Offer Letter Bulk Download" has to be to be useful: a
 * single file somebody can send to a printer once. A zip of two hundred separate
 * documents is not a bulk download, it is two hundred print dialogs.
 *
 * The selection arrives as a batch id rather than a list of ids in the query
 * string. The first version did put the list in the URL and it failed at scale
 * with a 431 before this code ran at all — five hundred uuids is about 18 KB of
 * request line. A URL is not a place to put a list.
 *
 * Every document produced here is recorded in `printable_issues` with a copy of
 * what was rendered. An offer letter is a commitment, and being unable to say
 * which version a student was sent is the sort of gap that only matters once.
 */
import { requirePermission, leadInScope } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { mergeContext } from '@/lib/messaging/context';
import { renderDocument, combine, sanitiseHtml, escapeHtml } from '@/lib/printables/render';
import { render } from '@/lib/messaging/render';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return new Response('Unknown template.', { status: 404 });

  // Producing a document means reading a lead's details, so it is gated on the
  // permission that lets someone read a lead — not on an export permission, which
  // a counsellor producing one offer letter should not need.
  const p = await requirePermission('lead.view');
  const url = new URL(req.url);

  const t = (await pool.query(
    `SELECT id, key, name, kind, body, header, footer, page_size AS "pageSize", active
       FROM printable_templates WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId])).rows[0];
  if (!t) return new Response('Unknown template.', { status: 404 });
  if (!t.active && !p.permissions.has('config.manage')) {
    return new Response('That template has been retired.', { status: 410 });
  }

  // Either one lead by id, or a stored batch. `ids` is still accepted for a short
  // list because a link with two ids in it is convenient and harmless; anything
  // longer belongs in a batch.
  const batchId = url.searchParams.get('batch');
  let requested: string[] = [];
  if (batchId && UUID.test(batchId)) {
    const b = (await pool.query(
      `SELECT lead_ids FROM print_batches
        WHERE id=$1 AND organization_id=$2 AND template_id=$3`,
      [batchId, p.organizationId, t.id])).rows[0];
    if (!b) return new Response('That batch has expired or was never yours.', { status: 404 });
    requested = ((b.lead_ids as string[]) ?? []).filter((x) => UUID.test(x));
  } else {
    requested = [
      ...(url.searchParams.get('lead') ? [url.searchParams.get('lead')!] : []),
      ...(url.searchParams.get('ids') ?? '').split(',').map((x) => x.trim()),
    ].filter((x) => UUID.test(x));
  }
  if (!requested.length) return new Response('Name a lead to produce this for.', { status: 400 });
  if (requested.length > 500) {
    return new Response('That is more than 500 documents. Narrow the selection.', { status: 413 });
  }

  // Scope is re-checked per lead in SQL, so an id pasted from elsewhere produces a
  // skipped row rather than somebody else's student's offer letter.
  const allowed: string[] = [];
  for (const leadId of requested) if (await leadInScope(p, leadId)) allowed.push(leadId);
  if (!allowed.length) return new Response('None of those leads are yours to open.', { status: 403 });

  const parts: { header: string; body: string; footer: string }[] = [];
  const missingBy = new Map<string, string[]>();
  let single = '';

  for (const leadId of allowed) {
    const ctx = await mergeContext(leadId, p.organizationId);
    if (!ctx) continue;
    const extra = await documentExtras(p.organizationId, leadId);
    const doc = renderDocument(t, ctx, extra);
    if (doc.missing.length) missingBy.set(ctx.reference, doc.missing);

    if (allowed.length === 1) single = doc.html;
    else {
      // The combined file needs the pieces, not the whole page, so each is merged
      // through the same path and the chrome is added once at the end.
      const piece = (raw: string | null) => raw
        ? sanitiseHtml(render({ body: raw }, ctx, extra).body) : '';
      parts.push({ header: piece(t.header), body: piece(t.body), footer: piece(t.footer) });
    }

    await pool.query(
      `INSERT INTO printable_issues (organization_id, template_id, lead_id, actor_id, rendered)
       VALUES ($1,$2,$3,$4,$5)`,
      [p.organizationId, t.id, leadId, p.membershipId,
       allowed.length === 1 ? doc.html : null]);
  }

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Printable Template','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, t.id, p.membershipId,
     JSON.stringify([{ field: 'issued', to: allowed.length }]),
     `${allowed.length} × "${t.name}" produced`]);

  // A document with a hole in it is still produced — refusing outright would strand
  // somebody who genuinely wants to write the missing detail in by hand — but the
  // hole is named at the top of the page rather than left to be discovered on paper.
  const warning = missingBy.size
    ? `<div style="background:#fff3cd;border:1px solid #e0b400;padding:10px 14px;margin:10px auto;max-width:190mm;font:13px system-ui,sans-serif">
         <strong>${missingBy.size} document${missingBy.size === 1 ? '' : 's'} had values nothing could supply.</strong>
         ${[...missingBy.entries()].slice(0, 8)
           .map(([ref, keys]) => `${escapeHtml(ref)}: ${keys.map(escapeHtml).join(', ')}`).join(' · ')}
       </div>`
    : '';

  const html = allowed.length === 1
    ? single.replace('<div class="sheet">', `${warning}<div class="sheet">`)
    : combine(t, parts).replace('<div class="sheet', `${warning}<div class="sheet`);

  const download = url.searchParams.get('download') === '1';
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // A printable document is per-lead and per-moment. Caching it would serve one
      // student's offer letter to the next person who asked for one.
      'cache-control': 'no-store',
      ...(download
        ? { 'content-disposition': `attachment; filename="${t.key}-${allowed.length}.html"` }
        : {}),
    },
  });
}

/**
 * The values a letter needs that a message does not.
 *
 * A fee, a net after discounts, an application reference. Loaded per lead so an
 * offer letter can state what is actually owed rather than a course list price
 * that a scholarship has already changed.
 */
async function documentExtras(organizationId: string, leadId: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {
    today: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }),
  };

  const pay = (await pool.query(
    `SELECT pm.component::text AS component, pm.amount, pm.currency, pm.status::text AS status,
            pm.due_at, pm.paid_at, pm.provider_ref,
            coalesce((SELECT sum(r.discount) FROM fee_adjustment_redemptions r
                       WHERE r.payment_id = pm.id AND r.action='applied'), 0) AS discount
       FROM payments pm
      WHERE pm.organization_id=$1 AND pm.lead_id=$2
      ORDER BY pm.created_at DESC LIMIT 1`, [organizationId, leadId])).rows[0];
  if (pay) {
    const net = Number(pay.amount) - Number(pay.discount ?? 0);
    out.fee_component = String(pay.component);
    out.fee_amount = Number(pay.amount).toFixed(2);
    out.fee_discount = Number(pay.discount ?? 0).toFixed(2);
    out.fee_payable = net.toFixed(2);
    out.currency = String(pay.currency);
    out.payment_status = String(pay.status);
    if (pay.provider_ref) out.receipt_number = String(pay.provider_ref);
    if (pay.due_at) out.fee_due_date = new Date(pay.due_at).toLocaleDateString('en-GB');
    if (pay.paid_at) out.paid_on = new Date(pay.paid_at).toLocaleDateString('en-GB');
  }

  const app = (await pool.query(
    `SELECT reference, status::text AS status FROM applications
      WHERE organization_id=$1 AND lead_id=$2 ORDER BY created_at DESC LIMIT 1`,
    [organizationId, leadId])).rows[0];
  if (app) {
    out.application_reference = String(app.reference);
    out.application_status = String(app.status);
  }

  return out;
}
