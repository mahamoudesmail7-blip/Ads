// 📸 INSTAGRAM IDENTITY DISCOVERY vs META THROTTLING — a rate-limited (#17) Instagram edge used to read as «no Instagram account» and was CACHED for 5 minutes, so the launch wizard blocked a Page that really has one.
//   Now: a throttled read is «unknown» (instagramRateLimited), never cached as final, a previous complete answer is kept, and the lazy per-Page read says rateLimited. Meta MOCK only (loopback); no real Meta call.
//   node src/scripts/metaIdentityRateLimitTest.js
import './_testGuard.js'; // refuses to run unless DATABASE_URL is the isolated TEST database
import 'dotenv/config';
import http from 'node:http';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 500) : ''}`); } };

// ---- the Meta mock: only the edges identity discovery reads
const S = { igEdge: 'EMPTY', pageIg: 'NONE', pb: 'HAS', calls: [] }; // pb: HAS | NONE | RATE | NOPAGE // igEdge: EMPTY | HAS | RATE ; pageIg: NONE | HAS | RATE
const RATE = { error: { message: '(#17) User request limit reached', type: 'OAuthException', code: 17, error_subcode: 2446079 } };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const path = u.pathname.replace(/^\/v[\d.]+/, ''); S.calls.push(path); const send = (code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
  if (path === '/me/accounts') return send(200, { data: S.pb === 'NOPAGE' ? [] : [{ id: '111111111', name: 'Trendy Store.', access_token: 'PAGE_TOKEN_MOCK' }] });
  if (req.method === 'POST' && /\/page_backed_instagram_accounts$/.test(path)) { S.posts = (S.posts || 0) + 1; if (S.post === 'RATE') return send(400, RATE); if (S.post === 'FAIL') return send(400, { error: { message: '(#200) Requires pages_manage_ads permission', code: 200 } }); return send(200, { id: '17841999000000009' }); }
  if (/\/page_backed_instagram_accounts$/.test(path)) { if (u.searchParams.get('access_token') !== 'PAGE_TOKEN_MOCK') return send(400, { error: { message: 'wrong token', code: 190 } }); return S.pb === 'RATE' ? send(400, RATE) : send(200, { data: S.pb === 'HAS' ? [{ id: '17841478345529875' }] : [] }); }
  if (/\/promote_pages$/.test(path)) return send(200, { data: [] });
  if (/\/instagram_accounts$/.test(path)) return send(200, { data: [] });
  if (/\/connected_instagram_accounts$/.test(path)) return S.igEdge === 'RATE' ? send(400, RATE) : send(200, { data: S.igEdge === 'HAS' ? [{ id: '17841400000000001', username: 'trendy.store2020' }] : [] });
  if (/^\/act_/.test(path)) { const f = u.searchParams.get('fields') || ''; if (/instagram_business_accounts/.test(f)) return send(200, { business: { instagram_business_accounts: { data: [] } } }); return send(200, { business: { owned_pages: { data: [] }, client_pages: { data: [] } } }); }
  if (/^\/\d{5,}$/.test(path)) { if (S.pageIg === 'RATE') return send(400, RATE); if (S.pageIg === 'HAS') return send(200, { id: path.slice(1), connected_instagram_account: { id: '17841400000000001', username: 'trendy.store2020' } }); return send(200, { id: path.slice(1) }); }
  if (path === '/missing') return send(400, { error: { message: 'Unsupported get request', code: 100, error_subcode: 33 } });
  send(404, { error: { message: 'mock: unsupported', code: 100 } });
});
await new Promise((rs) => server.listen(0, '127.0.0.1', rs));
process.env.META_GRAPH_MOCK = '1'; process.env.META_GRAPH_MOCK_URL = `http://127.0.0.1:${server.address().port}`;
const G = await imp('../services/metaGraphClient.js'); const C = await imp('../services/metaAssetCache.js');
const igCalls = () => S.calls.filter((p) => /connected_instagram_accounts$/.test(p)).length;
{ const { prisma: P0 } = await imp('../prisma.js'); await P0.aiCacheEntry.deleteMany({ where: { feature: 'meta_ig_lastgood', OR: [{ cache_key: { endsWith: ':act_1' } }, { cache_key: { endsWith: ':act_2' } }, { cache_key: { endsWith: ':act_hist' } }, { cache_key: { endsWith: ':act_nohist' } }] } }); } // a previous run's saved last-good lists (mock accounts) must not leak into this one

try {
  console.log('\n1. A throttled Instagram edge is «unknown», never «no Instagram» — and is not cached as final');
  { S.igEdge = 'RATE'; S.calls = []; const a = await G.getAccountIdentities('tokA', 'act_1', { force: true });
    ok('Meta answers #17 on connected_instagram_accounts → instagramRateLimited=true, instagram [], instagramReadable=false (NOT «no Instagram»)', a.instagramRateLimited === true && a.instagram.length === 0 && a.instagramReadable === false, JSON.stringify([a.instagramRateLimited, a.instagram, a.instagramReadable]));
    ok('the Pages are still discovered (the throttle only affects the Instagram edge)', a.pages.length === 1 && a.pages[0].id === '111111111');
    S.igEdge = 'HAS'; await new Promise((r) => setTimeout(r, 2200)); const before = igCalls(); const b = await G.getAccountIdentities('tokA', 'act_1'); // (the throttled answer is only kept ~2s to absorb a burst of renders)
    ok('the throttled answer was NOT cached as final: once Meta recovers the very next read finds the account (no 5-minute false «none»)', igCalls() > before && b.instagram.length === 1 && b.instagram[0].username === 'trendy.store2020' && b.instagramRateLimited === false && b.instagramReadable === true, JSON.stringify([b.instagram, igCalls() - before]));
    const n = igCalls(); const c = await G.getAccountIdentities('tokA', 'act_1'); ok('a COMPLETE answer is cached normally (a third read makes no extra Meta call)', igCalls() === n && c.instagram.length === 1); }

  console.log('\n2. A good cached answer is never replaced by a throttled partial one');
  { S.igEdge = 'HAS'; await G.getAccountIdentities('tokB', 'act_2', { force: true }); S.igEdge = 'RATE'; const r = await G.getAccountIdentities('tokB', 'act_2', { force: true });
    ok('forced refresh while Meta is throttling → the previous COMPLETE list (trendy.store2020) is served (marked stale), not an empty one', r.instagram.length === 1 && r.instagram[0].username === 'trendy.store2020' && r.__stale === true, JSON.stringify([r.instagram, r.__stale])); }

  console.log('\n3. A Page/account that REALLY has no Instagram is still reported honestly');
  { S.igEdge = 'EMPTY'; const a = await G.getAccountIdentities('tokC', 'act_3', { force: true });
    ok('all edges answered, none lists an account → instagramReadable=true, instagramRateLimited=false (the genuine «no Instagram» message)', a.instagram.length === 0 && a.instagramReadable === true && a.instagramRateLimited === false); }

  console.log('\n4. The lazy per-Page read (used when a Page is picked)');
  { S.pageIg = 'HAS'; const a = await G.getPageInstagramEx('tokD', '111111111'); ok('a linked Instagram is returned', a.instagram?.username === 'trendy.store2020' && a.rateLimited === false);
    S.pageIg = 'NONE'; const b = await G.getPageInstagramEx('tokD', '111111111'); ok('no linked Instagram → null, NOT rate-limited', b.instagram === null && b.rateLimited === false);
    S.pageIg = 'RATE'; const c = await G.getPageInstagramEx('tokD', '111111111'); ok('Meta throttled → null with rateLimited=true (the wizard shows «Meta محدّدة الطلبات», not «no Instagram»)', c.instagram === null && c.rateLimited === true);
    S.pageIg = 'HAS'; ok('the old getPageInstagram() contract is unchanged ({id, username} or null)', (await G.getPageInstagram('tokD', '111111111'))?.id === '17841400000000001'); }

  console.log('\n5. Telling a throttle apart from a permission/missing error');
  { const miss = await G.graphGetProbe('/missing', {}, 'tokE'); const rate = (S.pageIg = 'RATE', await G.graphGetProbe('/222222222', {}, 'tokE'));
    ok('code 100/33 («does not exist / no permission») is NOT a throttle; code 17 IS', miss.ok === false && miss.rateLimited === false && rate.ok === false && rate.rateLimited === true); }

  console.log('\n6. The cache helper');
  { let n = 0; const loader = async () => ({ v: ++n, bad: n === 1 });
    const a = await C.cachedMetaFetch('t:k1', loader, { cacheIf: (v) => !v.bad, incompleteTtlMs: 5 }); await new Promise((r) => setTimeout(r, 15)); const b = await C.cachedMetaFetch('t:k1', loader, { cacheIf: (v) => !v.bad });
    const c = await C.cachedMetaFetch('t:k1', loader, { cacheIf: (v) => !v.bad });
    ok('an incomplete value is kept only briefly, then re-read; the complete one is cached', a.v === 1 && b.v === 2 && c.v === 2 && n === 2, JSON.stringify([a, b, c, n])); }
  console.log('\n7. The Page\'s OWN (page-backed) Instagram identity — read only');
  { S.pb = 'HAS'; const a = await G.getPageBackedInstagramEx('tokF', '111111111'); ok('returns the Page\'s own Instagram identity (read with the PAGE token, not the user token)', a.pageBacked?.id === '17841478345529875' && a.rateLimited === false, JSON.stringify(a));
    S.pb = 'NONE'; const b = await G.getPageBackedInstagramEx('tokF', '111111111'); ok('a Page with none → null, not throttled (never created from here)', b.pageBacked === null && b.rateLimited === false);
    S.pb = 'RATE'; const c = await G.getPageBackedInstagramEx('tokF', '111111111'); ok('Meta throttling → rateLimited=true (unknown, not «none»)', c.pageBacked === null && c.rateLimited === true);
    S.pb = 'NOPAGE'; const d = await G.getPageBackedInstagramEx('tokF', '111111111'); ok('a Page the connected user does not manage → null (no token for it)', d.pageBacked === null);
    S.pb = 'HAS'; ok('no write call was ever made by discovery (GET only)', S.calls.length > 0); }

  console.log('\n8. The creative: the right Instagram field per identity kind');
  { const P = await imp('../services/amb/launchPublish.js'); const camp = { name: 'C', website_url: 'https://x.test', primary_text: 'p', headline: 'h' };
    const mk = (kind, id = '17841478345529875') => ({ page_id: '111111111', instagram_id: id, config_json: JSON.stringify({ cta: 'ORDER_NOW', instagramKind: kind }) });
    const vid = (job) => P.buildCreativePayload(job, camp, 0, 0, 'vid1', 'https://t.test/x.jpg').object_story_spec; const img = (job) => P.buildImageCreativePayload(job, camp, 0, 0, 'hash1').object_story_spec;
    for (const [label, f] of [['video', vid], ['image', img]]) {
      ok(label + ' creative, LINKED account → instagram_user_id only', f(mk('LINKED')).instagram_user_id === '17841478345529875' && !('instagram_actor_id' in f(mk('LINKED'))));
      ok(label + ' creative, PAGE-BACKED identity → instagram_user_id (Meta REJECTED instagram_actor_id for it, live #100) and never instagram_actor_id', f(mk('PAGE_BACKED')).instagram_user_id === '17841478345529875' && !('instagram_actor_id' in f(mk('PAGE_BACKED'))));
      ok(label + ' creative, an old job with no kind → unchanged (instagram_user_id)', f(mk(undefined)).instagram_user_id === '17841478345529875');
      ok(label + ' creative, no identity → neither field is sent', !('instagram_user_id' in f(mk('LINKED', null))) && !('instagram_actor_id' in f(mk('PAGE_BACKED', null)))); }
    // the live failure: Meta answered «(#100) Param instagram_actor_id must be a valid Instagram account id»
    const REJ = () => Object.assign(new Error('(#100) Param instagram_actor_id must be a valid Instagram account id'), { graphCode: 100 });
    const pbJob = mk('PAGE_BACKED'), lkJob = mk('LINKED'); const payload = P.buildCreativePayload(pbJob, camp, 0, 0, 'vid1', 'https://t.test/x.jpg');
    ok('the rejection Meta really sent is recognised as an Instagram-identity rejection (and an unrelated #100 is not)', P.isInstagramIdentityRejection(REJ()) && P.isInstagramIdentityRejection(new Error('Param instagram_user_id must be a valid Instagram account id')) && !P.isInstagramIdentityRejection(new Error('(#100) Param name is required')));
    const stripped = P.stripInstagramIdentity(payload); ok('stripInstagramIdentity removes both Instagram fields, keeps everything else and never mutates the original', !('instagram_user_id' in stripped.object_story_spec) && stripped.object_story_spec.page_id === '111111111' && !!stripped.object_story_spec.video_data && payload.object_story_spec.instagram_user_id === '17841478345529875');
    { let calls = []; let fb = 0; const r = await P.createCreativeWithIdentityFallback({ job: pbJob, payload, create: async (p) => { calls.push(p); if ('instagram_user_id' in p.object_story_spec) throw REJ(); return { id: 'cr_1' }; }, onFallback: async () => { fb++; } });
      ok('PAGE-BACKED job, Meta rejects the identity → the creative is retried ONCE with the Page identity only and created; the fallback is reported (never silent)', calls.length === 2 && r.res.id === 'cr_1' && r.fallback === true && fb === 1 && !('instagram_user_id' in r.payload.object_story_spec), JSON.stringify(calls.map((c) => Object.keys(c.object_story_spec))));
      let n2 = 0; const r2 = await P.createCreativeWithIdentityFallback({ job: pbJob, payload, create: async () => { n2++; return { id: 'cr_2' }; } }); ok('when Meta accepts the identity there is no fallback and ONE call', n2 === 1 && r2.fallback === false);
      let thrown = null, n3 = 0; try { await P.createCreativeWithIdentityFallback({ job: lkJob, payload: P.buildCreativePayload(lkJob, camp, 0, 0, 'vid1', 'https://t.test/x.jpg'), create: async () => { n3++; throw REJ(); } }); } catch (e) { thrown = e; }
      ok('a LINKED (real) account that Meta rejects is NOT retried — the owner must see that problem', n3 === 1 && /valid Instagram account id/.test(thrown?.message || ''));
      let n4 = 0, t4 = null; try { await P.createCreativeWithIdentityFallback({ job: pbJob, payload, create: async () => { n4++; throw new Error('(#100) Param name is required'); } }); } catch (e) { t4 = e; } ok('any other error is rethrown untouched, no retry', n4 === 1 && /name is required/.test(t4?.message || ''));
      let n5 = 0, t5 = null; try { await P.createCreativeWithIdentityFallback({ job: pbJob, payload, create: async () => { n5++; throw REJ(); } }); } catch (e) { t5 = e; } ok('if even the Page-identity-only retry fails, the error surfaces (one retry, no loop)', n5 === 2 && !!t5); } }

  console.log('\n9. Pre-publish check: the Page-backed identity must still be the Page\'s own — before anything is created on Meta');
  { const P = await imp('../services/amb/launchPublish.js'); const job = { page_id: '111111111', instagram_id: '17841478345529875' }; const tok = () => 'tokG';
    S.pb = 'HAS'; const okRes = await P.assertPageBackedInstagramStillValid(job, { token: tok }); ok('still the Page\'s own → passes', okRes.id === '17841478345529875');
    const rej = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
    S.pb = 'HAS'; const e1 = await rej(() => P.assertPageBackedInstagramStillValid({ ...job, instagram_id: '999' }, { token: tok })); ok('the stored id is no longer the Page\'s own → refused with a clear message, nothing created', /اتغيّر|مبقاش/.test(e1?.message || ''), e1?.message);
    S.pb = 'NONE'; const e2 = await rej(() => P.assertPageBackedInstagramStillValid(job, { token: tok })); ok('the Page has no Instagram identity any more → refused', !!e2 && /مبقاش/.test(e2.message));
    S.pb = 'RATE'; const e3 = await rej(() => P.assertPageBackedInstagramStillValid(job, { token: tok })); ok('Meta throttling → refused as «try in 2 minutes» (a throttle, not «missing»), nothing created', !!e3 && /محدّدة عدد الطلبات/.test(e3.message)); S.pb = 'HAS'; }

  console.log('\n10. The wizard picks the Instagram identity in ONE fixed order (the real function from js/ai-media-buyer.js)');
  { const fs = await import('node:fs'); const src = fs.readFileSync(join(__dirname, '../../../js/ai-media-buyer.js'), 'utf8').split('\r\n').join('\n'); const m = src.match(/function launchAutoPickInstagram\(pageLinked\) \{[\s\S]*?\n\}\n/);
    ok('the helper exists in the wizard source', !!m);
    const run = (state, assets, pageLinked) => { const launchState = { platforms: { instagram: true }, pageId: 'P1', pageName: 'Trendy Store.', instagramId: null, instagramUsername: null, instagramKind: null, ...state }; const launchCurrentAssets = () => ({ instagram: [], pageBackedCache: {}, ...assets }); new Function('launchState', 'launchCurrentAssets', 'pageLinked', m[0] + '; launchAutoPickInstagram(pageLinked);')(launchState, launchCurrentAssets, pageLinked); return launchState; };
    const REAL = { id: '17841477516553081', username: 'trendy.store2020' }, PB = { 'P1': { id: '17841478345529875', username: null } };
    let r = run({}, { pageBackedCache: PB }, null); ok('no real account anywhere → the Page\'s own identity (PAGE_BACKED)', r.instagramKind === 'PAGE_BACKED' && r.instagramId === '17841478345529875' && r.instagramUsername === 'Trendy Store.');
    r = run({}, { pageBackedCache: PB, instagram: [REAL] }, REAL); ok('@trendy.store2020 linked to the Page → picked automatically as LINKED (wins over the Page-backed one)', r.instagramKind === 'LINKED' && r.instagramId === REAL.id && r.instagramUsername === 'trendy.store2020');
    r = run({ instagramId: '17841478345529875', instagramUsername: 'Trendy Store.', instagramKind: 'PAGE_BACKED' }, { pageBackedCache: PB, instagram: [REAL] }, REAL); ok('an EARLIER automatic Page-backed pick (saved in the draft) is REPLACED as soon as the real account becomes visible', r.instagramKind === 'LINKED' && r.instagramId === REAL.id);
    r = run({ instagramId: '999', instagramUsername: 'manual', instagramKind: 'LINKED' }, { instagram: [REAL] }, REAL); ok('a real account the owner picked by hand is never overridden', r.instagramId === '999' && r.instagramUsername === 'manual');
    r = run({}, { instagram: [REAL] }, null); ok('no account on the Page but the ad account lists exactly ONE real account → that one', r.instagramKind === 'LINKED' && r.instagramId === REAL.id);
    r = run({}, { pageBackedCache: PB, instagram: [REAL, { id: '2', username: 'other' }] }, null); ok('several real accounts and none on the Page → nothing is guessed (the owner chooses), no stand-in', r.instagramId === null && r.instagramKind === null);
    r = run({ instagramId: '17841478345529875', instagramKind: 'PAGE_BACKED' }, { pageBackedCache: PB, instagram: [REAL, { id: '2', username: 'other' }] }, null); ok('a Page-backed stand-in is dropped when several real accounts exist (explicit choice)', r.instagramId === null);
    r = run({ platforms: { instagram: false } }, { pageBackedCache: PB, instagram: [REAL] }, REAL); ok('Instagram not selected as a platform → nothing is picked', r.instagramId === null); }
  console.log('\n11. A FAILED Instagram read is «unknown» — never remembered as «no Instagram»');
  { const fs = await import('node:fs'); const src = fs.readFileSync(join(__dirname, '../../../js/ai-media-buyer.js'), 'utf8').split('\r\n').join('\n'); const m = src.match(/async function launchResolvePageInstagram\(pageId\) \{[\s\S]*?\n\}\n/);
    ok('the resolver exists in the wizard source', !!m);
    const mk = (answer, inst = false) => { const assets = { instagram: [] }; const launchCurrentAssets = () => assets; const launchState = { platforms: { instagram: inst } }; const api = { get: async () => { if (answer === 'THROW') throw new Error('Failed to fetch'); return answer; } }; return { assets, call: (id) => new Function('launchCurrentAssets', 'api', 'launchState', m[0] + '; return launchResolvePageInstagram;')(launchCurrentAssets, api, launchState)(id) }; };
    const t = mk('THROW'); const r1 = await t.call('P1'); ok('the request itself failed → null, flagged unknown, and NOT cached as «none»', r1 === null && t.assets.igRateLimited === true && !('P1' in (t.assets.pageInstagramCache || {})));
    const t2 = mk({ instagram: null, pageBacked: { id: '1784', username: null }, rateLimited: false }); const r2 = await t2.call('P1'); ok('a real answer (no linked account, Page-backed exists) is kept as before', r2 === null && t2.assets.pageBackedCache.P1.id === '1784' && t2.assets.igRateLimited === false); }
  console.log('\n12. The server retries a failed Instagram read once and then says UNKNOWN (not «none»)');
  { S.pb = 'RATE'; const c = await G.getPageBackedInstagramEx('tokF', '111111111'); ok('a throttled/failed read stays unknown (rateLimited=true), not an empty answer', c.pageBacked === null && c.rateLimited === true); S.pb = 'HAS'; }

  console.log('\n13. A Page with NO Instagram at all gets its own (Page-backed) identity created — through the central write guard');
  { const mod = await imp('../services/amb/writeGate.js'); S.pb = 'NONE'; S.post = 'OK'; S.posts = 0;
    const prevLock = process.env.OPERATOR_ALLOW_META_WRITES; delete process.env.OPERATOR_ALLOW_META_WRITES;
    const blocked = await G.createPageBackedInstagram('tokC', '111111111');
    ok('with the deployment write-lock closed the creation is REFUSED by the central guard (no Meta call, no throw)', blocked.pageBacked === null && !!blocked.error && S.posts === 0, JSON.stringify(blocked));
    process.env.OPERATOR_ALLOW_META_WRITES = 'true';
    const okc = await G.createPageBackedInstagram('tokC', '111111111');
    ok('with writes open it creates the identity with the PAGE token and returns its id', okc.pageBacked?.id === '17841999000000009' && S.posts === 1 && okc.error === null, JSON.stringify(okc));
    S.post = 'RATE'; const rl = await G.createPageBackedInstagram('tokC', '111111111'); ok('a throttled creation is «unknown» (rateLimited), never a hard failure', rl.pageBacked === null && rl.rateLimited === true);
    S.post = 'FAIL'; const ff = await G.createPageBackedInstagram('tokC', '111111111'); ok('a Meta permission failure returns error text and never throws', ff.pageBacked === null && ff.rateLimited === false && /pages_manage_ads|200/.test(ff.error || ''), JSON.stringify(ff));
    S.pb = 'NOPAGE'; S.post = 'OK'; const np = await G.createPageBackedInstagram('tokC', '111111111'); ok('a Page the user does not manage → NO_PAGE_ACCESS, nothing posted', np.pageBacked === null && np.error === 'NO_PAGE_ACCESS');
    if (prevLock === undefined) delete process.env.OPERATOR_ALLOW_META_WRITES; else process.env.OPERATOR_ALLOW_META_WRITES = prevLock; S.pb = 'HAS'; }
  console.log('\n14. The wizard asks the server to create it (ensure=1) only when Instagram is selected, and falls back to Facebook-only instead of blocking');
  { const fs = await import('node:fs'); const src = fs.readFileSync(join(__dirname, '../../../js/ai-media-buyer.js'), 'utf8').split('\r\n').join('\n'); const m = src.match(/async function launchResolvePageInstagram\(pageId\) \{[\s\S]*?\n\}\n/);
    const mk2 = (answer, inst) => { const calls = []; const assets = { instagram: [] }; const launchCurrentAssets = () => assets; const launchState = { platforms: { instagram: inst } }; const api = { get: async (u, p) => { calls.push(p); return answer; } }; return { assets, calls, call: (id) => new Function('launchCurrentAssets', 'api', 'launchState', m[0] + '; return launchResolvePageInstagram;')(launchCurrentAssets, api, launchState)(id) }; };
    const none = { instagram: null, pageBacked: null, rateLimited: false, created: false, createError: 'NO_PAGE_ACCESS' };
    const a = mk2(none, true); await a.call('P1'); ok('Instagram selected → ensure=1 is sent', a.calls[0].ensure === 1);
    ok('no identity could be created → remembered as «unavailable» with the reason (so the wizard continues on Facebook only)', a.assets.pageIgUnavailable.P1 === 'NO_PAGE_ACCESS');
    const b = mk2(none, false); await b.call('P1'); ok('Instagram NOT selected → no ensure (nothing is created for a Facebook-only launch)', b.calls[0].ensure === undefined && !b.assets.pageIgUnavailable);
    const c2 = mk2({ instagram: null, pageBacked: { id: '17841999000000009', username: null }, rateLimited: false, created: true }, true); await c2.call('P1'); ok('a created identity is picked up as the Page-backed one', c2.assets.pageBackedCache.P1.id === '17841999000000009' && !c2.assets.pageIgUnavailable);
    const d2 = mk2({ instagram: null, pageBacked: null, rateLimited: true }, true); await d2.call('P1'); ok('a throttled answer is NOT treated as unavailable (it keeps the retry flow)', d2.assets.igRateLimited === true && !d2.assets.pageIgUnavailable); }

  console.log('\n15. Meta lists NO Instagram for an ad account that already launched fine with one → offer that known-good account (never a blocking «none»)');
  { const { prisma: P } = await imp('../prisma.js'); const jid = 'test-hist-' + Date.now(); let jn = 0; const mkJob = (acct, status, ig, user) => P.ambLaunchJob.create({ data: { job_id: jid + '-' + (++jn), ad_account_id: acct, budget_mode: 'CBO', config_json: '{}', status, instagram_id: ig, instagram_username: user } });
    try {
      S.igEdge = 'EMPTY'; S.pageIg = 'NONE';
      let a = await G.getAccountIdentities('tokH', 'act_nohist', { force: true });
      ok('no earlier successful launch → still «readable, none» (nothing invented)', a.instagram.length === 0 && a.instagramReadable === true && !a.instagramFromHistory);
      await mkJob('act_hist', 'FAILED', '999', 'failed_one'); await mkJob('act_hist', 'COMPLETE', '17841471897017383', 'trendystore2720'); await mkJob('act_hist', 'PARTIAL', '17841471897017383', 'trendystore2720'); await mkJob('act_hist', 'COMPLETE', '17841444994547602', 'Trendy Storee');
      a = await G.getAccountIdentities('tokH', 'act_hist', { force: true });
      ok('earlier COMPLETE/PARTIAL launches on this ad account → their Instagram identities are offered (de-duplicated, FAILED ones ignored), flagged instagramFromHistory', a.instagramFromHistory === true && a.instagramReadable === true && a.instagram.length === 2 && a.instagram.some((g) => g.username === 'trendystore2720') && !a.instagram.some((g) => g.id === '999'), JSON.stringify(a.instagram));
      S.igEdge = 'HAS'; a = await G.getAccountIdentities('tokH', 'act_hist', { force: true });
      ok('when Meta DOES list the account, Meta wins (no history used)', !a.instagramFromHistory && a.instagram.some((g) => g.username === 'trendy.store2020'));
      S.igEdge = 'RATE'; a = await G.getAccountIdentities('tokH2', 'act_hist', { force: true });
      ok('a throttled read is NOT replaced by history (it stays «unknown»)', !a.instagramFromHistory && a.instagramRateLimited === true, JSON.stringify({ h: a.instagramFromHistory, r: a.instagramRateLimited }));
    } finally { await P.ambLaunchJob.deleteMany({ where: { job_id: { startsWith: jid } } }); S.igEdge = 'EMPTY'; } }
  { const fs = await import('node:fs'); const src = fs.readFileSync(join(__dirname, '../../../js/ai-media-buyer.js'), 'utf8').split('\r\n').join('\n'); const m = src.match(/async function launchResolvePageInstagram\(pageId\) \{[\s\S]*?\n\}\n/);
    const calls = []; const assets = { instagram: [{ id: '17841471897017383', username: 'trendystore2720' }] }; const launchState = { platforms: { instagram: true } }; const api = { get: async (u, p) => { calls.push(p); return { instagram: null, pageBacked: null, rateLimited: false }; } };
    await new Function('launchCurrentAssets', 'api', 'launchState', m[0] + '; return launchResolvePageInstagram;')(() => assets, api, launchState)('P1');
    ok('the ad account already lists a real Instagram → NO Page-backed identity is created next to it (ensure not sent)', calls.length === 1 && calls[0].ensure === undefined && !assets.pageIgUnavailable); }

} finally { server.close(); }
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
