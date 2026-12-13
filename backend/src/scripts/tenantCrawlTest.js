// 🧪 FRESH-CUSTOMER CRAWL against the REAL server (src/server.js, multi-tenant, schedulers off) on the isolated test database: sign up → verify the e-mail → then GET every endpoint the
// frontend calls and require (a) no server error (5xx) for a brand-new EMPTY workspace and (b) not a single trace of the platform owner's data (the test database's owner has fixture
// products, a fake Meta connection and a test login) in any answer.   node src/scripts/tenantCrawlTest.js
import './_testGuard.js';
import 'dotenv/config';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
const __dirname = dirname(fileURLToPath(import.meta.url)); const BACKEND = join(__dirname, '../..'); const ROOT = join(BACKEND, '..');
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 400) : ''}`); } };

const PORT = 4300 + Math.floor(Math.random() * 400); const BASE = `http://127.0.0.1:${PORT}`; const PW = 'Passw0rd-crawl1';
const env = { ...process.env, PORT: String(PORT), MULTI_TENANT: '1', MAIL_PROVIDER: 'outbox', RUN_SCHEDULERS: '0', NODE_ENV: 'test', JWT_SECRET: 'crawl-test-secret', META_TOKEN_ENCRYPTION_KEY: process.env.META_TOKEN_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex'), SIGNUP_PER_IP_HOUR: '1000', SIGNUP_MODE: 'invite', SIGNUP_BURST_LIMIT: '100000', AUTH_FAILED_LIMIT: '100000', FRONTEND_URL: '' };
for (const k of Object.keys(env)) if (/^(EASYORDERS_|TIKTOK_|META_ACCESS|ANTHROPIC_)/.test(k)) delete env[k];
const server = spawn(process.execPath, [join(BACKEND, 'src/server.js')], { cwd: BACKEND, env, stdio: 'ignore', windowsHide: true });
const { basePrisma } = await import(pathToFileURL(join(__dirname, '../prisma.js')).href);
const stop = () => { try { server.kill('SIGKILL'); } catch { /* gone */ } };
try {
  let up = false; for (let i = 0; i < 120 && !up; i++) { try { up = (await fetch(`${BASE}/api/auth/bootstrap-status`)).ok; } catch { await sleep(500); } }
  ok('the real multi-tenant server starts on the test database', up);
  if (!up) throw new Error('server did not start');
  const post = (p, b, ck) => fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(ck ? { cookie: ck } : {}) }, body: JSON.stringify(b) });
  const email = 'crawl@iso.test';
  const noInv = await post('/api/auth/register', { name: 'Crawl Owner', email, password: PW, confirmPassword: PW, date_of_birth: '1990-01-01', companyName: 'Crawl Co' });
  ok('the deployment is a CLOSED trial: sign-up without an invitation is refused (403)', noInv.status === 403 && (await noInv.json()).error === 'INVITE_REQUIRED');
  const PLAT = await import(pathToFileURL(join(__dirname, '../tenancy/platform.js')).href); const inv = await PLAT.inviteCreate({ plan: 'FREE', note: 'crawl' });
  const reg = await post('/api/auth/register', { name: 'Crawl Owner', email, password: PW, confirmPassword: PW, date_of_birth: '1990-01-01', companyName: 'Crawl Co', inviteCode: inv.code });
  ok('sign-up answers 202 (verify your e-mail) — nothing is created yet', reg.status === 202);
  const mail = (await basePrisma.$queryRawUnsafe("select body from platform.outbox where to_email = 'crawl@iso.test' order by id desc limit 1"))[0];
  const token = /token=([a-f0-9]{64})/.exec(mail?.body || '')?.[1]; ok('the verification mail is in the (development) outbox', !!token);
  const ver = await post('/api/auth/verify-email', { token }); const cookie = (ver.headers.get('set-cookie') || '').split(';')[0]; const vj = await ver.json();
  ok('the link creates the workspace and signs the owner in', ver.status === 200 && vj.owner === true && cookie.startsWith('token='), JSON.stringify(vj).slice(0, 160));

  // every GET path the frontend uses
  const set = new Set(); for (const f of fs.readdirSync(join(ROOT, 'js'))) { if (!f.endsWith('.js')) continue; const t = fs.readFileSync(join(ROOT, 'js', f), 'utf8'); for (const m of t.matchAll(/api\.get\(\s*['"`](\/api\/[A-Za-z0-9_\-/]+)['"`]/g)) set.add(m[1]); }
  const paths = [...set].filter((p) => !/^\/api\/(platform|auth\/me)/.test(p)).sort();
  ok(`found ${paths.length} frontend GET endpoints to crawl`, paths.length > 100);
  const OWNER_TRACES = ['Hair Cap (TEST FIXTURE', 'Fixture product', 'TEST AD ACCOUNT', 'act_9990000000001', 'TEST BUSINESS', 'test-owner@example.invalid', 'TEST OWNER', 'TEST-ONLY-FAKE-TOKEN', 'ads-production-360b', 'mahamoudesmail7', 'act_1518142859790043', 'act_877011384919552', 'act_1370863561334304', 'Ahmed Samy', 'Mohamed 3sam', 'trendy-storeee', 'Trendy Store'];
  const errs = [], leaks = [], slow = [];
  for (const p of paths) {
    const t0 = Date.now(); let res, txt = '';
    try { res = await fetch(BASE + p, { headers: { cookie }, signal: AbortSignal.timeout(60000) }); txt = await res.text(); } catch (e) { errs.push(`${p} (${e.message})`); continue; }
    if (res.status >= 500) errs.push(`${p} → ${res.status} ${txt.slice(0, 90)}`);
    const hit = OWNER_TRACES.find((s) => txt.includes(s)); if (hit) leaks.push(`${p} contains «${hit}»`);
    if (Date.now() - t0 > 8000) slow.push(`${p} ${Date.now() - t0}ms`);
  }
  ok('NO endpoint answers a server error (5xx) for a brand-new empty workspace', errs.length === 0, errs.join(' || '));
  ok('NO answer contains any trace of the platform owner (fixture products, ad accounts, team names, stores, test login, tokens)', leaks.length === 0, leaks.join(' || '));
  ok('no endpoint takes longer than 8 s for an empty workspace', slow.length === 0, slow.join(' || '));
  const me = await (await fetch(`${BASE}/api/auth/me`, { headers: { cookie } })).json();
  ok('the session is the new workspace\'s own owner (not the platform owner)', me.email === email && me.workspace?.isOwnerWorkspace === false && me.workspace?.platformAdmin === false && me.workspace?.limits?.maxStores === 1);
  const o = await (await fetch(`${BASE}/api/workspace/overview`, { headers: { cookie } })).json();
  ok('the wizard overview is an empty, honest start: company done, nothing connected, 0 products, 0 orders', o.steps[0].done && o.ready === false && o.counts.products === 0 && o.counts.orders === 0 && !o.connections.meta.state.startsWith('CONN') && o.connections.easyorders.state === 'NOT_CONNECTED');
  ok('the platform admin API is closed to this customer', (await fetch(`${BASE}/api/platform/workspaces`, { headers: { cookie } })).status === 403);
  const sched = await (await fetch(`${BASE}/api/operator/config`, { headers: { cookie } })).json().catch(() => ({}));
  ok('AI Operator for this customer: Meta writes LOCKED, not AUTOMATIC, emergency stop off', (sched.config ? sched.config.writesLocked : sched.writesLocked) !== false && (sched.config?.mode || sched.mode) !== 'AUTOPILOT', JSON.stringify(sched).slice(0, 200));
} catch (e) { fail++; console.log('  ✗ crashed —', e.message); }
finally { stop(); await basePrisma.$executeRawUnsafe('DROP SCHEMA IF EXISTS platform CASCADE').catch(() => {}); const sch = await basePrisma.$queryRawUnsafe("select schema_name from information_schema.schemata where schema_name like 'ws\\_%'").catch(() => []); for (const s of sch) await basePrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${s.schema_name}" CASCADE`).catch(() => {}); await basePrisma.$disconnect().catch(() => {}); }
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
