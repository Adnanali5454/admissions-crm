import { and, eq, or, isNull } from 'drizzle-orm';
import { db } from '@/db/client';
import * as s from '@/db/schema';
import { currentPrincipal } from '@/lib/auth/session';
import { loadCatalogue, validateConditionSet, type ConditionSet } from '@/lib/conditions';
import { queryLeadIds } from '@/lib/leads/query';

/** The most leads one "select all matching" may reach. Anything above BULK_APPROVAL_THRESHOLD still needs the explicit confirmation. */
export const MATCHING_LIMIT = 10_000;

/**
 * The leads a bulk action should act on.
 *
 * Ticked rows arrive as `leadIds`. "Select all N matching" arrives as `allMatching=1` plus the filter the list was showing
 * (`m_q`, `m_f`, `m_view`); the ids are then looked up here, on the server, through the same scoped query the list uses, so a
 * tampered form can only narrow what a person may touch, never widen it.
 */
export async function selectedLeadIds(formData: FormData): Promise<string[]> {
  if (String(formData.get('allMatching') ?? '') !== '1') {
    return formData.getAll('leadIds').map(String).filter(Boolean);
  }
  const p = await currentPrincipal();
  if (!p) return [];
  const catalogue = await loadCatalogue(p.organizationId);

  let conditions: ConditionSet | null = null;
  const f = String(formData.get('m_f') ?? '');
  const viewId = String(formData.get('m_view') ?? '');
  if (f) {
    try {
      const parsed = JSON.parse(f) as ConditionSet;
      const cleaned: ConditionSet = { any: (Array.isArray(parsed?.any) ? parsed.any : []).filter((g) => Array.isArray(g.all) && g.all.length > 0) };
      if (!validateConditionSet(cleaned, catalogue).length && cleaned.any.length) conditions = cleaned;
    } catch { /* an unreadable filter selects nothing extra: fall through to the view or everything in scope */ }
  }
  if (!conditions && /^[0-9a-f-]{36}$/i.test(viewId)) {
    const [v] = await db.select().from(s.savedViews).where(and(
      eq(s.savedViews.id, viewId), eq(s.savedViews.organizationId, p.organizationId), eq(s.savedViews.entity, 'lead'),
      or(eq(s.savedViews.isShared, true), eq(s.savedViews.isSystem, true), eq(s.savedViews.ownerId, p.membershipId), isNull(s.savedViews.ownerId)),
    )).limit(1);
    conditions = (v?.conditions as ConditionSet | undefined) ?? null;
  }
  const { ids } = await queryLeadIds(p, { conditions, search: String(formData.get('m_q') ?? '') || undefined }, catalogue, MATCHING_LIMIT);
  return ids;
}
