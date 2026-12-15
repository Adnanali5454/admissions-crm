/**
 * The unified automation engine (finding B3).
 *
 * The product we replaced split this in two. "Rules" handled lead-arrival routing
 * and could do exactly two things — assign and move stage — with exactly one
 * condition operator. "Automation" handled everything afterwards with a proper DAG
 * and nine action types, but could not route. A new administrator had to know that
 * "assign the lead" lived on one screen and "message the lead" on another, and
 * neither screen mentioned the other.
 *
 * Here, lead arrival is a trigger like any other, and every trigger reaches the
 * same condition engine and the same action set.
 *
 * The engine is pure: side effects go through the injected `Ports`, so the whole
 * thing is testable without a database or a network.
 */
import { evaluateConditionSet, type ConditionSet, type FieldDescriptor } from '@/lib/conditions';

export type TriggerKey =
  | 'lead_created' | 'lead_updated' | 'stage_changed' | 'reenquiry'
  | 'payment_succeeded' | 'payment_failed'
  | 'inbound_message' | 'followup_missed' | 'sla_breached' | 'schedule';

export type ActionType =
  | 'assign' | 'assign_round_robin' | 'assign_least_loaded' | 'assign_last_owner' | 'enrol_lms' | 'open_finance_case'
  | 'move_stage' | 'set_field' | 'add_tag'
  | 'send_email' | 'send_sms' | 'send_whatsapp' | 'notify_user'
  | 'create_task' | 'create_followup'
  | 'webhook' | 'push_integration' | 'meta_capi'
  | 'wait' | 'branch';

export interface Action {
  id: string;
  type: ActionType;
  config: Record<string, unknown>;
  /** Ids of the next actions. Absent means "the next one in order". */
  next?: string[];
}

export interface Automation {
  id: string;
  name: string;
  trigger: TriggerKey;
  triggerConfig: Record<string, unknown>;
  conditions: ConditionSet | null;
  actions: Action[];
  priority: number;
  isRouting: boolean;
  active: boolean;
}

export interface TriggerEvent {
  trigger: TriggerKey;
  organizationId: string;
  leadId: string;
  /** The lead as the condition engine sees it. */
  record: Record<string, unknown>;
  /** For stage_changed. */
  fromStageId?: string | null;
  toStageId?: string | null;
  /** For payment triggers: registration_fee, course_fee or custom_payment, and the amount settled. */
  paymentType?: string | null;
  amount?: number | null;
  /** Values for template variables that only this event can supply (payment.receipt.*, payment.installment.*). */
  extra?: Record<string, string>;
  /**
   * Organisation configuration, addressed in any action's config as
   * `{{vars.KEY}}`. Supplied by the caller rather than fetched here so the engine
   * stays pure and a test can pin an exact set.
   */
  vars?: Record<string, string>;
  /** The field catalogue, so a branch can judge its own conditions against the record. */
  catalogue?: Map<string, FieldDescriptor>;
}

/** One arm of a branch: the first arm whose conditions hold runs its own actions, otherwise `otherwise` does. */
export interface BranchPath { label?: string; conditions: ConditionSet | null; actions: Action[] }

/** Everything the engine is allowed to do to the outside world. */
export interface Ports {
  /** The member who owned this lead before, if they can take it back (active, on duty, share above zero, under cap). */
  lastOwner?(leadId: string): Promise<string | null>;
  assign(leadId: string, membershipId: string | null, ctx?: {
    actorId?: string | null; actorKind?: 'user' | 'automation' | 'system';
    reason?: import('@/lib/leads/ownership').OwnershipReason; note?: string | null; approverId?: string | null;
  }): Promise<void>;
  /** Atomic: returns the next member and advances the cursor in one statement. */
  nextRoundRobin(automationId: string, pool: string[]): Promise<string | null>;
  leastLoaded(pool: string[]): Promise<string | null>;
  moveStage(leadId: string, stageId: string, subStageId?: string | null): Promise<void>;
  setField(leadId: string, fieldId: string, value: unknown): Promise<void>;
  addTag(leadId: string, tag: string): Promise<void>;
  /** `extra` carries values only the event knows, such as the payment a receipt is for. */
  send(channel: 'email' | 'sms' | 'whatsapp', leadId: string, templateId: string, extra?: Record<string, string>): Promise<void>;
  notify(membershipId: string, message: string): Promise<void>;
  createTask(leadId: string, title: string, dueInHours?: number): Promise<void>;
  createFollowup(leadId: string, dueInHours: number, message?: string): Promise<void>;
  webhook(url: string, payload: unknown): Promise<void>;
  pushIntegration(integrationId: string, leadId: string): Promise<void>;
  metaCapi(leadId: string, eventName: string): Promise<void>;
  /** Defer the rest of the run. Returns true if the run should stop here. */
  schedule(automationId: string, leadId: string, resumeAfterActionId: string, delayMs: number, runId?: string): Promise<boolean>;
  /** Whether outreach is currently permitted for this lead. */
  canContact(leadId: string): Promise<boolean>;
}

export interface StepResult { actionId: string; type: ActionType; status: 'done' | 'skipped' | 'failed'; detail?: string }
export interface RunResult {
  automationId: string;
  matched: boolean;
  status: 'done' | 'failed' | 'skipped' | 'deferred';
  steps: StepResult[];
  error?: string;
}

/** Select the automations that should run for an event, in priority order. */
export function selectAutomations(
  automations: Automation[],
  event: TriggerEvent,
  catalogue: Map<string, FieldDescriptor>,
  now: Date = new Date(),
): Automation[] {
  return automations
    .filter((a) => a.active && a.trigger === event.trigger)
    .filter((a) => matchesTriggerConfig(a, event))
    .filter((a) => evaluateConditionSet(a.conditions, event.record, catalogue, now))
    .sort((a, b) => a.priority - b.priority);
}

function matchesTriggerConfig(a: Automation, e: TriggerEvent): boolean {
  if (a.trigger === 'payment_succeeded' || a.trigger === 'payment_failed') {
    const want = a.triggerConfig.payment_type as string | undefined;
    if (want && e.paymentType && want !== e.paymentType) return false;
    const min = Number(a.triggerConfig.min_amount ?? 0);
    if (min > 0 && Number(e.amount ?? 0) < min) return false;
    return true;
  }
  if (a.trigger !== 'stage_changed') return true;
  const from = a.triggerConfig.fromStage as string | undefined;
  const to = a.triggerConfig.toStage as string | undefined;
  if (from && from !== e.fromStageId) return false;
  if (to && to !== e.toStageId) return false;
  return true;
}

/**
 * Routing rules are first-match-wins: once a lead has an owner, a second rule
 * must not silently reassign it. Every other trigger runs all matching automations.
 */
export function applyFirstMatchForRouting(selected: Automation[]): Automation[] {
  const routing = selected.filter((a) => a.isRouting);
  const rest = selected.filter((a) => !a.isRouting);
  return routing.length ? [routing[0], ...rest] : rest;
}

export async function runAutomation(
  automation: Automation,
  event: TriggerEvent,
  ports: Ports,
  startAfterActionId?: string,
): Promise<RunResult> {
  const steps: StepResult[] = [];
  let started = !startAfterActionId;

  for (const action of automation.actions) {
    if (!started) {
      if (action.id === startAfterActionId) started = true;
      continue;
    }
    try {
      const r = await executeAction(action, automation, event, ports);
      steps.push(r);
      if (r.status === 'failed') {
        return { automationId: automation.id, matched: true, status: 'failed', steps, error: r.detail };
      }
      if (action.type === 'wait' && r.status === 'done' && r.detail === 'deferred') {
        return { automationId: automation.id, matched: true, status: 'deferred', steps };
      }
    } catch (e) {
      steps.push({ actionId: action.id, type: action.type, status: 'failed', detail: String(e) });
      return { automationId: automation.id, matched: true, status: 'failed', steps, error: String(e) };
    }
  }
  return { automationId: automation.id, matched: true, status: 'done', steps };
}

const VAR_REF = /\{\{\s*vars\.([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

/**
 * Substitute `{{vars.KEY}}` through an action's configuration.
 *
 * Applied to every string in the config, at any depth, so a webhook URL, a
 * notification body and a header value all work the same way without each action
 * type having to remember to ask.
 *
 * An unknown key is left exactly as written. Replacing it with an empty string
 * would turn a missing token into a webhook POSTed with no credential at all,
 * which succeeds against some endpoints and is far harder to notice than a URL
 * with braces in it.
 */
export function interpolateConfig<T>(value: T, vars: Record<string, string> | undefined): T {
  if (!vars) return value;
  if (typeof value === 'string') {
    return value.replace(VAR_REF, (m, key: string) => (vars[key] ?? m)) as unknown as T;
  }
  if (Array.isArray(value)) return value.map((v) => interpolateConfig(v, vars)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = interpolateConfig(v, vars);
    return out as unknown as T;
  }
  return value;
}

/** Keys an action's configuration references, for the used-stamp and the editor. */
export function varsReferenced(actions: Action[]): string[] {
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string') { for (const m of v.matchAll(VAR_REF)) out.add(m[1]); return; }
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v && typeof v === 'object') Object.values(v as Record<string, unknown>).forEach(walk);
  };
  for (const a of actions) walk(a.config);
  return [...out];
}

async function executeAction(
  action: Action,
  automation: Automation,
  event: TriggerEvent,
  ports: Ports,
): Promise<StepResult> {
  const ok = (detail?: string): StepResult => ({ actionId: action.id, type: action.type, status: 'done', detail });
  const skip = (detail: string): StepResult => ({ actionId: action.id, type: action.type, status: 'skipped', detail });
  // Configured values are substituted once, here, rather than in each branch —
  // a branch that forgot would ship a literal "{{vars.TOKEN}}" to a provider.
  const c = interpolateConfig(action.config, event.vars);

  switch (action.type) {
    case 'assign': {
      const to = c.membershipId as string;
      if (!to) return skip('no membershipId configured');
      await ports.assign(event.leadId, to);
      return ok(to);
    }
    case 'assign_round_robin': {
      const pool = (c.pool as string[]) ?? [];
      if (!pool.length) return skip('empty assignment pool');
      const next = await ports.nextRoundRobin(automation.id, pool);
      if (!next) return skip('no eligible member — all paused or suspended');
      await ports.assign(event.leadId, next, { reason: 'new_lead_allocation' });
      return ok(next);
    }
    case 'assign_last_owner': {
      // Re-enquiries go back to whoever knew the lead — unless that person cannot take it
      // (paused, off duty, a zero share, or full), in which case the pool decides. A zero share
      // is honoured here too: the old product let a paused counsellor keep collecting re-enquiries.
      const back = (await ports.lastOwner?.(event.leadId)) ?? null;
      if (back) { await ports.assign(event.leadId, back, { reason: 'reenquiry_to_last_owner' }); return ok(back); }
      const pool = (c.pool as string[]) ?? [];
      if (!pool.length) return skip('last owner unavailable and no fallback pool');
      const next = await ports.nextRoundRobin(automation.id, pool);
      if (!next) return skip('last owner unavailable and nobody in the pool can take it');
      await ports.assign(event.leadId, next, { reason: 'reenquiry_owner_off_duty' });
      return ok(next);
    }
    case 'enrol_lms': {
      await ports.pushIntegration('lms', event.leadId);
      return ok('lms');
    }
    case 'open_finance_case': {
      const { openFinanceCase } = await import('@/lib/finance/cases');
      await openFinanceCase(event.organizationId, event.leadId);
      return ok('finance case');
    }
    case 'assign_least_loaded': {
      const pool = (c.pool as string[]) ?? [];
      if (!pool.length) return skip('empty assignment pool');
      const next = await ports.leastLoaded(pool);
      if (!next) return skip('no eligible member');
      await ports.assign(event.leadId, next, { reason: 'capacity_rebalance' });
      return ok(next);
    }
    case 'move_stage': {
      const stageId = c.stageId as string;
      if (!stageId) return skip('no stageId configured');
      await ports.moveStage(event.leadId, stageId, (c.subStageId as string) ?? null);
      return ok(stageId);
    }
    case 'set_field':
      await ports.setField(event.leadId, c.fieldId as string, c.value);
      return ok();
    case 'add_tag':
      await ports.addTag(event.leadId, c.tag as string);
      return ok();

    case 'send_email': case 'send_sms': case 'send_whatsapp': {
      const channel = action.type.replace('send_', '') as 'email' | 'sms' | 'whatsapp';
      // Automation is not exempt from contact governance. In the old system,
      // 22 active workflows messaged leads with no cap of any kind.
      if (!(await ports.canContact(event.leadId))) {
        return skip('blocked by contact governance');
      }
      await ports.send(channel, event.leadId, c.templateId as string, event.extra);
      return ok(channel);
    }

    case 'notify_user':
      await ports.notify(c.membershipId as string, String(c.message ?? ''));
      return ok();
    case 'create_task':
      await ports.createTask(event.leadId, String(c.title ?? 'Follow up'), Number(c.dueInHours ?? 24));
      return ok();
    case 'create_followup':
      await ports.createFollowup(event.leadId, Number(c.dueInHours ?? 24), c.message as string | undefined);
      return ok();
    case 'webhook':
      await ports.webhook(String(c.url), { leadId: event.leadId, trigger: event.trigger });
      return ok();
    case 'push_integration':
      await ports.pushIntegration(String(c.integrationId), event.leadId);
      return ok();
    case 'meta_capi':
      await ports.metaCapi(event.leadId, String(c.eventName ?? 'Lead'));
      return ok();

    case 'wait': {
      const ms = Number(c.delayMs ?? 0);
      if (ms <= 0) return ok('no delay');
      const deferred = await ports.schedule(automation.id, event.leadId, action.id, ms);
      return deferred ? ok('deferred') : ok('not deferred');
    }
    case 'branch': {
      const paths = (action.config.paths ?? []) as BranchPath[];
      const otherwise = (action.config.otherwise ?? []) as Action[];
      const chosen = paths.find((p) => !p.conditions || evaluateConditionSet(p.conditions, event.record, event.catalogue ?? new Map(), new Date()));
      const todo = chosen ? chosen.actions : otherwise;
      const label = chosen ? (chosen.label || 'a path') : 'the default path';
      const details: string[] = [];
      for (const inner of todo ?? []) {
        const r = await executeAction(inner, automation, event, ports);
        details.push(`${inner.type}: ${r.status}`);
        if (r.status === 'failed') return { actionId: action.id, type: action.type, status: 'failed', detail: `${label} → ${inner.type}: ${r.detail ?? 'failed'}` };
      }
      return ok(details.length ? `${label} → ${details.join(', ')}` : `${label} → nothing to do`);
    }
    default:
      return skip(`unknown action type ${action.type}`);
  }
}
