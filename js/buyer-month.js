// buyer-month.js — the SIMPLE month / whole-period view of «شغل الميديا بايرز» (opened from the «الشهر» tab of the home page).
// Two ways in, nothing crowded: (1) by media buyer — a slider of buyers, tap one to see his products; (2) by product — search / pick ONE product and see its numbers,
// every media buyer who ran it and every ad account it ran on, each as a slider. Presentation only: every number comes from the report the server already built
// (GET /api/ai-media-buyer/buyer-activity/report), nothing is recalculated here except adding the same campaign numbers together another way.
import * as UI from './ui-common.js';

const E = UI.escapeHtml;
const fmt = (n) => (n == null ? '—' : Math.round(Number(n)).toLocaleString('en-US'));
const egp = (n) => (n == null ? '—' : `${fmt(n)} ج`);
const cpaOf = (spend, orders) => (orders > 0 ? spend / orders : null);

/** Pure: the report turned into two lists — media buyers (with their products) and products (with their buyers AND their ad accounts). Orders/spend are null when no campaign had data yet. */
export function buildIndex(r) {
  const buyers = []; const prods = new Map();
  for (const p of r.people || []) {
    if (p.idle) continue;
    const b = { key: p.key, name: p.name, linked: p.linked, campaigns: p.totals.campaigns, tests: p.totals.tests, scales: p.totals.scales, orders: p.totals.orders, spend: p.totals.spend, cpa: p.totals.cpa, products: [] };
    for (const x of p.products) {
      b.products.push({ key: x.key, name: x.name, campaigns: x.campaigns, orders: x.orders, spend: x.spendKnown ? x.spend : null, cpa: x.cpa });
      const row = prods.get(x.key) || { key: x.key, name: x.name, campaigns: 0, orders: 0, spend: 0, known: 0, buyers: [], accounts: new Map() };
      row.campaigns += x.campaigns; if (x.spendKnown) { row.orders += x.orders || 0; row.spend += x.spend || 0; row.known += 1; }
      row.buyers.push({ name: p.name, linked: p.linked, campaigns: x.campaigns, orders: x.spendKnown ? (x.orders || 0) : null, spend: x.spendKnown ? x.spend : null, cpa: x.cpa });
      for (const c of x.items || []) {
        const a = row.accounts.get(c.accountName) || { name: c.accountName, campaigns: 0, orders: 0, spend: 0, known: 0, buyers: new Set() };
        a.campaigns += 1; a.buyers.add(p.name); if (c.perf) { a.orders += c.perf.orders || 0; a.spend += c.perf.spend || 0; a.known += 1; }
        row.accounts.set(c.accountName, a);
      }
      prods.set(x.key, row);
    }
    b.products.sort((a, c) => ((c.orders ?? -1) - (a.orders ?? -1)) || ((c.spend ?? 0) - (a.spend ?? 0)));
    buyers.push(b);
  }
  buyers.sort((a, c) => ((c.orders ?? -1) - (a.orders ?? -1)) || ((c.spend ?? 0) - (a.spend ?? 0)));
  const sortBy = (a, c) => ((c.orders ?? -1) - (a.orders ?? -1)) || ((c.spend ?? 0) - (a.spend ?? 0));
  const products = [...prods.values()].map((p) => ({
    key: p.key, name: p.name, campaigns: p.campaigns, orders: p.known ? p.orders : null, spend: p.known ? p.spend : null, cpa: p.known ? cpaOf(p.spend, p.orders) : null,
    buyers: p.buyers.sort(sortBy),
    accounts: [...p.accounts.values()].map((a) => ({ name: a.name, campaigns: a.campaigns, orders: a.known ? a.orders : null, spend: a.known ? a.spend : null, cpa: a.known ? cpaOf(a.spend, a.orders) : null, buyers: [...a.buyers] })).sort(sortBy),
  })).sort(sortBy);
  return { buyers, products };
}

const rail = (cards) => `<div class="bm-railwrap"><button type="button" class="bm-arrow" data-rail="prev" aria-label="اللي قبله">›</button><div class="bm-rail" tabindex="0">${cards}</div><button type="button" class="bm-arrow" data-rail="next" aria-label="اللي بعده">‹</button></div>`;
const stat = (label, value, cls = '') => `<div class="bm-stat ${cls}"><small>${label}</small><b>${value}</b></div>`;
const tag = (b) => (b.linked === false ? ' <small class="bm-warn">(غير مربوط)</small>' : '');

function buyerCard(b, on) {
  return `<button type="button" class="bm-card ${on ? 'on' : ''}" data-buyer="${E(b.key)}"><b class="bm-name">${E(b.name)}${tag(b)}</b>
    <span class="bm-big">${fmt(b.orders)}<small>أوردر</small></span><span class="bm-sub">كوست <b>${egp(b.cpa)}</b></span><span class="bm-sub">صرف ${egp(b.spend)}</span><span class="bm-sub dim">${b.campaigns} كامبين</span></button>`;
}
function simpleCard(name, o, extra = '') {
  return `<div class="bm-card static"><b class="bm-name">${E(name)}${o.linked === false ? ' <small class="bm-warn">(غير مربوط)</small>' : ''}</b>
    <span class="bm-big">${fmt(o.orders)}<small>أوردر</small></span><span class="bm-sub">كوست <b>${egp(o.cpa)}</b></span><span class="bm-sub">صرف ${egp(o.spend)}</span><span class="bm-sub dim">${o.campaigns} كامبين${extra}</span></div>`;
}

/** Mounts the simple view into `box`. `view` = 'buyer' | 'product'. */
export function mountMonth(box, r, view) {
  const idx = buildIndex(r);
  let selBuyer = idx.buyers[0]?.key ?? null; let selProduct = null; let q = ''; let more = 10; let allRows = false;
  const draw = () => { box.innerHTML = view === 'product' ? productHtml() : buyerHtml(); wire(); };

  const summary = () => `<div class="bm-sum"><span><b>${fmt(r.totals.campaigns)}</b> كامبين</span><span><b>${fmt(r.totals.orders)}</b> أوردر</span><span><b>${egp(r.totals.spend)}</b> صرف</span><span>كوست <b>${egp(r.totals.cpa)}</b></span></div>`;
  const info = () => `<details class="bm-info"><summary>ℹ️ الأرقام دي بتتحسب إزاي؟</summary><p>${E(r.note || '')}</p><p>الأرقام دي لكامبينات الميديا بايرز اللي اتعملت في الفترة دي بس (مش كل صرف الشهر — ده في «نظرة سريعة»). الأوردرات هي مشتريات Meta.</p></details>`;

  function buyerHtml() {
    if (!idx.buyers.length) return `${summary()}<div class="bm-none">مفيش بيانات في الفترة دي.</div>${info()}`;
    const b = idx.buyers.find((x) => x.key === selBuyer) || idx.buyers[0];
    const rows = allRows ? b.products : b.products.slice(0, 8);
    return `${summary()}${rail(idx.buyers.map((x) => buyerCard(x, x.key === b.key)).join(''))}
      <section class="bm-detail"><h4>منتجات <em>${E(b.name)}</em> <small>${b.products.length} منتج · ${b.tests} تيست · ${b.scales} اسكيل</small></h4>
        <div class="bm-rows">${rows.map((p) => `<button type="button" class="bm-row" data-open-product="${E(p.key)}" title="تفاصيل المنتج"><b dir="auto">${E(p.name)}</b><span>${fmt(p.orders)} <small>أوردر</small></span><span>${egp(p.spend)}</span><span class="cp">${egp(p.cpa)}</span></button>`).join('')}</div>
        ${b.products.length > 8 ? `<button type="button" class="bm-more" data-toggle-all>${allRows ? 'عرض أقل' : `عرض كل المنتجات (${b.products.length})`}</button>` : ''}</section>${info()}`;
  }

  function productHtml() {
    if (selProduct) {
      const p = idx.products.find((x) => x.key === selProduct);
      if (p) return `<button type="button" class="bm-back" data-back>‹ كل المنتجات</button><h3 class="bm-title" dir="auto">${E(p.name)}</h3>
        <div class="bm-stats">${stat('أوردر', fmt(p.orders))}${stat('صرف', egp(p.spend))}${stat('كوست الأوردر', egp(p.cpa), 'cp')}${stat('كامبينات', fmt(p.campaigns))}</div>
        <h4 class="bm-h">الميديا بايرز اللي اشتغلوا عليه <small>${p.buyers.length}</small></h4>${rail(p.buyers.map((b, i) => simpleCard(b.name, b, i === 0 && p.buyers.length > 1 ? ' · <em class="bm-lead">الأكتر</em>' : '')).join(''))}
        <h4 class="bm-h">الأكونتات اللي اشتغل عليها <small>${p.accounts.length}</small></h4>${rail(p.accounts.map((a) => simpleCard(a.name, a, a.buyers.length ? ` · ${E(a.buyers.slice(0, 3).join('، '))}` : '')).join(''))}${info()}`;
    }
    const needle = q.trim().toLowerCase();
    const hit = needle ? idx.products.filter((p) => p.name.toLowerCase().includes(needle) || p.buyers.some((b) => b.name.toLowerCase().includes(needle)) || p.accounts.some((a) => a.name.toLowerCase().includes(needle))) : idx.products;
    const shown = hit.slice(0, more);
    return `${summary()}<div class="bm-search"><input type="search" id="bmSearch" value="${E(q)}" placeholder="دوّر على منتج، ميديا باير أو أكونت…" aria-label="بحث" /><span>${fmt(hit.length)} منتج</span></div>
      <div class="bm-rows">${shown.map((p) => `<button type="button" class="bm-row" data-open-product="${E(p.key)}"><b dir="auto">${E(p.name)}</b><span>${fmt(p.orders)} <small>أوردر</small></span><span>${egp(p.spend)}</span><span class="cp">${egp(p.cpa)}</span></button>`).join('') || '<div class="bm-none">مفيش منتج بالاسم ده.</div>'}</div>
      ${hit.length > shown.length ? `<button type="button" class="bm-more" data-more>عرض ${Math.min(10, hit.length - shown.length)} كمان (باقي ${fmt(hit.length - shown.length)})</button>` : ''}${info()}`;
  }

  function wire() {
    box.querySelectorAll('[data-buyer]').forEach((b) => { b.onclick = () => { selBuyer = b.dataset.buyer; allRows = false; const keep = box.querySelector('.bm-rail')?.scrollLeft; draw(); const rl = box.querySelector('.bm-rail'); if (rl && keep != null) rl.scrollLeft = keep; }; });
    box.querySelectorAll('[data-open-product]').forEach((b) => { b.onclick = () => { selProduct = b.dataset.openProduct; view = 'product'; draw(); box.scrollIntoView({ block: 'nearest' }); }; });
    box.querySelector('[data-back]')?.addEventListener('click', () => { selProduct = null; draw(); });
    box.querySelector('[data-more]')?.addEventListener('click', () => { more += 10; draw(); });
    box.querySelector('[data-toggle-all]')?.addEventListener('click', () => { allRows = !allRows; draw(); });
    const s = box.querySelector('#bmSearch'); if (s) s.oninput = () => { q = s.value; more = 10; const pos = s.selectionStart; draw(); const n = box.querySelector('#bmSearch'); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch { /* ignore */ } } };
    box.querySelectorAll('.bm-railwrap').forEach((w) => { const rl = w.querySelector('.bm-rail'); w.querySelectorAll('[data-rail]').forEach((b) => { b.onclick = () => { const rtl = getComputedStyle(rl).direction === 'rtl'; const dir = (b.dataset.rail === 'next' ? 1 : -1) * (rtl ? -1 : 1); rl.scrollBy({ left: dir * Math.max(220, rl.clientWidth * 0.8), behavior: 'smooth' }); }; }); });
  }
  draw();
}
