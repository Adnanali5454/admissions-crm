import { chromium } from 'playwright';
import { Pool } from 'pg';
const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
(async () => {
  const lead = (await pool.query(
    `SELECT id FROM leads WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`)).rows[0].id;
  const shots: [string, string][] = [
    ['/reports', '01-dashboard'], ['/reports?tab=team', '02-team'],
    ['/leads', '03-leads'], [`/leads/${lead}?edit=contact`, '04-lead-edit'],
    ['/admin/integrations', '05-integrations'],
    ['/admin/integrations?open=sms_msg91', '06-integration-sms'],
    ['/admin/stages', '07-pipeline'], ['/payments', '08-payments'],
  ];
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
  const page = await b.newPage({ viewport: { width: 1500, height: 950 } } as never);
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.screenshot({ path: '/mnt/user-data/outputs/ui/00-login.png' });
  await page.fill('input[name=email]', 'admin@demo.crm');
  await page.fill('input[name=password]', 'demo1234');
  await page.click('button[type=submit]');
  await page.waitForTimeout(2500);
  for (const [p, n] of shots) {
    await page.goto(BASE + p, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(800);
    await page.screenshot({ path: `/mnt/user-data/outputs/ui/${n}.png` });
    console.log('shot', n);
  }
  await b.close(); await pool.end();
})();
