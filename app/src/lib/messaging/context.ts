import { pool } from '@/db/client';
import type { LeadMergeContext } from './render';
import { resolveAll } from '@/lib/vars/store';

/**
 * Everything a template can address on one lead, loaded in a single query.
 *
 * Kept apart from the renderer so the merge rules can be unit-tested without a
 * database — the rules are where the mistakes live, not the SELECT.
 */
export async function mergeContext(leadId: string, organizationId: string): Promise<LeadMergeContext | null> {
  const row = (await pool.query(
    `SELECT l.first_name, l.last_name, l.email, l.phone, l.reference, l.data,
            st.name AS stage, ss.name AS sub_stage,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS counsellor,
            u.first_name AS counsellor_first_name, u.email AS counsellor_email, u.phone AS counsellor_phone,
            o.name AS org_name
       FROM leads l
       LEFT JOIN stages st ON st.id = l.stage_id
       LEFT JOIN sub_stages ss ON ss.id = l.sub_stage_id
       LEFT JOIN user_org_memberships m ON m.id = l.assignee_id
       LEFT JOIN users u ON u.id = m.user_id
       JOIN organizations o ON o.id = l.organization_id
      WHERE l.id = $1 AND l.organization_id = $2 AND l.deleted_at IS NULL`,
    [leadId, organizationId])).rows[0];
  if (!row) return null;

  // Custom values are stored against field ids; templates name fields by key, so the
  // registry is what turns one into the other. A field that was retired still resolves,
  // because a template written before the retirement should not start leaking braces.
  const fields = (await pool.query(
    `SELECT id, key, type::text AS type, validation FROM fields WHERE organization_id = $1`,
    [organizationId])).rows as {
      id: string; key: string; type: string;
      validation: { options?: { value: string; label: string }[] };
    }[];

  // Configured values travel with the context so the preview and the send resolve
  // them identically — the preview being a different code path is how "Hi {{...}}"
  // reached a parent in the system we replaced.
  const vars = await resolveAll(organizationId);

  // Course interest lives in the taxonomy preferences, not in a custom field — a
  // template asking for {{course}} means the course the lead enquired about, and
  // resolving it from anywhere else is how "Hi, about your {{course}}" gets sent.
  const pref = (await pool.query(
    `SELECT tn.name FROM lead_preferences lp
       JOIN taxonomy_nodes tn ON tn.id = lp.taxonomy_node_id
      WHERE lp.lead_id = $1 ORDER BY lp.rank LIMIT 1`, [leadId])).rows[0];

  const data = (row.data ?? {}) as Record<string, unknown>;
  const custom: Record<string, string> = {};
  for (const f of fields) {
    const raw = data[f.id];
    if (raw === undefined || raw === null || raw === '') continue;
    // A stored option value is an internal token; the message must carry the label a
    // person would recognise, not "working_professional".
    const opts = Array.isArray(f.validation?.options) ? f.validation.options : [];
    const label = (v: unknown) => opts.find((o) => String(o.value) === String(v))?.label ?? String(v);
    custom[f.key] = Array.isArray(raw) ? raw.map(label).join(', ') : label(raw);
  }

  return {
    first_name: row.first_name, last_name: row.last_name,
    full_name: [row.first_name, row.last_name].filter(Boolean).join(' ') || 'there',
    email: row.email, phone: row.phone, reference: row.reference,
    stage: row.stage, sub_stage: row.sub_stage,
    counsellor: row.counsellor, counsellor_first_name: row.counsellor_first_name,
    counsellor_email: row.counsellor_email, counsellor_phone: row.counsellor_phone,
    org_name: row.org_name,
    course: pref?.name ?? custom.taxonomy ?? custom.course ?? null,
    custom,
    vars,
  };
}

