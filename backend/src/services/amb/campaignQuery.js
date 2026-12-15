// AI Operator V2 — the campaign center QUERY (read-only). ONE source of campaign rows for every table of the new UI: filtering, search, sorting, pagination and the six «views» all run HERE, on the server;
// the browser only ever receives one page (never the whole campaign list). Same sources as the existing campaign board (synced Meta snapshots + saved settings) — it never calls Meta and never writes.
//   • periods: today · yesterday · last3/7/14/30/60/90 · custom (Cairo calendar days, inclusive, «today» = day 1) + the previous period of the SAME length for comparison
//   • numbers are honest: no purchases → CPA is null (never 0); no revenue → ROAS null; a campaign whose data is old is flagged (dataFresh=false), never shown as if it were fresh
//   • the views are filters over the SAME rows, driven by what the existing engines already decided (open decisions, today's plan items, the saved zero-spend limit) — nothing here invents a new rule
import { prisma } from '../../prisma.js';
import { logger } from '../../logger.js';
import { getAmbSettings } from './settings.js';
import { getSyncStatus } from './snapshotSync.js';
import { entityWindowMetricsMulti } from './metricsEngine.js';
import { buildCampaignProductIndex } from './operatorContext.js';
import { loadCampaignTags, listExceptions, exceptionsFor } from './operatorStore.js';
import { getBudgetPolicy } from './budgetOptimizer.js';
import { activePolicyFromLimits, applyToBudgetPolicy, mergeEffective } from './productPolicy.js';
import { loadProductFactsBatch } from './productFactsBatch.js';
import { zonesFor } from './campaignBoard.js';
import { cairoDate, addDays } from './dailyPlanTime.js';
import { getZeroSpendPolicy, classifyWinner } from './zeroSpendCheck.js';
import { TenantMap } from '../../tenancy/tenantCollections.js';

const j = (s, d = null) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const bad = (message, code = 'BAD_REQUEST', status = 400) => { const e = new Error(message); e.status = status; e.code = code; return e; };
const round = (v, d = 0) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10 ** d) / 10 ** d);
const cpaOf = (spend, orders) => (Number(orders) > 0 ? Math.round(Number(spend) / Number(orders)) : null);

// ---------------------------------------------------------------------------------------------------------------------------------------------
// periods
// ---------------------------------------------------------------------------------------------------------------------------------------------
export const PERIOD_KEYS = ['today', 'yesterday', 'last3', 'last7', 'last14', 'last30', 'last60', 'last90', 'custom'];
export const PERIOD_LABEL = { today: 'اليوم', yesterday: 'أمس', last3: 'آخر 3 أيام', last7: 'آخر 7 أيام', last14: 'آخر 14 يوم', last30: 'آخر 30 يوم', last60: 'آخر 60 يوم', last90: 'آخر 90 يوم', custom: 'فترة مخصصة' };
const DAYS_OF = { last3: 3, last7: 7, last14: 14, last30: 30, last60: 60, last90: 90 };
const ISO = /^\d{4}-\d{2}-\d{2}$/; const diffDays = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86_400_000);
/** → { key, label, from, to, days, prev:{from,to} }.  The default period is the last 7 days. */
export function resolvePeriod({ key = 'last7', from = null, to = null } = {}, today) {
  if (!PERIOD_KEYS.includes(key)) throw bad(`الفترة غير معروفة: ${key}`);
  let f, t;
  if (key === 'today') { f = t = today; } else if (key === 'yesterday') { f = t = addDays(today, -1); } else if (key === 'custom') {
    if (!ISO.test(String(from)) || !ISO.test(String(to))) throw bad('الفترة المخصصة محتاجة تاريخ من وإلى بصيغة YYYY-MM-DD.');
    if (from > to) throw bad('تاريخ البداية بعد تاريخ النهاية.'); if (to > today) throw bad('تاريخ النهاية في المستقبل.'); if (diffDays(from, to) > 365) throw bad('أقصى فترة مخصصة 366 يوم.'); f = from; t = to;
  } else { f = addDays(today, -(DAYS_OF[key] - 1)); t = today; }
  const days = diffDays(f, t) + 1;
  return { key, label: PERIOD_LABEL[key], from: f, to: t, days, prev: { from: addDays(f, -days), to: addDays(f, -1) } };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// fields (the ONLY fields a filter / sort / saved view may name — anything else is refused)
// ---------------------------------------------------------------------------------------------------------------------------------------------
const MULTI = 'multi', NUM = 'num', TEXT = 'text';
export const FIELDS = {
  account: { t: MULTI, label: 'الحساب الإعلاني', get: (r) => r.adAccountId }, store: { t: MULTI, label: 'المتجر', get: (r) => r.storeId }, product: { t: MULTI, label: 'المنتج', get: (r) => (r.productId == null ? null : String(r.productId)) },
  name: { t: TEXT, label: 'الاسم / ID', get: (r) => `${r.name || ''} ${r.campaignId}` }, status: { t: MULTI, label: 'حالة الحملة', get: (r) => r.status }, budgetLevel: { t: MULTI, label: 'نوع الميزانية', get: (r) => r.budgetLevel },
  budget: { t: NUM, label: 'الميزانية اليومية', get: (r) => r.budget }, spendToday: { t: NUM, label: 'صرف اليوم', get: (r) => r.today.spend }, ordersToday: { t: NUM, label: 'أوردرات اليوم', get: (r) => r.today.orders }, cpaToday: { t: NUM, label: 'CPA اليوم', get: (r) => r.today.cpa },
  spendPeriod: { t: NUM, label: 'صرف الفترة', get: (r) => r.period.spend }, ordersPeriod: { t: NUM, label: 'أوردرات الفترة', get: (r) => r.period.orders }, cpaPeriod: { t: NUM, label: 'CPA الفترة', get: (r) => r.period.cpa }, roas: { t: NUM, label: 'ROAS', get: (r) => r.period.roas },
  cpa3: { t: NUM, label: 'CPA آخر 3 أيام', get: (r) => r.cpa.d3 }, cpa7: { t: NUM, label: 'CPA آخر 7 أيام', get: (r) => r.cpa.d7 }, cpa14: { t: NUM, label: 'CPA آخر 14 يوم', get: (r) => r.cpa.d14 }, cpa30: { t: NUM, label: 'CPA آخر 30 يوم', get: (r) => r.cpa.d30 }, cpa60: { t: NUM, label: 'CPA آخر 60 يوم', get: (r) => r.cpa.d60 },
  dataAgeMin: { t: NUM, label: 'عمر آخر مزامنة (دقيقة)', get: (r) => r.dataAgeMin }, lastActiveDays: { t: NUM, label: 'أيام منذ آخر صرف فعلي', get: (r) => r.lastActiveDaysAgo }, lastPausedDays: { t: NUM, label: 'أيام منذ آخر إيقاف', get: (r) => r.lastPause?.daysAgo ?? null },
  lastBudgetChangeDays: { t: NUM, label: 'أيام منذ آخر تعديل ميزانية', get: (r) => r.lastBudgetChange?.daysAgo ?? null }, pauseReason: { t: TEXT, label: 'سبب آخر إيقاف', get: (r) => r.lastPause?.reason ?? null },
  winner: { t: MULTI, label: 'تصنيف Winner', get: (r) => r.winner.status },
  profit: { t: NUM, label: 'الربح التقديري', get: (r) => r.profit?.value ?? null }, automation: { t: MULTI, label: 'حالة الأتمتة', get: (r) => r.automation },
  cpaTrend: { t: NUM, label: 'تدهور CPA % (آخر 3 أيام مقابل 14 يوم)', get: (r) => (r.cpa.d3 != null && r.cpa.d14 > 0 ? Math.round(((r.cpa.d3 - r.cpa.d14) / r.cpa.d14) * 100) : null) },
  target: { t: NUM, label: 'Target CPA (حد التوسع)', get: (r) => r.limits?.target ?? null }, reduce: { t: NUM, label: 'Reduce CPA', get: (r) => r.limits?.reduce ?? null }, hardStop: { t: NUM, label: 'Hard Stop CPA', get: (r) => r.limits?.hardStop ?? null },
  cpaVsLimits: { t: MULTI, label: 'CPA مقابل حدود المنتج', get: (r) => r.cpaVsLimits }, stock: { t: MULTI, label: 'حالة المخزون', get: (r) => r.stock?.status ?? null }, losingDays: { t: NUM, label: 'أيام خسارة متتالية', get: (r) => r.losingDays }, lastRunDays: { t: NUM, label: 'مدة آخر فترة تشغيل (أيام)', get: (r) => r.lastRun?.days ?? null }, approval: { t: MULTI, label: 'حالة الموافقة', get: (r) => r.approval.code }, eligibility: { t: MULTI, label: 'الأهلية (من خطة اليوم)', get: (r) => r.eligibility },
  linked: { t: MULTI, label: 'الربط بالمنتج', get: (r) => (r.linked ? 'LINKED' : 'UNLINKED') }, guard: { t: MULTI, label: 'محمية / مستثناة', get: (r) => (r.protectedC ? 'PROTECTED' : r.excluded ? 'EXCLUDED' : 'NORMAL') }, dataFresh: { t: MULTI, label: 'حداثة البيانات', get: (r) => (r.dataFresh ? 'FRESH' : 'STALE') },
};
export const SORT_KEYS = ['name', 'status', 'budget', 'spendToday', 'ordersToday', 'cpaToday', 'spendPeriod', 'ordersPeriod', 'cpaPeriod', 'roas', 'cpa3', 'cpa7', 'cpa14', 'cpa30', 'cpa60', 'dataAgeMin', 'lastActiveDays', 'lastPausedDays', 'lastBudgetChangeDays', 'target', 'reduce', 'hardStop', 'losingDays', 'lastRunDays', 'profit', 'cpaTrend'];
const OPS = ['gte', 'lte', 'gt', 'lt', 'eq', 'between', 'in', 'contains'];
const VIEWS = ['all', 'open', 'pause', 'up', 'down', 'review'];
export const VIEW_LABEL = { all: 'كل الحملات', open: 'جاهزة للفتح', pause: 'مرشحة للإيقاف', up: 'فرص زيادة ميزانية', down: 'فرص تقليل ميزانية', review: 'تحتاج مراجعة' };

/** validates + normalises a filter list; refuses unknown fields / operators / absurd sizes (a saved view and a request go through the SAME check) */
export function sanitizeConds(conds) {
  if (conds == null) return []; if (!Array.isArray(conds) || conds.length > 25) throw bad('الفلاتر لازم تكون قائمة (حد أقصى 25 شرط).');
  return conds.map((c, i) => {
    const f = FIELDS[c?.f]; if (!f) throw bad(`حقل الفلتر ${i + 1} غير معروف: ${c?.f}`);
    if (f.t === MULTI) { const v = Array.isArray(c.v) ? c.v.map((x) => String(x).slice(0, 120)).slice(0, 100) : []; return { f: c.f, op: 'in', v }; }
    if (f.t === TEXT) return { f: c.f, op: 'contains', v: String(c.v ?? '').slice(0, 100) };
    const op = OPS.includes(c.op) && c.op !== 'in' && c.op !== 'contains' ? c.op : 'gte'; const arr = Array.isArray(c.v) ? c.v : [c.v];
    const nums = arr.slice(0, 2).map((x) => (x === '' || x == null ? null : Number(x))); if (nums.some((x) => x != null && !Number.isFinite(x))) throw bad(`قيمة الفلتر ${i + 1} لازم تكون رقم.`);
    return { f: c.f, op, v: nums };
  });
}
function condOk(row, c) {
  const f = FIELDS[c.f]; const val = f.get(row);
  if (f.t === MULTI) return !c.v.length || (val != null && c.v.includes(String(val)));
  if (f.t === TEXT) return !c.v || String(val ?? '').toLowerCase().includes(c.v.toLowerCase());
  if (val == null) return false; const [a, b] = c.v; // a missing number NEVER matches a numeric condition (it is not 0)
  switch (c.op) { case 'between': return (a == null || val >= a) && (b == null || val <= b); case 'gte': return a != null && val >= a; case 'lte': return a != null && val <= a; case 'gt': return a != null && val > a; case 'lt': return a != null && val < a; case 'eq': return a != null && val === a; default: return true; }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// the rows
// ---------------------------------------------------------------------------------------------------------------------------------------------
// result cache: 45 s (the Meta snapshots only change every ~15 min; decisions / plans are re-read on every build). A build with PROVISIONAL numbers (Easy Orders catalogue not loaded yet) lives only 5 s.
// Anything that CHANGES what the list shows (creating a draft) clears it explicitly — see invalidateQueryCache(); previews, snapshots, exports and plan creation always bypass it (noCache).
const CACHE = new TenantMap(); const CACHE_MS = 45_000; const CACHE_PROVISIONAL_MS = 5_000; const INFLIGHT = new TenantMap();
export const __clearQueryCache = () => { CACHE.clear(); INFLIGHT.clear(); };
export const invalidateQueryCache = __clearQueryCache;
const pct = (a, b) => (a == null || b == null || b === 0 ? null : Math.round(((a - b) / b) * 100));
const slim = (m) => { if (!m) return { spend: 0, orders: null, cpa: null, revenue: null, roas: null }; const spend = round(m.spend, 2) ?? 0; const orders = m.purchases == null ? null : Number(m.purchases); const revenue = m.revenue == null ? null : round(m.revenue, 2); return { spend, orders, cpa: cpaOf(spend, orders), revenue, roas: revenue != null && spend > 0 ? round(revenue / spend, 2) : null }; };
/** Target / Reduce / Hard Stop CPA from the SAME policy the budget optimizer acts on: the product's ACTIVE policy layered on the global budget policy (or the global one alone). Missing → null, never a default. */
export function limitsFor(globalBudget, pol) {
  if (!globalBudget?.scale || !globalBudget?.reduce) return null; const eff = pol ? applyToBudgetPolicy(globalBudget, pol).policy : globalBudget; const n = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const l = { target: n(eff.scale?.maxCpa), reduce: n(eff.reduce?.minCpa), hardStop: n(eff.highCpa?.above) }; return l.target || l.reduce || l.hardStop ? { ...l, source: pol ? 'PRODUCT_POLICY' : 'GLOBAL_POLICY' } : null;
}
/** where the period CPA sits against the limits: WITHIN_TARGET · BETWEEN · ABOVE_REDUCE · ABOVE_HARDSTOP · UNKNOWN (no CPA or no limits — never guessed) */
export const cpaVsLimitsOf = (cpa, l) => { if (cpa == null || !l) return 'UNKNOWN'; if (l.hardStop != null && cpa > l.hardStop) return 'ABOVE_HARDSTOP'; if (l.reduce != null && cpa > l.reduce) return 'ABOVE_REDUCE'; if (l.target != null && cpa <= l.target) return 'WITHIN_TARGET'; return l.target == null && l.reduce == null ? 'UNKNOWN' : 'BETWEEN'; };
/** consecutive LOSING days ending yesterday (today is partial): a day loses when it spent and either had no orders and spent ≥ the product's profit limit, or its CPA was above that limit. Unknown limit → null. */
export function losingDaysOf(days, today, limit) {
  if (limit == null) return null; let n = 0; for (let k = 1; k <= 7; k++) { const d = days.get(addDays(today, -k)); if (!d || !(d.spend > 0)) break; const lose = d.purchases == null ? false : d.purchases === 0 ? d.spend >= limit : d.spend / d.purchases > limit; if (!lose) break; n++; } return n;
}
/** the LAST contiguous run of days with spend (the last operating period before the pause / today) */
export function lastRunOf(days, today) {
  const spent = [...days.entries()].filter(([, v]) => v.spend > 0).map(([d]) => d).sort(); if (!spent.length) return null; const to = spent[spent.length - 1]; let from = to; for (;;) { const prev = addDays(from, -1); if (days.has(prev) && days.get(prev).spend > 0) from = prev; else break; }
  return { from, to, days: diffDays(from, to) + 1, daysAgo: Math.max(0, diffDays(to, today)) };
}
/** the last N days WITH SPEND (an «operating» window): block 0 = the latest N spending days, block 1 = the N before them. Calendar gaps (paused days) do not count. */
export function operatingWindow(series, today, n, block = 0) {
  const spent = [...series.entries()].filter(([d, v]) => v.spend > 0 && d <= today).map(([d]) => d).sort().reverse(); const pick = spent.slice(block * n, (block + 1) * n); if (!pick.length) return null;
  let spend = 0, orders = null; for (const d of pick) { const v = series.get(d); spend += v.spend; if (v.purchases != null) orders = (orders ?? 0) + v.purchases; }
  const from = pick[pick.length - 1], to = pick[0]; return { spend: round(spend, 2) ?? 0, orders, cpa: cpaOf(spend, orders), revenue: null, roas: null, days: pick.length, from, to, calendarSpan: diffDays(from, to) + 1 };
}
/** performance 3 days BEFORE vs up to 3 days AFTER the last budget change (daily series; an unfinished «after» is never invented). Null when there is no change or no day after it yet. */
export function budgetImpactOf(series, today, change) {
  if (!change?.at) return null; const day = cairoDate(new Date(change.at)); const agg = (from, to) => { let spend = 0, orders = null, n = 0; for (let d = from; d <= to; d = addDays(d, 1)) { const v = series.get(d); if (!v) continue; n++; spend += v.spend; if (v.purchases != null) orders = (orders ?? 0) + v.purchases; } return n ? { days: n, spend: round(spend, 2) ?? 0, orders, cpa: cpaOf(spend, orders) } : null; };
  const before = agg(addDays(day, -3), addDays(day, -1)); const lastAfter = addDays(today, -1) < addDays(day, 3) ? addDays(today, -1) : addDays(day, 3); const after = lastAfter >= addDays(day, 1) ? agg(addDays(day, 1), lastAfter) : null;
  return { changeDate: day, action: change.action, before, after, estimated: true, note: 'مقارنة تقديرية — مش ضمان إن التغيير هو سبب الفرق.' };
}
/** estimated profit = Meta purchases × the product's unit margin − spend. Only when the product economics are COMPLETE; says what it is based on. Never a guess. */
export function profitOf(orders, spend, info) {
  if (!info) return { value: null, reason: 'الحملة مش مربوطة بمنتج.' }; if (!info.complete || info.unitMargin == null) return { value: null, reason: 'اقتصاديات المنتج غير مكتملة (سعر/تكلفة).' }; if (orders == null) return { value: null, reason: 'عدد الأوردرات غير متاح.' };
  return { value: Math.round(orders * info.unitMargin - spend), basis: 'مشتريات Meta × هامش الوحدة − الصرف', estimated: true };
}
/** raw funnel numbers of the last 3 days vs the 3 before, plus the last 7 days one by one — Daily Tasks derives CPM / CTR / conversion changes and «was working then stopped» from it. Raw sums, never rates, so products can be summed. */
const funnelRaw = (m) => (m ? { spend: round(m.spend, 2) ?? 0, impressions: m.impressions ?? null, clicks: m.clicks ?? null, orders: m.purchases == null ? null : Number(m.purchases) } : null);
export function trendOf(series, today, now3, before3) {
  const daily = []; for (let i = 6; i >= 0; i--) { const d = addDays(today, -i); const v = series.get(d); daily.push({ d, spend: v ? round(v.spend, 2) ?? 0 : 0, orders: v ? v.purchases : (i === 0 ? null : 0) }); }
  return { daily, now: funnelRaw(now3), before: funnelRaw(before3) };
}
const hist = (m) => ({ orders: m ? Number(m.purchases ?? 0) : 0, spend: m ? round(m.spend, 2) ?? 0 : 0, cpa: m && Number(m.purchases) > 0 ? Math.round(Number(m.spend) / Number(m.purchases)) : null });

/**
 * Latest known row per campaign (status + budget) of the last `days` days — the SAME result as operatorContext.listCampaignsFromSnapshots, but the «latest row per campaign» is picked INSIDE the database
 * (DISTINCT ON) instead of pulling every snapshot row of the window into Node and de-duplicating there (that read ≈ 10 s of rows per account on production).
 */
export async function listCampaignsLatest({ adAccountId, days = 90, now = new Date() }) {
  const since = new Date(now.getTime() - days * 86_400_000);
  const rows = await prisma.$queryRawUnsafe("select distinct on (campaign_id) campaign_id, campaign_name, campaign_status, campaign_budget, campaign_budget_type, snapshot_at from meta_performance_snapshots where level = 'campaign' and ad_account_id = $1 and snapshot_at >= $2 and campaign_id is not null and campaign_status is not null order by campaign_id asc, snapshot_at desc", adAccountId, since);
  const firsts = await prisma.$queryRawUnsafe("select campaign_id, min(date_start) as first_day from meta_performance_snapshots where level = 'campaign' and ad_account_id = $1 and snapshot_at >= $2 and campaign_id is not null group by campaign_id", adAccountId, since);
  const firstSeen = new Map(firsts.map((f) => [f.campaign_id, f.first_day ? new Date(`${f.first_day}T00:00:00Z`) : null]));
  return rows.map((r) => ({ id: r.campaign_id, name: r.campaign_name, status: r.campaign_status || 'UNKNOWN', budget: r.campaign_budget == null ? null : Number(r.campaign_budget), budgetType: r.campaign_budget_type, lastSeenAt: r.snapshot_at, firstSeenAt: firstSeen.get(r.campaign_id) || null }));
}

async function accountRows({ adAccountId, today, period, compare, now, ctx }) {
  const campaigns = (await listCampaignsLatest({ adAccountId, days: 90, now })).filter((c) => ['ACTIVE', 'PAUSED'].includes(c.status));
  if (!campaigns.length) return [];
  const ids = campaigns.map((c) => c.id); const ranges = {};
  const addR = (k, from, to) => { ranges[k] = { from, to }; };
  addR('today', today, today); addR('period', period.from, period.to); if (compare) addR('prev', period.prev.from, period.prev.to);
  for (const [k, n] of [['d3', 3], ['d7', 7], ['d14', 14], ['d30', 30], ['d60', 60]]) addR(k, addDays(today, -(n - 1)), today);
  addR('p3', addDays(today, -5), addDays(today, -3)); // the 3 days BEFORE the last 3 (for «الـCPM زاد / الـCTR قل» comparisons)
  const maps = await entityWindowMetricsMulti({ level: 'campaign', adAccountId, ranges }, { force: !!ctx.force }); // ONE read of the widest window, every window cut out of it (same pure aggregation as before)
  const prodIndex = await buildCampaignProductIndex({ adAccountId }); const tags = await loadCampaignTags(adAccountId); const exceptions = ctx.exceptions;
  const ambIds = [...new Set([...prodIndex.values()].map((v) => v.ambProductId).filter(Boolean))];
  const ambs = ambIds.length ? await prisma.$queryRawUnsafe('select ap.id as amb_id, p.id as product_id, p.product_name, p.store_id from amb_products ap join products p on p.id = ap.product_id where ap.id = any($1::int[])', ambIds) : [];
  const ambBy = new Map(ambs.map((a) => [a.amb_id, a]));
  await ctx.prime(ambs.map((a) => a.product_id)); // ONE batched read of every product's economics + stock for this account
  const adsetRows = await prisma.$queryRawUnsafe("select campaign_id, sum(adset_budget) filter (where adset_status = 'ACTIVE') as b, count(distinct adset_id)::int as n from (select distinct on (adset_id) campaign_id, adset_id, adset_budget, adset_status from meta_performance_snapshots where level = 'adset' and campaign_id = any($1::text[]) order by adset_id, snapshot_at desc) t group by campaign_id", ids);
  const adsetBy = new Map(adsetRows.map((r) => [r.campaign_id, { budget: Number(r.b || 0) || null, n: r.n }]));
  const dailyRows = await prisma.$queryRawUnsafe("select distinct on (campaign_id, date_start) campaign_id, date_start, spend, meta_purchases from meta_performance_snapshots where level = 'campaign' and ad_account_id = $1 and campaign_id = any($2::text[]) and date_start >= $3 order by campaign_id, date_start, snapshot_at desc", adAccountId, ids, addDays(today, -89));
  const dailyBy = new Map(); for (const r of dailyRows) { if (!dailyBy.has(r.campaign_id)) dailyBy.set(r.campaign_id, new Map()); dailyBy.get(r.campaign_id).set(r.date_start, { spend: Number(r.spend) || 0, purchases: r.meta_purchases == null ? null : Number(r.meta_purchases) }); }
  const actions = await prisma.$queryRawUnsafe("select distinct on (campaign_id, action_type) campaign_id, action_type, executed_at, ai_reason from amb_actions where campaign_id = any($1::text[]) and execution_status in ('EXECUTED','VERIFIED') and action_type in ('PAUSE','RESUME','INCREASE_BUDGET','DECREASE_BUDGET') order by campaign_id, action_type, executed_at desc nulls last", ids);
  const actBy = new Map(); for (const a of actions) { if (!actBy.has(a.campaign_id)) actBy.set(a.campaign_id, {}); actBy.get(a.campaign_id)[a.action_type] = a; }
  const decs = await prisma.ambOperatorDecision.findMany({ where: { campaign_id: { in: ids }, status: { in: ['SHADOW', 'PREPARED', 'APPROVED', 'BLOCKED', 'EXECUTING'] }, created_at: { gte: new Date(now.getTime() - 48 * 3_600_000) } }, orderBy: { id: 'desc' }, select: { id: true, campaign_id: true, action: true, status: true, rule_name: true } });
  const decBy = new Map(); for (const d of decs) if (!decBy.has(d.campaign_id)) decBy.set(d.campaign_id, d);
  const planItems = await prisma.ambDailyPlanItem.findMany({ where: { campaign_id: { in: ids }, plan: { plan_date: today, status: { in: ['PREPARED', 'APPROVED', 'RUNNING'] } } }, select: { campaign_id: true, eligibility: true, selected: true, status: true, plan: { select: { id: true, type: true, version: true } } } });
  const planBy = new Map(); for (const it of planItems) { const cur = planBy.get(it.campaign_id); if (!cur || it.plan.version > cur.plan.version) planBy.set(it.campaign_id, it); }
  const rawLimits = ctx.rawLimits;
  const intervalMs = (Number(ctx.settings.ambSyncIntervalMinutes) || 15) * 60_000; const freshMs = intervalMs * 4;
  const limitCache = ctx.limitCache; const zs = ctx.zeroSpend;
  const out = [];
  for (const c of campaigns) {
    const px = prodIndex.get(c.id); const amb = px ? ambBy.get(px.ambProductId) : null; const t = tags.get(c.id)?.tag || null;
    const excTypes = exceptionsFor({ exceptions, storeId: amb?.store_id ?? null, productId: amb?.product_id ?? null, campaignId: c.id, tag: t }).flatMap((e) => e.types || []);
    const cbo = Number(c.budget) > 0; const ab = adsetBy.get(c.id); const pol = amb ? activePolicyFromLimits(rawLimits, amb.store_id, amb.product_id) : null;
    const m = (k) => maps[k]?.get(c.id); const today_ = slim(m('today')); let period_ = slim(m('period')); let prev_ = compare ? slim(m('prev')) : null; const series0 = dailyBy.get(c.id) || new Map(); let operating = null;
    if (ctx.basis === 'OPERATING') { const cur = operatingWindow(series0, today, ctx.operatingDays, 0); const pre = compare ? operatingWindow(series0, today, ctx.operatingDays, 1) : null; operating = cur ? { days: cur.days, from: cur.from, to: cur.to, calendarSpan: cur.calendarSpan, requested: ctx.operatingDays } : { days: 0, from: null, to: null, calendarSpan: 0, requested: ctx.operatingDays }; period_ = cur ? { spend: cur.spend, orders: cur.orders, cpa: cur.cpa, revenue: null, roas: null } : { spend: 0, orders: null, cpa: null, revenue: null, roas: null }; prev_ = compare ? (pre ? { spend: pre.spend, orders: pre.orders, cpa: pre.cpa, revenue: null, roas: null } : { spend: 0, orders: null, cpa: null, revenue: null, roas: null }) : null; }
    const ageMin = Math.max(0, Math.round((now.getTime() - new Date(c.lastSeenAt).getTime()) / 60_000)); const dataFresh = ageMin * 60_000 <= freshMs;
    const linked = !!amb && !!px?.verified;
    // Winner is never judged on CPA alone: 7d AND 30d orders + the product's profit limit + fresh data (the SAME classifier the zero-spend policy uses; anything missing → UNKNOWN)
    let winner = { status: 'UNKNOWN', code: 'NOT_LINKED', reason: 'الحملة مش مربوطة بمنتج متأكد منه.' };
    if (linked) { const limit = (await ctx.profitLimit(amb.product_id)) ?? zs.winnerFallbackCpa ?? null; const w = classifyWinner({ h3: hist(m('d3')), h7: hist(m('d7')), h30: hist(m('d30')), limit, policy: zs, dataOk: dataFresh }); winner = { status: w.status, code: w.code, reason: w.reason }; }
    const dec = decBy.get(c.id) || null; const plan = planBy.get(c.id) || null; const acts = actBy.get(c.id) || {};
    const daysAgo = (d) => (d ? Math.max(0, Math.round((now.getTime() - new Date(d).getTime()) / 86_400_000)) : null);
    const pauseA = acts.PAUSE || null; const incA = acts.INCREASE_BUDGET || null, decA = acts.DECREASE_BUDGET || null; const bud = incA && decA ? (new Date(incA.executed_at) > new Date(decA.executed_at) ? incA : decA) : incA || decA;
    const approval = dec ? ({ PREPARED: ['READY_FOR_REVIEW', 'جاهز للمراجعة'], APPROVED: ['APPROVED', 'معتمد'], BLOCKED: ['BLOCKED', 'ممنوع'], EXECUTING: ['APPROVED', 'قيد التنفيذ'], SHADOW: ['CANDIDATE', 'مرشح (محاكاة)'] }[dec.status] || ['CANDIDATE', 'مرشح']) : plan?.selected ? ['READY_FOR_REVIEW', 'مختارة في خطة اليوم'] : plan ? ['CANDIDATE', 'مرشحة في خطة اليوم'] : ['NONE', '—'];
    const series = dailyBy.get(c.id) || new Map(); const run = lastRunOf(series, today); const la = run?.to || null;
    const limits = limitsFor(ctx.globalBudget, pol); const cpaVs = cpaVsLimitsOf(period_.cpa, limits); const stock = amb?.product_id != null ? await ctx.stockOf(amb.product_id, amb.store_id) : null;
    const info = linked ? await ctx.productInfo(amb.product_id) : null; const losing = linked ? losingDaysOf(series, today, (info?.profitLimit ?? null) ?? zs.winnerFallbackCpa ?? null) : null;
    const eff = pol ? mergeEffective(pol, c.id) : null; const bounds = pol ? { minBudget: eff.budget.minBudget ?? null, maxBudget: eff.budget.maxBudget ?? null, dailySpendCap: eff.budget.dailySpendCap ?? null, maxChangesPerDay: eff.budget.maxChangesPerDay ?? null, cooldownHours: eff.budget.cooldownHours ?? null, source: 'PRODUCT_POLICY' } : null; const automation = pol ? (eff.mode || 'MANUAL') : 'NONE';
    const lastBudget = bud ? { at: bud.executed_at, action: bud.action_type } : null; const profit = profitOf(period_.orders, period_.spend, info);
    out.push({
      key: `${adAccountId}:${c.id}`, campaignId: c.id, name: (c.name || '').trim(), adAccountId, storeId: amb?.store_id ?? null, productId: amb?.product_id ?? null, productName: amb?.product_name ?? null, linked, mappingVerified: !!px?.verified,
      status: c.status, budget: cbo ? Number(c.budget) : ab?.budget ?? null, budgetLevel: cbo ? 'CBO' : ab?.budget ? 'ABO' : null, adsets: ab?.n ?? null,
      today: today_, period: period_, prev: prev_, compare: prev_ ? { spendPct: pct(period_.spend, prev_.spend), ordersPct: pct(period_.orders, prev_.orders), cpaPct: pct(period_.cpa, prev_.cpa) } : null,
      cpa: { d3: cpaOf(hist(m('d3')).spend, hist(m('d3')).orders), d7: cpaOf(hist(m('d7')).spend, hist(m('d7')).orders), d14: cpaOf(hist(m('d14')).spend, hist(m('d14')).orders), d30: cpaOf(hist(m('d30')).spend, hist(m('d30')).orders), d60: cpaOf(hist(m('d60')).spend, hist(m('d60')).orders) },
      trend: trendOf(series, today, m('d3'), m('p3')),
      zones: zonesFor(ctx.globalBudget, pol), limits, bounds, automation, profit, operating, budgetImpact: budgetImpactOf(series, today, lastBudget), cpaVsLimits: cpaVs, stock, losingDays: losing, lastRun: run, winner, protectedC: excTypes.some((x) => ['NO_AUTOMATION', 'NO_AUTO_STOP'].includes(x)) || zs.protectedCampaignIds.includes(String(c.id)), excluded: excTypes.length > 0 || zs.excludeCampaignIds.includes(String(c.id)), exceptions: excTypes, tag: t,
      pendingDecision: dec ? { id: dec.id, action: dec.action, status: dec.status, rule: dec.rule_name } : null, planItem: plan ? { planId: plan.plan.id, type: plan.plan.type, eligibility: plan.eligibility, selected: plan.selected, status: plan.status } : null,
      approval: { code: approval[0], label: approval[1] }, eligibility: plan?.eligibility || 'NOT_EVALUATED',
      lastSeenAt: c.lastSeenAt, dataAgeMin: ageMin, dataFresh, lastActiveDate: la, lastActiveDaysAgo: la ? Math.max(0, diffDays(la, today)) : null,
      lastPause: pauseA ? { at: pauseA.executed_at, daysAgo: daysAgo(pauseA.executed_at), reason: pauseA.ai_reason || null } : null, lastBudgetChange: bud ? { at: bud.executed_at, action: bud.action_type, daysAgo: daysAgo(bud.executed_at), reason: bud.ai_reason || null } : null,
    });
  }
  return out;
}

/** the six views — filters over the SAME rows, built from what the existing engines already produced */
export function viewOf(row, zeroLimit, zeroCmp = 'GT') {
  const zeroToday = row.status === 'ACTIVE' && row.today.orders === 0 && row.today.spend != null && (zeroCmp === 'GTE' ? row.today.spend >= zeroLimit : row.today.spend > zeroLimit); const d = row.pendingDecision;
  const v = new Set(['all']);
  if (row.status === 'PAUSED' && ((row.period.orders ?? 0) > 0 || row.planItem?.type === 'OPEN' || d?.action === 'OPEN')) v.add('open');
  if (row.status === 'ACTIVE' && (zeroToday || d?.action === 'PAUSE' || row.planItem?.type === 'PAUSE')) v.add('pause');
  if (d?.action === 'SCALE_UP') v.add('up'); if (d?.action === 'SCALE_DOWN') v.add('down');
  if (!row.dataFresh || !row.linked || d?.status === 'BLOCKED' || (v.size > 1 && (row.protectedC || row.excluded))) v.add('review');
  return v;
}

async function loadContext({ now }) {
  const settings = await getAmbSettings(); const zeroSpend = await getZeroSpendPolicy(); const globalBudget = await getBudgetPolicy().catch(() => null); const limitCache = new Map();
  const exceptions = await listExceptions({ now }); const rawCfg = await prisma.ambOperatorConfig.findUnique({ where: { scope: 'GLOBAL' }, select: { limits_json: true } }).catch(() => null); const rawLimits = j(rawCfg?.limits_json, {}) || {}; // read ONCE per build, not once per ad account
  // per-product facts (profit limit, margin, stock) are loaded IN BULK per account (productFactsBatch) — never one product at a time
  const factsBy = new Map(); const pendingStores = new Set();
  const prime = async (ids) => { const need = [...new Set(ids.filter((i) => i != null && !factsBy.has(i)))]; if (!need.length) return; const r = await loadProductFactsBatch(need, { now }); for (const [k, v] of r.facts) factsBy.set(k, v); for (const st of r.pendingStores) pendingStores.add(st); };
  const productInfo = async (productId) => { await prime([productId]); return factsBy.get(productId)?.info ?? null; };
  const profitLimit = async (productId) => (await productInfo(productId))?.profitLimit ?? null;
  const stockOf = async (productId) => { await prime([productId]); return factsBy.get(productId)?.stock ?? { status: 'STOCK_UNKNOWN', current: null, minimum: null }; };
  return { settings, zeroSpend, globalBudget, limitCache, exceptions, rawLimits, profitLimit, productInfo, stockOf, prime, pendingStores, factsCount: () => factsBy.size };
}

/** every row the user may see, for the period (cached ~20 s per account-set + period) */
export async function buildRows({ accounts, stores = null, period, compare = false, basis = 'CALENDAR', operatingDays = 7, now = new Date(), noCache = false }) {
  const today = cairoDate(now); const key = JSON.stringify([[...accounts].sort(), stores ? [...stores].sort() : null, period.from, period.to, !!compare, basis, operatingDays]);
  const hit = CACHE.get(key); if (!noCache && hit && now.getTime() - hit.at < (hit.value.catalog?.provisional ? CACHE_PROVISIONAL_MS : CACHE_MS)) return hit.value;
  if (!noCache && INFLIGHT.has(key)) return INFLIGHT.get(key); // concurrent identical requests share ONE build (no stampede on the database)
  const run = buildRowsUncached({ key, accounts, stores, period, compare, basis, operatingDays, now, noCache, today });
  if (!noCache) { INFLIGHT.set(key, run); run.finally(() => { if (INFLIGHT.get(key) === run) INFLIGHT.delete(key); }).catch(() => {}); }
  return run;
}
async function buildRowsUncached({ key, accounts, stores, period, compare, basis, operatingDays, now, noCache, today }) {
  const t0 = Date.now(); const ctx = await loadContext({ now }); ctx.force = !!noCache; ctx.basis = basis; ctx.operatingDays = operatingDays; const rows = []; // noCache = a fresh read of the metrics too (selection snapshots, review previews and exports must see the CURRENT numbers)
  // the ad accounts are independent: build them side by side (at most 4 at a time — the connection pool is never flooded) and keep the original account order
  const parts = new Array(accounts.length); let next = 0; const worker = async () => { for (;;) { const i = next++; if (i >= accounts.length) return; parts[i] = await accountRows({ adAccountId: accounts[i], today, period, compare, now, ctx }); } };
  await Promise.all(Array.from({ length: Math.min(4, accounts.length) }, worker)); for (const p of parts) rows.push(...p);
  const scoped = stores && stores.length ? rows.filter((r) => r.storeId != null && stores.includes(String(r.storeId))) : rows; // a store-restricted user never sees a campaign of another store — nor an unlinked one (its store is unknown)
  const sync = await getSyncStatus().catch(() => null);
  const value = { rows: scoped, today, sync: sync ? { lastSuccessAt: sync.lastSuccessAt || null, intervalMinutes: sync.intervalMinutes || null } : null, zero: { limit: ctx.zeroSpend.limit, comparison: ctx.zeroSpend.comparison, version: ctx.zeroSpend.version, approved: !!ctx.zeroSpend.approved }, builtAt: now.toISOString(), catalog: { pendingStores: [...ctx.pendingStores], provisional: ctx.pendingStores.size > 0 } };
  CACHE.set(key, { at: now.getTime(), value });
  logger.info('[campaignQuery] build', { ms: Date.now() - t0, accounts: accounts.length, campaigns: rows.length, products: ctx.factsCount?.() ?? null, provisional: value.catalog.provisional, noCache: !!noCache }); // timing evidence for the V2 list (one line per uncached build)
  return value;
}

/** validates the request body into a normalised query */
export function normalizeQuery(body = {}, access, today) {
  const b = body || {}; const period = resolvePeriod({ key: b.period?.key ?? b.period ?? 'last7', from: b.period?.from ?? b.from ?? null, to: b.period?.to ?? b.to ?? null }, today);
  const view = b.view == null ? 'all' : String(b.view); if (!VIEWS.includes(view)) throw bad(`العرض غير معروف: ${view}`);
  const logic = b.logic === 'OR' ? 'OR' : 'AND'; const conds = sanitizeConds(b.conds); const search = String(b.search ?? '').trim().slice(0, 100);
  const sortKey = b.sort?.k ?? 'spendPeriod'; if (!SORT_KEYS.includes(sortKey)) throw bad(`الترتيب غير مدعوم: ${sortKey}`); const dir = Number(b.sort?.d) === 1 ? 1 : -1;
  const pageSize = Math.min(200, Math.max(5, Math.floor(Number(b.pageSize) || 25))); const page = Math.max(1, Math.floor(Number(b.page) || 1));
  let accounts = access.accounts;
  if (b.accounts != null) { if (!Array.isArray(b.accounts)) throw bad('accounts لازم تكون قائمة.'); const want = b.accounts.map(String); const denied = want.filter((a) => !access.accounts.includes(a)); if (denied.length) throw bad('حساب إعلاني خارج نطاق صلاحيتك.', 'ACCOUNT_FORBIDDEN', 403); accounts = want.length ? want : access.accounts; }
  const basis = b.basis === 'OPERATING' ? 'OPERATING' : 'CALENDAR'; const od = Number(b.operatingDays); const operatingDays = [3, 7, 14, 30].includes(od) ? od : 7;
  return { period, basis, operatingDays, compare: b.compare === true, view, logic, conds, search, sort: { k: sortKey, d: dir }, page, pageSize, accounts };
}

function filterRows(rows, q, zero, { withView = true } = {}) {
  const s = q.search.toLowerCase();
  return rows.filter((r) => (!withView || viewOf(r, zero.limit, zero.comparison).has(q.view)) && (!s || `${r.name} ${r.campaignId}`.toLowerCase().includes(s)) && (!q.conds.length || (q.logic === 'AND' ? q.conds.every((c) => condOk(r, c)) : q.conds.some((c) => condOk(r, c)))));
}
function sortRows(rows, { k, d }) {
  const get = k === 'name' ? (r) => r.name.toLowerCase() : k === 'status' ? (r) => r.status : (r) => FIELDS[k]?.get(r) ?? null;
  return [...rows].sort((a, b) => { const x = get(a), y = get(b); if (x == null && y == null) return a.campaignId < b.campaignId ? -1 : 1; if (x == null) return 1; if (y == null) return -1; const c = x > y ? 1 : x < y ? -1 : 0; return c ? c * d : (a.campaignId < b.campaignId ? -1 : 1); });
}

/** the page the screen asks for. NEVER returns more than `pageSize` rows. */
export async function queryCampaigns({ access, body, now = new Date(), noCache = false }) {
  const today = cairoDate(now); const q = normalizeQuery(body, access, today);
  const built = await buildRows({ accounts: q.accounts, stores: access.stores, period: q.period, compare: q.compare, basis: q.basis, operatingDays: q.operatingDays, now, noCache });
  const matched = sortRows(filterRows(built.rows, q, built.zero), q.sort); const total = matched.length; const pages = Math.max(1, Math.ceil(total / q.pageSize)); const page = Math.min(q.page, pages);
  const withoutView = filterRows(built.rows, q, built.zero, { withView: false });
  const inView = (v) => withoutView.filter((r) => viewOf(r, built.zero.limit, built.zero.comparison).has(v)); const viewCounts = Object.fromEntries(VIEWS.map((v) => [v, inView(v).length]));
  const viewExposure = Object.fromEntries(VIEWS.map((v) => [v, Math.round(inView(v).reduce((t, r) => t + (r.budget || 0), 0))]));
  const known = matched.filter((r) => r.period.orders != null); const spendAll = matched.reduce((t, r) => t + (r.period.spend || 0), 0); const ordersAll = known.length ? known.reduce((t, r) => t + r.period.orders, 0) : null; const revKnown = matched.filter((r) => r.period.revenue != null); const revenue = revKnown.length ? revKnown.reduce((t, r) => t + r.period.revenue, 0) : null; const spendRev = revKnown.reduce((t, r) => t + r.period.spend, 0);
  const summary = { campaigns: total, active: matched.filter((r) => r.status === 'ACTIVE').length, paused: matched.filter((r) => r.status === 'PAUSED').length, spend: Math.round(spendAll), orders: ordersAll, cpa: cpaOf(spendAll, ordersAll), revenue: revenue == null ? null : Math.round(revenue), roas: revenue != null && spendRev > 0 ? round(revenue / spendRev, 2) : null,
    winners: matched.filter((r) => r.status === 'ACTIVE' && r.winner.status === 'WINNER').length, losing: matched.filter((r) => r.status === 'ACTIVE' && (r.losingDays ?? 0) >= 3).length, profit: (() => { const k = matched.filter((r) => r.profit?.value != null); return k.length ? { value: k.reduce((t, r) => t + r.profit.value, 0), campaigns: k.length, of: matched.length, estimated: true } : null; })() };
  const uniq = (fn) => [...new Map(built.rows.map((r) => [fn(r)?.id, fn(r)]).filter(([k]) => k != null)).values()];
  const stale = built.rows.filter((r) => !r.dataFresh).length; const lastSeen = built.rows.length ? built.rows.reduce((t, r) => (new Date(r.lastSeenAt) < t ? new Date(r.lastSeenAt) : t), new Date(built.rows[0].lastSeenAt)) : null;
  return {
    period: { key: q.period.key, label: q.period.label, from: q.period.from, to: q.period.to, days: q.period.days, prev: q.compare ? q.period.prev : null }, basis: q.basis, operatingDays: q.operatingDays, compare: q.compare, view: q.view, logic: q.logic, conds: q.conds, search: q.search, sort: q.sort,
    page, pageSize: q.pageSize, pages, total, rows: matched.slice((page - 1) * q.pageSize, page * q.pageSize), viewCounts, viewExposure, summary,
    facets: { accounts: q.accounts, stores: uniq((r) => (r.storeId ? { id: r.storeId, name: r.storeId } : null)), products: uniq((r) => (r.productId != null ? { id: String(r.productId), name: r.productName } : null)) },
    catalog: built.catalog || { pendingStores: [], provisional: false }, freshness: { generatedAt: built.builtAt, lastSyncAt: built.sync?.lastSuccessAt || null, oldestCampaignSeenAt: lastSeen, staleCampaigns: stale },
    attribution: { orders: 'META_PURCHASES', note: 'الأوردرات = مشتريات Meta (إسناد الإعلانات). الإيراد وROAS من Meta ومش بيانات ربح فعلي.' }, zeroSpendLimit: built.zero,
  };
}

/** ALL matching rows (ids + fingerprints) for a selection snapshot — still produced server-side, never sent to the browser as rows */
export async function matchingRows({ access, body, now = new Date(), noCache = false }) {
  const today = cairoDate(now); const q = normalizeQuery(body, access, today); const built = await buildRows({ accounts: q.accounts, stores: access.stores, period: q.period, compare: q.compare, basis: q.basis, operatingDays: q.operatingDays, now, noCache });
  return { q, built, rows: sortRows(filterRows(built.rows, q, built.zero), q.sort) };
}
export const fingerprint = (r) => `${r.status}|${r.budget ?? ''}|${r.today.spend}|${r.today.orders ?? ''}|${r.period.spend}|${r.period.orders ?? ''}|${r.lastSeenAt ? new Date(r.lastSeenAt).getTime() : ''}|${r.pendingDecision?.id ?? ''}`;
