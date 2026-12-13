// 🤖 AI Operator — SCHEDULER. ONE bounded timer (never one per campaign), never overlapping, default no-op.
//   OFF       -> nothing runs.
//   SHADOW    -> evaluates + records decisions (never executes), reconciles old shadow decisions with hindsight.
//   APPROVAL  -> evaluates + PREPARES decisions for the owner. Never executes by itself.
//   AUTOPILOT -> evaluates; only rules marked AUTOPILOT whose every guard passes execute (see operatorEngine).
// Emergency Stop does NOT stop monitoring: evaluation continues so the dashboard stays truthful, but every guard blocks execution.
// Safety rails (spec 93): one tick at a time, a hard timeout per tick, exponential backoff after consecutive failures, reads synced snapshots only
// (never a Meta call per campaign), sequential awaits (small shared Prisma pool), candidates processed highest-risk first (spec 94).
import { tenantInterval } from '../../tenancy/scheduling.js';
import { TenantSlot } from '../../tenancy/tenantCollections.js';
import { isOwnerWorkspace } from '../../tenancy/context.js';
import { logger } from '../../logger.js';
import { getOperatorConfig, listRules } from './operatorStore.js';
import { evaluateOperator, detectPostScaleDeterioration, detectManualOverrides } from './operatorEngine.js';
import { getBudgetPolicy, evaluateBudgetOptimization } from './budgetOptimizer.js';
import { reconcileShadowOutcomes } from './operatorReports.js';
import { emitOperatorNotifications } from './operatorOps.js';
import { ensureAdvisorPlans } from './operatorIntegration.js';
import { detectManualChanges } from './manualChangeDetector.js';
import { runAutomationTick } from './automationEngine.js';

const INTERVAL_MS = 10 * 60_000;
const TICK_TIMEOUT_MS = 5 * 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;
let timer = null;
const st = { running: new TenantSlot(), lastRun: new TenantSlot(), failures: new TenantSlot(), nextRunAt: new TenantSlot() }; // per workspace: backoff / overlap / last result

export function getOperatorSchedulerStatus() {
  // MULTI-TENANT: the state below is per workspace (TenantSlot) — a workspace sees only its own last run / backoff.
  { const nra = st.nextRunAt.get() || 0; return { running: !!st.running.get(), lastRun: st.lastRun.get(), intervalMinutes: INTERVAL_MS / 60_000, started: !!timer, consecutiveFailures: st.failures.get() || 0, nextRunAt: nra ? new Date(nra).toISOString() : null }; }
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`operator tick timed out after ${ms}ms`)), ms).unref?.())]);

export async function runOperatorTick({ now = new Date(), deps = {}, extraAccount = false } = {}) {
  const config = await getOperatorConfig();
  if (extraAccount && config.mode === 'OFF') return { skipped: 'MODE_OFF' };
  // MANUAL (OFF): no rule evaluation, no advisor tick, no rollback preparation — only record what the OWNER changes by hand (Operator's own event rows, never Meta)
  if (config.mode === 'OFF') return { skipped: 'MODE_OFF', monitoringOnly: true, manualOverrides: await detectManualOverrides({ now }).catch((e) => ({ error: e.message })), manualChanges: await detectManualChanges({ now, throttleMin: 30 }).catch((e) => ({ error: e.message })) };
  const rules = (await listRules()).filter((r) => r.enabled);
  const out = { mode: config.mode, emergencyStop: config.emergency_stop, rules: rules.length };
  // one strategy: make sure every advertised product has a Smart Advisor plan before rules are judged against it (bounded: 3 products per tick)
  if (rules.length && !extraAccount) out.advisorPlans = await ensureAdvisorPlans({ max: 3, maxMs: 60_000 }).catch((e) => ({ error: e.message })); // product-level plans: built once, from the connected account
  if (rules.length) {
    const res = await evaluateOperator({ persist: true, now, deps, autoExecute: config.mode === 'AUTOPILOT' });
    out.evaluated = res.campaignsEvaluated; out.candidates = res.candidates.length; out.autoExecuted = res.autoExecuted || 0; out.summary = res.summary; out.expired = res.expired || 0;
  }
  await detectManualChanges({ now, throttleMin: 30 }).catch(() => null); // before any optimizer decision, so the owner's latest edit is already a cooldown
  // Automation engine (automatic PAUSE / budget INCREASE / REDUCE): SHADOW records, APPROVAL prepares, AUTOMATIC executes ONLY for products opted in + READY — all behind the central write gate. Open/Pause plans run from the daily-plan tick.
  out.automation = await runAutomationTick({ now, deps: deps.automation || {} }).catch((e) => ({ error: e.message }));
  // Daily zero-order spend check (own versioned policy; the time only decides WHEN the conditions are checked): prepares for the owner in APPROVAL, executes only in an approved AUTOMATIC setup, never touches the daily plans.
  out.zeroSpend = await (await import('./zeroSpendCheck.js')).runZeroSpendCheck({ now, deps: deps.zeroSpend || {} }).catch((e) => ({ error: e.message }));
  // Dynamic Budget Optimizer: OFF by default (policy.enabled=false). When the owner enables it, it records SHADOW/PREPARED decisions with their action history; it never writes to Meta from here.
  let optRows = [], optPolicy = null;
  try { const pol = await getBudgetPolicy(); optPolicy = pol; if (pol.enabled) { const r = await evaluateBudgetOptimization({ persist: true, now }); optRows = r.rows || []; out.budgetOptimizer = { counts: r.counts, persisted: r.persisted }; } } catch (e) { out.budgetOptimizer = { error: e.message }; }
  if (extraAccount) return out; // the rest are product-level / cross-account monitoring jobs (they already see every account's decisions): they run once, in the connected account's pass
  out.smartAlerts = await (await import('./smartAlerts.js')).runSmartAlerts({ now, rows: optRows.map((r) => ({ ...r, adAccountId: r.adAccountId || null })), policy: optPolicy }).catch((e) => ({ error: e.message })); // 10 operational situations → AmbAlert (deduped); raises alerts only, executes nothing
  // monitoring-side jobs always run (they only write the Operator's own rows / prepare rollbacks, never execute)
  out.manualOverrides = await detectManualOverrides({ now }).catch((e) => ({ error: e.message }));
  out.manualChanges = await detectManualChanges({ now, throttleMin: 30 }).catch((e) => ({ error: e.message })); // the owner's own edits in Meta Ads Manager -> MANUAL_OVERRIDE + cooldown (bounded: at most every 30 min)
  out.shadow = await reconcileShadowOutcomes({ now }).catch((e) => ({ error: e.message }));
  out.postScale = await detectPostScaleDeterioration({ now }).catch((e) => ({ error: e.message }));
  out.notifications = await emitOperatorNotifications({ now, result: out }).catch((e) => ({ error: e.message }));
  return out;
}

export function startOperatorScheduler() {
  if (timer) return;
  timer = tenantInterval('operator', 'automation', async () => {
    if (st.running.get() || Date.now() < (st.nextRunAt.get() || 0)) return; // never overlap; honour the backoff window (both per workspace)
    st.running.set(true);
    let lastRun = null;
    try {
      lastRun = { at: new Date().toISOString(), result: await withTimeout(runOperatorTick(), TICK_TIMEOUT_MS) };
      try { // one pass per other account when the owner switched "Operator on every account" on — each inside that account's scope and with its own timeout
        const { forEachOperatorAccount } = await import('./operatorAccounts.js');
        lastRun.otherAccounts = await forEachOperatorAccount((id) => withTimeout(runOperatorTick({ extraAccount: true }), TICK_TIMEOUT_MS));
      } catch (e) { lastRun.otherAccounts = { error: e.message }; }
      st.failures.set(0); st.nextRunAt.set(0); st.lastRun.set(lastRun);
    } catch (err) {
      const consecutiveFailures = (st.failures.get() || 0) + 1; st.failures.set(consecutiveFailures);
      st.nextRunAt.set(Date.now() + Math.min(MAX_BACKOFF_MS, INTERVAL_MS * 2 ** Math.min(consecutiveFailures, 5)));
      lastRun = { at: new Date().toISOString(), error: err.message }; st.lastRun.set(lastRun);
      logger.error('AI Operator tick failed', { message: err.message, consecutiveFailures });
      if (consecutiveFailures >= 3) import('./alerts.js').then((m) => m.raiseAlert({ severity: 'CRITICAL', category: 'OPERATOR', title: 'AI Operator: دورة المراقبة بتفشل', message: `${consecutiveFailures} مرات ورا بعض: ${String(err.message).slice(0, 300)} — الأتمتة والتجهيز متوقفين لحد ما تتصلح (مفيش تنفيذ فايت بيحصل متأخر).`, dedupeKey: `operator:tickfail:${new Date().toISOString().slice(0, 13)}` })).catch(() => {});
    } finally { st.running.clear(); }
  }, INTERVAL_MS);
  timer.unref?.();
  logger.info('AI Operator scheduler started (10-min tick; no-op while mode=OFF; SHADOW by default; backoff on failures)');
}
