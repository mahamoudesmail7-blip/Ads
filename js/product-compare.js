// product-compare.js — «قارن المنتج بين الحسابات» (home → أوردرات كل يوم, under the 📦 note).
// The owner types a product name OR a campaign name (like Ads Manager's search box), picks it, and sees the SAME numbers for every ad account it runs in, side by side
// (spend, purchases, cost per purchase, CPM, CTR, CR, frequency, ROAS, profit when costs are known), plus a «إيه الأفضل؟» button that says which account is better and why.
// All numbers come from GET /api/ai-media-buyer/product-compare (read only). Nothing here writes anything.
import { api } from './api-client.js';
import * as UI from './ui-common.js';

const esc = (s) => UI.escapeHtml(String(s ?? ''));
const nf = (n, d = 0) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d }));
const egp = (n) => (n === null || n === undefined ? '—' : `${nf(Math.round(n))}<small>ج</small>`);

// metric rows: key, label, formatter, which direction is better ('hi' | 'lo' | null = just a number)
const ROWS = [
  { k: 'spend', l: 'Amount spent', ar: 'الصرف', f: (v) => egp(v) },
  { k: 'orders', l: 'Results', ar: 'المشتريات', f: (v) => nf(v) },
  { k: 'cpa', l: 'Cost per result', ar: 'الكوست', f: (v) => egp(v), best: 'lo' },
  { k: 'cpm', l: 'CPM', ar: 'سعر الألف ظهور', f: (v) => egp(v), best: 'lo' },
  { k: 'ctr', l: 'CTR', ar: 'نسبة الضغط', f: (v) => (v === null ? '—' : `${nf(v, 2)}%`), best: 'hi' },
  { k: 'cr', l: 'CR', ar: 'نسبة التحويل', f: (v) => (v === null ? '—' : `${nf(v, 2)}%`), best: 'hi' },
  { k: 'frequency', l: 'Frequency', ar: 'التكرار', f: (v) => nf(v, 2), best: 'lo' },
  { k: 'roas', l: 'ROAS', ar: 'العائد على الصرف', f: (v) => (v === null ? '—' : nf(v, 2)), best: 'hi' },
  { k: 'profit', l: 'Profit', ar: 'الربح التقديري', f: (v) => (v === null ? '—' : `<span class="${v < 0 ? 'pc-neg' : 'pc-pos'}">${v < 0 ? '−' : ''}${egp(Math.abs(v))}</span>`), best: 'hi', needs: 'economics' },
];

const PERIODS = [['last7', 'آخر 7 أيام'], ['last30', 'آخر 30 يوم'], ['month', null], ['all', 'كل الفترة']];

/** Mounts the search + comparison into `el`. monthLabel(m) -> "ديسمبر 2026"; getMonth() = the month the home chart is showing (read each time, it changes). */
export function mountProductCompare(el, { getMonth, monthLabel }) {
  if (!el) return;
  const st = { sel: null, period: 'last7', gen: 0, doc: null, showVerdict: false };
  el.innerHTML = `
    <section class="pc">
      <div class="pc-head"><b>🔎 قارن منتج بين الحسابات</b><span>اكتب اسم المنتج أو اسم الحملة، وشوف أرقامه في كل حساب جنب بعض</span></div>
      <div class="pc-search">
        <input type="search" id="pcQ" placeholder="🔍 اسم المنتج أو الحملة… مثلاً Luma-Force" autocomplete="off" aria-label="بحث عن منتج أو حملة">
        <ul class="pc-sug" id="pcSug" role="listbox" hidden></ul>
      </div>
      <div class="pc-out" id="pcOut"></div>
    </section>`;
  const q = el.querySelector('#pcQ'), sug = el.querySelector('#pcSug'), out = el.querySelector('#pcOut');
  const periods = () => PERIODS.map(([k, label]) => `<button type="button" class="pc-chip${st.period === k ? ' is-on' : ''}" data-p="${k}">${esc(label || monthLabel(getMonth()))}</button>`).join('');

  // ---- search ----
  let timer = null, sgen = 0;
  const closeSug = () => { sug.hidden = true; sug.innerHTML = ''; };
  q.addEventListener('input', () => {
    clearTimeout(timer);
    const text = q.value.trim();
    if (text.length < 2) { closeSug(); return; }
    timer = setTimeout(async () => {
      const my = ++sgen;
      let r;
      try { r = await api.get('/api/ai-media-buyer/product-compare/search', { q: text }); } catch { return; }
      if (my !== sgen) return;
      if (!r.items.length) { sug.innerHTML = '<li class="pc-none">مفيش منتج ولا حملة بالاسم ده.</li>'; sug.hidden = false; return; }
      sug.innerHTML = r.items.map((it, i) => `<li role="option" tabindex="0" data-i="${i}"><b>${esc(it.name)}</b><small>${esc(it.sub)}</small></li>`).join('');
      sug.hidden = false;
      sug.querySelectorAll('li[data-i]').forEach((li) => {
        const pick = () => { st.sel = r.items[Number(li.dataset.i)]; st.showVerdict = false; q.value = st.sel.type === 'text' ? st.sel.id : st.sel.name; closeSug(); load(); };
        li.onclick = pick;
        li.onkeydown = (e) => { if (e.key === 'Enter') pick(); };
      });
    }, 250);
  });
  q.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSug(); });
  document.addEventListener('click', (e) => { if (!el.contains(e.target)) closeSug(); });

  // ---- load + render ----
  async function load() {
    if (!st.sel) { out.innerHTML = ''; return; }
    const my = ++st.gen;
    out.innerHTML = `<div class="pc-chips">${periods()}</div><div class="atd-loading"><div class="atd-skel" style="height:190px"></div></div>`;
    wireChips();
    const params = { period: st.period, month: getMonth() };
    if (st.sel.type === 'family') params.family = st.sel.id; else if (st.sel.type === 'text') params.text = st.sel.id; else params.productId = st.sel.id;
    let r;
    try { r = await api.get('/api/ai-media-buyer/product-compare', params); }
    catch (e) { if (my === st.gen) out.innerHTML = `<div class="pc-chips">${periods()}</div><span class="atd-err">⚠️ تعذّر التحميل: ${esc(e.message || '')}</span>`; wireChips(); return; }
    if (my !== st.gen) return;
    st.doc = r;
    render();
  }
  function wireChips() {
    out.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => { if (st.period === b.dataset.p) return; st.period = b.dataset.p; load(); }; });
  }

  function render() {
    const r = st.doc;
    const accts = r.accounts;
    const head = `<div class="pc-chips">${periods()}</div>`;
    if (!accts.length) {
      out.innerHTML = `${head}<div class="pc-empty"><b>${esc(r.name)}</b><br>مفيش صرف ولا أوردرات للمنتج ده في الفترة دي (${esc(r.window.from)} → ${esc(r.window.to)}). جرّب فترة أطول.</div>`;
      wireChips();
      return;
    }
    const judged = new Set(r.verdict.ranking.filter((x) => x.judged).map((x) => x.id));
    const winner = r.verdict.winnerId || null;
    const cols = [...accts, { ...r.totals, id: '_all', name: 'الكل', total: true }];
    const rows = ROWS.filter((row) => row.needs !== 'economics' || r.economics.available);
    const cell = (row, a, tone) => `<td class="${tone}${a.total ? ' pc-all' : ''}">${row.f(a[row.k])}</td>`;
    const body = rows.map((row) => {
      let bestV = null;
      if (row.best && judged.size >= 2) {
        const vals = accts.filter((a) => judged.has(a.id) && a[row.k] !== null && a[row.k] !== undefined).map((a) => a[row.k]);
        if (vals.length >= 2 && Math.max(...vals) !== Math.min(...vals)) {
          bestV = row.best === 'hi' ? Math.max(...vals) : Math.min(...vals);
        }
      }
      const tone = (a) => (!a.total && judged.has(a.id) && bestV !== null ? (a[row.k] === bestV ? 'pc-best' : '') : '');
      return `<tr><th scope="row"><b>${row.l}</b><small>${row.ar}</small></th>${cols.map((a) => cell(row, a, tone(a))).join('')}</tr>`;
    }).join('');
    const thead = cols.map((a) => `<th class="${a.total ? 'pc-all' : ''}${a.id === winner ? ' pc-win' : ''}">${a.id === winner ? '<i aria-hidden="true">👑</i>' : ''}${esc(a.name)}${a.total ? '' : `<small>${a.campaigns} ${a.campaigns === 1 ? 'حملة' : 'حملات'}</small>`}</th>`).join('');
    const fromTo = `<bdi dir="ltr">${esc(r.window.from)} → ${esc(r.window.to)}</bdi>`;
    out.innerHTML = `
      ${head}
      <div class="pc-title"><b>${esc(r.name)}</b>
        <span>شغال على <em>${accts.length}</em> ${accts.length === 1 ? 'حساب' : 'حسابات'} · <em>${r.totals.campaigns}</em> حملة · ${fromTo}</span></div>
      <div class="pc-scroll"><table class="pc-table"><thead><tr><th></th>${thead}</tr></thead><tbody>${body}</tbody></table></div>
      <div class="pc-actions">
        <button type="button" class="pc-best-btn" id="pcBest" aria-expanded="${st.showVerdict}">⭐ إيه الأفضل؟</button>
        <span class="atd-note">${esc(r.note)}${r.economics.available ? '' : ' الربح مش ظاهر: تكلفة المنتج مش متسجّلة.'}</span>
      </div>
      <div class="pc-verdict" id="pcVerdict" ${st.showVerdict ? '' : 'hidden'}>${verdictHtml(r.verdict)}</div>`;
    wireChips();
    out.querySelector('#pcBest').onclick = (e) => {
      st.showVerdict = !st.showVerdict;
      const v = out.querySelector('#pcVerdict');
      v.hidden = !st.showVerdict;
      e.currentTarget.setAttribute('aria-expanded', String(st.showVerdict));
      if (st.showVerdict) v.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
  }

  function verdictHtml(v) {
    const list = (arr) => (arr.length ? `<ul>${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');
    const cls = v.status === 'OK' ? 'ok' : 'info';
    return `
      <div class="pc-v ${cls}">
        <div class="pc-v-head">${v.status === 'OK' ? '🏆' : 'ℹ️'} <b>${esc(v.headline)}</b></div>
        ${v.reasons.length ? `<div class="pc-v-sub">ليه؟</div>${list(v.reasons)}` : ''}
        ${v.driver ? `<div class="pc-v-driver">السبب الأكبر في الفرق: <b>${esc(v.driver)}</b></div>` : ''}
        ${v.cautions.length ? `<div class="pc-v-sub warn">⚠️ خد بالك</div>${list(v.cautions)}` : ''}
      </div>`;
  }
}
