// Real-OpenAI check through the platform's CENTRAL key, for ONE throw-away customer workspace with a tiny spending cap.
//   node src/scripts/realOpenAiCheck.mjs                       DRY RUN (default): the whole path with a stubbed OpenAI — costs nothing, proves the plumbing
//   OPENAI_API_KEY=sk-… CONFIRM_REAL_OPENAI=yes node src/scripts/realOpenAiCheck.mjs --live     LIVE: exactly ONE tiny real request (max 16 output tokens), then proves the cap blocks the next one
// What it does: creates an isolated LOCAL database (inst_aicheck, loopback only) + a test workspace "AI Check" with daily $0.05 / monthly $0.20,
// runs the call(s) through the same gateway the app uses, prints model / tokens / estimated cost / the platform ledger row, then lowers the cap to what was spent
// and shows the next request is refused BEFORE any network call. The key is read from the environment only and is never printed or stored.
// Nothing here touches production or any real customer: the database is dropped at the end (use --keep to inspect it).
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const live = process.argv.includes('--live'); const keep = process.argv.includes('--keep');
const here = path.dirname(fileURLToPath(import.meta.url)); const BACKEND = path.resolve(here, '../..');
if (live) {
  if (!String(process.env.OPENAI_API_KEY || '').trim()) { console.error('LIVE mode needs OPENAI_API_KEY in the environment (the platform\'s central key).'); process.exit(1); }
  if (process.env.CONFIRM_REAL_OPENAI !== 'yes') { console.error('LIVE mode spends real money (a few hundredths of a cent). Re-run with CONFIRM_REAL_OPENAI=yes to confirm.'); process.exit(1); }
}
const { PORT: PGPORT, USER, PASSWORD, isUp, pgModuleUrl } = await import(pathToFileURL(path.join(BACKEND, 'tools/localpg/localPg.mjs')).href);
if (!(await isUp())) { const c = spawn(process.execPath, [path.join(BACKEND, 'tools/localpg/localPg.mjs'), 'serve'], { cwd: BACKEND, detached: true, stdio: 'ignore', windowsHide: true }); c.unref(); for (let i = 0; i < 180 && !(await isUp()); i++) await sleep(500); }
const DB = 'inst_aicheck'; const url = `postgresql://${USER}:${PASSWORD}@127.0.0.1:${PGPORT}/${DB}?connection_limit=6`;
const pg = (await import(await pgModuleUrl())).default;
let admin = null; for (let i = 0; i < 40 && !admin; i++) { const c = new pg.Client({ host: '127.0.0.1', port: PGPORT, user: USER, password: PASSWORD, database: 'postgres' }); try { await c.connect(); admin = c; } catch { await c.end().catch(() => {}); await sleep(1000); } } // the server may still be starting up
if (!admin) { console.error('local PostgreSQL is not accepting connections'); process.exit(1); }
await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${DB}`);
const push = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['prisma', 'db', 'push', '--skip-generate'], { cwd: BACKEND, env: { ...process.env, DATABASE_URL: url }, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', shell: process.platform === 'win32' });
if (push.status !== 0) { console.error('schema push failed:', String(push.stderr || '').slice(-400)); process.exit(1); }

// ---- environment for THIS process only (before the app modules load) ----
process.env.DATABASE_URL = url; delete process.env.DIRECT_DATABASE_URL; delete process.env.TENANT_DATABASE_URL;
process.env.MULTI_TENANT = '1'; process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(16).toString('hex'); process.env.META_TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
process.env.MAIL_PROVIDER = 'outbox'; delete process.env.OPENAI_MONTHLY_BUDGET_USD;
let networkCalls = 0; const realFetch = globalThis.fetch;
globalThis.fetch = async (u, o) => {
  if (!/api\.openai\.com/.test(String(u))) return realFetch(u, o);
  networkCalls++;
  if (live) return realFetch(u, o);
  return { ok: true, status: 200, json: async () => ({ id: 'resp_dry', output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }], usage: { input_tokens: 22, output_tokens: 2 } }), text: async () => '' };
};
if (!live) { process.env.OPENAI_API_KEY = 'sk-DRY-RUN-NOT-A-REAL-KEY'; process.env.AI_PRICE_ROUTINE_INPUT_PER_1M = '0.4'; process.env.AI_PRICE_ROUTINE_OUTPUT_PER_1M = '1.6'; }

const imp = (rel) => import(pathToFileURL(path.join(BACKEND, 'src', rel)).href);
const PLAT = await imp('tenancy/platform.js'); const CTX = await imp('tenancy/context.js'); const WS = await imp('tenancy/workspaces.js'); const AI = await imp('services/aiGateway/index.js'); const BUD = await imp('services/aiGateway/budget.js'); const { basePrisma } = await imp('prisma.js'); const CL = await imp('tenancy/clients.js');
let bad = 0; const line = (ok, text) => { if (!ok) bad++; console.log(`  ${ok ? '✅' : '❌'} ${text}`); };
console.log(`\nOpenAI central-key check — ${live ? 'LIVE (one real request)' : 'DRY RUN (stubbed OpenAI)'}`);
try {
  await PLAT.ensurePlatformSchema();
  const { workspace } = await WS.signupWorkspace({ companyName: 'AI Check', name: 'AI Check Owner', email: 'aicheck@example.invalid', passwordHash: 'x', dateOfBirth: '1990-01-01' });
  await PLAT.updateWorkspace(workspace.id, { ai_daily_usd: 0.05, ai_monthly_usd: 0.2 }); PLAT._resetPlatformCacheForTests();
  const ws = await PLAT.getWorkspace(workspace.id); const run = (fn) => CTX.runInWorkspace(ws, fn);
  line(ws.ai.enabled && ws.ai.dailyUsd === 0.05 && ws.ai.monthlyUsd === 0.2, `test workspace created with its OWN limits: $${ws.ai.dailyUsd}/day · $${ws.ai.monthlyUsd}/month (plan ceilings are not shared)`);
  const b0 = await run(() => BUD.checkBudget()); line(b0.ok && !b0.blocked, 'before any call the workspace is under its ceiling');
  const r = await run(() => AI.generateText({ feature: 'check.central_key', tier: 'routine', system: 'Reply with the single word OK.', messages: [{ role: 'user', content: 'ping' }], maxTokens: 16 }));
  line(typeof r.text === 'string' && r.text.length > 0, `the request went through the gateway with the central key — answer: "${String(r.text).slice(0, 20)}" · model: ${r.model}`);
  const led = await PLAT.aiUsageFor(ws.id);
  line(led.today.calls === 1, `ledger: ${led.today.calls} call · ${Math.round(led.month.inputTokens)} in / ${Math.round(led.month.outputTokens)} out tokens · $${led.today.costUsd.toFixed(6)} (platform view of THIS workspace only)`);
  const priced = !!(process.env.AI_PRICE_ROUTINE_INPUT_PER_1M && process.env.AI_PRICE_ROUTINE_OUTPUT_PER_1M);
  console.log(`  ${priced ? 'ℹ️ ' : '⚠️ '} per-token prices are ${priced ? 'configured' : 'NOT configured (AI_PRICE_ROUTINE_*): cost shows $0 and limits use the conservative per-call allowance $' + (process.env.AI_TENANT_FALLBACK_COST_PER_CALL_USD || '0.01')}`);
  const spent = led.today.costUsd; const cap = spent / 2; // half of what was really spent: the next request cannot fit
  await PLAT.updateWorkspace(ws.id, { ai_daily_usd: cap }); PLAT._resetPlatformCacheForTests(); const ws2 = await PLAT.getWorkspace(ws.id);
  const before = networkCalls; let blocked = null; try { await CTX.runInWorkspace(ws2, () => AI.generateText({ feature: 'check.central_key', tier: 'routine', system: 's', messages: [{ role: 'user', content: 'again' }], maxTokens: 16 })); } catch (e) { blocked = e; }
  line(!!blocked && blocked.budgetBlocked === true && networkCalls === before, `with the daily cap lowered below what was spent (${spent.toFixed(6)} spent, cap ${cap.toFixed(6)}), the next request is REFUSED before any call to OpenAI ("${String(blocked?.message).slice(0, 60)}")`);
  const off = await PLAT.updateWorkspace(ws.id, { ai_enabled: false }); PLAT._resetPlatformCacheForTests(); const ws3 = await PLAT.getWorkspace(ws.id);
  line((await CTX.runInWorkspace(ws3, () => BUD.checkBudget())).reason === 'AI_DISABLED', 'the platform admin kill-switch (AI off for this workspace) works');
  const own = await CTX.runInWorkspace(ws, async () => { const { prisma } = await imp('prisma.js'); return prisma.aiUsageLog.findMany({ select: { feature: true, error: true } }); }); line(!JSON.stringify([led, own]).includes('sk-'), `the key appears in no ledger / usage-log row; this workspace's own log holds only its own calls (${own.length})`);
} catch (e) { bad++; console.log('  ❌ check crashed:', String(e.message).replace(/sk-[A-Za-z0-9_-]+/g, 'sk-…')); }
finally {
  await CL.disconnectAllTenants().catch(() => {}); await basePrisma.$disconnect().catch(() => {});
  if (!keep) await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {}); await admin.end();
}
console.log(bad ? `\n❌ ${bad} check(s) failed` : '\n✅ all checks passed'); process.exit(bad ? 1 : 0);
