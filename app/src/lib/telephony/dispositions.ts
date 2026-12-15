/**
 * What a call achieved — separate from whether it connected.
 *
 * The product this replaced recorded a call as a direction and a duration and nothing
 * else; its exports reported the outcome blank on every row, so nobody could say what
 * 70,000 calls had produced. The outcome here is required, picked from a short list,
 * and some outcomes carry consequences: a request for a callback needs a date, and a
 * request not to be called withdraws consent for calling on the spot.
 */
export const CALL_DISPOSITIONS = [
  { key: 'connected_interested', label: 'Connected — interested', connected: true },
  { key: 'connected_callback_requested', label: 'Connected — asked for a callback', connected: true, needsFollowUp: true },
  { key: 'connected_not_interested', label: 'Connected — not interested', connected: true },
  { key: 'connected_wrong_person_or_number', label: 'Connected — wrong person / number', connected: true },
  { key: 'not_picked', label: 'Did not pick', connected: false },
  { key: 'busy', label: 'Busy', connected: false },
  { key: 'switched_off_or_unreachable', label: 'Switched off / unreachable', connected: false },
  { key: 'invalid_number', label: 'Invalid number', connected: false },
  { key: 'language_barrier', label: 'Language barrier', connected: true },
  { key: 'do_not_call_requested', label: 'Asked not to be called again', connected: true, withdrawsCalling: true },
  { key: 'voicemail_or_message_left', label: 'Left a message', connected: false },
] as const;
export type CallDisposition = typeof CALL_DISPOSITIONS[number]['key'];
export const isDisposition = (v: string): v is CallDisposition => CALL_DISPOSITIONS.some((d) => d.key === v);
export const dispositionMeta = (k: string) => CALL_DISPOSITIONS.find((d) => d.key === k);

/** Minutes after a call ends within which an outcome is expected before the next call may start. */
export const DISPOSITION_GRACE_MINUTES = 5;
