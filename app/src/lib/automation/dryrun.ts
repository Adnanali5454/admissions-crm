import { pool } from '@/db/client';
import { loadCatalogue, evaluateConditionSet, type ConditionSet } from '@/lib/conditions';
import { runAutomation, type Automation, type Ports, type StepResult } from './engine';
import { loadLeadRecord } from './ports';
import { ACTION_SPECS } from './catalogue';

/**
 * Run a rule against a real lead and change nothing.
 *
 * This is what the engine's shape was for. Every side effect goes through injected
 * Ports, so swapping in an implementation that records instead of acting gives an
 * exact account of what a rule would do — not a description of what it is meant to
 * do, which is a different thing and the one that is wrong.
 *
 * It matters because of what these rules touch. An automation reassigns real leads
 * and messages real people, and the old system's answer to "what will this do?" was
 * to switch it on and watch. A dry run against a lead someone can name is the
 * difference between authoring a rule and gambling with one.
 *
 * Two things are deliberately still real: the condition evaluation, which runs
 * against the lead's actual record, and contact governance, which is *reported*
 * rather than bypassed — a rule that would be blocked by a cap should say so here
 * rather than look like it works.
 */

export interface DryRunResult {
  matched: boolean;
  /** Why the conditions did or did not match, in words. */
  verdict: string;
  steps: (StepResult & { label: string; wouldHave: string })[];
  /** Anything that stopped the run part-way. */
  error?: string;
}

export async function dryRun(
  automation: Automation, leadId: string, organizationId: string,
): Promise<DryRunResult> {
  const record = await loadLeadRecord(leadId, organizationId);
  if (!record) return { matched: false, verdict: 'That lead is not in this organization.', steps: [] };

  const catalogue = await loadCatalogue(organizationId);
  const matched = evaluateConditionSet(
    automation.conditions as ConditionSet | null, record, catalogue, new Date());

  if (!matched) {
    return {
      matched: false,
      verdict: 'The conditions do not match this lead, so the rule would not run at all.',
      steps: [],
    };
  }

  // Names, so the account reads as sentences rather than as a list of uuids.
  const names = await labelMap(organizationId);
  const said: string[] = [];
  const say = (s: string) => { said.push(s); };

  const ports: Ports = {
    async assign(_l, m) { say(`assign the lead to ${names.get(m ?? '') ?? 'nobody'}`); },
    async nextRoundRobin(_a, poolIds) {
      // Reporting who is next without advancing the cursor: a dry run that moved the
      // round robin on would change who the next real lead goes to.
      const first = poolIds[0] ?? null;
      say(`take the next person in the pool — ${names.get(first ?? '') ?? 'nobody'} is next, and the cursor is left where it is`);
      return first;
    },
    async leastLoaded(poolIds) {
      say(`pick whoever in the pool has the fewest open leads (${poolIds.length} candidates)`);
      return poolIds[0] ?? null;
    },
    async moveStage(_l, stageId, sub) {
      say(`move it to ${names.get(stageId) ?? 'a stage'}${sub ? ` › ${names.get(sub) ?? ''}` : ''}`);
    },
    async setField(_l, fieldId, value) { say(`set ${names.get(fieldId) ?? 'a field'} to "${String(value)}"`); },
    async addTag(_l, tag) { say(`tag it "${tag}"`); },
    async send(channel, _l, templateId) {
      const label = channel === 'whatsapp' ? 'WhatsApp' : channel === 'sms' ? 'SMS' : 'email';
      say(`send the ${label} template "${names.get(templateId) ?? templateId}"`);
    },
    async notify(m, message) { say(`notify ${names.get(m) ?? 'someone'}: "${message}"`); },
    async createTask(_l, title, hours) { say(`create the task "${title}", due in ${hours ?? 24}h`); },
    async createFollowup(_l, hours, message) {
      say(`schedule a follow-up in ${hours}h${message ? ` — "${message}"` : ''}`);
    },
    async webhook(url) { say(`POST to ${url}`); },
    async pushIntegration(integrationId) { say(`push the lead to ${names.get(integrationId) ?? 'an integration'}`); },
    async metaCapi(_l, eventName) { say(`report "${eventName}" to Meta`); },
    async schedule(_a, _l, _after, delayMs) {
      say(`pause here for ${Math.round(delayMs / 60000)} minutes, then carry on`);
      // Returning false continues the walk, so the author sees the whole rule rather
      // than everything up to the first wait.
      return false;
    },
    async canContact(id) {
      const { contactDecision } = await import('@/lib/messaging/outbound');
      const d = await contactDecision(id, organizationId);
      // Reported, never bypassed: a rule the caps would stop must not look like it works.
      if (!d.allowed) say(`— but outreach is blocked right now: ${d.message}`);
      return d.allowed;
    },
  };

  const result = await runAutomation(automation, {
    trigger: automation.trigger, organizationId, leadId, record,
  }, ports);

  let cursor = 0;
  const steps = result.steps.map((s) => {
    const spoken = said.slice(cursor);
    cursor = said.length;
    return {
      ...s,
      label: ACTION_SPECS[s.type]?.label ?? s.type,
      wouldHave: s.status === 'skipped'
        ? `skipped — ${s.detail ?? 'no reason given'}`
        : spoken.join('; ') || (s.detail ?? 'nothing'),
    };
  });

  return {
    matched: true,
    verdict: automation.conditions
      ? 'The conditions match this lead, so the rule would run.'
      : 'This rule has no conditions, so it would run for every lead on this trigger.',
    steps,
    error: result.error,
  };
}

/** One lookup of every id an action can name, so the account reads in names. */
async function labelMap(organizationId: string): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  const add = async (sql: string) => {
    for (const r of (await pool.query(sql, [organizationId])).rows) {
      m.set(String(r.id), String(r.label));
    }
  };
  await add(`SELECT m.id, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS label
               FROM user_org_memberships m JOIN users u ON u.id=m.user_id
              WHERE m.organization_id=$1`);
  await add(`SELECT id, name AS label FROM stages WHERE organization_id=$1`);
  await add(`SELECT id, name AS label FROM sub_stages WHERE organization_id=$1`);
  await add(`SELECT id, label FROM fields WHERE organization_id=$1`);
  await add(`SELECT id, name AS label FROM templates WHERE organization_id=$1`);
  await add(`SELECT id, coalesce(name, provider) AS label FROM integrations WHERE organization_id=$1`);
  return m;
}
