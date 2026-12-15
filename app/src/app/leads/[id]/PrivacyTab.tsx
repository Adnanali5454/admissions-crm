import { pool } from '@/db/client';
import { Card, DataTable, fmtDateTime } from '@/components/ui';
import { consentState, CONSENT_PURPOSES, CAPTURE_CHANNELS } from '@/lib/consent/ledger';
import { ownershipHistory } from '@/lib/leads/ownership';
import { setConsent, saveDob } from './consent-actions';

/** Consent, age and who has owned this lead — the three things DPDP and a dispute both ask about. */
export async function PrivacyTab({ leadId, organizationId, canEdit }: { leadId: string; organizationId: string; canEdit: boolean }) {
  const lead = (await pool.query(
    `SELECT date_of_birth, is_minor, creation_source, lead_type, is_test, external_ids, legacy
       FROM leads WHERE id=$1 AND organization_id=$2`, [leadId, organizationId])).rows[0];
  const state = await consentState(leadId, organizationId);
  const history = await ownershipHistory(leadId, organizationId);
  const log = (await pool.query(
    `SELECT purpose, status, capture_channel, notice_version, given_by, created_at
       FROM consent_records WHERE lead_id=$1 AND organization_id=$2 ORDER BY created_at DESC LIMIT 30`,
    [leadId, organizationId])).rows;

  return (
    <>
      <Card title="Consent">
        <p className="muted">
          Latest word per purpose. A withdrawal blocks that channel for everyone, including managers.
          {lead?.is_minor ? <strong> Under 18 — no remarketing or conversion sharing without a guardian&apos;s consent.</strong> : null}
        </p>
        <DataTable rows={CONSENT_PURPOSES.map((p) => ({ id: p, purpose: p, ...(state[p] ?? { status: 'none', at: null, channel: '—', notice: '—' }) }))}
          getKey={(r) => r.id} empty="" columns={[
            { header: 'Purpose', cell: (r) => r.purpose.replace(/_/g, ' ') },
            { header: 'Status', cell: (r) => <span className={`pill ${r.status === 'given' ? 'ok' : r.status === 'withdrawn' ? 'danger' : ''}`}>{r.status.replace(/_/g, ' ')}</span> },
            { header: 'Captured via', cell: (r) => r.channel.replace(/_/g, ' ') },
            { header: 'Wording', cell: (r) => r.notice },
            { header: 'When', cell: (r) => (r.at ? fmtDateTime(r.at) : '—') },
            { header: '', cell: (r) => canEdit ? (
              <form action={setConsent} className="inline">
                <input type="hidden" name="leadId" value={leadId} />
                <input type="hidden" name="purpose" value={r.purpose} />
                {r.status === 'given' ? (
                  <button className="btn sm" name="action" value="withdraw" type="submit">Withdraw</button>
                ) : (
                  <>
                    <select name="channel" aria-label="Captured via" defaultValue="call_verbal">
                      {CAPTURE_CHANNELS.map((c) => <option key={c} value={c}>{c.replace(/_/g, ' ')}</option>)}
                    </select>
                    <button className="btn sm" name="action" value="give" type="submit">Record consent</button>
                  </>
                )}
              </form>
            ) : null },
          ]} />
      </Card>

      <Card title="Age">
        <form action={saveDob} className="inline">
          <input type="hidden" name="leadId" value={leadId} />
          <label>Date of birth <input type="date" name="dob" defaultValue={lead?.date_of_birth ?? ''} disabled={!canEdit} /></label>
          {canEdit ? <button className="btn sm" type="submit">Save</button> : null}
          <span className="muted"> {lead?.is_minor ? 'Minor' : lead?.date_of_birth ? 'Adult' : 'Not recorded'}</span>
        </form>
      </Card>

      <Card title={`Owner history (${history.length})`}>
        <DataTable rows={history} getKey={(r) => r.id} empty="No ownership recorded." columns={[
          { header: 'Owner', cell: (r) => r.owner ?? 'Unassigned' },
          { header: 'From', cell: (r) => fmtDateTime(r.from_at) },
          { header: 'To', cell: (r) => (r.to_at ? fmtDateTime(r.to_at) : <span className="pill ok">current</span>) },
          { header: 'Why', cell: (r) => String(r.reason).replace(/_/g, ' ') + (r.note ? ` — ${r.note}` : '') },
          { header: 'By', cell: (r) => r.assigned_by ?? r.assigned_by_kind },
          { header: 'Open follow-ups', align: 'right', cell: (r) => r.open_followups_at_change ?? '—' },
        ]} />
      </Card>

      <Card title="Record">
        <p className="muted">
          Created via <b>{String(lead?.creation_source ?? '').replace(/_/g, ' ')}</b> · type {String(lead?.lead_type ?? '').replace(/_/g, ' ')}
          {lead?.is_test ? ' · test lead' : ''}
          {Object.keys(lead?.external_ids ?? {}).length ? ` · external ids: ${Object.keys(lead.external_ids).join(', ')}` : ''}
        </p>
      </Card>

      <Card title="Consent log">
        <DataTable rows={log.map((r, i) => ({ ...r, id: String(i) }))} getKey={(r) => r.id} empty="Nothing recorded." columns={[
          { header: 'When', cell: (r) => fmtDateTime(r.created_at) },
          { header: 'Purpose', cell: (r) => r.purpose.replace(/_/g, ' ') },
          { header: 'Status', cell: (r) => r.status.replace(/_/g, ' ') },
          { header: 'Via', cell: (r) => r.capture_channel.replace(/_/g, ' ') },
          { header: 'By', cell: (r) => r.given_by },
        ]} />
      </Card>
    </>
  );
}
