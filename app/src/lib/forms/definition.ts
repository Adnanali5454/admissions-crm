import { pool } from '@/db/client';
import type { FieldDef } from '@/lib/fields/validate';

/**
 * Loading a public form.
 *
 * The form stores registry field ids and a required flag. Everything else about each
 * field — its label, type, options, validation — is read from the registry at render
 * time, on purpose. A form that cached its own copy of a field would keep asking for
 * "Course Interest" after the registry renamed it, and would keep collecting into a
 * field that had been retired.
 */

export interface FormField extends FieldDef {
  required: boolean;
  /** The column this writes to, for the six core fields; null for custom fields. */
  core: string | null;
  /** From the registry: none | personal | sensitive | financial. */
  piiClass: string;
}

export interface PublicFormDefinition {
  id: string;
  organizationId: string;
  slug: string;
  name: string;
  headline: string;
  intro: string | null;
  submitLabel: string;
  consentText: string;
  successHeadline: string;
  successBody: string | null;
  redirectUrl: string | null;
  active: boolean;
  campaign: string | null;
  channelGroupId: string | null;
  journeyId: string | null;
  stageId: string | null;
  assigneeId: string | null;
  taxonomyLevelOrdinal: number | null;
  organizationName: string;
  fields: FormField[];
  /** Course options, when the form offers a picker. */
  courses: { value: string; label: string }[];
}

/**
 * The six fields that live in columns rather than in the JSONB blob. A form always
 * asks for a name and a way to reach the person; the registry supplies the rest.
 */
export const CORE_FORM_FIELDS: Record<string, { label: string; type: string; column: string }> = {
  first_name: { label: 'First name', type: 'text', column: 'first_name' },
  last_name: { label: 'Last name', type: 'text', column: 'last_name' },
  email: { label: 'Email', type: 'email', column: 'email' },
  phone: { label: 'Phone', type: 'phone', column: 'phone' },
  alternate_phone: { label: 'Alternative phone', type: 'phone', column: 'alternate_phone' },
  city: { label: 'City', type: 'text', column: 'city_id' },
};

export async function loadForm(slug: string): Promise<PublicFormDefinition | null> {
  const row = (await pool.query(
    `SELECT f.*, o.name AS organization_name
       FROM public_forms f JOIN organizations o ON o.id = f.organization_id
      WHERE f.slug = $1`, [slug])).rows[0];
  if (!row) return null;
  return hydrate(row);
}

export async function loadFormById(id: string, organizationId: string): Promise<PublicFormDefinition | null> {
  const row = (await pool.query(
    `SELECT f.*, o.name AS organization_name
       FROM public_forms f JOIN organizations o ON o.id = f.organization_id
      WHERE f.id = $1 AND f.organization_id = $2`, [id, organizationId])).rows[0];
  if (!row) return null;
  return hydrate(row);
}

async function hydrate(row: Record<string, unknown>): Promise<PublicFormDefinition> {
  const chosen = (row.fields ?? []) as { fieldId: string; required?: boolean }[];
  const organizationId = String(row.organization_id);

  const registry = (await pool.query(
    `SELECT id, key, label, type::text AS type, validation, active, pii_class AS "piiClass"
       FROM fields WHERE organization_id = $1`, [organizationId])).rows as
    (FieldDef & { active: boolean; piiClass: string })[];
  const byId = new Map(registry.map((f) => [f.id, f]));

  const fields: FormField[] = [];
  for (const c of chosen) {
    // A core field is addressed by its own name rather than by a registry id, because
    // first_name and phone are columns on the lead, not custom values.
    const core = CORE_FORM_FIELDS[c.fieldId];
    if (core) {
      fields.push({
        id: c.fieldId, key: c.fieldId, label: core.label, type: core.type,
        validation: null, required: c.required === true, core: core.column,
        piiClass: c.fieldId === 'first_name' || c.fieldId === 'last_name' ? 'none' : 'personal',
      });
      continue;
    }
    const def = byId.get(c.fieldId);
    // A retired field stops appearing rather than quietly collecting into a column
    // nothing reads any more.
    if (!def || !def.active) continue;
    fields.push({ ...def, required: c.required === true, core: null, piiClass: def.piiClass ?? 'none' });
  }

  let courses: { value: string; label: string }[] = [];
  if (row.taxonomy_level_ordinal != null) {
    courses = ((await pool.query(
      `SELECT id AS value, name AS label FROM taxonomy_nodes
        WHERE organization_id = $1 AND level_ordinal = $2 AND active = true
        ORDER BY sort_order, name`,
      [organizationId, row.taxonomy_level_ordinal])).rows as { value: string; label: string }[]);
  }

  return {
    id: String(row.id), organizationId, slug: String(row.slug), name: String(row.name),
    headline: String(row.headline), intro: (row.intro as string) ?? null,
    submitLabel: String(row.submit_label), consentText: String(row.consent_text),
    successHeadline: String(row.success_headline), successBody: (row.success_body as string) ?? null,
    redirectUrl: (row.redirect_url as string) ?? null, active: row.active === true,
    campaign: (row.campaign as string) ?? null,
    channelGroupId: (row.channel_group_id as string) ?? null,
    journeyId: (row.journey_id as string) ?? null,
    stageId: (row.stage_id as string) ?? null,
    assigneeId: (row.assignee_id as string) ?? null,
    taxonomyLevelOrdinal: (row.taxonomy_level_ordinal as number) ?? null,
    organizationName: String(row.organization_name),
    fields, courses,
  };
}

/** A slug that is safe in a URL and recognisable in a marketing brief. */
export function toSlug(raw: string): string {
  return raw.toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}
