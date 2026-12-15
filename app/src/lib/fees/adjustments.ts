/**
 * Coupons and scholarships, applied to a fee.
 *
 * The teardown captured a complete discounting model — codes, percent or fixed
 * basis, caps, validity windows, per-lead and total usage limits, an approval
 * flag and a stackability flag — and it had been carried into the schema in
 * full. It was configurable and inert: nothing in the product could put one on
 * a payment, so `payments.adjustment_ids` was written by nothing at all.
 *
 * The arithmetic and the rules live here, apart from the database, because a
 * discount is the one calculation in a CRM that people will check by hand and
 * argue about. It has to be testable without a fixture.
 *
 * Two decisions worth stating.
 *
 * Order matters, and it is fixed: percentage adjustments apply first, against
 * the original amount, then fixed amounts come off what is left. Applying them
 * in the order somebody happened to click would make the same two coupons
 * produce two different totals.
 *
 * Nothing may take a fee below zero. A 100% scholarship and a ₹5,000 coupon on
 * a ₹40,000 course settles at zero, not at minus five thousand — which is the
 * shape of a refund, and a refund is a decision nobody makes by stacking
 * coupons.
 */

export interface Adjustment {
  id: string;
  kind: string;                 // coupon | scholarship
  code: string | null;
  name: string;
  basis: string;                // percent | fixed
  value: number;
  maxCap: number | null;
  appliesToNodeIds: string[];   // empty means every course
  validFrom: Date | null;
  validTo: Date | null;
  usageLimitTotal: number | null;
  usageLimitPerLead: number;
  requiresApproval: boolean;
  stackable: boolean;
  active: boolean;
}

export interface AdjustmentContext {
  /** The fee before anything comes off it. */
  amount: number;
  /** The course this fee belongs to, for appliesToNodeIds. */
  taxonomyNodeId: string | null;
  /** Adjustments already on this payment. */
  existing: Adjustment[];
  /** How many times this adjustment has been used across the organisation. */
  usedTotal: number;
  /** How many times this lead has already used it. */
  usedByLead: number;
  now?: Date;
}

export interface Line { id: string; name: string; kind: string; off: number }

export interface Computed {
  original: number;
  lines: Line[];
  discount: number;
  net: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * What a set of adjustments takes off a fee.
 *
 * Percentages first against the original, then fixed amounts against the
 * remainder, never below zero. A cap limits what a single percentage line may
 * take, which is how "20% off, up to ₹5,000" is expressed.
 */
export function compute(amount: number, adjustments: Adjustment[]): Computed {
  const original = round2(amount);
  const lines: Line[] = [];
  let remaining = original;

  const order = [
    ...adjustments.filter((a) => a.basis === 'percent'),
    ...adjustments.filter((a) => a.basis !== 'percent'),
  ];

  for (const a of order) {
    let off = a.basis === 'percent' ? (original * a.value) / 100 : a.value;
    if (a.maxCap !== null && a.maxCap !== undefined) off = Math.min(off, a.maxCap);
    off = Math.min(round2(off), remaining);        // never past zero
    if (off <= 0) continue;
    remaining = round2(remaining - off);
    lines.push({ id: a.id, name: a.name, kind: a.kind, off });
  }

  const discount = round2(lines.reduce((n, l) => n + l.off, 0));
  return { original, lines, discount, net: round2(original - discount) };
}

/**
 * Whether this adjustment may go on this fee, and why not.
 *
 * Every refusal names the rule that refused, because "cannot apply" to someone
 * holding a printed coupon in front of a student is not an answer.
 */
export function refuse(a: Adjustment, ctx: AdjustmentContext): string | null {
  const now = ctx.now ?? new Date();

  if (!a.active) return `"${a.name}" has been retired.`;
  if (a.validFrom && now < a.validFrom) {
    return `"${a.name}" is not valid until ${a.validFrom.toISOString().slice(0, 10)}.`;
  }
  if (a.validTo && now > a.validTo) {
    return `"${a.name}" expired on ${a.validTo.toISOString().slice(0, 10)}.`;
  }
  if (a.appliesToNodeIds.length && (!ctx.taxonomyNodeId || !a.appliesToNodeIds.includes(ctx.taxonomyNodeId))) {
    return `"${a.name}" does not apply to this course.`;
  }
  if (ctx.existing.some((e) => e.id === a.id)) {
    return `"${a.name}" is already on this fee.`;
  }
  // Stackability is a property of the whole set, not of the newcomer alone: a
  // non-stackable adjustment refuses company in either direction.
  if (ctx.existing.length) {
    if (!a.stackable) return `"${a.name}" cannot be combined with another adjustment.`;
    const blocker = ctx.existing.find((e) => !e.stackable);
    if (blocker) return `"${blocker.name}" is already on this fee and cannot be combined.`;
  }
  if (a.usageLimitTotal !== null && a.usageLimitTotal !== undefined && ctx.usedTotal >= a.usageLimitTotal) {
    return `"${a.name}" has reached its limit of ${a.usageLimitTotal} uses.`;
  }
  if (ctx.usedByLead >= a.usageLimitPerLead) {
    return a.usageLimitPerLead === 1
      ? `This lead has already used "${a.name}".`
      : `This lead has already used "${a.name}" ${a.usageLimitPerLead} times.`;
  }
  if (ctx.amount <= 0) return 'This fee is already settled at zero.';
  return null;
}

/**
 * An adjustment that needs a decision rather than a click.
 *
 * Approval is not enforced by hiding the control — someone senior still has to
 * be able to grant it — so this reports the requirement and the caller decides
 * whether the person in front of it may override.
 */
export const needsApproval = (a: Adjustment) => a.requiresApproval;

/**
 * A database row as the rules see it.
 *
 * Lives here rather than beside the query because three screens and one server
 * action all need the same mapping, and a second copy that rounds `value`
 * differently is exactly the bug nobody finds until a student is charged the
 * wrong amount.
 */
export function toAdjustment(r: Record<string, unknown>): Adjustment {
  return {
    id: r.id as string,
    kind: r.kind as string,
    code: (r.code as string) ?? null,
    name: r.name as string,
    basis: r.basis as string,
    value: Number(r.value),
    maxCap: r.max_cap === null || r.max_cap === undefined ? null : Number(r.max_cap),
    appliesToNodeIds: (r.applies_to_node_ids as string[]) ?? [],
    validFrom: r.valid_from ? new Date(r.valid_from as string) : null,
    validTo: r.valid_to ? new Date(r.valid_to as string) : null,
    usageLimitTotal: r.usage_limit_total === null || r.usage_limit_total === undefined
      ? null : Number(r.usage_limit_total),
    usageLimitPerLead: Number(r.usage_limit_per_lead ?? 1),
    requiresApproval: r.requires_approval === true,
    stackable: r.stackable === true,
    active: r.active === true,
  };
}
