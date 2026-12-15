-- Fields and sub-stages edMission has that this CRM did not (captured 28 Oct 2026). Insert-only, so edits made later are never overwritten.
-- The option lists of the two payment dropdowns were not visible on edMission's list page (2 options each); Pending / Cleared is an assumption to confirm.
INSERT INTO fields (organization_id, key, label, type, group_id, contexts, is_system, validation, sort_order, pii_class, visible_to_roles, active)
SELECT o.id, v.k, v.l, v.t, (SELECT id FROM field_groups g WHERE g.organization_id=o.id AND g.name=v.grp), '["crm"]'::jsonb, false,
       CASE WHEN v.t='select' THEN '{"options": [{"label": "Pending", "value": "pending"}, {"label": "Cleared", "value": "cleared"}]}'::jsonb ELSE '{}'::jsonb END,
       jsonb_build_object('crm', 40 + v.n, 'quick_add', 999), 'none', '[]'::jsonb, true
FROM organizations o CROSS JOIN (VALUES
  (1,'status_payment','Status-Payment','select','Important Information'),
  (2,'date_and_time','Date and Time','textbox','Additional Information'),
  (3,'timing','Timing','date','Additional Information'),
  (4,'utm_source','UTM Source','textbox','Additional Information'),
  (5,'utm_campaign','UTM Campaign','textbox','Additional Information'),
  (6,'task_remark','Task Remark','textbox','Additional Information'),
  (7,'payment_status','Payment Status','select','Additional Information')
) AS v(n,k,l,t,grp)
WHERE NOT EXISTS (SELECT 1 FROM fields f WHERE f.organization_id=o.id AND f.key=v.k);

-- Onboarded is one sub-stage per batch on edMission.
INSERT INTO sub_stages (organization_id, stage_id, name, sort_order, active)
SELECT s.organization_id, s.id, v.name, v.n, true
FROM stages s CROSS JOIN (VALUES
  (1,'UI UX October Weekday - 2026'),(2,'UI UX October Weekend - 2026'),(3,'UI UX Nov Weekday - 2026'),
  (4,'UI UX Nov Weekend - 2026'),(5,'UI UX Dec Weekend - 2026'),(6,'UI UX Dec Weekday - 2026')
) AS v(n,name)
WHERE s.name='Onboarded'
  AND NOT EXISTS (SELECT 1 FROM sub_stages x WHERE x.stage_id=s.id AND x.name=v.name);
UPDATE sub_stages SET active=false
 WHERE name='Enrolled' AND stage_id IN (SELECT id FROM stages WHERE name='Onboarded')
   AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.sub_stage_id=sub_stages.id);
