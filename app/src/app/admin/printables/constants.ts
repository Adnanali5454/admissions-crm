/**
 * Document types.
 *
 * In its own module because a file marked `'use server'` may export only async
 * functions — exporting this list from the actions file is a build error, and the
 * usual workaround, retyping the list in the page, is how a validated value and
 * an offered option drift apart.
 */
export const KINDS = ['offer_letter', 'receipt', 'invoice', 'id_card', 'custom'] as const;
