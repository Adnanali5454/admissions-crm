-- edMission groups: a group has several heads and several members, each with a sibling-visibility flag.
-- groups.head_id stays for older code; its value is copied into group_heads once.
CREATE TABLE IF NOT EXISTS group_heads (
  group_id uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL REFERENCES user_org_memberships(id) ON DELETE CASCADE,
  sibling_visibility boolean NOT NULL DEFAULT false,
  PRIMARY KEY (group_id, membership_id)
);
CREATE TABLE IF NOT EXISTS group_members (
  group_id uuid NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL REFERENCES user_org_memberships(id) ON DELETE CASCADE,
  permission text NOT NULL DEFAULT 'view' CHECK (permission IN ('view','edit')),
  sibling_visibility boolean NOT NULL DEFAULT false,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, membership_id)
);
CREATE INDEX IF NOT EXISTS group_members_member_idx ON group_members (membership_id);
CREATE INDEX IF NOT EXISTS group_heads_member_idx ON group_heads (membership_id);
ALTER TABLE groups ADD COLUMN IF NOT EXISTS is_default boolean NOT NULL DEFAULT false;
INSERT INTO group_heads (group_id, membership_id)
  SELECT id, head_id FROM groups WHERE head_id IS NOT NULL ON CONFLICT DO NOTHING;
