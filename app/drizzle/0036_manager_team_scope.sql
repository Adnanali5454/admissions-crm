-- edMission shows a Manager the leads of their own groups, not the whole organisation. Applied once (marker row), so a later edit in Admin > Roles is kept.
DO $d$ BEGIN
IF NOT EXISTS (SELECT 1 FROM edm_seed_marker WHERE k='manager_team_scope_2026_10_28') THEN
  UPDATE role_permissions rp SET scope='team' FROM roles r
   WHERE r.id=rp.role_id AND r.name='Manager'
     AND rp.permission_id ~ '^(lead\.|application\.|payment\.|consent\.|duplicate\.|pii\.|report\.view)';
  INSERT INTO edm_seed_marker (k) VALUES ('manager_team_scope_2026_10_28');
END IF;
END $d$;
