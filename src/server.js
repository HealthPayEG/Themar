import express from 'express';
import cookieParser from 'cookie-parser';
import { q } from './db.js';
import { admin } from './admin.js';
import { parent } from './parent.js';
import { staff as staffApi } from './staff.js';
import { requests } from './requests.js';
import { checkPassword, createSession, setSessionCookie, currentUser, throttle, clearThrottle } from './auth.js';

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '256kb' }));
app.use(cookieParser());
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  next();
});

app.get('/health', async (req, res) => {
  try {
    const r = await q('SELECT now() AS db_time, (SELECT count(*) FROM students) AS students');
    res.json({ ok: true, db_time: r.rows[0].db_time, students: Number(r.rows[0].students) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

/* ---------- staff auth ---------- */
app.post('/api/staff/login', async (req, res) => {
  const { username, password } = req.body || {};
  const key = 'login:' + (username || '') + ':' + req.ip;
  if (!throttle(key)) return res.status(429).json({ error: 'too_many_attempts' });
  const s = await checkPassword(String(username || '').trim(), String(password || ''));
  if (!s) return res.status(401).json({ error: 'bad_credentials' });
  clearThrottle(key);
  const hours = 14;
  const token = await createSession({ staff_id: s.id, hours, ua: req.get('user-agent') });
  setSessionCookie(res, token, hours);
  res.json({ id: s.id, name: s.full_name, role: s.role, floors: s.floors, points: s.points });
});

app.post('/api/logout', async (req, res) => {
  const u = await currentUser(req);
  if (u) await q('UPDATE sessions SET revoked_at=now() WHERE id=$1', [u.session_id]);
  res.clearCookie('sid', { path: '/' });
  res.json({ ok: true });
});

app.get('/api/me', async (req, res) => {
  const u = await currentUser(req);
  if (!u) return res.status(401).json({ error: 'unauthorized' });
  res.json({ staff: !!u.staff_id, name: u.staff_name || u.guardian_name,
             role: u.role, floors: u.floors, points: u.points });
});

app.use('/api/admin', admin);
app.use('/api/parent', parent);
app.use('/api/staff', staffApi);
app.use('/api/requests', requests);

/* registration links: /r/<token> — the page reads the token from the URL itself */
app.get('/r/:token', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'register.html')));

app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'server_error' }); });
app.listen(process.env.PORT || 3000, '127.0.0.1', () => console.log('themar up'));
