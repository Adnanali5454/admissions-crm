import { authenticateKey } from '@/lib/auth/apikey';
import { pool } from '@/db/client';
import { phoneKey } from '@/lib/phone';
import { maskPhone, maskEmail } from '@/lib/privacy/mask';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/leads — a read endpoint for other systems (the Command Center dashboard, the LMS).
 *
 * Shaped like the envelope the dashboard already reads — `{status, data:{total, page, limit,
 * pageCount, leads[]}}`, page-number paging with a limit of at most 200 — so it can be pointed
 * at this CRM unchanged. One deliberate difference: an unknown query parameter is a 400. The
 * product this replaced silently ignored them, so a typo returned the whole list with a 200
 * and looked like a real number.
 */
const FILTERS = ['stage', 'subStage', 'source', 'counsellor', 'courseType', 'channel', 'event'];
const RANGES = ['createdFrom', 'createdTo', 'updatedFrom', 'updatedTo', 'stageChangedFrom', 'stageChangedTo'];
const KNOWN = new Set(['page', 'limit', 'sortBy', 'sortDir', 'search', ...FILTERS, ...RANGES]);

export async function GET(req: Request) {
  const auth = await authenticateKey(req, 'leads:read');
  if (!auth) return Response.json({ status: 0, error: 'Forbidden: invalid API key' }, { status: 403 });
  const url = new URL(req.url);
  for (const k of url.searchParams.keys()) {
    if (!KNOWN.has(k)) return Response.json({ status: 0, error: `Unknown parameter "${k}"` }, { status: 400 });
  }
  const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 50) || 50));
  const where: string[] = ['l.organization_id = $1', 'l.deleted_at IS NULL'];
  const params: unknown[] = [auth.organizationId];
  const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  const f = (k: string) => url.searchParams.get(k);
  if (f('stage')) add('st.name = ?', f('stage'));
  if (f('subStage')) add('ss.name = ?', f('subStage'));
  if (f('source')) add('src.name = ?', f('source'));
  if (f('channel')) add('ch.name = ?', f('channel'));
  if (f('courseType')) add(`EXISTS (SELECT 1 FROM lead_preferences lp JOIN taxonomy_nodes tn ON tn.id=lp.taxonomy_node_id LEFT JOIN taxonomy_nodes pn ON pn.id=tn.parent_id WHERE lp.lead_id=l.id AND lp.rank=1 AND coalesce(pn.name,tn.name) = ?)`, f('courseType'));
  if (f('counsellor')) add(`concat(u.first_name,' ',coalesce(u.last_name,'')) = ?`, f('counsellor'));
  if (f('event')) add(`(SELECT a.type::text FROM lead_activities a WHERE a.lead_id=l.id ORDER BY a.occurred_at DESC LIMIT 1) = ?`, f('event'));
  const date = (k: string) => { const v = f(k); if (!v) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? 'bad' : d; };
  for (const [k, col, op] of [['createdFrom', 'l.created_at', '>='], ['createdTo', 'l.created_at', '<='], ['updatedFrom', 'l.updated_at', '>='], ['updatedTo', 'l.updated_at', '<='], ['stageChangedFrom', 'l.stage_entered_at', '>='], ['stageChangedTo', 'l.stage_entered_at', '<=']] as const) {
    const d = date(k); if (d === 'bad') return Response.json({ status: 0, error: `${k} is not a date` }, { status: 400 });
    if (d) add(`${col} ${op} ?`, d);
  }
  if (f('search')) add(`(l.first_name ILIKE ? OR l.last_name ILIKE ? OR l.email ILIKE ? OR l.phone ILIKE ?)`.replace(/\?/g, '__P__'), `%${f('search')}%`);
  // The search clause uses the same parameter four times.
  const whereSql = where.join(' AND ').replace(/__P__/g, `$${params.length}`);
  const sortBy = ({ createdAt: 'l.created_at', lastEventAt: 'l.updated_at', stageChangedAt: 'l.stage_entered_at' } as Record<string, string>)[f('sortBy') ?? 'lastEventAt'] ?? 'l.updated_at';
  const dir = f('sortDir') === 'asc' ? 'ASC' : 'DESC';
  const from = `FROM leads l LEFT JOIN stages st ON st.id=l.stage_id LEFT JOIN sub_stages ss ON ss.id=l.sub_stage_id
                LEFT JOIN sources src ON src.id=l.primary_source_id LEFT JOIN channels ch ON ch.id=l.primary_channel_id
                LEFT JOIN user_org_memberships m ON m.id=l.assignee_id LEFT JOIN users u ON u.id=m.user_id
                WHERE ${whereSql}`;
  const total = Number((await pool.query(`SELECT count(*)::int AS n ${from}`, params)).rows[0].n);
  const rows = (await pool.query(
    `SELECT l.id, l.reference, l.first_name, l.last_name, l.email, l.phone, l.created_at, l.updated_at, l.stage_entered_at,
            l.is_reenquiry, l.creation_source, l.next_follow_up_at, l.last_touch_at, l.first_touch_at, l.external_ids,
            st.name AS stage, ss.name AS sub_stage, src.name AS source, ch.name AS channel, l.primary_campaign AS campaign,
            NULLIF(trim(concat(u.first_name,' ',coalesce(u.last_name,''))),'') AS counsellor
       ${from} ORDER BY ${sortBy} ${dir}, l.id LIMIT ${limit} OFFSET ${(page - 1) * limit}`, params)).rows;
  const pii = auth.scopes.includes('leads:pii') || auth.scopes.includes('*');
  void phoneKey;
  return Response.json({
    status: 1,
    data: {
      total, page, limit, pageCount: Math.max(1, Math.ceil(total / limit)),
      leads: rows.map((r) => ({
        id: r.id, reference: r.reference, name: [r.first_name, r.last_name].filter(Boolean).join(' '),
        phone: pii ? r.phone : maskPhone(r.phone), email: pii ? r.email : maskEmail(r.email),
        stage: r.stage, subStage: r.sub_stage, counsellorName: r.counsellor, source: r.source, channel: r.channel, campaign: r.campaign,
        firstReceivedAt: r.created_at, lastEventAt: r.updated_at, stageChangedAt: r.stage_entered_at,
        reenquiry: r.is_reenquiry, creationSource: r.creation_source, nextFollowUpAt: r.next_follow_up_at,
        firstTouchAt: r.first_touch_at, lastTouchAt: r.last_touch_at, externalIds: r.external_ids,
      })),
    },
  }, { headers: { 'cache-control': 'no-store' } });
}

export async function POST(req: Request) {
  const auth = await authenticateKey(req, 'leads:write');
  if (!auth) return Response.json({ status: 0, error: 'Forbidden: invalid API key' }, { status: 403 });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return Response.json({ status: 0, error: 'Body is not valid JSON' }, { status: 400 }); }
  const { ingestLead } = await import('@/lib/inbound/leads');
  const g = (k: string) => (body[k] == null || body[k] === '' ? null : String(body[k]));
  const out = await ingestLead({
    id: null, name: 'API', organizationId: auth.organizationId, channelGroupId: null, defaultMedium: null, defaultCampaign: g('campaign'),
    journey: 'lead', dailyCap: null, origin: 'live_api', captureChannel: 'web_form',
  }, {
    firstName: g('first_name'), lastName: g('last_name'), name: g('name'), phone: g('phone'), email: g('email'),
    alternatePhone: g('alternate_phone'), campaign: g('campaign'), medium: g('medium'), adSetId: g('ad_set_id'), adId: g('ad_id'),
    formId: g('form_id'), leadgenId: g('leadgen_id'), utmSource: g('utm_source'), utmCampaign: g('utm_campaign'),
    sourceCode: g('source_code'), referralCode: g('referral_code'), dateOfBirth: g('date_of_birth'),
    consent: body.consent === undefined ? null : body.consent === true,
  }, body);
  if (out.kind === 'rejected') return Response.json({ status: 0, error: out.reason }, { status: 422 });
  if (out.kind === 'capped') return Response.json({ status: 0, error: 'Capped' }, { status: 429 });
  return Response.json({ status: 1, result: out.kind, leadId: out.leadId }, { status: out.kind === 'created' ? 201 : 200 });
}
