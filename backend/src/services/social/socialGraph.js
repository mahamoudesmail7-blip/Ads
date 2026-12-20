// socialGraph.js — the ONLY door the AI Social Media module uses to talk to Meta's Graph API.
// Why a separate client: (1) it never shares the ads client's token or its per-ad-account throttle bookkeeping,
// (2) it is deliberately gentle — one call at a time, a minimum gap between calls, a hard per-run call budget, and a
// cool-down the moment Meta reports app/page-level pressure (error 4 / 17 / 32 / 613 / 80001-80014, or an
// x-app-usage / x-page-usage reading above 70 %), so Page work can never eat the quota the ads, the scale and the sync need,
// (3) tokens travel in the Authorization header (the one exception is debug_token's input_token, which Meta only accepts as a query parameter), and nothing here logs a URL or a token.
// Reads only until the publishing phase exists: this file has `sgGet` (read) and `sgOAuthGet` (code exchange). No write helper yet.
const GRAPH_VERSION = process.env.META_SOCIAL_GRAPH_VERSION || 'v21.0';
const MOCK_URL = process.env.META_GRAPH_MOCK === '1' && /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(process.env.META_GRAPH_MOCK_URL || '') ? process.env.META_GRAPH_MOCK_URL : null; // tests only (loopback)
const BASE = MOCK_URL ? `${MOCK_URL}/${GRAPH_VERSION}` : `https://graph.facebook.com/${GRAPH_VERSION}`;

export const THROTTLE_CODES = new Set([4, 17, 32, 613]);
export const isThrottleCode = (c) => THROTTLE_CODES.has(Number(c)) || (Number(c) >= 80000 && Number(c) <= 80014);
export const USAGE_LIMIT_PCT = 70;
export const COOLDOWN_MS = { usage: 10 * 60_000, error: 15 * 60_000 };
export const DEFAULTS = { minGapMs: Number(process.env.SOCIAL_GRAPH_MIN_GAP_MS ?? 350), callBudget: 150 };

const st = { cooldownUntil: 0, kind: null, bypass: 0, reason: null, lastAt: 0, calls: 0, lastUsage: null, chain: Promise.resolve() };

export class SocialGraphError extends Error {
  constructor(message, { code = null, subcode = null, type = null, fbtraceId = null, status = 0, throttled = false, cooldownUntil = 0 } = {}) {
    super(message);
    this.name = 'SocialGraphError'; this.graphCode = code; this.graphSubcode = subcode; this.graphType = type; this.fbtraceId = fbtraceId; this.status = status; this.throttled = throttled; this.cooldownUntil = cooldownUntil;
  }
}

/** Pure: highest % among the usage headers Meta sent (x-app-usage / x-page-usage; each {call_count,total_cputime,total_time}). */
export function usagePct(...headerValues) {
  let max = 0;
  for (const v of headerValues) {
    if (!v) continue;
    try {
      const o = JSON.parse(v);
      for (const x of Array.isArray(o) ? o : [o]) for (const k of ['call_count', 'total_cputime', 'total_time']) max = Math.max(max, Number(x?.[k]) || 0);
    } catch { /* header is optional */ }
  }
  return max;
}

export function throttleState(now = Date.now()) {
  return { coolingDown: st.cooldownUntil > now, cooldownUntil: st.cooldownUntil > now ? new Date(st.cooldownUntil).toISOString() : null, reason: st.cooldownUntil > now ? st.reason : null, lastUsagePct: st.lastUsage, calls: st.calls };
}
export function startRun() { st.calls = 0; } // each user-triggered job gets its own call budget
export function _resetForTests() { st.cooldownUntil = 0; st.kind = null; st.bypass = 0; st.reason = null; st.lastAt = 0; st.calls = 0; st.lastUsage = null; st.chain = Promise.resolve(); }
export const _baseForTests = BASE;

function cool(ms, reason, kind = 'error') { const until = Date.now() + ms; if (until >= st.cooldownUntil || st.cooldownUntil <= Date.now()) { st.kind = kind; st.reason = reason; } st.cooldownUntil = Math.max(st.cooldownUntil, until); }
/** The one-time connect (≈5 calls) must not be blocked by a high APP-usage cool-down (that usage is mostly the ads work, and the connect cannot be retried — the OAuth code is single-use). A real Meta throttle (error codes 4/17/32/613/80000+) still blocks it. */
export async function duringConnect(fn) { st.bypass += 1; try { return await fn(); } finally { st.bypass -= 1; } }

async function guarded(fn, { minGapMs = DEFAULTS.minGapMs, callBudget = DEFAULTS.callBudget } = {}) {
  const run = st.chain.then(async () => {
    if (st.cooldownUntil > Date.now() && !(st.bypass > 0 && st.kind === 'usage')) throw new SocialGraphError(`ميتا طلبت نهدّى شوية (${st.reason}) — هنكمّل بعد ${Math.ceil((st.cooldownUntil - Date.now()) / 60000)} دقيقة. الإعلانات مش متأثرة.`, { throttled: true, cooldownUntil: st.cooldownUntil });
    if (st.calls >= callBudget) throw new SocialGraphError('وصلنا لحد الطلبات المسموح في الفحص الواحد — كمّل فحص تاني بعد شوية.', { throttled: true });
    const wait = st.lastAt + minGapMs - Date.now(); if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    st.calls += 1; st.lastAt = Date.now();
    return fn();
  });
  st.chain = run.catch(() => {});
  return run;
}

async function parse(res, label) {
  const usage = usagePct(res.headers?.get?.('x-app-usage'), res.headers?.get?.('x-page-usage'));
  st.lastUsage = usage;
  if (usage >= USAGE_LIMIT_PCT) cool(COOLDOWN_MS.usage, `استهلاك التطبيق ${Math.round(usage)}%`, 'usage');
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.error) {
    const e = data?.error || {};
    const throttled = isThrottleCode(e.code);
    if (throttled) cool(COOLDOWN_MS.error, `حد الطلبات من ميتا (كود ${e.code})`);
    throw new SocialGraphError(e.message || `Meta ${label} failed (${res.status})`, { code: e.code ?? null, subcode: e.error_subcode ?? null, type: e.type ?? null, fbtraceId: e.fbtrace_id ?? null, status: res.status, throttled, cooldownUntil: throttled ? st.cooldownUntil : 0 });
  }
  return data;
}

/** READ: GET {path} with `token` in the Authorization header. Throws SocialGraphError (with .throttled) and honours the cool-down + call budget. */
export function sgGet(path, params = {}, token, opts) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  return guarded(async () => {
    let res;
    try { res = await fetch(url, { method: 'GET', headers: token ? { Authorization: `Bearer ${token}` } : {} }); }
    catch (e) { throw new SocialGraphError(`تعذّر الوصول لميتا: ${e?.cause?.code || e.message}`, {}); }
    return parse(res, path);
  }, opts);
}

/** OAuth code exchange (GET /oauth/access_token). The query holds client_secret + code, so this must never be logged. */
export function sgOAuthGet(params) {
  const url = new URL(`${BASE}/oauth/access_token`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  return guarded(async () => {
    let res;
    try { res = await fetch(url, { method: 'GET' }); }
    catch (e) { throw new SocialGraphError(`تعذّر الوصول لميتا: ${e?.cause?.code || e.message}`, {}); }
    return parse(res, 'oauth');
  }, { minGapMs: 0, callBudget: 1e9 });
}

// ---------------------------------------------------------------- WRITES (publishing). Closed by default: two gates, both explicit.
//   1) SOCIAL_LIVE_PUBLISH=1 in the server environment (never set in tests/local preview except against a loopback mock), and
//   2) the caller (socialPublisher) only gets here when the owner switched the mode to LIVE.
// Official Page endpoints only (feed / photos / videos / photo_stories / video_stories / video_reels). Nothing here is ever called in SIMULATION.
export const liveAllowed = () => process.env.SOCIAL_LIVE_PUBLISH === '1';
function assertLive() { if (!liveAllowed()) throw new SocialGraphError('النشر الحقيقي مقفول على السيرفر (SOCIAL_LIVE_PUBLISH).', { code: 'LOCKED' }); }
const UPLOAD_HOST = /^https:\/\/rupload\.facebook\.com\//;

/** POST (form-encoded) to a Graph edge with a Page Access Token in the Authorization header. */
export function sgPost(path, body = {}, token, opts) {
  assertLive();
  const url = new URL(BASE + path); const form = new URLSearchParams();
  for (const [k, v] of Object.entries(body)) if (v !== undefined && v !== null) form.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  return guarded(async () => {
    let res;
    try { res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded' }, body: form }); }
    catch (e) { throw new SocialGraphError(`تعذّر الوصول لميتا: ${e?.cause?.code || e.message}`, {}); }
    return parse(res, path);
  }, opts);
}

/** Hosted-file upload for Reels / video Stories: tells Meta's upload host to fetch our https media URL (file_url header). */
export function sgUpload(uploadUrl, fileUrl, token, opts) {
  assertLive();
  const ok = UPLOAD_HOST.test(String(uploadUrl)) || (MOCK_URL && String(uploadUrl).startsWith(MOCK_URL));
  if (!ok) throw new SocialGraphError('عنوان الرفع مش من ميتا — اتلغى.', { code: 'BAD_UPLOAD_HOST' });
  return guarded(async () => {
    let res;
    try { res = await fetch(uploadUrl, { method: 'POST', headers: { Authorization: `OAuth ${token}`, file_url: fileUrl } }); }
    catch (e) { throw new SocialGraphError(`تعذّر الوصول لميتا: ${e?.cause?.code || e.message}`, {}); }
    return parse(res, 'upload');
  }, opts);
}
