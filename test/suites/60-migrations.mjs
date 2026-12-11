/*
 * The migration runner against a database built the way production was
 * built before migrations existed — and a school that had since deleted
 * one of the seeded waiting points.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import net from 'node:net';
import { migrate } from '../../src/migrate.js';

export const server = false;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

async function database(seed) {
  const db = await PGlite.create();
  if (seed) await db.exec(seed);
  const port = await freePort();
  const sock = new PGLiteSocketServer({ db, port, host: '127.0.0.1' });
  await sock.start();
  return { db, url: `postgres://t:t@127.0.0.1:${port}/postgres`, stop: async () => { await sock.stop(); await db.close(); } };
}

export default async function ({ ok, head }) {
  /* the pre-migration production schema is the baseline file minus nothing:
     001 was written to be exactly it */
  const legacy = fs.readFileSync(path.join(ROOT, 'migrations', '001_baseline.sql'), 'utf8');

  head('a database built before migrations existed');
  const prod = await database(legacy);
  await prod.db.query(`DELETE FROM pickup_points WHERE name = 'شقة ٢'`);
  const log = [];
  await migrate({ connectionString: prod.url, log: m => log.push(m) });
  ok(log.some(l => l.includes('001_baseline.sql') && l.includes('baseline')), '001 is recorded, not re-run');
  ok((await prod.db.query(`SELECT count(*)::int n FROM pickup_points`)).rows[0].n === 2,
    'a point the school deleted does not come back');
  ok((await prod.db.query(`SELECT count(*)::int n FROM schema_migrations`)).rows[0].n === fs.readdirSync(path.join(ROOT, 'migrations')).length,
    'every migration is recorded');
  const again = [];
  await migrate({ connectionString: prod.url, log: m => again.push(m) });
  ok(again.join() === '  database is up to date', 'running again changes nothing', again.join(' / '));
  await prod.stop();

  head('a fresh database');
  const fresh = await database();
  await migrate({ connectionString: fresh.url, log: () => {} });
  ok((await fresh.db.query(`SELECT count(*)::int n FROM pickup_points`)).rows[0].n === 3, 'seeded with the three starter points');
  ok((await fresh.db.query(`SELECT to_regclass('public.sessions_live_idx') IS NULL AS gone`)).rows[0].gone,
    'the redundant index is not there');
  await fresh.stop();

  head('a migration that fails');
  const bad = await database();
  const dir = path.join(ROOT, 'migrations');
  const probe = path.join(dir, '999_test_failure.sql');
  fs.writeFileSync(probe, 'CREATE TABLE half_done (id int); SELECT no_such_function();');
  try {
    let threw = false;
    try { await migrate({ connectionString: bad.url, log: () => {} }); } catch { threw = true; }
    ok(threw, 'the runner stops with an error');
    ok((await bad.db.query(`SELECT to_regclass('public.half_done') IS NULL AS gone`)).rows[0].gone,
      'and leaves nothing half-applied');
  } finally {
    fs.unlinkSync(probe);
    await bad.stop();
  }
}
