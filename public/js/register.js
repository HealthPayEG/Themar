/* register.html — page script. Loaded after common.js; buttons call the functions
   registered at the bottom through data-click / data-input / data-change. */

const $ = id => document.getElementById(id);
const TOKEN = decodeURIComponent(location.pathname.split('/r/')[1] || '');

const BAD = {
  token_invalid: ['الرابط غير صالح', 'تأكد من نسخ الرابط كاملًا، أو اطلب رابطًا جديدًا من الإدارة.'],
  token_used:    ['الرابط مستخدم من قبل', 'تم تفعيل الحساب بالفعل. سجّل الدخول من التطبيق.'],
  token_expired: ['انتهت صلاحية الرابط', 'اطلب رابطًا جديدًا من إدارة الأكاديمية.'],
  guardian_inactive: ['الحساب موقوف', 'تواصل مع إدارة الأكاديمية.']
};

function fail(code) {
  const [t, p] = BAD[code] || BAD.token_invalid;
  $('badTitle').textContent = t;
  $('badText').textContent = p;
  $('load').classList.add('hide');
  $('form').classList.add('hide');
  $('bad').classList.remove('hide');
}

async function api(path, body) {
  const r = await fetch('/api/parent' + path, {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'error');
  return d;
}

async function check() {
  if (!TOKEN) return fail('token_invalid');
  try {
    const d = await api('/register/check', { token:TOKEN });
    $('who').innerHTML = `مرحبًا <b>${esc(d.name)}</b> — اختر رقمًا سريًا لحسابك.`;
    $('kids').innerHTML = d.children.length
      ? d.children.map(k => `<div class="kid"><b>${esc(k.name)}</b>
          <span>${esc(k.class_code)} — ${esc(k.relationship)}</span></div>`).join('')
      : '';
    $('load').classList.add('hide');
    $('form').classList.remove('hide');
  } catch (e) { fail(e.message); }
}

async function finish() {
  const err = $('err'); err.textContent = '';
  const pin = $('pin').value.trim(), pin2 = $('pin2').value.trim();
  if (!/^\d{4}$/.test(pin)) return err.textContent = 'الرقم السري يجب أن يكون أربعة أرقام';
  if (pin !== pin2) return err.textContent = 'الرقمان غير متطابقين';
  $('go').disabled = true; $('go').textContent = 'جارٍ التفعيل…';
  try {
    await api('/register/complete', { token:TOKEN, pin });
    $('form').classList.add('hide');
    $('done').classList.remove('hide');
  } catch (e) {
    if (BAD[e.message]) return fail(e.message);
    err.textContent = 'تعذّر التفعيل. حاول مرة أخرى';
    $('go').disabled = false; $('go').textContent = 'تفعيل الحساب';
  }
}

document.addEventListener('input', e => {
  if (e.target.id === 'pin' || e.target.id === 'pin2') {
    const c = e.target.value.replace(/\D/g, '').slice(0, 4);
    if (c !== e.target.value) e.target.value = c;
  }
});

check();

/* everything the page's markup may call */
UI.actions({
  finish
});
