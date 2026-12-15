'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireLeadAccess } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { credentialsFor } from '@/lib/integrations/store';
import { toS3Config, objectKey, putObject } from '@/lib/storage/s3';

/**
 * Uploading a document against a lead.
 *
 * The attachments tab listed files, promised that every access was logged, and
 * offered no way to add one or open one — the object-storage provider was
 * configurable and used by nothing.
 *
 * The bytes go through this server rather than straight from the browser. A
 * presigned PUT handed to the page would let anyone holding it write any object
 * for as long as it lived, and the limits below — size, type, which lead — would
 * become suggestions enforced by a form.
 */

/** Twenty-five megabytes. A mark sheet is a scan, not a video. */
const MAX_BYTES = 25 * 1024 * 1024;

/**
 * What a CRM has any business accepting.
 *
 * An allow-list, not a block-list: the interesting question is not "is this
 * dangerous" but "is this a document somebody needs on an admissions record",
 * and the answer is a short list.
 */
const ALLOWED: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
};

export async function uploadAttachment(formData: FormData) {
  const leadId = String(formData.get('leadId') ?? '');
  const { p } = await requireLeadAccess('lead.edit', leadId);
  const documentType = String(formData.get('documentType') ?? '').trim() || null;
  const file = formData.get('file');

  const back = `/leads/${leadId}?tab=attachments`;
  const fail = (msg: string): never => redirect(`${back}&error=${encodeURIComponent(msg)}`);

  if (!(file instanceof File) || file.size === 0) fail('Choose a file to upload.');
  const f = file as File;
  if (f.size > MAX_BYTES) {
    fail(`That file is ${Math.round(f.size / 1024 / 1024)} MB. The limit is ${MAX_BYTES / 1024 / 1024} MB.`);
  }
  const contentType = (f.type || '').toLowerCase();
  if (!ALLOWED[contentType]) {
    fail(`${contentType || 'That file type'} is not accepted. Upload a PDF, an image, or an Office document.`);
  }

  // Storage is an integration like any other: if it is not connected, say so and
  // name the screen that connects it rather than failing with a stack trace.
  const creds = await credentialsFor(p.organizationId, 'storage_s3');
  const cfg = creds ? toS3Config(creds.all) : null;
  if (!cfg) {
    fail('Object storage is not connected yet. An administrator can set it up under Integrations.');
  }

  const key = objectKey(p.organizationId, leadId, f.name);
  try {
    await putObject(cfg!, key, Buffer.from(await f.arrayBuffer()), contentType);
  } catch (e) {
    fail((e as Error).message.slice(0, 300));
  }

  const row = (await pool.query(
    `INSERT INTO attachments
       (organization_id, lead_id, kind, document_type, file_name, content_type, byte_size, storage_key, uploaded_by_id)
     VALUES ($1,$2,'document',$3,$4,$5,$6,$7,$8) RETURNING id`,
    [p.organizationId, leadId, documentType, f.name.slice(0, 200), contentType, f.size, key, p.membershipId],
  )).rows[0];

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Lead','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, leadId, p.membershipId,
      JSON.stringify([{ field: 'attachment', to: f.name }]),
      `Uploaded ${documentType ?? 'a document'} (${row.id})`]);

  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({
    organizationId: p.organizationId, leadId, type: 'note_added', actorId: p.membershipId,
    body: `Uploaded ${documentType ? `${documentType}: ` : ''}${f.name}`,
  });

  revalidatePath(back);
  redirect(`${back}&ok=${encodeURIComponent(`${f.name} uploaded.`)}`);
}

/**
 * Removing one.
 *
 * The database row goes and the object stays. A deletion that also erased the
 * bytes would make the access log describe a file nobody can produce, and on an
 * admissions record the question "who saw this document" outlives the document.
 */
export async function deleteAttachment(formData: FormData) {
  const leadId = String(formData.get('leadId') ?? '');
  const id = String(formData.get('id') ?? '');
  const { p } = await requireLeadAccess('lead.edit', leadId);
  const back = `/leads/${leadId}?tab=attachments`;

  const row = (await pool.query(
    `DELETE FROM attachments WHERE id=$1 AND organization_id=$2 AND lead_id=$3 RETURNING file_name`,
    [id, p.organizationId, leadId])).rows[0];
  if (!row) redirect(`${back}&error=${encodeURIComponent('That file is already gone.')}`);

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Lead','Deleted',$2,$3,'[]'::jsonb,$4)`,
    [p.organizationId, leadId, p.membershipId, `Removed the attachment ${row.file_name}`]);

  revalidatePath(back);
  redirect(`${back}&ok=${encodeURIComponent(`${row.file_name} removed.`)}`);
}
