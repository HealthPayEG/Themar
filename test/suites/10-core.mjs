/* Core behaviour: roles, isolation, the dismissal flow, approval, attendance, import, reports. */
import bcrypt from 'bcryptjs';

export default async function ({ sql, actor, ok, head }) {
  const hash = await bcrypt.hash('secret123', 10);
  await sql.query(
    `INSERT INTO staff (username, full_name, role, password_hash, points) VALUES
       ('admin','مدير','admin',$1,'{}'),
       ('gate','بوابة','gate',$1,'{}'),
       ('sup1','مشرف شقة ١','floor',$1,'{2}'),
       ('sup2','مشرف شقة ٢','floor',$1,'{3}')`, [hash]);

  const A = actor(), G = actor(), S1 = actor(), S2 = actor();
  const P1 = actor(), P2 = actor(), P3 = actor();

  head('authentication');
  ok((await A('/api/staff/login', { method:'POST', body:{ username:'admin', password:'secret123' }})).status === 200, 'admin logs in');
  ok((await G('/api/staff/login', { method:'POST', body:{ username:'gate', password:'secret123' }})).status === 200, 'gate logs in');
  ok((await S1('/api/staff/login', { method:'POST', body:{ username:'sup1', password:'secret123' }})).status === 200, 'supervisor 1 logs in');
  ok((await S2('/api/staff/login', { method:'POST', body:{ username:'sup2', password:'secret123' }})).status === 200, 'supervisor 2 logs in');

  const bad = actor();
  ok((await bad('/api/staff/login', { method:'POST', body:{ username:'admin', password:'wrong' }})).status === 401, 'wrong password refused');
  ok((await bad('/api/staff/login', { method:'POST', body:{ username:'nobody', password:'secret123' }})).status === 401, 'unknown user refused');

  head('role boundaries');
  ok((await G('/api/admin/settings')).status === 403, 'gate cannot reach the admin API');
  ok((await S1('/api/admin/students')).status === 403, 'supervisor cannot reach the admin API');
  ok((await G('/api/requests/')).status === 403, 'gate cannot review registrations');
  ok((await actor()('/api/staff/points')).status === 401, 'anonymous cannot reach the staff API');
  ok((await actor()('/api/parent/me')).status === 401, 'anonymous cannot reach the parent API');

  head('setting up a school day');
  const cls = (await A('/api/admin/classes', { method:'POST', body:{ code:'G7-ابو هريرة', grade:'السابع' }})).data;
  const cls2 = (await A('/api/admin/classes', { method:'POST', body:{ code:'G2-زيد بن ثابت' }})).data;
  ok(cls?.id > 0, 'class created');
  const points = (await A('/api/admin/points')).data;
  const BUS = points.find(p => p.kind === 'bus').id;
  const SH1 = points.find(p => p.name === 'شقة ١').id;
  const SH2 = points.find(p => p.name === 'شقة ٢').id;
  ok(SH1 === 2 && SH2 === 3, 'seeded points match the supervisors\' scopes', `${SH1}/${SH2}`);

  const s1 = (await A('/api/admin/students', { method:'POST', body:{ full_name:'يوسف أحمد', class_id:cls.id, point_id:SH1 }})).data;
  const s2 = (await A('/api/admin/students', { method:'POST', body:{ full_name:'عمر أحمد', class_id:cls2.id, point_id:SH1 }})).data;
  const s3 = (await A('/api/admin/students', { method:'POST', body:{ full_name:'سارة خالد', class_id:cls.id, point_id:SH2 }})).data;
  const s4 = (await A('/api/admin/students', { method:'POST', body:{ full_name:'ليلى محمود', class_id:cls2.id, point_id:BUS }})).data;
  ok([s1,s2,s3,s4].every(s => s?.id > 0), 'four students created');

  const g1 = (await A('/api/admin/guardians', { method:'POST', body:{ full_name:'أحمد محمد علي', phone:'01012345678' }})).data;
  const g2 = (await A('/api/admin/guardians', { method:'POST', body:{ full_name:'خالد إبراهيم', phone:'01122223344' }})).data;
  ok(g1?.id > 0 && g2?.id > 0, 'two guardians created');

  head('phone validation');
  for (const [p, why] of [['0101234567','too short'],['010123456789','too long'],['01312345678','bad prefix'],['abc','letters'],[''],['00000000000','not a mobile']]) {
    const r = await A('/api/admin/guardians', { method:'POST', body:{ full_name:'اختبار صحيح', phone:p }});
    ok(r.status === 400 && r.data?.error === 'bad_phone', `rejects ${JSON.stringify(p)} ${why ? '('+why+')' : ''}`);
  }
  const norm = await A('/api/admin/guardians', { method:'POST', body:{ full_name:'اختبار التنسيق', phone:'+20 100 998 7766' }});
  ok(norm.data?.phone === '01009987766', 'normalises +20 and spaces', norm.data?.phone);
  ok((await A('/api/admin/guardians', { method:'POST', body:{ full_name:'مكرر الاسم الكامل', phone:'01012345678' }})).status === 400, 'duplicate phone refused');

  head('guardian ↔ student links');
  await A(`/api/admin/guardians/${g1.id}/link`, { method:'POST', body:{ student_id:s1.id, relationship:'الأب' }});
  await A(`/api/admin/guardians/${g1.id}/link`, { method:'POST', body:{ student_id:s2.id, relationship:'الأب' }});
  await A(`/api/admin/guardians/${g2.id}/link`, { method:'POST', body:{ student_id:s3.id, relationship:'الأب' }});
  const noRel = await A(`/api/admin/guardians/${g1.id}/link`, { method:'POST', body:{ student_id:s3.id }});
  ok(noRel.status === 400, 'link without a relationship refused');

  head('parent registration by invitation');
  const tok = (await A(`/api/admin/guardians/${g1.id}/token`, { method:'POST' })).data;
  ok(typeof tok?.link === 'string' && tok.link.startsWith('/r/'), 'registration link issued');
  const raw = tok.link.slice(3);
  const chk = await P1('/api/parent/register/check', { method:'POST', body:{ token: raw }});
  ok(chk.status === 200 && chk.data.children.length === 2, 'link shows exactly the two linked children', JSON.stringify(chk.data?.children?.length));
  ok((await P1('/api/parent/register/check', { method:'POST', body:{ token:'rubbish' }})).status === 404, 'invalid token refused');
  ok((await P1('/api/parent/register/complete', { method:'POST', body:{ token: raw, pin:'12' }})).status === 400, 'two-digit PIN refused');
  ok((await P1('/api/parent/register/complete', { method:'POST', body:{ token: raw, pin:'1234' }})).status === 200, 'PIN set, parent signed in');
  ok((await P1('/api/parent/register/complete', { method:'POST', body:{ token: raw, pin:'9999' }})).status === 410, 'token cannot be reused');

  head('what a parent can see');
  const me1 = (await P1('/api/parent/me')).data;
  ok(me1.children.length === 2, 'parent 1 sees two children');
  ok(me1.children.every(c => [s1.id, s2.id].includes(c.id)), 'and only their own');
  ok(!me1.children.some(c => c.id === s3.id), 'never another family\'s child');

  head('the rule that matters: requesting a child');
  const r1 = await P1('/api/parent/requests', { method:'POST', body:{ student_ids:[s1.id], lat:30, lng:31 }});
  ok(r1.status === 200, 'parent requests their own child');
  const steal = await P1('/api/parent/requests', { method:'POST', body:{ student_ids:[s3.id] }});
  ok(steal.status === 403 && steal.data?.error === 'not_your_child', 'parent CANNOT request another family\'s child');
  const mixed = await P1('/api/parent/requests', { method:'POST', body:{ student_ids:[s2.id, s3.id] }});
  ok(mixed.status === 403, 'a mixed request with one foreign child is refused whole');
  const again = await P1('/api/parent/requests', { method:'POST', body:{ student_ids:[s1.id] }});
  ok(again.status === 409, 'a second open request for the same child is refused');
  const after = (await sql.query('SELECT count(*)::int n FROM pickup_students WHERE student_id=$1', [s3.id])).rows[0].n;
  ok(after === 0, 'no row was written for the foreign child');

  head('supervisor scope');
  const q1 = await S1(`/api/staff/queue?point_id=${SH1}`);
  ok(q1.status === 200 && q1.data.queue.length === 1, 'supervisor 1 sees their own queue');
  ok((await S1(`/api/staff/queue?point_id=${SH2}`)).status === 403, 'supervisor 1 cannot read another point\'s queue');
  const req = q1.data.queue[0];
  ok((await S2('/api/staff/call', { method:'POST', body:{ request_id:req.request_id, student_id:req.student_id }})).status === 403,
     'supervisor 2 cannot call a child at supervisor 1\'s point');
  ok((await S1('/api/staff/call', { method:'POST', body:{ request_id:req.request_id, student_id:req.student_id }})).status === 200,
     'supervisor 1 can call their own');
  ok((await S1('/api/staff/call', { method:'POST', body:{ request_id:req.request_id, student_id:req.student_id }})).status === 409,
     'calling twice is refused');

  head('handover and the record it leaves');
  ok((await G('/api/staff/hand', { method:'POST', body:{ request_id:req.request_id, student_id:req.student_id }})).status === 200, 'gate records the handover');
  const dep = (await sql.query('SELECT * FROM departures WHERE student_id=$1', [s1.id])).rows[0];
  ok(dep && dep.kind === 'guardian' && dep.guardian_id === g1.id, 'departure recorded against the right guardian');
  const closed = (await sql.query('SELECT closed_at FROM pickup_requests WHERE id=$1', [req.request_id])).rows[0];
  ok(closed.closed_at !== null, 'request closed once every child is handed over');
  const ev = (await sql.query("SELECT event FROM events WHERE student_id=$1 ORDER BY id", [s1.id])).rows.map(r => r.event);
  ok(ev.includes('requested') && ev.includes('called') && ev.includes('handed'), 'the full chain is in the event log', ev.join(','));
  ok((await G('/api/staff/hand', { method:'POST', body:{ request_id:req.request_id, student_id:req.student_id }})).status === 409, 'handing over twice is refused');

  head('revoking a link takes effect at once');
  await A(`/api/admin/guardians/${g1.id}/link/${s2.id}`, { method:'DELETE' });
  const me2 = (await P1('/api/parent/me')).data;
  ok(me2.children.length === 1, 'the revoked child disappears from the parent app');
  ok((await P1('/api/parent/requests', { method:'POST', body:{ student_ids:[s2.id] }})).status === 403,
     'and can no longer be requested, on the same live session');

  head('self-registration grants nothing by itself');
  const sg = await P2('/api/parent/signup', { method:'POST', body:{
    full_name:'منى سعيد الشهيرة', phone:'01099887766', pin:'4321',
    children:[{ name:'عمر أحمد', class_id:cls2.id }] }});
  ok(sg.status === 200, 'self-signup accepted');
  const meS = (await P2('/api/parent/me')).data;
  ok(meS.children.length === 0, 'the new account is linked to NO child');
  ok(meS.request?.status === 'pending', 'and carries a pending request');
  ok((await P2('/api/parent/requests', { method:'POST', body:{ student_ids:[s2.id] }})).status === 403,
     'a self-registered parent cannot request anyone');
  ok((await P2('/api/requests/')).status === 401 || (await P2('/api/requests/')).status === 403,
     'a parent cannot open the review queue');
  const dupPhone = await P3('/api/parent/signup', { method:'POST', body:{
    full_name:'مكرر الاسم الكامل', phone:'01099887766', pin:'1111', children:[{ name:'x', class_id:cls2.id }] }});
  ok(dupPhone.status === 409, 'self-signup with an existing phone refused');
  const badClass = await P3('/api/parent/signup', { method:'POST', body:{
    full_name:'فصل خاطئ', phone:'01066554433', pin:'1111', children:[{ name:'y', class_id:99999 }] }});
  ok(badClass.status === 400, 'self-signup with an unknown class refused');

  head('approval is the academy\'s act');
  const pend = (await A('/api/requests/?status=pending')).data;
  ok(pend.length === 1, 'the request is waiting for review');
  const rid = pend[0].id;
  ok((await A(`/api/requests/${rid}/approve`, { method:'POST', body:{ links:[] }})).status === 400, 'approving with no links refused');
  ok((await A(`/api/requests/${rid}/reject`, { method:'POST', body:{ reason:'x' }})).status === 400, 'rejecting without a real reason refused');
  const appr = await A(`/api/requests/${rid}/approve`, { method:'POST', body:{
    links:[{ student_id:s2.id, relationship:'الأم' }] }});
  ok(appr.status === 200, 'admin approves and links');
  const meS2 = (await P2('/api/parent/me')).data;
  ok(meS2.children.length === 1 && meS2.children[0].id === s2.id, 'the parent now sees exactly that child');
  ok((await A(`/api/requests/${rid}/approve`, { method:'POST', body:{ links:[{ student_id:s1.id, relationship:'الأم' }] }})).status === 409,
     'the same request cannot be approved twice');

  head('attendance');
  ok((await S1('/api/staff/attendance', { method:'POST', body:{ student_id:s1.id, status:'present' }})).status === 200, 'mark present');
  ok((await S1('/api/staff/attendance', { method:'POST', body:{ student_id:s1.id, status:'late' }})).status === 200, 'change to late');
  ok((await S1('/api/staff/attendance', { method:'POST', body:{ student_id:s1.id, status:'nonsense' }})).status === 400, 'reject an invalid status');
  const att = (await sql.query('SELECT count(*)::int n FROM attendance WHERE student_id=$1', [s1.id])).rows[0].n;
  ok(att === 1, 'marking twice updates rather than duplicating');

  head('bus point');
  const busq = await G(`/api/staff/queue?point_id=${BUS}`);
  ok(busq.data.mode === 'bus', 'bus point returns a boarding list, not a call queue');
  ok((await G('/api/staff/bus', { method:'POST', body:{ student_id:s4.id }})).status === 200, 'record boarding');
  const bd = (await sql.query('SELECT kind FROM departures WHERE student_id=$1', [s4.id])).rows[0];
  ok(bd?.kind === 'bus', 'departure recorded as bus');

  head('gate lookup');
  const lk = (await G('/api/staff/lookup?q=سارة')).data;
  ok(lk.length === 1 && lk[0].guardians.length === 1, 'lookup shows who may collect');
  ok(lk[0].guardians[0].name === 'خالد إبراهيم', 'and names the right guardian');

  head('manual request by staff');
  const man = await G('/api/staff/manual', { method:'POST', body:{ student_id:s3.id, guardian_id:g2.id, reason:'الأب بلا هاتف' }});
  ok(man.status === 200, 'gate may raise a manual request for an authorised guardian');
  const manBad = await G('/api/staff/manual', { method:'POST', body:{ student_id:s3.id, guardian_id:g1.id, reason:'محاولة' }});
  ok(manBad.status === 403, 'but NOT for an unauthorised one');
  ok((await G('/api/staff/manual', { method:'POST', body:{ student_id:s1.id, guardian_id:g1.id, reason:'x' }})).status === 400, 'and not without a reason');

  head('disabled accounts');
  await sql.query('UPDATE guardians SET active=false WHERE id=$1', [g1.id]);
  ok((await P1('/api/parent/me')).status === 401, 'a deactivated parent is logged out at once');
  await sql.query('UPDATE staff SET active=false WHERE username=$1', ['sup2']);
  ok((await S2('/api/staff/points')).status === 401, 'a deactivated staff session dies at once');

  head('import');
  const imp = await A('/api/admin/students/import', { method:'POST', body:{ commit:false, rows:[
    { name:'طالب جديد', class_code:'G9-جديد', point:'شقة ١' },
    { name:'طالب بنقطة مجهولة', class_code:'G9-جديد', point:'نقطة غير موجودة' },
    { name:'يوسف أحمد', class_code:'G7-ابو هريرة' },
    { name:'', class_code:'G9-جديد' }
  ]}});
  ok(imp.status === 200, 'preview runs');
  ok(imp.data.preview.length === 3, 'blank names dropped before preview');
  ok(imp.data.preview[1].bad_point === true, 'unknown point flagged');
  ok(imp.data.preview[2].why === 'duplicate', 'existing student detected as duplicate');
  const comm = await A('/api/admin/students/import', { method:'POST', body:{ commit:true, rows:[
    { name:'طالب جديد', class_code:'G9-جديد', point:'شقة ١' },
    { name:'طالب بنقطة مجهولة', class_code:'G9-جديد', point:'نقطة غير موجودة' }
  ]}});
  ok(comm.data.added === 2 && comm.data.placed === 1, 'committed, one placed', JSON.stringify(comm.data));

  head('bulk point assignment');
  const before = (await sql.query('SELECT point_id FROM students WHERE id=$1', [s4.id])).rows[0].point_id;
  await A('/api/admin/points/assign-class', { method:'POST', body:{ class_id:cls2.id, point_id:SH2, only_unassigned:true }});
  const afterBus = (await sql.query('SELECT point_id FROM students WHERE id=$1', [s4.id])).rows[0].point_id;
  ok(before === BUS && afterBus === BUS, 'bus child keeps its point when only_unassigned is set');

  head('settings');
  ok((await A('/api/admin/settings', { method:'PUT', body:{ enforce_window:'1', dismissal_start:'23:58', dismissal_end:'23:59' }})).status === 200, 'window enforcement switched on');
  const win = await P2('/api/parent/requests', { method:'POST', body:{ student_ids:[s2.id] }});
  ok(win.status === 409 && win.data?.error === 'outside_window', 'request outside the window refused');
  await A('/api/admin/settings', { method:'PUT', body:{ enforce_window:'0' }});
  ok((await A('/api/admin/settings', { method:'PUT', body:{ school_name:'x', nonsense:'y' }})).status === 200, 'unknown setting keys ignored');
  const st = (await A('/api/admin/settings')).data;
  ok(st.nonsense === undefined, 'and not written');

  head('reports');
  ok((await A('/api/admin/reports/day')).status === 200, 'day report');
  const rr = (await A('/api/admin/reports/range')).data;
  ok(Array.isArray(rr) && rr.length > 0, 'range report');
  const y = rr.find(r => r.student === 'يوسف أحمد');
  ok(y && y.late === 1 && y.present === 0, 'late counted once, not multiplied', JSON.stringify(y));
  ok((await A('/api/admin/board')).status === 200, 'live board');
}
