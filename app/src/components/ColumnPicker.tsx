'use client';

import { useState } from 'react';

export interface ColumnOpt { key: string; label: string; group: string }

/**
 * Choose and order the list's columns.
 * The shown columns are a list you can reorder; everything else is added from a grouped menu. The submitted order is the stored order.
 */
export function ColumnPicker({ all, initial }: { all: ColumnOpt[]; initial: string[] }) {
  const [shown, setShown] = useState<string[]>(initial);
  const byKey = new Map(all.map((c) => [c.key, c]));
  const groups = [...new Set(all.map((c) => c.group))];
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= shown.length) return;
    const next = shown.slice();
    [next[i], next[j]] = [next[j], next[i]];
    setShown(next);
  };
  return (
    <div className="colpick">
      {shown.map((k) => <input key={k} type="hidden" name="col" value={k} />)}
      <div className="colpick-shown">
        <strong>Shown ({shown.length})</strong>
        <ol>
          {shown.map((k, i) => (
            <li key={k}>
              <span>{byKey.get(k)?.label ?? k}</span>
              <span className="colpick-btns">
                <button type="button" aria-label={`Move ${byKey.get(k)?.label} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                <button type="button" aria-label={`Move ${byKey.get(k)?.label} down`} disabled={i === shown.length - 1} onClick={() => move(i, 1)}>↓</button>
                <button type="button" aria-label={`Hide ${byKey.get(k)?.label}`} disabled={shown.length === 1} onClick={() => setShown(shown.filter((x) => x !== k))}>✕</button>
              </span>
            </li>
          ))}
        </ol>
      </div>
      <div className="colpick-all">
        <strong>Add columns</strong>
        {groups.map((g) => (
          <fieldset key={g}>
            <legend>{g}</legend>
            {all.filter((c) => c.group === g).map((c) => (
              <label key={c.key} className="inline">
                <input type="checkbox" checked={shown.includes(c.key)}
                  onChange={(e) => setShown(e.target.checked ? [...shown, c.key] : shown.length > 1 ? shown.filter((x) => x !== c.key) : shown)} />
                <span>{c.label}</span>
              </label>
            ))}
          </fieldset>
        ))}
      </div>
    </div>
  );
}
