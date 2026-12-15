import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Flash, Empty, fmtDateTime } from '@/components/ui';
import { pool } from '@/db/client';
import { scanDuplicates, markDifferent, mergeGroup } from './actions';
import { showPhone, showEmail } from '@/lib/privacy/mask';

export const dynamic = 'force-dynamic';

export default async function DuplicatesPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const p = await requirePermission('duplicate.manage');
  const sp = await searchParams;
  const groups = (await pool.query(
    `SELECT g.id, g.reason, g.created_at FROM duplicate_groups g WHERE g.organization_id=$1 AND g.status='open' ORDER BY g.created_at DESC LIMIT 50`, [p.organizationId])).rows;
  const members = groups.length ? (await pool.query(
    `SELECT dm.group_id, l.id, l.reference, l.first_name, l.last_name, l.email, l.phone, l.alternate_phone, l.created_at, st.name AS stage,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS owner,
            (SELECT count(*)::int FROM lead_activities a WHERE a.lead_id=l.id) AS activities
       FROM duplicate_group_members dm JOIN leads l ON l.id=dm.lead_id AND l.deleted_at IS NULL
       LEFT JOIN stages st ON st.id=l.stage_id LEFT JOIN user_org_memberships m ON m.id=l.assignee_id LEFT JOIN users u ON u.id=m.user_id
      WHERE dm.group_id = ANY($1::uuid[]) ORDER BY l.created_at`, [groups.map((g) => g.id)])).rows : [];
  return (
    <Shell active="/duplicates" title="Duplicate review" principal={p} subtitle="The same person under two records — a human decides, nothing merges itself">
      <Flash ok={sp.ok} error={sp.error} back="/duplicates" />
      <Card title="Scan" note="Finds leads that share an email, or whose alternate number is another lead's phone. New leads are checked as they arrive; this catches the older ones.">
        <form action={scanDuplicates}><button className="btn p" type="submit">Scan for duplicates</button></form>
      </Card>
      {groups.length === 0 ? <Empty title="Nothing to review">No open duplicate groups.</Empty> : groups.map((g) => {
        const ms = members.filter((m) => m.group_id === g.id);
        return (
          <Card key={g.id} title={`Possible duplicate — ${String(g.reason).replace(/_/g, ' ')}`} note={`Flagged ${fmtDateTime(g.created_at)}`}>
            <table><thead><tr><th>Lead</th><th>Contact</th><th>Stage</th><th>Owner</th><th>History</th><th>Keep</th></tr></thead>
              <tbody>
                {ms.map((m) => (
                  <tr key={m.id}>
                    <td><Link href={`/leads/${m.id}`}>{[m.first_name, m.last_name].filter(Boolean).join(' ')}</Link><div className="muted">{m.reference}</div></td>
                    <td>{showPhone(p.permissions, m.phone)}<div className="muted">{showEmail(p.permissions, m.email)}</div>
                      {m.alternate_phone ? <div className="muted">alt {showPhone(p.permissions, m.alternate_phone)}</div> : null}</td>
                    <td>{m.stage ?? '—'}</td><td>{m.owner ?? '—'}</td><td>{m.activities} events</td>
                    <td>{ms.length === 2 ? (
                      <form action={mergeGroup}>
                        <input type="hidden" name="winner" value={m.id} /><input type="hidden" name="loser" value={ms.find((x) => x.id !== m.id)!.id} />
                        <button className="btn sm" type="submit">Keep this one, merge the other in</button>
                      </form>) : <span className="muted">open each lead to decide</span>}</td>
                  </tr>))}
              </tbody></table>
            <form action={markDifferent} style={{ marginTop: 8 }}>
              <input type="hidden" name="id" value={g.id} /><button className="btn" type="submit">These are different people</button>
            </form>
          </Card>);
      })}
      <Note>A merge moves calls, notes, follow-ups, payments, consent and ownership history onto the surviving lead and keeps a pointer on the other. It cannot be done silently: it is in the audit trail with who did it.</Note>
    </Shell>
  );
}
