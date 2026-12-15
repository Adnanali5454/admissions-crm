import type { ConditionSet, ConditionLeaf, FieldDescriptor } from './types';

/**
 * In-memory evaluation of a condition set against a single record.
 *
 * Used by the automation engine, which must decide whether a lead matches at the
 * moment an event fires, without a round trip. `compileToSql` in ./compile.ts
 * produces the equivalent predicate for list queries — the two must agree, and
 * conditions.test.ts asserts that they do.
 */

export type RecordLike = Record<string, unknown>;

export function evaluateConditionSet(
  set: ConditionSet | null | undefined,
  record: RecordLike,
  catalogue: Map<string, FieldDescriptor>,
  now: Date = new Date(),
): boolean {
  // No conditions means "always" — an automation with no filter runs on every event.
  if (!set || !set.any || set.any.length === 0) return true;
  return set.any.some((group) =>
    group.all.every((leaf) => evaluateLeaf(leaf, record, catalogue, now)),
  );
}

export function evaluateLeaf(
  leaf: ConditionLeaf,
  record: RecordLike,
  catalogue: Map<string, FieldDescriptor>,
  now: Date = new Date(),
): boolean {
  const field = catalogue.get(leaf.key);
  if (!field) return false;
  const actual = readPath(record, leaf.key);

  switch (leaf.op) {
    /* ── text ── */
    case 'equals':       return norm(actual) === norm(leaf.value);
    case 'not_equals':   return norm(actual) !== norm(leaf.value);
    case 'contains':     return str(actual).toLowerCase().includes(str(leaf.value).toLowerCase());
    case 'not_contains': return !str(actual).toLowerCase().includes(str(leaf.value).toLowerCase());
    case 'starts_with':  return str(actual).toLowerCase().startsWith(str(leaf.value).toLowerCase());
    case 'ends_with':    return str(actual).toLowerCase().endsWith(str(leaf.value).toLowerCase());

    /* ── emptiness ── */
    case 'is_empty':     return isEmpty(actual);
    case 'is_not_empty': return !isEmpty(actual);

    /* ── numbers ── */
    case 'eq':  return num(actual) === num(leaf.value);
    case 'neq': return num(actual) !== num(leaf.value);
    case 'gt':  return cmpNum(actual, leaf.value, (a, b) => a > b);
    case 'gte': return cmpNum(actual, leaf.value, (a, b) => a >= b);
    case 'lt':  return cmpNum(actual, leaf.value, (a, b) => a < b);
    case 'lte': return cmpNum(actual, leaf.value, (a, b) => a <= b);

    /* ── lists ── */
    case 'in':     return asList(leaf.value).map(norm).includes(norm(actual));
    case 'not_in': return !asList(leaf.value).map(norm).includes(norm(actual));

    /* ── references ── */
    case 'is':     return norm(actual) === norm(leaf.value);
    case 'is_not': return norm(actual) !== norm(leaf.value);

    /* ── multi-reference ── */
    case 'has_any':  return intersects(asList(actual), asList(leaf.value));
    case 'has_all':  return asList(leaf.value).every((v) => asList(actual).map(norm).includes(norm(v)));
    case 'has_none': return !intersects(asList(actual), asList(leaf.value));

    /* ── booleans ── */
    case 'is_true':  return actual === true || actual === 'true';
    case 'is_false': return actual === false || actual === 'false';

    /* ── dates ── */
    case 'on':      return sameDay(date(actual), date(leaf.value));
    case 'before':  return bothDates(actual, leaf.value, (a, b) => a.getTime() < b.getTime());
    case 'after':   return bothDates(actual, leaf.value, (a, b) => a.getTime() > b.getTime());
    case 'is_overdue': {
      const d = date(actual);
      return d !== null && d.getTime() < now.getTime();
    }
    case 'in_last_days': {
      const d = date(actual); const n = num(leaf.value);
      if (d === null || n === null) return false;
      const from = new Date(now.getTime() - n * 86_400_000);
      return d.getTime() >= from.getTime() && d.getTime() <= now.getTime();
    }
    case 'in_next_days': {
      const d = date(actual); const n = num(leaf.value);
      if (d === null || n === null) return false;
      const to = new Date(now.getTime() + n * 86_400_000);
      return d.getTime() >= now.getTime() && d.getTime() <= to.getTime();
    }

    /* ── ranges ── */
    case 'between': {
      const [from, to] = asList(leaf.value);
      if (field.kind === 'date') {
        const d = date(actual), f = date(from), t = date(to);
        return d !== null && f !== null && t !== null && d >= f && d <= t;
      }
      const a = num(actual), f = num(from), t = num(to);
      return a !== null && f !== null && t !== null && a >= f && a <= t;
    }

    default: return false;
  }
}

/* ───────────────────────────── helpers ───────────────────────────── */

/** Reads "data.utm_source" / "counters.outgoing_answered" style paths. */
export function readPath(record: RecordLike, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, part) => {
    if (acc === null || acc === undefined) return undefined;
    if (typeof acc !== 'object') return undefined;
    return (acc as Record<string, unknown>)[part];
  }, record);
}

function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  return false;
}
function str(v: unknown): string { return v === null || v === undefined ? '' : String(v); }
function norm(v: unknown): string { return str(v).trim().toLowerCase(); }
function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isNaN(n) ? null : n;
}
function cmpNum(a: unknown, b: unknown, f: (x: number, y: number) => boolean): boolean {
  const x = num(a), y = num(b);
  return x !== null && y !== null && f(x, y);
}
function date(v: unknown): Date | null {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}
function bothDates(a: unknown, b: unknown, f: (x: Date, y: Date) => boolean): boolean {
  const x = date(a), y = date(b);
  return x !== null && y !== null && f(x, y);
}
function sameDay(a: Date | null, b: Date | null): boolean {
  if (!a || !b) return false;
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
function asList(v: unknown): unknown[] { return Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]; }
function intersects(a: unknown[], b: unknown[]): boolean {
  const set = new Set(a.map(norm));
  return b.some((x) => set.has(norm(x)));
}
