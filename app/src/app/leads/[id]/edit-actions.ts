'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireLeadAccess } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { validateFieldValue } from '@/lib/fields/validate';
import { phoneProblem, emailProblem, nameProblem } from '@/lib/leads/contact-validation';

/**
 * Editing a lead from its own record.
 *
 * This was the largest hole in the product: the screen a counsellor lives in was
 * entirely read-only, so correcting a misspelt name or adding a captured detail meant
 * going somewhere else or asking an engineer.
 *
 * Two rules the field registry already expresses and this enforces:
 * write-once fields cannot be changed after they hold a value, and a field is stored
 * under its immutable field ID, never its label or key — labels change, storage must not.
 */

interface FieldDef {
  id: string; key: string; label: string; type: string; active: boolean;
  validation: Record<string, unknown>; pii_class: string;
}

function bad(leadId: string, msg: string): never {
  redirect(`/leads/${leadId}?tab=overview&error=${encodeURIComponent(msg)}`);
}

/** Core columns live on the lead row; everything else lives in `data`. */
const CORE = new Set(['first_name', 'last_name', 'email', 'phone', 'alternate_phone', 'state_code', 'country_code']);

export async function updateLeadFields(formData: FormData) {
  const leadId = String(formData.get('leadId') ?? '');
  const { p } = await requireLeadAccess('lead.edit', leadId);
  const groupId = String(formData.get('groupId') ?? '');

  const before = (await pool.query(
    `SELECT first_name, last_name, email, phone, alternate_phone, state_code, country_code, data
       FROM leads WHERE id=$1 AND organization_id=$2`, [leadId, p.organizationId])).rows[0];
  if (!before) bad(leadId, 'That lead no longer exists.');

  const fields = (await pool.query(
    `SELECT id, key, label, type, active, validation, pii_class FROM fields
      WHERE organization_id=$1 AND active = true`, [p.organizationId])).rows as FieldDef[];
  const byId = new Map(fields.map((f) => [f.id, f]));

  const data: Record<string, unknown> = { ...((before.data ?? {}) as Record<string, unknown>) };
  const core: Record<string, string | null> = {};
  const changes: { field: string; from: unknown; to: unknown }[] = [];

  for (const [name, raw] of formData.entries()) {
    if (typeof raw !== 'string') continue;
    const value = raw.trim();

    if (name.startsWith('core.')) {
      const col = name.slice(5);
      if (!CORE.has(col)) continue;
      const was = (before[col] ?? null) as string | null;
      const next = value || null;
      if (was !== next) {
        // Only what changed is judged, so a value saved before these rules existed does
        // not stop anyone correcting a different field on the same lead.
        if ((col === 'phone' || col === 'first_name') && !next) {
          bad(leadId, `${col === 'phone' ? 'Phone' : 'First name'} is required.`);
        }
        const problem = col === 'phone' || col === 'alternate_phone' ? phoneProblem(next)
          : col === 'email' ? emailProblem(next)
          : col === 'first_name' ? nameProblem(next, 'First name')
          : col === 'last_name' ? nameProblem(next, 'Last name') : null;
        if (problem) bad(leadId, problem); core[col] = next; changes.push({ field: col, from: was, to: next }); }
      continue;
    }

    if (!name.startsWith('field.')) continue;
    const fieldId = name.slice(6);
    const def = byId.get(fieldId);
    if (!def) continue;

    // A multiselect arrives as one entry per ticked box. Handled below, in one pass
    // over the whole set, because this loop sees them one at a time and the last one
    // would otherwise overwrite the rest.
    if (def.type === 'multiselect') continue;

    const was = data[fieldId];
    const wasFilled = was !== undefined && was !== null && String(was) !== '';

    // Write-once: the registry's oneTimeEdit flag means exactly that, and the server is
    // where it has to hold — a disabled input is a suggestion, not a control.
    if ((def.validation as { oneTimeEdit?: boolean })?.oneTimeEdit && wasFilled && String(was) !== value) {
      bad(leadId, `"${def.label}" can only be set once and already has a value.`);
    }

    // The rules live in one module, shared with the public enquiry form and the
    // importer. A value the CRM rejects and a web form accepts is how bad data gets in.
    const problem = validateFieldValue(def, value);
    if (problem) bad(leadId, problem);

    const next = def.type === 'boolean' ? value === 'on' : value;
    const normalisedWas = was === undefined ? '' : was === null ? '' : was;
    const normalisedNext = next === '' ? '' : next;
    if (String(normalisedWas) !== String(normalisedNext)) {
      changes.push({ field: def.label, from: normalisedWas === '' ? null : normalisedWas, to: normalisedNext === '' ? null : normalisedNext });
      if (normalisedNext === '') delete data[fieldId]; else data[fieldId] = next;
    }
  }

  // A checkbox that was unticked sends nothing, so booleans and multiselects in this
  // group are resolved against the group's own field list rather than against what
  // arrived — otherwise clearing the last choice looks to the server like an absent
  // field and silently keeps the old value.
  if (groupId) {
    const groupFields = (await pool.query(
      `SELECT id, key, label, type, validation, pii_class, active FROM fields
        WHERE organization_id=$1 AND active = true AND coalesce(group_id::text,'none')=$2
          AND type IN ('boolean','multiselect')`,
      [p.organizationId, groupId])).rows as FieldDef[];
    for (const f of groupFields) {
      if (f.type === 'boolean') {
        if (formData.get(`field.${f.id}`) === null && data[f.id] === true) {
          changes.push({ field: f.label, from: true, to: false });
          data[f.id] = false;
        }
        continue;
      }
      const picked = formData.getAll(`field.${f.id}`)
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim()).filter(Boolean);
      const problem = picked.length ? validateFieldValue(f, picked.join(',')) : null;
      if (problem) bad(leadId, problem);
      const wasList = Array.isArray(data[f.id]) ? (data[f.id] as unknown[]).map(String)
        : data[f.id] ? String(data[f.id]).split(',').map((x) => x.trim()).filter(Boolean) : [];
      if (wasList.join(',') !== picked.join(',')) {
        changes.push({ field: f.label, from: wasList.length ? wasList.join(', ') : null, to: picked.length ? picked.join(', ') : null });
        if (picked.length) data[f.id] = picked; else delete data[f.id];
      }
    }
  }

  if (!changes.length) {
    redirect(`/leads/${leadId}?tab=overview&ok=${encodeURIComponent('Nothing changed.')}`);
  }

  const sets: string[] = ['data = $3::jsonb', 'updated_at = now()'];
  const params: unknown[] = [leadId, p.organizationId, JSON.stringify(data)];
  for (const [col, val] of Object.entries(core)) {
    params.push(val);
    sets.push(`${col} = $${params.length}`);
  }
  await pool.query(
    `UPDATE leads SET ${sets.join(', ')} WHERE id = $1 AND organization_id = $2`, params);

  // The timeline is the record of what happened to a lead; a field edit belongs on it.
  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({
    organizationId: p.organizationId, leadId, type: 'field_updated', actorId: p.membershipId,
    body: changes.map((c) => `${c.field}: ${c.from ?? '—'} → ${c.to ?? '—'}`).join('; ').slice(0, 500),
    payload: { changes },
  });
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Lead','Updated',$2,$3,$4::jsonb)`,
    [p.organizationId, leadId, p.membershipId, JSON.stringify(changes)]);

  // An edit can change what an automation would decide, so give the rules a chance.
  const { dispatch } = await import('@/lib/automation/ports');
  await dispatch({ trigger: 'lead_updated', organizationId: p.organizationId, leadId });

  revalidatePath(`/leads/${leadId}`);
  revalidatePath('/leads');
  redirect(`/leads/${leadId}?tab=overview&ok=${encodeURIComponent(`Saved ${changes.length} change${changes.length === 1 ? '' : 's'}.`)}`);
}
