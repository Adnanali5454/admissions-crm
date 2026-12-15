import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Empty } from '@/components/ui';
import { db, pool } from '@/db/client';
import * as s from '@/db/schema';
import { asc, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

async function addNode(formData: FormData) {
  'use server';
  const p = await requirePermission('config.manage');
  const name = String(formData.get('name') ?? '').trim();
  const code = String(formData.get('code') ?? '').trim() || null;
  const parentId = String(formData.get('parentId') ?? '') || null;
  const levelOrdinal = Number(formData.get('levelOrdinal') ?? 1);
  if (!name) redirect('/admin/taxonomy?error=' + encodeURIComponent('A node needs a name.'));
  if (parentId) {
    const { pool: chk } = await import('@/db/client');
    const ok = await chk.query(`SELECT 1 FROM taxonomy_nodes WHERE id=$1 AND organization_id=$2`,
      [parentId, p.organizationId]);
    if (!ok.rowCount) {
      redirect('/admin/taxonomy?error=' + encodeURIComponent('That parent node is not in this organization.'));
    }
  }
  const { db: d } = await import('@/db/client');
  const sch = await import('@/db/schema');
  await d.insert(sch.taxonomyNodes).values({
    organizationId: p.organizationId, name, code, parentId, levelOrdinal, sortOrder: 99,
  });
  await d.insert(sch.auditLog).values({
    organizationId: p.organizationId, category: 'Hierarchy', action: 'Created',
    actorId: p.membershipId, changes: [{ field: 'name', from: null, to: name }] as never,
  });
  revalidatePath('/admin/taxonomy');
}

async function toggleNode(formData: FormData) {
  'use server';
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id'));
  const { pool: d } = await import('@/db/client');
  await d.query(`UPDATE taxonomy_nodes SET active = NOT active WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId]);
  revalidatePath('/admin/taxonomy');
}

export default async function TaxonomyPage() {
  const p = await requirePermission('config.view');
  const levels = await db.select().from(s.taxonomyLevels)
    .where(eq(s.taxonomyLevels.organizationId, p.organizationId)).orderBy(asc(s.taxonomyLevels.ordinal));
  const nodes = await db.select().from(s.taxonomyNodes)
    .where(eq(s.taxonomyNodes.organizationId, p.organizationId)).orderBy(asc(s.taxonomyNodes.sortOrder));
  const leadCount = Number((await pool.query(
    `SELECT count(*)::int AS n FROM leads WHERE organization_id=$1`, [p.organizationId])).rows[0].n);

  const roots = nodes.filter((n) => n.levelOrdinal === 1);
  const childrenOf = (id: string) => nodes.filter((n) => n.parentId === id);

  return (
    <Shell active="/admin/taxonomy" title="Taxonomy" principal={p}
      subtitle={`${levels.length} levels · ${nodes.length} nodes`}>
      <Note tone="ok">
        Levels can still be <strong>appended</strong> even with {leadCount.toLocaleString()} leads in
        the system — adding a deeper level is safe, because existing leads simply keep pointing at
        the level they already reference. Only removing or reordering levels is destructive, and
        only that is blocked — so the catalogue can keep growing after the first lead arrives.
      </Note>

      <Card title="Levels">
        {levels.map((l) => (
          <div className="kvrow" key={l.id}>
            <span><strong>L{l.ordinal}</strong> {l.name}</span>
            <span className="muted">{nodes.filter((n) => n.levelOrdinal === l.ordinal).length} nodes</span>
          </div>
        ))}
      </Card>

      <Card title="Catalogue">
        {roots.length === 0 ? <Empty>No nodes yet.</Empty> : roots.map((r) => (
          <details key={r.id} open>
            <summary>
              {r.name} {r.code ? <code>{r.code}</code> : null}
              <span className="muted"> · {childrenOf(r.id).length} {levels[1]?.name ?? 'children'}</span>
              {!r.active ? <span className="pill" style={{ marginLeft: 6 }}>inactive</span> : null}
            </summary>
            <div style={{ paddingLeft: 16 }}>
              {childrenOf(r.id).map((c) => (
                <div className="kvrow" key={c.id}>
                  <span>{c.name} {c.code ? <code>{c.code}</code> : null}
                    {!c.active ? <span className="pill" style={{ marginLeft: 6 }}>inactive</span> : null}</span>
                  <form action={toggleNode}>
                    <input type="hidden" name="id" value={c.id} />
                    <button className="btn" type="submit">{c.active ? 'Deactivate' : 'Reactivate'}</button>
                  </form>
                </div>
              ))}
            </div>
          </details>
        ))}
      </Card>

      <Card title="Add a node">
        <form action={addNode} className="form">
          <div className="row">
            <label style={{ flex: 2 }}>Name<input type="text" name="name" required placeholder="e.g. Data Analytics" /></label>
            <label style={{ flex: 1 }}>Code<span>optional</span><input type="text" name="code" /></label>
          </div>
          <label>Level
            <select name="levelOrdinal" defaultValue="2">
              {levels.map((l) => <option key={l.id} value={l.ordinal}>L{l.ordinal} — {l.name}</option>)}
            </select>
          </label>
          <label>Parent<span>Leave blank for a top-level node</span>
            <select name="parentId" defaultValue="">
              <option value="">— none —</option>
              {roots.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
          <div><button className="btn p" type="submit">Add node</button></div>
        </form>
      </Card>
    </Shell>
  );
}
