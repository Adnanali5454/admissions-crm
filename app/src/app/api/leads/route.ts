import { NextResponse } from 'next/server';
import { currentPrincipal, can } from '@/lib/auth/session';
import { queryLeads } from '@/lib/leads/query';
import { loadCatalogue, validateConditionSet, type ConditionSet } from '@/lib/conditions';

/**
 * POST /api/leads — list leads for a condition set.
 * The condition set is validated against the server-side catalogue before it is
 * compiled, so an unknown key or a mistyped operator is a 400, never SQL.
 */
export async function POST(req: Request) {
  const p = await currentPrincipal();
  if (!p) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  if (!can(p, 'lead.view')) return NextResponse.json({ error: 'Not permitted' }, { status: 403 });

  // A body that will not parse is a client error, not an empty request. Returning 200
  // with default paging turns a broken integration into a silently wrong answer.
  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    body = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return NextResponse.json({ error: 'Request body is not valid JSON' }, { status: 400 });
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
  }

  const num = (v: unknown, dflt: number, min: number, max: number) => {
    if (v === undefined || v === null) return dflt;
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : NaN;
  };
  const page = num(body.page, 1, 1, 1_000_000);
  const pageSize = num(body.pageSize, 25, 1, 200);
  if (Number.isNaN(page) || Number.isNaN(pageSize)) {
    return NextResponse.json({ error: 'page and pageSize must be numbers' }, { status: 400 });
  }

  const conditions = (body.conditions ?? null) as ConditionSet | null;
  const catalogue = await loadCatalogue(p.organizationId);

  if (conditions) {
    const issues = validateConditionSet(conditions, catalogue);
    if (issues.length) return NextResponse.json({ error: 'Invalid conditions', issues }, { status: 400 });
  }

  const result = await queryLeads(p, {
    conditions,
    search: typeof body.search === 'string' ? body.search : undefined,
    page,
    pageSize,
    sortKey: typeof body.sortKey === 'string' ? body.sortKey : undefined,
    sortDir: body.sortDir === 'asc' ? 'asc' : 'desc',
  }, catalogue);

  return NextResponse.json(result);
}
