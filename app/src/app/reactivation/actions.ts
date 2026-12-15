'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { phoneKey } from '@/lib/phone';

const go = (m: string, bad = false): never => redirect(`/reactivation?${bad ? 'error' : 'ok'}=${encodeURIComponent(m)}`);

export async function createWave(formData: FormData) {
  const p = await requirePermission('reactivation.manage');
  const code = String(formData.get('code') ?? '').trim().toUpperCase();
  const name = String(formData.get('name') ?? '').trim();
  if (!/^RX-[A-Z0-9-]{2,20}$/.test(code)) go('A wave code looks like RX-OCT.', true);
  const stage = String(formData.get('stage_id') ?? '');
  try {
    await pool.query(
      `INSERT INTO reactivation_waves (organization_id, code, name, pool_filter, drip_size, kill_floor, created_by_id) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7)`,
      [p.organizationId, code, name, JSON.stringify({ stageId: isUuid(stage) ? stage : null, minAgeDays: Math.max(0, Number(formData.get('min_age_days') ?? 90) || 0) }),
        Math.max(1, Number(formData.get('drip_size') ?? 20) || 20), Number(formData.get('kill_floor') ?? 0.03) || 0.03, p.membershipId]);
  } catch { go(`${code} already exists.`, true); }
  revalidatePath('/reactivation'); go('Wave created. Size and check it next.');
}

/** Build the pool, then drop everyone who may not be contacted — each exclusion counted, none silent. */
export async function sizeWave(formData: FormData) {
  const p = await requirePermission('reactivation.manage');
  const w = (await pool.query(`SELECT * FROM reactivation_waves WHERE id=$1 AND organization_id=$2`, [String(formData.get('id')), p.organizationId])).rows[0];
  if (!w) go('Unknown wave.', true);
  const f = w.pool_filter as { stageId: string | null; minAgeDays: number };
  const leads = (await pool.query(
    `SELECT l.id, l.phone, l.is_minor,
            (SELECT status FROM consent_records c WHERE c.lead_id=l.id AND c.purpose='reactivation' ORDER BY created_at DESC LIMIT 1) AS consent,
            (SELECT status FROM consent_records c WHERE c.lead_id=l.id AND c.purpose='whatsapp' ORDER BY created_at DESC LIMIT 1) AS wa_consent
       FROM leads l JOIN stages st ON st.id=l.stage_id
      WHERE l.organization_id=$1 AND l.deleted_at IS NULL AND l.pii_purged_at IS NULL AND l.phone IS NOT NULL
        AND st.is_done = true AND coalesce(st.is_enrollment,false) = false
        AND ($2::uuid IS NULL OR l.stage_id = $2)
        AND coalesce(l.last_touch_at, l.created_at) < now() - ($3 || ' days')::interval
        AND l.lead_type = 'learner_prospect' AND NOT l.is_test LIMIT 20000`, [p.organizationId, f.stageId, String(f.minAgeDays)])).rows;
  const dnd = new Set((await pool.query(`SELECT phone_key FROM dnd_numbers WHERE organization_id=$1`, [p.organizationId])).rows.map((r) => r.phone_key as string));
  await pool.query(`DELETE FROM reactivation_members WHERE wave_id=$1`, [w.id]);
  let ok = 0, noConsent = 0, onDnd = 0;
  for (const l of leads) {
    let state = 'pending';
    if (l.is_minor || (l.consent !== 'given' && l.wa_consent !== 'given')) { state = 'excluded_consent'; noConsent++; }
    else if (dnd.has(phoneKey(l.phone))) { state = 'excluded_dnd'; onDnd++; }
    else ok++;
    await pool.query(`INSERT INTO reactivation_members (wave_id, lead_id, state) VALUES ($1,$2,$3)`, [w.id, l.id, state]);
  }
  await pool.query(`UPDATE reactivation_waves SET status='dnd_scrubbed', dnd_scrubbed_at=now(), consent_basis='given consent for reactivation or WhatsApp' WHERE id=$1`, [w.id]);
  revalidatePath('/reactivation');
  go(`${leads.length} in the pool: ${ok} can be contacted, ${noConsent} excluded for consent or age, ${onDnd} on the do-not-disturb register.`);
}

/** Release the next batch: assign to the least-loaded on-duty counsellors, tagged with the wave's source code. */
export async function runWave(formData: FormData) {
  const p = await requirePermission('reactivation.manage');
  const w = (await pool.query(`SELECT * FROM reactivation_waves WHERE id=$1 AND organization_id=$2`, [String(formData.get('id')), p.organizationId])).rows[0];
  if (!w) go('Unknown wave.', true);
  // The kill rule: once enough have been released, a reply rate under the floor stops the wave.
  const stats = (await pool.query(
    `SELECT count(*) FILTER (WHERE state IN ('released','replied','enrolled'))::int AS rel, count(*) FILTER (WHERE state IN ('replied','enrolled'))::int AS rep FROM reactivation_members WHERE wave_id=$1`, [w.id])).rows[0];
  if (stats.rel >= 100 && stats.rep / stats.rel < Number(w.kill_floor)) {
    await pool.query(`UPDATE reactivation_waves SET status='closed' WHERE id=$1`, [w.id]);
    go(`Stopped: ${stats.rep} replies from ${stats.rel} released is under the ${(Number(w.kill_floor) * 100).toFixed(1)}% floor.`, true);
  }
  const batch = (await pool.query(`SELECT lead_id FROM reactivation_members WHERE wave_id=$1 AND state='pending' LIMIT $2`, [w.id, w.drip_size])).rows;
  if (!batch.length) { await pool.query(`UPDATE reactivation_waves SET status='closed' WHERE id=$1`, [w.id]); go('Nothing left to release; the wave is closed.'); }
  const people = (await pool.query(
    `SELECT m.id FROM user_org_memberships m JOIN roles r ON r.id=m.role_id WHERE m.organization_id=$1 AND m.state='active' AND m.assignment_state='active' AND m.on_duty AND m.allocation_weight > 0 AND r.name='Counsellor'`, [p.organizationId])).rows.map((x) => x.id as string);
  if (!people.length) go('No counsellor is available to take the batch.', true);
  const { changeOwner } = await import('@/lib/leads/ownership');
  const { recordActivity } = await import('@/lib/activity/record');
  let i = 0;
  for (const b of batch) {
    await changeOwner({ organizationId: p.organizationId, leadId: b.lead_id, toMembershipId: people[i++ % people.length], actorId: p.membershipId, actorKind: 'user', reason: 'manager_reshuffle', note: `Reactivation wave ${w.code}` });
    await pool.query(`UPDATE leads SET is_reenquiry=true, contact_suppressed_at=NULL WHERE id=$1`, [b.lead_id]);
    await pool.query(`INSERT INTO lead_sources (organization_id, lead_id, rank, source_code, campaign) VALUES ($1,$2,(SELECT coalesce(max(rank),0)+1 FROM lead_sources WHERE lead_id=$2),$3,$4)`, [p.organizationId, b.lead_id, w.code, w.name]);
    await recordActivity({ organizationId: p.organizationId, leadId: b.lead_id, type: 'reenquiry', actorId: p.membershipId, body: `Released in reactivation wave ${w.code}.`, scoringKey: 'lead_reenquiry' });
    await pool.query(`UPDATE reactivation_members SET state='released', released_at=now() WHERE wave_id=$1 AND lead_id=$2`, [w.id, b.lead_id]);
  }
  await pool.query(`UPDATE reactivation_waves SET status='dripping' WHERE id=$1`, [w.id]);
  revalidatePath('/reactivation'); go(`Released ${batch.length} leads to ${people.length} counsellors.`);
}

export async function closeWave(formData: FormData) {
  const p = await requirePermission('reactivation.manage');
  await pool.query(`UPDATE reactivation_waves SET status='closed' WHERE id=$1 AND organization_id=$2`, [String(formData.get('id')), p.organizationId]);
  revalidatePath('/reactivation'); go('Wave closed.');
}
