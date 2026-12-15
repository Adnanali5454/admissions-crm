import { pool } from '@/db/client';

/**
 * Dashboard queries.
 *
 * The product we replaced had 25 reports, 17 of which measured counsellor call
 * volume, and none of which analysed why 8,837 leads were lost — despite having a
 * 13-reason loss taxonomy sitting unused. These are the reports that were missing.
 */

export async function funnel(organizationId: string) {
  const res = await pool.query(
    `SELECT st.name, st.color, st.sort_order, st.is_done, st.is_enrollment, count(l.id)::int AS leads
       FROM stages st
       LEFT JOIN leads l ON l.stage_id = st.id AND l.deleted_at IS NULL
      WHERE st.organization_id = $1 AND st.active
      GROUP BY st.id, st.name, st.color, st.sort_order, st.is_done, st.is_enrollment
      ORDER BY st.sort_order`,
    [organizationId],
  );
  return res.rows as { name: string; color: string; leads: number; is_done: boolean; is_enrollment: boolean }[];
}

/** Leads with no stage at all — the gap that made the old funnel un-reconcilable. */
export async function unstaged(organizationId: string) {
  const res = await pool.query(
    `SELECT count(*)::int AS n FROM leads WHERE organization_id=$1 AND stage_id IS NULL AND deleted_at IS NULL`,
    [organizationId],
  );
  return Number(res.rows[0]?.n ?? 0);
}

/**
 * The report that did not exist: losses grouped by cause.
 * Contactability failures are a data-quality problem, qualification failures are a
 * targeting problem, and genuine losses are a sales problem. Three different fixes.
 */
export async function lossReasons(organizationId: string) {
  const res = await pool.query(
    `SELECT coalesce(ss.loss_category, 'unclassified') AS category,
            ss.name AS reason, count(l.id)::int AS leads
       FROM sub_stages ss
       JOIN stages st ON st.id = ss.stage_id
       LEFT JOIN leads l ON l.sub_stage_id = ss.id AND l.deleted_at IS NULL
      WHERE ss.organization_id = $1 AND st.is_done = true
      GROUP BY ss.loss_category, ss.name
      ORDER BY category, leads DESC`,
    [organizationId],
  );
  const byCategory = new Map<string, { reason: string; leads: number }[]>();
  for (const r of res.rows) {
    const k = r.category as string;
    if (!byCategory.has(k)) byCategory.set(k, []);
    byCategory.get(k)!.push({ reason: r.reason as string, leads: Number(r.leads) });
  }
  return byCategory;
}

/** Contact-governance exceptions — leads being worked too hard. */
export async function overContacted(organizationId: string, threshold = 5) {
  const res = await pool.query(
    `SELECT count(*)::int AS n, coalesce(max(c.contacts_last_24h), 0)::int AS worst
       FROM leads l JOIN lead_counters c ON c.lead_id = l.id
      WHERE l.organization_id = $1 AND c.contacts_last_24h > $2 AND l.deleted_at IS NULL`,
    [organizationId, threshold],
  );
  return { count: Number(res.rows[0]?.n ?? 0), worst: Number(res.rows[0]?.worst ?? 0) };
}

/** Chased repeatedly and never reached — a data-quality signal, not a sales one. */
export async function neverReached(organizationId: string, threshold = 8) {
  const res = await pool.query(
    `SELECT count(*)::int AS n FROM leads l JOIN lead_counters c ON c.lead_id = l.id
      WHERE l.organization_id = $1 AND l.deleted_at IS NULL
        AND c.outgoing_unanswered >= $2 AND c.incoming_answered = 0`,
    [organizationId, threshold],
  );
  return Number(res.rows[0]?.n ?? 0);
}

export async function overdueFollowups(organizationId: string) {
  const res = await pool.query(
    `SELECT count(*)::int AS n FROM followups
      WHERE organization_id=$1 AND status='pending' AND due_at < now()`,
    [organizationId],
  );
  return Number(res.rows[0]?.n ?? 0);
}

export async function headline(organizationId: string) {
  const res = await pool.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE created_at > now() - interval '1 day')::int AS today,
            count(*) FILTER (WHERE phone_verified OR email_verified)::int AS verified,
            count(*) FILTER (WHERE assignee_id IS NULL)::int AS unassigned
       FROM leads WHERE organization_id=$1 AND deleted_at IS NULL`,
    [organizationId],
  );
  const r = res.rows[0] ?? {};
  return {
    total: Number(r.total ?? 0), today: Number(r.today ?? 0),
    verified: Number(r.verified ?? 0), unassigned: Number(r.unassigned ?? 0),
  };
}

/** Source performance measured on outcome, not on activity volume. */
export async function sourcePerformance(organizationId: string) {
  const res = await pool.query(
    `SELECT src.name,
            count(l.id)::int AS leads,
            count(l.id) FILTER (WHERE st.is_enrollment)::int AS enrolled,
            count(l.id) FILTER (WHERE st.is_done AND NOT st.is_enrollment)::int AS lost
       FROM sources src
       LEFT JOIN leads l ON l.primary_source_id = src.id AND l.deleted_at IS NULL
       LEFT JOIN stages st ON st.id = l.stage_id
      WHERE src.organization_id = $1 OR src.organization_id IS NULL
      GROUP BY src.name
      HAVING count(l.id) > 0
      ORDER BY leads DESC LIMIT 15`,
    [organizationId],
  );
  return res.rows.map((r: Record<string, unknown>) => ({
    name: r.name as string, leads: Number(r.leads), enrolled: Number(r.enrolled), lost: Number(r.lost),
  }));
}

/* ═══════════════════════════════════════════════════════════════════
   Counsellor and activity analytics.

   The product this replaces had 25 reports, 17 of which counted calls.
   Counting calls is not useless — a team leader genuinely needs to know
   who is working and who is stuck — it was useless *on its own*, with no
   outcome anywhere near it. So these report activity and outcome side by
   side, in one row per person, and never activity alone.
   ═══════════════════════════════════════════════════════════════════ */

/** One row per counsellor: workload, effort and what came of it. */
export async function counsellorPerformance(organizationId: string, days = 30) {
  const { rows } = await pool.query(
    `WITH member AS (
       SELECT m.id, NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS name,
              r.name AS role, m.assignment_state::text AS assignment_state
         FROM user_org_memberships m
         JOIN users u ON u.id = m.user_id
         JOIN roles r ON r.id = m.role_id
        WHERE m.organization_id = $1 AND m.state = 'active'
     )
     SELECT mem.id, mem.name, mem.role, mem.assignment_state,
            count(DISTINCT l.id)::int AS open_leads,
            count(DISTINCT l.id) FILTER (WHERE l.created_at > now() - ($2 || ' days')::interval)::int AS new_leads,
            count(DISTINCT l.id) FILTER (WHERE st.is_enrollment)::int AS enrolled,
            count(DISTINCT l.id) FILTER (WHERE st.is_done AND NOT st.is_enrollment)::int AS lost,
            coalesce(sum(c.outgoing_answered + c.outgoing_unanswered), 0)::int AS calls,
            coalesce(sum(c.total_call_seconds), 0)::int AS talk_seconds,
            count(DISTINCT l.id) FILTER (
              WHERE c.next_follow_up_at IS NOT NULL AND c.next_follow_up_at < now())::int AS overdue,
            count(DISTINCT l.id) FILTER (WHERE c.last_contact_at IS NULL)::int AS never_touched
       FROM member mem
       LEFT JOIN leads l ON l.assignee_id = mem.id AND l.organization_id = $1 AND l.deleted_at IS NULL
       LEFT JOIN stages st ON st.id = l.stage_id
       LEFT JOIN lead_counters c ON c.lead_id = l.id
      GROUP BY mem.id, mem.name, mem.role, mem.assignment_state
      ORDER BY open_leads DESC, mem.name`,
    [organizationId, String(days)],
  );
  return rows as {
    id: string; name: string | null; role: string; assignment_state: string;
    open_leads: number; new_leads: number; enrolled: number; lost: number;
    calls: number; talk_seconds: number; overdue: number; never_touched: number;
  }[];
}

/** Call outcomes for the period, by counsellor — the connect rate, not the dial count. */
export async function callActivity(organizationId: string, days = 30) {
  const { rows } = await pool.query(
    `SELECT NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS name,
            count(*) FILTER (WHERE a.direction='outgoing')::int AS outgoing,
            count(*) FILTER (WHERE a.direction='outgoing' AND a.call_status='answered')::int AS connected,
            count(*) FILTER (WHERE a.direction='incoming')::int AS incoming,
            coalesce(sum(a.duration_seconds), 0)::int AS seconds,
            count(DISTINCT a.lead_id)::int AS leads_touched,
            count(DISTINCT date_trunc('day', a.occurred_at))::int AS active_days
       FROM lead_activities a
       JOIN user_org_memberships m ON m.id = a.actor_id
       JOIN users u ON u.id = m.user_id
      WHERE a.organization_id = $1 AND a.type = 'call'
        AND a.occurred_at > now() - ($2 || ' days')::interval
      GROUP BY 1 ORDER BY outgoing DESC NULLS LAST`,
    [organizationId, String(days)],
  );
  return rows as {
    name: string | null; outgoing: number; connected: number; incoming: number;
    seconds: number; leads_touched: number; active_days: number;
  }[];
}

/** Stage-to-stage drop-off down the pipeline order — the figure the funnel implies. */
export async function funnelDropOff(organizationId: string) {
  const f = await funnel(organizationId);
  const live = f.filter((s) => !s.is_done);
  let carried = live.reduce((a, s) => a + Number(s.leads), 0);
  return live.map((s) => {
    const entered = carried;
    carried -= Number(s.leads);
    return {
      name: s.name, color: s.color, leads: Number(s.leads),
      reached: entered,
      dropPct: entered > 0 ? Math.round((Number(s.leads) / entered) * 100) : 0,
    };
  });
}

/** Source × stage, the pivot the vendor offered and the rebuild needs for media spend. */
export async function sourceStageMatrix(organizationId: string) {
  const { rows } = await pool.query(
    `SELECT coalesce(src.name, 'Unattributed') AS source,
            coalesce(st.name, 'No stage') AS stage,
            count(*)::int AS n
       FROM leads l
       LEFT JOIN sources src ON src.id = l.primary_source_id
       LEFT JOIN stages st ON st.id = l.stage_id
      WHERE l.organization_id = $1 AND l.deleted_at IS NULL
      GROUP BY 1, 2`,
    [organizationId],
  );
  const stages = (await funnel(organizationId)).map((s) => s.name);
  const bySource = new Map<string, Record<string, number>>();
  for (const r of rows as { source: string; stage: string; n: number }[]) {
    if (!bySource.has(r.source)) bySource.set(r.source, {});
    bySource.get(r.source)![r.stage] = Number(r.n);
  }
  return {
    stages,
    rows: [...bySource.entries()]
      .map(([source, cells]) => ({
        source, cells,
        total: Object.values(cells).reduce((a, b) => a + b, 0),
      }))
      .sort((a, b) => b.total - a.total),
  };
}

/** Leads created per day, so the shape of intake is visible rather than a single total. */
export async function intakeTrend(organizationId: string, days = 30) {
  const { rows } = await pool.query(
    `SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
            count(l.id)::int AS leads,
            count(l.id) FILTER (WHERE st.is_enrollment)::int AS enrolled
       FROM generate_series(date_trunc('day', now()) - ($2 || ' days')::interval,
                            date_trunc('day', now()), interval '1 day') AS d(day)
       LEFT JOIN leads l ON date_trunc('day', l.created_at) = d.day
            AND l.organization_id = $1 AND l.deleted_at IS NULL
       LEFT JOIN stages st ON st.id = l.stage_id
      GROUP BY d.day ORDER BY d.day`,
    [organizationId, String(days)],
  );
  return rows as { day: string; leads: number; enrolled: number }[];
}

/** Follow-up discipline per counsellor — completed, missed, still pending. */
export async function followupCompliance(organizationId: string, days = 30) {
  const { rows } = await pool.query(
    `SELECT NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS name,
            count(*) FILTER (WHERE f.status='completed')::int AS completed,
            count(*) FILTER (WHERE f.status='missed')::int AS missed,
            count(*) FILTER (WHERE f.status='pending' AND f.due_at < now())::int AS overdue,
            count(*) FILTER (WHERE f.status='pending' AND f.due_at >= now())::int AS upcoming
       FROM followups f
       JOIN user_org_memberships m ON m.id = f.assignee_id
       JOIN users u ON u.id = m.user_id
      WHERE f.organization_id = $1 AND f.created_at > now() - ($2 || ' days')::interval
      GROUP BY 1 ORDER BY missed DESC, overdue DESC`,
    [organizationId, String(days)],
  );
  return rows as { name: string | null; completed: number; missed: number; overdue: number; upcoming: number }[];
}

/** Response time on applicant queries — the SLA the vendor counted but never timed. */
export async function queryResponsiveness(organizationId: string) {
  const r = (await pool.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE first_response_at IS NULL AND status <> 'closed')::int AS unanswered,
            round(avg(EXTRACT(EPOCH FROM (first_response_at - created_at)) / 3600)
                  FILTER (WHERE first_response_at IS NOT NULL)::numeric, 1) AS avg_first_hours,
            round(avg(EXTRACT(EPOCH FROM (closed_at - created_at)) / 3600)
                  FILTER (WHERE closed_at IS NOT NULL)::numeric, 1) AS avg_close_hours
       FROM queries WHERE organization_id = $1`,
    [organizationId],
  )).rows[0];
  return {
    total: Number(r.total), unanswered: Number(r.unanswered),
    avgFirstHours: r.avg_first_hours === null ? null : Number(r.avg_first_hours),
    avgCloseHours: r.avg_close_hours === null ? null : Number(r.avg_close_hours),
  };
}

/* ── exception lists ────────────────────────────────────────────────
   The counts above answer "is there a problem". These answer "whose
   morning is it" — which is the only version anyone can act on.       */

export async function overContactedList(organizationId: string, threshold = 5, limit = 50) {
  const { rows } = await pool.query(
    `SELECT l.id, l.reference, l.first_name, l.last_name, c.contacts_last_24h,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS owner
       FROM leads l
       JOIN lead_counters c ON c.lead_id = l.id
       LEFT JOIN user_org_memberships m ON m.id = l.assignee_id
       LEFT JOIN users u ON u.id = m.user_id
      WHERE l.organization_id = $1 AND l.deleted_at IS NULL AND c.contacts_last_24h > $2
      ORDER BY c.contacts_last_24h DESC LIMIT $3`,
    [organizationId, threshold, limit],
  );
  return rows as {
    id: string; reference: string; first_name: string | null; last_name: string | null;
    contacts_last_24h: number; owner: string | null;
  }[];
}

export async function neverReachedList(organizationId: string, threshold = 8, limit = 50) {
  const { rows } = await pool.query(
    `SELECT l.id, l.reference, l.first_name, l.last_name, c.outgoing_unanswered,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS owner
       FROM leads l
       JOIN lead_counters c ON c.lead_id = l.id
       LEFT JOIN user_org_memberships m ON m.id = l.assignee_id
       LEFT JOIN users u ON u.id = m.user_id
      WHERE l.organization_id = $1 AND l.deleted_at IS NULL
        AND c.outgoing_unanswered >= $2 AND c.incoming_answered = 0
      ORDER BY c.outgoing_unanswered DESC LIMIT $3`,
    [organizationId, threshold, limit],
  );
  return rows as {
    id: string; reference: string; first_name: string | null; last_name: string | null;
    outgoing_unanswered: number; owner: string | null;
  }[];
}

/**
 * The work queue behind the dashboard's numbers.
 *
 * Every count on this screen provokes the same question — "so what do I do
 * about it?" — and until this existed the answer was to remember which screen
 * held the rows. One query, because six separate counts would be six round
 * trips for a panel that renders above the fold.
 */
export async function attention(organizationId: string) {
  const res = await pool.query(
    `SELECT
       (SELECT count(*) FROM leads l JOIN journeys j ON j.id = l.journey_id AND j.key = 'raw'
         WHERE l.organization_id = $1 AND l.deleted_at IS NULL)::int AS raw_leads,
       (SELECT count(*) FROM payments p
         WHERE p.organization_id = $1 AND p.status = 'pending' AND p.due_at < now())::int AS overdue_fees,
       (SELECT count(*) FROM jobs WHERE organization_id = $1 AND state = 'dead')::int AS dead_jobs,
       (SELECT count(*) FROM lead_activities a
         WHERE a.organization_id = $1 AND a.type = 'whatsapp' AND a.direction = 'incoming'
           AND a.occurred_at > now() - interval '3 days')::int AS inbound_replies`,
    [organizationId],
  );
  const r = res.rows[0] ?? {};
  return {
    rawLeads: Number(r.raw_leads ?? 0),
    overdueFees: Number(r.overdue_fees ?? 0),
    deadJobs: Number(r.dead_jobs ?? 0),
    inboundReplies: Number(r.inbound_replies ?? 0),
  };
}
