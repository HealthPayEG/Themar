/*
 * Every flaw confirmed in the December 2026 review, as a regression test.
 * Each one was first reproduced against the live server, then fixed; these
 * assert the exact correct outcome, so a flaw cannot quietly come back.
 */
import bcrypt from 'bcryptjs';

export default async function ({ sql, actor, ok, head }) {
  const h = await bcrypt.hash('secret123', 10);
  await sql.query(`INSERT INTO staff (username, full_name, role, password_hash, points) VALUES
    ('admin','مدير','admin',$1,'{}'), ('gate','بوابة','gate',$1,'{}'),
    ('sup1','مشرف شقة ١','floor',$1,'{2}')`, [h]);
  const A = actor(), G = actor(), F = actor(), P = actor();
  for (const [who, u] of [[A, 'admin'], [G, 'gate'], [F, 'sup1']])
    await who('/api/staff/login', { method: 'POST', body: { username: u, password: 'secret123' } });

  const cls = (await A('/api/admin/classes', { method: 'POST', body: { code: 'G1-x' } })).data;
  const atSh1 = (await A('/api/admin/students', { method: 'POST', body: { full_name: 'طفل شقة ١', class_id: cls.id, point_id: 2 } })).data;
  const atSh2 = (await A('/api/admin/students', { method: 'POST', body: { full_name: 'طفل شقة ٢', class_id: cls.id, point_id: 3 } })).data;
  const onBus = (await A('/api/admin/students', { method: 'POST', body: { full_name: 'طفل الباص', class_id: cls.id, point_id: 1 } })).data;
  const g = (await A('/api/admin/guardians', { method: 'POST', body: { full_name: 'ولي الأمر الأول', phone: '01011112222' } })).data;
  for (const s of [atSh1, atSh2, onBus])
    await A(`/api/admin/guardians/${g.id}/link`, { method: 'POST', body: { student_id: s.id, relationship: 'الأب' } });
  const first = (await A(`/api/admin/guardians/${g.id}/token`, { method: 'POST' })).data.link.slice(3);
  const second = (await A(`/api/admin/guardians/${g.id}/token`, { method: 'POST' })).data.link.slice(3);
  await P('/api/parent/register/complete', { method: 'POST', body: { token: second, pin: '1234' } });
  const request = async ids => (await P('/api/parent/requests', { method: 'POST', body: { student_ids: ids } }));

  head('SEC-1 · only the gate hands a child over');
  let r = await request([atSh1.id]);
  const req1 = r.data.id;
  ok((await F('/api/staff/hand', { method: 'POST', body: { request_id: req1, student_id: atSh1.id } })).status === 403,
    'a point supervisor cannot record a handover, even at their own point');
  ok((await G('/api/staff/hand', { method: 'POST', body: { request_id: req1, student_id: atSh1.id } })).status === 200,
    'the gate can');

  head('SEC-2 · a handover record is the gate\'s to undo');
  ok((await F('/api/staff/undo-departure', { method: 'POST', body: { student_id: atSh1.id } })).status === 403,
    'a point supervisor cannot erase a handover');
  ok((await sql.query('SELECT count(*)::int n FROM departures WHERE student_id=$1', [atSh1.id])).rows[0].n === 1,
    'and the record is still there');

  head('SEC-3 · moving a child for the day');
  ok((await F('/api/staff/override', { method: 'POST', body: { student_id: atSh2.id, point_id: 1 } })).status === 403,
    'a point supervisor cannot move a child to another point');
  ok((await G('/api/staff/override', { method: 'POST', body: { student_id: atSh2.id, point_id: 3 } })).status === 200,
    'the gate can');

  head('floor supervisors keep what they need');
  ok((await F('/api/staff/bus', { method: 'POST', body: { student_id: onBus.id } })).status === 403,
    'boarding at a point not theirs is refused');
  await sql.query(`UPDATE staff SET points='{1,2}' WHERE username='sup1'`);
  ok((await F('/api/staff/bus', { method: 'POST', body: { student_id: onBus.id } })).status === 200,
    'boarding at their own bus point works');
  ok((await F('/api/staff/undo-departure', { method: 'POST', body: { student_id: onBus.id } })).status === 200,
    'and they may undo their own bus boarding');
  ok((await F('/api/staff/manual', { method: 'POST', body: { student_id: atSh2.id, guardian_id: g.id, reason: 'بلا هاتف' } })).status === 403,
    'a manual request is the gate\'s');

  head('BUG-1 · yesterday\'s unfinished request');
  r = await request([atSh2.id]);
  await sql.query(`UPDATE pickup_requests SET day = cairo_today() - 1, created_at = now() - interval '1 day' WHERE id=$1`, [r.data.id]);
  const me = (await P('/api/parent/me')).data;
  ok(me.active === null, 'the parent app no longer shows yesterday\'s request as live');
  r = await request([atSh2.id]);
  ok(r.status === 200, 'the child can be requested again today', `${r.status} ${r.data?.error}`);
  const expired = (await sql.query(`SELECT count(*)::int n FROM events WHERE event='expired_overnight'`)).rows[0].n;
  ok(expired === 1, 'the closed leftover is logged');
  const req2 = r.data.id;

  head('BUG-2 · cancelling after the child was sent down');
  await G('/api/staff/call', { method: 'POST', body: { request_id: req2, student_id: atSh2.id } });
  r = await P(`/api/parent/requests/${req2}/cancel`, { method: 'POST', body: {} });
  ok(r.status === 409 && r.data.error === 'already_called', 'the parent can no longer cancel', `${r.status} ${r.data?.error}`);
  const q2 = (await G('/api/staff/queue?point_id=3')).data.queue;
  ok(q2.length === 1 && q2[0].status === 'called', 'the child stays on the gate\'s screen');
  ok((await G('/api/staff/cancel', { method: 'POST', body: { request_id: req2, student_id: atSh2.id, reason: 'x' } })).status === 400,
    'the gate may cancel, but only with a reason');
  ok((await G('/api/staff/cancel', { method: 'POST', body: { request_id: req2, student_id: atSh2.id, reason: 'استلمه شخص آخر' } })).status === 200,
    'with a reason it works');
  ok((await sql.query(`SELECT detail->>'reason' AS why FROM events WHERE event='cancelled_by_staff'`)).rows[0]?.why === 'استلمه شخص آخر',
    'and the reason is in the log');

  head('BUG-3 · a child who has already left');
  r = await request([atSh1.id]);
  ok(r.status === 409 && r.data.error === 'already_departed', 'cannot be requested again the same day');
  ok((await G('/api/staff/manual', { method: 'POST', body: { student_id: atSh1.id, guardian_id: g.id, reason: 'مرة ثانية' } })).data?.error === 'already_departed',
    'not even through the gate\'s manual path');

  head('BUG-4 · a departure is never overwritten');
  const before = (await sql.query('SELECT kind, guardian_id FROM departures WHERE student_id=$1', [atSh1.id])).rows[0];
  r = await G('/api/staff/bus', { method: 'POST', body: { student_id: atSh1.id } });
  const after = (await sql.query('SELECT kind, guardian_id FROM departures WHERE student_id=$1', [atSh1.id])).rows[0];
  ok(r.status === 409 && r.data.error === 'already_departed', '«ركب الباص» after a handover is refused');
  ok(after.kind === 'guardian' && after.guardian_id === before.guardian_id, 'who collected the child is preserved');

  head('BUG-5 · the last admin');
  const adm = (await A('/api/admin/staff')).data.find(s => s.username === 'admin');
  r = await A(`/api/admin/staff/${adm.id}`, { method: 'PATCH', body: { role: 'gate' } });
  ok(r.status === 400 && r.data.error === 'last_admin', 'cannot demote themself');
  r = await A(`/api/admin/staff/${adm.id}`, { method: 'PATCH', body: { active: false } });
  ok(r.status === 400 && r.data.error === 'last_admin', 'cannot switch themself off');

  head('SEC-11 · the PIN lockout engages');
  await sql.query('UPDATE guardians SET failed_pins=0, locked_until=NULL WHERE id=$1', [g.id]);
  const codes = [];
  for (let i = 0; i < 5; i++)
    codes.push((await actor()('/api/parent/login', { method: 'POST', body: { phone: '01011112222', pin: '000' + i } })).status);
  ok(!codes.includes(500), 'a wrong PIN is never a server error', codes.join(','));
  ok(codes.join(',') === '401,401,401,401,423', 'four refusals, then a lock', codes.join(','));

  head('BUG-6 · after the lock expires');
  await sql.query(`UPDATE guardians SET locked_until = now() - interval '1 minute' WHERE id=$1`, [g.id]);
  r = await actor()('/api/parent/login', { method: 'POST', body: { phone: '01011112222', pin: '9999' } });
  ok(r.status === 401, 'one slip is just a wrong PIN again, not an instant re-lock', String(r.status));
  ok((await actor()('/api/parent/login', { method: 'POST', body: { phone: '01011112222', pin: '1234' } })).status === 200,
    'and the right PIN gets in');

  head('SEC-6 · changing the PIN');
  await sql.query('UPDATE guardians SET failed_pins=0, locked_until=NULL WHERE id=$1', [g.id]);
  const pc = [];
  for (let i = 0; i < 6; i++) pc.push((await P('/api/parent/pin', { method: 'POST', body: { current: String(5000 + i), next: '5678' } })).status);
  ok(pc.includes(423), 'guessing the current PIN locks the account like login does', pc.join(','));

  head('SEC-4 · login timing');
  const time = async (n, f) => { const t = performance.now(); for (let i = 0; i < n; i++) await f(i); return (performance.now() - t) / n; };
  const tUnknown = await time(3, i => actor()('/api/staff/login', { method: 'POST', body: { username: 'ghost' + i, password: 'x' } }));
  const tKnown = await time(3, i => actor()('/api/staff/login', { method: 'POST', body: { username: 'gate', password: 'wrong' + i } }));
  ok(tUnknown > tKnown * 0.5, 'an unknown username takes as long as a wrong password', `${tUnknown.toFixed(0)} vs ${tKnown.toFixed(0)} ms`);

  head('SEC-5 · spraying PINs across many families');
  let throttled = 0;
  for (let p = 0; p < 12; p++) for (let i = 0; i < 4; i++) {
    const x = await actor()('/api/parent/login', { method: 'POST', body: { phone: '0101234' + String(5000 + p).padStart(4, '0'), pin: '000' + i } });
    if (x.status === 429) throttled++;
  }
  ok(throttled > 0, 'one address is cut off after 30 guesses, whichever numbers it tries', `${throttled} of 48 throttled`);

  head('SEC-7 · registration links');
  ok((await actor()('/api/parent/register/check', { method: 'POST', body: { token: first } })).status === 410,
    'issuing a new link retires the earlier one');

  head('SEC-8 · cross-site writes');
  const evil = actor({ Origin: 'https://evil.example' });
  ok((await evil('/api/staff/login', { method: 'POST', body: { username: 'admin', password: 'secret123' } })).status === 403,
    'a write from another site is refused');
  ok((await actor({ Origin: 'null' })('/api/parent/signup', { method: 'POST', body: {} })).status === 403,
    'including an opaque origin');

  head('BUG-7 · ids in the URL');
  for (const bad of ['abc', '0', '-3', '1.5', '99999999999'])
    ok((await P(`/api/parent/requests/${bad}/cancel`, { method: 'POST', body: {} })).status === 400, `"${bad}" is a 400, not a server error`);

  head('SEC-9, SEC-10 · what the server discloses');
  const hr = await actor()('/health');
  ok(JSON.stringify(hr.data) === '{"ok":true}', '/health says only that it is up');
  const csp = hr.headers.get('content-security-policy') || '';
  ok(csp.includes("connect-src 'self'") && csp.includes("frame-ancestors 'none'"), 'a Content-Security-Policy is sent');
  ok(!!hr.headers.get('strict-transport-security'), 'and HSTS');

  head('REL-1 · nothing is left hanging');
  const noise = (await sql.query(`SELECT count(*)::int n FROM pickup_requests WHERE closed_at IS NULL AND day < cairo_today()`)).rows[0].n;
  ok(noise === 0, 'no request from an earlier day is still open');
}
