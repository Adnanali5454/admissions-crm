import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, toCsv, csvCell, guessMapping } from './csv';

/* ── the failure the old splitter had ────────────────────────────────────── */

test('a quoted field containing a comma does not shift every column after it', () => {
  const r = parseCsv('first_name,last_name,city\nAsha,"Sharma, Jr",Pune');
  assert.deepEqual(r.rows[0], ['Asha', 'Sharma, Jr', 'Pune']);
});

test('an escaped quote inside a quoted field survives', () => {
  const r = parseCsv('a,b\n"He said ""hi""",x');
  assert.deepEqual(r.rows[0], ['He said "hi"', 'x']);
});

test('a newline inside a quoted field is part of the value, not a new row', () => {
  const r = parseCsv('a,b\n"line one\nline two",x');
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0][0], 'line one\nline two');
});

test('Excel\'s byte order mark does not corrupt the first header', () => {
  const r = parseCsv('﻿first_name,phone\nAsha,+9190');
  assert.equal(r.header[0], 'first_name');
});

test('CRLF line endings are handled', () => {
  const r = parseCsv('a,b\r\n1,2\r\n3,4\r\n');
  assert.deepEqual(r.rows, [['1', '2'], ['3', '4']]);
});

test('a file with no trailing newline still yields its last row', () => {
  const r = parseCsv('a,b\n1,2');
  assert.deepEqual(r.rows, [['1', '2']]);
});

test('trailing blank lines are not imported as empty rows', () => {
  const r = parseCsv('a,b\n1,2\n\n\n');
  assert.equal(r.rows.length, 1);
});

test('a row with the wrong number of columns is flagged with its line number', () => {
  const r = parseCsv('a,b,c\n1,2,3\n4,5\n6,7,8');
  assert.deepEqual(r.ragged, [{ line: 3, got: 2 }]);
});

test('an empty value between commas stays empty rather than collapsing', () => {
  const r = parseCsv('a,b,c\n1,,3');
  assert.deepEqual(r.rows[0], ['1', '', '3']);
});

/* ── writing the error file, which gets re-uploaded ──────────────────────── */

test('a value containing a comma comes back out quoted', () => {
  assert.equal(csvCell('Sharma, Jr'), '"Sharma, Jr"');
});

test('a value containing a quote is escaped the way a reader expects', () => {
  assert.equal(csvCell('He said "hi"'), '"He said ""hi"""');
});

test('a formula is neutralised — the error file is opened in Excel by design', () => {
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('+44 20 1234'), "'+44 20 1234");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
});

test('what is written can be read back unchanged', () => {
  const header = ['first_name', 'note'];
  const rows = [['Asha', 'Said "call, later"'], ['Bilal', 'line\nbreak']];
  const round = parseCsv(toCsv(header, rows));
  assert.deepEqual(round.header, header);
  assert.deepEqual(round.rows, rows);
});

/* ── guessing the mapping ────────────────────────────────────────────────── */

test('common header spellings map to the right column', () => {
  const m = guessMapping(['Full Name', 'Mobile Number', 'E-Mail']);
  assert.equal(m.first_name, '0');
  assert.equal(m.phone, '1');
  assert.equal(m.email, '2');
});

test('underscores, hyphens and case do not defeat the guess', () => {
  const m = guessMapping(['FIRST_NAME', 'last-name', 'Phone']);
  assert.equal(m.first_name, '0');
  assert.equal(m.last_name, '1');
  assert.equal(m.phone, '2');
});

test('a custom field is matched by its label or its key', () => {
  const m = guessMapping(['Profession', 'graduation_year'], [
    { id: 'f1', label: 'Profession', key: 'profession' },
    { id: 'f2', label: 'Year of graduation', key: 'graduation_year' },
  ]);
  assert.equal(m['field:f1'], '0');
  assert.equal(m['field:f2'], '1');
});

test('a header nothing recognises is simply left unmapped', () => {
  const m = guessMapping(['lead_score_v2', 'phone']);
  assert.equal(m.phone, '1');
  assert.equal(Object.keys(m).length, 1);
});

test('the first matching column wins rather than the last', () => {
  const m = guessMapping(['phone', 'mobile']);
  assert.equal(m.phone, '0');
});
