// 🔒 Only the frontend comes out of the static server: backend code, documents, reports and tooling never do, however the path is written — and every frontend file is still served.
// Reads this checkout's own files and a temporary folder; no database row, no outside call.
//   node src/scripts/runTests.mjs staticFrontendTest
import './_testGuard.js';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 600) : ''}`); } };

const express = (await import('express')).default;
const { serveFrontend, isFrontendPath } = await imp('../middleware/frontendFiles.js');
const serve = async (root) => { const app = express(); app.get('/api/ping', (req, res) => res.json({ ok: true })); app.use(serveFrontend(root)); app.use((req, res) => res.status(404).json({ error: 'NOT_FOUND' })); return new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); }); };
const get = (server, path, method = 'GET') => new Promise((resolve) => { http.request({ host: '127.0.0.1', port: server.address().port, path, method }, (res) => { const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts).toString('utf8'), location: res.headers.location || null })); }).on('error', (e) => resolve({ status: 0, body: e.message })).end(); }); // the path is sent exactly as written

console.log('1. Private paths, however they are written');
const tmp = fs.mkdtempSync(join(os.tmpdir(), 'static-frontend-'));
const put = (rel, text) => { fs.mkdirSync(dirname(join(tmp, rel)), { recursive: true }); fs.writeFileSync(join(tmp, rel), text); };
for (const f of ['backend/package.json', 'backend/src/server.js', 'backend/src/scripts/x.mjs', 'backend/.env', 'docs/notes.md', 'docs/page.html', 'tests/t.js', 'node_modules/x/index.js', '.env', '.git/config', '.gitignore', 'package.json', 'README.md', 'backup-manifest.json', 'server.ps1', 'js/.secret', 'js/dump.sql', 'js/key.pem', 'js/notes.md', 'newfolder/a.js', 'secrets.json']) put(f, 'SECRET');
for (const f of ['app.html', 'privacy-policy.html', 'js/app.js', 'js/sub/deep.mjs', 'css/a.css', 'vendor/lib/x.min.js', 'vendor/img/e.jpg', 'vendor/lib/LICENSE.txt']) put(f, 'PUBLIC');
const small = await serve(tmp);
const ATTACKS = ['/backend/package.json', '/%62ackend/package.json', '/b%61ckend/src/server.js', '/BACKEND/package.json', '/Backend/src/scripts/x.mjs', '//backend/package.json', '/%2fbackend/package.json', '/./backend/package.json', '/js/%2e%2e/backend/package.json', '/js/..%2fbackend/package.json', '/js/../backend/package.json', '/js%2f..%2fbackend%2fpackage.json',
  '/css/%2e%2e%2f%2e%2e%2fbackend/package.json', '/backend%2Fpackage.json', '/backend%5Cpackage.json', '/js/..%5cbackend%5cpackage.json', '/backend./package.json', '/backend%20/package.json', '/backend/.env', '/%62ackend/%2eenv', '/docs/notes.md', '/%64ocs/notes.md', '/DOCS/page.html', '/docs/page', '/tests/t.js', '/node_modules/x/index.js', '/.env', '/%2eenv', '/.git/config', '/%2egit/config', '/.gitignore',
  '/package.json', '/%70ackage.json', '/README.md', '/backup-manifest.json', '/server.ps1', '/secrets.json', '/secrets%2ejson', '/js/.secret', '/js/%2esecret', '/js/dump.sql', '/js/key.pem', '/js/notes.md', '/newfolder/a.js', '/%ZZ', '/backend%00/package.json', '/%252e%252e/backend/package.json', '/%2562ackend/package.json', '/js/app.js%00.md', '/app.html::$DATA', '/C:/Windows/win.ini', '/js//..//..//backend/package.json'];
const leaked = []; for (const p of ATTACKS) { const r = await get(small, p); if (r.body.includes('SECRET') || r.status === 200 || r.status === 301 || r.status === 302) leaked.push(`${p} → ${r.status}`); }
ok(`${ATTACKS.length} ways of asking for a private file give nothing (no content, no redirect)`, !leaked.length, leaked.join(' · '));
const heads = []; for (const p of ['/%62ackend/package.json', '/docs/notes.md']) { const r = await get(small, p, 'HEAD'); if (r.status === 200) heads.push(p); }
ok('a HEAD request learns nothing either', !heads.length, heads.join());
const dirs = []; for (const p of ['/backend', '/docs', '/js', '/%62ackend', '/backend/', '/js/', '/tests']) { const r = await get(small, p); if (r.status !== 404) dirs.push(`${p} → ${r.status} ${r.location || ''}`); }
ok('folders are never listed or redirected to', !dirs.length, dirs.join(' · '));
const broken = []; for (const p of ['/app.html', '/app', '/privacy-policy', '/app.html?x=1', '/js/app.js', '/js/app.js?v=2', '/js/%61pp.js', '/js/sub/deep.mjs', '/css/a.css', '/vendor/lib/x.min.js', '/vendor/img/e.jpg', '/vendor/lib/LICENSE.txt']) { const r = await get(small, p); if (r.status !== 200 || !r.body.includes('PUBLIC')) broken.push(`${p} → ${r.status}`); }
ok('the frontend keeps being served', !broken.length, broken.join(' · '));
ok('api routes are untouched', (await get(small, '/api/ping')).status === 200 && (await get(small, '/api/unknown')).status === 404);
small.close(); fs.rmSync(tmp, { recursive: true, force: true });

console.log('\n2. This repository, file by file');
const ROOT = join(__dirname, '../../..');
const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (['node_modules', '.git'].includes(e.name)) continue; const p = join(d, e.name); if (e.isDirectory()) walk(p, out); else if (e.isFile()) out.push(relative(ROOT, p).split('\\').join('/')); } return out; };
const files = walk(ROOT);
const web = (f) => (/^[^/]+\.html$/.test(f) && !f.startsWith('.')) || /^(js|css|vendor)\//.test(f);
const wanted = files.filter(web); const others = files.filter((f) => !web(f));
const real = await serve(ROOT);
const url = (f) => `/${f.split('/').map(encodeURIComponent).join('/')}`;
const notServed = []; for (const f of wanted) { const r = await get(real, url(f), 'HEAD'); if (r.status !== 200) notServed.push(`${f} → ${r.status}`); }
ok(`every frontend file of this checkout is served (${wanted.length}: root pages, js, css, vendor)`, wanted.length > 100 && !notServed.length, notServed.slice(0, 8).join(' · '));
const served = []; for (const f of others) { for (const p of [url(f), url(f).replace(/^\/(.)/, (m, c) => `/%${c.charCodeAt(0).toString(16)}`)]) { const r = await get(real, p, 'HEAD'); if (r.status !== 404) served.push(`${p} → ${r.status}`); } }
ok(`none of the other files is served, plain or percent-encoded (${others.length} files)`, others.length > 500 && !served.length, served.slice(0, 8).join(' · '));
const bare = []; for (const f of wanted.filter((x) => x.endsWith('.html'))) { if ((await get(real, `/${f.slice(0, -5)}`, 'HEAD')).status !== 200) bare.push(f); }
ok('pages also open without «.html»', !bare.length, bare.join());
real.close();

const src = fs.readFileSync(join(__dirname, '../server.js'), 'utf8');
ok('the server serves static files only through this allow list', src.includes('app.use(serveFrontend(FRONTEND_ROOT))') && !/express\.static\(/.test(src) && !/sendFile\(/.test(src));
ok('the check itself refuses unreadable paths', isFrontendPath('/%E0%A4%A') === false && isFrontendPath('/js/a.js') === true && isFrontendPath('js/a.js') === false);

console.log(`\n${fail ? '❌' : '✅'} staticFrontendTest: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
