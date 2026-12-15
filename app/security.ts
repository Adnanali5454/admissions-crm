/**
 * Authorization and tenancy test.
 *
 * The functional suites prove the product works for someone allowed to use it. This
 * one proves it refuses everyone else: a second organization whose records must be
 * invisible and untouchable, and a narrowly-scoped user inside the first who must not
 * be able to reach past their own book by pasting a URL or posting an id.
 *
 * Every check here maps to a defect found in the September 2026 audit. They are
 * written as attacks rather than as features, because that is how they were missed.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const SECRET = process.env.SESSION_SECRET ?? 'smoke-secret';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let pass = 0; const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log(`  ok   ${name}`); }
  else { failures.push(`${name} ${detail}`); console.log(`  FAIL ${name} ${detail}`); }
}
const sign = (id: string) => `${id}.${createHmac('sha256', SECRET).update(id).digest('base64url')}`;

async function sessionFor(userId: string, orgId: string) {
  const sid = randomBytes(24).toString('base64url');
  await pool.query(
    `INSERT INTO sessions (id,user_id,organization_id,expires_at) VALUES ($1,$2,$3, now()+interval '1 hour')`,
    [sid, userId, orgId]);
  return { sid, cookie: `crm_session=${sign(sid)}` };
}

async function main() {
  const orgA = (await pool.query(`SELECT id FROM organizations ORDER BY created_at LIMIT 1`)).rows[0].id;
  const adminA = (await pool.query(
    `SELECT u.id, m.id AS membership FROM users u
       JOIN user_org_memberships m ON m.user_id=u.id
       JOIN roles r ON r.id=m.role_id
      WHERE r.name='Admin' AND m.organization_id=$1 LIMIT 1`, [orgA])).rows[0];
  const a = await sessionFor(adminA.id, orgA);

  /*
   * Sweep anything a previous run left behind before building this one's fixtures.
   *
   * A crashed run used to poison every run after it: the 'Scoped Counsellor' role is
   * unique per organization, so a leftover one made the next run fail at setup with a
   * constraint violation that said nothing about the real cause. A suite that cannot
   * recover from its own interruption is a suite people stop running.
   */
  const stale = (await pool.query(
    `SELECT id FROM organizations WHERE name = 'Rival Institute'`)).rows.map((r) => r.id);
  if (stale.length) {
    // Every table that belongs to an organization, emptied in whatever order the
    // foreign keys permit. Working it out from the catalogue rather than hard-coding a
    // list means a table added later is swept too, instead of quietly turning into the
    // next "constraint violation at setup" nobody can explain.
    const owned = (await pool.query(
      `SELECT table_name FROM information_schema.columns
        WHERE table_schema='public' AND column_name='organization_id'`)).rows.map((r) => r.table_name);
    let left = [...owned];
    for (let pass = 0; pass < owned.length + 1 && left.length; pass++) {
      const still: string[] = [];
      for (const t of left) {
        try { await pool.query(`DELETE FROM ${t} WHERE organization_id = ANY($1::uuid[])`, [stale]); }
        catch { still.push(t); }        // a child still points at these rows; next pass
      }
      if (still.length === left.length) break;   // no progress: stop rather than spin
      left = still;
    }
    await pool.query(`DELETE FROM users WHERE email LIKE 'rival-%@example.com'`);
    await pool.query(`DELETE FROM organizations WHERE id = ANY($1::uuid[])`, [stale]);
  }
  await pool.query(
    `DELETE FROM role_permissions WHERE role_id IN
       (SELECT id FROM roles WHERE name LIKE 'Scoped Counsellor%')`);
  await pool.query(
    `DELETE FROM user_org_memberships WHERE role_id IN
       (SELECT id FROM roles WHERE name LIKE 'Scoped Counsellor%')`);
  await pool.query(`DELETE FROM roles WHERE name LIKE 'Scoped Counsellor%'`);
  await pool.query(`DELETE FROM users WHERE email LIKE 'scoped-%@example.com'`);

  /* ── build a second organization with one lead and one job ───── */
  const orgB = randomUUID();
  const userB = randomUUID(), memB = randomUUID(), roleB = randomUUID();
  const journeyB = randomUUID(), leadB = randomUUID(), jobB = randomUUID();
  const fupB = randomUUID(), taskB = randomUUID();
  await pool.query(`INSERT INTO organizations (id,name,slug) VALUES ($1,'Rival Institute',$2)`,
    [orgB, 'rival-' + orgB.slice(0, 8)]);
  await pool.query(`INSERT INTO roles (id,organization_id,name) VALUES ($1,$2,'Admin')`, [roleB, orgB]);
  await pool.query(`INSERT INTO users (id,email,first_name) VALUES ($1,$2,'Rival')`,
    [userB, `rival-${orgB.slice(0, 8)}@example.com`]);
  await pool.query(
    `INSERT INTO user_org_memberships (id,user_id,organization_id,role_id,state) VALUES ($1,$2,$3,$4,'active')`,
    [memB, userB, orgB, roleB]);
  await pool.query(`INSERT INTO journeys (id,organization_id,key,name) VALUES ($1,$2,'lead','Lead')`,
    [journeyB, orgB]);
  await pool.query(
    `INSERT INTO leads (id,organization_id,reference,journey_id,first_name,phone,assignee_id)
     VALUES ($1,$2,'RIVAL-1',$3,'Secret',$4,$5)`,
    [leadB, orgB, journeyB, '+910000000999', memB]);
  await pool.query(`INSERT INTO lead_counters (lead_id,organization_id) VALUES ($1,$2)`, [leadB, orgB]);
  await pool.query(
    `INSERT INTO jobs (id,organization_id,kind,payload,state,attempts,last_error)
     VALUES ($1,$2,'send_email','{"secret":"rival campaign"}'::jsonb,'dead',5,'boom')`,
    [jobB, orgB]);
  await pool.query(
    `INSERT INTO followups (id,organization_id,lead_id,assignee_id,due_at,status)
     VALUES ($1,$2,$3,$4, now() + interval '1 day','pending')`, [fupB, orgB, leadB, memB]);
  await pool.query(
    `INSERT INTO tasks (id,organization_id,lead_id,assignee_id,title,status)
     VALUES ($1,$2,$3,$4,'Rival task','open')`, [taskB, orgB, leadB, memB]);

  /* ── a narrowly scoped user inside organization A ────────────── */
  const roleOwn = randomUUID(), userOwn = randomUUID(), memOwn = randomUUID();
  // Named per run: a role name is unique within an organization, and a fixed name
  // means an interrupted run blocks the next one.
  await pool.query(
    `INSERT INTO roles (id,organization_id,name) VALUES ($1,$2,$3)`,
    [roleOwn, orgA, `Scoped Counsellor ${roleOwn.slice(0, 8)}`]);
  for (const perm of ['lead.view', 'lead.edit', 'lead.contact', 'lead.change_stage', 'lead.reassign']) {
    await pool.query(
      `INSERT INTO role_permissions (role_id,permission_id,scope) VALUES ($1,$2,'own')`, [roleOwn, perm]);
  }
  await pool.query(`INSERT INTO users (id,email,first_name) VALUES ($1,$2,'Scoped')`,
    [userOwn, `scoped-${roleOwn.slice(0, 8)}@example.com`]);
  await pool.query(
    `INSERT INTO user_org_memberships (id,user_id,organization_id,role_id,state) VALUES ($1,$2,$3,$4,'active')`,
    [memOwn, userOwn, orgA, roleOwn]);
  const own = await sessionFor(userOwn, orgA);

  // A lead in org A that the scoped user does not own.
  const foreign = (await pool.query(
    `SELECT id FROM leads WHERE organization_id=$1 AND deleted_at IS NULL
       AND (assignee_id IS DISTINCT FROM $2) LIMIT 1`, [orgA, memOwn])).rows[0].id;

  const post = (path: string, cookie: string, fields: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    return fetch(BASE + path, { method: 'POST', headers: { cookie }, body: fd, redirect: 'manual' });
  };
  const actionIds = async (path: string, cookie: string) => {
    const html = await (await fetch(BASE + path, { headers: { cookie } })).text();
    return html.split('<form').slice(1).map((f) => '<form' + f.split('</form>')[0]);
  };

  console.log('\n— tenancy: organization A must not see or touch organization B —');

  const bLeadPage = await fetch(`${BASE}/leads/${leadB}`, { headers: { cookie: a.cookie }, redirect: 'manual' });
  check("another org's lead is not viewable", bLeadPage.status === 404, `status ${bLeadPage.status}`);

  const jobsHtml = await (await fetch(`${BASE}/admin/jobs`, { headers: { cookie: a.cookie } })).text();
  check("another org's jobs are not listed", !jobsHtml.includes('rival campaign'));
  const supportHtml = await (await fetch(`${BASE}/support`, { headers: { cookie: a.cookie } })).text();
  check('system health counts only this org', !supportHtml.includes('rival campaign'));

  // Replay another org's dead job by id.
  const forms = await actionIds('/admin/jobs', a.cookie);
  const retry = forms.find((f) => f.includes('name="id"'));
  if (retry) {
    const aid = retry.match(/\$ACTION_ID_([0-9a-f]+)/)?.[1] ?? '';
    await post('/admin/jobs', a.cookie, { id: jobB, [`$ACTION_ID_${aid}`]: '' });
  }
  const jobStill = (await pool.query(`SELECT state::text AS state FROM jobs WHERE id=$1`, [jobB])).rows[0];
  check("another org's job cannot be replayed", jobStill.state === 'dead', `state is ${jobStill.state}`);

  // Write actions against another org's records.
  const detailForms = await actionIds(`/leads/${foreign}`, a.cookie);
  const findAction = (needle: string) => {
    const f = detailForms.find((x) => x.includes(needle));
    return f?.match(/\$ACTION_ID_([0-9a-f]+)/)?.[1] ?? null;
  };
  const noteAid = findAction('name="body"');
  if (noteAid) {
    await post(`/leads/${foreign}`, a.cookie,
      { leadId: leadB, body: 'injected', [`$ACTION_ID_${noteAid}`]: '' });
  }
  const notes = Number((await pool.query(
    `SELECT count(*)::int AS n FROM lead_activities WHERE lead_id=$1`, [leadB])).rows[0].n);
  check("no note can be written onto another org's lead", notes === 0, `${notes} activities`);

  const assignAid = findAction('name="assigneeId"');
  if (assignAid) {
    await post(`/leads/${foreign}`, a.cookie,
      { leadId: leadB, assigneeId: adminA.membership, [`$ACTION_ID_${assignAid}`]: '' });
  }
  const stillMine = (await pool.query(`SELECT assignee_id FROM leads WHERE id=$1`, [leadB])).rows[0];
  check("another org's lead cannot be reassigned", stillMine.assignee_id === memB);

  const compFupAid = detailForms.find((f) => f.includes('name="id"') && f.includes('Complete'))
    ?.match(/\$ACTION_ID_([0-9a-f]+)/)?.[1] ?? null;
  if (compFupAid) {
    await post(`/leads/${foreign}`, a.cookie,
      { id: fupB, leadId: leadB, [`$ACTION_ID_${compFupAid}`]: '' });
  }
  const fupState = (await pool.query(`SELECT status FROM followups WHERE id=$1`, [fupB])).rows[0].status;
  check("another org's follow-up cannot be completed", fupState === 'pending', fupState);

  const apiB = await (await fetch(`${BASE}/api/leads`, {
    method: 'POST', headers: { cookie: a.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ pageSize: 200 }),
  })).json();
  check('the API never returns another org\'s leads',
    !JSON.stringify(apiB).includes('RIVAL-1'));

  console.log('\n— record scope: "own" must mean own, on every surface —');

  const ownList = await (await fetch(`${BASE}/leads?pageSize=200`, { headers: { cookie: own.cookie } })).text();
  check('the list excludes leads the user does not own', !ownList.includes(foreign));

  const ownDetail = await fetch(`${BASE}/leads/${foreign}`, { headers: { cookie: own.cookie }, redirect: 'manual' });
  check('a lead outside scope cannot be opened by URL', ownDetail.status === 404, `status ${ownDetail.status}`);

  const rawHtml = await (await fetch(`${BASE}/raw-leads`, { headers: { cookie: own.cookie } })).text();
  const rawForeign = (await pool.query(
    `SELECT l.id FROM leads l JOIN journeys j ON j.id=l.journey_id AND j.key='raw'
      WHERE l.organization_id=$1 AND l.assignee_id IS DISTINCT FROM $2 LIMIT 1`,
    [orgA, memOwn])).rows[0];
  check('raw leads respect record scope too', !rawForeign || !rawHtml.includes(rawForeign.id));

  console.log('\n— messaging respects the same boundaries —');

  // The compose panel must be as invisible as the lead it belongs to. A send path is
  // the easiest place for a scope check to be forgotten, because the form is on a page
  // the user was allowed to open in some other tenant's copy of the app.
  const foreignCompose = await fetch(`${BASE}/leads/${foreign}?tab=messages`, {
    headers: { cookie: own.cookie }, redirect: 'manual' });
  check('the compose panel on an out-of-scope lead is a 404, not a form',
    foreignCompose.status === 404, `status ${foreignCompose.status}`);

  const bCompose = await fetch(`${BASE}/leads/${leadB}?tab=messages`, {
    headers: { cookie: a.cookie }, redirect: 'manual' });
  check("another org's lead cannot be composed to", bCompose.status === 404, `status ${bCompose.status}`);

  // Post the send action straight at another organization's lead, with a valid session
  // and a real action id lifted from a page this user may legitimately open.
  const ownLead = (await pool.query(
    `SELECT id FROM leads WHERE organization_id=$1 AND deleted_at IS NULL LIMIT 1`, [orgA])).rows[0].id;
  const composeForms = await actionIds(`/leads/${ownLead}?tab=messages&ch=whatsapp`, a.cookie);
  const sendAid = composeForms.find((f) => f.includes('name="channel"'))
    ?.match(/\$ACTION_ID_([0-9a-f]+)/)?.[1] ?? null;
  const jobsBeforeCross = Number((await pool.query(
    `SELECT count(*)::int AS n FROM jobs WHERE payload->>'leadId' = $1`, [leadB])).rows[0].n);
  if (sendAid) {
    await post(`/leads/${leadB}`, a.cookie, {
      leadId: leadB, channel: 'whatsapp', body: 'cross-tenant probe',
      [`$ACTION_ID_${sendAid}`]: '',
    });
  }
  check("the send action refuses another org's lead even with a valid action id",
    Number((await pool.query(
      `SELECT count(*)::int AS n FROM jobs WHERE payload->>'leadId' = $1`, [leadB])).rows[0].n) === jobsBeforeCross);
  check('and nothing was written to that lead\'s timeline',
    Number((await pool.query(
      `SELECT count(*)::int AS n FROM lead_activities WHERE lead_id=$1 AND body='cross-tenant probe'`,
      [leadB])).rows[0].n) === 0);

  console.log('\n— the public form is public, and nothing more —');

  // The one route a stranger is meant to reach. Everything that would normally come
  // from a session has to come from the form record instead, and nothing the request
  // carries may be trusted.
  const pubForm = (await pool.query(
    `SELECT id, slug FROM public_forms WHERE organization_id=$1 LIMIT 1`, [orgA])).rows[0];
  if (pubForm) {
    const anonPage = await fetch(`${BASE}/f/${pubForm.slug}`, { redirect: 'manual' });
    check('the form renders with no cookie at all', anonPage.status === 200, `status ${anonPage.status}`);
    const anonHtml = await anonPage.text();
    check('and it leaks nothing about the CRM behind it',
      !anonHtml.includes('/leads') && !anonHtml.includes('Dashboard') && !anonHtml.includes('Sign out'));

    // A crafted post naming another organization's channel group must not be able to
    // forge the attribution the marketing numbers are built on.
    const foreignGroup = (await pool.query(
      `SELECT id FROM channel_groups WHERE organization_id = $1 LIMIT 1`, [orgB])).rows[0];
    const before = Number((await pool.query(
      `SELECT count(*)::int AS n FROM form_submissions WHERE form_id=$1`, [pubForm.id])).rows[0].n);
    const aid = anonHtml.match(/\$ACTION_ID_([0-9a-f]+)/)?.[1] ?? null;
    if (aid && foreignGroup) {
      const fd = new FormData();
      fd.set('slug', pubForm.slug);
      fd.set('channelGroupId', foreignGroup.id);      // not a field the action reads
      fd.set('organizationId', orgB);                 // nor this one
      fd.set('v.first_name', 'Injected');
      fd.set('v.phone', '+910000000123');
      fd.set('consent', 'on');
      fd.set(`$ACTION_ID_${aid}`, '');
      await fetch(`${BASE}/f/${pubForm.slug}`, { method: 'POST', body: fd, redirect: 'manual' });
    }
    check('a submission cannot name its own organization or attribution',
      Number((await pool.query(
        `SELECT count(*)::int AS n FROM leads WHERE organization_id = $1 AND phone = '+910000000123'`,
        [orgB])).rows[0].n) === 0);
    const landed = (await pool.query(
      `SELECT organization_id FROM form_submissions WHERE form_id=$1 ORDER BY created_at DESC LIMIT 1`,
      [pubForm.id])).rows[0];
    check('anything it did record belongs to the form\'s own organization',
      !landed || landed.organization_id === orgA);
    await pool.query(
      `DELETE FROM form_submissions WHERE form_id=$1 AND created_at > now() - interval '2 minutes'
         AND id NOT IN (SELECT id FROM form_submissions WHERE form_id=$1 ORDER BY created_at LIMIT $2)`,
      [pubForm.id, before]);
    await pool.query(`DELETE FROM leads WHERE phone = '+910000000123'`);

    // The builder is configuration, and configuration is permissioned.
    const anonBuilder = await fetch(`${BASE}/admin/forms`, { redirect: 'manual' });
    check('the builder behind it is not public',
      anonBuilder.status === 307 || anonBuilder.status === 302, `status ${anonBuilder.status}`);
    const scopedBuilder = await fetch(`${BASE}/admin/forms`, {
      headers: { cookie: own.cookie }, redirect: 'manual' });
    check('nor open to a user without the configuration permission',
      scopedBuilder.status === 307 || scopedBuilder.status === 302, `status ${scopedBuilder.status}`);
  }

  console.log('\n— authoring an automation is permissioned, and scoped —');

  // These rules reassign real leads and message real people. Authoring one is the most
  // consequential thing in the configuration screens, so it is worth proving twice that
  // it is closed to anyone without the permission — and that a rule cannot be pointed
  // at another organization's stage or member by a crafted post.
  const anyAutomation = (await pool.query(
    `SELECT id FROM automations WHERE organization_id=$1 LIMIT 1`, [orgA])).rows[0];
  if (anyAutomation) {
    const scopedEditor = await fetch(`${BASE}/admin/automations?edit=${anyAutomation.id}`, {
      headers: { cookie: own.cookie }, redirect: 'manual' });
    check('the automation builder is closed to a user without the configuration permission',
      scopedEditor.status === 307 || scopedEditor.status === 302, `status ${scopedEditor.status}`);

    const anonEditor = await fetch(`${BASE}/admin/automations?edit=${anyAutomation.id}`,
      { redirect: 'manual' });
    check('and to nobody at all',
      anonEditor.status === 307 || anonEditor.status === 302, `status ${anonEditor.status}`);

    // A rule in another organization must not be editable with a valid session here.
    const foreignAuto = (await pool.query(
      `INSERT INTO automations (organization_id, name, trigger, trigger_config, actions, priority, active)
       VALUES ($1,'Rival rule','lead_created','{}'::jsonb,'[]'::jsonb,100,false) RETURNING id`,
      [orgB])).rows[0];
    const editorForms = await actionIds(`/admin/automations?edit=${anyAutomation.id}`, a.cookie);
    const saveAid = editorForms.find((f) => f.includes('name="trigger"'))
      ?.match(/\$ACTION_ID_([0-9a-f]+)/)?.[1] ?? null;
    if (saveAid) {
      await post('/admin/automations', a.cookie, {
        id: foreignAuto.id, name: 'Taken over', trigger: 'lead_created', priority: '1',
        [`$ACTION_ID_${saveAid}`]: '',
      });
    }
    check("another org's rule cannot be rewritten with a valid session here",
      (await pool.query(`SELECT name FROM automations WHERE id=$1`, [foreignAuto.id])).rows[0].name === 'Rival rule');
    await pool.query(`DELETE FROM automations WHERE id=$1`, [foreignAuto.id]);
  }

  console.log('\n— permission gates —');

  for (const [path, name] of [['/audit', 'the audit log'], ['/admin/jobs', 'the jobs screen'],
    ['/support', 'system health'], ['/bulk-actions', 'bulk action history']] as [string, string][]) {
    const r = await fetch(BASE + path, { headers: { cookie: own.cookie }, redirect: 'manual' });
    check(`${name} is closed to a user without the permission`,
      r.status === 307 || r.status === 302, `status ${r.status}`);
  }

  console.log('\n— input that should be refused, not crash —');

  const badJson = await fetch(`${BASE}/api/leads`, {
    method: 'POST', headers: { cookie: a.cookie, 'content-type': 'application/json' }, body: '{oops' });
  check('malformed JSON is a 400, not a 200', badJson.status === 400, `status ${badJson.status}`);

  const badPage = await fetch(`${BASE}/api/leads`, {
    method: 'POST', headers: { cookie: a.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ page: 'abc' }) });
  check('a non-numeric page is a 400', badPage.status === 400, `status ${badPage.status}`);

  const badDays = await fetch(`${BASE}/api/leads`, {
    method: 'POST', headers: { cookie: a.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ conditions: { any: [{ all: [{ key: 'created_at', op: 'in_last_days', value: 'abc' }] }] } }) });
  check('a non-numeric day count is a 400, not a database error', badDays.status === 400, `status ${badDays.status}`);

  const badUuid = await fetch(`${BASE}/leads/not-a-uuid`, { headers: { cookie: a.cookie }, redirect: 'manual' });
  check('a malformed id is a 404, not a 500', badUuid.status === 404, `status ${badUuid.status}`);

  /* ── clean up everything this test created ───────────────────── */
  await pool.query(`DELETE FROM tasks WHERE id=$1`, [taskB]);
  await pool.query(`DELETE FROM followups WHERE id=$1`, [fupB]);
  await pool.query(`DELETE FROM lead_activities WHERE lead_id=$1`, [leadB]);
  await pool.query(`DELETE FROM lead_counters WHERE lead_id=$1`, [leadB]);
  await pool.query(`DELETE FROM lead_scores WHERE lead_id=$1`, [leadB]);
  await pool.query(`DELETE FROM leads WHERE id=$1`, [leadB]);
  await pool.query(`DELETE FROM jobs WHERE id=$1`, [jobB]);
  await pool.query(`DELETE FROM journeys WHERE id=$1`, [journeyB]);
  await pool.query(`DELETE FROM sessions WHERE organization_id=$1`, [orgB]);
  await pool.query(`DELETE FROM user_org_memberships WHERE id=$1`, [memB]);
  await pool.query(`DELETE FROM users WHERE id=$1`, [userB]);
  await pool.query(`DELETE FROM roles WHERE id=$1`, [roleB]);
  await pool.query(`DELETE FROM organizations WHERE id=$1`, [orgB]);
  await pool.query(`DELETE FROM sessions WHERE id IN ($1,$2)`, [a.sid, own.sid]);
  await pool.query(`DELETE FROM role_permissions WHERE role_id=$1`, [roleOwn]);
  await pool.query(`DELETE FROM user_org_memberships WHERE id=$1`, [memOwn]);
  await pool.query(`DELETE FROM users WHERE id=$1`, [userOwn]);
  await pool.query(`DELETE FROM roles WHERE id=$1`, [roleOwn]);

  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) { console.log('\nFailures:'); failures.forEach((f) => console.log('  - ' + f)); }
  await pool.end();
  process.exit(failures.length ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
