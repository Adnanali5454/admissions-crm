'use client';

import React, { useEffect, useRef, useState } from 'react';

/** Six single-digit boxes that behave as one code field: typing advances, backspace retreats, paste fills all six. */
export function OtpBoxes({ formId }: { formId: string }) {
  const [digits, setDigitsState] = useState<string[]>(Array(6).fill(''));
  // Fast typing delivers the next key before React re-renders, so the live value is kept in a ref.
  const live = useRef<string[]>(Array(6).fill(''));
  const setDigits = (d: string[]) => { live.current = d; setDigitsState(d); };
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  // Submit only after the hidden field has re-rendered with all six digits.
  const sent = useRef(false);
  useEffect(() => {
    if (digits.every(Boolean) && !sent.current) {
      sent.current = true;
      (document.getElementById(formId) as HTMLFormElement | null)?.requestSubmit();
    }
  }, [digits, formId]);
  const set = (i: number, v: string) => {
    const d = live.current.slice(); d[i] = v; setDigits(d);
    return d;
  };
  return (
    <div className="otp-boxes">
      <input type="hidden" name="code" value={digits.join('')} />
      {digits.map((d, i) => (
        <input key={i} ref={(el) => { refs.current[i] = el; }} className="otp-box" aria-label={`Digit ${i + 1}`}
          inputMode="numeric" autoComplete={i === 0 ? 'one-time-code' : 'off'} maxLength={1} value={d} autoFocus={i === 0}
          onChange={(e) => {
            const v = e.target.value.replace(/\D/g, '').slice(-1);
            const next = set(i, v);
            if (v && i < 5) refs.current[i + 1]?.focus();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Backspace' && !live.current[i] && i > 0) refs.current[i - 1]?.focus();
            if (e.key === 'ArrowLeft' && i > 0) refs.current[i - 1]?.focus();
            if (e.key === 'ArrowRight' && i < 5) refs.current[i + 1]?.focus();
          }}
          onPaste={(e) => {
            const t = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
            if (!t) return;
            e.preventDefault();
            const next = Array.from({ length: 6 }, (_, k) => t[k] ?? '');
            setDigits(next);
            refs.current[Math.min(t.length, 5)]?.focus();
          }} />
      ))}
    </div>
  );
}
