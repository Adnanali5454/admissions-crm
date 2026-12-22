-- The application layer: forms, expiry, reference numbering, and the re-open
-- mechanism — plus the applicant-facing portal.
--
-- The previous CRM spread this across seven admin screens and at least four endpoints,
-- with a separate field registry for applications from the one the CRM uses. Two
-- registries for one concept drift, and the teardown found them already drifting:
-- snake_case group names on one side, Title Case on the other, and requiredness
-- expressed two different ways.
--
-- So there is no second registry here. An application form selects from the same
-- `fields` table the CRM and the public forms use, through the `contexts` array
-- that already carries 'application'. What is new below is what an application
-- genuinely needs and a lead does not.

-- The form itself: which fields, in what order, grouped into pages.
CREATE TABLE IF NOT EXISTS application_forms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  description text,
  -- Pages, in order. The previous CRM's builder calls them "boards".
  pages jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Which taxonomy nodes this form accepts applications for. Empty means all.
  applies_to_node_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  intro text,
  success_message text,
  -- Draft / published, and whether the published copy is behind the working one.
  published_at timestamptz,
  -- Hidden from the portal without being unpublished: a form can be live for a
  -- direct link while being off the portal's own list.
  show_on_portal boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS application_forms_slug_idx ON application_forms (slug);
CREATE INDEX IF NOT EXISTS application_forms_org_idx ON application_forms (organization_id);

-- Per-course admissions-cycle settings: when applications close, and the fee.
-- The previous CRM had expiry on one screen, application fee on a second and course fee
-- on a third; they are one row here because they are one decision per course.
CREATE TABLE IF NOT EXISTS application_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  taxonomy_node_id uuid NOT NULL REFERENCES taxonomy_nodes(id) ON DELETE CASCADE,
  opens_at timestamptz,
  expires_at timestamptz,
  seats integer,
  notes text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS application_cycles_node_idx
  ON application_cycles (organization_id, taxonomy_node_id);

-- Every scoped re-open, with who did it and why.
--
-- The mechanism the previous CRM built here is genuinely good and worth copying exactly:
-- a submitted application locks, and a narrow unlock is granted for specific
-- fields across a specific cohort — "the board changed its mark-sheet format and
-- 300 applicants need to re-enter one field". What it needs on top is the record
-- of who opened what, which is this table.
CREATE TABLE IF NOT EXISTS application_reopens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- Which fields were unlocked.
  field_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- The cohort, as a condition set against the application's own columns.
  cohort jsonb,
  cohort_label text,
  application_count integer NOT NULL DEFAULT 0,
  template_id uuid REFERENCES templates(id),
  notified_count integer NOT NULL DEFAULT 0,
  reason text,
  actor_id uuid REFERENCES user_org_memberships(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS application_reopens_org_idx
  ON application_reopens (organization_id, created_at DESC);

-- Applicant sign-in to the portal. Deliberately passwordless: an admissions
-- portal that stores a password is an admissions portal that leaks one, and the
-- applicant already proved they hold the email or phone when they enquired.
CREATE TABLE IF NOT EXISTS portal_sessions (
  id text PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS portal_sessions_lead_idx ON portal_sessions (lead_id);

-- One-time codes. Hashed, attempt-limited and single-use, because a six-digit
-- code that can be guessed a thousand times is a four-digit code.
CREATE TABLE IF NOT EXISTS portal_otps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  -- sha256 of the code; the code itself is never stored.
  code_hash text NOT NULL,
  channel text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS portal_otps_lead_idx ON portal_otps (lead_id, created_at DESC);

ALTER TABLE applications ADD COLUMN IF NOT EXISTS form_id uuid REFERENCES application_forms(id);
ALTER TABLE applications ADD COLUMN IF NOT EXISTS submitted_at timestamptz;

-- The human-readable application number format, e.g. APP-{YYYY}-{00000}.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS application_number_format text
  NOT NULL DEFAULT 'APP-{YYYY}-{00000}';
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS application_number_next integer
  NOT NULL DEFAULT 1;

-- Portal appearance, kept on the organisation because there is one portal.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS portal_settings jsonb
  NOT NULL DEFAULT '{}'::jsonb;
