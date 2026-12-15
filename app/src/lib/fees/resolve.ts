/**
 * What this applicant actually owes.
 *
 * The product we replaced spread the money model across five screens and at least
 * four endpoints: an application fee here, a registration amount there, a course
 * fee on a third screen, installment reminders on a fourth, coupons and
 * scholarships on a fifth. The schema here already collapses that into one
 * `fee_schedules` row per course per component — what was missing was anything
 * that read the most interesting column on it.
 *
 * `variesByFieldIds` is the standout feature of the original and the reason its
 * application-fields screen loaded the payment config: **the fee is a function of
 * the applicant's own answers**. A working professional pays a different
 * application fee from a student. Modelling that as "one price per course" and
 * then editing prices by hand is how a course ends up with a ₹1 application fee
 * left in production — which is exactly what the teardown found.
 *
 * So a schedule carries a base amount and a list of variants. A variant matches
 * on field values; the first one whose every condition matches wins. Order is
 * therefore meaningful and is the author's, not the database's.
 */

export interface FeeVariant {
  /** fieldId → the value that must match, compared as text, case-insensitively. */
  match: Record<string, string>;
  amount: string;
}

export interface FeeSchedule {
  id: string;
  component: string;
  amount: string;
  currency: string;
  variesByFieldIds: string[];
  variants: FeeVariant[];
  active: boolean;
}

export interface ResolvedFee {
  component: string;
  amount: number;
  currency: string;
  /** Which variant decided it, for the line the applicant is shown. */
  reason: string;
  /** True when the schedule varies by a field the applicant has not answered. */
  incomplete: boolean;
}

const norm = (v: unknown): string =>
  v === null || v === undefined ? '' : String(Array.isArray(v) ? v.join(',') : v).trim().toLowerCase();

/**
 * Resolve one schedule against one set of answers.
 *
 * A variant that names a field the applicant has not answered does not match —
 * and, importantly, does not throw. An unanswered pricing field means the price
 * is not yet decided, which the caller needs to be able to say out loud rather
 * than guess at with a base amount.
 */
export function resolveFee(
  schedule: FeeSchedule,
  answers: Record<string, unknown>,
  labelFor: (fieldId: string, value: string) => string = (_f, v) => v,
): ResolvedFee {
  const base: ResolvedFee = {
    component: schedule.component,
    amount: Number(schedule.amount),
    currency: schedule.currency,
    reason: 'standard',
    incomplete: false,
  };

  if (!schedule.variesByFieldIds.length) return base;

  const unanswered = schedule.variesByFieldIds.filter((id) => norm(answers[id]) === '');
  if (unanswered.length) {
    return { ...base, incomplete: true, reason: 'not decided until the form is answered' };
  }

  for (const v of schedule.variants) {
    const entries = Object.entries(v.match ?? {});
    if (!entries.length) continue;
    const hit = entries.every(([fieldId, want]) => norm(answers[fieldId]) === norm(want));
    if (hit) {
      return {
        ...base,
        amount: Number(v.amount),
        reason: entries.map(([f, val]) => labelFor(f, val)).join(' and '),
      };
    }
  }

  // No variant matched. The base amount is the fallback rather than a refusal,
  // because a price is needed and "standard" is a defensible answer; the caller
  // can still see that the schedule varies and that nothing matched.
  return { ...base, reason: 'standard — no special rate applies' };
}

/** Everything payable, in the order money is actually collected. */
export const COMPONENT_ORDER = ['application', 'registration', 'course', 'installment', 'custom'] as const;

export function orderComponents<T extends { component: string }>(rows: T[]): T[] {
  const rank = (c: string) => {
    const i = (COMPONENT_ORDER as readonly string[]).indexOf(c);
    return i === -1 ? COMPONENT_ORDER.length : i;
  };
  return [...rows].sort((a, b) => rank(a.component) - rank(b.component));
}

/**
 * The warning the original screen got right and is worth copying: a course with
 * no fee configured, named at the top of the screen with a link to the fix.
 */
export function unconfigured(
  courses: { id: string; name: string }[],
  schedules: { taxonomyNodeId: string | null; component: string }[],
  required: readonly string[] = ['application', 'course'],
): { course: string; missing: string[] }[] {
  const have = new Map<string, Set<string>>();
  for (const s of schedules) {
    if (!s.taxonomyNodeId) continue;
    if (!have.has(s.taxonomyNodeId)) have.set(s.taxonomyNodeId, new Set());
    have.get(s.taxonomyNodeId)!.add(s.component);
  }
  return courses
    .map((c) => ({ course: c.name, missing: required.filter((r) => !have.get(c.id)?.has(r)) }))
    .filter((x) => x.missing.length);
}
