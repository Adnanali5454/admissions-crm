import { NextResponse } from 'next/server';
import { currentPrincipal } from '@/lib/auth/session';
import { loadCatalogue, OPERATORS, OPERATOR_LABELS } from '@/lib/conditions';

/**
 * GET /api/conditions — the field catalogue and the operators valid for each kind.
 *
 * One endpoint feeds the filter builder, the automation builder and the report
 * builder. In the product this replaces those three were built separately, which
 * is how one of them ended up supporting ten operators and another exactly one.
 */
export async function GET() {
  const p = await currentPrincipal();
  if (!p) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const fields = [...(await loadCatalogue(p.organizationId)).values()].map((f) => ({
    key: f.key, label: f.label, kind: f.kind, group: f.group, optionsSource: f.optionsSource,
  }));

  return NextResponse.json({ fields, operators: OPERATORS, labels: OPERATOR_LABELS });
}
