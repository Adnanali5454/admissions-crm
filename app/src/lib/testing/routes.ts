/**
 * The list of page states worth auditing, in one place.
 *
 * Four suites need the same list for different reasons — structure (htmlcheck),
 * dead controls (controls), phone width (phone) and the role matrix (roles) — and
 * three copies of a route list is three chances for a screen to be audited by one
 * suite and quietly skipped by the others. A page state is a URL: the same route
 * with a different query string is a different thing on screen and is listed
 * separately, because the builder with a rule loaded and the builder empty share
 * almost no markup.
 *
 * The ids come from whatever is in the database, so an empty install produces a
 * shorter list rather than a run of 404s.
 */
import type { Pool } from 'pg';

/** Routes that render without a session. Everything else expects the cookie. */
export const PUBLIC_PREFIXES = ['/login', '/f/'];

export const isPublic = (path: string) => PUBLIC_PREFIXES.some((p) => path.startsWith(p));

/** Every static page in the product, in navigation order. */
export const STATIC_ROUTES = [
  '/login',
  '/reports', '/leads', '/leads/new', '/raw-leads', '/applications',
  '/payments', '/payments?tab=upcoming', '/calendar', '/queries', '/communications',
  '/inbox', '/chat', '/bulk-actions', '/audit', '/support',
  // The calendar draws a different grid per view, so each is its own screen.
  '/calendar?view=day', '/calendar?view=month', '/calendar?kind=payments',
  '/admin', '/admin/stages', '/admin/taxonomy', '/admin/channels', '/admin/fields',
  '/admin/automations', '/admin/scoring', '/admin/templates', '/admin/fees',
  '/admin/forms', '/admin/integrations', '/admin/users', '/admin/permissions',
  '/admin/import', '/admin/jobs',
];

export const LEAD_TABS = ['interests', 'timeline', 'messages', 'notes', 'calls', 'followups',
  'tasks', 'attachments', 'queries', 'applications', 'payments'];

export async function allRoutes(pool: Pool, organizationId: string): Promise<string[]> {
  const one = async (sql: string) =>
    (await pool.query(sql, [organizationId])).rows[0]?.id as string | undefined;

  const lead = await one(`SELECT id FROM leads WHERE organization_id=$1 AND deleted_at IS NULL LIMIT 1`);
  const stage = await one(`SELECT id FROM stages WHERE organization_id=$1 LIMIT 1`);
  const field = await one(`SELECT id FROM fields WHERE organization_id=$1 LIMIT 1`);
  const role = await one(`SELECT id FROM roles WHERE organization_id=$1 LIMIT 1`);
  const tpl = await one(`SELECT id FROM templates WHERE organization_id=$1 LIMIT 1`);
  const query = await one(`SELECT id FROM queries WHERE organization_id=$1 LIMIT 1`);
  const member = await one(`SELECT id FROM user_org_memberships WHERE organization_id=$1 LIMIT 1`);
  const app = await one(`SELECT id FROM applications WHERE organization_id=$1 LIMIT 1`);
  const view = await one(`SELECT id FROM saved_views WHERE organization_id=$1 AND entity='lead' LIMIT 1`);
  const waTemplate = await one(
    `SELECT id FROM templates WHERE organization_id=$1 AND channel='whatsapp' AND active LIMIT 1`);
  const automation = await one(
    `SELECT id FROM automations WHERE organization_id=$1 AND actions <> '[]'::jsonb LIMIT 1`);
  const poolAutomation = await one(
    `SELECT id FROM automations WHERE organization_id=$1 AND actions::text LIKE '%assign_round_robin%' LIMIT 1`);
  const publicForm = (await pool.query(
    `SELECT id, slug FROM public_forms WHERE organization_id=$1 LIMIT 1`,
    [organizationId])).rows[0] as { id: string; slug: string } | undefined;

  return [
    ...STATIC_ROUTES,

    // The lead record in every tab. Each tab is a different panel with its own
    // controls, so one visit to /leads/:id proves almost nothing about the rest.
    ...(lead ? [`/leads/${lead}`, ...LEAD_TABS.map((t) => `/leads/${lead}?tab=${t}`)] : []),
    // The stage form, which only exists when asked for and is the one control on
    // the record that can refuse what it is given.
    ...(lead ? [`/leads/${lead}?tab=overview&move=1`] : []),
    // The compose panel in each of its three shapes, and once with a template merged
    // in — the email variant is the only state that renders a subject field.
    ...(lead ? ['whatsapp', 'sms', 'email'].map((c) => `/leads/${lead}?tab=messages&ch=${c}`) : []),
    ...(lead && waTemplate ? [`/leads/${lead}?tab=messages&ch=whatsapp&tpl=${waTemplate}`] : []),

    // The builders. The automation editor is the densest form in the product and the
    // only one that embeds the filter builder inside another form.
    '/admin/forms?edit=new',
    '/admin/automations?edit=new',
    ...(automation ? [`/admin/automations?edit=${automation}`] : []),
    ...(poolAutomation ? [`/admin/automations?edit=${poolAutomation}`] : []),
    ...(automation && lead ? [`/admin/automations?edit=${automation}&try=${lead}`] : []),
    ...(publicForm ? [`/admin/forms?edit=${publicForm.id}`] : []),

    // The public form in each of its three states. It renders outside the app shell,
    // so nothing the shell provides can be assumed.
    ...(publicForm ? [`/f/${publicForm.slug}`, `/f/${publicForm.slug}?done=1`,
      `/f/${publicForm.slug}?err=${encodeURIComponent('Phone is required.')}`] : []),

    // The raise-a-query form: a panel that only exists when asked for, and the
    // only place a query can be created by hand.
    '/queries?raise=1',

    // Detail pages and edit drawers.
    ...(app ? [`/applications/${app}`] : []),
    ...(stage ? [`/admin/stages?edit=${stage}`] : []),
    ...(field ? [`/admin/fields?edit=${field}`] : []),
    ...(role ? [`/admin/permissions?role=${role}`] : []),
    ...(tpl ? [`/admin/templates?edit=${tpl}`] : []),
    ...(query ? [`/queries?open=${query}`] : []),
    ...(member ? [`/admin/users?edit=${member}`] : []),
    ...(lead ? [`/inbox?lead=${lead}`] : []),

    // The filter builder open with a real condition: the only client component in the
    // app, and the one place the server HTML has to survive hydration untouched.
    `/leads?f=${encodeURIComponent(JSON.stringify(
      { any: [{ all: [{ key: 'score.engagement', op: 'gte', value: 1 }] }] }))}`,
    ...(view ? [`/leads?view=${view}`] : []),
  ];
}
