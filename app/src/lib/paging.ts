/**
 * A page number from a query string, or 1. `?page=abc` is `NaN` and `?page=Infinity` is
 * not an offset, and either one reaching SQL is a 500 for a link anyone can edit.
 */
export function pageNum(raw: unknown): number {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 1_000_000) : 1;
}
