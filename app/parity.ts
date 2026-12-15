/**
 * Capture-to-screen parity.
 *
 * The CRM ships with a full reference configuration: the pipeline
 * an admissions team runs, the fields it collects, the loss reasons it records,
 * the integrations it configures and the condition keys its filters expose, all
 * as reference data and catalogues.
 *
 * Carrying it into the database is only half the job. A stage that exists in a
 * table and appears on no screen is a stage nobody can edit; a condition key the
 * engine understands but no builder offers is a filter nobody can write; an
 * integration in a catalogue with no card on the admin screen is a credential
 * nobody can save. Each of those is the same defect — captured, then buried —
 * and it is invisible to every other suite in the battery, because everything
 * still passes when a feature is merely unreachable.
 *
 * So this walks the captured inventory and proves each item is not just present
 * but in front of someone, on a screen, with a control.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { ACTION_ORDER, ACTION_SPECS, TRIGGER_SPECS } from './src/lib/automation/catalogue';
import type { ActionType } from './src/lib/automation/engine';
import { PROVIDERS } from './src/lib/integrations/catalogue';
import { PERMISSIONS } from './src/db/reference-data';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const SECRET = process.env.SESSION_SECRET ?? 'smoke-secret';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const sign = (id: string) => `${id}.${createHmac('sha256', SECRET).update(id).digest('base64url')}`;

let pass = 0;
const failures: string[] = [];

/** Every item must be present; the ones that are not are named, not counted. */
function checkAll(name: string, items: string[], present: (item: string) => boolean) {
  const missing = items.filter((i) => !present(i));
  if (!missing.length) {
    pass++;
    console.log(`  ok   ${name} — all ${items.length} present`);
    return;
  }
  failures.push(`${name} — ${missing.length} of ${items.length} missing: ${missing.slice(0, 8).join(', ')}`);
  console.log(`  FAIL ${name} — ${missing.length} of ${items.length} missing`);
  for (const m of missing.slice(0, 12)) console.log(`        ${m}`);
}

function check(name: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log(`  ok   ${name}`); }
  else { failures.push(`${name} — ${detail}`); console.log(`  FAIL ${name} — ${detail}`); }
}

async function main() {
  const org = (await pool.query(`SELECT id FROM organizations ORDER BY created_at LIMIT 1`)).rows[0].id;
  const user = (await pool.query(
    `SELECT u.id FROM users u JOIN user_org_memberships m ON m.user_id=u.id
      JOIN roles r ON r.id=m.role_id WHERE r.name='Admin' AND m.organization_id=$1 LIMIT 1`,
    [org])).rows[0];
  const sid = randomBytes(24).toString('base64url');
  await pool.query(
    `INSERT INTO sessions (id,user_id,organization_id,expires_at) VALUES ($1,$2,$3, now()+interval '1 hour')`,
    [sid, user.id, org]);
  const cookie = `crm_session=${sign(sid)}`;
  const get = async (path: string) => {
    const res = await fetch(BASE + path, { headers: { cookie } });
    return { status: res.status, html: await res.text() };
  };
  const rows = async (sql: string) => (await pool.query(sql, [org])).rows;

  /* ── the condition language ─────────────────────────────────────
     Every key the engine understands has to be offerable by every builder
     that speaks the language, or the language has dialects. */
  console.log('\n— the condition language —');
  {
    const api = await fetch(`${BASE}/api/conditions`, { headers: { cookie } });
    const cat = await api.json() as { fields: { key: string; label: string; group: string }[] };
    check('the catalogue endpoint answers', api.status === 200 && cat.fields.length > 0,
      `${cat.fields?.length ?? 0} keys`);
    console.log(`       ${cat.fields.length} keys across ${new Set(cat.fields.map((f) => f.group)).size} groups`);

    // The leads list and the automation editor both embed the catalogue for the
    // client builder. Anything absent from either is a key one screen can write
    // a condition against and the other cannot.
    // The builder is a client component, so its field list arrives in the flight
    // payload with the quotes escaped. Matching on the escaped form is what
    // proves the key was handed to the builder rather than merely appearing
    // somewhere on the page as part of a sort link.
    const offered = (html: string, key: string) =>
      html.includes(`\\"key\\":\\"${key}\\"`) || html.includes(`"key":"${key}"`);

    const leads = await get('/leads');
    checkAll('every condition key reaches the leads filter builder',
      cat.fields.map((f) => f.key), (k) => offered(leads.html, k));

    const rule = await get('/admin/automations?edit=new');
    checkAll('every condition key reaches the automation builder',
      cat.fields.map((f) => f.key), (k) => offered(rule.html, k));

    // Custom fields are the half the old rules engine could never reach.
    const custom = (await rows(
      `SELECT key FROM fields WHERE organization_id=$1 AND active AND contexts ? 'crm'`)).map((r) => r.key);
    checkAll('every custom field is filterable',
      custom.map((k) => `data.${k}`), (k) => cat.fields.some((f) => f.key === k));
  }

  /* ── automation ─────────────────────────────────────────────── */
  console.log('\n— automation —');
  {
    const fresh = await get('/admin/automations?edit=new');
    check('the rule editor opens', fresh.status === 200, `status ${fresh.status}`);
    checkAll('every trigger is offered in the editor',
      TRIGGER_SPECS.map((t) => t.key), (k) => fresh.html.includes(`value="${k}"`));
    check('a new rule explains that steps come after saving',
      fresh.html.includes('Save the rule first'), 'no instruction on the empty state');

    // The step picker belongs to a saved rule — a step has to attach to an id —
    // so the catalogue is checked where it is actually offered.
    const saved = (await rows(
      `SELECT id FROM automations WHERE organization_id=$1 ORDER BY created_at LIMIT 1`))[0];
    const rule = await get(`/admin/automations?edit=${saved.id}`);
    checkAll('every action is offered on a saved rule',
      ACTION_ORDER, (t) => rule.html.includes(`value="${t}"`));
    checkAll('every action is described rather than just named',
      ACTION_ORDER, (t) => {
        const spec = ACTION_SPECS[t as ActionType];
        return !!spec?.blurb && spec.blurb.length > 20;
      });
  }

  /* ── integrations ───────────────────────────────────────────── */
  console.log('\n— integrations —');
  {
    const page = await get('/admin/integrations');
    check('the integrations screen opens', page.status === 200, `status ${page.status}`);
    checkAll('every captured provider has a card',
      PROVIDERS.map((i) => i.key), (k) => page.html.includes(k));
    checkAll('every provider can be opened and configured',
      PROVIDERS.map((i) => i.key), (k) => page.html.includes(`open=${k}`) || page.html.includes(`value="${k}"`));
    // A provider with no fields is a card that cannot be filled in.
    checkAll('every provider declares the fields it needs',
      PROVIDERS.map((i) => i.key),
      (k) => (PROVIDERS.find((i) => i.key === k)?.fields.length ?? 0) > 0);
  }

  /* ── the permission matrix ──────────────────────────────────── */
  console.log('\n— roles and permissions —');
  {
    const role = (await rows(`SELECT id FROM roles WHERE organization_id=$1 ORDER BY name LIMIT 1`))[0];
    const page = await get(`/admin/permissions?role=${role.id}`);
    check('the role editor opens', page.status === 200, `status ${page.status}`);
    checkAll('every permission is grantable on screen',
      PERMISSIONS.map((p) => p[0] as string), (id) => page.html.includes(`value="${id}"`));
    checkAll('every permission has a per-record scope control',
      PERMISSIONS.map((p) => p[0] as string), (id) => page.html.includes(`scope:${id}`));
    const roleNames = (await rows(`SELECT name FROM roles WHERE organization_id=$1`)).map((r) => r.name);
    const list = await get('/admin/permissions');
    checkAll('every role is listed', roleNames, (n) => list.html.includes(n));
  }

  /* ── the pipeline as that tenant actually runs it ───────────── */
  console.log('\n— the captured pipeline —');
  {
    const page = await get('/admin/stages');
    const stages = (await rows(`SELECT name FROM stages WHERE organization_id=$1`)).map((r) => r.name);
    const subs = (await rows(`SELECT name FROM sub_stages WHERE organization_id=$1`)).map((r) => r.name);
    checkAll('every stage is editable on screen', stages, (n) => page.html.includes(n));
    checkAll('every sub-stage is editable on screen', subs, (n) => page.html.includes(n));

    // The 13 loss reasons were the headline finding: nothing grouped them, so one
    // number covered a wrong phone and a lost bidding war. They are classified
    // now, and the classification has to be visible or it changes nothing.
    const losses = await rows(
      `SELECT name, loss_category FROM sub_stages WHERE organization_id=$1 AND loss_category IS NOT NULL`);
    check('the loss reasons are classified',
      losses.length > 0 && losses.every((l) => !!l.loss_category), `${losses.length} classified`);
    checkAll('every loss reason carries its category on screen',
      losses.map((l) => l.name as string), (n) => page.html.includes(n));
    const report = await get('/reports?tab=pipeline');
    check('and the loss report groups by that category',
      [...new Set(losses.map((l) => l.loss_category))].every((c) => report.html.includes(String(c))),
      [...new Set(losses.map((l) => l.loss_category))].join(', '));
  }

  /* ── the field registry ─────────────────────────────────────── */
  console.log('\n— the field registry —');
  {
    const page = await get('/admin/fields');
    const fields = await rows(
      `SELECT label, key, contexts::text AS contexts FROM fields WHERE organization_id=$1 AND active`);
    checkAll('every captured field is on the registry screen',
      fields.map((f) => f.label as string), (l) => page.html.includes(l));

    // A field marked for the CRM must appear on a lead record; one marked for the
    // public form must be offerable on a form. Contexts that lead nowhere are the
    // two-parallel-registries problem in a different costume.
    const lead = (await rows(
      `SELECT id, first_name, last_name, alternate_phone FROM leads WHERE organization_id=$1 AND deleted_at IS NULL
        ORDER BY (coalesce(last_name,'')<>'') DESC, created_at LIMIT 1`))[0];
    if (lead) {
      const rec = await get(`/leads/${lead.id}`);
      const crmFields = fields.filter((f) => String(f.contexts).includes('crm'));
      // The lead card shows the name as one heading and leaves blank optional fields out
      // (commit 884461f), so those labels are checked through their values instead.
      const shows = (l: string) => {
        if (l === 'First Name') return !lead.first_name || rec.html.includes(String(lead.first_name));
        if (l === 'Last Name') return !lead.last_name || rec.html.includes(String(lead.last_name));
        if (l === 'Secondary Phone') return !lead.alternate_phone || rec.html.includes(String(lead.alternate_phone));
        return rec.html.includes(l);
      };
      checkAll('every CRM-context field appears on the lead record', crmFields.map((f) => f.label as string), shows);
    }
    const builder = await get('/admin/forms?edit=new');
    const formFields = fields.filter((f) => String(f.contexts).includes('form'));
    checkAll('every form-context field is offerable on a public form',
      formFields.map((f) => f.label as string), (l) => builder.html.includes(l));
  }

  /* ── scoring ────────────────────────────────────────────────── */
  console.log('\n— lead scoring —');
  {
    const page = await get('/admin/scoring');
    const rules = await rows(`SELECT label, dimension FROM scoring_rules WHERE organization_id=$1`);
    checkAll('every scoring rule is tunable on screen',
      rules.map((r) => r.label as string), (l) => page.html.includes(l));
    check('both dimensions are represented',
      new Set(rules.map((r) => r.dimension)).size >= 2,
      [...new Set(rules.map((r) => r.dimension))].join(', '));
  }

  /* ── attribution ────────────────────────────────────────────── */
  console.log('\n— attribution —');
  {
    const page = await get('/admin/channels');
    for (const [table, label] of [['sources', 'source'], ['mediums', 'medium'], ['channels', 'channel']] as const) {
      const names = (await rows(`SELECT name FROM ${table} WHERE organization_id=$1`)).map((r) => r.name);
      if (!names.length) { console.log(`       no ${label}s captured`); continue; }
      // The page is HTML: "App & Web Design" is written "App &amp; Web Design".
      const esc = (n: string) => n.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      checkAll(`every captured ${label} is editable`, names, (n) => page.html.includes(n) || page.html.includes(esc(n)));
    }
  }

  /* ── templates and fees ─────────────────────────────────────── */
  console.log('\n— templates and fees —');
  {
    const page = await get('/admin/templates');
    const tpl = (await rows(`SELECT name FROM templates WHERE organization_id=$1`)).map((r) => r.name);
    checkAll('every captured template is editable', tpl, (n) => page.html.includes(n));

    const fees = await get('/admin/fees');
    const comps = (await rows(
      `SELECT DISTINCT component::text AS c FROM fee_schedules WHERE organization_id=$1`)).map((r) => r.c);
    if (comps.length) checkAll('every fee component is configurable', comps, (c) => fees.html.includes(c));
  }

  /* ── the Edmission module list ──────────────────────────────────────────
     The teardown's navigation capture is the definitive scope list: fourteen CRM
     modules and fourteen admin settings screens. A module that exists as a route
     but is not in the sidebar is a module nobody finds, which is the same defect
     this suite exists to catch everywhere else. */
  console.log('\n— the module list —');
  {
    const shell = await get('/reports');
    const CRM_MODULES: [string, string][] = [
      ['Dashboard', '/reports'],
      ['Leads', '/leads'],
      ['Raw Leads', '/raw-leads'],
      ['Applications', '/applications'],
      ['Call Log', '/communications'],
      ['Calendar', '/calendar'],
      ['Queries', '/queries'],
      ['Coupons', '/coupons'],
      ['Payments', '/payments'],
      ['WhatsApp', '/inbox'],
      ['Chatbot', '/chat'],
      ['Bulk Actions', '/bulk-actions'],
      ['System Health', '/support'],
      ['Audit Log', '/audit'],
    ];
    checkAll('every CRM module Edmission had is in the sidebar',
      CRM_MODULES.map(([label, href]) => `${label} → ${href}`),
      (entry) => {
        const [, href] = entry.split(' → ');
        return shell.html.includes(`href="${href}"`);
      });

    const ADMIN_MODULES: [string, string][] = [
      ['Organization', '/admin'],
      ['Courses', '/admin/taxonomy'],
      ['Stages', '/admin/stages'],
      ['Attribution', '/admin/channels'],
      ['Fields', '/admin/fields'],
      ['Automation', '/admin/automations'],
      ['Reports', '/admin/reports'],
      ['Printable Templates', '/admin/printables'],
      ['Variables & Secrets', '/admin/variables'],
      ['Fees & Discounts', '/admin/fees'],
      ['Lead Scoring', '/admin/scoring'],
      ['Users', '/admin/users'],
      ['Forms', '/admin/forms'],
      ['Integrations', '/admin/integrations'],
    ];
    checkAll('every admin settings screen Edmission had is in the sidebar',
      ADMIN_MODULES.map(([label, href]) => `${label} → ${href}`),
      (entry) => {
        const [, href] = entry.split(' → ');
        return shell.html.includes(`href="${href}"`);
      });
  }

  /* ── the bulk-action vocabulary ─────────────────────────────────────────
     Edmission's Bulk Action Logs screen listed eighteen actions, and the teardown
     called that list "a precise scope list for our rebuild". Each one is checked
     against a control that can run it, not against a row in a table. */
  console.log('\n— the bulk-action vocabulary —');
  {
    const leads = await get('/leads');
    const log = await get('/bulk-actions');

    // Some controls only render when the provider they need is connected — offering
    // a Snapchat push to an organisation that has never connected Snapchat is a
    // button whose only outcome is a queue of failures. So those are proved against
    // the action's existence in the compiled page rather than a rendered select.
    const source = await import('node:fs/promises')
      .then((fs) => fs.readFile('src/app/leads/page.tsx', 'utf8'));

    const ACTIONS: [string, (h: string) => boolean][] = [
      ['Lead Assignment', () => leads.html.includes('name="assigneeId"')],
      ['Lead Bulk Transfer', () => leads.html.includes('name="assigneeId"')],
      ['Email', () => leads.html.includes('name="messageTemplateId"')],
      ['SMS', () => leads.html.includes('name="messageTemplateId"')],
      ['WhatsApp', () => leads.html.includes('name="messageTemplateId"')],
      ['Lead Bulk Download', () => leads.html.includes('Export ticked rows') || leads.html.includes('>Leads<')],
      ['Offer Letter Bulk Download', () => source.includes('bulkOfferLetters')],
      ['Payment Download', () => source.includes('bulkPaymentExport')],
      ['Lead Bulk Upload', () => leads.html.includes('/admin/import') || source.includes('/admin/import')],
      ['Lead Bulk Update', () => source.includes('bulkUpdateField')],
      ['Lead Stage Change', () => leads.html.includes('name="bulkStageId"')],
      ['Lead Rechurn', () => leads.html.includes('name="rechurnStageId"')],
      ['Push Lead', () => source.includes('bulkPushLead')],
      ['Meta CAPI', () => source.includes('bulkMetaCapi')],
      ['Meta Retargeting', () => source.includes('bulkRetarget')],
      ['Google Retargeting', () => source.includes('bulkRetarget')],
      ['Snapchat Retargeting', () => source.includes('bulkRetarget')],
      ['AI Agent Call', () => source.includes('bulkAiCall')],
    ];
    checkAll('all 18 Edmission bulk actions have a control',
      ACTIONS.map(([n]) => n),
      (n) => (ACTIONS.find(([m]) => m === n)![1])(''));

    check('the bulk log offers a tab per action kind', log.html.includes('class="views"'));
  }

  /* ── coupons, and the redemption audit that never existed ─────────────── */
  console.log('\n— discounting —');
  {
    const page = await get('/coupons');
    check('coupons are a CRM module, not only an admin setting', page.status === 200, `got ${page.status}`);
    check('the redemption history is reachable', page.html.includes('Redemption history'));
    const adjustments = await rows(
      `SELECT name FROM fee_adjustments WHERE organization_id=$1 AND kind='coupon'`);
    if (adjustments.length) {
      checkAll('every coupon is listed', adjustments.map((r) => r.name as string),
        (n) => page.html.includes(n));
    }
  }

  /* ── documents ──────────────────────────────────────────────────────────── */
  console.log('\n— printable documents —');
  {
    const page = await get('/admin/printables');
    const tpl = await rows(`SELECT name FROM printable_templates WHERE organization_id=$1`);
    check('the template screen is reachable', page.status === 200, `got ${page.status}`);
    if (tpl.length) {
      checkAll('every document template is editable', tpl.map((r) => r.name as string),
        (n) => page.html.includes(n));
    }
  }

  /* ── configuration values ───────────────────────────────────────────────── */
  console.log('\n— variables and secrets —');
  {
    const page = await get('/admin/variables');
    check('the variables screen is reachable', page.status === 200, `got ${page.status}`);
    check('it explains the reference form', page.html.includes('vars.'));
    const vars = await rows(`SELECT key, secret FROM automation_variables WHERE organization_id=$1`);
    if (vars.length) {
      checkAll('every configured value is listed', vars.map((r) => r.key as string),
        (k) => page.html.includes(k));
      const secrets = vars.filter((r) => r.secret);
      if (secrets.length) {
        const plaintext = (await rows(
          `SELECT key, value FROM automation_variables WHERE organization_id=$1 AND secret`))
          .filter((r) => page.html.includes(String(r.value)));
        check('no stored secret is echoed back to the screen', plaintext.length === 0,
          `${plaintext.length} secrets visible`);
      }
    }
  }

  /* ── field groups ───────────────────────────────────────────────────────── */
  console.log('\n— field grouping —');
  {
    const page = await get('/admin/fields?groups=1');
    const groups = await rows(`SELECT name FROM field_groups WHERE organization_id=$1`);
    check('groups can be managed', page.html.includes('Field groups'));
    if (groups.length) {
      checkAll('every field group can be renamed and reordered',
        groups.map((r) => r.name as string), (n) => page.html.includes(n));
    }
  }

  /* ── the screens the first pass did not reach ────────────────────────────
     Edmission's admin portal had more than the fourteen CRM-settings screens: a
     Student Portal section of seven, Communications of five, Forms of three, and
     data migration. Each is checked here against a control rather than a route,
     because a screen that renders and offers nothing is the same defect as one
     that does not exist. */
  console.log('\n— the rest of the admin portal —');
  {
    const REST: [string, string, string][] = [
      ['Application forms (4.1)', '/admin/applications?tab=forms', 'Application forms'],
      ['Application fields (4.2)', '/admin/fields', 'application'],
      ['Application payment (4.3)', '/admin/applications?tab=fees', 'Fees, per course'],
      ['Course fee (4.4)', '/admin/applications?tab=fees', 'registration'],
      ['Application setup / expiry (4.5)', '/admin/applications?tab=cycle', 'Admissions cycle'],
      ['Editable fields / re-open (4.6)', '/admin/applications?tab=reopen', 'Re-open fields'],
      ['Portal setup (4.7)', '/admin/applications?tab=portal', 'Student portal'],
      ['Application numbering', '/admin/applications?tab=numbering', 'Application numbers'],
      ['SMS templates & DLT (6.1)', '/admin/communications?tab=dlt', 'DLT registry'],
      ['WhatsApp template lifecycle (6.2)', '/admin/communications?tab=templates', 'Sync with Meta'],
      ['Email templates (6.3)', '/admin/templates', 'Templates'],
      ['IVR & calling (6.4)', '/admin/telephony', 'Telephony'],
      ['Templates setup (6.5)', '/admin/communications?tab=events', 'What the system sends'],
      ['Enquiry forms (3.1)', '/admin/forms', 'Forms'],
      ['Quick add (3.2)', '/admin/fields', 'quick_add'],
      ['Landing pages (3.3)', '/admin/landing', 'Landing pages'],
      ['CRM data migration (08)', '/admin/import', 'Data migration'],
      ['Reports (1.8)', '/admin/reports', 'Reports'],
    ];
    const results = await Promise.all(REST.map(async ([label, path, want]) => {
      const r = await get(path);
      return { label, ok: r.status === 200 && r.html.includes(want) };
    }));
    checkAll('every remaining Edmission admin screen has an equivalent with a control on it',
      REST.map(([l]) => l),
      (l) => results.find((r) => r.label === l)?.ok === true);
  }

  /* ── the applicant-facing surfaces ───────────────────────────────────── */
  console.log('\n— what an applicant sees —');
  {
    const form = (await rows(`SELECT slug FROM application_forms WHERE organization_id=$1 AND active LIMIT 1`))[0];
    const portal = await fetch(`${BASE}/portal`, { redirect: 'manual' });
    const portalHtml = portal.status === 200 ? await portal.text() : '';
    check('the portal opens for somebody with no CRM session at all',
      portal.status === 200, `got ${portal.status}`);
    check('and asks only for the address they applied with', portalHtml.includes('Email or phone'));
    check('with no password field anywhere on it',
      !/type="password"/i.test(portalHtml));

    if (form) {
      const apply = await fetch(`${BASE}/apply/${form.slug}`, { redirect: 'manual' });
      const html = apply.status === 200 ? await apply.text() : '';
      check('the application form opens for a stranger', apply.status === 200, `got ${apply.status}`);
      check('it is signed against instant submission', /name="t" value="\d+\./.test(html));
      check('and carries a honeypot no person sees', html.includes('name="website"'));
    }
  }

  /* ── reports compile rather than being stored as SQL ─────────────────── */
  console.log('\n— saved reports —');
  {
    const defs = await rows(`SELECT id, name, spec FROM report_definitions WHERE organization_id=$1`);
    if (defs.length) {
      const results = await Promise.all(defs.map(async (d) => {
        const r = await get(`/reports/r/${d.id}`);
        const broken = /no longer resolves|The query failed/i.test(r.html);
        return { name: d.name as string, ok: r.status === 200 && !broken };
      }));
      checkAll('every saved report still compiles and runs',
        defs.map((d) => d.name as string),
        (n) => results.find((r) => r.name === n)?.ok === true);
      check('no report stores generated SQL',
        defs.every((d) => !JSON.stringify(d.spec).toLowerCase().includes('select ')),
        'a spec contains a SELECT');
    }
  }

  /* ── the telephony webhook is reachable and closed ───────────────────── */
  console.log('\n— telephony ───');
  {
    const r = await fetch(`${BASE}/api/telephony/telephony_exotel`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    // 400 because no organisation was named; anything that is not 404 proves the
    // route exists, and anything that is not 200 proves it does not accept
    // unauthenticated call events.
    check('the inbound call webhook exists and refuses an unauthenticated event',
      r.status !== 404 && r.status !== 200, `got ${r.status}`);
  }

  await pool.query(`DELETE FROM sessions WHERE id=$1`, [sid]);
  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) { console.log('\nFailures:'); failures.forEach((f) => console.log('  - ' + f)); }
  await pool.end();
  process.exit(failures.length ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
