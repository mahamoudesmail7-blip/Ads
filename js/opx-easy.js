// opx-easy.js — «AI Operator» in its SIMPLE form: five plain screens (الرئيسية · فتح · إيقاف · ميزانيات · موافقات) that anyone can use.
// Each job is: 1) the rule in ONE sentence with a few numbers, 2) what the system picked, 3) one «اعتمد» button.
// Presentation only, over the SAME server routes and confirmations as the full interface (opx-shell.js — one click away via «الإعدادات المتقدمة»).
// Saving a rule never executes anything; only an explicit «اعتمد» approves, and every safety lock (mode, write lock, emergency stop, permissions, guards) is still enforced by the server.
import { api } from './api-client.js';
import { E, $, num, egp, ICONS, pill, toast, confirmModal, showLockNotice, gatesFor, store, thumb, hydrateThumbs, openDrawer, closeDrawer } from './opx-ui.js';
import { BLOCK_AR } from './ai-operator-daily.js';
import { MODES, modeName, easyState, taskCounts, winName, openRuleText, pauseRuleText, scaleRuleText, reduceRuleText, checkOpenForm, checkPauseForm, checkBudgetForm, rowNumbers, rowVerdict, PLAN_STATUS_AR, lockReasons, decisionSentence } from './opx-easy-core.js';

const API = '/api/operator/daily-plan';
const TABS = [
  { key: 'home', label: 'الرئيسية', icon: 'compass' },
  { key: 'open', label: 'فتح الحملات', icon: 'play' },
  { key: 'pause', label: 'إيقاف الحملات', icon: 'pause' },
  { key: 'budget', label: 'الميزانيات', icon: 'budget' },
  { key: 'approvals', label: 'الموافقات', icon: 'approve', badge: true },
];
const TASK = {
  OPEN: { tone: 'green', icon: 'play', title: 'فتح الحملات الكويسة', sub: 'كل يوم الساعة 12 بالليل النظام يجهّز الحملات اللي تكلفة الأوردر فيها كويسة، وإنت توافق على فتحها.', verb: 'فتح', permKey: 'allowOpen', slot: '12 بالليل', empty: 'مفيش حملات مرشحة للفتح دلوقتي.' },
  PAUSE: { tone: 'red', icon: 'pause', title: 'إيقاف الحملات الخسرانة', sub: 'كل يوم الساعة 1 الضهر النظام يقترح إيقاف الحملات اللي بتصرف ومبتجيبش أوردرات، وإنت توافق.', verb: 'إيقاف', permKey: 'allowPause', slot: '1 الضهر', empty: 'مفيش حملات محتاجة إيقاف دلوقتي.' },
};
const EASY_BLOCK = { MANUAL_OVERRIDE_COOLDOWN: 'اتعدّلت يدوي من شوية — استنى شوية', COOLDOWN_ACTIVE: 'اتغيّرت من شوية — استنى شوية', WINNER_PROTECTED: 'حملة رابحة — محمية' }; // plain wording instead of the English terms in the shared labels
const S = { root: null, work: null, tab: 'home', isAdmin: false, legacy: null, openFull: null, ov: null, st: null, poll: null, inflight: null };
const K = { type: 'OPEN', ov: null, cpa: null, zs: null, shown: 30, autoSel: null, timer: null, approving: false };

export async function renderEasy(panel, { isAdmin = false, legacy = null, openFull = null } = {}) {
  S.isAdmin = isAdmin; S.legacy = legacy; S.openFull = openFull; stopEasy();
  const theme = store.get('opx.theme', 'light');
  panel.innerHTML = `<div class="opx opxe" data-theme="${theme}" data-collapsed="1" id="opxeRoot">
    <header class="opxe-top">
      <div class="opxe-brand"><span class="opx-logo">AI</span><div><b>AI Operator</b><small>مساعدك الذكي للحملات</small></div></div>
      <button class="opx-btn danger opxe-stop" id="opxeStop">${ICONS.stop} إيقاف فوري</button>
    </header>
    <nav class="opxe-tabs" id="opxeTabs" aria-label="الأقسام"></nav>
    <div id="opxeBanner"></div>
    <main class="opxe-work" id="opxeWork"></main>
    <footer class="opxe-foot"><button class="opx-btn ghost sm" id="opxeFull">${ICONS.gear} الإعدادات المتقدمة (للمحترفين)</button><button class="opx-btn ghost sm" id="opxeTheme"></button></footer>
  </div>`;
  S.root = $('opxeRoot'); S.work = $('opxeWork');
  $('opxeStop').onclick = emergencyStop;
  $('opxeFull').onclick = () => { store.set('opx.easy', '0'); stopEasy(); S.openFull?.(); };
  $('opxeTheme').onclick = () => { S.root.dataset.theme = S.root.dataset.theme === 'dark' ? 'light' : 'dark'; store.set('opx.theme', S.root.dataset.theme); paintTheme(); }; paintTheme();
  try { await refreshSystem(); } catch (e) { S.work.innerHTML = errCard(e); return; }
  const saved = store.get('opxe.tab', 'home'); await go(TABS.some((t) => t.key === saved) ? saved : 'home', { first: true });
  S.poll = setInterval(async () => { if (!document.body.contains(S.root)) return stopEasy(); try { await refreshSystem(); drawChrome(); if (S.tab === 'home' && !document.querySelector('.opxe-rule input:focus')) mountHome(); } catch { /* keep the last view */ } }, 60_000);
}
export function stopEasy() { clearInterval(S.poll); S.poll = null; clearTimeout(K.timer); }
const paintTheme = () => { const b = $('opxeTheme'); if (b) b.textContent = S.root.dataset.theme === 'dark' ? '☀️ المظهر الفاتح' : '🌙 المظهر الداكن'; };
const errCard = (e) => `<div class="opx-card opxe-empty">⚠️ ${E(e && e.message ? e.message : e)}<br><button class="opx-btn sm" onclick="location.reload()">حاول تاني</button></div>`;

async function refreshSystem() {
  const [ov, st] = await Promise.all([api.get('/api/operator/overview'), api.get('/api/operator/status-bar').catch(() => null)]);
  S.ov = ov; S.st = st; S.legacy?.setOv?.(ov);
}
function drawChrome() {
  const ov = S.ov; const c = taskCounts(ov, S.st);
  $('opxeTabs').innerHTML = TABS.map((t) => `<button class="opxe-tab ${t.key === S.tab ? 'on' : ''}" data-tab="${t.key}">${ICONS[t.icon]}<span>${E(t.label)}</span>${t.badge && c.approvals ? `<i class="opxe-badge">${num(c.approvals)}</i>` : ''}</button>`).join('');
  $('opxeTabs').querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => go(b.dataset.tab); });
  $('opxeStop').disabled = !!ov.emergencyStop;
  $('opxeBanner').innerHTML = ov.emergencyStop ? `<div class="opx-notice red"><div class="grow"><b>🛑 الإيقاف الفوري شغّال</b><small>مفيش أي فتح أو إيقاف أو تغيير ميزانية لحد ما تلغيه.</small></div>${S.isAdmin ? '<button class="opx-btn" id="opxeResume">إلغاء الإيقاف</button>' : ''}</div>` : '';
  if ($('opxeResume')) $('opxeResume').onclick = resumeStop;
}
async function go(tab, { first = false } = {}) {
  try { await S.inflight; } catch { /* handled by that screen */ }
  let release; S.inflight = new Promise((r) => { release = r; });
  try {
    S.tab = tab; store.set('opxe.tab', tab); clearTimeout(K.timer); drawChrome(); S.work.innerHTML = '<div class="opx-card"><div class="opx-skel" style="height:140px;margin:16px"></div><div class="opx-skel" style="height:140px;margin:16px"></div></div>';
    if (tab === 'home') mountHome(); else if (tab === 'open' || tab === 'pause') await mountTask(tab === 'open' ? 'OPEN' : 'PAUSE'); else if (tab === 'budget') await mountBudget(); else await mountApprovals();
  } catch (e) { S.work.innerHTML = errCard(e); } finally { release(); }
  if (!first) window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// shared actions (same endpoints + confirmations as the full interface)
// ---------------------------------------------------------------------------------------------------------------------------------------------
async function emergencyStop() {
  if (!(await confirmModal({ title: '🛑 إيقاف فوري', message: 'هيوقف أي فتح أو إيقاف أو تغيير ميزانية فورًا، فوق كل القواعد. المراقبة بتكمل. متأكد؟', confirmLabel: 'إيقاف فوري', danger: true }))) return;
  try { await api.post('/api/operator/emergency-stop', { reason: 'إيقاف يدوي من الواجهة المبسّطة' }); toast('تم تفعيل الإيقاف الفوري'); await refreshSystem(); await go(S.tab); } catch (e) { toast(e.message, 'error'); }
}
async function resumeStop() {
  if (!(await confirmModal({ title: 'إلغاء الإيقاف الفوري', message: 'التنفيذ هيرجع حسب الوضع والقواعد. متأكد؟', confirmLabel: 'إلغاء الإيقاف' }))) return;
  try { await api.delete('/api/operator/emergency-stop'); toast('تم'); await refreshSystem(); await go(S.tab); } catch (e) { toast(e.message, 'error'); }
}
async function changeMode(mode) {
  if (mode === S.ov.mode) return;
  if (mode === 'AUTOPILOT') { if (S.legacy?.showGate) return S.legacy.showGate(); toast('التفعيل التلقائي بيتم من «الإعدادات المتقدمة».', 'warning'); return; }
  if (!(await confirmModal({ title: 'تغيير طريقة الشغل', message: `النظام هيشتغل «${modeName(mode)}». متأكد؟`, confirmLabel: 'تأكيد' }))) return;
  try { await api.put('/api/operator/mode', { mode }); toast('تم'); await refreshSystem(); await go(S.tab); } catch (e) { toast(e.message, 'error'); }
}
const spin = async (btn, fn) => { if (!btn || btn.disabled) return; const t = btn.innerHTML; btn.disabled = true; btn.textContent = '⏳ لحظة…'; try { return await fn(); } finally { if (document.body.contains(btn)) { btn.disabled = false; btn.innerHTML = t; } } };
const detailsOf = (e) => (e && e.details && e.details.length ? e.details.join(' ') : (e && e.message) || 'حصل خطأ');
const inputNum = (id, v, { w = 92, ph = '' } = {}) => `<input class="opxe-num" id="${id}" type="number" inputmode="decimal" min="0" step="any" value="${E(v ?? '')}" placeholder="${E(ph)}" style="width:${w}px" ${S.isAdmin ? '' : 'disabled'}>`;
const val = (id) => { const el = $(id); if (!el) return null; return el.value === '' ? null : Number(el.value); };
const readOnlyNote = () => (S.isAdmin ? '' : '<p class="opx-note">للقراءة فقط — التعديل والاعتماد للأدمن.</p>');

// ---------------------------------------------------------------------------------------------------------------------------------------------
// الرئيسية
// ---------------------------------------------------------------------------------------------------------------------------------------------
function mountHome() {
  const ov = S.ov; const s = easyState(ov); const c = taskCounts(ov, S.st); const cur = ov.mode;
  const card = (key, tone, icon, title, line, n, nLabel) => `<button class="opxe-task ${tone}" data-go="${key}"><span class="opx-head-icon ${tone}">${ICONS[icon]}</span><span class="t"><b>${E(title)}</b><small>${E(line)}</small></span>${n ? `<span class="n"><i>${num(n)}</i>${E(nLabel)}</span>` : '<span class="n ok">✓ مفيش حاجة مستنية</span>'}<span class="go">افتح ←</span></button>`;
  S.work.innerHTML = `
    <section class="opx-card opxe-state ${s.tone}"><span class="opxe-dot"></span><div class="grow"><h1>${E(s.title)}</h1><p>${E(s.text)}</p></div></section>
    ${c.approvals ? `<section class="opxe-todo"><span class="opx-head-icon violet">${ICONS.approve}</span><b>${num(c.approvals)} قرار مستني موافقتك</b><button class="opx-btn primary" data-go="approvals">راجع ووافق</button></section>` : ''}
    <h2 class="opxe-h">إيه اللي عايز تعمله؟</h2>
    <div class="opxe-tasks">
      ${card('open', 'green', 'play', 'افتح الحملات الكويسة', 'حملات متوقفة وتكلفة أوردرها كويسة', c.open, 'جاهزة للفتح')}
      ${card('pause', 'red', 'pause', 'أوقف الحملات الخسرانة', 'حملات بتصرف ومبتجيبش أوردرات', c.pause, 'مقترح إيقافها')}
      ${card('budget', 'blue', 'budget', 'زوّد وقلّل الميزانيات', 'زوّد الكويس وقلّل الغالي', c.budget, 'فرصة')}
    </div>
    <section class="opx-card opxe-modes"><h2 class="opxe-h">النظام يشتغل إزاي؟</h2>
      <div class="opxe-modegrid">${MODES.map((m) => `<button class="opxe-mode ${cur === m.key ? 'on' : ''}" data-mode="${m.key}" ${S.isAdmin ? '' : 'disabled'}><span class="ic">${m.icon}</span><b>${m.title}</b><small>${E(m.line)}</small>${cur === m.key ? '<span class="tag">الحالي</span>' : m.rec ? '<span class="tag soft">موصى بيه</span>' : ''}</button>`).join('')}${cur === 'SHADOW' ? '<div class="opxe-mode on"><span class="ic">🧪</span><b>تجريبي</b><small>النظام بيحاكي بس ومبيغيّرش حاجة على ميتا.</small><span class="tag">الحالي</span></div>' : ''}</div>
      ${readOnlyNote()}</section>
    <p class="opxe-sub">النهارده: ${num(c.actionsToday)} عملية اتنفّذت · ${num(c.monitored)} حملة تحت المراقبة${c.alerts ? ` · ${num(c.alerts)} تنبيه مهم (في «الإعدادات المتقدمة»)` : ''}</p>`;
  S.work.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => go(b.dataset.go); });
  S.work.querySelectorAll('[data-mode]').forEach((b) => { b.onclick = () => changeMode(b.dataset.mode); });
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// فتح الحملات / إيقاف الحملات — one screen, two skins
// ---------------------------------------------------------------------------------------------------------------------------------------------
const planOf = () => K.ov?.plans?.[K.type] || null;
async function mountTask(type) {
  K.type = type; K.shown = 30; K.autoSel = null; clearTimeout(K.timer);
  await loadTask(); drawTask();
}
async function loadTask() {
  K.ov = await api.get(`${API}/overview`);
  if (K.type === 'OPEN') { K.cpa = await api.get(`${API}/open-cpa`).catch(() => null); K.zs = null; }
  else { K.zs = await api.get('/api/operator/zero-spend/policy').catch(() => null); K.cpa = null; }
}
function ruleForm() {
  if (K.type === 'OPEN') { const p = K.cpa?.policy; return { minCpa: p?.minCpa ?? '', maxCpa: p?.maxCpa ?? '', minPurchases: p?.minPurchases ?? 3, window: p?.window || '7' }; }
  const p = K.zs?.policy; return { limit: p?.limit ?? 150, checkTime: p?.checkTime || '13:00' };
}
function ruleCard() {
  const dis = S.isAdmin ? '' : 'disabled';
  if (K.type === 'OPEN') {
    const p = K.cpa?.policy; const f = ruleForm(); const wins = [['today', 'النهارده'], ['7', 'آخر 7 أيام'], ['30', 'آخر 30 يوم']]; if (!wins.some(([k]) => k === String(f.window))) wins.push([String(f.window), winName(f.window)]);
    const on = !!p?.enabled && p?.approved?.version === p?.version;
    return `<div class="opx-card opxe-rule"><p class="opxe-q">افتح الحملة لما الشروط دي تتحقق:</p>
      <div class="opxe-fields">
        <label class="opxe-f"><span>تكلفة الأوردر من (جنيه)</span>${inputNum('eMin', f.minCpa, { ph: '0' })}</label>
        <label class="opxe-f"><span>لحد (جنيه)</span>${inputNum('eMax', f.maxCpa)}</label>
        <label class="opxe-f"><span>أقل عدد أوردرات</span>${inputNum('eMinP', f.minPurchases, { w: 70 })}</label>
        <label class="opxe-f"><span>خلال</span><select class="opxe-sel" id="eWin" ${dis}>${wins.map(([k, t]) => `<option value="${E(k)}" ${String(f.window) === k ? 'selected' : ''}>${E(t)}</option>`).join('')}</select></label>
      </div>
      <p class="opxe-now">${on ? '✅ القاعدة شغّالة: ' : '⚪ القاعدة الحالية: '}${E(openRuleText({ ...f, minCpa: p?.minCpa, maxCpa: p?.maxCpa, minPurchases: p?.minPurchases, window: p?.window || f.window }))}</p>
      <div id="eErr"></div>
      ${S.isAdmin ? `<div class="opxe-actions"><button class="opx-btn primary" id="eSave">${ICONS.check} احفظ القاعدة وجهّز الحملات</button><small>ده مبيفتحش أي حملة — إنت اللي بتوافق بعد كده.</small></div>` : ''}${readOnlyNote()}</div>`;
  }
  const f = ruleForm(); const active = !!K.zs?.active;
  return `<div class="opx-card opxe-rule"><p class="opxe-q">أوقف الحملة لو صرفت المبلغ ده النهارده وجابت <b>صفر أوردر</b>:</p>
    <div class="opxe-fields">
      <label class="opxe-f"><span>صرفت أكتر من (جنيه)</span>${inputNum('eLimit', f.limit)}</label>
      <label class="opxe-f"><span>افحص كل يوم الساعة</span><input class="opxe-num" id="eTime" type="time" value="${E(f.checkTime)}" ${dis}></label>
    </div>
    <p class="opxe-now">${active ? '✅ القاعدة شغّالة: ' : '⚪ القاعدة الحالية: '}${E(pauseRuleText({ limit: K.zs?.policy?.limit, checkTime: K.zs?.policy?.checkTime }))}</p>
    <div id="eErr"></div>
    ${S.isAdmin ? `<div class="opxe-actions"><button class="opx-btn primary" id="eSave">${ICONS.check} احفظ وفعّل القاعدة</button><button class="opx-btn" id="ePrev">${ICONS.eye} شوف مين هيتقفل دلوقتي</button><small>القاعدة بتقترح بس — مفيش حملة بتتوقف إلا لما توافق.</small></div>` : ''}${readOnlyNote()}</div>`;
}
function campRow(it, editable) {
  const nm = rowNumbers(it); const v = rowVerdict(it, K.type); const blocks = (it.blockCodes || []).map((c) => EASY_BLOCK[c] || BLOCK_AR[c] || c);
  const stat = K.type === 'OPEN'
    ? [[nm.cpa7 == null ? '—' : egp(nm.cpa7), 'تكلفة الأوردر (7 أيام)'], [nm.orders7 == null ? '—' : num(nm.orders7), 'أوردر (7 أيام)'], [nm.budget == null ? '—' : egp(nm.budget), 'ميزانية يومية']]
    : [[nm.spendToday == null ? '—' : egp(nm.spendToday), 'صرف النهارده'], [nm.ordersToday == null ? '—' : num(nm.ordersToday), 'أوردر النهارده'], [nm.cpa7 == null ? '—' : egp(nm.cpa7), 'تكلفة الأوردر (7 أيام)']];
  const dis = !editable || !it.selectable ? 'disabled' : '';
  return `<article class="opxe-camp ${it.selected ? 'sel' : ''} ${it.eligibility === 'ELIGIBLE' ? '' : 'dim'}">
    <label class="opxe-chk"><input type="checkbox" class="opx-check" data-cid="${E(it.campaignId)}" ${it.selected ? 'checked' : ''} ${dis} aria-label="اختيار الحملة"></label>
    ${thumb(it.productId, it.productName || it.campaignName)}
    <div class="opxe-name"><b>${E(it.productName || it.campaignName || it.campaignId)}</b><small>${E(it.campaignName || it.campaignId)}</small>${blocks.length ? `<small class="bad">🚫 ${E(blocks.join(' · '))}</small>` : ''}</div>
    <div class="opxe-stats">${stat.map(([b, l]) => `<div><b>${b}</b><span>${l}</span></div>`).join('')}</div>
    <div class="opxe-verdict">${pill(E(v.label), v.tone)}</div></article>`;
}
function drawTask() {
  const m = TASK[K.type]; const p = planOf(); const c = K.ov.control || {}; const items = (p?.items || []).slice().sort((a, b) => (b.eligibility === 'ELIGIBLE') - (a.eligibility === 'ELIGIBLE') || (Number(b.selected) - Number(a.selected)));
  const editable = !!p && p.status === 'PREPARED' && S.isAdmin; const sel = items.filter((i) => i.selected); const budget = sel.reduce((t, i) => t + (Number(i.evidence?.budget) || 0), 0);
  const reasons = lockReasons(c, m.permKey); const preparing = (K.ov.preparing || []).some((x) => !x.error);
  const lock = reasons.length ? `<div class="opx-notice blue opxe-lock"><div class="grow"><b>التنفيذ على ميتا مقفول دلوقتي</b><small>${E(reasons.join(' · '))} — تقدر تجهّز وتراجع، لكن مفيش حاجة هتتغير على ميتا فعلًا.</small></div></div>` : '';
  const state = !p ? `<div class="opx-notice amber"><div class="grow"><b>مفيش خطة ${m.verb} لليوم لسه</b><small>الخطة بتتجهز تلقائي ${m.slot}، أو جهّزها دلوقتي.</small></div>${S.isAdmin ? `<button class="opx-btn primary" id="eNew">${preparing ? '⏳ بيجهّز…' : 'جهّز الحملات دلوقتي'}</button>` : ''}</div>`
    : p.status === 'PREPARED' ? '' : `<div class="opx-notice green"><div class="grow"><b>الخطة دي ${E(PLAN_STATUS_AR[p.status] || p.status)}</b><small>لو عايز تختار حملات تانية جهّز خطة جديدة.</small></div>${S.isAdmin ? '<button class="opx-btn" id="eNew">جهّز خطة جديدة</button>' : ''}</div>`;
  const list = items.length ? items.slice(0, K.shown).map((it) => campRow(it, editable)).join('') + (items.length > K.shown ? `<div class="opxe-more"><button class="opx-btn" id="eMore">اعرض الباقي (${num(items.length - K.shown)})</button></div>` : '') : `<div class="opxe-empty">${E(m.empty)}</div>`;
  S.work.innerHTML = `
    <section class="opxe-hero ${m.tone}"><span class="opx-head-icon ${m.tone}">${ICONS[m.icon]}</span><div><h1>${E(m.title)}</h1><p>${E(m.sub)}</p></div></section>
    ${lock}
    <h2 class="opxe-h"><span class="n">1</span> القاعدة</h2>${ruleCard()}
    <h2 class="opxe-h"><span class="n">2</span> الحملات اللي النظام اختارها <small>${items.length ? `(${num(items.length)})` : ''}</small></h2>
    ${state}
    ${editable && items.some((i) => i.selectable && i.eligibility === 'ELIGIBLE') ? '<div class="opxe-bar"><button class="opx-btn" id="eAll">حدّد كل المناسب</button><button class="opx-btn ghost" id="eNone">إلغاء التحديد</button></div>' : ''}
    <div class="opxe-list" id="opxeList">${list}</div>
    <h2 class="opxe-h"><span class="n">3</span> وافق</h2>
    <div class="opx-card opxe-approve"><div class="grow"><b>اخترت ${num(sel.length)} حملة</b><small>${K.type === 'OPEN' ? 'ميزانية يومية' : 'ميزانية يومية هتتوقف'}: ${egp(budget)}${reasons.length ? ' — محاكاة بس' : ''}</small></div>
      <button class="opx-btn" id="ePreview" ${p && sel.length ? '' : 'disabled'}>${ICONS.eye} شوف اللي هيحصل</button>
      <button class="opx-btn primary big" id="eApprove" ${editable && sel.length ? '' : 'disabled'}>${ICONS[m.icon]} اعتمد (${num(sel.length)})</button></div>`;
  wireTask(p, editable, items); hydrateThumbs(S.work);
  if (preparing) { clearTimeout(K.timer); K.timer = setTimeout(async () => { if (S.tab === (K.type === 'OPEN' ? 'open' : 'pause') && document.body.contains(S.work)) { await loadTask(); await maybeAutoSelect(); drawTask(); } }, 4000); }
}
async function maybeAutoSelect() {
  if (!K.autoSel) return; const fresh = (K.ov.plans?.[K.type]); if (fresh && fresh.status === 'PREPARED' && !K.autoSel.before.has(fresh.key)) { const n = await selectRecommended(fresh); K.autoSel = null; toast(n ? `اتحدد ${num(n)} حملة — راجعهم واضغط «اعتمد»` : 'مفيش حملة موصى بيها دلوقتي', n ? undefined : 'warning'); await loadTask(); }
  else if (Date.now() > K.autoSel.until) { K.autoSel = null; toast('تجهيز الخطة اتأخر — حدّث الصفحة وجرّب تاني', 'warning'); }
  else { clearTimeout(K.timer); K.timer = setTimeout(async () => { await loadTask(); await maybeAutoSelect(); drawTask(); }, 4000); }
}
async function selectRecommended(p) {
  const sel = {}; p.items.forEach((i) => { if (i.selectable && i.eligibility === 'ELIGIBLE') sel[i.campaignId] = K.type === 'OPEN' ? !!i.evidence?.recommended : !!i.evidence?.policyPause; });
  const n = Object.values(sel).filter(Boolean).length; if (!Object.keys(sel).length) return 0;
  await api.put(`${API}/${p.id}/selection`, { selections: sel, special: [] }); return n;
}
async function saveSelection(p, selections, special = []) {
  try { const r = await api.put(`${API}/${p.id}/selection`, { selections, special }); if (r.newVersion) toast(`اتحفظت نسخة جديدة — لازم تعتمدها من جديد`, 'warning'); await loadTask(); } catch (e) { toast(e.message, 'error'); await loadTask(); }
  drawTask();
}
function wireTask(p, editable, items) {
  const root = S.work;
  root.querySelectorAll('.opx-check').forEach((c) => { c.onchange = async () => {
    const it = (p?.items || []).find((x) => x.campaignId === c.dataset.cid); let special = [];
    if (c.checked && it?.eligibility === 'NEEDS_SPECIAL_APPROVAL') {
      if (!(await confirmModal({ title: '⚠️ موافقة خاصة', message: `الحملة «${it.campaignName || it.campaignId}» اتوقفت ${it.evidence?.pausedBy === 'MANUAL' ? 'يدويًا' : 'لسبب غير معروف'}. متأكد إنك عايز تفتحها؟`, confirmLabel: 'أيوه، افتحها' }))) { c.checked = false; return; } special = [it.campaignId];
    }
    await saveSelection(p, { [c.dataset.cid]: c.checked }, special); }; });
  if ($('eMore')) $('eMore').onclick = () => { K.shown += 30; drawTask(); };
  if ($('eAll')) $('eAll').onclick = () => spin($('eAll'), async () => { try { const n = await selectRecommended(p); toast(n ? `اتحدد ${num(n)} حملة — راجعهم واضغط «اعتمد»` : 'مفيش حملة موصى بيها دلوقتي', n ? undefined : 'warning'); await loadTask(); drawTask(); } catch (e) { toast(e.message, 'error'); } });
  if ($('eNone')) $('eNone').onclick = () => spin($('eNone'), async () => { const sel = {}; (p.items || []).forEach((i) => { if (i.selected) sel[i.campaignId] = false; }); if (Object.keys(sel).length) await saveSelection(p, sel); });
  if ($('eNew')) $('eNew').onclick = () => spin($('eNew'), async () => {
    if (p && !(await confirmModal({ title: 'خطة جديدة', message: `هجهّز خطة ${TASK[K.type].verb} جديدة بنفس القواعد وأحدد الحملات المناسبة، وإنت تراجع وتوافق. مفيش تنفيذ على ميتا قبل موافقتك.`, confirmLabel: 'جهّز' }))) return;
    K.autoSel = { until: Date.now() + 150000, before: new Set(p ? [p.key] : []) };
    try { await api.post(`${API}/new`, { type: K.type }); toast('بيجهّز الخطة… هتتحدد الحملات المناسبة أول ما تجهز'); await loadTask(); await maybeAutoSelect(); drawTask(); } catch (e) { K.autoSel = null; toast(e.message, 'error'); } });
  if ($('eSave')) $('eSave').onclick = () => spin($('eSave'), K.type === 'OPEN' ? saveOpenRule : savePauseRule);
  if ($('ePrev')) $('ePrev').onclick = previewPause;
  if ($('ePreview')) $('ePreview').onclick = () => previewPlan(p);
  if ($('eApprove')) $('eApprove').onclick = () => approvePlan(p);
}
const showErr = (m) => { const el = $('eErr'); if (el) el.innerHTML = m ? `<div class="opx-note bad">⚠️ ${E(m)}</div>` : ''; };
async function saveOpenRule() {
  showErr('');
  const f = { minCpa: val('eMin'), maxCpa: val('eMax'), minPurchases: val('eMinP'), window: $('eWin').value };
  const errs = checkOpenForm(f); if (errs.length) return showErr(errs.join(' '));
  if (!(await confirmModal({ title: 'حفظ القاعدة وتجهيز الحملات', message: `${openRuleText(f)}\n\nهتتحفظ القاعدة وتتجهز قايمة الحملات المناسبة. ده مبيفتحش أي حملة — إنت اللي بتوافق بعد كده.`, confirmLabel: 'احفظ وجهّز' }))) return;
  try {
    const r = await api.put(`${API}/open-cpa`, { minCpa: f.minCpa ?? 0, maxCpa: f.maxCpa, window: f.window, minPurchases: f.minPurchases });
    let pol = r.policy; if (!pol.enabled || pol.approved?.version !== pol.version) { const en = await api.post(`${API}/open-cpa/enable`, { enabled: true, confirm: true }); pol = en.policy || pol; }
    const cp = planOf();
    if (cp && cp.status !== 'PREPARED') { toast('اتحفظت القاعدة. علشان تتطبّق على الحملات اضغط «جهّز خطة جديدة» تحت.'); await loadTask(); drawTask(); return; } // an already-executed plan is never edited — a new one is prepared instead
    const pr = await api.post(`${API}/open-cpa/prepare`, {});
    toast(pr.ok ? `اتجهزت: ${num(pr.counts.eligible)} حملة مناسبة من ${num(pr.counts.matched)}. مفيش حملة اتفتحت.` : (pr.message || 'التجهيز مش متاح دلوقتي'), pr.ok ? undefined : 'warning');
    await loadTask(); const np = planOf();
    if (pr.ok && np && np.status === 'PREPARED' && !np.items.some((i) => i.selected)) { const n = await selectRecommended(np); if (n) { toast(`اتحدد ${num(n)} حملة — راجعهم واضغط «اعتمد»`); await loadTask(); } }
    drawTask();
  } catch (e) { showErr(detailsOf(e)); }
}
async function savePauseRule() {
  showErr('');
  const f = { limit: val('eLimit'), checkTime: $('eTime').value };
  const errs = checkPauseForm(f); if (errs.length) return showErr(errs.join(' '));
  if (!(await confirmModal({ title: 'حفظ وتفعيل قاعدة الإيقاف', message: `${pauseRuleText(f)}\n\nالقاعدة بتقترح بس — مفيش حملة بتتوقف إلا لما توافق إنت.`, confirmLabel: 'احفظ وفعّل' }))) return;
  try {
    const d = await api.put('/api/operator/zero-spend/policy', { policy: { limit: f.limit, checkTime: f.checkTime } }); // partial patch — the server merges it with the saved policy
    if (!d.active) await api.post('/api/operator/zero-spend/policy/enable', { enabled: true, confirm: true });
    toast('اتحفظت واتفعّلت — مفيش حملة اتوقفت'); await loadTask(); drawTask();
  } catch (e) { showErr(detailsOf(e)); }
}
async function previewPause() {
  const f = { limit: val('eLimit'), checkTime: $('eTime').value }; const errs = checkPauseForm(f); if (errs.length) return showErr(errs.join(' ')); showErr('');
  openDrawer({ title: 'مين هيتقفل دلوقتي؟', body: '<div class="opx-skel" style="height:200px"></div>' });
  try {
    const r = await api.post('/api/operator/zero-spend/preview', { policy: { ...(K.zs?.policy || {}), limit: f.limit, checkTime: f.checkTime } }); const rows = (r.rows || []).filter((x) => x.state === 'ELIGIBLE');
    openDrawer({ title: 'مين هيتقفل دلوقتي؟', body: `<div class="opx-notice blue"><div class="grow"><b>معاينة بس — مفيش حاجة اتنفذت</b><small>${num(rows.length)} حملة صرفت أكتر من ${num(f.limit)} ج النهارده من غير أوردرات.</small></div></div>${rows.length ? `<div class="opx-scroll"><table class="opx-table"><thead><tr><th>الحملة</th><th class="num">صرف النهارده</th><th class="num">أوردرات</th></tr></thead><tbody>${rows.map((x) => `<tr><td><b>${E(x.campaignName)}</b></td><td class="num">${x.spend == null ? '—' : egp(x.spend)}</td><td class="num">${x.orders == null ? '—' : num(x.orders)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="opx-empty">مفيش حملة مطابقة دلوقتي ✅</div>'}` });
  } catch (e) { openDrawer({ title: 'مين هيتقفل دلوقتي؟', body: `<div class="opx-notice red"><div class="grow"><b>${E(detailsOf(e))}</b></div></div>` }); }
}
async function previewPlan(p) {
  const m = TASK[K.type]; openDrawer({ title: `اللي هيحصل — ${m.title}`, body: '<div class="opx-skel" style="height:220px"></div><p class="opx-note">بيراجع الحملات على ميتا (قراءة بس، مفيش أي كتابة)…</p>' });
  try {
    const r = await api.post(`${API}/${p.id}/preview-execution`, {});
    const gate = r.gate.blocked ? `<div class="opx-notice red"><div class="grow"><b>الاعتماد دلوقتي هيتمنع</b><small>${E(r.gate.blocked.message)}</small></div></div>` : `<div class="opx-notice ${r.gate.mode === 'LIVE' ? 'red' : 'blue'}"><div class="grow"><b>${r.gate.mode === 'LIVE' ? 'الاعتماد هينفّذ فعليًا على ميتا' : 'الاعتماد هيكون تجريبي — مفيش تغيير على ميتا'}</b><small>${E(r.note || '')}</small></div></div>`;
    openDrawer({ title: `اللي هيحصل — ${m.title}`, body: `${gate}<div class="opx-scroll" style="max-height:60vh"><table class="opx-table"><thead><tr><th>الحملة</th><th>هيحصل إيه</th><th>السبب</th></tr></thead><tbody>${r.items.map((i) => `<tr><td><b>${E(i.campaignName || i.campaignId)}</b></td><td>${E(i.willDo || i.outcome || '—')}</td><td class="opx-why">${E(i.reason || '')}</td></tr>`).join('')}</tbody></table></div>` });
  } catch (e) { openDrawer({ title: 'اللي هيحصل', body: `<div class="opx-notice red"><div class="grow"><b>${E(e.message)}</b></div></div>` }); }
}
async function approvePlan(p) {
  const m = TASK[K.type]; const sel = p.items.filter((i) => i.selected); const c = K.ov.control || {}; const live = c.mode === 'APPROVAL' && !c.emergencyStop && !c.halted && !c.writesLocked && !!c[m.permKey];
  if (c.mode === 'APPROVAL' && !live) { showLockNotice({ what: `اعتماد خطة ${m.verb} الحملات`, gates: gatesFor(c, m.permKey, m.verb) }); return; } // an intentional lock, explained — no request is sent
  if (K.approving) { toast('الاعتماد شغال بالفعل — استنى النتيجة.', 'warning'); return; }
  const ex = p.exposure || { count: sel.length, exposedBudget: 0 }; const confirmBody = { count: ex.count, exposedBudget: ex.exposedBudget, campaignIds: (ex.campaignIds || sel.map((i) => i.campaignId || i.id)).slice().sort(), planVersion: p.version, policyVersion: p.evidence?.openCpa?.version ?? null };
  const msg = `${ex.count} حملة · ميزانية يومية ${egp(ex.exposedBudget)} — هتتعمل لها ${m.verb} ${live ? 'فعليًا على ميتا واحدة واحدة، مع فحص قبل كل واحدة وتأكيد بعدها.' : 'بشكل تجريبي: كل خطوة بتتسجل لكن مفيش أي تغيير على ميتا.'}`;
  if (!(await confirmModal({ title: `اعتماد ${m.verb} الحملات`, message: msg, confirmLabel: live ? 'اعتمد ونفّذ' : 'اعتمد (تجريبي)', danger: !!live }))) return;
  K.approving = true;
  try {
    const r = await api.post(`${API}/${p.id}/approve`, { confirm: confirmBody });
    if (!r.ok && r.status === 'BLOCKED') { showLockNotice({ what: `اعتماد خطة ${m.verb} الحملات`, gates: gatesFor(c, m.permKey, m.verb), message: r.message }); }
    else if (!r.ok) toast(`${r.message || 'الاعتماد اتمنع'}${(r.violations || []).length ? ' — ' + r.violations.slice(0, 4).map((v) => v.name || v.campaignId).join('، ') : ''}`, 'error');
    else toast(r.executionMode === 'LIVE' ? 'اتعتمدت — التنفيذ بدأ' : 'اتعتمدت — تجريبي (مفيش تغيير على ميتا)');
  } catch (e) { const st = e?.status; toast(st === 403 ? 'مفيش صلاحية: الاعتماد للأدمن.' : st >= 500 ? 'خطأ في السيرفر — مفيش تنفيذ اتأكد، راجع سجل التنفيذ.' : (e.message || 'الاعتماد ما تمّش'), 'error'); }
  finally { K.approving = false; }
  await refreshSystem(); await loadTask(); drawTask(); drawChrome();
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// الميزانيات
// ---------------------------------------------------------------------------------------------------------------------------------------------
const B = { policy: null, decisions: [] };
async function mountBudget() {
  const [p, d] = await Promise.all([api.get('/api/operator/budget-optimizer/policy'), api.get('/api/operator/decisions', { bucket: 'scale', limit: 100 }).catch(() => ({ decisions: [] }))]);
  B.policy = p.policy; B.decisions = d.decisions || []; drawBudget();
}
function drawBudget() {
  const p = B.policy; const sc = p.scale || {}; const rd = p.reduce || {}; const pending = B.decisions.filter((d) => d.status === 'PREPARED');
  const rows = pending.map((d) => { const bc = d.canonical?.budgetChange; const up = d.action === 'SCALE_UP'; return `<article class="opxe-dec"><span class="opx-head-icon ${up ? 'green' : 'red'}">${ICONS.budget}</span><div class="grow"><b>${E(`${up ? 'زوّد' : 'قلّل'} ميزانية «${d.productName || d.campaignName || d.campaignId}»`)}</b><small>${bc ? `${egp(bc.from)} ← ${egp(bc.to)}` : ''}${d.reason ? ` · ${E(d.reason)}` : ''}</small></div>${pill('مستني موافقتك', 'amber')}</article>`; }).join('');
  S.work.innerHTML = `
    <section class="opxe-hero blue"><span class="opx-head-icon blue">${ICONS.budget}</span><div><h1>زوّد وقلّل الميزانيات</h1><p>النظام يراقب تكلفة الأوردر: يقترح يزوّد الحملة الكويسة ويقلّل الغالية، وإنت توافق على كل تغيير.</p></div></section>
    <div class="opx-card opxe-engine"><div class="grow"><b>اقتراحات الميزانية ${p.enabled ? 'شغّالة' : 'واقفة'}</b><small>${p.enabled ? 'النظام بيجهّز اقتراحات زيادة وتقليل دورية.' : 'مفيش اقتراحات بتتجهز لحد ما تشغّلها.'}</small></div>${S.isAdmin ? `<button class="opx-switch ${p.enabled ? 'on' : ''}" id="bEngine" role="switch" aria-checked="${p.enabled}" aria-label="تشغيل الاقتراحات" style="border:0"></button>` : ''}</div>
    <h2 class="opxe-h"><span class="n">1</span> قاعدة الزيادة</h2>
    <div class="opx-card opxe-rule"><p class="opxe-q">زوّد ميزانية الحملة لما الشروط دي تتحقق:</p>
      <div class="opxe-fields"><label class="opxe-f"><span>تكلفة الأوردر (جنيه) أو أقل</span>${inputNum('bsC', sc.maxCpa)}</label><label class="opxe-f"><span>أقل عدد أوردرات</span>${inputNum('bsO', sc.minPurchases, { w: 70 })}</label><label class="opxe-f"><span>زوّد الميزانية (%)</span>${inputNum('bsP', sc.pct, { w: 80 })}</label></div>
      <p class="opxe-now">${E(scaleRuleText(sc))}</p><div id="bsErr"></div>${S.isAdmin ? `<div class="opxe-actions"><button class="opx-btn primary" id="bsSave">${ICONS.check} احفظ قاعدة الزيادة</button></div>` : ''}</div>
    <h2 class="opxe-h"><span class="n">2</span> قاعدة التقليل</h2>
    <div class="opx-card opxe-rule"><p class="opxe-q">قلّل ميزانية الحملة لما تكلفة الأوردر تكون في النطاق ده:</p>
      <div class="opxe-fields"><label class="opxe-f"><span>من (جنيه)</span>${inputNum('brA', rd.minCpa)}</label><label class="opxe-f"><span>لحد (جنيه)</span>${inputNum('brB', rd.maxCpa)}</label><label class="opxe-f"><span>قلّل الميزانية (%)</span>${inputNum('brP', rd.pct, { w: 80 })}</label></div>
      <p class="opxe-now">${E(reduceRuleText(rd))}</p><div id="brErr"></div>${S.isAdmin ? `<div class="opxe-actions"><button class="opx-btn primary" id="brSave">${ICONS.check} احفظ قاعدة التقليل</button><small>فوق نهاية التقليل الحملة بتتقفل بقاعدة الإيقاف.</small></div>` : ''}</div>
    <h2 class="opxe-h"><span class="n">3</span> اقتراحات مستنية موافقتك <small>${pending.length ? `(${num(pending.length)})` : ''}</small></h2>
    <div class="opxe-list">${rows || '<div class="opxe-empty">مفيش اقتراحات ميزانية دلوقتي.</div>'}</div>
    ${pending.length ? '<div class="opx-card opxe-approve"><div class="grow"><b>وافق على الاقتراحات</b><small>الموافقة بتتم واحد واحد من «الموافقات» مع فحص قبل التنفيذ.</small></div><button class="opx-btn primary big" id="bGo">راجع ووافق ←</button></div>' : ''}`;
  if ($('bGo')) $('bGo').onclick = () => go('approvals');
  if ($('bEngine')) $('bEngine').onclick = async () => {
    const next = !B.policy.enabled; if (next && !(await confirmModal({ title: 'تشغيل اقتراحات الميزانية', message: 'النظام هيبدأ يجهّز اقتراحات زيادة وتقليل. التنفيذ لسه بيحتاج موافقتك ومفتاح الأمان.', confirmLabel: 'شغّل' }))) return;
    try { await api.put('/api/operator/budget-optimizer/policy', { enabled: next }); toast('تم'); await mountBudget(); } catch (e) { toast(detailsOf(e), 'error'); } };
  const save = (kind, errId, patchOf, btnId) => { const b = $(btnId); if (!b) return; b.onclick = () => spin(b, async () => {
    const f = patchOf(); const errs = checkBudgetForm(kind, f); const box = $(errId); box.innerHTML = '';
    if (errs.length) { box.innerHTML = `<div class="opx-note bad">⚠️ ${E(errs.join(' '))}</div>`; return; }
    try { await api.put('/api/operator/budget-optimizer/policy', { [kind]: f }); toast('اتحفظت — الحفظ لا يعني تنفيذ'); await mountBudget(); } catch (e) { box.innerHTML = `<div class="opx-note bad">⚠️ ${E(detailsOf(e))}</div>`; } }); };
  save('scale', 'bsErr', () => ({ maxCpa: val('bsC'), minPurchases: val('bsO'), pct: val('bsP') }), 'bsSave');
  save('reduce', 'brErr', () => ({ minCpa: val('brA'), maxCpa: val('brB'), pct: val('brP') }), 'brSave');
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// الموافقات
// ---------------------------------------------------------------------------------------------------------------------------------------------
const A = { r: null };
async function mountApprovals() { A.r = await api.get('/api/operator/approvals'); drawApprovals(); }
function drawApprovals() {
  const r = A.r; const g = r.gate || {}; const lockWhy = lockReasons({ mode: g.mode, writesLocked: g.writesLocked, emergencyStop: g.emergencyStop }, null);
  const dec = (r.decisions || []).map((d) => `<article class="opxe-dec"><span class="opx-head-icon ${/PAUSE|DOWN/.test(d.action) ? 'red' : 'green'}">${ICONS[/PAUSE/.test(d.action) ? 'pause' : /DOWN|UP/.test(d.action) ? 'budget' : 'play']}</span>
    <div class="grow"><b>${E(decisionSentence(d))}</b><small>${E(d.reason || '')}${d.cpa != null ? ` · تكلفة الأوردر ${egp(d.cpa)}` : ''}${d.hardBlocks?.length ? ` · 🚫 ${E(d.hardBlocks.join(' · '))}` : ''}</small></div>
    ${S.isAdmin ? `<button class="opx-btn primary sm" data-approve="${d.id}">وافق</button><button class="opx-btn sm" data-reject="${d.id}">ارفض</button>` : ''}</article>`).join('');
  const plans = (r.plans || []).map((p) => `<article class="opxe-dec"><span class="opx-head-icon ${p.type === 'OPEN' ? 'green' : 'red'}">${ICONS[p.type === 'OPEN' ? 'play' : 'pause']}</span><div class="grow"><b>خطة ${p.type === 'OPEN' ? 'فتح' : 'إيقاف'} — ${num(p.exposure?.count ?? p.selected)} حملة</b><small>ميزانية يومية ${egp(p.exposure?.exposedBudget ?? p.exposedBudget)}</small></div><button class="opx-btn primary sm" data-plan="${p.type === 'OPEN' ? 'open' : 'pause'}">راجع واعتمد</button></article>`).join('');
  S.work.innerHTML = `
    <section class="opxe-hero violet"><span class="opx-head-icon violet">${ICONS.approve}</span><div><h1>الموافقات</h1><p>كل اللي مستني قرارك. الموافقة بتنفّذ الحاجة دي بس، بعد فحص ميتا لحظتها.</p></div></section>
    ${lockWhy.length ? `<div class="opx-notice blue opxe-lock"><div class="grow"><b>التنفيذ على ميتا مقفول دلوقتي</b><small>${E(lockWhy.join(' · '))} — الموافقة هتتسجّل لكن مفيش حاجة هتتغير على ميتا فعلًا.</small></div></div>` : ''}
    ${plans ? `<h2 class="opxe-h">خطط جاهزة للاعتماد</h2><div class="opxe-list">${plans}</div>` : ''}
    <h2 class="opxe-h">قرارات مستنية <small>${(r.decisions || []).length ? `(${num(r.decisions.length)})` : ''}</small></h2>
    <div class="opxe-list">${dec || '<div class="opxe-empty">✅ مفيش حاجة مستنية موافقتك دلوقتي.</div>'}</div>`;
  S.work.querySelectorAll('[data-plan]').forEach((b) => { b.onclick = () => go(b.dataset.plan); });
  S.work.querySelectorAll('[data-approve]').forEach((b) => { b.onclick = () => spin(b, async () => {
    const d = (A.r.decisions || []).find((x) => x.id === Number(b.dataset.approve)); if (!d) return;
    if (!(await confirmModal({ title: 'موافقة', message: `${decisionSentence(d)}. ${d.execution?.executableNow ? 'هينفّذ فعليًا على ميتا بعد فحص لحظتها.' : 'مش هينفّذ على ميتا دلوقتي (تجريبي/مقفول) — بيتسجّل بس.'}`, confirmLabel: d.execution?.executableNow ? 'وافق ونفّذ' : 'وافق', danger: !!d.execution?.executableNow }))) return;
    try { const x = await api.post(`/api/operator/decisions/${d.id}/approve`, {}); toast(x.message || (x.executed ? 'اتنفّذ' : 'اتسجّلت الموافقة'), x.executed ? 'success' : 'warning'); } catch (e) { toast(e.message, 'error'); }
    await refreshSystem(); await mountApprovals(); drawChrome(); }); });
  S.work.querySelectorAll('[data-reject]').forEach((b) => { b.onclick = () => spin(b, async () => {
    if (!(await confirmModal({ title: 'رفض القرار', message: 'القرار هيتقفل ومش هيتنفذ.', confirmLabel: 'ارفض' }))) return;
    try { await api.post(`/api/operator/decisions/${b.dataset.reject}/reject`, {}); toast('اترفض'); } catch (e) { toast(e.message, 'error'); }
    await refreshSystem(); await mountApprovals(); drawChrome(); }); });
}
