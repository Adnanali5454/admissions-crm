import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { DataTable, Note, fmtDateTime, StatusPill } from '@/components/ui';
import { pool } from '@/db/client';
import { revalidatePath } from 'next/cache';

export const dynamic = 'force-dynamic';

async function undoBulk(formData: FormData) {
  'use server';
  const { requirePermission } = await import('@/lib/auth/guard');
  const p = await requirePermission('lead.bulk');
  const id = String(formData.get('id'));
  const { pool: db } = await import('@/db/client');

  const row = (await db.query(
    `SELECT * FROM bulk_actions WHERE id=$1 AND organization_id=$2`, [id, p.organizationId])).rows[0];
  if (!row || row.undone_at) return;
  // A rollback window: past it, a reversal would undo work people have built on since.
  if (row.reversible_until && new Date(row.reversible_until) < new Date()) return;

  // Undo restores whichever fields the run stored, rather than assuming every run is
  // a reassignment. Each entry carries only what that run changed, so a stage move
  // does not quietly reset an owner and a re-churn does not quietly reset a stage.
  type Entry = {
    leadId: string;
    previousAssigneeId?: string | null;
    previousStageId?: string | null;
    previousSubStageId?: string | null;
    previousStageEnteredAt?: string | null;
    previousIsReenquiry?: boolean;
    /** Custom-field values keyed by field id, as they were before a bulk update. */
    previousData?: Record<string, unknown>;
  };
  for (const entry of (row.undo_data ?? []) as Entry[]) {
    if (!entry.leadId) continue;
    const sets: string[] = [];
    const params: unknown[] = [entry.leadId];
    const set = (col: string, value: unknown) => { params.push(value); sets.push(`${col}=$${params.length}`); };
    if ('previousAssigneeId' in entry) {
      // Through the one ownership path, so the rollback closes a span and names who did it.
      const { changeOwner } = await import('@/lib/leads/ownership');
      await changeOwner({
        organizationId: p.organizationId, leadId: entry.leadId, toMembershipId: entry.previousAssigneeId ?? null,
        actorId: p.membershipId, actorKind: 'user', reason: 'manager_reshuffle',
        note: 'Bulk reassignment rolled back', bulkActionId: id,
      });
    }
    if ('previousStageId' in entry) set('stage_id', entry.previousStageId ?? null);
    if ('previousSubStageId' in entry) set('sub_stage_id', entry.previousSubStageId ?? null);
    if ('previousStageEnteredAt' in entry) set('stage_entered_at', entry.previousStageEnteredAt ?? new Date());
    if ('previousIsReenquiry' in entry) set('is_reenquiry', entry.previousIsReenquiry ?? false);

    // A field update is reversed key by key rather than by restoring the whole
    // document: another process may legitimately have written a different field on
    // the same lead since, and putting back a whole snapshot would silently undo
    // that too.
    if (entry.previousData) {
      for (const [fieldId, previous] of Object.entries(entry.previousData)) {
        if (previous === null || previous === undefined) {
          await db.query(`UPDATE leads SET data = data - $2, updated_at=now() WHERE id=$1`,
            [entry.leadId, fieldId]);
        } else {
          await db.query(
            `UPDATE leads SET data = coalesce(data,'{}'::jsonb) || jsonb_build_object($2::text, $3::jsonb),
                              updated_at=now()
              WHERE id=$1`,
            [entry.leadId, fieldId, JSON.stringify(previous)]);
        }
      }
    }

    if (!sets.length) {
      if (entry.previousData) {
        await db.query(
          `INSERT INTO lead_activities (organization_id, lead_id, type, actor_id, body)
           VALUES ($1,$2,'note_added',$3,$4)`,
          [p.organizationId, entry.leadId, p.membershipId,
            `Bulk action rolled back: ${row.type.replace(/_/g, ' ')}.`]);
      }
      continue;
    }
    await db.query(`UPDATE leads SET ${sets.join(', ')}, updated_at=now() WHERE id=$1`, params);
    // The rollback is itself a fact about the lead, so it goes on the timeline rather
    // than leaving a stage that moved twice with one entry to explain it.
    await db.query(
      `INSERT INTO lead_activities (organization_id, lead_id, type, actor_id, body)
       VALUES ($1,$2,'note_added',$3,$4)`,
      [p.organizationId, entry.leadId, p.membershipId,
        `Bulk action rolled back: ${row.type.replace(/_/g, ' ')}.`],
    );
  }
  await db.query(`UPDATE bulk_actions SET undone_at=now() WHERE id=$1`, [id]);
  await db.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes, reason)
     VALUES ($1,'Bulk Action','Updated',$2,$3,'[]'::jsonb,'rolled back')`,
    [p.organizationId, id, p.membershipId],
  );
  revalidatePath('/bulk-actions');
  revalidatePath('/leads');
}

/**
 * What each run is called in English.
 *
 * The stored type is a database identifier and belongs in the database. Showing
 * `lead_bulk_stage_change` to someone auditing what happened yesterday asks them
 * to translate on the spot, and the whole point of this screen is to be read in
 * a hurry. The raw value stays on the title attribute for anyone who needs it.
 */
const ACTION_LABELS: Record<string, string> = {
  lead_bulk_reassign: 'Reassigned owners',
  lead_bulk_stage_change: 'Changed stage',
  lead_bulk_rechurn: 'Re-churned',
  lead_bulk_message: 'Sent a message',
  lead_bulk_export: 'Exported to CSV',
  lead_bulk_update: 'Updated a field',
  lead_bulk_push: 'Pushed to an integration',
  lead_bulk_meta_capi: 'Reported conversions to Meta',
  lead_bulk_retarget_meta: 'Added to a Meta audience',
  lead_bulk_retarget_google: 'Added to a Google Ads audience',
  lead_bulk_retarget_snapchat: 'Added to a Snapchat audience',
  lead_bulk_ai_call: 'Queued AI agent calls',
  lead_bulk_payment_export: 'Exported payments',
  offer_letter_bulk_download: 'Downloaded offer letters',
  lead_bulk_upload: 'Imported from CSV',
  lead_bulk_upload_dryrun: 'Import dry run',
  raw_lead_promotion: 'Promoted from raw',
  raw_lead_discard: 'Discarded raw leads',
};
const actionLabel = (t: string) => ACTION_LABELS[t] ?? t.replace(/_/g, ' ');

export default async function BulkActionsPage({ searchParams }: {
  searchParams: Promise<{ type?: string }>;
}) {
  const p = await requirePermission('lead.bulk');
  const sp = await searchParams;

  // Everything, then filtered in memory for the tab. The per-action tab list has to
  // show counts for actions that are not the current tab, so a WHERE clause would
  // need a second query anyway — and a hundred rows is not worth two round trips.
  const rows = (await pool.query(
    `SELECT b.*, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS actor
       FROM bulk_actions b
       LEFT JOIN user_org_memberships m ON m.id=b.actor_id
       LEFT JOIN users u ON u.id=m.user_id
      WHERE b.organization_id=$1 ORDER BY b.created_at DESC LIMIT 500`, [p.organizationId])).rows;

  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
  const tab = sp.type && counts.has(sp.type) ? sp.type : null;
  const shown = tab ? rows.filter((r) => r.type === tab) : rows.slice(0, 100);

  const failing = rows.filter((r) => r.status === 'failed' || Number(r.error_count) > 0).length;

  return (
    <Shell active="/bulk-actions" title="Bulk Actions" principal={p}
      subtitle={`${rows.length} runs across ${counts.size} kinds of action`}>
      <Note tone="ok">
        Every bulk run stores the prior values before it changes anything, so a reversible action
        can be put back exactly as it was from this screen. A run that could not capture what it
        was overwriting — a send, for instance — says so rather than offering an undo that would
        not work.
      </Note>
      {failing ? (
        <Note tone="warn">
          <strong>{failing} runs finished with errors.</strong> The error count is per lead, not
          per run: a run that touched four hundred leads and failed on three still shows as
          partial rather than complete, because the three matter.
        </Note>
      ) : null}

      {/* Per-action tabs, as the old product had — it is how somebody auditing a
          specific kind of run finds it without reading a hundred rows. */}
      <div className="views">
        <a href="/bulk-actions" className={!tab ? 'on' : ''}>Everything ({rows.length})</a>
        {[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => (
          <a key={t} href={`/bulk-actions?type=${encodeURIComponent(t)}`}
            className={tab === t ? 'on' : ''}>
            {actionLabel(t)} ({n})
          </a>
        ))}
      </div>

      <DataTable
        rows={shown} getKey={(r) => r.id} empty="No bulk actions have been run."
        columns={[
          { header: 'When', cell: (r) => fmtDateTime(r.created_at) },
          { header: 'Action', cell: (r) => <span title={r.type}>{actionLabel(r.type)}</span> },
          { header: 'By', cell: (r) => r.actor ?? 'system' },
          { header: 'Targets', align: 'right', cell: (r) => r.target_count },
          { header: 'Succeeded', align: 'right', cell: (r) => r.success_count },
          { header: 'Errors', align: 'right', cell: (r) => (Number(r.error_count) ? <span className="danger">{r.error_count}</span> : 0) },
          { header: 'Status', cell: (r) => <StatusPill status={r.status} /> },
          { header: 'Rollback', cell: (r) => {
            if (r.undone_at) return <span className="muted">rolled back {fmtDateTime(r.undone_at)}</span>;
            if (!Array.isArray(r.undo_data) || r.undo_data.length === 0) return <span className="muted">not reversible</span>;
            return (
              <form action={undoBulk}>
                <input type="hidden" name="id" value={r.id} />
                <button className="btn" type="submit">Undo {r.undo_data.length}</button>
              </form>
            );
          } },
        ]}
      />
    </Shell>
  );
}
