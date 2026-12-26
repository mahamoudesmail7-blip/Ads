// «تسليم وربحية الحملات» — the pure part (no database, no network): reading the two kinds of files, linking an order to its shipment,
// per-campaign delivery numbers with explicit denominators, profit, and the rule-based «تحليل ذكي للحملة».
//
// Attribution rule (never relaxed): an order belongs to a campaign ONLY when the order itself carries that campaign's numeric Meta id
// (Easy Orders export column «Utm Campaign»). Never by product name, similar names, account or dates. No id = «مصدر الحملة غير معروف».
// Nothing here is invented: a number that cannot be computed from real data is null, and the caller shows «—» / «بيانات غير مكتملة».
import { createHash } from 'node:crypto';
import { normalizeShipmentStatus } from './productAnalyticsMath.js';

const r2 = (n) => Math.round(n * 100) / 100;
export const div = (a, b, k = 1) => (b > 0 ? r2((a / b) * k) : null);
export const MIN_RESULTS = 5;        // fewer shipments with a result than this = «عينة صغيرة», no rate is shown
export const MIN_COVERAGE = 0.8;     // cost per delivered order is only honest when at least this share of the orders has a shipment record
export const LINK_WINDOW_DAYS = 30;  // an order's shipment is created at most this many days after the order

// ── columns ──────────────────────────────────────────────────────────────────────────────────────
const fold = (s) => String(s ?? '').trim().toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ');
export const ORDER_FIELDS = [
  { key: 'id', label: 'رقم الأوردر', required: true, names: ['order id', 'رقم الاوردر', 'رقم الطلب', 'كود الاوردر', 'id'] },
  { key: 'campaign', label: 'كود الحملة (Utm Campaign)', required: true, names: ['utm campaign', 'campaign id', 'campaign', 'رقم الحمله', 'كود الحمله', 'الحمله'] },
  { key: 'createdAt', label: 'تاريخ الأوردر', required: true, names: ['createdat', 'created at', 'order date', 'تاريخ الاوردر', 'تاريخ الطلب', 'تاريخ الانشاء', 'التاريخ'] },
  { key: 'status', label: 'حالة الأوردر', names: ['status', 'order status', 'حاله الاوردر', 'حاله الطلب', 'الحاله'] },
  { key: 'phone', label: 'تليفون العميل (للربط مع الشحن فقط)', names: ['phone', 'mobile', 'تليفون', 'موبايل', 'رقم العميل', 'هاتف'] },
  { key: 'total', label: 'إجمالي الأوردر', names: ['total cost', 'total', 'الاجمالي', 'اجمالي الاوردر', 'اجمالي'] },
  { key: 'product', label: 'اسم المنتج', names: ['product name', 'product', 'اسم المنتج', 'المنتج'] },
  { key: 'quantity', label: 'الكمية', names: ['quantity', 'qty', 'الكميه'] },
  { key: 'source', label: 'مصدر الزيارة (Utm Source)', names: ['utm source', 'source', 'المصدر'] },
];
export const SHIP_FIELDS = [
  { key: 'tracking', label: 'رقم التتبع', required: true, names: ['tracking number', 'tracking', 'awb', 'waybill', 'رقم التتبع', 'بوليصه', 'رقم الشحنه'] },
  { key: 'phone', label: 'تليفون العميل (للربط مع الأوردر فقط)', required: true, names: ['consignee phone', 'receiver phone', 'phone', 'mobile', 'تليفون', 'موبايل', 'هاتف'] },
  { key: 'status', label: 'حالة الشحنة', required: true, not: /whats ?app|واتس/, names: ['delivery state', 'state', 'status', 'delivery status', 'حاله الشحنه', 'الحاله'] },
  { key: 'created', label: 'تاريخ إنشاء الشحنة', required: true, names: ['created at', 'created', 'تاريخ الانشاء', 'تاريخ الشحن'] },
  { key: 'delivered', label: 'تاريخ التسليم', names: ['delivered at', 'delivery date', 'تاريخ التسليم'] },
  { key: 'type', label: 'نوع الشحنة', names: ['type', 'shipment type', 'نوع الشحنه'] },
  { key: 'reason', label: 'سبب الفشل / المرتجع', names: ['latest exception reason', 'exception reason', 'return reason', 'reason', 'سبب', 'السبب'] },
  { key: 'cod', label: 'المبلغ المحصل (COD)', names: ['cod amount', 'cod', 'collected', 'المحصل', 'التحصيل'] },
  { key: 'order', label: 'رقم الأوردر (لو متسجل)', names: ['business reference number', 'business reference', 'order id', 'reference', 'رقم الاوردر', 'كود الراسل'] },
];

/** headers → { fieldKey: columnIndex }. Exact header first, then "contains"; a column serves one field only. */
export function guessColumns(headers, fields) {
  const h = headers.map(fold), used = new Set(), map = {};
  for (const exact of [true, false]) {
    for (const f of fields) {
      if (map[f.key] !== undefined) continue;
      for (const name of f.names.map(fold)) {
        const i = h.findIndex((x, n) => !used.has(n) && x && !f.not?.test(x) && (exact ? x === name : x.includes(name)));
        if (i >= 0) { map[f.key] = i; used.add(i); break; }
      }
    }
  }
  return map;
}
/** Which kind of file is this? Decided by what its headers can supply. */
export function detectKind(headers) {
  const o = guessColumns(headers, ORDER_FIELDS), s = guessColumns(headers, SHIP_FIELDS);
  const orderScore = ['id', 'campaign', 'createdAt'].filter((k) => o[k] !== undefined).length;
  const shipScore = ['tracking', 'phone', 'status', 'created'].filter((k) => s[k] !== undefined).length;
  if (o.campaign !== undefined && orderScore >= 2 && orderScore >= shipScore - 1) return 'orders';
  if (shipScore >= 3) return 'shipments';
  return orderScore >= 2 ? 'orders' : null;
}

// ── values ───────────────────────────────────────────────────────────────────────────────────────
/** The phone is only a LINK between an order and its shipment: kept as a short one-way hash of its last 10 digits, never as a number. */
export function phoneKey(raw) {
  const d = String(raw ?? '').replace(/\D/g, '');
  return d.length >= 10 ? createHash('sha1').update(d.slice(-10)).digest('hex').slice(0, 12) : null;
}
const pad = (n) => String(n).padStart(2, '0');
export const cairoDayOf = (date) => new Date(date.getTime() + 2 * 3600e3).toISOString().slice(0, 10); // Egypt is UTC+2 (no summer time since 2025 is assumed by the rest of the system)
/** A date cell (Date object, ISO text, dd-mm-yyyy or mm-dd-yyyy text) → 'YYYY-MM-DD' (Cairo day). `order` says how to read ambiguous d/m: 'dmy' | 'mdy'. */
export function dayOf(v, order = 'dmy') {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : cairoDayOf(v);
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (m) {
    if (s.includes('T') && /Z$|[+-]\d{2}:?\d{2}$/.test(s)) { const d = new Date(s); if (!Number.isNaN(d.getTime())) return cairoDayOf(d); }
    return `${m[1]}-${m[2]}-${m[3]}`;
  }
  m = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})/);
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  const [day, month] = order === 'mdy' ? [b, a] : [a, b];
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${m[3]}-${pad(month)}-${pad(day)}`;
}
/** Looks at a whole column of day-first / month-first dates and says which order the file uses. */
export function dateOrderOf(values) {
  let dmy = 0, mdy = 0;
  for (const v of values) {
    const m = String(v ?? '').match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.]\d{4}/);
    if (!m) continue;
    if (Number(m[1]) > 12) dmy += 1; else if (Number(m[2]) > 12) mdy += 1;
  }
  return mdy > dmy ? 'mdy' : 'dmy';
}
export const numberOf = (v) => { const s = String(v ?? '').replace(/[^\d.-]/g, ''); const n = Number(s); return s !== '' && Number.isFinite(n) ? n : null; };
/** Only a real Meta campaign id counts (digits). A campaign NAME in the UTM field is NOT an id and stays unattributed. */
export const campaignIdOf = (v) => { const s = String(v ?? '').trim().replace(/\.0+$/, ''); return /^\d{10,25}$/.test(s) ? s : null; };

// Easy Orders' own words → our stages. «pending» is simply «not handled yet»: never evidence of anything.
const EO_STAGE = { pending: 'NEW', high_risk: 'NEW', paid_failed: 'NEW', processing: 'CONFIRMED', confirmed: 'CONFIRMED', in_delivery: 'SHIPPED', shipped: 'SHIPPED', delivered: 'DELIVERED', canceled: 'CANCELLED', cancelled: 'CANCELLED', returned: 'RETURNED', refunded: 'REFUNDED' };
export function stageOf(raw) {
  const k = String(raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!k) return 'NEW';
  return EO_STAGE[k] || (normalizeShipmentStatus(raw) === 'UNKNOWN' ? 'NEW' : normalizeShipmentStatus(raw));
}

// ── rows → records ───────────────────────────────────────────────────────────────────────────────
/**
 * rows: arrays of RAW cell values; map: { field: index }. One record per Order ID (an order with several items is one order).
 * → { orders: Map(id → record), invalid, duplicates }
 */
export function parseOrderRows(rows, map, { productKey = (n) => String(n || '').trim().toLowerCase() } = {}) {
  const at = (r, k) => (Number.isInteger(map[k]) && map[k] >= 0 ? r[map[k]] : undefined);
  const order = dateOrderOf(rows.map((r) => at(r, 'createdAt')));
  const orders = new Map();
  let invalid = 0, duplicates = 0;
  for (const r of rows) {
    const id = String(at(r, 'id') ?? '').trim();
    const day = dayOf(at(r, 'createdAt'), order);
    if (!id || !day) { invalid += 1; continue; }
    const qty = Math.max(1, numberOf(at(r, 'quantity')) || 1);
    const key = productKey(at(r, 'product'));
    const cur = orders.get(id);
    if (cur) { // a further item line of the same order
      duplicates += 1;
      cur.q += qty;
      if (key) { const it = cur.it.find((x) => x[0] === key); if (it) it[1] += qty; else cur.it.push([key, qty]); }
      continue;
    }
    orders.set(id, {
      i: id, d: day, c: campaignIdOf(at(r, 'campaign')), s: stageOf(at(r, 'status')), p: phoneKey(at(r, 'phone')),
      v: numberOf(at(r, 'total')) || 0, q: qty, it: key ? [[key, qty]] : [], src: String(at(r, 'source') ?? '').trim().toLowerCase().slice(0, 12) || null,
    });
  }
  return { orders, invalid, duplicates };
}
/** Only forward deliveries (type SEND, or no type column) can be an order's shipment; customer returns / exchange pick-ups are other movements. */
export function parseShipmentRows(rows, map) {
  const at = (r, k) => (Number.isInteger(map[k]) && map[k] >= 0 ? r[map[k]] : undefined);
  const order = dateOrderOf(rows.map((r) => at(r, 'created')));
  const ships = new Map();
  let invalid = 0, duplicates = 0, ignored = 0;
  for (const r of rows) {
    const tracking = String(at(r, 'tracking') ?? '').trim();
    const created = dayOf(at(r, 'created'), order);
    if (!tracking || !created) { invalid += 1; continue; }
    const type = String(at(r, 'type') ?? '').trim().toUpperCase();
    if (type && type !== 'SEND') { ignored += 1; continue; }
    if (ships.has(tracking)) { duplicates += 1; continue; }
    const raw = String(at(r, 'status') ?? '').trim().slice(0, 60);
    ships.set(tracking, {
      t: tracking, p: phoneKey(at(r, 'phone')), c: created, st: normalizeShipmentStatus(raw), raw,
      dl: dayOf(at(r, 'delivered'), order), rs: String(at(r, 'reason') ?? '').trim().slice(0, 100) || null, cod: numberOf(at(r, 'cod')),
      o: String(at(r, 'order') ?? '').trim() || null,
    });
  }
  return { ships, invalid, duplicates, ignored };
}

// ── order ↔ shipment ─────────────────────────────────────────────────────────────────────────────
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/**
 * Pairs each shipment with ONE order: first by the order id the courier recorded (Business Reference), otherwise by the customer's phone
 * with the shipment created within LINK_WINDOW_DAYS after the order, oldest order first, each order and each shipment used once.
 * (This pairs an order with ITS shipment; it never decides which campaign an order belongs to.)  → Map(orderId → shipment)
 */
export function linkShipments(orders, ships) {
  const byOrder = new Map();
  const free = [];
  const idSet = new Set(orders.map((o) => o.i));
  for (const s of ships) { if (s.o && idSet.has(s.o) && !byOrder.has(s.o)) byOrder.set(s.o, s); else free.push(s); }
  const byPhone = new Map();
  for (const s of free) if (s.p) { if (!byPhone.has(s.p)) byPhone.set(s.p, []); byPhone.get(s.p).push(s); }
  const used = new Set();
  for (const o of [...orders].sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.i < b.i ? -1 : 1))) {
    if (byOrder.has(o.i) || !o.p) continue;
    const list = byPhone.get(o.p);
    if (!list) continue;
    const hit = list.filter((s) => !used.has(s.t)).map((s) => ({ s, gap: dayDiff(o.d, s.c) })).filter((x) => x.gap >= -1 && x.gap <= LINK_WINDOW_DAYS).sort((a, b) => a.gap - b.gap)[0];
    if (hit) { used.add(hit.s.t); byOrder.set(o.i, hit.s); }
  }
  return byOrder;
}

// ── per order outcome ────────────────────────────────────────────────────────────────────────────
const SHIPPED = new Set(['SHIPPED', 'IN_TRANSIT', 'FAILED_ATTEMPT', 'POSTPONED', 'REJECTED', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'RETURNED_AFTER_DELIVERY', 'REFUNDED']);
const CONFIRMED = new Set(['CONFIRMED', ...SHIPPED]);
const DONE = new Set(['DELIVERED', 'PARTIAL_DELIVERED']);
const BACK = new Set(['RETURNED', 'REJECTED', 'RETURNED_AFTER_DELIVERY', 'REFUNDED']);
/** The most reliable evidence wins: the courier's record, else Easy Orders' status. */
export function outcomeOf(order, ship) {
  const stage = ship && ship.st !== 'UNKNOWN' ? ship.st : order.s;
  const fromShip = !!(ship && ship.st !== 'UNKNOWN');
  return {
    stage, fromShip, confirmed: CONFIRMED.has(stage) || fromShip, shipped: SHIPPED.has(stage) || fromShip,
    delivered: DONE.has(stage), returned: BACK.has(stage), cancelled: stage === 'CANCELLED',
    pending: !fromShip && (stage === 'NEW' || stage === 'UNKNOWN'), reason: ship?.rs || null, cod: ship?.cod ?? null,
  };
}

// ── per campaign numbers ─────────────────────────────────────────────────────────────────────────
/** Every rate carries its denominator so the screen can say exactly what it is a share of. */
/** opts.successOnly: the courier file holds delivered shipments only (no returns / failures) — a delivery rate from it would be a fake 100%, so none is given. */
export function deliveryOf(rows, opts = {}) {
  const t = { recorded: rows.length, confirmed: 0, shipped: 0, delivered: 0, returned: 0, cancelled: 0, pending: 0, fromShip: 0, value: 0 };
  for (const { order, out } of rows) {
    t.value += order.v || 0;
    if (out.fromShip) t.fromShip += 1;
    if (out.confirmed) t.confirmed += 1;
    if (out.shipped) t.shipped += 1;
    if (out.delivered) t.delivered += 1;
    if (out.returned) t.returned += 1;
    if (out.cancelled) t.cancelled += 1;
    if (out.pending) t.pending += 1;
  }
  const results = t.delivered + t.returned;
  const coverage = div(t.fromShip, t.recorded);
  const enough = results >= MIN_RESULTS && !opts.successOnly;
  // Easy Orders' status in an export is a snapshot from the moment of the export: when almost every order still says «pending» it proves nothing
  // about confirmation or cancellation, so those two rates are only shown once at least 20% of the orders have moved on (or have a courier record).
  const statusLive = t.recorded >= MIN_RESULTS && (t.recorded - t.pending) / t.recorded >= 0.2;
  return {
    ...t, value: r2(t.value), results, coverage,
    deliveryRate: enough ? div(t.delivered, results, 100) : null,          // delivered ÷ shipments that ended (delivered + returned)
    returnRate: enough ? div(t.returned, results, 100) : null,             // returned ÷ shipments that ended
    deliveredOfShipped: t.shipped >= MIN_RESULTS && !opts.successOnly ? div(t.delivered, t.shipped, 100) : null, // delivered ÷ all shipped (includes still on the way)
    cancelRate: statusLive ? div(t.cancelled, t.recorded, 100) : null,
    confirmationRate: statusLive ? div(t.confirmed, t.recorded, 100) : null, statusLive,
    smallSample: results < MIN_RESULTS, successOnly: !!opts.successOnly,
  };
}

/** Cost of the delivered orders: needs a unit cost for every delivered item; anything missing → no profit number at all. */
export function profitOf({ rows, spend, costOf }) {
  const done = rows.filter((r) => r.out.delivered), shipped = rows.filter((r) => r.out.shipped), back = rows.filter((r) => r.out.returned);
  const d = deliveryOf(rows);
  const missing = new Set();
  if (!rows.length) return { state: 'INCOMPLETE', missing: ['أوردرات الحملة'], net: null };
  if (d.coverage === null || d.coverage < MIN_COVERAGE) missing.add(`نتيجة شحن لـ ${Math.round(MIN_COVERAGE * 100)}% من الأوردرات (الموجود ${d.coverage === null ? 0 : Math.round(d.coverage * 100)}%)`);
  if (!done.length) missing.add('أوردرات اتسلمت');
  let revenue = 0, cogs = 0, packaging = 0, shipping = 0, returns = 0, cod = 0, other = 0;
  for (const { order, out } of done) {
    revenue += out.cod ?? order.v ?? 0;
    for (const [key, qty] of order.it.length ? order.it : [[null, order.q]]) {
      const c = key ? costOf(key) : null;
      if (!c || !(c.unitCost > 0)) { missing.add(`تكلفة القطعة${key ? ` لـ «${key}»` : ''}`); continue; }
      cogs += c.unitCost * qty; other += (c.other || 0) * qty;
    }
  }
  const firstCost = (order) => { const k = order.it[0]?.[0]; return k ? costOf(k) : null; };
  for (const { order } of shipped) { const c = firstCost(order); packaging += c?.packaging || 0; shipping += c?.shipping || 0; if (!c?.shipping) missing.add('تكلفة الشحن'); }
  for (const { order } of back) { const c = firstCost(order); returns += c?.returnShipping ?? c?.shipping ?? 0; }
  for (const { order, out } of done) { const c = firstCost(order); cod += (out.cod ?? order.v ?? 0) * ((c?.codFeePct || 0) / 100); }
  if (missing.size) return { state: 'INCOMPLETE', missing: [...missing].slice(0, 4), net: null, delivered: done.length };
  const net = revenue - cogs - packaging - shipping - returns - cod - other - spend;
  return {
    state: 'ACTUAL', missing: [], delivered: done.length, revenue: r2(revenue), net: r2(net), margin: revenue > 0 ? r2((net / revenue) * 100) : null,
    lines: [['تكلفة المنتجات', cogs], ['الشحن', shipping], ['شحن المرتجعات', returns], ['رسوم التحصيل', cod], ['التغليف', packaging], ['مصروفات أخرى', other], ['صرف الإعلانات', spend]].map(([label, v]) => ({ label, value: r2(v) })),
  };
}

/** Cancellation / return reasons — only what the courier recorded; the rest is counted as «سبب غير مسجل». */
export function reasonsOf(rows) {
  const bad = rows.filter((r) => r.out.returned || r.out.cancelled || r.out.stage === 'FAILED_ATTEMPT');
  const map = new Map();
  for (const { out } of bad) { const k = out.reason || 'سبب غير مسجل'; map.set(k, (map.get(k) || 0) + 1); }
  return { total: bad.length, rows: [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([reason, count]) => ({ reason, count, share: div(count, bad.length, 100) })) };
}

// ── «تحليل ذكي للحملة» ───────────────────────────────────────────────────────────────────────────
/**
 * Rules over real numbers only; every line says which number it comes from. Never changes anything in Meta — it only advises a human.
 * c = campaign row (meta + delivery + profit); ref = { medianCpa, medianCtr } of the account's campaigns with enough data.
 */
export function analyse(c, ref = {}) {
  const m = c.meta, d = c.delivery, ev = [], plan = [], missing = [];
  const fmt = (n, k = 0) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: k }));
  if (m.spend < 100 && d.recorded < 3) return { verdict: 'NO_DATA', title: 'بيانات قليلة', confidence: 'منخفضة', evidence: [`الصرف ${fmt(m.spend)} ج و${d.recorded} أوردر بس — بدري على أي قرار.`], plan: ['سيبها تاخد صرف أكتر قبل ما تحكم عليها.'], missing: [] };
  const cpa = div(m.spend, d.recorded);
  if (cpa !== null) ev.push(`تكلفة الأوردر الحقيقي ${fmt(cpa)} ج (صرف ${fmt(m.spend)} ÷ ${d.recorded} أوردر عليها كود الحملة).`);
  if (ref.medianCpa && cpa !== null) ev.push(`متوسط تكلفة الأوردر في الحساب ${fmt(ref.medianCpa)} ج.`);
  if (m.purchases > 0 && d.recorded > 0) {
    const gap = Math.abs(m.purchases - d.recorded) / Math.max(m.purchases, d.recorded);
    ev.push(`شراء Meta ${fmt(m.purchases)} مقابل ${d.recorded} أوردر حقيقي${gap > 0.3 ? ' — الفرق كبير، التتبع محتاج مراجعة' : ''}.`);
  }
  if (d.deliveryRate !== null) ev.push(`نسبة الاستلام ${fmt(d.deliveryRate, 1)}% (اتسلّم ${d.delivered} من ${d.results} شحنة خلصت).`);
  else if (d.fromShip > 0) ev.push(`فيه ${d.fromShip} شحنة بس ليها نتيجة — عينة صغيرة لنسبة استلام.`);
  if (d.cancelRate !== null) ev.push(`الإلغاء ${fmt(d.cancelRate, 1)}% من ${d.recorded} أوردر.`);
  if (m.frequency !== null && m.frequency > 0) ev.push(`التكرار ${fmt(m.frequency, 2)}.`);
  if (m.ctr !== null) ev.push(`CTR (رابط) ${fmt(m.ctr, 2)}%${ref.medianCtr ? ` مقابل متوسط الحساب ${fmt(ref.medianCtr, 2)}%` : ''}.`);
  if (m.cr !== null && m.lpv >= 100) ev.push(`معدل التحويل ${fmt(m.cr, 2)}% (من ${fmt(m.lpv)} زيارة صفحة).`);

  if (d.coverage === null || d.coverage < MIN_COVERAGE) missing.push(`نتايج الشحن ناقصة (متاحة لـ ${d.coverage === null ? 0 : Math.round(d.coverage * 100)}% من الأوردرات) — استورد ملف شحن أحدث عشان نسبة الاستلام وتكلفة الأوردر المسلّم تبقى حقيقية.`);
  if (c.profit?.state !== 'ACTUAL') missing.push(`الربح: ${(c.profit?.missing || []).join('، ') || 'بيانات ناقصة'}.`);
  if (c.attribution && c.attribution.unknownShare > 0.25) missing.push(`${Math.round(c.attribution.unknownShare * 100)}% من أوردرات الحساب في الفترة بدون كود حملة (مصدر الحملة غير معروف).`);

  let verdict = 'KEEP', title = 'كمّل وراقب', confidence = 'متوسطة';
  const weak = ref.medianCpa && cpa !== null && cpa > ref.medianCpa * 1.5 && d.recorded >= 5;
  const strong = ref.medianCpa && cpa !== null && cpa < ref.medianCpa * 0.8 && d.recorded >= 8;
  const badDelivery = d.deliveryRate !== null && d.deliveryRate < 60;
  const goodDelivery = d.deliveryRate !== null && d.deliveryRate >= 80;
  if (d.recorded < 5) { verdict = 'WATCH'; title = 'لسه بدري'; confidence = 'منخفضة'; plan.push(`${d.recorded} أوردر بس — استنى لحد 5+ أوردر قبل أي قرار.`); }
  else if (c.profit?.state === 'ACTUAL' && c.profit.net < 0) { verdict = 'REVIEW_STOP'; title = 'خسرانة — راجع وقفها'; confidence = 'عالية'; plan.push(`صافي الربح ${fmt(c.profit.net)} ج بعد كل التكاليف.`, 'لو الخسارة مستمرة: وقّفها أو قلّل الميزانية (قرارك أنت).'); }
  else if (c.profit?.state === 'ACTUAL' && c.profit.net > 0 && strong && !badDelivery) { verdict = 'SCALE_CANDIDATE'; title = 'مرشحة للسكيل'; confidence = 'عالية'; plan.push(`رابحة بصافي ${fmt(c.profit.net)} ج وتكلفة أوردر أقل من متوسط الحساب.`, 'زوّد الميزانية تدريجي (حتى 20%) وراقب الاستلام.'); }
  else if (badDelivery) { verdict = 'REVIEW_STOP'; title = 'استلام ضعيف'; confidence = d.results >= 15 ? 'عالية' : 'متوسطة'; plan.push(`الاستلام ${fmt(d.deliveryRate, 1)}% — الأوردر الرخيص مش بيتسلّم.`, 'راجع الاستهداف والعرض ومكالمة التأكيد قبل أي سكيل.'); }
  else if (weak) { verdict = 'WATCH'; title = 'تكلفتها أعلى من المتوسط'; confidence = 'متوسطة'; plan.push('جرّب كريتيف/استهداف جديد على نفس الحملة، أو قلّل ميزانيتها لحد ما التكلفة تتحسن.'); }
  else if (strong || goodDelivery) { verdict = 'KEEP'; title = c.profit?.state === 'ACTUAL' ? 'أداء كويس' : 'تكلفة الأوردر كويسة — الربح مجهول'; confidence = d.deliveryRate !== null ? 'عالية' : 'متوسطة'; plan.push('كمّل، وانتظر نتايج الشحن/الربح عشان تقرر السكيل.'); }
  if (m.frequency !== null && m.frequency > 3) plan.push(`التكرار ${fmt(m.frequency, 2)} عالي — الجمهور بيشوف الإعلان كتير: غيّر الكريتيف.`);
  if (m.ctr !== null && m.ctr < 0.8 && m.impressions > 5000) plan.push(`CTR ${fmt(m.ctr, 2)}% ضعيف — الكريتيف/الهوك محتاج تحسين.`);
  if (m.cr !== null && m.lpv >= 300 && m.cr < 1) plan.push(`التحويل ${fmt(m.cr, 2)}% من ${fmt(m.lpv)} زيارة — راجع صفحة المنتج والسعر.`);
  if (d.cancelRate !== null && d.cancelRate > 25) plan.push(`الإلغاء ${fmt(d.cancelRate, 1)}% عالي — راجع جودة الأوردرات ومكالمات التأكيد.`);
  if (!plan.length) plan.push('مفيش إجراء مطلوب دلوقتي.');
  return { verdict, title, confidence, evidence: ev, plan, missing, note: 'ده اقتراح بس — مفيش حاجة بتتغيّر في الحملة من هنا.' };
}

export const median = (list) => { const a = list.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };
