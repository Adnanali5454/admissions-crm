import type { MetadataRoute } from 'next';

/** Installable on a phone: the counsellor's day (queue, lead card, call outcome, follow-up) in a home-screen app. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Admissions CRM', short_name: 'Admissions CRM', description: 'Admissions, end to end',
    start_url: '/leads', scope: '/', display: 'standalone', orientation: 'portrait',
    background_color: '#0b0d10', theme_color: '#0b0d10',
    icons: [
      { src: '/logo-128.png', sizes: '128x128', type: 'image/png' },
      { src: '/logo-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
  };
}
