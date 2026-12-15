import Link from 'next/link';
import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { destroySession } from '@/lib/auth/session';
import { pool } from '@/db/client';
import { NAV_ICONS, IconSearch, IconBell, IconLogout, IconPlus, IconMenu, IconClose } from './icons';
import { ThemeToggle } from './ThemeToggle';
import { CommandPalette, type Command } from './CommandPalette';
import { AdminShell } from './AdminShell';
import { RailSearch } from './RailSearch';

/**
 * The application frame.
 *
 * The navigation is grouped, because twenty-eight equal-weight links in one column is
 * not navigation — it is a list, and the reader has to scan all of it every time. The
 * groups follow the working day rather than the data model: what is in front of you,
 * the pipeline, money, conversations, then the configuration you touch rarely.
 *
 * Counts are live and only shown where the number changes what you do next.
 */

/**
 * Every item names the permission that opens it.
 *
 * Without this the sidebar offered a counsellor Bulk Actions, the Audit Log and System
 * Health, all three of which bounced them straight back. A navigation that leads to a
 * redirect is worse than one that is shorter: it teaches people the product is broken
 * rather than that they do not have access, and it is the kind of fault nobody with an
 * Admin account ever sees.
 */
type Item = {
  href: string; label: string; icon: string;
  permission: string;
  count?: 'followups' | 'queries' | 'whatsapp' | 'raw' | 'jobs';
};
type Group = { label: string; items: Item[]; adminOnly?: boolean };

export const NAV: Group[] = [
  {
    label: 'Today',
    items: [
      { href: '/reports', label: 'Dashboard', icon: 'dashboard', permission: 'report.view' },
      { href: '/calendar', label: 'Calendar', icon: 'calendar', count: 'followups', permission: 'lead.view' },
      { href: '/targets', label: 'Daily Targets', icon: 'dashboard', permission: 'report.view' },
      { href: '/insights', label: 'Operational Reports', icon: 'dashboard', permission: 'report.view' },
    ],
  },
  {
    label: 'Pipeline',
    items: [
      { href: '/leads', label: 'Leads', icon: 'leads', permission: 'lead.view' },
      { href: '/raw-leads', label: 'Raw Leads', icon: 'raw', count: 'raw', permission: 'lead.view' },
      { href: '/duplicates', label: 'Duplicates', icon: 'queries', permission: 'duplicate.manage' },
      { href: '/finance', label: 'Finance Cases', icon: 'payments', permission: 'finance.manage' },
      { href: '/referrals', label: 'Referrals', icon: 'attribution', permission: 'lead.view' },
      { href: '/reactivation', label: 'Reactivation', icon: 'followups', permission: 'reactivation.manage' },
      { href: '/applications', label: 'Applications', icon: 'applications', permission: 'application.view' },
      { href: '/payments', label: 'Payments', icon: 'payments', permission: 'payment.view' },
      { href: '/coupons', label: 'Coupons', icon: 'coupons', permission: 'payment.view' },
    ],
  },
  {
    label: 'Conversations',
    items: [
      { href: '/inbox', label: 'WhatsApp', icon: 'whatsapp', count: 'whatsapp', permission: 'lead.view' },
      { href: '/communications', label: 'Call Log', icon: 'comms', permission: 'lead.view' },
      { href: '/queries', label: 'Queries', icon: 'queries', count: 'queries', permission: 'lead.view' },
      { href: '/chat', label: 'Chatbot', icon: 'chatbot', permission: 'lead.view' },
    ],
  },
  {
    label: 'Operations',
    items: [
      { href: '/bulk-actions', label: 'Bulk Actions', icon: 'bulk', permission: 'lead.bulk' },
      { href: '/audit', label: 'Audit Log', icon: 'audit', permission: 'audit.view' },
      { href: '/support', label: 'System Health', icon: 'support', permission: 'config.view' },
    ],
  },
  {
    label: 'Pipeline setup',
    adminOnly: true,
    items: [
      { href: '/admin/stages', label: 'Stages', icon: 'pipeline', permission: 'config.view' },
      { href: '/admin/taxonomy', label: 'Courses', icon: 'taxonomy', permission: 'config.view' },
      { href: '/admin/fields', label: 'Fields', icon: 'fields', permission: 'config.view' },
      { href: '/admin/channels', label: 'Attribution', icon: 'attribution', permission: 'config.view' },
      { href: '/admin/scoring', label: 'Lead Scoring', icon: 'scoring', permission: 'config.view' },
    ],
  },
  {
    label: 'Engagement setup',
    adminOnly: true,
    items: [
      { href: '/admin/automations', label: 'Automation', icon: 'automation', permission: 'config.view' },
      { href: '/admin/templates', label: 'Templates', icon: 'templates', permission: 'config.view' },
      { href: '/admin/communications', label: 'Communications', icon: 'comms', permission: 'config.manage' },
      { href: '/admin/forms', label: 'Forms', icon: 'forms', permission: 'config.view' },
      { href: '/admin/landing', label: 'Landing Pages', icon: 'forms', permission: 'config.manage' },
      { href: '/admin/fees', label: 'Fees & Discounts', icon: 'fees', permission: 'config.view' },
      { href: '/admin/printables', label: 'Printable Templates', icon: 'printables', permission: 'config.manage' },
      { href: '/admin/reports', label: 'Reports', icon: 'dashboard', permission: 'report.manage' },
      { href: '/admin/applications', label: 'Applications & Portal', icon: 'applications', permission: 'config.manage' },
      { href: '/admin/telephony', label: 'Telephony & IVR', icon: 'comms', permission: 'config.manage' },
    ],
  },
  {
    label: 'Administration',
    adminOnly: true,
    items: [
      { href: '/admin', label: 'Organization', icon: 'org', permission: 'config.view' },
      { href: '/admin/users', label: 'Users', icon: 'users', permission: 'user.manage' },
      { href: '/admin/permissions', label: 'Roles', icon: 'roles', permission: 'user.manage' },
      { href: '/admin/integrations', label: 'Integrations', icon: 'integrations', permission: 'config.manage' },
      { href: '/admin/access', label: 'Access & Intake', icon: 'integrations', permission: 'config.manage' },
      { href: '/admin/privacy', label: 'Privacy & Controls', icon: 'audit', permission: 'config.manage' },
      { href: '/admin/adspend', label: 'Ad Spend', icon: 'attribution', permission: 'report.manage' },
      { href: '/admin/variables', label: 'Variables & Secrets', icon: 'vars', permission: 'config.manage' },
      { href: '/admin/import', label: 'Import', icon: 'import', permission: 'lead.bulk' },
      { href: '/admin/jobs', label: 'Jobs', icon: 'jobs', count: 'jobs', permission: 'config.manage' },
    ],
  },
];

/**
 * Things people do rather than places they go. They share the palette with the
 * screens because nobody stops to classify what they are about to do — they
 * type "import" and expect the importer.
 */
const QUICK: { label: string; href: string; permission: string; hint?: string }[] = [
  { label: 'New lead', href: '/leads/new', permission: 'lead.create', hint: 'Create a record by hand' },
  { label: 'Import leads from CSV', href: '/admin/import', permission: 'lead.bulk', hint: 'With dedupe and a dry run' },
  { label: 'Export leads as CSV', href: '/api/export?entity=leads', permission: 'lead.export' },
  { label: 'My overdue follow-ups', href: '/leads?view=overdue', permission: 'lead.view' },
  { label: 'Unassigned leads', href: '/leads?view=unassigned', permission: 'lead.view' },
  { label: 'Write an automation rule', href: '/admin/automations?edit=new', permission: 'config.manage' },
  { label: 'Build a public enquiry form', href: '/admin/forms?edit=new', permission: 'config.manage' },
  { label: 'Build a landing page', href: '/admin/landing?tab=templates', permission: 'config.manage' },
  { label: 'Get a QR code for a form', href: '/admin/landing?tab=sharing', permission: 'config.manage' },
  { label: 'Write an offer letter template', href: '/admin/printables?edit=new', permission: 'config.manage' },
  { label: 'Write a report', href: '/admin/reports?edit=new', permission: 'report.manage' },
  { label: 'Build an application form', href: '/admin/applications?tab=forms&edit=new', permission: 'config.manage' },
  { label: 'Set fees for a course', href: '/admin/applications?tab=fees', permission: 'config.manage' },
  { label: 'Re-open a field on submitted applications', href: '/admin/applications?tab=reopen', permission: 'application.manage' },
  { label: 'Saved reports', href: '/reports?tab=saved', permission: 'report.view' },
  { label: 'Invite a colleague', href: '/admin/users', permission: 'user.manage' },
  { label: 'Connect an integration', href: '/admin/integrations', permission: 'config.manage' },
  { label: 'Map a phone number to a counsellor', href: '/admin/telephony?tab=numbers', permission: 'config.manage' },
  { label: 'Add a variable or secret', href: '/admin/variables?edit=new', permission: 'config.manage' },
];

/**
 * The desktop rail: edMission's sixteen icon destinations, in its order, so the team finds each one where it was.
 * Everything else (setup, duplicates, finance cases...) stays reachable through search (the first icon) and the
 * phone menu. Where a destination has no page of the same name here, the nearest equivalent is linked and noted.
 */
const RAIL: { href: string; label: string; icon: string; permission: string; color: string; count?: Item['count'] }[] = [
  { href: '/reports', label: 'Overview', icon: 'dashboard', permission: 'report.view', color: '#f59e0b' },
  { href: '/insights', label: 'Dashboard', icon: 'attribution', permission: 'report.view', color: '#3b6fb6' },
  { href: '/leads', label: 'Leads', icon: 'leads', permission: 'lead.view', color: '#e11d48' },
  { href: '/raw-leads', label: 'Raw Leads', icon: 'raw', permission: 'lead.view', color: '#7c3aed', count: 'raw' },
  { href: '/referrals', label: 'Sources', icon: 'attribution', permission: 'lead.view', color: '#0ea5e9' },
  { href: '/applications', label: 'Applications', icon: 'applications', permission: 'application.view', color: '#16a34a' },
  { href: '/communications', label: 'Communications', icon: 'comms', permission: 'lead.view', color: '#ca8a04' },
  { href: '/calendar', label: 'Calendar', icon: 'calendar', permission: 'lead.view', color: '#475569' },
  { href: '/queries', label: 'Queries', icon: 'queries', permission: 'lead.view', color: '#ea580c', count: 'queries' },
  { href: '/inbox', label: 'WhatsApp', icon: 'whatsapp', permission: 'lead.view', color: '#16a34a', count: 'whatsapp' },
  { href: '/chat', label: 'Chatbot', icon: 'chatbot', permission: 'lead.view', color: '#2563eb' },
  { href: '/coupons', label: 'Coupons', icon: 'coupons', permission: 'payment.view', color: '#f59e0b' },
  { href: '/payments', label: 'Payments', icon: 'payments', permission: 'payment.view', color: '#475569' },
  { href: '/bulk-actions', label: 'Bulk Action Logs', icon: 'bulk', permission: 'lead.bulk', color: '#2563eb' },
  { href: '/support', label: 'Support', icon: 'support', permission: 'config.view', color: '#0ea5e9' },
  { href: '/audit', label: 'Audit Log', icon: 'audit', permission: 'audit.view', color: '#7c3aed' },
];

/** Kept for the tests and any caller that wants a flat list of routes. */
export const CRM_NAV: [string, string][] = NAV.filter((g) => !g.adminOnly)
  .flatMap((g) => g.items.map((i) => [i.href, i.label] as [string, string]));
export const ADMIN_NAV: [string, string][] = NAV.filter((g) => g.adminOnly)
  .flatMap((g) => g.items.map((i) => [i.href, i.label] as [string, string]));

async function signOut() {
  'use server';
  await destroySession();
  redirect('/login');
}

export interface Principal {
  firstName: string; lastName?: string | null; roleName: string;
  organizationId?: string; membershipId?: string; scope?: string;
  permissions?: Set<string>;
}

/**
 * Badge counts. One round trip for all of them, and only the ones the caller can
 * actually act on — a counsellor has no business seeing the org's dead-letter count.
 */
async function navCounts(p: Principal): Promise<Record<string, { n: number; alert?: boolean }>> {
  if (!p.organizationId) return {};
  const admin = p.permissions?.has('config.view') ?? false;
  try {
    const r = (await pool.query(
      `SELECT
         (SELECT count(*) FROM followups f
           WHERE f.organization_id = $1 AND f.status = 'pending' AND f.due_at < now()
             AND ($2::uuid IS NULL OR f.assignee_id = $2))::int AS followups,
         (SELECT count(*) FROM queries q
           WHERE q.organization_id = $1 AND q.status <> 'closed' AND q.first_response_at IS NULL)::int AS queries,
         (SELECT count(DISTINCT a.lead_id) FROM lead_activities a
           WHERE a.organization_id = $1 AND a.type = 'whatsapp' AND a.direction = 'incoming'
             AND a.occurred_at > now() - interval '7 days')::int AS whatsapp,
         (SELECT count(*) FROM leads l JOIN journeys j ON j.id = l.journey_id AND j.key = 'raw'
           WHERE l.organization_id = $1 AND l.deleted_at IS NULL)::int AS raw,
         (SELECT count(*) FROM jobs WHERE organization_id = $1 AND state = 'dead')::int AS jobs,
         (SELECT count(*) FROM notifications n WHERE n.membership_id = $3 AND n.read_at IS NULL)::int AS unread`,
      [p.organizationId, p.scope === 'own' ? p.membershipId ?? null : null, p.membershipId],
    )).rows[0];
    return {
      followups: { n: Number(r.followups), alert: Number(r.followups) > 0 },
      queries: { n: Number(r.queries), alert: Number(r.queries) > 0 },
      whatsapp: { n: Number(r.whatsapp) },
      raw: { n: Number(r.raw) },
      notifications: { n: Number(r.unread), alert: Number(r.unread) > 0 },
      ...(admin ? { jobs: { n: Number(r.jobs), alert: Number(r.jobs) > 0 } } : {}),
    };
  } catch {
    // Navigation must render even if a count query fails; a missing badge is a far
    // smaller problem than a sidebar that throws.
    return {};
  }
}

function initials(p: Principal) {
  return `${p.firstName?.[0] ?? ''}${p.lastName?.[0] ?? ''}`.toUpperCase() || 'U';
}

export async function Shell({
  active, title, subtitle, actions, principal, children,
}: {
  active: string; title: string; subtitle?: string;
  actions?: ReactNode;
  principal?: Principal | null;
  children: ReactNode;
}) {
  const counts = principal ? await navCounts(principal) : {};
  const can = (id: string) => principal?.permissions?.has(id) ?? false;
  const section = NAV.find((g) => g.items.some((i) => i.href === active));

  // Every screen, plus the handful of things people do rather than visit.
  const commands: Command[] = [
    ...NAV.flatMap((g) => g.items
      .filter((i) => can(i.permission))
      .map((i) => ({ id: i.href, label: i.label, group: g.label, href: i.href }))),
    ...QUICK.filter((a) => can(a.permission))
      .map((a) => ({ id: a.href, label: a.label, group: 'Actions', href: a.href, hint: a.hint })),
  ];

  // The administration screens get their own frame — module rail, section menu and a
  // light work area — so settings never compete with the working day's navigation.
  if (principal && principal.roleName !== undefined && active.startsWith('/admin')) {
    return (
      <AdminShell active={active} title={title} subtitle={subtitle} actions={actions}
        principal={principal} commands={commands}>
        {children}
      </AdminShell>
    );
  }

  return (
    <div className="shell">
      <input type="checkbox" id="railopen" className="railtoggle" aria-label="Expand the menu" />
      <aside className="rail" aria-label="Main menu">
        <Link className="rail-brand" href="/leads" title="Admissions CRM">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-128.png" alt="Admissions CRM" width={30} height={30} />
        </Link>
        <label className="rail-chip" htmlFor="railopen" title="Expand or collapse the menu" aria-hidden="true">⇥</label>
        {can('lead.view') ? <RailSearch /> : null}
        <nav className="rail-nav">
          {RAIL.filter((r) => can(r.permission)).map((r) => {
            const Icon = NAV_ICONS[r.icon] ?? NAV_ICONS.leads;
            const c = r.count ? counts[r.count] : undefined;
            return (
              <Link key={r.href} href={r.href} title={r.label} aria-label={r.label}
                className={`rl${r.href === active ? ' on' : ''}`} style={{ color: r.color }}>
                <Icon size={19} />
                <span className="rl-label">{r.label}</span>
                {c && c.n > 0 && (r.count === 'queries' || r.count === 'whatsapp') ? <span className="rl-badge">{c.n > 99 ? '99+' : c.n}</span> : null}
              </Link>
            );
          })}
        </nav>
      </aside>
      <nav className="side">
        <div className="brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-128.png" alt="" width={30} height={30} />
          <span className="word">Admissions <em>CRM</em></span>
        </div>

        {/*
          * Phone navigation.
          *
          * Twenty-eight links laid flat across a 390px screen is ten rows of chips
          * before any content begins, which is how a phone user learns to scroll past
          * the navigation rather than use it. So below the desktop breakpoint the
          * groups collapse behind a single control and the page starts at the top.
          *
          * It is a checkbox and a label rather than a button and a click handler: the
          * shell is a server component, this needs no JavaScript to work, and the
          * state survives with nothing to hydrate. The control is invisible above the
          * breakpoint, where the sidebar is simply a sidebar.
          */}
        <input type="checkbox" id="navopen" className="navtoggle" />
        <label className="navbtn" htmlFor="navopen">
          <IconMenu size={17} /><IconClose size={17} />
          <span className="open">Menu</span><span className="shut">Close</span>
        </label>

        <div className="navwrap">
        {NAV
          .map((group) => ({
            ...group,
            // Each item is kept only if this person can actually open it. A group that
            // empties out disappears with its heading rather than leaving a label over
            // nothing.
            items: group.items.filter((i) => principal?.permissions?.has(i.permission) ?? false),
          }))
          .filter((group) => group.items.length > 0)
          .map((group) => (
          <div className="navgroup" key={group.label}>
            <div className="label">{group.label}</div>
            {group.items.map((item) => {
              const Icon = NAV_ICONS[item.icon] ?? NAV_ICONS.leads;
              const c = item.count ? counts[item.count] : undefined;
              return (
                <Link key={item.href} href={item.href} className={`nav${item.href === active ? ' on' : ''}`}>
                  <Icon size={16} />
                  <span>{item.label}</span>
                  {c && c.n > 0 ? (
                    <span className={`count${c.alert ? ' alert' : ''}`}>{c.n > 999 ? '999+' : c.n}</span>
                  ) : null}
                </Link>
              );
            })}
          </div>
        ))}

        {principal ? (
          <div className="foot">
            <Link className="who" href="/profile" title="Profile, devices and sign-ins">
              <span className="avatar">{initials(principal)}</span>
              <span>
                <span className="nm">{[principal.firstName, principal.lastName].filter(Boolean).join(' ')}</span>
                <span className="rl">{principal.roleName}</span>
              </span>
            </Link>
            <form action={signOut} className="signout">
              <button type="submit"><IconLogout size={14} /> Sign out</button>
            </form>
          </div>
        ) : null}
        </div>
      </nav>

      <main className="main">
        <header className="topbar">
          <div className="crumb">
            {section ? <span className="crumb-section">{section.label}<span>/</span></span> : null}
            <b>{title}</b>
          </div>
          <div className="spacer" />
          {/* The topbar obeys the same rule as the sidebar: a control is here only if
              pressing it gets somewhere. */}
          {can('lead.view') ? (
            <form className="searchbox" action="/leads">
              <IconSearch size={15} />
              <input type="search" name="q" placeholder="Search leads by name, email or phone…" aria-label="Search leads" />
              <span className="hint" aria-hidden="true"><kbd>⌘</kbd><kbd>K</kbd></span>
            </form>
          ) : <div className="spacer" />}
          {can('lead.view') ? (
            <Link className="iconbtn" href="/notifications" aria-label={`Notifications${counts.notifications?.n ? `, ${counts.notifications.n} unread` : ''}`} title="Notifications">
              <IconBell size={17} />
              {counts.notifications?.n ? <span className="dotbadge" title={`${counts.notifications.n} unread`} /> : null}
            </Link>
          ) : null}
          {can('lead.create') ? (
            <Link className={`btn p newlead${active.startsWith('/leads') ? '' : ' phone-only'}`} href="/leads/new"><IconPlus size={15} /> New Lead</Link>
          ) : null}
          {principal ? (
            <details className="avmenu">
              <summary className="avbtn" aria-label="Account menu"><span className="avatar">{initials(principal)}</span></summary>
              <div className="avpop" role="menu">
                <div className="avwho"><b>{[principal.firstName, principal.lastName].filter(Boolean).join(' ')}</b><span>{principal.roleName}</span></div>
                <Link role="menuitem" href="/profile">Profile</Link>
                {can('config.view') ? <Link role="menuitem" href="/admin">Navigate to Admin</Link> : null}
                <Link role="menuitem" href="/notifications">Notifications{counts.notifications?.n ? <span className="count alert">{counts.notifications.n}</span> : null}</Link>
                <div className="avtheme"><span>Theme</span><ThemeToggle /></div>
                <form action={signOut}><button type="submit" role="menuitem"><IconLogout size={14} /> Log out</button></form>
              </div>
            </details>
          ) : null}
        </header>

        {/* Everything this person may open, plus the actions they repeat, behind
            one keystroke. The list is built from the same permission set that
            filters the sidebar, so it can never offer a screen that bounces. */}
        <CommandPalette commands={commands} canSearchLeads={can('lead.view')} />

        <div className="page">
          <div className="head">
            <div>
              <h1>{title}</h1>
              {subtitle ? <div className="sub">{subtitle}</div> : null}
            </div>
            {actions ? <div className="bar" style={{ margin: 0 }}>{actions}</div> : null}
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
