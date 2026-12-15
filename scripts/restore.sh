#!/bin/bash
# Restore a backup into the running Docker database. DESTROYS the current data.
#   ./scripts/restore.sh backups/crm-20261028T000000Z.dump
set -euo pipefail
cd "$(dirname "$0")/.."
F="${1:?usage: restore.sh <file.dump>}"
[ -s "$F" ] || { echo "no such file: $F"; exit 1; }
read -r -p "This replaces ALL data in the CRM database with $F. Type RESTORE to continue: " ok
[ "$ok" = "RESTORE" ] || { echo "cancelled"; exit 1; }
docker compose up -d db
until docker compose exec -T db pg_isready -U crm -d crm >/dev/null 2>&1; do sleep 2; done
docker compose stop app worker caddy 2>/dev/null || true
docker compose exec -T db psql -U crm -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS crm WITH (FORCE)" -c "CREATE DATABASE crm OWNER crm"
docker compose exec -T db pg_restore -U crm -d crm --no-owner --role=crm --exit-on-error < "$F"
echo "restored. Starting the app (it applies any newer migrations on start)"
docker compose up -d
