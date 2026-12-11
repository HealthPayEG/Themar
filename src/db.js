import pg from 'pg';

const { Pool } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX) || 8,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  /* set at connection start-up rather than with a separate query, which
     would race the first real query on the same client */
  options: '-c timezone=Africa/Cairo'
});

pool.on('error', err => console.error('pg pool error', err));

export const q = (text, params) => pool.query(text, params);

/* run several statements as one unit; rolls back on any throw */
export async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/* append-only: the log is the audit trail, never updated or deleted */
export async function logEvent(client, {
  request_id = null, student_id = null,
  actor_type = null, actor_id = null, event, detail = null
}) {
  const run = client || pool;
  await run.query(
    `INSERT INTO events (request_id, student_id, actor_type, actor_id, event, detail)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [request_id, student_id, actor_type, actor_id, event, detail ? JSON.stringify(detail) : null]
  );
}

export async function getSettings() {
  const { rows } = await q('SELECT key, value FROM settings');
  return Object.fromEntries(rows.map(r => [r.key, r.value]));
}
