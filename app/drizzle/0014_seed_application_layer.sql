-- A working application form, portal settings, and an admissions cycle.
--
-- Seeded because an empty Applications screen makes the whole layer look like a
-- missing feature rather than an unconfigured one — and because the teardown's
-- specific complaints about the original's state (no expiry set on any course,
-- fees unset on two of three, a ₹1 test fee on the third) are all examples of
-- configuration nobody ever completed.

-- Mark the fields an applicant should fill in. An application form can only offer
-- fields that carry the 'application' context, and out of the box none did — so
-- the builder rendered an empty palette and looked broken.
UPDATE fields
   SET contexts = (
     SELECT coalesce(jsonb_agg(DISTINCT x), '[]'::jsonb)
       FROM jsonb_array_elements_text(contexts || '["application"]'::jsonb) AS x)
 WHERE key IN ('profession', 'highest_qualification', 'graduation_year', 'work_experience',
               'current_ctc', 'city', 'referral_source', 'portfolio_url', 'linkedin_url',
               'why_this_course', 'date_of_birth', 'gender')
   AND NOT contexts @> '["application"]'::jsonb;

INSERT INTO application_forms
  (organization_id, slug, name, description, intro, success_message, pages,
   applies_to_node_ids, show_on_portal, active, published_at)
SELECT o.id, 'admission', 'Admission Application',
  'The standard application. Offered on the portal.',
  'This takes about five minutes. You can use the same email or phone you enquired with, and we will link it to your enquiry automatically.',
  'Thank you. We review applications in the order they arrive and will be in touch within five working days.',
  -- Pages are built from whatever application-context fields exist, split into two
  -- steps. Built in SQL rather than hard-coded so this works against whatever
  -- field set the organisation actually has.
  coalesce((
    SELECT jsonb_build_array(
      jsonb_build_object('title', 'About you', 'fields',
        coalesce((SELECT jsonb_agg(jsonb_build_object('fieldId', f.id, 'required', false) ORDER BY f.label)
                    FROM (SELECT id, label FROM fields
                           WHERE organization_id = o.id AND active
                             AND contexts @> '["application"]'::jsonb
                           ORDER BY label LIMIT 5) f), '[]'::jsonb)),
      jsonb_build_object('title', 'Your background', 'fields',
        coalesce((SELECT jsonb_agg(jsonb_build_object('fieldId', f.id, 'required', false) ORDER BY f.label)
                    FROM (SELECT id, label FROM fields
                           WHERE organization_id = o.id AND active
                             AND contexts @> '["application"]'::jsonb
                           ORDER BY label OFFSET 5 LIMIT 5) f), '[]'::jsonb)))
  ), '[]'::jsonb),
  '[]'::jsonb, true, true, now()
  FROM organizations o
 WHERE NOT EXISTS (SELECT 1 FROM application_forms f WHERE f.slug = 'admission')
   AND EXISTS (SELECT 1 FROM fields f WHERE f.organization_id = o.id
                 AND f.active AND f.contexts @> '["application"]'::jsonb);

-- Portal settings. Off is the wrong default for a feature nobody can then find,
-- and on is the wrong default for a tenant that has not decided — so it is on with
-- the organisation's own name, which is the state somebody would have reached by
-- opening the screen and pressing save.
UPDATE organizations
   SET portal_settings = jsonb_build_object(
     'enabled', true,
     'displayName', name,
     'showLogo', true,
     'heading', 'Your application',
     'intro', 'Sign in with the email address or phone number you applied with. We will send you a code — there is no password to remember.',
     'helpTitle', 'Need a hand?',
     'helpBody', 'If something on this page looks wrong, tell us before you pay anything.',
     'showPayments', true,
     'showDocuments', true)
 WHERE portal_settings = '{}'::jsonb OR portal_settings IS NULL;

-- An admissions cycle for every course that has none: open now, closing in ninety
-- days. A date somebody will change is better than the unset date the teardown
-- found on every course, because an unset closing date closes nothing.
INSERT INTO application_cycles (organization_id, taxonomy_node_id, opens_at, expires_at)
SELECT tn.organization_id, tn.id, now() - interval '30 days', now() + interval '90 days'
  FROM taxonomy_nodes tn
 WHERE tn.active
   AND NOT EXISTS (SELECT 1 FROM taxonomy_nodes k WHERE k.parent_id = tn.id)
   AND NOT EXISTS (SELECT 1 FROM application_cycles c
                    WHERE c.taxonomy_node_id = tn.id AND c.organization_id = tn.organization_id);
