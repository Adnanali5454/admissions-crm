/**
 * An incoming call becoming a lead.
 *
 * This is the promise the original screen made — "control how calls create leads"
 * — and it is a narrow, sharp piece of logic that deserves to be testable without
 * a provider on the other end. So the rules live here, pure, and the webhook route
 * is a thin adapter that normalises each provider's payload into one shape.
 *
 * Four decisions, in this order:
 *
 *  1. **Which of our numbers was called.** An inbound call arrives at a DID; that
 *     DID carries the stage, the attribution and the counsellor. A call to a
 *     number we do not know is recorded as unattributed rather than guessed at.
 *  2. **Who called.** Matched on the digits, not the formatting — `+91 98765
 *     43210`, `098765 43210` and `9876543210` are one person, and treating them
 *     as three is how a caller gets three lead records.
 *  3. **Whether to create.** A DID can be set not to create leads at all, which
 *     is what a support line or a finance line wants.
 *  4. **What to record.** Always an event row, always with an outcome and a
 *     reason. A call that produced nothing is the row somebody needs when they
 *     say the number is not working.
 */

import { phoneKey } from '@/lib/phone';

export interface InboundCall {
  provider: string;
  providerCallId: string | null;
  fromNumber: string | null;
  toNumber: string | null;
  status: string | null;
  durationSeconds: number | null;
  recordingUrl: string | null;
  occurredAt: Date;
}

export interface DidConfig {
  id: string;
  number: string;
  label?: string | null;
  membershipId: string | null;
  inboundStageId: string | null;
  inboundChannelGroupId: string | null;
  inboundCampaign: string | null;
  createsLeads: boolean;
  active: boolean;
}

export type CallDecision =
  | { action: 'match'; didId: string; leadId: string; membershipId: string | null }
  | { action: 'create'; didId: string; membershipId: string | null; stageId: string | null;
      channelGroupId: string | null; campaign: string | null }
  | { action: 'record_only'; didId: string | null; reason: string };

/**
 * Digits only, and only the last ten.
 *
 * Re-exported from the shared helper rather than reimplemented: the importer needs
 * exactly this rule, and two copies that round differently would mean a caller
 * matched by one path and duplicated by the other.
 */
export { phoneKey as normaliseNumber };

export function decide(
  call: InboundCall,
  dids: DidConfig[],
  findLead: (last10: string) => string | null,
): CallDecision {
  const to = phoneKey(call.toNumber);
  const did = dids.find((d) => d.active && phoneKey(d.number) === to) ?? null;

  if (!did) {
    return {
      action: 'record_only', didId: null,
      reason: to
        ? `No configured number matches ${call.toNumber}. Sync the DID list, or add it.`
        : 'The provider sent no destination number.',
    };
  }

  const from = phoneKey(call.fromNumber);
  if (!from) {
    // Withheld caller ID. Real, and not an error: the call happened and is worth
    // recording against the number it reached even though nobody can be matched.
    return { action: 'record_only', didId: did.id, reason: 'The caller withheld their number.' };
  }

  const existing = findLead(from);
  if (existing) {
    return { action: 'match', didId: did.id, leadId: existing, membershipId: did.membershipId };
  }

  if (!did.createsLeads) {
    return {
      action: 'record_only', didId: did.id,
      reason: `${did.label ?? did.number} is set not to create leads, so this caller was not added.`,
    };
  }

  return {
    action: 'create', didId: did.id, membershipId: did.membershipId,
    stageId: did.inboundStageId, channelGroupId: did.inboundChannelGroupId,
    campaign: did.inboundCampaign,
  };
}

/** How stale a DID list is allowed to get before the screen says so. */
export const STALE_SYNC_DAYS = 14;

export function syncStaleness(lastSyncedAt: Date | null, now: Date = new Date()): {
  days: number | null; stale: boolean;
} {
  if (!lastSyncedAt) return { days: null, stale: true };
  const days = Math.floor((now.getTime() - lastSyncedAt.getTime()) / 86_400_000);
  return { days, stale: days >= STALE_SYNC_DAYS };
}
