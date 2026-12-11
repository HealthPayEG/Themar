/* Abuse cases: injection, crafted names, ids, destructive guards, sessions, payloads, throttling. */
import bcrypt from 'bcryptjs';

export default async function ({ sql, actor, ok, head }) {
  const hash = await bcrypt.hash('secret123', 10);
  await sql.query(
    `INSERT INTO staff (username, full_name, role, password_hash, points) VALUES
       ('admin','مدير','admin',$1,'{}'), ('admin2','مدير ثان','admin',$1,'{}'),
       ('gate','بوابة','gate',$1,'{}'), ('sup1','مشرف','floor',$1,'{2}')`, [hash]);

  const A = actor(), G = actor(), S = actor(), PA = actor(), PB = actor();
  await A('/api/staff/login', { method:'POST', body:{ username:'admin', password:'secret123' }});
  await G('/api/staff/login', { method:'POST', body:{ username:'gate', password:'secret123' }});
  await S('/api/staff/login', { method:'POST', body:{ username:'sup1', password:'secret123' }});

  const cls = (await A('/api/admin/classes', { method:'POST', body:{ code:'G1-أ' }})).data;
  const pts = (await A('/api/admin/points')).data;
  const SH1 = pts.find(p => p.name === 'شقة ١').id;
  const kidA = (await A('/api/admin/students', { method:'POST', body:{ full_name:'طفل ألف', class_id:cls.id, point_id:SH1 }})).data;
  const kidB = (await A('/api/admin/students', { method:'POST', body:{ full_name:'طفل باء', class_id:cls.id, point_id:SH1 }})).data;
  const gA = (await A('/api/admin/guardians', { method:'POST', body:{ full_name:'ولي ألف الكامل', phone:'01011111111' }})).data;
  const gB = (await A('/api/admin/guardians', { method:'POST', body:{ full_name:'ولي باء الكامل', phone:'01022222222' }})).data;
  await A(`/api/admin/guardians/${gA.id}/link`, { method:'POST', body:{ student_id:kidA.id, relationship:'الأب' }});
  await A(`/api/admin/guardians/${gB.id}/link`, { method:'POST', body:{ student_id:kidB.id, relationship:'الأب' }});
  for (const [g, who] of [[gA, PA], [gB, PB]]) {
    const t = (await A(`/api/admin/guardians/${g.id}/token`, { method:'POST' })).data.link.slice(3);
    await who('/api/parent/register/complete', { method:'POST', body:{ token:t, pin:'1111' }});
  }

  head('one parent cannot touch another parent\'s request');
  const rA = (await PA('/api/parent/requests', { method:'POST', body:{ student_ids:[kidA.id] }})).data;
  ok(rA?.id > 0, 'parent A raises a request');
  const steal = await PB(`/api/parent/requests/${rA.id}/cancel`, { method:'POST', body:{} });
  ok(steal.status === 409, 'parent B cannot cancel it', JSON.stringify(steal.data));
  const stillOpen = (await sql.query('SELECT closed_at FROM pickup_requests WHERE id=$1', [rA.id])).rows[0];
  ok(stillOpen.closed_at === null, 'and it is still open');
  ok((await PA(`/api/parent/requests/${rA.id}/cancel`, { method:'POST', body:{} })).status === 200, 'parent A can cancel their own');

  head('injection attempts are parameterised away');
  for (const bad of ["'; DROP TABLE students; --", "' OR 1=1 --", "%'; UPDATE students SET active=false; --"]) {
    const r = await A('/api/admin/students?q=' + encodeURIComponent(bad));
    ok(r.status === 200 && Array.isArray(r.data) && r.data.length === 0, `search survives ${bad.slice(0, 22)}…`);
  }
  const alive = (await sql.query('SELECT count(*)::int n FROM students WHERE active')).rows[0].n;
  ok(alive === 2, 'both students still present and active', String(alive));
  const lk = await G('/api/staff/lookup?q=' + encodeURIComponent("' OR '1'='1"));
  ok(lk.status === 200 && lk.data.length === 0, 'gate lookup survives it too');

  head('a crafted name is stored as data, never as code');
  const evil = `x');alert(1);//`;
  const ev = await actor()('/api/parent/signup', { method:'POST', body:{
    full_name: evil + ' اسم طويل', phone:'01033333333', pin:'1234',
    children:[{ name:'طفل ألف', class_id:cls.id }] }});
  ok(ev.status === 200, 'the crafted name is accepted as a name');
  const row = (await sql.query('SELECT full_name FROM guardians WHERE phone=$1', ['01033333333'])).rows[0];
  ok(row.full_name.includes("');"), 'stored verbatim, not mangled');
  const pend = (await A('/api/requests/?status=pending')).data;
  ok(pend[0].full_name.includes("');"), 'returned verbatim by the API');

  head('numeric arguments');
  for (const id of ['0', '-1', '99999999', 'abc', '1e9']) {
    const r = await A(`/api/admin/students/${id}`, { method:'PATCH', body:{ full_name:'تغيير' }});
    ok([400, 404].includes(r.status), `PATCH student ${id} is refused cleanly`, String(r.status));
  }
  const neg = await PA('/api/parent/requests', { method:'POST', body:{ student_ids:[-5, 0] }});
  ok(neg.status === 400 || neg.status === 403, 'negative student ids refused', String(neg.status));

  head('guards on destructive actions');
  ok((await A(`/api/admin/classes/${cls.id}`, { method:'DELETE' })).status === 400, 'a class with students cannot be deleted');
  ok((await A(`/api/admin/points/${SH1}`, { method:'DELETE' })).status === 400, 'a point with students cannot be deleted');
  const me = (await A('/api/me')).data;
  const all = (await A('/api/admin/staff')).data;
  const self = all.find(x => x.username === 'admin');
  ok((await A(`/api/admin/staff/${self.id}`, { method:'DELETE' })).status === 400, 'an admin cannot delete their own account');
  const other = all.find(x => x.username === 'admin2');
  ok((await A(`/api/admin/staff/${other.id}`, { method:'DELETE' })).status === 200, 'the second admin can be removed');
  ok((await A(`/api/admin/staff/${self.id}`, { method:'DELETE' })).status === 400, 'the last admin is protected');

  head('weak credentials refused');
  ok((await A('/api/admin/staff', { method:'POST', body:{ username:'weak', full_name:'اسم كامل', role:'gate', password:'123' }})).status === 400, 'short password refused');
  ok((await A('/api/admin/staff', { method:'POST', body:{ username:'BAD NAME', full_name:'اسم كامل', role:'gate', password:'secret123' }})).status === 400, 'username with a space refused');
  ok((await A('/api/admin/staff', { method:'POST', body:{ username:'ok1', full_name:'اسم كامل', role:'wizard', password:'secret123' }})).status === 400, 'unknown role refused');

  head('expired delegation');
  await sql.query(
    `UPDATE guardian_students SET expires_on = cairo_today() - 1 WHERE guardian_id=$1`, [gB.id]);
  const meB = (await PB('/api/parent/me')).data;
  ok(meB.children.length === 0, 'an expired delegation hides the child');
  ok((await PB('/api/parent/requests', { method:'POST', body:{ student_ids:[kidB.id] }})).status === 403,
     'and blocks the request');
  ok((await G('/api/staff/manual', { method:'POST', body:{ student_id:kidB.id, guardian_id:gB.id, reason:'انتهت الصلاحية' }})).status === 403,
     'staff cannot raise a manual request on an expired delegation either');
  await sql.query(`UPDATE guardian_students SET expires_on = NULL WHERE guardian_id=$1`, [gB.id]);

  head('sessions');
  const expired = actor();
  await expired('/api/staff/login', { method:'POST', body:{ username:'gate', password:'secret123' }});
  ok((await expired('/api/staff/points')).status === 200, 'a fresh session works');
  await sql.query(`UPDATE sessions SET expires_at = now() - interval '1 hour' WHERE staff_id=(SELECT id FROM staff WHERE username='gate')`);
  ok((await expired('/api/staff/points')).status === 401, 'an expired session is refused');
  await sql.query(`UPDATE sessions SET expires_at = now() + interval '8 hours', revoked_at=NULL WHERE staff_id=(SELECT id FROM staff WHERE username='gate')`);
  const pwUser = (await A('/api/admin/staff')).data.find(x => x.username === 'gate');
  await A(`/api/admin/staff/${pwUser.id}/password`, { method:'POST', body:{ password:'newsecret' }});
  ok((await expired('/api/staff/points')).status === 401, 'changing a password kills existing sessions');

  head('payload limits');
  const huge = JSON.stringify({ rows: Array.from({ length: 5000 }, (_, i) => ({ name: 'ط'.repeat(40) + i, class_code: 'G1-أ' })) });
  const big = await A('/api/admin/students/import', { method:'POST', raw: huge });
  ok(big.status !== 500, 'a large body is never a server error', String(big.status));
  const capped = await A('/api/admin/students/import', { method:'POST', body:{ commit:false,
    rows: Array.from({ length: 2500 }, (_, i) => ({ name: 'طالب رقم ' + i, class_code: 'G1-أ' })) }});
  ok(capped.status === 200 && capped.data.preview.length === 2000, 'import caps at 2000 rows', String(capped.data?.preview?.length));

  head('approval cannot invent a child');
  const p2 = (await A('/api/requests/?status=pending')).data[0];
  ok((await A(`/api/requests/${p2.id}/approve`, { method:'POST', body:{ links:[{ student_id:99999, relationship:'الأم' }] }})).status === 400,
     'approving with a student that does not exist is refused');
  await sql.query('UPDATE students SET active=false WHERE id=$1', [kidB.id]);
  ok((await A(`/api/requests/${p2.id}/approve`, { method:'POST', body:{ links:[{ student_id:kidB.id, relationship:'الأم' }] }})).status === 400,
     'nor with an inactive student');
  await sql.query('UPDATE students SET active=true WHERE id=$1', [kidB.id]);

  head('login throttling');
  const t = actor();
  let locked = false;
  for (let i = 0; i < 12; i++) {
    const r = await t('/api/staff/login', { method:'POST', body:{ username:'admin', password:'nope' + i }});
    if (r.status === 429) { locked = true; break; }
  }
  ok(locked, 'repeated bad staff logins are throttled');
  const codes = [];
  for (let i = 0; i < 6; i++) {
    const r = await actor()('/api/parent/login', { method:'POST', body:{ phone:'01011111111', pin:'000' + i }});
    codes.push(r.status);
  }
  ok(codes.slice(0, 4).every(c => c === 401), 'wrong PINs 1–4 are refused as wrong, not as errors', codes.join(','));
  ok(codes[4] === 423 && codes[5] === 423, 'the 5th wrong PIN locks the account, and it stays locked', codes.join(','));
  const lockedRow = (await sql.query('SELECT failed_pins, locked_until FROM guardians WHERE phone=$1', ['01011111111'])).rows[0];
  ok(lockedRow.failed_pins === 5 && lockedRow.locked_until !== null, 'the lock is recorded in the database', JSON.stringify(lockedRow));
  const right = await actor()('/api/parent/login', { method:'POST', body:{ phone:'01011111111', pin:'1111' }});
  ok(right.status === 423, 'even the right PIN is refused while locked');
}
