import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Flash, DataTable, fmtDateTime, StatusPill } from '@/components/ui';
import { pool } from '@/db/client';
import { createWave, sizeWave, runWave, closeWave } from './actions';

export const dynamic = 'force-dynamic';

export default async function ReactivationPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const p = await requirePermission('reactivation.manage');
  const sp = await searchParams;
  const waves = (await pool.query(
    `SELECT w.*, (SELECT count(*)::int FROM reactivation_members m WHERE m.wave_id=w.id) AS members,
            (SELECT count(*)::int FROM reactivation_members m WHERE m.wave_id=w.id AND m.state='released') AS released,
            (SELECT count(*)::int FROM reactivation_members m WHERE m.wave_id=w.id AND m.state='excluded_consent') AS no_consent,
            (SELECT count(*)::int FROM reactivation_members m WHERE m.wave_id=w.id AND m.state='excluded_dnd') AS dnd,
            (SELECT count(*)::int FROM reactivation_members m WHERE m.wave_id=w.id AND m.state='replied') AS replied
       FROM reactivation_waves w WHERE w.organization_id=$1 ORDER BY w.created_at DESC`, [p.organizationId])).rows;
  const stages = (await pool.query(`SELECT id, name FROM stages WHERE organization_id=$1 ORDER BY sort_order`, [p.organizationId])).rows;
  return (
    <Shell active="/reactivation" title="Reactivation waves" principal={p} subtitle="Waking the old pool — only people we may contact, never on the do-not-disturb list">
      <Flash ok={sp.ok} error={sp.error} back="/reactivation" />
      <Note>A wave is sized from a filter, then checked: leads with no consent for reactivation, minors, and numbers on the do-not-disturb register are excluded and counted. Release hands the next batch to the wave's owners with source code RX-&lt;wave&gt;. A wave stops when its kill floor is missed.</Note>
      <Card title="New wave">
        <form action={createWave} className="form">
          <div className="row">
            <label>Code<input name="code" placeholder="RX-OCT" required /></label>
            <label style={{ flex: 2 }}>Name<input name="name" placeholder="October lost-to-job leads" required /></label>
            <label>Batch size<input name="drip_size" type="number" defaultValue={20} min={1} /></label>
          </div>
          <div className="row">
            <label>In stage<select name="stage_id" defaultValue=""><option value="">any closed stage</option>{stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            <label>Untouched for (days)<input name="min_age_days" type="number" defaultValue={90} min={0} /></label>
            <label>Kill if fewer than this fraction reply<input name="kill_floor" type="number" step="0.01" defaultValue={0.03} min={0} /></label>
          </div>
          <div><button className="btn p" type="submit">Create wave</button></div>
        </form>
      </Card>
      <Card title="Waves">
        <DataTable rows={waves} getKey={(w) => w.id} empty="No waves yet." columns={[
          { header: 'Wave', cell: (w) => <><b>{w.code}</b> {w.name}</> }, { header: 'Status', cell: (w) => <StatusPill status={w.status} /> },
          { header: 'Pool', align: 'right', cell: (w) => w.members }, { header: 'No consent', align: 'right', cell: (w) => w.no_consent },
          { header: 'DND', align: 'right', cell: (w) => w.dnd }, { header: 'Released', align: 'right', cell: (w) => w.released }, { header: 'Replied', align: 'right', cell: (w) => w.replied },
          { header: 'Created', cell: (w) => fmtDateTime(w.created_at) },
          { header: '', cell: (w) => (
            <span className="inline">
              {w.status === 'draft' ? <form action={sizeWave}><input type="hidden" name="id" value={w.id} /><button className="btn sm" type="submit">Size &amp; check</button></form> : null}
              {['dnd_scrubbed', 'dripping'].includes(w.status) ? <form action={runWave}><input type="hidden" name="id" value={w.id} /><button className="btn sm p" type="submit">Release next {w.drip_size}</button></form> : null}
              {w.status !== 'closed' ? <form action={closeWave}><input type="hidden" name="id" value={w.id} /><button className="btn sm" type="submit">Close</button></form> : null}
            </span>) },
        ]} />
      </Card>
    </Shell>
  );
}
