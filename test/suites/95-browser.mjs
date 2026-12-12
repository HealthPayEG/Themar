/*
 * The pages, in a real browser (Chromium), on a phone-sized screen.
 * Every main flow is clicked through the way a person would, and the suite
 * fails on any script error or Content-Security-Policy violation — so a
 * refactor of the pages cannot quietly break a button.
 *
 * Needs a Chromium: CHROME_PATH, or one installed with
 * `npx playwright-core install chromium` (CI does this).
 */
import bcrypt from 'bcryptjs';

export const setup = { browser: true };

export default async function ({ sql, actor, base, ok, head }) {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});

  /* ---------- data ---------- */
  const h = await bcrypt.hash('secret123', 10);
  await sql.query(`INSERT INTO staff (username, full_name, role, password_hash, points) VALUES
    ('admin','مدير','admin',$1,'{}'), ('gate','بوابة','gate',$1,'{}'), ('sup','مشرفة','floor',$1,'{2}')`, [h]);
  const A = actor();
  await A('/api/staff/login', { method: 'POST', body: { username: 'admin', password: 'secret123' } });
  const cls = (await A('/api/admin/classes', { method: 'POST', body: { code: 'G3-عمر بن الخطاب' } })).data;
  const add = n => A('/api/admin/students', { method: 'POST', body: { full_name: n, class_id: cls.id, point_id: 2 } }).then(r => r.data);
  const bara = await add('البراء أحمد عادل'); await add('عمرو عبدالشافي محمد');
  const dad = (await A('/api/admin/guardians', { method: 'POST', body: { full_name: 'أحمد عادل', phone: '01011110000' } })).data;
  await A(`/api/admin/guardians/${dad.id}/link`, { method: 'POST', body: { student_id: bara.id, relationship: 'الأب' } });
  const token = (await A(`/api/admin/guardians/${dad.id}/token`, { method: 'POST' })).data.link;
  await actor()('/api/parent/signup', { method: 'POST', body: { full_name: 'منى سعيد إبراهيم', phone: '01022223333', pin: '4321',
    children: [{ name: 'عمرو عبد الشافى', class_id: cls.id }] } });

  /* ---------- a phone with error and CSP watch ---------- */
  async function phone() {
    const ctx = await browser.newContext({ viewport: { width: 412, height: 900 }, isMobile: true, hasTouch: true,
      permissions: ['geolocation'], geolocation: { latitude: 30.0, longitude: 31.2 } });
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', e => problems.push('script error: ' + e.message));
    page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push('console: ' + m.text()); });
    page.on('dialog', d => { problems.push('browser pop-up: ' + d.message()); d.dismiss(); });
    await page.addInitScript(() => document.addEventListener('securitypolicyviolation',
      e => (window.__csp = window.__csp || []).push(e.violatedDirective + ' ' + (e.blockedURI || e.sample || ''))));
    const clean = async label => {
      const csp = await page.evaluate(() => window.__csp || []).catch(() => []);
      ok(!problems.length && !csp.length, `${label} — no script errors or CSP violations`, [...problems, ...csp].join(' | '));
      problems.length = 0;
    };
    const forget = () => { problems.length = 0; };   /* after a deliberate violation */
    return { ctx, page, clean, forget };
  }
  const msg = page => page.locator('#msg').innerText();
  const settle = page => page.waitForTimeout(350);

  /* ---------- admin ---------- */
  head('admin, on a phone');
  {
    const { ctx, page, clean, forget } = await phone();
    await page.goto(base + '/admin');
    await page.fill('#u', 'admin'); await page.fill('#p', 'secret123'); await page.keyboard.press('Enter');
    await page.waitForSelector('#app.on');
    for (const id of ['board', 'requests', 'reports', 'points', 'classes', 'students', 'guardians', 'import', 'staff', 'settings']) {
      await page.click('.burger'); await page.click(`#nav-${id}`); await settle(page);
      ok(!(await page.locator('#view').innerText()).includes('جارٍ التحميل'), `«${id}» opens`);
    }
    await clean('every section');

    await page.click('.burger'); await page.click('#nav-guardians'); await settle(page);
    await page.locator('.gcard', { hasText: 'أحمد عادل' }).getByText('ربط طالب').click();
    await page.fill('#lk_q', 'عمرو عبد'); await settle(page);
    await page.locator('#lk_list button:not([disabled])').first().click();
    await page.selectOption('#lk_rel', 'مفوّض — صديق العائلة');
    await page.locator('#lk_acts').getByText('ربط', { exact: true }).click(); await settle(page);
    ok((await msg(page)).includes('تم الربط'), 'link a friend\'s child as authorised');
    ok(await page.locator('.gcard', { hasText: 'أحمد عادل' }).getByText('مفوّض').count() > 0, 'shown with «مفوّض»');
    await clean('linking');

    await page.click('.burger'); await page.click('#nav-students'); await settle(page);
    await page.locator('tr', { hasText: 'البراء' }).getByText('تعديل').click();
    await page.fill('#es_note', 'ملاحظة اختبار');
    await page.locator('.ui-sheet').getByText('حفظ', { exact: true }).click(); await settle(page);
    ok((await msg(page)).includes('تم الحفظ'), 'edit a student in the panel');
    await page.locator('tr', { hasText: 'البراء' }).getByText('حذف').click();
    await page.locator('.ui-acts').getByText('إلغاء').click(); await settle(page);
    ok(await page.locator('tr', { hasText: 'البراء' }).count() === 1, 'cancelling a delete keeps the student');
    await clean('students');

    await page.click('.burger'); await page.click('#nav-requests'); await settle(page);
    await page.getByText('اعتماد وربط الطلاب').click();
    await page.locator('.ui-acts').getByText('اعتماد', { exact: true }).click(); await settle(page);
    ok((await msg(page)).includes('تم الاعتماد'), 'approve a self-registration');
    await clean('registration review');

    await page.click('.burger'); await page.click('#nav-import'); await settle(page);
    await page.fill('#im_data', 'سارة خالد إبراهيم، G3-عمر بن الخطاب\nيوسف أحمد محمد، G9-جديد');
    await page.locator('button', { hasText: /^مراجعة$/ }).click(); await settle(page);
    await page.click('#im_commit'); await settle(page);
    ok((await msg(page)).includes('تم حفظ ٢'), 'import two students');
    await clean('import');

    await page.click('.burger'); await page.click('#nav-settings'); await settle(page);
    await page.fill('#set_hist', '30'); await page.getByText('حفظ الإعدادات').click(); await settle(page);
    ok((await msg(page)).includes('مدة حفظ السجل'), 'a bad setting is explained');
    await page.fill('#set_hist', '730'); await page.getByText('حفظ الإعدادات').click(); await settle(page);
    await clean('settings');

    await page.click('.burger'); await page.click('#nav-reports'); await settle(page);
    await page.locator('#view button[data-click="runReport"]').click(); await settle(page);
    await clean('reports');

    /* the policy itself: markup injected into the page must not run */
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend',
        '<img src="data:," onerror="window.__pwned=1"><button id="evil" onclick="window.__pwned=2">x</button>');
      const s = document.createElement('script'); s.textContent = 'window.__pwned=3'; document.body.appendChild(s);
    });
    await page.click('#evil'); await settle(page);
    ok(await page.evaluate(() => window.__pwned) === undefined, 'injected inline script and handlers do not run');
    ok((await page.evaluate(() => window.__csp || [])).length >= 2, 'and the browser reports them as blocked');
    await page.evaluate(() => { window.__csp = []; document.getElementById('evil')?.remove(); });
    forget();

    await page.click('.burger'); await page.click('#nav-staff'); await settle(page);
    await page.locator('tr', { hasText: 'مشرفة' }).getByText('تعديل').click();
    await page.locator('.ui-sheet').getByText('حفظ', { exact: true }).click(); await settle(page);
    ok((await msg(page)).includes('تم الحفظ'), 'edit a supervisor');
    await clean('staff');
    await ctx.close();
  }

  /* ---------- parent ---------- */
  head('parent: registration link, then «أنا وصلت»');
  {
    const { ctx, page, clean } = await phone();
    await page.goto(base + token); await page.waitForSelector('#form', { state: 'visible' });
    await page.fill('#pin', '2468'); await page.fill('#pin2', '2468'); await page.click('#go');
    await page.waitForSelector('#done', { state: 'visible' });
    await clean('registration');
    await page.goto(base + '/app'); await settle(page);
    await page.locator('.kid', { hasText: 'البراء' }).click();
    await page.click('#arrive'); await page.waitForTimeout(800);
    ok((await page.locator('#sub').innerText()).includes('طلب رقم') &&
       (await page.locator('#body').innerText()).includes('بانتظار النداء'), 'request made — number and «بانتظار النداء»');
    await page.getByText('إلغاء الطلب').click();
    await page.locator('.ui-acts').getByText('إلغاء الطلب').click(); await page.waitForTimeout(500);
    ok(await page.locator('#arrive').count() === 1, 'cancelled through the app\'s own dialog');
    await page.locator('.kid', { hasText: 'البراء' }).click();
    await page.click('#arrive'); await page.waitForTimeout(800);
    await clean('parent app');
    await ctx.close();
  }

  /* ---------- gate ---------- */
  head('gate: queue, search, handover');
  {
    const { ctx, page, clean } = await phone();
    await page.goto(base + '/staff');
    await page.fill('#u', 'gate'); await page.fill('#p', 'secret123'); await page.keyboard.press('Enter');
    await page.waitForSelector('#app', { state: 'visible' }); await settle(page);
    await page.click('#m-att'); await settle(page);
    const first = page.locator('#view .item').first();
    await first.getByText('متأخر').click(); await settle(page);
    ok(await page.locator('#view .item').first().locator('button.on-l').count() === 1, 'tap a status: it is marked');
    await page.locator('#view .item').first().getByText('متأخر').click(); await settle(page);
    ok(await page.locator('#view .item').first().locator('button[class^="on-"]').count() === 0, 'tap it again: the mark is cleared');
    await page.click('#m-find'); await settle(page);
    await page.locator('#view input, #pick input').first().fill('البراء'); await page.waitForTimeout(700);
    ok((await page.locator('#view').innerText()).includes('أحمد عادل'), 'search shows who may collect');
    await page.click('#m-out'); await settle(page);
    await page.locator('#pick button', { hasText: 'شقة ١' }).click(); await settle(page);
    await page.getByText('تم النداء').first().click(); await settle(page);
    await page.getByText('تم التسليم').first().click(); await settle(page);
    const { rows: [d] } = await sql.query('SELECT count(*)::int n FROM departures WHERE student_id = $1', [bara.id]);
    ok(d.n === 1, 'called and handed over from the gate screen');
    await clean('gate screen');
    await ctx.close();
  }

  head('a new supervisor chooses her own password');
  {
    await A('/api/admin/staff', { method: 'POST', body: { username: 'huda', full_name: 'هدى علي', role: 'floor', password: 'temp456', points: [2] } });
    const { ctx, page, clean } = await phone();
    await page.goto(base + '/staff');
    await page.fill('#u', 'huda'); await page.fill('#p', 'temp456'); await page.keyboard.press('Enter');
    await page.waitForSelector('#pw_cur');
    await page.keyboard.press('Escape'); await page.mouse.click(10, 10); await settle(page);
    ok(await page.locator('#pw_cur').isVisible(), 'the change cannot be skipped');
    await page.fill('#pw_cur', 'temp456'); await page.fill('#pw_new', 'Garden-2026!'); await page.fill('#pw_new2', 'Garden-2026');
    await page.locator('.ui-acts').getByText('حفظ ومتابعة').click(); await settle(page);
    ok((await page.locator('.ui-err').innerText()).includes('غير متطابقتين'), 'mismatched new passwords are caught');
    await page.fill('#pw_new2', 'Garden-2026!');
    await page.locator('.ui-acts').getByText('حفظ ومتابعة').click();
    await page.waitForSelector('#meName'); await page.waitForTimeout(600);
    ok((await page.locator('#meName').innerText()).includes('هدى'), 'then the supervisor screen opens');
    await clean('first-login password change');
    await ctx.close();
  }

  head('an admin after a reset');
  {
    await sql.query(`INSERT INTO staff (username, full_name, role, password_hash, must_change_password)
                     VALUES ('admin2', 'مدير ثان', 'admin', $1, true)`, [await bcrypt.hash('reset333', 10)]);
    const { ctx, page, clean } = await phone();
    await page.goto(base + '/admin');
    await page.fill('#u', 'admin2'); await page.fill('#p', 'reset333'); await page.keyboard.press('Enter');
    await page.waitForSelector('#pw_cur');
    ok(!(await page.locator('#app').evaluate(e => e.classList.contains('on'))), 'the admin page waits behind the change');
    await page.fill('#pw_cur', 'reset333'); await page.fill('#pw_new', 'Nile-2026!'); await page.fill('#pw_new2', 'Nile-2026!');
    await page.locator('.ui-acts').getByText('حفظ ومتابعة').click();
    await page.waitForSelector('#app.on'); await settle(page);
    ok((await page.locator('#view').innerText()).length > 0, 'then the admin page opens');
    await clean('admin first login after reset');
    await ctx.close();
  }

  head('a new admin, then an admin whose password was reset');
  {
    const made = (await A('/api/admin/staff', { method: 'POST', body: { username: 'sara', full_name: 'سارة محمود', role: 'admin', password: 'temp789' } })).data;
    const adminLogin = async (pw, label) => {
      const { ctx, page, clean } = await phone();
      await page.goto(base + '/admin');
      await page.fill('#u', 'sara'); await page.fill('#p', pw); await page.keyboard.press('Enter');
      await page.waitForSelector('#pw_cur', { timeout: 8000 }).catch(() => {});
      ok(await page.locator('#pw_cur').isVisible(), `${label}: asked to choose a password before anything else`);
      ok(!(await page.locator('#app').evaluate(el => el.classList.contains('on'))), `${label}: the admin page stays closed meanwhile`);
      return { ctx, page, clean };
    };
    let t = await adminLogin('temp789', 'new admin');
    await t.page.fill('#pw_cur', 'temp789'); await t.page.fill('#pw_new', 'Orchard-77'); await t.page.fill('#pw_new2', 'Orchard-77');
    await t.page.locator('.ui-acts').getByText('حفظ ومتابعة').click();
    await t.page.waitForSelector('#app.on', { timeout: 8000 });
    ok(true, 'new admin: the admin page opens after the change');
    await t.clean('new admin first login'); await t.ctx.close();

    await A(`/api/admin/staff/${made.id}/password`, { method: 'POST', body: { password: 'again123' } });
    t = await adminLogin('again123', 'admin after a reset');
    await t.clean('admin after a reset'); await t.ctx.close();
  }

  head('point supervisor');
  {
    const { ctx, page, clean } = await phone();
    await page.goto(base + '/staff');
    await page.fill('#u', 'sup'); await page.fill('#p', 'secret123'); await page.keyboard.press('Enter');
    await page.waitForSelector('#app', { state: 'visible' }); await settle(page);
    ok(!(await page.locator('#m-find').isVisible()), 'no «بحث» tab for a point supervisor');
    await page.click('#m-out'); await settle(page);
    await clean('supervisor screen');
    await ctx.close();
  }

  /* ---------- self-signup ---------- */
  head('self-registration form');
  {
    const { ctx, page, clean } = await phone();
    await page.goto(base + '/signup'); await settle(page);
    await page.fill('#name', 'خالد محمود السيد'); await page.fill('#phone', '01233334444'); await page.fill('#pin', '1357');
    await page.fill('#kn0', 'ليلى خالد محمود');
    await page.getByText('إضافة طفل آخر').click();
    await page.locator('#kid1 button').click();
    ok(await page.locator('#kid1').count() === 0, 'an added child row can be removed');
    await page.click('#go'); await page.waitForSelector('#done', { state: 'visible' });
    await clean('signup');
    await ctx.close();
  }

  await browser.close();
}
