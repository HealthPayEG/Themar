#!/usr/bin/env bash
# أكاديمية ثمار — first-time setup of a fresh Ubuntu 22.04/24.04 server.
#
#   sudo bash setup.sh themar.example.com https://github.com/<owner>/<repo>.git
#
# Installs PostgreSQL, Node 22 and Caddy, creates the database and service
# user, then hands over to install.sh (commands, cron, Caddy, systemd) and
# deploy.sh (first release, migrations, health check). Safe to run twice.
# The domain's A record must already point at this server.

set -euo pipefail

DOMAIN="${1:-}"; REPO_URL="${2:-}"
APP_USER=themar; BASE=/opt/themar

if [[ -z "$DOMAIN" || -z "$REPO_URL" ]]; then
  echo "usage: sudo bash setup.sh <domain> <git-repo-url>"; exit 1
fi
[[ $EUID -eq 0 ]] || { echo "run with sudo"; exit 1; }
say() { printf '\n\033[1;33m==> %s\033[0m\n' "$1"; }

say "Installing packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg git rsync postgresql postgresql-contrib ufw unattended-upgrades

if ! command -v node >/dev/null || [[ "$(node -v | cut -dv -f2 | cut -d. -f1)" -lt 20 ]]; then
  say "Installing Node 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs
fi

if ! command -v caddy >/dev/null; then
  say "Installing Caddy"
  apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
    | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
    > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq && apt-get install -y -qq caddy
fi

if ! id -u "$APP_USER" >/dev/null 2>&1; then
  say "Creating user $APP_USER"
  adduser --system --group --home "$BASE" --shell /usr/sbin/nologin "$APP_USER"
fi
mkdir -p "$BASE/releases"; chown "$APP_USER:$APP_USER" "$BASE" "$BASE/releases"

say "Setting up PostgreSQL"
systemctl enable --now postgresql
PASS_FILE="$BASE/.dbpass"
if [[ -f "$PASS_FILE" ]]; then DB_PASS="$(cat "$PASS_FILE")"
else DB_PASS="$(openssl rand -hex 24)"; echo "$DB_PASS" > "$PASS_FILE"; fi
chmod 600 "$PASS_FILE"; chown "$APP_USER:$APP_USER" "$PASS_FILE"
sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='themar'" | grep -q 1 \
  || sudo -u postgres psql -qc "CREATE ROLE themar LOGIN PASSWORD '$DB_PASS'"
sudo -u postgres psql -qc "ALTER ROLE themar PASSWORD '$DB_PASS'"
sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='themar'" | grep -q 1 \
  || sudo -u postgres createdb -O themar themar

ENV_FILE="$BASE/.env"
if [[ ! -f "$ENV_FILE" ]]; then
  say "Writing $ENV_FILE"
  cat > "$ENV_FILE" <<EOF
DATABASE_URL=postgres://themar:$DB_PASS@127.0.0.1:5432/themar
PORT=3000
TZ=Africa/Cairo
NODE_ENV=production
EOF
fi
chmod 600 "$ENV_FILE"; chown "$APP_USER:$APP_USER" "$ENV_FILE"

say "Fetching the code"
if [[ -d "$BASE/repo/.git" ]]; then
  sudo -u "$APP_USER" git -C "$BASE/repo" remote set-url origin "$REPO_URL"
  sudo -u "$APP_USER" git -C "$BASE/repo" fetch --quiet origin main
  sudo -u "$APP_USER" git -C "$BASE/repo" reset --quiet --hard origin/main
else
  rm -rf "$BASE/repo"
  sudo -u "$APP_USER" git clone --quiet --branch main "$REPO_URL" "$BASE/repo"
fi

bash "$BASE/repo/deploy/install.sh" "$DOMAIN"

say "Opening the firewall"
ufw allow OpenSSH >/dev/null; ufw allow 80,443/tcp >/dev/null; ufw --force enable >/dev/null

say "First release"
bash "$BASE/repo/deploy/deploy.sh"

cat <<EOF

────────────────────────────────────────────────
 Done. https://$DOMAIN

 Create the first admin account:
   cd /opt/themar/app && sudo -u themar node mkadmin.js <username> "<name>" admin

 Every day:
   themar-deploy     pull from GitHub, migrate, switch, health-check
   themar-rollback   back to the previous release
   themar-backup     dump now   ·   themar-backup --verify   prove it restores

 Backups run nightly at 01:17 and are restore-tested every Sunday.
 Restoring the old server's data instead?  themar-restore <file>
 (skip mkadmin then — see docs/RESTORE.md)
────────────────────────────────────────────────
EOF
