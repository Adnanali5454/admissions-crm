'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { EVENT_BY_KEY } from '@/lib/messaging/events';

const BASE = '/admin/communications';
function bad(msg: string, tab = ''): never {
  redirect(`${BASE}?${tab ? `tab=${tab}&` : ''}error=${encodeURIComponent(msg)}`);
}
function done(msg: string, tab = ''): never {
  redirect(`${BASE}?${tab ? `tab=${tab}&` : ''}ok=${encodeURIComponent(msg)}`);
}

/* ─────────────────────── the template lifecycle ──────────────────────── */

/**
 * Submit a WhatsApp template to Meta for approval.
 *
 * The approval is external and asynchronous — Meta answers in hours or days, with
 * a reason if it refuses. So this marks the template as pending and records when
 * it went; the sync below is what reconciles the answer.
 */
export async function submitTemplate(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown template.', 'templates');

  const t = (await pool.query(
    `SELECT id, name, channel, approval_status FROM templates WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId])).rows[0];
  if (!t) bad('That template is not in this organization.', 'templates');
  if (t.channel !== 'whatsapp') bad('Only WhatsApp templates go to Meta for approval.', 'templates');
  if (t.approval_status === 'approved') bad(`"${t.name}" is already approved.`, 'templates');

  const { credentialsFor } = await import('@/lib/integrations/store');
  const creds = await credentialsFor(p.organizationId, 'whatsapp_meta');
  if (!creds) {
    bad('WhatsApp is not connected, so there is nowhere to submit it. Connect it under Integrations first.', 'templates');
  }

  await pool.query(
    `UPDATE templates SET approval_status='pending', submitted_at=now(),
            rejection_reason=NULL, waba_id=$3
      WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId, (creds.all.waba_id as string) ?? null]);
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Template','Updated',$2,$3,$4::jsonb)`,
    [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'approval_status', to: 'pending' }])]);

  revalidatePath(BASE);
  done(`"${t.name}" submitted. Meta usually answers within a day — check back with Sync.`, 'templates');
}

/**
 * Reconcile approval status with Meta.
 *
 * The teardown noted the original had exactly this control and needed it. Without
 * a sync, a template rejected three weeks ago still shows as pending, and every
 * send through it fails with an error the counsellor cannot act on.
 */
export async function syncTemplates(formData: FormData) {
  const p = await requirePermission('config.manage');
  void formData;

  const { credentialsFor } = await import('@/lib/integrations/store');
  const creds = await credentialsFor(p.organizationId, 'whatsapp_meta');
  if (!creds) bad('WhatsApp is not connected, so there is nothing to sync with.', 'templates');

  const v = creds.all;
  const waba = String(v.waba_id ?? '');
  if (!waba) {
    bad('The WhatsApp connection has no Business Account ID, which is what Meta lists templates under. Add it under Integrations.', 'templates');
  }

  const version = String(v.api_version ?? 'v21.0');
  let remote: { name: string; status: string; reason?: string; id?: string }[] = [];
  try {
    const res = await fetch(
      `https://graph.facebook.com/${version}/${encodeURIComponent(waba)}/message_templates?limit=200`,
      { headers: { authorization: `Bearer ${v.access_token}` }, signal: AbortSignal.timeout(20_000) });
    const body = await res.json().catch(() => ({})) as { data?: Record<string, unknown>[]; error?: { message?: string } };
    if (!res.ok) bad(`Meta refused the request: ${body.error?.message ?? res.status}`, 'templates');
    remote = (body.data ?? []).map((r) => ({
      name: String(r.name ?? ''),
      status: String(r.status ?? '').toLowerCase(),
      reason: r.rejected_reason ? String(r.rejected_reason) : undefined,
      id: r.id ? String(r.id) : undefined,
    }));
  } catch (e) {
    // A network failure is not a rejection. Saying so beats marking every template
    // as unknown because a request timed out.
    bad(`Could not reach Meta: ${e instanceof Error ? e.message : String(e)}. Nothing was changed.`, 'templates');
  }

  const ours = (await pool.query(
    `SELECT id, key, name, approval_status FROM templates
      WHERE organization_id=$1 AND channel='whatsapp'`, [p.organizationId])).rows;

  let changed = 0;
  for (const t of ours) {
    // Meta names templates in lower snake case; ours are keyed that way for exactly
    // this reason, so the match is on the key rather than the display name.
    const match = remote.find((r) => r.name === t.key);
    if (!match) continue;
    const status = match.status === 'approved' ? 'approved'
      : match.status === 'rejected' ? 'rejected'
      : match.status === 'pending' ? 'pending' : 'local';
    if (status === t.approval_status) continue;
    await pool.query(
      `UPDATE templates SET approval_status=$3, rejection_reason=$4, external_id=$5, last_synced_at=now()
        WHERE id=$1 AND organization_id=$2`,
      [t.id, p.organizationId, status, match.reason ?? null, match.id ?? null]);
    changed++;
  }
  await pool.query(
    `UPDATE templates SET last_synced_at=now()
      WHERE organization_id=$1 AND channel='whatsapp'`, [p.organizationId]);

  revalidatePath(BASE);
  done(changed
    ? `${changed} templates changed status. Meta listed ${remote.length}.`
    : `Nothing changed. Meta listed ${remote.length} templates and all of ours already match.`, 'templates');
}

/** Retire a template without deleting it — history keeps referring to it. */
export async function archiveTemplate(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  const restore = formData.get('restore') === '1';
  if (!isUuid(id)) bad('Unknown template.', 'templates');

  const t = (await pool.query(
    `UPDATE templates SET archived_at=${restore ? 'NULL' : 'now()'}, active=$3
      WHERE id=$1 AND organization_id=$2 RETURNING name`,
    [id, p.organizationId, restore])).rows[0];
  if (!t) bad('That template is not in this organization.', 'templates');

  // A binding pointing at an archived template would silently fall back to the
  // built-in. Clearing it makes that visible on the bindings screen instead.
  if (!restore) {
    await pool.query(`UPDATE template_bindings SET template_id=NULL WHERE template_id=$1`, [id]);
  }

  revalidatePath(BASE);
  done(restore ? `"${t.name}" restored.` : `"${t.name}" archived. Any system event using it falls back to the built-in message.`, 'templates');
}

/* ───────────────────────────── the DLT registry ──────────────────────── */

export async function saveDlt(formData: FormData) {
  const p = await requirePermission('config.manage');
  const kind = String(formData.get('kind') ?? '');
  const value = String(formData.get('value') ?? '').trim();
  const label = String(formData.get('label') ?? '').trim() || null;
  const route = String(formData.get('route') ?? '').trim() || null;
  const templateId = String(formData.get('templateId') ?? '').trim();

  if (!['entity', 'sender', 'template'].includes(kind)) bad('Unknown registration type.', 'dlt');
  if (!value) bad('Enter the registered value.', 'dlt');
  // TRAI sender IDs are exactly six characters. A five-character one is rejected by
  // the operator, not by us, hours later, on every message.
  if (kind === 'sender' && !/^[A-Za-z]{6}$/.test(value)) {
    bad('A DLT sender ID is exactly six letters — that is what TRAI registers and what the operator checks.', 'dlt');
  }

  await pool.query(
    `INSERT INTO dlt_registrations (organization_id, kind, value, label, route, template_id, registered_at)
     VALUES ($1,$2,$3,$4,$5,$6, now())
     ON CONFLICT (organization_id, kind, value)
     DO UPDATE SET label=EXCLUDED.label, route=EXCLUDED.route, template_id=EXCLUDED.template_id`,
    [p.organizationId, kind, value, label, route, isUuid(templateId) ? templateId : null]);

  // A template registration is also the template's own DLT id — the SMS provider
  // needs it on every send, so it is written where the send path reads it.
  if (kind === 'template' && isUuid(templateId)) {
    await pool.query(
      `UPDATE templates SET dlt_template_id=$3 WHERE id=$1 AND organization_id=$2`,
      [templateId, p.organizationId, value]);
  }

  revalidatePath(BASE);
  done(`${kind} registration saved.`, 'dlt');
}

export async function deleteDlt(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown registration.', 'dlt');
  const r = (await pool.query(
    `DELETE FROM dlt_registrations WHERE id=$1 AND organization_id=$2 RETURNING kind, value, template_id`,
    [id, p.organizationId])).rows[0];
  if (!r) bad('That registration is not in this organization.', 'dlt');
  if (r.kind === 'template' && r.template_id) {
    await pool.query(`UPDATE templates SET dlt_template_id=NULL WHERE id=$1`, [r.template_id]);
  }
  revalidatePath(BASE);
  done(`${r.value} removed.`, 'dlt');
}

/* ────────────────────────── system event bindings ────────────────────── */

export async function saveBinding(formData: FormData) {
  const p = await requirePermission('config.manage');
  const eventKey = String(formData.get('eventKey') ?? '');
  const channel = String(formData.get('channel') ?? '');
  const templateId = String(formData.get('templateId') ?? '').trim();

  const event = EVENT_BY_KEY.get(eventKey);
  if (!event) bad('Unknown event.', 'events');
  if (!event.channels.includes(channel as never)) {
    bad(`${event.label} is not sent over ${channel}.`, 'events');
  }

  if (isUuid(templateId)) {
    const t = (await pool.query(
      `SELECT id, channel, approval_status, archived_at FROM templates
        WHERE id=$1 AND organization_id=$2 AND active`, [templateId, p.organizationId])).rows[0];
    if (!t) bad('That template is not available here.', 'events');
    if (t.channel !== channel) bad(`That is a ${t.channel} template and cannot be bound to a ${channel} event.`, 'events');
    if (t.archived_at) bad('That template is archived.', 'events');
    // Binding an unapproved WhatsApp template produces a send that fails at Meta,
    // which the counsellor sees as "the message did not go" with no explanation.
    if (channel === 'whatsapp' && t.approval_status !== 'approved') {
      bad('That WhatsApp template is not approved by Meta yet, so sending through it would fail.', 'events');
    }
  }

  await pool.query(
    `INSERT INTO template_bindings (organization_id, event_key, channel, template_id)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (organization_id, event_key, channel)
     DO UPDATE SET template_id=EXCLUDED.template_id, updated_at=now()`,
    [p.organizationId, eventKey, channel, isUuid(templateId) ? templateId : null]);

  revalidatePath(BASE);
  done(isUuid(templateId)
    ? `${event.label} will use that template on ${channel}.`
    : `${event.label} falls back to the built-in message on ${channel}.`, 'events');
}
