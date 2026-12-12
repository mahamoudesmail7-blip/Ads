// «صلاحيات التابات» — the owner's panel (opened by the pencil in the top bar). Two views over one table: «حسب التاب» (who sees this tab) and «حسب الحساب»
// (everything one account sees + its role). Nothing changes until «حفظ». The server (/api/access) is owner-only and enforces the result.
import { api } from './api-client.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ROLE_AR = { ADMIN: 'مدير النظام', MANAGER: 'مدير', EMPLOYEE: 'موظف' };
const LEVEL_AR = { full: 'كامل', view: 'مشاهدة بس', hidden: 'مخفي' };

let root = null; let data = null; let flat = []; let draft = new Map(); let mode = 'tab'; let selTab = 'dashboard'; let selUser = null; let saving = false; let message = '';

const userOf = (id) => data.users.find((u) => u.id === id);
const editable = () => data.users.filter((u) => !u.is_owner && u.status !== 'REJECTED');
const roleOf = (id) => draft.get(id).role;
const levelOf = (id, key) => draft.get(id).tabs[key] || 'full';
const dirtyIds = () => editable().filter((u) => { const d = draft.get(u.id); return d.role !== u.role || JSON.stringify(sorted(d.tabs)) !== JSON.stringify(sorted(u.access.tabs)); }).map((u) => u.id);
const sorted = (o) => Object.fromEntries(Object.entries(o || {}).sort());
const roleBlocks = (tab, id) => !!(tab.roles && !tab.roles.includes(roleOf(id)));

function setLevel(id, key, level) {
  const tabs = draft.get(id).tabs;
  if (level === 'full') delete tabs[key]; else tabs[key] = level;
}

function reset() {
  flat = data.groups.flatMap((g) => g.tabs.flatMap((t) => [{ ...t, group: g.label }, ...(t.parts || []).map((p) => ({ ...p, group: g.label, parent: t, roles: t.roles }))]));
  draft = new Map(data.users.map((u) => [u.id, { role: u.role, tabs: { ...(u.access?.tabs || {}) } }]));
}

function segment(id, tab) {
  if (roleBlocks(tab, id)) return `<span class="ap-locked">دوره «${esc(ROLE_AR[roleOf(id)] || roleOf(id))}» — التاب ده لـ${tab.roles.includes('MANAGER') ? 'المديرين' : 'مدير النظام'} بس</span>`;
  const parentHidden = tab.parent && levelOf(id, tab.parent.key) === 'hidden';
  if (parentHidden) return `<span class="ap-locked">مخفي لأن «${esc(tab.parent.label)}» كله مخفي</span>`;
  const cur = levelOf(id, tab.key);
  const levels = tab.noView ? ['full', 'hidden'] : ['full', 'view', 'hidden'];
  return `<span class="ap-seg" role="group">${levels.map((l) => `<button type="button" class="${l} ${cur === l ? 'on' : ''}" aria-pressed="${cur === l}" data-set="${l}" data-user="${id}" data-tab="${esc(tab.key)}">${esc(tab.noView && l === 'full' ? 'ظاهر' : LEVEL_AR[l])}</button>`).join('')}</span>`;
}

const who = (u) => `<span class="ap-who"><b>${esc(u.name)}</b><small>${esc(ROLE_AR[roleOf(u.id)] || roleOf(u.id))}${u.status === 'ACTIVE' ? '' : ' · غير مفعّل'} · ${esc(u.email)}</small></span>`;

function tabList() {
  return data.groups.map((g) => `<div class="ap-gname">${esc(g.label)}</div>${g.tabs.map((t) => [t, ...(t.parts || []).map((p) => ({ ...p, sub: true }))].map((x) => {
    const hidden = editable().filter((u) => levelOf(u.id, x.key) === 'hidden').length;
    return `<button type="button" class="ap-pick ${x.sub ? 'sub' : ''} ${selTab === x.key ? 'on' : ''}" data-pick-tab="${esc(x.key)}"><span>${esc(x.label)}</span>${hidden ? `<i>مخفي عن ${hidden}</i>` : ''}</button>`;
  }).join('')).join('')}`).join('');
}

function tabView() {
  const tab = flat.find((t) => t.key === selTab) || flat[0]; const users = editable();
  const rows = users.map((u) => `<div class="ap-row">${who(u)}${segment(u.id, tab)}</div>`).join('');
  const parts = (tab.parts || []).map((p) => `<h4>${esc(p.label)}</h4>${users.map((u) => `<div class="ap-row slim">${who(u)}${segment(u.id, p)}</div>`).join('')}`).join('');
  return `<div class="ap-title"><h3>${esc(tab.parent ? `${tab.parent.label} ‹ ${tab.label}` : tab.label)}</h3>
      <span><button type="button" class="ap-mini" data-all="full" data-scope="tab">${tab.noView ? 'إظهار' : 'كامل'} للكل</button><button type="button" class="ap-mini" data-all="hidden" data-scope="tab">إخفاء عن الكل</button></span></div>
    ${users.length ? rows : '<p class="ap-empty">مفيش حسابات تانية لسه.</p>'}
    ${parts ? `<div class="ap-partshead">الأجزاء اللي جوه «${esc(tab.label)}»</div>${parts}` : ''}`;
}

function userList() {
  return editable().map((u) => `<button type="button" class="ap-pick ${selUser === u.id ? 'on' : ''}" data-pick-user="${u.id}"><span>${esc(u.name)}</span><i>${esc(ROLE_AR[roleOf(u.id)] || roleOf(u.id))}</i></button>`).join('');
}

function userView() {
  const u = userOf(selUser); if (!u) return '<p class="ap-empty">مفيش حسابات تانية لسه.</p>';
  return `<div class="ap-title"><h3>${esc(u.name)}</h3>
      <span><button type="button" class="ap-mini" data-all="full" data-scope="user">فتح الكل</button><button type="button" class="ap-mini" data-all="hidden" data-scope="user">إخفاء الكل</button></span></div>
    <label class="ap-role">دور الحساب
      <select data-role="${u.id}">${Object.entries(ROLE_AR).map(([k, v]) => `<option value="${k}" ${roleOf(u.id) === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <small>الدور هو أقصى حد للحساب، والاختيارات تحت بتقلّل منه.</small></label>
    ${data.groups.map((g) => `<div class="ap-partshead">${esc(g.label)}</div>${g.tabs.map((t) => [t, ...(t.parts || []).map((p) => ({ ...p, parent: t, roles: t.roles, sub: true }))].map((x) => `<div class="ap-row ${x.sub ? 'sub' : 'slim'}"><span class="ap-who"><b>${esc(x.label)}</b></span>${segment(u.id, x)}</div>`).join('')).join('')}`).join('')}`;
}

function render() {
  if (!root) return;
  const keep = [root.querySelector('.ap-side')?.scrollTop || 0, root.querySelector('.ap-main')?.scrollTop || 0];
  const n = dirtyIds().length;
  root.innerHTML = `<div class="ap-box" role="dialog" aria-modal="true" aria-label="صلاحيات الحسابات">
    <header><h2>✏️ صلاحيات الحسابات</h2>
      <div class="ap-modes"><button type="button" data-mode="tab" class="${mode === 'tab' ? 'on' : ''}">حسب التاب</button><button type="button" data-mode="user" class="${mode === 'user' ? 'on' : ''}">حسب الحساب</button></div>
      <button type="button" class="ap-x" data-close aria-label="إغلاق">✕</button></header>
    <p class="ap-note">«مشاهدة بس»: يشوف ومايقدرش يعدّل أو ينفّذ. «مخفي»: التاب يختفي من القائمة. حسابك إنت (الأونر) ليه كل حاجة دايماً.</p>
    <div class="ap-body"><nav class="ap-side">${mode === 'tab' ? tabList() : userList()}</nav><section class="ap-main">${mode === 'tab' ? tabView() : userView()}</section></div>
    <footer><span class="ap-msg">${esc(message || (n ? `تغييرات على ${n} حساب — لسه متحفظتش` : ''))}</span>
      <button type="button" class="ap-btn" data-close>إلغاء</button>
      <button type="button" class="ap-btn primary" data-save ${n && !saving ? '' : 'disabled'}>${saving ? 'بيحفظ…' : 'حفظ'}</button></footer>
  </div>`;
  const side = root.querySelector('.ap-side'); const main = root.querySelector('.ap-main'); if (side) side.scrollTop = keep[0]; if (main) main.scrollTop = keep[1];
}

function close(force = false) {
  if (!root) return;
  if (!force && data && dirtyIds().length && !window.confirm('فيه تغييرات متحفظتش. تقفل من غير حفظ؟')) return;
  document.removeEventListener('keydown', onKey); root.remove(); root = null;
}
const onKey = (e) => { if (e.key === 'Escape') close(); };

async function save() {
  const changes = dirtyIds().map((id) => ({ userId: id, role: draft.get(id).role, access: { tabs: draft.get(id).tabs } }));
  if (!changes.length || saving) return;
  saving = true; message = ''; render();
  try {
    const res = await api.put('/api/access', { changes });
    for (const u of res.users) Object.assign(userOf(u.id), u);
    reset(); message = '✅ اتحفظ. التغيير بيبان للحساب أول ما يعمل تحديث للصفحة.';
  } catch (e) { message = `❌ متحفظش: ${e.message}`; }
  saving = false; render();
}

function onClick(e) {
  if (e.target === root) return close();
  const b = e.target.closest('button'); if (!b) return;
  if (b.hasAttribute('data-close')) return close();
  if (b.hasAttribute('data-save')) return void save();
  message = '';
  if (b.dataset.mode) mode = b.dataset.mode;
  else if (b.dataset.pickTab) selTab = b.dataset.pickTab;
  else if (b.dataset.pickUser) selUser = Number(b.dataset.pickUser);
  else if (b.dataset.set) setLevel(Number(b.dataset.user), b.dataset.tab, b.dataset.set);
  else if (b.dataset.all) {
    const level = b.dataset.all;
    if (b.dataset.scope === 'tab') { const tab = flat.find((t) => t.key === selTab); for (const u of editable()) if (!roleBlocks(tab, u.id)) setLevel(u.id, tab.key, level); }
    else if (level === 'full') draft.get(selUser).tabs = {};
    else for (const g of data.groups) for (const t of g.tabs) setLevel(selUser, t.key, 'hidden');
  }
  render();
}

export async function openAccessPanel({ tabKey } = {}) {
  if (root) return;
  if (!document.getElementById('apCss')) { const l = document.createElement('link'); l.id = 'apCss'; l.rel = 'stylesheet'; l.href = 'css/access-panel.css'; document.head.appendChild(l); }
  root = document.createElement('div'); root.className = 'ap-overlay'; root.innerHTML = '<div class="ap-box ap-wait">بيحمّل…</div>';
  document.body.appendChild(root); document.addEventListener('keydown', onKey);
  root.addEventListener('click', onClick);
  root.addEventListener('change', (e) => { const s = e.target.closest('select[data-role]'); if (s) { draft.get(Number(s.dataset.role)).role = s.value; message = ''; render(); } });
  try { data = await api.get('/api/access'); }
  catch (e) { if (root) root.innerHTML = `<div class="ap-box ap-wait">${esc(e.message)}<br><button type="button" class="ap-btn" data-close>إغلاق</button></div>`; data = null; return; }
  if (!root) return;
  message = ''; saving = false; reset(); mode = 'tab';
  selTab = flat.some((t) => t.key === tabKey) ? tabKey : 'dashboard';
  selUser = editable()[0]?.id ?? null;
  render();
}
