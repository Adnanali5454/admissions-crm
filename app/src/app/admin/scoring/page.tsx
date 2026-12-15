import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { db, pool } from '@/db/client';
import * as s from '@/db/schema';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

async function saveRule(formData: FormData) {
  'use server';
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id'));
  const points = Number(formData.get('points') ?? 0);
  const enabled = formData.get('enabled') === 'on';
  const { pool: d } = await import('@/db/client');
  const before = (await d.query(
    `SELECT points, enabled FROM scoring_rules WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId])).rows[0];
  // No row means the id was not ours. Writing an audit entry anyway would record a
  // change that never happened, which is worse than no audit trail at all.
  if (!before) redirect('/admin/scoring?error=' + encodeURIComponent('That scoring rule does not exist.'));
  // The column is an integer; a 20-digit or fractional value is refused here, not by Postgres.
  if (!Number.isInteger(points) || Math.abs(points) > 1000) {
    redirect('/admin/scoring?error=' + encodeURIComponent('Points must be a whole number between -1000 and 1000.'));
  }
  await d.query(`UPDATE scoring_rules SET points=$2, enabled=$3 WHERE id=$1 AND organization_id=$4`,
    [id, points, enabled, p.organizationId]);
  await d.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Lead Scoring','Updated',$2,$3,$4::jsonb)`,
    [p.organizationId, id, p.membershipId, JSON.stringify([
      { field: 'points', from: before?.points, to: points },
      { field: 'enabled', from: before?.enabled, to: enabled },
    ])],
  );
  revalidatePath('/admin/scoring');
}

export default async function ScoringPage() {
  const p = await requirePermission('config.view');
  const rules = await db.select().from(s.scoringRules)
    .where(eq(s.scoringRules.organizationId, p.organizationId));

  const fitMax = rules.filter((r) => r.enabled && r.dimension === 'fit' && r.points > 0)
    .reduce((n, r) => n + r.points, 0);
  const engMax = rules.filter((r) => r.enabled && r.dimension === 'engagement' && r.points > 0)
    .reduce((n, r) => n + r.points, 0);

  const dist = (await pool.query(
    `SELECT band, count(*)::int AS n FROM lead_scores WHERE organization_id=$1 GROUP BY band`,
    [p.organizationId])).rows;
  const byBand = Object.fromEntries(dist.map((d) => [d.band ?? 'none', Number(d.n)]));

  const byCategory = new Map<string, typeof rules>();
  for (const r of rules) {
    if (!byCategory.has(r.category)) byCategory.set(r.category, []);
    byCategory.get(r.category)!.push(r);
  }

  const maxOf = (list: typeof rules) => list.filter((r) => r.enabled && r.points > 0).reduce((n, r) => n + r.points, 0);
  const enabledCount = rules.filter((r) => r.enabled).length;

  return (
    <Shell active="/admin/scoring" title="Lead Score Settings" principal={p}
      subtitle={`Fit max ${fitMax} · Engagement max ${engMax}`}>
      <div className="panel">
        <div className="adm-score-top">
          <span className="tag green">● Lead scoring is {enabledCount > 0 ? 'on' : 'off'}</span>
          <span className="hash">{enabledCount} of {rules.length} rules enabled</span>
          <span className="tag red">Hot {byBand.hot ?? 0}</span>
          <span className="tag">Warm {byBand.warm ?? 0}</span>
          <span className="tag blue">Cold {byBand.cold ?? 0}</span>
        </div>
        <p className="muted" style={{ fontSize: 12.5, margin: '10px 0 12px' }}>
          Two scores, not one. <strong>Fit</strong> is known at creation and does not decay.
          <strong> Engagement</strong> is behaviour since creation: it decays on a 30-day
          half-life, freezes at a terminal stage, and is bounded — so a long-dead lead cannot
          drift to the top on the strength of attempts nobody answered.
        </p>

        {[...byCategory.entries()].map(([cat, list]) => {
          const configured = list.filter((r) => r.enabled && r.points !== 0).length;
          return (
            <details key={cat} className="adm-acc">
              <summary>
                <span className="adm-acc-title">{cat}</span>
                <span className="hash">max +{maxOf(list)} points</span>
                <span className="adm-acc-count">{configured} out of {list.length} rules configured</span>
                <span className="adm-acc-caret" aria-hidden="true">⌄</span>
              </summary>
              <div className="adm-acc-body">
                {list.map((r) => (
                  <form action={saveRule} key={r.id} className="kvrow" style={{ alignItems: 'center' }}>
                    <input type="hidden" name="id" value={r.id} />
                    <span style={{ flex: 1 }}>
                      {r.label}
                      <span className="tag grey" style={{ marginLeft: 8 }}>{r.dimension}</span>
                      <span className="muted" style={{ marginLeft: 6, fontSize: 12 }}>
                        {r.recurrence === 'first_time_only' ? 'once only' : 'every time'} · {r.support}
                      </span>
                    </span>
                    <span className="inline">
                      <input type="number" name="points" aria-label={`Points for ${r.label}`} defaultValue={r.points} style={{ width: 80 }} />
                      <label className="inline"><input type="checkbox" name="enabled" defaultChecked={r.enabled} /> on</label>
                      <button className="btn" type="submit">Save</button>
                    </span>
                  </form>
                ))}
              </div>
            </details>
          );
        })}
      </div>
    </Shell>
  );
}
