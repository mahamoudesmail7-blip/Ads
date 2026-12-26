// 🧪 «تسليم وربحية الحملات»: the pure parts — column guessing, dates, attribution by campaign id only, order↔shipment linking, rates with their
// denominators, profit that refuses to guess, and the rule-based analysis. No database, no network.
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const M = await import(pathToFileURL(join(__dirname, '../services/amb/campaignDeliveryMath.js')).href);
const { checkRequest } = await import(pathToFileURL(join(__dirname, '../services/access/access.js')).href);
const { accessLevel } = await import(pathToFileURL(join(__dirname, '../../../js/nav-config.js')).href);
const { fileStore } = await import(pathToFileURL(join(__dirname, '../services/amb/campaignDeliveryStore.js')).href);
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 200) : ''}`); } };

console.log('columns / kind');
const eo = ['ID', 'Status', 'FullName', 'Phone', 'Total Cost', 'Product Name', 'Quantity', 'CreatedAt', 'Utm Source', 'Utm Campaign', 'Payment Status', 'Order ID', 'External Order ID'];
const gm = M.guessColumns(eo, M.ORDER_FIELDS);
ok('Easy Orders export: «Order ID» (not «ID» / «External Order ID») is the order id', gm.id === 11, JSON.stringify(gm));
ok('Utm Campaign is the campaign column, Status (not Payment Status) is the status', gm.campaign === 9 && gm.status === 1);
ok('a name column is never mapped (no personal data is read)', !Object.values(gm).includes(2));
const bosta = ['Tracking Number', 'Type', 'Created At', 'Delivery State', 'Delivered at', 'Consignee Name', 'Consignee phone', 'Cod Amount', 'Latest Exception Reason', 'WhatsApp Status', 'Business Reference Number'];
ok('kind: Easy Orders file → orders', M.detectKind(eo) === 'orders');
ok('kind: Bosta file → shipments', M.detectKind(bosta) === 'shipments');
const gs = M.guessColumns(bosta, M.SHIP_FIELDS);
ok('Bosta: Delivery State (not WhatsApp Status) is the status', gs.status === 3, JSON.stringify(gs));
ok('kind: unknown headers → null', M.detectKind(['a', 'b', 'c']) === null);

console.log('dates');
ok('a Date is read as a CAIRO day (22:30 UTC = next day)', M.dayOf(new Date('2026-12-24T22:30:00Z')) === '2026-12-25');
ok('dd-mm-yyyy', M.dayOf('25-12-2026, 10:00:00', 'dmy') === '2026-12-25');
ok('mm-dd-yyyy', M.dayOf('12-25-2026, 10:00:00', 'mdy') === '2026-12-25');
ok('order detected from the column (a first part above 12 means day first)', M.dateOrderOf(['25-12-2026', '02-10-2026']) === 'dmy');
ok('order detected from the column (a second part above 12 means month first)', M.dateOrderOf(['02-10-2026', '08-31-2026']) === 'mdy');
ok('impossible date → null', M.dayOf('31-13-2026') === null && M.dayOf('') === null);

console.log('attribution — campaign id only');
ok('numeric id is a campaign id', M.campaignIdOf('120258032768070550') === '120258032768070550');
ok('a campaign NAME is not an id', M.campaignIdOf('Copy 1 of LumiMist') === null && M.campaignIdOf('LumiMist _ new 5') === null);
ok('empty / short numbers are not ids', M.campaignIdOf('') === null && M.campaignIdOf('12345') === null);
const rows = [
  ['o1', '120258032768070550', new Date('2026-12-20T10:00:00Z'), 'pending', '01012345678', 500, 'Luma Force', 1, 'fb'],
  ['o1', '120258032768070550', new Date('2026-12-20T10:00:00Z'), 'pending', '01012345678', 500, 'Luma Force', 2, 'fb'],
  ['o2', 'Copy 1 of X', new Date('2026-12-21T10:00:00Z'), 'canceled', '01099999999', 300, 'Other', 1, 'ig'],
  ['', '1', new Date('2026-12-21T10:00:00Z'), 'pending', '', 1, '', 1, ''],
];
const map = { id: 0, campaign: 1, createdAt: 2, status: 3, phone: 4, total: 5, product: 6, quantity: 7, source: 8 };
const p = M.parseOrderRows(rows, map);
ok('an order with two item lines is ONE order', p.orders.size === 2 && p.duplicates === 1 && p.orders.get('o1').q === 3);
ok('a line without an id is invalid, not guessed', p.invalid === 1);
ok('campaign name text stays unattributed', p.orders.get('o2').c === null);
ok('phone is stored as a hash, never as digits', /^[0-9a-f]{12}$/.test(p.orders.get('o1').p) && !JSON.stringify(p.orders.get('o1')).includes('0101234'));
ok('status words are normalised (canceled → CANCELLED, pending → NEW)', p.orders.get('o2').s === 'CANCELLED' && p.orders.get('o1').s === 'NEW');
ok('in_delivery is SHIPPED, not delivered', M.stageOf('in_delivery') === 'SHIPPED');

console.log('shipments');
const srows = [
  ['T1', 'SEND', '12-20-2026, 10:00', 'Delivered', '12-21-2026, 12:00', '01012345678', 450, ''],
  ['T2', 'SEND', '12-21-2026, 10:00', 'Returned', '', '01099999999', 0, 'Customer refuses'],
  ['T3', 'CUSTOMER_RETURN_PICKUP', '12-22-2026, 10:00', 'Returned', '', '01012345678', 0, ''],
  ['T1', 'SEND', '12-20-2026, 10:00', 'Delivered', '', '01012345678', 450, ''],
];
const sm = { tracking: 0, type: 1, created: 2, status: 3, delivered: 4, phone: 5, cod: 6, reason: 7 };
const sp = M.parseShipmentRows(srows, sm);
ok('only forward shipments count; pick-ups of returns are ignored', sp.ships.size === 2 && sp.ignored === 1);
ok('a repeated tracking number is a duplicate', sp.duplicates === 1);
ok('month-first dates read right', sp.ships.get('T1').c === '2026-12-20' && sp.ships.get('T1').dl === '2026-12-21');
ok('status normalised', sp.ships.get('T1').st === 'DELIVERED' && sp.ships.get('T2').st === 'RETURNED');

console.log('order ↔ shipment');
const orders = [
  { i: 'a', d: '2026-12-20', c: 'C1', s: 'NEW', p: 'AAA', v: 500, q: 1, it: [['luma', 1]] },
  { i: 'b', d: '2026-12-20', c: 'C1', s: 'NEW', p: 'AAA', v: 500, q: 1, it: [['luma', 1]] },
  { i: 'c', d: '2026-12-21', c: 'C2', s: 'NEW', p: 'BBB', v: 300, q: 1, it: [] },
  { i: 'd', d: '2026-10-01', c: 'C2', s: 'NEW', p: 'CCC', v: 300, q: 1, it: [] },
];
const ships = [
  { t: 'T1', p: 'AAA', c: '2026-12-21', st: 'DELIVERED', raw: 'Delivered', dl: '2026-12-22', rs: null, cod: 480, o: null },
  { t: 'T2', p: 'BBB', c: '2026-12-22', st: 'RETURNED', raw: 'Returned', dl: null, rs: 'العميل رفض', cod: 0, o: null },
  { t: 'T3', p: 'CCC', c: '2026-12-25', st: 'DELIVERED', raw: 'Delivered', dl: null, rs: null, cod: 1, o: null }, // 85 days after order d: must NOT match
];
const link = M.linkShipments(orders, ships);
ok('a shipment is used by ONE order only (same phone, two orders → one match)', link.size === 2 && (link.has('a') !== link.has('b')));
ok('a shipment months after the order is not its shipment', !link.has('d'));
ok('different phone never matches', link.get('c')?.t === 'T2');
const byId = M.linkShipments([{ i: 'x', d: '2026-12-20', p: null, c: null }], [{ t: 'T9', p: 'ZZZ', c: '2026-12-21', st: 'DELIVERED', o: 'x' }]);
ok('an order id recorded by the courier links directly', byId.get('x')?.t === 'T9');

console.log('rates and denominators');
const mk = (n, stage, fromShip = true) => Array.from({ length: n }, (_, k) => ({ order: { i: `${stage}${k}`, v: 400, q: 1, it: [['luma', 1]], s: 'NEW' }, out: { stage, fromShip, confirmed: true, shipped: !['NEW', 'CANCELLED'].includes(stage), delivered: stage === 'DELIVERED', returned: stage === 'RETURNED', cancelled: stage === 'CANCELLED', pending: stage === 'NEW', reason: stage === 'RETURNED' ? 'رفض' : null, cod: 400 } }));
const d1 = M.deliveryOf([...mk(8, 'DELIVERED'), ...mk(2, 'RETURNED'), ...mk(5, 'NEW', false), ...mk(1, 'CANCELLED', false)]);
ok('delivery rate = delivered ÷ (delivered + returned) = 80%', d1.deliveryRate === 80 && d1.returnRate === 20, JSON.stringify(d1));
ok('cancel rate is over ALL recorded orders (1 of 16)', d1.recorded === 16 && d1.cancelRate === 6.25);
ok('pending is counted separately, never as delivered or failed', d1.pending === 5 && d1.delivered === 8);
ok('coverage = orders with a courier record ÷ recorded (10 of 16)', d1.coverage === 62.5 || d1.coverage === 0.63 || Math.abs(d1.coverage - 0.63) < 0.01, d1.coverage);
const d2 = M.deliveryOf(mk(3, 'DELIVERED'));
ok('fewer than 5 finished shipments → no rate (small sample)', d2.deliveryRate === null && d2.smallSample === true);

const stale = M.deliveryOf(mk(20, 'NEW', false));
ok('all orders still «pending» → no confirmation / cancellation rate (a stale snapshot proves nothing)', stale.cancelRate === null && stale.confirmationRate === null && stale.statusLive === false);

const so = M.deliveryOf([...mk(30, 'DELIVERED')], { successOnly: true });
ok('a courier file with delivered shipments only → NO delivery rate (it would be a fake 100%)', so.deliveryRate === null && so.returnRate === null && so.successOnly === true && so.delivered === 30);

console.log('profit');
const costOf = (k) => (k === 'luma' ? { unitCost: 100, shipping: 40, packaging: 5, returnShipping: 30, codFeePct: 1 } : null);
const good = [...mk(8, 'DELIVERED'), ...mk(2, 'RETURNED')];
const pr = M.profitOf({ rows: good, spend: 1000, costOf });
ok('full data → real profit', pr.state === 'ACTUAL' && typeof pr.net === 'number', JSON.stringify(pr));
// revenue 8×400=3200 ; cogs 800 ; shipping 10×40=400 ; packaging 50 ; returns 2×30=60 ; cod 32 ; ads 1000 → 858
ok('profit arithmetic: 3200 − 800 − 400 − 50 − 60 − 32 − 1000 = 858', pr.net === 858, pr.net);
const noCost = M.profitOf({ rows: good, spend: 1000, costOf: () => null });
ok('no product cost → NO profit number, says what is missing', noCost.state === 'INCOMPLETE' && noCost.net === null && noCost.missing.some((m) => m.includes('تكلفة')));
const lowCov = M.profitOf({ rows: [...mk(8, 'DELIVERED'), ...mk(40, 'NEW', false)], spend: 1000, costOf });
ok('shipment coverage below 80% → NO profit number', lowCov.state === 'INCOMPLETE' && lowCov.net === null);

console.log('reasons');
const rs = M.reasonsOf([...mk(3, 'RETURNED'), ...mk(1, 'CANCELLED', false)]);
ok('reasons come only from what the courier recorded; the rest is «سبب غير مسجل»', rs.total === 4 && rs.rows[0].reason === 'رفض' && rs.rows[0].count === 3 && rs.rows[1].reason === 'سبب غير مسجل');

console.log('analysis');
const camp = (over) => ({ meta: { spend: 2000, impressions: 60000, frequency: 1.5, ctr: 1.5, lpv: 1500, cr: 2, purchases: 20 }, delivery: { recorded: 20, fromShip: 0, coverage: 0, deliveryRate: null, cancelRate: 5, results: 0, delivered: 0 }, profit: { state: 'INCOMPLETE', missing: ['تكلفة القطعة'] }, ...over });
ok('almost no data → «بيانات قليلة», nothing recommended', M.analyse({ meta: { spend: 20, impressions: 100 }, delivery: { recorded: 0, coverage: null }, profit: null }).verdict === 'NO_DATA');
const a1 = M.analyse(camp({}), { medianCpa: 100, medianCtr: 1.2 });
ok('missing courier data / profit is stated, not hidden', a1.missing.length >= 2 && a1.evidence.length >= 3);
ok('a verdict never claims profit it cannot know', a1.verdict !== 'SCALE_CANDIDATE');
const a2 = M.analyse(camp({ profit: { state: 'ACTUAL', net: -500 }, delivery: { recorded: 20, fromShip: 20, coverage: 1, deliveryRate: 75, cancelRate: 5, results: 20, delivered: 15 } }), { medianCpa: 100 });
ok('real loss → review / stop suggestion with the number', a2.verdict === 'REVIEW_STOP' && a2.plan.join(' ').includes('500'));
const a3 = M.analyse(camp({ profit: { state: 'ACTUAL', net: 3000 }, delivery: { recorded: 20, fromShip: 20, coverage: 1, deliveryRate: 85, cancelRate: 5, results: 20, delivered: 17 } }), { medianCpa: 160 });
ok('profitable + cheaper than the account median + good delivery → scale candidate', a3.verdict === 'SCALE_CANDIDATE');
ok('the analysis only advises (a note says nothing changes in Meta)', /مفيش حاجة بتتغيّر/.test(a3.note));

console.log('access + store');
const staff = (tabs) => ({ role: 'ADMIN', permissions: { access: { tabs } } });
ok('open for an unrestricted account', checkRequest(staff({}), 'GET', '/api/campaign-delivery/campaigns') === null);
for (const k of ['dashboard.profit', 'dashboard.orders', 'dashboard.total', 'campaigndelivery']) ok(`closed when ${k} is hidden`, checkRequest(staff({ [k]: 'hidden' }), 'GET', '/api/campaign-delivery/campaigns')?.code === 'TAB_HIDDEN');
ok('view only cannot import', checkRequest(staff({ campaigndelivery: 'view' }), 'POST', '/api/campaign-delivery/import')?.code === 'VIEW_ONLY');
ok('the sidebar follows the same rule', accessLevel('campaigndelivery', staff({ 'dashboard.total': 'hidden' })) === 'hidden' && accessLevel('campaigndelivery', staff({})) === 'full');
const os = await import('node:os'), fsp = await import('node:fs/promises'), pth = await import('node:path');
const tmp = pth.join(os.tmpdir(), `cd-test-${process.pid}.json`);
const st = fileStore(tmp);
await st.putOrders('2026-12', { a: { i: 'a' } }); await st.addHistory({ at: 'x' });
ok('file store keeps months apart and returns only the months asked', Object.keys(await st.getOrders(['2026-12', '2026-11'])).join() === '2026-12' && (await st.getHistory()).length === 1);
await new Promise((r) => setTimeout(r, 200));
ok('the file store is written to disk', JSON.parse(await fsp.readFile(tmp, 'utf8')).o['2026-12'].a.i === 'a');
await fsp.rm(tmp, { force: true });

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
