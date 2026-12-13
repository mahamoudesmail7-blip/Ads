// Settings is a single JSON blob row (id='default'), same shape as
// db.js's DEFAULT_SETTINGS — stored as Json so new threshold fields never
// need a migration.
import { assertAdAccountLimit } from '../tenancy/limits.js';
import { Router } from 'express';
import { prisma } from '../prisma.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { asyncRoute } from '../middleware/errorHandler.js';
import { AMB_DEFAULT_SETTINGS, TENANT_AMB_OVERRIDES } from '../services/amb/settings.js';
import { isOwnerWorkspace } from '../tenancy/context.js';

const router = Router();
router.use(requireAuth);

export const DEFAULT_SETTINGS = {
  id: 'default',
  upThreshold: 15,
  downThreshold: -15,
  criticalThreshold: -35,
  consecutiveDeclineDays: 4,
  exitThreshold: -35,
  exitConsecutiveDays: 4,
  scaleThreshold: 15,
  scaleConsecutiveDays: 3,
  baselinePeriod: 7,
  minDataDaysForTrend: 7,
  lowStockDays: 7,
  criticalStockDays: 3,
  lowStockUnitsThreshold: 10,
  highDemandMultiplier: 2,
  defaultShippingCost: 0,
  defaultPackagingCost: 0,
  lastDemoGeneratedDate: null,
  // AI Intelligence — decision engine thresholds (EGP), spec section 26.
  aiScaleCpaThreshold: 100,
  aiOptimizeCpaThreshold: 130,
  aiMinSpendForDecision: 150,
  aiMinOrdersForDecision: 2,
  // Experimental Product Research — exact product matching thresholds
  // (Step: exact product matching). Applied to exact_match_score (0-100).
  // Deliberately configurable rather than hardcoded — tune from Settings
  // with no redeploy once real search data shows a better calibration.
  icdExactMatchThreshold: 95,
  icdReviewMatchThreshold: 85,
  // AI Media Buyer — its settings live in this same blob (one source of
  // truth). Written via PUT /api/ai-media-buyer/settings, not here.
  ...AMB_DEFAULT_SETTINGS,
};

// the owner workspace keeps today's defaults; a customer workspace never gets the platform owner's ad accounts
const defaults = () => (isOwnerWorkspace() ? DEFAULT_SETTINGS : { ...DEFAULT_SETTINGS, ...TENANT_AMB_OVERRIDES });

router.get('/', asyncRoute(async (req, res) => {
  const row = await prisma.settings.findUnique({ where: { id: 'default' } });
  res.json(row ? { ...defaults(), ...JSON.parse(row.data) } : { ...defaults() });
}));

router.put('/', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  if (req.body && 'ambViewAccountIds' in req.body) { const conn = await prisma.metaConnection.findUnique({ where: { id: 'default' } }).catch(() => null); try { assertAdAccountLimit({ selected: conn?.selected_ad_account_id || null, viewIds: req.body.ambViewAccountIds }); } catch (e) { return res.status(403).json({ error: 'PLAN_LIMIT', message: e.message }); } } // plan limit on ad accounts
  const row = await prisma.settings.findUnique({ where: { id: 'default' } });
  const merged = { ...defaults(), ...(row ? JSON.parse(row.data) : {}), ...req.body, id: 'default' };
  await prisma.settings.upsert({
    where: { id: 'default' },
    create: { id: 'default', data: JSON.stringify(merged) },
    update: { data: JSON.stringify(merged) },
  });
  res.json(merged);
}));

router.post('/reset', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  await prisma.settings.upsert({
    where: { id: 'default' },
    create: { id: 'default', data: JSON.stringify(defaults()) },
    update: { data: JSON.stringify(defaults()) },
  });
  res.json({ ...defaults() });
}));

export default router;
