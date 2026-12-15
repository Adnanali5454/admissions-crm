'use server';

import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { loadApplicationForm } from '@/lib/applications/definition';
import { submitApplication } from '@/lib/applications/submit';
import { verifyStamp } from '@/lib/forms/stamp';

/**
 * An application arriving from a stranger's browser.
 *
 * The values are echoed back into the URL on a refusal so nobody retypes a form
 * they have already filled in — which is the difference between a validation
 * message and an abandoned application.
 */
export async function submitApplicationForm(formData: FormData) {
  const slug = String(formData.get('slug') ?? '');
  const form = await loadApplicationForm(slug);
  if (!form) redirect('/apply/' + encodeURIComponent(slug));

  const values: Record<string, string> = {};
  for (const [k, v] of formData.entries()) {
    if (!k.startsWith('v.')) continue;
    const id = k.slice(2);
    const val = String(v);
    // Multi-select arrives as repeated keys; joined here the same way the registry
    // validator and the fee resolver both expect to read it.
    values[id] = values[id] ? `${values[id]},${val}` : val;
  }

  const h = await headers();
  const stamp = String(formData.get('t') ?? '');

  const result = await submitApplication(form, {
    values,
    courseId: String(formData.get('courseId') ?? '').trim() || null,
    firstName: String(formData.get('firstName') ?? ''),
    lastName: String(formData.get('lastName') ?? ''),
    email: String(formData.get('email') ?? ''),
    phone: String(formData.get('phone') ?? ''),
    consent: formData.get('consent') === 'on',
    honeypot: String(formData.get('website') ?? ''),
    elapsedMs: stamp ? verifyStamp(stamp) : null,
    ip: h.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null,
    userAgent: h.get('user-agent'),
  });

  if (!result.ok) {
    const echo = new URLSearchParams();
    echo.set('err', result.errors.join('\n'));
    for (const [k, v] of Object.entries(values)) if (v) echo.set(`v.${k}`, v);
    for (const k of ['firstName', 'lastName', 'email', 'phone', 'courseId']) {
      const v = String(formData.get(k) ?? '');
      if (v) echo.set(k, v);
    }
    redirect(`/apply/${form.slug}?${echo.toString()}`);
  }

  redirect(`/apply/${form.slug}?done=1&ref=${encodeURIComponent(result.reference)}`);
}
