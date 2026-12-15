'use client';

import { useEffect } from 'react';

/**
 * Keeps the page where the reader left it.
 *
 * Saving a setting or opening an editor is a form post or a link back to the same
 * screen, and the browser treats both as a fresh page: it lands at the top, and
 * whoever was working halfway down a long form has to find their place again. That
 * is the single most irritating thing about a settings screen, and it happens on
 * every click.
 *
 * So: on a submit, or a click on a link to the same path, remember how far down the
 * page was. When the new page arrives scrolled to the top, put it back. The restore
 * gives up as soon as the reader scrolls themselves, or after a few seconds, so it
 * can never fight them. A link to a different path, or to an anchor, is left alone.
 */
export function KeepScroll() {
  useEffect(() => {
    let saved: { y: number; path: string } | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;

    const stop = () => { if (timer) clearInterval(timer); timer = null; saved = null; };
    const remember = () => {
      if (window.scrollY > 0) saved = { y: window.scrollY, path: location.pathname };
      // A plain link or a native form post reloads the whole document, which takes
      // every variable with it; session storage is what survives the reload.
      try {
        if (saved) sessionStorage.setItem('crm-scroll', JSON.stringify({ ...saved, t: Date.now() }));
      } catch { /* private window: the in-memory path still covers soft navigations */ }
      begin();
    };
    const begin = () => {
      if (timer) clearInterval(timer);
      if (!saved) return;
      const target = saved;
      const until = Date.now() + 4000;
      timer = setInterval(() => {
        if (Date.now() > until || location.pathname !== target.path) return stop();
        // Arrived scrolled to the top after the action: put the reader back.
        if (window.scrollY < 4 && document.documentElement.scrollHeight >= target.y + window.innerHeight * 0.5) {
          window.scrollTo(0, target.y);
        }
      }, 60);
    };

    const onSubmit = () => remember();
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.target === '_blank' || e.defaultPrevented || e.metaKey || e.ctrlKey) return;
      const u = new URL(a.href, location.href);
      if (u.origin !== location.origin || u.pathname !== location.pathname || (u.hash && u.search === location.search)) return;
      remember();
    };

    const user = () => stop();

    // Arriving after a reload: pick up where the last page left off.
    try {
      const raw = sessionStorage.getItem('crm-scroll');
      if (raw) {
        const r = JSON.parse(raw) as { y: number; path: string; t: number };
        sessionStorage.removeItem('crm-scroll');
        if (Date.now() - r.t < 6000 && r.path === location.pathname) { saved = { y: r.y, path: r.path }; begin(); }
      }
    } catch { /* nothing stored */ }

    document.addEventListener('submit', onSubmit, true);
    document.addEventListener('click', onClick, true);
    window.addEventListener('wheel', user, { passive: true });
    window.addEventListener('touchmove', user, { passive: true });
    window.addEventListener('keydown', user);
    return () => {
      document.removeEventListener('submit', onSubmit, true);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('wheel', user);
      window.removeEventListener('touchmove', user);
      window.removeEventListener('keydown', user);
      stop();
    };
  }, []);
  return null;
}
