'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';

/**
 * Channels, sources and mediums.
 *
 * Combinations could be added but the three vocabularies they combine could not, so a
 * new source meant a database client. Attribution that cannot be extended gets worked
 * around — leads get filed under "Other" and the reporting stops meaning anything.
 */

type Kind = 'channels' | 'sources' | 'mediums';
const KINDS: Kind[] = ['channels', 'sources', 'mediums'];

function bad(msg: string): never {
  redirect('/admin/channels?error=' + encodeURIComponent(msg));
}

export async function addAttributionTerm(formData: FormData) {
  const p = await requirePermission('config.manage');
  const kind = String(formData.get('kind') ?? '') as Kind;
  const name = String(formData.get('name') ?? '').trim();
  if (!KINDS.includes(kind)) bad('Unknown attribution type.');
  if (!name) bad('A name is required.');

  const key = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  if (!key) bad('That name does not produce a usable key — use some letters or numbers.');

  // A global term with the same key would make two rows indistinguishable in reports.
  const clash = await pool.query(
    `SELECT 1 FROM ${kind} WHERE key=$1 AND (organization_id=$2 OR organization_id IS NULL)`,
    [key, p.organizationId]);
  if (clash.rowCount) bad(`A ${kind.slice(0, -1)} with the key "${key}" already exists.`);

  const row = (await pool.query(
    `INSERT INTO ${kind} (organization_id, name, key) VALUES ($1,$2,$3) RETURNING id`,
    [p.organizationId, name, key])).rows[0];

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Attribution','Created',$2,$3,$4::jsonb)`,
    [p.organizationId, row.id, p.membershipId,
      JSON.stringify([{ field: kind.slice(0, -1), from: null, to: name }])]);

  revalidatePath('/admin/channels');
}

export async function toggleAttributionTerm(formData: FormData) {
  const p = await requirePermission('config.manage');
  const kind = String(formData.get('kind') ?? '') as Kind;
  const id = String(formData.get('id') ?? '');
  if (!KINDS.includes(kind)) bad('Unknown attribution type.');
  if (!isUuid(id)) bad('Unknown term.');

  // Global terms are shared across tenants and are not this organization's to retire.
  const row = (await pool.query(
    `UPDATE ${kind} SET active = NOT active WHERE id=$1 AND organization_id=$2 RETURNING name, active`,
    [id, p.organizationId])).rows[0];
  if (!row) bad('That term is global or belongs to another organization, so it cannot be changed here.');

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Attribution','Updated',$2,$3,$4::jsonb)`,
    [p.organizationId, id, p.membershipId,
      JSON.stringify([{ field: 'active', from: !row.active, to: row.active }])]);

  revalidatePath('/admin/channels');
}
