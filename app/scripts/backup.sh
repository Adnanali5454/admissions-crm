#!/bin/bash
# Database backup: a compressed custom-format dump, kept for BACKUP_KEEP_DAYS (default 30), with an
# optional encrypted off-server copy. Run nightly from cron or a scheduler; point-in-time recovery
# (WAL archiving) is the managed-Postgres feature that gets the data-loss window under an hour —
# this is the floor that works anywhere.
set -euo pipefail
: "${DATABASE_URL:?set DATABASE_URL}"
DIR=${BACKUP_DIR:-./backups}
KEEP=${BACKUP_KEEP_DAYS:-30}
mkdir -p "$DIR"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT="$DIR/crm-$STAMP.dump"
pg_dump --format=custom --compress=6 --no-owner --dbname="$DATABASE_URL" --file="$OUT"
echo "dumped $(du -h "$OUT" | cut -f1) -> $OUT"
# Off-server, encrypted copy. Needs BACKUP_GPG_RECIPIENT and either BACKUP_S3_URI (aws cli) or BACKUP_RSYNC_TARGET.
if [ -n "${BACKUP_GPG_RECIPIENT:-}" ]; then
  gpg --batch --yes --trust-model always -r "$BACKUP_GPG_RECIPIENT" -o "$OUT.gpg" -e "$OUT"
  [ -n "${BACKUP_S3_URI:-}" ] && aws s3 cp "$OUT.gpg" "$BACKUP_S3_URI/" && echo "copied to $BACKUP_S3_URI"
  [ -n "${BACKUP_RSYNC_TARGET:-}" ] && rsync -a "$OUT.gpg" "$BACKUP_RSYNC_TARGET/" && echo "copied to $BACKUP_RSYNC_TARGET"
fi
# The encryption key is not stored with the backup. Old dumps expire after KEEP days, which is also the outer
# limit for an erased person's data to leave backups.
find "$DIR" -name 'crm-*.dump*' -mtime +"$KEEP" -delete
