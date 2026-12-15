import { pool } from '@/db/client';

const MAX_NAME = 60;

/**
 * A stage name is how imports, rules and reports find a stage, so two stages may not share one (case and spacing aside),
 * and nobody needs a name longer than a screen can show. Sub-stages must be unique within their own stage.
 */
export async function stageNameProblem(orgId: string, name: string, exceptId: string | null): Promise<string | null> {
  if (name.length > MAX_NAME) return `A stage name can be at most ${MAX_NAME} characters.`;
  const dup = await pool.query(
    `SELECT 1 FROM stages WHERE organization_id=$1 AND lower(btrim(name)) = lower(btrim($2)) AND ($3::uuid IS NULL OR id <> $3) LIMIT 1`,
    [orgId, name, exceptId]);
  return dup.rowCount ? `A stage called "${name}" already exists.` : null;
}
export async function subStageNameProblem(stageId: string, name: string, exceptId: string | null): Promise<string | null> {
  if (name.length > MAX_NAME) return `A sub-stage name can be at most ${MAX_NAME} characters.`;
  const dup = await pool.query(
    `SELECT 1 FROM sub_stages WHERE stage_id=$1 AND lower(btrim(name)) = lower(btrim($2)) AND ($3::uuid IS NULL OR id <> $3) LIMIT 1`,
    [stageId, name, exceptId]);
  return dup.rowCount ? `That stage already has a sub-stage called "${name}".` : null;
}

