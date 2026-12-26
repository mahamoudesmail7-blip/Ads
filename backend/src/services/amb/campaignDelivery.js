// «تسليم وربحية الحملات» — the database part. READ ONLY towards Meta, Easy Orders and the orders tables.
// The only thing ever written is what the owner imports (orders export + courier export), through the injected `store` (campaignDeliveryStore.js).
//   account → its campaigns (Meta numbers) + the REAL orders that carry each campaign's id + what happened to them at the courier.
import ExcelJS from 'exceljs';
import { prisma } from '../../prisma.js';
import { cachedMetaFetch } from '../metaAssetCache.js';
import { getDecryptedToken } from '../metaAuth.js';
import { listViewAccounts } from './viewAccounts.js';
import { addDaysISO, todayISO } from './metricsEngine.js';
import { sameProductKey } from './productCampaignSet.js';
import { parseCsv } from './productAnalyticsSheet.js';
import { actionsOf } from './productAnalyticsMath.js';
import { windowOf, costLookup } from './productAnalytics.js';
import {
  ORDER_FIELDS, SHIP_FIELDS, guessColumns, detectKind, parseOrderRows, parseShipmentRows, linkShipments, outcomeOf, deliveryOf, profitOf, reasonsOf, analyse, median, div,
} from './campaignDeliveryMath.js';

const fail = (message, status = 400) => { const e = new Error(message); e.status = status; return e; };
const r2 = (n) => Math.round(n * 100) / 100;
export const IMPORT_MAX_ROWS = 120_000;
const monthOf = (day) => day.slice(0, 7);
const monthsBetween = (from, to) => { const out = []; let [y, m] = from.slice(0, 7).split('-').map(Number); const [ty, tm] = to.slice(0, 7).split('-').map(Number); while (y < ty || (y === ty && m <= tm)) { out.push(`${y}-${String(m).padStart(2, '0')}`); m += 1; if (m > 12) { m = 1; y += 1; } } return out; };

// ── reading the uploaded file (dates stay real dates: the day is taken in Cairo time) ───────────────
async function readTable({ fileBase64, name }) {
  const buf = Buffer.from(String(fileBase64 || ''), 'base64');
  if (!buf.length) throw fail('الملف فاضي.');
  let rows;
  if (/\.(csv|txt)$/i.test(name || '')) rows = parseCsv(buf.toString('utf8'));
  else {
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(buf); } catch { throw fail('مقدرتش أقرا الملف — ارفع xlsx أو csv.'); }
    rows = [];
    const plain = (v) => (v && typeof v === 'object' && !(v instanceof Date) ? (v.result ?? v.text ?? (v.richText || []).map((x) => x.text).join('')) : v);
    wb.worksheets[0]?.eachRow((row) => rows.push(row.values.slice(1).map(plain)));
  }
  rows = rows.filter((r) => r.some((c) => c !== undefined && c !== null && String(c).trim() !== ''));
  if (rows.length < 2) throw fail('الملف محتاج صف عناوين وصف بيانات على الأقل.');
  if (rows.length - 1 > IMPORT_MAX_ROWS) throw fail(`أقصى عدد ${IMPORT_MAX_ROWS} صف في الملف الواحد.`);
  return { headers: rows[0].map((h) => String(h ?? '').trim()), rows: rows.slice(1) };
}

// ── import ───────────────────────────────────────────────────────────────────────────────────────
const sameOrder = (a, b) => a.s === b.s && a.c === b.c && a.v === b.v && a.q === b.q && (b.p === null || a.p === b.p) && a.d === b.d;
const sameShip = (a, b) => a.st === b.st && a.raw === b.raw && a.dl === b.dl && a.rs === b.rs && a.cod === b.cod && a.p === b.p && a.c === b.c;
const spread = (days) => (days.length ? { from: days.reduce((m, d) => (d < m ? d : m)), to: days.reduce((m, d) => (d > m ? d : m)) } : null);
let dataStamp = 0; // bumps on every import: invalidates the in-memory results below

/** Reads the file, guesses what it is and its columns, and either only counts (dryRun) or saves. Re-importing the same file changes nothing. */
export async function importFile({ fileBase64, name, kind, mapping, dryRun = true }, { store }) {
  const sheet = await readTable({ fileBase64, name });
  const detected = detectKind(sheet.headers);
  const k = kind === 'orders' || kind === 'shipments' ? kind : detected;
  if (!k) throw fail('مقدرتش أعرف نوع الملف. اختار «ملف أوردرات Easy Orders» أو «ملف شحن» وظبط الأعمدة.');
  const fields = k === 'orders' ? ORDER_FIELDS : SHIP_FIELDS;
  const map = { ...guessColumns(sheet.headers, fields), ...(mapping || {}) };
  const base = {
    kind: k, detected, headers: sheet.headers, mapping: map, total: sheet.rows.length,
    fields: fields.map((f) => ({ key: f.key, label: f.label, required: !!f.required })),
    sample: sheet.rows.slice(0, 3).map((r) => Object.fromEntries(fields.filter((f) => Number.isInteger(map[f.key]) && f.key !== 'phone').map((f) => [f.label, String(r[map[f.key]] instanceof Date ? r[map[f.key]].toISOString().slice(0, 10) : r[map[f.key]] ?? '').slice(0, 40)]))),
  };
  const missing = fields.filter((f) => f.required && !(map[f.key] >= 0)).map((f) => f.label);
  if (missing.length) return { ...base, missing, report: null };
  const report = k === 'orders' ? await importOrders(sheet.rows, map, { store, dryRun, name }) : await importShips(sheet.rows, map, { store, dryRun, name });
  return { ...base, missing: [], report, saved: !dryRun };
}

async function importOrders(rows, map, { store, dryRun, name }) {
  const parsed = parseOrderRows(rows, map, { productKey: sameProductKey });
  const list = [...parsed.orders.values()];
  const byMonth = new Map();
  for (const o of list) { const m = monthOf(o.d); if (!byMonth.has(m)) byMonth.set(m, []); byMonth.get(m).push(o); }
  const existing = await store.getOrders([...byMonth.keys()]);
  const at = new Date().toISOString();
  let inserted = 0, updated = 0, unchanged = 0;
  const writes = [];
  for (const [month, incoming] of byMonth) {
    const chunk = existing[month] || {};
    let dirty = false;
    for (const o of incoming) {
      const old = chunk[o.i];
      if (!old) { chunk[o.i] = o; inserted += 1; dirty = true; continue; }
      if (sameOrder(old, o)) { unchanged += 1; continue; }
      const next = { ...old, ...o, p: o.p || old.p, h: old.s !== o.s ? [...(old.h || []), [todayISO(), old.s]].slice(-6) : old.h };
      if (!next.h) delete next.h;
      chunk[o.i] = next; updated += 1; dirty = true;
    }
    if (dirty) writes.push([month, chunk]);
  }
  const attributed = list.filter((o) => o.c).length;
  const report = {
    rows: rows.length, orders: list.length, inserted, updated, unchanged, duplicates: parsed.duplicates, invalid: parsed.invalid,
    withCampaignId: attributed, withoutCampaignId: list.length - attributed, window: spread(list.map((o) => o.d)),
    note: list.length - attributed > 0 ? `${list.length - attributed} أوردر من غير كود حملة رقمي — هيفضلوا «مصدر الحملة غير معروف» ومش هيتنسبوا لأي حملة.` : null,
  };
  if (!dryRun) {
    for (const [month, chunk] of writes) await store.putOrders(month, chunk);
    await store.addHistory({ at, kind: 'orders', name: String(name || '').slice(0, 80), ...report });
    dataStamp += 1; results.clear();
  }
  return report;
}

async function importShips(rows, map, { store, dryRun, name }) {
  const parsed = parseShipmentRows(rows, map);
  const list = [...parsed.ships.values()];
  const byMonth = new Map();
  for (const s of list) { const m = monthOf(s.c); if (!byMonth.has(m)) byMonth.set(m, []); byMonth.get(m).push(s); }
  const existing = await store.getShips([...byMonth.keys()]);
  const at = new Date().toISOString();
  let inserted = 0, updated = 0, unchanged = 0;
  const writes = [];
  for (const [month, incoming] of byMonth) {
    const chunk = existing[month] || {};
    let dirty = false;
    for (const s of incoming) {
      const old = chunk[s.t];
      if (!old) { chunk[s.t] = s; inserted += 1; dirty = true; continue; }
      if (sameShip(old, s)) { unchanged += 1; continue; }
      chunk[s.t] = { ...old, ...s, h: old.st !== s.st ? [...(old.h || []), [todayISO(), old.st]].slice(-6) : old.h }; if (!chunk[s.t].h) delete chunk[s.t].h;
      updated += 1; dirty = true;
    }
    if (dirty) writes.push([month, chunk]);
  }
  const tally = (st) => list.filter((s) => st.includes(s.st)).length;
  const report = {
    rows: rows.length, shipments: list.length, inserted, updated, unchanged, duplicates: parsed.duplicates, invalid: parsed.invalid, ignored: parsed.ignored,
    delivered: tally(['DELIVERED', 'PARTIAL_DELIVERED']), returned: tally(['RETURNED', 'REJECTED', 'RETURNED_AFTER_DELIVERY']), other: list.length - tally(['DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'REJECTED', 'RETURNED_AFTER_DELIVERY']),
    window: spread(list.map((s) => s.c)),
    warning: list.length >= 20 && list.every((s) => ['DELIVERED', 'PARTIAL_DELIVERED'].includes(s.st)) ? 'الملف فيه شحنات متسلمة بس — صدّر كمان المرتجع والملغي، وإلا نسبة الاستلام هتطلع 100% غلط.' : null,
  };
  if (!dryRun) {
    for (const [month, chunk] of writes) await store.putShips(month, chunk);
    await store.addHistory({ at, kind: 'shipments', name: String(name || '').slice(0, 80), ...report });
    dataStamp += 1; results.clear();
  }
  return report;
}

export const getHistory = async ({ store }) => ({ history: await store.getHistory() });

// ── reading ──────────────────────────────────────────────────────────────────────────────────────
const results = new Map(); // small in-memory cache: key → { at, value }
const CACHE_MS = 90_000;
async function cached(key, work) {
  const hit = results.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = await work();
  if (results.size > 40) results.delete(results.keys().next().value);
  results.set(key, { at: Date.now(), value });
  return value;
}

export async function listAccounts() {
  try { const v = await cachedMetaFetch('paAccounts', listViewAccounts, { ttlMs: 10 * 60_000 }); return { accounts: v.accounts.map((a) => ({ id: a.id, name: (a.name || a.id).trim(), isPrimary: !!a.isPrimary, active: a.active })) }; }
  catch { return { accounts: [] }; }
}

/** The latest synced row per campaign and day for one ad account, summed per campaign. */
async function metaCampaigns(accountId, from, to) {
  const rows = await prisma.$queryRaw`
    SELECT DISTINCT ON (campaign_id, date_start) campaign_id, campaign_name, campaign_status, date_start, spend, impressions, reach, meta_purchases, meta_revenue, landing_page_views, actions_json
    FROM "meta_performance_snapshots" WHERE ad_account_id = ${accountId} AND level = 'campaign' AND date_start >= ${from} AND date_start <= ${to}
    ORDER BY campaign_id, date_start, snapshot_at DESC`;
  const map = new Map();
  for (const r of rows) {
    let c = map.get(r.campaign_id);
    if (!c) { c = { id: r.campaign_id, name: r.campaign_name || r.campaign_id, status: null, spend: 0, impressions: 0, reach: 0, linkClicks: 0, lpv: 0, purchases: 0, purchaseValue: 0, days: new Map() }; map.set(r.campaign_id, c); }
    if (r.campaign_name) c.name = r.campaign_name;
    if (r.campaign_status) c.status = r.campaign_status;
    const a = actionsOf(r.actions_json);
    const spend = Number(r.spend) || 0;
    c.spend += spend; c.impressions += r.impressions || 0; c.reach += r.reach || 0; c.linkClicks += a.linkClicks; c.lpv += r.landing_page_views || 0; c.purchases += r.meta_purchases || 0; c.purchaseValue += Number(r.meta_revenue) || 0;
    c.days.set(r.date_start, spend);
  }
  return map;
}
const metaNumbers = (c) => ({
  spend: r2(c.spend), impressions: c.impressions, reach: c.reach, linkClicks: c.linkClicks, lpv: c.lpv, purchases: c.purchases,
  ctr: div(c.linkClicks, c.impressions, 100), cpm: div(c.spend, c.impressions, 1000), cpc: div(c.spend, c.linkClicks), frequency: div(c.impressions, c.reach), cr: div(c.purchases, c.lpv, 100), costPerPurchase: div(c.spend, c.purchases),
});

/** Orders created in the window + the shipments they could belong to, linked. Cached per data version and window. */
async function ordersWindow({ from, to, store }) {
  const key = `ow:${dataStamp}:${await store.version()}:${from}:${to}`;
  return cached(key, async () => {
    const om = await store.getOrders(monthsBetween(from, to));
    const orders = Object.values(om).flatMap((c) => Object.values(c)).filter((o) => o.d >= from && o.d <= to);
    const sm = await store.getShips(monthsBetween(addDaysISO(from, -2), addDaysISO(to, 35)));
    const ships = Object.values(sm).flatMap((c) => Object.values(c));
    const link = linkShipments(orders, ships);
    const SUCCESS = new Set(['DELIVERED', 'PARTIAL_DELIVERED']);
    const successOnly = ships.length >= 20 && ships.every((x) => SUCCESS.has(x.st)); // a courier export without a single return / failure
    return { orders, ships: ships.length, link, successOnly, shipWindow: ships.length ? { from: ships.reduce((m, s) => (s.c < m ? s.c : m), '9'), to: ships.reduce((m, s) => (s.c > m ? s.c : m), '0') } : null };
  });
}

const STATUS_AR = { ACTIVE: 'شغالة', PAUSED: 'واقفة', CAMPAIGN_PAUSED: 'واقفة', ADSET_PAUSED: 'واقفة', ARCHIVED: 'مؤرشفة', DELETED: 'محذوفة', WITH_ISSUES: 'فيها مشكلة', IN_PROCESS: 'قيد المراجعة', PENDING_REVIEW: 'قيد المراجعة' };

function rowOf(c, mine, ctx) {
  const rows = mine.map((o) => ({ order: o, out: outcomeOf(o, ctx.link.get(o.i)) }));
  const delivery = deliveryOf(rows, { successOnly: ctx.successOnly });
  const meta = metaNumbers(c);
  const costOf = ctx.costOf;
  const profit = profitOf({ rows, spend: c.spend, costOf });
  const cpa = div(c.spend, delivery.recorded);
  const costPerDelivered = delivery.delivered > 0 && delivery.coverage !== null && delivery.coverage >= 0.8 ? div(c.spend, delivery.delivered) : null;
  return {
    id: c.id, name: c.name, status: c.status, statusAr: STATUS_AR[c.status] || (c.status ? c.status : '—'), meta,
    delivery: { ...delivery, cpa, costPerDelivered, orderCr: div(delivery.recorded, c.lpv, 100) }, profit,
    rows,
  };
}

/** The table: every campaign of the account that spent or got an order in the window. */
export async function accountCampaigns({ accountId, preset, from, to, store, costStore }) {
  if (!/^act_\d{5,30}$/.test(String(accountId || ''))) throw fail('اختار حساب إعلاني.');
  const win = windowOf({ preset, from, to });
  const key = `ac:${dataStamp}:${await store.version()}:${accountId}:${win.from}:${win.to}`;
  return cached(key, async () => {
    const [meta, ow, costOf] = await Promise.all([metaCampaigns(accountId, win.from, win.to), ordersWindow({ from: win.from, to: win.to, store }), costLookup(costStore)]);
    const byCampaign = new Map();
    for (const o of ow.orders) if (o.c) { if (!byCampaign.has(o.c)) byCampaign.set(o.c, []); byCampaign.get(o.c).push(o); }
    const ctx = { link: ow.link, costOf, successOnly: ow.successOnly };
    const withId = ow.orders.filter((o) => o.c).length;
    const inAccount = [...meta.keys()].reduce((s, id) => s + (byCampaign.get(id)?.length || 0), 0);
    const attribution = { orders: ow.orders.length, withCampaignId: withId, inThisAccount: inAccount, unknown: ow.orders.length - withId, unknownShare: ow.orders.length ? r2((ow.orders.length - withId) / ow.orders.length) : 0, coverage: ow.orders.length ? r2(withId / ow.orders.length) : null };
    const campaigns = [];
    for (const c of meta.values()) {
      const mine = byCampaign.get(c.id) || [];
      if (!(c.spend > 0) && !mine.length) continue;
      campaigns.push(rowOf(c, mine, ctx));
    }
    const qualified = campaigns.filter((c) => c.delivery.recorded >= 5);
    const ref = { medianCpa: median(qualified.map((c) => c.delivery.cpa)), medianCtr: median(campaigns.filter((c) => c.meta.impressions > 5000).map((c) => c.meta.ctr)) };
    const out = campaigns.map(({ rows, ...c }) => {
      const a = analyse({ ...c, attribution }, ref);
      return { ...c, analysis: { verdict: a.verdict, title: a.title, confidence: a.confidence } };
    });
    const totals = totalsOf(campaigns, ow.successOnly);
    const shipCoverage = ow.orders.length ? r2(ow.orders.filter((o) => ow.link.has(o.i)).length / ow.orders.length) : null;
    return {
      window: { from: win.from, to: win.to, days: win.days, preset: win.preset }, accountId, campaigns: out, totals, attribution, ref,
      data: { orders: ow.orders.length, shipments: ow.ships, successOnly: ow.successOnly, shipWindow: ow.shipWindow, shipCoverage, hasOrders: ow.orders.length > 0 },
    };
  });
}
function totalsOf(campaigns, successOnly) {
  const all = campaigns.flatMap((c) => c.rows);
  const spend = campaigns.reduce((s, c) => s + c.meta.spend, 0);
  const d = deliveryOf(all, { successOnly });
  return { campaigns: campaigns.length, spend: r2(spend), purchases: campaigns.reduce((s, c) => s + c.meta.purchases, 0), delivery: { ...d, cpa: div(spend, d.recorded) } };
}

/** One campaign in depth: numbers, day by day, reasons, profit lines and the smart analysis. */
export async function campaignDetail({ accountId, campaignId, preset, from, to, store, costStore }) {
  if (!/^\d{5,30}$/.test(String(campaignId || ''))) throw fail('حملة غير معروفة.', 404);
  const win = windowOf({ preset, from, to });
  const [meta, ow, costOf, list] = await Promise.all([metaCampaigns(accountId, win.from, win.to), ordersWindow({ from: win.from, to: win.to, store }), costLookup(costStore), accountCampaigns({ accountId, preset, from, to, store, costStore })]);
  const c = meta.get(String(campaignId));
  if (!c) throw fail('الحملة دي مالهاش بيانات في الفترة دي.', 404);
  const mine = ow.orders.filter((o) => o.c === String(campaignId));
  const row = rowOf(c, mine, { link: ow.link, costOf, successOnly: ow.successOnly });
  const { rows } = row;
  delete row.rows;
  const days = [];
  for (let d = win.from; d <= win.to; d = addDaysISO(d, 1)) days.push({ date: d, spend: r2(c.days.get(d) || 0), orders: mine.filter((o) => o.d === d).length });
  return {
    window: { from: win.from, to: win.to }, campaign: row, days, reasons: reasonsOf(rows),
    funnel: [['أوردرات مسجلة', row.delivery.recorded], ['مؤكدة', row.delivery.confirmed], ['اتشحنت', row.delivery.shipped], ['اتسلّمت', row.delivery.delivered], ['مرتجعة', row.delivery.returned], ['ملغية', row.delivery.cancelled], ['لسه معلّقة', row.delivery.pending]].map(([label, value]) => ({ label, value })),
    analysis: analyse({ ...row, attribution: list.attribution }, list.ref),
  };
}
