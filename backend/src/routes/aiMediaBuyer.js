// AI Media Buyer — HTTP surface. Lives inside "🧠 AI Intelligence" and is
// mounted at /api/ai-media-buyer. Same auth tier as /api/ai-intelligence
// (requireRole ADMIN|MANAGER) for reads and analysis; EXECUTION and SETTINGS
// are ADMIN-only — an executable action against a live ad account is at
// least as sensitive as the system-config page.
//
// The mandatory pipeline (Meta → snapshot → deterministic engines → Claude
// text → recommendation → validation → owner approval → revalidation →
// Meta write → audit → outcome eval) is enforced in the services; these
// handlers are thin.
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { asyncRoute } from '../middleware/errorHandler.js';
import { prisma } from '../prisma.js';
import { getConnection } from '../services/metaAuth.js';
import { getAmbSettings, saveAmbSettings, AMB_DEFAULT_SETTINGS, ambDefaults } from '../services/amb/settings.js';
import { runSnapshotSync, getSyncStatus } from '../services/amb/snapshotSync.js';
import { resolveWindow } from '../services/amb/metricsEngine.js';
import { buildHierarchy } from '../services/amb/hierarchyAnalysis.js';
import { detectWinners } from '../services/amb/winnerDetection.js';
import { generateRecommendations, getCurrentRecommendations, serializeRec } from '../services/amb/recommendationEngine.js';
import { approveAndExecute, previewExecution, rejectRecommendation, applyEdit, listExecutionHistory } from '../services/amb/executor.js';
import { runOutcomeEvaluation } from '../services/amb/outcomeEval.js';
import { listAlerts, markAlertsRead, markAllAlertsRead } from '../services/amb/alerts.js';
import * as products from '../services/amb/ambProducts.js';
import * as mapping from '../services/amb/mapping.js';
import { ambAccountScope, currentScopedAccount } from '../services/amb/accountScopeMiddleware.js';

const router = Router();
router.use(requireAuth, requireRole('ADMIN', 'MANAGER'));
router.use(ambAccountScope); // a chosen switchable account (X-Amb-Account / ?account=) scopes the account-bound routes of THIS request only

/** Resolves the selected ad account id, or throws a clean 400. */
async function requireAdAccount() {
  const c = await getConnection();
  if (!c || c.status !== 'CONNECTED' || !c.selected_ad_account_id) {
    const e = new Error('اربط حساب Meta Ads واختار Ad Account الأول.');
    e.status = 400;
    throw e;
  }
  return c.selected_ad_account_id;
}
/** Optional ?account= of a Home request → a validated read-only VIEW account id, or null for the connected account. */
async function viewAccountFrom(req) {
  return currentScopedAccount(); // set by ambAccountScope for the account-bound routes (null = the connected account)
}
function windowFrom(req) {
  return resolveWindow(String(req.query.window || 'today'));
}

// ---------------------------------------------------------------------------
// Overview + Sync
// ---------------------------------------------------------------------------
router.get('/overview', asyncRoute(async (req, res) => {
  const { getOverview } = await import('../services/amb/overview.js');
  const viewId = await viewAccountFrom(req);
  if (!viewId) return res.json(await getOverview({ windowName: req.query.window }));
  const { getAccountSyncInfo } = await import('../services/amb/snapshotSync.js');
  res.json({ ...(await getOverview({ windowName: req.query.window, adAccountId: viewId, syncStatusOverride: await getAccountSyncInfo(viewId) })), viewAccountId: viewId, viewOnly: true });
}));

// Home account switcher (VIEW only — never changes the connected account the executor / Operator run on).
router.get('/view-accounts', asyncRoute(async (req, res) => {
  const { listViewAccounts } = await import('../services/amb/viewAccounts.js');
  res.json(await listViewAccounts());
}));
// "نظرة سريعة": every ad account for one day (spend / orders / CPA / funds) + the overall total. Read only, cross-account by design (not scoped to the chosen account).
router.get('/accounts-today', asyncRoute(async (req, res) => {
  const { getAccountsToday } = await import('../services/amb/accountsToday.js');
  const { redactTotals } = await import('../services/access/access.js');
  res.json(redactTotals(req.user, await getAccountsToday({ date: req.query.date || null, force: req.query.force === '1' }))); // «صلاحيات التابات»
}));
// مركز التنبيهات: كل اللي محتاج انتباه دلوقتي (أوردرات Easy Orders، مزامنة Meta، CPA، صرف بدون أوردر، مخزون، رصيد الحسابات). Read only.
router.get('/alerts-center', asyncRoute(async (req, res) => {
  const { getAlertsCenter } = await import('../services/amb/alertsCenter.js');
  res.json(await getAlertsCenter({ force: req.query.force === '1' }));
}));
// "كل يوم جاب كام أوردر": one calendar month, day by day (Meta purchases of every account) + the products behind each day. Read only.
router.get('/orders-by-day', asyncRoute(async (req, res) => {
  const { getMonthDailyOrders, validMonth } = await import('../services/amb/monthDailyOrders.js');
  if (req.query.month && !validMonth(req.query.month)) return res.status(400).json({ error: 'REQUEST_ERROR', message: 'الشهر لازم يكون بصيغة YYYY-MM.' });
  res.json(await getMonthDailyOrders({ month: req.query.month || null, force: req.query.force === '1' }));
}));
// "قارن المنتج بين الحسابات": search a product / campaign name, then its numbers per ad account side by side + a "which account is better" verdict. Read only (snapshots, no Meta call).
router.get('/product-compare/search', asyncRoute(async (req, res) => {
  const { searchCompare } = await import('../services/amb/productCompare.js');
  res.json(await searchCompare(String(req.query.q || '').slice(0, 80)));
}));
router.get('/product-compare', asyncRoute(async (req, res) => {
  const { getProductCompare } = await import('../services/amb/productCompare.js');
  res.json(await getProductCompare({ productId: req.query.productId, family: req.query.family ? String(req.query.family).slice(0, 120) : null, text: req.query.text ? String(req.query.text).slice(0, 80) : null, period: req.query.period || 'last7', month: req.query.month || null }));
}));
// "كسبان ولا خسران؟": one product over a chosen period across every account (spend / orders / cost per order / estimated profit).
router.get('/product-profit/products', asyncRoute(async (req, res) => {
  const { listProfitProducts, listProfitFamilies } = await import('../services/amb/productProfit.js');
  const [products, families] = await Promise.all([listProfitProducts(), listProfitFamilies()]);
  res.json({ products, families });
}));
router.get('/product-profit', asyncRoute(async (req, res) => {
  const { getProductProfit } = await import('../services/amb/productProfit.js');
  // include / exclude = the campaign name families the owner ticked / unticked, '|' separated ('|' never appears in a family key)
  const keys = (v) => String(v || '').split('|').map((s) => s.trim()).filter(Boolean).slice(0, 50);
  res.json(await getProductProfit({ productId: req.query.productId, family: req.query.family ? String(req.query.family).slice(0, 120) : null, period: req.query.period || 'last7', include: keys(req.query.include), exclude: keys(req.query.exclude) }));
}));
// The best products of the day across EVERY account (most orders, cost per order within the "good" ceiling).
router.get('/top-products-today', asyncRoute(async (req, res) => {
  const { getTopProductsToday } = await import('../services/amb/topProductsToday.js');
  res.json(await getTopProductsToday({ date: req.query.date || null }));
}));
// …and one account's products for the day (orders / spend / cost per order, best first). Works for every switchable account, the connected one included.
router.get('/accounts-today/:id/products', asyncRoute(async (req, res) => {
  const id = String(req.params.id || '');
  const known = (await (await import('../services/amb/viewAccounts.js')).listViewAccounts()).accounts.map((a) => a.id);
  if (!known.includes(id)) return res.status(400).json({ error: 'REQUEST_ERROR', message: 'الحساب الإعلاني ده مش ضمن الحسابات المتاحة للعرض.' });
  const { getAccountProductsToday } = await import('../services/amb/accountProductsToday.js');
  res.json(await getAccountProductsToday({ adAccountId: id, date: req.query.date || null }));
}));
router.post('/view-accounts/:id/sync', asyncRoute(async (req, res) => {
  const viewId = await (await import('../services/amb/viewAccounts.js')).resolveViewAccountId(req.params.id);
  if (!viewId) return res.json({ ok: true, skipped: 'PRIMARY_ACCOUNT' });
  res.json(await (await import('../services/amb/snapshotSync.js')).runViewAccountSync(viewId, { force: req.query.force === '1' }));
}));

router.get('/sync/status', asyncRoute(async (req, res) => {
  const viewId = currentScopedAccount();
  res.json(viewId ? await (await import('../services/amb/snapshotSync.js')).getAccountSyncInfo(viewId) : await getSyncStatus());
}));

// Internal diagnostics only (Phase 22 of the stabilization pass) — never a
// customer-facing dashboard. Real counters for the exact class of incident
// that produced "EasyOrders /products 429 (page 1, after 3 attempts)" in
// production, so a future one can be diagnosed in seconds.
router.get('/diagnostics/easy-orders', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const { getEasyOrdersDiagnostics } = await import('../services/amb/easyOrdersProducts.js');
  res.json(getEasyOrdersDiagnostics());
}));

router.post('/sync/run', asyncRoute(async (req, res) => {
  const viewId = currentScopedAccount();
  if (viewId) return res.json(await (await import('../services/amb/snapshotSync.js')).runViewAccountSync(viewId, { force: true })); // a chosen account: the read-only sync, never the full cycle of the connected one
  const result = await runSnapshotSync({ trigger: 'MANUAL' });
  res.json(result);
}));

// Command-center widgets (all deterministic).
router.get('/health', asyncRoute(async (req, res) => {
  const { getHealthScore } = await import('../services/amb/commandCenter.js');
  res.json(await getHealthScore({ windowName: req.query.window }));
}));
router.get('/needs-attention', asyncRoute(async (req, res) => {
  const { getNeedsAttention } = await import('../services/amb/commandCenter.js');
  res.json(await getNeedsAttention({ windowName: req.query.window }));
}));
router.get('/autopilot-readiness', asyncRoute(async (req, res) => {
  const { getAutopilotReadiness } = await import('../services/amb/commandCenter.js');
  res.json(await getAutopilotReadiness());
}));

// Creative analysis — run a bounded batch (cache-first) + coverage.
router.post('/creative-analysis/run', asyncRoute(async (req, res) => {
  const { analyzeAccountCreatives } = await import('../services/amb/creativeAnalysis.js');
  res.json(await analyzeAccountCreatives({ maxNew: Number(req.body?.max) || 25 }));
}));
router.get('/creative-analysis/coverage', asyncRoute(async (req, res) => {
  const { creativeAnalysisCoverage } = await import('../services/amb/creativeAnalysis.js');
  res.json(await creativeAnalysisCoverage());
}));

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------
router.get('/products', asyncRoute(async (req, res) => res.json(await products.listProducts())));

router.get('/catalog-products', asyncRoute(async (req, res) => {
  const rows = await prisma.product.findMany({ where: { active: true }, select: { id: true, product_name: true, sku: true, product_cost: true, selling_price: true }, orderBy: { product_name: 'asc' } });
  res.json(rows);
}));

// Preloaded once by the dashboard: { [ambProductId]: {hasImage, source} } — no data URIs, no N+1.
router.get('/product-images', asyncRoute(async (req, res) => res.json(await products.getProductImageMap())));

// One image per distinct product (browser-cached). Resolves: AmbProduct.image_url
// → latest ProductResearchSearch.product_image (data URI) → 404 (card shows placeholder).
router.get('/products/:id/image', asyncRoute(async (req, res) => {
  const r = await products.resolveProductImage(req.params.id);
  if (r.redirect) return res.redirect(302, r.redirect);
  if (r.data) {
    res.set('Content-Type', r.contentType || 'image/jpeg');
    res.set('Cache-Control', 'public, max-age=86400');
    return res.send(r.data);
  }
  res.status(404).end();
}));

// Manual image upload/serve — the fallback for when EasyOrders' catalog
// can't be reached automatically (rate-limited, wrong store, no match).
// Raw binary POST body (same convention as the video upload route), never
// multipart — this codebase has no streaming multipart parser. Keyed by the
// CATALOG product id (not AmbProduct.id) — every caller with a product on
// screen already has this id, no extra lookup needed.
router.post('/products/by-catalog/:productId/manual-image', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const buffer = Buffer.concat(chunks);
  const result = await products.setManualProductImage(req.params.productId, buffer, req.get('Content-Type'), req.user.id);
  res.status(201).json(result);
}));

router.get('/products/by-catalog/:productId/manual-image', asyncRoute(async (req, res) => {
  const r = await products.getManualProductImage(req.params.productId);
  if (r.none) return res.status(404).end();
  res.set('Content-Type', r.contentType || 'image/png');
  res.set('Cache-Control', 'public, max-age=86400');
  res.send(r.data);
}));

router.post('/products', asyncRoute(async (req, res) => res.status(201).json(await products.createProduct(req.body || {}, req.user.id))));

router.post('/products/from-catalog/:productId', asyncRoute(async (req, res) => {
  res.status(201).json(await products.createFromCatalogProduct(req.params.productId, req.user.id));
}));

router.get('/products/:id', asyncRoute(async (req, res) => res.json(await products.productDashboard(req.params.id, { windowName: req.query.window }))));

router.patch('/products/:id', asyncRoute(async (req, res) => res.json(await products.updateProduct(req.params.id, req.body || {}))));

router.delete('/products/:id', requireRole('ADMIN'), asyncRoute(async (req, res) => res.json(await products.deleteProduct(req.params.id))));

// ---------------------------------------------------------------------------
// Smart Decision Center Phase 3 — Creative / Hook / Angle / Copy
// Intelligence, scoped to one product (keyed by AmbProduct.id, matching
// GET /products/:id above). The Product-level output PMC (and later the
// Smart Decision Center) can read for "أفضل كرياتيف / أفضل Hook / أفضل زاوية
// بيع / أفضل بوست / أفضل Headline" instead of recomputing its own grouping.
// Analysis only — no AI, no Scale/Pause recommendation, no Meta write.
// ---------------------------------------------------------------------------
router.get('/products/:id/creative-intel', asyncRoute(async (req, res) => {
  const { creativeIntelForProduct } = await import('../services/amb/creativeIntel.js');
  const connection = await getConnection();
  if (!connection?.selected_ad_account_id) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'اربط حساب Meta Ads واختار حساب إعلاني الأول.' });
  const settings = await getAmbSettings();
  res.json(await creativeIntelForProduct({
    adAccountId: connection.selected_ad_account_id,
    windowName: req.query.window,
    settings,
    ambProductId: Number(req.params.id),
    compareToPrior: req.query.compareToPrior !== '0',
  }));
}));

// ---------------------------------------------------------------------------
// Smart Decision Center Phase 4 — Audience / Segment Intelligence. Keyed by
// the real catalog Product.id (matches the Phase 2 dataset, since
// governorate COD truth is store-scoped by Product.store_id — never
// AmbProduct.id here). Analysis only.
// ---------------------------------------------------------------------------
router.get('/product-segments/:productId', asyncRoute(async (req, res) => {
  const { segmentIntelForProduct } = await import('../services/amb/segmentIntel.js');
  const product = await prisma.product.findUnique({ where: { id: Number(req.params.productId) }, select: { store_id: true } });
  if (!product) return res.status(404).json({ error: 'المنتج غير موجود.' });
  const connection = await getConnection();
  const settings = await getAmbSettings();
  res.json(await segmentIntelForProduct({
    productId: Number(req.params.productId),
    storeId: product.store_id || null,
    adAccountId: connection?.selected_ad_account_id || null,
    windowName: req.query.window,
    settings,
  }));
}));

// ---------------------------------------------------------------------------
// Smart Decision Center Phase 2 — Unified Product Performance dataset.
// Keyed by the real catalog Product.id (NOT AmbProduct.id — see
// productPerformance.js's own header for why). The single source of truth
// PMC and the future Smart Decision Center both read instead of each
// recomputing their own Meta+EasyOrders join. Strictly read-only data, no
// AI, no Meta writes.
// ---------------------------------------------------------------------------
router.get('/product-performance/:productId', asyncRoute(async (req, res) => {
  const { getProductPerformance } = await import('../services/amb/productPerformance.js');
  res.json(await getProductPerformance({ productId: req.params.productId, windowName: req.query.window, from: req.query.from, to: req.query.to }));
}));

// Smart Decision Center UX overhaul — Product Intelligence Inbox. Every
// real relevant product for the current store, zero manual Product ID
// entry. Cheap/bulk by design — see productDiscovery.js's own header.
router.get('/decision-center/products', asyncRoute(async (req, res) => {
  const { listSmartDecisionProducts } = await import('../services/amb/productDiscovery.js');
  res.json(await listSmartDecisionProducts({ storeId: req.query.storeId || null, windowName: req.query.window }));
}));
// "تحديث البيانات" — runs the same auto-analysis pass the 30-minute
// scheduler runs, on demand. Never a Meta write; only (re)computes and
// persists Decision Packages for products with real linked campaigns.
router.post('/decision-center/products/analyze-all', asyncRoute(async (req, res) => {
  const { runAutoAnalysis } = await import('../services/amb/productAutoAnalysis.js');
  res.json(await runAutoAnalysis());
}));
// The full Decision Dossier for one product — bundles Phase 2-6/9/10 into
// one call. First open with no persisted decision yet analyzes
// automatically; ?refresh=1 forces a fresh recompute ("إعادة التحليل").
// ?window=today|yesterday|last3|last7|last14|last30|last90|since_launch
// selects a VIEW window; ?from=&to= selects a custom range. Any window
// other than the real operational one is always computed fresh and NEVER
// persisted as the product's live decision (see productDossier.js's own
// VIEW WINDOW vs OPERATIONAL DECISION WINDOW header comment).
router.get('/decision-center/products/:productId/dossier', asyncRoute(async (req, res) => {
  const { getProductDossier } = await import('../services/amb/productDossier.js');
  res.json(await getProductDossier({ productId: req.params.productId, windowName: req.query.window, from: req.query.from, to: req.query.to, forceRefresh: req.query.refresh === '1' }));
}));

// Phase 3 Slice 19 — 🧠 خطة النمو tab. A pure composition over the ALREADY
// existing, already-tested Slice 3/4/9/11/13/14 read tools (Testing Brain,
// Growth Strategist, COD Quality, Scale Ladder, Stock Intelligence,
// Incident Center) — never a second implementation of any of them, exactly
// this file's own "pure composition layer" convention (see
// productDossier.js's header). Loaded lazily by the frontend only when the
// tab is actually opened, so the main dossier load stays fast.
router.get('/decision-center/products/:productId/growth', asyncRoute(async (req, res) => {
  const { get_growth_plan, get_scale_ladder, get_testing_brain, get_cod_quality, get_stock_status, get_incidents } = await import('../services/aiTools.js');
  const productId = Number(req.params.productId);
  const window = req.query.window;
  const [growthPlan, scaleLadder, testingBrain, codQuality, stock, incidents] = await Promise.all([
    get_growth_plan({ productId, window }),
    get_scale_ladder({ productId, window }),
    get_testing_brain({ productId, window }),
    get_cod_quality({ productId, window }),
    get_stock_status({ productId }),
    get_incidents({ productId, window }),
  ]);
  res.json({ growthPlan, scaleLadder, testingBrain, codQuality, stock, incidents });
}));

// Smart Decision Center Phase 5 — Full Funnel Diagnosis. Analysis only.
router.get('/product-diagnosis/:productId', asyncRoute(async (req, res) => {
  const { getProductDiagnosis } = await import('../services/amb/productPerformance.js');
  const settings = await getAmbSettings();
  res.json(await getProductDiagnosis({ productId: req.params.productId, windowName: req.query.window, settings }));
}));

// Smart Decision Center Phase 6 — Final Product Decision Package. Combines
// Phases 2-5. GET previews without persisting; POST persists as an
// AmbRecommendation (level=product) for the Smart Decision Center UI
// (Phase 7) to read. No AI, no Meta write.
router.get('/product-decision/:productId', asyncRoute(async (req, res) => {
  const { buildProductDecisionPackage } = await import('../services/amb/productDecision.js');
  const connection = await getConnection();
  const settings = await getAmbSettings();
  res.json(await buildProductDecisionPackage({ productId: req.params.productId, windowName: req.query.window, settings, adAccountId: connection?.selected_ad_account_id || null }));
}));
router.post('/product-decision/:productId', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const { buildProductDecisionPackage, persistProductDecision } = await import('../services/amb/productDecision.js');
  const connection = await getConnection();
  const settings = await getAmbSettings();
  const adAccountId = connection?.selected_ad_account_id || null;
  const pkg = await buildProductDecisionPackage({ productId: req.params.productId, windowName: req.query.window, settings, adAccountId });
  const saved = await persistProductDecision({ pkg, adAccountId, batchId: req.body?.batchId });
  res.status(201).json({ package: pkg, recommendation: saved });
}));

// Phase 7 — the Smart Decision Center inbox + its per-card actions. رفض
// reuses the EXISTING generic rejectRecommendation() (executor.js) as-is —
// a plain status flip, zero execution risk regardless of level. موافقة is
// approval-ONLY (never executes — see productDecision.js's own comment on
// why the existing approveAndExecute() correctly refuses a draft action).
router.get('/decision-center', asyncRoute(async (req, res) => {
  const { listDecisionCenter } = await import('../services/amb/productDecision.js');
  res.json(await listDecisionCenter());
}));
router.post('/decision-center/:id/approve', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const { approveProductDecision } = await import('../services/amb/productDecision.js');
  res.json(await approveProductDecision({ recId: req.params.id, userId: req.user.id }));
}));
router.post('/decision-center/:id/reject', asyncRoute(async (req, res) => {
  res.json(await rejectRecommendation({ recId: req.params.id, userId: req.user.id }));
}));
router.patch('/decision-center/:id', asyncRoute(async (req, res) => {
  const { editProductDecision } = await import('../services/amb/productDecision.js');
  res.json(await editProductDecision({ recId: req.params.id, patch: req.body || {}, userId: req.user.id }));
}));
// Phase 8 — the mandatory pre-execution plan preview. Read-only: builds and
// returns the exact concrete plan (which real Meta objects, what change)
// WITHOUT sending anything to Meta. The actual execute endpoint requires a
// second, explicit confirmation and is intentionally more restrictive —
// see productDecisionExecution.js's own header for the safety boundary.
router.get('/decision-center/:id/execution-plan', asyncRoute(async (req, res) => {
  const { buildExecutionPlan } = await import('../services/amb/productDecisionExecution.js');
  res.json(await buildExecutionPlan({
    recId: req.params.id,
    useEarlySignalGender: req.query.useEarlySignalGender === '1', useEarlySignalAge: req.query.useEarlySignalAge === '1', useEarlySignalGeo: req.query.useEarlySignalGeo === '1',
  }));
}));
router.post('/decision-center/:id/execute', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const { executeApprovedDecision } = await import('../services/amb/productDecisionExecution.js');
  res.json(await executeApprovedDecision({
    recId: req.params.id, userId: req.user.id, confirmRealExecution: req.body?.confirmRealExecution === true,
    budget: req.body?.budget ?? null, startDate: req.body?.startDate || null, startTime: req.body?.startTime || null,
    useEarlySignalGender: req.body?.useEarlySignalGender === true, useEarlySignalAge: req.body?.useEarlySignalAge === true, useEarlySignalGeo: req.body?.useEarlySignalGeo === true,
  }));
}));
// Phase 9 — Experiment Measurement. Mirrors the existing /outcomes/run
// scheduler-tick shape exactly, scoped to product-level decisions only —
// the pre-existing /outcomes/run above keeps owning every campaign/ad/adset
// checkpoint, this never touches those.
router.post('/product-experiments/run', asyncRoute(async (req, res) => {
  const { evaluateProductExperiments } = await import('../services/amb/productExperiment.js');
  res.json(await evaluateProductExperiments());
}));
router.get('/decision-center/:id/experiment', asyncRoute(async (req, res) => {
  const { getProductExperiment } = await import('../services/amb/productExperiment.js');
  res.json(await getProductExperiment({ recId: req.params.id }));
}));
// Phase 10 — Product Learning Memory. Reuses PMC's existing pmc_learning/
// pmc_memory tables as-is (see productLearning.js) — a pure read view plus
// the PROVEN/PROMISING/REJECTED/STALE presentation-layer reconciliation.
router.get('/products/:productId/learning-memory', asyncRoute(async (req, res) => {
  const { getProductLearningMemory } = await import('../services/amb/productLearning.js');
  res.json(await getProductLearningMemory({ productId: req.params.productId }));
}));

// ---------------------------------------------------------------------------
// Campaign ↔ Product mapping
// ---------------------------------------------------------------------------
router.get('/mapping', asyncRoute(async (req, res) => {
  const adAccountId = await requireAdAccount();
  res.json(await mapping.mappingOverview({ adAccountId }));
}));

router.post('/mapping', asyncRoute(async (req, res) => {
  const adAccountId = await requireAdAccount();
  const { campaignId, campaignName, ambProductId, status, matchSource, matchConfidence, aiReason } = req.body || {};
  if (!campaignId || !ambProductId) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'campaignId و ambProductId مطلوبين.' });
  res.json(await mapping.setMapping({ adAccountId, campaignId, campaignName, ambProductId, status, matchSource, matchConfidence, aiReason, userId: req.user.id }));
}));

router.delete('/mapping/:campaignId', asyncRoute(async (req, res) => {
  const adAccountId = await requireAdAccount();
  res.json(await mapping.removeMapping({ adAccountId, campaignId: req.params.campaignId }));
}));

// ---------------------------------------------------------------------------
// Hierarchy (Campaign Analysis page) + Winners
// ---------------------------------------------------------------------------
router.get('/hierarchy', asyncRoute(async (req, res) => {
  const connectedId = await requireAdAccount();
  const adAccountId = (await viewAccountFrom(req)) || connectedId;
  const settings = await getAmbSettings();
  res.json(await buildHierarchy({ adAccountId, window: windowFrom(req), settings }));
}));

router.get('/winners', asyncRoute(async (req, res) => {
  const adAccountId = await requireAdAccount();
  const settings = await getAmbSettings();
  res.json(await detectWinners({ adAccountId, window: windowFrom(req), settings }));
}));

// ---------------------------------------------------------------------------
// AI Suggested Decisions — Winner → Scale (this section only)
// ---------------------------------------------------------------------------
router.get('/scale/winners', asyncRoute(async (req, res) => {
  const { listScaleWinners } = await import('../services/amb/scaleWinners.js');
  const out = await listScaleWinners({ windowName: String(req.query.window || 'today'), includeResolved: req.query.includeResolved === '1', adAccountId: await viewAccountFrom(req) });
  // mark the campaigns of products stopped for the auto scale, so the page shows it on the hand-made list too (it never blocks a manual scale)
  const [{ familyOf }, { getAutoScaleStatus, isExcludedCampaign }] = await Promise.all([import('../services/amb/productCampaignSet.js'), import('../services/amb/autoScale.js')]);
  const stopped = (await getAutoScaleStatus().catch(() => null))?.config?.excludedNames || [];
  for (const c of out.cards || []) { c.nameKey = familyOf(c.sourceCampaignName).key; c.excludedFromScale = isExcludedCampaign(c.sourceCampaignName, stopped); }
  const { checkGlobalMetaWrite } = await import('../services/amb/writeGate.js'); const gate = await checkGlobalMetaWrite({ source: 'scale:status', deps: { audit: false } }).catch(() => null);
  res.json({ ...out, writeGate: gate ? { ok: !!gate.ok, code: gate.code || null, message: gate.message || null } : null }); // the page warns UP FRONT when the Emergency Stop / write lock would refuse the scale
}));

router.post('/scale/reject', asyncRoute(async (req, res) => {
  const { rejectScaleWinner } = await import('../services/amb/scaleWinners.js');
  const { sourceCampaignId, sourceCampaignName, productName, windowLabel } = req.body || {};
  res.json(await rejectScaleWinner({ sourceCampaignId, sourceCampaignName, productName, windowLabel, userId: req.user.id, adAccountId: await viewAccountFrom(req) }));
}));

// Executes a real (PAUSED) clone via the existing engine — ADMIN or MANAGER (the media buyers scale from their own logins; the owner account is not needed), and
// only after the owner approved the exact config in the UI.
router.post('/scale/execute', requireRole('ADMIN', 'MANAGER'), asyncRoute(async (req, res) => {
  const { executeScale } = await import('../services/amb/scaleWinners.js');
  const { sourceCampaignId, budgetMode, campaignBudgetEgp, selectedAdIds, adSets, budgetEgp, startMode, startAt, window } = req.body || {};
  res.status(201).json(await executeScale({
    sourceCampaignId, budgetMode, campaignBudgetEgp, selectedAdIds, adSets, budgetEgp,
    startMode, startAt, windowName: window || 'today', userId: req.user.id, adAccountId: await viewAccountFrom(req),
  }));
}));

// Bulk scale: a sequencer around the SAME executeScale (one campaign at a time, `gapSeconds` apart). ADMIN only; the UI sends it only after one explicit approval.
router.post('/scale/bulk', requireRole('ADMIN', 'MANAGER'), asyncRoute(async (req, res) => {
  const { executeScale } = await import('../services/amb/scaleWinners.js');
  const { startBulk } = await import('../services/amb/scaleBulk.js');
  const { cairoLocalToUtc } = await import('../services/amb/cloneEngine.js');
  const { items, startMode, startAt, gapSeconds, window } = req.body || {};
  const adAccountId = await viewAccountFrom(req);
  res.status(202).json(startBulk(
    { items, startMode, startAt, gapSeconds, windowName: window || 'today', userId: req.user.id, adAccountId },
    { exec: executeScale, toUtc: cairoLocalToUtc },
  ));
}));
// «دبلكيت للاسكيل»: after a scale finished, the owner may ask for the SAME winners again as a second scale copy, as CBO or ABO. It is a normal bulk scale (same sequencer, same safety gates, created paused) started only after his explicit approval in the UI.
router.post('/scale/duplicate', requireRole('ADMIN', 'MANAGER'), asyncRoute(async (req, res) => {
  const { executeScale } = await import('../services/amb/scaleWinners.js');
  const { startBulk, convertPlanItem } = await import('../services/amb/scaleBulk.js');
  const { cairoLocalToUtc } = await import('../services/amb/cloneEngine.js');
  const { items, budgetMode, gapSeconds } = req.body || {};
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'مفيش كامبينات للدبلكيت.' });
  const converted = items.slice(0, 15).map((it) => convertPlanItem(it, budgetMode));
  const adAccountId = await viewAccountFrom(req);
  res.status(202).json(startBulk({ items: converted, startMode: 'RUN_NOW', startAt: null, gapSeconds: gapSeconds || 60, windowName: 'today', userId: req.user.id, adAccountId }, { exec: executeScale, toUtc: cairoLocalToUtc }));
}));
router.get('/scale/bulk/latest', asyncRoute(async (req, res) => {
  const { latestBatch, accountKeyOf } = await import('../services/amb/scaleBulk.js');
  res.json({ batch: latestBatch(accountKeyOf(await viewAccountFrom(req))) }); // the batch of THE ACCOUNT the page is on (each account runs its own)
}));
router.get('/scale/bulk/:id', asyncRoute(async (req, res) => {
  const { getBatch } = await import('../services/amb/scaleBulk.js');
  const b = getBatch(req.params.id);
  if (!b) return res.status(404).json({ error: 'NOT_FOUND', message: 'الطلب مش موجود (ممكن السيرفر اتعمله restart).' });
  res.json(b);
}));
router.post('/scale/bulk/:id/cancel', requireRole('ADMIN', 'MANAGER'), asyncRoute(async (req, res) => {
  const { cancelBatch } = await import('../services/amb/scaleBulk.js');
  res.json(cancelBatch(req.params.id));
}));

// ---------------------------------------------------------------------------
// AI Action Plan (recommendations)
// ---------------------------------------------------------------------------
router.get('/recommendations', asyncRoute(async (req, res) => {
  const viewId = await viewAccountFrom(req);
  res.json(viewId ? { ...(await getCurrentRecommendations({ adAccountId: viewId })), viewAccountId: viewId, viewOnly: true } : await getCurrentRecommendations());
}));

// Reconcile PENDING recs against current Meta state on demand (also runs
// automatically after every sync). Resolves the ones already satisfied
// out-of-band (e.g. an owner paused the campaign in Ads Manager).
router.post('/recommendations/reconcile', asyncRoute(async (req, res) => {
  const connectedId = await requireAdAccount();
  const adAccountId = (await viewAccountFrom(req)) || connectedId;
  const { reconcilePendingRecommendations } = await import('../services/amb/reconcile.js');
  res.json(await reconcilePendingRecommendations({ adAccountId }));
}));

router.post('/recommendations/generate', asyncRoute(async (req, res) => {
  await requireAdAccount();
  const result = await generateRecommendations({ windowName: req.body?.window || null, triggeredById: req.user.id, adAccountId: await viewAccountFrom(req) });
  if (!result.ok) return res.status(400).json({ error: 'GENERATE_FAILED', message: result.error === 'NOT_CONNECTED' ? 'مفيش اتصال Meta Ads.' : result.error });
  res.json(result);
}));

router.get('/recommendations/:id', asyncRoute(async (req, res) => {
  const r = await prisma.ambRecommendation.findUnique({ where: { id: Number(req.params.id) }, include: { actions: { include: { results: true } } } });
  if (!r) return res.status(404).json({ error: 'NOT_FOUND', message: 'التوصية مش موجودة.' });
  res.json({ ...serializeRec(r), actions: r.actions.map((a) => ({ id: a.id, status: a.execution_status, at: a.created_at, executedAt: a.executed_at, metaError: a.meta_error })) });
}));

router.patch('/recommendations/:id', asyncRoute(async (req, res) => {
  res.json(await applyEdit({ recId: req.params.id, patch: req.body || {}, userId: req.user.id }));
}));

router.post('/recommendations/:id/reject', asyncRoute(async (req, res) => {
  res.json(await rejectRecommendation({ recId: req.params.id, userId: req.user.id }));
}));

// Dry-run — verifies the full write path (live entity + revalidation +
// planned Meta request) WITHOUT sending anything. Safe for any authed user.
router.get('/recommendations/:id/dry-run', asyncRoute(async (req, res) => {
  res.json(await previewExecution({ recId: req.params.id }));
}));

// Execution — ADMIN only (owner approval tier).
router.post('/recommendations/:id/approve', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const result = await approveAndExecute({ recId: req.params.id, userId: req.user.id, mode: 'APPROVAL' });
  res.status(result.ok ? 200 : 409).json(result);
}));

// ---------------------------------------------------------------------------
// Execution History + Outcomes
// ---------------------------------------------------------------------------
router.get('/execution-history', asyncRoute(async (req, res) => {
  res.json(await listExecutionHistory({ limit: Number(req.query.limit) || 50 }));
}));

router.post('/outcomes/run', asyncRoute(async (req, res) => res.json(await runOutcomeEvaluation())));

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------
router.get('/alerts', asyncRoute(async (req, res) => {
  res.json(await listAlerts({ unreadOnly: req.query.unreadOnly === 'true', limit: Number(req.query.limit) || 50 }));
}));
router.post('/alerts/read', asyncRoute(async (req, res) => res.json(await markAlertsRead(req.body?.ids || []))));
router.post('/alerts/read-all', asyncRoute(async (req, res) => res.json(await markAllAlertsRead())));

// ---------------------------------------------------------------------------
// Campaign Clone & Schedule — copy user-selected campaigns from ONE source ad
// account into one or more destination accounts (PAUSED), then a scheduler
// activates them at the chosen time. Reads/preview: ADMIN|MANAGER. Anything
// that creates on Meta (batch create / approve / resume / cancel): ADMIN,
// same tier as recommendation execution.
// ---------------------------------------------------------------------------
router.get('/clone/accounts', asyncRoute(async (req, res) => {
  const clone = await import('../services/amb/cloneEngine.js');
  res.json(await clone.listCloneAccounts());
}));

router.get('/clone/campaigns', asyncRoute(async (req, res) => {
  const clone = await import('../services/amb/cloneEngine.js');
  res.json(await clone.listSourceCampaigns({
    accountId: String(req.query.accountId || ''),
    datePreset: req.query.datePreset ? String(req.query.datePreset) : undefined,
    since: req.query.since ? String(req.query.since) : undefined,
    until: req.query.until ? String(req.query.until) : undefined,
  }));
}));

// "مطابقة مع Meta" — ADMIN debug: for one source campaign, the exact date
// range / timezone / attribution / raw purchase action + raw Meta values the
// clone table is using, plus every purchase-type breakdown so the owner can
// line it up against Ads Manager.
router.get('/clone/campaign-meta-match', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const clone = await import('../services/amb/cloneEngine.js');
  res.json(await clone.campaignMetaMatch({
    accountId: String(req.query.accountId || ''),
    campaignId: String(req.query.campaignId || ''),
    datePreset: req.query.datePreset ? String(req.query.datePreset) : undefined,
    since: req.query.since ? String(req.query.since) : undefined,
    until: req.query.until ? String(req.query.until) : undefined,
  }));
}));

router.post('/clone/preview', asyncRoute(async (req, res) => {
  const clone = await import('../services/amb/cloneEngine.js');
  const { sourceAccountId, destinationAccountIds, campaignIds, scheduleLocalTime, destinationPageId, recreateBoosted } = req.body || {};
  res.json(await clone.buildPreview({ sourceAccountId, destinationAccountIds, campaignIds, scheduleLocalTime, destinationPageId, recreateBoosted }));
}));

// READ-ONLY creative reconstruction analysis (dry run) — per-ad transfer
// mode + identity/pixel mapping needs + media plan + readiness. No writes.
router.post('/clone/analyze', asyncRoute(async (req, res) => {
  const { analyzeClone } = await import('../services/amb/cloneAnalysis.js');
  const { sourceAccountId, destinationAccountIds, campaignIds, destinationPageId, destinationInstagramId, identityMap, pixelMap } = req.body || {};
  res.json(await analyzeClone({ sourceAccountId, destinationAccountIds, campaignIds, destinationPageId, destinationInstagramId, identityMap, pixelMap }));
}));

// Facebook Pages + Instagram professional accounts a destination ad account can post as.
router.get('/clone/identities', asyncRoute(async (req, res) => {
  const { getDecryptedToken } = await import('../services/metaAuth.js');
  const { getAccountIdentities } = await import('../services/metaGraphClient.js');
  const accountId = String(req.query.accountId || '');
  if (!accountId) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'accountId مطلوب.' });
  let token;
  try { token = await getDecryptedToken(); } catch (e) { return res.status(400).json({ error: 'NOT_CONNECTED', message: e.message }); }
  res.json(await getAccountIdentities(token, accountId));
}));

// Facebook pages the connected user can see (for the destination-page override on a clone).
router.get('/clone/pages', asyncRoute(async (req, res) => {
  const { getDecryptedToken } = await import('../services/metaAuth.js');
  const { graphGetQuiet, graphListQuiet } = await import('../services/metaGraphClient.js');
  let token;
  try { token = await getDecryptedToken(); } catch (e) { return res.status(400).json({ error: 'NOT_CONNECTED', message: e.message }); }
  const own = (await graphGetQuiet('/me/accounts', { fields: 'id,name,username', limit: 200 }, token))?.data || [];
  const acct = req.query.accountId ? await graphGetQuiet(`/${req.query.accountId}`, { fields: 'business{owned_pages.limit(200){id,name},client_pages.limit(200){id,name}}' }, token) : null;
  const viaBiz = [...(acct?.business?.owned_pages?.data || []), ...(acct?.business?.client_pages?.data || [])];
  const byId = new Map();
  for (const p of [...own, ...viaBiz]) byId.set(p.id, { id: p.id, name: p.name || p.username || p.id });
  res.json({ pages: [...byId.values()] });
}));

router.get('/clone/batches', asyncRoute(async (req, res) => {
  const clone = await import('../services/amb/cloneEngine.js');
  res.json(await clone.listBatches({ limit: Number(req.query.limit) || 25 }));
}));

router.get('/clone/batches/:batchId', asyncRoute(async (req, res) => {
  const clone = await import('../services/amb/cloneEngine.js');
  res.json(await clone.getBatch(req.params.batchId));
}));

router.post('/clone/batches', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const clone = await import('../services/amb/cloneEngine.js');
  const { batchId, sourceAccountId, destinationAccountIds, campaignIds, scheduleLocalTime, executionMode, startAt, nativeSchedule, destinationPageId, destinationInstagramId, identityMap, pixelMap, allowPageOnlyIg, copyValidAdsOnly, recreateBoosted } = req.body || {};
  res.status(201).json(await clone.createBatch({ batchId, sourceAccountId, destinationAccountIds, campaignIds, scheduleLocalTime, executionMode, startAt, nativeSchedule: nativeSchedule === true, destinationPageId, destinationInstagramId, identityMap, pixelMap, allowPageOnlyIg, copyValidAdsOnly, recreateBoosted, userId: req.user.id }));
}));

router.post('/clone/batches/:batchId/copy-valid-only', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const clone = await import('../services/amb/cloneEngine.js');
  res.json(await clone.setBatchCopyValidOnly({ batchId: req.params.batchId, copyValidAdsOnly: req.body?.copyValidAdsOnly !== false, userId: req.user.id }));
}));

// Supply a destination URL for one ad that came back NEEDS_INPUT (URL not
// recoverable from Meta). Reuses the existing Campaign/Ad Set; retries only
// that creative + ad. { sourceAdId, url, resume? }
router.post('/clone/batches/:batchId/ad-url', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const clone = await import('../services/amb/cloneEngine.js');
  res.json(await clone.setBatchAdUrl({ batchId: req.params.batchId, sourceAdId: req.body?.sourceAdId, url: req.body?.url, resume: req.body?.resume !== false, userId: req.user.id }));
}));

router.post('/clone/batches/:batchId/approve', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const clone = await import('../services/amb/cloneEngine.js');
  res.json(await clone.approveBatch({ batchId: req.params.batchId, userId: req.user.id }));
}));

router.post('/clone/batches/:batchId/resume', requireRole('ADMIN', 'MANAGER'), asyncRoute(async (req, res) => {
  const clone = await import('../services/amb/cloneEngine.js');
  res.json(await clone.resumeBatch({ batchId: req.params.batchId, userId: req.user.id }));
}));

router.post('/clone/batches/:batchId/cancel', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const clone = await import('../services/amb/cloneEngine.js');
  res.json(await clone.cancelBatch({ batchId: req.params.batchId, userId: req.user.id }));
}));

// Re-fetch every created object from Meta and diff it against the source
// (never trusts the POST response). MATCH / WARNING / MISMATCH per field.
router.get('/clone/batches/:batchId/verify', asyncRoute(async (req, res) => {
  const { verifyBatch } = await import('../services/amb/cloneVerify.js');
  res.json(await verifyBatch(req.params.batchId));
}));
router.get('/clone/jobs/:jobId/verify', asyncRoute(async (req, res) => {
  const { verifyJob } = await import('../services/amb/cloneVerify.js');
  res.json(await verifyJob(req.params.jobId));
}));

// Live Meta review + delivery picture for one cloned job (for the "حالة مراجعة
// Meta" panel on a scheduled clone). Read-only, polls Meta on demand.
router.get('/clone/jobs/:jobId/meta-status', asyncRoute(async (req, res) => {
  const clone = await import('../services/amb/cloneEngine.js');
  res.json(await clone.getCloneJobMetaStatus(req.params.jobId));
}));

// ---------------------------------------------------------------------------
// ADVANCED CAMPAIGN SCHEDULING — per copied campaign. Reads: ADMIN|MANAGER.
// Anything that arms or triggers a Meta write (create / approve / edit /
// cancel / run-now / pause-now): ADMIN. The server-side scheduler executes at
// the approved times with a live Meta revalidation; the browser is never in
// the loop.
// ---------------------------------------------------------------------------
router.get('/schedules', asyncRoute(async (req, res) => {
  const s = await import('../services/amb/campaignSchedule.js');
  res.json(await s.listSchedules({
    batchId: req.query.batchId || undefined,
    status: req.query.status || undefined,
    cloneJobId: req.query.cloneJobId || undefined,
    includeTerminal: req.query.includeTerminal !== 'false',
    limit: Number(req.query.limit) || 100,
  }));
}));

router.get('/schedules/:id', asyncRoute(async (req, res) => {
  const s = await import('../services/amb/campaignSchedule.js');
  res.json(await s.getSchedule(req.params.id));
}));

router.post('/schedules', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const s = await import('../services/amb/campaignSchedule.js');
  const { cloneJobId, mode, timezone, startDate, startTime, endDate, endTime } = req.body || {};
  res.status(201).json(await s.createSchedule({ cloneJobId, mode, timezone, startDate, startTime, endDate, endTime, userId: req.user.id }));
}));

router.post('/schedules/:id/approve', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const s = await import('../services/amb/campaignSchedule.js');
  res.json(await s.approveSchedule({ id: req.params.id, userId: req.user.id }));
}));

router.patch('/schedules/:id', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const s = await import('../services/amb/campaignSchedule.js');
  const { mode, timezone, startDate, startTime, endDate, endTime, removeEnd } = req.body || {};
  res.json(await s.editSchedule({ id: req.params.id, mode, timezone, startDate, startTime, endDate, endTime, removeEnd, userId: req.user.id }));
}));

router.post('/schedules/:id/cancel', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const s = await import('../services/amb/campaignSchedule.js');
  res.json(await s.cancelSchedule({ id: req.params.id, userId: req.user.id }));
}));

router.post('/schedules/:id/run-now', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const s = await import('../services/amb/campaignSchedule.js');
  res.json(await s.runNowSchedule({ id: req.params.id, userId: req.user.id }));
}));

router.post('/schedules/:id/pause-now', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const s = await import('../services/amb/campaignSchedule.js');
  res.json(await s.pauseNowSchedule({ id: req.params.id, userId: req.user.id }));
}));

// ---------------------------------------------------------------------------
// Media Asset Library — one deduplicated catalogue of every creative running
// across the connected Meta ad accounts. Discovery is automatic (piggy-backs
// the sync) + on-demand per account. Reads / corrections / scan:
// ADMIN|MANAGER. Winner-scaling (creates an unapproved Clone & Schedule
// batch): ADMIN, same tier as clone creation.
// ---------------------------------------------------------------------------
router.get('/media-library', asyncRoute(async (req, res) => {
  const ml = await import('../services/amb/mediaLibrary.js');
  res.json(await ml.listAssets({
    productId: req.query.productId, accountId: req.query.accountId, format: req.query.format,
    q: req.query.q, windowName: req.query.window,
  }));
}));

router.get('/media-library/intel', asyncRoute(async (req, res) => {
  const { mediaLibraryIntel } = await import('../services/amb/mediaLibraryIntel.js');
  res.json(await mediaLibraryIntel({ windowName: req.query.window }));
}));

router.get('/media-library/assets/:id', asyncRoute(async (req, res) => {
  const ml = await import('../services/amb/mediaLibrary.js');
  res.json(await ml.getAssetDetail({ assetId: req.params.id, windowName: req.query.window }));
}));

router.patch('/media-library/assets/:id', asyncRoute(async (req, res) => {
  const ml = await import('../services/amb/mediaLibrary.js');
  res.json(await ml.updateAsset({ assetId: req.params.id, patch: req.body || {}, userId: req.user.id }));
}));

router.post('/media-library/scan', asyncRoute(async (req, res) => {
  const ml = await import('../services/amb/mediaLibrary.js');
  const { getDecryptedToken } = await import('../services/metaAuth.js');
  const accountId = String(req.body?.accountId || '');
  if (!accountId) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'accountId مطلوب.' });
  let token;
  try { token = await getDecryptedToken(); } catch (e) { return res.status(400).json({ error: 'NOT_CONNECTED', message: e.message }); }
  res.json(await ml.syncMediaLibraryForAccount({ adAccountId: accountId, token, maxNew: Number(req.body?.max) || 60 }));
}));

router.post('/media-library/assets/:id/scaling-plan', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const { buildScalingPlan } = await import('../services/amb/mediaLibraryIntel.js');
  const { destinationAccountIds, scheduleLocalTime, destinationPageId, recreateBoosted, window } = req.body || {};
  res.status(201).json(await buildScalingPlan({ assetId: req.params.id, destinationAccountIds, scheduleLocalTime, destinationPageId, recreateBoosted, windowName: window, userId: req.user.id }));
}));

// ---------------------------------------------------------------------------
// Campaign Launch Builder ("رفع الكامبين") — Phase B: job/state persistence
// only, zero Meta writes. Creates BRAND NEW campaigns from scratch (unlike
// /clone/* above, which copies an existing one) — see launchBuilder.js and
// schema.prisma's AmbLaunchJob comment for the full rationale. Reads are
// ADMIN|MANAGER (the router-level gate above already covers this); anything
// that creates/cancels a job is ADMIN-only, matching the tiering used by
// /clone/batches and /scale/execute above.
// ---------------------------------------------------------------------------
// Phase C — read-only Meta discovery for the wizard. Reuses the exact same
// metaGraphClient.js helpers /clone/accounts and /clone/identities already
// call, through the same metaAuth.js connection. No write of any kind.
router.get('/launch/discovery/ad-accounts', asyncRoute(async (req, res) => {
  const launch = await import('../services/amb/launchBuilder.js');
  res.json(await launch.discoverLaunchAdAccounts());
}));
router.get('/launch/discovery/account-assets', asyncRoute(async (req, res) => {
  const launch = await import('../services/amb/launchBuilder.js');
  const adAccountId = String(req.query.adAccountId || '');
  if (!adAccountId) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'adAccountId مطلوب.' });
  res.json(await launch.getLaunchAccountAssets(adAccountId, { force: req.query.force === '1' }));
}));
// Final core execution step — real Meta region-targeting search (never a
// hardcoded governorate->key table). Used by the wizard's audience/geo step
// and by the Action Plan handoff's own one-time governorate resolution.
router.get('/launch/geo-search', asyncRoute(async (req, res) => {
  const launch = await import('../services/amb/launchBuilder.js');
  res.json({ results: await launch.searchLaunchGeoLocations(String(req.query.q || '')) });
}));
// «AI Smart Targeting» — read only: analyses one product and proposes gender / age / Meta-verified interests / placements / locations with reasons. Writes nothing (not even to Meta).
router.post('/launch/smart-targeting', asyncRoute(async (req, res) => {
  const { suggestSmartTargeting } = await import('../services/amb/smartTargeting.js');
  res.json(await suggestSmartTargeting({ productId: Number(req.body?.productId) }));
}));
// «الجمهور»: Meta custom / remarketing / lookalike audiences. Reads + advice for ADMIN|MANAGER; creating an audience is ADMIN only, needs confirm=true and passes the central Meta-write gate.
const audienceLib = () => import('../services/amb/audiences.js');
const audienceCall = (fn) => asyncRoute(async (req, res) => {
  try { res.json(await fn(req, await audienceLib())); }
  catch (err) { const status = err.status || err.statusCode || (err.graphCode ? 502 : null); if (!status) throw err; res.status(status).json({ error: 'AUDIENCE', message: err.message }); }
});
router.get('/launch/audiences', audienceCall(async (req, m) => {
  const { sourceEligibility } = await import('../services/amb/audienceRules.js');
  const list = await m.listAudiences(String(req.query.adAccountId || ''), { force: req.query.force === '1' });
  return { audiences: list.map((a) => ({ ...a, eligibility: sourceEligibility(a) })) };
}));
router.get('/launch/audiences/product', audienceCall(async (req, m) => m.productIdentity(Number(req.query.productId))));
router.post('/launch/audiences/plan', audienceCall(async (req, m) => { await m.assertAccount(req.body?.adAccountId); return m.planAudience(req.body || {}); }));
router.post('/launch/audiences/advisor', audienceCall(async (req) => (await import('../services/amb/audienceAdvisor.js')).adviseAudience(req.body || {})));
router.post('/launch/audiences/create', requireRole('ADMIN'), audienceCall(async (req, m) => { await m.assertAccount(req.body?.adAccountId); return m.createWebsiteAudience(req.body || {}, req.user); }));
router.post('/launch/audiences/lookalike', requireRole('ADMIN'), audienceCall(async (req, m) => { await m.assertAccount(req.body?.adAccountId); return m.createLookalike(req.body || {}, req.user); }));
// manual interest search for the targeting editor — Meta's real adinterest search (read only)
router.get('/launch/interest-search', asyncRoute(async (req, res) => {
  const { searchInterests } = await import('../services/amb/smartTargeting.js');
  res.json({ results: await searchInterests(String(req.query.q || '')) });
}));

// Smart Decision Center Phase 1 — Step 1 "المنتج": Store -> Product, the
// deterministic root-entity chain's starting point. Plain DB reads, zero
// Meta calls.
router.get('/launch/stores', asyncRoute(async (req, res) => {
  const launch = await import('../services/amb/launchBuilder.js');
  res.json({ stores: await launch.listLaunchStores() });
}));
router.get('/launch/products', asyncRoute(async (req, res) => {
  const launch = await import('../services/amb/launchBuilder.js');
  const storeId = req.query.storeId ? String(req.query.storeId) : null;
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  res.json({ products: await launch.listLaunchableProducts({ storeId, forceRefresh }) });
}));

router.get('/launch/jobs', asyncRoute(async (req, res) => {
  const launch = await import('../services/amb/launchBuilder.js');
  res.json({ jobs: await launch.listJobs({ limit: req.query.limit, cursor: req.query.cursor }) });
}));
router.get('/launch/jobs/:jobId', asyncRoute(async (req, res) => {
  const launch = await import('../services/amb/launchBuilder.js');
  const job = await launch.getJob(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'طلب الرفع غير موجود.' });
  res.json(job);
}));
// Early pre-check for the wizard (same mandatory validation createDraftJob/publish enforce): resolves every landing URL to a verified store + product and compares it
// with the selected product. Read-only — no job is created, nothing is sent to Meta.
router.post('/launch/validate-landing', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const { validateLaunchLanding } = await import('../services/amb/launchLandingValidation.js');
  const b = req.body || {}; const productId = Number(b.productId);
  if (!Number.isInteger(productId) || productId <= 0) return res.status(400).json({ error: 'لازم تختار منتج.' });
  const product = await prisma.product.findUnique({ where: { id: productId }, select: { id: true, store_id: true, easy_orders_uuid: true, product_name: true } });
  if (!product) return res.status(404).json({ error: 'المنتج غير موجود.' });
  const campaigns = (Array.isArray(b.campaigns) ? b.campaigns : []).slice(0, 10).map((c) => ({ name: String(c?.name || ''), websiteUrl: String(c?.websiteUrl || '') }));
  const r = await validateLaunchLanding({ product, campaigns });
  res.json({ ok: r.ok, blocked: !r.ok, errors: r.errors, evidence: r.evidence });
}));
router.post('/launch/jobs', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const launch = await import('../services/amb/launchBuilder.js');
  const { jobId, ...input } = req.body || {};
  const job = await launch.createDraftJob({ jobId, userId: req.user.id, input });
  res.status(201).json(job);
}));
// Bare-minimum job shell, created as soon as the wizard reaches the videos
// step, so uploads have a real job_id to attach to before the rest of the
// wizard (budget/pixel/campaigns) is filled in. The SAME jobId is reused by
// POST /launch/jobs above once the owner reaches Review — see createDraftJob().
router.post('/launch/jobs/:jobId/start', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const launch = await import('../services/amb/launchBuilder.js');
  const { adAccountId, adAccountName, productId } = req.body || {};
  res.status(201).json(await launch.startLaunchJob({ jobId: req.params.jobId, userId: req.user.id, adAccountId, adAccountName, productId }));
}));
router.post('/launch/jobs/:jobId/cancel', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const launch = await import('../services/amb/launchBuilder.js');
  res.json(await launch.cancelJob(req.params.jobId, req.user.id));
}));

// Phase E — real video upload. Deliberately a raw binary POST (Content-Type
// is the video's own mime type, never JSON/multipart) so the body reaches
// this handler as an untouched stream — express.json() above only engages
// for application/json and leaves every other content-type alone. Metadata
// travels via headers since there's no form encoding to carry it. Streams
// straight through to Meta's resumable upload (launchVideoUpload.js) —
// never buffers the whole file, never lets the access token reach the
// browser. Response is newline-delimited JSON so the frontend can read
// live progress as it polls-free-streams; if that ever proves unreliable
// across browsers, the /progress GET below is the fallback the frontend
// already polls independently.
router.post('/launch/jobs/:jobId/videos/:slotKey', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const { jobId, slotKey } = req.params;
  const originalFilename = decodeURIComponent(req.get('X-Filename') || slotKey);
  const contentHash = req.get('X-Content-Hash') || null;
  const fileSize = Number(req.get('Content-Length'));
  const mimeType = req.get('Content-Type') || null;
  const durationHeader = Number(req.get('X-Duration-Seconds'));
  const durationSeconds = Number.isFinite(durationHeader) && durationHeader > 0 ? durationHeader : null;

  const launch = await import('../services/amb/launchBuilder.js');
  const videoUpload = await import('../services/amb/launchVideoUpload.js');

  if (!Number.isFinite(fileSize) || fileSize <= 0) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'حجم الملف غير معروف — أعد المحاولة.' });
  const job = await prisma.ambLaunchJob.findUnique({ where: { job_id: jobId } });
  if (!job) return res.status(404).json({ error: 'NOT_FOUND', message: 'طلب الرفع غير موجود.' });

  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  const send = (obj) => res.write(JSON.stringify(obj) + '\n');

  const { row: videoRow, duplicateOfSlotKey } = await launch.registerVideoSlot({ jobId, slotKey, originalFilename, contentHash, sizeBytes: fileSize, mimeType, durationSeconds });

  // Idempotent short-circuit — already uploaded (e.g. a refreshed page retrying the same slot).
  if (videoRow.status === 'UPLOADED' && videoRow.meta_video_id) {
    send({ type: 'done', videoId: videoRow.meta_video_id, reused: true });
    return res.end();
  }

  // Same file already uploaded under a different slot in this job — reuse its Meta video_id, never re-upload the identical bytes.
  if (duplicateOfSlotKey) {
    const dup = await prisma.ambLaunchVideoAsset.findUnique({ where: { job_id_slot_key: { job_id: jobId, slot_key: duplicateOfSlotKey } } });
    if (dup?.status === 'UPLOADED' && dup.meta_video_id) {
      await launch.markVideoResult({ jobId, slotKey, status: 'UPLOADED', metaVideoId: dup.meta_video_id });
      send({ type: 'done', videoId: dup.meta_video_id, reused: true, dedupedFrom: duplicateOfSlotKey });
      return res.end();
    }
  }

  let token;
  try {
    token = await videoUpload.requireLaunchToken();
  } catch (e) {
    await launch.markVideoResult({ jobId, slotKey, status: 'FAILED', error: e.message }).catch(() => {});
    send({ type: 'error', message: e.message });
    return res.end();
  }

  await launch.markVideoResult({ jobId, slotKey, status: 'UPLOADING' }).catch(() => {});
  try {
    const { videoId } = await videoUpload.streamUploadVideoToMeta({
      req, adAccountId: job.ad_account_id, fileSize, token, jobId, slotKey,
    });
    await launch.markVideoResult({ jobId, slotKey, status: 'UPLOADED', metaVideoId: videoId });
    send({ type: 'done', videoId });
  } catch (err) {
    await launch.markVideoResult({ jobId, slotKey, status: 'FAILED', error: err.metaError?.message || err.message }).catch(() => {});
    send({ type: 'error', message: err.metaError?.message || err.message });
  }
  res.end();
}));

// Lightweight polling fallback for live progress — the main POST above
// already streams progress inline, but a proxy or an older browser may
// buffer that response; this GET reads the same in-memory tracker directly.
router.get('/launch/jobs/:jobId/videos/:slotKey/progress', asyncRoute(async (req, res) => {
  const videoUpload = await import('../services/amb/launchVideoUpload.js');
  res.json(videoUpload.getUploadProgress(req.params.jobId, req.params.slotKey) || { bytesSent: 0, totalBytes: 0 });
}));

// Permanently drops one video slot (never used for an UPLOADED slot from the
// UI — see deleteVideoSlot's own comment). Needed so removing a FAILED slot
// actually sticks instead of being resurrected by the Review step's forced
// backend re-sync.
router.delete('/launch/jobs/:jobId/videos/:slotKey', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const launch = await import('../services/amb/launchBuilder.js');
  res.json(await launch.deleteVideoSlot({ jobId: req.params.jobId, slotKey: req.params.slotKey }));
}));

// Image upload — the "الفيديوهات" step's mixed creative pool (explicit
// request: images alongside videos in the same dropzone, not a separate
// step/table the wizard treats differently). Much simpler than the video
// route: Meta's /adimages upload is one real POST, no resumable
// start/transfer/finish phases — so this reads the whole (small, image-
// sized) body into memory and returns a single JSON response, never NDJSON
// progress lines like the video route needs for a multi-GB resumable
// upload. Raw binary POST body, same convention as the video route.
router.post('/launch/jobs/:jobId/images/:slotKey', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const { jobId, slotKey } = req.params;
  const originalFilename = decodeURIComponent(req.get('X-Filename') || slotKey);
  const contentHash = req.get('X-Content-Hash') || null;
  const fileSize = Number(req.get('Content-Length'));
  const mimeType = req.get('Content-Type') || null;
  const widthHeader = Number(req.get('X-Width'));
  const heightHeader = Number(req.get('X-Height'));
  const width = Number.isFinite(widthHeader) && widthHeader > 0 ? widthHeader : null;
  const height = Number.isFinite(heightHeader) && heightHeader > 0 ? heightHeader : null;

  const launch = await import('../services/amb/launchBuilder.js');
  const videoUpload = await import('../services/amb/launchVideoUpload.js'); // requireLaunchToken() is generic, not video-specific
  const { uploadAdImageBuffer } = await import('../services/metaGraphClient.js');

  if (!Number.isFinite(fileSize) || fileSize <= 0) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'حجم الملف غير معروف — أعد المحاولة.' });
  const job = await prisma.ambLaunchJob.findUnique({ where: { job_id: jobId } });
  if (!job) return res.status(404).json({ error: 'NOT_FOUND', message: 'طلب الرفع غير موجود.' });

  const { row: imageRow, duplicateOfSlotKey } = await launch.registerImageSlot({ jobId, slotKey, originalFilename, contentHash, sizeBytes: fileSize, mimeType, width, height });

  // Idempotent short-circuit — already uploaded (e.g. a refreshed page retrying the same slot).
  if (imageRow.status === 'UPLOADED' && imageRow.meta_image_hash) {
    return res.status(201).json({ imageHash: imageRow.meta_image_hash, reused: true });
  }

  // Same file already uploaded under a different slot in this job — reuse its Meta image_hash, never re-upload the identical bytes.
  if (duplicateOfSlotKey) {
    const dup = await prisma.ambLaunchImageAsset.findUnique({ where: { job_id_slot_key: { job_id: jobId, slot_key: duplicateOfSlotKey } } });
    if (dup?.status === 'UPLOADED' && dup.meta_image_hash) {
      await launch.markImageResult({ jobId, slotKey, status: 'UPLOADED', metaImageHash: dup.meta_image_hash });
      return res.status(201).json({ imageHash: dup.meta_image_hash, reused: true, dedupedFrom: duplicateOfSlotKey });
    }
  }

  let token;
  try {
    token = await videoUpload.requireLaunchToken();
  } catch (e) {
    await launch.markImageResult({ jobId, slotKey, status: 'FAILED', error: e.message }).catch(() => {});
    return res.status(400).json({ error: 'VALIDATION_ERROR', message: e.message });
  }

  await launch.markImageResult({ jobId, slotKey, status: 'UPLOADING' }).catch(() => {});
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const buffer = Buffer.concat(chunks);
    const { hash } = await uploadAdImageBuffer(token, job.ad_account_id, buffer);
    await launch.markImageResult({ jobId, slotKey, status: 'UPLOADED', metaImageHash: hash });
    res.status(201).json({ imageHash: hash });
  } catch (err) {
    await launch.markImageResult({ jobId, slotKey, status: 'FAILED', error: err.metaError?.message || err.message }).catch(() => {});
    res.status(502).json({ error: 'META_ERROR', message: err.metaError?.message || err.message });
  }
}));

router.delete('/launch/jobs/:jobId/images/:slotKey', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const launch = await import('../services/amb/launchBuilder.js');
  res.json(await launch.deleteImageSlot({ jobId: req.params.jobId, slotKey: req.params.slotKey }));
}));

// Phase F — the FIRST real Meta write. Deliberately narrow: exactly one
// Campaign -> one Ad Set -> one Creative (reusing an already-uploaded real
// video) -> one Ad, everything created PAUSED. ADMIN-only, and gated
// behind explicit owner approval in the UI before this is ever called —
// this is not part of any automatic flow.
router.post('/launch/jobs/:jobId/publish-test', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const publish = await import('../services/amb/launchPublish.js');
  const { campaignIndex, videoSlotKey } = req.body || {};
  res.json(await publish.publishSingleTestItem({ jobId: req.params.jobId, campaignIndex: Number.isFinite(Number(campaignIndex)) ? Number(campaignIndex) : 0, videoSlotKey }));
}));

// Phase G — the real bulk publish queue's explicit start/resume entry
// point. Re-validates everything server-side before flipping the job to
// PUBLISHING; does NOT create anything on Meta itself — the durable
// scheduler tick (launchScheduler.js) picks PUBLISHING jobs up on its own
// next tick, so this returns immediately. Idempotent: calling it again on
// an already-PUBLISHING or already-COMPLETE job is a safe no-op, so a
// double-click or a retried request never starts a second run.
router.post('/launch/jobs/:jobId/publish', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const publish = await import('../services/amb/launchPublish.js');
  res.json(await publish.startLaunchQueue({ jobId: req.params.jobId, userId: req.user.id }));
}));

// Live progress for the queue UI — per-campaign status plus real ad-set/ad
// counts, computed fresh from amb_launch_object_map on every call (never
// cached), so a browser refresh always reflects the true persisted state.
router.get('/launch/jobs/:jobId/queue-status', asyncRoute(async (req, res) => {
  const publish = await import('../services/amb/launchPublish.js');
  const progress = await publish.getQueueProgress(req.params.jobId);
  if (!progress) return res.status(404).json({ error: 'NOT_FOUND', message: 'طلب الرفع غير موجود.' });
  res.json(progress);
}));

// "إعادة المحاولة الآن" — a safe scheduling nudge only (clears a pending
// bounded-backoff wait so the next 30s tick acts immediately); creates
// nothing itself and refuses when the campaign is genuinely parked
// ACTION_REQUIRED (a human decision, not a timer, is what's blocking it).
router.post('/launch/jobs/:jobId/campaigns/:campaignIndex/retry-now', requireRole('ADMIN'), asyncRoute(async (req, res) => {
  const publish = await import('../services/amb/launchPublish.js');
  res.json(await publish.retryLaunchCampaignNow({ jobId: req.params.jobId, campaignIndex: Number(req.params.campaignIndex) }));
}));

// ---------------------------------------------------------------------------
// Settings — ADMIN only for writes.
// ---------------------------------------------------------------------------
router.get('/settings', asyncRoute(async (req, res) => res.json({ settings: await getAmbSettings(), defaults: ambDefaults() })));
router.put('/settings', requireRole('ADMIN'), asyncRoute(async (req, res) => res.json({ settings: await saveAmbSettings(req.body || {}) })));

// ---------------------------------------------------------------------------
// Budget Bump Engine — "📈 زيادة الميزانية". A precise, evidence-gated,
// compounding +25%/rollback-to-exact-prior business rule at Ad Set level,
// feeding the EXISTING INCREASE_BUDGET/DECREASE_BUDGET approve/execute
// pipeline (approveAndExecute/previewExecution above) — never a new
// publisher. OFF by default (settings.ambBumpEnabled).
// ---------------------------------------------------------------------------
router.get('/budget-bumps', asyncRoute(async (req, res) => {
  const connection = await getConnection();
  const adAccountId = connection?.selected_ad_account_id;
  if (!adAccountId) return res.json({ pending: [], approved: [], executed: [], rejected: [] });
  const rows = await prisma.ambRecommendation.findMany({
    where: { level: 'adset', ad_account_id: adAccountId, decision: { in: ['BUMP_ADSET_25', 'ROLLBACK_BUMP'] } },
    orderBy: { created_at: 'desc' }, take: 100,
  });
  const buckets = { pending: [], approved: [], executed: [], rejected: [] };
  for (const r of rows) {
    const card = { id: r.id, decision: r.decision, adsetName: r.adset_name, campaignName: r.campaign_name, productName: r.product_name, currentBudget: r.current_budget, recommendedBudget: r.recommended_budget, budgetChangePct: r.budget_change_pct, reason: r.reason, confidence: r.confidence, status: r.status, createdAt: r.created_at };
    if (r.status === 'PENDING') buckets.pending.push(card);
    else if (r.status === 'APPROVED') buckets.approved.push(card);
    else if (r.status === 'EXECUTED') buckets.executed.push(card);
    else if (r.status === 'REJECTED') buckets.rejected.push(card);
  }
  res.json(buckets);
}));
router.post('/budget-bumps/run', asyncRoute(async (req, res) => {
  const { runBudgetBumpAnalysis } = await import('../services/amb/budgetBumpOrchestrator.js');
  res.json(await runBudgetBumpAnalysis());
}));

export default router;
