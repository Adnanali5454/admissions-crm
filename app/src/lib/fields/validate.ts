/**
 * One set of rules for what a field will accept.
 *
 * The lead record, the public enquiry form and the importer all write to the same
 * registry, so they all have to agree about what "valid" means. When each surface
 * carried its own checks — as the product we replaced did — a phone number rejected
 * on the CRM screen sailed in through the web form, and the bad data was then
 * someone else's problem.
 *
 * Pure by design: no database, no redirects, no framework. It returns a message or
 * null, and each caller decides what to do with it.
 */

export interface FieldDef {
  id: string;
  key?: string;
  label: string;
  type: string;
  validation?: {
    pattern?: string;
    customMessage?: string;
    minLength?: number;
    maxLength?: number;
    min?: number;
    max?: number;
    options?: { value: string; label: string }[];
    oneTimeEdit?: boolean;
    required?: Record<string, boolean>;
  } | null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NUMBER = /^-?\d+(\.\d+)?$/;
// Deliberately permissive: international numbers arrive with spaces, brackets and
// dashes, and a form that rejects "+91 98765 43210" trains people to lie to it.
const PHONE = /^\+?[\d\s().-]{7,20}$/;

/**
 * Validate one submitted value against its registry definition.
 * Returns a message to show the person, or null if the value is acceptable.
 * An empty value is always acceptable here — requiredness is the caller's question,
 * because the same field is mandatory on one surface and optional on another.
 */
export function validateFieldValue(def: FieldDef, raw: unknown): string | null {
  const value = raw === undefined || raw === null ? '' : String(raw).trim();
  if (value === '') return null;

  const v = def.validation ?? {};

  switch (def.type) {
    case 'number':
      if (!NUMBER.test(value)) return `"${def.label}" must be a number.`;
      if (v.min !== undefined && Number(value) < v.min) return `"${def.label}" must be at least ${v.min}.`;
      if (v.max !== undefined && Number(value) > v.max) return `"${def.label}" must be at most ${v.max}.`;
      break;
    case 'email':
      if (!EMAIL.test(value)) return `"${def.label}" must be an email address.`;
      break;
    case 'phone':
      if (!PHONE.test(value)) return `"${def.label}" must be a phone number.`;
      break;
    case 'date':
      if (Number.isNaN(new Date(value).getTime())) return `"${def.label}" must be a date.`;
      break;
    case 'select':
    case 'taxonomy': {
      // A select is a closed set. Accepting an unlisted value would let a crafted form
      // post write anything it liked into a field the reports group by.
      const opts = v.options ?? [];
      if (opts.length && !opts.some((o) => String(o.value) === value)) {
        return `"${def.label}" is not one of the available choices.`;
      }
      break;
    }
    case 'multiselect': {
      const opts = v.options ?? [];
      if (opts.length) {
        const picked = value.split(',').map((x) => x.trim()).filter(Boolean);
        const bad = picked.find((x) => !opts.some((o) => String(o.value) === x));
        if (bad) return `"${def.label}" is not one of the available choices.`;
      }
      break;
    }
    default:
      break;
  }

  if (v.minLength && value.length < v.minLength) {
    return `"${def.label}" must be at least ${v.minLength} characters.`;
  }
  if (v.maxLength && value.length > v.maxLength) {
    return `"${def.label}" must be at most ${v.maxLength} characters.`;
  }
  if (v.pattern) {
    try {
      if (!new RegExp(v.pattern).test(value)) {
        return v.customMessage ?? `"${def.label}" is not in the expected format.`;
      }
    } catch {
      // A broken regex in configuration is a configuration problem. It must not become
      // a wall that nobody can submit through, so it is ignored rather than enforced.
    }
  }
  return null;
}

/** Whether a value counts as supplied. Shared so "required" means one thing. */
export function isFilled(raw: unknown): boolean {
  if (raw === undefined || raw === null) return false;
  if (typeof raw === 'boolean') return raw;
  if (Array.isArray(raw)) return raw.length > 0;
  return String(raw).trim() !== '';
}

/** Normalise a submitted value for storage, by field type. */
export function normaliseFieldValue(def: FieldDef, raw: unknown): unknown {
  if (def.type === 'boolean') return raw === true || raw === 'on' || raw === 'true';
  const value = raw === undefined || raw === null ? '' : String(raw).trim();
  if (value === '') return '';
  if (def.type === 'multiselect') return value.split(',').map((x) => x.trim()).filter(Boolean);
  if (def.type === 'number') return Number(value);
  return value;
}
