#!/usr/bin/env bash
# أكاديمية ثمار — one-shot server setup on a fresh Ubuntu 22.04/24.04 droplet.
#
#   sudo bash setup.sh themar.peacepay.me https://github.com/<user>/<repo>.git
#
# Installs PostgreSQL, Node, Caddy; creates the database, the service user,
# the systemd unit and the `themar-deploy` command; then starts the app.
# Safe to run twice — every step checks before acting.

set -euo pipefail

DOMAIN="${1:-}"
REPO="${2:-}"
APP_USER="themar"
BASE="/opt/themar"

if [[ -z "$DOMAIN" || -z "$REPO" ]]; then
  echo "usage: sudo bash setup.sh <domain> <git-repo-url>"
  echo "   eg: sudo bash setup.sh themar.peacepay.me https://github.com/me/Themar.git"
  exit 1
fi
if [[ $EUID -ne 0 ]]; then echo "run with sudo"; exit 1; fi

say() { printf '\n\033[1;33m==> %s\033[0m\n' "$1"; }

# ---------- packages ----------
say "Installing packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg git postgresql postgresql-contrib ufw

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
  apt-get update -qq
  apt-get install -y -qq caddy
fi

# ---------- service user ----------
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  say "Creating user $APP_USER"
  adduser --system --group --home "$BASE" --shell /usr/sbin/nologin "$APP_USER"
fi
mkdir -p "$BASE"
chown "$APP_USER:$APP_USER" "$BASE"

# ---------- database ----------
say "Setting up PostgreSQL"
systemctl enable --now postgresql

DB_PASS_FILE="$BASE/.dbpass"
if [[ -f "$DB_PASS_FILE" ]]; then
  DB_PASS="$(cat "$DB_PASS_FILE")"
else
  DB_PASS="$(openssl rand -hex 24)"
  echo "$DB_PASS" > "$DB_PASS_FILE"
  chmod 600 "$DB_PASS_FILE"; chown "$APP_USER:$APP_USER" "$DB_PASS_FILE"
fi

sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='themar'" | grep -q 1 \
  || sudo -u postgres psql -qc "CREATE ROLE themar LOGIN PASSWORD '$DB_PASS'"
sudo -u postgres psql -qc "ALTER ROLE themar PASSWORD '$DB_PASS'"
sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='themar'" | grep -q 1 \
  || sudo -u postgres createdb -O themar themar

# ---------- environment ----------
ENV_FILE="$BASE/.env"
if [[ ! -f "$ENV_FILE" ]]; then
  say "Writing $ENV_FILE"
  cat > "$ENV_FILE" <<EOF
DATABASE_URL=postgres://themar:$DB_PASS@127.0.0.1:5432/themar
SESSION_SECRET=$(openssl rand -hex 32)
PORT=3000
TZ=Africa/Cairo
NODE_ENV=production
EOF
else
  sed -i "s#^DATABASE_URL=.*#DATABASE_URL=postgres://themar:$DB_PASS@127.0.0.1:5432/themar#" "$ENV_FILE"
fi
chmod 600 "$ENV_FILE"; chown "$APP_USER:$APP_USER" "$ENV_FILE"

# ---------- code ----------
say "Fetching the code"
if [[ -d "$BASE/repo/.git" ]]; then
  sudo -u "$APP_USER" git -C "$BASE/repo" remote set-url origin "$REPO"
  sudo -u "$APP_USER" git -C "$BASE/repo" fetch origin main
  sudo -u "$APP_USER" git -C "$BASE/repo" reset --hard origin/main
else
  rm -rf "$BASE/repo"
  sudo -u "$APP_USER" git clone --branch main "$REPO" "$BASE/repo"
fi

mkdir -p "$BASE/app"
cp -r "$BASE/repo/src" "$BASE/repo/public" "$BASE/repo/package.json" "$BASE/app/" 2>/dev/null || true
cp "$BASE/repo/mkadmin.js" "$BASE/app/" 2>/dev/null || true
chown -R "$APP_USER:$APP_USER" "$BASE/app"

say "Installing dependencies"
cd "$BASE/app"
sudo -u "$APP_USER" npm install --omit=dev --no-audit --no-fund

say "Applying the database schema"
sudo -u "$APP_USER" psql "$(grep ^DATABASE_URL "$ENV_FILE" | cut -d= -f2-)" \
  -v ON_ERROR_STOP=1 -q -f "$BASE/repo/schema.sql"

# ---------- service ----------
say "Installing the systemd service"
cat > /etc/systemd/system/themar.service <<EOF
[Unit]
Description=Themar Academy pickup system
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=$APP_USER
Group=$APP_USER
WorkingDirectory=$BASE/app
EnvironmentFile=$BASE/.env
ExecStart=/usr/bin/node src/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$BASE
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable themar >/dev/null
systemctl restart themar

# ---------- caddy ----------
say "Configuring Caddy for $DOMAIN"
cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
    encode gzip zstd

    header {
        -Server
        X-Content-Type-Options "nosniff"
        Referrer-Policy "same-origin"
    }

    # never cache the pages themselves, so a deploy is live immediately
    @html path *.html / /admin /staff /app /import /requests /signup /r/*
    header @html Cache-Control "no-store"

    reverse_proxy 127.0.0.1:3000
}
EOF
caddy validate --config /etc/caddy/Caddyfile >/dev/null
systemctl enable caddy >/dev/null
systemctl reload caddy || systemctl restart caddy

# ---------- deploy command ----------
say "Installing the themar-deploy command"
cat > /usr/local/bin/themar-deploy <<'EOF'
#!/usr/bin/env bash
# Pull the latest code from GitHub and restart the app.
set -euo pipefail
BASE=/opt/themar
sudo -u themar git -C "$BASE/repo" fetch origin main
sudo -u themar git -C "$BASE/repo" reset --hard origin/main
cp -r "$BASE/repo/src" "$BASE/repo/public" "$BASE/repo/package.json" "$BASE/app/"
cp "$BASE/repo/mkadmin.js" "$BASE/app/" 2>/dev/null || true
chown -R themar:themar "$BASE/app"
cd "$BASE/app"
sudo -u themar npm install --omit=dev --no-audit --no-fund
sudo -u themar psql "$(grep ^DATABASE_URL "$BASE/.env" | cut -d= -f2-)" \
  -v ON_ERROR_STOP=1 -q -f "$BASE/repo/schema.sql"
systemctl restart themar
sleep 2
systemctl is-active --quiet themar && echo "✓ deployed" || {
  echo "✗ the service did not start:"; journalctl -u themar -n 30 --no-pager; exit 1; }
EOF
chmod +x /usr/local/bin/themar-deploy

# ---------- nightly backup ----------
say "Installing the nightly backup"
install -m 755 "$BASE/repo/deploy/backup.sh" /usr/local/bin/themar-backup
mkdir -p "$BASE/backups"; chown "$APP_USER:$APP_USER" "$BASE/backups"; chmod 700 "$BASE/backups"
cat > /etc/cron.d/themar-backup <<'CRON'
# nightly database dump, kept for 14 days
17 1 * * * root /usr/local/bin/themar-backup >> /var/log/themar-backup.log 2>&1
CRON
chmod 644 /etc/cron.d/themar-backup

# ---------- firewall ----------
say "Opening the firewall"
ufw allow OpenSSH >/dev/null 2>&1 || true
ufw allow 80,443/tcp >/dev/null 2>&1 || true
ufw --force enable >/dev/null 2>&1 || true

# ---------- check ----------
sleep 2
say "Checking"
if systemctl is-active --quiet themar; then
  echo "service: running"
  curl -fsS http://127.0.0.1:3000/health && echo
else
  echo "service failed to start:"
  journalctl -u themar -n 40 --no-pager
  exit 1
fi

cat <<EOF

────────────────────────────────────────────────
 Done. https://$DOMAIN

 Create the first admin account:

   cd /opt/themar/app
   sudo -u themar node mkadmin.js ahmad "أحمد" admin

 Then open:
   https://$DOMAIN/admin     لوحة الإدارة
   https://$DOMAIN/staff     تطبيق المشرفين
   https://$DOMAIN/app       تطبيق أولياء الأمور

 Deploy later changes with:  themar-deploy
 Back up now with:           themar-backup

 A nightly dump runs at 01:17 into /opt/themar/backups and is kept
 for 14 days. Those copies sit on this same server — copy them off
 regularly, or losing the droplet loses the data with it.
────────────────────────────────────────────────
EOF
