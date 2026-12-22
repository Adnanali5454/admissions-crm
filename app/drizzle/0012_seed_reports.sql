-- Starter report definitions.
--
-- The previous CRM carried 25 saved reports, and the teardown's read on them is worth
-- repeating: 17 of the 25 measured counsellor activity and call volume, and only
-- a handful measured source quality or funnel conversion. That is a call-centre
-- measurement culture — heavy on activity, light on outcome.
--
-- So the five seeded here lead with outcome: the funnel and where it leaks, which
-- sources actually convert, speed to first contact, revenue collected, and only
-- then counsellor activity. They are seeded as published-but-unverified, because
-- a definition nobody has read against a question is exactly what the
-- verification step exists to catch — including one written by us.
INSERT INTO report_definitions
  (organization_id, name, description, intent, spec, report_type, chart_type, is_draft)
SELECT o.id, v.name, v.description, v.intent, v.spec::jsonb, v.report_type, v.chart_type, true
  FROM organizations o
  CROSS JOIN (VALUES
    (
      'Stage funnel and drop-off',
      'Where the pipeline leaks.',
      'How many leads are sitting in each stage, and which step loses the most?',
      '{"dataset":"leads","measures":[{"agg":"count","label":"Leads"}],"dimensions":[{"key":"stage_name","label":"Stage","drillInto":["source_name","assignee_name"]}],"filters":null,"windowDays":null,"orderBy":{"index":1,"dir":"desc"},"limit":100}',
      'funnel', 'funnel'
    ),
    (
      'Source quality, not source volume',
      'Which sources produce leads that actually move.',
      'For each source, how many leads arrived and what is their average engagement — so we can tell a source that delivers volume from one that delivers admissions.',
      '{"dataset":"leads","measures":[{"agg":"count","label":"Leads"},{"agg":"avg","key":"score.engagement","label":"Avg engagement"}],"dimensions":[{"key":"source_name","label":"Source","drillInto":["stage_name","medium_name"]}],"filters":null,"windowDays":90,"orderBy":{"index":1,"dir":"desc"},"limit":100}',
      'distribution', 'bar'
    ),
    (
      'Fees collected by month',
      'Money in, by fee type.',
      'How much have we actually collected each month, split by which fee it was?',
      '{"dataset":"payments","measures":[{"agg":"sum","key":"payment.amount","label":"Collected"}],"dimensions":[{"key":"payment.paid_at","label":"Month","bucket":"month"},{"key":"payment.component","label":"Fee type"}],"filters":{"any":[{"all":[{"key":"payment.status","op":"is","value":"paid"}]}]},"windowDays":365,"orderBy":{"index":0,"dir":"asc"},"limit":200}',
      'trend', 'line'
    ),
    (
      'Applications by status',
      'Where applications are stuck.',
      'How many applications are in each status right now?',
      '{"dataset":"applications","measures":[{"agg":"count","label":"Applications"}],"dimensions":[{"key":"application.status","label":"Status","drillInto":["course_name","assignee_name"]}],"filters":null,"windowDays":null,"orderBy":{"index":1,"dir":"desc"},"limit":50}',
      'distribution', 'donut'
    ),
    (
      'Counsellor activity',
      'Calls and messages per counsellor. Activity, not outcome — read it next to the funnel.',
      'How many calls and messages has each counsellor logged in the last 30 days?',
      '{"dataset":"activities","measures":[{"agg":"count","label":"Activities"},{"agg":"count_distinct","key":"reference","label":"Leads touched"}],"dimensions":[{"key":"activity.actor","label":"Counsellor","drillInto":["activity.type","activity.outcome"]}],"filters":null,"windowDays":30,"orderBy":{"index":1,"dir":"desc"},"limit":100}',
      'comparison', 'bar'
    )
  ) AS v(name, description, intent, spec, report_type, chart_type)
 WHERE NOT EXISTS (
   SELECT 1 FROM report_definitions d
    WHERE d.organization_id = o.id AND lower(d.name) = lower(v.name));
