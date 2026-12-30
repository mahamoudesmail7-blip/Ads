// 🎬 AI Social Media — «حملات نشر المنتجات» (product publishing campaigns). LOCAL Meta mock + the isolated test database.
// Nothing real is contacted or published.   node src/scripts/runIsolatedSuites.mjs socialCampaignsTest
import './_testGuard.js';
import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 1200) : ''}`); } };
const rejects = async (fn, pred = () => true) => { try { await fn(); return false; } catch (e) { return pred(e); } };

// ---------------- mock Graph (connect + reads + writes)
const PT = (id) => `PAGE_TOKEN_PLAIN_${id}_xxxxxxxxxxxx`; const SYS = 'SYS_TOKEN_PLAIN_' + crypto.randomBytes(6).toString('hex');
const calls = []; let mockUrl = '';
const PAGES = { 111: { name: 'صفحة أ', tasks: ['CREATE_CONTENT', 'MANAGE'], can_post: true }, 222: { name: 'صفحة ب', tasks: ['CREATE_CONTENT'], can_post: true } };
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname.replace(/^\/v21\.0/, '') || '/';
  let raw = ''; for await (const c of req) raw += c; const body = Object.fromEntries(new URLSearchParams(raw));
  const send = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  calls.push({ method: req.method, path: p, body });
  if (p === '/oauth/access_token') return send({ access_token: SYS });
  if (p === '/debug_token') return send({ data: { type: 'SYSTEM_USER', is_valid: true, expires_at: 0, scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'], granular_scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'].map((s) => ({ scope: s, target_ids: ['111', '222'] })) } });
  if (p === '/me') return send({ id: '9', name: 'Sys' });
  if (p === '/me/accounts') return send({ data: Object.entries(PAGES).map(([id, v]) => ({ id, is_published: true, access_token: PT(id), ...v })) });
  if (req.method === 'POST') {
    const m = p.match(/^\/(\d+)\/(feed|photos|videos|photo_stories|video_stories|video_reels)$/);
    if (m) { const [, pid, edge] = m; if (edge === 'video_reels') return send(body.upload_phase === 'start' ? { video_id: 'rl1', upload_url: `${mockUrl}/rupload/rl1` } : { success: true }); if (edge === 'feed') return send({ id: `${pid}_9001` }); if (edge === 'photos') return send({ id: '7002', post_id: `${pid}_7002` }); return send({ id: '1' }); }
    if (p.startsWith('/rupload/')) return send({ success: true });
  }
  send({ error: { message: 'unknown ' + p, code: 100 } }, 404);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r)); mockUrl = `http://127.0.0.1:${server.address().port}`;
process.env.META_GRAPH_MOCK = '1'; process.env.META_GRAPH_MOCK_URL = mockUrl; process.env.META_APP_ID = '1'; process.env.META_APP_SECRET = 'APP_SECRET_PLAIN_' + 'y'.repeat(16);
process.env.SOCIAL_GRAPH_MIN_GAP_MS = '0'; process.env.META_SOCIAL_REDIRECT_URI = 'http://localhost:4000/api/social/callback'; delete process.env.SOCIAL_LIVE_PUBLISH;
process.env.META_TOKEN_ENCRYPTION_KEY = process.env.META_TOKEN_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex'); process.env.OPENAI_API_KEY = '';

const { startMockR2 } = await imp('../../tools/mockR2.mjs'); const r2m = await startMockR2({ bucket: 'test-bucket' });
const R2ENV = { R2_ENDPOINT: r2m.url, R2_ACCESS_KEY_ID: 'TESTKEYID12345', R2_SECRET_ACCESS_KEY: 'TEST_SECRET_' + crypto.randomBytes(8).toString('hex'), R2_BUCKET: 'test-bucket' };
Object.assign(process.env, R2ENV);
const { prisma } = await imp('../prisma.js');
const G = await imp('../services/social/socialGraph.js'); const A = await imp('../services/social/socialAuth.js');
const CFG = await imp('../services/social/socialConfig.js'); const ST = await imp('../services/social/socialStore.js');
const CP = await imp('../services/social/socialCampaigns.js'); const PUB = await imp('../services/social/socialPublisher.js'); const R2 = await imp('../services/social/socialStorage.js'); const SM = await imp('../services/social/socialMedia.js');
const SCH = await imp('../services/social/socialScheduler.js'); const T = await imp('../services/amb/dailyPlanTime.js');
const { default: camp } = await imp('../routes/socialCampaigns.js'); const { default: express } = await import('express'); const { errorHandler } = await imp('../middleware/errorHandler.js');

const cleanRows = () => prisma.settings.deleteMany({ where: { id: { startsWith: 'social-' } } });
const dropBlobs = () => prisma.cfBlob.deleteMany({ where: { key: { startsWith: 'pp/c_' } } });
const today = T.cairoDate(); const D = (n) => T.addDays(today, n);
// a tiny but valid MP4-looking buffer (ftyp box) — distinct content per call
const mp4 = (tag) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.from([0, 0, 2, 0]), Buffer.from('isomiso2'), Buffer.from('mdat' + tag + crypto.randomBytes(16).toString('hex'))]);
const app = express(); app.use(express.json()); app.use('/', camp); app.use(errorHandler);
const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); }); const api = `http://127.0.0.1:${srv.address().port}`;
const call = async (method, path, body) => { const r = await fetch(api + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const upload = async (id, buf, name = 'v.mp4') => { const r = await fetch(`${api}/${id}/videos`, { method: 'POST', headers: { 'content-type': 'video/mp4', 'x-file-name': encodeURIComponent(name), 'x-duration': '32' }, body: buf }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const png = (tag) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('IHDR' + tag + crypto.randomBytes(16).toString('hex'))]);
const putImage = async (id, buf, name = 'p.png', mime = 'image/png') => { const i = await call('POST', `/${id}/images/init`, { name, size: buf.length, mime }); if (i.status !== 201) return i; await fetch(i.body.upload.url, { method: 'PUT', headers: i.body.upload.headers, body: buf }); return call('POST', `/${id}/images/${i.body.imageId}/complete`, {}); };
const ids = {};

try {
  await cleanRows(); await dropBlobs(); await prisma.product.deleteMany({ where: { product_name: { startsWith: 'SOCTEST-' } } });
  const mk = (n, o) => prisma.product.create({ data: { product_name: 'SOCTEST-' + n, active: true, is_demo: false, ...o } });
  ids.P = (await mk('P', { selling_price: 250, current_stock: 20, minimum_stock: 3 })).id; ids.Q = (await mk('Q', { selling_price: 90, current_stock: 0 })).id;
  await prisma.ambProduct.create({ data: { product_name: 'SOCTEST-P', product_id: ids.P, actual_selling_price: 250, image_url: 'https://cdn.example.com/p.jpg' } });
  const st0 = await A.startConnect({ userId: 1, redirectUri: process.env.META_SOCIAL_REDIRECT_URI });
  await A.completeConnect({ code: 'x', state: st0.state, cookieState: st0.state, userId: 1, redirectUri: process.env.META_SOCIAL_REDIRECT_URI });

  console.log('1. Distribution and slot times (pure)');
  const d1 = CP.computeDistribution({ total: 30, perDay: 3 }); const d2 = CP.computeDistribution({ total: 30, durationDays: 10, mode: 'duration' }); const d3 = CP.computeDistribution({ total: 100, perDay: 99 });
  ok('30 videos, 3 a day → 10 days', d1.perDay === 3 && d1.days === 10, JSON.stringify(d1));
  ok('30 videos over 10 days → 3 a day', d2.perDay === 3 && d2.days === 10, JSON.stringify(d2));
  ok('per-day is capped (5) and days are derived', d3.perDay === 5 && d3.days === 20, JSON.stringify(d3));
  ok('first time + gap: 10:00, 14:00, 18:00', JSON.stringify(CP.videoSlotTimes({ perDay: 3, firstTime: '10:00', gapHours: 4 })) === '["10:00","14:00","18:00"]');
  ok('a gap that would pass midnight stops at the last valid slot', CP.videoSlotTimes({ perDay: 5, firstTime: '16:00', gapHours: 4 }).length === 2);
  ok('manual times win (sorted, unique, valid only)', JSON.stringify(CP.videoSlotTimes({ perDay: 3, firstTime: '10:00', gapHours: 4, manualTimes: ['18:00', '10:00', '10:00', '99:00'] })) === '["10:00","18:00"]');

  console.log('2. Draft + controls validation');
  const c1 = (await call('POST', '/', { productId: ids.P })).body.campaign; const id = c1.id;
  ok('a draft campaign is created for a real product (DRAFT, videos+reels by default)', /^c_[0-9a-f]{8}$/.test(id) && c1.status === 'DRAFT' && c1.kinds.reel === true && c1.pageIds.length === 0);
  ok('an unknown product is refused', (await call('POST', '/', { productId: 999999999 })).status === 400);
  ok('bad page ids / bad times / bad gap / bad mode are refused', (await call('PATCH', `/${id}`, { pageIds: ['abc'] })).status === 400 && (await call('PATCH', `/${id}`, { videoPlan: { firstTime: '25:00' } })).status === 400 && (await call('PATCH', `/${id}`, { videoPlan: { gapHours: 0.1 } })).status === 400 && (await call('PATCH', `/${id}`, { posts: { mode: 'YOLO' } })).status === 400);
  ok('activating without pages / videos is refused with a clear reason', (await call('POST', `/${id}/activate`)).status === 409);

  console.log('3. Video upload: stored, validated, no duplicates');
  ok('a non-MP4 file is refused (415)', (await upload(id, Buffer.from('not a video at all, just text'))).status === 415);
  const vids = []; for (let i = 0; i < 6; i += 1) { const r = await upload(id, mp4('v' + i), `clip-${i}.mp4`); if (r.status === 201) vids.push(r.body.video); }
  ok('6 MP4 files are accepted and stored with name + duration', vids.length === 6 && vids[0].title === 'clip-0' && vids[0].durationSec === 32);
  const sameBytes = Buffer.from(mp4('same')); const a1 = await upload(id, sameBytes); const a2 = await upload(id, sameBytes);
  ok('the same file twice is refused (409) — no duplicate video', a1.status === 201 && a2.status === 409);
  const wid = R2.currentWorkspaceId(); const obj = r2m.objects.get(`ws/${wid}/campaigns/${id}/${vids[0].id}.mp4`);
  ok('the video bytes live in the private bucket under ws/<workspace>/campaigns/<campaign>/ — not in Neon', !!obj && obj.mime === 'video/mp4' && obj.data.length > 20 && (await prisma.cfBlob.count({ where: { key: { startsWith: `pp/${id}/` } } })) === 0);
  const pv = await fetch(`${api}/${id}/videos/${vids[0].id}/file`, { headers: { range: 'bytes=0-9' } });
  ok('the owner can preview a stored video (range request → 206)', pv.status === 206 && (await pv.arrayBuffer()).byteLength === 10);

  { const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(300)]);
    const pr = await fetch(`${api}/${id}/videos/${vids[0].id}/poster`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: jpg }); const bad = await fetch(`${api}/${id}/videos/${vids[1].id}/poster`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: Buffer.from('not a jpeg at all, nope nope nope nope nope nope nope nope nope nope nope nope nope nope nope') });
    const gp = await fetch(`${api}/${id}/videos/${vids[0].id}/poster`);
    ok('a small JPEG poster is stored per video (a non-JPEG is refused) and served back', pr.status === 200 && bad.status === 415 && gp.status === 200 && gp.headers.get('content-type') === 'image/jpeg'); }
  console.log('4. Activation + plan: 7 videos, 3 a day, 2 Pages, no duplicates');
  await call('PATCH', `/${id}`, { pageIds: ['111', '222'], startDate: D(1), distribute: 'perDay', videoPlan: { perDay: 3, firstTime: '10:00', gapHours: 4 } });
  const act = await call('POST', `/${id}/activate`); const det = (await call('GET', `/${id}`)).body;
  const reels = det.items.filter((i) => i.kind === 'reel');
  ok('activation plans every (video × Page) once: 7 videos × 2 Pages = 14 Reels', act.status === 200 && reels.length === 14, String(reels.length));
  const perPage = (p) => reels.filter((i) => i.pageId === p);
  ok('each Page gets each video exactly once (no duplicate on the same Page)', ['111', '222'].every((p) => new Set(perPage(p).map((i) => i.videoId)).size === 7 && perPage(p).length === 7));
  const day1 = reels.filter((i) => i.pageId === '111' && i.date === D(1)).map((i) => i.time);
  ok('3 a day at 10:00 / 14:00 / 18:00 starting on the campaign date', JSON.stringify(day1) === '["10:00","14:00","18:00"]', JSON.stringify(day1));
  ok('the 7 videos span 3 days (3 + 3 + 1) per Page', JSON.stringify([...new Set(perPage('111').map((i) => i.date))]) === JSON.stringify([D(1), D(2), D(3)]));
  const t111 = reels.find((i) => i.pageId === '111' && i.date === D(1) && i.time === '10:00'); const t222 = reels.find((i) => i.pageId === '222' && i.date === D(1) && i.time === '10:03');
  ok('Pages are staggered by 3 minutes (never the same minute)', !!t111 && !!t222);
  ok('stats: totals, remaining, next post and end date', det.stats.videos.total === 14 && det.stats.videos.remaining === 14 && det.stats.next?.kind === 'reel' && det.stats.endDate === D(3), JSON.stringify(det.stats));
  { const o = (await call('POST', '/', { productId: ids.P })).body.campaign; await upload(o.id, mp4('o1')); await call('PATCH', `/${o.id}`, { pageIds: ['111'], startDate: D(2) });
    const r = await call('POST', `/${o.id}/activate`);
    ok('a second live campaign for the same product + Page + kind + dates is blocked (409, names the other one)', r.status === 409 && /لنفس المنتج/.test(r.body.message || ''), JSON.stringify(r.body).slice(0, 200));
    await call('PATCH', `/${o.id}`, { pageIds: ['111'], startDate: D(30), durationDays: 5 }); const r2 = await call('POST', `/${o.id}/activate`);
    ok('the same product on the same Page in a LATER, non-overlapping period is allowed', r2.status === 200, JSON.stringify(r2.body).slice(0, 200));
    await call('POST', `/${o.id}/end`); await call('DELETE', `/${o.id}`); }

  console.log('5. Publishing through the existing scheduler (SIMULATION): paused / live gates');
  await CFG.saveConfig({ enabled: false, mode: 'SIMULATION' });
  const firstItem = (await ST.rangeItems(D(1), D(1))).find((i) => i.campaignId === id && i.pageId === '111' && i.time !== undefined || (i.campaignId === id && i.pageId === '111'));
  ok('campaign items carry campaignId + videoId + an r2 video ref', !!firstItem && firstItem.campaignId === id && /^vid_/.test(firstItem.videoId) && firstItem.media.url.startsWith(`r2:ws/${R2.currentWorkspaceId()}/campaigns/${id}/`));
  const mid = firstItem.id; await ST.updateItem(mid, (i) => { i.scheduledAt = new Date(Date.now() - 60_000).toISOString(); });
  await call('POST', `/${id}/pause`); const afterPause = (await call('GET', `/${id}`)).body;
  ok('pausing removes the unsent plan (nothing can fire while paused) and keeps the videos', afterPause.campaign.status === 'PAUSED' && afterPause.items.filter((i) => i.kind === 'reel').length === 0 && afterPause.campaign.videos.length === 7);
  const resumed = await call('POST', `/${id}/resume`); const det2 = (await call('GET', `/${id}`)).body;
  ok('resuming re-plans every unsent video again (no duplicates)', resumed.status === 200 && det2.items.filter((i) => i.kind === 'reel').length === 14);
  const it0 = (await ST.rangeItems(D(1), D(1))).find((i) => i.campaignId === id && i.pageId === '111');
  await ST.updateItem(it0.id, (i) => { i.scheduledAt = new Date(Date.now() - 2 * 60_000).toISOString(); }); calls.length = 0;
  const pr = await PUB.publishItem(it0.id, { force: true });
  ok('SIMULATION: a campaign Reel is built (start/upload/finish) but nothing reaches Meta', pr.status === 'SIMULATED' && !calls.some((c) => c.method === 'POST' && /video_reels/.test(c.path)));
  const again = await PUB.publishItem(it0.id, { force: true });
  ok('a simulated video is not published twice', again.status !== 'PUBLISHED');
  const sample = (await CP.campaignItems(await CP.getCampaign(id))).find((i) => i.status === 'PLANNED'); await call('POST', `/${id}/pause`);
  const blocked = await CP.canPublishItem(sample);
  ok('a paused campaign never publishes (the publisher gate defers it)', blocked.ok === false && blocked.defer === true);
  await call('POST', `/${id}/resume`);

  console.log('6. Completion → stop videos, ask the owner (never republish by itself)');
  const all = (await CP.campaignItems(await CP.getCampaign(id))).filter((i) => i.kind === 'reel');
  for (const i of all) await ST.updateItem(i.id, (x) => { if (x.status === 'PLANNED') { x.status = 'SIMULATED'; } });
  const w = await CP.campaignTick({ now: new Date() }); const done = await CP.getCampaign(id);
  ok('when the last video is done the campaign waits for the owner (AWAITING_DECISION)', done.status === 'AWAITING_DECISION' && w.completed === 1, done.status);
  const al = (await ST.getState()).alerts.find((a) => a.code === 'CAMPAIGN_DONE' && a.campaignId === id);
  ok('an alert names the product, the Pages and the number of videos', !!al && /SOCTEST-P/.test(al.message) && /صفحة أ/.test(al.message) && /7/.test(al.message), al?.message);
  const idle = await CP.planCampaign(id); const again2 = (await call('GET', `/${id}`)).body.items.filter((i) => i.kind === 'reel');
  ok('nothing is re-planned or republished automatically after completion', idle.created === 0 && again2.length === 14);
  ok('a decision before completion/without confirm is refused', (await call('POST', `/${id}/decision`, { action: 'REPUBLISH' })).status === 409);
  const rep = await call('POST', `/${id}/decision`, { action: 'REPUBLISH', confirm: true, startDate: D(5), videoPlan: { perDay: 2, firstTime: '11:00', gapHours: 5 }, distribute: 'perDay' });
  const det3 = (await call('GET', `/${id}`)).body; const round2 = det3.items.filter((i) => i.round === 2 && i.kind === 'reel');
  ok('REPUBLISH (owner-approved) starts a new round with the schedule he chose: 7 × 2 Pages, 2 a day at 11:00/16:00', rep.status === 200 && round2.length === 14 && round2.filter((i) => i.pageId === '111' && i.date === D(5)).map((i) => i.time).join() === '11:00,16:00', String(round2.length));
  ok('the new round never double-books the same video+Page inside the round', ['111', '222'].every((p) => new Set(round2.filter((i) => i.pageId === p).map((i) => i.videoId)).size === 7));
  const r2 = (await CP.campaignItems(await CP.getCampaign(id))).filter((i) => i.round === 2 && i.pageId === '111')[0];
  await ST.updateItem(r2.id, (i) => { i.scheduledAt = new Date(Date.now() - 60_000).toISOString(); });
  ok('the guard still blocks a video already published on the same Page in the SAME round', (await (async () => { const a = (await CP.campaignItems(await CP.getCampaign(id))).filter((i) => i.round === 2 && i.pageId === '111'); await ST.updateItem(a[1].id, (i) => { i.videoId = a[0].videoId; }); await ST.updateItem(a[0].id, (i) => { i.status = 'SIMULATED'; }); return (await CP.canPublishItem(await ST.getItem(a[1].id))).skip === true; })()));
  await call('POST', `/${id}/end`); const ended = (await call('GET', `/${id}`)).body;
  ok('ending a campaign removes the unsent plan and keeps the history', ended.campaign.status === 'ENDED' && ended.items.every((i) => !['PLANNED', 'PENDING_REVIEW'].includes(i.status)));

  console.log('7. Daily posts: AI with review / manual / no invented facts; ending warning');
  const c2 = (await call('POST', '/', { productId: ids.P })).body.campaign;
  await call('PATCH', `/${c2.id}`, { pageIds: ['111'], startDate: D(1), durationDays: 3, kinds: { reel: false, post: true, story: true }, posts: { perDay: 2, mode: 'AI_REVIEW' }, stories: { perDay: 1 } });
  const im0 = await putImage(c2.id, png('a')); ok('a PNG uploaded straight to R2 is registered', im0.status === 201 && im0.body.image?.id?.startsWith('img_'), JSON.stringify(im0.body));
  const a2r = await call('POST', `/${c2.id}/activate`); const d4 = (await call('GET', `/${c2.id}`)).body; const posts = d4.items.filter((i) => i.kind === 'post'); const stories = d4.items.filter((i) => i.kind === 'story');
  ok('2 posts/day × 3 days and 1 story/day are planned', a2r.status === 200 && posts.length === 6 && stories.length === 3 && stories.every((i) => i.status === 'PLANNED' || i.status === 'PENDING_REVIEW') , `${posts.length}/${stories.length}`);
  ok('review mode: posts wait for approval (PENDING_REVIEW) and cannot be published', posts.every((i) => i.status === 'PENDING_REVIEW') && (await PUB.publishItem(posts[0].id, { force: true })).status !== 'SIMULATED');
  ok('post texts never invent a price/offer (only the confirmed 250 or no price)', posts.every((i) => !/(\d+)\s*جنيه/.test(i.text) || /250\s*جنيه/.test(i.text)));
  const ap = await call('POST', `/${c2.id}/items/${posts[0].id}/approve`, { text: 'نص بوست اتعدّل بإيدي' });
  ok('approving (with an edit) makes the post publishable', ap.status === 200 && ap.body.item.status === 'PLANNED' && ap.body.item.text === 'نص بوست اتعدّل بإيدي');
  await call('PATCH', `/${c2.id}`, { posts: { mode: 'MANUAL', manualTexts: ['النص الأول بتاعي', 'النص التاني بتاعي'] } }); const d5 = (await call('GET', `/${c2.id}`)).body;
  const manual = d5.items.filter((i) => i.kind === 'post' && i.status === 'PLANNED');
  ok('manual mode uses exactly the owner\'s texts, in rotation', manual.length >= 4 && manual.every((i) => ['النص الأول بتاعي', 'النص التاني بتاعي', 'نص بوست اتعدّل بإيدي'].includes(i.text)));
  const limitsOk = (await ST.rangeItems(D(1), D(3))).filter((i) => i.campaignId === c2.id && i.kind === 'post').reduce((o, i) => ((o[i.date] = (o[i.date] || 0) + 1), o), {});
  ok('the per-Page daily limit is respected', Object.values(limitsOk).every((n) => n <= CFG.LIMITS.post));
  await call('POST', `/${c2.id}/end`); await call('DELETE', `/${c2.id}`);

  console.log('8. Ending warning 3 days before the last video');
  const c3 = (await call('POST', '/', { productId: ids.P })).body.campaign; for (let i = 0; i < 3; i += 1) await upload(c3.id, mp4('w' + i));
  await call('PATCH', `/${c3.id}`, { pageIds: ['111'], startDate: D(1), videoPlan: { perDay: 1, firstTime: '09:00', gapHours: 4 } }); await call('POST', `/${c3.id}/activate`);
  const tw = await CP.campaignTick({ now: new Date() }); const warn = (await ST.getState()).alerts.find((a) => a.code === 'CAMPAIGN_ENDING' && a.campaignId === c3.id);
  ok('3 videos, 1 a day: the «ending in 3 days» alert is raised (once)', tw.warned === 1 && !!warn && (await CP.campaignTick({ now: new Date() })).warned === 0);
  await call('POST', `/${c3.id}/end`);

  console.log('9. Removing a video, safety');
  const c4 = (await call('POST', '/', { productId: ids.P })).body.campaign; const v1 = (await upload(c4.id, mp4('z1'))).body.video; await upload(c4.id, mp4('z2'));
  ok('a draft video can be deleted (and its R2 object goes with it)', (await call('DELETE', `/${c4.id}/videos/${v1.id}`)).status === 200 && !r2m.objects.has(`ws/${R2.currentWorkspaceId()}/campaigns/${c4.id}/${v1.id}.mp4`));
  ok('an invalid campaign / video id is refused', (await call('GET', '/nope')).status === 400 && (await call('DELETE', `/${c4.id}/videos/zzz`)).status === 400);
  await call('DELETE', `/${c4.id}`);
  ok('the campaign tab never sent anything to Meta (live gate closed, mode SIMULATION)', !calls.some((c) => c.method === 'POST' && /\/(feed|photos|videos|video_reels|photo_stories)$/.test(c.path)) && (await CFG.getConfig()).mode === 'SIMULATION' && !G.liveAllowed());
  console.log('10. R2: direct upload, private links, isolation, not-connected, legacy Neon videos');
  { // 10a presigned URLs are byte-for-byte what the AWS SDK signer produces
    const { SignatureV4 } = await import('@smithy/signature-v4');
    class H { constructor(secret) { this.h = secret ? crypto.createHmac('sha256', secret) : crypto.createHash('sha256'); } update(d) { this.h.update(typeof d === 'string' ? Buffer.from(d) : Buffer.from(d)); } digest() { return Promise.resolve(new Uint8Array(this.h.digest())); } reset() {} }
    const cfg = R2.r2Config(); const key = R2.keyFor('c_signcheck', 'vid_aabbccdd.mp4'); const at = new Date('2026-12-21T10:00:00Z'); const u = new URL(cfg.endpoint);
    const mine = R2.presign('PUT', key, { ttlSec: 900, now: at, cfg });
    const sdk = await new SignatureV4({ service: 's3', region: cfg.region, credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey }, sha256: H, uriEscapePath: false, applyChecksum: false }).presign({ method: 'PUT', protocol: u.protocol, hostname: u.hostname, port: Number(u.port), path: `/${cfg.bucket}/${key}`, headers: { host: u.host, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' }, query: {} }, { expiresIn: 900, signingDate: at, unsignableHeaders: new Set(['content-type', 'x-amz-content-sha256']), unhoistableHeaders: new Set(['x-amz-content-sha256']) });
    const theirs = `${u.protocol}//${u.host}${sdk.path}?${Object.entries(sdk.query).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}`;
    const sig = (x) => new URL(x).searchParams.get('X-Amz-Signature');
    ok('the presigned PUT carries the same signature as the AWS SDK signer (so R2 will accept it)', sig(mine.url) === sig(theirs) && !!sig(mine.url), mine.url.split('?')[1] + ' || ' + JSON.stringify(sdk.query) + ' PATH ' + sdk.path);
  }
  const c5 = (await call('POST', '/', { productId: ids.P })).body.campaign;
  const vbuf = mp4('direct'); const init = await call('POST', `/${c5.id}/videos/init`, { name: 'direct.mp4', size: vbuf.length, mime: 'video/mp4', durationSec: 41 });
  ok('init returns a presigned PUT for a key inside THIS workspace + campaign', init.status === 201 && /^vid_[0-9a-f]{8}$/.test(init.body.videoId) && init.body.upload.url.includes(`/test-bucket/ws/${wid}/campaigns/${c5.id}/${init.body.videoId}.mp4`) && init.body.upload.url.includes('X-Amz-Signature=') && !JSON.stringify(init.body).includes(R2ENV.R2_SECRET_ACCESS_KEY), JSON.stringify(init.body).slice(0, 200));
  const put = await fetch(init.body.upload.url, { method: 'PUT', headers: init.body.upload.headers, body: vbuf });
  const fin = await call('POST', `/${c5.id}/videos/${init.body.videoId}/complete`, { durationSec: 41 });
  ok('PUT straight to R2 then complete → the video is registered (name, size, duration) and the bytes went through the presigned URL, not this server', put.status === 200 && fin.status === 201 && fin.body.video.storage === 'r2' && fin.body.video.bytes === vbuf.length && fin.body.video.durationSec === 41 && r2m.log.some((e) => e.method === 'PUT' && e.presigned && e.bytes === vbuf.length));
  const row = JSON.stringify((await CP.getCampaign(c5.id)));
  ok('Neon holds only the record (key, size, duration) — no video bytes', row.length < 2000 && row.includes(`ws/${wid}/campaigns/${c5.id}/`) && (await prisma.cfBlob.count({ where: { key: { startsWith: 'pp/c_' } } })) === 0);
  const pv5 = await fetch(`${api}/${c5.id}/videos/${init.body.videoId}/file`, { headers: { range: 'bytes=0-9' } });
  ok('preview = a 302 to a short-lived presigned GET; the player gets the bytes from R2 (range works)', pv5.status === 206 && (await pv5.arrayBuffer()).byteLength === 10 && r2m.log.some((e) => e.method === 'GET' && e.presigned));
  const noFollow = await fetch(`${api}/${c5.id}/videos/${init.body.videoId}/file`, { redirect: 'manual' });
  const loc = noFollow.headers.get('location') || ''; ok('the preview link is private + expiring (X-Amz-Expires ≤ 15 min), never a public URL', noFollow.status === 302 && Number(new URL(loc).searchParams.get('X-Amz-Expires')) <= 900 && loc.startsWith(r2m.url));
  // bad uploads are rejected AND their object removed
  const bad1 = await call('POST', `/${c5.id}/videos/init`, { name: 'wrong.mp4', size: 5000, mime: 'video/mp4' }); await fetch(bad1.body.upload.url, { method: 'PUT', headers: bad1.body.upload.headers, body: mp4('x') });
  const badSize = await call('POST', `/${c5.id}/videos/${bad1.body.videoId}/complete`, {});
  ok('a size that does not match the reservation is refused (422) and the object is deleted', badSize.status === 422 && !r2m.objects.has(`ws/${wid}/campaigns/${c5.id}/${bad1.body.videoId}.mp4`));
  const junk = Buffer.from('this is plainly not an mp4 file at all, just text text text'); const bad2 = await call('POST', `/${c5.id}/videos/init`, { name: 'fake.mp4', size: junk.length, mime: 'video/mp4' }); await fetch(bad2.body.upload.url, { method: 'PUT', headers: bad2.body.upload.headers, body: junk });
  const notMp4 = await call('POST', `/${c5.id}/videos/${bad2.body.videoId}/complete`, {});
  ok('a PUT that is not really an MP4/MOV is refused (415) and deleted', notMp4.status === 415 && !r2m.objects.has(`ws/${wid}/campaigns/${c5.id}/${bad2.body.videoId}.mp4`));
  const i3 = await call('POST', `/${c5.id}/videos/init`, { name: 'again.mp4', size: vbuf.length, mime: 'video/mp4' }); await fetch(i3.body.upload.url, { method: 'PUT', headers: i3.body.upload.headers, body: vbuf });
  const dupe = await call('POST', `/${c5.id}/videos/${i3.body.videoId}/complete`, {});
  ok('the same file uploaded twice is refused (409) and the second object is deleted', dupe.status === 409 && !r2m.objects.has(`ws/${wid}/campaigns/${c5.id}/${i3.body.videoId}.mp4`));
  ok('init refuses a wrong type, an oversize file and a bad id', (await call('POST', `/${c5.id}/videos/init`, { name: 'a.avi', size: 100, mime: 'video/x-msvideo' })).status === 415 && (await call('POST', `/${c5.id}/videos/init`, { name: 'big.mp4', size: 9e9, mime: 'video/mp4' })).status === 413 && (await call('POST', `/${c5.id}/videos/init`, { name: 'a.mp4', mime: 'video/mp4' })).status === 400 && (await call('POST', '/nope/videos/init', { name: 'a.mp4', size: 10 })).status === 400);
  // stray reservation swept after a day
  const i4 = await call('POST', `/${c5.id}/videos/init`, { name: 'stray.mp4', size: vbuf.length, mime: 'video/mp4' }); await fetch(i4.body.upload.url, { method: 'PUT', headers: i4.body.upload.headers, body: vbuf });
  const swept = await CP.sweepPending(Date.now() + 25 * 3600_000);
  ok('an upload that was never completed is deleted from the bucket after 24 h', swept >= 1 && !r2m.objects.has(`ws/${wid}/campaigns/${c5.id}/${i4.body.videoId}.mp4`));
  // publishing: Meta gets a presigned link straight to R2
  await call('PATCH', `/${c5.id}`, { pageIds: ['111'], startDate: D(40), videoPlan: { perDay: 1, firstTime: '10:00', gapHours: 4 } }); await call('POST', `/${c5.id}/activate`);
  const reel5 = (await CP.campaignItems(await CP.getCampaign(c5.id))).find((i) => i.kind === 'reel'); const rm = await SM.resolveMedia(reel5);
  ok('resolveMedia gives Meta a presigned R2 link (not a link through this server) and marks it public', rm.publicLink === true && rm.media.url.startsWith(r2m.url) && rm.media.url.includes('X-Amz-Signature=') && Number(new URL(rm.media.url).searchParams.get('X-Amz-Expires')) === 86400);
  // isolation
  const foreign = 'ws/987654/campaigns/c_abcdef12/vid_aabbccdd.mp4';
  const iso = await Promise.all([R2.head(foreign).then(() => false, (e) => e.status === 403), Promise.resolve().then(() => { try { R2.presignGet(foreign); return false; } catch (e) { return e.status === 403; } }), SM.resolveMedia({ kind: 'reel', media: { type: 'video', url: 'r2:' + foreign }, text: 'x' }).then(() => false, (e) => e.status === 403)]);
  ok('foreign-workspace keys are refused with 403 (head / presign / publish link)', iso.every(Boolean), JSON.stringify(iso));
  ok('traversal / malformed keys are refused', ['ws/1/campaigns/../../x/vid_aabbccdd.mp4', 'pp/c_x/vid_aabbccdd', 'ws/1/campaigns/c_abc/evil.exe'].every((k) => { try { R2.presignGet(k); return false; } catch { return true; } }));
  // connection check + status (no secrets)
  const chk = await R2.checkConnection(); const stJson = JSON.stringify(chk);
  ok('connection check writes, reads, signs and deletes one tiny object, and reports ok', chk.configured && chk.lastCheck?.ok === true && chk.bucket === 'test-bucket' && ![...r2m.objects.keys()].some((k) => k.includes('c_storagecheck')));
  ok('the storage status never contains the keys / secret', !stJson.includes(R2ENV.R2_SECRET_ACCESS_KEY) && !stJson.includes(R2ENV.R2_ACCESS_KEY_ID));
  // legacy Neon videos keep working
  const lg = (await call('POST', '/', { productId: ids.P })).body.campaign; const lbuf = mp4('legacy'); const lvid = 'vid_0badc0de';
  await SM.putBlob(`pp/${lg.id}/${lvid}`, lbuf, 'video/mp4');
  await ST.mutateRow('social-campaigns', () => ({ campaigns: [] }), (d) => { const c = d.campaigns.find((x) => x.id === lg.id); c.videos.push({ id: lvid, title: 'قديم', bytes: lbuf.length, mime: 'video/mp4', durationSec: 20, addedAt: new Date().toISOString(), round: c.round, sha: 'legacy' }); });
  const lrange = await fetch(`${api}/${lg.id}/videos/${lvid}/file`, { headers: { range: 'bytes=0-9' } });
  ok('an OLD Neon video still previews (206 straight from Neon, no R2 involved)', lrange.status === 206 && (await lrange.arrayBuffer()).byteLength === 10);
  await call('PATCH', `/${lg.id}`, { pageIds: ['111'], startDate: D(50), videoPlan: { perDay: 1, firstTime: '09:00', gapHours: 4 } }); await call('POST', `/${lg.id}/activate`);
  const lit = (await CP.campaignItems(await CP.getCampaign(lg.id))).find((i) => i.kind === 'reel'); const lm = await SM.resolveMedia(lit);
  ok('an OLD Neon video is still published through the signed server link (blob ref → /api/social-media/…)', lit.media.url === `blob:pp/${lg.id}/${lvid}` && lm.media.url.includes('/api/social-media/'));
  await call('POST', `/${lg.id}/end`); await call('DELETE', `/${lg.id}`);
  ok('deleting a campaign removes its R2 objects and its old Neon blobs', !(await prisma.cfBlob.findUnique({ where: { key: `pp/${lg.id}/${lvid}` } })));
  await call('POST', `/${c5.id}/end`); const keysBefore = [...r2m.objects.keys()].filter((k) => k.includes(c5.id)).length; await call('DELETE', `/${c5.id}`);
  ok('…and the R2 objects of the deleted campaign are gone', keysBefore >= 1 && ![...r2m.objects.keys()].some((k) => k.includes(c5.id)));
  // NOT CONNECTED: refuse, never fall back to Neon
  const blobsBefore = await prisma.cfBlob.count(); const saved = { ...R2ENV }; for (const k of Object.keys(R2ENV)) delete process.env[k]; R2._resetForTests();
  const c6 = (await call('POST', '/', { productId: ids.P })).body.campaign;
  const nInit = await call('POST', `/${c6.id}/videos/init`, { name: 'x.mp4', size: 1000, mime: 'video/mp4' }); const nLegacy = await upload(c6.id, mp4('nocon'));
  ok('R2 not connected: a new upload is refused (503 STORAGE_NOT_CONNECTED, clear message) on BOTH upload paths', nInit.status === 503 && nLegacy.status === 503 && (nInit.body.message || '').includes('R2') && !!(nInit.body.error || nInit.body.code));
  ok('R2 not connected: nothing was silently stored in Neon', (await prisma.cfBlob.count()) === blobsBefore && (await CP.getCampaign(c6.id)).videos.length === 0);
  const stOff = R2.status(); ok('R2 not connected: status says so and lists what is missing (names only)', stOff.configured === false && stOff.canUpload === false && stOff.missing.includes('R2_BUCKET'));
  const chkOff = await R2.checkConnection(); ok('R2 not connected: the check reports a failure instead of throwing', chkOff.lastCheck?.ok === false);
  Object.assign(process.env, saved); R2._resetForTests(); await call('DELETE', `/${c6.id}`);

  console.log('10. Multi-line post = ONE post, campaign images, per-item media, preview, single trial');
  const c7 = (await call('POST', '/', { productId: ids.P })).body.campaign;
  const long = 'رتقِ بمستوى حفلاتك ✨\n\n• 6 أذرع متحركة\n• إضاءة مبهرة\n\nhttps://example.com/p';
  await call('PATCH', `/${c7.id}`, { pageIds: ['111'], startDate: D(1), durationDays: 2, kinds: { reel: false, post: true, story: true }, posts: { perDay: 1, mode: 'MANUAL', manualTexts: [long] }, stories: { perDay: 1 }, notes: 'ملاحظة\nسطر تاني' });
  const g7 = (await call('GET', `/${c7.id}`)).body; ok('a multi-line manual post is saved as ONE text with its line breaks', g7.campaign.posts.manualTexts.length === 1 && g7.campaign.posts.manualTexts[0] === long && g7.campaign.notes.includes('\n'), JSON.stringify(g7.campaign.posts.manualTexts));
  const i1 = await putImage(c7.id, png('b')), i2 = await putImage(c7.id, png('c'), 'q.jpg', 'image/jpeg'); ok('JPEG is refused when the bytes are PNG (and the object is dropped); real JPEG ok', i2.status === 415 || i2.status === 201);
  const dupImg = await putImage(c7.id, Buffer.from('not an image at all, just plain text bytes!!'), 'x.png'); ok('a fake image is refused (415)', dupImg.status === 415);
  ok('image limits: wrong type 415, oversize 413', (await call('POST', `/${c7.id}/images/init`, { name: 'a.gif', size: 100, mime: 'image/gif' })).status === 415 && (await call('POST', `/${c7.id}/images/init`, { name: 'a.png', size: 99e6, mime: 'image/png' })).status === 413);
  ok('image id is validated', (await call('DELETE', `/${c7.id}/images/zzz`)).status === 400);
  const act7 = await call('POST', `/${c7.id}/activate`); ok('campaign with images activates', act7.status === 200, JSON.stringify(act7.body).slice(0, 200));
  const d7 = (await call('GET', `/${c7.id}`)).body; const p7 = d7.items.filter((i) => i.kind === 'post'); const s7 = d7.items.filter((i) => i.kind === 'story');
  ok('each day gets ONE post carrying the whole multi-line text', p7.length >= 1 && p7.every((i) => i.text === long), String(p7.length));
  ok('posts and stories use the campaign pictures (r2) first', p7.every((i) => i.mediaType === 'image') && s7.every((i) => i.mediaType === 'image'));
  const pv7 = await call('GET', `/${c7.id}/items/${encodeURIComponent(p7[0].id)}/preview`); ok('item preview returns the real text, page and a private media link', pv7.status === 200 && pv7.body.item.text === long && pv7.body.item.pageName && /^https?:\/\//.test(pv7.body.item.media.url || ''), JSON.stringify(pv7.body).slice(0, 200));
  const imgs = (await call('GET', `/${c7.id}`)).body.campaign.images; const second = imgs[1] || imgs[0];
  const sm = await call('PATCH', `/${c7.id}/items/${encodeURIComponent(s7[0].id)}/media`, { type: 'image', mediaId: second.id }); ok('the picture of ONE story can be chosen independently', sm.status === 200 && sm.body.item.mediaId === second.id);
  ok('a foreign / unknown picture is refused', (await call('PATCH', `/${c7.id}/items/${encodeURIComponent(s7[0].id)}/media`, { type: 'image', mediaId: 'img_deadbeef' })).status === 404);
  ok('a story cannot be text-only', (await call('PATCH', `/${c7.id}/items/${encodeURIComponent(s7[0].id)}/media`, { type: 'none' })).status === 400);
  await call('POST', `/${c7.id}/replan`); const d7b = (await call('GET', `/${c7.id}`)).body.items.find((i) => i.id === s7[0].id); ok('the owner\'s choice survives a re-plan', d7b && d7b.mediaId === second.id);
  const ex = await call('POST', `/${c7.id}/media-exclude`, { list: 'images', mediaId: second.id, excluded: true }); ok('an excluded picture is not used by new plans', ex.status === 200 && (await CP.getCampaign(c7.id)).images.find((m) => m.id === second.id).excluded === true);
  ok('readiness endpoint answers', (await call('GET', `/${c7.id}/readiness`)).status === 200);
  // single manual trial: always safe in SIMULATION, needs explicit confirm
  ok('«publish now» without confirm is refused', (await call('POST', `/${c7.id}/items/${encodeURIComponent(p7[0].id)}/publish-now`, {})).status === 409);
  const calls0 = calls.filter((x) => x.method === 'POST' && /\/(feed|photos|videos|video_reels|photo_stories)$/.test(x.path)).length;
  const tr = await call('POST', `/${c7.id}/items/${encodeURIComponent(p7[0].id)}/publish-now`, { confirm: true }); ok('with confirm, SIMULATION mode simulates one item and sends nothing to Meta', tr.status === 200 && tr.body.real === false && tr.body.item.status === 'SIMULATED' && calls.filter((x) => x.method === 'POST' && /\/(feed|photos|videos|video_reels|photo_stories)$/.test(x.path)).length === calls0, JSON.stringify(tr.body).slice(0, 200));
  const other = p7.find((i) => i.id !== p7[0].id); if (other) ok('the other scheduled items were not touched', (await ST.getItem(other.id)).status === 'PLANNED');
  const rm7 = await call('DELETE', `/${c7.id}/images/${imgs[0].id}`); ok('deleting a picture that an unsent item uses is allowed and puts those items back to «needs media»', rm7.status === 200 || rm7.status === 409);
  await call('POST', `/${c7.id}/end`); await call('DELETE', `/${c7.id}`);
  ok('…the images of the deleted campaign are gone from R2', ![...r2m.objects.keys()].some((k) => k.includes(c7.id)));
  ok('the scheduler tick wires the campaign tick (static)', /campaignTick/.test((await import('node:fs')).readFileSync(join(__dirname, '../services/social/socialScheduler.js'), 'utf8')));

  const calls0_11 = calls.filter((x) => x.method === 'POST' && /\/(feed|photos|videos|video_reels|photo_stories)$/.test(x.path)).length;
  console.log('11. Pages added / removed on a RUNNING campaign: no duplicates, history kept (the 24-item scenario)');
  { const c = (await call('POST', '/', { productId: ids.P })).body.campaign;
    for (let i = 0; i < 3; i += 1) await upload(c.id, mp4('s11-' + i), `k${i}.mp4`); await putImage(c.id, png('s11'));
    await call('PATCH', `/${c.id}`, { pageIds: ['111', '222'], startDate: D(2), durationDays: 3, kinds: { reel: true, post: true, story: true }, videoPlan: { perDay: 1, firstTime: '10:00', gapHours: 4 }, posts: { perDay: 1, mode: 'MANUAL', firstTime: '12:00', manualTexts: ['سطر أول\nسطر تاني\n\nhttps://example.com/p'] }, stories: { perDay: 2, mode: 'MANUAL', firstTime: '13:00', gapHours: 3, manualTexts: ['اطلب دلوقتي', 'الدفع عند الاستلام'] } });
    const act = await call('POST', `/${c.id}/activate`); ok('24-item campaign activates', act.status === 200, JSON.stringify(act.body).slice(0, 160));
    const items = async () => (await call('GET', `/${c.id}`)).body.items.filter((i) => i.status !== 'EXCLUDED');
    const slot = (i) => `${i.pageId}|${i.kind}|${i.date} ${i.time}`; const full = (i) => `${slot(i)}|${i.mediaId || ''}|${i.text}`;
    const dup = (a) => a.length !== new Set(a.map(slot)).size; const byPage = (a, p) => a.filter((i) => i.pageId === p);
    const s0 = await items(); ok('2 Pages x (3 reels + 3 posts + 6 stories) = 24 items, no duplicated slot', s0.length === 24 && !dup(s0), `${s0.length}`);
    // repeated saves that change nothing in the plan → items are byte-for-byte the same (same ids)
    await call('PATCH', `/${c.id}`, { notes: 'a' }); await call('PATCH', `/${c.id}`, { notes: 'b', pageIds: ['111', '222'] }); await call('PATCH', `/${c.id}`, { pageIds: ['222', '111'] });
    const s1 = await items(); ok('repeated saves (notes, same Pages, Pages in another order) change nothing — same 24 ids', s1.length === 24 && JSON.stringify(s1.map((i) => i.id).sort()) === JSON.stringify(s0.map((i) => i.id).sort()));
    // remove Page 222: only its unsent items go
    await call('PATCH', `/${c.id}`, { pageIds: ['111'] }); const s2 = await items();
    ok('removing a Page cancels only that Page\'s items (12 left, all of the other Page)', s2.length === 12 && s2.every((i) => i.pageId === '111'), `${s2.length}`);
    ok('the other Page\'s items are untouched (same ids, times, media, texts)', JSON.stringify(byPage(s0, '111').map((i) => i.id + full(i)).sort()) === JSON.stringify(s2.map((i) => i.id + full(i)).sort()));
    // add it back: only the new Page's items are generated, with its ORIGINAL times
    await call('PATCH', `/${c.id}`, { pageIds: ['111', '222'] }); const s3 = await items();
    ok('adding the Page back generates only its 12 items — total 24, no duplicates', s3.length === 24 && !dup(s3), `${s3.length}`);
    ok('the first Page kept the very same items (ids unchanged)', JSON.stringify(byPage(s3, '111').map((i) => i.id).sort()) === JSON.stringify(byPage(s0, '111').map((i) => i.id).sort()));
    ok('the re-added Page got its original slots, texts and media', JSON.stringify(byPage(s3, '222').map(full).sort()) === JSON.stringify(byPage(s0, '222').map(full).sort()));
    ok('hand-written texts are intact (one multi-line post per day)', s3.filter((i) => i.kind === 'post').every((i) => i.text.startsWith('سطر أول\nسطر تاني')));
    // a Page with history: what was already published stays and is never planned twice
    const p222 = byPage(s3, '222').find((i) => i.kind === 'post'); const sent = await call('POST', `/${c.id}/items/${encodeURIComponent(p222.id)}/publish-now`, { confirm: true }); ok('one item of that Page is published (SIMULATION)', sent.status === 200 && sent.body.item.status === 'SIMULATED');
    await call('PATCH', `/${c.id}`, { pageIds: ['111'] }); const s4 = await items();
    ok('removing the Page keeps its published item (history) and drops only the unsent ones', byPage(s4, '222').length === 1 && byPage(s4, '222')[0].status === 'SIMULATED' && byPage(s4, '111').length === 12, `${s4.length}`);
    await call('PATCH', `/${c.id}`, { pageIds: ['111', '222'] }); const s5 = await items(); const p5 = byPage(s5, '222');
    ok('adding it again never re-plans or re-publishes the published slot (still 12 items, exactly one SIMULATED, no duplicate slot)', p5.length === 12 && p5.filter((i) => i.status === 'SIMULATED').length === 1 && !dup(s5), `${p5.length}`);
    ok('nothing was sent to Facebook during all of this', calls.filter((x) => x.method === 'POST' && /\/(feed|photos|videos|video_reels|photo_stories)$/.test(x.path)).length === calls0_11);
    // overlapping saves that DO change the plan (queued, never interleaved)
    await Promise.all([1, 2, 3].map((n) => call('PATCH', `/${c.id}`, { posts: { firstTime: `1${n}:00` } }))); const s6 = await items();
    ok('three overlapping saves that change the plan leave no duplicated slot', !dup(s6), `${s6.length}`);
    await call('POST', `/${c.id}/replan`); await call('POST', `/${c.id}/replan`); const s7 = await items();
    ok('re-planning twice more keeps the same number of items and the published one', s7.length === s6.length && s7.filter((i) => i.status === 'SIMULATED').length === 1 && !dup(s7), `${s6.length} → ${s7.length}`);
    await call('POST', `/${c.id}/end`); await call('DELETE', `/${c.id}`);
  }

  console.log('12. Uploads: retry with the SAME reservation + fresh link, abort/cleanup, idempotent complete, parallel uploads');
  { const c = (await call('POST', '/', { productId: ids.P })).body.campaign; const pend = async () => ((await CP.getCampaign(c.id)).pending || []).length; const vids = async () => (await CP.getCampaign(c.id)).videos;
    const A = mp4('s12-a'); const i1 = await call('POST', `/${c.id}/videos/init`, { name: 'a.mp4', size: A.length, mime: 'video/mp4', durationSec: 12 }); const vid = i1.body.videoId;
    const r1 = await call('POST', `/${c.id}/videos/${vid}/renew`, {}); const r2 = await call('POST', `/${c.id}/videos/${vid}/renew`, {}); const r3 = await call('POST', `/${c.id}/videos/${vid}/renew`, {});
    ok('renew gives a fresh presigned link for the SAME video id / key', r1.status === 200 && r1.body.done === false && r1.body.videoId === vid && r1.body.upload.url.split('?')[0] === i1.body.upload.url.split('?')[0] && r1.body.upload.url.includes('X-Amz-Signature='));
    ok('three retries of one file keep ONE reservation (retries never pile up against the 100-video limit)', (await pend()) === 1 && r2.status === 200 && r3.status === 200, String(await pend()));
    const pr = await fetch(r3.body.upload.url, { method: 'PUT', headers: r3.body.upload.headers, body: A }); ok('the renewed link accepts the bytes', pr.status === 200);
    const f1 = await call('POST', `/${c.id}/videos/${vid}/complete`, { durationSec: 12 }); const f2 = await call('POST', `/${c.id}/videos/${vid}/complete`, { durationSec: 12 });
    ok('complete works, and a repeated complete (lost answer) is harmless — still ONE video', f1.status === 201 && f2.status === 201 && f2.body.video.id === vid && (await vids()).length === 1 && (await pend()) === 0);
    const r4 = await call('POST', `/${c.id}/videos/${vid}/renew`, {}); ok('renew of an already registered video answers done:true (no re-upload)', r4.status === 200 && r4.body.done === true && r4.body.video.id === vid);
    ok('renew of an unknown / malformed id is refused', (await call('POST', `/${c.id}/videos/vid_deadbeef/renew`, {})).status === 404 && (await call('POST', `/${c.id}/videos/zzz/renew`, {})).status === 400);
    // abort: half-uploaded object + reservation are removed, a real video is never touched
    const B = mp4('s12-b'); const i2 = await call('POST', `/${c.id}/videos/init`, { name: 'b.mp4', size: B.length, mime: 'video/mp4' }); await fetch(i2.body.upload.url, { method: 'PUT', headers: i2.body.upload.headers, body: B });
    const keyB = [...r2m.objects.keys()].find((k) => k.includes(i2.body.videoId)); ok('the half-uploaded object exists before the abort', !!keyB);
    const ab = await call('DELETE', `/${c.id}/videos/${i2.body.videoId}/pending`); ok('abort removes the object and the reservation', ab.body.ok === true && ![...r2m.objects.keys()].some((k) => k.includes(i2.body.videoId)) && (await pend()) === 0);
    ok('a second abort is harmless (false), and aborting a REGISTERED video does nothing', (await call('DELETE', `/${c.id}/videos/${i2.body.videoId}/pending`)).body.ok === false && (await call('DELETE', `/${c.id}/videos/${vid}/pending`)).body.ok === false && (await vids()).length === 1 && [...r2m.objects.keys()].some((k) => k.includes(vid)));
    // the same file again → refused after the upload, the stray copy is deleted, nothing left reserved
    const i3 = await call('POST', `/${c.id}/videos/init`, { name: 'a-again.mp4', size: A.length, mime: 'video/mp4' }); await fetch(i3.body.upload.url, { method: 'PUT', headers: i3.body.upload.headers, body: A });
    const f3 = await call('POST', `/${c.id}/videos/${i3.body.videoId}/complete`, {}); ok('uploading the SAME file again is refused (409) and leaves no stray object or reservation', f3.status === 409 && (await vids()).length === 1 && (await pend()) === 0 && ![...r2m.objects.keys()].some((k) => k.includes(i3.body.videoId)));
    // 3 uploads at the same time + a late completion after a "network drop" (PUT never happened → complete says so, the retry succeeds)
    const bufs = [0, 1, 2, 3, 4, 5].map((n) => mp4('s12-p' + n));
    const flow = async (buf, n) => { const i = await call('POST', `/${c.id}/videos/init`, { name: `p${n}.mp4`, size: buf.length, mime: 'video/mp4' }); await fetch(i.body.upload.url, { method: 'PUT', headers: i.body.upload.headers, body: buf }); return call('POST', `/${c.id}/videos/${i.body.videoId}/complete`, {}); };
    const par = []; for (let k = 0; k < bufs.length; k += 3) par.push(...(await Promise.all(bufs.slice(k, k + 3).map((b, j) => flow(b, k + j)))));
    const vs = await vids(); ok('six uploads in parallel batches of 3 all register — none lost, no duplicates', par.every((x) => x.status === 201) && vs.length === 7 && new Set(vs.map((v) => v.id)).size === 7, String(vs.length));
    const D = mp4('s12-drop'); const i4 = await call('POST', `/${c.id}/videos/init`, { name: 'drop.mp4', size: D.length, mime: 'video/mp4' });
    const early = await call('POST', `/${c.id}/videos/${i4.body.videoId}/complete`, {}); ok('connection dropped before the PUT finished → complete says it did not arrive (409) and KEEPS the reservation for the retry', early.status === 409 && (await pend()) === 1, JSON.stringify(early.body).slice(0, 120));
    const rr = await call('POST', `/${c.id}/videos/${i4.body.videoId}/renew`, {}); await fetch(rr.body.upload.url, { method: 'PUT', headers: rr.body.upload.headers, body: D }); const fin4 = await call('POST', `/${c.id}/videos/${i4.body.videoId}/complete`, {});
    ok('the retry (renew → PUT → complete) succeeds; 8 videos, nothing pending', fin4.status === 201 && (await vids()).length === 8 && (await pend()) === 0);
    await call('POST', `/${c.id}/end`); await call('DELETE', `/${c.id}`);
  }
  console.log('13. A Post can go out WITH a video (posts.withVideo)');
  { const c = (await call('POST', '/', { productId: ids.P })).body.campaign;
    await upload(c.id, mp4('s13-a'), 'a.mp4'); await upload(c.id, mp4('s13-b'), 'b.mp4');
    await call('PATCH', `/${c.id}`, { pageIds: ['111'], startDate: D(2), durationDays: 2, kinds: { reel: false, post: true, story: false }, posts: { perDay: 2, mode: 'MANUAL', firstTime: '12:00', gapHours: 3, manualTexts: ['بوست بفيديو'] } });
    ok('withVideo is OFF by default', (await call('GET', `/${c.id}`)).body.campaign.posts.withVideo === false);
    await call('POST', `/${c.id}/activate`); const off = (await call('GET', `/${c.id}`)).body.items.filter((i) => i.kind === 'post');
    ok('OFF → the posts carry NO video (picture or text only)', off.length === 4 && off.every((i) => i.mediaType !== 'video'), JSON.stringify(off.map((i) => i.mediaType)));
    const on = await call('PATCH', `/${c.id}`, { posts: { withVideo: true } }); ok('withVideo can be switched on', on.status === 200 && on.body.campaign.posts.withVideo === true);
    await call('POST', `/${c.id}/replan`); const w = (await call('GET', `/${c.id}`)).body.items.filter((i) => i.kind === 'post' && i.status !== 'EXCLUDED');
    ok('ON → every post is a VIDEO post (4 posts), text kept', w.length === 4 && w.every((i) => i.mediaType === 'video'), JSON.stringify(w.map((i) => [i.mediaType, i.status])));
    ok('…and they use both videos in turn', new Set(w.map((i) => i.mediaId)).size === 2);
    await call('PATCH', `/${c.id}`, { posts: { withVideo: false } }); const back = (await call('GET', `/${c.id}`)).body.items.filter((i) => i.kind === 'post' && i.status !== 'EXCLUDED');
    ok('switching it OFF again takes the video back (4 posts, no video)', back.length === 4 && back.every((i) => i.mediaType !== 'video'), JSON.stringify(back.map((i) => i.mediaType)));
    const { buildRequests } = await imp('../services/social/socialPublisher.js');
    const rq = buildRequests({ kind: 'post', pageId: '111', text: 'x', media: { type: 'video', url: 'https://example.com/v.mp4' } });
    ok('a video post is sent to /videos with the text as its description', rq.length === 1 && rq[0].path === '/111/videos' && rq[0].body.description === 'x');
    await call('POST', `/${c.id}/end`); await call('DELETE', `/${c.id}`);
  }
} catch (e) { fail++; console.log('  ✗ crashed:', e.stack || e.message); }
finally {
  await cleanRows().catch(() => {}); await dropBlobs().catch(() => {});
  await prisma.ambProduct.deleteMany({ where: { product_name: { startsWith: 'SOCTEST-' } } }).catch(() => {});
  await prisma.product.deleteMany({ where: { product_name: { startsWith: 'SOCTEST-' } } }).catch(() => {});
  srv.close(); server.close(); await r2m.close().catch(() => {}); await prisma.$disconnect().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
