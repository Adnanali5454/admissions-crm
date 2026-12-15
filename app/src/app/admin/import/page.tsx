/**
 * CRM data migration.
 *
 * The teardown's verdict on the original was that the fix-and-resubmit loop is the
 * part that matters, and that four things were missing around it: a column mapping
 * that can be saved, a dry run, deduplication rules, and a rollback. All four are
 * here, and the loop they surround is unchanged because it was already right.
 *
 * Dry run is the default. Committing is the tick — the opposite way round from a
 * checkbox somebody has to remember, because the run that writes by default is the
 * run that writes the wrong file to thirty-two thousand records.
 */
import Link from 'next/link';
import { requirePermission } from '@/lib/auth/guard';
import { Shell } from '@/components/Shell';
import { Card, Note, Stats, Empty, Flash, fmtDateTime, relative, StatusPill } from '@/components/ui';
import { pool } from '@/db/client';
import { saveValueMap } from './actions';
import { guessMapping } from '@/lib/import/csv';
import { runMigration, rollbackMigration, savePreset, deletePreset } from './actions';

export const dynamic = 'force-dynamic';

const BASE = '/admin/import';

/** The columns a lead has in its own right; everything else is a custom field. */
const CORE = [
  ['first_name', 'First name'], ['last_name', 'Last name'],
  ['email', 'Email'], ['phone', 'Phone'], ['alternate_phone', 'Alternative phone'],
  ['city', 'City'], ['campaign', 'Campaign'],
  // History from an old system: each is optional, and anything that cannot be translated stops the load.
  ['stage', 'Stage (old system)'], ['sub_stage', 'Sub-stage (old system)'], ['owner', 'Owner / assignee name'],
  ['prev_owner', 'Previous owner'], ['created_at', 'Created at'], ['updated_at', 'Updated at (kept as legacy, never a touch)'],
  ['last_assignment', 'Last assignment date'], ['source', 'Primary source'], ['medium', 'Primary medium'],
  ['channel', 'Primary channel'], ['last_note', 'Last note'], ['score', 'Score (kept as legacy)'],
  ['reenquiry', 'Re-enquiry (true/false)'], ['external_id', 'Old system lead id'], ['platform', 'Platform (ig / fb / local)'],
] as const;

const SAMPLE = [
  'first_name,last_name,email,phone',
  'Asha,Rao,asha.rao@example.com,+919000000001',
  '"Sharma, Bilal",Khan,,+919000000002',
].join('\n');

export default async function ImportPage({ searchParams }: {
  searchParams: Promise<{ ok?: string; error?: string; run?: string; preset?: string; headers?: string; mode?: string }>;
}) {
  const p = await requirePermission('lead.bulk');
  const sp = await searchParams;

  const runs = (await pool.query(
    `SELECT r.*, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS actor,
            j.name AS journey_name
       FROM migration_runs r
       LEFT JOIN user_org_memberships m ON m.id=r.actor_id
       LEFT JOIN users u ON u.id=m.user_id
       LEFT JOIN journeys j ON j.id=r.journey_id
      WHERE r.organization_id=$1 ORDER BY r.created_at DESC LIMIT 25`, [p.organizationId])).rows;

  const presets = (await pool.query(
    `SELECT * FROM migration_presets WHERE organization_id=$1 ORDER BY lower(name)`,
    [p.organizationId])).rows;
  const chosen = presets.find((x) => x.id === sp.preset) ?? null;

  const fields = (await pool.query(
    `SELECT id, key, label FROM fields WHERE organization_id=$1 AND active ORDER BY label`,
    [p.organizationId])).rows as { id: string; key: string; label: string }[];
  const journeys = (await pool.query(
    `SELECT id, key, name FROM journeys WHERE organization_id=$1 ORDER BY name`, [p.organizationId])).rows;
  const stages = (await pool.query(
    `SELECT id, name FROM stages WHERE organization_id=$1 ORDER BY sort_order, name`, [p.organizationId])).rows;
  const groups = (await pool.query(
    `SELECT g.id, concat(c.name, ' · ', src.name) AS name
       FROM channel_groups g
       JOIN channels c ON c.id = g.channel_id
       JOIN sources src ON src.id = g.source_id
      WHERE g.organization_id = $1 AND g.active = true
      ORDER BY c.name, src.name`, [p.organizationId])).rows;
  const members = (await pool.query(
    `SELECT m.id, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS name
       FROM user_org_memberships m JOIN users u ON u.id=m.user_id
      WHERE m.organization_id=$1 AND m.state='active' ORDER BY u.first_name`, [p.organizationId])).rows;

  /* The mapping controls need to know the file's columns, and the file lives in a
     textarea the server has not seen yet. So the headers are pasted once into
     their own box, which is also the only way to build this screen without a
     client component reading the file. */
  const headerLine = sp.headers ?? '';
  const header = headerLine ? headerLine.split(',').map((h) => h.trim()).filter(Boolean) : [];
  const stored = (chosen?.mapping ?? {}) as Record<string, string>;
  const guessed = header.length ? guessMapping(header, fields) : {};
  const mapping = Object.keys(stored).length ? stored : guessed;

  const run = runs.find((r) => r.id === sp.run) ?? null;
  const stageChoices = (await pool.query(
    `SELECT st.id AS sid, st.name AS sname, ss.id AS ssid, ss.name AS ssname FROM stages st
       LEFT JOIN sub_stages ss ON ss.stage_id = st.id WHERE st.organization_id=$1 ORDER BY st.sort_order, ss.sort_order`,
    [p.organizationId])).rows.map((r) => ({ value: `${r.sid}|${r.ssid ?? ''}`, label: r.ssname ? `${r.sname} / ${r.ssname}` : r.sname }));
  const committed = runs.filter((r) => !r.dry_run).length;
  const rejected = runs.reduce((n, r) => n + Number(r.error_count ?? 0), 0);

  const columnPicker = (target: string) => (
    <select name={`map.${target}`} defaultValue={mapping[target] ?? ''}>
      <option value="">— not in the file —</option>
      {header.length
        ? header.map((h, i) => <option key={`${h}-${i}`} value={String(i)}>{h}</option>)
        : Array.from({ length: 12 }, (_, i) => (
            <option key={i} value={String(i)}>column {i + 1}</option>
          ))}
    </select>
  );

  return (
    <Shell active={BASE} principal={p} title="Data migration"
      subtitle={`${committed} committed imports · ${runs.length - committed} dry runs`}>

      <Flash ok={sp.ok} error={sp.error} back={BASE} />

      <Stats items={[
        { label: 'Imports', value: runs.length },
        { label: 'Committed', value: committed },
        { label: 'Rows rejected', value: rejected, tone: rejected ? 'warn' : undefined },
        { label: 'Saved mappings', value: presets.length },
      ]} />

      <Note tone="ok">
        <strong>It dry-runs unless you tick commit.</strong> A dry run reports exactly what
        would be created, matched and rejected, and writes nothing. Rejected rows come back as a
        CSV with the original columns and a reason against each one, so you fix those rows and
        upload the same file again rather than hunting through the original.
      </Note>

      {presets.length ? (
        <Card title="Saved mappings" note="A recurring feed has the same headers every week.">
          <div className="bar" style={{ gap: 8, flexWrap: 'wrap' }}>
            {presets.map((x) => (
              <span key={x.id} className="bar" style={{ gap: 4 }}>
                <Link className={`btn${chosen?.id === x.id ? ' primary' : ''}`}
                  href={`${BASE}?preset=${x.id}${headerLine ? `&headers=${encodeURIComponent(headerLine)}` : ''}`}>
                  {x.name}
                </Link>
                <form action={deletePreset} style={{ display: 'inline' }}>
                  <input type="hidden" name="id" value={x.id} />
                  <button className="btn sm" type="submit" aria-label={`Delete ${x.name}`}>×</button>
                </form>
              </span>
            ))}
            {chosen ? <Link className="btn" href={BASE}>Clear</Link> : null}
          </div>
        </Card>
      ) : null}

      <Card title="Map the columns"
        note="Paste the header row and every picker below fills itself in. Anything it guesses wrong, change here rather than in Excel.">
        <form method="get" action={BASE} className="bar" style={{ gap: 8, flexWrap: 'wrap' }}>
          {chosen ? <input type="hidden" name="preset" value={chosen.id} /> : null}
          <input type="text" name="headers" defaultValue={headerLine} style={{ flex: 1, minWidth: 280 }}
            placeholder="first_name,last_name,email,phone" aria-label="Header row" />
          <button className="btn" type="submit">Read the headers</button>
        </form>
        {header.length ? (
          <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>
            {header.length} columns read.{' '}
            {Object.keys(guessed).length && !Object.keys(stored).length
              ? `${Object.keys(guessed).length} matched automatically — check them below.`
              : null}
          </p>
        ) : null}
      </Card>

      <Card title="Import">
        <form action={runMigration} className="form">
          <label>The file<span>Paste the whole CSV, header row included. Quoted commas are handled.</span>
            <textarea name="csv" rows={10} style={{ minHeight: 160, fontFamily: 'var(--mono, monospace)' }}
              defaultValue={header.length ? '' : SAMPLE} />
          </label>
          <label>What to call this run<span>Shows in the history and names the error file.</span>
            <input type="text" name="fileName" placeholder="Indeed leads 09.09.26.csv" />
          </label>

          <h3 style={{ fontSize: 14, margin: '14px 0 2px' }}>Columns</h3>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {CORE.map(([key, label]) => (
              <label style={{ flex: '1 1 180px' }} key={key}>{label}{columnPicker(key)}</label>
            ))}
          </div>
          {fields.length ? (
            <>
              <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>Custom fields</p>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                {fields.slice(0, 12).map((f) => (
                  <label style={{ flex: '1 1 180px' }} key={f.id}>{f.label}{columnPicker(`field:${f.id}`)}</label>
                ))}
              </div>
            </>
          ) : null}

          <h3 style={{ fontSize: 14, margin: '14px 0 2px' }}>Duplicates</h3>
          <p className="muted" style={{ fontSize: 12, margin: 0 }}>
            The single biggest source of CRM data rot. The same person arriving from three feeds
            becomes three records, and nobody finds out until two counsellors ring them.
          </p>
          <div className="row">
            <label style={{ flex: 1 }}>Match on
              <select name="dedupeOn" defaultValue={String(chosen?.dedupe_on ?? 'phone')}>
                <option value="phone">phone number</option>
                <option value="email">email address</option>
                <option value="both">either phone or email</option>
                <option value="none">do not check — import everything</option>
              </select>
            </label>
            <label style={{ flex: 1 }}>Where it came from
              <select name="sourceSystem" defaultValue="manual_csv">
                <option value="manual_csv">a CSV someone prepared</option>
                <option value="edmission_export">edMission export</option>
                <option value="extraedge_history">ExtraaEdge history</option>
                <option value="other">another system</option>
              </select>
            </label>
            <label style={{ flex: 1 }}>Timestamps in the file are
              <select name="sourceOffset" defaultValue="330">
                <option value="330">IST (UTC+5:30)</option>
                <option value="0">UTC</option>
              </select>
            </label>
            <label style={{ flex: 1 }}>When one matches
              <select name="onDuplicate" defaultValue={String(chosen?.on_duplicate ?? (sp.mode === 'update' ? 'update' : 'skip'))}>
                <option value="skip">leave the existing lead alone</option>
                <option value="update">fill in blanks on the existing lead</option>
                <option value="reenquiry">record it as a re-enquiry</option>
              </select>
            </label>
          </div>
          <p className="muted" style={{ fontSize: 12 }}>
            Filling in blanks never overwrites: a feed is not more authoritative than what a
            counsellor typed after actually speaking to the person.
          </p>

          <h3 style={{ fontSize: 14, margin: '14px 0 2px' }}>Where they land</h3>
          <div className="row">
            <label style={{ flex: 1 }}>Journey
              <select name="journeyId" defaultValue={String(chosen?.journey_id ?? journeys.find((j) => j.key === 'raw')?.id ?? '')}>
                {journeys.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
              </select>
            </label>
            <label style={{ flex: 1 }}>Stage
              <select name="stageId" defaultValue={String(chosen?.stage_id ?? '')}>
                <option value="">— the default stage —</option>
                {stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            <label style={{ flex: 1 }}>Attributed to
              <select name="channelGroupId" defaultValue={String(chosen?.channel_group_id ?? '')}>
                <option value="">— unattributed —</option>
                {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </label>
            <label style={{ flex: 1 }}>Campaign
              <input type="text" name="campaign" defaultValue={String(chosen?.campaign ?? '')} />
            </label>
          </div>
          <div className="row">
            <label style={{ flex: 1 }}>Assign
              <select name="assignMode" defaultValue={String(chosen?.assign_mode ?? 'none')}>
                <option value="none">leave unassigned</option>
                <option value="fixed">all to one person</option>
                <option value="round_robin">round-robin across the team</option>
              </select>
            </label>
            <label style={{ flex: 1 }}>To
              <select name="assignTo" defaultValue={String(chosen?.assign_to ?? '')}>
                <option value="">— nobody —</option>
                {members.map((m) => <option key={m.id} value={m.id}>{m.name ?? 'Unnamed'}</option>)}
              </select>
            </label>
          </div>

          <label className="inline" style={{ marginTop: 8 }}>
            <input type="checkbox" name="commit" />
            <span><strong>Commit</strong> — write the leads. Leave it off to dry-run.</span>
          </label>

          <div className="formacts">
            <button className="btn primary" type="submit">Run</button>
          </div>

          <div className="bar" style={{ gap: 6, marginTop: 6 }}>
            <input type="text" name="presetName" placeholder="Save this mapping as…" aria-label="Preset name" />
            <button className="btn" type="submit" formAction={savePreset}>Save mapping</button>
          </div>
        </form>
      </Card>

      {run ? (
        <Card title={`Last run${run.file_name ? `: ${run.file_name}` : ''}`}
          note={run.dry_run ? 'A dry run — nothing was written.' : 'Committed.'}
          actions={Number(run.error_count) > 0
            ? <a className="btn" href={`/api/import/${run.id}/errors`}>Download the rejected rows</a>
            : undefined}>
          <Stats items={[
            { label: 'Rows', value: Number(run.total_rows) },
            { label: run.dry_run ? 'Would create' : 'Created', value: Number(run.created_count), tone: 'ok' },
            { label: run.dry_run ? 'Would match' : 'Updated', value: Number(run.updated_count) },
            { label: 'Rejected', value: Number(run.error_count), tone: Number(run.error_count) ? 'danger' : undefined },
          ]} />
          {Number(run.error_count) > 0 ? (
            <Note tone="warn">
              The download carries the original columns plus the reason for each rejection, so
              you can correct those rows and upload the same file again.
            </Note>
          ) : null}
        </Card>
      ) : null}

      {run?.reconciliation ? (() => {
        const rc = run.reconciliation as {
          rowsInFile: number; accountedFor: number; uniquePhones: number; unreadableDates: number;
          phoneOutcomes: Record<string, number>; flagged: { test: number; jobApplicants: number };
          unmapped: { stage: string[]; owner: string[]; source: string[]; medium: string[] };
          byStage: Record<string, number>; byOwner: Record<string, number>;
        };
        return (
          <Card title="Reconciliation" note="Every row accounted for, every old value mapped or listed. Nothing is dropped silently.">
            <Stats items={[
              { label: 'Rows in file', value: rc.rowsInFile },
              { label: 'Accounted for', value: rc.accountedFor, tone: rc.accountedFor === rc.rowsInFile ? 'ok' : 'danger' },
              { label: 'Unique phones', value: rc.uniquePhones },
              { label: 'Unreadable dates', value: rc.unreadableDates, tone: rc.unreadableDates ? 'warn' : undefined },
              { label: 'Test rows flagged', value: rc.flagged.test },
              { label: 'Job applicants flagged', value: rc.flagged.jobApplicants },
            ]} />
            <p className="muted">Phones: {Object.entries(rc.phoneOutcomes).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join(' · ') || '—'}</p>
            {rc.unmapped.stage.length || rc.unmapped.owner.length ? (
              <Note tone="warn">
                The load cannot be committed until these are mapped. Nothing is guessed.
              </Note>
            ) : null}
            {rc.unmapped.stage.map((st) => (
              <form key={`s-${st}`} action={saveValueMap} className="inline" style={{ margin: '6px 0' }}>
                <input type="hidden" name="kind" value="stage" /><input type="hidden" name="from" value={st.includes(' / ') ? st.replace(' / ', '|') : `${st}|`} />
                <b>Stage “{st}” →</b>
                <select name="to" required defaultValue="">
                  <option value="" disabled>Choose a stage / sub-stage…</option>
                  {stageChoices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                </select>
                <button className="btn sm" type="submit">Save</button>
              </form>
            ))}
            {rc.unmapped.owner.map((o) => (
              <form key={`o-${o}`} action={saveValueMap} className="inline" style={{ margin: '6px 0' }}>
                <input type="hidden" name="kind" value="owner" /><input type="hidden" name="from" value={o} />
                <b>Owner “{o}” →</b>
                <select name="to" required defaultValue="">
                  <option value="" disabled>Choose a user…</option>
                  <option value="__none__">No owner (left, or a system user)</option>
                  {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
                <button className="btn sm" type="submit">Save</button>
              </form>
            ))}
            {Object.keys(rc.byStage).length ? (
              <details><summary>Counts per old stage</summary>
                <ul>{Object.entries(rc.byStage).map(([k, v]) => <li key={k}>{k}: {v}</li>)}</ul></details>
            ) : null}
            {Object.keys(rc.byOwner).length ? (
              <details><summary>Counts per old owner</summary>
                <ul>{Object.entries(rc.byOwner).map(([k, v]) => <li key={k}>{k}: {v}</li>)}</ul></details>
            ) : null}
          </Card>
        );
      })() : null}

      <Card title="History">
        {runs.length === 0 ? (
          <Empty title="Nothing imported yet">
            Paste a file above and dry-run it. The dry run costs nothing and tells you exactly
            what would happen.
          </Empty>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>When</th><th>File</th><th>Mode</th><th>Into</th><th>Rows</th>
                  <th>Created</th><th>Updated</th><th>Rejected</th><th>Status</th><th />
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id} style={{ opacity: r.rolled_back_at ? 0.55 : 1 }}>
                    <td className="muted" title={fmtDateTime(r.created_at)}>{relative(r.created_at)}</td>
                    <td>
                      {r.file_name ?? <span className="muted">unnamed</span>}
                      <div className="muted" style={{ fontSize: 11 }}>
                        {r.actor ?? 'system'} · matched on {r.dedupe_on}, {String(r.on_duplicate).replace('reenquiry', 're-enquiry')}
                      </div>
                    </td>
                    <td>{r.dry_run ? <span className="pill">dry run</span> : <span className="pill ok">committed</span>}</td>
                    <td className="muted">{r.journey_name ?? '—'}</td>
                    <td className="right">{r.total_rows}</td>
                    <td className="right">{r.created_count}</td>
                    <td className="right">{r.updated_count}</td>
                    <td className="right">
                      {Number(r.error_count)
                        ? <a href={`/api/import/${r.id}/errors`} className="danger">{r.error_count}</a>
                        : 0}
                    </td>
                    <td>
                      {r.rolled_back_at
                        ? <span className="pill">rolled back</span>
                        : <StatusPill status={r.status} />}
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {!r.dry_run && !r.rolled_back_at && ((r.created_ids ?? []) as string[]).length ? (
                        <form action={rollbackMigration} style={{ display: 'inline' }}>
                          <input type="hidden" name="id" value={r.id} />
                          <button className="btn" type="submit">
                            Undo {((r.created_ids ?? []) as string[]).length}
                          </button>
                        </form>
                      ) : <span className="muted">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Note>
          An undo removes only the leads that run created, by id, and keeps any that somebody
          has worked since — naming them. An undo that quietly deletes a counsellor&rsquo;s
          afternoon is worse than no undo at all.
        </Note>
      </Card>
    </Shell>
  );
}
