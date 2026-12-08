import express from 'express';
import { q, tx, logEvent } from './db.js';
import { requireStaff } from './auth.js';

export const requests = express.Router();
requests.use(requireStaff('admin'));

const bad = (res, m) => res.status(400).json({ error: m });
const fail = (res, e) => { console.error(e); res.status(500).json({ error: 'server_error' }); };

/*
 * A parent can create an account for themselves, but it is linked to no child
 * until someone here approves it. Approval is where the academy asserts the
 * relationship — the form is only a claim.
 */

requests.get('/', async (req, res) => {
  try {
    const status = ['pending', 'approved', 'rejected'].includes(req.query.status)
      ? req.query.status : 'pending';
    const { rows } = await q(
      `SELECT r.id, r.status, r.children, r.reject_reason, r.created_at, r.reviewed_at,
              g.id AS guardian_id, g.full_name, g.phone, g.active,
              st.full_name AS reviewed_by,
              (SELECT count(*) FROM guardian_students gs
                WHERE gs.guardian_id=g.id AND gs.status='active') AS linked
         FROM registration_requests r
         JOIN guardians g ON g.id = r.guardian_id
         LEFT JOIN staff st ON st.id = r.reviewed_by
        WHERE r.status = $1::reg_status
        ORDER BY r.created_at DESC LIMIT 200`, [status]);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

requests.get('/counts', async (req, res) => {
  try {
    const { rows } = await q(
      `SELECT status, count(*) FROM registration_requests GROUP BY status`);
    res.json(Object.fromEntries(rows.map(r => [r.status, Number(r.count)])));
  } catch (e) { fail(res, e); }
});

/* candidate students for matching a claimed child: same class, name similar */
requests.get('/candidates', async (req, res) => {
  try {
    const classId = Number(req.query.class_id) || null;
    const name = String(req.query.name || '').trim();
    const { rows } = await q(
      `SELECT s.id, s.full_name, c.code AS class_code,
              (SELECT count(*) FROM guardian_students gs
                WHERE gs.student_id=s.id AND gs.status='active') AS guardians
         FROM students s JOIN classes c ON c.id=s.class_id
        WHERE s.active AND ($1::int IS NULL OR s.class_id=$1)
        ORDER BY (CASE WHEN $2 <> '' AND s.full_name ILIKE '%'||$2||'%' THEN 0 ELSE 1 END),
                 s.full_name LIMIT 60`, [classId, name]);
    res.json(rows);
  } catch (e) { fail(res, e); }
});

requests.post('/:id/approve', async (req, res) => {
  try {
    const links = (Array.isArray(req.body?.links) ? req.body.links : [])
      .map(l => ({
        student_id: Number(l?.student_id) || null,
        relationship: String(l?.relationship || '').trim(),
        role: l?.role === 'authorized' ? 'authorized' : 'primary'
      }))
      .filter(l => l.student_id && l.relationship);
    if (!links.length) return bad(res, 'links_required');

    const { rows: reqRow } = await q(
      `SELECT * FROM registration_requests WHERE id=$1 AND status='pending'`, [req.params.id]);
    if (!reqRow[0]) return res.status(409).json({ error: 'not_pending' });
    const gid = reqRow[0].guardian_id;

    const { rows: ok } = await q(
      'SELECT id FROM students WHERE active AND id = ANY($1::int[])', [links.map(l => l.student_id)]);
    if (ok.length !== new Set(links.map(l => l.student_id)).size)
      return bad(res, 'bad_student');

    await tx(async c => {
      for (const l of links) {
        await c.query(
          `INSERT INTO guardian_students (guardian_id,student_id,relationship,role,status,approved_by,approved_at)
           VALUES ($1,$2,$3,$4,'active',$5,now())
           ON CONFLICT (guardian_id,student_id) DO UPDATE
             SET status='active', relationship=EXCLUDED.relationship, role=EXCLUDED.role,
                 approved_by=EXCLUDED.approved_by, approved_at=now(), revoked_at=NULL`,
          [gid, l.student_id, l.relationship, l.role, req.user.staff_id]);
        await logEvent(c, { student_id: l.student_id, actor_type: 'staff', actor_id: req.user.staff_id,
          event: 'link_created', detail: { guardian_id: gid, via: 'self_signup' } });
      }
      await c.query(
        `UPDATE registration_requests SET status='approved', reviewed_by=$2, reviewed_at=now(),
         reject_reason=NULL WHERE id=$1`, [req.params.id, req.user.staff_id]);
    });
    res.json({ ok: true, linked: links.length });
  } catch (e) { fail(res, e); }
});

requests.post('/:id/reject', async (req, res) => {
  try {
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) return bad(res, 'reason_required');
    const { rows } = await q(
      `UPDATE registration_requests SET status='rejected', reject_reason=$2,
         reviewed_by=$3, reviewed_at=now()
       WHERE id=$1 AND status='pending' RETURNING guardian_id`,
      [req.params.id, reason, req.user.staff_id]);
    if (!rows[0]) return res.status(409).json({ error: 'not_pending' });
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* remove the account entirely — for junk submissions */
requests.delete('/:id', async (req, res) => {
  try {
    const { rows } = await q(
      `SELECT r.guardian_id, g.self_registered,
              (SELECT count(*) FROM guardian_students gs WHERE gs.guardian_id=r.guardian_id) AS links,
              (SELECT count(*) FROM pickup_requests pr WHERE pr.guardian_id=r.guardian_id) AS pickups
         FROM registration_requests r JOIN guardians g ON g.id=r.guardian_id
        WHERE r.id=$1`, [req.params.id]);
    const row = rows[0];
    if (!row) return res.status(404).json({ error: 'not_found' });
    if (!row.self_registered) return bad(res, 'not_self_registered');
    if (Number(row.links) > 0 || Number(row.pickups) > 0) return bad(res, 'guardian_in_use');

    await q('DELETE FROM guardians WHERE id=$1', [row.guardian_id]);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});
