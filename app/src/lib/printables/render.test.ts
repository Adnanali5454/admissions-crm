import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitiseHtml, escapeHtml, renderDocument } from './render';
import type { LeadMergeContext } from '@/lib/messaging/render';

const ctx = (over: Partial<LeadMergeContext> = {}): LeadMergeContext => ({
  first_name: 'Priya', last_name: 'Nair', full_name: 'Priya Nair',
  email: 'priya@example.com', phone: '+919000000001', reference: 'L-1001',
  stage: 'Converted', sub_stage: null,
  counsellor: 'Cara Counsellor', counsellor_first_name: 'Cara',
  org_name: 'Demo Academy', course: 'UX Design',
  custom: {},
  ...over,
});

/* ── the sanitiser ──────────────────────────────────────────────────────── */

test('a script element is removed entirely, contents included', () => {
  const out = sanitiseHtml('<p>Hi</p><script>alert(document.cookie)</script><p>Bye</p>');
  assert.equal(out.includes('alert'), false);
  assert.equal(out.includes('<script'), false);
  assert.ok(out.includes('<p>Hi</p>'));
  assert.ok(out.includes('<p>Bye</p>'));
});

test('an unclosed script tag cannot survive by omitting its closer', () => {
  const out = sanitiseHtml('<p>x</p><script src="https://evil.example/x.js">');
  assert.equal(out.includes('script'), false);
});

test('event handler attributes are dropped', () => {
  const out = sanitiseHtml('<img src="https://x/y.png" onerror="fetch(\'/steal\')" alt="logo">');
  assert.equal(/onerror/i.test(out), false);
  assert.ok(out.includes('src="https://x/y.png"'));
  assert.ok(out.includes('alt="logo"'));
});

test('a javascript: href is dropped but the link text survives', () => {
  const out = sanitiseHtml('<a href="javascript:alert(1)">Click</a>');
  assert.equal(/javascript:/i.test(out), false);
  assert.ok(out.includes('Click'));
});

test('an http, https, mailto or root-relative link is kept', () => {
  for (const href of ['https://school.example/x', 'http://school.example', 'mailto:a@b.c', '/leads']) {
    assert.ok(sanitiseHtml(`<a href="${href}">x</a>`).includes(href), href);
  }
});

test('an inline data:image logo is allowed but a data: script is not', () => {
  assert.ok(sanitiseHtml('<img src="data:image/png;base64,iVBOR">').includes('data:image/png'));
  assert.equal(sanitiseHtml('<a href="data:text/html,<script>1</script>">x</a>').includes('data:text/html'), false);
});

test('an iframe, object, form or input cannot appear in a letter', () => {
  for (const tag of ['<iframe src="https://x"></iframe>', '<object data="x"></object>',
    '<form action="/x"><input name="password"></form>']) {
    const out = sanitiseHtml(tag);
    assert.equal(/iframe|object|<form|<input/i.test(out), false, tag);
  }
});

test('table and list markup a letter needs survives intact', () => {
  const src = '<table><thead><tr><th>Fee</th></tr></thead><tbody><tr><td>40000</td></tr></tbody></table>';
  assert.equal(sanitiseHtml(src), src);
});

test('a style attribute is kept but an expression() in it is not', () => {
  assert.ok(sanitiseHtml('<p style="text-align:center">x</p>').includes('text-align:center'));
  assert.equal(/expression/i.test(sanitiseHtml('<p style="width:expression(alert(1))">x</p>')), false);
});

test('comments are stripped', () => {
  assert.equal(sanitiseHtml('<p>a</p><!--[if IE]><script>x</script><![endif]-->').includes('script'), false);
});

/* ── escaping of merged values ──────────────────────────────────────────── */

test('an ampersand in a name does not break the markup', () => {
  assert.equal(escapeHtml('Sons & Daughters Ltd'), 'Sons &amp; Daughters Ltd');
});

test('a lead name containing markup is printed, not executed', () => {
  const doc = renderDocument(
    { name: 'Offer', kind: 'offer_letter', body: '<p>Dear {{first_name}},</p>' },
    ctx({ first_name: '<img src=x onerror=alert(1)>' }));
  // The words survive as text — that is the point. What must not survive is a live
  // tag, so the assertion is on the markup, not on the string "onerror" appearing
  // somewhere in an escaped run of characters.
  assert.ok(doc.html.includes('Dear &lt;img src=x onerror=alert(1)&gt;,'));
  assert.equal(/<img[^>]*onerror/i.test(doc.html), false);
});

test('a caller-supplied value is escaped too', () => {
  const doc = renderDocument(
    { name: 'Receipt', kind: 'receipt', body: '<p>{{amount}}</p>' },
    ctx(), { amount: '<b>40,000</b>' });
  assert.ok(doc.html.includes('&lt;b&gt;40,000&lt;/b&gt;'));
});

/* ── missing values ─────────────────────────────────────────────────────── */

test('an unresolved variable is reported rather than printed silently', () => {
  const doc = renderDocument(
    { name: 'Offer', kind: 'offer_letter', body: '<p>Intake {{intake_month}}</p>' }, ctx());
  assert.deepEqual(doc.missing, ['intake_month']);
});

test('missing values are collected from the header and footer as well as the body', () => {
  const doc = renderDocument({
    name: 'Offer', kind: 'offer_letter',
    header: '<p>{{campus}}</p>', body: '<p>Hi {{first_name}}</p>', footer: '<p>{{registrar}}</p>',
  }, ctx());
  assert.deepEqual(doc.missing.sort(), ['campus', 'registrar']);
});

test('a resolved document reports nothing missing', () => {
  const doc = renderDocument(
    { name: 'Offer', kind: 'offer_letter', body: '<p>Dear {{first_name}}, welcome to {{course}}.</p>' },
    ctx());
  assert.deepEqual(doc.missing, []);
  assert.ok(doc.html.includes('Dear Priya, welcome to UX Design.'));
});

test('the page carries a print control and a real @page size', () => {
  const doc = renderDocument({ name: 'Offer', kind: 'offer_letter', body: '<p>x</p>', pageSize: 'letter' }, ctx());
  assert.ok(doc.html.includes('@page { size: letter'));
  assert.ok(doc.html.includes('window.print()'));
});
