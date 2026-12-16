// Pure checks of «تحليل المنتجات» calculations (no database).  node src/scripts/productAnalyticsTest.js
import { normalizeShipmentStatus as norm, outcomeOf, funnelOf, reasonsOf, profitOf, diagnose, sumAds, adMetrics, NO_REASON } from '../services/amb/productAnalyticsMath.js';
import { guessMapping, toRecords } from '../services/amb/productAnalyticsSheet.js';
import { dbStore } from '../services/amb/productAnalyticsStore.js';
import { createShelf } from '../services/amb/productAnalyticsShelf.js';
import { campaignState, cairoDay } from '../services/amb/productAnalyticsMath.js';
import { checkRequest } from '../services/access/access.js';
import { accessLevel } from '../../../js/nav-config.js';

let passed = 0, failed = 0;
const is = (name, got, want) => { const a = JSON.stringify(got), b = JSON.stringify(want); if (a === b) passed += 1; else { failed += 1; console.log(`FAIL ${name}: got ${a}, want ${b}`); } };

is('delivered ar', norm('تم التسليم'), 'DELIVERED');
is('delivered en', norm('Delivered'), 'DELIVERED');
is('not delivered', norm('لم يتم التسليم'), 'FAILED_ATTEMPT');
is('not delivered en', norm('not delivered'), 'FAILED_ATTEMPT');
is('out for delivery is not delivered', norm('Out for delivery'), 'IN_TRANSIT');
is('awaiting delivery is not delivered', norm('awaiting delivery'), 'NEW');
is('returned after delivery', norm('مرتجع بعد التسليم'), 'RETURNED_AFTER_DELIVERY');
is('rto', norm('RTO'), 'RETURNED');
is('refused', norm('رفض الاستلام'), 'REJECTED');
is('cancelled', norm('canceled'), 'CANCELLED');
is('postponed', norm('مؤجل'), 'POSTPONED');
is('pending is new', norm('pending'), 'NEW');
is('gibberish', norm('xyz'), 'UNKNOWN');

const order = (over = {}, events) => { const o = { order_id: 'a', date: '2026-12-01', status: 'PENDING', quantity: 1, value: 1000, share: 1, ...over }; o.outcome = outcomeOf(o, events); return o; };
is('PENDING is not evidence', order().outcome.known, false);
const late = order({}, [{ status: 'DELIVERED', date: '2026-12-09' }, { status: 'SHIPPED', date: '2026-12-03' }]); // delayed COD delivery, rows out of order
is('events sorted by date', [late.outcome.current, late.outcome.delivered, late.outcome.deliveredDate], ['DELIVERED', true, '2026-12-09']);
const back = order({ order_id: 'b' }, [{ status: 'DELIVERED', date: '2026-12-03' }, { status: 'RETURNED_AFTER_DELIVERY', date: '2026-12-08' }]);
is('returned after delivery: delivered once, not finally', [back.outcome.deliveredOnce, back.outcome.delivered, back.outcome.returned], [true, false, true]);
const cancelled = order({ order_id: 'c' }, [{ status: 'CANCELLED', reason: 'السعر مرتفع' }]);
const rejected = order({ order_id: 'd' }, [{ status: 'REJECTED' }]);
const moving = order({ order_id: 'e' }, [{ status: 'IN_TRANSIT' }]);
const all = [late, back, cancelled, rejected, moving, order({ order_id: 'f' })];
const f = funnelOf(all);
is('funnel', [f.recorded, f.withData, f.confirmed, f.shipped, f.delivered, f.deliveredOnce, f.cancelled, f.returned, f.eligibleShipped], [6, 5, 4, 4, 1, 2, 1, 2, 3]);
is('delivery + return rate over finished shipments', [f.deliveryRate, f.returnRate, f.cancelRate], [1 / 3, 2 / 3, 1 / 5]);
is('no data at all is null, not zero', funnelOf([order()]).delivered, null);
const r = reasonsOf(all);
is('reasons only as recorded', [r.total, r.rows.map((x) => [x.reason, x.count])], [3, [[NO_REASON, 2], ['السعر مرتفع', 1]]]);

is('no cost = no profit number', (() => { const p = profitOf({ orders: all, spend: 100 }); return [p.state, p.net, p.revenue]; })(), ['INCOMPLETE', null, null]);
is('cost but no outcomes and no rate = incomplete', profitOf({ orders: [order()], spend: 100, costs: { unitCost: 100 } }).state, 'INCOMPLETE');
const est = profitOf({ orders: [order(), order({ order_id: 'g' })], spend: 100, costs: { unitCost: 200, expectedDeliveryRate: 50 } });
is('estimate is labelled and simple', [est.state, est.revenue, est.net], ['ESTIMATED', 1000, 700]);
const done = [order({ order_id: 'h', quantity: 2, value: 1000 }, [{ status: 'DELIVERED', date: '2026-12-02', collected: 900, shipFee: 60 }]), order({ order_id: 'i' }, [{ status: 'RETURNED', returnFee: 40 }])];
const real = profitOf({ orders: done, spend: 100, costs: { unitCost: 100, packaging: 10, shipping: 50, codFeePct: 10, other: 5, returnShipping: 30 } });
// 900 collected − 200 goods − 20 packaging − (60 + 50) shipping − 40 return − 90 fee − 5 other − 100 ads
is('actual profit', [real.state, real.revenue, real.net, real.cpaDelivered], ['ACTUAL', 900, 335, 100]);
is('cancelled / undelivered money is never revenue', profitOf({ orders: [cancelled, rejected], spend: 0, costs: { unitCost: 10 } }).revenue, 0);
is('mixed order: only this product share of the fees', profitOf({ orders: [order({ share: 0.5, value: 500 }, [{ status: 'DELIVERED', collected: 1000, shipFee: 60 }])], spend: 0, costs: { unitCost: 100 } }).net, 500 - 100 - 30);
is('cash basis with nothing delivered', profitOf({ orders: [], spend: 50, costs: { unitCost: 1 }, basis: 'cash' }).state, 'INCOMPLETE');

const ads = adMetrics(sumAds([{ spend: 100, impressions: 10000, linkClicks: 200, lpv: 100, purchases: 4 }, { spend: 50, impressions: 5000, linkClicks: 100, lpv: 50, purchases: 1 }]));
is('ad metrics', [ads.ctr, ads.cpm, ads.cr, ads.metaCpa], [2, 10, 3.33, 30]);
is('no impressions, no division', adMetrics(sumAds([])).ctr, null);

const camp = { name: 'x', active: true, via: 'LINK', today: { spend: 100, purchases: 5 } };
const base = { now: ads, prev: ads, funnel: funnelOf([]), profit: { state: 'INCOMPLETE', missing: ['تكلفة القطعة'] }, campaigns: [camp], ceiling: 100, nameShare: 0 };
is('scale suggestion needs store orders', diagnose({ ...base, orders: 0 }).actions.some((a) => a.title.includes('توسيع')), false);
is('scale suggestion needs approval', diagnose({ ...base, orders: 5 }).actions.find((a) => a.title.includes('توسيع'))?.approval, true);

// a Bosta deliveries export: the WhatsApp column must never be taken for the shipment status
const bosta = ['Tracking Number', 'Type', 'WhatsApp Status', 'Business Reference Number', 'Delivery State', 'Exception Reason', 'Delivered at', 'Consignee phone', 'Cod Amount'];
const bm = guessMapping(bosta);
is('bosta columns', [bm.status, bm.type, bm.order, bm.phone, bm.collected, bm.date, bm.reason, bm.tracking].map((i) => bosta[i]), ['Delivery State', 'Type', 'Business Reference Number', 'Consignee phone', 'Cod Amount', 'Delivered at', 'Exception Reason', 'Tracking Number']);
is('only a whatsapp column = no status guessed', guessMapping(['Order', 'WhatsApp Status']).status, undefined);
is('exchange counts neither way', norm('Exchanged & Returned'), 'UNKNOWN');
const map = guessMapping(['كود الاوردر', 'حالة الشحنة', 'المبلغ المحصل', 'سبب']);
is('sheet columns guessed', map, { order: 0, status: 1, reason: 3, collected: 2 });
is('sheet rows mapped', toRecords([['12', 'تم التسليم', '500', '']], map), [{ order: '12', status: 'تم التسليم', reason: '', collected: '500' }]);

// the database store, over a fake settings table
const table = new Map();
const match = (where) => [...table.values()].filter((r) => (where.id.startsWith !== undefined ? r.id.startsWith(where.id.startsWith) : where.id.in.includes(r.id)));
const fake = { settings: {
  findUnique: async ({ where }) => table.get(where.id) || null,
  findMany: async ({ where }) => match(where),
  upsert: async ({ where, create, update }) => { table.set(where.id, { id: where.id, data: table.has(where.id) ? update.data : create.data }); },
  createMany: async ({ data }) => { for (const r of data) if (!table.has(r.id)) table.set(r.id, r); },
  deleteMany: async ({ where }) => { for (const r of match(where)) table.delete(r.id); },
} };
const db = dbStore(fake);
table.set('default', { id: 'default', data: '{"keep":1}' });
await db.saveCosts('منتج', { unitCost: 5 });
await db.saveAlias('ب', 'أ');
await db.saveAlias('أ', 'ج');
await db.addShipmentEvents({ o1: [{ status: 'SHIPPED', raw: 'x' }] });
await db.addShipmentEvents({ o1: [{ status: 'SHIPPED', raw: 'x' }, { status: 'DELIVERED', raw: 'y' }], o2: [{ status: 'CANCELLED', raw: 'z' }] });
const ships = await db.getShipments();
is('costs saved per product', await db.getCosts(), { 'منتج': { unitCost: 5 } });
is('aliases never chain', await db.getAliases(), { 'ب': 'ج', 'أ': 'ج' });
is('status history appended, re-import adds nothing', [ships.o1.events.map((e) => e.status), ships.o2.events.length], [['SHIPPED', 'DELIVERED'], 1]);
await db.clearShipments();
is('clearing the sheet keeps everything else', [Object.keys(await db.getShipments()).length, table.has('default'), Object.keys(await db.getCosts()).length], [0, true, 1]);

// «صلاحيات التابات»: hidden money on the home page closes this page too
const staff = (tabs) => ({ role: 'ADMIN', permissions: { access: { tabs } } });
is('open for an unrestricted account', checkRequest(staff({}), 'GET', '/api/product-analytics/products'), null);
for (const k of ['dashboard.profit', 'dashboard.orders', 'dashboard.total', 'dashboard', 'productanalytics']) is(`closed when ${k} is hidden`, checkRequest(staff({ [k]: 'hidden' }), 'GET', '/api/product-analytics/product/1')?.code, 'TAB_HIDDEN');
is('view only cannot save', checkRequest(staff({ productanalytics: 'view' }), 'POST', '/api/product-analytics/costs/1')?.code, 'VIEW_ONLY');
is('the owner is never restricted', checkRequest({ is_owner: true, ...staff({ 'dashboard.profit': 'hidden' }) }, 'GET', '/api/product-analytics/products'), null);
is('the sidebar follows the same rule', [accessLevel('productanalytics', staff({ 'dashboard.total': 'hidden' })), accessLevel('productanalytics', staff({}))], ['hidden', 'full']);

// the kept answer: never an unanswered request, never a blank after the first calculation
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };
const shelf = createShelf({ waitMs: 20, retryMs: 60_000 });
let builds = 0, kept = null;
const g1 = gate();
const opts = (g) => ({ build: async () => { builds += 1; await g.p; return { n: builds }; }, save: async (a) => { kept = a; }, load: async () => null });
is('a slow first calculation says so', (await shelf.get('k', opts(g1))).pending, true);
is('asking again does not start a second one', [(await shelf.get('k', opts(g1))).pending, builds], [true, 1]);
g1.open(); await new Promise((r) => setTimeout(r, 30));
const ready = await shelf.get('k', opts(g1));
is('then the answer, saved', [ready.n, ready.refreshing, kept.data.n, builds], [1, false, 1, 1]);
shelf.markStale();
const g2 = gate();
const old = await shelf.get('k', opts(g2));
is('after a change the old answer shows while recalculating', [old.n, old.refreshing], [1, true]);
g2.open(); await new Promise((r) => setTimeout(r, 30));
is('and then the new one', (await shelf.get('k', opts(g2))).n, 2);
const restarted = createShelf({ waitMs: 20 });
const g3 = gate();
const fromDisk = await restarted.get('k', { build: async () => { await g3.p; return { n: 9 }; }, load: async () => ({ data: { n: 7 }, at: Date.now() - 3_600_000 }) });
is('after a restart the saved answer shows at once', [fromDisk.n, fromDisk.refreshing], [7, true]);
g3.open(); await new Promise((r) => setTimeout(r, 30));
restarted.markStale();
await restarted.get('k', { build: async () => { throw new Error('db down'); } }); await new Promise((r) => setTimeout(r, 30));
const afterFail = await restarted.get('k', { build: async () => ({ n: 100 }) });
is('a failed recalculation keeps the last answer and backs off', [afterFail.n, afterFail.refreshFailed, afterFail.refreshing], [9, true, false]);
is('with nothing to show a failure is reported', await createShelf({ waitMs: 50 }).get('x', { build: async () => { throw new Error('boom'); } }).catch((e) => e.message), 'boom');

// running or not: Meta's live answer beats a synced row without a status
const live = { on: new Set(['a', 'b']), known: new Set(['act1']) };
is('switched on at Meta, no synced status', campaignState({ id: 'a', accountId: 'act1', live }), { active: true, status: 'ACTIVE' });
is('synced says ACTIVE but Meta says off', campaignState({ id: 'z', accountId: 'act1', live, syncedStatus: 'ACTIVE', syncedFresh: true }), { active: false, status: 'PAUSED' });
is('account did not answer: the synced row, only when fresh', [campaignState({ id: 'a', accountId: 'act2', live, syncedStatus: 'ACTIVE', syncedFresh: true }).active, campaignState({ id: 'a', accountId: 'act2', live, syncedStatus: 'ACTIVE' }).active], [true, false]);
// the order day is the Cairo day (winter: UTC+2)
is('an order at 23:30 universal time is the next Cairo day', cairoDay('2026-12-12', '2026-12-12T23:30:00Z'), '2026-12-13');
is('midday stays', cairoDay('2026-12-12', '2026-12-12T12:00:00Z'), '2026-12-12');
is('an import keeps its own day', cairoDay('2026-11-01', '2026-12-12T23:30:00Z'), '2026-11-01');

// — hand-typed order journey (until the shipping API is connected)
{
  const { cleanManual, withManual, manualFunnel, hasManual } = await import('../services/amb/productAnalyticsMath.js');
  const typed = cleanManual({ manualOrders: '100', manualConfirmed: '80', manualShipped: '75', manualDelivered: '60', manualReturned: '15', manualCancelled: '20', unitCost: '5' });
  is('manual numbers are kept as typed (cost fields are not mixed in)', typed, { manualOrders: 100, manualConfirmed: 80, manualShipped: 75, manualDelivered: 60, manualReturned: 15, manualCancelled: 20 });
  is('an empty form is simply nothing', cleanManual({ manualOrders: '', manualDelivered: '' }), {});
  const refused = (input) => { try { cleanManual(input); return false; } catch (e) { return e.status === 400; } };
  is('contradicting numbers are refused', [refused({ manualDelivered: 5 }), refused({ manualOrders: 10 }), refused({ manualOrders: 10, manualDelivered: 11 }), refused({ manualOrders: 10, manualShipped: 5, manualDelivered: 4, manualReturned: 3 }), refused({ manualOrders: 10, manualDelivered: 8, manualCancelled: 3 }), refused({ manualOrders: 10, manualDelivered: 2.5 })], [true, true, true, true, true, true]);
  const c = withManual({ unitCost: 100, shipping: 50, returnShipping: 40, expectedDeliveryRate: 90, ...typed });
  is('the typed shares become the estimate rates (and beat a single typed percentage)', [c.expectedDeliveryRate, c.expectedReturnRate], [60, 15]);
  const fn = manualFunnel(200, c);
  is('the journey of a period = the typed shares scaled to its orders', [fn.recorded, fn.confirmed, fn.shipped, fn.delivered, fn.returned, fn.cancelled, fn.deliveryRate, fn.cancelRate], [200, 160, 150, 120, 30, 40, 0.8, 0.2]);
  is('a stage that was not typed stays empty, never zero', [manualFunnel(50, { manualOrders: 100, manualDelivered: 60 }).confirmed, manualFunnel(50, { manualOrders: 100, manualDelivered: 60 }).returned, hasManual({ manualOrders: 100 })], [null, null, false]);
  const orders = Array.from({ length: 10 }, (_, i) => order({ order_id: 'm' + i, value: 500 }));
  const p = profitOf({ orders, spend: 1000, costs: c });
  is('profit from manual numbers is an ESTIMATE and says whose numbers it uses', [p.state, p.delivered, p.revenue, /أرقامك اليدوية/.test(p.note)], ['ESTIMATED', 6, 3000, true]);
  is('profit = revenue − goods − shipping − returns − ads', p.net, 3000 - 6 * 100 - 10 * 0.75 * 50 - 10 * 0.15 * 40 - 1000);
  is('still no profit without the unit cost', profitOf({ orders, spend: 1000, costs: withManual({ ...typed }) }).state, 'INCOMPLETE');
}

console.log(`productAnalyticsTest: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
