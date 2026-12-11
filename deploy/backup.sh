#!/usr/bin/env bash
# Database backups.
#
#   themar-backup            dump now, keep 14 days, copy off-site if configured
#   themar-backup --verify   restore the newest dump into a scratch database
#                            and count what came back; nothing live is touched
#
# The dump is the system's memory: attendance, who collected whom, every
# handover. The code rebuilds from GitHub in minutes; this cannot be rebuilt.
#
# Off-site copy: put an rsync destination in /opt/themar/backup-remote, e.g.
#   backup@203.0.113.10:/srv/themar/
# and give root an SSH key that host accepts. Without it, backups stay on this
# server — and are lost with it.

set -euo pipefail

BASE=/opt/themar
DIR="$BASE/backups"
KEEP_DAYS=14
DB=themar

mkdir -p "$DIR"
chown themar:themar "$DIR" 2>/dev/null || true
chmod 700 "$DIR"

if [[ "${1:-}" == "--verify" ]]; then
  latest="$(ls -1t "$DIR"/themar-*.sql.gz 2>/dev/null | head -1 || true)"
  [[ -n "$latest" ]] || { echo "✗ no backup to verify" >&2; exit 1; }
  scratch="themar_verify_$$"
  trap 'sudo -u postgres dropdb --if-exists "$scratch" >/dev/null 2>&1 || true' EXIT
  sudo -u postgres createdb -O themar "$scratch"
  zcat "$latest" | sudo -u postgres psql -q -v ON_ERROR_STOP=1 "$scratch" >/dev/null
  counts="$(sudo -u postgres psql -tA "$scratch" -c \
    "SELECT (SELECT count(*) FROM students) || ' students, '
         || (SELECT count(*) FROM guardians) || ' guardians, '
         || (SELECT count(*) FROM classes) || ' classes, '
         || (SELECT count(*) FROM events) || ' events'")"
  students="${counts%% *}"
  if [[ "$students" -gt 0 ]]; then
    echo "✓ $(date '+%F %H:%M') $(basename "$latest") restores: $counts"
  else
    echo "✗ $(basename "$latest") restored but holds no students — investigate" >&2
    exit 1
  fi
  exit 0
fi

STAMP="$(date +%F-%H%M)"
OUT="$DIR/themar-$STAMP.sql.gz"
TMP="$OUT.partial"

# peer authentication as postgres: no password on any command line
sudo -u postgres pg_dump "$DB" | gzip -9 > "$TMP"

# a dump that is suspiciously small means pg_dump failed part-way
SIZE=$(stat -c %s "$TMP")
if [[ "$SIZE" -lt 2000 ]]; then
  echo "✗ backup looks truncated (${SIZE} bytes) — kept as $(basename "$TMP"), check the database" >&2
  exit 1
fi
mv "$TMP" "$OUT"
chmod 600 "$OUT"

find "$DIR" -name 'themar-*.sql.gz' -mtime +$KEEP_DAYS -delete
find "$DIR" -name '*.partial' -mtime +1 -delete

echo "✓ $(date '+%F %H:%M') $(basename "$OUT") ($(numfmt --to=iec "$SIZE" 2>/dev/null || echo "$SIZE bytes")), $(ls -1 "$DIR"/themar-*.sql.gz | wc -l) on disk"

if [[ -s "$BASE/backup-remote" ]]; then
  dest="$(head -1 "$BASE/backup-remote")"
  if command -v rsync >/dev/null && rsync -a --timeout=60 "$DIR"/themar-*.sql.gz "$dest"; then
    echo "  copied off-site to $dest"
  else
    echo "✗ off-site copy to $dest failed" >&2
    exit 1
  fi
else
  echo "  not copied off-site: no /opt/themar/backup-remote configured"
fi
