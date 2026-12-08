# أكاديمية ثمار — نظام الحضور والانصراف

Electronic dismissal queue and daily attendance for a single school.
A parent taps **أنا وصلت**, the waiting-point supervisor taps **تم النداء**,
the gate taps **تم التسليم**. Three taps, and every handover is recorded
against a named member of staff.

---

## Getting it running

### 1 — Put the code on GitHub

Create an **empty** repository on GitHub (no README, no .gitignore, no licence),
then from inside this folder on your own computer:

```bash
bash deploy/push.sh https://github.com/<user>/<repo>.git
```

### 2 — Set up the server

A fresh Ubuntu 22.04 or 24.04 droplet, with your domain's **A record already
pointing at its IP** (Caddy needs that to issue the certificate):

```bash
curl -fsSL https://raw.githubusercontent.com/<user>/<repo>/main/deploy/setup.sh -o setup.sh
sudo bash setup.sh themar.example.com https://github.com/<user>/<repo>.git
```

That installs PostgreSQL, Node 22 and Caddy, creates the database and the
service user, applies the schema, starts the app behind HTTPS, and installs
the `themar-deploy` command. It is safe to run twice.

### 3 — Create the first admin

```bash
cd /opt/themar/app
sudo -u themar node mkadmin.js ahmad "أحمد" admin
```

Then open `https://<your-domain>/admin`.

---

## The five pages

| Path | Who | What |
|---|---|---|
| `/admin` | الإدارة | classes, students, guardians, points, staff, reports, settings |
| `/staff` | المشرفون | attendance in the morning, the dismissal queue in the afternoon |
| `/app` | أولياء الأمور | choose children, «أنا وصلت», live status |
| `/signup` | أولياء الأمور | self-registration — creates a request, not an account with children |
| `/import` | الإدارة | paste student and guardian lists from Excel |
| `/requests` | الإدارة | approve or reject self-registrations |
| `/r/<token>` | أولياء الأمور | one-time link to set a PIN |

---

## First-day checklist

1. **الفصول** — add the real classes.
2. **نقاط الانتظار** — the places children actually gather. Mark bus points as `باصات`.
3. **/import** — paste the student roster (`الاسم، الفصل`), then the guardians (`الاسم، الهاتف`).
4. **نقاط الانتظار → إسناد فصل كامل** — assign each class to its point, then fix individuals.
5. **أولياء الأمور** — link each parent to their children, then send the registration link.
6. **المشرفون** — one account per supervisor, each scoped to their points.
7. **الإعدادات** — stand inside the building and press «موقعي الحالي»; set the real times.

---

## Roles

- **admin** — everything.
- **floor** — a waiting-point supervisor. Sees only their own points, marks attendance and «تم النداء».
- **gate** — sees every point, marks «تم التسليم», and can look up who is allowed to collect a child.

A supervisor can log in from any device; the log records who did what.

---

## The rules the server enforces

These are in the database and the API, not just the screens:

1. A parent sees only the children linked to them.
2. Only the academy can create a link between a guardian and a student.
3. A student can be in only one open pickup request at a time.
4. A point supervisor can act only on their own points.
5. The gate records the handover; the parent never confirms it.
6. Revoking a link takes effect immediately, including for open sessions.
7. Every action is appended to `events` and never updated or deleted.

Self-registration does not weaken any of these. A parent can create an account
and log in, but it is linked to no child until an admin approves the request in
`/requests`.

---

## Settings worth knowing

| Key | Meaning |
|---|---|
| `school_lat` / `school_lng` / `geofence_m` | used to flag — never to block — a parent's location |
| `late_after` | after this time, «متأخر» records how many minutes |
| `dismissal_start` / `dismissal_end` | the dismissal window |
| `enforce_window` | `1` refuses pickup requests outside that window and sends the parent to the office; `0` (default) allows them |
| `allow_self_signup` | `0` closes `/signup` |
| `token_hours` | how long a registration link stays valid |

The geofence deliberately only flags. GPS is unreliable indoors and in cars;
blocking on it would strand real parents at the gate. The gate screen shows
«الموقع غير مؤكد» and the supervisor decides.

---

## Daily operation

```bash
themar-deploy                    # pull from GitHub, migrate, restart
systemctl status themar          # is it running
journalctl -u themar -f          # live logs
curl -s localhost:3000/health    # database reachable?
```

### Backups

The data lives in PostgreSQL. Take a dump somewhere off the server:

```bash
sudo -u postgres pg_dump themar | gzip > themar-$(date +%F).sql.gz
```

Worth putting in cron before the pilot starts.

---

## Layout

```
src/
  server.js     express app, mounts the routers, serves public/
  db.js         pool, q(), tx(), logEvent()
  auth.js       sessions, password checks, throttling
  admin.js      /api/admin  — everything the console needs
  staff.js      /api/staff  — queue, attendance, lookup
  parent.js     /api/parent — login, requests, self-signup
  requests.js   /api/requests — approve or reject self-registrations
public/         one self-contained page per screen
schema.sql      the whole database, safe to re-run
mkadmin.js      create or reset a staff account
deploy/
  setup.sh      fresh server → running system
  push.sh       this folder → a new GitHub repo
```
