// 🧪 Daily Tasks (تاسكات اليوم) — the product-level builder (scale / fix / test / mix), fair distribution PER BUCKET, roll-over, auto-resolve, permissions, activity log, numbers, scheduler.
//   node src/scripts/dailyTasksTest.js     (no database needed: the settings rows are an in-memory map)
import './_testGuard.js'; // the isolated-test-database guard must be the FIRST import (see testGuardTest)
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);
const { prisma } = await imp('../prisma.js');
const mem = new Map();
Object.defineProperty(prisma, 'settings', { configurable: true, value: {
  findUnique: async ({ where }) => (mem.has(where.id) ? { id: where.id, data: mem.get(where.id) } : null),
  upsert: async ({ where, create, update }) => { mem.set(where.id, mem.has(where.id) ? update.data : create.data); return {}; },
  findMany: async ({ where }) => { const id = where.id; return [...mem.entries()].filter(([k]) => (id.startsWith ? k.startsWith(id.startsWith) : (k >= id.gte && k <= id.lte))).map(([k, v]) => ({ id: k, data: v })); },
} });
const C = await imp('../services/dailyTasks/core.js'); const SM = await imp('../services/dailyTasks/smart.js'); const G = await imp('../services/dailyTasks/generators.js'); const E = await imp('../services/dailyTasks/engine.js'); const SC = await imp('../services/dailyTasks/scheduler.js');
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 300) : ''}`); } };
const rejects = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
const members = (n) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, name: `P${i}`, active: true, off: [] }));
const task = (o = {}) => C.makeTask({ type: o.type || 'ZERO_ORDERS', category: o.category, key: o.key || `k${Math.random()}`, title: o.title || 't', priority: o.priority || 'MED', product: o.product || null }, { date: '2026-11-09' });

// campaign-row factory (the shape campaignQuery.buildRows returns, only the fields the builder reads)
const row = (o) => { const spend3 = o.spend3 ?? 0; const orders3 = o.orders3 === undefined ? 0 : o.orders3; return { campaignId: o.id, name: o.name || `${o.product} - Test`, productId: o.pid === undefined ? null : o.pid, productName: o.pid === undefined || o.pid === null ? null : o.product, status: 'ACTIVE', dataFresh: true, lastSeenAt: '2026-11-09T10:00:00.000Z', today: { spend: o.spendToday ?? 0, orders: o.ordersToday === undefined ? 0 : o.ordersToday }, period: { spend: spend3, orders: orders3, cpa: orders3 > 0 ? Math.round(spend3 / orders3) : null }, cpa: { d3: o.cpa ?? null, d7: o.cpa ?? null }, cpaVsLimits: o.vs || 'WITHIN_TARGET', limits: o.limits || {}, stock: o.stock === undefined ? { status: 'OK', current: 200 } : o.stock, winner: { status: o.winner ? 'WINNER' : 'UNKNOWN' }, pendingDecision: o.decision ? { action: o.decision, status: o.decisionStatus || 'PREPARED' } : null }; };
const baseRows = () => [
  row({ id: 'c1', pid: 1, product: 'كاب الليزر', winner: true, cpa: 38, spend3: 400, orders3: 10 }), row({ id: 'c1b', pid: 1, product: 'كاب الليزر', winner: true, cpa: 41, spend3: 200, orders3: 5 }),
  row({ id: 'c2', pid: 2, product: 'فرشاة', winner: true, cpa: 70, spend3: 350, orders3: 5 }),
  row({ id: 'c3', pid: 3, product: 'قصافة', spendToday: 400, ordersToday: 0, spend3: 500, orders3: 1, stock: { status: 'OK', current: 300 } }),
  row({ id: 'c4', pid: 4, product: 'نضارة', spendToday: 120, ordersToday: 1, spend3: 600, orders3: 4, vs: 'ABOVE_HARDSTOP', limits: { hardStop: 90 }, cpa: 150 }),
  row({ id: 'c5', pid: 5, product: 'منفاخ', spendToday: 60, ordersToday: 2, spend3: 300, orders3: 5, cpa: 60, stock: { status: 'OK', current: 120 } }),
  row({ id: 'c6', pid: 6, product: 'سماعة', winner: true, cpa: 40, spend3: 200, orders3: 5, stock: { status: 'OUT_OF_STOCK', current: 0 }, spendToday: 80, ordersToday: 1 }),
  row({ id: 'c7', pid: 7, product: 'حلة', spend3: 100, orders3: 1, decision: 'PAUSE' }),
];
const cards = [{ decisionStatus: 'PENDING', sourceCampaignId: 'c1', sourceCampaignName: 'كاب الليزر - Test 3', displayName: 'كاب الليزر', productName: 'كاب الليزر', orders: 9, cpa: 38, spend: 340, adAccountId: 'act_1' }, { decisionStatus: 'FAILED', sourceCampaignId: 'cx', displayName: 'Face-Heir', lastHint: { title: 'Meta throttle', action: 'استنى 20 دقيقة وكمّل' } }];
const funds = [{ id: 'act_9', name: 'Ahmed Samy', accountId: 'act_9', balanceText: '800 ج' }];
const O = SM.SMART_DEFAULTS;

console.log('\n1. SCALE — one task per working product, built from the product’s economics');
{
  const sp = SM.scalePlan(38, O); ok('cost per order ≤ 50 → «كوستة حلوة» → FOUR scales of 500, ABO/CBO alternating', sp.strong && sp.plan.length === 4 && sp.plan.every((p) => p.budget === 500) && sp.plan.map((p) => p.mode).join() === 'ABO,CBO,ABO,CBO');
  const sn = SM.scalePlan(70, O); ok('a pricier one → TWO scales: 500 ABO + 500 CBO', !sn.strong && sn.plan.map((p) => `${p.mode}${p.budget}`).join() === 'ABO500,CBO500');
  ok('no CPA known → the cautious two-scale plan', SM.scalePlan(null, O).plan.length === 2);
  const groups = SM.groupByProduct(baseRows()); const { tasks } = SM.scaleTasks(groups, cards, O);
  ok('one task per product even with two campaigns of the same product', tasks.filter((t) => t.product.id === 1).length === 1 && tasks.length === 2, tasks.map((t) => t.title));
  const t1 = tasks.find((t) => t.product.id === 1); const t2 = tasks.find((t) => t.product.id === 2);
  ok('the strong one says 4 scales × 500 and lists each scale as a step', /4 اسكيلات/.test(t1.title) && /500/.test(t1.title) && t1.steps.filter((s) => /^اعمل اسكيل/.test(s)).length === 4 && t1.priority === 'HIGH');
  ok('the normal one says ABO 500 + CBO 500 in a single task', /ABO بـ500 ج و CBO بـ500 ج/.test(t2.title) && t2.steps.filter((s) => /^اعمل اسكيل/.test(s)).length === 2);
  ok('the reason is written for a person: numbers + why (orders, cost per order, strong → «نكبّر بقوة»)', /جابت 10 أوردر \(حسب Meta\)/.test(t1.why) && /40 ج/.test(t1.why) && /38 ج في آخر 7 أيام/.test(t1.why) && /نكبّر بقوة/.test(t1.why), t1.why);
  ok('a product with NO stock is never scaled (the stock task handles it)', !tasks.some((t) => t.product.id === 6));
  const cheap = SM.scaleTasks(groups, cards, { ...O, scaleBudget: 700 }).tasks[0]; ok('the budget per scale is a setting', cheap.plan.every((p) => p.budget === 700));
}

console.log('\n2. FIX — products that HAVE stock but do not sell · TEST — products that sell and have stock');
{
  const groups = SM.groupByProduct(baseRows()); const sc = SM.scaleTasks(groups, cards, O); const { fixes, tests } = SM.fixTasks(groups, sc.used, O, { zeroLimit: 150, minSpend: 150 });
  const f3 = fixes.find((t) => t.product.id === 3); const f4 = fixes.find((t) => t.product.id === 4);
  ok('spend with no orders → a FIX task that says the stock is there («المشكلة مش في الكمية»)', f3 && f3.type === 'ZERO_ORDERS' && /صرف 400 ج النهارده من غير ولا أوردر \(حسب Meta\)/.test(f3.why) && /300 قطعة/.test(f3.why) && /مش في الكمية/.test(f3.why), f3 && f3.why);
  ok('CPA above the hard-stop limit → a FIX task with both numbers, HIGH', f4 && f4.type === 'CPA' && /150 ج/.test(f4.why) && /90 ج/.test(f4.why) && f4.priority === 'HIGH');
  ok('every fix has concrete steps (3-4) ending with «اكتب في الإثبات» (what was done is sent as the proof)', fixes.every((t) => t.steps.length >= 3 && /الإثبات/.test(t.steps[t.steps.length - 1])));
  ok('a product that is out of stock is NOT a fix (it is a stock job)', !fixes.some((t) => t.product.id === 6));
  ok('a product whose cost per order is above the hard stop (and has stock) → a TEST task: new videos + photos, with its numbers', tests.length === 1 && tests[0].product.id === 4 && /فيديوهات وصور جديدة/.test(tests[0].title) && /150 ج/.test(tests[0].why), tests.map((t) => t.title));
  ok('a product being scaled is not tested; a product with a problem CAN also get a test (problem = what is wrong, test = the new creatives)', !tests.some((t) => [1, 2].includes(t.product.id)) && fixes.some((t) => t.product.id === 4) && tests.some((t) => t.product.id === 4));
  ok('a selling product at a normal cost is NOT given a natural test any more', !tests.some((t) => t.product.id === 5));
  const many = []; for (let i = 0; i < 20; i++) many.push(row({ id: `t${i}`, pid: 100 + i, product: `منتج ${i}`, spend3: 200 + i, orders3: 0 }));
  ok('tests are capped (maxTest) and the biggest spenders without orders come first', SM.fixTasks(SM.groupByProduct(many), new Set(), { ...O, maxTest: 5 }, {}).tests.length === 5 && SM.fixTasks(SM.groupByProduct(many), new Set(), { ...O, maxTest: 5 }, {}).tests[0].product.name === 'منتج 19');
}

console.log('\n2b. accuracy — an unknown is never a zero, no guessing, no overstatement');
{
  const O2 = SM.SMART_DEFAULTS; const fixOf = (rows, cardsX = []) => { const g = SM.groupByProduct(rows); return SM.fixTasks(g, new Set(), O2, { zeroLimit: 150, minSpend: 150 }); };
  const unknownOrders = [row({ id: 'u1', pid: 90, product: 'منتج X', spendToday: 400, ordersToday: null, spend3: 500, orders3: null })];
  ok('orders MISSING (null) never become «بيصرف ومبيجيبش» — no claim without data', fixOf(unknownOrders).fixes.length === 0);
  const partial = [row({ id: 'p1', pid: 91, product: 'منتج Y', spendToday: 300, ordersToday: 0, spend3: 300, orders3: 0 }), row({ id: 'p2', pid: 91, product: 'منتج Y', spendToday: 50, ordersToday: null, spend3: 50, orders3: null })];
  ok('one campaign of the product with unknown orders blocks the zero-orders claim for the whole product', fixOf(partial).fixes.length === 0);
  const noStock = fixOf([row({ id: 's1', pid: 92, product: 'منتج Z', spendToday: 400, ordersToday: 0, spend3: 500, orders3: 0, stock: { status: 'STOCK_UNKNOWN', current: null } })]).fixes[0];
  ok('stock unknown → the task says so and does NOT claim «المشكلة مش في الكمية»', noStock && /مش معروف/.test(noStock.why) && !/مش في الكمية/.test(noStock.why) && noStock.facts.some((f) => f.l === 'المخزون' && f.v === 'غير معروف'));
  const unl = SM.groupByProduct([row({ id: 'k1', pid: null, product: 'كاب', name: 'كاب الليزر - Test 1', spend3: 100, orders3: 2 }), row({ id: 'k2', pid: null, product: 'كاب', name: 'كاب الليزر - Test 2', spend3: 100, orders3: 2 })]);
  ok('campaigns NOT linked to a product are never merged by name — each stays its own campaign, named exactly', unl.size === 2 && [...unl.values()].every((g) => g.linked === false && /^كاب الليزر - Test \d$/.test(g.name)));
  const cpaRows = [row({ id: 'a1', pid: 93, product: 'منتج W', spend3: 600, orders3: 4, vs: 'ABOVE_HARDSTOP', limits: { hardStop: 90 }, cpa: 150 }), row({ id: 'a2', pid: 93, product: 'منتج W', spend3: 600, orders3: 12, cpa: 50 })];
  const cp = fixOf(cpaRows).fixes[0];
  ok('CPA task quotes the OFFENDING campaign’s own CPA (150), not an average with a healthy one (≈ 75)', cp && /150 ج/.test(cp.why) && !/75 ج/.test(cp.why) && /منتج W - Test/.test(cp.why));
  const tiny = fixOf([row({ id: 'm1', pid: 94, product: 'منتج V', spend3: 100, orders3: 1, vs: 'ABOVE_HARDSTOP', limits: { hardStop: 90 }, cpa: 100 })]);
  ok('a campaign that spent less than the minimum is not judged on its CPA (noise)', tiny.fixes.length === 0);
  const groupsW = SM.groupByProduct([row({ id: 'w1', pid: 95, product: 'منتج Q', winner: true, spend3: 400, orders3: 8, cpa: 30 })]);
  const flat = row({ id: 'w2', pid: 96, product: 'منتج R', winner: true, spend3: 600, orders3: 10 }); flat.cpa = { d3: 40, d7: 80 }; // flattering 3-day CPA, bad 7-day CPA
  const sc2 = SM.scaleTasks(SM.groupByProduct([flat]), [], O2).tasks[0];
  ok('the scale size is judged on the WORSE of the 3-day / 7-day CPA (never the flattering one), and both are shown', sc2.plan.length === 2 && /60 ج للأوردر/.test(sc2.why) && /80 ج في آخر 7 أيام/.test(sc2.why), sc2.why);
  const dec = SM.mixTasks(SM.groupByProduct([row({ id: 'd1', pid: 97, product: 'منتج D', decision: 'PAUSE', decisionStatus: 'APPROVED' }), row({ id: 'd2', pid: 98, product: 'منتج E', decision: 'PAUSE', decisionStatus: 'BLOCKED' }), row({ id: 'd3', pid: 99, product: 'منتج F', decision: 'SCALE_UP', decisionStatus: 'PREPARED' })]), {});
  ok('only decisions that really WAIT for a review (PREPARED) become «مستنية موافقتك» — approved / blocked ones do not', dec.length === 1 && dec[0].key === 'dec:SCALE_UP');
  ok('an already APPROVED open plan is not a «review» task', SM.mixTasks(new Map(), { plan: { plan_date: 'x', status: 'APPROVED', items: [{ selected: true }] } }).length === 0 && SM.mixTasks(new Map(), { plan: { plan_date: 'x', status: 'PREPARED', items: [{ selected: true }] } }).length === 1);
  const all = SM.buildSmartCandidates({ rows: baseRows(), cards, funds: [], batches: [], plan: null, period: { from: '2026-11-07', to: '2026-11-09' }, asOf: '2026-11-09T10:00:00.000Z' }, {});
  ok('every task carries where its numbers come from (Meta purchases, the 3-day window, the data time)', all.candidates.every((t) => t.meta && t.meta.basis === 'مشتريات Meta' && t.meta.window.from === '2026-11-07' && t.meta.asOf === '2026-11-09T10:00:00.000Z'));
  ok('no task text uses a bare «أوردر» for Meta numbers: every orders sentence says «حسب Meta»', all.candidates.filter((t) => /جاب\S* \d+ أوردر|من غير ولا أوردر/.test(t.why)).every((t) => /حسب Meta/.test(t.why)));
}

console.log('\n3. MIX — everything else the system knows');
{
  const groups = SM.groupByProduct(baseRows()); const mix = SM.mixTasks(groups, { funds, batches: [{ batch_id: 'b1', status: 'NEEDS_INPUT', error: 'لينك الإعلان ناقص', total_copies: 3, source_ad_account_name: 'El Nozha' }], plan: { plan_date: '2026-11-09', items: [{ selected: true }, { selected: true }, { selected: false }] }, failedScales: [cards[1]] });
  const keys = mix.map((t) => t.key); ok('stock, funds, AI-Operator decisions, stuck batch, failed scale, open plan all become tasks', ['stock:p:6', 'funds:act_9', 'dec:PAUSE', 'clone:b1', 'scalefail:cx', 'plan:OPEN:2026-11-09'].every((k) => keys.includes(k)), keys);
  ok('all of them are in the MIX bucket', mix.every((t) => t.category === 'MIX'));
  ok('out of stock + still spending → HIGH and says what to do', mix.find((t) => t.key === 'stock:p:6').priority === 'HIGH' && /وقّف/.test(mix.find((t) => t.key === 'stock:p:6').steps[0]));
  ok('decisions are grouped per action (one task, with the product names)', /AI Operator رشّح إيقاف \(1\)/.test(mix.find((t) => t.key === 'dec:PAUSE').title) && /حلة/.test(mix.find((t) => t.key === 'dec:PAUSE').why));
  const r = G.candidatesFromRoutines([{ id: 'r1', title: 'افحص الرصيد', mode: 'ALL', days: [] }, { id: 'r2', title: 'تقرير', mode: 'SPREAD', days: [1] }], { date: '2026-11-09', dow: 0, members: members(3) });
  ok('routines: «ALL» = a copy for each person, day filter respected, bucket MIX', r.length === 3 && r.every((x) => x.assigneeId && x.category === 'MIX'));
  const all = SM.buildSmartCandidates({ rows: baseRows(), cards, funds, batches: [], plan: null }, { types: { SCALE: true, CLONE: true, OPEN_PLAN: true, TEST: false } });
  ok('turning a source off removes its tasks (TEST off → no test task)', !all.candidates.some((t) => t.type === 'TEST') && all.candidates.some((t) => t.type === 'SCALE'));
}

console.log('\n4. fair distribution — per bucket');
{
  const mk = (cat, i) => task({ key: `${cat}${i}`, category: cat, type: cat === 'SCALE' ? 'SCALE' : cat === 'FIX' ? 'ZERO_ORDERS' : 'STOCK', product: { id: `${cat}${i}`, name: `${cat}${i}` } });
  const ts = [...Array.from({ length: 8 }, (_, i) => mk('SCALE', i)), ...Array.from({ length: 6 }, (_, i) => mk('FIX', i)), ...Array.from({ length: 4 }, (_, i) => mk('MIX', i))];
  C.distribute(ts, { members: members(4), date: '2026-11-09' });
  const per = (cat) => members(4).map((m) => ts.filter((t) => t.category === cat && t.assigneeId === m.id).length);
  ok('8 scale tasks over 4 people → 2 each', per('SCALE').every((n) => n === 2), per('SCALE'));
  ok('6 fix tasks → 1 or 2 each (never one person with the whole bucket)', Math.max(...per('FIX')) - Math.min(...per('FIX')) <= 1, per('FIX'));
  ok('4 mix tasks → 1 each', per('MIX').every((n) => n === 1));
  const tot = members(4).map((m) => ts.filter((t) => t.assigneeId === m.id).length); ok('and the TOTAL is even too (18 → 4/5/5/4 style, ±1)', Math.max(...tot) - Math.min(...tot) <= 1, tot);
  const same = [task({ key: 'a', product: { id: 7, name: 'X' } }), task({ key: 'b', product: { id: 7, name: 'X' } }), task({ key: 'c', product: { id: 7, name: 'X' } }), task({ key: 'd' }), task({ key: 'e' }), task({ key: 'f' })];
  C.distribute(same, { members: members(3), date: '2026-11-09' }); ok('tasks of ONE product (same bucket) go to the same person', new Set(same.slice(0, 3).map((t) => t.assigneeId)).size === 1);
  const carried = [task({ key: 'c1', category: 'SCALE' }), task({ key: 'c2', category: 'SCALE' }), task({ key: 'c3', category: 'SCALE' })]; carried.forEach((t) => { t.assigneeId = 'm0'; });
  const fresh = Array.from({ length: 3 }, (_, i) => task({ key: `f${i}`, category: 'SCALE' })); C.distribute(fresh, { members: members(3), existing: carried, date: '2026-11-09' });
  ok('a person already carrying yesterday’s scale work gets fewer NEW scale tasks', fresh.filter((t) => t.assigneeId === 'm0').length === 0);
  ok('a person on a day off never receives work', C.availableMembers([{ id: 'a', active: true, off: ['2026-11-09'] }, { id: 'b', active: true, off: [] }, { id: 'c', active: false }], '2026-11-09').map((m) => m.id).join() === 'b');
  ok('nobody available → tasks stay unassigned (no crash)', C.distribute([task()], { members: [] })[0].assigneeId === null);
}

console.log('\n5. roll-over, dedupe, auto-resolve (pure)');
{
  const mk = (status, extra = {}) => ({ ...task({ key: `r-${status}${Math.random()}`, title: status }), status, assigneeId: 'm1', ...extra });
  const r = C.rollOver([mk('PENDING'), mk('IN_PROGRESS'), mk('NOT_DONE'), mk('DONE'), mk('CANCELLED'), mk('AUTO_RESOLVED'), mk('PENDING', { carried: true })], { date: '2026-11-10', members: members(3) });
  ok('open + «ماتعملش» come over to the SAME person (carryCount +1, CARRIED); done / cancelled / auto-resolved / already-carried do not', r.carriedIn.map((t) => t.title).sort().join() === 'IN_PROGRESS,NOT_DONE,PENDING' && r.carriedIn.every((t) => t.assigneeId === 'm1' && t.carryCount === 1 && t.source === 'CARRIED'));
  ok('after 3 roll-overs → HIGH; a person who left → unassigned', C.rollOver([{ ...mk('PENDING'), carryCount: 2, priority: 'LOW' }], { date: 'x', members: members(2) }).carriedIn[0].priority === 'HIGH' && C.rollOver([mk('PENDING', { assigneeId: 'gone' })], { date: 'x', members: members(2) }).carriedIn[0].assigneeId === null);
  ok('dedupe: a key that already has a task today (open or done) is not duplicated', C.dedupeCandidates([{ key: 'a' }, { key: 'b' }, { key: 'c' }, { key: 'c' }], [{ key: 'a', status: 'PENDING' }, { key: 'b', status: 'DONE' }]).map((c) => c.key).join() === 'c');
  const open = [{ ...task({ key: 'x1', category: 'FIX' }), id: 'a' }, { ...task({ key: 'x2', type: 'SCALE', category: 'SCALE' }), id: 'b' }, { ...task({ key: 'x3', category: 'FIX' }), id: 'c', source: 'MANUAL' }, { ...task({ key: 'x4' }), id: 'd', category: undefined }];
  ok('auto-resolve only for sources that read fine, never manual, never older (category-less) rows', C.findAutoResolved(open, [], ['ZERO_ORDERS']).join() === 'a');
}

console.log('\n6. a full day through the engine');
let curRows = baseRows();
const dep = () => ({ getAlerts: async () => ({ unavailable: [], alerts: [] }), getRows: async () => ({ rows: curRows, zeroLimit: 150, minSpend: 150 }), getWinners: async () => ({ connected: true, cards }), getBatches: async () => [{ batch_id: 'b1', status: 'NEEDS_INPUT', error: 'لينك ناقص', total_copies: 3, source_ad_account_name: 'El Nozha' }], getPlan: async () => ({ plan_date: '2026-11-09', items: [{ selected: true }] }) });
const OWNER = 'mahamoudesmail7@gmail.com'; const admin = { id: 1, name: 'Mahmoud', role: 'ADMIN', email: OWNER, is_owner: true }; const day1 = '2026-11-09'; const day2 = '2026-11-10';
const now1 = new Date('2026-11-09T09:00:00Z'); const now2 = new Date('2026-11-10T09:00:00Z');
{
  const cfg0 = await E.getConfig(); ok('first use seeds the 4 media buyers', cfg0.team.map((m) => m.name).join() === 'Ahmed Samy,Samy,Mohamed 3sam,Hady');
  ok('defaults: at least 20 tasks per media buyer (no per-kind minimums), a scale needs cost ≤ 80; distribution waits for the admin', JSON.stringify(cfg0.options.quota) === JSON.stringify({ SCALE: 0, PROBLEM: 0, TEST: 0, MIX: 0 }) && cfg0.options.minPerPerson === 20 && cfg0.options.scaleMaxCpa === 80 && cfg0.options.autoDistribute === false);
  await E.saveOptions({ quota: { SCALE: 0, PROBLEM: 0, TEST: 0, MIX: 0 }, minPerPerson: 0 }); // (the minimums have their own section below)
  await E.generateDay(day1, { deps: { ...dep(), getAlerts: async () => ({ unavailable: [], alerts: [{ id: 'funds:act_9', kind: 'FUNDS', title: 'حساب Ahmed Samy: الرصيد المتاح 800 ج بس', entity: { adAccountId: 'act_9' }, facts: [{ l: 'الرصيد المتاح', v: '800 ج' }] }] }) }, now: now1 });
  const pool = await E.getDayView(day1, admin); ok('the day is built as a POOL: nothing is handed to anyone until the admin presses «توزيع بالتساوي»', pool.tasks.length > 0 && pool.tasks.every((t) => !t.assigneeId));
  await E.rebalance(day1, admin);
  const v = await E.getDayView(day1, admin); const by = (c) => v.tasks.filter((t) => t.category === c).length;
  ok('the day: 2 scale + 3 fix/test + 5 mix (stock, decision, funds, batch, plan) + the failed scale = 11', by('SCALE') === 2 && by('FIX') === 3 && by('MIX') === 6, `${by('SCALE')}/${by('FIX')}/${by('MIX')}`);
  ok('every task has an owner, a reason and steps written out', v.tasks.every((t) => t.assigneeId && t.why && t.steps.length >= 2));
  const per = (m, c) => v.tasks.filter((t) => t.assigneeId === m.id && t.category === c).length;
  ok('each bucket is spread evenly between the 4 people (max-min ≤ 1)', ['SCALE', 'FIX', 'MIX'].every((c) => { const n = v.team.map((m) => per(m, c)); return Math.max(...n) - Math.min(...n) <= 1; }));
  ok('every assignment is in the activity log', v.log.filter((l) => l.action === 'ASSIGNED').length === v.tasks.length);
  const again = await E.generateDay(day1, { deps: dep(), now: now1 }); ok('generating again adds nothing (idempotent)', again.tasks.length === v.tasks.length);
  curRows = baseRows().map((r) => (r.campaignId === 'c3' ? { ...r, today: { spend: 400, orders: 3 }, period: { spend: 500, orders: 4 } } : r));
  const r2 = await E.generateDay(day1, { deps: dep(), now: now1 }); ok('a problem that got fixed (orders came) is marked «اتحل لوحده» with a log line', r2.tasks.find((t) => t.key === 'fix:p:3').status === 'AUTO_RESOLVED' && r2.log.some((l) => l.action === 'AUTO_RESOLVED'));
  curRows = baseRows();
  const broken = { ...dep(), getAlerts: async () => { throw new Error('meta down'); }, getRows: undefined };
  const r3 = await E.generateDay(day1, { deps: { ...broken, getRows: async () => null }, now: now1 });
  ok('a FAILED read never resolves anything (the open product tasks stay open)', r3.tasks.filter((t) => ['fix:p:4', 'scale:p:1', 'test:p:5'].includes(t.key)).every((t) => t.status === 'PENDING'), r3.tasks.map((t) => t.key + ':' + t.status));
  await E.updateDay ? 0 : 0;
  const S = await imp('../services/dailyTasks/store.js'); await S.updateDay(day1, (d) => { d.tasks.push({ ...C.makeTask({ type: 'ZERO_ORDERS', key: 'alert:old1', title: 'قديمة', priority: 'MED' }, { date: day1 }), category: undefined }, { ...C.makeTask({ type: 'ZERO_ORDERS', key: 'alert:old2', title: 'قديمة شغّالة', priority: 'MED' }, { date: day1 }), category: undefined, status: 'IN_PROGRESS' }); d.tasks.forEach((t) => { if (t.key.startsWith('alert:')) { delete t.category; t.assigneeId = d.tasks[0].assigneeId; } }); });
  const r4 = await E.generateDay(day1, { deps: dep(), now: now1 });
  await S.updateDay(day1, (d) => { d.tasks.push({ ...C.makeTask({ type: 'REVIEW', key: 'review:n:old', title: 'قديمة من نسخة تانية', priority: 'LOW', category: 'MIX' }, { date: day1 }), assigneeId: d.tasks[0].assigneeId, filler: true, meta: null }); });
  const r5 = await E.generateDay(day1, { deps: dep(), now: now1 }); ok('an untouched task written by an older numbers-format (no source line) is replaced too — no duplicate fillers', r5.tasks.find((x) => x.key === 'review:n:old').status === 'CANCELLED');
  ok('tasks from the first (alert-level) version: untouched ones are replaced, a started one is left alone', r4.tasks.find((t) => t.key === 'alert:old1').status === 'CANCELLED' && r4.tasks.find((t) => t.key === 'alert:old2').status === 'IN_PROGRESS');
}

console.log('\n6b. numbers stay true through the day');
{
  const before = (await E.getDayView(day1, admin)).tasks.find((t) => t.key === 'fix:p:4'); curRows = baseRows().map((r) => (r.campaignId === 'c4' ? { ...r, period: { spend: 800, orders: 4, cpa: 200 } } : r));
  await E.generateDay(day1, { deps: dep(), now: new Date('2026-11-09T12:00:00Z') });
  const after = (await E.getDayView(day1, admin)).tasks.find((t) => t.key === 'fix:p:4');
  ok('a still-open task is re-written from the latest numbers (CPA 150 → 200), same task, same owner', before && after.id === before.id && /200 ج/.test(after.why) && !/150 ج/.test(after.why) && after.assigneeId === before.assigneeId && after.numbersAt > before.numbersAt, after && after.why);
  ok('…and shows the data time + window of its numbers', after.meta && after.meta.window && after.meta.window.to === day1 && after.meta.window.from === '2026-11-07' && after.meta.asOf === '2026-11-09T10:00:00.000Z' && (await E.getDayView(day1, admin)).dataAsOf === '2026-11-09T10:00:00.000Z');
  const donePick = (await E.getDayView(day1, admin)).tasks.find((t) => t.key === 'test:p:4'); await E.actOnTask(day1, donePick.id, 'done', { note: 'ok' }, admin);
  curRows = baseRows().map((r) => (r.campaignId === 'c4' ? { ...r, period: { spend: 900, orders: 3, cpa: 300 } } : r));
  await E.generateDay(day1, { deps: dep(), now: new Date('2026-11-09T13:00:00Z') });
  ok('a DONE task keeps the numbers it was done with (never rewritten afterwards)', (await E.getDayView(day1, admin)).tasks.find((t) => t.id === donePick.id).why === donePick.why);
  const pr = (await E.getDayView(day1, admin)).tasks.find((t) => t.key === 'scale:p:2'); await E.actOnTask(day1, pr.id, 'priority', { priority: 'LOW' }, admin); await E.generateDay(day1, { deps: dep(), now: new Date('2026-11-09T14:00:00Z') });
  ok('a priority the admin set by hand is not overwritten by a refresh', (await E.getDayView(day1, admin)).tasks.find((t) => t.id === pr.id).priority === 'LOW');
  curRows = baseRows();
  ok('a day other than today is never built from today’s numbers', (await rejects(() => E.generateDay('2026-11-01', { deps: dep(), now: now1 })))?.status === 400 && (await rejects(() => E.generateDay('2026-11-30', { deps: dep(), now: now1 })))?.status === 400);
}

console.log('\n6c. the system verifies a submitted proof; the preview never writes');
{
  const v0 = await E.getDayView(day1, admin); const cpaT = v0.tasks.find((t) => t.key === 'fix:p:4' && t.status !== 'CANCELLED');
  await E.updateMember(v0.team.find((m) => m.id === cpaT.assigneeId).id, { userId: 601 }); const buyer = { id: 601, name: 'Verifier', role: 'EMPLOYEE' };
  await E.actOnTask(day1, cpaT.id, 'submit', { proof: 'وقّفت الحملة اللي فوق حد الإيقاف' }, buyer);
  curRows = baseRows().map((r) => (r.campaignId === 'c4' ? { ...r, cpaVsLimits: 'WITHIN_TARGET', period: { spend: 600, orders: 12, cpa: 50 } } : r));
  const after = await E.generateDay(day1, { deps: dep(), now: new Date('2026-11-09T15:00:00Z') }); const vt = after.tasks.find((t) => t.id === cpaT.id);
  ok('a submitted task whose problem is really gone is VERIFIED by the system (no admin needed), and it is logged', vt.status === 'DONE' && vt.verifiedBy === 'SYSTEM' && after.log.some((l) => l.action === 'VERIFIED'));
  curRows = baseRows();
  const snapshot = JSON.stringify((await E.getDayView(day1, admin)).tasks.map((t) => [t.id, t.assigneeId, t.status])); const pv = await E.previewRebalance(day1);
  ok('the distribution preview shows before / after per person and writes NOTHING', pv.members.length >= 4 && pv.members.every((m) => 'before' in m && 'after' in m && 'added' in m) && JSON.stringify((await E.getDayView(day1, admin)).tasks.map((t) => [t.id, t.assigneeId, t.status])) === snapshot);
  const sumAfter = pv.members.reduce((a, m) => a + m.after, 0); const sumBefore = pv.members.reduce((a, m) => a + m.before, 0); ok('…and the preview adds up (every task from the pool is placed, none lost)', sumAfter === sumBefore + pv.fromPool - pv.unplaced, sumAfter + ' vs ' + sumBefore);
  await E.rebalance(day1, admin); const realLoad = new Map((await E.getDayView(day1, admin)).team.map((m) => [m.id, m.load])); ok('the real distribution lands exactly where the preview said (same people, same counts)', pv.members.every((m) => realLoad.get(m.id) === m.after), JSON.stringify([...realLoad.values()]) + ' vs ' + JSON.stringify(pv.members.map((m) => m.after)));
  await E.updateMember(v0.team.find((m) => m.id === cpaT.assigneeId).id, { userId: null });
}

console.log('\n6d. reset: «ابدأ من جديد»');
{
  await E.rebalance(day1, admin);
  const v0 = await E.getDayView(day1, admin); const live0 = v0.tasks.filter((t) => !['CANCELLED', 'AUTO_RESOLVED'].includes(t.status));
  const someOne = live0.find((t) => t.assigneeId && C.isOpen(t)); await E.actOnTask(day1, someOne.id, 'start', {}, admin); const submitted = live0.find((t) => t.assigneeId && t.status === 'PENDING'); await E.actOnTask(day1, submitted.id, 'submit', { proof: 'عملت المطلوب بالكامل وسجلت' }, admin);
  const cancelled0 = v0.tasks.filter((t) => t.status === 'CANCELLED').length; const auto0 = v0.tasks.filter((t) => t.status === 'AUTO_RESOLVED').length;
  const r = await E.resetDay(day1, admin, { now: now1 }); const v1 = await E.getDayView(day1, admin); const live1 = v1.tasks.filter((t) => !['CANCELLED', 'AUTO_RESOLVED'].includes(t.status));
  ok('every live task goes back to the pool: nobody owns it, nothing started / done / in review', live1.length === live0.length && live1.every((t) => !t.assigneeId && t.status === 'PENDING' && !t.startedAt && !t.doneAt && !t.proof && !t.submittedAt && !t.verifiedBy));
  ok('every media buyer is at zero (assigned / done / review / open all 0)', v1.perMember.every((m) => m.assigned === 0 && m.done === 0 && m.review === 0 && m.open === 0 && m.notDone === 0) && v1.team.every((m) => m.load === 0));
  ok('removed tasks stay removed, system-resolved ones stay resolved', v1.tasks.filter((t) => t.status === 'CANCELLED').length === cancelled0 && v1.tasks.filter((t) => t.status === 'AUTO_RESOLVED').length === auto0);
  ok('it is audited: a RESET line + a snapshot of what it cleared; the view says when', v1.log.some((l) => l.action === 'RESET') && r.resets.length >= 1 && r.resets[r.resets.length - 1].before.total === live0.length && !!v1.lastReset);
  ok('only today can be reset', (await rejects(() => E.resetDay('2026-11-01', admin, { now: now1 })))?.status === 400);
  const pvR = await E.previewRebalance(day1); ok('after the reset the whole pool is ready to be distributed again (preview moves everything)', pvR.moving === live1.length && pvR.fromPool === live1.length, pvR.moving + ' vs ' + live1.length);
  await E.rebalance(day1, admin); const v2 = await E.getDayView(day1, admin); const cnt = v2.team.filter((m) => m.active).map((m) => m.load); ok('…and distributes evenly from scratch (max − min ≤ 2)', Math.max(...cnt) - Math.min(...cnt) <= 2, cnt.join());
}

console.log('\n7. people act on tasks');
{
  const v = await E.getDayView(day1, admin); const mine = v.tasks.find((t) => t.key === 'scale:p:1'); const other = v.tasks.find((t) => t.assigneeId !== mine.assigneeId && C.isOpen(t) && t.category);
  const cfg = await E.getConfig(); const owner = cfg.team.find((m) => m.id === mine.assigneeId);
  await E.updateMember(owner.id, { userId: 77 }); const emp = { id: 77, name: 'Buyer', role: 'EMPLOYEE' }; const stranger = { id: 88, name: 'Other', role: 'EMPLOYEE' };
  ok('an employee cannot touch someone else’s task', (await rejects(() => E.actOnTask(day1, mine.id, 'done', {}, stranger)))?.status === 403);
  ok('…nor reassign / cancel (manager only)', (await rejects(() => E.actOnTask(day1, mine.id, 'cancel', {}, emp)))?.status === 403 && (await rejects(() => E.actOnTask(day1, mine.id, 'assign', { memberId: 'x' }, emp)))?.status === 403);
  await E.actOnTask(day1, mine.id, 'start', {}, emp);
  ok('a buyer cannot close a task with a button: «تمّت» needs PROOF (the old direct done is refused)', (await rejects(() => E.actOnTask(day1, mine.id, 'done', { note: 'x' }, emp)))?.status === 403);
  ok('an empty / tiny proof is refused', (await rejects(() => E.actOnTask(day1, mine.id, 'submit', { proof: 'تم' }, emp)))?.status === 400);
  let d = await E.actOnTask(day1, mine.id, 'submit', { proof: 'عملت 4 اسكيلات: 2 ABO و 2 CBO بـ500 ج', link: 'https://example.com/x' }, emp);
  ok('proof → «تحتاج مراجعة» (not done yet), with who / when / what', d.tasks.find((x) => x.id === mine.id).status === 'NEEDS_REVIEW' && d.tasks.find((x) => x.id === mine.id).submittedBy === 'Buyer' && /4 اسكيلات/.test(d.tasks.find((x) => x.id === mine.id).proof) && C.daySummary(d.tasks).review === 1 && d.tasks.find((x) => x.id === mine.id).doneAt === null);
  ok('only the admin can approve / reject a proof', (await rejects(() => E.actOnTask(day1, mine.id, 'approve', {}, emp)))?.status === 403 && (await rejects(() => E.actOnTask(day1, mine.id, 'reject', {}, emp)))?.status === 403);
  d = await E.actOnTask(day1, mine.id, 'reject', { note: 'ماحددتش أنهي حملة' }, admin); ok('rejecting sends it back to «قيد التنفيذ» with the admin’s reason', d.tasks.find((x) => x.id === mine.id).status === 'IN_PROGRESS' && /ماحددتش/.test(d.tasks.find((x) => x.id === mine.id).reviewNote));
  await E.actOnTask(day1, mine.id, 'submit', { proof: 'عملت 4 اسكيلات على حملة كاب الليزر - Test 1' }, emp); d = await E.actOnTask(day1, mine.id, 'approve', {}, admin);
  const t = d.tasks.find((x) => x.id === mine.id); ok('approve → DONE, credited to the buyer who did it, with the time it was started / finished', t.status === 'DONE' && t.doneBy === 'Buyer' && t.reviewedBy === admin.name && !!t.startedAt && !!t.doneAt);
  d = await E.actOnTask(day1, other.id, 'notdone', { reason: 'NEEDS_APPROVAL', note: 'مستني المدير' }, admin);
  ok('«ماتعملش» keeps the reason', d.tasks.find((x) => x.id === other.id).status === 'NOT_DONE' && d.tasks.find((x) => x.id === other.id).reason === 'NEEDS_APPROVAL');
  const target = cfg.team.find((m) => m.id !== other.assigneeId);
  d = await E.actOnTask(day1, other.id, 'assign', { memberId: target.id }, admin); ok('manager reassigns (logged with from → to)', d.tasks.find((x) => x.id === other.id).assigneeId === target.id && d.log.some((l) => l.action === 'REASSIGNED' && /اتحوّلت/.test(l.text)));
  const mt = await E.addManualTask(day1, { title: 'راجع كرياتيف المنتج X', priority: 'HIGH', category: 'FIX' }, admin); ok('a manual task with nobody chosen joins TODAY’S PLAN (the pool) in the chosen bucket — it is handed out with the rest', mt.tasks.some((x) => x.title === 'راجع كرياتيف المنتج X' && !x.assigneeId && x.category === 'FIX' && x.status === 'PENDING'));
  const mx = mt.tasks.find((x) => x.title === 'راجع كرياتيف المنتج X'); const cx = await E.actOnTask(day1, mx.id, 'cancel', { note: 'مش لازم' }, admin); ok('the admin can REMOVE a task from a person (logged, not counted any more)', cx.tasks.find((x) => x.id === mx.id).status === 'CANCELLED' && cx.log.some((l) => l.action === 'CANCELLED') && C.daySummary(cx.tasks).total === C.daySummary(mt.tasks).total - 1);
  const mt2 = await E.addManualTask(day1, { title: 'مهمة يدوي لهادي', memberId: target.id, category: 'MIX' }, admin); ok('…and ADD a manual task straight to that person', mt2.tasks.find((x) => x.title === 'مهمة يدوي لهادي').assigneeId === target.id);
  ok('an empty manual task is refused', (await rejects(() => E.addManualTask(day1, { title: '  ' }, admin)))?.status === 400);
}

console.log('\n8. next day: what was not done is added (same person)');
{
  const before = await E.getDayView(day1, admin); const open = before.tasks.filter((t) => (C.isOpen(t) || t.status === 'NOT_DONE') && !t.carried);
  await E.generateDay(day2, { deps: dep(), now: now2 }); const next = await E.rebalance(day2, admin);
  const carried = next.tasks.filter((t) => t.source === 'CARRIED'); ok('every unfinished task of yesterday is on today’s list', carried.length === open.length, `${carried.length} vs ${open.length}`);
  ok('each one is with the SAME person who did not do it', carried.every((c) => open.find((o) => o.id === c.carriedFromId)?.assigneeId === c.assigneeId), JSON.stringify(carried.filter((c) => open.find((o) => o.id === c.carriedFromId)?.assigneeId !== c.assigneeId).map((c) => [c.title, c.assigneeId, open.find((o) => o.id === c.carriedFromId)?.assigneeId, c.category])));
  const y = await E.getDayView(day1, admin); ok('yesterday keeps its own truth (still «not done», flagged as carried)', y.tasks.filter((t) => t.carried).length === open.length);
  ok('the finished scale task did NOT come over', !next.tasks.some((t) => t.key === 'scale:p:1' && t.source === 'CARRIED'));
  const vv = await E.getDayView(day2, admin); const tot = vv.team.map((m) => vv.tasks.filter((t) => t.assigneeId === m.id && C.isOpen(t)).length);
  ok('today’s totals stay close (carried work is counted; it stays with its owner) — max-min ≤ 3', Math.max(...tot) - Math.min(...tot) <= 3, tot);
}

console.log('\n9. team + numbers');
{
  const p = await E.addMember({ name: 'Mostafa' }); ok('adding a person is one call; a duplicate name is refused', !!p.id && (await rejects(() => E.addMember({ name: 'mostafa' })))?.status === 409);
  await E.rebalance(day2, admin); const v = await E.getDayView(day2, admin); ok('«توزيع بالتساوي» brings the new person in', v.tasks.some((t) => t.assigneeId === p.id));
  await E.setDayOff(p.id, day2, true, admin); ok('a day off moves that person’s open tasks to the others', (await E.getDayView(day2, admin)).tasks.filter((t) => t.assigneeId === p.id && C.isOpen(t)).length === 0);
  await E.setDayOff(p.id, day2, false, admin); const cfgAll = await E.getConfig(); const act = cfgAll.team.filter((x) => x.active !== false); for (const m of act.slice(1)) await E.updateMember(m.id, { active: false });
  ok('the last active media buyer can never be removed', (await rejects(() => E.removeMember(act[0].id, admin)))?.status === 400); for (const m of act.slice(1)) await E.updateMember(m.id, { active: true });
  await E.removeMember(p.id, admin); ok('removing deactivates (history stays) and nothing stays on them', !(await E.getConfig()).team.find((m) => m.id === p.id).active);
  const rep = await E.getReport(day1, day2); ok('the report has a row per person (done / not done / missed / rate) and totals match', rep.perMember.every((r) => 'done' in r && 'notDone' in r && 'missed' in r && 'rate' in r) && rep.perMember.reduce((a, r) => a + r.assigned, 0) + [day1, day2].reduce((a, d) => a + 0, 0) + (await Promise.all([day1, day2].map((d) => E.getDayView(d, admin)))).reduce((a, v) => a + v.tasks.filter((t) => !t.assigneeId && t.status !== 'CANCELLED').length, 0) === rep.days.reduce((a, d) => a + d.total, 0));
  ok('a bad range is refused', (await rejects(() => E.getReport('2026-12-01', '2026-11-01')))?.status === 400);
  const txt = await E.getEodText(day1); ok('the end-of-day text lists every person with ✅/❌', /تقرير تاسكات يوم 2026-11-09/.test(txt) && /✅/.test(txt) && /👤/.test(txt));
  const o = await E.saveOptions({ scaleBudget: 700, strongCpa: 45, maxTest: 3 }); ok('scale budget / strong-CPA / caps are settings (bounded)', o.scaleBudget === 700 && o.strongCpa === 45 && o.maxTest === 3 && (await E.saveOptions({ scaleBudget: 1 })).scaleBudget === 100);
  await E.saveOptions({ scaleBudget: 500, strongCpa: 50, maxTest: 8 });
}

console.log('\n10. only the admin sees everything');
{
  const cfg = await E.getConfig(); const a = cfg.team[0]; const b = cfg.team[1]; await E.updateMember(a.id, { userId: 501 }); await E.updateMember(b.id, { userId: 502 });
  const userA = { id: 501, name: 'A', role: 'EMPLOYEE' }; const userB = { id: 502, name: 'B', role: 'MANAGER' }; const nobody = { id: 999, name: 'N', role: 'EMPLOYEE' };
  const full = await E.getDayView(day2, admin); const va = await E.getDayView(day2, userA); const vb = await E.getDayView(day2, userB); const vn = await E.getDayView(day2, nobody);
  ok('the admin sees every task and every person', full.tasks.length > va.tasks.length && full.team.length >= 4 && full.admin === true && !!full.options);
  ok('a buyer sees ONLY their own tasks — no other person’s task, name, number or setting', va.tasks.length > 0 && va.tasks.every((t) => t.assigneeId === a.id) && va.team.length === 1 && va.team[0].id === a.id && va.perMember.length === 1 && va.options === null && va.notes === null && va.admin === false);
  ok('their summary counts only their own tasks', va.summary.total === va.tasks.filter((t) => t.status !== 'CANCELLED').length);
  ok('a MANAGER-role account is not the admin either (own tasks only)', vb.tasks.every((t) => t.assigneeId === b.id) && vb.admin === false);
  ok('an account not linked to a media buyer sees nothing (and is told so)', vn.tasks.length === 0 && vn.team.length === 0 && vn.linked === false);
  ok('the activity log of a buyer holds only their own lines', va.log.every((l) => l.memberId === a.id));
  const rep = await E.getReport(day1, day2, userA); ok('the follow-up report of a buyer has only their own row', rep.perMember.length === 1 && rep.perMember[0].memberId === a.id && rep.team.length === 1);
  ok('a MANAGER cannot reassign / cancel / see others (admin only)', (await rejects(() => E.actOnTask(day2, full.tasks.find((t) => t.assigneeId === a.id && C.isOpen(t)).id, 'cancel', {}, userB)))?.status === 403);
  { // only the OWNER e-mail sees everything; any other account — even role ADMIN — sees its own tasks only
    const cfg = await E.getConfig(); const h = cfg.team[3]; await E.updateMember(h.id, { userId: 1 });
    const hady = { id: 1, name: 'Hady', role: 'ADMIN', email: 'hady@example.com' };
    const own = await E.getDayView(day2, hady); const all = await E.getDayView(day2, admin);
    ok('an ADMIN-role account that is not the owner sees ONLY his own tasks (no team, no options, not the admin view)', own.admin === false && own.tasks.length > 0 && own.tasks.every((t) => t.assigneeId === h.id) && own.team.length === 1 && own.options === null);
    ok('…while the owner account sees everyone', all.admin === true && all.team.length >= 4 && all.tasks.length > own.tasks.length);
    const other = all.tasks.find((t) => t.assigneeId !== h.id && C.isOpen(t));
    ok('…and cannot cancel / reassign other people’s tasks (the owner can)', (await rejects(() => E.actOnTask(day2, other.id, 'cancel', {}, hady)))?.status === 403 && !(await rejects(() => E.actOnTask(day2, other.id, 'priority', { priority: 'LOW' }, admin))));
    ok('the full-access rule is the e-mail (case-insensitive), nothing else', C.seesAll({ email: 'MahamoudEsmail7@Gmail.com' }) && !C.seesAll({ email: 'x@y.com', role: 'ADMIN', is_owner: true }) && !C.seesAll(null));
    await E.updateMember(h.id, { userId: null });
  }
}

console.log('\n10b. the owner daily rules: scale ≤ 80 · stopped suddenly · test = no orders / very expensive · numbers analysis · at least 20 per buyer');
{
  const T = '2026-11-09'; const dayN = (i) => { const d = new Date(`${T}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - i); return d.toISOString().slice(0, 10); };
  const daily = (orders, spends) => [6, 5, 4, 3, 2, 1, 0].map((i, k) => ({ d: dayN(i), spend: spends[k] ?? 0, orders: orders[k] ?? 0 }));
  const funnel = (spend, impressions, clicks, orders) => ({ spend, impressions, clicks, orders });
  const R = (o) => ({ ...row(o), trend: o.trend || null });
  const O2 = { ...O, types: {} };
  // — scale only while the winner's cost per order is ≤ 80
  const w = (id, cpa) => row({ id: 'w' + id, pid: id, product: 'رابح ' + id, winner: true, cpa, spend3: cpa * 6, orders3: 6 });
  const sc = SM.scaleTasks(SM.groupByProduct([w(1, 79), w(2, 80), w(3, 95)], T), [], O2).tasks;
  ok('scale: a winner at 79 and 80 ج is scaled; one at 95 ج is not (cost must be ≤ 80)', sc.length === 2 && !sc.some((t) => t.product.id === 3));
  ok('…and the task says WHY: «محتاج اسكيل لأن تكلفة الأوردر … (تحت 80 ج)»', sc.every((t) => /محتاج اسكيل لأن تكلفة الأوردر \d+ ج \(تحت 80 ج\)/.test(t.why)));
  // — stopped suddenly: 3 good days, then zero orders with spend
  const stoppedToday = R({ id: 's1', pid: 11, product: 'كان شغال', spendToday: 130, ordersToday: 0, spend3: 400, orders3: 6, trend: { daily: daily([0, 0, 0, 2, 2, 2, 0], [0, 0, 0, 100, 100, 100, 130]), now: null, before: null } });
  const stoppedYest = R({ id: 's2', pid: 12, product: 'وقف إمبارح', spendToday: 20, ordersToday: 0, spend3: 300, orders3: 3, trend: { daily: daily([0, 0, 2, 2, 2, 0, 0], [0, 0, 100, 100, 100, 140, 20]), now: null, before: null } });
  const neverSold = R({ id: 's3', pid: 13, product: 'عمره ما باع', spendToday: 130, ordersToday: 0, spend3: 400, orders3: 1, trend: { daily: daily([0, 0, 0, 1, 0, 0, 0], [0, 0, 0, 100, 100, 100, 130]), now: null, before: null } });
  const fine = R({ id: 's4', pid: 14, product: 'شغال عادي', spendToday: 130, ordersToday: 2, spend3: 400, orders3: 6, trend: { daily: daily([0, 0, 0, 2, 2, 2, 2], [0, 0, 0, 100, 100, 100, 130]), now: null, before: null } });
  const gS = SM.groupByProduct([stoppedToday, stoppedYest, neverSold, fine], T); const st = SM.stoppedTasks(gS, new Set(), O2);
  ok('stopped: 6 orders in the 3 days before and ZERO today with spend → «كان شغّال وفجأة وقف» (PROBLEM, HIGH)', st.some((t) => t.product.name === 'كان شغال' && t.type === 'ZERO_ORDERS' && t.priority === 'HIGH' && /كان شغّال وفجأة وقف/.test(t.title) && /6 أوردر/.test(t.why) && /النهارده/.test(t.why)));
  ok('stopped: also when it was YESTERDAY that it stopped', st.some((t) => t.product.name === 'وقف إمبارح' && /إمبارح/.test(t.why)));
  ok('stopped: a product that never really sold, or one still selling, is not flagged', !st.some((t) => ['عمره ما باع', 'شغال عادي'].includes(t.product.name)) && st.length === 2);
  ok('stopped: an unknown day (orders not synced) is never treated as zero', SM.stoppedTasks(SM.groupByProduct([R({ id: 's5', pid: 15, product: 'ناقص', spendToday: 130, ordersToday: 0, spend3: 400, orders3: 6, trend: { daily: [{ d: dayN(3), spend: 100, orders: null }, { d: dayN(2), spend: 100, orders: 3 }, { d: dayN(1), spend: 100, orders: 3 }, { d: dayN(0), spend: 130, orders: 0 }], now: null, before: null } })], T), new Set(), O2).length === 0);
  ok('stopped: without the daily numbers nothing is claimed', SM.stoppedTasks(SM.groupByProduct([row({ id: 's6', pid: 16, product: 'من غير تريند', spendToday: 130, ordersToday: 0, spend3: 400, orders3: 6 })], T), new Set(), O2).length === 0);
  // — tests: no orders at all, or a very expensive cost per order
  const noOrd = row({ id: 't1', pid: 21, product: 'صفر أوردر', spend3: 300, orders3: 0 }); const exp = row({ id: 't2', pid: 22, product: 'غالي', spend3: 600, orders3: 3, cpa: 200, vs: 'ABOVE_HARDSTOP', limits: { hardStop: 100 } });
  const okp = row({ id: 't3', pid: 23, product: 'سليم', spend3: 300, orders3: 6, cpa: 50 }); const noStock = row({ id: 't4', pid: 24, product: 'خلص', spend3: 300, orders3: 0, stock: { status: 'OUT_OF_STOCK', current: 0 } });
  const tt = SM.fixTasks(SM.groupByProduct([noOrd, exp, okp, noStock], T), new Set(), O2, {}).tests;
  ok('test: a product with spend and no orders → «اعمله تيست فيديوهات وصور جديدة» (HIGH)', tt.some((t) => t.product.name === 'صفر أوردر' && t.priority === 'HIGH' && /مبيجيبش أوردرات/.test(t.title) && /فيديوهات وصور/.test(t.title)));
  ok('test: a very expensive cost per order → the same kind of test', tt.some((t) => t.product.name === 'غالي' && /غالية جدًا/.test(t.title)));
  ok('test: a healthy product and an out-of-stock product are not given one', !tt.some((t) => ['سليم', 'خلص'].includes(t.product.name)) && tt.length === 2);
  // — analysis: CPM up / CTR down / conversion down vs the 3 days before
  const bad = R({ id: 'a1', pid: 31, product: 'متحلل', spendToday: 100, ordersToday: 0, spend3: 450, orders3: 2, trend: { daily: daily([0, 0, 0, 3, 3, 1, 1], [0, 0, 0, 150, 150, 150, 150]), now: funnel(450, 30000, 300, 2), before: funnel(450, 40000, 600, 9) } });
  const same = R({ id: 'a2', pid: 32, product: 'ثابت', spendToday: 100, ordersToday: 2, spend3: 450, orders3: 9, trend: { daily: daily([0, 0, 0, 3, 3, 3, 3], [0, 0, 0, 150, 150, 150, 150]), now: funnel(450, 40000, 600, 9), before: funnel(450, 40000, 600, 9) } });
  const gA = SM.groupByProduct([bad, same], T); const an = SM.analysisTasks(gA, new Set([gA.get('p:31').key]), O2);
  ok('analysis: CPM up 33% + CTR down 33% + conversion down 56% → one «حلّل أرقام» task naming each number and where to look', an.length === 1 && an[0].type === 'ANALYSIS' && /الـ CPM زاد 33%/.test(an[0].title) && /الـ CTR قل 33%/.test(an[0].title) && /معدل التحويل وقع 56%/.test(an[0].title) && an[0].steps.some((s) => /اللاند بيدج/.test(s)), an.map((t) => t.title));
  ok('analysis: a stable product gets none', !an.some((t) => t.product.name === 'ثابت'));
  ok('analysis: missing impressions/clicks → nothing is claimed', SM.analysisTasks(SM.groupByProduct([{ ...bad, trend: { ...bad.trend, now: { spend: 450, impressions: null, clicks: null, orders: 2 } } }], T), new Set(['p:31']), O2).length === 0);
  // — the floor: at least N tasks per media buyer, from the buyer's OWN products
  const mine = []; const theirs = []; let q = 0; for (let i = 0; i < 30; i++) mine.push(row({ id: `f${++q}`, pid: 700 + i, product: `ليا ${i}`, spend3: 100 + i, orders3: 2, cpa: 90 })); for (let i = 0; i < 30; i++) theirs.push(row({ id: `f${++q}`, pid: 800 + i, product: `ليهم ${i}`, spend3: 100 + i, orders3: 2, cpa: 90 }));
  const own = (g) => (String(g.name).startsWith('ليا') ? 'mA' : 'mB'); const fl = SM.buildSmartCandidates({ rows: [...mine.slice(0, 12), ...theirs], cards: [], funds: [], batches: [], plan: null, period: { from: dayN(2), to: T } }, { ...O2, minPerPerson: 20, memberIds: ['mA', 'mB'], ownerOf: own });
  const cnt = (m) => fl.candidates.filter((t) => { const pk = t.key.slice(t.key.indexOf(':') + 1); return t.product?.name && own({ name: t.product.name }) === m; }).length;
  ok('floor: a buyer with 30 active products reaches 20 tasks; a buyer with only 12 gets 12 (never invented)', cnt('mB') === 20 && cnt('mA') === 12, `${cnt('mA')}/${cnt('mB')}`);
  ok('every product task (review, analysis, test…) carries a campaign id, so the product owner can always be found', fl.candidates.filter((t) => t.product?.name).every((t) => t.campaignId && t.tech?.campaignId === t.campaignId));
  ok('floor: a buyer is filled from HIS products only', fl.candidates.filter((t) => t.filler).every((t) => t.title.includes('«')));
  const noOwners = SM.buildSmartCandidates({ rows: [...mine, ...theirs], cards: [], funds: [], batches: [], plan: null, period: { from: dayN(2), to: T } }, { ...O2, minPerPerson: 20, memberIds: ['mA', 'mB', 'mC'] });
  ok('floor without owners: spread over the whole pool (3 buyers × 20 = 60)', noOrders60(noOwners));
  ok('floor off (0) adds nothing', SM.buildSmartCandidates({ rows: [...mine], cards: [], funds: [], batches: [], plan: null, period: { from: dayN(2), to: T } }, { ...O2, minPerPerson: 0, memberIds: ['mA'] }).filler === 0);
}
function noOrders60(r) { return r.candidates.length === 60; }

console.log('\n10c. a slow read of the campaigns is waited for (the real cause of «alerts timeout»), not thrown away');
{
  ok('the build budget for the campaigns read is minutes, not 2 minutes', G.SOURCE_TIMEOUT_MS.alerts >= 5 * 60_000 && G.SOURCE_TIMEOUT_MS.winners >= 2 * 60_000);
  const slow = (ms) => ({ ...dep(), getAlerts: async () => { await new Promise((r) => setTimeout(r, ms)); return { unavailable: [], alerts: [] }; } });
  const tight = await G.runGenerators({ date: '2026-11-09', options: { types: {} }, members: members(2), deps: { ...slow(150), alertsTimeoutMs: 30 } });
  ok('a read slower than its budget is reported as «alerts timeout» and never auto-resolves anything', tight.status.ZERO_ORDERS.ok === false && /alerts timeout/.test(tight.status.ZERO_ORDERS.error) && !tight.okTypes.includes('ZERO_ORDERS'));
  const roomy = await G.runGenerators({ date: '2026-11-09', options: { types: {} }, members: members(2), deps: { ...slow(150), alertsTimeoutMs: 5000 } });
  ok('the same slow read inside a realistic budget succeeds and builds the tasks', roomy.status.ZERO_ORDERS.ok === true && roomy.okTypes.includes('ZERO_ORDERS'));
}

console.log('\n11. per-kind minimums: every media buyer gets at least N scale / problem / test / mix tasks, evenly');
{
  const many = []; let k = 0; const R = (o) => row({ id: `m${++k}`, ...o });
  for (let i = 0; i < 6; i++) many.push(R({ pid: 200 + i, product: `رابح ${i}`, winner: true, cpa: 40, spend3: 300, orders3: 8 }));
  for (let i = 0; i < 12; i++) many.push(R({ pid: 300 + i, product: `كويس ${i}`, cpa: 70, spend3: 280, orders3: 4 + (i % 3) }));
  for (let i = 0; i < 12; i++) many.push(R({ pid: 400 + i, product: `بيبيع ${i}`, cpa: 75, spend3: 150, orders3: 2 }));
  for (let i = 0; i < 20; i++) many.push(R({ pid: 500 + i, product: `عادي ${i}`, spend3: 150, orders3: 0 }));
  for (let i = 0; i < 6; i++) many.push(R({ pid: 600 + i, product: `مشكلة ${i}`, spendToday: 320, ordersToday: 0, spend3: 400, orders3: 0 }));
  const o = { ...O, types: {} }; const src = { rows: many, cards: [], funds: [], batches: [], plan: null };
  const kinds = (c) => Object.fromEntries(['SCALE', 'PROBLEM', 'TEST', 'MIX'].map((x) => [x, c.filter((t) => SM.kindOfTask(t) === x).length]));
  const nat = SM.buildSmartCandidates(src, o); ok('without minimums there is no filler', nat.filler === 0);
  const totals = { SCALE: 24, PROBLEM: 4, TEST: 8, MIX: 12 }; const filled = SM.buildSmartCandidates(src, { ...o, totals }); const kc = kinds(filled.candidates);
  ok('every kind reaches its minimum when the data allows: scale 24 · tests 8 · mix 12', kc.SCALE >= 24 && kc.TEST >= 8 && kc.MIX >= 12 && kc.PROBLEM >= 4, JSON.stringify(kc));
  ok('scale is filled in tiers: proven winners first, then careful, then small «تجريبي» ones (single ABO 500)', filled.candidates.some((t) => t.key.startsWith('scalelite:') && /بحذر/.test(t.title)) && filled.candidates.some((t) => t.key.startsWith('scalelite:') && /تجريبي/.test(t.title) && t.plan.length === 1 && t.plan[0].budget === 500));
  ok('problems are NEVER invented: with no problems in the data the PROBLEM kind stays empty (shortage stays visible)', kinds(SM.buildSmartCandidates({ rows: many.slice(0, 50), cards: [], funds: [], batches: [], plan: null }, { ...o, totals: { SCALE: 0, PROBLEM: 8, TEST: 0, MIX: 0 } }).candidates).PROBLEM === 0);
  ok('every filler is real work about a real product (reason + steps), never two tasks of the same kind for one product', filled.candidates.filter((t) => t.filler).every((t) => t.why && t.steps.length >= 3 && t.product?.name) && new Set(filled.candidates.map((t) => SM.kindOfTask(t) + '|' + t.key.slice(t.key.indexOf(':') + 1))).size === filled.candidates.length);
  const tiny = SM.buildSmartCandidates({ ...src, rows: many.slice(0, 3) }, { ...o, totals: { SCALE: 60, PROBLEM: 20, TEST: 20, MIX: 20 } }); ok('when the data cannot fill the minimums the plan stays honestly shorter', tiny.candidates.length < 60);
  // through the engine: minimum × people, shortage reported, even hand-out
  await E.saveOptions({ quota: { SCALE: 6, PROBLEM: 1, TEST: 2, MIX: 3 } }); mem.delete('dtk:day:2026-11-20');
  const rows20 = { ...dep(), getRows: async () => ({ rows: many, zeroLimit: 150, minSpend: 150 }), getWinners: async () => ({ connected: true, cards: [] }), getBatches: async () => [], getPlan: async () => null };
  const d3 = await E.generateDay('2026-11-20', { deps: rows20, now: new Date('2026-11-20T09:00:00Z') });
  const act = (await E.getConfig()).team.filter((m) => m.active !== false).length; const kk = kinds(d3.tasks.filter((t) => t.status !== 'CANCELLED'));
  ok('the plan holds the minimum × the active people (' + act + ' people)', kk.SCALE >= 6 * act && kk.PROBLEM >= 1 * act && kk.TEST >= 2 * act && kk.MIX >= 3 * act, JSON.stringify(kk));
  const v20 = await E.getDayView('2026-11-20', admin); ok('the day reports need vs have for every kind', ['SCALE', 'PROBLEM', 'TEST', 'MIX'].every((x) => v20.quotaStatus[x].need === ({ SCALE: 6, PROBLEM: 1, TEST: 2, MIX: 3 }[x]) * act && v20.quotaStatus[x].have >= v20.quotaStatus[x].need));
  await E.rebalance('2026-11-20', admin); const v20b = await E.getDayView('2026-11-20', admin);
  const per = (m, x) => v20b.tasks.filter((t) => t.assigneeId === m.id && t.status !== 'CANCELLED' && SM.kindOfTask(t) === x).length; const mem4 = v20b.team.filter((m) => m.active);
  ok('after «توزيع» every person has AT LEAST the minimum of each kind', mem4.every((m) => per(m, 'SCALE') >= 6 && per(m, 'PROBLEM') >= 1 && per(m, 'TEST') >= 2 && per(m, 'MIX') >= 3), mem4.map((m) => ['SCALE', 'PROBLEM', 'TEST', 'MIX'].map((x) => per(m, x)).join('/')).join(' | '));
  ok('…and EVENLY: for each kind the difference between any two people is at most 1', ['SCALE', 'PROBLEM', 'TEST', 'MIX'].every((x) => { const n = mem4.map((m) => per(m, x)); return Math.max(...n) - Math.min(...n) <= 1; }));
  const pv = await E.previewRebalance('2026-11-20'); ok('the preview carries the minimums and the per-kind counts', pv.quota.SCALE === 6 && pv.members.every((m) => 'SCALE' in m && 'PROBLEM' in m && 'TEST' in m && 'MIX' in m));
  // new tasks join the plan
  const mt3 = await E.addManualTask('2026-11-20', { title: 'مهمة جديدة في الخطة', category: 'SCALE' }, admin); ok('a task added to today’s plan waits in the pool until the next distribution', mt3.tasks.find((t) => t.title === 'مهمة جديدة في الخطة').assigneeId === null);
  const q = await E.saveOptions({ quota: { SCALE: 999, TEST: -5 } }); ok('minimums are bounded (0–60) and editable', q.quota.SCALE === 60 && q.quota.TEST === 0);
  await E.saveOptions({ quota: { SCALE: 15, PROBLEM: 4, TEST: 2, MIX: 3 } });
  await E.saveOptions({ autoDistribute: true }); mem.delete('dtk:day:2026-11-21');
  const d4 = await E.generateDay('2026-11-21', { deps: dep(), now: new Date('2026-11-21T09:00:00Z') }); ok('autoDistribute ON hands the tasks out at build time (optional)', d4.tasks.length > 0 && d4.tasks.filter((t) => t.status !== 'CANCELLED').every((t) => t.assigneeId));
  await E.saveOptions({ autoDistribute: false });
}

console.log('\n12. scheduler');
{
  mem.clear(); const calls = [];
  const gen = async (d) => { calls.push(d); await E.generateDay(d, { deps: dep(), now: new Date('2026-11-12T10:00:00Z') }); };
  ok('before the configured time → waits', (await SC.tick({ now: new Date('2026-11-11T22:02:00Z'), gen })).skipped === 'too-early');
  ok('after it → the day is built', (await SC.tick({ now: new Date('2026-11-11T22:10:00Z'), gen })).built === '2026-11-12' && calls.length === 1);
  const again = await SC.tick({ now: new Date('2026-11-12T10:20:00Z'), gen }); ok('already built and fresh → nothing', again.skipped === 'fresh' || !!again.refreshed);
  await E.saveOptions({ autoGenerate: false }); ok('switched off → never builds', (await SC.tick({ now: new Date('2026-11-13T22:10:00Z'), gen })).skipped === 'off');
}

console.log('\n13. «مهامي اليوم» — simple cards, one panel per task, notes + proof images, no duplicates');
{
  // the page's escapeHtml uses the DOM: a tiny stand-in with the same output (text → HTML-escaped) is enough to render the screens here
  globalThis.document = { createElement: () => { let v = ''; return { set textContent(x) { v = String(x); }, get innerHTML() { return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); } }; } };
  const EMP = await imp('../../../js/tasks-emp.js');
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  // — the same job for the same product is ONE task, whatever the wording or the key
  const mk = (key, type, pid, name) => ({ key, type, product: { id: pid, name } });
  const dd = C.dedupeCandidates([mk('scale:p:1', 'SCALE', 1, 'قصافة'), mk('scalelite:p:1', 'SCALE', 1, 'قصافة'), mk('fix:p:1', 'ZERO_ORDERS', 1, 'قصافة'), mk('fix2:p:1', 'CPA', 1, 'قصافة'), mk('test:p:1', 'TEST', 1, 'قصافة'), mk('scale:p:2', 'SCALE', 2, 'فرشاة')], []);
  ok('one scale + one problem + one test per product (a second wording of the same job is dropped)', JSON.stringify(dd.map((c) => c.key)) === JSON.stringify(['scale:p:1', 'fix:p:1', 'test:p:1', 'scale:p:2']), JSON.stringify(dd.map((c) => c.key)));
  ok('…and a finished task of that job today blocks a new one too', C.dedupeCandidates([mk('scalelite:p:1', 'SCALE', 1, 'قصافة')], [{ key: 'scale:p:1', type: 'SCALE', product: { id: 1, name: 'قصافة' }, status: 'DONE' }]).length === 0);
  ok('a cancelled task of that job does not block a new one', C.dedupeCandidates([mk('scalelite:p:1', 'SCALE', 1, 'قصافة')], [{ key: 'scale:p:1', type: 'SCALE', product: { id: 1, name: 'قصافة' }, status: 'CANCELLED' }]).length === 1);

  // — a real day: long technical campaign names stay in the details
  mem.clear(); await E.saveOptions({ autoGenerate: true, autoDistribute: false, quota: { SCALE: 2, PROBLEM: 1, TEST: 1, MIX: 1 } });
  const LONG = 'Quran-Speaker - Test 17 - CBO 500 - Nov 12 - Broad';
  const rowsL = [row({ id: 'L1', pid: null, product: 'x', name: LONG, winner: true, cpa: 40, spend3: 300, orders3: 8 }), row({ id: 'L2', pid: 3, product: 'قصافة', spendToday: 400, ordersToday: 0, spend3: 500, orders3: 0, stock: { status: 'OK', current: 300 } })];
  const depL = { ...dep(), getRows: async () => ({ rows: rowsL, zeroLimit: 150, minSpend: 150 }), getWinners: async () => ({ connected: true, cards: [] }), getBatches: async () => [], getPlan: async () => null };
  const dL = await E.generateDay('2026-11-22', { deps: depL, now: new Date('2026-11-22T09:00:00Z') }); await E.rebalance('2026-11-22', admin);
  const vL = await E.getDayView('2026-11-22', admin); const live = vL.tasks.filter((t) => t.status !== 'CANCELLED' && t.category);
  const sc = live.find((t) => t.type === 'SCALE'); const zr = live.find((t) => t.type === 'ZERO_ORDERS');
  ok('tasks carry their technical details apart (full campaign names in tech.campaigns)', !!sc && !!zr && sc.tech?.campaigns?.includes(LONG) && zr.tech?.campaigns?.length >= 1, JSON.stringify([sc?.tech, zr?.tech]));
  const jobs = live.map(C.jobKey).filter(Boolean); ok('the generated day never repeats a job for a product', new Set(jobs).size === jobs.length, jobs.join());

  // — notes, proof images, who verifies
  const cfgL = await E.getConfig(); const mem0 = cfgL.team.find((m) => m.id === sc.assigneeId); await E.updateMember(mem0.id, { userId: 901 });
  const buyer = { id: 901, name: 'Buyer Z', role: 'EMPLOYEE' }; const other = { id: 902, name: 'Other Z', role: 'EMPLOYEE' };
  ok('who verifies is shown: problems → the SYSTEM (when the problem disappears), scale → the MANAGER', vL.tasks.find((t) => t.id === zr.id).verifyBy === 'SYSTEM' && vL.tasks.find((t) => t.id === sc.id).verifyBy === 'MANAGER');
  ok('a stranger cannot write a note on it', (await rejects(() => E.actOnTask('2026-11-22', sc.id, 'note', { note: 'x' }, other)))?.status === 403);
  let dN = await E.actOnTask('2026-11-22', sc.id, 'note', { note: 'هبدأ بالـABO الأول' }, buyer);
  ok('a note is saved without changing the status', dN.tasks.find((t) => t.id === sc.id).empNote === 'هبدأ بالـABO الأول' && dN.tasks.find((t) => t.id === sc.id).status === 'PENDING');
  ok('proof needs words OR an image — nothing at all is refused', (await rejects(() => E.actOnTask('2026-11-22', sc.id, 'submit', { proof: '' }, buyer)))?.status === 400);
  ok('only real images are accepted (≤ 3, jpeg/png/webp)', (await rejects(() => E.actOnTask('2026-11-22', sc.id, 'submit', { files: [{ name: 'a.exe', data: 'data:application/pdf;base64,AAAA' }] }, buyer)))?.status === 400 && (await rejects(() => E.actOnTask('2026-11-22', sc.id, 'submit', { files: [1, 2, 3, 4].map(() => ({ data: PNG })) }, buyer)))?.status === 400 && (await rejects(() => E.actOnTask('2026-11-22', sc.id, 'submit', { files: [{ data: `data:image/jpeg;base64,${'A'.repeat(1_000_000)}` }] }, buyer)))?.status === 400);
  dN = await E.actOnTask('2026-11-22', sc.id, 'submit', { proof: '', files: [{ name: 'شاشة اسكيل.png', data: PNG }], note: 'خلصت 4 اسكيلات' }, buyer);
  const st = dN.tasks.find((t) => t.id === sc.id);
  ok('an image alone is a valid proof → «تحتاج مراجعة»; the day row keeps only the image metadata (not the pixels)', st.status === 'NEEDS_REVIEW' && st.proofFiles?.length === 1 && !('data' in st.proofFiles[0]) && !JSON.stringify(mem.get('dtk:day:2026-11-22')).includes('iVBORw0KGgo'));
  ok('the buyer’s note travels with the proof', st.empNote === 'خلصت 4 اسكيلات');
  ok('a proof link is kept only if it is a real http(s) link — «javascript:» and quotes never reach the manager’s page', C.validDate('2026-11-22') && !/javascript/.test(JSON.stringify((await E.actOnTask('2026-11-22', zr.id, 'submit', { proof: 'عملت التعديل المطلوب', link: 'javascript:alert(1)' }, { id: 1, name: 'Mahmoud', role: 'ADMIN', email: OWNER, is_owner: true })).tasks.find((t) => t.id === zr.id).proofLink)));
  const f0 = await E.getProofFile('2026-11-22', sc.id, 0, buyer); const f1 = await E.getProofFile('2026-11-22', sc.id, 0, admin);
  ok('the image can be read by the buyer and by the manager — and by nobody else', f0.type === 'image/png' && f0.data === PNG && f1.data === PNG && (await rejects(() => E.getProofFile('2026-11-22', sc.id, 0, other)))?.status === 403 && (await rejects(() => E.getProofFile('2026-11-22', sc.id, 5, admin)))?.status === 404);
  const evw = await E.getDayView('2026-11-22', buyer);
  ok('the buyer sees only his own tasks (and no one else’s numbers) on his screen', evw.admin === false && evw.tasks.every((t) => t.assigneeId === mem0.id) && evw.team.length === 1);

  // — the screen itself (pure rendering)
  ok('shortName keeps the product part: «Quran-Speaker - Test 17 - CBO…» → «Quran-Speaker»', EMP.shortName(LONG) === 'Quran-Speaker' && EMP.shortName('قصافة') === 'قصافة');
  ok('tidy shortens only technical names inside «…» (an ordinary product name stays whole)', EMP.tidy(`اسكيل «${LONG}» و«قصافة»`) === 'اسكيل «Quran-Speaker» و«قصافة»');
  const mine = evw.tasks; const S0 = { date: '2026-11-22', f: { who: 'ALL', cat: 'ALL', types: new Set(), statuses: new Set(), prios: new Set(), q: '' }, page: 1, more: new Set(), proofDraft: {}, mgr: false, me: { user: { name: 'أحمد سامي' } } };
  const board = EMP.employeeBoard(S0, evw);
  ok('the board greets by first name and shows the four sections + total', /مرحباً أحمد/.test(board) && ['اسكيل', 'حل مشاكل', 'تيستات جديدة', 'متابعة', 'إجمالي المهام'].every((w) => board.includes(w)));
  ok('the main cards never show the long technical campaign name', !board.includes(LONG) && !board.includes('Test 17'));
  const scTask = mine.find((t) => t.id === sc.id); const dr = EMP.employeeDrawer(S0, { ...evw, mineId: mem0.id }, { ...scTask, status: 'PENDING' });
  ok('the panel answers: why / what to do / result wanted — with the start + done buttons', ['ليه المهمة دي؟', 'المطلوب منك', 'النتيجة المطلوبة', 'ابدأ المهمة', 'تم التنفيذ'].every((w) => dr.includes(w)));
  ok('…the full technical names live only in «تفاصيل فنية»', dr.includes(LONG) && dr.indexOf(LONG) > dr.indexOf('تفاصيل فنية') && !dr.slice(0, dr.indexOf('تفاصيل فنية')).includes(LONG));
  ok('…notes + proof (text, link, image upload) are there, and it says who verifies', ['ملاحظاتي', 'dxProof', 'dxProofLink', 'dxFiles', 'المدير هيراجع'].every((w) => dr.includes(w)));
  const zt = mine.find((t) => t.id === zr.id); const zdr = zt ? EMP.employeeDrawer(S0, { ...evw, mineId: mem0.id }, { ...zt, status: 'PENDING' }) : '';
  ok('a problem task says the SYSTEM will verify it', !zt || /السيستم هيتأكد/.test(zdr));
  const scPlanTask = { ...scTask, plan: [{ mode: 'ABO', budget: 500 }, { mode: 'CBO', budget: 500 }, { mode: 'ABO', budget: 500 }, { mode: 'CBO', budget: 500 }] };
  ok('four scales stay ONE task, described in one line: «4 اسكيلات: ABO ×2 + CBO ×2 · 500 ج لكل واحد»', EMP.planLine(scPlanTask) === '4 اسكيلات: ABO ×2 + CBO ×2 · 500 ج لكل واحد', EMP.planLine(scPlanTask));
  ok('the wanted result is built from the task’s own numbers (CPA limit / plan) — nothing invented', /تحت 90 ج/.test(EMP.resultText({ type: 'CPA', facts: [{ l: 'حد الإيقاف', v: '90 ج' }] })) && /4 اسكيلات/.test(EMP.resultText(scPlanTask)));
  ok('a missing number is simply not shown (no zero, no guess)', !/undefined|null|NaN/.test(EMP.brief({ type: 'CPA', facts: [], why: '' })) && !/undefined|null|NaN/.test(board + dr));
  const UIX = await imp('../../../js/tasks-ui.js'); const evil = '"><script>alert(1)</script>';
  const mdr = UIX.drawerHtml({ ...S0, mgr: true }, { team: [{ id: 'm', name: 'A' }], mineId: null, log: [] }, { ...scTask, status: 'NEEDS_REVIEW', proof: evil, empNote: evil, proofFiles: [{ name: 'a.png' }], submittedBy: 'B' });
  ok('the manager sees the buyer’s proof image and note — and text from the buyer is always escaped', mdr.includes(`/api/daily-tasks/proof/${scTask.id}/0?date=2026-11-22`) && mdr.includes('ملاحظته') && !mdr.includes('<script>') && !mdr.includes('"><script'));
  ok('the buyer’s own panel escapes everything he typed too', !EMP.employeeDrawer({ ...S0, proofDraft: { [scTask.id]: { text: evil, link: evil, note: evil } } }, { ...evw, mineId: mem0.id }, { ...scTask, status: 'PENDING', empNote: evil }).includes('<script>'));
  ok('«منذ …» ages are plain Arabic', EMP.ago(new Date(Date.now() - 10 * 60000).toISOString()) === 'منذ 10 دقائق' && EMP.ago(new Date(Date.now() - 3 * 3600000).toISOString()) === 'منذ 3 ساعات' && EMP.ago(new Date(Date.now() - 2 * 86400000).toISOString()) === 'منذ يومين');
}

console.log('\n9. product ownership — one buyer answers for a product; its tasks go to them');
{
  const O = await imp('../services/dailyTasks/owners.js');
  const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
  const r1 = O.splitByCounts({ keys, owners: {}, counts: { m0: 3, m1: 2 } });
  ok('each buyer gets exactly the number asked, biggest products spread between them, the rest stay free', Object.values(r1).filter((m) => m === 'm0').length === 3 && Object.values(r1).filter((m) => m === 'm1').length === 2 && r1.a === 'm0' && r1.b === 'm1' && !r1.f, JSON.stringify(r1));
  const r2 = O.splitByCounts({ keys, owners: r1, counts: { m0: 3, m1: 3 } });
  ok('running it again moves nothing that is already held', Object.entries(r1).every(([k, m]) => r2[k] === m) && r2.f === 'm1');
  const r3 = O.splitByCounts({ keys, owners: r2, counts: { m0: 1 } });
  ok('lowering a number releases the smallest ones; a buyer not mentioned is left alone', Object.values(r3).filter((m) => m === 'm0').length === 1 && r3.a === 'm0' && Object.values(r3).filter((m) => m === 'm1').length === 3, JSON.stringify(r3));

  const team = members(3);
  const owned = [task({ key: 'o1', product: { id: null, name: 'x' } }), task({ key: 'o2', product: { id: null, name: 'x2' } }), task({ key: 'o3', product: { id: null, name: 'x3' } })];
  for (const t of owned) t.ownerId = 'm2';
  C.distribute(owned, { members: team, date: '2026-11-22' });
  ok('the fair distribution always gives an owned task to its owner', owned.every((t) => t.assigneeId === 'm2'));
  const away = [task({ key: 'o4' })]; away[0].ownerId = 'gone';
  C.distribute(away, { members: team, date: '2026-11-22' });
  ok('owner off / gone today → the task is still given to someone', !!away[0].assigneeId && away[0].assigneeId !== 'gone');

  const list = [task({ key: 'p1' }), task({ key: 'p2' }), task({ key: 'p3' }), task({ key: 'p4' })];
  list[1].assigneeId = 'm0'; list[2].assigneeId = 'm0'; list[2].status = 'IN_PROGRESS'; list[3].assigneeId = 'm0'; list[3].source = 'MANUAL';
  O.applyOwners(list, () => 'm1', team);
  ok('building the day gives the owner only the tasks nobody has', list[0].assigneeId === 'm1' && list[1].assigneeId === 'm0' && list.every((t) => t.ownerId === 'm1'));
  O.applyOwners(list, () => 'm1', team, { reassign: true });
  ok('changing ownership moves not-started tasks, never a started one or a hand-given one', list[1].assigneeId === 'm1' && list[2].assigneeId === 'm0' && list[3].assigneeId === 'm0');
  O.applyOwners(list, () => null, team, { reassign: true });
  ok('a released product keeps its tasks where they are and drops the owner mark', list[1].assigneeId === 'm1' && !list[1].ownerId);

  const cfg = await E.getConfig(); const [a, b] = cfg.team.filter((m) => m.active !== false);
  await E.updateMember(a.id, { userId: 501 });
  const names = { k1: 'كاب', k2: 'خاتم', k3: 'جورب' };
  const lookup = async () => ({ canon: (k) => (k === 'k3old' ? 'k3' : k), keyOfCampaign: new Map([['c9', 'k2']]), keyOfName: (n) => Object.keys(names).find((k) => names[k] === n) || null, has: (k) => !!names[k], nameOf: (k) => names[k], idOf: () => 7 });
  const overview = async () => ({ window: {}, activeKnown: true, rows: ['k1', 'k2'].map((key, i) => ({ key, id: i + 1, name: names[key], spend: 100 - i, orders: 2, cpa: 50, activeCampaigns: 1 })) });
  const deps = { lookup, overview };
  await O.setOwner({ keys: ['k1', 'k3old'], memberId: a.id }, { deps });
  await O.setOwner({ keys: ['k2'], memberId: b.id }, { deps });
  const resolve = await O.ownerResolver(deps);
  ok('a task is placed by its campaign first, then by its product name; unknown ones have no owner', resolve({ campaignId: 'c9', product: { name: 'كاب' } }) === b.id && resolve({ product: { name: 'كاب' } }) === a.id && resolve({ product: { name: 'حاجة تانية' } }) === null);
  const mine = await O.productsView({ id: 501, role: 'ADMIN' }, { deps });
  ok('a buyer (whatever the account role) sees only their own products, including a quiet one', mine.admin === false && mine.linked && mine.rows.map((r) => r.key).sort().join() === 'k1,k3' && mine.members.length === 1, JSON.stringify(mine.rows.map((r) => r.key)));
  const stranger = await O.productsView({ id: 999, role: 'ADMIN' }, { deps });
  ok('an account that is no media buyer sees no product at all', stranger.rows.length === 0 && stranger.linked === false);
  ok('a made-up member or product is refused', (await rejects(() => O.setOwner({ keys: ['k1'], memberId: 'nobody' }, { deps })))?.status === 404 && (await rejects(() => O.setOwner({ keys: ['zzz'], memberId: a.id }, { deps })))?.status === 400);
  ok('a count must be a whole number', (await rejects(() => O.splitProducts({ keys: ['k1'], counts: { [a.id]: 1.5 } }, { deps })))?.status === 400);
  await O.setOut({ keys: ['k1'], out: true }, { deps });
  const gone = await O.productsView({ id: 501, role: 'ADMIN' }, { deps });
  ok('a sold-out product leaves its owner', gone.rows.every((r) => r.key !== 'k1') && !JSON.parse(mem.get('dtk:owners')).k1);
  const sp = await O.splitProducts({ keys: ['k1', 'k2'], counts: { [a.id]: 5 } }, { deps });
  ok('…and is never handed out again by a split', sp.assigned === 1 && !JSON.parse(mem.get('dtk:owners')).k1, JSON.stringify(sp));
  await O.setOut({ keys: ['k1'], out: false }, { deps });
  ok('…until it is brought back', JSON.parse(mem.get('dtk:out')).length === 0);
  await O.setOut({ keys: ['k1'], out: true }, { deps }); await O.setOwner({ keys: ['k1'], memberId: a.id }, { deps });
  ok('handing a taken-out product to someone brings it back too', JSON.parse(mem.get('dtk:out')).length === 0 && JSON.parse(mem.get('dtk:owners')).k1 === a.id);
  await O.setOut({ keys: ['k2'], out: true }, { deps });
  const only = await O.splitProducts({ keys: ['k2', 'k3'], counts: { [a.id]: 2 }, exclude: ['k1'] }, { deps });
  const own = JSON.parse(mem.get('dtk:owners')), outNow = JSON.parse(mem.get('dtk:out'));
  ok('ticked products are the ones handed out (a taken-out one comes back); the rest leave the distribution', only.assigned === 2 && only.excluded === 1 && own.k2 === a.id && own.k3 === a.id && !own.k1 && outNow.join() === 'k1', JSON.stringify({ only, own, outNow }));
  ok('a bad count changes nothing, not even the exclusions', (await rejects(() => O.splitProducts({ keys: ['k1'], counts: { [a.id]: -1 }, exclude: ['k2'] }, { deps })))?.status === 400 && JSON.parse(mem.get('dtk:out')).join() === 'k1');
  // — automatic distribution with owners: each task to the owner of ITS product, nothing else moves
  await O.setOwner({ keys: ['k1'], memberId: a.id }, { deps }); await O.setOwner({ keys: ['k2'], memberId: b.id }, { deps });
  const S2 = await imp('../services/dailyTasks/store.js'); const dayD = '2026-11-23'; const ids = {};
  await S2.updateDay(dayD, (day) => {
    const mk = (key, extra) => { const t = C.makeTask({ type: 'REVIEW', key, title: key, ...extra }, { date: dayD }); ids[key] = t.id; return t; };
    const free = mk('t-free', { product: { id: null, name: 'حاجة تانية' } }); free.assigneeId = b.id;
    const wrong = mk('t-wrong', { product: { id: null, name: 'كاب' } }); wrong.assigneeId = b.id;
    day.tasks.push(mk('t-own', { product: { id: null, name: 'كاب' } }), mk('t-camp', { campaignId: 'c9' }), free, mk('t-none', { product: { id: null, name: 'حاجة تانية' } }), wrong);
  });
  const pv = await E.previewRebalance(dayD, deps);
  ok('the preview says tasks go to their product’s owner, and how many stay as they are', pv.mode === 'OWNERS' && pv.moving === 3 && pv.moved === 1 && pv.fromPool === 2 && pv.staying === 2, JSON.stringify({ mode: pv.mode, moving: pv.moving, moved: pv.moved, staying: pv.staying }));
  const before = (await S2.loadDay(dayD)).tasks.find((t) => t.id === ids['t-own']).assigneeId;
  ok('…and the preview saves nothing', before === null);
  await E.rebalance(dayD, { name: 'admin' }, deps);
  const after = (await S2.loadDay(dayD)).tasks; const who = (k) => after.find((t) => t.id === ids[k]).assigneeId;
  ok('automatic distribution: each task goes to the owner of its product (by name or by campaign)', who('t-own') === a.id && who('t-camp') === b.id);
  ok('…a task with someone else’s product is taken back to its owner', who('t-wrong') === a.id);
  ok('…a task with no owner stays exactly where it was (given or free) — no even split', who('t-free') === b.id && who('t-none') === null);
  await E.removeMember(b.id, { name: 'admin' });
  ok('removing a buyer frees their products', !Object.values(JSON.parse(mem.get('dtk:owners'))).includes(b.id));
}

console.log(`\n${fail ? '❌' : '✅'} ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
