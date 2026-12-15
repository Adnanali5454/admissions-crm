/**
 * An amount as typed: digits with at most two decimals, and no more integer digits than
 * the `numeric(12,2)` columns it is stored in. Without the cap, a long number passed the
 * check and Postgres refused it ("numeric field overflow"), which is a 500, not a message.
 */
export const isMoney = (v: string): boolean => /^\d{1,10}(\.\d{1,2})?$/.test(v);
