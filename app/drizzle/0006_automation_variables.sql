-- Variables and secrets for the automation engine and the template language.
--
-- Two classes in one table, separated by `secret`. A variable is stored in the
-- clear and may be printed in a run log; a secret is encrypted with the same
-- AES-256-GCM key that protects integration credentials and is masked
-- everywhere it is displayed.
--
-- Keys are upper snake case and unique per organisation, because they are
-- referenced by name as {{vars.KEY}} and a duplicate would resolve by luck.
CREATE TABLE IF NOT EXISTS automation_variables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  key text NOT NULL,
  description text,
  secret boolean NOT NULL DEFAULT false,
  -- Plain value for a variable; the encrypted envelope for a secret.
  value text NOT NULL DEFAULT '',
  -- Stamped whenever a render or a workflow reads it, so a value nobody uses
  -- can be told apart from one that is load-bearing before anybody deletes it.
  last_used_at timestamptz,
  created_by_id uuid REFERENCES user_org_memberships(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS automation_variables_key_idx
  ON automation_variables (organization_id, key);
