// AI Gateway — budget guard (§39/§40). Blocks non-essential generation at the hard limit; never blocks deterministic calculations, viewing cached analysis, or
// any other non-AI feature (the gateway is the ONLY thing this touches — nothing else in the app calls into it).
//
// MULTI-TENANT: the OpenAI key is ONE central platform key (server-side only). Spending is controlled PER WORKSPACE:
//   • a switch the platform admin can turn off for one workspace;
//   • a DAILY and a MONTHLY ceiling in USD (from the workspace's plan or an admin override) — always hard limits;
//   • the usage log lives in the workspace's own schema, so one customer's usage can never be counted against, or shown to, another.
// The platform owner's own workspace keeps today's env-based monthly budget exactly as before.
import { monthToDateCostUsd, protectedCostSince, startOfDayUtc, startOfMonthUtcExport } from './usageLog.js';
import { currentWorkspace } from '../../tenancy/context.js';

function envNum(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) ? n : fallback;
}
function envBool(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return v === 'true' || v === '1';
}
const r2 = (n) => Math.round(n * 100) / 100;

export async function checkBudget() {
  const ws = currentWorkspace();
  // ---- a customer workspace (or any workspace whose AI was switched off by the platform admin) ----
  if (ws && (!ws.isOwner || ws.ai?.enabled === false)) {
    if (ws.ai?.enabled === false) return { configured: true, ok: false, warning: false, blocked: true, reason: 'AI_DISABLED', spentUsd: 0, budgetUsd: 0, remainingUsd: 0, blockedMessage: 'الذكاء الاصطناعي متوقف على مساحة العمل دي — تواصل مع إدارة المنصة.' };
    const dailyUsd = Number(ws.ai?.dailyUsd ?? 0), monthlyUsd = Number(ws.ai?.monthlyUsd ?? 0);
    const [daySpent, monthSpent] = await Promise.all([protectedCostSince(startOfDayUtc()), protectedCostSince(startOfMonthUtcExport())]);
    const dayBlocked = dayUsdBlocked(daySpent, dailyUsd), monthBlocked = monthUsdBlocked(monthSpent, monthlyUsd);
    const blocked = dayBlocked || monthBlocked;
    const pct = monthlyUsd > 0 ? (monthSpent / monthlyUsd) * 100 : 100;
    return {
      configured: true, ok: !blocked, warning: !blocked && (pct >= 80 || (dailyUsd > 0 && daySpent / dailyUsd >= 0.8)), blocked,
      reason: dayBlocked ? 'DAILY_LIMIT' : monthBlocked ? 'MONTHLY_LIMIT' : null,
      spentUsd: r2(monthSpent), budgetUsd: monthlyUsd, remainingUsd: Math.max(0, r2(monthlyUsd - monthSpent)), pct: Math.round(pct),
      dailySpentUsd: r2(daySpent), dailyBudgetUsd: dailyUsd,
      blockedMessage: dayBlocked ? `وصلت للحد اليومي للذكاء الاصطناعي (${r2(daySpent)}$ من ${dailyUsd}$) — يتجدد بكرة.` : monthBlocked ? `وصلت للحد الشهري للذكاء الاصطناعي (${r2(monthSpent)}$ من ${monthlyUsd}$).` : null,
    };
  }
  // ---- the platform owner's workspace: unchanged ----
  const budgetUsd = envNum('OPENAI_MONTHLY_BUDGET_USD', null);
  if (budgetUsd === null) return { configured: false, ok: true, warning: false, blocked: false, spentUsd: null, budgetUsd: null, remainingUsd: null };

  const warningPct = envNum('OPENAI_WARNING_PERCENT', 80);
  const hardLimitEnabled = envBool('OPENAI_HARD_LIMIT_ENABLED', true);
  const spentUsd = await monthToDateCostUsd();
  const pct = budgetUsd > 0 ? (spentUsd / budgetUsd) * 100 : 0;
  const warning = pct >= warningPct;
  const blocked = hardLimitEnabled && pct >= 100;
  return { configured: true, ok: !blocked, warning, blocked, spentUsd: r2(spentUsd), budgetUsd, remainingUsd: Math.max(0, r2(budgetUsd - spentUsd)), pct: Math.round(pct * 10) / 10 };
}
// A ceiling of 0 means "no AI spend allowed" — it blocks immediately.
const dayUsdBlocked = (spent, cap) => spent >= cap;
const monthUsdBlocked = (spent, cap) => spent >= cap;
