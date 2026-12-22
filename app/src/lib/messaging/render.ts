/**
 * Template merge.
 *
 * Templates address a lead with `{{variable}}`. The system we replaced resolved
 * whatever it recognised and left the rest in place, so leads received messages
 * that opened "Hi {{first_name}}" — the failure was invisible until a screenshot
 * came back from a parent. Here every unresolved variable is returned to the
 * caller, the preview shows it, and a send that would go out with a hole in it is
 * refused rather than delivered.
 *
 * Resolution order for `{{x}}`:
 *   0. `vars.KEY` — organisation configuration, and only that namespace;
 *   1. an explicit value the caller supplied (a payment link, an OTP);
 *   2. the variable's declared `fieldKey`, if the template names one;
 *   3. a built-in lead attribute;
 *   4. a custom field on the lead, by key;
 *   otherwise it is missing.
 */

export interface RenderedMessage {
  subject: string | null;
  body: string;
  /** Variables the template asked for and nothing could supply. */
  missing: string[];
  /** Every variable the template references, resolved or not. */
  used: string[];
}

export interface LeadMergeContext {
  first_name: string | null; last_name: string | null; full_name: string;
  email: string | null; phone: string | null; reference: string;
  stage: string | null; sub_stage: string | null;
  counsellor: string | null; counsellor_first_name: string | null;
  counsellor_email?: string | null; counsellor_phone?: string | null;
  org_name: string; course: string | null;
  custom: Record<string, string>;
  /**
   * Organisation-level configuration, addressed as `{{vars.KEY}}`. Resolved from
   * its own namespace and nothing else, so a lead field called `support_number`
   * can never shadow the configured one, and a variable can never be satisfied
   * by accident from lead data that happens to share its name.
   */
  vars?: Record<string, string>;
}

const VAR = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

type Declared = { name: string; fieldKey?: string; fallback?: string }[];

export function render(
  template: { subject?: string | null; body: string; variables?: unknown },
  ctx: LeadMergeContext,
  extra: Record<string, string | null | undefined> = {},
): RenderedMessage {
  const declared: Declared = Array.isArray(template.variables) ? (template.variables as Declared) : [];
  const byName = new Map(declared.map((d) => [d.name, d]));

  const builtin: Record<string, string | null> = {
    first_name: ctx.first_name, last_name: ctx.last_name, full_name: ctx.full_name,
    name: ctx.full_name, email: ctx.email, phone: ctx.phone,
    reference: ctx.reference, lead_id: ctx.reference,
    stage: ctx.stage, sub_stage: ctx.sub_stage,
    counsellor: ctx.counsellor, counsellor_first_name: ctx.counsellor_first_name,
    org_name: ctx.org_name, organization: ctx.org_name, course: ctx.course,
    // The names the previous CRM templates use, so a template copied from there resolves unchanged.
    'lead.first_name': ctx.first_name, 'lead.last_name': ctx.last_name, 'lead.email': ctx.email,
    'lead.taxonomy.Course': ctx.course,
    'user.first_name': ctx.counsellor_first_name, 'lead.user.first_name': ctx.counsellor_first_name,
    'user.email': ctx.counsellor_email ?? null, 'user.phone.number': ctx.counsellor_phone ?? null,
  };

  const missing = new Set<string>();
  const used = new Set<string>();

  const resolve = (name: string): string | null => {
    // A namespaced reference is answered from that namespace or not at all. Falling
    // through to lead data would mean {{vars.API_KEY}} could quietly resolve to a
    // custom field somebody created with that name.
    if (name.startsWith('vars.')) {
      const v = ctx.vars?.[name.slice(5)];
      return v === undefined || v === null || v === '' ? null : String(v);
    }
    if (Object.prototype.hasOwnProperty.call(extra, name)) {
      const v = extra[name];
      return v === undefined || v === null || v === '' ? null : String(v);
    }
    const key = byName.get(name)?.fieldKey;
    if (key && ctx.custom[key] != null) return ctx.custom[key];
    if (key && builtin[key] != null) return builtin[key];
    if (builtin[name] != null) return builtin[name];
    if (ctx.custom[name] != null) return ctx.custom[name];
    return null;
  };

  const apply = (text: string): string => text.replace(VAR, (_m, name: string) => {
    used.add(name);
    const v = resolve(name);
    if (v !== null) return v;
    // A declared fallback is what the template author chose to show when the lead has no value.
    const fb = byName.get(name)?.fallback;
    if (fb !== undefined && fb !== null) return String(fb);
    missing.add(name); return `{{${name}}}`;
  });

  const body = apply(template.body ?? '');
  const subject = template.subject ? apply(template.subject) : null;
  return { subject, body, missing: [...missing], used: [...used] };
}

/** Variables a body and subject reference, without needing a lead. For the editor. */
export function variablesIn(...texts: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const t of texts) {
    if (!t) continue;
    for (const m of t.matchAll(VAR)) out.add(m[1]);
  }
  return [...out];
}
