/**
 * Dead-control audit.
 *
 * A page that renders is not a page that works. This suite opens every page state in
 * a real browser and interrogates the live DOM for the four ways a control can exist
 * and do nothing:
 *
 *   1. a link that points at a route which does not answer,
 *   2. a form with nowhere to post,
 *   3. a submit button with no form to submit,
 *   4. a field or icon button with no accessible name — operable, but only if you
 *      already know what it is.
 *
 * These are read from the DOM after hydration rather than from the HTML, because the
 * filter builder assembles part of its markup on the client and a regex over the
 * server response would never see it.
 */
import { chromium, type Page } from 'playwright';
import { createHmac, randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { allRoutes, isPublic } from './src/lib/testing/routes';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const SECRET = process.env.SESSION_SECRET ?? 'smoke-secret';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const sign = (id: string) => `${id}.${createHmac('sha256', SECRET).update(id).digest('base64url')}`;

let pass = 0;
const failures: string[] = [];
function check(name: string, problems: string[]) {
  if (!problems.length) { pass++; console.log(`  ok   ${name}`); return; }
  failures.push(`${name} — ${problems[0]}`);
  console.log(`  FAIL ${name}`);
  for (const p of problems.slice(0, 20)) console.log(`        ${p}`);
}

type Audit = {
  links: string[];
  deadLinks: string[];
  formless: string[];
  actionless: string[];
  unnamed: string[];
};

/**
 * Everything the audit needs, collected in one pass inside the page.
 *
 * The accessible-name calculation is the browser's own rules in the order the
 * platform applies them, minus the parts that do not appear in this product
 * (aria-labelledby chains more than one level deep, and <legend> naming a group).
 * Placeholder deliberately does not count: it disappears the moment someone types,
 * which is exactly when they most need to know what the field was.
 */
async function auditPage(page: Page): Promise<Audit> {
  return page.evaluate(() => {
    const desc = (el: Element) => {
      const id = el.id ? `#${el.id}` : '';
      const nm = (el as HTMLInputElement).name ? `[name=${(el as HTMLInputElement).name}]` : '';
      const txt = (el.textContent ?? '').trim().slice(0, 30);
      return `${el.tagName.toLowerCase()}${id}${nm}${txt ? ` "${txt}"` : ''}`;
    };
    const named = (el: Element): boolean => {
      if (el.getAttribute('aria-label')?.trim()) return true;
      const by = el.getAttribute('aria-labelledby');
      if (by && by.split(/\s+/).some((r) => document.getElementById(r)?.textContent?.trim())) return true;
      if (el.getAttribute('title')?.trim()) return true;
      if (el.closest('label')?.textContent?.trim()) return true;
      if (el.id) {
        const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (lbl?.textContent?.trim()) return true;
      }
      return false;
    };

    const links: string[] = [];
    const deadLinks: string[] = [];
    for (const a of Array.from(document.querySelectorAll('a'))) {
      const href = a.getAttribute('href');
      // A link with nothing to go to is a button wearing the wrong element. It is a
      // real defect: it focuses, it looks clickable, and it moves nobody anywhere.
      if (href === null || href.trim() === '' || href.trim() === '#') {
        deadLinks.push(`link with no destination: ${desc(a)}`); continue;
      }
      if (/^(https?:|mailto:|tel:|javascript:)/i.test(href)) continue;
      if (href.startsWith('#')) continue;
      links.push(href);
      if (!(a.textContent ?? '').trim() && !named(a)) deadLinks.push(`unlabelled link: ${href}`);
    }

    const actionless: string[] = [];
    for (const f of Array.from(document.querySelectorAll('form'))) {
      const action = f.getAttribute('action') ?? '';
      // A server action renders as an empty action with a POST method and a hidden
      // $ACTION_ID_… field; anything else with an empty action posts to the current
      // URL by accident rather than by design.
      const isServerAction = !!f.querySelector('input[name^="$ACTION_ID_"]')
        || !!f.querySelector('input[name="$ACTION_REF"]');
      if (!action && !isServerAction) actionless.push(`form posts nowhere: ${desc(f)}`);
    }

    const formless: string[] = [];
    for (const b of Array.from(document.querySelectorAll('button'))) {
      const type = (b.getAttribute('type') ?? 'submit').toLowerCase();
      if (type === 'button') continue;
      // formaction carries its own destination; everything else needs an owner.
      if (b.hasAttribute('formaction')) continue;
      const owner = b.getAttribute('form')
        ? document.getElementById(b.getAttribute('form')!)
        : b.closest('form');
      if (!owner) formless.push(`${type} button outside any form: ${desc(b)}`);
    }

    const unnamed: string[] = [];
    for (const el of Array.from(document.querySelectorAll('input,select,textarea'))) {
      const t = (el.getAttribute('type') ?? '').toLowerCase();
      if (t === 'hidden' || t === 'submit' || t === 'button' || t === 'reset') continue;
      if (!named(el)) unnamed.push(`field with no label: ${desc(el)}`);
    }
    for (const b of Array.from(document.querySelectorAll('button'))) {
      if (!(b.textContent ?? '').trim() && !named(b)) unnamed.push(`unlabelled button: ${desc(b)}`);
    }

    return { links, deadLinks, formless, actionless, unnamed };
  });
}

async function main() {
  const org = (await pool.query(`SELECT id FROM organizations ORDER BY created_at LIMIT 1`)).rows[0].id;
  const user = (await pool.query(
    `SELECT u.id FROM users u JOIN user_org_memberships m ON m.user_id=u.id
      JOIN roles r ON r.id=m.role_id WHERE r.name='Admin' AND m.organization_id=$1 LIMIT 1`,
    [org])).rows[0];
  const sid = randomBytes(24).toString('base64url');
  await pool.query(
    `INSERT INTO sessions (id,user_id,organization_id,expires_at) VALUES ($1,$2,$3, now()+interval '1 day')`,
    [sid, user.id, org]);
  const cookie = { name: 'crm_session', value: sign(sid), domain: '127.0.0.1', path: '/' };

  const paths = await allRoutes(pool, org);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext();
  // tsx compiles with esbuild's keep-names on, which rewrites every named function in
  // this file — including the ones that get serialised into the page — to call a
  // __name helper that exists in Node and not in the browser. Defining it as identity
  // in the page costs nothing and keeps the audit readable as ordinary typed code.
  await context.addInitScript({ content: 'window.__name = window.__name || ((f) => f);' });
  await context.addCookies([cookie]);
  const page = await context.newPage();

  // Every internal destination anyone links to, and the pages that offered it. A link
  // is fetched once no matter how many screens carry it; the sidebar alone would
  // otherwise account for a thousand redundant requests.
  const destinations = new Map<string, string[]>();

  for (const path of paths) {
    const problems: string[] = [];
    try {
      const res = await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
      const status = res?.status() ?? 0;
      if (status !== 200) { check(path, [`page returned ${status}`]); continue; }
      // The public form renders without the shell and without client JS worth waiting
      // for; everywhere else, hydration is what puts the client-built controls in.
      if (!isPublic(path)) await page.waitForLoadState('networkidle').catch(() => {});
      const a = await auditPage(page);
      problems.push(...a.deadLinks, ...a.actionless, ...a.formless, ...a.unnamed);
      for (const href of a.links) {
        const url = new URL(href, BASE + path);
        if (url.origin !== new URL(BASE).origin) continue;
        const key = url.pathname + url.search;
        const seen = destinations.get(key) ?? [];
        if (seen.length < 3) seen.push(path);
        destinations.set(key, seen);
      }
    } catch (e) {
      problems.push(`could not audit: ${(e as Error).message}`);
    }
    check(path, problems);
  }

  await browser.close();

  // Now prove every destination answers. A 404 behind a link is the most common way a
  // CRM rots: the screen is deleted, the sidebar keeps pointing at it.
  console.log(`\n  Resolving ${destinations.size} distinct link destinations`);
  const cookieHeader = `crm_session=${sign(sid)}`;
  const broken: string[] = [];
  for (const [href, from] of destinations) {
    const res = await fetch(BASE + href, { headers: { cookie: cookieHeader }, redirect: 'manual' });
    // A redirect is a working link: /leads/:id/edit legitimately bounces, and the
    // sign-out target sends you to /login.
    const ok = res.status === 200 || (res.status >= 300 && res.status < 400);
    if (!ok) broken.push(`${href} → ${res.status} (linked from ${from.join(', ')})`);
  }
  if (broken.length) {
    console.log(`  FAIL link destinations`);
    broken.forEach((b) => console.log(`        ${b}`));
    failures.push(`link destinations — ${broken[0]}`);
  } else { pass++; console.log(`  ok   every link destination answers`); }

  await pool.query(`DELETE FROM sessions WHERE id=$1`, [sid]);
  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) { console.log('\nFailures:'); failures.forEach((f) => console.log('  - ' + f)); }
  await pool.end();
  process.exit(failures.length ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
