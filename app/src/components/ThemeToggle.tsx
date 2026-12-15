'use client';

import { useEffect, useState } from 'react';
import { IconSun, IconMoon } from './icons';

/**
 * Light and dark, chosen by the person rather than by their operating system.
 *
 * The stylesheet renders dark without any attribute; the inline script in the layout
 * stamps light on <html> before the first paint unless dark was chosen here.
 *
 * The choice lives in localStorage rather than a cookie on purpose: a cookie
 * would have to be read on the server, which would make every route in the
 * product dynamic to answer a question about colour.
 */
export function ThemeToggle() {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');

  // The server cannot know the stored choice, so the first paint is always the
  // default and this reconciles the button with reality immediately after.
  useEffect(() => {
    setTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
  }, []);

  const flip = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    if (next === 'light') document.documentElement.setAttribute('data-theme', 'light');
    else document.documentElement.removeAttribute('data-theme');  // dark is the stylesheet's own default
    try { localStorage.setItem('crm-theme', next); } catch { /* private window; the session still works */ }
  };

  const label = theme === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme';
  return (
    <button type="button" className="iconbtn" onClick={flip} aria-label={label} title={label}>
      {theme === 'dark' ? <IconSun size={16} /> : <IconMoon size={16} />}
    </button>
  );
}
