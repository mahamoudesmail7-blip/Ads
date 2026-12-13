// 🧪 FIRST-CUSTOMER JOURNEY, END TO END, on the isolated test database with a SIMULATED Meta Graph API (loopback mock — no real Meta, no real keys, no writes):
//   invitation → sign-up → e-mail verification → empty workspace → Easy Orders store + webhook order → Meta OAuth → ad account → real sync cycle → HIS campaigns appear.
// Two customers (A and B) run the same journey with DIFFERENT Meta accounts / campaigns; each must see only his own, the platform owner must see none of them, and the mock records
// that NOT A SINGLE write (POST) ever reached Meta.      node src/scripts/tenantJourneyTest.js
import './_testGuard.js';
import 'dotenv/config';
import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 300) : ''}`); } };

// ---- the simulated Meta Graph API (must be listening BEFORE the app modules load: the client reads its base URL at import) ----
const today = new Date().toISOString().slice(0, 10);
const ACCOUNTS = {
  codeA: { id: 'act_A1001', name: 'A Shop Account', campaigns: [{ id: 'cA1', name: 'A-Winner-Campaign', spend: 500, purchases: 10 }, { id: 'cA2', name: 'A-Second-Campaign', spend: 150, purchases: 3 }] },
  codeB: { id: 'act_B2002', name: 'B Store Account', campaigns: [{ id: 'cB1', name: 'B-Only-Campaign', spend: 200, purchases: 2 }] },
};
const graphLog = [];
const bySuffix = (tok) => ACCOUNTS[String(tok || '').replace(/^LONG-|^SHORT-/, '')] || null;
const mock = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname.replace(/^\/v[\d.]+/, ''); let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    graphLog.push({ method: req.method, path: p }); const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method !== 'GET') return send(400, { error: { message: 'WRITE REACHED THE MOCK', code: 100 } }); // the test asserts this never happens
    const tok = u.searchParams.get('access_token') || String(req.headers.authorization || '').replace('Bearer ', ''); const acct = bySuffix(tok);
    if (/\/oauth\/access_token$/.test(p)) { const code = u.searchParams.get('code'); return send(200, code ? { access_token: 'SHORT-' + code, expires_in: 3600 } : { access_token: 'LONG-' + String(u.searchParams.get('fb_exchange_token')).replace('SHORT-', ''), expires_in: 5184000 }); }
    if (/\/me$/.test(p)) return send(200, { id: 'meta-' + String(tok).replace('LONG-', ''), name: 'Meta ' + String(tok).replace('LONG-', '') });
    if (/\/me\/permissions$/.test(p)) return send(200, { data: [{ permission: 'ads_read', status: 'granted' }, { permission: 'business_management', status: 'granted' }] });
    if (/\/me\/businesses$/.test(p)) return send(200, { data: [] });
    if (/\/me\/adaccounts$/.test(p)) return send(200, { data: acct ? [{ id: acct.id, account_id: acct.id.replace('act_', ''), name: acct.name, currency: 'EGP', account_status: 1 }] : [] });
    if (/^\/act_[A-Za-z0-9]+$/.test(p)) return send(200, { id: p.slice(1), account_id: p.slice(5), name: acct?.name || 'acct', currency: 'EGP', timezone_name: 'Africa/Cairo', account_status: 1, balance: '0', amount_spent: '0' });
    const m = /^\/(act_[A-Za-z0-9]+)\/(campaigns|adsets|ads|insights)$/.exec(p);
    if (m && acct && m[1] === acct.id) {
      if (m[2] === 'campaigns') return send(200, { data: acct.campaigns.map((c) => ({ id: c.id, name: c.name, status: 'ACTIVE', effective_status: 'ACTIVE', objective: 'OUTCOME_SALES', daily_budget: '50000' })) });
      if (m[2] === 'insights' && u.searchParams.get('level') === 'campaign') return send(200, { data: acct.campaigns.map((c) => ({ campaign_id: c.id, campaign_name: c.name, spend: String(c.spend), impressions: '10000', reach: '8000', frequency: '1.2', clicks: '300', ctr: '3', cpc: '1.5', cpm: '40', actions: [{ action_type: 'purchase', value: String(c.purchases) }, { action_type: 'omni_purchase', value: String(c.purchases) }], date_start: today, date_stop: today })) });
      return send(200, { data: [] });
    }
    return send(200, { data: [] }); // anything else the sync probes: an empty, valid answer
  });
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
process.env.META_GRAPH_MOCK = '1'; process.env.META_GRAPH_MOCK_URL = `http://127.0.0.1:${mock.address().port}`;
process.env.MULTI_TENANT = '1'; process.env.SIGNUP_MODE = 'invite'; process.env.MAIL_PROVIDER = 'outbox'; process.env.SIGNUP_PER_IP_HOUR = '1000'; process.env.SIGNUP_PER_EMAIL_DAY = '1000'; process.env.SIGNUP_GLOBAL_PER_MIN = '1000'; process.env.SIGNUP_BURST_LIMIT = '100000'; process.env.AUTH_FAILED_LIMIT = '100000';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'journey-secret'; process.env.META_TOKEN_ENCRYPTION_KEY = process.env.META_TOKEN_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');
process.env.META_APP_ID = '1234567890'; process.env.META_APP_SECRET = 'platform-app-secret'; process.env.META_REDIRECT_URI = 'http://localhost:3000/api/meta/callback'; process.env.META_CONFIG_ID = '999'; process.env.FRONTEND_URL = ''; process.env.META_OAUTH_SCOPES = 'ads_read,business_management'; process.env.META_LOGIN_MODE = 'classic';
delete process.env.OPERATOR_ALLOW_META_WRITES; delete process.env.OPENAI_API_KEY; delete process.env.ALLOW_TENANT_AUTOMATION; delete process.env.ALLOW_TENANT_META_WRITES;
for (const k of Object.keys(process.env)) if (/^EASYORDERS_/.test(k)) delete process.env[k];
const realFetch = globalThis.fetch; globalThis.fetch = (u, o) => (/easy-orders\.net/.test(String(u)) ? Promise.resolve({ ok: false, status: 400, json: async () => ({}), text: async () => '' }) : realFetch(u, o));

const { basePrisma } = await imp('../prisma.js'); const PLAT = await imp('../tenancy/platform.js'); const CTX = await imp('../tenancy/context.js'); const CL = await imp('../tenancy/clients.js'); const SS = await imp('../services/amb/snapshotSync.js'); const { prisma } = await imp('../prisma.js');
const express = (await import('express')).default; const cookieParser = (await import('cookie-parser')).default; const { errorHandler } = await imp('../middleware/errorHandler.js');
const { createWorkspaceWebhooksRouter } = await imp('../routes/workspaceWebhooks.js');
const app = express(); app.set('trust proxy', 1); app.use(express.json()); app.use(cookieParser());
app.use('/api/auth', (await imp('../routes/auth.js')).default); app.use('/api/webhooks/w/:token', createWorkspaceWebhooksRouter({ verifyOwner: async () => ({ verified: false }), resolveOrder: async () => ({ kind: 'NOT_FOUND' }) }));
app.use('/api/workspace', (await imp('../routes/workspace.js')).default); app.use('/api/store-setup', (await imp('../routes/storeSetup.js')).default); app.use('/api/meta', (await imp('../routes/meta.js')).default);
app.use('/api/ai-media-buyer', (await imp('../routes/aiMediaBuyer.js')).default); app.use('/api/platform', (await imp('../routes/platform.js')).default); app.use('/api/products', (await imp('../routes/products.js')).default); app.use(errorHandler);
const server = http.createServer(app); await new Promise((r) => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`;
const jar = () => ({ cookie: '' });
async function call(who, method, path, body, headers = {}) { const r = await fetch(base + path, { method, redirect: 'manual', headers: { 'content-type': 'application/json', ...(who?.cookie ? { cookie: who.cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (who && sc && /^token=/.test(sc)) who.cookie = sc.split(';')[0]; const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* */ } return { status: r.status, body: json, text, headers: r.headers }; }
const PW = 'Passw0rd-journey1'; const createdSchemas = [];

async function journey(tag, email, company, metaCode, owner) {
  const J = jar(); const log = {};
  const inv = await PLAT.inviteCreate({ plan: 'FREE', note: `journey ${tag}` });
  const noInv = await call(null, 'POST', '/api/auth/register', { name: `Owner ${tag}`, email, password: PW, confirmPassword: PW, date_of_birth: '1990-01-01', companyName: company });
  ok(`${tag}.1 sign-up without an invitation is refused (closed trial)`, noInv.status === 403 && noInv.body.error === 'INVITE_REQUIRED');
  const before = (await PLAT.outboxList(null, 1))[0]?.id || 0;
  const reg = await call(null, 'POST', '/api/auth/register', { name: `Owner ${tag}`, email, password: PW, confirmPassword: PW, date_of_birth: '1990-01-01', companyName: company, inviteCode: inv.code });
  const mail = (await PLAT.outboxList(email, 1))[0]; const tok = mail && mail.id > before && /token=([a-f0-9]{64})/.exec(mail.body)?.[1];
  ok(`${tag}.2 with the invitation: "check your e-mail", nothing created yet, a one-time link mailed`, reg.status === 202 && !!tok && (await PLAT.findWorkspaceIdByEmail(email)) === null);
  const ver = await call(J, 'POST', '/api/auth/verify-email', { token: tok }); const ws = await PLAT.getWorkspace(ver.body.workspace.id); createdSchemas.push(ws.schema); log.ws = ws;
  ok(`${tag}.3 the link opens his own empty workspace and signs him in; the invitation is spent`, ver.status === 200 && ver.body.owner && (await PLAT.inviteList()).find((i) => i.id === inv.id).status === 'USED');
  const ov0 = (await call(J, 'GET', '/api/workspace/overview')).body; ok(`${tag}.4 the wizard starts empty: nothing connected, 0 products, 0 orders, automation off`, ov0.counts.products === 0 && ov0.counts.orders === 0 && !ov0.ready && ov0.connections.meta.state === 'NOT_CONNECTED' && ws.features.automation !== true);
  // Easy Orders store + webhook order
  const store = await call(J, 'POST', '/api/store-setup', { name: `متجر ${tag}`, apiKey: `${tag}-EO-API-KEY-1234567890`, orderWebhookSecret: `${tag}-ORDER-SECRET`, statusWebhookSecret: `${tag}-STATUS-SECRET` });
  await call(J, 'GET', '/api/auth/me'); const url = (await call(J, 'GET', '/api/workspace/webhooks')).body.stores[0].url.replace(/^https?:\/\/[^/]+/, '');
  const wh = await call(null, 'POST', url, { id: `ord-${tag}-1`, cart_items: [{ id: 'c1', product: { id: 'p', name: 'x' }, quantity: 1, price: 10 }], cost: 10, total_cost: 10, status: 'pending', created_at: new Date().toISOString(), phone: '01000000000', name: 'T', government: 'Cairo' }, { secret: `${tag}-ORDER-SECRET` });
  ok(`${tag}.5 he connects his Easy Orders store and his first order arrives on HIS webhook`, store.status === 201 && wh.status === 200 && (await CTX.runInWorkspace(ws, () => prisma.easyOrdersOrder.count())) === 1);
  // Meta OAuth (simulated), ad account selection
  const raw = (path, extra = '') => fetch(base + path, { redirect: 'manual', headers: { cookie: [J.cookie, extra].filter(Boolean).join('; ') } });
  const conn = await raw('/api/meta/connect'); const state = /meta_oauth_state=([^;]+)/.exec((conn.headers.getSetCookie?.() || []).join(';'))?.[1];
  const cb = await raw(`/api/meta/callback?code=${metaCode}&state=${state}`, `meta_oauth_state=${state}`);
  ok(`${tag}.6 Meta login through the platform app (read-only scopes) connects HIS Meta user`, conn.status === 302 && /ads_read/.test(decodeURIComponent(conn.headers.get('location') || '')) && !/ads_management/.test(decodeURIComponent(conn.headers.get('location') || '')) && cb.status === 302 && /meta=connected/.test(cb.headers.get('location') || ''));
  const accts = (await call(J, 'GET', '/api/meta/ad-accounts')).body; ok(`${tag}.7 he sees only HIS ad account`, accts.adAccounts?.length === 1 && accts.adAccounts[0].id === ACCOUNTS[metaCode].id, JSON.stringify(accts).slice(0, 160));
  const sel = await call(J, 'POST', '/api/meta/select-ad-account', { adAccountId: ACCOUNTS[metaCode].id, adAccountName: ACCOUNTS[metaCode].name }); ok(`${tag}.8 he selects it (plan limit: 1 account)`, sel.status === 200);
  // a REAL sync cycle against the simulated Meta, inside his workspace
  const sync = await CTX.runInWorkspace(ws, () => SS.runSnapshotSync({ trigger: 'MANUAL' })); log.sync = sync;
  ok(`${tag}.9 a real sync cycle runs for his workspace and stores HIS campaigns`, !sync.skipped && !sync.error && (await CTX.runInWorkspace(ws, () => prisma.metaPerformanceSnapshot.count({ where: { level: 'campaign' } }))) === ACCOUNTS[metaCode].campaigns.length, JSON.stringify(sync).slice(0, 200));
  return { J, ws, log };
}

try {
  await PLAT.ensurePlatformSchema();
  const OWN = jar(); const ownerLogin = await call(OWN, 'POST', '/api/auth/login', { email: 'test-owner@example.invalid', password: 'Test-Owner-Only-2026!' }); ok('0. the platform owner (existing account) still logs in exactly as before', ownerLogin.status === 200 && ownerLogin.body.workspace?.platformAdmin === true);
  console.log('\nCustomer A'); const A = await journey('A', 'a@journey.test', 'Shop A', 'codeA', OWN);
  console.log('\nCustomer B'); const B = await journey('B', 'b@journey.test', 'Store B', 'codeB', OWN);

  console.log('\nWhat each customer sees');
  const ovA = (await call(A.J, 'GET', '/api/ai-media-buyer/overview')).body, ovB = (await call(B.J, 'GET', '/api/ai-media-buyer/overview')).body;
  const txtA = JSON.stringify(ovA), txtB = JSON.stringify(ovB);
  ok('A\'s dashboard shows A\'s campaigns / spend and NOTHING of B', /A-Winner-Campaign|A Shop Account|act_A1001|650/.test(txtA) && !/B-Only-Campaign|B Store Account|act_B2002/.test(txtA), txtA.slice(0, 240));
  ok('B\'s dashboard shows B\'s campaigns and NOTHING of A', /B-Only-Campaign|B Store Account|act_B2002|200/.test(txtB) && !/A-Winner-Campaign|A Shop Account|act_A1001/.test(txtB), txtB.slice(0, 240));
  const ownerOv = JSON.stringify((await call(OWN, 'GET', '/api/ai-media-buyer/overview')).body); ok('the platform owner\'s dashboard shows NONE of the customers\' campaigns or accounts', !/A-Winner|B-Only|act_A1001|act_B2002/.test(ownerOv));
  const snapsA = await CTX.runInWorkspace(A.ws, () => prisma.metaPerformanceSnapshot.findMany({ select: { campaign_id: true, ad_account_id: true, spend: true } })), snapsB = await CTX.runInWorkspace(B.ws, () => prisma.metaPerformanceSnapshot.findMany({ select: { campaign_id: true, ad_account_id: true } }));
  const snapsO = await basePrisma.metaPerformanceSnapshot.count({ where: { campaign_id: { in: ['cA1', 'cA2', 'cB1'] } } });
  ok('the stored snapshots are separated by schema: A has only cA*, B only cB*, the owner database has none of them', snapsA.every((r) => /^cA/.test(r.campaign_id) && r.ad_account_id === 'act_A1001') && snapsB.every((r) => /^cB/.test(r.campaign_id) && r.ad_account_id === 'act_B2002') && snapsA.length === 2 && snapsB.length === 1 && snapsO === 0);
  const tokA = await CTX.runInWorkspace(A.ws, async () => (await prisma.metaConnection.findUnique({ where: { id: 'default' } })).access_token_enc), tokB = await CTX.runInWorkspace(B.ws, async () => (await prisma.metaConnection.findUnique({ where: { id: 'default' } })).access_token_enc);
  ok('each customer\'s Meta token is encrypted, different, and stored only in his own schema', tokA !== tokB && !tokA.includes('LONG-') && !tokB.includes('LONG-'));
  ok('A cannot see B\'s products / orders and vice versa', (await CTX.runInWorkspace(A.ws, () => prisma.easyOrdersOrder.findMany({ select: { order_id: true } }))).map((o) => o.order_id).join() === 'ord-A-1' && (await CTX.runInWorkspace(B.ws, () => prisma.easyOrdersOrder.findMany({ select: { order_id: true } }))).map((o) => o.order_id).join() === 'ord-B-1');
  console.log('\nSafety during the whole journey');
  ok('NOT A SINGLE write (POST/PUT/DELETE) reached Meta — only GET reads', graphLog.length > 10 && graphLog.every((g) => g.method === 'GET'), `${graphLog.filter((g) => g.method !== 'GET').length} writes`);
  ok('Meta writes stay locked and automation stays off for both customers', (await call(A.J, 'GET', '/api/workspace/overview')).body.workspace && CTX.runInWorkspace(A.ws, () => true) && (await import(pathToFileURL(join(__dirname, '../services/amb/operatorStore.js')).href)).metaWritesLocked() === true && CTX.runInWorkspace(A.ws, () => (PLAT.featureOn(A.ws, 'automation') === false && PLAT.featureOn(A.ws, 'metaWrites') === false)));
  const wsList = (await call(OWN, 'GET', '/api/platform/workspaces')).body.workspaces; const wa = wsList.find((w) => w.name === 'Shop A');
  ok('the platform admin sees both customers with counts and states only (orders, Meta connected) — no campaign names, no tokens, no keys', wa && wa.orders === 1 && wa.services.metaConnected === true && !/A-Winner|LONG-|A-EO-API-KEY|ORDER-SECRET/.test(JSON.stringify(wsList)));
  const apiB = (await call(A.J, 'GET', '/api/meta/status')).body; ok('A\'s Meta status names A\'s Meta user only', apiB.connected && apiB.metaUserName === 'Meta codeA');
} catch (e) { fail++; console.log('  ✗ crashed —', e.stack?.split('\n').slice(0, 3).join(' | ')); }
finally {
  server.close(); mock.close(); await CL.disconnectAllTenants().catch(() => {});
  for (const s of createdSchemas) await basePrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${s}" CASCADE`).catch(() => {});
  await basePrisma.$executeRawUnsafe('DROP SCHEMA IF EXISTS platform CASCADE').catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
