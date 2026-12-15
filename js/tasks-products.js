// «المنتجات / منتجاتي» — who answers for which product. The owner account hands products out (by number, then one by one); a media buyer sees only their own.
import { api } from './api-client.js';
import * as UI from './ui-common.js';

const API = '/api/daily-tasks/products';
const TEAM = '/api/daily-tasks/team';
let teamChanged = null; // the tasks page reloads its own copy of the team
const E = UI.escapeHtml;
const st = { preset: 'last30', scope: 'all', who: 'ALL', q: '', counts: {}, data: null, timer: null, loading: false, sel: new Set(), team: null, newName: '', newUser: '' };
const num = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');
const money = (n) => (n === null || n === undefined ? '—' : `${num(n)} ج`);
const PERIODS = [['today', 'النهارده'], ['last7', 'آخر 7 أيام'], ['last30', 'آخر 30 يوم']];
const opts = (list, sel) => list.map(([v, l]) => `<option value="${E(v)}" ${v === sel ? 'selected' : ''}>${E(l)}</option>`).join('');

/** Running = it has a campaign switched on now (or spend, when Meta could not be asked). */
const running = (r) => (r.activeCampaigns === null ? r.spend > 0 : r.activeCampaigns > 0);
const scoped = () => st.data.rows.filter((r) => (st.scope === 'out' ? r.out : !r.out && (st.scope === 'all' || running(r))));
/** Every ticked product (a search or a filter does not untick) — all the buttons act on these. */
const ticked = () => st.data.rows.filter((r) => st.sel.has(r.key)).map((r) => r.key);
/** What gets handed out: the ticked products if there are any, otherwise everything in the distribution. */
const picking = () => st.scope !== 'out' && ticked().length > 0;
const pool = () => (picking() ? st.data.rows.filter((r) => st.sel.has(r.key)) : st.data.rows.filter((r) => !r.out && (st.scope !== 'running' || running(r))));
const hint = () => { const n = pool().length; return picking() ? `${num(n)} منتج متعلّم هيتوزعوا · الباقي (${num(st.data.rows.length - n)}) هيتستبعد` : `${num(n)} منتج معروض · ${num(pool().filter((r) => !r.ownerId).length)} من غير مسؤول`; };
const listed = () => scoped().filter((r) => (st.who === 'ALL' || (st.who === 'NONE' ? !r.ownerId : r.ownerId === st.who)) && (!st.q || `${r.name} ${r.id}`.toLowerCase().includes(st.q.toLowerCase())));

export function paintProducts(body, { onTeamChange } = {}) {
  teamChanged = onTeamChange || null;
  let root = body.querySelector('#poRoot');
  if (!root) { body.innerHTML = '<div id="poRoot"></div>'; root = body.querySelector('#poRoot'); wire(root); st.data = null; }
  if (st.data) render(root); else load(root);
}

async function load(root) {
  if (st.loading) return;
  st.loading = true; clearTimeout(st.timer);
  if (!st.data) root.innerHTML = '<div class="dtk-empty">بحمّل المنتجات…</div>';
  try {
    const data = await api.get(API, { preset: st.preset });
    if (data.pending) {
      root.innerHTML = '<div class="dtk-empty">⏳ بنحسب أرقام المنتجات… أول مرة ممكن تاخد دقيقة أو اتنين، وبتظهر لوحدها.</div>';
      st.timer = setTimeout(() => { if (root.isConnected) load(root); }, 5000);
    } else { if (data.admin) await loadTeam(); st.data = data; render(root); }
  } catch (e) { root.innerHTML = `<div class="dtk-empty">${E(e.message || 'مقدرتش أحمّل المنتجات.')}</div>`; }
  st.loading = false;
}

/** Who is in the team and which accounts can be linked — only the manager needs it. */
async function loadTeam() { try { st.team = await api.get(TEAM); } catch { st.team = null; } }

const ROLE_AR = { ADMIN: 'مدير النظام', MANAGER: 'مدير', EMPLOYEE: 'موظف' };
const NEW_PERSON = '__new';

/** A new person: picked from the people who already have an account on the system (or, if they have none, just a name). */
function addCard() {
  const holderOf = (u) => (st.team?.team || []).find((m) => m.active !== false && m.userId === u.id); // who already uses this account
  const users = st.team?.users || [];
  return `<div class="po-person po-add"><b>ضيف شخص</b>
    <select id="poNewUser">${opts([['', !st.team ? 'تعذّر تحميل المستخدمين' : 'عايز تضيف مين؟ اختار…'], ...users.map((u) => [String(u.id), `${u.name} (${ROLE_AR[u.role] || u.role})${holderOf(u) ? ` — مربوط بـ ${holderOf(u).name}` : ''}`]), [NEW_PERSON, 'شخص من غير حساب (اكتب اسمه)']], st.newUser)}</select>
    ${st.newUser === NEW_PERSON ? `<input id="poNewName" placeholder="اسمه" value="${E(st.newName)}">` : ''}
    <button class="dx-btn" data-po="add">➕ ضيفه</button></div>`;
}

const totals = (rows) => { const spend = rows.reduce((s, r) => s + r.spend, 0), orders = rows.reduce((s, r) => s + r.orders, 0); return { spend, orders, cpa: orders && spend ? spend / orders : null }; };

function splitCard(d) {
  const have = (id) => st.data.rows.filter((r) => r.ownerId === id).length;
  const typed = d.members.reduce((s, m) => s + (Number(st.counts[m.id] ?? have(m.id)) || 0), 0);
  return `<div class="dx-card po-split"><header><h3>كل ميديا باير مسؤول عن كام منتج؟</h3><span class="po-hint" id="poHint">${hint()}</span></header>
    <div class="po-people">${d.members.map((m) => `<div class="po-person"><div class="po-top"><b>${E(m.name)}</b><button type="button" class="po-x" data-po="remove" data-id="${E(m.id)}" title="شيله من الفريق">✕ شيل</button></div><small>معاه ${num(have(m.id))} منتج</small>
      <input type="number" min="0" inputmode="numeric" data-po-count="${E(m.id)}" value="${E(String(st.counts[m.id] ?? have(m.id)))}">
      ${m.linked ? '' : '<em>حسابه مش مربوط، مش هيشوف منتجاته</em>'}</div>`).join('')}${addCard()}</div>
    <div class="po-actions"><span>المجموع اللي كتبته: <b id="poTyped">${num(typed)}</b> من <b id="poPool">${num(pool().length)}</b></span>
      <button class="dx-btn" data-po="even">قسّم بالتساوي</button><button class="dx-btn primary" data-po="split">وزّع بالعدد ده</button></div></div>`;
}

function render(root) {
  const d = st.data;
  if (!d.admin && !d.linked) { root.innerHTML = '<div class="dtk-empty">حسابك لسه مش مربوط بميديا باير.<br><small>كلّم المدير يربطه من تبويب «الفريق».</small></div>'; return; }
  const rows = listed(), t = totals(rows), nameOf = new Map(d.members.map((m) => [m.id, m.name]));
  const whoOpts = [['ALL', 'كل المسؤولين'], ['NONE', 'من غير مسؤول'], ...d.members.map((m) => [m.id, m.name])];
  const tiles = [['عدد المنتجات', num(rows.length)], ['صرف الإعلانات', money(t.spend)], ['الأوردرات', num(t.orders)], ['CPA', money(t.cpa)]];
  const keepQ = document.activeElement && document.activeElement.id === 'poQ'; const caret = keepQ ? document.activeElement.selectionStart : 0;
  const outCount = d.rows.filter((r) => r.out).length, on = ticked();
  const scopes = [['all', 'كل المنتجات اللي عليها حركة'], ['running', 'الشغالة دلوقتي بس'], ...(d.admin ? [['out', `اللي اتحذف (${outCount})`]] : [])];
  const bulk = !d.admin ? '' : `<div class="po-bulk"><span>علّم على اللي هيتوزع ودوس «قسّم بالتساوي» فوق · <b id="poTicked">${num(on.length)}</b> متعلّم</span>
      ${st.scope === 'out' ? '<button class="dx-btn primary" data-po="back" data-bulk>رجّعها للتوزيع</button>' : '<button class="dx-btn danger" data-po="out" data-bulk>احذف المتعلّمين</button>'}
      <select data-po-give data-bulk>${opts([['', 'سلّمها لـ…'], ...d.members.map((m) => [m.id, m.name])], '')}</select></div>`;
  root.innerHTML = `${d.admin ? splitCard(d) : ''}
    <div class="po-tiles">${tiles.map(([l, v]) => `<div class="dx-card"><small>${l}</small><b>${v}</b></div>`).join('')}</div>
    <div class="dx-card"><div class="po-tools">
      <input id="poQ" placeholder="ابحث باسم المنتج أو رقمه…" value="${E(st.q)}">
      <select data-po-sel="preset">${opts(PERIODS, st.preset)}</select>
      <select data-po-sel="scope">${opts(scopes, st.scope)}</select>
      ${d.admin ? `<select data-po-sel="who">${opts(whoOpts, st.who)}</select>` : ''}
    </div>${bulk}
    ${rows.length ? `<div class="po-scroll"><table class="po-table"><thead><tr>${d.admin ? `<th><input type="checkbox" data-po-all title="علّم على الكل" ${on.length && on.length === rows.length ? 'checked' : ''}></th><th>${st.scope === 'out' ? 'رجّع' : 'حذف'}</th>` : ''}<th>المنتج</th><th>ID</th><th>صرف</th><th>أوردرات</th><th>CPA</th><th>حملات نشطة</th>${d.admin ? '<th>المسؤول</th>' : ''}</tr></thead><tbody>
      ${rows.map((r) => `<tr>${d.admin ? `<td><input type="checkbox" data-po-tick="${E(r.key)}" ${st.sel.has(r.key) ? 'checked' : ''}></td><td>${r.out ? `<button type="button" class="po-del back" data-po-one="${E(r.key)}" title="رجّعه للقايمة">↩ رجّعه</button>` : `<button type="button" class="po-del" data-po-one="${E(r.key)}" title="خلص، احذفه من القايمة">🗑 حذف</button>`}</td>` : ''}<td class="po-name" title="${E(r.name)}">${E(r.name)}</td><td>${E(String(r.id ?? '—'))}</td><td>${money(r.spend)}</td><td>${num(r.orders)}</td><td>${money(r.cpa)}</td><td>${r.activeCampaigns === null ? '—' : num(r.activeCampaigns)}</td>
        ${d.admin ? `<td><select data-po-owner="${E(r.key)}" class="${r.ownerId ? '' : 'none'}">${opts([['', '— من غير مسؤول —'], ...d.members.map((m) => [m.id, nameOf.get(m.id)])], r.ownerId || '')}</select></td>` : ''}</tr>`).join('')}
    </tbody></table></div>` : `<div class="dtk-empty">${d.admin ? 'مفيش منتجات بالفلتر ده.' : 'لسه مفيش منتجات متسلّمالك.'}</div>`}</div>`;
  syncBulk(root);
  if (keepQ) { const q = root.querySelector('#poQ'); q.focus(); try { q.setSelectionRange(caret, caret); } catch { /* ignore */ } }
}

/** Ticking does not redraw the list (the page would jump): only the counter and the buttons follow. */
function syncBulk(root) {
  const n = ticked().length, out = root.querySelector('#poTicked');
  if (out) out.textContent = num(n);
  const h = root.querySelector('#poHint'), p = root.querySelector('#poPool');
  if (h) h.textContent = hint();
  if (p) p.textContent = num(pool().length);
  root.querySelectorAll('[data-bulk]').forEach((el) => { el.disabled = !n; });
}

async function changeTeam(root, work, okMsg) {
  try {
    await work(); UI.toast(okMsg); st.counts = {};
    await loadTeam(); st.data = await api.get(API, { preset: st.preset });
    teamChanged?.();
  } catch (e) { UI.toast(e.message || 'حصلت مشكلة', 'error'); }
  render(root);
}

async function save(root, path, body, okMsg) {
  try { const r = await api.post(`${API}/${path}`, body); UI.toast(okMsg(r)); st.counts = {}; st.sel.clear(); st.data = await api.get(API, { preset: st.preset }); }
  catch (e) { UI.toast(e.message || 'حصلت مشكلة', 'error'); }
  render(root);
}

/** One product, one click: the row moves at once, the server is told behind it; a refusal puts it back. */
async function toggleOne(root, key) {
  const r = st.data.rows.find((x) => x.key === key); if (!r) return;
  const before = { out: !!r.out, ownerId: r.ownerId };
  const out = !before.out;
  r.out = out; if (out) r.ownerId = null;
  st.sel.delete(key); st.counts = {};
  render(root);
  try {
    await api.post(`${API}/out`, { keys: [key], out });
    UI.toast(out ? `اتحذف: ${r.name} — ترجّعه من «اللي اتحذف»` : `رجع: ${r.name}`);
  } catch (e) { r.out = before.out; r.ownerId = before.ownerId; UI.toast(e.message || 'مقدرتش أحذفه', 'error'); render(root); }
}

function wire(root) {
  root.addEventListener('click', (e) => {
    const one = e.target.closest('[data-po-one]'); if (one) return toggleOne(root, one.dataset.poOne);
    const b = e.target.closest('[data-po]'); if (!b) return;
    const d = st.data;
    if (b.dataset.po === 'out' || b.dataset.po === 'back') {
      const keys = ticked(), out = b.dataset.po === 'out';
      if (!keys.length || (out && !confirm(`تحذف ${keys.length} منتج من القايمة؟\nهيتشالوا من المسؤولين عنهم، وتقدر ترجّعهم من «اللي اتحذف».`))) return;
      return save(root, 'out', { keys, out }, (r) => (out ? `${r.changed} منتج اتحذف` : `${r.changed} منتج رجع`));
    }
    if (b.dataset.po === 'add') {
      const account = st.newUser && st.newUser !== NEW_PERSON ? (st.team?.users || []).find((u) => String(u.id) === st.newUser) : null;
      const name = account ? account.name : st.newName.trim(), userId = account ? account.id : null;
      if (!st.newUser) return UI.toast('اختار الشخص اللي عايز تضيفه.', 'error');
      if (!name) return UI.toast('اكتب اسم الشخص.', 'error');
      const holder = account ? (st.team?.team || []).find((m) => m.active !== false && m.userId === account.id) : null;
      if (holder && !confirm(`حساب ${account.name} مربوط بـ ${holder.name} حاليًا.\nتفكّ ربطه منه وتضيفه كشخص لوحده؟\n(${holder.name} بيفضل في الفريق بمنتجاته، بس من غير حساب.)`)) return;
      return changeTeam(root, async () => {
        if (holder) await api.patch(`${TEAM}/${holder.id}`, { userId: null });
        await api.post(TEAM, { name, userId });
        st.newName = ''; st.newUser = '';
      }, `${name} اتضاف`);
    }
    if (b.dataset.po === 'remove') {
      const who = d.members.find((m) => m.id === b.dataset.id), held = d.rows.filter((r) => r.ownerId === b.dataset.id).length;
      if (!who || !confirm(`تشيل ${who.name} من الفريق؟\nمنتجاته (${held}) هترجع من غير مسؤول، ومهامه المفتوحة هتروح للباقيين.`)) return;
      if (st.who === who.id) st.who = 'ALL';
      return changeTeam(root, () => api.delete(`${TEAM}/${who.id}`), `${who.name} اتشال`);
    }
    if (b.dataset.po === 'even') {
      const n = pool().length, each = Math.floor(n / d.members.length), extra = n % d.members.length;
      st.counts = Object.fromEntries(d.members.map((m, i) => [m.id, each + (i < extra ? 1 : 0)])); return render(root);
    }
    const counts = Object.fromEntries([...root.querySelectorAll('[data-po-count]')].map((i) => [i.dataset.poCount, i.value]));
    const keys = [...pool()].sort((a, c) => c.spend - a.spend || c.orders - a.orders).map((r) => r.key);
    const only = picking(), exclude = only ? d.rows.filter((r) => !st.sel.has(r.key)).map((r) => r.key) : undefined;
    const typed = Object.values(counts).reduce((s, v) => s + (Number(v) || 0), 0), short = keys.length - typed;
    const ask = only ? `توزّع الـ${keys.length} منتج المتعلّمين بس؟\nوالباقي (${exclude.length}) هيتشالوا من التوزيع، وتقدر ترجّعهم من «اللي اتحذف».` : `توزّع المنتجات المعروضة (${keys.length}) بالأعداد دي؟`;
    if (!confirm(`${ask}${short > 0 ? `\n⚠️ الأعداد أقل من المنتجات، هيفضل ${short} من غير مسؤول.` : ''}`)) return;
    save(root, 'split', { keys, counts, exclude }, (r) => `اتوزّع ${r.assigned} منتج${r.excluded ? ` · ${r.excluded} اتحذفوا` : ''}${r.left ? ` · ${r.left} من غير مسؤول` : ''}`);
  });
  root.addEventListener('change', (e) => {
    const tick = e.target.closest('[data-po-tick]');
    if (tick) { st.sel[tick.checked ? 'add' : 'delete'](tick.dataset.poTick); return syncBulk(root); }
    if (e.target.closest('[data-po-all]')) { const all = e.target.checked; for (const r of listed()) st.sel[all ? 'add' : 'delete'](r.key); root.querySelectorAll('[data-po-tick]').forEach((c) => { c.checked = all; }); return syncBulk(root); }
    const give = e.target.closest('[data-po-give]');
    if (give) {
      const keys = ticked(), who = st.data.members.find((m) => m.id === give.value);
      if (!who || !keys.length || !confirm(`تسلّم ${keys.length} منتج لـ ${who.name}؟`)) { give.value = ''; return; }
      return save(root, 'owner', { keys, memberId: who.id }, (r) => `${r.changed} منتج مع ${who.name}`);
    }
    if (e.target.id === 'poNewUser') { st.newUser = e.target.value; return render(root); }
    const sel = e.target.closest('[data-po-sel]');
    if (sel) { st[sel.dataset.poSel] = sel.value; if (sel.dataset.poSel === 'preset') { st.data = null; st.counts = {}; return load(root); } if (sel.dataset.poSel === 'scope') { st.counts = {}; st.sel.clear(); } return render(root); }
    const own = e.target.closest('[data-po-owner]');
    if (own) save(root, 'owner', { keys: [own.dataset.poOwner], memberId: own.value || null }, () => 'اتسجّل');
  });
  root.addEventListener('input', (e) => {
    if (e.target.id === 'poNewName') { st.newName = e.target.value; return; }
    const c = e.target.closest('[data-po-count]');
    if (c) { st.counts[c.dataset.poCount] = c.value; const out = root.querySelector('#poTyped'); if (out) out.textContent = num([...root.querySelectorAll('[data-po-count]')].reduce((s, i) => s + (Number(i.value) || 0), 0)); return; }
    if (e.target.id === 'poQ') { st.q = e.target.value; render(root); }
  });
}
