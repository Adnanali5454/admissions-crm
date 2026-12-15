-- Telephony: DID numbers, agent mapping, and how an incoming call becomes a lead.
--
-- The teardown's finding on this screen is the reason it exists in this shape:
-- "DIDs last synced 52 days ago", while calls are the most-measured activity in
-- the entire reporting suite. Telephony number mapping going stale is silent — a
-- DID that has been reassigned keeps attributing calls to whoever used to own it,
-- and every counsellor-performance number quietly drifts.
--
-- So a DID row records when it was last seen from the provider, and the screen
-- says how long ago that was rather than leaving it to be discovered.

CREATE TABLE IF NOT EXISTS did_numbers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- The provider this number lives on, matching an integrations catalogue key.
  provider text NOT NULL,
  -- E.164 where the provider gives it; whatever they give us where they do not.
  number text NOT NULL,
  label text,
  -- Which counsellor calls on this number belong to. Null means unmapped, which is
  -- the state that quietly loses attribution.
  membership_id uuid REFERENCES user_org_memberships(id) ON DELETE SET NULL,
  -- What an inbound call on this number should create.
  inbound_stage_id uuid REFERENCES stages(id),
  inbound_channel_group_id uuid REFERENCES channel_groups(id),
  inbound_campaign text,
  -- Whether an unrecognised caller on this number becomes a lead at all.
  creates_leads boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  last_synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS did_numbers_number_idx
  ON did_numbers (organization_id, provider, number);
CREATE INDEX IF NOT EXISTS did_numbers_org_idx ON did_numbers (organization_id, active);

-- Every call event the provider pushed at us, kept whether or not we could place
-- it. A call we could not attribute is the most interesting row in this table and
-- the one a "we never got that call" conversation actually needs.
CREATE TABLE IF NOT EXISTS call_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider text NOT NULL,
  provider_call_id text,
  direction text NOT NULL,             -- inbound | outbound
  from_number text,
  to_number text,
  did_id uuid REFERENCES did_numbers(id) ON DELETE SET NULL,
  lead_id uuid REFERENCES leads(id) ON DELETE SET NULL,
  membership_id uuid REFERENCES user_org_memberships(id) ON DELETE SET NULL,
  status text,                          -- answered | missed | busy | failed
  duration_seconds integer,
  recording_url text,
  -- created_lead | matched_lead | unattributed | rejected, and why.
  outcome text NOT NULL DEFAULT 'unattributed',
  reason text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS call_events_org_idx ON call_events (organization_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS call_events_lead_idx ON call_events (lead_id, occurred_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS call_events_provider_idx
  ON call_events (organization_id, provider, provider_call_id)
  WHERE provider_call_id IS NOT NULL;
