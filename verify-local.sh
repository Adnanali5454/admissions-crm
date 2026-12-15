#!/bin/bash
# Prove the locally-hosted instance actually works, not just that it listens.
set -u
cd "$(dirname "$0")/app" || exit 1
export PATH=/opt/homebrew/bin:/usr/local/bin:$PATH
export DATABASE_URL=postgres://crm:crm@127.0.0.1:5432/crm
export SESSION_SECRET=local-dev-secret-change-me
# The same key run-local.sh starts the server with. Without it the suites derive a
# different key from SESSION_SECRET, so a credential this script writes cannot be
# decrypted by the server it is testing — which looks exactly like a broken feature.
export CREDENTIALS_KEY=${CREDENTIALS_KEY:-local-dev-credentials-key-change-me}
export BASE=http://127.0.0.1:${PORT:-3200}

# The browser suites need a real Chromium. Playwright's own download is skipped on this
# machine, so Google Chrome stands in for it — same engine, and it is already here. If
# neither is present the two browser audits are skipped rather than reported as failures,
# and the line below says so.
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
if [ -z "${CHROMIUM_PATH:-}" ] && [ -x "$CHROME" ]; then export CHROMIUM_PATH="$CHROME"; fi

LOG=/tmp/crm-verify.log
: > "$LOG"
{
  echo "=== route smoke ==="
  npx tsx smoke.ts 2>&1 | tail -3
  echo "=== authorization ==="
  npx tsx security.ts 2>&1 | tail -3
  echo "=== http api ==="
  npx tsx api.ts 2>&1 | tail -3
  echo "=== knowledge-base gaps ==="
  npx tsx kb.ts 2>&1 | tail -3
  echo "=== role matrix ==="
  npx tsx roles.ts 2>&1 | tail -3
  # Every catalogued capability is on a screen, not merely in a table — including
  # the module list itself, so a screen that exists as a route but not in the sidebar
  # is caught here rather than by somebody failing to find it.
  echo "=== capture-to-screen parity ==="
  npx tsx parity.ts 2>&1 | tail -3
  # The three surfaces a stranger reaches: applying, being called, and being
  # imported. None of them involves a CRM login, so none of them is covered by the
  # suites above.
  echo "=== applications and the portal ==="
  npx tsx applications.ts 2>&1 | tail -3
  echo "=== inbound call webhook ==="
  npx tsx telephony.ts 2>&1 | tail -3
  echo "=== data migration ==="
  npx tsx migration.ts 2>&1 | tail -3
  echo "=== html structure ==="
  npx tsx htmlcheck.ts 2>&1 | tail -2

  if [ -n "${CHROMIUM_PATH:-}" ] && [ -x "${CHROMIUM_PATH:-}" ]; then
    echo "=== dead controls ==="
    npx tsx controls.ts 2>&1 | tail -3
    echo "=== phone width ==="
    npx tsx phone.ts 2>&1 | tail -3
  else
    echo "=== browser audits ==="
    echo "skipped: no Chromium or Chrome found; set CHROMIUM_PATH to run them"
  fi

  echo "=== worker ==="
  tail -4 /tmp/crm-worker.log
  echo "=== jobs ==="
  psql -d crm -c "SELECT kind, state, count(*) FROM jobs GROUP BY 1,2 ORDER BY 1;"
  echo "DONE"
} >> "$LOG" 2>&1
