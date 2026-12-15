-- Built-in landing page templates.
--
-- Three, because that is what covers what an admissions team actually runs: a
-- course page for a specific intake, an event page for a webinar or open day, and
-- a short page for a paid ad where every line has to earn its place.
--
-- They are organisation-less rows, which is what makes them built-in: available to
-- every tenant, not owned by any. A tenant editing one saves a page, not a
-- template, so the built-ins stay the same for everybody.
INSERT INTO landing_templates (organization_id, key, name, description, blocks, theme)
SELECT NULL, v.key, v.name, v.description, v.blocks::jsonb, v.theme::jsonb
  FROM (VALUES
    (
      'course', 'Course page',
      'For one course and one intake. Leads with the outcome, then the detail, then the form.',
      '[
        {"type":"hero","heading":"Become a UI/UX designer in six months","body":"A part-time programme built with hiring partners, for people who are working full time and want to move.","buttonLabel":"Apply now","buttonHref":"#apply"},
        {"type":"stats","items":[{"value":"6 months","label":"part time"},{"value":"92%","label":"placed within 90 days"},{"value":"₹7.4L","label":"median offer"}]},
        {"type":"points","heading":"What you actually get","items":[
          {"label":"Live cohort","value":"Not a recorded course — you are in a room with a mentor and a batch."},
          {"label":"A portfolio","value":"Four real briefs, reviewed the way a hiring manager reviews them."},
          {"label":"Placement support","value":"Interview practice, and introductions to the partners who hire from us."}]},
        {"type":"quote","body":"I was a mechanical engineer with no design background. The portfolio is what got me the interview.","heading":"Rahul, now at a product company in Bengaluru"},
        {"type":"faq","heading":"The questions everyone asks","items":[
          {"label":"Do I need a design background?","value":"No. Most of the cohort does not have one."},
          {"label":"How much time per week?","value":"About ten hours, with sessions on weekends."},
          {"label":"Is there a payment plan?","value":"Yes — the fee can be split across the programme."}]},
        {"type":"form","heading":"Talk to us first","body":"Two minutes. Somebody from admissions will call you back."}
      ]',
      '{"accent":"#001F31","font":"sans"}'
    ),
    (
      'event', 'Event or webinar',
      'For an open day, a webinar or a portfolio review. One date, one action.',
      '[
        {"type":"hero","heading":"Free portfolio review — Saturday","body":"Bring what you have. A working designer will go through it with you for twenty minutes, and tell you honestly what is missing.","buttonLabel":"Save me a slot","buttonHref":"#apply"},
        {"type":"points","heading":"What happens on the day","items":[
          {"label":"11:00","value":"Twenty-minute one-to-one review."},
          {"label":"12:00","value":"What hiring managers look for, and what they skip."},
          {"label":"12:45","value":"Questions, with no sales pitch."}]},
        {"type":"form","heading":"Save your slot","body":"Places are limited to what one room holds."}
      ]',
      '{"accent":"#FEB83F","font":"sans"}'
    ),
    (
      'short', 'Short ad page',
      'For paid traffic. One claim, one proof, one form — nothing to scroll past.',
      '[
        {"type":"hero","heading":"Six months. A portfolio. A job.","body":"Part-time, built with the companies that hire from it."},
        {"type":"stats","items":[{"value":"92%","label":"placed"},{"value":"₹7.4L","label":"median offer"}]},
        {"type":"form","heading":"See if it fits","body":"Two minutes, and we will call you."}
      ]',
      '{"accent":"#001F31","font":"sans"}'
    )
  ) AS v(key, name, description, blocks, theme)
 WHERE NOT EXISTS (
   SELECT 1 FROM landing_templates t WHERE t.organization_id IS NULL AND t.key = v.key);
