/*
 * npm test — every suite against a fresh database and a fresh server.
 * Exit code is non-zero if anything fails, so CI blocks the merge.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { start } from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const only = process.argv[2];
const suites = fs.readdirSync(path.join(HERE, 'suites')).filter(f => f.endsWith('.mjs')).sort()
  .filter(f => !only || f.includes(only));

let pass = 0, fail = 0;
const failures = [];

for (const file of suites) {
  const mod = await import(pathToFileURL(path.join(HERE, 'suites', file)).href);
  const needsServer = mod.server !== false;
  console.log(`\n━━ ${file.replace('.mjs', '')} ━━`);
  if (mod.setup?.browser && process.env.THEMAR_NO_BROWSER) {
    console.log('  skipped — THEMAR_NO_BROWSER is set');
    continue;
  }
  if (mod.setup?.realPg && !process.env.THEMAR_TEST_PG) {
    console.log('  skipped — needs a real PostgreSQL server (set THEMAR_TEST_PG; CI does)');
    continue;
  }
  const env = needsServer ? await start(mod.setup || {}) : {};
  const ok = (cond, label, extra = '') => {
    if (cond) { pass++; console.log(`  ok   ${label}`); }
    else { fail++; failures.push(`${file}: ${label}`); console.log(`  FAIL ${label}${extra ? '  :: ' + extra : ''}`); }
  };
  const head = t => console.log(`\n  ── ${t}`);
  try {
    await mod.default({ ...env, ok, head });
  } catch (e) {
    fail++; failures.push(`${file}: crashed — ${e.message}`);
    console.log(`  FAIL suite crashed: ${e.stack}`);
    if (env.appLog) console.log(env.appLog().split('\n').slice(-20).join('\n'));
  } finally {
    if (env.stop) await env.stop();
  }
}

console.log(`\n${'═'.repeat(56)}\n  ${pass} passed, ${fail} failed across ${suites.length} suites\n${'═'.repeat(56)}`);
if (failures.length) console.log(failures.map(f => '  ✗ ' + f).join('\n'));
process.exit(fail ? 1 : 0);
