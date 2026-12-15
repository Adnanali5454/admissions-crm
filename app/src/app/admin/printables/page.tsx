/**
 * Printable File Templates — offer letters, receipts, invoices, ID cards.
 *
 * In the product we replaced this was an admin screen with no preview and no
 * record of what had been issued, reachable from one bulk-menu entry. So the
 * documents a student actually receives — the offer, the receipt — were the one
 * part of the system nobody could check before it went out, and the one part
 * nobody could account for afterwards.
 *
 * Two additions here earn their place. The preview merges against a real lead, so
 * a variable that will not resolve is visible before the letter is printed rather
 * than after it is posted. And every issue is recorded with a copy of what was
 * rendered, so editing a template next term cannot change what a student was sent
 * last term.
 */
import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Stats, Empty, Flash, fmtDateTime, relative } from '@/components/ui';
import { pool } from '@/db/client';
import { savePrintable, retirePrintable } from './actions';
import { KINDS } from './constants';

export const dynamic = 'force-dynamic';

const BASE = '/admin/printables';

const KIND_LABEL: Record<string, string> = {
  offer_letter: 'Offer letter',
  receipt: 'Fee receipt',
  invoice: 'Invoice',
  id_card: 'ID card',
  custom: 'Other document',
};

const STARTER = `<h1>Offer of Admission</h1>
<p>Dear {{first_name}},</p>
<p>
  We are delighted to offer you a place on <strong>{{course}}</strong> at
  {{org_name}}. Your application reference is <strong>{{reference}}</strong>.
</p>
<p>
  Please confirm your place by paying the admission fee. Your counsellor
  {{counsellor}} will be in touch to help with anything you need.
</p>
<p>Warm regards,<br>Admissions Office, {{org_name}}</p>`;

export default async function PrintablesPage({ searchParams }: {
  searchParams: Promise<{ edit?: string; ok?: string; error?: string }>;
}) {
  const p = await requirePermission('config.manage');
  const sp = await searchParams;

  const rows = (await pool.query(
    `SELECT t.*,
            (SELECT count(*)::int FROM printable_issues i WHERE i.template_id = t.id) AS issued,
            (SELECT max(created_at) FROM printable_issues i WHERE i.template_id = t.id) AS last_issued
       FROM printable_templates t
      WHERE t.organization_id=$1
      ORDER BY t.active DESC, t.kind, t.name`, [p.organizationId])).rows;

  const editing = sp.edit === 'new' ? 'new' : rows.find((r) => r.id === sp.edit) ?? null;
  const row = typeof editing === 'object' ? editing : null;

  // A lead to preview against. Any lead will do — the point is real values rather
  // than a fabricated sample that resolves variables the real data does not have.
  const sample = (await pool.query(
    `SELECT id, reference FROM leads WHERE organization_id=$1 AND deleted_at IS NULL
      ORDER BY created_at DESC LIMIT 1`, [p.organizationId])).rows[0];

  const issued = rows.reduce((n, r) => n + Number(r.issued ?? 0), 0);

  return (
    <Shell active={BASE} principal={p} title="Printable Templates"
      subtitle="The documents a student actually receives"
      actions={editing
        ? <Link className="btn" href={BASE}>Cancel</Link>
        : <Link className="btn primary" href={`${BASE}?edit=new`}>New template</Link>}>

      <Flash ok={sp.ok} error={sp.error} back={BASE} />

      <Stats items={[
        { label: 'Templates', value: rows.length },
        { label: 'In use', value: rows.filter((r) => r.active).length },
        { label: 'Documents issued', value: issued },
        { label: 'Offer letters', value: rows.filter((r) => r.kind === 'offer_letter').length },
      ]} />

      <Note>
        The body is HTML and is merged with the same engine that renders messages, so{' '}
        <code>{'{{first_name}}'}</code> means the same thing on a letterhead as it does in a
        WhatsApp message. Merged values are escaped and the markup is sanitised before it
        reaches a browser, so a lead whose name contains a tag prints as text rather than
        running as script. A variable nothing can supply is reported in the preview instead of
        going out with braces in it.
      </Note>

      {editing ? (
        <Card title={row ? `Edit ${row.name}` : 'New template'}>
          <form action={savePrintable} className="form">
            {row ? <input type="hidden" name="id" value={row.id} /> : null}
            <div className="row">
              <label style={{ flex: 2 }}>Name
                <input type="text" name="name" defaultValue={row?.name ?? ''} required
                  placeholder="Offer of Admission" />
              </label>
              <label style={{ flex: 1 }}>Key<span>Permanent reference for automations.</span>
                <input type="text" name="key" defaultValue={row?.key ?? ''} required
                  pattern="[a-z][a-z0-9_]{0,47}" placeholder="offer_letter" />
              </label>
              <label style={{ flex: 1 }}>Type
                <select name="kind" defaultValue={row?.kind ?? 'offer_letter'}>
                  {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                </select>
              </label>
              <label style={{ flex: 1 }}>Paper
                <select name="pageSize" defaultValue={row?.page_size ?? 'a4'}>
                  <option value="a4">A4</option>
                  <option value="letter">US Letter</option>
                </select>
              </label>
            </div>

            <label>Description<span>Internal note — when this one is the right one to use.</span>
              <input type="text" name="description" defaultValue={row?.description ?? ''} />
            </label>

            <label>Header<span>Optional. Letterhead, logo, address. Repeated on every document.</span>
              <textarea name="header" rows={3} defaultValue={row?.header ?? ''}
                placeholder={'<img src="https://…/logo.png" alt="Logo"> <p>Demo School of Design</p>'} />
            </label>

            <label>Body<span>The document itself.</span>
              <textarea name="body" rows={16} required defaultValue={row?.body ?? STARTER} />
            </label>

            <label>Footer<span>Optional. Signature block, registration number, small print.</span>
              <textarea name="footer" rows={3} defaultValue={row?.footer ?? ''} />
            </label>

            <label className="inline">
              <input type="checkbox" name="active" defaultChecked={row ? row.active : true} />
              <span>In use — offered wherever a document of this type can be produced</span>
            </label>

            <div className="formacts">
              <button className="btn primary" type="submit">Save template</button>
              {row && sample ? (
                <a className="btn" target="_blank" rel="noreferrer"
                  href={`/api/print/${row.id}?lead=${sample.id}`}>
                  Preview against {sample.reference}
                </a>
              ) : null}
            </div>
          </form>
        </Card>
      ) : (
        <Card title="Templates">
          {rows.length === 0 ? (
            <Empty title="No templates yet"
              action={<Link className="btn primary" href={`${BASE}?edit=new`}>Create an offer letter</Link>}>
              An offer letter is the first document worth having here — it is the one a student
              keeps.
            </Empty>
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th><th>Type</th><th>Key</th><th>Issued</th><th>Last issued</th><th>Updated</th><th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} style={{ opacity: r.active ? 1 : 0.55 }}>
                      <td>
                        <strong>{r.name}</strong>
                        {!r.active ? <span className="pill" style={{ marginLeft: 6 }}>retired</span> : null}
                        {r.description ? <div className="muted" style={{ fontSize: 12 }}>{r.description}</div> : null}
                      </td>
                      <td>{KIND_LABEL[r.kind] ?? r.kind}</td>
                      <td className="muted"><code>{r.key}</code></td>
                      <td className="right">{Number(r.issued ?? 0)}</td>
                      <td className="muted">
                        {r.last_issued ? relative(r.last_issued) : <span className="muted">never</span>}
                      </td>
                      <td className="muted">{fmtDateTime(r.updated_at)}</td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <Link className="btn" href={`${BASE}?edit=${r.id}`}>Edit</Link>{' '}
                        {sample ? (
                          <a className="btn" target="_blank" rel="noreferrer"
                            href={`/api/print/${r.id}?lead=${sample.id}`}>Preview</a>
                        ) : null}{' '}
                        <form action={retirePrintable} style={{ display: 'inline' }}>
                          <input type="hidden" name="id" value={r.id} />
                          <button className="btn" type="submit">{r.active ? 'Retire' : 'Restore'}</button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </Shell>
  );
}
