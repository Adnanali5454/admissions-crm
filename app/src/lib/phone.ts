import { normalisePhone } from '@/lib/import/legacy';
/**
 * One way to decide whether two phone numbers are the same person.
 *
 * `+91 98765 43210`, `098765 43210`, `9876543210` and `+919876543210` are one
 * number written four ways, and every feed writes it differently. Comparing the
 * digits is not enough on its own — a leading zero or a country code makes two
 * identical numbers look different — so the comparison is on the last ten digits.
 *
 * Ten is right for India, which is where this runs, and it is safe more generally:
 * two different people sharing their last ten digits across country codes is far
 * rarer than the same person written two ways, and the alternative — treating them
 * as different — is what produces the duplicate records this exists to prevent.
 *
 * It lives here, on its own, because the importer and the telephony webhook both
 * need exactly this and a second copy that rounds differently would mean a caller
 * matched by one and duplicated by the other.
 */
export function phoneKey(raw: string | null | undefined): string {
  const d = String(raw ?? '').replace(/\D/g, '');
  return d.length > 10 ? d.slice(-10) : d;
}

/**
 * The form a number is stored in: ten digits for an Indian mobile, "+cc..." for a foreign one, exactly what the importer writes.
 * Anything that is not a recognisable number is kept as typed rather than discarded.
 */
export function canonicalPhone(raw: string | null | undefined): string {
  const t = String(raw ?? '').trim();
  if (!t) return '';
  return normalisePhone(t).value ?? t;
}
