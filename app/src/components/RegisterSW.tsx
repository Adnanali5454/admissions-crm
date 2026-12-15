'use client';
import { useEffect } from 'react';
export function RegisterSW() {
  useEffect(() => { try { if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {}); } catch { /* private mode */ } }, []);
  return null;
}
