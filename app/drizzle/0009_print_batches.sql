-- A named selection for a bulk document run.
--
-- The first version of the bulk download put every lead id in the query string.
-- It worked for a handful and failed at scale with a 431 before the route was
-- even reached: 500 uuids is about 18 KB of URL, well past what Node will accept
-- in a request line. The test that asked for 501 documents is what surfaced it.
--
-- So the selection is written here once and referenced by a single id. It also
-- gives the run something to be audited against, and makes the download
-- re-runnable from the bulk history rather than only from a live ticked list.
CREATE TABLE IF NOT EXISTS print_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  template_id uuid NOT NULL REFERENCES printable_templates(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES user_org_memberships(id) ON DELETE SET NULL,
  lead_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS print_batches_org_idx ON print_batches (organization_id, created_at DESC);
