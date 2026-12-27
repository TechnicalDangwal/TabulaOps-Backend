#!/usr/bin/env bash
set -euo pipefail

# Pings the TabulaOps API health endpoint on an interval to prevent free-tier hibernation.
# Usage:
#   ./scripts/keep-alive.sh
#   API_URL="https://tabulaops-api.onrender.com/api/v1/health" INTERVAL_SECONDS=600 ./scripts/keep-alive.sh

API_URL="${API_URL:-https://tabulaops-api.onrender.com/api/v1/health}"
INTERVAL_SECONDS="${INTERVAL_SECONDS:-600}"

echo "Keeping alive: $API_URL (every ${INTERVAL_SECONDS}s). Press Ctrl+C to stop."

while true; do
  TIMESTAMP="$(date -u '+%Y-%m-%d %H:%M:%S UTC')"
  HTTP_CODE="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 60 "$API_URL" || echo 'ERR')"
  echo "[$TIMESTAMP] GET $API_URL -> HTTP $HTTP_CODE"
  sleep "$INTERVAL_SECONDS"
done
