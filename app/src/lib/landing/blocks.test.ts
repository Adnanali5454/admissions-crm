import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderBlocks, renderTheme, normaliseBlocks, safeColour, safeHref, safeImage } from './blocks';

/* ── the reason a page is blocks and not HTML ───────────────────────────── */

test('a heading containing markup is printed, not executed', () => {
  const out = renderBlocks([{ type: 'hero', heading: '<img src=x onerror=alert(1)>' }], '');
  assert.equal(/<img[^>]*onerror/i.test(out), false);
  assert.ok(out.includes('&lt;img'));
});

test('body text containing a script tag is escaped', () => {
  const out = renderBlocks([{ type: 'text', body: '<script>steal()</script>' }], '');
  assert.equal(out.includes('<script'), false);
});

test('a block type nobody defined is dropped rather than rendered', () => {
  const blocks = normaliseBlocks([{ type: 'iframe', body: 'x' }, { type: 'text', body: 'ok' }]);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'text');
});

test('a non-array blocks value does not throw', () => {
  assert.deepEqual(normaliseBlocks('nope'), []);
  assert.deepEqual(normaliseBlocks(null), []);
});

/* ── values interpolated into CSS and attributes ────────────────────────── */

test('a hex colour is accepted in both lengths', () => {
  assert.equal(safeColour('#fff'), '#fff');
  assert.equal(safeColour('#FED942'), '#FED942');
});

test('a CSS injection dressed as a colour is refused', () => {
  assert.equal(safeColour('red; } body { display:none'), null);
  assert.equal(safeColour('url(javascript:alert(1))'), null);
  assert.equal(safeColour('expression(alert(1))'), null);
});

test('the stylesheet falls back to the defaults when a colour is refused', () => {
  const css = renderTheme({ accent: 'red; } body{display:none' });
  assert.equal(css.includes('display:none'), false);
  assert.ok(css.includes('--lp-accent:#001F31'));
});

test('a javascript: link is refused but an http one is kept', () => {
  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref('https://school.example/apply'), 'https://school.example/apply');
  assert.equal(safeHref('/f/enquiry'), '/f/enquiry');
});

test('a protocol-relative link is refused — it leaves our origin invisibly', () => {
  assert.equal(safeHref('//evil.example'), null);
  assert.equal(safeImage('//evil.example/x.png'), null);
});

test('an inline image is allowed but an inline document is not', () => {
  assert.ok(safeImage('data:image/png;base64,iVBOR'));
  assert.equal(safeImage('data:text/html,<script>1</script>'), null);
});

test('a button with an unsafe link renders no button at all', () => {
  const out = renderBlocks([{ type: 'cta', buttonLabel: 'Apply', buttonHref: 'javascript:x' }], '');
  // No anchor at all. (The wrapper is class "lp-ctablock", so the check is on the
  // link element rather than on a substring that the wrapper also contains.)
  assert.equal(/<a\b/.test(out), false, out);
  // The rest of the block still renders — one bad field does not blank the page.
  assert.ok(out.includes('lp-ctablock'));
});

/* ── what the blocks actually produce ───────────────────────────────────── */

test('paragraphs separated by blank lines become separate paragraphs', () => {
  const out = renderBlocks([{ type: 'text', body: 'one\n\ntwo' }], '');
  assert.equal((out.match(/<p>/g) ?? []).length, 2);
});

test('a single newline becomes a line break, not a lost line', () => {
  const out = renderBlocks([{ type: 'text', body: 'one\ntwo' }], '');
  assert.ok(out.includes('one<br>two'));
});

test('the form block renders the form engine\'s own markup rather than its own', () => {
  const out = renderBlocks([{ type: 'form', heading: 'Enquire' }], '<!--THE-FORM-->');
  assert.ok(out.includes('<!--THE-FORM-->'));
});

test('an image block with no usable source renders nothing rather than a broken image', () => {
  assert.equal(renderBlocks([{ type: 'image', imageUrl: 'javascript:x' }], ''), '');
});

test('an FAQ renders as details/summary, which works with no JavaScript', () => {
  const out = renderBlocks([{ type: 'faq', items: [{ label: 'Q', value: 'A' }] }], '');
  assert.ok(out.includes('<details>') && out.includes('<summary>Q</summary>'));
});

test('items are capped so one pasted list cannot produce a page of ten thousand rows', () => {
  const blocks = normaliseBlocks([{ type: 'points', items: Array.from({ length: 500 }, () => ({ label: 'x' })) }]);
  assert.equal(blocks[0].items!.length, 12);
});
