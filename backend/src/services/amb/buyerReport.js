// «نتايج شغل الميديا باير» — what the campaigns each media buyer CREATED actually gave, per product:
//   mode 'yesterday' = the campaigns created yesterday (scheduled, they started at 12 AM) → what they did TODAY so far (orders / spend / cost per order, per product, per buyer, campaign by campaign)
//   mode 'month'     = every campaign created this month → what each buyer's campaigns gave since they started (per product)
// Same sources and the same attribution as the daily view (Meta «View history» + the system's records). READ ONLY. A campaign's creation day is never counted (it starts the next day at 12 AM).
// Past days' creation lists never change, so they are stored once (settings rows) and never fetched again — the month view only reads what is missing (a few days at a time, in the background).
import { prisma } from '../../prisma.js';
import { loadSnapshots, latestPerDayPerEntity, aggregateRows, todayISO } from './metricsEngine.js';
import { addDays, cairoDate } from './dailyPlanTime.js';
import { loadCampaignLinks } from './accountProductsToday.js';
import { listViewAccounts } from './viewAccounts.js';
import { logger } from '../../logger.js';
import { TenantMap } from '../../tenancy/tenantCollections.js';
import { mergeCampaigns, groupByPerson, loadAliases, systemRecords, metaEvents, sumResults, range } from './buyerActivity.js';

const r2 = (n) => Math.round(n * 100) / 100;
const EV_KEY = 'ba:ev:'; const CACHE_MS = { yesterday: 90_000, month: 5 * 60_000, pastMonth: 6 * 3_600_000, all: 30 * 60_000 }; /* a month that is over: 6 h; the whole period: 30 min */
export const REPORT_FIRST_DAY = '2026-08-01'; /* the system's first month — «الفترة كلها» starts here */ const BUDGET_MS = 14_000; const CONCURRENCY = 3;
const cache = new TenantMap(); // mode|today -> { at, data }
const building = new TenantMap(); // mode|today -> { promise, progress }

// ───────────── pure ─────────────
/** Pure: one person's campaigns → one row per PRODUCT (best first): campaigns, tests, scales, orders, spend, cost per order. A campaign with no snapshot yet adds nothing (never a fake zero); a product where NO campaign has data shows «—». */
export function groupProducts(campaigns) {
  const by = new Map();
  for (const c of campaigns) {
    const name = c.product || 'منتج غير محدد'; const key = name.toLowerCase().replace(/\s+/g, ' ').trim();
    const row = by.get(key) || { key, name, campaigns: 0, tests: 0, scales: 0, other: 0, orders: 0, spend: 0, withData: 0, items: [] };
    row.campaigns += 1; if (c.type === 'TEST') row.tests += 1; else if (c.type === 'SCALE') row.scales += 1; else row.other += 1;
    if (c.perf) { row.orders += c.perf.orders; row.spend += c.perf.spend; row.withData += 1; }
    row.items.push(c); by.set(key, row);
  }
  return [...by.values()].map((r) => ({ ...r, spend: r2(r.spend), orders: r.withData ? r.orders : null, cpa: r.withData && r.orders > 0 ? r2(r.spend / r.orders) : null, spendKnown: r.withData > 0 }))
    .sort((a, b) => ((b.orders ?? -1) - (a.orders ?? -1)) || (b.spend - a.spend) || a.name.localeCompare(b.name, 'ar'));
}
/** Pure: the person's totals over all his campaigns. */
export function personTotals(campaigns) {
  let orders = 0, spend = 0, any = false; for (const c of campaigns) if (c.perf) { any = true; orders += c.perf.orders; spend += c.perf.spend; }
  return { campaigns: campaigns.length, tests: campaigns.filter((c) => c.type === 'TEST').length, scales: campaigns.filter((c) => c.type === 'SCALE').length, orders: any ? orders : null, spend: any ? r2(spend) : null, cpa: any && orders > 0 ? r2(spend / orders) : null };
}
/** Pure: the numbers of ONE campaign over the days AFTER its creation day (up to `last`). null = no snapshot at all. */
export function campaignPerf(byCamp, c, last) {
  const created = cairoDate(new Date(c.at)); const first = addDays(created, 1); if (first > last) return null;
  const days = range(first, Math.round((Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86_400_000) + 1);
  return sumResults(byCamp, [c.id], days);
}

// ───────────── stored creation lists of past days ─────────────
const parseJson = (s) => { try { return JSON.parse(s || 'null'); } catch { return null; } };
async function loadStoredDay(day) { const row = await prisma.settings.findUnique({ where: { id: EV_KEY + day } }); const v = parseJson(row?.data); return v && Array.isArray(v.events) ? v.events.map((e) => ({ ...e, at: new Date(e.at) })) : null; }
async function saveStoredDay(day, events) { const data = JSON.stringify({ day, savedAt: new Date().toISOString(), events: events.map((e) => ({ ...e, at: e.at instanceof Date ? e.at.toISOString() : e.at })) }); await prisma.settings.upsert({ where: { id: EV_KEY + day }, create: { id: EV_KEY + day, data }, update: { data } }); }
async function mapLimit(items, n, fn) { const out = new Array(items.length); let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } })); return out; }

/** Meta's creation events of each day in [from, to]: a PAST day is read once and stored (only when every account answered); today is always read live. */
async function eventsOf(days, accounts, today, progress, { gentle = false } = {}) {
  const all = []; let failed = []; let live = 0;
  await mapLimit(days, gentle ? 1 : CONCURRENCY, async (d) => { // a closed month / the whole period: one day at a time, and busy accounts are skipped (never slows the live work)
    let ev = d < today ? await loadStoredDay(d) : null;
    if (!ev) {
      const m = await metaEvents(d, d, accounts, gentle ? { gentle: true } : {}); live += 1; ev = m.events; if (!m.ok) failed = [...new Set([...failed, ...(m.failed || []), ...(m.reason ? [m.reason] : [])])];
      else if (d < today) await saveStoredDay(d, ev).catch((e) => logger.warn('[buyerReport] store day failed', { day: d, message: e.message }));
    }
    all.push(...ev); progress.done += 1;
  });
  // each day's read covers a window wider than the day (so no campaign is missed at the edges): the same event can sit in two days' lists → ONE per campaign, the earliest
  const one = new Map(); for (const e of all) { const k = `${e.accountId}:${e.id}`; const cur = one.get(k); if (!cur || new Date(e.at) < new Date(cur.at)) one.set(k, e); }
  return { events: [...one.values()], failed, liveReads: live };
}

/** Pure: ONE row per campaign. The same campaign can be listed on two days (Meta's «View history» time and the system's own record can fall on different sides of midnight) and was then counted twice — the earliest listing wins. */
export function dedupeCampaigns(list) { const by = new Map(); for (const c of list) { const k = `${c.accountId}:${c.id}`; const cur = by.get(k); if (!cur || c.at < cur.at) by.set(k, c); } return [...by.values()]; }

// ───────────── lean read of the results ─────────────
const num0 = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
/** One row per campaign per day (the LATEST snapshot of that day) with ONLY spend + purchases, as Map campaignId -> Map date -> { spend, orders }. The report only ever used these two numbers, and the full snapshot read (40 columns incl. a JSON blob over millions of rows) was the slow part: this reads ~4× faster and gives exactly the same numbers. Read only. */
export async function loadDailySpendOrders(adAccountId, from, to, only = null) {
  const rows = await prisma.$queryRaw`SELECT DISTINCT ON (campaign_id, date_start) campaign_id, date_start, spend, meta_purchases
    FROM "meta_performance_snapshots" WHERE ad_account_id = ${adAccountId} AND level = 'campaign' AND date_start >= ${from} AND date_start <= ${to} AND campaign_id IS NOT NULL
    ORDER BY campaign_id ASC, date_start ASC, snapshot_at DESC`;
  const byCamp = new Map();
  for (const r of rows) { if (only && !only.has(r.campaign_id)) continue; let m = byCamp.get(r.campaign_id); if (!m) { m = new Map(); byCamp.set(r.campaign_id, m); } m.set(r.date_start, { spend: num0(r.spend), orders: num0(r.meta_purchases) }); }
  return byCamp;
}

// ───────────── the report ─────────────
/** Pure: the last calendar day (YYYY-MM-DD) of a YYYY-MM month. */
export const lastDayOfMonth = (month) => { const [y, m] = month.split('-').map(Number); return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; };
/** Pure: the month a request asks for — the current one unless a PAST month (YYYY-MM) is named. Throws 400 for a malformed or future month. */
export function resolveReportMonth(month, today) {
  const cur = today.slice(0, 7); if (month == null || month === '') return cur;
  if (month === 'all') return 'all'; // the whole period, from the system's first month until today
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month)) || String(month) > cur) { const e = new Error('الشهر لازم يكون بصيغة YYYY-MM ومش في المستقبل.'); e.status = 400; throw e; }
  return String(month);
}
async function compute(mode, today, progress, month = today.slice(0, 7)) {
  const isAll = mode === 'month' && month === 'all'; const past = mode === 'month' && !isAll && month < today.slice(0, 7); const end = past ? lastDayOfMonth(month) : today; // a closed month is judged INSIDE that month: its results stop at its last day
  const from = mode === 'yesterday' ? addDays(today, -1) : isAll ? REPORT_FIRST_DAY : `${month}-01`; const to = mode === 'yesterday' ? addDays(today, -1) : end;
  const days = range(from, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1); progress.total = days.length;
  const accounts = (await listViewAccounts()).accounts; const accountNames = Object.fromEntries(accounts.map((a) => [a.id, a.name]));
  const [sys, ev, aliases] = await Promise.all([systemRecords(from, to), eventsOf(days, accounts, today, progress, { gentle: isAll || past }), loadAliases()]);
  const list = dedupeCampaigns(days.flatMap((d) => mergeCampaigns(ev.events, sys, { day: d, accountNames })));
  // products linked by the system (names stay the owner's «Product - Test» naming otherwise)
  const byAcc = new Map(); for (const c of list) if (!c.product) { if (!byAcc.has(c.accountId)) byAcc.set(c.accountId, []); byAcc.get(c.accountId).push(c.id); }
  for (const [acc, ids] of byAcc) { try { const links = await loadCampaignLinks(acc, ids); for (const c of list) if (c.accountId === acc && !c.product && links.get(c.id)?.name) c.product = links.get(c.id).name; } catch { /* name stays unknown */ } }
  // results: the days after each campaign's creation day, up to today
  const idsByAcc = new Map(); for (const c of list) { if (!idsByAcc.has(c.accountId)) idsByAcc.set(c.accountId, new Set()); idsByAcc.get(c.accountId).add(c.id); }
  const perAcc = new Map(); const resFrom = addDays(from, 1);
  if (resFrom <= end) await mapLimit([...idsByAcc.entries()], 3, async ([acc, ids]) => { // the accounts are read side by side (3 at a time), not one after the other
    try { perAcc.set(acc, await loadDailySpendOrders(acc, resFrom, end, ids)); } catch (e) { logger.warn('[buyerReport] results failed', { account: acc, message: e.message }); }
  });
  for (const c of list) c.perf = campaignPerf(perAcc.get(c.accountId) || new Map(), c, end);
  let team = []; try { const E = await import('../dailyTasks/engine.js'); team = ((await E.getConfig()).team || []).filter((m) => m.active !== false).map((m) => ({ id: m.id, name: m.name, userId: m.userId || null })); } catch (e) { logger.warn('[buyerReport] team failed', { message: e.message }); }
  const people = groupByPerson(list, team, aliases).map((p) => ({
    key: p.key, memberId: p.memberId, name: p.name, linked: p.linked, actor: p.actor, idle: p.idle, totals: personTotals(p.campaigns), products: groupProducts(p.campaigns).map((r) => ({ ...r, items: r.items.map((c) => ({ id: c.id, name: c.name, type: c.type, accountName: c.accountName, at: c.at, source: c.source, perf: c.perf })) })),
  }));
  const all = personTotals(list);
  return { ready: true, mode, month: mode === 'month' ? month : null, isPast: past, isAll, from, to, today, firstResultDay: addDays(from, 1), people, team: team.map((m) => ({ id: m.id, name: m.name })), totals: all, meta: { ok: ev.failed.length === 0, failed: ev.failed }, computedAt: new Date().toISOString(),
    note: mode === 'yesterday' ? 'كامبينات امبارح (اتعملت Scheduled وبدأت 12 ص). الأرقام دي لحد دلوقتي النهارده، وبتكبر على مدار اليوم.' : isAll ? 'الفترة كلها: كل كامبين اتعمل من أغسطس 2026 لحد النهارده، وأرقامه من تاني يوم لإنشائه لحد النهارده (يعني الكامبين بياخد كل نتايجه حتى لو كمّل في شهر بعد الشهر اللي اتعمل فيه). عشان كده مجموع الشهور المقفولة ممكن يختلف عن الفترة كلها.' : past ? 'شهر خلصان: كل كامبين اتعمل في الشهر ده، وأرقامه من تاني يوم لإنشائه لحد آخر يوم في الشهر بس (اللي بعد كده بيتحسب في الشهر اللي بعده).' : 'كل كامبين اتعمل من أول الشهر، وأرقامه من تاني يوم لإنشائه لحد دلوقتي. الكامبين اللي معندوش مزامنة لسه مش بيتحسب (مش بيتحسب صفر).' };
}

/** Pure: the report as ONE media buyer may see it — his own card only, his own totals, no team list. */
export function scopeReport(r, memberId) {
  if (!memberId || !r?.ready) return r;
  const people = r.people.filter((p) => p.memberId === memberId); const mine = people.flatMap((p) => p.products.flatMap((x) => x.items));
  return { ...r, scope: 'SELF', people, team: [], totals: personTotals(mine), meta: { ...r.meta, failed: [] } };
}

// ───────────── the finished report is kept, so opening it is instant ─────────────
// A closed month never changes → kept for good (once complete). The current month / the whole period are shown at once from the kept copy and refreshed in the background when it is older than the refresh age.
const REP_KEY = 'ba:rep:'; const REFRESH_MS = { current: 10 * 60_000, all: 30 * 60_000, incomplete: 120_000 }; const STORED_MAX_MS = 6 * 3_600_000;
async function loadStoredReport(id) { const row = await prisma.settings.findUnique({ where: { id: REP_KEY + id } }); const v = parseJson(row?.data); return v && v.report?.ready ? v.report : null; }
async function saveStoredReport(id, report) { const data = JSON.stringify({ savedAt: new Date().toISOString(), report }); await prisma.settings.upsert({ where: { id: REP_KEY + id }, create: { id: REP_KEY + id, data }, update: { data } }); }
function ensureJob(key, mode, today, mk) {
  let job = building.get(key);
  if (!job) {
    const progress = { done: 0, total: 0 };
    const promise = compute(mode, today, progress, mk || undefined).then(async (data) => { cache.set(key, { at: Date.now(), data }); if (cache.size > 14) cache.delete(cache.keys().next().value); if (mode === 'month') await saveStoredReport(mk, data).catch((e) => logger.warn('[buyerReport] keep failed', { message: e.message })); return data; }).finally(() => building.delete(key));
    job = { promise, progress }; building.set(key, job); promise.catch((e) => logger.warn('[buyerReport] failed', { message: e.message }));
  }
  return job;
}

/** @param {{ mode?: 'yesterday'|'month', force?: boolean }} p — returns { ready:false, progress } while a big month is still being read (the page asks again in a few seconds). */
export async function getBuyerReport({ mode = 'yesterday', month = null, force = false } = {}) {
  if (!['yesterday', 'month'].includes(mode)) { const e = new Error('نوع التقرير غير معروف.'); e.status = 400; throw e; }
  const today = todayISO(); const mk = mode === 'month' ? resolveReportMonth(month, today) : null; const key = `${mode}|${today}|${mk || ''}`; const ttl = mk === 'all' ? CACHE_MS.all : mk && mk < today.slice(0, 7) ? CACHE_MS.pastMonth : CACHE_MS[mode];
  const hit = cache.get(key); if (!force && hit && Date.now() - hit.at < (hit.data?.meta?.ok === false ? Math.min(ttl, 120_000) : ttl)) return hit.data; // an INCOMPLETE report (some account was skipped / failed) is asked again after 2 minutes
  if (mode === 'month' && !force && !building.get(key)) { // the kept copy: shown at once; refreshed in the background when old
    const st = await loadStoredReport(mk).catch(() => null);
    if (st) {
      const closed = mk !== 'all' && mk < today.slice(0, 7); const complete = st.meta?.ok !== false; const age = Date.now() - Date.parse(st.computedAt || 0);
      if (closed && complete) { cache.set(key, { at: Date.now(), data: st }); return st; }
      if (st.today === today && age < STORED_MAX_MS) { const after = !complete ? REFRESH_MS.incomplete : mk === 'all' ? REFRESH_MS.all : REFRESH_MS.current; const refreshing = age > after; if (refreshing) ensureJob(key, mode, today, mk); return { ...st, refreshing }; }
    }
  }
  const job = ensureJob(key, mode, today, mk);
  const timeout = new Promise((r) => setTimeout(() => r(null), BUDGET_MS));
  const data = await Promise.race([job.promise, timeout]);
  return data || { ready: false, mode, progress: { ...job.progress } };
}
