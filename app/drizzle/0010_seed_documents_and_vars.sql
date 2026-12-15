-- Backfill for databases that were seeded before printable templates and
-- configuration variables existed.
--
-- `seed.ts` creates these on a first run, but a database that is already
-- populated never runs it again — correctly, since re-seeding would trip a unique
-- constraint. Without this, an existing installation upgrades into an empty
-- Printable Templates screen and an empty Variables screen, which reads as a
-- missing feature rather than an unwritten letter.
--
-- Idempotent by construction: each insert is guarded on its own key, so running
-- this on every start is a no-op after the first.

INSERT INTO printable_templates (organization_id, key, name, kind, description, header, body, footer)
SELECT o.id, 'offer_letter', 'Offer of Admission', 'offer_letter',
       'The standard offer. Sent when an application reaches Offered.',
       '<h2 style="margin:0">{{org_name}}</h2><p style="margin:2px 0 0;font-size:10pt;color:#555">Admissions Office</p>',
       concat(
         '<h1>Offer of Admission</h1>', E'\n',
         '<p>{{today}}</p>', E'\n',
         '<p>Dear {{first_name}},</p>', E'\n',
         '<p>Following your application <strong>{{reference}}</strong>, we are delighted to offer you a place on <strong>{{course}}</strong> at {{org_name}}.</p>', E'\n',
         '<table><tbody>', E'\n',
         '<tr><th>Programme</th><td>{{course}}</td></tr>', E'\n',
         '<tr><th>Application reference</th><td>{{reference}}</td></tr>', E'\n',
         '<tr><th>Fee</th><td>{{currency}} {{fee_amount}}</td></tr>', E'\n',
         '<tr><th>Discount applied</th><td>{{currency}} {{fee_discount}}</td></tr>', E'\n',
         '<tr><th>Payable to confirm your place</th><td><strong>{{currency}} {{fee_payable}}</strong></td></tr>', E'\n',
         '</tbody></table>', E'\n',
         '<p>Your counsellor, {{counsellor}}, will be in touch to help you complete the next steps. If anything here does not look right, reply to this letter before you pay.</p>', E'\n',
         '<p>Warm regards,<br>Admissions Office<br>{{org_name}}</p>'),
       '<p>This offer is made on the information provided in your application. {{org_name}}</p>'
  FROM organizations o
 WHERE NOT EXISTS (
   SELECT 1 FROM printable_templates t WHERE t.organization_id = o.id AND t.key = 'offer_letter');

INSERT INTO printable_templates (organization_id, key, name, kind, description, header, body, footer)
SELECT o.id, 'fee_receipt', 'Fee Receipt', 'receipt',
       'Issued against a settled payment.',
       '<h2 style="margin:0">{{org_name}}</h2><p style="margin:2px 0 0;font-size:10pt;color:#555">Fee Receipt</p>',
       concat(
         '<h1>Receipt</h1>', E'\n',
         '<p>Received with thanks from <strong>{{full_name}}</strong> ({{reference}}).</p>', E'\n',
         '<table><tbody>', E'\n',
         '<tr><th>Towards</th><td>{{fee_component}}</td></tr>', E'\n',
         '<tr><th>Amount</th><td>{{currency}} {{fee_amount}}</td></tr>', E'\n',
         '<tr><th>Discount</th><td>{{currency}} {{fee_discount}}</td></tr>', E'\n',
         '<tr><th>Paid</th><td><strong>{{currency}} {{fee_payable}}</strong></td></tr>', E'\n',
         '<tr><th>Date</th><td>{{paid_on}}</td></tr>', E'\n',
         '<tr><th>Transaction</th><td>{{receipt_number}}</td></tr>', E'\n',
         '</tbody></table>', E'\n',
         '<p>This receipt is issued electronically and is valid without a signature.</p>'),
       '<p>{{org_name}} · Issued {{today}}</p>'
  FROM organizations o
 WHERE NOT EXISTS (
   SELECT 1 FROM printable_templates t WHERE t.organization_id = o.id AND t.key = 'fee_receipt');

-- Variables only. A secret seeded with a placeholder value would look connected
-- and fail at the first send, which is worse than an empty row.
INSERT INTO automation_variables (organization_id, key, value, description)
SELECT o.id, v.key, v.value, v.description
  FROM organizations o
  CROSS JOIN (VALUES
    ('SUPPORT_NUMBER',  '+91 80 4718 0000',        'Printed on offer letters and quoted in messages.'),
    ('SUPPORT_EMAIL',   'admissions@example.com',  'Where a student replies when something looks wrong.'),
    ('CAMPUS_ADDRESS',  'Bengaluru, Karnataka',    'Used on printed documents.')
  ) AS v(key, value, description)
 WHERE NOT EXISTS (
   SELECT 1 FROM automation_variables a WHERE a.organization_id = o.id AND a.key = v.key);
