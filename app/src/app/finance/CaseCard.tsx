import { pool } from '@/db/client';
import { Card, fmtDateTime } from '@/components/ui';
import { FINANCE_STATUSES, DROP_REASONS, REFUND_REASONS } from '@/lib/finance/cases';
import { setStatus, addNbfcAttempt, recordDrop, recordRefund, assignFinanceOwner, startCase } from './actions';

/** One lead's finance case: owner, status, lender attempts, drop and refund. */
export async function CaseCard({ leadId, organizationId, canManage }: { leadId: string; organizationId: string; canManage: boolean }) {
  const c = (await pool.query(
    `SELECT f.*, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS owner
       FROM finance_cases f LEFT JOIN user_org_memberships m ON m.id=f.finance_owner_id LEFT JOIN users u ON u.id=m.user_id
      WHERE f.lead_id=$1 AND f.organization_id=$2`, [leadId, organizationId])).rows[0];
  if (!c) {
    return (
      <Card title="Finance case" note="Opened automatically when a registration payment settles. You can also open one by hand.">
        {canManage ? <form action={startCase}><input type="hidden" name="leadId" value={leadId} /><button className="btn p" type="submit">Open a finance case</button></form> : <p className="muted">None.</p>}
      </Card>);
  }
  const finance = (await pool.query(
    `SELECT m.id, concat(u.first_name,' ',coalesce(u.last_name,'')) AS name FROM user_org_memberships m JOIN users u ON u.id=m.user_id JOIN roles r ON r.id=m.role_id
      WHERE m.organization_id=$1 AND m.state='active' AND r.name IN ('Finance','Loan Team','Admin') ORDER BY u.first_name`, [organizationId])).rows;
  const attempts = (c.nbfc_attempts ?? []) as { partner: string; outcome: string; at: string }[];
  return (
    <>
      <Card title="Finance case" note={`Opened ${fmtDateTime(c.registered_at)} · owner ${c.owner ?? 'unassigned'}${c.assigned_at ? ` since ${fmtDateTime(c.assigned_at)}` : ''}`}>
        <p>Status: <b>{String(c.status).replace(/_/g, ' ')}</b>{c.payment_plan ? ` · plan ${String(c.payment_plan).replace(/_/g, ' ')}` : ''}{c.documents_status ? ` · documents ${c.documents_status}` : ''}
          {c.drop_reason ? ` · dropped: ${String(c.drop_reason).replace(/_/g, ' ')}` : ''}{c.refund_reason ? ` · refund: ${String(c.refund_reason).replace(/_/g, ' ')}${c.promise_coded ? ' (sales promise)' : ''}` : ''}</p>
        {canManage ? (
          <form action={setStatus} className="form inline">
            <input type="hidden" name="id" value={c.id} />
            <select name="status" defaultValue={c.status}>{FINANCE_STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}</select>
            <select name="payment_plan" defaultValue=""><option value="">plan…</option><option value="full_pay">full pay</option><option value="nbfc_emi">NBFC EMI</option><option value="other">other</option></select>
            <input name="documents_status" placeholder="Documents (reference only)" />
            <button className="btn p" type="submit">Update</button>
          </form>) : null}
        {canManage ? (
          <form action={assignFinanceOwner} className="form inline" style={{ marginTop: 8 }}>
            <input type="hidden" name="id" value={c.id} />
            <select name="owner" defaultValue={c.finance_owner_id ?? ''}><option value="">— unassigned —</option>{finance.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
            <button className="btn" type="submit">Reassign</button>
          </form>) : null}
      </Card>
      <Card title={`Lender attempts (${attempts.length})`} note="Partner and outcome only — no bank or ID numbers are kept here. Needs consent to share the borrower's data.">
        <ul>{attempts.map((a, i) => <li key={i}>{a.partner} — {a.outcome} <span className="muted">{fmtDateTime(a.at)}</span></li>)}</ul>
        {canManage ? (
          <form action={addNbfcAttempt} className="form inline">
            <input type="hidden" name="id" value={c.id} />
            <input name="partner" placeholder="Lender" required />
            <select name="outcome"><option value="applied">applied</option><option value="approved">approved</option><option value="rejected">rejected</option></select>
            <button className="btn p" type="submit">Record attempt</button>
          </form>) : null}
      </Card>
      {canManage ? (
        <Card title="Drop or refund" note="A drop or refund without a reason is how the old product lost them to monthly spreadsheets.">
          <form action={recordDrop} className="form inline">
            <input type="hidden" name="id" value={c.id} />
            <select name="drop_reason" required defaultValue=""><option value="" disabled>Drop reason…</option>{DROP_REASONS.map((r) => <option key={r} value={r}>{r.replace(/_/g, ' ')}</option>)}</select>
            <button className="btn" type="submit">Record drop</button>
          </form>
          <form action={recordRefund} className="form inline" style={{ marginTop: 8 }}>
            <input type="hidden" name="id" value={c.id} />
            <select name="refund_reason" required defaultValue=""><option value="" disabled>Refund reason…</option>{REFUND_REASONS.map((r) => <option key={r} value={r}>{r.replace(/_/g, ' ')}</option>)}</select>
            <label className="inline"><input type="checkbox" name="promise_coded" /> Tied to a promise a counsellor made</label>
            <button className="btn" type="submit">Record refund</button>
          </form>
        </Card>) : null}
    </>
  );
}
