/*
 * Dismissal is a burst: dozens of parents press «أنا وصلت» within the same
 * minute, phones double-tap, two people act on the same child at once.
 * This suite runs against a real PostgreSQL server with the production pool
 * size, so transactions genuinely overlap.
 */
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

export const setup = { realPg: true, poolMax: 8 };

const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const all = ps => Promise.all(ps);
const count = (rs, st) => rs.filter(r => r.status === st).length;

export default async function ({ sql, actor, ok, head }) {
  const h = await bcrypt.hash('secret123', 10);
  await sql.query(`INSERT INTO staff (username, full_name, role, password_hash, points) VALUES
    ('admin','مدير','admin',$1,'{}'), ('gate1','بوابة ١','gate',$1,'{}'), ('gate2','بوابة ٢','gate',$1,'{}'),
    ('sup1','مشرفة ١','floor',$1,'{2}'), ('sup2','مشرفة ٢','floor',$1,'{3}')`, [h]);
  const login = async u => { const a = actor(); await a('/api/staff/login', { method: 'POST', body: { username: u, password: 'secret123' } }); return a; };
  const [G1, G2, S1, S2] = await all(['gate1', 'gate2', 'sup1', 'sup2'].map(login));

  /* 60 families, 1–2 children each, spread over the two parent points */
  const { rows: [cls] } = await sql.query(`INSERT INTO classes (code) VALUES ('G6-load') RETURNING id`);
  const families = [];
  for (let f = 0; f < 60; f++) {
    const { rows: [g] } = await sql.query(
      `INSERT INTO guardians (full_name, phone, pin_hash) VALUES ($1, $2, 'x') RETURNING id`,
      [`ولي أمر ${f}`, '010' + String(10000000 + f)]);
    const kids = [];
    for (let k = 0; k < (f % 3 === 0 ? 2 : 1); k++) {
      const { rows: [s] } = await sql.query(
        `INSERT INTO students (full_name, class_id, point_id) VALUES ($1, $2, $3) RETURNING id`,
        [`طالب ${f}-${k}`, cls.id, f % 2 ? 2 : 3]);
      await sql.query(`INSERT INTO guardian_students (guardian_id, student_id, relationship) VALUES ($1, $2, 'الأب')`, [g.id, s.id]);
      kids.push(s.id);
    }
    /* a signed-in phone for each family, without 60 logins from one address */
    const token = crypto.randomBytes(24).toString('base64url');
    await sql.query(`INSERT INTO sessions (guardian_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
      [g.id, sha(token)]);
    families.push({ id: g.id, kids, P: actor({ Cookie: 'sid=' + token }) });
  }

  head('60 parents press «أنا وصلت» at the same moment');
  const t0 = Date.now();
  const burst = await all(families.map(f =>
    f.P('/api/parent/requests', { method: 'POST', body: { student_ids: f.kids } })));
  const ms = Date.now() - t0;
  ok(count(burst, 200) === 60, 'all 60 accepted', JSON.stringify(burst.filter(r => r.status !== 200).map(r => [r.status, r.data])));
  ok(!burst.some(r => r.status >= 500), 'no server errors');
  const nums = burst.map(r => r.data?.number).filter(Boolean);
  ok(new Set(nums).size === 60, 'every request has its own number');
  ok(Math.min(...nums) === 1 && Math.max(...nums) === 60, 'numbered 1 to 60 with no gaps', `${Math.min(...nums)}..${Math.max(...nums)}`);
  ok(ms < 15000, `the whole burst answered in ${(ms / 1000).toFixed(1)} s`);

  head('a phone that taps five times');
  const twice = families[0];
  const taps = await all(Array.from({ length: 5 }, () =>
    twice.P('/api/parent/requests', { method: 'POST', body: { student_ids: twice.kids } })));
  ok(count(taps, 200) === 0 && !taps.some(r => r.status >= 500), 'a family with an open request gets no second one', taps.map(r => r.status).join(','));
  const fresh = families[1];
  await fresh.P(`/api/parent/requests/${burst[1].data.id}/cancel`, { method: 'POST' });
  const taps2 = await all(Array.from({ length: 5 }, () =>
    fresh.P('/api/parent/requests', { method: 'POST', body: { student_ids: fresh.kids } })));
  ok(count(taps2, 200) === 1, 'five taps at once make exactly one new request', taps2.map(r => r.status).join(','));
  const { rows: [open1] } = await sql.query(
    `SELECT count(*)::int n FROM pickup_students ps JOIN pickup_requests r ON r.id = ps.request_id
      WHERE ps.student_id = ANY($1) AND ps.status IN ('waiting','called')`, [fresh.kids]);
  ok(open1.n === fresh.kids.length, 'and each child is open exactly once');

  head('both supervisors call their whole queue at once');
  const q1 = (await S1('/api/staff/queue?point_id=2')).data.queue, q2 = (await S2('/api/staff/queue?point_id=3')).data.queue;
  const calls = await all([...q1.map(r => S1('/api/staff/call', { method: 'POST', body: { request_id: r.request_id, student_id: r.student_id } })),
                           ...q2.map(r => S2('/api/staff/call', { method: 'POST', body: { request_id: r.request_id, student_id: r.student_id } }))]);
  ok(calls.length > 60 && count(calls, 200) === calls.length, `all ${calls.length} calls recorded`, calls.filter(r => r.status !== 200).map(r => r.status).join(','));

  head('two gates hand over the same child at the same moment');
  const target = q1[0];
  const hands = await all([G1, G2].map(G => G('/api/staff/hand', { method: 'POST', body: { request_id: target.request_id, student_id: target.student_id } })));
  ok(count(hands, 200) === 1 && !hands.some(r => r.status >= 500), 'exactly one wins, the other is refused', hands.map(r => r.status).join(','));
  const { rows: [dep] } = await sql.query(`SELECT count(*)::int n FROM departures WHERE student_id = $1`, [target.student_id]);
  ok(dep.n === 1, 'one departure on record');

  head('the parent cancels while the gate hands over');
  const victim = families.find(f => f.kids.length === 1 && burst[families.indexOf(f)].status === 200 && families.indexOf(f) > 5);
  const vreq = burst[families.indexOf(victim)].data.id;
  const race = await all([
    victim.P(`/api/parent/requests/${vreq}/cancel`, { method: 'POST' }),
    G1('/api/staff/hand', { method: 'POST', body: { request_id: vreq, student_id: victim.kids[0] } })
  ]);
  ok(!race.some(r => r.status >= 500), 'no server error', race.map(r => r.status).join(','));
  const { rows: [st] } = await sql.query(`SELECT status FROM pickup_students WHERE request_id = $1`, [vreq]);
  const { rows: [d2] } = await sql.query(`SELECT count(*)::int n FROM departures WHERE student_id = $1`, [victim.kids[0]]);
  ok((st.status === 'handed' && d2.n === 1) || (st.status === 'cancelled' && d2.n === 0),
    'the record is consistent: handed with a departure, or cancelled without one', `${st.status}/${d2.n}`);

  head('the gate hands everyone over in parallel');
  const open = (await sql.query(
    `SELECT ps.request_id, ps.student_id FROM pickup_students ps JOIN pickup_requests r ON r.id = ps.request_id
      WHERE r.day = cairo_today() AND ps.status IN ('waiting','called')`)).rows;
  const t1 = Date.now();
  const handAll = await all(open.map((r, i) => (i % 2 ? G1 : G2)('/api/staff/hand', { method: 'POST', body: r })));
  ok(count(handAll, 200) === open.length, `all ${open.length} handed over in ${((Date.now() - t1) / 1000).toFixed(1)} s`,
    handAll.filter(r => r.status !== 200).map(r => [r.status, r.data?.error]).join(' '));
  const { rows: [left] } = await sql.query(
    `SELECT count(*)::int n FROM pickup_requests WHERE day = cairo_today() AND closed_at IS NULL`);
  ok(left.n === 0, 'every request closed itself');
}
