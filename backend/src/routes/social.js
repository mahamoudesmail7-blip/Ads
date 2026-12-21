// AI Social Media — Page publishing connection. Mounted at /api/social. ADMIN only.
// Separate from /api/meta (the ads connection): own OAuth, own callback, own encrypted storage (services/social/*).
// This phase is READ-ONLY toward Meta: connect, list the Pages, check the publishing permissions. Nothing is published.
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { asyncRoute } from '../middleware/errorHandler.js';
import { logger } from '../logger.js';
import * as SA from '../services/social/socialAuth.js';
import studioRoutes from './socialStudio.js';
import campaignRoutes from './socialCampaigns.js';

const router = Router();
router.use(requireAuth, requireRole('ADMIN'));

const STATE_COOKIE = 'social_oauth_state';
const IS_PROD = process.env.NODE_ENV === 'production';
const BACK = '/ai-media-buyer.html#social';
const graphMsg = (e) => { const p = []; if (e.graphType) p.push(`type=${e.graphType}`); if (e.graphCode != null) p.push(`code=${e.graphCode}`); if (e.graphSubcode != null) p.push(`subcode=${e.graphSubcode}`); if (e.fbtraceId) p.push(`fbtrace_id=${e.fbtraceId}`); return p.length ? `${e.message} [${p.join(', ')}]` : e.message; };

import * as R2 from '../services/social/socialStorage.js';
router.get('/storage', (req, res) => res.json(R2.status()));
router.post('/storage/check', asyncRoute(async (req, res) => res.json(await R2.checkConnection())));

router.get('/status', asyncRoute(async (req, res) => {
  let redirectUri = null; try { redirectUri = SA.redirectUriFor(req); } catch { /* shown as missing */ }
  res.json(await SA.getStatus({ redirectUri }));
}));

/** The button «ربط صفحات الفيسبوك» is a plain link to this: it sends the browser to Facebook (a real navigation, the user logs in themselves). */
router.get('/connect', asyncRoute(async (req, res) => {
  let started;
  try {
    const redirectUri = SA.redirectUriFor(req);
    started = await SA.startConnect({ userId: req.user.id, redirectUri, rerequest: req.query.reauth === '1', mode: req.query.mode === 'user' ? 'user' : 'config' });
  } catch (e) { await SA.recordFailure(e.message); return res.redirect(BACK); }
  res.cookie(STATE_COOKIE, started.state, { httpOnly: true, secure: IS_PROD, sameSite: 'lax', maxAge: SA.STATE_TTL_MS });
  res.redirect(started.url);
}));

/** Facebook sends the browser back here. Always ends in a redirect to the section; the result is shown there (GET /status → last). */
router.get('/callback', asyncRoute(async (req, res) => {
  const { code, state, error, error_description: errorDescription } = req.query;
  const cookieState = req.cookies?.[STATE_COOKIE]; res.clearCookie(STATE_COOKIE);
  if (error) { await SA.recordFailure(String(errorDescription || error)); return res.redirect(BACK); }
  try {
    const redirectUri = SA.redirectUriFor(req);
    await SA.completeConnect({ code: String(code || ''), state: String(state || ''), cookieState, userId: req.user.id, redirectUri });
  } catch (e) {
    logger.error('Social OAuth /callback failed', { message: e.message, graphCode: e.graphCode, graphSubcode: e.graphSubcode, fbtraceId: e.fbtraceId });
    await SA.recordFailure(graphMsg(e));
  }
  res.redirect(BACK);
}));

/** Read-only check of every Page (quick) or of one Page / all (deep: also the Reels + Stories edges). Gentle on Meta: one call at a time, stops on pressure. */
router.post('/verify', asyncRoute(async (req, res) => {
  try { res.json(await SA.verifyPages({ deep: req.body?.deep === true, pageId: req.body?.pageId ? String(req.body.pageId) : null })); }
  catch (e) { if (e.status) throw e; throw Object.assign(new Error(graphMsg(e)), { status: e.throttled ? 429 : 502 }); }
}));

/** Reads the Page list with the saved token (deferred — never forced — while Meta / the app is under pressure). */
router.post('/refresh-pages', asyncRoute(async (_req, res) => {
  try { res.json(await SA.refreshPages({ auto: false })); }
  catch (e) { if (e.status) throw e; throw Object.assign(new Error(graphMsg(e)), { status: e.throttled ? 429 : 502 }); }
}));

/** Forgets the PUBLISHING connection only. The ads connection is untouched; nothing is revoked at Meta. */
router.post('/disconnect', asyncRoute(async (_req, res) => res.json(await SA.disconnect())));

router.use('/campaigns', campaignRoutes); // «حملات نشر المنتجات» — product publishing campaigns (same ADMIN gate)
router.use('/', studioRoutes); // plan / content / controls / results (same ADMIN gate)

export default router;
