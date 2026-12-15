-- Which columns each person sees on a list, and in what order (edMission: Leads > Columns).
CREATE TABLE IF NOT EXISTS list_column_prefs (
  membership_id uuid NOT NULL REFERENCES user_org_memberships(id) ON DELETE CASCADE,
  entity text NOT NULL DEFAULT 'lead',
  columns text[] NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (membership_id, entity)
);
