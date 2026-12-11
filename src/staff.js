import express from 'express';
import { q, tx, logEvent, getSettings } from './db.js';
import { requireStaff } from './auth.js';

export const staff = express.Router();
staff.use(requireStaff('admin', 'floor', 'gate'));

const TODAY = `cairo_today()`;
const bad = (res, m) => res.status(400).json({ error: m });
const fail = (res, e) => { console.error(e); res.status(500).json({ error: 'server_error' }); };
const str = v => String(v ?? '').trim();
/* null, undefined and '' mean "not given" — Number() would turn them into 0,
   and 0 as a point_id is a foreign key to nothing, which the database refuses */
const int = v => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
};
/* ids are serial, so anything below 1 is "none" */
const toId = v => { const n = int(v); return n !== null && n > 0 ? n : null; };

/* a supervisor sees only their own points; admin and gate see all */
function scoped(user) {
  if (user.role === 'admin' || user.role === 'gate') return null;
  return (user.points || []).map(Number).filter(Boolean);
}
function mayTouch(user, pointId) {
  const s = scoped(user);
  return s === null || s.includes(Number(pointId));
}

/* the point a student waits at today, honouring a day override */
const POINT_TODAY = `COALESCE(po.point_id, s.point_id)`;
const POINT_JOIN = `LEFT JOIN point_overrides po ON po.student_id = s.id AND po.day = ${TODAY}`;

/* ====================== what this supervisor covers ====================== */

staff.get('/points', async (req, res) => {
  try {
    const mine = scoped(req.user);
    const { rows } = await q(
      `SELECT p.id, p.name, p.kind,
              (SELECT count(*) FROM students s ${POINT_JOIN}
                WHERE s.active AND ${POINT_TODAY} = p.id)::int AS students
         FROM pickup_points p
        WHERE p.active AND ($1::int[] IS NULL OR p.id = ANY($1))
        ORDER BY p.kind, p.name`, [mine]);
    res.json({ role: req.user.role, name: req.user.staff_name, points: rows });
  } catch (e) { fail(res, e); }
});

/* classes, for the attendance screen — any staff may read these */
staff.get('/classes', async (req, res) => {
  try {
    const { rows } = await q(
      `SELECT id, code, grade, floor FROM classes WHERE active ORDER BY floor, code`);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

/* ====================== dismissal queue ====================== */

staff.get('/queue', async (req, res) => {
  try {
    const pointId = toId(req.query.point_id);
    if (!pointId) return bad(res, 'point_required');
    if (!mayTouch(req.user, pointId)) return res.status(403).json({ error: 'not_your_point' });

    const { rows: p } = await q('SELECT * FROM pickup_points WHERE id=$1', [pointId]);
    const point = p[0];
    if (!point) return res.status(404).json({ error: 'not_found' });

    if (point.kind === 'bus') {
      /* bus point: a boarding list, not a call queue */
      const { rows } = await q(
        `SELECT s.id, s.full_name, c.code AS class_code,
                d.kind AS departed, d.recorded_at
           FROM students s
           JOIN classes c ON c.id = s.class_id
           ${POINT_JOIN}
           LEFT JOIN departures d ON d.student_id = s.id AND d.day = ${TODAY}
          WHERE s.active AND ${POINT_TODAY} = $1
          ORDER BY (d.kind IS NOT NULL), c.code, s.full_name`, [pointId]);
      return res.json({ point, mode: 'bus', students: rows });
    }

    /* parent point: who has been asked for, and how long they have waited */
    const { rows } = await q(
      `SELECT ps.request_id, r.number, r.created_at, r.location_verified,
              s.id AS student_id, s.full_name, c.code AS class_code,
              ps.status, ps.called_at,
              g.full_name AS guardian, g.phone AS guardian_phone,
              gs.relationship,
              EXTRACT(EPOCH FROM (now() - r.created_at))::int AS waited_s
         FROM pickup_students ps
         JOIN pickup_requests r ON r.id = ps.request_id
         JOIN students s ON s.id = ps.student_id
         JOIN classes c ON c.id = s.class_id
         ${POINT_JOIN}
         JOIN guardians g ON g.id = r.guardian_id
         LEFT JOIN guardian_students gs
                ON gs.guardian_id = g.id AND gs.student_id = s.id AND gs.status='active'
        WHERE r.day = ${TODAY} AND r.closed_at IS NULL
          AND ps.status IN ('waiting','called')
          AND ${POINT_TODAY} = $1
        ORDER BY (ps.status='called'), r.created_at`, [pointId]);
    res.json({ point, mode: 'parent', queue: rows });
  } catch (e) { fail(res, e); }
});

/* point supervisor: the child has been sent down */
staff.post('/call', async (req, res) => {
  try {
    const requestId = toId(req.body?.request_id), studentId = toId(req.body?.student_id);
    if (!requestId || !studentId) return bad(res, 'missing');

    const { rows } = await q(
      `SELECT ${POINT_TODAY} AS point_id FROM students s ${POINT_JOIN} WHERE s.id=$1`, [studentId]);
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    if (!mayTouch(req.user, rows[0].point_id)) return res.status(403).json({ error: 'not_your_point' });

    const { rowCount } = await q(
      `UPDATE pickup_students SET status='called', called_at=now(), called_by=$3
        WHERE request_id=$1 AND student_id=$2 AND status='waiting'`,
      [requestId, studentId, req.user.staff_id]);
    if (!rowCount) return res.status(409).json({ error: 'already_called' });

    await logEvent(null, { request_id: requestId, student_id: studentId,
      actor_type: 'staff', actor_id: req.user.staff_id, event: 'called' });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* gate: the child has actually been handed over */
staff.post('/hand', async (req, res) => {
  try {
    const requestId = toId(req.body?.request_id), studentId = toId(req.body?.student_id);
    if (!requestId || !studentId) return bad(res, 'missing');

    const out = await tx(async c => {
      const { rows } = await c.query(
        `UPDATE pickup_students SET status='handed', handed_at=now(), handed_by=$3
          WHERE request_id=$1 AND student_id=$2 AND status IN ('waiting','called')
        RETURNING request_id`, [requestId, studentId, req.user.staff_id]);
      if (!rows[0]) return null;

      const { rows: [r] } = await c.query(
        'SELECT guardian_id FROM pickup_requests WHERE id=$1', [requestId]);
      await c.query(
        `INSERT INTO departures (student_id, day, kind, guardian_id, request_id, recorded_by)
         VALUES ($1, ${TODAY}, 'guardian', $2, $3, $4)
         ON CONFLICT (student_id, day) DO UPDATE
           SET kind='guardian', guardian_id=EXCLUDED.guardian_id,
               request_id=EXCLUDED.request_id, recorded_by=EXCLUDED.recorded_by,
               recorded_at=now()`,
        [studentId, r.guardian_id, requestId, req.user.staff_id]);
      await logEvent(c, { request_id: requestId, student_id: studentId,
        actor_type: 'staff', actor_id: req.user.staff_id, event: 'handed' });

      /* close the request once nobody in it is still waiting */
      await c.query(
        `UPDATE pickup_requests SET closed_at=now()
          WHERE id=$1 AND closed_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM pickup_students
                             WHERE request_id=$1 AND status IN ('waiting','called'))`,
        [requestId]);
      return true;
    });
    if (!out) return res.status(409).json({ error: 'already_handed' });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* bus point: the child boarded */
staff.post('/bus', async (req, res) => {
  try {
    const studentId = toId(req.body?.student_id);
    if (!studentId) return bad(res, 'missing');
    const { rows } = await q(
      `SELECT ${POINT_TODAY} AS point_id FROM students s ${POINT_JOIN} WHERE s.id=$1`, [studentId]);
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    if (!mayTouch(req.user, rows[0].point_id)) return res.status(403).json({ error: 'not_your_point' });

    await tx(async c => {
      await c.query(
        `INSERT INTO departures (student_id, day, kind, recorded_by)
         VALUES ($1, ${TODAY}, 'bus', $2)
         ON CONFLICT (student_id, day) DO UPDATE
           SET kind='bus', guardian_id=NULL, request_id=NULL,
               recorded_by=EXCLUDED.recorded_by, recorded_at=now()`,
        [studentId, req.user.staff_id]);
      await logEvent(c, { student_id: studentId, actor_type: 'staff',
        actor_id: req.user.staff_id, event: 'boarded_bus' });
    });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* undo a departure recorded by mistake */
staff.post('/undo-departure', async (req, res) => {
  try {
    const studentId = toId(req.body?.student_id);
    if (!studentId) return bad(res, 'missing');
    await tx(async c => {
      await c.query(`DELETE FROM departures WHERE student_id=$1 AND day=${TODAY}`, [studentId]);
      await logEvent(c, { student_id: studentId, actor_type: 'staff',
        actor_id: req.user.staff_id, event: 'departure_undone' });
    });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* ====================== attendance ====================== */

staff.get('/attendance', async (req, res) => {
  try {
    const classId = toId(req.query.class_id), pointId = toId(req.query.point_id);
    if (!classId && !pointId) return bad(res, 'class_or_point_required');
    const { rows } = await q(
      `SELECT s.id, s.full_name, c.code AS class_code,
              a.status, a.minutes_late, a.marked_at
         FROM students s
         JOIN classes c ON c.id = s.class_id
         ${POINT_JOIN}
         LEFT JOIN attendance a ON a.student_id = s.id AND a.day = ${TODAY}
        WHERE s.active
          AND ($1::int IS NULL OR s.class_id = $1)
          AND ($2::int IS NULL OR ${POINT_TODAY} = $2)
        ORDER BY s.full_name`, [classId, pointId]);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

staff.post('/attendance', async (req, res) => {
  try {
    const studentId = toId(req.body?.student_id);
    const status = ['present', 'late', 'absent', 'excused'].includes(req.body?.status)
      ? req.body.status : null;
    if (!studentId || !status) return bad(res, 'missing');

    const s = await getSettings();
    let late = null;
    if (status === 'late' && s.late_after) {
      const { rows } = await q(
        `SELECT GREATEST(0, EXTRACT(EPOCH FROM (
            (now() AT TIME ZONE 'Africa/Cairo')::time - $1::time))/60)::int AS m`, [s.late_after]);
      late = rows[0].m;
    }

    await tx(async c => {
      await c.query(
        `INSERT INTO attendance (student_id, day, status, minutes_late, marked_by)
         VALUES ($1, ${TODAY}, $2, $3, $4)
         ON CONFLICT (student_id, day) DO UPDATE
           SET status=EXCLUDED.status, minutes_late=EXCLUDED.minutes_late,
               marked_by=EXCLUDED.marked_by, marked_at=now()`,
        [studentId, status, late, req.user.staff_id]);
      await logEvent(c, { student_id: studentId, actor_type: 'staff',
        actor_id: req.user.staff_id, event: 'attendance', detail: { status } });
    });
    res.json({ ok: true, minutes_late: late });
  } catch (e) { fail(res, e); }
});

/* mark a whole list present in one press, leaving existing marks alone */
staff.post('/attendance/bulk', async (req, res) => {
  try {
    const ids = (Array.isArray(req.body?.student_ids) ? req.body.student_ids : [])
      .map(toId).filter(Boolean);
    const status = ['present', 'late', 'absent', 'excused'].includes(req.body?.status)
      ? req.body.status : 'present';
    if (!ids.length) return bad(res, 'missing');
    await q(
      `INSERT INTO attendance (student_id, day, status, marked_by)
       SELECT unnest($1::int[]), ${TODAY}, $2::attendance_status, $3
       ON CONFLICT (student_id, day) DO NOTHING`, [ids, status, req.user.staff_id]);
    res.json({ ok: true, marked: ids.length });
  } catch (e) { fail(res, e); }
});

/* ====================== day-level point override ====================== */

staff.post('/override', async (req, res) => {
  try {
    const studentId = toId(req.body?.student_id), pointId = toId(req.body?.point_id);
    if (!studentId) return bad(res, 'missing');
    if (!pointId) {
      await q(`DELETE FROM point_overrides WHERE student_id=$1 AND day=${TODAY}`, [studentId]);
      return res.json({ ok: true, cleared: true });
    }
    await tx(async c => {
      await c.query(
        `INSERT INTO point_overrides (student_id, day, point_id, reason, set_by)
         VALUES ($1, ${TODAY}, $2, $3, $4)
         ON CONFLICT (student_id, day) DO UPDATE
           SET point_id=EXCLUDED.point_id, reason=EXCLUDED.reason,
               set_by=EXCLUDED.set_by, set_at=now()`,
        [studentId, pointId, str(req.body?.reason) || null, req.user.staff_id]);
      await logEvent(c, { student_id: studentId, actor_type: 'staff',
        actor_id: req.user.staff_id, event: 'point_override', detail: { point_id: pointId } });
    });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* ====================== lookup ====================== */
/* The gate screen's safety net: who may collect this child, and nobody else. */

staff.get('/lookup', async (req, res) => {
  try {
    const term = str(req.query.q);
    if (term.length < 2) return res.json([]);
    const { rows } = await q(
      `SELECT s.id, s.full_name, c.code AS class_code, p.name AS point_name,
              a.status AS attendance, d.kind AS departed,
              COALESCE(json_agg(json_build_object(
                'guardian_id', g.id, 'name', g.full_name, 'phone', g.phone,
                'relationship', gs.relationship, 'role', gs.role
              ) ORDER BY gs.role, g.full_name) FILTER (WHERE g.id IS NOT NULL), '[]') AS guardians
         FROM students s
         JOIN classes c ON c.id = s.class_id
         ${POINT_JOIN}
         LEFT JOIN pickup_points p ON p.id = ${POINT_TODAY}
         LEFT JOIN attendance a ON a.student_id = s.id AND a.day = ${TODAY}
         LEFT JOIN departures d ON d.student_id = s.id AND d.day = ${TODAY}
         LEFT JOIN guardian_students gs ON gs.student_id = s.id AND gs.status='active'
         LEFT JOIN guardians g ON g.id = gs.guardian_id AND g.active
        WHERE s.active AND s.full_name ILIKE '%'||$1||'%'
        GROUP BY s.id, c.code, p.name, a.status, d.kind
        ORDER BY s.full_name LIMIT 25`, [term]);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

/* staff-created request, for a parent with no phone — the reason is recorded */
staff.post('/manual', async (req, res) => {
  try {
    const studentId = toId(req.body?.student_id), guardianId = toId(req.body?.guardian_id);
    const reason = str(req.body?.reason);
    if (!studentId || !guardianId) return bad(res, 'missing');
    if (reason.length < 3) return bad(res, 'reason_required');

    const { rows: ok } = await q(
      `SELECT 1 FROM guardian_students
        WHERE guardian_id=$1 AND student_id=$2 AND status='active'
          AND (expires_on IS NULL OR expires_on >= ${TODAY})`, [guardianId, studentId]);
    if (!ok[0]) return res.status(403).json({ error: 'not_authorized_for_student' });

    await tx(async c => {
      await c.query("SELECT pg_advisory_xact_lock(hashtext('themar_request_number'))");
      const { rows: [n] } = await c.query(
        `SELECT COALESCE(MAX(number),0)+1 AS next FROM pickup_requests WHERE day = ${TODAY}`);
      const { rows: [r] } = await c.query(
        `INSERT INTO pickup_requests (number, guardian_id, location_verified)
         VALUES ($1,$2,true) RETURNING id`, [n.next, guardianId]);
      await c.query('INSERT INTO pickup_students (request_id, student_id) VALUES ($1,$2)',
        [r.id, studentId]);
      await logEvent(c, { request_id: r.id, student_id: studentId, actor_type: 'staff',
        actor_id: req.user.staff_id, event: 'manual_request', detail: { reason } });
    });
    res.json({ ok: true });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'already_active' });
    fail(res, e);
  }
});
