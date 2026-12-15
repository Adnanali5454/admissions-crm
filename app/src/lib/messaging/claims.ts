/**
 * The approved-claims library, inverted: phrases a promotional message may not contain.
 *
 * Coaching-sector advertising guidelines forbid guaranteeing a job, a package, a rank
 * or a salary. The old product's offer templates were filed under the wrong WhatsApp
 * category and carried "placement assistance" wording with no check at all. The list is
 * per organisation and editable; the defaults are the obvious ones.
 */
import { pool } from '@/db/client';

export async function claimsViolations(organizationId: string, text: string): Promise<{ phrase: string; reason: string | null }[]> {
  const rows = (await pool.query(
    `SELECT phrase, reason FROM banned_claims WHERE organization_id=$1 AND active`, [organizationId])).rows;
  const hay = text.toLowerCase();
  return rows.filter((r) => hay.includes(String(r.phrase).toLowerCase()));
}

/** WhatsApp categories: an offer, discount or festival message is MARKETING, never UTILITY. */
const OFFER_WORDS = /\b(offer|discount|%\s*off|sale|scholarship|limited\s+(time|seats?)|last\s+(date|chance|spot)|enrol\s+now|early\s*bird|festive|dussehra|diwali|navratri|ganpati|rakshabandhan)\b/i;
export function templateCategoryProblem(category: string | null | undefined, body: string): string | null {
  if (category && category.toUpperCase() === 'UTILITY' && OFFER_WORDS.test(body)) {
    return 'This reads as an offer or promotion. Meta can pause or reclassify offers filed as UTILITY — file it as MARKETING.';
  }
  return null;
}
