import { normalisePhone } from '@/lib/import/legacy';

/**
 * The rules for the two contact columns that live on the lead row rather than in a
 * configured field, so `validateFieldValue` never sees them. Creating a lead and
 * editing one both go through here; a value one accepts and the other rejects is how
 * "abc" ends up as somebody's phone number.
 */
export function phoneProblem(v: string | null): string | null {
  if (!v) return null;
  return normalisePhone(v).value === null ? 'Enter a valid phone number (8 to 15 digits).' : null;
}

export function emailProblem(v: string | null): string | null {
  if (!v) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 254 ? null : 'Enter a valid email address.';
}

/** A person's name, not a paragraph. Unbounded, one pasted blob stretched the lead page to 67,000px. */
export function nameProblem(v: string | null, label: string): string | null {
  return v && v.length > 100 ? `${label} must be 100 characters or fewer.` : null;
}

/** For names arriving from a form, the API or a file, where refusing would lose the prospect: keep the first 100. */
export const clipName = (v: string | null | undefined): string | null => (v ? v.slice(0, 100) : null);
