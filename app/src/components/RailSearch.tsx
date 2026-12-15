'use client';

import { IconSearch } from './icons';

/** The rail's search icon: opens the same ⌘K palette the keyboard does. */
export function RailSearch() {
  return (
    <button type="button" className="rail-search" aria-label="Search (⌘K)" title="Search (⌘K)"
      onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true }))}>
      <IconSearch size={19} />
    </button>
  );
}
