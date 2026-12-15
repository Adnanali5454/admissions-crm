import type { ConditionSet, ConditionLeaf, FieldDescriptor } from './types';

/**
 * Compile a condition set to a parameterised SQL predicate.
 *
 * Every value is bound, never interpolated. Field expressions come only from the
 * server-side catalogue, never from client input, so a caller cannot inject SQL
 * through the `key`.
 */

export interface CompiledSql { sql: string; params: unknown[] }

export function compileToSql(
  set: ConditionSet | null | undefined,
  catalogue: Map<string, FieldDescriptor>,
  startIndex = 1,
): CompiledSql {
  const params: unknown[] = [];
  let i = startIndex;
  const bind = (v: unknown): string => { params.push(v); return `$${i++}`; };

  if (!set || !set.any || set.any.length === 0) return { sql: 'TRUE', params };

  const groups = set.any
    .map((group) => {
      const leaves = group.all
        .map((leaf) => compileLeaf(leaf, catalogue, bind))
        .filter((s): s is string => s !== null);
      return leaves.length ? `(${leaves.join(' AND ')})` : null;
    })
    .filter((s): s is string => s !== null);

  return { sql: groups.length ? `(${groups.join(' OR ')})` : 'TRUE', params };
}

function compileLeaf(
  leaf: ConditionLeaf,
  catalogue: Map<string, FieldDescriptor>,
  bind: (v: unknown) => string,
): string | null {
  const field = catalogue.get(leaf.key);
  if (!field) return null;

  // JSONB paths are extracted as text so the operators below behave uniformly.
  const col = field.sql.jsonb ? `(${field.sql.expr})` : field.sql.expr;
  const asText = field.sql.jsonb ? col : `${col}::text`;
  const asNum = `NULLIF(${asText}, '')::numeric`;
  const asDate = `NULLIF(${asText}, '')::timestamptz`;
  const list = (v: unknown) => (Array.isArray(v) ? v : [v]);

  switch (leaf.op) {
    case 'equals': case 'is':
      return `lower(${asText}) = lower(${bind(String(leaf.value))})`;
    case 'not_equals': case 'is_not':
      return `(${asText} IS NULL OR lower(${asText}) <> lower(${bind(String(leaf.value))}))`;
    case 'contains':
      return `${asText} ILIKE ${bind(`%${escapeLike(String(leaf.value))}%`)}`;
    case 'not_contains':
      return `(${asText} IS NULL OR ${asText} NOT ILIKE ${bind(`%${escapeLike(String(leaf.value))}%`)})`;
    case 'starts_with':
      return `${asText} ILIKE ${bind(`${escapeLike(String(leaf.value))}%`)}`;
    case 'ends_with':
      return `${asText} ILIKE ${bind(`%${escapeLike(String(leaf.value))}`)}`;

    case 'is_empty':
      return `(${asText} IS NULL OR ${asText} = '')`;
    case 'is_not_empty':
      return `(${asText} IS NOT NULL AND ${asText} <> '')`;

    case 'in':
      return `lower(${asText}) = ANY(${bind(list(leaf.value).map((v) => String(v).toLowerCase()))})`;
    case 'not_in':
      return `(${asText} IS NULL OR NOT (lower(${asText}) = ANY(${bind(list(leaf.value).map((v) => String(v).toLowerCase()))})))`;

    case 'eq':  return `${asNum} = ${bind(leaf.value)}`;
    case 'neq': return `(${asNum} IS NULL OR ${asNum} <> ${bind(leaf.value)})`;
    case 'gt':  return `${asNum} > ${bind(leaf.value)}`;
    case 'gte': return `${asNum} >= ${bind(leaf.value)}`;
    case 'lt':  return `${asNum} < ${bind(leaf.value)}`;
    case 'lte': return `${asNum} <= ${bind(leaf.value)}`;

    case 'is_true':  return `${col} IS TRUE`;
    case 'is_false': return `(${col} IS FALSE OR ${col} IS NULL)`;

    case 'on':     return `date_trunc('day', ${asDate}) = date_trunc('day', ${bind(leaf.value)}::timestamptz)`;
    case 'before': return `${asDate} < ${bind(leaf.value)}::timestamptz`;
    case 'after':  return `${asDate} > ${bind(leaf.value)}::timestamptz`;
    case 'is_overdue': return `${asDate} < now()`;
    case 'in_last_days':
      return `${asDate} >= now() - (${bind(String(leaf.value))} || ' days')::interval AND ${asDate} <= now()`;
    case 'in_next_days':
      return `${asDate} >= now() AND ${asDate} <= now() + (${bind(String(leaf.value))} || ' days')::interval`;

    case 'between': {
      const [from, to] = list(leaf.value);
      return field.kind === 'date'
        ? `${asDate} BETWEEN ${bind(from)}::timestamptz AND ${bind(to)}::timestamptz`
        : `${asNum} BETWEEN ${bind(from)} AND ${bind(to)}`;
    }

    // ?| and ?& are jsonb operators. Applying them to the text extraction (->>) raises
    // "operator does not exist: text ?| text[]" at query time, so the jsonb form is
    // required; a field with no jsonb form cannot express containment at all.
    case 'has_any': case 'has_all': case 'has_none': {
      const j = field.sql.jsonExpr;
      if (!j) return null;
      const vals = bind(list(leaf.value).map(String));
      if (leaf.op === 'has_all') return `coalesce(${j}, '[]'::jsonb) ?& ${vals}`;
      const any = `coalesce(${j}, '[]'::jsonb) ?| ${vals}`;
      return leaf.op === 'has_any' ? any : `NOT (${any})`;
    }

    default:
      return null;
  }
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}
