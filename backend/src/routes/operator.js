// 🤖 AI Operator — HTTP surface, mounted at /api/operator (a section INSIDE the AI Media Buyer module).
// Reads: ADMIN|MANAGER. Anything that changes behaviour or can reach Meta (mode, limits, rules, approve/execute, rollback, exceptions,
// product economics) is ADMIN-only. Emergency Stop is deliberately open to MANAGER too: stopping must never need more privilege than running.
// The handlers are thin — every rule lives in services/amb/operator*.js, and Meta is only ever written by the existing executor.
import { TenantSlot } from '../tenancy/tenantCollections.js';
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { asyncRoute } from '../middleware/errorHandler.js';
import { prisma } from '../prisma.js';
import { getConnection } from '../services/metaAuth.js';
import { getAmbSettings } from '../services/amb/settings.js';
import * as store from '../services/amb/operatorStore.js';
import { controlStatus, setAutoActions } from '../services/amb/operatorControl.js';
import { inventoryOverview, compareManualVsApi, setInventoryLink, removeInventoryLink, setInventoryPrimary } from '../services/amb/inventoryApi.js';
import { runInventoryReconcile } from '../services/amb/inventoryReconcile.js';
import * as PP from '../services/amb/productPolicy.js';
import * as ASHEET from '../services/amb/activationSheet.js';
import * as BULK from '../services/amb/bulkActivation.js';
import { productActivationPreview } from '../services/amb/productActivationPreview.js';
import * as ZS from '../services/amb/zeroSpendCheck.js';
import { campaignWindowMetrics, parseWindow, productImages } from '../services/amb/periodMetrics.js';
import { listExecutionHistory, todaySummary } from '../services/amb/executionHistory.js';
import { buildCampaignBoard } from '../services/amb/campaignBoard.js';
import * as SP from '../services/amb/smartPricing.js';
import * as OC from '../services/amb/openCpaPolicy.js';
import { openCpaReport, openCpaReportCsv } from '../services/amb/openCpaReport.js';
import * as PEC from '../services/amb/productEconomicsCenter.js';
import * as INT from '../services/amb/integration.js';
import * as AMBP from '../services/amb/ambProducts.js';
import { getProductPerformance } from '../services/amb/productPerformance.js';
import { getBudgetPolicy, setBudgetPolicy, evaluateBudgetOptimization, budgetActionHistory } from '../services/amb/budgetOptimizer.js';
import { prepareBudgetDecision } from '../services/amb/budgetExecution.js';
import * as daily from '../services/amb/dailyPlans.js';
import { buildProductionReadiness } from '../services/amb/productionReadiness.js';
import { getExecutionPermissions, setExecutionPermission } from '../services/amb/executionPermissions.js';
import { listMonitoredActions } from '../services/amb/postActionMonitoring.js';
import { getBudgetCaps, setBudgetCaps } from '../services/amb/budgetCaps.js';
import { runSmartAlerts } from '../services/amb/smartAlerts.js';
import { listApprovals, bulkPreview, statusBar, previewDecision } from '../services/amb/approvalCenter.js';
import { buildOperatorBrief } from '../services/amb/operatorBrief.js';
import { setTestClock, clockNow, isTestClock, testClockAllowed, cairoDate, dueAtTime } from '../services/amb/dailyPlanTime.js';
import { inventoryWebhookHealth } from './inventoryWebhook.js';
import { validateRule, detectRuleConflicts, parseArabicRule, FIELDS, OPS_FOR, PRECEDENCE, ACTIONS, ACTION_LABEL_AR, RULE_MODES, WINDOW_KEYS, WINDOW_LABEL_AR } from '../services/amb/operatorRules.js';
import { evaluateOperator, approveDecision, rejectDecision, snoozeDecision, prepareRollback } from '../services/amb/operatorEngine.js';
import { listCampaignsFromSnapshots, clearOperatorFactsCache } from '../services/amb/operatorContext.js';
import { operatorOverview, listDecisions, shadowReport, shapeDecision } from '../services/amb/operatorReports.js';
import { interpretCommand } from '../services/amb/operatorCommand.js';
import { getOperatorSchedulerStatus, runOperatorTick } from '../services/amb/operatorScheduler.js';
import * as readiness from '../services/amb/operatorReadiness.js';
import { buildIntegrationAudit, autoFixIntegration } from '../services/amb/operatorIntegration.js';
import * as setupGrid from '../services/amb/operatorSetupGrid.js';
import { coverageAudit } from '../services/amb/operatorCoverage.js';
import { analyzeLandingEvidence } from '../services/amb/operatorLandingAnalysis.js';
import { mappingHealthReport } from '../services/amb/operatorMappingHealth.js';
import { listTemplates, instantiateTemplate } from '../services/amb/operatorTemplates.js';
import { performanceReport, executedWithOutcomes, operatorHealth, ruleAuditLog, whatWillHappen, bulkApprove, dailyBrief, notifyEmergencyStop } from '../services/amb/operatorOps.js';
import { decisionEvents } from '../services/amb/operatorReports.js';
import { retryFailedDecision } from '../services/amb/operatorEngine.js';
import { LIFECYCLE, LIFECYCLE_LABEL_AR } from '../services/amb/operatorDecision.js';
import * as PAUSEP from '../services/amb/pausePolicy.js';
import * as AUTO from '../services/amb/automationEngine.js';
import * as AREADY from '../services/amb/automationReadiness.js';
import * as MANUAL from '../services/amb/manualOperations.js';

import { ambAccountScopeAll } from '../services/amb/accountScopeMiddleware.js';
import { TenantMap } from '../tenancy/tenantCollections.js';
const router = Router();
router.use(requireAuth, requireRole('ADMIN', 'MANAGER'));
router.use(ambAccountScopeAll); // the AI Operator screens follow the account the owner chose (X-Amb-Account) — this request only; rules / limits / policies are global and identical for every account
const ADMIN = requireRole('ADMIN');

async function adAccountId() {
  const c = await getConnection();
  return c && c.status === 'CONNECTED' ? c.selected_ad_account_id || null : null;
}

// ---- end-to-end integration audit / Completion Center (read-only; cached 2 minutes because it reads every source) ----------
const integrationCache = new TenantSlot(); // per workspace — the integration report is that workspace's business data
router.get('/integration', asyncRoute(async (req, res) => {
  const heavy = req.query.heavy === '1';
  const ic = integrationCache.get(); if (!req.query.fresh && ic && ic.heavy >= heavy && Date.now() - ic.at < 120_000) return res.json({ ...ic.value, cached: true });
  const value = await buildIntegrationAudit({ heavy });
  integrationCache.set({ at: Date.now(), heavy, value });
  res.json(value);
}));
// closes ONLY the AUTO_FIXABLE gaps: Smart Advisor plan versions + SUGGESTED (never VERIFIED) mappings. No economics/stock/Meta/Easy Orders write.
router.post('/integration/autofix', ADMIN, asyncRoute(async (req, res) => { const r = await autoFixIntegration({ userId: req.user.id }); integrationCache.clear(); res.json(r); }));
// ---- Setup Grid: every product in one editable table (validate / preview / apply write through the canonical savers; Shadow is read-only) -------------
// read-only store-by-store product coverage (Easy Orders catalogue vs Product Master vs AMB vs PMC vs Operator grid vs campaigns)
router.get('/coverage', asyncRoute(async (req, res) => res.json(await coverageAudit())));
router.get('/setup-grid', asyncRoute(async (req, res) => res.json(await setupGrid.buildSetupGrid())));
router.post('/setup-grid/validate', asyncRoute(async (req, res) => res.json(await setupGrid.validateGrid({ changes: req.body?.changes }))));
router.post('/setup-grid/preview', asyncRoute(async (req, res) => res.json(await setupGrid.previewGrid({ changes: req.body?.changes }))));
router.post('/setup-grid/apply', ADMIN, asyncRoute(async (req, res) => { const r = await setupGrid.applyGrid({ changes: req.body?.changes, skipInvalid: !!req.body?.skipInvalid, userId: req.user.id }); integrationCache.clear(); clearOperatorFactsCache(); res.json(r); }));
router.post('/setup-grid/recompute', asyncRoute(async (req, res) => res.json({ readiness: await setupGrid.recomputeReadiness({ productIds: req.body?.productIds }) })));
router.post('/setup-grid/shadow', asyncRoute(async (req, res) => res.json(await setupGrid.shadowForProducts({ productIds: req.body?.productIds }))));
router.put('/products/:productId/zero-order', ADMIN, asyncRoute(async (req, res) => {
  const r = await store.setProductOverride({ productId: req.params.productId, zeroOrder: req.body?.zeroOrder ?? null, userId: req.user.id });
  integrationCache.clear(); clearOperatorFactsCache(); res.status(r?.ok === false ? 400 : 200).json(r);
}));

// ---- overview / config -----------------------------------------------------------------------------------------------
// The ad accounts the owner can work on from the simple screen (connected one first). Report-only accounts are watched, never operated, so the screen leaves them out of its picker.
router.get('/accounts', asyncRoute(async (req, res) => {
  const { listViewAccounts } = await import('../services/amb/viewAccounts.js');
  const [va, settings] = await Promise.all([listViewAccounts(), getAmbSettings()]);
  const reportOnly = new Set((settings.ambReportOnlyAccountIds || []).map(String));
  res.json({ primaryId: va.primaryId, autoAll: settings.ambOperatorAllAccounts === true, accounts: va.accounts.map((a) => ({ ...a, reportOnly: reportOnly.has(String(a.id)) })) });
}));
// the "campaigns under watch" number needs the whole synced campaign list — far too heavy to rebuild on every 60-second refresh, and it only changes with a sync: cached 2 minutes per account
const monitoredCache = new TenantMap();
async function monitoredCount(acc) {
  const hit = monitoredCache.get(acc); if (hit && Date.now() - hit.at < 120_000) return hit.n;
  // ONE cheap read: the campaigns (ACTIVE / PAUSED) seen in the latest sync of this account — not the whole 60-day snapshot history the full campaign list rebuilds
  const last = await prisma.metaPerformanceSnapshot.findFirst({ where: { level: 'campaign', ad_account_id: acc }, orderBy: { snapshot_at: 'desc' }, select: { snapshot_at: true } });
  const n = last ? (await prisma.metaPerformanceSnapshot.findMany({ where: { level: 'campaign', ad_account_id: acc, campaign_status: { in: ['ACTIVE', 'PAUSED'] }, snapshot_at: { gte: new Date(last.snapshot_at.getTime() - 5 * 60_000) } }, distinct: ['campaign_id'], select: { campaign_id: true } })).length : 0;
  monitoredCache.set(acc, { at: Date.now(), n }); return n;
}
router.get('/overview', asyncRoute(async (req, res) => {
  const acc = await adAccountId();
  const monitored = acc ? await monitoredCount(acc) : null;
  res.json({ ...(await operatorOverview({ monitored })), writesLocked: store.metaWritesLocked(), scheduler: getOperatorSchedulerStatus(), connected: !!acc, control: await controlStatus() });
}));
router.get('/config', asyncRoute(async (req, res) => {
  const [config, settings] = await Promise.all([store.getOperatorConfig(), getAmbSettings()]);
  res.json({
    config, allowlist: { OPEN: !!settings.ambAllowAutoOpen, PAUSE: !!settings.ambAllowAutoPause, SCALE_UP: !!settings.ambAllowAutoScale && !!settings.ambAllowAutoBudgetIncrease, SCALE_DOWN: !!settings.ambAllowAutoBudgetDecrease },
    gate: await store.autopilotGate(), attestKeys: store.ATTEST_KEYS,
    meta: { lifecycle: LIFECYCLE, lifecycleLabels: LIFECYCLE_LABEL_AR, modes: store.OPERATOR_MODES, ruleModes: RULE_MODES, actions: ACTIONS, actionLabels: ACTION_LABEL_AR, windows: WINDOW_KEYS, windowLabels: WINDOW_LABEL_AR, fields: FIELDS, opsFor: OPS_FOR, precedence: PRECEDENCE, tags: store.CAMPAIGN_TAGS, defaults: { limits: store.DEFAULT_LIMITS, cooldowns: store.DEFAULT_COOLDOWNS } },
  });
}));
// ---- Inventory API feed (webhook + reconciliation): status, explicit mappings, per-product primary-source approval (ADMIN) — stock only, never touches Meta ------
router.get('/inventory', asyncRoute(async (req, res) => res.json({ ...(await inventoryOverview()), webhook: inventoryWebhookHealth })));
router.get('/inventory/compare/:productId', asyncRoute(async (req, res) => { const c = await compareManualVsApi(req.params.productId); if (!c) return res.status(404).json({ error: 'NOT_FOUND' }); res.json(c); }));
router.post('/inventory/links', ADMIN, asyncRoute(async (req, res) => res.json(await setInventoryLink({ kind: req.body?.kind, value: req.body?.value, productId: req.body?.productId, userId: req.user.id }))));
router.delete('/inventory/links', ADMIN, asyncRoute(async (req, res) => res.json(await removeInventoryLink({ kind: req.body?.kind, value: req.body?.value, userId: req.user.id }))));
router.put('/inventory/products/:productId/primary', ADMIN, asyncRoute(async (req, res) => { const r = await setInventoryPrimary({ productId: req.params.productId, on: req.body?.on === true, userId: req.user.id }); integrationCache.clear(); res.json({ ...r, compare: await compareManualVsApi(req.params.productId) }); }));
router.post('/inventory/reconcile', ADMIN, asyncRoute(async (req, res) => res.json(await runInventoryReconcile())));

// ---- Dynamic Budget Optimizer (SHADOW): policy (disabled by default), read-only account-wide preview, action history ------------------------------------------------
router.get('/budget-optimizer/policy', asyncRoute(async (req, res) => res.json({ policy: await getBudgetPolicy() })));
router.put('/budget-optimizer/policy', ADMIN, asyncRoute(async (req, res) => res.json({ policy: await setBudgetPolicy({ patch: req.body, userId: req.user.id }) })));
router.post('/budget-optimizer/preview', ADMIN, asyncRoute(async (req, res) => res.json(await evaluateBudgetOptimization({ persist: false, live: req.body?.live === true }))));
// the owner-approved budget execution: prepare ONE decision (needs mode APPROVAL + live Meta), then approve it through the normal POST /decisions/:id/approve (ADMIN).
router.post('/budget-optimizer/prepare', ADMIN, asyncRoute(async (req, res) => res.json(await prepareBudgetDecision({ campaignId: String(req.body?.campaignId || ''), entityId: req.body?.entityId ? String(req.body.entityId) : null, userId: req.user.id }))));
// ---- Daily Operations Center (جدول التشغيل اليومي): OPEN 00:00 / PAUSE 13:00 Africa/Cairo. Reads: ADMIN|MANAGER. Everything that selects, approves, cancels, excludes or configures: ADMIN. Opening a screen never executes anything.
// صلاحيات التنفيذ: reading = ADMIN|MANAGER; changing one = ADMIN + explicit confirm + audit. This route can never touch OPERATOR_ALLOW_META_WRITES (a deployment variable), the mode or the Auto toggles.
router.get('/execution-permissions', asyncRoute(async (req, res) => res.json(await getExecutionPermissions({}))));
router.put('/execution-permissions/:key', ADMIN, asyncRoute(async (req, res) => res.json(await setExecutionPermission({ key: req.params.key, on: req.body?.on, confirm: req.body?.confirm === true, userId: req.user.id }))));
router.get('/budget-caps', asyncRoute(async (req, res) => res.json({ caps: await getBudgetCaps() })));
router.put('/budget-caps', ADMIN, asyncRoute(async (req, res) => res.json({ caps: await setBudgetCaps({ caps: req.body?.caps, confirm: req.body?.confirm === true, userId: req.user.id }) })));
router.post('/smart-alerts/run', ADMIN, asyncRoute(async (req, res) => res.json(await runSmartAlerts({}))));
// 🧩 Product Rules — per-product operating policy (draft → ADMIN activation). Saving never changes behaviour.
// ---- «اقتصاديات المنتجات» (AMB V2): the board (read-only) + saving economics / CPA limits / a policy DRAFT (ADMIN) + a pure preview + the readiness check. Activation stays the existing gated /product-rules/:id/activate.
router.get('/product-economics', asyncRoute(async (req, res) => res.json(await PEC.getProductEconomicsBoard({ scope: req.query.scope === 'all' ? 'all' : 'six' }))));
router.get('/product-economics/:productId/readiness', asyncRoute(async (req, res) => res.json(await PEC.productReadinessCheck({ productId: req.params.productId }))));
router.put('/product-economics/:productId', ADMIN, asyncRoute(async (req, res) => res.json(await PEC.saveProductEconomics({ productId: req.params.productId, economics: req.body?.economics, cpaLimits: req.body?.cpaLimits, policyForm: req.body?.policy, userId: req.user.id }))));
router.post('/product-economics/:productId/preview', ADMIN, asyncRoute(async (req, res) => res.json(await PEC.previewProductForm({ productId: req.params.productId, economics: req.body?.economics, cpaLimits: req.body?.cpaLimits, policyForm: req.body?.policy }))));
router.get('/product-rules', asyncRoute(async (req, res) => res.json({ products: await PP.listProductRules({}) })));
// ---- التسعير الذكي (Smart Pricing): suggestions + analysis only. Nothing here changes a store / Easy Orders price, activates a rule, or touches Meta. Writes are ADMIN + explicit confirm.
const pricingPerfCache = new TenantMap(); // `${productId}` -> { at, windows }  (3 performance reads are not repeated on every keystroke)
async function pricingWindows(productId) {
  const hit = pricingPerfCache.get(String(productId)); if (hit && Date.now() - hit.at < 60_000) return hit.windows;
  const today = cairoDate(clockNow()); const back = (n) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
  const defs = [['last3', back(2)], ['last7', back(6)], ['last30', back(29)]]; const windows = [];
  for (const [key, from] of defs) {
    try { const p = await getProductPerformance({ productId, from, to: today }); windows.push({ key, spend: p.meta?.spend ?? 0, purchases: p.meta?.purchases ?? 0, metaState: p.meta?.dataState || null, cod: { dataState: p.easyOrders?.dataState, sample: p.easyOrders?.sample ?? 0, delivered: p.easyOrders?.delivered ?? null, deliveryRate: p.easyOrders?.deliveryRate ?? null } }); }
    catch { windows.push({ key, spend: 0, purchases: 0, metaState: 'UNAVAILABLE', cod: { dataState: 'NO_DATA', sample: 0, delivered: null, deliveryRate: null } }); }
  }
  pricingPerfCache.set(String(productId), { at: Date.now(), windows }); return windows;
}
router.get('/pricing/products', asyncRoute(async (req, res) => {
  const rules = await PP.listProductRules({}); const ids = rules.map((r) => r.productId);
  const aps = await prisma.ambProduct.findMany({ where: { product_id: { in: ids } }, select: { product_id: true, product_cost: true, shipping_cost: true, other_cost: true, target_cpa: true, actual_selling_price: true, suggested_selling_price: true } }); const by = new Map(aps.map((a) => [a.product_id, a]));
  res.json({ products: rules.map((r) => { const a = by.get(r.productId); const missing = []; if (!(a?.product_cost > 0)) missing.push('تكلفة الجملة'); if (a?.shipping_cost == null || a.shipping_cost === 0) missing.push('الشحن'); if (!(a?.target_cpa > 0)) missing.push('CPA المتوقع'); return { key: r.key, productId: r.productId, storeId: r.storeId, name: r.name, campaigns: r.campaignCount, purchases7: r.purchases7, cpa7: r.cpa7, currentPrice: a ? (a.actual_selling_price || a.suggested_selling_price || null) : null, economicsComplete: missing.length === 0, missing }; }) });
}));
router.get('/pricing/:productId', asyncRoute(async (req, res) => {
  const productId = Number(req.params.productId); const storeId = String(req.query.storeId || 'default'); if (!Number.isInteger(productId)) return res.status(400).json({ message: 'productId غير صالح.' });
  const prod = await prisma.product.findUnique({ where: { id: productId }, select: { id: true, product_name: true, store_id: true } }); if (!prod) return res.status(404).json({ message: 'المنتج غير موجود.' });
  const amb = await prisma.ambProduct.findUnique({ where: { product_id: productId } });
  const state = await SP.getPricingState({ productId, storeId: storeId || prod.store_id });
  res.json({ product: { id: prod.id, name: prod.product_name, storeId: prod.store_id }, economics: amb ? { productCost: amb.product_cost, shippingCost: amb.shipping_cost, packagingCost: amb.packaging_cost, otherCost: amb.other_cost, targetCpa: amb.target_cpa, maxCpa: amb.max_cpa, currentPrice: amb.actual_selling_price || amb.suggested_selling_price || null } : null, state, suggestedDefaults: SP.SUGGESTED_DEFAULTS });
}));
router.post('/pricing/compute', asyncRoute(async (req, res) => res.json(SP.computePricing(req.body?.inputs || {}))));
router.post('/pricing/:productId/analyze', asyncRoute(async (req, res) => {
  const productId = Number(req.params.productId); const computed = SP.computePricing(req.body?.inputs || {});
  const windows = computed.status === 'OK' ? await pricingWindows(productId) : [];
  const comparison = computed.status === 'OK' ? SP.compareWithActual({ expectedCpa: computed.inputs.expectedCpa, landed: computed.steps.landed, price: computed.steps.suggested, windows }) : [];
  res.json({ computed, comparison, recommendations: SP.buildRecommendations({ computed, comparison, currentPrice: computed.inputs?.currentPrice ?? null }), dataNote: 'Meta purchases ≠ أوردرات مسلّمة. CPA المسلّم يظهر فقط مع بيانات COD كافية وموثوقة.' });
}));
router.put('/pricing/:productId/draft', ADMIN, asyncRoute(async (req, res) => res.json(await SP.savePricingDraft({ productId: Number(req.params.productId), storeId: String(req.body?.storeId || 'default'), inputs: req.body?.inputs || {}, userId: req.user.id }))));
router.post('/pricing/:productId/approve', ADMIN, asyncRoute(async (req, res) => res.json(await SP.approvePrice({ productId: Number(req.params.productId), storeId: String(req.body?.storeId || 'default'), inputs: req.body?.inputs || {}, price: req.body?.price, confirm: req.body?.confirm, userId: req.user.id }))));
router.post('/pricing/:productId/rules-preview', ADMIN, asyncRoute(async (req, res) => res.json(await SP.previewApplyToRules({ productId: Number(req.params.productId), storeId: String(req.body?.storeId || 'default'), inputs: req.body?.inputs || {}, PP }))));
router.post('/pricing/:productId/rules-apply', ADMIN, asyncRoute(async (req, res) => res.json(await SP.applyToRules({ productId: Number(req.params.productId), storeId: String(req.body?.storeId || 'default'), inputs: req.body?.inputs || {}, fields: req.body?.fields, confirm: req.body?.confirm, userId: req.user.id, PP, ambProducts: AMBP }))));

router.get('/product-rules/:productId', asyncRoute(async (req, res) => res.json(await PP.getProductPolicy({ productId: Number(req.params.productId), storeId: req.query.store || 'default' }))));
router.put('/product-rules/:productId/draft', ADMIN, asyncRoute(async (req, res) => res.json(await PP.saveDraft({ productId: Number(req.params.productId), storeId: req.body?.storeId || 'default', policy: req.body?.policy, userId: req.user.id }))));
router.post('/product-rules/:productId/activate', ADMIN, asyncRoute(async (req, res) => res.json(await PP.activatePolicy({ productId: Number(req.params.productId), storeId: req.body?.storeId || 'default', confirm: req.body?.confirm === true, confirmAutomatic: req.body?.confirmAutomatic === true, userId: req.user.id }))));
router.post('/product-rules/:productId/deactivate', ADMIN, asyncRoute(async (req, res) => res.json(await PP.deactivatePolicy({ productId: Number(req.params.productId), storeId: req.body?.storeId || 'default', confirm: req.body?.confirm === true, userId: req.user.id }))));
router.post('/product-rules/copy', ADMIN, asyncRoute(async (req, res) => res.json(await PP.copyPolicy({ from: req.body?.from, to: req.body?.to || [], userId: req.user.id }))));
router.post('/product-rules/:productId/preview', ADMIN, asyncRoute(async (req, res) => { const list = await PP.listProductRules({}); const p = list.find((x) => x.productId === Number(req.params.productId) && x.storeId === (req.body?.storeId || 'default')) || list.find((x) => x.productId === Number(req.params.productId)); res.json(PP.previewPolicy({ policy: req.body?.policy, campaigns: p?.campaigns || [], globalPolicy: await getBudgetPolicy() })); }));
router.get('/execution-history/summary', asyncRoute(async (req, res) => res.json(await todaySummary({ now: clockNow() }))));
router.get('/execution-history', asyncRoute(async (req, res) => res.json(await listExecutionHistory({ limit: req.query.limit, type: req.query.type || null, final: req.query.final || null }))));
router.get('/campaign-metrics', asyncRoute(async (req, res) => { const w = parseWindow({ from: req.query.from, to: req.query.to, days: req.query.days, today: cairoDate(clockNow()) }); const ids = String(req.query.ids || '').split(',').filter(Boolean); res.json({ window: w, metrics: await campaignWindowMetrics({ campaignIds: ids, from: w.from, to: w.to }) }); }));
router.get('/campaign-board', asyncRoute(async (req, res) => res.json(await buildCampaignBoard({ now: clockNow() }))));
router.get('/product-images', asyncRoute(async (req, res) => res.json({ images: await productImages(String(req.query.ids || '').split(',')) })));
router.get('/approvals', asyncRoute(async (req, res) => res.json(await listApprovals({}))));
router.post('/approvals/bulk-preview', ADMIN, asyncRoute(async (req, res) => res.json(await bulkPreview({ ids: req.body?.decisionIds }))));
// bulk approval: only low-risk actions that passed every check; the owner must confirm the EXACT count and exposed budget the server computed; a snapshot is saved; each campaign is re-validated live at its own execution
router.post('/approvals/bulk', ADMIN, asyncRoute(async (req, res) => {
  const pv = await bulkPreview({ ids: req.body?.decisionIds });
  if (!pv.ok) return res.status(409).json({ ok: false, message: 'الموافقة الجماعية مش متاحة', blockers: pv.blockers, preview: pv });
  const c = req.body?.confirm || {};
  if (Number(c.count) !== pv.count || Math.abs(Number(c.exposedBudget) - pv.exposedBudget) >= 1) return res.status(400).json({ ok: false, message: 'لازم تأكد عدد الحملات والميزانية المعرضة للصرف بالأرقام الصحيحة', preview: pv });
  res.json(await bulkApprove({ decisionIds: pv.items.map((i) => i.id), confirmedIds: pv.items.map((i) => i.id), userId: req.user.id }));
}));
router.get('/status-bar', asyncRoute(async (req, res) => res.json(await statusBar({}))));
router.get('/brief', asyncRoute(async (req, res) => res.json(await buildOperatorBrief({ force: req.query.fresh === '1' }))));
router.get('/monitoring', asyncRoute(async (req, res) => res.json({ actions: await listMonitoredActions({ limit: req.query.limit, days: req.query.days }) })));
router.get('/production-readiness', asyncRoute(async (req, res) => res.json(await buildProductionReadiness({}))));
// ---- «الفتح حسب CPA»: a saved, versioned opening policy. Saving ≠ enabling; neither opens a campaign. Preparing only SELECTS (approval + live revalidation are unchanged).
router.get('/daily-plan/open-cpa', asyncRoute(async (req, res) => res.json(await daily.getOpenCpaOverview({ now: clockNow(), lite: req.query.lite === '1' }))));
router.put('/daily-plan/open-cpa', ADMIN, asyncRoute(async (req, res) => { const r = await OC.saveOpenCpaPolicy({ patch: req.body || {}, userId: req.user.id, now: clockNow() }); const reconcile = r.changed ? await daily.reconcileOpenCpaPlans({ userId: req.user.id, now: clockNow() }) : null; res.json({ ...r, reconcile }); }));
// read-only: what blocks the unattended opening right now + which products are cleared to run without a click; and «إيه اللي اتفتح» (JSON + CSV of the same rows)
router.get('/daily-plan/open-cpa/automatic-status', asyncRoute(async (req, res) => res.json(await daily.getOpenCpaAutomaticStatus())));
router.get('/daily-plan/open-cpa/report', asyncRoute(async (req, res) => res.json(await openCpaReport({ from: req.query.from || null, to: req.query.to || null, now: clockNow() }))));
router.post('/daily-plan/open-cpa/report/export', ADMIN, asyncRoute(async (req, res) => { const r = await openCpaReportCsv({ from: req.body?.from || null, to: req.body?.to || null, now: clockNow() }); res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="${r.filename}"`); res.setHeader('X-Row-Count', String(r.count)); res.send(r.csv); }));
router.post('/daily-plan/open-cpa/enable', ADMIN, asyncRoute(async (req, res) => res.json(await OC.setOpenCpaEnabled({ enabled: req.body?.enabled, confirm: req.body?.confirm, userId: req.user.id, now: clockNow() }))));
router.post('/daily-plan/open-cpa/prepare', ADMIN, asyncRoute(async (req, res) => res.json(await daily.prepareOpenCpaMatches({ planId: req.body?.planId, userId: req.user.id, reselect: Array.isArray(req.body?.reselect) ? req.body.reselect : [], confirmSpecial: req.body?.confirmSpecial === true, now: clockNow() }))));
// ---- Integration Layer: one versioned policy view per product / campaign, the link map and a live health check (read-only)
router.get('/integration/map', asyncRoute(async (req, res) => res.json(INT.INTEGRATION_MAP)));
router.get('/integration/health', asyncRoute(async (req, res) => res.json(await INT.integrationHealth({ now: clockNow(), simulated: isTestClock() }))));
router.get('/integration/resolve', asyncRoute(async (req, res) => res.json(await INT.resolvePolicy({ campaignId: req.query.campaignId ? String(req.query.campaignId) : null, productId: req.query.productId ? Number(req.query.productId) : null, storeId: req.query.storeId ? String(req.query.storeId) : null, now: clockNow() }))));
router.get('/daily-plan/overview', asyncRoute(async (req, res) => res.json(await daily.getDailyOverview({ now: clockNow(), lite: req.query.lite === '1' }))));
router.get('/daily-plan/due', asyncRoute(async (req, res) => res.json({ now: clockNow(), testClock: isTestClock(), popups: await daily.getDuePopups({ now: clockNow() }) })));
router.get('/daily-plan/preview-tomorrow', asyncRoute(async (req, res) => res.json(await daily.previewTomorrow({ now: clockNow() }))));
router.get('/daily-plan/config', asyncRoute(async (req, res) => res.json(await daily.getDailyPlanConfig())));
router.put('/daily-plan/config', ADMIN, asyncRoute(async (req, res) => res.json(await daily.setDailyPlanConfig({ patch: req.body, userId: req.user.id }))));
router.get('/daily-plan/:id', asyncRoute(async (req, res) => { const plan = await daily.getPlanById(req.params.id); if (!plan) return res.status(404).json({ error: 'الخطة غير موجودة.' }); res.json({ plan, audit: await daily.planAudit(plan.id) }); }));
router.post('/daily-plan/new', ADMIN, asyncRoute(async (req, res) => { const r = daily.startOneOffPlan({ type: req.body?.type, only: Array.isArray(req.body?.only) ? req.body.only : null, userId: req.user.id, now: clockNow() }); res.status(r.already ? 200 : 202).json({ started: r.started, already: !!r.already, variant: r.variant }); }));
router.post('/daily-plan/:id/preview-execution', ADMIN, asyncRoute(async (req, res) => res.json(await daily.previewExecution({ planId: req.params.id, now: clockNow() }))));
router.post('/daily-plan/prepare', ADMIN, asyncRoute(async (req, res) => { const { type, date } = req.body || {}; const now = clockNow(); const out = await daily.preparePlan({ type, date: date || (await import('../services/amb/dailyPlanTime.js')).cairoDate(now), now, simulated: isTestClock(), userId: req.user.id, variant: req.body?.variant || null, only: Array.isArray(req.body?.only) ? req.body.only : null }); res.json({ created: out.created, plan: await daily.getPlanById(out.plan.id) }); }));
router.put('/daily-plan/:id/selection', ADMIN, asyncRoute(async (req, res) => res.json(await daily.updateSelection({ planId: req.params.id, selections: req.body?.selections, special: req.body?.special || [], userId: req.user.id, now: clockNow(), lite: req.query.lite === '1' }))));
router.post('/daily-plan/:id/approve', ADMIN, asyncRoute(async (req, res) => res.json(await daily.approvePlan({ planId: req.params.id, userId: req.user.id, now: clockNow(), confirm: req.body?.confirm || null }))));
router.post('/daily-plan/:id/cancel', ADMIN, asyncRoute(async (req, res) => res.json(await daily.cancelPlan({ planId: req.params.id, userId: req.user.id, reason: req.body?.reason || null, now: clockNow() }))));
router.post('/daily-plan/:id/dismiss', ADMIN, asyncRoute(async (req, res) => res.json(await daily.dismissPopup({ planId: req.params.id, userId: req.user.id }))));
router.post('/daily-plan/exclude', ADMIN, asyncRoute(async (req, res) => res.json(await daily.excludeCampaign({ campaignId: String(req.body?.campaignId || ''), scope: req.body?.scope || 'DAY', label: req.body?.label || null, userId: req.user.id, now: clockNow() }))));
router.post('/daily-plan/protect', ADMIN, asyncRoute(async (req, res) => res.json(await daily.protectWinner({ campaignId: String(req.body?.campaignId || ''), label: req.body?.label || null, userId: req.user.id }))));
router.post('/daily-plan/halt', ADMIN, asyncRoute(async (req, res) => res.json(await daily.setDailyPlanConfig({ patch: { halted: req.body?.halted !== false }, userId: req.user.id }))));
// virtual clock: honoured ONLY when DAILY_PLAN_ALLOW_TEST_CLOCK=1 (never set in production); plans made under it are flagged simulated and can never execute
router.put('/daily-plan/test-clock', ADMIN, asyncRoute(async (req, res) => { if (!testClockAllowed()) return res.status(403).json({ error: 'الساعة الافتراضية مقفولة في البيئة دي.' }); const t = setTestClock(req.body?.at || null); res.json({ testClock: t }); }));
router.get('/budget-optimizer/history', asyncRoute(async (req, res) => res.json({ history: await budgetActionHistory({ campaignId: req.query.campaignId || null, limit: req.query.limit }) })));

// global control strip (MANUAL / SHADOW / APPROVAL / AUTOPILOT + Pause/Open/Scale/Budget permissions). Toggles are ADMIN-only and never execute anything by themselves.
router.get('/control', asyncRoute(async (req, res) => res.json(await controlStatus())));
router.put('/auto-actions', ADMIN, asyncRoute(async (req, res) => res.json(await setAutoActions({ patch: req.body, userId: req.user.id }))));
router.put('/mode', ADMIN, asyncRoute(async (req, res) => res.json(await store.setOperatorMode({ mode: req.body?.mode, userId: req.user.id, confirmAutopilot: req.body?.confirmAutopilot === true }))));
router.post('/emergency-stop', asyncRoute(async (req, res) => { const reason = req.body?.reason || null; const out = await store.setEmergencyStop({ on: true, reason, userId: req.user.id }); await notifyEmergencyStop({ on: true, reason }); res.json(out); }));
router.delete('/emergency-stop', ADMIN, asyncRoute(async (req, res) => res.json(await store.setEmergencyStop({ on: false, userId: req.user.id }))));
router.put('/limits', ADMIN, asyncRoute(async (req, res) => res.json(await store.updateOperatorLimits({ limits: req.body?.limits, cooldowns: req.body?.cooldowns, schedule: req.body?.schedule, storeLimits: req.body?.storeLimits, userId: req.user.id }))));

// ---- decisions -------------------------------------------------------------------------------------------------------
router.get('/decisions', asyncRoute(async (req, res) => {
  const { bucket, status, action, store: st, limit } = req.query;
  res.json({ decisions: await listDecisions({ bucket: bucket || 'today', status: status || null, action: action || null, store: st || null, limit }) });
}));
router.get('/decisions/:id', asyncRoute(async (req, res) => {
  const row = await prisma.ambOperatorDecision.findUnique({ where: { id: Number(req.params.id) } });
  if (!row) return res.status(404).json({ error: 'القرار غير موجود.' });
  res.json({ decision: shapeDecision(row) });
}));
router.post('/decisions/:id/approve', ADMIN, asyncRoute(async (req, res) => res.json(await approveDecision({ decisionId: req.params.id, userId: req.user.id }))));
router.post('/decisions/:id/preview', ADMIN, asyncRoute(async (req, res) => res.json(await previewDecision({ decisionId: req.params.id }))));
router.post('/decisions/:id/reject', ADMIN, asyncRoute(async (req, res) => res.json(await rejectDecision({ decisionId: req.params.id, userId: req.user.id, reason: req.body?.reason || null }))));
router.post('/decisions/:id/snooze', ADMIN, asyncRoute(async (req, res) => res.json(await snoozeDecision({ decisionId: req.params.id, hours: req.body?.hours }))));
router.post('/decisions/:id/rollback', ADMIN, asyncRoute(async (req, res) => res.json({ rollback: shapeDecision(await prepareRollback({ decisionId: req.params.id, reason: req.body?.reason || 'MANUAL' })) })));

// ---- evaluation ------------------------------------------------------------------------------------------------------
/** Runs one evaluation pass now. persist=false (default) is a pure preview. Persisting never executes in SHADOW/APPROVAL. */
router.post('/evaluate', ADMIN, asyncRoute(async (req, res) => {
  const persist = req.body?.persist === true;
  if (req.body?.refresh === true) clearOperatorFactsCache();
  const r = await evaluateOperator({ persist, autoExecute: persist });
  res.json({ ...r, candidates: r.candidates.slice(0, 300) });
}));
router.post('/tick', ADMIN, asyncRoute(async (req, res) => res.json(await runOperatorTick())));
router.get('/shadow-report', asyncRoute(async (req, res) => res.json(await shadowReport({ days: Math.min(Number(req.query.days) || 7, 60) }))));

async function legacySummary() { return {}; } // kept so older clients reading summary.blockedByCode keep working

// ---- rules -----------------------------------------------------------------------------------------------------------
router.get('/rules', asyncRoute(async (req, res) => { const rules = await store.listRules(); res.json({ rules, conflicts: detectRuleConflicts(rules) }); }));
router.post('/rules/validate', asyncRoute(async (req, res) => res.json({ validation: validateRule(req.body?.rule), conflicts: detectRuleConflicts([...(await store.listRules()), { ...(req.body?.rule || {}), id: -1, enabled: true }]).filter((c) => c.a === -1 || c.b === -1) })));
router.post('/rules/parse', asyncRoute(async (req, res) => {
  const p = parseArabicRule(req.body?.text);
  res.json({ ...p, validation: p.rule ? validateRule(p.rule) : null, requiresConfirmation: true });
}));
/** Simulation: evaluates a DRAFT (or saved) rule against the live world with persist=false — zero writes. */
router.post('/rules/simulate', asyncRoute(async (req, res) => {
  const draft = req.body?.rule;
  const v = validateRule(draft);
  if (!v.ok) return res.status(400).json({ error: 'القاعدة فيها أخطاء.', validation: v });
  const r = await whatWillHappen({ rules: [{ ...draft, id: draft.id ?? -1, enabled: true, priority: draft.priority ?? 100, cooldown_hours: draft.cooldown_hours ?? 24, mode: draft.mode || 'SHADOW' }] });
  res.json({ ...r, summary: { ...r.summary, ...(await legacySummary(draft)) } });
}));
router.post('/rules', ADMIN, asyncRoute(async (req, res) => {
  const out = await store.saveRule({ rule: req.body?.rule, userId: req.user.id });
  res.status(out.ok ? 201 : 400).json(out.ok ? out : { ...out, error: 'INVALID_RULE', message: out.validation?.errors?.[0]?.message || 'القاعدة فيها أخطاء.' });
}));
router.put('/rules/:id', ADMIN, asyncRoute(async (req, res) => {
  const out = await store.saveRule({ id: req.params.id, rule: req.body?.rule, userId: req.user.id });
  res.status(out.ok ? 200 : 400).json(out.ok ? out : { ...out, error: 'INVALID_RULE', message: out.validation?.errors?.[0]?.message || 'القاعدة فيها أخطاء.' });
}));
router.post('/rules/:id/enabled', ADMIN, asyncRoute(async (req, res) => {
  const out = await store.setRuleEnabled({ id: req.params.id, enabled: req.body?.enabled === true, userId: req.user.id });
  res.status(out.ok ? 200 : 400).json(out.ok ? out : { ...out, error: 'INVALID_RULE', message: out.validation?.errors?.[0]?.message || 'القاعدة فيها أخطاء.' });
}));
router.delete('/rules/:id', ADMIN, asyncRoute(async (req, res) => res.json(await store.deleteRule({ id: req.params.id, userId: req.user.id }))));

// ---- exceptions / tags / product economics ---------------------------------------------------------------------------
router.get('/exceptions', asyncRoute(async (req, res) => res.json({ exceptions: await store.listExceptions({}), types: store.EXCEPTION_TYPES, scopes: store.SCOPE_TYPES })));
router.post('/exceptions', ADMIN, asyncRoute(async (req, res) => {
  const b = req.body || {};
  res.status(201).json({ exception: await store.addException({ storeId: b.storeId || null, scopeType: b.scopeType, scopeId: b.scopeId, scopeLabel: b.scopeLabel || null, types: b.types, reason: b.reason || null, ttlHours: b.ttlHours ?? null, userId: req.user.id }) });
}));
router.delete('/exceptions/:id', ADMIN, asyncRoute(async (req, res) => res.json(await store.removeException({ id: req.params.id, userId: req.user.id }))));
router.get('/campaigns', asyncRoute(async (req, res) => {
  const acc = await adAccountId();
  if (!acc) return res.json({ campaigns: [], connected: false });
  const [list, tags] = await Promise.all([listCampaignsFromSnapshots({ adAccountId: acc }), store.loadCampaignTags(acc)]);
  res.json({ connected: true, campaigns: list.filter((c) => ['ACTIVE', 'PAUSED'].includes(c.status)).map((c) => ({ ...c, tag: tags.get(c.id)?.tag || null, testing: tags.get(c.id)?.testing || null })) });
}));
router.put('/campaigns/:id/tag', ADMIN, asyncRoute(async (req, res) => {
  const acc = await adAccountId();
  if (!acc) return res.status(400).json({ error: 'اربط حساب Meta الأول.' });
  const b = req.body || {};
  res.json({ tag: await store.setCampaignTag({ adAccountId: acc, campaignId: req.params.id, storeId: b.storeId || null, productId: b.productId ?? null, tag: b.tag ?? null, testing: b.testing || null, userId: req.user.id }) });
}));
router.get('/product-config/:productId', asyncRoute(async (req, res) => {
  const p = await prisma.product.findUnique({ where: { id: Number(req.params.productId) }, select: { id: true, store_id: true, product_name: true, selling_price: true, product_cost: true, shipping_cost: true, packaging_cost: true, other_cost: true } });
  if (!p) return res.status(404).json({ error: 'المنتج غير موجود.' });
  res.json({ product: p, config: await store.getProductConfig(p.id, p.store_id) });
}));
router.put('/product-config/:productId', ADMIN, asyncRoute(async (req, res) => {
  const p = await prisma.product.findUnique({ where: { id: Number(req.params.productId) }, select: { id: true, store_id: true } });
  if (!p) return res.status(404).json({ error: 'المنتج غير موجود.' });
  res.json({ config: await store.upsertProductConfig({ productId: p.id, storeId: p.store_id, patch: req.body || {}, userId: req.user.id }) });
}));

// ---- command center --------------------------------------------------------------------------------------------------
router.post('/command', asyncRoute(async (req, res) => res.json(await interpretCommand(req.body?.text))));

// =====================================================================================================================
// Setup layer: readiness, product profile, mapping center, bulk setup, wizard (spec 56–63, 117)
// =====================================================================================================================
router.get('/readiness', asyncRoute(async (req, res) => res.json({ products: await readiness.readinessList({ heavy: req.query.heavy === '1' }) })));
router.get('/global-readiness', asyncRoute(async (req, res) => res.json(await readiness.globalReadiness({ heavy: req.query.heavy === '1', adAccountId: await adAccountId() }))));
router.get('/wizard', asyncRoute(async (req, res) => res.json(await readiness.setupWizard({ adAccountId: await adAccountId(), heavy: req.query.heavy === '1' }))));
router.get('/products/:productId/profile', asyncRoute(async (req, res) => res.json(await readiness.getProductProfile({ productId: req.params.productId, heavy: req.query.heavy === '1' }))));
router.put('/products/:productId/profile', ADMIN, asyncRoute(async (req, res) => res.json(await readiness.saveProductProfile({ productId: req.params.productId, patch: req.body || {}, userId: req.user.id }))));

router.get('/mapping', asyncRoute(async (req, res) => res.json(await readiness.mappingCenter({ adAccountId: await adAccountId() }))));
router.post('/mapping/confirm', ADMIN, asyncRoute(async (req, res) => {
  const acc = await adAccountId(); if (!acc) return res.status(400).json({ error: 'NO_META', message: 'اربط حساب Meta الأول.' });
  const b = req.body || {}; if (!b.campaignId || !b.ambProductId) return res.status(400).json({ error: 'BAD_REQUEST', message: 'campaignId و ambProductId مطلوبين.' });
  await readiness.confirmMapping({ adAccountId: acc, campaignId: String(b.campaignId), campaignName: b.campaignName || null, ambProductId: b.ambProductId, userId: req.user.id });
  res.json({ ok: true });
}));
router.delete('/mapping/:campaignId', ADMIN, asyncRoute(async (req, res) => { const acc = await adAccountId(); if (!acc) return res.status(400).json({ error: 'NO_META', message: 'اربط حساب Meta الأول.' }); res.json(await readiness.unmapCampaign({ adAccountId: acc, campaignId: req.params.campaignId, userId: req.user.id })); }));
router.post('/mapping/exclude', ADMIN, asyncRoute(async (req, res) => { const b = req.body || {}; if (!b.campaignId) return res.status(400).json({ error: 'BAD_REQUEST', message: 'campaignId مطلوب.' }); res.json(await readiness.excludeCampaign({ campaignId: String(b.campaignId), campaignName: b.campaignName || null, exclude: b.exclude !== false, reason: b.reason || null, userId: req.user.id })); }));
router.post('/mapping/confirm-family', ADMIN, asyncRoute(async (req, res) => {
  const acc = await adAccountId(); if (!acc) return res.status(400).json({ error: 'NO_META', message: 'اربط حساب Meta الأول.' });
  const b = req.body || {}; if (!Array.isArray(b.campaignIds) || !b.campaignIds.length || !b.ambProductId) return res.status(400).json({ error: 'BAD_REQUEST', message: 'campaignIds و ambProductId مطلوبين.' });
  const r = await readiness.confirmFamily({ adAccountId: acc, campaignIds: b.campaignIds.map(String), ambProductId: b.ambProductId, userId: req.user.id });
  integrationCache.clear(); res.status(r.ok === false ? 400 : 200).json(r);
}));
// mapping health by campaign FAMILY (VERIFIED / SUGGESTED / UNMAPPED / CONFLICT / EXTERNAL_STORE) — read-only
router.get('/mapping/health', asyncRoute(async (req, res) => res.json(await mappingHealthReport({ adAccountId: await adAccountId() }))));
// landing-page evidence with the evidence hierarchy + conflict detection. dry-run unless apply=true; apply writes ONLY mapping rows (and an AMB record only with createAmb=true)
router.post('/mapping/analyze-landing', ADMIN, asyncRoute(async (req, res) => {
  const acc = await adAccountId(); if (!acc) return res.status(400).json({ error: 'NO_META', message: 'اربط حساب Meta الأول.' });
  const b = req.body || {}; const r = await analyzeLandingEvidence({ adAccountId: acc, apply: b.apply === true, createAmb: b.createAmb === true, includeHumanVerified: false, maxCampaigns: Math.min(Math.max(Number(b.maxCampaigns) || 40, 1), 60), userId: req.user.id }); // bounded per call (Meta + page reads): the scope is processed in chunks
  if (b.apply === true) { clearOperatorFactsCache(); integrationCache.clear(); }
  res.json(r);
}));
router.post('/mapping/suggest', ADMIN, asyncRoute(async (req, res) => { const acc = await adAccountId(); if (!acc) return res.status(400).json({ error: 'NO_META', message: 'اربط حساب Meta الأول.' }); res.json(await readiness.persistDeterministicSuggestions({ adAccountId: acc, userId: req.user.id })); }));

router.get('/import/template', asyncRoute(async (req, res) => { res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', 'attachment; filename="operator-product-setup.csv"'); res.send('\uFEFF' + await readiness.bulkSetupTemplate()); }));
router.post('/import/preview', ADMIN, asyncRoute(async (req, res) => res.json(await readiness.previewBulkSetup({ csv: req.body?.csv }))));
router.post('/import/apply', ADMIN, asyncRoute(async (req, res) => res.json(await readiness.applyBulkSetup({ csv: req.body?.csv, skipInvalid: req.body?.skipInvalid === true, userId: req.user.id }))));

// =====================================================================================================================
// Rules: templates, dry run, audit
// =====================================================================================================================
router.get('/templates', asyncRoute(async (req, res) => res.json({ templates: listTemplates() })));
router.post('/templates/:key/instantiate', asyncRoute(async (req, res) => res.json(instantiateTemplate(req.params.key, req.body?.params || {}))));
router.post('/rules/:id/dry-run', asyncRoute(async (req, res) => {
  const rule = (await store.listRules()).find((r) => r.id === Number(req.params.id));
  if (!rule) return res.status(404).json({ error: 'NOT_FOUND', message: 'القاعدة غير موجودة.' });
  res.json(await whatWillHappen({ rules: [{ ...rule, enabled: true }] }));
}));
router.get('/audit', asyncRoute(async (req, res) => res.json({ entries: await ruleAuditLog({ ruleId: req.query.ruleId ?? null, limit: Number(req.query.limit) || 100 }) })));

// =====================================================================================================================
// Decisions: events, retry, bulk approval; operations: what-will-happen, health, performance, brief, Autopilot gate
// =====================================================================================================================
router.get('/decisions/:id/events', asyncRoute(async (req, res) => res.json({ events: await decisionEvents(req.params.id) })));
router.post('/decisions/:id/retry', ADMIN, asyncRoute(async (req, res) => res.json(await retryFailedDecision({ decisionId: req.params.id, userId: req.user.id }))));
router.post('/decisions/bulk-approve', ADMIN, asyncRoute(async (req, res) => res.json(await bulkApprove({ decisionIds: req.body?.decisionIds, confirmedIds: req.body?.confirmedIds, userId: req.user.id }))));
router.post('/what-will-happen', asyncRoute(async (req, res) => res.json(await whatWillHappen({}))));
router.get('/health', asyncRoute(async (req, res) => res.json(await operatorHealth({ scheduler: getOperatorSchedulerStatus() }))));
router.get('/performance', asyncRoute(async (req, res) => res.json({ ...(await performanceReport({ days: Math.min(Number(req.query.days) || 30, 180) })), executed: await executedWithOutcomes({ days: Math.min(Number(req.query.days) || 14, 90) }) })));
// the legacy «مركز التحكم» tab shape (did / needsApproval / blocked …). It used to be registered as a SECOND '/brief' that Express never reached (the first '/brief' wins), so that tab failed with «Cannot read properties of undefined».
router.get('/ops-brief', asyncRoute(async (req, res) => res.json(await dailyBrief({ adAccountId: await adAccountId() }))));
router.get('/autopilot-gate', asyncRoute(async (req, res) => res.json({ gate: await store.autopilotGate(), attestKeys: store.ATTEST_KEYS })));
router.post('/autopilot-gate/attest', ADMIN, asyncRoute(async (req, res) => { await store.attestAutopilot({ keys: req.body?.keys, userId: req.user.id }); res.json({ gate: await store.autopilotGate() }); }));
router.delete('/autopilot-gate/attest', ADMIN, asyncRoute(async (req, res) => { await store.revokeAttestations({ userId: req.user.id }); res.json({ gate: await store.autopilotGate() }); }));

// ---- 2026-10-11: pause policy · automation engine · AUTOMATIC readiness / activation summary · MANUAL operations -----------------------------------------------------------------------------------
router.get('/pause-policy', asyncRoute(async (req, res) => { const p = await PAUSEP.getPausePolicy(); res.json({ policy: { ...p, history: p.history.slice(-10).reverse() }, active: PAUSEP.pausePolicyActive(p), precedence: PAUSEP.PRECEDENCE_AR, triggers: PAUSEP.TRIGGER_AR }); }));
router.put('/pause-policy', ADMIN, asyncRoute(async (req, res) => res.json(await PAUSEP.savePausePolicy({ patch: req.body || {}, userId: req.user.id }))));
router.post('/pause-policy/enable', ADMIN, asyncRoute(async (req, res) => res.json(await PAUSEP.setPausePolicyEnabled({ enabled: req.body?.enabled, confirm: req.body?.confirm, userId: req.user.id }))));
router.get('/automation/status', asyncRoute(async (req, res) => { const cfg = await store.getOperatorConfig(); const dcfg = await daily.getDailyPlanConfig(); const pause = await PAUSEP.getPausePolicy(); const open = await OC.getOpenCpaPolicy();
  const since = new Date(Date.now() - 24 * 3_600_000); const rows = await prisma.ambOperatorDecision.groupBy({ by: ['status'], where: { rule_name: { startsWith: 'AUTO:' }, created_at: { gte: since } }, _count: true });
  res.json({ mode: cfg.mode === 'OFF' ? 'MANUAL' : cfg.mode, emergencyStop: cfg.emergency_stop, writesLocked: cfg.writesLocked, permissions: cfg.execPermissions, scheduledExecution: dcfg.scheduledExecution.enabled, queueHalted: dcfg.halted, lastTick: AUTO.getAutomationStatus().lastRun, operatorScheduler: getOperatorSchedulerStatus(),
    policies: { open: { enabled: open.enabled, version: open.version, approvedVersion: open.approved?.version ?? null }, pause: { enabled: pause.enabled, version: pause.version, approvedVersion: pause.approved?.version ?? null, active: PAUSEP.pausePolicyActive(pause), scheduledClose: pause.scheduledClose.enabled } }, last24h: Object.fromEntries(rows.map((r) => [r.status, r._count])) }); }));
router.get('/automation/candidates', ADMIN, asyncRoute(async (req, res) => { const r = await AUTO.evaluateAutomation({ now: clockNow(), live: false }); res.json({ ...r, candidates: r.candidates.map((c) => ({ key: c.key, kind: c.kind, kindLabel: AUTO.KIND_LABEL[c.kind], action: c.action, campaignId: c.campaignId, campaignName: c.campaignName, productId: c.productId, productName: c.productName, productMode: c.productMode, effective: c.effective, canExecuteNow: c.canExecuteNow, permission: c.permission, permissionOn: c.permissionOn, fromBudget: c.fromBudget, toBudget: c.toBudget, reason: c.reason, blockers: c.blockers, autoBlockers: c.autoBlockers })) }); }));
router.post('/automation/tick', ADMIN, asyncRoute(async (req, res) => { if (req.body?.confirm !== true) return res.status(400).json({ message: 'تشغيل دورة الأتمتة يدويًا محتاج تأكيد صريح — نفس بوابات الأمان بتتطبق.', code: 'CONFIRM_REQUIRED' }); res.json(await AUTO.runAutomationTick({ now: new Date() })); }));
router.get('/automation/readiness', asyncRoute(async (req, res) => { const m = await AREADY.automationReadinessMap(); res.json({ products: [...m.values()], required: AREADY.REQUIRED_KEYS }); }));
router.get('/automation/readiness/:productId', asyncRoute(async (req, res) => res.json(await AREADY.productAutomationReadiness({ productId: Number(req.params.productId), storeId: req.query.storeId || null }))));
router.get('/automation/activation-summary/:productId', asyncRoute(async (req, res) => res.json(await AREADY.activationSummary({ productId: Number(req.params.productId), storeId: req.query.storeId || null }))));
router.get('/automation/activation-sheet/:productId', ADMIN, asyncRoute(async (req, res) => res.json(await ASHEET.activationSheet({ productId: Number(req.params.productId), storeId: req.query.storeId || null })))); // read-only: confirmed values, CPA mapping PROPOSAL, campaign performance, live open candidates, missing decisions
// ---- daily zero-order spend check (policy: versioned + approved separately; preview = read-only on today's data; the check time only decides WHEN conditions are checked)
const zsView = async () => { const policy = await ZS.getZeroSpendPolicy(); const date = cairoDate(clockNow()); const marker = await prisma.ambOperatorEvent.findFirst({ where: { kind: 'ZERO_SPEND_CHECK', campaign_id: `zs:${date}` } }); return { policy, active: ZS.zeroSpendActive(policy), summary: ZS.describePolicy(policy), today: { date, checked: !!marker, result: marker ? JSON.parse(marker.data_json || '{}') : null, checkAt: dueAtTime(date, policy.checkTime).toISOString() } }; };
router.get('/zero-spend/policy', asyncRoute(async (req, res) => res.json(await zsView())));
router.put('/zero-spend/policy', ADMIN, asyncRoute(async (req, res) => { const r = await ZS.saveZeroSpendPolicy({ patch: req.body?.policy || req.body, userId: req.user.id }); res.json({ ...r, ...(await zsView()) }); }));
router.post('/zero-spend/policy/enable', ADMIN, asyncRoute(async (req, res) => { await ZS.setZeroSpendEnabled({ enabled: req.body?.enabled === true, confirm: req.body?.confirm, userId: req.user.id }); res.json(await zsView()); }));
router.post('/zero-spend/preview', ADMIN, asyncRoute(async (req, res) => { const base = await ZS.getZeroSpendPolicy(); const draft = req.body?.policy ? ZS.normalizeZs({ ...base, ...req.body.policy }) : base; const errors = ZS.validateZs(draft); if (errors.length) return res.status(400).json({ error: errors.join(' '), details: errors }); const ev = await ZS.evaluateZeroSpendCheck({ now: clockNow(), policy: draft }); const dec = await ZS.todayDecisions({ date: ev.date }); res.json({ ...ev, summaryText: ZS.describePolicy(draft), readOnly: true, rows: ev.rows.map((r) => { const d = dec.get(r.campaignId); return { ...r, decision: d ? { id: d.id, status: d.status, statusLabel: ZS.STATUS_LABEL[d.status] || d.status, error: d.error || null, by: d.approval_source || null } : null }; }) }); }));
router.get('/zero-spend/accounts', ADMIN, asyncRoute(async (req, res) => { const rows = await prisma.metaPerformanceSnapshot.findMany({ where: { level: 'campaign' }, distinct: ['ad_account_id'], select: { ad_account_id: true } }); const conn = await getConnection(); res.json({ selected: conn?.selected_ad_account_id || null, accounts: rows.map((r) => r.ad_account_id).filter(Boolean) }); }));
// ---- global automation rules (versioned; draft ≠ active; never carries a mode) + the inherited-value view
router.get('/automation/global-rules', asyncRoute(async (req, res) => res.json(await PP.getGlobalRules())));
router.put('/automation/global-rules', ADMIN, asyncRoute(async (req, res) => res.json(await PP.saveGlobalDraft({ policy: req.body?.policy, userId: req.user.id }))));
router.post('/automation/global-rules/activate', ADMIN, asyncRoute(async (req, res) => res.json(await PP.activateGlobalRules({ confirm: req.body?.confirm, userId: req.user.id }))));
router.post('/automation/global-rules/deactivate', ADMIN, asyncRoute(async (req, res) => res.json(await PP.deactivateGlobalRules({ confirm: req.body?.confirm, userId: req.user.id }))));
router.get('/product-rules/:productId/effective', asyncRoute(async (req, res) => res.json(await PP.effectivePolicyView({ productId: Number(req.params.productId), storeId: req.query.store || 'default', campaignId: req.query.campaignId || null }))));
// ---- bulk: ONE table (READY / NEEDS_CONFIGURATION / BLOCKED), bulk drafts, bulk preview (read-only) and the gated bulk activation (exact confirmed numbers; no Meta write)
router.get('/automation/overview', ADMIN, asyncRoute(async (req, res) => res.json(await BULK.bulkOverview({}))));
// read-only «what would happen if I activate this product»: pause / open candidates + the money picture (never writes, never calls Meta)
router.get('/automation/product-preview', ADMIN, asyncRoute(async (req, res) => { const productId = Number(req.query.productId); if (!Number.isInteger(productId)) { const e = new Error('productId مطلوب.'); e.status = 400; throw e; } res.json(await productActivationPreview({ productId, storeId: req.query.storeId ? String(req.query.storeId) : null })); }));
// ---- «تشخيص AUTOMATIC»: why the engine did / did not execute — read-only (no Meta call, no setting changes)
router.get('/automation/diagnostics', ADMIN, asyncRoute(async (req, res) => res.json(await (await import('../services/amb/automationDiagnostics.js')).automationDiagnostics({}))));
router.get('/automation/diagnostics/product', ADMIN, asyncRoute(async (req, res) => res.json(await (await import('../services/amb/automationDiagnostics.js')).productDiagnosis({ key: String(req.query.key || '') }))));
router.post('/automation/bulk/preview', ADMIN, asyncRoute(async (req, res) => res.json(await BULK.bulkPreview({ productKeys: Array.isArray(req.body?.productKeys) ? req.body.productKeys : null }))));
router.post('/automation/bulk/configure', ADMIN, asyncRoute(async (req, res) => res.json(await BULK.bulkConfigure({ productKeys: req.body?.productKeys, patch: req.body?.patch, userId: req.user.id }))));
router.post('/automation/bulk/activate', ADMIN, asyncRoute(async (req, res) => res.json(await BULK.bulkActivate({ productKeys: Array.isArray(req.body?.productKeys) ? req.body.productKeys : null, confirm: req.body?.confirm, confirmAutomatic: req.body?.confirmAutomatic, userId: req.user.id }))));
router.get('/manual/targets', asyncRoute(async (req, res) => { const acc = await adAccountId(); if (!acc) return res.json({ campaigns: [] }); const q = String(req.query.q || '').trim().toLowerCase(); const idx = await (await import('../services/amb/operatorContext.js')).buildCampaignProductIndex({ adAccountId: acc });
  const list = (await listCampaignsFromSnapshots({ adAccountId: acc })).filter((c) => ['ACTIVE', 'PAUSED'].includes(c.status) && (!q || `${c.name || ''} ${c.id}`.toLowerCase().includes(q))).sort((a, b) => (a.status === b.status ? 0 : a.status === 'ACTIVE' ? -1 : 1)).slice(0, 200);
  const { loadBudgetStructureFromSnapshots, discoverBudgetEntities } = await import('../services/amb/budgetOptimizer.js'); const st = await loadBudgetStructureFromSnapshots({ adAccountId: acc, campaignIds: list.map((c) => c.id) }).catch(() => new Map()); // the synced copy only labels the list (CBO / ABO); the live read happens at preview
  const kind = (c) => { const s = st.get(c.id); if (!s) return { budgetKind: c.budget != null ? 'CBO' : 'UNKNOWN', budget: c.budget ?? null, adsetCount: null }; const d = discoverBudgetEntities(s); return { budgetKind: d.level === 'campaign' ? 'CBO' : d.level === 'adset' ? 'ABO' : 'UNKNOWN', budget: d.entities.reduce((t, e) => t + (Number(e.budget) || 0), 0) || null, adsetCount: d.level === 'adset' ? d.entities.length : null }; };
  res.json({ campaigns: list.map((c) => ({ id: c.id, name: c.name, status: c.status, ...kind(c), budgetType: c.budgetType, verified: !!idx.get(c.id)?.verified, mapped: idx.has(c.id) })), operations: Object.fromEntries(Object.entries(MANUAL.MANUAL_OPS).map(([k, v]) => [k, v.label])) }); }));
router.post('/manual/preflight', ADMIN, asyncRoute(async (req, res) => res.json(await MANUAL.manualPreflight({ campaignId: req.body?.campaignId, entityId: req.body?.entityId || null, level: req.body?.level || null, operation: req.body?.operation, toBudget: req.body?.toBudget ?? null, pct: req.body?.pct ?? null, userId: req.user.id }))));
router.get('/manual/structure/:campaignId', ADMIN, asyncRoute(async (req, res) => { try { res.json(await MANUAL.manualStructure({ campaignId: req.params.campaignId, userId: req.user.id })); } catch (e) { if (e.code && e.status) return res.status(e.status).json({ message: e.message, error: e.code, code: e.code }); throw e; } }));
router.post('/manual/execute', ADMIN, asyncRoute(async (req, res) => { try { res.json(await MANUAL.manualExecute({ campaignId: req.body?.campaignId, entityId: req.body?.entityId || null, level: req.body?.level || null, operation: req.body?.operation, confirm: req.body?.confirm, userId: req.user.id })); } catch (e) { if (e.code && e.status) return res.status(e.status).json({ message: e.message, error: e.code, code: e.code, blockers: e.blockers, requiresAck: e.requiresAck, current: e.current, reasons: e.reasons }); throw e; } }));

export default router;
