#!/usr/bin/env node
/*
 * Create or reset a staff account from the command line.
 *
 *   node mkadmin.js <username> "<full name>" <admin|gate|floor> [point_ids]
 *
 * Examples:
 *   node mkadmin.js ahmad "أحمد" admin
 *   node mkadmin.js gate  "مشرف البوابة" gate
 *   node mkadmin.js mona  "منى سعيد" floor 2,3
 *
 * The password is typed in, not passed as an argument, so it never
 * lands in shell history or the process list.
 */
import fs from 'node:fs';
import readline from 'node:readline';
import bcrypt from 'bcryptjs';

/* load /opt/themar/.env when the variables are not already set */
if (!process.env.DATABASE_URL) {
  for (const p of ['/opt/themar/.env', new URL('.env', import.meta.url).pathname]) {
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
    break;
  }
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set and /opt/themar/.env was not found');
  process.exit(1);
}

const [, , username, fullName, role, pointsArg] = process.argv;

if (!username || !fullName || !role) {
  console.error('usage: node mkadmin.js <username> "<full name>" <admin|gate|floor> [point_ids]');
  process.exit(1);
}
if (!['admin', 'gate', 'floor'].includes(role)) {
  console.error('role must be one of: admin, gate, floor');
  process.exit(1);
}
if (!/^[a-z0-9_.-]{3,30}$/.test(username)) {
  console.error('username: 3-30 lowercase letters, digits, dot, dash or underscore');
  process.exit(1);
}

/* an empty argument must give an empty array, not [0] —
   a supervisor scoped to point 0 would see no queue at all */
const points = (pointsArg || '')
  .split(',').map(s => Number(s.trim()))
  .filter(n => Number.isInteger(n) && n > 0);

function askPassword() {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question('password: ', a => { process.stdout.write('\n'); rl.close(); resolve(a.trim()); });
    /* echo the prompt but not the characters typed after it */
    rl._writeToOutput = s => { if (s.startsWith('password')) rl.output.write(s); };
  });
}

const password = await askPassword();
if (password.length < 6) {
  console.error('password must be at least 6 characters');
  process.exit(1);
}

/* imported after the env is in place, because db.js opens the pool on load */
const { q, pool } = await import('./src/db.js');

const hash = await bcrypt.hash(password, 10);
const { rows } = await q(
  `INSERT INTO staff (username, full_name, role, password_hash, points)
   VALUES ($1,$2,$3,$4,$5)
   ON CONFLICT (username) DO UPDATE
     SET full_name = EXCLUDED.full_name,
         role      = EXCLUDED.role,
         password_hash = EXCLUDED.password_hash,
         points    = EXCLUDED.points,
         active    = true,
         deleted_at = NULL
   RETURNING id, username, full_name, role, points`,
  [username, fullName, role, hash, points]);

console.log('✓', JSON.stringify(rows[0], null, 2));
await pool.end();
