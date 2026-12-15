import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { DataTable, Stats, Note, fmtDateTime, StatusPill } from '@/components/ui';
import { pool } from '@/db/client';
import { revalidatePath } from 'next/cache';

export const dynamic = 'force-dynamic';

async function retryJob(formData: FormData) {
  'use server';
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id'));
  const { pool: db } = await import('@/db/client');
  // The id comes from the page, but the page is not the authority — a job belonging
  // to another tenant must not be replayable by anyone who can guess its id.
  await db.query(
    `UPDATE jobs SET state='queued', attempts=0, run_at=now(), last_error=NULL
      WHERE id=$1 AND organization_id=$2`,
    [id, p.organizationId],
  );
  revalidatePath('/admin/jobs');
}

async function enqueueSweep(formData: FormData) {
  'use server';
  const p = await requirePermission('config.manage');
  const kind = String(formData.get('kind'));
  if (!SWEEPS.some((sw) => sw.kind === kind)) return;
  const { pool: db } = await import('@/db/client');
  // Stamped with the caller's organization so the row is attributable and so this
  // page can show it back; the sweep handlers themselves are installation-wide.
  await db.query(
    `INSERT INTO jobs (organization_id, kind, payload, run_at) VALUES ($1,$2,'{}'::jsonb, now())`,
    [p.organizationId, kind],
  );
  revalidatePath('/admin/jobs');
}

/**
 * The sweeps, and what each one actually does.
 *
 * They run on a schedule; these buttons are for the times someone needs one
 * now — a fee chased before a deadline, scores settled before a report is read.
 * The dunning sweep was missing from this screen entirely, so the one sweep with
 * a finance deadline attached to it was the one nobody could trigger.
 */
const SWEEPS: { kind: string; label: string; blurb: string }[] = [
  { kind: 'sweep_followups', label: 'Missed follow-ups',
    blurb: 'Finds follow-ups past their due time and notifies the owner and their team leader.' },
  { kind: 'sweep_sla', label: 'Stage SLA breaches',
    blurb: 'Raises one breach per lead sitting past its stage deadline, re-arming on the next stage change.' },
  { kind: 'sweep_dunning', label: 'Chase unpaid fees',
    blurb: 'Advances the dunning ladder by one rung for every overdue fee that is due another nudge.' },
  { kind: 'decay_scores', label: 'Decay engagement scores',
    blurb: 'Applies the 30-day half-life so a quiet lead stops outranking an active one.' },
];

export default async function JobsPage() {
  // Job payloads carry message bodies, webhook targets and provider references, and the
  // only control here replays a dead one. Reading and retrying are gated together.
  const p = await requirePermission('config.manage');
  // Job payloads carry lead ids, message bodies and webhook targets. Scoped, always.
  const rows = (await pool.query(
    `SELECT * FROM jobs WHERE organization_id=$1 ORDER BY created_at DESC LIMIT 60`,
    [p.organizationId])).rows;
  const agg = (await pool.query(
    `SELECT state::text AS state, count(*)::int AS n FROM jobs
      WHERE organization_id=$1 GROUP BY state`, [p.organizationId])).rows;
  const by = Object.fromEntries(agg.map((r) => [r.state, Number(r.n)]));

  return (
    <Shell active="/admin/jobs" title="Jobs" principal={p}
      subtitle="Background work: automation, sends, sweeps, score decay"
      actions={
        <>
          {SWEEPS.map((sw) => (
            <form action={enqueueSweep} key={sw.kind}>
              <input type="hidden" name="kind" value={sw.kind} />
              <button className="btn" type="submit" title={sw.blurb}>Run: {sw.label}</button>
            </form>
          ))}
        </>
      }>
      <Stats items={[
        { label: 'Queued', value: by.queued ?? 0 },
        { label: 'Running', value: by.running ?? 0 },
        { label: 'Done', value: by.done ?? 0 },
        { label: 'Dead', value: by.dead ?? 0, tone: (by.dead ?? 0) ? 'danger' : undefined },
      ]} />
      <Note>
        Postgres-backed, claimed with <code>FOR UPDATE SKIP LOCKED</code>, so you can run as many
        workers as you like. Failures back off exponentially and land in <code>dead</code> after
        five attempts rather than disappearing.
      </Note>
      <DataTable
        rows={rows} getKey={(r) => r.id} empty="No jobs. Start the worker with npm run worker."
        columns={[
          { header: 'Kind', cell: (r) => <code>{r.kind}</code> },
          { header: 'State', cell: (r) => <StatusPill status={r.state} /> },
          { header: 'Run at', cell: (r) => fmtDateTime(r.run_at) },
          { header: 'Attempts', align: 'right', cell: (r) => `${r.attempts}/${r.max_attempts}` },
          { header: 'Last error', cell: (r) => <span style={{ whiteSpace: 'normal' }} className="muted">{r.last_error ?? '—'}</span> },
          { header: '', cell: (r) => (r.state === 'dead' || r.state === 'failed' ? (
            <form action={retryJob}>
              <input type="hidden" name="id" value={r.id} />
              <button className="btn" type="submit">Retry</button>
            </form>
          ) : null) },
        ]}
      />
    </Shell>
  );
}
