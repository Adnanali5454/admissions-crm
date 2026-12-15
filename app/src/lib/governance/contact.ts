/**
 * Contact governance — the rules the system we replaced had no concept of.
 *
 * Evidence from the teardown: a single lead accumulated 676 call attempts
 * (192 incoming, 214 outgoing, 84 missed, 186 not picked) while sitting in the
 * sub-stage "Not in Service", including eight attempts in one day from four
 * different counsellors. Nothing in that product stopped it, counted it against
 * a limit, or told anyone.
 */

export interface ContactPolicy {
  /** Attempts allowed per lead per rolling 24 hours. */
  maxPerDay: number;
  /** Attempts allowed per lead per rolling 7 days. */
  maxPerWeek: number;
  /** Minimum gap between attempts, in minutes. */
  minGapMinutes: number;
  /** Local hours during which outreach is permitted, inclusive start, exclusive end. */
  quietHours: { from: number; to: number };
}

export const DEFAULT_POLICY: ContactPolicy = {
  maxPerDay: 5,
  maxPerWeek: 15,
  minGapMinutes: 60,
  quietHours: { from: 9, to: 21 },
};

export interface ContactContext {
  contactsLast24h: number;
  contactsLast7d: number;
  lastContactAt: Date | null;
  /** True when the lead sits in a stage or sub-stage flagged uncontactable. */
  suppressed: boolean;
  /** Local hour at the lead's location, 0–23. */
  localHour: number;
  /** The person withdrew consent for the channel being used. Never overridable. */
  consentWithdrawn?: boolean;
  /** The number is on the do-not-disturb register. Never overridable for calls and SMS. */
  onDnd?: boolean;
  /** The sender has hit a per-user cap for this channel (day/week/month). */
  userLimit?: { period: string; limit: number } | null;
}

export type ContactDecision =
  | { allowed: true }
  | { allowed: false; code: string; message: string; overridable: boolean };

export function canContact(
  ctx: ContactContext,
  policy: ContactPolicy = DEFAULT_POLICY,
  now: Date = new Date(),
): ContactDecision {
  if (ctx.suppressed) {
    return {
      allowed: false, code: 'suppressed', overridable: false,
      message: 'This lead is in a stage marked uncontactable. Change the stage before contacting.',
    };
  }
  if (ctx.consentWithdrawn) {
    return {
      allowed: false, code: 'consent_withdrawn', overridable: false,
      message: 'This person withdrew consent for this channel. Nobody can override that.',
    };
  }
  if (ctx.onDnd) {
    return {
      allowed: false, code: 'dnd', overridable: false,
      message: 'This number is on the do-not-disturb register.',
    };
  }
  if (ctx.userLimit) {
    return {
      allowed: false, code: 'user_limit', overridable: true,
      message: `You have reached your ${ctx.userLimit.period} limit of ${ctx.userLimit.limit} messages on this channel.`,
    };
  }
  if (ctx.contactsLast24h >= policy.maxPerDay) {
    return {
      allowed: false, code: 'daily_cap', overridable: true,
      message: `${ctx.contactsLast24h} attempts in the last 24 hours (limit ${policy.maxPerDay}).`,
    };
  }
  if (ctx.contactsLast7d >= policy.maxPerWeek) {
    return {
      allowed: false, code: 'weekly_cap', overridable: true,
      message: `${ctx.contactsLast7d} attempts in the last 7 days (limit ${policy.maxPerWeek}).`,
    };
  }
  if (ctx.lastContactAt) {
    const gapMin = (now.getTime() - ctx.lastContactAt.getTime()) / 60_000;
    if (gapMin < policy.minGapMinutes) {
      return {
        allowed: false, code: 'too_soon', overridable: true,
        message: `Last attempt was ${Math.round(gapMin)} minutes ago (minimum gap ${policy.minGapMinutes}).`,
      };
    }
  }
  if (ctx.localHour < policy.quietHours.from || ctx.localHour >= policy.quietHours.to) {
    return {
      allowed: false, code: 'quiet_hours', overridable: true,
      message: `Outside contact hours (${policy.quietHours.from}:00–${policy.quietHours.to}:00 local).`,
    };
  }
  return { allowed: true };
}

/** Activity types that count as an outreach attempt against the cap. */
export const OUTREACH_TYPES = new Set(['call', 'sms', 'whatsapp', 'email']);
