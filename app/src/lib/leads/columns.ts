/**
 * The columns a lead list can show.
 *
 * Each entry carries the SQL that produces its value, so a column is data and not another branch in the page. The expressions are
 * hand-written and never built from user input: a person only ever chooses keys from this list. `core` columns are the ones the
 * list has always drawn in its own layout (they combine several values); everything else renders as one plain value.
 */

export type ColumnKind = 'text' | 'number' | 'date' | 'bool' | 'contact';

export interface LeadColumn {
  key: string;
  label: string;
  group: string;
  kind: ColumnKind;
  /** SQL for the value; absent for the core columns, which the query already selects. */
  expr?: string;
  /** SQL to sort by, when it differs from the value. */
  sort?: string;
  core?: boolean;
  /** Contact details must pass through the privacy mask. */
  pii?: 'phone' | 'email';
  /** Set on a column that belongs to one organization's form fields. */
  orgId?: string;
}

const OWNER = (col: string) =>
  `(SELECT NULLIF(trim(concat(pu.first_name,' ',coalesce(pu.last_name,''))),'') FROM user_org_memberships pm JOIN users pu ON pu.id=pm.user_id WHERE pm.id=${col})`;

export const LEAD_COLUMNS: LeadColumn[] = [
  // the original layout
  { key: 'lead', label: 'Lead', group: 'Core', kind: 'text', core: true, sort: 'l.first_name' },
  { key: 'contact', label: 'Contact', group: 'Core', kind: 'contact', core: true },
  { key: 'stage', label: 'Stage', group: 'Core', kind: 'text', core: true },
  { key: 'owner', label: 'Owner', group: 'Core', kind: 'text', core: true },
  { key: 'source', label: 'Source', group: 'Core', kind: 'text', core: true },
  { key: 'score', label: 'Score', group: 'Core', kind: 'number', core: true, sort: 's.engagement' },
  { key: 'followup', label: 'Follow-up', group: 'Core', kind: 'date', core: true, sort: 'c.next_follow_up_at' },
  { key: 'contacts24h', label: '24h', group: 'Core', kind: 'number', core: true, sort: 'c.contacts_last_24h' },
  { key: 'updated', label: 'Updated', group: 'Core', kind: 'date', core: true, sort: 'l.updated_at' },

  // identity
  { key: 'reference', label: 'Lead ID', group: 'Identity', kind: 'text', expr: 'l.reference', sort: 'l.reference' },
  { key: 'first_name', label: 'First Name', group: 'Identity', kind: 'text', expr: 'l.first_name', sort: 'l.first_name' },
  { key: 'last_name', label: 'Last Name', group: 'Identity', kind: 'text', expr: 'l.last_name', sort: 'l.last_name' },
  { key: 'email', label: 'Email', group: 'Identity', kind: 'text', expr: 'l.email', pii: 'email', sort: 'l.email' },
  { key: 'phone', label: 'Phone', group: 'Identity', kind: 'text', expr: 'l.phone', pii: 'phone', sort: 'l.phone' },
  { key: 'alternate_phone', label: 'Secondary Phone', group: 'Identity', kind: 'text', expr: 'l.alternate_phone', pii: 'phone' },
  { key: 'email_verified', label: 'Email Verified', group: 'Identity', kind: 'bool', expr: 'l.email_verified' },
  { key: 'phone_verified', label: 'Phone Verified', group: 'Identity', kind: 'bool', expr: 'l.phone_verified' },
  { key: 'lead_type', label: 'Lead Type', group: 'Identity', kind: 'text', expr: 'l.lead_type::text' },

  // pipeline
  { key: 'stage_name', label: 'Stage', group: 'Pipeline', kind: 'text', expr: 'st.name', sort: 'st.name' },
  { key: 'sub_stage', label: 'Sub Stage', group: 'Pipeline', kind: 'text', expr: 'ss.name', sort: 'ss.name' },
  { key: 'assignee', label: 'Assigned To', group: 'Pipeline', kind: 'text', expr: "NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'')", sort: 'u.first_name' },
  { key: 'previous_owner', label: 'Prev Lead Owner', group: 'Pipeline', kind: 'text', expr: OWNER('l.previous_assignee_id') },
  { key: 'is_reenquiry', label: 'Re-enquiry', group: 'Pipeline', kind: 'bool', expr: 'l.is_reenquiry' },
  { key: 'enquiries', label: 'Total Enquiries', group: 'Pipeline', kind: 'number', expr: '(SELECT count(*)::int FROM lead_sources ls WHERE ls.lead_id=l.id)' },
  { key: 'course', label: 'Most Preferred Course', group: 'Pipeline', kind: 'text',
    expr: '(SELECT tn.name FROM lead_preferences lp JOIN taxonomy_nodes tn ON tn.id=lp.taxonomy_node_id WHERE lp.lead_id=l.id ORDER BY lp.rank LIMIT 1)' },
  { key: 'aging_days', label: 'Lead Aging (Days)', group: 'Pipeline', kind: 'number', expr: 'GREATEST(0, floor(extract(epoch from (now() - l.created_at))/86400))::int', sort: '(now() - l.created_at)' },

  // attribution
  { key: 'primary_source', label: 'Primary Source', group: 'Attribution', kind: 'text', expr: 'src.name', sort: 'src.name' },
  { key: 'primary_medium', label: 'Primary Medium', group: 'Attribution', kind: 'text', expr: 'med.name', sort: 'med.name' },
  { key: 'primary_channel', label: 'Primary Channel', group: 'Attribution', kind: 'text', expr: '(SELECT name FROM channels WHERE id=l.primary_channel_id)' },
  { key: 'primary_campaign', label: 'Primary Campaign', group: 'Attribution', kind: 'text', expr: 'l.primary_campaign' },
  { key: 'creation_source', label: 'Created Via', group: 'Attribution', kind: 'text', expr: 'l.creation_source' },

  // dates
  { key: 'created_at', label: 'Created Date', group: 'Dates', kind: 'date', expr: 'l.created_at', sort: 'l.created_at' },
  { key: 'updated_at', label: 'Updated Date', group: 'Dates', kind: 'date', expr: 'l.updated_at', sort: 'l.updated_at' },
  { key: 'stage_entered_at', label: 'Stage Entered At', group: 'Dates', kind: 'date', expr: 'l.stage_entered_at', sort: 'l.stage_entered_at' },
  { key: 'owner_since', label: 'Last Assignment Date', group: 'Dates', kind: 'date', expr: 'l.owner_since', sort: 'l.owner_since' },
  { key: 'first_touch_at', label: 'First Touch', group: 'Dates', kind: 'date', expr: 'l.first_touch_at', sort: 'l.first_touch_at' },
  { key: 'last_touch_at', label: 'Last Touch', group: 'Dates', kind: 'date', expr: 'l.last_touch_at', sort: 'l.last_touch_at' },
  { key: 'next_follow_up_at', label: 'Next Follow-up Date', group: 'Dates', kind: 'date', expr: 'c.next_follow_up_at', sort: 'c.next_follow_up_at' },
  { key: 'last_call_at', label: 'Last Call Time', group: 'Dates', kind: 'date', expr: 'l.last_call_at', sort: 'l.last_call_at' },

  // score
  { key: 'engagement', label: 'Engagement Score', group: 'Score', kind: 'number', expr: 's.engagement', sort: 's.engagement' },
  { key: 'fit', label: 'Fit Score', group: 'Score', kind: 'number', expr: 's.fit', sort: 's.fit' },
  { key: 'band', label: 'Score Band', group: 'Score', kind: 'text', expr: 's.band' },

  // calls and messages
  { key: 'incoming_answered', label: 'Incoming Success Count', group: 'Calls & messages', kind: 'number', expr: 'c.incoming_answered', sort: 'c.incoming_answered' },
  { key: 'incoming_missed', label: 'Incoming Missed Count', group: 'Calls & messages', kind: 'number', expr: 'c.incoming_missed', sort: 'c.incoming_missed' },
  { key: 'outgoing_answered', label: 'Outgoing Success Count', group: 'Calls & messages', kind: 'number', expr: 'c.outgoing_answered', sort: 'c.outgoing_answered' },
  { key: 'outgoing_unanswered', label: 'Outgoing Missed Count', group: 'Calls & messages', kind: 'number', expr: 'c.outgoing_unanswered', sort: 'c.outgoing_unanswered' },
  { key: 'total_call_seconds', label: 'Total Call Duration (s)', group: 'Calls & messages', kind: 'number', expr: 'c.total_call_seconds', sort: 'c.total_call_seconds' },
  { key: 'sms_count', label: 'SMS Count', group: 'Calls & messages', kind: 'number', expr: 'c.sms_count' },
  { key: 'email_count', label: 'Email Count', group: 'Calls & messages', kind: 'number', expr: 'c.email_count' },
  { key: 'whatsapp_count', label: 'WhatsApp Message Count', group: 'Calls & messages', kind: 'number', expr: 'c.whatsapp_count' },
  { key: 'followups_completed', label: 'Followup Completed Count', group: 'Calls & messages', kind: 'number', expr: 'c.followups_completed' },
  { key: 'last_note', label: 'Last Note', group: 'Calls & messages', kind: 'text',
    expr: "(SELECT left(a.body, 120) FROM lead_activities a WHERE a.lead_id=l.id AND a.type='note_added' ORDER BY a.occurred_at DESC LIMIT 1)" },

  // the 2nd and 3rd enquiry, as the previous CRM shows them
  ...([['Secondary', 2], ['Tertiary', 3]] as const).flatMap(([name, rank]) => [
    { key: `src${rank}_source`, label: `${name} Source`, group: 'Attribution', kind: 'text' as const, expr: `(SELECT s.name FROM lead_sources ls JOIN sources s ON s.id=ls.source_id WHERE ls.lead_id=l.id AND ls.rank=${rank} ORDER BY ls.enquired_at LIMIT 1)` },
    { key: `src${rank}_channel`, label: `${name} Channel`, group: 'Attribution', kind: 'text' as const, expr: `(SELECT c2.name FROM lead_sources ls JOIN channels c2 ON c2.id=ls.channel_id WHERE ls.lead_id=l.id AND ls.rank=${rank} ORDER BY ls.enquired_at LIMIT 1)` },
    { key: `src${rank}_medium`, label: `${name} Medium`, group: 'Attribution', kind: 'text' as const, expr: `(SELECT m2.name FROM lead_sources ls JOIN mediums m2 ON m2.id=ls.medium_id WHERE ls.lead_id=l.id AND ls.rank=${rank} ORDER BY ls.enquired_at LIMIT 1)` },
    { key: `src${rank}_campaign`, label: `${name} Campaign`, group: 'Attribution', kind: 'text' as const, expr: `(SELECT ls.campaign FROM lead_sources ls WHERE ls.lead_id=l.id AND ls.rank=${rank} ORDER BY ls.enquired_at LIMIT 1)` },
  ]),
  { key: 'instagram_lead', label: 'Instagram Lead', group: 'Attribution', kind: 'bool',
    expr: "(coalesce(src.name,'') ILIKE 'instagram%' OR EXISTS (SELECT 1 FROM lead_sources ls JOIN sources s ON s.id=ls.source_id WHERE ls.lead_id=l.id AND s.name ILIKE 'instagram%'))" },
  { key: 'from_raw', label: 'Raw -> Lead', group: 'Pipeline', kind: 'bool',
    expr: "EXISTS (SELECT 1 FROM lead_activities a WHERE a.lead_id=l.id AND a.body='Promoted from raw leads')" },
  { key: 'course_type', label: 'Course Type', group: 'Pipeline', kind: 'text',
    expr: '(SELECT p.name FROM lead_preferences lp JOIN taxonomy_nodes tn ON tn.id=lp.taxonomy_node_id JOIN taxonomy_nodes p ON p.id=tn.parent_id WHERE lp.lead_id=l.id ORDER BY lp.rank LIMIT 1)' },
  { key: 'course_name', label: 'Course', group: 'Pipeline', kind: 'text',
    expr: '(SELECT tn.name FROM lead_preferences lp JOIN taxonomy_nodes tn ON tn.id=lp.taxonomy_node_id WHERE lp.lead_id=l.id ORDER BY lp.rank LIMIT 1)' },
  { key: 'last_call_type', label: 'Last Call Type', group: 'Calls & messages', kind: 'text', expr: 'c.last_call_status' },
  { key: 'last_call_duration', label: 'Last Call Duration', group: 'Calls & messages', kind: 'number',
    expr: '(SELECT ce.duration_seconds FROM call_events ce WHERE ce.lead_id=l.id ORDER BY ce.occurred_at DESC LIMIT 1)' },
];

export const COLUMN_BY_KEY = new Map<string, LeadColumn>(LEAD_COLUMNS.map((c) => [c.key, c]));
export const DEFAULT_COLUMNS = ['lead', 'contact', 'stage', 'owner', 'source', 'score', 'followup', 'contacts24h', 'updated'];

/** Keep what exists, drop duplicates, and never return an empty list. */
export function cleanColumns(keys: unknown): string[] {
  const out: string[] = [];
  for (const k of Array.isArray(keys) ? keys : []) {
    if (typeof k === 'string' && COLUMN_BY_KEY.has(k) && !out.includes(k)) out.push(k);
  }
  return out.length ? out : [...DEFAULT_COLUMNS];
}

/** The SQL select list for the non-core columns that were asked for. Keys are checked against the registry, so nothing here comes from the request. */
export function extraSelect(keys: string[]): string {
  return keys
    .map((k) => COLUMN_BY_KEY.get(k))
    .filter((c): c is LeadColumn => !!c && !c.core && !!c.expr)
    .map((c) => `(${c.expr}) AS "x_${c.key}"`)
    .join(', ');
}

/** What a column sorts by, for any column the registry knows. */
export function sortExprFor(key: string): string | undefined {
  const c = COLUMN_BY_KEY.get(key);
  return c?.sort;
}
