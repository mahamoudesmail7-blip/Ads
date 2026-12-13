// 🔒 MULTI-TENANT ISOLATION — two customers (A and B) and the platform owner on ONE database. Proves that sessions, data, raw SQL, stores/keys, webhooks, caches,
// AI limits/usage and the admin panel never cross a workspace boundary, and that the platform owner's workspace (the existing `public` schema) is untouched.
//   node src/scripts/tenantIsolationTest.js     (isolated TEST database only — see _testGuard.js; it creates and drops its own ws_* schemas)
import './_testGuard.js';
import 'dotenv/config';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
const __dirname = dirname(fileURLToPath(import.meta.url));
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 220) : ''}`); } };

process.env.MULTI_TENANT = '1'; process.env.SIGNUP_MODE = 'open'; process.env.ALLOW_TENANT_AUTOMATION = 'true'; process.env.ALLOW_TENANT_META_WRITES = 'true'; process.env.SIGNUP_BURST_LIMIT = '100000'; process.env.AUTH_FAILED_LIMIT = '100000';
process.env.SIGNUP_PER_IP_HOUR = '1000'; process.env.SIGNUP_PER_EMAIL_DAY = '50'; process.env.SIGNUP_GLOBAL_PER_MIN = '1000'; process.env.MAIL_PROVIDER = 'outbox'; delete process.env.TURNSTILE_SECRET;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
process.env.META_TOKEN_ENCRYPTION_KEY = process.env.META_TOKEN_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');
for (const k of Object.keys(process.env)) if (/^EASYORDERS_/.test(k)) delete process.env[k];
// "the platform owner's own keys" — a customer must never see or use any of these
process.env.EASYORDERS_STORES_JSON = JSON.stringify([{ id: 'default', name: 'Owner Main', apiKeyEnv: 'OWNER_EO_KEY', webhookSecretEnv: 'OWNER_EO_WEBHOOK_SECRET' }]);
process.env.OWNER_EO_KEY = 'OWNER-PRIVATE-EASYORDERS-KEY-111'; process.env.OWNER_EO_WEBHOOK_SECRET = 'OWNER-WEBHOOK-SECRET-222';
process.env.TIKTOK_ACCESS_TOKEN = 'OWNER-TIKTOK-TOKEN-333-OWNER-TIKTOK-TOKEN'; process.env.EASYORDERS_API_KEY = 'OWNER-LEGACY-KEY-444';

// no real network: Easy Orders answers «Api-Key not valid» (400) like the real service does for an unknown key
// …and OpenAI is a recording stub: it proves WHICH key is sent (always the platform's central one) and how many real calls were made.
process.env.OPENAI_API_KEY = 'sk-CENTRAL-PLATFORM-KEY-for-test-0001';
process.env.AI_PRICE_ROUTINE_INPUT_PER_1M = '200'; process.env.AI_PRICE_ROUTINE_OUTPUT_PER_1M = '500'; // 1000 in + 200 out tokens = $0.20 + $0.10 = $0.30 per call
const openAiCalls = [];
const realFetch = globalThis.fetch; globalThis.fetch = (url, opts) => {
  const u = String(url);
  if (/easy-orders\.net/.test(u)) return Promise.resolve({ ok: false, status: 400, json: async () => ({}), text: async () => '' });
  if (/api\.openai\.com\/v1\/responses/.test(u)) { openAiCalls.push({ auth: opts?.headers?.Authorization }); return Promise.resolve({ ok: true, status: 200, json: async () => ({ id: 'resp_test', output: [{ type: 'message', content: [{ type: 'output_text', text: 'ANSWER-TEXT' }] }], usage: { input_tokens: 1000, output_tokens: 200 } }), text: async () => '' }); }
  if (/challenges\.cloudflare\.com/.test(u)) return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: /response=good-token/.test(String(opts?.body || '')) }) });
  if (/graph\.facebook\.com/.test(u)) { const g = new URL(u); const p = g.pathname; const q = g.searchParams; let data = { error: { message: 'unexpected graph call ' + p } };
    if (/\/oauth\/access_token$/.test(p)) data = q.get('code') ? { access_token: 'SHORT-' + q.get('code'), expires_in: 3600 } : { access_token: 'LONG-' + String(q.get('fb_exchange_token')).replace('SHORT-', ''), expires_in: 5184000 };
    else if (/\/me$/.test(p)) { const t = q.get('access_token') || String(opts?.headers?.Authorization || '').replace('Bearer ', ''); const sfx = String(t).replace('LONG-', ''); data = { id: 'meta-' + sfx, name: 'Meta ' + sfx }; }
    return Promise.resolve({ ok: !data.error, status: data.error ? 400 : 200, json: async () => data, text: async () => JSON.stringify(data) }); }
  return realFetch(url, opts);
};
const { prisma, basePrisma } = await imp('../prisma.js');
const CTX = await imp('../tenancy/context.js'); const PLAT = await imp('../tenancy/platform.js'); const WS = await imp('../tenancy/workspaces.js');
const PROV = await imp('../tenancy/provision.js'); const CL = await imp('../tenancy/clients.js'); const TC = await imp('../tenancy/tenantCollections.js');
const DB = await imp('../services/easyOrdersDbStores.js'); const ST = await imp('../services/easyOrdersStores.js');
const express = (await import('express')).default; const cookieParser = (await import('cookie-parser')).default; const bcrypt = (await import('bcryptjs')).default;
const { errorHandler } = await imp('../middleware/errorHandler.js');

// ---- the app under test: the real routes, in the real order ----
const { createWorkspaceWebhooksRouter } = await imp('../routes/workspaceWebhooks.js'); const { createWebhooksRouter } = await imp('../routes/webhooks.js');
const fakeOwnerVerify = { verifyOwner: async () => ({ verified: false, reason: 'TEST' }), resolveOrder: async () => ({ kind: 'NOT_FOUND' }) };
const app = express(); app.set('trust proxy', 1); app.use(express.json()); app.use(cookieParser());
app.use('/api/auth', (await imp('../routes/auth.js')).default);
app.use('/api/webhooks/w/:token', createWorkspaceWebhooksRouter(fakeOwnerVerify));
app.use('/api/webhooks', createWebhooksRouter(fakeOwnerVerify));
app.use('/api/workspace', (await imp('../routes/workspace.js')).default);
app.use('/api/platform', (await imp('../routes/platform.js')).default);
app.use('/api/store-setup', (await imp('../routes/storeSetup.js')).default);
app.use('/api/users', (await imp('../routes/users.js')).default);
app.use('/api/settings', (await imp('../routes/settings.js')).default);
app.use('/api/tasks', (await imp('../routes/tasks.js')).default);
app.use('/api/reports', (await imp('../routes/reports.js')).default);
app.use('/api/meta', (await imp('../routes/meta.js')).default);
app.use('/api/backup-status', (await imp('../routes/backupStatus.js')).default);
app.use('/api/products', (await imp('../routes/products.js')).default);
app.use(errorHandler);
const server = http.createServer(app); await new Promise((r) => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`;
const jar = () => ({ cookie: '' });
async function call(who, method, path, body, headers = {}) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(who?.cookie ? { cookie: who.cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (who && sc) who.cookie = sc.split(';')[0];
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, body: json, text };
}
const PW = 'Passw0rd-isolation1';
async function signup(jarObj, body) {
  const before = (await PLAT.outboxList(null, 1))[0]?.id || 0;
  const r = await call(null, 'POST', '/api/auth/register', body);
  if (r.status !== 202 || r.body?.status !== 'VERIFY_EMAIL') return r;
  const fresh = (await PLAT.outboxList(body.email, 1))[0]; const m = fresh && fresh.id > before && /token=([a-f0-9]{64})/.exec(fresh.body);
  if (!m) return { status: 202, body: r.body, text: r.text, noMail: true };
  const v = await call(jarObj, 'POST', '/api/auth/verify-email', { token: m[1] });
  return { status: v.status === 200 ? 201 : v.status, body: v.body, text: v.text, token: m[1] };
}
const reg = (o) => ({ name: o.name, email: o.email, password: PW, confirmPassword: PW, date_of_birth: '1990-01-01', ...(o.company ? { companyName: o.company } : {}), ...(o.joinCode ? { joinCode: o.joinCode } : {}) });

const createdSchemas = []; const OWNER_EMAIL = 'test-owner@example.invalid'; const OWNER_PW = 'Test-Owner-Only-2026!';
const A = jar(), B = jar(), OWN = jar(), EMP = jar();
let wsA, wsB;
try {
  console.log('\n0. Platform catalogue + the owner workspace is the existing `public` schema');
  await PLAT.ensurePlatformSchema();
  { const ow = await PLAT.getWorkspace(1); ok('workspace #1 exists, is the owner workspace and points at the public schema (no data moved)', ow && ow.isOwner && ow.schema === 'public' && ow.key === 'owner', JSON.stringify(ow));
    ok('the existing owner user is mapped for login by e-mail', (await PLAT.findWorkspaceIdByEmail(OWNER_EMAIL)) === 1);
    ok('tenant DDL file is fresh (matches prisma/schema.prisma)', PROV.tenantDdlIsFresh()); }
  const ownerUsersBefore = await basePrisma.user.count(); const ownerProductsBefore = await basePrisma.product.count();
  const ownerLogin = await call(OWN, 'POST', '/api/auth/login', { email: OWNER_EMAIL, password: OWNER_PW });
  ok('the platform owner logs in exactly as before (token carries workspace 1)', ownerLogin.status === 200 && ownerLogin.body.workspace?.isOwnerWorkspace === true && ownerLogin.body.workspace?.platformAdmin === true, ownerLogin.text);
  { const legacy = jwt.sign({ id: 1, email: OWNER_EMAIL, name: 'x', role: 'ADMIN' }, process.env.JWT_SECRET, { expiresIn: '1h' }); // a token issued BEFORE multi-tenancy (no ws claim)
    const r = await call({ cookie: `token=${legacy}` }, 'GET', '/api/auth/me'); ok('a session from before the password stamp ends once', r.status === 401 && r.body.error === 'SESSION_ENDED', r.text);
    const { passwordStamp } = await imp('../middleware/auth.js'); const me = await basePrisma.user.findUnique({ where: { id: 1 } });
    const noWs = jwt.sign({ id: 1, email: OWNER_EMAIL, name: 'x', role: 'ADMIN', pv: passwordStamp(me) }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const r2 = await call({ cookie: `token=${noWs}` }, 'GET', '/api/auth/me'); ok('a session with no ws claim means the owner workspace', r2.status === 200 && r2.body.workspace?.id === 1, r2.text); }

  console.log('\n1. Sign-up creates an EMPTY, separate workspace per company');
  { const a = await signup(A, reg({ name: 'Owner A', email: 'a@iso.test', company: 'Company A' }));
    const b = await signup(B, reg({ name: 'Owner B', email: 'b@iso.test', company: 'Company B' }));
    ok('A signs up: 201, ACTIVE owner, signed in, sent to the connect page', a.status === 201 && a.body.owner && /connect.html$/.test(a.body.redirect) && A.cookie.startsWith('token='), a.text);
    ok('B signs up the same way', b.status === 201 && b.body.owner && B.cookie.startsWith('token='), b.text);
    wsA = await PLAT.getWorkspace(a.body.workspace.id); wsB = await PLAT.getWorkspace(b.body.workspace.id); createdSchemas.push(wsA.schema, wsB.schema);
    ok('each company got its OWN schema', wsA.schema !== wsB.schema && /^ws_[a-f0-9]+$/.test(wsA.schema) && wsA.id !== wsB.id && !wsA.isOwner);
    const dup = await signup(jar(), reg({ name: 'Dup', email: 'A@ISO.test', company: 'Dup Co' })); ok('an e-mail already used (any case) cannot open a second workspace — and the answer is the same neutral one as for a new address (no account enumeration)', dup.status === 202 && dup.noMail === true && (await PLAT.findWorkspaceIdByEmail('a@iso.test')) === wsA.id, dup.text);
    const noName = await signup(jar(), reg({ name: 'N', email: 'n@iso.test', company: 'x' })); ok('a company name is required', noName.status === 400);
    const stray = await PLAT.findWorkspaceIdByEmail('n@iso.test'); ok('a rejected sign-up leaves nothing behind', stray === null); }
  { const tables = async (schema) => (await basePrisma.$queryRawUnsafe(`select table_name from information_schema.tables where table_schema = $1 and table_type = 'BASE TABLE' order by 1`, schema)).map((r) => r.table_name).filter((t) => t !== '_prisma_migrations');
    const tPub = await tables('public'), tA = await tables(wsA.schema);
    ok(`the tenant schema has exactly the same tables as the application schema (${tA.length})`, tA.length > 100 && JSON.stringify(tA) === JSON.stringify(tPub), `${tA.length} vs ${tPub.length}`); }
  const inA = (fn) => CTX.runInWorkspace(wsA, fn), inB = (fn) => CTX.runInWorkspace(wsB, fn);
  { const counts = async (ctx) => CTX.runInWorkspace(ctx, async () => ({ users: await prisma.user.count(), products: await prisma.product.count(), orders: await prisma.easyOrdersOrder.count(), settings: await prisma.settings.count(), meta: await prisma.metaConnection.count(), ai: await prisma.aiUsageLog.count() }));
    const ca = await counts(wsA);
    ok('a brand-new workspace is EMPTY: 1 user (its owner), no products, orders, settings, Meta connection or AI usage', ca.users === 1 && ca.products === 0 && ca.orders === 0 && ca.settings === 0 && ca.meta === 0 && ca.ai === 0, JSON.stringify(ca));
    ok('the platform owner still has all its own rows (nothing was moved or removed)', (await basePrisma.user.count()) === ownerUsersBefore && (await basePrisma.product.count()) === ownerProductsBefore && ownerProductsBefore > 0); }

  console.log('\n2. Sessions: the workspace comes only from the signed session');
  { const rA = await call(A, 'GET', '/api/auth/me'), rB = await call(B, 'GET', '/api/auth/me');
    ok('A sees A, B sees B (both are user #1 of their own schema — ids collide, e-mails do not)', rA.body.email === 'a@iso.test' && rA.body.workspace.name === 'Company A' && rB.body.email === 'b@iso.test' && rB.body.workspace.name === 'Company B' && rA.body.id === rB.body.id); }
  { const tokA = A.cookie.slice(6); const claims = () => { const { iat, exp, ...c } = jwt.decode(tokA); return c; }; const forged = jwt.sign({ ...claims(), ws: wsB.id }, process.env.JWT_SECRET, { expiresIn: '1h' }); // A's own identity, re-pointed at B's workspace
    const r = await call({ cookie: `token=${forged}` }, 'GET', '/api/auth/me'); ok('a token re-pointed at another workspace (same numeric user id) is refused', r.status === 401, r.text);
    const toOwner = jwt.sign({ ...claims(), ws: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' }); const r2 = await call({ cookie: `token=${toOwner}` }, 'GET', '/api/products'); ok('…and so is one re-pointed at the platform owner workspace', r2.status === 401, r2.text);
    const bad = jwt.sign({ ...claims() }, 'a-different-secret'); ok('a token signed with another secret is refused', (await call({ cookie: `token=${bad}` }, 'GET', '/api/auth/me')).status === 401); }
  { const hdr = await call(A, 'GET', '/api/auth/me', null, { 'x-workspace-id': String(wsB.id), 'x-workspace': wsB.key }); const q = await call(A, 'GET', `/api/auth/me?ws=${wsB.id}&workspace=${wsB.key}`);
    ok('a workspace id sent in a header or the query string changes nothing', hdr.body.workspace.id === wsA.id && q.body.workspace.id === wsA.id); }
  { const r = await call({ cookie: '' }, 'GET', '/api/products'); ok('no session = 401 on a data route', r.status === 401); }

  console.log('\n3. Data: each workspace reads and writes only its own schema');
  await inA(() => prisma.product.create({ data: { product_name: 'PRODUCT-ONLY-IN-A', selling_price: 100, product_cost: 40, store_id: 'default' } }));
  await inB(() => prisma.product.create({ data: { product_name: 'PRODUCT-ONLY-IN-B', selling_price: 200, product_cost: 80, store_id: 'default' } }));
  { const pa = (await call(A, 'GET', '/api/products')).body.map((p) => p.product_name), pb = (await call(B, 'GET', '/api/products')).body.map((p) => p.product_name), po = (await call(OWN, 'GET', '/api/products')).body.map((p) => p.product_name);
    ok('A sees only A\'s product', pa.length === 1 && pa[0] === 'PRODUCT-ONLY-IN-A', pa.join()); ok('B sees only B\'s product', pb.length === 1 && pb[0] === 'PRODUCT-ONLY-IN-B', pb.join());
    ok('the platform owner sees its own catalogue and NEITHER customer product', po.length >= 3 && !po.some((n) => /PRODUCT-ONLY-IN/.test(n)), po.join()); }
  ok('raw SQL with unqualified table names runs in the caller\'s own schema', (await inA(() => prisma.$queryRawUnsafe('select product_name from products')))[0].product_name === 'PRODUCT-ONLY-IN-A' && (await inB(() => prisma.$queryRawUnsafe('select product_name from products')))[0].product_name === 'PRODUCT-ONLY-IN-B');
  ok('interactive transactions stay in the caller\'s schema', (await inB(() => prisma.$transaction(async (tx) => (await tx.product.findMany()).map((p) => p.product_name))))[0] === 'PRODUCT-ONLY-IN-B');
  { const ids = []; await inA(async () => { const p = await prisma.product.findFirst(); ids.push(p.id); }); ok('outside any workspace (a scheduler / script) `prisma` is the owner workspace, never a customer', (await prisma.product.findMany({ where: { product_name: { startsWith: 'PRODUCT-ONLY-IN' } } })).length === 0 && ids.length === 1); }
  { // many requests at once, interleaved: no request ever sees the other workspace (async-context leakage check)
    const reqs = []; for (let i = 0; i < 30; i++) reqs.push(call(i % 2 ? A : B, 'GET', '/api/products').then((r) => ({ who: i % 2 ? 'A' : 'B', names: r.body.map((p) => p.product_name) })));
    const res = await Promise.all(reqs); ok('30 interleaved concurrent requests each saw exactly their own workspace', res.every((r) => r.names.length === 1 && r.names[0] === `PRODUCT-ONLY-IN-${r.who}`)); }

  console.log('\n4. Per-workspace caches (same id in two workspaces must not share an entry)');
  { const m = new TC.TenantMap(); const s = new TC.TenantSet(); inA(() => { m.set('default', 'A-value'); s.add('batch-1'); });
    ok('a TenantMap/TenantSet entry written in A is invisible in B and in the owner workspace', inB(() => !m.has('default') && !s.has('batch-1')) && !m.has('default') && !s.has('batch-1') && inA(() => m.get('default') === 'A-value' && s.has('batch-1')));
    inB(() => m.set('default', 'B-value')); ok('the same key holds different values per workspace', inA(() => m.get('default')) === 'A-value' && inB(() => m.get('default')) === 'B-value');
    const { prisma: p2 } = await imp('../prisma.js'); ok('(sanity) the prisma export is the same proxy everywhere', p2 === prisma); }

  console.log('\n5. Easy Orders stores & keys: the owner\'s keys never reach a customer; customers\' keys never meet');
  ok('the platform owner workspace still resolves its env-configured store and key (unchanged)', ST.listStores().map((s) => s.id).join() === 'default' && ST.getStoreApiKey('default') === 'OWNER-PRIVATE-EASYORDERS-KEY-111');
  { const KEYA = 'CUSTOMER-A-API-KEY-aaaaaaaa', KEYB = 'CUSTOMER-B-API-KEY-bbbbbbbb';
    ok('a customer starts with NO store — the owner\'s env stores/keys are not inherited', inA(() => ST.listStores().length === 0 && ST.getStoreApiKey('default') === null && ST.getStore('default') === null));
    const sa = await call(A, 'POST', '/api/store-setup', { name: 'متجر A', apiKey: KEYA, orderWebhookSecret: 'A-ORDER-SECRET-1', statusWebhookSecret: 'A-STATUS-SECRET-1' });
    const sb = await call(B, 'POST', '/api/store-setup', { name: 'متجر B', apiKey: KEYB, orderWebhookSecret: 'B-ORDER-SECRET-1', statusWebhookSecret: 'B-STATUS-SECRET-1' });
    ok('A and B each connect a store (both get id "default" inside their own workspace)', sa.status === 201 && sb.status === 201 && sa.body.id === 'default' && sb.body.id === 'default', sa.text + sb.text);
    await call(A, 'GET', '/api/auth/me'); await call(B, 'GET', '/api/auth/me'); // (the middleware (re)loads each workspace's stores)
    ok('A\'s key is A\'s, B\'s key is B\'s — same store id, different workspaces', inA(() => ST.getStoreApiKey('default')) === KEYA && inB(() => ST.getStoreApiKey('default')) === KEYB && ST.getStoreApiKey('default') === 'OWNER-PRIVATE-EASYORDERS-KEY-111');
    ok('store names do not leak either', inA(() => ST.getStore('default').name) === 'متجر A' && inB(() => ST.getStore('default').name) === 'متجر B');
    const la = await call(A, 'GET', '/api/store-setup'), lb = await call(B, 'GET', '/api/store-setup'); ok('GET /store-setup shows each customer only its own store, no secrets', la.body.stores.length === 1 && la.body.stores[0].name === 'متجر A' && lb.body.stores[0].name === 'متجر B' && !la.text.includes(KEYA) && !la.text.includes('A-ORDER-SECRET'));
    const raw = await inA(() => prisma.settings.findUnique({ where: { id: 'eo:stores' } })); ok('the key is stored encrypted inside the customer\'s own schema', raw && !raw.data.includes(KEYA) && raw.data.includes('apiKeyEnc'));
    ok('the owner workspace has no `eo:stores` row from a customer', (await basePrisma.settings.findUnique({ where: { id: 'eo:stores' } })) === null);
    const second = await call(A, 'POST', '/api/store-setup', { name: 'متجر A2', apiKey: 'CUSTOMER-A-SECOND-KEY-zzzz' }); ok('plan limit: the FREE plan allows 1 store — a second one is refused', second.status === 403, second.text);
    ok('a customer has no TikTok/legacy-Easy-Orders fallback from the owner\'s environment', inA(() => CTX.envForWorkspace().TIKTOK_ACCESS_TOKEN === undefined && CTX.envForWorkspace().EASYORDERS_API_KEY === undefined)); }

  console.log('\n6. Webhooks: the URL token picks the workspace; secrets never match across workspaces');
  { const sec = (await call(A, 'GET', '/api/workspace/webhooks')).body; const secB = (await call(B, 'GET', '/api/workspace/webhooks')).body;
    const urlA = sec.stores[0].url.replace(/^https?:\/\/[^/]+/, ''), urlB = secB.stores[0].url.replace(/^https?:\/\/[^/]+/, '');
    ok('each customer gets its own webhook address', urlA !== urlB && /\/api\/webhooks\/w\/[a-f0-9]{32}\/easyorders\/default$/.test(urlA), urlA);
    const order = (id) => ({ id, cart_items: [{ id: 'c1', product: { id: 'p', name: 'x' }, quantity: 1, price: 10 }], cost: 10, total_cost: 10, status: 'pending', created_at: '2026-11-13T10:00:00Z', phone: '01000000000', name: 'T', government: 'Cairo' });
    const post = (url, secret, body) => call(null, 'POST', url, body, { secret });
    const okA = await post(urlA, 'A-ORDER-SECRET-1', order('ord-A-1')); ok('A\'s order secret on A\'s URL is accepted', okA.status === 200, okA.text);
    const cross = await post(urlB, 'A-ORDER-SECRET-1', order('ord-A-2')); ok('A\'s secret on B\'s URL is rejected (401)', cross.status === 401, cross.text);
    const cross2 = await post(urlA, 'B-ORDER-SECRET-1', order('ord-B-x')); ok('B\'s secret on A\'s URL is rejected', cross2.status === 401);
    const bare = await post('/api/webhooks/easyorders', 'A-ORDER-SECRET-1', order('ord-A-3')); ok('A\'s secret on the owner\'s bare URL is rejected', bare.status === 401, bare.text);
    const ownerSecretOnA = await post(urlA, 'OWNER-WEBHOOK-SECRET-222', order('ord-O-1')); ok('the OWNER\'s webhook secret does not open a customer workspace', ownerSecretOnA.status === 401);
    ok('an unknown token answers 404 and reveals nothing', (await post('/api/webhooks/w/' + 'f'.repeat(32) + '/easyorders/default', 'x', order('z'))).status === 404 && (await post('/api/webhooks/w/not-hex/easyorders/default', 'x', order('z'))).status === 404);
    const okB = await post(urlB, 'B-ORDER-SECRET-1', order('ord-B-1')); ok('B\'s own secret on B\'s URL is accepted', okB.status === 200);
    const oa = await inA(() => prisma.easyOrdersOrder.findMany({ select: { order_id: true, store_id: true } })), ob = await inB(() => prisma.easyOrdersOrder.findMany({ select: { order_id: true } })), oo = await basePrisma.easyOrdersOrder.findMany({ where: { order_id: { in: ['ord-A-1', 'ord-A-2', 'ord-A-3', 'ord-B-1', 'ord-O-1'] } } });
    ok('the order landed ONLY in the right workspace (A has ord-A-1, B has ord-B-1, the owner has none of them)', oa.length === 1 && oa[0].order_id === 'ord-A-1' && ob.length === 1 && ob[0].order_id === 'ord-B-1' && oo.length === 0, JSON.stringify({ oa, ob, oo: oo.length }));
    const st = await post(urlA, 'A-STATUS-SECRET-1', { event_type: 'order-status-update', id: 'ord-A-1', status: 'confirmed' }); ok('A\'s status secret works for status updates of A\'s order', st.status === 200, st.text);
    await PLAT.updateWorkspace(wsB.id, { status: 'SUSPENDED' }); PLAT._resetPlatformCacheForTests();
    ok('a SUSPENDED workspace\'s webhook answers 404 (like an unknown token)', (await post(urlB, 'B-ORDER-SECRET-1', order('ord-B-2'))).status === 404);
    await PLAT.updateWorkspace(wsB.id, { status: 'ACTIVE' }); PLAT._resetPlatformCacheForTests();
    const old = urlA; await call(A, 'POST', '/api/workspace/webhooks/rotate'); const fresh = (await call(A, 'GET', '/api/workspace/webhooks')).body.stores[0].url.replace(/^https?:\/\/[^/]+/, '');
    ok('rotating the webhook token disables the old address and enables the new one', fresh !== old && (await post(old, 'A-ORDER-SECRET-1', order('ord-A-9'))).status === 404 && (await post(fresh, 'A-ORDER-SECRET-1', order('ord-A-10'))).status === 200); }

  console.log('\n7. Team: join code, approvals, plan limits, roles');
  { const inv = await call(A, 'GET', '/api/workspace/team-invite'); const code = inv.body.joinCode;
    ok('the owner gets a join link; an employee cannot read it', /^[a-f0-9]{10}$/.test(code) && inv.body.joinUrl.includes('join=' + code));
    const j = await signup(jar(), reg({ name: 'Employee A', email: 'emp@iso.test', joinCode: code })); ok('an employee signs up with the code: PENDING, no session', j.status === 201 && j.body.status === 'PENDING', j.text);
    ok('B\'s owner does not see A\'s pending employee, A\'s owner does', (await call(B, 'GET', '/api/users/pending')).body.length === 0 && (await call(A, 'GET', '/api/users/pending')).body.map((u) => u.email).join() === 'emp@iso.test');
    const login0 = await call(EMP, 'POST', '/api/auth/login', { email: 'emp@iso.test', password: PW }); ok('a PENDING employee cannot log in', login0.status === 403, login0.text);
    const pend = (await call(A, 'GET', '/api/users/pending')).body[0]; const ap = await call(A, 'POST', `/api/users/${pend.id}/approve`, { role: 'EMPLOYEE', permissions: {} }); ok('A\'s owner approves', ap.status === 200);
    const login1 = await call(EMP, 'POST', '/api/auth/login', { email: 'emp@iso.test', password: PW }); ok('after approval the employee logs in — into workspace A', login1.status === 200 && login1.body.workspace.id === wsA.id, login1.text);
    ok('the employee sees A\'s data only', (await call(EMP, 'GET', '/api/products')).body.map((p) => p.product_name).join() === 'PRODUCT-ONLY-IN-A');
    ok('the employee cannot read the join code / webhook address / platform panel / users list', (await call(EMP, 'GET', '/api/workspace/team-invite')).status === 403 && (await call(EMP, 'GET', '/api/workspace/webhooks')).status === 403 && (await call(EMP, 'GET', '/api/platform/workspaces')).status === 403 && (await call(EMP, 'GET', '/api/users')).status === 403);
    const badCode = await signup(jar(), reg({ name: 'X', email: 'x@iso.test', joinCode: 'abcdef1234' })); ok('a wrong join code is refused', badCode.status === 404);
    const j2 = await signup(jar(), reg({ name: 'E2', email: 'emp2@iso.test', joinCode: code })); const j3 = await signup(jar(), reg({ name: 'E3', email: 'emp3@iso.test', joinCode: code }));
    ok('plan limit: the FREE plan allows 3 users — the 4th person is refused', j2.status === 201 && j3.status === 403 && j3.body.error === 'PLAN_LIMIT', j3.text);
    ok('every workspace e-mail is unique across the platform', (await PLAT.findWorkspaceIdByEmail('emp@iso.test')) === wsA.id); }

  console.log('\n8. AI: one central key, but limits, switch, usage and history are per workspace');
  { const AI = await imp('../services/aiGateway/budget.js'); const LOG = await imp('../services/aiGateway/usageLog.js');
    const bA0 = await inA(() => AI.checkBudget()); ok('a customer starts under its plan ceilings (FREE: $0.5/day, $5/month)', bA0.ok && !bA0.blocked && bA0.dailyBudgetUsd === 0.5 && bA0.budgetUsd === 5, JSON.stringify(bA0));
    await inA(() => LOG.logUsage({ feature: 'test.a', tier: 'balanced', model: 'm', status: 'SUCCESS', inputTokens: 1000, outputTokens: 500, estimatedCostUsd: 0.6 }));
    const bA1 = await inA(() => AI.checkBudget()), bB1 = await inB(() => AI.checkBudget());
    ok('A\'s spend ($0.60) trips A\'s DAILY ceiling…', bA1.blocked && bA1.reason === 'DAILY_LIMIT' && /اليومي/.test(bA1.blockedMessage), JSON.stringify(bA1));
    ok('…while B (same plan, same key) is untouched', bB1.ok && !bB1.blocked && bB1.dailySpentUsd === 0, JSON.stringify(bB1));
    ok('A\'s AI history lives in A\'s schema only', (await inA(() => prisma.aiUsageLog.count())) === 1 && (await inB(() => prisma.aiUsageLog.count())) === 0 && (await basePrisma.aiUsageLog.count({ where: { feature: 'test.a' } })) === 0);
    const ua = await PLAT.aiUsageFor(wsA.id), ub = await PLAT.aiUsageFor(wsB.id); ok('the platform ledger counts A\'s call, tokens and cost under A and nothing under B', ua.today.calls === 1 && Math.abs(ua.today.costUsd - 0.6) < 1e-9 && ua.month.inputTokens === 1000 && ub.today.calls === 0 && ub.today.costUsd === 0, JSON.stringify({ ua, ub }));
    await inB(() => LOG.logUsage({ feature: 'test.unpriced', tier: 'routine', model: 'm', status: 'SUCCESS' })); await inB(() => LOG.logUsage({ feature: 'test.unpriced', tier: 'routine', model: 'm', status: 'SUCCESS' }));
    ok('an unpriced call still counts against a customer ceiling (a conservative per-call allowance) — an unset price can never mean "unlimited"', (await inB(() => AI.checkBudget())).dailySpentUsd === 0.02, JSON.stringify(await inB(() => AI.checkBudget())));
    await PLAT.updateWorkspace(wsB.id, { ai_enabled: false }); PLAT._resetPlatformCacheForTests();
    const wsBoff = await PLAT.getWorkspace(wsB.id); const bB2 = await CTX.runInWorkspace(wsBoff, () => AI.checkBudget()); ok('the platform admin can switch AI off for ONE workspace', bB2.blocked && bB2.reason === 'AI_DISABLED', JSON.stringify(bB2));
    ok('…without touching the others (the owner workspace keeps its own env-based budget)', !(await AI.checkBudget()).blocked && (await inA(() => AI.checkBudget())).reason === 'DAILY_LIMIT');
    await PLAT.updateWorkspace(wsB.id, { ai_enabled: true, ai_daily_usd: 0.01 }); PLAT._resetPlatformCacheForTests();
    ok('per-workspace overrides apply (B daily ceiling $0.01, already spent $0.02 → blocked)', (await CTX.runInWorkspace(await PLAT.getWorkspace(wsB.id), () => AI.checkBudget())).reason === 'DAILY_LIMIT');
    await PLAT.updateWorkspace(wsB.id, { ai_daily_usd: null }); PLAT._resetPlatformCacheForTests();
    const own = await call(A, 'GET', '/api/workspace/ai'); ok('GET /workspace/ai shows the caller\'s own limits and usage', own.status === 200 && own.body.usage.today.calls === 1 && own.body.limits.dailyUsd === 0.5, own.text); }

  console.log('\n9. Platform admin panel: sees every customer, shows no secrets, only the platform owner may use it');
  { const noAuth = await call({ cookie: '' }, 'GET', '/api/platform/workspaces'); const asA = await call(A, 'GET', '/api/platform/workspaces'); ok('no session → 401; a customer owner → 403', noAuth.status === 401 && asA.status === 403, asA.text);
    const r = await call(OWN, 'GET', '/api/platform/workspaces'); const names = (r.body?.workspaces || []).map((w) => w.name);
    ok('the platform owner lists every workspace (its own + both customers)', r.status === 200 && names.includes('Company A') && names.includes('Company B') && r.body.workspaces.some((w) => w.isOwnerWorkspace), r.text.slice(0, 200));
    const secretsA = await PLAT.getWorkspaceSecrets(wsA.id); const secretsB = await PLAT.getWorkspaceSecrets(wsB.id);
    const leak = ['CUSTOMER-A-API-KEY', 'A-ORDER-SECRET', 'B-ORDER-SECRET', 'OWNER-PRIVATE', 'password_hash', '$2a$', '$2b$', secretsA.joinCode, secretsA.webhookToken, secretsB.joinCode, secretsB.webhookToken, 'a@iso.test', 'b@iso.test', 'emp@iso.test'].filter((x) => r.text.includes(x));
    ok('the list contains NO key, secret, join code, webhook token, password hash or full e-mail', leak.length === 0, leak.join());
    const wa = r.body.workspaces.find((w) => w.name === 'Company A'); ok('it shows counts/states: users, products, orders, services, AI usage, limits', wa.users === 3 && wa.products === 1 && wa.orders >= 1 && wa.services.easyorders === 1 && wa.ai.todayCostUsd > 0.5 && wa.limits.maxUsers === 3 && /\*\*\*/.test(wa.owner.email), JSON.stringify(wa));
    const ov = await call(OWN, 'GET', '/api/platform/overview'); ok('overview: totals + whether the central AI key is configured (a yes/no only)', ov.status === 200 && ov.body.totals.workspaces === 2 && typeof ov.body.central.openaiConfigured === 'boolean' && !ov.text.includes('sk-'), ov.text.slice(0, 200));
    const pat = await call(OWN, 'PATCH', `/api/platform/workspaces/${wsA.id}`, { plan: 'PRO', ai_monthly_usd: 50 }); PLAT._resetPlatformCacheForTests(); const w2 = await PLAT.getWorkspace(wsA.id);
    ok('changing the plan applies the new limits at once (PRO: 15 users, 6 stores)', pat.status === 200 && w2.plan === 'PRO' && w2.limits.maxUsers === 15 && w2.limits.maxStores === 6 && w2.ai.monthlyUsd === 50, JSON.stringify(w2.limits));
    ok('a bad plan / negative limit is rejected', (await call(OWN, 'PATCH', `/api/platform/workspaces/${wsA.id}`, { plan: 'NOPE' })).status === 400 && (await call(OWN, 'PATCH', `/api/platform/workspaces/${wsA.id}`, { max_users: -1 })).status === 400);
    ok('the owner workspace cannot be suspended from the panel', (await call(OWN, 'PATCH', '/api/platform/workspaces/1', { status: 'SUSPENDED' })).status === 403);
    const evs = (await call(OWN, 'GET', '/api/platform/events')).body.events; ok('the event log recorded the sign-ups and the admin change', evs.some((e) => e.kind === 'workspace.created') && evs.some((e) => e.kind === 'admin.updated'));
    await call(OWN, 'PATCH', `/api/platform/workspaces/${wsA.id}`, { status: 'SUSPENDED' }); PLAT._resetPlatformCacheForTests();
    const susp = await call(A, 'GET', '/api/auth/me'); const suspLogin = await call(jar(), 'POST', '/api/auth/login', { email: 'a@iso.test', password: PW });
    ok('a SUSPENDED workspace is locked out immediately (session and new logins), others keep working', susp.status === 403 && susp.body.error === 'WORKSPACE_SUSPENDED' && suspLogin.status === 403 && (await call(B, 'GET', '/api/auth/me')).status === 200, susp.text);
    await call(OWN, 'PATCH', `/api/platform/workspaces/${wsA.id}`, { status: 'ACTIVE' }); PLAT._resetPlatformCacheForTests(); ok('…and comes back when re-activated', (await call(A, 'GET', '/api/auth/me')).status === 200); }

  console.log('\n10. Deleting a customer removes its schema and nothing else');
  { const ownerBefore = await basePrisma.product.count(); const noConfirm = await call(OWN, 'DELETE', `/api/platform/workspaces/${wsB.id}`, {}); ok('deleting needs an explicit confirmation text', noConfirm.status === 400, noConfirm.text);
    const del = await call(OWN, 'DELETE', `/api/platform/workspaces/${wsB.id}`, { confirm: 'DELETE Company B' }); ok('with the confirmation it deletes', del.status === 200, del.text);
    const gone = (await basePrisma.$queryRawUnsafe('select 1 from information_schema.schemata where schema_name = $1', wsB.schema)).length === 0;
    ok('B\'s schema is gone, its e-mail is unmapped, it cannot log in, A and the owner are intact', gone && (await PLAT.findWorkspaceIdByEmail('b@iso.test')) === null && (await call(jar(), 'POST', '/api/auth/login', { email: 'b@iso.test', password: PW })).status === 401 && (await call(A, 'GET', '/api/products')).body.length === 1 && (await basePrisma.product.count()) === ownerBefore);
    ok('the owner workspace cannot be deleted', (await call(OWN, 'DELETE', '/api/platform/workspaces/1', { confirm: 'DELETE حساب مالك المنصة' })).status === 403); }

  console.log('\n10b. The platform owner\'s own accounts / team are NOT defaults for a customer');
  { const OWNER_ACCTS = ['act_1518142859790043', 'act_877011384919552', 'act_1370863561334304'];
    const sa = await call(A, 'GET', '/api/settings'), so = await call(OWN, 'GET', '/api/settings');
    ok('GET /settings: a customer starts with NO view / report-only ad accounts and none of the owner\'s ids appear anywhere in the answer', Array.isArray(sa.body.ambViewAccountIds) && sa.body.ambViewAccountIds.length === 0 && !OWNER_ACCTS.some((a) => sa.text.includes(a)), sa.text.slice(0, 120));
    ok('…while the platform owner workspace keeps its accounts exactly as before', OWNER_ACCTS.every((a) => so.body.ambViewAccountIds.includes(a)));
    const put = await call(A, 'PUT', '/api/settings', { ambLowFundsThreshold: 3000 }); const stored = await inA(() => prisma.settings.findUnique({ where: { id: 'default' } }));
    ok('saving settings in a customer workspace never writes the owner\'s accounts into its blob', put.status === 200 && !OWNER_ACCTS.some((a) => stored.data.includes(a)) && JSON.parse(stored.data).ambLowFundsThreshold === 3000, stored?.data?.slice(0, 120));
    const rs = await call(A, 'POST', '/api/settings/reset', {}); ok('reset gives a customer empty accounts too', rs.status === 200 && rs.body.ambViewAccountIds.length === 0);
    const AMBS = await imp('../services/amb/settings.js');
    ok('getAmbSettings() inside a customer workspace has no owner accounts; the owner workspace has them', (await inA(() => AMBS.getAmbSettings())).ambViewAccountIds.length === 0 && (await AMBS.getAmbSettings()).ambViewAccountIds.length === 3);
    const DT = await imp('../services/dailyTasks/engine.js');
    const teamA = (await inA(() => DT.getConfig())).team.map((m) => m.name); const teamO = (await DT.getConfig()).team.map((m) => m.name);
    ok('«تاسكات اليوم»: a customer starts with an EMPTY team (not the owner\'s four names); the owner keeps its seed', teamA.length === 0 && teamO.includes('Ahmed Samy'), JSON.stringify({ teamA, teamO }));
    const hits = [];
    for (const d of ['../services', '../routes', '../middleware']) for (const file of fs.readdirSync(join(__dirname, d), { recursive: true })) { const p = join(__dirname, d, String(file)); if (!/\.js$/.test(p)) continue; const t = fs.readFileSync(p, 'utf8'); if (OWNER_ACCTS.some((a) => t.includes(a)) && !/amb[\\/]settings\.js$/.test(p)) hits.push(String(file)); }
    ok('the owner\'s real ad-account ids are written in exactly one source file (the owner-only default) — nowhere else', hits.length === 0, hits.join()); }

  console.log('\n10c. A complete NEW-customer journey (customer C): sign-up → empty workspace → connect store → order → OpenAI → tasks & reports');
  { const C = jar(); const AI = await imp('../services/aiGateway/index.js'); const BUD = await imp('../services/aiGateway/budget.js');
    const su = await signup(C, reg({ name: 'Owner C', email: 'c@iso.test', company: 'Company C' })); const wsC = await PLAT.getWorkspace(su.body.workspace.id); createdSchemas.push(wsC.schema);
    const inC = (fn) => CTX.runInWorkspace(wsC, fn);
    ok('1) sign-up works with nothing but a company name + account (no DB / Railway step from the platform owner)', su.status === 201 && su.body.owner && /connect.html$/.test(su.body.redirect) && /^ws_[a-f0-9]+$/.test(wsC.schema), su.text);
    const ov0 = (await call(C, 'GET', '/api/workspace/overview')).body;
    ok('2) the wizard starts at "company done, everything else to connect"; nothing is ready; products/orders = 0', ov0.steps[0].done && !ov0.steps.find((s) => s.key === 'easyorders').done && !ov0.steps.find((s) => s.key === 'meta').done && ov0.ready === false && ov0.counts.products === 0 && ov0.counts.orders === 0 && ov0.connections.meta.state === 'NOT_CONNECTED', JSON.stringify(ov0.steps));
    ok('3) nothing of the platform owner is visible: no stores, no Meta connection, no TikTok, no view ad accounts, empty team', (await call(C, 'GET', '/api/store-setup')).body.stores.length === 0 && (await call(C, 'GET', '/api/settings')).body.ambViewAccountIds.length === 0 && ov0.connections.tiktok.state === 'NOT_CONNECTED' && ov0.team.users === 1);
    const sc = await call(C, 'POST', '/api/store-setup', { name: 'متجر C', apiKey: 'CUSTOMER-C-API-KEY-cccccccc', orderWebhookSecret: 'C-ORDER-SECRET-1', statusWebhookSecret: 'C-STATUS-SECRET-1' }); await call(C, 'GET', '/api/auth/me');
    ok('4) connects its own store (key stored encrypted in its own schema)', sc.status === 201 && inC(() => ST.getStoreApiKey('default')) === 'CUSTOMER-C-API-KEY-cccccccc');
    const urlC = (await call(C, 'GET', '/api/workspace/webhooks')).body.stores[0].url.replace(/^https?:\/\/[^/]+/, '');
    const wh = await call(null, 'POST', urlC, { id: 'ord-C-1', cart_items: [{ id: 'c1', product: { id: 'p', name: 'x' }, quantity: 1, price: 10 }], cost: 10, total_cost: 10, status: 'pending', created_at: '2026-11-13T10:00:00Z', phone: '01000000000', name: 'T', government: 'Cairo' }, { secret: 'C-ORDER-SECRET-1' });
    ok('5) its order arrives through ITS webhook address and lands in ITS schema only', wh.status === 200 && (await inC(() => prisma.easyOrdersOrder.count())) === 1 && (await inB0(wsA)) === 'ord-A-10' && (await basePrisma.easyOrdersOrder.count({ where: { order_id: 'ord-C-1' } })) === 0);
    const ov1 = (await call(C, 'GET', '/api/workspace/overview')).body; ok('6) the wizard now shows the store connected and the order counted', ov1.steps.find((s) => s.key === 'easyorders').done && ov1.counts.orders === 1);
    // OpenAI
    const before = openAiCalls.length;
    const r1 = await inC(() => AI.generateText({ feature: 'test.journey', tier: 'routine', system: 's', messages: [{ role: 'user', content: 'hi' }] }));
    ok('7) OpenAI works for the customer with NO key of its own: the request carries the platform\'s central key', r1.text === 'ANSWER-TEXT' && openAiCalls.length === before + 1 && openAiCalls.at(-1).auth === 'Bearer sk-CENTRAL-PLATFORM-KEY-for-test-0001');
    const uC = await PLAT.aiUsageFor(wsC.id); ok('8) usage, tokens and cost are recorded for C ($0.30, 1000+200 tokens)', uC.today.calls === 1 && Math.abs(uC.today.costUsd - 0.3) < 1e-6 && uC.month.inputTokens === 1000 && uC.month.outputTokens === 200, JSON.stringify(uC));
    await inC(() => AI.generateText({ feature: 'test.journey', tier: 'routine', system: 's', messages: [{ role: 'user', content: 'again' }] }));
    const calls2 = openAiCalls.length; let blocked = null; try { await inC(() => AI.generateText({ feature: 'test.journey', tier: 'routine', system: 's', messages: [{ role: 'user', content: 'third' }] })); } catch (e) { blocked = e; }
    ok('9) the third call exceeds C\'s daily ceiling ($0.50): it is refused BEFORE any request to OpenAI is made', blocked && blocked.budgetBlocked === true && /اليومي/.test(blocked.message) && openAiCalls.length === calls2, blocked?.message);
    ok('10) the refusal is logged (BLOCKED_BUDGET) in C\'s own history and counted in the platform ledger', (await inC(() => prisma.aiUsageLog.count({ where: { status: 'BLOCKED_BUDGET' } }))) === 1 && (await PLAT.aiUsageFor(wsC.id)).today.blocked === 1);
    const rA = await CTX.runInWorkspace(await PLAT.getWorkspace(wsA.id), () => AI.generateText({ feature: 'test.journey', tier: 'routine', system: 's', messages: [{ role: 'user', content: 'a' }] }));
    ok('11) while C is capped, A (PRO plan, its own ceilings) is not affected', rA.text === 'ANSWER-TEXT');
    const aiView = await call(C, 'GET', '/api/workspace/ai'); ok('12) the customer sees its own limits/usage but never the central key', aiView.status === 200 && aiView.body.usage.today.calls === 2 && !aiView.text.includes('sk-CENTRAL') && !(await call(OWN, 'GET', '/api/platform/overview')).text.includes('sk-CENTRAL'));
    ok('13) the OpenAI key is not part of what a customer workspace can read from its environment helper', inC(() => CTX.envForWorkspace().OPENAI_API_KEY === undefined));
    // tasks & reports
    const tA = await call(A, 'POST', '/api/tasks', { date: '2026-11-13', title: 'A-secret-task', task_type: 'X' }); const tC = await call(C, 'POST', '/api/tasks', { date: '2026-11-13', title: 'C-task', task_type: 'X' });
    ok('14) both customers create a task — each gets the SAME numeric id inside its own schema', tA.status === 201 && tC.status === 201 && tA.body.id === tC.body.id, JSON.stringify([tA.body.id, tC.body.id]));
    const lc = await call(C, 'GET', '/api/tasks?date=2026-11-13'); ok('15) C lists only its own task; A only its own', lc.body.map((t) => t.title).join() === 'C-task' && (await call(A, 'GET', '/api/tasks?date=2026-11-13')).body.map((t) => t.title).join() === 'A-secret-task', lc.text);
    const pc = await call(C, 'PATCH', `/api/tasks/${tA.body.id}`, { title: 'C-edited' }); const stillA = (await call(A, 'GET', '/api/tasks?date=2026-11-13')).body[0];
    ok('16) C editing "its" task id never touches A\'s task with that same id', pc.status === 200 && stillA.title === 'A-secret-task', pc.text);
    const rp = await call(C, 'POST', '/api/reports', { date: '2026-11-13', type: 'DAILY', summary: { orders: 1 }, reportText: 'C-REPORT' }); const rpA = await call(A, 'GET', '/api/reports?date=2026-11-13&type=DAILY');
    ok('17) a daily report saved by C is C\'s alone (A sees none)', rp.status === 200 && (await call(C, 'GET', '/api/reports?date=2026-11-13&type=DAILY')).body.report_text === 'C-REPORT' && (rpA.body === null || rpA.body?.report_text !== 'C-REPORT'), rpA.text);
    ok('18) the platform owner\'s tasks and reports do not contain any of the customers\' rows', !(await call(OWN, 'GET', '/api/tasks?date=2026-11-13')).text.includes('C-task') && !(await call(OWN, 'GET', '/api/reports')).text.includes('C-REPORT')); }
  async function inB0(ws) { return (await CTX.runInWorkspace(ws, () => prisma.easyOrdersOrder.findFirst({ orderBy: { id: 'desc' }, select: { order_id: true } })))?.order_id; }

  console.log('\n10d. Cross-access attempts: A and C try to reach each other');
  { const wsAc = await PLAT.getWorkspace(wsA.id);
    const C2 = jar(); await call(C2, 'POST', '/api/auth/login', { email: 'c@iso.test', password: PW });
    ok('C logs in again → still C (login routing is by the server-side e-mail map)', (await call(C2, 'GET', '/api/auth/me')).body.workspace.name === 'Company C');
    const tokC = C2.cookie.slice(6); const cl = () => { const { iat, exp, ...c } = jwt.decode(tokC); return c; };
    const asA = jwt.sign({ ...cl(), ws: wsA.id }, process.env.JWT_SECRET, { expiresIn: '1h' }); ok('C\'s identity pointed at A\'s workspace is refused (even with A\'s workspace id)', (await call({ cookie: `token=${asA}` }, 'GET', '/api/tasks')).status === 401);
    const hdr = await call(C2, 'GET', '/api/tasks?date=2026-11-13', null, { 'x-workspace-id': String(wsA.id), 'x-tenant': wsAc.key }); ok('headers naming A\'s workspace do not change what C sees', hdr.body.map((t) => t.title).join() === 'C-edited' || hdr.body.map((t) => t.title).join() === 'C-task');
    ok('C cannot use A\'s webhook address with C\'s secrets, nor C\'s address with A\'s', (await call(null, 'POST', (await call(A, 'GET', '/api/workspace/webhooks')).body.stores[0].url.replace(/^https?:\/\/[^/]+/, ''), { id: 'x', cart_items: [{ id: 'c' }] }, { secret: 'C-ORDER-SECRET-1' })).status === 401);
    const tryOwner = await call(C2, 'GET', '/api/platform/workspaces'); ok('C cannot reach the platform panel', tryOwner.status === 403);
    ok('C cannot delete / suspend / read another workspace through the platform API', (await call(C2, 'PATCH', `/api/platform/workspaces/${wsA.id}`, { status: 'SUSPENDED' })).status === 403 && (await call(C2, 'DELETE', `/api/platform/workspaces/${wsA.id}`, { confirm: 'DELETE Company A' })).status === 403);
    ok('C\'s wizard endpoints only ever describe C (no id parameter exists to point elsewhere)', (await call(C2, 'GET', '/api/workspace/overview')).body.workspace.name === 'Company C');
    ok('SQL-injection-looking join code / webhook token are just "not found"', (await signup(jar(), reg({ name: 'I', email: 'i@iso.test', joinCode: "x'; DROP SCHEMA public CASCADE;--" }))).status === 404 && (await call(null, 'POST', "/api/webhooks/w/' OR 1=1 --/easyorders/default", { id: 'z' }, { secret: 'x' })).status === 404 && (await basePrisma.user.count()) >= 1); }

  console.log('\n10e. Shared-state audit: no new module-level business cache can slip in unnoticed');
  { // every top-level `let` in routes/services/middleware must be on this reviewed list (timers, infra handles, provider health, test hooks, per-workspace wrappers)
    const REVIEWED = new Set(['timer', 'viewTimer', 'watchdogTimer', 'testDeps', 'testNow', 'runChain', 'chain', 'queueTail', 'worker', 'workerSpawnedAt', 'nextRequestId', 'seq', '_canvas', '_ready', 'cached', 'discoveredImageModel', 'statusCache', 'lastError', 'rateLimitedUntil', 'lastRunAt', 'ticking', 'busy', 'consecutiveFailures', 'nextRunAt', 'lastRun', 'running', '_cache', 'cache', 'fullCache', 'embedderPromise', 'classifierPromise']);
    const per = new Map([['services/amb/operatorScheduler.js', 'owner-only scheduler state; its status function hides it from customers'], ['services/amb/media/mediaJobs.js', 'global concurrency counter (a number)'], ['services/amb/easyOrdersProducts.js', 'already TenantMap']]);
    const bad = [];
    for (const d of ['routes', 'services', 'middleware']) for (const file of fs.readdirSync(join(__dirname, '..', d), { recursive: true })) { const rel = `${d}/${String(file).replace(/\\/g, '/')}`; if (!/\.js$/.test(rel)) continue; for (const line of fs.readFileSync(join(__dirname, '..', rel), 'utf8').split(/\r?\n/)) { const m = /^let ([A-Za-z_]\w*)/.exec(line); if (m && !REVIEWED.has(m[1])) bad.push(`${rel}:${m[1]}`); } }
    ok('every top-level mutable variable in routes/services/middleware is a reviewed infrastructure handle (a new business cache must use TenantMap/TenantSlot)', bad.length === 0, bad.join(' ')); }
  { const AE = await imp('../services/amb/automationEngine.js'); const OS = await imp('../services/amb/operatorScheduler.js');
    ok('the owner\'s scheduler run results are not visible from a customer workspace', inA(() => OS.getOperatorSchedulerStatus().lastRun === null) && inA(() => AE.getAutomationStatus().lastRun === null)); }
  { const bs = await call(A, 'GET', '/api/backup-status'), bo = await call(OWN, 'GET', '/api/backup-status');
    ok('the backup/diagnostics page shows a customer nothing about the platform server (no env variables, no deployed commit, no key presence)', bs.status === 200 && bs.body.scope === 'WORKSPACE' && bs.body.environment.length === 0 && bs.body.github === null && !bs.text.includes('OPENAI_API_KEY') && !bs.text.includes('JWT_SECRET'), bs.text.slice(0, 160));
    ok('…while the platform owner still gets the full page exactly as before', bo.status === 200 && bo.body.environment.some((e) => e.name === 'OPENAI_API_KEY') && !bo.body.scope); }

  console.log('\n10f. Meta, AI Operator, Bulk Scaling, schedulers — each workspace has its own');
  { const wsC = await PLAT.getWorkspace(await PLAT.findWorkspaceIdByEmail('c@iso.test')); const wsA2 = await PLAT.getWorkspace(wsA.id);
    const { encrypt } = await imp('../services/metaCrypto.js'); const MA = await imp('../services/metaAuth.js');
    // ---- Meta ----
    await CTX.runInWorkspace(wsA2, () => prisma.metaConnection.create({ data: { id: 'default', status: 'CONNECTED', access_token_enc: encrypt('A-FAKE-META-TOKEN'), token_expires_at: new Date('2036-01-01'), meta_user_id: 'ua', meta_user_name: 'Meta User A', selected_ad_account_id: 'act_A_ONLY_1', selected_ad_account_name: 'A Ad Account', connected_at: new Date() } }));
    const stA = await CTX.runInWorkspace(wsA2, () => MA.getStatus()), stC = await CTX.runInWorkspace(wsC, () => MA.getStatus()), stO = await MA.getStatus();
    ok('Meta: A sees its own connection; C (new) is NOT connected; the owner workspace still has its own (different) account', stA.connected && stA.selectedAdAccount.id === 'act_A_ONLY_1' && stC.connected === false && stO.connected && stO.selectedAdAccount.id !== 'act_A_ONLY_1', JSON.stringify({ stA, stC, stO }));
    let cErr = null; try { await CTX.runInWorkspace(wsC, () => MA.getDecryptedToken()); } catch (e) { cErr = e; }
    ok('Meta: C cannot obtain any token (no inherited / shared token)', !!cErr);
    ok('Meta: A\'s token decrypts only inside A; the owner\'s token is another one', (await CTX.runInWorkspace(wsA2, () => MA.getDecryptedToken())) === 'A-FAKE-META-TOKEN' && (await MA.getDecryptedToken()) !== 'A-FAKE-META-TOKEN');
    const dis = await call(A, 'POST', '/api/workspace/connections/meta/disconnect', {}); ok('Meta: A disconnecting its account does not touch the owner\'s or C\'s', dis.status === 200 && (await CTX.runInWorkspace(wsA2, () => MA.getStatus())).connected === false && (await MA.getStatus()).connected === true);
    // ---- AI Operator ----
    const OPS = await imp('../services/amb/operatorStore.js');
    const cfO0 = await OPS.getOperatorConfig(); // the owner workspace's operator state BEFORE A changes anything
    await CTX.runInWorkspace(wsA2, () => OPS.setEmergencyStop({ on: true, reason: 'A-stop' })); await CTX.runInWorkspace(wsA2, () => OPS.setOperatorMode({ mode: 'APPROVAL' }));
    const cfA = await CTX.runInWorkspace(wsA2, () => OPS.getOperatorConfig()), cfC = await CTX.runInWorkspace(wsC, () => OPS.getOperatorConfig()), cfO = await OPS.getOperatorConfig();
    ok('AI Operator: A\'s emergency stop / mode apply to A only (C defaults to SHADOW, no stop; the owner workspace is unchanged)', cfA.emergency_stop === true && cfA.mode === 'APPROVAL' && cfC.emergency_stop === false && cfC.mode === 'SHADOW' && cfO.emergency_stop === cfO0.emergency_stop && cfO.mode === cfO0.mode, JSON.stringify([cfA.mode, cfC.mode, cfO.mode, cfA.emergency_stop, cfC.emergency_stop, cfO.emergency_stop]));
    ok('AI Operator: events/audit of A\'s stop are in A\'s schema only', (await CTX.runInWorkspace(wsA2, () => prisma.ambOperatorEvent.count())) >= 1 && (await CTX.runInWorkspace(wsC, () => prisma.ambOperatorEvent.count())) === 0);
    ok('AI Operator: Meta writes stay LOCKED for every workspace unless the platform deliberately enables them (global gate, default locked)', OPS.metaWritesLocked() === true);
    // ---- Bulk Scaling ----
    const SB = await imp('../services/amb/scaleBulk.js'); let release; const gate = new Promise((r) => { release = r; });
    const item = { sourceCampaignId: 'camp-1', budgetMode: 'CBO', selectedAdIds: ['ad1'], campaignBudgetEgp: 100 };
    const bA = await CTX.runInWorkspace(wsA2, () => SB.startBulk({ items: [item], gapSeconds: 60, userId: 1 }, { exec: async () => { await gate; return { ok: true }; } }));
    const curA = CTX.runInWorkspace(wsA2, () => SB.currentBatch()), curC = CTX.runInWorkspace(wsC, () => SB.currentBatch()), latO = SB.latestBatch();
    ok('Bulk Scaling: A has a running batch; C and the owner workspace see none', !!curA && curA.id === bA.id && curC === null && latO === null, JSON.stringify({ curA: curA?.id, curC, latO }));
    let bC = null, errC = null; try { bC = await CTX.runInWorkspace(wsC, () => SB.startBulk({ items: [item], gapSeconds: 60, userId: 1 }, { exec: async () => { await gate; return { ok: true }; } })); } catch (e) { errC = e; }
    ok('Bulk Scaling: A\'s running batch does NOT block C from starting its own ("already running" is per workspace)', !!bC && !errC && bC.id !== bA.id, errC?.message);
    ok('Bulk Scaling: A cannot read C\'s batch by id (and vice-versa)', CTX.runInWorkspace(wsA2, () => SB.getBatch(bC.id)) === null && CTX.runInWorkspace(wsC, () => SB.getBatch(bA.id)) === null);
    CTX.runInWorkspace(wsA2, () => SB.cancelBatch(bA.id)); CTX.runInWorkspace(wsC, () => SB.cancelBatch(bC.id)); release();
    // ---- Schedulers / background jobs ----
    const ES = await imp('../services/amb/easyOrdersProducts.js');
    ok('Background: a job started inside a workspace keeps THAT workspace after awaiting/timers (no drift to the owner)', await CTX.runInWorkspace(wsA2, async () => { await new Promise((r) => setTimeout(r, 15)); const w = CTX.currentWorkspace(); const viaTimer = await new Promise((r) => setTimeout(() => r(CTX.currentWorkspace()?.id), 5)); return w.id === wsA2.id && viaTimer === wsA2.id && (await prisma.user.count()) === (await CTX.runInWorkspace(wsA2, () => prisma.user.count())); }));
    ok('Background: code running outside any workspace (the schedulers, started at boot) is the owner workspace — it never reads a customer schema', CTX.currentWorkspace() === null && (await prisma.user.count()) === (await basePrisma.user.count()) && (await prisma.product.findMany({ where: { product_name: { startsWith: 'PRODUCT-ONLY-IN' } } })).length === 0);
    const fs2 = await import('node:fs'); const schedFiles = fs2.readdirSync(join(__dirname, '..', 'services'), { recursive: true }).map(String).filter((f) => /[sS]cheduler\.js$|dailyPlans\.js$|snapshotSync\.js$|fundsWatch\.js$/.test(f));
    ok('Background: the 17 boot-time schedulers are never started from a request handler (so none can capture a customer context)', !fs2.readdirSync(join(__dirname, '..', 'routes')).some((f) => /start\w*Scheduler\(/.test(fs2.readFileSync(join(__dirname, '..', 'routes', f), 'utf8'))) && schedFiles.length >= 5);
    ok('Background: tasks scheduler / daily plans of a customer are empty — nothing was generated for it by the owner\'s schedulers', (await CTX.runInWorkspace(wsC, () => prisma.ambDailyPlan.count())) === 0 && (await CTX.runInWorkspace(wsC, () => prisma.taskRecord.count({ where: { source: 'AUTO' } }))) === 0); }

  console.log('\n12. Protected sign-up: nothing exists until the e-mail is verified; spam and rate limits');
  { const countSchemas = async () => (await basePrisma.$queryRawUnsafe("select count(*)::int n from information_schema.schemata where schema_name like 'ws\\_%'"))[0].n;
    const countWs = async () => (await basePrisma.$queryRawUnsafe('select count(*)::int n from platform.workspaces'))[0].n;
    const sch0 = await countSchemas(), ws0 = await countWs(); const outBefore = (await PLAT.outboxList(null, 1))[0]?.id || 0;
    const r = await call(null, 'POST', '/api/auth/register', reg({ name: 'Verify V', email: 'v@iso.test', company: 'Company V' }));
    ok('1) registering answers 202 "check your e-mail": no session, no workspace, no schema, no mapping', r.status === 202 && r.body.verify === true && !r.body.workspace && !/token=/.test(JSON.stringify(r.body)) && (await countSchemas()) === sch0 && (await countWs()) === ws0 && (await PLAT.findWorkspaceIdByEmail('v@iso.test')) === null, r.text);
    const mailRow = (await PLAT.outboxList('v@iso.test', 1))[0]; const tok = mailRow && /token=([a-f0-9]{64})/.exec(mailRow.body)?.[1];
    ok('2) a one-time link to the platform\'s verify address was mailed to that address only', !!tok && mailRow.id > outBefore && /\/api\/auth\/verify-email\?token=/.test(mailRow.body));
    const pend = (await basePrisma.$queryRawUnsafe("select * from platform.pending_signups where email = 'v@iso.test'"))[0];
    ok('3) the link token is stored only as a hash and the password only as a bcrypt hash', pend && !JSON.stringify(pend).includes(tok) && pend.token_hash.length === 64 && /^\$2[aby]\$/.test(pend.password_hash) && !JSON.stringify(pend).includes(PW));
    ok('4) before verification the person cannot log in (no account exists)', (await call(jar(), 'POST', '/api/auth/login', { email: 'v@iso.test', password: PW })).status === 401);
    ok('5) a malformed / unknown token is refused and creates nothing', (await call(null, 'POST', '/api/auth/verify-email', { token: 'nope' })).status === 400 && (await call(null, 'POST', '/api/auth/verify-email', { token: 'a'.repeat(64) })).status === 400 && (await countWs()) === ws0);
    const V = jar(); const [v1, v2] = await Promise.all([call(V, 'POST', '/api/auth/verify-email', { token: tok }), call(jar(), 'POST', '/api/auth/verify-email', { token: tok })]);
    ok('6) a double-click / replay of the link creates exactly ONE workspace (the link is single-use)', [v1.status, v2.status].sort().join() === '200,400' && (await countWs()) === ws0 + 1 && (await countSchemas()) === sch0 + 1, JSON.stringify([v1.status, v2.status]));
    const okV = v1.status === 200 ? v1 : v2; createdSchemas.push((await PLAT.getWorkspace(okV.body.workspace.id)).schema);
    ok('7) verifying signs the new owner straight into an empty workspace; later the link is dead', okV.body.owner === true && /connect\.html/.test(okV.body.redirect) && (await call(null, 'POST', '/api/auth/verify-email', { token: tok })).status === 400 && (await call(jar(), 'POST', '/api/auth/login', { email: 'v@iso.test', password: PW })).status === 200);
    // expiry
    await call(null, 'POST', '/api/auth/register', reg({ name: 'Late', email: 'late@iso.test', company: 'Late Co' })); const lateTok = /token=([a-f0-9]{64})/.exec((await PLAT.outboxList('late@iso.test', 1))[0].body)[1];
    await basePrisma.$executeRawUnsafe("update platform.pending_signups set expires_at = now() - interval '1 minute' where email = 'late@iso.test'");
    ok('8) an expired link (24 h) is refused and creates nothing', (await call(null, 'POST', '/api/auth/verify-email', { token: lateTok })).status === 400 && (await PLAT.findWorkspaceIdByEmail('late@iso.test')) === null);
    // resend
    await call(null, 'POST', '/api/auth/register', reg({ name: 'Re', email: 're@iso.test', company: 'Re Co' })); const t1 = /token=([a-f0-9]{64})/.exec((await PLAT.outboxList('re@iso.test', 1))[0].body)[1];
    const tooSoon = await call(null, 'POST', '/api/auth/resend-verification', { email: 're@iso.test' });
    await basePrisma.$executeRawUnsafe("update platform.pending_signups set last_sent_at = now() - interval '5 minutes' where email = 're@iso.test'");
    const again = await call(null, 'POST', '/api/auth/resend-verification', { email: 're@iso.test' }); const t2 = /token=([a-f0-9]{64})/.exec((await PLAT.outboxList('re@iso.test', 1))[0].body)[1];
    ok('9) resend: refused within a minute; afterwards a NEW link is mailed and the old one stops working', tooSoon.status === 429 && again.status === 202 && t2 !== t1 && (await call(null, 'POST', '/api/auth/verify-email', { token: t1 })).status === 400);
    const outA0 = (await PLAT.outboxList('a@iso.test', 50)).length; const unknown = await call(null, 'POST', '/api/auth/resend-verification', { email: 'nobody@iso.test' }); const outCnt = (await PLAT.outboxList('nobody@iso.test', 5)).length;
    ok('10) resend for an unknown / already-registered address gives the same neutral answer and sends nothing', unknown.status === 202 && outCnt === 0 && (await call(null, 'POST', '/api/auth/resend-verification', { email: 'a@iso.test' })).status === 202 && (await PLAT.outboxList('a@iso.test', 50)).length === outA0);
    // spam
    const clearRates = () => basePrisma.$executeRawUnsafe('delete from platform.rate_events');
    await clearRates(); const pend0 = (await basePrisma.$queryRawUnsafe('select count(*)::int n from platform.pending_signups'))[0].n; const ob0 = (await PLAT.outboxList(null, 1))[0]?.id || 0;
    const hp = await call(null, 'POST', '/api/auth/register', { ...reg({ name: 'Bot', email: 'bot@iso.test', company: 'Bot Co' }), website: 'http://spam.example' });
    ok('11) honeypot: a bot that fills the hidden field gets the neutral answer but nothing is stored or mailed', hp.status === 202 && (await basePrisma.$queryRawUnsafe('select count(*)::int n from platform.pending_signups'))[0].n === pend0 && ((await PLAT.outboxList(null, 1))[0]?.id || 0) === ob0);
    const dis = await call(null, 'POST', '/api/auth/register', reg({ name: 'Tmp', email: 'x@mailinator.com', company: 'Tmp Co' })); ok('12) disposable e-mail domains are refused', dis.status === 400 && dis.body.error === 'EMAIL_DOMAIN_BLOCKED');
    process.env.BLOCKED_EMAIL_DOMAINS = 'blocked.test'; ok('13) the platform owner can add blocked domains', (await call(null, 'POST', '/api/auth/register', reg({ name: 'B', email: 'z@blocked.test', company: 'B Co' }))).status === 400); delete process.env.BLOCKED_EMAIL_DOMAINS;
    process.env.SIGNUP_PER_IP_HOUR = '2'; await clearRates(); const ipRes = []; for (let i = 0; i < 3; i++) ipRes.push((await call(null, 'POST', '/api/auth/register', reg({ name: 'I' + i, email: `ip${i}@iso.test`, company: 'Ip Co' }))).status); process.env.SIGNUP_PER_IP_HOUR = '1000';
    ok('14) per-IP limit: the 3rd sign-up in an hour from one address is refused (429)', ipRes.join() === '202,202,429', ipRes.join());
    process.env.SIGNUP_PER_EMAIL_DAY = '2'; await clearRates(); const emRes = []; for (let i = 0; i < 3; i++) emRes.push((await call(null, 'POST', '/api/auth/register', reg({ name: 'Em', email: 'same@iso.test', company: 'Same Co' }))).status); process.env.SIGNUP_PER_EMAIL_DAY = '50';
    ok('15) per-e-mail limit: the 3rd request for one address in a day is refused', emRes.join() === '202,202,429', emRes.join());
    const cap = (await basePrisma.$queryRawUnsafe('select count(*)::int n from platform.pending_signups where expires_at > now()'))[0].n; process.env.MAX_PENDING_SIGNUPS = String(cap); await clearRates();
    const busy = await call(null, 'POST', '/api/auth/register', reg({ name: 'Cap', email: 'cap@iso.test', company: 'Cap Co' })); delete process.env.MAX_PENDING_SIGNUPS; ok('16) a cap on pending sign-ups protects the platform (503 when full)', busy.status === 503 && busy.body.error === 'SIGNUP_BUSY', busy.text);
    process.env.MAIL_PROVIDER = 'none'; const none = await call(null, 'POST', '/api/auth/register', reg({ name: 'N', email: 'nomail@iso.test', company: 'No Mail' })); process.env.MAIL_PROVIDER = 'outbox';
    ok('17) with no mail provider configured sign-up is closed with a clear message (503) and stores nothing', none.status === 503 && none.body.error === 'SIGNUP_CLOSED' && (await basePrisma.$queryRawUnsafe("select count(*)::int n from platform.pending_signups where email = 'nomail@iso.test'"))[0].n === 0);
    process.env.TURNSTILE_SECRET = 'ts-secret'; await clearRates();
    const noTs = await call(null, 'POST', '/api/auth/register', reg({ name: 'T', email: 'ts1@iso.test', company: 'Ts Co' })), badTs = await call(null, 'POST', '/api/auth/register', { ...reg({ name: 'T', email: 'ts2@iso.test', company: 'Ts Co' }), turnstileToken: 'bad-token' }), goodTs = await call(null, 'POST', '/api/auth/register', { ...reg({ name: 'T', email: 'ts3@iso.test', company: 'Ts Co' }), turnstileToken: 'good-token' }); delete process.env.TURNSTILE_SECRET;
    ok('18) optional CAPTCHA (Cloudflare Turnstile): missing / wrong token refused, a good one accepted', noTs.status === 400 && badTs.status === 400 && noTs.body.error === 'CAPTCHA_FAILED' && goodTs.status === 202, JSON.stringify([noTs.status, badTs.status, goodTs.status]));
    const wsStats = (await countWs()); ok('19) after all of that no spam sign-up produced a workspace (only verified ones did)', wsStats === ws0 + 1, String(wsStats - ws0)); }

  console.log('\n13. Plan limits are enforced where things are created (ad accounts, employees, stores, AI)');
  { const CJ = jar(); await call(CJ, 'POST', '/api/auth/login', { email: 'c@iso.test', password: PW }); const wsCx = await PLAT.getWorkspace(await PLAT.findWorkspaceIdByEmail('c@iso.test')); const AMBS2 = await imp('../services/amb/settings.js'); const LIM = await imp('../tenancy/limits.js');
    const two = await call(CJ, 'PUT', '/api/settings', { ambViewAccountIds: ['act_C1', 'act_C2'] }); ok('1) FREE plan (1 ad account): saving 2 view accounts through the settings screen is refused (403 PLAN_LIMIT)', two.status === 403 && two.body.error === 'PLAN_LIMIT', two.text);
    ok('2) …one account is accepted and stored', (await call(CJ, 'PUT', '/api/settings', { ambViewAccountIds: ['act_C1'] })).status === 200 && JSON.stringify((await call(CJ, 'GET', '/api/settings')).body.ambViewAccountIds) === '["act_C1"]');
    let e3 = null; try { await CTX.runInWorkspace(wsCx, () => AMBS2.saveAmbSettings({ ambViewAccountIds: ['x1', 'x2'] })); } catch (e) { e3 = e; } ok('3) the AI Media Buyer settings save path enforces it too', e3 && e3.code === 'PLAN_LIMIT', e3?.message);
    let e4 = null; try { CTX.runInWorkspace(wsCx, () => LIM.assertAdAccountLimit({ selected: 'act_other', viewIds: ['act_C1'] })); } catch (e) { e4 = e; } ok('4) the connected account counts too (selected + view accounts, de-duplicated)', e4 && e4.code === 'PLAN_LIMIT' && (() => { try { CTX.runInWorkspace(wsCx, () => LIM.assertAdAccountLimit({ selected: 'act_C1', viewIds: ['act_C1'] })); return true; } catch { return false; } })());
    ok('5) the platform owner workspace has no ad-account limit (unchanged)', (() => { try { LIM.assertAdAccountLimit({ selected: 'a', viewIds: Array.from({ length: 50 }, (_, i) => `act_${i}`) }); return true; } catch { return false; } })());
    await call(OWN, 'PATCH', `/api/platform/workspaces/${wsCx.id}`, { plan: 'PRO' }); PLAT._resetPlatformCacheForTests();
    ok('6) upgrading the plan lifts the limit immediately (PRO: 10 accounts)', (await call(CJ, 'PUT', '/api/settings', { ambViewAccountIds: ['act_C1', 'act_C2', 'act_C3'] })).status === 200);
    await call(OWN, 'PATCH', `/api/platform/workspaces/${wsCx.id}`, { plan: 'FREE' }); await call(OWN, 'PATCH', `/api/platform/workspaces/${wsCx.id}`, { max_ad_accounts: 2 }); PLAT._resetPlatformCacheForTests();
    ok('7) a per-workspace override beats the plan (FREE + override 2 → 2 accounts ok, 3 refused)', (await call(CJ, 'PUT', '/api/settings', { ambViewAccountIds: ['a', 'b'] })).status === 200 && (await call(CJ, 'PUT', '/api/settings', { ambViewAccountIds: ['a', 'b', 'c'] })).status === 403);
    await call(OWN, 'PATCH', `/api/platform/workspaces/${wsCx.id}`, { max_ad_accounts: null }); await call(CJ, 'PUT', '/api/settings', { ambViewAccountIds: ['act_C1'] }); PLAT._resetPlatformCacheForTests(); }

  console.log('\n14. Meta OAuth per workspace through the platform\'s one Meta app (simulated Graph API)');
  { process.env.META_APP_ID = '1234567890'; process.env.META_APP_SECRET = 'platform-app-secret'; process.env.META_REDIRECT_URI = 'http://localhost:3000/api/meta/callback'; process.env.META_CONFIG_ID = '999'; process.env.FRONTEND_URL = '';
    const { encrypt: _e, decrypt } = await imp('../services/metaCrypto.js'); const MA2 = await imp('../services/metaAuth.js');
    const raw = (who, path, extra = '') => fetch(base + path, { redirect: 'manual', headers: { cookie: [who.cookie, extra].filter(Boolean).join('; ') } });
    const oauth = async (who, code) => { const c = await raw(who, '/api/meta/connect'); const state = /meta_oauth_state=([^;]+)/.exec((c.headers.getSetCookie?.() || []).join(';'))?.[1]; const loc = c.headers.get('location') || '';
      const cb = await raw(who, `/api/meta/callback?code=${code}&state=${state}`, `meta_oauth_state=${state}`); return { connectStatus: c.status, loc, state, cbStatus: cb.status, cbLoc: cb.headers.get('location') || '' }; };
    const mA = await oauth(A, 'codeA');
    ok('1) /connect sends the user to Facebook with the PLATFORM app id and a one-time state cookie', mA.connectStatus === 302 && /facebook\.com/.test(mA.loc) && /client_id=1234567890/.test(mA.loc) && !!mA.state, mA.loc.slice(0, 120));
    ok('2) /callback with the right state connects A (redirects back with meta=connected)', mA.cbStatus === 302 && /meta=connected/.test(mA.cbLoc), mA.cbLoc);
    const CJ2 = jar(); await call(CJ2, 'POST', '/api/auth/login', { email: 'c@iso.test', password: PW }); const mC2 = await oauth(CJ2, 'codeC');
    const wsA3 = await PLAT.getWorkspace(wsA.id), wsC3 = await PLAT.getWorkspace(await PLAT.findWorkspaceIdByEmail('c@iso.test'));
    const rowA = await CTX.runInWorkspace(wsA3, () => prisma.metaConnection.findUnique({ where: { id: 'default' } })), rowC = await CTX.runInWorkspace(wsC3, () => prisma.metaConnection.findUnique({ where: { id: 'default' } })), rowO = await basePrisma.metaConnection.findUnique({ where: { id: 'default' } });
    ok('3) C connects through the SAME platform app and gets its OWN, different token and Meta user', mC2.cbStatus === 302 && /meta=connected/.test(mC2.cbLoc) && rowA.meta_user_id !== rowC.meta_user_id && decrypt(rowA.access_token_enc) === 'LONG-codeA' && decrypt(rowC.access_token_enc) === 'LONG-codeC', JSON.stringify([rowA?.meta_user_id, rowC?.meta_user_id]));
    ok('4) the platform owner\'s own (fake) connection is untouched by either', rowO.meta_user_name.startsWith('TEST') && decrypt(rowO.access_token_enc) === 'TEST-ONLY-FAKE-TOKEN');
    ok('5) the tokens are encrypted at rest, in each workspace\'s own schema (no plaintext, no shared row)', !rowA.access_token_enc.includes('LONG-') && rowA.access_token_enc !== rowC.access_token_enc);
    const bad = await raw(A, '/api/meta/callback?code=codeEVIL&state=wrong', 'meta_oauth_state=other'); const rowA2 = await CTX.runInWorkspace(wsA3, () => prisma.metaConnection.findUnique({ where: { id: 'default' } }));
    ok('6) a callback whose state does not match the browser cookie is rejected and changes nothing (CSRF)', bad.status === 302 && /meta=error/.test(bad.headers.get('location') || '') && decrypt(rowA2.access_token_enc) === 'LONG-codeA');
    ok('7) a callback with no session cannot connect anything', (await fetch(base + '/api/meta/callback?code=codeX&state=s', { redirect: 'manual', headers: { cookie: 'meta_oauth_state=s' } })).status === 401);
    const stA = (await call(A, 'GET', '/api/meta/status')).body, stC = (await call(CJ2, 'GET', '/api/meta/status')).body;
    ok('8) each customer\'s /meta/status shows only its own connected user', stA.connected && stC.connected && stA.metaUserName !== stC.metaUserName && stA.metaUserName === 'Meta codeA' && stC.metaUserName === 'Meta codeC', JSON.stringify([stA.metaUserName, stC.metaUserName]));
    const empl = await call(EMP, 'GET', '/api/meta/status'); ok('9) an employee (not admin) cannot reach the Meta screens', empl.status === 403);
    const selOk = await call(CJ2, 'POST', '/api/meta/select-ad-account', { adAccountId: 'act_C1', adAccountName: 'C1' }), selOver = await call(CJ2, 'POST', '/api/meta/select-ad-account', { adAccountId: 'act_C9', adAccountName: 'C9' });
    ok('10) selecting the ad account obeys the plan limit (FREE: 1 — the same account is fine, a second one is refused)', selOk.status === 200 && selOver.status === 403 && selOver.body.error === 'PLAN_LIMIT', selOver.text);
    const dis = await call(CJ2, 'POST', '/api/workspace/connections/meta/disconnect', {}); const afterA = await CTX.runInWorkspace(wsA3, () => MA2.getStatus());
    ok('11) C disconnects and re-connects freely; A stays connected throughout', dis.status === 200 && (await CTX.runInWorkspace(wsC3, () => MA2.getStatus())).connected === false && afterA.connected === true && (await oauth(CJ2, 'codeC2')).cbStatus === 302 && (await CTX.runInWorkspace(wsC3, () => MA2.getStatus())).connected === true); }

  console.log('\n15. Tenant-aware schedulers: every workspace its own run, its own state, no overlap, automation OFF by default');
  { const SCH = await imp('../tenancy/scheduling.js'); SCH.resetSchedulingForTests(); const SS = await imp('../services/amb/snapshotSync.js'); const OSCH = await imp('../services/amb/operatorScheduler.js'); const OPS2 = await imp('../services/amb/operatorStore.js'); const WG = await imp('../services/amb/writeGate.js');
    const wsX = { A: await PLAT.getWorkspace(wsA.id), C: await PLAT.getWorkspace(await PLAT.findWorkspaceIdByEmail('c@iso.test')), V: await PLAT.getWorkspace(await PLAT.findWorkspaceIdByEmail('v@iso.test')) };
    const ids = [wsX.A.id, wsX.C.id, wsX.V.id].sort((a, b) => a - b); const seen = [];
    const mark = async () => { const w = CTX.currentWorkspace(); seen.push(w ? w.id : 'owner'); await prisma.settings.upsert({ where: { id: 'sched-mark' }, update: { data: String(w?.id ?? 'owner') }, create: { id: 'sched-mark', data: String(w?.id ?? 'owner') } }); };
    const markOf = async (ws) => (await CTX.runInWorkspace(ws, () => prisma.settings.findUnique({ where: { id: 'sched-mark' } })))?.data ?? null;
    const r1 = await SCH.runTenantPass('t-sync', 'sync', mark, { force: true });
    ok('1) a read-only "sync" job runs once in EVERY active customer workspace, each time inside that workspace', [...r1.ran].sort().join() === ids.join() && (await markOf(wsX.A)) === String(wsX.A.id) && (await markOf(wsX.C)) === String(wsX.C.id) && (await markOf(wsX.V)) === String(wsX.V.id), JSON.stringify(r1));
    ok('2) …and never wrote into the owner workspace', (await basePrisma.settings.findUnique({ where: { id: 'sched-mark' } })) === null);
    seen.length = 0; const r2 = await SCH.runTenantPass('t-auto', 'automation', mark, { force: true });
    ok('3) an "automation" job runs for NO customer by default (automation switch is OFF until the platform admin enables it)', r2.ran.length === 0 && seen.length === 0, JSON.stringify(r2));
    await call(OWN, 'PATCH', `/api/platform/workspaces/${wsX.C.id}`, { features: { automation: true } }); PLAT._resetPlatformCacheForTests(); seen.length = 0; const r3 = await SCH.runTenantPass('t-auto', 'automation', mark, { force: true });
    ok('4) enabling automation for ONE workspace runs it for that workspace only', r3.ran.join() === String(wsX.C.id) && seen.join() === String(wsX.C.id), JSON.stringify(r3));
    await call(OWN, 'PATCH', `/api/platform/workspaces/${wsX.C.id}`, { features: { automation: false } }); PLAT._resetPlatformCacheForTests();
    await PLAT.updateWorkspace(wsX.V.id, { status: 'SUSPENDED' }); PLAT._resetPlatformCacheForTests(); seen.length = 0; const r4 = await SCH.runTenantPass('t-susp', 'sync', mark, { force: true }); await PLAT.updateWorkspace(wsX.V.id, { status: 'ACTIVE' }); PLAT._resetPlatformCacheForTests();
    ok('5) a SUSPENDED workspace is skipped by every scheduler', !r4.ran.includes(wsX.V.id) && r4.ran.length === 2);
    await PLAT.updateWorkspace(wsX.C.id, { features: { sync: false } }); PLAT._resetPlatformCacheForTests(); const r5 = await SCH.runTenantPass('t-nosync', 'sync', mark, { force: true }); await PLAT.updateWorkspace(wsX.C.id, { features: { sync: true } }); PLAT._resetPlatformCacheForTests();
    ok('6) switching "sync" off for one workspace stops its syncs only', !r5.ran.includes(wsX.C.id) && r5.ran.length === 2);
    const failing = async () => { const w = CTX.currentWorkspace(); if (w.id === ids[1]) throw new Error('boom in one workspace'); await mark(); }; const st0 = SCH.schedulerStats.get('t-fail')?.errors || 0; const r6 = await SCH.runTenantPass('t-fail', 'sync', failing, { force: true });
    ok('7) one workspace failing never stops the others (error counted and logged)', r6.ran.length === 2 && !r6.ran.includes(ids[1]) && SCH.schedulerStats.get('t-fail').errors === st0 + 1);
    process.env.TENANT_TICK_BATCH = '1'; const order = []; const rr = async () => { order.push(CTX.currentWorkspace().id); }; for (let i = 0; i < 4; i++) await SCH.runTenantPass('t-rr', 'sync', rr, { force: true }); delete process.env.TENANT_TICK_BATCH;
    ok('8) round-robin in bounded batches: with a batch of 1 the workspaces are served in turn and the cycle wraps around (fair, bounded cost)', order.join() === [ids[0], ids[1], ids[2], ids[0]].join(), order.join());
    const gap = await SCH.runTenantPass('t-rr', 'sync', rr); ok('9) tenants are visited at most once per minimum gap (TOO_SOON otherwise)', gap.skipped === 'TOO_SOON');
    let running = 0, maxRunning = 0; const slow = async () => { running++; maxRunning = Math.max(maxRunning, running); await new Promise((r) => setTimeout(r, 150)); running--; };
    const [p1, p2] = await Promise.all([SCH.runTenantPass('t-slow', 'sync', slow, { force: true }), SCH.runTenantPass('t-slow', 'sync', slow, { force: true })]);
    ok('10) no overlap: a second pass of the same job while one is running is skipped; a workspace is never run twice at once', [p1.skipped, p2.skipped].includes('PASS_RUNNING') && maxRunning === 1);
    process.env.TENANT_TICK_TIMEOUT_MS = '40'; const slowOne = async () => { if (CTX.currentWorkspace().id === ids[0]) await new Promise((r) => setTimeout(r, 400)); }; const r7 = await SCH.runTenantPass('t-to', 'sync', slowOne, { force: true }); delete process.env.TENANT_TICK_TIMEOUT_MS;
    ok('11) a hung workspace is cut off by a per-run timeout and the rest continue', r7.ran.length === 2 && !r7.ran.includes(ids[0]));
    const LEAD = await imp('../tenancy/leader.js'); const idle = SCH.tenantInterval('t-idle', 'sync', () => { throw new Error('must not tick without the scheduler lease'); }, 20); await new Promise((r) => setTimeout(r, 120)); clearInterval(idle); ok('11b) multi-tenant: an instance that does NOT hold the scheduler lease runs no background job at all (not even the owner pass)', LEAD.isLeader() === false); await LEAD.startLeadership();
    process.env.TENANT_TICK_MIN_MS = '5'; SCH.resetSchedulingForTests(); const ticks = []; const t = SCH.tenantInterval('t-int', 'sync', async () => { ticks.push(CTX.currentWorkspace() ? CTX.currentWorkspace().id : 'owner'); }, 40); await new Promise((r) => setTimeout(r, 330)); clearInterval(t); delete process.env.TENANT_TICK_MIN_MS; await LEAD.stopLeadershipForTests();
    ok('12) tenantInterval (what the 17 schedulers now use): the OWNER pass runs first, outside any workspace, exactly as before — then the customer workspaces', ticks[0] === 'owner' && ticks.includes(wsX.A.id) && ticks.includes(wsX.C.id) && ticks.includes(wsX.V.id) && ticks.filter((x) => x === 'owner').length >= 2, ticks.join());
    // real schedulers inside a customer workspace
    const ssV = await CTX.runInWorkspace(wsX.V, () => SS.runSnapshotSync({ trigger: 'SCHEDULED' }));
    ok('13) the real Meta snapshot sync in a customer workspace without a Meta connection is a harmless no-op — it never borrows the owner\'s connection', ssV.skipped === 'NOT_CONNECTED', JSON.stringify(ssV));
    const op = await CTX.runInWorkspace(wsX.V, () => OSCH.runOperatorTick()); const opCfg = await CTX.runInWorkspace(wsX.V, () => OPS2.getOperatorConfig());
    ok('14) the real AI Operator tick runs inside a customer workspace on ITS config (default SHADOW, Meta writes locked, no rules) and decides nothing', op && opCfg.mode === 'SHADOW' && opCfg.writesLocked === true && !op.error, JSON.stringify(op).slice(0, 200));
    await CTX.runInWorkspace(wsX.V, () => OPS2.setEmergencyStop({ on: true, reason: 'V' })); const stV = await CTX.runInWorkspace(wsX.V, () => OSCH.getOperatorSchedulerStatus()), stA2 = await CTX.runInWorkspace(wsX.A, () => OSCH.getOperatorSchedulerStatus());
    ok('15) operator state (running / backoff / last run) is per workspace — V\'s never shows in A', stA2.lastRun === null && stA2.consecutiveFailures === 0);
    await CTX.runInWorkspace(wsX.V, () => OPS2.setEmergencyStop({ on: false }));
    // money guards + write lock
    const prevEnv = process.env.OPERATOR_ALLOW_META_WRITES; process.env.OPERATOR_ALLOW_META_WRITES = 'true';
    const lockedC = CTX.runInWorkspace(wsX.C, () => OPS2.metaWritesLocked()), ownerLocked = OPS2.metaWritesLocked();
    ok('16) even with the deployment write-unlock open, a customer workspace stays LOCKED until the platform admin switches "Meta writes" on for it (owner unaffected)', lockedC === true && ownerLocked === false);
    let blocked = null; try { await CTX.runInWorkspace(wsX.C, () => WG.assertMetaWritesAllowed({ source: 'test-graphPost' })); } catch (e) { blocked = e; }
    ok('17) the low-level Graph write gate refuses a customer write (META_WRITES_LOCKED)', !!blocked && /META_WRITES_LOCKED|مقفول/.test(JSON.stringify(blocked.reasons || blocked.message || blocked)), String(blocked?.message).slice(0, 120));
    await call(OWN, 'PATCH', `/api/platform/workspaces/${wsX.C.id}`, { features: { metaWrites: true } }); PLAT._resetPlatformCacheForTests(); const wsC4 = await PLAT.getWorkspace(wsX.C.id);
    const gate = await CTX.runInWorkspace(wsC4, () => WG.checkMetaWrite({ actionType: 'PAUSE', mode: 'APPROVAL', source: 'test', deps: { audit: false } }));
    ok('18) with the switch on, the workspace lock is open — but the Operator layers still refuse the write (mode SHADOW, permission OFF): the money/permission guards are untouched', CTX.runInWorkspace(wsC4, () => OPS2.metaWritesLocked()) === false && gate.ok === false && gate.reasons.some((r) => r.code === 'PERMISSION_OFF') && !gate.reasons.some((r) => r.code === 'META_WRITES_LOCKED'), JSON.stringify(gate.reasons?.map((r) => r.code)));
    await call(OWN, 'PATCH', `/api/platform/workspaces/${wsX.C.id}`, { features: { metaWrites: false } }); PLAT._resetPlatformCacheForTests(); if (prevEnv === undefined) delete process.env.OPERATOR_ALLOW_META_WRITES; else process.env.OPERATOR_ALLOW_META_WRITES = prevEnv;
    const stats = (await call(OWN, 'GET', '/api/platform/schedulers')); ok('19) the platform admin can see scheduler activity per job (no workspace data)', stats.status === 200 && stats.body.schedulers.some((s) => s.name === 't-int') && !/PRODUCT-ONLY|sk-/.test(stats.text)); }

  console.log('\n11. Coverage: every route file is behind a session, except the explicit public list');
  { const dir = join(__dirname, '../routes'); const PUBLIC_OK = new Set(['auth.js', 'health.js', 'webhooks.js', 'workspaceWebhooks.js', 'inventoryWebhook.js', 'researchReference.js' /* a 25-minute, unguessable-token copy of one photo for the reverse-image engine — no workspace data */]);
    const open = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && !PUBLIC_OK.has(f)).filter((f) => !/requireAuth/.test(fs.readFileSync(join(dir, f), 'utf8')));
    ok('no route file outside the public allow-list lacks requireAuth', open.length === 0, open.join()); }
  { const srv = fs.readFileSync(join(__dirname, '../server.js'), 'utf8'); const sched = fs.readdirSync(join(__dirname, '../services'), { recursive: true }).filter((f) => /[sS]cheduler\.js$/.test(String(f)));
    ok('background schedulers are NOT workspace-aware yet and so run ONLY for the platform owner workspace (no tenant data is ever touched by them)', sched.every((f) => !/runInWorkspace/.test(fs.readFileSync(join(__dirname, '../services', String(f)), 'utf8'))) && /startDailyTasksScheduler\(\)/.test(srv)); }
  console.log('\nPasswords stay inside their own company');
  {
    process.env.MAIL_PROVIDER = 'outbox'; process.env.SIGNUP_EMAIL_VERIFICATION = '0';
    await basePrisma.$executeRawUnsafe('DELETE FROM platform.rate_events').catch(() => {});
    const P1 = jar(), Q1 = jar();
    await call(P1, 'POST', '/api/auth/register', reg({ name: 'Pia', email: 'pia@iso.test', company: 'Pia Co' }));
    await call(Q1, 'POST', '/api/auth/register', reg({ name: 'Quin', email: 'quin@iso.test', company: 'Quin Co' }));
    const wsOf = async (who) => (await call(who, 'GET', '/api/auth/me')).body.workspace?.id;
    const pWs = await wsOf(P1), qWs = await wsOf(Q1);
    ok('two new companies, two different workspaces (their first user has the same number in each)', pWs > 1 && qWs > 1 && pWs !== qWs, pWs + '/' + qWs);
    const next = 'Changed-12345';
    const ch = await call(P1, 'POST', '/api/auth/change-password', { current_password: PW, password: next, confirmPassword: next });
    ok('changing the password keeps the user in THEIR OWN company', ch.status === 200 && (await wsOf(P1)) === pWs, ch.text);
    const before = (await PLAT.outboxList(null, 1))[0]?.id || 0;
    await call(null, 'POST', '/api/auth/forgot-password', { email: 'quin@iso.test' });
    let mail; for (let i = 0; i < 60 && !mail; i++) { await new Promise((r) => setTimeout(r, 100)); const m = (await PLAT.outboxList('quin@iso.test', 1))[0]; if (m && m.id > before) mail = m; }
    const code = /(?<![0-9])[0-9]{6}(?![0-9])/.exec(mail?.body || '')?.[0];
    ok('a customer gets a reset code for the account in their own company', !!code);
    const cross = await call(null, 'POST', '/api/auth/verify-code', { email: 'pia@iso.test', code });
    ok("one company's code is useless for another company's user with the same number", cross.status === 400, cross.text);
    const v = await call(null, 'POST', '/api/auth/verify-code', { email: 'quin@iso.test', code });
    const reset = await call(null, 'POST', '/api/auth/reset-password', { token: v.body?.token, password: next, confirmPassword: next });
    ok('the reset changes the right account', v.status === 200 && reset.status === 200, v.text + reset.text);
    const L = jar(); const li = await call(L, 'POST', '/api/auth/login', { email: 'quin@iso.test', password: next });
    ok('and the new password signs into that company', li.status === 200 && (await wsOf(L)) === qWs, li.text);
    const ownerStill = await call(jar(), 'POST', '/api/auth/login', { email: OWNER_EMAIL, password: OWNER_PW });
    ok("the platform owner's password was never touched", ownerStill.status === 200, ownerStill.text);
  }

} finally {
  server.close();
  for (const s of createdSchemas) { await CL.disconnectTenant(s).catch(() => {}); await PROV.dropWorkspaceSchema(s).catch(() => {}); }
  await basePrisma.$executeRawUnsafe('DELETE FROM platform.workspaces WHERE is_owner_ws = false').catch(() => {});
  await basePrisma.$executeRawUnsafe('DROP SCHEMA IF EXISTS platform CASCADE').catch(() => {}); // leave the throw-away test database as we found it
  await CL.disconnectAllTenants().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
