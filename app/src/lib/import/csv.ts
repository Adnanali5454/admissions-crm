/**
 * Reading a CSV somebody exported from something else.
 *
 * The importer this replaces split on commas. That works until the first row
 * containing `"Sharma, Asha"` or an address with a comma in it, at which point
 * every column after it shifts by one and the row imports silently wrong — a
 * phone number in the email field, an email in the city field, and nothing to
 * indicate anything happened. A feed like that is how a CRM rots quietly.
 *
 * So this is a real RFC 4180 reader: quoted fields, embedded commas, embedded
 * newlines, and `""` as an escaped quote. It also strips a UTF-8 BOM, because
 * Excel writes one and a BOM on the first header turns `first_name` into
 * `﻿first_name`, which then matches nothing and fails the whole file for a
 * reason nobody can see.
 */

export interface ParsedCsv {
  header: string[];
  rows: string[][];
  /** Rows whose column count does not match the header, with their line numbers. */
  ragged: { line: number; got: number }[];
}

export function parseCsv(input: string): ParsedCsv {
  const text = input.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;

  const endField = () => { row.push(field); field = ''; };
  const endRow = () => { endField(); rows.push(row); row = []; };

  while (i < text.length) {
    const c = text[i];

    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += c; i++; continue;
    }

    if (c === '"' && field === '') { quoted = true; i++; continue; }
    if (c === ',') { endField(); i++; continue; }
    if (c === '\r') { i++; continue; }
    if (c === '\n') { endRow(); i++; continue; }
    field += c; i++;
  }
  // A file that does not end in a newline still has a last row.
  if (field !== '' || row.length) endRow();

  // Trailing blank lines are not rows; a row of one empty field is what a blank
  // line parses to, and importing it produces a mystifying "row 41 is empty".
  while (rows.length && rows[rows.length - 1].every((c) => c.trim() === '')) rows.pop();

  const header = (rows.shift() ?? []).map((h) => h.trim());
  const ragged: { line: number; got: number }[] = [];
  rows.forEach((r, n) => {
    if (r.length !== header.length) ragged.push({ line: n + 2, got: r.length });
  });

  return { header, rows, ragged };
}

/** Quote a value for output. The error file has to survive being re-uploaded. */
export function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  // A leading =, +, - or @ is executed by Excel as a formula on open. Prefixing is
  // the standard defence and is applied here because the error file is, by design,
  // opened in a spreadsheet by somebody in a hurry.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n');
}

/**
 * Guess which column is which.
 *
 * A recurring import from the same source has the same headers every week, so the
 * guess is right almost always — and where it is wrong, the mapping screen is
 * there precisely so nobody has to rename columns in Excel first.
 */
const ALIASES: Record<string, string[]> = {
  // A combined-name column maps to first_name deliberately: the whole name lands in
  // one visible field where an operator can see it on the mapping screen and split
  // it, rather than being guessed apart on a heuristic that mangles every name with
  // three parts in it.
  first_name: ['first name', 'firstname', 'fname', 'given name', 'name', 'full name', 'fullname', 'candidate name', 'student name'],
  last_name: ['last name', 'lastname', 'lname', 'surname', 'family name'],
  email: ['email', 'e-mail', 'email address', 'mail'],
  phone: ['phone', 'mobile', 'phone number', 'mobile number', 'contact', 'contact number', 'tel'],
  alternate_phone: ['alternate phone', 'alt phone', 'secondary phone', 'phone 2'],
  city: ['city', 'town', 'location'],
  campaign: ['campaign', 'utm_campaign', 'ad name', 'adset'],
};

export function guessMapping(header: string[], extra: { id: string; label: string; key: string }[] = []):
Record<string, string> {
  const out: Record<string, string> = {};
  // Both sides are normalised the same way, or "E-Mail" fails to match the alias
  // "e-mail" simply because one of them was spelled with a hyphen and the other
  // was compared after hyphens became spaces.
  const norm = (s: string) => s.trim().toLowerCase().replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ');

  header.forEach((h, i) => {
    const n = norm(h);
    for (const [target, names] of Object.entries(ALIASES)) {
      if (out[target] !== undefined) continue;
      if (n === norm(target) || names.some((a) => norm(a) === n)) { out[target] = String(i); break; }
    }
    if (out[`field:${n}`] !== undefined) return;
    const f = extra.find((x) => norm(x.label) === n || norm(x.key) === n);
    if (f && out[`field:${f.id}`] === undefined) out[`field:${f.id}`] = String(i);
  });
  return out;
}
