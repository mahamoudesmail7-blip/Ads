// socialPublisher.js — publishes ONE planned item (post / photo / video / story / reel) through Meta's official Page endpoints.
//
// Safety, in the order it is applied:
//   1. state: only PLANNED (or a retryable FAILED) items; PUBLISHING is written BEFORE the first Graph write, so a crash can never lead to a
//      blind second post — a restart finds the item stuck in PUBLISHING and turns it into UNKNOWN (the owner confirms or retries).
//   2. fresh facts: the product must still be in stock and the price must be the one the text was written with (otherwise skipped / re-written).
//   3. duplicates: the same text (or a near-copy) never goes to the same Page twice in 30 days.
//   4. priorities: ads quota hot, Meta cool-down, or the Reels daily cap → the item simply waits (deferred), nothing is sent.
//   5. SIMULATION (the default): builds and validates the exact requests, sends NOTHING, records the item as SIMULATED.
//      LIVE needs the owner's switch AND SOCIAL_LIVE_PUBLISH=1 on the server.
import { getConfig, pageCfg } from './socialConfig.js';
import { getItem, updateItem, rangeItems, pushAlert } from './socialStore.js';
import { loadProducts } from './socialCatalog.js';
import { writeCopy, isDuplicate, fingerprint } from './socialContent.js';
import { getPageToken, getStatusLite, adsQuotaHot, flagPage } from './socialAuth.js';
import { sgPost, sgUpload, throttleState, liveAllowed, startRun } from './socialGraph.js';
import { resolveMedia } from './socialMedia.js';
import { addDays, cairoDate } from '../amb/dailyPlanTime.js';
import { canPublishItem, notifyPublished } from './socialCampaigns.js';

export const MAX_ATTEMPTS = 3;
export const REEL_DAILY_CAP = 25; // Meta: 30 API-published Reels per Page per 24 h — we keep a margin
export const STUCK_MS = 10 * 60_000;
const PERMISSION_CODES = new Set([10, 200, 220, 299, 368]);
const TOKEN_CODES = new Set([102, 190, 463, 467]);

/** Pure: the exact Graph calls an item needs (what SIMULATION shows, and what LIVE sends). Tokens are never part of it. */
export function buildRequests(item) {
  const pid = item.pageId; const m = item.media || { type: 'none' }; const text = item.text || '';
  if (item.kind === 'post') {
    if (m.type === 'image') return [{ step: 'photo', method: 'POST', path: `/${pid}/photos`, body: { url: m.url, caption: text, published: true } }];
    if (m.type === 'video') return [{ step: 'video', method: 'POST', path: `/${pid}/videos`, body: { file_url: m.url, description: text } }];
    return [{ step: 'feed', method: 'POST', path: `/${pid}/feed`, body: { message: text, ...(item.link ? { link: item.link } : {}) } }];
  }
  if (item.kind === 'story') {
    if (m.type === 'image') return [{ step: 'upload', method: 'POST', path: `/${pid}/photos`, body: { url: m.url, published: false } }, { step: 'story', method: 'POST', path: `/${pid}/photo_stories`, body: { photo_id: '{photo_id}' } }];
    if (m.type === 'video') return [{ step: 'start', method: 'POST', path: `/${pid}/video_stories`, body: { upload_phase: 'start' } }, { step: 'upload', method: 'UPLOAD', url: m.url }, { step: 'finish', method: 'POST', path: `/${pid}/video_stories`, body: { video_id: '{video_id}', upload_phase: 'finish' } }];
    return [];
  }
  if (item.kind === 'reel' && m.type === 'video') return [{ step: 'start', method: 'POST', path: `/${pid}/video_reels`, body: { upload_phase: 'start' } }, { step: 'upload', method: 'UPLOAD', url: m.url }, { step: 'finish', method: 'POST', path: `/${pid}/video_reels`, body: { video_id: '{video_id}', upload_phase: 'finish', video_state: 'PUBLISHED', description: text } }];
  return [];
}
/** Pure: why an item cannot be sent (null = fine). */
export function validateItem(item) {
  if (!['post', 'story', 'reel'].includes(item.kind)) return 'نوع محتوى غير معروف.';
  const m = item.media || { type: 'none' };
  if (item.kind === 'reel' && m.type !== 'video') return 'الـ Reel محتاج فيديو.';
  if (item.kind === 'story' && !['image', 'video'].includes(m.type)) return 'الاستوري محتاج صورة أو فيديو.';
  if (m.type !== 'none' && !/^https:\/\//i.test(m.url || '') && !/^blob:pp\/[A-Za-z0-9_-]{3,60}\/(?:img|vid)_[0-9a-f]{8}$/.test(m.url || '') && !/^r2:ws\/\d+\/campaigns\//.test(m.url || '')) return 'رابط الميديا لازم يكون https.';
  if (item.kind === 'post' && m.type === 'none' && !String(item.text || '').trim()) return 'البوست فاضي.';
  return null;
}

const classify = (e) => {
  const c = Number(e.graphCode);
  if (e.throttled) return 'THROTTLE';
  if (TOKEN_CODES.has(c)) return 'TOKEN';
  if (PERMISSION_CODES.has(c)) return 'PERMISSION';
  if (c === 1 || c === 2 || (e.status >= 500) || e.status === 0) return 'TRANSIENT';
  return 'FATAL';
};

async function run(steps, token) {
  const out = {}; let postId = null;
  for (const s of steps) {
    if (s.method === 'UPLOAD') { await sgUpload(out.upload_url, s.url, token); continue; }
    const body = Object.fromEntries(Object.entries(s.body).map(([k, v]) => [k, v === '{photo_id}' ? out.photo_id : v === '{video_id}' ? out.video_id : v]));
    const r = await sgPost(s.path, body, token);
    if (s.step === 'upload' || s.step === 'photo') out.photo_id = r.id; // photo (story step 1)
    if (s.step === 'start') { out.video_id = r.video_id; out.upload_url = r.upload_url; }
    if (['feed', 'photo', 'video', 'story', 'finish'].includes(s.step)) postId = r.post_id || r.id || out.video_id || postId;
  }
  return postId;
}

/**
 * @returns {Promise<{status:string, deferred?:boolean, reason?:string}>}
 * @param {{now?:Date, force?:boolean, deps?:object}} o  force = owner pressed «انشر دلوقتي» (still obeys every safety check except the schedule time)
 */
export async function publishItem(id, { now = new Date(), force = false, deps = {} } = {}) {
  const cfg = await getConfig(); let item = await getItem(id);
  if (!item) return { status: 'MISSING' };
  const retryable = item.status === 'FAILED' && item.attempts < MAX_ATTEMPTS && item.retryAfter && Date.parse(item.retryAfter) <= now.getTime();
  if (!(item.status === 'PLANNED' || retryable || (force && ['FAILED', 'UNKNOWN', 'SKIPPED'].includes(item.status)))) return { status: item.status, reason: 'الحالة مش بتسمح بالنشر.' };
  const mark = (patch) => updateItem(id, (i) => { Object.assign(i, patch); return { ...i }; });

  const page = (await getStatusLite()).pages.find((p) => p.id === item.pageId);
  if (!page || !page.hasToken) { await mark({ status: 'SKIPPED', error: 'الصفحة مش مربوطة.' }); return { status: 'SKIPPED' }; }
  if (page.fetchError) { await mark({ status: 'SKIPPED', error: `الصفحة محتاجة مراجعة: ${page.fetchError}` }); return { status: 'SKIPPED' }; }
  if (!pageCfg(cfg, item.pageId).enabled && !force && !item.campaignId) return { status: item.status, deferred: true, reason: 'الصفحة متوقفة.' };
  if (item.campaignId) { // a product-publishing campaign item: only while its campaign is live, and a video only once per Page per round
    const g = await canPublishItem(item);
    if (!g.ok) { if (g.skip) { await mark({ status: 'SKIPPED', error: g.reason }); return { status: 'SKIPPED', reason: g.reason }; } return { status: item.status, deferred: true, reason: g.reason }; }
  }

  // 2. fresh facts
  const prod = (await loadProducts({ cfg, ids: [item.productId] }))[0];
  if (!prod || prod.stockState === 'OUT' || prod.excluded) { await mark({ status: 'SKIPPED', error: 'المنتج نفد أو اتستبعد.' }); await pushAlert({ severity: 'info', code: 'OUT_OF_STOCK', message: `اتلغى نشر «${item.productName}» على ${item.pageName}: المنتج نفد أو مستبعد.`, pageId: item.pageId, itemId: id }); return { status: 'SKIPPED' }; }
  if (!item.edited && (prod.price ?? null) !== (item.facts?.price ?? null)) { // the price moved after the text was written → write it again from the new facts
    const history = (await rangeItems(addDays(item.date, -30), item.date)).filter((h) => h.pageId === item.pageId && h.id !== id && h.text).map((h) => h.text);
    const out = await writeCopy({ product: prod, kind: item.kind, pageName: item.pageName, seed: item.scheduledAtLocal, recent: history, aiAllowed: false, deps });
    item = await mark({ text: out.text, source: out.source, fingerprint: fingerprint(out.text), facts: { ...item.facts, price: prod.price } });
  }
  // 3. duplicates
  const recent = (await rangeItems(addDays(item.date, -30), item.date)).filter((h) => h.pageId === item.pageId && h.id !== id && ['PUBLISHED', 'PUBLISHING', 'SIMULATED'].includes(h.status) && h.text).map((h) => h.text);
  if (item.kind !== 'story' && !(item.campaignId && item.kind === 'reel') && item.text && isDuplicate(item.text, recent)) { await mark({ status: 'SKIPPED', error: 'نص مكرر على نفس الصفحة.' }); return { status: 'SKIPPED' }; }
  const invalid = validateItem(item);
  if (invalid) { await mark({ status: 'FAILED', error: invalid, retryAfter: null, attempts: MAX_ATTEMPTS }); return { status: 'FAILED', reason: invalid }; }

  // 4. priorities
  if (adsQuotaHot()) return { status: item.status, deferred: true, reason: 'حصة الإعلانات عالية — النشر مستني.' };
  const th = throttleState(); if (th.coolingDown) return { status: item.status, deferred: true, reason: `ميتا طلبت نهدّى (${th.reason}).` };
  if (item.kind === 'reel') {
    const since = new Date(now.getTime() - 24 * 3600_000).toISOString(); const day = await rangeItems(addDays(item.date, -1), item.date);
    if (day.filter((h) => h.pageId === item.pageId && h.kind === 'reel' && h.status === 'PUBLISHED' && h.publishedAt >= since).length >= REEL_DAILY_CAP) return { status: item.status, deferred: true, reason: 'وصلنا حد الـ Reels اليومي للصفحة.' };
  }

  let resolved;
  try { resolved = await resolveMedia(item, { deps }); } catch (e) { const msg = String(e.message || e).slice(0, 240); const att = item.attempts + 1; await mark({ status: 'FAILED', error: msg, attempts: att, retryAfter: att >= MAX_ATTEMPTS ? null : new Date(now.getTime() + 5 * 60_000 * att).toISOString() }); return { status: 'FAILED', reason: msg }; }
  const steps = buildRequests({ ...item, media: resolved.media });
  // 5. SIMULATION: nothing leaves the server
  if (cfg.mode !== 'LIVE' || !liveAllowed()) {
    await mark({ status: 'SIMULATED', simulatedAt: now.toISOString(), error: null, requests: steps.map((s) => ({ step: s.step, method: s.method, path: s.path || null })), composed: resolved.composed || null, attempts: item.attempts + 1 });
    return { status: 'SIMULATED' };
  }

  // LIVE — Meta must be able to fetch our own links (designed images / Story pictures)
  if (!resolved.publicLink) { const msg = 'السيرفر مالوش عنوان عام https (BACKEND_URL) — ميتا مش هتقدر تنزّل الصورة.'; await mark({ status: 'FAILED', error: msg, retryAfter: null, attempts: MAX_ATTEMPTS }); return { status: 'FAILED', reason: msg }; }
  // atomic claim: only ONE caller (scheduler tick / owner click) can move the item to PUBLISHING — the loser sends nothing
  const claimed = await updateItem(id, (i) => { const ok = i.status === 'PLANNED' || (i.status === 'FAILED' && i.attempts < MAX_ATTEMPTS) || (force && ['FAILED', 'UNKNOWN', 'SKIPPED'].includes(i.status)); if (!ok) return false; Object.assign(i, { status: 'PUBLISHING', startedAt: now.toISOString(), attempts: i.attempts + 1, error: null }); return true; });
  if (!claimed) return { status: 'BUSY', deferred: true, reason: 'عنصر شغّال دلوقتي في عملية تانية.' };
  startRun();
  try {
    const token = await getPageToken(item.pageId);
    const postId = await run(steps, token);
    await mark({ status: 'PUBLISHED', postId: postId || null, publishedAt: new Date().toISOString(), error: null });
    if (item.campaignId) await notifyPublished(item).catch(() => {});
    return { status: 'PUBLISHED', postId };
  } catch (e) {
    const kind = classify(e); const msg = String(e.message || e).slice(0, 240);
    if (kind === 'THROTTLE') { await mark({ status: 'PLANNED', error: null, attempts: item.attempts }); return { status: 'PLANNED', deferred: true, reason: msg }; }
    if (kind === 'TOKEN') { await flagPage(item.pageId, 'التوكن اترفض — أعد ربط الصفحات'); await pushAlert({ severity: 'error', code: 'TOKEN', message: `توكن «${item.pageName}» اترفض. أعد الربط. (النشر على الصفحة دي اتوقف)`, pageId: item.pageId, itemId: id }); }
    else if (kind === 'PERMISSION') await pushAlert({ severity: 'error', code: 'PERMISSION', message: `ميتا رفضت النشر على «${item.pageName}»: ${msg}`, pageId: item.pageId, itemId: id });
    const final = kind === 'TOKEN' || kind === 'PERMISSION' || kind === 'FATAL' || item.attempts + 1 >= MAX_ATTEMPTS;
    await mark({ status: 'FAILED', error: msg, retryAfter: final ? null : new Date(Date.now() + 5 * 60_000 * (item.attempts + 1)).toISOString(), ...(final ? { attempts: Math.max(item.attempts + 1, MAX_ATTEMPTS) } : {}) });
    if (final && kind !== 'TOKEN' && kind !== 'PERMISSION') await pushAlert({ severity: 'error', code: 'PUBLISH_FAILED', message: `فشل نشر «${item.productName}» على «${item.pageName}»: ${msg}`, pageId: item.pageId, itemId: id });
    return { status: 'FAILED', reason: msg };
  }
}

/** After a restart / crash: an item still PUBLISHING after STUCK_MS may or may not have reached Meta → UNKNOWN (never auto-retried). */
export async function recoverStuck({ now = new Date() } = {}) {
  let n = 0;
  for (const date of [addDays(cairoDate(now), -1), cairoDate(now), addDays(cairoDate(now), 1)]) {
    for (const it of (await rangeItems(date, date)).filter((i) => i.status === 'PUBLISHING' && now.getTime() - Date.parse(i.startedAt || 0) > STUCK_MS)) {
      await updateItem(it.id, (i) => { if (i.status === 'PUBLISHING') { i.status = 'UNKNOWN'; i.error = 'النشر اتقطع في النص — اتأكد من الصفحة قبل ما تعيد المحاولة.'; } });
      await pushAlert({ severity: 'warn', code: 'STUCK', message: `نشر «${it.productName}» على «${it.pageName}» اتقطع — مش معروف إن كان وصل. راجع الصفحة.`, pageId: it.pageId, itemId: it.id }); n += 1;
    }
  }
  return n;
}

export { sgPost };
