import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render, variablesIn, type LeadMergeContext } from './render';

const ctx = (over: Partial<LeadMergeContext> = {}): LeadMergeContext => ({
  first_name: 'Priya', last_name: 'Nair', full_name: 'Priya Nair',
  email: 'priya@example.com', phone: '+919000000001', reference: 'L-1001',
  stage: 'Fresh Lead', sub_stage: 'Pending',
  counsellor: 'Cara Counsellor', counsellor_first_name: 'Cara',
  org_name: 'Demo Academy', course: 'UX Design',
  custom: { profession: 'Working Professional', batch: 'Weekend' },
  ...over,
});

test('built-in variables resolve', () => {
  const r = render({ body: 'Hi {{first_name}}, {{counsellor}} here from {{org_name}}.' }, ctx());
  assert.equal(r.body, 'Hi Priya, Cara Counsellor here from Demo Academy.');
  assert.deepEqual(r.missing, []);
});

test('a subject is merged as well as a body', () => {
  const r = render({ subject: 'Welcome to {{org_name}}', body: 'Hi {{first_name}}' }, ctx());
  assert.equal(r.subject, 'Welcome to Demo Academy');
});

test('a declared fieldKey points a variable at a custom field', () => {
  const r = render(
    { body: 'You told us you are a {{role}}.', variables: [{ name: 'role', fieldKey: 'profession' }] },
    ctx());
  assert.equal(r.body, 'You told us you are a Working Professional.');
});

test('a custom field also resolves by its own key', () => {
  assert.equal(render({ body: '{{batch}} batch' }, ctx()).body, 'Weekend batch');
});

test('caller-supplied values win over everything', () => {
  const r = render({ body: 'Pay here: {{link}}' }, ctx(), { link: 'https://pay.example/abc' });
  assert.equal(r.body, 'Pay here: https://pay.example/abc');
  assert.deepEqual(r.missing, []);
});

// The whole point: a variable nothing can supply must be visible, not silently blank.
test('an unresolvable variable is reported and left intact', () => {
  const r = render({ body: 'Your code is {{code}}.' }, ctx());
  assert.equal(r.body, 'Your code is {{code}}.');
  assert.deepEqual(r.missing, ['code']);
});

test('an empty caller value counts as missing, not as an empty string', () => {
  const r = render({ body: 'Pay here: {{link}}' }, ctx(), { link: '' });
  assert.deepEqual(r.missing, ['link']);
});

test('a null lead attribute is missing rather than the word null', () => {
  const r = render({ body: 'Hi {{first_name}}' }, ctx({ first_name: null }));
  assert.equal(r.body, 'Hi {{first_name}}');
  assert.deepEqual(r.missing, ['first_name']);
});

test('full_name falls back to a greeting that reads, not an empty string', () => {
  const r = render({ body: 'Hi {{full_name}}' }, ctx({ full_name: 'there' }));
  assert.equal(r.body, 'Hi there');
});

test('whitespace inside the braces is tolerated', () => {
  assert.equal(render({ body: 'Hi {{  first_name  }}' }, ctx()).body, 'Hi Priya');
});

test('a variable used twice resolves twice and is reported once', () => {
  const r = render({ body: '{{first_name}}, hello {{first_name}}' }, ctx());
  assert.equal(r.body, 'Priya, hello Priya');
  assert.deepEqual(r.used, ['first_name']);
});

test('text with no variables is returned unchanged', () => {
  const r = render({ body: 'No variables here.' }, ctx());
  assert.equal(r.body, 'No variables here.');
  assert.deepEqual(r.used, []);
});

test('variablesIn reads a draft before any lead exists', () => {
  assert.deepEqual(variablesIn('Hi {{first_name}}', 'Re: {{course}}'), ['first_name', 'course']);
});

test('a value that looks like a variable is not re-expanded', () => {
  const r = render({ body: 'Hi {{first_name}}' }, ctx({ first_name: '{{course}}' }));
  assert.equal(r.body, 'Hi {{course}}');
  assert.deepEqual(r.missing, []);
});

/* ── organisation configuration, {{vars.KEY}} ──────────────────────────────── */

test('a configured variable resolves from its own namespace', () => {
  const r = render(
    { body: 'Call us on {{vars.SUPPORT_NUMBER}}.' },
    ctx({ vars: { SUPPORT_NUMBER: '1800-000-000' } }));
  assert.equal(r.body, 'Call us on 1800-000-000.');
  assert.deepEqual(r.missing, []);
});

test('a lead field cannot satisfy a vars reference', () => {
  // The whole point of the namespace: a custom field somebody names SUPPORT_NUMBER
  // must not silently answer for the configured one.
  const r = render(
    { body: '{{vars.SUPPORT_NUMBER}}' },
    ctx({ custom: { SUPPORT_NUMBER: 'wrong' }, vars: {} }));
  assert.deepEqual(r.missing, ['vars.SUPPORT_NUMBER']);
  assert.equal(r.body, '{{vars.SUPPORT_NUMBER}}');
});

test('an unset configured variable is reported missing, not sent blank', () => {
  const r = render({ body: 'Token {{vars.API_KEY}}' }, ctx({ vars: { OTHER: 'x' } }));
  assert.deepEqual(r.missing, ['vars.API_KEY']);
});

test('an empty configured value counts as missing', () => {
  const r = render({ body: '{{vars.CAMPUS}}' }, ctx({ vars: { CAMPUS: '' } }));
  assert.deepEqual(r.missing, ['vars.CAMPUS']);
});

test('a context with no configuration at all does not throw', () => {
  const r = render({ body: 'Hi {{first_name}} — {{vars.X}}' }, ctx());
  assert.equal(r.body, 'Hi Priya — {{vars.X}}');
  assert.deepEqual(r.missing, ['vars.X']);
});

test('used lists the namespaced reference so it can be stamped', () => {
  const r = render({ body: '{{vars.A}} {{first_name}}' }, ctx({ vars: { A: '1' } }));
  assert.ok(r.used.includes('vars.A'));
});

test('the previous CRM merge tags resolve as written', () => {
  const r = render({ body: 'Hi {{lead.first_name}}, {{user.first_name}} ({{user.email}}, {{user.phone.number}}) on {{lead.taxonomy.Course}}' },
    ctx({ counsellor_email: 'cara@x.in', counsellor_phone: '+919800000011' }));
  assert.equal(r.body, 'Hi Priya, Cara (cara@x.in, +919800000011) on UX Design');
  assert.deepEqual(r.missing, []);
});

test('a declared fallback fills a value the lead does not have', () => {
  const r = render({ body: 'Call {{user.phone.number}} or {{payment.receipt.receipt_id}}', variables: [{ name: 'user.phone.number', fallback: '.' }] }, ctx());
  assert.equal(r.body, 'Call . or {{payment.receipt.receipt_id}}');
  assert.deepEqual(r.missing, ['payment.receipt.receipt_id']);
});

test('payment values supplied by the event fill a receipt', () => {
  const r = render({ body: 'Receipt {{payment.receipt.receipt_id}} for {{payment.installment.amount}} on {{payment.installment.course}}' }, ctx(),
    { 'payment.receipt.receipt_id': 'AB12', 'payment.installment.amount': '5000', 'payment.installment.course': 'UX' });
  assert.equal(r.body, 'Receipt AB12 for 5000 on UX');
});
