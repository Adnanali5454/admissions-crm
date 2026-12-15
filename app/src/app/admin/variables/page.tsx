/**
 * Variables & Secrets.
 *
 * Every automation and every template eventually needs a value that is neither
 * lead data nor prose: a campus address, a support number, an API token for a
 * webhook step. Without a home, those values get typed into the step itself —
 * where they are copied into every duplicate of the rule, exported with every
 * backup, and visible in every screenshot of the builder. Worse, a credential
 * typed into a step is a credential nobody can rotate, because nobody can find
 * every copy of it.
 *
 * One namespace fixes that. A variable is stored in the clear and may appear in
 * a run log. A secret is encrypted with the same key that protects integration
 * credentials, never comes back to this screen, and is masked wherever it is
 * rendered. Both are referenced the same way: {{vars.KEY}}.
 *
 * The last-used column is the part that earns its keep over time. A value nobody
 * reads looks exactly like a value the whole business depends on, right up until
 * somebody deletes one of them and finds out which it was.
 */
import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Stats, Empty, Flash, fmtDateTime, relative } from '@/components/ui';
import { pool } from '@/db/client';
import { listForAdmin, keyProblem, upsert, remove } from '@/lib/vars/store';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

const BASE = '/admin/variables';

async function saveVariable(formData: FormData) {
  'use server';
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '') || undefined;
  const key = String(formData.get('key') ?? '').trim().toUpperCase();
  const description = String(formData.get('description') ?? '').trim() || null;
  const secret = formData.get('secret') === 'on';
  const value = String(formData.get('value') ?? '');

  const problem = keyProblem(key);
  if (problem) redirect(`${BASE}?error=${encodeURIComponent(problem)}`);
  // A variable with no value is a hole waiting to be found by a lead. A secret
  // being edited is allowed to arrive blank — that means "leave the stored one".
  if (!secret && value === '') {
    redirect(`${BASE}?error=${encodeURIComponent('Give the variable a value, or nothing will resolve.')}`);
  }
  if (secret && !id && value === '') {
    redirect(`${BASE}?error=${encodeURIComponent('A new secret needs a value.')}`);
  }

  const clash = (await pool.query(
    `SELECT id FROM automation_variables WHERE organization_id=$1 AND key=$2 AND id <> $3::uuid`,
    [p.organizationId, key, id ?? '00000000-0000-0000-0000-000000000000'])).rows[0];
  if (clash) redirect(`${BASE}?error=${encodeURIComponent(`${key} already exists.`)}`);

  await upsert(p.organizationId, { id, key, description, secret, value }, p.membershipId);

  // The audit entry records that a secret changed, never what it changed to.
  await pool.query(
    `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
     VALUES ($1,'Variables',$2,NULL,$3,$4::jsonb)`,
    [p.organizationId, id ? 'Updated' : 'Created', p.membershipId,
     JSON.stringify([{ field: 'key', to: key }, { field: 'secret', to: secret }])]);

  revalidatePath(BASE);
  redirect(`${BASE}?ok=${encodeURIComponent(`${key} saved.`)}`);
}

async function deleteVariable(formData: FormData) {
  'use server';
  const p = await requirePermission('config.manage');
  const id = String(formData.get('id') ?? '');
  const key = await remove(p.organizationId, id);
  if (key) {
    await pool.query(
      `INSERT INTO audit_log (organization_id, category, action, entity_id, actor_id, changes)
       VALUES ($1,'Variables','Deleted',NULL,$2,$3::jsonb)`,
      [p.organizationId, p.membershipId, JSON.stringify([{ field: 'key', from: key }])]);
  }
  revalidatePath(BASE);
  redirect(`${BASE}?ok=${encodeURIComponent(key ? `${key} deleted.` : 'Nothing to delete.')}`);
}

export default async function VariablesPage({ searchParams }: {
  searchParams: Promise<{ edit?: string; ok?: string; error?: string }>;
}) {
  const p = await requirePermission('config.manage');
  const sp = await searchParams;
  const rows = await listForAdmin(p.organizationId);
  const editing = sp.edit === 'new' ? 'new' : rows.find((r) => r.id === sp.edit) ?? null;
  const row = typeof editing === 'object' ? editing : null;

  const secrets = rows.filter((r) => r.secret).length;
  const never = rows.filter((r) => !r.lastUsedAt).length;
  const stale = rows.filter((r) => r.secret && r.lastUsedAt
    && Date.now() - r.lastUsedAt.getTime() > 1000 * 60 * 60 * 24 * 90).length;

  return (
    <Shell active={BASE} principal={p} title="Variables & Secrets"
      subtitle="Configuration values every automation and template can reference by name.">

      <Flash ok={sp.ok} error={sp.error} back={BASE} />

      <Stats items={[
        { label: 'Variables', value: rows.length - secrets },
        { label: 'Secrets', value: secrets },
        { label: 'Never used', value: never, tone: never ? 'warn' : undefined },
        { label: 'Secrets unread 90 days', value: stale, tone: stale ? 'warn' : undefined },
      ]} />

      <Note>
        Reference any of these from a message template or an automation action as{' '}
        <code>{'{{vars.KEY}}'}</code>. A <strong>variable</strong> is stored in the clear and may
        appear in a run log. A <strong>secret</strong> is encrypted before it is written, never
        comes back to this screen, and is masked everywhere it is rendered — so to change one you
        replace it, you do not read it. Leaving a secret&rsquo;s value blank when editing keeps the
        stored value.
      </Note>

      <Card title={editing === 'new' ? 'New value' : row ? `Edit ${row.key}` : 'Values'}
        actions={
          editing
            ? <Link className="btn" href={BASE}>Cancel</Link>
            : <Link className="btn primary" href={`${BASE}?edit=new`}>Add a value</Link>
        }
      >
        {editing ? (
          <form action={saveVariable} className="form">
            {row ? <input type="hidden" name="id" value={row.id} /> : null}
            <div className="row">
              <label>Key<span>Upper snake case. This is what you type between the braces.</span>
                <input type="text" name="key" defaultValue={row?.key ?? ''} required
                  pattern="[A-Za-z][A-Za-z0-9_]*" placeholder="SUPPORT_NUMBER" autoComplete="off" />
              </label>
              <label>Treat as a secret<span>Encrypted at rest, masked in logs, never shown again.</span>
                <input type="checkbox" name="secret" defaultChecked={row?.secret ?? false} />
              </label>
            </div>
            <label>Description<span>What it is for, so the next person does not guess.</span>
              <input type="text" name="description" defaultValue={row?.description ?? ''}
                placeholder="Number printed on offer letters" />
            </label>
            <label>Value
              <span>
                {row?.secret
                  ? 'Leave blank to keep the stored secret. Anything typed here replaces it.'
                  : 'Substituted verbatim wherever the key appears.'}
              </span>
              <input type={row?.secret ? 'password' : 'text'} name="value"
                defaultValue={row?.secret ? '' : row?.value ?? ''} autoComplete="off" />
            </label>
            <div className="formacts">
              <button className="btn primary" type="submit">Save</button>
            </div>
          </form>
        ) : rows.length === 0 ? (
          <Empty title="No values yet"
            action={<Link className="btn primary" href={`${BASE}?edit=new`}>Add the first one</Link>}>
            Anything an automation needs that is not lead data belongs here rather than typed
            into the step.
          </Empty>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Key</th><th>Value</th><th>Description</th><th>Last used</th><th>Updated</th><th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <code>{`{{vars.${r.key}}}`}</code>
                    {r.secret ? <span className="pill warn" style={{ marginLeft: 6 }}>secret</span> : null}
                  </td>
                  <td>
                    {r.secret
                      ? <span className="muted">{r.hint ?? '••••'}</span>
                      : <span className="mono">{r.value.length > 48 ? `${r.value.slice(0, 48)}…` : r.value}</span>}
                  </td>
                  <td className="muted">{r.description ?? '—'}</td>
                  <td>
                    {r.lastUsedAt
                      ? <span title={fmtDateTime(r.lastUsedAt)}>{relative(r.lastUsedAt)}</span>
                      : <span className="warn">never</span>}
                  </td>
                  <td className="muted">{fmtDateTime(r.updatedAt)}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <Link className="btn" href={`${BASE}?edit=${r.id}`}>Edit</Link>{' '}
                    <form action={deleteVariable} style={{ display: 'inline' }}>
                      <input type="hidden" name="id" value={r.id} />
                      <button className="btn danger" type="submit">Delete</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </Shell>
  );
}
