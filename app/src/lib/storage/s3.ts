/**
 * S3-compatible object storage, signed by hand.
 *
 * The deployment contract for this product is Node, Postgres and somewhere to
 * put files — no platform SDK anywhere in the tree. Signature Version 4 is a
 * documented HMAC chain, it is sixty lines, and doing it here keeps the promise
 * that this runs unchanged on AWS, Cloudflare R2, Wasabi, Backblaze or a MinIO
 * box in the corner of an office.
 *
 * Two rules the rest of the product depends on.
 *
 * Nothing is ever public. A bucket holds mark sheets and identity documents, so
 * every read is a URL that expires in minutes and is issued only after the
 * caller's permission and record scope have been checked.
 *
 * The object key never contains anything a person chose. Names arrive from
 * uploads, and a name is a place to hide a path traversal, a NUL byte or
 * somebody else's lead id. The key is built from ids the server already trusts
 * plus random bytes; the original name is kept in the database, for display.
 */
import { createHash, createHmac, randomUUID } from 'node:crypto';

export interface S3Config {
  endpoint?: string;      // blank for AWS
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl?: string;
}

/** Read the stored integration into the shape this module wants. */
export function toS3Config(all: Record<string, string>): S3Config | null {
  const region = (all.region ?? '').trim();
  const bucket = (all.bucket ?? '').trim();
  const accessKeyId = (all.access_key_id ?? '').trim();
  const secretAccessKey = (all.secret_access_key ?? '').trim();
  if (!region || !bucket || !accessKeyId || !secretAccessKey) return null;
  return {
    region, bucket, accessKeyId, secretAccessKey,
    endpoint: (all.endpoint ?? '').trim() || undefined,
    publicBaseUrl: (all.public_base_url ?? '').trim() || undefined,
  };
}

const sha256hex = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest();

/** Everything except the unreserved set, and slashes are kept as separators. */
function encodeKey(key: string): string {
  return key.split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

function endpointFor(cfg: S3Config): { host: string; base: string } {
  if (cfg.endpoint) {
    const u = new URL(cfg.endpoint);
    return { host: u.host, base: `${u.protocol}//${u.host}/${cfg.bucket}` };
  }
  const host = `${cfg.bucket}.s3.${cfg.region}.amazonaws.com`;
  return { host, base: `https://${host}` };
}

/**
 * A presigned URL for one object and one method, valid for `expiresIn` seconds.
 *
 * Query-string signing rather than header signing, because the result has to be
 * usable by a browser redirect — a header-signed request cannot be expressed as
 * a link.
 */
export function presign(
  cfg: S3Config, method: 'GET' | 'PUT', key: string,
  opts: { expiresIn?: number; contentType?: string; downloadName?: string } = {},
): string {
  const expiresIn = Math.min(Math.max(opts.expiresIn ?? 300, 30), 3600);
  const { host, base } = endpointFor(cfg);
  const now = new Date();
  const stamp = now.toISOString().replace(/[:-]|\.\d{3}/g, '');   // 20260914T101530Z
  const date = stamp.slice(0, 8);
  const scope = `${date}/${cfg.region}/s3/aws4_request`;

  const q = new Map<string, string>([
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${cfg.accessKeyId}/${scope}`],
    ['X-Amz-Date', stamp],
    ['X-Amz-Expires', String(expiresIn)],
    ['X-Amz-SignedHeaders', 'host'],
  ]);
  // Makes the browser save the file under the name the person uploaded rather
  // than under the opaque key.
  if (method === 'GET' && opts.downloadName) {
    q.set('response-content-disposition',
      `attachment; filename="${opts.downloadName.replace(/["\\\r\n]/g, '_')}"`);
  }

  const canonicalQuery = [...q.entries()]
    .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  const path = cfg.endpoint ? `/${cfg.bucket}/${encodeKey(key)}` : `/${encodeKey(key)}`;
  const canonicalRequest = [
    method, path, canonicalQuery,
    `host:${host}\n`, 'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256hex(canonicalRequest)].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${cfg.secretAccessKey}`, date), cfg.region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(toSign).digest('hex');

  return `${base}/${encodeKey(key)}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/**
 * The key an uploaded file is stored under.
 *
 * Built entirely from ids the server already trusts and a fresh UUID. The
 * extension is taken from the submitted name because a viewer needs it, but it
 * is sanitised to a short alphanumeric run — everything else about the name is
 * kept in the database instead.
 */
export function objectKey(organizationId: string, leadId: string, fileName: string): string {
  const ext = (fileName.match(/\.([A-Za-z0-9]{1,8})$/)?.[1] ?? '').toLowerCase();
  return `orgs/${organizationId}/leads/${leadId}/${randomUUID()}${ext ? `.${ext}` : ''}`;
}

/** Send the bytes. The server does this once, on upload; reads are direct. */
export async function putObject(
  cfg: S3Config, key: string, body: Buffer, contentType: string,
): Promise<void> {
  const url = presign(cfg, 'PUT', key, { expiresIn: 120, contentType });
  const res = await fetch(url, {
    method: 'PUT',
    body: new Uint8Array(body),
    headers: { 'content-type': contentType || 'application/octet-stream' },
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`Object storage refused the upload (${res.status}). ${detail}`);
  }
}
