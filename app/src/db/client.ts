import { drizzle } from 'drizzle-orm/node-postgres';
import { Client, Pool } from 'pg';
import * as schema from './schema';

/**
 * Postgres cannot store or compare a NUL byte in text, and rejects the query with an error that surfaced as an HTTP 500
 * (found by /qa: `?q=a%00b`, and the same through any text field). Every query, pooled or not, passes through here,
 * so one normalisation covers every caller instead of a guard in each.
 */
type Q = (this: unknown, ...args: unknown[]) => unknown;
const rawQuery = Client.prototype.query as unknown as Q & { __nulSafe?: boolean };
if (!rawQuery.__nulSafe) {
  const clean = (v: unknown): unknown => (typeof v === 'string' ? v.replace(/\u0000/g, '') : v);
  const safe: Q & { __nulSafe?: boolean } = function (this: unknown, ...args: unknown[]) {
    const first = args[0] as { values?: unknown[] } | string | undefined;
    if (first && typeof first === 'object' && Array.isArray(first.values)) first.values = first.values.map(clean);
    else if (typeof first === 'string' && Array.isArray(args[1])) args[1] = (args[1] as unknown[]).map(clean);
    return rawQuery.apply(this, args);
  };
  safe.__nulSafe = true;
  Client.prototype.query = safe as unknown as typeof Client.prototype.query;
}

const url = process.env.DATABASE_URL ?? 'postgres://crm:crm@localhost:5432/crm';

declare global { var __crmPool: Pool | undefined }

export const pool = globalThis.__crmPool ?? new Pool({ connectionString: url, max: 10 });
if (process.env.NODE_ENV !== 'production') globalThis.__crmPool = pool;

export const db = drizzle(pool, { schema });
export { schema };
