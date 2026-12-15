'use client';

/**
 * The "Search modules… ⌘K" box in the admin header. It is a button that opens the
 * same command palette the rest of the product uses, so there is one search to learn
 * and it can only ever offer screens this person is allowed to open.
 */
export function ModuleSearch() {
  const open = () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true, bubbles: true }));
  };
  return (
    <button type="button" className="adm-search" onClick={open} aria-label="Search modules">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
      </svg>
      <span>Search modules...</span>
      <kbd>⌘K</kbd>
    </button>
  );
}
