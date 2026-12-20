// 📣 AI Social Media — Page-publishing connection (own OAuth, own encrypted storage, read-only checks, gentle on Meta).
// LOCAL Meta mock (loopback) + the isolated test database. Nothing real is contacted or published.
//   node src/scripts/runIsolatedSuites.mjs socialPublishingTest
import './_testGuard.js';
import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 400) : ''}`); } };
const rejects = async (fn, pred = () => true) => { try { await fn(); return false; } catch (e) { return pred(e); } };

// ---- a tiny Graph mock
const SYS_TOKEN = 'SYS_TOKEN_PLAIN_' + crypto.randomBytes(8).toString('hex');
const PAGE_TOKEN = (id) => `PAGE_TOKEN_PLAIN_${id}_` + 'x'.repeat(12);
const reqs = []; const behave = { throttleOnPage: null, usageHeader: null, tokenExpires: 0, oauthUsage: null };
const PAGES = { 111: { name: 'صفحة أ', tasks: ['CREATE_CONTENT', 'MANAGE'], can_post: true }, 222: { name: 'صفحة ب', tasks: ['CREATE_CONTENT'], can_post: true }, 333: { name: 'صفحة ج', tasks: ['ANALYZE'], can_post: false } };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const auth = req.headers.authorization || '';
  reqs.push({ method: req.method, path: u.pathname, auth, urlHasToken: /TOKEN_PLAIN|access_token=/.test(req.url) && !/oauth\/access_token|debug_token/.test(u.pathname) });
  const send = (o, code = 200, h = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...(behave.oauthUsage && /debug_token$/.test(u.pathname) ? { 'x-app-usage': behave.oauthUsage } : {}), ...h }); res.end(JSON.stringify(o)); };
  const p = u.pathname.replace(/^\/v21\.0/, '') || '/';
  if (p === '/oauth/access_token') return send(u.searchParams.get('code') === 'GOODCODE' ? { access_token: SYS_TOKEN, token_type: 'bearer' } : { error: { message: 'bad code', code: 100, type: 'OAuthException' } }, u.searchParams.get('code') === 'GOODCODE' ? 200 : 400);
  if (p === '/debug_token') return send({ data: { type: 'SYSTEM_USER', is_valid: true, expires_at: behave.tokenExpires, scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'], granular_scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'].map((scope) => ({ scope, target_ids: ['111', '222', '333'] })), user_id: '999', app_id: '1' } });
  if (p === '/me') return send({ id: '999', name: 'System User' });
  if (p === '/me/accounts') return send({ data: Object.entries(PAGES).map(([id, v]) => ({ id, category: 'Shopping', is_published: true, access_token: PAGE_TOKEN(id), ...v })) });
  if (p === '/') { const o = {}; for (const id of (u.searchParams.get('ids') || '').split(',')) if (PAGES[id]) o[id] = { id, category: 'Shopping', is_published: true, access_token: PAGE_TOKEN(id), ...PAGES[id] }; return send(o); }
  const m = p.match(/^\/(\d+)\/(published_posts|video_reels|stories)$/);
  if (m) {
    if (behave.throttleOnPage === m[1]) return send({ error: { message: 'Application request limit reached', code: 4, type: 'OAuthException' } }, 400);
    return send({ data: [] }, 200, behave.usageHeader ? { 'x-app-usage': behave.usageHeader } : {});
  }
  send({ error: { message: 'unknown ' + p, code: 100 } }, 404);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
process.env.META_GRAPH_MOCK = '1'; process.env.META_GRAPH_MOCK_URL = `http://127.0.0.1:${server.address().port}`;
process.env.META_APP_ID = '1'; process.env.META_APP_SECRET = 'APP_SECRET_PLAIN_' + 'y'.repeat(16); process.env.SOCIAL_GRAPH_MIN_GAP_MS = '0'; process.env.META_SOCIAL_REDIRECT_URI = 'http://localhost:4000/api/social/callback';
process.env.META_TOKEN_ENCRYPTION_KEY = process.env.META_TOKEN_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');

const { prisma } = await imp('../prisma.js');
const C = await imp('../services/social/socialCrypto.js');
const G = await imp('../services/social/socialGraph.js');
const A = await imp('../services/social/socialAuth.js');
const MC = await imp('../services/metaCrypto.js');
const metaRow = async () => JSON.stringify(await prisma.metaConnection.findUnique({ where: { id: 'default' } }));
const rawRow = async () => (await prisma.settings.findUnique({ where: { id: 'social-publishing' } }))?.data || '';
const gets = () => reqs.filter((r) => r.path !== '/oauth/access_token');

try {
  await prisma.settings.deleteMany({ where: { id: 'social-publishing' } });
  const adsBefore = await metaRow();

  console.log('1. Encryption is separate from the ads token');
  const enc = C.encryptSocial('hello-token');
  ok('round trip works and the ciphertext is not the plain text', C.decryptSocial(enc) === 'hello-token' && !enc.includes('hello-token'));
  ok('two encryptions of the same value differ (random IV)', C.encryptSocial('hello-token') !== enc);
  ok('the ads decrypt() cannot open a social ciphertext', await rejects(() => MC.decrypt(enc.replace(/^sp1:/, ''))));
  ok('the social decrypt cannot open an ads ciphertext', await rejects(() => C.decryptSocial(MC.encrypt('ads-token'))));
  ok('a tampered ciphertext is refused', await rejects(() => C.decryptSocial(enc.slice(0, -4) + 'AAAA')));

  console.log('2. The Facebook dialog uses ONLY the new configuration');
  const uUser = new URL(A.buildDialogUrl({ appId: '1', configId: A.getConfigId(), redirectUri: 'http://localhost:4000/api/social/callback', state: 's1', mode: 'user' }));
  ok('alternative classic-login URL: the three Page scopes, no config_id, no system-user override', uUser.searchParams.get('scope') === 'pages_show_list,pages_read_engagement,pages_manage_posts' && !uUser.searchParams.has('config_id') && !uUser.searchParams.has('override_default_response_type') && uUser.searchParams.get('response_type') === 'code');
  const url = new URL(A.buildDialogUrl({ appId: '1', configId: A.getConfigId(), redirectUri: 'http://localhost:4000/api/social/callback', state: 's1' }));
  ok('config_id is the Page Publishing configuration', url.searchParams.get('config_id') === '1482368757316564' && A.DEFAULT_CONFIG_ID === '1482368757316564');
  ok('asks for a code (override_default_response_type) and sends our own state', url.searchParams.get('response_type') === 'code' && url.searchParams.get('override_default_response_type') === 'true' && url.searchParams.get('state') === 's1');
  ok('no ad scopes are requested (permissions come from the configuration)', !url.searchParams.has('scope'));
  ok('the callback is the social one, not the ads callback', /\/api\/social\/callback$/.test(url.searchParams.get('redirect_uri')) && !/\/api\/meta\//.test(url.toString()));

  console.log('3. Connect: state is single use, wrong state is refused');
  const st = await A.startConnect({ userId: 7, redirectUri: process.env.META_SOCIAL_REDIRECT_URI });
  ok('startConnect returns a Facebook URL carrying the state', st.url.startsWith('https://www.facebook.com/') && st.url.includes(st.state));
  ok('a callback with a different cookie state is refused', await rejects(() => A.completeConnect({ code: 'GOODCODE', state: st.state, cookieState: 'other', userId: 7, redirectUri: process.env.META_SOCIAL_REDIRECT_URI }), (e) => e.status === 400));
  ok('a callback from another user is refused', await rejects(() => A.completeConnect({ code: 'GOODCODE', state: st.state, cookieState: st.state, userId: 8, redirectUri: process.env.META_SOCIAL_REDIRECT_URI }), (e) => e.status === 400));
  G._resetForTests();
  const done = await A.completeConnect({ code: 'GOODCODE', state: st.state, cookieState: st.state, userId: 7, redirectUri: process.env.META_SOCIAL_REDIRECT_URI });
  ok('a valid callback connects and finds all 3 Pages with no missing permission', done.pages === 3 && done.missingScopes.length === 0, JSON.stringify(done));
  ok('the same state cannot be used twice', await rejects(() => A.completeConnect({ code: 'GOODCODE', state: st.state, cookieState: st.state, userId: 7, redirectUri: process.env.META_SOCIAL_REDIRECT_URI }), (e) => e.status === 400));
  ok('a bad code is refused with Meta\'s message', await (async () => { const s2 = await A.startConnect({ userId: 7, redirectUri: process.env.META_SOCIAL_REDIRECT_URI }); return rejects(() => A.completeConnect({ code: 'NOPE', state: s2.state, cookieState: s2.state, userId: 7, redirectUri: process.env.META_SOCIAL_REDIRECT_URI }), (e) => /bad code/.test(e.message)); })());

  console.log('3b. Connect under HIGH app usage: token saved at once, Page list deferred, gentle retry, real limits respected');
  behave.oauthUsage = JSON.stringify({ call_count: 90, total_cputime: 5, total_time: 5 }); G._resetForTests(); reqs.length = 0;
  const stB = await A.startConnect({ userId: 7, redirectUri: process.env.META_SOCIAL_REDIRECT_URI });
  const doneB = await A.completeConnect({ code: 'GOODCODE', state: stB.state, cookieState: stB.state, userId: 7, redirectUri: process.env.META_SOCIAL_REDIRECT_URI });
  const rawB = await rawRow(); const stat = await A.getStatus();
  ok('under 90 % app usage the OAuth steps still ran and the connection was saved (pending Page list)', doneB.pending === true && stat.connected === true && stat.connection.pagesPending === true && stat.connection.tokenLast4.length === 4, JSON.stringify(doneB));
  ok('the new token is stored ENCRYPTED (nothing plain in the row)', rawB.includes('sp1:') && !rawB.includes(SYS_TOKEN));
  ok('no Page-list request was sent to Meta while usage was high', !reqs.some((r) => r.path === '/' || r.path === '/me'), JSON.stringify(reqs.map((r) => r.path)));
  behave.oauthUsage = null;
  ok('the automatic retry is not due before 15 minutes, and is due after', (await A.pagesRetryDue()) === false && (await A.pagesRetryDue(Date.now() + 16 * 60_000)) === true);
  G._resetForTests(); reqs.length = 0; const rf = await A.refreshPages({ auto: true });
  ok('once Meta is calm the Page list is read and the pending flag clears', rf.pending === false && rf.pages === 3 && (await A.getStatus()).connection.pagesPending === false, JSON.stringify(rf));
  behave.usageHeader = JSON.stringify({ call_count: 88, total_cputime: 5, total_time: 5 }); await G.sgGet('/111/published_posts', {}, 't'); behave.usageHeader = null; reqs.length = 0;
  const rd = await A.refreshPages({ auto: false });
  ok('refreshPages while Meta is under pressure DEFERS (no request sent) instead of forcing it', rd.pending === true && reqs.length === 0 && (await A.getStatus()).connection.pagesPending === true);
  G._resetForTests(); await A.refreshPages({ auto: false });
  ok('the pending state ends after a calm refresh and all Pages are back', (await A.getStatus()).connection.pagesPending === false && (await A.getStatus()).pages.length === 3);
  console.log('4. Storage: encrypted, separate, nothing leaks');
  const raw = await rawRow();
  ok('no plain token or app secret is in the stored row', !raw.includes(SYS_TOKEN) && !raw.includes('PAGE_TOKEN_PLAIN') && !raw.includes(process.env.META_APP_SECRET));
  ok('the Page tokens are stored as social ciphertexts', (raw.match(/sp1:/g) || []).length >= 4);
  ok('the ads connection row is byte-for-byte unchanged', (await metaRow()) === adsBefore);
  ok('a Page token can be read back server-side (for the future publisher)', (await A.getPageToken('222')) === PAGE_TOKEN('222'));
  const status = await A.getStatus({ redirectUri: process.env.META_SOCIAL_REDIRECT_URI });
  const statusText = JSON.stringify(status);
  ok('the status shown to the browser has no token at all', !statusText.includes('PLAIN') && !statusText.includes('sp1:') && !/tokenEnc/.test(statusText));
  ok('status lists 3 Pages and the redirect URI to register at Meta', status.pages.length === 3 && status.redirectUri === process.env.META_SOCIAL_REDIRECT_URI && status.connection.neverExpires === true);

  console.log('5. What each Page can do — honest, never «verified» before a real test');
  const byName = Object.fromEntries(status.pages.map((p) => [p.name, p]));
  ok('a Page with CREATE_CONTENT is «ready, untested» for all 5 functions', ['post', 'photo', 'video', 'story', 'reel'].every((f) => byName['صفحة أ'].functions[f].status === 'READY_UNTESTED'));
  ok('a Page without CREATE_CONTENT is NO_ROLE', byName['صفحة ج'].capability === 'NO_ROLE' && byName['صفحة ج'].functions.post.status === 'NO_ROLE');
  ok('no function anywhere is reported as verified/OK before a real publish', !/VERIFIED|"OK"/.test(JSON.stringify(status.pages.map((p) => p.functions))));
  const capMissing = A.capabilities({ scopes: ['pages_show_list'], page: { tokenEnc: 'x', tasks: ['CREATE_CONTENT'], canPost: true } });
  ok('a missing permission → NEEDS_PERMISSION naming pages_manage_posts', capMissing.base === 'NEEDS_PERMISSION' && capMissing.missingScopes.includes('pages_manage_posts'));
  ok('a Page without a token → NO_PAGE_TOKEN', A.capabilities({ scopes: A.REQUIRED_SCOPES, page: { tokenEnc: null } }).base === 'NO_PAGE_TOKEN');

  console.log('6. Verification is read-only and gentle');
  reqs.length = 0; G._resetForTests();
  const q = await A.verifyPages({ deep: false });
  ok('quick check reads every Page that has a token (3)', q.checked === 3 && q.ok === 3, JSON.stringify(q));
  ok('only GET requests reached Meta (nothing was published)', reqs.every((r) => r.method === 'GET'));
  ok('tokens travel in the Authorization header, never in a URL (except debug_token input_token, which Meta requires there)', gets().every((r) => !r.urlHasToken) && gets().every((r) => r.auth.startsWith('Bearer ')));
  ok('quick = 1 token inspect + 1 Page read + 3 Page edges (≤ 6 calls)', gets().length <= 6, String(gets().length));
  reqs.length = 0; G._resetForTests();
  const dp = await A.verifyPages({ deep: true, pageId: '111' });
  ok('deep check of ONE Page also reads its Reels and Stories edges', dp.checked === 1 && reqs.some((r) => /\/111\/video_reels$/.test(r.path)) && reqs.some((r) => /\/111\/stories$/.test(r.path)));
  ok('the result is saved on the Page', (await A.getStatus()).pages.find((p) => p.id === '111').check?.deep === true);

  console.log('7. Meta pressure: stop, cool down, never push on');
  reqs.length = 0; G._resetForTests(); behave.throttleOnPage = '222';
  const t = await A.verifyPages({ deep: false });
  ok('a Meta limit error (code 4) stops the run and says why', !!t.stoppedBy && t.checked < 3, JSON.stringify(t));
  ok('the module is now cooling down', G.throttleState().coolingDown === true);
  const before = reqs.length;
  ok('the next call is refused locally without touching Meta', (await rejects(() => G.sgGet('/anything', {}, 't'), (e) => e.throttled === true)) && reqs.length === before);
  behave.throttleOnPage = null; G._resetForTests();
  behave.usageHeader = JSON.stringify({ call_count: 82, total_cputime: 5, total_time: 5 }); reqs.length = 0;
  await G.sgGet('/111/published_posts', {}, 't');
  ok('a usage reading of 82 % starts a cool-down before Meta complains', G.throttleState().coolingDown === true);
  ok('a usage-based cool-down does NOT block the one-time connect calls', await G.duringConnect(async () => { const r = await G.sgGet('/111/published_posts', {}, 't'); return !!r; }) && (await rejects(() => G.sgGet('/anything', {}, 't'), (e) => e.throttled === true)));
  G._resetForTests(); behave.usageHeader = null; behave.throttleOnPage = '222'; await rejects(() => A.verifyPages({ deep: false }));
  ok('a real Meta throttle (error code) still blocks even the connect calls', G.throttleState().coolingDown === true && await rejects(() => G.duringConnect(() => G.sgGet('/anything', {}, 't')), (e) => e.throttled === true)); behave.throttleOnPage = null;
  behave.usageHeader = null; G._resetForTests();
  ok('the call budget per run is enforced', await (async () => { G.startRun(); let n = 0; try { for (let i = 0; i < 200; i += 1) { await G.sgGet('/111/published_posts', {}, 't'); n += 1; } } catch (e) { return e.throttled && n === G.DEFAULTS.callBudget; } return false; })());
  ok('usagePct reads x-app-usage and x-page-usage', G.usagePct('{"call_count":10,"total_time":55}', '{"total_cputime":71}') === 71);
  ok('the ads quota guard defers a check when an ad account is hot', A.adsQuotaHot({ act_1: { pct: 90 } }) === true && A.adsQuotaHot({ act_1: { pct: 20 } }) === false);
  G._resetForTests();

  console.log('8. Disconnect touches only the publishing connection');
  await A.disconnect();
  const s3 = await A.getStatus();
  ok('status is disconnected, no Pages kept, nothing to publish with', s3.connected === false && s3.pages.length === 0);
  ok('the stored row holds no token any more', !/sp1:/.test(await rawRow()));
  ok('the ads connection is still byte-for-byte unchanged', (await metaRow()) === adsBefore);
  ok('a check without a connection is refused politely', await rejects(() => A.verifyPages({}), (e) => e.status === 400));
} catch (e) { fail++; console.log('  ✗ crashed:', e.stack || e.message); }
finally { await prisma.settings.deleteMany({ where: { id: 'social-publishing' } }).catch(() => {}); server.close(); await prisma.$disconnect().catch(() => {}); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
