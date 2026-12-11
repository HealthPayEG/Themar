/*
 * Static guards: each checks for a pattern that has already caused a real
 * bug in this codebase, so it cannot be reintroduced without failing CI.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const server = false;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const pages = fs.readdirSync(path.join(ROOT, 'public')).filter(f => f.endsWith('.html'));
const sources = fs.readdirSync(path.join(ROOT, 'src')).filter(f => f.endsWith('.js'));

export default async function ({ ok, head }) {
  head('pages — no inline script, strict CSP holds');
  /* Every page loads common.js and its own file from /js; there is no inline
     <script> and no on…= attribute anywhere, in the HTML or in markup built
     by the scripts. That is what lets the CSP say script-src 'self'. */
  const scripts = fs.readdirSync(path.join(ROOT, 'public', 'js')).filter(f => f.endsWith('.js'));
  const sourceOf = f => read('public/' + f) + (fs.existsSync(path.join(ROOT, 'public/js', f.replace('.html', '.js')))
    ? read('public/js/' + f.replace('.html', '.js')) : '');
  for (const f of pages) {
    const html = read('public/' + f), all = sourceOf(f);
    ok(!/<script(?![^>]*\ssrc=)[^>]*>/i.test(html), `${f}: no inline <script>`);
    ok(html.includes('<script src="/common.js"></script>'), `${f}: loads common.js`);
    ok(html.includes(`<script src="/js/${f.replace('.html', '.js')}"></script>`), `${f}: loads its own script file`);
    const inline = [...all.matchAll(/\son[a-z]+\s*=\s*["'`]/gi)].map(m => m[0].trim());
    ok(!inline.length, `${f}: no inline event handlers`, inline.slice(0, 5).join(' '));
    /* data-args are plain values; text from the database never goes in one */
    const args = [...all.matchAll(/data-args="([^"]*)"/g)].map(m => m[1])
      .filter(v => v.split(',').some(p => p.includes('${') && !/^\$\{\s*[\w.]+\.(?:id|request_id|student_id|guardian_id|class_id)\s*\}$|^\$\{\s*i\s*\}$/.test(p)));
    ok(!args.length, `${f}: data-args carry ids only`, args.join(' | '));
    /* every name the markup calls is registered with UI.actions */
    const used = new Set([...all.matchAll(/data-(?:click|input|change)="([\w$]+)"/g)].map(m => m[1]));
    const reg = (all.match(/UI\.actions\(\{([\s\S]*?)\}\)/) || ['', ''])[1].split(/[\s,]+/).filter(Boolean);
    const missing = [...used].filter(n => n !== 'go' && !reg.includes(n));
    ok(!missing.length, `${f}: every action is registered`, missing.join(', '));
    ok(!/^const (esc|AR) =/m.test(all), `${f}: uses the shared esc/AR from common.js`);
    const native = [...all.matchAll(/(?<![\w.])(prompt|confirm|alert)\(/g)].map(m => m[1]);
    ok(!native.length, `${f}: no browser prompt/confirm/alert`, native.join(', '));
  }
  const csp = read('src/server.js');
  ok(/"script-src 'self'"/.test(csp) && !/script-src[^"]*unsafe-inline/.test(csp), "CSP: script-src 'self', no unsafe-inline");

  head('server — patterns behind earlier failures');
  for (const f of sources) {
    const s = read('src/' + f);
    /* a pool query inside a transaction needs a second connection while the
       first is held: deadlock once the pool is busy */
    let i = 0, inTx = [];
    while ((i = s.indexOf('tx(', i)) !== -1) {
      const start = s.indexOf('{', i); let d = 0, j = start;
      for (; j < s.length; j++) { if (s[j] === '{') d++; else if (s[j] === '}') { d--; if (!d) break; } }
      const body = s.slice(start, j);
      if (/(^|[^.\w])(q|getSettings|currentUser)\(/.test(body)) inTx.push(s.slice(0, i).split('\n').length);
      i = j;
    }
    ok(!inTx.length, `${f}: no pool query inside a transaction`, 'lines ' + inTx.join(','));

    /* a parameter reused with no cast once broke the PIN lockout entirely */
    const risky = [];
    for (const m of s.matchAll(/`([^`]*?\b(?:SELECT|UPDATE|INSERT|DELETE)\b[^`]*?)`/gs)) {
      const counts = {};
      for (const p of m[1].matchAll(/\$(\d+)(::\w+)?/g)) (counts[p[1]] ||= []).push(!!p[2]);
      for (const [n, casts] of Object.entries(counts))
        if (casts.length > 1 && !casts.some(Boolean)) risky.push(`$${n}@${s.slice(0, m.index).split('\n').length}`);
    }
    ok(!risky.length, `${f}: every reused SQL parameter has an explicit type somewhere`, risky.join(' '));
  }

  head('server — every async route answers on error');
  const server = read('src/server.js');
  const bare = [...server.matchAll(/app\.(get|post|put|patch|delete)\('[^']+',\s*async/g)]
    .filter(m => !server.slice(m.index, m.index + 400).includes('try'));
  ok(!bare.length, 'no unwrapped async handler in server.js', bare.map(m => m[0]).join(' | '));
  ok(/uncaughtException[\s\S]{0,200}process\.exit\(1\)/.test(server), 'an uncaught exception exits for a clean restart');

  head('authorization is declared, not implied');
  const staff = read('src/staff.js');
  for (const route of ['/hand', '/cancel', '/manual', '/override'])
    ok(new RegExp(`staff\\.post\\('${route}', only\\('gate', 'admin'\\)`).test(staff), `${route} is gate or admin only`);

  head('server scripts');
  const { execFileSync } = await import('node:child_process');
  for (const f of fs.readdirSync(path.join(ROOT, 'deploy')).filter(f => f.endsWith('.sh'))) {
    let err = '';
    try { execFileSync('bash', ['-n', path.join(ROOT, 'deploy', f)], { stdio: 'pipe' }); }
    catch (e) { err = String(e.stderr || e.message).slice(0, 120); }
    ok(!err, `deploy/${f} parses`, err);
  }
  const install = read('deploy/install.sh');
  for (const cmd of ['themar-deploy', 'themar-rollback', 'themar-backup', 'themar-restore'])
    ok(install.includes(`/usr/local/bin/${cmd}`), `install.sh installs ${cmd}`);
  ok(fs.existsSync(path.join(ROOT, 'docs', 'RESTORE.md')), 'the restore guide is in the repo');

  head('migrations');
  const files = fs.readdirSync(path.join(ROOT, 'migrations')).sort();
  ok(files.every(f => /^\d{3}_[\w-]+\.sql$/.test(f)), 'named NNN_description.sql', files.join(', '));
  ok(files.map(f => f.slice(0, 3)).join() === files.map((_, k) => String(k + 1).padStart(3, '0')).join(),
    'numbered without gaps or repeats');
  ok(!fs.existsSync(path.join(ROOT, 'schema.sql')), 'no second source of truth for the schema');
}
