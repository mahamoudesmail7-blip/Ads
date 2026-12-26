// «تحليل المنتجات» — reads the real data (Easy Orders orders + synced Meta snapshots + what the owner typed / imported) and hands it to productAnalyticsMath.
// READ ONLY towards Meta, Easy Orders and the orders tables. The only things ever written are the product costs and the imported shipment results,
// and those go through the injected `store` (see productAnalyticsStore.js).
import { prisma } from '../../prisma.js';
import { logger } from '../../logger.js';
import { todayISO, addDaysISO } from './metricsEngine.js';
import { loadDirectory, loadLinks, loadStorePages } from './productProfit.js';
import { selectCampaigns, sameProductKey, storePageKeys, familyOf, groupFamilies, familyOwnership, pageMatchKey, OWN_SHARE_MIN } from './productCampaignSet.js';
import { getAmbSettings } from './settings.js';
import { listViewAccounts } from './viewAccounts.js';
import { getDecryptedToken } from '../metaAuth.js';
import { graphList } from '../metaGraphClient.js';
import { cachedMetaFetch } from '../metaAssetCache.js';
import { TenantMap } from '../../tenancy/tenantCollections.js';
import { createShelf } from './productAnalyticsShelf.js';
import { normalizeEgyptianPhone } from '../phoneNormalize.js';
import { readSheet, guessMapping, toRecords, FIELDS } from './productAnalyticsSheet.js';
import { outcomeOf, funnelOf, reasonsOf, profitOf, sumAds, adMetrics, actionsOf, diagnose, pctChange, normalizeShipmentStatus, cleanCosts, campaignState, cleanManual, withManual, manualFunnel, hasManual, COST_FIELDS, MANUAL_FIELDS, ACTUAL_MIN_COVERAGE } from './productAnalyticsMath.js';

const r2 = (n) => Math.round(n * 100) / 100;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const fail = (message, status = 400) => { const e = new Error(message); e.status = status; return e; };
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export function windowOf({ preset = 'last30', from, to } = {}) {
  const t = todayISO();
  const span = { today: [0, 0], yesterday: [1, 1], last7: [6, 0], last14: [13, 0], last30: [29, 0] };
  let w;
  if (preset === 'custom') {
    if (!ISO.test(from || '') || !ISO.test(to || '') || from > to) throw fail('اختار تاريخ بداية ونهاية صح.');
    if (daysBetween(from, to) > 120) throw fail('أقصى فترة 120 يوم.');
    w = { from, to };
  } else {
    const [a, b] = span[preset] || span.last30;
    w = { from: addDaysISO(t, -a), to: addDaysISO(t, -b) };
  }
  const days = daysBetween(w.from, w.to) + 1;
  return { ...w, days, preset, prev: { from: addDaysISO(w.from, -days), to: addDaysISO(w.from, -1) } };
}

// ---------------------------------------------------------------- products
/** Every product NAME once, with all catalog ids that share it. */
async function productIndex() {
  return cachedMetaFetch('paProducts', async () => {
    const [products, amb] = await Promise.all([
      prisma.product.findMany({ where: { is_demo: false }, select: { id: true, product_name: true, active: true, selling_price: true, product_cost: true, shipping_cost: true, packaging_cost: true, other_cost: true } }),
      prisma.ambProduct.findMany({ select: { product_id: true, product_cost: true, shipping_cost: true, packaging_cost: true, other_cost: true, rto_cost: true, confirmation_rate: true, delivery_rate: true, target_cpa: true, max_cpa: true, image_url: true } }),
    ]);
    const ambBy = new Map(amb.filter((a) => a.product_id).map((a) => [a.product_id, a]));
    const byKey = new Map(), keyOfId = new Map();
    for (const p of products) {
      const key = sameProductKey(p.product_name);
      if (!key) continue;
      keyOfId.set(p.id, key);
      let g = byKey.get(key);
      if (!g) { g = { key, id: p.id, ids: [], name: p.product_name.trim(), image: null, systemCosts: {}, targetCpa: null }; byKey.set(key, g); }
      g.ids.push(p.id);
      const a = ambBy.get(p.id);
      const take = (k, v) => { if (g.systemCosts[k] === undefined && Number(v) > 0) g.systemCosts[k] = Number(v); };
      if (a) {
        g.image ||= a.image_url; g.targetCpa ||= a.max_cpa || a.target_cpa;
        take('unitCost', a.product_cost); take('shipping', a.shipping_cost); take('packaging', a.packaging_cost); take('other', a.other_cost); take('returnShipping', a.rto_cost);
        if (a.confirmation_rate > 0 && a.delivery_rate > 0) take('expectedDeliveryRate', Math.round(a.confirmation_rate * a.delivery_rate * 100));
      }
      take('unitCost', p.product_cost); take('shipping', p.shipping_cost); take('packaging', p.packaging_cost); take('other', p.other_cost);
    }
    return { byKey, keyOfId, list: [...byKey.values()] };
  }, { ttlMs: 60_000 });
}
/** The index with the owner's confirmed «same product» names folded together. */
function mergedIndex(base, aliases) {
  if (!Object.keys(aliases).length) return { ...base, canon: (k) => k };
  const canon = (k) => aliases[k] || k;
  const byKey = new Map(), keyOfId = new Map();
  for (const [key, g] of base.byKey) if (canon(key) === key || !base.byKey.has(canon(key))) byKey.set(key, { ...g, ids: [...g.ids], systemCosts: { ...g.systemCosts }, merged: [] });
  for (const [key, g] of base.byKey) {
    const main = byKey.get(canon(key));
    if (!main || canon(key) === key) continue;
    main.ids.push(...g.ids); main.merged.push({ key, id: g.id, name: g.name });
    for (const [k, v] of Object.entries(g.systemCosts)) if (main.systemCosts[k] === undefined) main.systemCosts[k] = v;
    main.image ||= g.image; main.targetCpa ||= g.targetCpa;
  }
  for (const g of byKey.values()) for (const id of g.ids) keyOfId.set(id, g.key);
  return { byKey, keyOfId, list: [...byKey.values()], canon: (k) => (byKey.has(canon(k)) ? canon(k) : k) };
}
const indexFor = async (store) => mergedIndex(await productIndex(), await store.getAliases());
function findIn(ix, id) {
  const p = ix.byKey.get(ix.keyOfId.get(Number(id)));
  if (!p) throw fail('المنتج غير موجود.', 404);
  return p;
}
const WEAK_WORDS = new Set(['جهاز', 'ماكينة', 'مع', 'من', 'على', 'في', 'و', 'الذكي', 'ذكي', 'للمنزل', 'المنزلي', 'اليدوي', 'اليدوية']);
const wordsOf = (name) => new Set(sameProductKey(name).split(' ').map((w) => w.replace(/^(وال|بال|لل|ال|و)(?=.{3})/, '')).filter((w) => w.length > 1 && !WEAK_WORDS.has(w)));
/** Other products whose name shares most of its words with this one — a SUGGESTION for the owner, never applied by itself. Pure. */
export function similarNames(product, list, min = 0.6) {
  const a = wordsOf(product.name);
  if (a.size < 2) return [];
  const out = [];
  for (const p of list) {
    if (p.key === product.key) continue;
    const b = wordsOf(p.name);
    let same = 0;
    for (const w of b) if (a.has(w)) same += 1;
    const score = same / (a.size + b.size - same || 1);
    if (score >= min) out.push({ key: p.key, id: p.id, ids: p.ids, name: p.name, score: r2(score) });
  }
  return out.sort((x, y) => y.score - x.score).slice(0, 4);
}
export async function mergeProducts(id, { otherId, otherKey, undo }, { store }) {
  if (undo) await store.saveAlias(String(otherKey || ''), null);
  else {
    const ix = await indexFor(store);
    const main = findIn(ix, id), other = findIn(ix, otherId);
    if (main.key === other.key) throw fail('دول نفس المنتج بالفعل.');
    await store.saveAlias(other.key, main.key);
  }
  tables.markStale();
  return { ok: true };
}
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
const costsFor = (product, saved) => ({ ...product.systemCosts, ...cleanCosts(saved?.[product.key] || {}), ...pick(saved?.[product.key], MANUAL_FIELDS) });

export async function getCosts(id, { store }) {
  const p = findIn(await indexFor(store), id);
  const saved = await store.getCosts();
  return { productKey: p.key, name: p.name, system: p.systemCosts, saved: saved[p.key] || {}, effective: costsFor(p, saved) };
}
export async function saveCosts(id, input, { store }) {
  const p = findIn(await indexFor(store), id);
  // two forms write here (costs, and the hand-typed order journey): a field a form did not send is kept, a field sent empty is removed
  const merged = { ...((await store.getCosts())[p.key] || {}) };
  for (const k of [...COST_FIELDS, ...MANUAL_FIELDS]) if (input[k] !== undefined) { if (input[k] === '' || input[k] === null) delete merged[k]; else merged[k] = input[k]; }
  await store.saveCosts(p.key, { ...cleanCosts(merged), ...cleanManual(merged) });
  tables.markStale();
  return getCosts(id, { store });
}

// ---------------------------------------------------------------- orders
/** One row per (order, product): value = this product's share of the order's total by number of pieces. */
// Easy Orders keeps an order's day in universal time, so anything that arrived between midnight and 02:00 Cairo sat on the day before and did
// not line up with the ad spend. The day is taken from the arrival time in Cairo (an import whose arrival time is not its order time keeps its day).
async function loadOrders(ids, from, to) {
  const before = addDaysISO(from, -1); // the kept day is the Cairo day or the one before it
  return ids === null
    ? prisma.$queryRaw`
        WITH w AS (SELECT * FROM (SELECT order_id, short_id, status, raw_status, product_id, quantity, order_cost, shipping_cost, total_cost,
                 CASE WHEN to_char(created_at, 'YYYY-MM-DD') = date THEN to_char((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD') ELSE date END AS date
               FROM "easyorders_orders" WHERE date >= ${before} AND date <= ${to}) x WHERE x.date >= ${from} AND x.date <= ${to}),
             t AS (SELECT order_id, sum(quantity)::int AS total_qty FROM w GROUP BY order_id)
        SELECT w.*, t.total_qty FROM w JOIN t USING (order_id)`
    : prisma.$queryRaw`
        SELECT * FROM (SELECT o.order_id, o.short_id, o.status, o.raw_status, o.product_id, o.quantity, o.order_cost, o.shipping_cost, o.total_cost,
               CASE WHEN to_char(o.created_at, 'YYYY-MM-DD') = o.date THEN to_char((o.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD') ELSE o.date END AS date,
               (SELECT sum(x.quantity)::int FROM "easyorders_orders" x WHERE x.order_id = o.order_id) AS total_qty
        FROM "easyorders_orders" o WHERE o.product_id = ANY(${ids}) AND o.date >= ${before} AND o.date <= ${to}) y WHERE y.date >= ${from} AND y.date <= ${to}`;
}
function foldOrders(rows, keyOfId) {
  const map = new Map();
  for (const r of rows) {
    const key = keyOfId.get(r.product_id);
    if (!key) continue;
    const k = `${key}|${r.order_id}`;
    let o = map.get(k);
    if (!o) { o = { key, order_id: r.order_id, short_id: r.short_id, date: r.date, status: r.status, raw_status: r.raw_status, quantity: 0, total: Number(r.total_cost) || (Number(r.order_cost) || 0) + (Number(r.shipping_cost) || 0), totalQty: Number(r.total_qty) || 0 }; map.set(k, o); }
    o.quantity += Number(r.quantity) || 1;
  }
  for (const o of map.values()) { o.share = o.totalQty > 0 ? Math.min(1, o.quantity / o.totalQty) : 1; o.value = o.total * o.share; }
  return [...map.values()];
}
const attach = (orders, shipments) => { for (const o of orders) o.outcome = outcomeOf(o, shipments[o.order_id]?.events); return orders; };

// ---------------------------------------------------------------- ads
async function inBatches(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(fn)));
  return out;
}
/** The table of all products takes long on a cold database: the last answer is shown at once and recalculated behind it (see the shelf). */
const tables = createShelf({ buckets: new TenantMap() }); // one bucket per workspace
/**
 * Latest synced row per campaign and day. The snapshot table holds millions of rows (one per entity per sync), so this PROBES the
 * (ad_account_id, level, campaign_id, date_start, snapshot_at) index once per campaign and day instead of reading every sync and sorting.
 * campaigns: [{ id, accountId }]
 */
async function loadAdDays(campaigns, from, to) {
  if (!campaigns.length) return [];
  const out = [];
  for (let i = 0; i < campaigns.length; i += 250) out.push(campaigns.slice(i, i + 250));
  const parts = await inBatches(out, 3, (list) => prisma.$queryRaw`
    SELECT c.id AS campaign_id, to_char(d.day, 'YYYY-MM-DD') AS date_start, s.spend, s.impressions, s.reach, s.meta_purchases, s.meta_revenue, s.landing_page_views, s.actions_json
    FROM unnest(${list.map((x) => x.id)}::text[], ${list.map((x) => x.accountId)}::text[]) AS c(id, acct)
    CROSS JOIN generate_series(${from}::date, ${to}::date, interval '1 day') AS d(day)
    CROSS JOIN LATERAL (
      SELECT spend, impressions, reach, meta_purchases, meta_revenue, landing_page_views, actions_json FROM "meta_performance_snapshots"
      WHERE ad_account_id = c.acct AND level = 'campaign' AND campaign_id = c.id AND date_start = to_char(d.day, 'YYYY-MM-DD')
      ORDER BY snapshot_at DESC LIMIT 1
    ) s`);
  return parts.flat().map((r) => ({ campaignId: r.campaign_id, date: r.date_start, spend: Number(r.spend) || 0, impressions: r.impressions || 0, reach: r.reach || 0, purchases: r.meta_purchases || 0, purchaseValue: Number(r.meta_revenue) || 0, lpv: r.landing_page_views || 0, ...actionsOf(r.actions_json) }));
}
async function loadLatestState(campaigns) {
  if (!campaigns.length) return new Map();
  const rows = await prisma.$queryRaw`
    SELECT c.id AS campaign_id, COALESCE(l.campaign_status, k.campaign_status) AS campaign_status, l.campaign_name, l.campaign_budget, l.snapshot_at, l.date_start
    FROM unnest(${campaigns.map((x) => x.id)}::text[], ${campaigns.map((x) => x.accountId)}::text[]) AS c(id, acct)
    CROSS JOIN LATERAL (SELECT campaign_status, campaign_name, campaign_budget, snapshot_at, date_start FROM "meta_performance_snapshots" s
      WHERE s.ad_account_id = c.acct AND s.level = 'campaign' AND s.campaign_id = c.id ORDER BY s.date_start DESC, s.snapshot_at DESC LIMIT 1) l
    LEFT JOIN LATERAL (SELECT campaign_status FROM "meta_performance_snapshots" s
      WHERE l.campaign_status IS NULL AND s.date_start >= ${addDaysISO(todayISO(), -7)} AND s.ad_account_id = c.acct AND s.level = 'campaign' AND s.campaign_id = c.id AND s.campaign_status IS NOT NULL ORDER BY s.date_start DESC, s.snapshot_at DESC LIMIT 1) k ON TRUE`;
  return new Map(rows.map((r) => [r.campaign_id, r]));
}

async function campaignWorld(canon) {
  const directory = await loadDirectory({});
  const links = new Map([...(await loadLinks(directory))].map(([id, l]) => [id, { ...l, productKey: canon(l.productKey) }]));
  let pages = [];
  try { pages = (await loadStorePages({})).map((p) => ({ ...p, productKey: canon(p.productKey) })); } catch (err) { logger.warn('[productAnalytics] store pages unavailable', { message: err.message }); }
  return { directory: [...directory.values()], links, pages };
}
const selectFor = (world, key, linkedOnly) => {
  const sel = selectCampaigns({ directory: world.directory, links: world.links, ownKey: key, pageKeys: storePageKeys(world.pages, key) });
  return linkedOnly ? sel.campaigns.filter((c) => c.via === 'LINK') : sel.campaigns;
};
/** The campaigns switched on right now in every account, asked from Meta (ids only, kept 5 minutes). An account that does not answer is left out of `known`. */
async function liveCampaigns() {
  const on = new Set(), known = new Set();
  try {
    const token = await getDecryptedToken();
    const { accounts } = await cachedMetaFetch('paAccounts', listViewAccounts, { ttlMs: 10 * 60_000 });
    await inBatches(accounts, 3, async (a) => { // a few at a time, each tried twice
      const read = () => cachedMetaFetch(`paActive:${a.id}`, async () => (await graphList(`/${a.id}/campaigns`, { fields: 'id', effective_status: ['ACTIVE'] }, token, { maxPages: 10 })).map((c) => c.id), { ttlMs: 5 * 60_000 });
      try {
        const ids = await read().catch(() => read());
        for (const id of ids) on.add(id);
        known.add(a.id);
      } catch (err) { logger.warn('[productAnalytics] active campaigns not read', { adAccountId: a.id, message: err.message, cause: err.cause?.code || err.cause?.message }); }
    });
  } catch (err) { logger.warn('[productAnalytics] Meta not reachable for campaign states', { message: err.message }); }
  return { on, known };
}
async function accountNames() {
  try { const v = await cachedMetaFetch('paAccounts', listViewAccounts, { ttlMs: 10 * 60_000 }); return new Map(v.accounts.map((a) => [a.id, (a.name || a.id).trim()])); }
  catch { return new Map(); }
}

async function syncInfo(shipments) {
  const [run, order] = await Promise.all([
    prisma.ambSyncRun.findFirst({ where: { finished_at: { not: null } }, orderBy: { started_at: 'desc' }, select: { finished_at: true, status: true } }),
    prisma.easyOrdersOrder.findFirst({ orderBy: { id: 'desc' }, select: { created_at: true } }),
  ]);
  const last = Object.values(shipments).reduce((m, s) => (s.importedAt > m ? s.importedAt : m), '');
  return { metaAt: run?.finished_at || null, metaStatus: run?.status || null, ordersAt: order?.created_at || null, shipmentsAt: last || null, shipmentOrders: Object.keys(shipments).length };
}

// ---------------------------------------------------------------- detail
export async function getProductDetail({ id, preset, from, to, basis = 'cohort', linkedOnly = false, store }) {
  const ix = await indexFor(store);
  const product = findIn(ix, id);
  const win = windowOf({ preset, from, to });
  const cash = basis === 'cash';
  const [world, saved, shipments, settings, names] = await Promise.all([campaignWorld(ix.canon), store.getCosts(), store.getShipments(), getAmbSettings(), accountNames()]);
  const costs = withManual(costsFor(product, saved));
  const campaigns = selectFor(world, product.key, linkedOnly);
  const today = todayISO();
  const [adRows, orderRows, state, live] = await Promise.all([
    loadAdDays(campaigns, win.prev.from, today),
    loadOrders(product.ids, cash ? addDaysISO(win.from, -60) : win.prev.from, win.to),
    loadLatestState(campaigns),
    liveCampaigns(),
  ]);
  const inWin = (d, w) => d >= w.from && d <= w.to;
  const all = attach(foldOrders(orderRows, ix.keyOfId), shipments);
  const cohort = all.filter((o) => inWin(o.date, win));
  const orders = cash ? all.filter((o) => o.outcome.known && o.outcome.deliveredDate && inWin(o.outcome.deliveredDate, win)) : cohort;
  const prevOrders = all.filter((o) => inWin(o.date, win.prev));

  const cur = adRows.filter((r) => inWin(r.date, win));
  const now = adMetrics(sumAds(cur)), prev = adMetrics(sumAds(adRows.filter((r) => inWin(r.date, win.prev))));
  const tracked = funnelOf(cohort); // what the shipping company / store really reported
  const funnel = hasManual(costs) && !(tracked.withData > 0 && tracked.coverage >= ACTUAL_MIN_COVERAGE) ? manualFunnel(cohort.length, costs) : tracked;
  const profit = profitOf({ orders, spend: now.spend, costs, basis });
  const prevProfit = profitOf({ orders: prevOrders, spend: prev.spend, costs, basis: 'cohort' });
  const value = (list) => r2(list.reduce((s, o) => s + o.value, 0));
  const cpa = (s, n) => (n > 0 && s > 0 ? r2(s / n) : null); // no ad money on the product = no cost per order, not 0

  const kpi = (val, before, extra) => ({ value: val, prev: before, change: pctChange(val, before), ...extra });
  const kpis = {
    spend: kpi(now.spend, prev.spend, { source: 'Meta', formula: 'مجموع صرف حملات المنتج (آخر مزامنة لكل يوم)' }),
    ctr: kpi(now.ctr, prev.ctr, { source: 'Meta', formula: 'ضغطات اللينك ÷ مرات الظهور' }),
    cpm: kpi(now.cpm, prev.cpm, { source: 'Meta', formula: 'الصرف ÷ مرات الظهور × 1000', lowerIsBetter: true }),
    cr: kpi(now.cr, prev.cr, { source: 'Meta Pixel', formula: 'مشتريات Meta ÷ زيارات صفحة المنتج' }),
    cpa: kpi(cpa(now.spend, cohort.length), cpa(prev.spend, prevOrders.length), { source: 'Meta + Easy Orders', formula: `الصرف ÷ أوردرات Easy Orders المسجلة. (CPA حسب Meta: ${now.metaCpa ?? '—'} ج)`, lowerIsBetter: true }),
    orders: kpi(cohort.length, prevOrders.length, { source: 'Easy Orders', formula: 'أوردرات مختلفة فيها المنتج، بتاريخ الأوردر (القاهرة)' }),
    revenue: kpi(value(cohort), value(prevOrders), { source: 'Easy Orders', formula: 'قيمة الأوردرات المسجلة (بالشحن) بنصيب المنتج — مش فلوس محصّلة' }),
    profit: kpi(profit.net, prevProfit.state === profit.state ? prevProfit.net : null, { source: 'محسوب', formula: 'التحصيل − كل التكاليف − الإعلانات', state: profit.state, margin: profit.margin }),
  };

  // daily series over the chosen window
  const byDay = new Map();
  for (let d = win.from; d <= win.to; d = addDaysISO(d, 1)) byDay.set(d, []);
  for (const r of cur) byDay.get(r.date)?.push(r);
  const daily = [...byDay.entries()].map(([date, rows]) => {
    const t = sumAds(rows);
    const list = cohort.filter((o) => o.date === date);
    const f = funnelOf(list);
    const p = profitOf({ orders: list, spend: t.spend, costs });
    return { date, spend: r2(t.spend), purchases: t.purchases, orders: list.length, confirmed: f.confirmed, delivered: f.delivered, revenue: value(list), profit: p.net, cpa: cpa(t.spend, list.length), roas: t.spend > 0 && t.purchaseValue > 0 ? r2(t.purchaseValue / t.spend) : null };
  });

  // campaigns (each counted once)
  const perCampaign = new Map();
  for (const r of cur) { if (!perCampaign.has(r.campaignId)) perCampaign.set(r.campaignId, []); perCampaign.get(r.campaignId).push(r); }
  const todayBy = new Map();
  for (const r of adRows) if (r.date === today) { const t = todayBy.get(r.campaignId) || { spend: 0, purchases: 0 }; t.spend += r.spend; t.purchases += r.purchases; todayBy.set(r.campaignId, t); }
  const table = campaigns.map((c) => {
    const s = state.get(c.id);
    const m = adMetrics(sumAds(perCampaign.get(c.id) || []));
    const fresh = s?.snapshot_at && Date.now() - new Date(s.snapshot_at).getTime() < 36 * 3600_000; // a campaign that stopped syncing is not «running»
    return { id: c.id, name: s?.campaign_name || c.name, accountId: c.accountId, account: names.get(c.accountId) || c.accountId, via: c.via, ...campaignState({ id: c.id, accountId: c.accountId, live, syncedStatus: s?.campaign_status || null, syncedFresh: !!fresh }), today: todayBy.get(c.id) || { spend: 0, purchases: 0 }, ...m };
  }).filter((c) => c.spend > 0 || c.active || c.today.spend > 0).sort((a, b) => b.spend - a.spend);

  const ceiling = Number(product.targetCpa) || Number(settings.ambTopProductsMaxCpa) || 150;
  const nameSpend = table.filter((c) => c.via === 'NAME').reduce((s, c) => s + c.spend, 0);
  const analysis = diagnose({ now, prev, orders: cohort.length, funnel, profit, campaigns: table, ceiling, nameShare: now.spend > 0 ? nameSpend / now.spend : 0 });
  const similar = similarNames(product, ix.list);
  if (similar.length) {
    const near = await loadOrders(similar.flatMap((x) => x.ids), win.from, win.to);
    const counts = [...new Set(near.map((o) => `${o.product_id}|${o.order_id}`))].map((k) => ({ product_id: Number(k.split('|')[0]), n: 1 }));
    for (const x of similar) x.orders = counts.filter((c) => x.ids.includes(c.product_id)).reduce((s, c) => s + c.n, 0);
  }

  return {
    product: { id: product.id, name: product.name, image: product.image, ids: product.ids, merged: product.merged || [] }, similar,
    window: win, basis, linkedOnly, costsReviewed: !!Object.keys(saved[product.key] || {}).length, kpis, ads: { now, prev }, daily, funnel, reasons: reasonsOf(cohort), profit, costs,
    campaigns: table, activeCampaigns: table.filter((c) => c.active).length, analysis, ceiling, sync: await syncInfo(shipments),
  };
}

// ---------------------------------------------------------------- campaign drill-down
export async function getCampaignBreakdown({ campaignId, preset, from, to }) {
  if (!/^\d{5,30}$/.test(String(campaignId))) throw fail('حملة غير معروفة.');
  const win = windowOf({ preset, from, to });
  const load = async (level) => {
    const rows = level === 'adset'
      ? await prisma.$queryRaw`SELECT DISTINCT ON (adset_id, date_start) adset_id AS id, adset_name AS name, adset_status AS status, adset_id AS parent, spend, impressions, reach, meta_purchases, meta_revenue, landing_page_views, actions_json, date_start
          FROM "meta_performance_snapshots" WHERE level = 'adset' AND campaign_id = ${String(campaignId)} AND date_start >= ${win.from} AND date_start <= ${win.to} ORDER BY adset_id, date_start, snapshot_at DESC`
      : await prisma.$queryRaw`SELECT DISTINCT ON (ad_id, date_start) ad_id AS id, ad_name AS name, ad_status AS status, adset_id AS parent, spend, impressions, reach, meta_purchases, meta_revenue, landing_page_views, actions_json, date_start
          FROM "meta_performance_snapshots" WHERE level = 'ad' AND campaign_id = ${String(campaignId)} AND date_start >= ${win.from} AND date_start <= ${win.to} ORDER BY ad_id, date_start, snapshot_at DESC`;
    const map = new Map();
    for (const r of rows) {
      if (!map.has(r.id)) map.set(r.id, { id: r.id, name: r.name || r.id, status: r.status, parent: r.parent, rows: [] });
      const g = map.get(r.id);
      g.name = r.name || g.name; g.status = r.status || g.status;
      g.rows.push({ spend: Number(r.spend) || 0, impressions: r.impressions || 0, reach: r.reach || 0, purchases: r.meta_purchases || 0, purchaseValue: Number(r.meta_revenue) || 0, lpv: r.landing_page_views || 0, ...actionsOf(r.actions_json) });
    }
    return [...map.values()].map(({ rows: list, ...g }) => ({ ...g, ...adMetrics(sumAds(list)) })).sort((a, b) => b.spend - a.spend);
  };
  const [adsets, ads] = await Promise.all([load('adset'), load('ad')]);
  return { window: win, adsets, ads };
}

// ---------------------------------------------------------------- all products
export async function getOverview({ preset, from, to, store }) {
  const win = windowOf({ preset, from, to });
  const key = preset === 'custom' ? `custom|${from}|${to}` : preset || 'last30';
  const kept = preset !== 'custom'; // the fixed periods survive a restart
  return tables.get(key, {
    build: () => buildOverview({ preset, from, to, store }),
    load: kept ? async () => { const saved = await store.getView(key); return saved?.data?.rows?.every((r) => r.key) ? saved : null; } : null, // one saved before rows carried their key is rebuilt
    save: kept ? (answer) => store.saveView(key, answer) : null,
    matches: (data) => data.window.from === win.from && data.window.to === win.to,
  });
}
/** campaign -> one product: its link wins; an unlinked campaign goes to the product that owns its name family (or its store page). */
function campaignProducts(world) {
  const owner = new Map();
  const pageOwner = new Map();
  for (const key of new Set(world.pages.map((p) => p.productKey))) for (const k of storePageKeys(world.pages, key)) pageOwner.set(k, key);
  for (const f of groupFamilies(world.directory).values()) {
    const tally = new Map();
    for (const c of f.campaigns) { const l = world.links.get(c.id); if (l) tally.set(l.productKey, (tally.get(l.productKey) || 0) + 1); }
    const best = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
    const famOwner = best && familyOwnership(f, world.links, best[0]).share >= OWN_SHARE_MIN ? best[0] : !best ? pageOwner.get(pageMatchKey(f.key)) : null;
    for (const c of f.campaigns) { const l = world.links.get(c.id); const k = l ? l.productKey : famOwner; if (k) owner.set(c.id, k); }
  }
  for (const [cid, l] of world.links) owner.set(cid, l.productKey);
  return owner;
}

/** For other screens (product ownership): which product a key / name / campaign is, with the confirmed merges applied. */
export async function productLookup({ store, campaigns = false }) {
  const ix = await indexFor(store);
  const keyOfCampaign = campaigns ? campaignProducts(await campaignWorld(ix.canon)) : new Map();
  return {
    canon: ix.canon, keyOfCampaign,
    keyOfName: (name) => { const k = name ? ix.canon(sameProductKey(name)) : null; return k && ix.byKey.has(k) ? k : null; },
    has: (k) => ix.byKey.has(k), nameOf: (k) => ix.byKey.get(k)?.name || null, idOf: (k) => ix.byKey.get(k)?.id || null,
  };
}

// time spent in each step, written to the server log (to see which one is slow on the real system)
const lapsOf = () => { const laps = {}; return { laps, timed: async (name, work) => { const s = Date.now(); try { return await work; } finally { laps[name] = Date.now() - s; } } }; };

async function buildOverview({ preset, from, to, store }) {
  const started = Date.now(), { laps, timed } = lapsOf();
  const win = windowOf({ preset, from, to });
  const ix = await timed('products', indexFor(store));
  const [world, saved, shipments] = await Promise.all([timed('campaigns', campaignWorld(ix.canon)), store.getCosts(), store.getShipments()]);
  const owner = campaignProducts(world);
  const dir = new Map(world.directory.map((c) => [c.id, c]));
  const owned = [...owner.keys()].map((id) => dir.get(id)).filter(Boolean);
  // the directory already carries each campaign's last row; the slower status look-up is only for accounts Meta did not answer for
  const recent = owned.filter((c) => c.seenAt && Date.now() - new Date(c.seenAt).getTime() < 36 * 3600_000);
  const [orderRows, live] = await Promise.all([timed('orders', loadOrders(null, win.from, win.to)), timed('live', liveCampaigns())]);
  const state = await timed('state', loadLatestState(recent.filter((c) => !c.status && !live.known.has(c.accountId))));
  const probed = world.directory.filter((c) => (c.lastDate || '') >= win.from); // every campaign with data, so spend that belongs to no product is counted too
  const adRows = await timed('adDays', loadAdDays(probed, win.from, win.to));
  const orders = attach(foldOrders(orderRows, ix.keyOfId), shipments);
  logger.info('[productAnalytics] overview loaded', { campaigns: owned.length, probed: probed.length, adRows: adRows.length, orderRows: orderRows.length, ms: Date.now() - started, laps });
  const group = (list, keyFn) => { const m = new Map(); for (const x of list) { const k = keyFn(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; };
  const ordersBy = group(orders, (o) => o.key), adsBy = group(adRows, (r) => owner.get(r.campaignId));
  const activeBy = new Map();
  const freshIds = new Set(recent.map((c) => c.id));
  for (const c of owned) if (campaignState({ id: c.id, accountId: c.accountId, live, syncedStatus: c.status || state.get(c.id)?.campaign_status || null, syncedFresh: freshIds.has(c.id) }).active) activeBy.set(owner.get(c.id), (activeBy.get(owner.get(c.id)) || 0) + 1);

  const rows = [];
  for (const key of new Set([...ordersBy.keys(), ...adsBy.keys()])) {
    const p = ix.byKey.get(key);
    if (!p) continue;
    const list = ordersBy.get(key) || [], ads = sumAds(adsBy.get(key) || []);
    const f = funnelOf(list), pr = profitOf({ orders: list, spend: ads.spend, costs: withManual(costsFor(p, saved)) });
    const ceiling = Number(p.targetCpa) || 150, cpa = list.length && ads.spend > 0 ? ads.spend / list.length : null; // no ad money on the product = no cost per order to show, not 0
    const health = pr.state !== 'INCOMPLETE' ? (pr.net > 0 ? 'good' : 'bad') : cpa !== null && ads.spend > 0 ? (cpa <= ceiling ? 'ok' : 'review') : ads.spend > 0 ? 'review' : 'idle';
    rows.push({ key, id: p.id, name: p.name, image: p.image, activeCampaigns: live.known.size ? activeBy.get(key) || 0 : null, spend: r2(ads.spend), orders: list.length, cpa: cpa === null ? null : r2(cpa), confirmed: f.confirmed, delivered: f.delivered, cancelRate: f.cancelRate, returnRate: f.returnRate, deliveryRate: f.deliveryRate, cpaDelivered: f.delivered > 0 && ads.spend > 0 ? r2(ads.spend / f.delivered) : null, revenue: r2(list.reduce((s, o) => s + o.value, 0)), profit: pr.net, margin: pr.margin, profitState: pr.state, health });
  }
  rows.sort((a, b) => b.spend - a.spend || b.orders - a.orders);
  // ad money that is in no row of the table: campaigns tied to no product
  const totalSpend = r2(adRows.reduce((s, r) => s + r.spend, 0));
  const lost = new Map();
  for (const r of adRows) if (!ix.byKey.has(owner.get(r.campaignId))) lost.set(r.campaignId, (lost.get(r.campaignId) || 0) + r.spend);
  const nameOf = new Map(world.directory.map((c) => [c.id, c.name]));
  const unlinked = { spend: r2([...lost.values()].reduce((s, v) => s + v, 0)), campaigns: [...lost.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([cid, spend]) => ({ name: nameOf.get(cid) || cid, spend: r2(spend) })) };
  return { window: win, rows, totalSpend, unlinked, activeKnown: live.known.size > 0, sync: await syncInfo(shipments) };
}

// ---------------------------------------------------------------- shipment import
export const IMPORT_MAX_ROWS = 20000;
/**
 * rows: [{ order, phone, status, reason, date, collected, shipFee, returnFee, courier, tracking }] (the page already mapped the columns).
 * Matched by Easy Orders order id / short number, else by phone when that phone has exactly one order. Only order ids are kept — never phones or names.
 */
export async function importShipments(rows, { store, dryRun = false }) {
  if (!Array.isArray(rows) || !rows.length) throw fail('الملف فاضي.');
  if (rows.length > IMPORT_MAX_ROWS) throw fail(`أقصى عدد ${IMPORT_MAX_ROWS} صف في المرة.`);
  const clean = (v) => String(v ?? '').trim();
  const num = (v) => { const n = Number(String(v ?? '').replace(/[^\d.-]/g, '')); return clean(v) !== '' && Number.isFinite(n) ? n : null; };
  const since = addDaysISO(todayISO(), -150);
  const known = await prisma.easyOrdersOrder.findMany({ where: { date: { gte: since } }, select: { order_id: true, short_id: true, customer_phone: true, date: true } });
  const byId = new Map(), byShort = new Map(), byPhone = new Map();
  for (const o of known) {
    byId.set(o.order_id, o.order_id);
    if (o.short_id) { if (!byShort.has(String(o.short_id))) byShort.set(String(o.short_id), new Set()); byShort.get(String(o.short_id)).add(o.order_id); }
    const ph = normalizeEgyptianPhone(o.customer_phone);
    if (ph) { if (!byPhone.has(ph)) byPhone.set(ph, new Set()); byPhone.get(ph).add(o.order_id); }
  }
  const events = {};
  const report = { rows: rows.length, matched: 0, unmatched: 0, ambiguous: 0, unknownStatus: 0, unknownSamples: [], delivered: 0, notDelivered: 0, warning: null };
  const only = (set) => (set && set.size === 1 ? [...set][0] : null);
  for (const r of rows) {
    const ref = clean(r.order).replace(/^#/, ''), phone = normalizeEgyptianPhone(r.phone);
    const hit = byId.get(ref) || only(byShort.get(ref)) || only(byPhone.get(phone));
    if (!hit) { if ((byShort.get(ref)?.size || 0) > 1 || (byPhone.get(phone)?.size || 0) > 1) report.ambiguous += 1; else report.unmatched += 1; continue; }
    const raw = clean(r.status).slice(0, 80);
    let status = normalizeShipmentStatus(raw);
    if (status === 'RETURNED' && /customer.?return|استرجاع من العميل/i.test(clean(r.type))) status = 'RETURNED_AFTER_DELIVERY'; // collected back from a customer who had received it
    if (['RETURNED', 'REJECTED', 'CANCELLED', 'FAILED_ATTEMPT'].includes(status)) report.notDelivered += 1;
    else if (status === 'DELIVERED') report.delivered += 1;
    if (status === 'UNKNOWN') { report.unknownStatus += 1; if (report.unknownSamples.length < 8 && raw && !report.unknownSamples.includes(raw)) report.unknownSamples.push(raw); }
    const d = clean(r.date);
    const iso = ISO.test(d.slice(0, 10)) ? d.slice(0, 10) : (() => { const m = d.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null; })();
    (events[hit] ||= []).push({ status, raw, date: iso, reason: clean(r.reason).slice(0, 120) || null, collected: num(r.collected), shipFee: num(r.shipFee), returnFee: num(r.returnFee), courier: clean(r.courier).slice(0, 40) || null, tracking: clean(r.tracking).slice(0, 60) || null, source: 'IMPORT' });
    report.matched += 1;
  }
  if (report.delivered >= 20 && report.notDelivered === 0) report.warning = 'الملف ده فيه شحنات متسلمة بس. صدّر كمان المرتجع والملغي من شركة الشحن، وإلا نسبة الاستلام هتطلع أعلى من الحقيقة.';
  if (report.matched && !dryRun) { await store.addShipmentEvents(events); tables.markStale(); }
  return report;
}
/** The uploaded file itself: read it, guess the columns (the owner may correct them), then count (dryRun) or save. */
export async function importSheet({ fileBase64, name, mapping, dryRun = true }, { store }) {
  const sheet = await readSheet({ fileBase64, name });
  const map = { ...guessMapping(sheet.headers), ...(mapping || {}) };
  const fields = FIELDS.map((f) => ({ key: f.key, label: f.label, required: !!f.required }));
  const base = { headers: sheet.headers, mapping: map, fields, sample: sheet.rows.slice(0, 3), total: sheet.rows.length };
  const missing = [];
  if (!(map.status >= 0)) missing.push('حالة الشحنة');
  if (!(map.order >= 0) && !(map.phone >= 0)) missing.push('رقم الأوردر أو التليفون');
  if (missing.length) return { ...base, missing, report: null };
  return { ...base, missing, report: await importShipments(toRecords(sheet.rows, map), { store, dryRun }), saved: !dryRun };
}
export async function clearShipments({ store }) { await store.clearShipments(); tables.markStale(); return { cleared: true }; }
/** product-name key → the costs the owner / the system has for it (or null). Used by «تسليم وربحية الحملات». */
export async function costLookup(store) {
  const ix = await indexFor(store);
  const saved = await store.getCosts();
  return (key) => { const p = ix.byKey.get(ix.canon(key)); return p ? costsFor(p, saved) : null; };
}
export { familyOf };
