#!/usr/bin/env bash
# Switch back to the previous release and restart.
#
# The database is NOT rolled back: migrations only ever add, so the previous
# release still runs against the newer schema.

set -euo pipefail
BASE="${THEMAR_BASE:-/opt/themar}"
SERVICE="${THEMAR_SERVICE:-themar}"

prev="$(cat "$BASE/previous-release" 2>/dev/null || true)"
if [[ -z "$prev" || ! -d "$prev" ]]; then
  echo "no previous release recorded — nothing to roll back to" >&2
  exit 1
fi
cur="$(readlink -f "$BASE/app")"

ln -sfn "$prev" "$BASE/app.next" && mv -T "$BASE/app.next" "$BASE/app"
systemctl restart "$SERVICE"

PORT="$(grep -E '^PORT=' "$BASE/.env" 2>/dev/null | cut -d= -f2- || true)"; PORT="${PORT:-3000}"
for _ in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    echo "$prev" > "$BASE/current-release"
    echo "$cur"  > "$BASE/previous-release"
    echo "✓ now running $(basename "$prev")  (run themar-rollback again to return to $(basename "$cur"))"
    exit 0
  fi
  sleep 1
done
echo "✗ $(basename "$prev") did not answer /health either — check: journalctl -u $SERVICE -n 50" >&2
exit 1
