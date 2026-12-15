import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Stats, Note } from '@/components/ui';
import { pool } from '@/db/client';


export async function SupportView(base: string) {
  const p = await requirePermission('config.view');
  const jobs = (await pool.query(
    `SELECT state::text AS state, count(*)::int AS n FROM jobs
      WHERE organization_id=$1 GROUP BY state`, [p.organizationId])).rows;
  const byState = Object.fromEntries(jobs.map((j) => [j.state, Number(j.n)]));
  const dead = byState.dead ?? 0;
  const stuck = Number((await pool.query(
    `SELECT count(*)::int AS n FROM jobs
      WHERE organization_id=$1 AND state='queued' AND run_at < now() - interval '5 minutes'`,
    [p.organizationId])).rows[0].n);

  return (
    <Shell active={base} title="Support & System Health" principal={p}
      subtitle="This CRM is ours, so support means our own operational health">
      <Stats items={[
        { label: 'Jobs queued', value: byState.queued ?? 0 },
        { label: 'Running', value: byState.running ?? 0 },
        { label: 'Dead letters', value: dead, tone: dead ? 'danger' : undefined },
        { label: 'Stuck over 5 min', value: stuck, tone: stuck ? 'warn' : undefined },
      ]} />
      {dead > 0 ? (
        <Note tone="danger">
          {dead} jobs exhausted their retries and are in the dead-letter state. Nothing is dropped
          silently: open the Jobs screen to read the error and replay them.
        </Note>
      ) : null}
      <Card title="Runbook" note="What to check, in order, when something looks wrong.">
        <div className="kvrow"><span>Web is up</span><code>GET /login returns 200</code></div>
        <div className="kvrow"><span>Database reachable</span><code>SELECT 1</code></div>
        <div className="kvrow"><span>Worker alive</span><code>queued jobs older than 5 minutes stays near zero</code></div>
        <div className="kvrow"><span>Nothing lost</span><code>jobs in state dead equals zero</code></div>
        <div className="kvrow"><span>Follow-ups sweeping</span><code>sweep_followups ran in the last hour</code></div>
        <div className="kvrow"><span>Scores decaying</span><code>decay_scores ran in the last day</code></div>
      </Card>
      <Card title="Escalation">
        <p className="muted" style={{ margin: 0 }}>
          Issues go to whoever owns this codebase. The Jobs screen and the Audit Log are the two
          places that will tell you what actually happened.
        </p>
      </Card>
    </Shell>
  );
}
