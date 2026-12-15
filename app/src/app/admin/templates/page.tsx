import { requirePermission } from '@/lib/auth/guard';
import { updateTemplate } from './actions';
import { Shell } from '@/components/Shell';
import { Card, DataTable, Note, StatusPill } from '@/components/ui';
import { db } from '@/db/client';
import * as s from '@/db/schema';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

async function addTemplate(formData: FormData) {
  'use server';
  const p = await requirePermission('config.manage');
  const channel = String(formData.get('channel'));
  const name = String(formData.get('name') ?? '').trim();
  const body = String(formData.get('body') ?? '').trim();
  const subject = String(formData.get('subject') ?? '').trim() || null;
  const description = String(formData.get('description') ?? '').trim() || null;
  if (!name || !body) {
    redirect(`/admin/templates?channel=${channel}&error=` +
      encodeURIComponent('A template needs a name and a body.'));
  }
  if (!['email', 'sms', 'whatsapp'].includes(channel)) {
    redirect('/admin/templates?error=' + encodeURIComponent('Unknown channel.'));
  }
  const key = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  if (!key) {
    redirect(`/admin/templates?channel=${channel}&error=` +
      encodeURIComponent('That name does not produce a usable key — use some letters or numbers.'));
  }
  const vars = [...body.matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi)].map((m) => ({ name: m[1] }));
  const { db: d } = await import('@/db/client');
  const sch = await import('@/db/schema');
  await d.insert(sch.templates).values({
    organizationId: p.organizationId, channel, key, name, description, subject, body,
    variables: vars as never, approvalStatus: channel === 'whatsapp' ? 'local' : 'approved',
  }).onConflictDoNothing();
  // onConflictDoNothing is silent by design, so the caller has to check: a duplicate
  // name used to reload the page looking exactly like a successful save.
  const { pool: chk } = await import('@/db/client');
  const saved = await chk.query(
    `SELECT 1 FROM templates WHERE organization_id=$1 AND channel=$2 AND key=$3`,
    [p.organizationId, channel, key]);
  if (!saved.rowCount) {
    redirect(`/admin/templates?channel=${channel}&error=` +
      encodeURIComponent('That template could not be saved.'));
  }
  revalidatePath('/admin/templates');
}

export default async function TemplatesPage({ searchParams }: {
  searchParams: Promise<{ channel?: string; error?: string; edit?: string }>;
}) {
  const p = await requirePermission('config.view');
  const sp = await searchParams;
  const rows = await db.select().from(s.templates).where(eq(s.templates.organizationId, p.organizationId));
  const filtered = sp.channel ? rows.filter((r) => r.channel === sp.channel) : rows;
  const editable = p.permissions.has('config.manage');
  const editing = editable ? rows.find((r) => r.id === sp.edit) ?? null : null;

  // The configured values a template may reference. Listing them here is what makes
  // them usable — a variable nobody can discover is a variable nobody types.
  const { listForAdmin } = await import('@/lib/vars/store');
  const configured = editable ? await listForAdmin(p.organizationId) : [];

  return (
    <Shell active="/admin/templates" title="Templates" principal={p}
      subtitle={`${rows.length} across email, SMS and WhatsApp`}>
      {sp.error ? <Note tone="danger">{sp.error}</Note> : null}
      <Note>
        Variables are <strong>named and mapped to fields</strong> — <code>{'{{first_name}}'}</code>,
        not WhatsApp&rsquo;s positional <code>{'{{1}}'}</code>. A template where nobody remembers
        whether <code>{'{{2}}'}</code> is the counsellor or the course is a live mis-send risk.
        SMS carries a DLT registration id, which is mandatory in India.
      </Note>
      {configured.length ? (
        <Note tone="ok">
          <strong>Configured values</strong> you can drop into any template:{' '}
          {configured.map((v, i) => (
            <span key={v.id}>
              {i ? ' · ' : ''}<code>{`{{vars.${v.key}}}`}</code>
              {v.description ? <span className="muted"> — {v.description}</span> : null}
            </span>
          ))}
          . Manage them under <a href="/admin/variables">Variables &amp; Secrets</a>.
        </Note>
      ) : null}
      <div className="views">
        <a href="/admin/templates" className={!sp.channel ? 'on' : ''}>All</a>
        {['email', 'sms', 'whatsapp'].map((c) => (
          <a key={c} href={`/admin/templates?channel=${c}`} className={sp.channel === c ? 'on' : ''}>
            {c} ({rows.filter((r) => r.channel === c).length})
          </a>
        ))}
      </div>
      <DataTable
        rows={filtered} getKey={(r) => r.id} empty="No templates."
        columns={[
          { header: 'Name', cell: (r) => <>{r.name}{r.description ? <div className="muted">{r.description}</div> : null}</> },
          { header: 'Channel', cell: (r) => r.channel },
          { header: 'Key', cell: (r) => <code>{r.key}</code> },
          { header: 'Subject', cell: (r) => r.subject ?? <span className="muted">—</span> },
          { header: 'Variables', cell: (r) => <span className="muted">{(r.variables ?? []).map((v) => v.name).join(', ') || '—'}</span> },
          { header: 'Approval', cell: (r) => <StatusPill status={r.approvalStatus} /> },
          { header: 'DLT', cell: (r) => r.dltTemplateId ? <code>{r.dltTemplateId}</code> : <span className="muted">—</span> },
          { header: 'State', cell: (r) => (r.active ? 'Active' : <span className="muted">Inactive</span>) },
          ...(editable ? [{
            header: '',
            cell: (r: (typeof rows)[number]) => (
              <a className="btn" href={sp.edit === r.id
                ? `/admin/templates${sp.channel ? `?channel=${sp.channel}` : ''}`
                : `/admin/templates?${sp.channel ? `channel=${sp.channel}&` : ''}edit=${r.id}`}>
                {sp.edit === r.id ? 'Close' : 'Edit'}
              </a>
            ),
          }] : []),
        ]}
      />

      {editing ? (
        <Card title={`Edit: ${editing.name}`}
          note="A template's working life is edits, approval and eventual retirement — not just creation.">
          <form action={updateTemplate} className="form">
            <input type="hidden" name="id" value={editing.id} />
            <div className="row">
              <label style={{ flex: 2 }}>Name<input type="text" name="name" defaultValue={editing.name} required /></label>
              <label style={{ flex: 1 }}>Channel<input type="text" value={editing.channel} readOnly disabled /></label>
              <label style={{ flex: 1 }}>Key<span>Immutable</span><input type="text" value={editing.key} readOnly disabled /></label>
            </div>
            <label>Subject<span>Email only</span>
              <input type="text" name="subject" defaultValue={editing.subject ?? ''} /></label>
            <label>Body
              <span>Declared variables: {(editing.variables ?? []).map((v) => v.name).join(', ') || 'none'}</span>
              <textarea name="body" rows={5} defaultValue={editing.body} required /></label>
            <div className="row">
              <label style={{ flex: 1 }}>Approval
                <select name="approvalStatus" defaultValue={editing.approvalStatus}>
                  {['local', 'pending', 'approved', 'rejected'].map((x) => <option key={x} value={x}>{x}</option>)}
                </select>
              </label>
              <label style={{ flex: 1 }}>DLT template id<span>Mandatory for SMS in India</span>
                <input type="text" name="dltTemplateId" defaultValue={editing.dltTemplateId ?? ''} /></label>
              <label className="inline" style={{ alignSelf: 'end' }}>
                <input type="checkbox" name="active" defaultChecked={editing.active} /> Active
              </label>
            </div>
            <div><button className="btn p" type="submit">Save template</button></div>
          </form>
        </Card>
      ) : null}
      <Card title="Add a template">
        <form action={addTemplate} className="form">
          <div className="row">
            <label style={{ flex: 1 }}>Channel
              <select name="channel"><option value="email">email</option><option value="sms">sms</option><option value="whatsapp">whatsapp</option></select>
            </label>
            <label style={{ flex: 2 }}>Name<input type="text" name="name" required /></label>
          </div>
          <label>Internal description<span>Not shown to the applicant</span><input type="text" name="description" /></label>
          <label>Subject<span>Email only</span><input type="text" name="subject" /></label>
          <label>Body<span>Use {'{{field_key}}'} for variables — they are detected automatically</span>
            <textarea name="body" required defaultValue={'Hi {{first_name}}, '} />
          </label>
          <div><button className="btn p" type="submit">Add template</button></div>
        </form>
      </Card>
    </Shell>
  );
}
