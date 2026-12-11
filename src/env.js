/*
 * Load /opt/themar/.env when the variables are not already in the
 * environment. The service gets them from systemd; command-line tools
 * (migrate, mkadmin) run by hand do not.
 */
import fs from 'node:fs';

export function loadEnv(paths = [process.env.THEMAR_ENV || '/opt/themar/.env']) {
  if (process.env.DATABASE_URL) return;
  for (const p of paths) {
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
    return;
  }
}
