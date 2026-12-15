-- Duplicate detection compares phone numbers by their last ten digits (src/lib/phone.ts phoneKey). This index serves that comparison
-- for the public form, application, manual-add, API and call-webhook paths, which otherwise scan every lead.
CREATE INDEX IF NOT EXISTS leads_org_phone_key_idx
  ON leads (organization_id, (right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10)));
