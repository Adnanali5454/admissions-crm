import './globals.css';
import type { ReactNode } from 'react';
import { RegisterSW } from '@/components/RegisterSW';
import { KeepScroll } from '@/components/KeepScroll';

export const metadata = {
  title: { default: 'Admissions CRM', template: '%s · Admissions CRM' },
  description: 'Admissions pipeline, end to end.',
  icons: { icon: '/icon.png', apple: '/apple-icon.png' },
  manifest: '/manifest.webmanifest',
};

export const viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#fed942' },
    { media: '(prefers-color-scheme: dark)', color: '#050d14' },
  ],
};

/**
 * The theme is applied before the first paint.
 *
 * Dark is the product's default and the stylesheet's, so this script only ever
 * has to stamp the light choice — which means someone who has never touched the
 * control loads zero extra work, and someone who chose light never sees a dark
 * flash before their choice arrives. It runs synchronously in <head>, ahead of
 * any markup, which is the only place that guarantee holds.
 *
 * It is deliberately not a cookie: reading one on the server would make every
 * route in the product dynamic in order to answer a question about colour.
 */
// Light unless the person has chosen dark (edMission's own look is light).
const THEME_BOOT = `try{if(localStorage.getItem('crm-theme')!=='dark')document.documentElement.setAttribute('data-theme','light')}catch(e){document.documentElement.setAttribute('data-theme','light')}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head><script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} /></head>
      <body>{children}<RegisterSW /><KeepScroll /></body>
    </html>
  );
}
