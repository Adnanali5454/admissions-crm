'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * "Select all N matching" for a list that pages.
 *
 * Appears once every row on the page is ticked. Choosing it sets one hidden field; the server then looks the ids up from the same
 * filter, so the browser never holds thousands of ids. Unticking any row drops back to the ticked rows only.
 */
export function SelectMatching({ total, pageRows, limit }: { total: number; pageRows: number; limit: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [allOnPage, setAllOnPage] = useState(false);
  const [matching, setMatching] = useState(false);
  const reach = Math.min(total, limit);

  useEffect(() => {
    const form = ref.current?.closest('form');
    if (!form) return;
    const sync = () => {
      const boxes = form.querySelectorAll<HTMLInputElement>('input[name="leadIds"]');
      const ticked = [...boxes].filter((b) => b.checked).length;
      const full = boxes.length > 0 && ticked === boxes.length;
      setAllOnPage(full);
      if (!full) setMatching(false);
    };
    // The header checkbox ticks the rows in its own handler, which runs after this listener: look again once it has.
    const later = () => { window.setTimeout(sync, 0); };
    form.addEventListener('change', later);
    return () => form.removeEventListener('change', later);
  }, []);

  if (total <= pageRows || (!allOnPage && !matching)) return <div ref={ref} />;
  return (
    <div ref={ref} className="note" role="status" style={{ margin: '8px 0' }}>
      <input type="hidden" name="allMatching" value={matching ? '1' : '0'} />
      {matching ? (
        <>All <strong>{reach.toLocaleString()}</strong> matching leads are selected{total > limit ? ` (the first ${limit.toLocaleString()} of ${total.toLocaleString()})` : ''}.{' '}
          <button type="button" className="btn sm ghost" onClick={() => setMatching(false)}>Select this page only</button></>
      ) : (
        <>All {pageRows} leads on this page are selected.{' '}
          <button type="button" className="btn sm" onClick={() => setMatching(true)}>
            {total > limit ? `Select the first ${limit.toLocaleString()} of ${total.toLocaleString()} matching leads` : `Select all ${total.toLocaleString()} matching leads`}
          </button></>
      )}
    </div>
  );
}
