#!/bin/bash
# Restore drill: restore the newest dump into a throwaway database, compare row counts with the live
# one, and log the result. A backup nobody has restored is a hope, not a backup. Run quarterly.
set -euo pipefail
: "${DATABASE_URL:?set DATABASE_URL}"
DIR=${BACKUP_DIR:-./backups}
DUMP=$(ls -1t "$DIR"/crm-*.dump 2>/dev/null | head -1 || true)
[ -n "$DUMP" ] || { echo "no dump found in $DIR"; exit 1; }
SCRATCH="crm_restore_drill_$(date +%s)"
ADMIN_URL=${ADMIN_DATABASE_URL:-${DATABASE_URL%/*}/postgres}
psql "$ADMIN_URL" -c "CREATE DATABASE $SCRATCH" >/dev/null
trap 'psql "$ADMIN_URL" -c "DROP DATABASE IF EXISTS $SCRATCH" >/dev/null' EXIT
START=$(date +%s)
pg_restore --no-owner --dbname="${DATABASE_URL%/*}/$SCRATCH" "$DUMP"
SECS=$(( $(date +%s) - START ))
FAIL=0
for T in leads lead_activities followups payments consent_records ownership_spans audit_log; do
  LIVE=$(psql "$DATABASE_URL" -tAc "SELECT count(*) FROM $T")
  REST=$(psql "${DATABASE_URL%/*}/$SCRATCH" -tAc "SELECT count(*) FROM $T")
  # The live database keeps moving after the dump, so the restored count may be lower, never higher.
  if [ "$REST" -gt "$LIVE" ]; then echo "FAIL $T: restored $REST > live $LIVE"; FAIL=1; else echo "ok   $T: restored $REST (live $LIVE)"; fi
done
LINE="$(date -u +%FT%TZ) drill dump=$(basename "$DUMP") restore_seconds=$SECS result=$([ $FAIL = 0 ] && echo pass || echo FAIL)"
echo "$LINE" | tee -a "$DIR/restore-drills.log"
exit $FAIL
