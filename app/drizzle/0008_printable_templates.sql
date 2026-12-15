-- Printable document templates: offer letters, fee receipts, ID cards.
--
-- The product we replaced had this as an admin screen and nothing else could
-- reach it except an "Offer Letter Bulk Download" in the bulk menu. The documents
-- a student actually receives — the offer, the receipt — were therefore the one
-- part of the system with no preview, no version history and no record of which
-- version a given student was sent.
--
-- Here a template is a row like any other: merged through the same engine that
-- renders messages, so {{first_name}} means the same thing in an offer letter as
-- it does in a WhatsApp message, and a missing value is reported rather than
-- printed as braces on a document with a letterhead on it.
CREATE TABLE IF NOT EXISTS printable_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- Stable identifier so a workflow can name a template without an id.
  key text NOT NULL,
  name text NOT NULL,
  -- offer_letter | receipt | invoice | id_card | custom
  kind text NOT NULL DEFAULT 'custom',
  description text,
  -- The document, as HTML. Sanitised on save; merged at render time.
  body text NOT NULL DEFAULT '',
  header text,
  footer text,
  page_size text NOT NULL DEFAULT 'a4',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS printable_templates_key_idx
  ON printable_templates (organization_id, key);

-- Which document went to whom, and when. An offer letter is a commitment; being
-- unable to say which version a student was sent is the kind of gap that only
-- matters once, expensively.
CREATE TABLE IF NOT EXISTS printable_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  template_id uuid NOT NULL REFERENCES printable_templates(id) ON DELETE CASCADE,
  lead_id uuid REFERENCES leads(id),
  application_id uuid REFERENCES applications(id) ON DELETE SET NULL,
  actor_id uuid REFERENCES user_org_memberships(id),
  -- A copy of the merged document as it was issued, so a later edit to the
  -- template cannot rewrite history.
  rendered text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS printable_issues_lead_idx ON printable_issues (lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS printable_issues_tpl_idx ON printable_issues (organization_id, template_id, created_at DESC);
