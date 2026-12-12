/*
 * Decisions the school made in December 2026, each held by a test:
 *   · searching every student (and every family's phone numbers) is for the
 *     gate and admin only
 *   · a forgotten PIN is reset properly: old PIN dead, every phone signed out
 *   · the daily record is kept two school years, then deleted nightly
 *   · a password an admin sets is temporary: changed at first login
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

  head('temporary passwords from the admin');
  const made = await A('/api/admin/staff', { method: 'POST', body: { username: 'mona', full_name: 'منى سعيد', role: 'floor', password: 'temp123', points: [2] } });
  ok(made.status === 200 && made.data.must_change_password === true, 'a new account starts with a temporary password');
  const M1 = actor(), M2 = actor();
  const li = await M1('/api/staff/login', { method: 'POST', body: { username: 'mona', password: 'temp123' } });
  await M2('/api/staff/login', { method: 'POST', body: { username: 'mona', password: 'temp123' } });
  ok(li.status === 200 && li.data.must_change_password === true, 'login says the password must be changed');
  ok((await M1('/api/me')).data?.must_change_password === true, '/api/me says so too');
  for (const path of ['/api/staff/points', '/api/staff/queue?point_id=2', '/api/staff/classes'])
    ok((await M1(path)).status === 403 && (await M1(path)).data?.error === 'must_change_password', `${path} is closed until then`);
  const change = body => M1('/api/staff/password', { method: 'POST', body });
  ok((await change({ current: 'wrong', password: 'NewPass2026' })).data?.error === 'wrong_current_password', 'the temporary password must be given');
  ok((await change({ current: 'temp123', password: 'short' })).data?.error === 'weak_own_password', 'fewer than 8 characters refused');
  ok((await change({ current: 'temp123', password: 'temp123' })).data?.error === 'weak_own_password', 'keeping the temporary one is refused');
  ok((await change({ current: 'temp123', password: 'mona2026xx' })).data?.error === 'password_has_username', 'containing the username refused');
  ok((await change({ current: 'temp123', password: 'Garden-2026' })).status === 200, 'a good password is accepted');
  ok((await M1('/api/staff/points')).status === 200, 'and the system opens, in the same session');
  ok((await M2('/api/staff/points')).status === 401, 'other devices signed in with the temporary password are signed out');
  ok((await actor()('/api/staff/login', { method: 'POST', body: { username: 'mona', password: 'temp123' } })).status === 401, 'the temporary password no longer works');
  ok((await A('/api/admin/staff')).data.find(x => x.username === 'mona')?.must_change_password === false, 'the admin list shows it was changed');

  const mona = (await A('/api/admin/staff')).data.find(x => x.username === 'mona');
  await A(`/api/admin/staff/${mona.id}/password`, { method: 'POST', body: { password: 'reset99' } });
  ok((await M1('/api/staff/points')).status === 401, 'an admin reset signs her out everywhere');
  const M3 = actor();
  ok((await M3('/api/staff/login', { method: 'POST', body: { username: 'mona', password: 'reset99' } })).data?.must_change_password === true,
    'and the reset password is temporary again');
  ok((await A('/api/admin/staff/999999/password', { method: 'POST', body: { password: 'whatever1' } })).status === 404, 'resetting an unknown account is a 404');

  head('an admin whose password another admin resets');
  const boss = (await A('/api/admin/staff', { method: 'POST', body: { username: 'boss2', full_name: 'مدير ثان', role: 'admin', password: 'first111' } })).data;
  const B = actor();
  await B('/api/staff/login', { method: 'POST', body: { username: 'boss2', password: 'first111' } });
  await B('/api/staff/password', { method: 'POST', body: { current: 'first111', password: 'Boss-own-2026' } });
  ok((await B('/api/admin/stats')).status !== 403, 'with his own password the admin pages work');
  await A(`/api/admin/staff/${boss.id}/password`, { method: 'POST', body: { password: 'reset222' } });
  ok((await B('/api/admin/students')).status === 401, 'the reset signs him out');
  const B2 = actor();
  const li2 = await B2('/api/staff/login', { method: 'POST', body: { username: 'boss2', password: 'reset222' } });
  ok(li2.data?.must_change_password === true, 'the reset password is temporary for an admin too');
  ok((await B2('/api/admin/students')).data?.error === 'must_change_password', 'admin pages stay closed until he chooses his own');
  ok((await B2('/api/staff/password', { method: 'POST', body: { current: 'reset222', password: 'Boss-new-2026' } })).status === 200, 'he chooses a new one');
  ok((await B2('/api/admin/students')).status === 200, 'and the admin pages open');

  head('a mis-tapped attendance mark can be cleared');
  const att = () => sql.query(`SELECT status FROM attendance WHERE student_id = $1 AND day = cairo_today()`, [kid.id]).then(r => r.rows[0]?.status);
  await F('/api/staff/attendance', { method: 'POST', body: { student_id: kid.id, status: 'late' } });
  ok(await att() === 'late', 'marked late');
  const cl = await F(`/api/staff/attendance/${kid.id}`, { method: 'DELETE' });
  ok(cl.status === 200 && cl.data.cleared === 'late' && await att() === undefined, 'cleared back to «not marked»');
  ok((await F(`/api/staff/attendance/${kid.id}`, { method: 'DELETE' })).data?.cleared === null, 'clearing twice is harmless');
  ok((await F('/api/staff/attendance/abc', { method: 'DELETE' })).status === 400, 'a bad id is a 400');
  const { rows: [ev] } = await sql.query(`SELECT detail FROM events WHERE student_id = $1 AND event = 'attendance_cleared'`, [kid.id]);
  ok(ev?.detail?.was === 'late', 'the clearing is recorded with what it replaced');
}
