-- Two form fields of ours that edMission does not have and that hold no data. Hidden, not deleted. Applied once (marker row).
DO $d$ BEGIN
IF NOT EXISTS (SELECT 1 FROM edm_seed_marker WHERE k='hide_non_live_fields_2026_10_28') THEN
  UPDATE fields f SET active=false
   WHERE f.key IN ('preferred_slot','payment_status_note')
     AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.data ? f.id::text);
  INSERT INTO edm_seed_marker (k) VALUES ('hide_non_live_fields_2026_10_28');
END IF;
END $d$;
