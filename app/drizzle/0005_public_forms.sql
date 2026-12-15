-- Public enquiry forms, and a record of every submission.
--
-- A form here is a *selection from the field registry*, not a second definition of the
-- same fields. That is the whole point: the product we replaced had a form builder that
-- owned its own field list, so "Course Interest" on the website and "Course Interest" on
-- the lead record were two different things that had already drifted apart. Here a form
-- names registry field ids and nothing else, so relabelling a field once changes it
-- everywhere, and a field that is retired cannot go on collecting data through a page
-- nobody remembers publishing.

CREATE TABLE IF NOT EXISTS public_forms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,

  -- The URL segment. Globally unique, because /f/<slug> carries no tenant.
  slug text NOT NULL,
  name text NOT NULL,

  headline text NOT NULL,
  intro text,
  submit_label text NOT NULL DEFAULT 'Submit',

  -- [{ fieldId, required }] in display order. Field ids, never field definitions.
  fields jsonb NOT NULL DEFAULT '[]',

  -- Attribution is bound to the form, not supplied by the page. A form that let the
  -- page name its own source would let anyone with the URL forge the attribution every
  -- marketing report is built on.
  channel_group_id uuid REFERENCES channel_groups(id),
  campaign text,

  -- Where a submission lands.
  journey_id uuid REFERENCES journeys(id),
  stage_id uuid REFERENCES stages(id),
  assignee_id uuid REFERENCES user_org_memberships(id),
  -- When set, the form offers a course picker drawn from this taxonomy level.
  taxonomy_level_ordinal integer,

  consent_text text NOT NULL DEFAULT 'I agree to be contacted about this enquiry.',
  success_headline text NOT NULL DEFAULT 'Thank you — we have your details.',
  success_body text,
  redirect_url text,

  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS public_forms_slug_idx ON public_forms (slug);
CREATE INDEX IF NOT EXISTS public_forms_org_idx ON public_forms (organization_id);

-- Every submission is recorded, including the ones that were refused.
--
-- A form that silently drops a submission it did not like is indistinguishable from a
-- form that is broken, and the person who filled it in is gone either way. Keeping the
-- rejects is what makes "the website form stopped working" a question with an answer.
CREATE TABLE IF NOT EXISTS form_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  form_id uuid NOT NULL REFERENCES public_forms(id) ON DELETE CASCADE,
  lead_id uuid REFERENCES leads(id),
  -- created | reenquiry | rejected | spam
  outcome text NOT NULL,
  reason text,
  payload jsonb NOT NULL DEFAULT '{}',
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS form_submissions_form_idx ON form_submissions (form_id, created_at DESC);
CREATE INDEX IF NOT EXISTS form_submissions_org_idx ON form_submissions (organization_id, created_at DESC);
-- The rate limiter counts recent submissions per address, so that is the shape it needs.
CREATE INDEX IF NOT EXISTS form_submissions_ip_idx ON form_submissions (ip, created_at DESC);
