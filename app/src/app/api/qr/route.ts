/**
 * GET /api/qr?for=/f/enquiry — a QR code for something in this product.
 *
 * Only paths on this deployment are encoded, never an arbitrary URL from the query
 * string. An open QR generator on somebody's domain is a phishing tool: the code
 * carries the organisation's trust and points wherever the attacker wrote.
 */
import { requirePermission } from '@/lib/auth/guard';
import { qrSvg } from '@/lib/landing/qr';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  await requirePermission('config.view');
  const url = new URL(req.url);
  const path = url.searchParams.get('for') ?? '';

  // A relative path on this origin, and nothing else.
  if (!path.startsWith('/') || path.startsWith('//')) {
    return new Response('Give a path on this site, such as /f/enquiry.', { status: 400 });
  }

  const base = (process.env.APP_URL ?? url.origin).replace(/\/+$/, '');
  const target = `${base}${path}`;

  let svg: string;
  try {
    svg = qrSvg(target, { dark: '#001F31' });
  } catch {
    return new Response('That address is too long to encode.', { status: 413 });
  }

  return new Response(svg, {
    headers: {
      'content-type': 'image/svg+xml; charset=utf-8',
      // A QR for a fixed path never changes, and it is not sensitive.
      'cache-control': 'public, max-age=86400',
      ...(url.searchParams.get('download') === '1'
        ? { 'content-disposition': `attachment; filename="qr${path.replace(/[^\w]+/g, '-')}.svg"` }
        : {}),
    },
  });
}
