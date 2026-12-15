/**
 * Admissions CRM — relational schema.
 *
 * Derived from the teardown in ../../docs/30-data-model/00-discovered-schema.md,
 * corrected per ../../docs/00-overview/findings.md.
 *
 * Deliberate departures from the system we replaced:
 *  - Postgres only. No Mongo + ClickHouse pair and no sync pipeline (finding B6).
 *  - Custom field values are keyed by immutable field ID, never by a renameable slug,
 *    so renaming a field or a taxonomy level cannot orphan data (fixes A12 and the
 *    `data.taxonomy.Course` fragility).
 *  - Assignment pause is a separate axis from account state (the old system had the
 *    capability in its audit log but exposed it nowhere).
 *  - Stages carry an SLA. Scores carry a model version, a fit/engagement split and
 *    history (fixes A3).
 *  - One spelling: organization, everywhere (fixes A17).
 */
import {
  pgTable, uuid, text, integer, boolean, timestamp, date, jsonb,
  numeric, index, uniqueIndex, primaryKey, pgEnum,
} from 'drizzle-orm/pg-core';

/* ────────────────────────────── enums ────────────────────────────── */

export const userTypeEnum = pgEnum('user_type', ['internal', 'external']);
export const membershipStateEnum = pgEnum('membership_state', ['active', 'pending', 'suspended']);
export const assignmentStateEnum = pgEnum('assignment_state', ['active', 'paused']);
export const fieldContextEnum = pgEnum('field_context', ['crm', 'application', 'quick_add', 'public_form']);
export const activityTypeEnum = pgEnum('activity_type', [
  'lead_created', 'stage_changed', 'note_added', 'field_updated', 'assigned',
  'call', 'email', 'sms', 'whatsapp', 'followup_created', 'followup_completed',
  'task_created', 'task_completed', 'query_raised', 'query_responded', 'query_closed', 'meeting',
  'payment', 'application_status_changed', 'reenquiry', 'attachment_added',
  'integration_push', 'score_changed',
]);
export const callDirectionEnum = pgEnum('call_direction', ['incoming', 'outgoing']);
export const callStatusEnum = pgEnum('call_status', ['answered', 'missed', 'unanswered']);
export const feeComponentEnum = pgEnum('fee_component', ['application', 'registration', 'course', 'installment', 'custom']);
export const paymentStatusEnum = pgEnum('payment_status', ['pending', 'paid', 'failed', 'refunded', 'cancelled']);
export const jobStateEnum = pgEnum('job_state', ['queued', 'running', 'done', 'failed', 'dead']);

/* ──────────────────────── tenancy & identity ─────────────────────── */

export const organizations = pgTable('organizations', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  logoUrl: text('logo_url'),
  timezone: text('timezone').notNull().default('Asia/Kolkata'),
  /** Human-readable application reference, e.g. APP-{YYYY}-{00000}. */
  applicationNumberFormat: text('application_number_format').notNull().default('APP-{YYYY}-{00000}'),
  applicationNumberNext: integer('application_number_next').notNull().default(1),
  /** Applicant-portal appearance: heading, banner, help text, which links show. */
  portalSettings: jsonb('portal_settings').$type<Record<string, unknown>>().notNull().default({}),
  currency: text('currency').notNull().default('INR'),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash'),
  firstName: text('first_name').notNull(),
  lastName: text('last_name'),
  phone: text('phone'),
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  phoneVerifiedAt: timestamp('phone_verified_at', { withTimezone: true }),
  isSystem: boolean('is_system').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const roles = pgTable('roles', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').references(() => organizations.id),
  name: text('name').notNull(),
  userType: userTypeEnum('user_type').notNull().default('internal'),
  isSystem: boolean('is_system').notNull().default(false),
  description: text('description'),
}, (t) => ({ orgName: uniqueIndex('roles_org_name_idx').on(t.organizationId, t.name) }));

/** The permission matrix the system we replaced had no screen for. */
export const permissions = pgTable('permissions', {
  id: text('id').primaryKey(),            // e.g. "lead.reassign"
  resource: text('resource').notNull(),   // lead
  action: text('action').notNull(),       // reassign
  description: text('description'),
});

export const rolePermissions = pgTable('role_permissions', {
  roleId: uuid('role_id').notNull().references(() => roles.id, { onDelete: 'cascade' }),
  permissionId: text('permission_id').notNull().references(() => permissions.id, { onDelete: 'cascade' }),
  /** own | team | hierarchy | org — record-level scope for this role on this resource. */
  scope: text('scope').notNull().default('own'),
}, (t) => ({ pk: primaryKey({ columns: [t.roleId, t.permissionId] }) }));

export const memberships = pgTable('user_org_memberships', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  roleId: uuid('role_id').notNull().references(() => roles.id),
  userType: userTypeEnum('user_type').notNull().default('internal'),
  state: membershipStateEnum('state').notNull().default('pending'),
  /** Separate from `state`: pause round-robin assignment without revoking access. */
  assignmentState: assignmentStateEnum('assignment_state').notNull().default('active'),
  /** Reporting line — drives "team" data scope. */
  managerMembershipId: uuid('manager_membership_id'),
  isDefaultAssignee: boolean('is_default_assignee').notNull().default(false),
  /** 0 pauses new leads AND re-enquiries; 1 is a normal share. */
  allocationWeight: integer('allocation_weight').notNull().default(1),
  onDuty: boolean('on_duty').notNull().default(true),
  /** Max open leads before routing skips this person; null = no cap. */
  maxOpenLeads: integer('max_open_leads'),
  /** Empty = every stage. Otherwise the stages this person may see. */
  accessibleStageIds: jsonb('accessible_stage_ids').$type<string[]>().notNull().default([]),
  /** Per channel: { whatsapp: {day, week, month}, sms: …, email: … } */
  messageLimits: jsonb('message_limits').$type<Record<string, Record<string, number>>>().notNull().default({}),
  activeFrom: timestamp('active_from', { withTimezone: true }),
  /** Time-boxed access for partners and vendor support. */
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  groupId: uuid('group_id'),
  lastActiveAt: timestamp('last_active_at', { withTimezone: true }),
  joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  userOrg: uniqueIndex('membership_user_org_idx').on(t.userId, t.organizationId),
  orgState: index('membership_org_state_idx').on(t.organizationId, t.state),
}));

export const sessions = pgTable('sessions', {
  id: text('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  organizationId: uuid('organization_id').references(() => organizations.id),
  ip: text('ip'),
  userAgent: text('user_agent'),
  deviceClass: text('device_class'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byUser: index('sessions_user_idx').on(t.userId) }));

/* ───────────────────────── pipeline definition ───────────────────── */

export const journeys = pgTable('journeys', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),             // 'raw' | 'lead'
  name: text('name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
}, (t) => ({ orgKey: uniqueIndex('journeys_org_key_idx').on(t.organizationId, t.key) }));

export const stages = pgTable('stages', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  journeyId: uuid('journey_id').notNull().references(() => journeys.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  color: text('color').notNull().default('#3b82f6'),
  sortOrder: integer('sort_order').notNull().default(0),
  isDefault: boolean('is_default').notNull().default(false),
  /** Required-input gates — the best idea in the system we replaced. */
  followUpRequired: boolean('follow_up_required').notNull().default(false),
  followUpMessageRequired: boolean('follow_up_message_required').notNull().default(false),
  noteRequired: boolean('note_required').notNull().default(false),
  isDone: boolean('is_done').notNull().default(false),
  isEnrollment: boolean('is_enrollment').notNull().default(false),
  /** Uncontactable terminal states suppress further outreach (fixes A2). */
  suppressesContact: boolean('suppresses_contact').notNull().default(false),
  /** Transition blacklist: stage IDs this stage may not move to. */
  cannotMoveTo: jsonb('cannot_move_to').$type<string[]>().notNull().default([]),
  /** Max hours a lead may sit here before escalation. Null = no SLA. */
  slaHours: integer('sla_hours'),
  active: boolean('active').notNull().default(true),
}, (t) => ({ byJourney: index('stages_journey_idx').on(t.journeyId, t.sortOrder) }));

export const subStages = pgTable('sub_stages', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  stageId: uuid('stage_id').notNull().references(() => stages.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  color: text('color'),
  sortOrder: integer('sort_order').notNull().default(0),
  /**
   * Loss classification — the single most commercially valuable field in the system
   * we replaced, which had the 13 reasons but no way to group them.
   * contactability | qualification | genuine_loss | competitive | null
   */
  lossCategory: text('loss_category'),
  suppressesContact: boolean('suppresses_contact').notNull().default(false),
  active: boolean('active').notNull().default(true),
}, (t) => ({ byStage: index('sub_stages_stage_idx').on(t.stageId, t.sortOrder) }));

/* ───────────────────────────── taxonomy ──────────────────────────── */

export const taxonomyLevels = pgTable('taxonomy_levels', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  /** 1-based depth. References are by ordinal + node id, never by level NAME. */
  ordinal: integer('ordinal').notNull(),
  name: text('name').notNull(),
}, (t) => ({ orgOrd: uniqueIndex('tax_levels_org_ordinal_idx').on(t.organizationId, t.ordinal) }));

export const taxonomyNodes = pgTable('taxonomy_nodes', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  levelOrdinal: integer('level_ordinal').notNull(),
  parentId: uuid('parent_id'),
  name: text('name').notNull(),
  code: text('code'),
  sortOrder: integer('sort_order').notNull().default(0),
  activeFrom: timestamp('active_from', { withTimezone: true }),
  activeTo: timestamp('active_to', { withTimezone: true }),
  active: boolean('active').notNull().default(true),
}, (t) => ({
  byParent: index('tax_nodes_parent_idx').on(t.parentId),
  byOrg: index('tax_nodes_org_idx').on(t.organizationId, t.levelOrdinal),
}));

/* ─────────────────────────── attribution ─────────────────────────── */

export const channels = pgTable('channels', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').references(() => organizations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  key: text('key').notNull(),
  active: boolean('active').notNull().default(true),
});

export const sources = pgTable('sources', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').references(() => organizations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  key: text('key').notNull(),
  logoUrl: text('logo_url'),
  isPublisher: boolean('is_publisher').notNull().default(false),
  active: boolean('active').notNull().default(true),
});

export const mediums = pgTable('mediums', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').references(() => organizations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  key: text('key').notNull(),
  /** UTM mapping so web traffic self-attributes instead of needing a group per form. */
  utmSource: text('utm_source'),
  utmMedium: text('utm_medium'),
  utmCampaign: text('utm_campaign'),
  active: boolean('active').notNull().default(true),
});

/** A valid Channel × Source × Mediums combination, and how a lead may enter through it. */
export const channelGroups = pgTable('channel_groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  channelId: uuid('channel_id').notNull().references(() => channels.id),
  sourceId: uuid('source_id').notNull().references(() => sources.id),
  mediumIds: jsonb('medium_ids').$type<string[]>().notNull().default([]),
  allowManual: boolean('allow_manual').notNull().default(false),
  allowBulkUpload: boolean('allow_bulk_upload').notNull().default(false),
  active: boolean('active').notNull().default(true),
}, (t) => ({ byOrg: index('channel_groups_org_idx').on(t.organizationId) }));

/* ─────────────────────── field registry (one) ────────────────────── */

export const fieldGroups = pgTable('field_groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  collapsedByDefault: boolean('collapsed_by_default').notNull().default(false),
});

/**
 * Variables and secrets, referenced as {{vars.KEY}}.
 *
 * One table, two classes. A variable is stored in the clear and may appear in a
 * run log; a secret is encrypted with the same key that protects integration
 * credentials and is masked wherever it is shown. Keeping API keys out of
 * workflow definitions is the whole point — a credential pasted into an action's
 * config is a credential in every export, every backup and every screenshot.
 */
export const automationVariables = pgTable('automation_variables', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  description: text('description'),
  secret: boolean('secret').notNull().default(false),
  /** Plain value for a variable; the encrypted envelope for a secret. */
  value: text('value').notNull().default(''),
  /** Stamped on every read, so a value nobody uses can be told from one that is
   *  load-bearing before somebody deletes it. */
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  createdById: uuid('created_by_id').references(() => memberships.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byKey: uniqueIndex('automation_variables_key_idx').on(t.organizationId, t.key) }));

export type FieldValidation = {
  required?: Record<string, boolean>;   // journeyKey -> required
  minLength?: number; maxLength?: number;
  min?: number; max?: number;
  pattern?: string; customMessage?: string;
  dateFormat?: string; dateRestriction?: 'past' | 'future' | 'none';
  oneTimeEdit?: boolean;
  options?: { value: string; label: string }[];
  feeVariesByThisField?: boolean;
};

export const fields = pgTable('fields', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  /** Immutable, sanitised: ^[a-z][a-z0-9_]{0,47}$. Labels may change; this may not. */
  key: text('key').notNull(),
  label: text('label').notNull(),
  type: text('type').notNull(),                    // textbox | textarea | number | email | phone | date | boolean | select | multiselect | dependent_select | location | taxonomy | audio | appointment | file
  groupId: uuid('group_id').references(() => fieldGroups.id),
  /** One registry, many surfaces (finding B4). */
  contexts: jsonb('contexts').$type<string[]>().notNull().default(['crm']),
  isSystem: boolean('is_system').notNull().default(false),
  validation: jsonb('validation').$type<FieldValidation>().notNull().default({}),
  /** Independent ordering per surface. */
  sortOrder: jsonb('sort_order').$type<Record<string, number>>().notNull().default({}),
  /** PII classification drives automatic redaction in exports and logs. */
  piiClass: text('pii_class').notNull().default('none'), // none | personal | sensitive | financial
  /** Role IDs allowed to see this field. Empty = all roles. */
  visibleToRoles: jsonb('visible_to_roles').$type<string[]>().notNull().default([]),
  active: boolean('active').notNull().default(true),
}, (t) => ({ orgKey: uniqueIndex('fields_org_key_idx').on(t.organizationId, t.key) }));

/* ─────────────────────────────  leads  ───────────────────────────── */

export const leads = pgTable('leads', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  /** Short human-facing reference, unique per org. */
  reference: text('reference').notNull(),
  journeyId: uuid('journey_id').notNull().references(() => journeys.id),
  stageId: uuid('stage_id').references(() => stages.id),
  subStageId: uuid('sub_stage_id').references(() => subStages.id),
  stageEnteredAt: timestamp('stage_entered_at', { withTimezone: true }).notNull().defaultNow(),
  /** When the stage-SLA breach was last raised. Re-arms automatically once stageEnteredAt moves past it. */
  slaBreachRaisedAt: timestamp('sla_breach_raised_at', { withTimezone: true }),
  assigneeId: uuid('assignee_id').references(() => memberships.id),
  previousAssigneeId: uuid('previous_assignee_id').references(() => memberships.id),

  // typed core attributes — hot columns, indexed, not buried in JSON
  firstName: text('first_name'),
  lastName: text('last_name'),
  email: text('email'),
  phone: text('phone'),
  alternatePhone: text('alternate_phone'),
  emailVerified: boolean('email_verified').notNull().default(false),
  phoneVerified: boolean('phone_verified').notNull().default(false),
  countryCode: text('country_code'),
  stateCode: text('state_code'),
  cityId: uuid('city_id'),

  // resolved attribution (the trail lives in lead_sources)
  primaryChannelId: uuid('primary_channel_id').references(() => channels.id),
  primarySourceId: uuid('primary_source_id').references(() => sources.id),
  primaryMediumId: uuid('primary_medium_id').references(() => mediums.id),
  primaryCampaign: text('primary_campaign'),

  /** Tenant custom field values, keyed by FIELD ID (uuid), never by slug. */
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),

  isReenquiry: boolean('is_reenquiry').notNull().default(false),
  /** Consent and age: a minor is blocked from remarketing and conversion sharing. */
  dateOfBirth: text('date_of_birth'),
  isMinor: boolean('is_minor').notNull().default(false),
  /** learner_prospect | job_applicant | partner_or_other */
  leadType: text('lead_type').notNull().default('learner_prospect'),
  /** live_form | live_api | manual_add | import_* — so imported leads are never counted as new. */
  creationSource: text('creation_source').notNull().default('live_form'),
  isTest: boolean('is_test').notNull().default(false),
  /** Set only by human work (call, note, stage change, message), never by a system event. */
  firstTouchAt: timestamp('first_touch_at', { withTimezone: true }),
  lastTouchAt: timestamp('last_touch_at', { withTimezone: true }),
  lastCallAt: timestamp('last_call_at', { withTimezone: true }),
  nextFollowUpAt: timestamp('next_follow_up_at', { withTimezone: true }),
  ownerSince: timestamp('owner_since', { withTimezone: true }),
  /** edmission_lead_id, receiver_id, extraedge_id … */
  externalIds: jsonb('external_ids').$type<Record<string, string>>().notNull().default({}),
  /** Original values from a migrated source: stage, sub-stage, owner name, updated-at. */
  legacy: jsonb('legacy').$type<Record<string, unknown>>().notNull().default({}),
  duplicateGroupId: uuid('duplicate_group_id'),
  piiPurgedAt: timestamp('pii_purged_at', { withTimezone: true }),
  firstTouchEscalation: integer('first_touch_escalation').notNull().default(0),
  /** Set when a stage or sub-stage with suppressesContact is entered (fixes A2). */
  contactSuppressedAt: timestamp('contact_suppressed_at', { withTimezone: true }),

  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, (t) => ({
  orgRef: uniqueIndex('leads_org_reference_idx').on(t.organizationId, t.reference),
  orgStage: index('leads_org_stage_idx').on(t.organizationId, t.stageId),
  orgAssignee: index('leads_org_assignee_idx').on(t.organizationId, t.assigneeId),
  orgCreated: index('leads_org_created_idx').on(t.organizationId, t.createdAt),
  orgPhone: index('leads_org_phone_idx').on(t.organizationId, t.phone),
  orgEmail: index('leads_org_email_idx').on(t.organizationId, t.email),
}));

/** Full attribution trail — every enquiry keeps its own attribution and timestamp. */
export const leadSources = pgTable('lead_sources', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  leadId: uuid('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
  rank: integer('rank').notNull().default(1),        // 1 primary, 2 secondary, 3 tertiary
  channelId: uuid('channel_id').references(() => channels.id),
  sourceId: uuid('source_id').references(() => sources.id),
  mediumId: uuid('medium_id').references(() => mediums.id),
  campaign: text('campaign'),
  taxonomyNodeId: uuid('taxonomy_node_id').references(() => taxonomyNodes.id),
  capturedById: uuid('captured_by_id').references(() => memberships.id),
  adSetId: text('ad_set_id'),
  adId: text('ad_id'),
  formId: text('form_id'),
  leadgenId: text('leadgen_id'),
  utmSource: text('utm_source'),
  utmCampaign: text('utm_campaign'),
  /** REF-, MC-, RX-, FL-, EXT- … */
  sourceCode: text('source_code'),
  platform: text('platform'),
  consentRecordId: uuid('consent_record_id'),
  enquiredAt: timestamp('enquired_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byLead: index('lead_sources_lead_idx').on(t.leadId, t.rank) }));

/** Ranked course preferences; fee actions hang off the preference, not the lead. */
export const leadPreferences = pgTable('lead_preferences', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  leadId: uuid('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
  rank: integer('rank').notNull().default(1),
  taxonomyNodeId: uuid('taxonomy_node_id').notNull().references(() => taxonomyNodes.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byLead: index('lead_prefs_lead_idx').on(t.leadId, t.rank) }));

/* ──────────────────────── the event log ──────────────────────────── */

export const leadActivities = pgTable('lead_activities', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  leadId: uuid('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
  type: activityTypeEnum('type').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  actorId: uuid('actor_id').references(() => memberships.id),
  /** 'user' | 'automation' | 'system' | 'applicant' */
  actorKind: text('actor_kind').notNull().default('user'),
  body: text('body'),                       // note text, message body, description

  // stage transitions
  fromStageId: uuid('from_stage_id').references(() => stages.id),
  toStageId: uuid('to_stage_id').references(() => stages.id),
  fromSubStageId: uuid('from_sub_stage_id').references(() => subStages.id),
  toSubStageId: uuid('to_sub_stage_id').references(() => subStages.id),

  // telephony
  direction: callDirectionEnum('direction'),
  callStatus: callStatusEnum('call_status'),
  durationSeconds: integer('duration_seconds'),
  phoneUsed: text('phone_used'),
  /** 'primary' | 'alternate' */
  phoneSlot: text('phone_slot'),
  recordingUrl: text('recording_url'),
  /** connected_interested | not_picked | … — what the call achieved. */
  callDisposition: text('call_disposition'),
  reasonCode: text('reason_code'),
  /** ui | api | import | webhook | automation | system_schedule */
  origin: text('origin').notNull().default('ui'),
  /** human_touch | system_event — the one agreed definition of a touch. */
  touchKind: text('touch_kind'),
  bulkActionId: uuid('bulk_action_id'),

  /** Subtype detail that does not deserve a column. */
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
  /** Points this activity contributed, so the score is explainable inline. */
  scoreDelta: integer('score_delta'),
}, (t) => ({
  byLead: index('activities_lead_idx').on(t.leadId, t.occurredAt),
  byOrgType: index('activities_org_type_idx').on(t.organizationId, t.type, t.occurredAt),
  byActor: index('activities_actor_idx').on(t.actorId, t.occurredAt),
}));

/** Aggregates over lead_activities. Derived — rebuildable at any time. */
export const leadCounters = pgTable('lead_counters', {
  leadId: uuid('lead_id').primaryKey().references(() => leads.id, { onDelete: 'cascade' }),
  organizationId: uuid('organization_id').notNull(),
  incomingAnswered: integer('incoming_answered').notNull().default(0),
  incomingMissed: integer('incoming_missed').notNull().default(0),
  outgoingAnswered: integer('outgoing_answered').notNull().default(0),
  outgoingUnanswered: integer('outgoing_unanswered').notNull().default(0),
  totalCallSeconds: integer('total_call_seconds').notNull().default(0),
  smsCount: integer('sms_count').notNull().default(0),
  emailCount: integer('email_count').notNull().default(0),
  whatsappCount: integer('whatsapp_count').notNull().default(0),
  followupsCompleted: integer('followups_completed').notNull().default(0),
  lastCallAt: timestamp('last_call_at', { withTimezone: true }),
  lastCallStatus: callStatusEnum('last_call_status'),
  lastNoteAt: timestamp('last_note_at', { withTimezone: true }),
  lastContactAt: timestamp('last_contact_at', { withTimezone: true }),
  /** Rolling window used to enforce the contact-frequency cap (fixes A2). */
  contactsLast24h: integer('contacts_last_24h').notNull().default(0),
  contactsLast7d: integer('contacts_last_7d').notNull().default(0),
  nextFollowUpAt: timestamp('next_follow_up_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/* ─────────────────────────── lead scoring ────────────────────────── */

export const leadScores = pgTable('lead_scores', {
  leadId: uuid('lead_id').primaryKey().references(() => leads.id, { onDelete: 'cascade' }),
  organizationId: uuid('organization_id').notNull(),
  /** Known at creation: source, taxonomy, demographics. A prior, not a behaviour. */
  fit: integer('fit').notNull().default(0),
  /** Behaviour since creation. Decays; frozen in terminal stages (fixes A3). */
  engagement: integer('engagement').notNull().default(0),
  band: text('band'),                                  // hot | warm | cold
  modelVersion: integer('model_version').notNull().default(1),
  frozen: boolean('frozen').notNull().default(false),
  lastDecayedAt: timestamp('last_decayed_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const scoringRules = pgTable('scoring_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  activityKey: text('activity_key').notNull(),
  category: text('category').notNull(),
  /** 'fit' or 'engagement' — the split the old model lacked. */
  dimension: text('dimension').notNull().default('engagement'),
  label: text('label').notNull(),
  points: integer('points').notNull().default(0),
  recurrence: text('recurrence').notNull().default('every_time'), // first_time_only | every_time
  /** tracked = instrumented; capable = possible but not wired. */
  support: text('support').notNull().default('tracked'),
  enabled: boolean('enabled').notNull().default(false),
}, (t) => ({ orgKey: uniqueIndex('scoring_rules_org_key_idx').on(t.organizationId, t.activityKey) }));

/* ──────────── conditions, saved views, automation (B1 + B3) ──────── */

/**
 * A condition set in disjunctive normal form: OR of AND groups.
 * The SAME shape is used by saved views, automation triggers, segments and reports.
 */
export type ConditionSet = { any: { all: ConditionLeaf[] }[] };
export type ConditionLeaf = { key: string; op: string; value?: unknown };

export const savedViews = pgTable('saved_views', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  entity: text('entity').notNull().default('lead'),   // lead | application | payment
  conditions: jsonb('conditions').$type<ConditionSet>().notNull(),
  columns: jsonb('columns').$type<string[]>().notNull().default([]),
  sort: jsonb('sort').$type<{ key: string; dir: 'asc' | 'desc' }[]>().notNull().default([]),
  ownerId: uuid('owner_id').references(() => memberships.id),
  /** Personal views are private; shared views are visible org-wide. */
  isShared: boolean('is_shared').notNull().default(false),
  isSystem: boolean('is_system').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byOrg: index('saved_views_org_idx').on(t.organizationId, t.entity) }));

export const automations = pgTable('automations', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  /** lead_created | lead_updated | stage_changed | reenquiry | payment_succeeded | payment_failed | sla_breached | inbound_message | schedule */
  trigger: text('trigger').notNull(),
  triggerConfig: jsonb('trigger_config').$type<Record<string, unknown>>().notNull().default({}),
  /** The same condition shape as saved views. One engine (B1). */
  conditions: jsonb('conditions').$type<ConditionSet | null>(),
  /** Ordered DAG of actions. */
  actions: jsonb('actions').$type<AutomationAction[]>().notNull().default([]),
  priority: integer('priority').notNull().default(100),
  /** Rules and automation are one system (B3): routing rules are automations too. */
  isRouting: boolean('is_routing').notNull().default(false),
  active: boolean('active').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byOrg: index('automations_org_idx').on(t.organizationId, t.trigger, t.priority) }));

export type AutomationAction = {
  id: string;
  type:
    | 'assign' | 'assign_round_robin' | 'assign_least_loaded'
    | 'move_stage' | 'set_field' | 'add_tag'
    | 'send_email' | 'send_sms' | 'send_whatsapp' | 'notify_user'
    | 'create_task' | 'create_followup'
    | 'webhook' | 'push_integration' | 'meta_capi'
    | 'wait' | 'branch';
  config: Record<string, unknown>;
  next?: string[];
};

/** Round-robin cursor lives here, not inside the rule document (fixes the old hot spot). */
export const assignmentCursors = pgTable('assignment_cursors', {
  automationId: uuid('automation_id').primaryKey().references(() => automations.id, { onDelete: 'cascade' }),
  position: integer('position').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const automationRuns = pgTable('automation_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  automationId: uuid('automation_id').notNull().references(() => automations.id, { onDelete: 'cascade' }),
  leadId: uuid('lead_id').references(() => leads.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('running'),   // running | done | failed | skipped
  matched: boolean('matched').notNull().default(true),
  steps: jsonb('steps').$type<{ actionId: string; type: string; status: string; detail?: string }[]>().notNull().default([]),
  error: text('error'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}, (t) => ({ byAutomation: index('automation_runs_idx').on(t.automationId, t.startedAt) }));

/* ───────────────────── follow-ups, tasks, queries ────────────────── */

export const followups = pgTable('followups', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  leadId: uuid('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
  assigneeId: uuid('assignee_id').references(() => memberships.id),
  dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
  message: text('message'),
  status: text('status').notNull().default('pending'),  // pending | completed | missed | cancelled
  completedAt: timestamp('completed_at', { withTimezone: true }),
  /** Escalation after a miss — the old system counted misses and did nothing. */
  escalatedAt: timestamp('escalated_at', { withTimezone: true }),
  createdById: uuid('created_by_id'),
  completedById: uuid('completed_by_id'),
  missedAt: timestamp('missed_at', { withTimezone: true }),
  rescheduledFromId: uuid('rescheduled_from_id'),
  rescheduleCount: integer('reschedule_count').notNull().default(0),
  reason: text('reason'),
  ownerAtDueId: uuid('owner_at_due_id'),
  createdVia: text('created_via').notNull().default('ui'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byDue: index('followups_due_idx').on(t.organizationId, t.status, t.dueAt) }));

export const tasks = pgTable('tasks', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  leadId: uuid('lead_id').references(() => leads.id, { onDelete: 'cascade' }),
  assigneeId: uuid('assignee_id').references(() => memberships.id),
  title: text('title').notNull(),
  description: text('description'),
  dueAt: timestamp('due_at', { withTimezone: true }),
  status: text('status').notNull().default('open'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const queries = pgTable('queries', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  leadId: uuid('lead_id').references(() => leads.id, { onDelete: 'cascade' }),
  category: text('category'),
  subject: text('subject'),
  status: text('status').notNull().default('open'),    // open | ongoing | closed
  assigneeId: uuid('assignee_id').references(() => memberships.id),
  firstResponseAt: timestamp('first_response_at', { withTimezone: true }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/* ───────────────────── applications, fees, payments ──────────────── */

export const applications = pgTable('applications', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  leadId: uuid('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
  /** Human-facing, issued on submit. */
  reference: text('reference'),
  formName: text('form_name').notNull(),
  formId: uuid('form_id'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  taxonomyNodeId: uuid('taxonomy_node_id').references(() => taxonomyNodes.id),
  status: text('status').notNull().default('started'), // started | submitted | under_review | offered | accepted | rejected | withdrawn
  currentStepKey: text('current_step_key'),
  currentStepTitle: text('current_step_title'),
  stepEnteredAt: timestamp('step_entered_at', { withTimezone: true }),
  isSelected: boolean('is_selected').notNull().default(false),
  offerLetterAt: timestamp('offer_letter_at', { withTimezone: true }),
  offerAcceptedAt: timestamp('offer_accepted_at', { withTimezone: true }),
  offerExpiresAt: timestamp('offer_expires_at', { withTimezone: true }),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
  /** Field-scoped unlocks after submission, with audit (the reopen mechanism). */
  unlockedFields: jsonb('unlocked_fields').$type<string[]>().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byLead: index('applications_lead_idx').on(t.leadId) }));

/**
 * An application form.
 *
 * It selects from the same `fields` registry the CRM and the public forms use —
 * there is deliberately no second registry. The product we replaced had one, and
 * the two had already drifted: snake_case group names on one side and Title Case
 * on the other, with requiredness expressed two different ways.
 */
export const applicationForms = pgTable('application_forms', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  /** Pages in order — what the original builder called "boards". */
  pages: jsonb('pages').$type<{ title: string; fields: { fieldId: string; required: boolean }[] }[]>().notNull().default([]),
  appliesToNodeIds: jsonb('applies_to_node_ids').$type<string[]>().notNull().default([]),
  intro: text('intro'),
  successMessage: text('success_message'),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  /** Live for a direct link but off the portal's own list. */
  showOnPortal: boolean('show_on_portal').notNull().default(true),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ bySlug: uniqueIndex('application_forms_slug_idx').on(t.slug) }));

/** When a course's applications open and close, and how many seats there are. */
export const applicationCycles = pgTable('application_cycles', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  taxonomyNodeId: uuid('taxonomy_node_id').notNull().references(() => taxonomyNodes.id, { onDelete: 'cascade' }),
  opensAt: timestamp('opens_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  seats: integer('seats'),
  notes: text('notes'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byNode: uniqueIndex('application_cycles_node_idx').on(t.organizationId, t.taxonomyNodeId) }));

/**
 * Every scoped re-open of submitted applications.
 *
 * The mechanism itself is copied from the product we replaced, which got it
 * right: a submitted application locks, and a narrow unlock is granted for named
 * fields across a named cohort. What is added is the record of who opened what
 * and why — an unlock with no author is an unlock nobody can question.
 */
export const applicationReopens = pgTable('application_reopens', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  fieldIds: jsonb('field_ids').$type<string[]>().notNull().default([]),
  cohort: jsonb('cohort').$type<Record<string, unknown> | null>(),
  cohortLabel: text('cohort_label'),
  applicationCount: integer('application_count').notNull().default(0),
  templateId: uuid('template_id'),
  notifiedCount: integer('notified_count').notNull().default(0),
  reason: text('reason'),
  actorId: uuid('actor_id').references(() => memberships.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byOrg: index('application_reopens_org_idx').on(t.organizationId, t.createdAt) }));

/**
 * Applicant sign-in.
 *
 * Passwordless by design. A portal that stores an applicant's password is a
 * portal that eventually leaks one, and the applicant already proved they hold
 * the email or the phone number when they enquired — so that is what they prove
 * again, with a one-time code.
 */
export const portalSessions = pgTable('portal_sessions', {
  id: text('id').primaryKey(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  leadId: uuid('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (t) => ({ byLead: index('portal_sessions_lead_idx').on(t.leadId) }));

/** One-time codes: hashed, attempt-limited, single-use. */
export const portalOtps = pgTable('portal_otps', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  leadId: uuid('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
  /** sha256 of the code. The code itself is never stored. */
  codeHash: text('code_hash').notNull(),
  channel: text('channel').notNull(),
  attempts: integer('attempts').notNull().default(0),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byLead: index('portal_otps_lead_idx').on(t.leadId, t.createdAt) }));

/** One money model: application fee, registration, course fee, installments, custom. */
export const feeSchedules = pgTable('fee_schedules', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  taxonomyNodeId: uuid('taxonomy_node_id').references(() => taxonomyNodes.id),
  component: feeComponentEnum('component').notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  currency: text('currency').notNull().default('INR'),
  /** Field IDs whose value changes the amount (the `fee varies by this field` flag). */
  variesByFieldIds: jsonb('varies_by_field_ids').$type<string[]>().notNull().default([]),
  variants: jsonb('variants').$type<{ match: Record<string, string>; amount: string }[]>().notNull().default([]),
  active: boolean('active').notNull().default(true),
});

export const feeAdjustments = pgTable('fee_adjustments', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),                 // coupon | scholarship
  code: text('code'),
  name: text('name').notNull(),
  basis: text('basis').notNull().default('percent'),  // percent | fixed
  value: numeric('value', { precision: 12, scale: 2 }).notNull(),
  maxCap: numeric('max_cap', { precision: 12, scale: 2 }),
  appliesToNodeIds: jsonb('applies_to_node_ids').$type<string[]>().notNull().default([]),
  validFrom: timestamp('valid_from', { withTimezone: true }),
  validTo: timestamp('valid_to', { withTimezone: true }),
  usageLimitTotal: integer('usage_limit_total'),
  usageLimitPerLead: integer('usage_limit_per_lead').notNull().default(1),
  requiresApproval: boolean('requires_approval').notNull().default(false),
  stackable: boolean('stackable').notNull().default(false),
  active: boolean('active').notNull().default(true),
});

/**
 * Every application and removal of a coupon or a scholarship.
 *
 * `payments.adjustment_ids` says what a student owes; this says who gave them the
 * discount and when. Without it a leaked staff code is indistinguishable from a
 * successful campaign until somebody reconciles the month by hand.
 */
export const feeAdjustmentRedemptions = pgTable('fee_adjustment_redemptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  adjustmentId: uuid('adjustment_id').notNull().references(() => feeAdjustments.id, { onDelete: 'cascade' }),
  leadId: uuid('lead_id').notNull().references(() => leads.id),
  paymentId: uuid('payment_id'),
  applicationId: uuid('application_id'),
  /** Nullable: an automatic discount has no counsellor behind it. */
  actorId: uuid('actor_id').references(() => memberships.id),
  code: text('code'),
  amountBefore: numeric('amount_before', { precision: 12, scale: 2 }),
  amountAfter: numeric('amount_after', { precision: 12, scale: 2 }),
  discount: numeric('discount', { precision: 12, scale: 2 }),
  currency: text('currency').notNull().default('INR'),
  approvalOverridden: boolean('approval_overridden').notNull().default(false),
  /** applied | removed — a removal is recorded, not erased. */
  action: text('action').notNull().default('applied'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byAdjustment: index('far_adjustment_idx').on(t.organizationId, t.adjustmentId, t.createdAt),
  byLead: index('far_lead_idx').on(t.leadId),
  byActor: index('far_actor_idx').on(t.organizationId, t.actorId, t.createdAt),
}));

export const payments = pgTable('payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  /** Reference the lead; do not copy their PII onto financial records. */
  leadId: uuid('lead_id').notNull().references(() => leads.id),
  applicationId: uuid('application_id').references(() => applications.id),
  component: feeComponentEnum('component').notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  currency: text('currency').notNull().default('INR'),
  status: paymentStatusEnum('status').notNull().default('pending'),
  provider: text('provider'),
  providerRef: text('provider_ref'),
  linkUrl: text('link_url'),
  linkExpiresAt: timestamp('link_expires_at', { withTimezone: true }),
  adjustmentIds: jsonb('adjustment_ids').$type<string[]>().notNull().default([]),
  dueAt: timestamp('due_at', { withTimezone: true }),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  /** How many reminders have gone out — the dunning ladder the old system lacked. */
  remindersSent: integer('reminders_sent').notNull().default(0),
  /** Who sent the link — the old product's payment report could not say. */
  createdById: uuid('created_by_id'),
  linkClickedAt: timestamp('link_clicked_at', { withTimezone: true }),
  installmentNo: integer('installment_no'),
  /** 0 none, 1 the 7-day reminder sent, 2 the 24-hour reminder sent. */
  preDueReminders: integer('pre_due_reminders').notNull().default(0),
  planId: uuid('plan_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byLead: index('payments_lead_idx').on(t.leadId), byStatus: index('payments_status_idx').on(t.organizationId, t.status, t.dueAt) }));

/**
 * Printable document templates — offer letters, receipts, ID cards.
 *
 * Merged through the same engine as messages, so a variable means the same thing
 * on a letterhead as it does in a WhatsApp message, and a value that will not
 * resolve is reported before the document is printed rather than after it has
 * been posted.
 */
export const printableTemplates = pgTable('printable_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  name: text('name').notNull(),
  /** offer_letter | receipt | invoice | id_card | custom */
  kind: text('kind').notNull().default('custom'),
  description: text('description'),
  body: text('body').notNull().default(''),
  header: text('header'),
  footer: text('footer'),
  pageSize: text('page_size').notNull().default('a4'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ orgKey: uniqueIndex('printable_templates_key_idx').on(t.organizationId, t.key) }));

/**
 * Which document was issued to whom.
 *
 * The rendered copy is stored, not just a reference to the template: an offer
 * letter is a commitment, and a later edit to the template must not be able to
 * change what a student was actually sent.
 */
export const printableIssues = pgTable('printable_issues', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  templateId: uuid('template_id').notNull().references(() => printableTemplates.id, { onDelete: 'cascade' }),
  leadId: uuid('lead_id').references(() => leads.id),
  applicationId: uuid('application_id'),
  actorId: uuid('actor_id').references(() => memberships.id),
  rendered: text('rendered'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byLead: index('printable_issues_lead_idx').on(t.leadId, t.createdAt),
  byTemplate: index('printable_issues_tpl_idx').on(t.organizationId, t.templateId, t.createdAt),
}));

/**
 * A selection for a bulk document run.
 *
 * Ids used to travel in the query string, which fails at about four hundred leads
 * with a 431 before the route is reached — a URL is not a place to put a list.
 * One row, one id in the URL, any size of selection.
 */
export const printBatches = pgTable('print_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  templateId: uuid('template_id').notNull().references(() => printableTemplates.id, { onDelete: 'cascade' }),
  actorId: uuid('actor_id').references(() => memberships.id, { onDelete: 'set null' }),
  leadIds: jsonb('lead_ids').$type<string[]>().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byOrg: index('print_batches_org_idx').on(t.organizationId, t.createdAt) }));

/**
 * Saved report definitions.
 *
 * The English question is kept — most natural-language tools throw the prompt
 * away, and without it a report cannot be explained or audited later. What is NOT
 * kept is generated SQL: `spec` is a structured definition compiled to a query on
 * every run, so renaming a column updates every report at once rather than
 * silently breaking one, or worse, silently changing what it returns.
 */
export const reportDefinitions = pgTable('report_definitions', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  /** The question as a person asked it. */
  intent: text('intent'),
  spec: jsonb('spec').$type<Record<string, unknown>>().notNull().default({}),
  reportType: text('report_type').notNull().default('table'),
  chartType: text('chart_type').notNull().default('table'),
  sharedWithMembershipIds: jsonb('shared_with_membership_ids').$type<string[]>().notNull().default([]),
  sharedWithRoleIds: jsonb('shared_with_role_ids').$type<string[]>().notNull().default([]),
  isDraft: boolean('is_draft').notNull().default(true),
  /** Who confirmed the compiled query answers the stated intent, and when. */
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  verifiedById: uuid('verified_by_id').references(() => memberships.id),
  verifiedRowCount: integer('verified_row_count'),
  verifiedReadback: text('verified_readback'),
  createdById: uuid('created_by_id').references(() => memberships.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byOrg: index('report_definitions_org_idx').on(t.organizationId, t.isDraft, t.updatedAt) }));

/** Every run, so a number quoted in a meeting can be traced to what produced it. */
export const reportRuns = pgTable('report_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  reportId: uuid('report_id').notNull().references(() => reportDefinitions.id, { onDelete: 'cascade' }),
  actorId: uuid('actor_id').references(() => memberships.id),
  rowCount: integer('row_count'),
  durationMs: integer('duration_ms'),
  error: text('error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byReport: index('report_runs_report_idx').on(t.organizationId, t.reportId, t.createdAt) }));

/**
 * A telephony number, and what a call arriving on it should do.
 *
 * `lastSyncedAt` is the column the teardown argued for without naming: the
 * original's DID list was 52 days stale while call volume was the most-reported
 * number in the product. A reassigned DID keeps attributing calls to whoever used
 * to own it, and nothing says so.
 */
export const didNumbers = pgTable('did_numbers', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  number: text('number').notNull(),
  label: text('label'),
  /** The counsellor this number belongs to. Null is the state that loses attribution. */
  membershipId: uuid('membership_id').references(() => memberships.id, { onDelete: 'set null' }),
  inboundStageId: uuid('inbound_stage_id').references(() => stages.id),
  inboundChannelGroupId: uuid('inbound_channel_group_id').references(() => channelGroups.id),
  inboundCampaign: text('inbound_campaign'),
  createsLeads: boolean('creates_leads').notNull().default(true),
  active: boolean('active').notNull().default(true),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byNumber: uniqueIndex('did_numbers_number_idx').on(t.organizationId, t.provider, t.number) }));

/**
 * Every call event a provider pushed, kept whether or not it could be placed.
 *
 * The unattributed rows are the point. "We never got that call" is a conversation
 * that needs evidence, and a call log that only records the calls it understood
 * has none.
 */
export const callEvents = pgTable('call_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  providerCallId: text('provider_call_id'),
  direction: text('direction').notNull(),
  fromNumber: text('from_number'),
  toNumber: text('to_number'),
  didId: uuid('did_id').references(() => didNumbers.id, { onDelete: 'set null' }),
  leadId: uuid('lead_id').references(() => leads.id, { onDelete: 'set null' }),
  membershipId: uuid('membership_id').references(() => memberships.id, { onDelete: 'set null' }),
  status: text('status'),
  durationSeconds: integer('duration_seconds'),
  recordingUrl: text('recording_url'),
  /** created_lead | matched_lead | unattributed | rejected */
  outcome: text('outcome').notNull().default('unattributed'),
  reason: text('reason'),
  /** What the call achieved — required before the next call can start when the org turns that on. */
  disposition: text('disposition'),
  dispositionAt: timestamp('disposition_at', { withTimezone: true }),
  dispositionById: uuid('disposition_by_id'),
  followupId: uuid('followup_id'),
  recordingConsentLogged: boolean('recording_consent_logged').notNull().default(false),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byOrg: index('call_events_org_idx').on(t.organizationId, t.occurredAt),
  byLead: index('call_events_lead_idx').on(t.leadId, t.occurredAt),
}));

/**
 * A landing page template.
 *
 * Two tiers, as the original had: a row with no organisation is a built-in
 * available to every tenant, and a row with one is that tenant's own. Most people
 * want a page that already works rather than a blank canvas, and the ones who do
 * not can start from nothing anyway.
 */
export const landingTemplates = pgTable('landing_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').references(() => organizations.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  /** Blocks, not HTML — a template that is HTML is one nobody can safely edit. */
  blocks: jsonb('blocks').$type<Record<string, unknown>[]>().notNull().default([]),
  theme: jsonb('theme').$type<Record<string, unknown>>().notNull().default({}),
  published: boolean('published').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const customDomains = pgTable('custom_domains', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  host: text('host').notNull(),
  /** Proves the domain is theirs before anything is served for it. */
  verifyToken: text('verify_token').notNull(),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const landingPages = pgTable('landing_pages', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  templateId: uuid('template_id').references(() => landingTemplates.id),
  /** The enquiry form it submits to. Without one it is a poster. */
  formId: uuid('form_id').references(() => publicForms.id, { onDelete: 'set null' }),
  blocks: jsonb('blocks').$type<Record<string, unknown>[]>().notNull().default([]),
  theme: jsonb('theme').$type<Record<string, unknown>>().notNull().default({}),
  domainId: uuid('domain_id'),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  active: boolean('active').notNull().default(true),
  views: integer('views').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ bySlug: uniqueIndex('landing_pages_slug_idx').on(t.slug) }));

/**
 * Daily counts per page.
 *
 * The teardown's complaint about the original was that a capture page with no
 * funnel data is a black box — this tenant was at 98% of its email quota with no
 * idea which page was filling it. Counts, not a row per visitor: a funnel needs
 * numbers, and a row per view is a tracking database nobody asked for.
 */
export const landingPageStats = pgTable('landing_page_stats', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  pageId: uuid('page_id').notNull().references(() => landingPages.id, { onDelete: 'cascade' }),
  day: date('day').notNull(),
  views: integer('views').notNull().default(0),
  starts: integer('starts').notNull().default(0),
  submissions: integer('submissions').notNull().default(0),
}, (t) => ({ byDay: uniqueIndex('landing_page_stats_day_idx').on(t.pageId, t.day) }));

/* ───────────────── templates, attachments, audit, jobs ───────────── */

export const templates = pgTable('templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  channel: text('channel').notNull(),          // email | sms | whatsapp
  key: text('key').notNull(),
  name: text('name').notNull(),
  description: text('description'),            // internal note, separate from the name
  subject: text('subject'),
  body: text('body').notNull(),
  /** Named variables mapped to field keys — not positional {{1}}. */
  variables: jsonb('variables').$type<{ name: string; fieldKey?: string; fallback?: string }[]>().notNull().default([]),
  buttons: jsonb('buttons').$type<{ text: string; type: string }[]>().notNull().default([]),
  /** External approval lifecycle (Meta/DLT): local | pending | approved | rejected */
  approvalStatus: text('approval_status').notNull().default('local'),
  externalId: text('external_id'),
  dltTemplateId: text('dlt_template_id'),
  /** Meta's own reason, kept verbatim — a rejection nobody can read is a rejection nobody can fix. */
  rejectionReason: text('rejection_reason'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
  /** Retired without being deleted: history keeps referring to it. */
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  /** A tenant may hold more than one WhatsApp Business Account. */
  wabaId: text('waba_id'),
  category: text('category'),
  /** What this message is for: calling | whatsapp | sms | email_marketing | reactivation | transactional */
  purpose: text('purpose').notNull().default('transactional'),
  claimsCheckPassed: boolean('claims_check_passed'),
  active: boolean('active').notNull().default(true),
}, (t) => ({ orgKey: uniqueIndex('templates_org_key_idx').on(t.organizationId, t.channel, t.key) }));

/**
 * India's DLT registry, modelled rather than assumed.
 *
 * TRAI requires every commercial SMS template and sender ID to be pre-registered
 * against a principal entity. Leaving it out would produce a deployment where
 * every SMS is rejected by the operator with an error nothing in the product can
 * explain — which is why the original had it as a first-class screen and why it is
 * one here.
 */
export const dltRegistrations = pgTable('dlt_registrations', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  /** entity | sender | template */
  kind: text('kind').notNull(),
  value: text('value').notNull(),
  label: text('label'),
  templateId: uuid('template_id').references(() => templates.id, { onDelete: 'set null' }),
  route: text('route'),
  status: text('status').notNull().default('active'),
  registeredAt: timestamp('registered_at', { withTimezone: true }),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byValue: uniqueIndex('dlt_registrations_value_idx').on(t.organizationId, t.kind, t.value) }));

/**
 * Which template the system sends for an event it triggers itself.
 *
 * Unset is a valid state: the system falls back to a built-in message, so a
 * binding is an improvement rather than a prerequisite. That is the original's own
 * design and it is right — a product that cannot send a receipt until somebody
 * configures a receipt template is a product that silently sends nothing.
 */
export const templateBindings = pgTable('template_bindings', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  eventKey: text('event_key').notNull(),
  channel: text('channel').notNull(),
  templateId: uuid('template_id').references(() => templates.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ byEvent: uniqueIndex('template_bindings_event_idx').on(t.organizationId, t.eventKey, t.channel) }));

export const attachments = pgTable('attachments', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  leadId: uuid('lead_id').references(() => leads.id, { onDelete: 'cascade' }),
  applicationId: uuid('application_id').references(() => applications.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull().default('document'),
  documentType: text('document_type'),
  fileName: text('file_name').notNull(),
  contentType: text('content_type'),
  byteSize: integer('byte_size'),
  /** Object-store key. Access is via short-lived signed URLs only (fixes A1). */
  storageKey: text('storage_key').notNull(),
  uploadedById: uuid('uploaded_by_id').references(() => memberships.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Every file access is logged — the old system had none. */
export const attachmentAccessLog = pgTable('attachment_access_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  attachmentId: uuid('attachment_id').notNull().references(() => attachments.id, { onDelete: 'cascade' }),
  membershipId: uuid('membership_id').references(() => memberships.id),
  ip: text('ip'),
  accessedAt: timestamp('accessed_at', { withTimezone: true }).notNull().defaultNow(),
});

export const auditLog = pgTable('audit_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  category: text('category').notNull(),         // lead | stage | field | user | automation | …
  action: text('action').notNull(),             // created | updated | deleted | …
  entityId: text('entity_id'),
  actorId: uuid('actor_id').references(() => memberships.id),
  actorKind: text('actor_kind').notNull().default('user'),
  /** Field-level before/after — the best feature of the system we replaced. */
  changes: jsonb('changes').$type<{ field: string; from: unknown; to: unknown }[]>().notNull().default([]),
  /** Required on high-impact actions (permission change, break-glass, bulk delete). */
  reason: text('reason'),
  ip: text('ip'),
  deviceClass: text('device_class'),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byOrg: index('audit_org_idx').on(t.organizationId, t.occurredAt),
  byEntity: index('audit_entity_idx').on(t.category, t.entityId, t.occurredAt),
}));

export const bulkActions = pgTable('bulk_actions', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  type: text('type').notNull(),                 // lead_assignment | stage_change | bulk_update | …
  actorId: uuid('actor_id').references(() => memberships.id),
  targetCount: integer('target_count').notNull().default(0),
  successCount: integer('success_count').notNull().default(0),
  errorCount: integer('error_count').notNull().default(0),
  status: text('status').notNull().default('queued'),
  /** Prior values, so a bulk action can be rolled back. */
  undoData: jsonb('undo_data').$type<Record<string, unknown>[]>().notNull().default([]),
  undoneAt: timestamp('undone_at', { withTimezone: true }),
  errorFileKey: text('error_file_key'),
  reason: text('reason'),
  filterSnapshot: jsonb('filter_snapshot').$type<Record<string, unknown>>(),
  approvedById: uuid('approved_by_id'),
  reversibleUntil: timestamp('reversible_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const jobs = pgTable('jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id'),
  kind: text('kind').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
  state: jobStateEnum('state').notNull().default('queued'),
  runAt: timestamp('run_at', { withTimezone: true }).notNull().defaultNow(),
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(5),
  lastError: text('last_error'),
  lockedAt: timestamp('locked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ pending: index('jobs_pending_idx').on(t.state, t.runAt) }));

/* ──────────────────────── integration credentials ────────────────────
   Providers were configured by environment variable, which meant a
   deployment for every credential change and no way for an administrator
   to see what was connected. Credentials live here instead: non-secret
   settings in `config`, secrets encrypted at rest in `secrets`.          */

export const integrations = pgTable('integrations', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  /** Matches a key in the provider catalogue — whatsapp_meta, sms_msg91, … */
  provider: text('provider').notNull(),
  /** Free-text label, so two accounts of the same provider stay distinguishable. */
  name: text('name'),
  enabled: boolean('enabled').notNull().default(false),
  /** Non-secret settings: sender ids, endpoints, region, caller id. */
  config: jsonb('config').$type<Record<string, string>>().notNull().default({}),
  /** AES-256-GCM ciphertext, keyed per field. Never returned to the browser. */
  secrets: jsonb('secrets').$type<Record<string, string>>().notNull().default({}),
  /** unconfigured | ok | failed */
  status: text('status').notNull().default('unconfigured'),
  lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
  lastError: text('last_error'),
  updatedById: uuid('updated_by_id').references(() => memberships.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  orgProvider: uniqueIndex('integrations_org_provider_idx').on(t.organizationId, t.provider),
}));

/* ───────────────────── public enquiry forms ──────────────────────── */

/**
 * A public form is a selection from the field registry, not a second definition of
 * the same fields. `fields` holds registry ids and a per-form required flag; the
 * label, type, options and validation all still come from the registry, so a field
 * relabelled once is relabelled everywhere and a retired field stops collecting.
 */
export const publicForms = pgTable('public_forms', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  /** URL segment. Globally unique, because /f/<slug> carries no tenant. */
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  headline: text('headline').notNull(),
  intro: text('intro'),
  submitLabel: text('submit_label').notNull().default('Submit'),
  fields: jsonb('fields').$type<{ fieldId: string; required: boolean }[]>().notNull().default([]),
  /** Attribution is bound to the form, never supplied by the page that posts to it. */
  channelGroupId: uuid('channel_group_id').references(() => channelGroups.id),
  campaign: text('campaign'),
  journeyId: uuid('journey_id').references(() => journeys.id),
  stageId: uuid('stage_id').references(() => stages.id),
  assigneeId: uuid('assignee_id').references(() => memberships.id),
  /** When set, the form offers a course picker drawn from this taxonomy level. */
  taxonomyLevelOrdinal: integer('taxonomy_level_ordinal'),
  consentText: text('consent_text').notNull().default('I agree to be contacted about this enquiry.'),
  successHeadline: text('success_headline').notNull().default('Thank you — we have your details.'),
  successBody: text('success_body'),
  redirectUrl: text('redirect_url'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  bySlug: uniqueIndex('public_forms_slug_idx').on(t.slug),
  byOrg: index('public_forms_org_idx').on(t.organizationId),
}));

/** Every submission, including the ones that were refused. */
export const formSubmissions = pgTable('form_submissions', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  formId: uuid('form_id').notNull().references(() => publicForms.id, { onDelete: 'cascade' }),
  leadId: uuid('lead_id').references(() => leads.id),
  /** created | reenquiry | rejected | spam */
  outcome: text('outcome').notNull(),
  reason: text('reason'),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
  ip: text('ip'),
  userAgent: text('user_agent'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byForm: index('form_submissions_form_idx').on(t.formId, t.createdAt),
  byOrg: index('form_submissions_org_idx').on(t.organizationId, t.createdAt),
  byIp: index('form_submissions_ip_idx').on(t.ip, t.createdAt),
}));
