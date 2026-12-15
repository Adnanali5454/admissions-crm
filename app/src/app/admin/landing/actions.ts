'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { randomBytes } from 'node:crypto';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { normaliseBlocks, safeColour, type Block } from '@/lib/landing/blocks';

const BASE = '/admin/landing';
function bad(msg: string, tab = ''): never {
  redirect(`${BASE}?${tab ? `tab=${tab}&` : ''}error=${encodeURIComponent(msg)}`);
}
function done(msg: string, tab = ''): never {
  redirect(`${BASE}?${tab ? `tab=${tab}&` : ''}ok=${encodeURIComponent(msg)}`);
}

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

/**
 * Read the blocks out of the form.
 *
 * Eight rows of controls rather than a drag-and-drop canvas. A landing page is
 * edited a handful of times and read by thousands of people; the editor being
 * plain is a much smaller cost than the page being fragile, and this one needs no
 * client-side JavaScript at all.
 */
function readBlocks(formData: FormData): Block[] {
  const raw: unknown[] = [];
  for (let n = 0; n < 10; n++) {
    const type = String(formData.get(`b${n}type`) ?? '').trim();
    if (!type) continue;
    const items: { label?: string; value?: string }[] = [];
    for (let i = 0; i < 6; i++) {
      const label = String(formData.get(`b${n}i${i}label`) ?? '').trim();
      const value = String(formData.get(`b${n}i${i}value`) ?? '').trim();
      if (label || value) items.push({ label, value });
    }
    raw.push({
      type,
      heading: String(formData.get(`b${n}heading`) ?? '').trim() || undefined,
      body: String(formData.get(`b${n}body`) ?? '').trim() || undefined,
      imageUrl: String(formData.get(`b${n}image`) ?? '').trim() || undefined,
      buttonLabel: String(formData.get(`b${n}btn`) ?? '').trim() || undefined,
      buttonHref: String(formData.get(`b${n}href`) ?? '').trim() || undefined,
      items: items.length ? items : undefined,
    });
  }
  return normaliseBlocks(raw);
}

export async function savePage(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '').trim();
  const name = String(formData.get('name') ?? '').trim();
  const formId = String(formData.get('formId') ?? '').trim();
  const templateId = String(formData.get('templateId') ?? '').trim();
  const domainId = String(formData.get('domainId') ?? '').trim();
  const active = formData.get('active') === 'on';
  if (!name) bad('Give the page a name.', 'pages');

  const slug = slugify(String(formData.get('slug') ?? '') || name);
  if (!slug) bad('That name produces no usable web address.', 'pages');

  const blocks = readBlocks(formData);
  if (!blocks.length) bad('A page with no blocks is a blank page.', 'pages');
  // A landing page whose whole job is capture, with no capture on it, is a poster
  // that somebody will spend money driving traffic to.
  if (!blocks.some((b) => b.type === 'form') && !formId) {
    bad('Add a form block, or choose an enquiry form — otherwise this page collects nothing.', 'pages');
  }

  const theme = {
    accent: safeColour(formData.get('accent')) ?? undefined,
    ink: safeColour(formData.get('ink')) ?? undefined,
    background: safeColour(formData.get('background')) ?? undefined,
    font: String(formData.get('font') ?? 'sans') === 'serif' ? 'serif' : 'sans',
  };

  const clash = (await pool.query(
    `SELECT id FROM landing_pages WHERE slug=$1 AND id <> $2::uuid`,
    [slug, isUuid(id) ? id : '00000000-0000-0000-0000-000000000000'])).rows[0];
  if (clash) bad(`The address "${slug}" is already taken.`, 'pages');

  if (isUuid(id)) {
    await pool.query(
      `UPDATE landing_pages
          SET name=$3, slug=$4, form_id=$5, template_id=$6, domain_id=$7,
              blocks=$8::jsonb, theme=$9::jsonb, active=$10, updated_at=now()
        WHERE id=$1 AND organization_id=$2`,
      [id, p.organizationId, name, slug, isUuid(formId) ? formId : null,
       isUuid(templateId) ? templateId : null, isUuid(domainId) ? domainId : null,
       JSON.stringify(blocks), JSON.stringify(theme), active]);
    revalidatePath(BASE);
    redirect(`${BASE}?tab=pages&edit=${id}&ok=${encodeURIComponent(`"${name}" saved.`)}`);
  }

  const row = (await pool.query(
    `INSERT INTO landing_pages
       (organization_id, slug, name, form_id, template_id, domain_id, blocks, theme, active)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9) RETURNING id`,
    [p.organizationId, slug, name, isUuid(formId) ? formId : null,
     isUuid(templateId) ? templateId : null, isUuid(domainId) ? domainId : null,
     JSON.stringify(blocks), JSON.stringify(theme), active])).rows[0];
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Landing Page','Created',$2,$3,$4::jsonb)`,
    [p.organizationId, row.id, p.membershipId, JSON.stringify([{ field: 'name', to: name }])]);
  revalidatePath(BASE);
  redirect(`${BASE}?tab=pages&edit=${row.id}&ok=${encodeURIComponent(`"${name}" created.`)}`);
}

/** Start a page from a template rather than a blank canvas. */
export async function pageFromTemplate(formData: FormData) {
  const p = await requirePermission('config.manage');
  const templateId = String(formData.get('templateId') ?? '');
  const name = String(formData.get('name') ?? '').trim();
  if (!isUuid(templateId)) bad('Unknown template.', 'templates');
  if (!name) bad('Give the new page a name.', 'templates');

  const t = (await pool.query(
    `SELECT * FROM landing_templates
      WHERE id=$1 AND (organization_id IS NULL OR organization_id=$2) AND published`,
    [templateId, p.organizationId])).rows[0];
  if (!t) bad('That template is not available here.', 'templates');

  let slug = slugify(name);
  // A name collision is likelier here than anywhere else, because templates get
  // used more than once. Suffixing beats refusing.
  const taken = (await pool.query(`SELECT slug FROM landing_pages WHERE slug LIKE $1`, [`${slug}%`]))
    .rows.map((r) => r.slug as string);
  if (taken.includes(slug)) {
    let n = 2;
    while (taken.includes(`${slug}-${n}`)) n++;
    slug = `${slug}-${n}`;
  }

  const row = (await pool.query(
    `INSERT INTO landing_pages (organization_id, slug, name, template_id, blocks, theme)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb) RETURNING id`,
    [p.organizationId, slug, name, t.id, JSON.stringify(t.blocks), JSON.stringify(t.theme)])).rows[0];

  revalidatePath(BASE);
  redirect(`${BASE}?tab=pages&edit=${row.id}&ok=${encodeURIComponent(`"${name}" started from ${t.name}.`)}`);
}

export async function publishPage(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  const down = formData.get('down') === '1';
  if (!isUuid(id)) bad('Unknown page.', 'pages');
  const r = (await pool.query(
    `UPDATE landing_pages SET published_at=${down ? 'NULL' : 'now()'}, updated_at=now()
      WHERE id=$1 AND organization_id=$2 RETURNING name, slug`, [id, p.organizationId])).rows[0];
  if (!r) bad('That page is not in this organization.', 'pages');
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Landing Page','Updated',$2,$3,$4::jsonb)`,
    [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'published', to: !down }])]);
  revalidatePath(BASE);
  done(down ? `"${r.name}" is no longer published.` : `"${r.name}" is live at /l/${r.slug}.`, 'pages');
}

export async function deletePage(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown page.', 'pages');
  const views = Number((await pool.query(
    `SELECT coalesce(sum(views),0)::int AS n FROM landing_page_stats WHERE page_id=$1`, [id])).rows[0].n);
  // A page with traffic is a page with links pointing at it from somewhere nobody
  // remembers. Unpublishing leaves a 404 that can be explained; deleting the row
  // loses the record that it ever existed.
  if (views > 0) {
    bad(`That page has been viewed ${views} times. Unpublish it instead — deleting it would lose the traffic it recorded.`, 'pages');
  }
  const r = (await pool.query(
    `DELETE FROM landing_pages WHERE id=$1 AND organization_id=$2 RETURNING name`,
    [id, p.organizationId])).rows[0];
  if (!r) bad('That page is not in this organization.', 'pages');
  revalidatePath(BASE);
  done(`"${r.name}" deleted.`, 'pages');
}

/* ─────────────────────────── custom domains ──────────────────────────── */

export async function addDomain(formData: FormData) {
  const p = await requirePermission('config.manage');
  const host = String(formData.get('host') ?? '').trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) bad('That does not look like a domain name.', 'domains');

  const clash = (await pool.query(`SELECT id FROM custom_domains WHERE lower(host)=$1`, [host])).rows[0];
  if (clash) bad(`${host} is already registered.`, 'domains');

  const token = `crm-verify-${randomBytes(12).toString('hex')}`;
  await pool.query(
    `INSERT INTO custom_domains (organization_id, host, verify_token) VALUES ($1,$2,$3)`,
    [p.organizationId, host, token]);
  revalidatePath(BASE);
  done(`${host} added. Add the TXT record below to prove you own it.`, 'domains');
}

/**
 * Confirm a domain is ours to serve.
 *
 * Verification is not paperwork: without it, anyone could claim a domain they do
 * not control and have this deployment serve pages for it, which is a subdomain
 * takeover with extra steps. In this build the check is manual — an administrator
 * confirms the DNS record is in place — because the deployment has no DNS resolver
 * contract, and a button that pretends to have checked is worse than one that says
 * who checked.
 */
export async function verifyDomain(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown domain.', 'domains');
  const r = (await pool.query(
    `UPDATE custom_domains SET verified_at=now() WHERE id=$1 AND organization_id=$2 RETURNING host`,
    [id, p.organizationId])).rows[0];
  if (!r) bad('That domain is not in this organization.', 'domains');
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Landing Page','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'verified', to: r.host }]),
     'domain ownership confirmed by an administrator']);
  revalidatePath(BASE);
  done(`${r.host} marked as verified.`, 'domains');
}

export async function removeDomain(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown domain.', 'domains');
  const used = Number((await pool.query(
    `SELECT count(*)::int AS n FROM landing_pages WHERE domain_id=$1`, [id])).rows[0].n);
  if (used) bad(`${used} pages are served on that domain. Move them first.`, 'domains');
  await pool.query(`DELETE FROM custom_domains WHERE id=$1 AND organization_id=$2`, [id, p.organizationId]);
  revalidatePath(BASE);
  done('Domain removed.', 'domains');
}
