/* admin.html — page script. Loaded after common.js; buttons call the functions
   registered at the bottom through data-click / data-input / data-change. */

const $ = id => document.getElementById(id);
const time = t => t ? new Date(t).toLocaleTimeString('ar-EG',{hour:'numeric',minute:'2-digit'}) : '—';
const when = t => t ? new Date(t).toLocaleString('ar-EG',
  {day:'numeric',month:'short',hour:'numeric',minute:'2-digit'}) : '—';

const ERRORS = {
  bad_credentials:'بيانات الدخول غير صحيحة',
  too_many_attempts:'محاولات كثيرة. انتظر قليلًا',
  name_required:'الاسم مطلوب',
  code_required:'رمز الفصل مطلوب',
  code_exists:'هذا الرمز موجود بالفعل',
  name_exists:'هذا الاسم موجود بالفعل',
  class_required:'اختر الفصل',
  bad_phone:'رقم الهاتف غير صحيح — يبدأ بـ 01 ويتكون من ١١ رقمًا',
  phone_exists:'رقم الهاتف مسجل بالفعل',
  bad_username:'اسم المستخدم: حروف إنجليزية وأرقام فقط',
  username_exists:'اسم المستخدم مستخدم',
  weak_password:'كلمة المرور قصيرة (٦ أحرف على الأقل)',
  bad_role:'اختر الصلاحية',
  class_in_use:'لا يمكن حذف فصل به طلاب',
  point_in_use:'لا يمكن حذف نقطة بها طلاب',
  last_admin:'لا يمكن حذف أو إيقاف أو تغيير صلاحية آخر مدير — أضف مديرًا آخر أولًا',
  bad_id:'طلب غير صحيح',
  cross_origin:'طلب مرفوض',
  server_error:'حدث خطأ في الخادم — حاول مرة أخرى',
  cannot_delete_self:'لا يمكنك حذف حسابك',
  student_required:'اختر الطالب',
  relationship_required:'اختر صلة القرابة',
  bad_reference:'الفصل أو النقطة غير موجودة — حدّث الصفحة',
  conflict:'موجود بالفعل',
  no_rows:'لم يُقرأ أي سطر صالح',
  bad_stale_minutes:'مدة تنبيه الانتظار: رقم من ١ إلى ١٢٠ دقيقة',
  bad_token_hours:'صلاحية الرابط: رقم من ١ إلى ٧٢٠ ساعة',
  bad_geofence_m:'نطاق الموقع: رقم من ٠ إلى ٥٠٠٠ متر',
  bad_history_days:'مدة حفظ السجل: ٠ أو رقم من ٣٦٥ إلى ٣٦٥٠ يومًا',
  payload_too_large:'الكمية كبيرة جدًا — قسّمها على دفعات أصغر',
  bad_json:'تعذّرت قراءة البيانات — أعد اللصق',
  bad_date:'تاريخ الانتهاء غير صحيح — يجب أن يكون اليوم أو بعده',
  not_found:'لم يُعثر عليه — حدّث الصفحة',
  links_required:'اربط كل طفل بطالب واختر صلة القرابة',
  reason_required:'اكتب سبب الرفض — سيراه ولي الأمر',
  not_pending:'تمت مراجعة هذا الطلب بالفعل',
  bad_student:'اختيار غير صحيح',
  guardian_in_use:'لا يمكن الحذف — الحساب مرتبط ببيانات',
  not_self_registered:'هذا الحساب أنشأته الإدارة وليس ولي الأمر',
  nothing_to_save:'لا يوجد ما يُحفظ'
};
const say = (t, ok) => { const m = $('msg'); m.textContent = ERRORS[t] || t;
  m.className = 'msg ' + (ok ? 'ok' : 'err');
  clearTimeout(say._t); say._t = setTimeout(() => m.className = 'msg', 4500);
  window.scrollTo({top:0, behavior:'smooth'}); };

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

/* ---------- menu ---------- */
function openMenu(){ $('side').classList.add('open'); $('veil').classList.add('on'); }
function closeMenu(){ $('side').classList.remove('open'); $('veil').classList.remove('on'); }

/* ---------- auth ---------- */
function show(which) {
  $('login').style.display = which === 'login' ? 'grid' : 'none';
  $('app').classList.toggle('on', which === 'app');
}

async function doLogin() {
  $('lmsg').className = 'msg';
  try {
    const me = await api('/staff/login', { method:'POST',
      body:{ username:$('u').value.trim(), password:$('p').value } });
    if (me.role !== 'admin') {
      $('lmsg').textContent = 'هذا الحساب ليس حساب إدارة. استخدم تطبيق المشرفين.';
      $('lmsg').className = 'msg err';
      return;
    }
    start(me);
  } catch (e) {
    $('lmsg').textContent = ERRORS[e.message] || 'تعذّر الدخول';
    $('lmsg').className = 'msg err';
  }
}

async function logout() {
  await fetch('/api/logout', { method:'POST' });
  location.reload();
}

/* ---------- tabs ---------- */
const TABS = [
  { id:'board',     icon:'◉', label:'المتابعة اليومية', title:'المتابعة اليومية',
    sub:'حالة اليوم لحظة بلحظة — تتحدث تلقائيًا كل خمس ثوانٍ' },
  { id:'requests',  icon:'✉', label:'طلبات التسجيل',   title:'طلبات تسجيل أولياء الأمور',
    sub:'مراجعة من سجّلوا بأنفسهم قبل ربطهم بالطلاب' },
  { id:'reports',   icon:'▤', label:'التقارير',        title:'التقارير',
    sub:'الحضور والتأخير والانصراف خلال فترة محددة' },
  { id:'points',    icon:'⚑', label:'نقاط الانتظار',   title:'نقاط الانتظار',
    sub:'أماكن تجمع الطلاب عند الانصراف — لكل طالب نقطة ثابتة' },
  { id:'classes',   icon:'▦', label:'الفصول',          title:'الفصول',
    sub:'الفصول الدراسية وتوزيعها على الأدوار' },
  { id:'students',  icon:'☺', label:'الطلاب',          title:'الطلاب',
    sub:'كل طالب له فصل ونقطة انتظار' },
  { id:'guardians', icon:'☏', label:'أولياء الأمور',   title:'أولياء الأمور',
    sub:'ربط كل ولي أمر أو مفوّض بالطلاب وإرسال رابط التسجيل' },
  { id:'import',    icon:'⇪', label:'الاستيراد',       title:'الاستيراد',
    sub:'إدخال الطلاب أو أولياء الأمور دفعة واحدة من الإكسل' },
  { id:'staff',     icon:'✦', label:'المشرفون',        title:'المشرفون',
    sub:'حسابات الموظفين والنقاط التي يشرفون عليها' },
  { id:'settings',  icon:'⚙', label:'الإعدادات',       title:'الإعدادات',
    sub:'الموقع والمواعيد وحدود التأخير' }
];

let TAB = 'board', ME = null, TIMER = null;
let CLASSES = [], POINTS = [], PENDING = 0;
/* last rendered lists — handlers look records up by id rather than
   carrying text through an inline attribute, where entity decoding
   would let a crafted name break out of the JS string */
let STUDENTS = [], GUARDIANS = [], STAFF = [];

function drawNav() {
  $('nav').innerHTML = TABS.map(t => `
    <button id="nav-${t.id}" class="${t.id === TAB ? 'on' : ''}" data-click="tab" data-args="${t.id}">
      <i>${t.icon}</i><span>${t.label}</span>
      ${t.id === 'requests' && PENDING ? `<span class="badge">${AR(PENDING)}</span>` : ''}
    </button>`).join('');
}

function tab(name) {
  closeMenu();
  TAB = name;
  try { history.replaceState(null, '', '#' + name); } catch (e) {}
  clearInterval(TIMER); TIMER = null;
  const t = TABS.find(x => x.id === name);
  $('ptitle').textContent = t.title;
  $('psub').textContent = t.sub;
  drawNav();
  $('view').innerHTML = '<div class="empty">جارٍ التحميل…</div>';
  RENDER[name]();
}

/* ---------- shared loads ---------- */
async function refs() {
  [CLASSES, POINTS] = await Promise.all([
    api('/admin/classes').catch(() => []),
    api('/admin/points').catch(() => [])
  ]);
}
const classOpts = (sel) => CLASSES.map(c =>
  `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.code)}${c.grade ? ' — ' + esc(c.grade) : ''}</option>`).join('');
const pointOpts = (sel, blank = '— بلا نقطة —') =>
  `<option value="">${blank}</option>` + POINTS.map(p =>
  `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');

async function pendingCount() {
  try { const c = await api('/requests/counts'); PENDING = c.pending || 0; drawNav(); }
  catch (e) {}
}

/* ====================== views ====================== */
const RENDER = {};

/* ---------- daily board ---------- */
RENDER.board = async () => {
  const draw = async () => {
    let b;
    try { b = await api('/admin/board'); } catch (e) { return; }
    $('view').innerHTML = `
      <div class="stats">
        <div class="stat"><b>${AR(b.attendance_pct)}%</b><span>حاضر اليوم</span></div>
        <div class="stat"><b>${AR(b.late)}</b><span>متأخر</span></div>
        <div class="stat"><b>${AR(b.absent)}</b><span>غائب</span></div>
        <div class="stat"><b>${AR(b.by_bus)}</b><span>انصرف بالباص</span></div>
        <div class="stat"><b>${AR(b.still_in)}</b><span>ما زال بالأكاديمية</span></div>
      </div>

      <h2 style="font-size:15px;margin:4px 0 10px">نقاط الانتظار</h2>
      <div class="cards" style="margin-bottom:18px">
        ${b.points.map(p => `<div class="stat">
          <b>${AR(p.students - p.gone)}</b>
          <span>${esc(p.name)}${p.kind === 'bus' ? ' · باصات' : ''}<br>
          <span class="muted">${AR(p.gone)} انصرفوا من ${AR(p.students)}</span></span>
        </div>`).join('') || '<div class="muted">لا توجد نقاط انتظار بعد.</div>'}
      </div>

      <div class="card">
        <h2>طلبات استلام مفتوحة الآن (${AR(b.open.length)})</h2>
        ${b.open.length ? `<table><thead><tr>
          <th>#</th><th>ولي الأمر</th><th>الأبناء</th><th>الموقع</th><th>منذ</th>
        </tr></thead><tbody>
        ${b.open.map(r => `<tr>
          <td>${AR(r.number)}</td>
          <td>${esc(r.guardian)}<br><span class="muted" dir="ltr">${esc(r.phone)}</span></td>
          <td>${r.children.map(k => `${esc(k.name)}
               <span class="chip ${k.status === 'called' ? 'warn' : 'off'}">
               ${k.status === 'called' ? 'في الطريق' : 'بانتظار النداء'}</span>`).join('<br>')}</td>
          <td>${r.location_verified ? '<span class="chip ok">مؤكد</span>'
                                    : '<span class="chip bad">غير مؤكد</span>'}</td>
          <td>${time(r.created_at)}</td></tr>`).join('')}
        </tbody></table>`
        : '<div class="empty"><b>لا توجد طلبات مفتوحة</b><p>ستظهر هنا فور ضغط ولي الأمر «أنا وصلت».</p></div>'}
      </div>`;
  };
  await draw();
  TIMER = setInterval(() => { if (TAB === 'board') draw(); }, 5000);
};

/* ---------- waiting points ---------- */
RENDER.points = async () => {
  await refs();
  $('view').innerHTML = `
    <div class="card">
      <div class="grid">
        <div><label>اسم النقطة</label><input id="pt_name" placeholder="شقة ٣"></div>
        <div><label>النوع</label><select id="pt_kind">
          <option value="parent">انصراف أولياء الأمور</option>
          <option value="bus">باصات</option>
          <option value="other">أخرى</option></select></div>
        <div><label>ملاحظة (اختياري)</label><input id="pt_note" placeholder="الدور الأول"></div>
        <div><button class="b" data-click="addPoint">إضافة نقطة</button></div>
      </div>
    </div>
    <div class="card">
      <table><thead><tr><th>النقطة</th><th>النوع</th><th>ملاحظة</th><th>عدد الطلاب</th><th></th></tr></thead>
      <tbody>${POINTS.map(p => `<tr>
        <td><b>${esc(p.name)}</b></td>
        <td><span class="chip ${p.kind === 'bus' ? 'warn' : 'ok'}">
          ${p.kind === 'bus' ? 'باصات' : p.kind === 'parent' ? 'أولياء الأمور' : 'أخرى'}</span></td>
        <td class="muted">${esc(p.note || '—')}</td>
        <td>${AR(p.students)}</td>
        <td><div class="row-acts">
          <button class="b ghost sm" data-click="renamePoint" data-args="${p.id}">تعديل</button>
          <button class="b danger sm" data-click="delPoint" data-args="${p.id}">حذف</button>
        </div></td></tr>`).join('') ||
        '<tr><td colspan="5" class="empty"><b>لا توجد نقاط انتظار</b><p>أضف أول نقطة من الأعلى.</p></td></tr>'}
      </tbody></table>
    </div>
    <div class="card">
      <h2>إسناد فصل كامل إلى نقطة</h2>
      <div class="grid">
        <div><label>الفصل</label><select id="as_class">${classOpts()}</select></div>
        <div><label>النقطة</label><select id="as_point">${pointOpts()}</select></div>
        <div><button class="b" data-click="assignClass">إسناد طلاب الفصل</button></div>
      </div>
      <div class="checks" style="margin-top:12px">
        <label><input type="checkbox" id="as_free" checked>
          لا تغيّر من له نقطة بالفعل (يحمي طلاب الباصات)</label>
      </div>
      <div class="hint">مع تفعيل الخيار يُسنَد فقط من لا نقطة له. أزل العلامة لتغيير الفصل بالكامل.</div>
    </div>`;
};

async function addPoint() {
  try {
    await api('/admin/points', { method:'POST', body:{
      name:$('pt_name').value, kind:$('pt_kind').value, note:$('pt_note').value } });
    tab('points');
  } catch (e) { say(e.message); }
}
function renamePoint(id) {
  const p = POINTS.find(x => x.id === id);
  if (!p) return;
  openModal(`<h2>تعديل نقطة الانتظار</h2><div class="sub">${esc(p.name)}</div>
    <div class="msg" id="mmsg"></div>
    ${field('اسم النقطة', `<input id="ep_name" value="${esc(p.name)}">`)}
    ${field('النوع', `<select id="ep_kind">${sel(p.kind, [['parent', 'انصراف أولياء الأمور'], ['bus', 'باصات'], ['other', 'أخرى']])}</select>`)}
    ${field('ملاحظة (اختياري)', `<input id="ep_note" value="${esc(p.note || '')}">`)}
    ${panelActs(() => savePoint(p.id))}`);
}
async function savePoint(id) {
  try {
    await api('/admin/points/' + id, { method:'PATCH', body:{
      name:$('ep_name').value, kind:$('ep_kind').value, note:$('ep_note').value } });
    closeModal(); tab('points'); say('تم الحفظ', true);
  } catch (e) { msay(e.message); }
}
async function delPoint(id) {
  const p = POINTS.find(x => x.id === id) || {};
  if (!await UI.confirm(`حذف نقطة «${p.name || ''}»؟`, { title:'حذف نقطة', ok:'حذف', danger:true })) return;
  try { await api('/admin/points/' + id, { method:'DELETE' }); tab('points'); }
  catch (e) { say(e.message); }
}
async function assignClass() {
  try {
    const r = await api('/admin/points/assign-class', { method:'POST',
      body:{ class_id:$('as_class').value, point_id:$('as_point').value || null,
             only_unassigned: $('as_free').checked } });
    say(`تم إسناد ${AR(r.moved)} طالبًا`
        + (r.kept ? ` · تُرك ${AR(r.kept)} لهم نقطة أخرى` : ''), true);
    tab('points');
  } catch (e) { say(e.message); }
}

/* ---------- classes ---------- */
RENDER.classes = async () => {
  await refs();
  $('view').innerHTML = `
    <div class="card">
      <div class="grid">
        <div><label>رمز الفصل</label><input id="c_code" placeholder="4B"></div>
        <div><label>المرحلة</label><input id="c_grade" placeholder="الرابع الابتدائي"></div>
        <div><label>الدور</label><select id="c_floor">
          ${floorOpts()}</select></div>
        <div><button class="b" data-click="addClass">إضافة فصل</button></div>
      </div>
    </div>
    <div class="card">
      <table><thead><tr><th>الرمز</th><th>المرحلة</th><th>الدور</th><th>الطلاب</th>
        <th>بلا نقطة</th><th></th></tr></thead>
      <tbody>${CLASSES.map(c => `<tr>
        <td><b>${esc(c.code)}</b></td>
        <td>${esc(c.grade || '—')}</td>
        <td>${floorName(c.floor)}</td>
        <td>${AR(c.students)}</td>
        <td>${Number(c.no_point) ? `<span class="chip warn">${AR(c.no_point)}</span>`
                                 : '<span class="chip ok">—</span>'}</td>
        <td><div class="row-acts">
          <button class="b ghost sm" data-click="editClass" data-args="${c.id}">تعديل</button>
          <button class="b danger sm" data-click="delClass" data-args="${c.id}">حذف</button>
        </div></td></tr>`).join('') ||
        '<tr><td colspan="6" class="empty"><b>لا توجد فصول</b><p>أضف أول فصل من الأعلى.</p></td></tr>'}
      </tbody></table>
    </div>`;
};

async function addClass() {
  try {
    await api('/admin/classes', { method:'POST', body:{
      code:$('c_code').value, grade:$('c_grade').value, floor:$('c_floor').value } });
    tab('classes');
  } catch (e) { say(e.message); }
}
function editClass(id) {
  const c = CLASSES.find(x => x.id === id);
  if (!c) return;
  openModal(`<h2>تعديل الفصل</h2><div class="sub">${esc(c.code)}</div>
    <div class="msg" id="mmsg"></div>
    ${field('رمز الفصل', `<input id="ec_code" value="${esc(c.code)}">`)}
    ${field('المرحلة', `<input id="ec_grade" value="${esc(c.grade || '')}">`)}
    ${field('الدور', `<select id="ec_floor">${floorOpts(c.floor)}</select>`)}
    ${panelActs(() => saveClass(c.id))}`);
}
async function saveClass(id) {
  try {
    await api('/admin/classes/' + id, { method:'PATCH', body:{
      code:$('ec_code').value, grade:$('ec_grade').value, floor:$('ec_floor').value } });
    closeModal(); tab('classes'); say('تم الحفظ', true);
  } catch (e) { msay(e.message); }
}
async function delClass(id) {
  const c = CLASSES.find(x => x.id === id) || {};
  if (!await UI.confirm(`حذف فصل «${c.code || ''}»؟`, { title:'حذف فصل', ok:'حذف', danger:true })) return;
  try { await api('/admin/classes/' + id, { method:'DELETE' }); tab('classes'); }
  catch (e) { say(e.message); }
}

/* ---------- students ---------- */
let S_FILTER = { q:'', class_id:'', point_id:'' };

RENDER.students = async () => {
  await refs();
  const qs = new URLSearchParams();
  if (S_FILTER.q) qs.set('q', S_FILTER.q);
  if (S_FILTER.class_id) qs.set('class_id', S_FILTER.class_id);
  if (S_FILTER.point_id) qs.set('point_id', S_FILTER.point_id);
  const list = await api('/admin/students?' + qs).catch(() => []);
  STUDENTS = list;

  $('view').innerHTML = `
    <div class="card">
      <div class="grid">
        <div><label>اسم الطالب</label><input id="s_name" placeholder="يوسف أحمد محمد"></div>
        <div><label>الفصل</label><select id="s_class">${classOpts()}</select></div>
        <div><label>نقطة الانتظار</label><select id="s_point">${pointOpts()}</select></div>
        <div><button class="b" data-click="addStudent">إضافة طالب</button></div>
      </div>
      <div class="hint">لإضافة عدد كبير دفعة واحدة استخدم <a href="#import" data-click="tab" data-args="import">الاستيراد</a>.</div>
    </div>

    <div class="card">
      <div class="grid">
        <div><label>بحث</label><input id="f_q" value="${esc(S_FILTER.q)}" placeholder="اسم الطالب"></div>
        <div><label>تصفية بالفصل</label><select id="f_class">
          <option value="">كل الفصول</option>${classOpts(Number(S_FILTER.class_id))}</select></div>
        <div><label>تصفية بالنقطة</label><select id="f_point">
          ${pointOpts(Number(S_FILTER.point_id), 'كل النقاط')}</select></div>
        <div><button class="b ghost" data-click="applyFilter">عرض</button></div>
      </div>
    </div>

    <div class="card">
      <table><thead><tr><th>الاسم</th><th>الفصل</th><th>نقطة الانتظار</th>
        <th>أولياء الأمور</th><th></th></tr></thead>
      <tbody>${list.map(s => `<tr>
        <td><b>${esc(s.full_name)}</b></td>
        <td>${esc(s.class_code)}</td>
        <td>${s.point_name ? esc(s.point_name) : '<span class="chip bad">غير محددة</span>'}</td>
        <td>${s.guardians.length
              ? s.guardians.map(g => `${esc(g.name)} <span class="muted">(${esc(g.relationship)})</span> ${linkChip(g)}`).join('<br>')
              : '<span class="chip warn">لا يوجد</span>'}</td>
        <td><div class="row-acts">
          <button class="b ghost sm" data-click="editStudent" data-args="${s.id}">تعديل</button>
          <button class="b danger sm" data-click="delStudent" data-args="${s.id}">حذف</button>
        </div></td></tr>`).join('') ||
        '<tr><td colspan="5" class="empty"><b>لا يوجد طلاب</b><p>أضف طالبًا أو استورد الكشف.</p></td></tr>'}
      </tbody></table>
      <div class="hint">${AR(list.length)} طالب</div>
    </div>`;
};

function applyFilter() {
  S_FILTER = { q:$('f_q').value.trim(), class_id:$('f_class').value, point_id:$('f_point').value };
  RENDER.students();
}
async function addStudent() {
  try {
    await api('/admin/students', { method:'POST', body:{
      full_name:$('s_name').value, class_id:$('s_class').value,
      point_id:$('s_point').value || null } });
    $('s_name').value = '';
    RENDER.students();
  } catch (e) { say(e.message); }
}
function editStudent(id) {
  const s = STUDENTS.find(x => x.id === id);
  if (!s) return;
  openModal(`<h2>تعديل الطالب</h2><div class="sub">${esc(s.full_name)}</div>
    <div class="msg" id="mmsg"></div>
    ${field('الاسم', `<input id="es_name" value="${esc(s.full_name)}">`)}
    ${field('الفصل', `<select id="es_class">${classOpts(s.class_id)}</select>`)}
    ${field('نقطة الانتظار', `<select id="es_point">${pointOpts(s.point_id)}</select>`)}
    ${field('ملاحظة (اختياري)', `<input id="es_note" value="${esc(s.note || '')}" placeholder="مثل: حساسية، لا يُسلَّم إلا للأم">`)}
    ${panelActs(() => saveStudent(s.id))}
    <h3>من يحق له الاستلام</h3>
    ${s.guardians.length ? s.guardians.map(g => `<div class="lrow">
      <div class="nm"><b>${esc(g.name)}</b> ${linkChip(g)}<br>
        <span class="muted">${esc(g.relationship)} · <span dir="ltr">${esc(g.phone)}</span></span></div>
      <button class="b danger sm" data-click="unlinkFromStudent" data-args="${g.guardian_id},${s.id}">إلغاء الربط</button>
    </div>`).join('') : '<div class="note">لا أحد مرتبط بهذا الطالب — لا يُسلَّم لأحد.</div>'}
    <div class="acts"><button class="b ghost" data-click="guardianFind" data-args="${s.id}">+ ربط ولي أمر أو مفوّض</button></div>`);
}
async function saveStudent(id) {
  try {
    await api('/admin/students/' + id, { method:'PATCH', body:{
      full_name:$('es_name').value, class_id:$('es_class').value,
      point_id:$('es_point').value || null, note:$('es_note').value } });
    closeModal(); await RENDER.students(); say('تم الحفظ', true);
  } catch (e) { msay(e.message); }
}
async function unlinkFromStudent(gid, sid) {
  const s = STUDENTS.find(x => x.id === sid) || { guardians: [] };
  const g = s.guardians.find(x => x.guardian_id === gid) || {};
  if (await UI.confirm(`لن يستطيع ${g.name || 'هذا الشخص'} طلب استلام ${s.full_name || 'الطالب'} بعد الآن.`,
                       { title:'إلغاء الربط', ok:'إلغاء الربط', cancel:'رجوع', danger:true })) {
    try { await api(`/admin/guardians/${gid}/link/${sid}`, { method:'DELETE' }); await RENDER.students(); }
    catch (e) { say(e.message); }
  }
  editStudent(sid);
}

/* linking from the student's side: find the guardian by name or phone */
function guardianFind(sid) {
  const s = STUDENTS.find(x => x.id === sid);
  if (!s) return;
  LINK = { gid: null, sid, from: 'student' };
  openModal(`<h2>ربط ولي أمر أو مفوّض</h2>
    <div class="sub">بـ ${esc(s.full_name)} — ابحث بالاسم أو رقم الهاتف</div>
    <div class="msg" id="mmsg"></div>
    <div id="lk_find">
      <label for="gq">الاسم أو الهاتف</label>
      <input id="gq" placeholder="مثل: أحمد عادل أو 010" autocomplete="off" data-input="drawGuardianPicks">
      <div class="picks" id="lk_list"><div class="none">اكتب حرفين على الأقل</div></div>
      <div class="hint">غير موجود؟ أضفه أولًا من صفحة أولياء الأمور.</div>
    </div>
    <div id="lk_rest" class="hide"></div>
    <div class="acts" id="lk_acts"><button class="b ghost" data-click="editStudent" data-args="${s.id}">رجوع</button></div>`);
  setTimeout(() => $('gq')?.focus(), 50);
}
async function drawGuardianPicks() {
  const term = $('gq').value.trim();
  clearTimeout(drawGuardianPicks.t);
  if (term.length < 2) { $('lk_list').innerHTML = '<div class="none">اكتب حرفين على الأقل</div>'; return; }
  drawGuardianPicks.t = setTimeout(async () => {
    const list = await api('/admin/guardians?q=' + encodeURIComponent(term)).catch(() => []);
    if (!$('lk_list') || $('gq').value.trim() !== term) return;
    GUARDIANS = list;
    $('lk_list').innerHTML = list.slice(0, 30).map(g => {
      const has = g.children.some(k => k.student_id === LINK.sid);
      return `<button ${has ? 'disabled' : ''} data-click="pickGuardian" data-args="${g.id}">
        <span class="nm"><b>${esc(g.full_name)}</b><br>
          <span class="muted" dir="ltr">${esc(g.phone)}</span>
          <span class="muted"> · ${g.children.length ? 'مرتبط بـ' + esc(g.children.map(k => k.name.split(' ')[0]).join('، ')) : 'غير مرتبط'}</span></span>
        ${has ? '<span class="chip ok">مرتبط بالفعل</span>' : '<span class="muted">اختيار ‹</span>'}</button>`;
    }).join('') || '<div class="none">لا يوجد ولي أمر بهذا الاسم أو الرقم</div>';
  }, 250);
}
function pickGuardian(gid) {
  const g = GUARDIANS.find(x => x.id === gid);
  if (!g) return;
  LINK.gid = gid;
  linkForm(g.full_name);
}
async function delStudent(id) {
  const s = STUDENTS.find(x => x.id === id) || {};
  if (!await UI.confirm(`حذف «${s.full_name || ''}» من الكشف؟ يُحفظ سجله السابق.`,
                        { title:'حذف طالب', ok:'حذف', danger:true })) return;
  try { await api('/admin/students/' + id, { method:'DELETE' }); RENDER.students(); }
  catch (e) { say(e.message); }
}

/* ---------- guardians ---------- */
let G_Q = '';

RENDER.guardians = async () => {
  await refs();
  const list = await api('/admin/guardians?q=' + encodeURIComponent(G_Q)).catch(() => []);
  GUARDIANS = list;
  STUDENTS = await api('/admin/students').catch(() => []);

  $('view').innerHTML = `
    <div class="card">
      <div class="grid">
        <div><label>اسم ولي الأمر</label><input id="g_name" placeholder="أحمد محمد علي"></div>
        <div><label>رقم الهاتف</label>
          <input id="g_phone" dir="ltr" inputmode="numeric" maxlength="11"
                 autocomplete="off" placeholder="01012345678"></div>
        <div><button class="b" data-click="addGuardian">إضافة ولي أمر</button></div>
      </div>
      <div class="hint">بعد الإضافة اربطه بأبنائه — أو بطالب يستلمه بتفويض من أهله — ثم أرسل له رابط التسجيل لمرة واحدة.</div>
    </div>

    <div class="card">
      <div class="grid">
        <div><label>بحث</label><input id="g_q" value="${esc(G_Q)}" placeholder="اسم أو رقم"></div>
        <div><button class="b ghost" data-click="searchGuardians">عرض</button></div>
      </div>
    </div>

    ${list.map(g => `<div class="card gcard">
      <div class="ghead">
        <div class="who"><b>${esc(g.full_name)}</b>
          <span dir="ltr">${esc(g.phone)}</span></div>
        ${g.self_registered ? '<span class="chip off">سجّل بنفسه</span>' : ''}
        ${!g.active ? '<span class="chip off">موقوف</span>'
          : g.locked_until && new Date(g.locked_until) > new Date() ? '<span class="chip bad">مقفل مؤقتًا — أخطأ الرمز</span>'
          : g.registered ? '<span class="chip ok">مُفعّل</span>'
          : '<span class="chip warn">لم يسجّل</span>'}
      </div>
      <div class="kids">${g.children.length ? g.children.map(k => `<div class="kid">
          <div class="nm"><b>${esc(k.name)}</b> ${linkChip(k)}<br>
            <span class="muted">${esc(k.class_code)} · ${esc(k.relationship)}</span></div>
          <button class="b danger sm" title="إلغاء الربط" data-click="unlink" data-args="${g.id},${k.student_id}">إلغاء الربط</button>
        </div>`).join('') : '<span class="chip warn">غير مرتبط بأي طالب</span>'}</div>
      <div class="row-acts">
        <button class="b sm" data-click="linkDialog" data-args="${g.id}">ربط طالب</button>
        <button class="b ghost sm" data-click="editGuardian" data-args="${g.id}">تعديل</button>
        ${g.registered
          ? `<button class="b ghost sm" data-click="resetPin" data-args="${g.id}">نسي الرمز السري</button>`
          : `<button class="b ghost sm" data-click="sendLink" data-args="${g.id}">رابط التسجيل</button>`}
        <button class="b danger sm" data-click="delGuardian" data-args="${g.id}">حذف</button>
      </div></div>`).join('') ||
      '<div class="card empty"><b>لا يوجد أولياء أمور</b><p>أضف واحدًا أو استورد الكشف.</p></div>'}
    <div class="hint">${AR(list.length)} ولي أمر</div>`;
};

const PHONE_RE = /^01[0125][0-9]{8}$/;
function validPhone(el) {
  if (!el) return true;
  const ok = PHONE_RE.test(el.value.trim());
  el.style.borderColor = ok ? '' : 'var(--alert)';
  return ok;
}

async function addGuardian() {
  if (!validPhone($('g_phone'))) return say('bad_phone');
  try {
    await api('/admin/guardians', { method:'POST', body:{
      full_name:$('g_name').value, phone:$('g_phone').value } });
    $('g_name').value = ''; $('g_phone').value = '';
    RENDER.guardians();
  } catch (e) { say(e.message); }
}

/* ---------- dialog ---------- */
function openModal(html) { UI.open(html); }
function closeModal() { UI.close(); }
const msay = t => { const m = $('mmsg'); if (!m) return say(t);
  m.textContent = ERRORS[t] || t; m.className = 'msg err'; };

/* Arabic names are typed many ways: أ/إ/آ/ا, ة/ه, ى/ي, with or without
   diacritics. Compare a folded form so «عمرو عبد الشافي» finds «عمرو عبدالشافي». */
const fold = t => String(t || '')
  .replace(/[\u064B-\u0652\u0640]/g, '').replace(/[أإآ]/g, 'ا')
  .replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, '');
const words = t => String(t || '').trim().split(/\s+/).map(fold).filter(Boolean);

/* who a link is: a parent/guardian, or someone the family authorised */
const RELATIONS = {
  primary:    ['الأب', 'الأم', 'الجد', 'الجدة', 'العم', 'العمة', 'الخال', 'الخالة', 'الأخ', 'الأخت'],
  authorized: ['مفوّض — صديق العائلة', 'مفوّض — قريب', 'مفوّض — السائق', 'مفوّض — المربية']
};
const relOptions = (sel = 'الأب') => `
  <optgroup label="ولي أمر">${RELATIONS.primary.map(r =>
    `<option data-role="primary" ${r === sel ? 'selected' : ''}>${r}</option>`).join('')}</optgroup>
  <optgroup label="مفوّض بالاستلام (ليس ولي أمر)">${RELATIONS.authorized.map(r =>
    `<option data-role="authorized" ${r === sel ? 'selected' : ''}>${r}</option>`).join('')}</optgroup>`;
const relRole = el => el?.selectedOptions[0]?.dataset.role === 'authorized' ? 'authorized' : 'primary';

const gCount = n => !n ? 'بلا ولي أمر' : n === 1 ? 'له ولي أمر واحد' : n === 2 ? 'له وليّا أمر' : 'له ' + AR(n) + ' أولياء أمور';

function linkChip(k) {
  if (k.role !== 'authorized') return '';
  if (k.expired) return '<span class="chip bad">تفويض منتهٍ</span>';
  return `<span class="chip warn">مفوّض${k.expires_on ? ' حتى ' + esc(k.expires_on) : ''}</span>`;
}

let LINK = null;   /* { gid, sid, from } while a link panel is open */

const kindName = k => k === 'bus' ? 'باصات' : k === 'parent' ? 'انصراف أولياء الأمور' : 'أخرى';
/* the building's floors — one list for adding, editing and showing a class */
const FLOORS = ['الأرضي', 'الأول', 'الثاني', 'الثالث'];
const floorName = f => FLOORS[f] ?? 'الدور ' + AR(f);
const floorOpts = (sel = 0) => {
  const list = FLOORS.map((_, f) => f);
  if (Number.isInteger(sel) && !list.includes(sel)) list.push(sel);   /* keep an old value visible */
  return list.map(f => `<option value="${f}" ${f === sel ? 'selected' : ''}>${floorName(f)}</option>`).join('');
};
const sel = (cur, pairs) => pairs.map(([v, t]) =>
  `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${t}</option>`).join('');
const field = (label, html) => `<div class="field"><label>${label}</label>${html}</div>`;
/* the open panel's save action — set by each editor, so the button's
   handler stays a fixed string (no text ever reaches an inline handler) */
let PANEL_SAVE = () => {};
const panelActs = (save) => { PANEL_SAVE = save; return `<div class="acts">
  <button class="b" data-click="panelSave">حفظ</button>
  <button class="b ghost" data-click="closeModal">إغلاق</button></div>`; };

function linkDialog(gid) {
  const g = GUARDIANS.find(x => x.id === gid);
  if (!g) return;
  if (!STUDENTS.length) return say('أضف الطلاب أولًا');
  LINK = { gid, sid: null, from: 'guardian' };
  openModal(`
    <h2>ربط طالب</h2>
    <div class="sub">بـ ${esc(g.full_name)} — ابحث عن الطالب ثم اختر صلته به</div>
    <div class="msg" id="mmsg"></div>
    <div id="lk_find">
      <label for="lk_q">اسم الطالب</label>
      <input id="lk_q" placeholder="اكتب جزءًا من الاسم، مثل: عمرو عبد" autocomplete="off" data-input="drawPicks">
      <div class="picks" id="lk_list"></div>
    </div>
    <div id="lk_rest" class="hide"></div>
    <div class="acts" id="lk_acts">
      <button class="b ghost" data-click="closeModal">إغلاق</button>
    </div>`);
  drawPicks();
  setTimeout(() => $('lk_q')?.focus(), 50);
}

function drawPicks() {
  const g = GUARDIANS.find(x => x.id === LINK.gid) || { children: [] };
  const mine = new Set(g.children.map(k => k.student_id));
  const ws = words($('lk_q').value);
  if (!ws.length) {
    $('lk_list').innerHTML = `<div class="none">اكتب حرفين على الأقل من اسم الطالب</div>`;
    return;
  }
  const hits = STUDENTS.filter(s => { const n = fold(s.full_name); return ws.every(w => n.includes(w)); });
  $('lk_list').innerHTML = hits.slice(0, 40).map(s => `
    <button ${mine.has(s.id) ? 'disabled' : ''} data-click="pickStudent" data-args="${s.id}">
      <span class="nm"><b>${esc(s.full_name)}</b><br>
        <span class="muted">${esc(s.class_code)}${s.point_name ? ' · ' + esc(s.point_name) : ''}
         · ${gCount(s.guardians.length)}</span></span>
      ${mine.has(s.id) ? '<span class="chip ok">مرتبط بالفعل</span>' : '<span class="muted">اختيار ‹</span>'}
    </button>`).join('')
    || `<div class="none">لا يوجد طالب بهذا الاسم</div>`;
}

function pickStudent(sid) {
  const s = STUDENTS.find(x => x.id === sid);
  if (!s) return;
  LINK.sid = sid;
  linkForm(s.full_name + ' — ' + s.class_code);
}

/* the relationship step, whichever side the link started from */
function linkForm(chosenName) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  $('lk_find').classList.add('hide');
  $('lk_rest').classList.remove('hide');
  $('lk_rest').innerHTML = `
    <div class="chosen field"><b>${esc(chosenName)}</b>
      <button class="b ghost sm" data-click="backToFind">تغيير</button></div>
    <div class="field"><label for="lk_rel">الصلة بالطالب</label>
      <select id="lk_rel" data-change="relChanged">${relOptions()}</select></div>
    <div id="lk_auth" class="hide">
      <div class="field"><label for="lk_exp">ينتهي التفويض بعد يوم (اختياري)</label>
        <input id="lk_exp" type="date" min="${today}" dir="ltr">
        <div class="hint">اتركه فارغًا ليبقى التفويض قائمًا حتى تلغيه.</div></div>
      <div class="note">المفوّض يستطيع طلب استلام هذا الطالب فقط، ويظهر للمشرفين بعلامة «مفوّض».
        احتفظ بموافقة مكتوبة من ولي أمر الطالب.</div>
    </div>`;
  $('lk_acts').innerHTML = `
    <button class="b" data-click="saveLink">ربط</button>
    <button class="b ghost" data-click="closeModal">إلغاء</button>`;
}

function backToFind() {
  if (LINK.from === 'student') return guardianFind(LINK.sid);
  LINK.sid = null;
  $('lk_rest').classList.add('hide');
  $('lk_find').classList.remove('hide');
  $('lk_acts').innerHTML = `<button class="b ghost" data-click="closeModal">إغلاق</button>`;
  $('lk_q').focus();
}

function relChanged() {
  $('lk_auth').classList.toggle('hide', relRole($('lk_rel')) !== 'authorized');
}

async function saveLink() {
  const el = $('lk_rel');
  const role = relRole(el);
  try {
    await api('/admin/guardians/' + LINK.gid + '/link', { method:'POST', body:{
      student_id: LINK.sid, relationship: el.value, role,
      expires_on: role === 'authorized' ? ($('lk_exp').value || null) : null } });
    if (LINK.from === 'student') { const sid = LINK.sid; await RENDER.students(); editStudent(sid); say('تم الربط', true); return; }
    closeModal();
    await RENDER.guardians();
    say('تم الربط', true);
  } catch (e) { msay(e.message); }
}

async function unlink(gid, sid) {
  const g = GUARDIANS.find(x => x.id === gid) || { children: [] };
  const k = g.children.find(x => x.student_id === sid) || {};
  if (!await UI.confirm(`لن يستطيع ${g.full_name || 'ولي الأمر'} طلب استلام ${k.name || 'هذا الطالب'} بعد الآن.`,
                        { title:'إلغاء الربط', ok:'إلغاء الربط', cancel:'رجوع', danger:true })) return;
  try { await api(`/admin/guardians/${gid}/link/${sid}`, { method:'DELETE' }); RENDER.guardians(); }
  catch (e) { say(e.message); }
}

function editGuardian(id) {
  const g = GUARDIANS.find(x => x.id === id);
  if (!g) return;
  openModal(`<h2>تعديل بيانات ولي الأمر</h2><div class="sub">${esc(g.full_name)}</div>
    <div class="msg" id="mmsg"></div>
    ${field('الاسم', `<input id="eg_name" value="${esc(g.full_name)}">`)}
    ${field('رقم الهاتف', `<input id="eg_phone" value="${esc(g.phone)}" dir="ltr" inputmode="numeric" maxlength="11">`)}
    ${field('الحالة', `<select id="eg_active">${sel(g.active ? 1 : 0, [[1, 'نشط'], [0, 'موقوف — لا يستطيع طلب الاستلام']])}</select>`)}
    <div class="hint">تغيير الرقم لا يغيّر الرمز السري؛ يدخل ولي الأمر بالرقم الجديد.</div>
    ${panelActs(() => saveGuardian(g.id))}`);
}
async function saveGuardian(id) {
  if (!validPhone($('eg_phone'))) return msay('bad_phone');
  try {
    await api('/admin/guardians/' + id, { method:'PATCH', body:{
      full_name:$('eg_name').value, phone:$('eg_phone').value, active:$('eg_active').value === '1' } });
    closeModal(); await RENDER.guardians(); say('تم الحفظ', true);
  } catch (e) { msay(e.message); }
}

async function sendLink(gid) {
  try {
    const r = await api('/admin/guardians/' + gid + '/token', { method:'POST' });
    linkPanel(gid, r, 'رابط التسجيل', 'أي رابط سابق له لم يُستخدم أُلغي.');
  } catch (e) { say(e.message); }
}

async function resetPin(gid) {
  const g = GUARDIANS.find(x => x.id === gid) || {};
  if (!await UI.confirm(`سيتوقف رمز ${g.full_name || 'ولي الأمر'} الحالي، ويُسجَّل خروجه من كل الهواتف، `
                        + 'ثم ترسل له رابطًا جديدًا يختار به رمزًا جديدًا.',
                        { title:'نسي الرمز السري', ok:'إعادة التعيين', cancel:'رجوع' })) return;
  try {
    const r = await api('/admin/guardians/' + gid + '/reset', { method:'POST' });
    await RENDER.guardians();
    linkPanel(gid, r, 'رابط رمز جديد', 'الرمز القديم لم يعد يعمل، وخرج من كل الهواتف.');
  } catch (e) { say(e.message); }
}

/* show a one-time link with copy and WhatsApp — used for first registration and PIN resets */
function linkPanel(gid, r, title, note) {
  const g = GUARDIANS.find(x => x.id === gid) || {};
  const hours = r.hours || 48;
  const url = location.origin + r.link;
  const text = `السلام عليكم، هذا رابط ${title === 'رابط التسجيل' ? 'تسجيلك' : 'اختيار رمز سري جديد'} في تطبيق استلام الطلاب — أكاديمية ثمار. `
             + `افتحه واختر رمزًا سريًا من ٤ أرقام (صالح ${AR(hours)} ساعة):\n${url}`;
  const wa = /^01\d{9}$/.test(g.phone || '')
    ? 'https://wa.me/2' + g.phone + '?text=' + encodeURIComponent(text) : '';
  openModal(`<h2>${esc(title)}</h2>
    <div class="sub">لـ ${esc(g.full_name || '')} — صالح لمرة واحدة خلال ${AR(hours)} ساعة. ${esc(note)}</div>
    <div class="linkbox" id="lnk">${esc(url)}</div>
    <div class="acts">
      ${wa ? `<a class="wa" href="${esc(wa)}" target="_blank" rel="noopener">إرسال عبر واتساب</a>` : ''}
      <button class="b ghost" data-click="copyLink">نسخ الرابط</button>
    </div>
    <div class="acts"><button class="b ghost" data-click="closeModal">إغلاق</button></div>`);
}
function copyLink() {
  const t = $('lnk')?.textContent || '';
  copyText(t);
  say('تم نسخ الرابط', true);
}

async function delGuardian(id) {
  const g = GUARDIANS.find(x => x.id === id) || {};
  if (!await UI.confirm(`حذف ${g.full_name || 'ولي الأمر'}؟ سيُلغى ربطه بكل الطلاب.`,
                        { title:'حذف ولي أمر', ok:'حذف', danger:true })) return;
  try { await api('/admin/guardians/' + id, { method:'DELETE' }); RENDER.guardians(); }
  catch (e) { say(e.message); }
}

function copyText(t) {
  try { navigator.clipboard.writeText(t); } catch (e) {}
}

/* digits only on phone fields */
document.addEventListener('input', e => {
  const t = e.target;
  if (!t.id || t.id !== 'g_phone') return;
  const clean = t.value.replace(/\D/g, '').slice(0, 11);
  if (clean !== t.value) t.value = clean;
  t.style.borderColor = (clean === '' || PHONE_RE.test(clean)) ? '' : 'var(--marigold)';
});

/* ---------- registration requests ---------- */
/* A parent's form is only a claim. Each typed child is matched here to a
   real student, and approval is the academy asserting the relationship. */
let RQ_TAB = 'pending', RQ_ROWS = [], RQ_CANDIDATES = {};

RENDER.requests = async () => {
  await refs();
  const rows = await api('/requests/?status=' + RQ_TAB).catch(() => []);
  const classIds = [...new Set(rows.flatMap(r => (r.children || []).map(k => k.class_id)))];
  await Promise.all(classIds.map(async id => {
    if (!RQ_CANDIDATES[id]) RQ_CANDIDATES[id] = await api('/requests/candidates?class_id=' + id).catch(() => []);
  }));
  RQ_ROWS = rows;
  await pendingCount();

  $('view').innerHTML = `
    <div class="rq-tabs">
      <button class="${RQ_TAB === 'pending' ? 'on' : ''}" data-click="rqTab" data-args="pending">قيد المراجعة${PENDING ? ' (' + AR(PENDING) + ')' : ''}</button>
      <button class="${RQ_TAB === 'approved' ? 'on' : ''}" data-click="rqTab" data-args="approved">معتمدة</button>
      <button class="${RQ_TAB === 'rejected' ? 'on' : ''}" data-click="rqTab" data-args="rejected">مرفوضة</button>
    </div>
    ${rows.length ? rows.map(rqCard).join('') : `<div class="card empty">
      <b>${RQ_TAB === 'pending' ? 'لا توجد طلبات قيد المراجعة' : 'لا توجد طلبات هنا'}</b>
      <p>${RQ_TAB === 'pending' ? 'ستظهر هنا طلبات أولياء الأمور الذين سجّلوا بأنفسهم.' : ''}</p></div>`}`;
};

function rqTab(t) { RQ_TAB = t; RENDER.requests(); }

const rqClass = id => { const c = CLASSES.find(x => x.id === id);
  return c ? esc(c.code) + (c.grade ? ' — ' + esc(c.grade) : '') : 'فصل غير معروف'; };

function rqCard(r) {
  const kids = r.children || [];
  const pending = r.status === 'pending';
  const head = `<div class="top"><div class="who"><b>${esc(r.full_name)}</b>
      <span dir="ltr" style="text-align:right">${esc(r.phone)}</span></div>
    ${r.status === 'approved' ? '<span class="chip ok">معتمد</span>'
      : r.status === 'rejected' ? '<span class="chip bad">مرفوض</span>'
      : '<span class="chip warn">قيد المراجعة</span>'}</div>`;

  if (!pending) return `<div class="card rq">${head}
    ${kids.map(k => `<div class="claim"><div class="said">${esc(k.name)} <em>— ${rqClass(k.class_id)}</em></div></div>`).join('')}
    ${r.reject_reason ? `<div class="note" style="margin-bottom:12px"><b>سبب الرفض:</b> ${esc(r.reject_reason)}</div>` : ''}
    <div class="foot"><span class="muted">${r.reviewed_by ? 'راجعه ' + esc(r.reviewed_by) : ''}
      ${r.reviewed_at ? ' · ' + when(r.reviewed_at) : ''}
      ${Number(r.linked) ? ' · مرتبط بعدد ' + AR(r.linked) + ' من الطلاب' : ''}</span></div></div>`;

  const claims = kids.map((k, i) => {
    const list = RQ_CANDIDATES[k.class_id] || [];
    const guess = rqGuess(k.name, list);
    return `<div class="claim">
      <div class="said">كتب: ${esc(k.name)} <em>— ${rqClass(k.class_id)}</em></div>
      <div class="two">
        <div><label>الطالب في كشف الأكاديمية</label>
          <select id="rs_${r.id}_${i}"><option value="">— لم أجده —</option>
            ${list.map(s => `<option value="${s.id}" ${s.id === guess ? 'selected' : ''}>${esc(s.full_name)} — ${gCount(Number(s.guardians))}</option>`).join('')}
          </select></div>
        <div><label>صلة القرابة</label><select id="rr_${r.id}_${i}">${relOptions()}</select></div>
      </div></div>`;
  }).join('');

  return `<div class="card rq pending">${head}${claims}
    <div class="note">اتصل بالرقم وتأكد من صلة هذا الشخص بالطالب قبل الاعتماد. الاعتماد يمنحه حق طلب الاستلام.</div>
    <div class="foot">
      <button class="b go" data-click="rqApprove" data-args="${r.id}">اعتماد وربط الطلاب</button>
      <button class="b danger" data-click="rqReject" data-args="${r.id}">رفض</button>
      <button class="b ghost" data-click="rqDrop" data-args="${r.id}">حذف الطلب والحساب</button>
      <span class="muted">قُدّم ${when(r.created_at)}</span>
    </div></div>`;
}

/* the closest name in the claimed class as a default — the admin confirms it */
function rqGuess(name, list) {
  const ws = words(name).filter(w => w.length > 2);
  let best = null, score = 0;
  list.forEach(s => {
    const n = fold(s.full_name);
    let sc = ws.reduce((a, w) => a + (n.includes(w) ? 1 : 0), 0);
    if (n === fold(name)) sc += 5;
    if (sc > score) { score = sc; best = s.id; }
  });
  return score >= 2 ? best : null;
}

async function rqApprove(id) {
  const r = RQ_ROWS.find(x => x.id === id);
  if (!r) return;
  const n = (r.children || []).length, links = [];
  for (let i = 0; i < n; i++) {
    const sid = $(`rs_${id}_${i}`)?.value, rel = $(`rr_${id}_${i}`);
    if (sid) links.push({ student_id: Number(sid), relationship: rel.value, role: relRole(rel) });
  }
  if (!links.length) return say('links_required');
  const part = links.length < n ? `سيُربط ${AR(links.length)} من ${AR(n)} فقط.\n` : '';
  if (!await UI.confirm(part + `سيتمكن ${r.full_name} من طلب استلام ${links.length === 1 ? 'هذا الطالب' : 'هؤلاء الطلاب'}.`,
                        { title:'اعتماد الطلب', ok:'اعتماد', cancel:'رجوع' })) return;
  try { await api(`/requests/${id}/approve`, { method:'POST', body:{ links } });
        await RENDER.requests(); say('تم الاعتماد', true); }
  catch (e) { say(e.message); }
}

async function rqReject(id) {
  const r = RQ_ROWS.find(x => x.id === id) || {};
  const reason = await UI.ask({ title:'رفض الطلب', text:`طلب ${r.full_name || ''}`,
    label:'سبب الرفض — سيظهر لولي الأمر داخل التطبيق', multiline:true, min:3,
    minMsg:'اكتب سببًا واضحًا (٣ أحرف على الأقل)', ok:'رفض', danger:true,
    placeholder:'مثل: لم نجد الطالب في هذا الفصل — تواصل مع الإدارة' });
  if (reason === null) return;
  try { await api(`/requests/${id}/reject`, { method:'POST', body:{ reason } });
        await RENDER.requests(); say('تم الرفض', true); }
  catch (e) { say(e.message); }
}

async function rqDrop(id) {
  const r = RQ_ROWS.find(x => x.id === id) || {};
  if (!await UI.confirm(`حذف طلب ${r.full_name || ''} وحسابه نهائيًا؟\nيُستخدم للطلبات غير الجادة فقط.`,
                        { title:'حذف الطلب', ok:'حذف', danger:true })) return;
  try { await api('/requests/' + id, { method:'DELETE' }); await RENDER.requests(); say('تم الحذف', true); }
  catch (e) { say(e.message); }
}

/* ---------- import ---------- */
/* Paste from Excel, review, then save. Nothing is written until «تأكيد الحفظ». */
let IM_TAB = 'students', IM_ROWS = [];
const IM_WHY = {
  duplicate:'مسجل بالفعل', no_class:'لم يُذكر الفصل',
  no_point:'نقطة غير معروفة — سيُحفظ بلا نقطة', new_class:'فصل جديد — سيُنشأ',
  bad_phone:'رقم غير صحيح'
};

RENDER.import = async () => {
  const st = IM_TAB === 'students';
  $('view').innerHTML = `
    <div class="rq-tabs">
      <button class="${st ? 'on' : ''}" data-click="imTab" data-args="students">الطلاب</button>
      <button class="${st ? '' : 'on'}" data-click="imTab" data-args="guardians">أولياء الأمور</button>
    </div>
    <div class="card">
      <p class="muted" style="line-height:1.8;margin-bottom:12px">الصق البيانات من الإكسل أو اكتبها سطرًا لكل
        ${st ? 'طالب' : 'ولي أمر'}. ستُعرض مراجعة قبل الحفظ، ولن يُحفظ شيء حتى تضغط «تأكيد الحفظ».</p>
      <div class="sample">${st
        ? 'الاسم، الفصل، نقطة الانتظار (اختيارية):<br>يوسف أحمد محمد، G4-عمر بن الخطاب، نقطة تجمع ١<br>سارة خالد إبراهيم، Kg1-انس بن مالك'
        : 'الاسم، رقم الهاتف:<br>أحمد محمد علي، 01012345678<br>منى سعيد، 01122223344'}</div>
      <textarea class="bulk" id="im_data" placeholder="الصق البيانات هنا"></textarea>
      <div class="hint">${st
        ? 'الفاصلة أو علامة الجدولة تفصل بين الحقول. الفصل غير الموجود يُنشأ بعد موافقتك. نقطة الانتظار اختيارية ويجب أن تطابق اسمًا موجودًا. الطالب المسجل بنفس الاسم والفصل يُتجاهل.'
        : 'بعد الاستيراد اربط كل ولي أمر بأبنائه من «أولياء الأمور»، ثم أرسل له رابط التسجيل.'}</div>
      <div class="row-acts" style="margin-top:14px">
        <button class="b" data-click="imPreview">مراجعة</button>
        <button class="b ghost" data-click="imClear">مسح</button>
      </div>
    </div>
    <div id="im_out"></div>`;
};

function imTab(t) { IM_TAB = t; IM_ROWS = []; RENDER.import(); }
function imClear() { $('im_data').value = ''; $('im_out').innerHTML = ''; }

function imParse() {
  return $('im_data').value.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const p = l.split(/[،,\t;]+/).map(x => x.trim()).filter(Boolean);
    return IM_TAB === 'students'
      ? { name: p[0] || '', class_code: p[1] || '', point: p[2] || '' }
      : { name: p[0] || '', phone: p[1] || '' };
  }).filter(r => r.name);
}

async function imPreview() {
  const rows = imParse();
  if (!rows.length) return say('no_rows');
  const st = IM_TAB === 'students';
  try {
    const d = await api(`/admin/${IM_TAB}/import`, { method:'POST', body:{ rows, commit:false } });
    IM_ROWS = rows;
    const p = d.preview;
    const okCount = p.filter(r => r.ok || r.why === 'new_class').length;
    $('im_out').innerHTML = `
      <div class="card">
        <h2>مراجعة — ${AR(okCount)} من ${AR(p.length)} جاهز للحفظ</h2>
        ${d.new_classes && d.new_classes.length
          ? `<div class="note" style="margin-bottom:12px">سيتم إنشاء الفصول: ${d.new_classes.map(esc).join('، ')}</div>` : ''}
        <table><thead><tr><th>#</th><th>الاسم</th><th>الحالة</th><th>${st ? 'الفصل' : 'الهاتف'}</th>
          ${st ? '<th>نقطة الانتظار</th>' : ''}</tr></thead><tbody>
        ${p.map((r, i) => `<tr>
          <td>${AR(i + 1)}</td><td>${esc(r.name)}</td>
          <td>${r.ok ? '<span class="chip ok">جاهز</span>'
               : r.why === 'new_class' ? '<span class="chip warn">فصل جديد</span>'
               : `<span class="chip bad">${esc(IM_WHY[r.why] || 'يُتجاهل')}</span>`}</td>
          <td dir="${st ? 'rtl' : 'ltr'}" style="text-align:right">${esc(r.class_code || r.phone || '—')}</td>
          ${st ? `<td>${r.point ? (r.bad_point ? `<span class="chip bad">${esc(r.point)} — غير موجودة</span>` : esc(r.point))
                               : '<span class="chip warn">—</span>'}</td>` : ''}
        </tr>`).join('')}
        </tbody></table>
        <div class="row-acts" style="margin-top:16px">
          <button class="b go" id="im_commit" data-click="imCommit">تأكيد الحفظ (${AR(okCount)})</button>
          <button class="b ghost" data-click="imCancel">إلغاء</button>
        </div>
        <div class="hint">الصفوف المرفوضة تُتجاهل ولا توقف الباقي.</div>
      </div>`;
  } catch (e) { say(e.message); }
}

async function imCommit() {
  const btn = $('im_commit'); btn.disabled = true; btn.textContent = 'جارٍ الحفظ…';
  try {
    const d = await api(`/admin/${IM_TAB}/import`, { method:'POST', body:{ rows: IM_ROWS, commit:true } });
    imClear();
    say(`تم حفظ ${AR(d.added)}`
        + (d.placed ? ` · ${AR(d.placed)} بنقطة انتظار` : '')
        + (d.classes_created ? ` · أُنشئ ${AR(d.classes_created)} فصلًا` : ''), true);
  } catch (e) { say(e.message); btn.disabled = false; btn.textContent = 'تأكيد الحفظ'; }
}

/* ---------- staff ---------- */
RENDER.staff = async () => {
  await refs();
  const list = await api('/admin/staff').catch(() => []);
  STAFF = list;
  $('view').innerHTML = `
    <div class="card">
      <div class="grid">
        <div><label>الاسم</label><input id="st_name" placeholder="منى سعيد"></div>
        <div><label>اسم المستخدم</label>
          <input id="st_user" dir="ltr" autocapitalize="off" placeholder="mona"></div>
        <div><label>الصلاحية</label><select id="st_role">
          <option value="floor">مشرف نقطة انتظار</option>
          <option value="gate">مشرف البوابة</option>
          <option value="admin">إدارة</option></select></div>
        <div><label>كلمة مرور مؤقتة</label><input id="st_pass" type="text" dir="ltr" autocomplete="off"></div>
        <div><button class="b" data-click="addStaff">إضافة مشرف</button></div>
      </div>
      <label style="margin-top:14px">النقاط التي يشرف عليها</label>
      <div class="checks">${POINTS.map(p =>
        `<label><input type="checkbox" class="stpt" value="${p.id}"> ${esc(p.name)}</label>`).join('')
        || '<span class="muted">أضف نقاط الانتظار أولًا.</span>'}</div>
      <div class="hint">لكل مشرفة حساب باسمها. كلمة المرور هنا مؤقتة: أرسلها لها، وعند أول دخول يُطلب منها اختيار كلمة مرور خاصة بها.
        الدخول ممكن من أي جهاز، والسجل يحفظ من نفّذ كل عملية.</div>
    </div>

    <div class="card">
      <table><thead><tr><th>المستخدم</th><th>الاسم</th><th>الصلاحية</th>
        <th>النقاط</th><th>الحالة</th><th></th></tr></thead>
      <tbody>${list.map(s => `<tr>
        <td dir="ltr" style="text-align:right"><b>${esc(s.username)}</b></td>
        <td>${esc(s.full_name)}</td>
        <td>${s.role === 'admin' ? 'إدارة' : s.role === 'gate' ? 'البوابة' : 'نقطة انتظار'}</td>
        <td>${(s.points || []).map(id => esc((POINTS.find(p => p.id === id) || {}).name || '—')).join('، ') || '—'}</td>
        <td>${!s.active ? '<span class="chip off">موقوف</span>'
             : s.must_change_password ? '<span class="chip warn">بانتظار تغيير كلمة المرور</span>'
             : '<span class="chip ok">نشط</span>'}</td>
        <td><div class="row-acts">
          <button class="b ghost sm" data-click="editStaff" data-args="${s.id}">تعديل</button>
          <button class="b ghost sm" data-click="resetPass" data-args="${s.id}">كلمة مرور</button>
          <button class="b danger sm" data-click="delStaff" data-args="${s.id}">حذف</button>
        </div></td></tr>`).join('')}
      </tbody></table>
    </div>`;
};

async function addStaff() {
  const points = [...document.querySelectorAll('.stpt:checked')].map(c => Number(c.value));
  try {
    await api('/admin/staff', { method:'POST', body:{
      full_name:$('st_name').value, username:$('st_user').value,
      role:$('st_role').value, password:$('st_pass').value, points } });
    await tab('staff');
    say('تمت إضافة الحساب — أرسل له اسم المستخدم وكلمة المرور المؤقتة؛ سيختار كلمة مرور خاصة عند أول دخول', true);
  } catch (e) { say(e.message); }
}
function editStaff(id) {
  const s = STAFF.find(x => x.id === id);
  if (!s) return;
  openModal(`<h2>تعديل المشرف</h2><div class="sub" dir="ltr" style="text-align:right">${esc(s.username)}</div>
    <div class="msg" id="mmsg"></div>
    ${field('الاسم', `<input id="ef_name" value="${esc(s.full_name)}">`)}
    ${field('الصلاحية', `<select id="ef_role">${sel(s.role, [['floor', 'مشرف نقطة انتظار'], ['gate', 'مشرف البوابة'], ['admin', 'إدارة']])}</select>`)}
    <div class="field"><label>النقاط التي يشرف عليها</label>
      <div class="checks">${POINTS.map(p => `<label><input type="checkbox" class="efpt" value="${p.id}"
        ${(s.points || []).includes(p.id) ? 'checked' : ''}> ${esc(p.name)}</label>`).join('')}</div></div>
    ${field('الحالة', `<select id="ef_active">${sel(s.active ? 1 : 0, [[1, 'نشط'], [0, 'موقوف — لا يستطيع الدخول']])}</select>`)}
    ${panelActs(() => saveStaff(s.id))}`);
}
async function saveStaff(id) {
  const points = [...document.querySelectorAll('.efpt:checked')].map(c => Number(c.value));
  try {
    await api('/admin/staff/' + id, { method:'PATCH', body:{
      full_name:$('ef_name').value, role:$('ef_role').value, points,
      active:$('ef_active').value === '1' } });
    closeModal(); tab('staff'); say('تم الحفظ', true);
  } catch (e) { msay(e.message); }
}
async function resetPass(id) {
  const s = STAFF.find(x => x.id === id) || {};
  const password = await UI.ask({ title:'كلمة مرور مؤقتة جديدة',
    text:`${s.full_name || ''} — سيخرج من كل الأجهزة، وعند دخوله التالي يُطلب منه اختيار كلمة مرور خاصة به.`,
    label:'كلمة المرور المؤقتة (٦ أحرف على الأقل)', type:'text', min:6, dir:'ltr',
    minMsg:'كلمة المرور قصيرة (٦ أحرف على الأقل)', ok:'تغيير' });
  if (!password) return;
  try { await api(`/admin/staff/${id}/password`, { method:'POST', body:{ password } });
        tab('staff'); say('تم — أرسل له كلمة المرور المؤقتة', true); }
  catch (e) { say(e.message); }
}
async function delStaff(id) {
  const s = STAFF.find(x => x.id === id) || {};
  if (!await UI.confirm(`حذف حساب ${s.full_name || ''}؟ لن يستطيع الدخول بعد الآن.`,
                        { title:'حذف حساب', ok:'حذف', danger:true })) return;
  try { await api('/admin/staff/' + id, { method:'DELETE' }); tab('staff'); }
  catch (e) { say(e.message); }
}

/* ---------- reports ---------- */
RENDER.reports = async () => {
  await refs();
  const today = new Date().toISOString().slice(0, 10);
  const monthAgo = new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10);
  $('view').innerHTML = `
    <div class="card">
      <div class="grid">
        <div><label>من</label><input id="r_from" type="date" value="${monthAgo}"></div>
        <div><label>إلى</label><input id="r_to" type="date" value="${today}"></div>
        <div><label>نوع التقرير</label><select id="r_type">
          <option value="range">الطلاب والفصول</option>
          <option value="day">كشف يوم واحد</option></select></div>
        <div><label>الفصل</label><select id="r_class">
          <option value="">كل الفصول</option>${classOpts()}</select></div>
        <div><button class="b" data-click="runReport">عرض</button></div>
      </div>
    </div>
    <div class="card" id="rout"><div class="empty">اختر الفترة ثم اضغط «عرض».</div></div>`;
};

async function runReport() {
  const type = $('r_type').value;
  const out = $('rout');
  out.innerHTML = '<div class="empty">جارٍ التحميل…</div>';
  try {
    if (type === 'day') {
      const rows = await api('/admin/reports/day?date=' + $('r_to').value);
      out.innerHTML = `
        <div style="display:flex;gap:8px;margin-bottom:12px">
          <button class="b ghost sm" data-click="csv" data-args="day">تنزيل CSV</button></div>
        <table><thead><tr><th>الطالب</th><th>الفصل</th><th>النقطة</th><th>الحضور</th>
          <th>الانصراف</th><th>الوقت</th><th>استلمه</th></tr></thead><tbody>
        ${rows.map(r => `<tr>
          <td>${esc(r.student)}</td><td>${esc(r.class)}</td><td>${esc(r.point || '—')}</td>
          <td>${attChip(r.attendance)}</td>
          <td>${r.departure === 'bus' ? 'بالباص' : r.departure === 'guardian' ? 'ولي الأمر'
               : '<span class="chip off">لم ينصرف</span>'}</td>
          <td>${time(r.left_at)}</td><td>${esc(r.taken_by || '—')}</td></tr>`).join('')}
        </tbody></table>`;
      window._CSV = rows;
    } else {
      const qs = new URLSearchParams({ from:$('r_from').value, to:$('r_to').value });
      if ($('r_class').value) qs.set('class_id', $('r_class').value);
      const rows = await api('/admin/reports/range?' + qs);
      out.innerHTML = `
        <div style="display:flex;gap:8px;margin-bottom:12px">
          <button class="b ghost sm" data-click="csv" data-args="range">تنزيل CSV</button></div>
        <table><thead><tr><th>الطالب</th><th>الفصل</th><th>أيام الحضور</th>
          <th>تأخير الحضور</th><th>الغياب</th><th>بالباص</th><th>مع ولي الأمر</th></tr></thead><tbody>
        ${rows.map(r => `<tr>
          <td>${esc(r.student)}</td><td>${esc(r.class)}</td>
          <td>${AR(r.present)}</td>
          <td>${r.late ? `<span class="chip warn">${AR(r.late)}</span>` : '—'}</td>
          <td>${r.absent ? `<span class="chip bad">${AR(r.absent)}</span>` : '—'}</td>
          <td>${AR(r.by_bus)}</td><td>${AR(r.by_guardian)}</td></tr>`).join('')}
        </tbody></table>`;
      window._CSV = rows;
    }
  } catch (e) { out.innerHTML = '<div class="empty">تعذّر تحميل التقرير</div>'; }
}

const attChip = s => s === 'present' ? '<span class="chip ok">حاضر</span>'
  : s === 'late' ? '<span class="chip warn">متأخر</span>'
  : s === 'absent' ? '<span class="chip bad">غائب</span>'
  : s === 'excused' ? '<span class="chip off">بعذر</span>'
  : '<span class="chip off">—</span>';

function csv() {
  const rows = window._CSV || [];
  if (!rows.length) return;
  const head = Object.keys(rows[0]);
  const body = rows.map(r => head.map(h => `"${String(r[h] ?? '').replace(/"/g, '""')}"`).join(','));
  const blob = new Blob(['﻿' + [head.join(','), ...body].join('\n')],
    { type:'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'themar-report.csv';
  a.click();
}

/* ---------- settings ---------- */
RENDER.settings = async () => {
  const s = await api('/admin/settings').catch(() => ({}));
  $('view').innerHTML = `
    <div class="grid" style="align-items:start">
      <div class="card">
        <h2>موقع الأكاديمية</h2>
        <p class="muted" style="line-height:1.8;margin-bottom:12px">
          يُستخدم للتحقق من وصول ولي الأمر. اضغط «موقعي الحالي» وأنت داخل المبنى.</p>
        <label>خط العرض</label><input id="set_lat" value="${esc(s.school_lat || '')}">
        <div style="height:10px"></div>
        <label>خط الطول</label><input id="set_lng" value="${esc(s.school_lng || '')}">
        <div style="height:10px"></div>
        <label>نطاق التحقق (متر)</label><input id="set_geo" value="${esc(s.geofence_m || '250')}">
        <div style="height:12px"></div>
        <button class="b ghost" data-click="myLocation">موقعي الحالي</button>
      </div>

      <div class="card">
        <h2>المواعيد</h2>
        <label>بداية اليوم</label><input id="set_day" type="time" value="${esc(s.day_start || '07:45')}">
        <div style="height:10px"></div>
        <label>يُحسب متأخرًا بعد</label><input id="set_late" type="time" value="${esc(s.late_after || '08:15')}">
        <div style="height:10px"></div>
        <label>بداية الانصراف</label><input id="set_ds" type="time" value="${esc(s.dismissal_start || '14:30')}">
        <div style="height:10px"></div>
        <label>نهاية الانصراف</label><input id="set_de" type="time" value="${esc(s.dismissal_end || '15:30')}">
        <div style="height:10px"></div>
        <label>آخر موعد للاستلام</label><input id="set_dl" type="time" value="${esc(s.pickup_deadline || '15:30')}">
      </div>

      <div class="card">
        <h2>قواعد</h2>
        <label>إظهار تنبيه «ينتظر طويلًا» بعد (دقائق)</label>
        <input id="set_stale" value="${esc(s.stale_minutes || '8')}" inputmode="numeric">
        <div class="hint">يظهر للمشرفين على الطلب المفتوح أطول من هذه المدة. لا يلغي الطلب.</div>
        <div style="height:10px"></div>
        <label>مدة حفظ السجل اليومي (أيام)</label>
        <input id="set_hist" value="${esc(s.history_days ?? '730')}" inputmode="numeric">
        <div class="hint">الحضور وطلبات الاستلام ومن استلم من. يُحذف ما هو أقدم كل ليلة.
          ٧٣٠ = عامان دراسيان. الحد الأدنى ٣٦٥، و٠ = الاحتفاظ بكل شيء.</div>
        <div style="height:10px"></div>
        <label>صلاحية رابط التسجيل (ساعات)</label>
        <input id="set_token" value="${esc(s.token_hours || '48')}">
        <div style="height:14px"></div>
        <div class="checks">
          <label><input type="checkbox" id="set_win" ${s.enforce_window === '1' ? 'checked' : ''}>
            رفض الطلبات خارج موعد الانصراف</label>
          <label><input type="checkbox" id="set_self" ${s.allow_self_signup === '1' ? 'checked' : ''}>
            السماح لأولياء الأمور بالتسجيل الذاتي</label>
        </div>
        <div class="hint">عند تفعيل الأول، ولي الأمر خارج الموعد يُوجَّه إلى الإدارة بدل الطلب المباشر.</div>
      </div>
    </div>
    <button class="b" data-click="saveSettings">حفظ الإعدادات</button>`;
};

function myLocation() {
  if (!navigator.geolocation) return say('المتصفح لا يدعم تحديد الموقع');
  navigator.geolocation.getCurrentPosition(
    p => { $('set_lat').value = p.coords.latitude; $('set_lng').value = p.coords.longitude;
           say('تم تحديد الموقع — لا تنس الحفظ', true); },
    () => say('تعذّر تحديد الموقع — تأكد من السماح للمتصفح'),
    { enableHighAccuracy:true, timeout:10000 });
}

async function saveSettings() {
  try {
    await api('/admin/settings', { method:'PUT', body:{
      school_lat:$('set_lat').value, school_lng:$('set_lng').value,
      geofence_m:$('set_geo').value, day_start:$('set_day').value,
      late_after:$('set_late').value, dismissal_start:$('set_ds').value,
      dismissal_end:$('set_de').value, pickup_deadline:$('set_dl').value,
      stale_minutes:$('set_stale').value, token_hours:$('set_token').value, history_days:$('set_hist').value,
      enforce_window:$('set_win').checked ? '1' : '0',
      allow_self_signup:$('set_self').checked ? '1' : '0' } });
    say('تم الحفظ', true);
  } catch (e) { say(e.message); }
}

/* ---------- boot ---------- */
async function start(me) {
  if (me.must_change_password) await UI.forcePasswordChange();
  ME = me;
  $('meName').textContent = me.name;
  $('meRole').textContent = 'مدير النظام';
  show('app');
  drawNav();
  pendingCount();
  const want = location.hash.slice(1);
  tab(TABS.some(t => t.id === want) ? want : 'board');
}

fetch('/api/me').then(r => r.ok ? r.json() : null).then(m => {
  if (m && m.staff && m.role === 'admin') start(m); else show('login');
});

document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && $('login').style.display !== 'none') doLogin();
});

/* small actions that used to be inline expressions */
function imCancel() { $('im_out').innerHTML = ''; }
function panelSave() { PANEL_SAVE(); }
function searchGuardians() { G_Q = $('g_q').value.trim(); RENDER.guardians(); }

/* everything the page's markup may call */
UI.actions({
  addClass, addGuardian, addPoint, addStaff, addStudent, applyFilter,
  assignClass, backToFind, closeMenu, closeModal, copyLink, csv,
  delClass, delGuardian, delPoint, delStaff, delStudent, doLogin,
  drawGuardianPicks, drawPicks, editClass, editGuardian, editStaff, editStudent,
  guardianFind, imCancel, imClear, imCommit, imPreview, imTab,
  linkDialog, logout, myLocation, openMenu, panelSave, pickGuardian,
  pickStudent, relChanged, renamePoint, resetPass, resetPin, rqApprove,
  rqDrop, rqReject, rqTab, runReport, saveLink, saveSettings,
  searchGuardians, sendLink, tab, unlink, unlinkFromStudent
});
