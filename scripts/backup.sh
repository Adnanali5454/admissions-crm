#!/bin/bash
# Nightly database backup for the Docker deployment. Run from the repo folder on the server.
#   cron:  0 2 * * *  cd /srv/crm && ./scripts/backup.sh >> backups/backup.log 2>&1
# Keeps BACKUP_KEEP_DAYS (default 30). Optional off-server copy: set BACKUP_S3_URI (needs the aws cli).
set -euo pipefail
cd "$(dirname "$0")/.."
DIR="${BACKUP_DIR:-./backups}"; KEEP="${BACKUP_KEEP_DAYS:-30}"
mkdir -p "$DIR"
OUT="$DIR/crm-$(date -u +%Y%m%dT%H%M%SZ).dump"
docker compose exec -T db pg_dump -U crm -d crm --format=custom --compress=6 --no-owner > "$OUT"
[ -s "$OUT" ] || { echo "backup is empty, removing"; rm -f "$OUT"; exit 1; }
echo "backup written: $OUT ($(du -h "$OUT" | cut -f1))"
if [ -n "${BACKUP_S3_URI:-}" ]; then aws s3 cp "$OUT" "$BACKUP_S3_URI/" && echo "copied to $BACKUP_S3_URI"; fi
find "$DIR" -name 'crm-*.dump' -mtime +"$KEEP" -delete
