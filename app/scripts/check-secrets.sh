#!/bin/bash
# Fail if something that looks like a live credential is committed. Placeholders in .env.example and docs are fine.
set -u
cd "$(dirname "$0")/.."
PAT='(sk_live_[A-Za-z0-9]{16,}|rzp_live_[A-Za-z0-9]{10,}|AKIA[0-9A-Z]{16}|-----BEGIN (RSA|EC|OPENSSH|PRIVATE) |xox[baprs]-[A-Za-z0-9-]{10,}|EAA[A-Za-z0-9]{40,})'
HITS=$(git ls-files -z 2>/dev/null | xargs -0 grep -InE "$PAT" 2>/dev/null | grep -v "\.example" || true)
if [ -n "$HITS" ]; then echo "possible secrets committed:"; echo "$HITS"; exit 1; fi
echo "no secrets found"
