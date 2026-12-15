'use server';

import { redirect } from 'next/navigation';
import { requirePermission } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { phoneProblem, emailProblem, nameProblem } from '@/lib/leads/contact-validation';
import { canonicalPhone, phoneKey } from '@/lib/phone';

export async function createLead(formData: FormData) {
  const p = await requirePermission('lead.create');

  const firstName = String(formData.get('first_name') ?? '').trim();
  const lastName = String(formData.get('last_name') ?? '').trim() || null;
  const email = String(formData.get('email') ?? '').trim() || null;
  const phoneRaw = String(formData.get('phone') ?? '').trim() || null;
  const groupId = String(formData.get('groupId') ?? '');
  const courseId = String(formData.get('courseId') ?? '') || null;

  if (!firstName || !phoneRaw) {
    redirect('/leads/new?error=' + encodeURIComponent('A first name and phone number are required.'));
  }
  const contactProblem = nameProblem(firstName, 'First name') ?? nameProblem(lastName, 'Last name') ?? phoneProblem(phoneRaw) ?? emailProblem(email);
  if (contactProblem) redirect('/leads/new?error=' + encodeURIComponent(contactProblem));
  // Consent is captured on the way in, not reconstructed later. "None" is allowed — the
  // lead is still created — but it is recorded as not obtained, so nothing downstream
  // mistakes silence for agreement.
  const consentHow = String(formData.get('consent') ?? 'none');
  const dob = String(formData.get('date_of_birth') ?? '').trim() || null;
  const guardian = formData.get('guardian') === 'on';

  // Attribution integrity: a hand-created lead may only use a combination flagged for manual entry.
  const group = (await pool.query(
    `SELECT g.* FROM channel_groups g WHERE g.id=$1 AND g.organization_id=$2 AND g.allow_manual = true`,
    [groupId, p.organizationId])).rows[0];
  if (!group) {
    redirect('/leads/new?error=' + encodeURIComponent('That attribution combination does not permit manual lead creation.'));
  }

  // The same number written four ways is one number: compare by its last ten digits and store it canonically.
  const phone = canonicalPhone(phoneRaw);
  const dupe = (await pool.query(
    `SELECT id FROM leads WHERE organization_id=$1 AND deleted_at IS NULL
        AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $2 LIMIT 1`,
    [p.organizationId, phoneKey(phone)])).rows[0];
  if (dupe) {
    redirect(`/leads/${dupe.id}?error=` +
      encodeURIComponent('A lead with this phone number already exists — opened it instead of creating a duplicate.'));
  }

  const journey = (await pool.query(
    `SELECT id FROM journeys WHERE organization_id=$1 AND key='lead'`, [p.organizationId])).rows[0];
  const defaultStage = (await pool.query(
    `SELECT id FROM stages WHERE organization_id=$1 AND is_default = true LIMIT 1`, [p.organizationId])).rows[0];

  const lead = (await pool.query(
    `INSERT INTO leads (organization_id, reference, journey_id, stage_id, first_name, last_name, email, phone,
                        primary_channel_id, primary_source_id, assignee_id)
     VALUES ($1, 'L-' || to_char(now(),'YYMMDD') || '-' || to_hex(nextval('lead_ref_seq')),
             $2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [p.organizationId, journey.id, defaultStage?.id ?? null, firstName, lastName, email, phone,
      group.channel_id, group.source_id, p.membershipId])).rows[0];

  await pool.query(
    `INSERT INTO lead_sources (organization_id, lead_id, rank, channel_id, source_id, taxonomy_node_id, captured_by_id)
     VALUES ($1,$2,1,$3,$4,$5,$6)`,
    [p.organizationId, lead.id, group.channel_id, group.source_id, courseId, p.membershipId]);
  if (courseId) {
    await pool.query(
      `INSERT INTO lead_preferences (organization_id, lead_id, rank, taxonomy_node_id) VALUES ($1,$2,1,$3)`,
      [p.organizationId, lead.id, courseId]);
  }

  await pool.query(
    `UPDATE leads SET creation_source='manual_add', owner_since=now() WHERE id=$1`, [lead.id]);
  await pool.query(
    `INSERT INTO ownership_spans (organization_id, lead_id, owner_id, reason, assigned_by_id)
     VALUES ($1,$2,$3,'new_lead_allocation',$3)`, [p.organizationId, lead.id, p.membershipId]);
  const { recordConsent, setDateOfBirth, CONSENT_PURPOSES } = await import('@/lib/consent/ledger');
  if (dob) await setDateOfBirth(p.organizationId, lead.id, dob);
  const channel = consentHow === 'verbal' ? 'call_verbal' : consentHow === 'paper' ? 'walk_in_paper' : null;
  if (channel) {
    await recordConsent({
      organizationId: p.organizationId, leadId: lead.id, purposes: ['calling', 'whatsapp', 'sms', 'email_marketing'],
      channel, givenBy: guardian ? 'guardian' : 'self', recordedById: p.membershipId,
    });
  } else {
    await recordConsent({
      organizationId: p.organizationId, leadId: lead.id, purposes: [...CONSENT_PURPOSES],
      status: 'unknown_legacy', channel: 'manual_add', recordedById: p.membershipId,
    });
  }
  const { recordActivity } = await import('@/lib/activity/record');
  await recordActivity({
    organizationId: p.organizationId, leadId: lead.id, type: 'lead_created', actorId: p.membershipId,
  });
  const { dispatch } = await import('@/lib/automation/ports');
  await dispatch({ trigger: 'lead_created', organizationId: p.organizationId, leadId: lead.id });

  redirect(`/leads/${lead.id}`);
}
