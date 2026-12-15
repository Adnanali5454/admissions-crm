'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { loadForm } from '@/lib/forms/definition';
import { submitForm } from '@/lib/forms/submit';
import { verifyStamp } from '@/lib/forms/stamp';

/**
 * The public submission action.
 *
 * Deliberately free of any authentication: this is the one route in the product a
 * stranger is meant to reach. Everything that would normally be carried by a session —
 * which organization this belongs to, which attribution to apply, where the lead
 * lands — comes from the form record found by slug, never from the request.
 */
export async function submitPublicForm(formData: FormData) {
  const slug = String(formData.get('slug') ?? '');
  const form = await loadForm(slug);
  if (!form) redirect('/f/not-found');

  const values: Record<string, string> = {};
  for (const f of form.fields) {
    const raw = formData.getAll(`v.${f.id}`).map(String).filter((x) => x !== '');
    values[f.id] = f.type === 'multiselect' ? raw.join(',') : (raw[0] ?? '');
  }

  const h = await headers();
  // Behind a proxy the socket address is the proxy's. The first hop in the forwarded
  // chain is the closest thing to the caller that can be had, and it is used only for
  // rate limiting — nothing is authorised by it.
  const ip = (h.get('x-forwarded-for') ?? '').split(',')[0].trim() || h.get('x-real-ip') || null;

  const result = await submitForm(form, {
    values,
    consent: formData.get('consent') === 'on',
    honeypot: String(formData.get('website') ?? ''),
    elapsedMs: verifyStamp(String(formData.get('t') ?? '')),
    courseId: String(formData.get('courseId') ?? '') || null,
    ip,
    userAgent: h.get('user-agent'),
  });

  if (result.ok) {
    if (form.redirectUrl) redirect(form.redirectUrl);
    redirect(`/f/${form.slug}?done=1`);
  }

  // The typed values are handed back so nobody has to fill the form in twice because
  // one field was wrong. Errors are shown against the form, not on a dead-end page.
  const back = new URLSearchParams({ err: result.errors.slice(0, 4).join('\n') });
  for (const [k, v] of Object.entries(values)) if (v) back.set(`v.${k}`, v);
  if (formData.get('courseId')) back.set('courseId', String(formData.get('courseId')));
  redirect(`/f/${form.slug}?${back.toString()}`);
}
