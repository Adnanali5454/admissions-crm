'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';

/**
 * Templates.
 *
 * Add-only was the wrong shape: a template's whole working life is being edited,
 * submitted for approval and eventually retired. An insert that silently did nothing
 * on a duplicate key was also reporting success for a save that never happened.
 */

const CHANNELS = ['email', 'sms', 'whatsapp'];
const APPROVAL = ['local', 'pending', 'approved', 'rejected'];

function bad(msg: string, channel?: string): never {
  redirect(`/admin/templates?${channel ? `channel=${channel}&` : ''}error=${encodeURIComponent(msg)}`);
}

export async function updateTemplate(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown template.');

  const before = (await pool.query(
    `SELECT * FROM templates WHERE id=$1 AND organization_id=$2`, [id, p.organizationId])).rows[0];
  if (!before) bad('That template is not in this organization.');

  const name = String(formData.get('name') ?? '').trim() || before.name;
  const subject = String(formData.get('subject') ?? '').trim() || null;
  const body = String(formData.get('body') ?? '').trim();
  const approvalStatus = String(formData.get('approvalStatus') ?? before.approval_status);
  const dltTemplateId = String(formData.get('dltTemplateId') ?? '').trim() || null;
  const active = formData.get('active') === 'on';

  if (!body) bad('A template needs a body.', before.channel);
  if (!APPROVAL.includes(approvalStatus)) bad('Unknown approval status.', before.channel);

  // Variables are named, never positional. A body referencing a name the template does
  // not declare would render as a literal {{…}} in front of an applicant.
  const declared = new Set(((before.variables ?? []) as { name: string }[]).map((v) => v.name));
  const referenced = [...body.matchAll(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g)].map((m) => m[1]);
  const undeclared = [...new Set(referenced)].filter((r) => !declared.has(r));
  if (undeclared.length) {
    bad(`The body uses variables this template does not declare: ${undeclared.join(', ')}.`, before.channel);
  }

  await pool.query(
    `UPDATE templates SET name=$3, subject=$4, body=$5, approval_status=$6, dlt_template_id=$7, active=$8
      WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId, name, subject, body, approvalStatus, dltTemplateId, active]);

  const changed: unknown[] = [];
  for (const [field, from, to] of [
    ['name', before.name, name], ['subject', before.subject, subject],
    ['body', before.body, body], ['approval_status', before.approval_status, approvalStatus],
    ['dlt_template_id', before.dlt_template_id, dltTemplateId], ['active', before.active, active],
  ] as [string, unknown, unknown][]) if (String(from) !== String(to)) changed.push({ field, from, to });

  if (changed.length) {
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
       VALUES ($1,'Template','Updated',$2,$3,$4::jsonb)`,
      [p.organizationId, id, p.membershipId, JSON.stringify(changed)]);
  }
  revalidatePath('/admin/templates');
}
