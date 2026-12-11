# Restoring Themar from a backup

Everything that cannot be rebuilt — students, classes, points, parents and
their links, staff accounts, settings, and the whole history of attendance and
handovers — is in one file: `themar-YYYY-MM-DD-HHMM.sql.gz`. The code is on
GitHub. With the newest backup you can bring the whole system back.

Backups are made every night at 01:17 in `/opt/themar/backups` (14 days kept)
and downloaded by hand every Saturday (Termius → SFTP).

`themar-restore` never deletes anything: the database it replaces is renamed
`themar_before_<date>` and kept. If a restore fails part-way, the previous
database is put back and the app restarted on it.

---

## A. The server is fine, the data is wrong

A bad import, a mass mistake, something deleted that should not have been.

```bash
ls -lt /opt/themar/backups | head          # pick the backup from before the mistake
themar-restore /opt/themar/backups/themar-2026-12-11-2251.sql.gz
```

Type `RESTORE` when asked. Expect:

```
✓ restored themar-2026-12-11-2251.sql.gz: 265 students, … — the app is up
  previous database kept as themar_before_20261212_0105
```

Anything recorded after that backup (today's pickups, edits) is not in it.
Check the admin page, then drop the kept copy:
`sudo -u postgres dropdb themar_before_20261212_0105`

---

## B. The server is lost

About 20 minutes. You need: the newest backup file, a new Ubuntu 22.04/24.04
server, your SSH key, and access to the DNS for `themar.peacepay.me`.

**1 · New server, key-only SSH.** Create the server with your SSH key, log in
as root, and turn off password logins:

```bash
cat > /etc/ssh/sshd_config.d/00-hardening.conf <<'EOF'
PasswordAuthentication no
PubkeyAuthentication yes
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
EOF
systemctl restart ssh && sshd -T | grep -i '^passwordauthentication'   # → no
```

Open a **second** Termius session before closing the first, to prove the key works.

**2 · Point the domain.** Change the `A` record of `themar.peacepay.me` to the
new IP. Wait until `getent hosts themar.peacepay.me` on the server shows it.

**3 · Install.**

```bash
curl -fsSL https://raw.githubusercontent.com/HealthPayEG/Themar/main/deploy/setup.sh -o setup.sh
bash setup.sh themar.peacepay.me https://github.com/HealthPayEG/Themar.git
```

Ends with `Done. https://themar.peacepay.me`. Do **not** run `mkadmin.js` —
the staff accounts come back with the backup.

**4 · Upload the backup.** Termius → SFTP → upload the `.sql.gz` file to `/root`.

**5 · Restore.**

```bash
themar-restore /root/themar-2026-12-11-2251.sql.gz
```

Type `RESTORE`. Expect `✓ restored … — the app is up`.

**6 · Check, then tidy.**

- Open `https://themar.peacepay.me/admin` and log in with your usual admin account.
- Students, parents and points are as they were. Parents stay signed in; their
  phones need nothing.
- `themar-backup && themar-backup --verify` — the new server's first backup.
- Delete the uploaded file: `rm /root/themar-*.sql.gz`.
- Drop the empty database setup created: `sudo -u postgres dropdb themar_before_…`

---

## If something goes wrong

| Message | Meaning |
|---|---|
| `incomplete or damaged — download it again` | the file was cut off in transfer; nothing was changed |
| `is not a Themar backup` | wrong file; nothing was changed |
| `cancelled — nothing changed` | you did not type `RESTORE` |
| `restore failed — putting the previous database back` | the backup could not be loaded; the app is running on the database it had before. Try the previous night's backup |
