import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import { q, tx } from './db.js';
import { expireStaleRequests, pruneHistory, readSettings } from './rules.js';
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
/* The pages use inline scripts, so 'unsafe-inline' stays. What the policy
   still buys: if a script were ever injected, it could not load code from
   elsewhere or send anything to another server (connect-src 'self'). */
const CSP = [
  "default-src 'self'",
  /* our own files only: no inline <script>, no onclick="…" — markup that
     somehow got injected cannot run anything (public/common.js, Actions) */
  "script-src 'self'",
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'"
].join('; ');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=(), payment=()');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});

/* Defence in depth against cross-site requests. The session cookie is
   SameSite=Lax, which already stops browsers sending it on a cross-site
   POST; this also refuses any write whose Origin names another site. */
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const origin = req.get('origin');
  if (!origin) return next();
  let host = null;
  try { host = new URL(origin).host; } catch {}
  const self = req.get('x-forwarded-host') || req.get('host');
  if (host && host === self) return next();
  res.status(403).json({ error: 'cross_origin' });
});

/* says only whether the service and its database answer — no counts, no
   clock, nothing a stranger can learn from */
app.get('/health', async (req, res) => {
  try { await q('SELECT 1'); res.json({ ok: true }); }
  catch { res.status(503).json({ ok: false }); }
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
  const key = 'login:' + String(username || '').slice(0, 40) + ':' + req.ip;
  /* per account, and per address across all accounts */
  if (!throttle('login-ip:' + req.ip, 20) || !throttle(key))
    return res.status(429).json({ error: 'too_many_attempts' });
  const s = await checkPassword(String(username || '').trim(), String(password || ''));
  if (!s) return res.status(401).json({ error: 'bad_credentials' });
  clearThrottle(key);
  const hours = 14;
  const token = await createSession({ staff_id: s.id, hours, ua: req.get('user-agent') });
  setSessionCookie(res, token, hours);
  res.json({ id: s.id, name: s.full_name, role: s.role, floors: s.floors, points: s.points,
             must_change_password: !!s.must_change_password });
}));

/* Staff choose their own password. Required before anything else when the
   current one was set by an admin (new account or reset). Other sessions of
   the account are signed out; this one stays. */
const MIN_OWN_PASSWORD = 8;
app.post('/api/staff/password', route(async (req, res) => {
  const u = await currentUser(req);
  if (!u?.staff_id) return res.status(401).json({ error: 'unauthorized' });
  if (!throttle('pwchange:' + u.staff_id, 10)) return res.status(429).json({ error: 'too_many_attempts' });
  const current = String(req.body?.current || ''), next = String(req.body?.password || '');
  const { rows: [s] } = await q('SELECT password_hash FROM staff WHERE id = $1::int', [u.staff_id]);
  if (!s || !(await bcrypt.compare(current, s.password_hash)))
    return res.status(400).json({ error: 'wrong_current_password' });
  if (next.length < MIN_OWN_PASSWORD) return res.status(400).json({ error: 'weak_own_password' });
  if (next === current) return res.status(400).json({ error: 'same_password' });
  if (u.username && next.toLowerCase().includes(u.username.toLowerCase()))
    return res.status(400).json({ error: 'password_has_username' });
  await tx(async c => {
    await c.query(`UPDATE staff SET password_hash = $2, must_change_password = false, password_changed_at = now()
                    WHERE id = $1::int`, [u.staff_id, await bcrypt.hash(next, 10)]);
    await c.query(`UPDATE sessions SET revoked_at = now()
                    WHERE staff_id = $1::int AND id <> $2::int AND revoked_at IS NULL`, [u.staff_id, u.session_id]);
  });
  res.json({ ok: true });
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
             role: u.role, floors: u.floors, points: u.points,
             must_change_password: !!u.must_change_password });
}));

app.use('/api/admin', admin);
app.use('/api/parent', parent);
app.use('/api/staff', staffApi);
app.use('/api/requests', requests);

/* the review and import pages now live inside the admin page */
app.get(['/requests', '/requests.html'], (req, res) => res.redirect(302, '/admin#requests'));
app.get(['/import', '/import.html'], (req, res) => res.redirect(302, '/admin#import'));

/* registration links: /r/<token> — the page reads the token from the URL itself */
app.get('/r/:token', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'register.html')));

/* pages and their shared script are checked on every load, so a deploy is
   live at once and a page never runs against an older common.js */
app.use(express.static(PUBLIC_DIR, {
  extensions: ['html'],
  setHeaders: (res, file) => {
    if (/\.(html|js)$/.test(file)) res.setHeader('Cache-Control', 'no-cache');
  }
}));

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

/* Last resort.
   A stray rejected promise costs one request: every handler is wrapped, so
   one reaching here is a bug to log, not a reason to drop every screen.
   An uncaught exception is different — after one, the process state is
   undefined. Log it and exit; systemd starts a clean process in 3 seconds.
   (An earlier version logged and carried on, which kept a half-started
   release answering /health and defeated the deploy's automatic rollback.) */
process.on('unhandledRejection', e => console.error('unhandled rejection:', e));
process.on('uncaughtException', e => {
  console.error('uncaught exception — exiting for a clean restart:', e);
  process.exit(1);
});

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

/* daily records past the kept period (history_days, two school years) */
async function sweepHistory() {
  try {
    const n = await tx(async c => pruneHistory(c, (await readSettings(c)).history_days));
    const total = n ? Object.values(n).reduce((a, b) => a + b, 0) : 0;
    if (total) console.log('history sweep removed', JSON.stringify(n));
  } catch (e) { console.error('history sweep failed:', e.message); }
}
setTimeout(sweepHistory, 60_000).unref?.();
setInterval(sweepHistory, 24 * 60 * 60 * 1000).unref?.();

/* close requests left open from earlier days — otherwise one unfinished
   pickup blocks that child for every day after it */
async function sweepStale() {
  try {
    const n = await tx(c => expireStaleRequests(c));
    if (n) console.log(`closed ${n} request(s) left open from an earlier day`);
  } catch (e) { console.error('stale sweep failed:', e.message); }
}
setTimeout(sweepStale, 5_000).unref?.();
setInterval(sweepStale, 10 * 60 * 1000).unref?.();

const server = app.listen(process.env.PORT || 3000, '127.0.0.1', () => console.log('themar up'));
for (const sig of ['SIGTERM', 'SIGINT'])
  process.on(sig, () => server.close(() => process.exit(0)));
