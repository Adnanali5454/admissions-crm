/**
 * Loading an application form.
 *
 * Exactly the same discipline as the public enquiry forms: the form stores field
 * ids and a required flag, and everything else — label, type, options, validation
 * — is read from the one registry at render time. A form caching its own copy of a
 * field is a form still asking for "Course Interest" a year after somebody renamed
 * it, and still writing into a field that has been retired.
 *
 * That is the specific thing the product we replaced got wrong here, and it got it
 * wrong structurally: it kept a second registry for applications. The two had
 * already drifted — snake_case group names on one side, Title Case on the other,
 * requiredness expressed two different ways. One registry with a `contexts` array
 * is the whole fix.
 */
import { pool } from '@/db/client';
import type { FieldDef } from '@/lib/fields/validate';

export interface ApplicationField extends FieldDef {
  required: boolean;
  piiClass: string;
}

export interface ApplicationPage {
  title: string;
  fields: ApplicationField[];
}

export interface ApplicationFormDefinition {
  id: string;
  organizationId: string;
  organizationName: string;
  slug: string;
  name: string;
  intro: string | null;
  successMessage: string | null;
  published: boolean;
  active: boolean;
  showOnPortal: boolean;
  pages: ApplicationPage[];
  /** Courses this form accepts, already narrowed to the ones still open. */
  courses: { value: string; label: string; closesAt: Date | null; closed: boolean }[];
  /** True when every course this form serves has closed. */
  allClosed: boolean;
}

export async function loadApplicationForm(slug: string): Promise<ApplicationFormDefinition | null> {
  const row = (await pool.query(
    `SELECT f.*, o.name AS organization_name
       FROM application_forms f JOIN organizations o ON o.id = f.organization_id
      WHERE f.slug = $1`, [slug])).rows[0];
  if (!row) return null;

  const stored = (row.pages ?? []) as { title: string; fields: { fieldId: string; required: boolean }[] }[];
  const ids = stored.flatMap((p) => p.fields.map((f) => f.fieldId));

  const registry = ids.length
    ? (await pool.query(
        `SELECT id, key, label, type::text AS type, validation, pii_class AS "piiClass"
           FROM fields WHERE organization_id=$1 AND id = ANY($2::uuid[]) AND active`,
        [row.organization_id, ids])).rows
    : [];
  const byId = new Map(registry.map((f) => [f.id as string, f]));

  const pages: ApplicationPage[] = stored.map((p) => ({
    title: p.title,
    fields: p.fields
      // A field retired since the form was built simply stops appearing, rather
      // than rendering as a broken control or throwing on an applicant's screen.
      .filter((f) => byId.has(f.fieldId))
      .map((f) => {
        const r = byId.get(f.fieldId)!;
        return {
          id: r.id as string,
          key: r.key as string,
          label: r.label as string,
          type: r.type as string,
          validation: (r.validation ?? {}) as FieldDef['validation'],
          required: f.required,
          piiClass: (r.piiClass ?? 'none') as string,
        } as ApplicationField;
      }),
  })).filter((p) => p.fields.length);

  const nodeIds = (row.applies_to_node_ids ?? []) as string[];
  const courseRows = (await pool.query(
    `SELECT tn.id, tn.name, c.expires_at, c.opens_at
       FROM taxonomy_nodes tn
       LEFT JOIN application_cycles c
              ON c.taxonomy_node_id = tn.id AND c.organization_id = tn.organization_id
      WHERE tn.organization_id = $1 AND tn.active
        AND NOT EXISTS (SELECT 1 FROM taxonomy_nodes k WHERE k.parent_id = tn.id)
        ${nodeIds.length ? 'AND tn.id = ANY($2::uuid[])' : ''}
      ORDER BY tn.name`,
    nodeIds.length ? [row.organization_id, nodeIds] : [row.organization_id])).rows;

  const now = Date.now();
  const courses = courseRows.map((c) => {
    const closesAt = c.expires_at ? new Date(c.expires_at as string) : null;
    const opensAt = c.opens_at ? new Date(c.opens_at as string) : null;
    return {
      value: c.id as string,
      label: c.name as string,
      closesAt,
      // A cycle that has not opened is as closed as one that has expired, from the
      // point of view of somebody trying to apply today.
      closed: (!!closesAt && closesAt.getTime() < now) || (!!opensAt && opensAt.getTime() > now),
    };
  });

  return {
    id: row.id as string,
    organizationId: row.organization_id as string,
    organizationName: row.organization_name as string,
    slug: row.slug as string,
    name: row.name as string,
    intro: (row.intro as string) ?? null,
    successMessage: (row.success_message as string) ?? null,
    published: !!row.published_at,
    active: row.active === true,
    showOnPortal: row.show_on_portal === true,
    pages,
    courses,
    allClosed: courses.length > 0 && courses.every((c) => c.closed),
  };
}
