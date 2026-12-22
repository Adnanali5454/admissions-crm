-- Landing pages, custom domains, and the QR codes a form is shared by.
--
-- The previous CRM had a two-tier template model — vendor templates published globally,
-- tenant templates on top — plus custom domains per organisation. Both are worth
-- copying: the first because most tenants want a page that already works rather
-- than a blank canvas, and the second because a campaign page on the vendor's
-- domain is a campaign page that leaks the vendor's name into the tenant's ads.
--
-- What is added is the thing the teardown asked for and the original had none of:
-- per-page analytics. A capture page with no funnel data is a black box, and this
-- tenant was at 98% of its email quota with no idea which page was filling it.

CREATE TABLE IF NOT EXISTS landing_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Null organisation means a built-in template available to every tenant; a row
  -- with an organisation is that tenant's own.
  organization_id uuid REFERENCES organizations(id) ON DELETE CASCADE,
  key text NOT NULL,
  name text NOT NULL,
  description text,
  -- The page, as a block list rather than raw HTML: a template that is HTML is a
  -- template nobody can safely let a marketer edit.
  blocks jsonb NOT NULL DEFAULT '[]'::jsonb,
  theme jsonb NOT NULL DEFAULT '{}'::jsonb,
  published boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS landing_templates_key_idx
  ON landing_templates (coalesce(organization_id, '00000000-0000-0000-0000-000000000000'::uuid), key);

CREATE TABLE IF NOT EXISTS landing_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  template_id uuid REFERENCES landing_templates(id),
  -- The enquiry form this page submits to. A landing page without one is a poster.
  form_id uuid REFERENCES public_forms(id) ON DELETE SET NULL,
  blocks jsonb NOT NULL DEFAULT '[]'::jsonb,
  theme jsonb NOT NULL DEFAULT '{}'::jsonb,
  domain_id uuid,
  -- Draft, published, and published-but-edited-since, which the original showed as
  -- "Latest Changes Are Live" and is worth keeping.
  published_at timestamptz,
  active boolean NOT NULL DEFAULT true,
  views integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS landing_pages_slug_idx ON landing_pages (slug);
CREATE INDEX IF NOT EXISTS landing_pages_org_idx ON landing_pages (organization_id);

CREATE TABLE IF NOT EXISTS custom_domains (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  host text NOT NULL,
  -- A domain is not usable until its DNS points here; a token proves ownership.
  verify_token text NOT NULL,
  verified_at timestamptz,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS custom_domains_host_idx ON custom_domains (lower(host));

-- Page views, kept in the aggregate rather than one row per visitor: a funnel
-- needs counts, and a row per view is a tracking database nobody asked for.
CREATE TABLE IF NOT EXISTS landing_page_stats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  page_id uuid NOT NULL REFERENCES landing_pages(id) ON DELETE CASCADE,
  day date NOT NULL,
  views integer NOT NULL DEFAULT 0,
  starts integer NOT NULL DEFAULT 0,
  submissions integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS landing_page_stats_day_idx
  ON landing_page_stats (page_id, day);

ALTER TABLE landing_pages
  ADD CONSTRAINT landing_pages_domain_fk FOREIGN KEY (domain_id)
  REFERENCES custom_domains(id) ON DELETE SET NULL;
