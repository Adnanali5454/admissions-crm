/**
 * Database-backed implementation of the automation engine's Ports.
 *
 * The round-robin cursor lives in its own table and is advanced with a single
 * atomic statement. In the product we replaced, the cursor was a field inside the
 * rule document itself (`metadata.RoundRobinKeyForLeadAssignment`), so every
 * inbound lead rewrote the rule — a write-contention hot spot and a lost-update
 * risk under concurrency.
 */
import { and, eq, sql } from 'drizzle-orm';
import { db, pool } from '@/db/client';
import * as s from '@/db/schema';
import type { Ports } from './engine';
import { recordActivity, changeStage } from '@/lib/activity/record';
import { canContact, DEFAULT_POLICY } from '@/lib/governance/contact';

export function makePorts(organizationId: string): Ports {
  /**
   * Who in this pool can take a lead right now: active, not paused, on duty, a share above
   * zero, access not expired, and under their open-lead cap. Zero means zero — for new leads
   * and for re-enquiries alike.
   */
  async function eligibleMembers(pool_: string[]) {
    if (!pool_.length) return [];
    const res = await pool.query(
      `SELECT m.id, m.allocation_weight AS weight, m.max_open_leads AS cap,
              (SELECT count(*)::int FROM leads l LEFT JOIN stages st ON st.id = l.stage_id
                WHERE l.assignee_id = m.id AND l.deleted_at IS NULL AND coalesce(st.is_done,false) = false) AS open
         FROM user_org_memberships m
        WHERE m.id = ANY($1::uuid[]) AND m.organization_id = $2 AND m.state = 'active'
          AND m.assignment_state = 'active' AND m.on_duty AND m.allocation_weight > 0
          AND (m.expires_at IS NULL OR m.expires_at > now())`,
      [pool_, organizationId]);
    return (res.rows as { id: string; weight: number; cap: number | null; open: number }[])
      .filter((r) => r.cap == null || r.open < r.cap)
      .map((r) => ({ id: r.id, weight: Number(r.weight) }));
  }

  return {
    async assign(leadId, membershipId, ctx) {
      // Every port is reached with an id the caller supplied; changeOwner re-reads the lead
      // under this organization before writing anything.
      const { changeOwner } = await import('@/lib/leads/ownership');
      await changeOwner({
        organizationId, leadId, toMembershipId: membershipId,
        actorId: ctx?.actorId ?? null,
        actorKind: ctx?.actorKind ?? 'automation',
        reason: ctx?.reason ?? 'new_lead_allocation',
        note: ctx?.note ?? null,
        approverId: ctx?.approverId ?? null,
      });
    },

    /**
     * Atomic round robin. One statement advances the cursor and returns the new
     * position, so two concurrent leads can never be handed the same counsellor.
     * Members whose assignment is paused are skipped — the old system had that
     * state in its audit log but exposed no way to honour it.
     */
    async nextRoundRobin(automationId, pool_) {
      const eligible = await eligibleMembers(pool_);
      if (!eligible.length) return null;
      // A weight of 2 takes two turns for every one of weight 1.
      const wheel = eligible.flatMap((e) => Array(Math.max(1, e.weight)).fill(e.id) as string[]);
      const res = await pool.query(
        `INSERT INTO assignment_cursors (automation_id, position) VALUES ($1, 1)
         ON CONFLICT (automation_id) DO UPDATE
           SET position = assignment_cursors.position + 1, updated_at = now()
         RETURNING position`,
        [automationId],
      );
      const position = Number(res.rows[0].position) - 1;
      return wheel[position % wheel.length];
    },

    async lastOwner(leadId) {
      const r = (await pool.query(
        `SELECT coalesce(l.previous_assignee_id, (SELECT owner_id FROM ownership_spans o WHERE o.lead_id=l.id AND o.owner_id IS NOT NULL ORDER BY from_at DESC OFFSET 1 LIMIT 1), l.assignee_id) AS who
           FROM leads l WHERE l.id=$1 AND l.organization_id=$2`, [leadId, organizationId])).rows[0];
      if (!r?.who) return null;
      const ok = await eligibleMembers([r.who]);
      return ok.length ? r.who : null;
    },

    async leastLoaded(pool_) {
      const eligible = await eligibleMembers(pool_);
      if (!eligible.length) return null;
      const res = await pool.query(
        `SELECT m.id, count(l.id) AS open_leads
           FROM user_org_memberships m
           LEFT JOIN leads l ON l.assignee_id = m.id AND l.deleted_at IS NULL
           LEFT JOIN stages st ON st.id = l.stage_id AND st.is_done = false
          WHERE m.id = ANY($1) GROUP BY m.id ORDER BY open_leads ASC LIMIT 1`,
        [eligible.map((e) => e.id)],
      );
      return res.rows[0]?.id ?? null;
    },

    async moveStage(leadId, stageId, subStageId) {
      const r = await changeStage({ organizationId, leadId, stageId, subStageId: subStageId ?? null });
      if (!r.ok) throw new Error(r.error);
    },

    async setField(leadId, fieldId, value) {
      await pool.query(
        `UPDATE leads SET data = jsonb_set(coalesce(data,'{}'::jsonb), $2, to_jsonb($3::text), true),
                          updated_at = now()
          WHERE id = $1 AND organization_id = $4`,
        [leadId, `{${fieldId}}`, String(value), organizationId],
      );
      await recordActivity({ organizationId, leadId, type: 'field_updated', actorKind: 'automation',
        payload: { fieldId, value } });
    },

    async addTag(leadId, tag) {
      await pool.query(
        `UPDATE leads SET data = jsonb_set(coalesce(data,'{}'::jsonb), '{tags}',
           coalesce(data->'tags','[]'::jsonb) || to_jsonb($2::text), true)
         WHERE id = $1 AND organization_id = $3`,
        [leadId, tag, organizationId],
      );
    },

    async send(channel, leadId, templateId, extra) {
      // Through the one outbound path, so the template is rendered, contact rules apply and the job carries a body.
      const { sendMessage } = await import('@/lib/messaging/outbound');
      const r = await sendMessage({ organizationId, leadId, channel, templateId, extra, actorId: null, actorKind: 'system' });
      if (!r.ok) throw new Error(`${channel} not sent: ${r.message}`);
    },

    async notify(membershipId, message) {
      await db.insert(s.jobs).values({
        organizationId, kind: 'notify', payload: { membershipId, message } as never,
      });
    },

    async createTask(leadId, title, dueInHours = 24) {
      const [lead] = await db.select({ a: s.leads.assigneeId }).from(s.leads)
        .where(and(eq(s.leads.id, leadId), eq(s.leads.organizationId, organizationId)));
      if (!lead) return;
      await db.insert(s.tasks).values({
        organizationId, leadId, assigneeId: lead?.a ?? null, title,
        dueAt: new Date(Date.now() + dueInHours * 3_600_000),
      });
      await recordActivity({ organizationId, leadId, type: 'task_created', actorKind: 'automation', body: title });
    },

    async createFollowup(leadId, dueInHours, message) {
      const [lead] = await db.select({ a: s.leads.assigneeId }).from(s.leads)
        .where(and(eq(s.leads.id, leadId), eq(s.leads.organizationId, organizationId)));
      if (!lead) return;
      await db.insert(s.followups).values({
        organizationId, leadId, assigneeId: lead?.a ?? null,
        dueAt: new Date(Date.now() + dueInHours * 3_600_000), message: message ?? null,
      });
      await recordActivity({ organizationId, leadId, type: 'followup_created', actorKind: 'automation', body: message ?? null });
    },

    async webhook(url, payload) {
      await db.insert(s.jobs).values({ organizationId, kind: 'webhook', payload: { url, payload } as never });
    },

    async pushIntegration(integrationId, leadId) {
      await db.insert(s.jobs).values({ organizationId, kind: 'push_integration', payload: { integrationId, leadId } as never });
      await recordActivity({ organizationId, leadId, type: 'integration_push', actorKind: 'automation',
        payload: { integrationId } });
    },

    async metaCapi(leadId, eventName) {
      await db.insert(s.jobs).values({ organizationId, kind: 'meta_capi', payload: { leadId, eventName } as never });
    },

    async schedule(automationId, leadId, resumeAfterActionId, delayMs, runId) {
      // The run id travels with the job so the resumed half finishes the run row the
      // first half opened. Without it the deferred run stayed 'running' for ever and
      // the two halves of one automation appeared as two unrelated rows in history.
      await db.insert(s.jobs).values({
        organizationId, kind: 'resume_automation',
        payload: { automationId, leadId, resumeAfterActionId, runId: runId ?? null } as never,
        runAt: new Date(Date.now() + delayMs),
      });
      return true;
    },

    async canContact(leadId) {
      const res = await pool.query(
        `SELECT c.contacts_last_24h, c.contacts_last_7d, c.last_contact_at,
                (l.contact_suppressed_at IS NOT NULL) AS suppressed
           FROM leads l LEFT JOIN lead_counters c ON c.lead_id = l.id
          WHERE l.id = $1 AND l.organization_id = $2`,
        [leadId, organizationId],
      );
      const r = res.rows[0];
      if (!r) return false;
      // The organisation's timezone, not a hardcoded one — a second tenant in
      // another country would otherwise inherit Kolkata's working day.
      const { localHourFor } = await import('@/lib/governance/clock');
      const localHour = await localHourFor(organizationId);
      return canContact({
        contactsLast24h: Number(r.contacts_last_24h ?? 0),
        contactsLast7d: Number(r.contacts_last_7d ?? 0),
        lastContactAt: r.last_contact_at ?? null,
        suppressed: r.suppressed === true,
        localHour,
      }, DEFAULT_POLICY).allowed;
    },
  };
}

/** Fire every automation bound to a trigger, logging each run. */
export async function dispatch(event: {
  trigger: string; organizationId: string; leadId: string;
  fromStageId?: string | null; toStageId?: string | null;
}): Promise<void> {
  const { selectAutomations, applyFirstMatchForRouting, runAutomation } = await import('./engine');
  const { loadCatalogue } = await import('@/lib/conditions');

  const rows = await db.select().from(s.automations)
    .where(and(eq(s.automations.organizationId, event.organizationId), eq(s.automations.active, true)));

  const record = await loadLeadRecord(event.leadId, event.organizationId);
  if (!record) return;

  const list = rows.map((r) => ({
    id: r.id, name: r.name, trigger: r.trigger as never, triggerConfig: r.triggerConfig as Record<string, unknown>,
    conditions: r.conditions as never, actions: (r.actions ?? []) as never,
    priority: r.priority, isRouting: r.isRouting, active: r.active,
  }));

  // Configuration is loaded once for the whole dispatch, not per action, and the
  // keys that actually got substituted are stamped afterwards — that stamp is the
  // only way anyone can tell later which secrets are still in use.
  const { resolveAll, markUsed } = await import('@/lib/vars/store');
  const { varsReferenced } = await import('./engine');
  const vars = await resolveAll(event.organizationId);

  const catalogue = await loadCatalogue(event.organizationId);
  // A payment trigger carries the kind and size of the payment it is about, so a rule written for
  // the registration fee does not fire on an instalment. Callers do not pass it; the latest payment on the lead is it.
  let paymentType: string | null = null; let amount: number | null = null;
  if (event.trigger === 'payment_succeeded' || event.trigger === 'payment_failed') {
    const pay = (await pool.query(
      `SELECT component::text AS component, amount FROM payments WHERE lead_id=$1 AND organization_id=$2
        ORDER BY coalesce(paid_at, created_at) DESC LIMIT 1`, [event.leadId, event.organizationId])).rows[0];
    if (pay) {
      paymentType = ({ registration: 'registration_fee', course: 'course_fee', installment: 'course_fee', application: 'application_fee' } as Record<string, string>)[pay.component] ?? 'custom_payment';
      amount = Number(pay.amount);
    }
  }
  let extra: Record<string, string> | undefined;
  if (paymentType) {
    const pay = (await pool.query(
      `SELECT p.id, p.amount, p.component::text AS component, p.provider, coalesce(p.paid_at, p.created_at) AS at, a.reference AS app_ref,
              (SELECT tn.name FROM lead_preferences lp JOIN taxonomy_nodes tn ON tn.id=lp.taxonomy_node_id WHERE lp.lead_id=p.lead_id ORDER BY lp.rank LIMIT 1) AS course,
              (SELECT reference FROM leads WHERE id=p.lead_id) AS lead_ref
         FROM payments p LEFT JOIN applications a ON a.id=p.application_id
        WHERE p.lead_id=$1 AND p.organization_id=$2 ORDER BY coalesce(p.paid_at, p.created_at) DESC LIMIT 1`, [event.leadId, event.organizationId])).rows[0];
    if (pay) {
      const amt = String(Number(pay.amount));
      extra = {
        'payment.installment.amount': amt, 'payment.fees.custom_amount': amt,
        'payment.receipt.receipt_id': String(pay.id).slice(0, 8).toUpperCase(),
        'payment.receipt.receipt_application_id': pay.app_ref ?? pay.lead_ref ?? '-',
        'payment.receipt.date': new Date(pay.at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
        'payment.receipt.receipt_payment_mode': pay.provider ?? 'Online',
        'payment.installment.course': pay.course ?? '-',
      };
    }
  }
  const evt = { ...event, trigger: event.trigger as never, record, vars, catalogue, paymentType, amount, extra } as never;
  const selected = applyFirstMatchForRouting(selectAutomations(list as never, evt, catalogue));
  for (const a of selected) {
    // The run row is opened before the automation runs so a deferred step can be tied
    // back to it, and so a crash mid-run leaves visible evidence rather than nothing.
    const [run] = await db.insert(s.automationRuns).values({
      organizationId: event.organizationId, automationId: a.id, leadId: event.leadId,
      status: 'running', matched: true, steps: [] as never,
    }).returning({ id: s.automationRuns.id });

    // One automation failing must not silently cancel every automation after it.
    let result;
    try {
      result = await runAutomation(a, evt, makePortsForRun(event.organizationId, run.id));
    } catch (e) {
      await db.update(s.automationRuns).set({
        status: 'failed', error: e instanceof Error ? e.message : String(e), finishedAt: new Date(),
      }).where(eq(s.automationRuns.id, run.id));
      continue;
    }

    await db.update(s.automationRuns).set({
      status: result.status === 'deferred' ? 'running' : result.status,
      steps: result.steps as never,
      error: result.error ?? null,
      finishedAt: result.status === 'deferred' ? null : new Date(),
    }).where(eq(s.automationRuns.id, run.id));

    const referenced = varsReferenced(a.actions as never);
    if (referenced.length) await markUsed(event.organizationId, referenced.map((k) => `vars.${k}`));
  }
}

/** Ports bound to a specific run, so a deferred step can name the run to resume. */
export function makePortsForRun(organizationId: string, runId: string): Ports {
  const base = makePorts(organizationId);
  return {
    ...base,
    schedule: (automationId, leadId, resumeAfterActionId, delayMs) =>
      base.schedule(automationId, leadId, resumeAfterActionId, delayMs, runId),
  };
}

/** Shape a lead for the condition engine — the same shape the SQL path produces. */
export async function loadLeadRecord(leadId: string, organizationId: string): Promise<Record<string, unknown> | null> {
  const res = await pool.query(
    `SELECT l.*, row_to_json(c) AS counters, row_to_json(sc) AS score
       FROM leads l
       LEFT JOIN lead_counters c ON c.lead_id = l.id
       LEFT JOIN lead_scores  sc ON sc.lead_id = l.id
      WHERE l.id = $1 AND l.organization_id = $2`,
    [leadId, organizationId],
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    ...r,
    stage: r.stage_id, sub_stage: r.sub_stage_id, assignee: r.assignee_id,
    source: r.primary_source_id, channel: r.primary_channel_id, medium: r.primary_medium_id,
    campaign: r.primary_campaign,
    counters: r.counters ?? {}, score: r.score ?? {},
  };
}
