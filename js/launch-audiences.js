// «الجمهور والاستهداف» in the launch wizard: Custom audiences, Remarketing, Lookalike and «مساعد الجمهور الذكي».
// It only fills launchState.targeting.audiences (real Meta audience ids). Creating an audience always shows the exact setup first and needs a click on «تأكيد».
import { api } from './api-client.js';
import * as UI from './ui-common.js';
import { lucide } from './launch-icons.js';

const E = (s) => UI.escapeHtml(String(s ?? ''));
const BASE = '/api/ai-media-buyer/launch/audiences';
export const AUDIENCE_MODES = ['CUSTOM_AUDIENCE', 'REMARKETING', 'LOOKALIKE'];
export const isAudienceMode = (m) => AUDIENCE_MODES.includes(m);
const MODE_AR = { CUSTOM_AUDIENCE: 'جمهور مخصص', REMARKETING: 'Remarketing', LOOKALIKE: 'Lookalike' };
const EVENT_AR = { ViewContent: 'شافوا المنتج (ViewContent)', AddToCart: 'أضافوا للسلة (AddToCart)', InitiateCheckout: 'بدأوا الشراء (InitiateCheckout)', Purchase: 'اشتروا (Purchase)' };
const TYPE_AR = { WEBSITE: 'زوار موقع', LOOKALIKE: 'Lookalike', CUSTOM: 'قايمة عملاء', ENGAGEMENT: 'تفاعل', VIDEO: 'فيديو' };

let S = null; // the launch state of the wizard
let rerender = () => {};
let save = () => {};
let U = fresh('');
function fresh(key) { return { key, list: null, listState: 'idle', listError: null, q: '', showNew: false, form: { event: 'ViewContent', days: 30, scope: 'PRODUCT', name: '' }, rm: { event: 'AddToCart', days: 14, excludePurchasers: true }, lal: { sourceId: '', ratio: 1, name: '' }, url: '', identity: null, check: null, review: null, busy: false, msg: null, advisor: null, advState: 'idle', advError: null, advOpen: false, dismissed: {}, details: {} }; }

export function selectionOf(t) {
  if (!t.audiences) t.audiences = { include: [], exclude: [], suggest: false, owner: S ? `${S.adAccountId || ''}|${S.productId || ''}` : '' };
  return t.audiences;
}
/** The selections belong to one ad account and one product; anything else starts clean. Nothing is added to the targeting until the feature is used. */
function sync() {
  const key = `${S.adAccountId || ''}|${S.productId || ''}`;
  if (U.key !== key) U = fresh(key);
  if (U.pixel !== S.pixelId) { U.pixel = S.pixelId; U.advisor = null; U.advState = 'idle'; U.review = null; } // another pixel = another analysis
  const a = S.targeting.audiences;
  if (a && a.owner !== key) { a.include = []; a.exclude = []; a.owner = key; }
}

export function audienceError(state) {
  const t = state.targeting;
  if (!isAudienceMode(t.mode)) return null;
  const a = t.audiences || { include: [], exclude: [] };
  if (t.mode === 'CUSTOM_AUDIENCE' && !a.include.length && !a.exclude.length) return 'اختار جمهور واحد على الأقل (إضافة أو استبعاد)، أو ارجع Broad.';
  if (t.mode !== 'CUSTOM_AUDIENCE' && !a.include.length) return t.mode === 'LOOKALIKE' ? 'اختار أو اعمل Lookalike الأول.' : 'جهّز جمهور الـ Remarketing الأول.';
  return null;
}

export function reviewText(state) {
  const t = state.targeting; const a = t.audiences || { include: [], exclude: [] };
  return {
    mode: MODE_AR[t.mode],
    include: a.include.map((x) => E(x.name)).join(' · ') || '—',
    exclude: a.exclude.map((x) => E(x.name)).join(' · ') || '—',
    kind: a.suggest ? 'Advantage+ (الجمهور اقتراح — Meta ممكن توسّع)' : 'Original (الجمهور ده بالظبط)',
  };
}

export function modeRowHtml(t) {
  const item = (v, title, sub) => `<label class="lp-mode ${t.mode === v ? 'sel' : ''}"><span><b>${title}</b><small>${sub}</small></span><input type="radio" name="ambLaunchTargetingMode" value="${v}" ${t.mode === v ? 'checked' : ''} /></label>`;
  return `<div class="lp-modes la-modes">${item('CUSTOM_AUDIENCE', 'جمهور مخصص', 'Custom Audiences')}${item('REMARKETING', 'Remarketing', 'إعادة استهداف الزوار')}${item('LOOKALIKE', 'Lookalike', 'شبه عملاءك')}</div>`;
}
export const boxHtml = () => '<div id="laBox" class="la-box"></div>';

/** Called after the wizard painted step 5. */
export function mountAudiences(state, hooks) {
  S = state; rerender = hooks.rerender; save = hooks.save;
  const box = document.getElementById('laBox');
  if (!box || !S) return;
  sync();
  paint();
  if (!S.adAccountId) return;
  if (isAudienceMode(S.targeting.mode) && U.listState === 'idle') loadList();
  if (isAudienceMode(S.targeting.mode) && S.productId && !U.identity) loadIdentity();
  if (U.advState === 'idle' && S.productId && S.pixelId) runAdvisor();
}

async function loadList(force) {
  U.listState = 'loading'; paint();
  const mine = U;
  try { const r = await api.get(BASE, { adAccountId: S.adAccountId, ...(force ? { force: 1 } : {}) }); mine.list = r.audiences; mine.listState = 'ready'; }
  catch (e) { mine.listState = 'error'; mine.listError = e.message; }
  if (mine === U) paint();
}
async function loadIdentity() {
  const mine = U; mine.identity = { loading: true };
  try { mine.identity = await api.get(`${BASE}/product`, { productId: S.productId }); if (!mine.url) mine.url = mine.identity.urls?.[0] || S.campaigns?.find((c) => c.websiteUrl)?.websiteUrl || ''; }
  catch (e) { mine.identity = { error: e.message }; }
  if (mine === U) paint();
}
async function runAdvisor() {
  const mine = U; mine.advState = 'loading'; paint();
  const a = S.targeting.audiences || { include: [], exclude: [] };
  const pixel = S.pixelId;
  try {
    mine.advisor = await api.post(`${BASE}/advisor`, { adAccountId: S.adAccountId, productId: S.productId, pixelId: S.pixelId, url: mine.url || undefined, selection: { mode: S.targeting.mode, include: a.include, exclude: a.exclude }, budgetDaily: S.budgetMode === 'CBO' ? Number(S.cboDailyBudget) || null : null });
    mine.advState = 'ready';
  } catch (e) { mine.advState = 'error'; mine.advError = e.message; }
  if (mine === U && pixel === U.pixel) paint(); else if (mine === U) { U.advisor = null; U.advState = 'idle'; if (document.getElementById('laBox')) runAdvisor(); }
}

// ---------------------------------------------------------------- painting
const size = (a) => (a.populating ? 'Meta لسه بتملاه' : a.sizeLow ? `~${Number(a.sizeLow).toLocaleString('en-US')}${a.sizeHigh && Number(a.sizeHigh) !== Number(a.sizeLow) ? `–${Number(a.sizeHigh).toLocaleString('en-US')}` : ''}` : 'الحجم غير متاح');
const opt = (v, label, cur) => `<option value="${E(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${E(label)}</option>`;
const btn = (act, label, cls = 'secondary', extra = '') => `<button type="button" class="amb-btn ${cls} la-btn" data-la="${act}" ${extra}>${label}</button>`;

function chips(kind, list) {
  if (!list.length) return '';
  return `<div class="la-picked"><b>${kind === 'include' ? 'المستهدفين' : 'المستبعدين'}:</b>${list.map((x) => `<button type="button" class="lp-chip ${kind === 'exclude' ? 'la-ex' : ''}" data-la="drop" data-kind="${kind}" data-id="${E(x.id)}" title="إزالة">${E(x.name)} ${lucide('x', 12)}</button>`).join('')}</div>`;
}

function advisorHtml() {
  if (!S.productId || !S.pixelId) return `<div class="la-adv"><div class="la-adv-h">${lucide('sparkles', 16)}<b>مساعد الجمهور الذكي</b><small>${!S.productId ? 'اختار المنتج علشان يحلل' : 'اختار الـ Pixel علشان يحلل'}</small></div></div>`;
  const recs = (U.advisor?.recommendations || []).filter((r) => !U.dismissed[r.id]);
  const summary = U.advState === 'loading' ? 'بيحلل البيانات…' : U.advState === 'error' ? 'التحليل مش متاح' : recs.length ? recs[0].title : 'مفيش توصيات دلوقتي';
  let body = '';
  if (U.advOpen) {
    if (U.advState === 'error') body = `<div class="lp-note warn">${E(U.advError)} ${btn('advise', 'حاول تاني')}</div>`;
    else if (U.advState === 'ready') {
      body = recs.map((r) => `<article class="la-rec la-${E(r.type)}"><h4>${E(r.title)}<span>الثقة: ${E(r.confidence)}</span></h4>
        ${U.details[r.id] ? `<dl><dt>ليه</dt><dd>${E(r.why)}</dd>${r.data.length ? `<dt>البيانات</dt><dd>${r.data.map(E).join('<br>')}</dd>` : ''}${r.limits ? `<dt>حدود التوصية</dt><dd>${E(r.limits)}</dd>` : ''}<dt>الخطوة الجاية</dt><dd>${E(r.next || '—')}</dd></dl>` : ''}
        <div class="la-acts">${r.action ? btn('prepare', 'تجهيز الجمهور', '', `data-id="${E(r.id)}"`) : ''}${btn('details', U.details[r.id] ? 'إخفاء التفاصيل' : 'عرض التفاصيل', 'secondary', `data-id="${E(r.id)}"`)}${btn('dismiss', 'تجاهل', 'secondary', `data-id="${E(r.id)}"`)}</div></article>`).join('') || '<div class="lp-note">مفيش توصيات دلوقتي.</div>';
      const p = U.advisor.performance?.last30;
      body += `<div class="la-facts">أوردرات 30 يوم: <b>${U.advisor.orders30}</b>${p ? ` · CPA <b>${p.cpa ?? '—'}</b> · CTR <b>${p.ctr ?? '—'}%</b> · CPM <b>${p.cpm ?? '—'}</b> · CR <b>${p.cr ?? '—'}%</b> (الحساب ده)` : ' · مفيش أرقام حملات للمنتج على الحساب ده'}${(U.advisor.notes || []).length ? `<br>${U.advisor.notes.map(E).join(' · ')}` : ''}</div>${btn('advise', 'إعادة التحليل')}`;
    }
  }
  return `<div class="la-adv"><button type="button" class="la-adv-h" data-la="advToggle">${lucide('sparkles', 16)}<b>مساعد الجمهور الذكي</b><small>${E(summary)}${recs.length > 1 ? ` · +${recs.length - 1}` : ''}</small><i>${U.advOpen ? '▲' : '▼'}</i></button>${body}</div>`;
}

function listHtml() {
  if (U.listState === 'loading') return '<div class="lp-note">بيجيب الجماهير من Meta…</div>';
  if (U.listState === 'error') return `<div class="lp-note warn">${E(U.listError)} ${btn('reload', 'حاول تاني')}</div>`;
  const all = U.list || [];
  const q = U.q.trim().toLowerCase();
  const rows = all.filter((a) => !q || a.name.toLowerCase().includes(q)).slice(0, 40);
  if (!all.length) return '<div class="lp-empty">مفيش أي Custom Audience على الحساب ده لسه.</div>';
  return `<div class="la-list">${rows.map((a) => `<div class="la-row"><div><b>${E(a.name)}</b><small>${E(TYPE_AR[a.subtype] || a.subtype || '')} · ${size(a)}${a.ready ? '' : ` · ${E(a.statusText || 'لسه مش جاهز')}`}</small></div>${btn('inc', 'استهدف', 'secondary', `data-id="${E(a.id)}"`)}${btn('exc', 'استبعد', 'secondary', `data-id="${E(a.id)}"`)}</div>`).join('')}</div>${rows.length < all.length ? `<div class="lp-hintline">ظاهر ${rows.length} من ${all.length} — استخدم البحث.</div>` : ''}`;
}

function productUrlHtml() {
  if (!S.productId) return '<div class="lp-note warn">من غير منتج، الجمهور هيبقى لكل المنتجات على الـ Pixel.</div>';
  const id = U.identity;
  return `<div class="lp-field" style="margin-top:8px"><label>رابط صفحة المنتج (للتأكد إن الجمهور للمنتج ده بس)</label><input class="amb-input" data-lai="url" dir="ltr" value="${E(U.url)}" placeholder="https://…/products/…" list="laUrls" />
    <datalist id="laUrls">${(id?.urls || []).map((u) => `<option value="${E(u)}">`).join('')}</datalist></div>`;
}

const audienceCard = (p, title) => {
  if (!p) return '';
  if (p.blocked) return `<div class="lp-note warn"><b>${E(title)}: مينفعش يتعمل باسم المنتج</b><br>${p.reasons.map(E).join('<br>')}</div>`;
  const all = p.scope === 'ALL';
  return `<div class="la-plan ${p.existing ? 'ok' : ''}"><b>${E(title)}</b>
    ${p.existing ? `<div>موجود على Meta بنفس الإعدادات: <b>${E(p.existing.name)}</b> (${size(p.existing)}) — هنستخدمه.</div>` : `<dl><dt>الاسم</dt><dd>${E(p.name)}</dd><dt>الحدث</dt><dd>${E(EVENT_AR[p.event])}</dd><dt>المدة</dt><dd>${p.days} يوم</dd><dt>المنتج</dt><dd>${all ? '<b style="color:#b45309">كل المنتجات على الـ Pixel</b>' : `${E(p.verification?.pageName || p.verification?.productName || '')} <small>(content_ids مطابق للمتجر)</small>`}</dd><dt>الـ Pixel</dt><dd>${E(S.pixelName || S.pixelId)}</dd></dl>`}</div>`;
};

function customHtml() {
  const f = U.form;
  return `<div class="la-sec"><div class="la-head"><b>جماهير الحساب</b>${btn('reload', 'تحديث')}</div>
    <input class="amb-input" data-lai="q" type="search" placeholder="ابحث باسم الجمهور…" value="${E(U.q)}" />
    <div id="laList">${listHtml()}</div></div>
    <div class="la-sec">${btn('toggleNew', `${U.showNew ? '−' : '+'} اعمل جمهور زوار جديد`)}
    ${U.showNew ? `<div class="lp-grid">
        <div class="lp-field" style="margin:0"><label>الحدث</label><select class="amb-input" data-lai="form.event">${Object.entries(EVENT_AR).map(([v, l]) => opt(v, l, f.event)).join('')}</select></div>
        <div class="lp-field" style="margin:0"><label>المدة (يوم، من 1 لـ 180)</label><input class="amb-input" type="number" min="1" max="180" data-lai="form.days" value="${E(f.days)}" /></div>
        <div class="lp-field" style="margin:0"><label>لمين</label><select class="amb-input" data-lai="form.scope">${opt('PRODUCT', 'المنتج ده بس', f.scope)}${opt('ALL', 'كل المنتجات على الـ Pixel', f.scope)}</select></div>
        <div class="lp-field" style="margin:0"><label>اسم الجمهور (اختياري)</label><input class="amb-input" data-lai="form.name" value="${E(f.name)}" placeholder="بيتعمل تلقائي" /></div>
      </div>${f.scope === 'PRODUCT' ? productUrlHtml() : ''}
      <div class="la-acts">${btn('reviewNew', U.busy ? 'بيراجع…' : 'راجع الإعدادات', '', U.busy ? 'disabled' : '')}</div>
      ${U.review?.kind === 'new' ? `${audienceCard(U.review.plan, 'المراجعة')}${U.review.plan.blocked ? '' : `<div class="la-acts">${U.review.plan.existing ? btn('useNew', 'استخدمه', '') : btn('createNew', 'تأكيد وإنشاء على Meta', '', U.busy ? 'disabled' : '')}${btn('cancel', 'إلغاء')}</div>`}` : ''}` : ''}</div>`;
}

function remarketingHtml() {
  const r = U.rm; const v = U.review?.kind === 'rm' ? U.review : null;
  return `<div class="la-sec"><div class="lp-grid">
      <div class="lp-field" style="margin:0"><label>سلوك العميل</label><select class="amb-input" data-lai="rm.event">${['ViewContent', 'AddToCart', 'InitiateCheckout'].map((k) => opt(k, EVENT_AR[k], r.event)).join('')}</select></div>
      <div class="lp-field" style="margin:0"><label>المدة (يوم)</label><input class="amb-input" type="number" min="1" max="180" data-lai="rm.days" value="${E(r.days)}" /></div>
    </div>
    <label class="la-check"><input type="checkbox" data-lai="rm.excludePurchasers" ${r.excludePurchasers ? 'checked' : ''} /> استبعد اللي اشتروا نفس المنتج (آخر 180 يوم)</label>
    ${productUrlHtml()}
    <div class="la-acts">${btn('planRm', U.busy ? 'بيفحص…' : 'افحص وجهّز', '', U.busy || !S.productId ? 'disabled' : '')}</div>
    ${v ? `${audienceCard(v.include, 'يتستهدف')}${v.exclude ? audienceCard(v.exclude, 'يتستبعد') : ''}
      ${v.include.blocked ? '' : `<div class="la-acts">${btn('applyRm', (v.include.existing && (!v.exclude || v.exclude.existing || v.exclude.blocked)) ? 'طبّق على الـ Ad Set' : 'تأكيد: إنشاء الناقص على Meta وتطبيقه', '', U.busy ? 'disabled' : '')}${btn('cancel', 'إلغاء')}</div>`}` : ''}</div>`;
}

function lookalikeHtml() {
  const l = U.lal;
  if (U.listState !== 'ready') return `<div class="la-sec">${listHtml()}</div>`;
  const good = U.list.filter((a) => a.eligibility?.ok);
  const bad = U.list.filter((a) => !a.eligibility?.ok && a.subtype !== 'LOOKALIKE').slice(0, 6);
  const existing = U.list.filter((a) => a.subtype === 'LOOKALIKE');
  return `<div class="la-sec">
    ${good.length ? `<div class="lp-grid">
      <div class="lp-field" style="margin:0"><label>الجمهور المصدر</label><select class="amb-input" data-lai="lal.sourceId">${opt('', 'اختار…', l.sourceId)}${good.map((a) => opt(a.id, `${a.name} (${size(a)})`, l.sourceId)).join('')}</select></div>
      <div class="lp-field" style="margin:0"><label>البلد</label><select class="amb-input" disabled><option>مصر</option></select></div>
      <div class="lp-field" style="margin:0"><label>نسبة التشابه</label><select class="amb-input" data-lai="lal.ratio">${[1, 2, 3, 5, 10].map((n) => opt(n, `${n}%`, l.ratio)).join('')}</select></div>
      <div class="lp-field" style="margin:0"><label>الاسم (اختياري)</label><input class="amb-input" data-lai="lal.name" value="${E(l.name)}" placeholder="بيتعمل تلقائي" /></div>
    </div><div class="la-acts">${btn('reviewLal', 'راجع الإعدادات', '', l.sourceId ? '' : 'disabled')}</div>` : '<div class="lp-note warn">مفيش جمهور مصدر مؤهل لسه (محتاج 100 شخص على الأقل). اعمل جمهور زوار أو مشترين من «جمهور مخصص» واستنى Meta تجهّزه.</div>'}
    ${U.review?.kind === 'lal' ? `<div class="la-plan"><b>المراجعة</b><dl><dt>المصدر</dt><dd>${E(good.find((a) => a.id === l.sourceId)?.name || '')}</dd><dt>البلد</dt><dd>مصر</dd><dt>النسبة</dt><dd>${l.ratio}%</dd></dl></div><div class="la-acts">${btn('createLal', 'تأكيد وإنشاء على Meta', '', U.busy ? 'disabled' : '')}${btn('cancel', 'إلغاء')}</div>` : ''}
    ${existing.length ? `<div class="la-head" style="margin-top:10px"><b>Lookalike موجودة</b></div><div class="la-list">${existing.slice(0, 15).map((a) => `<div class="la-row"><div><b>${E(a.name)}</b><small>${size(a)}${a.ready ? '' : ` · ${E(a.statusText || '')}`}</small></div>${btn('inc', 'استهدف', 'secondary', `data-id="${E(a.id)}"`)}</div>`).join('')}</div>` : ''}
    ${bad.length ? `<details class="la-bad"><summary>جماهير مينفعش تبقى مصدر (${bad.length})</summary>${bad.map((a) => `<div class="lp-hintline">${E(a.name)} — ${E(a.eligibility?.reason || '')}</div>`).join('')}</details>` : ''}</div>`;
}

function panelHtml() {
  const t = S.targeting; const a = selectionOf(t);
  if (!S.adAccountId) return '<div class="lp-note warn">اختار الحساب الإعلاني الأول.</div>';
  return `${chips('include', a.include)}${chips('exclude', a.exclude)}
    ${U.msg ? `<div class="lp-note ${U.msg.ok ? 'ok' : 'warn'}">${E(U.msg.text)}</div>` : ''}
    ${t.mode === 'CUSTOM_AUDIENCE' ? customHtml() : t.mode === 'REMARKETING' ? remarketingHtml() : lookalikeHtml()}
    <div class="la-sec"><div class="lp-field" style="margin:0"><label>طريقة استخدام الجمهور</label><select class="amb-input" data-lai="suggest">${opt('0', 'Original: الجمهور ده بالظبط', a.suggest ? '1' : '0')}${opt('1', 'Advantage+: اقتراح و Meta تقدر توسّع', a.suggest ? '1' : '0')}</select></div>
    <div class="lp-field" style="margin:8px 0 0"><label>المواضع</label><select class="amb-input" data-lai="placementsMode">${opt('AUTOMATIC', 'تلقائي (Advantage+)', t.placementsMode)}${opt('FEED_ONLY', 'الفيد فقط', t.placementsMode)}</select></div>
    ${t.mode === 'LOOKALIKE' && !a.suggest ? '<div class="lp-hintline">في حملات المبيعات Meta ممكن توسّع الـ Lookalike تلقائيًا حتى مع Original — ده مش قيد صارم.</div>' : ''}
    ${a.suggest ? '<div class="lp-hintline">مع Advantage+ الجمهور المستهدف مجرد اقتراح ومش قيد؛ الاستبعاد بيفضل مطبّق.</div>' : `<div class="lp-grid">
      <div class="lp-field" style="margin:0"><label>النوع</label><select class="amb-input" data-lai="genders">${opt('ALL', 'الكل', t.genders)}${opt('MALE', 'رجال', t.genders)}${opt('FEMALE', 'نساء', t.genders)}</select></div>
      <div class="lp-field" style="margin:0"><label>السن</label><div class="la-ages"><input class="amb-input" type="number" min="13" max="65" data-lai="ageMin" value="${E(t.ageMin)}" /><span>—</span><input class="amb-input" type="number" min="13" max="65" data-lai="ageMax" value="${E(t.ageMax)}" /></div></div></div>`}</div>`;
}

function paint() {
  const box = document.getElementById('laBox');
  if (!box) return;
  box.innerHTML = `${advisorHtml()}${isAudienceMode(S.targeting.mode) ? panelHtml() : ''}`;
  box.onclick = onClick; box.onchange = onChange; box.oninput = onInput;
}

// ---------------------------------------------------------------- actions
const byId = (id) => (U.list || []).find((a) => a.id === id);
function pick(kind, a) {
  const sel = selectionOf(S.targeting); const other = kind === 'include' ? 'exclude' : 'include';
  sel[other] = sel[other].filter((x) => x.id !== a.id);
  if (!sel[kind].some((x) => x.id === a.id)) sel[kind].push({ id: a.id, name: a.name });
  save();
}
function setMode(mode) { if (S.targeting.mode !== mode) { S.targeting.mode = mode; save(); rerender(); } }

async function plan(input) {
  return api.post(`${BASE}/plan`, { adAccountId: S.adAccountId, productId: S.productId, pixelId: S.pixelId, url: U.url || undefined, ...input });
}
async function create(input) {
  return api.post(`${BASE}/create`, { adAccountId: S.adAccountId, productId: S.productId, pixelId: S.pixelId, url: U.url || undefined, confirm: true, ...input });
}
async function busy(fn) {
  if (U.busy) return;
  const mine = U; mine.busy = true; mine.msg = null; paint();
  try { await fn(mine); } catch (e) { mine.msg = { ok: false, text: e.message }; }
  mine.busy = false;
  if (mine === U) paint();
}
const need = () => { if (!S.pixelId) { UI.toast('اختار الـ Pixel الأول.', 'error'); return true; } return false; };

function onClick(ev) {
  const el = ev.target.closest('[data-la]'); if (!el) return;
  const act = el.dataset.la, id = el.dataset.id;
  if (act === 'advToggle') { U.advOpen = !U.advOpen; paint(); }
  else if (act === 'advise') runAdvisor();
  else if (act === 'details') { U.details[id] = !U.details[id]; paint(); }
  else if (act === 'dismiss') { U.dismissed[id] = true; paint(); }
  else if (act === 'prepare') prepare(U.advisor.recommendations.find((r) => r.id === id));
  else if (act === 'reload') loadList(true);
  else if (act === 'inc' || act === 'exc') { const a = byId(id); if (a) { pick(act === 'inc' ? 'include' : 'exclude', a); paint(); } }
  else if (act === 'drop') { const sel = selectionOf(S.targeting); sel[el.dataset.kind] = sel[el.dataset.kind].filter((x) => x.id !== id); save(); paint(); }
  else if (act === 'toggleNew') { U.showNew = !U.showNew; U.review = null; if (U.showNew && S.productId && !U.identity) loadIdentity(); paint(); }
  else if (act === 'cancel') { U.review = null; paint(); }
  else if (act === 'reviewNew') { if (!need()) busy(async (m) => { const f = m.form; m.review = { kind: 'new', plan: await plan({ event: f.event, days: Number(f.days), scope: f.scope, name: f.name || undefined }) }; }); }
  else if (act === 'useNew') { pick(U.review.plan.event === 'Purchase' ? 'exclude' : 'include', U.review.plan.existing); U.review = null; paint(); }
  else if (act === 'createNew') busy(async (m) => {
    const p = m.review.plan;
    const r = await create({ event: p.event, days: p.days, scope: p.scope, name: p.name });
    pick(p.event === 'Purchase' ? 'exclude' : 'include', r.audience);
    m.review = null; m.msg = { ok: true, text: r.reused ? `استخدمنا الجمهور الموجود «${r.audience.name}».` : `اتعمل «${r.audience.name}» على Meta (ID ${r.audience.id}). Meta محتاجة وقت علشان تجهّزه.` };
    loadList(true);
  });
  else if (act === 'planRm') { if (!need()) busy(async (m) => {
    const r = m.rm;
    const include = await plan({ event: r.event, days: Number(r.days), scope: 'PRODUCT' });
    const exclude = !include.blocked && r.excludePurchasers ? await plan({ event: 'Purchase', days: 180, scope: 'PRODUCT' }) : null;
    m.review = { kind: 'rm', include, exclude };
  }); }
  else if (act === 'applyRm') busy(async (m) => {
    const done = [];
    for (const [kind, p] of [['include', m.review.include], ['exclude', m.review.exclude]]) {
      if (!p || p.blocked) continue;
      const audience = p.existing || (await create({ event: p.event, days: p.days, scope: 'PRODUCT', name: p.name })).audience;
      pick(kind, audience); done.push(`${kind === 'include' ? 'استهداف' : 'استبعاد'} «${audience.name}»`);
    }
    m.review = null; m.msg = { ok: true, text: `اتطبّق على الـ Ad Set: ${done.join(' + ')}.` };
    loadList(true);
  });
  else if (act === 'reviewLal') { U.review = { kind: 'lal' }; paint(); }
  else if (act === 'createLal') busy(async (m) => {
    const r = await api.post(`${BASE}/lookalike`, { adAccountId: S.adAccountId, sourceId: m.lal.sourceId, ratio: Number(m.lal.ratio), country: 'EG', name: m.lal.name || undefined, confirm: true });
    pick('include', r.audience);
    m.review = null; m.msg = { ok: true, text: r.reused ? `موجود Lookalike بنفس الإعدادات «${r.audience.name}» — استخدمناه.` : `اتعمل «${r.audience.name}» على Meta. بيتجهّز عادةً خلال ساعات.` };
    loadList(true);
  });
}

function onChange(ev) {
  const el = ev.target.closest('[data-lai]'); if (!el) return;
  const key = el.dataset.lai, v = el.type === 'checkbox' ? el.checked : el.value;
  if (key === 'q') return;
  if (key === 'suggest') { selectionOf(S.targeting).suggest = v === '1'; save(); paint(); return; }
  if (key === 'genders' || key === 'placementsMode') { S.targeting[key] = v; save(); return; }
  if (key === 'ageMin' || key === 'ageMax') { S.targeting[key] = Math.min(65, Math.max(13, Number(v) || (key === 'ageMin' ? 18 : 65))); save(); return; }
  if (key === 'url') { U.url = String(v).trim(); U.review = null; paint(); return; }
  const [group, field] = key.split('.');
  U[group][field] = v; U.review = null;
  if (key === 'form.scope' || key === 'lal.sourceId') paint();
}
function onInput(ev) {
  const el = ev.target.closest('[data-lai="q"]'); if (!el) return;
  U.q = el.value; const list = document.getElementById('laList'); if (list) list.innerHTML = listHtml();
}

/** «تجهيز الجمهور»: fills the settings only — nothing is created or published. */
function prepare(rec) {
  const a = rec?.action; if (!a) return;
  if (a.kind === 'broad') return setMode('BROAD');
  if (a.kind === 'remarketing') { Object.assign(U.rm, { event: a.event, days: a.days, excludePurchasers: a.excludePurchasers !== false }); if (!U.identity) loadIdentity(); return setMode('REMARKETING') || paint(); }
  if (a.kind === 'purchasers') { Object.assign(U.form, { event: 'Purchase', days: a.days, scope: 'PRODUCT', name: '' }); U.showNew = true; if (!U.identity) loadIdentity(); return setMode('CUSTOM_AUDIENCE') || paint(); }
  if (a.kind === 'lookalike') { Object.assign(U.lal, { sourceId: a.sourceId, ratio: a.ratio }); return setMode('LOOKALIKE') || paint(); }
  if (a.kind === 'use' || a.kind === 'exclude') { for (const x of a.ids) pick(a.kind === 'exclude' || x.event === 'Purchase' ? 'exclude' : 'include', x); if (!isAudienceMode(S.targeting.mode)) return setMode('CUSTOM_AUDIENCE'); paint(); }
}
