import express from 'express';
import bcrypt from 'bcryptjs';
import { q, tx, logEvent, getSettings } from './db.js';
import { requireStaff, newToken, hashToken } from './auth.js';
import { TODAY, str, int, toId, normPhone, bad, fail, idParams, linkGuardian, readSettings, refuse,
         isoDay, cairoToday } from './rules.js';

export const admin = express.Router();
admin.use(requireStaff('admin'));
idParams(admin, 'id', 'studentId');

/* a fresh registration link retires any earlier unused one for that parent,
   so a link sent to the wrong number can be cancelled by sending a new one */
async function issueToken(c, guardianId, staffId) {
  const s = await readSettings(c);   // through the transaction's own connection
  const token = newToken();
  await c.query(
    `UPDATE registration_tokens SET expires_at = now()
      WHERE guardian_id = $1::int AND used_at IS NULL AND expires_at > now()`, [guardianId]);
  await c.query(
    `INSERT INTO registration_tokens (guardian_id, token_hash, created_by, expires_at)
     VALUES ($1::int, $2, $3::int, now() + make_interval(hours => $4::int))`,
    [guardianId, hashToken(token), staffId, Number(s.token_hours || 48)]);
  return { link: '/r/' + token, hours: Number(s.token_hours || 48) };
}

/* ====================== waiting points ====================== */

admin.get('/points', async (req, res) => {
  try {
    const { rows } = await q(
      `SELECT p.*, (SELECT count(*) FROM students s WHERE s.point_id = p.id AND s.active) AS students
         FROM pickup_points p ORDER BY p.kind, p.name`);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

admin.post('/points', async (req, res) => {
  try {
    const name = str(req.body?.name);
    const kind = ['parent', 'bus', 'other'].includes(req.body?.kind) ? req.body.kind : 'parent';
    if (!name) return bad(res, 'name_required');
    const { rows } = await q(
      'INSERT INTO pickup_points (name, kind, note) VALUES ($1,$2,$3) RETURNING *',
      [name, kind, str(req.body?.note) || null]);
    res.json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return bad(res, 'name_exists');
    fail(res, e);
  }
});

admin.patch('/points/:id', async (req, res) => {
  try {
    const b = req.body || {};
    const { rows } = await q(
      `UPDATE pickup_points SET
         name   = COALESCE(NULLIF($2,''), name),
         kind   = COALESCE($3::point_kind, kind),
         note   = COALESCE($4, note),
         active = COALESCE($5, active)
       WHERE id=$1 RETURNING *`,
      [req.params.id, str(b.name),
       ['parent', 'bus', 'other'].includes(b.kind) ? b.kind : null,
       b.note === undefined ? null : str(b.note),
       typeof b.active === 'boolean' ? b.active : null]);
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    res.json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return bad(res, 'name_exists');
    fail(res, e);
  }
});

admin.delete('/points/:id', async (req, res) => {
  try {
    const { rows } = await q(
      'SELECT count(*)::int AS n FROM students WHERE point_id=$1 AND active', [req.params.id]);
    if (rows[0].n > 0) return bad(res, 'point_in_use');
    await q('DELETE FROM pickup_points WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* move a whole class to one point in a single step.
   only_unassigned leaves students who already have a point alone — without it,
   assigning a class would move its bus children off the bus point. */
admin.post('/points/assign-class', async (req, res) => {
  try {
    const classId = toId(req.body?.class_id), pointId = toId(req.body?.point_id);
    const onlyFree = req.body?.only_unassigned !== false;
    if (!classId) return bad(res, 'class_required');
    const { rowCount } = await q(
      `UPDATE students SET point_id=$2
        WHERE class_id=$1 AND active AND ($3 = false OR point_id IS NULL)`,
      [classId, pointId, onlyFree]);
    const { rows } = await q(
      `SELECT count(*)::int AS kept FROM students
        WHERE class_id=$1 AND active AND point_id IS NOT NULL AND point_id <> COALESCE($2,-1)`,
      [classId, pointId]);
    res.json({ ok: true, moved: rowCount, kept: onlyFree ? rows[0].kept : 0 });
  } catch (e) { fail(res, e); }
});

/* ====================== classes ====================== */

admin.get('/classes', async (req, res) => {
  try {
    const { rows } = await q(
      `SELECT c.*,
              (SELECT count(*) FROM students s WHERE s.class_id=c.id AND s.active) AS students,
              (SELECT count(*) FROM students s WHERE s.class_id=c.id AND s.active AND s.point_id IS NULL) AS no_point
         FROM classes c WHERE c.active ORDER BY c.floor, c.code`);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

admin.post('/classes', async (req, res) => {
  try {
    const code = str(req.body?.code);
    if (!code) return bad(res, 'code_required');
    const { rows } = await q(
      'INSERT INTO classes (code, grade, floor) VALUES ($1,$2,$3) RETURNING *',
      [code, str(req.body?.grade), int(req.body?.floor) ?? 1]);
    res.json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return bad(res, 'code_exists');
    fail(res, e);
  }
});

admin.patch('/classes/:id', async (req, res) => {
  try {
    const b = req.body || {};
    const { rows } = await q(
      `UPDATE classes SET
         code  = COALESCE(NULLIF($2,''), code),
         grade = COALESCE($3, grade),
         floor = COALESCE($4, floor)
       WHERE id=$1 RETURNING *`,
      [req.params.id, str(b.code), b.grade === undefined ? null : str(b.grade), int(b.floor)]);
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    res.json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return bad(res, 'code_exists');
    fail(res, e);
  }
});

admin.delete('/classes/:id', async (req, res) => {
  try {
    const { rows } = await q(
      'SELECT count(*)::int AS n FROM students WHERE class_id=$1 AND active', [req.params.id]);
    if (rows[0].n > 0) return bad(res, 'class_in_use');
    await q('UPDATE classes SET active=false WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* ====================== students ====================== */

admin.get('/students', async (req, res) => {
  try {
    const { rows } = await q(
      `SELECT s.id, s.full_name, s.class_id, s.point_id, s.note,
              c.code AS class_code, p.name AS point_name,
              COALESCE(json_agg(json_build_object(
                'guardian_id', g.id, 'name', g.full_name, 'phone', g.phone,
                'relationship', gs.relationship, 'role', gs.role, 'expires_on', gs.expires_on,
                'expired', gs.expires_on < ${TODAY}
              ) ORDER BY gs.role, g.full_name) FILTER (WHERE g.id IS NOT NULL), '[]') AS guardians
         FROM students s
         JOIN classes c ON c.id = s.class_id
         LEFT JOIN pickup_points p ON p.id = s.point_id
         LEFT JOIN guardian_students gs ON gs.student_id = s.id AND gs.status='active'
         LEFT JOIN guardians g ON g.id = gs.guardian_id AND g.active
        WHERE s.active
          AND ($1::int IS NULL OR s.class_id = $1)
          AND ($2::int IS NULL OR s.point_id = $2)
          AND ($3::text = '' OR s.full_name ILIKE '%' || $3::text || '%')
        GROUP BY s.id, c.code, p.name
        ORDER BY c.code, s.full_name`,
      [toId(req.query.class_id), toId(req.query.point_id), str(req.query.q)]);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

admin.post('/students', async (req, res) => {
  try {
    const name = str(req.body?.full_name), classId = toId(req.body?.class_id);
    if (name.length < 3) return bad(res, 'name_required');
    if (!classId) return bad(res, 'class_required');
    const { rows } = await q(
      'INSERT INTO students (full_name, class_id, point_id) VALUES ($1,$2,$3) RETURNING *',
      [name, classId, toId(req.body?.point_id)]);
    res.json(rows[0]);
  } catch (e) { fail(res, e); }
});

admin.patch('/students/:id', async (req, res) => {
  try {
    const b = req.body || {};
    const { rows } = await q(
      `UPDATE students SET
         full_name = COALESCE(NULLIF($2,''), full_name),
         class_id  = COALESCE($3, class_id),
         point_id  = CASE WHEN $4 THEN $5::int ELSE point_id END,
         note      = COALESCE($6, note)
       WHERE id=$1 RETURNING *`,
      [req.params.id, str(b.full_name), toId(b.class_id),
       Object.prototype.hasOwnProperty.call(b, 'point_id'), toId(b.point_id),
       b.note === undefined ? null : str(b.note)]);
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    res.json(rows[0]);
  } catch (e) { fail(res, e); }
});

admin.delete('/students/:id', async (req, res) => {
  try {
    await q('UPDATE students SET active=false WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* bulk import: preview first, then commit */
admin.post('/students/import', async (req, res) => {
  try {
    const rows = (Array.isArray(req.body?.rows) ? req.body.rows : []).slice(0, 2000)
      .map(r => ({ name: str(r?.name), class_code: str(r?.class_code || r?.class),
                   point: str(r?.point) }))
      .filter(r => r.name);
    if (!rows.length) return bad(res, 'no_rows');
    const commit = req.body?.commit === true;

    const { rows: cls } = await q('SELECT id, code FROM classes WHERE active');
    const byCode = new Map(cls.map(c => [c.code.toLowerCase(), c.id]));
    const { rows: pts } = await q('SELECT id, name FROM pickup_points WHERE active');
    const byPoint = new Map(pts.map(p => [p.name.toLowerCase(), p.id]));
    const { rows: existing } = await q('SELECT full_name, class_id FROM students WHERE active');
    const seen = new Set(existing.map(s => s.full_name + '|' + s.class_id));

    const out = [];
    const newClasses = new Set();
    for (const r of rows) {
      if (!r.class_code) { out.push({ ...r, ok: false, why: 'no_class' }); continue; }
      const id = byCode.get(r.class_code.toLowerCase());
      if (!id) newClasses.add(r.class_code);
      /* an unknown point name is not a reason to drop the student —
         they import without one and show as «غير محددة» for fixing later */
      const pid = r.point ? byPoint.get(r.point.toLowerCase()) : undefined;
      const badPoint = r.point && !pid;
      const dup = id && seen.has(r.name + '|' + id);
      out.push({ ...r, point_id: pid || null, bad_point: !!badPoint,
                 ok: !dup, why: dup ? 'duplicate' : (id ? (badPoint ? 'no_point' : null) : 'new_class') });
    }

    if (!commit)
      return res.json({ preview: out, new_classes: [...newClasses],
                        ready: out.filter(r => r.ok).length });

    let added = 0, placed = 0;
    await tx(async c => {
      for (const code of newClasses) {
        const { rows: [n] } = await c.query(
          `INSERT INTO classes (code) VALUES ($1)
           ON CONFLICT (code) DO UPDATE SET active=true RETURNING id`, [code]);
        byCode.set(code.toLowerCase(), n.id);
      }
      for (const r of out) {
        if (!r.ok && r.why !== 'new_class') continue;
        const id = byCode.get(r.class_code.toLowerCase());
        if (!id) continue;
        if (seen.has(r.name + '|' + id)) continue;
        await c.query('INSERT INTO students (full_name, class_id, point_id) VALUES ($1,$2,$3)',
          [r.name, id, r.point_id || null]);
        seen.add(r.name + '|' + id);
        added++;
        if (r.point_id) placed++;
      }
    });
    res.json({ ok: true, added, placed, classes_created: newClasses.size });
  } catch (e) { fail(res, e); }
});

/* ====================== guardians ====================== */

admin.get('/guardians', async (req, res) => {
  try {
    const { rows } = await q(
      `SELECT g.id, g.full_name, g.phone, g.active, g.self_registered,
              (g.pin_hash IS NOT NULL) AS registered, g.locked_until,
              COALESCE(json_agg(json_build_object(
                'student_id', s.id, 'name', s.full_name, 'class_code', c.code,
                'relationship', gs.relationship, 'role', gs.role, 'expires_on', gs.expires_on,
                'expired', gs.expires_on < ${TODAY}
              ) ORDER BY s.full_name) FILTER (WHERE s.id IS NOT NULL), '[]') AS children
         FROM guardians g
         LEFT JOIN guardian_students gs ON gs.guardian_id = g.id AND gs.status='active'
         LEFT JOIN students s ON s.id = gs.student_id AND s.active
         LEFT JOIN classes c ON c.id = s.class_id
        WHERE ($1::text = '' OR g.full_name ILIKE '%' || $1::text || '%' OR g.phone LIKE '%' || $1::text || '%')
        GROUP BY g.id ORDER BY g.full_name`, [str(req.query.q)]);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

admin.post('/guardians', async (req, res) => {
  try {
    const name = str(req.body?.full_name), phone = normPhone(req.body?.phone);
    if (name.length < 3) return bad(res, 'name_required');
    if (!phone) return bad(res, 'bad_phone');
    const { rows } = await q(
      'INSERT INTO guardians (full_name, phone) VALUES ($1,$2) RETURNING *', [name, phone]);
    res.json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return bad(res, 'phone_exists');
    fail(res, e);
  }
});

admin.patch('/guardians/:id', async (req, res) => {
  try {
    const b = req.body || {};
    const phone = b.phone === undefined ? null : normPhone(b.phone);
    if (b.phone !== undefined && !phone) return bad(res, 'bad_phone');
    const { rows } = await q(
      `UPDATE guardians SET
         full_name = COALESCE(NULLIF($2,''), full_name),
         phone     = COALESCE($3, phone),
         active    = COALESCE($4, active)
       WHERE id=$1 RETURNING *`,
      [req.params.id, str(b.full_name), phone,
       typeof b.active === 'boolean' ? b.active : null]);
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    res.json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return bad(res, 'phone_exists');
    fail(res, e);
  }
});

/* reset a forgotten PIN: clears it and issues a fresh registration link */
admin.post('/guardians/:id/reset', async (req, res) => {
  try {
    /* forgotten PIN or a lost phone: the old PIN stops working, every phone
       signed in as this guardian is signed out, and a fresh one-time link
       lets them choose a new PIN */
    const out = await tx(async c => {
      const { rowCount } = await c.query(
        `UPDATE guardians SET pin_hash = NULL, failed_pins = 0, locked_until = NULL WHERE id = $1::int`,
        [req.params.id]);
      if (!rowCount) refuse(404, 'not_found');
      await c.query(
        `UPDATE sessions SET revoked_at = now() WHERE guardian_id = $1::int AND revoked_at IS NULL`,
        [req.params.id]);
      return issueToken(c, Number(req.params.id), req.user.staff_id);
    });
    res.json({ ok: true, link: out.link, hours: out.hours });
  } catch (e) { fail(res, e); }
});

admin.delete('/guardians/:id', async (req, res) => {
  try {
    const { rows } = await q(
      `SELECT (SELECT count(*) FROM pickup_requests WHERE guardian_id=$1)::int AS pickups`,
      [req.params.id]);
    if (rows[0].pickups > 0) {
      await q('UPDATE guardians SET active=false WHERE id=$1', [req.params.id]);
      return res.json({ ok: true, soft: true });
    }
    await q('DELETE FROM guardians WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

admin.post('/guardians/import', async (req, res) => {
  try {
    const rows = (Array.isArray(req.body?.rows) ? req.body.rows : []).slice(0, 2000)
      .map(r => ({ name: str(r?.name), phone: str(r?.phone) }))
      .filter(r => r.name);
    if (!rows.length) return bad(res, 'no_rows');
    const commit = req.body?.commit === true;

    const { rows: have } = await q('SELECT phone FROM guardians');
    const known = new Set(have.map(g => g.phone));
    const out = rows.map(r => {
      const p = normPhone(r.phone);
      if (!p) return { ...r, ok: false, why: 'bad_phone' };
      if (known.has(p)) return { ...r, phone: p, ok: false, why: 'duplicate' };
      return { ...r, phone: p, ok: true, why: null };
    });

    if (!commit) return res.json({ preview: out, ready: out.filter(r => r.ok).length });

    let added = 0;
    await tx(async c => {
      for (const r of out) {
        if (!r.ok) continue;
        if (known.has(r.phone)) continue;
        await c.query('INSERT INTO guardians (full_name, phone) VALUES ($1,$2)', [r.name, r.phone]);
        known.add(r.phone);
        added++;
      }
    });
    res.json({ ok: true, added });
  } catch (e) { fail(res, e); }
});

/* ---------- links ---------- */

admin.post('/guardians/:id/link', async (req, res) => {
  try {
    const studentId = toId(req.body?.student_id);
    const rel = str(req.body?.relationship).slice(0, 40);
    const role = req.body?.role === 'authorized' ? 'authorized' : 'primary';
    if (!studentId) return bad(res, 'student_required');
    if (!rel) return bad(res, 'relationship_required');
    let expiresOn = null;
    if (role === 'authorized' && str(req.body?.expires_on)) {
      expiresOn = isoDay(req.body.expires_on);
      if (!expiresOn || expiresOn < cairoToday()) return bad(res, 'bad_date');
    }
    const { rows: [g] } = await q('SELECT 1 FROM guardians WHERE id = $1::int', [req.params.id]);
    const { rows: [s] } = await q('SELECT 1 FROM students WHERE id = $1::int AND active', [studentId]);
    if (!g || !s) return res.status(404).json({ error: 'not_found' });
    await tx(c => linkGuardian(c, {
      guardianId: Number(req.params.id), studentId, relationship: rel,
      role, expiresOn, staffId: req.user.staff_id, via: 'admin'
    }));
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

admin.delete('/guardians/:id/link/:studentId', async (req, res) => {
  try {
    await tx(async c => {
      await c.query(
        `UPDATE guardian_students SET status='revoked', revoked_at=now()
          WHERE guardian_id=$1 AND student_id=$2`, [req.params.id, req.params.studentId]);
      await logEvent(c, { student_id: Number(req.params.studentId), actor_type: 'staff',
        actor_id: req.user.staff_id, event: 'link_revoked',
        detail: { guardian_id: Number(req.params.id) } });
    });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* ---------- one-time registration link ---------- */

admin.post('/guardians/:id/token', async (req, res) => {
  try {
    res.json(await tx(c => issueToken(c, Number(req.params.id), req.user.staff_id)));
  } catch (e) { fail(res, e); }
});

/* ====================== staff ====================== */

admin.get('/staff', async (req, res) => {
  try {
    const { rows } = await q(
      `SELECT id, username, full_name, role, points, active, created_at, must_change_password, password_changed_at
         FROM staff WHERE deleted_at IS NULL ORDER BY role, full_name`);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

admin.post('/staff', async (req, res) => {
  try {
    const username = str(req.body?.username).toLowerCase();
    const name = str(req.body?.full_name);
    const role = ['admin', 'floor', 'gate'].includes(req.body?.role) ? req.body.role : null;
    const password = String(req.body?.password || '');
    const points = (Array.isArray(req.body?.points) ? req.body.points : []).map(toId).filter(Boolean);

    if (!/^[a-z0-9_.-]{3,30}$/.test(username)) return bad(res, 'bad_username');
    if (name.length < 3) return bad(res, 'name_required');
    if (!role) return bad(res, 'bad_role');
    if (password.length < 6) return bad(res, 'weak_password');

    const { rows } = await q(
      `INSERT INTO staff (username, full_name, role, password_hash, points, must_change_password)
       VALUES ($1,$2,$3,$4,$5, true) RETURNING id, username, full_name, role, points, active, must_change_password`,
      [username, name, role, await bcrypt.hash(password, 10), points]);
    res.json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return bad(res, 'username_exists');
    fail(res, e);
  }
});

admin.patch('/staff/:id', async (req, res) => {
  try {
    const b = req.body || {};
    /* demoting or switching off the last active admin would lock everyone
       out of the console with no way back except the command line */
    const losesAdmin = (b.role && b.role !== 'admin') || b.active === false;
    if (losesAdmin) {
      const { rows: [me] } = await q('SELECT role, active FROM staff WHERE id = $1::int', [req.params.id]);
      const { rows: [n] } = await q(
        `SELECT count(*)::int AS n FROM staff WHERE role = 'admin' AND active AND deleted_at IS NULL`);
      if (me?.role === 'admin' && me.active && n.n <= 1) return bad(res, 'last_admin');
    }
    const points = Array.isArray(b.points) ? b.points.map(toId).filter(Boolean) : null;
    const { rows } = await q(
      `UPDATE staff SET
         full_name = COALESCE(NULLIF($2,''), full_name),
         role      = COALESCE($3, role),
         points    = COALESCE($4::int[], points),
         active    = COALESCE($5, active)
       WHERE id=$1 AND deleted_at IS NULL
       RETURNING id, username, full_name, role, points, active`,
      [req.params.id, str(b.full_name),
       ['admin', 'floor', 'gate'].includes(b.role) ? b.role : null,
       points, typeof b.active === 'boolean' ? b.active : null]);
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    res.json(rows[0]);
  } catch (e) { fail(res, e); }
});

admin.post('/staff/:id/password', async (req, res) => {
  try {
    const password = String(req.body?.password || '');
    if (password.length < 6) return bad(res, 'weak_password');
    await tx(async c => {
      /* a password the admin typed is temporary: the person chooses their own at next login */
      const { rowCount } = await c.query('UPDATE staff SET password_hash = $2, must_change_password = true WHERE id = $1::int AND deleted_at IS NULL',
        [req.params.id, await bcrypt.hash(password, 10)]);
      if (!rowCount) refuse(404, 'not_found');
      await c.query('UPDATE sessions SET revoked_at=now() WHERE staff_id=$1 AND revoked_at IS NULL',
        [req.params.id]);
    });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

admin.delete('/staff/:id', async (req, res) => {
  try {
    if (Number(req.params.id) === req.user.staff_id) return bad(res, 'cannot_delete_self');
    const { rows } = await q(
      `SELECT count(*)::int AS n FROM staff WHERE role='admin' AND active AND deleted_at IS NULL`);
    const { rows: who } = await q('SELECT role FROM staff WHERE id=$1', [req.params.id]);
    if (who[0]?.role === 'admin' && rows[0].n <= 1) return bad(res, 'last_admin');

    await tx(async c => {
      await c.query(
        `UPDATE staff SET active=false, deleted_at=now(),
           username = 'deleted:' || id || ':' || username
         WHERE id=$1`, [req.params.id]);
      await c.query('UPDATE sessions SET revoked_at=now() WHERE staff_id=$1', [req.params.id]);
    });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* ====================== settings ====================== */

const SETTING_KEYS = new Set([
  'school_name', 'school_lat', 'school_lng', 'geofence_m', 'day_start', 'late_after',
  'dismissal_start', 'dismissal_end', 'pickup_deadline', 'stale_minutes', 'token_hours',
  'enforce_window', 'allow_self_signup', 'history_days'
]);

/* numbers that would break something if saved as text or nonsense */
const SETTING_RULES = {
  stale_minutes: v => Number.isInteger(v) && v >= 1 && v <= 120,
  token_hours:   v => Number.isInteger(v) && v >= 1 && v <= 720,
  geofence_m:    v => Number.isInteger(v) && v >= 0 && v <= 5000,
  history_days:  v => Number.isInteger(v) && (v === 0 || (v >= 365 && v <= 3650))
};

admin.get('/settings', async (req, res) => {
  try { res.json(await getSettings()); } catch (e) { fail(res, e); }
});

admin.put('/settings', async (req, res) => {
  try {
    const entries = Object.entries(req.body || {}).filter(([k]) => SETTING_KEYS.has(k));
    if (!entries.length) return bad(res, 'nothing_to_save');
    for (const [k, v] of entries)
      if (SETTING_RULES[k] && !SETTING_RULES[k](Number(String(v).trim())))
        return bad(res, 'bad_' + k);
    await tx(async c => {
      for (const [k, v] of entries)
        await c.query(
          `INSERT INTO settings (key,value) VALUES ($1,$2)
           ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [k, String(v)]);
    });
    res.json(await getSettings());
  } catch (e) { fail(res, e); }
});

/* ====================== live board ====================== */

admin.get('/board', async (req, res) => {
  try {
    const [totals, points, open] = await Promise.all([
      q(`SELECT
           (SELECT count(*) FROM students WHERE active)::int AS students,
           (SELECT count(*) FROM attendance WHERE day=${TODAY} AND status='present')::int AS present,
           (SELECT count(*) FROM attendance WHERE day=${TODAY} AND status='late')::int AS late,
           (SELECT count(*) FROM attendance WHERE day=${TODAY} AND status IN ('absent','excused'))::int AS absent,
           (SELECT count(*) FROM departures WHERE day=${TODAY} AND kind='bus')::int AS by_bus,
           (SELECT count(*) FROM departures WHERE day=${TODAY})::int AS left_total,
           (SELECT count(*) FROM attendance a
             WHERE a.day=${TODAY} AND a.status IN ('present','late')
               AND NOT EXISTS (SELECT 1 FROM departures d
                                WHERE d.student_id=a.student_id AND d.day=${TODAY}))::int AS still_in`),
      q(`SELECT p.id, p.name, p.kind,
                (SELECT count(*) FROM students s WHERE s.active AND s.point_id=p.id)::int AS students,
                (SELECT count(*) FROM students s
                   JOIN departures d ON d.student_id=s.id AND d.day=${TODAY}
                  WHERE s.active AND s.point_id=p.id)::int AS gone
           FROM pickup_points p WHERE p.active ORDER BY p.kind, p.name`),
      q(`SELECT r.id, r.number, r.created_at, r.location_verified,
                g.full_name AS guardian, g.phone,
                json_agg(json_build_object('name', s.full_name, 'class', c.code,
                  'point', p.name, 'status', ps.status) ORDER BY s.full_name) AS children
           FROM pickup_requests r
           JOIN guardians g ON g.id = r.guardian_id
           JOIN pickup_students ps ON ps.request_id = r.id
           JOIN students s ON s.id = ps.student_id
           JOIN classes c ON c.id = s.class_id
           LEFT JOIN pickup_points p ON p.id = s.point_id
          WHERE r.day=${TODAY} AND r.closed_at IS NULL
          GROUP BY r.id, g.full_name, g.phone ORDER BY r.number`)
    ]);
    const t = totals.rows[0];
    res.json({
      ...t,
      still_in: t.still_in,
      attendance_pct: t.students ? Math.round(((t.present + t.late) / t.students) * 100) : 0,
      points: points.rows,
      open: open.rows
    });
  } catch (e) { fail(res, e); }
});

/* ====================== reports ====================== */

admin.get('/reports/day', async (req, res) => {
  try {
    const day = str(req.query.date) || null;
    const { rows } = await q(
      `SELECT s.full_name AS student, c.code AS class, p.name AS point,
              a.status AS attendance, a.minutes_late,
              d.kind AS departure, d.recorded_at AS left_at,
              g.full_name AS taken_by, st.full_name AS recorded_by
         FROM students s
         JOIN classes c ON c.id = s.class_id
         LEFT JOIN pickup_points p ON p.id = s.point_id
         LEFT JOIN attendance a ON a.student_id = s.id AND a.day = COALESCE($1::date, ${TODAY})
         LEFT JOIN departures d ON d.student_id = s.id AND d.day = COALESCE($1::date, ${TODAY})
         LEFT JOIN guardians g ON g.id = d.guardian_id
         LEFT JOIN staff st ON st.id = d.recorded_by
        WHERE s.active ORDER BY c.code, s.full_name`, [day]);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

admin.get('/reports/range', async (req, res) => {
  try {
    const from = str(req.query.from) || null, to = str(req.query.to) || null;
    const classId = toId(req.query.class_id);
    /* attendance and departures are counted in separate scalar subqueries.
       Joining both to students would multiply the rows day-by-day. */
    const { rows } = await q(
      `WITH span AS (
         SELECT COALESCE($1::date, ${TODAY}) AS a, COALESCE($2::date, ${TODAY}) AS b)
       SELECT s.id, s.full_name AS student, c.code AS class,
              (SELECT count(*) FROM attendance x, span
                WHERE x.student_id=s.id AND x.day BETWEEN span.a AND span.b
                  AND x.status='present')::int AS present,
              (SELECT count(*) FROM attendance x, span
                WHERE x.student_id=s.id AND x.day BETWEEN span.a AND span.b
                  AND x.status='late')::int AS late,
              (SELECT count(*) FROM attendance x, span
                WHERE x.student_id=s.id AND x.day BETWEEN span.a AND span.b
                  AND x.status IN ('absent','excused'))::int AS absent,
              (SELECT count(*) FROM departures y, span
                WHERE y.student_id=s.id AND y.day BETWEEN span.a AND span.b
                  AND y.kind='bus')::int AS by_bus,
              (SELECT count(*) FROM departures y, span
                WHERE y.student_id=s.id AND y.day BETWEEN span.a AND span.b
                  AND y.kind='guardian')::int AS by_guardian
         FROM students s
         JOIN classes c ON c.id = s.class_id
        WHERE s.active AND ($3::int IS NULL OR s.class_id = $3)
        ORDER BY c.code, s.full_name`, [from, to, classId]);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

admin.get('/reports/student/:id', async (req, res) => {
  try {
    const { rows } = await q(
      `SELECT a.day, a.status AS attendance, a.minutes_late,
              d.kind AS departure, d.recorded_at AS left_at, g.full_name AS taken_by
         FROM attendance a
         LEFT JOIN departures d ON d.student_id=a.student_id AND d.day=a.day
         LEFT JOIN guardians g ON g.id=d.guardian_id
        WHERE a.student_id=$1 ORDER BY a.day DESC LIMIT 120`, [req.params.id]);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

admin.get('/events', async (req, res) => {
  try {
    const { rows } = await q(
      `SELECT e.at, e.event, e.detail, e.actor_type, e.actor_id,
              s.full_name AS student, st.full_name AS staff, g.full_name AS guardian
         FROM events e
         LEFT JOIN students s ON s.id = e.student_id
         LEFT JOIN staff st ON st.id = e.actor_id AND e.actor_type='staff'
         LEFT JOIN guardians g ON g.id = e.actor_id AND e.actor_type='guardian'
        WHERE e.day = COALESCE($1::date, ${TODAY})
        ORDER BY e.at DESC LIMIT 300`, [str(req.query.date) || null]);
    res.json(rows);
  } catch (e) { fail(res, e); }
});
