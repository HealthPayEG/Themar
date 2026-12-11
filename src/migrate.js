/*
 * Apply each file in migrations/ exactly once, in order, and record it.
 *
 *   node src/migrate.js            apply what is pending
 *   node src/migrate.js --status   list applied and pending, change nothing
 *
 * Replaces re-running schema.sql on every deploy, which could create tables
 * but never change them: a column added to an existing table was skipped
 * with a NOTICE and the deploy still printed success.
 *
 * Rules for writing a migration:
 *   - never edit a file that has been applied; add a new one
 *   - keep each change usable by the release still running (add a column
 *     before code reads it; drop one only after no code uses it), because
 *     the deploy migrates before it switches releases
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import { loadEnv } from './env.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const sha = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

export async function migrate({ connectionString, log = console.log, statusOnly = false } = {}) {
  const client = new pg.Client({ connectionString, options: '-c timezone=Africa/Cairo' });
  await client.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);

    const files = fs.readdirSync(DIR).filter(f => /^\d{3}_[\w-]+\.sql$/.test(f)).sort();
    const { rows } = await client.query('SELECT name, checksum FROM schema_migrations');
    const done = new Map(rows.map(r => [r.name, r.checksum]));

    /* A database built before migrations existed already holds everything in
       001. Record it rather than run it, so its seed rows do not reappear. */
    if (!done.size && files[0]?.startsWith('001_')) {
      const { rows: [t] } = await client.query(`SELECT to_regclass('public.students') IS NOT NULL AS built`);
      if (t.built) {
        const body = fs.readFileSync(path.join(DIR, files[0]), 'utf8');
        if (!statusOnly)
          await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [files[0], sha(body)]);
        done.set(files[0], sha(body));
        log(`  ${files[0]}  recorded as baseline (database already built)`);
      }
    }

    let applied = 0;
    for (const f of files) {
      const body = fs.readFileSync(path.join(DIR, f), 'utf8');
      if (done.has(f)) {
        if (done.get(f) !== sha(body)) log(`  ! ${f} has changed since it was applied — add a new migration instead`);
        continue;
      }
      if (statusOnly) { log(`  ${f}  pending`); continue; }
      await client.query('BEGIN');
      try {
        await client.query(body);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [f, sha(body)]);
        await client.query('COMMIT');
        log(`  ${f}  applied`);
        applied++;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw new Error(`migration ${f} failed and was rolled back: ${e.message}`);
      }
    }
    if (!applied && !statusOnly) log('  database is up to date');
    return applied;
  } finally {
    await client.end();
  }
}

/* run directly */
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  loadEnv();
  if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set'); process.exit(1); }
  migrate({ connectionString: process.env.DATABASE_URL, statusOnly: process.argv.includes('--status') })
    .then(() => process.exit(0))
    .catch(e => { console.error(e.message); process.exit(1); });
}
