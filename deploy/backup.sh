#!/usr/bin/env bash
# Dump the database to /opt/themar/backups and keep the last 14 days.
# Installed by setup.sh as a daily cron job; also safe to run by hand.
#
#   sudo bash /opt/themar/repo/deploy/backup.sh
#
# The dump is the whole system's memory: attendance, who collected whom,
# every handover. The code can be rebuilt from GitHub in minutes; this cannot
# be rebuilt at all. Copy it off the server regularly.

set -euo pipefail

BASE=/opt/themar
DIR="$BASE/backups"
KEEP_DAYS=14

mkdir -p "$DIR"
chown themar:themar "$DIR" 2>/dev/null || true
chmod 700 "$DIR"

URL="$(grep ^DATABASE_URL "$BASE/.env" | cut -d= -f2-)"
STAMP="$(date +%F-%H%M)"
OUT="$DIR/themar-$STAMP.sql.gz"

sudo -u themar pg_dump "$URL" | gzip -9 > "$OUT"

# a dump that is suspiciously small means pg_dump failed part-way
SIZE=$(stat -c %s "$OUT")
if [[ "$SIZE" -lt 2000 ]]; then
  echo "backup looks truncated (${SIZE} bytes) — keeping it, but check the database" >&2
  exit 1
fi

find "$DIR" -name 'themar-*.sql.gz' -mtime +$KEEP_DAYS -delete

echo "✓ $OUT ($(numfmt --to=iec "$SIZE" 2>/dev/null || echo "$SIZE bytes"))"
echo "  $(ls -1 "$DIR" | wc -l) backup(s) on disk, keeping $KEEP_DAYS days"
echo
echo "  These live on the same server as the data. If the droplet is lost,"
echo "  so are they — copy them off with:"
echo "    scp root@<server>:$DIR/themar-*.sql.gz ."
