import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { q } from './db.js';

const sha = t => crypto.createHash('sha256').update(t).digest('hex');
export const newToken = () => crypto.randomBytes(32).toString('base64url');
export const hashToken = sha;

/* A real hash of a password nobody has. Comparing against it costs the same
   as comparing against a real account, so login time no longer tells an
   attacker which usernames or phone numbers exist. (The previous decoy was
   not a valid hash, so bcrypt returned at once: ~3 ms versus ~65 ms.) */
const DECOY = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);
export const burnTime = password => bcrypt.compare(String(password ?? ''), DECOY);

export async function createSession({ staff_id = null, guardian_id = null, hours, ua }) {
  const token = newToken();
  await q(`INSERT INTO sessions (staff_id, guardian_id, token_hash, user_agent, expires_at)
           VALUES ($1::int, $2::int, $3, $4, now() + make_interval(hours => $5::int))`,
          [staff_id, guardian_id, sha(token), (ua || '').slice(0, 200), hours]);
  return token;
}

export async function currentUser(req) {
  const t = req.cookies?.sid;
  if (!t) return null;
  const { rows } = await q(
    `SELECT s.id AS session_id, s.staff_id, s.guardian_id,
            st.username, st.full_name AS staff_name, st.role, st.floors, st.points,
            st.active AS staff_active, st.deleted_at, st.must_change_password,
            g.full_name AS guardian_name, g.active AS guardian_active
       FROM sessions s
       LEFT JOIN staff st ON st.id = s.staff_id
       LEFT JOIN guardians g ON g.id = s.guardian_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`, [sha(t)]);
  const u = rows[0];
  if (!u) return null;
  if (u.staff_id && (!u.staff_active || u.deleted_at)) return null;
  if (u.guardian_id && !u.guardian_active) return null;
  return u;
}

/* Async middleware must answer even when the database does not: an
   unhandled rejection here used to leave the request hanging until the
   phone gave up. */
export function requireStaff(...roles) {
  return async (req, res, next) => {
    try {
      const u = await currentUser(req);
      if (!u?.staff_id) return res.status(401).json({ error: 'unauthorized' });
      if (roles.length && !roles.includes(u.role)) return res.status(403).json({ error: 'forbidden' });
      /* a temporary password set by an admin opens nothing but the change
         itself (POST /api/staff/password), /api/me and logout */
      if (u.must_change_password) return res.status(403).json({ error: 'must_change_password' });
      req.user = u;
      next();
    } catch (e) { next(e); }
  };
}

/* a narrower role check on one route, after requireStaff has run */
export const only = (...roles) => (req, res, next) =>
  roles.includes(req.user?.role) ? next() : res.status(403).json({ error: 'forbidden' });

/* ---------- throttling ---------- */

const attempts = new Map();

/* /signup and the login endpoints are public, so the key space is open to
   anyone. Drop entries nothing has touched for an hour. */
setInterval(() => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [k, times] of attempts)
    if (!times.length || times[times.length - 1] < cutoff) attempts.delete(k);
}, 15 * 60 * 1000).unref?.();

export function throttle(key, max = 5, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const a = attempts.get(key)?.filter(t => now - t < windowMs) || [];
  attempts.set(key, a);
  if (a.length >= max) return false;
  a.push(now);
  return true;
}
export const clearThrottle = key => attempts.delete(key);

/* ---------- staff passwords ---------- */

export async function checkPassword(username, password) {
  const { rows } = await q(
    'SELECT * FROM staff WHERE username = $1 AND active AND deleted_at IS NULL', [username]);
  const s = rows[0];
  if (!s) { await burnTime(password); return null; }
  return (await bcrypt.compare(password, s.password_hash)) ? s : null;
}

/* ---------- parent PINs ---------- */

export const MAX_PIN_TRIES = 5;
export const LOCK_MINUTES = 15;

/*
 * One wrong PIN, counted. Returns true when this failure locks the account.
 *
 * The old version reused $2 as both a column value and a comparison operand;
 * PostgreSQL refused the statement, so every wrong PIN was a server error,
 * the counter never moved and the lockout never engaged. It also never reset
 * the counter after a lock expired, which would have re-locked a parent on
 * their very next slip. Types are explicit here and an expired lock starts
 * the count again.
 */
export async function recordPinFailure(guardianId) {
  const { rows: [g] } = await q(
    `UPDATE guardians SET
       failed_pins = CASE WHEN locked_until IS NOT NULL AND locked_until <= now()
                          THEN 1 ELSE failed_pins + 1 END,
       locked_until = CASE
         WHEN (CASE WHEN locked_until IS NOT NULL AND locked_until <= now()
                    THEN 1 ELSE failed_pins + 1 END) >= $2::int
         THEN now() + make_interval(mins => $3::int)
         WHEN locked_until IS NOT NULL AND locked_until <= now() THEN NULL
         ELSE locked_until END
     WHERE id = $1::int
     RETURNING failed_pins, locked_until`,
    [guardianId, MAX_PIN_TRIES, LOCK_MINUTES]);
  return !!g && g.failed_pins >= MAX_PIN_TRIES;
}

export const isLocked = g => !!(g.locked_until && new Date(g.locked_until) > new Date());

export const setSessionCookie = (res, token, hours) =>
  res.cookie('sid', token, { httpOnly: true, secure: true, sameSite: 'lax', maxAge: hours * 3600 * 1000, path: '/' });
