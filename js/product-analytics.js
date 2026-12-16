// «تحليل المنتجات» (a page of the «المنتجات والمخزون» section) — draws what /api/product-analytics returns. A value the server does not have is shown as «—», never filled in.
import { renderSidebar } from './ui-common.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 0) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: 0 }));
const money = (v, d = 0) => (v === null || v === undefined ? '—' : `<span class="num">${num(v, d)}</span> ج`);
const pct = (v, d = 1) => (v === null || v === undefined ? '—' : `<span class="num">${num(v, d)}%</span>`);
const share = (v) => (v === null || v === undefined ? '—' : pct(v * 100));

const ICONS = {
  home: '<path d="M3 11 12 3l9 8v10h-6v-6H9v6H3Z"/>', megaphone: '<path d="M3 10v4l12 5V5L3 10Zm12-2a4 4 0 0 1 0 8M7 16l1 5h3l-1-4"/>', cube: '<path d="m12 2 9 5v10l-9 5-9-5V7Zm0 10 9-5m-9 5L3 7m9 5v10"/>',
  bars: '<path d="M4 20V11h3v9Zm6 0V4h3v16Zm6 0v-6h3v6Z"/>', truck: '<path d="M2 6h12v10H2Zm12 4h4l3 3v3h-7M6 19a2 2 0 1 0 0-.1M17 19a2 2 0 1 0 0-.1"/>', bolt: '<path d="M13 2 4 14h6l-1 8 9-12h-6Z"/>',
  pie: '<path d="M11 3a9 9 0 1 0 10 10H11Zm4-1v7h7a7 7 0 0 0-7-7Z"/>', gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2"/><circle cx="12" cy="12" r="7"/>',
  bell: '<path d="M6 17V11a6 6 0 0 1 12 0v6l2 2H4Zm4 4h4"/>', cal: '<path d="M4 5h16v16H4Zm0 5h16M8 3v4m8-4v4"/>', down: '<path d="m6 9 6 6 6-6"/>', left: '<path d="m15 5-7 7 7 7"/>', right: '<path d="m9 5 7 7-7 7"/>', menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  trend: '<path d="m3 17 6-6 4 4 8-9m-6 0h6v6"/>', coins: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  cart: '<path d="M3 4h2l2 11h11l2-8H6m3 13a1 1 0 1 0 0-.1M17 20a1 1 0 1 0 0-.1"/>', target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="m12 12 8-8"/>', filter: '<path d="M3 4h18l-7 8v7l-4 2v-9Z"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>', click: '<path d="m9 9 11 4-5 2-2 5ZM6 6 4 4m6 0V2M4 10H2m12-4 2-2"/>', check: '<path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm-4 9 3 3 5-6"/>',
  phone: '<path d="M5 3h4l2 5-3 2a12 12 0 0 0 6 6l2-3 5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 5a2 2 0 0 1 2-2Z"/>', x: '<path d="M6 6l12 12M18 6 6 18"/>', undo: '<path d="M9 5 4 10l5 5M4 10h10a6 6 0 0 1 0 12h-3"/>', rocket: '<path d="M14 4c4-2 6-1 6-1s1 2-1 6l-6 7-5-5Zm-6 7-4 1 3-4h4m2 9-1 4 4-3v-4M5 17l-2 4 4-2"/>',
};
const ic = (name, size = 20) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;

const RANGE_AR = { today: 'اليوم', yesterday: 'أمس', last7: 'آخر 7 أيام', last14: 'آخر 14 يوم', last30: 'آخر 30 يوم' };
const DONUT = ['#8b3dff', '#2f8bff', '#ffae34', '#2ee67f', '#9b9bc4', '#ff5672'];
const METRICS = { orders: ['الطلبات', 0], purchases: ['مشتريات Meta', 0], confirmed: ['المؤكدة', 0], delivered: ['المسلمة', 0], revenue: ['قيمة الطلبات', 0], profit: ['صافي الربح', 0], cpa: ['CPA', 0], roas: ['ROAS', 2] };

const q = new URLSearchParams(location.search);
const state = { product: Number(q.get('product')) || null, preset: q.get('preset') || 'last30', from: q.get('from') || '', to: q.get('to') || '', basis: 'cohort', linked: false, metric: 'orders', data: null, overview: null, sort: ['spend', -1], filter: 'all', search: '' };

async function api(path, options) {
  const res = await fetch(`/api/product-analytics${path}`, { credentials: 'include', ...options, headers: options?.body ? { 'Content-Type': 'application/json' } : undefined });
  if (res.status === 401) { location.href = 'login.html'; throw new Error('login'); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message || 'حصل خطأ.');
  return body;
}
// an image that does not load leaves the coloured square underneath
const thumbImage = (url) => `url(&quot;${esc(String(url).replace(/"/g, '%22'))}&quot;),linear-gradient(135deg,#3a2d8c,#6b46d9)`;
const periodQuery = () => new URLSearchParams(state.preset === 'custom' ? { preset: 'custom', from: state.from, to: state.to } : { preset: state.preset }).toString();
const rangeText = () => (state.preset === 'custom' ? `${state.from} ← ${state.to}` : RANGE_AR[state.preset]);
function remember() {
  const p = new URLSearchParams(periodQuery());
  if (state.product) p.set('product', state.product);
  history.replaceState(null, '', `?${p}`);
}

// ------------------------------------------------------------------ loading
let turn = 0;
async function load() {
  const mine = ++turn;
  remember();
  $('#rangeLabel').textContent = rangeText();
  $('#banner').hidden = true;
  $('#sync').textContent = '';
  $('#view').innerHTML = `<div class="kpis">${'<div class="skeleton" style="height:118px"></div>'.repeat(8)}</div><div class="skeleton" style="height:600px"></div>`;
  try {
    if (!state.product) {
      $('#productLabel').textContent = 'كل المنتجات'; $('#productThumb').innerHTML = ic('cube', 18); $('#productThumb').style.backgroundImage = '';
      let d = await api(`/products?${periodQuery()}`);
      const started = Date.now();
      while (d.pending && mine === turn) { // first calculation: say so instead of leaving empty boxes
        $('#view').innerHTML = `<div class="panel empty" style="height:260px;font-size:16px">بنحسب أرقام كل المنتجات… أول مرة ممكن تاخد دقيقة أو اتنين، وبعدها بتفتح على طول.<br><span>${Math.round((Date.now() - started) / 1000) + 15} ثانية</span></div>`;
        await pause(3000);
        d = await api(`/products?${periodQuery()}`);
      }
      if (mine !== turn) return;
      state.overview = d; drawOverview(); drawAge(d); if (d.refreshing) followRefresh(mine);
    } else {
      const d = await api(`/product/${state.product}?${periodQuery()}&basis=${state.basis}&linked=${state.linked ? 1 : 0}`);
      if (mine !== turn) return;
      state.data = d; drawDetail(); drawSync(d.sync);
    }
  } catch (err) {
    if (mine === turn) $('#view').innerHTML = `<div class="panel empty" style="height:260px">${esc(err.message)}<button class="pbtn" id="retry">حاول تاني</button></div>`;
    $('#retry')?.addEventListener('click', load);
  }
}
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
// the table on screen is the last calculated one while a newer one is being made: swap the rows in when it is ready
async function followRefresh(mine) {
  for (let i = 0; i < 60 && mine === turn; i += 1) {
    await pause(8000);
    if (mine !== turn) return;
    let d; try { d = await api(`/products?${periodQuery()}`); } catch { return; }
    if (mine !== turn || d.pending) return;
    if (!d.refreshing) { state.overview = d; fillOverview(); drawAge(d); return; }
  }
}
function drawAge(d) {
  drawSync(d.sync);
  if (d.refreshing) $('#sync').textContent = `الأرقام المعروضة محسوبة ${when(d.computedAt)} — بنحدّثها دلوقتي… • ${$('#sync').textContent}`;
  else if (d.refreshFailed) $('#sync').textContent = `مقدرناش نحدّث الأرقام، المعروض محسوب ${when(d.computedAt)} • ${$('#sync').textContent}`;
}
const when = (iso) => (iso ? new Intl.DateTimeFormat('ar-EG', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }).format(new Date(iso)) : 'لسه مفيش');
function drawSync(s) {
  $('#sync').textContent = `آخر مزامنة — إعلانات Meta: ${when(s.metaAt)} • أوردرات Easy Orders: ${when(s.ordersAt)} • شيت الشحن: ${s.shipmentsAt ? `${when(s.shipmentsAt)} (${s.shipmentOrders} أوردر)` : 'لسه مترفعش'} • التواريخ بتوقيت القاهرة`;
}

// ------------------------------------------------------------------ product page
function kpiCard(title, icon, tone, k, fmt, extra = '') {
  let change = extra;
  if (!change) {
    if (k.change === null || k.change === undefined) change = '<em class="flat">مفيش فترة للمقارنة</em>';
    else {
      const up = k.change >= 0, good = k.lowerIsBetter ? !up : up;
      change = `<em class="${good ? 'up' : 'down'}">${up ? '↑' : '↓'} <span class="num">${up ? '+' : ''}${num(k.change, 1)}%</span></em>`;
    }
  }
  return `<div class="kpi ${tone}" data-tip="${esc(`${title}\nالمصدر: ${k.source}\nالحساب: ${k.formula}${k.prev !== null && k.prev !== undefined ? `\nالفترة السابقة: ${num(k.prev, 2)}` : ''}`)}"><h4>${esc(title)}<i>${ic(icon, 22)}</i></h4><strong>${fmt}</strong>${change}</div>`;
}

function drawDetail() {
  const d = state.data, k = d.kpis, p = d.profit;
  $('#productLabel').textContent = d.product.name;
  const th = $('#productThumb');
  th.innerHTML = d.product.image ? '' : esc(d.product.name.slice(0, 1));
  th.style.backgroundImage = d.product.image ? `url("${d.product.image.replace(/"/g, '%22')}"), linear-gradient(135deg,#3a2d8c,#6b46d9)` : '';

  const profitExtra = p.state === 'INCOMPLETE' ? '<em class="flat">بيانات ناقصة</em>' : `<em class="${p.net >= 0 ? 'up' : 'down'}">${p.state === 'ESTIMATED' ? 'تقدير • هامش' : 'هامش الربح'} ${pct(p.margin)}</em>`;
  const kpis = [
    kpiCard('إجمالي صرف الإعلانات', 'megaphone', 'violet', k.spend, money(k.spend.value), k.spend.change === null ? '' : `<em class="flat" style="font-size:14px">${k.spend.change >= 0 ? '↑' : '↓'} <span class="num">${k.spend.change >= 0 ? '+' : ''}${num(k.spend.change, 1)}%</span></em>`),
    kpiCard('معدل النقر (CTR)', 'click', 'violet', k.ctr, pct(k.ctr.value, 2)),
    kpiCard('تكلفة الألف ظهور (CPM)', 'layers', 'blue', k.cpm, money(k.cpm.value)),
    kpiCard('متوسط التحويل (CR)', 'filter', 'magenta', k.cr, pct(k.cr.value, 2)),
    kpiCard('تكلفة الطلب (CPA)', 'target', 'blue', k.cpa, money(k.cpa.value)),
    kpiCard('إجمالي الطلبات', 'cart', 'orange', k.orders, `<span class="num">${num(k.orders.value)}</span>`),
    kpiCard('قيمة الطلبات', 'coins', 'violet', k.revenue, money(k.revenue.value)),
    kpiCard('صافي الربح', 'trend', 'green', k.profit, money(p.net), profitExtra),
  ].join('');

  $('#view').innerHTML = `<div class="kpis">${kpis}</div>
  <div class="cols">
    <div class="col">${profitPanel(d)}${aiPanel(d)}</div>
    <div class="col">${chartPanel()}${campaignPanel(d)}</div>
    <div class="col">${funnelPanel(d)}${reasonsPanel(d)}</div>
  </div>`;
  drawBanner(d);
  drawChart();
}

function drawBanner(d) {
  const parts = [];
  if (d.similar?.length) {
    parts.push(`<b>⚠️ فيه اسم منتج شبيه — لو هو نفس المنتج ادمجه عشان الصرف والأوردرات يتحسبوا سوا:</b>`);
    for (const s of d.similar) parts.push(`<span>${esc(s.name)} <small>(${num(s.orders)} أوردر)</small> <button class="pbtn small" data-merge="${s.id}" data-name="${esc(s.name)}">ادمجه</button></span>`);
  }
  if (d.product.merged?.length) parts.push(`<span>مدموج معاه: ${d.product.merged.map((m) => `${esc(m.name)} <button class="pbtn small" data-unmerge="${esc(m.key)}">فك الدمج</button>`).join(' ')}</span>`);
  $('#banner').hidden = !parts.length;
  $('#banner').innerHTML = parts.join('');
}

function funnelPanel(d) {
  const f = d.funnel;
  const stages = [['طلبات جديدة', 'cart', f.recorded], ['تم التأكيد', 'phone', f.confirmed], ['تم الشحن', 'truck', f.shipped], ['تم التسليم', 'check', f.delivered]];
  const bars = stages.map(([label, icon, value], i) => {
    const before = i === 1 ? f.withData : i ? stages[i - 1][2] : null; // the first step is measured on the orders we have news about
    const rate = i && value !== null && before > 0 ? share(value / before) : '';
    return `<div class="stage"><div class="track"><div class="bar s${i} ${value === null ? 'nodata' : ''}" style="width:${100 - i * 9}%"><span>${ic(icon, 20)}${label}</span><b class="num">${num(value)}</b></div></div><span class="pct">${rate}</span></div>`;
  }).join('');
  const current = Object.entries(f.byCurrent || {}).filter(([s]) => ['IN_TRANSIT', 'FAILED_ATTEMPT', 'POSTPONED', 'REJECTED', 'RETURNED', 'PARTIAL_DELIVERED', 'RETURNED_AFTER_DELIVERY', 'REFUNDED'].includes(s));
  const AR = { IN_TRANSIT: 'في الطريق', FAILED_ATTEMPT: 'محاولة فاشلة', POSTPONED: 'متأجل', REJECTED: 'رفض استلام', RETURNED: 'مرتجع للمخزن', PARTIAL_DELIVERED: 'تسليم جزئي', RETURNED_AFTER_DELIVERY: 'مرتجع بعد التسليم', REFUNDED: 'استرداد' };
  const typed = '<button class="pbtn small primary" data-open="manual">أدخل الأرقام يدوي</button>';
  const note = f.manual
    ? `<b style="color:var(--orange)">أرقام تقديرية من إدخالك اليدوي</b>: من كل ${num(f.manual.manualOrders)} أوردر اتسلّم ${num(f.manual.manualDelivered)} — تسليم ${share(f.deliveryRate)}. <button class="pbtn small" data-open="manual">عدّل الأرقام</button> <button class="pbtn small" data-open="import">ارفع شيت</button>`
    : !f.withData
    ? `مفيش بيانات شحن: حالات Easy Orders كلها «PENDING». ${typed} <button class="pbtn small" data-open="import">ارفع شيت شركة الشحن</button>`
    : `معروف ${share(f.coverage)} من الأوردرات • تسليم ${share(f.deliveryRate)} <button class="pbtn small" data-open="import">ارفع شيت</button> <button class="pbtn small" data-open="manual">إدخال يدوي</button>`;
  return `<section class="panel funnel"><header><h3>رحلة الطلبات <small>(من الإعلان حتى التسليم)</small></h3></header>${bars}
    <div class="outs">
      <div class="out bad"><i>${ic('x', 26)}</i><b class="num">${num(f.cancelled)}</b><span>إلغاء</span><small>${share(f.cancelRate)}</small></div>
      <div class="out ret"><i>${ic('undo', 26)}</i><b class="num">${num(f.returned)}</b><span>مرتجعات</span><small>${share(f.returnRate)}</small></div>
    </div>
    <div class="note">${note}${current.length ? ` <button class="pbtn small" data-tip="${esc(current.map(([s, n]) => `${AR[s]}: ${n}`).join('\n'))}">باقي الحالات (${current.length})</button>` : ''}</div></section>`;
}

function reasonsPanel(d) {
  const r = d.reasons;
  let body;
  if (!r.total) body = `<div class="empty">مفيش إلغاءات أو مرتجعات متسجلة للأوردرات دي.<button class="pbtn small" data-open="import">ارفع شيت الشحن بالأسباب</button></div>`;
  else {
    const rows = r.rows.slice(0, 5);
    const rest = r.rows.slice(5).reduce((s, x) => s + x.count, 0);
    if (rest) rows.push({ reason: 'أسباب أقل تكراراً', count: rest, share: rest / r.total });
    let off = 0;
    const arcs = rows.map((x, i) => { const len = x.share * 100; const c = `<circle r="15.9155" cx="21" cy="21" fill="none" stroke="${DONUT[i % DONUT.length]}" stroke-width="8" stroke-dasharray="${len} ${100 - len}" stroke-dashoffset="${25 - off}"/>`; off += len; return c; }).join('');
    body = `<div class="donut-wrap"><ul class="legend">${rows.map((x, i) => `<li data-tip="${esc(`${x.reason}\n${x.count} حالة${x.value ? `\nقيمة: ${num(x.value)} ج` : ''}`)}"><i style="background:${DONUT[i % DONUT.length]}"></i><span>${esc(x.reason)}</span><b>${share(x.share)}</b></li>`).join('')}</ul>
      <svg class="donut" viewBox="0 0 42 42">${arcs}<text x="21" y="21" text-anchor="middle" fill="#fff" font-size="7" font-weight="800">${r.total}</text><text x="21" y="27" text-anchor="middle" fill="#fff" font-size="4">إلغاء ومرتجع</text></svg></div>
      <div class="note">الأسباب مسجلة لـ ${share(r.withReason)} من الحالات.</div>`;
  }
  return `<section class="panel why"><header><h3>أسباب الإلغاء <small>(${num(r.total)} طلب)</small></h3></header>${body}</section>`;
}

const costsText = (c) => `تكلفة القطعة ${num(c.unitCost)} • شحن ${num(c.shipping ?? 0)} • تغليف ${num(c.packaging ?? 0)} • أخرى ${num(c.other ?? 0)} ج`;
function profitPanel(d) {
  const p = d.profit;
  const seg = `<div class="seg" data-tip="أوردرات الفترة: الأوردرات اللي اتعملت في الفترة ونتيجتها لحد النهارده.\nتحصيل الفترة: اللي اتسلم جوه الفترة، وصرف نفس الفترة."><button data-basis="cohort" class="${d.basis === 'cohort' ? 'on' : ''}">أوردرات الفترة</button><button data-basis="cash" class="${d.basis === 'cash' ? 'on' : ''}">تحصيل الفترة</button></div>`;
  let body;
  if (p.state === 'INCOMPLETE') {
    body = `<div class="lines"><div class="line in"><span>قيمة الطلبات المسجلة (مش محصّلة)</span><b>${money(p.bookedValue)}</b></div><div class="line cost"><span>صرف الإعلانات</span><b>${money(p.adSpend)}</b></div></div>
      <div class="incomplete"><b>الربحية غير مكتملة — بيانات ناقصة</b>${esc(p.missing.join(' • '))}<div style="margin-top:6px"><button class="pbtn small" data-open="costs">ادخل التكلفة</button> <button class="pbtn small" data-open="import">ارفع شيت الشحن</button></div></div>`;
  } else {
    const get = (key) => p.lines.find((l) => l.key === key)?.value || 0;
    const others = ['returns', 'cod', 'packaging', 'other'];
    const otherTip = p.lines.filter((l) => others.includes(l.key)).map((l) => `${l.label}: ${num(l.value)} ج`).join('\n');
    const row = (label, value, cls, tip = '') => `<div class="line ${cls}" ${tip ? `data-tip="${esc(tip)}"` : ''}><span>${label}</span><b>${money(value)}</b></div>`;
    body = `<div class="lines">${row(p.state === 'ESTIMATED' ? 'الإيراد المتوقع' : 'إجمالي الإيراد المحصّل', p.revenue, 'in')}${row('تكلفة المنتجات (COGS)', get('cogs'), 'cost')}${row('تكلفة الشحن', get('shipping'), 'cost')}${row('مصروفات أخرى', others.reduce((s, key) => s + get(key), 0), 'cost', otherTip)}${row('صرف الإعلانات', get('ads'), 'cost')}</div>
      <div class="netbox ${p.net < 0 ? 'loss' : ''}" data-tip="${esc(`${p.note}\n${costsText(d.costs)}`)}"><div><span>صافي ${p.net < 0 ? 'الخسارة' : 'الربح'} ${p.state === 'ESTIMATED' ? '<span class="badge-est">تقدير</span>' : ''}</span><b>${money(p.net)}</b></div><small>هامش ${pct(p.margin)} • <a href="#" data-open="costs" style="color:${d.costsReviewed ? 'inherit' : 'var(--orange)'}">${d.costsReviewed ? 'تعديل التكلفة' : 'تكاليف السيستم — راجعها'}</a></small></div>`;
  }
  return `<section class="panel profit"><header><h3>ملخص الربحية</h3>${seg}</header>${body}</section>`;
}

function aiPanel(d) {
  const a = d.analysis;
  const tips = a.findings.map((f) => `• ${f.text}`).join('\n') || 'مفيش ملاحظات.';
  return `<section class="panel ai"><header><h3>تحليل ذكي للمنتج<span class="tag">AI</span></h3></header>
    <div class="verdict ${a.verdict.tone}" data-tip="${esc(tips)}"><span style="color:${a.verdict.tone === 'good' ? '#2ee67f' : a.verdict.tone === 'bad' ? '#ff5672' : '#ffae34'}">${ic('check', 26)}</span><span><b>${esc(a.verdict.title)}</b><small>${esc(a.verdict.text)}</small></span></div>
    <h5>${ic('target', 18)} خطة العمل المقترحة</h5>
    <ul class="plan">${a.actions.length ? a.actions.map((x) => `<li><i>${ic('check', 15)}</i><span>${esc(x.title)}</span></li>`).join('') : a.findings.map((f) => `<li><i>${ic('check', 15)}</i><span>${esc(f.text)}</span></li>`).join('')}</ul>
    <button class="pbtn primary" data-open="plan">مراجعة خطة العمل ${ic('rocket', 18)}</button></section>`;
}

function campaignRows(list) {
  return list.map((c) => `<tr data-id="${esc(c.id)}"><td><div class="cname" data-tip="${esc(`${c.name}\n${c.account}${c.via === 'NAME' ? '\nمربوطة بالاسم بس — محتاجة تأكيد' : '\nمربوطة بالمنتج'}`)}"><i class="dot ${c.active ? 'on' : ''}"></i><span>${esc(c.name)}</span></div></td><td>${money(c.spend)}</td><td class="num">${num(c.purchases)}</td><td>${money(c.metaCpa)}</td><td>${money(c.cpm)}</td><td>${pct(c.cr)}</td><td>${stateBadge(c)}</td></tr>`).join('');
}
const stateBadge = (c) => (c.active ? '<span class="state on">نشطة</span>' : c.status && c.status !== 'ACTIVE' ? '<span class="state off">موقوفة</span>' : '<span class="state na" data-tip="مفيش حالة حديثة للحملة من المزامنة">—</span>');
function campaignPanel(d) {
  return `<section class="panel camps"><header><h3>الحملات الإعلانية للمنتج <small>(${d.campaigns.length} حملة • ${d.activeCampaigns} نشطة)</small></h3><button class="pbtn small" data-open="campaigns">عرض التفاصيل</button></header>
    ${d.campaigns.length ? `<div class="tbl"><table><thead><tr><th>الحملة</th><th>الصرف</th><th data-tip="مشتريات منسوبة من Meta. أوردرات Easy Orders مش مربوطة بحملة معينة.">مشتريات</th><th>CPA</th><th>CPM</th><th>CR</th><th>الحالة</th></tr></thead><tbody>${campaignRows(d.campaigns)}</tbody></table></div>` : '<div class="empty">مفيش حملات للمنتج في الفترة دي.</div>'}</section>`;
}

function chartPanel() {
  return `<section class="panel chart"><header><h3>الأداء اليومي للإعلانات</h3><div class="tools"><span class="key"><i style="background:#8b3dff"></i>صرف الإعلانات</span><span class="key"><i style="background:#22d3ee"></i></span><select id="metric">${Object.entries(METRICS).map(([v, [label]]) => `<option value="${v}" ${v === state.metric ? 'selected' : ''}>${label}</option>`).join('')}</select></div></header><div id="chartBox"></div></section>`;
}
const niceMax = (v) => { if (!(v > 0)) return 4; const step = 10 ** Math.floor(Math.log10(v)); for (const m of [1, 2, 2.5, 4, 5, 8, 10]) if (m * step >= v) return m * step; return 10 * step; };
function drawChart() {
  const box = $('#chartBox');
  if (!box) return;
  const days = state.data.daily, W = box.clientWidth || 600, H = 206, L = 40, R = 46, T = 8, B = 22;
  const values = days.map((x) => x[state.metric]);
  if (values.every((v) => v === null)) { box.innerHTML = '<div class="empty" style="height:100%;direction:rtl">مفيش بيانات للمقياس ده — محتاج تكلفة أو شيت شحن.</div>'; return; }
  const maxS = niceMax(Math.max(...days.map((x) => x.spend))), maxV = niceMax(Math.max(0, ...values.map((v) => v ?? 0))), minV = Math.min(0, ...values.map((v) => v ?? 0));
  const w = (W - L - R) / days.length, x = (i) => L + w * i + w / 2;
  const yS = (v) => T + (H - T - B) * (1 - v / maxS), yV = (v) => T + (H - T - B) * (1 - (v - minV) / (maxV - minV || 1));
  const axisNum = (v) => (Math.abs(v) >= 100000 ? `${num(v / 1000)}k` : num(v, 1));
  let s = '';
  for (let i = 0; i <= 5; i += 1) {
    const y = T + ((H - T - B) * i) / 5;
    s += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="rgba(150,135,255,.13)"/><text x="${L - 7}" y="${y + 4}" text-anchor="end">${axisNum(maxV - ((maxV - minV) * i) / 5)}</text><text x="${W - R + 8}" y="${y + 4}">${axisNum(maxS - (maxS * i) / 5)}</text>`;
  }
  days.forEach((d, i) => { s += `<rect x="${x(i) - w * 0.34}" y="${yS(d.spend)}" width="${w * 0.68}" height="${Math.max(0, H - B - yS(d.spend))}" rx="2" fill="url(#bar)"/>`; });
  let path = '', pen = false;
  values.forEach((v, i) => { if (v === null) { pen = false; return; } path += `${pen ? 'L' : 'M'}${x(i)},${yV(v)}`; pen = true; });
  s += `<path d="${path}" fill="none" stroke="#22d3ee" stroke-width="2.2"/>`;
  values.forEach((v, i) => { if (v !== null) s += `<circle cx="${x(i)}" cy="${yV(v)}" r="${days.length > 45 ? 1.6 : 3}" fill="#bff6ff" stroke="#22d3ee"/>`; });
  const every = Math.max(1, Math.ceil(days.length / 11));
  const short = (iso) => new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  days.forEach((d, i) => {
    if ((days.length - 1 - i) % every === 0) s += `<text x="${x(i)}" y="${H - 6}" text-anchor="middle" style="font-size:9.5px">${short(d.date)}</text>`;
    s += `<rect x="${L + w * i}" y="${T}" width="${w}" height="${H - T - B}" fill="transparent" data-tip="${esc(`${short(d.date)}\nالصرف: ${num(d.spend)} ج\n${METRICS[state.metric][0]}: ${num(d[state.metric], METRICS[state.metric][1])}`)}"/>`;
  });
  box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="font:10.5px Cairo" fill="#c9c5ee"><defs><linearGradient id="bar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9b45ff"/><stop offset="1" stop-color="#4a17b8"/></linearGradient></defs>${s}</svg>`;
}

// ------------------------------------------------------------------ all products
const COLUMNS = [['name', 'المنتج'], ['id', 'ID'], ['activeCampaigns', 'حملات نشطة'], ['spend', 'صرف الإعلانات'], ['orders', 'الطلبات'], ['cpa', 'CPA الطلب'], ['confirmed', 'المؤكدة'], ['delivered', 'المسلمة'], ['cancelRate', 'الإلغاء'], ['returnRate', 'المرتجع'], ['cpaDelivered', 'تكلفة المسلم'], ['revenue', 'قيمة الطلبات'], ['profit', 'صافي الربح'], ['margin', 'الهامش'], ['health', 'الحالة']];
const HEALTH = { good: 'رابح', ok: 'CPA كويس', review: 'محتاج مراجعة', bad: 'خسران', idle: 'بدون إعلانات' };
function drawOverview() {
  const sorts = [['spend', -1, 'الأعلى صرف'], ['profit', -1, 'الأكثر ربحية'], ['cancelRate', -1, 'الأعلى إلغاء'], ['returnRate', -1, 'الأعلى مرتجعات'], ['deliveryRate', 1, 'الأقل تسليم'], ['cpaDelivered', -1, 'الأعلى تكلفة للمسلم'], ['cpa', -1, 'الأعلى CPA'], ['orders', -1, 'الأكثر طلبات']];
  $('#view').innerHTML = `<section class="panel"><div class="all-bar"><input type="search" id="allSearch" placeholder="ابحث باسم المنتج…" value="${esc(state.search)}" />
    <label>ترتيب <select id="allSort">${sorts.map(([k, dir, label]) => `<option value="${k}:${dir}" ${state.sort[0] === k ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
    <label>فلتر <select id="allFilter"><option value="all">كل المنتجات</option><option value="active">ليها حملات نشطة</option><option value="review">محتاجة مراجعة</option></select></label><span id="allCount" class="sync" style="margin:0"></span></div>
    ${unlinkedNote()}<div class="all-wrap"><table class="all"><thead><tr>${COLUMNS.map(([k, label]) => `<th data-sort="${k}">${label}</th>`).join('')}</tr></thead><tbody id="allRows"></tbody></table></div></section>`;
  $('#allFilter').value = state.filter;
  fillOverview();
}
// ad money that no row shows, said out loud so the table's spend is never read as the whole spend
function unlinkedNote() {
  const d = state.overview;
  if (!d.unlinked || d.unlinked.spend < 1) return '';
  const top = d.unlinked.campaigns.map((c) => `${c.name}: ${Math.round(c.spend).toLocaleString('en-US')} ج`).join(' • ');
  return `<p class="sync" style="margin:0 0 8px;color:#ffb648" data-tip="${esc(top)}">⚠️ من ${money(d.totalSpend)} صرف في الفترة، فيه ${money(d.unlinked.spend)} (${Math.round((d.unlinked.spend / d.totalSpend) * 100)}%) على حملات مش مربوطة بأي منتج ومش ظاهرة في الجدول.</p>`;
}
function fillOverview() {
  const [key, dir] = state.sort;
  let rows = state.overview.rows.filter((r) => (!state.search || r.name.toLowerCase().includes(state.search.toLowerCase())) && (state.filter === 'all' || (state.filter === 'active' ? r.activeCampaigns > 0 : r.health === 'review' || r.health === 'bad')));
  rows = [...rows].sort((a, b) => { const x = a[key], y = b[key]; if (x === null || x === undefined) return 1; if (y === null || y === undefined) return -1; return (typeof x === 'string' ? x.localeCompare(y, 'ar') : x - y) * dir; });
  $('#allCount').textContent = `${rows.length} منتج`;
  $('#allRows').innerHTML = rows.map((r) => `<tr data-id="${r.id}"><td><div class="pname" data-tip="${esc(r.name)}"><i class="thumb" style="${r.image ? `background-image:${thumbImage(r.image)}` : ''}">${r.image ? '' : esc(r.name.slice(0, 1))}</i><span>${esc(r.name)}</span></div></td><td class="num">${r.id}</td><td>${num(r.activeCampaigns)}</td><td>${money(r.spend)}</td><td>${num(r.orders)}</td><td>${money(r.cpa)}</td><td>${num(r.confirmed)}</td><td>${num(r.delivered)}</td><td>${share(r.cancelRate)}</td><td>${share(r.returnRate)}</td><td>${money(r.cpaDelivered)}</td><td>${money(r.revenue)}</td><td>${r.profit === null ? '<small style="color:var(--muted)">ناقص بيانات</small>' : money(r.profit)}${r.profitState === 'ESTIMATED' ? ' <span class="badge-est">تقدير</span>' : ''}</td><td>${pct(r.margin)}</td><td><span class="health ${r.health}">${HEALTH[r.health]}</span></td></tr>`).join('') || `<tr><td colspan="${COLUMNS.length}">مفيش منتجات.</td></tr>`;
}

// ------------------------------------------------------------------ windows
function modal(title, html) { $('#modalTitle').textContent = title; $('#modalBody').innerHTML = html; $('#modal').hidden = false; }
const closeModal = () => { $('#modal').hidden = true; };

function campaignsModal() {
  const d = state.data;
  const rows = d.campaigns.map((c) => `<tr data-camp="${esc(c.id)}"><td><div class="cname" style="max-width:280px"><i class="dot ${c.active ? 'on' : ''}"></i><span>${esc(c.name)}</span>${c.via === 'NAME' ? '<i class="by-name">بالاسم</i>' : ''}</div></td><td class="num">${esc(c.id)}</td><td>${esc(c.account)}</td><td>${stateBadge(c)}</td>${metricCells(c)}</tr>`).join('');
  modal('كل حملات المنتج', `<p style="margin-bottom:8px"><label><input type="checkbox" id="linkedOnly" ${state.linked ? 'checked' : ''}/> احسب الحملات المربوطة بالمنتج بس (من غير اللي اتعرفت بالاسم)</label> — دوس على أي حملة تشوف المجموعات والإعلانات. <a href="ai-media-buyer.html#products" style="color:var(--violet2)">ربط الحملات يدوياً</a></p>
    <div class="tbl" style="max-height:60vh"><table class="full"><thead><tr><th>الحملة</th><th>ID</th><th>الحساب</th><th>الحالة</th>${METRIC_HEAD}</tr></thead><tbody>${rows}</tbody></table></div>`);
}
const METRIC_HEAD = ['الصرف', 'الظهور', 'الوصول', 'CPM', 'Link CTR', 'ضغطات', 'زيارات الصفحة', 'CPC', 'AddToCart', 'بدء الشراء', 'مشتريات Meta', 'CPA', 'ROAS', 'التكرار'].map((h) => `<th>${h}</th>`).join('');
const metricCells = (c) => [money(c.spend), num(c.impressions), num(c.reach), money(c.cpm, 1), pct(c.ctr, 2), num(c.linkClicks), num(c.lpv), money(c.cpc, 2), num(c.addToCart), num(c.checkout), num(c.purchases), money(c.metaCpa), num(c.roas, 2), num(c.frequency, 2)].map((v) => `<td>${v}</td>`).join('');
async function campaignModal(id) {
  const c = state.data.campaigns.find((x) => x.id === id);
  modal(c?.name || id, '<div class="skeleton" style="height:220px"></div>');
  try {
    const b = await api(`/campaign/${id}?${periodQuery()}`);
    const block = (title, rows) => `<h4 style="margin:10px 0 4px">${title} (${rows.length})</h4><div class="tbl" style="max-height:32vh"><table class="full"><thead><tr><th>الاسم</th>${METRIC_HEAD}</tr></thead><tbody>${rows.map((r) => `<tr><td><div class="cname" style="max-width:260px"><i class="dot ${r.status === 'ACTIVE' ? 'on' : ''}"></i><span>${esc(r.name)}</span></div></td>${metricCells(r)}</tr>`).join('') || '<tr><td>مفيش بيانات في الفترة.</td></tr>'}</tbody></table></div>`;
    $('#modalBody').innerHTML = `<p>ID <span class="num">${esc(id)}</span> • ${esc(c?.account || '')}</p>${block('المجموعات الإعلانية', b.adsets)}${block('الإعلانات', b.ads)}`;
  } catch (err) { $('#modalBody').textContent = err.message; }
}

function planModal() {
  const a = state.data.analysis;
  modal('مراجعة خطة العمل', `<p style="margin-bottom:10px;color:var(--orange)">مفيش أي حاجة بتتنفذ من هنا: لا وقف ولا زيادة ميزانية ولا تعديل على Meta. كل خطوة إنت اللي بتعملها من شاشتها.</p>
    <div class="actions-list">${a.actions.map((x) => `<article><h4>${esc(x.title)}<span class="pr">أولوية ${esc(x.priority)}</span></h4><dl>
      <dt>المشكلة</dt><dd>${esc(x.problem)}</dd><dt>الدليل</dt><dd>${esc(x.evidence)}</dd><dt>المتوقع</dt><dd>${esc(x.expected)}</dd><dt>الثقة</dt><dd>${esc(x.confidence)}</dd><dt>المخاطرة</dt><dd>${esc(x.risk)}</dd><dt>موافقة بشرية</dt><dd>${x.approval ? 'لازمة — تعديل على حملة شغالة' : 'مش تعديل على إعلان'}</dd></dl>
      ${x.href?.startsWith('#') ? `<button class="pbtn small" data-open="${x.href.slice(1)}">افتح</button>` : x.href ? `<a href="${esc(x.href)}">افتح الشاشة المناسبة ←</a>` : ''}</article>`).join('') || '<p>مفيش إجراءات مقترحة دلوقتي.</p>'}</div>
    <h4>الملاحظات</h4><ul style="padding-inline-start:18px;line-height:1.9">${a.findings.map((f) => `<li>${esc(f.text)}</li>`).join('')}</ul>`);
}

const COST_LABELS = [['unitCost', 'تكلفة القطعة (ج) *'], ['shipping', 'مصاريف الشحن للأوردر (ج)'], ['returnShipping', 'مصاريف المرتجع (ج)'], ['packaging', 'التغليف للأوردر (ج)'], ['codFeePct', 'رسوم التحصيل (%)'], ['other', 'مصروفات أخرى للأوردر المسلم (ج)'], ['expectedDeliveryRate', 'نسبة الاستلام المتوقعة (%) — لو مفيش شيت'], ['expectedReturnRate', 'نسبة المرتجع المتوقعة (%)']];
async function costsModal() {
  modal('تكلفة المنتج', '<div class="skeleton" style="height:180px"></div>');
  try {
    const c = await api(`/costs/${state.product}`);
    $('#modalBody').innerHTML = `<p style="margin-bottom:10px">${esc(c.name)} — الأرقام المكتوبة هي اللي الحساب ماشي بيها دلوقتي. راجعها، واكتب 0 في أي تكلفة مش موجودة.</p>
      <form class="form" id="costForm">${COST_LABELS.map(([k, label]) => `<label>${label}${c.saved[k] === undefined && c.system[k] !== undefined ? ' <span style="color:var(--orange)">(من السيستم)</span>' : ''}<input type="number" min="0" step="any" name="${k}" value="${c.effective[k] ?? ''}" /></label>`).join('')}</form>
      <p style="margin-top:14px"><button class="pbtn primary" id="saveCosts">حفظ</button> <span id="costMsg" style="color:var(--orange)"></span></p>`;
    $('#saveCosts').addEventListener('click', async () => {
      try { await api(`/costs/${state.product}`, { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData($('#costForm')))) }); closeModal(); load(); } catch (err) { $('#costMsg').textContent = err.message; }
    });
  } catch (err) { $('#modalBody').textContent = err.message; }
}

const MANUAL_LABELS = [['manualOrders', 'من كام أوردر؟ *'], ['manualConfirmed', 'تم التأكيد'], ['manualShipped', 'تم الشحن'], ['manualDelivered', 'تم التسليم *'], ['manualReturned', 'المرتجعات'], ['manualCancelled', 'الإلغاء']];
async function manualModal() {
  modal('أرقام رحلة الطلبات — إدخال يدوي', '<div class="skeleton" style="height:180px"></div>');
  try {
    const c = await api(`/costs/${state.product}`);
    const has = c.saved.manualOrders !== undefined;
    const orders = c.saved.manualOrders ?? state.data?.funnel?.recorded ?? '';
    $('#modalBody').innerHTML = `<p style="margin-bottom:10px">${esc(c.name)} — اكتب من شيت أو سيستم الشحن: من كل كام أوردر، كام اتأكد واتشحن واتسلّم. السيستم بيطبّق النسب دي على أي فترة ويحسب ربح <b>تقديري</b> لحد ما الربط التلقائي يتعمل.</p>
      <form class="form" id="manualForm">${MANUAL_LABELS.map(([k, label]) => `<label>${label}<input type="number" min="0" step="1" name="${k}" value="${k === 'manualOrders' ? orders : c.saved[k] ?? ''}"></label>`).join('')}</form>
      <p style="margin-top:14px"><button class="pbtn primary" id="saveManual">حفظ</button> ${has ? '<button class="pbtn" id="clearManual">امسح الأرقام اليدوية</button>' : ''} <span id="manualMsg" style="color:var(--orange)"></span></p>
      <p style="margin-top:8px;opacity:.75">عشان يطلع صافي الربح لازم كمان تكون دخلت <button class="pbtn small" data-open="costs">تكلفة القطعة</button></p>`;
    const send = async (body) => { try { await api(`/costs/${state.product}`, { method: 'POST', body: JSON.stringify(body) }); closeModal(); state.overview = null; load(); } catch (err) { $('#manualMsg').textContent = err.message; } };
    $('#saveManual').addEventListener('click', () => send(Object.fromEntries(new FormData($('#manualForm')))));
    $('#clearManual')?.addEventListener('click', () => send(Object.fromEntries(MANUAL_LABELS.map(([k]) => [k, '']))));
  } catch (err) { $('#modalBody').textContent = err.message; }
}

function importModal() {
  modal('رفع شيت شركة الشحن', `<p style="margin-bottom:10px">ملف Excel (xlsx) أو CSV فيه على الأقل: <b>حالة الشحنة</b> + (<b>رقم الأوردر</b> أو <b>تليفون العميل</b>). والأفضل كمان: السبب، التاريخ، المبلغ المحصل، مصاريف الشحن.</p>
    <p><input type="file" id="sheet" accept=".xlsx,.csv" /></p><div id="importStep"></div>
    <p class="note">بنحفظ رقم الأوردر والحالة والمبالغ بس — من غير أسماء أو تليفونات.</p>`);
  $('#sheet').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 7 * 1024 * 1024) { $('#importStep').textContent = 'الملف أكبر من 7 ميجا — قسّمه.'; return; }
    const fileBase64 = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = no; r.readAsDataURL(file); });
    const check = async (mapping, dryRun = true) => {
      $('#importStep').innerHTML = '<div class="skeleton" style="height:120px;margin-top:10px"></div>';
      try {
        const out = await api('/shipments', { method: 'POST', body: JSON.stringify({ fileBase64, name: file.name, mapping, dryRun }) });
        showCheck(out, check);
      } catch (err) { $('#importStep').textContent = err.message; }
    };
    check();
  });
}
function showCheck(out, check) {
  const opts = (sel) => `<option value="-1">— مش موجود —</option>${out.headers.map((h, i) => `<option value="${i}" ${sel === i ? 'selected' : ''}>${esc(h || `عمود ${i + 1}`)}</option>`).join('')}`;
  const r = out.report;
  $('#importStep').innerHTML = `<h4 style="margin:12px 0 6px">الأعمدة (${out.total} صف)</h4><div class="form">${out.fields.map((f) => `<label>${f.label}${f.required ? ' *' : ''}<select data-field="${f.key}">${opts(out.mapping[f.key])}</select></label>`).join('')}</div>
    ${out.missing.length ? `<p style="color:var(--orange);margin-top:10px">اختار عمود: ${esc(out.missing.join(' و'))}</p>` : ''}
    ${r ? `<p style="margin-top:10px">${out.saved ? '✅ اتحفظ. ' : ''}اتطابق <b>${r.matched}</b> • مش موجود ${r.unmatched} • ملتبس ${r.ambiguous} • حالة مش مفهومة ${r.unknownStatus}${r.unknownSamples.length ? ` (${esc(r.unknownSamples.join('، '))})` : ''}</p>${r.warning ? `<p class="note" style="color:#ffb648;font-weight:700">⚠️ ${esc(r.warning)}</p>` : ''}` : ''}
    <p style="margin-top:10px">${out.saved ? '<button class="pbtn primary" id="doneImport">تمام</button>' : `<button class="pbtn" id="recheck">إعادة الفحص</button> ${r?.matched ? '<button class="pbtn primary" id="confirmImport">احفظ المتطابق</button>' : ''}`}</p>`;
  const mapping = () => Object.fromEntries([...document.querySelectorAll('[data-field]')].map((s) => [s.dataset.field, Number(s.value)]));
  $('#recheck')?.addEventListener('click', () => check(mapping()));
  $('#confirmImport')?.addEventListener('click', () => check(mapping(), false));
  $('#doneImport')?.addEventListener('click', () => { closeModal(); load(); });
}

// ------------------------------------------------------------------ controls
function fillProducts() {
  const term = $('#productSearch').value.trim().toLowerCase();
  const rows = (state.overview?.rows || []).filter((r) => !term || r.name.toLowerCase().includes(term)).slice(0, 80);
  $('#productList').innerHTML = `<li data-product="">كل المنتجات</li>${rows.map((r) => `<li data-product="${r.id}"><span>${esc(r.name)}</span><small>${num(r.spend)} ج</small></li>`).join('') || '<li>مفيش نتايج</li>'}`;
}
document.addEventListener('click', async (e) => {
  const t = e.target;
  const inside = (id) => t.closest(id);
  if (inside('#productBtn')) {
    $('#rangeMenu').hidden = true;
    $('#productMenu').hidden = !$('#productMenu').hidden;
    if (!$('#productMenu').hidden) {
      if (!state.overview) { $('#productList').innerHTML = '<li>بحمّل المنتجات…</li>'; try { const d = await api(`/products?${periodQuery()}`); if (d.pending) { $('#productList').innerHTML = '<li>بنحسب الأرقام… افتح القائمة تاني بعد دقيقة.</li>'; return; } state.overview = d; } catch (err) { $('#productList').innerHTML = `<li>${esc(err.message)}</li>`; return; } }
      fillProducts(); $('#productSearch').focus();
    }
    return;
  }
  if (inside('#rangeBtn')) { $('#productMenu').hidden = true; $('#rangeMenu').hidden = !$('#rangeMenu').hidden; return; }
  if (!inside('.menu')) { $('#productMenu').hidden = true; $('#rangeMenu').hidden = true; }
  const li = t.closest('[data-product]');
  if (li) { state.product = Number(li.dataset.product) || null; $('#productMenu').hidden = true; load(); return; }
  const preset = t.closest('[data-preset]');
  if (preset) { state.preset = preset.dataset.preset; state.overview = null; $('#rangeMenu').hidden = true; load(); return; }
  if (inside('#customGo')) {
    const from = $('#fromDate').value, to = $('#toDate').value;
    if (from && to && from <= to) { Object.assign(state, { preset: 'custom', from, to, overview: null }); $('#rangeMenu').hidden = true; load(); }
    return;
  }
  if (inside('#rangeStep')) { // one step back: the same number of days right before the window on screen
    const w = (state.data || state.overview)?.window;
    if (w?.prev) { Object.assign(state, { preset: 'custom', from: w.prev.from, to: w.prev.to, overview: null }); load(); }
    return;
  }
  const open = t.closest('[data-open]');
  if (open) { e.preventDefault(); const kind = open.dataset.open; if (kind === 'costs') costsModal(); else if (kind === 'manual') manualModal(); else if (kind === 'import') importModal(); else if (kind === 'campaigns') campaignsModal(); else if (kind === 'plan') planModal(); return; }
  const basis = t.closest('[data-basis]');
  if (basis) { state.basis = basis.dataset.basis; load(); return; }
  const merge = t.closest('[data-merge]');
  if (merge) {
    if (!confirm(`تأكيد: «${merge.dataset.name}» هو نفس المنتج «${state.data.product.name}»؟\nهيتحسبوا منتج واحد في الصفحة دي، وتقدر تفك الدمج.`)) return;
    try { await api(`/merge/${state.product}`, { method: 'POST', body: JSON.stringify({ otherId: Number(merge.dataset.merge) }) }); state.overview = null; load(); } catch (err) { alert(err.message); }
    return;
  }
  const unmerge = t.closest('[data-unmerge]');
  if (unmerge) { try { await api(`/merge/${state.product}`, { method: 'POST', body: JSON.stringify({ undo: true, otherKey: unmerge.dataset.unmerge }) }); state.overview = null; load(); } catch (err) { alert(err.message); } return; }
  const camp = t.closest('tr[data-camp]');
  if (camp) { campaignModal(camp.dataset.camp); return; }
  const row = t.closest('tbody tr[data-id]');
  if (row) { if (row.closest('.all')) { state.product = Number(row.dataset.id); load(); scrollTo(0, 0); } else campaignModal(row.dataset.id); return; }
  const sort = t.closest('th[data-sort]');
  if (sort) { state.sort = [sort.dataset.sort, state.sort[0] === sort.dataset.sort ? -state.sort[1] : -1]; fillOverview(); return; }
  if (inside('#modalClose') || t.id === 'modal') { closeModal(); return; }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'productSearch') fillProducts();
  if (e.target.id === 'allSearch') { state.search = e.target.value; fillOverview(); }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'metric') { state.metric = e.target.value; drawChart(); }
  if (e.target.id === 'allSort') { const [k, d] = e.target.value.split(':'); state.sort = [k, Number(d)]; fillOverview(); }
  if (e.target.id === 'allFilter') { state.filter = e.target.value; fillOverview(); }
  if (e.target.id === 'linkedOnly') { state.linked = e.target.checked; closeModal(); load(); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); $('#productMenu').hidden = true; $('#rangeMenu').hidden = true; } });

const tip = $('#tip');
document.addEventListener('mousemove', (e) => {
  const t = e.target.closest?.('[data-tip]');
  tip.hidden = !t;
  if (!t) return;
  tip.textContent = t.dataset.tip;
  const scale = Number($('#pa').style.zoom) || 1;
  tip.style.left = `${Math.min(e.clientX + 14, innerWidth - tip.offsetWidth * scale - 8) / scale}px`;
  tip.style.top = `${Math.min(e.clientY + 16, innerHeight - tip.offsetHeight * scale - 8) / scale}px`;
});

// ------------------------------------------------------------------ frame
/** The design is drawn for a 1475px-wide content area; it is scaled to whatever the system's frame leaves it, so it keeps the reference's proportions. */
function fit() {
  const pa = $('#pa');
  pa.style.zoom = '';
  const w = pa.parentElement.clientWidth;
  pa.classList.toggle('narrow', w < 940);
  if (w >= 940) pa.style.zoom = String(Math.min(1.15, w / 1475));
  drawChart();
}
let resizing;
addEventListener('resize', () => { clearTimeout(resizing); resizing = setTimeout(fit, 120); });

$('#titleIcon').innerHTML = ic('cube', 34);
$('.cal').innerHTML = ic('cal', 21);
$('#rangeStep').innerHTML = ic('right', 18);
$('.product-pick .chev').innerHTML = ic('down', 18);
$('.range-pick .chev').innerHTML = ic('left', 18);
renderSidebar('productanalytics').then(fit).catch(() => {});
fit();
load();
