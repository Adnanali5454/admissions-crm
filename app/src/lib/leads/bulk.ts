/**
 * Constants shared between the bulk actions and the screen that offers them.
 *
 * They live here rather than in the actions module because a file marked
 * `'use server'` may only export async functions — exporting a plain array from
 * one is a build error, and the workaround people reach for (duplicating the list
 * in the page) is how the label on a button stops matching the action behind it.
 */

/** The three ad platforms the product we replaced pushed audiences to. */
export const RETARGETING: { key: string; label: string; provider: string }[] = [
  { key: 'meta', label: 'Meta (Facebook & Instagram)', provider: 'meta_audiences' },
  { key: 'google', label: 'Google Ads', provider: 'google_ads' },
  { key: 'snapchat', label: 'Snapchat', provider: 'snapchat_ads' },
];

/**
 * Above this many targets, a destructive or outbound bulk run needs an explicit
 * tick before it proceeds.
 *
 * The old product had no threshold at all: a mis-targeted bulk update across
 * thirty-two thousand records was one click away and had no recovery path. The
 * number is deliberately not configurable — a threshold an administrator can raise
 * is a threshold that gets raised the first time it is inconvenient.
 */
export const BULK_APPROVAL_THRESHOLD = 500;
