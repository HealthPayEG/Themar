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
/* a full 2000-row import is about 290 KB of UTF-8 Arabic, so the limit
   has to sit above the row cap the import page advertises */
app.use(express.json({ limit: '2mb' }));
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

/* Express 4 does not catch a rejected promise from an async handler: it
   becomes an unhandled rejection, which ends the process. One database
   hiccup during dismissal would take every screen down at once, so every
   async handler below is wrapped. */
const route = fn => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

/* ---------- staff auth ---------- */
app.post('/api/staff/login', route(async (req, res) => {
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
}));

app.post('/api/logout', route(async (req, res) => {
  const u = await currentUser(req);
  if (u) await q('UPDATE sessions SET revoked_at=now() WHERE id=$1', [u.session_id]);
  res.clearCookie('sid', { path: '/' });
  res.json({ ok: true });
}));

app.get('/api/me', route(async (req, res) => {
  const u = await currentUser(req);
  if (!u) return res.status(401).json({ error: 'unauthorized' });
  res.json({ staff: !!u.staff_id, name: u.staff_name || u.guardian_name,
             role: u.role, floors: u.floors, points: u.points });
}));

app.use('/api/admin', admin);
app.use('/api/parent', parent);
app.use('/api/staff', staffApi);
app.use('/api/requests', requests);

/* registration links: /r/<token> — the page reads the token from the URL itself */
app.get('/r/:token', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'register.html')));

app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

/* body-parser reports a too-large or malformed body with its own status.
   Reporting those as 500 hides a client mistake behind a server fault and
   fills the log with false alarms. */
app.use((err, req, res, next) => {
  const status = Number(err?.status || err?.statusCode) || 500;
  if (status >= 500) console.error(err);
  if (res.headersSent) return;
  const code = err?.type === 'entity.too.large' ? 'payload_too_large'
             : err?.type === 'entity.parse.failed' ? 'bad_json'
             : status >= 500 ? 'server_error' : 'bad_request';
  res.status(status).json({ error: code });
});

/* Last resort. A stray rejection should cost one request, not the service;
   systemd restarts us on a genuine crash. */
process.on('unhandledRejection', e => console.error('unhandled rejection:', e));
process.on('uncaughtException', e => { console.error('uncaught exception:', e); });

/* expired and revoked sessions are of no further use; a parent session
   lasts 90 days, so sweep daily rather than never. */
async function pruneSessions() {
  try {
    const r = await q(`DELETE FROM sessions
                        WHERE expires_at < now() - interval '7 days'
                           OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days')`);
    if (r.rowCount) console.log(`pruned ${r.rowCount} old session(s)`);
  } catch (e) { console.error('session prune failed:', e.message); }
}
setTimeout(pruneSessions, 30_000).unref?.();
setInterval(pruneSessions, 24 * 60 * 60 * 1000).unref?.();

const server = app.listen(process.env.PORT || 3000, '127.0.0.1', () => console.log('themar up'));
for (const sig of ['SIGTERM', 'SIGINT'])
  process.on(sig, () => server.close(() => process.exit(0)));
