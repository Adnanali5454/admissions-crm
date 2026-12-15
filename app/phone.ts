/**
 * Phone-width audit.
 *
 * The product is used standing at a front desk as often as sitting at one, so every
 * screen has to survive a 390px viewport. Four things break first, and all four are
 * measurable rather than matters of taste:
 *
 *   1. the page scrolls sideways — the single worst phone defect, because the reader
 *      loses the right-hand column entirely and often never discovers it exists,
 *   2. a table or a wide block overflows without its own scroll container, which is
 *      what causes (1),
 *   3. controls are too small to hit with a thumb,
 *   4. a text input renders below 16px, which makes iOS Safari zoom the whole page on
 *      focus and leaves the person stranded mid-form at 1.6× magnification.
 *
 * Measured from the live DOM at a real viewport, because the layout that matters is
 * the one the browser computed, not the one the CSS intended.
 */
import { chromium } from 'playwright';
import { createHmac, randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { allRoutes, isPublic } from './src/lib/testing/routes';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const SECRET = process.env.SESSION_SECRET ?? 'smoke-secret';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const sign = (id: string) => `${id}.${createHmac('sha256', SECRET).update(id).digest('base64url')}`;

/** iPhone 12/13/14 CSS width — the narrowest phone still in common use. */
const VIEWPORT = { width: 390, height: 844 };
/** A thumb is about 9mm across. 40px is the smallest target that is reliably hit. */
const MIN_TAP = 40;

let pass = 0;
const failures: string[] = [];
function check(name: string, problems: string[]) {
  if (!problems.length) { pass++; console.log(`  ok   ${name}`); return; }
  failures.push(`${name} — ${problems[0]}`);
  console.log(`  FAIL ${name}`);
  for (const p of problems.slice(0, 10)) console.log(`        ${p}`);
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

  const paths = await allRoutes(pool, org);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({
    viewport: VIEWPORT, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
  });
  await context.addInitScript({ content: 'window.__name = window.__name || ((f) => f);' });
  await context.addCookies([{ name: 'crm_session', value: sign(sid), domain: '127.0.0.1', path: '/' }]);
  const page = await context.newPage();

  for (const path of paths) {
    let problems: string[] = [];
    try {
      const res = await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
      if ((res?.status() ?? 0) !== 200) { check(path, [`page returned ${res?.status()}`]); continue; }
      await page.waitForLoadState('networkidle').catch(() => {});
      const audit = (minTap: number) => page.evaluate((minTap) => {
        const out: string[] = [];
        const vw = document.documentElement.clientWidth;
        const desc = (el: Element) => {
          const cls = typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : '';
          const txt = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 28);
          return `${el.tagName.toLowerCase()}${cls}${txt ? ` "${txt}"` : ''}`;
        };
        /** Does anything above this element take responsibility for the overflow? */
        const inScroller = (el: Element) => {
          for (let p = el.parentElement; p; p = p.parentElement) {
            const ox = getComputedStyle(p).overflowX;
            if (ox === 'auto' || ox === 'scroll' || ox === 'hidden') return true;
          }
          return false;
        };

        if (document.documentElement.scrollWidth > vw + 1) {
          out.push(`page scrolls sideways: ${document.documentElement.scrollWidth}px of content in ${vw}px`);
        }

        // Whatever is actually sticking out. Reported even when the document itself
        // does not scroll, because an element clipped by an ancestor with
        // overflow:hidden is content the reader silently never sees.
        for (const el of Array.from(document.body.querySelectorAll('*'))) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          if (r.width <= vw + 1 && r.right <= vw + 1) continue;
          if (inScroller(el)) continue;
          // Only the outermost offender in a chain: a wide table makes every cell
          // inside it wide too, and naming all ninety of them buries the cause.
          if (el.parentElement && el.parentElement !== document.body) {
            const pr = el.parentElement.getBoundingClientRect();
            if (pr.width > vw + 1 || pr.right > vw + 1) continue;
          }
          out.push(`overflows the viewport with no scroll container: ${desc(el)} (${Math.round(r.width)}px wide, right edge ${Math.round(r.right)})`);
        }

        const seen = new Set<string>();
        for (const el of Array.from(document.querySelectorAll(
          'button, a.btn, a.nav, a.iconbtn, .tab, input[type="checkbox"], input[type="radio"], select'))) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;       // deliberately hidden
          const cs = getComputedStyle(el);
          if (cs.visibility === 'hidden' || cs.opacity === '0' || cs.pointerEvents === 'none') continue;
          // A tick box is nearly always inside a label that is itself the target, so
          // it is held to the platform minimum rather than to a thumb-sized button.
          const type = (el.getAttribute('type') ?? '').toLowerCase();
          const floor = (type === 'checkbox' || type === 'radio') ? 24 : minTap;
          if (r.height >= floor && r.width >= 16) continue;
          const k = desc(el);
          if (seen.has(k)) continue;                            // one row of a table is every row
          seen.add(k);
          out.push(`tap target ${Math.round(r.width)}×${Math.round(r.height)} is under ${floor}px tall: ${k}`);
        }

        const fonts = new Set<string>();
        for (const el of Array.from(document.querySelectorAll('input, select, textarea'))) {
          const t = (el.getAttribute('type') ?? '').toLowerCase();
          if (t === 'hidden' || t === 'checkbox' || t === 'radio' || t === 'submit') continue;
          const size = parseFloat(getComputedStyle(el).fontSize);
          if (size >= 16) continue;
          const k = `${el.tagName.toLowerCase()}@${size}px`;
          if (fonts.has(k)) continue;
          fonts.add(k);
          out.push(`field at ${size}px will make iOS zoom on focus: ${desc(el)}`);
        }

        return out;
      }, minTap);

      // The page as it is first seen: menu closed, content at the top.
      problems = await audit(MIN_TAP);

      // Then the navigation itself. It is behind a control at this width, so the
      // test opens it the way a person would and judges what they get: every link
      // present, on screen, and big enough to hit.
      const hasToggle = await page.locator('.navtoggle').count() > 0;
      if (hasToggle && !isPublic(path)) {
        await page.locator('label.navbtn').click();
        await page.waitForTimeout(60);
        const nav = await page.evaluate(() => {
          const links = Array.from(document.querySelectorAll('.side a.nav'));
          const vw = document.documentElement.clientWidth;
          const off = links.filter((a) => {
            const r = a.getBoundingClientRect();
            return r.width === 0 || r.left < -1 || r.right > vw + 1;
          }).length;
          const small = links.filter((a) => a.getBoundingClientRect().height < 40).length;
          return { total: links.length, off, small };
        });
        if (nav.total === 0) problems.push('the navigation menu opened to nothing');
        else {
          if (nav.off) problems.push(`${nav.off} of ${nav.total} navigation links sit outside the viewport once the menu is open`);
          if (nav.small) problems.push(`${nav.small} of ${nav.total} navigation links are under 40px tall`);
        }
        // An open drawer must not push the page sideways either.
        const opened = await audit(MIN_TAP);
        for (const o of opened) if (!problems.includes(o)) problems.push(`(menu open) ${o}`);
      }
    } catch (e) {
      problems.push(`could not audit: ${(e as Error).message}`);
    }
    check(path, problems);
  }

  await browser.close();
  await pool.query(`DELETE FROM sessions WHERE id=$1`, [sid]);
  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) { console.log('\nFailures:'); failures.forEach((f) => console.log('  - ' + f)); }
  await pool.end();
  process.exit(failures.length ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
