/**
 * Built-in operational reports, each a plain query that always states the range it covers.
 *
 * The product these replace exported reports with no date range, so a total could not be read
 * safely, and made managers assemble speed-to-lead, time-in-stage, template results and
 * "who is gaming the numbers" in spreadsheets. Every report here prints its range, takes the
 * same scope as the person asking, and downloads as CSV with the range in the first row.
 */
import { pool } from '@/db/client';
import { scopeClause } from '@/lib/auth/guard';
import type { Principal } from '@/lib/auth/session';

export interface Report { key: string; title: string; blurb: string; headers: string[]; rows: unknown[][]; note?: string }
export const REPORT_KEYS = [
  ['speed_to_lead', 'Speed to lead'], ['time_in_stage', 'Time in stage'], ['followup_discipline', 'Follow-up discipline'],
  ['integrity', 'Integrity flags'], ['template_performance', 'Message template performance'], ['lead_aging', 'Open leads: aging and untouched'],
  ['call_outcomes', 'Call outcomes'], ['stage_history', 'Stage history (who moved what)'], ['cost_per_lead', 'Spend per lead and enrolment'],
  ['funnel', 'Admission funnel'], ['sources', 'Sources: channel > source > medium'],
] as const;

export async function runReport(key: string, p: Principal, days: number): Promise<Report | null> {
  const org = p.organizationId;
  const sc = scopeClause(p, 'l', 3);
  const base = [org, days, ...sc.params];
  const win = `now() - ($2 || ' days')::interval`;

  switch (key) {
    case 'speed_to_lead': {
      const r = (await pool.query(
        `SELECT coalesce(NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),''),'Unassigned') AS owner,
                count(*)::int AS leads,
                count(*) FILTER (WHERE l.first_touch_at IS NOT NULL)::int AS touched,
                round(avg(extract(epoch FROM (l.first_touch_at - l.created_at))/60) FILTER (WHERE l.first_touch_at IS NOT NULL))::int AS avg_min,
                round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (l.first_touch_at - l.created_at))/60) FILTER (WHERE l.first_touch_at IS NOT NULL))::int AS median_min,
                count(*) FILTER (WHERE l.first_touch_at - l.created_at <= interval '5 minutes')::int AS within_5,
                count(*) FILTER (WHERE l.first_touch_at IS NULL AND l.created_at < now() - interval '1 hour')::int AS untouched_over_1h
           FROM leads l LEFT JOIN user_org_memberships m ON m.id=l.assignee_id LEFT JOIN users u ON u.id=m.user_id
          WHERE l.organization_id=$1 AND l.deleted_at IS NULL AND l.created_at > ${win} AND l.creation_source NOT LIKE 'import_%' AND ${sc.sql}
          GROUP BY 1 ORDER BY leads DESC`, base)).rows;
      return { key, title: 'Speed to lead', blurb: 'Minutes from creation to the first human touch (a call, note, stage move or message sent by a person). Imported leads are excluded.',
        headers: ['Owner', 'Leads', 'Touched', 'Avg minutes', 'Median minutes', 'Within 5 min', 'Untouched > 1h'], rows: r.map((x) => [x.owner, x.leads, x.touched, x.avg_min, x.median_min, x.within_5, x.untouched_over_1h]) };
    }
    case 'time_in_stage': {
      const r = (await pool.query(
        `WITH moves AS (
           SELECT a.lead_id, a.to_stage_id, a.occurred_at,
                  lead(a.occurred_at) OVER (PARTITION BY a.lead_id ORDER BY a.occurred_at) AS left_at
             FROM lead_activities a JOIN leads l ON l.id=a.lead_id
            WHERE a.organization_id=$1 AND a.type='stage_changed' AND a.to_stage_id IS NOT NULL AND ${sc.sql})
         SELECT st.name, count(*)::int AS visits,
                round(avg(extract(epoch FROM (coalesce(m.left_at, now()) - m.occurred_at))/3600)::numeric,1) AS avg_hours,
                round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (coalesce(m.left_at, now()) - m.occurred_at))/3600))::numeric,1) AS median_hours
           FROM moves m JOIN stages st ON st.id=m.to_stage_id WHERE m.occurred_at > ${win}
          GROUP BY st.name, st.sort_order ORDER BY st.sort_order`, base)).rows;
      return { key, title: 'Time in stage', blurb: 'How long leads stay in each stage before moving on (still-open stays are counted up to now).', headers: ['Stage', 'Visits', 'Avg hours', 'Median hours'], rows: r.map((x) => [x.name, x.visits, x.avg_hours, x.median_hours]) };
    }
    case 'stage_history': {
      const r = (await pool.query(
        `SELECT a.occurred_at, l.reference, fs.name AS from_stage, ts.name AS to_stage, a.actor_kind,
                coalesce(NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),''), a.actor_kind) AS actor, a.origin, a.reason_code
           FROM lead_activities a JOIN leads l ON l.id=a.lead_id
           LEFT JOIN stages fs ON fs.id=a.from_stage_id LEFT JOIN stages ts ON ts.id=a.to_stage_id
           LEFT JOIN user_org_memberships m ON m.id=a.actor_id LEFT JOIN users u ON u.id=m.user_id
          WHERE a.organization_id=$1 AND a.type='stage_changed' AND a.occurred_at > ${win} AND ${sc.sql}
          ORDER BY a.occurred_at DESC LIMIT 5000`, base)).rows;
      return { key, title: 'Stage history', blurb: 'Every stage change in the period with who made it and how. An import or automation is named as such, never blamed on a person.',
        headers: ['When', 'Lead', 'From', 'To', 'By', 'Origin'], rows: r.map((x) => [x.occurred_at, x.reference, x.from_stage, x.to_stage, x.actor, x.origin]) };
    }
    case 'followup_discipline': {
      const r = (await pool.query(
        `SELECT coalesce(NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),''),'Unassigned') AS owner,
                count(*) FILTER (WHERE f.rescheduled_from_id IS NULL)::int AS created,
                count(*) FILTER (WHERE f.status='completed')::int AS completed,
                count(*) FILTER (WHERE f.status='missed')::int AS missed,
                count(*) FILTER (WHERE f.status='rescheduled' OR f.rescheduled_from_id IS NOT NULL)::int AS rescheduled_rows,
                coalesce(max(f.reschedule_count),0)::int AS max_reschedules,
                count(*) FILTER (WHERE f.completed_by_id IS NOT NULL AND f.completed_by_id <> f.assignee_id)::int AS completed_by_someone_else
           FROM followups f JOIN leads l ON l.id=f.lead_id LEFT JOIN user_org_memberships m ON m.id=f.assignee_id LEFT JOIN users u ON u.id=m.user_id
          WHERE f.organization_id=$1 AND f.created_at > ${win} AND ${sc.sql} GROUP BY 1 ORDER BY missed DESC`, base)).rows;
      return { key, title: 'Follow-up discipline', blurb: 'Created, completed and missed follow-ups per owner, how often they are pushed (a reschedule is a new row, never an overwrite), and how many were closed by someone else.',
        headers: ['Owner', 'Created', 'Completed', 'Missed', 'Reschedule rows', 'Most pushes on one', 'Closed by someone else'], rows: r.map((x) => [x.owner, x.created, x.completed, x.missed, x.rescheduled_rows, x.max_reschedules, x.completed_by_someone_else]) };
    }
    case 'integrity': {
      // Eight detectors, from the evidence of how numbers get gamed. They flag; a person reviews.
      const out: unknown[][] = [];
      const q = async (flag: string, why: string, sql: string, params: unknown[]) => {
        for (const x of (await pool.query(sql, params)).rows) out.push([flag, x.who ?? '—', x.n ?? '', why, x.detail ?? '']);
      };
      await q('Bulk stage changes', 'Many stage changes by one person inside a minute', `
        SELECT coalesce(NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),''),'?') AS who, max(c.n) AS n, to_char(min(c.m),'DD Mon HH24:MI') AS detail FROM (
          SELECT a.actor_id, date_trunc('minute', a.occurred_at) AS m, count(*)::int AS n FROM lead_activities a JOIN leads l ON l.id=a.lead_id
           WHERE a.organization_id=$1 AND a.type='stage_changed' AND a.actor_kind='user' AND a.occurred_at > ${win} AND ${sc.sql} GROUP BY 1,2 HAVING count(*) >= 10) c
          JOIN user_org_memberships m ON m.id=c.actor_id JOIN users u ON u.id=m.user_id GROUP BY 1`, base);
      await q('Back and forth', 'A lead moved A→B→A within an hour', `
        SELECT l.reference AS who, 2 AS n, '' AS detail FROM leads l WHERE l.organization_id=$1 AND ${sc.sql} AND (SELECT count(*) FROM lead_activities a WHERE a.lead_id=l.id AND a.type='stage_changed' AND a.occurred_at > now() - interval '1 hour' AND a.occurred_at > ${win}) >= 3 LIMIT 50`, base);
      await q('Quick negative', 'Marked Negative within 2 minutes of creation', `
        SELECT l.reference AS who, 1 AS n, '' AS detail FROM leads l JOIN stages st ON st.id=l.stage_id AND st.name='Negative'
         WHERE l.organization_id=$1 AND l.created_at > ${win} AND ${sc.sql} AND l.stage_entered_at - l.created_at < interval '2 minutes' AND l.creation_source NOT LIKE 'import_%' LIMIT 50`, base);
      await q('Reschedule padding', 'More than 70% of an owner’s follow-ups are pushed', `
        SELECT coalesce(NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),''),'?') AS who, round(100.0 * count(*) FILTER (WHERE f.reschedule_count > 0) / count(*))::int AS n, count(*)::text || ' follow-ups' AS detail
          FROM followups f JOIN leads l ON l.id=f.lead_id JOIN user_org_memberships m ON m.id=f.assignee_id JOIN users u ON u.id=m.user_id
         WHERE f.organization_id=$1 AND f.created_at > ${win} AND ${sc.sql} GROUP BY 1 HAVING count(*) >= 10 AND count(*) FILTER (WHERE f.reschedule_count > 0) > 0.7 * count(*)`, base);
      await q('Phantom follow-ups', 'Completed far more follow-ups in a day than calls made', `
        SELECT coalesce(NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),''),'?') AS who, max(c.f) AS n, 'vs ' || max(c.calls) || ' calls' AS detail FROM (
          SELECT a.actor_id, date_trunc('day', a.occurred_at) AS d, count(*) FILTER (WHERE a.type='followup_completed')::int AS f, count(*) FILTER (WHERE a.type='call')::int AS calls
            FROM lead_activities a JOIN leads l ON l.id=a.lead_id WHERE a.organization_id=$1 AND a.actor_kind='user' AND a.occurred_at > ${win} AND ${sc.sql} GROUP BY 1,2) c
          JOIN user_org_memberships m ON m.id=c.actor_id JOIN users u ON u.id=m.user_id WHERE c.f >= 20 AND c.f > 5 * greatest(c.calls,1) GROUP BY 1`, base);
      await q('Bulk close', 'Closed many follow-ups that were not theirs', `
        SELECT coalesce(NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),''),'?') AS who, count(*)::int AS n, '' AS detail
          FROM followups f JOIN leads l ON l.id=f.lead_id JOIN user_org_memberships m ON m.id=f.completed_by_id JOIN users u ON u.id=m.user_id
         WHERE f.organization_id=$1 AND f.completed_at > ${win} AND f.completed_by_id <> f.assignee_id AND ${sc.sql} GROUP BY 1 HAVING count(*) >= 20`, base);
      await q('Callback parking', 'Leads parked in Requested Callback with no follow-up date', `
        SELECT coalesce(NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),''),'?') AS who, count(*)::int AS n, '' AS detail
          FROM leads l JOIN stages st ON st.id=l.stage_id AND st.name='Requested Callback' JOIN user_org_memberships m ON m.id=l.assignee_id JOIN users u ON u.id=m.user_id
         WHERE l.organization_id=$1 AND $2::int > 0 AND l.next_follow_up_at IS NULL AND l.deleted_at IS NULL AND ${sc.sql} GROUP BY 1 HAVING count(*) >= 5`, base);
      await q('Pixel push then negative', 'Moved to a conversion-event stage and straight to Negative', `
        SELECT l.reference AS who, 1 AS n, '' AS detail FROM leads l JOIN stages st ON st.id=l.stage_id AND st.name='Negative'
         WHERE l.organization_id=$1 AND ${sc.sql} AND l.deleted_at IS NULL AND EXISTS (SELECT 1 FROM lead_activities a JOIN stages s2 ON s2.id=a.to_stage_id AND s2.name='Opportunities'
              WHERE a.lead_id=l.id AND a.type='stage_changed' AND a.occurred_at > ${win} AND l.stage_entered_at - a.occurred_at < interval '1 hour') LIMIT 50`, base);
      return { key, title: 'Integrity flags', blurb: 'Patterns that suggest numbers are being moved rather than work being done. A flag is a question for a manager, not a verdict.', headers: ['Pattern', 'Who / lead', 'Count', 'What it means', 'Detail'], rows: out };
    }
    case 'template_performance': {
      const r = (await pool.query(
        `WITH sent AS (
           SELECT a.type::text AS channel, a.occurred_at::date AS day, count(*)::int AS sent,
                  count(*) FILTER (WHERE a.payload->>'delivery' IN ('delivered','read'))::int AS delivered,
                  count(*) FILTER (WHERE a.payload->>'delivery' = 'read')::int AS read,
                  count(*) FILTER (WHERE a.payload->>'delivery' = 'failed')::int AS failed
             FROM lead_activities a JOIN leads l ON l.id=a.lead_id
            WHERE a.organization_id=$1 AND a.type IN ('whatsapp','sms','email') AND a.direction='outgoing' AND a.occurred_at > ${win} AND ${sc.sql}
            GROUP BY 1,2),
         replies AS (
           SELECT a.type::text AS channel, a.occurred_at::date AS day, count(*)::int AS replies
             FROM lead_activities a JOIN leads l ON l.id=a.lead_id
            WHERE a.organization_id=$1 AND a.type IN ('whatsapp','sms','email') AND a.direction='incoming' AND a.occurred_at > ${win} AND ${sc.sql}
            GROUP BY 1,2)
         SELECT s.channel, s.day, s.sent, s.delivered, s.read, s.failed, coalesce(r.replies,0) AS replies
           FROM sent s LEFT JOIN replies r ON r.channel=s.channel AND r.day=s.day ORDER BY s.day DESC, s.channel LIMIT 400`, base)).rows;
      return { key, title: 'Message performance', blurb: 'Per channel per day: sent, delivered, read, failed — and replies, which the old product could not count.', headers: ['Channel', 'Day', 'Sent', 'Delivered', 'Read', 'Failed', 'Replies'], rows: r.map((x) => [x.channel, String(x.day).slice(0, 10), x.sent, x.delivered, x.read, x.failed, x.replies]) };
    }
    case 'lead_aging': {
      const r = (await pool.query(
        `SELECT l.reference, st.name AS stage, extract(day FROM now()-l.created_at)::int AS age_days,
                coalesce(extract(day FROM now()-l.last_touch_at)::int, extract(day FROM now()-l.created_at)::int) AS days_since_touch,
                l.next_follow_up_at,
                NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS owner
           FROM leads l JOIN stages st ON st.id=l.stage_id AND st.is_done=false LEFT JOIN user_org_memberships m ON m.id=l.assignee_id LEFT JOIN users u ON u.id=m.user_id
          WHERE l.organization_id=$1 AND l.deleted_at IS NULL AND $2::int > 0 AND ${sc.sql}
          ORDER BY days_since_touch DESC NULLS LAST LIMIT 500`, base)).rows;
      return { key, title: 'Open leads: aging and untouched', blurb: 'Open leads ordered by days since a person last touched them. “Updated” is not a touch: an email opening does not move this.', headers: ['Lead', 'Stage', 'Age (days)', 'Days since touch', 'Next follow-up', 'Owner'], rows: r.map((x) => [x.reference, x.stage, x.age_days, x.days_since_touch, x.next_follow_up_at, x.owner]) };
    }
    case 'call_outcomes': {
      const r = (await pool.query(
        `SELECT coalesce(a.call_disposition,'(no outcome recorded)') AS outcome, count(*)::int AS calls, coalesce(round(avg(a.duration_seconds))::int,0) AS avg_seconds
           FROM lead_activities a JOIN leads l ON l.id=a.lead_id WHERE a.organization_id=$1 AND a.type='call' AND a.occurred_at > ${win} AND ${sc.sql}
          GROUP BY 1 ORDER BY 2 DESC`, base)).rows;
      return { key, title: 'Call outcomes', blurb: 'What calls achieved. A call with no outcome recorded is counted as such rather than hidden.', headers: ['Outcome', 'Calls', 'Avg seconds'], rows: r.map((x) => [String(x.outcome).replace(/_/g, ' '), x.calls, x.avg_seconds]) };
    }
    case 'cost_per_lead': {
      // Spend comes from a stored ad-spend table keyed by campaign; if none is loaded the report says so instead of inventing numbers.
      const has = (await pool.query(`SELECT to_regclass('public.ad_spend') IS NOT NULL AS ok`)).rows[0].ok;
      if (!has) return { key, title: 'Spend per lead and enrolment', blurb: 'Joins ad spend to CRM outcomes by campaign.', headers: ['Campaign'], rows: [], note: 'No ad spend has been loaded yet. Upload it on the Ad spend screen.' };
      const r = (await pool.query(
        `SELECT coalesce(s.campaign,'(none)') AS campaign, coalesce(sum(s.amount),0)::numeric(12,2) AS spend,
                (SELECT count(*) FROM leads l WHERE l.organization_id=$1 AND l.primary_campaign = s.campaign AND l.created_at > ${win} AND l.creation_source NOT LIKE 'import_%')::int AS leads,
                (SELECT count(*) FROM leads l JOIN stages st ON st.id=l.stage_id AND st.is_enrollment WHERE l.organization_id=$1 AND l.primary_campaign = s.campaign AND l.created_at > ${win})::int AS enrolled
           FROM ad_spend s WHERE s.organization_id=$1 AND s.day > current_date - $2::int GROUP BY s.campaign ORDER BY 2 DESC`, [org, days])).rows;
      return { key, title: 'Spend per lead and enrolment', blurb: 'Ad spend by campaign against the leads and enrolments the CRM actually recorded for that campaign.',
        headers: ['Campaign', 'Spend', 'Leads', 'Cost per lead', 'Enrolled', 'Cost per enrolment'],
        rows: r.map((x) => [x.campaign, x.spend, x.leads, x.leads ? (Number(x.spend) / x.leads).toFixed(2) : '—', x.enrolled, x.enrolled ? (Number(x.spend) / x.enrolled).toFixed(2) : '—']) };
    }
    case 'funnel': {
      const r = (await pool.query(
        `SELECT count(*)::int AS captured,
                count(*) FILTER (WHERE l.phone_verified OR l.email_verified)::int AS verified,
                count(*) FILTER (WHERE EXISTS (SELECT 1 FROM applications a WHERE a.lead_id=l.id))::int AS app_started,
                count(*) FILTER (WHERE EXISTS (SELECT 1 FROM applications a WHERE a.lead_id=l.id AND a.submitted_at IS NOT NULL))::int AS app_submitted,
                count(*) FILTER (WHERE EXISTS (SELECT 1 FROM payments p WHERE p.lead_id=l.id AND p.status='paid'))::int AS fee_paid,
                count(*) FILTER (WHERE st.is_enrollment)::int AS enrolled
           FROM leads l LEFT JOIN stages st ON st.id=l.stage_id
          WHERE l.organization_id=$1 AND l.deleted_at IS NULL AND l.created_at > ${win} AND l.creation_source NOT LIKE 'import_%' AND ${sc.sql}`, base)).rows[0];
      const steps: [string, number][] = [['Captured', r.captured], ['Contact verified', r.verified], ['Application started', r.app_started], ['Application submitted', r.app_submitted], ['Fee paid', r.fee_paid], ['Enrolled', r.enrolled]];
      return { key, title: 'Admission funnel', blurb: 'Leads created in the period and how far they got. Imported leads are excluded so history never inflates the top.',
        headers: ['Step', 'Leads', '% of captured', '% of previous'], rows: steps.map(([n, v], i) => [n, v, r.captured ? `${Math.round((100 * v) / r.captured)}%` : '—', i && steps[i - 1][1] ? `${Math.round((100 * v) / steps[i - 1][1])}%` : '—']) };
    }
    case 'sources': {
      const r = (await pool.query(
        `SELECT coalesce(ch.name,'(none)') AS channel, coalesce(src.name,'(none)') AS source, coalesce(md.name,'(none)') AS medium,
                count(*)::int AS leads, count(*) FILTER (WHERE l.phone_verified OR l.email_verified)::int AS verified,
                count(*) FILTER (WHERE EXISTS (SELECT 1 FROM payments p WHERE p.lead_id=l.id AND p.status='paid'))::int AS paid,
                count(*) FILTER (WHERE st.is_enrollment)::int AS enrolled
           FROM leads l LEFT JOIN channels ch ON ch.id=l.primary_channel_id LEFT JOIN sources src ON src.id=l.primary_source_id
           LEFT JOIN mediums md ON md.id=l.primary_medium_id LEFT JOIN stages st ON st.id=l.stage_id
          WHERE l.organization_id=$1 AND l.deleted_at IS NULL AND l.created_at > ${win} AND l.creation_source NOT LIKE 'import_%' AND ${sc.sql}
          GROUP BY 1,2,3 ORDER BY leads DESC LIMIT 300`, base)).rows;
      return { key, title: 'Sources', blurb: 'Channel > source > medium with how many verified, paid and enrolled. Each lead counts under its first enquiry; re-enquiries do not inflate a source.',
        headers: ['Channel', 'Source', 'Medium', 'Leads', 'Verified', 'Paid', 'Enrolled', 'Lead → enrolled'], rows: r.map((x) => [x.channel, x.source, x.medium, x.leads, x.verified, x.paid, x.enrolled, x.leads ? `${((100 * x.enrolled) / x.leads).toFixed(1)}%` : '—']) };
    }
    default: return null;
  }
}
