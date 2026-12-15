import { NextResponse } from 'next/server';
import { currentPrincipal, can } from '@/lib/auth/session';
import { leadInScope } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { credentialsFor } from '@/lib/integrations/store';
import { toS3Config, presign } from '@/lib/storage/s3';

export const dynamic = 'force-dynamic';

/**
 * GET /api/attachments/:id — open one document.
 *
 * The bucket is never public, so this is the only way in, and it is the only
 * place the claim on the attachments tab is actually made true: the caller's
 * permission and record scope are checked, the access is written to
 * `attachment_access_log`, and only then is a link issued that dies in five
 * minutes.
 *
 * The redirect carries the signature, so the URL in the address bar is a
 * credential for exactly one object for exactly that long. That is the point:
 * a document shared by copying the address stops working before the end of the
 * conversation in which it was shared.
 */
export async function GET(
  req: Request, { params }: { params: Promise<{ id: string }> },
) {
  const p = await currentPrincipal();
  if (!p) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  if (!can(p, 'attachment.download')) {
    return NextResponse.json({ error: 'Not permitted' }, { status: 403 });
  }

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const row = (await pool.query(
    `SELECT id, lead_id, file_name, storage_key FROM attachments
      WHERE id=$1 AND organization_id=$2`, [id, p.organizationId])).rows[0];
  // A file belonging to another tenant, and a file this person's record scope
  // does not reach, are the same answer: it is not there.
  if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (row.lead_id && !(await leadInScope(p, row.lead_id as string))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const creds = await credentialsFor(p.organizationId, 'storage_s3');
  const cfg = creds ? toS3Config(creds.all) : null;
  if (!cfg) {
    return NextResponse.json(
      { error: 'Object storage is not connected. An administrator can set it up under Integrations.' },
      { status: 503 });
  }

  // Logged before the link is handed over, so a download that then fails still
  // shows as an attempt. The record of who asked is the part that matters.
  await pool.query(
    `INSERT INTO attachment_access_log (attachment_id, membership_id, ip) VALUES ($1,$2,$3)`,
    [row.id, p.membershipId ?? null,
      req.headers.get('x-forwarded-for')?.split(',')[0].trim()
        ?? req.headers.get('x-real-ip') ?? null]);

  const url = presign(cfg, 'GET', row.storage_key as string, {
    expiresIn: 300, downloadName: row.file_name as string,
  });
  return NextResponse.redirect(url, { status: 302, headers: { 'cache-control': 'no-store' } });
}
