// «تحليل المنتجات» — the PURE calculations (no database, no network). Every number the page shows is defined here.
//
// DEFINITIONS (shown to the user as tooltips):
//   Recorded orders   = distinct Easy Orders orders holding the product, by order date (Africa/Cairo).
//   Order value       = (order_cost + shipping paid by the customer) × this product's share of the order's pieces. BOOKED value, not money collected.
//   Outcome           = the latest shipment event of an order (imported courier sheet, else a non-PENDING Easy Orders status). PENDING is not evidence.
//   Confirmed/Shipped/Delivered in the funnel = "reached that stage at least once"; returns are never subtracted twice.
//   Eligible shipped  = shipped orders that already have a final outcome (delivered / partly / returned / rejected / returned after delivery / refunded).
//   Delivery rate     = finally delivered ÷ eligible shipped.   Return rate = returned (any kind) ÷ eligible shipped.   Cancel rate = cancelled ÷ recorded.
//   Net profit        = collected − COGS − packaging − courier shipping − return shipping − COD fee − other − ad spend (discounts are already inside "collected").
export const STATUS = ['NEW', 'CONFIRMED', 'SHIPPED', 'IN_TRANSIT', 'FAILED_ATTEMPT', 'POSTPONED', 'REJECTED', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'RETURNED_AFTER_DELIVERY', 'REFUNDED', 'CANCELLED', 'UNKNOWN'];
export const STATUS_AR = { NEW: 'جديد', CONFIRMED: 'مؤكد', SHIPPED: 'اتشحن', IN_TRANSIT: 'في الطريق', FAILED_ATTEMPT: 'محاولة تسليم فاشلة', POSTPONED: 'متأجل', REJECTED: 'رفض استلام', DELIVERED: 'اتسلم', PARTIAL_DELIVERED: 'اتسلم جزئي', RETURNED: 'مرتجع', RETURNED_AFTER_DELIVERY: 'مرتجع بعد التسليم', REFUNDED: 'استرداد فلوس', CANCELLED: 'ملغي', UNKNOWN: 'غير معروف' };

/** Raw courier / store status (Arabic or English) → one of STATUS. The raw value is always kept beside it. Order of the rules matters. */
/**
 * Is a campaign running? Meta's live answer decides when the account could be asked (known); the synced rows very often arrive without a status,
 * so on their own they undercount. live = { on: Set of campaign ids switched on, known: Set of account ids that answered }.
 */
export function campaignState({ id, accountId, live, syncedStatus = null, syncedFresh = false }) {
  if (live.known.has(accountId)) {
    const active = live.on.has(id);
    return { active, status: active ? 'ACTIVE' : syncedStatus && syncedStatus !== 'ACTIVE' ? syncedStatus : 'PAUSED' };
  }
  return { active: syncedStatus === 'ACTIVE' && syncedFresh, status: syncedStatus };
}

/** An order's day in Cairo from the day and arrival time kept for it: the kept day is universal time, ads are counted by Cairo days. Pure twin of the SQL. */
export function cairoDay(date, createdAt) {
  const at = createdAt ? new Date(createdAt) : null;
  if (!at || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== date) return date; // an imported order whose arrival time is not its order time keeps its day
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(at);
}

export function normalizeShipmentStatus(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[_\-]+/g, ' ');
  if (!s) return 'UNKNOWN';
  const has = (re) => re.test(s);
  if (has(/refund|استرداد/)) return 'REFUNDED';
  if (has(/exchang|استبدال/)) return 'UNKNOWN'; // a swap is not a return and not a new sale: keep it, count nothing
  if (has(/return(ed)? after|after delivery|مرتجع بعد|استرجاع بعد/)) return 'RETURNED_AFTER_DELIVERY';
  if (has(/partial|جزئي/)) return 'PARTIAL_DELIVERED';
  if (has(/reject|refus|رفض|رافض/)) return 'REJECTED';
  if (has(/return|rto|مرتجع|راجع|ارتجاع|استرجاع/)) return 'RETURNED';
  if (has(/cancel|ملغي|الغاء|لاغي|كنسل/)) return 'CANCELLED';
  if (has(/postpon|resched|deferred|مؤجل|متاجل|تاجيل/)) return 'POSTPONED';
  if (has(/fail|attempt|no answer|unreachable|لم يتم التسليم|محاوله|لا يرد|مغلق/)) return 'FAILED_ATTEMPT';
  if (has(/out for delivery|in transit|transit|on the way|في الطريق|خرج للتسليم|مع المندوب/)) return 'IN_TRANSIT';
  if (has(/not delivered|undeliver|لم يسلم|غير مسلم/)) return 'FAILED_ATTEMPT';
  if (has(/deliver|تسليم|تسلم|سلم|مسلم|collected|محصل/) && !has(/awaiting|pending|في انتظار|جاري/)) return 'DELIVERED';
  if (has(/ship|picked|warehouse|شحن|استلم من التاجر|بالمخزن/)) return 'SHIPPED';
  if (has(/confirm|processing|ready|مؤكد|تاكيد|جاهز/)) return 'CONFIRMED';
  if (has(/pending|new|created|waiting|جديد|انتظار|معلق|high risk/)) return 'NEW';
  return 'UNKNOWN';
}

const REACHED_CONFIRMED = new Set(['CONFIRMED', 'SHIPPED', 'IN_TRANSIT', 'FAILED_ATTEMPT', 'POSTPONED', 'REJECTED', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'RETURNED_AFTER_DELIVERY', 'REFUNDED']);
const REACHED_SHIPPED = new Set(['SHIPPED', 'IN_TRANSIT', 'FAILED_ATTEMPT', 'REJECTED', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'RETURNED_AFTER_DELIVERY', 'REFUNDED']);
const REACHED_DELIVERED = new Set(['DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED_AFTER_DELIVERY', 'REFUNDED']);
const FINAL_DELIVERED = new Set(['DELIVERED', 'PARTIAL_DELIVERED']);
const FINAL_RETURNED = new Set(['RETURNED', 'REJECTED', 'RETURNED_AFTER_DELIVERY', 'REFUNDED']);

/** Attach what is known about an order: its shipment events (oldest first), else a meaningful Easy Orders status. Never mutates the events. */
export function outcomeOf(order, events) {
  const list = [...(events || [])].sort((a, b) => String(a.date || a.at || '').localeCompare(String(b.date || b.at || '')));
  if (!list.length) {
    const s = normalizeShipmentStatus(order.status);
    if (s !== 'NEW' && s !== 'UNKNOWN') list.push({ status: s, raw: order.raw_status || order.status, date: null, source: 'EASY_ORDERS' });
  }
  if (!list.length) return { known: false, current: 'NEW', events: list };
  const reached = (set) => list.some((e) => set.has(e.status));
  const current = [...list].reverse().find((e) => e.status !== 'UNKNOWN')?.status || 'UNKNOWN';
  const last = (k) => [...list].reverse().find((e) => e[k] !== undefined && e[k] !== null && e[k] !== '')?.[k] ?? null;
  return {
    known: current !== 'UNKNOWN' && current !== 'NEW', current, events: list,
    confirmed: reached(REACHED_CONFIRMED), shipped: reached(REACHED_SHIPPED), deliveredOnce: reached(REACHED_DELIVERED),
    delivered: FINAL_DELIVERED.has(current), returned: FINAL_RETURNED.has(current), cancelled: current === 'CANCELLED',
    deliveredDate: list.find((e) => REACHED_DELIVERED.has(e.status))?.date || null,
    reason: last('reason'), collected: last('collected'), shipFee: last('shipFee'), returnFee: last('returnFee'), courier: last('courier'),
  };
}

const r2 = (n) => Math.round(n * 100) / 100;
export const ratio = (a, b) => (b > 0 ? a / b : null);
export const pctChange = (now, prev) => (now === null || prev === null || !(prev > 0) ? null : r2(((now - prev) / prev) * 100));

/** Funnel + rates from orders that carry `.outcome`. Stages with no evidence at all are null, never zero. */
export function funnelOf(orders) {
  const recorded = orders.length;
  const known = orders.filter((o) => o.outcome.known);
  const count = (f) => known.filter((o) => f(o.outcome)).length;
  const byCurrent = {};
  for (const o of known) byCurrent[o.outcome.current] = (byCurrent[o.outcome.current] || 0) + 1;
  if (!known.length) return { recorded, withData: 0, coverage: 0, confirmed: null, shipped: null, delivered: null, deliveredOnce: null, cancelled: null, returned: null, eligibleShipped: null, deliveryRate: null, returnRate: null, cancelRate: null, byCurrent };
  const delivered = count((x) => x.delivered), returned = count((x) => x.returned), cancelled = count((x) => x.cancelled);
  const eligible = count((x) => x.shipped && (x.delivered || x.returned));
  return {
    recorded, withData: known.length, coverage: recorded ? r2(known.length / recorded) : 0,
    confirmed: count((x) => x.confirmed), shipped: count((x) => x.shipped), delivered, deliveredOnce: count((x) => x.deliveredOnce), cancelled, returned,
    eligibleShipped: eligible, deliveryRate: ratio(delivered, eligible), returnRate: ratio(returned, eligible), cancelRate: ratio(cancelled, known.length), byCurrent,
  };
}

export const NO_REASON = 'سبب غير مسجل';
/** Cancellation / return reasons — only what the courier / store recorded. */
export function reasonsOf(orders) {
  const bad = orders.filter((o) => o.outcome.known && (o.outcome.cancelled || o.outcome.returned));
  const map = new Map();
  for (const o of bad) {
    const k = String(o.outcome.reason || '').trim() || NO_REASON;
    const cur = map.get(k) || { reason: k, count: 0, value: 0 };
    cur.count += 1; cur.value += o.value || 0; map.set(k, cur);
  }
  const rows = [...map.values()].sort((a, b) => b.count - a.count).map((x) => ({ ...x, value: r2(x.value), share: r2(x.count / bad.length) }));
  return { total: bad.length, rows, withReason: bad.length ? r2(bad.filter((o) => String(o.outcome.reason || '').trim()).length / bad.length) : null };
}

export const COST_FIELDS = ['unitCost', 'packaging', 'shipping', 'returnShipping', 'codFeePct', 'other', 'expectedDeliveryRate', 'expectedReturnRate'];
export function cleanCosts(input = {}) {
  const out = {};
  for (const k of COST_FIELDS) {
    const v = input[k];
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) continue;
    if ((k === 'codFeePct' || k === 'expectedDeliveryRate' || k === 'expectedReturnRate') && n > 100) continue;
    out[k] = n;
  }
  return out;
}

// ── numbers the owner types by hand until the shipping API is connected: «من كل N أوردر: اتأكد كذا، اتشحن كذا، اتسلّم كذا…» (kept per product, next to its costs) ──
export const MANUAL_FIELDS = ['manualOrders', 'manualConfirmed', 'manualShipped', 'manualDelivered', 'manualReturned', 'manualCancelled'];
const MANUAL_AR = { manualOrders: 'عدد الأوردرات', manualConfirmed: 'تم التأكيد', manualShipped: 'تم الشحن', manualDelivered: 'تم التسليم', manualReturned: 'المرتجعات', manualCancelled: 'الإلغاء' };
/** Blank = not entered. Throws (Arabic message) when the numbers contradict each other: a wrong entry must not turn into a profit figure. */
export function cleanManual(input = {}) {
  const out = {};
  const no = (message) => { const e = new Error(message); e.status = 400; throw e; };
  for (const k of MANUAL_FIELDS) {
    const v = input[k];
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 10_000_000) no(`«${MANUAL_AR[k]}» لازم تكون رقم صحيح.`);
    out[k] = n;
  }
  if (!Object.keys(out).length) return out;
  if (!(out.manualOrders > 0)) no('اكتب «من كام أوردر» الأول.');
  if (out.manualDelivered === undefined) no('اكتب عدد الأوردرات اللي اتسلّمت.');
  for (const k of MANUAL_FIELDS.slice(1)) if (out[k] > out.manualOrders) no(`«${MANUAL_AR[k]}» مينفعش تبقى أكتر من عدد الأوردرات.`);
  if (out.manualShipped !== undefined && out.manualConfirmed !== undefined && out.manualShipped > out.manualConfirmed) no('«تم الشحن» مينفعش يبقى أكتر من «تم التأكيد».');
  if (out.manualDelivered + (out.manualReturned || 0) > (out.manualShipped ?? out.manualOrders)) no('«التسليم» + «المرتجعات» أكتر من «تم الشحن».');
  if (out.manualDelivered + (out.manualCancelled || 0) > out.manualOrders) no('«التسليم» + «الإلغاء» أكتر من عدد الأوردرات.');
  return out;
}
export const hasManual = (c = {}) => c.manualOrders > 0 && c.manualDelivered !== undefined;
/** The typed shares of orders become the «expected» delivery / return rates of the estimate (they beat a single typed percentage, being the fuller statement). */
export function withManual(costs = {}) {
  if (!hasManual(costs)) return costs;
  const rate = (n) => Math.round(((n || 0) / costs.manualOrders) * 10000) / 100;
  return { ...costs, expectedDeliveryRate: rate(costs.manualDelivered), expectedReturnRate: rate(costs.manualReturned) };
}
/** The funnel of a period from the typed shares, scaled to the period's orders. A stage that was not typed stays null (never zero). */
export function manualFunnel(recorded, costs) {
  const at = (n) => (n === undefined ? null : Math.round((recorded * n) / costs.manualOrders));
  const delivered = at(costs.manualDelivered), returned = at(costs.manualReturned), cancelled = at(costs.manualCancelled);
  const share = (n, of) => (n === undefined || !(of > 0) ? null : n / of);
  const finished = costs.manualReturned === undefined ? null : costs.manualDelivered + costs.manualReturned;
  return {
    recorded, withData: recorded, coverage: 0, confirmed: at(costs.manualConfirmed), shipped: at(costs.manualShipped), delivered, deliveredOnce: delivered, cancelled, returned,
    eligibleShipped: finished === null ? null : at(finished), deliveryRate: finished ? costs.manualDelivered / finished : share(costs.manualDelivered, costs.manualShipped ?? costs.manualOrders), returnRate: finished ? costs.manualReturned / finished : null,
    cancelRate: share(costs.manualCancelled, costs.manualOrders), byCurrent: {}, manual: Object.fromEntries(MANUAL_FIELDS.filter((k) => costs[k] !== undefined).map((k) => [k, costs[k]])),
  };
}

export const ACTUAL_MIN_COVERAGE = 0.8;
/**
 * The profit waterfall.
 *   ACTUAL     — at least 80 % of the period's orders have a real outcome (or basis 'cash': the delivered ones, by delivery date).
 *   ESTIMATED  — no such outcomes, but the owner typed an expected delivery rate: clearly labelled as an estimate.
 *   INCOMPLETE — a required input is missing: NO profit number at all.
 */
export function profitOf({ orders, spend, costs = {}, basis = 'cohort' }) {
  const missing = [];
  if (!(costs.unitCost > 0)) missing.push('تكلفة القطعة');
  const funnel = funnelOf(orders);
  const actual = basis === 'cash' ? funnel.delivered > 0 : funnel.withData > 0 && funnel.coverage >= ACTUAL_MIN_COVERAGE;
  if (!actual) {
    if (basis === 'cash') missing.push('تواريخ التسليم من شركة الشحن');
    else if (costs.expectedDeliveryRate === undefined) missing.push(funnel.withData ? 'نتيجة شحن لباقي الأوردرات (أو نسبة استلام متوقعة)' : 'بيانات الشحن (أو نسبة استلام متوقعة)');
  }
  const base = { basis, adSpend: r2(spend), bookedValue: r2(orders.reduce((s, o) => s + (o.value || 0), 0)), coverage: funnel.coverage };
  if (missing.length) return { ...base, state: 'INCOMPLETE', missing, revenue: null, lines: [], net: null, margin: null };

  const n = (k) => costs[k] ?? 0;
  let revenue, cogs, packaging, shipping, returns, cod, other, delivered, note;
  if (actual) {
    const done = orders.filter((o) => o.outcome.known && o.outcome.delivered);
    const shipped = orders.filter((o) => o.outcome.known && o.outcome.shipped);
    const back = orders.filter((o) => o.outcome.known && o.outcome.returned);
    const got = (o) => (o.outcome.collected !== null && o.outcome.collected !== undefined ? Number(o.outcome.collected) * (o.share ?? 1) : o.value || 0);
    delivered = done.length;
    revenue = done.reduce((s, o) => s + got(o), 0);
    cogs = done.reduce((s, o) => s + (o.quantity || 1) * costs.unitCost, 0);
    packaging = shipped.length * n('packaging');
    shipping = shipped.reduce((s, o) => s + (o.outcome.shipFee !== null && o.outcome.shipFee !== undefined ? Number(o.outcome.shipFee) * (o.share ?? 1) : n('shipping')), 0);
    returns = back.reduce((s, o) => s + (o.outcome.returnFee !== null && o.outcome.returnFee !== undefined ? Number(o.outcome.returnFee) * (o.share ?? 1) : n('returnShipping')), 0);
    cod = revenue * (n('codFeePct') / 100);
    other = delivered * n('other');
    note = basis === 'cash' ? 'أوردرات اتسلمت داخل الفترة، وصرف إعلانات نفس الفترة.' : `نتايج حقيقية لـ ${Math.round(funnel.coverage * 100)}% من أوردرات الفترة.`;
  } else {
    const count = orders.length;
    const d = (costs.expectedDeliveryRate ?? 0) / 100;
    const back = Math.min(1 - d, (costs.expectedReturnRate ?? 0) / 100);
    const value = base.bookedValue, qty = orders.reduce((s, o) => s + (o.quantity || 1), 0);
    delivered = Math.round(count * d);
    revenue = value * d;
    cogs = qty * d * costs.unitCost;
    packaging = count * (d + back) * n('packaging');
    shipping = count * (d + back) * n('shipping');
    returns = count * back * n('returnShipping');
    cod = revenue * (n('codFeePct') / 100);
    other = count * d * n('other');
    note = hasManual(costs) ? `تقدير مش تحصيل: على أرقامك اليدوية (من كل ${costs.manualOrders} أوردر اتسلّم ${costs.manualDelivered}${costs.manualReturned !== undefined ? ` ورجع ${costs.manualReturned}` : ''}).` : `تقدير مش تحصيل: على نسبة استلام ${costs.expectedDeliveryRate}% إنت اللي حاططها${costs.expectedReturnRate !== undefined ? ` ومرتجعات ${costs.expectedReturnRate}%` : ''}.`;
  }
  const net = revenue - cogs - packaging - shipping - returns - cod - other - spend;
  const lines = [
    { key: 'cogs', label: 'تكلفة المنتجات (COGS)', value: r2(cogs) },
    { key: 'shipping', label: 'تكلفة الشحن', value: r2(shipping) },
    { key: 'returns', label: 'شحن المرتجعات', value: r2(returns) },
    { key: 'cod', label: 'رسوم التحصيل', value: r2(cod) },
    { key: 'packaging', label: 'التغليف', value: r2(packaging) },
    { key: 'other', label: 'مصروفات أخرى', value: r2(other) },
    { key: 'ads', label: 'صرف الإعلانات', value: r2(spend) },
  ];
  return { ...base, state: actual ? 'ACTUAL' : 'ESTIMATED', missing: [], note, delivered, revenue: r2(revenue), lines, net: r2(net), margin: revenue > 0 ? r2((net / revenue) * 100) : null, cpaDelivered: delivered > 0 ? r2(spend / delivered) : null };
}

/** Sum campaign-day rows into one metric set. */
export function sumAds(rows) {
  const t = { spend: 0, impressions: 0, reach: 0, linkClicks: 0, lpv: 0, addToCart: 0, checkout: 0, purchases: 0, purchaseValue: 0 };
  for (const r of rows) for (const k of Object.keys(t)) t[k] += Number(r[k]) || 0;
  return t;
}
export function adMetrics(t) {
  return {
    ...t, spend: r2(t.spend), purchaseValue: r2(t.purchaseValue),
    ctr: t.impressions > 0 ? r2((t.linkClicks / t.impressions) * 100) : null,
    cpm: t.impressions > 0 ? r2((t.spend / t.impressions) * 1000) : null,
    cpc: t.linkClicks > 0 ? r2(t.spend / t.linkClicks) : null,
    cr: t.lpv > 0 ? r2((t.purchases / t.lpv) * 100) : null,
    metaCpa: t.purchases > 0 ? r2(t.spend / t.purchases) : null,
    roas: t.spend > 0 && t.purchaseValue > 0 ? r2(t.purchaseValue / t.spend) : null,
    frequency: t.reach > 0 ? r2(t.impressions / t.reach) : null,
  };
}

export function actionsOf(json) {
  let list = [];
  try { list = JSON.parse(json || '[]'); } catch { /* a broken row counts as no actions */ }
  const get = (...names) => { for (const n of names) { const a = Array.isArray(list) && list.find((x) => x.action_type === n); if (a) return Number(a.value) || 0; } return 0; };
  return { linkClicks: get('link_click'), addToCart: get('omni_add_to_cart', 'add_to_cart', 'offsite_conversion.fb_pixel_add_to_cart'), checkout: get('omni_initiated_checkout', 'initiate_checkout', 'offsite_conversion.fb_pixel_initiate_checkout') };
}

const fmt = (v, d = 0) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: d }));

/**
 * Diagnosis + action plan from the real numbers only. Nothing here executes anything: every live change stays a human decision.
 * @param {{ now, prev, orders, funnel, profit, campaigns, ceiling, nameShare, today }} x  today = ISO date; campaigns carry `.today` {spend, purchases}
 */
export function diagnose({ now, prev, orders, funnel, profit, campaigns, ceiling, nameShare }) {
  const findings = [], actions = [];
  const finding = (tone, text) => findings.push({ tone, text });
  const act = (a) => actions.push({ approval: true, ...a });
  const cpa = orders > 0 ? now.spend / orders : null;

  if (!(now.spend > 0)) finding('info', 'مفيش صرف إعلانات على المنتج في الفترة دي.');
  const ch = (k) => pctChange(now[k], prev[k]);
  if (ch('metaCpa') !== null && ch('metaCpa') >= 20) finding('bad', `تكلفة الشراء (Meta) زادت ${fmt(ch('metaCpa'))}% عن الفترة اللي قبلها.`);
  if (now.ctr !== null && (now.ctr < 1 || (ch('ctr') ?? 0) <= -20)) {
    finding('bad', `معدل النقر على اللينك ${fmt(now.ctr, 2)}% — الإعلان مش بيشد كفاية.`);
    act({ priority: 'عالية', title: 'اختبار كرياتيف جديد للمنتج', problem: 'نقر ضعيف على الإعلان', evidence: `CTR ${fmt(now.ctr, 2)}% (قبلها ${fmt(prev.ctr, 2)}%)`, expected: 'CTR أعلى وتكلفة طلب أقل', confidence: 'متوسطة', risk: 'ميزانية اختبار صغيرة ممكن متجيبش نتيجة', href: 'ai-media-buyer.html#launch' });
  }
  if ((ch('cpm') ?? 0) >= 25) finding('warn', `تكلفة الألف ظهور زادت ${fmt(ch('cpm'))}% — المزاد أغلى.`);
  const loadRate = now.linkClicks > 0 ? now.lpv / now.linkClicks : null;
  if (loadRate !== null && loadRate < 0.7 && now.linkClicks >= 200) {
    finding('bad', `${fmt((1 - loadRate) * 100)}% من اللي ضغطوا الإعلان ماوصلوش لصفحة المنتج.`);
    act({ priority: 'عالية', title: 'راجع سرعة صفحة المنتج', problem: 'فقد بين الضغطة وفتح الصفحة', evidence: `${fmt(now.linkClicks)} ضغطة مقابل ${fmt(now.lpv)} زيارة صفحة`, expected: 'زيارات أكتر بنفس الصرف', confidence: 'متوسطة', risk: 'ممكن جزء منها تسجيل بيكسل ناقص', approval: false, href: 'ai-media-buyer.html#pages' });
  }
  if ((ch('cr') ?? 0) <= -20) {
    finding('bad', `التحويل من الصفحة للشراء نزل ${fmt(Math.abs(ch('cr')))}%.`);
    act({ priority: 'متوسطة', title: 'راجع العرض والسعر في صفحة المنتج', problem: 'تحويل أقل من الفترة السابقة', evidence: `CR ${fmt(now.cr, 2)}% (قبلها ${fmt(prev.cr, 2)}%)`, expected: 'تحويل أعلى', confidence: 'منخفضة', risk: 'السبب ممكن يكون جودة الزيارات مش الصفحة', approval: false, href: 'ai-media-buyer.html#pages' });
  }
  if (now.frequency !== null && now.frequency >= 2.5) finding('warn', `التكرار ${fmt(now.frequency, 1)} — نفس الناس بتشوف الإعلان كتير (احتمال تشبع).`);

  // live decisions look at TODAY only (since 00:00 Cairo): older days are context, never a reason to pause or scale by themselves
  const burning = campaigns.filter((c) => c.active && c.today.purchases === 0 && c.today.spend >= ceiling);
  if (burning.length) {
    finding('bad', `${burning.length} حملة صرفت النهارده من غير ولا شراء.`);
    act({ priority: 'عالية', title: `راجع ${burning.length} حملة بتصرف النهارده من غير شراء`, problem: 'صرف النهارده من غير نتيجة', evidence: burning.slice(0, 3).map((c) => `${c.name}: ${fmt(c.today.spend)} ج`).join('، '), expected: 'وقف الهدر', confidence: 'متوسطة', risk: 'الشراء ممكن يتسجل متأخر', href: 'ai-media-buyer.html#operator' });
  }
  const noOrders = now.spend > 0 && orders === 0; // Meta says purchases but the store has none for this product: never suggest scaling on that
  const winners = noOrders ? [] : campaigns.filter((c) => c.active && c.today.purchases >= 3 && c.today.spend / c.today.purchases <= ceiling * 0.75);
  if (noOrders) {
    finding('bad', 'صرف من غير ولا أوردر في المتجر — غالباً المنتج متسجل باسمين أو الحملات مربوطة غلط.');
    act({ priority: 'عالية', title: 'راجع دمج المنتج وربط الحملات', problem: 'صرف من غير أوردرات مسجلة', evidence: `${fmt(now.spend)} ج صرف، ${fmt(now.purchases)} مشتريات حسب Meta، و0 أوردر في المتجر`, expected: 'أرقام صحيحة قبل أي قرار', confidence: 'عالية', risk: 'لا يوجد', approval: false, href: 'ai-media-buyer.html#products' });
  }
  if (winners.length) {
    finding('good', `${winners.length} حملة شغالة النهارده بتكلفة أقل من الحد بوضوح.`);
    act({ priority: 'متوسطة', title: `توسيع محسوب (+20%) لـ ${winners.length} حملة`, problem: 'فرصة توسع', evidence: winners.slice(0, 3).map((c) => `${c.name}: CPA النهارده ${fmt(c.today.spend / c.today.purchases)} ج`).join('، '), expected: 'طلبات أكتر بنفس الكفاءة تقريباً', confidence: 'متوسطة', risk: 'التكلفة ممكن ترتفع بعد الزيادة', href: 'ai-media-buyer.html#scale' });
  }
  if (cpa !== null && cpa > ceiling) finding('bad', `تكلفة الأوردر المسجل ${fmt(cpa)} ج أعلى من الحد ${fmt(ceiling)} ج.`);
  else if (cpa !== null) finding('good', `تكلفة الأوردر المسجل ${fmt(cpa)} ج تحت الحد ${fmt(ceiling)} ج.`);

  if (funnel.cancelRate !== null && funnel.cancelRate >= 0.2) {
    finding('bad', `معدل الإلغاء ${fmt(funnel.cancelRate * 100)}% من الأوردرات اللي ليها نتيجة.`);
    act({ priority: 'عالية', title: 'حقق في أسباب الإلغاء وحسّن التأكيد', problem: 'إلغاء مرتفع', evidence: `${fmt(funnel.cancelled)} أوردر ملغي`, expected: 'تسليم أعلى', confidence: 'متوسطة', risk: 'محتاج متابعة من فريق التأكيد', approval: false, href: 'easy-orders.html' });
  }
  if (funnel.deliveryRate !== null && funnel.deliveryRate < 0.7) {
    finding('bad', `نسبة التسليم ${fmt(funnel.deliveryRate * 100)}% — المشكلة في التسليم مش في الإعلان بس.`);
    act({ priority: 'عالية', title: 'راجع أداء شركة الشحن', problem: 'تسليم ضعيف', evidence: `اتسلم ${fmt(funnel.delivered)} من ${fmt(funnel.eligibleShipped)} شحنة ليها نتيجة`, expected: 'مرتجعات أقل', confidence: 'متوسطة', risk: 'محتاج بيانات أسباب من الشركة', approval: false, href: '#import' });
  }
  if (profit.state === 'INCOMPLETE') {
    finding('warn', `مقدرش أقول كسبان ولا خسران: ناقص ${profit.missing.join(' و')}.`);
    act({ priority: 'عالية', title: 'اكمل تكلفة المنتج ونتايج الشحن', problem: 'الربحية غير محسوبة', evidence: `ناقص: ${profit.missing.join('، ')}`, expected: 'قرار مبني على ربح حقيقي', confidence: 'عالية', risk: 'لا يوجد', approval: false, href: '#costs' });
  } else if (profit.net < 0) finding('bad', `المنتج خسران ${fmt(-profit.net)} ج في الفترة${profit.state === 'ESTIMATED' ? ' (تقدير)' : ''}.`);
  if (nameShare >= 0.3) {
    finding('warn', `${fmt(nameShare * 100)}% من الصرف من حملات مربوطة بالاسم بس — راجع الربط.`);
    act({ priority: 'متوسطة', title: 'أكد ربط الحملات بالمنتج', problem: 'ربط غير مؤكد', evidence: `${fmt(nameShare * 100)}% من الصرف بالاسم`, expected: 'أرقام أدق', confidence: 'عالية', risk: 'لا يوجد', approval: false, href: 'ai-media-buyer.html#products' });
  }

  let verdict;
  if (!(now.spend > 0)) verdict = { tone: 'info', title: 'مفيش نشاط', text: 'مفيش صرف في الفترة.' };
  else if (noOrders) verdict = { tone: 'bad', title: 'محتاج مراجعة', text: 'فيه صرف ومفيش أوردرات مسجلة للمنتج.' };
  else if (profit.state === 'INCOMPLETE') verdict = cpa !== null && cpa <= ceiling
    ? { tone: 'warn', title: 'الإعلان كويس — الربح مش مؤكد', text: 'تكلفة الأوردر تحت الحد، بس الربحية ناقصها بيانات.' }
    : { tone: 'bad', title: 'محتاج مراجعة', text: 'تكلفة الأوردر مرتفعة والربحية ناقصها بيانات.' };
  else if (profit.net > 0) verdict = { tone: 'good', title: profit.state === 'ESTIMATED' ? 'المنتج رابح (تقديرياً)' : 'المنتج رابح', text: `هامش الربح ${fmt(profit.margin, 1)}%.` };
  else verdict = { tone: 'bad', title: profit.state === 'ESTIMATED' ? 'المنتج خسران (تقديرياً)' : 'المنتج خسران', text: 'التكاليف أكبر من الإيراد.' };

  const order = { 'عالية': 0, 'متوسطة': 1, 'منخفضة': 2 };
  actions.sort((a, b) => order[a.priority] - order[b.priority]);
  return { verdict, findings: findings.slice(0, 8), actions: actions.slice(0, 6) };
}
