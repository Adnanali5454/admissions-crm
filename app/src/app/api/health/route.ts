import { NextResponse } from 'next/server';
import { pool } from '@/db/client';

export const dynamic = 'force-dynamic';

/**
 * GET /api/health — is the web process up, can it reach the database, and is the worker alive?
 * No authentication and nothing sensitive: an uptime monitor calls this. `ready` is false (and
 * the status 503) when the database is unreachable or no worker has swept in the last ten
 * minutes — which is the failure that stops leads being worked while every page still loads.
 */
export async function GET() {
  const out: Record<string, unknown> = { web: 'up', at: new Date().toISOString() };
  let ready = true;
  try {
    await pool.query('SELECT 1');
    out.database = 'up';
  } catch {
    out.database = 'down';
    ready = false;
  }
  if (out.database === 'up') {
    try {
      const w = (await pool.query(
        `SELECT max(coalesce(locked_at, created_at)) AS last FROM jobs WHERE kind IN ('sweep_followups','sweep_sla') AND state='done'`)).rows[0];
      const lastMs = w?.last ? Date.now() - new Date(w.last).getTime() : null;
      out.worker = lastMs === null ? 'never' : lastMs < 10 * 60_000 ? 'alive' : 'stale';
      out.workerLastSweepSeconds = lastMs === null ? null : Math.round(lastMs / 1000);
      if (out.worker !== 'alive') ready = false;
      const dead = Number((await pool.query(`SELECT count(*)::int AS n FROM jobs WHERE state='dead'`)).rows[0].n);
      out.deadJobs = dead;
      const stuck = Number((await pool.query(
        `SELECT count(*)::int AS n FROM jobs WHERE state='queued' AND run_at < now() - interval '5 minutes'`)).rows[0].n);
      out.stuckJobs = stuck;
    } catch {
      out.worker = 'unknown';
    }
  }
  out.ready = ready;
  return NextResponse.json(out, { status: ready ? 200 : 503, headers: { 'cache-control': 'no-store' } });
}
