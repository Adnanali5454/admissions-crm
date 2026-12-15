'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';

import { KINDS } from './constants';

const BASE = '/admin/printables';

function bad(msg: string): never {
  redirect(`${BASE}?error=${encodeURIComponent(msg)}`);
}

/**
 * Save a document template.
 *
 * The body is stored as written and sanitised at render time rather than on save,
 * so an administrator's markup is never silently rewritten under them — they see
 * exactly what they typed when they come back to edit it, and the sanitiser runs
 * where it matters, between the stored text and the browser.
 */
export async function savePrintable(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '').trim();
  const name = String(formData.get('name') ?? '').trim();
  const key = String(formData.get('key') ?? '').trim().toLowerCase();
  const kind = String(formData.get('kind') ?? 'custom');
  const description = String(formData.get('description') ?? '').trim() || null;
  const body = String(formData.get('body') ?? '');
  const header = String(formData.get('header') ?? '').trim() || null;
  const footer = String(formData.get('footer') ?? '').trim() || null;
  const pageSize = String(formData.get('pageSize') ?? 'a4') === 'letter' ? 'letter' : 'a4';
  const active = formData.get('active') === 'on';

  if (!name) bad('Give the template a name.');
  if (!(KINDS as readonly string[]).includes(kind)) bad('Unknown document type.');
  if (!body.trim()) bad('A template with an empty body would print a blank page.');
  if (!/^[a-z][a-z0-9_]{0,47}$/.test(key)) {
    bad('A key is lowercase letters, digits and underscores, starting with a letter.');
  }

  const clash = (await pool.query(
    `SELECT id FROM printable_templates
      WHERE organization_id=$1 AND key=$2 AND id <> $3::uuid`,
    [p.organizationId, key, isUuid(id) ? id : '00000000-0000-0000-0000-000000000000'])).rows[0];
  if (clash) bad(`There is already a template with the key "${key}".`);

  if (isUuid(id)) {
    const before = (await pool.query(
      `SELECT name, active FROM printable_templates WHERE id=$1 AND organization_id=$2`,
      [id, p.organizationId])).rows[0];
    if (!before) bad('That template is not in this organization.');
    await pool.query(
      `UPDATE printable_templates
          SET name=$3, key=$4, kind=$5, description=$6, body=$7, header=$8, footer=$9,
              page_size=$10, active=$11, updated_at=now()
        WHERE id=$1 AND organization_id=$2`,
      [id, p.organizationId, name, key, kind, description, body, header, footer, pageSize, active]);
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
       VALUES ($1,'Printable Template','Updated',$2,$3,$4::jsonb)`,
      [p.organizationId, id, p.membershipId,
       JSON.stringify([{ field: 'name', from: before.name, to: name },
                       { field: 'active', from: before.active, to: active }])]);
    revalidatePath(BASE);
    redirect(`${BASE}?ok=${encodeURIComponent(`"${name}" saved.`)}`);
  }

  const row = (await pool.query(
    `INSERT INTO printable_templates
       (organization_id, key, name, kind, description, body, header, footer, page_size, active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [p.organizationId, key, name, kind, description, body, header, footer, pageSize, active])).rows[0];
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Printable Template','Created',$2,$3,$4::jsonb)`,
    [p.organizationId, row.id, p.membershipId, JSON.stringify([{ field: 'name', to: name }])]);

  revalidatePath(BASE);
  redirect(`${BASE}?ok=${encodeURIComponent(`"${name}" created.`)}`);
}

/**
 * Retire a template rather than delete it.
 *
 * Issued documents reference their template, and an offer letter whose template
 * has vanished is an offer letter nobody can explain. Retiring takes it out of
 * every picker and leaves the history intact.
 */
export async function retirePrintable(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown template.');
  const r = (await pool.query(
    `UPDATE printable_templates SET active = NOT active, updated_at=now()
      WHERE id=$1 AND organization_id=$2 RETURNING name, active`,
    [id, p.organizationId])).rows[0];
  if (!r) bad('That template is not in this organization.');
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Printable Template','Updated',$2,$3,$4::jsonb)`,
    [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'active', to: r.active }])]);
  revalidatePath(BASE);
  redirect(`${BASE}?ok=${encodeURIComponent(`"${r.name}" is now ${r.active ? 'in use' : 'retired'}.`)}`);
}
