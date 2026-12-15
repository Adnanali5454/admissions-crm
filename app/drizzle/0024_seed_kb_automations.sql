-- Two automations the knowledge base needs, off until their integrations are connected.
INSERT INTO automations (organization_id, name, description, trigger, trigger_config, actions, priority, active)
SELECT o.id, 'CRM to LMS', 'When a lead becomes Onboarded, create the learner in the LMS and enrol them.', 'stage_changed',
       jsonb_build_object('toStage', (SELECT s.id::text FROM stages s WHERE s.organization_id=o.id AND s.name='Onboarded' LIMIT 1)),
       '[{"id":"a1","type":"enrol_lms","config":{}}]'::jsonb, 80, false
  FROM organizations o
 WHERE NOT EXISTS (SELECT 1 FROM automations a WHERE a.organization_id=o.id AND a.name='CRM to LMS');
INSERT INTO automations (organization_id, name, description, trigger, trigger_config, actions, priority, active)
SELECT o.id, 'Open finance case on registration', 'A registration payment opens the finance hand-off.', 'payment_succeeded', '{}'::jsonb,
       '[{"id":"a1","type":"open_finance_case","config":{}}]'::jsonb, 90, false
  FROM organizations o WHERE NOT EXISTS (SELECT 1 FROM automations a WHERE a.organization_id=o.id AND a.name='Open finance case on registration');
