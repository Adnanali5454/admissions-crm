/**
 * Field-level masking for phone and email.
 *
 * Masked values keep enough shape to tell two leads apart (the last four digits, the
 * domain) without letting a screenshot or a pasted list become a contact sheet. Whether
 * someone sees the full value is a permission, `pii.read`, not a property of the screen —
 * and revealing one for someone who lacks it is a logged act.
 */
export function maskPhone(v: string | null | undefined): string {
  if (!v) return '—';
  const d = String(v).replace(/\D/g, '');
  if (d.length < 5) return '••••';
  return `••••• ••${d.slice(-4)}`;
}
export function maskEmail(v: string | null | undefined): string {
  if (!v) return '—';
  const [local, domain] = String(v).split('@');
  if (!domain) return '••••';
  return `${local.slice(0, 1)}•••@${domain.slice(0, 1)}•••${domain.slice(domain.lastIndexOf('.'))}`;
}
export const canSeePii = (permissions: Set<string>) => permissions.has('pii.read');
export const showPhone = (p: Set<string>, v: string | null | undefined) => (canSeePii(p) ? (v ?? '—') : maskPhone(v));
export const showEmail = (p: Set<string>, v: string | null | undefined) => (canSeePii(p) ? (v ?? '—') : maskEmail(v));
