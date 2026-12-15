import {
  type ConditionSet, type ConditionLeaf, type FieldDescriptor,
  isOperatorValid, NULLARY_OPERATORS, RANGE_OPERATORS, LIST_OPERATORS,
} from './types';

export interface ValidationIssue { path: string; message: string }

/**
 * Validate a condition set against a field catalogue.
 * Returns every problem rather than throwing on the first, so a UI can show them all.
 */
export function validateConditionSet(
  set: ConditionSet,
  catalogue: Map<string, FieldDescriptor>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!set || !Array.isArray(set.any)) {
    return [{ path: '', message: 'Condition set must have an `any` array.' }];
  }
  set.any.forEach((group, gi) => {
    if (!Array.isArray(group.all) || group.all.length === 0) {
      issues.push({ path: `any[${gi}]`, message: 'Group must contain at least one condition.' });
      return;
    }
    group.all.forEach((leaf, li) => {
      issues.push(...validateLeaf(leaf, catalogue, `any[${gi}].all[${li}]`));
    });
  });
  return issues;
}

function validateLeaf(
  leaf: ConditionLeaf,
  catalogue: Map<string, FieldDescriptor>,
  path: string,
): ValidationIssue[] {
  const out: ValidationIssue[] = [];
  const field = catalogue.get(leaf.key);
  if (!field) {
    out.push({ path, message: `Unknown field "${leaf.key}".` });
    return out;
  }
  if (!isOperatorValid(field.kind, leaf.op)) {
    out.push({ path, message: `Operator "${leaf.op}" is not valid for ${field.kind} field "${field.label}".` });
    return out;
  }
  if (NULLARY_OPERATORS.has(leaf.op)) {
    if (leaf.value !== undefined && leaf.value !== null) {
      out.push({ path, message: `Operator "${leaf.op}" does not take a value.` });
    }
    return out;
  }
  if (leaf.value === undefined || leaf.value === null || leaf.value === '') {
    out.push({ path, message: `Operator "${leaf.op}" requires a value.` });
    return out;
  }
  // Day counts and range bounds reach SQL as ::interval / ::numeric / ::timestamptz
  // casts. An unvalidated value does not inject anything — every value is bound — but
  // it turns a user's typo into a Postgres error instead of a field-level message.
  if (leaf.op === 'in_last_days' || leaf.op === 'in_next_days') {
    const n = Number(leaf.value);
    if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
      out.push({ path, message: `Operator "${leaf.op}" expects a whole number of days.` });
    }
    return out;
  }
  if (RANGE_OPERATORS.has(leaf.op)) {
    if (!Array.isArray(leaf.value) || leaf.value.length !== 2) {
      out.push({ path, message: '`between` requires a two-element [from, to] value.' });
      return out;
    }
    const [from, to] = leaf.value as unknown[];
    if (field.kind === 'number') {
      if (!Number.isFinite(Number(from)) || !Number.isFinite(Number(to))) {
        out.push({ path, message: `Field "${field.label}" expects two numbers.` });
      }
    } else if (field.kind === 'date') {
      const bad = [from, to].some((v) => Number.isNaN(new Date(String(v)).getTime()));
      if (bad) out.push({ path, message: `Field "${field.label}" expects two dates.` });
    }
    return out;
  }
  if (LIST_OPERATORS.has(leaf.op)) {
    if (!Array.isArray(leaf.value) || leaf.value.length === 0) {
      out.push({ path, message: `Operator "${leaf.op}" requires a non-empty list.` });
    }
    return out;
  }
  if (field.kind === 'number' && typeof leaf.value !== 'number') {
    out.push({ path, message: `Field "${field.label}" expects a number.` });
  }
  if (field.kind === 'date' && Number.isNaN(new Date(String(leaf.value)).getTime())) {
    out.push({ path, message: `Field "${field.label}" expects a date.` });
  }
  return out;
}
