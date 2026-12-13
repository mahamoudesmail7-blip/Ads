// «تحليل المنتجات» API. Reads are analytics only; the two writes (product costs, courier sheet) are ADMIN only and never touch Meta or Easy Orders.
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { getProductDetail, getOverview, getCampaignBreakdown, getCosts, saveCosts, importSheet, clearShipments, mergeProducts } from '../services/amb/productAnalytics.js';

const wrap = (fn) => (req, res, next) => fn(req, res, next).then((out) => res.json(out)).catch((err) => (err.status ? res.status(err.status).json({ error: 'PRODUCT_ANALYTICS', message: err.message }) : next(err)));
const period = (q) => ({ preset: String(q.preset || 'last30'), from: q.from ? String(q.from) : undefined, to: q.to ? String(q.to) : undefined });

/** The handlers alone (the local preview mounts them without the session guard, bound to 127.0.0.1). `store` null = writing is not enabled here. */
export function productAnalyticsHandlers(store) {
  const router = Router();
  const need = (fn) => wrap(async (req, res) => { if (!store) { const e = new Error('حفظ البيانات لسه مش مفعّل على السيرفر ده.'); e.status = 503; throw e; } return fn(req, res); });
  const empty = { getCosts: async () => ({}), getShipments: async () => ({}), getAliases: async () => ({}) };
  const s = store || empty;
  router.get('/products', wrap(async (req) => getOverview({ ...period(req.query), store: s })));
  router.get('/product/:id', wrap(async (req) => getProductDetail({ id: req.params.id, ...period(req.query), basis: req.query.basis === 'cash' ? 'cash' : 'cohort', linkedOnly: req.query.linked === '1', store: s })));
  router.get('/campaign/:id', wrap(async (req) => getCampaignBreakdown({ campaignId: req.params.id, ...period(req.query) })));
  router.get('/costs/:id', wrap(async (req) => getCosts(req.params.id, { store: s })));
  router.post('/costs/:id', requireAdminIfSignedIn, need(async (req) => saveCosts(req.params.id, req.body || {}, { store })));
  router.post('/shipments', requireAdminIfSignedIn, need(async (req) => importSheet({ ...(req.body || {}), dryRun: req.body?.dryRun !== false }, { store })));
  router.post('/merge/:id', requireAdminIfSignedIn, need(async (req) => mergeProducts(req.params.id, req.body || {}, { store })));
  router.delete('/shipments', requireAdminIfSignedIn, need(async () => clearShipments({ store })));
  return router;
}
function requireAdminIfSignedIn(req, res, next) { return req.user ? requireRole('ADMIN')(req, res, next) : next(); }

export default function productAnalyticsRoutes(store = null) {
  const router = Router();
  router.use(requireAuth, requireRole('ADMIN', 'MANAGER'), productAnalyticsHandlers(store));
  return router;
}
