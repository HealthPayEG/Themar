#!/usr/bin/env bash
# (Re)install the server-side tooling from this repo: the themar-* commands,
# the backup cron jobs, the Caddy site and the systemd unit. Idempotent —
# deploy.sh runs it after every successful deploy, so the tooling always
# matches the code that is live.
#
#   sudo bash /opt/themar/repo/deploy/install.sh [domain]

set -euo pipefail
QUIET=0; DOMAIN_ARG=""
for a in "$@"; do case "$a" in --quiet) QUIET=1 ;; *) DOMAIN_ARG="$a" ;; esac; done
say() { [[ $QUIET -eq 1 ]] || printf '\033[1;33m==> %s\033[0m\n' "$1"; }

BASE=/opt/themar
REPO="$BASE/repo"
APP_USER=themar
[[ $EUID -eq 0 ]] || { echo "run with sudo"; exit 1; }

# ---------- domain ----------
DOMAIN="$DOMAIN_ARG"
[[ -z "$DOMAIN" && -f "$BASE/.domain" ]] && DOMAIN="$(cat "$BASE/.domain")"
[[ -z "$DOMAIN" && -f /etc/caddy/Caddyfile ]] && DOMAIN="$(awk 'NF && $1 !~ /^#/ {print $1; exit}' /etc/caddy/Caddyfile)"
if [[ -z "$DOMAIN" || "$DOMAIN" == "{" ]]; then echo "domain unknown — pass it: install.sh themar.example.com"; exit 1; fi
echo "$DOMAIN" > "$BASE/.domain"

# ---------- commands ----------
say "Installing themar-deploy, themar-rollback, themar-backup, themar-restore"
cat > /usr/local/bin/themar-deploy <<EOF
#!/usr/bin/env bash
# pull the latest code, then build, migrate, switch and health-check a release
set -euo pipefail
sudo -u $APP_USER git -C $REPO fetch --quiet origin main
sudo -u $APP_USER git -C $REPO reset --quiet --hard origin/main
exec bash $REPO/deploy/deploy.sh "\$@"
EOF
printf '#!/usr/bin/env bash\nexec bash %s/deploy/rollback.sh "$@"\n' "$REPO" > /usr/local/bin/themar-rollback
printf '#!/usr/bin/env bash\nexec bash %s/deploy/backup.sh "$@"\n'   "$REPO" > /usr/local/bin/themar-backup
printf '#!/usr/bin/env bash\nexec bash %s/deploy/restore.sh "$@"\n'  "$REPO" > /usr/local/bin/themar-restore
chmod 755 /usr/local/bin/themar-deploy /usr/local/bin/themar-rollback /usr/local/bin/themar-backup /usr/local/bin/themar-restore

# ---------- backups ----------
say "Scheduling backups"
mkdir -p "$BASE/backups"; chown "$APP_USER:$APP_USER" "$BASE/backups"; chmod 700 "$BASE/backups"
cat > /etc/cron.d/themar-backup <<'CRON'
# nightly dump, kept 14 days; every Sunday the newest dump is restored into a
# scratch database and counted, so a broken backup is found within a week
17 1 * * * root /usr/local/bin/themar-backup >> /var/log/themar-backup.log 2>&1
47 1 * * 0 root /usr/local/bin/themar-backup --verify >> /var/log/themar-backup.log 2>&1
CRON
chmod 644 /etc/cron.d/themar-backup

# ---------- systemd ----------
UNIT=/etc/systemd/system/themar.service
NEW_UNIT="$(cat <<EOF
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
)"
if [[ ! -f "$UNIT" ]] || [[ "$(cat "$UNIT")" != "$NEW_UNIT" ]]; then
  say "Updating the systemd unit"
  echo "$NEW_UNIT" > "$UNIT"
  systemctl daemon-reload
  systemctl enable themar >/dev/null 2>&1 || true
fi

# ---------- caddy ----------
NEW_CADDY="$(cat <<EOF
$DOMAIN {
    encode gzip zstd

    header {
        -Server
        X-Content-Type-Options "nosniff"
        Referrer-Policy "same-origin"
        Strict-Transport-Security "max-age=31536000"
    }

    # never cache the pages or their shared script, so a deploy is live at once
    @fresh path *.html *.js / /admin /staff /app /import /requests /signup /r/*
    header @fresh Cache-Control "no-store"

    reverse_proxy 127.0.0.1:3000
}
EOF
)"
if [[ ! -f /etc/caddy/Caddyfile ]] || [[ "$(cat /etc/caddy/Caddyfile)" != "$NEW_CADDY" ]]; then
  say "Updating the Caddy site for $DOMAIN"
  cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak 2>/dev/null || true
  echo "$NEW_CADDY" > /etc/caddy/Caddyfile
  if caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
    systemctl reload caddy
  else
    echo "✗ new Caddy config did not validate — restored the previous one" >&2
    cp /etc/caddy/Caddyfile.bak /etc/caddy/Caddyfile
  fi
fi

# ---------- security updates ----------
# never fatal: if apt is busy (the updater itself may hold the lock), say so
# and carry on — the deploy that follows must not be blocked by this
if ! dpkg -s unattended-upgrades >/dev/null 2>&1; then
  say "Enabling automatic security updates"
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq unattended-upgrades >/dev/null 2>&1 \
    || echo "⚠ could not install unattended-upgrades now (apt busy?) — run install.sh again later" >&2
fi
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' \
  > /etc/apt/apt.conf.d/20auto-upgrades

say "Tooling installed"
