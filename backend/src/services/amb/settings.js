// AI Media Buyer settings. Stored in the EXISTING `settings` JSON blob row
// (id='default'), same convention as routes/settings.js's DEFAULT_SETTINGS —
// a new field never needs a migration. Every key is prefixed `amb` so it can
// never collide with an existing threshold. Read-through with defaults so a
// fresh install behaves sensibly before the owner ever opens Settings.
import { assertAdAccountLimit } from '../../tenancy/limits.js';
import { isOwnerWorkspace } from '../../tenancy/context.js';
import { prisma } from '../../prisma.js';

// Every dangerous automatic action defaults OFF. Approval Mode is the default
// operating mode. Autopilot is disabled until the owner explicitly turns it
// on AND enables the specific action classes below.
// MULTI-TENANT: the defaults below include the PLATFORM OWNER's own ad accounts (ambViewAccountIds). A customer workspace must start with NONE of them.
export const TENANT_AMB_OVERRIDES = Object.freeze({ ambViewAccountIds: [], ambReportOnlyAccountIds: [] });
export const AMB_DEFAULT_SETTINGS = {
  ambExecutionMode: 'APPROVAL',        // ADVISORY | APPROVAL | AUTOPILOT
  ambSyncIntervalMinutes: 15,
  // Ad accounts the Home dashboard can be switched to (VIEW-ONLY: read-only Meta sync + analysis; every write still goes through the single connected account). Ahmed Samy / Hady / Yasser.
  // AI Operator on every switchable account (see services/amb/operatorAccounts.js). OFF until the owner switches it on: the connected account is processed exactly as before.
  ambOperatorAllAccounts: false,
  // Funds watch: an ad account whose available prepaid balance falls below this (EGP) raises a CRITICAL alert ("may stop for lack of funds"). See services/amb/fundsWatch.js.
  ambLowFundsThreshold: 2000,
  // REPORT-ONLY accounts: switchable (switcher / «نظرة سريعة» card, snapshots synced read-only) but NO AI Operator pass and NO background extras (AI creative analysis, media-library scan). Added for accounts the owner only wants to watch.
  ambReportOnlyAccountIds: [],
  // «نظرة سريعة» best-products block: a product qualifies with at least this many orders today and a cost per order at or below this ceiling (EGP). See services/amb/topProductsToday.js.
  ambTopProductsMaxCpa: 150,
  ambTopProductsMinOrders: 3,
  ambViewAccountIds: ['act_1518142859790043', 'act_877011384919552', 'act_1370863561334304'],
  ambAlsoRefreshAdsDailyMetric: true,  // piggy-back the existing metaSync.runSync so the current AI Intelligence page goes live too
  ambDefaultPricingMultiplier: 3,
  ambDefaultTargetCpa: 120,            // EGP
  ambDefaultCurrency: 'EGP',
  ambNoPurchaseStopMultiplier: 2,      // "No Purchase Stop Threshold" = Target CPA × this
  ambMaxBudgetIncreasePct: 20,         // per single action
  ambScalingCooldownHours: 24,
  ambMaxDailyBudgetIncreasePct: 50,    // across all actions on one entity in 24h
  ambMaxAllowedDailyLoss: 1000,        // EGP — rule engine blocks further scaling / flags P0 past this
  ambMaxAutoExecutionAmount: 500,      // EGP — autopilot may not apply a budget delta larger than this
  ambMinPurchasesBeforeScaling: 5,
  ambMinSpendBeforeDecision: 150,      // EGP
  ambAnalysisLookbackDays: 7,
  ambScaleCpaBetterPct: 10,            // CPA must be at least this % under target before any scale is considered
  ambCreativeFatigueFreqThreshold: 3.5,
  // Live Campaign Intelligence Slice 2 — periodic audience-breakdown history
  // capture (age/gender/geo). Deliberately its own, much longer interval than
  // ambSyncIntervalMinutes: a Meta breakdown call is a heavier request than
  // the core performance sync and only needs enough resolution for real
  // hour-scale trend arrows, never every-15-minutes.
  ambAudienceBreakdownIntervalMinutes: 60,
  ambAudienceBreakdownMaxProductsPerTick: 5, // rate-limit guard — bounded batch per tick, same convention as activateDueJobs()'s take:50
  // Live Campaign Intelligence Slice 4 — configurable continuous alerts.
  // Default OFF: this turns on a NEW automatic background behavior (calling
  // the existing get_incidents() pipeline + two new custom-threshold checks
  // for every live product on a timer) that didn't run unattended before —
  // same "every dangerous/new automatic action defaults OFF" rule as every
  // other autopilot-style setting above. Turning it on raises real alerts
  // through the EXISTING generic alerts.js pipeline; it never executes an
  // action by itself.
  // Smart Advisor (2026-10-02) — one bounded evaluator tick; it only reads already-synced data and writes the advisor's own tables (never a Meta/EasyOrders call).
  ambAdvisorEvaluatorEnabled: true,
  ambAdvisorEvaluatorIntervalMinutes: 30,
  ambAdvisorMaxProductsPerTick: 4,
  ambAdvisorImprovePct: 10,            // % relative improvement of the primary metric to count as "improved"
  ambAdvisorWorsePct: 15,              // % relative deterioration of CPA that counts as a failed guardrail
  ambAdvisorHarmfulCpaPct: 25,         // % CPA deterioration (with a worse primary metric) that makes an outcome HARMFUL
  ambAdvisorStopAfterFailedAttempts: 3,     // recovery plan: STOP is recommended after this many evaluated, failed/harmful attempts...
  ambAdvisorStopCpaMultiplier: 1.5,         // ...while CPA is still above Target CPA × this
  ambLiveAlertsEnabled: false,
  ambLiveAlertIntervalMinutes: 30,
  ambLiveAlertMaxProductsPerTick: 5,
  ambLiveAlertCpaThreshold: null,             // EGP — null = this specific check is off; still requires the existing ambMinPurchasesBeforeScaling sample gate before it can fire
  ambLiveAlertSpendNoPurchaseThreshold: null, // EGP — null = off
  // Autopilot action allow-list (all OFF by default)
  ambAllowAutoOpen: false,                  // AI Operator: allow AUTOPILOT to re-activate a PAUSED campaign (opening is riskier than pausing, so it has its own switch)
  ambAllowAutoPause: false,
  ambInventoryApiStaleHours: 72,            // Inventory API stock older than this is STALE (stock unknown — never zero) for a product approved as API-primary
  ambAllowAutoScale: false,                 // AI Operator: the strategic permission to scale a winner (SCALE_UP also needs ambAllowAutoBudgetIncrease)
  ambAllowAutoBudgetIncrease: false,
  ambAllowAutoBudgetDecrease: false,
  ambAllowDuplicationActions: false,
  // Campaign Clone & Schedule
  ambCloneDefaultActivationTime: '00:00',   // HH:MM in each destination account's timezone
  ambCloneAutoActivate: true,               // scheduler flips cloned (PAUSED) campaigns ACTIVE at the scheduled time; set false to hold them
  ambCloneMaxCampaignsPerBatch: 20,         // guard on one clone batch
  ambCloneNativeSchedule: false,            // OPT-IN: scheduled clones use native Meta start_time (campaign/ad sets/ads ACTIVE now → Meta reviews immediately, zero spend, auto-delivers at start). Default OFF keeps the create-PAUSED-then-flip behaviour.
  // Media Asset Library
  ambMediaLibraryAutoDiscover: true,        // fold new creatives into the library on every sync
  ambMediaLibraryScanDays: 30,              // how far back a discovery pass looks for creatives
  // Budget Bump Engine — "قواعد التشغيل" (all editable; Bump/Autopilot itself stays OFF unless ambBumpEnabled is explicitly turned on)
  ambBumpEnabled: false,
  ambBumpCpaSuccessThreshold: 80,           // EGP — below this, with enough evidence, propose +bumpPct%
  ambBumpPct: 25,
  ambBumpRollbackCpaThreshold: 100,         // EGP — above this post-bump, with enough evidence, propose restoring the exact prior budget
  ambBumpMinPurchases: 5,
  ambBumpMinSpend: 150,                     // EGP
  ambBumpMinEvalHours: 6,
  ambBumpMaxPerDay: 1,
  ambBumpCooldownHours: 24,
  ambBumpRollbackCooldownHours: 48,
  ambBumpMaxDailyBudget: null,              // EGP — no cap unless set
  ambBumpAutopilot: false,                  // reserved for a future per-rule autopilot toggle — NEVER silently enabled by this build
  // Product Growth & Profit Intelligence — Profit Brain / Money Guard / Stock Guard (Phase 3, Slice 1)
  ambProfitMarginThinPct: 15,          // % — real net margin below this (but still positive) classifies as MARGIN_THIN
  ambProfitBreakEvenBandPct: 3,        // % — symmetric band around 0 net margin classified as BREAK_EVEN
  ambStockGuardMinDaysForScale: 14,    // days of stock remaining below this → Scale gets a WARN risk flag
  ambStockGuardVelocityWindowDays: 14, // trailing window used to compute real sales velocity for days-remaining
};

/** The defaults of the CURRENT workspace: the owner's workspace keeps today's values exactly; any other workspace starts without the owner's ad accounts. */
export function ambDefaults() { return isOwnerWorkspace() ? AMB_DEFAULT_SETTINGS : { ...AMB_DEFAULT_SETTINGS, ...TENANT_AMB_OVERRIDES }; }

/** Merged AMB settings — DEFAULTS <- whatever the owner saved. Only the `amb…` keys are returned. */
export async function getAmbSettings() {
  const row = await prisma.settings.findUnique({ where: { id: 'default' } });
  const saved = row ? JSON.parse(row.data) : {};
  const out = { ...ambDefaults() };
  for (const k of Object.keys(AMB_DEFAULT_SETTINGS)) {
    if (saved[k] !== undefined && saved[k] !== null) out[k] = saved[k];
  }
  return out;
}

/** Persists a partial patch of AMB settings back into the shared blob, leaving every non-`amb` key untouched. ADMIN-gated at the route layer. */
export async function saveAmbSettings(patch) {
  const row = await prisma.settings.findUnique({ where: { id: 'default' } });
  const current = row ? JSON.parse(row.data) : {};
  const clean = {};
  if (patch && ('ambViewAccountIds' in patch)) { const conn = await prisma.metaConnection.findUnique({ where: { id: 'default' } }).catch(() => null); assertAdAccountLimit({ selected: conn?.selected_ad_account_id || null, viewIds: patch.ambViewAccountIds }); } // plan limit on ad accounts
  for (const [k, v] of Object.entries(patch || {})) {
    if (!k.startsWith('amb')) continue; // never let this endpoint write a non-AMB setting
    if (!(k in AMB_DEFAULT_SETTINGS)) continue;
    clean[k] = v;
  }
  const merged = { ...current, ...clean, id: 'default' };
  await prisma.settings.upsert({
    where: { id: 'default' },
    create: { id: 'default', data: JSON.stringify(merged) },
    update: { data: JSON.stringify(merged) },
  });
  return getAmbSettings();
}
