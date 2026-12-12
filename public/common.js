/*
 * Shared by every page. Loaded before each page's own script.
 *
 * esc() makes text safe to place inside HTML *text and quoted attributes*.
 * It is NOT safe inside a JavaScript string in an inline handler — the
 * browser decodes &#39; back to a quote before the script runs. Inline
 * handlers carry numeric ids only; test/static.test.mjs enforces that.
 */
'use strict';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* Western digits → Arabic-Indic, for display only */
const AR = n => String(n ?? '').replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]);

/*
 * UI — the page's own dialogs, in place of the browser's prompt/confirm/alert
 * (which on a phone show the site address, cannot hold a list or a choice,
 * and look like a warning). Every page loads this file.
 *
 *   await UI.confirm('حذف هذا الطالب؟', { ok: 'حذف', danger: true })  → true/false
 *   await UI.ask({ title, label, value, min: 3, multiline: true })      → text or null
 *   await UI.alert('تعذّر الإلغاء')
 *   UI.open(html) / UI.close()   — a custom panel; returns the sheet element
 *
 * Buttons are wired with addEventListener, never inline handlers, so no
 * text reaches a script.
 */
const UI = (() => {
  const css = `
.ui-modal{position:fixed;inset:0;z-index:80;background:rgba(15,28,38,.5);display:none;
 align-items:flex-end;justify-content:center}
.ui-modal.on{display:flex}
.ui-sheet{background:#fff;color:var(--ink,#14202B);width:100%;max-width:560px;max-height:92dvh;
 overflow-y:auto;border-radius:16px 16px 0 0;padding:18px 18px 22px;font-family:inherit;text-align:right}
@media (min-width:921px){.ui-modal{align-items:center}.ui-sheet{border-radius:16px}}
.ui-sheet h2{font-size:17px;font-weight:600;margin:0 0 4px}
.ui-sheet .ui-sub{font-size:13.5px;color:var(--mute,#7A8B98);margin-bottom:14px;line-height:1.7;white-space:pre-line}
.ui-sheet .ui-field{margin-bottom:12px}
.ui-sheet label.ui-l{display:block;font-size:12.5px;font-weight:500;color:var(--slate,#3A4C5A);margin-bottom:5px}
.ui-sheet input,.ui-sheet select,.ui-sheet textarea{width:100%;box-sizing:border-box;padding:11px;
 border:1px solid var(--line,#DDE3E7);border-radius:9px;font-family:inherit;font-size:16px;
 background:#fff;color:var(--ink,#14202B)}
.ui-sheet textarea{min-height:84px;resize:vertical}
.ui-sheet input:focus,.ui-sheet select:focus,.ui-sheet textarea:focus{outline:2px solid var(--ink,#14202B);outline-offset:-1px}
.ui-err{background:var(--alert-soft,#FBEAE6);color:var(--alert,#C0442F);font-size:14px;
 padding:10px 12px;border-radius:9px;margin-bottom:12px;display:none}
.ui-err.on{display:block}
.ui-acts{display:flex;gap:8px;margin-top:16px}
.ui-acts button{flex:1}
.ui-btn{border:0;border-radius:10px;padding:12px 16px;font-family:inherit;font-size:15px;font-weight:600;
 background:var(--ink,#14202B);color:#fff;cursor:pointer}
.ui-btn.ghost{background:transparent;color:var(--slate,#3A4C5A);border:1px solid var(--line,#DDE3E7);font-weight:500}
.ui-btn.danger{background:var(--alert,#C0442F)}
.ui-btn.go{background:var(--go,#17855A)}
.ui-btn.sm{padding:7px 12px;font-size:13.5px;flex:0 0 auto}`;
  let root, sheet, done = null, locked = false;

  function mount() {
    if (root) return;
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    root = document.createElement('div'); root.className = 'ui-modal';
    root.innerHTML = '<div class="ui-sheet" role="dialog" aria-modal="true"></div>';
    sheet = root.firstChild;
    root.addEventListener('click', e => { if (e.target === root && !locked) close(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !locked && root.classList.contains('on')) close(); });
    document.body.appendChild(root);
  }
  /* locked: a step that must be completed — no closing by tapping outside or Escape */
  function open(html, opts = {}) {
    mount(); finish(undefined);
    locked = !!opts.locked;
    sheet.innerHTML = html; root.classList.add('on'); sheet.scrollTop = 0;
    return sheet;
  }
  /* resolves whatever dialog is waiting, then hides */
  function finish(v) { const d = done; done = null; if (d) d(v); }
  function close(v = null) { finish(v); locked = false; if (root) { root.classList.remove('on'); sheet.innerHTML = ''; } }
  const wait = () => new Promise(r => { done = r; });
  const err = (t) => { const e = sheet.querySelector('.ui-err'); if (e) { e.textContent = t; e.classList.add('on'); } };

  function confirm(text, { title = 'تأكيد', ok = 'نعم', cancel = 'إلغاء', danger = false } = {}) {
    open(`<h2>${esc(title)}</h2><div class="ui-sub">${esc(text)}</div>
      <div class="ui-acts"><button class="ui-btn ${danger ? 'danger' : ''}" data-v="1">${esc(ok)}</button>
      <button class="ui-btn ghost" data-v="0">${esc(cancel)}</button></div>`);
    const p = wait();
    sheet.querySelectorAll('[data-v]').forEach(b =>
      b.addEventListener('click', () => close(b.dataset.v === '1')));
    sheet.querySelector('[data-v="1"]').focus();
    return p.then(v => v === true);
  }

  function alert(text, { title = 'تنبيه', ok = 'حسنًا' } = {}) {
    open(`<h2>${esc(title)}</h2><div class="ui-sub">${esc(text)}</div>
      <div class="ui-acts"><button class="ui-btn" data-v="1">${esc(ok)}</button></div>`);
    const p = wait();
    sheet.querySelector('[data-v]').addEventListener('click', () => close(true));
    return p;
  }

  function ask({ title, text = '', label = '', value = '', placeholder = '', hint = '', min = 0,
                 minMsg = 'النص قصير', multiline = false, type = 'text', ok = 'حفظ',
                 danger = false, dir = '' } = {}) {
    const field = multiline
      ? `<textarea id="ui_in" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`
      : `<input id="ui_in" type="${esc(type)}" value="${esc(value)}" placeholder="${esc(placeholder)}"
           ${dir ? `dir="${esc(dir)}"` : ''} autocomplete="off">`;
    open(`<h2>${esc(title)}</h2>${text ? `<div class="ui-sub">${esc(text)}</div>` : ''}
      <div class="ui-err"></div>
      <div class="ui-field">${label ? `<label class="ui-l" for="ui_in">${esc(label)}</label>` : ''}${field}
        ${hint ? `<div class="ui-sub" style="margin:6px 0 0">${esc(hint)}</div>` : ''}</div>
      <div class="ui-acts"><button class="ui-btn ${danger ? 'danger' : ''}" data-v="1">${esc(ok)}</button>
      <button class="ui-btn ghost" data-v="0">إلغاء</button></div>`);
    const p = wait(), input = sheet.querySelector('#ui_in');
    const submit = () => {
      const v = input.value.trim();
      if (v.length < min) { err(minMsg); input.focus(); return; }
      close(v);
    };
    sheet.querySelector('[data-v="1"]').addEventListener('click', submit);
    sheet.querySelector('[data-v="0"]').addEventListener('click', () => close(null));
    if (!multiline) input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
    setTimeout(() => input.focus(), 50);
    return p.then(v => (typeof v === 'string' ? v : null));
  }

  /*
   * Staff whose password was set by an admin choose their own before
   * anything else; the server refuses every other staff call until then.
   * Resolves once the new password is saved.
   */
  const PW_ERR = {
    wrong_current_password: 'كلمة المرور الحالية غير صحيحة',
    weak_own_password: 'كلمة المرور الجديدة قصيرة — ٨ أحرف على الأقل',
    same_password: 'اختر كلمة مرور مختلفة عن المؤقتة',
    password_has_username: 'لا تستخدم اسم المستخدم داخل كلمة المرور',
    too_many_attempts: 'محاولات كثيرة — انتظر قليلًا ثم حاول'
  };
  function forcePasswordChange() {
    open(`<h2>اختر كلمة مرور خاصة بك</h2>
      <div class="ui-sub">كلمة المرور الحالية مؤقتة من الإدارة. اختر كلمة مرور جديدة لا يعرفها غيرك
        (٨ أحرف على الأقل) قبل المتابعة.</div>
      <div class="ui-err"></div>
      <div class="ui-field"><label class="ui-l" for="pw_cur">كلمة المرور الحالية (المؤقتة)</label>
        <input id="pw_cur" type="password" autocomplete="current-password" dir="ltr"></div>
      <div class="ui-field"><label class="ui-l" for="pw_new">كلمة المرور الجديدة</label>
        <input id="pw_new" type="password" autocomplete="new-password" dir="ltr"></div>
      <div class="ui-field"><label class="ui-l" for="pw_new2">أعد كتابة كلمة المرور الجديدة</label>
        <input id="pw_new2" type="password" autocomplete="new-password" dir="ltr"></div>
      <div class="ui-acts"><button class="ui-btn" data-v="save">حفظ ومتابعة</button>
        <button class="ui-btn ghost" data-v="out">تسجيل الخروج</button></div>`, { locked: true });
    const $f = id => sheet.querySelector('#' + id);
    setTimeout(() => $f('pw_cur')?.focus(), 50);
    return new Promise(resolve => {
      const save = async () => {
        const cur = $f('pw_cur').value, nw = $f('pw_new').value, nw2 = $f('pw_new2').value;
        if (nw.length < 8) return err(PW_ERR.weak_own_password);
        if (nw !== nw2) return err('كلمتا المرور الجديدتان غير متطابقتين');
        const btn = sheet.querySelector('[data-v="save"]'); btn.disabled = true;
        try {
          const r = await fetch('/api/staff/password', { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ current: cur, password: nw }) });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) { btn.disabled = false; return err(PW_ERR[d.error] || 'تعذّر الحفظ — حاول مرة أخرى'); }
          close(true); resolve();
        } catch (e) { btn.disabled = false; err('تعذّر الاتصال — حاول مرة أخرى'); }
      };
      sheet.querySelector('[data-v="save"]').addEventListener('click', save);
      $f('pw_new2').addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
      sheet.querySelector('[data-v="out"]').addEventListener('click', async () => {
        await fetch('/api/logout', { method: 'POST' }).catch(() => {}); location.reload();
      });
    });
  }
  /* for pages that already hold a session: ask the server, change if needed */
  async function ensureOwnPassword() {
    const me = await fetch('/api/me').then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (me?.staff && me.must_change_password) await forcePasswordChange();
  }

  return { open, close, confirm, alert, ask, err, forcePasswordChange, ensureOwnPassword,
           get sheet() { mount(); return sheet; } };
})();

/*
 * Actions — how buttons call page code without inline handlers.
 *
 *   <button data-click="editStudent" data-args="${s.id}">تعديل</button>
 *   <input  data-input="drawPicks">     <select data-change="relChanged">
 *
 * Each page registers the functions its markup may call:
 *   UI.actions({ editStudent, drawPicks, relChanged });
 * Only registered names run, and data-args carries plain values (numbers
 * become numbers), never code. With no inline handlers and no inline
 * scripts, the Content-Security-Policy can refuse every script that is not
 * one of our files — so injected markup cannot run anything.
 */
(() => {
  const ACT = {
    /* same-site navigation only */
    go: p => { if (/^\/[\w\-/#?=]*$/.test(String(p))) location.href = p; }
  };
  UI.actions = map => Object.assign(ACT, map);

  const args = el => (el.dataset.args ?? '').split(',').filter(a => a !== '')
    .map(a => (/^-?\d+$/.test(a) ? Number(a) : a));

  function run(kind, e) {
    const el = e.target.closest?.(`[data-${kind}]`);
    if (!el || el.disabled) return;
    const fn = ACT[el.dataset[kind]];
    if (typeof fn !== 'function') { console.error('no action registered:', el.dataset[kind]); return; }
    if (kind === 'click' && el.tagName === 'A') e.preventDefault();
    fn(...args(el));
  }
  document.addEventListener('click',  e => run('click', e));
  document.addEventListener('input',  e => run('input', e));
  document.addEventListener('change', e => run('change', e));
})();
