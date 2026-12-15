'use client';

import React, { useState } from 'react';

export interface PermItem { id: string; label: string; description: string; isNew: boolean; checked: boolean }

/** One permission group of the role editor: a Select All switch over a list of permissions. */
export function PermGroup({ title, items, name = 'edm' }: { title: string; items: PermItem[]; name?: string }) {
  const [on, setOn] = useState<Record<string, boolean>>(() => Object.fromEntries(items.map((i) => [i.id, i.checked])));
  const count = items.filter((i) => on[i.id]).length;
  const all = count === items.length;
  return (
    <fieldset className="adm-pgroup">
      <legend>
        <span>{title}</span>
        <span className="hash">{String(count).padStart(2, '0')}</span>
      </legend>
      <label className="adm-pitem adm-pall">
        <input type="checkbox" aria-label={`Select all in ${title}`} checked={all}
          onChange={(e) => setOn(Object.fromEntries(items.map((i) => [i.id, e.target.checked])))} />
        <span><strong>Select All</strong></span>
      </label>
      {items.map((i) => (
        <label className="adm-pitem" key={i.id}>
          <input type="checkbox" name={name} value={i.id} checked={!!on[i.id]}
            onChange={(e) => setOn({ ...on, [i.id]: e.target.checked })} />
          <span>
            <strong>{i.label}</strong>{i.isNew ? <span className="tag blue" style={{ marginLeft: 6 }}>NEW</span> : null}
            <span className="muted" style={{ display: 'block', fontSize: 12 }}>{i.description}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
