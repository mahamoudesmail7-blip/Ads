// socialCampaigns.js — «حملات نشر المنتجات» (Product Publishing Campaigns), a layer ON TOP of the existing AI Social Media engine.
//
// A campaign = one product + one or more connected Pages + a set of kinds (Reels from uploaded videos, daily Posts, Stories) + a schedule.
// It creates ordinary content ITEMS (the same rows the planner makes: social-items:YYYY-MM-DD) tagged with campaignId, so everything
// downstream is reused unchanged: the 60 s scheduler, publishItem (SIMULATION / LIVE gates, retries, claims, Meta limits), results, alerts.
//
//   • Storage: one settings row `social-campaigns` (no schema change). Videos live in cf_blobs under `pp/<campaignId>/vid_<hex8>` — the same
//     key space the signed public media links already serve (workspace-bound), so a Reel is published exactly like any other blob video.
//   • A video is published at most ONCE per Page per «round». Publishing the same videos again needs the owner's decision (a new round).
//   • When the last video of a campaign is done the campaign STOPS publishing videos and asks (alert + 3 choices); it never republishes by itself.
//   • Nothing here talks to Meta. Publishing stays behind SIMULATION / the live gate / the automation switch.
import crypto from 'node:crypto';
import { mutateRow, readOnly, bad, dayItems, mutateDay, addItems, newItemId, pushAlert } from './socialStore.js';
import { getConfig, LIMITS } from './socialConfig.js';
import { getStatusLite } from './socialAuth.js';
import { loadProducts, mediaFor, loadProjects } from './socialCatalog.js';
import { writeCopy, fingerprint } from './socialContent.js';
import { chooseMedia } from './socialPlanner.js';
import { putBlob, readBlob } from './socialMedia.js';
import * as R2 from './socialStorage.js';
import { addDays, cairoDate, dueAtTime } from '../amb/dailyPlanTime.js';

const ROW = 'social-campaigns';
const fallback = () => ({ campaigns: [] });
export const MAX_VIDEOS = 100; export const MAX_VIDEO_BYTES = 120 * 1024 * 1024; export const MAX_PER_DAY = 5; export const MAX_PLAN_DAYS = 120;
export const ENDING_WARN_DAYS = 3;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/; const DATE = /^\d{4}-\d{2}-\d{2}$/;
const REMOVABLE = new Set(['PLANNED', 'PENDING_REVIEW', 'NEEDS_MEDIA']); // unsent items a re-plan may replace
const SENT = new Set(['PUBLISHED', 'PUBLISHING', 'SIMULATED', 'UNKNOWN']);
const MODES = ['AI', 'MANUAL', 'AI_REVIEW']; const ON_END = ['ASK', 'WAIT', 'STOP'];
export const STATUS_AR = { DRAFT: 'مسودة', ACTIVE: 'جاري النشر', PAUSED: 'متوقفة', AWAITING_DECISION: 'اكتملت — في انتظار قرارك', ENDED: 'منتهية' };

const toMin = (h) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
const toHHMM = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const int = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const str = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

// ---------------------------------------------------------------- pure helpers
/** perDay ↔ duration: whichever the owner fixed, the other is computed. mode 'perDay' (default) → days = ceil(total / perDay); 'duration' → perDay = ceil(total / days). */
export function computeDistribution({ total, perDay = 1, durationDays = 10, mode = 'perDay' }) {
  const n = Math.max(0, Math.round(Number(total) || 0));
  if (!n) return { perDay: int(perDay, 1, MAX_PER_DAY, 1), days: int(durationDays, 1, MAX_PLAN_DAYS, 10), total: 0 };
  if (mode === 'duration') { const d = int(durationDays, 1, MAX_PLAN_DAYS, 10); const p = Math.min(MAX_PER_DAY, Math.ceil(n / d)); return { perDay: p, days: Math.ceil(n / p), total: n }; }
  const p = int(perDay, 1, MAX_PER_DAY, 1); return { perDay: p, days: Math.min(MAX_PLAN_DAYS, Math.ceil(n / p)), total: n };
}
/** The times of day (HH:MM) of the video slots: the owner's manual list, or first time + a fixed gap (in hours), perDay of them, all before midnight. */
export function videoSlotTimes(plan = {}) {
  const manual = [...new Set((plan.manualTimes || []).filter((t) => HHMM.test(t)))].sort();
  if (manual.length) return manual.slice(0, MAX_PER_DAY);
  const first = HHMM.test(plan.firstTime) ? toMin(plan.firstTime) : 600; const gap = Math.max(30, Math.round((Number(plan.gapHours) || 4) * 60)); const out = [];
  for (let k = 0; k < int(plan.perDay, 1, MAX_PER_DAY, 1); k += 1) { const m = first + k * gap; if (m > 23 * 60 + 30) break; out.push(toHHMM(m)); }
  return out;
}
const postTimes = (p = {}) => { const t = [...new Set((p.times || []).filter((x) => HHMM.test(x)))].sort(); if (t.length) return t.slice(0, LIMITS.post); const n = int(p.perDay, 0, LIMITS.post, 0); const d = ['12:00', '18:00', '15:00', '21:00', '09:00']; return d.slice(0, n).sort(); };
const storyTimes = (s = {}) => { const t = [...new Set((s.times || []).filter((x) => HHMM.test(x)))].sort(); if (t.length) return t.slice(0, LIMITS.story); const n = int(s.perDay, 0, LIMITS.story, 0); const d = ['13:00', '19:00', '16:00', '22:00', '10:00']; return d.slice(0, n).sort(); };
const weekdayOk = (date, weekdays) => !Array.isArray(weekdays) || !weekdays.length || weekdays.includes(new Date(`${date}T00:00:00Z`).getUTCDay());
export const slotKey = (i) => `${i.campaignId}|${i.pageId}|${i.kind}|${i.scheduledAtLocal}`;

// ---------------------------------------------------------------- storage
const publicVideo = (v) => ({ storage: v.storage === 'r2' ? 'r2' : 'db', poster: !!v.poster, id: v.id, title: v.title, bytes: v.bytes, durationSec: v.durationSec || null, mime: v.mime, addedAt: v.addedAt, round: v.round || 1 });
export const publicCampaign = (c) => ({ ...c, pending: undefined, pendingUploads: (c.pending || []).length, videos: (c.videos || []).map(publicVideo), statusAr: STATUS_AR[c.status] || c.status });
export async function listCampaigns() { return (await readOnly(ROW, fallback)).campaigns || []; }
export async function getCampaign(id) { return (await listCampaigns()).find((c) => c.id === id) || null; }
const mutate = (fn) => mutateRow(ROW, fallback, (d) => { d.campaigns = d.campaigns || []; return fn(d.campaigns); });
const mutateOne = (id, fn) => mutate((list) => { const c = list.find((x) => x.id === id); if (!c) throw bad('الحملة مش موجودة.', 404); c.updatedAt = new Date().toISOString(); return fn(c, list); });
const newId = () => `c_${crypto.randomBytes(4).toString('hex')}`;
const videoKey = (campaignId, videoId) => `pp/${campaignId}/${videoId}`;

const defaults = (productId, productName, userId) => ({
  id: newId(), name: productName ? `حملة ${productName}`.slice(0, 80) : 'حملة جديدة', productId, productName: productName || '', status: 'DRAFT',
  pageIds: [], kinds: { reel: true, post: false, story: false }, startDate: cairoDate(), durationDays: 10, distribute: 'perDay',
  videoPlan: { perDay: 3, firstTime: '10:00', gapHours: 4, weekdays: null, manualTimes: [] },
  posts: { perDay: 1, times: [], mode: 'AI_REVIEW', manualTexts: [], continueAfterVideos: true }, stories: { perDay: 0, times: [] },
  onVideosEnd: 'ASK', videos: [], round: 1, dates: [], notice: { warned: false, doneNotified: false }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: userId ?? null,
});

/** Validates + applies an owner patch (whitelist; nothing else is ever taken from the client). */
export function applyPatch(c, p = {}) {
  if (p.name !== undefined) c.name = str(p.name, 80) || c.name;
  if (p.pageIds !== undefined) { if (!Array.isArray(p.pageIds) || p.pageIds.length > 60 || !p.pageIds.every((x) => /^\d{3,25}$/.test(String(x)))) throw bad('اختيار صفحات غير صالح.'); c.pageIds = [...new Set(p.pageIds.map(String))]; }
  if (p.kinds !== undefined) c.kinds = { reel: !!p.kinds.reel, post: !!p.kinds.post, story: !!p.kinds.story };
  if (p.startDate !== undefined) { if (!DATE.test(String(p.startDate))) throw bad('تاريخ البداية غير صالح.'); c.startDate = String(p.startDate); }
  if (p.durationDays !== undefined) c.durationDays = int(p.durationDays, 1, MAX_PLAN_DAYS, c.durationDays);
  if (p.distribute !== undefined) c.distribute = p.distribute === 'duration' ? 'duration' : 'perDay';
  if (p.videoPlan) {
    const v = { ...c.videoPlan }; const q = p.videoPlan;
    if (q.perDay !== undefined) v.perDay = int(q.perDay, 1, MAX_PER_DAY, v.perDay);
    if (q.firstTime !== undefined) { if (!HHMM.test(q.firstTime)) throw bad('ميعاد أول فيديو غير صالح (HH:MM).'); v.firstTime = q.firstTime; }
    if (q.gapHours !== undefined) { const g = Number(q.gapHours); if (!(g >= 0.5 && g <= 12)) throw bad('الفاصل بين الفيديوهات من نص ساعة لـ 12 ساعة.'); v.gapHours = g; }
    if (q.weekdays !== undefined) v.weekdays = Array.isArray(q.weekdays) && q.weekdays.length && q.weekdays.length < 7 ? [...new Set(q.weekdays.map((x) => int(x, 0, 6, 0)))].sort() : null;
    if (q.manualTimes !== undefined) { if (!Array.isArray(q.manualTimes) || !q.manualTimes.every((t) => HHMM.test(t))) throw bad('مواعيد يدوية غير صالحة (HH:MM).'); v.manualTimes = [...new Set(q.manualTimes)].sort().slice(0, MAX_PER_DAY); if (v.manualTimes.length) v.perDay = v.manualTimes.length; }
    c.videoPlan = v;
  }
  if (p.posts) {
    const o = { ...c.posts }; const q = p.posts;
    if (q.perDay !== undefined) o.perDay = int(q.perDay, 0, LIMITS.post, o.perDay);
    if (q.times !== undefined) { if (!Array.isArray(q.times) || !q.times.every((t) => HHMM.test(t))) throw bad('مواعيد البوستات غير صالحة (HH:MM).'); o.times = [...new Set(q.times)].sort().slice(0, LIMITS.post); if (o.times.length) o.perDay = o.times.length; }
    if (q.mode !== undefined) { if (!MODES.includes(q.mode)) throw bad('طريقة كتابة البوست غير صالحة.'); o.mode = q.mode; }
    if (q.manualTexts !== undefined) o.manualTexts = (Array.isArray(q.manualTexts) ? q.manualTexts : []).map((t) => str(t, 600)).filter(Boolean).slice(0, 60);
    if (q.continueAfterVideos !== undefined) o.continueAfterVideos = q.continueAfterVideos === true;
    c.posts = o;
  }
  if (p.stories) { const o = { ...c.stories }; const q = p.stories; if (q.perDay !== undefined) o.perDay = int(q.perDay, 0, LIMITS.story, o.perDay); if (q.times !== undefined) { if (!Array.isArray(q.times) || !q.times.every((t) => HHMM.test(t))) throw bad('مواعيد الاستوري غير صالحة (HH:MM).'); o.times = [...new Set(q.times)].sort().slice(0, LIMITS.story); if (o.times.length) o.perDay = o.times.length; } c.stories = o; }
  if (p.onVideosEnd !== undefined) { if (!ON_END.includes(p.onVideosEnd)) throw bad('اختيار «عند انتهاء الفيديوهات» غير صالح.'); c.onVideosEnd = p.onVideosEnd; }
  return c;
}
/** Applies the perDay/duration choice to the campaign (recomputes the other number from the current video count). */
function distribute(c) {
  const d = computeDistribution({ total: c.videos.filter((v) => (v.round || 1) === c.round).length, perDay: c.videoPlan.perDay, durationDays: c.durationDays, mode: c.distribute });
  if (c.distribute === 'duration' && !c.videoPlan.manualTimes?.length) c.videoPlan.perDay = d.perDay;
  c.durationDays = c.kinds.reel && d.total ? Math.max(1, d.days) : c.durationDays; return d;
}

// ---------------------------------------------------------------- lifecycle
export async function createDraft({ productId, userId = null }) {
  const prod = (await loadProducts({ cfg: await getConfig(), ids: [Number(productId)] }))[0];
  if (!prod) throw bad('اختار منتج من السيستم.');
  const c = defaults(prod.id, prod.name, userId); await mutate((list) => { if (list.length >= 200) throw bad('وصلت الحد الأقصى للحملات (200).'); list.push(c); }); return c;
}
export async function updateCampaign(id, patch, { now = new Date() } = {}) {
  const c = await mutateOne(id, (x) => { if (x.status === 'ENDED') throw bad('الحملة منتهية — مينفعش تتعدّل.', 409); const wasActive = x.status === 'ACTIVE'; applyPatch(x, patch); distribute(x); return { ...x, _wasActive: wasActive }; });
  if (c._wasActive) await planCampaign(id, { now });
  return getCampaign(id);
}
export async function removeCampaign(id) {
  const c = await getCampaign(id); if (!c) throw bad('الحملة مش موجودة.', 404);
  if (c.status !== 'DRAFT' && c.status !== 'ENDED') throw bad('أنهي الحملة الأول قبل ما تمسحها.', 409);
  await clearItems(c, () => true); for (const v of c.videos) await dropVideoFiles(c.id, v); for (const p of c.pending || []) await R2.del(p.key).catch(() => {});
  await mutate((list) => { const i = list.findIndex((x) => x.id === id); if (i >= 0) list.splice(i, 1); }); return true;
}
async function dropBlob(key) { const { prisma } = await import('../../prisma.js'); await prisma.cfBlob.deleteMany({ where: { key } }).catch(() => {}); }

/** Why a campaign cannot start (null = fine). Blocks two live campaigns for the same product on the same Page + kind with overlapping dates. */
export async function validateActivation(c, { now = new Date(), all = null } = {}) {
  if (!c.pageIds.length) return 'اختار صفحة واحدة على الأقل.';
  if (!c.kinds.reel && !c.kinds.post && !c.kinds.story) return 'اختار نوع محتوى واحد على الأقل.';
  if (c.kinds.reel && !c.videos.filter((v) => (v.round || 1) === c.round).length) return 'ارفع فيديو واحد على الأقل (أو شيل «Reels»).';
  if (c.kinds.post && c.posts.mode === 'MANUAL' && !c.posts.perDay && !c.posts.times.length) return 'حدد عدد البوستات اليومية.';
  if (c.kinds.reel && !videoSlotTimes({ ...c.videoPlan, perDay: c.videoPlan.perDay }).length) return 'مواعيد الفيديوهات غير صالحة.';
  const st = await getStatusLite(); if (!st.connected) return 'مفيش ربط للنشر — اربط الصفحات الأول.';
  for (const pid of c.pageIds) { const pg = st.pages.find((p) => p.id === pid); if (!pg || !pg.hasToken || pg.fetchError) return `الصفحة ${pg?.name || pid} مش مربوطة أو محتاجة مراجعة.`; }
  const prod = (await loadProducts({ cfg: await getConfig(), ids: [c.productId] }))[0]; if (!prod || !prod.eligible) return 'المنتج مش متاح (نفد أو مستبعد).';
  const end = campaignEnd(c);
  for (const o of (all || await listCampaigns())) {
    if (o.id === c.id || !['ACTIVE', 'PAUSED', 'AWAITING_DECISION'].includes(o.status) || o.productId !== c.productId) continue;
    const sharePages = o.pageIds.filter((p) => c.pageIds.includes(p)); const shareKinds = ['reel', 'post', 'story'].filter((k) => o.kinds[k] && c.kinds[k]);
    if (sharePages.length && shareKinds.length && o.startDate <= end && campaignEnd(o) >= c.startDate) return `فيه حملة تانية («${o.name}») لنفس المنتج على نفس الصفحة وفي نفس الفترة — أوقفها أو غيّر التواريخ.`;
  }
  return null;
}
export const campaignEnd = (c) => { const last = (c.dates || []).slice().sort().pop(); const byDur = addDays(c.startDate, Math.max(1, c.durationDays) - 1); return last && last > byDur ? last : byDur; };

export async function activate(id, { now = new Date() } = {}) {
  const c = await getCampaign(id); if (!c) throw bad('الحملة مش موجودة.', 404);
  if (!['DRAFT', 'PAUSED'].includes(c.status)) throw bad('الحملة دي شغّالة أو منتهية.', 409);
  const why = await validateActivation(c, { now }); if (why) throw bad(why, 409);
  await mutateOne(id, (x) => { x.status = 'ACTIVE'; x.notice = { warned: false, doneNotified: false }; if (x.startDate < cairoDate(now)) x.startDate = cairoDate(now); });
  const r = await planCampaign(id, { now }); return { campaign: await getCampaign(id), plan: r };
}
export async function pause(id) {
  const c = await getCampaign(id); if (!c) throw bad('الحملة مش موجودة.', 404); if (c.status !== 'ACTIVE') throw bad('الحملة مش شغّالة.', 409);
  const removed = await clearItems(c, (i) => REMOVABLE.has(i.status) && !(i.edited && i.kind !== 'reel')); await mutateOne(id, (x) => { x.status = 'PAUSED'; }); return { removed };
}
export async function resume(id, { now = new Date() } = {}) { return activate(id, { now }); }
export async function endCampaign(id) {
  const c = await getCampaign(id); if (!c) throw bad('الحملة مش موجودة.', 404); if (c.status === 'ENDED') return c;
  await clearItems(c, (i) => REMOVABLE.has(i.status)); await mutateOne(id, (x) => { x.status = 'ENDED'; x.endedAt = new Date().toISOString(); }); return getCampaign(id);
}

// ---------------------------------------------------------------- videos
// New videos live ONLY in the private R2 bucket (key ws/<workspace>/campaigns/<campaign>/vid_x.mp4); Neon keeps the record. Videos stored earlier in Neon
// (cf_blobs, storage !== 'r2') keep working. With R2 not connected, new uploads are refused — never silently stored in Neon.
const isMp4 = (b) => b.length > 12 && b.subarray(4, 8).toString('latin1') === 'ftyp'; // mp4 / mov container
const isR2 = (v) => v?.storage === 'r2';
const vidExt = (mime, name) => (/quicktime/i.test(String(mime)) || /\.mov$/i.test(String(name)) ? 'mov' : 'mp4');
const vidMime = (ext) => (ext === 'mov' ? 'video/quicktime' : 'video/mp4');
export const mediaRefOf = (c, v) => (isR2(v) ? `r2:${v.key}` : `blob:${videoKey(c.id, v.id)}`);
const titleOf = (name) => str(String(name || 'video').replace(/\.[a-z0-9]{2,4}$/i, ''), 80) || 'فيديو';
const MAX_PENDING = 120; const PENDING_TTL_MS = 24 * 3600_000;
const videoCount = (c) => (c.videos || []).length + (c.pending || []).length;

/** Step 1 of a direct upload: validates, reserves a video id and returns a short-lived presigned PUT the browser uploads to (bytes never touch this server). */
export async function startUpload(id, { name = 'video', size, mime = 'video/mp4', durationSec = null } = {}) {
  if (!R2.isConfigured()) throw new R2.StorageNotConnected();
  const c = await getCampaign(id); if (!c) throw bad('الحملة مش موجودة.', 404); if (c.status === 'ENDED') throw bad('الحملة منتهية.', 409);
  const n = Number(size); if (!(n > 0)) throw bad('حجم الفيديو غير معروف.'); if (n > R2.maxVideoBytes()) throw bad(`الفيديو أكبر من ${Math.round(R2.maxVideoBytes() / 1048576)} ميجا.`, 413);
  if (!/^video\/(mp4|quicktime)$/i.test(String(mime)) && !/\.(mp4|mov)$/i.test(String(name))) throw bad('الفيديو لازم يكون MP4 أو MOV — ميتا بتقبل الصيغتين دول للـ Reels.', 415);
  if (videoCount(c) >= MAX_VIDEOS) throw bad(`الحد الأقصى ${MAX_VIDEOS} فيديو للحملة.`, 409);
  const ext = vidExt(mime, name); const vid = `vid_${crypto.randomBytes(4).toString('hex')}`; const key = R2.keyFor(id, `${vid}.${ext}`); const ct = vidMime(ext);
  await mutateOne(id, (x) => { x.pending = (x.pending || []).filter((p) => Date.now() - Date.parse(p.at) < PENDING_TTL_MS).slice(-(MAX_PENDING - 1)); x.pending.push({ id: vid, key, ext, name: str(String(name), 120), size: n, durationSec: Number(durationSec) > 0 ? Math.round(Number(durationSec)) : null, at: new Date().toISOString() }); });
  const p = R2.presignPut(key, { ttlSec: 3600 });
  return { videoId: vid, upload: { method: 'PUT', url: p.url, headers: { 'Content-Type': ct }, expiresInSec: p.expiresInSec }, maxBytes: R2.maxVideoBytes() };
}
/** Step 2: the browser finished the PUT — check the object really exists, is the size we reserved, is a real MP4/MOV and is not a duplicate; then register it. */
export async function completeUpload(id, videoId, { durationSec = null } = {}) {
  const c0 = await getCampaign(id); if (!c0) throw bad('الحملة مش موجودة.', 404);
  const p = (c0.pending || []).find((x) => x.id === videoId); if (!p) throw bad('الرفع ده مش مسجّل (ممكن يكون انتهت صلاحيته).', 404);
  const drop = async () => { await R2.del(p.key); await mutateOne(id, (x) => { x.pending = (x.pending || []).filter((y) => y.id !== videoId); }); };
  const h = await R2.head(p.key); if (!h) throw bad('الفيديو ماوصلش للتخزين — جرّب ترفعه تاني.', 409);
  if (!h.bytes || h.bytes > R2.maxVideoBytes() || h.bytes !== p.size) { await drop(); throw bad('حجم الفيديو المرفوع مش مطابق — اترفض.', 422); }
  const head = await R2.firstBytes(p.key, 16); if (!isMp4(head)) { await drop(); throw bad('الملف مش فيديو MP4/MOV صالح — اترفض.', 415); }
  return registerVideo(id, { vid: videoId, key: p.key, ext: p.ext, name: p.name, bytes: h.bytes, durationSec: Number(durationSec) > 0 ? durationSec : p.durationSec, sha: `etag:${h.etag}:${h.bytes}` }, { pendingId: videoId });
}
/** Common tail: add the record to Neon (dedupe inside the round), wake a finished campaign the owner just fed, re-plan a live one. */
async function registerVideo(id, { vid, key, ext, name, bytes, durationSec, sha }, { pendingId = null } = {}) {
  const c0 = await getCampaign(id); if (!c0) throw bad('الحملة مش موجودة.', 404);
  const rec = { id: vid, storage: 'r2', key, title: titleOf(name), bytes, mime: vidMime(ext), durationSec: Number(durationSec) > 0 ? Math.round(Number(durationSec)) : null, addedAt: new Date().toISOString(), round: c0.round, sha };
  let dup = null;
  await mutateOne(id, (x) => { if (pendingId) x.pending = (x.pending || []).filter((y) => y.id !== pendingId); dup = (x.videos || []).find((v) => v.sha === rec.sha && (v.round || 1) === x.round); if (dup) return; x.videos.push(rec); distribute(x); });
  if (dup) { await R2.del(key); throw bad(`الفيديو ده اتضاف قبل كده («${dup.title}»).`, 409); }
  const c = await getCampaign(id);
  if (c.status === 'AWAITING_DECISION') await mutateOne(id, (x) => { x.status = 'ACTIVE'; x.notice = { warned: false, doneNotified: false }; });
  if (['ACTIVE', 'AWAITING_DECISION'].includes(c.status)) await planCampaign(id);
  return publicVideo(rec);
}
/** Server-side upload (API / small files): same storage, same checks — still R2 only. */
export async function addVideo(id, { buffer, name = 'video', mime = 'video/mp4', durationSec = null }) {
  if (!R2.isConfigured()) throw new R2.StorageNotConnected();
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw bad('الملف فاضي.');
  if (buffer.length > R2.maxVideoBytes()) throw bad(`الفيديو أكبر من ${Math.round(R2.maxVideoBytes() / 1048576)} ميجا.`, 413);
  if (!isMp4(buffer)) throw bad('الفيديو لازم يكون MP4 (أو MOV) — ميتا بتقبل الصيغتين دول للـ Reels.', 415);
  const c0 = await getCampaign(id); if (!c0) throw bad('الحملة مش موجودة.', 404); if (c0.status === 'ENDED') throw bad('الحملة منتهية.', 409);
  if (videoCount(c0) >= MAX_VIDEOS) throw bad(`الحد الأقصى ${MAX_VIDEOS} فيديو للحملة.`, 409);
  const ext = vidExt(mime, name); const vid = `vid_${crypto.randomBytes(4).toString('hex')}`; const key = R2.keyFor(id, `${vid}.${ext}`);
  await R2.putObject(key, buffer, vidMime(ext));
  return registerVideo(id, { vid, key, ext, name, bytes: buffer.length, durationSec, sha: crypto.createHash('sha1').update(buffer).digest('hex') });
}
/** Removes a video's files wherever they are (R2 or the old Neon blobs). Best effort. */
async function dropVideoFiles(cid, v) {
  if (isR2(v)) { await R2.del(v.key).catch(() => {}); if (v.posterKey) await R2.del(v.posterKey).catch(() => {}); return; }
  await dropBlob(videoKey(cid, v.id)); await dropBlob(posterKey(cid, v.id));
}
export async function removeVideo(id, videoId) {
  const c = await getCampaign(id); if (!c) throw bad('الحملة مش موجودة.', 404); const v = c.videos.find((x) => x.id === videoId); if (!v) throw bad('الفيديو مش موجود.', 404);
  const items = await campaignItems(c); if (items.some((i) => i.videoId === videoId && SENT.has(i.status))) throw bad('الفيديو ده اتنشر خلاص — مينفعش يتمسح.', 409);
  await clearItems(c, (i) => i.videoId === videoId && REMOVABLE.has(i.status));
  await mutateOne(id, (x) => { x.videos = x.videos.filter((y) => y.id !== videoId); distribute(x); }); await dropVideoFiles(id, v);
  if (c.status === 'ACTIVE') await planCampaign(id); return true;
}
const posterKey = (campaignId, videoId) => `pp/${campaignId}/img_${videoId.slice(4)}`; // legacy (Neon) poster: same 8 hex as the video
export async function setPoster(id, videoId, buffer) {
  const c = await getCampaign(id); const v = c?.videos.find((x) => x.id === videoId); if (!v) throw bad('الفيديو مش موجود.', 404);
  if (!Buffer.isBuffer(buffer) || buffer.length < 100 || buffer.length > 600 * 1024 || buffer[0] !== 0xff || buffer[1] !== 0xd8) throw bad('الصورة المصغّرة لازم تكون JPEG صغيرة.', 415);
  if (isR2(v)) { const pk = R2.keyFor(id, `pst_${videoId.slice(4)}.jpg`); await R2.putObject(pk, buffer, 'image/jpeg'); await mutateOne(id, (x) => { const y = x.videos.find((z) => z.id === videoId); if (y) { y.poster = true; y.posterKey = pk; } }); return true; }
  await putBlob(posterKey(id, videoId), buffer, 'image/jpeg'); await mutateOne(id, (x) => { const y = x.videos.find((z) => z.id === videoId); if (y) y.poster = true; }); return true;
}
export async function readPoster(id, videoId) {
  const c = await getCampaign(id); const v = c?.videos.find((x) => x.id === videoId && x.poster); if (!v) return null;
  if (isR2(v)) { const o = await R2.getObject(v.posterKey); return o ? { data: o.data, mime: 'image/jpeg' } : null; }
  return readBlob(posterKey(id, videoId));
}
/** Legacy (Neon) bytes — only for videos stored before R2. R2 videos are previewed through a short-lived presigned link instead. */
export async function readVideo(id, videoId) { const c = await getCampaign(id); const v = c?.videos.find((x) => x.id === videoId); if (!v || isR2(v)) return null; return readBlob(videoKey(id, videoId)); }
/** Short-lived private link to preview an R2 video (null for a Neon one). */
export async function previewUrl(id, videoId, ttlSec = 900) { const c = await getCampaign(id); const v = c?.videos.find((x) => x.id === videoId); if (!v) throw bad('الفيديو مش موجود.', 404); return isR2(v) ? R2.presignGet(v.key, { ttlSec }).url : null; }
/** Uploads that were reserved but never completed (closed tab, failed PUT) — delete the stray objects after a day. */
export async function sweepPending(now = Date.now()) {
  let n = 0;
  for (const c of await listCampaigns()) {
    const old = (c.pending || []).filter((p) => now - Date.parse(p.at) > PENDING_TTL_MS); if (!old.length) continue;
    for (const p of old) { await R2.del(p.key).catch(() => {}); n += 1; }
    await mutateOne(c.id, (x) => { x.pending = (x.pending || []).filter((p) => now - Date.parse(p.at) <= PENDING_TTL_MS); });
  }
  return n;
}

// ---------------------------------------------------------------- items of a campaign
export async function campaignItems(c) {
  const out = []; const dates = [...new Set(c.dates || [])];
  for (const d of dates) for (const i of await dayItems(d)) if (i.campaignId === c.id) out.push(i);
  return out;
}
async function clearItems(c, pred) {
  let n = 0; for (const d of [...new Set(c.dates || [])]) n += await mutateDay(d, (items) => { let k = 0; for (let i = items.length - 1; i >= 0; i -= 1) if (items[i].campaignId === c.id && pred(items[i])) { items.splice(i, 1); k += 1; } return k; });
  return n;
}

// ---------------------------------------------------------------- planning (idempotent: removes the unsent plan and rebuilds it from what is left)
export async function planCampaign(id, { now = new Date(), deps = {} } = {}) {
  const c0 = await getCampaign(id); const out = { created: 0, videos: 0, posts: 0, stories: 0, notes: [] };
  if (!c0 || c0.status !== 'ACTIVE') return out;
  await clearItems(c0, (i) => REMOVABLE.has(i.status) && !(i.edited && i.kind !== 'reel'));
  const cfg = await getConfig(); const st = await getStatusLite(); const prod = (await loadProducts({ cfg, ids: [c0.productId] }))[0];
  if (!prod || !prod.eligible) { out.notes.push('المنتج مش متاح — الحملة محتاجة مراجعة.'); return out; }
  const pages = c0.pageIds.map((pid) => st.pages.find((p) => p.id === pid)).filter((p) => p && p.hasToken && !p.fetchError);
  if (!pages.length) { out.notes.push('مفيش صفحات سليمة في الحملة.'); return out; }
  const today = cairoDate(now); const nowMs = now.getTime(); const begin = c0.startDate > today ? c0.startDate : today;
  const keep = await campaignItems(c0); const taken = new Set(keep.map(slotKey));
  const usedVideo = new Map(); for (const i of keep) if (i.kind === 'reel' && i.videoId && i.status !== 'SKIPPED') { const k = i.pageId; if (!usedVideo.has(k)) usedVideo.set(k, new Set()); usedVideo.get(k).add(`${i.round || 1}:${i.videoId}`); }
  const dayCache = new Map(); const dayOf = async (d) => { if (!dayCache.has(d)) dayCache.set(d, [...await dayItems(d)]); return dayCache.get(d); };
  const created = new Map(); const addOut = (d, it) => { if (!created.has(d)) created.set(d, []); created.get(d).push(it); (dayCache.get(d) || []).push(it); };
  const busyNear = async (d, pageId, at) => (await dayOf(d)).some((i) => i.pageId === pageId && !['SKIPPED', 'EXCLUDED'].includes(i.status) && Math.abs(Date.parse(i.scheduledAt) - at) < 4 * 60_000);
  const mk = (pg, kind, date, hhmm, extra) => ({ id: newItemId(date), date, pageId: pg.id, pageName: pg.name, kind, scheduledAt: dueAtTime(date, hhmm).toISOString(), scheduledAtLocal: `${date} ${hhmm}`, createdAt: new Date().toISOString(), attempts: 0, edited: false, error: null, postId: null, metrics: null, productId: prod.id, productName: prod.name, link: prod.link || null, facts: { price: prod.price, offer: prod.offer || '', stockState: prod.stockState }, campaignId: c0.id, round: c0.round, ...extra });
  const place = async (d, pg, kind, minutes, extra) => { // a free minute near the wanted one (never two items of a Page within 4 min)
    for (let t = 0; t < 8; t += 1) { const hhmm = toHHMM(minutes + t * 5); if (minutes + t * 5 >= 24 * 60) return null; const at = dueAtTime(d, hhmm).getTime(); if (at < nowMs + 5 * 60_000) return null; if (taken.has(`${c0.id}|${pg.id}|${kind}|${d} ${hhmm}`)) return null; if (!(await busyNear(d, pg.id, at))) return mk(pg, kind, d, hhmm, extra); }
    return null;
  };
  const projects = await loadProjects(); const media = await mediaFor(prod, { projects }); const recent = []; let aiBudget = Math.max(0, cfg.maxAiPerRun ?? 0);
  const allDates = new Set(c0.dates || []);

  // ---- Reels / video posts from the uploaded videos
  if (c0.kinds.reel) {
    const times = videoSlotTimes(c0.videoPlan); const videos = c0.videos.filter((v) => (v.round || 1) === c0.round);
    for (const [pi, pg] of pages.entries()) {
      const used = usedVideo.get(pg.id) || new Set(); const queue = videos.filter((v) => !used.has(`${c0.round}:${v.id}`)); let d = begin; let guard = 0;
      while (queue.length && guard < MAX_PLAN_DAYS) {
        guard += 1;
        if (weekdayOk(d, c0.videoPlan.weekdays)) {
          const existing = (await dayOf(d)).filter((i) => i.pageId === pg.id && i.kind === 'reel' && !['SKIPPED', 'EXCLUDED'].includes(i.status)).length; let room = LIMITS.reel - existing;
          for (const t of times) {
            if (!queue.length || room <= 0) break;
            const it = await place(d, pg, 'reel', toMin(t) + pi * 3, null); if (!it) continue;
            const v = queue.shift(); room -= 1;
            const copy = await writeCopy({ product: prod, kind: 'reel', pageName: pg.name, seed: `${c0.id}|${pg.id}|${v.id}`, recent: [], aiAllowed: false, deps });
            addOut(d, { ...it, status: 'PLANNED', text: copy.text, source: copy.source, note: copy.note || null, media: { type: 'video', url: mediaRefOf(c0, v), source: 'campaign', title: v.title }, videoId: v.id, fingerprint: fingerprint(copy.text) }); out.videos += 1;
          }
        }
        d = addDays(d, 1);
      }
      if (queue.length) out.notes.push(`صفحة «${pg.name}»: ${queue.length} فيديو مالقاش ميعاد في أول ${MAX_PLAN_DAYS} يوم.`);
    }
  }
  // ---- daily Posts / Stories for the campaign period
  const endDay = addDays(c0.startDate, Math.max(1, c0.durationDays) - 1); const lastVideoDay = [...created.keys()].sort().pop() || endDay; const until = lastVideoDay > endDay && c0.kinds.reel ? lastVideoDay : endDay;
  for (const kind of ['post', 'story']) {
    if (!c0.kinds[kind]) continue; const times = kind === 'post' ? postTimes(c0.posts) : storyTimes(c0.stories); if (!times.length) continue;
    for (const [pi, pg] of pages.entries()) {
      let n = 0;
      for (let d = begin; d <= until; d = addDays(d, 1)) {
        const hist = (await dayOf(d)).filter((i) => i.pageId === pg.id && i.kind === kind && !['SKIPPED', 'EXCLUDED'].includes(i.status)).length; let room = LIMITS[kind] - hist;
        for (const t of times) {
          if (room <= 0) break;
          const m = chooseMedia({ kind, media, seed: `${c0.id}|${pg.id}|${d}|${t}` });
          const it = await place(d, pg, kind, toMin(t) + pi * 3, null); if (!it) continue; room -= 1; n += 1;
          if (!m) { addOut(d, { ...it, status: 'NEEDS_MEDIA', text: '', media: null, source: null, note: 'المنتج مالوش صورة — ضيف صورة.' }); continue; }
          let text = ''; let source = 'TEMPLATE'; let note = null; let status = 'PLANNED'; let edited = false;
          if (kind === 'post' && c0.posts.mode === 'MANUAL') { const list = c0.posts.manualTexts || []; if (list.length) { text = list[(n - 1) % list.length]; source = 'MANUAL'; edited = true; } else { status = 'PENDING_REVIEW'; note = 'اكتب نص البوست.'; } }
          else { const ai = aiBudget > 0; const copy = await writeCopy({ product: prod, kind, pageName: pg.name, seed: `${c0.id}|${pg.id}|${d}|${t}`, recent: [...recent, ...(await dayOf(d)).filter((i) => i.pageId === pg.id && i.text).map((i) => i.text)], aiAllowed: ai, deps }); if (copy.source === 'AI') aiBudget -= 1; text = copy.text; source = copy.source; note = copy.note || null; recent.push(text); if (copy.link) it.link = copy.link; if (kind === 'post' && c0.posts.mode === 'AI_REVIEW') status = 'PENDING_REVIEW'; }
          addOut(d, { ...it, status, text, source, note, edited, media: m, fingerprint: fingerprint(text) }); out[kind === 'post' ? 'posts' : 'stories'] += 1;
        }
      }
    }
  }
  for (const [d, list] of created) { await addItems(d, list); allDates.add(d); out.created += list.length; }
  await mutateOne(id, (x) => { x.dates = [...new Set([...(x.dates || []), ...allDates])].sort(); x.lastPlannedAt = new Date().toISOString(); });
  return out;
}

// ---------------------------------------------------------------- stats / dashboard
const FINAL = new Set(['PUBLISHED', 'SIMULATED']);
export function statsOf(c, items) {
  const videos = items.filter((i) => i.kind === 'reel'); const posts = items.filter((i) => i.kind === 'post'); const stories = items.filter((i) => i.kind === 'story');
  const cnt = (arr, f) => arr.filter(f).length;
  const total = c.videos.filter((v) => (v.round || 1) === c.round).length * Math.max(1, c.pageIds.length);
  const done = cnt(videos, (i) => FINAL.has(i.status)); const failed = cnt(videos, (i) => ['FAILED', 'UNKNOWN'].includes(i.status));
  const planned = cnt(videos, (i) => ['PLANNED', 'PUBLISHING'].includes(i.status));
  const upcoming = items.filter((i) => ['PLANNED', 'PENDING_REVIEW'].includes(i.status)).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))[0] || null;
  const doneAll = cnt(items, (i) => FINAL.has(i.status)); const failedAll = cnt(items, (i) => ['FAILED', 'UNKNOWN'].includes(i.status)); const everything = cnt(items, (i) => i.status !== 'EXCLUDED' && i.status !== 'SKIPPED') || 0;
  return {
    videos: { total, published: done, planned, failed, remaining: Math.max(0, total - done - failed), skipped: cnt(videos, (i) => i.status === 'SKIPPED') },
    posts: { total: posts.length, published: cnt(posts, (i) => FINAL.has(i.status)), review: cnt(posts, (i) => i.status === 'PENDING_REVIEW'), failed: cnt(posts, (i) => ['FAILED', 'UNKNOWN'].includes(i.status)), perDay: c.kinds.post ? postTimes(c.posts).length : 0 },
    stories: { total: stories.length, published: cnt(stories, (i) => FINAL.has(i.status)) },
    progressPct: everything ? Math.round((doneAll / everything) * 100) : 0, failedAll,
    next: upcoming ? { at: upcoming.scheduledAt, local: upcoming.scheduledAtLocal, kind: upcoming.kind, pageName: upcoming.pageName, status: upcoming.status } : null, endDate: campaignEnd(c),
  };
}
export async function dashboard() {
  const list = await listCampaigns(); const out = [];
  for (const c of list) { const items = ['DRAFT'].includes(c.status) && !(c.dates || []).length ? [] : await campaignItems(c); out.push({ ...publicCampaign(c), stats: statsOf(c, items) }); }
  return out.sort((a, b) => (a.status === 'ENDED') - (b.status === 'ENDED') || String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
export async function campaignItemsPublic(id) { const c = await getCampaign(id); if (!c) throw bad('الحملة مش موجودة.', 404); return (await campaignItems(c)).sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt)); }

// ---------------------------------------------------------------- publisher hooks
/** Called by publishItem before anything is sent: a campaign item is published only while its campaign is ACTIVE, and a video only once per Page per round. */
export async function canPublishItem(item) {
  if (!item.campaignId) return { ok: true };
  const c = await getCampaign(item.campaignId); if (!c) return { ok: false, skip: true, reason: 'الحملة اتمسحت.' };
  const postsGoOn = c.status === 'AWAITING_DECISION' && item.kind !== 'reel' && c.posts?.continueAfterVideos;
  if (c.status !== 'ACTIVE' && !postsGoOn) return { ok: false, defer: true, reason: 'الحملة متوقفة أو مستنية قرارك.' };
  if (item.kind === 'reel' && item.videoId) {
    const all = await campaignItems(c);
    if (all.some((i) => i.id !== item.id && i.pageId === item.pageId && i.videoId === item.videoId && (i.round || 1) === (item.round || 1) && ['PUBLISHED', 'PUBLISHING', 'SIMULATED', 'UNKNOWN'].includes(i.status))) return { ok: false, skip: true, reason: 'الفيديو ده اتنشر على نفس الصفحة قبل كده — محتاج موافقتك لإعادة النشر.' };
  }
  return { ok: true };
}

// ---------------------------------------------------------------- tick: ending warning + completion + the owner's decision
export async function campaignTick({ now = new Date() } = {}) {
  const out = { warned: 0, completed: 0 }; const today = cairoDate(now);
  if (R2.isConfigured()) await sweepPending(now.getTime()).catch(() => {});
  for (const c of await listCampaigns()) {
    if (c.status !== 'ACTIVE' || !c.kinds.reel) continue;
    const items = await campaignItems(c); const vids = items.filter((i) => i.kind === 'reel' && (i.round || 1) === c.round); if (!vids.length) continue;
    const open = vids.filter((i) => ['PLANNED', 'PUBLISHING', 'PENDING_REVIEW'].includes(i.status)); const total = c.videos.filter((v) => (v.round || 1) === c.round).length * Math.max(1, c.pageIds.length);
    const pairs = new Set(vids.filter((i) => ['PUBLISHED', 'SIMULATED', 'FAILED', 'UNKNOWN'].includes(i.status)).map((i) => `${i.pageId}:${i.videoId}`));
    const lastDay = vids.map((i) => i.date).sort().pop();
    if (open.length && !c.notice?.warned && lastDay && Date.parse(`${lastDay}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`) <= ENDING_WARN_DAYS * 86400_000) {
      await mutateOne(c.id, (x) => { x.notice = { ...(x.notice || {}), warned: true }; });
      await pushAlert({ severity: 'warn', code: 'CAMPAIGN_ENDING', campaignId: c.id, message: `فيديوهات حملة «${c.productName}» هتخلص خلال ${ENDING_WARN_DAYS} أيام (آخر نشر ${lastDay}). جهّز فيديوهات جديدة أو قرّر هتعمل إيه.` }); out.warned += 1;
    }
    if (!open.length && pairs.size < total && now.getTime() - Date.parse(c.lastPlannedAt || 0) > 30 * 60_000) { await planCampaign(c.id, { now }); continue; } // a skipped video gets a new slot
    if (!open.length && total && pairs.size >= total) { // the last video of the round is out: stop video publishing and wait for the owner
      const published = new Set(vids.filter((i) => ['PUBLISHED', 'SIMULATED'].includes(i.status)).map((i) => i.videoId)).size; const pageNames = [...new Set(vids.map((i) => i.pageName))];
      await mutateOne(c.id, (x) => { x.notice = { ...(x.notice || {}), doneNotified: true }; x.completedAt = new Date().toISOString(); x.status = x.onVideosEnd === 'STOP' ? 'ENDED' : 'AWAITING_DECISION'; if (x.onVideosEnd === 'STOP') x.endedAt = x.completedAt; });
      if (!c.posts?.continueAfterVideos || c.onVideosEnd === 'STOP') await clearItems({ ...c }, (i) => i.kind !== 'reel' && REMOVABLE.has(i.status));
      await pushAlert({ severity: 'info', code: 'CAMPAIGN_DONE', campaignId: c.id, message: `حملة «${c.productName}» اكتملت: اتنشر ${published} فيديو على ${pageNames.join('، ')}. ${c.onVideosEnd === 'STOP' ? 'نشر الفيديوهات اتوقف.' : 'نشر الفيديوهات وقف — مستني قرارك.'}` }); out.completed += 1;
    }
  }
  return out;
}

/** The owner's decision once a campaign's videos are done: ADD_VIDEOS (just opens the upload), REPUBLISH (a new round, with a schedule he sets), or END. */
export async function decide(id, body = {}, { now = new Date() } = {}) {
  const c = await getCampaign(id); if (!c) throw bad('الحملة مش موجودة.', 404);
  if (c.status !== 'AWAITING_DECISION') throw bad('الحملة مش مستنية قرار.', 409);
  const a = String(body.action || '');
  if (a === 'END') return { campaign: await endCampaign(id) };
  if (a === 'ADD_VIDEOS') return { campaign: c, next: 'upload' };
  if (a === 'REPUBLISH') {
    if (body.confirm !== true) throw bad('إعادة النشر محتاجة موافقتك الصريحة.', 409);
    const ids = Array.isArray(body.videoIds) && body.videoIds.length ? body.videoIds : c.videos.map((v) => v.id);
    await mutateOne(id, (x) => {
      x.round += 1; const copies = x.videos.filter((v) => ids.includes(v.id)).map((v) => ({ ...v, round: x.round })); if (!copies.length) throw bad('اختار فيديو واحد على الأقل.');
      x.videos.push(...copies); // same stored file (same blob key), a fresh slot in the new round
      applyPatch(x, { startDate: body.startDate && DATE.test(body.startDate) ? body.startDate : cairoDate(now), durationDays: body.durationDays, distribute: body.distribute, videoPlan: body.videoPlan });
      distribute(x); x.status = 'ACTIVE'; x.completedAt = null; x.notice = { warned: false, doneNotified: false };
    });
    return { campaign: await getCampaign(id), plan: await planCampaign(id, { now }) };
  }
  throw bad('قرار غير معروف.');
}
export async function approveItem(campaignId, itemId, { text } = {}) {
  const { updateItem } = await import('./socialStore.js'); const c = await getCampaign(campaignId); if (!c) throw bad('الحملة مش موجودة.', 404);
  return updateItem(itemId, (i) => { if (i.campaignId !== campaignId) throw bad('العنصر ده مش تابع للحملة.', 400); if (i.status !== 'PENDING_REVIEW') throw bad('العنصر مش مستني مراجعة.', 409); const t = text !== undefined ? str(text, 600) : i.text; if (!t) throw bad('النص فاضي.'); if (t !== i.text) { i.text = t; i.edited = true; i.fingerprint = fingerprint(t); } i.status = 'PLANNED'; return { ...i }; });
}
export const _internal = { REMOVABLE, SENT, postTimes, storyTimes };
