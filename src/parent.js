import express from 'express';
import bcrypt from 'bcryptjs';
import { q, tx, logEvent } from './db.js';
import { createSession, setSessionCookie, currentUser, hashToken, throttle, clearThrottle } from './auth.js';

export const parent = express.Router();

const SESSION_HOURS = 24 * 90;
const MAX_PIN_TRIES = 5;
const LOCK_MINUTES = 15;
const TODAY = `(now() AT TIME ZONE 'Africa/Cairo')::date`;

const bad = (res, m) => res.status(400).json({ error: m });
const validPin = p => /^\d{4}$/.test(String(p || ''));
const fail = (res, e) => { console.error(e); res.status(500).json({ error: 'server_error' }); };

function normPhone(p) {
  const d = String(p || '').replace(/\D/g, '').replace(/^20/, '0');
  return /^01[0125]\d{8}$/.test(d) ? d : null;
}

async function settings() {
  const { rows } = await q('SELECT key,value FROM settings');
  return Object.fromEntries(rows.map(r => [r.key, r.value]));
}

function metres(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = d => d * Math.PI / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

async function childrenOf(guardianId) {
  const { rows } = await q(
    `SELECT s.id, s.full_name, c.code AS class_code, p.name AS point_name, gs.relationship, gs.role
       FROM guardian_students gs
       JOIN students s ON s.id = gs.student_id AND s.active
       JOIN classes c ON c.id = s.class_id
       LEFT JOIN pickup_points p ON p.id = s.point_id
      WHERE gs.guardian_id = $1 AND gs.status = 'active'
        AND (gs.expires_on IS NULL OR gs.expires_on >= ${TODAY})
      ORDER BY s.full_name`, [guardianId]);
  return rows;
}

async function activeFor(guardianId) {
  const { rows } = await q(
    `SELECT r.id, r.number, r.created_at, r.location_verified,
            json_agg(json_build_object(
              'student_id', s.id, 'name', s.full_name, 'class_code', c.code,
              'status', ps.status, 'called_at', ps.called_at, 'handed_at', ps.handed_at
            ) ORDER BY s.full_name) AS children
       FROM pickup_requests r
       JOIN pickup_students ps ON ps.request_id = r.id
       JOIN students s ON s.id = ps.student_id
       JOIN classes c ON c.id = s.class_id
      WHERE r.guardian_id = $1 AND r.closed_at IS NULL
      GROUP BY r.id ORDER BY r.id DESC LIMIT 1`, [guardianId]);
  return rows[0] || null;
}

async function requestFor(guardianId) {
  const { rows } = await q(
    `SELECT id, status, children, reject_reason, created_at, reviewed_at
       FROM registration_requests WHERE guardian_id=$1
      ORDER BY id DESC LIMIT 1`, [guardianId]);
  return rows[0] || null;
}

export async function requireGuardian(req, res, next) {
  const u = await currentUser(req);
  if (!u?.guardian_id) return res.status(401).json({ error: 'unauthorized' });
  req.gid = u.guardian_id;
  req.guardian = u;
  next();
}

/* ---------- public: classes, for the sign-up form ---------- */

parent.get('/classes', async (req, res) => {
  try {
    const { rows } = await q(
      `SELECT id, code, grade FROM classes WHERE active ORDER BY floor, code`);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

/* ---------- self sign-up ----------
 * Creates an account that can log in but is linked to no children.
 * The academy must approve the request before the parent can collect anyone.
 */
parent.post('/signup', async (req, res) => {
  try {
    if (!throttle('signup:' + req.ip, 6, 60 * 60 * 1000))
      return res.status(429).json({ error: 'too_many_attempts' });

    const cfg = await settings();
    if (cfg.allow_self_signup === '0') return res.status(403).json({ error: 'signup_closed' });

    const name = String(req.body?.full_name || '').trim();
    const phone = normPhone(req.body?.phone);
    const pin = String(req.body?.pin || '');
    const kids = (Array.isArray(req.body?.children) ? req.body.children : [])
      .map(k => ({ name: String(k?.name || '').trim(), class_id: Number(k?.class_id) || null }))
      .filter(k => k.name && k.class_id)
      .slice(0, 10);

    if (name.length < 5) return bad(res, 'name_too_short');
    if (!phone) return bad(res, 'bad_phone');
    if (!validPin(pin)) return bad(res, 'bad_pin');
    if (!kids.length) return bad(res, 'children_required');

    const { rows: exists } = await q('SELECT id FROM guardians WHERE phone=$1', [phone]);
    if (exists[0]) return res.status(409).json({ error: 'phone_exists' });

    const { rows: cls } = await q('SELECT id FROM classes WHERE active AND id = ANY($1::int[])',
      [kids.map(k => k.class_id)]);
    const known = new Set(cls.map(c => c.id));
    if (!kids.every(k => known.has(k.class_id))) return bad(res, 'bad_class');

    const hash = await bcrypt.hash(pin, 10);
    const gid = await tx(async c => {
      const { rows: [g] } = await c.query(
        `INSERT INTO guardians (full_name, phone, pin_hash, registered_at, self_registered)
         VALUES ($1,$2,$3, now(), true) RETURNING id`, [name, phone, hash]);
      await c.query(
        `INSERT INTO registration_requests (guardian_id, children) VALUES ($1,$2)`,
        [g.id, JSON.stringify(kids)]);
      await logEvent(c, { actor_type: 'guardian', actor_id: g.id, event: 'self_signup',
        detail: { children: kids.length } });
      return g.id;
    });

    const sid = await createSession({ guardian_id: gid, hours: SESSION_HOURS, ua: req.get('user-agent') });
    setSessionCookie(res, sid, SESSION_HOURS);
    res.json({ ok: true, name });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'phone_exists' });
    fail(res, e);
  }
});

/* resubmit after a rejection */
parent.post('/signup/again', requireGuardian, async (req, res) => {
  try {
    const kids = (Array.isArray(req.body?.children) ? req.body.children : [])
      .map(k => ({ name: String(k?.name || '').trim(), class_id: Number(k?.class_id) || null }))
      .filter(k => k.name && k.class_id).slice(0, 10);
    if (!kids.length) return bad(res, 'children_required');

    const last = await requestFor(req.gid);
    if (last && last.status === 'pending') return res.status(409).json({ error: 'already_pending' });
    if (last && last.status === 'approved') return res.status(409).json({ error: 'already_approved' });

    await q('INSERT INTO registration_requests (guardian_id, children) VALUES ($1,$2)',
      [req.gid, JSON.stringify(kids)]);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* ---------- registration by invitation link ---------- */

async function loadToken(token) {
  if (!token || typeof token !== 'string') return null;
  const { rows } = await q(
    `SELECT rt.id, rt.guardian_id, rt.used_at, rt.expires_at,
            g.full_name, g.phone, g.active, (g.pin_hash IS NOT NULL) AS already_registered
       FROM registration_tokens rt
       JOIN guardians g ON g.id = rt.guardian_id
      WHERE rt.token_hash = $1`, [hashToken(token)]);
  const r = rows[0];
  if (!r) return null;
  if (!r.active) return { error: 'guardian_inactive' };
  if (r.used_at) return { error: 'token_used' };
  if (new Date(r.expires_at) <= new Date()) return { error: 'token_expired' };
  return r;
}

parent.post('/register/check', async (req, res) => {
  try {
    if (!throttle('regcheck:' + req.ip, 20)) return res.status(429).json({ error: 'too_many_attempts' });
    const t = await loadToken(req.body?.token);
    if (!t) return res.status(404).json({ error: 'token_invalid' });
    if (t.error) return res.status(410).json({ error: t.error });
    const kids = await childrenOf(t.guardian_id);
    res.json({ name: t.full_name, phone: t.phone, already_registered: t.already_registered,
      children: kids.map(k => ({ name: k.full_name, class_code: k.class_code, relationship: k.relationship })) });
  } catch (e) { fail(res, e); }
});

parent.post('/register/complete', async (req, res) => {
  try {
    if (!throttle('regdone:' + req.ip, 20)) return res.status(429).json({ error: 'too_many_attempts' });
    const { token, pin } = req.body || {};
    if (!validPin(pin)) return bad(res, 'bad_pin');
    const t = await loadToken(token);
    if (!t) return res.status(404).json({ error: 'token_invalid' });
    if (t.error) return res.status(410).json({ error: t.error });

    const hash = await bcrypt.hash(String(pin), 10);
    await tx(async c => {
      await c.query(`UPDATE guardians SET pin_hash=$2, registered_at=COALESCE(registered_at, now()),
                     failed_pins=0, locked_until=NULL WHERE id=$1`, [t.guardian_id, hash]);
      await c.query(`UPDATE registration_tokens SET used_at=now() WHERE id=$1`, [t.id]);
      await c.query(`UPDATE sessions SET revoked_at=now() WHERE guardian_id=$1 AND revoked_at IS NULL`, [t.guardian_id]);
      await logEvent(c, { actor_type: 'guardian', actor_id: t.guardian_id, event: 'registered' });
    });
    const sid = await createSession({ guardian_id: t.guardian_id, hours: SESSION_HOURS, ua: req.get('user-agent') });
    setSessionCookie(res, sid, SESSION_HOURS);
    res.json({ ok: true, name: t.full_name });
  } catch (e) { fail(res, e); }
});

/* ---------- login ---------- */

parent.post('/login', async (req, res) => {
  try {
    const phone = normPhone(req.body?.phone);
    const pin = String(req.body?.pin || '');
    if (!phone) return bad(res, 'bad_phone');
    if (!validPin(pin)) return bad(res, 'bad_pin');
    if (!throttle('plogin:' + phone + ':' + req.ip, 10)) return res.status(429).json({ error: 'too_many_attempts' });

    const { rows } = await q('SELECT * FROM guardians WHERE phone=$1 AND active', [phone]);
    const g = rows[0];
    if (!g || !g.pin_hash) {
      await bcrypt.compare(pin, '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv');
      return res.status(401).json({ error: 'bad_credentials' });
    }
    if (g.locked_until && new Date(g.locked_until) > new Date())
      return res.status(423).json({ error: 'locked' });

    if (!(await bcrypt.compare(pin, g.pin_hash))) {
      const tries = g.failed_pins + 1;
      await q(`UPDATE guardians SET failed_pins=$2,
               locked_until = CASE WHEN $2 >= $3 THEN now() + make_interval(mins => $4) ELSE locked_until END
               WHERE id=$1`, [g.id, tries, MAX_PIN_TRIES, LOCK_MINUTES]);
      return res.status(401).json({ error: tries >= MAX_PIN_TRIES ? 'locked' : 'bad_credentials' });
    }

    await q('UPDATE guardians SET failed_pins=0, locked_until=NULL WHERE id=$1', [g.id]);
    clearThrottle('plogin:' + phone + ':' + req.ip);
    const sid = await createSession({ guardian_id: g.id, hours: SESSION_HOURS, ua: req.get('user-agent') });
    setSessionCookie(res, sid, SESSION_HOURS);
    res.json({ ok: true, name: g.full_name });
  } catch (e) { fail(res, e); }
});

/* ---------- account ---------- */

parent.get('/me', requireGuardian, async (req, res) => {
  try {
    const [kids, active, request] = await Promise.all([
      childrenOf(req.gid), activeFor(req.gid), requestFor(req.gid)
    ]);
    res.json({ name: req.guardian.guardian_name, children: kids, active, request });
  } catch (e) { fail(res, e); }
});

parent.post('/pin', requireGuardian, async (req, res) => {
  try {
    const { current, next } = req.body || {};
    if (!validPin(next)) return bad(res, 'bad_pin');
    const { rows } = await q('SELECT pin_hash FROM guardians WHERE id=$1', [req.gid]);
    if (!(await bcrypt.compare(String(current || ''), rows[0].pin_hash)))
      return res.status(401).json({ error: 'bad_credentials' });
    await q('UPDATE guardians SET pin_hash=$2 WHERE id=$1', [req.gid, await bcrypt.hash(String(next), 10)]);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* ---------- pickup requests ---------- */

parent.post('/requests', requireGuardian, async (req, res) => {
  try {
    const ids = [...new Set((req.body?.student_ids || []).map(Number).filter(Boolean))];
    if (!ids.length) return bad(res, 'no_students');

    const allowed = new Set((await childrenOf(req.gid)).map(c => c.id));
    if (!ids.every(i => allowed.has(i))) return res.status(403).json({ error: 'not_your_child' });

    const s = await settings();

    /* optional: refuse requests outside dismissal hours and send them to the office.
       Off by default — turn on with enforce_window = 1 in الإعدادات. */
    if (s.enforce_window === '1' && s.dismissal_start && s.dismissal_end) {
      const { rows: [t] } = await q(
        `SELECT ((now() AT TIME ZONE 'Africa/Cairo')::time
                 BETWEEN $1::time AND $2::time) AS inside`,
        [s.dismissal_start, s.dismissal_end]);
      if (!t.inside) return res.status(409).json({ error: 'outside_window' });
    }

    const lat = Number(req.body?.lat), lng = Number(req.body?.lng);
    const schoolLat = Number(s.school_lat), schoolLng = Number(s.school_lng);
    let verified = false, dist = null;
    if (Number.isFinite(lat) && Number.isFinite(lng) && (schoolLat || schoolLng)) {
      dist = Math.round(metres(lat, lng, schoolLat, schoolLng));
      verified = dist <= Number(s.geofence_m || 250);
    }

    await tx(async c => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('themar_request_number'))");
      const { rows: [n] } = await c.query(
        `SELECT COALESCE(MAX(number),0)+1 AS next FROM pickup_requests WHERE day = ${TODAY}`);
      const { rows: [r] } = await c.query(
        `INSERT INTO pickup_requests (number, guardian_id, location_verified, distance_m)
         VALUES ($1,$2,$3,$4) RETURNING id`, [n.next, req.gid, verified, dist]);
      for (const id of ids) {
        await c.query('INSERT INTO pickup_students (request_id, student_id) VALUES ($1,$2)', [r.id, id]);
        await logEvent(c, { request_id: r.id, student_id: id, actor_type: 'guardian', actor_id: req.gid,
          event: 'requested', detail: { verified, distance_m: dist } });
      }
    });
    res.json(await activeFor(req.gid));
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'already_active' });
    fail(res, e);
  }
});

parent.get('/requests/active', requireGuardian, async (req, res) => {
  try { res.json(await activeFor(req.gid)); } catch (e) { fail(res, e); }
});

parent.post('/requests/:id/cancel', requireGuardian, async (req, res) => {
  try {
    const { rows } = await q(
      `SELECT r.id FROM pickup_requests r
        WHERE r.id=$1 AND r.guardian_id=$2 AND r.closed_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM pickup_students p WHERE p.request_id=r.id AND p.status='handed')`,
      [req.params.id, req.gid]);
    if (!rows[0]) return res.status(409).json({ error: 'cannot_cancel' });

    await tx(async c => {
      await c.query(`UPDATE pickup_students SET status='cancelled'
                     WHERE request_id=$1 AND status IN ('waiting','called')`, [req.params.id]);
      await c.query('UPDATE pickup_requests SET closed_at=now() WHERE id=$1', [req.params.id]);
      await logEvent(c, { request_id: Number(req.params.id), actor_type: 'guardian', actor_id: req.gid,
        event: 'cancelled' });
    });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});
