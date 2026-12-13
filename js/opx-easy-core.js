// opx-easy-core.js — the pure (no DOM, no imports) helpers behind the SIMPLE AI Operator screens (opx-easy.js).
// They decide only WHAT THE OWNER READS: the one-sentence state, the rule sentences, a campaign's plain verdict, and which safety locks stand between «اعتمد» and a real change on Meta.
// Nothing here executes anything or changes a rule: every rule, guard and approval still lives on the server. Tested by backend/src/scripts/opxEasyTest.js (evaluated without a browser).

export const MODES = [
  { key: 'OFF', title: 'يدوي', icon: '✋', line: 'النظام بيراقب بس. إنت اللي بتنفّذ.' },
  { key: 'APPROVAL', title: 'بموافقتي', icon: '✅', line: 'النظام يجهّز، وإنت توافق قبل أي تغيير على ميتا.', rec: true },
  { key: 'AUTOPILOT', title: 'تلقائي', icon: '🤖', line: 'النظام ينفّذ لوحده حسب القواعد. بيطلب تفعيل خاص.' },
];
export const modeName = (m) => ({ OFF: 'يدوي', SHADOW: 'تجريبي', APPROVAL: 'بموافقتي', AUTOPILOT: 'تلقائي' }[m] || String(m || ''));

/** The ONE sentence at the top of the home screen + its colour. */
export function easyState(ov) {
  if (!ov) return { tone: 'gray', title: 'بحمّل الحالة…', text: '' };
  if (ov.emergencyStop) return { tone: 'red', title: 'الإيقاف الفوري شغّال', text: 'مفيش أي فتح أو إيقاف أو تغيير ميزانية دلوقتي. المراقبة شغّالة.' };
  if (ov.mode === 'AUTOPILOT') return ov.writesLocked
    ? { tone: 'amber', title: 'تلقائي — لكن التنفيذ على ميتا مقفول', text: 'النظام بيحاكي بس، ومفيش حاجة بتتغير على ميتا فعلًا.' }
    : { tone: 'green', title: 'تلقائي — النظام شغّال لوحده', text: 'بينفّذ حسب القواعد اللي وافقت عليها، وبيوقف نفسه لو حاجة غلط.' };
  if (ov.mode === 'APPROVAL') return ov.writesLocked
    ? { tone: 'amber', title: 'بموافقتي — لكن التنفيذ على ميتا مقفول', text: 'تقدر تجهّز وتراجع وتوافق، لكن مفيش حاجة هتتغير على ميتا فعلًا لحد ما القفل يتفتح.' }
    : { tone: 'green', title: 'بموافقتي — النظام يجهّز وإنت توافق', text: 'مفيش حاجة بتتغير على ميتا من غير موافقتك.' };
  if (ov.mode === 'SHADOW') return { tone: 'amber', title: 'تجريبي', text: 'النظام بيجرّب القرارات من غير أي تنفيذ فعلي على ميتا.' };
  return { tone: 'blue', title: 'يدوي', text: 'النظام بيراقب وبيقترح، وإنت اللي بتنفّذ.' };
}

/** Numbers shown on the three task cards + the approvals tab. Only counts, never invented. */
export function taskCounts(ov, st) {
  const k = (ov && ov.kpis) || {}; const s = st || {};
  const n = (v) => Number(v) || 0;
  return { open: n(k.readyToOpen), pause: n(k.proposedPause), budget: n(k.scaleOpportunities), approvals: n(s.pendingApprovals), alerts: n(s.importantAlerts), actionsToday: n(k.actionsToday), monitored: n(k.monitored) };
}

const WIN_AR = { today: 'النهارده', 7: 'آخر 7 أيام', 30: 'آخر 30 يوم', 90: 'آخر 90 يوم', custom: 'الفترة المحددة' };
export const winName = (w) => WIN_AR[w] || String(w || '');
const n0 = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const fmt = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 });

/** «افتح الحملة لو …» in plain words. */
export function openRuleText(f) {
  const min = n0(f && f.minCpa), max = n0(f && f.maxCpa), mp = n0(f && f.minPurchases);
  if (max == null) return 'لسه مفيش قاعدة. اكتب أعلى تكلفة أوردر تقبلها واحفظ.';
  return `هتفتح أي حملة تكلفة الأوردر فيها ${min ? `من ${fmt(min)} ` : ''}لحد ${fmt(max)} ج${mp ? `، وجابت ${fmt(mp)} أوردر على الأقل` : ''} (${winName(f.window)}).`;
}
/** «أوقف الحملة لو …». */
export function pauseRuleText(f) {
  const lim = n0(f && f.limit); if (lim == null) return 'لسه مفيش قاعدة. اكتب الصرف اللي بعده من غير أوردرات تقفل الحملة.';
  return `كل يوم الساعة ${f.checkTime || '—'} النظام يفحص: أي حملة صرفت أكتر من ${fmt(lim)} ج النهارده وجابت صفر أوردر هتتقترح للإيقاف.`;
}
export function scaleRuleText(f) {
  const p = n0(f && f.pct), c = n0(f && f.maxCpa), o = n0(f && f.minPurchases);
  if (p == null || c == null) return 'لسه مفيش قاعدة للزيادة.';
  return `لو تكلفة الأوردر ${fmt(c)} ج أو أقل${o ? ` وجابت ${fmt(o)} أوردر على الأقل` : ''} → زوّد الميزانية ${fmt(p)}%.`;
}
export function reduceRuleText(f) {
  const p = n0(f && f.pct), a = n0(f && f.minCpa), b = n0(f && f.maxCpa);
  if (p == null || a == null) return 'لسه مفيش قاعدة للتقليل.';
  return `لو تكلفة الأوردر بين ${fmt(a)} و ${b != null ? fmt(b) : '—'} ج → قلّل الميزانية ${fmt(p)}%.`;
}

// ---- form checks (the server validates again; these only give an immediate plain-language answer)
export function checkOpenForm(f) {
  const e = []; const max = n0(f.maxCpa), min = n0(f.minCpa), mp = n0(f.minPurchases);
  if (max == null || max <= 0) e.push('اكتب أعلى تكلفة أوردر (رقم أكبر من صفر).');
  if (min != null && min < 0) e.push('أقل تكلفة لازم تكون صفر أو أكتر.');
  if (min != null && max != null && min >= max) e.push('أقل تكلفة لازم تكون أصغر من أعلى تكلفة.');
  if (mp == null || mp < 1 || !Number.isInteger(mp)) e.push('عدد الأوردرات لازم يكون رقم صحيح من 1 فأكتر.');
  return e;
}
export function checkPauseForm(f) {
  const e = []; const lim = n0(f.limit);
  if (lim == null || lim <= 0) e.push('اكتب الصرف (رقم أكبر من صفر).');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(f.checkTime || ''))) e.push('اكتب ساعة الفحص صح (مثال 13:00).');
  return e;
}
export function checkBudgetForm(kind, f) {
  const e = []; const p = n0(f.pct);
  if (p == null || p <= 0 || p > 100) e.push('النسبة لازم تكون من 1 لـ 100.');
  if (kind === 'scale') { const c = n0(f.maxCpa), o = n0(f.minPurchases); if (c == null || c <= 0) e.push('اكتب تكلفة الأوردر اللي تحتها يتزوّد (رقم أكبر من صفر).'); if (o == null || o < 1) e.push('اكتب أقل عدد أوردرات (1 فأكتر).'); }
  else { const a = n0(f.minCpa), b = n0(f.maxCpa); if (a == null || a <= 0) e.push('اكتب تكلفة الأوردر اللي من عندها يتقلّل (رقم أكبر من صفر).'); if (b != null && a != null && b <= a) e.push('نهاية التقليل لازم تكون أكبر من بدايته.'); }
  return e;
}

// ---- one campaign row, in plain words
const cpaOf = (m) => (m && Number(m.purchases) > 0 && m.spend != null ? Math.round(Number(m.spend) / Number(m.purchases)) : (m && m.cpa != null && !Number.isNaN(Number(m.cpa)) ? Math.round(Number(m.cpa)) : null));
export function rowNumbers(item) {
  const e = (item && item.evidence) || {};
  return { cpa7: cpaOf(e.m7), orders7: n0(e.m7 && e.m7.purchases), cpaToday: cpaOf(e.today), ordersToday: n0(e.today && e.today.purchases), spendToday: n0(e.today && e.today.spend), budget: n0(e.budget) };
}
export function rowVerdict(item, type) {
  if (!item) return { tone: 'gray', label: 'غير مرشحة' };
  const rec = type === 'OPEN' ? !!(item.evidence && item.evidence.recommended) : !!(item.evidence && item.evidence.policyPause);
  switch (item.eligibility) {
    case 'ELIGIBLE': return rec ? { tone: 'green', label: type === 'OPEN' ? 'النظام بيرشّحها للفتح' : 'النظام بيرشّحها للإيقاف' } : { tone: 'gray', label: 'ممكن تختارها بنفسك' };
    case 'BLOCKED': return { tone: 'red', label: 'ممنوعة' };
    case 'PROTECTED': return { tone: 'blue', label: 'محمية (مش هتتلمس)' };
    case 'NEEDS_SPECIAL_APPROVAL': return { tone: 'amber', label: 'محتاجة موافقة خاصة' };
    default: return { tone: 'gray', label: 'مش متاحة' };
  }
}
export const PLAN_STATUS_AR = { PREPARED: 'جاهزة للاعتماد', APPROVED: 'اتعتمدت', RUNNING: 'بتتنفّذ دلوقتي', EXECUTED: 'اتنفّذت', COMPLETED: 'اتنفّذت', CANCELLED: 'اتلغت', CANCELED: 'اتلغت', EXPIRED: 'انتهت', PARTIAL: 'اتنفّذت جزئيًا', FAILED: 'فشلت' };

/** What stands between the «اعتمد» button and a REAL change on Meta, in plain words (empty = nothing stands in the way). */
export function lockReasons(c, permKey) {
  const r = []; c = c || {};
  if (c.emergencyStop) r.push('الإيقاف الفوري شغّال');
  if (c.mode !== 'APPROVAL' && c.mode !== 'AUTOPILOT') r.push(c.mode === 'SHADOW' ? 'النظام في الوضع التجريبي' : 'النظام في الوضع اليدوي');
  if (c.writesLocked) r.push('قفل الأمان على ميتا مقفول من السيرفر');
  if (permKey && !c[permKey]) r.push('صلاحية التنفيذ لسه مقفولة');
  if (c.halted) r.push('الطابور موقوف');
  return r;
}

/** A decision from the approvals list as one plain sentence. */
export function decisionSentence(d) {
  const verb = { SCALE_UP: 'زوّد ميزانية', SCALE_DOWN: 'قلّل ميزانية', PAUSE: 'أوقف', ACTIVATE: 'افتح', OPEN: 'افتح', ENABLE: 'افتح' }[d && d.action] || ((d && (d.actionLabel || d.action)) || 'غيّر');
  const name = (d && (d.campaign || d.campaignName || d.campaignId)) || '—';
  const b = d && d.before, a = d && d.after;
  const val = (x) => (!x ? null : x.kind === 'BUDGET' ? `${fmt(x.value)} ج` : ({ ACTIVE: 'شغالة', PAUSED: 'موقوفة' }[x.value] || String(x.value)));
  return `${verb} «${name}»${val(b) && val(a) ? ` (${val(b)} ← ${val(a)})` : ''}`;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// ad accounts — pick ONE account, or «الكل»
// ---------------------------------------------------------------------------------------------------------------------------------------------
export const ALL_ACCOUNTS = 'ALL';

/** The accounts the simple screen can work on: the connected one first, watched-only (report-only) accounts left out. Returns { primaryId, accounts:[{id,name,isPrimary}] }. */
export function operableAccounts(raw) {
  const primaryId = (raw && raw.primaryId) || null;
  const list = ((raw && raw.accounts) || []).filter((a) => a && a.id && !a.reportOnly).map((a) => ({ id: String(a.id), name: String(a.name || a.id), isPrimary: !!a.isPrimary || a.id === primaryId }));
  list.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
  return { primaryId, accounts: list };
}

/** A saved choice is kept only if it still exists; «الكل» only makes sense with 2+ accounts; anything else falls back to the connected account. */
export function resolveAccountChoice(saved, acc) {
  const ids = (acc && acc.accounts || []).map((a) => a.id);
  if (saved === ALL_ACCOUNTS && ids.length > 1) return ALL_ACCOUNTS;
  if (saved && ids.includes(saved)) return saved;
  return (acc && acc.primaryId) || ids[0] || null;
}

/** The accounts a choice stands for (a single account, or all of them). */
export const accountsOf = (choice, acc) => (choice === ALL_ACCOUNTS ? (acc && acc.accounts) || [] : ((acc && acc.accounts) || []).filter((a) => a.id === choice));

const sumNum = (list, f) => list.reduce((t, x) => t + (Number(f(x)) || 0), 0);
/** Several accounts' overviews as ONE for the home screen: mode / locks come from the first (they are global), the counters are added up. */
export function mergeOverviews(list) {
  const ok = (list || []).filter(Boolean); if (!ok.length) return null; if (ok.length === 1) return ok[0];
  const kp = (k) => sumNum(ok, (o) => o.kpis && o.kpis[k]);
  return { ...ok[0], kpis: { ...(ok[0].kpis || {}), monitored: kp('monitored'), readyToOpen: kp('readyToOpen'), proposedPause: kp('proposedPause'), scaleOpportunities: kp('scaleOpportunities'), actionsToday: kp('actionsToday'), evaluationsToday: kp('evaluationsToday') } };
}
/** Same for the status bar: approvals/plans are per account (added up); alerts are one list for the whole system (never doubled). */
export function mergeStatus(list) {
  const ok = (list || []).filter(Boolean); if (!ok.length) return null; if (ok.length === 1) return ok[0];
  return { ...ok[0], pendingApprovals: sumNum(ok, (s) => s.pendingApprovals), scheduledPlans: sumNum(ok, (s) => s.scheduledPlans), activeCampaigns: ok.some((s) => s.activeCampaigns == null) ? null : sumNum(ok, (s) => s.activeCampaigns), importantAlerts: Math.max(...ok.map((s) => Number(s.importantAlerts) || 0)) };
}

/** One account's slice of the «الكل» screen: what its plan looks like in a few words. */
export function planBrief(plan) {
  if (!plan) return { state: 'NONE', selected: 0, total: 0, budget: 0 };
  const items = plan.items || []; const sel = items.filter((i) => i.selected);
  const budget = (plan.exposure && plan.exposure.exposedBudget != null) ? Number(plan.exposure.exposedBudget) : sel.reduce((t, i) => t + (Number(i.evidence && i.evidence.budget) || 0), 0);
  return { state: plan.status === 'PREPARED' ? 'READY' : 'DONE', status: plan.status, selected: sel.length, total: items.length, budget: Math.round(budget) || 0 };
}

/** Which plan the screen works on for ONE ad account and one type. A day has its standard plan (made by the scheduler) and any number of owner-ordered one-off plans («جهّز دلوقتي», keys with |T-).
 *  The one waiting for approval wins (newest first); otherwise a running/approved one; otherwise the standard plan, otherwise the newest one-off. Product-slot plans (|P-) are never picked here. */
export function planChoices(ov, type) {
  const std = (ov && ov.plans && ov.plans[type]) || null;
  const ones = ((ov && ov.oneOffPlans) || []).filter((p) => p && p.type === type && String(p.key || '').includes('|T-'));
  return [std, ...ones].filter(Boolean);
}
export function pickPlan(ov, type) {
  const c = planChoices(ov, type); if (!c.length) return null;
  const newest = (list) => list.slice().sort((a, b) => (b.id || 0) - (a.id || 0))[0];
  const prepared = c.filter((p) => p.status === 'PREPARED'); if (prepared.length) return newest(prepared);
  const live = c.filter((p) => p.status === 'APPROVED' || p.status === 'RUNNING'); if (live.length) return newest(live);
  return (ov.plans && ov.plans[type]) || newest(c);
}
