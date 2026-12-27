// Meta Ads OAuth connect + sync — Facebook Login for Business
// (config_id-based), real Graph/Marketing API calls throughout. ADMIN-only,
// same tier as /api/settings — connecting a real ad-spend-visible business
// account is at least as sensitive as the system-config page.
import { assertAdAccountLimit } from '../tenancy/limits.js';
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { asyncRoute } from '../middleware/errorHandler.js';
import { logger } from '../logger.js';
import * as metaAuth from '../services/metaAuth.js';
import * as metaGraph from '../services/metaGraphClient.js';
import { runSync } from '../services/metaSync.js';

// Every error thrown by metaAuth/metaGraphClient/metaSync already carries a
// clear, honest, user-facing Arabic message ("مفيش حساب متصل", "انتهت
// الصلاحية", a real Graph API error message, ...) — routes here must
// surface that message as a clean 400, not let it fall through to the
// generic "حصل خطأ في السيرفر" 500 the app-wide error handler gives every
// other uncaught error (that's a real bug this caught during testing: the
// honest reason was getting silently swallowed).
function metaRoute(fn) {
  return async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (err) {
      logger.error('Meta Ads route error', { message: err.message, path: req.path, graphType: err.graphType, graphCode: err.graphCode, graphSubcode: err.graphSubcode, fbtraceId: err.fbtraceId });
      res.status(400).json({ error: 'META_ERROR', message: withGraphDiagnostics(err.message, err) });
    }
  };
}

/** Meta's type/code/error_subcode/fbtrace_id are Meta's own public diagnostic identifiers (never a secret — this is literally what Meta's own docs tell you to hand to their support), appended to the user-facing message only when present, so a real failure shows enough to diagnose without needing separate log access. */
function withGraphDiagnostics(message, err) {
  const parts = [];
  if (err.graphType) parts.push(`type=${err.graphType}`);
  if (err.graphCode !== undefined && err.graphCode !== null) parts.push(`code=${err.graphCode}`);
  if (err.graphSubcode !== undefined && err.graphSubcode !== null) parts.push(`subcode=${err.graphSubcode}`);
  if (err.fbtraceId) parts.push(`fbtrace_id=${err.fbtraceId}`);
  return parts.length ? `${message} [${parts.join(', ')}]` : message;
}

const router = Router();
router.use(requireAuth, requireRole('ADMIN'));

const STATE_COOKIE = 'meta_oauth_state';
const RETURN_COOKIE = 'meta_oauth_return'; // «connect» = the guided connect page started the login, so Facebook's answer goes back there
const IS_PROD = process.env.NODE_ENV === 'production';

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Starts the real OAuth dance — a redirect, not a fetch, since the browser must actually land on facebook.com for the user to log in themselves. buildAuthUrl() throws a clear error if META_APP_ID isn't configured yet — caught here and turned into an honest redirect-with-reason instead of a raw 500, same as every other failure mode in this flow. */
router.get(
  '/connect',
  asyncRoute(async (req, res) => {
    // Safe (no secret values) snapshot logged on every real connect attempt
    // — presence/length/quote-shape only, per explicit request, to confirm
    // or rule out a malformed env var from the actual Railway runtime.
    logger.info('Meta OAuth /connect — env snapshot', metaAuth.debugEnvSnapshot());
    const frontendBase = process.env.FRONTEND_URL || '';
    const state = metaAuth.generateState();
    const fromConnect = req.query.from === 'connect';
    if (fromConnect) res.cookie(RETURN_COOKIE, 'connect', { httpOnly: true, secure: IS_PROD, sameSite: 'lax', maxAge: 10 * 60 * 1000 }); else res.clearCookie(RETURN_COOKIE);
    // ?reauth=1 → re-show Facebook's consent/asset screen (to ADD a Business
    // Portfolio or extra permissions to an existing grant, not replace it).
    // ?mode=classic → plain OAuth dialog with explicit Page scopes.
    const rerequest = req.query.reauth === '1' || req.query.reauth === 'true';
    // META_LOGIN_MODE=classic (deployment setting): the login asks for exactly META_OAUTH_SCOPES (e.g. ads_read,business_management = a READ-ONLY trial) instead of the permissions of the Facebook-Login-for-Business configuration (META_CONFIG_ID).
    const mode = req.query.mode === 'classic' || String(process.env.META_LOGIN_MODE || '').trim().toLowerCase() === 'classic' ? 'classic' : 'config';
    let authUrl;
    try {
      authUrl = metaAuth.buildAuthUrl(state, { mode, rerequest }); // throws if META_APP_ID isn't configured yet
    } catch (err) {
      return res.redirect(`${frontendBase}/${fromConnect ? 'connect' : 'ai-intelligence'}.html?${new URLSearchParams({ meta: 'error', reason: err.message }).toString()}`);
    }
    res.cookie(STATE_COOKIE, state, { httpOnly: true, secure: IS_PROD, sameSite: 'lax', maxAge: 10 * 60 * 1000 });
    res.redirect(authUrl);
  })
);

/** Facebook redirects the user's browser here after they log in and grant/deny permissions — always ends in a redirect back to the frontend, success or failure, never a bare JSON error on a page navigation. */
router.get(
  '/callback',
  asyncRoute(async (req, res) => {
    const { code, state, error, error_description: errorDescription } = req.query;
    const frontendBase = process.env.FRONTEND_URL || '';
    const page = req.cookies?.[RETURN_COOKIE] === 'connect' ? 'connect' : 'ai-intelligence';
    res.clearCookie(RETURN_COOKIE);
    const redirectTo = (params) => res.redirect(`${frontendBase}/${page}.html?${new URLSearchParams(params).toString()}`);

    if (error) return redirectTo({ meta: 'error', reason: errorDescription || error });

    const cookieState = req.cookies?.[STATE_COOKIE];
    res.clearCookie(STATE_COOKIE);
    if (!code || !state || state !== cookieState) {
      return redirectTo({ meta: 'error', reason: 'طلب اتصال غير صالح — حاول تاني.' });
    }

    logger.info('Meta OAuth /callback — env snapshot before token exchange', metaAuth.debugEnvSnapshot());
    try {
      const r = await metaAuth.completeOAuth({ code, connectedById: req.user.id });
      if (r.userChanged) {
        logger.warn('Meta OAuth: connected Meta user changed', { previous: r.previousUserName, now: r.metaUserName });
        return redirectTo({ meta: 'connected', userChanged: '1', prev: r.previousUserName || '' });
      }
      return redirectTo({ meta: 'connected' });
    } catch (err) {
      logger.error('Meta OAuth /callback failed', { message: err.message, graphType: err.graphType, graphCode: err.graphCode, graphSubcode: err.graphSubcode, fbtraceId: err.fbtraceId });
      return redirectTo({ meta: 'error', reason: withGraphDiagnostics(err.message, err) });
    }
  })
);

router.get(
  '/status',
  metaRoute(async (req, res) => {
    res.json(await metaAuth.getStatus());
  })
);

/**
 * Every Business Portfolio the current token can see, each with its accessible
 * ad accounts / Pages / Instagram / Pixels + a per-portfolio status, plus the
 * token's real scopes and which Businesses `business_management` was granted
 * for. This is the "refresh" — discovery is always live (no asset cache), so
 * hitting this endpoint re-reads everything from Meta. READ ONLY.
 */
router.get(
  '/businesses',
  metaRoute(async (req, res) => {
    const token = await metaAuth.getDecryptedToken();
    const data = await metaGraph.getBusinessPortfolios(token, { force: req.query.force === '1' });
    res.json({ ...data, stale: !!data.__stale });
  })
);

/**
 * Businesses + every reachable ad account, de-duplicated. Now served from the
 * SAME cached portfolio tree as /businesses (one Meta fan-out per 5 min, not
 * a fresh per-business loop on every render). ?force=1 refreshes.
 */
router.get(
  '/ad-accounts',
  metaRoute(async (req, res) => {
    const token = await metaAuth.getDecryptedToken();
    const tree = await metaGraph.getBusinessPortfolios(token, { force: req.query.force === '1' });
    const byId = new Map();
    for (const b of tree.businesses || []) {
      for (const a of b.adAccounts || []) {
        byId.set(a.id, {
          id: a.id, accountId: a.accountId, name: a.name, currency: a.currency,
          status: a.accountStatus, businessId: b.id, businessName: b.id ? b.name : null,
        });
      }
    }
    const businesses = (tree.businesses || []).filter((b) => b.id).map((b) => ({ id: b.id, name: b.name }));
    res.json({ businesses, adAccounts: [...byId.values()], stale: !!tree.__stale });
  })
);

/** LAZY Instagram resolution for one Page (used only when a Page is picked). */
router.get(
  '/page-instagram',
  metaRoute(async (req, res) => {
    const pageId = String(req.query.pageId || '');
    if (!/^\d{5,}$/.test(pageId)) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'pageId مطلوب.' });
    const token = await metaAuth.getDecryptedToken();
    const r = await metaGraph.getPageInstagramEx(token, pageId); // rateLimited = Meta throttled the read: «unknown», not «no Instagram»
    let pageBacked = null, rateLimited = r.rateLimited;
    if (!r.instagram && !r.rateLimited) { const pb = await metaGraph.getPageBackedInstagramEx(token, pageId); pageBacked = pb.pageBacked; rateLimited = pb.rateLimited; } // no linked account → the Page's own Instagram identity (what Ads Manager shows as «the Page's Instagram»)
    // Neither a linked Instagram account nor a Page-backed identity → create the Page-backed one (what Ads Manager does), only when the wizard asks (ensure=1) and only for roles that can launch.
    // The write passes the central write guard (Emergency Stop + deployment lock); a refusal/failure is reported in createError and the wizard falls back to Facebook-only instead of blocking.
    let created = false, createError = null;
    if (!r.instagram && !pageBacked && !rateLimited && String(req.query.ensure || '') === '1' && ['ADMIN', 'MANAGER'].includes(req.user?.role)) {
      const c = await metaGraph.createPageBackedInstagram(token, pageId); pageBacked = c.pageBacked; rateLimited = c.rateLimited; createError = c.error; created = !!c.pageBacked;
    }
    res.json({ instagram: r.instagram, pageBacked, rateLimited, created, createError });
  })
);

router.post(
  '/select-ad-account',
  metaRoute(async (req, res) => {
    const { adAccountId, adAccountName, businessId, businessName } = req.body || {};
    if (!adAccountId) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'adAccountId مطلوب.' });
    { const { getAmbSettings } = await import('../services/amb/settings.js'); try { assertAdAccountLimit({ selected: adAccountId, viewIds: (await getAmbSettings()).ambViewAccountIds || [] }); } catch (e) { return res.status(403).json({ error: 'PLAN_LIMIT', message: e.message }); } } // plan limit on ad accounts
    const updated = await metaAuth.selectAdAccount({ adAccountId, adAccountName: adAccountName || null, businessId: businessId || null, businessName: businessName || null });
    res.json({ selected: true, adAccountId: updated.selected_ad_account_id, adAccountName: updated.selected_ad_account_name });
  })
);

/** Manual sync (spec explicit: a button, not a background job). Defaults to since-last-sync (or the last 7 days on a first sync) when no explicit range is given. */
router.post(
  '/sync',
  metaRoute(async (req, res) => {
    const { dateFrom, dateTo } = req.body || {};
    const connection = await metaAuth.getConnection();
    const today = new Date().toISOString().slice(0, 10);
    const from = dateFrom || (connection?.last_synced_at ? new Date(connection.last_synced_at).toISOString().slice(0, 10) : addDays(today, -7));
    const to = dateTo || today;
    const result = await runSync({ dateFrom: from, dateTo: to, triggeredById: req.user.id });
    res.json(result);
  })
);

router.post(
  '/disconnect',
  metaRoute(async (req, res) => {
    await metaAuth.disconnect();
    res.json({ disconnected: true });
  })
);

export default router;
