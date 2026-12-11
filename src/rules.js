/*
 * The school's rules, written once.
 *
 * Every router used to carry its own copy of phone normalisation, request
 * numbering, the "active, unexpired link" test and the departure write. A fix
 * made to one copy missed the other, so they live here now and the routers
 * call them.
 */
import { logEvent } from './db.js';

export const TODAY = 'cairo_today()';

/* ---------- input ---------- */

export const str = v => String(v ?? '').trim();

/* null, undefined and '' mean "not given". Number() would turn them into 0,
   and 0 as a foreign key points at nothing. */
export const int = v => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
};

/* ids are serial, so anything below 1 is "none" */
export const toId = v => { const n = int(v); return n !== null && n > 0 ? n : null; };

/* Egyptian mobile: 11 digits starting 010, 011, 012 or 015. Accepts +20 / 0020. */
export function normPhone(p) {
  const d = String(p ?? '').replace(/\D/g, '').replace(/^(00)?20(?=1)/, '0');
  return /^01[0125]\d{8}$/.test(d) ? d : null;
}

export const validPin = p => /^\d{4}$/.test(String(p ?? ''));

/* ---------- errors ---------- */

/* thrown by a rule, turned into a status + code by fail() */
export class Refusal extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
export const refuse = (status, code) => { throw new Refusal(status, code); };

export const bad = (res, code) => res.status(400).json({ error: code });

export function fail(res, e) {
  if (e instanceof Refusal) return res.status(e.status).json({ error: e.code });
  if (e?.code === '23505') return res.status(409).json({ error: 'conflict' });
  /* a class or point id that does not exist: the client's mistake, not ours */
  if (e?.code === '23503') return res.status(400).json({ error: 'bad_reference' });
  console.error(e);
  if (!res.headersSent) res.status(500).json({ error: 'server_error' });
}

/* :id and friends must be positive integers. Without this a URL like
   /requests/abc/cancel reached PostgreSQL and came back as a server error. */
export function idParams(router, ...names) {
  for (const name of names)
    router.param(name, (req, res, next, v) =>
      /^[1-9]\d{0,9}$/.test(v) ? next() : res.status(400).json({ error: 'bad_id' }));
}

/* ---------- who may collect whom ---------- */

/* a link counts only while active and not past its expiry date */
export const ACTIVE_LINK = (a = 'gs') =>
  `${a}.status = 'active' AND (${a}.expires_on IS NULL OR ${a}.expires_on >= ${TODAY})`;

export async function isAuthorised(c, guardianId, studentId) {
  const { rows } = await c.query(
    `SELECT 1 FROM guardian_students gs
      WHERE gs.guardian_id = $1::int AND gs.student_id = $2::int AND ${ACTIVE_LINK()}`,
    [guardianId, studentId]);
  return rows.length > 0;
}

/* create or restore a guardian ↔ student link — the academy's act, always logged.
   role 'authorized' is someone the family trusts to collect (a friend's
   parent, a driver); expiresOn, if given, ends that permission after the day. */
export async function linkGuardian(c, { guardianId, studentId, relationship, role = 'primary',
                                        expiresOn = null, staffId, via }) {
  const r = role === 'authorized' ? 'authorized' : 'primary';
  await c.query(
    `INSERT INTO guardian_students (guardian_id, student_id, relationship, role, expires_on,
                                    status, approved_by, approved_at)
     VALUES ($1::int, $2::int, $3::text, $4::link_role, $5::date, 'active', $6::int, now())
     ON CONFLICT (guardian_id, student_id) DO UPDATE
       SET status = 'active', relationship = EXCLUDED.relationship, role = EXCLUDED.role,
           expires_on = EXCLUDED.expires_on,
           approved_by = EXCLUDED.approved_by, approved_at = now(), revoked_at = NULL`,
    [guardianId, studentId, relationship, r, r === 'authorized' ? expiresOn : null, staffId]);
  await logEvent(c, { student_id: studentId, actor_type: 'staff', actor_id: staffId,
    event: 'link_created', detail: { guardian_id: guardianId, role: r, expires_on: expiresOn, via: via || 'admin' } });
}

/* 'YYYY-MM-DD' that is a real calendar day, or null */
export function isoDay(v) {
  const t = String(v ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  const d = new Date(t + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === t ? t : null;
}
export const cairoToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });

/* ---------- pickup requests ---------- */

/*
 * A request left open at the end of a day — parent pressed «أنا وصلت» and
 * never came, or a sibling was never handed over — used to stay open for
 * ever. The one-open-request-per-child index then refused every request for
 * that child on every later day. Anything from an earlier day is closed here.
 */
export async function expireStaleRequests(c) {
  const { rows } = await c.query(
    `UPDATE pickup_students ps SET status = 'cancelled'
       FROM pickup_requests r
      WHERE r.id = ps.request_id AND r.day < ${TODAY}
        AND ps.status IN ('waiting', 'called')
      RETURNING ps.request_id, ps.student_id`);
  if (rows.length) {
    await c.query(
      `UPDATE pickup_requests SET closed_at = now()
        WHERE closed_at IS NULL AND day < ${TODAY}`);
    for (const r of rows)
      await logEvent(c, { request_id: r.request_id, student_id: r.student_id,
        actor_type: 'system', event: 'expired_overnight' });
  }
  return rows.length;
}

/* which of these children have already left today */
export async function departedToday(c, studentIds) {
  if (!studentIds.length) return [];
  const { rows } = await c.query(
    `SELECT d.student_id, d.kind, s.full_name FROM departures d
       JOIN students s ON s.id = d.student_id
      WHERE d.day = ${TODAY} AND d.student_id = ANY($1::int[])`, [studentIds]);
  return rows;
}

/* create a pickup request — used by parents and by the gate's manual path */
export async function createPickupRequest(c, { guardianId, studentIds, verified, distance, actor, reason }) {
  await expireStaleRequests(c);

  const gone = await departedToday(c, studentIds);
  if (gone.length) refuse(409, 'already_departed');

  await c.query("SELECT pg_advisory_xact_lock(hashtext('themar_request_number'))");
  const { rows: [n] } = await c.query(
    `SELECT COALESCE(MAX(number), 0) + 1 AS next FROM pickup_requests WHERE day = ${TODAY}`);
  const { rows: [r] } = await c.query(
    `INSERT INTO pickup_requests (number, guardian_id, location_verified, distance_m)
     VALUES ($1::int, $2::int, $3::boolean, $4::int) RETURNING id, number`,
    [n.next, guardianId, !!verified, distance ?? null]);

  for (const id of studentIds) {
    try {
      await c.query(
        `INSERT INTO pickup_students (request_id, student_id) VALUES ($1::int, $2::int)`, [r.id, id]);
    } catch (e) {
      if (e.code === '23505') refuse(409, 'already_active');
      throw e;
    }
    await logEvent(c, { request_id: r.id, student_id: id, actor_type: actor.type, actor_id: actor.id,
      event: actor.type === 'staff' ? 'manual_request' : 'requested',
      detail: reason ? { reason } : { verified: !!verified, distance_m: distance ?? null } });
  }
  return r;
}

/* close a request once nobody in it is still waiting or on the way */
export async function closeIfDone(c, requestId) {
  await c.query(
    `UPDATE pickup_requests SET closed_at = now()
      WHERE id = $1::int AND closed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM pickup_students
                         WHERE request_id = $1::int AND status IN ('waiting', 'called'))`,
    [requestId]);
}

/* ---------- departures ---------- */

/*
 * A child leaves once a day. Recording a second departure used to overwrite
 * the first, so pressing «ركب الباص» after a handover erased who had
 * collected the child. A second departure is now refused; a real mistake is
 * undone first, which is logged.
 */
export async function recordDeparture(c, { studentId, kind, guardianId = null, requestId = null, staffId }) {
  const { rowCount } = await c.query(
    `INSERT INTO departures (student_id, day, kind, guardian_id, request_id, recorded_by)
     VALUES ($1::int, ${TODAY}, $2::departure_kind, $3::int, $4::int, $5::int)
     ON CONFLICT (student_id, day) DO NOTHING`,
    [studentId, kind, guardianId, requestId, staffId]);
  if (!rowCount) refuse(409, 'already_departed');
}

/* ---------- settings ---------- */

export async function readSettings(c) {
  const { rows } = await c.query('SELECT key, value FROM settings');
  return Object.fromEntries(rows.map(r => [r.key, r.value]));
}

/* ---------- retention ---------- */

/* Daily records older than the kept period are deleted, oldest first. The
   people and their links are not touched — only what happened on each day.
   Keeping at least a year is enforced here, so a typo in settings cannot
   wipe the current year. */
export const HISTORY_MIN_DAYS = 365;
export async function pruneHistory(c, days) {
  const d = Number(days);
  if (!Number.isInteger(d) || d <= 0) return null;            /* 0 / empty: keep everything */
  const keep = Math.max(d, HISTORY_MIN_DAYS);
  const cutoff = `${TODAY} - $1::int`;
  const out = {};
  for (const [name, sql] of [
    ['departures',      `DELETE FROM departures      WHERE day < ${cutoff}`],
    ['pickup_requests', `DELETE FROM pickup_requests WHERE day < ${cutoff}`],   /* their children rows cascade */
    ['attendance',      `DELETE FROM attendance      WHERE day < ${cutoff}`],
    ['point_overrides', `DELETE FROM point_overrides WHERE day < ${cutoff}`],
    ['events',          `DELETE FROM events          WHERE day < ${cutoff}`],
    ['tokens',          `DELETE FROM registration_tokens WHERE expires_at < now() - make_interval(days => $1::int)`]
  ]) out[name] = (await c.query(sql, [keep])).rowCount;
  return out;
}
