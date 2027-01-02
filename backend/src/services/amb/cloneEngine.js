// AI Media Buyer — CAMPAIGN CLONE & SCHEDULE engine.
//
// Flow (mirrors the spec exactly):
//   FROM one source account → pick campaigns → pick destination accounts →
//   schedule (default 00:00 in each destination account's own timezone) →
//   REVIEW (source / campaigns / destinations / #copies / schedule / pre-flight)
//   → APPROVE & SCHEDULE → clone every campaign→adsets→ads→creatives into each
//   destination as PAUSED → a background job flips the good ones ACTIVE at the
//   scheduled time.
//
// Guarantees:
//   • The source campaigns are NEVER modified — this file only GETs from the
//     source account and POSTs to the destination account(s).
//   • Idempotent: batch_id is the operation key; every created object is
//     recorded in AmbCloneObjectMap with a UNIQUE (job,level,source_id) key,
//     so a refresh / retry / worker restart re-attaches instead of
//     re-creating. resume() only re-runs the PENDING/FAILED objects.
//   • Nothing is created before the owner's APPROVE & SCHEDULE.
//   • Only READY/WARNING jobs are cloned & scheduled; BLOCKED jobs are not
//     touched and show the exact blocking reason.
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { prisma } from '../../prisma.js';
import { logger } from '../../logger.js';
import { getConnection, getDecryptedToken } from '../metaAuth.js';
import {
  getAllAccessibleAdAccounts, listCampaignsForClone, getCampaignNode, getAdSetNodes, getAdNodes,
  getCreativeNode, getCreativeNodes, getAdImagesByHash, getVideoSourceUrl, getAdImageUrlStrict, getAccountAssetsForClone, getPagePostContent,
  uploadAdImageFromUrl as _uploadAdImageFromUrl, uploadAdVideoFromUrl as _uploadAdVideoFromUrl, createCampaign as _createCampaign,
  createAdSet as _createAdSet, createAdCreative as _createAdCreative, createAd as _createAd,
  setEntityStatus as _setEntityStatus, campaignInsightsRaw, getCloneJobLiveState, graphFetch,
} from '../metaGraphClient.js';
import { remainingRegainMs } from '../metaUsage.js';
import { cachedMetaFetch, fingerprintToken, noteRateLimit, noteAccountThrottled, isAccountThrottled } from '../metaAssetCache.js';
import { getAmbSettings } from './settings.js';
import { raiseAlert } from './alerts.js';
import { assertMetaWritesAllowed, checkGlobalMetaWrite } from './writeGate.js';
import { preflightCampaignForDestination } from './clonePreflight.js';
import { libraryDestHints, registerClonedCreativeRef } from './mediaLibrary.js';
import { normalizeCreative } from './cloneAnalysis.js';
import { jobHasActiveSchedule, cancelSchedulesForBatch } from './campaignSchedule.js';
import { TenantMap, TenantSet } from '../../tenancy/tenantCollections.js';

/** Lightweight "can this ad be copied at all?" check — no network. An ad is
 * NOT copyable only when its creative genuinely has nothing to reproduce (a
 * boosted post with no text/media) or needs a destination Page and none is
 * resolvable. A video with no downloadable source is still "copyable" — the
 * engine tries the shared reference first. */
function adCopyable(cr, { destPageId, identityMap, sameAccount = false }) {
  if (!cr || cr.__error) return false;
  let norm;
  try { norm = normalizeCreative(cr); } catch { return false; }
  if (norm.objectStoryId && !norm.hasObjectStorySpec && !(norm.body || norm.title || norm.images.length || norm.videos.length || norm.carouselCards.length)) return false;
  if (!norm.hasObjectStorySpec) {
    const src = norm.sourcePageId;
    // Same-account scale: the source Page is inherently usable — no mapping needed.
    const pg = (sameAccount && src) || (src && identityMap?.pages?.[String(src)]) || destPageId || src || null;
    if (!pg) return false;
  }
  return true;
}

const TERMINAL_JOB = new Set(['ACTIVATED', 'CANCELLED']);
/**
 * The source ad's `tracking_specs` copied to the new ad. Meta rejects the ad with «Invalid parameter — Action query missing object: Each action type must use at least one object (code 100 / subcode 1634005)» when an entry carries
 * an `action.type` but NO object at all (no fb_pixel / page / post …) — it happens when Meta's own read of the source ad returned an entry without its pixel. Such an entry is dropped, empty object lists are removed,
 * and if nothing real is left the ad is created WITHOUT tracking_specs (Meta then tracks with the ad set's own pixel, exactly like a new ad). Entries that carry real objects are copied untouched.
 */
export function sanitizeTrackingSpecs(specs) {
  if (!Array.isArray(specs)) return specs || null;
  const out = [];
  for (const entry of specs) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const kept = { ...entry }; let hasObject = false;
    for (const k of Object.keys(kept)) {
      if (k === 'action.type') continue;
      const v = kept[k]; const real = Array.isArray(v) ? v.filter((x) => x != null && String(x).trim() !== '') : (v != null && String(v).trim() !== '' ? [v] : []);
      if (!real.length) delete kept[k]; else { kept[k] = Array.isArray(v) ? real : v; hasObject = true; }
    }
    if (hasObject && Array.isArray(kept['action.type']) && kept['action.type'].length) out.push(kept);
  }
  return out.length ? out : null;
}
export const TRACKING_SPEC_ERR_RE = /Action query missing object|subcode=1634005|1634005/i;
const running = new TenantSet(); // batch_ids with an in-flight runBatch()

function j(v, d = null) { try { return v ? JSON.parse(v) : d; } catch { return d; } }
function isoOrNull(d) { return d ? new Date(d).toISOString() : null; }

/** Full, un-generalised Meta error string (message + code/subcode/type/fbtrace + Meta's user-facing reason + blamed field) for the audit + job error. */
function metaErr(e) {
  const bits = [e?.message || String(e)];
  const tags = [];
  if (e?.graphCode != null) tags.push(`code=${e.graphCode}`);
  if (e?.graphSubcode != null) tags.push(`subcode=${e.graphSubcode}`);
  if (e?.graphType) tags.push(`type=${e.graphType}`);
  if (e?.graphBlameFields) tags.push(`blame=${JSON.stringify(e.graphBlameFields)}`);
  if (e?.fbtraceId) tags.push(`fbtrace_id=${e.fbtraceId}`);
  return tags.length ? `${bits[0]} [${tags.join(', ')}]` : bits[0];
}
function metaErrData(e) {
  return {
    message: e?.message || String(e), code: e?.graphCode ?? null, subcode: e?.graphSubcode ?? null,
    type: e?.graphType ?? null, userTitle: e?.graphUserTitle ?? null, userMsg: e?.graphUserMsg ?? null,
    blameFields: e?.graphBlameFields ?? null, fbtraceId: e?.fbtraceId ?? null,
  };
}
/**
 * Meta's temporary throttle («User request limit reached — Ad Account Has Too Many API Calls», #17 / #4 / #32 / #613 / #80004).
 * It says NOTHING about the campaign itself — it must never be treated as a permanent «محجوبة» verdict. The reads that hit it are retried with a
 * wait, and if Meta is still throttling the copy is kept (WARNING / FAILED-resumable) so the same batch can simply be resumed a few minutes later.
 */
const THROTTLE_RE = /request limit reached|rate limit|too many (api )?calls/i;
export function isMetaThrottle(e) {
  if (!e) return false;
  return !!(e.isMetaRateLimit || [4, 17, 32, 613, 80004].includes(Number(e.graphCode)) || THROTTLE_RE.test(e.message || String(e)));
}
// Which ad accounts the running job is working on — so a throttle it hits is remembered PER ACCOUNT (the owner's alerts and syncs then stay off those accounts instead of competing with the scale for the same quota).
const throttleCtx = new AsyncLocalStorage();
const noteThrottledAccounts = (ms) => { const c = throttleCtx.getStore(); if (c) for (const a of c.accounts) noteAccountThrottled(a, ms); };
/**
 * Before a copy starts, ASK META (one tiny read per ad account — it answers with its own quota reading) whether the source / destination account still has quota. The production logs showed the old way
 * (start, get refused on the first heavy read, wait 30 s / 90 s / 3 min / 5 min, fail, retry) never found the moment the quota came back and burned the time the scale needed. Now the engine waits the
 * time Meta gives («estimated_time_to_regain_access») and starts only when the account is free; if it is still blocked after ~25 minutes the normal retry logic takes over.
 */
const QUOTA_MAX_TOTAL_MS = 25 * 60_000;
async function waitForQuota(token, accounts, batchId, jobId) {
  if (process.env.CLONE_THROTTLE_WAIT_MS !== undefined) return; // tests drive their own waits
  const started = Date.now();
  for (let round = 0; round < 8; round++) {
    let wait = 0;
    for (const a of accounts) {
      try { await Promise.race([graphFetch('/' + a, { fields: 'id' }, token), new Promise((_, rej) => setTimeout(() => rej(new Error('probe timeout')), 15_000))]); }
      catch (e) { if (isMetaThrottle(e)) wait = Math.max(wait, e.graphRegainMs || 120_000); }
      wait = Math.max(wait, remainingRegainMs(a));
    }
    if (!wait) return;
    wait = Math.min(wait + 5_000, 10 * 60_000);
    if (Date.now() - started + wait > QUOTA_MAX_TOTAL_MS) return;
    noteAccountThrottledList(accounts, wait + 60_000);
    await audit(batchId, jobId, 'THROTTLE_WAIT', { level: 'WARNING', detail: `ميتا قالت إن حساب الإعلانات محتاج ${Math.round(wait / 6000) / 10} دقيقة علشان الحصة ترجع — السيستم مستني ويبدأ بعدها (من غير ما يزوّد الضغط).` });
    await new Promise((r) => setTimeout(r, wait));
  }
}
const noteAccountThrottledList = (accounts, ms) => { for (const a of accounts) noteAccountThrottled(a, ms); };
const THROTTLE_MAX_WAIT_MS = 20 * 60_000; // one wait never exceeds this, even when Meta says the quota needs longer
/** How long to wait after this throttle: the planned back-off, or Meta's own «time to regain access» (+5 s) when it is longer — never blind-polling a quota Meta says is empty for 15 minutes. */
export const throttleWaitMs = (planned, regainMs) => (process.env.CLONE_THROTTLE_WAIT_MS !== undefined ? planned : Math.min(THROTTLE_MAX_WAIT_MS, Math.max(planned, Number(regainMs) > 0 ? Number(regainMs) + 5_000 : 0)));
const throttleWaits = (waits) => { const o = Number(process.env.CLONE_THROTTLE_WAIT_MS); return Number.isFinite(o) && process.env.CLONE_THROTTLE_WAIT_MS !== undefined ? waits.map(() => o) : waits; };
async function withThrottleRetry(fn, label, waitsMs = [30_000, 90_000, 180_000, 300_000]) {
  const waits = throttleWaits(waitsMs);
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (!isMetaThrottle(e) || i >= waits.length) throw e;
      const waitMs = throttleWaitMs(waits[i], e.graphRegainMs);
      noteThrottledAccounts(Math.max(10 * 60_000, waitMs + 60_000));
      noteRateLimit(); // tell every other Meta reader to prefer its cache for the next 2 minutes instead of piling on (a throttle lasts longer the more it is hammered)
      logger.warn('AMB clone: Meta throttled a call — waiting then retrying', { label, attempt: i + 1, waitMs, metaRegainMs: e.graphRegainMs || 0 });
      { const c = throttleCtx.getStore(); if (c?.batchId && waitMs >= 30_000) await audit(c.batchId, c.jobId, 'THROTTLE_WAIT', { level: 'WARNING', detail: `ميتا عاملة حد طلبات مؤقت على حساب الإعلانات — السيستم مستني ${Math.round(waitMs / 60_000 * 10) / 10} دقيقة${e.graphRegainMs ? ' (ده الوقت اللي ميتا نفسها قالته)' : ''} وبعدها يكمّل لوحده (المحاولة ${i + 1}). مش خطأ في الحملة.` }); }
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}
// Meta WRITES hit the SAME temporary limit («There have been too many calls to this ad-account», code 80004 / subcode 2446079 — the ads_management bucket of a
// development-access app). A request Meta rejects for rate-limiting was NOT executed, so waiting and re-sending it cannot duplicate anything (the object map
// still guards resume). Patience is longer than for reads because the bucket needs minutes, not seconds, to refill.
const WRITE_WAITS_MS = [45_000, 90_000, 180_000, 300_000];
const writeRetry = (fn, label) => withThrottleRetry(fn, label, WRITE_WAITS_MS);
const createCampaign = (...a) => writeRetry(() => _createCampaign(...a), 'write:campaign');
const createAdSet = (...a) => writeRetry(() => _createAdSet(...a), 'write:adset');
const createAdCreative = (...a) => writeRetry(() => _createAdCreative(...a), 'write:creative');
const createAd = (...a) => writeRetry(() => _createAd(...a), 'write:ad');
const uploadAdImageFromUrl = (...a) => writeRetry(() => _uploadAdImageFromUrl(...a), 'write:image');
const uploadAdVideoFromUrl = (...a) => writeRetry(() => _uploadAdVideoFromUrl(...a), 'write:video');
// Meta's «An unexpected error has occurred. Please retry your request later» (code 1 / 2, is_transient, 5xx) is NOT a verdict on the object — it is a hiccup on Meta's side. It hit the native-schedule activation
// of ONE ad («Ad 4.1») and parked the whole copy as ACTIVATION_FAILED. A status flip (ACTIVE/PAUSED) is idempotent, so it is safe to re-send after a short wait (creates are NOT retried here: a create may have gone through).
const TRANSIENT_RE = /unexpected error has occurred|please retry your request|temporarily unavailable|service unavailable|try again later/i;
export function isMetaTransient(e) {
  if (!e || isMetaThrottle(e)) return false;
  return [1, 2].includes(Number(e.graphCode)) || e.graphTransient === true || Number(e.graphStatus) >= 500 || TRANSIENT_RE.test(e.message || String(e));
}
const TRANSIENT_WAITS_MS = [5_000, 15_000, 40_000];
async function transientRetry(fn, label, waitsMs = TRANSIENT_WAITS_MS) {
  const waits = throttleWaits(waitsMs);
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (!isMetaTransient(e) || i >= waits.length) throw e;
      logger.warn('AMB clone: Meta had a transient error — retrying the status write', { label, attempt: i + 1, waitMs: waits[i], message: e.message });
      await new Promise((r) => setTimeout(r, waits[i]));
    }
  }
}
const setEntityStatus = (...a) => transientRetry(() => writeRetry(() => _setEntityStatus(...a), 'write:status'), 'write:status');
const SRC_READ_CHECK = 'قراءة الحملة المصدر';
const PARTIAL_NATIVE_FAIL = 'فشل تفعيل الجدولة الأصلية جزئيًا';
/** A job that was blocked ONLY because Meta throttled the source-campaign read (an old verdict, not a real problem) goes back to PENDING so a resume re-reads it. */
async function rearmThrottleBlockedJobs(batchId) {
  const blocked = await prisma.ambCloneJob.findMany({ where: { batch_id: batchId, status: 'PREFLIGHT_BLOCKED' } });
  let n = 0;
  for (const jb of blocked) {
    const pf = j(jb.preflight_json, {}) || {};
    const bl = (pf.checks || []).filter((c) => c.status === 'BLOCK');
    if (!bl.length || !bl.every((c) => c.name === SRC_READ_CHECK && THROTTLE_RE.test(c.detail || ''))) continue;
    await prisma.ambCloneJob.update({ where: { id: jb.id }, data: { status: 'PENDING', preflight_status: 'WARNING', error: null } });
    await audit(batchId, jb.id, 'JOB_REARMED', { detail: 'اتحجبت بسبب حد طلبات مؤقت من Meta أثناء قراءة الحملة — مش مشكلة في الحملة. هتتقرا تاني وتتنسخ.' });
    n++;
  }
  return n;
}
/**
 * A job is flipped to ACTIVATION_PENDING right before its objects are set ACTIVE. If the server restarts in the middle (a deploy), nothing ever moves it again — and the
 * scheduler only picks CLONED_PAUSED jobs. A stale one (untouched for 5+ minutes) goes back to CLONED_PAUSED on resume so the next tick activates it; setting an
 * already-ACTIVE object ACTIVE again is harmless.
 */
async function rearmStuckActivations(batchId) {
  const stale = await prisma.ambCloneJob.findMany({ where: { batch_id: batchId, status: 'ACTIVATION_PENDING', updated_at: { lt: new Date(Date.now() - 5 * 60e3) } } });
  for (const jb of stale) {
    await prisma.ambCloneJob.update({ where: { id: jb.id }, data: { status: 'CLONED_PAUSED', error: null } });
    await audit(batchId, jb.id, 'JOB_REARMED', { detail: 'التفعيل كان واقف في النص (السيرفر اتعمله restart) — اتعاد للتفعيل.' });
  }
  return stale.length;
}
/** The source file of a video, patiently: a throttle / transient Meta error is waited out and retried (never read as «no file»). null only when Meta genuinely has none or stays unavailable after the waits. */
async function readVideoSource(token, id, waits) {
  try { return await withThrottleRetry(() => transientRetry(() => getVideoSourceUrl(token, id), 'read:video-source'), 'read:video-source', waits); }
  catch (e) { logger.warn('AMB clone: video source read failed after retries', { videoId: id, message: e.message }); return null; }
}
async function readImageUrl(token, accountId, hash, waits) {
  try { return await withThrottleRetry(() => transientRetry(() => getAdImageUrlStrict(token, accountId, hash), 'read:image-url'), 'read:image-url', waits); }
  catch (e) { logger.warn('AMB clone: image url read failed after retries', { hash, message: e.message }); return null; }
}
export { rearmThrottleBlockedJobs, rearmStuckActivations, withThrottleRetry, transientRetry };

// Meta error subcodes that are PAYLOAD-STRUCTURE problems, not "asset not
// usable" — re-uploading would not help, so the re-upload retry must NOT fire.
const STRUCTURE_ERROR_SUBCODES = new Set([1443051, 1487472, 2446385, 1885183]);
/** Does this Meta error look like "the referenced image/video/creative asset isn't usable in this account"? (⇒ try a re-upload fallback) */
// Meta refuses a creative whose link is missing («Invalid parameter — Required Field Is Missing: The link field is required»). Seen on a real clone (El Nozha / insulin): the source
// creative carried its URL somewhere the rebuild did not copy. Same campaign = same product, so a sibling ad's URL is the right fallback; with no sibling URL the ad is marked
// NEEDS_INPUT (the owner types the URL once and resumes) instead of a dead-end FAILED.
export function isLinkRequiredError(e) { return /link field is required|Required Field Is Missing[^]*link/i.test(String(e?.message || e || '')); }
/** First destination URL found in a creative payload (link_data / video_data CTA / child attachments / asset feed), or null. */
export function extractCreativeLink(payload) {
  const oss = payload?.object_story_spec || {};
  return oss.link_data?.link || oss.link_data?.call_to_action?.value?.link || oss.video_data?.call_to_action?.value?.link
    || (oss.link_data?.child_attachments || []).find((c) => c.link)?.link || (payload?.asset_feed_spec?.link_urls || []).find((l) => l.website_url)?.website_url || null;
}
/** A copy of the payload with the URL set wherever Meta wants one and it is missing (never overwrites an existing link). */
export function injectCreativeLink(payload, url) {
  const p = JSON.parse(JSON.stringify(payload));
  const oss = p.object_story_spec;
  if (oss?.link_data) {
    if (!oss.link_data.link) oss.link_data.link = url;
    if (oss.link_data.call_to_action && !oss.link_data.call_to_action.value?.link) oss.link_data.call_to_action.value = { ...(oss.link_data.call_to_action.value || {}), link: url };
    for (const ch of oss.link_data.child_attachments || []) if (!ch.link) ch.link = url;
  }
  if (oss?.video_data?.call_to_action && !oss.video_data.call_to_action.value?.link) oss.video_data.call_to_action.value = { ...(oss.video_data.call_to_action.value || {}), link: url };
  if (p.asset_feed_spec && !(p.asset_feed_spec.link_urls || []).length) p.asset_feed_spec.link_urls = [{ website_url: url }];
  return p;
}
const jobLinks = new TenantMap(); // jobId -> the product URL of this campaign (the sibling fallback above)
/** URL out of a stored payload_json (it is cut at 6000 chars, so a plain regex is the fallback when it no longer parses). */
export function linkFromPayloadJson(s) {
  if (!s) return null;
  try { const l = extractCreativeLink(JSON.parse(s)); if (l) return l; } catch { /* truncated */ }
  const m = String(s).match(/"(?:link|website_url)"s*:s*"(https?:[^"]+)"/);
  return m ? m[1] : null;
}
/** The campaign's product URL from the SOURCE creatives (same campaign = same product): first creative that carries one. */
export function linkFromSourceCreatives(creatives) {
  for (const cr of (creatives && typeof creatives.values === 'function' ? creatives.values() : [])) {
    if (!cr || cr.__error) continue;
    const l = extractCreativeLink(cr) || cr.link_url || null;
    if (l && /^https?:/i.test(l)) return l;
  }
  return null;
}
/** Retry a creative Meta refused for a missing link, with the sibling URL. Returns { res, payload, finalErr } — finalErr.needsUserInput when there is no URL to use. */
async function recoverMissingLink({ token, dest, payload, url, err, audit: auditFn }) {
  if (!url || !payload) {
    const ne = new Error('ميتا بتطلب رابط وجهة (حقل link) للإعلان ده ومقدرتش ألاقيه في الإعلان الأصلي ولا في باقي إعلانات الحملة — أدخله ثم استأنف. باقي الحملة تم نسخه.');
    ne.needsUserInput = true; return { res: null, payload, finalErr: ne };
  }
  await auditFn(`ميتا طلبت حقل link (${metaErr(err)}) — إعادة المحاولة بنفس رابط المنتج من إعلان تاني في الحملة`);
  try { const p2 = injectCreativeLink(payload, url); const res = await createAdCreative(token, dest, p2); return { res, payload: p2, finalErr: null }; }
  catch (e2) { return { res: null, payload, finalErr: e2 }; }
}

export function isAssetRefError(e) {
  if (!e) return false;
  if (e.graphSubcode && STRUCTURE_ERROR_SUBCODES.has(Number(e.graphSubcode))) return false;
  const msg = (e.message || '') + ' ' + (e.graphUserMsg || '') + ' ' + (e.graphUserTitle || '');
  return /video|image_hash|image hash|not (be )?found|does not exist|cannot (be )?access|no permission|unsupported|invalid video|invalid image|media|being processed|not ready/i.test(msg);
}
function todayISO() { return new Date().toISOString().slice(0, 10); }
function daysAgoISO(n) { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); }

// ---------------------------------------------------------------------------
// Timezone: next occurrence of HH:MM in an IANA timezone, as a UTC instant.
// ---------------------------------------------------------------------------
function tzOffsetMs(instant, timeZone) {
  // How far `timeZone` wall-clock is ahead of UTC at `instant`.
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const p = Object.fromEntries(dtf.formatToParts(instant).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour === 24 ? 0 : +p.hour, +p.minute, +p.second);
  return asUTC - instant.getTime();
}
// The clone "Schedule Start" section always uses this fixed timezone — the
// user picks a Cairo-local calendar date + wall-clock time and nothing else.
export const CLONE_SCHEDULE_TZ = 'Africa/Cairo';

/**
 * Convert a Cairo-local calendar date ("YYYY-MM-DD") + wall-clock time
 * ("HH:MM", 24h) into the exact UTC instant, DST-aware. Returns null on a
 * malformed input. Never uses a hard-coded offset — the offset is resolved
 * from the tz database at that instant.
 */
export function cairoLocalToUtc(dateStr, timeStr) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  const tm = /^(\d{1,2}):(\d{2})$/.exec(String(timeStr || '00:00').trim());
  if (!dm) return null;
  const y = +dm[1]; const mo = +dm[2]; const d = +dm[3];
  const hh = tm ? +tm[1] : 0; const mm = tm ? +tm[2] : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59) return null;
  // Treat the wall-clock as if it were UTC, then subtract the real Cairo
  // offset at that instant; re-resolve once in case the naive guess landed on
  // the other side of a DST transition.
  const naive = Date.UTC(y, mo - 1, d, hh, mm, 0);
  const off1 = tzOffsetMs(new Date(naive), CLONE_SCHEDULE_TZ);
  let utc = naive - off1;
  const off2 = tzOffsetMs(new Date(utc), CLONE_SCHEDULE_TZ);
  if (off2 !== off1) utc = naive - off2;
  return new Date(utc);
}

/** UTC Date for the next `hh:mm` in `timeZone` strictly after `from`. Falls back to a fixed offset if the tz is unknown. */
export function nextLocalTimeInTz(hhmm, timeZone, from = new Date()) {
  const [hh, mm] = String(hhmm || '00:00').split(':').map((x) => parseInt(x, 10) || 0);
  let tz = timeZone;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { tz = 'Etc/UTC'; }
  const offset = tzOffsetMs(from, tz);
  // Wall-clock "now" in tz:
  const wall = new Date(from.getTime() + offset);
  const target = new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(), hh, mm, 0));
  let utc = new Date(target.getTime() - offset);
  if (utc.getTime() <= from.getTime()) utc = new Date(utc.getTime() + 24 * 3600 * 1000);
  // Re-resolve the offset at the target instant (handles a DST jump between now and then).
  const offset2 = tzOffsetMs(utc, tz);
  if (offset2 !== offset) {
    utc = new Date(target.getTime() - offset2);
    if (utc.getTime() <= from.getTime()) utc = new Date(utc.getTime() + 24 * 3600 * 1000);
  }
  return utc;
}

// ---------------------------------------------------------------------------
// Source reads
// ---------------------------------------------------------------------------
async function readCampaignTree(token, campaignId) {
  const [campaign, adsets, ads] = await Promise.all([
    getCampaignNode(token, campaignId),
    getAdSetNodes(token, campaignId),
    getAdNodes(token, campaignId),
  ]);
  const creativeIds = [...new Set(ads.map((a) => a.creative?.id).filter(Boolean))];
  const creatives = await getCreativeNodes(token, creativeIds); // ONE call per 40 creatives (was one call per creative)
  // SHARE / boosted Page-post creatives (object_story_id, no object_story_spec):
  // the URL / headline / description / CTA live on the underlying Page POST,
  // not the AdCreative. Recover them here so the reconstruction has real data.
  for (const cr of creatives.values()) {
    if (cr.__error) continue;
    const osid = cr.object_story_id || cr.effective_object_story_id;
    const hasSpec = !!cr.object_story_spec;
    const hasAfs = !!cr.asset_feed_spec && !!Object.keys(cr.asset_feed_spec).length;
    if (osid && !hasSpec && !hasAfs) {
      try { cr.__postContent = await getPagePostContent(token, osid); } catch { cr.__postContent = null; }
    }
  }
  return { campaign, adsets, ads, creatives };
}

// The source campaign is READ at preview, again at clone time and again on every resume — on a development-access Meta app that is what trips «Too Many API Calls».
// One shared 10-minute copy (de-duplicated, stale-on-throttle) serves all of them. Each caller gets its OWN deep copy because cloneJob mutates the tree (ad allow-list …).
const SRC_READ_TTL_MS = 10 * 60 * 1000;
const copyTree = (t) => ({ ...t, campaign: t.campaign ? JSON.parse(JSON.stringify(t.campaign)) : t.campaign, adsets: JSON.parse(JSON.stringify(t.adsets || [])), ads: JSON.parse(JSON.stringify(t.ads || [])), creatives: new Map([...(t.creatives || new Map())].map(([k, v]) => [k, JSON.parse(JSON.stringify(v))])) });
async function readCampaignTreeShared(token, campaignId) {
  const t = await cachedMetaFetch(`clonetree:${fingerprintToken(token)}:${campaignId}`, () => readCampaignTree(token, campaignId), { ttlMs: SRC_READ_TTL_MS });
  return copyTree(t);
}
async function resolveSourceAssetsShared(token, sourceAccountId, tree, campaignId) {
  const v = await cachedMetaFetch(`clonesrc:${fingerprintToken(token)}:${campaignId}`, () => resolveSourceAssets(token, sourceAccountId, tree), { ttlMs: SRC_READ_TTL_MS });
  return JSON.parse(JSON.stringify(v));
}

/** Resolve every source image_hash → a downloadable URL and every source video_id → a source URL (for re-upload into a destination account). */
async function resolveSourceAssets(token, sourceAccountId, tree) {
  const hashes = new Set();
  const videoIds = new Set();
  for (const cr of tree.creatives.values()) {
    const oss = cr.object_story_spec || {};
    const link = oss.link_data || {};
    const vid = oss.video_data || {};
    for (const h of [cr.image_hash, link.image_hash, vid.image_hash]) if (h) hashes.add(h);
    for (const ch of link.child_attachments || []) if (ch.image_hash) hashes.add(ch.image_hash);
    for (const im of cr.asset_feed_spec?.images || []) if (im.hash) hashes.add(im.hash);
    for (const v of [cr.video_id, vid.video_id]) if (v) videoIds.add(String(v));
    for (const v of cr.asset_feed_spec?.videos || []) if (v.video_id) videoIds.add(String(v.video_id));
  }
  const imageUrls = {};
  if (hashes.size) {
    const byHash = await getAdImagesByHash(token, sourceAccountId, [...hashes]);
    for (const h of hashes) {
      const fromApi = byHash[h]?.url || byHash[h]?.permalink_url || null;
      // Fall back to a creative-level image_url when the adimages lookup is empty.
      let url = fromApi;
      if (!url) {
        for (const cr of tree.creatives.values()) {
          if (cr.image_hash === h && cr.image_url) { url = cr.image_url; break; }
        }
      }
      if (url) imageUrls[h] = url;
    }
  }
  const videoSources = {};
  for (const v of videoIds) videoSources[v] = await readVideoSource(token, v, [20_000, 60_000]);
  return { imageUrls, videoSources };
}

// ---------------------------------------------------------------------------
// Preview (NO writes) — powers the wizard + REVIEW screen.
// ---------------------------------------------------------------------------
async function requireConnectedToken() {
  const connection = await getConnection();
  if (!connection || connection.status !== 'CONNECTED') { const e = new Error('اربط حساب Meta Ads الأول.'); e.status = 400; throw e; }
  return { connection, token: await getDecryptedToken() };
}

export async function listCloneAccounts() {
  const { connection, token } = await requireConnectedToken();
  const accounts = await getAllAccessibleAdAccounts(token);
  return { accounts, selectedAdAccountId: connection.selected_ad_account_id || null };
}

// Reporting-period presets for the Clone "choose campaigns" table. Dates are
// resolved in the ad account's own local calendar (Africa/Cairo default) so
// "اليوم"/"أمس" line up with what the owner sees in Ads Manager.
const CLONE_PERIODS = {
  today: { days: 0, label: 'اليوم' },
  yesterday: { days: 1, offsetEnd: 1, label: 'أمس' },
  last7: { days: 6, label: 'آخر 7 أيام' },
  last14: { days: 13, label: 'آخر 14 يوم' },
  last30: { days: 29, label: 'آخر 30 يوم' },
};
function cairoDateStr(offsetDays = 0, tz = 'Africa/Cairo') {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
  const d = new Date(Date.UTC(+p.year, +p.month - 1, +p.day));
  d.setUTCDate(d.getUTCDate() - offsetDays);
  return d.toISOString().slice(0, 10);
}
export function resolveClonePeriod({ datePreset, since, until } = {}) {
  if (datePreset === 'custom' && /^\d{4}-\d{2}-\d{2}$/.test(since || '') && /^\d{4}-\d{2}-\d{2}$/.test(until || '')) {
    return { preset: 'custom', since, until, label: `${since} → ${until}` };
  }
  const p = CLONE_PERIODS[datePreset] || CLONE_PERIODS.last7;
  const endOff = p.offsetEnd || 0;
  return { preset: datePreset && CLONE_PERIODS[datePreset] ? datePreset : 'last7', since: cairoDateStr(p.days), until: cairoDateStr(endOff), label: p.label };
}

export async function listSourceCampaigns({ accountId, datePreset, since, until } = {}) {
  if (!accountId) { const e = new Error('accountId مطلوب.'); e.status = 400; throw e; }
  const { token } = await requireConnectedToken();
  const period = resolveClonePeriod({ datePreset, since, until });
  const campaigns = await listCampaignsForClone(token, accountId, { since: period.since, until: period.until });
  return {
    accountId,
    period: { ...period, timezone: 'Africa/Cairo', attribution: 'unified (per-campaign, same as Ads Manager)', actionReportTime: 'conversion', purchaseAction: 'omni_purchase (with fallbacks)' },
    campaigns: campaigns.map(({ _meta, ...c }) => c),
  };
}

/** "مطابقة مع Meta" debug for one campaign — every number the clone table
 *  shows, plus the raw Meta response it came from, side by side with the
 *  latest performance snapshot (system store) and the last sync time. */
export async function campaignMetaMatch({ accountId, campaignId, datePreset, since, until }) {
  if (!accountId || !campaignId) { const e = new Error('accountId و campaignId مطلوبان.'); e.status = 400; throw e; }
  const { token } = await requireConnectedToken();
  const period = resolveClonePeriod({ datePreset, since, until });
  const raw = await campaignInsightsRaw(token, campaignId, { since: period.since, until: period.until });

  // system store side (may lag by a sync cycle; latest-per-day, not summed)
  let systemSnapshot = null;
  let lastSyncAt = null;
  try {
    const snaps = await prisma.metaPerformanceSnapshot.findMany({
      where: { level: 'campaign', campaign_id: campaignId, date_start: { gte: period.since, lte: period.until } },
      orderBy: { snapshot_at: 'asc' },
      select: { date_start: true, snapshot_at: true, spend: true, meta_purchases: true },
    });
    const latestPerDay = new Map();
    for (const s of snaps) latestPerDay.set(s.date_start, s);
    const days = [...latestPerDay.values()];
    systemSnapshot = days.length ? {
      days: days.length,
      spend: Math.round(days.reduce((a, s) => a + (s.spend || 0), 0) * 100) / 100,
      purchases: days.reduce((a, s) => a + (s.meta_purchases || 0), 0),
      note: 'latest snapshot per day, summed across the range (never summed intra-day)',
    } : null;
    const lastRun = await prisma.ambSyncRun.findFirst({ where: { status: { in: ['SUCCESS', 'PARTIAL'] }, trigger: { not: 'VIEW' } }, orderBy: { finished_at: 'desc' }, select: { finished_at: true } });
    lastSyncAt = lastRun?.finished_at || null;
  } catch { /* snapshot store optional */ }

  return {
    campaignId,
    adAccountId: accountId,
    period: { ...period, timezone: 'Africa/Cairo' },
    attribution: 'use_unified_attribution_setting=true (per-campaign — matches Ads Manager)',
    actionReportTime: 'conversion',
    meta: {
      dateStart: raw.dateStart, dateStop: raw.dateStop,
      rawSpend: raw.spend, rawPurchases: raw.purchases,
      purchaseActionUsed: raw.purchaseActionUsed,
      purchaseBreakdown: raw.purchaseBreakdown,
      allPurchaseActions: raw.allPurchaseActions,
      cpa: raw.cpa,
    },
    system: {
      cloneTable: { purchases: raw.purchases, spend: raw.spend, cpa: raw.cpa, source: 'live Meta insights (same call as the table)' },
      snapshotStore: systemSnapshot,
      lastSyncAt,
    },
    matchesAdsManager: 'Set Ads Manager to the same date range + "الأداء" here to compare. Purchases uses omni_purchase (the same de-duplicated total Ads Manager\'s Purchases column shows).',
  };
}

/**
 * Build the full REVIEW payload: resolves every (campaign × destination)
 * pre-flight and the per-destination scheduled activation instant. Pure read.
 */
export async function buildPreview({ sourceAccountId, destinationAccountIds, campaignIds, scheduleLocalTime, destinationPageId = null, recreateBoosted = false, allowSameAccount = false }) {
  if (!sourceAccountId) { const e = new Error('لازم تختار حساب مصدر واحد.'); e.status = 400; throw e; }
  // "Winner → Scale" duplicates in-place, so the source account IS a valid
  // destination in that one flow (the engine still only CREATEs new objects).
  const dests = allowSameAccount
    ? [...new Set((destinationAccountIds || []).filter(Boolean))]
    : [...new Set((destinationAccountIds || []).filter((x) => x && x !== sourceAccountId))];
  const camps = [...new Set((campaignIds || []).filter(Boolean))];
  if (!camps.length) { const e = new Error('لازم تختار حملة واحدة على الأقل.'); e.status = 400; throw e; }
  if (!dests.length) { const e = new Error('لازم تختار حساب وجهة واحد على الأقل (غير حساب المصدر).'); e.status = 400; throw e; }
  const settings = await getAmbSettings();
  const scheduleTime = /^\d{1,2}:\d{2}$/.test(scheduleLocalTime || '') ? scheduleLocalTime : (settings.ambCloneDefaultActivationTime || '00:00');
  const maxCamps = Number(settings.ambCloneMaxCampaignsPerBatch) || 20;
  if (camps.length > maxCamps) { const e = new Error(`أقصى عدد حملات في الدفعة الواحدة ${maxCamps}.`); e.status = 400; throw e; }

  const { token } = await requireConnectedToken();
  const allAccounts = await getAllAccessibleAdAccounts(token);
  const acctById = new Map(allAccounts.map((a) => [a.id, a]));
  const sourceAccount = acctById.get(sourceAccountId) || { id: sourceAccountId, name: sourceAccountId };

  // Read each source campaign tree + resolve its assets ONCE.
  const trees = new Map();
  const srcAssets = new Map();
  for (const cid of camps) {
    try {
      const tree = await withThrottleRetry(() => readCampaignTreeShared(token, cid), 'preview:tree', [6_000, 15_000]);
      trees.set(cid, tree);
      srcAssets.set(cid, await withThrottleRetry(() => resolveSourceAssetsShared(token, sourceAccountId, tree, cid), 'preview:assets', [6_000, 15_000]));
    } catch (e) {
      trees.set(cid, { __error: e.message, __throttled: isMetaThrottle(e) });
    }
  }

  // List each destination account's asset inventory ONCE.
  const destInv = new Map();
  for (const d of dests) destInv.set(d, await getAccountAssetsForClone(token, d));

  const rows = [];
  for (const cid of camps) {
    const tree = trees.get(cid);
    const campName = tree?.campaign?.name || `حملة ${cid}`;
    for (const d of dests) {
      const destAcct = acctById.get(d) || { id: d, name: d };
      const schedAt = nextLocalTimeInTz(scheduleTime, destAcct.timezoneName, new Date());
      if (tree?.__error) {
        rows.push({ campaignId: cid, campaignName: campName, destinationAccountId: d, destinationAccountName: destAcct.name, destinationTimezone: destAcct.timezoneName || null, scheduledActivationAt: schedAt.toISOString(), status: tree.__throttled ? 'WARNING' : 'BLOCKED', checks: [tree.__throttled ? { name: 'قراءة الحملة المصدر', status: 'WARN', detail: `Meta وصلت لحد الطلبات مؤقتًا أثناء قراءة الحملة (${tree.__error}) — مش مشكلة في الحملة، هتتقرا تاني تلقائيًا وقت النسخ.` } : { name: 'قراءة الحملة المصدر', status: 'BLOCK', detail: tree.__error }], required: {}, currencyMismatch: false });
        continue;
      }
      const libHints = new Map();
      for (const [crId, crNode] of tree.creatives) {
        if (!crNode || crNode.__error) continue;
        libHints.set(crId, await libraryDestHints(crNode, d).catch(() => ({ reuseImageHashes: new Set(), videoBySrc: new Map(), assetId: null })));
      }
      const pf = preflightCampaignForDestination({ tree, sourceAssets: srcAssets.get(cid), destAssets: destInv.get(d), libraryHintsByCreative: libHints, pageIdOverride: destinationPageId, recreateBoosted });
      const currencyMismatch = !!(sourceAccount.currency && destAcct.currency && sourceAccount.currency !== destAcct.currency);
      if (currencyMismatch) pf.checks.push({ name: 'العملة', status: 'WARN', detail: `عملة المصدر (${sourceAccount.currency}) تختلف عن الوجهة (${destAcct.currency}) — سيتم نسخ قيمة الميزانية كما هي، راجعها.` });
      const status = pf.checks.some((c) => c.status === 'BLOCK') ? 'BLOCKED' : pf.checks.some((c) => c.status === 'WARN') ? 'WARNING' : 'READY';
      rows.push({
        campaignId: cid, campaignName: campName,
        adsetCount: (tree.adsets || []).length, adCount: (tree.ads || []).length,
        destinationAccountId: d, destinationAccountName: destAcct.name,
        destinationTimezone: destAcct.timezoneName || null,
        scheduledActivationAt: schedAt.toISOString(),
        status, checks: pf.checks, required: pf.required, currencyMismatch,
        _resolved: pf.resolved, // kept server-side only; stripped before the API response
      });
    }
  }

  const totalCopies = camps.length * dests.length;
  const blocked = rows.filter((r) => r.status === 'BLOCKED').length;
  return {
    source: { id: sourceAccount.id, name: sourceAccount.name, currency: sourceAccount.currency || null },
    destinations: dests.map((d) => { const a = acctById.get(d) || { id: d, name: d }; return { id: d, name: a.name, currency: a.currency || null, timezoneName: a.timezoneName || null }; }),
    campaigns: camps.map((cid) => { const t = trees.get(cid); return { id: cid, name: t?.campaign?.name || `حملة ${cid}`, error: t?.__error || null, adsetCount: (t?.adsets || []).length, adCount: (t?.ads || []).length }; }),
    scheduleLocalTime: scheduleTime,
    totalCopies,
    cloneableCopies: totalCopies - blocked,
    blockedCopies: blocked,
    sourceUnchanged: true,
    matrix: rows.map(({ _resolved, ...r }) => r),
  };
}

// ---------------------------------------------------------------------------
// Batch lifecycle
// ---------------------------------------------------------------------------
export async function createBatch({ batchId, sourceAccountId, destinationAccountIds, campaignIds, scheduleLocalTime, executionMode = null, startAt = null, nativeSchedule = false, destinationPageId = null, destinationInstagramId = null, identityMap = null, pixelMap = null, allowPageOnlyIg = true, copyValidAdsOnly = false, recreateBoosted = false, adAllowlist = null, campaignBudgetOverrideEgp = null, campaignNameOverride = null, allowSameAccount = false, slotPlan = null, budgetMode = null, userId }) {
  const bid = batchId && /^[a-z0-9-]{8,64}$/i.test(batchId) ? batchId : crypto.randomUUID();

  const existing = await prisma.ambCloneBatch.findUnique({ where: { batch_id: bid } });
  if (existing) return getBatch(bid); // idempotent — a retried submit returns the same batch

  // ---- Scheduling: the ONLY thing the "Run Now / Schedule Start" section
  // controls. Nothing about the cloned content is affected. ----
  //   RUN_NOW  -> every job's scheduled_activation_at = now, activated right
  //               after the (PAUSED) clone finishes via the existing tick.
  //   SCHEDULE -> startAt is a Cairo-local "YYYY-MM-DDTHH:MM"; convert to the
  //               exact UTC instant (DST-aware), must be in the future.
  //   (neither) -> legacy behaviour: per-destination next-occurrence time.
  let activationAt = null;
  const execMode = executionMode === 'RUN_NOW' || executionMode === 'SCHEDULE' ? executionMode : null;
  if (execMode === 'RUN_NOW') {
    activationAt = new Date(Date.now() - 60_000); // immediately "due"
  } else if (execMode === 'SCHEDULE') {
    const [datePart, timePart] = String(startAt || '').split('T');
    activationAt = cairoLocalToUtc(datePart, timePart || '00:00');
    if (!activationAt) { const e = new Error('تاريخ/وقت البداية غير صالح.'); e.status = 400; throw e; }
    if (activationAt.getTime() <= Date.now()) {
      const e = new Error('لازم يكون تاريخ ووقت البداية في المستقبل. — The selected start date and time must be in the future.');
      e.status = 400; throw e;
    }
  }
  const autoActivate = execMode === 'RUN_NOW' || execMode === 'SCHEDULE';
  // Native Meta scheduling (opt-in): for a future SCHEDULE start, create the
  // campaign / ad sets / ads ACTIVE with the ad sets carrying a native future
  // `start_time`. Meta then reviews the ads immediately, holds ALL delivery
  // (zero spend) until start_time, and delivers automatically on approval —
  // no reliance on the Railway tick to send ACTIVE at the exact minute. The
  // tick stays as a safety-net + rejection surface. Default OFF: RUN_NOW and
  // un-flagged SCHEDULE batches keep the create-PAUSED-then-flip behaviour.
  // Turned on per-batch (this param, from the UI) OR globally via the
  // ambCloneNativeSchedule setting.
  const ambSettings0 = await getAmbSettings().catch(() => ({}));
  const useNativeSchedule = execMode === 'SCHEDULE'
    && (nativeSchedule === true || ambSettings0.ambCloneNativeSchedule === true);

  // One read-only pass computes the pre-flight matrix + per-destination
  // schedule. The engine re-runs a fresh pre-flight per job at clone time, so
  // we only persist the API-safe rows here (no server-only `_resolved`).
  const destPage = destinationPageId && /^\d{5,}$/.test(String(destinationPageId)) ? String(destinationPageId) : null;
  const destIg = destinationInstagramId && /^\d{5,}$/.test(String(destinationInstagramId)) ? String(destinationInstagramId) : null;
  const idMap = identityMap && typeof identityMap === 'object' ? identityMap : null;
  const pxMap = pixelMap && typeof pixelMap === 'object' ? pixelMap : null;
  const preview = await buildPreview({ sourceAccountId, destinationAccountIds, campaignIds, scheduleLocalTime, destinationPageId: destPage, recreateBoosted: !!recreateBoosted && !!destPage, allowSameAccount: allowSameAccount === true });
  const dests = preview.destinations.map((d) => d.id);
  const camps = preview.campaigns.map((c) => c.id);

  // Winner → Scale extras carried in the identity_map blob (no schema change).
  const scaleExtra = {
    allowSameAccount: allowSameAccount === true,
    adAllowlist: Array.isArray(adAllowlist) && adAllowlist.length ? adAllowlist.map(String) : null,
    campaignBudgetOverrideEgp: Number(campaignBudgetOverrideEgp) > 0 ? Number(campaignBudgetOverrideEgp) : null,
    campaignNameOverride: typeof campaignNameOverride === 'string' && campaignNameOverride.trim() ? campaignNameOverride.trim().slice(0, 400) : null,
    budgetMode: budgetMode === 'CBO' || budgetMode === 'ABO' ? budgetMode : null,
    // ABO: [{ sourceAdSetId, dailyBudgetMinor, ads:[sourceAdId,...] }] — already validated by scaleWinners.executeScale.
    slotPlan: Array.isArray(slotPlan) && slotPlan.length
      ? slotPlan.map((s) => ({ sourceAdSetId: String(s.sourceAdSetId), dailyBudgetMinor: Math.round(Number(s.dailyBudgetMinor) || 0), ads: (s.ads || []).map(String) }))
      : null,
  };

  const batch = await prisma.ambCloneBatch.create({
    data: {
      batch_id: bid,
      source_ad_account_id: preview.source.id,
      source_ad_account_name: preview.source.name,
      destination_account_ids_json: JSON.stringify(dests),
      campaign_ids_json: JSON.stringify(camps),
      schedule_local_time: execMode === 'SCHEDULE' ? String(startAt) : execMode === 'RUN_NOW' ? 'RUN_NOW' : preview.scheduleLocalTime,
      destination_page_id: destPage,
      destination_instagram_id: destIg,
      identity_map_json: JSON.stringify({ ...(idMap || {}), allowPageOnlyIg: allowPageOnlyIg !== false, copyValidAdsOnly: copyValidAdsOnly === true, autoActivate, executionMode: execMode, startAtCairo: execMode === 'SCHEDULE' ? String(startAt) : null, nativeSchedule: useNativeSchedule, ...scaleExtra }),
      pixel_map_json: pxMap ? JSON.stringify(pxMap) : null,
      recreate_boosted: !!recreateBoosted && !!destPage,
      total_copies: preview.totalCopies,
      status: 'PENDING_APPROVAL',
      preflight_json: JSON.stringify(preview.matrix),
      created_by_id: userId || null,
    },
  });

  // One job per (campaign, destination): pre-flight snapshot + the scheduled
  // activation instant (resolved against the destination account's timezone).
  for (const cid of camps) {
    for (const d of dests) {
      const row = preview.matrix.find((r) => r.campaignId === cid && r.destinationAccountId === d);
      await prisma.ambCloneJob.create({
        data: {
          batch_id: bid,
          source_ad_account_id: preview.source.id,
          destination_ad_account_id: d,
          destination_account_name: row?.destinationAccountName || null,
          destination_timezone: row?.destinationTimezone || null,
          source_campaign_id: cid,
          source_campaign_name: preview.campaigns.find((c) => c.id === cid)?.name || null,
          destination_page_id: destPage,
          status: row?.status === 'BLOCKED' ? 'PREFLIGHT_BLOCKED' : 'PENDING',
          preflight_status: row?.status || 'READY',
          preflight_json: JSON.stringify(row || {}),
          scheduled_activation_at: activationAt || (row?.scheduledActivationAt ? new Date(row.scheduledActivationAt) : null),
        },
      });
    }
  }

  const execNote = execMode === 'RUN_NOW' ? ' · تشغيل الآن' : execMode === 'SCHEDULE' ? ` · جدولة البداية ${startAt} (Africa/Cairo)${useNativeSchedule ? ' · جدولة Meta الأصلية (مراجعة فورية، بدون صرف قبل الموعد)' : ''}` : '';
  await audit(bid, null, 'PREFLIGHT', { detail: `دفعة اتجهزت: ${camps.length} حملة × ${dests.length} حساب = ${preview.totalCopies} نسخة (${preview.blockedCopies} محجوبة).${execNote}`, actorId: userId });
  logger.info('AMB clone batch created', { batchId: bid, copies: preview.totalCopies, blocked: preview.blockedCopies });
  return getBatch(bid);
}

export async function approveBatch({ batchId, userId }) {
  const batch = await prisma.ambCloneBatch.findUnique({ where: { batch_id: batchId } });
  if (!batch) { const e = new Error('الدفعة مش موجودة.'); e.status = 404; throw e; }
  if (batch.status === 'CANCELLED') { const e = new Error('الدفعة ملغاة.'); e.status = 409; throw e; }
  if (!['PENDING_APPROVAL', 'DRAFT'].includes(batch.status)) {
    // Already approved / running — treat approve as "make sure it's progressing".
    if (['APPROVED', 'CLONING'].includes(batch.status)) { kickRun(batchId); return getBatch(batchId); }
    const e = new Error(`الدفعة في حالة ${batch.status} — مش قابلة للموافقة.`); e.status = 409; throw e;
  }
  const settings = await getAmbSettings();
  if (settings.ambExecutionMode === 'ADVISORY') {
    const e = new Error('النظام في وضع "استشاري فقط" — غيّر الوضع من الإعدادات قبل الاستنساخ.'); e.status = 403; throw e;
  }
  await assertMetaWritesAllowed({ source: 'clone:approveBatch', userId, detail: { batchId } }); // Emergency Stop / deployment write-lock: refuse BEFORE the batch changes state (clean refusal, nothing half-created)
  await prisma.ambCloneBatch.update({ where: { batch_id: batchId }, data: { status: 'APPROVED', approved_by_id: userId || null, approved_at: new Date() } });
  await audit(batchId, null, 'APPROVAL', { detail: 'تمت الموافقة على الاستنساخ والجدولة.', actorId: userId });
  kickRun(batchId);
  return getBatch(batchId);
}

export async function resumeBatch({ batchId, userId }) {
  const batch = await prisma.ambCloneBatch.findUnique({ where: { batch_id: batchId } });
  if (!batch) { const e = new Error('الدفعة مش موجودة.'); e.status = 404; throw e; }
  if (batch.status === 'CANCELLED') { const e = new Error('الدفعة ملغاة.'); e.status = 409; throw e; }
  if (batch.status === 'COMPLETED') { const e = new Error('الدفعة مكتملة — لا يوجد ما يُستأنف.'); e.status = 409; throw e; }
  // APPROVED / CLONING / PARTIALLY_FAILED / SCHEDULED / FAILED are all
  // resumable — the object map + AmbCloneJob status make it idempotent, so a
  // retry re-attempts only PENDING/FAILED objects and never re-creates a
  // CREATED one.
  await assertMetaWritesAllowed({ source: 'clone:resumeBatch', userId, detail: { batchId } }); // same guard for a manual retry
  await audit(batchId, null, 'RETRY', { detail: 'إعادة تشغيل العناصر الفاشلة/الناقصة.', actorId: userId });
  await rearmStuckActivations(batchId).catch((e) => logger.warn('AMB clone: re-arm of stuck activations failed', { batchId, message: e.message }));
  kickRun(batchId);
  return getBatch(batchId);
}

/** Flip "copy valid ads only" on a pending/decision batch and re-run — copies the copyable ads, skips the rest, and never leaves an empty campaign. */
export async function setBatchCopyValidOnly({ batchId, copyValidAdsOnly = true, userId }) {
  const batch = await prisma.ambCloneBatch.findUnique({ where: { batch_id: batchId } });
  if (!batch) { const e = new Error('الدفعة مش موجودة.'); e.status = 404; throw e; }
  if (['CANCELLED', 'COMPLETED'].includes(batch.status)) { const e = new Error(`الدفعة في حالة ${batch.status}.`); e.status = 409; throw e; }
  const blob = j(batch.identity_map_json, {}) || {};
  blob.copyValidAdsOnly = copyValidAdsOnly === true;
  await prisma.ambCloneBatch.update({ where: { batch_id: batchId }, data: { identity_map_json: JSON.stringify(blob) } });
  // NEEDS_DECISION jobs go back to PENDING so the worker re-evaluates them.
  await prisma.ambCloneJob.updateMany({ where: { batch_id: batchId, status: 'NEEDS_DECISION' }, data: { status: 'PENDING', error: null } });
  await audit(batchId, null, 'RETRY', { detail: `«نسخ الإعلانات الصالحة فقط» = ${blob.copyValidAdsOnly}`, actorId: userId });
  if (copyValidAdsOnly) kickRun(batchId);
  return getBatch(batchId);
}

/**
 * Supply a destination URL for one ad that came back NEEDS_INPUT (its URL
 * couldn't be recovered from any Meta field or the underlying Page post).
 * Stores it in identity_map_json.adUrlOverrides, resets that ad's + its
 * creative's NEEDS_INPUT object rows to PENDING, and (optionally) re-runs so
 * the creative + ad are created. Reuses the existing Campaign / Ad Set.
 */
export async function setBatchAdUrl({ batchId, sourceAdId, url, resume = true, userId }) {
  const batch = await prisma.ambCloneBatch.findUnique({ where: { batch_id: batchId } });
  if (!batch) { const e = new Error('الدفعة مش موجودة.'); e.status = 404; throw e; }
  if (['CANCELLED', 'COMPLETED'].includes(batch.status)) { const e = new Error(`الدفعة في حالة ${batch.status}.`); e.status = 409; throw e; }
  const u = String(url || '').trim();
  if (!/^https?:\/\/.+/i.test(u)) { const e = new Error('رابط غير صالح — لازم يبدأ بـ http(s)://'); e.status = 400; throw e; }
  const sid = String(sourceAdId || '');
  if (!sid) { const e = new Error('sourceAdId مطلوب.'); e.status = 400; throw e; }

  const blob = j(batch.identity_map_json, {}) || {};
  blob.adUrlOverrides = { ...(blob.adUrlOverrides || {}), [sid]: u };
  await prisma.ambCloneBatch.update({ where: { batch_id: batchId }, data: { identity_map_json: JSON.stringify(blob) } });

  // Reset the NEEDS_INPUT rows for that ad (and its creative — parent_source_id = ad id) so resume retries them.
  await prisma.ambCloneObjectMap.updateMany({
    where: { batch_id: batchId, status: 'NEEDS_INPUT', OR: [{ level: 'AD', source_id: sid }, { level: 'CREATIVE', parent_source_id: sid }] },
    data: { status: 'PENDING', error: null },
  });
  await prisma.ambCloneJob.updateMany({ where: { batch_id: batchId, status: 'NEEDS_INPUT' }, data: { status: 'PENDING', error: null } });
  await audit(batchId, null, 'AD_URL_SET', { detail: `رابط الوجهة للإعلان ${sid}: ${u}`, actorId: userId, source_id: sid });
  if (resume) kickRun(batchId);
  return getBatch(batchId);
}

export async function cancelBatch({ batchId, userId }) {
  const batch = await prisma.ambCloneBatch.findUnique({ where: { batch_id: batchId }, include: { jobs: true } });
  if (!batch) { const e = new Error('الدفعة مش موجودة.'); e.status = 404; throw e; }
  if (['COMPLETED', 'CANCELLED'].includes(batch.status)) return getBatch(batchId);
  // Cancel scheduling for anything not already ACTIVATED. Already-cloned
  // campaigns stay in the destination account as PAUSED (harmless) — we just
  // guarantee the scheduler never activates them.
  await prisma.ambCloneJob.updateMany({
    where: { batch_id: batchId, status: { notIn: ['ACTIVATED'] } },
    data: { status: 'CANCELLED' },
  });
  await prisma.ambCloneBatch.update({ where: { batch_id: batchId }, data: { status: 'CANCELLED' } });
  const nSched = await cancelSchedulesForBatch(batchId, userId).catch(() => 0);
  await audit(batchId, null, 'CANCELLED', { detail: `أُلغيت الدفعة — النسخ المُنشأة تبقى متوقفة (PAUSED) ولن تُفعَّل.${nSched ? ` أُلغيت ${nSched} جدولة مرتبطة.` : ''}`, actorId: userId });
  return getBatch(batchId);
}

// ---------------------------------------------------------------------------
// The clone worker
// ---------------------------------------------------------------------------
// Batches run ONE AT A TIME *PER LANE* (two batches hammering the same ad account's quota is what turns a slow day into «Too Many API Calls»), but different lanes run at the same time:
//   • one lane per destination ad account — Ahmed Samy's clones never wait for Hady's;
//   • a scale (the copy lands in the SAME account it was copied from) has its OWN lane per account — a clone of 30 videos that takes an hour can no longer hold a 10-second scale behind it.
// A real measurement (the last 12 days of this system): a scale itself takes 7–21 s of Meta calls; the waits of 5–38 MINUTES were all queue time behind slower clones.
const laneChains = new TenantMap(); // lane -> the tail of that lane's queue
let runChain = Promise.resolve(); // only keeps the ORDER in which batches are put into their lanes (never waits for a run)
/** The lane a batch runs in (pure). */
export function laneOfBatch(batch) {
  let dest = []; try { dest = JSON.parse(batch?.destination_account_ids_json || '[]'); } catch { dest = []; }
  dest = [...new Set((Array.isArray(dest) ? dest : []).map(String))].sort();
  // ONE lane per ad account — a scale and a clone on the same account never run together (Meta's per-account call quota is shared by both; two at once turned a busy day into «Too Many API Calls»).
  return `ACCOUNT:${dest.join(',') || String(batch?.source_ad_account_id || 'UNKNOWN')}`;
}
function kickRun(batchId) {
  if (running.has(batchId)) return;
  running.add(batchId);
  runChain = runChain.then(async () => {
    let lane = 'GLOBAL';
    try { const b = await prisma.ambCloneBatch.findUnique({ where: { batch_id: batchId }, select: { source_ad_account_id: true, destination_account_ids_json: true } }); if (b) lane = laneOfBatch(b); } catch { /* unknown lane: the shared one */ }
    const prev = laneChains.get(lane) || Promise.resolve();
    laneChains.set(lane, prev.then(async () => {
      try { await runBatch(batchId); }
      catch (err) { logger.error('AMB clone runBatch crashed', { batchId, message: err.message }); }
      finally { running.delete(batchId); }
    }));
  }).catch((err) => { running.delete(batchId); logger.error('AMB clone enqueue failed', { batchId, message: err.message }); });
}

async function runBatch(batchId) {
  await rearmThrottleBlockedJobs(batchId).catch((e) => logger.warn('AMB clone: re-arm of throttle-blocked jobs failed', { batchId, message: e.message }));
  const batch = await prisma.ambCloneBatch.findUnique({ where: { batch_id: batchId }, include: { jobs: true } });
  if (!batch || batch.status === 'CANCELLED') return;
  { const g = await checkGlobalMetaWrite({ source: 'clone:runBatch', detail: { batchId } }); if (!g.ok) { logger.warn('AMB clone run refused by the central write guard', { batchId, code: g.code }); await prisma.ambCloneBatch.update({ where: { batch_id: batchId }, data: { error: g.message } }).catch(() => {}); return; } } // nothing is created while Emergency Stop / the write-lock is on; the batch keeps its state and can be resumed later
  const connection = await getConnection();
  if (!connection || connection.status !== 'CONNECTED') {
    await prisma.ambCloneBatch.update({ where: { batch_id: batchId }, data: { status: 'FAILED', error: 'مفيش اتصال Meta Ads.' } });
    return;
  }
  await prisma.ambCloneBatch.update({ where: { batch_id: batchId }, data: { status: 'CLONING' } });
  const token = await getDecryptedToken();

  const jobs = batch.jobs.filter((jb) => !TERMINAL_JOB.has(jb.status) && jb.preflight_status !== 'BLOCKED' && !['PREFLIGHT_BLOCKED', 'CANNOT_COPY'].includes(jb.status));
  for (const job of jobs) {
    if (['CLONED_PAUSED', 'ACTIVATION_PENDING', 'SCHEDULED_NATIVE', 'ACTIVATED'].includes(job.status)) continue; // done cloning, waiting for schedule / already live
    try {
      await throttleCtx.run({ accounts: [job.destination_ad_account_id, job.source_ad_account_id].filter(Boolean), batchId, jobId: job.id }, async () => { await waitForQuota(token, [...new Set([job.destination_ad_account_id, job.source_ad_account_id].filter(Boolean))], batchId, job.id); return cloneJob(job.id, token); });
    } catch (err) {
      logger.error('AMB clone job failed hard', { jobId: job.id, message: err.message });
      await prisma.ambCloneJob.update({ where: { id: job.id }, data: { status: 'FAILED', error: (err.message || String(err)).slice(0, 800) } });
      await audit(batchId, job.id, 'JOB_FAILED', { detail: err.message });
    }
  }

  await recomputeBatchStatus(batchId);

  // "Run Now": the clone finished (jobs are CLONED_PAUSED) — activate straight
  // away via the same tick logic instead of waiting up to 60s. Idempotent.
  const blob = j(batch.identity_map_json, {}) || {};
  if (blob.autoActivate === true && blob.executionMode === 'RUN_NOW') {
    activateDueJobs().catch((err) => logger.warn('AMB clone run-now activation failed', { batchId, message: err.message }));
  }
}

async function recomputeBatchStatus(batchId) {
  const jobs = await prisma.ambCloneJob.findMany({ where: { batch_id: batchId } });
  const relevant = jobs.filter((jb) => !['CANCELLED', 'PREFLIGHT_BLOCKED', 'CANNOT_COPY', 'NEEDS_DECISION', 'NEEDS_INPUT'].includes(jb.status) && jb.preflight_status !== 'BLOCKED');
  const failed = relevant.filter((jb) => jb.status === 'FAILED' || jb.status === 'ACTIVATION_FAILED');
  const cloned = relevant.filter((jb) => ['CLONED_PAUSED', 'ACTIVATION_PENDING', 'SCHEDULED_NATIVE', 'ACTIVATED'].includes(jb.status));
  const activated = relevant.filter((jb) => ['ACTIVATED', 'SCHEDULED_NATIVE'].includes(jb.status));
  const needsDecision = jobs.some((jb) => jb.status === 'NEEDS_DECISION');
  const needsInput = jobs.some((jb) => jb.status === 'NEEDS_INPUT');
  let status;
  if (!relevant.length) status = needsInput ? 'NEEDS_INPUT' : needsDecision ? 'NEEDS_DECISION' : 'FAILED';
  else if (activated.length === relevant.length) status = 'COMPLETED';
  else if (failed.length && cloned.length) status = 'PARTIALLY_FAILED';
  else if (failed.length && !cloned.length) status = 'FAILED';
  else if ((needsDecision || needsInput) && cloned.length) status = 'PARTIALLY_FAILED';
  else if (needsInput) status = 'NEEDS_INPUT';
  else status = 'SCHEDULED'; // everything copyable is copied & PAUSED
  await prisma.ambCloneBatch.update({ where: { batch_id: batchId }, data: { status } });
}

/** Find (or create) the object-map row for a given source object, honouring the resume rule. */
async function objRow(jobId, batchId, level, sourceId, extra = {}) {
  const found = await prisma.ambCloneObjectMap.findUnique({ where: { job_id_level_source_id: { job_id: jobId, level, source_id: String(sourceId) } } });
  if (found) return found;
  return prisma.ambCloneObjectMap.create({ data: { job_id: jobId, batch_id: batchId, level, source_id: String(sourceId), ...extra } });
}
async function markObj(id, data) { return prisma.ambCloneObjectMap.update({ where: { id }, data }); }

async function cloneJob(jobId, token) {
  const job = await prisma.ambCloneJob.findUnique({ where: { id: jobId }, include: { batch: true } });
  if (!job || TERMINAL_JOB.has(job.status) || job.status === 'PREFLIGHT_BLOCKED') return;
  const batchId = job.batch_id;
  const dest = job.destination_ad_account_id;
  const src = job.source_ad_account_id;
  const identityMap = j(job.batch?.identity_map_json, {}) || {};
  // Guard: never write to source. Same-account is allowed ONLY for an explicit
  // in-place "scale" (blob.allowSameAccount) — the engine still only CREATEs
  // brand-new objects and never touches a source id.
  if (dest === src && identityMap.allowSameAccount !== true) throw new Error('حساب الوجهة لا يمكن أن يكون نفس المصدر.');
  const destPageId = job.destination_page_id || job.batch?.destination_page_id || null;
  const destIgId = job.batch?.destination_instagram_id || null;
  const pixelMap = j(job.batch?.pixel_map_json, {}) || {};
  const allowPageOnlyIg = identityMap.allowPageOnlyIg !== false;
  const recreateBoosted = !!job.batch?.recreate_boosted;
  // Winner → Scale budget mode (hoisted so the campaign-payload assertions can see it).
  const scaleBudgetForced = Number(identityMap.campaignBudgetOverrideEgp) > 0;
  const hasSlotPlan = Array.isArray(identityMap.slotPlan) && identityMap.slotPlan.length > 0;

  // Native Meta scheduling (opt-in, SCHEDULE only): create every entity ACTIVE
  // and stamp the ad sets with a native future `start_time` so Meta reviews the
  // ads NOW and holds delivery (zero spend) until the moment arrives. Guarded on
  // a still-future instant (≥60s) so a late/resumed job can never publish a
  // live, already-past ad set. Falls back to the PAUSED path otherwise.
  const activationAt = job.scheduled_activation_at ? new Date(job.scheduled_activation_at) : null;
  const nativeSchedule = identityMap.nativeSchedule === true
    && identityMap.executionMode === 'SCHEDULE'
    && activationAt && activationAt.getTime() > Date.now() + 60_000;
  // Every entity is still CREATED paused (a paused ad set can carry a future
  // start_time). Once the whole job is verified complete, one controlled
  // top-down pass flips campaign → ad sets → ads to ACTIVE — Meta then reviews
  // immediately and start_time holds delivery. A broken/partial job never goes
  // live because that pass only runs on a complete verdict.
  const nativeStartTime = nativeSchedule ? activationAt.toISOString() : null;
  if (nativeSchedule) {
    await audit(batchId, jobId, 'CLONE_NATIVE_SCHEDULE', { detail: `جدولة Meta الأصلية: start_time = ${nativeStartTime} على المجموعات؛ تفعيل فوري بعد اكتمال النسخ (مراجعة فورية، لا صرف قبل الموعد).` });
  }

  await prisma.ambCloneJob.update({ where: { id: jobId }, data: { status: 'CLONING', attempts: { increment: 1 }, last_attempt_at: new Date(), error: null } });
  await audit(batchId, jobId, 'CLONE_START', { detail: `${job.source_campaign_name || job.source_campaign_id} → ${job.destination_account_name || dest}` });

  // Fresh pre-flight at clone time (state may have moved since REVIEW). This
  // also produces the `resolved` asset map — audience id remap + the source
  // image/video URLs needed for re-upload.
  const pf = j(job.preflight_json, {}) || {};
  const tree = await withThrottleRetry(() => readCampaignTreeShared(token, job.source_campaign_id), 'clone:tree');
  const sourceAssets = await withThrottleRetry(() => resolveSourceAssetsShared(token, src, tree, job.source_campaign_id), 'clone:assets');
  const destAssets = await withThrottleRetry(() => getAccountAssetsForClone(token, dest), 'clone:destAssets');
  const libHints = new Map();
  for (const [crId, crNode] of tree.creatives) {
    if (!crNode || crNode.__error) continue;
    libHints.set(crId, await libraryDestHints(crNode, dest).catch(() => ({ reuseImageHashes: new Set(), videoBySrc: new Map(), assetId: null })));
  }
  const freshPf = preflightCampaignForDestination({ tree, sourceAssets, destAssets, libraryHintsByCreative: libHints, pageIdOverride: destPageId, recreateBoosted });
  if (freshPf.status === 'BLOCKED') {
    await prisma.ambCloneJob.update({ where: { id: jobId }, data: { status: 'PREFLIGHT_BLOCKED', preflight_status: 'BLOCKED', preflight_json: JSON.stringify({ ...pf, checks: freshPf.checks }), error: 'محجوب في إعادة فحص ما قبل الاستنساخ.' } });
    await audit(batchId, jobId, 'JOB_FAILED', { detail: 'إعادة فحص ما قبل الاستنساخ رجعت BLOCKED: ' + (freshPf.checks.find((c) => c.status === 'BLOCK')?.detail || '') });
    return;
  }
  const R = freshPf.resolved;

  // ---- AD ALLOWLIST (Winner → Scale) ----
  // When scaling a winner the owner picks WHICH source ads to carry over.
  // Narrow the tree to exactly those ads before any other logic; empty ad
  // sets then fall away via the guard below. Purely a subset of the source —
  // the ads themselves are still copied verbatim.
  const adAllowlist = Array.isArray(identityMap.adAllowlist) ? identityMap.adAllowlist.map(String) : null;
  if (adAllowlist && adAllowlist.length) {
    const allow = new Set(adAllowlist);
    tree.ads = tree.ads.filter((ad) => allow.has(String(ad.id)));
  }

  // ---- ABO SLOT PLAN (Winner → Scale, budgetMode ABO) ----
  // The owner configured N destination ad sets, each with its own daily budget
  // and its own set of winning ads (the same source ad may be assigned to
  // several slots — intentional). Rewrite the tree into ONE synthetic ad set
  // per slot + one synthetic ad per assigned instance, keyed
  // "<realSourceId>#<slotIndex>" so every instance is a distinct, idempotent
  // object-map row. The normal 1:1 build loop + verdict then work unchanged.
  const slotPlan = Array.isArray(identityMap.slotPlan) && identityMap.slotPlan.length ? identityMap.slotPlan : null;
  if (slotPlan) {
    const asById = new Map(tree.adsets.map((a) => [String(a.id), a]));
    const adById = new Map(tree.ads.map((a) => [String(a.id), a]));
    const synthAdsets = [];
    const synthAds = [];
    slotPlan.forEach((slot, i) => {
      const realAs = asById.get(String(slot.sourceAdSetId));
      if (!realAs) return; // validated server-side; skip defensively
      synthAdsets.push({
        ...realAs,
        id: `${slot.sourceAdSetId}#${i}`,
        source_name: realAs.name,
        __slotDailyBudgetMinor: Number(slot.dailyBudgetMinor) > 0 ? Math.round(Number(slot.dailyBudgetMinor)) : 0,
      });
      for (const rawAdId of slot.ads || []) {
        const realAd = adById.get(String(rawAdId));
        if (!realAd) continue;
        synthAds.push({ ...realAd, id: `${rawAdId}#${i}`, adset_id: `${slot.sourceAdSetId}#${i}` });
      }
    });
    tree.adsets = synthAdsets;
    tree.ads = synthAds;
  }

  // ---- EMPTY-CAMPAIGN GUARD ----
  // Never create a destination Campaign/AdSet and then find its ads can't be
  // copied. Classify every ad first; if none can be copied, write NOTHING.
  const copyValidAdsOnly = identityMap.copyValidAdsOnly === true;
  const sameAccount = identityMap.allowSameAccount === true;
  const adOk = new Map();
  for (const ad of tree.ads) {
    const cr = ad.creative?.id ? tree.creatives.get(ad.creative.id) : null;
    adOk.set(ad.id, adCopyable(cr, { destPageId, identityMap, sameAccount }));
  }
  const copyableAdIds = tree.ads.filter((ad) => adOk.get(ad.id)).map((ad) => ad.id);
  if (copyableAdIds.length === 0) {
    await prisma.ambCloneJob.update({ where: { id: jobId }, data: { status: 'CANNOT_COPY', error: 'مافيش أي إعلان قابل للنسخ في هذه الحملة — لم يُنشأ أي كائن في الحساب الوجهة.' } });
    await audit(batchId, jobId, 'JOB_FAILED', { detail: 'CANNOT_COPY: 0 إعلان قابل للنسخ — لم يُكتب أي شيء على Meta.' });
    return;
  }
  if (copyableAdIds.length < tree.ads.length && !copyValidAdsOnly) {
    await prisma.ambCloneJob.update({ where: { id: jobId }, data: { status: 'NEEDS_DECISION', error: `${tree.ads.length - copyableAdIds.length} إعلان مش قابل للنسخ. فعّل «نسخ الإعلانات الصالحة فقط» أو ألغِ — لم يُكتب أي شيء على Meta.` } });
    await audit(batchId, jobId, 'JOB_FAILED', { detail: `NEEDS_DECISION: ${copyableAdIds.length}/${tree.ads.length} قابل للنسخ — في انتظار قرارك.` });
    return;
  }
  // From here on the engine only builds the copyable ads (and skips ad sets
  // that would end up empty).
  const copyable = new Set(copyableAdIds);
  tree.ads = tree.ads.filter((ad) => copyable.has(ad.id));
  const keptAdsetIds = new Set(tree.ads.map((ad) => ad.adset_id));
  tree.adsets = tree.adsets.filter((as) => keptAdsetIds.has(as.id));

  const counts = { adsets: 0, ads: 0, creatives: 0 };
  const idMap = { campaigns: {}, adsets: {}, ads: {}, creatives: {}, images: {}, videos: {} };

  // ---- 1) Campaign shell (PAUSED) ----
  let newCampaignId;
  {
    const row = await objRow(jobId, batchId, 'CAMPAIGN', job.source_campaign_id, { source_name: tree.campaign?.name, parent_source_id: null });
    if (row.status === 'CREATED' && row.destination_id) {
      newCampaignId = row.destination_id;
    } else {
      const c = tree.campaign;
      // Meta deprecated "NONE": the "no special category" value is an EMPTY
      // ARRAY. The param is still required on campaign create.
      const srcSac = Array.isArray(c.special_ad_categories) ? c.special_ad_categories.filter((x) => x && x !== 'NONE') : [];
      // Winner → Scale overrides (NOTHING else about the campaign changes):
      //   nameOverride  — the owner's scale name (source name is not rewritten,
      //                   a suffix like " - Scale" is appended in the UI).
      //   scaleBudgetEgp — the owner-entered scaling budget → set as the new
      //                   campaign's daily_budget (a budget field the engine
      //                   already supports); the SOURCE budget is never touched.
      const nameOverride = typeof identityMap.campaignNameOverride === 'string' && identityMap.campaignNameOverride.trim()
        ? identityMap.campaignNameOverride.trim().slice(0, 400) : null;
      const scaleBudgetEgp = Number(identityMap.campaignBudgetOverrideEgp) > 0 ? Number(identityMap.campaignBudgetOverrideEgp) : null;
      const payload = {
        name: nameOverride || c.name,
        objective: c.objective,
        status: 'PAUSED',
        buying_type: c.buying_type || 'AUCTION',
        special_ad_categories: srcSac,
      };
      if (c.special_ad_category_country) payload.special_ad_category_country = c.special_ad_category_country;
      applyCampaignBudget(payload, { c, tree, hasSlotPlan, scaleBudgetEgp });
      if (c.spend_cap && Number(c.spend_cap) > 0) payload.spend_cap = Number(c.spend_cap);
      const cboBudget = !!(payload.daily_budget || payload.lifetime_budget);
      // Meta rejects a pacing type on a campaign without its own budget («No Budget for Campaign»), e.g. an ABO scale cloned from a CBO source.
      if (c.pacing_type && cboBudget) payload.pacing_type = c.pacing_type;
      // ABO campaigns (no campaign-level budget): Meta requires this field
      // explicitly on create. Copy the source value; default false (standard
      // ABO — no cross-ad-set budget sharing).
      if (!cboBudget) payload.is_adset_budget_sharing_enabled = c.is_adset_budget_sharing_enabled === true;
      // §12 assertion — never send a budget on the wrong level.
      if (hasSlotPlan && cboBudget) throw new Error('ABO scale: destination campaign payload must not carry daily_budget/lifetime_budget.');
      if (scaleBudgetForced && !payload.daily_budget) throw new Error('CBO scale: destination campaign payload is missing daily_budget.');
      try {
        const res = await createCampaign(token, dest, payload);
        newCampaignId = res.id;
        await markObj(row.id, { status: 'CREATED', destination_id: newCampaignId, payload_json: JSON.stringify(payload) });
        await audit(batchId, jobId, 'OBJECT_CREATED', { level: 'CAMPAIGN', source_id: job.source_campaign_id, destination_id: newCampaignId });
      } catch (err) {
        await markObj(row.id, { status: 'FAILED', error: metaErr(err).slice(0, 500), payload_json: JSON.stringify(payload) });
        await audit(batchId, jobId, 'OBJECT_FAILED', { level: 'CAMPAIGN', source_id: job.source_campaign_id, detail: metaErr(err), data: metaErrData(err) });
        await prisma.ambCloneJob.update({ where: { id: jobId }, data: { status: 'FAILED', error: `فشل إنشاء الحملة: ${metaErr(err)}`.slice(0, 800) } });
        return; // no campaign ⇒ nothing else can be created
      }
    }
    idMap.campaigns[job.source_campaign_id] = newCampaignId;
    await prisma.ambCloneJob.update({ where: { id: jobId }, data: { destination_campaign_id: newCampaignId } });
  }

  // ---- destination-asset resolver (cached per job), reuse-first ----
  // Order (spec Phase 2): 1) an asset already in the destination (Media
  // Library dest ref) → no work; 2) a SHARED Meta asset referenced directly
  // (same image hash / same video_id — works across a Business Portfolio) →
  // provisional, confirmed when the creative create succeeds; 3) re-upload the
  // original; 4) only then the object FAILS. `assetTrace` records every
  // strategy tried per source id for the debug report.
  const assetTrace = { images: {}, videos: {} };
  async function destImageHash(srcHash, hints, { forceReupload } = {}) {
    if (!srcHash) return null;
    if (idMap.images[srcHash]) return idMap.images[srcHash];
    const tr = (assetTrace.images[srcHash] = assetTrace.images[srcHash] || { tried: [] });
    const row = await objRow(jobId, batchId, 'IMAGE', srcHash);
    if (row.status === 'CREATED' && row.destination_id) { idMap.images[srcHash] = row.destination_id; return row.destination_id; }
    if (!forceReupload) {
      // 1) already in the destination (library ref)
      if (hints?.reuseImageHashes?.has(srcHash)) {
        tr.tried.push('DEST_LIBRARY_REF'); tr.strategy = 'DEST_LIBRARY_REF';
        idMap.images[srcHash] = srcHash;
        await markObj(row.id, { status: 'CREATED', destination_id: srcHash, payload_json: JSON.stringify({ strategy: 'DEST_LIBRARY_REF' }) });
        await audit(batchId, jobId, 'OBJECT_CREATED', { level: 'IMAGE', source_id: srcHash, destination_id: srcHash, detail: 'الصورة متاحة بالفعل في الحساب الوجهة (المكتبة)' });
        return srcHash;
      }
      // 2) shared reference — image_hash is content-derived, so the source hash
      //    is valid in the destination if the bytes ever landed there. Provisional.
      tr.tried.push('SHARED_HASH'); tr.strategy = 'SHARED_HASH';
      await markObj(row.id, { status: 'PENDING', payload_json: JSON.stringify({ strategy: 'SHARED_HASH', provisional: true }) });
      idMap.images[srcHash] = srcHash;
      return srcHash;
    }
    // 3) re-upload
    tr.tried.push('REUPLOAD');
    let url = R.imageUrls[srcHash];
    if (!url) { url = await readImageUrl(token, job.source_ad_account_id, srcHash, [30_000, 90_000, 180_000]); if (url) R.imageUrls[srcHash] = url; }
    if (!url) {
      tr.strategy = 'FAILED';
      await markObj(row.id, { status: 'FAILED', error: 'كل طرق إعادة الاستخدام فشلت ولا يوجد ملف/رابط مصدر لإعادة رفع الصورة.' });
      throw new Error(`صورة (${srcHash.slice(0, 12)}…) — تعذّرت إعادة الاستخدام وإعادة الرفع`);
    }
    const up = await uploadAdImageFromUrl(token, dest, url);
    tr.strategy = 'REUPLOAD';
    idMap.images[srcHash] = up.hash;
    await markObj(row.id, { status: 'CREATED', destination_id: up.hash, payload_json: JSON.stringify({ strategy: 'REUPLOAD', from: url }) });
    await audit(batchId, jobId, 'OBJECT_CREATED', { level: 'IMAGE', source_id: srcHash, destination_id: up.hash, detail: 'إعادة رفع الصورة الأصلية' });
    return up.hash;
  }
  async function destVideoId(srcId, hints, { forceReupload } = {}) {
    if (!srcId) return null;
    srcId = String(srcId);
    if (idMap.videos[srcId]) return idMap.videos[srcId];
    const tr = (assetTrace.videos[srcId] = assetTrace.videos[srcId] || { tried: [], libraryAssetId: hints?.assetId || null, knownDestVideoIds: hints?.videoBySrc ? [...hints.videoBySrc.values()] : [] });
    const row = await objRow(jobId, batchId, 'VIDEO', srcId);
    if (row.status === 'CREATED' && row.destination_id) { idMap.videos[srcId] = row.destination_id; return row.destination_id; }
    if (!forceReupload) {
      // 1) a copy already in the destination (Media Library dest ref)
      const reuse = hints?.videoBySrc?.get(srcId);
      if (reuse) {
        tr.tried.push('DEST_LIBRARY_REF'); tr.strategy = 'DEST_LIBRARY_REF';
        idMap.videos[srcId] = reuse;
        await markObj(row.id, { status: 'CREATED', destination_id: reuse, payload_json: JSON.stringify({ strategy: 'DEST_LIBRARY_REF' }) });
        await audit(batchId, jobId, 'OBJECT_CREATED', { level: 'VIDEO', source_id: srcId, destination_id: reuse, detail: 'فيديو له نسخة بالفعل في الحساب الوجهة (المكتبة)' });
        return reuse;
      }
      // 2) shared reference — try the SOURCE video_id directly (Page-owned /
      //    Business-Portfolio-shared videos are usable across accounts).
      //    Provisional: confirmed only if the creative create accepts it.
      tr.tried.push('SHARED_REFERENCE'); tr.strategy = 'SHARED_REFERENCE';
      await markObj(row.id, { status: 'PENDING', payload_json: JSON.stringify({ strategy: 'SHARED_REFERENCE', tried: 'source_video_id', provisional: true }) });
      idMap.videos[srcId] = srcId;
      return srcId;
    }
    // 3) re-upload from a real source file
    tr.tried.push('REUPLOAD');
    let url = R.videoSources[srcId];
    if (!url) { url = await readVideoSource(token, srcId, [30_000, 90_000, 180_000]); if (url) R.videoSources[srcId] = url; } // the preflight read may have been throttled — read it again, patiently, before giving up
    if (!url) {
      tr.strategy = 'FAILED';
      await markObj(row.id, { status: 'FAILED', error: metaTrace(tr, 'كل طرق إعادة الاستخدام فشلت (نسخة بالوجهة / مرجع مشترك / المكتبة) ولا يوجد ملف مصدر لإعادة الرفع.') });
      throw new Error(`فيديو (${srcId}) — تعذّرت كل طرق إعادة الاستخدام وإعادة الرفع`);
    }
    const up = await uploadAdVideoFromUrl(token, dest, url, `clone-${srcId}`);
    tr.strategy = 'REUPLOAD';
    idMap.videos[srcId] = up.id;
    await markObj(row.id, { status: 'CREATED', destination_id: up.id, payload_json: JSON.stringify({ strategy: 'REUPLOAD', from: url }) });
    await audit(batchId, jobId, 'OBJECT_CREATED', { level: 'VIDEO', source_id: srcId, destination_id: up.id, detail: 'إعادة رفع الفيديو الأصلي' });
    return up.id;
  }
  function metaTrace(tr, msg) { return `${msg} [tried=${(tr.tried || []).join('>')}]`; }
  /** Confirm every still-provisional shared reference as CREATED once the creative it feeds has been accepted by Meta. */
  async function confirmProvisionalAssets() {
    for (const [s, d] of Object.entries(idMap.images)) {
      if (String(s) !== String(d)) continue;
      const r = await objRow(jobId, batchId, 'IMAGE', s);
      if (r.status !== 'CREATED') { await markObj(r.id, { status: 'CREATED', destination_id: s, payload_json: JSON.stringify({ strategy: 'SHARED_HASH' }) }); await audit(batchId, jobId, 'OBJECT_CREATED', { level: 'IMAGE', source_id: s, destination_id: s, detail: 'مرجع مشترك — نفس image_hash' }); }
    }
    for (const [s, d] of Object.entries(idMap.videos)) {
      if (String(s) !== String(d)) continue;
      const r = await objRow(jobId, batchId, 'VIDEO', s);
      if (r.status !== 'CREATED') { await markObj(r.id, { status: 'CREATED', destination_id: s, payload_json: JSON.stringify({ strategy: 'SHARED_REFERENCE' }) }); await audit(batchId, jobId, 'OBJECT_CREATED', { level: 'VIDEO', source_id: s, destination_id: s, detail: 'مرجع مشترك — نفس video_id عبر Business Portfolio' }); }
    }
  }
  /** Drop the job cache + reset object rows for the still-provisional shared references (so a forced re-upload runs). */
  async function dropProvisionalAssets() {
    const dropped = { images: [], videos: [] };
    for (const [s, d] of Object.entries(idMap.images)) if (String(s) === String(d)) { dropped.images.push(s); delete idMap.images[s]; const r = await objRow(jobId, batchId, 'IMAGE', s); await markObj(r.id, { status: 'PENDING', error: null }); }
    for (const [s, d] of Object.entries(idMap.videos)) if (String(s) === String(d)) { dropped.videos.push(s); delete idMap.videos[s]; const r = await objRow(jobId, batchId, 'VIDEO', s); await markObj(r.id, { status: 'PENDING', error: null }); }
    return dropped;
  }

  // ---- 2) Ad sets ----
  const adsBySource = new Map();
  for (const ad of tree.ads) {
    if (!adsBySource.has(ad.adset_id)) adsBySource.set(ad.adset_id, []);
    adsBySource.get(ad.adset_id).push(ad);
  }
  // CBO scale (campaignBudgetOverrideEgp) OR ABO slot plan (per-slot budgets):
  // either way the ad set must not ALSO copy the source ad-set budget.
  const campaignHasBudget = scaleBudgetForced || hasSlotPlan || !!(tree.campaign.daily_budget || tree.campaign.lifetime_budget);

  for (const as of tree.adsets) {
    let newAdsetId;
    const row = await objRow(jobId, batchId, 'ADSET', as.id, { source_name: as.name, parent_source_id: job.source_campaign_id });
    if (row.status === 'CREATED' && row.destination_id) {
      newAdsetId = row.destination_id;
      idMap.adsets[as.id] = newAdsetId;
    } else {
      try {
        const payload = buildAdSetPayload(as, { newCampaignId, campaignHasBudget, resolved: R, pixelMap, scaleBudgetForced, nativeStartTime, slotFromCbo: hasSlotPlan && !!(tree.campaign.daily_budget || tree.campaign.lifetime_budget), campaignBidStrategy: tree.campaign.bid_strategy || null });
        // §12 assertion — ABO: this ad set MUST carry the owner's budget; CBO: it must NOT.
        if (hasSlotPlan && !(payload.daily_budget > 0)) throw new Error(`ABO scale: ad set "${as.name}" payload is missing daily_budget.`);
        if (scaleBudgetForced && (payload.daily_budget || payload.lifetime_budget)) throw new Error(`CBO scale: ad set "${as.name}" payload must not carry a budget.`);
        const res = await createAdSet(token, dest, payload);
        newAdsetId = res.id;
        idMap.adsets[as.id] = newAdsetId;
        counts.adsets++;
        await markObj(row.id, { status: 'CREATED', destination_id: newAdsetId, payload_json: JSON.stringify(payload).slice(0, 6000), error: null });
        await audit(batchId, jobId, 'OBJECT_CREATED', { level: 'ADSET', source_id: as.id, destination_id: newAdsetId });
      } catch (err) {
        await markObj(row.id, { status: 'FAILED', error: metaErr(err).slice(0, 500) });
        await audit(batchId, jobId, 'OBJECT_FAILED', { level: 'ADSET', source_id: as.id, detail: metaErr(err), data: metaErrData(err) });
        continue; // skip this ad set's ads; other ad sets still try
      }
    }

    // ---- 3) Creatives + Ads under this ad set ----
    const adUrlOverrides = (identityMap && identityMap.adUrlOverrides) || {};
    for (const ad of adsBySource.get(as.id) || []) {
      const srcCreative = ad.creative?.id ? tree.creatives.get(ad.creative.id) : null;
      const adUrlOverride = adUrlOverrides[String(ad.id)] || null;
      let newCreativeId = null;
      let creativeNeedsInput = false;
      if (srcCreative && !srcCreative.__error) {
        const crow = await objRow(jobId, batchId, 'CREATIVE', srcCreative.id, { source_name: srcCreative.name, parent_source_id: ad.id });
        if (crow.status === 'CREATED' && crow.destination_id) {
          newCreativeId = crow.destination_id;
          idMap.creatives[srcCreative.id] = newCreativeId;
          if (!jobLinks.get(jobId)) { const lk = linkFromPayloadJson(crow.payload_json); if (lk) jobLinks.set(jobId, lk); }
        } else {
          if (!jobLinks.get(jobId)) { const lk = linkFromSourceCreatives(tree.creatives); if (lk) jobLinks.set(jobId, lk); }
          // Media Library: what does the destination account already have for this asset?
          const hints = await libraryDestHints(srcCreative, dest).catch(() => null);
          let payload = null; let res = null; let finalErr = null;
          try {
            payload = await buildCreativePayload(srcCreative, { destImageHash, destVideoId, hints, pageId: destPageId, igId: destIgId, identityMap, allowPageOnlyIg, recreateBoosted, adUrlOverride });
            res = await createAdCreative(token, dest, payload);
          } catch (err1) {
            const provisionalV = Object.entries(idMap.videos).filter(([s, d]) => String(s) === String(d)).map(([s]) => s);
            const provisionalI = Object.entries(idMap.images).filter(([s, d]) => String(s) === String(d)).map(([s]) => s);
            const stubAfs = payload && payload.asset_feed_spec && payload.object_story_spec && isStubAssetFeedSpec(payload.asset_feed_spec);
            if (isAssetRefError(err1) && (provisionalV.length || provisionalI.length)) {
              // A shared reference (same image_hash / video_id) was rejected —
              // re-upload exactly those assets and retry once.
              await audit(batchId, jobId, 'RETRY', { level: 'CREATIVE', source_id: srcCreative.id, detail: `المرجع المشترك اترفض (${metaErr(err1)}) — إعادة رفع ${provisionalV.length} فيديو / ${provisionalI.length} صورة`, data: { metaError: metaErrData(err1), provisionalVideos: provisionalV, provisionalImages: provisionalI } });
              await dropProvisionalAssets();
              try {
                payload = await buildCreativePayload(srcCreative, {
                  destImageHash: (h, hh, o) => destImageHash(h, hh, { ...o, forceReupload: true }),
                  destVideoId: (v, hh, o) => destVideoId(v, hh, { ...o, forceReupload: true }),
                  hints, pageId: destPageId, igId: destIgId, identityMap, allowPageOnlyIg, recreateBoosted, adUrlOverride,
                });
                res = await createAdCreative(token, dest, payload);
              } catch (err2) { finalErr = err2; }
            } else if (stubAfs) {
              // Meta rejected a full object_story_spec + a content-less
              // asset_feed_spec stub together — retry with the stub dropped.
              // (message_extensions is a Messenger-destination toggle, not
              // conversion/CTA/media — safe to omit; recorded, not silent.)
              await audit(batchId, jobId, 'RETRY', { level: 'CREATIVE', source_id: srcCreative.id, detail: `فشل مع asset_feed_spec مختصر (${metaErr(err1)}) — إعادة المحاولة بدونه`, data: { metaError: metaErrData(err1), droppedAssetFeedSpec: payload.asset_feed_spec } });
              const p2 = { ...payload }; delete p2.asset_feed_spec;
              try { res = await createAdCreative(token, dest, p2); payload = p2; }
              catch (err2) {
                // The stub-less retry can ALSO hit «Image Not Found» / «video not usable» because the shared image_hash / video_id does not exist in the destination account (NeckEase / Smart-Bag copy: 7 of 15 creatives
                // failed here and the re-upload fallback below the first branch never ran). Same remedy as the first branch: re-upload exactly the provisional assets, rebuild, drop the stub, retry once.
                if (isAssetRefError(err2) && (provisionalV.length || provisionalI.length)) {
                  await audit(batchId, jobId, 'RETRY', { level: 'CREATIVE', source_id: srcCreative.id, detail: `المرجع المشترك اترفض بعد حذف asset_feed_spec (${metaErr(err2)}) — إعادة رفع ${provisionalV.length} فيديو / ${provisionalI.length} صورة`, data: { metaError: metaErrData(err2), provisionalVideos: provisionalV, provisionalImages: provisionalI } });
                  await dropProvisionalAssets();
                  try {
                    const p3 = await buildCreativePayload(srcCreative, {
                      destImageHash: (h, hh, o) => destImageHash(h, hh, { ...o, forceReupload: true }),
                      destVideoId: (v, hh, o) => destVideoId(v, hh, { ...o, forceReupload: true }),
                      hints, pageId: destPageId, igId: destIgId, identityMap, allowPageOnlyIg, recreateBoosted, adUrlOverride,
                    });
                    if (p3.asset_feed_spec && p3.object_story_spec && isStubAssetFeedSpec(p3.asset_feed_spec)) delete p3.asset_feed_spec;
                    res = await createAdCreative(token, dest, p3); payload = p3;
                  } catch (err3) { finalErr = err3; }
                } else if (isLinkRequiredError(err2)) {
                  const rr = await recoverMissingLink({ token, dest, payload: p2, url: adUrlOverride || jobLinks.get(jobId) || null, err: err2, audit: (detail) => audit(batchId, jobId, 'RETRY', { level: 'CREATIVE', source_id: srcCreative.id, detail }) });
                  res = rr.res; payload = rr.payload; finalErr = rr.finalErr;
                } else { finalErr = err2; }
              }
            } else if (isLinkRequiredError(err1) && payload) {
              const rr = await recoverMissingLink({ token, dest, payload, url: adUrlOverride || jobLinks.get(jobId) || null, err: err1, audit: (detail) => audit(batchId, jobId, 'RETRY', { level: 'CREATIVE', source_id: srcCreative.id, detail }) });
              res = rr.res; payload = rr.payload; finalErr = rr.finalErr;
            } else {
              finalErr = err1;
            }
          }

          if (res && !finalErr) {
            newCreativeId = res.id;
            idMap.creatives[srcCreative.id] = newCreativeId;
            counts.creatives++;
            { const lk = extractCreativeLink(payload); if (lk) jobLinks.set(jobId, lk); }
            await confirmProvisionalAssets();
            await markObj(crow.id, { status: 'CREATED', destination_id: newCreativeId, payload_json: JSON.stringify(payload).slice(0, 6000), error: null });
            await audit(batchId, jobId, 'OBJECT_CREATED', { level: 'CREATIVE', source_id: srcCreative.id, destination_id: newCreativeId, data: { assetTrace } });
            const used = collectAssetIds(payload);
            registerClonedCreativeRef({ srcNode: srcCreative, destAccountId: dest, destCreativeId: newCreativeId, destImageHashes: used.imageHashes, destVideoIds: used.videoIds, cloneJobId: jobId }).catch(() => {});
          } else if (finalErr?.needsUserInput) {
            // The ONE ad needs a destination URL we couldn't recover from any
            // Meta field or the underlying Page post. Isolate it — do NOT fail
            // the campaign / ad set / other ads.
            creativeNeedsInput = true;
            await markObj(crow.id, { status: 'NEEDS_INPUT', error: (finalErr.message || '').slice(0, 400) });
            await audit(batchId, jobId, 'OBJECT_NEEDS_INPUT', { level: 'CREATIVE', source_id: srcCreative.id, detail: finalErr.message, data: { sourceAdId: ad.id } });
          } else {
            // Every reuse + re-upload path failed — record the EXACT Meta error
            // + the full attempt chain (Phase 4 debug requirement).
            const detail = metaErr(finalErr);
            const vFirst = Object.keys(assetTrace.videos)[0];
            await markObj(crow.id, { status: 'FAILED', error: detail.slice(0, 500) });
            await audit(batchId, jobId, 'OBJECT_FAILED', {
              level: 'CREATIVE', source_id: srcCreative.id, detail,
              data: {
                sourceCreativeId: srcCreative.id,
                destinationAccount: dest,
                libraryAssetId: hints?.assetId || null,
                assetTrace,
                sourceVideoIds: Object.keys(assetTrace.videos),
                sourceVideoId: vFirst || null,
                knownDestVideoIds: hints?.videoBySrc ? [...hints.videoBySrc.values()] : [],
                triedSharedReference: Object.values(assetTrace.videos).some((t) => (t.tried || []).includes('SHARED_REFERENCE')) || Object.values(assetTrace.images).some((t) => (t.tried || []).includes('SHARED_HASH')),
                triedLibraryReuse: Object.values(assetTrace.videos).some((t) => (t.tried || []).includes('DEST_LIBRARY_REF')) || Object.values(assetTrace.images).some((t) => (t.tried || []).includes('DEST_LIBRARY_REF')),
                triedReupload: Object.values(assetTrace.videos).some((t) => (t.tried || []).includes('REUPLOAD')) || Object.values(assetTrace.images).some((t) => (t.tried || []).includes('REUPLOAD')),
                metaError: metaErrData(finalErr),
              },
            });
          }
        }
      }

      const arow = await objRow(jobId, batchId, 'AD', ad.id, { source_name: ad.name, parent_source_id: as.id });
      if (arow.status === 'CREATED') { if (arow.destination_id) idMap.ads[ad.id] = arow.destination_id; continue; } // a resume must carry the ads made EARLIER into the map — the native activation + the live-status panel walk idMap.ads (job 985 activated only the 5 new ads of 15)
      if (!newCreativeId) {
        if (creativeNeedsInput) {
          await markObj(arow.id, { status: 'NEEDS_INPUT', error: 'هذا الإعلان يحتاج رابط وجهة — أدخِله ثم استأنف. باقي الحملة تم نسخه.' });
          await audit(batchId, jobId, 'OBJECT_NEEDS_INPUT', { level: 'AD', source_id: ad.id, detail: 'destination URL required' });
        } else {
          await markObj(arow.id, { status: 'FAILED', error: 'لا يوجد كرياتيف صالح للإعلان.' });
          await audit(batchId, jobId, 'OBJECT_FAILED', { level: 'AD', source_id: ad.id, detail: 'creative missing' });
        }
        continue;
      }
      try {
        const payload = { name: ad.name, adset_id: newAdsetId, creative: { creative_id: newCreativeId }, status: 'PAUSED' };
        const ts = sanitizeTrackingSpecs(ad.tracking_specs); if (ts) payload.tracking_specs = ts;
        if (ad.conversion_domain) payload.conversion_domain = ad.conversion_domain;
        let res;
        try { res = await createAd(token, dest, payload); }
        catch (e1) {
          // Meta still refused the copied tracking_specs («Action query missing object»): create the ad WITHOUT them (Meta tracks with the ad set's pixel, like any new ad) — once, and say so.
          if (payload.tracking_specs && TRACKING_SPEC_ERR_RE.test(metaErr(e1))) {
            await audit(batchId, jobId, 'RETRY', { level: 'AD', source_id: ad.id, detail: `ميتا رفضت tracking_specs المنسوخة (${metaErr(e1)}) — إعادة المحاولة من غيرها (ميتا بتتبع بالبيكسل بتاع الـAd Set)`, data: { metaError: metaErrData(e1), droppedTrackingSpecs: payload.tracking_specs } });
            delete payload.tracking_specs;
            res = await createAd(token, dest, payload);
          } else throw e1;
        }
        idMap.ads[ad.id] = res.id;
        counts.ads++;
        await markObj(arow.id, { status: 'CREATED', destination_id: res.id, payload_json: JSON.stringify(payload).slice(0, 4000), error: null });
        await audit(batchId, jobId, 'OBJECT_CREATED', { level: 'AD', source_id: ad.id, destination_id: res.id });
      } catch (err) {
        await markObj(arow.id, { status: 'FAILED', error: metaErr(err).slice(0, 500) });
        await audit(batchId, jobId, 'OBJECT_FAILED', { level: 'AD', source_id: ad.id, detail: metaErr(err), data: metaErrData(err) });
      }
    }
  }

  // ---- job verdict ----
  const objs = await prisma.ambCloneObjectMap.findMany({ where: { job_id: jobId } });
  const anyFail = objs.some((o) => o.status === 'FAILED');
  const expectedAdsets = tree.adsets.length;
  const madeAdsets = objs.filter((o) => o.level === 'ADSET' && o.status === 'CREATED').length;
  const expectedAds = tree.ads.length;
  const madeAds = objs.filter((o) => o.level === 'AD' && o.status === 'CREATED').length;
  const needsInputAds = objs.filter((o) => o.level === 'AD' && o.status === 'NEEDS_INPUT').length;
  // NEEDS_INPUT ads are neither made nor failed — the campaign + ad sets + the
  // other ads are done; only those ads await a URL.
  const structureOk = madeAdsets >= expectedAdsets && (madeAds + needsInputAds) >= expectedAds && !anyFail;
  const complete = structureOk && needsInputAds === 0;

  // Native Meta scheduling: the job is fully built — flip campaign → ad sets →
  // ads to ACTIVE in one controlled top-down pass (child never ACTIVE under a
  // paused parent). The ad sets already carry the future `start_time`, so Meta
  // reviews the ads now and holds delivery (zero spend) until the moment. This
  // runs ONLY on a complete verdict; a partial/NEEDS_INPUT job stays PAUSED.
  let status = complete ? 'CLONED_PAUSED' : structureOk ? 'NEEDS_INPUT' : 'FAILED';
  let nativeNote = '';
  if (complete && nativeSchedule) {
    const orderedIds = [
      newCampaignId,
      ...Object.values(idMap.adsets || {}),
      ...Object.values(idMap.ads || {}),
    ].filter(Boolean);
    const activateErrs = [];
    for (const id of orderedIds) {
      try { await setEntityStatus(token, id, 'ACTIVE'); }
      catch (err) { activateErrs.push(`${id}: ${metaErr(err)}`); }
    }
    if (activateErrs.length) {
      status = 'ACTIVATION_FAILED';
      nativeNote = ` — ${PARTIAL_NATIVE_FAIL}: ${activateErrs[0]}`;
      await audit(batchId, jobId, 'ACTIVATION_FAILED', { detail: `جدولة Meta الأصلية: ${activateErrs.join(' | ')}` });
      await raiseAlert({ // the owner learns about it NOW, not when the start time passes with a paused ad; the reconcile tick repairs it by itself within a minute
        severity: 'WARNING', category: 'EXECUTION',
        title: `تفعيل جدولة Meta فشل جزئيًا: ${job.source_campaign_name || job.source_campaign_id}`,
        message: `${activateErrs.length} عنصر ما اتفعّلش (${activateErrs[0]}). النظام هيعيد تفعيلها تلقائيًا؛ لو فضلت فاشلة هتفضل «فشل التفعيل» ويتجدد التنبيه.`,
        dedupeKey: `clone-native-activate-fail:${jobId}`,
      }).catch(() => {});
    } else {
      status = 'SCHEDULED_NATIVE';
      nativeNote = ` — مُجدوَلة عبر Meta: تبدأ المراجعة الآن، والتشغيل ${nativeStartTime} بدون صرف قبله.`;
      await audit(batchId, jobId, 'SCHEDULE_NATIVE_ARMED', { detail: `الحملة + ${counts.adsets} مجموعة + ${counts.ads} إعلان ACTIVE مع start_time=${nativeStartTime}. Meta يراجع الآن ويحجز التسليم حتى الموعد.` });
    }
  }

  await prisma.ambCloneJob.update({
    where: { id: jobId },
    data: {
      status,
      id_map_json: JSON.stringify(idMap),
      copies_created_json: JSON.stringify(counts),
      error: complete && status !== 'ACTIVATION_FAILED' ? null
        : status === 'ACTIVATION_FAILED' ? nativeNote.trim()
        : structureOk ? `تم نسخ الحملة والمجموعات و${madeAds}/${expectedAds} إعلان. ${needsInputAds} إعلان يحتاج رابط وجهة — أدخِله ثم استأنف.`
        : `اكتمل جزئيًا: ${madeAdsets}/${expectedAdsets} مجموعات، ${madeAds}/${expectedAds} إعلانات.`,
    },
  });
  await audit(batchId, jobId, complete ? 'JOB_DONE' : structureOk ? 'JOB_NEEDS_INPUT' : 'JOB_FAILED', {
    detail: complete
      ? `تم إنشاء الحملة كاملة: ${counts.adsets} مجموعة، ${counts.ads} إعلان.${nativeNote || ' (PAUSED)'}`
      : structureOk
        ? `تم نسخ الحملة + المجموعات + ${madeAds}/${expectedAds} إعلان (PAUSED). ${needsInputAds} إعلان بانتظار رابط الوجهة.`
        : `اكتمل جزئيًا — قابل للاستئناف.`,
    data: { counts, idMap, needsInputAds, nativeSchedule: !!nativeSchedule },
  });
}

// ---- payload builders ----
function deepClone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }

/**
 * The campaign-level budget / bid-strategy fields of a clone's campaign payload.
 *   • CBO scale (owner-set campaign budget): one campaign daily_budget + a no-cap campaign bid_strategy.
 *   • ABO slot plan (the owner's per-slot budgets live on the AD SETS): the campaign carries NO budget and NO campaign bid_strategy — even when the SOURCE
 *     campaign was CBO (campaign budget + strategy). Copying the source's campaign budget there is exactly what failed «ABO scale: destination campaign payload
 *     must not carry daily_budget/lifetime_budget» for a CBO source scaled as ABO.
 *   • plain clone: copy the source's campaign budget + strategy as they are.
 */
export function applyCampaignBudget(payload, { c, tree, hasSlotPlan = false, scaleBudgetEgp = null }) {
  const slotPlanAbo = hasSlotPlan && !scaleBudgetEgp;
  if (c.bid_strategy && !slotPlanAbo) payload.bid_strategy = c.bid_strategy;
  if (scaleBudgetEgp) {
    // Owner-set scale budget wins — one campaign-level daily budget (CBO).
    payload.daily_budget = Math.round(scaleBudgetEgp * 100);
    // A CBO campaign REQUIRES a campaign-level bid_strategy. An ABO source has none, and Meta then defaults to LOWEST_COST_WITH_BID_CAP which demands a bid cap
    // nothing supplies -> ad-set create fails "Bid Amount Required". Take the source ad sets' strategy when they all agree on one that needs no cap; otherwise
    // LOWEST_COST_WITHOUT_CAP. No bidding change beyond what the ABO->CBO move forces.
    const NO_CAP = new Set(['LOWEST_COST_WITHOUT_CAP']);
    const srcStrats = [...new Set((tree.adsets || []).map((a) => a.bid_strategy).filter(Boolean))];
    payload.bid_strategy = (c.bid_strategy && NO_CAP.has(c.bid_strategy)) ? c.bid_strategy
      : (srcStrats.length === 1 && NO_CAP.has(srcStrats[0])) ? srcStrats[0]
      : 'LOWEST_COST_WITHOUT_CAP';
  } else if (!slotPlanAbo) {
    if (c.daily_budget) payload.daily_budget = Number(c.daily_budget);
    if (c.lifetime_budget) payload.lifetime_budget = Number(c.lifetime_budget);
  }
  return payload;
}

function transformTargeting(targeting, resolved) {
  const t = deepClone(targeting) || {};
  const remap = resolved?.audienceRemap || {};
  const fix = (arr) => (arr || []).map((a) => (a && a.id != null ? { id: String(remap[a.id] || a.id) } : a)).filter(Boolean);
  if (t.custom_audiences) t.custom_audiences = fix(t.custom_audiences);
  if (t.excluded_custom_audiences) t.excluded_custom_audiences = fix(t.excluded_custom_audiences);
  // Meta rejects these read-only/annotation fields on create.
  delete t.targeting_optimization_types;
  stripDeprecatedPlacements(t);
  return t;
}
/**
 * Meta removed the Instagram «Explore» placement from the API («IG Explore Placement Is Deprecated», subcode 2490589): an ad set copied from a source that still lists it is REJECTED.
 * The deprecated value is dropped from the copy; the other placements stay exactly as they were. If «explore» was the only Instagram position the key is removed (Meta's own default for Instagram),
 * never replaced by a position the source did not have. Pure — exported for the tests.
 */
export function stripDeprecatedPlacements(t) {
  if (t && Array.isArray(t.instagram_positions) && t.instagram_positions.includes('explore')) {
    const rest = t.instagram_positions.filter((p) => p !== 'explore');
    if (rest.length) t.instagram_positions = rest; else delete t.instagram_positions;
  }
  return t;
}

export function buildAdSetPayload(as, { newCampaignId, campaignHasBudget, resolved, pixelMap = {}, scaleBudgetForced = false, nativeStartTime = null, slotFromCbo = false, campaignBidStrategy = null }) {
  const payload = {
    name: as.name,
    campaign_id: newCampaignId,
    status: 'PAUSED',
    billing_event: as.billing_event,
    optimization_goal: as.optimization_goal,
    targeting: transformTargeting(as.targeting, resolved),
    // Real Meta Ads Manager field behind the "Customer lifecycle strategy" UI
    // control (same field launchPublish.js's wizard always sets). 100 = no
    // restriction on existing-customer budget = "Get conversions from all
    // audiences". Every clone/scale must set this explicitly — Meta leaves it
    // blank on create otherwise, which is what showed empty in Ads Manager.
    existing_customer_budget_percentage: 100,
  };
  // Winner → Scale forced a campaign (CBO) budget: pin the ad set to the same
  // no-cap strategy as the campaign and carry NO bid cap (a scale has none).
  // Omitting bid_strategy lets Meta fall back to the account default, which is
  // often a cap strategy -> "Bid Amount Required". Every OTHER clone keeps the
  // source bid fields exactly.
  if (scaleBudgetForced) {
    payload.bid_strategy = 'LOWEST_COST_WITHOUT_CAP';
  } else {
    if (as.bid_amount != null && Number(as.bid_amount) > 0) payload.bid_amount = Number(as.bid_amount);
    if (as.bid_strategy) payload.bid_strategy = as.bid_strategy;
  }
  if (slotFromCbo && !payload.bid_strategy) { // CBO source → ABO ad sets: the strategy lived on the campaign; without one Meta defaults to «bid cap» and demands a bid amount nobody supplied
    const strat = campaignBidStrategy || (payload.bid_amount ? null : 'LOWEST_COST_WITHOUT_CAP');
    if (strat) payload.bid_strategy = strat;
  }
  if (as.__slotDailyBudgetMinor > 0) {
    // ABO scale: the owner's per-slot daily budget lives HERE (campaign carries none).
    payload.daily_budget = Math.round(as.__slotDailyBudgetMinor);
    delete payload.lifetime_budget;
  } else if (!campaignHasBudget) {
    if (as.daily_budget) payload.daily_budget = Number(as.daily_budget);
    else if (as.lifetime_budget) payload.lifetime_budget = Number(as.lifetime_budget);
  }
  if (as.promoted_object) {
    // Remap the source Pixel/Dataset id to one the destination account can
    // actually use, when a mapping was supplied. Never copy an inaccessible id
    // blindly — but if there's no map entry we keep the source id (the create
    // fails loudly if it's inaccessible, per "never silently drop").
    const po = { ...as.promoted_object };
    if (po.pixel_id && pixelMap[String(po.pixel_id)]) po.pixel_id = String(pixelMap[String(po.pixel_id)]);
    if (po.product_catalog_id && pixelMap[String(po.product_catalog_id)]) po.product_catalog_id = String(pixelMap[String(po.product_catalog_id)]);
    payload.promoted_object = po;
  }
  if (as.attribution_spec) payload.attribution_spec = as.attribution_spec;
  if (as.destination_type) payload.destination_type = as.destination_type;
  if (as.pacing_type) payload.pacing_type = as.pacing_type;
  if (as.is_dynamic_creative) payload.is_dynamic_creative = true;
  if (as.use_new_app_click != null) payload.use_new_app_click = as.use_new_app_click;
  if (as.dsa_beneficiary) payload.dsa_beneficiary = as.dsa_beneficiary;
  if (as.dsa_payor) payload.dsa_payor = as.dsa_payor;
  if (as.frequency_control_specs) payload.frequency_control_specs = as.frequency_control_specs;

  // Time. Native-schedule clones stamp the owner's chosen start instant here so
  // Meta itself holds delivery until then (ad set is ACTIVE, reviewed now, zero
  // spend before start_time). Otherwise only keep a source start/end still in
  // the future. A lifetime-budget ad set REQUIRES an end_time — if the source
  // one has passed, push it out so the clone is valid.
  const now = Date.now();
  if (nativeStartTime) payload.start_time = nativeStartTime;
  else if (as.start_time && new Date(as.start_time).getTime() > now) payload.start_time = as.start_time;
  const usesLifetime = payload.lifetime_budget || (!campaignHasBudget && as.lifetime_budget);
  if (as.end_time && new Date(as.end_time).getTime() > now) payload.end_time = as.end_time;
  else if (usesLifetime) payload.end_time = new Date(Math.max(now, new Date(nativeStartTime || now).getTime()) + 14 * 24 * 3600 * 1000).toISOString();
  return payload;
}

const URL_RE = /(https?:\/\/[^\s"'<>)]+)/;

/** Drop the deprecated `standard_enhancements` toggle from a degrees_of_freedom_spec (Meta rejects it on AdCreative create). Returns a cleaned copy, or undefined when nothing usable is left. */
function stripStandardEnhancements(dof) {
  if (!dof || typeof dof !== 'object') return undefined;
  const d = JSON.parse(JSON.stringify(dof));
  const cfs = d.creative_features_spec;
  if (cfs && typeof cfs === 'object') {
    delete cfs.standard_enhancements;
    delete cfs.standard_enhancements_catalog;
    if (!Object.keys(cfs).length) delete d.creative_features_spec;
  }
  return Object.keys(d).length ? d : undefined;
}

async function buildCreativePayload(cr, { destImageHash, destVideoId, hints, pageId = null, igId = null, identityMap = {}, allowPageOnlyIg = true, recreateBoosted = false, adUrlOverride = null }) {
  void recreateBoosted; // reconstruction is now the default when a destination identity is resolvable
  const pc = cr.__postContent || null; // recovered underlying Page-post copy fields (SHARE creatives)
  const img = (h, opt) => destImageHash(h, hints, opt);
  const vid = (v, opt) => destVideoId(v, hints, opt);
  const pageMap = identityMap?.pages || {};
  const igMap = identityMap?.instagram || {};
  const resolvePage = (src) => (src && pageMap[String(src)]) || pageId || src || null;
  // null result ⇒ post as the Page identity only (Meta-supported for video/image link ads).
  const resolveIg = (src) => (src && igMap[String(src)]) || igId || (allowPageOnlyIg ? null : src) || null;
  const applyIdentity = (oss) => {
    const pg = resolvePage(oss.page_id);
    if (pg) oss.page_id = pg;
    const ig = resolveIg(oss.instagram_user_id || oss.instagram_actor_id);
    if (ig) { oss.instagram_user_id = ig; delete oss.instagram_actor_id; }
    else { delete oss.instagram_user_id; delete oss.instagram_actor_id; }
    return oss;
  };

  const payload = {};
  if (cr.name) payload.name = cr.name;
  if (cr.url_tags) payload.url_tags = cr.url_tags;
  if (cr.product_set_id) payload.product_set_id = cr.product_set_id;
  // degrees_of_freedom_spec: Meta now REJECTS `standard_enhancements` on
  // creative create ("(#100) 3858504 Creative should not include standard
  // enhancements" — deprecated). Strip only that toggle; keep everything else
  // (text_optimizations, image_*, etc.). This is a forced Meta deprecation,
  // not a content change — the copied ad just doesn't carry that one flag.
  const dof = stripStandardEnhancements(cr.degrees_of_freedom_spec);
  if (dof) payload.degrees_of_freedom_spec = dof;
  if (cr.contextual_multi_ads) payload.contextual_multi_ads = cr.contextual_multi_ads;
  if (cr.authorization_category && cr.authorization_category !== 'NONE') payload.authorization_category = cr.authorization_category;

  // ---- has a real object_story_spec ----
  if (cr.object_story_spec) {
    const oss = applyIdentity(deepClone(cr.object_story_spec));
    // Meta returns BOTH image_hash and image_url on read, but a creative CREATE
    // rejects "only one of image_url and image_hash should be specified". Keep
    // the (remapped) hash, drop the URL.
    const dedupeThumb = (obj) => { if (obj && obj.image_hash && obj.image_url) delete obj.image_url; };
    if (oss.link_data) {
      if (oss.link_data.image_hash) oss.link_data.image_hash = await img(oss.link_data.image_hash);
      dedupeThumb(oss.link_data);
      for (const ch of oss.link_data.child_attachments || []) {
        if (ch.image_hash) ch.image_hash = await img(ch.image_hash);
        if (ch.video_id) ch.video_id = await vid(ch.video_id);
        dedupeThumb(ch);
      }
    }
    if (oss.video_data) {
      if (oss.video_data.video_id) oss.video_data.video_id = await vid(oss.video_data.video_id);
      if (oss.video_data.image_hash) oss.video_data.image_hash = await img(oss.video_data.image_hash);
      dedupeThumb(oss.video_data);
    }
    if (oss.photo_data && oss.photo_data.image_hash) { oss.photo_data.image_hash = await img(oss.photo_data.image_hash); dedupeThumb(oss.photo_data); }
    payload.object_story_spec = oss;
  }

  // ---- Advantage+ asset_feed_spec (needs a page via object_story_spec) ----
  if (cr.asset_feed_spec) {
    const afs = deepClone(cr.asset_feed_spec);
    for (const im of afs.images || []) if (im.hash) im.hash = await img(im.hash);
    for (const v of afs.videos || []) {
      if (v.video_id) v.video_id = await vid(v.video_id);
      if (v.thumbnail_hash) v.thumbnail_hash = await img(v.thumbnail_hash);
    }
    payload.asset_feed_spec = afs;
    if (!payload.object_story_spec) {
      const pg = resolvePage(cr.object_story_spec?.page_id || (cr.object_story_id ? String(cr.object_story_id).split('_')[0] : null) || cr.actor_id);
      if (!pg) throw new Error('كرياتيف Advantage+ (asset_feed_spec) بدون page_id — حدّد صفحة وجهة (identity mapping).');
      payload.object_story_spec = applyIdentity({ page_id: pg, instagram_user_id: cr.instagram_user_id });
    }
  }

  // ---- REBUILD_FROM_SPEC: reconstruct a NEW creative from the underlying
  //      text / media when there's no re-usable object_story_spec (a boosted
  //      organic post — object_story_id only — or a bare flat creative).
  if (!payload.object_story_spec && !payload.asset_feed_spec) {
    const pg = resolvePage((cr.object_story_id ? String(cr.object_story_id).split('_')[0] : null) || pc?.pageId || cr.actor_id);
    if (!pg) throw new Error('لا يمكن تحديد صفحة وجهة لإعادة بناء الكرياتيف — اختر صفحة في خطوة ربط الهوية (identity mapping).');
    // URL priority: an explicit per-ad override → the recovered Page-post link
    // (with utm) → a URL embedded in the body text → the flat creative fields.
    const link = adUrlOverride || cr.link_url || pc?.link || (cr.body && (cr.body.match(URL_RE) || [])[1]) || cr.template_url || null;
    const oss = applyIdentity({ page_id: pg, instagram_user_id: cr.instagram_user_id });
    const ctaType = cr.call_to_action_type || pc?.ctaType || 'LEARN_MORE';
    const body = cr.body || pc?.description || undefined;      // primary text
    const headline = cr.title || pc?.title || undefined;       // headline
    const descr = cr.link_description || pc?.description || undefined;
    if (cr.video_id) {
      const dv = await vid(cr.video_id);
      oss.video_data = { video_id: dv, title: headline, message: body, link_description: descr };
      if (cr.image_hash) oss.video_data.image_hash = await img(cr.image_hash);
      else if (cr.thumbnail_url || pc?.imageUrl) oss.video_data.image_url = cr.thumbnail_url || pc.imageUrl;
      if (link) oss.video_data.call_to_action = { type: ctaType, value: { link } };
      else if (ctaType !== 'LEARN_MORE') { const e = new Error(`لا يوجد رابط وجهة قابل للاستخراج لهذا الإعلان (CTA ${ctaType}) — أدخله يدويًا.`); e.needsUserInput = true; throw e; }
    } else if (cr.image_hash || cr.image_url || pc?.imageUrl) {
      if (!link) { const e = new Error('لا يوجد رابط وجهة قابل للاستخراج لهذا الإعلان — أدخله يدويًا.'); e.needsUserInput = true; throw e; }
      oss.link_data = { link, message: body, name: headline, description: descr, call_to_action: { type: ctaType, value: { link } } };
      if (cr.image_hash) oss.link_data.image_hash = await img(cr.image_hash);
      else oss.link_data.picture = cr.image_url || pc?.imageUrl;
    } else {
      throw new Error('الكرياتيف بلا وسائط (فيديو/صورة) يمكن إعادة بنائها — يلزم رفع ميديا يدويًا (NEEDS_MANUAL_MEDIA).');
    }
    payload.object_story_spec = oss;
  }

  return payload;
}

/** An asset_feed_spec with no bodies/titles/descriptions/images/videos/link_urls/CTAs of its own — carries only a Messenger toggle or similar. */
function isStubAssetFeedSpec(afs) {
  if (!afs || typeof afs !== 'object') return true;
  const content = ['bodies', 'titles', 'descriptions', 'images', 'videos', 'link_urls', 'call_to_action_types', 'ad_formats'];
  return !content.some((k) => Array.isArray(afs[k]) && afs[k].length);
}

/** Collect the destination image_hash / video_id values actually present in a built creative payload (for Media Library registration). */
function collectAssetIds(payload) {
  const imageHashes = new Set();
  const videoIds = new Set();
  const scan = (o) => {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o)) {
      if ((k === 'image_hash' || k === 'thumbnail_hash') && typeof v === 'string') imageHashes.add(v);
      else if (k === 'video_id' && (typeof v === 'string' || typeof v === 'number')) videoIds.add(String(v));
      else if (v && typeof v === 'object') scan(v);
    }
  };
  scan(payload.object_story_spec);
  scan(payload.asset_feed_spec);
  return { imageHashes: [...imageHashes], videoIds: [...videoIds] };
}

// ---------------------------------------------------------------------------
// Scheduled activation (called from cloneScheduler.js)
// ---------------------------------------------------------------------------
export async function activateDueJobs() {
  const settings = await getAmbSettings();
  if (settings.ambExecutionMode === 'ADVISORY') return { activated: 0, skipped: 'ADVISORY' };
  const globalAuto = settings.ambCloneAutoActivate === true;

  const due = await prisma.ambCloneJob.findMany({
    where: {
      status: 'CLONED_PAUSED',
      scheduled_activation_at: { lte: new Date() },
      batch: { status: { in: ['SCHEDULED', 'APPROVED', 'CLONING', 'PARTIALLY_FAILED'] } },
    },
    take: 50,
    include: { batch: true },
  });
  if (!due.length) return { activated: 0 };
  { const g = await checkGlobalMetaWrite({ source: 'clone:activateDueJobs', detail: { due: due.length } });
    if (!g.ok) { // central write guard: a due activation is NOT run; it is marked ACTIVATION_FAILED (+ alert) so it can never fire LATE by itself the moment writes are unlocked for something else
      let held = 0;
      for (const job of due) {
        const optedIn = (j(job.batch?.identity_map_json, {}) || {}).autoActivate === true || globalAuto; if (!optedIn || await jobHasActiveSchedule(job.id)) continue;
        await prisma.ambCloneJob.update({ where: { id: job.id }, data: { status: 'ACTIVATION_FAILED', error: `${g.message} — التفعيل المجدول ما اتنفذش.`.slice(0, 800) } });
        await audit(job.batch_id, job.id, 'ACTIVATION_BLOCKED', { detail: `${g.message} — التفعيل المجدول ما اتنفذش ومش هيتنفذ لوحده لاحقًا.` });
        await raiseAlert({ severity: 'WARNING', category: 'EXECUTION', title: `تفعيل مجدول اتمنع: ${job.source_campaign_name || job.source_campaign_id}`, message: g.message, dedupeKey: `clone-activate-blocked:${job.id}` }).catch(() => {});
        await recomputeBatchStatus(job.batch_id); held++;
      }
      return { activated: 0, skipped: g.code, blocked: held };
    } }

  let token;
  try { token = await getDecryptedToken(); } catch { return { activated: 0, skipped: 'NO_TOKEN' }; }
  let activated = 0;

  for (const job of due) {
    // Activate only when the OWNER opted in — either the batch's own "Run Now /
    // Schedule Start" choice (blob.autoActivate) or the global setting.
    const optedIn = (j(job.batch?.identity_map_json, {}) || {}).autoActivate === true || globalAuto;
    if (!optedIn) continue;
    // A copied campaign that now has its own per-campaign schedule is owned by
    // campaignSchedule.js — the legacy batch-wide time must never race it.
    if (await jobHasActiveSchedule(job.id)) continue;
    await prisma.ambCloneJob.update({ where: { id: job.id }, data: { status: 'ACTIVATION_PENDING' } });
    const idMap = j(job.id_map_json, {}) || {};
    // Activate top-down: campaign → ad sets → ads, so a child is never set
    // ACTIVE under a still-PAUSED parent. Every id here was created by THIS job
    // in the DESTINATION account (never a source id).
    const ids = [
      ...(job.destination_campaign_id ? [job.destination_campaign_id] : []),
      ...Object.values(idMap.adsets || {}),
      ...Object.values(idMap.ads || {}),
    ];
    const errors = [];
    for (const id of ids) {
      try { await setEntityStatus(token, id, 'ACTIVE'); }
      catch (err) { errors.push(`${id}: ${err.message}`); }
    }
    if (errors.length) {
      await prisma.ambCloneJob.update({ where: { id: job.id }, data: { status: 'ACTIVATION_FAILED', error: errors.join(' | ').slice(0, 800) } });
      await audit(job.batch_id, job.id, 'ACTIVATION_FAILED', { detail: errors.join(' | ') });
      await raiseAlert({
        severity: 'WARNING', category: 'EXECUTION',
        title: `تفعيل مجدول فشل جزئيًا: ${job.source_campaign_name || job.source_campaign_id}`,
        message: `في الحساب ${job.destination_account_name || job.destination_ad_account_id}: ${errors[0]}`,
        dedupeKey: `clone-activate-fail:${job.id}`,
      }).catch(() => {});
    } else {
      await prisma.ambCloneJob.update({ where: { id: job.id }, data: { status: 'ACTIVATED', activated_at: new Date() } });
      await audit(job.batch_id, job.id, 'ACTIVATION', { detail: `تم تفعيل الحملة المستنسخة في ${job.destination_account_name || job.destination_ad_account_id}.` });
      activated++;
    }
    await recomputeBatchStatus(job.batch_id);
  }
  if (activated) logger.info('AMB clone scheduled activation', { activated });
  return { activated, due: due.length };
}

// ---------------------------------------------------------------------------
// Native-schedule reconciliation (safety net + rejection surface).
//
// A SCHEDULED_NATIVE job is already ACTIVE on Meta with a future ad-set
// start_time — Meta reviews now and delivers on its own at the moment. This
// pass (same 60s tick) only WATCHES it: once the start instant is reached it
// confirms delivery / catches a stray PAUSE / surfaces a Meta rejection. It
// NEVER recreates anything and never re-publishes; a still-in-review ad is
// left alone (Meta auto-delivers on approval).
// ---------------------------------------------------------------------------
/** The id map of a job is the list the native activation / the repair net / the status panel walk. Rebuild what is missing from the object rows (CREATED ad sets / ads); persist it when it grew. Returns the (possibly extended) map. */
export async function completeIdMapFromObjects(job, idMap) {
  const objs = await prisma.ambCloneObjectMap.findMany({ where: { job_id: job.id, status: 'CREATED', level: { in: ['ADSET', 'AD'] }, destination_id: { not: null } }, select: { level: true, source_id: true, destination_id: true } });
  let added = 0;
  idMap.adsets = idMap.adsets || {}; idMap.ads = idMap.ads || {};
  for (const o of objs) {
    const bucket = o.level === 'ADSET' ? idMap.adsets : idMap.ads;
    if (!bucket[o.source_id]) { bucket[o.source_id] = o.destination_id; added++; }
  }
  if (added) {
    await prisma.ambCloneJob.update({ where: { id: job.id }, data: { id_map_json: JSON.stringify(idMap) } });
    await audit(job.batch_id, job.id, 'ID_MAP_COMPLETED', { detail: `أُضيف ${added} عنصر ناقص لخريطة الحملة (نسخ قديم قبل الاستئناف) — هيتفعّل مع باقي الحملة.` });
  }
  return idMap;
}

/**
 * Pure. What to do with entities Meta shows as configured-PAUSED on a natively scheduled copy.
 * A copy that finished its native activation (SCHEDULED_NATIVE) had EVERYTHING set ACTIVE by us, so a PAUSED object means a PERSON closed it: that is respected — never re-activated.
 * Only a PARTIAL activation failure (our own incomplete activation: ACTIVATION_FAILED) is repaired.
 *   NONE → nothing paused · REPAIR → re-activate the listed ones · OWNER_CLOSED → the campaign itself is closed: stop watching the copy · RESPECT → only some ad sets / ads were closed: leave them closed
 */
export function pausedEntityVerdict(jobStatus, state) {
  const paused = [state?.campaign, ...(state?.adsets || []), ...(state?.ads || [])].filter((e) => e && String(e.configuredStatus || '').toUpperCase() === 'PAUSED');
  if (!paused.length) return { action: 'NONE', paused };
  if (jobStatus === 'ACTIVATION_FAILED') return { action: 'REPAIR', paused };
  return { action: String(state?.campaign?.configuredStatus || '').toUpperCase() === 'PAUSED' ? 'OWNER_CLOSED' : 'RESPECT', paused };
}
export const OWNER_CLOSED_MSG = 'اتقفلت يدويًا على Meta — النظام مش هيفتحها تاني.';

export async function reconcileNativeScheduledJobs() {
  const settings = await getAmbSettings();
  if (settings.ambExecutionMode === 'ADVISORY') return { checked: 0, skipped: 'ADVISORY' };

  const jobs = await prisma.ambCloneJob.findMany({
    where: {
      OR: [
        { status: 'SCHEDULED_NATIVE' },
        // a throttled live-state read used to be read as «campaign not found» and flip a healthy scheduled copy to ACTIVATION_FAILED — re-check those on Meta (a throttle is now thrown, never read as «gone»)
        { status: 'ACTIVATION_FAILED', destination_campaign_id: { not: null }, error: { startsWith: 'الحملة المجدولة غير موجودة' } },
        // a native activation that failed on a few objects (e.g. Meta's transient «unexpected error») — the copy IS on Meta; the safety net below re-activates what is still PAUSED and re-arms it
        { status: 'ACTIVATION_FAILED', destination_campaign_id: { not: null }, error: { contains: PARTIAL_NATIVE_FAIL } },
      ],
      batch: { status: { notIn: ['CANCELLED'] } },
    },
    take: 50,
    include: { batch: true },
  });
  if (!jobs.length) return { checked: 0 };

  let token;
  try { token = await getDecryptedToken(); } catch { return { checked: 0, skipped: 'NO_TOKEN' }; }

  const now = Date.now();
  let delivering = 0; let rejected = 0; let fixed = 0;
  for (const job of jobs) {
    if (isAccountThrottled(job.destination_ad_account_id)) continue; // this watch only OBSERVES (it never creates anything) — it stays off an ad account Meta is throttling instead of re-reading 50 campaigns every minute
    let idMap = j(job.id_map_json, {}) || {};
    try { idMap = await completeIdMapFromObjects(job, idMap); } catch (err) { logger.warn('AMB native reconcile: id-map completion failed', { jobId: job.id, message: err.message }); }
    let state;
    try {
      state = await getCloneJobLiveState(token, {
        campaignId: job.destination_campaign_id,
        adsetIds: Object.values(idMap.adsets || {}),
        adIds: Object.values(idMap.ads || {}),
      });
    } catch (err) { logger.warn('AMB native reconcile read failed', { jobId: job.id, message: err.message }); continue; }
    if (!state) {
      await prisma.ambCloneJob.update({ where: { id: job.id }, data: { status: 'ACTIVATION_FAILED', error: 'الحملة المجدولة غير موجودة في Meta — ربما حُذفت.' } });
      await audit(job.batch_id, job.id, 'ACTIVATION_FAILED', { detail: 'native schedule: destination campaign not found on Meta.' });
      await recomputeBatchStatus(job.batch_id);
      continue;
    }

    if (job.status === 'ACTIVATION_FAILED' && !String(job.error || '').includes(PARTIAL_NATIVE_FAIL)) { // it IS on Meta — the earlier «not found» was a throttled read
      await prisma.ambCloneJob.update({ where: { id: job.id }, data: { status: 'SCHEDULED_NATIVE', error: null } });
      await audit(job.batch_id, job.id, 'JOB_REARMED', { detail: 'الحملة المجدولة موجودة فعلًا على Meta — حكم «غير موجودة» القديم كان بسبب حد طلبات مؤقت، اتصحّح.' });
      await recomputeBatchStatus(job.batch_id);
    }
    // Meta rejected the ad(s) — surface it, do NOT recreate.
    if (state.reviewStatus === 'REJECTED') {
      const fb = state.rejectedFeedback ? JSON.stringify(state.rejectedFeedback).slice(0, 600) : 'بدون تفاصيل من Meta';
      await prisma.ambCloneJob.update({ where: { id: job.id }, data: { status: 'REJECTED', error: `مرفوضة من Meta: ${fb}` } });
      await audit(job.batch_id, job.id, 'META_REJECTED', { detail: `native schedule: Meta disapproved. ${fb}` });
      await raiseAlert({
        severity: 'WARNING', category: 'EXECUTION',
        title: `إعلان مرفوض من Meta: ${job.source_campaign_name || job.source_campaign_id}`,
        message: `الحملة المجدولة في ${job.destination_account_name || job.destination_ad_account_id} — راجع سبب الرفض في Meta. لن يُعاد إنشاء الإعلان.`,
        dedupeKey: `clone-native-rejected:${job.id}`,
      }).catch(() => {});
      await recomputeBatchStatus(job.batch_id);
      rejected++;
      continue;
    }

    // Safety net ONLY for our own partial activation failure. Something a person closed (campaign / ad set / ad paused on a copy whose activation had completed) is RESPECTED: never flipped back ACTIVE.
    const verdict = pausedEntityVerdict(job.status, state);
    if (verdict.action === 'OWNER_CLOSED') {
      await prisma.ambCloneJob.update({ where: { id: job.id }, data: { status: 'CANCELLED', error: OWNER_CLOSED_MSG } });
      await audit(job.batch_id, job.id, 'OWNER_CLOSED_KEPT', { detail: 'الحملة المجدولة اتقفلت يدويًا على Meta قبل موعدها — سبناها مقفولة ومش هنعيد تفعيلها، وبطلنا نراقبها.' });
      await recomputeBatchStatus(job.batch_id);
      continue;
    }
    if (verdict.action === 'RESPECT' && !(await prisma.ambCloneAudit.findFirst({ where: { job_id: job.id, event: 'OWNER_PAUSE_RESPECTED' }, select: { id: true } }))) {
      await audit(job.batch_id, job.id, 'OWNER_PAUSE_RESPECTED', { detail: `${verdict.paused.length} عنصر (مجموعة/إعلان) اتقفل يدويًا على Meta — سبناه مقفول ومش هنفتحه تاني.` });
    }
    const strays = verdict.action === 'REPAIR' ? verdict.paused : [];
    let repairFailed = 0;
    for (const e of strays) {
      try { await setEntityStatus(token, e.id, 'ACTIVE'); fixed++; }
      catch (err) { repairFailed++; logger.warn('AMB native reconcile re-activate failed', { id: e.id, message: err.message }); }
    }
    if (strays.length) {
      await audit(job.batch_id, job.id, 'SCHEDULE_NATIVE_REPAIR', { detail: `أعدنا تفعيل ${strays.length - repairFailed}/${strays.length} عنصر وجده Meta متوقفًا قبل الموعد.` });
    }
    if (job.status === 'ACTIVATION_FAILED' && !repairFailed) { // the partial native activation is now complete: every object is ACTIVE on Meta with the future start_time → the copy is scheduled again
      await prisma.ambCloneJob.update({ where: { id: job.id }, data: { status: 'SCHEDULED_NATIVE', error: null } });
      await audit(job.batch_id, job.id, 'JOB_REARMED', { detail: 'التفعيل الجزئي اكتمل: كل عناصر الحملة ACTIVE على Meta مع موعد البداية — رجعت «مُجدوَلة».' });
      await recomputeBatchStatus(job.batch_id);
    }

    // Past the start instant and actually delivering (or fully approved) → done.
    const started = job.scheduled_activation_at && new Date(job.scheduled_activation_at).getTime() <= now;
    if (started && (state.deliveryStatus === 'DELIVERING' || state.reviewStatus === 'APPROVED')) {
      await prisma.ambCloneJob.update({ where: { id: job.id }, data: { status: 'ACTIVATED', activated_at: new Date() } });
      await audit(job.batch_id, job.id, 'ACTIVATION', { detail: `بدأ التشغيل عبر جدولة Meta الأصلية (${state.deliveryStatus}).` });
      await recomputeBatchStatus(job.batch_id);
      delivering++;
    }
    // else: before start_time, or still IN_REVIEW at/after it — leave as
    // SCHEDULED_NATIVE; Meta delivers automatically once approved.
  }
  if (delivering || rejected || fixed) logger.info('AMB native schedule reconcile', { delivering, rejected, fixed, checked: jobs.length });
  return { checked: jobs.length, delivering, rejected, fixed };
}

// ---------------------------------------------------------------------------
// Automatic resume of an APPROVED batch that ended with failed copies.
//
// Every clone failure seen so far was a Meta hiccup (transient error, throttle, a shared asset not usable yet) that a plain «resume» fixes — the owner had to notice and press the button.
// The resume is idempotent (the object map re-attempts only PENDING/FAILED objects and never re-creates a CREATED one), so the system now does it itself:
//   · only an APPROVED batch the owner already launched, created in the last 24h, with at least one FAILED job
//   · only once the batch has been quiet for 5 minutes (not mid-run), at most one attempt per 10 minutes, at most 3 attempts per batch
//   · never after the copy's scheduled start has passed (a native start_time in the past would be refused by Meta anyway)
//   · every attempt still goes through the central write guard (Emergency Stop / write lock) inside runBatch
//   · after the last attempt the owner gets an alert instead of silence
// ---------------------------------------------------------------------------
export const AUTO_RESUME_MAX = 3;
const AUTO_RESUME_QUIET_MS = 5 * 60e3;
const AUTO_RESUME_GAP_MS = 10 * 60e3;
export async function autoResumeFailedBatches({ now = new Date() } = {}) {
  const settings = await getAmbSettings();
  if (settings.ambExecutionMode === 'ADVISORY') return { resumed: 0, skipped: 'ADVISORY' };
  const batches = await prisma.ambCloneBatch.findMany({
    where: { status: { in: ['PARTIALLY_FAILED', 'FAILED'] }, approved_at: { not: null }, created_at: { gt: new Date(now.getTime() - 24 * 3600e3) } },
    include: { jobs: true }, take: 20,
  });
  let resumed = 0; let exhausted = 0;
  for (const b of batches) {
    if (running.has(b.batch_id)) continue;
    const failedJobs = b.jobs.filter((jb) => jb.status === 'FAILED' && jb.preflight_status !== 'BLOCKED');
    if (!failedJobs.length) continue;
    if (failedJobs.some((jb) => jb.scheduled_activation_at && new Date(jb.scheduled_activation_at).getTime() <= now.getTime())) continue; // the start already passed
    const last = await prisma.ambCloneAudit.findFirst({ where: { batch_id: b.batch_id }, orderBy: { id: 'desc' } });
    if (last && now.getTime() - new Date(last.created_at).getTime() < AUTO_RESUME_QUIET_MS) continue; // still active / just finished
    const tries = await prisma.ambCloneAudit.findMany({ where: { batch_id: b.batch_id, event: 'AUTO_RESUME' }, orderBy: { id: 'desc' } });
    if (tries.length >= AUTO_RESUME_MAX) {
      if (!tries.some((t) => t.detail && t.detail.startsWith('EXHAUSTED'))) {
        await audit(b.batch_id, null, 'AUTO_RESUME', { detail: `EXHAUSTED: ${AUTO_RESUME_MAX} محاولات استئناف تلقائي ما كمّلتش ${failedJobs.length} حملة.` });
        await raiseAlert({ severity: 'WARNING', category: 'EXECUTION', title: 'استنساخ فشل بعد محاولات استئناف تلقائية', message: `${failedJobs.length} حملة في دفعة الاستنساخ فضلت فاشلة بعد ${AUTO_RESUME_MAX} محاولات تلقائية — راجع سبب الفشل في سجل الدفعة.`, dedupeKey: `clone-auto-resume-exhausted:${b.batch_id}` }).catch(() => {});
        exhausted++;
      }
      continue;
    }
    if (tries[0] && now.getTime() - new Date(tries[0].created_at).getTime() < AUTO_RESUME_GAP_MS) continue;
    await audit(b.batch_id, null, 'AUTO_RESUME', { detail: `محاولة استئناف تلقائي ${tries.length + 1}/${AUTO_RESUME_MAX} لـ ${failedJobs.length} حملة فاشلة (الخطأ غالبًا مؤقت من Meta).` });
    await rearmStuckActivations(b.batch_id).catch(() => {});
    kickRun(b.batch_id);
    resumed++;
  }
  if (resumed || exhausted) logger.info('AMB clone auto-resume', { resumed, exhausted });
  return { resumed, exhausted, checked: batches.length };
}

// ---------------------------------------------------------------------------
// Orphaned batches. A batch the owner approved that is still APPROVED / CLONING but has NO in-flight worker (the worker lives in this process — a deploy / restart
// kills it) would sit there forever: nothing re-starts it, the owner sees «CLONING» for an hour. The resume is idempotent (a CREATED object is never re-created),
// so the system re-kicks it itself — only once it has been quiet for 5 minutes, at most once per 10 minutes and 5 times per batch, never after the scheduled start
// has passed, and always through the central write guard inside runBatch.
// ---------------------------------------------------------------------------
export const ORPHAN_QUIET_MS = 5 * 60e3;
export const ORPHAN_GAP_MS = 10 * 60e3;
export const ORPHAN_MAX = 5;
/** Pure: which of these batches are orphans to re-kick right now. batches: [{ batch_id, status, jobs:[{status, scheduled_activation_at}] }]; lastAuditAt / tries are Maps keyed by batch_id. */
export function selectOrphanedBatches({ batches, runningIds, lastAuditAt, tries, now = new Date() }) {
  const out = [];
  for (const b of batches) {
    if (!['APPROVED', 'CLONING'].includes(b.status)) continue;
    if (runningIds.has(b.batch_id)) continue; // a live worker owns it
    const open = (b.jobs || []).filter((jb) => ['PENDING', 'CLONING'].includes(jb.status));
    if (!open.length) continue;
    if (open.some((jb) => jb.scheduled_activation_at && new Date(jb.scheduled_activation_at).getTime() <= now.getTime())) continue;
    const last = lastAuditAt.get(b.batch_id);
    if (last && now.getTime() - new Date(last).getTime() < ORPHAN_QUIET_MS) continue;
    const t = tries.get(b.batch_id) || [];
    if (t.length >= ORPHAN_MAX) continue;
    if (t[0] && now.getTime() - new Date(t[0]).getTime() < ORPHAN_GAP_MS) continue;
    out.push(b.batch_id);
  }
  return out;
}
export async function recoverOrphanedBatches({ now = new Date() } = {}) {
  const settings = await getAmbSettings();
  if (settings.ambExecutionMode === 'ADVISORY') return { recovered: 0, skipped: 'ADVISORY' };
  const batches = await prisma.ambCloneBatch.findMany({
    where: { status: { in: ['APPROVED', 'CLONING'] }, approved_at: { not: null }, created_at: { gt: new Date(now.getTime() - 24 * 3600e3) } },
    include: { jobs: true }, take: 20,
  });
  const lastAuditAt = new Map(); const tries = new Map();
  for (const b of batches) {
    const last = await prisma.ambCloneAudit.findFirst({ where: { batch_id: b.batch_id }, orderBy: { id: 'desc' } });
    if (last) lastAuditAt.set(b.batch_id, last.created_at);
    const t = await prisma.ambCloneAudit.findMany({ where: { batch_id: b.batch_id, event: 'ORPHAN_RECOVER' }, orderBy: { id: 'desc' } });
    tries.set(b.batch_id, t.map((x) => x.created_at));
  }
  const ids = selectOrphanedBatches({ batches, runningIds: running, lastAuditAt, tries, now });
  for (const id of ids) {
    await audit(id, null, 'ORPHAN_RECOVER', { detail: 'الدفعة كانت واقفة من غير worker شغال (غالبًا بعد restart للسيرفر) — اتعاد تشغيلها تلقائيًا من غير ما يتكرر أي حاجة اتعملت.' });
    kickRun(id);
  }
  if (ids.length) logger.info('AMB clone orphan recovery', { recovered: ids.length });
  return { recovered: ids.length, checked: batches.length };
}

/** On-demand live Meta review + delivery picture for one cloned job — powers
 *  the "حالة مراجعة Meta" panel. Read-only. */
export async function getCloneJobMetaStatus(jobId) {
  const job = await prisma.ambCloneJob.findUnique({ where: { id: Number(jobId) } });
  if (!job) { const e = new Error('المهمة غير موجودة.'); e.status = 404; throw e; }
  const idMap = j(job.id_map_json, {}) || {};
  const { token } = await requireConnectedToken();
  let state = null; let throttled = false;
  try {
    state = await getCloneJobLiveState(token, {
      campaignId: job.destination_campaign_id,
      adsetIds: Object.values(idMap.adsets || {}),
      adIds: Object.values(idMap.ads || {}),
    });
  } catch (e) { if (!isMetaThrottle(e)) throw e; throttled = true; }
  return {
    throttled,
    jobId: job.id,
    jobStatus: job.status,
    destinationCampaignId: job.destination_campaign_id,
    scheduledActivationAt: isoOrNull(job.scheduled_activation_at),
    live: state,
  };
}

// ---------------------------------------------------------------------------
// Serialization for the API
// ---------------------------------------------------------------------------
async function audit(batchId, jobId, event, { level, source_id, destination_id, detail, data, actorId } = {}) {
  try {
    await prisma.ambCloneAudit.create({
      data: { batch_id: batchId, job_id: jobId || null, event, level: level || null, source_id: source_id ? String(source_id) : null, destination_id: destination_id ? String(destination_id) : null, detail: detail ? String(detail).slice(0, 900) : null, data_json: data ? JSON.stringify(data).slice(0, 4000) : null, actor_id: actorId || null },
    });
  } catch (e) { logger.warn('AMB clone audit write failed', { message: e.message }); }
}

export async function listBatches({ limit = 25 } = {}) {
  const rows = await prisma.ambCloneBatch.findMany({
    orderBy: { created_at: 'desc' }, take: Math.min(limit, 100),
    include: { _count: { select: { jobs: true } }, jobs: { select: { status: true, preflight_status: true } } },
  });
  return rows.map((b) => ({
    batchId: b.batch_id,
    sourceAccountId: b.source_ad_account_id,
    sourceAccountName: b.source_ad_account_name,
    destinationCount: (j(b.destination_account_ids_json, []) || []).length,
    campaignCount: (j(b.campaign_ids_json, []) || []).length,
    totalCopies: b.total_copies,
    scheduleLocalTime: b.schedule_local_time,
    status: b.status,
    jobs: summarizeJobs(b.jobs),
    createdAt: b.created_at,
    approvedAt: b.approved_at,
  }));
}

function summarizeJobs(jobs) {
  const s = { total: jobs.length, blocked: 0, pending: 0, cloning: 0, clonedPaused: 0, scheduledNative: 0, activated: 0, rejected: 0, failed: 0, cancelled: 0, cannotCopy: 0, needsDecision: 0, needsInput: 0 };
  for (const jb of jobs) {
    if (jb.preflight_status === 'BLOCKED' || jb.status === 'PREFLIGHT_BLOCKED') s.blocked++;
    else if (jb.status === 'CANNOT_COPY') s.cannotCopy++;
    else if (jb.status === 'NEEDS_DECISION') s.needsDecision++;
    else if (jb.status === 'NEEDS_INPUT') s.needsInput++;
    else if (jb.status === 'PENDING') s.pending++;
    else if (jb.status === 'CLONING') s.cloning++;
    else if (jb.status === 'CLONED_PAUSED' || jb.status === 'ACTIVATION_PENDING') s.clonedPaused++;
    else if (jb.status === 'SCHEDULED_NATIVE') s.scheduledNative++;
    else if (jb.status === 'ACTIVATED') s.activated++;
    else if (jb.status === 'REJECTED') s.rejected++;
    else if (jb.status === 'FAILED' || jb.status === 'ACTIVATION_FAILED') s.failed++;
    else if (jb.status === 'CANCELLED') s.cancelled++;
  }
  return s;
}

export async function getBatch(batchId) {
  const b = await prisma.ambCloneBatch.findUnique({
    where: { batch_id: batchId },
    include: {
      jobs: { orderBy: { id: 'asc' }, include: { objects: { orderBy: { id: 'asc' } } } },
      audits: { orderBy: { id: 'desc' }, take: 200 },
      created_by: { select: { name: true } },
      approved_by: { select: { name: true } },
    },
  });
  if (!b) { const e = new Error('الدفعة مش موجودة.'); e.status = 404; throw e; }
  return {
    batchId: b.batch_id,
    status: b.status,
    source: { id: b.source_ad_account_id, name: b.source_ad_account_name },
    destinationAccountIds: j(b.destination_account_ids_json, []),
    campaignIds: j(b.campaign_ids_json, []),
    scheduleLocalTime: b.schedule_local_time,
    executionMode: (j(b.identity_map_json, {}) || {}).executionMode || null,   // 'RUN_NOW' | 'SCHEDULE' | null
    startAtCairo: (j(b.identity_map_json, {}) || {}).startAtCairo || null,     // Cairo-local "YYYY-MM-DDTHH:MM"
    autoActivate: (j(b.identity_map_json, {}) || {}).autoActivate === true,
    nativeSchedule: (j(b.identity_map_json, {}) || {}).nativeSchedule === true, // Meta-native scheduling (review now, deliver at start, zero spend before)
    destinationPageId: b.destination_page_id || null,
    destinationInstagramId: b.destination_instagram_id || null,
    identityMap: j(b.identity_map_json, null),
    pixelMap: j(b.pixel_map_json, null),
    recreateBoosted: b.recreate_boosted,
    totalCopies: b.total_copies,
    sourceUnchanged: true,
    preflight: j(b.preflight_json, []),
    error: b.error,
    createdBy: b.created_by?.name || null,
    approvedBy: b.approved_by?.name || null,
    createdAt: b.created_at,
    approvedAt: b.approved_at,
    jobsSummary: summarizeJobs(b.jobs),
    jobs: b.jobs.map((jb) => ({
      id: jb.id,
      destinationAccountId: jb.destination_ad_account_id,
      destinationAccountName: jb.destination_account_name,
      destinationTimezone: jb.destination_timezone,
      sourceCampaignId: jb.source_campaign_id,
      sourceCampaignName: jb.source_campaign_name,
      destinationCampaignId: jb.destination_campaign_id,
      status: jb.status,
      preflightStatus: jb.preflight_status,
      preflightChecks: (j(jb.preflight_json, {}) || {}).checks || [],
      scheduledActivationAt: isoOrNull(jb.scheduled_activation_at),
      activatedAt: isoOrNull(jb.activated_at),
      attempts: jb.attempts,
      error: jb.error,
      copiesCreated: j(jb.copies_created_json, null),
      idMap: j(jb.id_map_json, null),
      objects: jb.objects.map((o) => ({ level: o.level, sourceId: o.source_id, sourceName: o.source_name, destinationId: o.destination_id, status: o.status, error: o.error })),
    })),
    audit: b.audits.map((a) => ({ at: a.created_at, event: a.event, level: a.level, sourceId: a.source_id, destinationId: a.destination_id, detail: a.detail })),
  };
}
