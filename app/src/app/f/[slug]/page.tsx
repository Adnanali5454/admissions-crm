import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { loadForm, type FormField } from '@/lib/forms/definition';
import { makeStamp } from '@/lib/forms/stamp';
import { submitPublicForm } from './actions';

export const dynamic = 'force-dynamic';

type SP = Record<string, string | string[] | undefined>;

export async function generateMetadata(
  { params }: { params: Promise<{ slug: string }> },
): Promise<Metadata> {
  const form = await loadForm((await params).slug);
  if (!form) return { title: 'Not found' };
  return {
    title: `${form.headline} · ${form.organizationName}`,
    description: form.intro ?? undefined,
    // A capture page has no business in a search index; it exists to be linked to
    // from a campaign, and an indexed one collects traffic nobody attributed.
    robots: { index: false, follow: false },
  };
}

export default async function PublicFormPage({
  params, searchParams,
}: { params: Promise<{ slug: string }>; searchParams: Promise<SP> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const form = await loadForm(slug);
  if (!form) notFound();

  const one = (k: string) => {
    const v = sp[k];
    return Array.isArray(v) ? v[0] ?? '' : v ?? '';
  };
  const errors = one('err') ? one('err').split('\n').filter(Boolean) : [];
  const done = one('done') === '1';

  if (done) {
    return (
      <main className="pf">
        <div className="pf-card pf-done">
          <div className="pf-tick" aria-hidden="true">✓</div>
          <h1>{form.successHeadline}</h1>
          {form.successBody ? <p>{form.successBody}</p> : (
            <p>Someone from {form.organizationName} will be in touch shortly.</p>
          )}
        </div>
        <p className="pf-foot">{form.organizationName}</p>
      </main>
    );
  }

  if (!form.active) {
    return (
      <main className="pf">
        <div className="pf-card pf-done">
          <h1>This form is closed</h1>
          <p>{form.organizationName} is not accepting submissions through this page at the moment.</p>
        </div>
      </main>
    );
  }

  return (
    <main className="pf">
      <div className="pf-card">
        <header className="pf-head">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-128.png" alt="" width={34} height={34} />
          <span>{form.organizationName}</span>
        </header>

        <h1>{form.headline}</h1>
        {form.intro ? <p className="pf-intro">{form.intro}</p> : null}

        {errors.length ? (
          <div className="pf-errors" role="alert">
            <strong>Please check the following:</strong>
            <ul>{errors.map((e) => <li key={e}>{e}</li>)}</ul>
          </div>
        ) : null}

        <form action={submitPublicForm} className="pf-form">
          <input type="hidden" name="slug" value={form.slug} />
          {/* Signed at render. A submission that arrives faster than a person can read
              the page was not sent by one. */}
          <input type="hidden" name="t" value={makeStamp()} />

          {/* The field no person ever sees, and a naive script always fills in. Hidden
              from assistive technology as well as from sight, so it costs nobody. */}
          <div className="pf-hp" aria-hidden="true">
            <label htmlFor="website">Leave this empty</label>
            <input id="website" type="text" name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
          </div>

          {form.fields.map((f) => (
            <Field key={f.id} field={f} value={one(`v.${f.id}`)} />
          ))}

          {form.courses.length ? (
            <label className="pf-label">
              <span className="pf-labeltext">What are you interested in?</span>
              <select name="courseId" defaultValue={one('courseId')}>
                <option value="">Please choose…</option>
                {form.courses.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </label>
          ) : null}

          <label className="pf-consent">
            <input type="checkbox" name="consent" required />
            <span>{form.consentText}</span>
          </label>

          <button className="pf-submit" type="submit">{form.submitLabel}</button>
        </form>
      </div>
      <p className="pf-foot">{form.organizationName}</p>
    </main>
  );
}

function Field({ field, value }: { field: FormField; value: string }) {
  const options = field.validation?.options ?? [];
  const name = `v.${field.id}`;
  const id = `f-${field.id}`;

  const control = (() => {
    if (field.type === 'boolean') {
      return <input id={id} type="checkbox" name={name} defaultChecked={value === 'on'} />;
    }
    if ((field.type === 'select' || field.type === 'taxonomy') && options.length) {
      return (
        <select id={id} name={name} defaultValue={value} required={field.required}>
          <option value="">Please choose…</option>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    }
    if (field.type === 'multiselect' && options.length) {
      // Checkboxes rather than a multiple select: no modifier keys, works on a phone,
      // and what is chosen is visible without scrolling.
      const picked = value.split(',').map((x) => x.trim());
      return (
        <span className="pf-checks">
          {options.map((o) => (
            <label key={o.value} className="pf-check">
              <input type="checkbox" name={name} value={o.value} defaultChecked={picked.includes(o.value)} />
              <span>{o.label}</span>
            </label>
          ))}
        </span>
      );
    }
    if (field.type === 'textarea') {
      return <textarea id={id} name={name} rows={4} defaultValue={value} required={field.required} />;
    }
    const type = field.type === 'email' ? 'email'
      : field.type === 'phone' ? 'tel'
      : field.type === 'number' ? 'number'
      : field.type === 'date' ? 'date' : 'text';
    const autoComplete = field.id === 'first_name' ? 'given-name'
      : field.id === 'last_name' ? 'family-name'
      : field.id === 'email' ? 'email'
      : field.id === 'phone' ? 'tel' : undefined;
    return (
      <input
        id={id} type={type} name={name} defaultValue={value}
        required={field.required} autoComplete={autoComplete}
        inputMode={type === 'tel' ? 'tel' : type === 'number' ? 'numeric' : undefined}
      />
    );
  })();

  if (field.type === 'boolean') {
    return (
      <label className="pf-consent" htmlFor={id}>
        {control}
        <span>{field.label}{field.required ? ' *' : ''}</span>
      </label>
    );
  }

  return (
    <label className="pf-label" htmlFor={id}>
      <span className="pf-labeltext">
        {field.label}{field.required ? <span className="pf-req" aria-hidden="true">*</span> : null}
      </span>
      {control}
    </label>
  );
}
