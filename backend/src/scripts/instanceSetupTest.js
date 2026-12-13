// 🧱 SEPARATE-INSTALLATION SETUP — a friend gets his OWN copy of the system: the first account on an EMPTY database becomes its owner, and he connects his own
// Easy Orders store from the screen (credentials stored encrypted, never returned). Nothing may change on the main installation.
//   node src/scripts/instanceSetupTest.js
// prisma.user / prisma.settings are replaced by in-memory fakes, so this suite never writes to any database.
import './_testGuard.js';
import 'dotenv/config';
import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 200) : ''}`); } };

process.env.META_TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex'); // throw-away key for this process only
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
delete process.env.SETUP_CODE; delete process.env.EASYORDERS_STORES_JSON; delete process.env.EASYORDERS_API_KEY;

const { prisma } = await imp('../prisma.js');
// ---- in-memory fakes ----
let users = []; let nextId = 1; const settings = new Map();
prisma.user = {
  count: async () => users.length,
  create: async ({ data }) => { const u = { id: nextId++, created_at: new Date(), ...data }; users.push(u); return u; },
  findFirst: async () => users.slice().sort((a, b) => a.id - b.id)[0] || null,
  update: async ({ where, data }) => { const u = users.find((x) => x.id === where.id); Object.assign(u, data); return u; },
  findUnique: async ({ where }) => users.find((x) => x.id === where.id || x.email === where.email) || null,
};
prisma.settings = {
  findUnique: async ({ where }) => (settings.has(where.id) ? { id: where.id, data: settings.get(where.id) } : null),
  upsert: async ({ where, update, create }) => { settings.set(where.id, (settings.has(where.id) ? update : create).data); return {}; },
};

const express = (await import('express')).default; const cookieParser = (await import('cookie-parser')).default;
const authRoutes = (await imp('../routes/auth.js')).default;
const app = express(); app.use(express.json()); app.use(cookieParser()); app.use('/api/auth', authRoutes);
const server = http.createServer(app); await new Promise((r) => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`;
const call = async (path, body) => { const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null), cookie: r.headers.get('set-cookie') || '' }; };
const reg = (over = {}) => ({ name: 'Owner', email: `o${Math.random().toString(36).slice(2, 8)}@example.invalid`, password: 'Passw0rd-test', confirmPassword: 'Passw0rd-test', date_of_birth: '1990-01-01', ...over });

try {
  console.log('\n1. First-run: an EMPTY installation');
  { const st = await call('/api/auth/bootstrap-status'); ok('bootstrap-status says needsSetup on an empty installation', st.body.needsSetup === true && st.body.hasUsers === false && st.body.setupCodeRequired === false, JSON.stringify(st.body)); }
  { const r = await call('/api/auth/register', reg({ role: 'EMPLOYEE', status: 'PENDING' }));
    ok('the first signup becomes the owner (201, ACTIVE, owner:true) and is signed in at once', r.status === 201 && r.body.status === 'ACTIVE' && r.body.owner === true && /token=/.test(r.cookie), JSON.stringify(r.body));
    ok('stored as ADMIN + ACTIVE + is_owner', users.length === 1 && users[0].role === 'ADMIN' && users[0].status === 'ACTIVE' && users[0].is_owner === true);
    ok('the password is stored hashed, not in clear', users[0].password_hash && users[0].password_hash !== 'Passw0rd-test' && users[0].password_hash.startsWith('$2')); }
  { const st = await call('/api/auth/bootstrap-status'); ok('after that, needsSetup is false', st.body.needsSetup === false && st.body.hasUsers === true); }

  console.log('\n2. An installation that already has an owner behaves exactly as before');
  { const r = await call('/api/auth/register', reg({ role: 'ADMIN', status: 'ACTIVE', is_owner: true, permissions: '{"x":1}' }));
    const u = users[1];
    ok('the next signup is PENDING + EMPLOYEE, no session cookie, no owner flag (the body cannot grant anything)', r.status === 201 && r.body.status === 'PENDING' && !r.body.owner && !/token=/.test(r.cookie) && u.role === 'EMPLOYEE' && u.status === 'PENDING' && !u.is_owner && u.permissions === '{}', JSON.stringify(r.body)); }

  console.log('\n3. SETUP_CODE protects the first signup');
  users = []; process.env.SETUP_CODE = 'abc123code';
  { const st = await call('/api/auth/bootstrap-status'); ok('bootstrap-status tells the page a code is required', st.body.setupCodeRequired === true); }
  { const r = await call('/api/auth/register', reg()); ok('no code -> 403 and NO account created', r.status === 403 && r.body.error === 'SETUP_CODE_REQUIRED' && users.length === 0, JSON.stringify(r.body)); }
  { const r = await call('/api/auth/register', reg({ setupCode: 'wrong' })); ok('wrong code -> 403, still no account', r.status === 403 && users.length === 0); }
  { const r = await call('/api/auth/register', reg({ setupCode: ' abc123code ' })); ok('right code -> owner created', r.status === 201 && r.body.owner === true && users.length === 1 && users[0].is_owner === true); }
  { const r = await call('/api/auth/register', reg()); ok('once an owner exists the code is no longer asked for (normal PENDING signup)', r.status === 201 && r.body.status === 'PENDING'); }
  delete process.env.SETUP_CODE;

  console.log('\n4. Two simultaneous first signups: only the first stays the owner');
  users = []; nextId = 1;
  { const realCreate = prisma.user.create; let calls = 0;
    // the second request passed the "0 users" check before the first one was stored: simulate by making count() lie once
    const realCount = prisma.user.count; prisma.user.count = async () => (calls++ === 0 ? 0 : realCount());
    await realCreate({ data: { email: 'first@example.invalid', name: 'First', role: 'ADMIN', status: 'ACTIVE', is_owner: true, permissions: '{}', password_hash: 'x' } });
    const r = await call('/api/auth/register', reg({ email: 'second@example.invalid' }));
    prisma.user.count = realCount;
    const second = users.find((u) => u.email === 'second@example.invalid');
    ok('the late one is demoted to PENDING EMPLOYEE (no second owner, no session)', r.body.status === 'PENDING' && second.role === 'EMPLOYEE' && second.is_owner === false && !/token=/.test(r.cookie), JSON.stringify(r.body)); }

  console.log('\n5. Stores connected from the screen: encrypted, never returned');
  for (const k of Object.keys(process.env)) if (/^EASYORDERS_/.test(k)) delete process.env[k]; // the runner's fixture stores must not leak into this suite
  const DB = await imp('../services/easyOrdersDbStores.js'); const ST = await imp('../services/easyOrdersStores.js');
  { ST.setDbStores([]); ok('with no UI stores nothing is listed (the main installation is unchanged)', ST.listStores().length === 0 && (await DB.listDbStores()).length === 0, JSON.stringify(ST.listStores()) + ' env:' + Object.keys(process.env).filter((k) => /EASYORDERS/.test(k)).join()); }
  const KEY = 'real-looking-api-key-1234567890';
  let id1;
  { id1 = await DB.saveDbStore({ name: 'متجر صاحبي', domain: 'https://shop.example.com/', apiKey: KEY, orderWebhookSecret: 'ORD-SECRET-aaaa', statusWebhookSecret: 'STA-SECRET-bbbb' });
    ok('the first store of an empty installation takes id "default" (the system\'s fallback store)', id1 === 'default', id1);
    const raw = settings.get('eo:stores');
    ok('the stored row contains NO plaintext key or secret', !raw.includes(KEY) && !raw.includes('ORD-SECRET') && !raw.includes('STA-SECRET') && raw.includes('apiKeyEnc'));
    ok('the key is available to the server (decrypted in memory only)', ST.getStoreApiKey('default') === KEY);
    ok('listStores shows the user\'s own name — NOT the main installation\'s hard-coded «Trendy Storeee» override for id "default"', ST.listStores()[0].name === 'متجر صاحبي' && ST.getStore('default').name === 'متجر صاحبي');
    const pub = JSON.stringify(await DB.listDbStores()); ok('the public list has presence flags only — no key, no secret, no ciphertext', !pub.includes(KEY) && !pub.includes('SECRET') && !pub.includes('Enc') && /hasApiKey":true/.test(pub));
    ok('domain is normalised (no scheme / trailing slash)', (await DB.listDbStores())[0].domain === 'shop.example.com');
    const diag = JSON.stringify(ST.storeConfigDiagnostics()); ok('diagnostics show source=db and presence only', /"source":"db"/.test(diag) && !diag.includes(KEY) && !diag.includes('SECRET') && ST.storeConfigDiagnostics()[0].orderSecretConfigured === true);
    const ov = ST.storeConnectionsOverview()[0]; ok('the UI "default" store uses the single-URL per-store webhook mode (not the legacy env-split one)', ov.webhookMode === 'per-store', ov.webhookMode); }
  { const { entries } = ST.getStoreWebhookSecretEntries('default');
    ok('webhook secrets are exposed to the auth layer per event type', entries.length === 2 && entries.find((e) => e.events === 'ORDER_CREATED')?.value === 'ORD-SECRET-aaaa' && entries.find((e) => e.events === 'STATUS_UPDATE')?.value === 'STA-SECRET-bbbb');
    const { buildSecretRegistry, matchWebhookSecret } = await imp('../services/easyOrdersWebhookAuth.js');
    const reg2 = buildSecretRegistry({ env: {}, defaultStoreId: 'default' });
    const m = matchWebhookSecret('ORD-SECRET-aaaa', 'ORDER_CREATED', reg2);
    ok('the webhook auth registry accepts the UI-stored order secret for ORDER events and files it under the store', m.ok === true && m.storeId === 'default', JSON.stringify(m));
    ok('the same order secret is refused for a STATUS event (secrets are per event type)', matchWebhookSecret('ORD-SECRET-aaaa', 'STATUS_UPDATE', reg2).ok === false);
    ok('the status secret is accepted for STATUS events', matchWebhookSecret('STA-SECRET-bbbb', 'STATUS_UPDATE', reg2).ok === true);
    ok('a wrong secret is refused', matchWebhookSecret('nope', 'ORDER_CREATED', reg2).ok === false); }
  { const id2 = await DB.saveDbStore({ name: 'Second Shop', apiKey: 'another-api-key-9999' });
    ok('a second store gets a slug id, never colliding with "default"', id2 === 'second-shop', id2);
    const id3 = await DB.saveDbStore({ name: 'Second Shop', apiKey: 'another-api-key-8888' }); ok('same name again -> unique id', id3 !== id2 && /^second-shop-\d+$/.test(id3), id3);
    await DB.removeDbStore(id3); }
  { await DB.saveDbStore({ name: 'متجر صاحبي 2', apiKey: 'new-key-abcdef-1' }, { id: 'default' });
    ok('updating with a new key replaces it, blank secrets keep the stored ones', ST.getStoreApiKey('default') === 'new-key-abcdef-1' && ST.getStoreWebhookSecretEntries('default').entries.length === 2);
    await DB.saveDbStore({ name: '', apiKey: '' }, { id: 'default' }); ok('a fully blank update changes nothing', ST.getStoreApiKey('default') === 'new-key-abcdef-1' && ST.getStore('default').name === 'متجر صاحبي 2'); }
  { for (const bad of [{ name: '', apiKey: 'abcdefghij' }, { name: 'ok name', apiKey: '' }, { name: 'ok name', apiKey: 'short' }, { name: 'ok name', apiKey: 'abcdefghij', id: 'BAD ID!' }]) {
      let err = null; try { await DB.saveDbStore(bad); } catch (e) { err = e; } ok(`rejects invalid input ${JSON.stringify(bad).slice(0, 45)}`, err && err.status === 400, err?.message); } }
  { // survives a restart: reload from the settings row
    ST.setDbStores([]); await DB.loadDbStores(); ok('stores are reloaded from the database (restart-safe)', ST.getStoreApiKey('default') === 'new-key-abcdef-1' && ST.listStores().length === 2); }
  { await DB.removeDbStore('second-shop'); ok('a store can be disconnected', ST.listStores().length === 1);
    let err = null; try { await DB.removeDbStore('nope'); } catch (e) { err = e; } ok('removing an unknown / env-configured store is refused', err && err.status === 404); }
  { const prev = process.env.EASYORDERS_STORES_JSON; process.env.EASYORDERS_STORES_JSON = JSON.stringify([{ id: 'default', name: 'Main', apiKeyEnv: 'K_MAIN' }, { id: 'other', name: 'Other', apiKeyEnv: 'K_OTHER' }]); process.env.K_MAIN = 'env-main-key-111111'; process.env.K_OTHER = 'env-other-key-22222';
    ok('an env-configured store wins an id clash with a UI store (production config is never shadowed)', ST.getStoreApiKey('default') === 'env-main-key-111111' && ST.listStores().map((s) => s.id).join() === 'default,other');
    ST.setDbStores([]); ok('with NO UI stores the env list is exactly what it was', ST.listStores().map((s) => s.id).join() === 'default,other' && ST.getStore('default').name === 'Trendy Storeee');
    delete process.env.EASYORDERS_STORES_JSON; delete process.env.K_MAIN; delete process.env.K_OTHER; if (prev) process.env.EASYORDERS_STORES_JSON = prev; }

  console.log('\n6. Key test never leaks the key and maps Easy Orders answers');
  { const seen = [];
    const f = (status) => async (url, opts) => { seen.push(opts.headers['Api-Key']); return { ok: status >= 200 && status < 300, status }; };
    ok('200 -> ok', (await DB.testApiKey('k-1234567890', { fetchImpl: f(200) })).ok === true);
    const r400 = await DB.testApiKey('k-1234567890', { fetchImpl: f(400) }); ok('400 (Easy Orders answers «Api-Key not valid» with 400) -> REJECTED', r400.ok === false && r400.reason === 'REJECTED');
    ok('401 -> REJECTED', (await DB.testApiKey('k-1234567890', { fetchImpl: f(401) })).reason === 'REJECTED');
    ok('500 -> HTTP_500', (await DB.testApiKey('k-1234567890', { fetchImpl: f(500) })).reason === 'HTTP_500');
    const net = await DB.testApiKey('k-1234567890', { fetchImpl: async () => { throw new Error('boom k-1234567890'); } }); ok('network error -> NETWORK, message does not echo the key', net.reason === 'NETWORK' && !JSON.stringify(net).includes('k-1234567890'));
    ok('no key -> NO_KEY without calling out', (await DB.testApiKey('', { fetchImpl: async () => { throw new Error('must not be called'); } })).reason === 'NO_KEY');
    ok('the response of a test never contains the key', !JSON.stringify(r400).includes('k-1234567890')); }

  console.log('\n7. The owner of an installation always has full access to «تاسكات اليوم»');
  { const C = await imp('../services/dailyTasks/core.js');
    { const CTX = await imp('../tenancy/context.js'); ok('inside a CUSTOMER workspace the founding owner sees everything even with another e-mail', CTX.runInWorkspace({ id: 9, key: 'w_x', schema: 'ws_aaaaaaaa', isOwner: false }, () => C.seesAll({ email: 'friend@example.invalid', is_owner: true })) === true);
      ok('…and the platform owner e-mail grants nothing there', CTX.runInWorkspace({ id: 9, key: 'w_x', schema: 'ws_aaaaaaaa', isOwner: false }, () => C.seesAll({ email: C.TASKS_ADMIN_EMAILS[0], is_owner: false })) === false);
      ok('on the platform owner workspace the flag alone is still NOT enough (unchanged)', C.seesAll({ email: 'x@y.com', is_owner: true }) === false); }
    ok('an ordinary user does not', C.seesAll({ email: 'emp@example.invalid', is_owner: false }) === false && C.seesAll(null) === false);
    ok('the configured admin e-mail list still works unchanged', C.TASKS_ADMIN_EMAILS.length > 0 && C.seesAll({ email: C.TASKS_ADMIN_EMAILS[0] }) === true); }
} finally { server.close(); }
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
