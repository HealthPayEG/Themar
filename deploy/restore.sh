#!/usr/bin/env bash
# Put a backup back as the live database.
#
#   themar-restore /root/themar-2026-12-11-2251.sql.gz
#   themar-restore /root/themar-….sql.gz --yes      (no question asked)
#
# Used in two situations:
#   · this server is fine but the data is wrong (a bad import, a mistake)
#   · a fresh server after the old one was lost — see docs/RESTORE.md
#
# Nothing is deleted. The database being replaced is renamed to
# themar_before_<date> and kept until you drop it yourself. If anything
# fails part-way, that database is put back and the app restarted on it.
#
# After loading, migrations run, so an older backup still works with newer code.

set -euo pipefail

BASE="${THEMAR_BASE:-/opt/themar}"
SERVICE="${THEMAR_SERVICE:-themar}"
DB=themar
read -r -a PG <<< "${THEMAR_PG_AS:-sudo -u postgres}"     # how to act as the database superuser
read -r -a APP <<< "${THEMAR_APP_AS:-sudo -u themar}"     # how to act as the app user

die() { echo "✗ $*" >&2; exit 1; }
pg()  { "${PG[@]}" "$@"; }

FILE="${1:-}"; YES="${2:-}"
[[ -n "$FILE" ]] || die "usage: themar-restore <backup.sql.gz>
  newest on this server: $(ls -1t "$BASE"/backups/themar-*.sql.gz 2>/dev/null | head -1 || echo none)"
[[ -f "$FILE" ]] || die "no such file: $FILE"
gzip -t "$FILE" 2>/dev/null || die "$(basename "$FILE") is incomplete or damaged — download it again"
zgrep -q 'CREATE TABLE public.students' "$FILE" || die "$(basename "$FILE") is not a Themar backup"

echo "Backup:  $(basename "$FILE") ($(stat -c %s "$FILE") bytes, $(date -r "$FILE" '+%F %H:%M'))"
EXISTS="$(pg psql -tAc "SELECT 1 FROM pg_database WHERE datname = '$DB'" || true)"
if [[ -n "$EXISTS" ]]; then
  echo "Live:    $(pg psql -d "$DB" -tAc "SELECT count(*) FROM students" 2>/dev/null || echo '?') students now"
fi
if [[ "$YES" != "--yes" ]]; then
  echo
  echo "This replaces the live database with the backup. The app stops for a few seconds."
  echo "The current database is kept, not deleted."
  read -r -p "Type RESTORE to continue: " answer
  [[ "$answer" == "RESTORE" ]] || die "cancelled — nothing changed"
fi

KEEP="${DB}_before_$(date +%Y%m%d_%H%M%S)"
PORT="$(grep -E '^PORT=' "$BASE/.env" 2>/dev/null | cut -d= -f2 || true)"; PORT="${PORT:-3000}"

put_back() {
  echo "✗ restore failed — putting the previous database back" >&2
  pg dropdb --if-exists "$DB" >/dev/null 2>&1 || true
  [[ -n "$EXISTS" ]] && pg psql -qc "ALTER DATABASE \"$KEEP\" RENAME TO $DB" >/dev/null 2>&1 || true
  systemctl start "$SERVICE" >/dev/null 2>&1 || true
  echo "  the app is running on the previous database again" >&2
}

systemctl stop "$SERVICE" >/dev/null 2>&1 || true
if [[ -n "$EXISTS" ]]; then
  pg psql -qc "SELECT pg_terminate_backend(pid) FROM pg_stat_activity
               WHERE datname = '$DB' AND pid <> pg_backend_pid()" >/dev/null
  pg psql -qc "ALTER DATABASE $DB RENAME TO \"$KEEP\""
fi
trap put_back ERR

pg createdb -O themar "$DB"
zcat "$FILE" | pg psql -q -v ON_ERROR_STOP=1 -d "$DB" >/dev/null
(cd "$BASE/app" && "${APP[@]}" env THEMAR_ENV="$BASE/.env" node src/migrate.js)

COUNTS="$(pg psql -d "$DB" -tAc \
  "SELECT (SELECT count(*) FROM students WHERE active) || ' students, '
       || (SELECT count(*) FROM guardians) || ' guardians, '
       || (SELECT count(*) FROM staff WHERE deleted_at IS NULL) || ' staff accounts'")"

systemctl start "$SERVICE"
for _ in $(seq 1 20); do
  curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 || { false; }
trap - ERR

echo "✓ restored $(basename "$FILE"): $COUNTS — the app is up"
if [[ -n "$EXISTS" ]]; then
  echo "  previous database kept as $KEEP"
  echo "  when you are happy:  sudo -u postgres dropdb $KEEP"
fi
