/**
 * Importing a file of leads.
 *
 * The rules that make this safe rather than merely functional, in the order they
 * apply:
 *
 * **Everything is validated before anything is written.** A file is parsed, mapped
 * and checked row by row into a plan; only then does the plan execute. A run that
 * fails halfway through leaves an operator with no idea which half landed, and
 * "run it again" then doubles the half that did.
 *
 * **Deduplication is a rule, not a hope.** Match on phone, email, or both, then
 * skip, update or treat as a re-enquiry. The teardown called the absence of this
 * the single biggest source of CRM data rot, and it is: the same person arrives
 * from three feeds, becomes three records, and two counsellors ring them.
 *
 * **Every rejected row is kept with its original cells**, so the error file that
 * comes out is a CSV somebody corrects and feeds straight back in. That loop is
 * the difference between an importer people use and one they work around.
 *
 * **A committed run can be undone.** The ids it created are stored, so rolling
 * back removes exactly what this run added and nothing a person has since typed.
 */
import { clipName } from '@/lib/leads/contact-validation';
import { pool } from '@/db/client';
import { parseCsv } from './csv';
import { phoneKey } from '@/lib/phone';
import { parseLegacyDate, normalisePhone, nullIfUnknown, classifyRow, parseBool } from './legacy';

export type DedupeOn = 'phone' | 'email' | 'both' | 'none';
export type OnDuplicate = 'skip' | 'update' | 'reenquiry';
export type AssignMode = 'none' | 'fixed' | 'round_robin';

/** Values resolved from the saved value map before planning: what each old stage and owner name means here. */
export interface ValueMaps {
  stage: Map<string, { stageId: string; subStageId: string | null }>;
  /** lower-cased owner name → membership id (null = a system user, deliberately unowned). */
  owner: Map<string, string | null>;
  source: Map<string, string>;
  medium: Map<string, string>;
}

export interface MigrationOptions {
  /** edmission_export | extraedge_history | other | manual_csv — stamped as creation_source so imports never count as new. */
  sourceSystem?: string;
  /** Offset of the timestamps in the file, minutes east of UTC (IST = 330). */
  sourceOffsetMinutes?: number;
  maps?: ValueMaps;
  fileName: string | null;
  /** target key → column index, as strings. `field:<uuid>` for custom fields. */
  mapping: Record<string, string>;
  dedupeOn: DedupeOn;
  onDuplicate: OnDuplicate;
  journeyId: string | null;
  stageId: string | null;
  channelGroupId: string | null;
  campaign: string | null;
  assignMode: AssignMode;
  assignTo: string | null;
  dryRun: boolean;
}

export interface ImportedExtra {
  stageId?: string | null; subStageId?: string | null; ownerId?: string | null; ownerResolved?: boolean;
  createdAt?: string | null; lastAssignmentAt?: string | null; dateUnreadable?: boolean;
  phone?: string | null; phoneClass?: string; isTest?: boolean; leadType?: string;
  sourceId?: string | null; mediumId?: string | null; channelId?: string | null;
}

export interface PlannedRow {
  line: number;
  cells: string[];
  action: 'create' | 'update' | 'reenquiry' | 'skip' | 'error';
  reason?: string;
  existingId?: string;
  values: Record<string, string>;
  custom: Record<string, string>;
  extra?: ImportedExtra;
}

export interface MigrationPlan {
  header: string[];
  rows: PlannedRow[];
  counts: { total: number; create: number; update: number; reenquiry: number; skip: number; error: number };
  /** Old values nothing maps to. Nothing is guessed: these must be mapped before the load can commit. */
  unmapped: { stage: string[]; owner: string[]; source: string[]; medium: string[] };
  phoneOutcomes: Record<string, number>;
  badDates: number;
  flagged: { test: number; jobApplicants: number };
}

const clean = (s: string | undefined) => (s ?? '').trim();
const digits = (s: string) => s.replace(/\D/g, '');

/**
 * Build the plan.
 *
 * Pure apart from the duplicate lookup, which is injected — so the rules can be
 * tested exhaustively against a map instead of a database.
 */
export function plan(
  csv: string,
  opts: MigrationOptions,
  findExisting: (phone: string, email: string) => string | null,
  knownFieldIds: Set<string> = new Set(),
): MigrationPlan {
  const parsed = parseCsv(csv);
  const at = (cells: string[], key: string): string => {
    const idx = opts.mapping[key];
    if (idx === undefined || idx === '') return '';
    const n = Number(idx);
    return Number.isInteger(n) ? clean(cells[n]) : '';
  };

  const rows: PlannedRow[] = [];
  const unmapped = { stage: new Set<string>(), owner: new Set<string>(), source: new Set<string>(), medium: new Set<string>() };
  const phoneOutcomes: Record<string, number> = {};
  const flagged = { test: 0, jobApplicants: 0 };
  let badDates = 0;
  // Duplicates inside the file itself, which is the case an importer that only
  // checks the database misses entirely — and a weekly export very often contains.
  const seen = new Map<string, number>();

  parsed.rows.forEach((cells, i) => {
    const line = i + 2;
    const values: Record<string, string> = {};
    for (const k of ['first_name', 'last_name', 'email', 'phone', 'alternate_phone', 'city', 'campaign',
      'stage', 'sub_stage', 'owner', 'created_at', 'updated_at', 'last_assignment', 'source', 'medium', 'channel',
      'last_note', 'score', 'reenquiry', 'external_id', 'platform', 'prev_owner']) {
      values[k] = at(cells, k);
    }
    const custom: Record<string, string> = {};
    for (const [key, idx] of Object.entries(opts.mapping)) {
      if (!key.startsWith('field:')) continue;
      const id = key.slice(6);
      if (!knownFieldIds.size || knownFieldIds.has(id)) {
        const v = clean(cells[Number(idx)]);
        if (v) custom[id] = v;
      }
    }

    // What this row means once the old system's vocabulary is translated. Nothing is guessed:
    // a stage or owner name with no mapping is recorded, and the row is held back for review.
    const extra: ImportedExtra = {};
    const push = (action: PlannedRow['action'], reason?: string, existingId?: string) =>
      rows.push({ line, cells, action, reason, existingId, values, custom, extra });

    if (cells.length !== parsed.header.length) {
      push('error', `This row has ${cells.length} columns; the header has ${parsed.header.length}.`);
      return;
    }
    if (cells.every((c) => c.trim() === '')) { push('error', 'The row is empty.'); return; }
    // Excel turns 9876543210 into 9.87654E+09 and the digits are gone for good: refuse it with the reason.
    if (values.phone && normalisePhone(values.phone).klass === 'lost_digits') {
      phoneOutcomes.lost_digits = (phoneOutcomes.lost_digits ?? 0) + 1;
      push('error', `"${values.phone}" looks like Excel lost its digits. Export the file again with the phone column as text.`);
      return;
    }
    if (!values.first_name) { push('error', 'No name — nothing maps to a first name.'); return; }
    if (!values.phone && !values.email) {
      push('error', 'No way to reach them — the row has neither a phone number nor an email address.');
      return;
    }
    if (values.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(values.email)) {
      push('error', `"${values.email}" is not a valid email address.`);
      return;
    }
    if (values.phone && digits(values.phone).length < 7) {
      push('error', `"${values.phone}" is too short to be a phone number.`);
      return;
    }

    /* ── the old system's vocabulary ───────────────────────────────── */
    const ph = normalisePhone(values.phone);
    phoneOutcomes[ph.klass] = (phoneOutcomes[ph.klass] ?? 0) + 1;
    extra.phone = ph.value; extra.phoneClass = ph.klass;
    if (ph.klass === 'lost_digits') {
      push('error', `"${values.phone}" looks like Excel lost its digits. Export the file again with the phone column as text.`);
      return;
    }
    const cls = classifyRow({ source: values.source, medium: values.medium, platform: values.platform, name: values.first_name });
    extra.isTest = cls.isTest; extra.leadType = cls.leadType;
    if (cls.isTest) flagged.test++;
    if (cls.leadType === 'job_applicant') flagged.jobApplicants++;
    const offset = opts.sourceOffsetMinutes ?? 330;
    if (values.created_at) {
      const d = parseLegacyDate(values.created_at, offset);
      extra.createdAt = d ? d.toISOString() : null; extra.dateUnreadable = !d;
      if (!d) badDates++;
    }
    if (values.last_assignment) extra.lastAssignmentAt = parseLegacyDate(values.last_assignment, offset)?.toISOString() ?? null;

    if (opts.maps) {
      if (values.stage) {
        const hit = opts.maps.stage.get(`${values.stage}|${values.sub_stage}`.toLowerCase())
          ?? opts.maps.stage.get(`${values.stage}|`.toLowerCase());
        if (!hit) {
          const label = values.sub_stage ? `${values.stage} / ${values.sub_stage}` : values.stage;
          unmapped.stage.add(label);
          push('error', `Unmapped stage "${label}". Map it on the import screen; nothing is guessed.`);
          return;
        }
        extra.stageId = hit.stageId; extra.subStageId = hit.subStageId;
      }
      if (values.owner) {
        const k = values.owner.toLowerCase();
        if (!opts.maps.owner.has(k)) {
          unmapped.owner.add(values.owner);
          push('error', `Unmapped owner "${values.owner}". Map them to a user (or a placeholder) before loading.`);
          return;
        }
        extra.ownerId = opts.maps.owner.get(k) ?? null; extra.ownerResolved = true;
      }
      const srcName = nullIfUnknown(values.source);
      if (srcName) { const id = opts.maps.source.get(srcName.toLowerCase()); if (id) extra.sourceId = id; else unmapped.source.add(srcName); }
      const medName = nullIfUnknown(values.medium);
      if (medName) { const id = opts.maps.medium.get(medName.toLowerCase()); if (id) extra.mediumId = id; else unmapped.medium.add(medName); }
    }

    // A foreign number has no ten-digit key and is never matched against Indian numbers.
    const dedupePhone = ph.klass === 'foreign' ? '' : phoneKey(values.phone);
    const key = opts.dedupeOn === 'none' ? ''
      : opts.dedupeOn === 'email' ? values.email.toLowerCase()
      : opts.dedupeOn === 'phone' ? dedupePhone
      : `${dedupePhone}|${values.email.toLowerCase()}`;

    if (key) {
      const earlier = seen.get(key);
      if (earlier !== undefined) {
        push('error', `The same person is already on line ${earlier} of this file.`);
        return;
      }
      seen.set(key, line);
    }

    const existing = opts.dedupeOn === 'none' ? null : findExisting(values.phone, values.email);
    if (existing) {
      if (opts.onDuplicate === 'skip') push('skip', 'Already in the CRM.', existing);
      else if (opts.onDuplicate === 'update') push('update', 'Already in the CRM — filling in blanks.', existing);
      else push('reenquiry', 'Already in the CRM — recorded as enquiring again.', existing);
      return;
    }
    push('create');
  });

  const counts = { total: rows.length, create: 0, update: 0, reenquiry: 0, skip: 0, error: 0 };
  for (const r of rows) counts[r.action]++;
  return {
    header: parsed.header, rows, counts, phoneOutcomes, badDates, flagged,
    unmapped: {
      stage: [...unmapped.stage], owner: [...unmapped.owner], source: [...unmapped.source], medium: [...unmapped.medium],
    },
  };
}

/** Execute a plan. Returns the run id; a dry run writes only the run record. */
export async function execute(
  organizationId: string,
  actorId: string | null,
  opts: MigrationOptions,
  built: MigrationPlan,
): Promise<string> {
  const createdIds: string[] = [];
  let created = 0, updated = 0, skipped = 0;

  if (!opts.dryRun) {
    const group = opts.channelGroupId
      ? (await pool.query(
          `SELECT channel_id, source_id FROM channel_groups WHERE id=$1 AND organization_id=$2`,
          [opts.channelGroupId, organizationId])).rows[0]
      : null;

    /* Round-robin is resolved once, up front, over the members who can actually
       take leads — resolving it per row would mean a query per row and would still
       have to hold the same list. */
    let pool_: string[] = [];
    if (opts.assignMode === 'round_robin') {
      pool_ = (await pool.query(
        `SELECT m.id FROM user_org_memberships m
          WHERE m.organization_id=$1 AND m.state='active' AND m.assignment_state='active'
          ORDER BY m.id`, [organizationId])).rows.map((r) => r.id as string);
    }
    let turn = 0;
    const nextAssignee = (): string | null => {
      if (opts.assignMode === 'fixed') return opts.assignTo;
      if (opts.assignMode === 'round_robin' && pool_.length) return pool_[turn++ % pool_.length];
      return null;
    };

    for (const r of built.rows) {
      if (r.action === 'error') continue;
      if (r.action === 'skip') { skipped++; continue; }

      if (r.action === 'create') {
        const x = r.extra ?? {};
        const stageId = x.stageId ?? opts.stageId;
        const owner = x.ownerResolved ? (x.ownerId ?? null) : nextAssignee();
        const sys = opts.sourceSystem ?? 'manual_csv';
        const legacy: Record<string, unknown> = { importedFrom: sys };
        for (const k of ['stage', 'sub_stage', 'owner', 'prev_owner', 'updated_at', 'last_assignment', 'score', 'source', 'medium', 'channel', 'platform']) {
          if (r.values[k]) legacy[k] = r.values[k];
        }
        if (r.values.created_at && x.dateUnreadable) legacy.created_at_raw = r.values.created_at;
        const external: Record<string, string> = {};
        if (r.values.external_id) external[sys === 'extraedge_history' ? 'extraedge_id' : 'edmission_lead_id'] = r.values.external_id;
        const phone = x.phone ?? (r.values.phone || null);
        const lead = (await pool.query(
          `INSERT INTO leads (organization_id, reference, journey_id, stage_id, sub_stage_id,
                              first_name, last_name, email, phone, alternate_phone,
                              primary_channel_id, primary_source_id, primary_medium_id, primary_campaign,
                              assignee_id, data, created_at, updated_at, is_reenquiry, creation_source,
                              lead_type, is_test, external_ids, legacy, owner_since)
           VALUES ($1, 'I-' || to_char(now(),'YYMMDD') || '-' || to_hex(nextval('lead_ref_seq')),
                   $2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb, coalesce($16::timestamptz, now()), coalesce($16::timestamptz, now()),
                   $17,$18,$19,$20,$21::jsonb,$22::jsonb, coalesce($23::timestamptz, $16::timestamptz, now()))
           RETURNING id`,
          [organizationId, opts.journeyId, stageId, x.subStageId ?? null,
           clipName(r.values.first_name || null), clipName(r.values.last_name || null),
           r.values.email ? r.values.email.toLowerCase() : null, phone, r.values.alternate_phone || null,
           group?.channel_id ?? null, x.sourceId ?? group?.source_id ?? null, x.mediumId ?? null,
           nullIfUnknown(r.values.campaign) || opts.campaign, owner,
           JSON.stringify(r.custom), x.createdAt ?? null,
           parseBool(r.values.reenquiry), sys === 'edmission_export' ? 'import_edmission' : sys === 'extraedge_history' ? 'import_extraedge' : 'import_other',
           x.leadType ?? 'learner_prospect', x.isTest ?? false, JSON.stringify(external), JSON.stringify(legacy),
           x.lastAssignmentAt ?? null])).rows[0];
        createdIds.push(lead.id as string);
        created++;

        // First enquiry: the old system's primary source, medium, channel and campaign, kept as the raw triple.
        if (opts.channelGroupId || opts.campaign || x.sourceId || r.values.campaign) {
          await pool.query(
            `INSERT INTO lead_sources (organization_id, lead_id, rank, channel_id, source_id, medium_id, campaign, enquired_at)
             VALUES ($1,$2,1,$3,$4,$5,$6, coalesce($7::timestamptz, now()))`,
            [organizationId, lead.id, group?.channel_id ?? null, x.sourceId ?? group?.source_id ?? null, x.mediumId ?? null,
             nullIfUnknown(r.values.campaign) || opts.campaign, x.createdAt ?? null]);
        }
        // History that is honest about what it is: a creation and a stage at import, with no actor.
        const at = x.createdAt ?? new Date().toISOString();
        await pool.query(
          `INSERT INTO lead_activities (organization_id, lead_id, type, occurred_at, actor_kind, origin, touch_kind, body, payload)
           VALUES ($1,$2,'lead_created',$3,'system','import','system_event',$4,$5::jsonb)`,
          [organizationId, lead.id, at, `Imported from ${sys.replace(/_/g, ' ')} — no actor recorded.`, JSON.stringify({ imported: true, precision: x.createdAt ? 'import_date_only' : 'estimated' })]);
        if (stageId) {
          await pool.query(
            `INSERT INTO lead_activities (organization_id, lead_id, type, occurred_at, actor_kind, origin, touch_kind, body, to_stage_id, to_sub_stage_id, payload)
             VALUES ($1,$2,'stage_changed',now(),'system','import','system_event','Stage at import — imported, no actor.',$3,$4,$5::jsonb)`,
            [organizationId, lead.id, stageId, x.subStageId ?? null, JSON.stringify({ imported: true, precision: 'import_date_only' })]);
        }
        if (r.values.last_note) {
          await pool.query(
            `INSERT INTO lead_activities (organization_id, lead_id, type, occurred_at, actor_kind, origin, touch_kind, body, payload)
             VALUES ($1,$2,'note_added',now(),'system','import','system_event',$3,$4::jsonb)`,
            [organizationId, lead.id, r.values.last_note, JSON.stringify({ imported: true, author: 'unknown', time: 'unknown' })]);
        }
        if (owner) {
          await pool.query(
            `INSERT INTO ownership_spans (organization_id, lead_id, owner_id, from_at, reason, assigned_by_kind)
             VALUES ($1,$2,$3, coalesce($4::timestamptz, $5::timestamptz, now()), 'bulk_import','import')`,
            [organizationId, lead.id, owner, x.lastAssignmentAt ?? null, x.createdAt ?? null]);
        }
        // No basis for contact is on record for a migrated lead: say so instead of leaving it blank.
        await pool.query(
          `INSERT INTO consent_records (organization_id, lead_id, purpose, status, capture_channel, notice_version)
           SELECT $1,$2,p,'unknown_legacy','import_asserted','legacy'
             FROM unnest(ARRAY['whatsapp','sms','email_marketing','capi_meta_sharing','reactivation']) AS p`,
          [organizationId, lead.id]);
      } else if (r.existingId) {
        /* An update fills blanks; it does not overwrite. A feed is not more
           authoritative than what a counsellor typed after speaking to the person,
           and an importer that overwrites is an importer nobody is allowed to run
           twice. */
        await pool.query(
          `UPDATE leads
              SET first_name = coalesce(nullif(first_name,''), $2),
                  last_name  = coalesce(nullif(last_name,''),  $3),
                  email      = coalesce(nullif(email,''),      $4),
                  phone      = coalesce(nullif(phone,''),      $5),
                  alternate_phone = coalesce(nullif(alternate_phone,''), $6),
                  data = $7::jsonb || coalesce(data,'{}'::jsonb),
                  is_reenquiry = CASE WHEN $8 THEN true ELSE is_reenquiry END,
                  contact_suppressed_at = CASE WHEN $8 THEN NULL ELSE contact_suppressed_at END,
                  updated_at = now()
            WHERE id=$1 AND organization_id=$9`,
          [r.existingId, r.values.first_name || null, r.values.last_name || null,
           r.values.email || null, r.values.phone || null, r.values.alternate_phone || null,
           JSON.stringify(r.custom), r.action === 'reenquiry', organizationId]);
        updated++;
      }
    }
  }

  const errors = built.rows.filter((r) => r.action === 'error');
  const status = errors.length === 0 ? 'completed'
    : errors.length === built.rows.length ? 'failed' : 'partial';

  const run = (await pool.query(
    `INSERT INTO migration_runs
       (organization_id, file_name, journey_id, mapping, dedupe_on, on_duplicate,
        assign_to, assign_mode, channel_group_id, stage_id, campaign, dry_run, status,
        total_rows, created_count, updated_count, skipped_count, error_count,
        created_ids, actor_id)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20)
     RETURNING id`,
    [organizationId, opts.fileName, opts.journeyId, JSON.stringify(opts.mapping),
     opts.dedupeOn, opts.onDuplicate, opts.assignTo, opts.assignMode,
     opts.channelGroupId, opts.stageId, opts.campaign, opts.dryRun, status,
     built.counts.total,
     opts.dryRun ? built.counts.create : created,
     opts.dryRun ? built.counts.update + built.counts.reenquiry : updated,
     opts.dryRun ? built.counts.skip : skipped,
     errors.length, JSON.stringify(createdIds), actorId])).rows[0];

  for (const e of errors) {
    await pool.query(
      `INSERT INTO migration_errors (run_id, line, reason, row) VALUES ($1,$2,$3,$4::jsonb)`,
      [run.id, e.line, e.reason ?? 'Rejected.', JSON.stringify(e.cells)]);
  }

  return run.id as string;
}

export interface RollbackResult {
  ok: boolean;
  reason?: string;
  removed: number;
  kept: { id: string; reference: string }[];
}

/**
 * Undo a committed run.
 *
 * Lives here rather than in the server action for the same reason `plan` does:
 * the rule worth proving is "remove what this run created and nothing anybody has
 * since worked", and proving it should not require a signed-in session.
 *
 * Only the ids the run recorded are touched — never "everything imported that
 * day". A lead with activity beyond its own creation is somebody's afternoon, and
 * an undo that quietly deletes that is worse than no undo at all, so those are
 * kept and named.
 */
export async function rollback(organizationId: string, runId: string): Promise<RollbackResult> {
  const run = (await pool.query(
    `SELECT id, created_ids, dry_run, rolled_back_at FROM migration_runs
      WHERE id=$1 AND organization_id=$2`, [runId, organizationId])).rows[0];
  if (!run) return { ok: false, reason: 'That run is not in this organization.', removed: 0, kept: [] };
  if (run.dry_run) return { ok: false, reason: 'That was a dry run — it wrote nothing to undo.', removed: 0, kept: [] };
  if (run.rolled_back_at) return { ok: false, reason: 'That run has already been rolled back.', removed: 0, kept: [] };

  const ids = (run.created_ids ?? []) as string[];
  if (!ids.length) return { ok: false, reason: 'That run created nothing to remove.', removed: 0, kept: [] };

  const worked = (await pool.query(
    `SELECT l.id, l.reference FROM leads l
      WHERE l.id = ANY($1::uuid[]) AND l.organization_id=$2 AND l.deleted_at IS NULL
        AND ( EXISTS (SELECT 1 FROM lead_activities a
                       WHERE a.lead_id = l.id AND a.type <> 'lead_created')
              OR (l.assignee_id IS NOT NULL
                  AND l.updated_at > l.created_at + interval '1 minute') )`,
    [ids, organizationId])).rows as { id: string; reference: string }[];
  const keep = new Set(worked.map((r) => r.id));
  const removable = ids.filter((x) => !keep.has(x));

  if (removable.length) {
    for (const t of ['lead_activities', 'lead_sources', 'lead_preferences', 'lead_counters', 'lead_scores']) {
      await pool.query(`DELETE FROM ${t} WHERE lead_id = ANY($1::uuid[])`, [removable]);
    }
  }
  // Soft delete, matching how a lead is removed everywhere else — the reference
  // stays resolvable for anything that already quoted it.
  const removed = removable.length
    ? (await pool.query(
        `UPDATE leads SET deleted_at = now()
          WHERE id = ANY($1::uuid[]) AND organization_id=$2 AND deleted_at IS NULL
          RETURNING id`, [removable, organizationId])).rows.length
    : 0;

  await pool.query(
    `UPDATE migration_runs SET rolled_back_at = now(), status='rolled_back' WHERE id=$1`, [runId]);

  return { ok: true, removed, kept: worked };
}
