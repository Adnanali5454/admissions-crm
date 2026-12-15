'use client';

import { useState } from 'react';
import {
  OPERATORS, OPERATOR_LABELS, NULLARY_OPERATORS, RANGE_OPERATORS, LIST_OPERATORS,
  type ConditionSet, type ConditionLeaf, type FieldKind,
} from '@/lib/conditions/types';

/**
 * The advanced filter builder.
 *
 * It writes the same condition set that saved views, automation triggers and
 * report definitions consume, which is the whole point: a counsellor who can
 * describe a set of leads here has, by construction, described an audience an
 * automation can act on. The product we replaced had three separate builders with
 * three different operator sets; this is one builder over one language.
 *
 * All state is seeded from props, so the first client render is byte-identical to
 * the server render — no hydration divergence, and a filter survives a refresh
 * because it lives in the URL rather than in component state.
 */

export interface BuilderField {
  key: string; label: string; kind: FieldKind; group: string; optionsSource?: string;
}
export interface BuilderOption { value: string; label: string }

interface Props {
  fields: BuilderField[];
  options: Record<string, BuilderOption[]>;
  initial: ConditionSet;
  /** Preserved across an Apply so a filter does not silently drop the search box. */
  search?: string;
  /** The saved view currently open, if any — enables "Update this view". */
  viewId?: string;
  viewName?: string;
  canShare: boolean;
  canSave: boolean;
  saveAction?: (formData: FormData) => void | Promise<void>;
  startOpen: boolean;
  /**
   * Rendered inside someone else's form — the automation editor.
   *
   * Two things change. It emits a hidden `conditions` input instead of its own Apply
   * and Save forms, because a form inside a form is invalid HTML that browsers silently
   * rearrange; and the surrounding page owns the submit. Everything else — the fields,
   * the operators, the option lists — is identical, which is the point: a rule and a
   * saved view are written in the same language by the same control.
   */
  embedded?: boolean;
}

const EMPTY_LEAF = (key: string, kind: FieldKind): ConditionLeaf =>
  ({ key, op: OPERATORS[kind][0], value: undefined });

export function FilterBuilder(props: Props) {
  const {
    fields, options, initial, search, viewId, viewName,
    canShare, canSave, saveAction, startOpen, embedded = false,
  } = props;
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const first = fields[0];

  const [open, setOpen] = useState(startOpen || embedded);
  const [set, setSet] = useState<ConditionSet>(
    initial.any.length ? initial : { any: [] },
  );

  const groups = set.any;
  const count = groups.reduce((n, g) => n + g.all.length, 0);
  const json = JSON.stringify({ any: groups.filter((g) => g.all.length > 0) });

  // The same completeness rules the server validator applies, checked here so an
  // unfinished row is caught before it becomes a round trip and a red banner.
  const unfinished = groups.flatMap((g) => g.all).filter(incomplete).length;
  const ready = count > 0 && unfinished === 0;

  const mutate = (fn: (draft: ConditionSet) => void) => {
    const draft: ConditionSet = JSON.parse(JSON.stringify(set));
    fn(draft);
    setSet(draft);
  };

  const addGroup = () => mutate((d) => {
    if (first) d.any.push({ all: [EMPTY_LEAF(first.key, first.kind)] });
  });
  const addLeaf = (gi: number) => mutate((d) => {
    if (first) d.any[gi].all.push(EMPTY_LEAF(first.key, first.kind));
  });
  const removeLeaf = (gi: number, li: number) => mutate((d) => {
    d.any[gi].all.splice(li, 1);
    if (d.any[gi].all.length === 0) d.any.splice(gi, 1);
  });
  const setKey = (gi: number, li: number, key: string) => mutate((d) => {
    const f = byKey.get(key);
    if (!f) return;
    // Changing the field resets the operator and value: an operator valid for a date
    // is meaningless on a boolean, and carrying the old value over is how a builder
    // ends up submitting a condition that cannot compile.
    d.any[gi].all[li] = EMPTY_LEAF(key, f.kind);
  });
  const setOp = (gi: number, li: number, op: string) => mutate((d) => {
    const leaf = d.any[gi].all[li];
    leaf.op = op as ConditionLeaf['op'];
    if (NULLARY_OPERATORS.has(op)) delete leaf.value;
    else if (RANGE_OPERATORS.has(op)) leaf.value = ['', ''];
    else if (LIST_OPERATORS.has(op)) leaf.value = [];
    else leaf.value = '';
  });
  const setValue = (gi: number, li: number, value: unknown) => mutate((d) => {
    d.any[gi].all[li].value = value;
  });

  const grouped = new Map<string, BuilderField[]>();
  for (const f of fields) {
    const list = grouped.get(f.group) ?? [];
    list.push(f);
    grouped.set(f.group, list);
  }

  return (
    <div className={`fb ${open ? 'open' : ''}`}>
      <div className="fb-head">
        {embedded ? (
          <span className="fb-count">
            {count === 0 ? 'No conditions' : count === 1 ? '1 condition' : `${count} conditions`}
          </span>
        ) : (
          <button type="button" className="btn sm" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? 'Hide filter' : 'Advanced filter'}
            {count > 0 ? <span className="pill accent" style={{ marginLeft: 6 }}>{count}</span> : null}
          </button>
        )}
        {count > 0 ? (
          <span className="muted fb-summary">{summarise(set, byKey, options)}</span>
        ) : (
          <span className="muted fb-summary">
            Build a condition over any field — the same language automations and reports use.
          </span>
        )}
      </div>

      {open ? (
        <div className="fb-body">
          {groups.length === 0 ? (
            <p className="muted" style={{ margin: '0 0 10px' }}>
              No conditions yet. Every lead is shown.
            </p>
          ) : null}

          {groups.map((g, gi) => (
            <div className="fb-group" key={gi}>
              {gi > 0 ? <div className="fb-or">OR</div> : null}
              {g.all.map((leaf, li) => {
                const f = byKey.get(leaf.key);
                const kind: FieldKind = f?.kind ?? 'text';
                const ops = OPERATORS[kind] as readonly string[];
                const opts = f?.optionsSource ? options[f.optionsSource] ?? [] : [];
                return (
                  <div className={`fb-row ${incomplete(leaf) ? 'needs' : ''}`} key={li}>
                    <span className="fb-join">{li === 0 ? 'Where' : 'and'}</span>
                    <select
                      aria-label="Field" value={leaf.key}
                      onChange={(e) => setKey(gi, li, e.target.value)}
                    >
                      {[...grouped.entries()].map(([group, list]) => (
                        <optgroup key={group} label={group}>
                          {list.map((ff) => <option key={ff.key} value={ff.key}>{ff.label}</option>)}
                        </optgroup>
                      ))}
                    </select>
                    <select
                      aria-label="Operator" value={leaf.op}
                      onChange={(e) => setOp(gi, li, e.target.value)}
                    >
                      {ops.map((op) => (
                        <option key={op} value={op}>{OPERATOR_LABELS[op] ?? op}</option>
                      ))}
                    </select>
                    <ValueInput
                      kind={kind} op={leaf.op} value={leaf.value} opts={opts}
                      onChange={(v) => setValue(gi, li, v)}
                    />
                    <button
                      type="button" className="iconbtn" aria-label="Remove condition"
                      onClick={() => removeLeaf(gi, li)}
                    >×</button>
                  </div>
                );
              })}
              <button type="button" className="btn sm ghost" onClick={() => addLeaf(gi)}>+ and</button>
            </div>
          ))}

          <div className="bar" style={{ marginTop: 10, gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn sm" onClick={addGroup}>
              {groups.length === 0 ? '+ Add condition' : '+ or group'}
            </button>
            {count > 0 ? (
              <button type="button" className="btn sm ghost" onClick={() => setSet({ any: [] })}>
                Clear conditions
              </button>
            ) : null}
          </div>

          {embedded ? (
            /* The parent form submits this. No nested <form>, which browsers rearrange
               into markup nobody wrote. */
            <input type="hidden" name="conditions" value={json} />
          ) : (
          <div className="fb-actions">
            <form method="get" action="/leads" className="bar" style={{ gap: 8 }}>
              <input type="hidden" name="f" value={json} />
              {search ? <input type="hidden" name="q" value={search} /> : null}
              <button className="btn p" type="submit" disabled={!ready}>Apply filter</button>
            </form>
            <a className="btn sm ghost" href="/leads">Reset to all leads</a>
            {unfinished > 0 ? (
              <span className="muted fb-warn">
                {unfinished === 1 ? 'One condition still needs a value.' : `${unfinished} conditions still need a value.`}
              </span>
            ) : null}

            {canSave && saveAction ? (
              <form action={saveAction} className="bar fb-save" style={{ gap: 8, flexWrap: 'wrap' }}>
                <input type="hidden" name="conditions" value={json} />
                <input
                  name="name" placeholder={viewName ? viewName : 'Name this view'}
                  defaultValue={viewName ?? ''} required maxLength={80}
                  aria-label="View name" style={{ minWidth: 190 }}
                />
                {canShare ? (
                  <label className="fb-check">
                    <input type="checkbox" name="shared" /> Share with the team
                  </label>
                ) : (
                  <span className="muted">Saved as a personal view.</span>
                )}
                <button className="btn sm" type="submit" name="viewId" value="" disabled={!ready}>
                  Save as new view
                </button>
                {viewId ? (
                  <button className="btn sm" type="submit" name="viewId" value={viewId} disabled={!ready}>
                    Update &ldquo;{viewName}&rdquo;
                  </button>
                ) : null}
              </form>
            ) : null}
          </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** True when a row cannot compile yet, by the same rules the server validator uses. */
function incomplete(leaf: ConditionLeaf): boolean {
  if (NULLARY_OPERATORS.has(leaf.op)) return false;
  const v = leaf.value;
  if (RANGE_OPERATORS.has(leaf.op)) {
    return !Array.isArray(v) || v.length !== 2 || v.some((x) => x === '' || x === null || x === undefined);
  }
  if (LIST_OPERATORS.has(leaf.op)) return !Array.isArray(v) || v.length === 0;
  return v === undefined || v === null || v === '';
}

function ValueInput({ kind, op, value, opts, onChange }: {
  kind: FieldKind; op: string; value: unknown;
  opts: BuilderOption[]; onChange: (v: unknown) => void;
}) {
  if (NULLARY_OPERATORS.has(op)) return <span className="muted fb-noval">no value needed</span>;

  if (RANGE_OPERATORS.has(op)) {
    const [a, b] = Array.isArray(value) ? (value as unknown[]) : ['', ''];
    const type = kind === 'date' ? 'date' : 'number';
    return (
      <span className="fb-range">
        <input
          type={type} aria-label="From" value={String(a ?? '')}
          onChange={(e) => onChange([coerce(kind, e.target.value), b])}
        />
        <span className="muted">and</span>
        <input
          type={type} aria-label="To" value={String(b ?? '')}
          onChange={(e) => onChange([a, coerce(kind, e.target.value)])}
        />
      </span>
    );
  }

  if (LIST_OPERATORS.has(op)) {
    const selected = Array.isArray(value) ? (value as unknown[]).map(String) : [];
    if (opts.length) {
      // A checkbox set rather than <select multiple>: it needs no modifier keys, it
      // shows what is selected without scrolling, and it hydrates predictably.
      return (
        <span className="fb-checks">
          {opts.map((o) => (
            <label key={o.value} className="fb-check">
              <input
                type="checkbox" checked={selected.includes(o.value)}
                onChange={(e) => onChange(
                  e.target.checked
                    ? [...selected, o.value]
                    : selected.filter((v) => v !== o.value),
                )}
              /> {o.label}
            </label>
          ))}
        </span>
      );
    }
    return (
      <input
        aria-label="Values, comma separated" placeholder="value, value"
        value={selected.join(', ')}
        onChange={(e) => onChange(e.target.value.split(',').map((s) => s.trim()).filter(Boolean))}
      />
    );
  }

  if (opts.length) {
    const current = String(value ?? '');
    // The stored value is always present in the option list, so a view built before an
    // option was renamed still round-trips instead of silently re-pointing.
    const known = opts.some((o) => o.value === current);
    return (
      <select aria-label="Value" value={current} onChange={(e) => onChange(e.target.value)}>
        <option value="">— choose —</option>
        {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        {current && !known ? <option value={current}>{current} (no longer listed)</option> : null}
      </select>
    );
  }

  const type = kind === 'date' ? 'date' : kind === 'number' ? 'number' : 'text';
  return (
    <input
      type={type} aria-label="Value" value={String(value ?? '')}
      placeholder={op === 'in_last_days' || op === 'in_next_days' ? 'days' : 'value'}
      onChange={(e) => onChange(coerce(kind, e.target.value))}
    />
  );
}

function coerce(kind: FieldKind, raw: string): unknown {
  if (kind !== 'number') return raw;
  if (raw === '') return '';
  const n = Number(raw);
  return Number.isFinite(n) ? n : raw;
}

/** A one-line, human-readable rendering of the filter, for the collapsed header. */
function summarise(
  set: ConditionSet,
  byKey: Map<string, BuilderField>,
  options: Record<string, BuilderOption[]>,
): string {
  const label = (f: BuilderField | undefined, v: unknown): string => {
    if (v === undefined || v === null || v === '') return '';
    const list = f?.optionsSource ? options[f.optionsSource] ?? [] : [];
    const one = (x: unknown) => list.find((o) => o.value === String(x))?.label ?? String(x);
    return Array.isArray(v) ? v.map(one).join(', ') : one(v);
  };
  return set.any
    .map((g) => g.all.map((leaf) => {
      const f = byKey.get(leaf.key);
      const v = label(f, leaf.value);
      return `${f?.label ?? leaf.key} ${(OPERATOR_LABELS[leaf.op] ?? leaf.op).toLowerCase()}${v ? ` ${v}` : ''}`;
    }).join(' and '))
    .join('  OR  ');
}
