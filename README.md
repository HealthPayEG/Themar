# أكاديمية ثمار — نظام الحضور والانصراف

Electronic dismissal queue and daily attendance for one school. A parent
taps **أنا وصلت**, the waiting-point supervisor taps **تم النداء**, the gate
taps **تم التسليم**. Every handover is recorded against a named member of staff.

---

## Running it

### A new server

Ubuntu 22.04 or 24.04, with the domain's A record already pointing at it:

```bash
curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/main/deploy/setup.sh -o setup.sh
sudo bash setup.sh themar.example.com https://github.com/<owner>/<repo>.git
cd /opt/themar/app && sudo -u themar node mkadmin.js <username> "<name>" admin
```

### Every day

| Command | What it does |
|---|---|
| `themar-deploy` | pull `main`, build a release, migrate, switch, health-check — **rolls back on its own** if the new release does not answer |
| `themar-rollback` | switch to the previous release (run twice to come back) |
| `themar-backup` | dump the database now |
| `themar-backup --verify` | restore the newest dump into a scratch database and count it |
| `themar-restore <file>` | put a backup back as the live database (keeps the old one) — see [docs/RESTORE.md](docs/RESTORE.md) |
| `journalctl -u themar -f` | live log |

Backups run nightly at 01:17 and are restore-tested every Sunday. The newest is
downloaded by hand every Saturday (Termius → SFTP → `/opt/themar/backups`);
an rsync destination in `/opt/themar/backup-remote` would copy them automatically.
To bring the system back after a mistake or on a new server: **[docs/RESTORE.md](docs/RESTORE.md)**.

### Layout on the server

```
/opt/themar/
  .env                 DATABASE_URL, PORT, TZ (600, owner themar)
  repo/                git checkout of main
  releases/<time-sha>/ one folder per deploy, last 5 kept
  app -> releases/…    the live release (systemd runs from here)
  backups/             nightly dumps, 14 days
```

---

## Changing things

### Code

```bash
npm ci
npm test          # 267 checks: real PostgreSQL (PGlite) + the real server
```

GitHub Actions runs the same on every push. **Don't deploy a red build.**

### The database

Add a new numbered file to `migrations/` — never edit one that has run:

```
migrations/003_guardian_photo.sql
```

`themar-deploy` applies pending migrations before switching releases, so each
change must work with the release still running: add a column before code
reads it, drop one only after no code uses it. A rollback does not undo a
migration.

---

## Roles — enforced by the server, not by the screens

| Action | floor (point supervisor) | gate | admin |
|---|---|---|---|
| see the queue, «تم النداء», bus boarding | own points only | all | all |
| undo a departure | own points, bus only | all | all |
| «تم التسليم», cancel a request, manual request, move a child for the day | — | all | all |
| attendance, lookup | all classes | all | all |
| everything in the console | — | — | ✓ |

## Rules the system holds to

1. A parent sees and requests only children the academy linked to them.
2. Only the academy creates that link. Self-registration grants nothing until an admin approves.
3. One open request per child. A request left open overnight is closed, not carried over.
4. A parent can cancel only before any child is called. After that, only the gate can, with a reason.
5. A child leaves once a day. A second departure is refused, never overwritten.
6. Revoking a link or an account takes effect on live sessions at once.
7. Five wrong PINs lock a parent account for 15 minutes. Logins are also limited per address.
8. Every action is appended to `events` and never changed.

---

## Code

```
src/
  server.js     app, security headers, staff login, background sweeps
  rules.js      the school's rules, written once: links, requests, departures, input
  auth.js       sessions, roles, passwords, PIN lockout, throttling
  admin.js      /api/admin — the console
  staff.js      /api/staff — queue, handover, attendance, lookup
  parent.js     /api/parent — login, requests, self-signup
  requests.js   /api/requests — approving self-registrations
  migrate.js    applies migrations/ once each
public/         one page per screen + common.js
migrations/     the schema, in order
test/           harness, suites, runner
deploy/         setup, install, deploy, rollback, backup
```
