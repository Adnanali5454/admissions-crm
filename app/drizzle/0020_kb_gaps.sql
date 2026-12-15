-- Knowledge-base gap closure: the records the spec calls for that the first build left out.
-- Every statement is idempotent so run-local.sh can apply it on every restart.
-- Columns added to existing tables live in schema.ts as well (drizzle-kit push would
-- otherwise drop them); tables that are new here live only in this file, like the
-- migration tables before them.


-- ── columns on existing tables (mirrors schema.ts; drizzle-kit cannot introspect this
-- database because of the lower(name) expression indexes, so SQL is the source of truth) ──
ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS date_of_birth text,
  ADD COLUMN IF NOT EXISTS is_minor boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS lead_type text NOT NULL DEFAULT 'learner_prospect',
  ADD COLUMN IF NOT EXISTS creation_source text NOT NULL DEFAULT 'live_form',
  ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS first_touch_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_touch_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_call_at timestamptz,
  ADD COLUMN IF NOT EXISTS next_follow_up_at timestamptz,
  ADD COLUMN IF NOT EXISTS owner_since timestamptz,
  ADD COLUMN IF NOT EXISTS external_ids jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS legacy jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS duplicate_group_id uuid,
  ADD COLUMN IF NOT EXISTS pii_purged_at timestamptz;
ALTER TABLE lead_sources
  ADD COLUMN IF NOT EXISTS ad_set_id text, ADD COLUMN IF NOT EXISTS ad_id text,
  ADD COLUMN IF NOT EXISTS form_id text, ADD COLUMN IF NOT EXISTS leadgen_id text,
  ADD COLUMN IF NOT EXISTS utm_source text, ADD COLUMN IF NOT EXISTS utm_campaign text,
  ADD COLUMN IF NOT EXISTS source_code text, ADD COLUMN IF NOT EXISTS platform text,
  ADD COLUMN IF NOT EXISTS consent_record_id uuid;
ALTER TABLE followups
  ADD COLUMN IF NOT EXISTS created_by_id uuid, ADD COLUMN IF NOT EXISTS completed_by_id uuid,
  ADD COLUMN IF NOT EXISTS missed_at timestamptz, ADD COLUMN IF NOT EXISTS rescheduled_from_id uuid,
  ADD COLUMN IF NOT EXISTS reschedule_count int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reason text, ADD COLUMN IF NOT EXISTS owner_at_due_id uuid,
  ADD COLUMN IF NOT EXISTS created_via text NOT NULL DEFAULT 'ui';
ALTER TABLE lead_activities
  ADD COLUMN IF NOT EXISTS call_disposition text, ADD COLUMN IF NOT EXISTS reason_code text,
  ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'ui', ADD COLUMN IF NOT EXISTS touch_kind text,
  ADD COLUMN IF NOT EXISTS bulk_action_id uuid;
ALTER TABLE call_events
  ADD COLUMN IF NOT EXISTS disposition text, ADD COLUMN IF NOT EXISTS disposition_at timestamptz,
  ADD COLUMN IF NOT EXISTS disposition_by_id uuid, ADD COLUMN IF NOT EXISTS followup_id uuid,
  ADD COLUMN IF NOT EXISTS recording_consent_logged boolean NOT NULL DEFAULT false;
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS created_by_id uuid, ADD COLUMN IF NOT EXISTS link_clicked_at timestamptz,
  ADD COLUMN IF NOT EXISTS installment_no int, ADD COLUMN IF NOT EXISTS plan_id uuid;
ALTER TABLE user_org_memberships
  ADD COLUMN IF NOT EXISTS allocation_weight int NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS on_duty boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS max_open_leads int,
  ADD COLUMN IF NOT EXISTS accessible_stage_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS message_limits jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS active_from timestamptz, ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS group_id uuid;
ALTER TABLE bulk_actions
  ADD COLUMN IF NOT EXISTS reason text, ADD COLUMN IF NOT EXISTS filter_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS approved_by_id uuid, ADD COLUMN IF NOT EXISTS reversible_until timestamptz;
ALTER TABLE templates
  ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'transactional',
  ADD COLUMN IF NOT EXISTS claims_check_passed boolean;

-- ── ownership history ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS ownership_spans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  owner_id uuid REFERENCES user_org_memberships(id),
  from_at timestamptz NOT NULL DEFAULT now(),
  to_at timestamptz,
  -- new_lead_allocation | reenquiry_to_last_owner | reenquiry_owner_off_duty |
  -- manager_reshuffle | sla_escalation_repool | leaver | capacity_rebalance | bulk_import | manual
  reason text NOT NULL DEFAULT 'manual',
  note text,
  assigned_by_id uuid REFERENCES user_org_memberships(id),
  assigned_by_kind text NOT NULL DEFAULT 'user',      -- user | automation | system | import
  approver_id uuid REFERENCES user_org_memberships(id),
  bulk_action_id uuid,
  open_followups_at_change int
);
CREATE INDEX IF NOT EXISTS ownership_spans_lead_idx ON ownership_spans (lead_id, from_at);

-- ── consent ledger ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS consent_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  -- calling | whatsapp | sms | email_marketing | capi_meta_sharing | nbfc_data_sharing | call_recording | reactivation
  purpose text NOT NULL,
  -- given | withdrawn | unknown_legacy | not_required | expired
  status text NOT NULL,
  given_at timestamptz,
  withdrawn_at timestamptz,
  -- meta_form | web_form | call_verbal | whatsapp_optin | sms_optin | walk_in_paper | import_asserted | manual_add
  capture_channel text NOT NULL,
  notice_version text NOT NULL DEFAULT 'v1',
  evidence_ref text,
  given_by text NOT NULL DEFAULT 'self',               -- self | guardian
  recorded_by_id uuid REFERENCES user_org_memberships(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS consent_lead_idx ON consent_records (lead_id, purpose, created_at DESC);

-- ── duplicate groups: flag, never silently merge ─────────────────────────────
CREATE TABLE IF NOT EXISTS duplicate_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  reason text NOT NULL,                                -- same_alt_phone | same_email | same_name_and_city | manual_flag
  status text NOT NULL DEFAULT 'open',                 -- open | confirmed_same | confirmed_different | merged
  reviewed_by_id uuid REFERENCES user_org_memberships(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS duplicate_group_members (
  group_id uuid NOT NULL REFERENCES duplicate_groups(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, lead_id)
);

-- ── API keys for machine callers; only a hash is stored ──────────────────────
CREATE TABLE IF NOT EXISTS api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL DEFAULT '{leads:read}',
  created_by_id uuid REFERENCES user_org_memberships(id),
  last_used_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── per-source intake endpoints (key in a header, never in the URL) ──────────
CREATE TABLE IF NOT EXISTS intake_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  slug text NOT NULL,
  key_hash text NOT NULL,
  key_prefix text NOT NULL,
  channel_group_id uuid REFERENCES channel_groups(id),
  default_medium text,
  default_campaign text,
  daily_cap int,
  journey text NOT NULL DEFAULT 'lead',                -- lead | raw
  allow_without_course boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, slug)
);
CREATE TABLE IF NOT EXISTS intake_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  source_id uuid REFERENCES intake_sources(id) ON DELETE SET NULL,
  kind text NOT NULL DEFAULT 'lead',                   -- lead | meta_leadgen | whatsapp | sms_dlr | payment
  outcome text NOT NULL,                               -- created | duplicate | rejected | capped | error | accepted
  lead_id uuid,
  ip text,
  request jsonb,
  response jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS intake_log_org_idx ON intake_log (organization_id, at DESC);

-- ── raw inbound bodies, kept for replay and purged on schedule ───────────────
CREATE TABLE IF NOT EXISTS raw_payloads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES organizations(id) ON DELETE CASCADE,
  source text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  body jsonb NOT NULL,
  purge_after timestamptz NOT NULL DEFAULT now() + interval '180 days'
);

-- ── outbound webhooks with delivery log ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS webhook_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  url text NOT NULL,
  secret text NOT NULL,
  events text[] NOT NULL DEFAULT '{lead_created,lead_updated}',
  rate_per_second int NOT NULL DEFAULT 1,
  active boolean NOT NULL DEFAULT true,
  field_map jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
  event text NOT NULL,
  idempotency_key text NOT NULL,
  request jsonb,
  status int,
  response text,
  attempts int NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'queued',                -- queued | delivered | failed
  next_attempt_at timestamptz DEFAULT now(),
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_sub_idx ON webhook_deliveries (subscription_id, at DESC);

-- ── notifications ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL REFERENCES user_org_memberships(id) ON DELETE CASCADE,
  kind text NOT NULL,
  title text NOT NULL,
  body text,
  link text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_member_idx ON notifications (membership_id, read_at, created_at DESC);
CREATE TABLE IF NOT EXISTS notification_prefs (
  membership_id uuid NOT NULL REFERENCES user_org_memberships(id) ON DELETE CASCADE,
  kind text NOT NULL,
  in_app boolean NOT NULL DEFAULT true,
  push boolean NOT NULL DEFAULT false,
  PRIMARY KEY (membership_id, kind)
);

-- ── scheduled reports ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS report_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  report_id uuid NOT NULL,
  frequency text NOT NULL DEFAULT 'daily',             -- daily | weekly | monthly
  send_time text NOT NULL DEFAULT '08:00',
  range_days int NOT NULL DEFAULT 7,
  recipients uuid[] NOT NULL DEFAULT '{}',
  last_sent_at timestamptz,
  created_by_id uuid REFERENCES user_org_memberships(id),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── counsellor targets ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS counsellor_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL REFERENCES user_org_memberships(id) ON DELETE CASCADE,
  metric text NOT NULL,                                -- calls | followups | meetings | applications | enrolled
  per_day int NOT NULL,
  UNIQUE (membership_id, metric)
);

-- ── teams / groups (reporting tree) ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  parent_id uuid REFERENCES groups(id) ON DELETE SET NULL,
  head_id uuid REFERENCES user_org_memberships(id) ON DELETE SET NULL,
  vertical text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── finance cases (registration → NBFC → completion, drop, refund) ───────────
CREATE TABLE IF NOT EXISTS finance_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  registered_at timestamptz NOT NULL DEFAULT now(),
  finance_owner_id uuid REFERENCES user_org_memberships(id),
  payment_plan text,                                   -- full_pay | nbfc_emi | other
  status text NOT NULL DEFAULT 'pending',              -- pending | documents_requested | nbfc_in_progress | approved | rejected_try_next | done | drop | refunded
  nbfc_attempts jsonb NOT NULL DEFAULT '[]'::jsonb,    -- [{partner, outcome, at}] — no bank or ID numbers
  documents_status text,
  nbfc_consent_id uuid,
  drop_reason text,                                    -- family_said_no | loan_rejected | credit_default | found_job | changed_mind | other
  dropped_at timestamptz,
  refund_reason text,                                  -- promise_not_met | personal | duplicate_payment | other
  promise_coded boolean NOT NULL DEFAULT false,
  completed_at timestamptz,
  lms_enrolment_ref text,
  assigned_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lead_id)
);

-- ── referrals ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  referrer_type text NOT NULL DEFAULT 'learner',
  referrer_ref text,
  code text NOT NULL,
  referred_lead_id uuid REFERENCES leads(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'open',                 -- open | lead_created | enrolled | rewarded | rejected
  reward_trigger text NOT NULL DEFAULT 'after_enrolment',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);

-- ── reactivation waves ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS reactivation_waves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  pool_filter jsonb NOT NULL DEFAULT '{}'::jsonb,
  consent_basis text,
  dnd_scrubbed_at timestamptz,
  drip_size int NOT NULL DEFAULT 20,
  owner_group_id uuid REFERENCES groups(id),
  status text NOT NULL DEFAULT 'draft',                -- draft | sized | consent_checked | dnd_scrubbed | dripping | closed
  kill_floor numeric,
  results jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_id uuid REFERENCES user_org_memberships(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);
CREATE TABLE IF NOT EXISTS reactivation_members (
  wave_id uuid NOT NULL REFERENCES reactivation_waves(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'pending',               -- pending | excluded_consent | excluded_dnd | released | replied | enrolled
  released_at timestamptz,
  PRIMARY KEY (wave_id, lead_id)
);

-- ── counselling / verified sessions ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS session_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  host_id uuid REFERENCES user_org_memberships(id),
  scheduled_at timestamptz NOT NULL,
  meeting_url text,
  recording_ref text,
  recording_consent_logged boolean NOT NULL DEFAULT false,
  outcome text,
  status text NOT NULL DEFAULT 'scheduled',            -- scheduled | held | no_show | cancelled
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── export log ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS export_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  membership_id uuid REFERENCES user_org_memberships(id),
  entity text NOT NULL,
  filter jsonb,
  row_count int NOT NULL,
  includes_pii boolean NOT NULL DEFAULT false,
  ip text,
  approved_by_id uuid REFERENCES user_org_memberships(id),
  reason text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS export_log_org_idx ON export_log (organization_id, at DESC);

-- ── login attempts, for rate limiting and lockout ────────────────────────────
CREATE TABLE IF NOT EXISTS login_attempts (
  id bigserial PRIMARY KEY,
  email text NOT NULL,
  ip text,
  success boolean NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_attempts_email_idx ON login_attempts (email, at DESC);

-- ── erasure requests ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erasure_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id uuid REFERENCES leads(id) ON DELETE SET NULL,
  requested_by text,
  status text NOT NULL DEFAULT 'requested',            -- requested | verified | warned | erased | refused
  warned_at timestamptz,
  erase_after timestamptz,
  erased_at timestamptz,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── time-boxed support / partner access grants ───────────────────────────────
CREATE TABLE IF NOT EXISTS access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL REFERENCES user_org_memberships(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'vendor_support',         -- vendor_support | external_partner
  granted_by_id uuid REFERENCES user_org_memberships(id),
  starts_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

-- ── claims library: phrases a promotional send must not contain ──────────────
CREATE TABLE IF NOT EXISTS banned_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  phrase text NOT NULL,
  reason text,
  active boolean NOT NULL DEFAULT true,
  UNIQUE (organization_id, phrase)
);

-- ── email suppression (unsubscribe) ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS email_suppressions (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email text NOT NULL,
  reason text NOT NULL DEFAULT 'unsubscribed',
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, email)
);

-- ── installment plans ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS installment_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  application_id uuid,
  total numeric(12,2) NOT NULL,
  currency text NOT NULL DEFAULT 'INR',
  created_by_id uuid REFERENCES user_org_memberships(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── holidays and working hours for SLA clocks ────────────────────────────────
CREATE TABLE IF NOT EXISTS holidays (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  day date NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (organization_id, day)
);

-- ── audit log is append-only ─────────────────────────────────────────────────
-- UPDATE is never allowed. DELETE is refused unless the connection says it is a retention or
-- test-cleanup session (crm.allow_audit_delete = on): the application never sets that, so no
-- user of the product — including an administrator — can remove an audit row.
CREATE OR REPLACE FUNCTION audit_log_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('crm.allow_audit_delete', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only (% refused)', TG_OP;
END; $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS audit_log_no_update ON audit_log;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();

-- Daily hash of the day's audit rows, so tampering is detectable off-server.
CREATE TABLE IF NOT EXISTS audit_hashes (
  organization_id uuid NOT NULL,
  day date NOT NULL,
  row_count int NOT NULL,
  sha256 text NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, day)
);

-- ── backfills ────────────────────────────────────────────────────────────────
-- Existing leads were created by the demo seed or the live path; imports are marked later.
UPDATE leads SET owner_since = COALESCE(owner_since, created_at) WHERE assignee_id IS NOT NULL AND owner_since IS NULL;

-- Legacy leads have no consent basis on record: say so instead of leaving it blank.
INSERT INTO consent_records (organization_id, lead_id, purpose, status, capture_channel, notice_version)
SELECT l.organization_id, l.id, p.purpose, 'unknown_legacy', 'import_asserted', 'legacy'
  FROM leads l CROSS JOIN (VALUES ('whatsapp'),('sms'),('email_marketing'),('capi_meta_sharing'),('reactivation')) AS p(purpose)
 WHERE NOT EXISTS (SELECT 1 FROM consent_records c WHERE c.lead_id = l.id AND c.purpose = p.purpose);

-- Open spans for leads that already have an owner.
INSERT INTO ownership_spans (organization_id, lead_id, owner_id, from_at, reason, assigned_by_kind)
SELECT l.organization_id, l.id, l.assignee_id, COALESCE(l.owner_since, l.created_at), 'bulk_import', 'import'
  FROM leads l
 WHERE l.assignee_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM ownership_spans o WHERE o.lead_id = l.id);

-- Next follow-up, denormalised from the follow-up table.
UPDATE leads l SET next_follow_up_at = f.due
  FROM (SELECT lead_id, min(due_at) AS due FROM followups WHERE status = 'pending' GROUP BY lead_id) f
 WHERE f.lead_id = l.id AND l.next_follow_up_at IS NULL;

-- Default banned claims (CCPA coaching guidance).
INSERT INTO banned_claims (organization_id, phrase, reason)
SELECT o.id, v.phrase, v.reason FROM organizations o CROSS JOIN (VALUES
  ('100% placement', 'Guaranteed placement claim'),
  ('guaranteed job', 'Guaranteed placement claim'),
  ('guaranteed placement', 'Guaranteed placement claim'),
  ('assured package', 'Guaranteed salary claim'),
  ('guaranteed salary', 'Guaranteed salary claim'),
  ('100% job', 'Guaranteed placement claim')
) AS v(phrase, reason)
ON CONFLICT DO NOTHING;

-- Records that merely point at a person must not stop that person being removed: an audit-style
-- row keeps its meaning without the foreign key, so these references clear instead of blocking.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.conname, c.conrelid::regclass AS tbl, a.attname AS col
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
     WHERE c.contype = 'f' AND c.confrelid = 'user_org_memberships'::regclass
       AND c.confdeltype = 'a'
       AND c.conrelid::regclass::text IN ('ownership_spans','consent_records','api_keys','export_log','duplicate_groups',
           'report_schedules','finance_cases','reactivation_waves','session_bookings','access_grants','installment_plans','groups')
       AND NOT (SELECT attnotnull FROM pg_attribute WHERE attrelid=c.conrelid AND attnum = c.conkey[1])
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES user_org_memberships(id) ON DELETE SET NULL', r.tbl, r.conname, r.col);
  END LOOP;
END $$;
