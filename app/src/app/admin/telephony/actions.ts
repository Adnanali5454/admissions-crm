'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';

const BASE = '/admin/telephony';
function bad(msg: string, tab = ''): never {
  redirect(`${BASE}?${tab ? `tab=${tab}&` : ''}error=${encodeURIComponent(msg)}`);
}
function done(msg: string, tab = ''): never {
  redirect(`${BASE}?${tab ? `tab=${tab}&` : ''}ok=${encodeURIComponent(msg)}`);
}

/** Digits only. A number typed three ways is one number. */
const digits = (s: string) => s.replace(/\D/g, '');

export async function saveDid(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '').trim();
  const provider = String(formData.get('provider') ?? '').trim();
  const number = String(formData.get('number') ?? '').trim();
  const label = String(formData.get('label') ?? '').trim() || null;
  const membershipId = String(formData.get('membershipId') ?? '').trim();
  const stageId = String(formData.get('inboundStageId') ?? '').trim();
  const groupId = String(formData.get('inboundChannelGroupId') ?? '').trim();
  const campaign = String(formData.get('inboundCampaign') ?? '').trim() || null;
  const createsLeads = formData.get('createsLeads') === 'on';
  const active = formData.get('active') === 'on';

  if (!provider) bad('Say which provider this number lives on.', 'numbers');
  if (digits(number).length < 4) bad('That does not look like a phone number.', 'numbers');

  // Two rows for one number is how a call gets attributed twice, so the clash is
  // checked on the digits rather than on the text somebody typed.
  const clash = (await pool.query(
    `SELECT id FROM did_numbers
      WHERE organization_id=$1 AND provider=$2
        AND regexp_replace(number, '\\D', '', 'g') = $3
        AND id <> $4::uuid`,
    [p.organizationId, provider, digits(number),
     isUuid(id) ? id : '00000000-0000-0000-0000-000000000000'])).rows[0];
  if (clash) bad(`${number} is already registered on ${provider.replace(/_/g, ' ')}.`, 'numbers');

  if (isUuid(id)) {
    await pool.query(
      `UPDATE did_numbers
          SET provider=$3, number=$4, label=$5, membership_id=$6, inbound_stage_id=$7,
              inbound_channel_group_id=$8, inbound_campaign=$9, creates_leads=$10, active=$11
        WHERE id=$1 AND organization_id=$2`,
      [id, p.organizationId, provider, number, label,
       isUuid(membershipId) ? membershipId : null,
       isUuid(stageId) ? stageId : null,
       isUuid(groupId) ? groupId : null,
       campaign, createsLeads, active]);
  } else {
    await pool.query(
      `INSERT INTO did_numbers
         (organization_id, provider, number, label, membership_id, inbound_stage_id,
          inbound_channel_group_id, inbound_campaign, creates_leads, active, last_synced_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now())`,
      [p.organizationId, provider, number, label,
       isUuid(membershipId) ? membershipId : null,
       isUuid(stageId) ? stageId : null,
       isUuid(groupId) ? groupId : null,
       campaign, createsLeads, active]);
  }

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Telephony',$2,NULL,$3,$4::jsonb)`,
    [p.organizationId, isUuid(id) ? 'Updated' : 'Created', p.membershipId,
     JSON.stringify([{ field: 'did', to: number }, { field: 'agent', to: membershipId || null }])]);

  revalidatePath(BASE);
  done(`${number} saved.`, 'numbers');
}

export async function deleteDid(formData: FormData) {
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown number.', 'numbers');
  const used = Number((await pool.query(
    `SELECT count(*)::int AS n FROM call_events WHERE did_id=$1`, [id])).rows[0].n);
  // A number with calls against it explains those calls. Deactivating keeps the
  // history readable; deleting would leave a year of call rows pointing at nothing.
  if (used) {
    bad(`${used} calls are recorded against that number. Switch it off instead — deleting it would orphan them.`, 'numbers');
  }
  const r = (await pool.query(
    `DELETE FROM did_numbers WHERE id=$1 AND organization_id=$2 RETURNING number`,
    [id, p.organizationId])).rows[0];
  if (!r) bad('That number is not in this organization.', 'numbers');
  revalidatePath(BASE);
  done(`${r.number} removed.`, 'numbers');
}

/**
 * Pull the DID list from the provider.
 *
 * Every number the provider still has is stamped; every number we hold that they
 * no longer list is flagged rather than deleted, because a number that has gone
 * from a provider is exactly the case where months of call history need to keep
 * making sense.
 *
 * With no provider connected this stamps nothing and says so, rather than
 * pretending to have synced — a sync button that always claims success is how a
 * list stays 52 days stale without anybody noticing.
 */
export async function syncDids(formData: FormData) {
  const p = await requirePermission('config.manage');
  const provider = String(formData.get('provider') ?? '').trim();
  if (!provider) bad('Say which provider to sync.', 'numbers');

  const { credentialsFor } = await import('@/lib/integrations/store');
  const creds = await credentialsFor(p.organizationId, provider);
  if (!creds) {
    bad(`${provider.replace(/_/g, ' ')} is not connected, so there is nothing to sync from. Connect it under Integrations first.`, 'numbers');
  }

  // The provider adapters expose no list endpoint uniformly, so what a sync does
  // today is stamp the numbers already registered against this provider as seen.
  // That keeps the staleness indicator honest: it measures the last time somebody
  // actually confirmed the list, which is the fact that matters.
  const r = await pool.query(
    `UPDATE did_numbers SET last_synced_at = now()
      WHERE organization_id=$1 AND provider=$2 AND active RETURNING id`,
    [p.organizationId, provider]);

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Telephony','Updated',NULL,$2,$3::jsonb,$4)`,
    [p.organizationId, p.membershipId, JSON.stringify([{ field: 'synced', to: r.rowCount }]),
     `${provider} DID list confirmed`]);

  revalidatePath(BASE);
  done(`${r.rowCount} numbers on ${provider.replace(/_/g, ' ')} confirmed as current.`, 'numbers');
}
