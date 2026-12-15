'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requirePermission, isUuid } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { plan, execute, rollback, type MigrationOptions, type DedupeOn, type OnDuplicate, type AssignMode } from '@/lib/import/run';
import { phoneKey } from '@/lib/phone';
import type { ValueMaps } from '@/lib/import/run';

/** Saved overrides first, then an exact (case-insensitive) match on the names this CRM already has. Nothing fuzzy. */
async function loadMaps(orgId: string): Promise<ValueMaps> {
  const q = async (sql: string, params: unknown[] = [orgId]) => (await pool.query(sql, params)).rows;
  const stage = new Map<string, { stageId: string; subStageId: string | null }>();
  for (const r of await q(`SELECT st.id, st.name, NULL::uuid AS sid, NULL::text AS sname FROM stages st WHERE st.organization_id=$1`)) {
    stage.set(`${r.name}|`.toLowerCase(), { stageId: r.id, subStageId: null });
  }
  for (const r of await q(`SELECT st.id, st.name, ss.id AS sid, ss.name AS sname FROM stages st JOIN sub_stages ss ON ss.stage_id=st.id WHERE st.organization_id=$1`)) {
    stage.set(`${r.name}|${r.sname}`.toLowerCase(), { stageId: r.id, subStageId: r.sid });
  }
  const owner = new Map<string, string | null>();
  for (const r of await q(`SELECT m.id, concat(u.first_name,' ',coalesce(u.last_name,'')) AS n, u.is_system FROM user_org_memberships m JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1`)) {
    owner.set(String(r.n).trim().toLowerCase(), r.is_system ? null : r.id);
  }
  owner.set('system user', null);
  const source = new Map<string, string>();
  for (const r of await q(`SELECT id, name FROM sources WHERE organization_id=$1`)) source.set(String(r.name).toLowerCase(), r.id);
  const medium = new Map<string, string>();
  for (const r of await q(`SELECT id, name FROM mediums WHERE organization_id=$1`)) medium.set(String(r.name).toLowerCase(), r.id);
  for (const r of await q(`SELECT kind, from_value, to_id, to_id2 FROM migration_value_map WHERE organization_id=$1`)) {
    if (r.kind === 'stage') stage.set(r.from_value, { stageId: r.to_id, subStageId: r.to_id2 ?? null });
    else if (r.kind === 'owner') owner.set(r.from_value, r.to_id ?? null);
    else if (r.kind === 'source' && r.to_id) source.set(r.from_value, r.to_id);
    else if (r.kind === 'medium' && r.to_id) medium.set(r.from_value, r.to_id);
  }
  return { stage, owner, source, medium };
}

const BASE = '/admin/import';
function bad(msg: string): never { redirect(`${BASE}?error=${encodeURIComponent(msg)}`); }

function readOptions(formData: FormData): MigrationOptions {
  const mapping: Record<string, string> = {};
  for (const [k, v] of formData.entries()) {
    if (!k.startsWith('map.')) continue;
    const val = String(v).trim();
    if (val !== '') mapping[k.slice(4)] = val;
  }
  const dedupeOn = String(formData.get('dedupeOn') ?? 'phone') as DedupeOn;
  const onDuplicate = String(formData.get('onDuplicate') ?? 'skip') as OnDuplicate;
  const assignMode = String(formData.get('assignMode') ?? 'none') as AssignMode;
  if (!['phone', 'email', 'both', 'none'].includes(dedupeOn)) bad('Unknown duplicate rule.');
  if (!['skip', 'update', 'reenquiry'].includes(onDuplicate)) bad('Unknown duplicate action.');
  if (!['none', 'fixed', 'round_robin'].includes(assignMode)) bad('Unknown assignment mode.');

  const id = (k: string) => {
    const v = String(formData.get(k) ?? '').trim();
    return isUuid(v) ? v : null;
  };
  return {
    fileName: String(formData.get('fileName') ?? '').trim() || null,
    mapping, dedupeOn, onDuplicate,
    journeyId: id('journeyId'), stageId: id('stageId'), channelGroupId: id('channelGroupId'),
    campaign: String(formData.get('campaign') ?? '').trim() || null,
    assignMode, assignTo: id('assignTo'),
    dryRun: formData.get('commit') !== 'on',
    sourceSystem: ['edmission_export', 'extraedge_history', 'other', 'manual_csv'].includes(String(formData.get('sourceSystem'))) ? String(formData.get('sourceSystem')) : 'manual_csv',
    sourceOffsetMinutes: Number(formData.get('sourceOffset') ?? 330) || 330,
  };
}

/**
 * Run a migration.
 *
 * Dry run is the default and committing is the opt-in, deliberately the opposite
 * way round from a checkbox somebody has to remember to tick. A run that writes by
 * default is a run that writes 32,000 rows the first time somebody pastes the
 * wrong file.
 */
export async function runMigration(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  const csv = String(formData.get('csv') ?? '');
  if (!csv.trim()) bad('Paste the file, or nothing will happen.');
  const opts = readOptions(formData);
  if (!opts.mapping.first_name) bad('Nothing is mapped to a first name, so every row would be rejected.');
  if (!opts.mapping.phone && !opts.mapping.email) {
    bad('Nothing is mapped to a phone number or an email address, so no row could be contacted.');
  }

  const fields = new Set((await pool.query(
    `SELECT id FROM fields WHERE organization_id=$1 AND active`, [p.organizationId]))
    .rows.map((r) => r.id as string));

  /* Every phone and email already in the CRM, loaded once.
     A query per row is a query per row: on a 32,000-row file that is 32,000 round
     trips, and the run that most needs to finish is the one most likely to time
     out. */
  const existing = (await pool.query(
    `SELECT id, right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) AS ph,
            lower(coalesce(email,'')) AS em
       FROM leads WHERE organization_id=$1 AND deleted_at IS NULL`, [p.organizationId])).rows;
  const byPhone = new Map<string, string>();
  const byEmail = new Map<string, string>();
  for (const r of existing) {
    if (r.ph) byPhone.set(r.ph as string, r.id as string);
    if (r.em) byEmail.set(r.em as string, r.id as string);
  }

  opts.maps = await loadMaps(p.organizationId);
  const built = plan(csv, opts, (phone, email) => {
    const ph = phoneKey(phone);
    const em = email.toLowerCase();
    if (opts.dedupeOn === 'email') return byEmail.get(em) ?? null;
    if (opts.dedupeOn === 'phone') return (ph && byPhone.get(ph)) ?? null;
    if (opts.dedupeOn === 'both') return ((ph && byPhone.get(ph)) || byEmail.get(em)) ?? null;
    return null;
  }, fields);

  if (!built.rows.length) bad('That file has a header and no rows.');
  // A load with values nothing maps to stops. Guessing a stage or an owner is how migrated
  // data ends up wrong in ways nobody can find later.
  if (!opts.dryRun && (built.unmapped.stage.length || built.unmapped.owner.length)) {
    bad(`Not committed: ${built.unmapped.stage.length} stage value(s) and ${built.unmapped.owner.length} owner name(s) are unmapped. Run a dry run, map them below, then commit.`);
  }

  const runId = await execute(p.organizationId, p.membershipId, opts, built);

  // The reconciliation that decides whether a load is trusted: every row accounted for, every
  // old value either mapped or listed, and the phone and date outcomes counted rather than dropped.
  const byStage: Record<string, number> = {};
  const byOwner: Record<string, number> = {};
  for (const r of built.rows) {
    if (r.values.stage) { const k = `${r.values.stage}${r.values.sub_stage ? ' / ' + r.values.sub_stage : ''}`; byStage[k] = (byStage[k] ?? 0) + 1; }
    if (r.values.owner) byOwner[r.values.owner] = (byOwner[r.values.owner] ?? 0) + 1;
  }
  const phones = new Set(built.rows.filter((r) => r.action !== 'error').map((r) => r.extra?.phone).filter(Boolean));
  await pool.query(`UPDATE migration_runs SET reconciliation=$2::jsonb, source_system=$3, source_timezone=$4 WHERE id=$1`,
    [runId, JSON.stringify({
      rowsInFile: built.counts.total,
      accountedFor: built.counts.create + built.counts.update + built.counts.reenquiry + built.counts.skip + built.counts.error,
      counts: built.counts, uniquePhones: phones.size, phoneOutcomes: built.phoneOutcomes, unreadableDates: built.badDates,
      flagged: built.flagged, unmapped: built.unmapped, byStage, byOwner,
    }), opts.sourceSystem ?? 'manual_csv', `UTC${(opts.sourceOffsetMinutes ?? 330) >= 0 ? '+' : ''}${(opts.sourceOffsetMinutes ?? 330) / 60}`]);

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Bulk Action',$2,$3,$4,$5::jsonb,$6)`,
    [p.organizationId, opts.dryRun ? 'Updated' : 'Created', runId, p.membershipId,
     JSON.stringify([{ field: 'rows', to: built.counts.total }]),
     opts.dryRun ? 'import dry run' : `import committed: ${built.counts.create} created`]);

  revalidatePath(BASE);
  revalidatePath('/leads');
  redirect(`${BASE}?run=${runId}&ok=${encodeURIComponent(
    opts.dryRun
      ? `Dry run: ${built.counts.create} would be created, ${built.counts.skip + built.counts.update + built.counts.reenquiry} matched an existing lead, ${built.counts.error} rejected. Nothing was written.`
      : `${built.counts.create} created, ${built.counts.update + built.counts.reenquiry} updated, ${built.counts.error} rejected.`)}`);
}

/**
 * Undo a committed run.
 *
 * The rule itself lives in the library so it can be proved without a session; this
 * is the part that needs one — the permission, the audit entry and the message.
 */
export async function rollbackMigration(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown run.');

  const r = await rollback(p.organizationId, id);
  if (!r.ok) bad(r.reason ?? 'That run cannot be undone.');

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Bulk Action','Updated',$2,$3,$4::jsonb,$5)`,
    [p.organizationId, id, p.membershipId, JSON.stringify([{ field: 'removed', to: r.removed }]),
     `import rolled back${r.kept.length ? `; ${r.kept.length} leads kept because they had been worked` : ''}`]);

  revalidatePath(BASE);
  revalidatePath('/leads');
  redirect(`${BASE}?ok=${encodeURIComponent(
    `${r.removed} imported leads removed.` +
    (r.kept.length
      ? ` ${r.kept.length} were kept because somebody has worked them since: ${r.kept.slice(0, 5).map((w) => w.reference).join(', ')}.`
      : ''))}`);
}

/** Save the mapping, so a weekly feed is not re-mapped every week. */
export async function savePreset(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  const name = String(formData.get('presetName') ?? '').trim();
  if (!name) bad('Give the preset a name.');
  const opts = readOptions(formData);
  if (!Object.keys(opts.mapping).length) bad('There is no mapping to save yet.');

  await pool.query(
    `INSERT INTO migration_presets
       (organization_id, name, mapping, dedupe_on, on_duplicate, journey_id, stage_id,
        channel_group_id, campaign, assign_mode, assign_to)
     VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (organization_id, lower(name))
     DO UPDATE SET mapping=EXCLUDED.mapping, dedupe_on=EXCLUDED.dedupe_on,
                   on_duplicate=EXCLUDED.on_duplicate, journey_id=EXCLUDED.journey_id,
                   stage_id=EXCLUDED.stage_id, channel_group_id=EXCLUDED.channel_group_id,
                   campaign=EXCLUDED.campaign, assign_mode=EXCLUDED.assign_mode,
                   assign_to=EXCLUDED.assign_to`,
    [p.organizationId, name, JSON.stringify(opts.mapping), opts.dedupeOn, opts.onDuplicate,
     opts.journeyId, opts.stageId, opts.channelGroupId, opts.campaign, opts.assignMode, opts.assignTo]);

  revalidatePath(BASE);
  redirect(`${BASE}?ok=${encodeURIComponent(`"${name}" saved. Next week it is one click.`)}`);
}

export async function deletePreset(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  const id = String(formData.get('id') ?? '');
  if (!isUuid(id)) bad('Unknown preset.');
  await pool.query(`DELETE FROM migration_presets WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId]);
  revalidatePath(BASE);
  redirect(`${BASE}?ok=${encodeURIComponent('Preset removed.')}`);
}


/** Remember what an old stage or owner name means here — kept forever, so old reports can be reproduced. */
export async function saveValueMap(formData: FormData) {
  const p = await requirePermission('lead.bulk');
  const kind = String(formData.get('kind') ?? '');
  const from = String(formData.get('from') ?? '').trim().toLowerCase();
  const to = String(formData.get('to') ?? '').trim();
  if (!['stage', 'owner'].includes(kind) || !from) bad('Nothing to map.');
  let toId: string | null = null; let toId2: string | null = null;
  if (kind === 'stage') {
    // "stageId|subStageId"
    const [a, b] = to.split('|');
    if (!isUuid(a ?? '')) bad('Pick a stage.');
    toId = a; toId2 = isUuid(b ?? '') ? b : null;
  } else if (to === '__none__') { toId = null; } else {
    if (!isUuid(to)) bad('Pick a user, or "no owner".');
    toId = to;
  }
  await pool.query(
    `INSERT INTO migration_value_map (organization_id, kind, from_value, to_id, to_id2) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (organization_id, kind, from_value) DO UPDATE SET to_id=EXCLUDED.to_id, to_id2=EXCLUDED.to_id2`,
    [p.organizationId, kind, from, toId, toId2]);
  revalidatePath(BASE);
  redirect(`${BASE}?ok=${encodeURIComponent('Mapping saved. Run the dry run again to see it applied.')}`);
}
