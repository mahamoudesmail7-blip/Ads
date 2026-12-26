// «تسليم وربحية الحملات» API. Reads are analytics only; the two writes (import, clear) are ADMIN only and never touch Meta or Easy Orders.
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { listAccounts, accountCampaigns, campaignDetail, importFile, getHistory } from '../services/amb/campaignDelivery.js';

const wrap = (fn) => (req, res, next) => fn(req, res, next).then((out) => res.json(out)).catch((err) => (err.status ? res.status(err.status).json({ error: 'CAMPAIGN_DELIVERY', message: err.message }) : next(err)));
const period = (q) => ({ preset: String(q.preset || 'last30'), from: q.from ? String(q.from) : undefined, to: q.to ? String(q.to) : undefined });

/** The handlers alone (the local preview mounts them without the session guard, bound to 127.0.0.1). store = where imports are kept; costStore = the product-cost store of «تحليل المنتجات». */
export function campaignDeliveryHandlers(store, costStore) {
  const router = Router();
  router.get('/accounts', wrap(async () => listAccounts()));
  router.get('/campaigns', wrap(async (req) => accountCampaigns({ accountId: String(req.query.account || ''), ...period(req.query), store, costStore })));
  router.get('/campaign/:id', wrap(async (req) => campaignDetail({ accountId: String(req.query.account || ''), campaignId: req.params.id, ...period(req.query), store, costStore })));
  router.get('/history', wrap(async () => getHistory({ store })));
  router.post('/import', adminIfSignedIn, wrap(async (req) => importFile({ ...(req.body || {}), dryRun: req.body?.dryRun !== false }, { store })));
  return router;
}
function adminIfSignedIn(req, res, next) { return req.user ? requireRole('ADMIN')(req, res, next) : next(); }

export default function campaignDeliveryRoutes(store, costStore) {
  const router = Router();
  router.use(requireAuth, requireRole('ADMIN', 'MANAGER'), campaignDeliveryHandlers(store, costStore));
  return router;
}
