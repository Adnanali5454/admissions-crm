import Link from 'next/link';
import type { ReactNode } from 'react';
import { NAV_ICONS } from './icons';
import { ModuleSearch } from './ModuleSearch';
import { CommandPalette, type Command } from './CommandPalette';

/**
 * The administration frame.
 *
 * Three columns, as in the product this replaces: a narrow rail of modules, a menu of
 * the screens inside the chosen module, and the work itself. Twenty-odd settings screens
 * in one flat list is a list nobody can scan; eight modules with a handful of screens
 * each is something a new administrator can learn in a minute.
 *
 * Every item names the permission that opens it, and a module with nothing this person
 * may open disappears from the rail rather than leading to a bounce.
 */
export type AdminItem = { href: string; label: string; icon: string; permission: string };
export type AdminSection = { key: string; label: string; icon: string; items: AdminItem[] };

export const ADMIN_SECTIONS: AdminSection[] = [
  {
    key: 'crm', label: 'CRM Settings', icon: 'org',
    items: [
      { href: '/admin', label: 'Organization Details', icon: 'org', permission: 'config.view' },
      { href: '/admin/taxonomy', label: 'Taxonomy', icon: 'taxonomy', permission: 'config.view' },
      { href: '/admin/stages', label: 'Stages', icon: 'pipeline', permission: 'config.view' },
      { href: '/admin/channels', label: 'Channels', icon: 'attribution', permission: 'config.view' },
      { href: '/admin/fields', label: 'Fields', icon: 'fields', permission: 'config.view' },
      { href: '/admin/reports', label: 'Reports', icon: 'dashboard', permission: 'report.manage' },
      { href: '/admin/printables', label: 'Printable File Template', icon: 'printables', permission: 'config.manage' },
      { href: '/admin/automations', label: 'Automation', icon: 'automation', permission: 'config.view' },
      { href: '/admin/variables', label: 'Variables & Secrets', icon: 'vars', permission: 'config.manage' },
      { href: '/admin/fees', label: 'Fees & Discounts', icon: 'fees', permission: 'config.view' },
      { href: '/admin/coupons', label: 'Coupons', icon: 'coupons', permission: 'payment.view' },
      { href: '/admin/scoring', label: 'Lead Score', icon: 'scoring', permission: 'config.view' },
      { href: '/admin/forms', label: 'Forms', icon: 'forms', permission: 'config.view' },
      { href: '/admin/landing', label: 'Landing Pages', icon: 'forms', permission: 'config.manage' },
      { href: '/admin/applications', label: 'Applications & Portal', icon: 'applications', permission: 'config.manage' },
      { href: '/admin/import', label: 'Import', icon: 'import', permission: 'lead.bulk' },
    ],
  },
  {
    key: 'users', label: 'Users', icon: 'users',
    items: [
      { href: '/admin/users', label: 'Users', icon: 'users', permission: 'user.manage' },
      { href: '/admin/permissions', label: 'Roles', icon: 'roles', permission: 'user.manage' },
      { href: '/admin/groups', label: 'Groups', icon: 'users', permission: 'group.manage' },
      { href: '/admin/access', label: 'Access & Intake', icon: 'integrations', permission: 'config.manage' },
    ],
  },
  {
    key: 'integrations', label: 'Integrations', icon: 'integrations',
    items: [
      { href: '/admin/integrations', label: 'Provider Integration', icon: 'integrations', permission: 'config.manage' },
      { href: '/admin/integrations?view=ads', label: 'Ads Integrations', icon: 'attribution', permission: 'config.manage' },
      { href: '/admin/integrations?view=payments', label: 'Payment Integration', icon: 'payments', permission: 'config.manage' },
      { href: '/admin/adspend', label: 'Ad Spend', icon: 'attribution', permission: 'report.manage' },
    ],
  },
  {
    key: 'comms', label: 'Communications', icon: 'comms',
    items: [
      { href: '/admin/templates', label: 'Templates', icon: 'templates', permission: 'config.view' },
      { href: '/admin/communications', label: 'Messaging Setup', icon: 'comms', permission: 'config.manage' },
      { href: '/admin/telephony', label: 'IVR', icon: 'comms', permission: 'config.manage' },
    ],
  },
  {
    key: 'logs', label: 'Logs & Health', icon: 'audit',
    items: [
      { href: '/admin/jobs', label: 'Jobs', icon: 'jobs', permission: 'config.manage' },
      { href: '/admin/privacy', label: 'Privacy & Controls', icon: 'audit', permission: 'config.manage' },
      { href: '/admin/audit', label: 'Audit Log', icon: 'audit', permission: 'audit.view' },
      { href: '/admin/support', label: 'System Health', icon: 'support', permission: 'config.view' },
    ],
  },
];

const SEARCH_ONLY: AdminItem[] = [];

/** Every admin screen as a flat list — used by the tests and the module search. */
export const ADMIN_ITEMS: AdminItem[] = [...ADMIN_SECTIONS.flatMap((s) => s.items), ...SEARCH_ONLY];

function initials(p: { firstName: string; lastName?: string | null }) {
  return `${p.firstName?.[0] ?? ''}${p.lastName?.[0] ?? ''}`.toUpperCase() || 'U';
}

/** The item whose href equals `active`, falling back to the same path without a query. */
export function findAdminItem(active: string) {
  const path = active.split('?')[0];
  for (const s of ADMIN_SECTIONS) {
    const exact = s.items.find((i) => i.href === active);
    if (exact) return { section: s, item: exact };
  }
  for (const s of ADMIN_SECTIONS) {
    const byPath = s.items.find((i) => i.href.split('?')[0] === path);
    if (byPath) return { section: s, item: byPath };
  }
  return null;
}

export function AdminShell({
  active, title, subtitle, actions, principal, commands, children,
}: {
  active: string; title: string; subtitle?: string; actions?: ReactNode;
  principal: { firstName: string; lastName?: string | null; roleName: string; permissions?: Set<string> };
  commands: Command[];
  children: ReactNode;
}) {
  const can = (id: string) => principal.permissions?.has(id) ?? false;
  const sections = ADMIN_SECTIONS
    .map((s) => ({ ...s, items: s.items.filter((i) => can(i.permission)) }))
    .filter((s) => s.items.length > 0);
  const found = findAdminItem(active);
  const current = sections.find((s) => s.key === found?.section.key) ?? sections[0];

  return (
    <div className="adm">
      <nav className="adm-rail" aria-label="Administration modules">
        <Link href="/leads" className="adm-logo" title="Back to the CRM" aria-label="Back to the CRM">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-128.png" alt="" width={28} height={28} />
        </Link>
        {sections.map((s) => {
          const Icon = NAV_ICONS[s.icon] ?? NAV_ICONS.org;
          return (
            <Link key={s.key} href={s.items[0].href} title={s.label} aria-label={s.label}
              className={`adm-rail-btn${s.key === current?.key ? ' on' : ''}`}>
              <Icon size={17} />
            </Link>
          );
        })}
      </nav>

      <aside className="adm-menu" aria-label={current?.label}>
        <div className="adm-menu-head">
          <span className="adm-menu-ico">
            {(() => { const Icon = NAV_ICONS[current?.icon ?? 'org'] ?? NAV_ICONS.org; return <Icon size={16} />; })()}
          </span>
          <span>{current?.label}</span>
        </div>
        <div className="adm-menu-list">
          {current?.items.map((i) => {
            const Icon = NAV_ICONS[i.icon] ?? NAV_ICONS.leads;
            const on = found?.item.href === i.href;
            return (
              <Link key={i.href} href={i.href} className={`adm-menu-item${on ? ' on' : ''}`}>
                <span className="adm-menu-item-ico"><Icon size={15} /></span>
                <span>{i.label}</span>
              </Link>
            );
          })}
        </div>
        <Link href="/leads" className="adm-back">← Back to CRM</Link>
      </aside>

      <main className="adm-main">
        <header className="adm-top">
          <h1>{title}</h1>
          <ModuleSearch />
          <Link href="/profile" className="adm-avatar" title={`${principal.firstName} · ${principal.roleName}`}>
            {initials(principal)}
          </Link>
        </header>
        <CommandPalette commands={commands} canSearchLeads={can('lead.view')} />
        <div className="adm-page">
          {subtitle || actions ? (
            <div className="adm-sub">
              {subtitle ? <p>{subtitle}</p> : <span />}
              {actions ? <div className="adm-actions">{actions}</div> : null}
            </div>
          ) : null}
          {children}
        </div>
      </main>
    </div>
  );
}
