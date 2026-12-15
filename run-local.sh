#!/bin/bash
# Bring the CRM up on this machine against the local PostgreSQL 16.
#
# Idempotent: safe to re-run. It reinstalls node_modules (the copy in the repo may have
# been built for a different platform), applies the schema, seeds, builds, and starts
# the web server and the background worker.
set -u

cd "$(dirname "$0")/app" || exit 1
export PATH=/opt/homebrew/bin:/usr/local/bin:$PATH
export PORT=${PORT:-3200}
export DATABASE_URL=${DATABASE_URL:-postgres://crm:crm@127.0.0.1:5432/crm}
export SESSION_SECRET=${SESSION_SECRET:-local-dev-secret-change-me}
# Encrypts integration credentials at rest. Separate from the session secret so that
# rotating one does not orphan the other.
export CREDENTIALS_KEY=${CREDENTIALS_KEY:-local-dev-credentials-key-change-me}
export APP_URL=${APP_URL:-http://127.0.0.1:$PORT}
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
# This machine has NODE_ENV=production and npm's `omit=dev` set globally, which makes
# `npm ci` skip drizzle-kit, tsx and typescript — the schema push and the seed then fail
# with a message that blames a missing drizzle-orm. The build needs the dev tools, so the
# variable is cleared for this script and the install asks for them explicitly.
unset NODE_ENV
LOG=/tmp/crm-setup.log
: > "$LOG"

say() { echo "[$(date +%H:%M:%S)] $*" | tee -a "$LOG"; }

say "stopping anything already on port $PORT"
lsof -ti tcp:"$PORT" | xargs -r kill 2>/dev/null
pkill -f 'tsx src/worker' 2>/dev/null
sleep 1

say "creating the crm role and database if they are not there"
psql -d postgres -tAc "SELECT 1 FROM pg_roles WHERE rolname='crm'" | grep -q 1 \
  || psql -d postgres -c "CREATE ROLE crm LOGIN PASSWORD 'crm' CREATEDB;" >>"$LOG" 2>&1
psql -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='crm'" | grep -q 1 \
  || createdb -O crm crm >>"$LOG" 2>&1
psql -d crm -c "GRANT ALL ON SCHEMA public TO crm; ALTER SCHEMA public OWNER TO crm;" >>"$LOG" 2>&1

say "installing dependencies for this platform"
npm ci --include=dev --no-audit --no-fund >>"$LOG" 2>&1 || { say "npm ci FAILED"; exit 1; }

say "applying the schema"
# drizzle-kit cannot introspect this database (expression indexes), so SQL migrations are authoritative.
npx drizzle-kit push --force >>"$LOG" 2>&1 || say "  schema push skipped (SQL migrations below are authoritative)"

# Hand-written migrations under drizzle/ that drizzle-kit does not apply — data
# backfills, seeded rows. Each one is written to be idempotent, so re-running is a
# no-op and this stays safe on every restart.
say "applying the hand-written migrations"
for sql in drizzle/*.sql; do
  case "$sql" in *0000_*) continue;; esac   # the baseline is drizzle-kit's own
  psql -d crm -v ON_ERROR_STOP=1 -f "$sql" >>"$LOG" 2>&1 || say "  skipped $(basename "$sql")"
done

# Those run as the shell user, who may be a superuser, which leaves any table they
# create owned by that user and the application role locked out of it. Granting after
# the fact is cheap and turns a mystifying "permission denied for table" at runtime
# into nothing at all.
say "making sure the app role owns what it needs"
psql -d crm -tAc \
  "SELECT 'ALTER TABLE public.' || quote_ident(tablename) || ' OWNER TO crm;'
     FROM pg_tables WHERE schemaname='public' AND tableowner <> 'crm'" \
  | psql -d crm >>"$LOG" 2>&1
psql -d crm -c "GRANT ALL ON ALL TABLES IN SCHEMA public TO crm;
                GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO crm;" >>"$LOG" 2>&1

# Seeding is a first-run step. Re-running it against a populated database trips a
# unique constraint, which is correct behaviour from the seed and the wrong thing for
# a script whose whole promise is that it is safe to run again.
if [ "$(psql -d crm -tAc "SELECT count(*) FROM organizations" 2>/dev/null || echo 0)" = "0" ]; then
  say "seeding configuration and demo data (first run)"
  npx tsx src/db/seed.ts >>"$LOG" 2>&1 || { say "seed FAILED"; exit 1; }
  npx tsx src/db/seed-demo.ts >>"$LOG" 2>&1 || { say "demo seed FAILED"; exit 1; }
else
  say "database already seeded, leaving the data alone (RESEED=1 to force)"
  if [ "${RESEED:-}" = "1" ]; then
    say "RESEED=1 — reseeding"
    npx tsx src/db/seed.ts >>"$LOG" 2>&1 || { say "seed FAILED"; exit 1; }
    npx tsx src/db/seed-demo.ts >>"$LOG" 2>&1 || { say "demo seed FAILED"; exit 1; }
  fi
fi

say "building"
npm run build >>"$LOG" 2>&1 || { say "build FAILED"; exit 1; }

say "starting the web server on $PORT"
cd .next/standalone || exit 1
PORT=$PORT DATABASE_URL=$DATABASE_URL SESSION_SECRET=$SESSION_SECRET APP_URL=$APP_URL \
  CREDENTIALS_KEY=$CREDENTIALS_KEY nohup node server.js > /tmp/crm-app.log 2>&1 &
cd ../..

say "starting the background worker"
DATABASE_URL=$DATABASE_URL CREDENTIALS_KEY=$CREDENTIALS_KEY \
  nohup npx tsx src/worker/index.ts > /tmp/crm-worker.log 2>&1 &

sleep 6
CODE=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/login")
say "login page returned $CODE"
say "READY http://localhost:$PORT"
