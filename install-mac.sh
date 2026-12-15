#!/bin/bash
# Install the CRM as two background services on this Mac (web server + worker), started
# at login and restarted if they crash. PostgreSQL is already a Homebrew service.
#
#   ./install-mac.sh            install (or reinstall) and start
#   ./install-mac.sh uninstall  stop and remove
#
# Run ./run-local.sh once first: it builds the app, applies migrations and seeds the data.
# Re-run this script after every rebuild so the services pick up the new build.
set -eu

ROOT="$(cd "$(dirname "$0")" && pwd)"
APP="$ROOT/app"
AGENTS="$HOME/Library/LaunchAgents"
LOGS="$HOME/Library/Logs/crm"
WEB=com.local.crm.web
WORKER=com.local.crm.worker
NODE=${NODE:-/usr/local/bin/node}
PORT=${PORT:-3200}
DATABASE_URL=${DATABASE_URL:-postgres://crm:crm@127.0.0.1:5432/crm}
SESSION_SECRET=${SESSION_SECRET:-local-dev-secret-change-me}
CREDENTIALS_KEY=${CREDENTIALS_KEY:-local-dev-credentials-key-change-me}
APP_URL=${APP_URL:-http://127.0.0.1:$PORT}
UID_=$(id -u)

stop() {
  for label in "$WEB" "$WORKER"; do
    launchctl bootout "gui/$UID_/$label" 2>/dev/null || true
  done
}

if [ "${1:-install}" = "uninstall" ]; then
  stop
  rm -f "$AGENTS/$WEB.plist" "$AGENTS/$WORKER.plist"
  echo "removed. Logs are left in $LOGS"
  exit 0
fi

[ -f "$APP/.next/standalone/server.js" ] || { echo "no build found — run ./run-local.sh first"; exit 1; }
[ -x "$NODE" ] || { echo "node not found at $NODE (set NODE=...)"; exit 1; }

mkdir -p "$AGENTS" "$LOGS"

# Anything started by run-local.sh holds the port; hand it over to launchd.
stop
lsof -ti tcp:"$PORT" | xargs kill 2>/dev/null || true
pkill -f 'tsx src/worker' 2>/dev/null || true
sleep 1

plist() { # label, working dir, log name, then the program arguments
  local label=$1 dir=$2 log=$3; shift 3
  {
    echo '<?xml version="1.0" encoding="UTF-8"?>'
    echo '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
    echo '<plist version="1.0"><dict>'
    echo "<key>Label</key><string>$label</string>"
    echo '<key>ProgramArguments</key><array>'
    for a in "$@"; do echo "<string>$a</string>"; done
    echo '</array>'
    echo "<key>WorkingDirectory</key><string>$dir</string>"
    echo '<key>EnvironmentVariables</key><dict>'
    echo "<key>PORT</key><string>$PORT</string>"
    echo '<key>HOSTNAME</key><string>0.0.0.0</string>'
    echo "<key>DATABASE_URL</key><string>$DATABASE_URL</string>"
    echo "<key>SESSION_SECRET</key><string>$SESSION_SECRET</string>"
    echo "<key>CREDENTIALS_KEY</key><string>$CREDENTIALS_KEY</string>"
    echo "<key>APP_URL</key><string>$APP_URL</string>"
    echo '<key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>'
    echo '</dict>'
    echo '<key>RunAtLoad</key><true/>'
    echo '<key>KeepAlive</key><true/>'
    echo '<key>ThrottleInterval</key><integer>10</integer>'
    echo "<key>StandardOutPath</key><string>$LOGS/$log.log</string>"
    echo "<key>StandardErrorPath</key><string>$LOGS/$log.log</string>"
    echo '</dict></plist>'
  } > "$AGENTS/$label.plist"
}

plist "$WEB" "$APP/.next/standalone" web "$NODE" server.js
plist "$WORKER" "$APP" worker "$NODE" node_modules/tsx/dist/cli.mjs src/worker/index.ts

for label in "$WEB" "$WORKER"; do
  launchctl bootstrap "gui/$UID_" "$AGENTS/$label.plist"
done

for _ in $(seq 1 20); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/login" || true)
  [ "$code" = "200" ] && break
  sleep 1
done
echo "login page returned $code"
echo "running at http://localhost:$PORT   logs: $LOGS"
