-- CRM data migration: runs, per-row errors, and saved column mappings.
--
-- The teardown's read on the original is that the fix-and-resubmit loop is the
-- part that matters, and the evidence was in the history itself: a file literally
-- named `error_IVR Response … .csv` had been downloaded, corrected and re-uploaded.
-- That loop only works if the error file is real CSV with the original row in it,
-- so `row` below stores the row as it arrived rather than a description of it.
--
-- What the original had no visible control for, and the teardown called the single
-- biggest source of CRM data rot: deduplication on import. That is a first-class
-- part of a run here, recorded with the run so a month later somebody can see which
-- rule produced the records they are looking at.

CREATE TABLE IF NOT EXISTS migration_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  file_name text,
  -- lead | raw — which journey imported rows land in.
  journey_id uuid REFERENCES journeys(id),
  -- Column mapping actually used, kept so a run can be explained and repeated.
  mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- phone | email | both | none, and skip | update | reenquiry.
  dedupe_on text NOT NULL DEFAULT 'phone',
  on_duplicate text NOT NULL DEFAULT 'skip',
  assign_to uuid REFERENCES user_org_memberships(id),
  assign_mode text NOT NULL DEFAULT 'none',   -- none | fixed | round_robin
  channel_group_id uuid REFERENCES channel_groups(id),
  stage_id uuid REFERENCES stages(id),
  campaign text,
  dry_run boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'completed',   -- completed | partial | failed | rolled_back
  total_rows integer NOT NULL DEFAULT 0,
  created_count integer NOT NULL DEFAULT 0,
  updated_count integer NOT NULL DEFAULT 0,
  skipped_count integer NOT NULL DEFAULT 0,
  error_count integer NOT NULL DEFAULT 0,
  -- Ids created by this run, so it can be rolled back exactly.
  created_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  rolled_back_at timestamptz,
  actor_id uuid REFERENCES user_org_memberships(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS migration_runs_org_idx
  ON migration_runs (organization_id, created_at DESC);

-- One row per rejected row, with the original cells, so the error file that comes
-- out of a run can be corrected and fed straight back in.
CREATE TABLE IF NOT EXISTS migration_errors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES migration_runs(id) ON DELETE CASCADE,
  line integer NOT NULL,
  reason text NOT NULL,
  row jsonb NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS migration_errors_run_idx ON migration_errors (run_id, line);

-- A recurring feed has the same headers every week. Saving the mapping once is the
-- difference between a five-minute weekly job and a fifteen-minute one.
CREATE TABLE IF NOT EXISTS migration_presets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_on text NOT NULL DEFAULT 'phone',
  on_duplicate text NOT NULL DEFAULT 'skip',
  journey_id uuid REFERENCES journeys(id),
  stage_id uuid REFERENCES stages(id),
  channel_group_id uuid REFERENCES channel_groups(id),
  campaign text,
  assign_mode text NOT NULL DEFAULT 'none',
  assign_to uuid REFERENCES user_org_memberships(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS migration_presets_name_idx
  ON migration_presets (organization_id, lower(name));
