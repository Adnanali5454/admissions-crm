'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { IconSearch, IconLeads, IconCorner } from './icons';

/**
 * ⌘K.
 *
 * A CRM is a few dozen screens and a few thousand records, and the fastest path
 * to any of them is typing its name. Everything reachable from the sidebar is
 * here, plus the actions people repeat all day, plus live lead search — one box
 * instead of deciding first whether you want a page or a person.
 *
 * The command list is handed down from the shell already filtered by what this
 * person may open, so the palette can never offer a screen that would bounce
 * them. Lead results come from the same scoped endpoint the list screen uses,
 * so it cannot surface a record they are not allowed to see either.
 */

export interface Command {
  id: string;
  label: string;
  group: string;
  href: string;
  hint?: string;
}

interface LeadHit { id: string; reference: string; firstName: string | null; lastName: string | null; phone: string | null; stageName: string | null }

/** Subsequence match, the way every command palette worth using behaves: "adfrm"
 *  finds "Add form". Returns a score so better matches sort first. */
function score(haystack: string, needle: string): number {
  if (!needle) return 1;
  const h = haystack.toLowerCase(); const n = needle.toLowerCase();
  const direct = h.indexOf(n);
  if (direct === 0) return 1000;
  if (direct > 0) return 700 - direct;
  let i = 0; let hits = 0; let runs = 0; let lastAt = -2;
  for (let j = 0; j < h.length && i < n.length; j++) {
    if (h[j] === n[i]) { hits++; if (j !== lastAt + 1) runs++; lastAt = j; i++; }
  }
  if (i < n.length) return 0;
  return 400 - runs * 12 - (h.length - hits);
}

export function CommandPalette({ commands, canSearchLeads }: { commands: Command[]; canSearchLeads: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [leads, setLeads] = useState<LeadHit[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault(); setOpen((v) => !v); return;
      }
      // "/" opens it too, but not while someone is typing into something else.
      if (e.key === '/' && !open) {
        const t = e.target as HTMLElement | null;
        if (t && /^(input|textarea|select)$/i.test(t.tagName)) return;
        if (t?.isContentEditable) return;
        e.preventDefault(); setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    if (open) { setQ(''); setActive(0); setLeads([]); requestAnimationFrame(() => inputRef.current?.focus()); }
  }, [open]);

  // Lead search is debounced and abortable: every keystroke otherwise starts a
  // query that outlives its own answer and can land after a newer one.
  useEffect(() => {
    if (!open || !canSearchLeads || q.trim().length < 2) { setLeads([]); return; }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch('/api/leads', {
          method: 'POST', signal: ctl.signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ search: q.trim(), pageSize: 6 }),
        });
        if (!res.ok) return;
        const body = await res.json() as { rows?: LeadHit[] };
        setLeads(body.rows ?? []);
      } catch { /* aborted, or the network blinked; the command list still works */ }
    }, 160);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [q, open, canSearchLeads]);

  const matches = useMemo(() => {
    const scored = commands
      .map((c) => ({ c, s: Math.max(score(c.label, q), score(`${c.group} ${c.label}`, q) - 60) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, q ? 8 : 40);
    return scored.map((x) => x.c);
  }, [commands, q]);

  type Row = { key: string; href: string; label: string; sub?: string; group: string; lead?: boolean };
  const rows: Row[] = useMemo(() => [
    ...matches.map((c) => ({ key: c.id, href: c.href, label: c.label, sub: c.hint, group: c.group })),
    ...leads.map((l) => ({
      key: `lead:${l.id}`, href: `/leads/${l.id}`, group: 'Leads', lead: true,
      label: [l.firstName, l.lastName].filter(Boolean).join(' ') || l.reference,
      sub: [l.reference, l.stageName, l.phone].filter(Boolean).join(' · '),
    })),
  ], [matches, leads]);

  useEffect(() => { setActive((a) => Math.min(a, Math.max(0, rows.length - 1))); }, [rows.length]);

  const go = useCallback((href: string) => { setOpen(false); router.push(href); }, [router]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % Math.max(1, rows.length)); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + rows.length) % Math.max(1, rows.length)); return; }
    if (e.key === 'Enter') { e.preventDefault(); const r = rows[active]; if (r) go(r.href); }
  };

  // Keep the highlighted row in view when the arrow keys walk past the fold.
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!open) return null;

  let lastGroup = '';
  return (
    <div className="cmdk" role="dialog" aria-modal="true" aria-label="Command palette"
      onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
      <div className="cmdk-box" onKeyDown={onKeyDown}>
        <div className="cmdk-input">
          <IconSearch size={16} />
          <input ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }}
            placeholder={canSearchLeads ? 'Go to a screen, or find a lead…' : 'Go to a screen…'}
            aria-label="Search screens and leads" autoComplete="off" spellCheck={false} />
          <kbd>esc</kbd>
        </div>

        <div className="cmdk-list" ref={listRef}>
          {rows.length === 0 ? (
            <div className="cmdk-none">Nothing matches “{q}”.</div>
          ) : rows.map((r, i) => {
            const head = r.group !== lastGroup ? r.group : null;
            lastGroup = r.group;
            return (
              <div key={r.key}>
                {head ? <div className="cmdk-group">{head}</div> : null}
                <button type="button" className="cmdk-row" data-active={i === active}
                  onMouseMove={() => setActive(i)} onClick={() => go(r.href)}>
                  {r.lead ? <IconLeads size={14} /> : <IconCorner size={14} />}
                  <span className="l">{r.label}</span>
                  {r.sub ? <span className="s">{r.sub}</span> : null}
                </button>
              </div>
            );
          })}
        </div>

        <div className="cmdk-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
          <span><kbd>↵</kbd> open</span>
          <span><kbd>esc</kbd> close</span>
          <span className="sp" />
          <span>{rows.length} result{rows.length === 1 ? '' : 's'}</span>
        </div>
      </div>
    </div>
  );
}
