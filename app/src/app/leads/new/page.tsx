import { redirect } from 'next/navigation';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note } from '@/components/ui';
import { pool } from '@/db/client';
import { createLead } from './actions';

export const dynamic = 'force-dynamic';

export default async function NewLeadPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const p = await requirePermission('lead.create');
  const sp = await searchParams;

  const groups = (await pool.query(
    `SELECT g.id, c.name AS channel, src.name AS source FROM channel_groups g
       JOIN channels c ON c.id=g.channel_id JOIN sources src ON src.id=g.source_id
      WHERE g.organization_id=$1 AND g.allow_manual = true AND g.active ORDER BY src.name`,
    [p.organizationId])).rows;
  const courses = (await pool.query(
    `SELECT id, name FROM taxonomy_nodes WHERE organization_id=$1 AND level_ordinal=2 AND active ORDER BY name`,
    [p.organizationId])).rows;
  const quickFields = (await pool.query(
    `SELECT label, key, type FROM fields WHERE organization_id=$1 AND active AND contexts ? 'quick_add'
      ORDER BY (sort_order->>'quick_add')::int NULLS LAST`, [p.organizationId])).rows;

  return (
    <Shell active="/leads" title="New lead" principal={p} subtitle="Quick add">
      {sp.error ? <Note tone="danger">{sp.error}</Note> : null}
      <Note>
        Only attribution combinations flagged for manual entry appear below. That is what stops a
        hand-created lead being attributed to a paid ad campaign — the integrity control is on the
        combination, not on policy.
      </Note>
      <Card title="Details" note={`Quick-add surface: ${quickFields.map((f) => f.label).join(', ')}`}>
        <form action={createLead} className="form">
          <div className="row">
            <label style={{ flex: 1 }}>First name<input type="text" name="first_name" required /></label>
            <label style={{ flex: 1 }}>Last name<input type="text" name="last_name" /></label>
          </div>
          <div className="row">
            <label style={{ flex: 1 }}>Phone<span>Required. Used for duplicate detection.</span>
              <input type="tel" name="phone" required placeholder="+91…" /></label>
            <label style={{ flex: 1 }}>Email<input type="email" name="email" /></label>
          </div>
          <label>Attribution<span>Channel → source combinations that allow manual creation</span>
            <select name="groupId" required>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.channel} › {g.source}</option>)}
            </select>
          </label>
          <label>Course of interest
            <select name="courseId"><option value="">— not stated —</option>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label>Date of birth<input type="date" name="date_of_birth" /></label>
          <label>Consent to be contacted
            <select name="consent" defaultValue="none">
              <option value="none">Not obtained yet</option>
              <option value="verbal">Given on a call</option>
              <option value="paper">Given on paper / in person</option>
            </select>
          </label>
          <label className="inline"><input type="checkbox" name="guardian" /> Given by a parent or guardian</label>
          <div><button className="btn p" type="submit">Create lead</button></div>
        </form>
      </Card>
    </Shell>
  );
}
