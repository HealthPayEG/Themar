/* app.html — page script. Loaded after common.js; buttons call the functions
   registered at the bottom through data-click / data-input / data-change. */

const $ = id => document.getElementById(id);
const time = t => t ? new Date(t).toLocaleTimeString('ar-EG',{hour:'numeric',minute:'2-digit'}) : '';

const ERR = {
  bad_phone:'رقم الهاتف غير صحيح. يبدأ بـ 01 ويتكون من ١١ رقمًا',
  bad_pin:'الرقم السري يجب أن يكون أربعة أرقام',
  bad_credentials:'رقم الهاتف أو الرقم السري غير صحيح',
  locked:'تم إيقاف الحساب مؤقتًا بعد محاولات خاطئة. حاول بعد ربع ساعة',
  too_many_attempts:'محاولات كثيرة. حاول بعد قليل',
  already_active:'يوجد طلب مفتوح بالفعل',
  not_your_child:'هذا الطالب غير مرتبط بحسابك',
  no_students:'اختر ابنًا واحدًا على الأقل',
  outside_window:'خارج موعد الانصراف — تواصل مع إدارة الأكاديمية',
  cannot_cancel:'لا يمكن إلغاء هذا الطلب',
  already_called:'تم نداء الطفل بالفعل وهو في الطريق — تواصل مع موظف البوابة',
  already_departed:'انصرف الطفل اليوم بالفعل',
  request_closed:'انتهى هذا الطلب',
  bad_id:'طلب غير صحيح',
  server_error:'حدث خطأ — حاول مرة أخرى'
};

async function api(path, body, method) {
  const r = await fetch('/api/parent' + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: body ? {'Content-Type':'application/json'} : {},
    body: body ? JSON.stringify(body) : undefined
  });
  if (r.status === 401 && path !== '/login') { showLogin(); throw new Error('unauthorized'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'error');
  return d;
}

let ME = null, SEL = new Set(), TIMER = null;

function showLogin() {
  clearInterval(TIMER); TIMER = null;
  $('login').classList.remove('hide');
  $('home').classList.add('hide');
}
function showHome() {
  $('login').classList.add('hide');
  $('home').classList.remove('hide');
}

async function login() {
  const err = $('lerr'); err.textContent = '';
  const phone = $('phone').value.trim(), pin = $('pin').value.trim();
  if (!/^01[0125][0-9]{8}$/.test(phone)) return err.textContent = ERR.bad_phone;
  if (!/^\d{4}$/.test(pin)) return err.textContent = ERR.bad_pin;
  $('lbtn').disabled = true; $('lbtn').textContent = 'جارٍ الدخول…';
  try { await api('/login', { phone, pin }); await load(); }
  catch (e) { err.textContent = ERR[e.message] || 'تعذّر الدخول'; }
  finally { $('lbtn').disabled = false; $('lbtn').textContent = 'دخول'; }
}

async function logout() { await fetch('/api/logout', { method:'POST' }); location.reload(); }

async function load() {
  ME = await api('/me');
  showHome();
  $('hello').textContent = 'أبنائي';
  drawChildren();
  clearInterval(TIMER);
  TIMER = setInterval(poll, 5000);
}

async function poll() {
  if (document.hidden) return;
  try {
    const a = await api('/requests/active');
    const changed = JSON.stringify(a) !== JSON.stringify(ME.active);
    ME.active = a;
    if (changed) drawChildren();
  } catch (e) {}
}

function drawChildren() {
  $('reqFlags').innerHTML = '';
  const rq = ME.request;

  if (!ME.children.length && rq && rq.status === 'pending') {
    $('sub').textContent = 'طلبك قيد المراجعة لدى إدارة الأكاديمية.';
    $('body').innerHTML = `<div class="notice"><span>⏳</span><span>
      سجّلت الأبناء التالية أسماؤهم، وستظهر هنا فور اعتماد الإدارة:<br>
      ${(rq.children || []).map(k => esc(k.name)).join('<br>')}</span></div>`;
    $('actions').innerHTML = '';
    return;
  }
  if (!ME.children.length && rq && rq.status === 'rejected') {
    $('sub').textContent = 'لم تُعتمد بياناتك.';
    $('body').innerHTML = `<div class="notice"
      style="background:var(--alert-soft);color:var(--alert)"><span>⚠︎</span><span>
      <b>سبب الرفض:</b> ${esc(rq.reject_reason || '—')}<br>
      تواصل مع إدارة الأكاديمية لتصحيح البيانات.</span></div>`;
    $('actions').innerHTML = '';
    return;
  }
  if (!ME.children.length) {
    $('sub').textContent = '';
    $('body').innerHTML = `<div class="notice"><span>ℹ︎</span><span>
      لا يوجد أبناء مرتبطون بحسابك. تواصل مع إدارة الأكاديمية.</span></div>`;
    $('actions').innerHTML = '';
    return;
  }

  /* an open request takes over the screen */
  if (ME.active) {
    const kids = ME.active.children || [];
    const allHanded = kids.every(k => k.status === 'handed');
    if (allHanded) { ME.active = null; drawChildren(); return; }

    $('sub').textContent = `طلب رقم ${AR(ME.active.number)} — ${time(ME.active.created_at)}`;
    $('body').innerHTML = kids.map(k => `
      <div class="live ${k.status}">
        <b>${esc(k.name)}</b>
        <span>${esc(k.class_code)} —
          ${k.status === 'waiting' ? 'بانتظار النداء…'
          : k.status === 'called' ? 'في الطريق إليك ✓'
          : k.status === 'handed' ? 'تم التسليم ' + time(k.handed_at)
          : 'أُلغي'}</span>
      </div>`).join('');

    if (!ME.active.location_verified)
      $('reqFlags').innerHTML = `<div class="notice"><span>⚠︎</span><span>
        لم يتم تأكيد موقعك. قد يطلب منك موظف البوابة الانتظار حتى التأكد.</span></div>`;

    /* the server refuses a cancel once any child has been called; the button
       follows the same rule so it never offers what will be refused */
    const canCancel = kids.every(k => k.status === 'waiting');
    $('actions').innerHTML = canCancel
      ? `<button class="btn ghost" data-click="cancel" data-args="${ME.active.id}">إلغاء الطلب</button>` : '';
    return;
  }

  $('sub').textContent = 'اختر من تريد استلامه، ثم اضغط «أنا وصلت».';
  $('body').innerHTML = ME.children.map(c => `
    <div class="kid ${SEL.has(c.id) ? 'sel' : ''}" data-click="pick" data-args="${c.id}">
      <div class="box">${SEL.has(c.id) ? '✓' : ''}</div>
      <div class="info"><b>${esc(c.full_name)}</b>
        <span>${esc(c.class_code)}${c.point_name ? ' · ' + esc(c.point_name) : ''}</span></div>
    </div>`).join('');

  $('actions').innerHTML = `
    <button class="btn go" id="arrive" ${SEL.size ? '' : 'disabled'} data-click="arrive">
      أنا وصلت${SEL.size > 1 ? ` (${AR(SEL.size)})` : ''}</button>
    <div class="err" id="aerr"></div>`;
}

function pick(id) {
  SEL.has(id) ? SEL.delete(id) : SEL.add(id);
  drawChildren();
}

async function arrive() {
  const btn = $('arrive'); btn.disabled = true; btn.textContent = 'جارٍ الإرسال…';
  const send = async (lat, lng) => {
    try {
      ME.active = await api('/requests', { student_ids:[...SEL], lat, lng });
      SEL.clear();
      drawChildren();
    } catch (e) {
      const err = $('aerr'); if (err) err.textContent = ERR[e.message] || 'تعذّر إرسال الطلب';
      btn.disabled = false; btn.textContent = 'أنا وصلت';
    }
  };
  if (!navigator.geolocation) return send(null, null);
  navigator.geolocation.getCurrentPosition(
    p => send(p.coords.latitude, p.coords.longitude),
    () => send(null, null),
    { enableHighAccuracy:true, timeout:7000, maximumAge:30000 });
}

async function cancel(id) {
  if (!await UI.confirm('سيُلغى طلبك ويُحذف من قائمة المشرفين.', { title:'إلغاء طلب الاستلام', ok:'إلغاء الطلب', cancel:'رجوع', danger:true })) return;
  try { await api('/requests/' + id + '/cancel', {}); ME.active = null; drawChildren(); }
  catch (e) { UI.alert(ERR[e.message] || 'تعذّر الإلغاء'); }
}

async function changePin() {
  const err = $('perr'); err.textContent = '';
  const current = $('curPin').value.trim(), next = $('newPin').value.trim();
  if (!/^\d{4}$/.test(next)) return err.textContent = ERR.bad_pin;
  try {
    await api('/pin', { current, next });
    err.style.color = 'var(--go)'; err.textContent = 'تم تغيير الرقم السري';
    $('curPin').value = ''; $('newPin').value = '';
  } catch (e) { err.style.color = 'var(--alert)'; err.textContent = ERR[e.message] || 'تعذّر التغيير'; }
}

/* digits only: phone 11, pins 4 */
document.addEventListener('input', e => {
  const t = e.target;
  if (!t.id) return;
  if (t.id === 'phone') {
    const c = t.value.replace(/\D/g, '').slice(0, 11);
    if (c !== t.value) t.value = c;
    t.style.borderColor = (c === '' || /^01[0125][0-9]{8}$/.test(c)) ? '' : 'var(--marigold)';
  }
  if (t.id === 'pin' || t.id === 'curPin' || t.id === 'newPin') {
    const c = t.value.replace(/\D/g, '').slice(0, 4);
    if (c !== t.value) t.value = c;
  }
});

document.addEventListener('visibilitychange', () => { if (!document.hidden && ME) poll(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !$('login').classList.contains('hide')) login();
});

api('/me').then(m => { ME = m; showHome(); drawChildren();
  TIMER = setInterval(poll, 5000); }).catch(() => showLogin());

/* everything the page's markup may call */
UI.actions({
  arrive, cancel, changePin, login, logout, pick
});
