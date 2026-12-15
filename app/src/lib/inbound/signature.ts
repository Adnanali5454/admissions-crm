import { createHmac, timingSafeEqual } from 'node:crypto';

export function hmacHex(secret: string, body: string, algo: 'sha256' | 'sha512' = 'sha256'): string {
  return createHmac(algo, secret).update(body).digest('hex');
}
export function safeEq(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const x = Buffer.from(a); const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
/** Meta's `X-Hub-Signature-256: sha256=<hex>` over the raw body. */
export function metaSignatureOk(appSecret: string | undefined, header: string | null, raw: string): boolean {
  if (!appSecret) return false;
  return safeEq(header?.replace(/^sha256=/, ''), hmacHex(appSecret, raw));
}
