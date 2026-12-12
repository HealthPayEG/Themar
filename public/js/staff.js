/* staff.html — page script. Loaded after common.js; buttons call the functions
   registered at the bottom through data-click / data-input / data-change. */

const $ = id => document.getElementById(id);
const time = t => t ? new Date(t).toLocaleTimeString('ar-EG',{hour:'numeric',minute:'2-digit'}) : '';

const ERRORS = {
  bad_credentials:'بيانات الدخول غير صحيحة',
  too_many_attempts:'محاولات كثيرة. انتظر قليلًا',
  not_your_point:'هذه النقطة خارج نطاق إشرافك',
  already_called:'تم النداء بالفعل',
  already_handed:'تم التسليم بالفعل',
  already_active:'يوجد طلب مفتوح لهذا الطالب',
  not_authorized_for_student:'هذا الشخص غير مصرّح له باستلام الطالب',
  reason_required:'اكتب السبب',
  point_required:'اختر النقطة',
  forbidden:'هذا الإجراء لمشرف البوابة أو الإدارة فقط',
  already_departed:'انصرف الطالب اليوم بالفعل — تراجع أولًا إن كان خطأ',
  request_closed:'انتهى هذا الطلب',
  not_open:'الطالب ليس في طلب مفتوح',
  not_departed:'لم يُسجَّل انصراف لهذا الطالب',
  bad_id:'طلب غير صحيح',
  server_error:'حدث خطأ في الخادم — حاول مرة أخرى'
};
const say = (t, ok) => { const m = $('msg'); m.textContent = ERRORS[t] || t;
  m.className = 'msg ' + (ok ? 'ok' : 'err');
  clearTimeout(say._t); say._t = setTimeout(() => m.className = 'msg', 4000); };

async function api(path, opts = {}) {
  const r = await fetch('/api' + path, {
    method: opts.method || 'GET',
    headers: opts.body ? {'Content-Type':'application/json'} : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  if (r.status === 401) { show('login'); throw new Error('unauthorized'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'error');
  return d;
}

let ME = null, MODE = 'out', POINTS = [], SEL = null, CLASSES = [], SELCLASS = null, TIMER = null;
let FOUND = [];   /* last lookup results; handlers read names from here */

function show(which) {
  $('login').style.display = which === 'login' ? 'grid' : 'none';
  $('app').style.display = which === 'app' ? 'flex' : 'none';
  $('app').classList.toggle('hide', which !== 'app');
}

async function doLogin() {
  $('lmsg').className = 'msg';
  try {
    await api('/staff/login', { method:'POST',
      body:{ username:$('u').value.trim(), password:$('p').value } });
    boot();
  } catch (e) {
    $('lmsg').textContent = ERRORS[e.message] || 'تعذّر الدخول';
    $('lmsg').className = 'msg err';
  }
}
async function logout() { await fetch('/api/logout', { method:'POST' }); location.reload(); }

/* the time of day decides which screen opens first */
function defaultMode() {
  const h = new Date().getHours();
  return h < 11 ? 'att' : 'out';
}

function mode(m) {
  MODE = m;
  ['att','out','find'].forEach(x => $('m-' + x).classList.toggle('on', x === m));
  clearInterval(TIMER); TIMER = null;
  render();
}

async function boot() {
  await UI.ensureOwnPassword();   /* a temporary password from the admin is changed first */
  const info = await api('/staff/points');
  ME = info;
  POINTS = info.points || [];
  $('meName').textContent = info.name || '—';
  $('meRole').textContent = info.role === 'gate' ? 'مشرف البوابة'
    : info.role === 'admin' ? 'إدارة' : 'مشرف نقطة انتظار';
  CLASSES = await api('/staff/classes').catch(() => []);
  SEL = POINTS[0] ? POINTS[0].id : null;
  SELCLASS = CLASSES[0] ? CLASSES[0].id : null;
  /* searching every family is for the gate and admin only */
  $('m-find').classList.toggle('hide', !(info.role === 'gate' || info.role === 'admin'));
  show('app');
  mode(defaultMode());
}

function refresh() { render(); }

function render() {
  /* always disarm first: renderOut re-arms, and without this each tick
     would leave its own interval running and the polling would double */
  clearInterval(TIMER); TIMER = null;
  if (MODE === 'find') return renderFind();
  if (MODE === 'att') return renderAtt();
  return renderOut();
}

/* ---------- attendance ---------- */
async function renderAtt() {
  $('pick').innerHTML = CLASSES.map(c =>
    `<button class="${c.id === SELCLASS ? 'on' : ''}" data-click="selClass" data-args="${c.id}">
      ${esc(c.code)}</button>`).join('')
    || '<span class="count">لا توجد فصول بعد.</span>';

  if (!SELCLASS) return $('view').innerHTML =
    '<div class="empty"><b>لا توجد فصول</b><p>تُضاف الفصول من لوحة الإدارة.</p></div>';

  const rows = await api('/staff/attendance?class_id=' + SELCLASS).catch(() => []);
  ATT = Object.fromEntries(rows.map(r => [r.id, r.status || null]));
  const unmarked = rows.filter(r => !r.status).length;

  $('view').innerHTML = `
    <div class="count">${AR(rows.length)} طالب · ${AR(unmarked)} لم يُسجّل بعد
      ${unmarked ? `<button data-click="allPresent" style="border:0;background:none;
        color:var(--go);font-family:inherit;font-size:13px;font-weight:600;cursor:pointer">
        تسجيل الكل حاضر</button>` : ''}</div>
    <div class="count" style="margin-top:-4px">للتراجع عن اختيار: اضغط الحالة نفسها مرة أخرى.</div>
    ${rows.map(r => `<div class="item">
      <div class="nm">${esc(r.full_name)}</div>
      <div class="meta">${esc(r.class_code)}${r.marked_at ? ' · سُجّل ' + time(r.marked_at) : ''}</div>
      <div class="att">
        <button class="${r.status === 'present' ? 'on-p' : ''}" data-click="setAtt" data-args="${r.id},present">حاضر</button>
        <button class="${r.status === 'late' ? 'on-l' : ''}" data-click="setAtt" data-args="${r.id},late">متأخر</button>
        <button class="${r.status === 'absent' ? 'on-a' : ''}" data-click="setAtt" data-args="${r.id},absent">غائب</button>
        <button class="${r.status === 'excused' ? 'on-a' : ''}" data-click="setAtt" data-args="${r.id},excused">بعذر</button>
      </div></div>`).join('')
    || '<div class="empty"><b>لا يوجد طلاب في هذا الفصل</b></div>'}`;
}

/* tapping the highlighted status again clears it (a mis-tap is undone in one press) */
let ATT = {};
async function setAtt(id, status) {
  try {
    if (ATT[id] === status) await api('/staff/attendance/' + id, { method:'DELETE' });
    else await api('/staff/attendance', { method:'POST', body:{ student_id:id, status } });
    renderAtt();
  } catch (e) { say(e.message); }
}
async function allPresent() {
  const rows = await api('/staff/attendance?class_id=' + SELCLASS).catch(() => []);
  const ids = rows.filter(r => !r.status).map(r => r.id);
  if (!ids.length) return;
  try { await api('/staff/attendance/bulk', { method:'POST',
    body:{ student_ids:ids, status:'present' } }); renderAtt(); }
  catch (e) { say(e.message); }
}

/* ---------- dismissal ---------- */
async function renderOut() {
  $('pick').innerHTML = POINTS.map(p =>
    `<button class="${p.id === SEL ? 'on' : ''}" data-click="selPoint" data-args="${p.id}">
      ${esc(p.name)}</button>`).join('')
    || '<span class="count">لم تُسند لك نقاط انتظار.</span>';

  if (!SEL) return $('view').innerHTML =
    `<div class="empty"><b>لا توجد نقطة انتظار</b>
     <p>اطلب من الإدارة إسناد نقطة لحسابك.</p></div>`;

  let d;
  try { d = await api('/staff/queue?point_id=' + SEL); }
  catch (e) { return $('view').innerHTML = `<div class="empty"><b>${ERRORS[e.message] || 'تعذّر التحميل'}</b></div>`; }

  if (d.mode === 'bus') {
    const left = d.students.filter(s => s.departed).length;
    $('view').innerHTML = `
      <div class="count">${AR(left)} ركبوا من ${AR(d.students.length)}</div>
      ${d.students.map(s => `<div class="item ${s.departed ? 'done' : ''}">
        <div class="nm">${esc(s.full_name)}</div>
        <div class="meta">${esc(s.class_code)}
          ${s.departed ? ' · ركب ' + time(s.recorded_at) : ''}
          ${!s.departed && s.attendance === 'absent' ? ' · <span class="chip bad">غائب اليوم</span>' : ''}</div>
        <div class="acts">${s.departed
          ? `<button class="ghost" data-click="undoDep" data-args="${s.id}">تراجع</button>`
          : `<button class="go" data-click="bus" data-args="${s.id}">ركب الباص</button>`}</div>
      </div>`).join('') || '<div class="empty"><b>لا يوجد طلاب في هذه النقطة</b></div>'}`;
    return;
  }

  const q = d.queue || [];
  const isGate = ME.role === 'gate' || ME.role === 'admin';
  const staleS = (d.stale_minutes || 8) * 60;
  $('view').innerHTML = q.length ? `
    <div class="count">${AR(q.length)} في الانتظار</div>
    ${q.map(r => `<div class="item ${r.status === 'called' ? 'called' : ''}">
      <div class="nm">${esc(r.full_name)}</div>
      <div class="meta">${esc(r.class_code)} · طلب رقم ${AR(r.number)} ·
        ${esc(r.guardian)}${r.relationship ? ' (' + esc(r.relationship) + ')' : ''}
        ${r.role === 'authorized' ? ' <span class="chip warn">مفوّض</span>' : ''}
        · منذ ${AR(Math.floor(r.waited_s / 60))} د
        ${r.location_verified ? '' : ' <span class="chip bad">الموقع غير مؤكد</span>'}
        ${r.waited_s > staleS ? ' <span class="chip warn">ينتظر طويلًا</span>' : ''}
        ${r.attendance === 'absent' ? ' <span class="chip bad">مسجّل غائب اليوم</span>' : ''}
        ${r.status === 'called' ? ' <span class="chip warn">تم النداء ' + time(r.called_at) + '</span>' : ''}
      </div>
      <div class="acts">
        ${r.status === 'waiting'
          ? `<button data-click="call" data-args="${r.request_id},${r.student_id}">تم النداء</button>` : ''}
        ${isGate
          ? `<button class="go" data-click="hand" data-args="${r.request_id},${r.student_id}">تم التسليم</button>
             <button class="ghost" data-click="cancelReq" data-args="${r.request_id},${r.student_id}">إلغاء</button>` : ''}
        <a class="ghost" href="tel:${esc(r.guardian_phone)}"
           style="display:inline-flex;align-items:center;justify-content:center;
                  border:1px solid var(--line);border-radius:10px;padding:12px 15px;
                  color:var(--slate);text-decoration:none;font-size:15px">اتصال</a>
      </div></div>`).join('')}`
    : `<div class="empty"><div class="i">✓</div><b>لا أحد في الانتظار</b>
       <p>ستظهر الأسماء فور ضغط ولي الأمر «أنا وصلت».</p></div>`;

  clearInterval(TIMER);
  TIMER = setInterval(() => { if (MODE === 'out' && !document.hidden) renderOut(); }, 5000);
}

async function call(req, st) {
  try { await api('/staff/call', { method:'POST', body:{ request_id:req, student_id:st } }); renderOut(); }
  catch (e) { say(e.message); }
}
async function hand(req, st) {
  try { await api('/staff/hand', { method:'POST', body:{ request_id:req, student_id:st } }); renderOut(); }
  catch (e) { say(e.message); }
}
async function cancelReq(req, st) {
  const reason = await UI.ask({ title:'إلغاء طلب الاستلام', label:'سبب الإلغاء',
    placeholder:'مثلًا: غادر ولي الأمر، استلمه شخص آخر', multiline:true, min:3,
    minMsg:'اكتب سببًا (٣ أحرف على الأقل)', ok:'إلغاء الطلب', danger:true });
  if (reason === null) return;
  try { await api('/staff/cancel', { method:'POST', body:{ request_id:req, student_id:st, reason } }); renderOut(); }
  catch (e) { say(e.message); }
}
async function bus(id) {
  try { await api('/staff/bus', { method:'POST', body:{ student_id:id } }); renderOut(); }
  catch (e) { say(e.message); }
}
async function undoDep(id) {
  if (!await UI.confirm('سيعود الطالب إلى القائمة كأنه لم ينصرف.', { title:'تراجع عن الانصراف', ok:'تراجع', cancel:'رجوع' })) return;
  try { await api('/staff/undo-departure', { method:'POST', body:{ student_id:id } }); renderOut(); }
  catch (e) { say(e.message); }
}

/* ---------- lookup ---------- */
function renderFind() {
  $('pick').innerHTML = '';
  $('view').innerHTML = `
    <input id="fq" placeholder="اسم الطالب" data-input="doFind" autocomplete="off">
    <div style="height:12px"></div>
    <div id="fres"><div class="empty"><b>ابحث عن طالب</b>
      <p>ستظهر أسماء من يحق لهم استلامه.</p></div></div>`;
  $('fq').focus();
}

let findTimer = null;
function doFind() {
  clearTimeout(findTimer);
  findTimer = setTimeout(async () => {
    const term = $('fq').value.trim();
    if (term.length < 2) return;
    const rows = await api('/staff/lookup?q=' + encodeURIComponent(term)).catch(() => []);
    FOUND = rows;
    $('fres').innerHTML = rows.map(s => `
      <div class="item">
        <div class="nm">${esc(s.full_name)}</div>
        <div class="meta">${esc(s.class_code)} · ${esc(s.point_name || 'بلا نقطة')}
          ${s.departed ? ' · <span class="chip ok">انصرف</span>' : ''}
          ${s.attendance === 'absent' ? ' · <span class="chip bad">غائب اليوم</span>' : ''}</div>
        <div class="meta" style="margin-top:8px"><b style="color:var(--slate)">من يحق له الاستلام:</b><br>
          ${s.guardians.length
            ? s.guardians.map(g => `${esc(g.name)} — ${esc(g.relationship)}${g.role === 'authorized' ? ' <span class="chip warn">مفوّض</span>' : ''}
                <a href="tel:${esc(g.phone)}" dir="ltr" style="color:var(--ink)">${esc(g.phone)}</a>
                <button class="chip off" style="border:0;cursor:pointer;font-family:inherit"
                  data-click="manual" data-args="${s.id},${g.guardian_id}">طلب استلام</button>`).join('<br>')
            : '<span class="chip bad">لا يوجد — لا يُسلَّم الطالب لأحد</span>'}
        </div>
      </div>`).join('') || '<div class="empty"><b>لا نتائج</b></div>';
  }, 250);
}

async function manual(studentId, guardianId) {
  const st = FOUND.find(x => x.id === studentId) || {};
  const g = (st.guardians || []).find(x => x.guardian_id === guardianId) || {};
  const reason = await UI.ask({ title:'طلب استلام يدوي', text:`${st.full_name || ''} — باسم ${g.name || ''}`,
    label:'السبب', placeholder:'مثلًا: هاتف ولي الأمر لا يعمل', multiline:true, min:3,
    minMsg:'اكتب سببًا (٣ أحرف على الأقل)', ok:'تسجيل الطلب' });
  if (reason === null) return;
  try {
    await api('/staff/manual', { method:'POST',
      body:{ student_id:studentId, guardian_id:guardianId, reason } });
    say('تم تسجيل الطلب', true);
  } catch (e) { say(e.message); }
}

/* ---------- boot ---------- */
fetch('/api/me').then(r => r.ok ? r.json() : null).then(m => {
  if (m && m.staff) boot(); else show('login');
});

document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && $('login').style.display !== 'none') doLogin();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && ME) render();
});

/* small actions that used to be inline expressions */
function selClass(id) { SELCLASS = id; renderAtt(); }
function selPoint(id) { SEL = id; renderOut(); }

/* everything the page's markup may call */
UI.actions({
  allPresent, bus, call, cancelReq, doFind, doLogin,
  hand, logout, manual, mode, refresh, selClass,
  selPoint, setAtt, undoDep
});
