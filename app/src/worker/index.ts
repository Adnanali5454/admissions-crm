/**
 * Job worker — Postgres-backed. No Redis, no platform queue service.
 *
 *   npm run worker
 *
 * Claims jobs with SKIP LOCKED so several workers can run side by side.
 * Failures back off exponentially and land in `dead` after maxAttempts rather
 * than disappearing — the product we replaced had no visible retry or
 * dead-letter path for a failed send at all.
 */
import { pool } from '@/db/client';
import { dispatch, makePorts } from '@/lib/automation/ports';
import { runAutomation } from '@/lib/automation/engine';
import { db } from '@/db/client';
import * as s from '@/db/schema';
import { and, eq, lte, sql } from 'drizzle-orm';

const POLL_MS = Number(process.env.WORKER_POLL_MS ?? 2000);
const BATCH = Number(process.env.WORKER_BATCH ?? 10);

type Job = { id: string; kind: string; payload: Record<string, unknown>; attempts: number; maxAttempts: number; organizationId: string | null };

async function claim(): Promise<Job[]> {
  const res = await pool.query(
    `UPDATE jobs SET state='running', locked_at=now(), attempts=attempts+1
      WHERE id IN (
        SELECT id FROM jobs
         WHERE state='queued' AND run_at <= now()
         ORDER BY run_at
         FOR UPDATE SKIP LOCKED
         LIMIT $1)
      RETURNING id, kind, payload, attempts, max_attempts, organization_id`,
    [BATCH],
  );
  return res.rows.map((r: Record<string, unknown>) => ({
    id: r.id as string, kind: r.kind as string,
    payload: (r.payload ?? {}) as Record<string, unknown>,
    attempts: Number(r.attempts), maxAttempts: Number(r.max_attempts),
    organizationId: (r.organization_id as string | null) ?? null,
  }));
}

async function succeed(id: string) {
  await pool.query(`UPDATE jobs SET state='done', locked_at=NULL WHERE id=$1`, [id]);
}

async function failJob(job: Job, error: unknown) {
  const msg = String(error).slice(0, 2000);
  if (job.attempts >= job.maxAttempts) {
    await pool.query(`UPDATE jobs SET state='dead', last_error=$2, locked_at=NULL WHERE id=$1`, [job.id, msg]);
    console.error(`[worker] job ${job.kind} ${job.id} dead after ${job.attempts} attempts: ${msg}`);
    return;
  }
  const backoffSec = Math.min(3600, 2 ** job.attempts * 15);
  await pool.query(
    `UPDATE jobs SET state='queued', last_error=$2, locked_at=NULL,
            run_at = now() + ($3 || ' seconds')::interval WHERE id=$1`,
    [job.id, msg, String(backoffSec)],
  );
  console.warn(`[worker] job ${job.kind} ${job.id} failed, retrying in ${backoffSec}s`);
}

/** The contact details a send needs, looked up once per job. */
async function contactFor(leadId: string | undefined): Promise<{ email: string | null; phone: string | null } | null> {
  if (!leadId) return null;
  const r = (await pool.query(`SELECT email, phone FROM leads WHERE id = $1`, [leadId])).rows[0];
  return r ?? null;
}

/** Reject loopback, link-local and RFC1918 targets for server-initiated requests. */
export function assertPublicHttpUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error(`Webhook URL is not a valid URL: ${raw}`); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error(`Webhook URL must be http(s): ${raw}`);
  }
  const h = u.hostname.toLowerCase();
  const blocked =
    h === 'localhost' || h === '::1' || h.endsWith('.localhost') || h.endsWith('.internal') ||
    /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h);
  if (blocked) throw new Error(`Webhook URL points at a private address: ${h}`);
  return u;
}

const handlers: Record<string, (job: Job) => Promise<void>> = {
  async resume_automation(job) {
    const { automationId, leadId, resumeAfterActionId, runId } = job.payload as Record<string, string>;
    const [a] = await db.select().from(s.automations).where(eq(s.automations.id, automationId));
    if (!a || !a.active) return;
    const { loadLeadRecord, makePortsForRun } = await import('@/lib/automation/ports');
    const record = await loadLeadRecord(leadId, a.organizationId);
    if (!record) return;
    // A run that defers again must keep pointing at the same run row.
    const ports = runId ? makePortsForRun(a.organizationId, runId) : makePorts(a.organizationId);
    const result = await runAutomation(
      { id: a.id, name: a.name, trigger: a.trigger as never, triggerConfig: a.triggerConfig as never,
        conditions: a.conditions as never, actions: (a.actions ?? []) as never,
        priority: a.priority, isRouting: a.isRouting, active: a.active },
      { trigger: a.trigger as never, organizationId: a.organizationId, leadId, record },
      ports, resumeAfterActionId,
    );
    // Finish the run the deferred half opened, rather than opening a second one.
    const patch = {
      status: (result.status === 'deferred' ? 'running' : result.status) as never,
      steps: result.steps as never,
      error: result.error ?? null,
      finishedAt: result.status === 'deferred' ? null : new Date(),
    };
    if (runId) {
      await db.update(s.automationRuns).set(patch).where(eq(s.automationRuns.id, runId));
    } else {
      await db.insert(s.automationRuns).values({
        organizationId: a.organizationId, automationId: a.id, leadId,
        matched: true, ...patch,
      });
    }
  },

  /* ── outbound, through whatever the organization has connected ──
     A provider that is not configured throws NotConfigured, which leaves the job
     queued and retrying. That is deliberate: a message the counsellor believes was
     sent is worse than one that is visibly still waiting.                        */

  async send_email(job) {
    const { organizationId, to, subject, body, leadId } = job.payload as Record<string, string>;
    const { sendEmail } = await import('@/lib/integrations/send');
    const address = to ?? (await contactFor(leadId))?.email;
    if (!address) throw new Error('No email address for this recipient.');
    const id = await sendEmail(organizationId ?? job.organizationId!, address, subject ?? '(no subject)', body ?? '');
    console.log(`[worker] send_email → ${address} (${id})`);
  },

  async send_sms(job) {
    const { organizationId, to, body, leadId } = job.payload as Record<string, string>;
    const { sendSms } = await import('@/lib/integrations/send');
    const number = to ?? (await contactFor(leadId))?.phone;
    if (!number) throw new Error('No phone number for this recipient.');
    const id = await sendSms(organizationId ?? job.organizationId!, number, body ?? '');
    await stampProvider((job.payload as Record<string, string>).activityId, id);
    console.log(`[worker] send_sms → ${number} (${id})`);
  },

  async send_whatsapp(job) {
    const { organizationId, to, body, leadId } = job.payload as Record<string, string>;
    const { sendWhatsapp } = await import('@/lib/integrations/send');
    const number = to ?? (await contactFor(leadId))?.phone;
    if (!number) throw new Error('No phone number for this recipient.');
    const id = await sendWhatsapp(organizationId ?? job.organizationId!, number, body ?? '');
    await stampProvider((job.payload as Record<string, string>).activityId, id);
    console.log(`[worker] send_whatsapp → ${number} (${id})`);
  },

  async notify(job) { console.log('[worker] notify', job.payload); },

  /** A Meta lead whose fetch failed the first time is retried here. */
  async meta_leadgen_fetch(job) {
    const { processLeadgen } = await import('@/lib/inbound/meta');
    const r = await processLeadgen(job.organizationId!, job.payload as never);
    if (r.kind === 'retry') throw new Error(r.reason);
  },

  /** Retention, erasure, expiring access, and the daily tamper-evidence hash of the audit log. */
  async sweep_housekeeping() {
    await pool.query(`DELETE FROM raw_payloads WHERE purge_after < now()`);
    await pool.query(`DELETE FROM login_attempts WHERE at < now() - interval '30 days'`);
    await pool.query(`DELETE FROM intake_log WHERE at < now() - interval '90 days'`);
    await pool.query(`DELETE FROM notifications WHERE read_at IS NOT NULL AND read_at < now() - interval '60 days'`);
    // Time-boxed access: a grant or partner membership past its expiry stops working on its own.
    await pool.query(`UPDATE access_grants SET revoked_at=now() WHERE revoked_at IS NULL AND expires_at < now()`);
    await pool.query(
      `UPDATE user_org_memberships SET state='suspended'
        WHERE expires_at IS NOT NULL AND expires_at < now() AND state='active'`);
    // Retention: unconverted leads past the organisation's window have their personal data removed.
    const { eraseLead } = await import('@/lib/privacy/erasure');
    for (const o of (await pool.query(`SELECT id, settings FROM organizations`)).rows) {
      const months = Number(o.settings?.retention_months_unconverted ?? 0);
      if (!months) continue;
      const old = (await pool.query(
        `SELECT l.id FROM leads l JOIN stages st ON st.id = l.stage_id
          WHERE l.organization_id=$1 AND l.deleted_at IS NULL AND l.pii_purged_at IS NULL
            AND st.is_done = true AND coalesce(st.is_enrollment,false) = false
            AND l.stage_entered_at < now() - ($2 || ' months')::interval LIMIT 200`, [o.id, String(months)])).rows;
      for (const l of old) await eraseLead(o.id, l.id, null, `retention: unconverted for ${months} months`);
      if (old.length) console.log(`[worker] retention purged ${old.length} leads`);
    }
    const { sweepErasures } = await import('@/lib/privacy/erasure');
    const erased = await sweepErasures();
    if (erased) console.log(`[worker] erased ${erased} leads on request`);
    // Hash yesterday's audit rows so an edit made outside the app is detectable later.
    const orgs = (await pool.query(`SELECT id FROM organizations`)).rows;
    for (const o of orgs) {
      const day = (await pool.query(`SELECT (current_date - 1) AS d`)).rows[0].d;
      const rows = (await pool.query(
        `SELECT id, occurred_at, category, action, entity_id, actor_id, changes FROM audit_log
          WHERE organization_id=$1 AND occurred_at >= $2::date AND occurred_at < $2::date + 1 ORDER BY occurred_at, id`, [o.id, day])).rows;
      const { createHash } = await import('node:crypto');
      const h = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
      await pool.query(
        `INSERT INTO audit_hashes (organization_id, day, row_count, sha256) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [o.id, day, rows.length, h]);
    }
  },

  /**
   * Installment reminders: seven days before each due date the student is emailed, and twenty-four
   * hours before they are emailed again and the lead's owner is told in the app. Each step is
   * marked on the payment so a restart cannot send it twice.
   */
  async sweep_installments() {
    const { sendMessage } = await import('@/lib/messaging/outbound');
    const { notify } = await import('@/lib/notifications/notify');
    const rows = (await pool.query(
      `SELECT p.id, p.organization_id, p.lead_id, p.amount, p.due_at, p.pre_due_reminders, p.installment_no, p.link_url, l.assignee_id, l.first_name
         FROM payments p JOIN leads l ON l.id=p.lead_id
        WHERE p.status='pending' AND p.installment_no IS NOT NULL AND p.due_at IS NOT NULL
          AND p.due_at > now() AND p.due_at < now() + interval '7 days' AND p.pre_due_reminders < 2 LIMIT 200`)).rows;
    for (const r of rows) {
      const hoursLeft = (new Date(r.due_at).getTime() - Date.now()) / 3_600_000;
      const step = hoursLeft <= 24 ? 2 : 1;
      if (r.pre_due_reminders >= step) continue;
      const body = `Hi ${r.first_name ?? ''}, installment ${r.installment_no} of ${r.amount} is due on ${new Date(r.due_at).toDateString()}.${r.link_url ? ` Pay here: ${r.link_url}` : ''}`;
      const out = await sendMessage({
        organizationId: r.organization_id, leadId: r.lead_id, channel: 'email', actorId: null, actorKind: 'system',
        subject: 'Installment due soon', body, promotional: false,
      });
      if (!out.ok && out.code !== 'no_address') continue; // governance said wait; the next sweep tries again
      await pool.query(`UPDATE payments SET pre_due_reminders=$2 WHERE id=$1`, [r.id, step]);
      if (step === 2) {
        await notify({ organizationId: r.organization_id, membershipId: r.assignee_id, kind: 'system', title: 'An installment is due within 24 hours', link: `/leads/${r.lead_id}?tab=payments` });
      }
    }
  },

  /** Deliver queued outbound webhooks (signed, retried 10 s, 60 s, 5 min). */
  async deliver_webhooks() {
    const { deliverQueued } = await import('@/lib/webhooks/outbound');
    const n = await deliverQueued();
    if (n) console.log(`[worker] delivered ${n} webhooks`);
  },

  /** Scheduled report emails due now. */
  async send_report_schedules() {
    const { runDueSchedules } = await import('@/lib/reports/schedule');
    const n = await runDueSchedules();
    if (n) console.log(`[worker] sent ${n} scheduled reports`);
  },

  async meta_capi(job) {
    const { leadId, eventName } = job.payload as Record<string, string>;
    const { sendMetaConversion } = await import('@/lib/integrations/send');
    const lead = await contactFor(leadId);
    if (!lead) throw new Error('Lead not found.');
    // Consent and age come first: nothing about a minor, or about someone who withdrew, goes to an ad platform.
    const { consentVerdict } = await import('@/lib/consent/ledger');
    const verdict = await consentVerdict(leadId, job.organizationId!, 'capi_meta_sharing');
    if (!verdict.ok) {
      await pool.query(
        `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_kind, changes, reason)
         VALUES ($1,'Consent','Blocked',$2,'system','[]'::jsonb,$3)`,
        [job.organizationId, leadId, `conversion event "${eventName}" not sent: ${verdict.message}`]);
      console.log(`[worker] meta_capi ${eventName} blocked for ${leadId}: ${verdict.code}`);
      return;
    }
    const gen = (await pool.query(
      `SELECT leadgen_id FROM lead_sources WHERE lead_id=$1 AND leadgen_id IS NOT NULL ORDER BY rank LIMIT 1`, [leadId])).rows[0];
    const r = await sendMetaConversion(job.organizationId!, eventName ?? 'Lead', { ...lead, leadgenId: gen?.leadgen_id ?? null });
    console.log(`[worker] meta_capi ${eventName} → ${r}`);
  },

  async push_integration(job) {
    const { integrationId, leadId } = job.payload as Record<string, string>;
    const { credentialsFor } = await import('@/lib/integrations/store');
    const id = integrationId ?? 'meta_audiences';
    const c = await credentialsFor(job.organizationId!, id);
    if (!c) throw new Error(`${id} is not connected yet.`);
    if (id === 'lms') {
      // Only what the LMS needs to create the learner: no notes, no call history, no consent detail.
      const lead = (await pool.query(
        `SELECT l.id, l.reference, l.first_name, l.last_name, l.email, l.phone, tn.name AS course
           FROM leads l LEFT JOIN lead_preferences lp ON lp.lead_id=l.id AND lp.rank=1 LEFT JOIN taxonomy_nodes tn ON tn.id=lp.taxonomy_node_id
          WHERE l.id=$1 AND l.organization_id=$2`, [leadId, job.organizationId])).rows[0];
      if (!lead) throw new Error('Lead not found.');
      const { assertPublicUrl } = await import('@/lib/webhooks/outbound');
      const base = assertPublicUrl(c.all.api_url);
      const res = await fetch(new URL('/learners/enrol', base), {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': c.all.api_key },
        body: JSON.stringify({ reference: lead.reference, first_name: lead.first_name, last_name: lead.last_name, email: lead.email, phone: lead.phone, course: lead.course, source: 'admissions-crm' }),
        signal: AbortSignal.timeout(15_000),
      });
      const out = await res.json().catch(() => ({})) as { learner_id?: string; id?: string };
      if (!res.ok) throw new Error(`LMS refused the enrolment (${res.status}).`);
      const ref = out.learner_id ?? out.id ?? 'enrolled';
      await pool.query(`UPDATE finance_cases SET lms_enrolment_ref=$2 WHERE lead_id=$1`, [leadId, ref]);
      await pool.query(`UPDATE leads SET external_ids = external_ids || jsonb_build_object('lms_learner_id', $2::text) WHERE id=$1`, [leadId, ref]);
      const { recordActivity } = await import('@/lib/activity/record');
      await recordActivity({ organizationId: job.organizationId!, leadId, type: 'integration_push', actorKind: 'system', origin: 'automation', body: `Enrolled in the LMS (${ref}).` });
      console.log(`[worker] lms enrolment for ${leadId}: ${ref}`);
      return;
    }
    // Any other integration is reached through outbound webhooks, which sign, retry and log.
    const { emitEvent } = await import('@/lib/webhooks/outbound');
    await emitEvent(job.organizationId!, 'lead_updated', leadId, { pushedTo: id });
  },

  async retarget_audience(job) {
    const { leadId, platform, audience } = job.payload as Record<string, string>;
    const { addToAudience } = await import('@/lib/integrations/send');
    const lead = await contactFor(leadId);
    if (!lead) throw new Error('Lead not found.');
    const r = await addToAudience(
      job.organizationId!, (platform ?? 'meta') as 'meta' | 'google' | 'snapchat',
      audience, lead);
    console.log(`[worker] retarget_audience ${platform}/${audience} → ${r}`);
  },

  async ai_agent_call(job) {
    const { leadId, script } = job.payload as Record<string, string>;
    const { placeAgentCall } = await import('@/lib/integrations/send');
    const lead = await contactFor(leadId);
    if (!lead) throw new Error('Lead not found.');
    const ref = await placeAgentCall(job.organizationId!, script ?? '', lead);
    // An AI call is a contact attempt and is written to the timeline as one, so it
    // counts against the same cap a counsellor is held to rather than sitting
    // outside governance where nobody can see it.
    await pool.query(
      `INSERT INTO lead_activities (organization_id, lead_id, type, body)
       VALUES ($1,$2,'call',$3)`,
      [job.organizationId, leadId, `AI agent call placed (${ref})${script ? ` — script "${script}"` : ''}.`]);
    console.log(`[worker] ai_agent_call → ${ref}`);
  },

  async webhook(job) {
    const { url, payload } = job.payload as { url: string; payload: unknown };
    // An automation's webhook target is configuration, but configuration is not the
    // same as trusted: an outbound POST from the server can otherwise be pointed at
    // the private network or the cloud metadata endpoint.
    assertPublicHttpUrl(url);
    const res = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`webhook ${url} returned ${res.status}`);
  },

  /** Escalate follow-ups that were missed — the old system counted them and stopped. */
  async sweep_followups() {
    // escalated_at is stamped in the same statement that raises the escalation.
    // It existed on the record and was written by nothing, so the product said
    // misses escalate and could not show which ones had.
    const missed = await pool.query(
      `UPDATE followups f SET status='missed', escalated_at=now(), missed_at=now(),
              owner_at_due_id = (SELECT l.assignee_id FROM leads l WHERE l.id = f.lead_id)
        WHERE f.status='pending' AND f.due_at < now() - interval '1 hour'
        RETURNING f.id, f.lead_id, f.organization_id, f.assignee_id`,
    );
    const { notify } = await import('@/lib/notifications/notify');
    for (const f of missed.rows) {
      await db.insert(s.jobs).values({
        organizationId: f.organization_id, kind: 'notify',
        payload: { membershipId: f.assignee_id, message: `Follow-up missed on lead ${f.lead_id}` } as never,
      });
      await notify({
        organizationId: f.organization_id, membershipId: f.assignee_id, kind: 'followup_missed',
        title: 'Follow-up missed', body: 'A follow-up passed its time without being done.', link: `/leads/${f.lead_id}?tab=followups`,
      });
    }
    if (missed.rowCount) console.log(`[worker] marked ${missed.rowCount} follow-ups missed`);
  },

  /** Stage SLA breaches raise an automation trigger rather than a silent counter. */
  async sweep_sla() {
    // Raise each breach once. The marker re-arms by itself when the lead next enters a stage,
    // because stage_entered_at then moves past it. The clock counts working hours only: a lead
    // that arrives at 21:00 has not been neglected by 07:00.
    const { loadCalendar, workingMinutesBetween } = await import('@/lib/governance/business-hours');
    const { notify } = await import('@/lib/notifications/notify');
    const candidates = await pool.query(
      `SELECT l.id, l.organization_id, l.stage_id, l.assignee_id, l.stage_entered_at, st.sla_hours
         FROM leads l JOIN stages st ON st.id = l.stage_id
        WHERE st.sla_hours IS NOT NULL AND st.is_done = false
          AND l.stage_entered_at < now() - (st.sla_hours || ' hours')::interval
          AND l.deleted_at IS NULL
          AND (l.sla_breach_raised_at IS NULL OR l.sla_breach_raised_at < l.stage_entered_at)
        LIMIT 500`);
    const cals = new Map<string, Awaited<ReturnType<typeof loadCalendar>>>();
    let raised = 0;
    for (const l of candidates.rows) {
      if (!cals.has(l.organization_id)) cals.set(l.organization_id, await loadCalendar(l.organization_id));
      const mins = workingMinutesBetween(new Date(l.stage_entered_at), new Date(), cals.get(l.organization_id)!);
      if (mins < Number(l.sla_hours) * 60) continue;
      await pool.query(`UPDATE leads SET sla_breach_raised_at = now() WHERE id=$1`, [l.id]);
      await notify({
        organizationId: l.organization_id, membershipId: l.assignee_id, kind: 'sla_breached',
        title: 'A lead breached its stage SLA', link: `/leads/${l.id}`,
      });
      await dispatch({ trigger: 'sla_breached', organizationId: l.organization_id, leadId: l.id });
      raised++;
    }
    if (raised) console.log(`[worker] ${raised} SLA breaches dispatched`);
  },

  /**
   * First-touch SLA with escalation. A lead nobody has touched inside the window warns its
   * owner; at twice the window it warns the owner's manager; at three times it is taken off
   * the owner and given to the next person on duty. Each step happens once and is recorded.
   */
  async sweep_first_touch() {
    const { loadCalendar, workingMinutesBetween } = await import('@/lib/governance/business-hours');
    const { notify } = await import('@/lib/notifications/notify');
    const orgs = (await pool.query(`SELECT id, settings FROM organizations`)).rows;
    for (const o of orgs) {
      const sla = Number(o.settings?.first_touch_sla_minutes ?? 60);
      if (!sla) continue;
      const cal = await loadCalendar(o.id);
      const rows = (await pool.query(
        `SELECT l.id, l.assignee_id, l.created_at, l.first_touch_escalation, m.manager_membership_id
           FROM leads l LEFT JOIN user_org_memberships m ON m.id = l.assignee_id
          WHERE l.organization_id=$1 AND l.deleted_at IS NULL AND l.first_touch_at IS NULL AND l.assignee_id IS NOT NULL
            AND l.created_at > now() - interval '3 days' AND l.first_touch_escalation < 3
            AND l.journey_id IN (SELECT id FROM journeys WHERE key='lead')
            AND l.creation_source NOT LIKE 'import_%'   -- migrated history has no touch record: its age is not an SLA breach
          LIMIT 300`, [o.id])).rows;
      for (const l of rows) {
        const mins = workingMinutesBetween(new Date(l.created_at), new Date(), cal);
        const level = mins >= sla * 3 ? 3 : mins >= sla * 2 ? 2 : mins >= sla ? 1 : 0;
        if (level <= l.first_touch_escalation) continue;
        await pool.query(`UPDATE leads SET first_touch_escalation=$2 WHERE id=$1`, [l.id, level]);
        if (level === 1) {
          await notify({ organizationId: o.id, membershipId: l.assignee_id, kind: 'sla_breached', title: 'New lead not touched yet', body: `${sla} working minutes have passed.`, link: `/leads/${l.id}` });
        } else if (level === 2) {
          await notify({ organizationId: o.id, membershipId: l.manager_membership_id ?? l.assignee_id, kind: 'sla_breached', title: 'A lead is still untouched', body: `${sla * 2} working minutes with no first touch.`, link: `/leads/${l.id}` });
        } else {
          const next = (await pool.query(
            `SELECT m.id FROM user_org_memberships m
               LEFT JOIN leads x ON x.assignee_id = m.id AND x.deleted_at IS NULL AND x.first_touch_at IS NULL
              WHERE m.organization_id=$1 AND m.state='active' AND m.assignment_state='active' AND m.on_duty AND m.allocation_weight > 0
                AND m.id <> $2 AND m.role_id IN (SELECT id FROM roles WHERE name IN ('Counsellor'))
              GROUP BY m.id ORDER BY count(x.id), random() LIMIT 1`, [o.id, l.assignee_id])).rows[0];
          if (next) {
            const { changeOwner } = await import('@/lib/leads/ownership');
            await changeOwner({ organizationId: o.id, leadId: l.id, toMembershipId: next.id, actorKind: 'system', reason: 'sla_escalation_repool', note: `No first touch after ${sla * 3} working minutes` });
          }
        }
      }
    }
  },

  /**
   * The dunning ladder.
   *
   * Walks every unpaid fee with a due date and sends at most the one rung it is owed.
   * `payments.reminders_sent` is incremented only when a message was actually
   * accepted, so a refusal — a lead at its cap, in a suppressed stage, or with no
   * number — leaves the ladder where it is and the rung is offered again next sweep
   * rather than being silently burned.
   *
   * The counter is also what makes the sweep idempotent: running it twice in a minute
   * sends nothing the second time. That mattered enough to fix once already, when an
   * un-marked SLA sweep raised thirty-four notifications a minute forever.
   */
  async sweep_dunning() {
    const { runDunningSweep } = await import('@/lib/messaging/dunning-sweep');
    const r = await runDunningSweep();
    if (r.sent || r.held) console.log(`[worker] dunning: ${r.sent} sent, ${r.held} held back`);
  },

  /** Nightly engagement decay so scores reflect recency (finding A3). */
  async decay_scores() {
    const res = await pool.query(
      `UPDATE lead_scores
          SET engagement = round(engagement * power(0.5,
                  EXTRACT(EPOCH FROM (now() - coalesce(last_decayed_at, now()))) / 86400.0 / 30.0)),
              last_decayed_at = now(), updated_at = now()
        WHERE frozen = false
          AND coalesce(last_decayed_at, now()) < now() - interval '1 day'`,
    );
    // Bands come from the scoring engine, not from literals duplicated here — the two
    // drifting apart would put a lead in one band on the list and another in a rule.
    const { BANDS } = await import('@/lib/scoring/engine');
    await pool.query(
      `UPDATE lead_scores SET band = CASE
          WHEN engagement >= $1 THEN 'hot' WHEN engagement >= $2 THEN 'warm' ELSE 'cold' END`,
      [BANDS.hot, BANDS.warm],
    );
    if (res.rowCount) console.log(`[worker] decayed ${res.rowCount} scores`);
  },
};

async function tick() {
  const jobs = await claim();
  for (const job of jobs) {
    const handler = handlers[job.kind];
    if (!handler) { await failJob(job, `no handler for kind "${job.kind}"`); continue; }
    try { await handler(job); await succeed(job.id); }
    catch (e) { await failJob(job, e); }
  }
}

async function enqueueSweeps() {
  for (const kind of ['sweep_followups', 'sweep_sla', 'sweep_first_touch', 'sweep_dunning', 'sweep_installments', 'decay_scores', 'deliver_webhooks', 'send_report_schedules', 'sweep_housekeeping']) {
    await pool.query(
      `INSERT INTO jobs (kind, payload, run_at)
       SELECT $1, '{}'::jsonb, now()
        WHERE NOT EXISTS (SELECT 1 FROM jobs WHERE kind=$1 AND state IN ('queued','running'))`,
      [kind],
    );
  }
}

/** Remember the provider's id for a send, so its delivery receipt can find the right timeline entry. */
async function stampProvider(activityId: string | undefined, providerId: string) {
  if (!activityId) return;
  await pool.query(
    `UPDATE lead_activities SET payload = payload || jsonb_build_object('providerMessageId', $2::text, 'delivery', 'sent')
      WHERE id=$1`, [activityId, providerId]);
}

async function main() {
  console.log(`[worker] started — polling every ${POLL_MS}ms`);
  let since = 0;
  for (;;) {
    try {
      if (Date.now() - since > 60_000) { await enqueueSweeps(); since = Date.now(); }
      await tick();
    } catch (e) {
      console.error('[worker] tick failed', e);
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

if (process.argv[1]?.includes('worker')) main();
export { tick, handlers };
