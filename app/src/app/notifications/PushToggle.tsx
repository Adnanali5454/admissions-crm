'use client';
import { useEffect, useState } from 'react';

/** Browser notifications for this device. No personal data is put in the notification text. */
export function PushToggle() {
  const [state, setState] = useState<string>('unsupported');
  useEffect(() => {
    try { if ('Notification' in window) setState(Notification.permission); } catch { /* private mode */ }
  }, []);
  if (state === 'unsupported') return <p className="muted">This browser does not support notifications.</p>;
  return (
    <p>
      Browser notifications: <b>{state}</b>{' '}
      {state === 'default' ? (
        <button type="button" className="btn sm" onClick={async () => {
          try { setState(await Notification.requestPermission()); } catch { /* ignore */ }
        }}>Allow on this device</button>
      ) : null}
    </p>
  );
}
