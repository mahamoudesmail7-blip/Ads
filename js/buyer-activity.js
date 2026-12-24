// buyer-activity.js — «اللي اتعمل النهارده حسب الميديا باير» (الصفحة الرئيسية، تحت «أفضل 5 منتجات»).
// Simple on purpose: a day slider, then one card per media buyer — his campaigns of the day by NAME («Cup - Test», «Cup - Scale»), the product, the account and the time; and what each gave
// the same day / the next day (orders + cost per order). The campaigns come from the ad accounts' «View history» (Ads Manager) + the system's own records. View over GET /api/ai-media-buyer/buyer-activity.
import { api } from './api-client.js';
import { mountMonth, resetMonthState, ONLY_BUYERS } from './buyer-month.js';
import * as UI from './ui-common.js';

const E = UI.escapeHtml;
let baDay = null; let baGen = 0; let baIdx = 0; let baTimer = null; let baTries = 0;
const MODES = [['day', 'اللي اتعمل'], ['yesterday', 'نتايج شغل امبارح'], ['month', 'الشهر']];
let baMode = 'day'; try { const m = localStorage.getItem('ba.mode'); if (MODES.some(([k]) => k === m)) baMode = m; } catch { /* default */ }
const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const FIRST_MONTH = '2026-08'; // the system's first month: nothing earlier can exist
let baMonth = null; // null = the current month; 'YYYY-MM' = a finished month
const curMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
/** Newest first: the current month, then every earlier one back to the system's first month. */
function monthList() { const out = []; let [y, m] = curMonth().split('-').map(Number); for (;;) { const k = `${y}-${String(m).padStart(2, '0')}`; if (k < FIRST_MONTH) break; out.push(k); m -= 1; if (m === 0) { m = 12; y -= 1; } } return out; }
const monthLabel = (k) => `${MONTHS[Number(k.slice(5, 7)) - 1]}${k.slice(0, 4) === curMonth().slice(0, 4) ? '' : ' ' + k.slice(0, 4)}`;
let baView = 'buyer'; try { const v = localStorage.getItem('ba.view'); if (v === 'product' || v === 'day') baView = v; } catch { /* default */ }
const viewToggle = () => ONLY_BUYERS ? '' : `<div class="ba-views" role="tablist" aria-label="طريقة العرض"><button type="button" role="tab" class="${baView === 'buyer' ? 'on' : ''}" data-view="buyer">🧑‍💼 حسب الميديا باير</button><button type="button" role="tab" class="${baView === 'product' ? 'on' : ''}" data-view="product">📦 حسب المنتج</button><button type="button" role="tab" class="${baView === 'day' ? 'on' : ''}" data-view="day">📅 حسب اليوم</button></div>`;
const monthChips = () => baMode !== 'month' ? '' : `<div class="ba-months" role="tablist" aria-label="الشهور"><button type="button" role="tab" class="ba-all ${baMonth === 'all' ? 'on' : ''}" data-month="all">♾️ الفترة كلها</button>${monthList().map((k, i) => `<button type="button" role="tab" class="${(baMonth || curMonth()) === k ? 'on' : ''}" data-month="${k}">${monthLabel(k)}${i === 0 ? ' <small>(الحالي)</small>' : ''}</button>`).join('')}</div>${viewToggle()}`;
const modeTabs = () => `<div class="ba-modes" role="tablist">${MODES.map(([k, l]) => `<button type="button" role="tab" class="${baMode === k ? 'on' : ''}" data-mode="${k}">${l}</button>`).join('')}</div>${monthChips()}`;
function wireModes(body) {
  body.querySelectorAll('[data-month]').forEach((b) => { b.onclick = () => { baMonth = b.dataset.month === curMonth() ? null : b.dataset.month; resetMonthState(); baIdx = 0; baTries = 0; renderBuyerActivity(false); }; });
  body.querySelectorAll('[data-view]').forEach((b) => { b.onclick = () => { baView = b.dataset.view; try { localStorage.setItem('ba.view', baView); } catch { /* ignore */ } renderBuyerActivity(false); }; });
  body.querySelectorAll('[data-mode]').forEach((b) => { b.onclick = () => { baMode = b.dataset.mode; baIdx = 0; baTries = 0; try { localStorage.setItem('ba.mode', baMode); } catch { /* ignore */ } renderBuyerActivity(false); }; }); }
const num = (n) => UI.fmtNum(Math.round(n));
const DAYS = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];
const wd = (d) => DAYS[new Date(`${d}T12:00:00Z`).getUTCDay()];
const dm = (d) => `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`;
const hhmm = (iso) => { try { return new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)); } catch { return ''; } };
const long = (d) => { try { return new Intl.DateTimeFormat('ar-EG', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`)); } catch { return d; } };
const TYPE = { TEST: ['تيست', 't-test'], SCALE: ['اسكيل', 't-scale'], OTHER: ['كامبين', 't-other'] };

/** «3 أوردر · كوست 187 ج» — or why there is no number yet. */
function res(label, r, pending) {
  const body = pending ? '<i>لسه مجاش</i>' : r ? `<b>${num(r.orders)}</b> أوردر <span>· ${r.cpa != null ? `كوست <em>${num(r.cpa)} ج</em>` : 'كوست —'}</span>` : '<i>مفيش بيانات لسه</i>';
  return `<div class="ba-res ${pending || !r ? 'is-empty' : ''}"><small>${label}</small><div>${body}</div></div>`;
}
/** A campaign made today starts at 12 AM tomorrow, so the creation day has no result: before that the card says so; after it, the FIRST running day and the total since it started. */
function ress(c) {
  const r = c.results; if (!r) return '';
  if (!r.started) return '<div class="ba-ress one"><div class="ba-res is-empty"><small>النتيجة</small><div><i>Scheduled — بيبدأ بكره 12 ص، والنتايج بتظهر بكره</i></div></div></div>';
  const d = r.firstDay.slice(8, 10) + '/' + r.firstDay.slice(5, 7);
  return `<div class="ba-ress ${r.total ? '' : 'one'}">${res(`أول يوم تشغيل (${Number(d.slice(0, 2))}/${Number(d.slice(3))})${r.firstDayIsToday ? ' — لسه شغّال' : ''}`, r.first)}${r.total ? res(`الإجمالي (${r.totalDays} أيام)`, r.total) : ''}</div>`;
}
function campaignRow(c) {
  const [typeLabel, typeCls] = TYPE[c.type] || TYPE.OTHER;
  return `<div class="ba-camp ${typeCls}">
    <div class="ba-line"><span class="ba-type">${typeLabel}</span><b class="ba-name" dir="auto" title="${E(c.name)}">${E(c.name)}</b>${c.results ? (c.results.started ? '<span class="ba-state run">اشتغل</span>' : '<span class="ba-state sched">⏰ Scheduled</span>') : ''}<time>${hhmm(c.at)}</time></div>
    <div class="ba-meta"><span>المنتج: <b>${c.product ? E(c.product) : '—'}</b></span><span>الأكونت: <b>${E(c.accountName)}</b></span><span class="src">${c.source === 'SYSTEM' ? 'من السيستم' : 'من Meta'}</span></div>
    ${ress(c)}
  </div>`;
}
function personCard(p, team) {
  const initial = E([...(p.name || '؟')][0] || '؟');
  const link = !p.linked && p.actor ? `<div class="ba-link"><small>الاسم ده على فيسبوك مش مربوط بميديا باير:</small><select data-actor="${E(p.actor.id || p.actor.name)}"><option value="">— اختار الميديا باير —</option>${team.map((m) => `<option value="${E(m.id)}">${E(m.name)}</option>`).join('')}</select><button type="button" data-link>اربط</button></div>` : '';
  const counts = p.total ? `<span class="ba-n t-test">تيست <b>${p.tests}</b></span><span class="ba-n t-scale">اسكيل <b>${p.scales}</b></span>${p.other ? `<span class="ba-n t-other">أخرى <b>${p.other}</b></span>` : ''}` : '';
  return `<section class="ba-card ${p.idle ? 'is-idle' : ''}">
    <header><span class="ba-av ${p.linked ? '' : 'unk'}">${initial}</span><div><b>${E(p.name)}</b><small>${p.idle ? 'لسه معملش كامبين' : `${p.total} ${p.total === 1 ? 'كامبين' : 'كامبينات'}`}${p.linked ? '' : ' · غير مربوط'}</small></div><div class="ba-counts">${counts}</div></header>
    ${link}
    <div class="ba-list">${p.campaigns.length ? p.campaigns.map(campaignRow).join('') : '<div class="ba-none">مفيش كامبين اتعمل باسمه في اليوم ده.</div>'}</div>
  </section>`;
}

function stripHtml(week) {
  return week.map((w) => `<button type="button" class="ba-day ${w.selected ? 'on' : ''} ${w.campaigns || w.approx ? '' : 'zero'}" data-day="${w.date}"><small>${wd(w.date)}</small><b>${dm(w.date)}</b><em>${w.approx && !w.campaigns ? '…' : w.campaigns ? `${w.campaigns} كامبين` : '—'}</em></button>`).join('');
}
function render(body, d) {
  const shift = (n) => { const x = new Date(`${d.date}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const strip = stripHtml(d.week);
  const warn = d.meta?.reason ? `<div class="ba-warn">⚠️ ${E(d.meta.reason)} — بيظهر اللي اتعمل من السيستم بس.</div>` : (d.meta && !d.meta.ok ? `<div class="ba-warn">⚠️ مقدرتش أقرا «View history» لأكونت: ${E(d.meta.failed.join('، '))} — ممكن يكون فيه كامبينات ناقصة.</div>` : '');
  body.innerHTML = `<section class="ba">
    <div class="ba-head"><div class="ba-title">🧑‍💼 ${d.scope === 'SELF' ? 'شغلك' : 'اللي اتعمل'} ${d.isToday ? 'النهارده' : 'يوم'} <em>${E(long(d.date))}</em></div>
      <div class="ba-nav"><button type="button" class="ba-arrow" data-day="${shift(-1)}" aria-label="اليوم اللي قبله">›</button><button type="button" class="ba-arrow" data-day="${shift(1)}" aria-label="اليوم اللي بعده" ${d.isToday ? 'disabled' : ''}>‹</button></div></div>
    ${modeTabs()}
    <div class="ba-days">${strip}</div>
    <div class="ba-sum"><span><b>${d.totals.campaigns}</b> كامبين</span><span><b>${d.totals.tests}</b> تيست</span><span><b>${d.totals.scales}</b> اسكيل</span>${d.scope === 'SELF' ? '' : `<span><b>${d.totals.people}</b> ميديا باير اشتغل</span>`}</div>
    ${warn}
    <div class="ba-slider"><button type="button" class="ba-sl" data-slide="next" aria-label="اللي بعده">‹</button>
      <div class="ba-track" tabindex="0">${d.people.map((p) => personCard(p, d.team)).join('') || '<div class="ba-none">مفيش ميديا بايرز متسجّلين لسه.</div>'}</div>
      <button type="button" class="ba-sl" data-slide="prev" aria-label="اللي قبله">›</button></div>
    <div class="ba-dots" aria-hidden="true">${d.people.map((_, i) => `<i class="${i === baIdx ? 'on' : ''}"></i>`).join('')}</div>
    <div class="ba-note">${E(d.note)}</div></section>`;
  wireModes(body);
  wire(body, d);
  loadWeek(body, d); // the counts of the other days (a wider read) arrive after the cards are already on screen
}

async function loadWeek(body, d) {
  if (!d.week.some((w) => w.approx)) return;
  const gen = baGen;
  try {
    const w = await api.get('/api/ai-media-buyer/buyer-activity/week', { date: d.date });
    if (gen !== baGen || !w?.week) return;
    const box = body.querySelector('.ba-days'); if (!box) return;
    box.innerHTML = stripHtml(w.week);
    box.querySelectorAll('[data-day]').forEach((b) => { b.onclick = () => { baDay = b.dataset.day; baIdx = 0; renderBuyerActivity(false); }; });
  } catch { /* the chips keep the system-only counts: the cards are the important part */ }
}

function wire(body, d) {
  body.querySelectorAll('[data-day]').forEach((b) => { b.onclick = () => { if (b.disabled) return; baDay = b.dataset.day; baIdx = 0; renderBuyerActivity(false); }; });
  body.querySelectorAll('.ba-link').forEach((box) => { box.querySelector('[data-link]').onclick = async () => {
    const sel = box.querySelector('select'); if (!sel.value) { UI.toast('اختار الميديا باير الأول.', 'error'); return; }
    try { await api.put('/api/ai-media-buyer/buyer-activity/aliases', { actorId: sel.dataset.actor, memberId: sel.value, date: d.date }); UI.toast('اتربط'); renderBuyerActivity(true); } catch (e) { UI.toast(e.message || 'مقدرتش أربطه', 'error'); }
  }; });
  const track = body.querySelector('.ba-track'); if (!track) return;
  const cards = [...track.querySelectorAll('.ba-card')]; const dots = [...body.querySelectorAll('.ba-dots i')];
  const go = (i) => { const c = cards[Math.max(0, Math.min(cards.length - 1, i))]; if (c) c.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' }); }; // works the same in RTL (scrollLeft is negative there, so a numeric scrollTo would land on the wrong card)
  body.querySelectorAll('[data-slide]').forEach((b) => { b.onclick = () => go(baIdx + (b.dataset.slide === 'next' ? 1 : -1)); });
  let tick = null;
  track.addEventListener('scroll', () => { clearTimeout(tick); tick = setTimeout(() => { const mid = track.getBoundingClientRect(); let best = 0, bd = 1e9; cards.forEach((c, i) => { const r = c.getBoundingClientRect(); const dist = Math.abs((r.left + r.right) / 2 - (mid.left + mid.right) / 2); if (dist < bd) { bd = dist; best = i; } }); baIdx = best; dots.forEach((x, i) => x.classList.toggle('on', i === best)); }, 60); });
  track.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') { e.preventDefault(); go(baIdx + 1); } else if (e.key === 'ArrowRight') { e.preventDefault(); go(baIdx - 1); } }); // RTL: «next» is on the left
  dots.forEach((x, i) => { x.style.cursor = 'pointer'; x.onclick = () => go(i); });
  if (baIdx > 0) setTimeout(() => go(baIdx), 0);
}

const money = (n) => (n == null ? '—' : `${num(n)} ج`);
function prodRow(p, mode) {
  const kinds = [p.tests ? `${p.tests} تيست` : '', p.scales ? `${p.scales} اسكيل` : '', p.other ? `${p.other} كامبين` : ''].filter(Boolean).join(' · ');
  const items = mode === 'yesterday' ? `<details class="ba-pcamps"><summary>الكامبينات (${p.items.length})</summary>${p.items.map((c) => { const [tl, tc] = TYPE[c.type] || TYPE.OTHER; return `<div class="ba-pc ${tc}"><span class="ba-type">${tl}</span><b dir="auto" title="${E(c.name)}">${E(c.name)}</b><em>${E(c.accountName)}</em><span class="r">${c.perf ? `<b>${num(c.perf.orders)}</b> أوردر · ${c.perf.cpa != null ? `كوست <i>${num(c.perf.cpa)} ج</i>` : 'كوست —'}` : 'لسه مفيش بيانات'}</span></div>`; }).join('')}</details>` : '';
  return `<div class="ba-prow"><div class="n"><b dir="auto">${E(p.name)}</b><small>${E(kinds)}</small></div><div class="v"><small>أوردر</small><b>${p.orders == null ? '—' : num(p.orders)}</b></div><div class="v"><small>صرف</small><b>${p.spendKnown ? money(p.spend) : '—'}</b></div><div class="v"><small>كوست</small><b class="cp">${p.cpa != null ? money(p.cpa) : '—'}</b></div>${items}</div>`;
}
function reportCard(p, mode) {
  const initial = E([...(p.name || '؟')][0] || '؟'); const t = p.totals;
  const head = p.idle ? 'ملوش كامبينات في الفترة دي' : `${t.campaigns} ${t.campaigns === 1 ? 'كامبين' : 'كامبينات'} · ${t.tests} تيست · ${t.scales} اسكيل`;
  return `<section class="ba-card ${p.idle ? 'is-idle' : ''}"><header><span class="ba-av ${p.linked ? '' : 'unk'}">${initial}</span><div><b>${E(p.name)}</b><small>${head}${p.linked ? '' : ' · غير مربوط'}</small></div></header>
    ${p.idle ? '' : `<div class="ba-tot"><span><b>${t.orders == null ? '—' : num(t.orders)}</b> أوردر</span><span><b>${money(t.spend)}</b> صرف</span><span>كوست <b class="cp">${t.cpa != null ? money(t.cpa) : '—'}</b></span></div>`}
    <div class="ba-list">${p.idle ? '<div class="ba-none">مفيش كامبين اتعمل باسمه.</div>' : p.products.map((r) => prodRow(r, mode)).join('')}</div></section>`;
}
/** One line per media buyer (most orders first) — the quick comparison above the detailed cards: campaigns, orders, spend, cost per order. Same numbers as the cards, just side by side. */
function compareTable(r) {
  const rows = r.people.filter((p) => !p.idle).sort((a, b) => ((b.totals.orders ?? -1) - (a.totals.orders ?? -1)) || ((b.totals.spend ?? 0) - (a.totals.spend ?? 0)));
  if (rows.length < 2) return '';
  return `<div class="ba-cmp" role="table" aria-label="مقارنة الميديا بايرز"><div class="ba-cmp-h" role="row"><span>الميديا باير</span><span>كامبين</span><span>أوردر</span><span>صرف</span><span>كوست</span></div>${rows.map((p) => `<div class="ba-cmp-r" role="row"><b>${E(p.name)}</b><span>${p.totals.campaigns}</span><span>${p.totals.orders == null ? '—' : num(p.totals.orders)}</span><span>${money(p.totals.spend)}</span><span class="cp">${p.totals.cpa != null ? money(p.totals.cpa) : '—'}</span></div>`).join('')}</div>`;
}
/** Pure: the report turned around — one row per PRODUCT with its total and every media buyer who ran it (most orders first). Same numbers as the buyers' cards, just grouped the other way. */
export function productRows(r) {
  const by = new Map();
  for (const p of r.people) for (const x of p.products) {
    const row = by.get(x.key) || { key: x.key, name: x.name, campaigns: 0, orders: 0, spend: 0, withData: 0, buyers: [] };
    row.campaigns += x.campaigns; if (x.spendKnown) { row.orders += x.orders || 0; row.spend += x.spend || 0; row.withData += 1; }
    row.buyers.push({ name: p.name, linked: p.linked, campaigns: x.campaigns, tests: x.tests, scales: x.scales, orders: x.spendKnown ? (x.orders || 0) : null, spend: x.spendKnown ? x.spend : null, cpa: x.cpa });
    by.set(x.key, row);
  }
  return [...by.values()].map((p) => ({ ...p, orders: p.withData ? p.orders : null, spend: p.withData ? Math.round(p.spend * 100) / 100 : null, cpa: p.withData && p.orders > 0 ? Math.round((p.spend / p.orders) * 100) / 100 : null, buyers: p.buyers.sort((a, b) => ((b.orders ?? -1) - (a.orders ?? -1)) || ((b.spend ?? 0) - (a.spend ?? 0))) }))
    .sort((a, b) => ((b.orders ?? -1) - (a.orders ?? -1)) || ((b.spend ?? 0) - (a.spend ?? 0)) || a.name.localeCompare(b.name, 'ar'));
}
const PROD_PAGE = 40;
let baSearch = ''; let baShown = PROD_PAGE;
function productCard(p) {
  return `<section class="ba-pcard"><header><b dir="auto">${E(p.name)}</b><div class="ba-ptot"><span><b>${p.orders == null ? '—' : num(p.orders)}</b> أوردر</span><span><b>${money(p.spend)}</b> صرف</span><span>كوست <b class="cp">${p.cpa != null ? money(p.cpa) : '—'}</b></span></div></header>
    <div class="ba-pbuyers">${p.buyers.map((b, i) => `<div class="ba-pb${i === 0 && p.buyers.length > 1 ? ' top' : ''}"><span class="who">${E(b.name)}${b.linked ? '' : ' <small>(غير مربوط)</small>'}${i === 0 && p.buyers.length > 1 ? ' <small class="lead">الأكتر</small>' : ''}</span><span>${b.campaigns} كامبين <small>(${b.tests} تيست · ${b.scales} اسكيل)</small></span><span><b>${b.orders == null ? '—' : num(b.orders)}</b> أوردر</span><span>${money(b.spend)}</span><span class="cp">${b.cpa != null ? money(b.cpa) : '—'}</span></div>`).join('')}</div></section>`;
}
function productsView(r) {
  const rows = productRows(r); const q = baSearch.trim().toLowerCase(); const hit = q ? rows.filter((p) => p.name.toLowerCase().includes(q) || p.buyers.some((b) => b.name.toLowerCase().includes(q))) : rows;
  const shown = hit.slice(0, baShown);
  return `<div class="ba-psearch"><input type="search" id="baSearch" value="${E(baSearch)}" placeholder="دوّر على منتج أو ميديا باير…" aria-label="بحث في المنتجات" /><span>${hit.length} منتج${q ? ` من ${rows.length}` : ''}</span></div>
    <div class="ba-plist">${shown.map(productCard).join('') || '<div class="ba-none">مفيش منتج بالاسم ده.</div>'}</div>${hit.length > shown.length ? `<button type="button" class="ba-more" data-more>عرض ${Math.min(PROD_PAGE, hit.length - shown.length)} منتج كمان (باقي ${hit.length - shown.length})</button>` : ''}`;
}
function wireProducts(body, r) {
  const inp = body.querySelector('#baSearch'); if (inp) inp.oninput = () => { baSearch = inp.value; baShown = PROD_PAGE; const pos = inp.selectionStart; renderReport(body, r); const n = body.querySelector('#baSearch'); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch { /* ignore */ } } };
  const more = body.querySelector('[data-more]'); if (more) more.onclick = () => { baShown += PROD_PAGE; renderReport(body, r); };
}
function renderReport(body, r) {
  const tm = r.totals; const who = r.scope === 'SELF' ? 'شغلك' : 'شغل امبارح'; const title = r.mode === 'yesterday' ? `${who}${r.scope === 'SELF' ? ' امبارح' : ''} <em>${E(long(r.from))}</em> — إيه اللي عمله النهارده` : r.isAll ? `الفترة كلها <em>من ${MONTHS[Number(r.from.slice(5, 7)) - 1]} ${r.from.slice(0, 4)} لحد النهارده</em>` : `الشهر كله <em>${MONTHS[Number((r.month || r.today.slice(0, 7)).slice(5, 7)) - 1]} ${(r.month || r.today).slice(0, 4)}</em>${r.isPast ? ' — شهر خلصان' : ''}`;
  const warn = r.meta && !r.meta.ok ? `<div class="ba-warn">⚠️ مقدرتش أقرا «View history» لـ: ${E(r.meta.failed.join('، '))} — ممكن يكون فيه كامبينات ناقصة.</div>` : '';
  if (r.mode === 'month') { // the month / whole-period view is the SIMPLE one (buyer-month.js): a slider of buyers or ONE product's page
    body.innerHTML = `<section class="ba"><div class="ba-head"><div class="ba-title">📊 ${title}</div></div>${modeTabs()}${warn}<div id="bmBox" class="bm"></div><div class="ba-note">${r.computedAt ? `آخر تحديث: ${hhmm(r.computedAt)}${r.refreshing ? ' — بيتحدّث دلوقتي في الخلفية…' : ''}` : ''}</div></section>`;
    mountMonth(body.querySelector('#bmBox'), r, baView, { onNeedReport: (key) => { baMonth = key === curMonth() ? null : key; baIdx = 0; baTries = 0; renderBuyerActivity(false); }, onView: (v) => { baView = v; try { localStorage.setItem('ba.view', v); } catch { /* ignore */ } } }); wireModes(body); return;
  }
  body.innerHTML = `<section class="ba"><div class="ba-head"><div class="ba-title">📊 ${title}</div></div>${modeTabs()}
    <div class="ba-sum"><span><b>${tm.campaigns}</b> كامبين</span><span><b>${tm.orders == null ? '—' : num(tm.orders)}</b> أوردر</span><span><b>${money(tm.spend)}</b> صرف</span><span>كوست <b>${tm.cpa != null ? money(tm.cpa) : '—'}</b></span></div>${warn}
    ${r.mode === 'month' && baView === 'product' ? productsView(r) : `${r.mode === 'month' ? compareTable(r) : ''}<div class="ba-slider"><button type="button" class="ba-sl" data-slide="next" aria-label="اللي بعده">‹</button><div class="ba-track" tabindex="0">${r.people.map((p) => reportCard(p, r.mode)).join('') || '<div class="ba-none">مفيش بيانات.</div>'}</div><button type="button" class="ba-sl" data-slide="prev" aria-label="اللي قبله">›</button></div>
    <div class="ba-dots" aria-hidden="true">${r.people.map((_, i) => `<i class="${i === baIdx ? 'on' : ''}"></i>`).join('')}</div>`}<div class="ba-note">${E(r.note)}${r.computedAt ? ` · آخر تحديث: ${hhmm(r.computedAt)}${r.refreshing ? ' — بيتحدّث دلوقتي في الخلفية…' : ''}` : ''}</div></section>`;
  wireModes(body); wireProducts(body, r); wire(body, { date: r.today });
}
async function renderReportMode(body, gen, force) {
  let r;
  try { r = await api.get('/api/ai-media-buyer/buyer-activity/report', { mode: baMode, ...(baMode === 'month' && baMonth ? { month: baMonth } : {}), ...(force ? { force: '1' } : {}) }); }
  catch (e) { if (gen === baGen) { if (e.status === 403) { document.getElementById('buyerActCard')?.setAttribute('hidden', ''); return; } body.innerHTML = `<span class="atd-err">⚠️ تعذّر تحميل النتايج: ${E(e.message || '')}</span>`; } return; }
  if (gen !== baGen || !r) return;
  if (!r.ready) { // a big month is still being read in the background: show the progress and ask again
    body.innerHTML = `<section class="ba">${modeTabs()}<div class="ba-loading">⏳ بجمّع كامبينات ${baMonth === 'all' ? 'الفترة كلها' : baMonth ? monthLabel(baMonth) : 'الشهر'} من Meta (أول مرة بياخد وقت، وبعدها بيتخزّن)… (${r.progress?.done || 0} من ${r.progress?.total || '—'} يوم)</div></section>`; wireModes(body);
    if (baTries++ < (baMonth === 'all' ? 400 : 60)) baTimer = setTimeout(() => renderBuyerActivity(false), 3000); return;
  }
  renderReport(body, r);
  if (r.refreshing && baTries++ < 12) baTimer = setTimeout(() => renderBuyerActivity(false), 20_000); // a kept copy is on screen while a fresh one is being made: ask again in a moment
}

export async function renderBuyerActivity(force) {
  const body = document.getElementById('buyerActBody'); if (!body) return;
  clearTimeout(baTimer); const gen = ++baGen;
  if (!body.querySelector('.ba')) body.innerHTML = '<div class="atd-loading"><div class="atd-skel" style="height:220px"></div></div>';
  if (baMode !== 'day') return renderReportMode(body, gen, force);
  let d;
  try { d = await api.get('/api/ai-media-buyer/buyer-activity', { ...(baDay ? { date: baDay } : {}), force: force ? '1' : '' }); }
  catch (e) { if (gen === baGen) { if (e.status === 403) { document.getElementById('buyerActCard')?.setAttribute('hidden', ''); return; } body.innerHTML = `<span class="atd-err">⚠️ تعذّر تحميل نشاط الميديا بايرز: ${E(e.message || '')}</span>`; } return; }
  if (gen !== baGen || !d) return;
  baDay = d.date; render(body, d);
  if (d.isToday) baTimer = setTimeout(() => renderBuyerActivity(false), 120_000); // today refreshes by itself: a new campaign shows up within a couple of minutes
}
