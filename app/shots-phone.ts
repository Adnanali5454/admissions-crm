import { chromium } from 'playwright';
import { Pool } from 'pg';
const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
(async () => {
  const lead = (await pool.query(`SELECT id FROM leads WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`)).rows[0].id;
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.screenshot({ path: '/mnt/user-data/outputs/ui/m00-login.png' });
  await page.fill('input[name=email]', 'admin@demo.crm');
  await page.fill('input[name=password]', 'demo1234');
  await page.click('button[type=submit]');
  await page.waitForTimeout(2500);
  const shots: [string, string][] = [
    ['/reports', 'm01-dashboard'], ['/leads', 'm02-leads'],
    [`/leads/${lead}`, 'm03-lead'], [`/leads/${lead}?tab=messages&ch=email`, 'm04-compose'],
    ['/payments', 'm05-payments'], ['/admin/automations?edit=new', 'm06-rule'],
  ];
  for (const [p, n] of shots) {
    await page.goto(BASE + p, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(700);
    await page.screenshot({ path: `/mnt/user-data/outputs/ui/${n}.png` });
  }
  // the drawer open
  await page.goto(`${BASE}/leads`, { waitUntil: 'domcontentloaded' });
  await page.click('label.navbtn'); await page.waitForTimeout(300);
  await page.screenshot({ path: '/mnt/user-data/outputs/ui/m07-menu.png' });
  await b.close(); await pool.end();
})();
