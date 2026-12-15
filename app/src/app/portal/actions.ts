'use server';

import { redirect } from 'next/navigation';
import { pool } from '@/db/client';
import {
  findApplicant, issueOtp, verifyOtp, startPortalSession, endPortalSession, portalPrincipal,
} from '@/lib/portal/session';

/**
 * Ask for a code.
 *
 * The answer is the same whether or not the address exists. That is the whole
 * point: a sign-in page that says "no account found" is a page that will tell
 * anyone whether a given person applied here, which for an admissions portal is a
 * genuinely sensitive fact.
 */
export async function requestCode(formData: FormData) {
  const contact = String(formData.get('contact') ?? '').trim();
  const generic = `/portal?sent=1&c=${encodeURIComponent(contact)}`;
  if (!contact) redirect('/portal?err=' + encodeURIComponent('Enter the email address or phone number you applied with.'));

  const lead = await findApplicant(contact);
  if (!lead) redirect(generic);

  const issued = await issueOtp(lead);
  // A rate-limited request also answers the same way. Saying "too many attempts"
  // confirms the address exists just as clearly as saying "sent".
  if (!issued) redirect(generic);

  const { sendMessage } = await import('@/lib/messaging/outbound');
  await sendMessage({
    organizationId: lead.organizationId,
    leadId: lead.id,
    channel: issued.channel === 'email' ? 'email' : 'sms',
    subject: 'Your sign-in code',
    body: `Your code is ${issued.code}. It expires in ten minutes. If you did not ask for it, ignore this message.`,
    actorId: null,
    actorKind: 'system',
    // A sign-in code is a response to something the person just did, so the daily
    // contact cap does not apply — a cap that locks somebody out of their own
    // application is a cap protecting nobody.
    override: true,
    reason: 'portal sign-in code',
  });

  redirect(generic);
}

export async function signIn(formData: FormData) {
  const contact = String(formData.get('contact') ?? '').trim();
  const code = String(formData.get('code') ?? '').trim();
  const back = (msg: string) =>
    `/portal?sent=1&c=${encodeURIComponent(contact)}&err=${encodeURIComponent(msg)}`;

  const lead = await findApplicant(contact);
  // Same wording as a wrong code, for the same reason as above.
  if (!lead) redirect(back('That code is not right. Check it and try again.'));

  const r = await verifyOtp(lead.id, code);
  if (!r.ok) {
    redirect(back({
      no_code: 'Ask for a new code — the last one has already been used.',
      expired: 'That code has expired. Ask for a new one.',
      wrong: 'That code is not right. Check it and try again.',
      too_many: 'Too many attempts. Ask for a new code.',
    }[r.reason]));
  }

  await startPortalSession(lead);
  redirect('/portal');
}

export async function signOut() {
  await endPortalSession();
  redirect('/portal');
}

/**
 * An applicant editing a field that was unlocked for them.
 *
 * Only the fields named in `unlocked_fields` may be written, and each one is
 * locked again as soon as it is saved — a re-open is for one correction, not a
 * permanent hole in a submitted application.
 */
export async function updateUnlockedField(formData: FormData) {
  const me = await portalPrincipal();
  if (!me) redirect('/portal');
  const applicationId = String(formData.get('applicationId') ?? '');
  const fieldId = String(formData.get('fieldId') ?? '');
  const value = String(formData.get('value') ?? '');

  const app = (await pool.query(
    `SELECT id, unlocked_fields, data FROM applications
      WHERE id=$1 AND lead_id=$2 AND organization_id=$3`,
    [applicationId, me.leadId, me.organizationId])).rows[0];
  if (!app) redirect('/portal');

  const unlocked = (app.unlocked_fields ?? []) as string[];
  if (!unlocked.includes(fieldId)) {
    redirect(`/portal?err=${encodeURIComponent('That field is not open for editing.')}`);
  }

  const field = (await pool.query(
    `SELECT id, key, label, type::text AS type, validation FROM fields
      WHERE id=$1 AND organization_id=$2 AND active`, [fieldId, me.organizationId])).rows[0];
  if (!field) redirect('/portal');

  // The same validator the CRM and every form uses. An applicant editing their own
  // record is not an exemption from the rules that record is held to.
  const { validateFieldValue } = await import('@/lib/fields/validate');
  const problem = validateFieldValue(field as never, value);
  if (problem) redirect(`/portal?err=${encodeURIComponent(problem)}`);

  await pool.query(
    `UPDATE applications
        SET data = coalesce(data,'{}'::jsonb) || jsonb_build_object($2::text, $3::text),
            unlocked_fields = (
              SELECT coalesce(jsonb_agg(x), '[]'::jsonb)
                FROM jsonb_array_elements_text(unlocked_fields) AS x
               WHERE x <> $2::text),
            updated_at = now()
      WHERE id=$1`, [applicationId, fieldId, value]);

  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({
    organizationId: me.organizationId, leadId: me.leadId, type: 'field_updated',
    actorKind: 'system',
    body: `The applicant updated ${field.label} on their application through the portal.`,
  });

  redirect(`/portal?ok=${encodeURIComponent(`${field.label} updated.`)}`);
}
