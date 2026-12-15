'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireLeadAccess } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import {
  CONSENT_PURPOSES, CAPTURE_CHANNELS, recordConsent, setDateOfBirth,
  type ConsentPurpose, type CaptureChannel,
} from '@/lib/consent/ledger';

const back = (leadId: string, msg?: string) =>
  `/leads/${leadId}?tab=privacy${msg ? `&error=${encodeURIComponent(msg)}` : ''}`;

/** Record that someone agreed, or took their agreement back. A withdrawal is a new row, never an edit. */
export async function setConsent(formData: FormData) {
  const leadId = String(formData.get('leadId'));
  const { p } = await requireLeadAccess('lead.edit', leadId);
  const purpose = String(formData.get('purpose')) as ConsentPurpose;
  const action = String(formData.get('action'));
  const channel = String(formData.get('channel') ?? 'call_verbal') as CaptureChannel;
  if (!CONSENT_PURPOSES.includes(purpose)) redirect(back(leadId, 'Unknown purpose.'));
  if (action === 'give' && !CAPTURE_CHANNELS.includes(channel)) redirect(back(leadId, 'Say how consent was captured.'));
  await recordConsent({
    organizationId: p.organizationId, leadId, purposes: [purpose],
    status: action === 'withdraw' ? 'withdrawn' : 'given',
    channel: action === 'withdraw' ? 'call_verbal' : channel,
    givenBy: formData.get('guardian') === 'on' ? 'guardian' : 'self',
    evidenceRef: String(formData.get('evidence') ?? '').trim() || null,
    recordedById: p.membershipId,
  });
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Consent','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, leadId, p.membershipId,
      JSON.stringify([{ field: `consent.${purpose}`, to: action === 'withdraw' ? 'withdrawn' : 'given' }]),
      action === 'withdraw' ? 'consent withdrawn' : `consent recorded (${channel})`]);
  revalidatePath(`/leads/${leadId}`);
  redirect(back(leadId));
}

export async function saveDob(formData: FormData) {
  const leadId = String(formData.get('leadId'));
  const { p } = await requireLeadAccess('lead.edit', leadId);
  const dob = String(formData.get('dob') ?? '').trim() || null;
  await setDateOfBirth(p.organizationId, leadId, dob);
  revalidatePath(`/leads/${leadId}`);
  redirect(back(leadId));
}
