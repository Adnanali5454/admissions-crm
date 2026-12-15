/**
 * Lead scoring — split into Fit and Engagement (finding B2).
 *
 * The model this replaces put 110 of 260 possible points on Source alone, an
 * attribute known before the lead does anything, and called the result a
 * behavioural score. It also scored every telephony event on every occurrence
 * with no decay and no terminal-stage handling, so the most-abandoned lead in the
 * database carried the highest score in the database: 1,485 against a maximum of
 * 260, on a lead marked "Not in Service".
 *
 * Here:
 *   fit         — known at creation. A prior. Does not decay.
 *   engagement  — behaviour since creation. Decays, and freezes in terminal stages.
 */

export interface ScoringRule {
  activityKey: string;
  dimension: 'fit' | 'engagement';
  points: number;
  recurrence: 'first_time_only' | 'every_time';
  enabled: boolean;
  support: string;
}

export interface ScoreState {
  fit: number;
  engagement: number;
  frozen: boolean;
  lastDecayedAt: Date | null;
  /** Activity keys already counted, for first_time_only rules. */
  seen: Set<string>;
}

export interface ScoreDelta {
  dimension: 'fit' | 'engagement';
  points: number;
  applied: boolean;
  reason: string;
}

/** Engagement halves roughly every 30 days of inactivity. */
export const DECAY_HALF_LIFE_DAYS = 30;
export const BANDS = { hot: 60, warm: 25 } as const;

export function bandFor(engagement: number): 'hot' | 'warm' | 'cold' {
  if (engagement >= BANDS.hot) return 'hot';
  if (engagement >= BANDS.warm) return 'warm';
  return 'cold';
}

/**
 * Decide the score change for one activity.
 * Returns `applied: false` with a reason rather than silently doing nothing, so
 * the timeline can explain why an activity scored zero.
 */
export function scoreActivity(
  activityKey: string,
  rules: Map<string, ScoringRule>,
  state: ScoreState,
): ScoreDelta {
  const rule = rules.get(activityKey);
  if (!rule) return { dimension: 'engagement', points: 0, applied: false, reason: 'no rule for this activity' };
  if (!rule.enabled) return { dimension: rule.dimension, points: 0, applied: false, reason: 'rule disabled' };
  if (rule.support !== 'tracked') {
    return { dimension: rule.dimension, points: 0, applied: false, reason: 'activity not instrumented' };
  }
  // A frozen score is a closed book. Without this, a lost lead keeps climbing.
  if (state.frozen && rule.dimension === 'engagement') {
    return { dimension: rule.dimension, points: 0, applied: false, reason: 'lead is in a terminal stage' };
  }
  if (rule.recurrence === 'first_time_only' && state.seen.has(activityKey)) {
    return { dimension: rule.dimension, points: 0, applied: false, reason: 'already counted once' };
  }
  return { dimension: rule.dimension, points: rule.points, applied: true, reason: 'scored' };
}

/**
 * Exponential decay applied to engagement only, based on elapsed time.
 * Fit is a standing judgement about the lead and does not fade.
 */
export function decayEngagement(engagement: number, lastDecayedAt: Date | null, now: Date): number {
  if (!lastDecayedAt) return engagement;
  const days = (now.getTime() - lastDecayedAt.getTime()) / 86_400_000;
  if (days <= 0) return engagement;
  const factor = Math.pow(0.5, days / DECAY_HALF_LIFE_DAYS);
  // Decay toward zero from either direction; a negative score (unsubscribed,
  // for instance) should also fade rather than brand the lead forever.
  return Math.round(engagement * factor);
}

export function applyDelta(state: ScoreState, delta: ScoreDelta, activityKey: string): ScoreState {
  if (!delta.applied) return state;
  const next: ScoreState = {
    ...state,
    seen: new Set(state.seen).add(activityKey),
    fit: delta.dimension === 'fit' ? state.fit + delta.points : state.fit,
    engagement: delta.dimension === 'engagement' ? state.engagement + delta.points : state.engagement,
  };
  // Engagement is a signal, not a tally. Cap it so that persistence cannot
  // manufacture an arbitrarily large number the way it did before.
  next.engagement = Math.max(-100, Math.min(200, next.engagement));
  next.fit = Math.max(0, Math.min(100, next.fit));
  return next;
}
