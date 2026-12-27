// metaGraphClient.js — thin wrapper around the real Meta Graph/Marketing
// API. No SDK dependency (matches this backend's existing "raw fetch, no
// extra HTTP client library" convention — see services/ai.js). Every
// function here makes a real network call; nothing in this file ever
// fabricates a response.
import { logger } from '../logger.js';
import { prisma } from '../prisma.js';
import { cachedMetaFetch, fingerprintToken, invalidateForToken } from './metaAssetCache.js';
import { noteUsageHeader, callerLabel, recordCall, maybeLogConsumers, parseUsage } from './metaUsage.js';

/** fetch + remember Meta's own quota reading (x-business-use-case-usage) of every Graph response. */
async function gfetch(input, init) {
  const t0 = Date.now(); let label = 'unlabeled'; try { label = callerLabel(); } catch { /* never breaks a call */ }
  const acctOf = () => { try { return String(typeof input === 'string' ? input : input?.url || '').match(/act_(\d+)/)?.[1] || null; } catch { return null; } };
  let res;
  try { res = await fetch(input, init); } catch (e) { try { recordCall({ label, account: acctOf(), ms: Date.now() - t0, status: 0 }); } catch { /* */ } throw e; }
  try {
    const h = res?.headers?.get?.('x-business-use-case-usage'); if (h) noteUsageHeader(h);
    recordCall({ label, account: (h && parseUsage(h)[0]?.id) || acctOf(), ms: Date.now() - t0, status: res.status });
    maybeLogConsumers(logger);
  } catch { /* never breaks a call */ }
  return res;
}

const GRAPH_VERSION = 'v21.0';
const ASSET_TTL_MS = 5 * 60 * 1000;

/** Force-refresh every cached Meta asset list for this token (wired to the "تحديث" buttons + disconnect). */
export function refreshMetaAssetCache(token) { invalidateForToken(token); }
// Test-only Meta mock: honoured ONLY when META_GRAPH_MOCK=1 and META_GRAPH_MOCK_URL is a loopback address (http://127.0.0.1:PORT / localhost). Production never sets these, so the real Graph API is always used there.
const MOCK_URL = process.env.META_GRAPH_MOCK === '1' && /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(process.env.META_GRAPH_MOCK_URL || '') ? process.env.META_GRAPH_MOCK_URL : null;
const GRAPH_BASE = MOCK_URL ? `${MOCK_URL}/${GRAPH_VERSION}` : `https://graph.facebook.com/${GRAPH_VERSION}`;

/**
 * Meta's error body is {error: {message, type, code, error_subcode,
 * fbtrace_id}} — type/code/error_subcode/fbtrace_id are Meta's own public
 * diagnostic identifiers (documented at developers.facebook.com/docs/
 * graph-api/guides/error-handling), never secrets, and are exactly what
 * Meta's own support asks for when reporting an OAuth issue. Logged
 * server-side in full, and attached to the thrown Error so the route can
 * surface the safe subset to the user — without ever touching
 * client_id/client_secret/code/token, which never appear in this object.
 */
/**
 * How long Meta itself says the throttle will last. Two public response headers carry it:
 *   x-business-use-case-usage: { "<id>": [ { type, call_count, total_cputime, total_time, estimated_time_to_regain_access (MINUTES) } ] }
 *   x-ad-account-usage:        { acc_id_util_pct, reset_time_duration (SECONDS) }
 * Returns ms (0 = Meta gave no figure). Never throws.
 */
export function regainMsFromHeaders(headers) {
  let best = 0;
  const get = (n) => { try { return headers?.get?.(n) ?? null; } catch { return null; } };
  try {
    const buc = JSON.parse(get('x-business-use-case-usage') || 'null');
    if (buc && typeof buc === 'object') for (const arr of Object.values(buc)) for (const u of Array.isArray(arr) ? arr : []) { const m = Number(u?.estimated_time_to_regain_access); if (Number.isFinite(m) && m > 0) best = Math.max(best, m * 60_000); }
  } catch { /* header is optional */ }
  try {
    const au = JSON.parse(get('x-ad-account-usage') || 'null');
    const s = Number(au?.reset_time_duration); if (Number.isFinite(s) && s > 0) best = Math.max(best, s * 1000);
  } catch { /* header is optional */ }
  return Math.round(best);
}
function throwGraphOAuthError(data, res, context) {
  const e = data?.error || {};
  // error_user_title / error_user_msg carry Meta's human-facing reason for a
  // generic "Invalid parameter"; error_data.blame_field_specs names the exact
  // field. All are public diagnostics, not secrets.
  const userTitle = e.error_user_title ?? null;
  const userMsg = e.error_user_msg ?? null;
  const blameFields = e.error_data?.blame_field_specs ?? e.error_data?.blame_fields ?? null;
  logger.error(`Meta OAuth ${context} failed`, {
    status: res.status,
    errorType: e.type ?? null,
    errorCode: e.code ?? null,
    errorSubcode: e.error_subcode ?? null,
    message: e.message ?? null,
    userTitle,
    userMsg,
    blameFields,
    fbtraceId: e.fbtrace_id ?? null,
  });
  const detail = userMsg || userTitle ? ` — ${[userTitle, userMsg].filter(Boolean).join(': ')}` : '';
  const err = new Error((e.message || `Graph API error ${res.status}`) + detail);
  err.graphStatus = res.status;
  err.graphType = e.type ?? null;
  err.graphCode = e.code ?? null;
  err.graphSubcode = e.error_subcode ?? null;
  err.graphTransient = e.is_transient === true; // Meta says the same request may succeed if simply re-sent
  // App/user throttle — "Application request limit reached (#4)" and friends.
  // Tagged so the asset cache can serve stale data + back off instead of retrying.
  if ([4, 17, 32, 613, 80004].includes(Number(e.code)) || /request limit reached|rate limit|too many calls/i.test(e.message || '')) {
    err.isMetaRateLimit = true;
    err.graphRegainMs = regainMsFromHeaders(res?.headers); // Meta's own estimate of when the quota is back (0 = not given)
  }
  err.graphUserTitle = userTitle;
  err.graphUserMsg = userMsg;
  err.graphBlameFields = blameFields;
  err.fbtraceId = e.fbtrace_id ?? null;
  throw err;
}

export async function graphFetch(path, params, token) {
  const url = new URL(`${GRAPH_BASE}${path}`);
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null) url.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  url.searchParams.set('access_token', token);

  const res = await gfetch(url.toString());
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.error) {
    throwGraphOAuthError(data, res, `${path} call`);
  }
  return data;
}

/**
 * Real Meta "region" targeting keys (the `key` a real ad set's
 * `targeting.geo_locations.regions` entry requires) for an Egyptian
 * governorate name — Meta's Marketing API `/search?type=adgeolocation`
 * endpoint, never a hardcoded/guessed id table (Meta assigns these
 * internally; there is no public, stable mapping to invent from). A
 * read-only Graph call — never writes anything, safe to call at "prepare a
 * campaign" time.
 */
export async function searchAdGeoLocations(token, { q, locationTypes = ['region'], countryCode = 'EG' } = {}) {
  const data = await graphFetch('/search', { type: 'adgeolocation', q, location_types: locationTypes, country_code: countryCode }, token);
  return Array.isArray(data?.data) ? data.data.map((r) => ({ key: r.key, name: r.name, type: r.type, countryCode: r.country_code })) : [];
}

/** Exchanges a real OAuth "code" (from the callback redirect) for a short-lived user access token. No access_token param on this call — the code itself is the credential. */
export async function exchangeCodeForToken({ code, appId, appSecret, redirectUri }) {
  const url = new URL(`${GRAPH_BASE}/oauth/access_token`);
  url.searchParams.set('client_id', appId);
  url.searchParams.set('client_secret', appSecret);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('code', code);
  const res = await gfetch(url.toString());
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.error) throwGraphOAuthError(data, res, 'code->token exchange');
  return data; // {access_token, token_type, expires_in}
}

/** Exchanges a short-lived token for a long-lived one (~60 days) — a second real Graph API call, not a local extension of the expiry. */
export async function exchangeForLongLivedToken({ shortLivedToken, appId, appSecret }) {
  const url = new URL(`${GRAPH_BASE}/oauth/access_token`);
  url.searchParams.set('grant_type', 'fb_exchange_token');
  url.searchParams.set('client_id', appId);
  url.searchParams.set('client_secret', appSecret);
  url.searchParams.set('fb_exchange_token', shortLivedToken);
  const res = await gfetch(url.toString());
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.error) throwGraphOAuthError(data, res, 'long-lived token exchange');
  return data; // {access_token, token_type, expires_in}
}

export async function getMe(token) {
  return graphFetch('/me', { fields: 'id,name' }, token);
}

export async function getBusinesses(token) {
  const data = await graphFetch('/me/businesses', { fields: 'id,name', limit: 100 }, token);
  return data.data || [];
}

/** Ad accounts owned by a specific Business Manager, or (no businessId) every ad account the logged-in user personally has access to. */
export async function getAdAccounts(token, businessId) {
  const path = businessId ? `/${businessId}/owned_ad_accounts` : '/me/adaccounts';
  const data = await graphFetch(path, { fields: 'id,account_id,name,currency,account_status', limit: 100 }, token);
  return data.data || [];
}

/**
 * The token's real granted scopes + granular targeting. Meta's Business Login
 * lets a user grant `business_management` (and other business-scoped perms)
 * for a CHOSEN SUBSET of their Business Portfolios — `granular_scopes[].
 * target_ids` lists exactly which. This is why one token can see Business A
 * but not Business B even though the user admins both: the grant was narrowed
 * at consent time. Returns `{ scopes:[], granular:{scope:[target_ids]}, appId }`.
 */
export async function getTokenDebug(token) {
  const d = await graphGetQuiet('/debug_token', { input_token: token }, token);
  const data = d?.data || {};
  const granular = {};
  for (const g of data.granular_scopes || []) granular[g.scope] = g.target_ids || null; // null ⇒ all
  return {
    appId: data.app_id || null,
    type: data.type || null,
    isValid: !!data.is_valid,
    expiresAt: data.expires_at ? new Date(data.expires_at * 1000).toISOString() : null,
    dataAccessExpiresAt: data.data_access_expires_at ? new Date(data.data_access_expires_at * 1000).toISOString() : null,
    scopes: data.scopes || [],
    granular, // { business_management: ['<biz id>', ...] | null, ... }
  };
}

/**
 * Every Business Portfolio the token can actually see, each with its
 * accessible ad accounts / Pages / Instagram identities / Pixels, plus a
 * synthetic bucket for ad accounts shared with the user individually (no
 * enumerable parent Business). Per-portfolio status:
 *   CONNECTED           — assets readable
 *   MISSING_PERMISSIONS — a page/pixel edge returned a permission error
 *   NEEDS_RECONNECT     — business_management was granted but NOT for this
 *                         portfolio (granular target list excludes it), or the
 *                         portfolio itself can't be read
 * READ ONLY. Best-effort per edge — a gap is reported, never silently assumed.
 */
export async function getBusinessPortfolios(token, { force = false } = {}) {
  return cachedMetaFetch(`businesses:${fingerprintToken(token)}`, () => _getBusinessPortfoliosUncached(token), { ttlMs: ASSET_TTL_MS, force });
}
async function _getBusinessPortfoliosUncached(token) {
  const me = await graphFetch('/me', { fields: 'id,name' }, token);
  const dbg = await getTokenDebug(token);
  const bmTargets = dbg.granular.business_management; // array of biz ids, or null = all, or undefined = not granular

  // Businesses the user is a member of.
  let businesses = [];
  try {
    businesses = (await graphFetch('/me/businesses', { fields: 'id,name,verification_status', limit: 100 }, token)).data || [];
  } catch { /* none */ }

  // The Facebook Pages the connected USER personally manages (from the FB
  // account itself, not any Business Portfolio) + their linked Instagram.
  const userIdent = await getUserPages(token).catch(() => ({ pages: [], instagram: [], readable: false }));
  const userPages = (userIdent.pages || []).map((p) => ({ id: p.id, name: p.name }));
  const userInstagram = (userIdent.instagram || []).map((g) => ({ id: g.id, name: g.username || g.id }));

  // Every ad account reachable + which have an enumerable business parent.
  let allAccts = [];
  try {
    allAccts = (await graphFetch('/me/adaccounts', {
      fields: 'id,account_id,name,currency,account_status,timezone_name,business{id,name}', limit: 300,
    }, token)).data || [];
  } catch { /* none */ }

  const acctByBiz = new Map(); // bizId -> [acct]
  const orphanAccts = [];
  for (const a of allAccts) {
    const row = {
      id: a.id, accountId: a.account_id, name: a.name || a.id, currency: a.currency || null,
      accountStatus: a.account_status ?? null, timezoneName: a.timezone_name || null,
      businessId: a.business?.id || null, businessName: a.business?.name || null,
    };
    if (a.business?.id) {
      if (!acctByBiz.has(a.business.id)) acctByBiz.set(a.business.id, []);
      acctByBiz.get(a.business.id).push(row);
    } else {
      orphanAccts.push(row);
    }
  }

  async function bizAssets(bizId) {
    const [ownedAcc, clientAcc, pages, clientPages, pixels, ig] = await Promise.all([
      graphListQuiet(`/${bizId}/owned_ad_accounts`, { fields: 'id,account_id,name,currency,account_status,timezone_name' }, token),
      graphListQuiet(`/${bizId}/client_ad_accounts`, { fields: 'id,account_id,name,currency,account_status,timezone_name' }, token),
      graphListQuiet(`/${bizId}/owned_pages`, { fields: 'id,name' }, token),
      graphListQuiet(`/${bizId}/client_pages`, { fields: 'id,name' }, token),
      graphListQuiet(`/${bizId}/adspixels`, { fields: 'id,name' }, token),
      graphListQuiet(`/${bizId}/instagram_accounts`, { fields: 'id,username' }, token),
    ]);
    return { ownedAcc, clientAcc, pages: [...(pages || []), ...(clientPages || [])], pixels: pixels || [], ig: ig || [] };
  }

  const out = [];
  for (const b of businesses) {
    const notInGrant = Array.isArray(bmTargets) && !bmTargets.includes(String(b.id));
    let assets = { ownedAcc: [], clientAcc: [], pages: [], pixels: [], ig: [] };
    if (!notInGrant) { try { assets = await bizAssets(b.id); } catch { /* keep empty */ } }
    const acctMap = new Map();
    for (const a of [...(acctByBiz.get(b.id) || []), ...(assets.ownedAcc || []), ...(assets.clientAcc || [])]) {
      acctMap.set(a.id, {
        id: a.id, accountId: a.account_id || a.accountId, name: a.name || a.id,
        currency: a.currency || null, accountStatus: a.account_status ?? a.accountStatus ?? null,
        timezoneName: a.timezone_name || a.timezoneName || null, businessId: b.id, businessName: b.name,
      });
    }
    // Pages/Instagram shown for a portfolio = the user's OWN FB/IG accounts
    // first, then whatever the Business Portfolio owns.
    const pages = dedupById([...userPages, ...assets.pages]);
    const pixels = dedupById(assets.pixels);
    const ig = dedupById([...userInstagram, ...(assets.ig || []).map((g) => ({ id: g.id, name: g.username || g.id }))]);
    const status = notInGrant ? 'NEEDS_RECONNECT'
      : (!pages.length && !pixels.length && !acctMap.size) ? 'MISSING_PERMISSIONS'
      : 'CONNECTED';
    out.push({
      id: b.id, name: (b.name || '').trim() || b.id, verificationStatus: b.verification_status || null,
      inTokenGrant: !notInGrant,
      status,
      adAccounts: [...acctMap.values()],
      pages, instagram: ig, pixels,
    });
  }

  if (orphanAccts.length) {
    out.push({
      id: null, name: 'حسابات مشارَكة بشكل فردي (خارج Business Portfolio)',
      verificationStatus: null, inTokenGrant: true,
      status: 'CONNECTED',
      adAccounts: orphanAccts,
      pages: dedupById(userPages), instagram: dedupById(userInstagram), pixels: [],
      note: 'الحسابات دي اتشاركت مع المستخدم كأفراد. الصفحات وحسابات انستجرام هنا مسحوبة من حساب فيسبوك نفسه (اللي بتديره)، مش من Business Portfolio.',
    });
  }

  return {
    connectedUser: { id: me.id, name: me.name },
    token: {
      scopes: dbg.scopes,
      businessManagementTargets: bmTargets === undefined ? 'NOT_GRANTED' : (bmTargets === null ? 'ALL' : bmTargets),
      expiresAt: dbg.expiresAt,
      dataAccessExpiresAt: dbg.dataAccessExpiresAt,
      canListUserPages: !!userIdent.readable && userPages.length > 0,
    },
    // Pages/Instagram pulled from the connected Facebook account itself
    // (/me/accounts) — independent of any Business Portfolio.
    userPages,
    userInstagram,
    businesses: out,
  };
}

function dedupById(arr) {
  const m = new Map();
  for (const x of arr || []) if (x && x.id && !m.has(x.id)) m.set(x.id, { id: x.id, name: x.name || x.username || x.id });
  return [...m.values()];
}

/** Real campaign objectives — needed to interpret which `actions` entry actually represents this campaign's "Results" (Meta's UI concept, not a single fixed field in the API). */
export async function getCampaignObjectives(token, adAccountId) {
  const data = await graphFetch(`/${adAccountId}/campaigns`, { fields: 'id,objective', limit: 500 }, token);
  const map = new Map();
  for (const c of data.data || []) map.set(c.id, c.objective);
  return map;
}

/** Real daily, ad-level Insights for a date range — spend/impressions/reach/clicks/ctr/cpc/cpm/actions, one row per (ad, day). Follows real pagination (paging.next) rather than silently truncating. */
export async function getInsights(token, adAccountId, dateFrom, dateTo) {
  const fields = [
    'campaign_id', 'campaign_name', 'adset_id', 'adset_name', 'ad_id', 'ad_name',
    'spend', 'impressions', 'reach', 'frequency', 'clicks', 'ctr', 'cpc', 'cpm',
    'actions', 'action_values', 'cost_per_action_type', 'purchase_roas', 'date_start', 'date_stop',
  ].join(',');

  let url = `${GRAPH_BASE}/${adAccountId}/insights`;
  let params = {
    level: 'ad',
    time_increment: 1,
    time_range: { since: dateFrom, until: dateTo },
    fields,
    limit: 500,
    access_token: token,
  };

  const rows = [];
  let next = null;
  do {
    const target = next || (() => {
      const u = new URL(url);
      for (const [k, v] of Object.entries(params)) u.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
      return u.toString();
    })();
    const res = await gfetch(target);
    const data = await res.json().catch(() => null);
    if (!res.ok || data?.error) throw new Error(data?.error?.message || `Graph API error ${res.status}`);
    rows.push(...(data.data || []));
    next = data.paging?.next || null;
  } while (next);

  return rows;
}

/**
 * Real Meta Ad Library API (/ads_archive) — used by
 * services/searchProviders/metaAdLibraryProvider.js. Requires an access
 * token with ads_read (already requested by this app's existing Meta OAuth
 * scopes). Meta's own documented, real limitation: full-text keyword
 * search across ALL commercial advertisers is only unrestricted in regions
 * covered by the EU's DSA transparency rules — for most other countries
 * (Egypt included) a commercial-ads search commonly comes back empty or
 * error-restricted even with a valid token. That's Meta's own API
 * behavior, not a bug here — the caller (metaAdLibraryProvider.js) treats
 * an empty/restricted response as "try the fallback provider", never as a
 * reason to fabricate a result.
 */
export async function searchAdLibrary(token, { searchTerms, countries, limit = 25 }) {
  const fields = [
    'id', 'ad_creation_time', 'ad_creative_bodies', 'ad_creative_link_titles',
    'ad_creative_link_descriptions', 'ad_creative_link_captions',
    'ad_delivery_start_time', 'ad_delivery_stop_time', 'ad_snapshot_url',
    'page_id', 'page_name', 'publisher_platforms',
  ].join(',');
  const data = await graphFetch('/ads_archive', {
    search_terms: searchTerms,
    ad_reached_countries: countries,
    ad_active_status: 'ALL',
    ad_type: 'ALL',
    fields,
    limit,
  }, token);
  return data.data || [];
}

// ============================================================================
// AI Media Buyer additions. Read helpers for multi-level insights + entity
// metadata/budgets, and a tightly-scoped set of WRITE helpers used only by
// the AI Media Buyer execution layer (services/amb/executor.js) AFTER owner
// approval + a deterministic rule-engine pass + a pre-execute revalidation.
// Nothing here is ever called directly from an AI model response.
// ============================================================================

/** Real ad-account currency/timezone/name — needed to convert Meta's minor-unit budgets to EGP and back. */
export async function getAdAccountInfo(token, adAccountId) {
  return graphFetch(`/${adAccountId}`, { fields: 'id,account_id,name,currency,timezone_name,account_status' }, token);
}

/**
 * The account's funding picture (READ ONLY): `funding_source_details.display_string` is the line Ads Manager shows for the payment method (the prepaid "available balance" lives there),
 * `balance` = the outstanding amount in minor units, `amount_spent` = lifetime spend in minor units. If Meta refuses the richer field list, a plainer one is retried.
 */
export async function getAdAccountFunds(token, adAccountId) {
  try {
    return await graphFetch(`/${adAccountId}`, { fields: 'id,currency,balance,amount_spent,spend_cap,is_prepay_account,funding_source_details' }, token);
  } catch (e) {
    if (e?.isMetaRateLimit) throw e;
    return graphFetch(`/${adAccountId}`, { fields: 'id,currency,balance,amount_spent,spend_cap' }, token);
  }
}

/**
 * Daily Insights at an explicit level (campaign | adset | ad) for a date
 * range — same field set + real pagination as getInsights(), plus the id/
 * name columns for every level so a snapshot row is self-describing.
 */
export async function getInsightsByLevel(token, adAccountId, level, dateFrom, dateTo) {
  const fields = [
    'campaign_id', 'campaign_name', 'adset_id', 'adset_name', 'ad_id', 'ad_name',
    'spend', 'impressions', 'reach', 'frequency', 'clicks', 'ctr', 'cpc', 'cpm',
    'actions', 'action_values', 'cost_per_action_type', 'purchase_roas', 'date_start', 'date_stop',
  ].join(',');

  let params = {
    level,
    time_increment: 1,
    time_range: { since: dateFrom, until: dateTo },
    fields,
    limit: 500,
    access_token: token,
  };
  const base = `${GRAPH_BASE}/${adAccountId}/insights`;

  const rows = [];
  let next = null;
  do {
    const target = next || (() => {
      const u = new URL(base);
      for (const [k, v] of Object.entries(params)) u.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
      return u.toString();
    })();
    const res = await gfetch(target);
    const data = await res.json().catch(() => null);
    if (!res.ok || data?.error) throwGraphOAuthError(data, res, `insights(level=${level})`);
    rows.push(...(data.data || []));
    next = data.paging?.next || null;
  } while (next);

  return rows;
}

/**
 * Aggregated Insights for a SET of confirmed campaign ids, sliced by one or
 * more Meta `breakdowns` dimensions, over the whole date range (no daily
 * time_increment — one row per breakdown-value combination, already summed
 * across every matched campaign/adset/ad). Used by the PMC Audience &
 * Markets Meta-breakdown feature. Deliberately does NOT throw on a Graph API
 * error — some breakdown combinations are simply not supported together
 * (Meta returns a normal error body for that, not an outage), and the caller
 * needs the exact reason to record/try a different combo, never to guess.
 * Every other function in this file throws on error because a caller there
 * has nothing useful to do with a granular failure reason; this one is the
 * deliberate exception.
 */
export async function getInsightsBreakdown(token, adAccountId, { breakdowns, campaignIds, dateFrom, dateTo }) {
  if (!Array.isArray(campaignIds) || !campaignIds.length) return { ok: false, code: null, subcode: null, message: 'لا توجد حملات مؤكدة لتصفية البيانات عليها.' };
  const fields = ['spend', 'impressions', 'reach', 'clicks', 'ctr', 'cpc', 'actions', 'action_values', 'date_start', 'date_stop'].join(',');
  const params = {
    level: 'account',
    time_range: { since: dateFrom, until: dateTo },
    breakdowns: breakdowns.join(','),
    filtering: [{ field: 'campaign.id', operator: 'IN', value: campaignIds }],
    fields,
    limit: 500,
    access_token: token,
  };
  const base = `${GRAPH_BASE}/${adAccountId}/insights`;
  const rows = [];
  let target = (() => {
    const u = new URL(base);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    return u.toString();
  })();
  let guard = 0;
  while (target && guard++ < 20) {
    let res, data;
    try {
      res = await gfetch(target);
      data = await res.json().catch(() => null);
    } catch (err) {
      return { ok: false, code: null, subcode: null, message: err.message || 'تعذّر الوصول إلى Meta.' };
    }
    if (!res.ok || data?.error) {
      const e = data?.error || {};
      logger.warn('Meta breakdown insights rejected', { breakdowns, adAccountId, status: res.status, code: e.code ?? null, subcode: e.error_subcode ?? null, message: e.message ?? null });
      return { ok: false, code: e.code ?? null, subcode: e.error_subcode ?? null, httpStatus: res.status, message: e.message || `Graph API error ${res.status}` };
    }
    rows.push(...(data.data || []));
    target = data.paging?.next || null;
  }
  return { ok: true, rows };
}

/**
 * Low-noise GET — a plain fetch that returns `null` on any error instead of
 * logging at ERROR + throwing. For best-effort probes (clone pre-flight asset
 * checks, "is this video downloadable") where a permission/existence failure
 * is an EXPECTED, information-carrying outcome, not a fault.
 */
export async function graphGetQuiet(path, params, token) {
  try {
    const url = new URL(`${GRAPH_BASE}${path}`);
    for (const [k, v] of Object.entries(params || {})) {
      if (v !== undefined && v !== null) url.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    url.searchParams.set('access_token', token);
    const res = await gfetch(url.toString());
    const data = await res.json().catch(() => null);
    if (!res.ok || data?.error) return null;
    return data;
  } catch { return null; }
}

const RATE_CODES = [4, 17, 32, 613, 80004];
async function probeFetch(url) {
  try {
    const res = await gfetch(url);
    const data = await res.json().catch(() => null);
    if (res.ok && !data?.error) return { ok: true, data, rateLimited: false };
    const e = data?.error || {};
    return { ok: false, data: null, rateLimited: RATE_CODES.includes(Number(e.code)) || /request limit reached|rate limit|too many calls/i.test(e.message || '') };
  } catch { return { ok: false, data: null, rateLimited: false }; }
}
/** Like graphGetQuiet, but TELLS a Meta throttle apart from «nothing there»: { ok, data, rateLimited }. A rate-limited read is NOT an empty answer. */
export async function graphGetProbe(path, params, token) {
  const url = new URL(`${GRAPH_BASE}${path}`);
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null) url.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  url.searchParams.set('access_token', token);
  return probeFetch(url.toString());
}
async function graphListProbe(path, params, token) {
  const first = await graphGetProbe(path, { ...params, limit: 200 }, token);
  if (!first.ok) return { rows: [], ok: false, rateLimited: first.rateLimited };
  const rows = [...(first.data.data || [])]; let next = first.data.paging?.next || null; let guard = 0, rateLimited = false;
  while (next && guard++ < 20) { const r = await probeFetch(next); if (!r.ok) { rateLimited = r.rateLimited; break; } rows.push(...(r.data.data || [])); next = r.data.paging?.next || null; }
  return { rows, ok: true, rateLimited };
}

/** Like graphGetQuiet but follows paging.next and concatenates `data`. Returns [] on any error. */
async function graphListQuiet(path, params, token) {
  const rows = [];
  const first = await graphGetQuiet(path, { ...params, limit: 200 }, token);
  if (!first) return [];
  rows.push(...(first.data || []));
  let next = first.paging?.next || null;
  let guard = 0;
  while (next && guard++ < 20) {
    try {
      const res = await gfetch(next);
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.error) break;
      rows.push(...(data.data || []));
      next = data.paging?.next || null;
    } catch { break; }
  }
  return rows;
}

/** Paginated GET of a node's edge (e.g. /act_x/campaigns) returning every page's `data` concatenated. */
export async function graphList(path, params, token, { maxPages = 0 } = {}) {
  const rows = []; let pages = 0;
  let url = new URL(`${GRAPH_BASE}${path}`);
  for (const [k, v] of Object.entries(params || {})) url.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  url.searchParams.set('access_token', token);
  url.searchParams.set('limit', '500');
  let target = url.toString();
  do {
    const res = await gfetch(target);
    const data = await res.json().catch(() => null);
    if (!res.ok || data?.error) throwGraphOAuthError(data, res, `list ${path}`);
    rows.push(...(data.data || []));
    target = data.paging?.next || null;
    pages += 1;
  } while (target && (!maxPages || pages < maxPages));
  return rows;
}

/**
 * Live entity metadata for a level: effective_status (real delivery state),
 * plus the budget fields that live at that level (campaign CBO budget, or
 * adset ABO budget). Budgets come back as Meta minor-unit STRINGS — the
 * caller converts using the account currency.
 */
export async function getEntitiesMeta(token, adAccountId, level) {
  if (level === 'campaign') {
    return graphList(`/${adAccountId}/campaigns`, { fields: 'id,name,status,effective_status,objective,daily_budget,lifetime_budget,start_time,stop_time' }, token);
  }
  if (level === 'adset') {
    return graphList(`/${adAccountId}/adsets`, { fields: 'id,name,status,effective_status,campaign_id,daily_budget,lifetime_budget,optimization_goal,start_time,end_time' }, token);
  }
  if (level === 'ad') {
    return graphList(`/${adAccountId}/ads`, { fields: 'id,name,status,effective_status,adset_id,campaign_id,creative{id}' }, token);
  }
  throw new Error(`getEntitiesMeta: unknown level ${level}`);
}

/** Single-entity read for the pre-execute revalidation step — the exact current status/budget of the thing we're about to change. */
export async function getEntity(token, entityId, fields) {
  return graphFetch(`/${entityId}`, { fields }, token);
}

/**
 * Real ad-creative details for AI Media Buyer's creative analysis — body
 * copy, title, CTA type, link, and the nested object_story_spec where the
 * real message/headline/description usually live for a link ad. Returns
 * `null` on a per-creative failure so the caller can mark that creative
 * NOT_ANALYZED rather than aborting the whole batch.
 */
export async function getCreativeDetails(token, creativeId) {
  try {
    return await graphFetch(`/${creativeId}`, {
      fields: [
        'id', 'name', 'title', 'body', 'call_to_action_type', 'object_type',
        'link_url', 'image_url', 'video_id', 'thumbnail_url',
        'object_story_spec', 'asset_feed_spec', 'effective_object_story_id',
      ].join(','),
    }, token);
  } catch (err) {
    logger.warn('getCreativeDetails failed', { creativeId, message: err.message });
    return null;
  }
}

/** Raw POST to the Graph API (form-encoded, as Meta expects for writes). Returns Meta's parsed JSON response; throws a diagnostic-rich error on failure. */
export async function graphPost(path, body, token) {
  // THE central write guard (Emergency Stop + the deployment write-lock). graphPost is the ONLY function in this file that reaches the Graph API with a write, so every caller — the Operator executor,
  // Clone, Launch, campaign schedules, uploads — is covered no matter what it forgot to check. Lazy import: writeGate pulls in the operator store (no import cycle at load time). A refusal throws
  // MetaWriteBlockedError (status 423, permanent) and is audited (WRITE_GATE_BLOCK, de-duplicated).
  await (await import('./amb/writeGate.js')).assertMetaWritesAllowed({ source: 'graphPost', detail: { path: String(path).replace(/\d{6,}/g, '<id>'), fields: Object.keys(body || {}) } });
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(body || {})) {
    if (v === undefined || v === null) continue;
    form.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  form.set('access_token', token);
  const res = await gfetch(`${GRAPH_BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.error) throwGraphOAuthError(data, res, `POST ${path}`);
  return data;
}

/** WRITE — pause/resume. status must be 'ACTIVE' or 'PAUSED'. Works for campaign, adset, or ad ids (Meta's status field is the same on all three). */
export async function setEntityStatus(token, entityId, status) {
  if (!['ACTIVE', 'PAUSED'].includes(status)) throw new Error(`setEntityStatus: invalid status ${status}`);
  return graphPost(`/${entityId}`, { status }, token);
}

/**
 * READ (quiet) — the live state of one campaign / ad set / ad. Returns
 * `{ id, name, status, effectiveStatus }` or `null` if the id can't be read
 * (deleted, no permission). Used by the schedule executor to revalidate the
 * DESTINATION campaign right before it activates / pauses it.
 */
export async function getEntityLive(token, entityId) {
  const d = await graphGetQuiet(`/${entityId}`, { fields: 'id,name,status,effective_status' }, token);
  if (!d || !d.id) return null;
  return { id: d.id, name: d.name || null, status: d.status || null, effectiveStatus: d.effective_status || null };
}

/**
 * READ (quiet) — the live review + delivery picture for ONE cloned campaign:
 * the campaign, each ad set (configured/effective status + start_time), and
 * each ad (configured/effective status + Meta's ad_review_feedback). Used by
 * native-scheduling reconciliation + the "حالة مراجعة Meta" UI panel. Never
 * writes. Returns null only if the campaign id itself can't be read.
 */
// A Meta THROTTLE is not «the campaign is gone»: it is thrown (tagged isMetaRateLimit) so no caller can read a throttled answer as «deleted» and mark a healthy scheduled campaign failed.
const liveRead = async (path, params, token) => {
  const r = await graphGetProbe(path, params, token);
  if (r.rateLimited) { const e = new Error('Meta rate limit while reading the live state (too many calls to this ad-account) — try again in a few minutes.'); e.isMetaRateLimit = true; e.graphCode = 80004; throw e; }
  return r.ok ? r.data : null;
};
export async function getCloneJobLiveState(token, { campaignId, adsetIds = [], adIds = [] }) {
  if (!campaignId) return null;
  const camp = await liveRead(`/${campaignId}`, { fields: 'id,name,status,effective_status,start_time,stop_time' }, token);
  if (!camp || !camp.id) return null;
  const norm = (d) => ({
    id: d.id,
    configuredStatus: d.status || null,
    effectiveStatus: d.effective_status || null,
    startTime: d.start_time || null,
    endTime: d.end_time || d.stop_time || null,
  });
  const adsets = [];
  for (const id of adsetIds) {
    const d = await liveRead(`/${id}`, { fields: 'id,name,status,effective_status,start_time,end_time' }, token);
    if (d && d.id) adsets.push({ ...norm(d), name: d.name || null });
  }
  const ads = [];
  for (const id of adIds) {
    const d = await liveRead(`/${id}`, { fields: 'id,name,status,effective_status,ad_review_feedback' }, token);
    if (d && d.id) {
      ads.push({
        ...norm(d), name: d.name || null,
        reviewFeedback: d.ad_review_feedback && typeof d.ad_review_feedback === 'object'
          ? (d.ad_review_feedback.global || d.ad_review_feedback) : null,
      });
    }
  }
  // Roll up a single review + delivery verdict the UI can badge directly.
  const adEff = ads.map((a) => (a.effectiveStatus || '').toUpperCase());
  const anyDisapproved = adEff.some((s) => s === 'DISAPPROVED' || s === 'WITH_ISSUES');
  const anyInReview = adEff.some((s) => ['PENDING_REVIEW', 'IN_PROCESS', 'PENDING_PROCESSING'].includes(s));
  const allApproved = ads.length > 0 && !anyInReview && !anyDisapproved
    && adEff.every((s) => ['ACTIVE', 'PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED'].includes(s));
  let reviewStatus = 'UNKNOWN';
  if (anyDisapproved) reviewStatus = 'REJECTED';
  else if (anyInReview) reviewStatus = 'IN_REVIEW';
  else if (allApproved) reviewStatus = 'APPROVED';
  const campEff = (camp.effective_status || '').toUpperCase();
  const adsetEff = adsets.map((a) => (a.effectiveStatus || '').toUpperCase());
  const delivering = campEff === 'ACTIVE' && adsetEff.some((s) => s === 'ACTIVE') && adEff.some((s) => s === 'ACTIVE');
  const scheduledHold = adsetEff.some((s) => ['SCHEDULED', 'PENDING_REVIEW', 'IN_PROCESS'].includes(s)) && !delivering;
  return {
    campaign: { ...norm(camp), name: camp.name || null },
    adsets,
    ads,
    reviewStatus, // IN_REVIEW | APPROVED | REJECTED | UNKNOWN
    deliveryStatus: delivering ? 'DELIVERING' : scheduledHold ? 'SCHEDULED' : 'NOT_DELIVERING',
    rejectedFeedback: anyDisapproved ? (ads.find((a) => a.reviewFeedback)?.reviewFeedback || null) : null,
  };
}

/** WRITE — set an ad set's native schedule window. `startTime` / `endTime` are
 *  ISO-8601 strings (or null to leave unchanged). Used for native Meta
 *  scheduling: an ACTIVE ad set with a future `start_time` is reviewed now but
 *  delivers nothing (zero spend) until that instant. */
export async function setAdSetSchedule(token, adsetId, { startTime = null, endTime = null } = {}) {
  const body = {};
  if (startTime) body.start_time = startTime;
  if (endTime) body.end_time = endTime;
  if (!Object.keys(body).length) return null;
  return graphPost(`/${adsetId}`, body, token);
}

/** WRITE — budget change. Amount is in MINOR units of the account currency (e.g. EGP → piasters, ×100). Pass exactly one of dailyBudgetMinor / lifetimeBudgetMinor, matching the budget type the entity already uses. */
export async function setEntityBudget(token, entityId, { dailyBudgetMinor, lifetimeBudgetMinor }) {
  const body = {};
  if (dailyBudgetMinor != null) body.daily_budget = Math.round(dailyBudgetMinor);
  if (lifetimeBudgetMinor != null) body.lifetime_budget = Math.round(lifetimeBudgetMinor);
  if (Object.keys(body).length !== 1) throw new Error('setEntityBudget: pass exactly one of dailyBudgetMinor / lifetimeBudgetMinor');
  return graphPost(`/${entityId}`, body, token);
}

// ============================================================================
// CAMPAIGN CLONE & SCHEDULE — deep READ helpers (any ad account the connected
// user can access, not just the selected one) + a tightly-scoped set of
// CREATE helpers used only by services/amb/cloneEngine.js AFTER owner
// approval + a pre-flight validation. Every create here forces status:PAUSED
// at the call site; nothing in this file ever activates anything, and no
// helper here ever writes to a SOURCE entity.
// ============================================================================

/** Every ad account the token can reach (personal + each business), de-duplicated, with currency + timezone + status. CACHED (5 min) + in-flight de-duplicated — pass {force:true} to refresh. */
export async function getAllAccessibleAdAccounts(token, { force = false } = {}) {
  // a list built while Meta was throttling (a business we could not enumerate) is INCOMPLETE: it is never cached as the final answer — the last complete list is served instead, else it is kept for seconds only
  return cachedMetaFetch(`adaccounts:${fingerprintToken(token)}`, () => _getAllAccessibleAdAccountsUncached(token), { ttlMs: ASSET_TTL_MS, force, cacheIf: (v) => !(v && v.__incomplete) });
}
async function _getAllAccessibleAdAccountsUncached(token) {
  const fields = 'id,account_id,name,currency,account_status,timezone_name,timezone_offset_hours_utc,business{id,name}';
  const byId = new Map();
  for (const a of (await graphFetch('/me/adaccounts', { fields, limit: 200 }, token)).data || []) byId.set(a.id, a);
  let businesses = [];
  let incomplete = false;
  try { businesses = (await graphFetch('/me/businesses', { fields: 'id,name', limit: 100 }, token)).data || []; } catch (e) { if (e?.isMetaRateLimit) incomplete = true; /* else: personal only */ }
  for (const b of businesses) {
    try {
      for (const a of await graphList(`/${b.id}/owned_ad_accounts`, { fields }, token)) byId.set(a.id, a);
      for (const a of await graphList(`/${b.id}/client_ad_accounts`, { fields }, token)) byId.set(a.id, a);
    } catch (e) { if (e?.isMetaRateLimit) incomplete = true; /* else: skip a business we can't enumerate */ }
  }
  const list = [...byId.values()].map((a) => ({
    id: a.id,
    accountId: a.account_id,
    name: a.name || a.id,
    currency: a.currency || null,
    accountStatus: a.account_status ?? null,
    timezoneName: a.timezone_name || null,
    timezoneOffsetHours: a.timezone_offset_hours_utc ?? null,
    businessId: a.business?.id || null,
    businessName: a.business?.name || null,
  }));
  if (incomplete) Object.defineProperty(list, '__incomplete', { value: true, enumerable: false });
  return list;
}

/** Campaigns of ONE ad account with the full transferable config + a live insights slice (spend/purchases/CPA) for the picker. */
export async function listCampaignsForClone(token, adAccountId, { since, until } = {}) {
  const campaigns = await graphList(`/${adAccountId}/campaigns`, {
    fields: [
      'id', 'name', 'status', 'effective_status', 'objective', 'buying_type', 'bid_strategy',
      'daily_budget', 'lifetime_budget', 'budget_remaining', 'spend_cap', 'special_ad_categories',
      'special_ad_category_country', 'pacing_type', 'start_time', 'stop_time', 'created_time',
    ].join(','),
  }, token);

  // Ad set + ad counts (one cheap call each, summary only).
  const [adsetRows, adRows] = await Promise.all([
    graphList(`/${adAccountId}/adsets`, { fields: 'id,campaign_id' }, token).catch(() => []),
    graphList(`/${adAccountId}/ads`, { fields: 'id,campaign_id' }, token).catch(() => []),
  ]);
  const adsetCount = new Map();
  const adCount = new Map();
  for (const r of adsetRows) adsetCount.set(r.campaign_id, (adsetCount.get(r.campaign_id) || 0) + 1);
  for (const r of adRows) adCount.set(r.campaign_id, (adCount.get(r.campaign_id) || 0) + 1);

  // Insights per campaign for the requested window (best-effort — an account
  // with zero delivery just returns nothing, which is fine). ONE call, ONE
  // time_range, ONE attribution setting → spend + purchases + CPA are always
  // from the same period/timezone/attribution.
  //   • use_unified_attribution_setting: matches each campaign's own
  //     attribution window, i.e. exactly what Ads Manager's columns show.
  //   • action_report_time: conversion — attribute a purchase to when it
  //     happened (Ads Manager default), not to the impression time.
  let insightsById = new Map();
  let attributionUsed = 'unified';
  if (since && until) {
    try {
      const rows = await graphList(`/${adAccountId}/insights`, {
        level: 'campaign', time_range: { since, until },
        use_unified_attribution_setting: 'true', action_report_time: 'conversion',
        fields: 'campaign_id,spend,actions,cost_per_action_type,date_start,date_stop',
      }, token);
      insightsById = new Map(rows.map((r) => [r.campaign_id, r]));
    } catch { /* leave metrics null */ }
  }

  return campaigns.map((c) => {
    const ins = insightsById.get(c.id);
    const spend = ins ? Number(ins.spend) || 0 : null;
    const pk = pickPurchases(ins?.actions);
    const purchases = pk.value;
    return {
      id: c.id,
      name: c.name || c.id,
      status: c.effective_status || c.status || null,
      configuredStatus: c.status || null,
      objective: c.objective || null,
      buyingType: c.buying_type || null,
      bidStrategy: c.bid_strategy || null,
      dailyBudgetMinor: c.daily_budget ? Number(c.daily_budget) : null,
      lifetimeBudgetMinor: c.lifetime_budget ? Number(c.lifetime_budget) : null,
      budgetMode: c.daily_budget || c.lifetime_budget ? 'CBO' : 'ABO',
      specialAdCategories: c.special_ad_categories || [],
      adsetCount: adsetCount.get(c.id) || 0,
      adCount: adCount.get(c.id) || 0,
      spend,
      purchases,
      cpa: spend != null && purchases ? spend / purchases : null,
      // for the "مطابقة مع Meta" debug panel — never shown on the row itself
      _meta: ins ? {
        dateStart: ins.date_start || since, dateStop: ins.date_stop || until,
        attribution: attributionUsed, actionReportTime: 'conversion',
        purchaseActionUsed: pk.actionType,
        rawPurchases: pk.value,
        rawActionValues: pk.all,
        rawSpend: spend,
      } : null,
    };
  });
}

// Ads Manager's "Purchases" column is `omni_purchase` (the de-duplicated
// cross-surface total = pixel + on-Meta shop). Prefer it explicitly; fall
// back through the other purchase action types in a fixed order so the value
// is deterministic (never "whichever the array happened to list first").
// THE single canonical purchase-action list for this whole app — every
// purchase count anywhere (campaign snapshots, age/gender/region breakdowns,
// the clone picker, the debug panel) must come from calling pickPurchases()
// with this list, never a second hand-rolled Set/find (metaSync.js's
// extractResults() used to keep its own separate, array-order-dependent
// list that was missing `onsite_web_app_purchase` and could pick a
// different, non-de-duplicated purchase type than this one for the exact
// same Meta response — found via the 2026-10-01 Smart-EarCleaner audit).
const PURCHASE_PRIORITY = [
  'omni_purchase',
  'purchase',
  'offsite_conversion.fb_pixel_purchase',
  'onsite_web_purchase',
  'onsite_web_app_purchase',
  'onsite_conversion.purchase',
  'web_in_store_purchase',
];
export function pickPurchases(actions) {
  if (!Array.isArray(actions)) return { value: null, actionType: null, all: {} };
  const map = new Map(actions.map((a) => [a.action_type, Math.round(Number(a.value) || 0)]));
  const all = {};
  for (const t of PURCHASE_PRIORITY) if (map.has(t)) all[t] = map.get(t);
  for (const t of PURCHASE_PRIORITY) {
    if (map.has(t)) return { value: map.get(t), actionType: t, all };
  }
  return { value: null, actionType: null, all };
}

/** Raw insights for ONE campaign + every purchase-type breakdown — powers the
 *  "مطابقة مع Meta" debug panel. Same params the clone table uses. */
export async function campaignInsightsRaw(token, campaignId, { since, until }) {
  const rows = await graphList(`/${campaignId}/insights`, {
    level: 'campaign', time_range: { since, until },
    use_unified_attribution_setting: 'true', action_report_time: 'conversion',
    fields: 'campaign_id,campaign_name,spend,impressions,clicks,actions,action_values,cost_per_action_type,date_start,date_stop',
  }, token).catch((e) => { throw new Error(`Meta insights: ${e.message}`); });
  const row = rows[0] || null;
  const pk = pickPurchases(row?.actions);
  const allPurchaseActions = (row?.actions || [])
    .filter((a) => /purchase/i.test(a.action_type))
    .map((a) => ({ action_type: a.action_type, value: Math.round(Number(a.value) || 0) }));
  return {
    found: !!row,
    dateStart: row?.date_start || since,
    dateStop: row?.date_stop || until,
    spend: row ? Number(row.spend) || 0 : null,
    impressions: row ? Number(row.impressions) || 0 : null,
    clicks: row ? Number(row.clicks) || 0 : null,
    purchaseActionUsed: pk.actionType,
    purchases: pk.value,
    purchaseBreakdown: pk.all,
    allPurchaseActions,
    cpa: row && pk.value ? (Number(row.spend) || 0) / pk.value : null,
  };
}

/** Full campaign node (every transferable field) for the deep clone. */
export async function getCampaignNode(token, campaignId) {
  return graphFetch(`/${campaignId}`, {
    fields: [
      'id', 'name', 'objective', 'buying_type', 'status', 'bid_strategy', 'daily_budget', 'lifetime_budget',
      'spend_cap', 'special_ad_categories', 'special_ad_category_country', 'pacing_type', 'start_time', 'stop_time',
      'campaign_group_active_time', 'is_skadnetwork_attribution', 'is_adset_budget_sharing_enabled',
    ].join(','),
  }, token);
}

/** Live ad sets of one campaign with exactly what a budget decision needs (read only). */
export async function getCampaignAdSetsLive(token, campaignId) {
  return graphList(`/${campaignId}/adsets`, { fields: 'id,name,status,effective_status,campaign_id,daily_budget,lifetime_budget' }, token);
}

/** Ad sets of one campaign, full config. */
export async function getAdSetNodes(token, campaignId) {
  return graphList(`/${campaignId}/adsets`, {
    fields: [
      'id', 'name', 'status', 'campaign_id', 'daily_budget', 'lifetime_budget', 'billing_event', 'optimization_goal',
      'bid_amount', 'bid_strategy', 'targeting', 'promoted_object', 'attribution_spec', 'start_time', 'end_time',
      'destination_type', 'pacing_type', 'is_dynamic_creative', 'use_new_app_click', 'dsa_beneficiary', 'dsa_payor',
      'optimization_sub_event', 'multi_optimization_goal_weight', 'frequency_control_specs',
    ].join(','),
  }, token);
}

/** Ads of one campaign, with the linked creative id. */
export async function getAdNodes(token, campaignId) {
  return graphList(`/${campaignId}/ads`, {
    fields: 'id,name,status,adset_id,campaign_id,creative{id},tracking_specs,conversion_domain,display_sequence',
  }, token);
}

/** Full ad-creative spec for the deep clone. Includes object_story_id /
 * effective_object_story_id / actor_id so a "flat" creative (a boosted
 * organic post, or an Advantage+ creative with no object_story_spec) can be
 * detected and reconstructed correctly. */
const CREATIVE_NODE_FIELDS = [
  'id', 'name', 'object_story_spec', 'asset_feed_spec', 'degrees_of_freedom_spec', 'object_type',
  'title', 'body', 'image_hash', 'image_url', 'video_id', 'thumbnail_url', 'call_to_action_type',
  'link_url', 'url_tags', 'template_url_spec', 'product_set_id', 'instagram_user_id',
  'instagram_permalink_url', 'effective_instagram_media_id', 'contextual_multi_ads', 'authorization_category',
  'object_story_id', 'effective_object_story_id', 'actor_id', 'template_url',
].join(',');
export async function getCreativeNode(token, creativeId) {
  return graphFetch(`/${creativeId}`, { fields: CREATIVE_NODE_FIELDS }, token);
}
/**
 * Many creatives in ONE Graph call (`?ids=a,b,c`, up to 40 per call) instead of one call per creative — a campaign with 30 ads used to cost 30 reads
 * (and tripped Meta's «Too Many API Calls» on a development-access app). Same fields, same result shape as getCreativeNode: Map(id → node). If a batch
 * fails for a reason other than a throttle (e.g. one id is not readable) it falls back to one-by-one so a single bad creative is still just that
 * creative's `__error`; a THROTTLE is rethrown (never turned into a per-creative error).
 */
export async function getCreativeNodes(token, creativeIds) {
  const ids = [...new Set((creativeIds || []).map(String).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < ids.length; i += 40) {
    const chunk = ids.slice(i, i + 40);
    try {
      const r = await graphFetch('/', { ids: chunk.join(','), fields: CREATIVE_NODE_FIELDS }, token);
      for (const id of chunk) out.set(id, r?.[id] && !r[id].error ? r[id] : { id, __error: 'لم يرجع Meta بيانات هذا الكرياتيف.' });
    } catch (e) {
      if (e.isMetaRateLimit) throw e;
      for (const id of chunk) {
        try { out.set(id, await getCreativeNode(token, id)); } catch (e2) { if (e2.isMetaRateLimit) throw e2; out.set(id, { id, __error: e2.message }); }
      }
    }
  }
  return out;
}

/** Resolve a source account's image hashes to downloadable URLs (for re-upload into a destination account). */
export async function getAdImagesByHash(token, adAccountId, hashes) {
  if (!hashes?.length) return {};
  const rows = await graphListQuiet(`/${adAccountId}/adimages`, { fields: 'hash,url,permalink_url,width,height,name', hashes }, token);
  const out = {};
  for (const r of rows) out[r.hash] = r;
  return out;
}

/** Destination-account asset inventory used by the clone pre-flight. Every list is best-effort (low-noise) — a permission gap yields [] and is surfaced as a WARNING upstream, never a silent pass. CACHED (5 min) per (token, account). */
export async function getAccountAssetsForClone(token, adAccountId, { force = false } = {}) {
  return cachedMetaFetch(`assets:${fingerprintToken(token)}:${adAccountId}`, () => _getAccountAssetsForCloneUncached(token, adAccountId), { ttlMs: ASSET_TTL_MS, force });
}
async function _getAccountAssetsForCloneUncached(token, adAccountId) {
  const [account, pages, igA, igB, pixels, audiences, catViaBiz] = await Promise.all([
    graphGetQuiet(`/${adAccountId}`, { fields: 'id,name,account_status,timezone_name,currency' }, token),
    graphListQuiet(`/${adAccountId}/promote_pages`, { fields: 'id,name' }, token),
    graphListQuiet(`/${adAccountId}/instagram_accounts`, { fields: 'id,username' }, token),
    graphListQuiet(`/${adAccountId}/connected_instagram_accounts`, { fields: 'id,username' }, token),
    graphListQuiet(`/${adAccountId}/adspixels`, { fields: 'id,name' }, token),
    graphListQuiet(`/${adAccountId}/customaudiences`, { fields: 'id,name' }, token),
    // Catalogs are Business-owned — reach them through the ad account's business.
    graphGetQuiet(`/${adAccountId}`, { fields: 'business{owned_product_catalogs.limit(200){id,name},client_product_catalogs.limit(200){id,name}}' }, token),
  ]);
  const igMap = new Map();
  for (const g of [...(igA || []), ...(igB || [])]) igMap.set(g.id, g.username || g.id);
  const catalogs = [
    ...(catViaBiz?.business?.owned_product_catalogs?.data || []),
    ...(catViaBiz?.business?.client_product_catalogs?.data || []),
  ];
  return {
    account: account && account.id ? { id: account.id, name: account.name, status: account.account_status, timezoneName: account.timezone_name, currency: account.currency } : null,
    pages: (pages || []).map((p) => ({ id: p.id, name: p.name })),
    instagram: [...igMap.entries()].map(([id, username]) => ({ id, username })),
    pixels: (pixels || []).map((p) => ({ id: p.id, name: p.name })),
    customAudiences: (audiences || []).map((a) => ({ id: a.id, name: a.name })),
    catalogs: catalogs.map((c) => ({ id: c.id, name: c.name })),
  };
}

/**
 * The Facebook Pages the CONNECTED USER personally manages (from /me/accounts,
 * i.e. the Facebook account itself — NOT scoped to any Business Portfolio),
 * and, best-effort, the Instagram professional account linked to each.
 *
 * Pages need only `pages_show_list`. Instagram is discovered WITHOUT any
 * instagram_* OAuth scope — this app can't request one — by reading each
 * Page's `connected_instagram_account` / `instagram_business_account` edge
 * with a QUIET per-Page GET that returns null on a permission gap. So a
 * missing IG never blocks Page discovery. Returns `{pages:[], instagram:[]}`
 * cleanly when `pages_show_list` isn't granted.
 */
export async function getUserPagesAndIg(token, { probeInstagram = false, maxProbe = 8 } = {}) {
  const rows = await graphListQuiet('/me/accounts', { fields: 'id,name' }, token);
  const pages = (rows || []).map((p) => ({ id: String(p.id), name: p.name || p.id, source: 'user_account', verified: true }));

  const igMap = new Map();
  // IG discovery is OFF by default — probing every Page one-by-one on each UI
  // render is what tripped Meta error #4. IG identities for a clone DESTINATION
  // come from the ad-account edges (getAccountIdentities); a single Page's IG
  // is resolved lazily via getPageInstagram() only when that Page is chosen.
  if (probeInstagram) {
    await Promise.all(pages.slice(0, maxProbe).map(async (pg) => {
      const ig = await getPageInstagram(token, pg.id);
      if (ig?.id) igMap.set(String(ig.id), { ...ig, source: 'user_account', pageId: pg.id });
    }));
  }

  return { pages, instagram: [...igMap.values()], readable: pages.length > 0 };
}

/** The connected user's own FB Pages (from /me/accounts) — CACHED (5 min) so a page load / clone step / identity lookup all share ONE /me/accounts call. */
export async function getUserPages(token, { force = false } = {}) {
  return cachedMetaFetch(`userpages:${fingerprintToken(token)}`, () => getUserPagesAndIg(token, { probeInstagram: false }), { ttlMs: ASSET_TTL_MS, force });
}

/** LAZY: the Instagram professional account linked to ONE Facebook Page. Quiet (null on a permission gap). No instagram_* scope needed — reads the Page's connected/business IG edge. */
/** A read that failed for ANY reason (a blip, a throttle) is retried once; if it still fails it is reported as UNKNOWN (rateLimited:true), never as «nothing there» — that made the wizard say «no Instagram» on a transient Meta error and cache it. */
async function probeStable(path, params, token) { let r = await graphGetProbe(path, params, token); if (!r.ok) { await new Promise((res) => setTimeout(res, 700)); r = await graphGetProbe(path, params, token); } return r.ok ? r : { ...r, rateLimited: true }; }
export async function getPageInstagramEx(token, pageId) {
  const r = await probeStable(`/${pageId}`, { fields: 'connected_instagram_account{id,username},instagram_business_account{id,username}' }, token);
  const ig = r.data?.connected_instagram_account || r.data?.instagram_business_account;
  return { instagram: ig?.id ? { id: String(ig.id), username: ig.username || ig.id } : null, rateLimited: !!r.rateLimited };
}
export async function getPageInstagram(token, pageId) { return (await getPageInstagramEx(token, pageId)).instagram; }

/**
 * The PAGE-BACKED Instagram identity of a Page (the account Meta keeps for the Page itself, shown in Ads Manager as «the Page's Instagram»). READ ONLY — it never creates one.
 * Needs the Page's own access token (from /me/accounts). Returns { pageBacked: {id, username}|null, rateLimited }.
 */
export async function getPageBackedInstagramEx(token, pageId) {
  const acc = await probeStable('/me/accounts', { fields: 'id,access_token', limit: 200 }, token);
  if (!acc.ok) return { pageBacked: null, rateLimited: !!acc.rateLimited };
  const pageToken = (acc.data?.data || []).find((p) => String(p.id) === String(pageId))?.access_token;
  if (!pageToken) return { pageBacked: null, rateLimited: false };
  const r = await probeStable(`/${pageId}/page_backed_instagram_accounts`, { fields: 'id,name' }, pageToken);
  const row = (r.data?.data || [])[0];
  return { pageBacked: row?.id ? { id: String(row.id), username: row.name || null } : null, rateLimited: !!r.rateLimited };
}

/**
 * WRITE (idempotent) — give a Page its own Instagram identity (the «Page-backed Instagram account» Ads Manager creates behind «use the Facebook Page as the Instagram identity»).
 * Used by the launch wizard ONLY when the Page has no linked Instagram account AND no Page-backed identity yet, so a launch is never blocked by a missing @account. It goes through
 * graphPost, i.e. the central write guard (Emergency Stop + deployment write-lock) applies. Meta returns the existing identity if one appeared meanwhile.
 * Never throws: { pageBacked: {id, username}|null, rateLimited, error }.
 */
export async function createPageBackedInstagram(token, pageId) {
  const acc = await probeStable('/me/accounts', { fields: 'id,access_token', limit: 200 }, token);
  if (!acc.ok) return { pageBacked: null, rateLimited: !!acc.rateLimited, error: null };
  const pageToken = (acc.data?.data || []).find((p) => String(p.id) === String(pageId))?.access_token;
  if (!pageToken) return { pageBacked: null, rateLimited: false, error: 'NO_PAGE_ACCESS' };
  try {
    const d = await graphPost(`/${pageId}/page_backed_instagram_accounts`, {}, pageToken);
    return { pageBacked: d?.id ? { id: String(d.id), username: d.name || null } : null, rateLimited: false, error: d?.id ? null : 'NO_ID_RETURNED' };
  } catch (e) { return { pageBacked: null, rateLimited: !!e.isMetaRateLimit, error: String(e.message || e).slice(0, 200) }; }
}

/**
 * Recover the copy fields of a SHARE / boosted Page-post creative — one that
 * has an `object_story_id` but NO `object_story_spec`. For these the
 * destination URL, headline, description and CTA live on the underlying Page
 * POST, not on the AdCreative object.
 *
 * Mints a Page access token from `/me/accounts` (the connected user manages
 * the Page) and reads the post's `call_to_action` + `attachments`. The tracked
 * URL (with utm params) comes from `attachments.unshimmed_url` or the
 * url-encoded `u` param inside the l.facebook.com shim; the clean URL from
 * `call_to_action.value.link`.
 *
 * Returns `null` when the post genuinely can't be read (Page not managed by
 * this user, post deleted) so the caller can mark that ONE ad
 * NEEDS_USER_INPUT instead of failing the whole campaign.
 */
export async function getPagePostContent(token, objectStoryId) {
  const osid = String(objectStoryId || '');
  if (!osid.includes('_')) return null;
  const pageId = osid.split('_')[0];
  const accts = await graphGetQuiet('/me/accounts', { fields: 'id,access_token', limit: 200 }, token);
  const pageTok = (accts?.data || []).find((p) => String(p.id) === pageId)?.access_token;
  if (!pageTok) return null;

  const [postNode, attachNode] = await Promise.all([
    graphGetQuiet(`/${osid}`, { fields: 'call_to_action,message,permalink_url' }, pageTok),
    graphGetQuiet(`/${osid}/attachments`, {}, pageTok),
  ]);
  const att = attachNode?.data?.[0] || null;
  const cta = postNode?.call_to_action || null;
  if (!att && !cta && !postNode) return null;

  const deShim = (u) => { try { return new URL(u).searchParams.get('u') || null; } catch { return null; } };
  const tracked = att?.unshimmed_url || deShim(att?.target?.url) || deShim(att?.url) || null;
  const ctaLink = cta?.value?.link || cta?.value?.link_url || null;
  const link = tracked || ctaLink || null;

  return {
    pageId,
    link,                                   // tracked (utm) URL preferred, else clean CTA link
    cleanLink: ctaLink || (link ? link.split('?')[0] : null),
    ctaType: cta?.type || null,
    title: att?.title || null,              // headline
    description: att?.description || null,  // body / description (Meta may truncate long text)
    message: postNode?.message || null,
    imageUrl: att?.media?.image?.src || null,
    permalink: postNode?.permalink_url || null,
  };
}

/**
 * Facebook Pages + Instagram professional accounts an ad account can post as.
 * Sources, in priority order:
 *   1. the connected user's OWN Pages (/me/accounts — the Facebook account
 *      itself) + their linked Instagram accounts  ← preferred
 *   2. the ad account's promote_pages
 *   3. the owning Business Portfolio's owned/client pages
 * Best-effort per edge (the token may lack pages_* — a gap is reported, never
 * silently assumed). Used by the clone identity step. CACHED (5 min) per
 * (token, account); the user's own Pages come from a shared cached call so
 * they aren't re-fetched per destination account.
 */
export async function getAccountIdentities(token, adAccountId, { force = false } = {}) {
  return cachedMetaFetch(`identities:${fingerprintToken(token)}:${adAccountId}`, () => _getAccountIdentitiesWithSaved(token, adAccountId), { ttlMs: ASSET_TTL_MS, force, cacheIf: (v) => !v.instagramRateLimited }); // a throttled Instagram edge is never cached as «no Instagram»
}
// The last COMPLETE Instagram list of an ad account is also kept in the database (an account's linked Instagram changes rarely). The in-memory cache alone is lost on every restart/deploy, so a Meta throttle right after one
// showed «can't read Instagram». Now a throttled read falls back to that saved list (marked instagramFromSaved) instead of an empty one; a fresh complete read refreshes it. Best-effort: any DB problem is ignored.
const igSavedKey = (token, adAccountId) => `meta_ig_lastgood:${fingerprintToken(token)}:${adAccountId}`;
async function _getAccountIdentitiesWithSaved(token, adAccountId) {
  const r = await _getAccountIdentitiesUncached(token, adAccountId);
  const cache_key = igSavedKey(token, adAccountId);
  try {
    if (!r.instagramRateLimited && r.instagram.length > 0) {
      await prisma.aiCacheEntry.upsert({ where: { cache_key }, create: { cache_key, feature: 'meta_ig_lastgood', data_json: JSON.stringify(r.instagram) }, update: { data_json: JSON.stringify(r.instagram) } });
    } else if (r.instagramRateLimited && r.instagram.length === 0) {
      const row = await prisma.aiCacheEntry.findUnique({ where: { cache_key } });
      const saved = row ? JSON.parse(row.data_json) : null;
      if (Array.isArray(saved) && saved.length > 0) return { ...r, instagram: saved, instagramReadable: true, instagramRateLimited: false, instagramFromSaved: true, __stale: true };
    } else if (!r.instagramRateLimited && r.instagram.length === 0) {
      // Meta answered but listed NO Instagram for this ad account. If this very ad account already launched successfully with an Instagram identity, offer THOSE (the owner's own known-good account) instead of
      // a blocking «no Instagram». Meta still validates the identity when the creative is created, so a really-disconnected account fails visibly there, never silently. Marked instagramFromHistory.
      const jobs = await prisma.ambLaunchJob.findMany({ where: { ad_account_id: adAccountId, status: { in: ['COMPLETE', 'PARTIAL'] }, instagram_id: { not: null } }, orderBy: { created_at: 'desc' }, take: 30, select: { instagram_id: true, instagram_username: true } });
      const seen = new Map(); for (const j of jobs) if (j.instagram_id && !seen.has(j.instagram_id)) seen.set(j.instagram_id, { id: String(j.instagram_id), username: j.instagram_username || String(j.instagram_id) });
      if (seen.size > 0) return { ...r, instagram: [...seen.values()], instagramReadable: true, instagramRateLimited: false, instagramFromHistory: true };
    }
  } catch { /* the saved copy is an extra; never breaks the read */ }
  return r;
}
async function _getAccountIdentitiesUncached(token, adAccountId) {
  const [userIdent, promotePages, bizPages, igAP, igBP, bizIgP] = await Promise.all([
    getUserPages(token),
    graphListQuiet(`/${adAccountId}/promote_pages`, { fields: 'id,name' }, token),
    graphGetQuiet(`/${adAccountId}`, { fields: 'business{id,name,owned_pages.limit(200){id,name,is_published},client_pages.limit(200){id,name}}' }, token),
    graphListProbe(`/${adAccountId}/instagram_accounts`, { fields: 'id,username' }, token),
    graphListProbe(`/${adAccountId}/connected_instagram_accounts`, { fields: 'id,username' }, token),
    graphGetProbe(`/${adAccountId}`, { fields: 'business{instagram_business_accounts.limit(100){id,username}}' }, token),
  ]);
  const igA = igAP.rows, igB = igBP.rows, bizIg = bizIgP.data; const instagramRateLimited = !!(igAP.rateLimited || igBP.rateLimited || bizIgP.rateLimited);
  const pageMap = new Map();
  // 1) the user's own Facebook Pages first
  for (const p of userIdent.pages || []) pageMap.set(String(p.id), { id: String(p.id), name: p.name || p.id, source: 'user_account', verified: true });
  // 2) pages the ad account can already promote
  for (const p of promotePages || []) if (!pageMap.has(String(p.id))) pageMap.set(String(p.id), { id: String(p.id), name: p.name || p.id, source: 'promote_pages', verified: true });
  // 3) pages owned by the ad account's Business Portfolio
  for (const p of [...(bizPages?.business?.owned_pages?.data || []), ...(bizPages?.business?.client_pages?.data || [])]) {
    if (!pageMap.has(String(p.id))) pageMap.set(String(p.id), { id: String(p.id), name: p.name || p.id, source: 'business_portfolio', verified: false });
  }
  const igMap = new Map();
  for (const g of userIdent.instagram || []) igMap.set(String(g.id), { id: String(g.id), username: g.username || g.id });
  for (const g of [...(igA || []), ...(igB || []), ...(bizIg?.business?.instagram_business_accounts?.data || [])]) {
    if (!igMap.has(String(g.id))) igMap.set(String(g.id), { id: String(g.id), username: g.username || g.id });
  }
  return {
    pages: [...pageMap.values()],
    instagram: [...igMap.values()],
    pagesVerified: (userIdent.pages || []).length > 0 || (promotePages || []).length > 0 || Array.isArray(promotePages),
    // a throttled edge is «unknown», never «no Instagram»: instagramReadable stays false while nothing was read and Meta was rate-limiting
    instagramReadable: (igMap.size > 0) || (!instagramRateLimited && ((userIdent.instagram || []).length > 0 || (igA || []).length > 0 || (igB || []).length > 0 || !!(bizIg?.business))),
    instagramRateLimited,
  };
}

/** Best-effort downloadable URL for one image_hash in an account (for re-upload elsewhere). */
export async function resolveImageUrlByHash(token, adAccountId, hash) {
  const rows = await graphListQuiet(`/${adAccountId}/adimages`, { fields: 'hash,url,permalink_url', hashes: [hash] }, token);
  const r = rows[0];
  return r?.url || r?.permalink_url || null;
}

/** [from, to] (YYYY-MM-DD, inclusive) split into consecutive windows of at most maxDays days. Pure. */
export function dateWindows(from, to, maxDays = 31) {
  const out = [];
  const add = (d, n) => { const x = new Date(`${d}T00:00:00.000Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  for (let a = from; a <= to; a = add(a, maxDays)) { const b = add(a, maxDays - 1); out.push({ since: a, until: b < to ? b : to }); }
  return out;
}

async function insightsPages(url, label) {
  const rows = [];
  let next = url, pages = 0;
  while (next && pages++ < 40) {
    const res = await gfetch(next, { signal: AbortSignal.timeout(30_000) }); // a hung read must never hang the screen
    const data = await res.json().catch(() => null);
    if (!res.ok || data?.error) throwGraphOAuthError(data, res, label);
    rows.push(...(data.data || []));
    next = data.paging?.next || null;
  }
  return rows;
}

function campaignInsightsUrl(token, adAccountId, ids, since, until, increment, fields) {
  const u = new URL(`${GRAPH_BASE}/${adAccountId}/insights`);
  u.searchParams.set('level', 'campaign');
  u.searchParams.set('time_increment', String(increment));
  u.searchParams.set('time_range', JSON.stringify({ since, until }));
  u.searchParams.set('fields', fields);
  u.searchParams.set('filtering', JSON.stringify([{ field: 'campaign.id', operator: 'IN', value: ids }]));
  u.searchParams.set('limit', '500');
  u.searchParams.set('access_token', token);
  return u.toString();
}

/**
 * Daily campaign-level insights for a GIVEN set of campaign ids (READ ONLY) — the HISTORY a product has before our own snapshots begin.
 * Meta filters on its side (campaign.id IN [...]); the range is read in windows of at most 31 days (a very long daily range made Meta return INCOMPLETE data on production — verified against Ads Manager),
 * ids in chunks of 40, every request with a hard 30 s timeout. Purchases come from pickPurchases(), the app's one canonical purchase-action list.
 * Returns [{ campaign_id, date_start, spend, purchases }].
 */
export async function getCampaignDailyInsights(token, adAccountId, campaignIds, dateFrom, dateTo) {
  const out = [];
  const ids = [...new Set((campaignIds || []).map(String))];
  for (const w of dateWindows(dateFrom, dateTo, 31)) {
    for (let i = 0; i < ids.length; i += 40) {
      const rows = await insightsPages(campaignInsightsUrl(token, adAccountId, ids.slice(i, i + 40), w.since, w.until, 1, 'campaign_id,spend,actions,date_start'), 'campaign daily insights');
      for (const r of rows) out.push({ campaign_id: r.campaign_id, date_start: r.date_start, spend: Number(r.spend) || 0, purchases: pickPurchases(r.actions).value ?? 0 });
    }
  }
  return out;
}

/** Every campaign of one account that delivered in [since, until] (READ ONLY, one aggregated read, no daily breakdown): [{ campaign_id, campaign_name }]. */
export async function getCampaignsWithDelivery(token, adAccountId, since, until) {
  const u = new URL(`${GRAPH_BASE}/${adAccountId}/insights`);
  u.searchParams.set('level', 'campaign');
  u.searchParams.set('time_range', JSON.stringify({ since, until }));
  u.searchParams.set('fields', 'campaign_id,campaign_name,spend');
  u.searchParams.set('limit', '500');
  u.searchParams.set('access_token', token);
  const rows = await insightsPages(u.toString(), 'campaigns with delivery');
  return rows.map((r) => ({ campaign_id: r.campaign_id, campaign_name: r.campaign_name }));
}

/** The first day those campaigns spent anything in [since, until], found with ONE cheap monthly read (null when they never spent). Lets a "since forever" ask start where the data really starts. */
export async function getCampaignFirstSpendDate(token, adAccountId, campaignIds, since, until) {
  const ids = [...new Set((campaignIds || []).map(String))];
  let first = null;
  for (let i = 0; i < ids.length; i += 40) {
    const rows = await insightsPages(campaignInsightsUrl(token, adAccountId, ids.slice(i, i + 40), since, until, 'monthly', 'campaign_id,spend,date_start'), 'campaign first spend');
    for (const r of rows) if ((Number(r.spend) || 0) > 0 && (!first || r.date_start < first)) first = r.date_start;
  }
  return first;
}

/** Poll a video's processing status until READY (or timeout). Returns 'ready' | 'processing' | 'error' | 'unknown'. */
export async function pollVideoReady(token, videoId, { tries = 12, intervalMs = 5000 } = {}) {
  for (let i = 0; i < tries; i++) {
    const v = await graphGetQuiet(`/${videoId}`, { fields: 'status' }, token);
    const s = v?.status?.video_status || v?.status;
    if (s === 'ready') return 'ready';
    if (s === 'error') return 'error';
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return 'processing';
}

/** Re-upload one image into a destination ad account from a URL; returns the new image_hash. */
export async function uploadAdImageFromUrl(token, adAccountId, imageUrl) {
  const resp = await gfetch(imageUrl);
  if (!resp.ok) throw new Error(`تعذّر تحميل الصورة المصدر (${resp.status})`);
  const buf = Buffer.from(await resp.arrayBuffer());
  if (buf.length > 8 * 1024 * 1024) throw new Error('حجم الصورة أكبر من 8MB — لا يمكن رفعها تلقائيًا.');
  return uploadAdImageBuffer(token, adAccountId, buf);
}

/** Same real Meta /adimages upload as uploadAdImageFromUrl, but from bytes already in hand (the Launch Builder's own image upload route) — never re-fetches from a URL. Returns the real image_hash every ad creative referencing this image must use. */
export async function uploadAdImageBuffer(token, adAccountId, buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('لا توجد بيانات صورة لرفعها.');
  if (buffer.length > 8 * 1024 * 1024) throw new Error('حجم الصورة أكبر من 8MB — لا يمكن رفعها تلقائيًا.');
  const data = await graphPost(`/${adAccountId}/adimages`, { bytes: buffer.toString('base64') }, token);
  const first = data?.images ? Object.values(data.images)[0] : null;
  if (!first?.hash) throw new Error('Meta لم تُرجع hash للصورة المرفوعة.');
  return { hash: first.hash, url: first.url || null };
}

/** Re-upload one video into a destination ad account by URL (Meta fetches it). Returns the new video id (may still be processing — fine for a PAUSED clone). */
export async function uploadAdVideoFromUrl(token, adAccountId, fileUrl, name) {
  const data = await graphPost(`/${adAccountId}/advideos`, { file_url: fileUrl, name: name || undefined }, token);
  if (!data?.id) throw new Error('Meta لم تُرجع id للفيديو المرفوع.');
  return { id: data.id };
}

/** Best-effort downloadable source URL for a video. Low-noise: Meta returns `source` only for videos the connected user/app owns — a null here is expected, not an error. */
export async function getVideoSourceUrl(token, videoId) {
  // A THROTTLE / transient Meta error is thrown (tagged), never read as «this video has no source file»: the quiet read used to turn «Application request limit reached (#4)» into null,
  // and a copy then failed with «no source file to re-upload» although the file was perfectly readable a minute later (clone job 985, NeckEase Test 5).
  try {
    const v = await graphFetch(`/${videoId}`, { fields: 'source' }, token);
    return v?.source || null;
  } catch (e) {
    if (e?.isMetaRateLimit || e?.graphTransient === true || [1, 2].includes(Number(e?.graphCode)) || Number(e?.graphStatus) >= 500) throw e;
    return null; // a real answer (no permission / no such video) → genuinely no source
  }
}
/** Strict single-image URL read (same rule as getVideoSourceUrl: a throttle is thrown, not turned into «no file»). */
export async function getAdImageUrlStrict(token, adAccountId, hash) {
  try {
    const d = await graphFetch(`/${adAccountId}/adimages`, { fields: 'hash,url,permalink_url', hashes: [hash] }, token);
    const r = (d?.data || []).find((x) => x.hash === hash) || (d?.data || [])[0];
    return r?.url || r?.permalink_url || null;
  } catch (e) {
    if (e?.isMetaRateLimit || e?.graphTransient === true || [1, 2].includes(Number(e?.graphCode)) || Number(e?.graphStatus) >= 500) throw e;
    return null;
  }
}

/** CREATE (destination account only). Caller always passes status:'PAUSED'. */
export async function createCampaign(token, adAccountId, payload) {
  return graphPost(`/${adAccountId}/campaigns`, payload, token);
}
export async function createAdSet(token, adAccountId, payload) {
  return graphPost(`/${adAccountId}/adsets`, payload, token);
}
export async function createAdCreative(token, adAccountId, payload) {
  return graphPost(`/${adAccountId}/adcreatives`, payload, token);
}
export async function createAd(token, adAccountId, payload) {
  return graphPost(`/${adAccountId}/ads`, payload, token);
}

/**
 * READ ONLY — the ad account's «Activity history» (the same list Ads Manager shows under «View history»): who did what and when. Used to find which CAMPAIGNS were created in a time window
 * and by which Facebook user (event_type create_campaign), including campaigns made by hand inside Ads Manager. `since` / `until` = ISO instants. Never writes anything.
 */
export async function getAccountActivities(token, adAccountId, { since, until, maxPages = 6 } = {}) {
  const base = { fields: 'event_type,translated_event_type,event_time,object_id,object_name,object_type,actor_id,actor_name', ...(since ? { since } : {}), ...(until ? { until } : {}) };
  // campaign-category history first (a busy account logs every edit: far fewer pages); if Meta refuses the filter, the plain call still works
  try { return await graphList(`/${adAccountId}/activities`, { ...base, category: 'CAMPAIGN' }, token, { maxPages }); } catch (e) { if (e?.isMetaRateLimit) throw e; return graphList(`/${adAccountId}/activities`, base, token, { maxPages: 6 }); }
}
