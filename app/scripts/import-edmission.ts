/**
 * Load an edMission lead export (CSV) with the same planner and executor the Admin > Import screen uses.
 *
 *   npx tsx scripts/import-edmission.ts <file.csv>            dry run: writes nothing, prints the plan
 *   npx tsx scripts/import-edmission.ts <file.csv> --commit   writes the leads
 *
 * The screen takes the file pasted into a box, which is not workable for a file of tens of thousands of
 * rows. This reads it from disk instead. The file stays where it is: nothing here copies or logs a lead.
 * Needs DATABASE_URL. IMPORT_ACTOR_EMAIL (optional) names the user the import is recorded against; otherwise the oldest member. Expects the export's columns: ID, First Name, Last Name, Email, Phone, Assignee,
 * Stage Id (a stage name), Primary Source, Primary Medium, Created At, Updated At, Reenquiry.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pool } from '../src/db/client';
import { plan, execute, type MigrationOptions, type ValueMaps } from '../src/lib/import/run';
import { phoneKey } from '../src/lib/phone';

const COLS: Record<string, string> = {
  external_id: 'ID', first_name: 'First Name', last_name: 'Last Name', email: 'Email', phone: 'Phone',
  owner: 'Assignee', stage: 'Stage Id', source: 'Primary Source', medium: 'Primary Medium',
  created_at: 'Created At', updated_at: 'Updated At', reenquiry: 'Reenquiry',
};

async function loadMaps(orgId: string): Promise<ValueMaps> {
  const q = async (sql: string) => (await pool.query(sql, [orgId])).rows;
  const stage = new Map<string, { stageId: string; subStageId: string | null }>();
  for (const r of await q(`SELECT id, name FROM stages WHERE organization_id=$1`)) stage.set(`${r.name}|`.toLowerCase(), { stageId: r.id, subStageId: null });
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

async function main() {
  const file = process.argv[2];
  const commit = process.argv.includes('--commit');
  if (!file || file.startsWith('--')) throw new Error('Usage: npx tsx scripts/import-edmission.ts <file.csv> [--commit]');
  const csv = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const header = csv.slice(0, csv.indexOf('\n')).replace(/\r$/, '').split(',').map((h) => h.trim().replace(/^"|"$/g, ''));
  const mapping: Record<string, string> = {};
  for (const [key, col] of Object.entries(COLS)) {
    const i = header.indexOf(col);
    if (i < 0) throw new Error(`The file has no "${col}" column. Header: ${header.join(' | ')}`);
    mapping[key] = String(i);
  }

  const org = (await pool.query(`SELECT id FROM organizations ORDER BY created_at LIMIT 1`)).rows[0];
  const actor = (await pool.query(
    `SELECT m.id FROM user_org_memberships m JOIN users u ON u.id=m.user_id
      WHERE m.organization_id=$1 AND u.email=$2 LIMIT 1`, [org.id, process.env.IMPORT_ACTOR_EMAIL ?? ''])).rows[0]
    ?? (await pool.query(`SELECT id FROM user_org_memberships WHERE organization_id=$1 ORDER BY joined_at LIMIT 1`, [org.id])).rows[0];

  // Every lead belongs to a journey. These carry real stages, so they go in Lead; Raw is for unqualified enquiries.
  const journey = (await pool.query(`SELECT id FROM journeys WHERE organization_id=$1 AND key='lead'`, [org.id])).rows[0];
  if (!journey) throw new Error('This organization has no "lead" journey to load into.');

  const opts: MigrationOptions = {
    fileName: path.basename(file), mapping, dedupeOn: 'phone', onDuplicate: 'skip',
    journeyId: journey.id, stageId: null, channelGroupId: null, campaign: null, assignMode: 'none', assignTo: null,
    dryRun: !commit, sourceSystem: 'edmission_export', sourceOffsetMinutes: 330,
  };
  opts.maps = await loadMaps(org.id);

  const existing = (await pool.query(
    `SELECT id, right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) AS ph, lower(coalesce(email,'')) AS em
       FROM leads WHERE organization_id=$1 AND deleted_at IS NULL`, [org.id])).rows;
  const byPhone = new Map<string, string>();
  for (const r of existing) if (r.ph) byPhone.set(r.ph as string, r.id as string);
  const fields = new Set((await pool.query(`SELECT id FROM fields WHERE organization_id=$1 AND active`, [org.id])).rows.map((r) => r.id as string));

  const find = (phone: string) => { const ph = phoneKey(phone); return (ph && byPhone.get(ph)) || null; };
  let built = plan(csv, opts, find, fields);

  // A source or medium the CRM has never heard of would import with no attribution at all, which
  // wrecks every marketing report. On a commit they are created first, active, under the same names.
  if (commit && (built.unmapped.source.length || built.unmapped.medium.length)) {
    const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 60) || 'x';
    for (const name of built.unmapped.source) {
      await pool.query(`INSERT INTO sources (organization_id, name, key, active) VALUES ($1,$2,$3,true) ON CONFLICT DO NOTHING`, [org.id, name, slug(name)]);
    }
    for (const name of built.unmapped.medium) {
      await pool.query(`INSERT INTO mediums (organization_id, name, key, active) VALUES ($1,$2,$3,true) ON CONFLICT DO NOTHING`, [org.id, name, slug(name)]);
    }
    console.log(`created ${built.unmapped.source.length} sources and ${built.unmapped.medium.length} mediums`);
    opts.maps = await loadMaps(org.id);
    built = plan(csv, opts, find, fields);
  }
  const bad = built.rows.filter((r) => r.action === 'error' || r.action === 'skip')
    .map((r) => `line ${r.line}: ${r.action} — ${String(r.reason ?? '').replace(/\d{6,}/g, '#')}`);
  if (bad.length) console.log(bad.join('\n'));
  console.log(commit ? 'COMMIT' : 'DRY RUN', JSON.stringify({
    counts: built.counts, unmapped: built.unmapped, phoneOutcomes: built.phoneOutcomes,
    badDates: built.badDates, flagged: built.flagged,
  }, null, 1));

  if (!commit) { await pool.end(); return; }
  if (built.unmapped.stage.length || built.unmapped.owner.length) {
    throw new Error(`Not committed: unmapped stages ${JSON.stringify(built.unmapped.stage)} owners ${JSON.stringify(built.unmapped.owner)}`);
  }
  const runId = await execute(org.id, actor.id, opts, built);

  const byStage: Record<string, number> = {};
  const byOwner: Record<string, number> = {};
  for (const r of built.rows) {
    if (r.values.stage) byStage[r.values.stage] = (byStage[r.values.stage] ?? 0) + 1;
    if (r.values.owner) byOwner[r.values.owner] = (byOwner[r.values.owner] ?? 0) + 1;
  }
  await pool.query(`UPDATE migration_runs SET reconciliation=$2::jsonb, source_system='edmission_export', source_timezone='UTC+5.5' WHERE id=$1`,
    [runId, JSON.stringify({
      rowsInFile: built.counts.total,
      accountedFor: built.counts.create + built.counts.update + built.counts.reenquiry + built.counts.skip + built.counts.error,
      counts: built.counts, phoneOutcomes: built.phoneOutcomes, unreadableDates: built.badDates, flagged: built.flagged,
      unmapped: built.unmapped, byStage, byOwner,
    })]);
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Bulk Action','Created',$2,$3,$4::jsonb,$5)`,
    [org.id, runId, actor.id, JSON.stringify([{ field: 'rows', to: built.counts.total }]), `edMission export committed: ${built.counts.create} created`]);
  console.log('run id', runId);
  await pool.end();
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
