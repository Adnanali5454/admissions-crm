import { pool } from '@/db/client';

export interface FieldOption { value: string; label: string }

/**
 * Every option list a reference condition can be written against, loaded once.
 *
 * The filter builder, the automation builder and the report builder all ask the
 * same question — "what may this field be compared to?" — so they all ask it here.
 * In the product we replaced each builder carried its own hand-written list, which
 * is how Advanced Filters could name a sub-stage that Rules could not.
 *
 * A source that yields nothing is simply absent from the map; the builder then
 * falls back to a free-text value box rather than showing an empty dropdown.
 */
export async function loadFieldOptions(organizationId: string): Promise<Record<string, FieldOption[]>> {
  const q = async (sql: string, params: unknown[] = [organizationId]): Promise<FieldOption[]> => {
    try {
      const rows = (await pool.query(sql, params)).rows as { value: string | null; label: string | null }[];
      return rows
        .filter((r) => r.value != null && String(r.value) !== '')
        .map((r) => ({ value: String(r.value), label: r.label ?? String(r.value) }));
    } catch {
      // A missing table or column must not take the whole filter builder down with it.
      return [];
    }
  };

  const [stages, subStages, journeys, members, sources, mediums, channels, countries, states, cities] =
    await Promise.all([
      q(`SELECT id AS value, name AS label FROM stages WHERE organization_id=$1 ORDER BY sort_order, name`),
      q(`SELECT ss.id AS value, coalesce(st.name || ' › ', '') || ss.name AS label
           FROM sub_stages ss LEFT JOIN stages st ON st.id = ss.stage_id
          WHERE ss.organization_id=$1 ORDER BY st.sort_order, ss.sort_order, ss.name`),
      q(`SELECT id AS value, name AS label FROM journeys WHERE organization_id=$1 ORDER BY name`),
      q(`SELECT m.id AS value,
                NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS label
           FROM user_org_memberships m JOIN users u ON u.id = m.user_id
          WHERE m.organization_id=$1 AND m.state='active'
          ORDER BY u.first_name, u.last_name`),
      q(`SELECT id AS value, name AS label FROM sources WHERE organization_id=$1 ORDER BY name`),
      q(`SELECT id AS value, name AS label FROM mediums WHERE organization_id=$1 ORDER BY name`),
      q(`SELECT id AS value, name AS label FROM channels WHERE organization_id=$1 ORDER BY name`),
      // No country/state reference tables exist, so the options are the values actually
      // present on this org's leads — which is what a filter needs anyway.
      q(`SELECT DISTINCT country_code AS value, country_code AS label FROM leads
          WHERE organization_id=$1 AND country_code IS NOT NULL ORDER BY 1`),
      q(`SELECT DISTINCT state_code AS value, state_code AS label FROM leads
          WHERE organization_id=$1 AND state_code IS NOT NULL ORDER BY 1`),
      q(`SELECT id AS value, name AS label FROM taxonomy_nodes
          WHERE organization_id=$1 AND active AND level_ordinal=1 ORDER BY sort_order, name`),
    ]);

  const out: Record<string, FieldOption[]> = {
    stages, sub_stages: subStages, journeys, members,
    sources, mediums, channels, countries, states, cities,
  };

  // Custom select / multiselect fields carry their own option list in `validation`,
  // and taxonomy fields point at the org's taxonomy. Both are addressed as `field:<id>`.
  try {
    const fields = (await pool.query(
      `SELECT id, type, validation FROM fields
        WHERE organization_id=$1 AND active = true AND type IN ('select','multiselect','taxonomy')`,
      [organizationId],
    )).rows as { id: string; type: string; validation: { options?: { value: string; label: string }[] } }[];
    const taxonomy = (await pool.query(
      `SELECT id, name, level_ordinal FROM taxonomy_nodes
        WHERE organization_id=$1 AND active ORDER BY level_ordinal, sort_order, name`,
      [organizationId],
    )).rows as { id: string; name: string; level_ordinal: number }[];

    for (const f of fields) {
      if (f.type === 'taxonomy') {
        out[`field:${f.id}`] = taxonomy.map((t) => ({
          value: t.id, label: `${'— '.repeat(Math.max(0, t.level_ordinal - 1))}${t.name}`,
        }));
      } else {
        const opts = Array.isArray(f.validation?.options) ? f.validation.options : [];
        if (opts.length) out[`field:${f.id}`] = opts.map((o) => ({ value: String(o.value), label: o.label ?? String(o.value) }));
      }
    }
  } catch { /* custom-field options are a bonus, not a prerequisite */ }

  return out;
}
