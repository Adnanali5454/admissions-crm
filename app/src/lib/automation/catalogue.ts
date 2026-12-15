import type { ActionType, TriggerKey } from './engine';

/**
 * What each trigger and action actually is, in one place.
 *
 * The engine knows how to *execute* seventeen actions; it says nothing about what
 * they are called or what a person has to fill in to configure one. That knowledge
 * was about to be written three times — in the builder, in the run history, and in
 * whatever validated a saved rule — and three copies of a list is three chances for
 * the screen to offer something the engine cannot do.
 *
 * So it lives here, typed, and everything else reads it. Adding an action to the
 * engine without adding it here is a compile error, which is the point.
 */

export type FieldKind =
  | 'member' | 'member_pool' | 'stage' | 'sub_stage' | 'field' | 'template'
  | 'integration' | 'text' | 'textarea' | 'number' | 'hours' | 'url' | 'minutes';

export interface ConfigField {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  hint?: string;
  placeholder?: string;
  /** Only offered for these channels, where the field is a template picker. */
  channel?: 'email' | 'sms' | 'whatsapp';
}

export interface ActionSpec {
  type: ActionType;
  label: string;
  group: 'Ownership' | 'Pipeline' | 'The record' | 'Outreach' | 'Work' | 'Elsewhere' | 'Flow';
  /** One line explaining what it does, shown under the action in the builder. */
  blurb: string;
  fields: ConfigField[];
}

export const ACTION_SPECS: Record<ActionType, ActionSpec> = {
  assign: {
    type: 'assign', label: 'Assign to a named person', group: 'Ownership',
    blurb: 'Hands the lead to one specific counsellor, whoever it belonged to before.',
    fields: [{ key: 'membershipId', label: 'Assign to', kind: 'member', required: true }],
  },
  assign_round_robin: {
    type: 'assign_round_robin', label: 'Assign round robin', group: 'Ownership',
    blurb: 'Deals leads out in turn. The cursor is advanced atomically, so two leads arriving '
      + 'at the same instant cannot be handed to the same person. Members whose assignment is '
      + 'paused are skipped rather than silently given work.',
    fields: [{ key: 'pool', label: 'Pool', kind: 'member_pool', required: true,
      hint: 'Tick everyone who should take a turn.' }],
  },
  assign_least_loaded: {
    type: 'assign_least_loaded', label: 'Assign to whoever has fewest', group: 'Ownership',
    blurb: 'Gives the lead to the member of the pool with the smallest open workload.',
    fields: [{ key: 'pool', label: 'Pool', kind: 'member_pool', required: true }],
  },
  assign_last_owner: {
    type: 'assign_last_owner', label: 'Return to the last owner', group: 'Ownership',
    blurb: 'Gives a re-enquiry back to whoever worked it before — unless they are paused, off duty, on a zero share or at capacity, then the fallback pool takes it.',
    fields: [{ key: 'pool', label: 'Fallback pool', kind: 'member_pool', required: false,
      hint: 'Used when the last owner cannot take it.' }],
  },
  enrol_lms: {
    type: 'enrol_lms', label: 'Enrol in the LMS', group: 'Elsewhere',
    blurb: 'Creates the learner in the LMS and enrols them in their cohort. Needs the LMS integration.',
    fields: [],
  },
  open_finance_case: {
    type: 'open_finance_case', label: 'Open a finance case', group: 'Work',
    blurb: 'Starts the finance hand-off for a registered lead and assigns the next finance owner.',
    fields: [],
  },
  move_stage: {
    type: 'move_stage', label: 'Move to a stage', group: 'Pipeline',
    blurb: 'Moves the lead through the pipeline. The stage’s own gates still apply.',
    fields: [
      { key: 'stageId', label: 'Stage', kind: 'stage', required: true },
      { key: 'subStageId', label: 'Sub-stage', kind: 'sub_stage' },
    ],
  },
  set_field: {
    type: 'set_field', label: 'Set a field', group: 'The record',
    blurb: 'Writes a value onto the lead. The field comes from the registry, so this cannot '
      + 'invent a field that nothing else knows about.',
    fields: [
      { key: 'fieldId', label: 'Field', kind: 'field', required: true },
      { key: 'value', label: 'Value', kind: 'text', required: true },
    ],
  },
  add_tag: {
    type: 'add_tag', label: 'Add a tag', group: 'The record',
    blurb: 'Tags the lead, for filtering and reporting.',
    fields: [{ key: 'tag', label: 'Tag', kind: 'text', required: true, placeholder: 'hot-intake' }],
  },
  send_whatsapp: {
    type: 'send_whatsapp', label: 'Send a WhatsApp message', group: 'Outreach',
    blurb: 'Sends an approved template. Contact caps, quiet hours and suppression apply — '
      + 'an automation is not exempt from the rules a counsellor obeys.',
    fields: [{ key: 'templateId', label: 'Template', kind: 'template', channel: 'whatsapp', required: true }],
  },
  send_sms: {
    type: 'send_sms', label: 'Send an SMS', group: 'Outreach',
    blurb: 'Sends an SMS template, under the same contact governance as every other message.',
    fields: [{ key: 'templateId', label: 'Template', kind: 'template', channel: 'sms', required: true }],
  },
  send_email: {
    type: 'send_email', label: 'Send an email', group: 'Outreach',
    blurb: 'Sends an email template, under the same contact governance as every other message.',
    fields: [{ key: 'templateId', label: 'Template', kind: 'template', channel: 'email', required: true }],
  },
  notify_user: {
    type: 'notify_user', label: 'Notify someone internally', group: 'Work',
    blurb: 'Tells a colleague something happened. Goes to them, not to the lead.',
    fields: [
      { key: 'membershipId', label: 'Notify', kind: 'member', required: true },
      { key: 'message', label: 'Message', kind: 'text', required: true, placeholder: 'A hot lead just came in' },
    ],
  },
  create_task: {
    type: 'create_task', label: 'Create a task', group: 'Work',
    blurb: 'Puts a piece of work on the owner’s list.',
    fields: [
      { key: 'title', label: 'Task', kind: 'text', required: true, placeholder: 'Call and qualify' },
      { key: 'dueInHours', label: 'Due in', kind: 'hours' },
    ],
  },
  create_followup: {
    type: 'create_followup', label: 'Schedule a follow-up', group: 'Work',
    blurb: 'Schedules the next contact. Missing it is what the SLA sweep looks for.',
    fields: [
      { key: 'dueInHours', label: 'Due in', kind: 'hours', required: true },
      { key: 'message', label: 'Note', kind: 'text' },
    ],
  },
  webhook: {
    type: 'webhook', label: 'Call a webhook', group: 'Elsewhere',
    blurb: 'Posts to a URL of yours. Private and loopback addresses are refused, so a rule '
      + 'cannot be used to reach inside the network the server sits in.',
    fields: [{ key: 'url', label: 'URL', kind: 'url', required: true, placeholder: 'https://…' }],
  },
  push_integration: {
    type: 'push_integration', label: 'Push to an integration', group: 'Elsewhere',
    blurb: 'Sends the lead to a connected system.',
    fields: [{ key: 'integrationId', label: 'Integration', kind: 'integration', required: true }],
  },
  meta_capi: {
    type: 'meta_capi', label: 'Report a conversion to Meta', group: 'Elsewhere',
    blurb: 'Sends a server-side conversion event. Contact details are hashed before they leave.',
    fields: [{ key: 'eventName', label: 'Event', kind: 'text', required: true, placeholder: 'Lead' }],
  },
  wait: {
    type: 'wait', label: 'Wait', group: 'Flow',
    blurb: 'Pauses the run and picks it up later. The rest of the rule resumes from here, so '
      + 'a lead that converts in the meantime is still judged by the conditions as they were.',
    fields: [{ key: 'delayMinutes', label: 'Wait for', kind: 'minutes', required: true }],
  },
  branch: {
    type: 'branch', label: 'Branch', group: 'Flow',
    blurb: 'A conditional split. The first path whose conditions hold runs its own actions; '
      + 'if none does, the default path runs. Built from the paths saved with the rule.',
    fields: [],
  },
};

export const ACTION_ORDER: ActionType[] = [
  'assign', 'assign_round_robin', 'assign_least_loaded', 'assign_last_owner',
  'move_stage', 'set_field', 'add_tag',
  'send_whatsapp', 'send_sms', 'send_email',
  'notify_user', 'create_task', 'create_followup',
  'webhook', 'push_integration', 'meta_capi', 'enrol_lms', 'open_finance_case',
  'wait', 'branch',
];

export interface TriggerSpec {
  key: TriggerKey;
  label: string;
  blurb: string;
  /** Whether this trigger can carry routing (first-match-wins) semantics. */
  routable: boolean;
}

export const TRIGGER_SPECS: TriggerSpec[] = [
  { key: 'lead_created', label: 'A lead arrives', routable: true,
    blurb: 'Any new lead — from a form, the API, an import or the New Lead screen. '
      + 'This is where routing rules belong.' },
  { key: 'reenquiry', label: 'Someone enquires again', routable: true,
    blurb: 'An existing lead comes back through a form or an import.' },
  { key: 'stage_changed', label: 'A lead moves stage', routable: false,
    blurb: 'Any pipeline movement. Narrow it below to a specific move.' },
  { key: 'lead_updated', label: 'A lead is edited', routable: false,
    blurb: 'A field on the record changed.' },
  { key: 'payment_succeeded', label: 'A payment settles', routable: false,
    blurb: 'A fee is marked paid, online or offline.' },
  { key: 'payment_failed', label: 'A payment fails', routable: false,
    blurb: 'A payment attempt was refused.' },
  { key: 'inbound_message', label: 'A lead replies', routable: false,
    blurb: 'An inbound WhatsApp, SMS or email arrives.' },
  { key: 'followup_missed', label: 'A follow-up is missed', routable: false,
    blurb: 'A scheduled follow-up passed its time without being completed.' },
  { key: 'sla_breached', label: 'A stage SLA is breached', routable: false,
    blurb: 'A lead has sat in a stage longer than that stage allows.' },
  { key: 'schedule', label: 'On a schedule', routable: false,
    blurb: 'Runs from the worker rather than from something a lead did.' },
];

/** The engine stores milliseconds; people think in minutes. One conversion, here. */
export const MINUTES_TO_MS = 60_000;
