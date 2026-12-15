/**
 * The application form, as an applicant sees it.
 *
 * One page rather than a wizard, with the stored pages rendered as headed
 * sections. A multi-step form that loses everything on a refresh is worse than a
 * long one, and the honest reason most application forms are wizards is that the
 * builder had steps, not that applicants wanted them.
 */
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import Link from 'next/link';
import { loadApplicationForm, type ApplicationField } from '@/lib/applications/definition';
import { makeStamp } from '@/lib/forms/stamp';
import { submitApplicationForm } from './actions';

export const dynamic = 'force-dynamic';

type SP = Record<string, string | string[] | undefined>;

export async function generateMetadata(
  { params }: { params: Promise<{ slug: string }> },
): Promise<Metadata> {
  const form = await loadApplicationForm((await params).slug);
  if (!form) return { title: 'Not found' };
  return {
    title: `${form.name} · ${form.organizationName}`,
    description: form.intro ?? undefined,
    robots: { index: false, follow: false },
  };
}

export default async function ApplyPage({ params, searchParams }: {
  params: Promise<{ slug: string }>; searchParams: Promise<SP>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const form = await loadApplicationForm(slug);
  if (!form) notFound();

  const one = (k: string) => {
    const v = sp[k];
    return Array.isArray(v) ? v[0] ?? '' : v ?? '';
  };
  const errors = one('err') ? one('err').split('\n').filter(Boolean) : [];

  if (one('done') === '1') {
    return (
      <main className="pf">
        <div className="pf-card pf-done">
          <div className="pf-tick" aria-hidden="true">✓</div>
          <h1>Application received</h1>
          <p>
            Your reference is <strong>{one('ref')}</strong>. Keep it — it is what to quote if you
            get in touch about this application.
          </p>
          {form.successMessage ? <p>{form.successMessage}</p> : null}
          <p><Link href="/portal">Check on it any time</Link></p>
        </div>
        <p className="pf-foot">{form.organizationName}</p>
      </main>
    );
  }

  if (!form.published || !form.active) {
    return (
      <main className="pf">
        <div className="pf-card pf-done">
          <h1>Not open</h1>
          <p>{form.organizationName} is not accepting applications through this page at the moment.</p>
        </div>
      </main>
    );
  }

  if (form.allClosed) {
    return (
      <main className="pf">
        <div className="pf-card pf-done">
          <h1>Applications have closed</h1>
          <p>
            The application window for every course on this form has passed.{' '}
            {form.courses.length === 1 && form.courses[0].closesAt
              ? `${form.courses[0].label} closed on ${form.courses[0].closesAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}.`
              : null}
          </p>
        </div>
        <p className="pf-foot">{form.organizationName}</p>
      </main>
    );
  }

  const open = form.courses.filter((c) => !c.closed);

  return (
    <main className="pf">
      <div className="pf-card">
        <header className="pf-head">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-128.png" alt="" width={34} height={34} />
          <span>{form.organizationName}</span>
        </header>

        <h1>{form.name}</h1>
        {form.intro ? <p className="pf-intro">{form.intro}</p> : null}

        {errors.length ? (
          <div className="pf-errors" role="alert">
            <strong>Please check the following:</strong>
            <ul>{errors.map((e) => <li key={e}>{e}</li>)}</ul>
          </div>
        ) : null}

        <form action={submitApplicationForm} className="pf-form">
          <input type="hidden" name="slug" value={form.slug} />
          <input type="hidden" name="t" value={makeStamp()} />
          <div className="pf-hp" aria-hidden="true">
            <label htmlFor="website">Leave this empty</label>
            <input id="website" type="text" name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
          </div>

          <h2 className="pf-step">How to reach you</h2>
          <label className="pf-label" htmlFor="firstName">
            <span className="pf-labeltext">First name<span className="pf-req" aria-hidden="true">*</span></span>
            <input id="firstName" name="firstName" required autoComplete="given-name" defaultValue={one('firstName')} />
          </label>
          <label className="pf-label" htmlFor="lastName">
            <span className="pf-labeltext">Last name</span>
            <input id="lastName" name="lastName" autoComplete="family-name" defaultValue={one('lastName')} />
          </label>
          <label className="pf-label" htmlFor="email">
            <span className="pf-labeltext">Email</span>
            <input id="email" name="email" type="email" autoComplete="email" defaultValue={one('email')} />
          </label>
          <label className="pf-label" htmlFor="phone">
            <span className="pf-labeltext">Phone</span>
            <input id="phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" defaultValue={one('phone')} />
          </label>

          {open.length ? (
            <label className="pf-label" htmlFor="courseId">
              <span className="pf-labeltext">
                Applying for<span className="pf-req" aria-hidden="true">*</span>
              </span>
              <select id="courseId" name="courseId" required defaultValue={one('courseId')}>
                <option value="">Please choose…</option>
                {open.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                    {c.closesAt ? ` — closes ${c.closesAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {form.pages.map((page, i) => (
            <section key={i}>
              <h2 className="pf-step">{page.title}</h2>
              {page.fields.map((f) => <Field key={f.id} field={f} value={one(`v.${f.id}`)} />)}
            </section>
          ))}

          <label className="pf-consent">
            <input type="checkbox" name="consent" required />
            <span>
              I confirm the information above is accurate, and that {form.organizationName} may
              contact me about this application.
            </span>
          </label>

          <button className="pf-submit" type="submit">Submit application</button>
        </form>
      </div>
      <p className="pf-foot">{form.organizationName}</p>
    </main>
  );
}

function Field({ field, value }: { field: ApplicationField; value: string }) {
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
    return (
      <input id={id} type={type} name={name} defaultValue={value} required={field.required}
        inputMode={type === 'tel' ? 'tel' : type === 'number' ? 'numeric' : undefined} />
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
