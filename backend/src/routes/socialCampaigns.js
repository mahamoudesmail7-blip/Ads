// AI Social Media — «حملات نشر المنتجات» (mounted at /api/social/campaigns by routes/social.js, ADMIN only).
// Creates / edits / starts / pauses campaigns, stores their videos (raw single-file POST, like the other upload routes: no multipart parser),
// and answers the owner's decision when a campaign's videos are done. Nothing here sends anything to Meta: publishing stays in the scheduler
// behind SIMULATION / the live gate / the automation switch.
import { Router } from 'express';
import express from 'express';
import { asyncRoute } from '../middleware/errorHandler.js';
import * as CP from '../services/social/socialCampaigns.js';
import * as CFG from '../services/social/socialConfig.js';
import * as ST from '../services/social/socialStore.js';
import * as CAT from '../services/social/socialCatalog.js';
import { readBlob, blobKeyOf } from '../services/social/socialMedia.js';
import * as R2 from '../services/social/socialStorage.js';
import { liveAllowed } from '../services/social/socialGraph.js';
import { publishItem } from '../services/social/socialPublisher.js';
import { writeCopy } from '../services/social/socialContent.js';
import { addDays, cairoDate } from '../services/amb/dailyPlanTime.js';

const router = Router();
const bad = ST.bad;
const ID = /^c_[0-9a-f]{8}$/; const VID = /^vid_[0-9a-f]{8}$/; const IID = /^img_[0-9a-f]{8}$/; const ITEM = /^\d{4}-\d{2}-\d{2}~[0-9a-f]{8}$/;
const iid = (req) => { if (!ITEM.test(req.params.itemId)) throw bad('معرّف العنصر غير صالح.', 400); return req.params.itemId; };
const cid = (req) => { if (!ID.test(req.params.id)) throw bad('معرّف الحملة غير صالح.', 400); return req.params.id; };
const itemView = (i) => ({ id: i.id, date: i.date, time: String(i.scheduledAtLocal).slice(11), at: i.scheduledAt, pageId: i.pageId, pageName: i.pageName, kind: i.kind, status: i.status, text: i.text || '', videoId: i.videoId || null, error: i.error || null, postId: i.postId || null, edited: !!i.edited, source: i.source || null, note: i.note || null, round: i.round || 1, mediaType: i.media?.type || 'none', mediaTitle: i.media?.title || '', mediaId: i.media?.mediaId || i.videoId || null });

router.get('/', asyncRoute(async (_req, res) => {
  const [cfg, state, list] = await Promise.all([CFG.getConfig(), ST.getState(), CP.dashboard()]);
  res.json({ campaigns: list, mode: cfg.mode, automation: cfg.enabled, liveAllowed: liveAllowed(), alerts: (state.alerts || []).filter((a) => a.campaignId && !a.ack).slice(-20).reverse(), limits: { maxVideos: CP.MAX_VIDEOS, maxVideoMb: Math.round(R2.maxVideoBytes() / 1048576), maxPerDay: CP.MAX_PER_DAY }, storage: R2.status() });
}));

/** The week / day calendar: every campaign item in [from, from+days). */
router.get('/calendar', asyncRoute(async (req, res) => {
  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) ? String(req.query.from) : cairoDate();
  const days = Math.max(1, Math.min(14, Number(req.query.days) || 7)); const to = addDays(from, days - 1);
  const names = new Map((await CP.listCampaigns()).map((c) => [c.id, c.productName]));
  const items = (await ST.rangeItems(from, to)).filter((i) => i.campaignId).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  res.json({ from, to, items: items.slice(0, 800).map((i) => ({ ...itemView(i), campaignId: i.campaignId, productName: names.get(i.campaignId) || i.productName })) });
}));

/** Small product picture for the cards: a stored blob is streamed, an https picture is redirected to. */
router.get('/product-image/:productId', asyncRoute(async (req, res) => {
  const p = (await CAT.loadProducts({ cfg: await CFG.getConfig(), ids: [Number(req.params.productId) || 0] }))[0]; if (!p) return res.status(404).end();
  const m = await CAT.mediaFor(p); const im = m.images[0]; if (!im) return res.status(404).end();
  const key = blobKeyOf(im.url); if (key) { const b = await readBlob(key); if (!b) return res.status(404).end(); return res.set({ 'Content-Type': b.mime, 'Cache-Control': 'private, max-age=600' }).end(b.data); }
  return /^https:\/\//i.test(im.url) ? res.redirect(302, im.url) : res.status(404).end();
}));

router.post('/', asyncRoute(async (req, res) => res.status(201).json({ campaign: CP.publicCampaign(await CP.createDraft({ productId: req.body?.productId, userId: req.user?.id ?? null })) })));

router.get('/:id', asyncRoute(async (req, res) => {
  const c = await CP.getCampaign(cid(req)); if (!c) throw bad('الحملة مش موجودة.', 404);
  const items = await CP.campaignItems(c); const sorted = items.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  res.json({ campaign: CP.publicCampaign(c), stats: CP.statsOf(c, items), items: sorted.slice(0, 600).map(itemView), distribution: CP.computeDistribution({ total: CP.activeVideos(c).length, perDay: c.videoPlan.perDay, durationDays: c.durationDays, mode: c.distribute }), slotTimes: CP.videoSlotTimes(c.videoPlan) });
}));
router.patch('/:id', asyncRoute(async (req, res) => res.json({ campaign: CP.publicCampaign(await CP.updateCampaign(cid(req), req.body || {})) })));
router.delete('/:id', asyncRoute(async (req, res) => res.json({ ok: await CP.removeCampaign(cid(req)) })));

router.post('/:id/activate', asyncRoute(async (req, res) => { const r = await CP.activate(cid(req)); res.json({ campaign: CP.publicCampaign(r.campaign), plan: r.plan }); }));
router.post('/:id/pause', asyncRoute(async (req, res) => res.json(await CP.pause(cid(req)))));
router.post('/:id/resume', asyncRoute(async (req, res) => { const r = await CP.resume(cid(req)); res.json({ campaign: CP.publicCampaign(r.campaign), plan: r.plan }); }));
router.post('/:id/end', asyncRoute(async (req, res) => res.json({ campaign: CP.publicCampaign(await CP.endCampaign(cid(req))) })));
router.post('/:id/replan', asyncRoute(async (req, res) => res.json(await CP.planCampaign(cid(req)))));
router.post('/:id/decision', asyncRoute(async (req, res) => { const r = await CP.decide(cid(req), req.body || {}); res.json({ ...r, campaign: r.campaign ? CP.publicCampaign(r.campaign) : null }); }));
router.post('/:id/items/:itemId/approve', asyncRoute(async (req, res) => { const it = await CP.approveItem(cid(req), String(req.params.itemId), { text: req.body?.text }); res.json({ item: itemView(it) }); }));

/** «إنشاء بوست تلقائي»: one post text from the product's real facts (AI when available, else the Egyptian templates) — a preview only, nothing is stored or sent. */
router.post('/:id/preview-post', asyncRoute(async (req, res) => {
  const c = await CP.getCampaign(cid(req)); if (!c) throw bad('الحملة مش موجودة.', 404);
  const prod = (await CAT.loadProducts({ cfg: await CFG.getConfig(), ids: [c.productId] }))[0]; if (!prod) throw bad('المنتج مش موجود.', 404);
  const kind = ['post', 'story', 'reel'].includes(req.body?.kind) ? req.body.kind : 'post'; const out = await writeCopy({ product: prod, kind, pageName: '', seed: String(Date.now()), angle: String(req.body?.angle || ''), recent: Array.isArray(req.body?.recent) ? req.body.recent.slice(0, 10).map(String) : [], aiAllowed: true });
  res.json({ text: out.text, source: out.source, note: out.note || null, price: prod.price, priceSource: prod.priceSource });
}));

// ---- videos: ONE file per request (raw body, name + duration in headers) so the browser can show a real progress bar per file
router.post('/:id/videos', express.raw({ type: () => true, limit: R2.maxVideoBytes() + 1048576 }), asyncRoute(async (req, res) => {
  const name = (() => { try { return decodeURIComponent(String(req.headers['x-file-name'] || 'video')); } catch { return 'video'; } })();
  const v = await CP.addVideo(cid(req), { buffer: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), name, mime: String(req.headers['content-type'] || 'video/mp4'), durationSec: Number(req.headers['x-duration']) || null });
  res.status(201).json({ video: v });
}));
/** Direct-to-R2 upload: init → the browser PUTs to the presigned URL (real progress) → complete. */
router.post('/:id/videos/init', asyncRoute(async (req, res) => res.status(201).json(await CP.startUpload(cid(req), { name: String(req.body?.name || 'video'), size: req.body?.size, mime: String(req.body?.mime || 'video/mp4'), durationSec: req.body?.durationSec, purpose: req.body?.purpose === 'story' ? 'story' : 'reel' }))));
router.post('/:id/videos/:vid/complete', asyncRoute(async (req, res) => { if (!VID.test(req.params.vid)) throw bad('معرّف الفيديو غير صالح.'); res.status(201).json({ video: await CP.completeUpload(cid(req), req.params.vid, { durationSec: req.body?.durationSec }) }); }));
router.post('/:id/videos/:vid/renew', asyncRoute(async (req, res) => { if (!VID.test(req.params.vid)) throw bad('معرّف الفيديو غير صالح.'); res.json(await CP.renewUpload(cid(req), req.params.vid)); }));
router.delete('/:id/videos/:vid/pending', asyncRoute(async (req, res) => { if (!VID.test(req.params.vid)) throw bad('معرّف الفيديو غير صالح.'); res.json({ ok: await CP.abortUpload(cid(req), req.params.vid) }); }));
router.delete('/:id/videos/:vid', asyncRoute(async (req, res) => { if (!VID.test(req.params.vid)) throw bad('معرّف الفيديو غير صالح.'); res.json({ ok: await CP.removeVideo(cid(req), req.params.vid) }); }));
router.post('/:id/videos/:vid/poster', express.raw({ type: () => true, limit: 700 * 1024 }), asyncRoute(async (req, res) => { if (!VID.test(req.params.vid)) throw bad('معرّف الفيديو غير صالح.'); res.json({ ok: await CP.setPoster(cid(req), req.params.vid, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)) }); }));
router.get('/:id/videos/:vid/poster', asyncRoute(async (req, res) => { if (!VID.test(req.params.vid)) throw bad('معرّف الفيديو غير صالح.'); const b = await CP.readPoster(cid(req), req.params.vid); if (!b) return res.status(404).end(); res.set({ 'Content-Type': b.mime, 'Cache-Control': 'private, max-age=3600' }).end(b.data); }));
/** Preview stream (range-aware so the <video> tag can seek) — authenticated, for the owner's library only. */
router.get('/:id/videos/:vid/file', asyncRoute(async (req, res) => {
  if (!VID.test(req.params.vid)) throw bad('معرّف الفيديو غير صالح.');
  const link = await CP.previewUrl(cid(req), req.params.vid); if (link) return res.redirect(302, link); // R2 video: short-lived private link, the browser streams it from R2 directly
  const b = await CP.readVideo(cid(req), req.params.vid); if (!b) return res.status(404).end();
  const total = b.data.length; res.set({ 'Content-Type': b.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=600', 'X-Content-Type-Options': 'nosniff' });
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (m && (m[1] || m[2])) {
    const a = m[1] === '' ? Math.max(0, total - Number(m[2])) : Number(m[1]); const e = m[1] === '' || m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
    if (a > e || a >= total) { res.set('Content-Range', `bytes */${total}`); return res.status(416).end(); }
    res.status(206).set({ 'Content-Range': `bytes ${a}-${e}/${total}`, 'Content-Length': String(e - a + 1) }); return res.end(b.data.subarray(a, e + 1));
  }
  res.set('Content-Length', String(total)); return res.end(b.data);
}));


// ---- images (Posts + Stories): the same direct-to-R2 flow as the videos
router.post('/:id/images/init', asyncRoute(async (req, res) => res.status(201).json(await CP.startImageUpload(cid(req), { name: String(req.body?.name || 'image'), size: req.body?.size, mime: String(req.body?.mime || 'image/jpeg') }))));
router.post('/:id/images/:img/complete', asyncRoute(async (req, res) => { if (!IID.test(req.params.img)) throw bad('معرّف الصورة غير صالح.'); res.status(201).json({ image: await CP.completeImageUpload(cid(req), req.params.img) }); }));
router.delete('/:id/images/:img', asyncRoute(async (req, res) => { if (!IID.test(req.params.img)) throw bad('معرّف الصورة غير صالح.'); res.json({ ok: await CP.removeImage(cid(req), req.params.img) }); }));
router.get('/:id/images/:img/file', asyncRoute(async (req, res) => { if (!IID.test(req.params.img)) throw bad('معرّف الصورة غير صالح.'); res.set('Cache-Control', 'private, no-store'); return res.redirect(302, await CP.imagePreviewUrl(cid(req), req.params.img)); }));
/** Library order + exclusion (videos = Reel queue order). */
router.put('/:id/media-order', asyncRoute(async (req, res) => res.json({ ok: await CP.reorderMedia(cid(req), String(req.body?.list || ''), req.body?.ids) })));
router.post('/:id/media-exclude', asyncRoute(async (req, res) => res.json({ ok: await CP.setExcluded(cid(req), String(req.body?.list || ''), String(req.body?.mediaId || ''), req.body?.excluded === true) })));

// ---- one scheduled item: full preview, its own picture / video, and the single manual trial
router.get('/:id/items/:itemId/preview', asyncRoute(async (req, res) => res.json({ item: await CP.itemPreview(cid(req), iid(req)) })));
router.patch('/:id/items/:itemId/media', asyncRoute(async (req, res) => { const it = await CP.setItemMedia(cid(req), iid(req), { type: String(req.body?.type || ''), mediaId: req.body?.mediaId ? String(req.body.mediaId) : null }); res.json({ item: itemView(it) }); }));
router.get('/:id/readiness', asyncRoute(async (req, res) => res.json(await CP.readiness(cid(req)))));
/**
 * «نشر الآن (تجربة)»: sends ONE item of this campaign through the normal publisher. It obeys every existing gate: in SIMULATION nothing leaves the server;
 * a real post needs SOCIAL_LIVE_PUBLISH=1 + mode LIVE (set elsewhere) AND this explicit confirmation. It never touches the automation switch or any other item.
 */
router.post('/:id/items/:itemId/publish-now', asyncRoute(async (req, res) => {
  const campaignId = cid(req); const id = iid(req);
  if (req.body?.confirm !== true) throw bad('النشر الآن محتاج موافقتك الصريحة (confirm).', 409);
  const c = await CP.getCampaign(campaignId); if (!c) throw bad('الحملة مش موجودة.', 404);
  const cur = await ST.getItem(id); if (!cur || cur.campaignId !== campaignId) throw bad('العنصر مش تابع للحملة.', 404);
  if (cur.status !== 'PLANNED') throw bad('العنصر لازم يكون «مجدول» عشان يتنشر (اعتمده الأول لو مستني مراجعة).', 409);
  if (c.status !== 'ACTIVE') throw bad('الحملة لازم تكون شغّالة (مفعّلة) عشان العنصر يتنشر.', 409);
  const cfg = await CFG.getConfig(); const real = cfg.mode === 'LIVE' && liveAllowed();
  const r = await publishItem(id, { force: true });
  res.json({ real, result: r, item: itemView(await ST.getItem(id)) });
}));

export default router;
