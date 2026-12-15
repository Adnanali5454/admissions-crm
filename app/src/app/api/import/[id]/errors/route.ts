/**
 * GET /api/import/{runId}/errors — the rejected rows, as CSV.
 *
 * This is the whole fix-and-resubmit loop, and the evidence that it is the right
 * design was already in the product we replaced: its own import history contained
 * a file named `error_IVR Response … .csv` — somebody had downloaded the error
 * file, corrected the rows and uploaded it again.
 *
 * So the file has to be re-uploadable, which means it carries the original header
 * and the original cells, with the reason appended as one extra column. Correcting
 * rows and re-running is then the same operation as any other import, and the
 * extra column is simply a header nothing maps to.
 */
import { requirePermission } from '@/lib/auth/guard';
import { pool } from '@/db/client';
import { toCsv } from '@/lib/import/csv';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return new Response('Unknown run.', { status: 404 });

  const p = await requirePermission('lead.bulk');
  const run = (await pool.query(
    `SELECT id, file_name, mapping FROM migration_runs WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId])).rows[0];
  if (!run) return new Response('Unknown run.', { status: 404 });

  const rows = (await pool.query(
    `SELECT line, reason, row FROM migration_errors WHERE run_id=$1 ORDER BY line`, [id])).rows;
  if (!rows.length) return new Response('That run rejected nothing.', { status: 404 });

  /* The original header is not stored on the run — the mapping is — so it is
     reconstructed to the width of the widest rejected row. A header that is one
     column short would shift every value on re-upload, which is exactly the class
     of bug this file exists to let somebody fix. */
  const width = Math.max(...rows.map((r) => ((r.row ?? []) as string[]).length));
  const named = new Map<number, string>();
  for (const [target, idx] of Object.entries((run.mapping ?? {}) as Record<string, string>)) {
    const n = Number(idx);
    if (Number.isInteger(n)) named.set(n, target.startsWith('field:') ? target : target);
  }
  const header = Array.from({ length: width }, (_, i) => named.get(i) ?? `column_${i + 1}`);

  const body = toCsv(
    [...header, 'line', 'why_it_was_rejected'],
    rows.map((r) => {
      const cells = (r.row ?? []) as string[];
      return [...Array.from({ length: width }, (_, i) => cells[i] ?? ''), r.line, r.reason];
    }));

  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Export','Created',$2,$3,'[]'::jsonb,$4)`,
    [p.organizationId, id, p.membershipId, `${rows.length} rejected import rows downloaded`]);

  const base = String(run.file_name ?? 'import').replace(/\.csv$/i, '').replace(/[^\w.-]+/g, '_');
  return new Response(`﻿${body}`, {
    headers: {
      // The BOM above is for Excel, which otherwise mangles any non-ASCII name in
      // the file the moment somebody opens it to fix it.
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="error_${base}.csv"`,
      'cache-control': 'no-store',
    },
  });
}
