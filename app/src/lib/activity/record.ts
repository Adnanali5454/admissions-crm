/**
 * Activity ingestion — the single write path for anything that happens to a lead.
 *
 * Everything else is derived from here: counters, scores, automation triggers and
 * the audit trail. The product we replaced maintained counters on the lead record
 * and a separate event table, which is how a lead ended up with 676 calls logged
 * and no mechanism aware of the number.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { db, pool } from '@/db/client';
import * as s from '@/db/schema';
import { scoreActivity, applyDelta, decayEngagement, bandFor, type ScoringRule, type ScoreState } from '@/lib/scoring/engine';
import { OUTREACH_TYPES } from '@/lib/governance/contact';

export interface RecordActivityInput {
  organizationId: string;
  leadId: string;
  type: typeof s.activityTypeEnum.enumValues[number];
  actorId?: string | null;
  actorKind?: 'user' | 'automation' | 'system' | 'applicant';
  body?: string | null;
  occurredAt?: Date;
  /** Key into the scoring catalogue; defaults to `type`. */
  scoringKey?: string;
  direction?: 'incoming' | 'outgoing' | null;
  callStatus?: 'answered' | 'missed' | 'unanswered' | null;
  durationSeconds?: number | null;
  phoneUsed?: string | null;
  phoneSlot?: 'primary' | 'alternate' | null;
  fromStageId?: string | null;
  toStageId?: string | null;
  fromSubStageId?: string | null;
  toSubStageId?: string | null;
  payload?: Record<string, unknown>;
  /** What the call achieved: connected_interested | not_picked | … */
  callDisposition?: string | null;
  reasonCode?: string | null;
  origin?: 'ui' | 'api' | 'import' | 'webhook' | 'automation' | 'system_schedule';
  bulkActionId?: string | null;
}

/**
 * The one agreed definition of a touch: something a person did to move the lead.
 * An email opening, a message being delivered or an automation firing is not one —
 * the product this replaced let "Updated Date" move on those, so it could not say
 * when anybody last worked a lead.
 */
const HUMAN_TOUCH = new Set<string>([
  'call', 'note_added', 'stage_changed', 'followup_created', 'followup_completed',
  'email', 'sms', 'whatsapp', 'meeting', 'task_completed',
]);
export function isHumanTouch(type: string, actorKind: string, direction?: string | null): boolean {
  if (actorKind !== 'user') return false;
  if (!HUMAN_TOUCH.has(type)) return false;
  // An inbound message or call is the lead touching us, not us touching the lead.
  return direction !== 'incoming';
}

export interface RecordActivityResult {
  activityId: string;
  scoreDelta: number;
  engagement: number;
  fit: number;
  band: string;
}

/**
 * Record one thing that happened to a lead.
 *
 * This runs as a single transaction holding a per-lead advisory lock, for two
 * reasons. The score is a read-modify-write — load, apply a delta, store — so two
 * activities landing on the same lead at the same moment would otherwise both read
 * the old score and one would overwrite the other, letting the score drift away from
 * the log it is supposed to be derived from. And the event, the score and the
 * counters must move together: a crash between them would leave a lead whose counters
 * disagree with its own history, which is the precise failure this module exists to
 * prevent. The lock is taken on the lead, so activity on different leads is unaffected.
 */
export async function recordActivity(input: RecordActivityInput): Promise<RecordActivityResult> {
  const now = input.occurredAt ?? new Date();
  const scoringKey = input.scoringKey ?? deriveScoringKey(input);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [input.leadId]);

    // The lead id reached us from a caller. Writing an activity row stamped with this
    // organization against another organization's lead would corrupt both tenants,
    // so the pair is verified rather than trusted.
    const owned = await client.query(
      'SELECT 1 FROM leads WHERE id = $1 AND organization_id = $2',
      [input.leadId, input.organizationId],
    );
    if (!owned.rowCount) {
      await client.query('ROLLBACK');
      throw new Error(`Lead ${input.leadId} is not in organization ${input.organizationId}`);
    }

    const rules = await loadScoringRules(input.organizationId, client);
    const state = await loadScoreState(input.leadId, input.organizationId, now, client);
    // The previous CRM scores the stage a lead enters and the source it came from, not "a stage changed" or "a lead was created".
    let key = scoringKey;
    if (!input.scoringKey) {
      const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      if (input.type === 'stage_changed' && input.toStageId) {
        const st = (await client.query('SELECT name FROM stages WHERE id=$1', [input.toStageId])).rows[0];
        if (st) key = `stage_${slug(String(st.name))}`;
      } else if (input.type === 'lead_created') {
        const src = (await client.query('SELECT s.name FROM leads l JOIN sources s ON s.id=l.primary_source_id WHERE l.id=$1', [input.leadId])).rows[0];
        if (src) key = `source_${slug(String(src.name))}`;
      }
    }
    const delta = scoreActivity(key, rules, state);
    const nextState = applyDelta(state, delta, key);
    const points = delta.applied ? delta.points : 0;

    const activity = (await client.query(
      `INSERT INTO lead_activities (
         organization_id, lead_id, type, occurred_at, actor_id, actor_kind, body,
         direction, call_status, duration_seconds, phone_used, phone_slot,
         from_stage_id, to_stage_id, from_sub_stage_id, to_sub_stage_id, payload, score_delta,
         call_disposition, reason_code, origin, touch_kind, bulk_action_id)
       VALUES ($1,$2,$3::activity_type,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18,
               $19,$20,$21,$22,$23)
       RETURNING id`,
      [
        input.organizationId, input.leadId, input.type, now,
        input.actorId ?? null, input.actorKind ?? 'user', input.body ?? null,
        input.direction ?? null, input.callStatus ?? null, input.durationSeconds ?? null,
        input.phoneUsed ?? null, input.phoneSlot ?? null,
        input.fromStageId ?? null, input.toStageId ?? null,
        input.fromSubStageId ?? null, input.toSubStageId ?? null,
        JSON.stringify(input.payload ?? {}), points,
        input.callDisposition ?? null, input.reasonCode ?? null,
        input.origin ?? ((input.actorKind ?? 'user') === 'user' ? 'ui' : (input.actorKind === 'automation' ? 'automation' : 'system_schedule')),
        isHumanTouch(input.type, input.actorKind ?? 'user', input.direction) ? 'human_touch' : 'system_event',
        input.bulkActionId ?? null,
      ],
    )).rows[0];

    if (isHumanTouch(input.type, input.actorKind ?? 'user', input.direction)) {
      await client.query(
        `UPDATE leads SET first_touch_at = COALESCE(first_touch_at, $2), last_touch_at = $2,
                last_call_at = CASE WHEN $3 THEN $2 ELSE last_call_at END
          WHERE id = $1`,
        [input.leadId, now, input.type === 'call'],
      );
    }

    await client.query(
      `INSERT INTO lead_scores (lead_id, organization_id, fit, engagement, band, frozen, last_decayed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (lead_id) DO UPDATE SET
         fit = EXCLUDED.fit, engagement = EXCLUDED.engagement, band = EXCLUDED.band,
         last_decayed_at = EXCLUDED.last_decayed_at, updated_at = now()`,
      [input.leadId, input.organizationId, nextState.fit, nextState.engagement,
        bandFor(nextState.engagement), nextState.frozen, now],
    );

    // Counters are recomputed from the log inside the same transaction, so they can
    // never describe a history that is not committed alongside them.
    await refreshCounters(input.leadId, input.organizationId, client);

    await client.query('COMMIT');
    // Tell subscribed systems, after the commit so they never hear about something that rolled back.
    // Failures here must never fail the write that caused them.
    import('@/lib/webhooks/outbound').then(({ emitEvent }) =>
      emitEvent(input.organizationId, input.type === 'lead_created' ? 'lead_created' : 'lead_updated', input.leadId, { activity: input.type }),
    ).catch(() => {});
    return {
      activityId: activity.id,
      scoreDelta: points,
      engagement: nextState.engagement,
      fit: nextState.fit,
      band: bandFor(nextState.engagement),
    };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

function deriveScoringKey(i: RecordActivityInput): string {
  if (i.type === 'call') {
    if (i.direction === 'incoming') return i.callStatus === 'answered' ? 'call_inbound_answered' : 'call_inbound_missed';
    return i.callStatus === 'answered' ? 'call_outbound_answered' : 'call_outbound_unanswered';
  }
  return i.type;
}

type Q = Pick<PoolClient, 'query'>;

async function loadScoringRules(organizationId: string, q: Q = pool): Promise<Map<string, ScoringRule>> {
  const rows = (await q.query(
    `SELECT activity_key AS "activityKey", dimension, points, recurrence, enabled, support
       FROM scoring_rules WHERE organization_id = $1`, [organizationId],
  )).rows as { activityKey: string; dimension: string; points: number; recurrence: string; enabled: boolean; support: string }[];
  return new Map(rows.map((r) => [r.activityKey, {
    activityKey: r.activityKey,
    dimension: (r.dimension === 'fit' ? 'fit' : 'engagement'),
    points: r.points,
    recurrence: (r.recurrence === 'first_time_only' ? 'first_time_only' : 'every_time'),
    enabled: r.enabled,
    support: r.support,
  } as ScoringRule]));
}

async function loadScoreState(leadId: string, organizationId: string, now: Date, q: Q = pool): Promise<ScoreState> {
  const row = (await q.query(
    `SELECT fit, engagement, last_decayed_at AS "lastDecayedAt" FROM lead_scores WHERE lead_id = $1`,
    [leadId],
  )).rows[0] as { fit: number; engagement: number; lastDecayedAt: Date | null } | undefined;

  // A lead in a done stage has a closed score.
  const frozenRes = await q.query(
    `SELECT COALESCE(st.is_done, false) AS frozen
       FROM leads l LEFT JOIN stages st ON st.id = l.stage_id
      WHERE l.id = $1 AND l.organization_id = $2`,
    [leadId, organizationId],
  );
  const frozen = frozenRes.rows[0]?.frozen === true;

  const seenRes = await q.query(
    `SELECT DISTINCT type FROM lead_activities WHERE lead_id = $1`, [leadId],
  );
  const seen = new Set<string>(seenRes.rows.map((r: { type: string }) => r.type));

  if (!row) return { fit: 0, engagement: 0, frozen, lastDecayedAt: null, seen };
  return {
    fit: row.fit,
    engagement: decayEngagement(row.engagement, row.lastDecayedAt ?? null, now),
    frozen,
    lastDecayedAt: row.lastDecayedAt ?? null,
    seen,
  };
}

/** Rebuild every counter for a lead directly from the activity log. */
export async function refreshCounters(leadId: string, organizationId: string, q: Q = pool): Promise<void> {
  await q.query(
    `INSERT INTO lead_counters (
        lead_id, organization_id,
        incoming_answered, incoming_missed, outgoing_answered, outgoing_unanswered,
        total_call_seconds, sms_count, email_count, whatsapp_count, followups_completed,
        last_call_at, last_note_at, last_contact_at, contacts_last_24h, contacts_last_7d, updated_at)
     SELECT
        $1, $2,
        count(*) FILTER (WHERE type='call' AND direction='incoming' AND call_status='answered'),
        count(*) FILTER (WHERE type='call' AND direction='incoming' AND call_status<>'answered'),
        count(*) FILTER (WHERE type='call' AND direction='outgoing' AND call_status='answered'),
        count(*) FILTER (WHERE type='call' AND direction='outgoing' AND call_status<>'answered'),
        COALESCE(sum(duration_seconds) FILTER (WHERE type='call'), 0),
        count(*) FILTER (WHERE type='sms'),
        count(*) FILTER (WHERE type='email'),
        count(*) FILTER (WHERE type='whatsapp'),
        count(*) FILTER (WHERE type='followup_completed'),
        max(occurred_at) FILTER (WHERE type='call'),
        max(occurred_at) FILTER (WHERE type='note_added'),
        max(occurred_at) FILTER (WHERE type IN ('call','sms','email','whatsapp')),
        count(*) FILTER (WHERE type IN ('call','sms','email','whatsapp') AND occurred_at > now() - interval '24 hours'),
        count(*) FILTER (WHERE type IN ('call','sms','email','whatsapp') AND occurred_at > now() - interval '7 days'),
        now()
     FROM lead_activities WHERE lead_id = $1
     ON CONFLICT (lead_id) DO UPDATE SET
        incoming_answered = EXCLUDED.incoming_answered,
        incoming_missed = EXCLUDED.incoming_missed,
        outgoing_answered = EXCLUDED.outgoing_answered,
        outgoing_unanswered = EXCLUDED.outgoing_unanswered,
        total_call_seconds = EXCLUDED.total_call_seconds,
        sms_count = EXCLUDED.sms_count,
        email_count = EXCLUDED.email_count,
        whatsapp_count = EXCLUDED.whatsapp_count,
        followups_completed = EXCLUDED.followups_completed,
        last_call_at = EXCLUDED.last_call_at,
        last_note_at = EXCLUDED.last_note_at,
        last_contact_at = EXCLUDED.last_contact_at,
        contacts_last_24h = EXCLUDED.contacts_last_24h,
        contacts_last_7d = EXCLUDED.contacts_last_7d,
        updated_at = now()`,
    [leadId, organizationId],
  );

  // Keep the next-follow-up pointer in step with the follow-up table.
  await q.query(
    `UPDATE lead_counters SET next_follow_up_at = (
        SELECT min(due_at) FROM followups WHERE lead_id = $1 AND status = 'pending'
     ) WHERE lead_id = $1`,
    [leadId],
  );
}

/**
 * Move a lead's stage, enforcing the transition blacklist and the required-input
 * gates, and setting contact suppression when the destination is uncontactable.
 */
export async function changeStage(opts: {
  organizationId: string; leadId: string; stageId: string; subStageId?: string | null;
  actorId?: string | null; note?: string | null; followUpAt?: Date | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const [lead] = await db.select().from(s.leads)
    .where(and(eq(s.leads.id, opts.leadId), eq(s.leads.organizationId, opts.organizationId))).limit(1);
  if (!lead) return { ok: false, error: 'Lead not found' };

  const [target] = await db.select().from(s.stages)
    .where(and(eq(s.stages.id, opts.stageId), eq(s.stages.organizationId, opts.organizationId))).limit(1);
  if (!target) return { ok: false, error: 'Stage not found' };

  // A sub-stage only means something inside its own stage. Forms, automations and imports all land here.
  if (opts.subStageId) {
    const [chosen] = await db.select().from(s.subStages)
      .where(and(eq(s.subStages.id, opts.subStageId), eq(s.subStages.organizationId, opts.organizationId))).limit(1);
    if (!chosen || chosen.stageId !== opts.stageId) {
      return { ok: false, error: `That sub-stage does not belong to ${target.name}.` };
    }
    if (!chosen.active && opts.subStageId !== lead.subStageId) {
      return { ok: false, error: `The sub-stage ${chosen.name} is switched off.` };
    }
  }

  if (lead.stageId) {
    const [from] = await db.select().from(s.stages).where(eq(s.stages.id, lead.stageId)).limit(1);
    if (from && (from.cannotMoveTo ?? []).includes(opts.stageId)) {
      return { ok: false, error: `Moving from ${from.name} to ${target.name} is not permitted.` };
    }
  }
  if (target.noteRequired && !opts.note?.trim()) {
    return { ok: false, error: `${target.name} requires a note.` };
  }
  if (target.followUpRequired && !opts.followUpAt) {
    return { ok: false, error: `${target.name} requires a follow-up date.` };
  }

  let suppress = target.suppressesContact;
  if (opts.subStageId) {
    const [sub] = await db.select().from(s.subStages).where(eq(s.subStages.id, opts.subStageId)).limit(1);
    if (sub?.suppressesContact) suppress = true;
  }

  await db.update(s.leads).set({
    stageId: opts.stageId,
    subStageId: opts.subStageId ?? null,
    stageEnteredAt: new Date(),
    contactSuppressedAt: suppress ? new Date() : null,
    updatedAt: new Date(),
  }).where(eq(s.leads.id, opts.leadId));

  await recordActivity({
    organizationId: opts.organizationId, leadId: opts.leadId, type: 'stage_changed',
    actorId: opts.actorId ?? null, body: opts.note ?? null,
    fromStageId: lead.stageId, toStageId: opts.stageId,
    fromSubStageId: lead.subStageId, toSubStageId: opts.subStageId ?? null,
  });

  if (opts.note?.trim()) {
    await recordActivity({
      organizationId: opts.organizationId, leadId: opts.leadId, type: 'note_added',
      actorId: opts.actorId ?? null, body: opts.note,
    });
  }
  if (opts.followUpAt) {
    await db.insert(s.followups).values({
      organizationId: opts.organizationId, leadId: opts.leadId,
      assigneeId: lead.assigneeId, dueAt: opts.followUpAt, status: 'pending',
    });
    await refreshCounters(opts.leadId, opts.organizationId);
  }

  // Freeze or thaw the score with the stage.
  await db.update(s.leadScores).set({ frozen: target.isDone })
    .where(eq(s.leadScores.leadId, opts.leadId));

  return { ok: true };
}

export { OUTREACH_TYPES };
