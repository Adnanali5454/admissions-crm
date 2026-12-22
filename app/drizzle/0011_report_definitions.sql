-- Saved report definitions.
--
-- The product we replaced stored the English question AND the generated SQL, then
-- re-ran that SQL indefinitely. The teardown found the failure that invites: a
-- report whose stated intent names five pipeline stages this tenant does not have,
-- with four hard-coded stage UUIDs in the SQL underneath. The intent and the query
-- describe different things and no reader of the report would know.
--
-- Here the English question is kept — it is the good half of that design, and most
-- tools throw the prompt away — but what is stored alongside it is a structured
-- definition, not SQL. The query is compiled on every run, so renaming a column
-- updates every report at once and a definition that no longer resolves fails
-- loudly with the offending key named.
CREATE TABLE IF NOT EXISTS report_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  -- The question as a person asked it, kept so a report can be explained,
  -- regenerated or audited later.
  intent text,
  -- dataset, measures, dimensions, filters, window, ordering.
  spec jsonb NOT NULL DEFAULT '{}'::jsonb,
  report_type text NOT NULL DEFAULT 'table',
  chart_type text NOT NULL DEFAULT 'table',
  -- Explicit sharing, per person and per role. Empty both means private to its author.
  shared_with_membership_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  shared_with_role_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- A draft is work in progress and is not offered to anyone else.
  is_draft boolean NOT NULL DEFAULT true,
  -- The verification the original had no equivalent of: who confirmed that the
  -- compiled query answers the stated intent, when, and against how many rows.
  verified_at timestamptz,
  verified_by_id uuid REFERENCES user_org_memberships(id),
  verified_row_count integer,
  verified_readback text,
  created_by_id uuid REFERENCES user_org_memberships(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The previous CRM had "Call Performance by Counsellor" three times and "Campaign Stage
-- Conversion" twice under near-identical names, with no dedupe. A unique name per
-- organisation is the cheapest possible fix.
CREATE UNIQUE INDEX IF NOT EXISTS report_definitions_name_idx
  ON report_definitions (organization_id, lower(name));

CREATE INDEX IF NOT EXISTS report_definitions_org_idx
  ON report_definitions (organization_id, is_draft, updated_at DESC);

-- Every run, so a number quoted in a meeting can be traced back to the definition
-- that produced it and the moment it was produced.
CREATE TABLE IF NOT EXISTS report_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  report_id uuid NOT NULL REFERENCES report_definitions(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES user_org_memberships(id),
  row_count integer,
  duration_ms integer,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS report_runs_report_idx
  ON report_runs (organization_id, report_id, created_at DESC);
