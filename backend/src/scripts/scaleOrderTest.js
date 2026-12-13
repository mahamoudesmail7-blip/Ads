// «نفّذلي اسكيل» from the chat: question → plan → one «نفّذ» → the bulk sequencer (fake executeScale: nothing reaches Meta). Isolated test database only.
import './_testGuard.js';
import { prisma } from '../prisma.js';
import { normName, resolveStartAt, readCopies, buildItems, totalDailyEgp, prepareScaleOrder, approveScaleOrder } from '../services/assistantTasks/scaleOrder.js';
import { resolveTaskStatus } from '../services/assistantTasks/taskEngine.js';
import { validatePlan, _resetForTests } from '../services/amb/scaleBulk.js';

let pass = 0, fail = 0;
const ok = (c, m, extra) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.log('  ✗', m, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };
const wait = async (fn) => { for (let i = 0; i < 100; i++) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 30)); } return false; };

// 1) pure pieces
ok(normName('Luma-Force') === normName('luma force') && normName('أداة') === normName('اداه'), 'names match across spelling');
const at = (iso) => Date.parse(iso);
const toUtc = (d, t) => new Date(`${d}T${t}:00+02:00`);
ok(resolveStartAt({ startTime: '00:00', copies: 2, now: at('2026-12-12T18:00:00+02:00'), toUtc }).startAt === '2026-12-13T00:00', '«12 بليل» is the coming midnight');
ok(resolveStartAt({ startTime: '23:00', copies: 2, now: at('2026-12-12T18:00:00+02:00'), toUtc }).startAt === '2026-12-12T23:00', 'a later hour today stays today');
ok(resolveStartAt({ startTime: '00:00', copies: 2, now: at('2026-12-12T23:58:00+02:00'), toUtc }).startAt === '2026-12-14T00:00', 'too close to midnight moves to the next one');
ok(resolveStartAt({ startTime: '00:00', startDate: '2026-12-12', copies: 1, now: at('2026-12-12T18:00:00+02:00'), toUtc }).ok === false, 'a past date the user named is refused, not moved');
ok(readCopies(undefined).needsCount === true, 'no count → ask');
const two = readCopies([{ budgetMode: 'ABO', count: 1 }, { budgetMode: 'CBO', count: 1 }], { budgetEgp: 300 });
ok(two.ok && two.rows.length === 2 && totalDailyEgp(two.rows) === 600, '1 ABO + 1 CBO by 300 = 600 a day', two);
ok(readCopies([{ budgetMode: 'CBO', count: 1 }]).ok === false && readCopies([{ budgetMode: 'CBO', budgetEgp: 300, count: 16 }]).ok === false, 'a missing budget or too many copies is a question');
const card = { sourceCampaignId: 'c1', winningAdIds: ['a1', 'a2'] };
const items = buildItems(card, two.rows, 'X');
ok(items.length === 2 && items[0].adSets[0].dailyBudgetEgp === 300 && items[1].campaignBudgetEgp === 300, 'items carry the budgets', items);
let refused = false; try { validatePlan({ items, startMode: 'RUN_NOW' }); } catch { refused = true; }
ok(refused && validatePlan({ items, startMode: 'RUN_NOW' }, { allowRepeat: true }).items.length === 2, 'the screen still refuses a repeated campaign; a chat order may repeat it');

// 2) the conversation
const mk = (email, extra) => prisma.user.create({ data: { email, name: email, password_hash: 'x', status: 'ACTIVE', permissions: '{}', ...extra } });
const owner = await mk('order-owner@example.invalid', { role: 'ADMIN', is_owner: true });
const blocked = await mk('order-blocked@example.invalid', { role: 'ADMIN', is_owner: false, permissions: JSON.stringify({ access: { tabs: { 'amb:scale': 'hidden' } } }) });
const winnerCard = (id, productName, orders, extra = {}) => ({ sourceCampaignId: id, sourceCampaignName: `${productName} camp ${id}`, productName, displayName: productName, orders, cpa: 40, spend: orders * 40, winningAdIds: ['a1'], decisionStatus: 'PENDING', window: { label: 'أمس' }, ...extra });
const deps = {
  accounts: async () => [{ id: 'act_1', name: 'Ahmed', isPrimary: true }, { id: 'act_2', name: 'Hady', isPrimary: false }],
  winners: async ({ windowName, adAccountId }) => ({ cards: windowName === 'today' ? [] : adAccountId === 'act_2' ? [winnerCard('h1', 'Luma Force', 9)] : [winnerCard('p1', 'Luma Force', 3), winnerCard('p2', 'Other', 20)] }),
};
const base = { product: 'Luma-Force', userId: owner.id };
ok((await prepareScaleOrder({ ...base, userId: blocked.id }, deps)).ok === false, 'an account without the scale tab cannot order');
const q1 = await prepareScaleOrder({ ...base, budgetMode: 'ABO', budgetEgp: 200, startTime: '00:00' }, deps);
ok(q1.needsInput && /كام اسكيل/.test(q1.question) && q1.source.orders === 9 && q1.source.account === 'Hady', 'asks how many, and already found the best winner across accounts', q1);
const copies = [{ budgetMode: 'ABO', budgetEgp: 300, count: 1 }, { budgetMode: 'CBO', budgetEgp: 300, count: 1 }];
ok((await prepareScaleOrder({ ...base, copies }, deps)).needsInput === true, 'no start time → asks, never assumes «now»');
ok((await prepareScaleOrder({ ...base, product: 'nothing', copies, startMode: 'RUN_NOW' }, deps)).ok === false, 'no winner → nothing is prepared');
const before = await prisma.assistantTask.count();
const first = await prepareScaleOrder({ ...base, copies, startTime: '00:00' }, deps);
ok(first.ok && first.task?.status === 'WAITING_FOR_APPROVAL' && first.task.preparedPayload.totalDailyEgp === 600 && first.task.preparedPayload.accountId === 'act_2' && /T00:00$/.test(first.task.preparedPayload.startAt), 'the plan waits for «نفّذ»', first);
const second = await prepareScaleOrder({ ...base, copies, startMode: 'RUN_NOW' }, deps);
const old = await prisma.assistantTask.findUnique({ where: { task_uuid: first.task.taskUuid } });
ok(old.status === 'CANCELLED' && (await prisma.assistantTask.count()) === before + 2, 'a changed order replaces the unapproved one');

// 3) «نفّذ»
const calls = [];
const exec = async (a) => { calls.push(a); return { scaleCampaignName: `S${calls.length}`, decisionId: calls.length }; };
const row = () => prisma.assistantTask.findUnique({ where: { task_uuid: second.task.taskUuid } });
ok((await approveScaleOrder({ task: await row(), userId: owner.id, approvalHash: 'nope' }, { exec })).error === 'STALE_APPROVAL' && calls.length === 0, 'a wrong hash runs nothing');
ok((await approveScaleOrder({ task: await row(), userId: blocked.id, approvalHash: second.task.approvalHash }, { exec })).error === 'FORBIDDEN' && calls.length === 0, 'no scale access → nothing runs');
const waitingRow = await row();
const go = await approveScaleOrder({ task: waitingRow, userId: owner.id, approvalHash: second.task.approvalHash }, { exec, sleep: async () => {}, gapSeconds: 5 });
ok(go.ok && go.task.status === 'RUNNING', 'starts at once', go);
ok((await approveScaleOrder({ task: waitingRow, userId: owner.id, approvalHash: second.task.approvalHash }, { exec })).ok === false, 'a double click starts nothing twice');
let last;
await wait(async () => { last = (await resolveTaskStatus({ taskId: second.task.taskUuid })).task; return !['RUNNING', 'VERIFYING'].includes(last.status); });
ok(last.status === 'COMPLETED' && last.orderProgress.done === 2 && calls.length === 2, 'both copies created, task closed', last);
ok(calls[0].budgetMode === 'ABO' && calls[0].adSets[0].dailyBudgetEgp === 300 && calls[1].campaignBudgetEgp === 300 && calls.every((c) => c.adAccountId === 'act_2' && c.startMode === 'RUN_NOW' && c.windowName === 'yesterday'), 'executeScale receives exactly the approved plan', calls);
ok((await resolveTaskStatus({ taskId: second.task.taskUuid })).task.orderProgress.done === 2, 'the result is still there afterwards');

// 4) a failure is told as it is
_resetForTests();
const third = await prepareScaleOrder({ ...base, copies, startMode: 'RUN_NOW' }, deps);
await approveScaleOrder({ task: await prisma.assistantTask.findUnique({ where: { task_uuid: third.task.taskUuid } }), userId: owner.id, approvalHash: third.task.approvalHash }, { exec: async () => { throw new Error('إيقاف الطوارئ مفعّل'); }, sleep: async () => {}, gapSeconds: 5 });
await wait(async () => { last = (await resolveTaskStatus({ taskId: third.task.taskUuid })).task; return !['RUNNING', 'VERIFYING'].includes(last.status); });
ok(last.status === 'FAILED' && /الطوارئ/.test(last.error), 'a blocked write ends FAILED with the reason', last);

// 5) Meta slower than our patience: never told as «nothing was created»
_resetForTests();
const seen = [];
const fourth = await prepareScaleOrder({ ...base, copies, startMode: 'RUN_NOW' }, deps);
await approveScaleOrder({ task: await prisma.assistantTask.findUnique({ where: { task_uuid: fourth.task.taskUuid } }), userId: owner.id, approvalHash: fourth.task.approvalHash }, { exec: async (a) => { seen.push(a.waitTimeoutMs); throw new Error('انتهت مهلة الانتظار والنسخ لسه شغال على ميتا (CLONING)'); }, sleep: async () => {}, gapSeconds: 5 });
await wait(async () => { last = (await resolveTaskStatus({ taskId: fourth.task.taskUuid })).task; return !['RUNNING', 'VERIFYING'].includes(last.status); });
ok(seen[0] === 20 * 60_000, 'a chat order waits 20 minutes per clone', seen);
ok(last.status === 'PARTIALLY_COMPLETED' && last.orderProgress.stillRunning === true && seen.length === 1 && last.orderProgress.skipped === 1, 'still cloning is not «failed», and the next copy is not piled on', last);

console.log(`\n${pass} passed, ${fail} failed`);
await prisma.$disconnect();
process.exit(fail ? 1 : 0);
