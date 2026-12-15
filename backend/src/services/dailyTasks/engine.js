// Daily Tasks engine — orchestration over the pure core + the store. Every public function is safe to call twice (idempotent), and every change writes an activity-log line,
// which is what answers «هو عمل إيه ومعملش إيه». Nothing here ever touches Meta, ad accounts or stores.
import { isOwnerWorkspace } from '../../tenancy/context.js';
import { logger } from '../../logger.js';
import { cairoDate, addDays as addDaysAmb } from '../amb/dailyPlanTime.js';
import * as C from './core.js';
import * as S from './store.js';
import { runGenerators, candidatesFromRoutines } from './generators.js';
import { ownerResolver, applyOwners } from './owners.js';

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const today = (now = new Date()) => cairoDate(now);
export const SEED_NAMES = ['Ahmed Samy', 'Samy', 'Mohamed 3sam', 'Hady'];

// ───────────── team ─────────────
export async function getConfig() {
  const cfg = await S.loadConfig();
  if (cfg.seeded || cfg.team.length) return cfg;
  return S.updateConfig((c) => { if (c.seeded || c.team.length) return c; c.seeded = true; c.team = (isOwnerWorkspace() ? SEED_NAMES : []).map((name) => ({ id: C.newId('m'), name, userId: null, active: true, off: [], createdAt: new Date().toISOString() })); return c; });
}
export async function addMember({ name, userId = null }) {
  const n = String(name || '').trim().slice(0, 60); if (!n) throw bad('اكتب اسم الشخص.');
  const cfg = await getConfig(); if (cfg.team.some((m) => m.name.toLowerCase() === n.toLowerCase() && m.active !== false)) throw bad('الاسم ده موجود بالفعل في الفريق.', 409);
  const m = { id: C.newId('m'), name: n, userId: userId ? Number(userId) : null, active: true, off: [], createdAt: new Date().toISOString() };
  await S.updateConfig((c) => { c.team.push(m); return c; });
  return m;
}
export async function updateMember(id, patch) {
  let out = null;
  await S.updateConfig((c) => {
    const m = c.team.find((x) => x.id === id); if (!m) throw bad('الشخص مش موجود.', 404);
    if (patch.name != null) { const n = String(patch.name).trim().slice(0, 60); if (!n) throw bad('الاسم فاضي.'); m.name = n; }
    if (patch.userId !== undefined) m.userId = patch.userId ? Number(patch.userId) : null;
    if (patch.active !== undefined) m.active = !!patch.active;
    out = m; return c;
  });
  return out;
}
/** Day off for one date (or back). The person's open tasks of that day go to the others right away. */
export async function setDayOff(memberId, date, off, actor) {
  if (!C.validDate(date)) throw bad('تاريخ غير صالح.');
  let member = null;
  await S.updateConfig((c) => { const m = c.team.find((x) => x.id === memberId); if (!m) throw bad('الشخص مش موجود.', 404); m.off = (m.off || []).filter((d) => d !== date); if (off) m.off.push(date); m.off = m.off.filter((d) => d >= addDaysAmb(today(), -30)); member = m; return c; });
  if (off) await redistributeFrom(date, memberId, actor, `${member.name} إجازة`);
  return member;
}
export async function removeMember(id, actor) {
  const cfg = await getConfig(); const m = cfg.team.find((x) => x.id === id); if (!m) throw bad('الشخص مش موجود.', 404);
  if (!cfg.team.some((x) => x.id !== id && x.active !== false)) throw bad('مينفعش تشيل آخر ميديا باير في الفريق.', 400);
  await updateMember(id, { active: false });
  await S.updateOwners((o) => Object.fromEntries(Object.entries(o).filter(([, m]) => m !== id))); // their products are free again
  await redistributeFrom(today(), id, actor, `${m.name} اتشال من الفريق`);
  return { ok: true };
}

// ───────────── generation ─────────────
const cap = (n, label) => { if (n > 0) logger.info(`[dailyTasks] ${label}: ${n}`); };

/** Build / refresh a day. First run for a date: roll over yesterday + generate + distribute. Later runs: only NEW problems are added, and problems that vanished are marked AUTO_RESOLVED. */
export async function generateDay(date, { actor = null, deps = {}, now = new Date() } = {}) {
  if (!C.validDate(date)) throw bad('تاريخ غير صالح.');
  if (date !== today(now)) throw bad('المهام بتتجهّز من أرقام Meta الحيّة، فينفع لليوم الحالي بس (مينفعش نبني يوم فات أو جاي من أرقام النهارده).');
  const cfg = await getConfig(); const members = C.availableMembers(cfg.team, date);
  const prev = date > today(now) ? null : await S.loadDay(C.addDays(date, -1));
  // whose product is whose (slow read, outside the lock); if it fails the day is built exactly as before
  const ownerOf = await ownerResolver(deps).catch((e) => { logger.warn('[dailyTasks] owners not read', { message: e.message }); return null; });
  const groupOwner = ownerOf?.any ? (g) => ownerOf({ campaignId: g.campaigns.find((r) => r.campaignId)?.campaignId, product: { name: g.name } }) : null; // the per-buyer floor is filled from the buyer's OWN products
  const gen = await runGenerators({ date, options: cfg.options, members, deps, ownerOf: groupOwner }); // slow reads happen OUTSIDE the lock
  const routines = candidatesFromRoutines(cfg.options.routines, { date, dow: C.dayOfWeek(date), members });
  const stamp = now.toISOString();
  return S.updateDay(date, (day) => {
    const first = !day.generatedAt;
    let carriedIn = [];
    if (first && prev) {
      const r = C.rollOver(prev.tasks, { date, members, now: stamp });
      carriedIn = r.carriedIn;
      if (r.marked.length) S.updateDay(C.addDays(date, -1), (p) => { for (const t of p.tasks) if (r.marked.includes(t.id)) { t.carried = true; t.carriedTo = date; } }).catch((e) => logger.warn('[dailyTasks] mark carried failed', { message: e.message }));
    }
    // tasks written by the first (alert-level) version carry no `category`: while still untouched they are replaced by the product-level tasks below
    for (const t of day.tasks) if ((!t.category || !t.meta) && t.status === 'PENDING' && t.source === 'AUTO') { t.status = 'CANCELLED'; t.resolvedNote = 'اتبدّلت بنسخة أدق (أرقام Meta بمصدرها ووقتها)'; } // untouched tasks written by an older version (no category, or no numbers-source) are replaced
    // numbers stay TRUE through the day: an open task whose condition is still alive gets its text / numbers / plan re-written from the latest data
    const liveBy = new Map(gen.candidates.map((c) => [c.key, c]));
    for (const t of [...day.tasks, ...carriedIn]) {
      const c = t.key && t.category && C.isOpen(t) && ['AUTO', 'CARRIED'].includes(t.source) ? liveBy.get(t.key) : null; if (!c) continue;
      t.title = c.title; t.why = c.why; t.steps = c.steps || t.steps; t.plan = c.plan || null; t.facts = c.facts || []; t.tech = c.tech || t.tech || null; t.meta = c.meta || t.meta; if (!t.priorityLocked) t.priority = c.priority; t.numbersAt = stamp;
    }
    const fresh = C.dedupeCandidates([...gen.candidates, ...routines], [...day.tasks, ...carriedIn]).map((c) => C.makeTask(c, { date, source: c.type === 'ROUTINE' ? 'ROUTINE' : 'AUTO', now: stamp }));
    // auto-resolve (open AUTO/CARRIED tasks whose condition is gone — only for generators that ran fine)
    const live = gen.candidates.map((c) => c.key);
    const resolved = C.findAutoResolved([...day.tasks, ...carriedIn], live, gen.okTypes);
    for (const t of [...day.tasks, ...carriedIn]) if (resolved.includes(t.id)) { t.status = 'AUTO_RESOLVED'; t.doneAt = stamp; t.resolvedNote = 'المشكلة اختفت (الحملة اتقفلت أو جابت أوردرات أو اتحلّت)'; S.logEntry(day, { action: 'AUTO_RESOLVED', taskId: t.id, taskTitle: t.title, memberId: t.assigneeId, text: 'السيستم لقى إن المشكلة اتحلّت لوحدها' }); }
    const liveSet = new Set(live); // a submitted task whose condition is gone (and whose source read fine) is verified by the system
    for (const t of [...day.tasks, ...carriedIn]) if (t.status === 'NEEDS_REVIEW' && t.key && t.category && !t.filler && ['AUTO', 'CARRIED'].includes(t.source) && gen.okTypes.includes(t.type) && !liveSet.has(t.key)) { t.status = 'DONE'; t.doneAt = stamp; t.verifiedBy = 'SYSTEM'; t.doneBy = t.submittedBy || t.doneBy || null; S.logEntry(day, { action: 'VERIFIED', taskId: t.id, taskTitle: t.title, memberId: t.assigneeId, text: 'السيستم اتأكد إن المشكلة اتحلّت واعتمد الإثبات' }); }
    day.tasks.push(...carriedIn);
    const existing = day.tasks;
    const autoDist = cfg.options.autoDistribute === true; // off by default: the day is built as a POOL and the admin hands it out with «توزيع بالتساوي»
    const mustPlace = autoDist ? [...carriedIn.filter((t) => !t.assigneeId), ...fresh.filter((t) => !t.assigneeId)] : [];
    day.tasks.push(...fresh);
    if (ownerOf) for (const { task } of applyOwners(day.tasks, ownerOf, members)) if (!fresh.includes(task)) S.logEntry(day, { action: 'ASSIGNED', taskId: task.id, taskTitle: task.title, memberId: task.assigneeId, text: 'راحت لصاحب المنتج' });
    if (mustPlace.length && !ownerOf?.any) C.distribute(mustPlace, { members, existing: existing.filter((t) => !mustPlace.includes(t)), date });
    for (const t of carriedIn) S.logEntry(day, { action: 'CARRIED', taskId: t.id, taskTitle: t.title, memberId: t.assigneeId, text: `اتنقلت من ${t.carriedFromDate || 'إمبارح'} (مرة ${t.carryCount})` });
    for (const t of fresh) S.logEntry(day, { action: t.assigneeId ? 'ASSIGNED' : 'CREATED', taskId: t.id, taskTitle: t.title, memberId: t.assigneeId, text: t.assigneeId ? 'اتوزّعت تلقائيًا' : 'اتجهّزت وبتستنى التوزيع' });
    day.generatedAt = day.generatedAt || stamp; day.refreshedAt = stamp;
    const qn = cfg.options.quota || {}; const quotaStatus = Object.fromEntries(C.KINDS.map((k) => [k, { need: (Number(qn[k]) || 0) * members.length, have: day.tasks.filter((t) => !['CANCELLED', 'AUTO_RESOLVED'].includes(t.status) && C.kindOf(t) === k).length }]));
    day.notes = { quota: quotaStatus, asOf: gen.asOf || day.notes?.asOf || null, period: gen.period || day.notes?.period || null, carriedIn: (day.notes?.carriedIn || 0) + carriedIn.length, generator: gen.status, lastAdded: fresh.length, lastResolved: resolved.length };
    cap(fresh.length, `${date} new`); return day;
  });
}

/** Take the open tasks of one person (for a date) and give them to the others. */
export async function redistributeFrom(date, memberId, actor, why = '') {
  const strict = (await ownerResolver().catch(() => null))?.any === true; // with product owners, nobody takes over a product that is not theirs: the tasks go back to the pool
  const cfg = await getConfig(); const members = C.availableMembers(cfg.team, date).filter((m) => m.id !== memberId);
  return S.updateDay(date, (day) => {
    const mine = day.tasks.filter((t) => t.assigneeId === memberId && C.isOpen(t)); if (!mine.length) return day;
    for (const t of mine) t.assigneeId = null;
    if (members.length && !strict) C.distribute(mine, { members, existing: day.tasks.filter((t) => !mine.includes(t)), date });
    for (const t of mine) S.logEntry(day, { action: 'REASSIGNED', taskId: t.id, taskTitle: t.title, memberId: t.assigneeId, fromMemberId: memberId, actorName: actor?.name || 'السيستم', text: strict ? `رجعت للمجمّعة (${why})` : `اتنقلت لشخص تاني (${why})` });
    return day;
  });
}

/** Re-balance every not-yet-started task of the day between the available people (done / in-progress work stays where it is). */
const movableOf = (tasks) => tasks.filter((t) => t.status === 'PENDING' && (t.source !== 'CARRIED' || !t.assigneeId)); // yesterday's unfinished work stays with the same person

/** Who owns which product, read before the automatic distribution; failing to read it must never fall back to an even split that would hand out other buyers' products. */
async function readOwners(deps) {
  try { return await ownerResolver(deps); } catch (e) { throw bad('مقدرتش أقرا مسؤولي المنتجات دلوقتي. جرّب كمان شوية.', 503); }
}

/** READ-ONLY twin of the owner-based distribution (same function, on a copy). */
function previewByOwner({ date, cfg, members, day, resolve }) {
  const tasks = JSON.parse(JSON.stringify(day.tasks));
  const moved = applyOwners(tasks, resolve, members, { reassign: true });
  const live = (t) => C.isOpen(t) || ['NEEDS_REVIEW', 'DONE'].includes(t.status);
  const rows = cfg.team.filter((m) => m.active !== false).map((m) => { const was = day.tasks.filter((t) => t.assigneeId === m.id && C.isOpen(t)).length; const now = tasks.filter((t) => t.assigneeId === m.id && C.isOpen(t)); const cat = (c) => now.filter((t) => C.kindOf(t) === c).length; return { id: m.id, name: m.name, off: (m.off || []).includes(date), before: was, after: now.length, added: moved.filter((x) => x.task.assigneeId === m.id).length, SCALE: cat('SCALE'), PROBLEM: cat('PROBLEM'), TEST: cat('TEST'), MIX: cat('MIX') }; });
  return { date, mode: 'OWNERS', moving: moved.length, fromPool: moved.filter((x) => !x.from).length, moved: moved.filter((x) => x.from).length, unplaced: 0, staying: tasks.filter((t) => C.isOpen(t) && !t.ownerId).length, members: rows, people: members.length, quota: null, hasLive: tasks.some(live) };
}

/** READ-ONLY: what «توزيع بالتساوي» WOULD do (same rule, same function, on a copy) — nothing is saved. */
export async function previewRebalance(date, deps = {}) {
  const cfg = await getConfig(); const members = C.availableMembers(cfg.team, date); const day = (await S.loadDay(date)) || S.emptyDay(date);
  const resolve = await readOwners(deps);
  if (resolve.any) return previewByOwner({ date, cfg, members, day, resolve });
  const tasks = JSON.parse(JSON.stringify(day.tasks)); const movable = movableOf(tasks); const before = new Map(movable.map((t) => [t.id, t.assigneeId]));
  for (const t of movable) t.assigneeId = null;
  C.distribute(movable, { members, existing: tasks.filter((t) => !movable.includes(t)), date, stickyGap: 0 });
  const live = (t) => C.isOpen(t) || ['NEEDS_REVIEW', 'DONE'].includes(t.status);
  const rows = cfg.team.filter((m) => m.active !== false).map((m) => { const was = day.tasks.filter((t) => t.assigneeId === m.id && C.isOpen(t)).length; const now = tasks.filter((t) => t.assigneeId === m.id && C.isOpen(t)); const cat = (c) => now.filter((t) => C.kindOf(t) === c).length; return { id: m.id, name: m.name, off: (m.off || []).includes(date), before: was, after: now.length, added: movable.filter((t) => t.assigneeId === m.id && before.get(t.id) !== m.id).length, SCALE: cat('SCALE'), PROBLEM: cat('PROBLEM'), TEST: cat('TEST'), MIX: cat('MIX') }; });
  return { date, moving: movable.length, fromPool: movable.filter((t) => !before.get(t.id)).length, moved: movable.filter((t) => before.get(t.id) && t.assigneeId !== before.get(t.id)).length, unplaced: movable.filter((t) => !t.assigneeId).length, members: rows, people: members.length, quota: cfg.options.quota, hasLive: tasks.some(live) };
}

/**
 * «ابدأ من جديد»: every task of TODAY that is still live (not removed by the admin, not auto-resolved by the system) goes back to the shared pool — nobody owns it, nothing is started / done / waiting for review,
 * proofs are cleared — so every media buyer's numbers are zero and the admin can distribute again from scratch. The cancelled tasks stay cancelled; a snapshot of what was reset is kept on the day (audit).
 */
export async function resetDay(date, actor, { now = new Date() } = {}) {
  if (date !== today(now)) throw bad('التصفير لليوم الحالي بس.');
  return S.updateDay(date, (day) => {
    const touched = day.tasks.filter((t) => !['CANCELLED', 'AUTO_RESOLVED'].includes(t.status));
    const n = (st) => touched.filter((t) => t.status === st).length;
    const before = { total: touched.length, assigned: touched.filter((t) => t.assigneeId).length, done: n('DONE'), review: n('NEEDS_REVIEW'), progress: n('IN_PROGRESS'), notDone: n('NOT_DONE') };
    day.resets = [...(day.resets || []).slice(-4), { at: now.toISOString(), by: actor?.name || null, before, snapshot: touched.map((t) => ({ id: t.id, assigneeId: t.assigneeId, status: t.status })) }];
    for (const t of touched) { t.assigneeId = null; t.status = 'PENDING'; t.startedAt = null; t.doneAt = null; t.doneBy = null; t.note = null; t.reason = null; t.proof = null; t.proofLink = null; t.submittedAt = null; t.submittedBy = null; t.reviewNote = null; t.reviewedBy = null; t.verifiedBy = null; }
    for (const t of day.tasks) if (!touched.includes(t)) t.assigneeId = null; // removed / system-resolved tasks no longer count on anyone either
    S.logEntry(day, { action: 'RESET', actorName: actor?.name || 'السيستم', text: `${actor?.name || 'الأدمن'} صفّر اليوم: ${touched.length} مهمة رجعت مجمّعة (كان فيه ${before.assigned} متوزّعة، ${before.done} مكتملة، ${before.review} مستنية مراجعة، ${before.progress} قيد التنفيذ)` });
    return day;
  });
}

export async function rebalance(date, actor, deps = {}) {
  const cfg = await getConfig(); const members = C.availableMembers(cfg.team, date);
  const resolve = await readOwners(deps);
  if (resolve.any) { // product owners set: each task goes to the owner of ITS product; tasks without an owner stay exactly where they are
    return S.updateDay(date, (day) => {
      const moved = applyOwners(day.tasks, resolve, members, { reassign: true });
      for (const { task, from } of moved) S.logEntry(day, { action: from ? 'REASSIGNED' : 'ASSIGNED', taskId: task.id, taskTitle: task.title, memberId: task.assigneeId, fromMemberId: from || undefined, actorName: actor?.name || 'السيستم', text: 'راحت لصاحب المنتج' });
      S.logEntry(day, { action: 'REBALANCED', actorName: actor?.name || 'السيستم', text: `وزّع ${moved.length} مهمة على أصحاب منتجاتها` });
      return day;
    });
  }
  return S.updateDay(date, (day) => {
    const movable = movableOf(day.tasks);
    const before = new Map(movable.map((t) => [t.id, t.assigneeId]));
    for (const t of movable) t.assigneeId = null;
    C.distribute(movable, { members, existing: day.tasks.filter((t) => !movable.includes(t)), date, stickyGap: 0 });
    for (const t of movable) if (t.assigneeId !== before.get(t.id)) S.logEntry(day, { action: before.get(t.id) ? 'REASSIGNED' : 'ASSIGNED', taskId: t.id, taskTitle: t.title, memberId: t.assigneeId, fromMemberId: before.get(t.id) || undefined, actorName: actor?.name || 'السيستم', text: before.get(t.id) ? 'اتنقلت في إعادة التوزيع' : 'اتوزّعت' });
    S.logEntry(day, { action: 'REBALANCED', actorName: actor?.name || 'السيستم', text: `وزّع ${movable.length} مهمة على ${members.length} ${members.length === 1 ? 'شخص' : 'أشخاص'} بالتساوي` });
    return day;
  });
}

// ───────────── task actions ─────────────
const findTask = (day, id) => { const t = day.tasks.find((x) => x.id === id); if (!t) throw bad('المهمة مش موجودة.', 404); return t; };
function canAct(user, task, cfg) {
  if (C.seesAll(user, cfg)) return true;
  const m = cfg.team.find((x) => x.userId === user.id); return !!m && m.id === task.assigneeId;
}
const nameOf = (cfg, id) => cfg.team.find((m) => m.id === id)?.name || '—';

/** Proof images sent by the buyer: ≤ 3, only real image data-URLs, ≤ 700 KB each. Returns [{ name, type, size, data }] — anything else is refused, never silently kept. */
export function cleanProofFiles(list) {
  if (list == null) return []; if (!Array.isArray(list) || list.length > 3) throw bad('أقصى عدد للصور 3.');
  return list.map((f, i) => {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(f?.data || '')); if (!m) throw bad('الملف لازم يكون صورة (JPG / PNG / WEBP).');
    const size = Math.floor((m[2].length * 3) / 4); if (size > 700 * 1024) throw bad('الصورة كبيرة (أقصى 700 كيلوبايت بعد التصغير).');
    return { name: String(f?.name || `proof-${i + 1}`).replace(/[^\w.\-\u0600-\u06FF ]/g, '').slice(0, 60) || `proof-${i + 1}`, type: m[1], size, data: String(f.data) };
  });
}
/** Who confirms a finished task: the SYSTEM (the problem disappears from the live data → verified) or the manager (a judgment call: scale / test / review / routine…). */
export const verifyByOf = (t) => (t.key && t.category && !t.filler && ['AUTO', 'CARRIED'].includes(t.source) && ['ZERO_ORDERS', 'CPA', 'STOCK', 'FUNDS', 'DECISIONS', 'OPEN_PLAN', 'CLONE'].includes(t.type) ? 'SYSTEM' : 'MANAGER');

export async function actOnTask(date, id, action, body, user) {
  const cfg = await getConfig(); let pendingFiles = null; let taskIdForFiles = null;
  const result = await S.updateDay(date, (day) => {
    const t = findTask(day, id); if (!canAct(user, t, cfg)) throw bad('المهمة دي مش بتاعتك.', 403); taskIdForFiles = t.id;
    const now = new Date().toISOString(); const isMgr = C.seesAll(user, cfg);
    const log = (a, text) => S.logEntry(day, { action: a, taskId: t.id, taskTitle: t.title, memberId: t.assigneeId, actorName: user.name, actorId: user.id, text });
    if (action === 'note') { // the buyer's own notes: saved any time, never changes the status
      if (t.status === 'CANCELLED') throw bad('المهمة اتلغت.');
      t.empNote = String(body.note || '').trim().slice(0, 600) || null; t.empNoteAt = now; log('NOTE', t.empNote ? `كتب ملاحظة — ${t.empNote.slice(0, 120)}` : 'مسح ملاحظته'); }
    else if (action === 'start') { if (t.status !== 'PENDING') throw bad('المهمة مش في حالة «مستني».'); t.status = 'IN_PROGRESS'; t.startedAt = now; log('STARTED', 'بدأ الشغل عليها'); }
    else if (action === 'submit') { // a task is NOT complete because a button was pressed: the buyer sends PROOF, the admin approves (or the system verifies it)
      if (!['PENDING', 'IN_PROGRESS', 'NOT_DONE'].includes(t.status)) throw bad('المهمة مش في حالة تسمح بإرسال إثبات.');
      const proof = String(body.proof || '').trim(); const files = cleanProofFiles(body.files);
      if (proof.length < 8 && !files.length) throw bad('اكتب إثبات التنفيذ: إيه اللي عملته بالظبط (جملة على الأقل) أو ارفع صورة.');
      if (files.length) { t.proofFiles = files.map((f) => ({ name: f.name, type: f.type, size: f.size })); pendingFiles = files; }
      if (body.note !== undefined) t.empNote = String(body.note || '').trim().slice(0, 600) || t.empNote || null;
      t.status = 'NEEDS_REVIEW'; t.proof = (proof || 'صور إثبات مرفقة').slice(0, 600); t.proofLink = /^https?:\/\/[^\s<>"']{3,290}$/i.test(String(body.link || '').trim()) ? String(body.link).trim() : null; /* only a real http(s) link is kept (never javascript:) */ t.submittedAt = now; t.submittedBy = user.name; t.reviewNote = null; t.reason = null; log('SUBMITTED', `بعت إثبات التنفيذ — ${t.proof.slice(0, 140)}`); }
    else if (action === 'approve') { if (!isMgr) throw bad('اعتماد الإثبات للمدير بس.', 403); if (t.status !== 'NEEDS_REVIEW') throw bad('المهمة مش مستنية مراجعة.'); t.status = 'DONE'; t.doneAt = now; t.doneBy = t.submittedBy || user.name; t.reviewedBy = user.name; t.reviewNote = String(body.note || '').slice(0, 300) || null; log('APPROVED', 'اعتمد الإثبات واتقفلت المهمة'); }
    else if (action === 'reject') { if (!isMgr) throw bad('رفض الإثبات للمدير بس.', 403); if (t.status !== 'NEEDS_REVIEW') throw bad('المهمة مش مستنية مراجعة.'); t.status = 'IN_PROGRESS'; t.reviewNote = String(body.note || '').trim().slice(0, 300) || 'الإثبات مش كفاية'; t.reviewedBy = user.name; log('REJECTED', `رجّع المهمة: ${t.reviewNote}`); }
    else if (action === 'done') { if (!isMgr) throw bad('المهمة مبتتقفلش بزرار: ابعت إثبات التنفيذ وهيتراجع.', 403); if (['CANCELLED', 'AUTO_RESOLVED'].includes(t.status)) throw bad('المهمة اتقفلت قبل كده.'); t.status = 'DONE'; t.doneAt = now; t.doneBy = user.name; t.note = String(body.note || '').slice(0, 400) || null; t.reason = null; log('DONE', t.note ? `خلّصها — ${t.note}` : 'خلّصها'); }
    else if (action === 'notdone') { if (['CANCELLED', 'AUTO_RESOLVED'].includes(t.status)) throw bad('المهمة اتقفلت قبل كده.'); const reason = C.NOT_DONE_REASONS[body.reason] ? body.reason : 'OTHER'; t.status = 'NOT_DONE'; t.reason = reason; t.note = String(body.note || '').slice(0, 400) || null; t.doneAt = null; log('NOT_DONE', `ماتعملتش: ${C.NOT_DONE_REASONS[reason]}${t.note ? ` — ${t.note}` : ''}`); }
    else if (action === 'reopen') { if (!isMgr && t.status !== 'DONE') throw bad('مينفعش.'); t.status = 'PENDING'; t.doneAt = null; t.doneBy = null; t.reason = null; log('REOPENED', 'اتفتحت تاني'); }
    else if (action === 'cancel') { if (!isMgr) throw bad('الإلغاء للمدير بس.', 403); t.status = 'CANCELLED'; t.note = String(body.note || '').slice(0, 400) || t.note; log('CANCELLED', `اتلغت${body.note ? ` — ${String(body.note).slice(0, 120)}` : ''}`); }
    else if (action === 'assign') {
      if (!isMgr) throw bad('تغيير الشخص للمدير بس.', 403); const m = cfg.team.find((x) => x.id === body.memberId && x.active !== false); if (!m) throw bad('الشخص مش موجود في الفريق.');
      const from = t.assigneeId; t.assigneeId = m.id; S.logEntry(day, { action: 'REASSIGNED', taskId: t.id, taskTitle: t.title, memberId: m.id, fromMemberId: from, actorName: user.name, actorId: user.id, text: `اتحوّلت من ${nameOf(cfg, from)} لـ ${m.name}` });
    }
    else if (action === 'priority') { if (!isMgr) throw bad('للمدير بس.', 403); if (!C.PRIORITY_WEIGHT[body.priority]) throw bad('أولوية غير صالحة.'); t.priority = body.priority; t.priorityLocked = true; log('PRIORITY', `الأولوية بقت ${body.priority}`); }
    else throw bad('إجراء غير معروف.');
    return day;
  });
  if (pendingFiles && taskIdForFiles) await S.saveProofFiles(taskIdForFiles, pendingFiles); // the images are stored only after the task update succeeded
  return result;
}

/** One proof image (manager or the assignee only). */
export async function getProofFile(date, taskId, idx, user) {
  const cfg = await getConfig(); const day = await S.loadDay(date); const t = day?.tasks.find((x) => x.id === taskId); if (!t) throw bad('المهمة مش موجودة.', 404);
  if (!canAct(user, t, cfg)) throw bad('المهمة دي مش بتاعتك.', 403);
  const f = (await S.loadProofFiles(taskId))[idx]; if (!f) throw bad('الصورة مش موجودة.', 404); return f;
}

export async function addManualTask(date, body, user) {
  const cfg = await getConfig(); const title = String(body.title || '').trim(); if (!title) throw bad('اكتب عنوان المهمة.');
  const members = C.availableMembers(cfg.team, date);
  return S.updateDay(date, (day) => {
    const t = C.makeTask({ type: 'MANUAL', category: body.category, key: null, title, why: body.detail, priority: body.priority, product: body.productName ? { id: null, name: String(body.productName).slice(0, 80) } : null }, { date, source: 'MANUAL' });
    const pick = body.memberId && cfg.team.find((m) => m.id === body.memberId && m.active !== false);
    if (pick) t.assigneeId = pick.id; // otherwise it simply joins today's plan (the pool) and is handed out with the rest
    day.tasks.push(t); S.logEntry(day, { action: 'CREATED', taskId: t.id, taskTitle: t.title, memberId: t.assigneeId, actorName: user.name, actorId: user.id, text: `${user.name} أضاف المهمة وسلّمها لـ ${nameOf(cfg, t.assigneeId)}` });
    return day;
  });
}

// ───────────── read models ─────────────
const withVerify = (t) => ({ ...t, verifyBy: verifyByOf(t) }); // who confirms the finished task: the system or the manager (shown to the buyer before he sends the proof)
export async function getDayView(date, user) {
  const cfg = await getConfig(); const day = await S.loadDay(date); const d = day || S.emptyDay(date); const admin = C.seesAll(user, cfg);
  const me = cfg.team.find((m) => m.userId && user && m.userId === user.id) || null;
  const head = { date, exists: !!day, today: today(), generatedAt: d.generatedAt, refreshedAt: d.refreshedAt || null, dataAsOf: d.notes?.asOf || null, quotaStatus: admin ? d.notes?.quota || null : null, quota: admin ? cfg.options.quota : null, period: d.notes?.period || null, lastReset: d.resets?.length ? { at: d.resets[d.resets.length - 1].at, by: d.resets[d.resets.length - 1].by } : null, types: C.TYPES, reasons: C.NOT_DONE_REASONS, admin, mineId: me?.id || null };
  const memberView = (m) => ({ id: m.id, name: m.name, userId: m.userId || null, active: m.active !== false, off: (m.off || []).includes(date), load: d.tasks.filter((t) => t.assigneeId === m.id && C.isOpen(t)).length });
  if (!admin) { // everyone else sees ONLY their own tasks and numbers — never another person's
    const mine = me ? d.tasks.filter((t) => t.assigneeId === me.id).map(withVerify) : [];
    return { ...head, linked: !!me, notes: null, team: me ? [memberView(me)] : [], tasks: mine, log: me ? d.log.filter((l) => l.memberId === me.id).slice(-100).reverse() : [], summary: C.daySummary(mine), perMember: me ? C.memberStats([{ date, tasks: mine }], [me]) : [], options: null };
  }
  const members = cfg.team.filter((m) => m.active !== false || d.tasks.some((t) => t.assigneeId === m.id));
  return { ...head, linked: !!me, notes: d.notes || null, team: members.map(memberView), tasks: d.tasks.map(withVerify), log: d.log.slice(-200).reverse(), summary: C.daySummary(d.tasks), perMember: C.memberStats([d], members), options: cfg.options };
}

export async function getReport(from, to, user = null) {
  if (!C.validDate(from) || !C.validDate(to) || to < from) throw bad('نطاق تاريخ غير صالح.');
  if (Date.parse(to) - Date.parse(from) > 31 * 86_400_000) throw bad('أقصى نطاق 31 يوم.');
  const cfg = await getConfig(); let days = await S.loadRange(from, to); let team = cfg.team;
  if (user && !C.seesAll(user, cfg)) { // everyone except the full-access admin only ever gets their own numbers
    const me = cfg.team.find((m) => m.userId && m.userId === user.id); team = me ? [me] : [];
    days = days.map((d) => ({ ...d, tasks: me ? d.tasks.filter((t) => t.assigneeId === me.id) : [] }));
  }
  const members = team.filter((m) => m.active !== false || days.some((d) => d.tasks.some((t) => t.assigneeId === m.id)));
  return { from, to, days: days.map((d) => ({ date: d.date, ...C.daySummary(d.tasks) })), perMember: C.memberStats(days, members), team: members };
}

export async function getEodText(date) { const cfg = await getConfig(); const day = (await S.loadDay(date)) || S.emptyDay(date); return C.eodText({ date, team: cfg.team, tasks: day.tasks }); }

export async function saveOptions(patch) {
  return S.updateConfig((c) => {
    const o = c.options;
    if (typeof patch.autoGenerate === 'boolean') o.autoGenerate = patch.autoGenerate;
    if (/^\d{2}:\d{2}$/.test(patch.generateAt || '')) o.generateAt = patch.generateAt;
    if (typeof patch.autoDistribute === 'boolean') o.autoDistribute = patch.autoDistribute;
    if (patch.quota && typeof patch.quota === 'object') for (const k of C.KINDS) if (Number.isFinite(+patch.quota[k]) && patch.quota[k] !== '' && patch.quota[k] !== null) o.quota[k] = Math.min(60, Math.max(0, Math.round(+patch.quota[k])));
    if (Number.isFinite(+patch.perPersonTarget) && patch.perPersonTarget !== '' && patch.perPersonTarget !== null) o.perPersonTarget = Math.min(60, Math.max(0, Math.round(+patch.perPersonTarget)));
    if (Number.isFinite(+patch.liteCpa) && patch.liteCpa !== '' && patch.liteCpa !== null) o.liteCpa = Math.min(1000, Math.max(20, Math.round(+patch.liteCpa)));
    if (Number.isFinite(+patch.refreshMinutes) && +patch.refreshMinutes >= 15) o.refreshMinutes = Math.min(720, Math.round(+patch.refreshMinutes));
    for (const [k, lo, hi] of [['scaleBudget', 100, 5000], ['strongCpa', 10, 500], ['strongScales', 1, 8], ['normalScales', 1, 8], ['testMinOrders', 1, 50], ['minTestStock', 0, 5000], ['testMaxCampaigns', 1, 20], ['maxTest', 0, 40], ['maxFix', 0, 60], ['minPerPerson', 0, 60], ['scaleMaxCpa', 20, 500]]) if (Number.isFinite(+patch[k]) && patch[k] !== '' && patch[k] !== null) o[k] = Math.min(hi, Math.max(lo, Math.round(+patch[k])));
    if (patch.types && typeof patch.types === 'object') for (const k of Object.keys(C.DEFAULT_CONFIG.types)) if (typeof patch.types[k] === 'boolean') o.types[k] = patch.types[k];
    if (Array.isArray(patch.routines)) o.routines = patch.routines.slice(0, 20).map((r) => ({ id: r.id || C.newId('r'), title: String(r.title || '').trim().slice(0, 160), detail: String(r.detail || '').slice(0, 300), priority: C.PRIORITY_WEIGHT[r.priority] ? r.priority : 'LOW', days: Array.isArray(r.days) ? r.days.filter((d) => d >= 0 && d <= 6) : [], mode: r.mode === 'ALL' ? 'ALL' : 'SPREAD' })).filter((r) => r.title);
    return c;
  }).then((c) => c.options);
}
