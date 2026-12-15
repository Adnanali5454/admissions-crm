-- Communications setup: DLT registration, the template approval lifecycle, and
-- which template the system sends for each event.
--
-- Three findings from the teardown drive this.
--
-- **DLT is first-class or it is broken.** India's TRAI requires every commercial
-- SMS template and sender ID to be pre-registered, and the original modelled that
-- properly. Omitting it would mean an Indian deployment where every SMS is
-- rejected by the operator with an error nobody in the product can explain.
--
-- **Meta's approval is external and asynchronous.** A WhatsApp template is
-- submitted, then approved or rejected by Meta, days later, with a reason. The
-- product has to poll and reconcile, and show the five states — which is why the
-- original had a refresh control on that screen.
--
-- **System events need a template, with a fallback.** "If no template is selected,
-- the system will use the default built-in email" is the right design: the system
-- always has something to send, and a binding is an improvement rather than a
-- prerequisite.

ALTER TABLE templates ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS last_synced_at timestamptz;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS rejection_reason text;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
-- Which WhatsApp Business Account this template belongs to. A tenant can hold
-- more than one, and a template approved on one is not approved on another.
ALTER TABLE templates ADD COLUMN IF NOT EXISTS waba_id text;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS category text;

-- The DLT registry: the entity, its sender IDs, and which template is registered
-- under which DLT id.
CREATE TABLE IF NOT EXISTS dlt_registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- entity | sender | template
  kind text NOT NULL,
  -- The principal entity ID, the six-character sender ID, or the template's DLT id.
  value text NOT NULL,
  label text,
  -- For a template registration, which template it covers.
  template_id uuid REFERENCES templates(id) ON DELETE SET NULL,
  -- transactional | promotional | service
  route text,
  status text NOT NULL DEFAULT 'active',   -- active | pending | blocked
  registered_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS dlt_registrations_value_idx
  ON dlt_registrations (organization_id, kind, value);

-- Which template the system uses for each event it sends on its own initiative.
CREATE TABLE IF NOT EXISTS template_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- welcome | otp | payment_receipt | application_fee | course_fee | installment_reminder …
  event_key text NOT NULL,
  channel text NOT NULL,
  template_id uuid REFERENCES templates(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS template_bindings_event_idx
  ON template_bindings (organization_id, event_key, channel);
