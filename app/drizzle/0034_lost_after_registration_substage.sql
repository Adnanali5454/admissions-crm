-- edMission keeps "Lost After Registration" as a sub-stage of Converted, not as a stage of its own.
-- Applied once (marker row). The separate stage is hidden rather than deleted, and only when no lead sits in it.
DO $d$ BEGIN
IF NOT EXISTS (SELECT 1 FROM edm_seed_marker WHERE k='lost_after_registration_substage_2026_10_28') THEN
  INSERT INTO sub_stages (organization_id, stage_id, name, sort_order, loss_category, active)
  SELECT s.organization_id, s.id, 'Lost After Registration', 3, 'genuine_loss', true
    FROM stages s
   WHERE s.name='Converted'
     AND NOT EXISTS (SELECT 1 FROM sub_stages x WHERE x.stage_id=s.id AND x.name='Lost After Registration');
  UPDATE stages SET active=false
   WHERE name='Lost After Registration'
     AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.stage_id=stages.id AND l.deleted_at IS NULL);
  UPDATE sub_stages SET active=false
   WHERE stage_id IN (SELECT id FROM stages WHERE name='Lost After Registration' AND active=false);
  INSERT INTO edm_seed_marker (k) VALUES ('lost_after_registration_substage_2026_10_28');
END IF;
END $d$;
