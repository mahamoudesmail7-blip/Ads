// AI Social Media — plan, content, controls and results (mounted under /api/social by routes/social.js, ADMIN only).
// Everything the owner can change is validated here; nothing is sent to Meta from these routes except the explicit «publish now» action,
// and that obeys the same SIMULATION / LIVE gates as the scheduler.
import { Router } from 'express';
import { asyncRoute } from '../middleware/errorHandler.js';
import * as SA from '../services/social/socialAuth.js';
import * as CFG from '../services/social/socialConfig.js';
import * as ST from '../services/social/socialStore.js';
import * as CAT from '../services/social/socialCatalog.js';
import * as CT from '../services/social/socialContent.js';
import { planRange, chooseMedia } from '../services/social/socialPlanner.js';
import { publishItem, validateItem } from '../services/social/socialPublisher.js';
import { runSocialTick } from '../services/social/socialScheduler.js';
import { liveAllowed, throttleState } from '../services/social/socialGraph.js';
import { getAsset } from '../services/amb/media/pageProjects.js';
import { blobKeyOf, publicBase } from '../services/social/socialMedia.js';
import { fingerprint } from '../services/social/socialContent.js';
import { addDays, cairoDate, dueAtTime } from '../services/amb/dailyPlanTime.js';

const router = Router();
const bad = ST.bad;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dateArg = (v, d) => { if (v === undefined || v === '') return d; if (!DATE.test(String(v))) throw bad('تاريخ غير صالح (YYYY-MM-DD).'); return String(v); };
const itemId = (req) => { if (!ST.itemDate(req.params.id)) throw bad('معرّف المحتوى غير صالح.'); return req.params.id; };
const EDITABLE = new Set(['PLANNED', 'PENDING_REVIEW', 'NEEDS_MEDIA', 'EXCLUDED', 'SKIPPED', 'FAILED']);
const publicItem = (i) => ({ id: i.id, date: i.date, pageId: i.pageId, pageName: i.pageName, kind: i.kind, status: i.status, scheduledAt: i.scheduledAt, time: String(i.scheduledAtLocal).slice(11), productId: i.productId, productName: i.productName, text: i.text, source: i.source, note: i.note, media: i.media, link: i.link || null, edited: !!i.edited, error: i.error, postId: i.postId, publishedAt: i.publishedAt || null, simulatedAt: i.simulatedAt || null, attempts: i.attempts, metrics: i.metrics || null, requests: i.requests || null, facts: i.facts || null, campaignId: i.campaignId || null, videoId: i.videoId || null, round: i.round || null });
const counts = (items) => { const o = {}; for (const i of items) { o[i.status] = (o[i.status] || 0) + 1; } return o; };

router.get('/overview', asyncRoute(async (_req, res) => {
  const [cfg, status, state] = await Promise.all([CFG.getConfig(), SA.getStatusLite(), ST.getState()]);
  const today = cairoDate(); const week = await ST.rangeItems(today, addDays(today, 6));
  const todays = week.filter((i) => i.date === today);
  const { isAiConfigured } = await import('../services/aiGateway/index.js');
  res.json({
    connected: status.connected, config: { enabled: cfg.enabled, mode: cfg.mode, autoPlan: cfg.autoPlan, planAheadDays: cfg.planAheadDays, window: cfg.window, maxAiPerRun: cfg.maxAiPerRun, lateToleranceMinutes: cfg.lateToleranceMinutes },
    liveAllowed: liveAllowed(), aiConfigured: isAiConfigured(), throttle: throttleState(), today: { date: today, total: todays.length, byStatus: counts(todays) }, week: { total: week.length, byStatus: counts(week) },
    alerts: (state.alerts || []).filter((a) => !a.ack).slice(-30).reverse(), lastTickAt: state.lastTickAt, lastPlanAt: state.lastPlanAt, lastPublishAt: state.lastPublishAt, limits: CFG.LIMITS,
  });
}));

router.get('/config', asyncRoute(async (_req, res) => res.json({ config: await CFG.getConfig(), limits: CFG.LIMITS })));
router.put('/config', asyncRoute(async (req, res) => {
  const b = req.body || {};
  if (b.mode === 'LIVE' && !liveAllowed()) throw bad('النشر الحقيقي مقفول على السيرفر. الوضع يفضل SIMULATION لحد ما تفعّله من إعدادات السيرفر.', 403);
  res.json({ config: await CFG.saveConfig(b) });
}));
/** The one big switch: automatic publishing on / off. */
router.post('/automation', asyncRoute(async (req, res) => {
  const on = req.body?.enabled === true;
  if (on) { const st = await SA.getStatusLite(); if (!st.connected) throw bad('اربط صفحات الفيسبوك الأول.'); const cfg = await CFG.getConfig(); if (!Object.values(cfg.pages).some((p) => p.enabled)) throw bad('فعّل صفحة واحدة على الأقل قبل تشغيل النشر الأوتوماتيك.'); }
  await CFG.saveConfig({ enabled: on });
  res.json({ enabled: on });
}));

router.get('/products', asyncRoute(async (_req, res) => {
  const cfg = await CFG.getConfig();
  res.json({ products: (await CAT.loadProducts({ cfg })).map((p) => ({ id: p.id, name: p.name, price: p.price, stock: p.stock, stockState: p.stockState, eligible: p.eligible, excluded: p.excluded, offer: p.offer, note: p.note, link: p.link, hasImage: !!p.image })) });
}));
router.get('/products/:id/media', asyncRoute(async (req, res) => {
  const p = (await CAT.loadProducts({ cfg: await CFG.getConfig(), ids: [Number(req.params.id) || 0] }))[0]; if (!p) throw bad('المنتج مش موجود.', 404);
  res.json(await CAT.mediaFor(p));
}));


/** Owner-only preview of a database-held picture / video (designed page images, AI videos) — the planner stores them as "blob:pp/<project>/<asset>". */
router.get('/blob', asyncRoute(async (req, res) => {
  const key = blobKeyOf(req.query.ref); if (!key) throw bad('مرجع ميديا غير صالح.');
  const [, pid, asset] = key.split('/'); const a = await getAsset(pid, asset); if (!a) throw bad('الميديا مش موجودة.', 404);
  res.set({ 'Content-Type': a.mime, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' }).send(a.data);
}));

/**
 * Trial run: ONE post + ONE story (text burned on the picture) + ONE reel for a chosen Page and product, pushed through the real publisher.
 * SIMULATION (default): builds + validates the exact requests and composes the Story picture, sends nothing.
 * LIVE: really publishes to that Page — refused unless the server gate is open, the mode is LIVE and the body says confirm:"PUBLISH".
 */
router.post('/trial', asyncRoute(async (req, res) => {
  const cfg = await CFG.getConfig(); const live = cfg.mode === 'LIVE' && liveAllowed();
  if (live && req.body?.confirm !== 'PUBLISH') throw bad('النشر الحقيقي محتاج تأكيد صريح (confirm: "PUBLISH").', 409);
  const status = await SA.getStatusLite(); const pageId = String(req.body?.pageId || '');
  const pg = status.pages.find((p) => p.id === pageId && p.hasToken && !p.fetchError); if (!pg) throw bad('اختار صفحة مربوطة وسليمة.');
  const prod = (await CAT.loadProducts({ cfg, ids: [Number(req.body?.productId)] }))[0]; if (!prod || !prod.eligible) throw bad('اختار منتج متاح (مش نافد ومش مستبعد).');
  const media = await CAT.mediaFor(prod); const today = cairoDate(); const now = new Date(); const out = [];
  for (const kind of ['post', 'story', 'reel']) {
    const m = CT_MEDIA(kind, media);
    const copy = await CT.writeCopy({ product: prod, kind, pageName: pg.name, seed: `trial|${pageId}|${kind}|${now.toISOString()}`, recent: [], aiAllowed: false });
    const id = ST.newItemId(today); const hhmm = `TRIAL-${kind}`;
    if (!m) { out.push({ kind, status: 'NEEDS_MEDIA', reason: kind === 'reel' ? 'المنتج ده مالوش فيديو.' : 'المنتج ده مالوش صورة.' }); continue; }
    await ST.addItems(today, [{ id, date: today, pageId, pageName: pg.name, kind, scheduledAt: now.toISOString(), scheduledAtLocal: `${today} ${hhmm}`, createdAt: now.toISOString(), attempts: 0, edited: false, error: null, postId: null, metrics: null, trial: true, status: 'PLANNED', productId: prod.id, productName: prod.name, text: copy.text, source: copy.source, note: 'تجربة نشر', media: m, link: prod.link || null, facts: { price: prod.price, offer: prod.offer || '', stockState: prod.stockState }, fingerprint: fingerprint(copy.text) }]);
    const r = await publishItem(id, { force: true }); const it = await ST.getItem(id);
    out.push({ kind, id, status: r.status, reason: r.reason || null, requests: it?.requests || null, composed: it?.composed || null, postId: it?.postId || null });
  }
  res.json({ mode: live ? 'LIVE' : 'SIMULATION', publicBase: !!publicBase(), results: out });
}));
const CT_MEDIA = (kind, media) => { const pm = chooseMedia({ kind, media: kind === 'story' ? { ...media, videos: [] } : media, seed: 'trial' }); return kind === 'post' ? (pm || { type: 'none', url: null, source: null }) : (pm && pm.type !== 'none' ? pm : null); };

router.post('/plan', asyncRoute(async (req, res) => {
  const days = Math.max(1, Math.min(7, Math.round(Number(req.body?.days) || 1)));
  res.json(await planRange({ from: dateArg(req.body?.from, undefined), days, pageId: req.body?.pageId ? String(req.body.pageId) : null }));
}));
/** One manual tick (plan + due publishing) — the same code the 60 s scheduler runs. In SIMULATION nothing reaches Meta. */
router.post('/tick', asyncRoute(async (_req, res) => res.json(await runSocialTick())));

router.get('/items', asyncRoute(async (req, res) => {
  const from = dateArg(req.query.from, cairoDate()); const to = dateArg(req.query.to, addDays(from, 6));
  if (to < from || Date.parse(to) - Date.parse(from) > 31 * 86400_000) throw bad('المدى الزمني غير صالح (حد أقصى 31 يوم).');
  let items = await ST.rangeItems(from, to);
  if (req.query.pageId) items = items.filter((i) => i.pageId === String(req.query.pageId));
  if (req.query.status) items = items.filter((i) => i.status === String(req.query.status));
  items.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  res.json({ from, to, count: items.length, items: items.slice(0, 600).map(publicItem) });
}));

router.patch('/items/:id', asyncRoute(async (req, res) => {
  const id = itemId(req); const b = req.body || {};
  const cur = await ST.getItem(id); if (!cur) throw bad('المحتوى مش موجود.', 404);
  if (!EDITABLE.has(cur.status)) throw bad('المحتوى ده اتنشر أو بيتنشر دلوقتي — مينفعش يتعدّل.', 409);
  const cfg = await CFG.getConfig();
  const prod = (await CAT.loadProducts({ cfg, ids: [cur.productId] }))[0];
  const out = await ST.updateItem(id, async (i) => {
    if (b.text !== undefined) {
      const lim = i.campaignId ? ({ post: 3000, reel: 2000, story: CT.MAX_LEN.story }[i.kind]) : CT.MAX_LEN[i.kind]; const t = String(b.text).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').trim().slice(0, lim);
      if (!t && i.kind !== 'story') throw bad('النص فاضي.');
      const why = t ? CT.factCheck(t, { price: prod?.price, offer: prod?.offer }) : null; if (why) throw bad(`النص مرفوض: ${why}`);
      i.text = t; i.fingerprint = CT.fingerprint(t); i.edited = true; i.source = 'MANUAL';
    }
    if (b.time !== undefined) {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.time))) throw bad('الوقت لازم HH:MM.');
      const at = dueAtTime(i.date, b.time); if (at.getTime() < Date.now() - 60_000) throw bad('الوقت ده فات.');
      i.scheduledAt = at.toISOString(); i.scheduledAtLocal = `${i.date} ${b.time}`; i.edited = true;
    }
    if (b.mediaUrl !== undefined) {
      const m = prod ? await CAT.mediaFor(prod) : { images: [], videos: [] };
      const img = m.images.find((x) => x.url === b.mediaUrl); const vid = m.videos.find((x) => x.url === b.mediaUrl);
      if (!img && !vid) throw bad('الميديا لازم تكون من ميديا المنتج في السيستم.');
      i.media = { type: vid ? 'video' : 'image', url: b.mediaUrl, source: (img || vid).source }; i.edited = true;
    }
    if (b.link !== undefined) { const l = String(b.link).trim(); if (l && !/^https:\/\/[^\s]{4,500}$/i.test(l)) throw bad('اللينك لازم https.'); i.link = l || null; i.edited = true; }
    if (i.status === 'NEEDS_MEDIA' && i.media && !validateItem(i)) { i.status = 'PLANNED'; i.note = null; }
    return { ...i };
  });
  res.json({ item: publicItem(out) });
}));

router.post('/items/:id/exclude', asyncRoute(async (req, res) => {
  const id = itemId(req);
  const it = await ST.updateItem(id, (i) => { if (!EDITABLE.has(i.status)) throw bad('المحتوى ده اتنشر أو بيتنشر دلوقتي.', 409); i.status = 'EXCLUDED'; return { ...i }; });
  res.json({ item: publicItem(it) });
}));
router.post('/items/:id/restore', asyncRoute(async (req, res) => {
  const id = itemId(req);
  const it = await ST.updateItem(id, (i) => { if (!['EXCLUDED', 'SKIPPED', 'FAILED'].includes(i.status)) throw bad('الحالة دي مش بتتسترجع.', 409); if (Date.parse(i.scheduledAt) < Date.now() - 60_000) throw bad('ميعاده فات — غيّر الوقت الأول.', 409); i.status = validateItem(i) ? 'NEEDS_MEDIA' : 'PLANNED'; i.error = null; i.attempts = 0; i.retryAfter = null; return { ...i }; });
  res.json({ item: publicItem(it) });
}));
/** Re-writes the text (optionally for another product) — never touches an item that is published or being published. */
router.post('/items/:id/regenerate', asyncRoute(async (req, res) => {
  const id = itemId(req); const cur = await ST.getItem(id); if (!cur) throw bad('المحتوى مش موجود.', 404);
  if (!EDITABLE.has(cur.status)) throw bad('المحتوى ده اتنشر أو بيتنشر دلوقتي.', 409);
  const cfg = await CFG.getConfig(); const pid = req.body?.productId ? Number(req.body.productId) : cur.productId;
  const prod = (await CAT.loadProducts({ cfg, ids: [pid] }))[0]; if (!prod || !prod.eligible) throw bad('المنتج مش متاح (نفد أو مستبعد).');
  const history = (await ST.rangeItems(addDays(cur.date, -30), addDays(cur.date, 1))).filter((h) => h.pageId === cur.pageId && h.id !== id && h.text).map((h) => h.text);
  const out = await CT.writeCopy({ product: prod, kind: cur.kind, pageName: cur.pageName, seed: `${cur.scheduledAtLocal}|${Date.now()}`, recent: history, aiAllowed: true });
  const m = pid !== cur.productId || !cur.media ? chooseMedia({ kind: cur.kind, media: await CAT.mediaFor(prod), seed: `${id}|${pid}` }) : cur.media;
  const it = await ST.updateItem(id, (i) => { i.productId = prod.id; i.productName = prod.name; i.text = out.text; i.source = out.source; i.note = out.note || null; i.fingerprint = CT.fingerprint(out.text); i.facts = { price: prod.price, offer: prod.offer, stockState: prod.stockState }; i.media = m; i.edited = false; if (['NEEDS_MEDIA', 'EXCLUDED', 'SKIPPED', 'FAILED'].includes(i.status) && Date.parse(i.scheduledAt) > Date.now() && !validateItem(i)) { i.status = 'PLANNED'; i.error = null; } return { ...i }; });
  res.json({ item: publicItem(it) });
}));
/** «انشر دلوقتي»: same checks as the scheduler (stock, price, duplicates, priorities, SIMULATION/LIVE gate), only the schedule time is skipped. */
router.post('/items/:id/publish', asyncRoute(async (req, res) => { const r = await publishItem(itemId(req), { force: true }); res.json({ result: r, item: publicItem(await ST.getItem(req.params.id)) }); }));
/** For an item stuck in UNKNOWN: the owner says what really happened. */
router.post('/items/:id/confirm', asyncRoute(async (req, res) => {
  const id = itemId(req); const a = req.body?.action;
  if (!['published', 'retry', 'drop'].includes(a)) throw bad('الإجراء لازم published أو retry أو drop.');
  const it = await ST.updateItem(id, (i) => {
    if (i.status !== 'UNKNOWN') throw bad('الإجراء ده لعناصر «مش معروف» بس.', 409);
    if (a === 'published') { i.status = 'PUBLISHED'; i.publishedAt = new Date().toISOString(); i.error = null; i.confirmedByOwner = true; }
    else if (a === 'retry') { i.status = 'PLANNED'; i.error = null; i.attempts = 0; } else { i.status = 'EXCLUDED'; }
    return { ...i };
  });
  res.json({ item: publicItem(it) });
}));

router.get('/results', asyncRoute(async (req, res) => {
  const days = Math.max(1, Math.min(30, Math.round(Number(req.query.days) || 7))); const to = cairoDate(); const from = addDays(to, -(days - 1));
  const items = await ST.rangeItems(from, to);
  const byPage = {}; const byKind = { post: 0, story: 0, reel: 0 }; const errors = [];
  for (const i of items) {
    const p = (byPage[i.pageId] ||= { pageId: i.pageId, pageName: i.pageName, published: 0, simulated: 0, failed: 0, skipped: 0, reactions: 0, comments: 0, shares: 0 });
    if (i.status === 'PUBLISHED') { p.published += 1; byKind[i.kind] += 1; } else if (i.status === 'SIMULATED') p.simulated += 1; else if (i.status === 'FAILED' || i.status === 'UNKNOWN') { p.failed += 1; errors.push({ id: i.id, pageName: i.pageName, productName: i.productName, kind: i.kind, status: i.status, error: i.error, date: i.date }); } else if (i.status === 'SKIPPED') p.skipped += 1;
    if (i.metrics) { p.reactions += i.metrics.reactions || 0; p.comments += i.metrics.comments || 0; p.shares += i.metrics.shares || 0; }
  }
  const top = items.filter((i) => i.metrics).map((i) => ({ id: i.id, pageName: i.pageName, productName: i.productName, text: String(i.text || '').slice(0, 90), score: (i.metrics.reactions || 0) + 2 * (i.metrics.comments || 0) + 3 * (i.metrics.shares || 0), ...i.metrics })).sort((a, b) => b.score - a.score).slice(0, 8);
  res.json({ from, to, days, total: items.length, byStatus: counts(items), byKind, pages: Object.values(byPage).sort((a, b) => b.published - a.published), top, errors: errors.slice(-30).reverse() });
}));

router.post('/alerts/ack', asyncRoute(async (req, res) => { if (req.body?.all === true) await ST.ackAllAlerts(); else if (req.body?.id) await ST.ackAlert(String(req.body.id)); else throw bad('حدد التنبيه.'); res.json({ ok: true }); }));

export default router;
