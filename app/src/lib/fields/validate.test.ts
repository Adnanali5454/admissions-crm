import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateFieldValue, isFilled, normaliseFieldValue, type FieldDef } from './validate';

const f = (over: Partial<FieldDef>): FieldDef =>
  ({ id: 'x', label: 'Field', type: 'text', ...over });

test('an empty value is never a validation failure — requiredness is a separate question', () => {
  for (const type of ['text', 'number', 'email', 'phone', 'date', 'select']) {
    assert.equal(validateFieldValue(f({ type }), ''), null, type);
    assert.equal(validateFieldValue(f({ type }), null), null, type);
  }
});

test('numbers must be numbers, within their bounds', () => {
  const def = f({ type: 'number', label: 'Age', validation: { min: 16, max: 99 } });
  assert.equal(validateFieldValue(def, '21'), null);
  assert.match(validateFieldValue(def, 'twenty') ?? '', /must be a number/);
  assert.match(validateFieldValue(def, '12') ?? '', /at least 16/);
  assert.match(validateFieldValue(def, '120') ?? '', /at most 99/);
});

test('email is checked in the obvious way and no further', () => {
  const def = f({ type: 'email', label: 'Email' });
  assert.equal(validateFieldValue(def, 'a@b.co'), null);
  assert.match(validateFieldValue(def, 'not-an-email') ?? '', /email address/);
});

// Real numbers arrive with spaces and brackets. A form that rejects them teaches
// people to type something false to get past it.
test('phone numbers are accepted in the shapes people actually type', () => {
  const def = f({ type: 'phone', label: 'Phone' });
  for (const ok of ['+91 98765 43210', '9876543210', '+1 (502) 555-0134', '020-7946-0958']) {
    assert.equal(validateFieldValue(def, ok), null, ok);
  }
  assert.match(validateFieldValue(def, 'call me') ?? '', /phone number/);
  assert.match(validateFieldValue(def, '123') ?? '', /phone number/);
});

test('a select only accepts its own options', () => {
  const def = f({ type: 'select', label: 'Batch',
    validation: { options: [{ value: 'weekday', label: 'Weekday' }, { value: 'weekend', label: 'Weekend' }] } });
  assert.equal(validateFieldValue(def, 'weekend'), null);
  assert.match(validateFieldValue(def, 'whenever') ?? '', /available choices/);
});

test('a select with no configured options accepts anything, rather than nothing', () => {
  assert.equal(validateFieldValue(f({ type: 'select', validation: { options: [] } }), 'anything'), null);
});

test('a multiselect checks every value it was given', () => {
  const def = f({ type: 'multiselect', label: 'Interests',
    validation: { options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] } });
  assert.equal(validateFieldValue(def, 'a, b'), null);
  assert.match(validateFieldValue(def, 'a, c') ?? '', /available choices/);
});

test('length bounds apply to any text', () => {
  const def = f({ label: 'Note', validation: { minLength: 3, maxLength: 5 } });
  assert.equal(validateFieldValue(def, 'abcd'), null);
  assert.match(validateFieldValue(def, 'ab') ?? '', /at least 3/);
  assert.match(validateFieldValue(def, 'abcdef') ?? '', /at most 5/);
});

test('a custom pattern reports the custom message', () => {
  const def = f({ label: 'PIN', validation: { pattern: '^\\d{6}$', customMessage: 'A PIN code is six digits.' } });
  assert.equal(validateFieldValue(def, '500032'), null);
  assert.equal(validateFieldValue(def, '50003'), 'A PIN code is six digits.');
});

// A configuration mistake must not become a wall nobody can submit through.
test('a broken pattern in configuration is ignored, not enforced', () => {
  assert.equal(validateFieldValue(f({ validation: { pattern: '([' } }), 'anything'), null);
});

test('values are trimmed before they are judged', () => {
  assert.equal(validateFieldValue(f({ type: 'email' }), '  a@b.co  '), null);
  assert.equal(validateFieldValue(f({ validation: { minLength: 3 } }), '  ab  '), '"Field" must be at least 3 characters.');
});

test('isFilled agrees with itself across the shapes a value arrives in', () => {
  assert.equal(isFilled(''), false);
  assert.equal(isFilled('   '), false);
  assert.equal(isFilled(null), false);
  assert.equal(isFilled(undefined), false);
  assert.equal(isFilled(false), false);
  assert.equal(isFilled([]), false);
  assert.equal(isFilled('x'), true);
  assert.equal(isFilled(true), true);
  assert.equal(isFilled(['a']), true);
  assert.equal(isFilled(0), true);
});

test('normalisation stores each type in the shape the record expects', () => {
  assert.equal(normaliseFieldValue(f({ type: 'boolean' }), 'on'), true);
  assert.equal(normaliseFieldValue(f({ type: 'boolean' }), undefined), false);
  assert.equal(normaliseFieldValue(f({ type: 'number' }), ' 42 '), 42);
  assert.deepEqual(normaliseFieldValue(f({ type: 'multiselect' }), 'a, b ,'), ['a', 'b']);
  assert.equal(normaliseFieldValue(f({ type: 'text' }), '  hello '), 'hello');
  assert.equal(normaliseFieldValue(f({ type: 'text' }), ''), '');
});
