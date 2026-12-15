-- National preference (do-not-disturb) register, imported by the organisation, matched on the
-- last ten digits so +91, 0 and spaces cannot hide a number.
CREATE TABLE IF NOT EXISTS dnd_numbers (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  phone_key text NOT NULL,
  source text NOT NULL DEFAULT 'ncpr_import',
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, phone_key)
);

-- ── new permissions ──────────────────────────────────────────────────────────
INSERT INTO permissions (id, resource, action, description) VALUES
  ('pii.read', 'pii', 'read', 'See full phone and email (otherwise masked)'),
  ('pii.export', 'pii', 'export', 'Include phone and email in exports'),
  ('export.full', 'export', 'full', 'Request a full-database export'),
  ('export.approve', 'export', 'approve', 'Approve a full-database export'),
  ('support.grant', 'support', 'grant', 'Grant time-boxed support or partner access'),
  ('target.manage', 'target', 'manage', 'Set counsellor daily targets'),
  ('report.schedule', 'report', 'schedule', 'Schedule reports by email'),
  ('duplicate.manage', 'duplicate', 'manage', 'Review and merge duplicate leads'),
  ('finance.manage', 'finance', 'manage', 'Work finance cases, loans, drops and refunds'),
  ('consent.manage', 'consent', 'manage', 'Record and withdraw consent'),
  ('intake.manage', 'intake', 'manage', 'Manage intake endpoints and API keys'),
  ('webhook.manage', 'webhook', 'manage', 'Manage outbound webhooks'),
  ('reactivation.manage', 'reactivation', 'manage', 'Plan and run reactivation waves'),
  ('erasure.manage', 'erasure', 'manage', 'Handle erasure requests and retention'),
  ('group.manage', 'group', 'manage', 'Manage teams and groups'),
  ('claims.manage', 'claims', 'manage', 'Edit the banned-claims library'),
  ('session.book', 'session', 'book', 'Book counselling sessions')
ON CONFLICT (id) DO NOTHING;

-- ── new roles, per organisation ──────────────────────────────────────────────
INSERT INTO roles (organization_id, name, user_type, is_system, description)
SELECT o.id, v.name, v.ut::user_type, true, v.descr FROM organizations o CROSS JOIN (VALUES
  ('Floor Controller', 'internal', 'Allocation owner: sees all open leads masked, reassigns with a reason'),
  ('Finance', 'internal', 'Finance cases, payments and loans'),
  ('Marketing', 'internal', 'Aggregates and masked leads; audience pushes via controlled jobs'),
  ('External Partner', 'external', 'Commission partner: only their tagged pool, time-boxed')
) AS v(name, ut, descr)
ON CONFLICT DO NOTHING;

-- ── grants ───────────────────────────────────────────────────────────────────
-- (role name, permission, scope)
INSERT INTO role_permissions (role_id, permission_id, scope)
SELECT r.id, g.perm, g.scope FROM roles r JOIN (VALUES
  ('Admin','pii.read','org'),('Admin','pii.export','org'),('Admin','export.full','org'),('Admin','export.approve','org'),
  ('Admin','support.grant','org'),('Admin','target.manage','org'),('Admin','report.schedule','org'),
  ('Admin','duplicate.manage','org'),('Admin','finance.manage','org'),('Admin','consent.manage','org'),
  ('Admin','intake.manage','org'),('Admin','webhook.manage','org'),('Admin','reactivation.manage','org'),
  ('Admin','erasure.manage','org'),('Admin','group.manage','org'),('Admin','claims.manage','org'),('Admin','session.book','org'),
  ('Manager','pii.read','org'),('Manager','pii.export','org'),('Manager','target.manage','org'),('Manager','report.schedule','org'),
  ('Manager','duplicate.manage','org'),('Manager','consent.manage','org'),('Manager','reactivation.manage','org'),('Manager','session.book','org'),
  ('Team Leader','pii.read','team'),('Team Leader','target.manage','team'),('Team Leader','duplicate.manage','team'),
  ('Team Leader','consent.manage','team'),('Team Leader','session.book','team'),
  ('Counsellor','pii.read','own'),('Counsellor','consent.manage','own'),('Counsellor','session.book','own'),
  ('Loan Team','pii.read','team'),('Loan Team','finance.manage','team'),
  ('Post Sales Team','pii.read','team'),
  ('Finance','lead.view','team'),('Finance','lead.contact','team'),('Finance','payment.view','org'),('Finance','payment.manage','org'),
  ('Finance','finance.manage','org'),('Finance','pii.read','team'),('Finance','report.view','org'),('Finance','lead.export','team'),('Finance','application.view','team'),
  ('Floor Controller','lead.view','org'),('Floor Controller','lead.reassign','org'),('Floor Controller','lead.bulk','org'),
  ('Floor Controller','report.view','org'),('Floor Controller','config.view','org'),
  ('Marketing','lead.view','org'),('Marketing','report.view','org'),('Marketing','report.manage','org'),
  ('External Partner','lead.view','own'),('External Partner','lead.edit','own'),('External Partner','lead.contact','own'),('External Partner','pii.read','own')
) AS g(role, perm, scope) ON g.role = r.name
ON CONFLICT DO NOTHING;
