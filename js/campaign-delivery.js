// «تسليم وربحية الحملات» — draws what /api/campaign-delivery returns. A value the server does not have is shown as «—», never as zero.
import { renderSidebar } from './ui-common.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (v, d = 0) => Number(v).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: 0 });
const N = (v, d = 0) => (v === null || v === undefined ? '<span class="dim">—</span>' : `<span class="num">${nf(v, d)}</span>`);
const M = (v, d = 0) => (v === null || v === undefined ? '<span class="dim">—</span>' : `<span class="num">${nf(v, d)}</span> ج`);
const P = (v, d = 1) => (v === null || v === undefined ? '<span class="dim">—</span>' : `<span class="num">${nf(v, d)}%</span>`);

const q = new URLSearchParams(location.search);
const state = { account: q.get('account') || '', preset: q.get('preset') || 'last30', from: q.get('from') || '', to: q.get('to') || '', search: '', filter: 'all', sort: { key: 'spend', dir: -1 }, data: null, accounts: [], history: [] };
let loadSeq = 0;

async function api(path, options) {
  const res = await fetch(`/api/campaign-delivery${path}`, { credentials: 'include', ...options, headers: options?.body ? { 'Content-Type': 'application/json' } : undefined });
  if (res.status === 401) { location.href = 'login.html'; throw new Error('login'); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message || 'حصل خطأ.');
  return body;
}
const periodQuery = () => new URLSearchParams(state.preset === 'custom' ? { preset: 'custom', from: state.from, to: state.to } : { preset: state.preset }).toString();

// ── columns ──────────────────────────────────────────────────────────────────────────────────────
const VERDICT = { SCALE_CANDIDATE: 'good', KEEP: 'good', WATCH: 'warn', REVIEW_STOP: 'bad', NO_DATA: 'none' };
const rate = (c, key, tip) => {
  const v = c.delivery[key];
  if (v !== null && v !== undefined) return P(v);
  if (c.delivery.successOnly && c.delivery.fromShip > 0) return '<span class="dim" title="ملف الشحن فيه شحنات متسلمة بس، فالنسبة هتبان 100% غلط">غير موثوق</span>';
  return c.delivery.fromShip > 0 ? `<span class="dim" title="${esc(tip)}">عينة صغيرة</span>` : '<span class="dim">—</span>';
};
const COLS = [
  { g: 'Meta', k: 'spend', l: 'الصرف', v: (c) => c.meta.spend, r: (c) => M(c.meta.spend) },
  { k: 'purchases', l: 'شراء (Meta)', v: (c) => c.meta.purchases, r: (c) => N(c.meta.purchases) },
  { k: 'costPerPurchase', l: 'تكلفة النتيجة', v: (c) => c.meta.costPerPurchase, r: (c) => M(c.meta.costPerPurchase) },
  { k: 'cpm', l: 'CPM', v: (c) => c.meta.cpm, r: (c) => M(c.meta.cpm) },
  { k: 'ctr', l: 'CTR (رابط)', v: (c) => c.meta.ctr, r: (c) => P(c.meta.ctr, 2) },
  { k: 'linkClicks', l: 'نقرات الرابط', v: (c) => c.meta.linkClicks, r: (c) => N(c.meta.linkClicks) },
  { k: 'lpv', l: 'زيارات الصفحة', v: (c) => c.meta.lpv, r: (c) => N(c.meta.lpv) },
  { k: 'cr', l: 'CR (شراء/زيارة)', v: (c) => c.meta.cr, r: (c) => P(c.meta.cr, 2) },
  { k: 'freq', l: 'التكرار', v: (c) => c.meta.frequency, r: (c) => N(c.meta.frequency, 2) },
  { g: 'الأوردرات الحقيقية', k: 'orders', l: 'أوردرات', v: (c) => c.delivery.recorded, r: (c) => `<b>${N(c.delivery.recorded)}</b>`, sep: true, tip: 'أوردرات Easy Orders اللي عليها كود الحملة بالظبط (مش بالاسم)' },
  { k: 'cpa', l: 'تكلفة الأوردر', v: (c) => c.delivery.cpa, r: (c) => M(c.delivery.cpa) },
  { g: 'الشحن', k: 'confirmed', l: 'مؤكد', v: (c) => c.delivery.confirmed, r: (c) => N(c.delivery.confirmed), sep: true },
  { k: 'shipped', l: 'اتشحن', v: (c) => c.delivery.shipped, r: (c) => N(c.delivery.shipped) },
  { k: 'delivered', l: 'اتسلّم', v: (c) => c.delivery.delivered, r: (c) => (c.delivery.fromShip ? N(c.delivery.delivered) : '<span class="dim">—</span>') },
  { k: 'returned', l: 'مرتجع', v: (c) => c.delivery.returned, r: (c) => (c.delivery.fromShip ? N(c.delivery.returned) : '<span class="dim">—</span>') },
  { k: 'cancelled', l: 'ملغي', v: (c) => c.delivery.cancelled, r: (c) => N(c.delivery.cancelled) },
  { k: 'deliveryRate', l: 'نسبة الاستلام', v: (c) => c.delivery.deliveryRate, r: (c) => rate(c, 'deliveryRate', 'أقل من 5 شحنات خلصت'), tip: 'اتسلّم ÷ (اتسلّم + مرتجع)' },
  { k: 'costPerDelivered', l: 'تكلفة الأوردر المسلّم', v: (c) => c.delivery.costPerDelivered, r: (c) => M(c.delivery.costPerDelivered), tip: 'بتظهر لما نتايج الشحن تغطي 80% من الأوردرات' },
  { g: 'الربح', k: 'net', l: 'صافي الربح', v: (c) => c.profit.net, r: (c) => (c.profit.state === 'ACTUAL' ? `<span class="${c.profit.net >= 0 ? 'pos' : 'neg'}">${M(c.profit.net)}</span>` : `<span class="dim" title="${esc((c.profit.missing || []).join('، '))}">غير مكتمل</span>`), sep: true },
  { g: 'الذكاء', k: 'ai', l: 'تحليل ذكي', v: (c) => ({ SCALE_CANDIDATE: 4, KEEP: 3, WATCH: 2, REVIEW_STOP: 1, NO_DATA: 0 }[c.analysis.verdict]), r: (c) => `<span class="cd-pill ${VERDICT[c.analysis.verdict] || 'none'}">${esc(c.analysis.title)}</span>`, sep: true },
];

function visible() {
  const t = state.search.trim().toLowerCase();
  let list = state.data.campaigns.filter((c) => {
    if (t && !(`${c.name} ${c.id}`.toLowerCase().includes(t))) return false;
    if (state.filter === 'active') return c.status === 'ACTIVE';
    if (state.filter === 'orders') return c.delivery.recorded > 0;
    if (state.filter === 'nodata') return c.delivery.fromShip === 0;
    return true;
  });
  const col = COLS.find((x) => x.k === state.sort.key) || COLS[0];
  list = [...list].sort((a, b) => {
    const x = col.v(a), y = col.v(b);
    if (x === null || x === undefined) return (y === null || y === undefined) ? 0 : 1; // empty values always last
    if (y === null || y === undefined) return -1;
    return (x - y) * state.sort.dir;
  });
  return list;
}

// ── drawing ──────────────────────────────────────────────────────────────────────────────────────
function drawAccounts() {
  $('#accounts').innerHTML = state.accounts.map((a) => `<button type="button" role="tab" data-id="${esc(a.id)}" class="${a.id === state.account ? 'on' : ''}${a.active === false ? ' off' : ''}">${esc(a.name)}</button>`).join('') || '<span class="cd-empty">مفيش حسابات إعلانية متصلة.</span>';
  $('#accounts').querySelectorAll('button').forEach((b) => { b.onclick = () => { state.account = b.dataset.id; drawAccounts(); load(); }; });
}
function importedRange() {
  const w = state.history.filter((h) => h.kind === 'orders' && h.window).map((h) => h.window);
  return w.length ? { from: w.reduce((m, x) => (x.from < m ? x.from : m), '9'), to: w.reduce((m, x) => (x.to > m ? x.to : m), '0') } : null;
}
function drawNotice() {
  const d = state.data, box = $('#notice'), msgs = [];
  const range = importedRange();
  if (!d.data.hasOrders) {
    msgs.push(range
      ? `<b>مفيش أوردرات مستوردة في الفترة دي.</b> الأوردرات اللي استوردتها من <span class="num">${range.from}</span> لـ <span class="num">${range.to}</span> — اختار فترة جواها (مخصص) أو استورد ملف أحدث.`
      : '<b>لسه ما استوردتش أوردرات.</b> اضغط «استيراد» وارفع ملف الأوردرات من Easy Orders (فيه كود الحملة) وملف شركة الشحن.');
  } else {
    const a = d.attribution;
    msgs.push(`كود الحملة موجود على <b>${nf((a.coverage || 0) * 100)}%</b> من أوردرات الفترة (${nf(a.withCampaignId)} من ${nf(a.orders)}). الباقي <b>${nf(a.unknown)}</b> أوردر <b>«مصدر الحملة غير معروف»</b> ومش بيتنسب لأي حملة. أوردرات الحساب ده: <b>${nf(a.inThisAccount)}</b>.`);
    const dv = d.totals.delivery;
    if (dv.recorded >= 5 && !dv.statusLive) msgs.push('أغلب الأوردرات حالتها «معلّق» في ملف Easy Orders (الحالة لقطة وقت التصدير) — عشان كده نسب التأكيد والإلغاء مش بتظهر. صدّر الملف بعد ما الأوردرات تتأكد/تتلغي.');
    if (d.data.successOnly) msgs.push('<b>ملف الشحن اللي مستورد فيه شحنات متسلمة بس</b> (مفيش ولا مرتجع ولا فاشلة) — عشان كده نسبة الاستلام مش بتظهر (كانت هتبان 100% غلط). استورد تصدير بوسطة بالمرتجعات والفاشلة كمان.');
    const cov = d.data.shipCoverage;
    if (cov === null || cov < 0.8) msgs.push(`نتايج الشحن متاحة لـ <b>${nf((cov || 0) * 100)}%</b> بس من أوردرات الفترة، فنسب الاستلام وتكلفة الأوردر المسلّم والربح <b>مش بتظهر</b> (بدل ما نخمّن). استورد ملف شحن يغطي الفترة دي.`);
  }
  box.innerHTML = msgs.join('<br>');
  box.className = `cd-notice${d.data.hasOrders ? ' info' : ''}`;
  box.hidden = !msgs.length;
}
function drawKpis() {
  const d = state.data, t = d.totals, dv = t.delivery;
  const all = d.campaigns, actual = all.filter((c) => c.profit.state === 'ACTUAL');
  const profit = actual.length && actual.length === all.filter((c) => c.meta.spend > 0).length ? actual.reduce((s, c) => s + c.profit.net, 0) : null;
  const kp = (l, v, s = '') => `<div class="cd-kpi"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${s || '&nbsp;'}</div></div>`;
  $('#kpis').innerHTML = [
    kp('الصرف', M(t.spend), `${nf(t.campaigns)} حملة`),
    kp('أوردرات حقيقية', N(dv.recorded), `شراء Meta: ${nf(t.purchases)}`),
    kp('تكلفة الأوردر', M(dv.cpa), 'الصرف ÷ الأوردرات الحقيقية'),
    kp('اتسلّم', dv.fromShip ? N(dv.delivered) : '<span class="dim">—</span>', dv.fromShip ? `من ${nf(dv.fromShip)} ليها سجل شحن` : 'مفيش سجل شحن'),
    kp('نسبة الاستلام', dv.deliveryRate !== null ? P(dv.deliveryRate) : '<span class="dim">—</span>', 'اتسلّم ÷ (اتسلّم + مرتجع)'),
    kp('صافي الربح', profit === null ? '<span class="dim">غير مكتمل</span>' : `<span class="${profit >= 0 ? 'pos' : 'neg'}">${M(profit)}</span>`, profit === null ? 'بيانات الربحية غير مكتملة' : ''),
  ].join('');
}
function drawTable() {
  const list = visible();
  if (!state.data.campaigns.length) { $('#table').innerHTML = '<div class="cd-empty">مفيش حملات صرفت أو جابت أوردرات في الفترة دي على الحساب ده.</div>'; $('#foot').textContent = ''; return; }
  const groups = []; COLS.forEach((c) => { if (c.g) groups.push({ g: c.g, n: 1, sep: c.sep }); else groups.at(-1).n += 1; });
  const head1 = `<tr class="grp"><th class="name"></th>${groups.map((g) => `<th colspan="${g.n}" class="${g.sep ? 'gsep' : ''}">${esc(g.g)}</th>`).join('')}</tr>`;
  const head2 = `<tr class="cols"><th class="name" data-k="spend">الحملة</th>${COLS.map((c) => `<th data-k="${c.k}" class="${c.sep ? 'gsep' : ''}" ${c.tip ? `title="${esc(c.tip)}"` : ''}>${esc(c.l)}${state.sort.key === c.k ? `<span class="arrow">${state.sort.dir > 0 ? '▲' : '▼'}</span>` : ''}</th>`).join('')}</tr>`;
  const rows = list.map((c) => `<tr data-id="${esc(c.id)}"><td class="name"><span class="nm" title="${esc(c.name)}">${esc(c.name)}</span><span class="sub">${esc(c.statusAr)} · <span class="num">${esc(c.id)}</span></span></td>${COLS.map((x) => `<td class="${x.sep ? 'gsep' : ''}">${x.r(c)}</td>`).join('')}</tr>`).join('');
  const t = state.data.totals, dv = t.delivery;
  const foot = `<tr><td class="name">الإجمالي (${nf(list.length)} حملة معروضة)</td>${COLS.map((x) => {
    const sum = (f) => list.reduce((s, c) => s + (f(c) || 0), 0);
    const map = { spend: M(sum((c) => c.meta.spend)), purchases: N(sum((c) => c.meta.purchases)), orders: N(sum((c) => c.delivery.recorded)), confirmed: N(sum((c) => c.delivery.confirmed)), shipped: N(sum((c) => c.delivery.shipped)), delivered: dv.fromShip ? N(sum((c) => c.delivery.delivered)) : '—', returned: dv.fromShip ? N(sum((c) => c.delivery.returned)) : '—', cancelled: N(sum((c) => c.delivery.cancelled)), linkClicks: N(sum((c) => c.meta.linkClicks)), lpv: N(sum((c) => c.meta.lpv)) };
    return `<td class="${x.sep ? 'gsep' : ''}">${map[x.k] ?? ''}</td>`;
  }).join('')}</tr>`;
  $('#table').innerHTML = `<table class="cd-table"><thead>${head1}${head2}</thead><tbody>${rows || `<tr><td colspan="${COLS.length + 1}" class="cd-empty">مفيش حملات بالتصفية دي.</td></tr>`}</tbody><tfoot>${foot}</tfoot></table>`;
  $('#table').querySelectorAll('thead tr.cols th').forEach((th) => { th.onclick = () => { const k = th.dataset.k; state.sort = { key: k, dir: state.sort.key === k ? -state.sort.dir : -1 }; drawTable(); }; });
  $('#table').querySelectorAll('tbody tr[data-id]').forEach((tr) => { tr.onclick = () => openCampaign(tr.dataset.id); });
  $('#foot').textContent = `الفترة ${state.data.window.from} ← ${state.data.window.to}. الأوردرات بتتحسب بتاريخ إنشاء الأوردر (توقيت القاهرة) وبتتنسب للحملة بكود الحملة فقط.`;
}

async function load() {
  if (!state.account) return;
  const seq = ++loadSeq;
  $('#table').innerHTML = '<div class="cd-skel"></div>'; $('#kpis').innerHTML = ''; $('#notice').hidden = true;
  try {
    const data = await api(`/campaigns?account=${encodeURIComponent(state.account)}&${periodQuery()}`);
    if (seq !== loadSeq) return;
    state.data = data;
    drawNotice(); drawKpis(); drawTable();
  } catch (err) {
    if (seq !== loadSeq) return;
    $('#table').innerHTML = `<div class="cd-empty">${esc(err.message)}</div>`;
  }
}

// ── one campaign ─────────────────────────────────────────────────────────────────────────────────
function closeDrawer() { $('#drawer').hidden = true; }
async function openCampaign(id) {
  const dr = $('#drawer'); dr.hidden = false;
  $('#drawerBody').innerHTML = '<button class="x" type="button" aria-label="إغلاق">×</button><div class="cd-skel"></div>';
  $('#drawerBody .x').onclick = closeDrawer;
  try {
    const r = await api(`/campaign/${encodeURIComponent(id)}?account=${encodeURIComponent(state.account)}&${periodQuery()}`);
    const c = r.campaign, m = c.meta, d = c.delivery, a = r.analysis;
    const maxFun = Math.max(1, ...r.funnel.map((x) => x.value));
    const maxDay = Math.max(1, ...r.days.map((x) => x.orders));
    const prof = c.profit.state === 'ACTUAL'
      ? `<table class="cd-lines"><tr><td>إيراد التسليم</td><td>${M(c.profit.revenue)}</td></tr>${c.profit.lines.map((l) => `<tr><td>− ${esc(l.label)}</td><td>${M(l.value)}</td></tr>`).join('')}<tr><td><b>صافي الربح</b></td><td><b class="${c.profit.net >= 0 ? 'pos' : 'neg'}">${M(c.profit.net)}</b>${c.profit.margin !== null ? ` (${P(c.profit.margin)})` : ''}</td></tr></table>`
      : `<div class="cd-notice"><b>بيانات الربحية غير مكتملة.</b> ناقص: ${esc((c.profit.missing || []).join('، '))}</div>`;
    $('#drawerBody').innerHTML = `
      <button class="x" type="button" aria-label="إغلاق">×</button>
      <h2>${esc(c.name)}</h2>
      <div class="cd-help"><span class="num">${esc(c.id)}</span> · ${esc(c.statusAr)} · ${esc(r.window.from)} ← ${esc(r.window.to)}</div>
      <div class="cd-ai"><div class="t"><span>🧠 تحليل ذكي للحملة — ${esc(a.title)}</span><span class="cd-pill ${VERDICT[a.verdict] || 'none'}">ثقة ${esc(a.confidence)}</span></div>
        ${a.evidence.length ? `<h4>الدليل (من الأرقام الحقيقية)</h4><ul>${a.evidence.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
        <h4>اللي أقترحه</h4><ul>${a.plan.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>
        ${a.missing.length ? `<h4>ناقص عشان التحليل يكمل</h4><ul class="miss">${a.missing.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
        <div class="note">${esc(a.note || '')}</div></div>
      <h4>أرقام Meta</h4>
      <div class="cd-grid">
        <div><div class="l">الصرف</div><div class="v">${M(m.spend)}</div></div><div><div class="l">شراء (Meta)</div><div class="v">${N(m.purchases)}</div></div><div><div class="l">تكلفة النتيجة</div><div class="v">${M(m.costPerPurchase)}</div></div>
        <div><div class="l">CPM</div><div class="v">${M(m.cpm)}</div></div><div><div class="l">CTR (رابط)</div><div class="v">${P(m.ctr, 2)}</div></div><div><div class="l">CPC (رابط)</div><div class="v">${M(m.cpc, 1)}</div></div>
        <div><div class="l">نقرات الرابط</div><div class="v">${N(m.linkClicks)}</div></div><div><div class="l">زيارات الصفحة</div><div class="v">${N(m.lpv)}</div></div><div><div class="l">التكرار</div><div class="v">${N(m.frequency, 2)}</div></div>
      </div>
      <h4>الأوردرات الحقيقية ← الشحن</h4>
      <div class="cd-fun">${r.funnel.map((f) => `<div class="r"><span>${esc(f.label)}</span><span class="bar"><i style="width:${Math.round((f.value / maxFun) * 100)}%"></i></span><b>${N(f.value)}</b></div>`).join('')}</div>
      <div class="cd-grid" style="margin-top:8px">
        <div><div class="l">تكلفة الأوردر</div><div class="v">${M(d.cpa)}</div></div>
        <div><div class="l" title="اتسلّم ÷ (اتسلّم + مرتجع)">نسبة الاستلام</div><div class="v">${d.deliveryRate !== null ? P(d.deliveryRate) : '<span class="dim">' + (d.fromShip ? 'عينة صغيرة' : '—') + '</span>'}</div></div>
        <div><div class="l">تكلفة الأوردر المسلّم</div><div class="v">${M(d.costPerDelivered)}</div></div>
        <div><div class="l">نسبة الإلغاء</div><div class="v">${P(d.cancelRate)}</div></div>
        <div><div class="l">نسبة التأكيد</div><div class="v">${P(d.confirmationRate)}</div></div>
        <div><div class="l">تغطية الشحن</div><div class="v">${P(d.coverage === null ? null : d.coverage * 100, 0)}</div></div>
      </div>
      <div class="cd-help">النسب بتتحسب على أوردرات ليها سجل شحن بس. المعلّق (${nf(d.pending)}) بيتعدّ لوحده ومش بيتحسب نجاح ولا فشل. «مؤكد» حسب حالة Easy Orders وسجل الشحن.</div>
      <h4>الأوردرات يوم بيوم</h4>
      <div class="cd-days" title="أوردرات حقيقية">${r.days.map((x) => `<i style="height:${Math.max(2, Math.round((x.orders / maxDay) * 100))}%" title="${esc(x.date)}: ${x.orders} أوردر · صرف ${nf(x.spend)}"></i>`).join('')}</div>
      <h4>الربحية</h4>${prof}
      <h4>أسباب المرتجع / الفشل (من شركة الشحن بس)</h4>
      ${r.reasons.total ? `<table class="cd-lines">${r.reasons.rows.map((x) => `<tr><td>${esc(x.reason)}</td><td>${N(x.count)} (${P(x.share, 0)})</td></tr>`).join('')}</table>` : '<div class="cd-help">مفيش مرتجعات أو محاولات فاشلة مسجلة للحملة دي.</div>'}`;
    $('#drawerBody .x').onclick = closeDrawer;
  } catch (err) {
    $('#drawerBody').innerHTML = `<button class="x" type="button" aria-label="إغلاق">×</button><div class="cd-empty">${esc(err.message)}</div>`;
    $('#drawerBody .x').onclick = closeDrawer;
  }
}

// ── import ───────────────────────────────────────────────────────────────────────────────────────
const KIND_AR = { orders: 'ملف أوردرات Easy Orders (فيه كود الحملة)', shipments: 'ملف شحن (بوسطة وغيره)' };
let pending = null; // { fileBase64, name, kind, mapping }
function openImport() { $('#modal').hidden = false; drawImportStart(); }
function closeImport() { $('#modal').hidden = true; pending = null; }
async function drawImportStart(msg = '') {
  try { state.history = (await api('/history')).history; } catch { /* the form still works */ }
  $('#modalBody').innerHTML = `
    <p class="cd-help">ارفع ملف Excel أو CSV. بيعرف نوعه والأعمدة لوحده (عربي أو إنجليزي) وبتراجعه قبل الحفظ. إعادة رفع نفس الملف مش بتكرر حاجة. <b>أرقام التليفونات بتتحوّل لبصمة مشفرة بس عشان نربط الأوردر بشحنته — مش بتتخزن.</b></p>
    ${msg ? `<div class="cd-notice info">${msg}</div>` : ''}
    <label class="cd-drop" id="drop">اسحب الملف هنا أو اضغط للاختيار<input type="file" id="file" accept=".xlsx,.csv,.txt" hidden /></label>
    <div id="importStep"></div>
    <h4>سجل الاستيراد</h4>${historyHtml()}`;
  const drop = $('#drop'), file = $('#file');
  file.onchange = () => file.files[0] && pick(file.files[0]);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) pick(e.dataTransfer.files[0]); };
}
function historyHtml() {
  if (!state.history.length) return '<div class="cd-help">لسه مفيش استيراد.</div>';
  const rows = state.history.slice(0, 12).map((h) => `<tr><td>${esc(String(h.at).slice(0, 16).replace('T', ' '))}</td><td>${h.kind === 'orders' ? 'أوردرات' : 'شحن'}</td><td title="${esc(h.name)}">${esc(String(h.name || '').slice(0, 26))}</td><td>${nf(h.rows)}</td><td>+${nf(h.inserted)}</td><td>~${nf(h.updated)}</td><td>=${nf(h.unchanged)}</td><td>${nf(h.invalid)}</td><td>${h.window ? `${esc(h.window.from)} ← ${esc(h.window.to)}` : ''}</td></tr>`).join('');
  return `<table class="cd-hist"><thead><tr><th>الوقت</th><th>النوع</th><th>الملف</th><th>صفوف</th><th>جديد</th><th>اتحدّث</th><th>زي ما هو</th><th>غلط</th><th>الفترة</th></tr></thead><tbody>${rows}</tbody></table>`;
}
async function pick(file) {
  const step = $('#importStep');
  step.innerHTML = '<div class="cd-skel" style="height:90px;margin:10px 0"></div>';
  const fileBase64 = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1] || ''); r.onerror = reject; r.readAsDataURL(file); });
  pending = { fileBase64, name: file.name, kind: undefined, mapping: undefined };
  await preview();
}
async function preview() {
  const step = $('#importStep');
  try {
    const r = await api('/import', { method: 'POST', body: JSON.stringify({ ...pending, dryRun: true }) });
    pending.kind = r.kind; pending.mapping = r.mapping;
    const opts = (cur) => `<option value="-1">— مش موجود —</option>${r.headers.map((h, i) => `<option value="${i}" ${i === cur ? 'selected' : ''}>${esc(h || `عمود ${i + 1}`)}</option>`).join('')}`;
    step.innerHTML = `
      <h4>${esc(pending.name)} — ${nf(r.total)} صف</h4>
      <label class="cd-help">نوع الملف: <select id="kindSel"><option value="orders" ${r.kind === 'orders' ? 'selected' : ''}>${KIND_AR.orders}</option><option value="shipments" ${r.kind === 'shipments' ? 'selected' : ''}>${KIND_AR.shipments}</option></select></label>
      <div class="cd-map">${r.fields.map((f) => `<label>${esc(f.label)}${f.required ? ' *' : ''}<select data-f="${esc(f.key)}">${opts(Number.isInteger(r.mapping[f.key]) ? r.mapping[f.key] : -1)}</select></label>`).join('')}</div>
      ${r.missing.length ? `<div class="cd-notice"><b>ناقص أعمدة لازمة:</b> ${esc(r.missing.join('، '))} — اختارها فوق.</div>` : reportHtml(r)}
      <button type="button" class="cd-btn primary" id="saveImport" ${r.missing.length ? 'disabled' : ''}>حفظ الاستيراد</button>`;
    $('#kindSel').onchange = (e) => { pending.kind = e.target.value; pending.mapping = undefined; preview(); };
    step.querySelectorAll('select[data-f]').forEach((s) => { s.onchange = () => { pending.mapping = { ...pending.mapping, [s.dataset.f]: Number(s.value) }; preview(); }; });
    $('#saveImport').onclick = save;
  } catch (err) { step.innerHTML = `<div class="cd-notice">${esc(err.message)}</div>`; }
}
function reportHtml(r) {
  const x = r.report, row = (l, v) => `<div class="row"><span>${l}</span><b>${nf(v)}</b></div>`;
  if (r.kind === 'orders') return `<div class="cd-rep"><b>معاينة (لسه ما اتحفظش):</b>${row('أوردرات في الملف', x.orders)}${row('جديد', x.inserted)}${row('هيتحدّث (حالة/بيانات اتغيرت)', x.updated)}${row('زي ما هو (مكرر من استيراد سابق)', x.unchanged)}${row('سطور تانية لنفس الأوردر', x.duplicates)}${row('صفوف غلط (من غير رقم أو تاريخ)', x.invalid)}${row('عليها كود حملة رقمي', x.withCampaignId)}${row('من غير كود حملة (مصدر غير معروف)', x.withoutCampaignId)}${x.window ? `<div class="row"><span>الفترة</span><b class="num">${esc(x.window.from)} ← ${esc(x.window.to)}</b></div>` : ''}${x.note ? `<div class="cd-help">${esc(x.note)}</div>` : ''}</div>`;
  return `<div class="cd-rep"><b>معاينة (لسه ما اتحفظش):</b>${row('شحنات في الملف', x.shipments)}${row('جديد', x.inserted)}${row('هيتحدّث (الحالة اتغيرت)', x.updated)}${row('زي ما هو', x.unchanged)}${row('مكرر في الملف', x.duplicates)}${row('اتسلّم', x.delivered)}${row('مرتجع', x.returned)}${row('حالات تانية (في الطريق/ملغي/…)', x.other)}${row('مرتجعات عميل/استبدال متجاهلة', x.ignored)}${row('صفوف غلط', x.invalid)}${x.window ? `<div class="row"><span>الفترة</span><b class="num">${esc(x.window.from)} ← ${esc(x.window.to)}</b></div>` : ''}${x.warning ? `<div class="cd-notice">${esc(x.warning)}</div>` : ''}</div>`;
}
async function save() {
  const btn = $('#saveImport'); btn.disabled = true; btn.textContent = 'بيحفظ…';
  try {
    const r = await api('/import', { method: 'POST', body: JSON.stringify({ ...pending, dryRun: false }) });
    pending = null;
    await drawImportStart(`تم الحفظ ✔ — ${r.kind === 'orders' ? `${nf(r.report.inserted)} أوردر جديد، ${nf(r.report.updated)} اتحدّث` : `${nf(r.report.inserted)} شحنة جديدة، ${nf(r.report.updated)} اتحدّثت`}.`);
    load();
  } catch (err) { btn.disabled = false; btn.textContent = 'حفظ الاستيراد'; $('#importStep').insertAdjacentHTML('afterbegin', `<div class="cd-notice">${esc(err.message)}</div>`); }
}

// ── wiring ───────────────────────────────────────────────────────────────────────────────────────
function syncRange() {
  $('#range').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.p === state.preset));
  $('#custom').hidden = state.preset !== 'custom';
  if (state.from) $('#fromDate').value = state.from; if (state.to) $('#toDate').value = state.to;
}
async function boot() {
  syncRange();
  $('#range').querySelectorAll('button').forEach((b) => { b.onclick = () => { state.preset = b.dataset.p; syncRange(); if (state.preset !== 'custom') load(); }; });
  $('#customGo').onclick = () => { state.from = $('#fromDate').value; state.to = $('#toDate').value; if (state.from && state.to) load(); };
  let t; $('#search').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { state.search = e.target.value; if (state.data) drawTable(); }, 150); };
  $('#filter').onchange = (e) => { state.filter = e.target.value; if (state.data) drawTable(); };
  $('#importBtn').onclick = openImport;
  $('#modalClose').onclick = closeImport;
  $('#modal').addEventListener('click', (e) => { if (e.target === $('#modal')) closeImport(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeDrawer(); closeImport(); } });
  try {
    const [acc, hist] = await Promise.all([api('/accounts'), api('/history').catch(() => ({ history: [] }))]);
    state.accounts = acc.accounts; state.history = hist.history;
    if (!state.account || !state.accounts.some((a) => a.id === state.account)) state.account = (state.accounts.find((a) => a.isPrimary) || state.accounts[0])?.id || '';
    drawAccounts();
    await load();
    if (q.get('open')) openCampaign(q.get('open')); // a link to one campaign
    if (q.get('import') === '1') openImport();
  } catch (err) { $('#table').innerHTML = `<div class="cd-empty">${esc(err.message)}</div>`; }
}
renderSidebar('campaigndelivery').then(() => {}).catch(() => {});
boot();
