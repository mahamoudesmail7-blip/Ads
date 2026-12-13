// «نفّذلي اسكيل»: the chat assistant takes an order in plain words («اسكيل على المنتج X — 1 CBO و 1 ABO، كل واحد 300، تشتغل 12 بليل»), turns it into one plan,
// and — after ONE press of «نفّذ» on the plan — runs it by itself.
//
// Nothing here writes to Meta. It only picks the winning campaign (the SAME listScaleWinners rule as the «جاهزة للاسكيل» screen), builds the items and hands them
// to the EXISTING bulk sequencer (scaleBulk.startBulk → executeScale), so the Emergency Stop / write lock, the Meta throttle stop, the PAUSED-and-proof verification
// and the decision row of a hand-made scale all apply unchanged. No number is guessed: budgets, counts and the start time come from the user's words.
import { prisma } from '../../prisma.js';
import { logger } from '../../logger.js';
import { levelFor } from '../access/access.js';
import { startBulk, getBatch, currentBatch, accountKeyOf, MAX_ITEMS, DEFAULT_GAP_S, WAIT_TIMEOUT_RE } from '../amb/scaleBulk.js';
import { cairoLocalToUtc } from '../amb/cloneEngine.js';
import { createTask, transitionTask, patchTask, enterWaitingForApproval, computeApprovalHash, serializeTask } from './taskEngine.js';

export const KIND = 'SCALE_ORDER';
export const TOOL = 'prepare_scale_order';
const TZ = 'Africa/Cairo';
/** The numbers are read from the freshest window that actually has a winner for the product. */
const WINDOWS = ['today', 'yesterday', 'last3', 'last7'];
/** Time left for the owner to read the plan and press «نفّذ» before a scheduled start is considered too close. */
const APPROVAL_LEAD_MS = 10 * 60_000;
const MAX_ADSETS = 10;
/** A chat order waits longer for each clone than the screen (Meta paces a busy account: a real 1-ad clone took over 5 minutes). The next copy still starts only after this one ended. */
export const ORDER_WAIT_MS = 20 * 60_000;

/** Arabic / Latin name matching: «Luma-Force» = «luma force», «إ/أ/آ» = «ا», «ة» = «ه», «ى» = «ي». */
export const normName = (s) => String(s || '').toLowerCase()
  .replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
  .replace(/[^\p{L}\p{N}]+/gu, '');

const cairoParts = (ms) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
  .formatToParts(new Date(ms)).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
const dayOf = (ms) => { const p = cairoParts(ms); return `${p.year}-${p.month}-${p.day}`; };
const nextDay = (d) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };

/** «الساعة 12 بليل» → the next Cairo "YYYY-MM-DDT00:00" that is still far enough away. A date the user named himself is never moved. */
export function resolveStartAt({ startTime, startDate, copies, now = Date.now(), toUtc = cairoLocalToUtc }) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(startTime || '').trim());
  if (!m) return { ok: false, error: 'محتاج ساعة البداية (مثلًا 00:00 لمنتصف الليل).' };
  const time = `${m[1].padStart(2, '0')}:${m[2]}`;
  const earliest = now + (Math.max(1, copies) - 1) * DEFAULT_GAP_S * 1000 + 180_000 + APPROVAL_LEAD_MS;
  const at = (d) => toUtc(d, time)?.getTime() ?? NaN;
  if (startDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !(at(startDate) > earliest)) return { ok: false, error: `ميعاد ${startDate} الساعة ${time} فات أو قريب جدًا — اختار ميعاد أبعد أو قول «دلوقتي».` };
    return { ok: true, startAt: `${startDate}T${time}` };
  }
  let d = dayOf(now);
  for (let i = 0; i < 3 && !(at(d) > earliest); i++) d = nextDay(d);
  return { ok: true, startAt: `${d}T${time}` };
}

/** The user's copies («2: واحد CBO وواحد ABO بـ300») → clean rows, or the question that is still unanswered. */
export function readCopies(copies, { budgetMode, budgetEgp } = {}) {
  const rows = (Array.isArray(copies) ? copies : []).filter(Boolean);
  if (!rows.length) return { ok: false, needsCount: true };
  const out = [];
  for (const r of rows) {
    const mode = String(r.budgetMode || budgetMode || '').toUpperCase();
    const budget = Number(r.budgetEgp ?? budgetEgp);
    const count = r.count === undefined || r.count === null ? 1 : Number(r.count);
    const adSets = mode === 'ABO' && r.adSetsCount ? Number(r.adSetsCount) : 1;
    if (mode !== 'CBO' && mode !== 'ABO') return { ok: false, question: 'كل اسكيل CBO ولا ABO؟' };
    if (!(budget > 0)) return { ok: false, question: `ميزانية اسكيل الـ${mode} كام في اليوم (بالجنيه)؟` };
    if (!Number.isInteger(count) || count < 1) return { ok: false, question: 'عدد الاسكيلات لازم رقم صحيح (1 أو أكتر).' };
    if (!Number.isInteger(adSets) || adSets < 1 || adSets > MAX_ADSETS) return { ok: false, question: `عدد المجموعات الإعلانية لازم من 1 لـ${MAX_ADSETS}.` };
    out.push({ budgetMode: mode, budgetEgp: budget, count, adSets });
  }
  if (out.reduce((t, r) => t + r.count, 0) > MAX_ITEMS) return { ok: false, question: `أقصى عدد في الأمر الواحد ${MAX_ITEMS} اسكيل — قسّمهم على أكتر من أمر.` };
  return { ok: true, rows: out };
}

/** One item per campaign to create. «ABO بـ300» = ad set(s) of 300 each holding the winning ads; «CBO بـ300» = a 300 campaign budget. */
export function buildItems(card, rows, label) {
  const items = [];
  for (const r of rows) {
    for (let i = 0; i < r.count; i++) {
      const base = { sourceCampaignId: String(card.sourceCampaignId), label: `${label} · ${r.budgetMode} ${r.budgetEgp} ج #${items.length + 1}`, budgetMode: r.budgetMode };
      items.push(r.budgetMode === 'CBO'
        ? { ...base, campaignBudgetEgp: r.budgetEgp, selectedAdIds: [...card.winningAdIds] }
        : { ...base, adSets: Array.from({ length: r.adSets }, () => ({ dailyBudgetEgp: r.budgetEgp, selectedAdIds: [...card.winningAdIds] })) });
    }
  }
  return items;
}
export const totalDailyEgp = (rows) => rows.reduce((t, r) => t + r.budgetEgp * r.adSets * r.count, 0);

const STATUS_RANK = { PENDING: 0, EXECUTED: 1, FAILED: 2 }; // REJECTED (the owner said no) and APPROVED (being built right now) are never picked

async function defaultAccounts() {
  const { listViewAccounts } = await import('../amb/viewAccounts.js');
  const { getAmbSettings } = await import('../amb/settings.js');
  const settings = await getAmbSettings();
  const reportOnly = new Set((settings?.ambReportOnlyAccountIds || []).map(String)); // «للمتابعة فقط» accounts cannot be scaled
  return (await listViewAccounts()).accounts.filter((a) => !reportOnly.has(String(a.id)));
}
async function defaultWinners(args) {
  const { listScaleWinners } = await import('../amb/scaleWinners.js');
  return listScaleWinners(args);
}

/** The winning campaigns that match the product / campaign name the user said, across the scalable accounts, best first. */
export async function findCandidates({ product, accountName }, { accounts = defaultAccounts, winners = defaultWinners } = {}) {
  const want = normName(product);
  let list = await accounts();
  if (accountName) {
    const a = normName(accountName);
    const picked = list.filter((x) => normName(x.name).includes(a));
    if (picked.length) list = picked;
  }
  const known = new Set(); const unreadable = new Set();
  for (const windowName of WINDOWS) {
    const found = [];
    for (const acc of list) {
      let data;
      try { data = await winners({ windowName, includeResolved: true, adAccountId: acc.isPrimary ? null : acc.id }); }
      catch (err) { unreadable.add(acc.name); logger.warn('[scaleOrder] winners read failed', { adAccountId: acc.id, message: err.message }); continue; }
      for (const c of data?.cards || []) {
        const names = [c.productName, c.sourceCampaignName, c.displayName].filter(Boolean);
        known.add(c.productName || c.sourceCampaignName);
        if (!want || !names.some((n) => normName(n).includes(want))) continue;
        if (!(c.decisionStatus in STATUS_RANK) || !c.winningAdIds?.length) continue;
        found.push({ card: c, account: acc, exact: names.some((n) => normName(n) === want) });
      }
    }
    if (found.length) {
      const best = found.some((f) => f.exact) ? found.filter((f) => f.exact) : found;
      best.sort((x, y) => (STATUS_RANK[x.card.decisionStatus] - STATUS_RANK[y.card.decisionStatus]) || (y.card.orders - x.card.orders) || ((x.card.cpa ?? 1e9) - (y.card.cpa ?? 1e9)));
      return { matches: best, windowName, windowLabel: best[0].card.window?.label || windowName, known: [...known], unreadable: [...unreadable] };
    }
  }
  return { matches: [], windowName: null, windowLabel: null, known: [...known], unreadable: [...unreadable] };
}

async function loadUser(userId) {
  const u = await prisma.user.findUnique({ where: { id: Number(userId) }, select: { is_owner: true, role: true, permissions: true } });
  if (!u) return null;
  let permissions = {};
  try { permissions = typeof u.permissions === 'string' ? JSON.parse(u.permissions || '{}') : (u.permissions || {}); } catch { permissions = {}; }
  return { ...u, permissions };
}
/** «صلاحيات التابات»: an account that cannot use the scale tab cannot order a scale from the chat either. */
async function mayScale(userId) { const u = await loadUser(userId); return !!u && levelFor(u, 'amb:scale') === 'full'; }
const NO_ACCESS = 'حسابك مش واخد صلاحية الاسكيل — كلّم صاحب الحساب.';

/** The chat tool. Returns a question (needsInput), an honest refusal, or a plan task waiting for «نفّذ». */
export async function prepareScaleOrder(input = {}, deps = {}) {
  const { product, copies, budgetMode, budgetEgp, startMode, startTime, startDate, accountName, userId, conversationRef } = input;
  const now = deps.now ? deps.now() : Date.now();
  if (!(await mayScale(userId))) return { ok: false, error: NO_ACCESS };
  if (!normName(product)) return { ok: true, needsInput: true, question: 'اسكيل على أنهي منتج؟' };

  const found = await findCandidates({ product, accountName }, deps);
  if (!found.matches.length) {
    return {
      ok: false,
      error: `مفيش حملة رابحة (أوردر على الأقل وكوست 80 ج أو أقل) باسم «${product}» في آخر 7 أيام، فماعملتش حاجة.`,
      winnersAvailable: found.known.slice(0, 20), unreadableAccounts: found.unreadable,
    };
  }
  const distinct = [...new Set(found.matches.map((m) => m.card.productName).filter(Boolean).map(normName))];
  if (distinct.length > 1) return { ok: true, needsInput: true, question: 'فيه أكتر من منتج بالاسم ده، تقصد أنهي؟', choices: [...new Set(found.matches.map((m) => m.card.productName).filter(Boolean))] };

  const { card, account } = found.matches[0];
  const name = card.productName || card.sourceCampaignName;
  const source = { campaign: card.sourceCampaignName, account: account.name, orders: card.orders, cpa: card.cpa, window: found.windowLabel, winningAds: card.winningAdIds.length };

  const read = readCopies(copies, { budgetMode, budgetEgp });
  if (!read.ok) {
    return { ok: true, needsInput: true, source, question: read.needsCount ? 'عايز كام اسكيل؟ وكل واحد CBO ولا ABO وبميزانية كام؟' : read.question };
  }
  const count = read.rows.reduce((t, r) => t + r.count, 0);

  const mode = String(startMode || '').toUpperCase() === 'SCHEDULE' || startTime ? 'SCHEDULE' : String(startMode || '').toUpperCase() === 'RUN_NOW' ? 'RUN_NOW' : null;
  if (!mode) return { ok: true, needsInput: true, source, question: 'يشتغلوا إمتى؟ دلوقتي ولا الساعة كام؟' };
  let startAt = null;
  if (mode === 'SCHEDULE') {
    const s = resolveStartAt({ startTime, startDate, copies: count, now });
    if (!s.ok) return { ok: true, needsInput: true, source, question: s.error };
    startAt = s.startAt;
  }

  const plan = {
    product: name, sourceCampaignId: String(card.sourceCampaignId), sourceCampaignName: card.sourceCampaignName,
    accountId: account.isPrimary ? null : account.id, accountName: account.name,
    windowName: found.windowName, evidence: { window: found.windowLabel, orders: card.orders, cpa: card.cpa, spend: card.spend, winningAds: card.winningAdIds.length },
    copies: read.rows, items: buildItems(card, read.rows, name), count, totalDailyEgp: totalDailyEgp(read.rows),
    startMode: mode, startAt,
    alreadyScaled: card.decisionStatus === 'EXECUTED', lastAttemptFailed: card.decisionStatus === 'FAILED',
    otherWinners: found.matches.slice(1, 4).map((m) => ({ campaign: m.card.sourceCampaignName, account: m.account.name, orders: m.card.orders, cpa: m.card.cpa })),
  };

  // the user changed his mind («خليهم 400»): the older unapproved plan of the same campaign is dropped, so only one «نفّذ» is ever on the table
  await prisma.assistantTask.updateMany({ where: { user_id: userId, kind: KIND, entity_id: plan.sourceCampaignId, status: 'WAITING_FOR_APPROVAL' }, data: { status: 'CANCELLED' } });
  const task = await createTask({ userId, kind: KIND, toolName: TOOL, entityId: plan.sourceCampaignId, entityType: 'campaign', entityName: name, inputJson: {}, conversationRef });
  await transitionTask({ taskId: task.task_uuid, to: 'PREPARING', patch: { progress: 30 } });
  const ready = await enterWaitingForApproval({ taskId: task.task_uuid, ambRecommendationId: null, preparedPayload: plan, actionType: KIND, recUpdatedAt: null });
  return { ok: true, task: serializeTask(ready), note: 'الخطة جاهزة — محتاجة ضغطة «نفّذ» من المستخدم. ماتقولش إنها اتنفذت.' };
}

/** «نفّذ»: hash-bound like every other approval, then handed to the bulk sequencer. Returns at once; the card follows the progress. */
export async function approveScaleOrder({ task, userId, approvalHash }, deps = {}) {
  const plan = task.prepared_payload_json ? JSON.parse(task.prepared_payload_json) : null;
  const expected = computeApprovalHash({ taskUuid: task.task_uuid, toolName: task.tool_name, entityId: task.entity_id, actionType: task.kind, preparedPayload: plan, recUpdatedAt: null });
  if (!plan || !approvalHash || approvalHash !== expected) return { ok: false, error: 'STALE_APPROVAL', message: 'الخطة اتغيرت — اطلبها تاني.', task: serializeTask(task) };
  if (!(await mayScale(userId))) return { ok: false, error: 'FORBIDDEN', message: NO_ACCESS, task: serializeTask(task) };

  const running = currentBatch(accountKeyOf(plan.accountId));
  if (running) return { ok: false, error: 'CONFLICT', message: `فيه اسكيل شغال على حساب ${plan.accountName} دلوقتي (${running.counts.done}/${running.counts.total}) — اضغط «نفّذ» تاني لما يخلص.`, task: serializeTask(task) };

  // claim the task first (a double click must never start two batches)
  const claimed = await prisma.assistantTask.updateMany({ where: { task_uuid: task.task_uuid, status: 'WAITING_FOR_APPROVAL' }, data: { status: 'RUNNING', approved_at: new Date(), approved_by_id: userId || null, progress: 5 } });
  if (!claimed.count) return { ok: false, error: 'CONFLICT', message: 'الأمر ده اتنفّذ بالفعل.' };

  let batch;
  try {
    const run = deps.exec || (await import('../amb/scaleWinners.js')).executeScale;
    const exec = (args) => run({ ...args, waitTimeoutMs: ORDER_WAIT_MS });
    batch = startBulk({ items: plan.items, startMode: plan.startMode, startAt: plan.startAt, gapSeconds: deps.gapSeconds || DEFAULT_GAP_S, windowName: plan.windowName, userId, adAccountId: plan.accountId },
      { exec, toUtc: cairoLocalToUtc, sleep: deps.sleep || null, allowRepeat: true });
  } catch (err) {
    const failed = await transitionTask({ taskId: task.task_uuid, to: 'FAILED', patch: { error: err.message } });
    return { ok: false, error: 'EXECUTION_FAILED', message: err.message, task: serializeTask(failed) };
  }
  const saved = await patchTask({ taskId: task.task_uuid, patch: { input_json: JSON.stringify({ batchId: batch.id }) } });
  logger.info('[scaleOrder] started', { taskUuid: task.task_uuid, batchId: batch.id, count: plan.count });
  return { ok: true, task: serializeTask(saved, { orderProgress: progressOf(batch) }) };
}

export const progressOf = (batch) => ({
  total: batch.counts.total, done: batch.counts.done, failed: batch.counts.failed, skipped: batch.counts.skipped,
  stillRunning: batch.items.some((i) => WAIT_TIMEOUT_RE.test(i.error || '') && i.status === 'FAILED'), // we stopped waiting, Meta did not: that copy finishes on its own
  items: batch.items.map((i) => ({ label: i.label, status: i.status, name: i.result?.scaleCampaignName || null, error: i.error || null })),
});

/** Follows the batch of a running order and closes the task with the truth. After a server restart (the queue lives in memory) the decision rows are the proof. */
export async function refreshScaleOrder(task) {
  if (!['RUNNING', 'VERIFYING'].includes(task.status)) {
    const saved = safeJson(task.input_json)?.result || null;
    return { task, orderProgress: saved };
  }
  const batchId = safeJson(task.input_json)?.batchId;
  const batch = batchId ? getBatch(batchId) : null;
  let progress;
  if (batch) {
    progress = progressOf(batch);
    if (batch.status === 'RUNNING') {
      const t = await patchTask({ taskId: task.task_uuid, patch: { progress: Math.min(95, Math.max(5, Math.round(((batch.counts.done + batch.counts.failed) / batch.counts.total) * 100))) } });
      return { task: t, orderProgress: progress };
    }
  } else {
    if (!batchId && Date.now() - new Date(task.updated_at).getTime() < 60_000) return { task, orderProgress: null }; // the batch id is being saved right now
    const plan = safeJson(task.prepared_payload_json);
    const done = await prisma.ambScaleDecision.count({ where: { source_campaign_id: task.entity_id, status: 'EXECUTED', created_at: { gte: task.approved_at || task.created_at } } });
    progress = { total: plan?.count || 0, done, failed: 0, skipped: Math.max(0, (plan?.count || 0) - done), items: [], restarted: true };
  }

  const to = progress.done === progress.total && progress.total ? 'COMPLETED' : progress.done || progress.stillRunning ? 'PARTIALLY_COMPLETED' : 'FAILED';
  const firstError = progress.items.find((i) => i.error)?.error || (progress.restarted ? 'السيرفر اتعمله إعادة تشغيل أثناء التنفيذ — راجع شاشة الاسكيل قبل ما تطلبه تاني.' : null);
  let t = task;
  await patchTask({ taskId: task.task_uuid, patch: { input_json: JSON.stringify({ batchId, result: progress }) } });
  if (to !== 'FAILED' && t.status === 'RUNNING') t = await transitionTask({ taskId: task.task_uuid, to: 'VERIFYING', patch: { progress: 96 } });
  t = await transitionTask({ taskId: task.task_uuid, to, patch: { progress: 100, error: to === 'COMPLETED' ? null : firstError } });
  return { task: t, orderProgress: progress };
}
function safeJson(s) { try { return s ? JSON.parse(s) : null; } catch { return null; } }
