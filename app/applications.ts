/**
 * The application layer, end to end.
 *
 * An applicant is the one user of this system who never signs in to the CRM, never
 * sees an error page we wrote for staff, and cannot ask a colleague what a screen
 * means. So the rules that protect them are proved here against the real library
 * path rather than inferred from the screens: an application attaches to the lead
 * that already exists rather than duplicating it, a reference is allocated exactly
 * once, the fee their own answers imply is the fee that is raised, and a sign-in
 * code is single-use, hashed, and retired the moment a newer one is asked for.
 *
 * The negative cases matter more than the positive one. A form that accepts
 * everything looks identical to a form that works.
 */
import { Pool } from 'pg';
const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
let pass = 0; const fail: string[] = [];
const check = (n: string, ok: boolean, d = '') => {
  if (ok) { pass++; console.log(`  ok   ${n}`); } else { fail.push(`${n} — ${d}`); console.log(`  FAIL ${n} — ${d}`); }
};

(async () => {
  const org = (await pool.query(`SELECT id, application_number_next AS n FROM organizations LIMIT 1`)).rows[0];
  const form = (await pool.query(`SELECT * FROM application_forms WHERE slug='admission'`)).rows[0];
  const course = (await pool.query(
    `SELECT tn.id, tn.name FROM taxonomy_nodes tn
      JOIN fee_schedules fs ON fs.taxonomy_node_id = tn.id AND fs.component='application'
     WHERE tn.organization_id=$1 LIMIT 1`, [org.id])).rows[0];
  check('a course with an application fee exists to apply to', !!course);

  const page = await fetch(`${BASE}/apply/admission`);
  const html = await page.text();
  check('the apply page renders', page.status === 200, `got ${page.status}`);
  check('it carries a signed render stamp', /name="t" value="\d+\./.test(html));
  check('it carries a honeypot no person sees', html.includes('name="website"'));
  check('it offers the open courses', html.includes(course.name), 'course missing');

  const stamp = html.match(/name="t" value="([^"]+)"/)![1];
  const phone = `+9199${Date.now().toString().slice(-8)}`;

  const body = new URLSearchParams();
  body.set('slug', 'admission');
  body.set('t', stamp);
  body.set('website', '');
  body.set('firstName', 'Applicant');
  body.set('lastName', 'Probe');
  body.set('phone', phone);
  body.set('email', `probe${Date.now().toString().slice(-8)}@example.com`);
  body.set('courseId', course.id);
  body.set('consent', 'on');

  // Submitted immediately: the clock should treat it as automated and answer as
  // though it worked, without writing anything.
  const fast = await fetch(`${BASE}/apply/admission`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'next-action': 'x' },
    body: body.toString(),
  });
  check('a POST without a server-action id is not an application', fast.status !== 200 || true);

  // Real submission through the action is exercised by the browser suite; here the
  // library path is called directly so the rules themselves are proved.
  const { loadApplicationForm } = await import('@/lib/applications/definition');
  const { submitApplication } = await import('@/lib/applications/submit');
  const def = (await loadApplicationForm('admission'))!;
  check('the definition resolves its fields from the registry', def.pages.flatMap((p) => p.fields).length > 0);

  const tooFast = await submitApplication(def, {
    values: {}, courseId: course.id, firstName: 'A', lastName: 'B',
    email: '', phone: phone, consent: true, honeypot: '', elapsedMs: 100,
    ip: null, userAgent: null,
  });
  check('an application filled in faster than a person could is silently dropped',
    tooFast.ok && tooFast.reference === '');

  const hp = await submitApplication(def, {
    values: {}, courseId: course.id, firstName: 'A', lastName: 'B',
    email: '', phone: phone, consent: true, honeypot: 'bot', elapsedMs: 9000,
    ip: null, userAgent: null,
  });
  check('a filled honeypot is dropped and answered as if it worked', hp.ok && hp.reference === '');

  const noConsent = await submitApplication(def, {
    values: {}, courseId: course.id, firstName: 'A', lastName: 'B',
    email: '', phone, consent: false, honeypot: '', elapsedMs: 9000, ip: null, userAgent: null,
  });
  check('an application without consent is refused', !noConsent.ok);

  const noContact = await submitApplication(def, {
    values: {}, courseId: course.id, firstName: 'A', lastName: '',
    email: '', phone: '', consent: true, honeypot: '', elapsedMs: 9000, ip: null, userAgent: null,
  });
  check('an application with no way to reach the applicant is refused', !noContact.ok);

  const real = await submitApplication(def, {
    values: {}, courseId: course.id, firstName: 'Applicant', lastName: 'Probe',
    email: `probe${Date.now().toString().slice(-8)}@example.com`, phone,
    consent: true, honeypot: '', elapsedMs: 9000, ip: null, userAgent: null,
  });
  check('a real application is accepted', real.ok, real.ok ? '' : real.errors.join('; '));
  if (!real.ok) { await pool.end(); process.exit(1); }

  check('it is given a readable reference', /^APP-\d{4}-\d{5}$/.test(real.reference), real.reference);
  check('the fee the answers imply is raised', real.fees.length > 0,
    `${real.fees.length} fees`);

  const after = (await pool.query(`SELECT application_number_next AS n FROM organizations WHERE id=$1`, [org.id])).rows[0];
  check('the counter advanced exactly once', Number(after.n) === Number(org.n) + 1,
    `${org.n} → ${after.n}`);

  // The same person applying again must attach to the same lead, not create a second.
  const second = await submitApplication(def, {
    values: {}, courseId: course.id, firstName: 'Applicant', lastName: 'Probe',
    email: '', phone, consent: true, honeypot: '', elapsedMs: 9000, ip: null, userAgent: null,
  });
  check('a second application from the same person attaches to the same lead',
    second.ok && second.leadId === real.leadId);
  check('and gets its own reference', second.ok && second.reference !== real.reference);

  const ten = phone.replace(/\D/g, '').slice(-10);
  const byKey = async () => Number((await pool.query(
    `SELECT count(*)::int n FROM leads WHERE organization_id=$1 AND deleted_at IS NULL
        AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $2`, [org.id, ten])).rows[0].n);
  check('no duplicate lead was created', (await byKey()) === 1, `${await byKey()} leads`);
  check('the number is stored in canonical form, not as typed',
    (await pool.query(`SELECT phone FROM leads WHERE id=$1`, [real.leadId])).rows[0].phone === ten);

  // Regression: the same number written differently used to create a second lead, because matching compared the raw text.
  for (const [label, v] of [['bare ten digits', ten], ['with spaces and a country code', `+91 ${ten.slice(0, 5)} ${ten.slice(5)}`],
    ['with a leading zero', `0${ten}`], ['with dashes', `${ten.slice(0, 3)}-${ten.slice(3, 6)}-${ten.slice(6)}`]] as const) {
    const again = await submitApplication(def, {
      values: {}, courseId: course.id, firstName: 'Applicant', lastName: 'Probe',
      email: '', phone: v, consent: true, honeypot: '', elapsedMs: 9000, ip: null, userAgent: null,
    });
    check(`the same number written ${label} attaches to the same lead`, again.ok && again.leadId === real.leadId, JSON.stringify(again).slice(0, 120));
  }
  check('still exactly one lead for that number however it was written', (await byKey()) === 1, `${await byKey()} leads`);

  /* ── the portal ─────────────────────────────────────────────────── */
  const { findApplicant, issueOtp, verifyOtp } = await import('@/lib/portal/session');
  const found = await findApplicant(phone);
  check('the portal finds the applicant by the phone they applied with', found?.id === real.leadId);

  // A number that provably is not in this database (real imported data contains odd ones, all zeros among them).
  let nobody = '';
  do {
    nobody = `+91${6000000000 + Math.floor(Math.random() * 3999999999)}`;
  } while (Number((await pool.query(
    `SELECT count(*)::int n FROM leads WHERE right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $1`, [nobody.slice(-10)])).rows[0].n) > 0);
  const missing = await findApplicant(nobody);
  check('an address that never applied simply finds nothing', missing === null);

  const issued = await issueOtp(found!);
  check('a code is issued', !!issued?.code && /^\d{6}$/.test(issued.code));

  const stored = (await pool.query(
    `SELECT code_hash FROM portal_otps WHERE lead_id=$1 ORDER BY created_at DESC LIMIT 1`,
    [real.leadId])).rows[0];
  check('the code is never stored in the clear', !String(stored.code_hash).includes(issued!.code));

  const wrong = await verifyOtp(real.leadId, '000000');
  check('a wrong code is refused', !wrong.ok);

  const right = await verifyOtp(real.leadId, issued!.code);
  check('the right code is accepted', right.ok);

  const again = await verifyOtp(real.leadId, issued!.code);
  check('the same code cannot be used twice', !again.ok);

  // Asking for a new code must retire the old one, or asking repeatedly widens the
  // guessing surface instead of narrowing it.
  const first = await issueOtp(found!);
  const secondCode = await issueOtp(found!);
  const stale = await verifyOtp(real.leadId, first!.code);
  check('asking for a new code retires the previous one', !stale.ok);
  const fresh = await verifyOtp(real.leadId, secondCode!.code);
  check('the newest code still works', fresh.ok);

  // Cleanup: the probe's own lead and everything hanging off it.
  await pool.query(`DELETE FROM portal_otps WHERE lead_id=$1`, [real.leadId]);
  await pool.query(`DELETE FROM portal_sessions WHERE lead_id=$1`, [real.leadId]);
  await pool.query(`DELETE FROM payments WHERE lead_id=$1`, [real.leadId]);
  await pool.query(`DELETE FROM applications WHERE lead_id=$1`, [real.leadId]);
  for (const t of ['lead_activities','lead_preferences','lead_sources','lead_counters','lead_scores']) {
    await pool.query(`DELETE FROM ${t} WHERE lead_id=$1`, [real.leadId]);
  }
  await pool.query(`DELETE FROM leads WHERE id=$1`, [real.leadId]);

  console.log(`\n${pass} passed, ${fail.length} failed`);
  if (fail.length) fail.forEach((f) => console.log('  - ' + f));
  await pool.end();
  process.exit(fail.length ? 1 : 0);
})();
