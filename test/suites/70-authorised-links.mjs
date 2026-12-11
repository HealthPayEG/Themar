/*
 * A family can let someone else collect their child: a friend's parent who
 * shares the school run, a driver. That person is linked as 'authorized',
 * optionally until a date, and every screen shows them as «مفوّض».
 */
import bcrypt from 'bcryptjs';

export default async function ({ sql, actor, ok, head }) {
  const h = await bcrypt.hash('secret123', 10);
  await sql.query(`INSERT INTO staff (username, full_name, role, password_hash, points) VALUES
    ('admin','مدير','admin',$1,'{}'), ('gate','بوابة','gate',$1,'{}')`, [h]);
  const A = actor(), G = actor(), P = actor(), M = actor();
  await A('/api/staff/login', { method: 'POST', body: { username: 'admin', password: 'secret123' } });
  await G('/api/staff/login', { method: 'POST', body: { username: 'gate', password: 'secret123' } });

  const cls = (await A('/api/admin/classes', { method: 'POST', body: { code: 'G3-z' } })).data;
  const add = n => A('/api/admin/students', { method: 'POST', body: { full_name: n, class_id: cls.id, point_id: 2 } }).then(r => r.data);
  const own = await add('البراء أحمد عادل'), friend = await add('عمرو عبدالشافي');
  const dad = (await A('/api/admin/guardians', { method: 'POST', body: { full_name: 'أحمد عادل', phone: '01011110000' } })).data;
  const link = body => A(`/api/admin/guardians/${dad.id}/link`, { method: 'POST', body });

  await link({ student_id: own.id, relationship: 'الأب' });
  const tok = (await A(`/api/admin/guardians/${dad.id}/token`, { method: 'POST' })).data.link.slice(3);
  await P('/api/parent/register/complete', { method: 'POST', body: { token: tok, pin: '1234' } });

  head('linking a friend\'s child as authorised');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  ok((await link({ student_id: friend.id, relationship: 'مفوّض — صديق العائلة', role: 'authorized', expires_on: '2020-01-01' })).status === 400,
    'an end date in the past is refused');
  ok((await link({ student_id: friend.id, relationship: 'مفوّض — صديق العائلة', role: 'authorized', expires_on: '2026-02-30' })).status === 400,
    'a date that does not exist is refused');
  ok((await link({ student_id: 999999, relationship: 'الأب' })).status === 404, 'an unknown student is refused');
  ok((await link({ student_id: friend.id, relationship: 'مفوّض — صديق العائلة', role: 'authorized', expires_on: today })).status === 200,
    'authorised until today is accepted');

  const row = (await A('/api/admin/guardians?q=' + encodeURIComponent('أحمد عادل'))).data[0];
  const kid = row.children.find(k => k.student_id === friend.id);
  ok(kid?.role === 'authorized' && kid.expires_on === today && kid.expired === false,
    'the guardians list shows the role and the end date', JSON.stringify(kid));
  const st = (await A('/api/admin/students?q=' + encodeURIComponent('عمرو'))).data[0];
  ok(st.guardians.some(g => g.role === 'authorized'), 'so does the students list');

  head('the authorised person collects both families\' children in one request');
  const kids = (await P('/api/parent/me')).data.children.map(k => k.id).sort();
  ok(kids.length === 2 && kids.includes(friend.id), 'the parent app lists his own child and the friend\'s');
  const r = await P('/api/parent/requests', { method: 'POST', body: { student_ids: [own.id, friend.id] } });
  ok(r.status === 200, 'one request for both is accepted', JSON.stringify(r.data));
  const q = (await G('/api/staff/queue?point_id=2')).data;
  const mark = (q.queue || []).find(x => x.student_id === friend.id);
  ok(mark?.role === 'authorized', 'the gate queue marks the friend\'s child as collected by an authorised person', JSON.stringify(mark));
  ok((q.queue || []).find(x => x.student_id === own.id)?.role === 'primary', 'and his own child as by a parent');
  await P(`/api/parent/requests/${r.data.id}/cancel`, { method: 'POST' });

  head('an authorisation ends after its date');
  await sql.query(`UPDATE guardian_students SET expires_on = cairo_today() - 1 WHERE student_id = $1`, [friend.id]);
  ok((await P('/api/parent/requests', { method: 'POST', body: { student_ids: [friend.id] } })).status === 403,
    'the day after, the friend\'s child can no longer be requested');
  const after = (await A('/api/admin/guardians?q=' + encodeURIComponent('أحمد عادل'))).data[0];
  ok(after.children.find(k => k.student_id === friend.id)?.expired === true, 'and the admin sees it as expired');

  head('re-linking replaces the old terms');
  await link({ student_id: friend.id, relationship: 'مفوّض — صديق العائلة', role: 'authorized' });
  const { rows: [l1] } = await sql.query(`SELECT role, expires_on FROM guardian_students WHERE student_id = $1`, [friend.id]);
  ok(l1.role === 'authorized' && l1.expires_on === null, 'authorised with no end date now');
  await link({ student_id: own.id, relationship: 'الأب', role: 'primary', expires_on: today });
  const { rows: [l2] } = await sql.query(`SELECT expires_on FROM guardian_students WHERE student_id = $1`, [own.id]);
  ok(l2.expires_on === null, 'a parent link never carries an end date');

  head('approving a self-registration as authorised');
  await M('/api/parent/signup', { method: 'POST', body: { full_name: 'والدة عمرو عبدالشافي', phone: '01022223333', pin: '4321',
    children: [{ name: 'البراء أحمد', class_id: cls.id }] } });
  const pend = (await A('/api/requests/?status=pending')).data[0];
  ok((await A(`/api/requests/${pend.id}/approve`, { method: 'POST', body: { links: [
    { student_id: own.id, relationship: 'مفوّض — صديق العائلة', role: 'authorized' }] } })).status === 200, 'approved');
  const { rows: [l3] } = await sql.query(
    `SELECT gs.role FROM guardian_students gs JOIN guardians g ON g.id = gs.guardian_id WHERE g.phone = '01022223333'`);
  ok(l3?.role === 'authorized', 'the link carries the authorised role');

  head('editing a student in one place');
  const cls2 = (await A('/api/admin/classes', { method: 'POST', body: { code: 'G4-y' } })).data;
  let e = await A(`/api/admin/students/${friend.id}`, { method: 'PATCH', body: {
    full_name: 'عمرو عبدالشافي محمد', class_id: cls2.id, point_id: 3, note: 'يستلمه أحمد أحيانًا' } });
  ok(e.status === 200 && e.data.class_id === cls2.id && e.data.point_id === 3 && e.data.note === 'يستلمه أحمد أحيانًا',
    'name, class, point and note saved together', JSON.stringify(e.data));
  e = await A(`/api/admin/students/${friend.id}`, { method: 'PATCH', body: { point_id: null } });
  ok(e.status === 200 && e.data.point_id === null && e.data.class_id === cls2.id, 'clearing the point keeps the class');
  e = await A(`/api/admin/students/${friend.id}`, { method: 'PATCH', body: { class_id: 999999 } });
  ok(e.status === 400 && e.data?.error === 'bad_reference', 'a class that does not exist is a 400, not a server error', JSON.stringify(e.data));

  head('the review page lives inside the admin page');
  const red = await A('/requests');
  ok(red.status === 302 && red.headers.get('location') === '/admin#requests', '/requests redirects to the admin section');
  const imp = await A('/import');
  ok(imp.status === 302 && imp.headers.get('location') === '/admin#import', '/import redirects to the admin section');
}
