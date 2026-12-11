#!/usr/bin/env bash
# Build a release from the checked-out repo, migrate, switch, check, and roll
# back automatically if the new release does not come up healthy.
#
# Run through `themar-deploy`, which first pulls the latest code. Each release
# lives in its own folder under /opt/themar/releases; /opt/themar/app is a
# symlink to the live one. `themar-rollback` switches back to the previous.

set -euo pipefail

BASE="${THEMAR_BASE:-/opt/themar}"
SERVICE="${THEMAR_SERVICE:-themar}"
APP_USER="${THEMAR_USER:-themar}"
REPO="$BASE/repo"
RELEASES="$BASE/releases"
KEEP=5

as_app() { if [[ "$(id -un)" == "$APP_USER" ]]; then "$@"; else sudo -u "$APP_USER" "$@"; fi; }
say()    { printf '\033[1;33m==> %s\033[0m\n' "$1"; }

PORT="$(grep -E '^PORT=' "$BASE/.env" 2>/dev/null | cut -d= -f2- || true)"; PORT="${PORT:-3000}"

healthy() {
  for _ in $(seq 1 20); do
    if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

# as the repo's owner: git refuses a repo owned by another user ("dubious ownership")
sha="$(as_app git -C "$REPO" rev-parse --short HEAD)"
stamp="$(date +%Y%m%d-%H%M%S)"
new="$RELEASES/$stamp-$sha"

say "Building release $stamp-$sha"
mkdir -p "$new"
for item in src public migrations package.json package-lock.json mkadmin.js; do
  cp -r "$REPO/$item" "$new/"
done
chown -R "$APP_USER:$APP_USER" "$RELEASES"

say "Installing exact dependency versions from the lockfile"
( cd "$new" && as_app npm ci --omit=dev --no-audit --no-fund --loglevel=error )

say "Migrating the database"
# migrate.js reads /opt/themar/.env itself; nothing secret goes on a command line
# the path of the env file goes through `env`, because sudo drops the environment
( cd "$new" && as_app env THEMAR_ENV="$BASE/.env" node src/migrate.js )

# first run under this script: /opt/themar/app is still a plain folder
prev=""
if [[ -L "$BASE/app" ]]; then
  prev="$(readlink -f "$BASE/app")"
elif [[ -d "$BASE/app" ]]; then
  prev="$RELEASES/legacy-$stamp"
  mv "$BASE/app" "$prev"
  say "Kept the previous install as $(basename "$prev")"
fi

say "Switching to the new release"
ln -sfn "$new" "$BASE/app.next" && mv -T "$BASE/app.next" "$BASE/app"
systemctl restart "$SERVICE"

if healthy; then
  echo "$new" > "$BASE/current-release"
  [[ -n "$prev" ]] && echo "$prev" > "$BASE/previous-release"
  # keep the newest few, never the live one or the one before it
  ls -1dt "$RELEASES"/*/ 2>/dev/null | sed 's:/*$::' | tail -n +$((KEEP + 1)) | while read -r old; do
    [[ "$old" == "$new" || "$old" == "$prev" ]] || rm -rf "$old"
  done
  echo "✓ deployed $stamp-$sha"
else
  echo "✗ the new release did not answer /health — rolling back" >&2
  journalctl -u "$SERVICE" -n 30 --no-pager >&2 || true
  if [[ -n "$prev" ]]; then
    ln -sfn "$prev" "$BASE/app.next" && mv -T "$BASE/app.next" "$BASE/app"
    systemctl restart "$SERVICE"
    healthy && echo "✓ rolled back to $(basename "$prev"); nothing changed for users" >&2
  fi
  exit 1
fi

# refresh the installed commands, cron jobs and Caddy config from this release.
# The release is already live and healthy by now, so a problem here is a
# warning, not a failed deploy.
if [[ $EUID -eq 0 && -x "$REPO/deploy/install.sh" ]]; then
  bash "$REPO/deploy/install.sh" --quiet \
    || echo "⚠ the release is live, but refreshing the tooling failed — run: sudo bash $REPO/deploy/install.sh" >&2
fi
exit 0
