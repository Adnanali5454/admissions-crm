-- Migration: a value map kept forever (so old reports can be reproduced) and a reconciliation record per run.
ALTER TABLE migration_runs ADD COLUMN IF NOT EXISTS reconciliation jsonb;
ALTER TABLE migration_runs ADD COLUMN IF NOT EXISTS source_system text NOT NULL DEFAULT 'manual_csv';
ALTER TABLE migration_runs ADD COLUMN IF NOT EXISTS source_timezone text NOT NULL DEFAULT 'Asia/Kolkata';
CREATE TABLE IF NOT EXISTS migration_value_map (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind text NOT NULL,                       -- stage | owner | source | medium
  from_value text NOT NULL,                 -- lower-cased; stage is "stage|sub_stage"
  to_id uuid,                               -- stage id, sub-stage id (to_id2), membership id, source id…
  to_id2 uuid,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, kind, from_value)
);

-- Ad spend by campaign and day, loaded from Meta / Google exports, so cost per lead is measured.
CREATE TABLE IF NOT EXISTS ad_spend (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  day date NOT NULL,
  platform text NOT NULL DEFAULT 'meta',
  campaign text NOT NULL,
  amount numeric(12,2) NOT NULL,
  impressions int,
  clicks int,
  PRIMARY KEY (organization_id, day, platform, campaign)
);
