/*
 * Decisions the school made in December 2026, each held by a test:
 *   · searching every student (and every family's phone numbers) is for the
 *     gate and admin only
 *   · a forgotten PIN is reset properly: old PIN dead, every phone signed out
 *   · the daily record is kept two school years, then deleted nightly
 */
import bcrypt from 'bcryptjs';

export default async function ({ sql, actor, ok, head }) {
  const h = await bcrypt.hash('secret123', 10);
  await sql.query(`INSERT INTO staff (username, full_name, role, password_hash, points) VALUES
    ('admin','مدير','admin',$1,'{}'), ('gate','بوابة','gate',$1,'{}'), ('sup','مشرفة','floor',$1,'{2}')`, [h]);
  const A = actor(), G = actor(), F = actor();
  for (const [who, u] of [[A, 'admin'], [G, 'gate'], [F, 'sup']])
    await who('/api/staff/login', { method: 'POST', body: { username: u, password: 'secret123' } });

  const cls = (await A('/api/admin/classes', { method: 'POST', body: { code: 'G5-q' } })).data;
  const kid = (await A('/api/admin/students', { method: 'POST', body: { full_name: 'يوسف عمر حسن', class_id: cls.id, point_id: 2 } })).data;
  const g = (await A('/api/admin/guardians', { method: 'POST', body: { full_name: 'عمر حسن علي', phone: '01055556666' } })).data;
  await A(`/api/admin/guardians/${g.id}/link`, { method: 'POST', body: { student_id: kid.id, relationship: 'الأب' } });

  head('searching all students');
  ok((await F('/api/staff/lookup?q=' + encodeURIComponent('يوسف'))).status === 403, 'a point supervisor cannot search every family');
  ok((await G('/api/staff/lookup?q=' + encodeURIComponent('يوسف'))).data?.length === 1, 'the gate can');
  ok((await A('/api/staff/lookup?q=' + encodeURIComponent('يوسف'))).data?.length === 1, 'and the admin');

  head('forgotten PIN');
  const tok = (await A(`/api/admin/guardians/${g.id}/token`, { method: 'POST' })).data.link.slice(3);
  const P1 = actor(), P2 = actor();
  await P1('/api/parent/register/complete', { method: 'POST', body: { token: tok, pin: '1234' } });
  await P2('/api/parent/login', { method: 'POST', body: { phone: '01055556666', pin: '1234' } });
  ok((await P1('/api/parent/me')).status === 200 && (await P2('/api/parent/me')).status === 200, 'signed in on two phones');
  const P3 = actor();
  for (let i = 0; i < 5; i++) await P3('/api/parent/login', { method: 'POST', body: { phone: '01055556666', pin: '0000' } });
  const locked = (await A('/api/admin/guardians?q=01055556666')).data[0];
  ok(locked.locked_until && new Date(locked.locked_until) > new Date(), 'five wrong PINs lock the account');

  const r = await A(`/api/admin/guardians/${g.id}/reset`, { method: 'POST' });
  ok(r.status === 200 && r.data.link?.startsWith('/r/') && r.data.hours > 0, 'reset issues a new one-time link', JSON.stringify(r.data));
  ok((await P1('/api/parent/me')).status === 401 && (await P2('/api/parent/me')).status === 401, 'both phones are signed out at once');
  ok((await actor()('/api/parent/login', { method: 'POST', body: { phone: '01055556666', pin: '1234' } })).status !== 200,
    'the old PIN no longer works');
  const after = (await A('/api/admin/guardians?q=01055556666')).data[0];
  ok(!after.registered && !after.locked_until, 'the lock is cleared and the account waits for a new PIN');
  const P4 = actor();
  ok((await P4('/api/parent/register/complete', { method: 'POST', body: { token: r.data.link.slice(3), pin: '5678' } })).status === 200,
    'the new link sets a new PIN');
  ok((await P4('/api/parent/me')).data?.children?.length === 1, 'and the children are still linked');
  ok((await A('/api/admin/guardians/999999/reset', { method: 'POST' })).status === 404, 'resetting someone who does not exist is a 404');

  head('keeping two school years');
  const s = (await A('/api/admin/settings')).data;
  ok(s.history_days === '730', 'the default is 730 days', s.history_days);
  for (const bad of ['30', '364', 'abc', '-1', '99999'])
    ok((await A('/api/admin/settings', { method: 'PUT', body: { history_days: bad } })).status === 400, `history_days=${bad} refused`);
  ok((await A('/api/admin/settings', { method: 'PUT', body: { history_days: '0' } })).status === 200, '0 (keep everything) accepted');
  ok((await A('/api/admin/settings', { method: 'PUT', body: { stale_minutes: 'ten' } })).status === 400, 'a non-number for minutes is refused');
  await A('/api/admin/settings', { method: 'PUT', body: { history_days: '730' } });

  /* three days on record: 3 years ago, 1 year ago, today */
  for (const age of [1095, 365, 0]) {
    await sql.query(`INSERT INTO attendance (student_id, day, status) VALUES ($1, cairo_today() - $2::int, 'present')`, [kid.id, age]);
    await sql.query(`INSERT INTO events (student_id, day, actor_type, event) VALUES ($1, cairo_today() - $2::int, 'staff', 'test')`, [kid.id, age]);
    const { rows: [pr] } = await sql.query(
      `INSERT INTO pickup_requests (number, day, guardian_id, closed_at) VALUES (1, cairo_today() - $1::int, $2, now()) RETURNING id`, [age, g.id]);
    await sql.query(`INSERT INTO pickup_students (request_id, student_id, status) VALUES ($1, $2, 'handed')`, [pr.id, kid.id]);
    await sql.query(`INSERT INTO departures (student_id, day, kind, guardian_id, request_id) VALUES ($1, cairo_today() - $2::int, 'guardian', $3, $4)
                     ON CONFLICT DO NOTHING`, [kid.id, age, g.id, pr.id]);
  }
  const { pruneHistory } = await import('../../src/rules.js');
  const client = { query: (t, p) => sql.query(t, p) };
  const n = await pruneHistory(client, '730');
  ok(n.attendance === 1 && n.pickup_requests === 1 && n.departures === 1, 'only the day three years ago is removed', JSON.stringify(n));
  const left = async t => (await sql.query(`SELECT count(*)::int n FROM ${t} WHERE student_id = $1`, [kid.id])).rows[0].n;
  ok(await left('attendance') === 2 && await left('departures') === 2, 'last year and today remain');
  ok(await left('pickup_students') === 2, 'the removed request took its children rows with it');
  ok((await sql.query('SELECT count(*)::int n FROM students WHERE id = $1', [kid.id])).rows[0].n === 1, 'the student is untouched');
  ok((await sql.query('SELECT count(*)::int n FROM guardian_students WHERE student_id = $1', [kid.id])).rows[0].n === 1, 'and so is who may collect them');
  ok((await pruneHistory(client, '30')).attendance === 0, 'a period under a year is treated as a year — last year survives');
  ok(await pruneHistory(client, '0') === null, '0 keeps everything');
}
