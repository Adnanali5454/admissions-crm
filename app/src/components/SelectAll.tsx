'use client';

/**
 * Tick or clear every row on the page.
 *
 * It walks the enclosing form rather than holding a list of ids, so it stays correct
 * whatever the page size or filter — and it deliberately does not reach beyond the
 * page. "Select all 4,000 matching" is how a mis-aimed bulk action becomes an
 * incident; if a run should cover a whole filter, that is a saved view and an
 * automation, not a checkbox.
 */
export function SelectAll({ label = 'Select page' }: { label?: string }) {
  return (
    <input
      type="checkbox" aria-label={label} title={label}
      onChange={(e) => {
        const form = e.currentTarget.closest('form');
        if (!form) return;
        form.querySelectorAll<HTMLInputElement>('input[name="leadIds"]')
          .forEach((box) => { box.checked = e.currentTarget.checked; });
      }}
    />
  );
}
