// socialAuth.js — AI Social Media: the OWN Facebook connection used only to publish on Pages.
//
// Independent of the Meta Ads connection on purpose:
//   • its own Facebook Login for Business configuration («Page Publishing», META_SOCIAL_CONFIG_ID, default below),
//   • its own callback (/api/social/callback) and its own single-use `state`,
//   • its own storage: ONE settings row `social-publishing` (never the meta_connections table the ads use),
//   • its own encryption (socialCrypto — HKDF-derived key, `sp1:` ciphertext the ads code cannot open),
//   • it never reads, writes, refreshes, revokes or replaces the ads token, and never calls an ads endpoint.
// READ-ONLY toward Meta in this phase: OAuth code exchange, debug_token, and GETs of Page info / edges. Nothing is published.
import crypto from 'node:crypto';
import { prisma } from '../../prisma.js';
import { encryptSocial, decryptSocial, last4 } from './socialCrypto.js';
import { sgGet, sgOAuthGet, startRun, throttleState, SocialGraphError, duringConnect } from './socialGraph.js';
import { usageReadings } from '../metaUsage.js';

const ROW = 'social-publishing';
export const DEFAULT_CONFIG_ID = '1482368757316564'; // «Page Publishing» in the Meta app "Ads" (created by the owner; Login for Business, system-user token, Pages)
export const DIALOG_VERSION = process.env.META_SOCIAL_GRAPH_VERSION || 'v21.0';
export const REQUIRED_SCOPES = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'];
export const STATE_TTL_MS = 10 * 60_000;
const PAGE_ID_CHUNK = 25;
const clean = (v) => { let s = String(v ?? '').trim(); if (s.length >= 2 && /^["']/.test(s) && s[0] === s[s.length - 1]) s = s.slice(1, -1).trim(); return s; };
const parse = (s) => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
const bad = (message, status = 400, extra = {}) => Object.assign(new Error(message), { status, ...extra });

// ---- storage: one settings row, every read-modify-write serialised so two callbacks / checks can never interleave
let chain = Promise.resolve();
const locked = (fn) => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };
async function readRow() { const row = await prisma.settings.findUnique({ where: { id: ROW } }); const d = row ? parse(row.data) : {}; return { connection: d.connection || null, pages: d.pages || {}, states: d.states || [], last: d.last || null, lastCheck: d.lastCheck || null }; }
async function writeRow(d) { const data = JSON.stringify(d); await prisma.settings.upsert({ where: { id: ROW }, create: { id: ROW, data }, update: { data } }); }
const mutate = (fn) => locked(async () => { const d = await readRow(); const r = await fn(d); await writeRow(d); return r; });
export const _readForTests = readRow;

// ---- configuration (env / defaults). Secrets are read here, used for one call, never returned.
export function getConfigId() { return clean(process.env.META_SOCIAL_CONFIG_ID) || DEFAULT_CONFIG_ID; }
function appCreds() {
  const appId = clean(process.env.META_APP_ID); const secret = clean(process.env.META_APP_SECRET);
  if (!appId || !secret) throw bad('META_APP_ID / META_APP_SECRET مش متظبطين في الـ .env.', 500);
  return { appId, secret };
}
/** Redirect URI Meta must have in «Valid OAuth Redirect URIs»: explicit env → BACKEND_URL → (loopback only) the request's own host. */
export function redirectUriFor(req) {
  const explicit = clean(process.env.META_SOCIAL_REDIRECT_URI);
  if (explicit) return explicit;
  const backend = clean(process.env.BACKEND_URL);
  if (backend) return `${backend.replace(/\/+$/, '')}/api/social/callback`;
  const rail = clean(process.env.RAILWAY_PUBLIC_DOMAIN);
  if (rail) return `https://${rail}/api/social/callback`;
  const host = String(req?.headers?.host || '');
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return `http://${host}/api/social/callback`;
  throw bad('مش قادر أحدد عنوان الرجوع (Redirect URI) — اضبط META_SOCIAL_REDIRECT_URI أو BACKEND_URL.', 500);
}

// ---- step 1: the Facebook dialog URL
/** Pure. `override_default_response_type` is what makes a system-user-token configuration answer with a `code` we can exchange on the server. */
/** mode 'config' (default): Facebook Login for Business with the «Page Publishing» configuration. mode 'user': classic Facebook Login — a normal User access token with the three Page scopes (official alternative; the Page tokens come from /me/accounts). */
export function buildDialogUrl({ appId, configId, redirectUri, state, rerequest = false, mode = 'config' }) {
  const url = new URL(`https://www.facebook.com/${DIALOG_VERSION}/dialog/oauth`);
  url.searchParams.set('client_id', appId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  if (mode === 'user') url.searchParams.set('scope', REQUIRED_SCOPES.join(','));
  else { url.searchParams.set('override_default_response_type', 'true'); url.searchParams.set('config_id', configId); }
  url.searchParams.set('state', state);
  if (rerequest) url.searchParams.set('auth_type', 'rerequest');
  return url.toString();
}

export async function startConnect({ userId, redirectUri, rerequest = false, mode = 'config' }) {
  const { appId } = appCreds();
  const state = crypto.randomBytes(24).toString('hex');
  await mutate((d) => { const now = Date.now(); d.states = (d.states || []).filter((s) => s.exp > now).slice(-9); d.states.push({ state, userId, exp: now + STATE_TTL_MS }); });
  return { state, url: buildDialogUrl({ appId, configId: getConfigId(), redirectUri, state, rerequest, mode: mode === 'user' ? 'user' : 'config' }) };
}

// ---- step 2: the callback
async function consumeState({ state, cookieState, userId }) {
  if (!state || !cookieState || state !== cookieState) throw bad('طلب الربط غير صالح أو انتهى — جرّب تاني.');
  const ok = await mutate((d) => {
    const i = (d.states || []).findIndex((s) => s.state === state && s.exp > Date.now() && s.userId === userId);
    if (i < 0) return false; d.states.splice(i, 1); return true; // single use
  });
  if (!ok) throw bad('طلب الربط غير صالح أو انتهى — جرّب تاني.');
}

/** debug_token with the APP token (never the user's) -> {type, isValid, expiresAt|null, scopes[], granular{scope:[ids]}, userId, appId}. */
export async function inspectToken(token) {
  const { appId, secret } = appCreds();
  const r = await sgGet('/debug_token', { input_token: token }, `${appId}|${secret}`); // the APP token goes in the header, never in the URL
  const d = r?.data || {};
  const granular = {};
  for (const g of d.granular_scopes || []) granular[g.scope] = Array.isArray(g.target_ids) ? g.target_ids.map(String) : [];
  const expSec = Number(d.expires_at) || 0;
  return { type: d.type || null, isValid: d.is_valid !== false, expiresAt: expSec > 0 ? new Date(expSec * 1000).toISOString() : null, scopes: d.scopes || [], granular, userId: d.user_id ? String(d.user_id) : null, appId: d.app_id ? String(d.app_id) : null, dataAccessExpiresAt: Number(d.data_access_expires_at) > 0 ? new Date(Number(d.data_access_expires_at) * 1000).toISOString() : null };
}

/** Pure: Graph page object -> what we keep. The page token is encrypted here and nowhere else. */
export function shapePage(p, prev = {}) {
  const tasks = Array.isArray(p.tasks) ? p.tasks.map(String) : prev.tasks || null;
  return {
    id: String(p.id), name: p.name || prev.name || String(p.id), category: p.category || prev.category || null,
    tokenEnc: p.access_token ? encryptSocial(p.access_token) : prev.tokenEnc || null, tokenLast4: p.access_token ? last4(p.access_token) : prev.tokenLast4 || '',
    tasks, canPost: typeof p.can_post === 'boolean' ? p.can_post : prev.canPost ?? null,
    isPublished: typeof p.is_published === 'boolean' ? p.is_published : prev.isPublished ?? null,
    igId: p.instagram_business_account?.id ? String(p.instagram_business_account.id) : prev.igId || null, igUsername: p.instagram_business_account?.username || prev.igUsername || null,
    fetchError: null, check: prev.check || null,
  };
}

const PAGE_FIELDS = 'id,name,category,tasks,can_post,is_published,access_token,instagram_business_account{id,username}';
/**
 * Reads every reachable Page (name, tasks, can_post, Page Access Token) with /me/accounts — ONE call per 100 Pages (the old `ids=` batch is deprecated by Meta from v26).
 * Pages the grant names (Login for Business) but /me/accounts does not list get one read each (rare). A Meta limit stops the run and hands back what was read (e.partial).
 */
export async function discoverPages(token, info, prevPages = {}) {
  const want = new Set(); for (const sc of REQUIRED_SCOPES) for (const id of info.granular?.[sc] || []) want.add(String(id));
  const pages = {}; let listed = true;
  try {
    let after = null;
    for (let i = 0; i < 6; i += 1) {
      const r = await sgGet('/me/accounts', { fields: PAGE_FIELDS, limit: 100, ...(after ? { after } : {}) }, token);
      for (const p of r?.data || []) { const id = String(p.id); if (!want.size || want.has(id)) pages[id] = shapePage(p, prevPages[id]); }
      after = r?.paging?.cursors?.after; if (!r?.paging?.next || !after) break;
    }
  } catch (err) { if (err.throttled) { err.partial = pages; throw err; } if (!want.size) throw err; listed = false; }
  for (const id of [...want].filter((x) => !pages[x]).slice(0, 40)) { // granted but not listed (e.g. a system-user token)
    try { const r = await sgGet(`/${id}`, { fields: PAGE_FIELDS }, token); pages[id] = shapePage(r, prevPages[id]); }
    catch (err) { if (err.throttled) { err.partial = pages; throw err; } pages[id] = { ...shapePage({ id }, prevPages[id]), fetchError: listed ? 'الصفحة مش راجعة من ميتا (مفيش صلاحية عليها).' : err.message }; }
  }
  return pages;
}

/**
 * Step 1 — the ONLY part exempt from the app-usage cool-down (≈3 OAuth calls: code exchange, token inspect, long-lived exchange; the code is single-use, so a
 * deferred connect could never be retried). The new token is validated and saved ENCRYPTED right away; the Page list is fetched afterwards under the normal rules.
 */
async function connectCore({ code, state, cookieState, userId, redirectUri }) {
  await consumeState({ state, cookieState, userId });
  if (!code) throw bad('ميتا مرجّعتش كود الربط.');
  const { appId, secret } = appCreds();
  startRun();
  const ex = await sgOAuthGet({ client_id: appId, client_secret: secret, redirect_uri: redirectUri, code });
  let token = ex.access_token; if (!token) throw bad('ميتا مرجّعتش توكن.', 502);
  let info = await inspectToken(token);
  if (!info.isValid) throw bad('ميتا قالت إن التوكن غير صالح.', 502);
  if (info.expiresAt) { // a finite token (user-style) can be extended; a system-user token never expires and needs no exchange
    try { const lt = await sgOAuthGet({ grant_type: 'fb_exchange_token', client_id: appId, client_secret: secret, fb_exchange_token: token }); if (lt.access_token) { token = lt.access_token; info = await inspectToken(token); } } catch { /* keep the short-lived token */ }
  }
  const missing = REQUIRED_SCOPES.filter((x) => !info.scopes.includes(x));
  const connection = { status: 'CONNECTED', connectedAt: new Date().toISOString(), connectedById: userId, tokenEnc: encryptSocial(token), tokenLast4: last4(token), tokenType: info.type, expiresAt: info.expiresAt, dataAccessExpiresAt: info.dataAccessExpiresAt, scopes: info.scopes, granted: info.granular, metaId: info.userId || null, metaName: null, configId: getConfigId(), pagesPending: true, pagesTries: 0, pagesNextTryAt: null };
  await mutate((d) => { d.connection = connection; d.last = { ok: true, at: connection.connectedAt, pages: Object.keys(d.pages || {}).length, missingScopes: missing, pending: true }; });
  return { missing };
}

let refreshing = false;
const RETRY_EVERY_MS = 15 * 60_000; const MAX_AUTO_TRIES = 6;
/** True when the saved connection is still waiting for its Page list and the next (gentle, ≤ 1 per 15 min, ≤ 6 in total) automatic try is due. */
export async function pagesRetryDue(now = Date.now()) {
  const c = (await readRow()).connection; if (c?.status !== 'CONNECTED' || !c.pagesPending) return false;
  return (c.pagesTries || 0) < MAX_AUTO_TRIES && (!c.pagesNextTryAt || Date.parse(c.pagesNextTryAt) <= now);
}
/**
 * Step 2 — read the Pages with the SAVED token under the normal guards: ads-quota guard, cool-down (usage or a real Meta limit), call budget.
 * When Meta / the app is under pressure the read is DEFERRED (never failed, never hammered): the connection stays saved and pending.
 */
export async function refreshPages({ auto = false, now = Date.now() } = {}) {
  const d0 = await readRow(); const c = d0.connection;
  if (c?.status !== 'CONNECTED') throw bad('مفيش ربط للنشر دلوقتي — اربط صفحات الفيسبوك الأول.');
  const defer = async (why, partial = null) => {
    await mutate((d) => {
      if (!d.connection) return; if (partial) d.pages = { ...d.pages, ...partial };
      d.connection.pagesPending = true; d.connection.pagesTries = (d.connection.pagesTries || 0) + (auto ? 1 : 0); d.connection.pagesNextTryAt = new Date(Date.now() + RETRY_EVERY_MS).toISOString();
      d.last = { ok: true, at: new Date().toISOString(), pages: Object.keys(d.pages || {}).length, missingScopes: REQUIRED_SCOPES.filter((x) => !(d.connection.scopes || []).includes(x)), pending: true, message: String(why).slice(0, 200) };
    });
    return { pending: true, pages: Object.keys((await readRow()).pages).length, reason: why };
  };
  if (refreshing) return { pending: true, pages: Object.keys(d0.pages).length, reason: 'جلب الصفحات شغّال دلوقتي.' };
  if (adsQuotaHot()) return defer('حصة الإعلانات عالية — جلب الصفحات اتأجّل عشان الإعلانات.');
  const th = throttleState(now); if (th.coolingDown) return defer(`ميتا طلبت نهدّى (${th.reason}) — جلب الصفحات اتأجّل.`);
  refreshing = true; startRun();
  try {
    const token = decryptSocial(c.tokenEnc);
    const pages = await discoverPages(token, { granular: c.granted || {}, scopes: c.scopes || [] }, d0.pages);
    let me = null; try { me = await sgGet('/me', { fields: 'id,name' }, token); } catch { /* a system user may not expose /me */ }
    await mutate((d) => {
      d.pages = pages; if (d.connection) { d.connection.pagesPending = false; d.connection.pagesTries = 0; d.connection.pagesNextTryAt = null; if (me?.id) d.connection.metaId = me.id; if (me?.name) d.connection.metaName = me.name; }
      d.last = { ok: true, at: new Date().toISOString(), pages: Object.keys(pages).length, missingScopes: REQUIRED_SCOPES.filter((x) => !(d.connection?.scopes || []).includes(x)) };
    });
    return { pending: false, pages: Object.keys(pages).length };
  } catch (e) {
    if (e.throttled) return defer(e.message, e.partial || null); // honour Meta's limit: stop, keep what we have, try later
    await recordFailure(e.message); throw e;
  } finally { refreshing = false; }
}

export async function completeConnect(args) {
  const core = await duringConnect(() => connectCore(args)); // token saved (encrypted) — OAuth calls only
  let r = { pending: true, pages: 0 };
  try { r = await refreshPages({ auto: false }); } catch { /* recorded in «last» */ }
  return { pages: r.pages ?? 0, missingScopes: core.missing, pending: !!r.pending };
}

export async function recordFailure(message) { await mutate((d) => { d.last = { ok: false, at: new Date().toISOString(), message: String(message).slice(0, 300) }; }); }

// ---- what each Page can do (pure; the honest part: «READY_UNTESTED» never means «verified»)
export const FUNCTIONS = ['post', 'photo', 'video', 'story', 'reel'];
export function capabilities({ scopes = [], page }) {
  const missing = REQUIRED_SCOPES.filter((s) => !scopes.includes(s));
  const roleKnown = Array.isArray(page.tasks) || typeof page.canPost === 'boolean';
  const hasRole = Array.isArray(page.tasks) ? page.tasks.includes('CREATE_CONTENT') || page.canPost === true : page.canPost === true;
  let base = 'READY_UNTESTED', why = 'الصلاحيات والتوكن متوفرين — لسه ماتجرّبش نشر حقيقي.';
  if (page.fetchError) { base = 'UNAVAILABLE'; why = page.fetchError; }
  else if (!page.tokenEnc) { base = 'NO_PAGE_TOKEN'; why = 'ميتا مادّتش توكن للصفحة دي.'; }
  else if (missing.length) { base = 'NEEDS_PERMISSION'; why = `ناقص صلاحية: ${missing.join('، ')}`; }
  else if (roleKnown && !hasRole) { base = 'NO_ROLE'; why = 'حسابك مش عنده مهمة «إنشاء محتوى» (CREATE_CONTENT) على الصفحة.'; }
  const out = {};
  for (const f of FUNCTIONS) out[f] = { status: base, why };
  if (base === 'READY_UNTESTED') {
    out.story = { status: 'READY_UNTESTED', why: 'جاهز على الورق (صورة أو فيديو لحد 60 ثانية) — الجدولة مش موثّقة من ميتا للـ Stories.' };
    out.reel = { status: 'READY_UNTESTED', why: 'جاهز على الورق (MP4 عمودي 9:16، من 3 لـ 90 ثانية، أقصى 30 نشر بالـ API كل 24 ساعة للصفحة).' };
  }
  return { base, missingScopes: missing, functions: out };
}

// ---- verification (read-only). quick = 1 read per Page; deep adds the Reels + Stories edges. Stops cleanly on Meta pressure.
export function adsQuotaHot(readings = usageReadings(), pct = 85) { return Object.values(readings || {}).some((r) => Number(r?.pct) >= pct); }
let verifying = false;

async function checkOne(page, token, deep) {
  const t = decryptSocial(page.tokenEnc); const res = { at: new Date().toISOString(), deep: !!deep, feed: null, reels: null, stories: null };
  const probe = async (path) => { try { await sgGet(path, { limit: 1, fields: 'id' }, t); return { ok: true }; } catch (e) { if (e.throttled) throw e; return { ok: false, code: e.graphCode ?? null, message: String(e.message).slice(0, 140) }; } };
  res.feed = await probe(`/${page.id}/published_posts`);
  if (deep) { res.reels = await probe(`/${page.id}/video_reels`); res.stories = await probe(`/${page.id}/stories`); }
  return res;
}

/** @param {{deep?:boolean, pageId?:string}} opts */
export async function verifyPages({ deep = false, pageId = null } = {}) {
  if (verifying) throw bad('فيه فحص شغّال دلوقتي — استنى لحد ما يخلص.', 409);
  if (adsQuotaHot()) throw bad('حصة الإعلانات عالية دلوقتي — أجّلت الفحص عشان ماأأثرش على الإعلانات والاسكيل. جرّب بعد شوية.', 429);
  const d0 = await readRow();
  if (d0.connection?.status !== 'CONNECTED') throw bad('مفيش ربط للنشر دلوقتي — اربط صفحات الفيسبوك الأول.');
  verifying = true; startRun();
  const summary = { checked: 0, ok: 0, stoppedBy: null };
  try {
    const token = decryptSocial(d0.connection.tokenEnc);
    // refresh the scopes / expiry + the Page list first (1 + ceil(N/25) calls)
    const info = await inspectToken(token);
    let pages = await discoverPages(token, info, d0.pages);
    await mutate((d) => { d.connection = { ...d.connection, scopes: info.scopes, granted: info.granular, expiresAt: info.expiresAt, dataAccessExpiresAt: info.dataAccessExpiresAt, status: info.isValid ? 'CONNECTED' : 'EXPIRED' }; d.pages = pages; });
    const targets = Object.values(pages).filter((p) => p.tokenEnc && !p.fetchError && (!pageId || p.id === String(pageId)));
    if (pageId && !targets.length) throw bad('الصفحة دي مش متاحة للفحص.', 404);
    for (const p of targets) {
      try { const c = await checkOne(p, token, deep); pages = { ...pages, [p.id]: { ...pages[p.id], check: c } }; summary.checked += 1; if (c.feed?.ok) summary.ok += 1; }
      catch (e) { if (e.throttled) { summary.stoppedBy = e.message; break; } throw e; }
    }
    await mutate((d) => { for (const [id, p] of Object.entries(pages)) d.pages[id] = { ...(d.pages[id] || {}), ...p }; d.lastCheck = { at: new Date().toISOString(), deep: !!deep, ...summary }; });
    return { ...summary, total: targets.length };
  } finally { verifying = false; }
}

// ---- reads for the UI / future publishing
export async function getStatus({ redirectUri = null } = {}) {
  const d = await readRow(); const c = d.connection;
  const scopes = c?.scopes || [];
  const pages = Object.values(d.pages).map((p) => {
    const cap = capabilities({ scopes, page: p });
    return { id: p.id, name: p.name, category: p.category, hasToken: !!p.tokenEnc, tasks: p.tasks, canPost: p.canPost, isPublished: p.isPublished, instagram: p.igUsername || (p.igId ? p.igId : null), fetchError: p.fetchError, check: p.check || null, capability: cap.base, functions: cap.functions };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return {
    connected: c?.status === 'CONNECTED', status: c?.status || 'NONE', configId: getConfigId(), redirectUri,
    connection: c ? { connectedAt: c.connectedAt, tokenType: c.tokenType, tokenLast4: c.tokenLast4, neverExpires: !c.expiresAt, pagesPending: !!c.pagesPending, pagesNextTryAt: c.pagesNextTryAt || null, expiresAt: c.expiresAt, dataAccessExpiresAt: c.dataAccessExpiresAt || null, scopes, missingScopes: REQUIRED_SCOPES.filter((s) => !scopes.includes(s)), metaName: c.metaName } : null,
    required: REQUIRED_SCOPES, pages, last: d.last, lastCheck: d.lastCheck, throttle: throttleState(), adsQuotaHot: adsQuotaHot(),
    appReview: { needed: false, note: 'لو كل اللي هيربطوا ليهم دور على التطبيق (Admin/Developer/Tester) بيشتغل Standard Access من غير مراجعة. لو هتفتحه لعملاء من بره التطبيق لازم Advanced Access (App Review + Business Verification).' },
  };
}

/** Server-side only (publishing phase): the decrypted Page Access Token. Never send this to a browser. */
export async function getPageToken(pageId) {
  const d = await readRow(); const p = d.pages[String(pageId)];
  if (d.connection?.status !== 'CONNECTED' || !p?.tokenEnc) throw bad('مفيش توكن نشر للصفحة دي.', 404);
  return decryptSocial(p.tokenEnc);
}

/** Forgets the PUBLISHING connection only (our encrypted copies). The ads connection is not touched and nothing is revoked at Meta. */
export async function disconnect() { await mutate((d) => { d.connection = d.connection ? { status: 'DISCONNECTED', disconnectedAt: new Date().toISOString() } : null; d.pages = {}; d.lastCheck = null; d.last = null; }); return { ok: true }; }

export { SocialGraphError };

/** Light read for the planner / publisher: connection + the Pages (id, name, whether a token exists). No capability math, no tokens. */
export async function getStatusLite() {
  const d = await readRow();
  return { connected: d.connection?.status === 'CONNECTED', scopes: d.connection?.scopes || [], pages: Object.values(d.pages).map((p) => ({ id: p.id, name: p.name, hasToken: !!p.tokenEnc, fetchError: p.fetchError || null, tasks: p.tasks || null, canPost: p.canPost ?? null })) };
}
/** Marks a Page as needing attention (token rejected, permission lost) so nothing more is published to it until the owner re-verifies. */
export async function flagPage(pageId, reason) { await mutate((d) => { const p = d.pages[String(pageId)]; if (p) p.fetchError = String(reason).slice(0, 200); }); }
