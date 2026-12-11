/*
 * A real PostgreSQL (PGlite, compiled to WebAssembly) behind a real
 * wire-protocol socket, the schema built by the real migration runner, and
 * the real server started as a child process. Nothing is mocked.
 *
 * The pool is held to ONE connection on purpose: code that opens a second
 * connection inside a transaction deadlocks here at once, instead of only
 * under load in production.
 */
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from '../src/migrate.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const freePort = () => new Promise((ok, no) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); });
  s.on('error', no);
});

export async function start({ legacySql } = {}) {
  const db = await PGlite.create();
  if (legacySql) await db.exec(legacySql);
  const pgPort = await freePort();
  /* pg's pool throws a connection away after any SQL error (a duplicate
     phone, say) and opens a fresh one while the old is still closing. With
     the socket's default of one connection that overlap was refused about
     one run in eight — the long-standing "intermittent core failure". The
     app's own pool stays at one (PG_POOL_MAX below), so in-transaction
     deadlocks still surface. */
  const socket = new PGLiteSocketServer({ db, port: pgPort, host: '127.0.0.1', maxConnections: 4,
    debug: !!process.env.SOCK_DEBUG });
  await socket.start();
  const url = `postgres://test:test@127.0.0.1:${pgPort}/postgres`;

  const log = [];
  await migrate({ connectionString: url, log: m => log.push(m) });

  const port = await freePort();
  const app = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: url, PORT: String(port), PG_POOL_MAX: '1', TZ: 'Africa/Cairo' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let appLog = '';
  app.stdout.on('data', d => (appLog += d));
  app.stderr.on('data', d => (appLog += d));

  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try { if ((await fetch(base + '/health')).ok) break; } catch {}
    if (i > 100) throw new Error('server did not start:\n' + appLog);
    await new Promise(r => setTimeout(r, 100));
  }

  /* direct database access for the test's own setup and assertions; only
     ever used between requests, never while the app holds a transaction */
  const sql = { query: (t, p = []) => db.query(t, p) };

  function actor(headers = {}) {
    let jar = '';
    return async (p, { method = 'GET', body, raw } = {}) => {
      const r = await fetch(base + p, {
        method,
        headers: { ...(body || raw ? { 'Content-Type': 'application/json' } : {}),
                   ...(jar ? { Cookie: jar } : {}), ...headers },
        body: raw !== undefined ? raw : (body ? JSON.stringify(body) : undefined),
        redirect: 'manual'
      });
      for (const c of r.headers.getSetCookie?.() || []) if (c.startsWith('sid=')) jar = c.split(';')[0];
      let data = null;
      try { data = await r.json(); } catch {}
      return { status: r.status, data, headers: r.headers };
    };
  }

  async function stop() {
    app.kill('SIGTERM');
    await new Promise(r => app.once('exit', r));
    await socket.stop();
    await db.close();
  }

  return { base, sql, actor, stop, migrationLog: log, appLog: () => appLog };
}
