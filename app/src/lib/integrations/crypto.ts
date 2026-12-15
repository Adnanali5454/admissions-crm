/**
 * Secret storage.
 *
 * Credentials pasted into the admin panel are encrypted before they touch the
 * database, so a database dump or a read-replica does not hand anyone a working
 * WhatsApp token. AES-256-GCM: authenticated, so a tampered ciphertext fails to
 * decrypt rather than returning plausible rubbish.
 *
 * The key comes from CREDENTIALS_KEY. If that is unset it is derived from
 * SESSION_SECRET, which keeps a single-secret deployment working — but the two
 * should be separate in production, because rotating the session secret would
 * then also orphan every stored credential.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

const VERSION = 'v1';

function key(): Buffer {
  const material = process.env.CREDENTIALS_KEY ?? process.env.SESSION_SECRET;
  if (!material) {
    throw new Error('CREDENTIALS_KEY (or SESSION_SECRET) must be set before storing credentials.');
  }
  // A fixed salt is acceptable here: the material is already a high-entropy secret,
  // and a per-value salt would have to be stored next to the ciphertext anyway.
  return scryptSync(material, 'admissions-crm-credentials', 32);
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [VERSION, iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}

export function decryptSecret(stored: string): string | null {
  try {
    const [v, ivB64, tagB64, dataB64] = stored.split('.');
    if (v !== VERSION) return null;
    const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(ivB64, 'base64'));
    d.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([d.update(Buffer.from(dataB64, 'base64')), d.final()]).toString('utf8');
  } catch {
    // A key change or a tampered value lands here. Returning null makes the caller
    // treat the integration as unconfigured rather than sending a broken credential.
    return null;
  }
}

/** Last four characters, for showing that something is stored without revealing it. */
export function hint(stored: string): string {
  const plain = decryptSecret(stored);
  if (!plain) return 'stored (unreadable — the encryption key may have changed)';
  if (plain.length <= 4) return '••••';
  return `••••${plain.slice(-4)}`;
}
