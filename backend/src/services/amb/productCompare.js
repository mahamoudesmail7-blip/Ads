// «نظرة سريعة» → "قارن المنتج بين الحسابات": the owner searches ONE product (by product name OR by campaign name, like Ads Manager's search box) and sees, for EVERY
// ad account it runs in, the same numbers side by side — spend, purchases, cost per purchase, CPM, CTR, conversion rate, frequency, ROAS (+ estimated profit when the
// product's economics are known) — and a plain "which account is better, and why" verdict. READ ONLY, from our synced campaign snapshots (no Meta call, so no quota).
// Which campaigns belong to the product: exactly the rules of «كسبان ولا خسران؟» (productProfit.js / productCampaignSet.js) — links first, then the same name family.
//
// HONESTY RULES
//   • CPM = spend / impressions × 1000, CTR = clicks / impressions, CR = purchases / landing-page views (clicks when Meta sent no landing-page views), all recomputed from SUMS
//     of the period — never an average of daily percentages.
//   • Frequency of a period = impressions / the sum of the daily reaches (an impression-weighted DAILY frequency; the true period frequency needs the period's unique reach, which a
//     day-by-day sync cannot give). Labelled "متوسط يومي" in the UI.
//   • The verdict ranks accounts by cost per purchase (the only number that already contains everything else); an account is only judged when it has at least MIN_ORDERS purchases,
//     otherwise it is marked "عينة صغيرة" and never wins.
import { prisma } from '../../prisma.js';
import { todayISO, resolveWindow } from './metricsEngine.js';
import { selectCampaigns, groupFamilies, sameProductKey, storePageKeys } from './productCampaignSet.js';
import { loadDirectory, loadLinks, loadStorePages, listProfitProducts, buildEconomics } from './productProfit.js';
import { listViewAccounts } from './viewAccounts.js';
import { cachedMetaFetch } from '../metaAssetCache.js';

export const COMPARE_PERIODS = ['last3', 'last7', 'last30', 'month', 'all'];
export const MIN_ORDERS = 5; // fewer purchases than this is noise, not a result
const r2 = (n) => Math.round(n * 100) / 100;
const num = (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? 0 : Number(v));
const KNOWN_NAMES = new Map(); // id -> the last real name Meta gave (a throttled Meta call must not turn "Hady" into an act_ number)
const monthOk = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));

/** Search text → comparable form: lower case, no tashkeel, alef / yaa / taa-marbuta unified, and ONLY letters + digits (so "Luma Force", "luma-force", " Luma-Forc" all meet). Pure. */
export function normSearch(t) {
  return String(t || '').toLowerCase().replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[^\p{L}\p{N}]+/gu, '');
}

/** The window of a period (+ the month for 'month'). 'all' = everything the snapshots hold. Pure given today. */
export function compareWindow(period, month, today = todayISO()) {
  if (period === 'all') return { from: '2025-01-01', to: today, label: 'كل الفترة' };
  if (period === 'month') {
    const m = monthOk(month) ? month : today.slice(0, 7);
    const [y, mo] = m.split('-').map(Number);
    const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
    return { from: `${m}-01`, to: last < today ? last : today, label: 'الشهر المعروض', month: m };
  }
  const w = resolveWindow(period);
  return { from: w.from, to: w.to, label: w.label };
}

/** Per-account derived numbers from raw sums. Pure. */
export function deriveMetrics(s, crBasis) {
  const spend = num(s.spend), orders = num(s.orders), imps = num(s.impressions), clicks = num(s.clicks), reach = num(s.reach), lpv = num(s.lpv), revenue = num(s.revenue);
  const base = crBasis === 'LPV' ? lpv : clicks;
  return {
    spend: r2(spend), orders, impressions: imps, clicks, lpv, revenue: r2(revenue),
    cpa: orders > 0 ? r2(spend / orders) : null,
    cpm: imps > 0 ? r2((spend / imps) * 1000) : null,
    ctr: imps > 0 ? r2((clicks / imps) * 100) : null,
    cr: base > 0 ? r2((orders / base) * 100) : null,
    frequency: reach > 0 ? r2(imps / reach) : null,
    roas: spend > 0 && revenue > 0 ? r2(revenue / spend) : null,
  };
}

const egp = (n) => `${Math.round(n).toLocaleString('en-US')} ج`;

/**
 * Pure: the "which account is better" verdict. accounts = rows with the derived metrics + { id, name }.
 * Ranking = cost per purchase (lowest first) among accounts with >= MIN_ORDERS purchases; the rest are listed after, flagged.
 * @returns {{ status: 'OK'|'SINGLE'|'NOT_ENOUGH'|'NONE', winnerId?, winnerName?, headline, reasons: string[], driver?: string, ranking: object[], cautions: string[] }}
 */
export function buildVerdict(accounts, economics) {
  const active = accounts.filter((a) => a.spend > 0 || a.orders > 0);
  if (active.length === 0) return { status: 'NONE', headline: 'مفيش صرف ولا أوردرات للمنتج ده في الفترة دي.', reasons: [], ranking: [], cautions: [] };
  const eligible = active.filter((a) => a.orders >= MIN_ORDERS && a.cpa !== null).sort((x, y) => x.cpa - y.cpa || y.orders - x.orders);
  const small = active.filter((a) => !eligible.includes(a)).sort((x, y) => y.spend - x.spend);
  const ranking = [...eligible.map((a, i) => ({ id: a.id, name: a.name, rank: i + 1, judged: true })), ...small.map((a) => ({ id: a.id, name: a.name, rank: null, judged: false }))];
  const cautions = small.map((a) => `${a.name}: ${a.orders} ${a.orders === 1 ? 'أوردر' : 'أوردرات'} بس (صرف ${egp(a.spend)}) — عينة صغيرة، مش بنحكم بيها.`);
  if (active.length === 1) return { status: 'SINGLE', headline: `المنتج شغال على حساب واحد بس (${active[0].name}) — مفيش مقارنة.`, reasons: [], ranking, cautions: [] };
  if (eligible.length === 0) return { status: 'NOT_ENOUGH', headline: `لسه مفيش حساب وصل لـ ${MIN_ORDERS} أوردرات — الأرقام قليلة ومينفعش نحكم.`, reasons: [], ranking, cautions };
  const w = eligible[0];
  if (eligible.length === 1) {
    const reasons = [`الحساب الوحيد اللي وصل لـ ${MIN_ORDERS} أوردرات أو أكتر: ${w.orders} أوردر بكوست ${egp(w.cpa)}.`];
    return { status: 'OK', winnerId: w.id, winnerName: w.name, headline: `${w.name} هو الأفضل لحد دلوقتي`, reasons, ranking, cautions };
  }
  const o = eligible[1]; // the runner-up is the one the owner would otherwise pick
  const reasons = [];
  const ratio = (a, b) => (a > 0 && b > 0 ? Math.log(a / b) : 0);
  if (w.cpa >= o.cpa * 0.95) reasons.push(`الكوست متقارب جدًا بين ${w.name} و${o.name} (${egp(w.cpa)} مقابل ${egp(o.cpa)}) — الترتيب بيعتمد على باقي الأرقام.`);
  else reasons.push(`الكوست أرخص: ${egp(w.cpa)} مقابل ${egp(o.cpa)} في ${o.name} (أرخص بـ ${Math.round((1 - w.cpa / o.cpa) * 100)}%).`);
  const effects = [];
  if (w.cpm !== null && o.cpm !== null && w.cpm < o.cpm * 0.9) { reasons.push(`الـ CPM أرخص: ${egp(w.cpm)} مقابل ${egp(o.cpm)} — الإعلان بيوصل لناس بسعر أقل.`); effects.push(['CPM (سعر الظهور)', ratio(o.cpm, w.cpm)]); }
  if (w.ctr !== null && o.ctr !== null && w.ctr > o.ctr * 1.1) { reasons.push(`الـ CTR أعلى: ${w.ctr}% مقابل ${o.ctr}% — الناس بتضغط أكتر.`); effects.push(['CTR (الضغط على الإعلان)', ratio(w.ctr, o.ctr)]); }
  if (w.cr !== null && o.cr !== null && w.cr > o.cr * 1.1) { reasons.push(`نسبة التحويل أعلى: ${w.cr}% مقابل ${o.cr}% — اللي بيدخل بيشتري أكتر.`); effects.push(['نسبة التحويل (CR)', ratio(w.cr, o.cr)]); }
  if (w.frequency !== null && o.frequency !== null && w.frequency < o.frequency * 0.85) reasons.push(`التكرار أقل: ${w.frequency} مقابل ${o.frequency} — الجمهور لسه مش مستهلك.`);
  if (w.roas !== null && o.roas !== null && w.roas > o.roas * 1.1) reasons.push(`العائد على الصرف (ROAS) أعلى: ${w.roas} مقابل ${o.roas}.`);
  if (w.orders > o.orders && w.spend < o.spend) reasons.push(`جاب أوردرات أكتر (${w.orders} مقابل ${o.orders}) بصرف أقل.`);
  const big = eligible.find((a) => a !== w && a.orders >= w.orders * 2.5);
  if (big) cautions.push(`${w.name} أوردراته أقل بكتير (${w.orders} مقابل ${big.orders} في ${big.name}) — الفرق ممكن يكون صدفة.`);
  const weak = [];
  if (w.cpm !== null && o.cpm !== null && w.cpm > o.cpm * 1.1) weak.push(`CPM أغلى (${egp(w.cpm)} مقابل ${egp(o.cpm)})`);
  if (w.ctr !== null && o.ctr !== null && w.ctr < o.ctr * 0.9) weak.push(`CTR أقل (${w.ctr}% مقابل ${o.ctr}%)`);
  if (w.cr !== null && o.cr !== null && w.cr < o.cr * 0.9) weak.push(`نسبة التحويل أقل (${w.cr}% مقابل ${o.cr}%)`);
  if (w.frequency !== null && o.frequency !== null && w.frequency > o.frequency * 1.15) weak.push(`التكرار أعلى (${w.frequency} مقابل ${o.frequency})`);
  if (weak.length) cautions.push(`نقطة ضعف ${w.name} قدام ${o.name}: ${weak.join('، ')}.`);
  effects.sort((x, y) => y[1] - x[1]);
  const driver = effects.length && effects[0][1] > 0.1 ? effects[0][0] : null;
  if (reasons.length === 0) reasons.push('الفرق بين الحسابات صغير — الأرقام قريبة من بعض.');
  const lossy = eligible.filter((a) => (economics?.available ? a.profit < 0 : a.roas !== null && a.roas < 1)).map((a) => a.name);
  if (lossy.length) cautions.push(economics?.available ? `بيخسّر بعد التكاليف: ${lossy.join('، ')}.` : `الإيراد أقل من الصرف (ROAS أقل من 1) في: ${lossy.join('، ')}.`);
  return { status: 'OK', winnerId: w.id, winnerName: w.name, headline: `${w.name} هو الأفضل`, reasons, driver, ranking, cautions };
}

/** Light search: products (catalog + linked) and campaign-name families whose name contains the text. */
export async function searchCompare(q, { force = false } = {}) {
  const needle = normSearch(q);
  if (needle.length < 2) return { items: [] };
  const [products, directory] = await Promise.all([listProfitProducts(), loadDirectory({ force })]);
  const links = await loadLinks(directory);
  const fams = await cachedMetaFetch('cmpFamilies', async () => [...groupFamilies([...directory.values()]).values()].map((f) => ({
    key: f.key, name: f.label, norm: normSearch(f.label), campaigns: f.campaigns.length, accounts: f.accounts.size,
    products: [...new Set(f.campaigns.map((c) => links.get(c.id)?.productName).filter(Boolean))],
  })), { ttlMs: 5 * 60_000, force });
  const items = [];
  const seen = new Set();
  const hits = [...directory.values()].filter((c) => normSearch(c.name).includes(needle));
  if (hits.length) { const nAcc = new Set(hits.map((c) => c.accountId)).size; items.push({ type: 'text', id: String(q).trim(), name: `كل الحملات اللي اسمها فيه «${String(q).trim()}»`, sub: `زي بحث Ads Manager · ${hits.length} حملة في ${nAcc} ${nAcc === 1 ? 'حساب' : 'حسابات'}` }); }
  for (const p of products) {
    if (!normSearch(p.name).includes(needle)) continue;
    seen.add(sameProductKey(p.name));
    items.push({ type: 'product', id: p.productId, name: p.name, sub: p.campaigns ? `${p.campaigns} حملة مربوطة` : 'منتج' });
  }
  for (const f of fams) {
    const hit = f.norm.includes(needle) || f.products.some((n) => normSearch(n).includes(needle));
    if (!hit || seen.has(sameProductKey(f.name))) continue;
    items.push({ type: 'family', id: f.key, name: f.name, sub: `اسم حملات · ${f.campaigns} حملة في ${f.accounts} ${f.accounts === 1 ? 'حساب' : 'حسابات'}` });
  }
  const rest = items.slice(hits.length ? 1 : 0).sort((a, b) => (a.type === 'product' ? 0 : 1) - (b.type === 'product' ? 0 : 1));
  const fam = rest.filter((i) => i.type === 'family').slice(0, 5); // the many spelling variants of one name would only crowd the list
  return { items: [...items.slice(0, hits.length ? 1 : 0), ...rest.filter((i) => i.type === 'product').slice(0, 6), ...fam] };
}

/** One latest row per campaign and day, summed per campaign. */
function loadCampaignSums(ids, from, to) {
  if (!ids.length) return Promise.resolve([]);
  return prisma.$queryRaw`
    SELECT campaign_id,
      COALESCE(SUM(spend), 0)::float AS spend, COALESCE(SUM(impressions), 0)::float AS impressions, COALESCE(SUM(clicks), 0)::float AS clicks,
      COALESCE(SUM(reach), 0)::float AS reach, COALESCE(SUM(landing_page_views), 0)::float AS lpv, COALESCE(SUM(meta_purchases), 0)::float AS orders,
      COALESCE(SUM(meta_revenue), 0)::float AS revenue
    FROM (
      SELECT DISTINCT ON (campaign_id, date_start) campaign_id, date_start, spend, impressions, clicks, reach, landing_page_views, meta_purchases, meta_revenue
      FROM "meta_performance_snapshots"
      WHERE level = 'campaign' AND campaign_id = ANY(${ids}) AND date_start >= ${from} AND date_start <= ${to}
      ORDER BY campaign_id, date_start, snapshot_at DESC
    ) t
    GROUP BY campaign_id`;
}

/** @param {{ productId?: number|string, family?: string, period?: string, month?: string }} p */
export async function getProductCompare({ productId, family = null, text = null, period = 'last7', month = null, deps = {} }) {
  if (!COMPARE_PERIODS.includes(period)) { const e = new Error('الفترة غير صحيحة.'); e.status = 400; throw e; }
  const needle = text ? normSearch(text) : '';
  if (text && needle.length < 2) { const e = new Error('اكتب حرفين على الأقل.'); e.status = 400; throw e; }
  const pid = family || text ? null : Number(productId);
  if (!family && !text && (!Number.isInteger(pid) || pid <= 0)) { const e = new Error('لازم تختار منتج.'); e.status = 400; throw e; }
  const product = family || text ? null : await prisma.product.findUnique({ where: { id: pid }, select: { id: true, product_name: true } });
  if (!family && !text && !product) { const e = new Error('المنتج غير موجود.'); e.status = 404; throw e; }
  const ownKey = product ? sameProductKey(product.product_name) : null;

  const [directory, viewAccounts] = await Promise.all([loadDirectory({}), cachedMetaFetch('prodAccounts', listViewAccounts, { ttlMs: 5 * 60_000 })]);
  const links = await loadLinks(directory);
  for (const a of viewAccounts.accounts) if (a.name && a.name !== a.id) KNOWN_NAMES.set(a.id, a.name.trim());
  const nameOf = (id) => KNOWN_NAMES.get(id) || `حساب …${String(id).replace(/^act_/, '').slice(-4)}`;
  let pageKeys = new Set();
  if (ownKey) { try { pageKeys = storePageKeys(await loadStorePages({}), ownKey); } catch { /* the links and names still answer */ } }
  const sel = text
    ? { campaigns: [...directory.values()].filter((c) => normSearch(c.name).includes(needle)).map((c) => ({ ...c, via: 'NAME' })), families: [] }
    : selectCampaigns({ directory: [...directory.values()], links, ownKey, familyKey: family, pageKeys });
  if (text && !sel.campaigns.length) { const e = new Error('مفيش حملات بالاسم ده.'); e.status = 404; throw e; }
  if (family && !sel.families.some((f) => f.key === family)) { const e = new Error('مفيش حملات بالاسم ده.'); e.status = 404; throw e; }

  const win = compareWindow(period, month);
  const sums = new Map((await (deps.loadSums || loadCampaignSums)(sel.campaigns.map((c) => c.id), win.from, win.to)).map((r) => [r.campaign_id, r]));
  const byAcc = new Map();
  for (const c of sel.campaigns) {
    const s = sums.get(c.id);
    const a = byAcc.get(c.accountId) || { id: c.accountId, name: nameOf(c.accountId), campaigns: 0, ran: 0, raw: { spend: 0, orders: 0, impressions: 0, clicks: 0, reach: 0, lpv: 0, revenue: 0 } };
    a.campaigns += 1;
    if (s && (num(s.spend) > 0 || num(s.orders) > 0)) { a.ran += 1; for (const k of Object.keys(a.raw)) a.raw[k] += num(s[k]); }
    byAcc.set(c.accountId, a);
  }
  const list = [...byAcc.values()].filter((a) => a.ran > 0);
  // one conversion-rate basis for the whole comparison, so the accounts stay comparable: landing-page views when every account has them, else clicks
  const crBasis = list.length && list.every((a) => a.raw.lpv > 0) ? 'LPV' : 'CLICKS';
  const total = { spend: 0, orders: 0, impressions: 0, clicks: 0, reach: 0, lpv: 0, revenue: 0 };
  for (const a of list) for (const k of Object.keys(total)) total[k] += a.raw[k];

  const ECON = { product_id: true, product_cost: true, pricing_multiplier: true, suggested_selling_price: true, actual_selling_price: true, packaging_cost: true, shipping_cost: true, other_cost: true, rto_cost: true, confirmation_rate: true, delivery_rate: true };
  let economics = { available: false, reason: family || text ? 'ده اسم حملات مش منتج مسجّل.' : 'المنتج ده مالوش بيانات اقتصادية (سعر وتكلفة) في السيستم.' };
  if (ownKey) {
    const ids = [...new Set([pid, ...[...links.values()].filter((l) => l.productKey === ownKey).map((l) => l.productId)])];
    const rows = await prisma.ambProduct.findMany({ where: { product_id: { in: ids } }, select: ECON });
    rows.sort((a, b) => (a.product_id === pid ? -1 : b.product_id === pid ? 1 : a.product_id - b.product_id));
    economics = buildEconomics(rows.find((r) => buildEconomics(r).available) || rows[0] || null);
  }
  const withProfit = (m) => ({ ...m, profit: economics.available ? r2(m.orders * economics.contributionPerOrder - m.spend) : null });
  const accounts = list.map((a) => ({ id: a.id, name: a.name, campaigns: a.ran, ...withProfit(deriveMetrics(a.raw, crBasis)) }))
    .sort((x, y) => y.orders - x.orders || y.spend - x.spend);
  const totals = { ...withProfit(deriveMetrics(total, crBasis)), campaigns: list.reduce((t, a) => t + a.ran, 0) };
  return {
    kind: text ? 'text' : family ? 'family' : 'product', name: text ? `حملات «${String(text).trim()}»` : product ? product.product_name : sel.families.find((f) => f.key === family).label,
    period, window: win, crBasis, accounts, totals, economics: { available: economics.available, reason: economics.reason || null },
    verdict: buildVerdict(accounts, economics),
    note: 'الأرقام من آخر مزامنة (كل 15 دقيقة). التكرار = متوسط يومي. CR = مشتريات ÷ ' + (crBasis === 'LPV' ? 'زيارات صفحة الهبوط' : 'الضغطات') + '.',
  };
}
