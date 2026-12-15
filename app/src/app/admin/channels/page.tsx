import { requirePermission } from '@/lib/auth/guard';
import { addAttributionTerm, toggleAttributionTerm } from './actions';
import { Shell } from '@/components/Shell';
import { Card, DataTable, Note, Chip } from '@/components/ui';
import { db, pool } from '@/db/client';
import * as s from '@/db/schema';
import { eq, or, isNull } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

async function addGroup(formData: FormData) {
  'use server';
  const p = await requirePermission('config.manage');
  const channelId = String(formData.get('channelId'));
  const sourceId = String(formData.get('sourceId'));
  const mediumIds = formData.getAll('mediumIds').map(String);
  const allowManual = formData.get('allowManual') === 'on';
  const allowBulkUpload = formData.get('allowBulkUpload') === 'on';
  if (!channelId || !sourceId) {
    redirect('/admin/channels?error=' + encodeURIComponent('Pick both a channel and a source.'));
  }
  // The select options are ours, but the submitted ids are not trustworthy for that
  // reason. A reference must resolve to this organization's row or a global one.
  const { pool: chk } = await import('@/db/client');
  const owns = async (table: 'channels' | 'sources' | 'mediums', ids: string[]) => {
    if (!ids.length) return true;
    const r = await chk.query(
      `SELECT count(*)::int AS n FROM ${table}
        WHERE id = ANY($1::uuid[]) AND (organization_id = $2 OR organization_id IS NULL)`,
      [ids, p.organizationId]);
    return Number(r.rows[0].n) === ids.length;
  };
  if (!(await owns('channels', [channelId])) || !(await owns('sources', [sourceId]))
      || !(await owns('mediums', mediumIds))) {
    redirect('/admin/channels?error=' + encodeURIComponent('That combination references something outside this organization.'));
  }
  const { db: d } = await import('@/db/client');
  const sch = await import('@/db/schema');
  await d.insert(sch.channelGroups).values({
    organizationId: p.organizationId, channelId, sourceId,
    mediumIds: mediumIds as never, allowManual, allowBulkUpload,
  });
  await d.insert(sch.auditLog).values({
    organizationId: p.organizationId, category: 'Channel Group', action: 'Created',
    actorId: p.membershipId, changes: [] as never,
  });
  revalidatePath('/admin/channels');
}

export default async function ChannelsPage({ searchParams }: {
  searchParams: Promise<{ error?: string }>;
}) {
  const p = await requirePermission('config.view');
  const sp = await searchParams;
  const editable = p.permissions.has('config.manage');
  const orgFilter = (t: typeof s.channels) => or(eq(t.organizationId, p.organizationId), isNull(t.organizationId));
  const channels = await db.select().from(s.channels).where(orgFilter(s.channels));
  const sources = await db.select().from(s.sources).where(orgFilter(s.sources as never));
  const mediums = await db.select().from(s.mediums).where(orgFilter(s.mediums as never));

  const groups = (await pool.query(
    `SELECT g.id, g.allow_manual, g.allow_bulk_upload, g.active,
            c.name AS channel, src.name AS source, src.is_publisher,
            (SELECT string_agg(m.name, ', ' ORDER BY m.name) FROM mediums m
              WHERE m.id::text = ANY(SELECT jsonb_array_elements_text(g.medium_ids))) AS mediums,
            (SELECT count(*)::int FROM leads l WHERE l.primary_source_id = g.source_id
               AND l.organization_id = g.organization_id) AS leads
       FROM channel_groups g
       JOIN channels c ON c.id=g.channel_id
       JOIN sources src ON src.id=g.source_id
      WHERE g.organization_id=$1 ORDER BY c.name, src.name`, [p.organizationId])).rows;

  return (
    <Shell active="/admin/channels" title="Attribution" principal={p}
      subtitle={`${channels.length} channels · ${sources.length} sources · ${mediums.length} mediums · ${groups.length} valid combinations`}>
      <Note tone="ok">
        A group is a <strong>valid combination</strong> of channel, source and mediums, and it
        controls how a lead may enter through it. That is what stops someone hand-creating a lead
        attributed to a paid ad campaign. Carried over intact — it is more rigorous than the flat
        UTM pairs most CRMs settle for.
      </Note>

      {sp.error ? <Note tone="danger">{sp.error}</Note> : null}
      <Card title="Valid combinations">
        <DataTable
          rows={groups} getKey={(r) => r.id} empty="No combinations defined."
          columns={[
            { header: 'Channel', cell: (r) => <Chip>{r.channel}</Chip> },
            { header: 'Source', cell: (r) => <>{r.source}{r.is_publisher ? <span className="pill" style={{ marginLeft: 6 }}>publisher</span> : null}</> },
            { header: 'Mediums', cell: (r) => <span style={{ whiteSpace: 'normal' }} className="muted">{r.mediums ?? '—'}</span> },
            { header: 'Manual entry', cell: (r) => (r.allow_manual ? 'allowed' : <span className="muted">blocked</span>) },
            { header: 'Bulk upload', cell: (r) => (r.allow_bulk_upload ? 'allowed' : <span className="muted">blocked</span>) },
            { header: 'Leads', align: 'right', cell: (r) => Number(r.leads).toLocaleString() },
          ]}
        />
      </Card>

      <Card title="Add a combination">
        <form action={addGroup} className="form">
          <div className="row">
            <label style={{ flex: 1 }}>Channel
              <select name="channelId" required>{channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            </label>
            <label style={{ flex: 1 }}>Source
              <select name="sourceId" required>{sources.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            </label>
          </div>
          <fieldset style={{ border: '1px solid var(--line)', borderRadius: 8, padding: 12, margin: 0 }}>
            <legend style={{ fontSize: 12.5, fontWeight: 550, color: 'var(--ink-2)', padding: '0 6px' }}>Mediums</legend>
            <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
              Which mediums this channel and source combination may arrive through.
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 6 }}>
              {mediums.map((m) => (
                <label className="inline" key={m.id}>
                  <input type="checkbox" name="mediumIds" value={m.id} /> <span>{m.name}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="inline">
            <label className="inline"><input type="checkbox" name="allowManual" /> <span>Allow manual lead creation</span></label>
            <label className="inline"><input type="checkbox" name="allowBulkUpload" /> <span>Allow bulk upload</span></label>
          </div>
          <div><button className="btn p" type="submit">Add combination</button></div>
        </form>
      </Card>

      <div className="grid2">
        {([
          ['channels', 'Channels', channels],
          ['sources', 'Sources', sources],
          ['mediums', 'Mediums', mediums],
        ] as [string, string, { id: string; name: string; key?: string; active: boolean; organizationId: string | null }[]][])
          .map(([kind, label, list]) => (
            <Card key={kind} title={`${label} (${list.length})`}>
              {list.map((c) => (
                <div className="kvrow" key={c.id} style={{ opacity: c.active ? 1 : 0.5 }}>
                  <span>{c.name}{c.organizationId === null ? <em className="muted"> · global</em> : null}</span>
                  <div className="inline">
                    {c.key ? <code>{c.key}</code> : null}
                    {editable && c.organizationId !== null ? (
                      <form action={toggleAttributionTerm}>
                        <input type="hidden" name="kind" value={kind} />
                        <input type="hidden" name="id" value={c.id} />
                        <button className="btn" type="submit">{c.active ? 'Retire' : 'Restore'}</button>
                      </form>
                    ) : null}
                  </div>
                </div>
              ))}
              {editable ? (
                <form action={addAttributionTerm} className="bar" style={{ marginTop: 8, marginBottom: 0 }}>
                  <input type="hidden" name="kind" value={kind} />
                  <input type="text" name="name" aria-label={`New ${label.slice(0, -1).toLowerCase()}`}
                    placeholder={`New ${label.slice(0, -1).toLowerCase()}`} required />
                  <button className="btn" type="submit">Add</button>
                </form>
              ) : null}
            </Card>
          ))}
      </div>
    </Shell>
  );
}
