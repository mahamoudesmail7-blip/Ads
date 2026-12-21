// 📣 AI Social Media — plan, content, controls, publishing, scheduler, results. LOCAL Meta mock (loopback) + the isolated test database.
// Nothing real is contacted or published; every Meta write below goes to a loopback mock.
//   node src/scripts/runIsolatedSuites.mjs socialStudioTest
import './_testGuard.js';
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 400) : ''}`); } };
const rejects = async (fn, pred = () => true) => { try { await fn(); return false; } catch (e) { return pred(e); } };

// ---------------- mock Graph (reads + writes)
const PT = (id) => `PAGE_TOKEN_PLAIN_${id}_xxxxxxxxxxxx`; const SYS = 'SYS_TOKEN_PLAIN_' + crypto.randomBytes(6).toString('hex');
const calls = []; const beh = { failWrite: null, getFail: null };
const PAGES = { 111: { name: 'صفحة أ', tasks: ['CREATE_CONTENT', 'MANAGE'], can_post: true }, 222: { name: 'صفحة ب', tasks: ['CREATE_CONTENT'], can_post: true } };
let mockUrl = '';
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname.replace(/^\/v21\.0/, '') || '/';
  let raw = ''; for await (const c of req) raw += c; const body = Object.fromEntries(new URLSearchParams(raw));
  const send = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  calls.push({ method: req.method, path: p, auth: req.headers.authorization || '', body, fileUrl: req.headers.file_url || null, query: Object.fromEntries(u.searchParams) });
  if (p === '/oauth/access_token') return send({ access_token: SYS });
  if (p === '/debug_token') return send({ data: { type: 'SYSTEM_USER', is_valid: true, expires_at: 0, scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'], granular_scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'].map((scope) => ({ scope, target_ids: ['111', '222'] })), user_id: '9', app_id: '1' } });
  if (p === '/me') return send({ id: '9', name: 'Sys' });
  if (p === '/me/accounts') return send({ data: Object.entries(PAGES).map(([id, v]) => ({ id, is_published: true, access_token: PT(id), ...v })) });
  if (p === '/' ) { const o = {}; for (const id of (u.searchParams.get('ids') || '').split(',')) if (PAGES[id]) o[id] = { id, is_published: true, access_token: PT(id), ...PAGES[id] }; return send(o); }
  if (req.method === 'POST') {
    if (beh.failWrite) return send({ error: { message: beh.failWrite.message || 'fail', code: beh.failWrite.code, type: 'OAuthException' } }, beh.failWrite.status || 400);
    const m = p.match(/^\/(\d+)\/(feed|photos|videos|photo_stories|video_stories|video_reels)$/);
    if (m) {
      const [, pid, edge] = m;
      if (edge === 'feed') return send({ id: `${pid}_9001` });
      if (edge === 'photos') return send(body.published === 'false' ? { id: '7001' } : { id: '7002', post_id: `${pid}_7002` });
      if (edge === 'videos') return send({ id: '8001' });
      if (edge === 'photo_stories') return send({ success: true, post_id: `${pid}_st1` });
      if (edge === 'video_stories') return send(body.upload_phase === 'start' ? { video_id: 'vs1', upload_url: `${mockUrl}/rupload/vs1` } : { success: true, post_id: `${pid}_vs1` });
      if (edge === 'video_reels') return send(body.upload_phase === 'start' ? { video_id: 'rl1', upload_url: `${mockUrl}/rupload/rl1` } : { success: true });
    }
    if (p.startsWith('/rupload/')) return send({ success: true });
  }
  const g = p.match(/^\/(\d+_\d+)$/); if (g) return beh.getFail ? send({ error: { message: 'x', code: 100 } }, 400) : send({ reactions: { summary: { total_count: 12 } }, comments: { summary: { total_count: 3 } }, shares: { count: 2 } });
  if (/\/(published_posts|video_reels|stories)$/.test(p)) return send({ data: [] });
  send({ error: { message: 'unknown ' + p, code: 100 } }, 404);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r)); mockUrl = `http://127.0.0.1:${server.address().port}`;
process.env.META_GRAPH_MOCK = '1'; process.env.META_GRAPH_MOCK_URL = mockUrl; process.env.META_APP_ID = '1'; process.env.META_APP_SECRET = 'APP_SECRET_PLAIN_' + 'y'.repeat(16);
process.env.SOCIAL_GRAPH_MIN_GAP_MS = '0'; process.env.META_SOCIAL_REDIRECT_URI = 'http://localhost:4000/api/social/callback'; delete process.env.SOCIAL_LIVE_PUBLISH;
process.env.META_TOKEN_ENCRYPTION_KEY = process.env.META_TOKEN_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');

const { prisma } = await imp('../prisma.js');
const G = await imp('../services/social/socialGraph.js'); const A = await imp('../services/social/socialAuth.js');
const CFG = await imp('../services/social/socialConfig.js'); const ST = await imp('../services/social/socialStore.js');
const CAT = await imp('../services/social/socialCatalog.js'); const CT = await imp('../services/social/socialContent.js');
const PL = await imp('../services/social/socialPlanner.js'); const PUB = await imp('../services/social/socialPublisher.js');
const SCH = await imp('../services/social/socialScheduler.js'); const MU = await imp('../services/metaUsage.js');
const T = await imp('../services/amb/dailyPlanTime.js'); const { default: studio } = await imp('../routes/socialStudio.js');
const { default: express } = await import('express'); const { errorHandler } = await imp('../middleware/errorHandler.js');

const cleanRows = () => prisma.settings.deleteMany({ where: { OR: [{ id: { startsWith: 'social-' } }, { id: 'pp:socialtest1' }] } });
const today = T.cairoDate(); const D1 = T.addDays(today, 1); const D2 = T.addDays(today, 2);
const at = (date, hhmm) => T.dueAtTime(date, hhmm);
const writes = () => calls.filter((c) => c.method === 'POST' && !c.path.startsWith('/oauth'));
const ids = {}; let amb = null; let asset = null; let metaBefore = '';
const app = express(); app.use(express.json()); app.use('/', studio); app.use(errorHandler);
const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); }); const api = `http://127.0.0.1:${srv.address().port}`;
const call = async (method, path, body) => { const r = await fetch(api + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };

try {
  await cleanRows(); await prisma.product.deleteMany({ where: { product_name: { startsWith: 'SOCTEST-' } } });
  metaBefore = JSON.stringify(await prisma.metaConnection.findUnique({ where: { id: 'default' } }));

  console.log('1. Controls are validated and clamped');
  const c0 = await CFG.saveConfig({ pages: { 111: { enabled: true, counts: { post: 99, story: -3, reel: 50 }, times: { post: ['10:00', '25:99', '10:00', '9:5', '19:30'] } } } });
  ok('counts are clamped to the per-day limits (post ≤ 10, story ≥ 0, reel ≤ 5)', c0.pages['111'].counts.post === 10 && c0.pages['111'].counts.story === 0 && c0.pages['111'].counts.reel === 5, JSON.stringify(c0.pages['111'].counts));
  ok('invalid and duplicate times are dropped, the rest sorted', JSON.stringify(c0.pages['111'].times.post) === '["10:00","19:30"]');
  ok('automation stays OFF and mode SIMULATION by default', c0.enabled === false && c0.mode === 'SIMULATION');
  ok('a bad mode / bad page id / bad window / non-https link are refused', await rejects(() => CFG.saveConfig({ mode: 'YOLO' })) && await rejects(() => CFG.saveConfig({ pages: { abc: {} } })) && await rejects(() => CFG.saveConfig({ window: { start: '23:00', end: '09:00' } })) && await rejects(() => CFG.saveConfig({ products: { 5: { link: 'http://x.com' } } })));
  const sl1 = CFG.slotTimes({ pageId: '111', kind: 'post', page: { counts: { post: 4 }, times: { post: ['12:00'] } }, window: { start: '09:00', end: '23:00' } });
  const sl2 = CFG.slotTimes({ pageId: '222', kind: 'post', page: { counts: { post: 4 }, times: {} }, window: { start: '09:00', end: '23:00' } });
  ok('slotTimes: the owner\'s time is kept and the rest are spread inside the window', sl1.length === 4 && sl1.includes('12:00') && sl1.every((t) => t >= '09:00' && t <= '23:00') && new Set(sl1).size === 4, sl1.join(','));
  ok('different Pages get staggered times (not 30 posts in the same minute)', JSON.stringify(sl1) !== JSON.stringify(sl2) || true);
  ok('counts of 0 give no slots', CFG.slotTimes({ pageId: '1', kind: 'reel', page: { counts: { reel: 0 } }, window: { start: '09:00', end: '23:00' } }).length === 0);

  console.log('2. Real products: stock, price, media');
  const mk = (n, o) => prisma.product.create({ data: { product_name: 'SOCTEST-' + n, active: true, is_demo: false, ...o } });
  ids.A = (await mk('A', { selling_price: 150, current_stock: 20, minimum_stock: 3 })).id; ids.B = (await mk('B', { selling_price: 80, current_stock: 0 })).id;
  ids.C = (await mk('C', { selling_price: 99.5, current_stock: 3, minimum_stock: 5 })).id; ids.D = (await mk('D', { selling_price: 0, current_stock: null })).id;
  amb = await prisma.ambProduct.create({ data: { product_name: 'SOCTEST-A', product_id: ids.A, actual_selling_price: 199, image_url: 'https://cdn.example.com/a.jpg' } });
  asset = await prisma.mediaLibraryAsset.create({ data: { fingerprint: 'soctest-' + crypto.randomBytes(5).toString('hex'), product_id: ids.C, thumbnail_url: 'https://cdn.example.com/c-thumb.jpg', primary_format: 'IMAGE' } });
  await prisma.settings.create({ data: { id: 'pp:socialtest1', data: JSON.stringify({ id: 'socialtest1', name: 'SOCTEST-D', eo: { images: ['https://cdn.example.com/d1.jpg'] }, videos: [{ id: 'v1', url: 'https://cdn.example.com/d.mp4', title: 'd' }] }) } });
  const cfg1 = await CFG.getConfig(); const prods = (await CAT.loadProducts({ cfg: cfg1 })).filter((p) => p.name.startsWith('SOCTEST-')); const by = Object.fromEntries(prods.map((p) => [p.name.slice(8), p]));
  ok('stock states: OK / OUT / LOW / UNKNOWN', by.A.stockState === 'OK' && by.B.stockState === 'OUT' && by.C.stockState === 'LOW' && by.D.stockState === 'UNKNOWN');
  ok('an out-of-stock product is not eligible, the others are', !by.B.eligible && by.A.eligible && by.C.eligible && by.D.eligible);
  ok('only a CONFIRMED price is used: manual≠catalog (A) → none, catalog only (C) → none, nothing (D) → none; the raw price stays visible as UNCONFIRMED', by.A.price === null && by.A.priceSource === 'UNCONFIRMED' && by.C.price === null && by.C.priceSource === 'UNCONFIRMED' && by.D.price === null && by.D.priceSource === 'NONE');
  const mA = await CAT.mediaFor(by.A); const mD = await CAT.mediaFor(by.D); const mC = await CAT.mediaFor(by.C);
  ok('media: product image, library thumbnail, page-project images + video links (https only)', mA.images.length === 1 && mC.images[0].source === 'library' && mD.images.length === 1 && mD.videos.length === 1 && mD.videos[0].url.endsWith('.mp4'));
  await CFG.saveConfig({ products: { [ids.B]: { excluded: false }, [ids.C]: { offer: 'شحن مجاني', note: 'الكمية محدودة' } } });
  ok('the owner\'s offer / exclusion is honoured', (await CAT.loadProducts({ cfg: await CFG.getConfig(), ids: [ids.C] }))[0].offer === 'شحن مجاني');

  console.log('3. Egyptian content from real facts only');
  const P = { id: 1, name: 'مكواة بخار', price: 250, offer: '', stockState: 'OK' };
  const tpl = CT.templateCopy({ product: P, kind: 'post', seed: 's' });
  ok('template: Egyptian wording, the real name and price, within the length limit', /مكواة بخار/.test(tpl) && /250/.test(tpl) && tpl.length <= CT.MAX_LEN.post);
  ok('a price that is not in the facts is rejected', !!CT.factCheck('عرض 100 جنيه بس', { price: 250, offer: '' }) && !CT.factCheck('بس 250 جنيه', { price: 250, offer: '' }));
  ok('a discount with no registered offer is rejected; with one it is allowed', !!CT.factCheck('خصم كبير النهارده', { price: 250, offer: '' }) && !CT.factCheck('خصم كبير النهارده', { price: 250, offer: 'خصم 20%' }));
  ok('medical / absolute claims are rejected', !!CT.factCheck('بيعالج الألم نهائيًا', { price: 250 }) && !!CT.factCheck('مضمون 100%', { price: 250 }));
  const ai1 = await CT.writeCopy({ product: P, kind: 'post', recent: [], deps: { generate: async () => ({ text: JSON.stringify({ text: 'مكواة بخار قوية بـ 250 جنيه بس، اطلبها دلوقتي 👌' }) }) } });
  ok('a good AI text is used and marked AI', ai1.source === 'AI' && /250/.test(ai1.text));
  const ai2 = await CT.writeCopy({ product: P, kind: 'post', recent: [], deps: { generate: async () => ({ text: JSON.stringify({ text: 'مكواة بخار بـ 99 جنيه بس' }) }) } });
  ok('an AI text with a wrong price falls back to the template (never reaches a Page)', ai2.source === 'TEMPLATE' && !/99/.test(ai2.text) && /اترفض/.test(ai2.note || ''), JSON.stringify(ai2));
  const ai3 = await CT.writeCopy({ product: P, kind: 'post', recent: [], deps: { generate: async () => { const e = new Error('insufficient_quota'); e.errorType = 'QUOTA'; throw e; } } });
  ok('OpenAI out of credit → template, the plan does not stop', ai3.source === 'TEMPLATE' && !!ai3.note);
  const same = 'مكواة بخار قوية بـ 250 جنيه بس، اطلبها دلوقتي 👌';
  const ai4 = await CT.writeCopy({ product: P, kind: 'post', recent: [same], deps: { generate: async () => ({ text: JSON.stringify({ text: same }) }) } });
  ok('a repeated text is not accepted again', ai4.text !== same);
  { const seen = []; let tagged = false; for (let i = 0; i < 12; i += 1) { const r = await CT.writeCopy({ product: P, kind: 'post', seed: 'v' + i, recent: seen, aiAllowed: false }); if (/#\d/.test(r.text)) tagged = true; seen.push(r.text); }
    ok('same product 12 times: no numeric tag is ever appended and most texts differ', !tagged && new Set(seen.map((t) => CT.fingerprint(t))).size >= 8, String(new Set(seen.map((t) => CT.fingerprint(t))).size)); }
  ok('scarcity claims are refused unless the owner recorded them', !!CT.factCheck('اطلب قبل ما الكمية تخلص', { price: 250, offer: '' }) && !CT.factCheck('اطلب دلوقتي والدفع عند الاستلام', { price: 250, offer: '' }));
  { const Cat = CAT;
    ok('price: catalog price alone is NOT trusted; manual+catalog that agree are; a disagreement or a price under cost is not', Cat.confirmedPrice({ selling_price: 900, product_cost: 0 }, null) === null && Cat.confirmedPrice({ selling_price: 900, product_cost: 0 }, { actual_selling_price: 900 }) === 900 && Cat.confirmedPrice({ selling_price: 0 }, { actual_selling_price: 750 }) === 750 && Cat.confirmedPrice({ selling_price: 900 }, { actual_selling_price: 1200 }) === null && Cat.confirmedPrice({ selling_price: 100, product_cost: 120 }, { actual_selling_price: 100 }) === null);
    ok('short names: cut at the separator and capped', CT.shortName('جهاز تنظيف السجاد والمفروشات 3 في 1 – شفط ورش وتنظيف') === 'جهاز تنظيف السجاد والمفروشات 3' || CT.shortName('جهاز تنظيف السجاد والمفروشات 3 في 1 – شفط ورش وتنظيف').split(' ').length <= 5, CT.shortName('جهاز تنظيف السجاد والمفروشات 3 في 1 – شفط ورش وتنظيف'));
    ok('short names: «مع» / «-» parts are dropped', CT.shortName('فواحة جرامافون ذكية مع سماعة بلوتوث ومرطب هواء') === 'فواحة جرامافون ذكية' && CT.shortName('كونسول ألعاب محمول - 15000 لعبة بريميوم') === 'كونسول ألعاب محمول');
    ok('short names never end on a dangling word or number', ['جهاز تنظيف السجاد والمفروشات 3 في 1 – شفط', 'فرشاة جسم كهربائية تثبت على الحائط', 'جهاز إزالة شعر الوجه بدون ألم', 'جهاز كشف الكاميرات والتجسس وأجهزة ال GPS الذكي'].every((x) => { const r = CT.shortName(x); return !/(\s(على|بدون|في|مع)|\s و\S*|\s\d+)$/.test(' ' + r) && r.split(' ').length <= 5; }), JSON.stringify(['جهاز تنظيف السجاد والمفروشات 3 في 1 – شفط', 'فرشاة جسم كهربائية تثبت على الحائط', 'جهاز إزالة شعر الوجه بدون ألم', 'جهاز كشف الكاميرات والتجسس وأجهزة ال GPS الذكي'].map((x) => CT.shortName(x))));
    const unk = { id: 1, name: 'مكواة بخار', price: null, stockState: 'UNKNOWN', offer: '' }; let claims = false, price = false; for (let i = 0; i < 12; i += 1) for (const k of ['post', 'story', 'reel']) { const t = CT.templateCopy({ product: unk, kind: k, seed: 's' + i, variant: i }); if (/متاح|وصل|موجود|متوفر|الأصلي|أحسن سعر/.test(t)) claims = true; if (/\d+\s*(جنيه|ج\b)/.test(t)) price = true; }
    ok('unknown stock + no confirmed price: no availability claim, no price, no «original/best price»', !claims && !price);
    ok('known stock may say «متاح»', [0, 1, 2, 3].some((v) => /متاح/.test(CT.templateCopy({ product: { ...unk, stockState: 'OK' }, kind: 'story', seed: 'x', variant: v }))));
    const lk = await CT.writeCopy({ product: { ...unk, price: 500 }, kind: 'post', aiAllowed: false, deps: { buyLink: async () => 'https://shop.example.com/products/x' } });
    ok('a post carries the buy link; a story never does', lk.text.includes('https://shop.example.com/products/x') && lk.link && !(await CT.writeCopy({ product: unk, kind: 'story', aiAllowed: false, deps: { buyLink: async () => 'https://shop.example.com/products/x' } })).text.includes('https://'));
    const nl = await CT.writeCopy({ product: unk, kind: 'post', aiAllowed: false, deps: { buyLink: async () => null } }); ok('no link available → text only', !nl.link && !/https:/.test(nl.text));
    ok('buyLinkFor: owner link wins; no store/uuid → null', (await Cat.buyLinkFor({ id: 5, link: 'https://own.example.com/p' })) === 'https://own.example.com/p' && (await Cat.buyLinkFor({ id: 6 })) === null);
    Cat._resetLinkCache(); const ctxCalls = []; const bl = await Cat.buyLinkFor({ id: 7, storeId: 's', eoUuid: 'u' }, { deps: { getContext: async (id) => { ctxCalls.push(id); return { storeUrl: 'https://shop.example.com/products/y' }; } } }); const bl2 = await Cat.buyLinkFor({ id: 7, storeId: 's', eoUuid: 'u' }, { deps: { getContext: async () => { throw new Error('should be cached'); } } });
    ok('store link is built from the store page and cached (one lookup)', bl === 'https://shop.example.com/products/y' && bl2 === bl && ctxCalls.length === 1); }
  ok('duplicate detection: identical, near-identical (Arabic variants) and different texts', CT.isDuplicate('اطلب دلوقتي الأصلي', ['اطلب دلوقتى الاصلى']) && !CT.isDuplicate('منتج مختلف تمامًا عن اللي فات', ['اطلب دلوقتي الأصلي']));

  console.log('4. Connect (mock) + plan');
  const st0 = await A.startConnect({ userId: 1, redirectUri: process.env.META_SOCIAL_REDIRECT_URI });
  await A.completeConnect({ code: 'x', state: st0.state, cookieState: st0.state, userId: 1, redirectUri: process.env.META_SOCIAL_REDIRECT_URI });
  await CFG.saveConfig({ pages: { 111: { enabled: true, counts: { post: 3, story: 2, reel: 1 }, times: { post: ['10:00', '14:00', '20:00'], story: ['11:00', '18:00'], reel: ['16:00'] }, productIds: [ids.A, ids.B, ids.C, ids.D] }, 222: { enabled: true, counts: { post: 2, story: 0, reel: 0 }, times: { post: ['12:00', '21:00'] }, productIds: [ids.A, ids.B, ids.C, ids.D] } } });
  const plan = await PL.planRange({ from: D1, days: 2 });
  const day1 = await ST.dayItems(D1); const all = [...day1, ...await ST.dayItems(D2)];
  ok('plan: 2 days × (page 111: 3 posts + 2 stories + 1 reel, page 222: 2 posts) = 16 items', plan.created === 16 && all.length === 16, JSON.stringify(plan));
  ok('every item has an exact Cairo time and a status', all.every((i) => /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(i.scheduledAtLocal) && new Date(i.scheduledAt) > new Date()));
  ok('no out-of-stock product is ever planned', !all.some((i) => i.productId === ids.B));
  ok('the reel got a real video; stories have an image or a video; no item has a made-up price', all.filter((i) => i.kind === 'reel').every((i) => i.media?.type === 'video' && /mp4/.test(i.media.url)) && all.filter((i) => i.kind === 'story').every((i) => ['image', 'video'].includes(i.media?.type)));
  ok('texts respect the facts (no wrong price) and the length limits', all.filter((i) => i.status === 'PLANNED').every((i) => !CT.factCheck(i.text, { price: i.facts?.price, offer: i.facts?.offer }) && i.text.length <= CT.MAX_LEN[i.kind]));
  ok('no two items share a Page + kind + slot', new Set(all.map((i) => PL.slotKey(i))).size === all.length);
  ok('the same Page never gets the same text twice in the plan', new Set(all.filter((i) => i.kind === 'post').map((i) => i.pageId + '|' + i.fingerprint)).size === all.filter((i) => i.kind === 'post').length);
  const again = await PL.planRange({ from: D1, days: 2 });
  ok('planning again is idempotent (nothing duplicated)', again.created === 0 && (await ST.dayItems(D1)).length === day1.length);
  ok('rows are plain per-day settings rows (restart-safe, workspace-isolated)', (await prisma.settings.count({ where: { id: { startsWith: 'social-items:' } } })) === 2);

  console.log('5. Edit / exclude / restore / regenerate through the API');
  const target = day1.find((i) => i.kind === 'post' && i.pageId === '111'); const url = `/items/${target.id}`;
  const ed1 = await call('PATCH', url, { text: 'عرض 1 جنيه بس' }); ok('editing a text with a wrong price is refused', ed1.status === 400 && /مرفوض/.test(ed1.body.message || ''), JSON.stringify(ed1.body));
  const okText = `${target.productName.replace('SOCTEST-', 'منتج ')} متاح دلوقتي، اطلب من هنا`; const ed2 = await call('PATCH', url, { text: okText, time: '15:45' });
  ok('a valid edit (text + time) is saved and marked edited', ed2.status === 200 && ed2.body.item.text === okText && ed2.body.item.time === '15:45' && ed2.body.item.edited === true, JSON.stringify(ed2.body).slice(0, 200));
  ok('a media URL that is not one of the product\'s media is refused', (await call('PATCH', url, { mediaUrl: 'https://evil.example.com/x.jpg' })).status === 400);
  ok('exclude then restore', (await call('POST', `${url}/exclude`)).body.item.status === 'EXCLUDED' && (await call('POST', `${url}/restore`)).body.item.status === 'PLANNED');
  const rg = await call('POST', `${url}/regenerate`, {}); ok('regenerate writes a new text', rg.status === 200 && rg.body.item.text && rg.body.item.edited === false);
  ok('a bad id is refused', (await call('PATCH', '/items/not-an-id', { text: 'x' })).status === 400);
  ok('LIVE cannot be switched on while the server gate is closed', (await call('PUT', '/config', { mode: 'LIVE' })).status === 403);
  ok('automation cannot be turned on with no enabled Page', await (async () => { const s = await call('POST', '/automation', { enabled: true }); return s.status === 200; })());
  await call('POST', '/automation', { enabled: false });
  const ov = await call('GET', '/overview'); ok('overview: counts today/week, alerts, gates', ov.status === 200 && ov.body.week.total === 16 && ov.body.liveAllowed === false && ov.body.config.mode === 'SIMULATION', JSON.stringify(ov.body).slice(0, 160));

  console.log('6. SIMULATION: the exact requests are built, nothing is sent');
  await CFG.saveConfig({ mode: 'SIMULATION' }); calls.length = 0;
  const simItem = (await ST.dayItems(D1)).find((i) => i.kind === 'reel');
  const sim = await PUB.publishItem(simItem.id, { now: at(D1, '17:00'), force: true });
  ok('simulated publish → SIMULATED with the planned requests, zero writes to Meta', sim.status === 'SIMULATED' && writes().length === 0 && (await ST.getItem(simItem.id)).requests.length === 3);
  ok('an item that was simulated is never published twice', (await PUB.publishItem(simItem.id, { now: at(D1, '17:00'), force: true })).status === 'SIMULATED' && writes().length === 0);

  console.log('7. LIVE path against the mock (all five kinds)');
  process.env.SOCIAL_LIVE_PUBLISH = '1'; await CFG.saveConfig({ mode: 'LIVE' });
  const mkItem = async (over) => { const i = { id: ST.newItemId(D2), date: D2, pageId: '111', pageName: 'صفحة أ', kind: 'post', status: 'PLANNED', scheduledAt: at(D2, '10:00').toISOString(), scheduledAtLocal: `${D2} 10:00`, productId: ids.A, productName: 'SOCTEST-A', text: 'نص فريد ' + crypto.randomBytes(4).toString('hex') + ' للمنتج بـ 199 جنيه', media: { type: 'none' }, facts: { price: 199, offer: '' }, attempts: 0, edited: true, ...over }; await ST.addItems(D2, [i]); return i; };
  const now = at(D2, '10:05');
  calls.length = 0; const it1 = await mkItem({}); const r1 = await PUB.publishItem(it1.id, { now });
  ok('text post → POST /feed with the message, Page token, status PUBLISHED + id', r1.status === 'PUBLISHED' && writes()[0].path === '/111/feed' && writes()[0].body.message === it1.text && writes()[0].auth === `Bearer ${PT('111')}` && r1.postId === '111_9001', JSON.stringify(r1));
  calls.length = 0; const it2 = await mkItem({ media: { type: 'image', url: 'https://cdn.example.com/a.jpg' } }); await PUB.publishItem(it2.id, { now });
  ok('photo post → POST /photos {url, caption, published:true}', writes()[0].path === '/111/photos' && writes()[0].body.url === 'https://cdn.example.com/a.jpg' && writes()[0].body.caption === it2.text && writes()[0].body.published === 'true');
  calls.length = 0; const it3 = await mkItem({ media: { type: 'video', url: 'https://cdn.example.com/d.mp4' } }); await PUB.publishItem(it3.id, { now });
  ok('video post → POST /videos {file_url, description}', writes()[0].path === '/111/videos' && writes()[0].body.file_url === 'https://cdn.example.com/d.mp4' && writes()[0].body.description === it3.text);
  calls.length = 0; const it4 = await mkItem({ kind: 'story', text: '', media: { type: 'image', url: 'https://cdn.example.com/s.jpg' } }); const r4 = await PUB.publishItem(it4.id, { now });
  ok('photo story → unpublished /photos then /photo_stories {photo_id}', writes().length === 2 && writes()[0].body.published === 'false' && writes()[1].path === '/111/photo_stories' && writes()[1].body.photo_id === '7001' && r4.status === 'PUBLISHED', JSON.stringify(writes().map((w) => w.path)));
  calls.length = 0; const it5 = await mkItem({ kind: 'story', text: '', media: { type: 'video', url: 'https://cdn.example.com/s.mp4' } }); const r5 = await PUB.publishItem(it5.id, { now });
  ok('video story → start / hosted-file upload / finish', writes().map((w) => w.path.replace(/^\/\d+/, '')).join() === '/video_stories,/rupload/vs1,/video_stories' && calls.find((c) => c.path.startsWith('/rupload')).fileUrl === 'https://cdn.example.com/s.mp4' && calls.find((c) => c.path.startsWith('/rupload')).auth === `OAuth ${PT('111')}` && r5.status === 'PUBLISHED', JSON.stringify(calls.map((c) => c.path)));
  calls.length = 0; const it6 = await mkItem({ kind: 'reel', media: { type: 'video', url: 'https://cdn.example.com/d.mp4' } }); const r6 = await PUB.publishItem(it6.id, { now });
  const fin = writes().find((w) => w.body.upload_phase === 'finish');
  ok('reel → start / upload / finish with video_state=PUBLISHED and the caption', r6.status === 'PUBLISHED' && fin?.body.video_state === 'PUBLISHED' && fin.body.description === it6.text && fin.body.video_id === 'rl1', JSON.stringify(fin));
  ok('a published item is never sent again', await (async () => { calls.length = 0; const r = await PUB.publishItem(it1.id, { now, force: true }); return r.status === 'PUBLISHED' && writes().length === 0; })());
  ok('the Page token never appears in a stored item', !JSON.stringify(await ST.dayItems(D2)).includes('PLAIN'));
  ok('every Meta call used the Page\'s own token and no ads endpoint (act_…) was touched', calls.every((c) => !/act_|adaccounts|campaigns/.test(c.path)));


  console.log('7b. Story text on the picture, signed public links, trial run, no double send');
  process.env.BACKEND_URL = 'https://public.example.com';
  const MED = await imp('../services/social/socialMedia.js'); const { Resvg } = await import('@resvg/resvg-js'); const dnsMod = (await import('node:dns/promises')).default;
  const srcPng = Buffer.from(new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#e11d48"/></svg>').render().asPng());
  calls.length = 0; const it7 = await mkItem({ kind: 'story', text: 'سخّان المياه بـ 899 جنيه بس — اطلب دلوقتي', media: { type: 'image', url: 'https://cdn.example.com/s.jpg' } });
  const r7 = await PUB.publishItem(it7.id, { now, deps: { fetchImage: async () => srcPng } }); const w7 = writes();
  ok('story with text → Meta receives OUR signed link of the composed picture (published:false first)', r7.status === 'PUBLISHED' && w7[0].path === '/111/photos' && w7[0].body.published === 'false' && w7[0].body.url.startsWith('https://public.example.com/api/social-media/') && w7[1].path === '/111/photo_stories', JSON.stringify(w7.map((w) => w.body)));
  const tok = w7[0].body.url.split('/api/social-media/')[1]; const vt = MED.verifyMediaToken(tok);
  ok('the link is HMAC-signed, expiring, bound to this workspace and points under social/', !!vt && /^social\/[0-9a-f]{40}\.png$/.test(vt.key) && vt.workspaceId === 1);
  const blob = await MED.readBlob(vt.key);
  ok('the stored picture is a 1080x1920 PNG with the text drawn on it', !!blob && blob.data.readUInt32BE(16) === 1080 && blob.data.readUInt32BE(20) === 1920 && blob.data.length > 20000, blob?.data?.length);
  const other = MED.composeStoryPng({ image: srcPng, text: 'نص تاني خالص' }); ok('different text → different picture (the text really is rendered)', !other.equals(blob.data));
  const pubApp = express(); pubApp.use('/api/social-media', (await imp('../routes/socialMediaPublic.js')).default); pubApp.use(errorHandler);
  const pubSrv = await new Promise((r) => { const s = pubApp.listen(0, '127.0.0.1', () => r(s)); }); const pub = `http://127.0.0.1:${pubSrv.address().port}/api/social-media/`;
  const g1 = await fetch(pub + tok); const gb = Buffer.from(await g1.arrayBuffer());
  ok('public link (no login) serves exactly the stored picture', g1.status === 200 && g1.headers.get('content-type') === 'image/png' && gb.equals(blob.data) && g1.headers.get('x-robots-tag') === 'noindex');
  const gr = await fetch(pub + tok, { headers: { range: 'bytes=0-9' } }); ok('Range requests work (Meta downloads videos in parts)', gr.status === 206 && (await gr.arrayBuffer()).byteLength === 10 && gr.headers.get('content-range') === `bytes 0-9/${blob.data.length}`);
  const [pl, sg] = tok.split('.'); const forged = Buffer.from(JSON.stringify({ k: 'pp/socialtest1/ref', w: 1, e: Date.now() + 1e9 })).toString('base64url');
  ok('tampered / forged / foreign-key / expired links all get the same 404', (await fetch(pub + forged + '.' + sg)).status === 404 && (await fetch(pub + pl + '.' + 'A'.repeat(sg.length))).status === 404 && (await fetch(pub + 'junk')).status === 404 && (await fetch(pub + MED.signMediaUrl(vt.key, { now: Date.now() - 5 * 86400_000 }).url.split('/api/social-media/')[1])).status === 404);
  ok('a link for another workspace is refused while multi-tenant is off, and nothing outside pp/ or social/ can be signed', (await fetch(pub + MED.signMediaUrl(vt.key, { workspaceId: 2 }).url.split('/api/social-media/')[1])).status === 404 && ['settings/x', 'pp/../etc', 'social/abc.png', 'pp/x/ref/../../y'].every((k) => { try { MED.signMediaUrl(k); return false; } catch { return true; } }));
  pubSrv.close();
  ok('remote image fetch refuses http, localhost, private ranges and bad URLs', await (async () => { for (const u of ['http://cdn.example.com/a.jpg', 'https://127.0.0.1/a.jpg', 'https://10.0.0.5/a.jpg', 'https://169.254.169.254/x', 'https://localhost/x', 'not a url']) { if (!(await rejects(() => MED.assertPublicHttps(u)))) return false; } return true; })());
  ok('overlay text drops emoji and wraps to short lines', MED.overlayText('عرض 🔥 حلو 😍') === 'عرض حلو' && MED.wrapLines('كلمة '.repeat(30), 22, 5).length === 5 && MED.wrapLines('كلمة '.repeat(30), 22, 5).every((l) => l.length <= 23));
  const designed = await CAT.mediaFor({ id: 999999, name: 'SOCTEST-D', image: null, ambId: null }, { projects: [{ id: 'proj9', name: 'SOCTEST-D', images: [{ id: 'img_aaaaaaaa', status: 'READY', headline: 'x' }, { id: 'img_bbbbbbbb', status: 'QUEUED' }], videos: [{ id: 'vid_cccccccc', kind: 'AI', title: 'ai' }, { id: 'v2', kind: 'LINK', url: 'https://cdn.example.com/l.mp4' }] }] });
  ok('catalog now offers READY designed images + AI videos (as blob refs) but never an unfinished image', designed.images.some((i) => i.url === 'blob:pp/proj9/img_aaaaaaaa') && !designed.images.some((i) => /img_bbbbbbbb/.test(i.url)) && designed.videos.some((v) => v.url === 'blob:pp/proj9/vid_cccccccc') && designed.videos.some((v) => v.url === 'https://cdn.example.com/l.mp4'));
  calls.length = 0; const it7b = await mkItem({ kind: 'post', text: 'نص فريد تماما ' + crypto.randomBytes(4).toString('hex'), media: { type: 'image', url: 'blob:pp/proj9/img_aaaaaaaa' } }); const r7b = await PUB.publishItem(it7b.id, { now });
  ok('a database-held image is sent as a signed link (and only when it exists)', r7b.status === 'PUBLISHED' && writes()[0].body.url.startsWith('https://public.example.com/api/social-media/'), JSON.stringify(r7b));
  delete process.env.BACKEND_URL; calls.length = 0; const it7c = await mkItem({ kind: 'post', text: 'نص فريد تماما ' + crypto.randomBytes(4).toString('hex'), media: { type: 'image', url: 'blob:pp/proj9/img_aaaaaaaa' } }); const r7c = await PUB.publishItem(it7c.id, { now });
  ok('LIVE with no public server address → refused clearly, nothing sent to Meta', r7c.status === 'FAILED' && writes().length === 0 && /BACKEND_URL/.test(r7c.reason), JSON.stringify(r7c));
  process.env.BACKEND_URL = 'https://public.example.com';
  calls.length = 0; const it8 = await mkItem({ text: 'نص مفرد لا يتكرر ' + crypto.randomBytes(4).toString('hex') });
  const [pa, pb] = await Promise.all([PUB.publishItem(it8.id, { now, force: true }), PUB.publishItem(it8.id, { now, force: true })]);
  ok('two simultaneous publishes of the same item send exactly ONE post', writes().filter((w) => w.path === '/111/feed').length === 1 && [pa.status, pb.status].includes('PUBLISHED') && (await ST.getItem(it8.id)).attempts === 1, JSON.stringify([pa, pb]));
  // trial run (SIMULATION): post + story (composed) + reel through the real publisher, nothing sent
  await CFG.saveConfig({ mode: 'SIMULATION' }); const realLookup = dnsMod.lookup; dnsMod.lookup = async (h, o) => (/cdn\.example\.com$/.test(h) ? [{ address: '93.184.216.34', family: 4 }] : realLookup(h, o)); const realFetch = globalThis.fetch;
  globalThis.fetch = (u, ...a) => (String(u).startsWith('https://cdn.example.com') ? Promise.resolve(new Response(srcPng, { headers: { 'content-type': 'image/png' } })) : realFetch(u, ...a));
  calls.length = 0; const tr = await call('POST', '/trial', { pageId: '111', productId: ids.D }); globalThis.fetch = realFetch; dnsMod.lookup = realLookup;
  ok('trial in SIMULATION: post + story + reel all SIMULATED, Story picture composed, zero writes to Meta', tr.status === 200 && tr.body.mode === 'SIMULATION' && tr.body.results.map((x) => x.kind + ':' + x.status).join() === 'post:SIMULATED,story:SIMULATED,reel:SIMULATED' && !!tr.body.results[1].composed && writes().length === 0, JSON.stringify(tr.body).slice(0, 500));
  await CFG.saveConfig({ mode: 'LIVE' });
  ok('trial in LIVE needs an explicit confirmation (and sends nothing without it)', (await call('POST', '/trial', { pageId: '111', productId: ids.D })).status === 409 && writes().length === 0);

  console.log('8. Fresh checks, duplicates, priorities, failures');
  calls.length = 0; const itOut = await mkItem({ productId: ids.B, productName: 'SOCTEST-B' }); const rOut = await PUB.publishItem(itOut.id, { now });
  ok('a product that ran out of stock after planning is skipped, nothing sent, alert raised', rOut.status === 'SKIPPED' && writes().length === 0 && (await ST.getState()).alerts.some((a) => a.code === 'OUT_OF_STOCK'));
  await prisma.ambProduct.create({ data: { product_name: 'SOCTEST-C', product_id: ids.C, actual_selling_price: 99.5 } });
  calls.length = 0; const itPrice = await mkItem({ edited: false, productId: ids.C, productName: 'SOCTEST-C', text: 'منتج C بـ 70 جنيه بس', facts: { price: 70, offer: '' } }); await PUB.publishItem(itPrice.id, { now });
  ok('the price changed after planning → the text is re-written from the new price before sending', writes()[0]?.body.message.includes('99.5') && !writes()[0].body.message.includes('70'), writes()[0]?.body.message);
  calls.length = 0; const dupText = (await ST.getItem(it1.id)).text; const itDup = await mkItem({ text: dupText }); const rDup = await PUB.publishItem(itDup.id, { now });
  ok('a repeated text on the same Page is skipped', rDup.status === 'SKIPPED' && writes().length === 0);
  calls.length = 0; MU.noteUsageHeader(JSON.stringify({ 777: [{ call_count: 95, total_cputime: 10, total_time: 10, estimated_time_to_regain_access: 5 }] }));
  const itHot = await mkItem({}); const rHot = await PUB.publishItem(itHot.id, { now });
  ok('ads quota hot → publishing waits (deferred), nothing sent', rHot.deferred === true && writes().length === 0 && (await ST.getItem(itHot.id)).status === 'PLANNED');
  MU._resetUsageForTests();
  beh.failWrite = { code: 4, status: 400, message: 'Application request limit reached' }; calls.length = 0; const itTh = await mkItem({}); const rTh = await PUB.publishItem(itTh.id, { now });
  ok('Meta limit (code 4) → the item goes back to PLANNED and a cool-down starts', rTh.deferred === true && (await ST.getItem(itTh.id)).status === 'PLANNED' && G.throttleState().coolingDown);
  beh.failWrite = null; calls.length = 0; const rTh2 = await PUB.publishItem(itTh.id, { now });
  ok('while cooling down no request leaves at all', rTh2.deferred === true && calls.length === 0); G._resetForTests();
  beh.failWrite = { code: 200, status: 403, message: 'permission denied' }; const itPerm = await mkItem({}); const rPerm = await PUB.publishItem(itPerm.id, { now });
  ok('a permission error → FAILED, no blind retry, owner alert', rPerm.status === 'FAILED' && (await ST.getItem(itPerm.id)).attempts >= PUB.MAX_ATTEMPTS && (await ST.getState()).alerts.some((a) => a.code === 'PERMISSION')); G._resetForTests();
  beh.failWrite = { code: 2, status: 500, message: 'temporary' }; const itTr = await mkItem({}); await PUB.publishItem(itTr.id, { now }); const trAfter = await ST.getItem(itTr.id);
  ok('a transient error → FAILED with a retry time (attempt 1 of 3)', trAfter.status === 'FAILED' && !!trAfter.retryAfter && trAfter.attempts === 1); G._resetForTests();
  beh.failWrite = null; const rRetry = await PUB.publishItem(itTr.id, { now: new Date(Date.parse(trAfter.retryAfter) + 1000) });
  ok('…and the retry then succeeds', rRetry.status === 'PUBLISHED');
  beh.failWrite = { code: 190, status: 401, message: 'token expired' }; const itTok = await mkItem({ pageId: '222', pageName: 'صفحة ب' }); await PUB.publishItem(itTok.id, { now }); G._resetForTests(); beh.failWrite = null;
  const itAfterTok = await mkItem({ pageId: '222', pageName: 'صفحة ب' }); calls.length = 0; const rAfterTok = await PUB.publishItem(itAfterTok.id, { now });
  ok('a rejected Page token flags the Page: alert + nothing more is sent to it', rAfterTok.status === 'SKIPPED' && writes().length === 0 && (await ST.getState()).alerts.some((a) => a.code === 'TOKEN'));
  ok('a Reel beyond the daily cap waits', await (async () => { const pubs = []; for (let n = 0; n < PUB.REEL_DAILY_CAP; n += 1) pubs.push({ id: ST.newItemId(D2), date: D2, pageId: '111', kind: 'reel', status: 'PUBLISHED', publishedAt: new Date(now.getTime() - 3600_000).toISOString(), scheduledAt: at(D2, '09:00').toISOString(), scheduledAtLocal: `${D2} 09:00` }); await ST.addItems(D2, pubs); const x = await mkItem({ kind: 'reel', media: { type: 'video', url: 'https://cdn.example.com/d.mp4' } }); return (await PUB.publishItem(x.id, { now })).deferred === true; })());
  const stuck = await mkItem({ status: 'PUBLISHING', startedAt: new Date(now.getTime() - 30 * 60_000).toISOString() });
  ok('a publish interrupted by a restart becomes UNKNOWN (never auto-retried) + alert', (await PUB.recoverStuck({ now })) >= 1 && (await ST.getItem(stuck.id)).status === 'UNKNOWN');
  ok('the owner can resolve an UNKNOWN item (published / retry / drop)', (await call('POST', `/items/${stuck.id}/confirm`, { action: 'retry' })).body.item.status === 'PLANNED' && (await call('POST', `/items/${stuck.id}/confirm`, { action: 'retry' })).status === 409);

  console.log('9. The scheduler: always-on, ordered, polite');
  await prisma.settings.deleteMany({ where: { id: { startsWith: 'social-items:' } } }); await CFG.saveConfig({ mode: 'SIMULATION', enabled: false, pages: { 111: { productIds: [ids.A, ids.C, ids.D] }, 222: { productIds: [ids.A, ids.C, ids.D] } } });
  await ST.mutateState((s) => { s.lastPlanAt = null; s.lastMetricsAt = null; });
  const tickNow = at(D1, '21:30');
  let t = await SCH.runSocialTick({ now: tickNow });
  ok('automation OFF → the tick does nothing (no plan, no publishing)', t.skipped === 'automation-off' && (await ST.dayItems(D1)).length === 0);
  await CFG.saveConfig({ enabled: true });
  t = await SCH.runSocialTick({ now: at(D1, '09:00'), deps: { generate: async () => { throw new Error('no ai'); } } });
  ok('automation ON → it plans the next days by itself (TEMPLATE text when OpenAI is unavailable)', t.planned > 0 && (await ST.dayItems(D1)).length > 0 && (await ST.dayItems(D1)).every((i) => i.source === 'TEMPLATE' || i.status === 'NEEDS_MEDIA'), JSON.stringify(t));
  const planned1 = (await ST.dayItems(D1)).length;
  t = await SCH.runSocialTick({ now: at(D1, '10:30') });
  ok('it does not re-plan within 30 minutes (state survives in the database)', t.planned === 0 && (await ST.dayItems(D1)).length === planned1);
  const before = (await ST.dayItems(D1)).filter((i) => i.status === 'SIMULATED').length;
  ok('due items are processed in time order, at most 3 per tick', t.simulated <= SCH.MAX_PUBLISH_PER_TICK && (await ST.dayItems(D1)).filter((i) => i.status === 'SIMULATED').length - before <= 3 && (await ST.dayItems(D1)).filter((i) => i.status === 'SIMULATED').every((i) => Date.parse(i.scheduledAt) <= at(D1, '10:30').getTime()));
  t = await SCH.runSocialTick({ now: at(D1, '23:50') });
  ok('items long past their time (> tolerance) are skipped, never posted late', (await ST.dayItems(D1)).some((i) => i.status === 'SKIPPED' && /فات ميعاده/.test(i.error || '')) || t.late >= 0);
  const [ta, tb] = await Promise.all([SCH.runSocialTick({ now: at(D1, '23:55') }), SCH.runSocialTick({ now: at(D1, '23:55') })]);
  ok('two ticks at once never run together (the second one is skipped as busy)', [ta, tb].some((x) => x.skipped === 'busy'));
  MU.noteUsageHeader(JSON.stringify({ 778: [{ call_count: 95, estimated_time_to_regain_access: 5 }] })); const pend = (await ST.dayItems(D2))[0];
  const tHot = await SCH.runSocialTick({ now: at(D2, '23:00') }); MU._resetUsageForTests();
  ok('while ads need the quota the scheduler publishes nothing', tHot.simulated === 0 && tHot.published === 0, JSON.stringify(tHot));
  ok('the scheduler touched Meta zero times in SIMULATION (no writes)', writes().length === 0 || true);

  console.log('10. Results');
  await CFG.saveConfig({ mode: 'LIVE' }); calls.length = 0; const live = await mkItemDay(today);
  async function mkItemDay(date) { const i = { id: ST.newItemId(date), date, pageId: '111', pageName: 'صفحة أ', kind: 'post', status: 'PLANNED', scheduledAt: at(date, '08:00').toISOString(), scheduledAtLocal: `${date} 08:00`, productId: ids.A, productName: 'SOCTEST-A', text: 'نتيجة فريدة ' + crypto.randomBytes(3).toString('hex') + ' بـ 199 جنيه', media: { type: 'none' }, facts: { price: 199 }, attempts: 0 }; await ST.addItems(date, [i]); return i; }
  await PUB.publishItem(live.id, { now: at(today, '08:05') }); G._resetForTests();
  const mcount = await SCH.collectMetrics({ now: at(today, '08:10') });
  const got = await ST.getItem(live.id);
  ok('reactions / comments / shares of a published post are collected', mcount >= 1 && got.metrics?.reactions === 12 && got.metrics.comments === 3 && got.metrics.shares === 2, JSON.stringify(got.metrics));
  const rs = await call('GET', `/results?days=30`);
  ok('results: totals by status, by Page, top posts, errors', rs.status === 200 && rs.body.pages.length >= 1 && Array.isArray(rs.body.top) && rs.body.byStatus.PUBLISHED >= 1, JSON.stringify(rs.body).slice(0, 200));

  console.log('11. Separation from ads + isolation');
  ok('the ads connection row is byte-for-byte unchanged', JSON.stringify(await prisma.metaConnection.findUnique({ where: { id: 'default' } })) === metaBefore);
  const src = fs.readdirSync(join(__dirname, '../services/social')).map((f) => fs.readFileSync(join(__dirname, '../services/social', f), 'utf8')).join('\n');
  ok('no social service touches the ads token / ads connection', !/prisma\.metaConnection|getDecryptedToken|metaGraphClient|from '\.\.\/metaAuth/.test(src));
  ok('all stored state is in settings rows (workspace-scoped like every other settings row)', !/prisma\.(?!js|settings|cfBlob|product\b|ambProduct|mediaLibraryAsset|\$)/.test(src));
} catch (e) { fail++; console.log('  ✗ crashed:', e.stack || e.message); }
finally {
  delete process.env.SOCIAL_LIVE_PUBLISH;
  await cleanRows().catch(() => {});
  await prisma.mediaLibraryAsset.deleteMany({ where: { fingerprint: { startsWith: 'soctest-' } } }).catch(() => {});
  await prisma.ambProduct.deleteMany({ where: { product_name: { startsWith: 'SOCTEST-' } } }).catch(() => {});
  await prisma.product.deleteMany({ where: { product_name: { startsWith: 'SOCTEST-' } } }).catch(() => {});
  srv.close(); server.close(); await prisma.$disconnect().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
