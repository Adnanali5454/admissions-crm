import type { FieldDescriptor } from './types';

/**
 * The catalogue of things a lead condition may be written against.
 *
 * Mirrors the 51 condition keys the system we replaced exposed, plus the ones it
 * was missing. Crucially, every key here is available to filters, routing rules,
 * automation triggers, segments and reports alike — in the old system the rules
 * engine could name these keys but could only ever ask whether they were equal to
 * an exact value.
 */
export const LEAD_CONDITION_FIELDS: FieldDescriptor[] = [
  // identity
  { key: 'first_name', label: 'First Name', kind: 'text', group: 'Identity', sql: { expr: 'l.first_name' } },
  { key: 'last_name', label: 'Last Name', kind: 'text', group: 'Identity', sql: { expr: 'l.last_name' } },
  { key: 'email', label: 'Email', kind: 'text', group: 'Identity', sql: { expr: 'l.email' } },
  { key: 'phone', label: 'Phone', kind: 'text', group: 'Identity', sql: { expr: 'l.phone' } },
  { key: 'alternate_phone', label: 'Secondary Phone', kind: 'text', group: 'Identity', sql: { expr: 'l.alternate_phone' } },
  { key: 'reference', label: 'Lead ID', kind: 'text', group: 'Identity', sql: { expr: 'l.reference' } },

  // verification
  { key: 'email_verified', label: 'Email Verified', kind: 'boolean', group: 'Verification', sql: { expr: 'l.email_verified' } },
  { key: 'phone_verified', label: 'Phone Verified', kind: 'boolean', group: 'Verification', sql: { expr: 'l.phone_verified' } },

  // lifecycle
  { key: 'stage', label: 'Stage', kind: 'reference', group: 'Lifecycle', optionsSource: 'stages', sql: { expr: 'l.stage_id' } },
  { key: 'sub_stage', label: 'Sub Stage', kind: 'reference', group: 'Lifecycle', optionsSource: 'sub_stages', sql: { expr: 'l.sub_stage_id' } },
  { key: 'journey', label: 'Journey', kind: 'reference', group: 'Lifecycle', optionsSource: 'journeys', sql: { expr: 'l.journey_id' } },
  { key: 'assignee', label: 'Assigned To', kind: 'reference', group: 'Lifecycle', optionsSource: 'members', sql: { expr: 'l.assignee_id' } },
  { key: 'previous_assignee', label: 'Prev Lead Owner', kind: 'reference', group: 'Lifecycle', optionsSource: 'members', sql: { expr: 'l.previous_assignee_id' } },
  { key: 'is_reenquiry', label: 'Re-enquiry', kind: 'boolean', group: 'Lifecycle', sql: { expr: 'l.is_reenquiry' } },
  { key: 'created_at', label: 'Created Date', kind: 'date', group: 'Lifecycle', sql: { expr: 'l.created_at' } },
  { key: 'updated_at', label: 'Updated Date', kind: 'date', group: 'Lifecycle', sql: { expr: 'l.updated_at' } },
  { key: 'stage_entered_at', label: 'Stage Entered At', kind: 'date', group: 'Lifecycle', sql: { expr: 'l.stage_entered_at' } },
  { key: 'contact_suppressed_at', label: 'Contact Suppressed', kind: 'date', group: 'Lifecycle', sql: { expr: 'l.contact_suppressed_at' } },

  // attribution
  { key: 'channel', label: 'Channel', kind: 'reference', group: 'Attribution', optionsSource: 'channels', sql: { expr: 'l.primary_channel_id' } },
  { key: 'source', label: 'Source', kind: 'reference', group: 'Attribution', optionsSource: 'sources', sql: { expr: 'l.primary_source_id' } },
  { key: 'medium', label: 'Medium', kind: 'reference', group: 'Attribution', optionsSource: 'mediums', sql: { expr: 'l.primary_medium_id' } },
  { key: 'campaign', label: 'Campaign', kind: 'text', group: 'Attribution', sql: { expr: 'l.primary_campaign' } },

  // geography — proper references, not free-text city names
  { key: 'country', label: 'Country', kind: 'reference', group: 'Location', optionsSource: 'countries', sql: { expr: 'l.country_code' } },
  { key: 'state', label: 'State', kind: 'reference', group: 'Location', optionsSource: 'states', sql: { expr: 'l.state_code' } },
  { key: 'city', label: 'City', kind: 'reference', group: 'Location', optionsSource: 'cities', sql: { expr: 'l.city_id' } },

  // scoring
  { key: 'score.fit', label: 'Fit Score', kind: 'number', group: 'Scoring', sql: { expr: 's.fit' } },
  { key: 'score.engagement', label: 'Engagement Score', kind: 'number', group: 'Scoring', sql: { expr: 's.engagement' } },
  { key: 'score.band', label: 'Score Band', kind: 'text', group: 'Scoring', sql: { expr: 's.band' } },

  // telephony counters
  { key: 'counters.incoming_answered', label: 'Incoming Success Count', kind: 'number', group: 'Telephony', sql: { expr: 'c.incoming_answered' } },
  { key: 'counters.incoming_missed', label: 'Incoming Missed Count', kind: 'number', group: 'Telephony', sql: { expr: 'c.incoming_missed' } },
  { key: 'counters.outgoing_answered', label: 'Outgoing Success Count', kind: 'number', group: 'Telephony', sql: { expr: 'c.outgoing_answered' } },
  { key: 'counters.outgoing_unanswered', label: 'Outgoing Missed Count', kind: 'number', group: 'Telephony', sql: { expr: 'c.outgoing_unanswered' } },
  { key: 'counters.total_call_seconds', label: 'Total Call Duration (s)', kind: 'number', group: 'Telephony', sql: { expr: 'c.total_call_seconds' } },
  { key: 'counters.last_call_at', label: 'Last Call Time', kind: 'date', group: 'Telephony', sql: { expr: 'c.last_call_at' } },
  { key: 'counters.last_call_status', label: 'Last Call Type', kind: 'text', group: 'Telephony', sql: { expr: 'c.last_call_status' } },

  // messaging counters
  { key: 'counters.sms_count', label: 'SMS Count', kind: 'number', group: 'Messaging', sql: { expr: 'c.sms_count' } },
  { key: 'counters.email_count', label: 'Email Count', kind: 'number', group: 'Messaging', sql: { expr: 'c.email_count' } },
  { key: 'counters.whatsapp_count', label: 'WhatsApp Message Count', kind: 'number', group: 'Messaging', sql: { expr: 'c.whatsapp_count' } },

  // follow-up and contact governance — none of this was expressible before
  { key: 'counters.next_follow_up_at', label: 'Next Follow-up Date', kind: 'date', group: 'Follow-up', sql: { expr: 'c.next_follow_up_at' } },
  { key: 'counters.followups_completed', label: 'Followup Completed Count', kind: 'number', group: 'Follow-up', sql: { expr: 'c.followups_completed' } },
  { key: 'counters.last_contact_at', label: 'Last Contacted', kind: 'date', group: 'Follow-up', sql: { expr: 'c.last_contact_at' } },
  { key: 'counters.contacts_last_24h', label: 'Contacts in last 24h', kind: 'number', group: 'Follow-up', sql: { expr: 'c.contacts_last_24h' } },
  { key: 'counters.contacts_last_7d', label: 'Contacts in last 7d', kind: 'number', group: 'Follow-up', sql: { expr: 'c.contacts_last_7d' } },
  { key: 'counters.last_note_at', label: 'Last Note', kind: 'date', group: 'Follow-up', sql: { expr: 'c.last_note_at' } },
];

/** Custom fields join the same catalogue, addressed by immutable field ID. */
export function customFieldDescriptor(f: {
  id: string; key: string; label: string; type: string;
}): FieldDescriptor {
  const kind =
    f.type === 'number' ? 'number'
    : f.type === 'date' ? 'date'
    : f.type === 'boolean' ? 'boolean'
    : f.type === 'multiselect' ? 'multi_reference'
    : f.type === 'select' || f.type === 'taxonomy' ? 'reference'
    : 'text';
  return {
    key: `data.${f.key}`,
    label: f.label,
    kind,
    group: 'Custom Fields',
    // Select, multiselect and taxonomy fields have a fixed option list; addressing it
    // by field id lets the filter builder offer the same picker the record uses,
    // instead of asking a counsellor to type a stored value from memory.
    ...(kind === 'reference' || kind === 'multi_reference' ? { optionsSource: `field:${f.id}` } : {}),
    // Addressed by field ID in storage; the readable key is only for the UI.
    // The id is interpolated rather than bound, because a jsonb path is part of the
    // expression, not a value — so it is checked against the uuid shape first and the
    // descriptor is refused outright otherwise. Nothing else here is interpolated.
    sql: {
      expr: `l.data->>'${f.id}'`,
      jsonb: true,
      jsonExpr: `l.data->'${f.id}'`,
    },
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function buildCatalogue(customFields: { id: string; key: string; label: string; type: string }[] = []) {
  const map = new Map<string, FieldDescriptor>();
  for (const f of LEAD_CONDITION_FIELDS) map.set(f.key, f);
  for (const cf of customFields) {
    // A field id that is not a uuid cannot be spliced into a jsonb path safely, so it
    // is dropped rather than trusted. Storage generates uuids; anything else is wrong.
    if (!UUID.test(cf.id)) continue;
    const d = customFieldDescriptor(cf);
    map.set(d.key, d);
  }
  return map;
}

/**
 * The catalogue as it actually exists for one organization: the built-in lead fields
 * plus that org's own custom fields. Every runtime caller should use this — building
 * the catalogue without custom fields is what made them unfilterable everywhere.
 */
export async function loadCatalogue(organizationId: string) {
  const { pool } = await import('@/db/client');
  const rows = (await pool.query(
    `SELECT id, key, label, type::text AS type FROM fields
      WHERE organization_id = $1 AND active = true ORDER BY label`,
    [organizationId],
  )).rows;
  return buildCatalogue(rows as { id: string; key: string; label: string; type: string }[]);
}
