-- The dunning ladder's four templates, for every organization that does not have them.
--
-- Idempotent by the (organization_id, channel, key) unique index, so re-running this is
-- a no-op and an organization that has edited the wording keeps its own copy.
--
-- Every variable used here resolves from the payment itself or from the organization:
-- amount, component and due date are supplied by the sweep, {{full_name}} always has a
-- value, {{org_name}} always exists. That is deliberate. An earlier draft greeted with
-- {{first_name}} and mentioned {{course}} and {{counsellor}}; a lead with no recorded
-- course preference or no owner then failed the merge, and because a failed merge holds
-- the rung rather than burning it, that lead would simply never have been chased for
-- money — silently, forever. A dunning message must not depend on decoration.

INSERT INTO templates (organization_id, channel, key, name, subject, body, variables, approval_status, active)
SELECT o.id, v.channel, v.key, v.name, v.subject, v.body, v.variables::jsonb, 'approved', true
  FROM organizations o
  CROSS JOIN (VALUES
    ('whatsapp', 'payment_due_soon', 'Fee due in two days', NULL,
     'Hi {{full_name}}, a quick reminder that your {{component}} fee of {{amount}} is due on {{due_date}}. Reply here if anything needs sorting. — {{org_name}}',
     '[{"name":"full_name"},{"name":"component"},{"name":"amount"},{"name":"due_date"},{"name":"org_name"}]'),

    ('whatsapp', 'payment_overdue', 'Fee overdue — day one', NULL,
     'Hi {{full_name}}, your {{component}} fee of {{amount}} was due on {{due_date}} and we have not seen it yet. If you have already paid, please ignore this. If something is in the way, reply here and we will work it out. — {{org_name}}',
     '[{"name":"full_name"},{"name":"component"},{"name":"amount"},{"name":"due_date"},{"name":"org_name"}]'),

    ('email', 'payment_overdue_email', 'Fee overdue — in writing', 'Outstanding {{component}} fee — {{amount}}',
     E'Hi {{full_name}},\n\nOur records show an outstanding {{component}} fee of {{amount}}, which was due on {{due_date}}.\n\nIf the payment has already been made, please reply with the reference and we will reconcile it. If you would like to discuss an instalment plan, reply to this email and we will arrange one.\n\n{{org_name}}',
     '[{"name":"full_name"},{"name":"component"},{"name":"amount"},{"name":"due_date"},{"name":"org_name"}]'),

    ('sms', 'payment_final_notice', 'Fee overdue — final notice', NULL,
     '{{org_name}}: your {{component}} fee of {{amount}}, due {{due_date}}, is now well overdue. Your seat cannot be held further without it. Please call us.',
     '[{"name":"org_name"},{"name":"component"},{"name":"amount"},{"name":"due_date"}]')
  ) AS v(channel, key, name, subject, body, variables)
ON CONFLICT (organization_id, channel, key) DO NOTHING;
