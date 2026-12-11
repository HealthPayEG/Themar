/* signup.html — page script. Loaded after common.js; buttons call the functions
   registered at the bottom through data-click / data-input / data-change. */

const $ = id => document.getElementById(id);
let CLASSES = [], rows = 0;

const ERR = {
  bad_phone:'رقم الهاتف غير صحيح. يبدأ بـ 01 ويتكون من ١١ رقمًا',
  bad_pin:'الرقم السري يجب أن يكون أربعة أرقام',
  name_too_short:'اكتب اسمك بالكامل',
  children_required:'أضف طفلًا واحدًا على الأقل مع فصله',
  bad_class:'اختر الفصل لكل طفل',
  phone_exists:'هذا الرقم مسجل بالفعل. سجّل الدخول، أو تواصل مع الإدارة إن لم يكن حسابك',
  signup_closed:'التسجيل الذاتي مغلق حاليًا. تواصل مع إدارة الأكاديمية.',
  too_many_attempts:'محاولات كثيرة. حاول بعد قليل'
};

async function api(path, body) {
  const r = await fetch('/api/parent' + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type':'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'error');
  return d;
}

function addKid() {
  const i = rows++;
  const div = document.createElement('div');
  div.className = 'kid'; div.id = 'kid' + i;
  div.innerHTML = `<div class="top"><b>الطفل ${arabic(rows)}</b>
      ${i > 0 ? `<button data-click="removeKid" data-args="${i}">حذف</button>` : ''}</div>
    <input id="kn${i}" placeholder="اسم الطفل بالكامل">
    <div style="height:8px"></div>
    <select id="kc${i}">${CLASSES.map(c => `<option value="${c.id}">${esc(c.code)} — ${esc(c.grade)}</option>`).join('')}</select>`;
  $('kids').appendChild(div);
}

function collect() {
  return [...$('kids').querySelectorAll('.kid')].map(d => {
    const n = d.querySelector('input'), c = d.querySelector('select');
    return { name: n.value.trim(), class_id: Number(c.value) };
  }).filter(k => k.name);
}

async function submit() {
  const err = $('err'); err.textContent = '';
  const name = $('name').value.trim();
  const phone = $('phone').value.trim();
  const pin = $('pin').value.trim();
  const children = collect();

  if (name.length < 5) return err.textContent = ERR.name_too_short;
  if (!/^01[0125][0-9]{8}$/.test(phone)) return err.textContent = ERR.bad_phone;
  if (!/^\d{4}$/.test(pin)) return err.textContent = ERR.bad_pin;
  if (!children.length) return err.textContent = ERR.children_required;

  $('go').disabled = true; $('go').textContent = 'جارٍ الإرسال…';
  try {
    await api('/signup', { full_name:name, phone, pin, children });
    $('form').classList.add('hide'); $('done').classList.remove('hide');
    window.scrollTo(0, 0);
  } catch (e) {
    err.textContent = ERR[e.message] || 'تعذّر إرسال الطلب. حاول مرة أخرى';
    $('go').disabled = false; $('go').textContent = 'إرسال الطلب';
  }
}

document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'phone') {
    const c = t.value.replace(/\D/g, '').slice(0, 11);
    if (c !== t.value) t.value = c;
    t.style.borderColor = (c === '' || /^01[0125][0-9]{8}$/.test(c)) ? '' : 'var(--marigold)';
  }
  if (t.id === 'pin') {
    const c = t.value.replace(/\D/g, '').slice(0, 4);
    if (c !== t.value) t.value = c;
  }
});

const arabic = n => String(n).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);

api('/classes').then(list => {
  CLASSES = list;
  if (!CLASSES.length) {
    $('form').innerHTML = `<h1>التسجيل غير متاح حاليًا</h1>
      <p class="lede">لم تُضف الفصول بعد. تواصل مع إدارة الأكاديمية.</p>`;
    return;
  }
  addKid();
}).catch(() => {
  $('err').textContent = 'تعذّر تحميل قائمة الفصول. حدّث الصفحة.';
});

/* small actions that used to be inline expressions */
function removeKid(i) { document.getElementById('kid' + i)?.remove(); }

/* everything the page's markup may call */
UI.actions({
  addKid, removeKid, submit
});
