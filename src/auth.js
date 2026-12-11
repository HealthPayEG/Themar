import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { q } from './db.js';

const sha = t => crypto.createHash('sha256').update(t).digest('hex');
export const newToken = () => crypto.randomBytes(32).toString('base64url');

export async function createSession({ staff_id = null, guardian_id = null, hours, ua }) {
  const token = newToken();
  await q(`INSERT INTO sessions (staff_id, guardian_id, token_hash, user_agent, expires_at)
           VALUES ($1,$2,$3,$4, now() + make_interval(hours => $5))`,
          [staff_id, guardian_id, sha(token), (ua || '').slice(0, 200), hours]);
  return token;
}

export async function currentUser(req) {
  const t = req.cookies?.sid;
  if (!t) return null;
  const { rows } = await q(
    `SELECT s.id AS session_id, s.staff_id, s.guardian_id,
            st.username, st.full_name AS staff_name, st.role, st.floors, st.points,
            st.active AS staff_active, st.deleted_at,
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

export function requireStaff(...roles) {
  return async (req, res, next) => {
    const u = await currentUser(req);
    if (!u?.staff_id) return res.status(401).json({ error: 'unauthorized' });
    if (roles.length && !roles.includes(u.role)) return res.status(403).json({ error: 'forbidden' });
    req.user = u;
    next();
  };
}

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

export async function checkPassword(username, password) {
  const { rows } = await q('SELECT * FROM staff WHERE username=$1 AND active AND deleted_at IS NULL', [username]);
  const s = rows[0];
  if (!s) { await bcrypt.compare(password, '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv'); return null; }
  return (await bcrypt.compare(password, s.password_hash)) ? s : null;
}

export const setSessionCookie = (res, token, hours) =>
  res.cookie('sid', token, { httpOnly: true, secure: true, sameSite: 'lax', maxAge: hours * 3600 * 1000, path: '/' });

export const hashToken = sha;
