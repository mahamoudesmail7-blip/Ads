import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import morgan from 'morgan';

import { logger } from './logger.js';
import { errorHandler } from './middleware/errorHandler.js';
import { serveFrontend } from './middleware/frontendFiles.js';

// Node's default behavior on an unhandled promise rejection is to crash the
// entire process — meaning a single overlooked `.catch()` anywhere (a
// background job, a fire-and-forget call, one buggy request handler) takes
// down the server for every user, not just the one request that hit it.
// Confirmed in production (2026-09-14): a bug in one PMC snapshot-compute
// request crashed and restarted the whole app. Log and continue instead —
// the underlying bug still needs fixing at its source, but it must never
// have this blast radius again.
process.on('unhandledRejection', (reason) => {
  logger.error('[UnhandledRejection] a promise rejected without being caught — fix at the source, but this must never crash the whole server', {
    message: reason?.message || String(reason), stack: reason?.stack,
  });
});

import healthRoutes from './routes/health.js';
import researchReferenceRoutes from './routes/researchReference.js';
import authRoutes from './routes/auth.js';
import productRoutes from './routes/products.js';
import orderRoutes from './routes/orders.js';
import settingsRoutes from './routes/settings.js';
import noteRoutes from './routes/notes.js';
import actionLogRoutes from './routes/actionLog.js';
import reportRoutes from './routes/reports.js';
import teamRoutes from './routes/team.js';
import assignmentRoutes from './routes/assignments.js';
import taskRoutes from './routes/tasks.js';
import inventoryRoutes from './routes/inventory.js';
import adminRoutes from './routes/admin.js';
import usersRoutes from './routes/users.js';
import accessRoutes from './routes/access.js';
import webhookRoutes from './routes/webhooks.js';
import inventoryWebhookRoutes from './routes/inventoryWebhook.js';
import easyOrdersRoutes from './routes/easyorders.js';
import easyOrdersImportRoutes from './routes/easyOrdersImport.js';
import lostOrdersRoutes from './routes/lostOrders.js';
import customersRoutes from './routes/customers.js'; // Customer Database — search/detail views (see routes/customers.js)
import adsIntelligenceRoutes from './routes/adsIntelligence.js';
import metaRoutes from './routes/meta.js';
import aiAssistantRoutes from './routes/aiAssistant.js';
import aiMediaBuyerRoutes from './routes/aiMediaBuyer.js';
import buyerActivityRoutes from './routes/buyerActivity.js';
import operatorRoutes from './routes/operator.js';
import operatorV2Routes from './routes/operatorV2.js';
import scaleCenterRoutes from './routes/scaleCenter.js';
import assistantTasksRoutes from './routes/assistantTasks.js';
import creativeFactoryRoutes from './routes/creativeFactory.js';
import ambMediaRoutes from './routes/ambMedia.js';
import productAnalyticsRoutes from './routes/productAnalytics.js';
import campaignDeliveryRoutes from './routes/campaignDelivery.js';
import { dbStore as cdStore } from './services/amb/campaignDeliveryStore.js';
import { dbStore } from './services/amb/productAnalyticsStore.js';
import { prisma } from './prisma.js';
import ambPagesRoutes from './routes/ambPages.js';
import ambTiktokRoutes from './routes/ambTiktok.js';
import socialRoutes from './routes/social.js';
import socialMediaPublicRoutes from './routes/socialMediaPublic.js';
import dailyTasksRoutes from './routes/dailyTasks.js';
import productStrategyRoutes from './routes/productStrategy.js';
import { startDailyTasksScheduler } from './services/dailyTasks/scheduler.js';
import productMarketingRoutes from './routes/productMarketing.js';
import storeSetupRoutes from './routes/storeSetup.js';
import workspaceRoutes from './routes/workspace.js';
import platformRoutes from './routes/platform.js';
import workspaceWebhookRoutes from './routes/workspaceWebhooks.js';
import { multiTenantEnabled } from './tenancy/context.js';
import { ensurePlatformSchema } from './tenancy/platform.js';
import { startLeadership } from './tenancy/leader.js';
import { connectionPlan } from './tenancy/clients.js';
import { loadDbStores } from './services/easyOrdersDbStores.js';
import aiUsageRoutes from './routes/aiUsage.js';
import metaUsageRoutes from './routes/metaUsage.js';
import autoScaleRoutes from './routes/autoScale.js';
import backupStatusRoutes from './routes/backupStatus.js';
import productResearchRoutes from './routes/productResearch.js';
import productResearchExperimentalRoutes from './routes/productResearchExperimental.js';
import winnerProductsRoutes from './routes/winnerProducts.js';
import { startEasyOrdersReconciliation } from './services/easyOrdersReconcile.js';
import { startAmbSnapshotScheduler, startAmbViewSyncScheduler } from './services/amb/snapshotSync.js';
import { startFundsWatch } from './services/amb/fundsWatch.js';
import { startAmbAudienceBreakdownScheduler } from './services/amb/audienceBreakdownSync.js';
import { startLiveCampaignAlertsScheduler } from './services/amb/liveCampaignAlerts.js';
import { startAdvisorEvaluatorScheduler } from './services/amb/advisorEvaluator.js';
import { startOperatorScheduler } from './services/amb/operatorScheduler.js';
import { startDailyPlanScheduler } from './services/amb/dailyPlans.js';
import { startAmbOutcomeScheduler } from './services/amb/outcomeEval.js';
import { startProductExperimentScheduler } from './services/amb/productExperiment.js';
import { startProductAutoAnalysisScheduler } from './services/amb/productAutoAnalysis.js';
import { startBudgetBumpScheduler } from './services/amb/budgetBumpOrchestrator.js';
import { startAutoScaleScheduler } from './services/amb/autoScale.js';
import { startAmbCloneScheduler } from './services/amb/cloneScheduler.js';
import { startLaunchScheduler } from './services/amb/launchScheduler.js';
import { startSocialScheduler } from './services/social/socialScheduler.js';
import { startCreativeFactoryScheduler } from './services/creativeFactory/scheduler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_ROOT = path.resolve(__dirname, '..', '..'); // order-monitor/ (one level above backend/)

const app = express();
const PORT = process.env.PORT || 4000;

app.set('trust proxy', 1); // Render/other PaaS sit behind a proxy — needed for secure cookies to work.

app.use(helmet({ contentSecurityPolicy: false })); // CSP off: this app is plain multi-page HTML/JS with inline-free scripts already; a strict default CSP would need per-page tuning first.
app.use(
  cors({
    origin: process.env.FRONTEND_URL || true,
    credentials: true,
  })
);
app.use(cookieParser());
// Inventory webhook: mounted BEFORE the global JSON parser — it needs the raw body (HMAC) and its own 256 KB limit. Public; authenticated by INVENTORY_WEBHOOK_SECRET.
app.use('/api/webhooks/inventory', inventoryWebhookRoutes);
app.use(express.json({ limit: '20mb' })); // 20mb: covers the IndexedDB export/import payload (admin.js) and base64-encoded Meta Ads export uploads (adsIntelligence.js).
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev', { stream: { write: (msg) => logger.info(msg.trim()) } }));

app.use('/health', healthRoutes);
app.use('/api/research-ref', researchReferenceRoutes); // PUBLIC, token-gated 25-minute copy of a reference photo so Google Lens can fetch it (see services/researchReferenceHost.js)
app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/notes', noteRoutes);
app.use('/api/action-log', actionLogRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/team', teamRoutes);
app.use('/api/assignments', assignmentRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/access', accessRoutes); // «صلاحيات التابات» (owner only)
app.use('/api/admin', adminRoutes);
if (multiTenantEnabled()) app.use('/api/webhooks/w/:token', workspaceWebhookRoutes); // each customer's own webhook address (token selects the workspace) — must come BEFORE the owner's bare routes
app.use('/api/webhooks', webhookRoutes); // public — authenticated via the `secret` header EasyOrders sends, not a user session
app.use('/api/easyorders', easyOrdersRoutes);
app.use('/api/easyorders/import', easyOrdersImportRoutes);
app.use('/api/lost-orders', lostOrdersRoutes);
app.use('/api/customers', customersRoutes);
app.use('/api/ai-intelligence', adsIntelligenceRoutes);
app.use('/api/meta', metaRoutes);
app.use('/api/ai-assistant', aiAssistantRoutes);
app.use('/api/ai-media-buyer/buyer-activity', buyerActivityRoutes); // BEFORE the manager-only router: login required, the viewer (owner / media buyer) decides what is shown
app.use('/api/ai-media-buyer', aiMediaBuyerRoutes); // AI Media Buyer — a new module INSIDE AI Intelligence (see routes/aiMediaBuyer.js)
app.use('/api/operator-v2', operatorV2Routes); // 🧭 AI Operator V2 — read-only campaign center (server-side filters / pagination), saved views, selection snapshots, bulk review preview. Writes nothing to Meta.
app.use('/api/operator', operatorRoutes); // 🤖 AI Operator — execution/automation layer INSIDE AI Media Buyer (SHADOW by default, see routes/operator.js)
app.use('/api/scale-center', scaleCenterRoutes); // 🚀 مركز التوسّع — Scale/Bump execution only, deliberately separate from AI Media Buyer's Decision Center (see routes/scaleCenter.js)
app.use('/api/assistant-tasks', assistantTasksRoutes); // 🤖 AI Media Buyer Operator — Task Engine (Phase 2 Slice 1, see routes/assistantTasks.js)
app.use('/api/amb-media/pages', ambPagesRoutes); // product-page projects (copy + designed images + videos), mounted BEFORE the generic media router
app.use('/api/product-strategy', productStrategyRoutes); // AI Product Targeting & Creative Strategy — analysis + text only, never writes to Meta
app.use('/api/daily-tasks', dailyTasksRoutes); // تاسكات اليوم — daily work distribution between media buyers (settings rows only, no Meta writes)
app.use('/api/amb-tiktok', ambTiktokRoutes); // TikTok campaigns (wizard → launch), ADMIN only
app.use('/api/social-media', socialMediaPublicRoutes); // PUBLIC signed media links (Meta fetches Story pictures / designed images / videos here) — token-authorised, read-only
app.use('/api/social', socialRoutes); // AI Social Media — Page publishing connection (own OAuth + encrypted storage, separate from the ads connection), ADMIN only
app.use('/api/amb-media', ambMediaRoutes); // AMB smart media tools for the launch wizard (provider keys now; finder/AI later)
app.use('/api/product-analytics', productAnalyticsRoutes(dbStore(prisma))); // «تحليل المنتجات»: read-only analytics; product costs / courier sheets / merged names live in «pa:» settings rows
app.use('/api/campaign-delivery', campaignDeliveryRoutes(cdStore(prisma), dbStore(prisma))); // «تسليم وربحية الحملات»: account -> campaigns with real orders / courier results; imports live in «cd:» settings rows
app.use('/api/creative-factory', creativeFactoryRoutes); // AI Creative Factory — AI product-image creation (see routes/creativeFactory.js)
app.use('/api/workspace', workspaceRoutes); // the setup wizard / connections / team invite / AI usage of the caller's own workspace
if (multiTenantEnabled()) app.use('/api/platform', platformRoutes); // platform-owner admin panel (customers, plans, AI) — platform owner only
app.use('/api/store-setup', storeSetupRoutes); // connect an Easy Orders store from the screen (ADMIN) — for a separate installation without server access
app.use('/api/product-marketing', productMarketingRoutes); // AI Product Marketing Center — "مركز التسويق الذكي للمنتج" (see routes/productMarketing.js)
app.use('/api/auto-scale', autoScaleRoutes); // daily automatic scale across the ad accounts (OFF until the owner switches it on)
app.use('/api/meta-usage', metaUsageRoutes); // who uses Meta's quota (ADMIN, read only)
app.use('/api/ai-usage', aiUsageRoutes); // AI Gateway admin usage/cost dashboard + health check (see routes/aiUsage.js)
app.use('/api/backup-status', backupStatusRoutes); // Backup & Recovery status page (informational only, see routes/backupStatus.js)
app.use('/api/product-research/experimental', productResearchExperimentalRoutes); // mounted before the general router below so its own path prefix always wins first — see that file's header for the isolation guarantee
app.use('/api/product-research', productResearchRoutes);
app.use('/api/winner-products', winnerProductsRoutes); // Winner Products Discovery Engine — "🔥 منتجات وينر" (see routes/winnerProducts.js)

// Serve the existing static frontend (order-monitor/) from this same
// service, so there's a single public URL. The backend, documents and every
// other file in that folder are private: serveFrontend (below) hands out the
// frontend only.
// no-store (not just no-cache): during active development the browser was
// observed serving a stale cached module/stylesheet even right after a
// fresh navigation — same issue already hit once with server.ps1's static
// serving. no-store forbids caching the response at all, which is the
// right trade-off for a tool where "did my edit actually apply?" must
// always be true.
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.set('Pragma', 'no-cache');
  next();
});
app.get('/', (req, res) => res.redirect(302, '/app.html')); // the app shell is the front door — every page opens inside it
app.use(serveFrontend(FRONTEND_ROOT)); // allow list: root pages + js/ css/ vendor/ — see middleware/frontendFiles.js

app.use((req, res) => res.status(404).json({ error: 'NOT_FOUND' }));
app.use(errorHandler);

if (multiTenantEnabled()) await ensurePlatformSchema().catch((e) => logger.error('PLATFORM_SCHEMA_FAILED', { message: e.message })); // multi-tenant catalogue (idempotent)
if (multiTenantEnabled()) { await startLeadership().catch((e) => logger.warn('SCHEDULER_LEADERSHIP_FAILED', { message: e.message })); const cp = connectionPlan(); if (!cp.ok) logger.warn('DB_CONNECTION_BUDGET_EXCEEDED', cp); else logger.info('DB connection budget', cp); }
await loadDbStores().catch((e) => logger.warn('EO_DB_STORES_LOAD_FAILED', { message: e.message })); // stores connected from the UI (empty on the main installation)
app.listen(PORT, () => {
  logger.info(`Order Monitor backend listening on http://localhost:${PORT}`, { frontendRoot: FRONTEND_ROOT });
});

startEasyOrdersReconciliation();

// AI Media Buyer background jobs — a 60s interval-gated Meta snapshot sync
// (default every 15 min; also refreshes the existing AdsDailyMetric when
// enabled in settings) and a 10-min outcome-evaluation pass for executed
// actions. Both no-op cleanly when Meta isn't connected.
startAmbSnapshotScheduler();
startAmbViewSyncScheduler();
startFundsWatch(); // low prepaid balance (< ambLowFundsThreshold, default 2,000 EGP) → CRITICAL alert, read only
startAmbAudienceBreakdownScheduler();
startLiveCampaignAlertsScheduler();
startAdvisorEvaluatorScheduler();
startOperatorScheduler();
startDailyPlanScheduler();
startAmbOutcomeScheduler();
startProductExperimentScheduler();
startProductAutoAnalysisScheduler();
startBudgetBumpScheduler();
startAutoScaleScheduler(); // OFF by default — does nothing until the owner switches it on in the scale page
// Campaign Clone & Schedule — 60s tick that activates cloned (PAUSED)
// campaigns at their per-destination scheduled time. No-ops when Meta isn't
// connected or ambCloneAutoActivate is off.
startAmbCloneScheduler();
startDailyTasksScheduler();
// Campaign Launch Builder — Phase G bulk-publish queue, 30s tick. Only ever
// acts on jobs already in PUBLISHING status (set exclusively by an explicit
// user approval via startLaunchQueue()); every object it creates is PAUSED.
startLaunchScheduler();
startSocialScheduler(); // AI Social Media: plan + publish (SIMULATION unless the owner switches to LIVE) + results
// AI Creative Factory — 8s tick that drives the image-generation job worker
// (and resumes jobs after a restart). No-ops when nothing is queued; never
// calls the image provider unless a job needs it.
startCreativeFactoryScheduler();
