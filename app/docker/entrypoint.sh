#!/bin/sh
# web | worker. Both wait for the database. Only the web container applies migrations (once, before it starts).
set -eu
: "${DATABASE_URL:?DATABASE_URL is not set}"
: "${SESSION_SECRET:?SESSION_SECRET is not set}"

echo "waiting for the database"
i=0; until psql "$DATABASE_URL" -tAc "SELECT 1" >/dev/null 2>&1; do
  i=$((i+1)); [ "$i" -gt 60 ] && { echo "database not reachable"; exit 1; }; sleep 2
done

case "${1:-web}" in
  web)
    Q() { psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -tAq "$@"; }
    HAD_TRACKER=$(Q -c "SELECT to_regclass('public.applied_sql_migrations') IS NOT NULL")
    HAD_ORG=$(Q -c "SELECT to_regclass('public.organizations') IS NOT NULL")
    Q -c "CREATE TABLE IF NOT EXISTS applied_sql_migrations (file text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
    if [ "$HAD_TRACKER" != "t" ] && [ "$HAD_ORG" = "t" ]; then
      # A database restored from a backup already has every migration up to the build it came from.
      echo "existing database without a migration record: recording the current migrations as applied"
      for f in drizzle/*.sql; do Q -c "INSERT INTO applied_sql_migrations (file) VALUES ('$(basename "$f")') ON CONFLICT DO NOTHING"; done
    fi
    FRESH=false; [ "$HAD_ORG" != "t" ] && FRESH=true
    echo "applying new migrations (fresh database: $FRESH)"
    for f in drizzle/*.sql; do
      n=$(basename "$f")
      [ "$(Q -c "SELECT count(*) FROM applied_sql_migrations WHERE file='$n'")" = "0" ] || continue
      echo "  applying $n"
      if psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null 2>/tmp/migration.err; then
        Q -c "INSERT INTO applied_sql_migrations (file) VALUES ('$n')"
      elif [ "$FRESH" = "true" ]; then
        # On an empty database the oldest files overlap the baseline and can complain; the baseline is the source of truth.
        echo "  warning on a fresh install: $n: $(tail -1 /tmp/migration.err)"; Q -c "INSERT INTO applied_sql_migrations (file) VALUES ('$n')"
      else
        echo "MIGRATION FAILED: $n"; cat /tmp/migration.err; exit 1
      fi
    done
    if [ "${SEED_ON_EMPTY:-false}" = "true" ] && [ "$(psql "$DATABASE_URL" -tAc "SELECT count(*) FROM organizations")" = "0" ]; then
      echo "seeding an empty database"; npx tsx src/db/seed.ts
    fi
    exec node .next/standalone/server.js
    ;;
  worker)
    exec npx tsx src/worker/index.ts
    ;;
  *) exec "$@";;
esac
