/**
 * CSV export.
 *
 * One implementation, used by every list, because six slightly different exporters is
 * how a product ends up with six slightly different date formats.
 *
 * Two things it gets right that a naive join does not: a value beginning with =, +, -
 * or @ is prefixed with a quote, because spreadsheets treat those as formulas and a
 * CSV is a common way to get one executed on someone else's machine; and a UTF-8 BOM
 * is written so Excel opens Indian names and currency symbols correctly rather than
 * as mojibake.
 */

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/["\n\r,]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))];
  return `﻿${lines.join('\r\n')}\r\n`;
}

export function csvResponse(filename: string, headers: string[], rows: unknown[][]): Response {
  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(toCsv(headers, rows), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}-${stamp}.csv"`,
      'cache-control': 'no-store',
    },
  });
}
