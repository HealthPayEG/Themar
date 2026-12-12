import express from 'express';
import { q, tx, logEvent } from './db.js';
import { requireStaff, only } from './auth.js';
import {
  TODAY, str, toId, bad, fail, refuse, ACTIVE_LINK, isAuthorised,
  createPickupRequest, closeIfDone, recordDeparture, readSettings, idParams
} from './rules.js';

export const staff = express.Router();
staff.use(requireStaff('admin', 'floor', 'gate'));
idParams(staff, 'studentId');

/*
 * Who may do what — enforced here, not by which buttons a screen shows.
 *
 *   action                       floor (point)          gate        admin
 *   read own queue / call        own points only        all         all
 *   bus boarding                 own points only        all         all
 *   undo a departure             own points, bus only   all         all
 *   hand a child over            —                      all         all
 *   cancel a request             —                      all         all
 *   raise a manual request       —                      all         all
 *   move a child for the day     —                      all         all
 *   search all students          —                      all         all
 *   attendance                   all classes            all         all   (school to decide)
 *
 * Handover was previously open to every staff role at every point: the
 * "gate only" rule existed only as a hidden button.
 */

const scoped = user =>
  user.role === 'admin' || user.role === 'gate'
    ? null
    : (user.points || []).map(Number).filter(Boolean);

const mayTouch = (user, pointId) => {
  const s = scoped(user);
  return s === null || s.includes(Number(pointId));
};

/* the point a student waits at today, honouring a day override */
const POINT_TODAY = `COALESCE(po.point_id, s.point_id)`;
const POINT_JOIN = `LEFT JOIN point_overrides po ON po.student_id = s.id AND po.day = ${TODAY}`;

async function pointOf(c, studentId) {
  const { rows } = await c.query(
    `SELECT ${POINT_TODAY} AS point_id FROM students s ${POINT_JOIN}
      WHERE s.id = $1::int AND s.active`, [studentId]);
  if (!rows[0]) refuse(404, 'not_found');
  return rows[0].point_id;
}

/* lock today's open request row: the parent's cancel takes the same lock,
   so a call and a cancel can no longer interleave */
async function lockOpenRequest(c, requestId) {
  const { rows } = await c.query(
    `SELECT id, guardian_id FROM pickup_requests
      WHERE id = $1::int AND closed_at IS NULL AND day = ${TODAY} FOR UPDATE`, [requestId]);
  if (!rows[0]) refuse(409, 'request_closed');
  return rows[0];
}

/* ====================== what this supervisor covers ====================== */

staff.get('/points', async (req, res) => {
  try {
    const mine = scoped(req.user);
    const { rows } = await q(
      `SELECT p.id, p.name, p.kind,
              (SELECT count(*) FROM students s ${POINT_JOIN}
                WHERE s.active AND ${POINT_TODAY} = p.id)::int AS students
         FROM pickup_points p
        WHERE p.active AND ($1::int[] IS NULL OR p.id = ANY($1::int[]))
        ORDER BY p.kind, p.name`, [mine]);
    res.json({ role: req.user.role, name: req.user.staff_name, points: rows });
  } catch (e) { fail(res, e); }
});

/* classes, for the attendance screen */
staff.get('/classes', async (req, res) => {
  try {
    const { rows } = await q(`SELECT id, code, grade, floor FROM classes WHERE active ORDER BY floor, code`);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

/* ====================== dismissal queue ====================== */

staff.get('/queue', async (req, res) => {
  try {
    const pointId = toId(req.query.point_id);
    if (!pointId) return bad(res, 'point_required');
    if (!mayTouch(req.user, pointId)) return res.status(403).json({ error: 'not_your_point' });

    const { rows: p } = await q('SELECT * FROM pickup_points WHERE id = $1::int', [pointId]);
    const point = p[0];
    if (!point) return res.status(404).json({ error: 'not_found' });

    if (point.kind === 'bus') {
      const { rows } = await q(
        `SELECT s.id, s.full_name, c.code AS class_code, a.status AS attendance,
                d.kind AS departed, d.recorded_at
           FROM students s
           JOIN classes c ON c.id = s.class_id
           ${POINT_JOIN}
           LEFT JOIN attendance a ON a.student_id = s.id AND a.day = ${TODAY}
           LEFT JOIN departures d ON d.student_id = s.id AND d.day = ${TODAY}
          WHERE s.active AND ${POINT_TODAY} = $1::int
          ORDER BY (d.kind IS NOT NULL), c.code, s.full_name`, [pointId]);
      return res.json({ point, mode: 'bus', students: rows });
    }

    const s = await readSettings({ query: q });
    const { rows } = await q(
      `SELECT ps.request_id, r.number, r.created_at, r.location_verified,
              s.id AS student_id, s.full_name, c.code AS class_code,
              ps.status, ps.called_at, a.status AS attendance,
              g.full_name AS guardian, g.phone AS guardian_phone,
              gs.relationship, gs.role,
              EXTRACT(EPOCH FROM (now() - r.created_at))::int AS waited_s
         FROM pickup_students ps
         JOIN pickup_requests r ON r.id = ps.request_id
         JOIN students s ON s.id = ps.student_id
         JOIN classes c ON c.id = s.class_id
         ${POINT_JOIN}
         JOIN guardians g ON g.id = r.guardian_id
         LEFT JOIN attendance a ON a.student_id = s.id AND a.day = ${TODAY}
         LEFT JOIN guardian_students gs
                ON gs.guardian_id = g.id AND gs.student_id = s.id AND gs.status = 'active'
        WHERE r.day = ${TODAY} AND r.closed_at IS NULL
          AND ps.status IN ('waiting', 'called')
          AND ${POINT_TODAY} = $1::int
        ORDER BY (ps.status = 'called'), r.created_at`, [pointId]);
    res.json({ point, mode: 'parent', queue: rows, stale_minutes: Number(s.stale_minutes) || 8 });
  } catch (e) { fail(res, e); }
});

/* point supervisor: the child has been sent down */
staff.post('/call', async (req, res) => {
  try {
    const requestId = toId(req.body?.request_id), studentId = toId(req.body?.student_id);
    if (!requestId || !studentId) return bad(res, 'missing');

    await tx(async c => {
      if (!mayTouch(req.user, await pointOf(c, studentId))) refuse(403, 'not_your_point');
      await lockOpenRequest(c, requestId);
      const { rowCount } = await c.query(
        `UPDATE pickup_students SET status = 'called', called_at = now(), called_by = $3::int
          WHERE request_id = $1::int AND student_id = $2::int AND status = 'waiting'`,
        [requestId, studentId, req.user.staff_id]);
      if (!rowCount) refuse(409, 'already_called');
      await logEvent(c, { request_id: requestId, student_id: studentId,
        actor_type: 'staff', actor_id: req.user.staff_id, event: 'called' });
    });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* gate: the child has actually been handed over */
staff.post('/hand', only('gate', 'admin'), async (req, res) => {
  try {
    const requestId = toId(req.body?.request_id), studentId = toId(req.body?.student_id);
    if (!requestId || !studentId) return bad(res, 'missing');

    await tx(async c => {
      const r = await lockOpenRequest(c, requestId);
      const { rowCount } = await c.query(
        `UPDATE pickup_students SET status = 'handed', handed_at = now(), handed_by = $3::int
          WHERE request_id = $1::int AND student_id = $2::int AND status IN ('waiting', 'called')`,
        [requestId, studentId, req.user.staff_id]);
      if (!rowCount) refuse(409, 'already_handed');
      await recordDeparture(c, { studentId, kind: 'guardian', guardianId: r.guardian_id,
        requestId, staffId: req.user.staff_id });
      await logEvent(c, { request_id: requestId, student_id: studentId,
        actor_type: 'staff', actor_id: req.user.staff_id, event: 'handed' });
      await closeIfDone(c, requestId);
    });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* gate: take one child out of a request (parent left, wrong child, other guardian came) */
staff.post('/cancel', only('gate', 'admin'), async (req, res) => {
  try {
    const requestId = toId(req.body?.request_id), studentId = toId(req.body?.student_id);
    const reason = str(req.body?.reason).slice(0, 300);
    if (!requestId || !studentId) return bad(res, 'missing');
    if (reason.length < 3) return bad(res, 'reason_required');

    await tx(async c => {
      await lockOpenRequest(c, requestId);
      const { rowCount } = await c.query(
        `UPDATE pickup_students SET status = 'cancelled'
          WHERE request_id = $1::int AND student_id = $2::int AND status IN ('waiting', 'called')`,
        [requestId, studentId]);
      if (!rowCount) refuse(409, 'not_open');
      await logEvent(c, { request_id: requestId, student_id: studentId, actor_type: 'staff',
        actor_id: req.user.staff_id, event: 'cancelled_by_staff', detail: { reason } });
      await closeIfDone(c, requestId);
    });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* bus point: the child boarded */
staff.post('/bus', async (req, res) => {
  try {
    const studentId = toId(req.body?.student_id);
    if (!studentId) return bad(res, 'missing');
    await tx(async c => {
      if (!mayTouch(req.user, await pointOf(c, studentId))) refuse(403, 'not_your_point');
      await recordDeparture(c, { studentId, kind: 'bus', staffId: req.user.staff_id });
      await logEvent(c, { student_id: studentId, actor_type: 'staff',
        actor_id: req.user.staff_id, event: 'boarded_bus' });
    });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* undo a departure recorded by mistake. A point supervisor may undo only a
   bus boarding at their own point; a handover record is the gate's. */
staff.post('/undo-departure', async (req, res) => {
  try {
    const studentId = toId(req.body?.student_id);
    if (!studentId) return bad(res, 'missing');
    await tx(async c => {
      const { rows } = await c.query(
        `SELECT kind FROM departures WHERE student_id = $1::int AND day = ${TODAY} FOR UPDATE`, [studentId]);
      if (!rows[0]) refuse(404, 'not_departed');
      if (scoped(req.user) !== null) {
        if (rows[0].kind !== 'bus') refuse(403, 'forbidden');
        if (!mayTouch(req.user, await pointOf(c, studentId))) refuse(403, 'not_your_point');
      }
      await c.query(`DELETE FROM departures WHERE student_id = $1::int AND day = ${TODAY}`, [studentId]);
      await logEvent(c, { student_id: studentId, actor_type: 'staff',
        actor_id: req.user.staff_id, event: 'departure_undone', detail: { kind: rows[0].kind } });
    });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* ====================== attendance ====================== */
/* Open to every staff role across all classes: who marks the morning register
   is still a decision for the principal, so the server does not narrow it. */

staff.get('/attendance', async (req, res) => {
  try {
    const classId = toId(req.query.class_id), pointId = toId(req.query.point_id);
    if (!classId && !pointId) return bad(res, 'class_or_point_required');
    const { rows } = await q(
      `SELECT s.id, s.full_name, c.code AS class_code, a.status, a.minutes_late, a.marked_at
         FROM students s
         JOIN classes c ON c.id = s.class_id
         ${POINT_JOIN}
         LEFT JOIN attendance a ON a.student_id = s.id AND a.day = ${TODAY}
        WHERE s.active
          AND ($1::int IS NULL OR s.class_id = $1::int)
          AND ($2::int IS NULL OR ${POINT_TODAY} = $2::int)
        ORDER BY s.full_name`, [classId, pointId]);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

const STATUSES = ['present', 'late', 'absent', 'excused'];

staff.post('/attendance', async (req, res) => {
  try {
    const studentId = toId(req.body?.student_id);
    const status = STATUSES.includes(req.body?.status) ? req.body.status : null;
    if (!studentId || !status) return bad(res, 'missing');

    const late = await tx(async c => {
      const s = await readSettings(c);
      let late = null;
      if (status === 'late' && s.late_after) {
        const { rows } = await c.query(
          `SELECT GREATEST(0, EXTRACT(EPOCH FROM (
              (now() AT TIME ZONE 'Africa/Cairo')::time - $1::time)) / 60)::int AS m`, [s.late_after]);
        late = rows[0].m;
      }
      await c.query(
        `INSERT INTO attendance (student_id, day, status, minutes_late, marked_by)
         VALUES ($1::int, ${TODAY}, $2::attendance_status, $3::int, $4::int)
         ON CONFLICT (student_id, day) DO UPDATE
           SET status = EXCLUDED.status, minutes_late = EXCLUDED.minutes_late,
               marked_by = EXCLUDED.marked_by, marked_at = now()`,
        [studentId, status, late, req.user.staff_id]);
      await logEvent(c, { student_id: studentId, actor_type: 'staff',
        actor_id: req.user.staff_id, event: 'attendance', detail: { status } });
      return late;
    });
    res.json({ ok: true, minutes_late: late });
  } catch (e) { fail(res, e); }
});

/* undo a mark made by mistake: the student goes back to «not marked» today */
staff.delete('/attendance/:studentId', async (req, res) => {
  try {
    const cleared = await tx(async c => {
      const { rows: [r] } = await c.query(
        `DELETE FROM attendance WHERE student_id = $1::int AND day = ${TODAY} RETURNING status`,
        [req.params.studentId]);
      if (r) await logEvent(c, { student_id: Number(req.params.studentId), actor_type: 'staff',
        actor_id: req.user.staff_id, event: 'attendance_cleared', detail: { was: r.status } });
      return r?.status || null;
    });
    res.json({ ok: true, cleared });
  } catch (e) { fail(res, e); }
});

/* mark a whole list present in one press, leaving existing marks alone */
staff.post('/attendance/bulk', async (req, res) => {
  try {
    const ids = (Array.isArray(req.body?.student_ids) ? req.body.student_ids : [])
      .map(toId).filter(Boolean).slice(0, 500);
    const status = STATUSES.includes(req.body?.status) ? req.body.status : 'present';
    if (!ids.length) return bad(res, 'missing');
    const { rowCount } = await q(
      `INSERT INTO attendance (student_id, day, status, marked_by)
       SELECT s.id, ${TODAY}, $2::attendance_status, $3::int
         FROM students s WHERE s.id = ANY($1::int[]) AND s.active
       ON CONFLICT (student_id, day) DO NOTHING`, [ids, status, req.user.staff_id]);
    res.json({ ok: true, marked: rowCount });
  } catch (e) { fail(res, e); }
});

/* ====================== day-level point override ====================== */

staff.post('/override', only('gate', 'admin'), async (req, res) => {
  try {
    const studentId = toId(req.body?.student_id), pointId = toId(req.body?.point_id);
    if (!studentId) return bad(res, 'missing');
    await tx(async c => {
      if (!pointId) {
        await c.query(`DELETE FROM point_overrides WHERE student_id = $1::int AND day = ${TODAY}`, [studentId]);
      } else {
        await c.query(
          `INSERT INTO point_overrides (student_id, day, point_id, reason, set_by)
           VALUES ($1::int, ${TODAY}, $2::int, $3, $4::int)
           ON CONFLICT (student_id, day) DO UPDATE
             SET point_id = EXCLUDED.point_id, reason = EXCLUDED.reason,
                 set_by = EXCLUDED.set_by, set_at = now()`,
          [studentId, pointId, str(req.body?.reason).slice(0, 300) || null, req.user.staff_id]);
      }
      await logEvent(c, { student_id: studentId, actor_type: 'staff', actor_id: req.user.staff_id,
        event: pointId ? 'point_override' : 'point_override_cleared', detail: { point_id: pointId } });
    });
    res.json({ ok: true, cleared: !pointId });
  } catch (e) { fail(res, e); }
});

/* ====================== lookup ====================== */
/* The gate's safety net: who may collect this child, and nobody else. */

/* every family's guardians and phone numbers: gate and admin only (school decision, Dec 2026) */
staff.get('/lookup', only('gate', 'admin'), async (req, res) => {
  try {
    const term = str(req.query.q).slice(0, 80);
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
         LEFT JOIN guardian_students gs ON gs.student_id = s.id AND ${ACTIVE_LINK()}
         LEFT JOIN guardians g ON g.id = gs.guardian_id AND g.active
        WHERE s.active AND s.full_name ILIKE '%' || $1 || '%'
        GROUP BY s.id, c.code, p.name, a.status, d.kind
        ORDER BY s.full_name LIMIT 25`, [term]);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

/* gate-raised request, for a parent with no phone — the reason is recorded */
staff.post('/manual', only('gate', 'admin'), async (req, res) => {
  try {
    const studentId = toId(req.body?.student_id), guardianId = toId(req.body?.guardian_id);
    const reason = str(req.body?.reason).slice(0, 300);
    if (!studentId || !guardianId) return bad(res, 'missing');
    if (reason.length < 3) return bad(res, 'reason_required');

    await tx(async c => {
      if (!(await isAuthorised(c, guardianId, studentId))) refuse(403, 'not_authorized_for_student');
      await createPickupRequest(c, {
        guardianId, studentIds: [studentId], verified: true, distance: null,
        actor: { type: 'staff', id: req.user.staff_id }, reason
      });
    });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});
