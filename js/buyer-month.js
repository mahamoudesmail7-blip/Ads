// buyer-month.js — the SIMPLE month / whole-period view of «شغل الميديا بايرز» (opened from the «الشهر» tab of the home page).
// Controls (like the delivery dashboard the owner pointed at): a PERIOD picker (presets + a calendar for any range), a media-buyer filter, a sort, export.
// Three views of the same numbers: by media buyer (slider → his products), by product (search → ONE product: totals, buyers, ad accounts) and by DAY
// (slider of days → what each media buyer made that day and what it brought). Presentation only: every number comes from the report the server already
// built (GET /api/ai-media-buyer/buyer-activity/report); the period / buyer filters just choose which of its campaigns are added together.
import * as UI from './ui-common.js';

const E = UI.escapeHtml;
const fmt = (n) => (n == null ? '—' : Math.round(Number(n)).toLocaleString('en-US'));
const egp = (n) => (n == null ? '—' : `${fmt(n)} ج`);
const cpaOf = (spend, orders) => (orders > 0 ? spend / orders : null);
const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const WD = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];
export const FIRST_DAY = '2026-08-01';
/** The owner asked (2026-12-24) for ONLY the media-buyer slider: no product / day views, no period picker, buyer filter, sort or export. Set to false to bring the full toolbar back (the code for it is still here). */
export const ONLY_BUYERS = true;

// ───────────── dates (pure) ─────────────
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dow = (d) => new Date(`${d}T12:00:00Z`).getUTCDay(); // 0 = Sunday
const dayOf = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const dlabel = (d) => `${WD[dow(d)]} ${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`;
const dm = (d) => `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`;
const monthName = (k) => `${MONTHS[Number(k.slice(5, 7)) - 1]} ${k.slice(0, 4)}`;
const lastOfMonth = (k) => { const [y, m] = k.split('-').map(Number); return `${k}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; };
export const PRESETS = [['today', 'اليوم'], ['yesterday', 'أمس'], ['week', 'هذا الأسبوع'], ['lastweek', 'الأسبوع الماضي'], ['month', 'الشهر الحالي'], ['lastmonth', 'الشهر الماضي'], ['year', 'السنة الحالية'], ['all', 'كل الفترات']];
/** Pure: a preset → { from, to } (weeks start on Saturday, like the Egyptian week). */
export function presetRange(p, today) {
  const sat = addDays(today, -((dow(today) + 1) % 7)); const cur = today.slice(0, 7);
  if (p === 'today') return { from: today, to: today };
  if (p === 'yesterday') return { from: addDays(today, -1), to: addDays(today, -1) };
  if (p === 'week') return { from: sat, to: today };
  if (p === 'lastweek') return { from: addDays(sat, -7), to: addDays(sat, -1) };
  if (p === 'month') return { from: `${cur}-01`, to: today };
  if (p === 'lastmonth') { const e = addDays(`${cur}-01`, -1); return { from: `${e.slice(0, 7)}-01`, to: e }; }
  if (p === 'year') return { from: `${today.slice(0, 4)}-01-01`, to: today };
  return { from: FIRST_DAY, to: today };
}
/** Pure: which server report covers a range — the month it sits in, or the whole period. */
export function reportKeyFor(from, to) { const f = from < FIRST_DAY ? FIRST_DAY : from; return f.slice(0, 7) === to.slice(0, 7) ? f.slice(0, 7) : 'all'; }

// ───────────── the report → flat campaign rows (pure) ─────────────
/** One row per campaign: who / what product / which account / which day it was made / what it brought (null = no numbers yet). */
export function flatten(r) {
  const out = [];
  for (const p of r.people || []) for (const x of p.products || []) for (const c of x.items || []) {
    out.push({ pkey: p.key, person: p.name, linked: p.linked, prodKey: x.key, product: x.name, id: c.id, name: c.name, type: c.type, account: c.accountName || '—', day: dayOf(c.at), orders: c.perf ? c.perf.orders || 0 : null, spend: c.perf ? c.perf.spend || 0 : null });
  }
  return out;
}
const sum = (list) => { let orders = 0, spend = 0, known = 0; for (const c of list) if (c.orders != null) { orders += c.orders; spend += c.spend || 0; known += 1; } return { campaigns: list.length, orders: known ? orders : null, spend: known ? spend : null, cpa: known ? cpaOf(spend, orders) : null }; };
const by = (list, keyFn) => { const m = new Map(); for (const c of list) { const k = keyFn(c); if (!m.has(k)) m.set(k, []); m.get(k).push(c); } return m; };
const SORTS = { orders: ['الأكتر أوردرات', (a, b) => ((b.orders ?? -1) - (a.orders ?? -1)) || ((b.spend ?? 0) - (a.spend ?? 0))], cpa: ['الأقل كوست', (a, b) => ((a.cpa ?? Infinity) - (b.cpa ?? Infinity)) || ((b.orders ?? -1) - (a.orders ?? -1))], spend: ['الأكتر صرف', (a, b) => ((b.spend ?? -1) - (a.spend ?? -1))] };
/** Pure: rows (already filtered) → buyers / products / days, each with totals, sorted. */
export function buildIndex(rows, sortKey = 'orders') {
  const cmp = (SORTS[sortKey] || SORTS.orders)[1];
  const buyers = [...by(rows, (c) => c.pkey).values()].map((l) => ({ key: l[0].pkey, name: l[0].person, linked: l[0].linked, ...sum(l), tests: l.filter((c) => c.type === 'TEST').length, scales: l.filter((c) => c.type === 'SCALE').length,
    products: [...by(l, (c) => c.prodKey).values()].map((pl) => ({ key: pl[0].prodKey, name: pl[0].product, ...sum(pl) })).sort(cmp) })).sort(cmp);
  const products = [...by(rows, (c) => c.prodKey).values()].map((l) => ({ key: l[0].prodKey, name: l[0].product, ...sum(l),
    buyers: [...by(l, (c) => c.pkey).values()].map((bl) => ({ name: bl[0].person, linked: bl[0].linked, ...sum(bl) })).sort(cmp),
    accounts: [...by(l, (c) => c.account).values()].map((al) => ({ name: al[0].account, ...sum(al), buyers: [...new Set(al.map((c) => c.person))] })).sort(cmp) })).sort(cmp);
  const days = [...by(rows, (c) => c.day).values()].map((l) => ({ day: l[0].day, ...sum(l),
    buyers: [...by(l, (c) => c.pkey).values()].map((bl) => ({ name: bl[0].person, linked: bl[0].linked, ...sum(bl), items: bl.slice().sort((a, b) => ((b.orders ?? -1) - (a.orders ?? -1))) })).sort(cmp) })).sort((a, b) => (a.day < b.day ? 1 : -1));
  return { buyers, products, days, total: sum(rows) };
}

// ───────────── view ─────────────
const st = { range: null, buyer: 'all', sort: 'orders', open: false, calFrom: null, calTo: null, calMonth: null, presetLabel: null };
/** The host calls this when the owner picks another month chip: the period / buyer filters start fresh. */
export function resetMonthState() { st.range = null; st.buyer = 'all'; st.open = false; st.presetLabel = null; }

const rail = (cards) => `<div class="bm-railwrap"><button type="button" class="bm-arrow" data-rail="prev" aria-label="اللي قبله">›</button><div class="bm-rail" tabindex="0">${cards}</div><button type="button" class="bm-arrow" data-rail="next" aria-label="اللي بعده">‹</button></div>`;
const stat = (label, value, cls = '') => `<div class="bm-stat ${cls}"><small>${label}</small><b>${value}</b></div>`;
const warn = (b) => (b.linked === false ? ' <small class="bm-warn">(غير مربوط)</small>' : '');
const cardHtml = (name, o, { on = false, attr = '', extra = '', linked } = {}) => `<${attr ? 'button type="button"' : 'div'} class="bm-card ${attr ? '' : 'static'} ${on ? 'on' : ''}" ${attr}><b class="bm-name">${E(name)}${linked === false ? ' <small class="bm-warn">(غير مربوط)</small>' : ''}</b>
  <span class="bm-big">${fmt(o.orders)}<small>أوردر</small></span><span class="bm-sub">كوست <b>${egp(o.cpa)}</b></span><span class="bm-sub">صرف ${egp(o.spend)}</span><span class="bm-sub dim">${o.campaigns} كامبين${extra}</span></${attr ? 'button' : 'div'}>`;
const rowHtml = (name, o, attr) => `<button type="button" class="bm-row" ${attr}><b dir="auto">${E(name)}</b><span>${fmt(o.orders)} <small>أوردر</small></span><span>${egp(o.spend)}</span><span class="cp">${egp(o.cpa)}</span></button>`;

/** Mounts the simple view into `box`. `view` = 'buyer' | 'product' | 'day'. `host.onNeedReport(key)` asks the page to load another month / the whole period. */
export function mountMonth(box, r, view, host = {}) {
  if (ONLY_BUYERS) view = 'buyer';
  const today = r.today; const loadedKey = r.isAll ? 'all' : r.month;
  const loadedFrom = r.isAll ? FIRST_DAY : `${r.month}-01`; const loadedTo = r.isAll || !r.isPast ? today : lastOfMonth(r.month);
  const all = flatten(r);
  const range = st.range && st.range.from <= loadedTo && st.range.to >= loadedFrom ? st.range : null; // a range that does not touch the loaded report waits for the right one
  const inRange = (c) => !range || (c.day >= range.from && c.day <= range.to);
  const rows = all.filter((c) => inRange(c) && (st.buyer === 'all' || c.pkey === st.buyer));
  const buyerNames = [...by(all, (c) => c.pkey).values()].map((l) => [l[0].pkey, l[0].person]).sort((a, b) => a[1].localeCompare(b[1]));
  let idx = buildIndex(rows, st.sort);
  let selBuyer = null, selProduct = null, selDay = null, q = '', more = 10, allRows = false;
  const label = st.presetLabel || (range ? (range.from === range.to ? dlabel(range.from) : `${dm(range.from)} ← ${dm(range.to)}`) : r.isAll ? 'كل الفترات' : monthName(r.month));
  const summary = () => `<div class="bm-sum"><span><b>${fmt(idx.total.campaigns)}</b> كامبين</span><span><b>${fmt(idx.total.orders)}</b> أوردر</span><span><b>${egp(idx.total.spend)}</b> صرف</span><span>كوست <b>${egp(idx.total.cpa)}</b></span></div>`;
  const draw = () => { idx = buildIndex(rows, st.sort); box.innerHTML = (ONLY_BUYERS ? summary() : controls()) + (view === 'product' ? productHtml() : view === 'day' ? dayHtml() : buyerHtml()) + info(); wire(); };

  // ── controls
  const calendar = () => {
    const m = st.calMonth || (st.calTo || today).slice(0, 7); const first = `${m}-01`; const lead = (dow(first) + 1) % 7; const n = Number(lastOfMonth(m).slice(8, 10));
    const cells = []; for (let i = 0; i < lead; i++) cells.push('<i></i>');
    for (let d = 1; d <= n; d++) {
      const day = `${m}-${String(d).padStart(2, '0')}`; const off = day > today || day < FIRST_DAY; const lo = st.calFrom, hi = st.calTo || st.calFrom; const sel = day === st.calFrom || day === st.calTo; const mid = lo && hi && day > lo && day < hi;
      cells.push(`<button type="button" class="bm-day ${sel ? 'sel' : ''} ${mid ? 'mid' : ''} ${day === today ? 'now' : ''}" data-cal="${day}" ${off ? 'disabled' : ''}>${d}</button>`);
    }
    return `<div class="bm-cal"><div class="bm-calhead"><button type="button" data-calnav="-1" aria-label="الشهر اللي قبله">›</button><b>${monthName(m)}</b><button type="button" data-calnav="1" aria-label="الشهر اللي بعده">‹</button></div>
      <div class="bm-calgrid">${['س', 'ح', 'ن', 'ث', 'ر', 'خ', 'ج'].map((x) => `<small>${x}</small>`).join('')}${cells.join('')}</div></div>`;
  };
  const picker = () => `<div class="bm-pop" role="dialog" aria-label="اختيار الفترة"><div class="bm-presets">${PRESETS.map(([k, l]) => `<button type="button" data-preset="${k}">${l}</button>`).join('')}</div>
    <div class="bm-ph">فترة محددة</div><div class="bm-pick"><span class="${st.calFrom && !st.calTo ? 'act' : ''}"><small>من</small>${st.calFrom ? dlabel(st.calFrom) : '—'}</span><span><small>إلى</small>${st.calTo ? dlabel(st.calTo) : '—'}</span></div>${calendar()}
    <button type="button" class="bm-apply" data-apply ${st.calFrom ? '' : 'disabled'}>تطبيق</button></div>`;
  const controls = () => `<div class="bm-controls"><div class="bm-popwrap"><button type="button" class="bm-pill strong" data-popbtn aria-expanded="${st.open}">📅 ${E(label)} <span>▾</span></button>${st.open ? picker() : ''}</div>
    <label class="bm-pill sel">👤 <select id="bmBuyer" aria-label="الميديا باير"><option value="all">كل الميديا بايرز</option>${buyerNames.map(([k, n]) => `<option value="${E(k)}" ${st.buyer === k ? 'selected' : ''}>${E(n)}</option>`).join('')}</select></label>
    <label class="bm-pill sel">⇅ <select id="bmSort" aria-label="الترتيب">${Object.entries(SORTS).map(([k, [l]]) => `<option value="${k}" ${st.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <button type="button" class="bm-pill" data-export>⬇ تصدير</button></div>
    <div class="bm-sum"><span><b>${fmt(idx.total.campaigns)}</b> كامبين</span><span><b>${fmt(idx.total.orders)}</b> أوردر</span><span><b>${egp(idx.total.spend)}</b> صرف</span><span>كوست <b>${egp(idx.total.cpa)}</b></span></div>`;
  const info = () => `<details class="bm-info"><summary>ℹ️ الأرقام دي بتتحسب إزاي؟</summary><p>${E(r.note || '')}</p><p>الأرقام دي لكامبينات الميديا بايرز اللي اتعملت في الفترة المختارة بس (مش كل صرف الفترة — ده في «نظرة سريعة»). الأوردرات هي مشتريات Meta. «حسب اليوم»: الكامبينات اللي اتعملت في اليوم ده ونتايجها من تاني يوم لحد آخر الفترة.</p></details>`;

  // ── views
  const none = '<div class="bm-none">مفيش كامبينات في الفترة دي.</div>';
  function buyerHtml() {
    if (!idx.buyers.length) return none;
    const b = idx.buyers.find((x) => x.key === selBuyer) || idx.buyers[0]; selBuyer = b.key; const list = allRows ? b.products : b.products.slice(0, 8);
    return `${rail(idx.buyers.map((x) => cardHtml(x.name, x, { on: x.key === b.key, attr: `data-buyer="${E(x.key)}"`, linked: x.linked })).join(''))}
      <section class="bm-detail"><h4>منتجات <em>${E(b.name)}</em> <small>${b.products.length} منتج · ${b.tests} تيست · ${b.scales} اسكيل</small></h4><div class="bm-rows">${list.map((p) => rowHtml(p.name, p, ONLY_BUYERS ? 'data-static' : `data-open-product="${E(p.key)}"`)).join('')}</div>
      ${b.products.length > 8 ? `<button type="button" class="bm-more" data-toggle-all>${allRows ? 'عرض أقل' : `عرض كل المنتجات (${b.products.length})`}</button>` : ''}</section>`;
  }
  function productHtml() {
    if (selProduct) {
      const p = idx.products.find((x) => x.key === selProduct);
      if (p) return `<button type="button" class="bm-back" data-back>‹ كل المنتجات</button><h3 class="bm-title" dir="auto">${E(p.name)}</h3><div class="bm-stats">${stat('أوردر', fmt(p.orders))}${stat('صرف', egp(p.spend))}${stat('كوست الأوردر', egp(p.cpa), 'cp')}${stat('كامبينات', fmt(p.campaigns))}</div>
        <h4 class="bm-h">الميديا بايرز اللي اشتغلوا عليه <small>${p.buyers.length}</small></h4>${rail(p.buyers.map((b, i) => cardHtml(b.name, b, { linked: b.linked, extra: i === 0 && p.buyers.length > 1 ? ' · <em class="bm-lead">الأكتر</em>' : '' })).join(''))}
        <h4 class="bm-h">الأكونتات اللي اشتغل عليها <small>${p.accounts.length}</small></h4>${rail(p.accounts.map((a) => cardHtml(a.name, a, { extra: a.buyers.length ? ` · ${E(a.buyers.slice(0, 3).join('، '))}` : '' })).join(''))}`;
    }
    const needle = q.trim().toLowerCase();
    const hit = needle ? idx.products.filter((p) => p.name.toLowerCase().includes(needle) || p.buyers.some((b) => b.name.toLowerCase().includes(needle)) || p.accounts.some((a) => a.name.toLowerCase().includes(needle))) : idx.products;
    const shown = hit.slice(0, more);
    return `<div class="bm-search"><input type="search" id="bmSearch" value="${E(q)}" placeholder="دوّر على منتج، ميديا باير أو أكونت…" aria-label="بحث" /><span>${fmt(hit.length)} منتج</span></div>
      <div class="bm-rows">${shown.map((p) => rowHtml(p.name, p, `data-open-product="${E(p.key)}"`)).join('') || '<div class="bm-none">مفيش منتج بالاسم ده.</div>'}</div>${hit.length > shown.length ? `<button type="button" class="bm-more" data-more>عرض ${Math.min(10, hit.length - shown.length)} كمان (باقي ${fmt(hit.length - shown.length)})</button>` : ''}`;
  }
  function dayHtml() {
    if (!idx.days.length) return none;
    const d = idx.days.find((x) => x.day === selDay) || idx.days.find((x) => x.orders != null) || idx.days[0]; selDay = d.day; // newest day that already has numbers
    return `${rail(idx.days.map((x) => cardHtml(dlabel(x.day), x, { on: x.day === d.day, attr: `data-day="${x.day}"` })).join(''))}
      <section class="bm-detail"><h4>إيه اللي حصل يوم <em>${dlabel(d.day)}</em> <small>${d.campaigns} كامبين</small></h4>
        ${d.buyers.map((b) => `<div class="bm-dbuyer"><div class="bm-dhead"><b>${E(b.name)}${warn(b)}</b><span>${fmt(b.orders)} أوردر · كوست <b class="cp">${egp(b.cpa)}</b> · صرف ${egp(b.spend)}</span></div>
          <div class="bm-rows">${b.items.map((c) => `<div class="bm-row static"><b dir="auto">${E(c.name)}<small> · ${E(c.product)} · ${E(c.account)}${c.type === 'SCALE' ? ' · اسكيل' : c.type === 'TEST' ? ' · تيست' : ''}</small></b><span>${fmt(c.orders)} <small>أوردر</small></span><span>${egp(c.spend)}</span><span class="cp">${egp(c.orders > 0 ? cpaOf(c.spend, c.orders) : null)}</span></div>`).join('')}</div></div>`).join('')}</section>`;
  }

  // ── events
  function applyRange(from, to, text) {
    st.range = { from, to }; st.presetLabel = text || null; st.open = false;
    const need = reportKeyFor(from, to);
    if (need !== loadedKey && host.onNeedReport) { host.onNeedReport(need); return; }
    mountMonth(box, r, view, host);
  }
  function exportCsv() {
    const head = ['اليوم', 'الميديا باير', 'المنتج', 'الأكونت', 'الكامبين', 'النوع', 'أوردر', 'صرف', 'كوست'];
    const lines = [head, ...rows.map((c) => [c.day, c.person, c.product, c.account, c.name, c.type || '', c.orders ?? '', c.spend == null ? '' : Math.round(c.spend), c.orders > 0 ? Math.round(c.spend / c.orders) : ''])];
    const csv = lines.map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' })); a.download = `media-buyers-${range ? `${range.from}_${range.to}` : r.isAll ? 'all' : r.month}.csv`; document.body.appendChild(a); a.click(); a.remove();
  }
  function wire() {
    const keepRail = () => box.querySelector('.bm-rail')?.scrollLeft;
    const restoreRail = (v) => { const rl = box.querySelector('.bm-rail'); if (rl && v != null) rl.scrollLeft = v; };
    box.querySelectorAll('[data-buyer]').forEach((b) => { b.onclick = () => { selBuyer = b.dataset.buyer; allRows = false; const k = keepRail(); draw(); restoreRail(k); }; });
    box.querySelectorAll('[data-day]').forEach((b) => { b.onclick = () => { selDay = b.dataset.day; const k = keepRail(); draw(); restoreRail(k); }; });
    box.querySelectorAll('[data-open-product]').forEach((b) => { b.onclick = () => { selProduct = b.dataset.openProduct; view = 'product'; host.onView?.('product'); draw(); box.scrollIntoView({ block: 'nearest' }); }; });
    box.querySelector('[data-back]')?.addEventListener('click', () => { selProduct = null; draw(); });
    box.querySelector('[data-more]')?.addEventListener('click', () => { more += 10; draw(); });
    box.querySelector('[data-toggle-all]')?.addEventListener('click', () => { allRows = !allRows; draw(); });
    const s = box.querySelector('#bmSearch'); if (s) s.oninput = () => { q = s.value; more = 10; const pos = s.selectionStart; draw(); const n = box.querySelector('#bmSearch'); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch { /* ignore */ } } };
    if (ONLY_BUYERS) { box.querySelectorAll('.bm-railwrap').forEach((w) => { const rl = w.querySelector('.bm-rail'); w.querySelectorAll('[data-rail]').forEach((b) => { b.onclick = () => { const rtl = getComputedStyle(rl).direction === 'rtl'; const dir = (b.dataset.rail === 'next' ? 1 : -1) * (rtl ? -1 : 1); rl.scrollBy({ left: dir * Math.max(220, rl.clientWidth * 0.8), behavior: 'smooth' }); }; }); }); return; }
    box.querySelector('#bmBuyer').onchange = (e) => { st.buyer = e.target.value; mountMonth(box, r, view, host); };
    box.querySelector('#bmSort').onchange = (e) => { st.sort = e.target.value; draw(); };
    box.querySelector('[data-export]').onclick = exportCsv;
    box.querySelector('[data-popbtn]').onclick = () => { st.open = !st.open; if (st.open) { st.calFrom = range?.from || null; st.calTo = range?.to || null; st.calMonth = (range?.to || today).slice(0, 7); } draw(); };
    box.querySelectorAll('[data-preset]').forEach((b) => { b.onclick = () => { const k = b.dataset.preset; const pr = presetRange(k, today); applyRange(pr.from, pr.to, PRESETS.find(([x]) => x === k)[1]); }; });
    box.querySelectorAll('[data-cal]').forEach((b) => { b.onclick = () => { const d = b.dataset.cal; if (!st.calFrom || st.calTo) { st.calFrom = d; st.calTo = null; } else if (d < st.calFrom) { st.calTo = st.calFrom; st.calFrom = d; } else st.calTo = d; draw(); }; });
    box.querySelectorAll('[data-calnav]').forEach((b) => { b.onclick = () => { const [y, m] = st.calMonth.split('-').map(Number); const k = new Date(Date.UTC(y, m - 1 + Number(b.dataset.calnav), 1)).toISOString().slice(0, 7); if (k >= FIRST_DAY.slice(0, 7) && k <= today.slice(0, 7)) { st.calMonth = k; draw(); } }; });
    box.querySelector('[data-apply]')?.addEventListener('click', () => applyRange(st.calFrom, st.calTo || st.calFrom, null));
    box.querySelectorAll('.bm-railwrap').forEach((w) => { const rl = w.querySelector('.bm-rail'); w.querySelectorAll('[data-rail]').forEach((b) => { b.onclick = () => { const rtl = getComputedStyle(rl).direction === 'rtl'; const dir = (b.dataset.rail === 'next' ? 1 : -1) * (rtl ? -1 : 1); rl.scrollBy({ left: dir * Math.max(220, rl.clientWidth * 0.8), behavior: 'smooth' }); }; }); });
  }
  draw();
}
