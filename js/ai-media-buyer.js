// ai-media-buyer.js — page controller for ai-media-buyer.html.
//
// UI redesign only: a clean, premium light dashboard. Every backend call,
// approval function, Meta action, recommendation-lifecycle rule and data
// model is UNCHANGED from before — the same endpoints, the same
// approve/reject/edit/dry-run/execute flow, the same winner hierarchy.
// Advanced/technical detail now lives inside "التفاصيل" instead of on the
// main cards.
import * as UI from './ui-common.js';
import { api } from './api-client.js';
import { mountMediaTools, openImageViewer, imagePreviewUrl } from './amb-media-tools.js';
import { mountMediaKeys } from './media-keys.js';
import { mountProductPage } from './amb-product-page.js';
import { mountSmartCampaign } from './amb-smart-campaign.js';
import { mountTikTok } from './amb-tiktok.js';
import { mountSocial } from './amb-social.js';
import { lucide } from './launch-icons.js';
import * as LG from './launch-globe.js';
import { mountAudiences, modeRowHtml, boxHtml, isAudienceMode, audienceError, reviewText } from './launch-audiences.js';
import { renderOperator, stopOperatorPolling } from './ai-operator.js';
import { startDailyPopupWatcher } from './ai-operator-daily.js';
import { S as OP } from './ai-operator-core.js';

const E = (s) => UI.escapeHtml(String(s ?? ''));
const $ = (id) => document.getElementById(id);

function fmtNum(v, d = 0) {
  if (v === null || v === undefined || v === '' || Number.isNaN(Number(v))) return '—';
  return Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
function fmtEGP(v, d = 0) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  return `${fmtNum(v, d)} ج.م`;
}
function fmtPct(v, d = 1) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  return `${fmtNum(v, d)}%`;
}
function fmtX(v, d = 2) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  return `${fmtNum(v, d)}x`;
}
function fmtDT(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' });
}
function timeAgo(iso) {
  if (!iso) return '';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'الآن';
  if (mins < 60) return `منذ ${mins} دقيقة`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `منذ ${hrs} ساعة`;
  return `منذ ${Math.round(hrs / 24)} يوم`;
}

// ---- tiny inline icon set (stroke, currentColor) ----
const IC = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 15l3-4 3 3 5-7"/>',
  box: '<path d="M21 8 12 3 3 8l9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/>',
  bulb: '<path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0 0 12 3z"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
  doc: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 7 19.4l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0-1.1-2.7H3a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 4.6 7l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 2.7-1.1V3a2 2 0 1 1 4 0v.1A1.6 1.6 0 0 0 19.4 7l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0 1.1 2.7H21a2 2 0 1 1 0 4z"/>',
  money: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1"/>',
  cart: '<circle cx="9" cy="20" r="1"/><circle cx="18" cy="20" r="1"/><path d="M2 3h3l2.4 12.2A2 2 0 0 0 9.4 17h8.5a2 2 0 0 0 2-1.6L21 7H6"/>',
  wallet: '<path d="M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M16 12h4"/>',
  rocket: '<path d="M5 15c-1 1-1.5 4-1.5 4s3-.5 4-1.5"/><path d="M9 12a12 12 0 0 1 8-9 12 12 0 0 1-2 11l-4 3-3-3z"/><circle cx="14" cy="9" r="1.5"/>',
  stop: '<circle cx="12" cy="12" r="9"/><path d="M9 9h6v6H9z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/>',
  cal: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M3 10h18M8 2v4M16 2v4"/>',
  meta: '<path d="M4 15c2.5-8 6-8 8 0 2-8 5.5-8 8 0"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  play: '<circle cx="12" cy="12" r="9"/><path d="M10 8l6 4-6 4z"/>',
  chevronLeft: '<polyline points="15 18 9 12 15 6"/>',
  bot: '<rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01M9 16.5h6"/><circle cx="12" cy="3.5" r="1"/>',
};
function ic(name, cls = 'ic') {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${IC[name] || ''}</svg>`;
}

const NAV = [
  { key: 'home', label: 'الرئيسية', icon: 'home' },
  { key: 'campaigns', label: 'أداء الإعلانات', icon: 'chart' },
  { key: 'products', label: 'المنتجات', icon: 'box' },
  { key: 'plan', label: 'القرارات الذكية', icon: 'bulb', badge: true },
  { key: 'decisions', label: 'AI Targeting & Creative', icon: 'target' },
  { key: 'scale', label: 'مركز التوسّع', icon: 'rocket' },
  { key: 'operator', label: 'AI Operator', icon: 'bot' },
  { key: 'winners', label: 'الأبطال', icon: 'image' },
  { key: 'medialib', label: 'مكتبة الكرياتيفات', icon: 'grid' },
  { key: 'clone', label: 'استنساخ وجدولة', icon: 'copy' },
  { key: 'launch', label: 'رفع الكامبين', icon: 'play' },
  { key: 'smart', label: 'Smart Campaign', icon: 'bulb' },
  { key: 'tiktok', label: 'تيك توك', icon: 'play' },
  { key: 'social', label: 'AI Social Media', icon: 'bulb' },
  { key: 'pages', label: 'صفحة المنتج', icon: 'doc' },
  { key: 'tasks', label: 'المهام', icon: 'doc' },
  { key: 'history', label: 'التقارير', icon: 'doc' },
  { key: 'settings', label: 'الإعدادات', icon: 'gear' },
];
const SECTIONS = { campaigns: renderCampaigns, products: renderProducts, plan: renderPlan, decisions: renderDecisionCenter, scale: renderScaleCenter, operator: (panel) => renderOperator(panel, { isAdmin: state.isAdmin, me: state.me }), winners: renderWinners, medialib: renderMediaLib, clone: renderClone, launch: renderLaunch, smart: (panel) => mountSmartCampaign(panel, { toast: (m, t) => UI.toast(m, t) }), tiktok: (panel) => mountTikTok(panel, { toast: (m, t) => UI.toast(m, t) }), social: (panel) => mountSocial(panel, { toast: (m, t) => UI.toast(m, t) }), pages: (panel) => mountProductPage(panel, { toast: (m, t) => UI.toast(m, t) }), tasks: renderTasks, history: renderHistory, settings: renderSettings };
const SECTION_TITLE = { campaigns: 'أداء الإعلانات', products: 'المنتجات', plan: 'القرارات الذكية', decisions: 'AI Targeting & Creative', scale: 'مركز التوسّع', operator: 'AI Operator — التحكم الذكي في الحملات', winners: 'الكرياتيفات والأبطال', medialib: 'مكتبة الكرياتيفات', clone: 'استنساخ وجدولة الحملات', launch: 'رفع الكامبين', smart: 'Smart Campaign — من المنتج للكامبين', tiktok: 'تيك توك — كامبين كامل', social: 'AI Social Media — النشر على صفحات الفيسبوك', pages: 'صفحة المنتج — إنشاء من A لـ Z', tasks: 'المهام', history: 'التقارير وسجل التنفيذ', settings: 'الإعدادات' };
const SECTION_ICON = { campaigns: 'chart', products: 'box', plan: 'bulb', decisions: 'target', scale: 'rocket', operator: 'bot', winners: 'image', medialib: 'grid', clone: 'copy', launch: 'play', smart: 'bulb', tiktok: 'play', social: 'bulb', pages: 'doc', tasks: 'doc', history: 'doc', settings: 'gear' };
const NO_WINDOW_SECTIONS = new Set(['settings', 'clone', 'launch', 'smart', 'tiktok', 'social', 'pages', 'decisions', 'scale', 'tasks', 'operator']);

// Exactly the 3 periods the dashboard supports. All map to the backend's
// existing resolveWindow() keys, so every window-aware endpoint honours them.
const WINDOWS = [
  { key: 'today', label: 'اليوم' },
  { key: 'yesterday', label: 'أمس' },
  { key: 'last7', label: 'آخر 7 أيام' },
];
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
function fmtDateAr(iso) {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00');
  return `${d.getDate()} ${AR_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
/** "6 سبتمبر 2026" for a single day, "31 أغسطس — 6 سبتمبر 2026" for a range. */
function windowDateText(w) {
  if (!w || !w.from) return '';
  if (!w.to || w.to === w.from) return fmtDateAr(w.from);
  const a = new Date(w.from + 'T00:00:00'), b = new Date(w.to + 'T00:00:00');
  const left = b.getFullYear() === a.getFullYear() ? `${a.getDate()} ${AR_MONTHS[a.getMonth()]}` : fmtDateAr(w.from);
  return `${left} — ${fmtDateAr(w.to)}`;
}

const state = {
  tab: 'home',
  window: 'today',
  isAdmin: false,
  canScale: false, // ADMIN or MANAGER (the team's media buyers) — scaling only; settings / launch / the clone wizard stay ADMIN
  me: null,
  home: null,       // cached home payload
  filter: 'all',
  search: '',
  pendingCount: 0,
  productImages: {}, // { [ambProductId]: {hasImage, source} } — preloaded once, no N+1
  account: null,     // Home account being VIEWED (null = the connected account). View-only: never changes what the executor / Operator run on.
  viewAccounts: null, // { primaryId, accounts: [{id, name, isPrimary, active, lastSuccessAt}] }
};

// ---- Home account switcher (VIEW only) ----
const ACCT_KEY = 'ambHomeAccount';
try { state.account = localStorage.getItem(ACCT_KEY) || null; } catch { /* storage blocked: the connected account is used */ }
window.__ambAccount = ''; // only set once the choice is validated against the account list (init / renderHome) — never send a stale account
async function loadViewAccounts() {
  state.viewAccounts = await api.get('/api/ai-media-buyer/view-accounts').catch(() => state.viewAccounts);
  if (state.account && !isViewOnly()) setViewAccount(null); // stale choice (removed / became the connected one)
  window.__ambAccount = isViewOnly() ? state.account : '';
}
/** Tabs whose engines keep product-level state across accounts: they stay on the connected account (the screen says so). */
const NOT_SCOPED_TABS = new Set(['decisions', 'tasks']);
function setViewAccount(id) {
  state.account = id && id !== state.viewAccounts?.primaryId ? id : null;
  window.__ambAccount = state.account || ''; // api-client sends it as X-Amb-Account on every AI Media Buyer request
  try { cloneState.sourceId = null; launchState.adAccountId = null; launchState.adAccountName = null; launchState.adAccountTimezoneName = null; } catch { /* wizards not initialised yet */ } // Clone / Launch default to the chosen account
  try { state.account ? localStorage.setItem(ACCT_KEY, state.account) : localStorage.removeItem(ACCT_KEY); } catch { /* ignore */ }
}
/** true while Home shows an account other than the connected one — read-only, no approve / execute. */
const isViewOnly = () => !!state.account && !!state.viewAccounts && state.account !== state.viewAccounts.primaryId && state.viewAccounts.accounts.some((a) => a.id === state.account);
/** "&account=…" / "?account=…" for a Home request — empty for the connected account. */
const acctQS = (sep = '&') => (isViewOnly() ? `${sep}account=${encodeURIComponent(state.account)}` : '');
/** `{ account }` for a POST that must act on the viewed account (generate / scale) — empty for the connected account. */
const acctBody = () => (isViewOnly() ? { account: state.account } : {});
const viewAcctName = () => state.viewAccounts?.accounts.find((a) => a.id === state.account)?.name || state.account;

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------
async function init() {
  try {
    state.me = await api.get('/api/auth/me');
    state.isAdmin = state.me.role === 'ADMIN' || state.me.is_owner;
    state.canScale = state.isAdmin || state.me.role === 'MANAGER';
  } catch { /* api-client handles 401 */ }

  $('ambDrawerOverlay').addEventListener('click', (e) => { if (e.target.id === 'ambDrawerOverlay') closeDrawer(); });
  window.addEventListener('hashchange', route);
  await loadViewAccounts();
  renderNav();
  UI.mountAmbMobileNav('AI Media Buyer');
  mountAmbBottomNav();
  route();
  // 📅 Daily Operations popup: the server prepares the 00:00 / 13:00 plans; this only polls and shows them (never executes anything)
  startDailyPopupWatcher({ isAdmin: state.isAdmin, onOpenCenter: (type) => { const ws = type === 'PAUSE' ? 'pause' : 'open'; try { localStorage.setItem('opx.ws', ws); } catch { /* ignore */ } OP.tab = 'daily'; if ((location.hash || '') === '#operator') { if (document.getElementById('opxRoot')) window.dispatchEvent(new CustomEvent('opx:open', { detail: ws })); else OP.hooks?.switchTab?.('daily'); } else location.hash = 'operator'; } });
}

// Mobile bottom tab bar (redesign v2 — the user's reference image uses a
// bottom bar for primary destinations on mobile, not just a hamburger
// drawer). Deliberately built here, not inside ui-common.js's shared
// mountAmbMobileNav() — that function is also used by Product Marketing
// Center / Easy Orders Catalog Sync, which have their own different nav
// items, so a bottom bar with AMB-specific destinations belongs only here.
// Reuses the existing hamburger drawer (#ambNav) for every OTHER
// destination via the same "المزيد" (More) pattern already established.
const AMB_BOTTOM_NAV_KEYS = ['home', 'decisions', 'scale', 'tasks'];
function mountAmbBottomNav() {
  if (!document.getElementById('ambBottomNav')) {
    document.body.insertAdjacentHTML('beforeend', '<nav class="amb-mobile-bottom-nav" id="ambBottomNav"></nav>');
  }
  renderAmbBottomNav();
}
function renderAmbBottomNav() {
  const el = document.getElementById('ambBottomNav');
  if (!el) return;
  const items = AMB_BOTTOM_NAV_KEYS.map((key) => NAV.find((n) => n.key === key)).filter(Boolean);
  const onBottomItem = items.some((i) => i.key === state.tab);
  el.innerHTML = items
    .map((i) => `<button type="button" class="amb-mobile-bottom-nav-item ${i.key === state.tab ? 'active' : ''}" data-bnav="${i.key}">${ic(i.icon)}<span>${E(i.label)}</span></button>`)
    .join('') + `<button type="button" class="amb-mobile-bottom-nav-item ${onBottomItem ? '' : 'active'}" id="ambBottomMoreBtn">${ic('grid')}<span>المزيد</span></button>`;
  el.querySelectorAll('[data-bnav]').forEach((b) => { b.onclick = () => { location.hash = b.dataset.bnav; }; });
  document.getElementById('ambBottomMoreBtn').onclick = () => { document.getElementById('ambHamburgerBtn')?.click(); };
}

const AMB_NAV_COLLAPSE_KEY = 'ambNavCollapsed';
function renderNav() {
  const u = state.me || {};
  const initials = (u.name || 'U').trim().split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase();
  $('ambNav').innerHTML = `
    <div class="amb-nav-brand">
      <div class="logo">${ic('bulb', 'ic')}</div>
      <div class="amb-nav-brand-text"><div class="t">AI Media Buyer</div><div class="s">قرارات أذكى. ربح أعلى.</div></div>
      <button type="button" id="ambNavCollapseBtn" class="amb-nav-collapse-btn" aria-label="طي/فتح القائمة" title="طي/فتح القائمة">${ic('chevronLeft', 'ic')}</button>
    </div>
    ${(state.viewAccounts?.accounts || []).length > 1 ? `<div class="amb-nav-acct"><label for="ambAcctSel">الحساب الإعلاني</label><select id="ambAcctSel" class="amb-select">${state.viewAccounts.accounts.map((a) => `<option value="${E(a.id)}" ${a.id === (isViewOnly() ? state.account : state.viewAccounts.primaryId) ? 'selected' : ''}>${E(a.name)}${a.isPrimary ? ' ★' : ''}</option>`).join('')}</select></div>` : ''}
    <div class="amb-nav-list" id="ambNavList">
      ${NAV.map((n) => `<button class="amb-nav-item ${n.key === state.tab ? 'active' : ''}" data-nav="${n.key}">
        ${ic(n.icon)}<span>${E(n.label)}</span>
        ${n.badge && state.pendingCount ? `<span class="amb-nav-count">${state.pendingCount}</span>` : ''}
      </button>`).join('')}
    </div>
    <div class="amb-nav-foot">
      <div class="amb-nav-user">
        <div class="av">${E(initials)}</div>
        <div><div class="nm">${E(u.name || '—')}</div><div class="rl">${E({ ADMIN: 'مدير النظام', MANAGER: 'مدير', EMPLOYEE: 'موظف' }[u.role] || u.role || '')}</div></div>
      </div>
      <a class="amb-nav-link" href="product-marketing-center.html">${ic('bulb', 'ic amb-nav-link-ic')}مركز التسويق الذكي</a>
      <a class="amb-nav-link" href="creative-factory.html">${ic('image', 'ic amb-nav-link-ic')}مصنع الكرياتيفات</a>
      <a class="amb-nav-link" href="ai-intelligence.html">${ic('target', 'ic amb-nav-link-ic')}AI Intelligence</a>
      ${state.isAdmin ? `<a class="amb-nav-link" href="ai-usage.html">${ic('chart', 'ic amb-nav-link-ic')}استهلاك الذكاء الاصطناعي</a>` : ''}
      <a class="amb-nav-link" href="index.html">${ic('home', 'ic amb-nav-link-ic')}الرجوع للنظام</a>
    </div>`;
  $('ambNavList').querySelectorAll('[data-nav]').forEach((b) => {
    b.onclick = () => { location.hash = b.dataset.nav; };
  });
  const acctSel = $('ambAcctSel');
  if (acctSel) acctSel.onchange = () => { setViewAccount(acctSel.value); state.filter = 'all'; state.search = ''; _scaleData = null; route(); };
  const navEl = $('ambNav');
  let navCollapsed = false;
  try { navCollapsed = localStorage.getItem(AMB_NAV_COLLAPSE_KEY) === '1'; } catch { /* private-browsing guard */ }
  navEl.classList.toggle('collapsed', navCollapsed);
  $('ambNavCollapseBtn').onclick = () => {
    navCollapsed = !navEl.classList.contains('collapsed');
    navEl.classList.toggle('collapsed', navCollapsed);
    try { localStorage.setItem(AMB_NAV_COLLAPSE_KEY, navCollapsed ? '1' : '0'); } catch { /* private-browsing guard */ }
  };
}

function route() {
  if (cloneState.poll) { clearInterval(cloneState.poll); cloneState.poll = null; }
  if (schedState.ticker) { clearInterval(schedState.ticker); schedState.ticker = null; }
  stopOperatorPolling();
  const hash = (location.hash || '#home').slice(1);
  state.tab = NAV.find((n) => n.key === hash) ? hash : 'home';
  document.querySelector('.amb-app')?.classList.toggle('lp-navy', state.tab === 'launch'); // premium navy sidebar on the launch wizard only (presentation)
  renderNav();
  renderAmbBottomNav();
  const view = $('ambView');
  view.innerHTML = '<div class="amb-loading">جارِ التحميل…</div>';
  const run = state.tab === 'home' ? renderHome : (panel) => renderSection(panel, state.tab);
  run(view).catch((err) => { view.innerHTML = `<div class="amb-empty">⚠️ ${E(err.message || err)}</div>`; });
}

/** Deep section wrapper — light header + the existing renderer (unchanged) into a panel. */
async function renderSection(view, key) {
  view.innerHTML = `
    <div class="amb-head">
      <div class="amb-head-title">
        <div class="amb-head-icon">${ic(SECTION_ICON[key] || 'doc')}</div>
        <div>
          <h1>${E(SECTION_TITLE[key] || key)}</h1>
          <div class="sub">جزء من AI Media Buyer — نفس البيانات والمنطق، عرض مبسّط.</div>
        </div>
      </div>
      <div class="amb-head-tools">${NO_WINDOW_SECTIONS.has(key) ? '' : windowChips()}</div>
    </div>
    ${isViewOnly() && NOT_SCOPED_TABS.has(key) ? `<div class="amb-batchnote" style="margin:0 0 12px;"><span>ℹ️ القسم ده شغال على الحساب الأساسي (${E(state.viewAccounts.accounts.find((a) => a.isPrimary)?.name || '')}) فقط حاليًا — مش بيتبع الحساب المختار («${E(viewAcctName())}»).</span></div>` : ''}
    <div id="ambSecPanel"></div>`;
  if (!NO_WINDOW_SECTIONS.has(key)) wireWindowChips(() => route());
  await SECTIONS[key]($('ambSecPanel'));
}

function windowChips() {
  return `<div class="amb-filters" style="margin:0;">${WINDOWS.map((w) => `<button class="amb-fbtn ${w.key === state.window ? 'active' : ''}" data-w="${w.key}">${E(w.label)}</button>`).join('')}</div>`;
}
function wireWindowChips(onChange) {
  document.querySelectorAll('[data-w]').forEach((b) => { b.onclick = () => { state.window = b.dataset.w; onChange(); }; });
}
// legacy helper kept for deep renderers that call it
function windowPicker(onChange) {
  const wrap = document.createElement('div');
  wrap.className = 'amb-filters';
  wrap.style.marginBottom = '14px';
  wrap.innerHTML = WINDOWS.map((w) => `<button class="amb-fbtn ${w.key === state.window ? 'active' : ''}" data-wp="${w.key}">${E(w.label)}</button>`).join('');
  wrap.querySelectorAll('[data-wp]').forEach((b) => { b.onclick = () => { state.window = b.dataset.wp; onChange(); }; });
  return wrap;
}

// ---------------------------------------------------------------------------
// Drawer
// ---------------------------------------------------------------------------
function openDrawer(html) {
  $('ambDrawerPanel').innerHTML = html;
  $('ambDrawerOverlay').classList.add('open');
}
function closeDrawer() { $('ambDrawerOverlay').classList.remove('open'); }

// ---------------------------------------------------------------------------
// HOME — the reference dashboard
// ---------------------------------------------------------------------------
async function renderHome(view) {
  const win = state.window;
  // the switchable accounts first (names + which one is connected); a view account then gets a fresh read-only sync (skipped by the server when < 10 min old)
  await loadViewAccounts();
  if (isViewOnly()) {
    view.innerHTML = `<div class="amb-panel amb-empty">⏳ بيتم سحب بيانات «${E(viewAcctName())}» من Meta… (أول مرة ممكن تاخد دقيقة)</div>`;
    await api.post(`/api/ai-media-buyer/view-accounts/${encodeURIComponent(state.account)}/sync`, {}).catch(() => null);
  }
  const calls = [
    api.get(`/api/ai-media-buyer/overview?window=${win}${acctQS()}`),
    api.get(`/api/ai-media-buyer/recommendations${acctQS('?')}`),
    api.get(`/api/ai-media-buyer/hierarchy?window=${win}${acctQS()}`).catch(() => null),
    api.get('/api/meta/status').catch(() => null),
    api.get('/api/ai-media-buyer/product-images').catch(() => ({})),
    // Only "today" has a well-defined "previous period" (yesterday) for a trend.
    win === 'today' ? api.get(`/api/ai-media-buyer/hierarchy?window=yesterday${acctQS()}`).catch(() => null) : Promise.resolve(null),
  ];
  const [ov, recs, hWin, meta, imgMap, hPrev] = await Promise.all(calls);
  state.productImages = imgMap || {};

  const active = recs.active || recs.items || [];
  const resolved = recs.resolved || [];
  if (!isViewOnly()) state.pendingCount = active.length; // the nav badge counts the connected account's decisions only
  state.home = { ov, active, resolved, hWin, meta };
  renderNav();

  const w = ov.window || hWin?.window || { label: WINDOWS.find((x) => x.key === win)?.label };

  if (!ov.connected) {
    view.innerHTML = `${homeHeader(ov, meta)}${windowBar(w)}<div class="amb-panel amb-empty">${E(ov.message || 'اربط حساب Meta Ads من صفحة AI Intelligence الأول.')}</div>`;
    wireHeader();
    return;
  }

  const aW = hWin?.accountAvg || {};
  const aP = hPrev?.accountAvg || {};
  const k = ov.kpis || {};
  const spend = k.spend ?? aW.spend;
  const cpa = k.avgCpa ?? aW.cpa;
  const orders = k.orders ?? aW.purchases;
  const net = k.netProfit ?? null;
  const showTrend = win === 'today';

  view.innerHTML = `
    ${homeHeader(ov, meta)}
    ${windowBar(w)}
    <div class="amb-kpis">
      ${kpiCard('إجمالي الإنفاق', fmtEGP(spend), 'money', 'red', showTrend ? trend(spend, aP.spend, false) : '')}
      ${kpiCard('متوسط CPA', fmtEGP(cpa), 'target', 'purple', showTrend ? trend(cpa, aP.cpa, true) : '')}
      ${kpiCard('الطلبات', fmtNum(orders), 'cart', 'blue', showTrend ? trend(orders, aP.purchases, false) : '')}
      ${kpiCard('صافي الربح', net == null ? '—' : fmtEGP(net), 'wallet', 'green', '')}
    </div>

    <div class="amb-filters" id="ambFilters"></div>

    <div class="amb-grid">
      <div class="amb-col-main">
        <div class="amb-section-h">
          <div class="t">${ic('bulb', 'ic')} القرارات المقترحة من الذكاء الاصطناعي</div>
          <span class="amb-sort">${resolved.length ? `${resolved.filter((r) => ['RESOLVED_EXTERNALLY', 'NO_LONGER_APPLICABLE'].includes(r.status)).length} توصية اتحلّت` : ''}</span>
        </div>
        <div id="ambAutoScale"></div>
        <div id="ambScaleWinners"></div>
        <div id="ambRecBatchNote"></div>
        <div id="ambRecList"></div>
      </div>
      <div class="amb-col-side" id="ambSide"></div>
    </div>
    <div id="ambHomeSchedules"></div>`;

  wireHeader();
  renderFilters(active);
  renderRecBatchNote(active, w);
  renderRecList(active);
  renderSide(ov, meta, hWin, active);
  renderScaleWinners().catch(() => {});
  renderAutoScale().catch(() => {});
  if ($('ambHomeSchedules')) renderHomeSchedules($('ambHomeSchedules')).catch(() => {});
}

// ===========================================================================
// AI Suggested Decisions — Winner → Scale  (this section only)
// ===========================================================================
const scaleUi = new Map(); // sourceCampaignId -> { open, budgetMode, sel, cboBudget, abo:[{budget,sel}], mode, date, time }

function scaleState(card) {
  let s = scaleUi.get(card.sourceCampaignId);
  if (!s) {
    const firstSel = card.bestWinnerAdId ? new Set([card.bestWinnerAdId]) : new Set(card.defaults.selectedAdIds || []);
    s = {
      open: false,
      budgetMode: card.sourceBudgetType === 'ABO' ? 'ABO' : 'CBO', // preselect source type; owner is authoritative
      sel: new Set(card.defaults.selectedAdIds || []),             // CBO ad selection
      cboBudget: '',
      abo: [{ budget: '', sel: new Set(firstSel) }],               // ABO slots
      mode: 'RUN_NOW',
      date: card.defaults.startDate || cairoDateStr(1),
      time: card.defaults.startTime || '00:00',
    };
    scaleUi.set(card.sourceCampaignId, s);
  }
  return s;
}
/** ABO config is submittable: ≥1 slot, and every slot has a budget>0 and ≥1 ad. */
function scaleAboValid(s) {
  return s.abo.length >= 1 && s.abo.every((sl) => Number(sl.budget) > 0 && sl.sel.size >= 1);
}
/** Why "موافق على الاسكيل" is (or isn't) clickable — drives the button + inline hint. */
function scaleApproveState(card, s) {
  if (!state.canScale) return { ok: false, reason: 'الاسكيل متاح للأدمن والمانجر فقط.' };
  if (s.mode === 'SCHEDULE' && !cloneStartInFuture(s.date, s.time)) return { ok: false, reason: 'لازم يكون تاريخ ووقت البداية في المستقبل.' };
  if (s.budgetMode === 'ABO') {
    const noBudget = s.abo.some((sl) => !(Number(sl.budget) > 0));
    const noAds = s.abo.some((sl) => sl.sel.size < 1);
    if (noBudget && noAds) return { ok: false, reason: 'كل Ad Set محتاج ميزانية يومية أكبر من صفر وإعلان واحد على الأقل.' };
    if (noBudget) return { ok: false, reason: 'أدخل ميزانية يومية (أكبر من صفر) لكل Ad Set.' };
    if (noAds) return { ok: false, reason: 'اختر إعلانًا واحدًا على الأقل لكل Ad Set.' };
    return { ok: true, reason: '' };
  }
  const sel = card.ads.filter((a) => s.sel.has(a.adId)).length;
  if (!sel && !(Number(s.cboBudget) > 0)) return { ok: false, reason: 'اختر إعلانًا رابحًا وأدخِل ميزانية الحملة اليومية.' };
  if (!sel) return { ok: false, reason: 'اختر إعلانًا رابحًا واحدًا على الأقل.' };
  if (!(Number(s.cboBudget) > 0)) return { ok: false, reason: 'أدخل ميزانية الحملة اليومية (أكبر من صفر).' };
  return { ok: true, reason: '' };
}
/** Patch the approve button + hint in place (no full re-render → input keeps focus). */
function syncScaleApprove(card) {
  const s = scaleUi.get(card.sourceCampaignId); if (!s) return;
  const cid = card.sourceCampaignId;
  const esc = (window.CSS && CSS.escape) ? CSS.escape(cid) : cid;
  const btn = document.querySelector(`[data-scw-act="approve"][data-scw="${esc}"]`);
  if (!btn) return;
  const { ok, reason } = scaleApproveState(card, s);
  btn.disabled = !ok;
  const hint = btn.closest('.amb-scale-exp')?.querySelector('.amb-scale-hint');
  if (hint) { hint.textContent = ok ? '' : reason; hint.hidden = ok; }
}
/** Compact winner-ad row (checkbox). `attr` is the data-* wiring attribute string. */
function scaleAdRow(a, checked, attr) {
  return `<label class="amb-scale-ad ${checked ? 'sel' : ''} ${a.qualifies ? '' : 'dim'}">
    <input type="checkbox" ${attr} ${checked ? 'checked' : ''} />
    <span class="an">${E(a.adName)}${a.bestWinner ? ` <span class="amb-badge best">🏆 BEST WINNER</span>` : ''}</span>
    <span class="am faint">${a.orders} طلب · CPA ${a.cpa == null ? '—' : fmtEGP(a.cpa)} · صرف ${fmtEGP(a.spend)}${a.creativeType ? ` · ${E(a.creativeType)}` : ''}</span>
    <span class="aid faint mono">${E(a.adId)}</span>
  </label>`;
}

// ---------------------------------------------------------------------------
// Auto scale («اسكيل أوتوماتيك»): once a day the system scales the winners of every ad account by itself, one account after another (the connected one first).
// The page only shows the state and lets the ADMIN switch it on / off, preview, run it now or stop it — the work is done on the server (services/amb/autoScale.js).
// ---------------------------------------------------------------------------
let _autoScale = null; let _autoScaleTimer = null; let _autoPreview = null; let _autoEdit = false; let _autoAccounts = null;
// «منتجات متوقفة عن الاسكيل»: _asNames = the names to search (loaded on first use), _asQ = what is typed, _asSimilar = look-alike names offered after stopping one
let _asNames = null; let _asQ = ''; let _asSimilar = []; let _asNamesBusy = false; let _asNamesErr = ''; let _asShown = null; let _asNamesAuto = false;
const asNorm = (s) => String(s || '').toLowerCase().replace(/\p{Cf}/gu, '').replace(/[إأآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[\s_\-–—]+/g, ' ').trim();
const asStopped = () => _autoScale?.config?.excludedNames || [];
const asNameInfo = (key) => (_asNames || []).find((n) => n.key === key) || null;
/** Is a ready card one of a stopped product? (the saved list when loaded, else what the server marked) */
const isStoppedCard = (c) => (_autoScale ? asStopped().includes(c.nameKey) : !!c.excludedFromScale);
function asHitsHtml() {
  if (_asNamesBusy) return '<div class="amb-as-ex-none">بحمّل الأسماء من كل الحسابات…</div>';
  if (_asNamesErr) return `<div class="amb-as-ex-none">⚠️ ${E(_asNamesErr)}</div>`;
  const q = asNorm(_asQ); if (!q || !_asNames) return '';
  const stopped = new Set(asStopped());
  const hits = _asNames.filter((n) => !stopped.has(n.key) && [n.name, n.key, ...(n.products || [])].some((x) => asNorm(x).includes(q))).slice(0, 12);
  if (!hits.length) return '<div class="amb-as-ex-none">مفيش اسم مطابق. جرّب الاسم المكتوب في الحملة (إنجليزي مثلًا).</div>';
  return hits.map((n) => `<button type="button" class="amb-as-ex-hit" data-as-stop="${E(n.key)}"><b dir="auto">${E(n.name)}</b><small>${n.products?.length ? E(n.products[0]) + ' · ' : ''}${fmtNum(n.campaigns)} حملة · ${fmtNum(n.accounts)} حساب</small></button>`).join('');
}
function asExcludeHtml(d) {
  const adm = state.isAdmin; const list = d.config.excludedNames || [];
  if (!adm && !list.length) return '';
  const chips = list.map((key) => { const n = asNameInfo(key); return `<span class="amb-as-ex-chip" title="${E(n?.products?.[0] || '')}"><b dir="auto">${E(n?.name || key)}</b>${adm ? `<button type="button" data-as-unstop="${E(key)}" title="رجّعه للاسكيل">✕</button>` : ''}</span>`; }).join('');
  const similar = _asSimilar.filter((k) => !list.includes(k));
  return `<div class="amb-as-ex">
    <div class="amb-as-ex-h"><b>⛔ منتجات متوقفة عن الاسكيل (خلصت)</b> <span class="faint">${list.length ? 'مش هيعمل منها اسكيل في أي حساب لحد ما تشيلها' : 'مفيش — كل المنتجات بتتسكيّل'}</span></div>
    ${chips ? `<div class="amb-as-ex-chips">${chips}</div>` : ''}
    ${adm && similar.length ? `<div class="amb-as-ex-sim">أسماء شبهه لسه بتتسكيّل — لو نفس المنتج دوس عليها: ${similar.map((k) => `<button type="button" class="amb-btn ghost sm" data-as-stop="${E(k)}">+ ${E(asNameInfo(k)?.name || k)}</button>`).join(' ')}</div>` : ''}
    ${adm ? `<div class="amb-as-ex-search"><input type="search" class="amb-as-ex-q" placeholder="🔎 اكتب اسم المنتج أو الحملة علشان توقفه…" autocomplete="off" value="${E(_asQ)}" /><div class="amb-as-ex-hits">${asHitsHtml()}</div></div>` : ''}
  </div>`;
}
async function asLoadNames(el) {
  if (_asNames || _asNamesBusy) return;
  const paint = () => { const box = el.querySelector('.amb-as-ex-hits'); if (box) { box.innerHTML = asHitsHtml(); asWireHits(el); } };
  _asNamesBusy = true; _asNamesErr = ''; paint();
  try { _asNames = (await api.get('/api/auto-scale/names')).names || []; } catch (e) { _asNamesErr = e.message || 'تعذّر تحميل الأسماء'; }
  _asNamesBusy = false; paint();
}
async function asSetStopped(next, message) {
  try {
    _autoScale = await api.put('/api/auto-scale/config', { excludedNames: next });
    UI.toast(message, 'success');
    for (const c of _scaleData?.cards || []) if (next.includes(c.nameKey)) bulkSel.delete(c.sourceCampaignId); // a stopped campaign never stays ticked for a bulk scale
    if (_scaleData) rerenderScale();
  } catch (e) { UI.toast(e.message, 'error'); }
  renderAutoScale(_autoScale).catch(() => {});
}
function asWireHits(el) {
  el.querySelectorAll('[data-as-stop]').forEach((b) => {
    b.onmousedown = (ev) => ev.preventDefault();
    b.onclick = () => {
      const key = b.dataset.asStop; const n = asNameInfo(key);
      b.disabled = true; _asQ = ''; _asSimilar = [...new Set([..._asSimilar, ...(n?.similar || [])])].filter((k) => k !== key);
      asSetStopped([...asStopped(), key], `«${n?.name || key}» اتوقف عن الاسكيل`);
    };
  });
}
function asWireExclude(el) {
  const q = el.querySelector('.amb-as-ex-q');
  if (q) {
    q.onfocus = () => asLoadNames(el);
    q.oninput = () => { _asQ = q.value; const box = el.querySelector('.amb-as-ex-hits'); if (box) { box.innerHTML = asHitsHtml(); asWireHits(el); } asLoadNames(el); };
  }
  asWireHits(el);
  el.querySelectorAll('[data-as-unstop]').forEach((b) => { b.onclick = () => { b.disabled = true; const key = b.dataset.asUnstop; asSetStopped(asStopped().filter((k) => k !== key), `«${asNameInfo(key)?.name || key}» رجع للاسكيل`); }; });
  if (!_asNames && !_asNamesAuto && asStopped().length && state.isAdmin) { _asNamesAuto = true; api.get('/api/auto-scale/names').then((r) => { if (!_asNames) { _asNames = r.names || []; renderAutoScale(_autoScale).catch(() => {}); } }).catch(() => {}); } // once: the chips show the proper spelling
}
const asClock = (iso) => { try { return iso ? new Date(iso).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'; } catch { return '—'; } };
const AS_ST = { DONE: '✅ تمّ', NOTHING: '— مفيش جاهز', PARTIAL: '⚠️ جزئي', FAILED: '❌ فشل', BUSY: '⏳ مشغول', TOO_LATE: '🕐 بكرة', WAITING: '⏸ مستني — هنرجعله', SKIPPED: '⏭️ اتخطّى', CANCELED: '⛔ اتوقف', RUNNING: '🔄 شغّال', UNKNOWN: '❓', STOPPED: '⛔ اتوقف', INTERRUPTED: '⚠️ اتقطع' };
const asSt = (s) => AS_ST[s] || (String(s || '').startsWith('STOPPED_') ? '⛔ اتوقف تلقائيًا' : E(s));
function autoScaleRows(accounts) {
  return (accounts || []).map((a) => `<div class="amb-as-row"><span class="n">${E(a.name || a.accountId)}</span><span class="s">${asSt(a.status)}</span><span class="m faint">${a.scaled ? a.scaled + ' اتسكيّلوا' : ''}${a.excluded ? ' · ' + a.excluded + ' متوقفين' : ''}${a.failed ? ' · ' + a.failed + ' فشلوا' : ''}${a.leftOver ? ' · ' + a.leftOver + ' فاضلين لبكرة' : ''}${a.reason ? ' — ' + E(a.reason) : ''}</span></div>`).join('');
}
function autoScaleHtml(d) {
  const c = d.config; const adm = state.isAdmin; const on = !!c.enabled;
  const run = d.run && d.running ? d.run : null; const last = d.lastRun;
  const edit = _autoEdit && adm ? `<div class="amb-as-edit">
      <label>بداية التشغيل (القاهرة)<input id="asRunAt" value="${E(c.runAtCairo)}" /></label>
      <label>آخر وقت يبدأ فيه (القاهرة)<input id="asRunUntil" value="${E(c.runUntilCairo)}" /></label>
      <label>موعد بدء الكامبينات<input id="asStartAt" value="${E(c.startAtCairo)}" /></label>
      <label>ميزانية الكامبين — الافتراضية (ج)<input id="asBudget" type="number" value="${E(c.budgetEgp)}" /></label>
      <label>الفاصل بين الكامبينات (ث)<input id="asGap" type="number" value="${E(c.gapSeconds)}" /></label>
      <label>أقصى عدد كامبينات للحساب في اليوم (لحد 100)<input id="asMax" type="number" value="${E(c.maxPerAccount)}" /></label>
      <label>أقصى عدد إجمالي في اليوم (كل الحسابات) — 0 = من غير حد<input id="asTotal" type="number" min="0" value="${E(c.maxTotalPerDay || 0)}" /></label>
      <label>حد تكلفة الأوردر للكامبين الفايز (ج) — كل ما زاد دخل كامبينات أكتر<input id="asCpa" type="number" value="${E(c.winnerCpaEgp)}" /></label>
      <label>أقل عدد أوردرات للكامبين علشان يتسكّل — كل ما زاد دخل كامبينات أقل<input id="asMin" type="number" min="1" max="100" value="${E(c.minOrders || 1)}" /></label>
      <label>بيختار الفايزين من أرقام<select id="asWindow"><option value="today" ${c.window !== 'yesterday' ? 'selected' : ''}>النهارده</option><option value="yesterday" ${c.window === 'yesterday' ? 'selected' : ''}>إمبارح</option></select></label>
      <label>أوقات تشغيل إضافية في اليوم (مثلًا 17:00 , 21:00)<input id="asExtra" value="${E((c.extraRunTimes || []).join(' , '))}" placeholder="سيبها فاضية = مرة واحدة في اليوم" /></label>
      <label>يعيد اسكيل الفايز بعد كام يوم؟ — 0 = مايعيدش أبدًا<input id="asRescale" type="number" min="0" value="${E(c.rescaleAfterDays || 0)}" /></label>
      <label class="amb-as-chk"><input id="asRetry" type="checkbox" ${c.retryFailed ? 'checked' : ''} /> يعيد المحاولة في الاسكيلات اللي فشلت بسبب حدود ميتا (لحد 3 مرات، ومابيعيدش اللي اتعمل منه جزء)</label>
      <div class="amb-as-accts"><div class="faint" style="margin-bottom:4px">الحسابات (علّم اللي عايزه يتسكيّل — وكل حساب ليه ميزانية وحد يومي وحد تكلفة خاصين، سيبهم فاضيين = الافتراضي):</div>${_autoAccounts ? '<div class="amb-as-acct amb-as-acct-h faint"><span>الحساب</span><span>ميزانية (ج)</span><span>أقصى يوميًا</span><span>حد التكلفة (ج)</span><span>أقل أوردرات</span></div>' + _autoAccounts.accounts.map((a) => `<div class="amb-as-acct"><label><input type="checkbox" data-as-acct="${E(a.id)}" ${a.included ? 'checked' : ''} /> ${E(a.name)}${a.isPrimary ? ' (الأساسي)' : ''}${a.reportOnly ? ' <span class="faint">(للمتابعة فقط — بيقرا إعلاناتها من ميتا مباشرة)</span>' : ''}</label><input type="number" data-as-budget="${E(a.id)}" placeholder="${E(c.budgetEgp)}" value="${a.budgetEgp ?? ''}" /><input type="number" data-as-max="${E(a.id)}" placeholder="${E(c.maxPerAccount)}" value="${a.maxPerDay ?? ''}" /><input type="number" data-as-cpa="${E(a.id)}" placeholder="${E(c.winnerCpaEgp)}" value="${a.winnerCpaEgp ?? ''}" /><input type="number" min="1" data-as-min="${E(a.id)}" placeholder="${E(c.minOrders || 1)}" value="${a.minOrders ?? ''}" /></div>`).join('') : '<span class="faint">بحمّل الحسابات…</span>'}</div>
      <div class="amb-as-est faint" style="grid-column:1/-1">أقصى ميزانية يومية جديدة لو الاسكيل وصل للحد: <b>${E(Math.round((c.maxTotalPerDay > 0 ? c.maxTotalPerDay : (_autoAccounts?.accounts || []).filter((a) => a.included).reduce((t, a) => t + (a.maxPerDay || c.maxPerAccount), 0)) * c.budgetEgp).toLocaleString('en-US'))} ج</b> (تقريبي — احسبه بميزانية الكامبين الافتراضية). اضغط «معاينة» تشوف العدد الحقيقي النهارده قبل ما تشغّل.</div>
      <div class="amb-as-actions" style="grid-column:1/-1"><button class="amb-btn primary sm" data-as="save">حفظ</button> <button class="amb-btn ghost sm" data-as="edit-close">إلغاء</button></div></div>` : '';
  const prev = _autoPreview ? `<div class="amb-as-prev"><b>المعاينة (مفيش حاجة اتكتبت على ميتا):</b> هيبدأوا ${E(_autoPreview.startAt.replace('T', ' '))} · ${E(_autoPreview.budgetEgp)} ج للكامبين${_autoPreview.accounts.map((a) => `<div>• <b>${E(a.name)}</b>: ${a.error ? '⚠️ ' + E(a.error) : a.willScale + ' كامبين جاهز (حد التكلفة ' + E(a.winnerCpaEgp) + ' ج، أقصى ' + E(a.cap) + ') × ' + E(a.budgetEgp) + ' ج = ' + E(a.dailyTotalEgp) + ' ج' + (a.leftOver ? ' (+' + a.leftOver + ' فاضلين)' : '') + (a.campaigns?.length ? ' — ' + a.campaigns.map(E).join('، ') : '') + (a.excluded ? ' <span class="faint">(⛔ اتساب ' + a.excluded + ' لمنتجات متوقفة: ' + (a.excludedCampaigns || []).map(E).join('، ') + ')</span>' : '')}</div>`).join('')}<div style="margin-top:6px"><b>إجمالي دلوقتي: ${E(_autoPreview.totalWillScale)} كامبين · ${E(_autoPreview.totalDailyEgp)} ج ميزانية يومية</b>${_autoPreview.maxTotalPerDay ? ' <span class="faint">(الحد الإجمالي ${E(_autoPreview.maxTotalPerDay)})</span>' : ''}</div></div>` : '';
  return `<div class="amb-as ${on ? 'on' : 'off'}">
    <div class="amb-as-h"><span class="t">🤖 اسكيل أوتوماتيك</span><span class="amb-as-badge ${on ? 'on' : 'off'}">${on ? 'شغّال' : 'مقفول'}</span>
      ${adm ? `<button class="amb-btn ${on ? 'ghost' : 'primary'} sm" data-as="toggle">${on ? 'اقفله' : 'افتحه'}</button>` : ''}</div>
    <div class="amb-as-line">بيشتغل كل يوم من <b>${E(c.runAtCairo)}</b> لحد <b>${E(c.runUntilCairo)}</b> (القاهرة)، وبعد 12 بليل بيستنى لحد <b>${E(c.runAtCairo)}</b> علشان يبقى فيه كامبينات وينر. بيسكيّل الكامبينات الجاهزة (أوردر على الأقل وتكلفة أوردر <b>${E(c.winnerCpaEgp)} ج</b> أو أقل) على <b>كل الحسابات واحد ورا التاني</b> (أحمد سامي الأول) — لحد <b>${E(c.maxPerAccount)}</b> للحساب${c.maxTotalPerDay > 0 ? ' و<b>' + E(c.maxTotalPerDay) + '</b> إجمالي' : ''} في اليوم${(c.extraRunTimes || []).length ? '، وبيشتغل كمان الساعة <b>' + c.extraRunTimes.map(E).join('</b> و<b>') + '</b>' : ''}${c.rescaleAfterDays > 0 ? '، والفايز بيتسكّل تاني بعد <b>' + E(c.rescaleAfterDays) + '</b> يوم' : ''}${c.retryFailed ? '، وبيعيد الفاشل' : ''} — <b>${E(c.budgetEgp)} ج</b> لكل كامبين${Object.keys(c.accountBudgets || {}).length ? " (وفيه ميزانية خاصة لـ " + Object.keys(c.accountBudgets).length + " حساب)" : ""}، CBO، ومجدولة تبدأ <b>${E(c.startAtCairo)}</b>.</div>
    <div class="amb-as-line faint">${on ? 'الشغل الجاي: ' + asClock(d.nextRunAt ? new Date(d.nextRunAt).toISOString() : null) : 'مقفول — مش هيعمل أي حاجة لحد ما تفتحه.'}${d.writeGate && d.writeGate.ok === false ? ' · 🛑 ' + E(d.writeGate.message || 'الكتابة على ميتا مقفولة') + ' (مش هيشتغل لحد ما تتفك)' : ''}</div>
    ${run ? `<div class="amb-as-run"><b>🔄 شغّال دلوقتي</b> منذ ${asClock(run.startedAt)}${autoScaleRows(run.accounts)}</div>` : ''}
    ${!run && last ? `<div class="amb-as-last"><b>آخر تشغيل</b> (${asClock(last.startedAt)}) — ${asSt(last.status)}${autoScaleRows(last.accounts)}</div>` : ''}
    ${adm ? `<div class="amb-as-actions"><button class="amb-btn ghost sm" data-as="preview">معاينة</button> <button class="amb-btn ghost sm" data-as="edit">الإعدادات</button> <button class="amb-btn primary sm" data-as="run" ${d.running ? 'disabled' : ''}>شغّل دلوقتي</button> ${d.running ? '<button class="amb-btn danger sm" data-as="stop">إيقاف</button>' : ''}</div>` : ''}
    ${edit}${prev}${asExcludeHtml(d)}</div>`;
}
async function renderAutoScale(cached) {
  const el = $('ambAutoScale'); if (!el) return;
  let d = cached || _autoScale;
  if (!cached) { try { d = await api.get('/api/auto-scale'); } catch { el.innerHTML = ''; return; } _autoScale = d; }
  el.innerHTML = autoScaleHtml(d);
  clearTimeout(_autoScaleTimer);
  if (d.running) { const tick = () => { if (document.activeElement?.classList?.contains('amb-as-ex-q')) { _autoScaleTimer = setTimeout(tick, 3000); return; } renderAutoScale().catch(() => {}); }; _autoScaleTimer = setTimeout(tick, 6000); } // never wipe the search box while the owner is typing in it
  asWireExclude(el);
  const shown = asStopped().join('|'); if (_scaleData && _asShown !== null && _asShown !== shown) rerenderScale(); _asShown = shown; // the ready list is redrawn only when the stopped list actually changed (never on the 6 s refresh)
  el.querySelectorAll('[data-as]').forEach((btn) => btn.addEventListener('click', async () => {
    const act = btn.dataset.as; btn.disabled = true;
    try {
      if (act === 'toggle') {
        const turnOn = !d.config.enabled;
        if (turnOn && !window.confirm('تفتح الاسكيل الأوتوماتيك؟\nمن ' + d.config.runAtCairo + ' لحد ' + d.config.runUntilCairo + ' كل يوم السيستم هيسكيّل لوحده (ولو فتحته جوّه الوقت ده هيبدأ على طول) الكامبينات الجاهزة على كل الحسابات بميزانية ' + d.config.budgetEgp + ' ج لكل كامبين، ومجدولة تبدأ ' + d.config.startAtCairo + '.\nتقدر تقفله في أي وقت.')) { btn.disabled = false; return; }
        _autoScale = await api.post('/api/auto-scale/enabled', { enabled: turnOn }); UI.toast(turnOn ? 'الاسكيل الأوتوماتيك اتفتح' : 'الاسكيل الأوتوماتيك اتقفل', 'success');
      } else if (act === 'run') {
        if (!window.confirm('يبدأ الاسكيل على كل الحسابات دلوقتي؟ (هيكتب على ميتا زي الاسكيل العادي بالظبط)')) { btn.disabled = false; return; }
        await api.post('/api/auto-scale/run-now', { confirm: true }); UI.toast('الاسكيل بدأ', 'success'); setTimeout(() => renderAutoScale().catch(() => {}), 1500); return;
      } else if (act === 'stop') { await api.post('/api/auto-scale/stop', {}); UI.toast('اتبعت طلب الإيقاف', 'success'); }
      else if (act === 'preview') { _autoPreview = null; UI.toast('بقرا الكامبينات الجاهزة من كل حساب…', 'info'); _autoPreview = await api.get('/api/auto-scale/preview'); }
      else if (act === 'edit') { _autoEdit = true; try { _autoAccounts = await api.get('/api/auto-scale/accounts'); } catch { _autoAccounts = null; } }
      else if (act === 'edit-close') _autoEdit = false;
      else if (act === 'save') {
        const perAcct = (attr) => { const o = {}; el.querySelectorAll('[' + attr + ']').forEach((i) => { if (i.value !== '') o[i.getAttribute(attr)] = Number(i.value); }); return o; };
        const boxes = [...el.querySelectorAll('[data-as-acct]')]; const budgets = {}; el.querySelectorAll('[data-as-budget]').forEach((i) => { if (i.value !== '') budgets[i.dataset.asBudget] = Number(i.value); });
        const chosen = boxes.filter((b) => b.checked).map((b) => b.dataset.asAcct);
        if (boxes.length && !chosen.length) throw new Error('علّم حساب واحد على الأقل.');
        const sameAccounts = (x, y) => x.length === y.length && x.every((id) => y.includes(id));
        _autoScale = await api.put('/api/auto-scale/config', { runAtCairo: $('asRunAt').value, runUntilCairo: $('asRunUntil').value, startAtCairo: $('asStartAt').value, budgetEgp: Number($('asBudget').value), gapSeconds: Number($('asGap').value), maxPerAccount: Number($('asMax').value), maxTotalPerDay: Number($('asTotal').value || 0), winnerCpaEgp: Number($('asCpa').value), minOrders: Number($('asMin').value || 1), window: $('asWindow').value, accountMinOrders: perAcct('data-as-min'), extraRunTimes: $('asExtra').value.split(/[\s,،;]+/).filter(Boolean), rescaleAfterDays: Number($('asRescale').value || 0), retryFailed: $('asRetry').checked, accountBudgets: budgets, accountMax: perAcct('data-as-max'), accountCpa: perAcct('data-as-cpa'), accountIds: sameAccounts(chosen, (_autoAccounts?.accounts || []).filter((a) => !a.reportOnly).map((a) => a.id)) ? null : chosen });
        _autoEdit = false; UI.toast('اتحفظت', 'success');
      }
    } catch (e) { UI.toast(e.message, 'error'); }
    renderAutoScale(_autoScale).catch(() => {});
  }));
}

let _scaleData = null; // last /scale/winners payload (re-rendered locally on card interaction)
async function renderScaleWinners(cached) {
  const el = $('ambScaleWinners');
  if (!el) return;
  let data = cached || _scaleData;
  if (!cached) {
    try { data = await api.get(`/api/ai-media-buyer/scale/winners?window=${state.window}${acctQS()}`); }
    catch { el.innerHTML = ''; return; }
    _scaleData = data;
  }
  const cards = (data.cards || []).filter((c) => c.decisionStatus === 'PENDING' || c.decisionStatus === 'FAILED' || (scaleUi.get(c.sourceCampaignId)?.open));
  if (!cards.length && !curRun()) { el.innerHTML = ''; return; }
  for (const id of [...bulkSel]) if (!cards.some((c) => c.sourceCampaignId === id)) bulkSel.delete(id);
  if (!bulkSel.size) bulkUi.open = false;
  el.innerHTML = `
    <div class="amb-scale-wrap">
      <div class="amb-scale-h">🚀 جاهزة للاسكيل <span class="faint">— طلب ≥ ${data.minOrders || 1} و CPA ≤ ${data.winnerCpaEgp} ج.م</span></div>
      ${data.writeGate && data.writeGate.ok === false ? `<div class="amb-bulk-progress" style="border-color:#ef4444;background:rgba(239,68,68,.08)"><b>🛑 ${E(data.writeGate.message || 'الكتابة على Meta مقفولة')}</b><div class="faint" style="margin-top:4px">الاسكيل مش هيتنفّذ لحد ما تلغي الإيقاف من <b>AI Operator</b> (زر «إلغاء الإيقاف» للمسؤول). مفيش حاجة هتتعمل على ميتا في الأثناء.</div></div>` : ''}
      ${bulkProgressHtml()}
      ${cards.length ? bulkBarHtml(cards) : ''}
      ${bulkUi.open && bulkSel.size ? bulkPanelHtml() : ''}
      ${cards.map(scaleCardHtml).join('')}
    </div>`;
  wireScaleCards(el, data);
  wireBulk(el);
  if (!cached) resumeBulk();
}
const rerenderScale = () => renderScaleWinners(_scaleData);

function scaleCardHtml(card) {
  const s = scaleState(card);
  return `<div class="amb-scale-card ${s.open ? 'open' : ''}" data-scw="${E(card.sourceCampaignId)}">
    <div class="amb-scale-top">
      ${state.canScale ? `<label class="amb-bulk-pick" title="حدّده للاسكيل المجمّع"><input type="checkbox" data-bulk-pick="${E(card.sourceCampaignId)}" ${bulkSel.has(card.sourceCampaignId) ? 'checked' : ''} /></label>` : ''}
      <div class="amb-scale-name">
        <div class="pn">${E(card.displayName)}</div>
        <div class="cn faint">${E(card.sourceCampaignName)}</div>
        ${isStoppedCard(card) ? '<div class="amb-scale-stopped">⛔ المنتج متوقف عن الاسكيل</div>' : ''}
        ${card.adsUnavailable ? `<div class="amb-scale-failed">⚠️ ${E(card.adsUnavailable)}</div>` : ''}
        ${card.decisionStatus === 'FAILED' ? `<div class="amb-scale-failed">⚠️ ${E(card.lastHint?.title || 'آخر محاولة اسكيل فشلت')}<br><span class="faint" style="font-weight:500;">${E(card.lastHint?.action || 'تأكد في «استنساخ وجدولة» إن مفيش نسخة اتعملت قبل ما تعيد.')}</span>${card.lastBatchId && ['RESUME', 'FIX_INPUT'].includes(card.lastHint?.retry) && state.canScale ? `<br><button class="amb-btn sm ghost" data-scw-act="resume" data-scw="${E(card.sourceCampaignId)}">🔄 كمّل الناقص (من غير تكرار)</button>` : ''}</div>` : ''}
      </div>
      <div class="amb-scale-nums">
        <div class="nb"><b>${fmtNum(card.orders)}</b><span>طلب</span></div>
        <div class="nb"><b>${fmtEGP(card.cpa)}</b><span>CPA</span></div>
        <div class="nb"><b>${fmtNum(card.winningCreativeCount)}</b><span>كرياتيف رابح</span></div>
      </div>
      <div class="amb-scale-cta">
        <span class="amb-badge scale">Recommended for Scaling</span>
        <button class="amb-btn ${s.open ? 'ghost' : 'primary'} sm" data-scw-act="toggle" data-scw="${E(card.sourceCampaignId)}">${s.open ? 'إغلاق' : 'Review Scale'}</button>
        ${!s.open ? `<button class="amb-btn ghost sm" data-scw-act="reject" data-scw="${E(card.sourceCampaignId)}">رفض</button>` : ''}
      </div>
    </div>
    ${s.open ? scaleExpandedHtml(card, s) : ''}
  </div>`;
}

function scaleExpandedHtml(card, s) {
  const sched = s.mode === 'SCHEDULE';
  const futureOk = !sched || cloneStartInFuture(s.date, s.time);
  const cid = E(card.sourceCampaignId);
  const isAbo = s.budgetMode === 'ABO';

  // --- CBO derived ---
  const cboSel = card.ads.filter((a) => s.sel.has(a.adId));
  const cboBudgetOk = Number(s.cboBudget) > 0;
  const cboReqAdSets = new Set(cboSel.map((a) => a.adsetId)).size;

  // --- ABO derived ---
  const aboTotalDaily = s.abo.reduce((t, sl) => t + (Number(sl.budget) || 0), 0);
  const aboInstances = s.abo.reduce((t, sl) => t + sl.sel.size, 0);

  const approve = scaleApproveState(card, s);
  const canApprove = approve.ok;

  return `<div class="amb-scale-exp">
    <div class="amb-scale-sec">
      <div class="t">الأداء</div>
      <div class="amb-scale-perf">
        <span><b>${fmtNum(card.orders)}</b> طلب</span>
        <span><b>${fmtEGP(card.cpa)}</b> CPA</span>
        <span><b>${fmtEGP(card.spend)}</b> صرف</span>
      </div>
      <div class="amb-scale-reco">${E(card.recommendation)}</div>
    </div>

    <div class="amb-scale-sec">
      <div class="t">نوع توزيع الميزانية</div>
      <div class="amb-scale-seg">
        <button class="${!isAbo ? 'on' : ''}" data-scw-bmode="CBO" data-scw="${cid}">CBO — ميزانية الحملة</button>
        <button class="${isAbo ? 'on' : ''}" data-scw-bmode="ABO" data-scw="${cid}">ABO — ميزانية مجموعات الإعلانات</button>
      </div>
      <div class="faint" style="font-size:11.5px; margin-top:4px;">المصدر: ${card.sourceBudgetType === 'ABO' ? 'ABO' : 'CBO'} — تقدر تغيّر قبل الموافقة.</div>
    </div>

    ${isAbo ? `
    <div class="amb-scale-sec">
      <div class="t" style="display:flex; align-items:center; justify-content:space-between;">
        <span>عدد الـ Ad Sets</span>
        <span class="amb-scale-step">
          <button data-scw-abo-dec data-scw="${cid}" ${s.abo.length <= 1 ? 'disabled' : ''}>−</button>
          <b>${s.abo.length}</b>
          <button data-scw-abo-inc data-scw="${cid}">+</button>
        </span>
      </div>
      ${s.abo.map((sl, i) => `
        <div class="amb-scale-slot">
          <div class="sh">Ad Set ${i + 1}</div>
          <div class="field" style="max-width:190px;">
            <label>الميزانية اليومية (ج.م)</label>
            <input type="number" min="1" step="1" placeholder="مثال: 300" value="${E(sl.budget)}" data-scw-abo-budget="${i}" data-scw="${cid}" />
          </div>
          <div class="slot-ads">
            ${card.ads.map((a) => scaleAdRow(a, sl.sel.has(a.adId), `data-scw-abo-ad="${i}:${E(a.adId)}" data-scw="${cid}"`)).join('')}
          </div>
        </div>`).join('')}
      <div class="faint" style="font-size:11.5px;">نفس الإعلان في أكثر من Ad Set = نُسخ مقصودة (يُنشأ إعلان لكل تعيين).</div>
    </div>
    ` : `
    <div class="amb-scale-sec">
      <div class="t">الإعلانات الرابحة — اختَر ما تريد اسكيله</div>
      ${card.ads.map((a) => scaleAdRow(a, s.sel.has(a.adId), `data-scw-ad="${E(a.adId)}" data-scw="${cid}"`)).join('')}
      <div class="field" style="max-width:210px; margin-top:8px;">
        <label>ميزانية الحملة اليومية (ج.م / يوم)</label>
        <input type="number" min="1" step="1" placeholder="مثال: 500" value="${E(s.cboBudget)}" data-scw-cbo-budget data-scw="${cid}" />
      </div>
    </div>
    `}

    <div class="amb-scale-sec">
      <div class="t">تشغيل الحملة</div>
      <div class="amb-field-grid">
        <label class="amb-radio-row ${!sched ? 'sel' : ''}" style="cursor:pointer;">
          <input type="radio" name="scwmode-${cid}" value="RUN_NOW" ${!sched ? 'checked' : ''} data-scw-mode data-scw="${cid}" />
          <span class="rr-main">تشغيل الآن — Run Now</span>
        </label>
        <label class="amb-radio-row ${sched ? 'sel' : ''}" style="cursor:pointer;">
          <input type="radio" name="scwmode-${cid}" value="SCHEDULE" ${sched ? 'checked' : ''} data-scw-mode data-scw="${cid}" />
          <span class="rr-main">جدولة البداية — Schedule Start</span>
        </label>
      </div>
      ${sched ? `<div class="amb-field-grid" style="margin-top:6px;">
        <div class="field" style="max-width:180px;"><label>Start Date</label><input type="date" value="${E(s.date)}" min="${E(cairoDateStr(0))}" data-scw-date data-scw="${cid}" /></div>
        <div class="field" style="max-width:150px;"><label>Start Time</label><input type="time" value="${E(s.time)}" data-scw-time data-scw="${cid}" /></div>
        <div class="field" style="max-width:160px;"><label>Timezone</label><input type="text" value="Africa/Cairo" disabled readonly /></div>
      </div>
      ${futureOk ? '' : `<div class="faint" style="font-size:12px; color:var(--amb-red); margin-top:4px;">The selected start date and time must be in the future.</div>`}` : ''}
    </div>

    <div class="amb-scale-sec summary">
      <div class="t">الملخص النهائي</div>
      ${isAbo ? `
        <div class="amb-scale-sum">
          <div><span>الحملة الجديدة</span><b>${E(card.proposedScaleCampaignName)}</b></div>
          <div><span>نوع الميزانية</span><b>ABO</b></div>
        </div>
        ${s.abo.map((sl, i) => `<div class="amb-scale-sumline">Ad Set ${i + 1}: <b>${Number(sl.budget) > 0 ? fmtEGP(Number(sl.budget)) + '/يوم' : '—'}</b> · ${sl.sel.size} إعلان</div>`).join('')}
        <div class="amb-scale-sum" style="margin-top:6px;">
          <div><span>إجمالي الميزانية اليومية</span><b>${fmtEGP(aboTotalDaily)}/يوم</b></div>
          <div><span>Ad instances</span><b>${aboInstances}</b></div>
          <div><span>التشغيل</span><b>${sched ? `${fmtDMY(s.date)} ${fmt12h(s.time)} — القاهرة` : 'الآن'}</b></div>
        </div>
      ` : `
        <div class="amb-scale-sum">
          <div><span>الحملة الجديدة</span><b>${E(card.proposedScaleCampaignName)}</b></div>
          <div><span>نوع الميزانية</span><b>CBO</b></div>
          <div><span>ميزانية الحملة</span><b>${cboBudgetOk ? fmtEGP(Number(s.cboBudget)) + '/يوم' : '—'}</b></div>
          <div><span>Ad Sets</span><b>${cboReqAdSets}</b></div>
          <div><span>Ads</span><b>${cboSel.length}</b></div>
          <div><span>التشغيل</span><b>${sched ? `${fmtDMY(s.date)} ${fmt12h(s.time)} — القاهرة` : 'الآن'}</b></div>
        </div>
      `}
    </div>

    <div class="amb-scale-actions">
      <button class="amb-btn primary" data-scw-act="approve" data-scw="${cid}" ${canApprove ? '' : 'disabled'}>${state.canScale ? 'موافق على الاسكيل' : 'الاسكيل متاح للأدمن والمانجر فقط'}</button>
      <button class="amb-btn ghost" data-scw-act="cancel" data-scw="${cid}">إلغاء</button>
      <div class="amb-scale-hint" ${canApprove ? 'hidden' : ''}>${E(approve.reason)}</div>
    </div>
  </div>`;
}

function wireScaleCards(root, data) {
  const byId = new Map((data.cards || []).map((c) => [c.sourceCampaignId, c]));
  const rerender = rerenderScale;

  root.querySelectorAll('[data-scw-act]').forEach((btn) => {
    const id = btn.dataset.scw;
    const card = byId.get(id);
    const s = card ? scaleState(card) : null;
    btn.onclick = async () => {
      if (!card) return;
      if (btn.dataset.scwAct === 'toggle' || btn.dataset.scwAct === 'cancel') { s.open = btn.dataset.scwAct === 'toggle' ? !s.open : false; rerender(); return; }
      if (btn.dataset.scwAct === 'reject') {
        if (!(await UI.confirmModal({ title: 'رفض الاسكيل', message: `مش هتظهر توصية اسكيل جديدة لـ «${E(card.displayName)}» تاني إلا لو ظهر أداء جديد مؤهل.`, confirmLabel: 'رفض', danger: true }))) return;
        try { await api.post('/api/ai-media-buyer/scale/reject', { sourceCampaignId: card.sourceCampaignId, sourceCampaignName: card.sourceCampaignName, productName: card.productName, windowLabel: card.window.label, ...acctBody() }); UI.toast('تم الرفض'); scaleUi.delete(card.sourceCampaignId); rerender(); }
        catch (e) { UI.toast(e.message, 'error'); }
        return;
      }
      if (btn.dataset.scwAct === 'resume') {
        if (!card.lastBatchId) return;
        if (!(await UI.confirmModal({ title: 'كمّل الناقص', message: `هيتكمّل اللي ناقص في كامبين الاسكيل بتاع «${card.displayName}» من غير ما يتكرر أي حاجة اتعملت. متابعة؟`, confirmLabel: 'كمّل', danger: true }))) return;
        btn.disabled = true;
        try { await api.post(`/api/ai-media-buyer/clone/batches/${encodeURIComponent(card.lastBatchId)}/resume`, {}); UI.toast('اتبعت طلب الاستئناف — تابع «استنساخ وجدولة».'); } catch (e) { UI.toast(e.message, 'error'); btn.disabled = false; }
        return;
      }
      if (btn.dataset.scwAct === 'approve') {
        const sched = s.mode === 'SCHEDULE';
        if (sched && !cloneStartInFuture(s.date, s.time)) { UI.toast('The selected start date and time must be in the future.', 'error'); return; }
        let body; let summary;
        if (s.budgetMode === 'ABO') {
          if (!scaleAboValid(s)) { UI.toast('كل Ad Set لازم ميزانية أكبر من صفر وإعلان واحد على الأقل.', 'error'); return; }
          const adSets = s.abo.map((sl) => ({ dailyBudgetEgp: Number(sl.budget), selectedAdIds: [...sl.sel] }));
          body = { budgetMode: 'ABO', sourceCampaignId: card.sourceCampaignId, adSets, startMode: s.mode, startAt: sched ? `${s.date}T${s.time}` : null, window: state.window };
          const total = adSets.reduce((t, x) => t + x.dailyBudgetEgp, 0);
          const inst = adSets.reduce((t, x) => t + x.selectedAdIds.length, 0);
          summary = `ABO — ${adSets.length} Ad Set، إجمالي ${fmtEGP(total)}/يوم، ${inst} إعلان.`;
        } else {
          const selectedAdIds = card.ads.filter((a) => s.sel.has(a.adId)).map((a) => a.adId);
          if (!selectedAdIds.length) { UI.toast('اختر إعلانًا واحدًا على الأقل.', 'error'); return; }
          if (!(Number(s.cboBudget) > 0)) { UI.toast('أدخل ميزانية الحملة.', 'error'); return; }
          body = { budgetMode: 'CBO', sourceCampaignId: card.sourceCampaignId, selectedAdIds, campaignBudgetEgp: Number(s.cboBudget), startMode: s.mode, startAt: sched ? `${s.date}T${s.time}` : null, window: state.window };
          summary = `CBO — ميزانية الحملة ${fmtEGP(Number(s.cboBudget))}/يوم، ${selectedAdIds.length} إعلان.`;
        }
        const ok = await UI.confirmModal({
          title: isViewOnly() ? `تأكيد الاسكيل — حساب ${E(viewAcctName())}` : 'تأكيد الاسكيل',
          message: `${isViewOnly() ? `<b>الحساب: ${E(viewAcctName())}</b><br>` : ''}هيتم إنشاء حملة <b>${E(card.proposedScaleCampaignName)}</b> (متوقفة) بنسخة مطابقة للمصدر.<br>${E(summary)}<br>${sched ? `التشغيل: ${fmtDMY(s.date)} — ${fmt12h(s.time)} — Africa/Cairo.` : 'تشغيل الآن بعد اكتمال النسخ.'}<br>حملة المصدر مش هتتغير. متابعة؟`,
          confirmLabel: sched ? 'موافق وجدولة' : 'موافق وتشغيل', danger: true,
        });
        if (!ok) return;
        // The backend BLOCKS until the clone tree is fully built (or fails).
        btn.disabled = true; btn.textContent = 'جاري إنشاء حملة الاسكيل...';
        try {
          const r = await api.post('/api/ai-media-buyer/scale/execute', { ...body, ...acctBody() });
          UI.toast(`✅ تم إنشاء حملة الاسكيل بنجاح — ${E(r.scaleCampaignName)} · ${E(r.budgetMode || '')} · ${fmtNum(r.adSetsCreated)} مجموعة · ${fmtNum(r.adsCreated)} إعلان (متوقفة)`);
          scaleUi.delete(card.sourceCampaignId);
          route();
          askSingleDuplicate(card, body, r);
        } catch (e) {
          UI.toast(`فشل إنشاء حملة الاسكيل: ${e.message}`, 'error');
          btn.disabled = false; btn.textContent = 'موافق على الاسكيل';
        }
        return;
      }
    };
  });

  const cardOf = (elm) => byId.get(elm.closest('[data-scw]')?.dataset.scw);

  root.querySelectorAll('[data-scw-bmode]').forEach((b) => {
    b.onclick = () => { const card = cardOf(b); if (card) { scaleState(card).budgetMode = b.dataset.scwBmode === 'ABO' ? 'ABO' : 'CBO'; rerenderScale(); } };
  });
  root.querySelectorAll('[data-scw-abo-inc]').forEach((b) => {
    b.onclick = () => { const card = cardOf(b); if (!card) return; const s = scaleState(card); s.abo.push({ budget: '', sel: new Set() }); rerenderScale(); };
  });
  root.querySelectorAll('[data-scw-abo-dec]').forEach((b) => {
    b.onclick = () => { const card = cardOf(b); if (!card) return; const s = scaleState(card); if (s.abo.length > 1) s.abo.pop(); rerenderScale(); };
  });
  root.querySelectorAll('[data-scw-abo-budget]').forEach((inp) => {
    inp.oninput = () => { const card = cardOf(inp); if (!card) return; scaleState(card).abo[Number(inp.dataset.scwAboBudget)].budget = inp.value; syncScaleApprove(card); };
    inp.onchange = () => rerenderScale();
  });
  root.querySelectorAll('[data-scw-abo-ad]').forEach((cb) => {
    cb.onclick = () => {
      const card = cardOf(cb); if (!card) return;
      const [i, adId] = cb.dataset.scwAboAd.split(':');
      const slot = scaleState(card).abo[Number(i)];
      if (cb.checked) slot.sel.add(adId); else slot.sel.delete(adId);
      rerenderScale();
    };
  });
  root.querySelectorAll('[data-scw-cbo-budget]').forEach((inp) => {
    inp.oninput = () => { const card = cardOf(inp); if (!card) return; scaleState(card).cboBudget = inp.value; syncScaleApprove(card); };
    inp.onchange = () => rerenderScale();
  });
  root.querySelectorAll('[data-scw-ad]').forEach((cb) => {
    cb.onclick = () => { const card = cardOf(cb); if (!card) return; const s = scaleState(card); if (cb.checked) s.sel.add(cb.dataset.scwAd); else s.sel.delete(cb.dataset.scwAd); rerenderScale(); };
  });
  root.querySelectorAll('[data-scw-mode]').forEach((r) => {
    r.onchange = () => { const card = cardOf(r); if (card) { scaleState(card).mode = r.value === 'SCHEDULE' ? 'SCHEDULE' : 'RUN_NOW'; rerenderScale(); } };
  });
  root.querySelectorAll('[data-scw-date]').forEach((d) => { d.onchange = () => { const card = cardOf(d); if (card) { scaleState(card).date = d.value || cairoDateStr(1); rerenderScale(); } }; });
  root.querySelectorAll('[data-scw-time]').forEach((t) => { t.onchange = () => { const card = cardOf(t); if (card) { scaleState(card).time = /^\d{1,2}:\d{2}$/.test(t.value) ? t.value : '00:00'; rerenderScale(); } }; });
}


// ---------------------------------------------------------------------------
// Bulk Scale (اسكيل مجمّع) — tick several «جاهزة للاسكيل» campaigns, enter the budget/details once, approve once. The server then scales them ONE BY ONE
// (the first now, each next one `gap` later) through the SAME executeScale as the single flow. The single-campaign flow above is untouched.
// ---------------------------------------------------------------------------
const bulkSel = new Set(); // sourceCampaignIds ticked for the bulk scale
const bulkUi = { open: false, mode: 'CBO', common: '', rows: new Map(), startMode: 'RUN_NOW', date: '', time: '00:00', gapMin: 1, busy: false }; // 1 minute between campaigns by default (steady: Meta's per-account call quota, not our speed, is what limits a day of scaling); faster presets stay one click away
const gapText = (min) => { const m = Number(min) || 0; return m < 1 ? Math.round(m * 60) + ' ثانية' : (Math.round(m * 10) / 10) + ' دقيقة'; };
const GAP_PRESETS = [[0.1, 'أسرع 6 ث'], [0.25, 'سريع 15 ث'], [0.5, 'متوسط 30 ث'], [1, 'آمن 1 د'], [2, 'بطيء 2 د']];
// Bulk scale runs PER AD ACCOUNT: Ahmed Samy's keeps running (and keeps being polled) while you look at Hady or start a bulk scale there. `bulkRuns` = account → its last batch payload.
const bulkRuns = new Map(); const bulkPolls = new Map(); // batchId -> interval
const acctKey = () => state.account || 'PRIMARY';
const curRun = () => bulkRuns.get(acctKey()) || null;

function bulkRow(card) {
  let r = bulkUi.rows.get(card.sourceCampaignId);
  if (!r) {
    const best = card.bestWinnerAdId ? [card.bestWinnerAdId] : (card.defaults.selectedAdIds || []).slice(0, 1);
    r = { budget: '', selCbo: new Set(card.defaults.selectedAdIds || []), selAbo: new Set(best), open: false };
    bulkUi.rows.set(card.sourceCampaignId, r);
  }
  return r;
}
const bulkSelOf = (r) => (bulkUi.mode === 'ABO' ? r.selAbo : r.selCbo);
function bulkCards() { return (_scaleData?.cards || []).filter((c) => bulkSel.has(c.sourceCampaignId)); }
/** Why «موافق على الاسكيل المجمّع» is (or isn't) clickable. */
function bulkApproveState(cards) {
  if (!state.canScale) return { ok: false, reason: 'الاسكيل متاح للأدمن والمانجر فقط.' };
  if (!cards.length) return { ok: false, reason: 'علّم على كامبين واحد على الأقل.' };
  if (cards.length > 15) return { ok: false, reason: 'الحد الأقصى 15 كامبين في المرة.' };
  const u = bulkUi;
  if (!(u.gapMin >= 0.08 && u.gapMin <= 15)) return { ok: false, reason: 'الفاصل بين الكامبينات لازم بين 5 ثواني و 15 دقيقة.' };
  if (u.startMode === 'SCHEDULE' && !cloneStartInFuture(u.date, u.time)) return { ok: false, reason: 'لازم يكون تاريخ ووقت البداية في المستقبل.' };
  for (const c of cards) {
    const r = bulkRow(c);
    if (!(Number(r.budget) > 0)) return { ok: false, reason: `أدخل ميزانية أكبر من صفر لـ «${c.displayName}».` };
    if (bulkSelOf(r).size < 1) return { ok: false, reason: `اختر إعلانًا واحدًا على الأقل لـ «${c.displayName}».` };
  }
  return { ok: true, reason: '' };
}
function syncBulkApprove() {
  const btn = document.querySelector('[data-bulk-act="approve"]'); if (!btn) return;
  const { ok, reason } = bulkApproveState(bulkCards());
  btn.disabled = !ok || bulkUi.busy;
  const hint = document.querySelector('.amb-bulk-hint'); if (hint) { hint.textContent = ok ? '' : reason; hint.hidden = ok; }
  const tot = document.querySelector('[data-bulk-total]'); if (tot) tot.textContent = bulkTotalText(bulkCards());
  const gt = document.querySelector('[data-bulk-gaptxt]'); if (gt) gt.textContent = gapText(bulkUi.gapMin);
}
function bulkTotalText(cards) {
  const sum = cards.reduce((t, c) => { const r = bulkRow(c); const b = Number(r.budget) || 0; return t + b; }, 0);
  return `${cards.length} كامبين · إجمالي ميزانية يومية ${fmtEGP(sum)}`;
}
const bulkBudgetLabel = () => (bulkUi.mode === 'ABO' ? 'ميزانية الـ Ad Set (ج.م/يوم)' : 'ميزانية الحملة (ج.م/يوم)');

function bulkBarHtml(cards) {
  if (!state.canScale) return '';
  const n = bulkSel.size;
  const allIds = cards.filter((c) => !isStoppedCard(c)).map((c) => c.sourceCampaignId); // «تحديد الكل» leaves stopped products out
  const allOn = allIds.length > 0 && allIds.every((id) => bulkSel.has(id));
  return `<div class="amb-bulk-bar">
    <label class="amb-bulk-all"><input type="checkbox" data-bulk-all ${allOn ? 'checked' : ''} /> <span>تحديد الكل (${allIds.length})</span></label>
    <span class="amb-bulk-n">${n ? `✓ اتحدد ${n} كامبين` : 'علّم على الكامبينات اللي عايز تسكيل فيها مرة واحدة'}</span>
    <button class="amb-btn primary sm" data-bulk-act="${bulkUi.open ? 'close' : 'open'}" ${n || bulkUi.open ? '' : 'disabled'}>${bulkUi.open ? 'إغلاق' : '🚀 اسكيل مجمّع'}</button>
  </div>`;
}

function bulkPanelHtml() {
  const cards = bulkCards(); const u = bulkUi; const sched = u.startMode === 'SCHEDULE';
  const ap = bulkApproveState(cards);
  const gapOk = u.gapMin >= 0.08 && u.gapMin <= 15;
  const futureOk = !sched || cloneStartInFuture(u.date, u.time);
  return `<div class="amb-bulk-panel">
    ${cards.length > 5 ? `<div class="amb-scale-failed" style="margin:10px 0 0;">⚠️ اخترت ${cards.length} كامبين. الأنسب 5 في المرة لكل حساب (وبعدين 5 تانيين بعد 30–60 دقيقة) عشان ميتا ماتحطش حد طلبات. لو ميتا وقفتها السيستم بيوقف لوحده.</div>` : ''}
    <div class="amb-scale-sec">
      <div class="t">نوع توزيع الميزانية (لكل الكامبينات المحددة)</div>
      <div class="amb-scale-seg">
        <button class="${u.mode === 'CBO' ? 'on' : ''}" data-bulk-mode="CBO">CBO — ميزانية الحملة</button>
        <button class="${u.mode === 'ABO' ? 'on' : ''}" data-bulk-mode="ABO">ABO — ميزانية مجموعة الإعلانات</button>
      </div>
      <div class="faint" style="font-size:11.5px; margin-top:4px;">${u.mode === 'ABO' ? 'كل منتج بيتعمله Ad Set واحد بالإعلانات اللي تحددها. لو عايز أكتر من Ad Set لمنتج، اسكيله لوحده.' : 'كل منتج بيتعمله حملة CBO بالإعلانات اللي تحددها.'}</div>
    </div>
    <div class="amb-scale-sec">
      <div class="t">الميزانية</div>
      <div class="amb-bulk-common">
        <div class="field" style="max-width:200px;"><label>${bulkBudgetLabel()} — لكل المنتجات</label><input type="number" min="1" step="1" placeholder="مثال: 300" value="${E(u.common)}" data-bulk-common /></div>
        <button class="amb-btn ghost sm" data-bulk-act="apply-common">طبّقها على الكل</button>
        <span class="faint" style="font-size:11.5px;">تقدر تعدّل كل منتج لوحده تحت.</span>
      </div>
    </div>
    <div class="amb-scale-sec">
      <div class="t">المنتجات المحددة (${cards.length})</div>
      ${cards.map((c) => bulkRowHtml(c)).join('')}
    </div>
    <div class="amb-scale-sec">
      <div class="t">التشغيل</div>
      <div class="amb-field-grid">
        <label class="amb-radio-row ${!sched ? 'sel' : ''}" style="cursor:pointer;"><input type="radio" name="bulkmode" value="RUN_NOW" ${!sched ? 'checked' : ''} data-bulk-start /><span class="rr-main">تشغيل الآن — Run Now</span></label>
        <label class="amb-radio-row ${sched ? 'sel' : ''}" style="cursor:pointer;"><input type="radio" name="bulkmode" value="SCHEDULE" ${sched ? 'checked' : ''} data-bulk-start /><span class="rr-main">جدولة البداية — Schedule Start</span></label>
      </div>
      ${sched ? `<div class="amb-field-grid" style="margin-top:6px;">
        <div class="field" style="max-width:180px;"><label>Start Date</label><input type="date" value="${E(u.date)}" min="${E(cairoDateStr(0))}" data-bulk-date /></div>
        <div class="field" style="max-width:150px;"><label>Start Time</label><input type="time" value="${E(u.time)}" data-bulk-time /></div>
        <div class="field" style="max-width:160px;"><label>Timezone</label><input type="text" value="Africa/Cairo" disabled readonly /></div>
      </div>${futureOk ? '' : `<div class="faint" style="font-size:12px; color:var(--amb-red); margin-top:4px;">The selected start date and time must be in the future.</div>`}` : ''}
      <div class="field" style="max-width:230px; margin-top:10px;"><label>الفاصل بين كل كامبين والتاني (دقيقة)</label><input type="number" min="0.08" max="15" step="0.05" value="${E(u.gapMin)}" data-bulk-gap /></div>
      <div class="amb-gap-presets">${GAP_PRESETS.map(([m, l]) => `<button type="button" class="amb-btn ghost sm ${Number(u.gapMin) === m ? 'on' : ''}" data-bulk-gap-preset="${m}">${l}</button>`).join('')}</div>
      ${gapOk ? '' : '<div class="faint" style="font-size:12px; color:var(--amb-red);">بين 5 ثواني و 15 دقيقة.</div>'}
      <div class="faint" style="font-size:11.5px; margin-top:4px;">بيعمل الأول فورًا، وبعد الفاصل بيبدأ اللي بعده وهكذا. كل كامبين بيتعمل زي الاسكيل العادي بالظبط (نسخة متوقفة + تحقق).${sched ? ' وقت البداية واحد لكل الكامبينات.' : ''}</div>
    </div>
    <div class="amb-scale-sec summary">
      <div class="t">الملخص النهائي</div>
      <div class="amb-scale-sum">
        <div><span>نوع الميزانية</span><b>${u.mode}</b></div>
        <div><span>العدد</span><b data-bulk-total>${bulkTotalText(cards)}</b></div>
        <div><span>التشغيل</span><b>${sched ? `${fmtDMY(u.date)} ${fmt12h(u.time)} — القاهرة` : 'الآن'}</b></div>
        <div><span>الفاصل</span><b data-bulk-gaptxt>${E(gapText(u.gapMin))}</b></div>
      </div>
    </div>
    <div class="amb-scale-actions">
      <button class="amb-btn primary" data-bulk-act="approve" ${ap.ok && !u.busy ? '' : 'disabled'}>${state.canScale ? 'موافق على الاسكيل المجمّع' : 'الاسكيل متاح للأدمن والمانجر فقط'}</button>
      <button class="amb-btn ghost" data-bulk-act="close">إلغاء</button>
      <div class="amb-scale-hint amb-bulk-hint" ${ap.ok ? 'hidden' : ''}>${E(ap.reason)}</div>
    </div>
  </div>`;
}

function bulkRowHtml(card) {
  const r = bulkRow(card); const sel = bulkSelOf(r); const cid = E(card.sourceCampaignId);
  return `<div class="amb-bulk-row" data-bulk-row="${cid}">
    <div class="amb-bulk-rowtop">
      <div class="amb-scale-name"><div class="pn">${E(card.displayName)}</div><div class="cn faint">${E(card.sourceCampaignName)} · ${fmtNum(card.orders)} طلب · CPA ${fmtEGP(card.cpa)}</div></div>
      <div class="field" style="max-width:170px;"><label>${bulkBudgetLabel()}</label><input type="number" min="1" step="1" value="${E(r.budget)}" data-bulk-budget="${cid}" /></div>
      <button class="amb-btn ghost sm" data-bulk-ads="${cid}">الإعلانات (${sel.size}/${card.ads.length}) ${r.open ? '▴' : '▾'}</button>
      <button class="amb-btn ghost sm" data-bulk-drop="${cid}" title="شيل من الاسكيل المجمّع">✕</button>
    </div>
    ${r.open ? `<div class="amb-bulk-ads">${card.ads.map((a) => scaleAdRow(a, sel.has(a.adId), `data-bulk-ad="${E(a.adId)}" data-bulk-card="${cid}"`)).join('')}</div>` : ''}
  </div>`;
}

/** «دبلكيت للاسكيل»: once a scale finished, offer the SAME winners again as a second scale copy — the owner picks CBO or ABO (the budget is carried over: CBO→ABO = one ad set with the campaign budget, ABO→CBO = the sum). Nothing starts before his approval. */
const dupDone = (b) => (b?.items || []).filter((it) => it.status === 'DONE' && it.plan);
function dupPromptHtml(b) {
  const n = dupDone(b).length; if (!n) return '';
  return '<div class="amb-dup"><div class="amb-dup-h">🔁 عايز تعمل دبلكيت للاسكيل؟</div><div class="amb-dup-p">الاسكيل خلص ✓ — لو عايز نسخة تانية من ' + (n === 1 ? 'الكامبين اللي اتسكّلت' : n + ' كامبين اللي اتسكّلوا') + ' (نفس الإعلانات ونفس الميزانية)، اختار نوع الميزانية:</div>'
    + '<div class="amb-dup-b"><button class="amb-btn primary sm" data-dup-mode="CBO" data-dup-batch="' + E(b.id) + '">دبلكيت CBO — ميزانية الحملة</button><button class="amb-btn primary sm" data-dup-mode="ABO" data-dup-batch="' + E(b.id) + '">دبلكيت ABO — ميزانية المجموعة</button><button class="amb-btn ghost sm" data-bulk-act="dismiss">مش دلوقتي</button></div>'
    + '<div class="faint" style="font-size:11.5px;margin-top:6px;">هتتأكد الأول قبل ما يبدأ أي حاجة، والنسخ بتتعمل متوقفة زي الاسكيل العادي.</div></div>';
}
/** What the duplicate will be, for the confirmation (mirrors the server's conversion exactly). */
function dupPreview(it, mode) {
  const p = it.plan; const from = p.budgetMode; const sets = p.adSets || [];
  const budget = mode === from ? (from === 'CBO' ? Number(p.campaignBudgetEgp) : sets.reduce((t, s) => t + Number(s.dailyBudgetEgp || 0), 0)) : (from === 'CBO' ? Number(p.campaignBudgetEgp) : sets.reduce((t, s) => t + Number(s.dailyBudgetEgp || 0), 0));
  const ads = from === 'CBO' ? (p.selectedAdIds || []).length : new Set(sets.flatMap((s) => s.selectedAdIds || [])).size;
  return { label: it.label, budget, ads, adSets: mode === 'ABO' ? (from === 'ABO' ? sets.length : 1) : null };
}
async function runDuplicate(b, mode) {
  const items = dupDone(b).map((it) => ({ sourceCampaignId: it.sourceCampaignId, label: it.label, ...it.plan })); if (!items.length) { UI.toast('مفيش كامبينات اتسكّلت بنجاح عشان نعمل لها دبلكيت.', 'error'); return; }
  const rows = dupDone(b).map((it) => dupPreview(it, mode)); const total = rows.reduce((t, r) => t + r.budget, 0);
  const lines = rows.map((r, i) => (i + 1) + '. ' + r.label + ' — ' + fmtEGP(r.budget) + '/يوم · ' + r.ads + ' إعلان' + (r.adSets ? ' · ' + r.adSets + ' Ad Set' : '')).join('\n');
  const ok = await UI.confirmModal({ title: 'تأكيد دبلكيت الاسكيل (' + mode + ')', message: (isViewOnly() ? 'الحساب: ' + viewAcctName() + '\n' : '') + 'هيتم إنشاء ' + rows.length + ' حملة دبلكيت (' + mode + ') — نسخة تانية من الكامبينات اللي اتسكّلت، بنفس الإعلانات والميزانية، متوقفة، واحدة ورا التانية بفاصل ' + gapText((b.gapSeconds || 15) / 60) + ':\n' + lines + '\nإجمالي الميزانية اليومية ' + fmtEGP(total) + '.', confirmLabel: 'موافق وتشغيل', danger: true });
  if (!ok) return;
  try {
    const nb = await api.post('/api/ai-media-buyer/scale/duplicate', { items, budgetMode: mode, gapSeconds: b.gapSeconds || 60, ...acctBody() });
    bulkRuns.set(acctKey(), nb); UI.toast('بدأ دبلكيت الاسكيل (' + mode + ') — ' + nb.counts.total + ' كامبين'); rerenderScale(); startBulkPolling(nb.id, acctKey());
  } catch (e) { UI.toast('تعذّر بدء الدبلكيت: ' + e.message, 'error'); }
}

/** After a SINGLE scale succeeded: the same question as after a bulk one — «دبلكيت؟» with CBO / ABO. A small overlay (the approval modal of the real run follows). */
function askSingleDuplicate(card, body, result) {
  if (!state.canScale) return;
  const plan = body.budgetMode === 'ABO' ? { budgetMode: 'ABO', adSets: body.adSets || [] } : { budgetMode: 'CBO', selectedAdIds: body.selectedAdIds || [], campaignBudgetEgp: body.campaignBudgetEgp };
  const fake = { id: 'single', gapSeconds: 60, items: [{ sourceCampaignId: card.sourceCampaignId, label: card.displayName || card.proposedScaleCampaignName, status: 'DONE', plan }] };
  const overlay = document.createElement('div'); overlay.className = 'confirm-modal-overlay';
  overlay.innerHTML = '<div class="card confirm-modal-card"><div class="section-title" style="margin-top:0;">✅ تم الاسكيل — ' + E(result.scaleCampaignName || '') + '</div><p class="muted" style="margin:0 0 16px;">عايز تعمل <b>دبلكيت للاسكيل</b> (نسخة تانية من نفس الكامبين بنفس الإعلانات والميزانية)؟ اختار نوع الميزانية:</p><div class="toolbar" style="justify-content:flex-end;gap:8px;flex-wrap:wrap;"><button type="button" class="btn secondary" data-d="no">مش دلوقتي</button><button type="button" class="btn" data-d="CBO">دبلكيت CBO</button><button type="button" class="btn" data-d="ABO">دبلكيت ABO</button></div></div>';
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.querySelectorAll('[data-d]').forEach((b) => { b.onclick = () => { const d = b.dataset.d; close(); if (d !== 'no') runDuplicate(fake, d); }; });
}

const BULK_ST = { QUEUED: ['في الانتظار', ''], RUNNING: ['جاري الإنشاء…', 'run'], DONE: ['تم ✓', 'ok'], FAILED: ['فشل', 'bad'], CANCELED: ['اتلغى', 'dim'] };
function bulkProgressHtml() {
  const b = curRun(); if (!b) return '';
  const running = b.status === 'RUNNING';
  const nextIn = running && b.nextAt ? Math.max(0, Math.round((b.nextAt - Date.now()) / 1000)) : null;
  const head = running ? `⏳ اسكيل مجمّع شغال — ${b.counts.done + b.counts.failed}/${b.counts.total}${nextIn != null ? ` · اللي بعده بعد ${nextIn} ثانية` : ''}`
    : b.stopReason === 'RATE_LIMIT' ? '⏹ اتوقف تلقائيًا — ميتا حاطّة حد مؤقت على الحساب'
    : b.stopReason === 'WRITE_BLOCKED' ? '⏹ اتوقف — إيقاف الطوارئ / قفل الكتابة شغّال (ماحصلش أي حاجة على ميتا)'
    : b.stopReason === 'WAIT_TIMEOUT' ? '⏹ اتوقف تلقائيًا — كلون لسه شغال على ميتا (أكتر من 5 دقايق)'
    : b.status === 'CANCELED' ? '⏹ اتوقف الاسكيل المجمّع' : `✅ خلص الاسكيل المجمّع — تم ${b.counts.done} · فشل ${b.counts.failed}`;
  return `<div class="amb-bulk-progress ${running ? 'running' : ''}">
    <div class="amb-bulk-ph"><b>${head}</b>
      <span>${running ? '<button class="amb-btn ghost sm" data-bulk-act="cancel-run">إيقاف اللي لسه مابدأش</button>' : '<button class="amb-btn ghost sm" data-bulk-act="dismiss">إخفاء</button>'}</span></div>
    ${b.items.map((it) => { const [t, k] = BULK_ST[it.status] || [it.status, '']; return `<div class="amb-bulk-pi ${k}"><span class="l">${E(it.label)}</span><span class="s">${t}</span>${it.status === 'FAILED' && it.hint ? `<div class="e"><b>${E(it.hint.title)}</b> — ${E(it.hint.action)}${it.error ? `<div class="faint" style="font-size:11px;margin-top:4px;direction:auto;word-break:break-word">الرسالة الأصلية: ${E(it.error)}</div>` : ''}</div>` : it.error ? `<div class="e">${E(it.error)}</div>` : ''}${it.result?.scaleCampaignName ? `<div class="e faint">${E(it.result.scaleCampaignName)} · ${fmtNum(it.result.adSetsCreated)} مجموعة · ${fmtNum(it.result.adsCreated)} إعلان (متوقفة)</div>` : ''}</div>`; }).join('')}
    ${!running && state.canScale && b.counts.done > 0 ? dupPromptHtml(b) : ''}
    ${running ? '<div class="faint" style="font-size:11.5px; margin-top:6px;">تقدر تقفل الصفحة — الاسكيل بيكمل على السيرفر. (لو السيرفر اتعمله restart بيتوقف اللي لسه مابدأش.)</div>' : ''}
  </div>`;
}

function stopBulkPolling(id) { const t = bulkPolls.get(id); if (t) { clearInterval(t); bulkPolls.delete(id); } }
function startBulkPolling(id, key = acctKey()) {
  stopBulkPolling(id);
  const name = key === 'PRIMARY' ? (state.viewAccounts?.accounts.find((x) => x.id === state.viewAccounts?.primaryId)?.name || 'الحساب الأساسي') : (state.viewAccounts?.accounts.find((x) => x.id === key)?.name || key);
  bulkPolls.set(id, setInterval(async () => {
    try {
      const b = await api.get(`/api/ai-media-buyer/scale/bulk/${id}`);
      const wasRunning = bulkRuns.get(key)?.status === 'RUNNING';
      bulkRuns.set(key, b); if (acctKey() === key) rerenderScale(); // only repaint when that account is the one on screen
      if (b.status !== 'RUNNING') {
        stopBulkPolling(id);
        if (wasRunning) { UI.toast(`خلص الاسكيل المجمّع على ${name} — تم ${b.counts.done}${b.counts.failed ? ` · فشل ${b.counts.failed}` : ''}`, b.counts.failed ? 'error' : 'success'); if (acctKey() === key) { bulkSel.clear(); route(); } }
      }
    } catch { stopBulkPolling(id); }
  }, 4000));
}
/** Page (re)load / account switch: if a bulk scale of THIS account is still running on the server, show it again (the other accounts' keep being polled on their own). */
async function resumeBulk() {
  if (!state.canScale) return;
  try {
    const { batch } = await api.get('/api/ai-media-buyer/scale/bulk/latest'); // scoped to the account on screen by the X-Amb-Account header
    if (batch && batch.status === 'RUNNING' && !bulkPolls.has(batch.id)) { bulkRuns.set(acctKey(), batch); rerenderScale(); startBulkPolling(batch.id, acctKey()); }
    else if (batch && batch.status === 'RUNNING') { bulkRuns.set(acctKey(), batch); rerenderScale(); }
  } catch { /* the bulk feature is optional on the page */ }
}

function wireBulk(root) {
  const cards = _scaleData?.cards || [];
  const byId = new Map(cards.map((c) => [c.sourceCampaignId, c]));
  root.querySelectorAll('[data-bulk-pick]').forEach((cb) => {
    cb.onclick = (ev) => { ev.stopPropagation(); const id = cb.dataset.bulkPick; if (cb.checked) bulkSel.add(id); else bulkSel.delete(id); if (!bulkSel.size) bulkUi.open = false; rerenderScale(); };
  });
  const all = root.querySelector('[data-bulk-all]');
  if (all) all.onclick = () => {
    const visible = [...root.querySelectorAll('[data-bulk-pick]')].map((x) => x.dataset.bulkPick).filter((id) => !all.checked || !(byId.get(id) && isStoppedCard(byId.get(id))));
    if (all.checked) visible.forEach((id) => bulkSel.add(id)); else { visible.forEach((id) => bulkSel.delete(id)); bulkUi.open = false; }
    rerenderScale();
  };
  root.querySelectorAll('[data-bulk-act]').forEach((btn) => {
    btn.onclick = async () => {
      const act = btn.dataset.bulkAct;
      if (act === 'open') { if (!bulkUi.date) bulkUi.date = cairoDateStr(1); bulkUi.open = true; rerenderScale(); return; }
      if (act === 'close') { bulkUi.open = false; rerenderScale(); return; }
      if (act === 'dismiss') { bulkRuns.delete(acctKey()); rerenderScale(); return; }
      if (btn.dataset.dupMode) return; // handled below
      if (act === 'apply-common') { const v = bulkUi.common; if (!(Number(v) > 0)) { UI.toast('اكتب الميزانية الأول.', 'error'); return; } bulkCards().forEach((c) => { bulkRow(c).budget = String(v); }); rerenderScale(); return; }
      if (act === 'cancel-run') {
        const cur = curRun(); if (!cur) return;
        try { bulkRuns.set(acctKey(), await api.post(`/api/ai-media-buyer/scale/bulk/${cur.id}/cancel`, {})); rerenderScale(); UI.toast('اتبعت طلب الإيقاف — اللي اتعمل قبل كده فضل زي ما هو.'); } catch (e) { UI.toast(e.message, 'error'); }
        return;
      }
      if (act === 'approve') {
        const sel = bulkCards(); const ap = bulkApproveState(sel);
        if (!ap.ok) { UI.toast(ap.reason, 'error'); return; }
        const u = bulkUi; const sched = u.startMode === 'SCHEDULE';
        const items = sel.map((c) => {
          const r = bulkRow(c); const ids = c.ads.filter((a) => bulkSelOf(r).has(a.adId)).map((a) => a.adId);
          const base = { sourceCampaignId: c.sourceCampaignId, label: c.displayName, budgetMode: u.mode };
          return u.mode === 'ABO' ? { ...base, adSets: [{ dailyBudgetEgp: Number(r.budget), selectedAdIds: ids }] } : { ...base, selectedAdIds: ids, campaignBudgetEgp: Number(r.budget) };
        });
        const total = sel.reduce((t, c) => t + Number(bulkRow(c).budget), 0);
        const lines = sel.map((c, i) => `${i + 1}. ${c.displayName} — ${fmtEGP(Number(bulkRow(c).budget))}/يوم`).join('\n');
        const ok = await UI.confirmModal({
          title: isViewOnly() ? `تأكيد الاسكيل المجمّع — حساب ${viewAcctName()}` : 'تأكيد الاسكيل المجمّع',
          message: `${isViewOnly() ? `الحساب: ${viewAcctName()}\n` : ''}هيتم إنشاء ${sel.length} حملة اسكيل (${u.mode}) متوقفة بنسخة مطابقة للمصدر، واحدة ورا التانية بفاصل ${gapText(u.gapMin)}:\n${lines}\nإجمالي الميزانية اليومية ${fmtEGP(total)}.\n${sched ? `التشغيل: ${fmtDMY(u.date)} — ${fmt12h(u.time)} — Africa/Cairo.` : 'تشغيل الآن بعد اكتمال كل نسخة.'}\nحملات المصدر مش هتتغير. متابعة؟`,
          confirmLabel: sched ? 'موافق وجدولة' : 'موافق وتشغيل', danger: true,
        });
        if (!ok) return;
        u.busy = true; syncBulkApprove();
        try {
          const b = await api.post('/api/ai-media-buyer/scale/bulk', { items, startMode: u.startMode, startAt: sched ? `${u.date}T${u.time}` : null, gapSeconds: Math.round(u.gapMin * 60), window: state.window, ...acctBody() });
          bulkRuns.set(acctKey(), b); u.open = false; u.busy = false; bulkSel.clear(); sel.forEach((c) => { scaleUi.delete(c.sourceCampaignId); bulkUi.rows.delete(c.sourceCampaignId); });
          UI.toast(`بدأ الاسكيل المجمّع — ${b.counts.total} كامبين`); rerenderScale(); startBulkPolling(b.id, acctKey());
        } catch (e) { u.busy = false; UI.toast(`تعذّر بدء الاسكيل المجمّع: ${e.message}`, 'error'); syncBulkApprove(); }
      }
    };
  });
  root.querySelectorAll('[data-dup-mode]').forEach((btn) => { btn.onclick = () => { const b = curRun(); if (b && b.id === btn.dataset.dupBatch) runDuplicate(b, btn.dataset.dupMode); }; });
  root.querySelectorAll('[data-bulk-mode]').forEach((b) => { b.onclick = () => { bulkUi.mode = b.dataset.bulkMode === 'ABO' ? 'ABO' : 'CBO'; rerenderScale(); }; });
  const common = root.querySelector('[data-bulk-common]');
  if (common) common.oninput = () => { bulkUi.common = common.value; }; // no re-render on change: it would swallow the click on «طبّقها على الكل»
  root.querySelectorAll('[data-bulk-budget]').forEach((inp) => {
    inp.oninput = () => { const c = byId.get(inp.dataset.bulkBudget); if (c) { bulkRow(c).budget = inp.value; syncBulkApprove(); } };
  });
  root.querySelectorAll('[data-bulk-ads]').forEach((b) => { b.onclick = () => { const c = byId.get(b.dataset.bulkAds); if (c) { const r = bulkRow(c); r.open = !r.open; rerenderScale(); } }; });
  root.querySelectorAll('[data-bulk-drop]').forEach((b) => { b.onclick = () => { bulkSel.delete(b.dataset.bulkDrop); if (!bulkSel.size) bulkUi.open = false; rerenderScale(); }; });
  root.querySelectorAll('[data-bulk-ad]').forEach((cb) => {
    cb.onclick = () => { const c = byId.get(cb.dataset.bulkCard); if (!c) return; const set = bulkSelOf(bulkRow(c)); if (cb.checked) set.add(cb.dataset.bulkAd); else set.delete(cb.dataset.bulkAd); rerenderScale(); };
  });
  root.querySelectorAll('[data-bulk-start]').forEach((r) => { r.onchange = () => { bulkUi.startMode = r.value === 'SCHEDULE' ? 'SCHEDULE' : 'RUN_NOW'; if (!bulkUi.date) bulkUi.date = cairoDateStr(1); rerenderScale(); }; });
  const d = root.querySelector('[data-bulk-date]'); if (d) d.onchange = () => { bulkUi.date = d.value || cairoDateStr(1); syncBulkApprove(); };
  const t = root.querySelector('[data-bulk-time]'); if (t) t.onchange = () => { bulkUi.time = /^\d{1,2}:\d{2}$/.test(t.value) ? t.value : '00:00'; syncBulkApprove(); };
  const g = root.querySelector('[data-bulk-gap]'); if (g) { g.oninput = () => { bulkUi.gapMin = Number(g.value) || 0; syncBulkApprove(); }; }
  root.querySelectorAll('[data-bulk-gap-preset]').forEach((b) => { b.onclick = () => { bulkUi.gapMin = Number(b.dataset.bulkGapPreset); rerenderScale(); }; });
}

/**
 * The recommendation batch is generated for one period. When the selected
 * period differs, tell the owner and offer to re-run the AI on THIS period.
 * (Regeneration is analysis-only — it never executes / approves anything.)
 */
function renderRecBatchNote(active, w) {
  const el = $('ambRecBatchNote');
  if (!el) return;
  const batchLabel = active[0]?.timeWindow?.label || null;
  if (!batchLabel || batchLabel === w.label) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="amb-batchnote">
    <span>التوصيات الحالية محسوبة على فترة «${E(batchLabel)}». لتحليل الذكاء الاصطناعي على «${E(w.label)}»:</span>
    <button class="amb-btn primary sm" id="ambRegenForWin">توليد على «${E(w.label)}»</button>
  </div>`;
  $('ambRegenForWin').onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = '… بيحلل الفترة';
    try {
      const r = await api.post('/api/ai-media-buyer/recommendations/generate', { window: state.window, ...acctBody() });
      UI.toast(`✅ ${r.count} توصية على «${w.label}»`);
      route();
    } catch (err) { UI.toast(err.message, 'error'); e.target.disabled = false; e.target.textContent = `توليد على «${w.label}»`; }
  };
}

function homeHeader(ov, meta) {
  const name = (state.me?.name || '').split(/\s+/)[0] || '';
  const last = ov.syncStatus?.lastRun;
  const syncOk = last?.status === 'SUCCESS';
  const acctName = isViewOnly() ? viewAcctName() : (meta?.selectedAdAccount?.name || ov.syncStatus?.selectedAdAccount?.name || 'الحساب المتصل');
  const viewBanner = isViewOnly() ? `<div class="amb-batchnote" style="margin:0 0 12px;"><span>👁️ بتعرض حساب «${E(acctName)}» — أي موافقة أو اسكيل من هنا بيتنفّذ على حساب «${E(acctName)}» نفسه (مش الحساب الأساسي).</span></div>` : '';
  return `
    <div class="amb-head">
      <div>
        <h1>مرحباً ${E(name)} 👋</h1>
        <div class="sub">هنا ملخص أداء إعلاناتك اليوم والقرارات المقترحة من الذكاء الاصطناعي</div>
      </div>
      <div class="amb-head-tools">
        <span class="amb-chip ${syncOk ? '' : last?.status === 'FAILED' ? 'err' : 'warn'}"><span class="dot"></span>${last ? `محدّث ${timeAgo(last.at)}` : 'لم تتم مزامنة بعد'}</span>
        <span class="amb-select" title="الحساب الإعلاني">${ic('meta', 'ic')} ${E(acctName)}</span>
        <button class="amb-iconbtn" id="ambSync" title="مزامنة الآن">${ic('refresh', 'ic')}</button>
      </div>
    </div>${viewBanner}`;
}

/** Apple-style segmented period control + the real date/range under it. */
function windowBar(w) {
  return `
    <div class="amb-period">
      <div class="amb-seg" id="ambSeg">
        ${WINDOWS.map((x) => `<button class="amb-seg-btn ${x.key === state.window ? 'active' : ''}" data-win="${x.key}">${E(x.label)}</button>`).join('')}
      </div>
      <div class="amb-period-date">${E(windowDateText(w))}</div>
    </div>`;
}
function wireWindowBar() {
  document.querySelectorAll('#ambSeg [data-win]').forEach((b) => {
    b.onclick = () => {
      if (b.dataset.win === state.window) return;
      state.window = b.dataset.win;
      route(); // re-fetches every panel for the new period; never executes anything
    };
  });
}
function wireHeader() {
  const b = $('ambSync');
  if (b) b.onclick = syncNow;
  wireWindowBar();
}

async function syncNow() {
  const b = $('ambSync');
  if (b) b.classList.add('busy');
  try {
    const r = isViewOnly() ? await api.post(`/api/ai-media-buyer/view-accounts/${encodeURIComponent(state.account)}/sync?force=1`, {}) : await api.post('/api/ai-media-buyer/sync/run', {});
    if (r.ok === false) UI.toast(`المزامنة فشلت: ${r.error}`, 'error');
    else if (r.skipped) UI.toast(`المزامنة اتخطت: ${r.skipped}`, 'error');
    else UI.toast(`✅ اتزامن ${r.snapshotRows} صف`);
  } catch (err) {
    UI.toast(err.message, 'error');
  } finally {
    if (b) b.classList.remove('busy');
    route();
  }
}

function kpiCard(label, value, icon, tone, trendHtml) {
  const m = /(\d[\d.,]*)\s*(ج\.م|x)?/.exec(value);
  const num = m ? m[1] : value;
  const cur = m && m[2] ? m[2] : '';
  return `<div class="amb-kpi">
    <div class="k-top"><span class="k-label">${E(label)}</span><span class="k-ic ${tone}">${ic(icon, 'ic')}</span></div>
    <div class="k-val">${E(num)}${cur ? `<span class="cur">${E(cur)}</span>` : ''}</div>
    ${trendHtml || ''}
  </div>`;
}
/** lowerIsBetter inverts the good/bad colour (e.g. CPA going down is good). */
function trend(now, prev, lowerIsBetter) {
  const a = Number(now), b = Number(prev);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return '';
  const pct = ((a - b) / Math.abs(b)) * 100;
  if (Math.abs(pct) < 0.5) return `<div class="k-trend"><span class="muted">ثابت عن أمس</span></div>`;
  const up = pct > 0;
  const good = lowerIsBetter ? !up : up;
  return `<div class="k-trend ${good ? 'up' : 'down'}">${up ? '▲' : '▼'} ${Math.abs(Math.round(pct))}% <span class="muted">عن أمس</span></div>`;
}

// ---- filters ----
const CAT_META = {
  all: { label: 'الكل', dot: '' },
  need: { label: 'يحتاج قرار', dot: 'red' },
  SCALE: { label: 'فرص Scaling', dot: 'green' },
  PAUSE_CANDIDATE: { label: 'إيقاف', dot: 'red' },
  NEW_CREATIVE_NEEDED: { label: 'كرياتيف جديد', dot: 'blue' },
};
function renderFilters(active) {
  const counts = {
    all: active.length,
    need: active.length,
    SCALE: active.filter((r) => r.category === 'SCALE').length,
    PAUSE_CANDIDATE: active.filter((r) => r.category === 'PAUSE_CANDIDATE').length,
    NEW_CREATIVE_NEEDED: active.filter((r) => r.category === 'NEW_CREATIVE_NEEDED').length,
  };
  $('ambFilters').innerHTML = `
    ${Object.entries(CAT_META).map(([key, m]) => `
      <button class="amb-fbtn ${state.filter === key ? 'active' : ''}" data-f="${key}">
        ${m.dot ? `<span class="fdot ${m.dot}"></span>` : ''}${E(m.label)} <span class="fcount">(${counts[key] || 0})</span>
      </button>`).join('')}
    <div class="amb-search">${ic('search', 's-ic')}<input type="text" id="ambSearch" placeholder="ابحث عن حملة أو منتج..." value="${E(state.search)}" /></div>`;
  $('ambFilters').querySelectorAll('[data-f]').forEach((b) => {
    b.onclick = () => { state.filter = b.dataset.f; renderFilters(state.home.active); renderRecList(state.home.active); };
  });
  const s = $('ambSearch');
  s.oninput = () => { state.search = s.value; renderRecList(state.home.active); };
  s.onkeydown = (e) => { if (e.key === 'Enter') e.preventDefault(); };
}

function filteredRecs(active) {
  let list = active;
  if (state.filter !== 'all' && state.filter !== 'need') list = list.filter((r) => r.category === state.filter);
  const q = state.search.trim().toLowerCase();
  if (q) list = list.filter((r) => [r.entityName, r.campaignName, r.adsetName, r.adName, r.productName].some((x) => (x || '').toLowerCase().includes(q)));
  // Sorted by real order count first (explicit request: "الكامبين اللي
  // جايبه اوردرات أكتر تكون فوق") — priority and recency only break ties
  // between campaigns with the same order count (mostly the many 0-order
  // entries), they no longer outrank a campaign with real orders.
  const order = { P0: 0, P1: 1, P2: 2, P3: 3 };
  return [...list].sort((a, b) =>
    (b.currentMetrics?.purchases || 0) - (a.currentMetrics?.purchases || 0)
    || (order[a.priority] ?? 9) - (order[b.priority] ?? 9)
    || new Date(b.createdAt) - new Date(a.createdAt)
  );
}

function renderRecList(active) {
  const list = filteredRecs(active);
  const el = $('ambRecList');
  if (!el) return;
  el.innerHTML = list.length ? list.map(recCardV2).join('') : `<div class="amb-panel amb-empty">${isViewOnly() && !active.length ? `مفيش توصيات لحساب «${E(viewAcctName())}» لسه.<br><button class="amb-btn primary sm" id="ambGenView" style="margin-top:10px;">توليد توصيات لـ «${E(viewAcctName())}»</button>` : 'مفيش توصيات في التصنيف ده دلوقتي.'}</div>`;
  const gv = $('ambGenView');
  if (gv) gv.onclick = async () => {
    gv.disabled = true; gv.textContent = '… بيحلل الحساب';
    try { const r = await api.post('/api/ai-media-buyer/recommendations/generate', { window: state.window, ...acctBody() }); UI.toast(`✅ ${r.count} توصية لـ «${viewAcctName()}»`); route(); }
    catch (err) { UI.toast(err.message, 'error'); gv.disabled = false; gv.textContent = `توليد توصيات لـ «${viewAcctName()}»`; }
  };
  el.querySelectorAll('[data-rec]').forEach((b) => {
    const id = Number(b.dataset.rec);
    const act = b.dataset.act;
    if (act === 'approve') b.onclick = () => approveRec(id, b);
    else if (act === 'reject') b.onclick = () => rejectRec(id);
    else if (act === 'details') b.onclick = () => showRecDetails(id);
  });
}

// ---- compact recommendation card (reference style) ----
const CHIP = {
  SCALE: { cls: 'scale', label: 'فرصة Scaling', icon: 'rocket' },
  PAUSE_CANDIDATE: { cls: 'pause', label: 'إيقاف', icon: 'stop' },
  NEW_CREATIVE_NEEDED: { cls: 'creative', label: 'كرياتيف جديد', icon: 'bulb' },
  MONITOR: { cls: 'monitor', label: 'مراقبة', icon: 'chart' },
  HOLD: { cls: 'optimize', label: 'تثبيت', icon: 'target' },
};
const LEVEL_AR = { product: 'منتج', campaign: 'حملة', adset: 'مجموعة إعلانية', ad: 'إعلان' };
const CONF_AR = { HIGH: ['high', 'ثقة عالية'], MEDIUM: ['med', 'ثقة متوسطة'], LOW: ['low', 'ثقة منخفضة'] };

function shortRec(r) {
  if (r.currentBudget != null && r.recommendedBudget != null) {
    return `${r.decision === 'REDUCE_BUDGET' ? 'تقليل' : 'زيادة'} الميزانية من ${fmtEGP(r.currentBudget)} إلى ${fmtEGP(r.recommendedBudget)}`;
  }
  return { PAUSE: 'إيقاف العنصر الآن', PAUSE_LOSER: 'إيقاف العنصر الآن', RESUME: 'تشغيل العنصر',
    DUPLICATE_WINNER: 'تكرار هذا العنصر الرابح في استهداف جديد',
    TEST_NEW_CREATIVE: 'تجهيز كرياتيف جديد حول نفس الزاوية الرابحة',
    MONITOR: 'المتابعة وجمع بيانات أكثر قبل أي قرار',
    HOLD: 'تثبيت الأداء الحالي' }[r.decision] || 'مراجعة الأداء';
}
function shortReason(r) {
  return r.explain?.why || r.explain?.whatHappened || r.reason || '';
}

// Neutral product placeholder (used when a product has no image, or an image fails to load).
const PLACEHOLDER_IMG = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="%2398a0ad" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8 12 3 3 8l9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/></svg>');

/** 56x56 product thumbnail — real image via the preloaded map, else the placeholder. */
function productThumb(r) {
  const info = r.ambProductId ? state.productImages[r.ambProductId] : null;
  if (info && info.hasImage) {
    return `<img class="amb-r-thumb" src="/api/ai-media-buyer/products/${r.ambProductId}/image" alt="${E(r.productName || '')}" decoding="async" onerror="this.onerror=null;this.src='${PLACEHOLDER_IMG}';this.classList.add('ph')" />`;
  }
  return `<img class="amb-r-thumb ph" src="${PLACEHOLDER_IMG}" alt="" />`;
}

/** Product line + full real Meta hierarchy (Campaign → Ad Set → Ad), with honest fallbacks. */
function hierarchyLines(r) {
  const prod = r.productName
    ? `<div class="pnm">${E(r.productName)}</div>`
    : `<div class="pnm muted">غير مرتبط بمنتج</div>`;
  const camp = r.level === 'campaign' ? (r.entityName || r.campaignName) : r.campaignName;
  const lines = [];
  if (r.level === 'campaign') {
    lines.push(`<span>Campaign: <b>${E(camp || 'الحملة غير متاحة')}</b></span>`);
  } else if (r.level === 'adset') {
    lines.push(`<span>Campaign: <b>${E(camp || 'الحملة غير متاحة')}</b></span>`);
    lines.push(`<span>Ad Set: <b>${E(r.entityName || r.adsetName || '—')}</b></span>`);
  } else if (r.level === 'ad') {
    lines.push(`<span>Campaign: <b>${E(camp || 'الحملة غير متاحة')}</b></span>`);
    lines.push(`<span>Ad Set: <b>${E(r.adsetName || '—')}</b></span>`);
    lines.push(`<span>Ad: <b>${E(r.entityName || r.adName || '—')}</b></span>`);
  } else {
    lines.push(`<span>Product: <b>${E(r.entityName || r.productName || '—')}</b></span>`);
  }
  return `${prod}<div class="amb-r-hier">${lines.join('')}</div>`;
}

function recCardV2(r) {
  const m = r.currentMetrics || {};
  const t = r.targetMetrics || {};
  const chip = CHIP[r.category] || CHIP.MONITOR;
  const conf = CONF_AR[r.confidence] || CONF_AR.LOW;
  const canExec = r.executable && r.status === 'PENDING';
  const paused = r.currentStatus && r.currentStatus !== 'ACTIVE';

  let primary = '';
  if (canExec) {
    if (r.category === 'PAUSE_CANDIDATE') primary = `<button class="amb-btn danger" data-rec="${r.id}" data-act="approve">إيقاف الآن</button>`;
    else primary = `<button class="amb-btn primary" data-rec="${r.id}" data-act="approve">موافقة وتنفيذ</button>`;
  } else if (r.category === 'NEW_CREATIVE_NEEDED') {
    primary = `<button class="amb-btn blue" data-rec="${r.id}" data-act="details">إنشاء كرياتيف</button>`;
  } else {
    primary = `<button class="amb-btn" data-rec="${r.id}" data-act="details">عرض الخطة</button>`;
  }

  return `<div class="amb-r">
    <div class="amb-r-chip ${chip.cls}"><span class="ci">${ic(chip.icon, 'ic')}</span>${E(chip.label)}</div>
    <div class="amb-r-body">
      <div class="amb-r-top">
        ${productThumb(r)}
        <div class="amb-r-id">
          ${hierarchyLines(r)}
        </div>
        <div class="amb-r-when">${timeAgo(r.createdAt)}</div>
      </div>
      <div class="amb-r-metrics">
        <div class="m"><div class="ml">CPA</div><div class="mv">${fmtEGP(m.cpa)}</div></div>
        <div class="m"><div class="ml">الطلبات</div><div class="mv">${fmtNum(m.purchases)}</div></div>
        <div class="m"><div class="ml">ROAS</div><div class="mv">${fmtX(m.roas)}</div></div>
        <div class="m"><div class="ml">الإنفاق</div><div class="mv">${fmtEGP(m.spend)}</div></div>
      </div>
      <div class="amb-r-rec">${E(shortRec(r))}</div>
      ${shortReason(r) ? `<div class="amb-r-reason">${E(shortReason(r))}</div>` : ''}
      <div class="amb-r-foot">
        <span class="amb-conf ${conf[0]}">● ${E(conf[1])}</span>
        ${r.currentStatus ? `<span class="amb-metabadge ${paused ? 'paused' : ''}">${E(META_STATUS_AR[r.currentStatus] || r.currentStatus)}</span>` : ''}
        <div class="amb-r-actions">
          ${primary}
          ${r.status === 'PENDING' ? `<button class="amb-btn ghost" data-rec="${r.id}" data-act="reject">رفض</button>` : ''}
          <button class="amb-btn ghost" data-rec="${r.id}" data-act="details">التفاصيل</button>
        </div>
      </div>
    </div>
  </div>`;
}

// ---- right column ----
function renderSide(ov, meta, hWin, active) {
  const el = $('ambSide');
  if (!el) return;
  const winLabel = WINDOWS.find((x) => x.key === state.window)?.label || '';

  // Block 1 — ad account status
  const last = ov.syncStatus?.lastRun;
  const connected = !!(meta?.connected ?? ov.connected);
  const acctName = meta?.selectedAdAccount?.name || 'الحساب المتصل';
  const st = !connected ? { c: 'err', t: 'منفصل' }
    : last?.status === 'RUNNING' ? { c: 'sync', t: 'مزامنة' }
    : last?.status === 'FAILED' ? { c: 'err', t: 'خطأ' }
    : { c: 'ok', t: 'نشط' };
  const accts = state.viewAccounts?.accounts || [];
  const curId = isViewOnly() ? state.account : state.viewAccounts?.primaryId;
  const acctRow = (a) => {
    const cur = a.id === curId;
    const chip = a.isPrimary ? `<span class="as ${cur ? st.c : 'ok'}">${cur ? st.t : 'الأساسي'}</span>`
      : `<span class="as ${a.lastRunStatus === 'FAILED' ? 'err' : 'sync'}">${a.lastSuccessAt ? E(timeAgo(a.lastSuccessAt)) : 'عرض'}</span>`;
    return `<button type="button" class="amb-acc-row amb-acc-pick ${cur ? 'cur' : ''}" data-acct="${E(a.id)}" title="${E(a.id)}"><span class="ai">${ic('meta', 'ic')}</span><span class="an">${E(a.name)}</span>${chip}</button>`;
  };
  const acctBlock = `<div class="amb-panel">
    <h3>حالة الحسابات الإعلانية</h3>
    ${connected ? (accts.length > 1 ? accts.map(acctRow).join('') : `<div class="amb-acc-row"><span class="ai">${ic('meta', 'ic')}</span><span class="an">${E(acctName)}</span><span class="as ${st.c}">${st.t}</span></div>`)
      : `<div class="amb-empty" style="padding:8px 0;">اربط حساب Meta Ads من صفحة AI Intelligence.</div>`}
    ${last ? `<div class="faint" style="font-size:11px; margin-top:8px;">آخر مزامنة ${timeAgo(last.at)} · ${last.snapshotRows ?? 0} صف</div>` : ''}
  </div>`;

  // Block 2 — top products for the selected period (by CPA asc)
  const prods = (hWin?.products || [])
    .filter((p) => p.metrics && p.metrics.cpa != null)
    .sort((a, b) => a.metrics.cpa - b.metrics.cpa)
    .slice(0, 4);
  const prodBlock = `<div class="amb-panel">
    <h3>أفضل المنتجات — ${E(winLabel)}</h3>
    ${prods.length ? prods.map((p, i) => `<div class="amb-prod-row"><span class="rk">${i + 1}</span><span class="pn">${E(p.name)}</span><span class="pc">CPA ${fmtEGP(p.metrics.cpa)}</span></div>`).join('')
      : `<div class="amb-empty" style="padding:8px 0;">اربط الحملات بالمنتجات لعرض الأفضل أداءً.</div>`}
  </div>`;

  // Block 3 — decisions donut
  const dc = {
    Scaling: active.filter((r) => r.category === 'SCALE').length,
    Pause: active.filter((r) => r.category === 'PAUSE_CANDIDATE').length,
    Creative: active.filter((r) => r.category === 'NEW_CREATIVE_NEEDED').length,
    Other: active.filter((r) => ['MONITOR', 'HOLD'].includes(r.category)).length,
  };
  const donutBlock = `<div class="amb-panel">
    <h3>توزيع القرارات</h3>
    <div class="amb-donut-wrap">
      ${donutSvg(dc, active.length)}
      <div class="amb-donut-legend">
        <div class="lg"><span class="sw" style="background:var(--amb-green)"></span> Scaling <span class="lv">${dc.Scaling}</span></div>
        <div class="lg"><span class="sw" style="background:var(--amb-red)"></span> إيقاف <span class="lv">${dc.Pause}</span></div>
        <div class="lg"><span class="sw" style="background:var(--amb-blue)"></span> كرياتيف جديد <span class="lv">${dc.Creative}</span></div>
        ${dc.Other ? `<div class="lg"><span class="sw" style="background:var(--amb-text-faint)"></span> متابعة <span class="lv">${dc.Other}</span></div>` : ''}
      </div>
    </div>
  </div>`;

  el.innerHTML = acctBlock + prodBlock + donutBlock;
  el.querySelectorAll('[data-acct]').forEach((b) => {
    b.onclick = () => {
      if (b.dataset.acct === curId) return;
      setViewAccount(b.dataset.acct);
      state.filter = 'all'; state.search = ''; _scaleData = null;
      route(); // re-fetches every Home panel for the chosen account
    };
  });
}

function donutSvg(counts, total) {
  const segs = [
    ['#14b86e', counts.Scaling], ['#ef4444', counts.Pause], ['#2684ff', counts.Creative], ['#98a0ad', counts.Other],
  ].filter(([, v]) => v > 0);
  const sum = segs.reduce((s, [, v]) => s + v, 0) || 1;
  const R = 42, C = 2 * Math.PI * R;
  let offset = 0;
  const rings = segs.map(([col, v]) => {
    const len = (v / sum) * C;
    const el = `<circle r="${R}" cx="54" cy="54" fill="none" stroke="${col}" stroke-width="14" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-offset}" transform="rotate(-90 54 54)"/>`;
    offset += len;
    return el;
  }).join('');
  return `<svg class="amb-donut" viewBox="0 0 108 108">
    <circle r="${R}" cx="54" cy="54" fill="none" stroke="#eef0f3" stroke-width="14"/>
    ${rings}
    <text x="54" y="50" text-anchor="middle" font-size="22" font-weight="800" fill="#171e2e">${total}</text>
    <text x="54" y="66" text-anchor="middle" font-size="10" fill="#98a0ad">قرارات</text>
  </svg>`;
}

// ===========================================================================
// Actions — UNCHANGED behaviour, restyled confirm/toasts only.
// ===========================================================================
async function approveRec(id, btn) {
  const ok = await UI.confirmModal({
    title: 'موافقة وتنفيذ على Meta',
    message: `هيتبعت أمر حقيقي لحساب Meta Ads${isViewOnly() ? ` «${E(viewAcctName())}»` : ''} بعد إعادة تحقّق من الأرقام الحالية. متابعة؟`,
    confirmLabel: 'نفّذ الآن', danger: true,
  });
  if (!ok) return;
  if (btn) btn.disabled = true;
  try {
    const r = await api.post(`/api/ai-media-buyer/recommendations/${id}/approve`, {});
    if (r.ok) UI.toast('✅ اتنفّذ على Meta');
    else if (r.aborted) UI.toast(`⛔ اتوقف: ${r.message}`, 'error');
    else UI.toast(r.message || 'ماتنفّذش', 'error');
  } catch (err) {
    UI.toast(err.message, 'error');
    if (btn) btn.disabled = false;
    return;
  }
  route();
}
async function rejectRec(id) {
  try { await api.post(`/api/ai-media-buyer/recommendations/${id}/reject`, {}); UI.toast('اترفضت'); }
  catch (err) { UI.toast(err.message, 'error'); }
  route();
}
async function editRec(id) {
  const r = await api.get(`/api/ai-media-buyer/recommendations/${id}`);
  const val = prompt(`الميزانية المقترحة الجديدة (الحالية ${fmtEGP(r.currentBudget)}، مسموح ±20% لكل أكشن):`, r.recommendedBudget);
  if (val === null) return;
  try { await api.patch(`/api/ai-media-buyer/recommendations/${id}`, { recommendedBudget: Number(val) }); UI.toast('✅ اتعدّل'); route(); }
  catch (err) { UI.toast(err.message, 'error'); }
}
async function dryRunRec(id) {
  openDrawer('<div class="drawer-section faint">بيتحقق من مسار التنفيذ على Meta (بدون أي تغيير)…</div>');
  try {
    const d = await api.get(`/api/ai-media-buyer/recommendations/${id}/dry-run`);
    const verdictAr = { READY: '🟢 جاهز للتنفيذ', WOULD_ABORT_REANALYSIS: '⚠️ هيتوقف — محتاج إعادة تحليل', WOULD_BLOCK_RULES: '🔴 فحص القواعد هيرفض', DRAFT_ONLY: 'مسودة فقط', BLOCKED: '🔴 متوقف' }[d.verdict] || d.verdict;
    openDrawer(`
      <div class="drawer-header"><div class="drawer-title">تحقّق من مسار التنفيذ</div><button class="drawer-close" id="ambDrawerX">×</button></div>
      <div class="drawer-section">
        <div style="font-weight:800; margin-bottom:8px;">${E(verdictAr)}</div>
        ${d.note ? `<div class="faint" style="font-size:12.5px; margin-bottom:8px;">${E(d.note)}</div>` : ''}
        <div class="amb-derived">
          <div class="amb-derived-row"><span>وصول لـ Meta</span><b>${d.canReachMeta ? 'نعم' : 'لا'}</b></div>
          ${d.live ? `<div class="amb-derived-row"><span>حالة العنصر الحيّة</span><b>${E(d.live.status || '—')}</b></div>` : ''}
          ${d.live && d.live.budgetMajor != null ? `<div class="amb-derived-row"><span>الميزانية الحيّة</span><b>${fmtEGP(d.live.budgetMajor)}</b></div>` : ''}
          ${d.materiality ? `<div class="amb-derived-row"><span>تغيّر مؤثر منذ التوصية؟</span><b>${d.materiality.material ? 'نعم — إعادة تحليل' : 'لا'}</b></div>` : ''}
          ${d.revalidation ? `<div class="amb-derived-row"><span>إعادة التحقّق من القواعد</span><b>${d.revalidation.passed ? 'نجحت' : 'رفضت'}</b></div>` : ''}
        </div>
        ${d.plannedRequest ? `<div class="section-title">الطلب اللي هيتبعت لـ Meta (لو وافقت)</div>
          <pre style="white-space:pre-wrap; font-size:11.5px; background:var(--amb-surface-2); padding:10px; border-radius:8px;">${E(d.plannedRequest.endpoint)}\n${E(JSON.stringify(d.plannedRequest.body, null, 1))}${d.plannedRequest.humanReadable ? '\n// ' + E(d.plannedRequest.humanReadable) : ''}</pre>` : ''}
        ${d.revalidation ? `<div class="section-title">فحوصات القواعد</div><div class="amb-rec-checks">${(d.revalidation.checks || []).map((c) => `<div class="${c.ok ? 'ok' : 'bad'}">${c.ok ? '✔' : '✖'} ${E(c.name)} — ${E(c.detail)}</div>`).join('')}</div>` : ''}
        <div class="faint" style="font-size:11.5px; margin-top:10px;">مفيش أي حاجة اتبعتت لـ Meta. ده تحقّق فقط.</div>
        <div class="toolbar" style="margin-top:12px;"><button class="amb-btn" id="ambDrawerX2">إغلاق</button></div>
      </div>`);
    $('ambDrawerX').onclick = closeDrawer;
    $('ambDrawerX2').onclick = closeDrawer;
  } catch (err) {
    openDrawer(`<div class="drawer-section"><div class="amb-empty">⚠️ ${E(err.message)}</div><button class="amb-btn" id="ambDrawerX2">إغلاق</button></div>`);
    $('ambDrawerX2').onclick = closeDrawer;
  }
}

const DECISION_AR = {
  SCALE: 'توسّع', HOLD: 'تثبيت', MONITOR: 'مراقبة', PAUSE: 'إيقاف', PAUSE_LOSER: 'إيقاف خاسر',
  REDUCE_BUDGET: 'تقليل ميزانية', INCREASE_BUDGET: 'زيادة ميزانية', DUPLICATE_WINNER: 'تكرار البطل',
  TEST_NEW_CREATIVE: 'اختبار كرياتيف جديد', TEST_NEW_HOOK: 'اختبار هوك جديد', TEST_NEW_AUDIENCE: 'اختبار جمهور جديد',
};
const STATUS_AR = {
  PENDING: 'بانتظار قرارك', APPROVED: 'موافَق عليها', REJECTED: 'مرفوضة', EXECUTED: 'اتنفّذت',
  SUPERSEDED: 'محدّثة', NEEDS_REANALYSIS: 'محتاجة إعادة تحليل', EXPIRED: 'منتهية',
  RESOLVED_EXTERNALLY: 'اتحلّت من Meta', NO_LONGER_APPLICABLE: 'خارج النطاق',
};
const STATUS_BADGE = { EXECUTED: 'green', RESOLVED_EXTERNALLY: 'green', NEEDS_REANALYSIS: 'red', NO_LONGER_APPLICABLE: 'gray', PENDING: 'blue' };
const META_STATUS_AR = { ACTIVE: 'شغّال', PAUSED: 'متوقف', CAMPAIGN_PAUSED: 'الحملة متوقفة', ADSET_PAUSED: 'المجموعة متوقفة', ARCHIVED: 'مؤرشف', DELETED: 'محذوف', DISAPPROVED: 'مرفوض', PENDING_REVIEW: 'تحت المراجعة', IN_PROCESS: 'قيد التجهيز', WITH_ISSUES: 'به مشاكل' };
const CONF_FULL = { HIGH: 'ثقة عالية', MEDIUM: 'ثقة متوسطة', LOW: 'ثقة منخفضة' };
const RISK_AR = { LOW: 'مخاطرة منخفضة', MEDIUM: 'مخاطرة متوسطة', HIGH: 'مخاطرة عالية' };
const DS_AR = { STRONG: 'بيانات قوية', MODERATE: 'بيانات كافية', WEAK: 'بيانات قليلة' };

/** Full details drawer — this is where ALL advanced/technical detail lives now. */
async function showRecDetails(id) {
  openDrawer('<div class="drawer-section faint">جارِ التحميل…</div>');
  const r = await api.get(`/api/ai-media-buyer/recommendations/${id}`);
  const re = r.ruleEngine || {};
  const ex = r.explain || {};
  const m = r.currentMetrics || {};
  const learning = r.dataSufficiency === 'WEAK';

  let econHtml = '';
  let prodMeta = null;
  if (r.ambProductId) {
    try {
      const d = await api.get(`/api/ai-media-buyer/products/${r.ambProductId}?window=today`);
      const e = d.economics || {}, pm = d.metrics || {};
      prodMeta = d.product || null;
      econHtml = `
        <div class="section-title">اقتصاديات المنتج</div>
        <div class="amb-derived">
          <div class="amb-derived-row"><span>تكلفة المنتج</span><b>${fmtEGP(e.productCost)}</b></div>
          <div class="amb-derived-row"><span>سعر البيع</span><b>${fmtEGP(e.effectiveSellingPrice)}</b></div>
          <div class="amb-derived-row"><span>شحن + تغليف + أخرى</span><b>${fmtEGP((e.baseOperationalCost || 0) - (e.productCost || 0))}</b></div>
          <div class="amb-derived-row"><span>Break-even CPA</span><b>${fmtEGP(e.codBreakEvenCpa ?? e.breakEvenCpa)}</b></div>
          <div class="amb-derived-row"><span>CPA الحالي</span><b>${fmtEGP(m.cpa)}</b></div>
          <div class="amb-derived-row"><span>صافي ربح المنتج (اليوم)</span><b>${fmtEGP(pm.netProfit)}</b></div>
        </div>`;
    } catch { /* product may not exist — hide the block */ }
  }

  openDrawer(`
    <div class="drawer-header"><div class="drawer-title">تفاصيل التوصية</div><button class="drawer-close" id="ambDrawerX">×</button></div>
    <div class="drawer-section">
      <div style="font-weight:800; font-size:15px; margin-bottom:4px;">${E(DECISION_AR[r.decision] || r.decision)} — ${E(r.entityName || '')}</div>
      <div class="faint" style="font-size:12px; margin-bottom:10px;">
        Meta · ${E(LEVEL_AR[r.level] || r.level)}
        ${r.campaignName ? ` · حملة: ${E(r.campaignName)}` : ''}${r.adsetName ? ` · مجموعة: ${E(r.adsetName)}` : ''}${r.adName ? ` · إعلان: ${E(r.adName)}` : ''}
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px;">
        <span class="amb-conf ${(CONF_AR[r.confidence] || CONF_AR.LOW)[0]}">${E(CONF_FULL[r.confidence] || r.confidence)}</span>
        <span class="badge gray">${E(RISK_AR[r.riskLevel] || r.riskLevel)}</span>
        <span class="badge gray">${E(DS_AR[r.dataSufficiency] || r.dataSufficiency)}</span>
        <span class="badge ${STATUS_BADGE[r.status] || 'gray'}">${E(STATUS_AR[r.status] || r.status || 'PENDING')}</span>
        ${r.currentStatus ? `<span class="badge ${r.currentStatus === 'ACTIVE' ? 'blue' : 'yellow'}">Meta: ${E(META_STATUS_AR[r.currentStatus] || r.currentStatus)}</span>` : ''}
      </div>
      ${learning ? `<div class="amb-derived" style="margin-bottom:10px;">⚠️ الحملة لسه في مرحلة التعلّم — البيانات قليلة، فالقرار مبدئي.</div>` : ''}
      ${r.resolutionNote ? `<div class="amb-derived" style="margin-bottom:10px;">📌 ${E(r.resolutionNote)}${r.resolvedAt ? ` <span class="faint">(${fmtDT(r.resolvedAt)})</span>` : ''}</div>` : ''}

      <div class="section-title">شرح القرار</div>
      <div class="amb-drawer-explain">
        ${ex.whatHappened ? `<div class="row"><b>إيه اللي حصل؟</b><span>${E(ex.whatHappened)}</span></div>` : ''}
        ${ex.why ? `<div class="row"><b>ليه؟</b><span>${E(ex.why)}</span></div>` : ''}
        ${ex.whatToDo ? `<div class="row"><b>الإجراء</b><span>${E(ex.whatToDo)}</span></div>` : `<div class="row"><b>الإجراء</b><span>${E(r.reason || '—')}</span></div>`}
        ${ex.expectedBenefit ? `<div class="row"><b>الفايدة المتوقعة</b><span>${E(ex.expectedBenefit)}</span></div>` : ''}
        ${ex.risk ? `<div class="row"><b>المخاطرة</b><span>${E(ex.risk)}</span></div>` : ''}
        ${ex.dataSupport ? `<div class="row"><b>دعم البيانات</b><span>${E(ex.dataSupport)}</span></div>` : ''}
      </div>

      <div class="section-title">الأرقام الحالية</div>
      <div class="amb-derived">
        <div class="amb-derived-row"><span>CPA</span><b>${fmtEGP(m.cpa)}</b></div>
        <div class="amb-derived-row"><span>الهدف</span><b>${fmtEGP(r.targetMetrics?.targetCpa)}</b></div>
        <div class="amb-derived-row"><span>الإنفاق</span><b>${fmtEGP(m.spend)}</b></div>
        <div class="amb-derived-row"><span>الطلبات</span><b>${fmtNum(m.purchases)}</b></div>
        <div class="amb-derived-row"><span>ROAS</span><b>${fmtX(m.roas)}</b></div>
        ${r.currentBudget != null ? `<div class="amb-derived-row"><span>الميزانية</span><b>${fmtEGP(r.currentBudget)} ← ${fmtEGP(r.recommendedBudget)} (${r.budgetChangePct > 0 ? '+' : ''}${fmtNum(r.budgetChangePct)}%)</b></div>` : ''}
      </div>

      ${econHtml}

      <div class="section-title">فحص القواعد</div>
      <div class="amb-rec-checks">
        ${(re.checks || []).map((c) => `<div class="${c.ok ? 'ok' : 'bad'}">${c.ok ? '✔' : '✖'} ${E(c.name)} — ${E(c.detail)}</div>`).join('') || '<div class="faint">مفيش تفاصيل.</div>'}
      </div>
      ${re.blockers && re.blockers.length ? `<div style="margin-top:8px; color:var(--amb-red); font-size:12.5px;">موانع: ${re.blockers.map(E).join(' / ')}</div>` : ''}

      <div class="section-title">المنتج والهيكل الإعلاني</div>
      <div class="amb-derived">
        ${r.productName || prodMeta?.productName ? `<div class="amb-derived-row"><span>اسم المنتج</span><b>${E(prodMeta?.productName || r.productName)}</b></div>` : '<div class="amb-derived-row"><span>المنتج</span><b>غير مرتبط بمنتج</b></div>'}
        ${r.ambProductId ? `<div class="amb-derived-row"><span>معرّف المنتج (AI Media Buyer)</span><b class="mono">${E(r.ambProductId)}</b></div>` : ''}
        ${prodMeta?.externalProductRef ? `<div class="amb-derived-row"><span>Product ID (الكتالوج)</span><b class="mono">${E(prodMeta.externalProductRef)}</b></div>` : ''}
        ${prodMeta?.imageUrl ? `<div class="amb-derived-row"><span>رابط صورة المنتج</span><b class="mono" style="max-width:220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${E(prodMeta.imageUrl)}</b></div>` : (r.ambProductId && state.productImages[r.ambProductId]?.hasImage ? `<div class="amb-derived-row"><span>صورة المنتج</span><b>من بيانات بحث المنتجات</b></div>` : '')}
        ${r.campaignName ? `<div class="amb-derived-row"><span>الحملة</span><b>${E(r.campaignName)}</b></div>` : ''}
        ${r.campaignId ? `<div class="amb-derived-row"><span>معرّف الحملة</span><b class="mono">${E(r.campaignId)}</b></div>` : ''}
        ${r.adsetName ? `<div class="amb-derived-row"><span>المجموعة الإعلانية</span><b>${E(r.adsetName)}</b></div>` : ''}
        ${r.adsetId ? `<div class="amb-derived-row"><span>معرّف المجموعة</span><b class="mono">${E(r.adsetId)}</b></div>` : ''}
        ${r.adName ? `<div class="amb-derived-row"><span>الإعلان</span><b>${E(r.adName)}</b></div>` : ''}
        ${r.adId ? `<div class="amb-derived-row"><span>معرّف الإعلان</span><b class="mono">${E(r.adId)}</b></div>` : ''}
        <div class="amb-derived-row"><span>معرّف العنصر المستهدَف</span><b class="mono">${E(r.entityId || '—')}</b></div>
      </div>

      ${(r.actions || []).length ? `<div class="section-title">سجل التنفيذ</div>${(r.actions || []).map((a) => `<div class="faint" style="font-size:12px;">#${a.id} — ${E(a.status)} — ${fmtDT(a.at)}${a.metaError ? ` — خطأ: ${E(a.metaError)}` : ''}</div>`).join('')}` : ''}

      <div class="toolbar" style="margin-top:16px; gap:8px; flex-wrap:wrap;">
        ${r.status === 'PENDING' && r.executable ? `<button class="amb-btn" id="ambDrDry">تحقّق من المسار</button>` : ''}
        ${r.status === 'PENDING' && r.currentBudget != null && r.executable ? `<button class="amb-btn" id="ambDrEdit">تعديل الميزانية</button>` : ''}
        ${r.status === 'PENDING' ? `<button class="amb-btn ghost" id="ambDrReject">رفض</button>` : ''}
        <button class="amb-btn" id="ambDrawerX2">إغلاق</button>
      </div>
    </div>
  `);
  $('ambDrawerX').onclick = closeDrawer;
  $('ambDrawerX2').onclick = closeDrawer;
  if ($('ambDrDry')) $('ambDrDry').onclick = () => dryRunRec(id);
  if ($('ambDrEdit')) $('ambDrEdit').onclick = () => editRec(id);
  if ($('ambDrReject')) $('ambDrReject').onclick = async () => { closeDrawer(); await rejectRec(id); };
}

// ===========================================================================
// DEEP SECTIONS — logic UNCHANGED from before; only the light shell restyles
// the shared .card / table / tree components around them.
// ===========================================================================

// ---- Products ----
async function renderProducts(panel) {
  const [list, catalog] = await Promise.all([
    api.get('/api/ai-media-buyer/products'),
    api.get('/api/ai-media-buyer/catalog-products'),
  ]);
  panel.innerHTML = `
    <div class="toolbar" style="margin-bottom:14px;">
      <button class="amb-btn primary" id="ambNewProduct">+ منتج جديد</button>
      <select class="amb-select" id="ambSeedCatalog" style="max-width:260px;">
        <option value="">— أنشئ من منتج في الكتالوج —</option>
        ${catalog.map((c) => `<option value="${c.id}">${E(c.product_name)}</option>`).join('')}
      </select>
    </div>
    ${list.length === 0 ? '<div class="amb-panel amb-empty">مفيش منتجات في AI Media Buyer لسه. اربط كل حملة بمنتج عشان يحسب الربحية الحقيقية.</div>' : `
      <div class="table-wrap"><table class="data amb-cards-tbl">
        <thead><tr><th>المنتج</th><th>التكلفة</th><th>مضاعف</th><th>سعر البيع</th><th>Break-even CPA</th><th>Target CPA</th><th>حملات</th><th></th></tr></thead>
        <tbody>${list.map(productRow).join('')}</tbody>
      </table></div>`}
  `;
  $('ambNewProduct').onclick = () => openProductEditor(null);
  $('ambSeedCatalog').onchange = async (e) => {
    if (!e.target.value) return;
    try { await api.post(`/api/ai-media-buyer/products/from-catalog/${e.target.value}`, {}); UI.toast('✅ اتنشأ منتج من الكتالوج'); route(); }
    catch (err) { UI.toast(err.message, 'error'); }
  };
  panel.querySelectorAll('[data-prod]').forEach((b) => {
    b.onclick = () => (b.dataset.act === 'edit' ? openProductEditor(Number(b.dataset.prod)) : openProductDashboard(Number(b.dataset.prod)));
  });
}
function productRow(p) {
  return `<tr>
    <td class="c-title" data-label="المنتج"><b>${E(p.productName)}</b>${p.linkedProductName ? `<div class="faint" style="font-size:11px;">↔ ${E(p.linkedProductName)}</div>` : ''}</td>
    <td data-label="التكلفة">${fmtEGP(p.productCost)}</td>
    <td data-label="مضاعف">${fmtNum(p.pricingMultiplier, 2)}</td>
    <td data-label="سعر البيع">${fmtEGP(p.effectiveSellingPrice)}${p.actualSellingPrice ? ' <span class="faint">(يدوي)</span>' : ''}</td>
    <td data-label="Break-even CPA">${fmtEGP((p.effectiveSellingPrice || 0) - (p.productCost || 0) - (p.packagingCost || 0) - (p.shippingCost || 0) - (p.otherCost || 0))}</td>
    <td data-label="Target CPA">${fmtEGP(p.targetCpa)}</td>
    <td data-label="حملات">${p.mappedCampaignCount}</td>
    <td class="c-act" style="white-space:nowrap;">
      <button class="amb-btn sm" data-prod="${p.id}" data-act="dash">تحليل</button>
      <button class="amb-btn sm" data-prod="${p.id}" data-act="edit">تعديل</button>
    </td>
  </tr>`;
}
const PFIELDS = [
  ['product_name', 'اسم المنتج', 'text'], ['external_product_ref', 'Product ID (اختياري)', 'text'],
  ['image_url', 'رابط صورة المنتج (اختياري)', 'text'],
  ['product_cost', 'تكلفة المنتج', 'number'], ['pricing_multiplier', 'مضاعف التسعير', 'number'],
  ['actual_selling_price', 'سعر البيع الفعلي (تجاوز يدوي)', 'number'],
  ['packaging_cost', 'تكلفة التغليف', 'number'], ['shipping_cost', 'تكلفة الشحن', 'number'],
  ['other_cost', 'تكاليف أخرى', 'number'], ['rto_cost', 'تكلفة المرتجع / RTO', 'number'],
  ['confirmation_rate', 'نسبة التأكيد (0-1)', 'number'], ['delivery_rate', 'نسبة التسليم (0-1)', 'number'],
  ['target_cpa', 'Target CPA', 'number'], ['warning_cpa', 'Warning CPA', 'number'], ['max_cpa', 'أقصى CPA مسموح', 'number'],
  ['target_profit', 'الربح المستهدف', 'number'], ['min_profit', 'أدنى ربح', 'number'], ['currency', 'العملة', 'text'],
];
async function openProductEditor(id) {
  let p = { pricing_multiplier: 3, currency: 'EGP' };
  if (id) p = await api.get(`/api/ai-media-buyer/products/${id}`).then((r) => ({
    ...r.product,
    product_name: r.product.productName, external_product_ref: r.product.externalProductRef,
    product_cost: r.product.productCost, pricing_multiplier: r.product.pricingMultiplier,
    actual_selling_price: r.product.actualSellingPrice, packaging_cost: r.product.packagingCost,
    shipping_cost: r.product.shippingCost, other_cost: r.product.otherCost, rto_cost: r.product.rtoCost,
    confirmation_rate: r.product.confirmationRate, delivery_rate: r.product.deliveryRate,
    target_cpa: r.product.targetCpa, warning_cpa: r.product.warningCpa, max_cpa: r.product.maxCpa,
    target_profit: r.product.targetProfit, min_profit: r.product.minProfit, currency: r.product.currency,
    image_url: r.product.imageUrl,
  }));
  openDrawer(`
    <div class="drawer-header"><div class="drawer-title">${id ? 'تعديل منتج' : 'منتج جديد'}</div><button class="drawer-close" id="ambDrawerX">×</button></div>
    <div class="drawer-section">
      <div class="amb-field-grid">
        ${PFIELDS.map(([f, label, type]) => `
          <div class="field"><label>${E(label)}</label>
            <input type="${type}" data-f="${f}" value="${p[f] ?? ''}" ${type === 'number' ? 'step="any"' : ''} />
          </div>`).join('')}
      </div>
      <div class="amb-derived" id="ambPricePreview" style="margin-top:14px;"></div>
      <div class="toolbar" style="margin-top:16px;">
        <button class="amb-btn primary" id="ambSaveProduct">حفظ</button>
        ${id && state.isAdmin ? `<button class="amb-btn danger" id="ambDelProduct">حذف</button>` : ''}
        <button class="amb-btn" id="ambCancelProduct">إلغاء</button>
      </div>
    </div>
  `);
  const readForm = () => {
    const o = {};
    $('ambDrawerPanel').querySelectorAll('[data-f]').forEach((el) => {
      const v = el.value.trim();
      o[el.dataset.f] = v === '' ? null : el.type === 'number' ? Number(v) : v;
    });
    return o;
  };
  const updatePreview = () => {
    const o = readForm();
    const sp = o.actual_selling_price || (Number(o.product_cost || 0) * Number(o.pricing_multiplier || 0));
    const base = Number(o.product_cost || 0) + Number(o.packaging_cost || 0) + Number(o.shipping_cost || 0) + Number(o.other_cost || 0);
    const be = sp - base;
    let cod = null;
    if (o.confirmation_rate != null && o.delivery_rate != null) {
      const gp = sp - base;
      cod = (o.confirmation_rate * o.delivery_rate) * gp - (o.confirmation_rate * (1 - o.delivery_rate)) * Number(o.rto_cost || 0);
    }
    $('ambPricePreview').innerHTML = `
      <div class="amb-derived-row"><span>السعر المقترح (تكلفة × مضاعف)</span><b>${fmtEGP(Number(o.product_cost || 0) * Number(o.pricing_multiplier || 0))}</b></div>
      <div class="amb-derived-row"><span>السعر المستخدم في الحساب</span><b>${fmtEGP(sp)}</b></div>
      <div class="amb-derived-row"><span>التكلفة التشغيلية الأساسية</span><b>${fmtEGP(base)}</b></div>
      <div class="amb-derived-row"><span>ربح إجمالي قبل الإعلانات</span><b>${fmtEGP(sp - base)}</b></div>
      <div class="amb-derived-row"><span>Break-even CPA (أساسي)</span><b>${fmtEGP(be)}</b></div>
      <div class="amb-derived-row"><span>Break-even CPA (معدّل COD)</span><b>${cod === null ? '— (ضيف نسبة التأكيد/التسليم)' : fmtEGP(cod)}</b></div>`;
  };
  $('ambDrawerPanel').querySelectorAll('[data-f]').forEach((el) => el.addEventListener('input', updatePreview));
  updatePreview();
  $('ambDrawerX').onclick = closeDrawer;
  $('ambCancelProduct').onclick = closeDrawer;
  $('ambSaveProduct').onclick = async () => {
    try {
      const body = readForm();
      if (id) await api.patch(`/api/ai-media-buyer/products/${id}`, body);
      else await api.post('/api/ai-media-buyer/products', body);
      UI.toast('✅ اتحفظ'); closeDrawer(); route();
    } catch (err) { UI.toast(err.message, 'error'); }
  };
  if ($('ambDelProduct')) $('ambDelProduct').onclick = async () => {
    if (!(await UI.confirmModal({ title: 'حذف المنتج', message: 'هيتحذف من AI Media Buyer (مش من الكتالوج). متابعة؟', danger: true, confirmLabel: 'حذف' }))) return;
    await api.delete(`/api/ai-media-buyer/products/${id}`); UI.toast('اتحذف'); closeDrawer(); route();
  };
}
async function openProductDashboard(id) {
  openDrawer('<div class="drawer-section faint">جارِ التحميل…</div>');
  const d = await api.get(`/api/ai-media-buyer/products/${id}?window=${state.window}`);
  const m = d.metrics, cls = d.classification;
  const clsBadge = { WINNING: 'green', PROFITABLE: 'green', BREAK_EVEN: 'gray', AT_RISK: 'yellow', LOSING: 'red', NO_DATA: 'gray' }[cls.label] || 'gray';
  openDrawer(`
    <div class="drawer-header"><div class="drawer-title">${E(d.product.productName)}</div><button class="drawer-close" id="ambDrawerX">×</button></div>
    <div class="drawer-section">
      <span class="badge ${clsBadge}">${E({ WINNING: 'منتج رابح', PROFITABLE: 'مربح', BREAK_EVEN: 'تعادل', AT_RISK: 'في خطر', LOSING: 'خاسر', NO_DATA: 'بيانات ناقصة' }[cls.label] || cls.label)}</span>
      <div class="faint" style="font-size:12.5px; margin:8px 0 14px;">${E(cls.reason)} · نافذة: ${E(d.window.label)}</div>
      <div class="amb-derived">
        <div class="amb-derived-row"><span>إجمالي الصرف</span><b>${fmtEGP(m.totalSpend)}</b></div>
        <div class="amb-derived-row"><span>مشتريات Meta</span><b>${fmtNum(m.metaPurchases)}</b></div>
        <div class="amb-derived-row"><span>أوردرات مؤكدة</span><b>${fmtNum(m.confirmedOrders)}</b></div>
        <div class="amb-derived-row"><span>أوردرات مسلّمة</span><b>${fmtNum(m.deliveredOrders)}</b></div>
        <div class="amb-derived-row"><span>إيراد</span><b>${fmtEGP(m.revenue)}</b></div>
        <div class="amb-derived-row"><span>متوسط CPA</span><b>${fmtEGP(m.avgCpa)}</b></div>
        <div class="amb-derived-row"><span>Confirmed CPA</span><b>${fmtEGP(m.confirmedCpa)}</b></div>
        <div class="amb-derived-row"><span>Delivered CPA</span><b>${fmtEGP(m.deliveredCpa)}</b></div>
        <div class="amb-derived-row"><span>ROAS</span><b>${fmtX(m.roas)}</b></div>
      </div>
      <div class="section-title">صافي الربح (${E(d.cod.source === 'none' ? 'مفيش بيانات تسليم' : d.cod.source)})</div>
      <div class="amb-derived">
        <div class="amb-derived-row"><span>الإيراد</span><b>${fmtEGP(m.pnl.revenue)}</b></div>
        <div class="amb-derived-row"><span>صرف الإعلانات</span><b>${fmtEGP(m.pnl.adSpend)}</b></div>
        <div class="amb-derived-row"><span>تكلفة البضاعة (COGS)</span><b>${fmtEGP(m.pnl.cogs)}</b></div>
        <div class="amb-derived-row"><span>شحن</span><b>${fmtEGP(m.pnl.shipping)}</b></div>
        <div class="amb-derived-row"><span>تغليف</span><b>${fmtEGP(m.pnl.packaging)}</b></div>
        <div class="amb-derived-row"><span>تكلفة المرتجع</span><b>${fmtEGP(m.pnl.rtoCost)}</b></div>
        <div class="amb-derived-row"><span>تكاليف أخرى</span><b>${fmtEGP(m.pnl.otherCost)}</b></div>
        <div class="amb-derived-row" style="border-top:1px solid var(--amb-border); margin-top:4px; padding-top:8px;"><span><b>صافي الربح</b></span><b style="color:${(m.netProfit ?? 0) >= 0 ? 'var(--amb-green)' : 'var(--amb-red)'};">${fmtEGP(m.netProfit)} (${fmtPct(m.netMarginPct)})</b></div>
      </div>
      <div class="section-title">أفضل عنصر داخل المنتج</div>
      ${['campaign', 'adset', 'ad', 'creative'].map((lvl) => {
        const b = d.bests[lvl];
        const arLvl = { campaign: 'حملة', adset: 'مجموعة', ad: 'إعلان', creative: 'كرييتف' }[lvl];
        return b ? `<div class="amb-winner-card"><span class="amb-winner-trophy">🏆</span><div class="amb-winner-body"><div class="amb-winner-name">${arLvl}: ${E(b.name)}</div><div class="amb-winner-meta">CPA ${fmtEGP(b.cpa)} · ${fmtNum(b.purchases)} شراء · ROAS ${fmtX(b.roas)}</div></div></div>` : `<div class="faint" style="font-size:12px;">${arLvl}: مفيش بيانات كافية</div>`;
      }).join('')}
      ${d.observedRates.confirmationRate != null ? `<div class="faint" style="font-size:12px; margin-top:12px;">نِسب مرصودة: تأكيد ${fmtPct(d.observedRates.confirmationRate * 100)} · تسليم ${fmtPct(d.observedRates.deliveryRate * 100)} (عيّنة ${d.observedRates.sample})</div>` : ''}
      <div class="toolbar" style="margin-top:14px;"><button class="amb-btn" id="ambDrawerX2">إغلاق</button></div>
    </div>
  `);
  $('ambDrawerX').onclick = closeDrawer;
  $('ambDrawerX2').onclick = closeDrawer;
}

// ---- Campaign hierarchy (winner logic UNCHANGED) ----
async function renderCampaigns(panel) {
  panel.innerHTML = '';
  const [tree, mapState, products] = await Promise.all([
    api.get(`/api/ai-media-buyer/hierarchy?window=${state.window}`),
    api.get('/api/ai-media-buyer/mapping').catch(() => null),
    api.get('/api/ai-media-buyer/products').catch(() => []),
  ]);
  const acct = tree.accountAvg;
  const head = document.createElement('div');
  head.innerHTML = `<div class="faint" style="font-size:12.5px; margin-bottom:12px;">
    متوسط الحساب — صرف ${fmtEGP(acct?.spend)} · CPA ${fmtEGP(acct?.cpa)} · ROAS ${fmtX(acct?.roas)} · CTR ${fmtPct(acct?.ctr)}
  </div>
  <div class="faint" style="font-size:12px; margin-bottom:14px;">🟢 رابح · 🟡 تحسين · 🔴 مرشح إيقاف · 🔵 فرصة توسّع · ⚪ محتاج بيانات</div>`;
  panel.appendChild(head);

  if (mapState && mapState.counts) {
    const mm = document.createElement('div');
    mm.className = 'card';
    mm.style.marginBottom = '16px';
    mm.innerHTML = `<div class="section-title" style="margin-top:0;">ربط الحملات بالمنتجات</div>
      <div class="faint" style="font-size:12px; margin-bottom:8px;">مربوط ${mapState.counts.mapped} · مقترح ${mapState.counts.suggested} · غير مربوط ${mapState.counts.unmapped}</div>
      ${mapState.unmapped.slice(0, 8).map((c) => `
        <div class="eo-task-row">
          <span class="eo-task-text">${E(c.campaignName || c.campaignId)} <span class="faint">(${fmtEGP(c.spend)})</span>${c.suggestion ? ` — مقترح: <b>${E(c.suggestion.productName || '')}</b>` : ''}</span>
          <select class="amb-select" data-map-campaign="${E(c.campaignId)}" data-map-name="${E(c.campaignName || '')}" style="max-width:180px;">
            <option value="">— اختر منتج —</option>
            ${products.map((p) => `<option value="${p.id}" ${c.suggestion && c.suggestion.ambProductId === p.id ? 'selected' : ''}>${E(p.productName)}</option>`).join('')}
          </select>
        </div>`).join('') || '<div class="faint" style="font-size:12px;">كل الحملات النشطة مربوطة ✅</div>'}`;
    panel.appendChild(mm);
    mm.querySelectorAll('[data-map-campaign]').forEach((sel) => {
      sel.onchange = async () => {
        if (!sel.value) return;
        try { await api.post('/api/ai-media-buyer/mapping', { campaignId: sel.dataset.mapCampaign, campaignName: sel.dataset.mapName, ambProductId: Number(sel.value) }); UI.toast('✅ اتربطت'); route(); }
        catch (err) { UI.toast(err.message, 'error'); }
      };
    });
  }

  const treeWrap = document.createElement('div');
  const groups = [];
  for (const p of tree.products || []) groups.push({ title: `📦 ${p.name}`, node: p, children: p.children });
  if ((tree.unmappedCampaigns || []).length) groups.push({ title: '— حملات غير مربوطة بمنتج —', node: null, children: tree.unmappedCampaigns });
  treeWrap.innerHTML = groups.map((g) => `
    <div style="margin-bottom:18px;">
      <div class="section-title">${E(g.title)} ${g.node ? statusDot(g.node.status) : ''} ${g.node && g.node.metrics ? `<span class="faint" style="font-weight:400;font-size:12px;">CPA ${fmtEGP(g.node.metrics.cpa)} · صرف ${fmtEGP(g.node.metrics.spend)}</span>` : ''}</div>
      ${(g.children || []).map((c) => treeNode(c, 0)).join('') || '<div class="faint" style="font-size:12px;">مفيش حملات نشطة.</div>'}
    </div>`).join('');
  panel.appendChild(treeWrap);
  wireTree(treeWrap);
}
function statusDot(s) {
  if (!s) return '';
  const ar = { HEALTHY: 'سليم', OPTIMIZE: 'تحسين', LOSS: 'خسارة', STOP_CANDIDATE: 'مرشح إيقاف', WATCH: 'مراقبة', SCALE_OPPORTUNITY: 'فرصة توسّع', NEED_MORE_DATA: 'محتاج بيانات' }[s.verdict] || s.verdict;
  return `<span class="amb-dot ${s.color}" title="${E(ar)}"></span>`;
}
function treeNode(node) {
  const m = node.metrics || {};
  const hasKids = (node.children && node.children.length) || (node.creatives && node.creatives.length);
  const lvlAr = { campaign: 'حملة', adset: 'مجموعة', ad: 'إعلان', creative: 'كرييتف' }[node.level] || node.level;
  return `<div class="amb-tree-node">
    <div class="amb-tree-row" data-node-toggle="${hasKids ? '1' : '0'}">
      <span class="amb-tree-caret">${hasKids ? '▶' : ''}</span>
      ${statusDot(node.status)}
      <span class="amb-tree-name" title="${E(node.name)}"><span class="faint" style="font-size:11px;">${E(lvlAr)}</span> ${E(node.name)}</span>
      <span class="amb-tree-metrics">
        <span>صرف <b>${fmtEGP(m.spend)}</b></span>
        <span>شراء <b>${fmtNum(m.purchases)}</b></span>
        <span>CPA <b>${fmtEGP(m.cpa)}</b></span>
        <span>ROAS <b>${fmtX(m.roas)}</b></span>
        ${node.budget != null ? `<span>ميزانية <b>${fmtEGP(node.budget)}</b></span>` : ''}
      </span>
    </div>
    ${hasKids ? `<div class="amb-tree-children">
      ${(node.children || []).map((c) => treeNode(c)).join('')}
      ${(node.creatives || []).length ? `<div class="faint" style="font-size:11px; margin:6px 0;">كرييتيفز:</div>${node.creatives.map((c) => treeNode(c)).join('')}` : ''}
    </div>` : ''}
  </div>`;
}
function wireTree(root) {
  root.querySelectorAll('[data-node-toggle="1"]').forEach((row) => {
    row.onclick = () => {
      const kids = row.parentElement.querySelector('.amb-tree-children');
      const caret = row.querySelector('.amb-tree-caret');
      if (!kids) return;
      caret.classList.toggle('open', kids.classList.toggle('open'));
    };
  });
}

// ---- Winners / creatives (logic UNCHANGED) ----
async function renderWinners(panel) {
  panel.innerHTML = '';
  const w = await api.get(`/api/ai-media-buyer/winners?window=${state.window}`);
  const wn = w.winners;
  const cov = w.coverage || { analyzed: 0, notAnalyzed: 0, insufficientData: 0, total: 0 };
  const bigCard = (icon, label, node) => node
    ? `<div class="amb-winner-card" style="align-items:flex-start;"><span class="amb-winner-trophy">${icon}</span><div class="amb-winner-body">
        <div class="amb-winner-name">${E(label)}: ${E(node.name || node.label)}</div>
        <div class="amb-rec-metrics" style="margin:6px 0;">
          <span>صرف <b>${fmtEGP(node.spend)}</b></span><span>شراء <b>${fmtNum(node.purchases)}</b></span><span>CPA <b>${fmtEGP(node.cpa)}</b></span>
          ${node.deliveredCpa != null ? `<span>CPA مسلّم <b>${fmtEGP(node.deliveredCpa)}</b></span>` : ''}
          <span>CTR <b>${fmtPct(node.ctr)}</b></span><span>CPC <b>${fmtEGP(node.cpc)}</b></span><span>CVR <b>${fmtPct(node.conversionRate)}</b></span><span>ROAS <b>${fmtX(node.roas)}</b></span>
          ${node.netProfit != null ? `<span>صافي ربح <b>${fmtEGP(node.netProfit)}</b></span>` : ''}
          <span>كفاية بيانات <b>${E({ STRONG: 'قوية', MODERATE: 'كافية', WEAK: 'ضعيفة' }[node.dataSufficiency] || node.dataSufficiency)}</b></span>
          <span>ثقة <b>${E(CONF_FULL[node.confidence] || node.confidence)}</b></span>
        </div>
        <div style="font-size:12.5px;">✅ <b>ليه هو البطل:</b> ${E(node.why || '—')}</div>
      </div></div>`
    : `<div class="faint" style="font-size:12.5px; padding:6px 0;">${E(label)}: لسه مفيش عنصر بيحقق شروط "البطل".</div>`;
  panel.insertAdjacentHTML('beforeend', `
    <div class="card" style="margin-bottom:14px; display:flex; gap:14px; flex-wrap:wrap; align-items:center;">
      <div class="section-title" style="margin:0;">تحليل الكرياتيفات:</div>
      <span class="badge green">مُحلَّل ${cov.analyzed}</span>
      <span class="badge yellow">بيانات غير كافية ${cov.insufficientData}</span>
      <span class="badge gray">غير مُحلَّل ${cov.notAnalyzed}</span>
      <div style="flex:1;"></div>
      <button class="amb-btn sm" id="ambRunCreative">حلّل الباقي</button>
    </div>
    <div class="card" style="margin-bottom:16px;">
      <div class="section-title" style="margin-top:0;">🏆 الأبطال — نافذة ${E(w.window.label)}</div>
      ${bigCard('🥇', 'المنتج', wn.product)}${bigCard('🚀', 'الحملة', wn.campaign)}${bigCard('🎯', 'المجموعة الإعلانية', wn.adset)}
      ${bigCard('📢', 'الإعلان', wn.ad)}${bigCard('🎨', 'الكرييتف', wn.creative)}
      ${labelWinnerLine('🪝 الهوك', wn.hook)}${labelWinnerLine('📐 زاوية البيع', wn.sellingAngle)}${labelWinnerLine('🎁 العرض', wn.offer)}${labelWinnerLine('👥 زاوية الجمهور', wn.audienceAngle)}
    </div>
    ${labelTable('🪝 مقارنة الهوكس', w.hooks)}${labelTable('📐 مقارنة زوايا البيع', w.angles)}${labelTable('🎁 مقارنة العروض', w.offers)}${labelTable('👥 مقارنة زوايا الجمهور', w.audiences)}
  `);
  $('ambRunCreative').onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = '… بيحلل';
    try { const r = await api.post('/api/ai-media-buyer/creative-analysis/run', { max: 25 }); UI.toast(`✅ اتحلل ${r.analyzed} كرييتف`); route(); }
    catch (err) { UI.toast(err.message, 'error'); e.target.disabled = false; e.target.textContent = 'حلّل الباقي'; }
  };
}
function labelWinnerLine(label, w) {
  if (!w) return `<div class="faint" style="font-size:12.5px; padding:6px 0;">${E(label)}: لسه مفيش بطل واضح.</div>`;
  return `<div class="amb-winner-card"><span class="amb-winner-trophy">🏆</span><div class="amb-winner-body">
    <div class="amb-winner-name">${E(label)}: ${E(w.label)}</div>
    <div class="amb-winner-meta">CPA ${fmtEGP(w.cpa)} · ${fmtNum(w.purchases)} شراء · CTR ${fmtPct(w.ctr)} · مصدر: ${w.source === 'CREATIVE_ANALYSIS' ? 'تحليل الكرييتف' : 'اسم الإعلان'}</div>
    <div style="font-size:12px; margin-top:3px;">${E(w.why || '')}</div>
  </div></div>`;
}
function labelTable(title, group) {
  if (!group || !group.table || group.table.length === 0) {
    return `<div class="card" style="margin-bottom:16px;"><div class="section-title" style="margin-top:0;">${E(title)}</div><div class="faint" style="font-size:12.5px;">لسه مفيش تصنيفات كفاية للمقارنة.</div></div>`;
  }
  return `<div class="card" style="margin-bottom:16px;"><div class="section-title" style="margin-top:0;">${E(title)} ${group.winner ? `— البطل: <b>${E(group.winner.label)}</b>` : ''}</div>
    <div class="table-wrap"><table class="data">
      <thead><tr><th>التصنيف</th><th>مصدر</th><th>إعلانات</th><th>صرف</th><th>شراء</th><th>CPA</th><th>CTR</th><th>CVR</th><th>كفاية بيانات</th></tr></thead>
      <tbody>${group.table.map((r) => `<tr ${group.winner && r.label === group.winner.label ? 'style="background:var(--amb-green-bg);"' : ''}>
        <td>${E(r.label)}</td><td class="faint">${r.source === 'CREATIVE_ANALYSIS' ? 'كرييتف' : 'اسم'}</td><td>${fmtNum(r.adCount)}</td><td>${fmtEGP(r.spend)}</td><td>${fmtNum(r.purchases)}</td><td>${fmtEGP(r.cpa)}</td><td>${fmtPct(r.ctr)}</td><td>${fmtPct(r.conversionRate)}</td><td>${E({ STRONG: 'قوية', MODERATE: 'كافية', WEAK: 'ضعيفة' }[r.dataSufficiency] || '')}</td>
      </tr>`).join('')}</tbody>
    </table></div></div>`;
}

// ---- Full AI Action Plan (categories + resolved) — logic UNCHANGED ----
async function renderPlan(panel) {
  const [cur, imgMap] = await Promise.all([
    api.get('/api/ai-media-buyer/recommendations'),
    api.get('/api/ai-media-buyer/product-images').catch(() => ({})),
  ]);
  state.productImages = imgMap || {};
  const active = cur.active || cur.items || [];
  const resolved = cur.resolved || [];
  state.pendingCount = active.length; renderNav();
  const CATS = [
    { key: 'SCALE', label: '🚀 توسّع' }, { key: 'HOLD', label: '🟢 تثبيت' }, { key: 'MONITOR', label: '🟡 مراقبة' },
    { key: 'PAUSE_CANDIDATE', label: '🔴 مرشّح للإيقاف' }, { key: 'NEW_CREATIVE_NEEDED', label: '🎨 كرياتيف جديد' },
  ];
  const byCat = {};
  for (const it of active) (byCat[it.category] = byCat[it.category] || []).push(it);
  const extResolved = resolved.filter((r) => ['RESOLVED_EXTERNALLY', 'NO_LONGER_APPLICABLE'].includes(r.status));

  panel.innerHTML = `
    <div class="toolbar" style="margin-bottom:14px;">
      <button class="amb-btn primary" id="ambGenPlan">توليد خطة جديدة</button>
      <button class="amb-btn" id="ambReconcile">طابق مع حالة Meta</button>
      ${cur.generatedAt ? `<span class="faint" style="font-size:12px;">آخر توليد: ${fmtDT(cur.generatedAt)}</span>` : ''}
    </div>
    ${active.length === 0 ? `<div class="amb-panel amb-empty">مفيش توصيات نشطة محتاجة إجراء دلوقتي.${extResolved.length ? ' (فيه توصيات محلولة تحت)' : ''}</div>` : CATS.map((c) => {
      const list = (byCat[c.key] || []).sort((a, b) => a.priority.localeCompare(b.priority));
      if (!list.length) return '';
      return `<div style="margin-bottom:20px;"><div class="section-title">${E(c.label)} <span class="faint" style="font-weight:400;font-size:12px;">(${list.length})</span></div>${list.map(recCardV2).join('')}</div>`;
    }).join('')}
    ${extResolved.length ? `<div style="margin-top:8px;">
      <button class="amb-btn sm" id="ambToggleResolved">توصيات محلولة / خارج النطاق (${extResolved.length}) ▾</button>
      <div id="ambResolvedList" hidden style="margin-top:10px;">${extResolved.map(resolvedCard).join('')}</div>
    </div>` : ''}`;
  const rc = $('ambReconcile');
  rc.onclick = async () => {
    rc.disabled = true; rc.textContent = '… بيطابق';
    try {
      const r = await api.post('/api/ai-media-buyer/recommendations/reconcile', {});
      UI.toast((r.resolvedExternally + r.noLongerApplicable) > 0 ? `✅ اتحلّت ${r.resolvedExternally} + ${r.noLongerApplicable} خارج النطاق` : 'كل التوصيات لسه منطبقة');
      route();
    } catch (err) { UI.toast(err.message, 'error'); rc.disabled = false; rc.textContent = 'طابق مع حالة Meta'; }
  };
  const tr = $('ambToggleResolved');
  if (tr) tr.onclick = () => { const el = $('ambResolvedList'); el.hidden = !el.hidden; };
  $('ambGenPlan').onclick = async () => {
    const btn = $('ambGenPlan'); btn.disabled = true; btn.textContent = '… بيحلل';
    try { const r = await api.post('/api/ai-media-buyer/recommendations/generate', { window: state.window }); UI.toast(`✅ ${r.count} توصية`); route(); }
    catch (err) { UI.toast(err.message, 'error'); btn.disabled = false; btn.textContent = 'توليد خطة جديدة'; }
  };
  panel.querySelectorAll('[data-rec]').forEach((b) => {
    const id = Number(b.dataset.rec);
    const act = b.dataset.act;
    if (act === 'approve') b.onclick = () => approveRec(id, b);
    else if (act === 'reject') b.onclick = () => rejectRec(id);
    else if (act === 'details') b.onclick = () => showRecDetails(id);
  });
}
function resolvedCard(r) {
  return `<div class="amb-rec" style="border-inline-start-color:var(--amb-text-faint); opacity:.9;">
    <div class="amb-rec-head">
      <span class="amb-pri ${r.priority}">${r.priority}</span>
      <span class="amb-rec-title">${E(DECISION_AR[r.decision] || r.decision)} — ${E(r.entityName || '')}</span>
      <span class="badge ${STATUS_BADGE[r.status] || 'gray'}">${E(STATUS_AR[r.status] || r.status)}</span>
      ${r.currentStatus ? `<span class="faint" style="font-size:12px;">حالة Meta: ${E(META_STATUS_AR[r.currentStatus] || r.currentStatus)}</span>` : ''}
    </div>
    <div style="font-size:12.5px; margin-top:6px;">${E(r.resolutionNote || 'اتحلّت خارج النظام.')}</div>
    <div class="amb-rec-actions"><button class="amb-btn sm" data-rec="${r.id}" data-act="details">التفاصيل</button></div>
  </div>`;
}

// ===========================================================================
// 🧠 مركز القرار الذكي — Smart Decision Center (Phase 7). The FINAL,
// product-level decision inbox: one card per product, combining Health
// Score + real funnel bottleneck + winning creative/hook/angle/audience/geo
// + one proposed action, already computed server-side (services/amb/
// productDecision.js — Phases 2-6). This view never computes anything
// itself; it only reads/persists/reviews. Same visual language as
// "القرارات الذكية" (renderPlan) above — .amb-r card, openDrawer, UI.toast.
// ===========================================================================
const DECISION_LABEL_AR = {
  SCALE_CANDIDATE: '🚀 مرشّح للتوسع', KEEP_TESTING: '🧪 استمرار الاختبار', NEW_CREATIVE_TEST: '🎨 اختبار كرياتيف جديد',
  AUDIENCE_TEST: '🎯 اختبار جمهور', GEO_TEST: '🗺️ اختبار جغرافي', LANDING_PAGE_FIX: '🔧 مراجعة صفحة المنتج',
  OFFER_TEST: '🏷️ اختبار عرض', PAUSE_CANDIDATE: '⛔ مرشّح للإيقاف', INSUFFICIENT_DATA: '⏳ بيانات غير كافية',
  MEASURING: '⏳ قيد القياس', UNMAPPED: '🔌 غير مربوط بحملات', NEEDS_MAPPING_REVIEW: '🔍 يحتاج مراجعة الربط', PENDING_ANALYSIS: '🆕 قيد التحليل الأول',
};
const BUCKET_BADGE_CLASS = { scale: 'scale', needsCreative: 'creative', needsImprovement: 'improve', testing: 'gray', measuring: 'purple', insufficientData: 'gray', unmapped: 'gray', needsReview: 'improve', pauseCandidate: 'pause', ready: 'gray' };
const FILTER_CHIPS = [
  { key: 'all', label: 'الكل', match: () => true },
  { key: 'ready', label: 'جاهز للقرار', match: (b) => ['scale', 'needsCreative', 'needsImprovement', 'testing', 'pauseCandidate'].includes(b) },
  { key: 'scale', label: 'Scale', match: (b) => b === 'scale' },
  { key: 'needsImprovement', label: 'يحتاج تحسين', match: (b) => b === 'needsImprovement' },
  { key: 'needsCreative', label: 'يحتاج كرياتيف', match: (b) => b === 'needsCreative' },
  { key: 'testing', label: 'قيد الاختبار', match: (b) => b === 'testing' },
  { key: 'insufficientData', label: 'بيانات غير كافية', match: (b) => b === 'insufficientData' },
  { key: 'measuring', label: 'قيد القياس', match: (b) => b === 'measuring' },
  { key: 'unmapped', label: 'يحتاج ربط', match: (b) => b === 'unmapped' || b === 'needsReview' },
];

// Phase 23 (stabilization pass) — real production audit: 156 of 165 real
// products (94.5%) show as unmapped/no-activity. Defaulting to "الكل" made
// the daily operational screen unusable — a media buyer had to scroll past
// ~150 irrelevant cards to find the handful of products actually needing a
// decision today. Defaulting to "ready" (active/testing/needs-attention
// products only) fixes this; "الكل" and "يحتاج ربط" stay one click away for
// anyone who wants the full picture.
const dcState = { products: null, filter: 'all', search: '', sort: 'recent', storeId: null, stores: null, selectedProductId: null, dossier: null, activeTab: 'overview', lastLoadedAt: null, dossierWindow: { key: null }, actionPlanInputs: {} };

async function renderDecisionCenter(panel) {
  if (!dcState.stores) {
    try { dcState.stores = (await api.get('/api/ai-media-buyer/launch/stores')).stores || []; } catch { dcState.stores = []; }
  }
  if (!dcState.products) await dcLoadProducts();
  try { dcState.drafts = (await api.get('/api/product-strategy/drafts')).drafts || []; } catch { dcState.drafts = []; }
  if (dcState.onlyOrders === undefined) dcState.onlyOrders = true; // default: the products that actually have orders (= a real audience to look at)
  dcRenderAll(panel);
}

// AI Targeting & Creative only needs id + name, so it reads a LIGHT list (one indexed query) instead of the old decision-center list that computed spend / CPA / health for every product (that was what made the screen slow).
async function dcLoadProducts() {
  const r = await api.get('/api/product-strategy/products', dcState.storeId ? { storeId: dcState.storeId } : undefined);
  dcState.products = (r.products || []).map((p) => ({ productId: p.id, productName: p.name, storeId: p.storeId, orders: p.orders || 0 }));
  dcState.lastLoadedAt = new Date().toISOString();
  dcState.mappingOverview = null; // (the mapping-review button is not part of the AI Targeting & Creative screen)
}

/**
 * "🔍 حملات تحتاج ربط بمنتج" — real campaigns with real spend that have NO
 * deterministic Product link (reuses the existing mapping.js overview
 * as-is; never a second mapping engine). A fuzzy name-match suggestion, if
 * any, is shown as a SUGGESTION ONLY — never pre-applied — the user always
 * picks/confirms explicitly before anything is persisted.
 */
async function dcOpenMappingReview() {
  const ov = dcState.mappingOverview;
  if (!ov) { UI.toast('تعذّر تحميل حالة الربط.', 'error'); return; }
  let productsList;
  try { productsList = await api.get('/api/ai-media-buyer/products'); } catch { productsList = []; }
  const rows = ov.unmapped || [];
  openDrawer(`
    <div class="drawer-header"><div class="drawer-title">🔍 حملات تحتاج ربط بمنتج (${rows.length})</div><button class="drawer-close" id="ambDrawerX">×</button></div>
    <div class="drawer-section">
      ${!rows.length ? '<div class="amb-empty">كل الحملات النشطة مربوطة بمنتج.</div>' : rows.map((c, i) => `
        <div class="amb-panel" style="padding:12px; margin-bottom:10px;">
          <div style="font-weight:800; margin-bottom:4px;">${E(c.campaignName || c.campaignId)}</div>
          <div class="faint" style="font-size:11.5px; margin-bottom:8px;">${fmtEGP(c.spend)} إنفاق · ${fmtNum(c.impressions)} ظهور · ${fmtNum(c.clicks)} نقرة${c.purchases != null ? ` · ${fmtNum(c.purchases)} شراء` : ''}</div>
          ${c.suggestion ? `<div class="faint" style="font-size:11.5px; margin-bottom:8px;">💡 اقتراح (غير مؤكد): ${E(c.suggestion.productName || '')} — ثقة ${Math.round((c.suggestion.confidence || 0) * 100)}%</div>` : ''}
          <div style="display:flex; gap:8px; align-items:center;">
            <select class="amb-input sm" id="ambMapSel${i}" style="flex:1;">
              <option value="">— اختار المنتج —</option>
              ${productsList.map((p) => `<option value="${p.id}" ${c.suggestion?.ambProductId === p.id ? 'selected' : ''}>${E(p.product_name)}</option>`).join('')}
            </select>
            <button class="amb-btn primary sm" data-mapconfirm="${i}">تأكيد الربط</button>
          </div>
        </div>`).join('')}
    </div>`);
  rows.forEach((c, i) => {
    const btn = document.querySelector(`[data-mapconfirm="${i}"]`);
    if (!btn) return;
    btn.onclick = async () => {
      const ambProductId = Number($(`ambMapSel${i}`).value);
      if (!ambProductId) { UI.toast('لازم تختار منتج.', 'error'); return; }
      try {
        await api.post('/api/ai-media-buyer/mapping', { campaignId: c.campaignId, campaignName: c.campaignName, ambProductId, matchSource: 'MANUAL' });
        UI.toast('✅ تم ربط الحملة بالمنتج');
        document.getElementById('ambDrawerOverlay')?.classList.remove('open');
        await dcLoadProducts();
        dcRenderAll($('ambSecPanel'));
      } catch (err) { UI.toast(err.message, 'error'); }
    };
  });
}

function dcFilteredProducts() {
  let list = dcState.products || [];
  const chip = FILTER_CHIPS.find((c) => c.key === dcState.filter) || FILTER_CHIPS[0];
  list = list.filter((p) => chip.match(p.filterBucket));
  if (dcState.search.trim()) {
    const q = dcState.search.trim().toLowerCase();
    list = list.filter((p) => (p.productName || '').toLowerCase().includes(q));
  }
  const sorters = {
    recent: (a, b) => new Date(b.lastAnalysisAt || 0) - new Date(a.lastAnalysisAt || 0),
    health: (a, b) => (b.healthScore ?? -1) - (a.healthScore ?? -1),
    spend: (a, b) => (b.spend ?? -1) - (a.spend ?? -1),
    name: (a, b) => (a.productName || '').localeCompare(b.productName || '', 'ar'),
  };
  return [...list].sort(sorters[dcState.sort] || sorters.recent);
}

// 🎯 AI Targeting & Creative — the former «مركز القرار الذكي» screen now holds ONLY the AI Targeting & Creative module (owner request 2026-11-12): a plain product picker + the module. The old decision-center
// screens (health score, tabs, action plan, filters …) are kept below as *Legacy functions (not rendered) so nothing is lost and it can be restored.
/** a real product (from the store) or a «new product» draft the owner typed in — both shaped as { productId, productName, isDraft } */
function dcFindProduct(id) {
  if (id == null) return null;
  if (id < 0) { const d = (dcState.drafts || []).find((x) => x.id === id); return d ? { productId: d.id, productName: d.name, isDraft: true } : null; }
  return (dcState.products || []).find((x) => x.productId === id) || null;
}
function dcNewProductForm() {
  return `<div class="amb-panel" style="padding:14px; margin-bottom:14px;">
    <div style="font-weight:800; margin-bottom:4px;">➕ منتج جديد — مش لازم يكون موجود في السيستم</div>
    <div class="faint" style="font-size:12px; margin-bottom:10px;">اكتب اسمه وبعدها ارفع صوره (1–3) وحلّله: استهداف، بوستات، كرياتيف وتقييم صفحة. بيتحفظ جوه الأداة دي بس ومش بيتضاف لمنتجات المتجر ولا للحملات.</div>
    <div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:8px;">
      <input class="amb-input" id="ambDcNName" maxlength="120" placeholder="اسم المنتج * (مثال: جهاز مساج رولر)" />
      <input class="amb-input" id="ambDcNCat" maxlength="60" placeholder="التصنيف (اختياري)" />
      <input class="amb-input" id="ambDcNPrice" type="number" min="1" step="any" placeholder="سعر البيع بالجنيه (اختياري)" />
    </div>
    <div style="display:flex; gap:8px; margin-top:10px;"><button class="amb-btn primary" id="ambDcNCreate">إنشاء والبدء</button><button class="amb-btn ghost" id="ambDcNCancel">إلغاء</button></div>
  </div>`;
}
function dcRenderAll(panel) {
  const all = dcState.products || [];
  const sel = dcFindProduct(dcState.selectedProductId);
  panel.innerHTML = `
    <div class="toolbar" style="margin-bottom:14px; align-items:center;">
      ${(dcState.stores || []).length > 1 ? `<select class="amb-select" id="ambDcStore">
        <option value="">جميع المتاجر</option>
        ${dcState.stores.map((s) => `<option value="${E(s.id)}" ${dcState.storeId === s.id ? 'selected' : ''}>${E(s.name || s.id)}</option>`).join('')}
      </select>` : ''}
      ${sel ? `<div style="font-weight:800; font-size:15px;">${E(sel.productName)}${sel.isDraft ? ' <span class="badge gray">منتج جديد</span>' : ''}</div><button class="amb-btn ghost sm" id="ambDcChange">🔄 تغيير المنتج</button>`
        : `<div class="amb-search"><span class="s-ic">${ic('search', 's-ic')}</span><input id="ambDcSearch" placeholder="ابحث عن منتج…" value="${E(dcState.search)}" /></div><button class="amb-btn ghost sm" id="ambDcOnly">${dcState.onlyOrders ? `📦 اللي ليها أوردرات فقط (${all.filter((p) => p.orders > 0).length}) · اضغط لعرض الكل (${all.length})` : `عرض الكل (${all.length}) · اضغط لعرض اللي ليها أوردرات فقط`}</button><button class="amb-btn primary sm" id="ambDcNew">➕ منتج جديد</button>`}
    </div>
    ${!sel && dcState.newOpen ? dcNewProductForm() : ''}
    ${sel ? '' : `<div class="amb-dclist" id="ambDcGrid">${dcGridHtml()}</div>`}
    <div id="ambDcDossier"></div>`;
  const storeSel = $('ambDcStore');
  if (storeSel) storeSel.onchange = async (e) => { dcState.storeId = e.target.value || null; dcState.selectedProductId = null; await dcLoadProducts(); dcRenderAll(panel); };
  const sIn = $('ambDcSearch'); if (sIn) sIn.oninput = (e) => { dcState.search = e.target.value; const g = $('ambDcGrid'); if (g) { g.innerHTML = dcGridHtml(); dcWireCards(panel); } };
  const only = $('ambDcOnly'); if (only) only.onclick = () => { dcState.onlyOrders = !dcState.onlyOrders; dcRenderAll(panel); };
  const chg = $('ambDcChange'); if (chg) chg.onclick = () => { dcState.selectedProductId = null; dcRenderAll(panel); };
  const nb = $('ambDcNew'); if (nb) nb.onclick = () => { dcState.newOpen = !dcState.newOpen; dcRenderAll(panel); if (dcState.newOpen) $('ambDcNName')?.focus(); };
  const nc = $('ambDcNCancel'); if (nc) nc.onclick = () => { dcState.newOpen = false; dcRenderAll(panel); };
  const ncr = $('ambDcNCreate'); if (ncr) ncr.onclick = async () => {
    const name = $('ambDcNName').value.trim(); if (name.length < 2) { UI.toast('اكتب اسم المنتج.', 'error'); return; }
    ncr.disabled = true;
    try {
      const r = await api.post('/api/product-strategy/drafts', { name, category: $('ambDcNCat').value, price: $('ambDcNPrice').value });
      dcState.drafts = [r.draft, ...(dcState.drafts || [])]; dcState.newOpen = false; dcState.selectedProductId = r.draft.id; dcRenderAll(panel);
      UI.toast('✅ اتضاف المنتج الجديد — ارفع صوره وابدأ التحليل');
    } catch (err) { UI.toast(err.message, 'error'); ncr.disabled = false; }
  };
  dcWireCards(panel);
  if (dcState.selectedProductId) dcRenderStrategyOnly(panel);
}
function dcGridHtml() {
  let list = dcState.products || []; let drafts = dcState.drafts || [];
  const q = (dcState.search || '').trim().toLowerCase();
  if (dcState.onlyOrders) list = list.filter((p) => p.orders > 0);
  if (q) { list = list.filter((p) => (p.productName || '').toLowerCase().includes(q)); drafts = drafts.filter((d) => (d.name || '').toLowerCase().includes(q)); }
  list = [...list].sort((a, b) => (b.orders || 0) - (a.orders || 0) || (a.productName || '').localeCompare(b.productName || '', 'ar'));
  const draftRows = drafts.map((d) => `<div class="amb-dcrow-wrap"><button class="amb-dcrow ${dcState.selectedProductId === d.id ? 'sel' : ''}" data-dcopen="${d.id}">${E(d.name)} <span class="badge gray" style="margin-inline-start:6px;">منتج جديد</span></button><button class="amb-dcdel" data-dcdel="${d.id}" title="مسح المنتج الجديد">🗑</button></div>`).join('');
  return (draftRows + list.map(dcCardHtml).join('')) || '<div class="amb-empty" style="padding:14px;">مفيش منتجات مطابقة للبحث.</div>';
}
function dcWireCards(panel) {
  panel.querySelectorAll('[data-dcopen]').forEach((b) => b.onclick = () => dcOpenProduct(panel, Number(b.dataset.dcopen)));
  panel.querySelectorAll('[data-dcdel]').forEach((b) => b.onclick = async () => {
    const id = Number(b.dataset.dcdel); const d = (dcState.drafts || []).find((x) => x.id === id);
    if (!confirm(`تمسح «${d?.name || 'المنتج الجديد'}» وكل صوره وتحليله وبوستاته؟ مينفعش ترجّعه.`)) return;
    try { await api.delete(`/api/product-strategy/drafts/${id}`); dcState.drafts = (dcState.drafts || []).filter((x) => x.id !== id); if (dcState.selectedProductId === id) dcState.selectedProductId = null; dcRenderAll(panel); UI.toast('اتمسح'); }
    catch (err) { UI.toast(err.message, 'error'); }
  });
}
function dcCardHtml(p) {
  const sel = dcState.selectedProductId === p.productId;
  return `<button class="amb-dcrow ${sel ? 'sel' : ''}" data-dcopen="${p.productId}">${E(p.productName)}${p.orders > 0 ? ` <span class="badge green" style="margin-inline-start:6px;">${p.orders} أوردر / 90 يوم</span>` : ''}</button>`;
}
function dcRenderStrategyOnly(panel) {
  const el = $('ambDcDossier'); if (!el) return;
  const id = dcState.selectedProductId; const p = dcFindProduct(id) || {};
  el.innerHTML = `<div class="amb-dossier">
    <div id="ambDcStrategyBody" class="amb-empty">جارِ التحميل...</div></div>`;
  UI.setAssistantContext({ page: 'ai-targeting-creative', productId: id, productName: p.productName || null });
  import('./amb-product-strategy.js').then((m) => m.mountProductStrategy(el.querySelector('#ambDcStrategyBody'), id)).catch((e) => { const b = el.querySelector('#ambDcStrategyBody'); if (b) b.innerHTML = `<div class="amb-empty">⚠️ ${E(e.message || e)}</div>`; });
  el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
async function dcOpenProduct(panel, productId) {
  dcState.selectedProductId = productId; dcState.dossier = null; dcState.activeTab = 'strategy';
  dcRenderAll(panel);
}

function dcRenderAllLegacy(panel) {
  const all = dcState.products || [];
  const filtered = dcFilteredProducts();
  panel.innerHTML = `
    <div class="toolbar" style="margin-bottom:14px; align-items:center;">
      ${(dcState.stores || []).length > 1 ? `<select class="amb-select" id="ambDcStore">
        <option value="">جميع المتاجر</option>
        ${dcState.stores.map((s) => `<option value="${E(s.id)}" ${dcState.storeId === s.id ? 'selected' : ''}>${E(s.name || s.id)}</option>`).join('')}
      </select>` : ''}
      <div class="amb-search"><span class="s-ic">${ic('search', 's-ic')}</span><input id="ambDcSearch" placeholder="ابحث عن منتج…" value="${E(dcState.search)}" /></div>
      <select class="amb-select" id="ambDcSort">
        <option value="recent" ${dcState.sort === 'recent' ? 'selected' : ''}>الأحدث تحليلًا</option>
        <option value="health" ${dcState.sort === 'health' ? 'selected' : ''}>أعلى Health Score</option>
        <option value="spend" ${dcState.sort === 'spend' ? 'selected' : ''}>أعلى إنفاق</option>
        <option value="name" ${dcState.sort === 'name' ? 'selected' : ''}>أبجدي</option>
      </select>
      <button class="amb-btn ghost sm" id="ambDcRefresh">${ic('refresh', 'ic')} تحديث البيانات</button>
      ${dcState.mappingOverview?.counts?.unmapped ? `<button class="amb-btn ghost sm" id="ambDcMappingReview" style="color:var(--amb-amber);">🔍 يحتاج ربط (${dcState.mappingOverview.counts.unmapped})</button>` : ''}
      <span class="faint" style="font-size:11.5px;">${dcState.lastLoadedAt ? `آخر تحديث ${timeAgo(dcState.lastLoadedAt)}` : ''}</span>
    </div>
    <div class="amb-filters" style="margin-bottom:16px;">
      ${FILTER_CHIPS.map((c) => {
        const count = c.key === 'all' ? all.length : all.filter((p) => c.match(p.filterBucket)).length;
        return `<button class="amb-fbtn ${dcState.filter === c.key ? 'active' : ''}" data-dcf="${c.key}">${E(c.label)} <span class="faint">(${count})</span></button>`;
      }).join('')}
    </div>
    <div class="amb-pgrid" id="ambDcGrid">
      ${filtered.length ? filtered.map(dcCardHtml).join('') : '<div class="amb-panel amb-empty" style="grid-column:1/-1;">مفيش منتجات مطابقة للفلتر ده.</div>'}
    </div>
    <div id="ambDcDossier"></div>`;

  const storeSel = $('ambDcStore');
  if (storeSel) storeSel.onchange = async (e) => { dcState.storeId = e.target.value || null; dcState.selectedProductId = null; await dcLoadProducts(); dcRenderAll(panel); };
  $('ambDcSearch').oninput = (e) => { dcState.search = e.target.value; dcRenderAll(panel); };
  $('ambDcSort').onchange = (e) => { dcState.sort = e.target.value; dcRenderAll(panel); };
  $('ambDcRefresh').onclick = () => dcRefreshAll(panel);
  const mapBtn = $('ambDcMappingReview'); if (mapBtn) mapBtn.onclick = () => dcOpenMappingReview();
  panel.querySelectorAll('[data-dcf]').forEach((b) => b.onclick = () => { dcState.filter = b.dataset.dcf; dcRenderAll(panel); });
  panel.querySelectorAll('[data-dcopen]').forEach((b) => b.onclick = () => dcOpenProduct(panel, Number(b.dataset.dcopen)));

  if (dcState.selectedProductId) dcRenderDossierInto($('ambDcDossier'), panel);
}

async function dcRefreshAll(panel) {
  const btn = $('ambDcRefresh'); if (btn) { btn.disabled = true; btn.textContent = '… بيحدّث'; }
  try {
    await api.post('/api/ai-media-buyer/sync/run', {});
    await api.post('/api/ai-media-buyer/decision-center/products/analyze-all', {});
    await dcLoadProducts();
    dcState.dossier = null;
    UI.toast('✅ اتحدّثت البيانات');
  } catch (err) { UI.toast(err.message, 'error'); }
  dcRenderAll(panel);
}

function dcCardHtmlLegacy(p) {
  const sel = dcState.selectedProductId === p.productId;
  const badgeClass = BUCKET_BADGE_CLASS[p.filterBucket] || 'gray';
  return `<div class="amb-pcard ${sel ? 'sel' : ''}" data-dcopen="${p.productId}">
    <div class="amb-pcard-badge ${badgeClass}">${E(p.decisionLabel)}</div>
    ${p.image ? `<img class="amb-pcard-img" src="${E(p.image)}" alt="" loading="lazy" />` : `<div class="amb-pcard-img ph">${ic('image', 'ic')}</div>`}
    <div class="amb-pcard-name">${E(p.productName)}</div>
    <div class="amb-pcard-sub">${p.healthScore != null ? `Health: ${p.healthScore}/100` : (p.mappedCampaigns ? `${p.mappedCampaigns} حملة مرتبطة` : '')}</div>
    <div class="amb-pcard-metrics">
      <div><b>${p.spend != null ? fmtEGP(p.spend) : '—'}</b>الإنفاق</div>
      <div><b>${p.orders != null ? fmtNum(p.orders) : '—'}</b>طلبات</div>
      <div><b>${p.cpa != null ? fmtEGP(p.cpa) : '—'}</b>CPA</div>
    </div>
    ${p.reason ? `<div class="amb-pcard-reason faint" style="font-size:11px; margin-top:4px; line-height:1.4;">${E(p.reason)}</div>` : ''}
    <div class="amb-pcard-foot">${p.lastAnalysisAt ? `آخر تحليل: ${timeAgo(p.lastAnalysisAt)}` : (p.action || (p.decisionStatus === 'UNMAPPED' ? 'محتاج ربط بحملة' : 'اضغط للتحليل الأول'))}</div>
  </div>`;
}

const DOSSIER_WINDOW_CHIPS = [
  { key: 'today', label: 'اليوم' }, { key: 'yesterday', label: 'أمس' }, { key: 'last3', label: 'آخر 3 أيام' },
  { key: 'last7', label: 'آخر 7 أيام' }, { key: 'last14', label: 'آخر 14 يوم' }, { key: 'last30', label: 'آخر 30 يوم' },
  { key: 'last90', label: 'آخر 90 يوم' }, { key: 'custom', label: 'فترة مخصصة' },
];

async function dcOpenProductLegacy(panel, productId) {
  dcState.selectedProductId = productId;
  dcState.dossier = null;
  dcState.activeTab = 'overview';
  dcState.dossierWindow = { key: null }; // null = "just open normally" -> operational window
  dcState.actionPlanInputs = {};
  dcRenderAll(panel);
  await dcFetchDossier(panel, productId);
}

/** Fetches the dossier for whatever window is currently selected in dcState.dossierWindow — null key = operational/default open. */
async function dcFetchDossier(panel, productId, opts = {}) {
  const dossierEl = $('ambDcDossier');
  dossierEl.innerHTML = `<div class="amb-dossier"><div class="amb-loading">${opts.refresh ? 'جارِ إعادة التحليل…' : 'جارِ تحليل المنتج…'}</div></div>`;
  dossierEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  const w = dcState.dossierWindow || {};
  const params = { refresh: opts.refresh ? '1' : undefined };
  if (w.key === 'custom' && w.from && w.to) { params.from = w.from; params.to = w.to; }
  else if (w.key === 'since_launch') { params.window = 'since_launch'; }
  else if (w.key) { params.window = w.key; }
  try {
    dcState.dossier = await api.get(`/api/ai-media-buyer/decision-center/products/${productId}/dossier`, params);
  } catch (err) {
    dossierEl.innerHTML = `<div class="amb-dossier amb-empty">⚠️ ${E(err.message)}</div>`;
    return;
  }
  UI.setAssistantContext({ page: 'decision-center', productId, productName: dcState.dossier?.productName || null, window: dcState.dossier?.window?.label || null });
  dcRenderDossierInto(dossierEl, panel);
}

/** Changing the date range reloads + recalculates everything for THAT exact window — it never touches the product's real operational decision (see backend's VIEW WINDOW vs OPERATIONAL DECISION WINDOW separation). */
async function dcChangeWindow(panel, productId, key) {
  if (key === 'custom') {
    const from = prompt('من (YYYY-MM-DD):', dcState.dossierWindow?.from || '');
    if (!from) return;
    const to = prompt('إلى (YYYY-MM-DD):', dcState.dossierWindow?.to || '');
    if (!to) return;
    dcState.dossierWindow = { key: 'custom', from, to };
  } else {
    dcState.dossierWindow = { key };
  }
  await dcFetchDossier(panel, productId);
}

async function dcReanalyze(panel, productId) {
  await dcFetchDossier(panel, productId, { refresh: true });
  await dcLoadProducts();
  UI.toast('✅ اتحلل من جديد');
  dcRenderAll(panel);
}

const DC_TABS = [
  { key: 'overview', label: 'نظرة عامة' },
  { key: 'audience', label: 'الجمهور والمحافظات' },
  { key: 'creatives', label: 'الكرياتيفات والـHooks' },
  { key: 'growth', label: '🧠 خطة النمو' },
  { key: 'strategy', label: '🎯 AI Targeting & Creative' },
  { key: 'actionplan', label: '🚀 أكشن بلان' },
  { key: 'history', label: 'سجل القرارات' },
  { key: 'learning', label: 'تعلم المنتج' },
];
const dcGrowthCache = new Map(); // productId -> bundled growth response, cleared on window change/reanalyze

function healthBandColor(band) {
  return { HEALTHY: 'green', GOOD: 'green', NEEDS_ATTENTION: 'yellow', AT_RISK: 'red', CRITICAL: 'red', INSUFFICIENT_DATA: 'gray' }[band] || 'gray';
}
function stockLabel(stock) {
  if (!stock || stock.status === 'STOCK_UNKNOWN') return { text: 'غير معروف', cls: 'gray' };
  if (stock.status === 'OUT_OF_STOCK') return { text: 'نفذ المخزون', cls: 'red' };
  if (stock.status === 'LOW') return { text: `منخفض (${fmtNum(stock.currentStock)})`, cls: 'yellow' };
  return { text: `آمن (${fmtNum(stock.currentStock)})`, cls: 'green' };
}

function dcRenderDossierInto(el, panel) {
  const d = dcState.dossier;
  if (!d) return;
  if (!d.linked) {
    el.innerHTML = `<div class="amb-dossier">
      <div class="amb-dossier-head"><div class="amb-dossier-title">${E(d.productName)}</div></div>
      <div class="amb-panel amb-empty">${E(d.message)}</div>
    </div>`;
    return;
  }
  const pkg = d.package;
  const stock = stockLabel(d.stock);
  const activeKey = dcState.dossierWindow?.key || 'operational';
  el.innerHTML = `<div class="amb-dossier">
    <div class="amb-filters" style="margin-bottom:4px;">
      <span class="faint" style="font-size:12px; font-weight:700; align-self:center;">الفترة:</span>
      <button class="amb-fbtn ${activeKey === 'operational' ? 'active' : ''}" data-dcwin="operational">التشغيلية (${E(d.operationalDecision?.window?.label || '—')})</button>
      ${DOSSIER_WINDOW_CHIPS.map((c) => `<button class="amb-fbtn ${activeKey === c.key ? 'active' : ''}" data-dcwin="${c.key}">${E(c.label)}</button>`).join('')}
      ${d.sinceLaunchAvailable ? `<button class="amb-fbtn ${activeKey === 'since_launch' ? 'active' : ''}" data-dcwin="since_launch">منذ إطلاق الحملة</button>` : ''}
    </div>
    <div class="faint" style="font-size:11.5px; margin-bottom:10px;">
      الفترة المستخدمة في هذا التحليل: <b>${E(pkg.window?.label || '')}</b> — من: ${E(pkg.window?.from || '—')} — إلى: ${E(pkg.window?.to || '—')}
      <br/>Meta آخر مزامنة: ${d.freshness?.metaLastSync ? fmtDT(d.freshness.metaLastSync) : 'غير متاح'} · Easy Orders آخر مزامنة: ${d.freshness?.easyOrdersLastSync ? fmtDT(d.freshness.easyOrdersLastSync) : 'غير متاح'} · آخر إعادة حساب للقرار: ${d.operationalDecision?.lastRecalculatedAt ? fmtDT(d.operationalDecision.lastRecalculatedAt) : 'غير متاح'}
    </div>
    ${!d.isViewingOperational ? `<div class="amb-panel" style="padding:10px 14px; margin-bottom:12px; border-color:var(--amb-amber); background:var(--amb-amber-bg);">
      <b>👁️ أنت تستعرض فترة سابقة/مخصصة (${E(pkg.window?.label || '')})</b> — القرار التشغيلي الحالي للمنتج (${E(DECISION_LABEL_AR[d.operationalDecision?.decision] || d.operationalDecision?.decision || '—')}, فترة ${E(d.operationalDecision?.window?.label || '—')}) يظل كما هو ولن يتغير بمجرد الاستعراض هنا.
    </div>` : ''}
    <div class="amb-dossier-head">
      ${d.image ? `<img class="amb-dossier-img" src="${E(d.image)}" alt="" />` : `<div class="amb-dossier-img" style="display:flex;align-items:center;justify-content:center;color:var(--amb-text-faint);">${ic('image', 'ic')}</div>`}
      <div style="flex:1; min-width:200px;">
        <div class="amb-dossier-title">${E(d.productName)}</div>
        <div class="faint" style="font-size:12px; margin-top:2px;">${d.sku ? `SKU: ${E(d.sku)} · ` : ''}${d.category ? E(d.category) : ''}${d.mappedCampaigns ? ` · ${d.mappedCampaigns} حملة مرتبطة` : ''}</div>
        <div style="margin-top:8px; display:flex; gap:8px; flex-wrap:wrap;">
          <span class="badge ${healthBandColor(pkg.health?.band)}">${E(DECISION_LABEL_AR[pkg.decision] || pkg.decision)}</span>
          <span class="amb-conf ${(CONF_AR[pkg.confidence] || CONF_AR.LOW)[0]}">● ${E((CONF_AR[pkg.confidence] || CONF_AR.LOW)[1])}</span>
          <button class="amb-btn ghost sm" id="ambDcReanalyze">${ic('refresh', 'ic')} إعادة التحليل</button>
        </div>
      </div>
      <div class="amb-dossier-score"><div class="sv">${pkg.health?.score ?? '—'}</div><div class="sl">Health Score</div></div>
    </div>
    <div class="amb-healthrow">
      <div class="amb-healthbox"><div class="hv">${pkg.health?.score ?? '—'}/100</div><div class="hl">الصحة العامة${pkg.health?.label ? ` (${E(pkg.health.label)})` : ''}</div></div>
      <div class="amb-healthbox"><div class="hv">${pkg.diagnosis?.metrics?.confirmationRate != null ? fmtPct(pkg.diagnosis.metrics.confirmationRate * 100) : '—'}</div><div class="hl">صحة العمليات (COD)</div></div>
      <div class="amb-healthbox"><div class="hv">${pkg.diagnosis?.metrics?.netProfit != null ? fmtEGP(pkg.diagnosis.metrics.netProfit) : '—'}</div><div class="hl">الربح الحقيقي</div></div>
      <div class="amb-healthbox"><div class="hv" style="color:var(--amb-${stock.cls === 'green' ? 'green' : stock.cls === 'red' ? 'red' : stock.cls === 'yellow' ? 'amber' : 'text-faint'});">${E(stock.text)}</div><div class="hl">حالة المخزون</div></div>
    </div>
    <div class="amb-dossier-tabs">${DC_TABS.map((t) => `<button class="amb-dossier-tab ${dcState.activeTab === t.key ? 'active' : ''}" data-dctab="${t.key}">${E(t.label)}</button>`).join('')}</div>
    <div id="ambDcTabBody">${dcTabBody(d)}</div>
    ${['actionplan', 'strategy'].includes(dcState.activeTab) ? '' : dcActionPlanHtml(pkg)}
  </div>`;

  $('ambDcReanalyze').onclick = () => { dcGrowthCache.delete(d.productId); dcReanalyze(panel, d.productId); };
  el.querySelectorAll('[data-dctab]').forEach((b) => b.onclick = () => { dcState.activeTab = b.dataset.dctab; dcRenderDossierInto(el, panel); });
  el.querySelectorAll('[data-dcwin]').forEach((b) => b.onclick = () => {
    dcGrowthCache.delete(d.productId);
    const key = b.dataset.dcwin;
    dcChangeWindow(panel, d.productId, key === 'operational' ? null : key);
  });
  if (dcState.activeTab === 'actionplan') dcWireActionPlanTab(el, panel, pkg);
  else if (dcState.activeTab !== 'strategy') dcWireActionPlan(el, panel, pkg);
  if (dcState.activeTab === 'strategy') import('./amb-product-strategy.js').then((m) => m.mountProductStrategy(el.querySelector('#ambDcStrategyBody'), d.productId)).catch((e) => { const b = el.querySelector('#ambDcStrategyBody'); if (b) b.innerHTML = `<div class="amb-empty">⚠️ ${E(e.message || e)}</div>`; });
  if (dcState.activeTab === 'growth') dcLoadGrowthTab(el, d.productId).catch(() => {});
}

function dcTabBody(d) {
  if (dcState.activeTab === 'audience') return dcTabAudience(d.package);
  if (dcState.activeTab === 'creatives') return dcTabCreatives(d.package);
  if (dcState.activeTab === 'growth') return `<div id="ambDcGrowthBody" class="amb-empty">جارِ التحميل...</div>`;
  if (dcState.activeTab === 'strategy') return `<div id="ambDcStrategyBody" class="amb-empty">جارِ التحميل...</div>`;
  if (dcState.activeTab === 'actionplan') return dcTabActionPlan(d.package);
  if (dcState.activeTab === 'history') return dcTabHistory(d.history);
  if (dcState.activeTab === 'learning') return dcTabLearning(d.learning);
  return dcTabOverview(d.package);
}

/**
 * 🧠 خطة النمو — lazy-loaded only when the tab is opened (Phase 3 Slice 19),
 * a pure composition over the already-existing Testing Brain/Growth
 * Strategist/COD Quality/Scale Ladder/Stock/Incident Center reads. Always
 * uses the standard "last7" window — the SAME default every one of these
 * tools already uses everywhere else in the app (chat included) — rather
 * than trying to follow the dossier's own window picker (which supports
 * custom ranges/"منذ الإطلاق" that these tools have no way to honour),
 * so it can never silently show numbers from the wrong period. Cached per
 * productId until a reanalyze happens.
 */
async function dcLoadGrowthTab(el, productId) {
  const bodyEl = () => el.querySelector('#ambDcGrowthBody');
  let data = dcGrowthCache.get(productId);
  if (!data) {
    try {
      data = await api.get(`/api/ai-media-buyer/decision-center/products/${productId}/growth`, { window: 'last7' });
      dcGrowthCache.set(productId, data);
    } catch (err) {
      if (bodyEl()) bodyEl().innerHTML = `<div class="amb-empty">⚠️ ${E(err.message || err)}</div>`;
      return;
    }
  }
  if (dcState.activeTab !== 'growth' || !bodyEl()) return; // user navigated away before this resolved
  bodyEl().outerHTML = dcTabGrowth(data);
}

const SCALE_STAGE_AR = { NEW: 'جديد', TESTING: 'قيد الاختبار', VALIDATED: 'مُثبت', SCALING: 'قيد التوسّع', SCALED: 'موسّع بالكامل', DECLINING: 'في تراجع', RETIRED: 'متقاعد' };
function dcTabGrowth(data) {
  const gp = data.growthPlan?.ok ? data.growthPlan : null;
  const sl = data.scaleLadder?.ok ? data.scaleLadder : null;
  const cq = data.codQuality?.ok ? data.codQuality : null;
  const st = data.stock?.ok ? data.stock : null;
  const inc = data.incidents?.ok ? data.incidents : null;
  const stockCls = { HEALTHY: 'green', LOW: 'yellow', CRITICAL: 'red', NOT_CONNECTED: 'gray' }[st?.status] || 'gray';
  const sevCls = { CRITICAL: 'red', HIGH: 'red', WARNING: 'yellow', INFO: 'gray' };

  return `<div id="ambDcGrowthBody">
    <div class="faint" style="font-size:11px; margin-bottom:10px;">خطة النمو محسوبة دايمًا على آخر 7 أيام (نفس الافتراضي في باقي أدوات الذكاء الاصطناعي) — مش مرتبطة بفلتر الفترة فوق.</div>
    <div class="amb-healthrow" style="margin-bottom:14px;">
      <div class="amb-healthbox"><div class="hv">${sl ? E(SCALE_STAGE_AR[sl.stage] || sl.stage) : '—'}</div><div class="hl">مرحلة سلّم التوسّع</div></div>
      <div class="amb-healthbox"><div class="hv" style="color:var(--amb-${stockCls === 'green' ? 'green' : stockCls === 'red' ? 'red' : stockCls === 'yellow' ? 'amber' : 'text-faint'});">${st ? E(st.status === 'NOT_CONNECTED' ? 'غير موصول' : st.status === 'HEALTHY' ? 'متوفر' : st.status === 'LOW' ? 'منخفض' : 'نفذ') : '—'}</div><div class="hl">المخزون${st?.daysRemaining != null ? ` (${st.daysRemaining} يوم)` : ''}</div></div>
      <div class="amb-healthbox"><div class="hv">${cq?.codBlocksScale ? '⚠️ نعم' : cq ? 'لا' : '—'}</div><div class="hl">الـCOD بيمنع التوسّع؟</div></div>
      <div class="amb-healthbox"><div class="hv">${inc ? inc.count : '—'}</div><div class="hl">حوادث حالية</div></div>
    </div>

    ${sl?.reason ? `<div class="section-title" style="margin-top:0;">سلّم التوسّع</div><div class="amb-panel" style="padding:10px 14px; margin-bottom:14px;">${E(sl.reason)}${sl.blockers?.length ? `<div class="faint" style="font-size:12px; margin-top:6px;">عوائق: ${sl.blockers.map(E).join(' · ')}</div>` : ''}</div>` : ''}

    ${gp ? `
    <div class="section-title">العنق الحقيقي (دليل، مش تخمين)</div>
    <div class="amb-panel" style="padding:12px 14px; margin-bottom:10px;">
      <div style="font-weight:800; margin-bottom:4px;">${E(gp.primaryBottleneck?.label || gp.primaryBottleneck?.category || '—')} — <span class="faint" style="font-weight:600;">${E(gp.primaryBottleneck?.confidence || '')}</span></div>
      <div style="font-size:13px;">${E(gp.primaryBottleneck?.evidence || '')}</div>
    </div>
    ${gp.hypothesis ? `<div class="amb-panel" style="padding:10px 14px; margin-bottom:14px; border-color:var(--amb-purple); background:var(--amb-purple-bg);"><b>🧪 الفرضية (لسه مش دليل)</b><div style="font-size:13px; margin-top:4px;">${E(gp.hypothesis)}</div></div>` : ''}

    ${gp.controlledTestDesign ? `<div class="section-title">الاختبار المقترح التالي</div>
    <div class="amb-derived" style="margin-bottom:14px;">
      <div class="amb-derived-row"><span>المتغيّر</span><b>${E(gp.controlledTestDesign.variableChanged || '—')}</b></div>
      <div class="amb-derived-row"><span>الحالي ← المقترح</span><b>${E(gp.controlledTestDesign.control || '—')} ← ${E(gp.controlledTestDesign.variant || '—')}</b></div>
      <div class="amb-derived-row"><span>مقياس النجاح</span><b>${E(gp.controlledTestDesign.successMetric || '—')}</b></div>
      <div class="amb-derived-row"><span>العينة المطلوبة</span><b>${E(gp.controlledTestDesign.sampleRequirement || '—')}</b></div>
    </div>` : ''}

    ${gp.whatIsWorking?.length ? `<div class="section-title">✅ إيه اللي شغال</div><div class="amb-derived" style="margin-bottom:14px;">${gp.whatIsWorking.map((w) => `<div class="amb-derived-row"><span>${E(w.dimension)}</span><b>${E((w.key || '').slice(0, 40))}</b></div>`).join('')}</div>` : ''}
    ${gp.whatIsNotWorking?.length ? `<div class="section-title">❌ إيه اللي مش شغال</div><div class="amb-derived" style="margin-bottom:14px;">${gp.whatIsNotWorking.slice(0, 5).map((w) => `<div class="amb-derived-row"><span>${E(w.dimension)}</span><b style="font-weight:500; font-size:12px;">${E((w.key || '').slice(0, 50))}</b></div>`).join('')}</div>` : ''}
    ` : '<div class="amb-empty">تعذّر تجهيز خطة النمو لهذا المنتج حاليًا.</div>'}

    ${cq?.decisionNote ? `<div class="section-title">جودة الـCOD</div><div class="amb-panel" style="padding:10px 14px; margin-bottom:14px;">${E(cq.decisionNote)}</div>` : ''}

    ${inc?.incidents?.length ? `<div class="section-title">🚨 حوادث حالية</div><div class="amb-derived">${inc.incidents.map((i) => `<div class="amb-derived-row"><span class="badge ${sevCls[i.severity] || 'gray'}">${E(i.severity)}</span><b style="font-size:12px;">${E(i.title)}</b></div>`).join('')}</div>` : ''}
  </div>`;
}

function businessCvrCell(bcr) {
  if (bcr?.dataState === 'AVAILABLE') return fmtPct(bcr.value);
  return 'غير متاح'; // LPV or Easy Orders count missing — never a fabricated 0%
}

function dcTabOverview(pkg) {
  const m = pkg.diagnosis?.metrics || {};
  const bcr = pkg.businessConversionRate;
  // Meta Purchases and Easy Orders Product Orders are TWO SEPARATE, never-
  // conflated populations (no attribution key links one specific Meta
  // purchase to one specific Easy Orders order) — every label below says
  // its real source explicitly, never a bare "Purchases"/"Orders".
  const funnelSteps = [
    ['spend', 'الإنفاق (مصدر: Meta)', fmtEGP(m.totalSpend)], ['cpm', 'CPM (Meta)', fmtEGP(m.cpm)], ['ctr', 'CTR (Meta)', fmtPct(m.ctr)],
    ['cpc', 'CPC (Meta)', fmtEGP(m.cpc, 2)], ['purchases', 'Meta Purchases', fmtNum(m.metaPurchases)],
    ['cvr', 'Conversion (Purchase Results/LPV)', businessCvrCell(bcr)],
    ['cpa', 'CPA (Meta)', fmtEGP(m.avgCpa)], ['cod', 'Easy Orders Product Orders', fmtNum(m.codSample)], ['conf', 'معدل التأكيد (Easy Orders)', m.confirmationRate != null ? fmtPct(m.confirmationRate * 100) : '—'],
    ['del', 'معدل التسليم (Easy Orders)', m.deliveryRate != null ? fmtPct(m.deliveryRate * 100) : '—'], ['rev', 'الإيرادات', fmtEGP(m.revenue)], ['profit', 'الربح', m.netProfit != null ? fmtEGP(m.netProfit) : '—'],
  ];
  const bottleneck = pkg.diagnosis?.bottleneck;
  const pto = pkg.priceTestOpportunity;
  return `
    <div class="section-title" style="margin-top:0;">قمع الأداء الكامل</div>
    <div class="faint" style="font-size:11px; margin-bottom:8px;">النطاق الزمني لكل تبويبات هذا التحليل: <b>${E(pkg.window?.label || '')}</b> (${E(pkg.window?.from || '')} → ${E(pkg.window?.to || '')}) — نفس النطاق مستخدم في الجمهور/المحافظات والكرياتيفات، بدون أي اختلاف.</div>
    <div class="amb-funnel" style="margin-bottom:6px;">${funnelSteps.map(([, l, v]) => `<div class="f-step"><div class="fv">${v}</div><div class="fl">${E(l)}</div></div>`).join('')}</div>
    ${bcr?.dataState === 'AVAILABLE' ? `<div class="faint" style="font-size:11px; margin-bottom:18px;">Conversion = (${fmtNum(bcr.resultsNumerator)} عملية شراء × 100) ÷ ${fmtNum(bcr.lpvDenominator)} مشاهدة صفحة${bcr.note ? ` — ${E(bcr.note)}` : ''}</div>` : bcr ? `<div class="faint" style="font-size:11px; margin-bottom:18px;">Conversion Rate غير متاح: ${E(bcr.reason || 'LPV أو عمليات الشراء غير متاحة لهذه الفترة')}</div>` : ''}
    ${pto?.detected ? `<div class="amb-panel" style="padding:12px 14px; margin-bottom:14px; border-color:var(--amb-purple); background:var(--amb-purple-bg);">
      <div style="font-weight:800; margin-bottom:4px;">💰 فرصة اختبار سعر (PRICE_TEST_OPPORTUNITY)</div>
      <div style="font-size:13px;">${E(pto.evidence)}</div>
      <div class="faint" style="font-size:12px; margin-top:4px;">${E(pto.proposedChange)}</div>
    </div>` : ''}
    <div class="section-title">السبب الرئيسي والتشخيص</div>
    ${bottleneck ? `<div class="amb-panel" style="padding:12px 14px; margin-bottom:14px;">
      <div style="font-weight:800; margin-bottom:4px;">${E(bottleneck.category || '')} — <span class="faint" style="font-weight:600;">${E(bottleneck.confidence || '')}</span></div>
      <div style="font-size:13px;">${E(bottleneck.evidence || bottleneck.bottleneck || '')}</div>
    </div>` : '<div class="amb-empty">مفيش مشكلة واضحة مكتشفة حاليًا.</div>'}
    ${(pkg.diagnosis?.allSignals || []).length > 1 ? `<div class="amb-derived">${pkg.diagnosis.allSignals.map((s) => `<div class="amb-diag-row"><span>${E(s.category)}</span><span class="faint">${E(s.severity)}</span></div>`).join('')}</div>` : ''}
    ${pkg.changeReasons?.length ? `<div class="section-title">القرار تغيّر بسبب</div><div class="amb-derived">${pkg.changeReasons.map((r) => `<div class="amb-derived-row"><span>${E(r)}</span></div>`).join('')}</div>` : ''}
  `;
}

const SIGNAL_BADGE = { NO_SIGNAL: 'gray', OBSERVED: 'gray', EARLY_SIGNAL: 'yellow', EXPOSED_NO_CONVERSION: 'gray' };
function signalBadgeHtml(signalStrength) {
  if (!signalStrength) return ''; // null = real evidence-gated classification already carries the strongest signal, no redundant badge
  return `<span class="badge ${SIGNAL_BADGE[signalStrength] || 'gray'}" style="font-size:10px;">${E(signalStrength)}</span>`;
}
/** OBSERVATION vs WINNER CLASSIFICATION — mandatory, explicit split. Never erases a real observed value behind "غير كافي". */
function topObservedHtml(topObserved, dimLabel, unitLabel) {
  if (!topObserved) return '';
  return `<div class="amb-panel" style="padding:10px 14px; margin-bottom:10px; background:var(--amb-surface-2);">
    <div style="font-size:12.5px;"><b>${E(dimLabel)} حاليًا:</b> ${E(topObserved.segment || topObserved.label)}</div>
    <div class="faint" style="font-size:11.5px; margin-top:2px;">${unitLabel}: ${fmtNum(topObserved.count ?? topObserved.purchases)} ${signalBadgeHtml(topObserved.signalStrength)} · Winner status: ${topObserved.winnerStatus === 'PROVEN_WINNER' ? 'PROVEN_WINNER ✅' : 'NOT_PROVEN_YET'}</div>
  </div>`;
}

function dcTabAudience(pkg) {
  const seg = pkg.segmentIntel || {};
  const govRows = seg.governorates?.table || [];
  const clsColor = { PROVEN_WINNER: 'green', PROMISING: 'blue', INSUFFICIENT_DATA: 'gray', PROVEN_WEAK: 'red' };
  const bestLine = (dim, dimLabel) => {
    const best = seg[dim]?.best;
    if (!best) return '';
    return `<div class="amb-winner-card"><div class="amb-winner-trophy">🏆</div><div class="amb-winner-body"><div class="amb-winner-name">${E(dimLabel)}: ${E(best.segment)}</div><div class="amb-winner-meta">${E(best.evidence || '')}</div></div></div>`;
  };
  return `
    <div class="section-title" style="margin-top:0;">أفضل جمهور مثبت (Winner)</div>
    ${bestLine('gender', 'أفضل نوع')}${bestLine('age', 'أفضل عمر')}
    ${!seg.gender?.best && !seg.age?.best ? '<div class="amb-empty">لا يوجد Winner مؤكد حتى الآن.</div>' : ''}
    <div class="section-title">الملاحظ حاليًا (Observation)</div>
    ${topObservedHtml(seg.gender?.topObserved, 'أعلى نوع', 'Purchases')}
    ${topObservedHtml(seg.age?.topObserved, 'أعلى عمر', 'Purchases')}
    ${topObservedHtml(seg.governorates?.topObserved, 'أعلى محافظة', 'Orders')}
    <div class="section-title">جدول المحافظات — كل الأرقام الملاحظة، مش بس اللي أثبتت</div>
    ${govRows.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>المحافظة</th><th>Orders</th><th>الإشارة</th><th>Winner Classification</th></tr></thead>
      <tbody>${govRows.map((r) => `<tr><td>${E(r.segment)}</td><td>${fmtNum(r.orders)}</td><td>${signalBadgeHtml(r.signalStrength) || '—'}</td><td><span class="badge ${clsColor[r.classification] || 'gray'}">${E(r.classification)}</span></td></tr>`).join('')}</tbody></table></div>`
      : '<div class="amb-empty">مفيش أوردرات لسه لهذا المنتج.</div>'}
    <div class="section-title">جدول العمر</div>
    ${(seg.age?.table || []).length ? `<div class="table-wrap"><table class="data"><thead><tr><th>العمر</th><th>الإنفاق</th><th>Purchases</th><th>الإشارة</th><th>Winner Classification</th></tr></thead>
      <tbody>${seg.age.table.map((r) => `<tr><td>${E(r.segment)}</td><td>${fmtEGP(r.spend)}</td><td>${fmtNum(r.purchases)}</td><td>${signalBadgeHtml(r.signalStrength) || '—'}</td><td><span class="badge ${clsColor[r.classification] || 'gray'}">${E(r.classification)}</span></td></tr>`).join('')}</tbody></table></div>` : ''}
    <div class="section-title">جدول النوع</div>
    ${(seg.gender?.table || []).length ? `<div class="table-wrap"><table class="data"><thead><tr><th>النوع</th><th>الإنفاق</th><th>Purchases</th><th>الإشارة</th><th>Winner Classification</th></tr></thead>
      <tbody>${seg.gender.table.map((r) => `<tr><td>${E(r.segment)}</td><td>${fmtEGP(r.spend)}</td><td>${fmtNum(r.purchases)}</td><td>${signalBadgeHtml(r.signalStrength) || '—'}</td><td><span class="badge ${clsColor[r.classification] || 'gray'}">${E(r.classification)}</span></td></tr>`).join('')}</tbody></table></div>` : ''}
  `;
}

const CREATIVE_CLS_COLOR = { WINNER: 'green', GOOD: 'blue', TESTING: 'gray', WEAK: 'red', FATIGUED: 'yellow', INSUFFICIENT_DATA: 'gray' };
function dcTabCreatives(pkg) {
  const ci = pkg.creativeIntel || {};
  const dims = [['creative', 'أفضل كرياتيف'], ['hooks', 'أفضل Hook'], ['angles', 'أفضل زاوية بيع'], ['primaryTexts', 'أفضل بوست'], ['headlines', 'أفضل عنوان']];
  const cards = dims.map(([key, label]) => {
    const best = ci[key]?.best;
    if (!best) return `<div class="amb-panel" style="padding:12px;"><div class="section-title" style="margin:0 0 6px;font-size:13px;">${E(label)}</div><div class="faint" style="font-size:12px;">${E(ci[key]?.bestNote || 'لا يوجد فائز مؤكد حتى الآن')}</div></div>`;
    return `<div class="amb-panel" style="padding:12px;">
      <div class="section-title" style="margin:0 0 6px;font-size:13px;">${E(label)}</div>
      <div style="font-weight:700; font-size:13px; margin-bottom:6px;">${E(String(best.label || '').slice(0, 60))}</div>
      <div class="faint" style="font-size:11.5px;">${E(best.evidence || '')}</div>
    </div>`;
  }).join('');

  const leaderboards = dims.map(([key, label]) => {
    const table = ci[key]?.table || [];
    if (!table.length) return '';
    const rows = [...table].sort((a, b) => (b.purchases || 0) - (a.purchases || 0));
    return `<div class="section-title" style="font-size:13px;">${E(label)} — كل الملاحظ (Observation)</div>
      ${ci[key]?.topObserved ? `<div class="faint" style="font-size:11.5px; margin-bottom:6px;">أعلى ${E(label)} حاليًا: ${E(String(ci[key].topObserved.label || '').slice(0, 50))} — ${fmtNum(ci[key].topObserved.purchases)} شراء ${signalBadgeHtml(ci[key].topObserved.signalStrength)} · Winner status: ${ci[key].topObserved.winnerStatus === 'PROVEN_WINNER' ? 'PROVEN_WINNER ✅' : 'NOT_PROVEN_YET'}</div>` : ''}
      <div class="table-wrap" style="margin-bottom:16px;"><table class="data"><thead><tr><th>${E(label)}</th><th>الإنفاق</th><th>Purchases</th><th>الإشارة</th><th>Winner Classification</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><td>${E(String(r.label || '').slice(0, 40))}</td><td>${fmtEGP(r.spend)}</td><td>${fmtNum(r.purchases)}</td><td>${signalBadgeHtml(r.signalStrength) || '—'}</td><td><span class="badge ${CREATIVE_CLS_COLOR[r.classification] || 'gray'}">${E(r.classification)}</span></td></tr>`).join('')}</tbody></table></div>`;
  }).join('');

  return `<div class="section-title" style="margin-top:0;">🏆 العناصر الفائزة (Winner)</div><div class="amb-field-grid">${cards}</div>${leaderboards}`;
}

// ---- 🚀 أكشن بلان tab ----
const STACK_STATUS_BADGE = { PROVEN: 'green', PROMISING: 'blue', EARLY_SIGNAL: 'yellow', NOT_PROVEN: 'gray' };
const STACK_STATUS_AR = { PROVEN: 'AI recommended ✅', PROMISING: 'AI recommended', EARLY_SIGNAL: 'إشارة مبكرة', NOT_PROVEN: 'Broad — الأدلة غير كافية' };

/** One Winning Stack / Campaign Preview field — a null field NEVER becomes a guess, it stays honestly "Broad". */
function stackFieldHtml(field, label) {
  if (!field) {
    return `<div class="amb-panel" style="padding:10px 12px;"><div style="font-size:12px; font-weight:700;">${E(label)}</div><div class="faint" style="font-size:12px; margin-top:2px;">Broad — لا يوجد دليل كافٍ بعد</div></div>`;
  }
  return `<div class="amb-panel" style="padding:10px 12px;">
    <div style="display:flex; justify-content:space-between; gap:6px; align-items:center;">
      <div style="font-size:12px; font-weight:700;">${E(label)}</div>
      <span class="badge ${STACK_STATUS_BADGE[field.status] || 'gray'}" style="font-size:10px;">${E(STACK_STATUS_AR[field.status] || field.status)}</span>
    </div>
    <div style="font-size:13px; font-weight:600; margin-top:4px;">${E(String(field.value || '').slice(0, 60))}</div>
    ${field.evidence ? `<div class="faint" style="font-size:11px; margin-top:2px;">${E(field.evidence)}</div>` : ''}
    <div class="faint" style="font-size:10px; margin-top:2px;">مصدر الاختيار: ${E(field.source || '—')}${field.sampleSize != null ? ` · عينة: ${fmtNum(field.sampleSize)}` : ''}</div>
  </div>`;
}

/**
 * A targeting-relevant field (gender/age/governorate) with the optional
 * "استخدام الإشارة المبكرة في اختبار منفصل" control. Three real states:
 * AI recommended (a real PROVEN/PROMISING pick — toggle irrelevant, never
 * shown), Broad (nothing proven, toggle OFFERED if a real early signal
 * exists), or "معدّل يدويًا" (the human explicitly opted the early signal
 * INTO this test's targeting — never silently promoted, always visibly
 * tagged as a deliberate test choice, never a proven winner).
 */
function targetingFieldWithToggleHtml(targetingField, observationField, label, inputKey) {
  if (targetingField) return stackFieldHtml(targetingField, label);
  const overridden = !!dcState.actionPlanInputs?.[inputKey];
  const hasEarlySignal = observationField && observationField.status !== 'NO_DATA';
  if (overridden && hasEarlySignal) {
    return `<div class="amb-panel" style="padding:10px 12px;">
      <div style="display:flex; justify-content:space-between; gap:6px; align-items:center;">
        <div style="font-size:12px; font-weight:700;">${E(label)}</div>
        <span class="badge yellow" style="font-size:10px;">معدّل يدويًا</span>
      </div>
      <div style="font-size:13px; font-weight:600; margin-top:4px;">${E(String(observationField.value || '').slice(0, 60))}</div>
      <div class="faint" style="font-size:10.5px; margin-top:2px; color:var(--amb-amber);">إشارة مبكرة (${E(LADDER_LABEL_AR[observationField.status] || observationField.status)}) — هذا اختبار، مش قرار Scale.</div>
      <label class="amb-check-row" style="margin-top:6px; font-size:11px;"><input type="checkbox" data-early-signal="${inputKey}" checked /><span class="rr-main">استخدام الإشارة المبكرة في اختبار منفصل</span></label>
    </div>`;
  }
  return `<div class="amb-panel" style="padding:10px 12px;">
    <div style="display:flex; justify-content:space-between; gap:6px; align-items:center;">
      <div style="font-size:12px; font-weight:700;">${E(label)}</div>
      <span class="badge gray" style="font-size:10px;">Broad — الأدلة غير كافية</span>
    </div>
    ${hasEarlySignal ? `
      <div class="faint" style="font-size:11px; margin-top:4px;">الأعلى حاليًا: <b>${E(String(observationField.value || '').slice(0, 40))}</b> (${E(LADDER_LABEL_AR[observationField.status] || observationField.status)})</div>
      <label class="amb-check-row" style="margin-top:6px; font-size:11px;"><input type="checkbox" data-early-signal="${inputKey}" /><span class="rr-main">استخدام الإشارة المبكرة في اختبار منفصل</span></label>
    ` : '<div class="faint" style="font-size:11px; margin-top:4px;">لا توجد بيانات كافية بعد</div>'}
  </div>`;
}

// Step 3 — CURRENT LEADER / EARLY SIGNAL vs PROVEN WINNER. Every Winning
// Stack card now shows BOTH: "الأعلى حاليًا" (the real current leader, from
// the SAME topObserved data the Audience/Creative tabs already show —
// progressive NO_DATA→OBSERVED→EARLY_SIGNAL→PROMISING→PROVEN_WINNER ladder,
// never itself used for targeting) and "🎯 في الحملة" (what will ACTUALLY be
// built into the campaign — unchanged, still only ever a real PROVEN/
// PROMISING pick, else honestly "Broad"). The two must never be visually
// merged — that is exactly the confusion this step exists to prevent.
const LADDER_BADGE_COLOR = { NO_DATA: 'gray', OBSERVED: 'gray', EARLY_SIGNAL: 'yellow', PROMISING: 'blue', PROVEN_WINNER: 'green', PROVEN_NEGATIVE: 'red' };
const LADDER_LABEL_AR = { NO_DATA: 'لا توجد بيانات', OBSERVED: 'تم رصده', EARLY_SIGNAL: 'إشارة مبكرة', PROMISING: 'واعد', PROVEN_WINNER: 'فائز مثبت', PROVEN_NEGATIVE: 'ضعف مؤكد' };
const TARGETING_BADGE = { PROVEN: 'green', PROMISING: 'blue', NOT_PROVEN: 'gray' };
const TARGETING_LABEL = { PROVEN: 'AI recommended ✅', PROMISING: 'AI recommended', NOT_PROVEN: 'Broad — الأدلة غير كافية' };
const CAMPAIGN_TYPE_LABEL_AR = { NEW_SCALING_CAMPAIGN: 'Scaling Campaign', AUDIENCE_TEST: 'اختبار جمهور', GEO_TEST: 'اختبار محافظات', CREATIVE_TEST: 'اختبار كرياتيف' };

/** One Winning Stack card — always shows the real current leader (however early) AND, separately, what will actually be used for campaign targeting. An Early Signal is NEVER promoted into the targeting line. */
function dualStackFieldHtml(field, label) {
  const obs = field?.observation;
  const targeting = field?.targeting;
  const hasObservation = obs && obs.status !== 'NO_DATA';
  return `<div class="amb-panel" style="padding:10px 12px;">
    <div style="font-size:12px; font-weight:700; margin-bottom:6px;">${E(label)}</div>
    ${hasObservation ? `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
        <span class="faint" style="font-size:10.5px;">الأعلى حاليًا</span>
        <span class="badge ${LADDER_BADGE_COLOR[obs.status] || 'gray'}" style="font-size:10px;">${E(LADDER_LABEL_AR[obs.status] || obs.status)}</span>
      </div>
      <div style="font-size:13px; font-weight:600; margin-top:2px;">${E(String(obs.value || '').slice(0, 60))}</div>
      <div class="faint" style="font-size:11px; margin-top:2px;">${obs.count != null ? `${fmtNum(obs.count)} ${E(obs.countLabel || '')}` : ''}${obs.spend != null ? ` · ${fmtEGP(obs.spend)}` : ''}</div>
    ` : `<div class="faint" style="font-size:12px;">لا توجد بيانات بعد</div>`}
    <div style="margin-top:8px; padding-top:8px; border-top:1px dashed var(--amb-border); display:flex; justify-content:space-between; align-items:center; gap:6px;">
      <span class="faint" style="font-size:10.5px;">🎯 في الحملة</span>
      <span class="badge ${targeting ? (TARGETING_BADGE[targeting.status] || 'gray') : 'gray'}" style="font-size:10px;">${targeting ? E(TARGETING_LABEL[targeting.status] || targeting.status) : 'Broad'}</span>
    </div>
    ${targeting && targeting.status !== 'NOT_PROVEN'
      ? `<div class="faint" style="font-size:11px; margin-top:2px;">${E(String(targeting.value || '').slice(0, 50))} — ${E(targeting.evidence || '')}</div>`
      : (hasObservation ? `<div class="faint" style="font-size:10.5px; margin-top:2px; color:var(--amb-amber);">لسه مش مثبت بعد — الحملة هتستخدم Broad</div>` : '')}
  </div>`;
}

/** "الأعلى حاليًا" — every dimension with a REAL current observation, however early. */
function currentLeadersHtml(fp) {
  if (!fp) return '';
  return `<div class="amb-panel" style="padding:12px 14px; margin-bottom:14px;">
    ${fp.lines.length ? fp.lines.map((l) => `<div style="font-size:12.5px; margin-bottom:4px;">${l.icon} ${E(l.label)}: <b>${E(String(l.value || '').slice(0, 40))}</b> — ${E(l.statusAr || l.status)}</div>`).join('') : '<div class="faint" style="font-size:12px;">لا توجد إشارات ملحوظة كافية حتى الآن.</div>'}
  </div>`;
}

/** "ما الناقص" — جاهز للـScale؟ ولو لأ، إيه اللي ناقص بالظبط. */
function missingEvidenceHtml(fp) {
  if (!fp) return '';
  return `<div class="amb-panel" style="padding:12px 14px; margin-bottom:14px;">
    <div style="font-weight:700; font-size:13px;">جاهز للـScale: ${fp.scaleReady ? '✅ نعم' : '❌ لا'}</div>
    ${!fp.scaleReady && fp.reason ? `<div class="faint" style="font-size:12.5px; margin-top:4px;">${E(fp.reason)}</div>` : ''}
  </div>`;
}

const READINESS_COLOR = { 'جاهزة للمراجعة': 'green', 'جاهزة مع بعض الافتراضات': 'blue', 'تحتاج بيانات أكثر': 'yellow', 'محظورة بسبب جودة البيانات': 'red' };
function readinessHtml(readiness) {
  return `<div class="section-title">📊 جاهزية الحملة</div>
  <div class="amb-panel" style="padding:12px 14px; margin-bottom:14px;">
    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
      <div style="font-weight:800; font-size:14px;">${fmtNum(readiness.score)}/100</div>
      <span class="badge ${READINESS_COLOR[readiness.status] || 'gray'}">${E(readiness.status)}</span>
    </div>
    <div style="margin-top:8px; display:grid; gap:4px;">
      ${readiness.components.map((c) => `<div style="display:flex; justify-content:space-between; font-size:11.5px;"><span class="faint">${E(c.label)}</span><span>${c.points}/${c.max}</span></div>`).join('')}
    </div>
  </div>`;
}

function campaignPreviewHtml(cp) {
  if (!cp) return '';
  return `<div class="section-title">🚀 الحملة المقترحة</div>
  <div class="amb-panel" style="padding:14px; margin-bottom:14px;">
    <div style="display:flex; gap:12px; align-items:center; margin-bottom:10px;">
      ${cp.image ? `<img src="${E(cp.image)}" style="width:48px;height:48px;border-radius:8px;object-fit:cover;" alt="" />` : ''}
      <div><div style="font-weight:800;">${E(cp.productName)}</div><div class="faint" style="font-size:11px;">Objective: ${E(cp.objective)} · Conversion Event: ${E(cp.conversionEvent)}</div></div>
    </div>
    <div class="amb-field-grid">
      ${stackFieldHtml(cp.audience?.gender, 'النوع')}
      ${stackFieldHtml(cp.audience?.age, 'العمر')}
      ${stackFieldHtml(cp.governorate, 'المحافظة')}
      ${stackFieldHtml(cp.placements, 'المواضع')}
      ${stackFieldHtml(cp.creative, 'الكرياتيف')}
      ${stackFieldHtml(cp.hook, 'Hook')}
      ${stackFieldHtml(cp.angle, 'زاوية البيع')}
      ${stackFieldHtml(cp.primaryText, 'البوست (Primary Text)')}
      ${stackFieldHtml(cp.headline, 'العنوان (Headline)')}
    </div>
    <div class="amb-derived" style="margin-top:10px;">
      <div class="amb-derived-row"><span>Pixel</span><b>${cp.pixel ? E(cp.pixel.name || cp.pixel.id) : 'غير محدد بعد — يُختار عند فتح رفع الكامبين'}</b></div>
      <div class="amb-derived-row"><span>صفحة فيسبوك</span><b>${cp.page ? E(cp.page.name || cp.page.id) : 'غير محدد بعد'}</b></div>
      <div class="amb-derived-row"><span>إنستجرام</span><b>${cp.instagram ? E('@' + (cp.instagram.username || cp.instagram.id)) : 'غير محدد بعد'}</b></div>
    </div>
  </div>`;
}

/**
 * The REAL, compact, editable campaign builder — every field readable in
 * seconds: Product/Objective/Audience/Geo/Placements/Creative/Hook/Angle/
 * Post/Headline/Pixel/Page/Instagram, each tagged AI recommended / Broad /
 * معدّل يدويًا. Gender/Age/Geo carry the optional "استخدام الإشارة المبكرة"
 * control (targetingFieldWithToggleHtml) — every other field stays a
 * read-only reference (Launch Builder has no "reuse an old creative" picker
 * to actually select INTO, so a fake selectable list here would misrepresent
 * a capability that doesn't exist).
 */
function campaignBuilderHtml(ap) {
  const cp = ap.campaignPreview;
  const stack = ap.winningStack;
  return `<div class="amb-panel" style="padding:14px; margin-bottom:12px;">
    <div style="display:flex; gap:12px; align-items:center; margin-bottom:12px;">
      ${cp.image ? `<img src="${E(cp.image)}" style="width:52px;height:52px;border-radius:8px;object-fit:cover;" alt="" />` : ''}
      <div><div style="font-weight:800; font-size:14px;">${E(cp.productName)}</div><div class="faint" style="font-size:11.5px;">${E(CAMPAIGN_TYPE_LABEL_AR[ap.primaryAction.type] || '')} · Objective: ${E(cp.objective)} · Conversion: ${E(cp.conversionEvent)}</div></div>
    </div>
    <div class="amb-field-grid">
      ${targetingFieldWithToggleHtml(cp.audience?.gender, stack.gender?.observation, 'النوع', 'useEarlySignalGender')}
      ${targetingFieldWithToggleHtml(cp.audience?.age, stack.age?.observation, 'العمر', 'useEarlySignalAge')}
      ${targetingFieldWithToggleHtml(cp.governorate, stack.governorate?.observation, 'المحافظة', 'useEarlySignalGeo')}
      ${stackFieldHtml(cp.placements, 'المواضع')}
      ${stackFieldHtml(cp.creative, 'الكرياتيف')}
      ${stackFieldHtml(cp.hook, 'Hook')}
      ${stackFieldHtml(cp.angle, 'زاوية البيع')}
      ${stackFieldHtml(cp.primaryText, 'البوست')}
      ${stackFieldHtml(cp.headline, 'العنوان')}
    </div>
    <div class="amb-derived" style="margin-top:10px;">
      <div class="amb-derived-row"><span>Pixel</span><b>${cp.pixel ? E(cp.pixel.name || cp.pixel.id) : 'غير محدد بعد — يُختار عند فتح رفع الكامبين'}</b></div>
      <div class="amb-derived-row"><span>صفحة فيسبوك</span><b>${cp.page ? E(cp.page.name || cp.page.id) : 'غير محدد بعد'}</b></div>
      <div class="amb-derived-row"><span>إنستجرام</span><b>${cp.instagram ? E('@' + (cp.instagram.username || cp.instagram.id)) : 'غير محدد بعد'}</b></div>
    </div>
  </div>`;
}

/**
 * "🚀 الإجراء المقترح" — MANDATORY, ALWAYS rendered directly below Campaign
 * Readiness, regardless of decision type. A campaign-producing decision gets
 * the full editable builder + budget/date/time; PAUSE_CANDIDATE gets the
 * real pause target list; KEEP_TESTING/WAIT_FOR_DATA gets the honest missing
 * evidence + next-evaluation timing — NEVER a fabricated campaign.
 */
function preparedActionHtml(ap) {
  let body;
  if (ap.campaignPreview) {
    body = `${campaignBuilderHtml(ap)}${needsCreativeFactoryHtml(ap)}${!ap.isViewOnly ? budgetDateInputsHtml() : ''}`;
  } else if (ap.pausePreview) {
    body = pausePreviewHtml(ap.pausePreview);
  } else {
    body = `${missingEvidenceHtml(ap.formingPlan)}${nextEvaluationHtml(ap)}`;
  }
  return `<div class="section-title" style="margin-top:0;">🚀 الإجراء المقترح</div>${body}`;
}

/** "الفائزون المثبتون" — ONLY dimensions that actually cleared PROVEN/PROMISING (never observation-only signals). */
function provenWinnersHtml(provenWinners) {
  if (!provenWinners?.length) return `<div class="amb-empty" style="margin-bottom:14px;">لا يوجد فائز مثبت حتى الآن — كل الاستهداف الفعلي هيفضل Broad لحد ما تكتمل الأدلة.</div>`;
  const DIM_LABEL_AR = { gender: 'النوع', age: 'العمر', governorate: 'المحافظة', creative: 'الكرياتيف', hook: 'Hook', angle: 'زاوية البيع', primaryText: 'البوست', headline: 'العنوان' };
  return `<div style="display:flex; flex-wrap:wrap; gap:8px; margin-bottom:14px;">${provenWinners.map((w) => `
    <span class="badge ${w.status === 'PROVEN' ? 'green' : 'blue'}" style="font-size:11.5px; padding:6px 10px;">${E(DIM_LABEL_AR[w.dim] || w.dim)}: ${E(String(w.value || '').slice(0, 30))} — ${w.status === 'PROVEN' ? 'PROVEN ✅' : 'PROMISING'}</span>
  `).join('')}</div>`;
}

function pausePreviewHtml(pp) {
  if (!pp) return '';
  return `<div class="amb-panel" style="padding:12px 14px; margin-bottom:14px; border-color:var(--amb-red);">
    <div style="font-weight:800;">⏸️ سيتم إيقاف ${fmtNum(pp.campaignCount)} حملة Meta حقيقية مرتبطة بهذا المنتج</div>
    ${pp.campaignIds?.length ? `<div class="faint" style="font-size:11px; margin-top:4px;">${pp.campaignIds.map(E).join(' · ')}</div>` : '<div class="faint" style="font-size:11px; margin-top:4px;">لا توجد حملات حقيقية قابلة للإيقاف — القرار غير قابل للتنفيذ فعليًا.</div>'}
  </div>`;
}

function needsCreativeFactoryHtml(ap) {
  if (!ap.needsCreativeFactory) return '';
  return `<div class="amb-panel" style="padding:10px 14px; margin-bottom:14px; border-color:var(--amb-purple); background:var(--amb-purple-bg);">
    <b>🎨 محتاج كرياتيف جديد بالكامل؟</b> استخدم <b>مصنع الكرياتيف الذكي</b> بشكل صريح لتوليد كرياتيف جديد (توليد بالـ AI مدفوع) — الأكشن بلان هنا لا يشغّل أي توليد مدفوع تلقائيًا أبدًا.
  </div>`;
}

function nextEvaluationHtml(ap) {
  if (!ap.nextEvaluation) return '';
  return `<div class="amb-panel" style="padding:10px 14px; margin-bottom:14px; background:var(--amb-surface-2);">
    <div style="font-size:12.5px;">⏳ ${E(ap.nextEvaluation)}</div>
  </div>`;
}

function budgetDateInputsHtml() {
  const inp = dcState.actionPlanInputs || {};
  return `<div class="section-title">💰 الميزانية و📅 تاريخ التشغيل</div>
  <div class="amb-field-grid" style="margin-bottom:14px;">
    <div class="field"><label>الميزانية اليومية (ج.م)</label><input class="amb-input" type="number" min="1" id="ambApBudget" value="${E(inp.budget || '')}" placeholder="مثال: 700" /></div>
    <div class="field"><label>تاريخ التشغيل</label><input class="amb-input" type="date" id="ambApStartDate" value="${E(inp.startDate || '')}" /></div>
    <div class="field"><label>وقت التشغيل</label><input class="amb-input" type="time" id="ambApStartTime" value="${E(inp.startTime || '')}" /></div>
  </div>`;
}

/** "القرار الحالي" — top of the tab, the ONE decision + why. */
function currentDecisionHtml(ap) {
  return `<div class="amb-panel" style="padding:12px 14px; margin-bottom:14px;">
    <div style="font-weight:800; font-size:14px;">🎯 ${E(ap.primaryAction.label)}</div>
    <div style="font-size:12.5px; margin-top:4px;">${E(ap.primaryAction.reason || '')}</div>
  </div>`;
}

/** Secondary, real, already-persisted Budget Bump/Rollback opportunities for this product's own ad sets — approved through the EXISTING generic recommendations pipeline, never a new execution path. */
function secondaryActionsHtml(secondaryActions) {
  if (!secondaryActions?.length) return '';
  return `<div class="section-title" style="font-size:13px;">📈 إجراءات ثانوية</div>${secondaryActions.map((s) => `
    <div class="amb-panel" style="padding:8px 10px; margin-bottom:8px; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
      <div><div style="font-size:12px; font-weight:700;">${E(s.label)}</div><div class="faint" style="font-size:11px;">${E(s.evidence || '')} — ${fmtEGP(s.currentBudget)} ← ${fmtEGP(s.proposedBudget)}</div></div>
      <button class="amb-btn ghost sm" data-ap-bump="${s.recommendationId}">${E(s.ctaLabel || 'تجهيز')}</button>
    </div>`).join('')}`;
}

/**
 * The primary CTA — MUST always render something for a canPrepare decision,
 * never silently disappear. Enabled only for the real OPERATIONAL Action
 * Plan (canApprove:true). A historical/custom VIEW_ONLY window, or any
 * other non-PENDING state, gets a clearly DISABLED button explaining why —
 * never just hidden.
 */
function primaryCtaHtml(ap) {
  if (!ap.primaryAction.canPrepare) return '';
  if (ap.canApprove) {
    return `<button class="amb-btn primary" id="ambApApprove" style="width:100%; font-size:15px; font-weight:800; padding:14px; margin-bottom:12px;">${E(ap.primaryAction.label)}</button>`;
  }
  if (ap.isViewOnly) {
    return `<button class="amb-btn primary" disabled style="width:100%; font-size:15px; font-weight:800; padding:14px; margin-bottom:6px; opacity:0.5; cursor:not-allowed;">${E(ap.primaryAction.label)}</button>
      <div class="faint" style="font-size:12.5px; margin-bottom:8px; text-align:center;">👁️ هذه فترة عرض فقط — اضغط "العودة للفترة التشغيلية" لتجهيز الاختبار</div>
      <button class="amb-btn ghost" id="ambApBackToOperational" style="width:100%; margin-bottom:12px;">↩️ العودة للفترة التشغيلية</button>`;
  }
  return `<button class="amb-btn primary" disabled title="القرار الحالي مش في حالة تسمح بالتجهيز الآن" style="width:100%; font-size:15px; font-weight:800; padding:14px; margin-bottom:6px; opacity:0.5; cursor:not-allowed;">${E(ap.primaryAction.label)}</button>
    <div class="faint" style="font-size:12px; margin-bottom:12px; text-align:center;">⚠️ القرار الحالي مش في حالة تسمح بالتجهيز الآن</div>`;
}

/**
 * Fast-scan layout, top to bottom (per the mandatory redesign):
 * القرار الحالي → الأعلى حاليًا → الفائزون المثبتون → ما سيتم استخدامه فعلًا
 * → ما الناقص → الحملة/الإجراء المقترح → الميزانية+التاريخ+الوقت → أزرار.
 * Verbose per-dimension evidence (the full observation+targeting dual cards)
 * moves into an expandable <details> so the top of the tab stays scannable
 * in seconds: مين متصدر؟ / مين ثبت؟ / هيتحط إيه فعلاً؟ / إيه الناقص؟
 */
function dcTabActionPlan(pkg) {
  const ap = pkg.actionPlan;
  if (!ap) return '<div class="amb-empty">تعذّر تجهيز أكشن بلان لهذا المنتج حاليًا.</div>';
  const stack = ap.winningStack;
  const viewBanner = ap.isViewOnly ? `<div class="amb-panel" style="padding:10px 14px; margin-bottom:12px; border-color:var(--amb-amber); background:var(--amb-amber-bg);">
    <b>👁️ معاينة أكشن بلان لهذه الفترة (VIEW ONLY)</b> — معاينة لفترة العرض المختارة فقط، ولن تُحفظ أو تُغيّر خطة المنتج التشغيلية الحالية.
  </div>` : '';
  return `
    ${viewBanner}
    <div class="section-title" style="margin-top:0;">🎯 القرار الحالي</div>
    ${currentDecisionHtml(ap)}
    <div class="section-title">🔎 الأعلى حاليًا</div>
    ${currentLeadersHtml(ap.formingPlan)}
    <div class="section-title">🏆 الفائزون المثبتون</div>
    ${provenWinnersHtml(ap.provenWinners)}
    ${readinessHtml(ap.readiness)}
    ${preparedActionHtml(ap)}
    ${secondaryActionsHtml(ap.secondaryActions)}
    ${primaryCtaHtml(ap)}
    <details style="margin-bottom:14px;">
      <summary style="cursor:pointer; font-size:12.5px; font-weight:700; color:var(--amb-text-dim);">📂 التفاصيل الكاملة لكل بُعد (الأعلى حاليًا مقابل ما سيُستخدم فعليًا)</summary>
      <div class="amb-field-grid" style="margin-top:10px;">
        ${dualStackFieldHtml(stack.gender, 'النوع')}
        ${dualStackFieldHtml(stack.age, 'العمر')}
        ${dualStackFieldHtml(stack.governorate, 'المحافظة')}
        ${dualStackFieldHtml(stack.placements, 'المواضع')}
        ${dualStackFieldHtml(stack.creative, 'الكرياتيف')}
        ${dualStackFieldHtml(stack.hook, 'Hook')}
        ${dualStackFieldHtml(stack.angle, 'زاوية البيع')}
        ${dualStackFieldHtml(stack.primaryText, 'البوست')}
        ${dualStackFieldHtml(stack.headline, 'العنوان')}
      </div>
    </details>
    <div class="faint" style="font-size:11.5px; margin-bottom:12px;">مقياس النجاح: ${E(ap.successMetric || '—')} · فترة التقييم: ${ap.evaluationWindowDays} أيام · مبني على: ${E(ap.windowLabel || '—')}</div>
    <div style="display:flex; gap:8px; flex-wrap:wrap;">
      <button class="amb-btn ghost sm" id="ambApViewEvidence">📊 عرض الأدلة</button>
      ${!ap.isViewOnly ? `<button class="amb-btn ghost sm" id="ambApEdit">✏️ تعديل</button>` : ''}
      ${!ap.isViewOnly ? `<button class="amb-btn ghost sm" id="ambApSaveDraft">💾 حفظ كمسودة</button>` : ''}
      ${!ap.isViewOnly ? `<button class="amb-btn ghost sm" id="ambApReject">❌ رفض</button>` : ''}
    </div>
  `;
}

function dcWireActionPlanTab(el, panel, pkg) {
  const ap = pkg.actionPlan;
  if (!ap) return;
  const recId = pkg.recommendationId;

  const backBtn = $('ambApBackToOperational');
  if (backBtn) backBtn.onclick = () => dcChangeWindow(panel, pkg.productId, null);

  const budgetEl = $('ambApBudget'), dateEl = $('ambApStartDate'), timeEl = $('ambApStartTime');
  const syncInputs = () => { dcState.actionPlanInputs = { budget: budgetEl?.value, startDate: dateEl?.value, startTime: timeEl?.value }; };
  if (budgetEl) budgetEl.onchange = syncInputs;
  if (dateEl) dateEl.onchange = syncInputs;
  if (timeEl) timeEl.onchange = syncInputs;

  const viewBtn = $('ambApViewEvidence');
  if (viewBtn) viewBtn.onclick = () => dcViewEvidence(pkg);
  const editBtn = $('ambApEdit');
  if (editBtn) editBtn.onclick = async () => {
    const val = prompt('عدّل الخطة المقترحة:', pkg.proposedChange || '');
    if (val === null) return;
    try { await api.patch(`/api/ai-media-buyer/decision-center/${recId}`, { proposedChange: val }); UI.toast('✅ اتعدّلت الخطة'); dcReanalyzeSoft(panel); }
    catch (err) { UI.toast(err.message, 'error'); }
  };
  const draftBtn = $('ambApSaveDraft');
  if (draftBtn) draftBtn.onclick = () => UI.toast('الخطة محفوظة بالفعل كمسودة قابلة للمراجعة — استخدم "اعتماد الخطة" لما تكون جاهز.');
  const rejectBtn = $('ambApReject');
  if (rejectBtn) rejectBtn.onclick = async () => {
    const confirmed = await UI.confirmModal({ title: 'رفض الخطة', message: 'هيتحفظ كمرفوضة. متابعة؟', confirmLabel: 'رفض' });
    if (!confirmed) return;
    try { await api.post(`/api/ai-media-buyer/decision-center/${recId}/reject`, {}); UI.toast('تم الرفض'); dcReanalyzeSoft(panel); }
    catch (err) { UI.toast(err.message, 'error'); }
  };
  el.querySelectorAll('[data-early-signal]').forEach((cb) => cb.onchange = (e) => {
    dcState.actionPlanInputs = { ...dcState.actionPlanInputs, [cb.dataset.earlySignal]: e.target.checked };
    dcRenderDossierInto(el, panel);
  });

  const approveBtn = $('ambApApprove');
  if (approveBtn) approveBtn.onclick = () => {
    const budget = Number(budgetEl?.value);
    if (ap.campaignPreview) {
      if (!budget || budget <= 0) { UI.toast('حدد ميزانية يومية صحيحة أولاً.', 'error'); return; }
      if (!dateEl?.value) { UI.toast('حدد تاريخ التشغيل أولاً.', 'error'); return; }
    }
    dcApproveAndExecute(panel, recId, {
      budget: budget || null, startDate: dateEl?.value || null, startTime: timeEl?.value || null,
      useEarlySignalGender: !!dcState.actionPlanInputs?.useEarlySignalGender,
      useEarlySignalAge: !!dcState.actionPlanInputs?.useEarlySignalAge,
      useEarlySignalGeo: !!dcState.actionPlanInputs?.useEarlySignalGeo,
    });
  };

  el.querySelectorAll('[data-ap-bump]').forEach((b) => b.onclick = async () => {
    const confirmed = await UI.confirmModal({ title: 'اعتماد زيادة الميزانية', message: 'هيتم اعتماد توصية الزيادة لهذا الـ Ad Set (+25%) — التنفيذ الفعلي يمر عبر نفس نظام الموافقة/التنفيذ الحالي.', confirmLabel: 'اعتماد' });
    if (!confirmed) return;
    try { await api.post(`/api/ai-media-buyer/recommendations/${b.dataset.apBump}/approve`, {}); UI.toast('✅ تم اعتماد الزيادة'); dcReanalyzeSoft(panel); }
    catch (err) { UI.toast(err.message, 'error'); }
  });
}

function dcTabHistory(history) {
  if (!history?.length) return '<div class="amb-empty">مفيش قرارات سابقة لهذا المنتج.</div>';
  return `<div class="table-wrap"><table class="data"><thead><tr><th>التاريخ</th><th>القرار</th><th>الثقة</th><th>الحالة</th></tr></thead>
    <tbody>${history.map((h) => `<tr><td>${fmtDT(h.created_at)}</td><td>${E(DECISION_LABEL_AR[h.decision] || h.decision)}</td><td>${E((CONF_AR[h.confidence] || CONF_AR.LOW)[1])}</td><td>${E(h.status)}</td></tr>`).join('')}</tbody></table></div>`;
}

function dcTabLearning(learning) {
  if (!learning?.hasProfile || !learning.entries?.length) return '<div class="amb-empty">مفيش تعلم مُسجّل لهذا المنتج لسه — بيتراكم مع كل تجربة (Phase 9/10).</div>';
  const stateColor = { PROVEN: 'green', PROMISING: 'blue', REJECTED: 'red', STALE: 'gray' };
  return `<div class="amb-derived">${learning.entries.map((e) => `<div class="amb-derived-row"><span>${E(e.dimension)}: ${E(String(e.key || '').slice(0, 40))}</span><span class="badge ${stateColor[e.state] || 'gray'}">${E(e.state)}</span></div>`).join('')}</div>`;
}

function dcActionPlanHtml(pkg) {
  const canReview = pkg.recommendationStatus === 'PENDING' && pkg.decision !== 'INSUFFICIENT_DATA';
  return `<div class="amb-actionplan" style="margin-top:18px;">
    <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
      <span class="badge ${healthBandColor(pkg.health?.band)}" style="font-size:13px;">🎯 الخطة المقترحة: ${E(DECISION_LABEL_AR[pkg.decision] || pkg.decision)}</span>
      <span class="amb-conf ${(CONF_AR[pkg.confidence] || CONF_AR.LOW)[0]}">● ${E((CONF_AR[pkg.confidence] || CONF_AR.LOW)[1])}</span>
    </div>
    <div style="font-size:13.5px; margin:10px 0;">${E(pkg.proposedChange || '—')}</div>
    <div class="amb-actionplan-grid">
      <div><div class="apk">أفضل جمهور</div><div class="apv">${E([pkg.winners?.gender?.segment, pkg.winners?.age?.segment].filter(Boolean).join(' / ') || '—')}</div></div>
      <div><div class="apk">أفضل منطقة</div><div class="apv">${E(pkg.winners?.governorate?.segment || '—')}</div></div>
      <div><div class="apk">كرياتيف</div><div class="apv">${E(String(pkg.winners?.creative?.label || '—').slice(0, 24))}</div></div>
      <div><div class="apk">Hook</div><div class="apv">${E(String(pkg.winners?.hook?.label || '—').slice(0, 24))}</div></div>
    </div>
    <div class="faint" style="font-size:11.5px; margin-bottom:12px;">مقياس النجاح: ${E(pkg.successMetric || '—')} · فترة التقييم: ${pkg.evaluationWindowDays || 7} أيام</div>
    <div style="display:flex; gap:8px; flex-wrap:wrap;">
      <button class="amb-btn ghost sm" id="ambDcViewEvidence">📊 عرض الأدلة الكاملة</button>
      ${canReview ? `<button class="amb-btn ghost sm" id="ambDcEditPlan">✏️ تعديل الخطة</button>` : ''}
      ${canReview ? `<button class="amb-btn ghost sm" id="ambDcRejectPlan">❌ رفض</button>` : ''}
      ${canReview ? `<button class="amb-btn primary sm" id="ambDcApprovePlan">✅ موافقة</button>` : ''}
    </div>
  </div>`;
}

function dcWireActionPlan(el, panel, pkg) {
  const recId = pkg.recommendationId;
  const viewBtn = $('ambDcViewEvidence');
  if (viewBtn) viewBtn.onclick = () => dcViewEvidence(pkg);
  const editBtn = $('ambDcEditPlan');
  if (editBtn) editBtn.onclick = async () => {
    const val = prompt('عدّل الخطة المقترحة:', pkg.proposedChange || '');
    if (val === null) return;
    try { await api.patch(`/api/ai-media-buyer/decision-center/${recId}`, { proposedChange: val }); UI.toast('✅ اتعدّلت الخطة'); dcReanalyzeSoft(panel); }
    catch (err) { UI.toast(err.message, 'error'); }
  };
  const rejectBtn = $('ambDcRejectPlan');
  if (rejectBtn) rejectBtn.onclick = async () => {
    const confirmed = await UI.confirmModal({ title: 'رفض القرار', message: 'هيتحفظ كمرفوض. متابعة؟', confirmLabel: 'رفض' });
    if (!confirmed) return;
    try { await api.post(`/api/ai-media-buyer/decision-center/${recId}/reject`, {}); UI.toast('تم الرفض'); dcReanalyzeSoft(panel); }
    catch (err) { UI.toast(err.message, 'error'); }
  };
  const approveBtn = $('ambDcApprovePlan');
  if (approveBtn) approveBtn.onclick = () => dcApproveAndExecute(panel, recId);
}

function dcViewEvidence(pkg) {
  const losersHtml = (pkg.losers?.weakGovernorates || []).length
    ? `<div class="section-title" style="font-size:13px;">مناطق ضعيفة مثبتة</div><div class="amb-derived">${pkg.losers.weakGovernorates.map((g) => `<div class="amb-derived-row"><span>${E(g.segment)}</span><span class="faint" style="font-size:11px;">${E(g.evidence)}</span></div>`).join('')}</div>` : '';
  const weakCreativesHtml = (pkg.losers?.weakOrFatiguedCreatives || []).length
    ? `<div class="section-title" style="font-size:13px;">كرياتيفات ضعيفة/مُتعبة</div><div class="amb-derived">${pkg.losers.weakOrFatiguedCreatives.map((r) => `<div class="amb-derived-row"><span>${E(String(r.label || '').slice(0, 40))}</span><span class="faint" style="font-size:11px;">${E(r.classification)}</span></div>`).join('')}</div>` : '';
  openDrawer(`
    <div class="drawer-header"><div class="drawer-title">${E(pkg.productName)} — الأدلة الكاملة</div><button class="drawer-close" id="ambDrawerX">×</button></div>
    <div class="drawer-section">
      <div class="section-title" style="margin-top:0;">المشكلة الأساسية (Root Cause)</div>
      <div style="font-size:13px; margin-bottom:10px;">${E(pkg.diagnosis?.bottleneck?.evidence || pkg.reason || '—')}</div>
      <div class="section-title" style="font-size:13px;">أفضل العناصر المثبتة</div>
      <div class="amb-derived">
        <div class="amb-derived-row"><span>أفضل كرياتيف</span><b>${E(String(pkg.winners?.creative?.label || '—').slice(0, 50))}</b></div>
        <div class="amb-derived-row"><span>أفضل Hook</span><b>${E(String(pkg.winners?.hook?.label || '—').slice(0, 50))}</b></div>
        <div class="amb-derived-row"><span>أفضل زاوية بيع</span><b>${E(String(pkg.winners?.angle?.label || '—').slice(0, 50))}</b></div>
        <div class="amb-derived-row"><span>أفضل بوست</span><b>${E(String(pkg.winners?.primaryText?.label || '—').slice(0, 50))}</b></div>
        <div class="amb-derived-row"><span>أفضل Headline</span><b>${E(String(pkg.winners?.headline?.label || '—').slice(0, 50))}</b></div>
        <div class="amb-derived-row"><span>الجمهور</span><b>${E([pkg.winners?.gender?.segment, pkg.winners?.age?.segment].filter(Boolean).join(' / ') || '—')}</b></div>
        <div class="amb-derived-row"><span>المنطقة الجغرافية</span><b>${E(pkg.winners?.governorate?.segment || '—')}</b></div>
      </div>
      ${losersHtml}${weakCreativesHtml}
    </div>`);
}

function dcReanalyzeSoft(panel) {
  dcState.dossier = null;
  dcLoadProducts().then(() => dcOpenProduct(panel, dcState.selectedProductId));
}

/**
 * موافقة — a real, multi-step gate, never a single click straight to Meta:
 * (1) approve-only (no Meta call), (2) fetch + show the EXACT execution
 * plan, (3) "كيف تريد تنفيذ الخطة؟" — for a real Meta-write plan, a THIRD
 * explicit confirmation naming the real consequence before anything
 * touches Meta. A SCALE plan's prefill (winning creative/hook/audience) is
 * shown so the user can jump into the existing Launch Builder with it.
 */
async function dcApproveAndExecute(panel, id, extra = {}) {
  const approveConfirmed = await UI.confirmModal({ title: 'موافقة على القرار', message: 'هتتم الموافقة على هذا القرار (بدون أي تنفيذ فعلي على Meta لسه). بعدها هتشوف خطة التنفيذ بالتفصيل قبل أي خطوة حقيقية.', confirmLabel: 'موافقة' });
  if (!approveConfirmed) return;
  try { await api.post(`/api/ai-media-buyer/decision-center/${id}/approve`, {}); }
  catch (err) { UI.toast(err.message, 'error'); return; }

  let plan;
  try { plan = await api.get(`/api/ai-media-buyer/decision-center/${id}/execution-plan`); }
  catch (err) { UI.toast(err.message, 'error'); dcReanalyzeSoft(panel); return; }

  const CAMPAIGN_PURPOSE_CONFIRM_LABEL = { SCALE: 'إنشاء مسودة Scaling Campaign', AUDIENCE_TEST: 'إنشاء مسودة اختبار جمهور', GEO_TEST: 'إنشاء مسودة اختبار محافظات', CREATIVE_TEST: 'إنشاء مسودة اختبار كرياتيف' };
  const planMessage = plan.realMetaWrite
    ? `⚠️ ${plan.summary}\n\nده إجراء حقيقي هيأثر على حساب Meta فعليًا.`
    : `${plan.summary}${plan.needsCreativeFactory ? '\n\n🎨 محتاج كرياتيف جديد بالكامل؟ استخدم مصنع الكرياتيف بشكل صريح — مفيش توليد مدفوع بيحصل تلقائيًا هنا.' : ''}${plan.prefill ? `\n\nكرياتيف فائز: ${plan.prefill.winningCreative || '—'}\nجمهور: ${plan.prefill.winningSegment || '—'}${extra.budget ? `\nالميزانية: ${extra.budget} ج/يوم` : ''}${extra.startDate ? `\nالبدء: ${extra.startDate} ${extra.startTime || ''}` : ''}` : ''}`;
  const executeConfirmed = await UI.confirmModal({
    title: plan.realMetaWrite ? '⚠️ تأكيد نهائي — إجراء حقيقي على Meta' : 'كيف تريد تنفيذ الخطة؟',
    message: planMessage,
    confirmLabel: plan.realMetaWrite ? 'نفّذ فعليًا على Meta' : (plan.actionKind === 'LAUNCH_BUILDER_PREFILL' ? (CAMPAIGN_PURPOSE_CONFIRM_LABEL[plan.campaignPurpose] || 'إنشاء مسودة جديدة') : 'تأكيد'),
    danger: !!plan.realMetaWrite,
  });
  if (!executeConfirmed) { UI.toast('تمت الموافقة — التنفيذ الفعلي لسه مستني تأكيدك.'); dcReanalyzeSoft(panel); return; }

  try {
    const result = await api.post(`/api/ai-media-buyer/decision-center/${id}/execute`, {
      confirmRealExecution: true, budget: extra.budget || null, startDate: extra.startDate || null, startTime: extra.startTime || null,
      useEarlySignalGender: !!extra.useEarlySignalGender, useEarlySignalAge: !!extra.useEarlySignalAge, useEarlySignalGeo: !!extra.useEarlySignalGeo,
    });
    UI.toast(result.ok ? '✅ تم' : (result.message || 'حصلت مشكلة'), result.ok ? undefined : 'error');
    if (result.ok && plan.actionKind === 'LAUNCH_BUILDER_PREFILL' && result.prefill) {
      // Budget/schedule/Pixel/Page/Instagram AND now real Gender/Age/Geo/
      // Placements targeting (final core execution step) all become REAL
      // Launch Builder fields — never just a reference banner. Creative/
      // Hook/Angle/Text/Headline stay reference-only (Launch Builder has no
      // "reuse an old creative" picker to select them INTO).
      const dossierStoreId = dcState.dossier?.storeId || null;
      launchState.storeId = dossierStoreId;
      launchState.storeName = (dcState.stores || []).find((s) => s.id === dossierStoreId)?.name || null;
      launchState.productId = result.prefill.productId || null;
      launchState.productName = dcState.dossier?.productName || null;
      launchState.products = null; launchState._productsLoadedForStore = null;
      launchState.step = 1;
      launchState._prefillWinners = {
        creative: result.prefill.winningCreative, hook: result.prefill.winningHook, angle: result.prefill.winningAngle,
        primaryText: result.prefill.winningPrimaryText, headline: result.prefill.winningHeadline,
        segment: result.prefill.winningSegment, governorate: result.prefill.winningGovernorate,
      };
      if (result.prefill.pixelId) { launchState.pixelId = result.prefill.pixelId; launchState.pixelName = result.prefill.pixelName; launchState.conversionEvent = result.prefill.conversionEvent || 'PURCHASE'; }
      if (result.prefill.pageId) { launchState.pageId = result.prefill.pageId; launchState.pageName = result.prefill.pageName; }
      if (result.prefill.instagramId) { launchState.instagramId = result.prefill.instagramId; launchState.instagramUsername = result.prefill.instagramUsername; }
      if (result.prefill.targeting) launchState.targeting = result.prefill.targeting;
      if (extra.budget) { launchState.budgetMode = 'CBO'; launchState.cboDailyBudget = extra.budget; }
      if (extra.startDate) { launchState.startMode = 'SCHEDULED'; launchState.startDate = extra.startDate; launchState.startTime = extra.startTime || '00:00'; launchState.launchMode = 'SCHEDULED'; }
      location.hash = 'launch';
      UI.toast('تم فتح "رفع الكامبين" من أكشن بلان مركز القرار الذكي — الميزانية/التاريخ/الـ Pixel/الصفحة/الجمهور/المحافظات مُعبّأة فعليًا؛ راجعها في خطوة "المنصات والصفحة والجمهور" ثم أكمل.');
    }
  } catch (err) { UI.toast(err.message, 'error'); }
  dcReanalyzeSoft(panel);
}

// ---- Execution history / reports — logic UNCHANGED ----
async function renderHistory(panel) {
  const rows = await api.get('/api/ai-media-buyer/execution-history?limit=80');
  panel.innerHTML = rows.length === 0
    ? '<div class="amb-panel amb-empty">مفيش أكشنز اتنفّذت لسه.</div>'
    : `<div class="table-wrap"><table class="data">
        <thead><tr><th>الوقت</th><th>العنصر</th><th>الأكشن</th><th>قبل ← بعد</th><th>الحالة</th><th>النتيجة (24س)</th><th>وافق</th></tr></thead>
        <tbody>${rows.map(histRow).join('')}</tbody></table></div>`;
  panel.querySelectorAll('[data-hist]').forEach((b) => b.onclick = () => showHistDetails(rows.find((x) => x.id === Number(b.dataset.hist))));
}
function histRow(a) {
  const ex = { PENDING: 'منتظر', REVALIDATING: 'إعادة تحقّق', EXECUTED: '✅ تم', FAILED: '❌ فشل', ABORTED_REANALYSIS: '⛔ إعادة تحليل' }[a.executionStatus] || a.executionStatus;
  const h24 = (a.results || []).find((r) => r.checkpoint === 'H24');
  const resAr = h24?.resultClass ? ({ SUCCESSFUL: '🟢 ناجح', NEUTRAL: '🟡 محايد', FAILED: '🔴 فاشل' }[h24.resultClass]) : (h24 ? '⏳ مستني' : '—');
  const bp = a.oldValue, np = a.newValue;
  const change = a.actionType.includes('BUDGET') && bp && np ? `${fmtEGP(bp.budget)} ← ${fmtEGP(np.budget)}` : bp && np ? `${E(bp.status || '')} ← ${E(np.status || '')}` : '—';
  return `<tr>
    <td style="white-space:nowrap;">${fmtDT(a.at)}</td>
    <td>${E(a.entityName || '')}${a.productName ? `<div class="faint" style="font-size:11px;">${E(a.productName)}</div>` : ''}</td>
    <td>${E(DECISION_AR[a.actionType] || a.actionType)} <span class="faint">(${E(a.mode)})</span></td>
    <td>${change}</td>
    <td>${E(ex)}${a.metaError ? `<div class="faint" style="font-size:11px; color:var(--amb-red);">${E(a.metaError.slice(0, 60))}</div>` : ''}</td>
    <td>${resAr}</td>
    <td>${E(a.approvedBy || '')} <button class="amb-btn sm" data-hist="${a.id}">تفاصيل</button></td>
  </tr>`;
}
function showHistDetails(a) {
  if (!a) return;
  openDrawer(`
    <div class="drawer-header"><div class="drawer-title">تفاصيل التنفيذ #${a.id}</div><button class="drawer-close" id="ambDrawerX">×</button></div>
    <div class="drawer-section">
      <div class="amb-derived">
        <div class="amb-derived-row"><span>العنصر</span><b>${E(a.entityName || '')}</b></div>
        <div class="amb-derived-row"><span>الأكشن</span><b>${E(DECISION_AR[a.actionType] || a.actionType)}</b></div>
        <div class="amb-derived-row"><span>الوضع</span><b>${E(a.mode)}</b></div>
        <div class="amb-derived-row"><span>الحالة</span><b>${E(a.executionStatus)}</b></div>
        <div class="amb-derived-row"><span>وافق</span><b>${E(a.approvedBy || '')}</b></div>
        <div class="amb-derived-row"><span>تنفيذ</span><b>${fmtDT(a.executedAt)}</b></div>
      </div>
      <div class="section-title">سبب الـ AI</div>
      <div class="amb-rec-reason">${E(a.aiReason || '—')}</div>
      ${a.revalidation ? `<div class="section-title">إعادة التحقّق قبل التنفيذ</div><pre style="white-space:pre-wrap; font-size:11px; background:var(--amb-surface-2); padding:10px; border-radius:8px;">${E(JSON.stringify(a.revalidation, null, 1))}</pre>` : ''}
      ${a.metaError ? `<div style="color:var(--amb-red); font-size:12.5px; margin-top:8px;">خطأ Meta: ${E(a.metaError)}</div>` : ''}
      <div class="section-title">تقييم النتيجة (H6 / H12 / H24)</div>
      ${(a.results || []).map((r) => `<div class="amb-derived" style="margin-bottom:8px;">
        <div class="amb-derived-row"><span>نقطة</span><b>${r.checkpoint} — ${r.evaluatedAt ? fmtDT(r.evaluatedAt) : 'مستني ' + fmtDT(r.dueAt)}</b></div>
        ${r.resultClass ? `<div class="amb-derived-row"><span>التصنيف</span><b>${E({ SUCCESSFUL: 'ناجح', NEUTRAL: 'محايد', FAILED: 'فاشل' }[r.resultClass])}</b></div>` : ''}
        <div class="amb-derived-row"><span>CPA قبل ← بعد</span><b>${fmtEGP(r.cpaBefore)} ← ${fmtEGP(r.cpaAfter)}</b></div>
        <div class="amb-derived-row"><span>ROAS قبل ← بعد</span><b>${fmtX(r.roasBefore)} ← ${fmtX(r.roasAfter)}</b></div>
        <div class="amb-derived-row"><span>شراء قبل ← بعد</span><b>${fmtNum(r.purchasesBefore)} ← ${fmtNum(r.purchasesAfter)}</b></div>
        <div class="amb-derived-row"><span>ربح قبل ← بعد</span><b>${fmtEGP(r.profitBefore)} ← ${fmtEGP(r.profitAfter)}</b></div>
        ${r.notes && r.notes.note ? `<div class="faint" style="font-size:11.5px; margin-top:4px;">${E(r.notes.note)}</div>` : ''}
      </div>`).join('') || '<div class="faint" style="font-size:12px;">مفيش نقاط تقييم.</div>'}
      <div class="toolbar" style="margin-top:14px;"><button class="amb-btn" id="ambDrawerX2">إغلاق</button></div>
    </div>
  `);
  $('ambDrawerX').onclick = closeDrawer;
  $('ambDrawerX2').onclick = closeDrawer;
}

// ===========================================================================
// TASK HISTORY — 📋 المهام (Phase 3 Slice 16). Read-only history + approve/
// cancel over the SAME AssistantTask FSM the chat Task Card already drives
// (routes/assistantTasks.js) — never a second task system, never a new
// status vocabulary.
// ===========================================================================
const TASKS_KIND_AR = { BUMP: '⚡ زيادة ميزانية', PAUSE: '⏸️ إيقاف', RESUME: '▶️ استئناف', LAUNCH_CAMPAIGN: '🚀 إطلاق كامبين', SCALE_CAMPAIGN: '📈 سكيل', TEST_CAMPAIGN: '🧪 اختبار', PRICE_TEST: '💵 اختبار سعر', SCALE_WINNER: '🚀 اسكيل حملة رابحة' };
const TASKS_STATUS_AR = {
  PLANNED: 'مخطط', PREPARING: 'جاري التجهيز...', WAITING_FOR_INPUT: 'محتاج بيانات منك',
  WAITING_FOR_APPROVAL: 'محتاج موافقة', RUNNING: 'جاري التنفيذ...', VERIFYING: 'جاري التأكيد...',
  COMPLETED: 'تم ✅', PARTIALLY_COMPLETED: 'تم جزئيًا ⚠️', FAILED: 'فشل ❌', CANCELLED: 'اتلغى', BLOCKED: 'متوقف',
};
const TASKS_VIEWS = [
  { key: 'active', label: 'نشطة' },
  { key: 'waiting_approval', label: 'تنتظر موافقتك' },
  { key: 'completed', label: 'مكتملة' },
  { key: 'failed', label: 'فشلت' },
  { key: 'cancelled', label: 'ملغاة' },
];
const tasksState = { view: 'active' };

async function renderTasks(panel) {
  const view = tasksState.view;
  const data = await api.get(`/api/assistant-tasks?view=${view}&limit=100`);
  const counts = data.counts || {};
  panel.innerHTML = `
    <div class="amb-filters" id="ambTasksTabs">${TASKS_VIEWS.map((v) => `<button class="amb-fbtn ${v.key === view ? 'active' : ''}" data-tv="${v.key}">${E(v.label)}${counts[v.key] ? ` (${counts[v.key]})` : ''}</button>`).join('')}</div>
    <div id="ambTasksBody"></div>`;
  panel.querySelectorAll('[data-tv]').forEach((b) => { b.onclick = () => { tasksState.view = b.dataset.tv; renderTasks(panel); }; });

  const body = $('ambTasksBody');
  const rows = data.tasks || [];
  body.innerHTML = rows.length === 0
    ? '<div class="amb-panel amb-empty">مفيش مهام في القسم ده حاليًا.</div>'
    : `<div class="table-wrap"><table class="data">
        <thead><tr><th>النوع</th><th>العنصر</th><th>الحالة</th><th>أنشأه</th><th>آخر تحديث</th><th></th></tr></thead>
        <tbody>${rows.map(taskRow).join('')}</tbody></table></div>`;
  body.querySelectorAll('[data-task]').forEach((b) => b.onclick = () => showTaskDetails(b.dataset.task));
}
function taskRow(t) {
  return `<tr>
    <td>${E(TASKS_KIND_AR[t.kind] || t.kind)}</td>
    <td>${E(t.entityName || t.preparedPayload?.productName || '—')}</td>
    <td>${E(TASKS_STATUS_AR[t.status] || t.status)}</td>
    <td>${E(t.createdByName || '—')}</td>
    <td style="white-space:nowrap;">${fmtDT(t.updatedAt)}</td>
    <td><button class="amb-btn sm" data-task="${E(t.taskUuid)}">تفاصيل</button></td>
  </tr>`;
}
async function showTaskDetails(taskUuid) {
  const { task } = await api.get(`/api/assistant-tasks/${taskUuid}`);
  if (!task) return;
  const canApprove = task.status === 'WAITING_FOR_APPROVAL';
  const canCancel = ['PLANNED', 'PREPARING', 'WAITING_FOR_INPUT', 'WAITING_FOR_APPROVAL'].includes(task.status);
  openDrawer(`
    <div class="drawer-header"><div class="drawer-title">${E(TASKS_KIND_AR[task.kind] || task.kind)}</div><button class="drawer-close" id="ambDrawerX">×</button></div>
    <div class="drawer-section">
      <div class="amb-derived">
        <div class="amb-derived-row"><span>العنصر</span><b>${E(task.entityName || '—')}</b></div>
        <div class="amb-derived-row"><span>الحالة</span><b>${E(TASKS_STATUS_AR[task.status] || task.status)}</b></div>
        <div class="amb-derived-row"><span>أنشأه</span><b>${E(task.createdByName || '—')}</b></div>
        ${task.approvedByName ? `<div class="amb-derived-row"><span>وافق</span><b>${E(task.approvedByName)}</b></div>` : ''}
        <div class="amb-derived-row"><span>آخر تحديث</span><b>${fmtDT(task.updatedAt)}</b></div>
      </div>
      ${task.error ? `<div style="color:var(--amb-red); font-size:12.5px; margin-top:8px;">خطأ: ${E(task.error)}</div>` : ''}
      ${task.blockedReason ? `<div style="color:var(--amb-orange, #b8860b); font-size:12.5px; margin-top:8px;">${E(task.blockedReason)}</div>` : ''}
      ${task.preparedPayload ? `<div class="section-title">الخطة المُجهّزة</div><pre style="white-space:pre-wrap; font-size:11px; background:var(--amb-surface-2); padding:10px; border-radius:8px;">${E(JSON.stringify(task.preparedPayload, null, 1))}</pre>` : ''}
      <div class="section-title">الجدول الزمني</div>
      <div class="amb-derived">${(task.timeline || []).map((p) => `<div class="amb-derived-row"><span>${fmtDT(p.at)}</span><b>${E(p.label)}</b></div>`).join('') || '<div class="faint" style="font-size:12px;">مفيش أحداث مسجلة.</div>'}</div>
      <div class="toolbar" style="margin-top:14px; display:flex; gap:8px;">
        ${canApprove ? `<button class="amb-btn primary" id="ambTaskApprove">✅ موافقة وتنفيذ</button>` : ''}
        ${canCancel ? `<button class="amb-btn" id="ambTaskCancel">إلغاء</button>` : ''}
        <button class="amb-btn" id="ambDrawerX2">إغلاق</button>
      </div>
    </div>
  `);
  $('ambDrawerX').onclick = closeDrawer;
  $('ambDrawerX2').onclick = closeDrawer;
  if (canApprove) $('ambTaskApprove').onclick = async () => {
    if (!confirm('هتوافق على تنفيذ هذا الإجراء فعليًا على Meta؟')) return;
    try {
      await api.post(`/api/assistant-tasks/${taskUuid}/approve`, { approvalHash: task.approvalHash });
      closeDrawer();
      route();
    } catch (err) { alert(err.message || 'حصل خطأ أثناء الموافقة.'); }
  };
  if (canCancel) $('ambTaskCancel').onclick = async () => {
    if (!confirm('هتلغي التاسك ده؟')) return;
    try {
      await api.post(`/api/assistant-tasks/${taskUuid}/cancel`, {});
      closeDrawer();
      route();
    } catch (err) { alert(err.message || 'حصل خطأ أثناء الإلغاء.'); }
  };
}

// ===========================================================================
// MEDIA ASSET LIBRARY — one deduplicated catalogue of every creative running
// across the connected Meta ad accounts: Product → Creative → Hook/Angle →
// Campaign → Ad Set → Ad → Ad Account → Performance → Winner/Loser. Discovery
// is automatic (piggy-backs the sync) + on-demand per account. Winner scaling
// reuses the existing Campaign Clone & Schedule flow — nothing is created on
// Meta before APPROVE & SCHEDULE.
// ===========================================================================
const mlState = { view: 'grid', format: '', productId: '', q: '', accountId: '', accounts: null, products: null };
const ML_FORMAT_AR = { VIDEO: 'فيديو', IMAGE: 'صورة', CAROUSEL: 'كاروسيل', OTHER: 'أخرى' };
const ML_LINK_AR = { MANUAL: 'ربط يدوي', AUTO_CAMPAIGN_MAP: 'ربط تلقائي', NONE: 'غير مربوط' };

async function renderMediaLib(panel) {
  if (!mlState.products) mlState.products = await api.get('/api/ai-media-buyer/products').catch(() => []);
  if (!mlState.accounts) mlState.accounts = (await api.get('/api/ai-media-buyer/clone/accounts').catch(() => ({ accounts: [] }))).accounts || [];
  panel.innerHTML = `<div id="ambMlBar"></div><div id="ambMlBody"><div class="amb-loading">جارِ التحميل…</div></div>`;
  renderMlBar();
  await renderMlBody();
}

function renderMlBar() {
  const el = $('ambMlBar');
  const prods = mlState.products || [];
  const accts = mlState.accounts || [];
  el.innerHTML = `
    <div class="amb-ml-bar">
      <div class="amb-seg" id="ambMlView">
        <button class="amb-seg-btn ${mlState.view === 'grid' ? 'active' : ''}" data-mlv="grid">المكتبة</button>
        <button class="amb-seg-btn ${mlState.view === 'intel' ? 'active' : ''}" data-mlv="intel">تحليل الأبطال</button>
      </div>
      ${mlState.view === 'grid' ? `
        <select class="amb-select" id="ambMlFormat">
          <option value="">كل الأنواع</option>
          ${['VIDEO', 'IMAGE', 'CAROUSEL', 'OTHER'].map((f) => `<option value="${f}" ${mlState.format === f ? 'selected' : ''}>${E(ML_FORMAT_AR[f])}</option>`).join('')}
        </select>
        <select class="amb-select" id="ambMlProduct">
          <option value="">كل المنتجات</option>
          <option value="none" ${mlState.productId === 'none' ? 'selected' : ''}>— غير مربوط —</option>
          ${prods.map((p) => `<option value="${p.id}" ${String(mlState.productId) === String(p.id) ? 'selected' : ''}>${E(p.productName)}</option>`).join('')}
        </select>
        <select class="amb-select" id="ambMlAccount">
          <option value="">كل الحسابات</option>
          ${accts.map((a) => `<option value="${E(a.id)}" ${mlState.accountId === a.id ? 'selected' : ''}>${E(a.name || a.id)}</option>`).join('')}
        </select>
        <div class="amb-search">${ic('search', 's-ic')}<input type="text" id="ambMlSearch" placeholder="ابحث بالاسم / الهوك / النص..." value="${E(mlState.q)}" /></div>
        <select class="amb-select" id="ambMlScan"><option value="">— فحص حساب الآن —</option>${accts.map((a) => `<option value="${E(a.id)}">${E(a.name || a.id)}</option>`).join('')}</select>
      ` : ''}
    </div>`;
  el.querySelectorAll('[data-mlv]').forEach((b) => { b.onclick = () => { mlState.view = b.dataset.mlv; renderMlBar(); renderMlBody(); }; });
  if (mlState.view === 'grid') {
    $('ambMlFormat').onchange = (e) => { mlState.format = e.target.value; renderMlBody(); };
    $('ambMlProduct').onchange = (e) => { mlState.productId = e.target.value; renderMlBody(); };
    $('ambMlAccount').onchange = (e) => { mlState.accountId = e.target.value; renderMlBody(); };
    const s = $('ambMlSearch');
    let t;
    s.oninput = () => { clearTimeout(t); t = setTimeout(() => { mlState.q = s.value.trim(); renderMlBody(); }, 350); };
    $('ambMlScan').onchange = async (e) => {
      const id = e.target.value; e.target.value = '';
      if (!id) return;
      UI.toast('… بيفحص الحساب');
      try { const r = await api.post('/api/ai-media-buyer/media-library/scan', { accountId: id }); UI.toast(`✅ ${r.newAssets} كرياتيف جديد · ${r.newRefs} ربط`); renderMlBody(); }
      catch (err) { UI.toast(err.message, 'error'); }
    };
  }
}

async function renderMlBody() {
  const body = $('ambMlBody');
  if (!body) return;
  body.innerHTML = '<div class="amb-loading">جارِ التحميل…</div>';
  try {
    if (mlState.view === 'intel') return renderMlIntel(body);
    const data = await api.get('/api/ai-media-buyer/media-library', {
      window: state.window, format: mlState.format || undefined, productId: mlState.productId || undefined,
      accountId: mlState.accountId || undefined, q: mlState.q || undefined,
    });
    const list = data.assets || [];
    body.innerHTML = `
      <div class="faint" style="font-size:12px; margin-bottom:12px;">${list.length} كرياتيف · الأداء لنافذة «${E(data.window.label)}» · الاكتشاف تلقائي مع كل مزامنة</div>
      ${list.length ? `<div class="amb-ml-grid">${list.map(mlCard).join('')}</div>` : '<div class="amb-panel amb-empty">لسه مفيش كرياتيفات في المكتبة. هتتعبّى تلقائيًا مع المزامنة، أو استخدم «فحص حساب الآن».</div>'}`;
    body.querySelectorAll('[data-asset]').forEach((c) => { c.onclick = () => showAssetDetail(Number(c.dataset.asset)); });
  } catch (err) {
    body.innerHTML = `<div class="amb-panel amb-empty">⚠️ ${E(err.message || err)}</div>`;
  }
}

function mlThumb(a) {
  if (a.thumbnailUrl) return `<img class="amb-ml-thumb" src="${E(a.thumbnailUrl)}" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'" /><div class="amb-ml-thumb ph" style="display:none;">${ic(a.format === 'VIDEO' ? 'play' : 'image', 'ic')}</div>`;
  return `<div class="amb-ml-thumb ph">${ic(a.format === 'VIDEO' ? 'play' : 'image', 'ic')}</div>`;
}
function mlCard(a) {
  const p = a.performance || {};
  return `<div class="amb-ml-card" data-asset="${a.id}">
    ${mlThumb(a)}
    <div class="amb-ml-body">
      <div class="amb-ml-name">${E(a.name)}</div>
      <div class="amb-ml-tags">
        <span class="badge gray">${E(ML_FORMAT_AR[a.format] || a.format)}</span>
        ${a.productName ? `<span class="badge blue">${E(a.productName)}</span>` : `<span class="badge gray">غير مربوط</span>`}
        ${a.hook ? `<span class="amb-ml-hook" title="${E(a.hook)}">🪝 ${E(a.hook.slice(0, 28))}</span>` : ''}
      </div>
      <div class="amb-ml-metrics">
        <span>صرف <b>${fmtEGP(p.spend)}</b></span>
        <span>شراء <b>${fmtNum(p.purchases)}</b></span>
        <span>CPA <b>${fmtEGP(p.cpa)}</b></span>
        <span>ROAS <b>${fmtX(p.roas)}</b></span>
        <span>حسابات <b>${fmtNum(a.accountCount)}</b></span>
      </div>
    </div>
  </div>`;
}

async function showAssetDetail(id) {
  openDrawer('<div class="drawer-section faint">جارِ التحميل…</div>');
  let d;
  try { d = await api.get(`/api/ai-media-buyer/media-library/assets/${id}`, { window: state.window }); }
  catch (err) { openDrawer(`<div class="drawer-section"><div class="amb-empty">⚠️ ${E(err.message)}</div><button class="amb-btn" id="ambDrawerX2">إغلاق</button></div>`); $('ambDrawerX2').onclick = closeDrawer; return; }
  const a = d.asset, t = d.performance.total || {}, pr = d.performance.profit || {};
  const prods = mlState.products || [];
  openDrawer(`
    <div class="drawer-header"><div class="drawer-title">تفاصيل الكرياتيف</div><button class="drawer-close" id="ambDrawerX">×</button></div>
    <div class="drawer-section">
      ${a.thumbnailUrl ? `<img src="${E(a.thumbnailUrl)}" alt="" style="width:100%; max-height:220px; object-fit:contain; background:var(--amb-surface-2); border-radius:10px; margin-bottom:12px;" onerror="this.style.display='none'" />` : ''}
      <div class="field"><label>اسم الكرياتيف</label><input type="text" id="ambAsName" value="${E(a.name)}" /></div>
      <div class="amb-field-grid" style="margin-top:10px;">
        <div class="field"><label>المنتج</label>
          <select id="ambAsProduct">
            <option value="">— غير مربوط —</option>
            ${prods.map((p) => `<option value="${p.id}" ${String(a.ambProductId) === String(p.id) ? 'selected' : ''}>${E(p.productName)}</option>`).join('')}
          </select>
          <div class="faint" style="font-size:11px; margin-top:2px;">${E(ML_LINK_AR[a.linkSource] || a.linkSource)}</div>
        </div>
        <div class="field"><label>الهوك</label><input type="text" id="ambAsHook" value="${E(a.hook || '')}" /></div>
        <div class="field"><label>زاوية البيع</label><input type="text" id="ambAsAngle" value="${E(a.sellingAngle || '')}" /></div>
      </div>
      <div class="toolbar" style="margin:10px 0 6px;"><button class="amb-btn primary sm" id="ambAsSave">حفظ التعديلات</button></div>

      <div class="section-title">الأداء الكلي — نافذة ${E(d.window.label)}</div>
      <div class="amb-derived">
        <div class="amb-derived-row"><span>الإنفاق</span><b>${fmtEGP(t.spend)}</b></div>
        <div class="amb-derived-row"><span>الطلبات (Meta)</span><b>${fmtNum(t.purchases)}</b></div>
        <div class="amb-derived-row"><span>CPA</span><b>${fmtEGP(t.cpa)}</b></div>
        <div class="amb-derived-row"><span>الإيراد</span><b>${fmtEGP(t.revenue)}</b></div>
        <div class="amb-derived-row"><span>ROAS</span><b>${fmtX(t.roas)}</b></div>
        <div class="amb-derived-row"><span>CTR</span><b>${fmtPct(t.ctr)}</b></div>
        <div class="amb-derived-row"><span>CPC</span><b>${fmtEGP(t.cpc)}</b></div>
        <div class="amb-derived-row"><span>صافي الربح</span><b>${pr.netProfit == null ? '—' : fmtEGP(pr.netProfit)}</b></div>
        <div class="amb-derived-row"><span>CPA مسلّم</span><b>${pr.deliveredCpa == null ? '—' : fmtEGP(pr.deliveredCpa)}</b></div>
      </div>
      ${pr.scopeNote ? `<div class="faint" style="font-size:11px; margin-top:4px;">${E(pr.scopeNote)}</div>` : ''}

      <div class="section-title">الأداء لكل حساب</div>
      ${(d.performance.byAccount || []).length ? `<div class="table-wrap"><table class="data">
        <thead><tr><th>الحساب</th><th>صرف</th><th>شراء</th><th>CPA</th><th>ROAS</th></tr></thead>
        <tbody>${d.performance.byAccount.map((x) => `<tr><td class="mono" style="font-size:11px;">${E(mlAcctName(x.adAccountId))}</td><td>${fmtEGP(x.spend)}</td><td>${fmtNum(x.purchases)}</td><td>${fmtEGP(x.cpa)}</td><td>${fmtX(x.roas)}</td></tr>`).join('')}</tbody>
      </table></div>` : '<div class="faint" style="font-size:12px;">لا يوجد أداء مُسجَّل في هذه النافذة (الحساب قد يحتاج مزامنة).</div>'}

      <div class="section-title">مستخدَم في</div>
      <div class="amb-derived">
        <div class="amb-derived-row"><span>حسابات إعلانية</span><b>${d.usage.accounts.length}</b></div>
        <div class="amb-derived-row"><span>حملات</span><b>${d.usage.campaigns.length}</b></div>
        <div class="amb-derived-row"><span>مجموعات إعلانية</span><b>${d.usage.adsets.length}</b></div>
        <div class="amb-derived-row"><span>إعلانات</span><b>${d.usage.ads.length}</b></div>
      </div>
      ${d.usage.campaigns.length ? `<div class="faint" style="font-size:11.5px; margin-top:6px;">${d.usage.campaigns.slice(0, 8).map((c) => E(c.name)).join(' · ')}</div>` : ''}

      <div class="section-title">الخريطة عبر الحسابات (نفس الأصل)</div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th>الحساب</th><th>creative_id</th><th>نوع</th><th>image_hash / video_id</th><th>مصدر</th></tr></thead>
        <tbody>${d.crossAccountMap.map((r) => `<tr>
          <td class="mono" style="font-size:11px;">${E(mlAcctName(r.adAccountId))}</td>
          <td class="mono" style="font-size:11px;">${E(r.creativeId)}</td>
          <td>${E(ML_FORMAT_AR[r.format] || r.format || '—')}</td>
          <td class="mono" style="font-size:10.5px;">${E([...(r.imageHashes || []), ...(r.videoIds || [])].join(', ').slice(0, 60) || '—')}</td>
          <td>${r.origin === 'CLONED' ? '<span class="badge blue">استنساخ</span>' : '<span class="badge gray">مكتشَف</span>'}</td>
        </tr>`).join('')}</tbody>
      </table></div>

      ${d.scalingHistory.length ? `<div class="section-title">سجل التوسيع</div>
        ${d.scalingHistory.map((s) => `<div class="faint" style="font-size:12px;">${fmtDT(s.createdAt)} → ${s.destinationAccountIds.length} حساب · <b>${E(CLONE_BATCH_AR[s.status]?.[0] || s.status)}</b>${s.cloneBatchId ? ` · <button class="amb-btn sm ghost" data-openbatch="${E(s.cloneBatchId)}">فتح الدفعة</button>` : ''}</div>`).join('')}` : ''}

      <div class="section-title">توسيع الكرياتيف الرابح</div>
      <div class="faint" style="font-size:12px; margin-bottom:8px;">هيبني خطة استنساخ من الحملات اللي بتشغّل الكرياتيف ده → للحسابات اللي تختارها. مفيش أي حاجة بتتنفّذ قبل «موافقة وجدولة».</div>
      <div class="amb-check-list" id="ambAsScaleDests">
        ${(mlState.accounts || []).map((ac) => `<label class="amb-check-row"><input type="checkbox" data-scaledest="${E(ac.id)}" /><span class="rr-main">${E(ac.name || ac.id)}</span><span class="rr-sub">${E(ac.id)}${ac.timezoneName ? ` · ${E(ac.timezoneName)}` : ''}</span></label>`).join('')}
      </div>
      <div class="toolbar" style="margin-top:10px; gap:8px;">
        <input type="time" id="ambAsScaleTime" value="00:00" style="max-width:130px;" />
        <button class="amb-btn primary" id="ambAsScale" ${state.isAdmin ? '' : 'disabled'}>${state.isAdmin ? 'مراجعة خطة التوسيع' : 'التوسيع للـ ADMIN فقط'}</button>
      </div>

      <div class="toolbar" style="margin-top:14px;"><button class="amb-btn" id="ambDrawerX2">إغلاق</button></div>
    </div>`);
  $('ambDrawerX').onclick = closeDrawer;
  $('ambDrawerX2').onclick = closeDrawer;
  $('ambAsSave').onclick = async () => {
    try {
      await api.patch(`/api/ai-media-buyer/media-library/assets/${id}`, {
        assetName: $('ambAsName').value, ambProductId: $('ambAsProduct').value || null,
        hook: $('ambAsHook').value, sellingAngle: $('ambAsAngle').value,
      });
      UI.toast('✅ اتحفظ'); renderMlBody();
    } catch (err) { UI.toast(err.message, 'error'); }
  };
  document.querySelectorAll('[data-openbatch]').forEach((b) => {
    b.onclick = () => { closeDrawer(); cloneState.batchId = b.dataset.openbatch; cloneState.step = 6; location.hash = 'clone'; };
  });
  $('ambAsScale').onclick = async () => {
    const dests = [...document.querySelectorAll('[data-scaledest]:checked')].map((x) => x.dataset.scaledest);
    if (!dests.length) { UI.toast('اختر حساب وجهة واحد على الأقل', 'error'); return; }
    const btn = $('ambAsScale'); btn.disabled = true; btn.textContent = '… بيجهّز الخطة';
    try {
      const r = await api.post(`/api/ai-media-buyer/media-library/assets/${id}/scaling-plan`, { destinationAccountIds: dests, scheduleLocalTime: $('ambAsScaleTime').value || '00:00', window: state.window });
      UI.toast('✅ اتجهزت خطة التوسيع — راجع ووافق');
      closeDrawer();
      cloneState.batchId = r.batch.batchId; cloneState.step = 6; location.hash = 'clone';
    } catch (err) { UI.toast(err.message, 'error'); btn.disabled = false; btn.textContent = 'مراجعة خطة التوسيع'; }
  };
}
function mlAcctName(id) {
  return (mlState.accounts || []).find((a) => a.id === id)?.name || id;
}

async function renderMlIntel(body) {
  const d = await api.get('/api/ai-media-buyer/media-library/intel', { window: state.window });
  const th = d.thresholds || {};
  const winCard = (w, withScale) => `
    <div class="amb-ml-win">
      ${mlThumb(w)}
      <div class="amb-ml-win-body">
        <div class="amb-ml-name">${E(w.name)}</div>
        <div class="amb-ml-tags">
          ${w.productName ? `<span class="badge blue">${E(w.productName)}</span>` : '<span class="badge gray">غير مربوط</span>'}
          ${w.hook ? `<span class="amb-ml-hook">🪝 ${E(w.hook.slice(0, 26))}</span>` : ''}
          <span class="badge ${w.confidence === 'HIGH' ? 'green' : 'yellow'}">${E({ HIGH: 'ثقة عالية', MEDIUM: 'ثقة متوسطة', LOW: 'ثقة منخفضة' }[w.confidence] || w.confidence)}</span>
        </div>
        <div class="amb-ml-metrics">
          <span>CPA <b>${fmtEGP(w.performance.cpa)}</b></span>
          <span>شراء <b>${fmtNum(w.performance.purchases)}</b></span>
          <span>صرف <b>${fmtEGP(w.performance.spend)}</b></span>
          <span>ROAS <b>${fmtX(w.performance.roas)}</b></span>
          ${w.profit && w.profit.netProfit != null ? `<span>ربح <b>${fmtEGP(w.profit.netProfit)}</b></span>` : ''}
          <span>حسابات <b>${w.accountCount}</b></span>
        </div>
        ${w.reason ? `<div class="amb-r-reason" style="margin-top:6px;">${E(w.reason)}</div>` : ''}
        <div class="toolbar" style="margin-top:8px;">
          <button class="amb-btn sm" data-asset="${w.assetId}">تفاصيل</button>
          ${withScale && state.isAdmin ? `<button class="amb-btn sm primary" data-scale="${w.assetId}">مراجعة خطة التوسيع</button>` : ''}
        </div>
      </div>
    </div>`;

  body.innerHTML = `
    <div class="faint" style="font-size:12px; margin-bottom:12px;">
      نافذة «${E(d.window.label)}» · ${d.counts.scored} كرياتيف له أداء · هدف CPA ${fmtEGP(th.targetCpa)} · حد التوسّع ${fmtEGP(th.scaleCpa)} · أدنى صرف ${fmtEGP(th.minSpend)} · أدنى شراء ${th.minPurchases}
      <br/>البطل لا يُحدَّد من الـ CPA وحده — لازم يعدّي حدود كفاية البيانات والربحية.
    </div>

    <div class="section-title">🏆 الكرياتيفات الرابحة (${d.winners.length})</div>
    ${d.winners.length ? d.winners.map((w) => winCard(w, true)).join('') : '<div class="amb-panel amb-empty">لسه مفيش كرياتيف عدّى كل شروط «الرابح» في الفترة دي.</div>'}

    ${d.crossAccount.length ? `<div class="section-title">🌍 أفضل كرياتيف عبر أكثر من حساب</div>${d.crossAccount.map((w) => winCard(w, true)).join('')}` : ''}

    ${d.bestPerProduct.length ? `<div class="section-title">📦 أفضل كرياتيف لكل منتج</div>
      <div class="amb-ml-grid">${d.bestPerProduct.map((w) => `<div class="amb-ml-card" data-asset="${w.assetId}">${mlThumb(w)}<div class="amb-ml-body"><div class="amb-ml-name">${E(w.productName || '—')}</div><div class="faint" style="font-size:11.5px;">${E(w.name.slice(0, 40))}</div><div class="amb-ml-metrics"><span>CPA <b>${fmtEGP(w.performance.cpa)}</b></span><span>شراء <b>${fmtNum(w.performance.purchases)}</b></span>${w.isWinner ? '<span class="badge green">رابح</span>' : ''}</div></div></div>`).join('')}</div>` : ''}

    <div class="amb-grid" style="margin-top:16px;">
      <div class="amb-col-main">
        <div class="section-title">🪝 الهوك الرابح</div>
        ${mlLabelPanel(d.winningHook)}
        <div class="section-title">📐 زاوية البيع الرابحة</div>
        ${mlLabelPanel(d.winningAngle)}
      </div>
      <div class="amb-col-side">
        <div class="amb-panel">
          <h3>الكرياتيفات الخاسرة (${d.losers.length})</h3>
          ${d.losers.length ? d.losers.map((l) => `<div class="amb-prod-row"><span class="pn">${E(l.name.slice(0, 34))}</span><span class="pc">${E(l.reason || '')}</span></div>`).join('') : '<div class="amb-empty" style="padding:8px 0;">مفيش كرياتيف خاسر واضح.</div>'}
        </div>
      </div>
    </div>`;

  body.querySelectorAll('[data-asset]').forEach((b) => { b.onclick = () => showAssetDetail(Number(b.dataset.asset)); });
  body.querySelectorAll('[data-scale]').forEach((b) => { b.onclick = () => showAssetDetail(Number(b.dataset.scale)); });
}
function mlLabelPanel(g) {
  if (!g || !g.table || !g.table.length) return '<div class="amb-panel amb-empty">مفيش تصنيفات كفاية للمقارنة.</div>';
  return `<div class="amb-panel"><div class="table-wrap"><table class="data">
    <thead><tr><th>التصنيف</th><th>كرياتيفات</th><th>صرف</th><th>شراء</th><th>CPA</th><th>CTR</th><th>كفاية</th></tr></thead>
    <tbody>${g.table.map((r) => `<tr ${g.winner && r.label === g.winner.label ? 'style="background:var(--amb-green-bg);"' : ''}>
      <td>${E(r.label)}</td><td>${fmtNum(r.assets)}</td><td>${fmtEGP(r.spend)}</td><td>${fmtNum(r.purchases)}</td><td>${fmtEGP(r.cpa)}</td><td>${fmtPct(r.ctr)}</td>
      <td>${E({ STRONG: 'قوية', MODERATE: 'كافية', WEAK: 'ضعيفة' }[r.dataSufficiency] || '')}</td>
    </tr>`).join('')}</tbody>
  </table></div>${g.winner ? `<div class="faint" style="font-size:12px; margin-top:6px;">البطل: <b>${E(g.winner.label)}</b> — ${E(g.winner.why || '')}</div>` : ''}</div>`;
}

// ===========================================================================
// CAMPAIGN CLONE & SCHEDULE — a new additive workflow. Copies user-selected
// campaigns from ONE source ad account into one or more destination accounts
// as PAUSED, then the backend scheduler activates them at the chosen time
// (default 00:00 in each destination account's timezone). Nothing is created
// on Meta before "APPROVE & SCHEDULE". The source campaigns are never touched.
// ===========================================================================
const cloneState = {
  step: 1, // 1 FROM · 2 CAMPAIGNS · 3 TO · 4 REVIEW & COPY · (5/6) RESULT
  accounts: null,
  srcBiz: '__ALL__',   // Business Portfolio filter for the source picker
  dstBiz: '__ALL__',   // Business Portfolio filter for the destination picker
  sourceId: null,
  campaigns: null,
  campaignsForAccount: null,
  campaignsForPeriod: null,  // the datePreset the loaded campaigns were fetched with
  campPeriod: 'last7',       // today | yesterday | last7 | last14 | last30 | custom  (Issue 2: ONE explicit reporting period)
  campPeriodLabel: 'آخر 7 أيام',
  campCustom: { since: '', until: '' },
  campMeta: null,            // { period, ... } echo from /clone/campaigns
  campFilter: null,          // { status, perf, sort, q, best } — frontend-only table view
  selected: new Set(),
  dests: new Set(),
  execMode: 'RUN_NOW',       // 'RUN_NOW' | 'SCHEDULE' — the ONLY scheduling control
  startDate: '',              // Cairo-local 'YYYY-MM-DD' (defaulted to tomorrow on first render)
  startTime: '00:00',         // Cairo-local 'HH:MM' 24h (default 12:00 AM)
  nativeSchedule: false,      // SCHEDULE only — use native Meta start_time (review now, zero spend, auto-deliver at start)
  preview: null,
  analysis: null,           // POST /clone/analyze result
  pageMap: {},               // { sourcePageId: destPageId }
  igChoice: 'PAGE_ONLY',     // a destination IG id, or 'PAGE_ONLY'
  pixelMap: {},              // { sourcePixelId: destPixelId }
  copyValidAdsOnly: false,    // copy the copyable ads, skip the rest (no empty campaigns)
  batchId: null,
  batch: null,
  poll: null,
  busy: false,
};

const CLONE_MODE_AR = {
  REUSE_SAFE: ['إعادة استخدام آمنة', 'green'], REBUILD_FROM_SPEC: ['إعادة بناء من المواصفات', 'blue'],
  REUPLOAD_IMAGE: ['إعادة رفع صورة', 'blue'], REUPLOAD_VIDEO: ['إعادة رفع فيديو', 'blue'],
  REBUILD_CAROUSEL: ['إعادة بناء كاروسيل', 'blue'], UNSUPPORTED: ['غير مدعوم', 'red'],
};
const CLONE_READY_AR = {
  READY: ['✅ جاهز', 'green'], READY_WITH_REBUILD: ['🔄 سيتم إعادة البناء', 'blue'],
  NEEDS_IDENTITY_MAPPING: ['⚠️ يحتاج اختيار هوية', 'yellow'], NEEDS_PIXEL_MAPPING: ['⚠️ يحتاج ربط Pixel', 'yellow'],
  NEEDS_MANUAL_MEDIA: ['⬆️ يحتاج رفع ميديا يدوي', 'yellow'], UNSUPPORTED: ['❌ غير مدعوم', 'red'],
};

const CLONE_BATCH_AR = {
  PENDING_APPROVAL: ['بانتظار الموافقة', 'blue'], DRAFT: ['مسودة', 'gray'],
  APPROVED: ['موافَق — يجهّز', 'blue'], CLONING: ['جارِ الاستنساخ', 'blue'],
  SCHEDULED: ['اتنسخت — متوقفة', 'green'], PARTIALLY_FAILED: ['اكتمل جزئيًا', 'yellow'],
  COMPLETED: ['اكتملت', 'green'], CANCELLED: ['ملغاة', 'gray'], FAILED: ['فشلت', 'red'],
  NEEDS_DECISION: ['محتاجة قرار', 'yellow'], NEEDS_INPUT: ['محتاجة رابط وجهة', 'yellow'],
};
const CLONE_JOB_AR = {
  PENDING: ['بالانتظار', 'gray'], PREFLIGHT_BLOCKED: ['محجوبة', 'red'], CLONING: ['جارِ النسخ', 'blue'],
  NEEDS_INPUT: ['محتاجة رابط وجهة', 'yellow'],
  CLONED_PAUSED: ['اتنسخت — متوقفة', 'green'], ACTIVATION_PENDING: ['جارِ التفعيل', 'blue'],
  SCHEDULED_NATIVE: ['بانتظار موعد التشغيل', 'blue'], REJECTED: ['مرفوضة من Meta', 'red'],
  ACTIVATED: ['بدأ التشغيل', 'green'], ACTIVATION_FAILED: ['فشل التفعيل', 'red'], FAILED: ['فشلت', 'red'], CANCELLED: ['ملغاة', 'gray'],
  CANNOT_COPY: ['لا يمكن نسخها', 'red'], NEEDS_DECISION: ['محتاجة قرار', 'yellow'],
};
// Meta review + delivery labels for the scheduled-clone status panel
const META_REVIEW_AR = { IN_REVIEW: ['قيد مراجعة Meta', 'blue'], APPROVED: ['تمت الموافقة — مجدولة', 'green'], REJECTED: ['مرفوضة من Meta', 'red'], UNKNOWN: ['—', 'gray'] };
const META_DELIVERY_AR = { DELIVERING: ['بدأ التشغيل', 'green'], SCHEDULED: ['بانتظار موعد التشغيل', 'blue'], NOT_DELIVERING: ['لا يوجد تسليم', 'gray'] };
const PF_AR = { READY: ['جاهزة', 'green'], WARNING: ['تحذير', 'yellow'], BLOCKED: ['محجوبة', 'red'] };
const PF_CHECK_ICON = { INFO: '•', WARN: '⚠', BLOCK: '✖' };

/** Distinct Business Portfolios present in the loaded clone accounts, for the source/dest filters. */
function cloneBizGroups() {
  const m = new Map();
  for (const a of cloneState.accounts || []) {
    const key = a.businessId || '__NONE__';
    if (!m.has(key)) m.set(key, { key, name: a.businessName || 'حسابات فردية (خارج Business)', count: 0 });
    m.get(key).count++;
  }
  return [...m.values()].sort((x, y) => (x.key === '__NONE__' ? 1 : y.key === '__NONE__' ? -1 : x.name.localeCompare(y.name)));
}
/** <select> of Business Portfolios; value '__ALL__' or a businessId or '__NONE__'. */
function cloneBizSelect(id, current) {
  const groups = cloneBizGroups();
  if (groups.length < 2) return ''; // only one portfolio in view — no filter needed
  return `<div class="field" style="max-width:340px; margin-bottom:12px;">
    <label>Business Portfolio</label>
    <select id="${id}">
      <option value="__ALL__" ${current === '__ALL__' ? 'selected' : ''}>كل الـ Business Portfolios</option>
      ${groups.map((g) => `<option value="${E(g.key)}" ${current === g.key ? 'selected' : ''}>${E(g.name)} (${g.count})</option>`).join('')}
    </select>
  </div>`;
}
function cloneAcctInBiz(a, biz) {
  if (biz === '__ALL__') return true;
  if (biz === '__NONE__') return !a.businessId;
  return a.businessId === biz;
}

// ---- Clone "Run Now / Schedule Start" — timezone is ALWAYS Africa/Cairo ----
const CLONE_TZ = 'Africa/Cairo';
/** Cairo-local calendar parts right now: { y, m, d, hh, mm } (numbers). */
function cairoNowParts() {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: CLONE_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  const p = Object.fromEntries(f.formatToParts(new Date()).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, hh: +p.hour % 24, mm: +p.minute };
}
/** Cairo-local date 'YYYY-MM-DD', `offsetDays` from today (Cairo). */
function cairoDateStr(offsetDays = 0) {
  const n = cairoNowParts();
  const dt = new Date(Date.UTC(n.y, n.m - 1, n.d));
  dt.setUTCDate(dt.getUTCDate() + offsetDays);
  return dt.toISOString().slice(0, 10);
}
/** Is a Cairo-local 'YYYY-MM-DD' + 'HH:MM' strictly in the future? (compared in Cairo wall-clock — no tz math needed for the comparison). */
function cloneStartInFuture(dateStr, timeStr) {
  const n = cairoNowParts();
  const [Y, M, D] = String(dateStr || '').split('-').map(Number);
  const [h, mi] = String(timeStr || '00:00').split(':').map(Number);
  const sel = Date.UTC(Y, (M || 1) - 1, D || 1, h || 0, mi || 0);
  const now = Date.UTC(n.y, n.m - 1, n.d, n.hh, n.mm);
  return sel > now;
}
/** '15:30' -> '03:30 PM' */
function fmt12h(hhmm) {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  const ap = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:${String(m || 0).padStart(2, '0')} ${ap}`;
}
/** 'YYYY-MM-DD' -> 'DD/MM/YYYY' */
function fmtDMY(iso) { const [y, m, d] = String(iso || '').split('-'); return d && m && y ? `${d}/${m}/${y}` : iso; }

function cloneUUID() {
  try { return crypto.randomUUID(); } catch { return 'b-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); }
}
function badge(text, tone) { return `<span class="badge ${tone || 'gray'}">${E(text)}</span>`; }
function acctLabel(a) { return `${a.name || a.id}${a.currency ? ` · ${a.currency}` : ''}${a.timezoneName ? ` · ${a.timezoneName}` : ''}`; }

// ---------------------------------------------------------------------------
// 🚀 مركز التوسّع (Scale Center) — Phase 1. Deliberately separate from
// مركز القرار الذكي: this tab is execution-only (Scale = new campaign via
// the real Launch Builder prefill handoff; Bump = raise an existing ad
// set's budget via the real budgetBumpEngine.js math), never a second
// diagnosis engine. Every number comes from /api/scale-center, which itself
// only reuses productDecision.js/dataQualityGate.js/budgetBumpEngine.js —
// zero new scoring logic. No Meta write happens on this tab; Scale hands
// off to the existing Launch Builder (paused draft) and Bump only ever
// creates a PENDING AmbRecommendation for the existing approve/execute
// pipeline to run later.
const SCALE_WINDOWS = [
  { key: 'today', label: 'اليوم' }, { key: 'yesterday', label: 'أمس' },
  { key: 'last3', label: 'آخر 3 أيام' }, { key: 'last7', label: 'آخر 7 أيام' },
  { key: 'last14', label: 'آخر 14 يوم' }, { key: 'last30', label: 'آخر 30 يوم' }, { key: 'last90', label: 'آخر 90 يوم' },
];
const scState = {
  window: 'last7', customFrom: null, customTo: null,
  filter: 'all', search: '',
  products: [], meta: null, totals: null, loading: true, error: null,
  bumpPanel: null, // { productId, adSetId } — which product's bump panel is open
};

function scWindowParams() {
  return scState.window === 'custom'
    ? { from: scState.customFrom, to: scState.customTo }
    : { window: scState.window };
}

async function renderScaleCenter(panel) {
  panel.innerHTML = '<div class="amb-loading">جارِ التحميل…</div>';
  await scLoadProducts(panel);
}

async function scLoadProducts(panel) {
  scState.loading = true; scState.error = null;
  scRenderShell(panel);
  try {
    // The KPI bar's totals come from a SEPARATE, account-wide call — never a
    // sum over just this page's 20 products. Reported live: the bar showed
    // 4,540 ج.م spend while native Ads Manager showed 14,610 for the same
    // day, because summing only the loaded page silently under-counted the
    // other 154 (of 174) discovered products. Fetched in parallel so both
    // land together, never a stale/partial totals bar shown mid-load.
    const [r, totals] = await Promise.all([
      api.get('/api/scale-center/products', { ...scWindowParams(), limit: 20, offset: 0 }),
      api.get('/api/scale-center/totals', scWindowParams()),
    ]);
    scState.products = r.products; scState.meta = r; scState.totals = totals;
    UI.setAssistantContext({ page: 'scale-center', window: r.window?.label || null, productCount: totals?.productCount ?? null });
  } catch (err) {
    scState.error = err.message || 'تعذّر تحميل مركز التوسّع.';
  }
  scState.loading = false;
  scRenderShell(panel);
}

async function scLoadMore() {
  if (!scState.meta?.hasMore) return;
  const btn = $('scLoadMore'); if (btn) btn.disabled = true;
  try {
    const r = await api.get('/api/scale-center/products', { ...scWindowParams(), limit: 20, offset: scState.products.length });
    scState.products = scState.products.concat(r.products);
    scState.meta = { ...scState.meta, hasMore: r.hasMore, offset: r.offset };
  } catch (err) { UI.toast(err.message, 'error'); }
  scRenderShell($('ambSecPanel'));
}

const SC_STATE_AR = {
  ELIGIBLE_FOR_SCALE: ['مؤهل للتوسع', 'green'], ELIGIBLE_FOR_BUMP: ['مؤهل لزيادة الميزانية', 'blue'],
  NEEDS_MORE_DATA: ['يحتاج بيانات أكثر', 'amber'], MONITORING: ['تحت المراقبة', 'gray'],
  DATA_QUALITY_BLOCKED: ['محظور — جودة البيانات', 'red'], NOT_ELIGIBLE: ['غير مؤهل حاليًا', 'gray'],
};

function scKpiBar(totals) {
  if (!totals) return '';
  const { spend, orders, cpa, ctr, cr, revenue, productCount } = totals;
  const cards = [
    ['إجمالي الإنفاق', fmtEGP(spend)], ['إجمالي الطلبات (Easy Orders)', fmtNum(orders)],
    ['متوسط CPA', cpa != null ? fmtEGP(cpa) : '—'], ['متوسط CTR', ctr != null ? fmtPct(ctr) : '—'],
    ['معدل التحويل CR', cr != null ? fmtPct(cr) : '—'], ['إجمالي الإيرادات (Easy Orders)', fmtEGP(revenue)],
  ];
  return `<div class="amb-kpis">${cards.map(([l, v]) => `<div class="amb-kpi"><div class="k-top"><span class="k-label">${E(l)}</span></div><div class="k-val">${v}</div></div>`).join('')}</div>
    <div class="faint" style="font-size:11px; margin-top:6px;">مجمّعة على ${fmtNum(productCount)} منتج مكتشف (كل المنتجات المرتبطة بحملات حقيقية) — مش بس المحمّل على الصفحة.</div>`;
}

function scFilterCounts(products) {
  const c = { all: products.length, ELIGIBLE_FOR_SCALE: 0, ELIGIBLE_FOR_BUMP: 0, MONITORING: 0, NOT_ELIGIBLE: 0 };
  for (const p of products) {
    const s = p.eligibility.state;
    if (s === 'ELIGIBLE_FOR_SCALE') c.ELIGIBLE_FOR_SCALE++;
    else if (s === 'ELIGIBLE_FOR_BUMP') c.ELIGIBLE_FOR_BUMP++;
    else if (s === 'NOT_ELIGIBLE' || s === 'DATA_QUALITY_BLOCKED') c.NOT_ELIGIBLE++;
    else c.MONITORING++;
  }
  return c;
}

function scRenderShell(panel) {
  if (scState.loading) { panel.innerHTML = '<div class="amb-loading">جارِ التحميل…</div>'; return; }
  if (scState.error) {
    panel.innerHTML = `<div class="amb-panel amb-empty">⚠️ ${E(scState.error)}</div>
      <div class="toolbar" style="margin-top:12px;"><button class="amb-btn" id="scRetry">إعادة المحاولة</button></div>`;
    $('scRetry').onclick = () => scLoadProducts(panel);
    return;
  }
  const w = scState.meta?.window;
  const counts = scFilterCounts(scState.products);
  const FILTERS = [
    ['all', `كل المنتجات (${counts.all})`], ['ELIGIBLE_FOR_SCALE', `مؤهل للتوسع (${counts.ELIGIBLE_FOR_SCALE})`],
    ['ELIGIBLE_FOR_BUMP', `Bump (${counts.ELIGIBLE_FOR_BUMP})`], ['MONITORING', `تحت المراقبة (${counts.MONITORING})`],
    ['NOT_ELIGIBLE', `غير مؤهل حاليًا (${counts.NOT_ELIGIBLE})`],
  ];
  let list = scState.products;
  if (scState.filter !== 'all') {
    list = list.filter((p) => {
      const s = p.eligibility.state;
      if (scState.filter === 'NOT_ELIGIBLE') return s === 'NOT_ELIGIBLE' || s === 'DATA_QUALITY_BLOCKED';
      if (scState.filter === 'MONITORING') return !['ELIGIBLE_FOR_SCALE', 'ELIGIBLE_FOR_BUMP', 'NOT_ELIGIBLE', 'DATA_QUALITY_BLOCKED'].includes(s);
      return s === scState.filter;
    });
  }
  if (scState.search.trim()) {
    const q = scState.search.trim().toLowerCase();
    list = list.filter((p) => (p.productName || '').toLowerCase().includes(q));
  }
  // Highest real Easy Orders count (for the currently-selected window) first
  // — the user explicitly wants the product actively pulling the most
  // orders right now on top, not whatever order discoverRelevantProductIds
  // happened to return. A product with no orders data (null) sorts last,
  // never treated as a fabricated 0 ahead of a genuine low-but-real count.
  list = [...list].sort((a, b) => {
    const oa = a.easyOrders?.orders, ob = b.easyOrders?.orders;
    if (oa == null && ob == null) return 0;
    if (oa == null) return 1;
    if (ob == null) return -1;
    return ob - oa;
  });

  panel.innerHTML = `
    <div class="amb-panel" style="margin-bottom:14px;">
      <div class="amb-fgrp">
        <span class="fl">الفترة</span>
        ${SCALE_WINDOWS.map((wc) => `<button class="amb-fbtn ${scState.window === wc.key ? 'active' : ''}" data-scwin="${wc.key}">${E(wc.label)}</button>`).join('')}
        <button class="amb-fbtn ${scState.window === 'custom' ? 'active' : ''}" data-scwin="custom">فترة مخصصة</button>
      </div>
      ${scState.window === 'custom' ? `<div class="toolbar" style="margin-top:8px;">
        <input type="date" class="amb-input" id="scCustomFrom" value="${E(scState.customFrom || '')}" />
        <input type="date" class="amb-input" id="scCustomTo" value="${E(scState.customTo || '')}" />
        <button class="amb-btn sm" id="scCustomApply">تطبيق</button>
      </div>` : ''}
      ${w ? `<div class="faint" style="font-size:12px; margin-top:6px;">الفترة المستخدمة في هذا التحليل: من ${E(w.from)} إلى ${E(w.to)}${scState.meta?.total ? ` · ${scState.meta.total} منتج مكتشف${scState.meta.hasMore || scState.products.length < scState.meta.total ? ` (${scState.products.length} محمّل)` : ''}` : ''}</div>` : ''}
    </div>

    ${scKpiBar(scState.totals)}

    <div class="amb-panel" style="margin-top:14px; margin-bottom:14px;">
      <div class="amb-fgrp">${FILTERS.map(([k, l]) => `<button class="amb-fbtn ${scState.filter === k ? 'active' : ''}" data-scfilter="${k}">${E(l)}</button>`).join('')}</div>
      <input class="amb-input" id="scSearch" placeholder="ابحث عن منتج..." value="${E(scState.search)}" style="margin-top:8px; max-width:320px;" />
    </div>

    <div id="scList">${list.length ? list.map(scProductRowHtml).join('') : '<div class="amb-panel amb-empty">مفيش منتجات مطابقة للفلتر الحالي.</div>'}</div>
    ${scState.meta?.hasMore ? `<div class="toolbar" style="margin-top:12px; justify-content:center;"><button class="amb-btn" id="scLoadMore">تحميل المزيد (${scState.meta.total - scState.products.length} متبقي)</button></div>` : ''}
  `;

  panel.querySelectorAll('[data-scwin]').forEach((b) => { b.onclick = () => { scState.window = b.dataset.scwin; if (scState.window !== 'custom') scLoadProducts(panel); else scRenderShell(panel); }; });
  const applyBtn = $('scCustomApply');
  if (applyBtn) applyBtn.onclick = () => {
    scState.customFrom = $('scCustomFrom').value; scState.customTo = $('scCustomTo').value;
    if (!scState.customFrom || !scState.customTo) { UI.toast('حدد تاريخ البداية والنهاية.', 'error'); return; }
    scLoadProducts(panel);
  };
  panel.querySelectorAll('[data-scfilter]').forEach((b) => { b.onclick = () => { scState.filter = b.dataset.scfilter; scRenderShell(panel); }; });
  const search = $('scSearch');
  if (search) { let t = null; search.oninput = () => { scState.search = search.value; clearTimeout(t); t = setTimeout(() => scRenderShell(panel), 200); }; }
  const loadMore = $('scLoadMore'); if (loadMore) loadMore.onclick = scLoadMore;

  list.forEach((p) => scWireProductRow(panel, p));
}

function scGovRow(g) {
  return `<div class="sc-gov-row"><span>${E(g.governorate)}</span><span>${fmtNum(g.orders)} طلب</span></div>`;
}

function scProductRowHtml(p) {
  const [stateLabel, tone] = SC_STATE_AR[p.eligibility.state] || [p.eligibility.state, 'gray'];
  const cr = p.businessConversionRate;
  const crText = cr?.dataState === 'AVAILABLE' ? fmtPct(cr.value) : '—';
  const m = p.meta || {}; const eo = p.easyOrders || {};
  const campaignCount = (p.campaigns || []).length;
  return `
  <div class="amb-panel sc-row" id="scRow-${p.productId}" style="margin-bottom:12px;">
    <div class="sc-row-head">
      <div class="sc-row-title">
        <div class="sc-thumb-wrap" data-sc-thumb="${p.productId}" title="اضغط لرفع صورة المنتج">
          ${p.image ? `<img src="${E(p.image)}" class="sc-thumb" />` : '<div class="sc-thumb sc-thumb-empty">📦</div>'}
        </div>
        <input type="file" data-sc-thumb-input="${p.productId}" accept="image/*" style="display:none;" />
        <div style="min-width:0;">
          <div style="font-weight:800;">${E(p.productName)}</div>
          <div class="faint" style="font-size:11px;">#${p.productId}${campaignCount ? ` · ${campaignCount} حملة مرتبطة (التفاصيل تحت)` : ' · مفيش حملة مرتبطة'}</div>
        </div>
      </div>
      ${badge(stateLabel, tone)}
    </div>

    <div class="sc-row-blocks sc-row-blocks-3">
      <div class="sc-block">
        <div class="section-title" style="margin-top:0; font-size:12px;">Meta Ads</div>
        <div class="sc-metric-grid">
          <div>Spend: ${fmtEGP(m.spend)}</div><div>Purchases: ${fmtNum(m.purchases)}</div><div>CPA: ${m.cpa != null ? fmtEGP(m.cpa) : '—'}</div>
          <div>Impressions: ${fmtNum(m.impressions)}</div><div>CTR: ${m.ctr != null ? fmtPct(m.ctr) : '—'}</div><div>CPC: ${m.cpc != null ? fmtEGP(m.cpc) : '—'}</div>
          <div>CPM: ${m.cpm != null ? fmtEGP(m.cpm) : '—'}</div><div>LPV: ${fmtNum(m.landingPageViews)}</div>
          <div style="font-weight:700;">CR: ${crText}${cr?.suspicious ? ' ⚠️' : ''}</div>
        </div>
        ${cr?.suspicious ? `<div class="faint" style="font-size:11px; margin-top:6px; color:#c07a00;">⚠️ ${E(cr.suspiciousReason)}</div>` : ''}
      </div>
      <div class="sc-block">
        <div class="section-title" style="margin-top:0; font-size:12px;">Easy Orders — مبيعات المنتج</div>
        <div class="sc-metric-grid">
          <div>Orders: ${fmtNum(eo.orders)}</div><div>Confirmed: ${fmtNum(eo.confirmed)}</div><div>Delivered: ${fmtNum(eo.delivered)}</div>
        </div>
        ${p.governoratesTop3?.length ? `<div class="sc-gov-mini"><div class="faint" style="font-size:11px; margin:6px 0 2px;">📍 أعلى المحافظات</div>${p.governoratesTop3.map(scGovRow).join('')}</div>` : ''}
      </div>
      <div class="sc-block sc-block-intel">
        <div class="section-title" style="margin-top:0; font-size:12px;">🧠 التشخيص</div>
        ${p.eligibility.reasons?.length ? `<div class="sc-reasons" style="font-size:11px;">${p.eligibility.reasons.map((r) => `<div>${r.startsWith('⚠️') ? '' : '✓ '}${E(r)}</div>`).join('')}</div>` : '<div class="faint" style="font-size:11px;">لا يوجد تشخيص إضافي دلوقتي.</div>'}
        ${p.dataQuality?.status === 'DECISION_BLOCKED_DATA_QUALITY' ? `<div class="sc-reasons" style="font-size:11px; margin-top:6px; color:#c62828;">${p.dataQuality.criticalFailures.map((c) => `<div>⛔ ${E(c.reason)}</div>`).join('')}</div>` : ''}
      </div>
    </div>

    <div class="toolbar sc-row-actions">
      <button class="amb-btn sm" data-sc-details="${p.productId}">عرض التفاصيل</button>
      <button class="amb-btn sm primary ${p.eligibility.canScale ? '' : 'sc-inert'}" data-sc-scale="${p.productId}">🟢 Scale (اسكيل)</button>
      <button class="amb-btn sm blue ${p.eligibility.canBump ? '' : 'sc-inert'}" data-sc-bump="${p.productId}">🔵 Bump (بامب)</button>
    </div>
    <div id="scBumpPanel-${p.productId}"></div>
    <div id="scDetailsPanel-${p.productId}"></div>
  </div>`;
}

function scGovFullRow(g) {
  return `<tr><td>${E(g.governorate)}</td><td>${fmtNum(g.orders)}</td><td>${fmtNum(g.confirmed)}</td><td>${fmtNum(g.delivered)}</td><td>${fmtNum(g.returned)}</td><td>${E(g.status || '—')}</td></tr>`;
}

/** Real, full detail view — every field getScaleCenterProduct() already returns but the compact row doesn't show: every real linked campaign, the FULL governorate breakdown (not just top 3), every data-quality check (not just failures), and the real Bump ad-set evaluation. Toggle in place, never a separate page — nothing here is re-fetched, it's the exact same row data already loaded. */
function scToggleDetails(p) {
  const el = $(`scDetailsPanel-${p.productId}`);
  if (!el) return;
  if (el.dataset.open === '1') { el.innerHTML = ''; el.dataset.open = '0'; return; }
  el.dataset.open = '1';
  UI.setAssistantContext({ page: 'scale-center', productId: p.productId, productName: p.productName, window: p.window?.label || null });
  const checksHtml = (p.dataQuality?.checks || []).map((c) => `<div>${c.ok ? '✅' : (c.severity === 'CRITICAL' ? '⛔' : '⚠️')} ${E(c.name)}${c.reason ? ` — ${E(c.reason)}` : ''}</div>`).join('');
  const campaignsHtml = (p.campaigns || []).length
    ? `<div class="sc-table-wrap"><table class="sc-detail-table"><thead><tr><th>الحملة</th><th>ID</th><th>مصدر الربط</th></tr></thead><tbody>${p.campaigns.map((c) => `<tr><td>${E(c.name)}</td><td class="faint">${E(c.id)}</td><td>${c.via === 'LAUNCH' ? 'رفع كامبين' : 'ربط يدوي/AI'}</td></tr>`).join('')}</tbody></table></div>`
    : '<div class="faint">مفيش حملة مرتبطة.</div>';
  const govHtml = (p.governoratesAll || []).length
    ? `<div class="sc-table-wrap"><table class="sc-detail-table"><thead><tr><th>المحافظة</th><th>طلبات</th><th>مؤكد</th><th>تسليم</th><th>مرتجع</th><th>الحالة</th></tr></thead><tbody>${p.governoratesAll.map(scGovFullRow).join('')}</tbody></table></div>`
    : '<div class="faint">مفيش بيانات محافظات كافية.</div>';
  const bumpHtml = (p.bump?.adSets || []).length
    ? p.bump.adSets.map((a) => `<div class="sc-adset-row">Ad Set: <b>${E(a.adSetName)}</b> (${E(a.campaignName)}) — ميزانية ${fmtEGP(a.currentBudget)}، CPA ${a.cpa != null ? fmtEGP(a.cpa) : '—'}، الحالة: ${E(a.verdict)}${a.verdictReason ? ` — ${E(a.verdictReason)}` : ''}</div>`).join('')
    : `<div class="faint">${E(p.bump?.reason || 'مفيش Ad Set قابل للتقييم.')}</div>`;
  el.innerHTML = `
    <div class="sc-details-box">
      <div class="section-title" style="margin-top:0;">الحملات المرتبطة</div>${campaignsHtml}
      <div class="section-title">بوابة جودة البيانات (${E(p.dataQuality?.status || '—')})</div>${checksHtml}
      <div class="section-title">الجمهور (العمر والنوع) — Meta</div>
      <div id="scAudience-${p.productId}" class="faint">⏳ جارِ التحميل من Meta…</div>
      <div class="section-title">كل المحافظات</div>${govHtml}
      <div class="section-title">تقييم Bump على مستوى الـ Ad Sets</div>${bumpHtml}
    </div>`;
  scLoadAudience(p);
}

const SC_GENDER_AR = { male: 'رجالة', female: 'بنات', unknown: 'غير معروف' };
/** Real Meta-attributed age/gender breakdown, fetched on-demand only when a product's details panel opens — a live Meta Insights call per row would make the whole list far too slow. */
async function scLoadAudience(p) {
  const el = $(`scAudience-${p.productId}`);
  if (!el) return;
  try {
    const r = await api.get(`/api/scale-center/products/${p.productId}/audience`, scWindowParams());
    if (!r.available || (!r.age.length && !r.gender.length)) {
      el.innerHTML = `<div class="faint">${E(r.reason || 'مفيش بيانات جمهور كافية من Meta لهذه الفترة.')}</div>`;
      return;
    }
    const ageHtml = r.age.length
      ? `<div class="sc-table-wrap"><table class="sc-detail-table"><thead><tr><th>الفئة العمرية</th><th>مشتريات</th><th>صرف</th><th>CPA</th></tr></thead><tbody>${r.age.map((a) => `<tr><td>${E(a.value)}</td><td>${fmtNum(a.purchases)}</td><td>${fmtEGP(a.spend)}</td><td>${a.cpa != null ? fmtEGP(a.cpa) : '—'}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="faint">مفيش تقسيم عمري متاح من Meta لهذه الفترة.</div>';
    const genderHtml = r.gender.length
      ? `<div class="sc-table-wrap"><table class="sc-detail-table"><thead><tr><th>النوع</th><th>مشتريات</th><th>صرف</th><th>CPA</th></tr></thead><tbody>${r.gender.map((g) => `<tr><td>${E(SC_GENDER_AR[g.value] || g.value)}</td><td>${fmtNum(g.purchases)}</td><td>${fmtEGP(g.spend)}</td><td>${g.cpa != null ? fmtEGP(g.cpa) : '—'}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="faint">مفيش تقسيم نوع متاح من Meta لهذه الفترة.</div>';
    const topAge = r.age[0]; // arrays already sorted by purchases desc
    const topGender = r.gender[0];
    el.innerHTML = `
      ${topAge || topGender ? `<div style="font-weight:700; margin-bottom:8px;">أكتر شريحة بتشتري: ${topAge ? `عمر ${E(topAge.value)}` : ''}${topAge && topGender ? ' · ' : ''}${topGender ? E(SC_GENDER_AR[topGender.value] || topGender.value) : ''}</div>` : ''}
      ${r.sampleWarning ? `<div class="faint" style="color:#c07a00; margin-bottom:8px;">⚠️ ${E(r.sampleWarning)}</div>` : ''}
      <div class="sc-audience-grid">
        <div><div class="faint" style="margin-bottom:4px;">حسب العمر</div>${ageHtml}</div>
        <div><div class="faint" style="margin-bottom:4px;">حسب النوع</div>${genderHtml}</div>
      </div>`;
  } catch (err) {
    el.innerHTML = `<div class="faint">⚠️ ${E(err.message)}</div>`;
  }
}

function scWireProductRow(panel, p) {
  const row = $(`scRow-${p.productId}`);
  if (!row) return;
  row.querySelector('[data-sc-details]').onclick = () => scToggleDetails(p);
  const scaleBtn = row.querySelector('[data-sc-scale]');
  if (scaleBtn) scaleBtn.onclick = () => { if (p.eligibility.canScale) scRunScale(p); else UI.toast(p.eligibility.reasons?.[0] || 'المنتج ده مش مؤهل للتوسع دلوقتي.', 'error'); };
  const bumpBtn = row.querySelector('[data-sc-bump]');
  if (bumpBtn) bumpBtn.onclick = () => { if (p.eligibility.canBump) scOpenBumpPanel(p); else UI.toast(p.bump?.reason || 'مفيش Ad Set مؤهل لزيادة الميزانية دلوقتي.', 'error'); };
  const thumbWrap = row.querySelector('[data-sc-thumb]');
  const thumbInput = row.querySelector('[data-sc-thumb-input]');
  if (thumbWrap && thumbInput) {
    thumbWrap.onclick = () => thumbInput.click();
    thumbInput.onchange = () => scUploadProductImage(p, thumbInput.files?.[0]);
  }
}

/** Manual image upload for one product — the fallback path when EasyOrders' own catalog can't supply a real photo automatically (rate-limited, wrong store, no name match). Raw binary POST, same convention as the video uploader. */
async function scUploadProductImage(p, file) {
  if (!file) return;
  if (!file.type.startsWith('image/')) { UI.toast('لازم تختار صورة.', 'error'); return; }
  try {
    const res = await fetch(`/api/ai-media-buyer/products/by-catalog/${p.productId}/manual-image`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': file.type }, body: file,
    });
    const j = await res.json().catch(() => null);
    if (!res.ok) throw new Error(j?.message || `فشل رفع الصورة (HTTP ${res.status}).`);
    p.image = j.imageUrl + `?t=${Date.now()}`; // cache-bust so the just-uploaded image shows immediately, not a stale 404
    const thumbWrap = $(`scRow-${p.productId}`)?.querySelector('[data-sc-thumb]');
    if (thumbWrap) thumbWrap.innerHTML = `<img src="${E(p.image)}" class="sc-thumb" />`;
    UI.toast('✅ اتحفظت الصورة');
  } catch (err) { UI.toast(err.message, 'error'); }
}

/** Real reuse of the EXISTING product-decision → approve → execution-plan → execute pipeline (the exact same one مركز القرار الذكي's Action Plan already uses) — never a second Scale execution path. Stops before any real Meta write; hands off to the real Launch Builder as a paused draft. */
async function scRunScale(p) {
  try {
    UI.toast('جارِ تجهيز قرار Scale…');
    const { recommendation } = await api.post(`/api/ai-media-buyer/product-decision/${p.productId}`, {});
    await api.post(`/api/ai-media-buyer/decision-center/${recommendation.id}/approve`, {});
    const plan = await api.get(`/api/ai-media-buyer/decision-center/${recommendation.id}/execution-plan`);
    if (plan.actionKind !== 'LAUNCH_BUILDER_PREFILL') { UI.toast('القرار الحالي مش Scale — راجعه في مركز القرار الذكي.', 'error'); return; }
    const ok = await UI.confirmModal({
      title: 'تجهيز Scale — مسودة كامبين جديدة',
      message: `${plan.summary}\n\nهيتفتح "رفع الكامبين" بمسودة معبّأة (فيسبوك). لسه هتراجع وتضغط نشر بنفسك — مفيش نشر تلقائي على Meta.`,
      confirmLabel: '🟢 تجهيز Scale',
    });
    if (!ok) return;
    const result = await api.post(`/api/ai-media-buyer/decision-center/${recommendation.id}/execute`, { confirmRealExecution: true });
    if (!result.ok || !result.prefill) { UI.toast(result.message || 'تعذّر تجهيز المسودة.', 'error'); return; }
    launchState.productId = result.prefill.productId || p.productId;
    launchState.productName = p.productName;
    launchState.step = 1;
    launchState._prefillWinners = {
      creative: result.prefill.winningCreative, hook: result.prefill.winningHook, angle: result.prefill.winningAngle,
      primaryText: result.prefill.winningPrimaryText, headline: result.prefill.winningHeadline,
      segment: result.prefill.winningSegment, governorate: result.prefill.winningGovernorate,
    };
    if (result.prefill.pixelId) { launchState.pixelId = result.prefill.pixelId; launchState.pixelName = result.prefill.pixelName; launchState.conversionEvent = result.prefill.conversionEvent || 'PURCHASE'; }
    if (result.prefill.pageId) { launchState.pageId = result.prefill.pageId; launchState.pageName = result.prefill.pageName; }
    if (result.prefill.instagramId) { launchState.instagramId = result.prefill.instagramId; launchState.instagramUsername = result.prefill.instagramUsername; }
    if (result.prefill.targeting) launchState.targeting = result.prefill.targeting;
    location.hash = 'launch';
    UI.toast('✅ اتفتحت مسودة "رفع الكامبين" — راجع كل خطوة قبل النشر.');
  } catch (err) { UI.toast(err.message, 'error'); }
}

/** Real interactive Bump — user picks the percentage, sees the REAL Current→Proposed preview (budgetBumpEngine.js's own computeBumpedBudget), then "تجهيز الزيادة" persists a PENDING AmbRecommendation through the existing on-demand endpoint. No real budget change here — approval/execution still goes through the untouched executor.js pipeline. */
async function scOpenBumpPanel(p) {
  const adSet = p.bump?.adSets?.find((a) => a.verdict === 'BUMP' && a.canEvaluateBump) || p.bump?.adSets?.[0];
  if (!adSet) { UI.toast('مفيش Ad Set مؤهل دلوقتي.', 'error'); return; }
  const el = $(`scBumpPanel-${p.productId}`);
  if (!el) return;
  el.innerHTML = '<div class="amb-loading" style="margin-top:8px;">جارِ التحميل…</div>';
  scState.bumpPanel = { productId: p.productId, adSetId: adSet.adSetId, pct: 25, customPct: '' };
  await scRenderBumpPanel(p, adSet);
}

async function scRenderBumpPanel(p, adSet) {
  const el = $(`scBumpPanel-${p.productId}`);
  if (!el || !scState.bumpPanel) return;
  const bp = scState.bumpPanel;
  let preview;
  try {
    preview = await api.get('/api/scale-center/bump-preview', { adSetId: bp.adSetId, pct: bp.pct });
  } catch (err) { el.innerHTML = `<div class="amb-panel amb-empty" style="margin-top:8px;">⚠️ ${E(err.message)}</div>`; return; }
  const PCTS = [10, 25, 50];
  el.innerHTML = `
    <div class="amb-panel" style="margin-top:10px; background:var(--amb-surface-2);">
      <div class="section-title" style="margin-top:0;">رفع ميزانية الحملة الحالية (Bump)</div>
      <div class="faint" style="font-size:12px;">Campaign: ${E(preview.campaignName || preview.campaignId)} · Ad Set: ${E(preview.adSetName || preview.adSetId)}</div>
      <div class="sc-metric-grid" style="margin-top:6px;">
        <div>الميزانية الحالية: ${fmtEGP(preview.currentBudget)}</div><div>CPA: ${preview.cpa != null ? fmtEGP(preview.cpa) : '—'}</div>
        <div>Purchases: ${fmtNum(preview.purchases)}</div><div>Spend: ${fmtEGP(preview.spend)}</div>
      </div>
      <div class="amb-fgrp" style="margin-top:10px;">${PCTS.map((pc) => `<button class="amb-fbtn ${bp.pct === pc ? 'active' : ''}" data-scbumppct="${pc}">+${pc}%</button>`).join('')}
        <button class="amb-fbtn ${bp.pct === 'custom' ? 'active' : ''}" data-scbumppct="custom">مخصص</button></div>
      ${bp.pct === 'custom' ? `<input type="number" class="amb-input" id="scBumpCustomPct" placeholder="نسبة الزيادة %" value="${E(bp.customPct)}" style="max-width:160px; margin-top:6px;" />` : ''}
      <div style="margin-top:10px; font-weight:700;">${fmtEGP(preview.currentBudget)} ← ${preview.proposedBudget != null ? fmtEGP(preview.proposedBudget) : '—'}</div>
      ${preview.verdict !== 'BUMP' ? `<div class="faint" style="font-size:11px; color:#c62828; margin-top:4px;">${E(preview.verdictReason || 'مش متاح تجهيز الزيادة دلوقتي.')}</div>` : ''}
      <div class="toolbar" style="margin-top:10px;">
        <button class="amb-btn sm primary" id="scBumpPrepare" ${preview.verdict === 'BUMP' ? '' : 'disabled'}>تجهيز الزيادة</button>
        <button class="amb-btn sm ghost" id="scBumpCancel">إلغاء</button>
      </div>
    </div>`;
  el.querySelectorAll('[data-scbumppct]').forEach((b) => { b.onclick = () => {
    const v = b.dataset.scbumppct;
    scState.bumpPanel.pct = v === 'custom' ? 'custom' : Number(v);
    if (v !== 'custom') scRenderBumpPanel(p, adSet); else { const cur = $(`scBumpPanel-${p.productId}`); if (cur) scRenderBumpPanel(p, adSet); }
  }; });
  const customInput = $('scBumpCustomPct');
  if (customInput) customInput.onchange = () => { const n = Number(customInput.value); if (n > 0) { scState.bumpPanel.pct = n; scRenderBumpPanel(p, adSet); } };
  $('scBumpCancel').onclick = () => { scState.bumpPanel = null; el.innerHTML = ''; };
  const prepareBtn = $('scBumpPrepare');
  if (prepareBtn) prepareBtn.onclick = async () => {
    try {
      const r = await api.post('/api/scale-center/bump-prepare', { adSetId: bp.adSetId, pct: bp.pct === 'custom' ? Number(bp.customPct) : bp.pct });
      UI.toast(r.ok ? '✅ تم تجهيز الزيادة — راجعها في مركز القرار الذكي للموافقة.' : 'تعذّر التجهيز.', r.ok ? undefined : 'error');
      scState.bumpPanel = null; el.innerHTML = '';
    } catch (err) { UI.toast(err.message, 'error'); }
  };
}

async function renderClone(panel) {
  if (cloneState.poll) { clearInterval(cloneState.poll); cloneState.poll = null; }
  panel.innerHTML = `<div id="ambCloneRecent"></div><div id="ambCloneBody"><div class="amb-loading">جارِ التحميل…</div></div>`;
  renderCloneRecent();
  await renderCloneStep();
}

async function renderCloneRecent() {
  const el = $('ambCloneRecent');
  if (!el) return;
  let list = [];
  try { list = await api.get('/api/ai-media-buyer/clone/batches?limit=8'); } catch { /* ignore */ }
  if (!list.length) { el.innerHTML = ''; return; }
  el.innerHTML = `
    <div class="amb-panel" style="margin-bottom:16px;">
      <div class="section-title" style="margin-top:0;">دفعات الاستنساخ الأخيرة</div>
      <div class="amb-clone-recent">
        ${list.map((b) => {
          const [t, tone] = CLONE_BATCH_AR[b.status] || [b.status, 'gray'];
          return `<button class="amb-clone-recent-row" data-batch="${E(b.batchId)}">
            <span class="r-main">${E(b.sourceAccountName || b.sourceAccountId)} → ${b.destinationCount} حساب</span>
            <span class="r-sub">${b.campaignCount} حملة · ${b.totalCopies} نسخة · ${fmtDT(b.createdAt)}</span>
            ${badge(t, tone)}
            <span class="r-jobs">${b.jobs.activated}/${b.jobs.total} مُفعّلة${b.jobs.failed ? ` · ${b.jobs.failed} فشل` : ''}${b.jobs.blocked ? ` · ${b.jobs.blocked} محجوب` : ''}</span>
          </button>`;
        }).join('')}
      </div>
    </div>`;
  el.querySelectorAll('[data-batch]').forEach((b) => {
    b.onclick = () => { cloneState.batchId = b.dataset.batch; cloneState.step = 6; renderCloneStep(); };
  });
}

function cloneStepper() {
  const steps = ['الحساب المصدر', 'اختيار الحملات', 'حساب الوجهة', 'مراجعة ونسخ'];
  return `<div class="amb-steps">${steps.map((s, i) => `
    <div class="amb-step ${cloneState.step === i + 1 ? 'active' : cloneState.step > i + 1 ? 'done' : ''}">
      <span class="n">${cloneState.step > i + 1 ? '✓' : i + 1}</span><span class="l">${E(s)}</span>
    </div>`).join('<span class="amb-step-sep"></span>')}</div>`;
}

async function renderCloneStep() {
  const body = $('ambCloneBody');
  if (!body) return;
  body.innerHTML = '<div class="amb-loading">جارِ التحميل…</div>';
  try {
    if (cloneState.step === 6 || cloneState.step === 5) return renderCloneResult(body);
    if (cloneState.step === 1) return renderCloneFrom(body);
    if (cloneState.step === 2) return renderCloneCampaigns(body);
    if (cloneState.step === 3) return renderCloneTo(body);
    if (cloneState.step === 4) return renderCloneReview(body);
  } catch (err) {
    body.innerHTML = `<div class="amb-panel amb-empty">⚠️ ${E(err.message || err)}</div>
      <div class="toolbar" style="margin-top:12px;"><button class="amb-btn" id="ambCloneRetry">إعادة المحاولة</button></div>`;
    const r = $('ambCloneRetry'); if (r) r.onclick = () => renderCloneStep();
  }
}

function cloneNav(backStep, nextStep, nextLabel, nextEnabled) {
  return `<div class="amb-wizard-nav">
    ${backStep ? `<button class="amb-btn ghost" id="ambCloneBack">رجوع</button>` : '<span></span>'}
    <button class="amb-btn primary" id="ambCloneNext" ${nextEnabled ? '' : 'disabled'}>${E(nextLabel)}</button>
  </div>`;
}
function wireCloneNav(backStep, onNext) {
  const b = $('ambCloneBack'); if (b) b.onclick = () => { cloneState.step = backStep; renderCloneStep(); };
  const n = $('ambCloneNext'); if (n) n.onclick = onNext;
}

// ---- Step 1 · FROM ACCOUNT ----
async function renderCloneFrom(body) {
  if (!cloneState.accounts) {
    const r = await api.get('/api/ai-media-buyer/clone/accounts');
    cloneState.accounts = r.accounts || [];
    if (!cloneState.sourceId && r.selectedAdAccountId) cloneState.sourceId = (isViewOnly() ? state.account : r.selectedAdAccountId);
  }
  const accts = (cloneState.accounts || []).filter((a) => cloneAcctInBiz(a, cloneState.srcBiz));
  body.innerHTML = `
    ${cloneStepper()}
    <div class="amb-panel">
      <div class="section-title" style="margin-top:0;">من أي حساب إعلاني تنسخ؟</div>
      <div class="faint" style="font-size:12px; margin-bottom:12px;">اختر Business Portfolio ثم حساب مصدر واحد. لن يتم تعديل أي حاجة في هذا الحساب.</div>
      ${cloneBizSelect('ambCloneSrcBiz', cloneState.srcBiz)}
      ${accts.length ? `<div class="amb-radio-list">${accts.map((a) => `
        <label class="amb-radio-row ${cloneState.sourceId === a.id ? 'sel' : ''}">
          <input type="radio" name="ambCloneSrc" value="${E(a.id)}" ${cloneState.sourceId === a.id ? 'checked' : ''} />
          <span class="rr-main">${E(a.name || a.id)}</span>
          <span class="rr-sub">${E(a.id)}${a.currency ? ` · ${E(a.currency)}` : ''}${a.timezoneName ? ` · ${E(a.timezoneName)}` : ''}${a.businessName ? ` · 🏢 ${E(a.businessName)}` : ''}${Number(a.accountStatus) !== 1 ? ' · <b style="color:var(--amb-red)">غير نشط</b>' : ''}</span>
        </label>`).join('')}</div>` : '<div class="amb-empty">مفيش حسابات إعلانية في هذا الاختيار.</div>'}
    </div>
    ${cloneNav(0, 2, 'التالي: اختيار الحملات', !!cloneState.sourceId)}`;
  const sb = $('ambCloneSrcBiz');
  if (sb) sb.onchange = () => { cloneState.srcBiz = sb.value; renderCloneStep(); };
  body.querySelectorAll('input[name="ambCloneSrc"]').forEach((r) => {
    r.onchange = () => {
      if (cloneState.sourceId !== r.value) { cloneState.campaignsForAccount = null; cloneState.selected = new Set(); }
      cloneState.sourceId = r.value;
      cloneState.dests = new Set([...cloneState.dests].filter((d) => d !== r.value));
      renderCloneStep();
    };
  });
  wireCloneNav(0, () => { if (cloneState.sourceId) { cloneState.step = 2; renderCloneStep(); } });
}

// ---- Step 2 · SELECT CAMPAIGNS ----
// ---- Step 2 · CHOOSE CAMPAIGNS ----
// Frontend-only table UX: smart default sort (ACTIVE first, then purchases
// DESC, then CPA ASC), status/perf filters, name search, and a "best
// performing" quick filter. Nothing about clone/schedule/approval/preflight/
// execution logic changes — this only re-orders and hides rows in the view.
const CLONE_CAMP_FILTER_DEFAULT = () => ({ status: 'all', perf: 'all', sort: 'orders_desc', q: '', best: false });

// Issue 2: the clone table must show ONE explicit reporting period. Same list the
// backend accepts (resolveClonePeriod). Default = last7 (آخر 7 أيام).
const CLONE_PERIODS = [
  { k: 'today',    label: 'اليوم' },
  { k: 'yesterday',label: 'أمس' },
  { k: 'last7',    label: 'آخر 7 أيام' },
  { k: 'last14',   label: 'آخر 14 يوم' },
  { k: 'last30',   label: 'آخر 30 يوم' },
  { k: 'custom',   label: 'مخصص' },
];
const clonePeriodLabel = (k) => (CLONE_PERIODS.find((p) => p.k === k) || CLONE_PERIODS[2]).label;
const clonePeriodQS = () => {
  const k = cloneState.campPeriod || 'last7';
  if (k === 'custom' && cloneState.campCustom?.since && cloneState.campCustom?.until) {
    return `&datePreset=custom&since=${encodeURIComponent(cloneState.campCustom.since)}&until=${encodeURIComponent(cloneState.campCustom.until)}`;
  }
  return `&datePreset=${encodeURIComponent(k === 'custom' ? 'last7' : k)}`;
};
const cloneCampNum = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const cloneCampIsActive = (c) => c.status === 'ACTIVE';
const cloneCampPurch = (c) => cloneCampNum(c.purchases) || 0;

function cloneCampView(list, f) {
  const q = (f.q || '').trim().toLowerCase();
  const filtered = (list || []).filter((c) => {
    if (q && !String(c.name || '').toLowerCase().includes(q)) return false;
    if (f.best) return cloneCampIsActive(c) && cloneCampPurch(c) > 0;
    if (f.status === 'active' && !cloneCampIsActive(c)) return false;
    if (f.status === 'paused' && cloneCampIsActive(c)) return false; // "paused" = anything not ACTIVE
    if (f.perf === 'orders' && !(cloneCampPurch(c) > 0)) return false;
    if (f.perf === 'noorders' && cloneCampPurch(c) > 0) return false;
    return true;
  });
  const cpa = (c) => { const n = cloneCampNum(c.cpa); return n == null ? Infinity : n; };
  const spend = (c) => { const n = cloneCampNum(c.spend); return n == null ? -1 : n; };
  const grp = (c) => (cloneCampIsActive(c) ? 0 : 1); // ACTIVE always above PAUSED
  const byOrders = (dir) => (a, b) => grp(a) - grp(b) || dir * (cloneCampPurch(b) - cloneCampPurch(a)) || cpa(a) - cpa(b);
  const S = {
    orders_desc: byOrders(1),
    orders_asc: byOrders(-1),
    cpa_asc: (a, b) => grp(a) - grp(b) || cpa(a) - cpa(b) || cloneCampPurch(b) - cloneCampPurch(a),
    spend_desc: (a, b) => grp(a) - grp(b) || spend(b) - spend(a) || cloneCampPurch(b) - cloneCampPurch(a),
  };
  // "best performing" quick filter: purchases DESC, ties broken by CPA ASC (already ACTIVE-only)
  const bestCmp = (a, b) => cloneCampPurch(b) - cloneCampPurch(a) || cpa(a) - cpa(b);
  filtered.sort(f.best ? bestCmp : (S[f.sort] || S.orders_desc));
  return filtered;
}

async function renderCloneCampaigns(body) {
  const periodKey = cloneState.campPeriod || 'last7';
  const customReady = periodKey !== 'custom' || (cloneState.campCustom?.since && cloneState.campCustom?.until);
  const staleAccount = cloneState.campaignsForAccount !== cloneState.sourceId;
  const stalePeriod = customReady && cloneState.campaignsForPeriod !== (periodKey === 'custom'
    ? `custom:${cloneState.campCustom.since}:${cloneState.campCustom.until}` : periodKey);
  if (staleAccount || stalePeriod) {
    body.innerHTML = `${cloneStepper()}<div class="amb-panel"><div class="amb-empty">بنحمّل بيانات الأداء لفترة «${E(clonePeriodLabel(periodKey))}»…</div></div>`;
    const r = await api.get(`/api/ai-media-buyer/clone/campaigns?accountId=${encodeURIComponent(cloneState.sourceId)}${clonePeriodQS()}`);
    cloneState.campaigns = r.campaigns || [];
    cloneState.campMeta = r.period || null;
    cloneState.campPeriodLabel = r.period?.label || clonePeriodLabel(periodKey);
    cloneState.campaignsForAccount = cloneState.sourceId;
    cloneState.campaignsForPeriod = periodKey === 'custom'
      ? `custom:${cloneState.campCustom.since}:${cloneState.campCustom.until}` : periodKey;
    if (staleAccount) cloneState.campFilter = CLONE_CAMP_FILTER_DEFAULT();
  }
  if (!cloneState.campFilter) cloneState.campFilter = CLONE_CAMP_FILTER_DEFAULT();
  const list = cloneState.campaigns || [];
  const f = cloneState.campFilter;
  const perfLabel = cloneState.campPeriodLabel || clonePeriodLabel(periodKey);
  const srcName = cloneState.accounts?.find((a) => a.id === cloneState.sourceId)?.name || cloneState.sourceId;

  const active = list.filter(cloneCampIsActive).length;
  const paused = list.length - active;
  const withOrders = list.filter((c) => cloneCampPurch(c) > 0).length;

  const pill = (group, val, label) => `<button class="amb-fbtn ${f[group] === val ? 'active' : ''}" data-cf="${group}" data-cfv="${val}">${E(label)}</button>`;

  body.innerHTML = `
    ${cloneStepper()}
    <div class="amb-panel">
      <div class="section-title" style="margin-top:0;">اختر الحملات من «${E(srcName)}»</div>
      <div class="faint" style="font-size:12px; margin-bottom:10px;">اختر يدويًا الحملات اللي عايز تنسخها — مفيش أي حاجة بتتنسخ تلقائيًا. <b>للاختبار ابدأ بحملات متوقفة (Paused).</b></div>

      <div class="amb-clone-period">
        <span class="amb-clone-period-lbl">الأداء: <b>${E(perfLabel)}</b></span>
        <span class="amb-clone-period-btns">
          ${CLONE_PERIODS.map((p) => `<button class="amb-fbtn ${periodKey === p.k ? 'active' : ''}" data-cperiod="${p.k}">${E(p.label)}</button>`).join('')}
        </span>
        ${periodKey === 'custom' ? `<span class="amb-clone-custom">
          <input type="date" id="ambClonePerFrom" class="amb-input sm" value="${E(cloneState.campCustom.since || '')}" />
          <span class="faint">→</span>
          <input type="date" id="ambClonePerTo" class="amb-input sm" value="${E(cloneState.campCustom.until || '')}" />
          <button class="amb-btn sm" id="ambClonePerApply">تطبيق</button>
        </span>` : ''}
      </div>
      <div class="faint" style="font-size:11px; margin:-2px 0 10px;">الشراء + الصرف + CPA كلهم من نفس الفترة والتوقيت (Africa/Cairo) ونافذة الإسناد الموحّدة — نفس أعمدة Ads Manager.</div>

      <div class="amb-clone-summary">
        <span>شغّال: <b>${active}</b></span><span>متوقف: <b>${paused}</b></span><span>جابت أوردرات: <b>${withOrders}</b></span>
      </div>

      <div class="amb-clone-filters">
        <button class="amb-fbtn best ${f.best ? 'active' : ''}" data-cf="best">🔥 الأفضل أداءً</button>
        <span class="amb-fgrp"><span class="fl">الحالة</span>${pill('status', 'all', 'الكل')}${pill('status', 'active', 'شغال')}${pill('status', 'paused', 'متوقف')}</span>
        <span class="amb-fgrp"><span class="fl">الأداء</span>${pill('perf', 'all', 'كل الحملات')}${pill('perf', 'orders', 'جابت أوردرات')}${pill('perf', 'noorders', 'بدون أوردرات')}</span>
        <span class="amb-fgrp"><span class="fl">ترتيب</span>
          <select id="ambCloneSort" class="amb-select sm">
            <option value="orders_desc" ${f.sort === 'orders_desc' ? 'selected' : ''}>الأوردرات: الأعلى أولاً</option>
            <option value="orders_asc" ${f.sort === 'orders_asc' ? 'selected' : ''}>الأوردرات: الأقل أولاً</option>
            <option value="cpa_asc" ${f.sort === 'cpa_asc' ? 'selected' : ''}>CPA: الأقل أولاً</option>
            <option value="spend_desc" ${f.sort === 'spend_desc' ? 'selected' : ''}>الصرف: الأعلى أولاً</option>
          </select>
        </span>
        <input id="ambCloneSearch" class="amb-input sm" type="search" placeholder="ابحث باسم الحملة..." value="${E(f.q)}" />
      </div>

      <div class="toolbar" style="margin:10px 0;">
        <button class="amb-btn sm" id="ambCloneSelAll">تحديد الكل</button>
        <button class="amb-btn sm ghost" id="ambCloneSelNone">إلغاء التحديد</button>
        <span class="faint" id="ambCloneSelCount" style="font-size:12px;"></span>
      </div>

      <div id="ambCloneCampWrap"></div>
    </div>
    ${cloneNav(1, 3, 'التالي: حسابات الوجهة', cloneState.selected.size > 0)}`;

  const paint = () => {
    const view = cloneCampView(list, cloneState.campFilter);
    const visIds = new Set(view.map((c) => c.id));
    const wrap = $('ambCloneCampWrap');
    const matchCol = state.isAdmin;
    wrap.innerHTML = view.length ? `<div class="table-wrap"><table class="data">
      <thead><tr><th></th><th>الحملة</th><th>ID</th><th>الحالة</th><th>الهدف</th><th>الميزانية</th><th>الصرف (${E(perfLabel)})</th><th>شراء</th><th>CPA</th><th>مجموعات</th><th>إعلانات</th>${matchCol ? '<th></th>' : ''}</tr></thead>
      <tbody>${view.map((c) => `<tr class="${cloneState.selected.has(c.id) ? 'amb-row-sel' : ''}">
        <td><input type="checkbox" data-camp="${E(c.id)}" ${cloneState.selected.has(c.id) ? 'checked' : ''} /></td>
        <td><b>${E(c.name)}</b></td>
        <td class="mono faint" style="font-size:11px;">${E(c.id)}</td>
        <td>${badge(META_STATUS_AR[c.status] || c.status || '—', c.status === 'ACTIVE' ? 'blue' : 'gray')}</td>
        <td class="faint" style="font-size:12px;">${E(c.objective || '—')}</td>
        <td>${c.dailyBudgetMinor ? fmtEGP(c.dailyBudgetMinor / 100) + '/يوم' : c.lifetimeBudgetMinor ? fmtEGP(c.lifetimeBudgetMinor / 100) : `<span class="faint">${E(c.budgetMode)}</span>`}</td>
        <td>${c.spend == null ? '—' : fmtEGP(c.spend)}</td>
        <td>${fmtNum(c.purchases)}</td>
        <td>${c.cpa == null ? '—' : fmtEGP(c.cpa)}</td>
        <td>${fmtNum(c.adsetCount)}</td>
        <td>${fmtNum(c.adCount)}</td>
        ${matchCol ? `<td><button class="amb-btn sm ghost" data-metamatch="${E(c.id)}" title="مطابقة مع Meta">مطابقة مع Meta</button></td>` : ''}
      </tr>`).join('')}</tbody>
    </table></div><div id="ambCloneMetaMatch"></div>` : '<div class="amb-empty">مفيش حملات مطابقة للفلتر.</div>';

    wrap.querySelectorAll('[data-metamatch]').forEach((b) => { b.onclick = () => cloneMetaMatch(b.dataset.metamatch); });

    const hiddenSel = [...cloneState.selected].filter((id) => !visIds.has(id) && list.some((c) => c.id === id)).length;
    const cnt = $('ambCloneSelCount');
    if (cnt) cnt.textContent = `${cloneState.selected.size} محددة${hiddenSel ? ` (منها ${hiddenSel} مخفية بالفلتر)` : ''} · ${view.length} ظاهرة من ${list.length}`;
    const nx = $('ambCloneNext'); if (nx) nx.disabled = cloneState.selected.size === 0;

    wrap.querySelectorAll('[data-camp]').forEach((cb) => {
      cb.onchange = () => {
        if (cb.checked) cloneState.selected.add(cb.dataset.camp); else cloneState.selected.delete(cb.dataset.camp);
        cb.closest('tr').classList.toggle('amb-row-sel', cb.checked);
        paint();
      };
    });
    // stash the current visible ids for the toolbar buttons
    paint._visible = view.map((c) => c.id);
  };

  const setF = (patch) => { Object.assign(cloneState.campFilter, patch); renderCloneCampaigns(body); };

  // reporting-period selector (Issue 2) — changes the date range for شراء / صرف / CPA, keeps the current selection
  body.querySelectorAll('[data-cperiod]').forEach((b) => {
    b.onclick = () => {
      const k = b.dataset.cperiod;
      if (k === cloneState.campPeriod) return;
      cloneState.campPeriod = k;
      renderCloneCampaigns(body); // stale-check refetches for a real preset; 'custom' just reveals the date inputs
    };
  });
  const applyBtn = $('ambClonePerApply');
  if (applyBtn) applyBtn.onclick = () => {
    const s = $('ambClonePerFrom')?.value || '';
    const u = $('ambClonePerTo')?.value || '';
    if (!s || !u) { UI.toast('اختر تاريخ البداية والنهاية.', 'error'); return; }
    if (s > u) { UI.toast('تاريخ البداية بعد تاريخ النهاية.', 'error'); return; }
    cloneState.campCustom = { since: s, until: u };
    cloneState.campaignsForPeriod = null;
    renderCloneCampaigns(body);
  };

  body.querySelectorAll('[data-cf]').forEach((b) => {
    b.onclick = () => {
      const g = b.dataset.cf;
      if (g === 'best') return setF({ best: !cloneState.campFilter.best });
      setF({ [g]: b.dataset.cfv, best: false });
    };
  });
  $('ambCloneSort').onchange = (e) => setF({ sort: e.target.value, best: false });

  // search: live-filter without a full re-render so focus/caret stay put
  let searchT = null;
  $('ambCloneSearch').oninput = (e) => {
    cloneState.campFilter.q = e.target.value;
    cloneState.campFilter.best = cloneState.campFilter.best; // unchanged
    clearTimeout(searchT);
    searchT = setTimeout(paint, 120);
  };

  $('ambCloneSelAll').onclick = () => { (paint._visible || []).forEach((id) => cloneState.selected.add(id)); paint(); };
  $('ambCloneSelNone').onclick = () => { cloneState.selected = new Set(); paint(); };

  paint();
  wireCloneNav(1, () => { if (cloneState.selected.size) { cloneState.step = 3; renderCloneStep(); } });
}

// "مطابقة مع Meta" (ADMIN debug) — for one source campaign, show the exact
// Campaign ID / Ad Account ID / date range / timezone / attribution / raw
// purchase action + raw Meta purchases & spend the clone table is using, next
// to the system snapshot store and last sync time, so the owner can line it up
// against Ads Manager.
async function cloneMetaMatch(campaignId) {
  const mount = $('ambCloneMetaMatch');
  if (!mount) return;
  const camp = (cloneState.campaigns || []).find((c) => c.id === campaignId);
  mount.innerHTML = `<div class="amb-panel" style="margin-top:12px;"><div class="faint">بنجيب المطابقة من Meta لـ «${E(camp?.name || campaignId)}»…</div></div>`;
  mount.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  let d;
  try {
    d = await api.get(`/api/ai-media-buyer/clone/campaign-meta-match?accountId=${encodeURIComponent(cloneState.sourceId)}&campaignId=${encodeURIComponent(campaignId)}${clonePeriodQS()}`);
  } catch (e) {
    mount.innerHTML = `<div class="amb-panel" style="margin-top:12px;"><div class="amb-empty">فشل المطابقة: ${E(e.message)}</div></div>`;
    return;
  }
  const m = d.meta || {};
  const sys = d.system || {};
  const snap = sys.snapshotStore;
  const row = (k, v) => `<div class="amb-derived-row"><span>${E(k)}</span><b>${v}</b></div>`;
  const brk = m.purchaseBreakdown && Object.keys(m.purchaseBreakdown).length
    ? Object.entries(m.purchaseBreakdown).map(([k, v]) => `${E(k)}=${fmtNum(v)}`).join(' · ') : '—';
  mount.innerHTML = `<div class="amb-panel" style="margin-top:12px;">
    <div class="section-title" style="margin-top:0;">مطابقة مع Meta — «${E(camp?.name || campaignId)}»
      <button class="amb-btn sm ghost" id="ambMetaMatchClose" style="float:left;">إغلاق</button></div>
    <div class="faint" style="font-size:12px; margin-bottom:8px;">اضبط Ads Manager على نفس الفترة والعمود «Purchases» — المفروض يطابق <b>Raw Meta Purchases</b> و<b>Raw Meta Spend</b> تحت.</div>
    ${row('Campaign ID', `<span class="mono">${E(d.campaignId)}</span>`)}
    ${row('Ad Account ID', `<span class="mono">${E(d.adAccountId)}</span>`)}
    ${row('الفترة', `${E(d.period?.label || '')} — ${E(m.dateStart || d.period?.since || '')} → ${E(m.dateStop || d.period?.until || '')}`)}
    ${row('التوقيت', E(d.period?.timezone || 'Africa/Cairo'))}
    ${row('نافذة الإسناد', E(d.attribution || ''))}
    ${row('action_report_time', E(d.actionReportTime || 'conversion'))}
    ${row('Raw purchase action used', `<span class="mono">${E(m.purchaseActionUsed || '—')}</span>`)}
    ${row('Raw Meta Purchases', fmtNum(m.rawPurchases))}
    ${row('Raw Meta Spend', m.rawSpend == null ? '—' : fmtEGP(m.rawSpend))}
    ${row('CPA', m.cpa == null ? '—' : fmtEGP(m.cpa))}
    ${row('كل أنواع الشراء (raw)', `<span style="font-size:11px;">${brk}</span>`)}
    <hr style="border:none;border-top:1px solid var(--line,#333);margin:10px 0;" />
    ${row('System — جدول النسخ (Purchases)', fmtNum(sys.cloneTable?.purchases))}
    ${row('System — جدول النسخ (Spend)', sys.cloneTable?.spend == null ? '—' : fmtEGP(sys.cloneTable.spend))}
    ${row('System — مخزن اللقطات (Purchases)', snap ? fmtNum(snap.purchases) : '— (لا توجد لقطات لهذه الفترة)')}
    ${row('System — مخزن اللقطات (Spend)', snap ? fmtEGP(snap.spend) : '—')}
    ${snap ? `<div class="faint" style="font-size:11px;">${E(snap.note || '')} · ${fmtNum(snap.days)} يوم</div>` : ''}
    ${row('آخر مزامنة', d.system?.lastSyncAt ? new Date(d.system.lastSyncAt).toLocaleString('ar-EG') : '—')}
  </div>`;
  const cl = $('ambMetaMatchClose'); if (cl) cl.onclick = () => { mount.innerHTML = ''; };
}

// ---- Step 3 · TO ACCOUNT(S) ----
async function renderCloneTo(body) {
  const others = (cloneState.accounts || []).filter((a) => a.id !== cloneState.sourceId && cloneAcctInBiz(a, cloneState.dstBiz));
  const srcCur = cloneState.accounts?.find((a) => a.id === cloneState.sourceId)?.currency || null;
  body.innerHTML = `
    ${cloneStepper()}
    <div class="amb-panel">
      <div class="section-title" style="margin-top:0;">لأي حسابات تنسخ؟</div>
      <div class="faint" style="font-size:12px; margin-bottom:12px;">اختر Business Portfolio ثم حساب وجهة واحد أو أكثر. حساب المصدر مستبعد تلقائيًا. النسخ عبر Business مختلف مسموح طالما Meta تسمح بالأصول.</div>
      ${cloneBizSelect('ambCloneDstBiz', cloneState.dstBiz)}
      ${others.length ? `<div class="amb-check-list">${others.map((a) => {
        const mism = srcCur && a.currency && srcCur !== a.currency;
        return `<label class="amb-check-row ${cloneState.dests.has(a.id) ? 'sel' : ''}">
          <input type="checkbox" data-dest="${E(a.id)}" ${cloneState.dests.has(a.id) ? 'checked' : ''} />
          <span class="rr-main">${E(a.name || a.id)}</span>
          <span class="rr-sub">${E(a.id)}${a.currency ? ` · ${E(a.currency)}` : ''}${a.timezoneName ? ` · ${E(a.timezoneName)}` : ''}${a.businessName ? ` · 🏢 ${E(a.businessName)}` : ''}${Number(a.accountStatus) !== 1 ? ' · <b style="color:var(--amb-red)">غير نشط</b>' : ''}${mism ? ` · <b style="color:var(--amb-amber)">عملة مختلفة</b>` : ''}</span>
        </label>`;
      }).join('')}</div>` : '<div class="amb-empty">مفيش حسابات في هذا الاختيار.</div>'}
    </div>
    ${cloneNav(2, 4, 'التالي: المراجعة والنسخ', cloneState.dests.size > 0)}`;
  const db = $('ambCloneDstBiz');
  if (db) db.onchange = () => { cloneState.dstBiz = db.value; renderCloneStep(); };
  body.querySelectorAll('[data-dest]').forEach((cb) => {
    cb.onchange = () => {
      if (cb.checked) cloneState.dests.add(cb.dataset.dest); else cloneState.dests.delete(cb.dataset.dest);
      cb.closest('label').classList.toggle('sel', cb.checked);
      const n = $('ambCloneNext'); if (n) n.disabled = cloneState.dests.size === 0;
    };
  });
  wireCloneNav(2, () => { if (cloneState.dests.size) { cloneState.step = 4; renderCloneStep(); } });
}

// ---- Step 4 · REVIEW & COPY ----
// (Scheduling is no longer a wizard step — every copied campaign is scheduled
// individually AFTER the copy completes, from the result view / dashboard.)
/** Shared preflight-matrix renderer (grouped by campaign) — used by the wizard review + the pending-batch review. */
function cloneMatrixHtml(matrix) {
  const byCamp = {};
  for (const r of matrix) (byCamp[r.campaignName || r.campaignId] = byCamp[r.campaignName || r.campaignId] || []).push(r);
  return Object.entries(byCamp).map(([cname, rows]) => `
    <div class="amb-pf-camp">
      <div class="amb-pf-camp-h">${E(cname)}</div>
      ${rows.map((r) => {
        const [t, tone] = PF_AR[r.status] || [r.status, 'gray'];
        const bad = (r.checks || []).filter((c) => c.status !== 'INFO');
        return `<div class="amb-pf-row">
          <span class="amb-pf-dest">${E(r.destinationAccountName || r.destinationAccountId)}</span>
          ${badge(t, tone)}
          <div class="amb-pf-reasons">${bad.length ? bad.map((c) => `<div class="pf-reason ${c.status.toLowerCase()}">${PF_CHECK_ICON[c.status] || '•'} ${E(c.detail)}</div>`).join('') : '<span class="faint" style="font-size:12px;">كل الفحوصات سليمة.</span>'}</div>
        </div>`;
      }).join('')}
    </div>`).join('');
}

/** The clone "Run Now / Schedule Start" section — the ONLY thing here that the user controls. Timezone is fixed to Africa/Cairo. */
function cloneScheduleSectionHtml() {
  if (!cloneState.startDate) cloneState.startDate = cairoDateStr(1); // default: tomorrow (Cairo)
  const sched = cloneState.execMode === 'SCHEDULE';
  const summary = sched
    ? `<b>Scheduled</b> · ${fmtDMY(cloneState.startDate)} · ${fmt12h(cloneState.startTime)} · Africa/Cairo`
    : `<b>Run Now</b>`;
  return `
    <div class="section-title">وقت التشغيل / Execution</div>
    <div class="amb-field-grid" style="margin-bottom:8px;">
      <label class="amb-radio-row ${!sched ? 'sel' : ''}" style="cursor:pointer;">
        <input type="radio" name="ambCloneExec" value="RUN_NOW" ${!sched ? 'checked' : ''} />
        <span class="rr-main">تشغيل الآن — Run Now</span>
        <span class="rr-sub">تُنسخ الحملة وتبدأ فورًا حسب منطق التفعيل الحالي.</span>
      </label>
      <label class="amb-radio-row ${sched ? 'sel' : ''}" style="cursor:pointer;">
        <input type="radio" name="ambCloneExec" value="SCHEDULE" ${sched ? 'checked' : ''} />
        <span class="rr-main">جدولة البداية — Schedule Start</span>
        <span class="rr-sub">تُنسخ الحملة متوقفة وتبدأ في التاريخ/الوقت المحددين (بتوقيت القاهرة).</span>
      </label>
    </div>
    <div id="ambCloneSchedFields" ${sched ? '' : 'hidden'}>
      <div class="amb-field-grid">
        <div class="field" style="max-width:190px;">
          <label>Start Date</label>
          <input type="date" id="ambCloneStartDate" value="${E(cloneState.startDate)}" min="${E(cairoDateStr(0))}" />
        </div>
        <div class="field" style="max-width:150px;">
          <label>Start Time</label>
          <input type="time" id="ambCloneStartTime" value="${E(cloneState.startTime)}" />
        </div>
        <div class="field" style="max-width:170px;">
          <label>Timezone</label>
          <input type="text" value="Africa/Cairo" disabled readonly />
        </div>
      </div>
      <div id="ambCloneSchedErr" class="faint" style="font-size:12px; color:var(--amb-red); margin-top:4px;"></div>
      <label class="amb-radio-row" style="cursor:pointer; margin-top:8px; align-items:flex-start;">
        <input type="checkbox" id="ambCloneNativeSchedule" ${cloneState.nativeSchedule ? 'checked' : ''} />
        <span class="rr-main">جدولة Meta الأصلية (مُستحسَن)</span>
        <span class="rr-sub">تُنشأ الحملة + المجموعات + الإعلانات وتدخل <b>مراجعة Meta فورًا</b>، مع <b>start_time</b> أصلي على المجموعات — <b>لا صرف ولا تسليم قبل الموعد</b>، ويبدأ التشغيل تلقائيًا عند الموافقة. بدون هذا الخيار تُنسخ متوقفة ويُفعّلها السيرفر عند الموعد.</span>
      </label>
    </div>
    <div class="faint" style="font-size:12.5px; margin-top:6px;">Execution Type: <span id="ambCloneExecSummary">${summary}</span></div>
  `;
}
function wireCloneScheduleSection() {
  const paint = () => {
    const sched = cloneState.execMode === 'SCHEDULE';
    const f = $('ambCloneSchedFields'); if (f) f.hidden = !sched;
    const s = $('ambCloneExecSummary');
    if (s) s.innerHTML = sched
      ? `<b>Scheduled</b> · ${fmtDMY(cloneState.startDate)} · ${fmt12h(cloneState.startTime)} · Africa/Cairo`
      : `<b>Run Now</b>`;
    const cell = $('ambCloneExecCell');
    if (cell) cell.textContent = sched
      ? `مجدولة — ${fmtDMY(cloneState.startDate)} ${fmt12h(cloneState.startTime)} (القاهرة)`
      : 'تشغيل الآن';
    const err = $('ambCloneSchedErr');
    if (err) err.textContent = (sched && !cloneStartInFuture(cloneState.startDate, cloneState.startTime))
      ? 'لازم يكون تاريخ ووقت البداية في المستقبل. — The selected start date and time must be in the future.' : '';
    document.querySelectorAll('input[name="ambCloneExec"]').forEach((r) => r.closest('.amb-radio-row')?.classList.toggle('sel', r.checked));
    syncCloneApproveButton();
  };
  document.querySelectorAll('input[name="ambCloneExec"]').forEach((r) => {
    r.onchange = () => { cloneState.execMode = r.value === 'SCHEDULE' ? 'SCHEDULE' : 'RUN_NOW'; paint(); };
  });
  const d = $('ambCloneStartDate'); if (d) d.onchange = () => { cloneState.startDate = d.value || cairoDateStr(1); paint(); };
  const t = $('ambCloneStartTime'); if (t) t.onchange = () => { cloneState.startTime = /^\d{1,2}:\d{2}$/.test(t.value) ? t.value : '00:00'; paint(); };
  const nsv = $('ambCloneNativeSchedule'); if (nsv) nsv.onchange = () => { cloneState.nativeSchedule = nsv.checked; };
  paint();
}
/** True when the scheduling section is in a valid state to submit. */
function cloneScheduleValid() {
  return cloneState.execMode !== 'SCHEDULE' || cloneStartInFuture(cloneState.startDate, cloneState.startTime);
}

function cloneIdentityMapPayload() {
  // Single-destination wizard: one dest page for all source pages, one IG choice.
  const pages = {};
  for (const [src, dst] of Object.entries(cloneState.pageMap)) if (dst) pages[src] = dst;
  const anyDest = Object.values(pages)[0] || null;
  const igIsAccount = cloneState.igChoice && cloneState.igChoice !== 'PAGE_ONLY';
  return {
    destinationPageId: anyDest,
    destinationInstagramId: igIsAccount ? cloneState.igChoice : null,
    identityMap: { pages, instagram: {} },
    allowPageOnlyIg: !igIsAccount,
    copyValidAdsOnly: cloneState.copyValidAdsOnly === true,
    pixelMap: Object.fromEntries(Object.entries(cloneState.pixelMap).filter(([, v]) => v)),
  };
}

async function runCloneAnalysis() {
  const idp = cloneIdentityMapPayload();
  cloneState.analysis = await api.post('/api/ai-media-buyer/clone/analyze', {
    sourceAccountId: cloneState.sourceId,
    destinationAccountIds: [...cloneState.dests],
    campaignIds: [...cloneState.selected],
    destinationPageId: idp.destinationPageId,
    destinationInstagramId: idp.destinationInstagramId,
    identityMap: idp.identityMap,
    pixelMap: idp.pixelMap,
    allowPageOnlyIg: idp.allowPageOnlyIg,
  });
  return cloneState.analysis;
}

async function renderCloneReview(body) {
  const [preview, analysis] = await Promise.all([
    api.post('/api/ai-media-buyer/clone/preview', {
      sourceAccountId: cloneState.sourceId,
      destinationAccountIds: [...cloneState.dests],
      campaignIds: [...cloneState.selected],
    }),
    runCloneAnalysis().catch((e) => ({ __error: e.message })),
  ]);
  cloneState.preview = preview;
  if (!analysis.__error) cloneState.analysis = analysis;
  const rowsByCamp = {};
  for (const r of preview.matrix) (rowsByCamp[r.campaignId] = rowsByCamp[r.campaignId] || []).push(r);

  body.innerHTML = `
    ${cloneStepper()}
    <div class="amb-panel amb-review">
      <div class="amb-review-grid">
        <div><span class="rl">المصدر</span><span class="rv">${E(preview.source.name)}</span></div>
        <div><span class="rl">الحملات المختارة</span><span class="rv">${preview.campaigns.length}</span></div>
        <div><span class="rl">حسابات الوجهة</span><span class="rv">${preview.destinations.length}</span></div>
        <div><span class="rl">إجمالي النسخ</span><span class="rv">${preview.totalCopies}${preview.blockedCopies ? ` <span class="faint" style="font-size:12px;">(${preview.cloneableCopies} قابلة · ${preview.blockedCopies} محجوبة)</span>` : ''}</span></div>
        <div><span class="rl">وقت التشغيل</span><span class="rv" id="ambCloneExecCell">${cloneState.execMode === 'SCHEDULE' ? `مجدولة — ${fmtDMY(cloneState.startDate || cairoDateStr(1))} ${fmt12h(cloneState.startTime)} (القاهرة)` : 'تشغيل الآن'}</span></div>
        <div><span class="rl">حملات المصدر</span><span class="rv" style="color:var(--amb-green); font-weight:800;">بدون أي تغيير</span></div>
      </div>

      <div class="section-title">الحملات</div>
      <div class="faint" style="font-size:12.5px; margin-bottom:10px;">${preview.campaigns.map((c) => E(c.name)).join(' · ')}</div>

      <div class="section-title">حسابات الوجهة</div>
      <div class="amb-derived" style="margin-bottom:12px;">
        ${preview.destinations.map((d) => `<div class="amb-derived-row"><span>${E(d.name)}</span><b class="faint">${E(d.timezoneName || '')}</b></div>`).join('')}
      </div>

      <div class="section-title">فحص ما قبل الاستنساخ</div>
      <div class="amb-pf-list">
        ${Object.entries(rowsByCamp).map(([cid, rows]) => {
          const cname = rows[0]?.campaignName || cid;
          return `<div class="amb-pf-camp">
            <div class="amb-pf-camp-h">${E(cname)}</div>
            ${rows.map((r) => {
              const [t, tone] = PF_AR[r.status] || [r.status, 'gray'];
              const bad = (r.checks || []).filter((c) => c.status !== 'INFO');
              return `<div class="amb-pf-row">
                <span class="amb-pf-dest">${E(r.destinationAccountName)}</span>
                ${badge(t, tone)}
                <div class="amb-pf-reasons">${bad.length ? bad.map((c) => `<div class="pf-reason ${c.status.toLowerCase()}">${PF_CHECK_ICON[c.status] || '•'} ${E(c.detail)}</div>`).join('') : '<span class="faint" style="font-size:12px;">كل الفحوصات سليمة.</span>'}</div>
              </div>`;
            }).join('')}
          </div>`;
        }).join('')}
      </div>
      ${preview.blockedCopies ? `<div class="amb-batchnote" style="margin-top:12px;"><span>${preview.blockedCopies} نسخة محجوبة ومش هتتنسخ.</span></div>` : ''}

      ${cloneScheduleSectionHtml()}

      <div id="ambCloneRebuild"></div>

      <div class="amb-wizard-nav" style="margin-top:18px;">
        <div style="display:flex; gap:8px;">
          <button class="amb-btn ghost" id="ambCloneBack">رجوع وتعديل</button>
          <button class="amb-btn ghost" id="ambCloneCancel">إلغاء</button>
        </div>
        <button class="amb-btn primary" id="ambCloneApprove" ${preview.cloneableCopies > 0 && state.isAdmin ? '' : 'disabled'}>
          ${state.isAdmin ? `نسخ إلى حساب الوجهة (${preview.cloneableCopies})` : 'النسخ متاح للـ ADMIN فقط'}
        </button>
      </div>
    </div>`;
  renderCloneRebuildPanel();
  wireCloneScheduleSection();
  $('ambCloneBack').onclick = () => { cloneState.step = 3; renderCloneStep(); };
  $('ambCloneCancel').onclick = () => { resetCloneWizard(); renderCloneRecent(); renderCloneStep(); };
  const ap = $('ambCloneApprove');
  if (ap) ap.onclick = async () => {
    if (!cloneScheduleValid()) { UI.toast('لازم يكون تاريخ ووقت البداية في المستقبل. — The selected start date and time must be in the future.', 'error'); return; }
    const scheduled = cloneState.execMode === 'SCHEDULE';
    const startAt = scheduled ? `${cloneState.startDate}T${cloneState.startTime}` : null;
    const ok = await UI.confirmModal({
      title: scheduled ? 'نسخ وجدولة البداية' : 'نسخ وتشغيل الآن',
      message: `هيتم إنشاء ${preview.cloneableCopies} حملة (بكل المجموعات والإعلانات) في ${preview.destinations.length} حساب وجهة كنسخة مطابقة للمصدر. حملات المصدر مش هتتغير خالص.<br><br>`
        + (scheduled
          ? `<b>وقت التشغيل:</b> ${fmtDMY(cloneState.startDate)} — ${fmt12h(cloneState.startTime)} — Africa/Cairo.<br>`
            + (cloneState.nativeSchedule
              ? `جدولة Meta الأصلية: تُنشأ الحملة/المجموعات/الإعلانات وتدخل مراجعة Meta فورًا مع <code>start_time</code> على المجموعات — <b>لا صرف ولا تسليم قبل الموعد</b>، ويبدأ التشغيل تلقائيًا عند الموافقة.`
              : `تُنسخ متوقفة (PAUSED) ويُفعّلها السيرفر تلقائيًا في الوقت ده.`)
          : `<b>وقت التشغيل:</b> تشغيل الآن — تُنسخ (PAUSED) وتتفعّل فورًا بعد اكتمال النسخ.`)
        + `<br><br>متابعة؟`,
      confirmLabel: scheduled ? 'نسخ وجدولة' : 'نسخ وتشغيل', danger: true,
    });
    if (!ok) return;
    ap.disabled = true; ap.textContent = '… بيجهّز الدفعة';
    try {
      if (!cloneState.batchId) cloneState.batchId = cloneUUID();
      const idp = cloneIdentityMapPayload();
      await api.post('/api/ai-media-buyer/clone/batches', {
        batchId: cloneState.batchId,
        sourceAccountId: cloneState.sourceId,
        destinationAccountIds: [...cloneState.dests],
        campaignIds: [...cloneState.selected],
        executionMode: cloneState.execMode,
        startAt,
        nativeSchedule: cloneState.execMode === 'SCHEDULE' && cloneState.nativeSchedule === true,
        destinationPageId: idp.destinationPageId,
        destinationInstagramId: idp.destinationInstagramId,
        identityMap: idp.identityMap,
        pixelMap: idp.pixelMap,
        allowPageOnlyIg: idp.allowPageOnlyIg,
        copyValidAdsOnly: idp.copyValidAdsOnly,
      });
      await api.post(`/api/ai-media-buyer/clone/batches/${cloneState.batchId}/approve`, {});
      UI.toast(scheduled ? '✅ تمت الموافقة — نسخ + جدولة البداية' : '✅ تمت الموافقة — نسخ + تشغيل الآن');
      cloneState.step = 6;
      renderCloneStep();
    } catch (err) {
      UI.toast(err.message, 'error');
      ap.disabled = false;
      syncCloneApproveButton();
    }
  };
}

const COPY_STATUS_AR = {
  READY: ['✅ جاهز', 'green'], NEEDS_MAPPING: ['⚠️ يحتاج اختيار', 'yellow'], CANNOT_COPY: ['❌ لا يمكن نسخه', 'red'],
};
const ASSET_ACTION_AR = {
  REUSE: 'إعادة استخدام نفس الأصل', REUPLOAD: 'رفع نفس الملف للوجهة', REUSE_OR_MANUAL: 'محاولة إعادة الاستخدام؛ وإلا رفع يدوي', NONE: '—',
};

/** "Duplicate campaigns to another ad account" — mapping selectors (only when needed) + a plain per-ad copy table. */
function renderCloneRebuildPanel() {
  const el = $('ambCloneRebuild');
  if (!el) return;
  const a = cloneState.analysis;
  if (!a || a.__error) { el.innerHTML = a?.__error ? `<div class="amb-batchnote"><span>تعذّر تحليل النسخ: ${E(a.__error)}</span></div>` : ''; return; }

  const t = a.overallCopySummary || { campaigns: 0, adSets: 0, ads: 0, ready: 0, needsMapping: 0, cannotCopy: 0 };
  const srcPages = [...new Set(a.campaigns.flatMap((c) => c.identityRequired?.pages || []))];
  // Pixels that still need a choice (not already shared into the destination).
  const srcPixelsNeedingMap = [...new Set(a.campaigns.flatMap((c) => c.ads.filter((ad) => ad.pixel?.status === 'NEEDS_PIXEL_MAPPING').map((ad) => ad.pixel.sourcePixelId)))];
  const igNeeded = a.campaigns.some((c) => c.ads.some((ad) => ['NEEDS_CHOICE', 'PAGE_ONLY'].includes(ad.identity?.igStatus)));
  const c0 = a.campaigns[0] || {};
  const destPages = c0.destinationIdentities?.pages || [];
  const destIg = c0.destinationIdentities?.instagram || [];
  const destPixels = c0.destinationPixels || [];

  const needMappingSection = srcPages.length || srcPixelsNeedingMap.length || igNeeded;

  el.innerHTML = `
    <div class="section-title">معاينة النسخ</div>
    <div class="amb-derived" style="margin-bottom:12px;">
      <div class="amb-derived-row"><span>الحملات المختارة</span><b>${t.campaigns}</b></div>
      <div class="amb-derived-row"><span>المجموعات الإعلانية</span><b>${t.adSets}</b></div>
      <div class="amb-derived-row"><span>الإعلانات</span><b>${t.ads}</b></div>
      <div class="amb-derived-row"><span>جاهز</span><b style="color:var(--amb-green)">${t.ready}</b></div>
      <div class="amb-derived-row"><span>يحتاج اختيار</span><b style="color:var(--amb-amber)">${t.needsMapping}</b></div>
      <div class="amb-derived-row"><span>لا يمكن نسخه</span><b style="color:${t.cannotCopy ? 'var(--amb-red)' : 'var(--amb-text)'}">${t.cannotCopy}</b></div>
    </div>

    ${needMappingSection ? `
      <div class="section-title">اختيارات الوجهة المطلوبة</div>
      <div class="faint" style="font-size:12px; margin-bottom:8px;">فقط الموارد اللي مش قابلة للنسخ المباشر. الموارد المشتركة (زي الـ Pixel المشترك) بتُعاد استخدامها تلقائيًا.</div>
      <div class="amb-field-grid">
        ${srcPages.map((sp) => `
          <div class="field"><label>صفحة فيسبوك للوجهة (بدل ${E(sp)})</label>
            <select data-pagemap="${E(sp)}">
              <option value="">— اختر صفحة —</option>
              ${destPages.map((p) => `<option value="${E(p.id)}" ${cloneState.pageMap[sp] === p.id ? 'selected' : ''}>${E(p.name || p.label || p.id)} (${E(p.id)})${p.source === 'user_account' ? ' — صفحتك' : p.source === 'promote_pages' ? '' : ' — Portfolio'}</option>`).join('')}
            </select>
          </div>`).join('')}
        ${igNeeded ? `
          <div class="field"><label>حساب انستجرام للوجهة</label>
            <select data-igchoice>
              ${destIg.map((g) => `<option value="${E(g.id)}" ${cloneState.igChoice === g.id ? 'selected' : ''}>@${E(g.username)}</option>`).join('')}
              <option value="PAGE_ONLY" ${cloneState.igChoice === 'PAGE_ONLY' ? 'selected' : ''}>هوية الصفحة فقط (لا يوجد حساب انستجرام في الوجهة)</option>
            </select>
          </div>` : ''}
        ${srcPixelsNeedingMap.map((sx) => `
          <div class="field"><label>Pixel/Dataset للوجهة (بدل ${E(sx)})</label>
            <select data-pixelmap="${E(sx)}">
              <option value="">— اختر Pixel —</option>
              ${destPixels.map((p) => `<option value="${E(p.id)}" ${cloneState.pixelMap[sx] === p.id ? 'selected' : ''}>${E(p.name)} (${E(p.id)})</option>`).join('')}
            </select>
          </div>`).join('')}
      </div>
    ` : '<div class="faint" style="font-size:12px; margin-bottom:8px;">✅ كل الموارد (الصفحة / انستجرام / الـ Pixel) متاحة من حساب الوجهة — مفيش اختيارات مطلوبة.</div>'}

    <div class="section-title">تفاصيل الإعلانات</div>
    ${a.campaigns.map((c) => `
      <div class="amb-pf-camp" style="margin-top:8px;">
        <div class="amb-pf-camp-h">${E(c.campaignName)} → ${E(c.destinationAccountName)} · ${E(c.copySummary.ready)}/${E(c.copySummary.totalAds)} جاهز${c.copySummary.needsMapping ? ` · ${c.copySummary.needsMapping} يحتاج اختيار` : ''}${c.copySummary.cannotCopy ? ` · ${c.copySummary.cannotCopy} لا يمكن نسخه` : ''}</div>
        <div class="table-wrap"><table class="data">
          <thead><tr><th>الإعلان</th><th>الحالة</th><th>الوسائط</th><th>السبب / الملاحظة</th></tr></thead>
          <tbody>${c.ads.map((ad) => {
            const [st, stone] = COPY_STATUS_AR[ad.copyStatus] || [ad.copyStatus, 'gray'];
            return `<tr>
              <td>${E(ad.adName || ad.adId)}<div class="faint" style="font-size:10px;">${E(ad.normalized?.format || '')}</div></td>
              <td>${badge(st, stone)}</td>
              <td style="font-size:11px;">${E(ASSET_ACTION_AR[ad.assetAction] || ad.assetAction || '—')}</td>
              <td style="font-size:11px;">${(ad.copyReasons || []).map(E).join('<br/>') || '—'}</td>
            </tr>`;
          }).join('')}</tbody>
        </table></div>
      </div>`).join('')}

    ${t.cannotCopy ? `
      <div class="amb-batchnote" style="margin-top:12px;">
        <span>${t.cannotCopy} إعلان مش قابل للنسخ. تقدر تنسخ الباقي وتتجاهلهم، أو تلغي.</span>
        <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
          <input type="checkbox" id="ambCloneValidOnly" ${cloneState.copyValidAdsOnly ? 'checked' : ''} /> نسخ الإعلانات الصالحة فقط
        </label>
      </div>` : ''}

    <div class="faint" style="font-size:11px; margin-top:10px;">${E(a.metaDuplicationNote || '')}</div>
    <div class="faint" style="font-size:11px; margin-top:4px;">${E(a.appModeWarning || '')}</div>
  `;

  const reAnalyze = async () => { el.querySelectorAll('select,input').forEach((s) => (s.disabled = true)); try { await runCloneAnalysis(); } catch (e) { UI.toast(e.message, 'error'); } renderCloneRebuildPanel(); syncCloneApproveButton(); };
  el.querySelectorAll('[data-pagemap]').forEach((s) => { s.onchange = () => { cloneState.pageMap[s.dataset.pagemap] = s.value || null; reAnalyze(); }; });
  el.querySelectorAll('[data-pixelmap]').forEach((s) => { s.onchange = () => { cloneState.pixelMap[s.dataset.pixelmap] = s.value || null; reAnalyze(); }; });
  const ig = el.querySelector('[data-igchoice]');
  if (ig) ig.onchange = () => { cloneState.igChoice = ig.value; reAnalyze(); };
  const vo = $('ambCloneValidOnly');
  if (vo) vo.onchange = () => { cloneState.copyValidAdsOnly = vo.checked; syncCloneApproveButton(); };
  syncCloneApproveButton();
}

/** Enable "Copy to destination" only when every ad is READY, or the user opted into "valid ads only". */
function syncCloneApproveButton() {
  const ap = $('ambCloneApprove');
  const a = cloneState.analysis;
  if (!ap || !a || a.__error) return;
  const t = a.overallCopySummary || {};
  const schedBad = !cloneScheduleValid();
  const blocked = (t.needsMapping || 0) > 0 || ((t.cannotCopy || 0) > 0 && !cloneState.copyValidAdsOnly) || schedBad;
  ap.disabled = !state.isAdmin || (cloneState.preview?.cloneableCopies || 0) === 0 || blocked;
  const n = cloneState.preview?.cloneableCopies || 0;
  ap.textContent = !state.isAdmin ? 'النسخ متاح للـ ADMIN فقط'
    : (t.needsMapping || 0) > 0 ? `أكمل الاختيارات المطلوبة (${t.needsMapping})`
    : ((t.cannotCopy || 0) > 0 && !cloneState.copyValidAdsOnly) ? 'فعّل «نسخ الإعلانات الصالحة فقط» أو ألغِ'
    : schedBad ? 'صحّح تاريخ/وقت البداية'
    : cloneState.execMode === 'SCHEDULE' ? `نسخ وجدولة البداية (${n})`
    : `نسخ وتشغيل الآن (${n})`;
}

function resetCloneWizard() {
  Object.assign(cloneState, { step: 1, srcBiz: '__ALL__', dstBiz: '__ALL__', sourceId: null, campaigns: null, campaignsForAccount: null, campaignsForPeriod: null, selected: new Set(), dests: new Set(), execMode: 'RUN_NOW', startDate: '', startTime: '00:00', nativeSchedule: false, preview: null, analysis: null, pageMap: {}, igChoice: 'PAGE_ONLY', pixelMap: {}, batchId: null, batch: null });
}

// ---- Step 6 · RESULT / progress ----
async function renderCloneResult(body) {
  const b = await api.get(`/api/ai-media-buyer/clone/batches/${cloneState.batchId}`);
  cloneState.batch = b;
  const [bt, btone] = CLONE_BATCH_AR[b.status] || [b.status, 'gray'];
  const jobsByDest = {};
  for (const jb of b.jobs) (jobsByDest[jb.destinationAccountId] = jobsByDest[jb.destinationAccountId] || []).push(jb);
  const live = ['APPROVED', 'CLONING'].includes(b.status);

  body.innerHTML = `
    <div class="amb-panel">
      <div class="amb-clone-result-h">
        <div>
          <div style="font-weight:800; font-size:15px;">${E(b.source.name || b.source.id)} → ${b.destinationAccountIds.length} حساب</div>
          <div class="faint" style="font-size:12px;">${b.campaignIds.length} حملة · ${b.totalCopies} نسخة · كلها متوقفة (PAUSED) · أنشأها ${E(b.createdBy || '—')}${b.approvedBy ? ` · وافق ${E(b.approvedBy)}` : ''}</div>
        </div>
        ${badge(bt, btone)}
      </div>
      <div class="amb-clone-summary">
        <span>${b.jobsSummary.clonedPaused} اتنسخت</span>
        <span>${b.jobsSummary.activated} مُفعّلة</span>
        ${b.jobsSummary.failed ? `<span class="bad">${b.jobsSummary.failed} فشل</span>` : ''}
        ${b.jobsSummary.blocked ? `<span class="bad">${b.jobsSummary.blocked} محجوب</span>` : ''}
        ${b.jobsSummary.cloning ? `<span class="busy">${b.jobsSummary.cloning} جارٍ</span>` : ''}
      </div>
      <div style="font-size:12.5px; margin-top:6px;">Execution Type: <b>${b.executionMode === 'SCHEDULE' ? `Scheduled — ${E(fmtDMY((b.startAtCairo || '').split('T')[0]))} ${E(fmt12h((b.startAtCairo || '').split('T')[1] || '00:00'))} — Africa/Cairo` : b.executionMode === 'RUN_NOW' ? 'Run Now' : '—'}</b></div>
      <div style="color:var(--amb-green); font-size:12.5px; font-weight:700; margin-top:6px;">حملات المصدر: بدون أي تغيير (نسخة مطابقة)</div>
      ${b.error ? `<div style="color:var(--amb-red); font-size:12.5px; margin-top:6px;">${E(b.error)}</div>` : ''}

      ${b.status === 'PENDING_APPROVAL' ? `
        <div class="section-title">فحص ما قبل الاستنساخ</div>
        <div class="amb-pf-list">${cloneMatrixHtml(b.preflight || [])}</div>
        <div class="amb-wizard-nav" style="margin-top:16px;">
          <button class="amb-btn ghost" id="ambCloneCancelBatch2">إلغاء</button>
          <button class="amb-btn primary" id="ambCloneApprovePending" ${state.isAdmin ? '' : 'disabled'}>${state.isAdmin ? 'نسخ إلى حساب الوجهة' : 'النسخ متاح للـ ADMIN فقط'}</button>
        </div>
      ` : ''}

      ${Object.entries(jobsByDest).map(([did, jobs]) => `
        <div class="amb-clone-dest">
          <div class="amb-clone-dest-h">${E(jobs[0].destinationAccountName || did)} <span class="faint">${E(jobs[0].destinationTimezone || '')}</span></div>
          ${jobs.map(cloneJobCard).join('')}
        </div>`).join('')}

      <div id="ambCloneSchedules"></div>

      <details class="amb-clone-audit" style="margin-top:14px;">
        <summary>سجل التدقيق (${b.audit.length})</summary>
        <div class="amb-audit-list">
          ${b.audit.map((a) => `<div class="amb-audit-row"><span class="faint">${fmtDT(a.at)}</span> <b>${E(a.event)}</b>${a.level ? ` · ${E(a.level)}` : ''}${a.detail ? ` — ${E(a.detail)}` : ''}</div>`).join('') || '<div class="faint">—</div>'}
        </div>
      </details>

      <div class="toolbar" style="margin-top:16px; flex-wrap:wrap; gap:8px;">
        ${state.isAdmin && ['PARTIALLY_FAILED', 'FAILED', 'SCHEDULED', 'NEEDS_INPUT'].includes(b.status) ? `<button class="amb-btn" id="ambCloneResume">استئناف الفاشل/الناقص</button>` : ''}
        ${state.isAdmin && !['COMPLETED', 'CANCELLED'].includes(b.status) ? `<button class="amb-btn danger" id="ambCloneCancelBatch">إلغاء الجدولة</button>` : ''}
        <button class="amb-btn ghost" id="ambCloneRefresh">تحديث</button>
        <button class="amb-btn" id="ambCloneNew">دفعة جديدة</button>
      </div>
      ${live ? `<div class="faint" style="font-size:11.5px; margin-top:8px;">بيحدّث تلقائيًا…</div>` : ''}
    </div>`;

  body.querySelectorAll('[data-jobtoggle]').forEach((s) => {
    s.onclick = () => { const d = s.nextElementSibling; if (d) d.hidden = !d.hidden; };
  });
  body.querySelectorAll('[data-adurl-save]').forEach((btn) => {
    btn.onclick = async () => {
      const sourceAdId = btn.dataset.adurlSave;
      const inp = body.querySelector(`[data-adurl="${sourceAdId}"]`);
      const url = (inp?.value || '').trim();
      if (!/^https?:\/\/.+/i.test(url)) { UI.toast('أدخل رابطًا صحيحًا يبدأ بـ https://', 'error'); return; }
      btn.disabled = true;
      try {
        await api.post(`/api/ai-media-buyer/clone/batches/${b.batchId}/ad-url`, { sourceAdId, url, resume: true });
        UI.toast('✅ اتحفظ الرابط — جارِ استئناف الإعلان');
        renderCloneStep();
      } catch (e) { UI.toast(e.message, 'error'); btn.disabled = false; }
    };
  });
  if ($('ambCloneSchedules')) renderCloneSchedules($('ambCloneSchedules'), b).catch(() => {});
  const rs = $('ambCloneResume');
  if (rs) rs.onclick = async () => { rs.disabled = true; try { await api.post(`/api/ai-media-buyer/clone/batches/${b.batchId}/resume`, {}); UI.toast('↻ استئناف'); renderCloneStep(); } catch (e) { UI.toast(e.message, 'error'); rs.disabled = false; } };
  const cb = $('ambCloneCancelBatch');
  if (cb) cb.onclick = async () => {
    if (!(await UI.confirmModal({ title: 'إلغاء جدولة الدفعة', message: 'النسخ اللي اتعملت هتفضل متوقفة (PAUSED) ومش هتتفعّل. متابعة؟', danger: true, confirmLabel: 'إلغاء الجدولة' }))) return;
    try { await api.post(`/api/ai-media-buyer/clone/batches/${b.batchId}/cancel`, {}); UI.toast('أُلغيت الجدولة'); renderCloneStep(); } catch (e) { UI.toast(e.message, 'error'); }
  };
  $('ambCloneRefresh').onclick = () => renderCloneStep();
  $('ambCloneNew').onclick = () => { resetCloneWizard(); renderCloneRecent(); renderCloneStep(); };
  const ap = $('ambCloneApprovePending');
  if (ap) ap.onclick = async () => {
    const ok = await UI.confirmModal({ title: 'نسخ إلى حساب الوجهة', message: `هيتم إنشاء النسخ في حساب الوجهة وكلها <b>متوقفة (PAUSED)</b>. حملات المصدر مش هتتغير. الجدولة بتتحدد بعد اكتمال النسخ. متابعة؟`, confirmLabel: 'نسخ الآن', danger: true });
    if (!ok) return;
    ap.disabled = true; ap.textContent = '… بيجهّز';
    try { await api.post(`/api/ai-media-buyer/clone/batches/${b.batchId}/approve`, {}); UI.toast('✅ تمت الموافقة — بدأ الاستنساخ'); renderCloneStep(); }
    catch (e) { UI.toast(e.message, 'error'); ap.disabled = false; ap.textContent = 'نسخ إلى حساب الوجهة'; }
  };
  const cb2 = $('ambCloneCancelBatch2');
  if (cb2) cb2.onclick = async () => {
    if (!(await UI.confirmModal({ title: 'إلغاء الدفعة', message: 'هتتلغي خطة الاستنساخ دي. متابعة؟', danger: true, confirmLabel: 'إلغاء' }))) return;
    try { await api.post(`/api/ai-media-buyer/clone/batches/${b.batchId}/cancel`, {}); UI.toast('أُلغيت'); resetCloneWizard(); renderCloneRecent(); renderCloneStep(); } catch (e) { UI.toast(e.message, 'error'); }
  };

  if (cloneState.poll) { clearInterval(cloneState.poll); cloneState.poll = null; }
  if (live) {
    cloneState.poll = setInterval(async () => {
      if (state.tab !== 'clone' || cloneState.step !== 6) { clearInterval(cloneState.poll); cloneState.poll = null; return; }
      try {
        const fresh = await api.get(`/api/ai-media-buyer/clone/batches/${cloneState.batchId}`);
        if (!['APPROVED', 'CLONING'].includes(fresh.status)) { clearInterval(cloneState.poll); cloneState.poll = null; }
        renderCloneResult(body);
      } catch { /* keep polling */ }
    }, 4000);
  }
}

function cloneJobCard(jb) {
  const [t, tone] = CLONE_JOB_AR[jb.status] || [jb.status, 'gray'];
  const cc = jb.copiesCreated || {};
  const bad = (jb.preflightChecks || []).filter((c) => c.status === 'BLOCK');
  const objs = jb.objects || [];
  const objLine = (o) => `<div class="amb-obj-row ${o.status === 'FAILED' ? 'bad' : o.status === 'CREATED' ? 'ok' : ''}">
    <span>${E(o.level)}</span><span class="faint">${E(o.sourceName || o.sourceId)}</span>
    <span>${o.status === 'CREATED' ? `→ ${E(o.destinationId || '')}` : E({ PENDING: 'بالانتظار', FAILED: 'فشل', SKIPPED: 'تخطّي', NEEDS_INPUT: 'محتاج رابط' }[o.status] || o.status)}</span>
    ${o.error ? `<span class="${o.status === 'NEEDS_INPUT' ? 'warn' : 'bad'}" style="flex-basis:100%; font-size:11px;">${E(o.error)}</span>` : ''}
    ${o.status === 'NEEDS_INPUT' && o.level === 'AD' ? `<span style="flex-basis:100%; display:flex; gap:6px; margin-top:4px;">
      <input type="url" placeholder="https://…" data-adurl="${E(o.sourceId)}" style="flex:1; font-size:12px; padding:4px 6px;" />
      <button class="amb-btn sm" data-adurl-save="${E(o.sourceId)}">حفظ الرابط واستئناف</button>
    </span>` : ''}
  </div>`;
  return `<div class="amb-clone-job">
    <div class="amb-clone-job-h" data-jobtoggle="1">
      <span class="j-name">${E(jb.sourceCampaignName || jb.sourceCampaignId)}</span>
      ${badge(t, tone)}
      <span class="j-meta faint">${cc.adsets != null ? `${cc.adsets} مجموعة · ${cc.ads} إعلان · ` : ''}${jb.status === 'CLONED_PAUSED' ? 'متوقفة — جاهزة للجدولة' : ''}${jb.destinationCampaignId ? ` · <span class="mono">${E(jb.destinationCampaignId)}</span>` : ''}</span>
    </div>
    <div class="amb-clone-job-d" hidden>
      ${jb.error ? `<div class="bad" style="font-size:12px; margin-bottom:6px;">${E(jb.error)}</div>` : ''}
      ${bad.length ? `<div style="font-size:12px; margin-bottom:6px;">${bad.map((c) => `<div class="pf-reason block">✖ ${E(c.detail)}</div>`).join('')}</div>` : ''}
      ${objs.length ? `<div class="amb-obj-list">${objs.map(objLine).join('')}</div>` : '<div class="faint" style="font-size:12px;">مفيش عناصر متسجلة بعد.</div>'}
    </div>
  </div>`;
}

// ---- Settings — logic UNCHANGED ----
const SETTING_FIELDS = [
  ['ambExecutionMode', 'وضع التشغيل', 'select', ['ADVISORY', 'APPROVAL', 'AUTOPILOT']],
  ['ambSyncIntervalMinutes', 'كل كام دقيقة تتم المزامنة', 'number'],
  ['ambAlsoRefreshAdsDailyMetric', 'حدّث كمان بيانات AI Intelligence مع كل مزامنة', 'bool'],
  ['ambDefaultPricingMultiplier', 'مضاعف التسعير الافتراضي', 'number'],
  ['ambDefaultTargetCpa', 'Target CPA الافتراضي', 'number'],
  ['ambDefaultCurrency', 'العملة الافتراضية', 'text'],
  ['ambNoPurchaseStopMultiplier', 'مضاعف الإيقاف بدون شراء (Target CPA ×)', 'number'],
  ['ambMaxBudgetIncreasePct', 'أقصى زيادة ميزانية لكل أكشن %', 'number'],
  ['ambScalingCooldownHours', 'فترة تهدئة التوسّع (ساعات)', 'number'],
  ['ambMaxDailyBudgetIncreasePct', 'أقصى زيادة ميزانية يومية %', 'number'],
  ['ambMaxAllowedDailyLoss', 'أقصى خسارة يومية مسموحة', 'number'],
  ['ambMaxAutoExecutionAmount', 'أقصى مبلغ تنفيذ تلقائي', 'number'],
  ['ambMinPurchasesBeforeScaling', 'أدنى مشتريات قبل التوسّع', 'number'],
  ['ambMinSpendBeforeDecision', 'أدنى صرف قبل أي قرار', 'number'],
  ['ambAnalysisLookbackDays', 'نافذة التحليل (أيام)', 'number'],
  ['ambScaleCpaBetterPct', 'CPA لازم يكون أحسن من الهدف بـ % قبل التوسّع', 'number'],
  ['ambCreativeFatigueFreqThreshold', 'حد التكرار لإجهاد الكرييتف', 'number'],
  ['ambAllowAutoOpen', 'أوتوبايلوت: اسمح بفتح الحملات تلقائيًا (AI Operator)', 'bool'],
  ['ambAllowAutoPause', 'أوتوبايلوت: اسمح بالإيقاف التلقائي', 'bool'],
  ['ambAllowAutoScale', 'أوتوبايلوت: اسمح بالتوسع التلقائي (Auto Scale — التوسع يحتاج كمان زيادة الميزانية)', 'bool'],
  ['ambAllowAutoBudgetIncrease', 'أوتوبايلوت: اسمح بزيادة الميزانية', 'bool'],
  ['ambAllowAutoBudgetDecrease', 'أوتوبايلوت: اسمح بتقليل الميزانية', 'bool'],
  ['ambAllowDuplicationActions', 'أوتوبايلوت: اسمح بأكشنز التكرار', 'bool'],
  ['ambCloneNativeSchedule', 'نسخ وجدولة: استخدم جدولة Meta الأصلية (مراجعة فورية، لا صرف قبل الموعد)', 'bool'],
  ['ambAudienceBreakdownIntervalMinutes', 'الذكاء الحي: كل قد إيه نلتقط تقسيمات الجمهور (Age/Gender) بالدقائق', 'number'],
  ['ambLiveAlertsEnabled', 'الذكاء الحي: فعّل التنبيهات المستمرة على الحملات الشغالة', 'bool'],
  ['ambLiveAlertIntervalMinutes', 'الذكاء الحي: كل قد إيه نفحص تنبيهات الحملات الشغالة بالدقائق', 'number'],
  ['ambLiveAlertCpaThreshold', 'الذكاء الحي: نبّهني لو الـCPA تخطّى (ج.م — سيبه فاضي لإيقاف هذا التنبيه)', 'number'],
  ['ambLiveAlertSpendNoPurchaseThreshold', 'الذكاء الحي: نبّهني لو الصرف بدون مشتريات تخطّى (ج.م — سيبه فاضي لإيقاف هذا التنبيه)', 'number'],
];
async function renderSettings(panel) {
  const { settings } = await api.get('/api/ai-media-buyer/settings');
  panel.innerHTML = `
    <div class="card">
      <div class="section-title" style="margin-top:0;">إعدادات AI Media Buyer</div>
      <div class="faint" style="font-size:12px; margin-bottom:14px;">وضع "الموافقة" هو الافتراضي — مفيش تنفيذ على Meta من غير موافقتك. كل خيارات الأوتوبايلوت الخطيرة مقفولة افتراضيًا.</div>
      <div class="amb-field-grid">
        ${SETTING_FIELDS.map(([k, label, type, opts]) => {
          const v = settings[k];
          if (type === 'bool') return `<div class="field"><label style="display:flex; align-items:center; gap:8px; cursor:pointer;"><input type="checkbox" data-s="${k}" ${v ? 'checked' : ''} /> ${E(label)}</label></div>`;
          if (type === 'select') return `<div class="field"><label>${E(label)}</label><select data-s="${k}">${opts.map((o) => `<option value="${o}" ${o === v ? 'selected' : ''}>${o}</option>`).join('')}</select></div>`;
          return `<div class="field"><label>${E(label)}</label><input type="${type}" data-s="${k}" value="${v ?? ''}" step="any" /></div>`;
        }).join('')}
      </div>
      <div class="toolbar" style="margin-top:16px;">
        ${state.isAdmin ? '<button class="amb-btn primary" id="ambSaveSettings">حفظ الإعدادات</button>' : '<span class="faint">الحفظ متاح للـ ADMIN فقط.</span>'}
      </div>
    </div>
    ${state.isAdmin ? '<div class="card" style="margin-top:16px;"><div class="section-title" style="margin-top:0;">🔑 مفاتيح مزوّدي الميديا</div><div class="faint" style="font-size:12px; margin-bottom:10px;">اربطهم مرة واحدة هنا، وأدوات «الفيديوهات والصور» في رفع الكامبين وتاب «صفحة المنتج» بتستخدمهم. المفاتيح بتتخزن مشفّرة ومبتظهرش تاني.</div><div id="ambMediaKeys"></div></div>' : ''}`;
  if ($('ambMediaKeys')) mountMediaKeys($('ambMediaKeys'), { toast: (m, t) => UI.toast(m, t) });
  if ($('ambSaveSettings')) $('ambSaveSettings').onclick = async () => {
    const body = {};
    panel.querySelectorAll('[data-s]').forEach((el) => {
      if (el.type === 'checkbox') body[el.dataset.s] = el.checked;
      else if (el.type === 'number') body[el.dataset.s] = el.value === '' ? null : Number(el.value);
      else body[el.dataset.s] = el.value;
    });
    try { await api.put('/api/ai-media-buyer/settings', body); UI.toast('✅ اتحفظت الإعدادات'); route(); }
    catch (err) { UI.toast(err.message, 'error'); }
  };
}

// ===========================================================================
// ADVANCED CAMPAIGN SCHEDULING — per copied campaign. Configure WHEN a copied
// (PAUSED) campaign runs; the server-side scheduler activates/pauses it at the
// approved times with a live Meta revalidation. The browser is never in the
// execution loop.
// ===========================================================================
const SCHED_STATUS_AR = {
  PENDING_APPROVAL: ['بانتظار الموافقة', 'blue'],
  SCHEDULED: ['مجدولة', 'blue'],
  STARTING_SOON: ['تبدأ قريباً', 'yellow'],
  RUNNING: ['شغالة الآن', 'green'],
  ENDING_SOON: ['تنتهي قريباً', 'yellow'],
  ENDED: ['انتهت', 'gray'],
  PAUSED: ['تم إيقافها', 'gray'],
  CANCELLED: ['ألغيت الجدولة', 'gray'],
  FAILED: ['فشل التنفيذ', 'red'],
  NEEDS_INTERVENTION: ['تحتاج تدخل', 'red'],
};
const SCHED_MODE_AR = {
  RUN_NOW: 'تشغيل الآن',
  START_AT: 'تحديد تاريخ ووقت التشغيل',
  START_NO_END: 'تشغيل بدون وقت إيقاف',
  START_AND_END: 'تحديد تاريخ ووقت التشغيل والإيقاف',
};
const SCHED_TZ_OPTIONS = ['Africa/Cairo', 'UTC', 'Asia/Riyadh', 'Europe/Istanbul', 'Asia/Dubai'];

const schedState = { ticker: null, editing: {} }; // editing: { [cloneJobId]: true }

function schedHumanize(ms) {
  if (ms == null) return '';
  const past = ms < 0;
  let s = Math.abs(Math.round(ms / 1000));
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  const parts = [];
  if (d) parts.push(`${d} يوم`);
  if (h) parts.push(`${h} ساعة`);
  if (!d && m) parts.push(`${m} دقيقة`);
  if (!d && !h && !m) parts.push(`${s} ثانية`);
  const txt = parts.join(' و');
  return past ? `متأخر ${txt}` : txt;
}

function startSchedTicker() {
  if (schedState.ticker) return;
  schedState.ticker = setInterval(() => {
    const els = document.querySelectorAll('[data-cd]');
    if (!els.length) { clearInterval(schedState.ticker); schedState.ticker = null; return; }
    const now = Date.now();
    els.forEach((el) => {
      const t = new Date(el.dataset.cd).getTime();
      const mode = el.dataset.cdMode;
      const diff = t - now;
      if (mode === 'start') el.textContent = diff > 0 ? `تبدأ بعد: ${schedHumanize(diff)}` : `تبدأ الآن…`;
      else el.textContent = diff > 0 ? `متبقٍّ على الإيقاف: ${schedHumanize(diff)}` : `تنتهي الآن…`;
    });
  }, 1000);
}

function schedMetaStatusChip(s, job) {
  const st = s?.status || job?.status;
  if (job?.status === 'REJECTED') return '<span class="badge red">⛔ مرفوضة من Meta</span>';
  if (job?.status === 'SCHEDULED_NATIVE' || (s?.nativePrestaged && ['SCHEDULED', 'PENDING_APPROVAL'].includes(s?.status)))
    return '<span class="badge blue">🕒 قيد مراجعة Meta — بانتظار موعد التشغيل</span>';
  if (s?.status === 'RUNNING') return '<span class="badge green">🟢 شغالة الآن</span>';
  if (['CLONED_PAUSED', 'ACTIVATION_FAILED'].includes(job?.status) || ['SCHEDULED', 'PENDING_APPROVAL', 'PAUSED', 'ENDED', 'NEEDS_INTERVENTION'].includes(s?.status)) return '<span class="badge gray">⏸ متوقفة (PAUSED)</span>';
  if (job?.status === 'ACTIVATED') return '<span class="badge green">🟢 بدأ التشغيل</span>';
  return `<span class="badge gray">${E(st || '—')}</span>`;
}

/** The 4-option editor for a copied campaign with no active schedule yet. */
function scheduleEditorHtml(job) {
  const today = new Date().toISOString().slice(0, 10);
  return `<div class="amb-sched-editor" data-sched-editor="${job.id}">
    <div class="section-title" style="margin-top:0;">جدولة التشغيل — ${E(job.sourceCampaignName || job.destinationCampaignId || '')}</div>
    <div class="faint" style="font-size:12px; margin-bottom:10px;">الحملة اتنسخت <b>متوقفة</b>. حدّد إمتى تشتغل. مفيش أي تفعيل قبل موافقتك.</div>
    <div class="amb-sched-modes">
      ${Object.entries(SCHED_MODE_AR).map(([v, label], i) => `
        <label class="amb-sched-mode"><input type="radio" name="schedmode-${job.id}" value="${v}" ${i === 1 ? 'checked' : ''}/> ${E(label)}</label>`).join('')}
    </div>
    <div class="amb-field-grid" style="margin-top:10px;">
      <div class="field" data-when="START_AT START_NO_END START_AND_END">
        <label>تاريخ التشغيل</label><input type="date" data-f="startDate" min="${today}" value="${today}" />
      </div>
      <div class="field" data-when="START_AT START_NO_END START_AND_END">
        <label>وقت التشغيل</label><input type="time" data-f="startTime" value="09:00" />
      </div>
      <div class="field" data-when="START_AND_END">
        <label>تاريخ الإيقاف</label><input type="date" data-f="endDate" min="${today}" value="${today}" />
      </div>
      <div class="field" data-when="START_AND_END">
        <label>وقت الإيقاف</label><input type="time" data-f="endTime" value="23:30" />
      </div>
      <div class="field">
        <label>التوقيت الزمني</label>
        <select data-f="timezone">${SCHED_TZ_OPTIONS.map((t) => `<option value="${t}" ${t === 'Africa/Cairo' ? 'selected' : ''}>${t === 'Africa/Cairo' ? 'القاهرة (Africa/Cairo)' : t}</option>`).join('')}</select>
      </div>
    </div>
    <div class="amb-wizard-nav" style="margin-top:12px;">
      <span></span>
      <button class="amb-btn primary" data-sched-review="${job.id}" ${state.isAdmin ? '' : 'disabled'}>${state.isAdmin ? 'مراجعة الجدولة' : 'الجدولة متاحة للـ ADMIN فقط'}</button>
    </div>
  </div>`;
}

/** The card for an existing schedule (any state) — review/approve, countdown, manual controls, history. */
function scheduleCardHtml(s, job) {
  const [t, tone] = SCHED_STATUS_AR[s.displayStatus] || SCHED_STATUS_AR[s.status] || [s.status, 'gray'];
  const isPending = s.status === 'PENDING_APPROVAL';
  const isScheduled = s.status === 'SCHEDULED';
  const isRunning = s.status === 'RUNNING';
  const isDone = ['ENDED', 'PAUSED', 'CANCELLED', 'FAILED'].includes(s.status);
  const canEdit = ['PENDING_APPROVAL', 'SCHEDULED', 'NEEDS_INTERVENTION'].includes(s.status);
  const cd = isScheduled && s.startAt
    ? `<div class="amb-sched-cd" data-cd="${E(s.startAt)}" data-cd-mode="start">تبدأ بعد: ${E(schedHumanize(s.startsInMs))}</div>`
    : isRunning && s.endAt
      ? `<div class="amb-sched-cd" data-cd="${E(s.endAt)}" data-cd-mode="end">متبقٍّ على الإيقاف: ${E(schedHumanize(s.endsInMs))}</div>`
      : isRunning && !s.endAt
        ? `<div class="amb-sched-cd">شغالة — بدون إيقاف تلقائي</div>`
        : '';
  return `<div class="amb-sched-card" data-sched-card="${s.id}">
    <div class="amb-sched-card-h">
      <div>
        <div style="font-weight:800;">${E(s.campaignName || s.destinationCampaignId || '')}</div>
        <div class="faint" style="font-size:12px;">${E(s.sourceAccountName || '')} → ${E(s.destinationAccountName || s.destinationAccountId)}</div>
      </div>
      ${badge(t, tone)}
    </div>
    <div class="amb-sched-grid">
      <div><span class="rl">حالة Meta</span><span class="rv">${schedMetaStatusChip(s, job)}</span></div>
      <div><span class="rl">النوع</span><span class="rv">${E(SCHED_MODE_AR[s.mode] || s.mode)}</span></div>
      <div><span class="rl">سيتم تشغيل الحملة</span><span class="rv">${E(s.startLocalText || '—')}</span></div>
      <div><span class="rl">سيتم إيقاف الحملة</span><span class="rv">${s.endLocalText ? E(s.endLocalText) : 'بدون إيقاف تلقائي'}</span></div>
      <div><span class="rl">التوقيت</span><span class="rv">${E(s.timezone)}</span></div>
      <div><span class="rl">مدة التشغيل</span><span class="rv">${s.durationText ? E(s.durationText) : '—'}</span></div>
      ${s.approved ? `<div><span class="rl">الموافقة</span><span class="rv" style="color:var(--amb-green);font-weight:700;">✅ تمت الموافقة${s.approvedByName ? ` · ${E(s.approvedByName)}` : ''}</span></div>` : `<div><span class="rl">الموافقة</span><span class="rv" style="color:var(--amb-amber);font-weight:700;">⏳ بانتظار موافقتك</span></div>`}
      ${s.actualStartText ? `<div><span class="rl">بدأت فعليًا</span><span class="rv">${E(s.actualStartText)}</span></div>` : ''}
      ${s.actualEndText ? `<div><span class="rl">توقفت فعليًا</span><span class="rv">${E(s.actualEndText)}</span></div>` : ''}
    </div>
    ${cd ? `<div style="margin-top:8px;">${cd}</div>` : ''}
    ${(s.nativePrestaged || ['SCHEDULED_NATIVE', 'REJECTED', 'ACTIVATED'].includes(job?.status)) ? `
      <div class="amb-meta-review" data-meta-review="${s.cloneJobId || job?.id || ''}">
        <div class="amb-meta-review-h">
          <span>حالة مراجعة Meta</span>
          <button class="amb-btn sm ghost" data-meta-refresh="${s.cloneJobId || job?.id || ''}">تحديث من Meta</button>
        </div>
        <div class="amb-sched-grid">
          <div><span class="rl">موعد التشغيل</span><span class="rv">${E(s.startLocalText || '—')} · ${E(s.timezone || 'Africa/Cairo')}</span></div>
          <div><span class="rl">Meta Review</span><span class="rv" data-mr="review">${badge(...(META_REVIEW_AR[job?.status === 'REJECTED' ? 'REJECTED' : 'UNKNOWN']))}</span></div>
          <div><span class="rl">Delivery Status</span><span class="rv" data-mr="delivery">${badge(...(META_DELIVERY_AR[job?.status === 'ACTIVATED' ? 'DELIVERING' : 'SCHEDULED']))}</span></div>
          <div><span class="rl">قبل الموعد</span><span class="rv">لا مراجعة يدوية · لا صرف · Meta يبدأ التسليم تلقائيًا عند الموافقة</span></div>
        </div>
        <div class="faint" data-mr="feedback" style="font-size:11.5px;margin-top:4px;"></div>
      </div>` : ''}
    ${s.interventionReason ? `<div class="amb-batchnote" style="margin-top:8px;"><span>⚠️ ${E(s.interventionReason)}</span></div>` : ''}
    ${s.lastError ? `<div style="color:var(--amb-red);font-size:12px;margin-top:6px;">${E(s.lastError)}</div>` : ''}
    ${s.native ? `<div class="faint" style="font-size:11.5px;margin-top:10px;">جدولة Meta الأصلية على مستوى الدفعة — للتعديل أو الإلغاء استخدم أدوات الدفعة بالأعلى.</div>` : `<div class="toolbar" style="margin-top:12px; flex-wrap:wrap; gap:8px;">
      ${isPending && state.isAdmin ? `<button class="amb-btn primary" data-sa="approve" data-id="${s.id}">موافقة على الجدولة</button>` : ''}
      ${canEdit && state.isAdmin ? `<button class="amb-btn ghost" data-sa="edit" data-id="${s.id}">تعديل الجدولة</button>` : ''}
      ${!isRunning && !isDone && state.isAdmin ? `<button class="amb-btn" data-sa="runnow" data-id="${s.id}">تشغيل الآن</button>` : ''}
      ${isRunning && state.isAdmin ? `<button class="amb-btn danger" data-sa="pausenow" data-id="${s.id}">إيقاف الآن</button>` : ''}
      ${!isRunning && !isDone && state.isAdmin ? `<button class="amb-btn danger ghost" data-sa="cancel" data-id="${s.id}">إلغاء الجدولة</button>` : ''}
      ${s.edits && s.edits.length ? `<button class="amb-btn ghost" data-sa="history" data-id="${s.id}">السجل (${s.edits.length})</button>` : ''}
    </div>`}
    <div class="amb-sched-history" data-sched-history="${s.id}" hidden>
      ${(s.edits || []).map((e) => `<div class="faint" style="font-size:11.5px;">${fmtDT(e.at)} — ${e.material ? 'تعديل جوهري' : 'تعديل'}: ${E(JSON.stringify(e.to))}</div>`).join('')}
    </div>
  </div>`;
}

function wireScheduleEditor(mount, job, onDone) {
  const ed = mount.querySelector(`[data-sched-editor="${job.id}"]`);
  if (!ed) return;
  const applyMode = () => {
    const mode = ed.querySelector(`input[name="schedmode-${job.id}"]:checked`)?.value || 'START_AT';
    ed.querySelectorAll('[data-when]').forEach((f) => { f.style.display = f.dataset.when.split(' ').includes(mode) ? '' : 'none'; });
  };
  ed.querySelectorAll(`input[name="schedmode-${job.id}"]`).forEach((r) => { r.onchange = applyMode; });
  applyMode();
  const btn = ed.querySelector(`[data-sched-review="${job.id}"]`);
  if (btn) btn.onclick = async () => {
    const mode = ed.querySelector(`input[name="schedmode-${job.id}"]:checked`)?.value;
    const g = (f) => ed.querySelector(`[data-f="${f}"]`)?.value || '';
    const payload = { cloneJobId: job.id, mode, timezone: g('timezone') };
    if (mode !== 'RUN_NOW') { payload.startDate = g('startDate'); payload.startTime = g('startTime'); }
    if (mode === 'START_AND_END') { payload.endDate = g('endDate'); payload.endTime = g('endTime'); }
    btn.disabled = true; btn.textContent = '… بيجهّز المراجعة';
    try {
      await api.post('/api/ai-media-buyer/schedules', payload);
      schedState.editing[job.id] = false;
      UI.toast('📋 جاهزة للمراجعة — راجع وادّي موافقتك');
      onDone();
    } catch (e) { UI.toast(e.message, 'error'); btn.disabled = false; btn.textContent = 'مراجعة الجدولة'; }
  };
}

function wireScheduleCard(mount, s, onDone) {
  const card = mount.querySelector(`[data-sched-card="${s.id}"]`);
  if (!card) return;
  const mrBtn = card.querySelector('[data-meta-refresh]');
  if (mrBtn) {
    const load = async () => {
      const jid = mrBtn.dataset.metaRefresh;
      mrBtn.disabled = true; mrBtn.textContent = '… بيحدّث';
      try {
        const d = await api.get(`/api/ai-media-buyer/clone/jobs/${encodeURIComponent(jid)}/meta-status`);
        const live = d.live || {};
        const rv = card.querySelector('[data-mr="review"]');
        const dv = card.querySelector('[data-mr="delivery"]');
        const fb = card.querySelector('[data-mr="feedback"]');
        if (rv) rv.innerHTML = badge(...(META_REVIEW_AR[live.reviewStatus] || META_REVIEW_AR.UNKNOWN));
        if (dv) dv.innerHTML = badge(...(META_DELIVERY_AR[live.deliveryStatus] || META_DELIVERY_AR.NOT_DELIVERING));
        if (fb) fb.textContent = live.rejectedFeedback
          ? `سبب رفض Meta: ${typeof live.rejectedFeedback === 'string' ? live.rejectedFeedback : JSON.stringify(live.rejectedFeedback)}`
          : `آخر تحديث: ${new Date().toLocaleTimeString('ar-EG')} · حالة المهمة: ${E((CLONE_JOB_AR[d.jobStatus] || [d.jobStatus])[0])}`;
      } catch (e) { UI.toast(e.message, 'error'); }
      mrBtn.disabled = false; mrBtn.textContent = 'تحديث من Meta';
    };
    mrBtn.onclick = load;
    load(); // fetch once on render
  }
  card.querySelectorAll('[data-sa]').forEach((btn) => {
    btn.onclick = async () => {
      const act = btn.dataset.sa;
      const id = btn.dataset.id;
      if (act === 'history') { const h = card.querySelector(`[data-sched-history="${id}"]`); if (h) h.hidden = !h.hidden; return; }
      if (act === 'edit') {
        schedState.editing[s.cloneJobId] = true;
        // The editor only lives in the clone RESULT view — jump there if this
        // card is on the dashboard (hashchange → route() re-renders it).
        if (mount.id === 'ambCloneSchedules') { onDone(); return; }
        cloneState.batchId = s.batchId; cloneState.step = 6;
        location.hash = 'clone';
        return;
      }
      let ok = true; let ep = '';
      if (act === 'approve') { ep = `/approve`; ok = await UI.confirmModal({ title: 'موافقة على الجدولة', message: `بموافقتك، السيرفر هيفعّل الحملة "${E(s.campaignName || '')}" في <b>${E(s.startLocalText || '')}</b>${s.endLocalText ? ` ويوقفها في <b>${E(s.endLocalText)}</b>` : ' ويسيبها شغالة لحد ما توقفها يدويًا'}. التفعيل والإيقاف مصرّح بيهم من دلوقتي، والسيرفر بيعيد التحقق من حالة Meta وقت التنفيذ. متابعة؟`, confirmLabel: 'موافقة على الجدولة', danger: true }); }
      else if (act === 'runnow') { ep = `/run-now`; ok = await UI.confirmModal({ title: 'تشغيل الآن', message: `هيتم تفعيل الحملة "${E(s.campaignName || '')}" فورًا بعد إعادة التحقق من حالة Meta. متابعة؟`, confirmLabel: 'تشغيل الآن', danger: true }); }
      else if (act === 'pausenow') { ep = `/pause-now`; ok = await UI.confirmModal({ title: 'إيقاف الآن', message: `هيتم إيقاف الحملة "${E(s.campaignName || '')}" فورًا. متابعة؟`, confirmLabel: 'إيقاف الآن', danger: true }); }
      else if (act === 'cancel') { ep = `/cancel`; ok = await UI.confirmModal({ title: 'إلغاء الجدولة', message: 'الحملة هتفضل متوقفة (PAUSED). متابعة؟', confirmLabel: 'إلغاء الجدولة', danger: true }); }
      if (!ok) return;
      btn.disabled = true;
      try {
        await api.post(`/api/ai-media-buyer/schedules/${id}${ep}`, {});
        UI.toast('✅ تم');
        onDone();
      } catch (e) { UI.toast(e.message, 'error'); btn.disabled = false; }
    };
  });
}

/** Schedule area inside the clone RESULT view — one block per copied campaign. */
async function renderCloneSchedules(mount, batch) {
  const eligible = (batch.jobs || []).filter((jb) => ['CLONED_PAUSED', 'SCHEDULED_NATIVE', 'REJECTED', 'ACTIVATED', 'ACTIVATION_FAILED'].includes(jb.status));
  if (!eligible.length) { mount.innerHTML = ''; return; }
  let schedules = [];
  try { schedules = await api.get(`/api/ai-media-buyer/schedules?batchId=${encodeURIComponent(batch.batchId)}`); } catch { /* ignore */ }
  const byJob = {};
  for (const s of schedules) {
    if (!byJob[s.cloneJobId] || s.id > byJob[s.cloneJobId].id) byJob[s.cloneJobId] = s;
  }
  // Batch-level native scheduling makes the job SCHEDULED_NATIVE with no
  // per-campaign schedule row — synthesize a read-only card from the batch.
  const batchNativeStart = batch.startAtCairo || null;
  const synthNative = (jb) => ({
    id: `native-${jb.id}`, cloneJobId: jb.id, batchId: batch.batchId,
    campaignName: jb.sourceCampaignName, destinationCampaignId: jb.destinationCampaignId,
    sourceAccountName: batch.source?.name, destinationAccountName: jb.destinationAccountName, destinationAccountId: jb.destinationAccountId,
    mode: 'START_AT', timezone: 'Africa/Cairo',
    startAt: jb.scheduledActivationAt || null,
    startLocalText: batchNativeStart ? String(batchNativeStart).replace('T', ' — ') : (jb.scheduledActivationAt ? fmtDT(jb.scheduledActivationAt) : '—'),
    endLocalText: null, status: jb.status === 'REJECTED' ? 'NEEDS_INTERVENTION' : 'SCHEDULED',
    displayStatus: 'SCHEDULED', approved: true, nativePrestaged: true, native: true,
    edits: [], startsInMs: jb.scheduledActivationAt ? new Date(jb.scheduledActivationAt).getTime() - Date.now() : null,
  });
  mount.innerHTML = `
    <div class="section-title">جدولة الحملات المنسوخة</div>
    <div class="amb-sched-list">
      ${eligible.map((jb) => {
        let s = byJob[jb.id];
        const isNativeJob = ['SCHEDULED_NATIVE', 'REJECTED'].includes(jb.status) || (jb.status === 'ACTIVATED' && !s);
        if (!s && isNativeJob) s = synthNative(jb);
        const active = s && !['CANCELLED', 'ENDED'].includes(s.status);
        if ((active && !schedState.editing[jb.id]) || (s && s.native)) return `<div class="amb-sched-slot" data-slot="${jb.id}">${scheduleCardHtml(s, jb)}</div>`;
        return `<div class="amb-sched-slot" data-slot="${jb.id}">${scheduleEditorHtml(jb)}${s && ['CANCELLED', 'ENDED'].includes(s.status) ? `<div class="faint" style="font-size:11.5px;margin-top:6px;">آخر جدولة: ${E((SCHED_STATUS_AR[s.status] || [s.status])[0])} — ${E(s.startLocalText || '')}</div>` : ''}</div>`;
      }).join('')}
    </div>`;
  const refresh = () => renderCloneSchedules(mount, batch);
  eligible.forEach((jb) => {
    let s = byJob[jb.id];
    const isNativeJob = ['SCHEDULED_NATIVE', 'REJECTED'].includes(jb.status) || (jb.status === 'ACTIVATED' && !s);
    if (!s && isNativeJob) s = synthNative(jb);
    const active = s && !['CANCELLED', 'ENDED'].includes(s.status);
    if ((active && !schedState.editing[jb.id]) || (s && s.native)) wireScheduleCard(mount, s, refresh);
    else wireScheduleEditor(mount, jb, refresh);
  });
  startSchedTicker();
}

/** Dashboard section: "الحملات المنقولة والمجدولة". */
async function renderHomeSchedules(mount) {
  let schedules = [];
  try { schedules = await api.get('/api/ai-media-buyer/schedules?limit=100'); } catch { mount.innerHTML = ''; return; }
  if (!schedules.length) { mount.innerHTML = ''; return; }
  const order = { NEEDS_INTERVENTION: 0, FAILED: 1, PENDING_APPROVAL: 2, RUNNING: 3, SCHEDULED: 4, ENDED: 6, PAUSED: 6, CANCELLED: 7 };
  const active = schedules.filter((s) => !['ENDED', 'PAUSED', 'CANCELLED'].includes(s.status)).sort((a, b) => (order[a.status] ?? 5) - (order[b.status] ?? 5) || new Date(a.startAt) - new Date(b.startAt));
  const done = schedules.filter((s) => ['ENDED', 'PAUSED', 'CANCELLED'].includes(s.status)).slice(0, 8);
  const pending = active.filter((s) => s.status === 'PENDING_APPROVAL');

  mount.innerHTML = `
    <div class="amb-panel" style="margin-top:18px;">
      <div class="amb-section-h"><div class="t">${ic('clock', 'ic')} الحملات المنقولة والمجدولة</div>
        <span class="amb-sort">${active.length} نشطة${pending.length ? ` · ${pending.length} بانتظار موافقتك` : ''}</span></div>
      ${pending.length ? `
        <div class="amb-sched-pending">
          <div class="section-title" style="margin-top:4px;">بانتظار موافقتك</div>
          ${pending.map((s) => scheduleCardHtml(s, null)).join('')}
        </div>` : ''}
      <div class="amb-sched-list" style="margin-top:10px;">
        ${active.filter((s) => s.status !== 'PENDING_APPROVAL').map((s) => scheduleCardHtml(s, null)).join('') || '<div class="faint" style="font-size:12px;">مفيش حملات مجدولة نشطة.</div>'}
      </div>
      ${done.length ? `<details style="margin-top:10px;"><summary class="faint" style="font-size:12px;cursor:pointer;">جدولات منتهية (${done.length})</summary>
        <div class="amb-sched-list" style="margin-top:8px;">${done.map((s) => scheduleCardHtml(s, null)).join('')}</div></details>` : ''}
    </div>`;
  const refresh = () => renderHomeSchedules(mount);
  [...pending, ...active, ...done].forEach((s) => wireScheduleCard(mount, s, refresh));
  startSchedTicker();
}

// ---------------------------------------------------------------------------
// CAMPAIGN LAUNCH BUILDER ("رفع الكامبين") — Phase D: the wizard UI only.
// Reuses the Clone & Schedule stepper pattern (amb-steps/amb-wizard-nav/
// amb-radio-row/amb-check-row — zero new CSS needed) and the real Phase C
// discovery endpoints. Saves a DRAFT AmbLaunchJob via the Phase B backend.
// Publish is NOT implemented here — step 9 is shown but never reachable,
// and step 8's only real action is "حفظ كمسودة" (save draft). No video is
// uploaded, no Campaign/AdSet/Ad/Creative is created on Meta anywhere in
// this file.
// ---------------------------------------------------------------------------
const LAUNCH_STEPS = ['📦 المنتج', 'الحساب', 'إعداد الكامبين', 'Ad Sets', 'المنصات والصفحة والجمهور', 'الفيديوهات والصور', 'عدد الكامبينات', 'النصوص والروابط', 'مراجعة', 'النشر'];
const LAUNCH_CONVERSION_EVENTS = [
  { v: 'PURCHASE', l: 'شراء' },
  { v: 'INITIATED_CHECKOUT', l: 'بدء عملية الشراء' },
  { v: 'ADD_TO_CART', l: 'إضافة للسلة' },
  { v: 'CONTENT_VIEW', l: 'مشاهدة المحتوى' },
];

const launchState = {
  step: 1,
  jobId: null,          // generated once per wizard session — the idempotency key for "حفظ كمسودة"
  // Smart Decision Center Phase 1 — the deterministic root entity, Step 1.
  stores: null,
  storeId: null,
  storeName: null,
  products: null,
  _productsLoadedForStore: null, // guards against re-fetching products on every render while staying on the same store
  productId: null,
  productName: null,
  accounts: null,
  adAccountId: null,
  adAccountName: null,
  adAccountTimezoneName: null, // the real connected ad account's IANA timezone — never a hardcoded Cairo assumption
  assetsByAccount: {},  // { [adAccountId]: { account, pages, instagram, pixels, pagesVerified, instagramReadable } }
  baseName: 'Cup - Test',
  budgetMode: 'CBO',
  cboDailyBudget: '',
  aboBudgets: [],        // parallel to adSetsPerCampaign — [{ dailyBudget }]
  adSetsPerCampaign: 3,
  adsPerAdSet: 3,
  startMode: 'NOW', // NOW | SCHEDULED — always follows launchMode (PAUSED_REVIEW by default: nothing is scheduled)
  startDate: '',
  startTime: '00:00',
  launchMode: 'PAUSED_REVIEW', // NOW | SCHEDULED | PAUSED_REVIEW — see launchBuilder.js: only SCHEDULED ever auto-activates
  biddingMode: 'AUTOMATIC',    // AUTOMATIC | BID_CAP — AUTOMATIC (no cap) is Meta's own default, never derived from the daily budget
  bidCapAmount: '',
  platforms: { facebook: true, instagram: true },
  pageId: null,
  pageName: null,
  instagramId: null,
  instagramKind: null,
  instagramUsername: null,
  pixelId: null,
  pixelName: null,
  conversionEvent: 'PURCHASE',
  perCampaignPixel: false,
  // Final core execution step — real ad-set targeting. 'BROAD' (the default
  // for every wizard session, including every one before this feature
  // existed) sends NOTHING extra to the backend — buildTargeting() on the
  // server treats it exactly like no targeting at all.
  targeting: { mode: 'BROAD', genders: 'ALL', ageMin: 18, ageMax: 65, geoRegions: [], placementsMode: 'AUTOMATIC', interests: [] }, // mode: BROAD | CUSTOM | SMART («AI Smart Targeting» — CUSTOM + real Meta interests)
  smart: null, // { status: 'idle'|'loading'|'ready'|'error', productId, result, applied, error }
  campaignCount: 1,
  copyMode: 'SAME',       // SAME | DIFFERENT
  campaigns: [{ name: 'Cup - Test', primaryText: '', headline: '', websiteUrl: '', pixelId: null }],
  savedJob: null,         // last successful "save draft" response
  busy: false,
  jobStarted: false,      // whether POST /launch/jobs/:jobId/start has succeeded — the shell job videos attach to
  videos: [],             // [{ slotKey, file, name, size, duration, thumbnailUrl, contentHash, status, progress:{sent,total}, error, warning, dedupSlot, metaVideoId, restored }]
  videosRestored: false,  // whether we've already pulled any already-registered slots back from a resumed session
  queueProgress: null,    // last GET /launch/jobs/:jobId/queue-status response — the bulk publish queue's real persisted state (Phase G)
  queuePoll: null,        // setInterval handle while the queue is PUBLISHING — cleared the moment it isn't, or when leaving Step 8
};

function launchUUID() {
  try { return crypto.randomUUID(); } catch { return 'l-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); }
}
function egpToMinor(v) { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null; }
// Real IANA-timezone-aware local->UTC conversion — mirrors the backend's
// authoritative launchBuilder.js:localWallClockToUtcDate() exactly (same
// algorithm: naive UTC guess, then correct by that zone's real offset AT
// that instant via Intl). Used here ONLY for Review's own "Meta-resolved
// schedule" preview line — the backend recomputes this itself from the raw
// startDate/startTime/timezone fields and is the one actually sent to Meta,
// per the standing rule of never trusting a frontend-computed value for
// something this consequential. Never a hardcoded Cairo +3 assumption.
function launchLocalToUtcDate(dateStr, timeStr, ianaTimeZone) {
  const [Y, M, D] = String(dateStr || '').split('-').map(Number);
  const [h, mi] = String(timeStr || '00:00').split(':').map(Number);
  if (!Y || !M || !D) return null;
  const tz = ianaTimeZone || 'Africa/Cairo';
  const naiveUtcMs = Date.UTC(Y, M - 1, D, h || 0, mi || 0, 0);
  try {
    const dtf = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const parts = dtf.formatToParts(new Date(naiveUtcMs)).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
    const hour24 = parts.hour === '24' ? '00' : parts.hour;
    const asIfUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(hour24), Number(parts.minute), Number(parts.second));
    const offsetMinutes = (asIfUtc - naiveUtcMs) / 60000;
    return new Date(naiveUtcMs - offsetMinutes * 60000);
  } catch { return null; }
}

/** Keeps launchState.campaigns in sync with campaignCount — preserves already-edited entries by index, auto-names new ones from baseName, never drops an edited entry just because the count changed and changed back. */
function syncLaunchCampaigns() {
  const n = launchState.campaignCount;
  const cur = launchState.campaigns;
  const next = [];
  for (let i = 0; i < n; i++) {
    next.push(cur[i] || { name: n === 1 ? launchState.baseName : `${launchState.baseName} ${i + 1}`, primaryText: '', headline: '', websiteUrl: '', pixelId: null });
  }
  launchState.campaigns = next;
}

function launchCurrentAssets() {
  return launchState.adAccountId ? launchState.assetsByAccount[launchState.adAccountId] : null;
}

// Persists the wizard's own configuration fields (never the video File
// objects — those can't survive a reload anyway; video readiness is always
// re-pulled fresh from amb_launch_video_assets via syncLaunchVideosFromBackend,
// per the standing rule that video state is never trusted from frontend
// memory alone) so a browser refresh mid-wizard never loses the account/
// budget/pixel/campaign-copy choices the owner already made. Best-effort —
// a private-browsing tab or blocked storage just means this session behaves
// as it always did (nothing persisted), never a hard failure.
const LAUNCH_STORAGE_KEY = 'amb_launch_wizard_v1';
const LAUNCH_PERSISTED_FIELDS = ['instagramKind', 'step', 'jobId', 'jobStarted', 'storeId', 'storeName', 'productId', 'productName', 'adAccountId', 'adAccountName', 'adAccountTimezoneName', 'baseName', 'budgetMode', 'cboDailyBudget', 'aboBudgets', 'adSetsPerCampaign', 'adsPerAdSet', 'startMode', 'startDate', 'startTime', 'launchMode', 'biddingMode', 'bidCapAmount', 'platforms', 'pageId', 'pageName', 'instagramId', 'instagramUsername', 'pixelId', 'pixelName', 'conversionEvent', 'perCampaignPixel', 'targeting', 'smart', 'campaignCount', 'copyMode', 'campaigns'];
function saveLaunchSnapshot() {
  try {
    const snap = {};
    for (const k of LAUNCH_PERSISTED_FIELDS) snap[k] = launchState[k];
    localStorage.setItem(LAUNCH_STORAGE_KEY, JSON.stringify(snap));
  } catch { /* best-effort only — never blocks the wizard */ }
}
function loadLaunchSnapshot() {
  try {
    const raw = localStorage.getItem(LAUNCH_STORAGE_KEY);
    if (!raw) return false;
    Object.assign(launchState, JSON.parse(raw));
    launchState.startMode = launchState.launchMode === 'SCHEDULED' ? 'SCHEDULED' : 'NOW'; // drafts saved with the old default said «scheduled» while the mode was «paused»
    return true;
  } catch { return false; }
}
function clearLaunchSnapshot() {
  try { localStorage.removeItem(LAUNCH_STORAGE_KEY); } catch { /* best-effort */ }
}

let launchSnapshotLoadAttempted = false;
async function renderLaunch(panel) {
  if (!launchSnapshotLoadAttempted) { loadLaunchSnapshot(); launchSnapshotLoadAttempted = true; }
  panel.innerHTML = `
    <div style="display:flex; justify-content:flex-end; gap:8px; margin-bottom:10px;">
      <button class="amb-btn ghost sm" id="ambLaunchHistoryBtn">📜 الحملات السابقة</button>
      <button class="amb-btn ghost sm" id="ambLaunchNewBtn">➕ إنشاء كامبين جديد</button>
    </div>
    <div id="ambLaunchBody"><div class="amb-loading">جارِ التحميل…</div></div>`;
  $('ambLaunchNewBtn').onclick = () => launchConfirmAndStartNew();
  $('ambLaunchHistoryBtn').onclick = () => launchShowHistory();
  await renderLaunchStep();
}

/** The one true "fresh wizard" state — used by every "start new" entry point (Step 1's own button, the persistent toolbar, the Review-screen CTA) so they can never drift out of sync. */
function launchFreshDefaults() {
  return {
    step: 1, jobId: null, jobStarted: false,
    storeId: null, storeName: null, productId: null, productName: null, products: null, _productsLoadedForStore: null,
    adAccountId: null, adAccountName: null, adAccountTimezoneName: null,
    baseName: 'Cup - Test', budgetMode: 'CBO', cboDailyBudget: '', aboBudgets: [], adSetsPerCampaign: 3, adsPerAdSet: 3,
    startMode: 'NOW', startDate: '', startTime: '00:00', launchMode: 'PAUSED_REVIEW', biddingMode: 'AUTOMATIC', bidCapAmount: '',
    platforms: { facebook: true, instagram: true },
    pageId: null, pageName: null, instagramId: null, instagramUsername: null, pixelId: null, pixelName: null,
    conversionEvent: 'PURCHASE', perCampaignPixel: false, campaignCount: 1, copyMode: 'SAME',
    campaigns: [{ name: 'Cup - Test', primaryText: '', headline: '', websiteUrl: '', pixelId: null }],
    targeting: { mode: 'BROAD', genders: 'ALL', ageMin: 18, ageMax: 65, geoRegions: [], placementsMode: 'AUTOMATIC', interests: [] }, smart: null, // a new campaign never inherits the previous audience (or its Smart proposal)
    savedJob: null, videos: [], videosRestored: false, queueProgress: null, viewingHistory: false,
  };
}

/**
 * Clears only the FRONTEND wizard state — never touches anything on the
 * server. The completed/in-progress job (and every real Meta object it
 * ever created) stays exactly as it is; it just stops being what this
 * browser tab is currently editing. A brand-new jobId is generated lazily
 * the same way it always has been — the first time the new session reaches
 * "حفظ كمسودة" (see launchUUID()/ambLaunchSaveDraft) — so it's never the
 * old job's id and nothing is ever appended to the old job.
 */
function launchStartFreshJobState() {
  launchStopQueuePolling();
  clearLaunchSnapshot();
  Object.assign(launchState, launchFreshDefaults());
  renderLaunchStep();
}

/**
 * The one entry point every "➕ إنشاء كامبين جديد" control calls. No
 * confirmation needed when the current job is already COMPLETE (starting a
 * new one is non-destructive by definition — nothing about it can still be
 * lost). Otherwise asks first, since the job is still DRAFT/PUBLISHING/
 * PARTIAL/ACTION_REQUIRED and the user should know they're stepping away
 * from it (the job itself is never touched either way — this is purely
 * about not silently losing sight of unfinished work).
 */
function launchConfirmAndStartNew() {
  const status = launchState.queueProgress?.jobStatus || null;
  if (launchState.jobId && status !== 'COMPLETE') {
    const msg = status
      ? `طلب النشر الحالي (${launchState.jobId}) لسه في حالة "${status}" ومكتملش. هيفضل محفوظ زي ما هو بالظبط — تقدر ترجعله من "الحملات السابقة" — بس مش هيبقى مفتوح هنا تاني. تكمل بإنشاء كامبين جديد؟`
      : 'هتبدأ طلب رفع كامبين جديد من الصفر. البيانات المحفوظة محليًا للطلب الحالي هتتمسح من المتصفح (أي حاجة اتحفظت فعلاً على السيرفر هتفضل موجودة). تكمل؟';
    if (!confirm(msg)) return;
  }
  launchStartFreshJobState();
}

function launchStepper() {
  return `<div class="amb-steps">${LAUNCH_STEPS.map((s, i) => {
    const n = i + 1;
    const reachable = n <= 9; // step 10 (النشر) is not implemented yet — visible, never reachable
    const cls = !reachable ? '' : launchState.step === n ? 'active' : launchState.step > n ? 'done' : '';
    return `<div class="amb-step ${cls}" style="${reachable ? '' : 'opacity:.45;'}" title="${reachable ? '' : 'غير متاح بعد'}">
      <span class="n">${launchState.step > n && reachable ? '✓' : n}</span><span class="l">${E(s)}</span>
    </div>`;
  }).join('<span class="amb-step-sep"></span>')}</div>`;
}

async function renderLaunchStep() {
  const body = $('ambLaunchBody');
  if (!body) return;
  body.classList.add('lp-theme');
  if (launchState.step !== 5 || launchState.viewingHistory) launchGlobeDispose(); // the 3D planet only exists on its own step (frees the GPU)
  saveLaunchSnapshot();
  body.innerHTML = '<div class="amb-loading">جارِ التحميل…</div>';
  try {
    if (launchState.viewingHistory) return renderLaunchHistory(body);
    if (launchState.step === 1) return renderLaunchProduct(body);
    if (launchState.step === 2) return renderLaunchAccount(body);
    if (launchState.step === 3) return renderLaunchSetup(body);
    if (launchState.step === 4) return renderLaunchAdSets(body);
    if (launchState.step === 5) return renderLaunchPlatforms(body);
    if (launchState.step === 6) return renderLaunchVideos(body);
    if (launchState.step === 7) return renderLaunchCount(body);
    if (launchState.step === 8) return renderLaunchCopy(body);
    if (launchState.step === 9) return renderLaunchReview(body);
  } catch (err) {
    body.innerHTML = `<div class="amb-panel amb-empty">⚠️ ${E(err.message || err)}</div>
      <div class="toolbar" style="margin-top:12px;"><button class="amb-btn" id="ambLaunchRetry">إعادة المحاولة</button></div>`;
    const r = $('ambLaunchRetry'); if (r) r.onclick = () => renderLaunchStep();
  }
}

// ---- Premium step header + nav (shared by all nine steps). PRESENTATION ONLY. ----
const LAUNCH_STEP_TITLES = ['اختيار المنتج', 'اختيار الحساب الإعلاني', 'إعداد الكامبين', 'Ad Sets والميزانية', 'المنصات والصفحة والجمهور', 'الفيديوهات والصور', 'عدد الكامبينات', 'النصوص والروابط', 'مراجعة الحملة'];
const LAUNCH_STEP_SUBS = ['اختر المنتج الذي ستشغّل عليه حملتك', 'اختر الحساب الإعلاني الذي ستُنشأ عليه الحملة', 'حدّد هدف الحملة واسمها ونوع الميزانية', 'عدد المجموعات والإعلانات والميزانيات واستراتيجية المزايدة ووضع التشغيل', 'المنصات والصفحة والبيكسل والاستهداف الجغرافي', 'ارفع الفيديوهات والصور التي ستُستخدم في الإعلانات', 'اختر عدد الكامبينات التي سيتم إنشاؤها', 'اكتب النص الأساسي والعنوان ورابط الموقع', 'راجع كل إعدادات الحملة قبل الحفظ والنشر'];
const LAUNCH_STEP_ICONS = ['package', 'card', 'sliders', 'layers', 'globe', 'video', 'megaphone', 'fileText', 'clipboard'];
function launchStepHead(n) {
  return `<div class="lp-stephead"><span class="lp-stepnum">${n}</span><div class="lp-stepttl"><h2>${E(LAUNCH_STEP_TITLES[n - 1] || '')}</h2><p>${E(LAUNCH_STEP_SUBS[n - 1] || '')}</p></div><span class="lp-stepico">${lucide(LAUNCH_STEP_ICONS[n - 1] || 'sparkles', 22)}</span></div>`;
}
function launchNav(backStep, nextLabel, nextEnabled) {
  return `<div class="amb-wizard-nav lp-nav">
    ${backStep ? `<button class="amb-btn ghost" id="ambLaunchBack">${lucide('arrowRight', 16)}<span>رجوع</span></button>` : '<span></span>'}
    <button class="amb-btn primary" id="ambLaunchNext" ${nextEnabled ? '' : 'disabled'}><span>${E(nextLabel)}</span>${lucide('arrowLeft', 16)}</button>
  </div>`;
}
function wireLaunchNav(backStep, onNext) {
  const b = $('ambLaunchBack'); if (b) b.onclick = () => { launchState.step = backStep; renderLaunchStep(); };
  const n = $('ambLaunchNext'); if (n) n.onclick = onNext;
}

// ---- Launch History ("الحملات السابقة") — read-only browsing of every past
// launch job, never editable/publishable from here. ----
const LAUNCH_JOB_STATUS_AR = {
  DRAFT: 'مسودة', VALIDATING: 'قيد التحقق', READY: 'جاهز للنشر', PUBLISHING: '⏳ قيد النشر',
  PARTIAL: '🟠 متوقف جزئيًا', COMPLETE: '✅ مكتمل', FAILED: '🔴 فشل', CANCELLED: 'أُلغي',
};

function launchShowHistory() {
  launchState._preHistoryStep = launchState.step;
  launchState.viewingHistory = true;
  launchState._historyDetailJobId = null;
  renderLaunchStep();
}
function launchCloseHistory() {
  launchState.viewingHistory = false;
  launchState._historyDetailJobId = null;
  launchState.step = launchState._preHistoryStep || 1;
  renderLaunchStep();
}

async function renderLaunchHistory(body) {
  if (launchState._historyDetailJobId) return renderLaunchHistoryDetail(body, launchState._historyDetailJobId);

  body.innerHTML = '<div class="amb-loading">جارِ التحميل…</div>';
  let jobs = [];
  try { jobs = (await api.get('/api/ai-media-buyer/launch/jobs', { limit: 50 })).jobs || []; }
  catch (e) { body.innerHTML = `<div class="amb-panel amb-empty">⚠️ ${E(e.message)}</div>`; return; }

  const rows = jobs.map((j) => {
    const cfg = JSON.parse(j.config_json || '{}');
    const totalAdSets = (j.campaign_count || 0) * (j.ad_sets_per_campaign || 0);
    const totalAds = totalAdSets * (j.ads_per_ad_set || 0);
    const dailyBudgetEgp = j.budget_mode === 'CBO'
      ? (cfg.budget?.cbo?.dailyBudgetMinor || 0) / 100
      : ((cfg.budget?.abo?.adSets || []).reduce((s, a) => s + (Number(a.dailyBudgetMinor) || 0), 0) / 100) * (j.campaign_count || 1);
    const actionNeeded = (j.campaigns || []).some((c) => c.human_action_required);
    const statusLabel = actionNeeded ? '🟠 محتاج تدخل منك' : (LAUNCH_JOB_STATUS_AR[j.status] || j.status);
    const campaignNames = (j.campaigns || []).map((c) => c.name).filter(Boolean).join(' + ') || '—';
    return `<div class="amb-obj-row" style="flex-direction:column; align-items:flex-start; gap:4px; cursor:pointer;" data-history-job="${E(j.job_id)}">
      <div style="display:flex; justify-content:space-between; width:100%;">
        <b>${E(campaignNames)}</b>
        <span>${E(statusLabel)}</span>
      </div>
      <div class="faint" style="font-size:12px;">
        ${new Date(j.created_at).toLocaleDateString('ar-EG')} · ${E(j.ad_account_name || j.ad_account_id || '—')} ·
        ${j.campaign_count || 0} كامبين · ${totalAdSets} Ad Set · ${totalAds} إعلان · ${fmtEGP(dailyBudgetEgp)}/يوم
      </div>
    </div>`;
  }).join('');

  body.innerHTML = `
    <div class="amb-panel">
      <div class="section-title" style="margin-top:0; display:flex; justify-content:space-between; align-items:center;">
        <span>📜 الحملات السابقة</span>
        <button class="amb-btn ghost sm" id="ambLaunchHistoryClose">🔙 رجوع</button>
      </div>
      ${jobs.length ? `<div class="amb-derived">${rows}</div>` : '<div class="amb-empty">مفيش طلبات سابقة لسه.</div>'}
    </div>`;
  $('ambLaunchHistoryClose').onclick = () => launchCloseHistory();
  body.querySelectorAll('[data-history-job]').forEach((el) => {
    el.onclick = () => { launchState._historyDetailJobId = el.dataset.historyJob; renderLaunchStep(); };
  });
}

async function renderLaunchHistoryDetail(body, jobId) {
  body.innerHTML = '<div class="amb-loading">جارِ التحميل…</div>';
  let job, progress;
  try {
    [job, progress] = await Promise.all([
      api.get(`/api/ai-media-buyer/launch/jobs/${jobId}`),
      api.get(`/api/ai-media-buyer/launch/jobs/${jobId}/queue-status`),
    ]);
  } catch (e) { body.innerHTML = `<div class="amb-panel amb-empty">⚠️ ${E(e.message)}</div>`; return; }

  const cfg = JSON.parse(job.config_json || '{}');
  const dailyBudgetEgp = job.budget_mode === 'CBO'
    ? (cfg.budget?.cbo?.dailyBudgetMinor || 0) / 100
    : ((cfg.budget?.abo?.adSets || []).reduce((s, a) => s + (Number(a.dailyBudgetMinor) || 0), 0) / 100) * (job.campaign_count || 1);

  body.innerHTML = `
    <div class="amb-panel">
      <div class="section-title" style="margin-top:0; display:flex; justify-content:space-between; align-items:center;">
        <span>📜 ${E(job.campaigns.map((c) => c.name).join(' + ') || job.job_id)}</span>
        <div style="display:flex; gap:8px;">
          <button class="amb-btn ghost sm" id="ambLaunchHistoryBackToList">🔙 قائمة الحملات</button>
          <button class="amb-btn ghost sm" id="ambLaunchHistoryClose2">إغلاق</button>
        </div>
      </div>
      <div class="faint" style="font-size:12px; margin-bottom:10px;">للاطّلاع فقط — الطلب ده مش قابل للتعديل أو النشر من هنا. رقم الطلب: <code>${E(job.job_id)}</code></div>
      <div class="amb-review-grid">
        <div><span class="rl">الحساب الإعلاني</span><span class="rv">${E(job.ad_account_name || job.ad_account_id)}</span></div>
        <div><span class="rl">تاريخ الإنشاء</span><span class="rv">${new Date(job.created_at).toLocaleString('ar-EG')}</span></div>
        <div><span class="rl">Facebook Page</span><span class="rv">${E(job.page_name || job.page_id || '—')}</span></div>
        <div><span class="rl">Instagram</span><span class="rv">${job.instagram_id ? '@' + E(job.instagram_username || job.instagram_id) : '—'}</span></div>
        <div><span class="rl">نوع الميزانية</span><span class="rv">${E(job.budget_mode)}</span></div>
        <div><span class="rl">الميزانية اليومية الإجمالية</span><span class="rv">${fmtEGP(dailyBudgetEgp)}</span></div>
        <div><span class="rl">حالة الطلب</span><span class="rv">${E(LAUNCH_JOB_STATUS_AR[job.status] || job.status)}</span></div>
      </div>
      ${launchQueueProgressHtml(progress)}
    </div>`;
  $('ambLaunchHistoryBackToList').onclick = () => { launchState._historyDetailJobId = null; renderLaunchStep(); };
  $('ambLaunchHistoryClose2').onclick = () => launchCloseHistory();
}

// ---- Step 1 · PRODUCT (Smart Decision Center Phase 1 — the deterministic
// root entity: Store -> Product -> everything downstream). A store-tagged
// product only shows for its own store; an untagged (legacy) product shows
// for every store — mirrors the exact backward-compatible convention the
// backend itself already documents on Product.store_id. This is a UI
// convenience list only; the real enforcement is server-side. ----
/** Client-side name search over the already-loaded product list (search-as-you-type, no extra request — the backend already returns every launchable product for the store in one call) + a note when the search hides everything so an empty result never looks like "no products at all". */
function launchProductListHtml(products) {
  const q = (launchState._productSearch || '').trim().toLowerCase();
  const pf = launchState._productFilter || 'ALL'; const ps = launchState._productSort || 'NEW';
  let filtered = q ? products.filter((p) => (p.product_name || '').toLowerCase().includes(q) || (p.sku || '').toLowerCase().includes(q)) : products.slice();
  if (pf === 'SKU') filtered = filtered.filter((p) => !!p.sku); else if (pf === 'NOSKU') filtered = filtered.filter((p) => !p.sku);
  if (ps === 'AZ') filtered.sort((a, b) => String(a.product_name || '').localeCompare(String(b.product_name || ''), 'ar'));
  if (filtered.length === 0) return `<div class="lp-empty" style="grid-column:1/-1">${q ? `مفيش منتج اسمه بيحتوي على "${E(launchState._productSearch)}".` : 'مفيش منتجات بالفلتر ده.'}</div>`;
  return filtered.map((p) => {
    const price = Number(p.selling_price); const sel = launchState.productId === p.id;
    return `<label class="lp-pcard ${sel ? 'sel' : ''}">
      <input type="radio" name="ambLaunchProduct" value="${p.id}" ${sel ? 'checked' : ''} />
      <span class="lp-pmedia">${lucide('package', 36)}<span class="lp-pcheck">${lucide('check', 14)}</span></span>
      <b class="lp-pname">${E(p.product_name)}</b>
      <span class="lp-pmeta"><small>${p.sku ? E(p.sku) : 'بدون SKU'}</small>${Number.isFinite(price) && price > 0 ? `<em>${E(fmtEGP(price))}</em>` : ''}</span>
    </label>`;
  }).join('');
}
function wireLaunchProductRadios(container, products) {
  container.querySelectorAll('input[name="ambLaunchProduct"]').forEach((r) => {
    r.onchange = () => {
      launchState.productId = Number(r.value);
      launchState.productName = products.find((p) => p.id === launchState.productId)?.product_name || null;
      launchState._productSkipped = false;
      if (launchState.smart) { launchState.smart = null; if (launchState.targeting.mode === 'SMART') launchState.targeting.interests = []; }
      renderLaunchStep();
    };
  });
}
async function renderLaunchProduct(body) {
  if (!launchState.stores) {
    const r = await api.get('/api/ai-media-buyer/launch/stores');
    launchState.stores = r.stores || [];
    if (!launchState.storeId && launchState.stores.length === 1) launchState.storeId = launchState.stores[0].id;
  }
  const stores = launchState.stores || [];
  if (launchState.storeId && !launchState._productsLoadedForStore) {
    const r = await api.get(`/api/ai-media-buyer/launch/products?storeId=${encodeURIComponent(launchState.storeId)}`);
    launchState.products = r.products || [];
    launchState._productsLoadedForStore = launchState.storeId;
  }
  const products = launchState.storeId ? (launchState.products || []) : [];
  const winnersBanner = launchState._prefillWinners ? `
    <div class="lp-card lp-winners">
      <button id="ambLaunchDismissWinners" class="lp-xbtn" title="إغلاق">${lucide('x', 14)}</button>
      <h3 class="lp-card-h"><span class="lp-hico">${lucide('sparkles', 18)}</span>بيانات الفائزين من مركز القرار الذكي</h3>
      <div class="lp-note" style="margin:0 0 10px">المعالج ده لسه مش بيدعم استهداف جمهور/محافظات مباشر — الحملة هتبقى Broad. استخدم البيانات دي كمرجع لما تراجع/تضبط الاستهداف في Meta Ads Manager بعد النشر.</div>
      <div class="amb-derived">
        <div class="amb-derived-row"><span>كرياتيف فائز</span><b>${E(String(launchState._prefillWinners.creative || '—').slice(0, 50))}</b></div>
        <div class="amb-derived-row"><span>Hook فائز</span><b>${E(String(launchState._prefillWinners.hook || '—').slice(0, 50))}</b></div>
        <div class="amb-derived-row"><span>الجمهور الأقوى</span><b>${E(launchState._prefillWinners.segment || '—')}</b></div>
      </div>
    </div>` : '';
  const pf = launchState._productFilter || 'ALL'; const ps = launchState._productSort || 'NEW';
  body.innerHTML = `
    ${launchStepper()}
    ${launchStepHead(1)}
    ${winnersBanner}
    <section class="lp-card">
      <h3 class="lp-card-h"><span class="lp-hico">${lucide('store', 18)}</span>المتجر والمنتج</h3>
      ${stores.length > 1 ? `
        <div class="lp-field" style="max-width:340px; margin:0 0 14px;">
          <label for="ambLaunchStoreSelect">المتجر</label>
          <select class="amb-input" id="ambLaunchStoreSelect">
            <option value="">— اختار متجر —</option>
            ${stores.map((s) => `<option value="${E(s.id)}" ${launchState.storeId === s.id ? 'selected' : ''}>${E(s.name || s.id)}</option>`).join('')}
          </select>
        </div>` : ''}
      ${!launchState.storeId ? '<div class="lp-empty">اختار متجر الأول عشان تشوف منتجاته.</div>' : `
        <div class="lp-toolbar">
          <div class="lp-search">${lucide('search', 16)}<input type="text" class="amb-input" id="ambLaunchProductSearch" placeholder="دوّر باسم المنتج..." value="${E(launchState._productSearch || '')}" /></div>
          <button type="button" class="amb-btn sm lp-ghostbtn" id="ambLaunchRefreshProducts" title="لو لسه ضايف منتج على Easy Orders من ثانية وعايز يظهر فورًا">${lucide('refresh', 15)}<span>تحديث القائمة</span></button>
        </div>
        ${products.length ? `
        <div class="lp-chiprow" id="ambLaunchProductFilters">
          ${[['ALL', 'الكل'], ['SKU', 'له SKU'], ['NOSKU', 'بدون SKU']].map(([k, l]) => `<button type="button" class="lp-fchip ${pf === k ? 'on' : ''}" data-pf="${k}">${l}</button>`).join('')}
          <span class="lp-chipsep"></span>
          ${[['NEW', 'الأحدث'], ['AZ', 'أبجديًا']].map(([k, l]) => `<button type="button" class="lp-fchip ${ps === k ? 'on' : ''}" data-ps="${k}">${l}</button>`).join('')}
          <small class="lp-count">${products.length} منتج</small>
        </div>
        <div class="lp-pgrid" id="ambLaunchProductList">${launchProductListHtml(products)}</div>
        <div class="lp-skip">
          <label class="lp-checkline">
            <input type="checkbox" id="ambLaunchSkipProduct" ${launchState._productSkipped ? 'checked' : ''} />
            <span>الحملة مش مرتبطة بمنتج معين دلوقتي — هربطه بعدين يدويًا</span>
          </label>
        </div>` : '<div class="lp-empty">مفيش منتجات نشطة لهذا المتجر. لو لسه ضايف منتج على Easy Orders، دوس "تحديث القائمة" فوق.</div>'}`}
    </section>
    ${launchNav(0, 'التالي: الحساب الإعلاني', !!launchState.productId || !!launchState._productSkipped)}`;
  const reList = () => { const listEl = $('ambLaunchProductList'); if (listEl) { listEl.innerHTML = launchProductListHtml(products); wireLaunchProductRadios(listEl, products); } };
  const searchInput = $('ambLaunchProductSearch');
  if (searchInput) {
    searchInput.oninput = (e) => { launchState._productSearch = e.target.value; reList(); };
  }
  body.querySelectorAll('[data-pf]').forEach((b) => { b.onclick = () => { launchState._productFilter = b.dataset.pf; body.querySelectorAll('[data-pf]').forEach((x) => x.classList.toggle('on', x === b)); reList(); }; });
  body.querySelectorAll('[data-ps]').forEach((b) => { b.onclick = () => { launchState._productSort = b.dataset.ps; body.querySelectorAll('[data-ps]').forEach((x) => x.classList.toggle('on', x === b)); reList(); }; });
  const refreshBtn = $('ambLaunchRefreshProducts');
  if (refreshBtn) {
    refreshBtn.onclick = async () => {
      refreshBtn.disabled = true; refreshBtn.querySelector('span').textContent = 'بيحدّث...';
      try {
        const r = await api.get(`/api/ai-media-buyer/launch/products?storeId=${encodeURIComponent(launchState.storeId)}&refresh=1`);
        launchState.products = r.products || [];
        UI.toast('✅ تم تحديث قائمة المنتجات من Easy Orders');
      } catch (err) {
        UI.toast(err.message, 'error');
      } finally {
        renderLaunchStep();
      }
    };
  }
  wireLaunchProductRadios(body, products);
  const skipBox = $('ambLaunchSkipProduct');
  if (skipBox) {
    skipBox.onchange = (e) => {
      launchState._productSkipped = e.target.checked;
      // Skipping and picking a real product are mutually exclusive — checking the box clears any radio selection made so far.
      if (e.target.checked) { launchState.productId = null; launchState.productName = null; }
      renderLaunchStep();
    };
  }
  const dismissWinners = $('ambLaunchDismissWinners');
  if (dismissWinners) dismissWinners.onclick = () => { launchState._prefillWinners = null; renderLaunchStep(); };
  const storeSel = $('ambLaunchStoreSelect');
  if (storeSel) storeSel.onchange = (e) => {
    launchState.storeId = e.target.value || null;
    launchState.storeName = stores.find((s) => s.id === launchState.storeId)?.name || null;
    launchState.productId = null; launchState.productName = null; launchState._productSkipped = false;
    launchState.products = null; launchState._productsLoadedForStore = null; launchState._productSearch = '';
    renderLaunchStep();
  };
  wireLaunchNav(0, () => {
    if (!launchState.productId && !launchState._productSkipped) return;
    launchState.step = 2; renderLaunchStep();
  });
}

// ---- Step 2 · AD ACCOUNT ----
async function renderLaunchAccount(body) {
  if (!launchState.accounts) {
    const r = await api.get('/api/ai-media-buyer/launch/discovery/ad-accounts');
    launchState.accounts = r.accounts || [];
    if (!launchState.adAccountId && r.selectedAdAccountId) launchState.adAccountId = (isViewOnly() ? state.account : r.selectedAdAccountId);
  }
  const accts = launchState.accounts || [];
  const chosen = accts.find((a) => a.id === launchState.adAccountId);
  body.innerHTML = `
    ${launchStepper()}
    ${launchStepHead(2)}
    <section class="lp-card">
      <div class="lp-toolbar">
        <div class="lp-search">${lucide('search', 16)}<input type="search" class="amb-input" id="ambLaunchAcctSearch" placeholder="ابحث بالاسم أو الـ ID..." autocomplete="off" /></div>
        <small class="lp-count">${accts.length} حساب متاح على الاتصال الحالي بـ Meta</small>
        ${launchState.jobId ? `<button class="amb-btn ghost sm lp-ghostbtn" id="ambLaunchStartNew" title="يمسح المسودة المحفوظة محليًا في المتصفح بس — مش هيمسح أي فيديو أو طلب محفوظ على السيرفر">${lucide('trash', 15)}<span>بدء طلب جديد</span></button>` : ''}
      </div>
      ${launchState.jobId ? `<div class="lp-note" style="margin:0 0 12px">مكمّل طلب سابق — رقم الطلب: <code>${E(launchState.jobId)}</code>${launchState.videos.length ? ` · ${launchState.videos.length} ملف محفوظ` : ''}</div>` : ''}
      ${accts.length ? `<div class="lp-agrid" id="ambLaunchAcctList">${accts.map((a) => {
        const active = Number(a.accountStatus) === 1; const sel = launchState.adAccountId === a.id;
        return `<label class="lp-acard ${sel ? 'sel' : ''}" data-acct-text="${E(`${a.name || ''} ${a.id} ${a.businessName || ''}`.toLowerCase())}">
          <span class="lp-av">${E(lpInitial(a.name || a.id))}</span>
          <span class="lp-atext"><b>${E(a.name || a.id)}</b><small class="lp-idline">${E(a.id)}</small>
            <span class="lp-ameta">${a.currency ? `<i>${E(a.currency)}</i>` : ''}${a.timezoneName ? `<i>${E(a.timezoneName)}</i>` : ''}${a.businessName ? `<i>${lucide('briefcase', 12)} ${E(a.businessName)}</i>` : ''}</span></span>
          <span class="lp-status ${active ? 'ok' : 'bad'}">${active ? 'نشط' : 'غير نشط'}</span>
          <input type="radio" name="ambLaunchAcct" value="${E(a.id)}" ${sel ? 'checked' : ''} />
        </label>`; }).join('')}</div>` : '<div class="lp-empty">مفيش حسابات إعلانية متاحة — تأكد إن اتصال Meta شغال من الإعدادات.</div>'}
      ${chosen ? `<div class="lp-hintline2">العملة: ${E(chosen.currency || '—')} · التوقيت: ${E(chosen.timezoneName || '—')}</div>` : ''}
    </section>
    ${launchNav(1, 'التالي: إعداد الكامبين', !!launchState.adAccountId)}`;
  const startNew = $('ambLaunchStartNew');
  if (startNew) startNew.onclick = () => launchConfirmAndStartNew();
  const acctSearch = $('ambLaunchAcctSearch');
  if (acctSearch) acctSearch.oninput = () => { const q = acctSearch.value.trim().toLowerCase(); body.querySelectorAll('[data-acct-text]').forEach((el) => { el.hidden = !!q && !el.dataset.acctText.includes(q); }); };
  body.querySelectorAll('input[name="ambLaunchAcct"]').forEach((r) => {
    r.onchange = () => {
      if (launchState.adAccountId !== r.value) {
        if (launchState.videos.length && !confirm('تغيير الحساب الإعلاني هيلغي الفيديوهات والصور اللي رفعتها لحد دلوقتي (مرفوعة على حساب مختلف) — تكمل؟')) { renderLaunchStep(); return; }
        launchState.adAccountId = r.value;
        launchState.adAccountName = accts.find((a) => a.id === r.value)?.name || null;
        launchState.pageId = null; launchState.pageName = null;
        launchState.instagramId = null; launchState.instagramUsername = null; launchState.instagramKind = null;
        launchState.pixelId = null; launchState.pixelName = null;
        if (launchState.videos.length) { launchState.videos = []; launchState.jobId = null; launchState.jobStarted = false; launchState.videosRestored = false; }
      }
      renderLaunchStep();
    };
  });
  wireLaunchNav(1, () => {
    if (!launchState.adAccountId) return;
    const acct = accts.find((a) => a.id === launchState.adAccountId);
    launchState.adAccountName = acct?.name || launchState.adAccountName;
    // The real ad account's own IANA timezone — never hardcoded Cairo. This
    // is what makes the schedule step's local->UTC conversion authoritative
    // instead of assuming every account is Africa/Cairo.
    launchState.adAccountTimezoneName = acct?.timezoneName || launchState.adAccountTimezoneName || 'Africa/Cairo';
    launchState.step = 3; renderLaunchStep();
  });
}

// ---- Step 3 · CAMPAIGN SETUP ----
async function renderLaunchSetup(body) {
  const OBJ = [['cart', 'المبيعات', 'Sales', true], ['users', 'العملاء المحتملون', 'Leads', false], ['pointer', 'الزيارات', 'Traffic', false], ['message', 'التفاعل', 'Engagement', false], ['eye', 'الوعي', 'Awareness', false]];
  const nameLen = String(launchState.baseName || '').length;
  body.innerHTML = `
    ${launchStepper()}
    ${launchStepHead(3)}
    <section class="lp-card">
      <h3 class="lp-card-h"><span class="lp-hico">${lucide('target', 18)}</span>الهدف</h3>
      <div class="lp-objs" role="radiogroup" aria-label="هدف الحملة">
        ${OBJ.map(([ic, ar, en, on]) => `<div class="lp-obj ${on ? 'sel' : 'off'}" role="radio" aria-checked="${on}" ${on ? '' : 'aria-disabled="true"'}><span class="lp-objico">${lucide(ic, 24)}</span><b>${ar}</b><small>${en}${on ? '' : ' · غير مدعوم حاليًا'}</small>${on ? `<span class="lp-pcheck">${lucide('check', 14)}</span>` : ''}</div>`).join('')}
      </div>
      <div class="lp-note" style="margin-top:10px">النسخة الحالية من معالج الرفع بتدعم هدف <b>المبيعات (Sales)</b> فقط.</div>
    </section>
    <section class="lp-card">
      <h3 class="lp-card-h"><span class="lp-hico">${lucide('type', 18)}</span>اسم الكامبين</h3>
      <div class="lp-field" style="margin:0"><input class="amb-input" id="ambLaunchBaseName" value="${E(launchState.baseName)}" placeholder="مثال: Cup - Test" /><small class="lp-counter" id="lpNameCount">${nameLen} حرف</small></div>
    </section>
    <section class="lp-card">
      <h3 class="lp-card-h"><span class="lp-hico">${lucide('dollar', 18)}</span>نوع الميزانية</h3>
      <div class="lp-modes">
        <button type="button" class="lp-mode lp-modebtn ${launchState.budgetMode === 'CBO' ? 'sel' : ''}" data-bm="CBO"><span><b>CBO</b><small>ميزانية واحدة على مستوى الكامبين</small></span><span class="lp-pcheck">${lucide('check', 14)}</span></button>
        <button type="button" class="lp-mode lp-modebtn ${launchState.budgetMode === 'ABO' ? 'sel' : ''}" data-bm="ABO"><span><b>ABO</b><small>ميزانية منفصلة لكل Ad Set (هتحددها في الخطوة الجاية)</small></span><span class="lp-pcheck">${lucide('check', 14)}</span></button>
      </div>
    </section>
    ${launchNav(2, 'التالي: Ad Sets', !!launchState.baseName.trim())}`;
  $('ambLaunchBaseName').oninput = (e) => { launchState.baseName = e.target.value; $('lpNameCount').textContent = `${e.target.value.length} حرف`; if (launchState.campaignCount === 1) launchState.campaigns[0].name = e.target.value; };
  body.querySelectorAll('[data-bm]').forEach((b) => { b.onclick = () => { launchState.budgetMode = b.dataset.bm; renderLaunchStep(); }; });
  wireLaunchNav(2, () => {
    const name = ($('ambLaunchBaseName').value || '').trim();
    if (!name) { UI.toast('اسم الكامبين مطلوب.', 'error'); return; }
    launchState.baseName = name;
    syncLaunchCampaigns();
    launchState.step = 4; renderLaunchStep();
  });
}


// ---- Step 4 · AD SETS (count, ads/adset, budget amounts, schedule) ----
function lpStepper(id, value, label, icon) {
  return `<div class="lp-numcard"><span class="lp-numico">${lucide(icon, 20)}</span><span class="lp-numlab">${label}</span>
    <div class="lp-stepper"><button type="button" class="lp-stepbtn" data-step-for="${id}" data-d="1" aria-label="زيادة">${lucide('plus', 16)}</button>
    <input class="amb-input" type="number" min="1" max="50" id="${id}" value="${value}" />
    <button type="button" class="lp-stepbtn" data-step-for="${id}" data-d="-1" aria-label="نقص">${lucide('minus', 16)}</button></div></div>`;
}
function lpOpt(name, value, checked, title, sub, icon) {
  return `<label class="lp-opt ${checked ? 'sel' : ''}"><input type="radio" name="${name}" value="${value}" ${checked ? 'checked' : ''} />
    <span class="lp-optico">${lucide(icon, 20)}</span><span class="lp-opttxt"><b>${title}</b><small>${sub}</small></span><span class="lp-pcheck">${lucide('check', 14)}</span></label>`;
}
async function renderLaunchAdSets(body) {
  while (launchState.aboBudgets.length < launchState.adSetsPerCampaign) launchState.aboBudgets.push({ dailyBudget: '' });
  launchState.aboBudgets.length = launchState.adSetsPerCampaign;

  const scheduled = launchState.launchMode === 'SCHEDULED';
  const bidCap = launchState.biddingMode === 'BID_CAP';
  const launchModeHint = {
    NOW: '🟢 هيتبني بالكامل دلوقتي، لكن هيفضل متوقف (PAUSED) — إنت اللي هتفعّله يدويًا لما تكون جاهز. (زي دلوقتي بالظبط)',
    PAUSED_REVIEW: '🟡 هيتبني بالكامل، ويفضل متوقف (PAUSED) للمراجعة — مفيش أي تفعيل تلقائي أبدًا.',
    SCHEDULED: '🔵 هيتبني بالكامل قبل الموعد بوقت كافي (تقدر تشوفه على Meta فورًا)، وهيبدأ تلقائيًا بالظبط في الموعد المحدد من غير أي تدخل يدوي.',
  }[launchState.launchMode];
  body.innerHTML = `
    ${launchStepper()}
    ${launchStepHead(4)}
    <section class="lp-card">
      <h3 class="lp-card-h"><span class="lp-hico">${lucide('layers', 18)}</span>عدد الـ Ad Sets والإعلانات</h3>
      <div class="lp-twocol">
        ${lpStepper('ambLaunchAdSets', launchState.adSetsPerCampaign, 'عدد الـ Ad Sets لكل Campaign', 'layers')}
        ${lpStepper('ambLaunchAdsPerSet', launchState.adsPerAdSet, 'عدد الإعلانات داخل كل Ad Set', 'image')}
      </div>
    </section>
    <section class="lp-card">
      <h3 class="lp-card-h"><span class="lp-hico">${lucide('dollar', 18)}</span>الميزانية <small class="lp-badge">${launchState.budgetMode}</small></h3>
      ${launchState.budgetMode === 'CBO' ? `
        <div class="lp-field" style="max-width:300px; margin:0;">
          <label for="ambLaunchCboBudget">ميزانية الكامبين اليومية (جنيه)</label>
          <input class="amb-input" type="number" min="1" id="ambLaunchCboBudget" value="${E(launchState.cboDailyBudget)}" placeholder="مثال: 500" />
        </div>` : `
        <div class="lp-sub">ميزانية كل Ad Set (جنيه/يوم)</div>
        <div class="lp-budgets" id="ambLaunchAboBudgets">
          ${launchState.aboBudgets.map((a, i) => `<div class="lp-budget"><span>Ad Set ${i + 1}</span><input class="amb-input sm" type="number" min="1" data-abo="${i}" value="${E(a.dailyBudget)}" /></div>`).join('')}
        </div>`}
    </section>
    <section class="lp-card">
      <h3 class="lp-card-h"><span class="lp-hico">${lucide('target', 18)}</span>استراتيجية عرض السعر (Bid Strategy)</h3>
      <div class="lp-opts">
        ${lpOpt('ambLaunchBidding', 'AUTOMATIC', !bidCap, 'تلقائي (Highest Volume)', 'الافتراضي — Meta تحسّن السعر تلقائيًا', 'zap')}
        ${lpOpt('ambLaunchBidding', 'BID_CAP', bidCap, 'حد أقصى للمزايدة (Bid Cap)', 'تحدد أعلى سعر مسموح بدفعه', 'shield')}
      </div>
      <div id="ambLaunchBidCapFields" style="${bidCap ? '' : 'display:none;'} margin-top:12px;">
        <div class="lp-field" style="max-width:260px; margin:0;"><label for="ambLaunchBidCapAmount">الحد الأقصى (جنيه)</label><input class="amb-input" type="number" min="1" id="ambLaunchBidCapAmount" value="${E(launchState.bidCapAmount)}" placeholder="مثال: 15" /></div>
      </div>
    </section>
    <section class="lp-card">
      <h3 class="lp-card-h"><span class="lp-hico">${lucide('clock', 18)}</span>وضع التشغيل (Launch Mode)</h3>
      <div class="lp-opts three">
        ${lpOpt('ambLaunchMode', 'NOW', launchState.launchMode === 'NOW', 'تشغيل الآن', 'يُبنى الآن ويبقى متوقفًا', 'play')}
        ${lpOpt('ambLaunchMode', 'SCHEDULED', scheduled, 'تشغيل في موعد محدد', 'يبدأ تلقائيًا في الموعد', 'calendar')}
        ${lpOpt('ambLaunchMode', 'PAUSED_REVIEW', launchState.launchMode === 'PAUSED_REVIEW', 'إنشاء متوقف للمراجعة', 'لا تفعيل تلقائي أبدًا', 'pause')}
      </div>
      <div class="lp-note" style="margin-top:12px">${launchModeHint}</div>
      <div id="ambLaunchStartFields" style="${scheduled ? '' : 'display:none;'} margin-top:12px;">
        <div class="lp-twocol" style="max-width:480px;">
          <div class="lp-field"><label for="ambLaunchStartDate">التاريخ (القاهرة)</label><input class="amb-input" type="date" id="ambLaunchStartDate" min="${E(cairoDateStr(0))}" value="${E(launchState.startDate || cairoDateStr(1))}" /></div>
          <div class="lp-field"><label for="ambLaunchStartTime">الوقت (القاهرة)</label><input class="amb-input" type="time" id="ambLaunchStartTime" value="${E(launchState.startTime)}" /></div>
        </div>
      </div>
    </section>
    ${launchNav(3, 'التالي: المنصات والصفحة والبيكسل', true)}`;

  body.querySelectorAll('[data-step-for]').forEach((b) => {
    b.onclick = () => {
      const inp = $(b.dataset.stepFor); if (!inp) return;
      const next = Math.min(50, Math.max(1, (Number(inp.value) || 1) + Number(b.dataset.d)));
      if (String(next) === String(inp.value)) return;
      inp.value = next; inp.dispatchEvent(new Event('change', { bubbles: true }));
    };
  });
  $('ambLaunchAdSets').onchange = (e) => { launchState.adSetsPerCampaign = Math.max(1, Number(e.target.value) || 1); renderLaunchStep(); };
  $('ambLaunchAdsPerSet').onchange = (e) => { launchState.adsPerAdSet = Math.max(1, Number(e.target.value) || 1); saveLaunchSnapshot(); };
  const cbo = $('ambLaunchCboBudget'); if (cbo) cbo.oninput = (e) => { launchState.cboDailyBudget = e.target.value; };
  body.querySelectorAll('[data-abo]').forEach((inp) => { inp.oninput = (e) => { launchState.aboBudgets[Number(e.target.dataset.abo)].dailyBudget = e.target.value; }; });
  body.querySelectorAll('input[name="ambLaunchBidding"]').forEach((r) => {
    r.onchange = () => { launchState.biddingMode = r.value; renderLaunchStep(); };
  });
  const bca = $('ambLaunchBidCapAmount'); if (bca) bca.oninput = (e) => { launchState.bidCapAmount = e.target.value; };
  body.querySelectorAll('input[name="ambLaunchMode"]').forEach((r) => {
    r.onchange = () => { launchState.launchMode = r.value; launchState.startMode = r.value === 'SCHEDULED' ? 'SCHEDULED' : 'NOW'; renderLaunchStep(); };
  });
  const sd = $('ambLaunchStartDate'); if (sd) sd.onchange = (e) => { launchState.startDate = e.target.value; };
  const st = $('ambLaunchStartTime'); if (st) st.onchange = (e) => { launchState.startTime = e.target.value; };

  wireLaunchNav(3, () => {
    if (launchState.budgetMode === 'CBO') {
      launchState.cboDailyBudget = $('ambLaunchCboBudget').value;
      if (!(egpToMinor(launchState.cboDailyBudget) > 0)) { UI.toast('ميزانية الكامبين اليومية مطلوبة ولازم تكون أكبر من صفر.', 'error'); return; }
    } else {
      const bad = launchState.aboBudgets.some((a) => !(egpToMinor(a.dailyBudget) > 0));
      if (bad) { UI.toast('كل Ad Set لازم ميزانية أكبر من صفر.', 'error'); return; }
    }
    if (launchState.biddingMode === 'BID_CAP') {
      launchState.bidCapAmount = $('ambLaunchBidCapAmount').value;
      if (!(egpToMinor(launchState.bidCapAmount) > 0)) { UI.toast('لازم تحدد قيمة حد أقصى للمزايدة أكبر من صفر، أو اختار "تلقائي".', 'error'); return; }
    }
    if (launchState.launchMode === 'SCHEDULED') {
      launchState.startDate = $('ambLaunchStartDate').value;
      launchState.startTime = $('ambLaunchStartTime').value;
      if (!launchState.startDate) { UI.toast('لازم تحدد تاريخ البدء، أو تختار وضع تشغيل تاني.', 'error'); return; }
      if (!cloneStartInFuture(launchState.startDate, launchState.startTime)) { UI.toast('لازم يكون تاريخ ووقت البدء في المستقبل.', 'error'); return; }
    }
    launchState.step = 5; renderLaunchStep();
  });
}

// ---- Step 5 · PLATFORMS, PAGE & PIXEL ----
// The bundled discovery (getAccountIdentities → ad-account/business-level
// Instagram lists) can miss an Instagram account connected DIRECTLY to a
// specific Page rather than surfaced at the ad-account/business level —
// this was the real production bug (ads created Facebook-only, needing a
// manual "Add Instagram placement" fix). Lazily resolves the SELECTED
// Page's own real connected Instagram identity via the existing
// /api/meta/page-instagram endpoint (already used successfully by Clone &
// Schedule) and merges it in, preferring it over the bundled list.
async function launchResolvePageInstagram(pageId) {
  if (!pageId) return null;
  const assets = launchCurrentAssets();
  if (!assets) return null;
  assets.pageInstagramCache = assets.pageInstagramCache || {};
  assets.pageEnsureAsked = assets.pageEnsureAsked || {};
  // a cached «no linked Instagram» answer from a read made while Instagram was NOT selected hasn't tried to create the Page-backed identity yet → ask again (once) now that Instagram is wanted
  if (pageId in assets.pageInstagramCache && (assets.pageInstagramCache[pageId] || !launchState.platforms.instagram || assets.pageEnsureAsked[pageId])) return assets.pageInstagramCache[pageId];
  try {
    if (launchState.platforms.instagram && !(assets.instagram || []).length) assets.pageEnsureAsked[pageId] = true;
    // ensure=1: when the Page has neither a linked Instagram account nor a Page-backed identity, the server creates the Page-backed one (what Ads Manager does) so the launch is not blocked
    const wantEnsure = launchState.platforms.instagram && !(assets.instagram || []).length; // only when the ad account lists NO real Instagram (never create a stand-in next to a real one)
    const r = await api.get('/api/meta/page-instagram', { pageId, ...(wantEnsure ? { ensure: 1 } : {}) });
    const ig = r?.instagram || null;
    assets.pageBackedCache = assets.pageBackedCache || {}; if (!ig && r?.pageBacked?.id) assets.pageBackedCache[pageId] = r.pageBacked;
    if (!r?.rateLimited && !ig && !r?.pageBacked?.id && wantEnsure) { assets.pageIgUnavailable = assets.pageIgUnavailable || {}; assets.pageIgUnavailable[pageId] = r?.createError || 'NONE'; }
    if (r?.rateLimited && !ig) { assets.igRateLimited = true; return null; } // Meta throttled the read: «unknown», never cached as «no Instagram»
    assets.igRateLimited = false;
    assets.pageInstagramCache[pageId] = ig;
    if (ig?.id && !assets.instagram.some((g) => g.id === ig.id)) assets.instagram = [ig, ...assets.instagram];
    return ig;
  } catch { assets.igRateLimited = true; return null; } // the request itself failed (slow server / dropped connection): «unknown», never cached as «no Instagram»
}

/**
 * Which Instagram identity the launch uses — ONE rule, applied the same way when the step opens and when a Page is picked:
 *   1. a real Instagram professional account linked to the Page (e.g. @trendy.store2020) — always wins, and REPLACES an earlier automatic Page-backed pick (that pick is only a stand-in);
 *   2. otherwise the ONLY real account the ad account lists (more than one → the owner chooses, nothing is guessed);
 *   3. otherwise the Page's own (page-backed) identity.
 * A real account the owner picked by hand is never overridden.
 */
function launchAutoPickInstagram(pageLinked) {
  if (!launchState.platforms.instagram) return;
  const A = launchCurrentAssets(); const pick = (id, name, kind) => { launchState.instagramId = id; launchState.instagramUsername = name; launchState.instagramKind = kind; };
  const standIn = launchState.instagramKind === 'PAGE_BACKED'; // an automatic stand-in, never the owner's own choice of a real account
  if (pageLinked?.id) { if (!launchState.instagramId || standIn) pick(pageLinked.id, pageLinked.username, 'LINKED'); return; }
  const acct = A?.instagram || [];
  if (acct.length === 1 && (!launchState.instagramId || standIn)) { pick(acct[0].id, acct[0].username, 'LINKED'); return; }
  if (acct.length > 1) { if (standIn) { launchState.instagramId = null; launchState.instagramUsername = null; launchState.instagramKind = null; } return; } // several real accounts exist: the owner picks — nothing is guessed, no Page-backed stand-in
  if (!launchState.instagramId) { const pb = (A?.pageBackedCache || {})[launchState.pageId]; if (pb?.id) pick(pb.id, pb.username || launchState.pageName, 'PAGE_BACKED'); }
}

// ---- Step 5 · premium layout + interactive 3D globe (js/launch-globe.js). PRESENTATION ONLY: the same ids, inputs, state and handlers as before; the globe never writes targeting. ----
const LP_QUICK_CITIES = [{ ar: 'القاهرة' }, { ar: 'الإسكندرية' }, { ar: 'الجيزة' }, { ar: 'المنصورة' }, { ar: 'طنطا' }];
const lpInitial = (n) => (String(n || '?').trim()[0] || '?').toUpperCase();
const lpNorm = (x) => String(x || '').replace(/[ً-ٰٟ]/g, '').replace(/[إأآا]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').toLowerCase().trim();
let launchGlobe = { ctl: null, stage: null, mounting: false, failed: null };
function launchGlobeDispose() { try { launchGlobe.ctl?.dispose(); } catch { /* best effort */ } launchGlobe = { ctl: null, stage: null, mounting: false, failed: null }; }
window.addEventListener('pagehide', launchGlobeDispose);
function launchGlobeStage() { if (!launchGlobe.stage) { launchGlobe.stage = document.createElement('div'); launchGlobe.stage.className = 'lp-globe-stage'; launchGlobe.stage.id = 'lpGlobeStage'; } return launchGlobe.stage; }
async function launchGlobeEnsure(card) {
  const stage = launchGlobeStage(); const slot = card.querySelector('#lpGlobeSlot'); if (slot) slot.replaceWith(stage); // the WebGL canvas lives in ONE persistent element: re-rendering the step never rebuilds the planet
  const msg = card.querySelector('#lpGlobeMsg');
  if (launchGlobe.ctl) { msg?.remove(); launchGlobe.ctl.setRegions(launchState.targeting.geoRegions || []); launchGlobe.ctl.setVisible(true); ['lpZoomIn', 'lpZoomOut', 'lpToEgypt'].forEach((id) => { const b = $(id); if (b) b.disabled = false; }); return; }
  if (launchGlobe.failed) { if (msg) { msg.className = 'lp-globe-msg fail'; msg.innerHTML = launchGlobe.failed; } return; }
  if (launchGlobe.mounting) return;
  launchGlobe.mounting = true;
  try {
    if (!LG.webglSupported()) throw new Error('WEBGL_UNSUPPORTED');
    launchGlobe.ctl = await LG.mountLaunchGlobe(stage, { regions: launchState.targeting.geoRegions || [] });
    stage.__globe = launchGlobe.ctl; // read-only handle for the UI test / debugging
    $('lpGlobeMsg')?.remove();
    ['lpZoomIn', 'lpZoomOut', 'lpToEgypt'].forEach((id) => { const b = $(id); if (b) b.disabled = false; });
  } catch (e) {
    launchGlobe.failed = e.message === 'WEBGL_UNSUPPORTED' ? '<b>الكوكب التفاعلي مش مدعوم على جهازك (WebGL).</b><span>استخدم البحث والقوائم — كل أدوات الاستهداف شغالة زي ما هي.</span>' : '<b>تعذّر تحميل الكوكب التفاعلي.</b><span>كل أدوات الاستهداف شغالة بدونه. ممكن تحدّث الصفحة وتجرّب تاني.</span>';
    const m = $('lpGlobeMsg'); if (m) { m.className = 'lp-globe-msg fail'; m.innerHTML = launchGlobe.failed; }
  } finally { launchGlobe.mounting = false; }
}

async function renderLaunchPlatforms(body) {
  if (!launchCurrentAssets()) {
    const r = await api.get('/api/ai-media-buyer/launch/discovery/account-assets', { adAccountId: launchState.adAccountId, ...(launchState._forceAssets ? { force: 1 } : {}) });
    launchState._forceAssets = false;
    launchState.assetsByAccount[launchState.adAccountId] = r;
    if (!launchState.pageId && r.pages?.length === 1) { launchState.pageId = r.pages[0].id; launchState.pageName = r.pages[0].name; }
    if (!launchState.pixelId && r.pixels?.length === 1) { launchState.pixelId = r.pixels[0].id; launchState.pixelName = r.pixels[0].name; }
  }
  if (launchState.pageId) {
    const ig = await launchResolvePageInstagram(launchState.pageId);
    launchAutoPickInstagram(ig);
    // The Page has no Instagram at all and the Page-backed identity could not be created either (Meta read fine, so this is NOT a throttle): never block the launch — continue on Facebook only, say so, and keep a one-click way back.
    { const A = launchCurrentAssets(); const un = A?.pageIgUnavailable?.[launchState.pageId];
      if (launchState.platforms.instagram && !launchState.instagramId && un && !(A.instagram || []).length && !A.instagramRateLimited && !A.igRateLimited) { launchState.platforms.instagram = false; launchState._igAutoOff = { pageId: launchState.pageId, reason: un }; } }
  }
  const assets = launchCurrentAssets() || { pages: [], instagram: [], pixels: [], pagesVerified: false, instagramReadable: false };
  const custom = launchState.targeting.mode === 'CUSTOM'; const smart = launchState.targeting.mode === 'SMART'; const aud = isAudienceMode(launchState.targeting.mode); const geoOn = custom || smart || aud; const regions = launchState.targeting.geoRegions || [];
  const row = (nameAttr, value, checked, title, sub, avCls = '') => `<label class="lp-row ${checked ? 'sel' : ''}"><span class="lp-av ${avCls}">${E(lpInitial(title))}</span><span class="lp-rtext"><b>${E(title)}</b><small>${E(sub)}</small></span><input type="radio" name="${nameAttr}" value="${E(value)}" data-name="${E(String(title).replace(/^@/, ''))}" ${checked ? 'checked' : ''} /></label>`;

  const igBlock = launchState.platforms.instagram && launchState.instagramKind === 'PAGE_BACKED' && launchState.instagramId && !assets.instagram.length
    ? `<div class="lp-list"><label class="lp-row sel"><span class="lp-av ig">${lucide('instagram', 18)}</span><span class="lp-rtext"><b>إنستجرام الصفحة نفسها — ${E(launchState.instagramUsername || launchState.pageName || '')}</b><small>${E(launchState.instagramId)} · Page-backed</small></span><input type="radio" checked disabled /></label></div><div class="lp-note">الصفحة دي مالهاش حساب إنستجرام احترافي مربوط، فهنستخدم <b>إنستجرام الصفحة نفسها</b> (اللي Meta بتعرضه في Ads Manager). الإعلان هيظهر على إنستجرام باسم الصفحة. لو عايز حساب @ حقيقي اربطه من إعدادات الصفحة وادوس «إعادة المحاولة».</div>`
    : launchState.platforms.instagram ? (assets.instagram.length
      ? `<div class="lp-list">${assets.instagram.map((g) => row('ambLaunchIg', g.id, launchState.instagramId === g.id, '@' + g.username, g.id, 'ig')).join('')}</div>${assets.instagramFromHistory ? '<div class="lp-note">ℹ️ Meta مرجّعتش حسابات إنستجرام للحساب الإعلاني ده دلوقتي، فعرضنا الحساب اللي اتستخدم في إطلاقات سابقة ناجحة عليه. لو مبقاش متربط فعلًا، Meta هترفضه وقت إنشاء الإعلان وهتشوف السبب.</div>' : ''}`
      : `<div class="lp-note warn" id="ambLaunchIgEmpty">${(assets.instagramRateLimited || assets.igRateLimited) ? '⚠️ Meta محدّدة عدد الطلبات دلوقتي (Rate limit) فمقدرناش نقرأ حسابات إنستجرام — ده <b>مش معناه</b> إنها مش موجودة. هنعيد المحاولة تلقائي كل دقيقة تقريبًا (أو ادوس «إعادة المحاولة»)، أو كمّل على فيسبوك فقط.' : `⚠️ ${assets.instagramReadable ? 'لا يوجد حساب إنستجرام متصل بالصفحة المختارة أو بهذا الحساب الإعلاني.' : 'تعذّر قراءة حسابات إنستجرام — راجع صلاحيات اتصال Meta.'} لازم حساب إنستجرام حقيقي عشان تكمل — أو كمّل على فيسبوك فقط.`}<div style="margin-top:10px; display:flex; gap:8px; flex-wrap:wrap;"><button type="button" class="amb-btn" id="ambLaunchIgRetry">🔄 إعادة المحاولة</button><button type="button" class="amb-btn orange" id="ambLaunchIgFbOnly">كمّل على فيسبوك فقط</button></div></div>`)
    : (launchState._igAutoOff && launchState._igAutoOff.pageId === launchState.pageId
      ? `<div class="lp-note" id="ambLaunchIgAutoOff">ℹ️ الصفحة دي مالهاش حساب إنستجرام مربوط، ومقدرناش نعمللها هوية إنستجرام تلقائي — فالإطلاق هيكمل على <b>فيسبوك فقط</b> (مفيش حاجة واقفة). لو ربطت إنستجرام بالصفحة من Meta، دوس «جرّب إنستجرام تاني».<div style="margin-top:8px"><button type="button" class="amb-btn" id="ambLaunchIgTryAgain">🔄 جرّب إنستجرام تاني</button></div></div>`
      : '<div class="lp-empty">إنستجرام غير مفعّل ضمن المنصات المختارة.</div>');

  const quick = LP_QUICK_CITIES.map((c) => { const hit = regions.find((r) => lpNorm(r.name).includes(lpNorm(c.ar))); return `<button type="button" class="lp-city ${hit ? 'on' : ''}" data-quick="${E(c.ar)}" ${custom || aud ? '' : 'disabled'}><span class="lp-cico">${lucide('mapPin', 16)}</span><span>${E(c.ar)}</span><span class="lp-tick">${lucide('check', 14)}</span></button>`; }).join('');
  const chips = regions.map((r, i) => `<button type="button" class="lp-chip" data-geo-remove="${i}" title="إزالة">${E(r.name)} ${lucide('x', 12)}</button>`).join('');

  body.innerHTML = `
    ${launchStepper()}
    ${launchStepHead(5)}
    <div class="lp-step">
      <div class="lp-cards">
        <section class="lp-card">
          <h3 class="lp-card-h"><span class="lp-hico">${lucide('sparkles', 18)}</span>المنصات</h3>
          <div class="lp-plats">
            <label class="lp-plat fb ${launchState.platforms.facebook ? 'on' : ''}"><span class="lp-pico">${lucide('facebook', 20)}</span><b>فيسبوك</b><input type="checkbox" id="ambLaunchPlatFb" ${launchState.platforms.facebook ? 'checked' : ''} /></label>
            <label class="lp-plat ig ${launchState.platforms.instagram ? 'on' : ''}"><span class="lp-pico">${lucide('instagram', 20)}</span><b>إنستجرام</b><input type="checkbox" id="ambLaunchPlatIg" ${launchState.platforms.instagram ? 'checked' : ''} /></label>
          </div>
        </section>

        <section class="lp-card">
          <h3 class="lp-card-h"><span class="lp-hico">${lucide('facebook', 18)}</span>Facebook Page <span class="req">*</span></h3>
          ${assets.pages.length ? `<div class="lp-list">${assets.pages.map((p) => row('ambLaunchPage', p.id, launchState.pageId === p.id, p.name, `${p.id}${p.source ? ' · ' + p.source : ''}`)).join('')}</div>` : `<div class="lp-empty">${assets.pagesVerified ? 'مفيش صفحات فيسبوك متاحة على الاتصال الحالي.' : '⚠️ تعذّر قراءة الصفحات — راجع صلاحيات اتصال Meta.'}</div>`}
        </section>

        <section class="lp-card">
          <h3 class="lp-card-h"><span class="lp-hico">${lucide('instagram', 18)}</span>Instagram Account</h3>
          ${igBlock}
        </section>

        <section class="lp-card">
          <h3 class="lp-card-h"><span class="lp-hico">${lucide('link', 18)}</span>مكان التحويل</h3>
          <input class="amb-input" value="الموقع الإلكتروني" disabled style="width:100%; box-sizing:border-box;" />
        </section>

        <section class="lp-card">
          <h3 class="lp-card-h"><span class="lp-hico">${lucide('code', 18)}</span>Meta Pixel <span class="req">*</span></h3>
          ${assets.pixels.length ? `<div class="lp-list">${assets.pixels.map((p) => row('ambLaunchPixel', p.id, launchState.pixelId === p.id, p.name, p.id, 'px')).join('')}</div>` : '<div class="lp-empty">مفيش Pixels متاحة على هذا الحساب الإعلاني.</div>'}
          <div class="lp-field"><label for="ambLaunchConvEvent">حدث التحويل</label>
            <select class="amb-input" id="ambLaunchConvEvent">${LAUNCH_CONVERSION_EVENTS.map((c) => `<option value="${c.v}" ${launchState.conversionEvent === c.v ? 'selected' : ''}>${E(c.l)}</option>`).join('')}</select>
          </div>
        </section>

        <section class="lp-card">
          <h3 class="lp-card-h"><span class="lp-hico">${lucide('users', 18)}</span>الجمهور والمواضع <span class="req">*</span></h3>
          ${launchState._prefillWinners ? `<div class="lp-note" style="margin:0 0 10px">مُجهّز من أكشن بلان مركز القرار الذكي — راجع وعدّل بحرية قبل النشر.</div>` : ''}
          <div class="lp-modes">
            <label class="lp-mode ${launchState.targeting.mode === 'BROAD' ? 'sel' : ''}"><span><b>Broad (تلقائي بالكامل)</b><small>Meta بتختار الجمهور</small></span><input type="radio" name="ambLaunchTargetingMode" value="BROAD" ${launchState.targeting.mode === 'BROAD' ? 'checked' : ''} /></label>
            <label class="lp-mode ${custom ? 'sel' : ''}"><span><b>تخصيص الجمهور</b><small>نوع · سن · مواضع · محافظات</small></span><input type="radio" name="ambLaunchTargetingMode" value="CUSTOM" ${custom ? 'checked' : ''} /></label>
            <label class="lp-mode lp-mode-ai ${smart ? 'sel' : ''}"><span><b>✨ AI Smart Targeting</b><small>يحلل المنتج ويقترح الجمهور والاهتمامات</small></span><input type="radio" name="ambLaunchTargetingMode" value="SMART" ${smart ? 'checked' : ''} /></label>
          </div>
          ${modeRowHtml(launchState.targeting)}
          ${smart ? '' : boxHtml()}
          ${aud ? '' : smart ? smartPanelHtml() : custom ? `
            <div class="lp-grid">
              <div class="lp-field" style="margin:0"><label>النوع</label>
                <select class="amb-input" id="ambLaunchTargetGender"><option value="ALL" ${launchState.targeting.genders === 'ALL' ? 'selected' : ''}>الكل</option><option value="MALE" ${launchState.targeting.genders === 'MALE' ? 'selected' : ''}>رجال</option><option value="FEMALE" ${launchState.targeting.genders === 'FEMALE' ? 'selected' : ''}>نساء</option></select></div>
              <div class="lp-field" style="margin:0"><label>المواضع</label>
                <select class="amb-input" id="ambLaunchPlacementsMode"><option value="AUTOMATIC" ${launchState.targeting.placementsMode === 'AUTOMATIC' ? 'selected' : ''}>تلقائي (Advantage+)</option><option value="FEED_ONLY" ${launchState.targeting.placementsMode === 'FEED_ONLY' ? 'selected' : ''}>الفيد فقط</option></select></div>
              <div class="lp-field" style="margin:0"><label>أقل عمر</label><input class="amb-input" type="number" min="13" max="65" id="ambLaunchAgeMin" value="${E(launchState.targeting.ageMin)}" /></div>
              <div class="lp-field" style="margin:0"><label>أكبر عمر</label><input class="amb-input" type="number" min="13" max="65" id="ambLaunchAgeMax" value="${E(launchState.targeting.ageMax)}" /></div>
            </div>` : `<div class="lp-note">وضع Broad: الاستهداف الجغرافي مصر بالكامل، والكوكب للعرض فقط ومش بيغيّر الاستهداف.</div>`}
        </section>
      </div>

      <aside class="lp-globe-card" id="lpGlobeCard" aria-label="الكرة الأرضية التفاعلية">
        <div id="lpGlobeSlot"></div>
        <div class="lp-globe-msg" id="lpGlobeMsg"><div><div class="lp-spin"></div>جارِ تحميل الكوكب…</div></div>
        <div class="lp-glass lp-tip">${lucide('move', 14)}اسحب للتدوير<br>عجلة الماوس أو + / − للتقريب</div>
        <div class="lp-glass lp-geo" id="lpGeoPanel">
          <div class="lp-searchbox">${lucide('search', 16)}<input id="ambLaunchGeoSearch" type="search" placeholder="ابحث عن دولة أو مدينة..." autocomplete="off" aria-label="بحث عن دولة أو مدينة" /></div>
          <div class="lp-results" id="ambLaunchGeoResults" hidden></div>
          <div class="lp-sec">الدول المحددة</div>
          <div class="lp-sel-country"><span class="lp-flagmini"><svg viewBox="0 0 30 20" width="30" height="20" aria-hidden="true"><rect width="30" height="20" fill="#fff"/><rect width="30" height="6.7" fill="#ce1126"/><rect y="13.3" width="30" height="6.7" fill="#000"/><path d="M15 7.6l.9 2.2-.9 2.2-.9-2.2z" fill="#c09300"/></svg></span><span>مصر</span><span class="lp-tick">${lucide('check', 14)}</span></div>
          <div class="lp-hintline" id="lpCountryNote">الاستهداف في النظام حاليًا لمصر فقط. اختيار دولة تانية من البحث بيحرّك الكوكب للعرض بس.</div>
          <div class="lp-sec">المدن / المحافظات ${geoOn ? '(اختياري)' : ''}</div>
          <div class="lp-cities" id="lpQuickCities">${quick}</div>
          <div class="lp-chips" id="ambLaunchGeoChips" style="margin-top:8px">${chips}</div>
          <div class="lp-hintline" id="lpGeoHint">${geoOn ? (regions.length ? '' : 'لو مفيش محافظة مختارة، هيفضل الاستهداف الجغرافي مصر بالكامل.') : 'فعّل «تخصيص الجمهور» أو «AI Smart Targeting» عشان تختار محافظات.'}</div>
          <div class="lp-aud"><span class="lp-audico">${lucide('users', 22)}</span><span><small>حجم الجمهور التقريبي</small><b>غير متاح</b><em>النظام مش مربوط بتقدير حجم الجمهور من Meta — مش بنعرض رقم تقريبي.</em></span></div>
        </div>
        <div class="lp-glass lp-ctl" role="group" aria-label="التحكم في الكوكب">
          <button type="button" id="lpZoomOut" aria-label="تصغير" disabled>${lucide('minus', 18)}</button>
          <button type="button" id="lpZoomIn" aria-label="تكبير" disabled>${lucide('plus', 18)}</button>
          <button type="button" class="lp-egy" id="lpToEgypt" disabled>${lucide('locate', 18)}العودة إلى مصر</button>
        </div>
      </aside>
    </div>
    ${launchNav(4, 'التالي: الفيديوهات', true)}`;

  launchGlobeEnsure($('lpGlobeCard')); // lazy: the 3D library + textures load only now, and never block the rest of the step

  $('ambLaunchPlatFb').onchange = (e) => { launchState.platforms.facebook = e.target.checked; e.target.closest('.lp-plat')?.classList.toggle('on', e.target.checked); };
  $('ambLaunchPlatIg').onchange = (e) => { launchState.platforms.instagram = e.target.checked; if (!e.target.checked) { launchState.instagramId = null; launchState.instagramUsername = null; launchState.instagramKind = null; } renderLaunchStep(); };
  { const rb = $('ambLaunchIgRetry'), fb = $('ambLaunchIgFbOnly');
    if (rb) rb.onclick = () => { const a = launchCurrentAssets(); if (a) a.pageInstagramCache = {}; delete launchState.assetsByAccount[launchState.adAccountId]; launchState._forceAssets = true; renderLaunchStep(); };
    if (fb) fb.onclick = () => { launchState.platforms.instagram = false; launchState.instagramId = null; launchState.instagramUsername = null; renderLaunchStep(); };
    { const ta = $('ambLaunchIgTryAgain'); if (ta) ta.onclick = () => { const a = launchCurrentAssets(); if (a) { a.pageInstagramCache = {}; a.pageIgUnavailable = {}; } launchState._igAutoOff = null; launchState.platforms.instagram = true; renderLaunchStep(); }; }
    // Meta throttled the Instagram read: re-try by itself (every ~75 s, at most 4 times) instead of waiting for a manual click; stops once the read succeeds or the user leaves the step
    clearTimeout(window._ambIgAutoRetry);
    if (rb) { if ((launchState._igAuto || 0) < 4) window._ambIgAutoRetry = setTimeout(() => { const b = $('ambLaunchIgRetry'); if (b && document.body.contains(b)) { launchState._igAuto = (launchState._igAuto || 0) + 1; b.click(); } }, 75000); } else launchState._igAuto = 0; }
  body.querySelectorAll('input[name="ambLaunchPage"]').forEach((r) => { r.onchange = async () => {
    launchState.pageId = r.value; launchState.pageName = r.dataset.name;
    launchState.instagramId = null; launchState.instagramUsername = null; launchState.instagramKind = null; // a different Page may have a different (or no) Instagram identity
    const ig = await launchResolvePageInstagram(r.value);
    launchAutoPickInstagram(ig);
    renderLaunchStep();
  }; });
  body.querySelectorAll('input[name="ambLaunchIg"]').forEach((r) => { r.onchange = () => { launchState.instagramId = r.value; launchState.instagramUsername = r.dataset.name; launchState.instagramKind = 'LINKED'; }; });
  body.querySelectorAll('input[name="ambLaunchPixel"]').forEach((r) => { r.onchange = () => { launchState.pixelId = r.value; launchState.pixelName = r.dataset.name; saveLaunchSnapshot(); if (launchState.targeting.mode !== 'SMART') mountAudiences(launchState, { rerender: renderLaunchStep, save: saveLaunchSnapshot }); }; });
  $('ambLaunchConvEvent').onchange = (e) => { launchState.conversionEvent = e.target.value; saveLaunchSnapshot(); };

  body.querySelectorAll('input[name="ambLaunchTargetingMode"]').forEach((r) => { r.onchange = () => { launchState.targeting.mode = r.value; if (r.value === 'SMART') smartEnsure(); renderLaunchStep(); }; });
  if (custom) {
    $('ambLaunchTargetGender').onchange = (e) => { launchState.targeting.genders = e.target.value; saveLaunchSnapshot(); };
    $('ambLaunchAgeMin').onchange = (e) => { launchState.targeting.ageMin = Math.min(65, Math.max(13, Number(e.target.value) || 18)); saveLaunchSnapshot(); };
    $('ambLaunchAgeMax').onchange = (e) => { launchState.targeting.ageMax = Math.min(65, Math.max(13, Number(e.target.value) || 65)); saveLaunchSnapshot(); };
    $('ambLaunchPlacementsMode').onchange = (e) => { launchState.targeting.placementsMode = e.target.value; saveLaunchSnapshot(); };
  }
  wireLaunchGeoPanel(body, geoOn);
  if (smart) wireSmartPanel(body);
  else mountAudiences(launchState, { rerender: renderLaunchStep, save: saveLaunchSnapshot });

  wireLaunchNav(4, () => {
    if (!launchState.platforms.facebook && !launchState.platforms.instagram) { UI.toast('اختار منصة واحدة على الأقل.', 'error'); return; }
    if (!launchState.pageId) { UI.toast('اختيار Facebook Page مطلوب.', 'error'); return; }
    if (!launchState.pixelId) { UI.toast('اختيار Meta Pixel مطلوب.', 'error'); return; }
    // Real production bug: Instagram checked with no real identity silently
    // published Facebook-only ads. Block here instead of letting it through.
    if (launchState.platforms.instagram && !launchState.instagramId) { UI.toast('اخترت إنستجرام كمنصة لكن لسه معملتش اختيار حساب إنستجرام حقيقي متصل بالصفحة.', 'error'); return; }
    if (launchState.targeting.mode === 'SMART' && !launchState.smart?.applied) { UI.toast('اضغط «تطبيق الاستهداف» الأول، أو اختار وضع تاني (Broad / تخصيص الجمهور).', 'error'); return; }
    if (audienceError(launchState)) { UI.toast(audienceError(launchState), 'error'); return; }
    launchState.step = 6; renderLaunchStep();
  });
}

/* ───────────── «AI Smart Targeting» — the third audience choice of the launch wizard ─────────────
 * Read only: POST /launch/smart-targeting analyses the chosen product (its REAL buyers when proven, the AI, or the Egyptian-market rules) and every proposed interest is checked against Meta itself.
 * The result fills launchState.targeting (mode SMART) as an EDITABLE draft; «تطبيق الاستهداف» confirms it. Nothing is sent to Meta from here. */
const SM_GENDERS = [['MALE', 'رجالي'], ['FEMALE', 'حريمي'], ['ALL', 'الاتنين']];
const SM_SOURCE = { 'HISTORY+AI': ['ذاكرة المنتج + AI + Meta', 'grn'], 'HISTORY+RULES': ['ذاكرة المنتج + قواعد + Meta', 'grn'], 'REAL_DATA+AI': ['مبيعاتك الحقيقية + AI + Meta', 'grn'], 'REAL_DATA+RULES': ['مبيعاتك الحقيقية + قواعد + Meta', 'grn'], AI: ['AI + تحقق Meta', 'blue'], RULES: ['قواعد السوق المصري + تحقق Meta', 'amber'] };
const SM_ORIGIN = { PROVEN: ['نجح قبل كده', 'grn'], NEW_RELATED: ['جديد قريب', 'blue'], PRIOR: ['اقتراح المنتج', 'gray'] };
const SM_VERDICT = { WIN: ['رابح', 'grn'], LOSS: ['خاسر', 'red'], NEUTRAL: ['متوسط', 'gray'], INCONCLUSIVE: ['عينة صغيرة', 'amber'] };
const SM_CONF = { HIGH: 'عالية', MEDIUM: 'متوسطة', LOW: 'منخفضة' };
const smM = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }));
/** «ذاكرة المنتج»: what the system learned from this product's own past tests — every number is from the product's real data. */
function smMemoryHtml(r) {
  const m = r.memory; const conf = r.confidence ? '<span class="sm-conf ' + (r.confidence.level || 'LOW') + '">ثقة ' + E(SM_CONF[r.confidence.level] || '') + '</span>' : '';
  if (!m?.hasHistory) return '<div class="sm-mem new"><b>🌱 منتج جديد على السيستم</b><p>' + E(m?.summary || 'مفيش حملات سابقة للمنتج ده.') + ' الاقتراح تحت <b>مبني على فهم المنتج</b> مش على نتايج حملات، وده بيتحسّن بعد أول تيست.</p>' + conf + '</div>';
  const W = [['w7', '7 أيام'], ['w14', '14 يوم'], ['w30', '30 يوم'], ['w60', '60 يوم'], ['w90', '90 يوم']];
  const wTbl = '<table class="sm-tbl"><tr><th></th>' + W.map((w) => '<th>' + w[1] + '</th>').join('') + '</tr><tr><td>الصرف</td>' + W.map((w) => '<td>' + smM(m.windows[w[0]]?.spend) + '</td>').join('') + '</tr><tr><td>المشتريات</td>' + W.map((w) => '<td>' + smM(m.windows[w[0]]?.purchases) + '</td>').join('') + '</tr><tr><td>CPA</td>' + W.map((w) => '<td>' + smM(m.windows[w[0]]?.cpa) + '</td>').join('') + '</tr></table>';
  const T = Object.entries(m.audienceTypes || {}); const tTbl = T.length ? '<table class="sm-tbl"><tr><th>نوع الجمهور</th><th>Ad Sets</th><th>الصرف</th><th>مشتريات</th><th>CPA</th><th>رابح / خاسر</th></tr>' + T.map(([k, v]) => '<tr><td>' + E(v.label) + '</td><td>' + v.adSets + '</td><td>' + smM(v.spend) + '</td><td>' + v.purchases + '</td><td>' + smM(v.cpa) + '</td><td>' + v.wins + ' / ' + v.losses + '</td></tr>').join('') + '</table>' : '';
  const sets = (m.adSets || []).slice(0, 5).map((a) => { const v = SM_VERDICT[a.verdict] || ['—', 'gray']; return '<li><span class="sm-v ' + v[1] + '">' + v[0] + '</span> <b>' + E(a.name) + '</b>' + (a.smart ? ' <em>✨ Smart</em>' : '') + ' — ' + E(a.why) + '</li>'; }).join('');
  const learn = (m.learnings || []).slice(0, 8).map((l) => '<li><i class="sm-dot ' + (l.confidence || 'LOW') + '"></i>' + E(l.text) + '</li>').join('');
  const jr = (m.journal || []).slice(-3).map((j) => '<li>' + E(j.text) + '</li>').join('');
  const strat = r.strategy ? '<div class="sm-strat"><b>التوصية: ' + E({ BOTH: 'Broad + اهتمامات مع بعض', INTERESTS: 'اهتمامات', BROAD: 'Broad', EXPLORE: 'استكشافي' }[r.strategy.mode] || '') + '</b><p>' + E(r.strategy.reason) + '</p><ul>' + (r.adSetsPlan || []).map((p) => '<li><b>' + E(p.label) + '</b> — ' + E(p.note) + '</li>').join('') + '</ul><small>«تطبيق الاستهداف» بيحط الاهتمامات في الكامبين دي. لو عايز Ad Set واسع للمقارنة اعمله كتيست Broad بنفس المنتج (طريقة الرفع زي ما هي).</small></div>' : '';
  return '<details class="sm-mem" open><summary>🧠 ذاكرة المنتج — اتعمله ' + m.tests + ' حملة ' + conf + '</summary><p class="sm-mem-sum">' + E(m.summary) + '</p>' + wTbl + tTbl + (sets ? '<ul class="sm-sets">' + sets + '</ul>' : '') + (learn ? '<div class="sm-learn"><b>اللي اتعلّمه السيستم</b><ul>' + learn + '</ul></div>' : '') + (jr ? '<div class="sm-learn"><b>آخر تقييمات نهائية</b><ul>' + jr + '</ul></div>' : '') + strat + ((m.limits || []).length ? '<ul class="sm-limits">' + m.limits.map((x) => '<li>' + E(x) + '</li>').join('') + '</ul>' : '') + '</details>';
}
const smAud = (n) => { const v = Number(n); if (!Number.isFinite(v) || v <= 0) return ''; return v >= 1e6 ? (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + ' مليون' : Math.round(v / 1e3) + ' ألف'; };
let smartBusy = null; // the draft currently being analysed (a draft restored from storage mid-analysis is not busy: it starts over)
/** The real numbers behind the age / gender: the product's purchases by Meta age bracket (same numbers as Ads Manager's age breakdown for the product's campaigns). */
function smEvidenceHtml(r) {
  const ev = r.evidence; if (!ev?.age?.rows?.length) return '';
  const rows = ev.age.rows.map((b) => '<tr class="' + (b.included ? 'inc' : '') + '"><td>' + E(b.segment) + '</td><td>' + b.purchases + '</td><td>' + (b.share != null ? b.share + '%' : '—') + '</td><td>' + smM(b.spend) + '</td><td>' + (b.cpa != null ? smM(b.cpa) : '—') + '</td></tr>').join('');
  const g = ev.gender ? '<p class="sm-ev-g">النوع (من المشتريات): رجال ' + E(ev.gender.malePct) + '% · نساء ' + E(ev.gender.femalePct) + '% — ' + E(ev.gender.total) + ' مشترى</p>' : '';
  return '<details class="sm-ev" open><summary>📊 الأرقام الفعلية وراء السن · ' + E(ev.window || 'Meta') + ' · ' + ev.age.total + ' مشترى ' + (ev.age.used ? '<em>(اتبنى عليها السن)</em>' : '<em>(مش كفاية للحكم لوحدها)</em>') + '</summary><table class="sm-tbl"><tr><th>السن</th><th>مشتريات</th><th>% من الكل</th><th>صرف (ج)</th><th>CPA (ج)</th></tr>' + rows + '</table><p class="sm-ev-n">الشرايح المظلّلة هي اللي فيها ' + E(ev.age.coverage) + '% من المشتريات (' + ev.age.range.min + '–' + ev.age.range.max + '). المصدر: تقسيم Meta حسب السن لحملات المنتج المربوطة — قارنه بـ Ads Manager (Website purchases).</p>' + g + '</details>';
}
/** is this governorate (English name Meta understands) among the regions currently in the targeting? */
const smSq = (v) => String(v || '').toLowerCase().replace(/[^a-z]/g, '');
function smGovSelected(en) { return (launchState.targeting.geoRegions || []).some((r) => /governorate/i.test(r.name || '') && (smSq(r.name).startsWith(smSq(en)) || smSq(r.name).startsWith('al' + smSq(en)))); }
/** «المحافظات اللي بتيجي منها الأوردرات»: the product's REAL orders by governorate (Easy Orders) and the ones the AI picked as the successful ones (they hold ~80% of the orders). */
function smGovHtml(r) {
  const g = r.evidence?.governorates; if (!g?.rows?.length) return '';
  const rows = g.rows.map((x, i) => '<tr class="' + (x.included ? 'inc' : '') + '"><td class="sm-gv-ck">' + (x.en ? '<input type="checkbox" data-sm-gov="' + i + '" ' + (smGovSelected(x.en) ? 'checked' : '') + ' aria-label="' + E(x.segment) + '">' : '<input type="checkbox" disabled title="الاسم ده مش محافظة معروفة">') + '</td><td>' + E(x.segment) + (x.weak ? ' <em title="تسليم/تأكيد ضعيف مثبت">⚠️</em>' : '') + '</td><td>' + x.orders + '</td><td>' + x.share + '%</td><td>' + (x.deliveryRate != null ? x.deliveryRate + '%' : '—') + '</td></tr>').join('');
  const verdict = g.used ? '<em>(اتختار: ' + g.picked.map((n) => E(n)).join(' + ') + ')</em>' : '<em>(مصر كلها — ' + (g.why === 'FEW_ORDERS' ? 'الأوردرات قليلة' : g.why === 'SPREAD' ? 'موزّعة على محافظات كتير' : g.why === 'ONE_AREA' ? 'محافظة واحدة بس' : 'مفيش تركيز واضح') + ')</em>';
  const more = g.othersOrders ? '<tr><td></td><td>باقي المحافظات</td><td>' + g.othersOrders + '</td><td>' + Math.round(g.othersOrders / g.total * 1000) / 10 + '%</td><td>—</td></tr>' : '';
  return '<details class="sm-ev" open><summary>📍 المحافظات اللي بتيجي منها أوردرات المنتج · ' + E(g.window || 'آخر 90 يوم') + ' · ' + g.total + ' أوردر ' + verdict + '</summary><table class="sm-tbl"><tr><th></th><th>المحافظة</th><th>أوردرات</th><th>% من الكل</th><th>تسليم</th></tr>' + rows + more + '</table><p class="sm-ev-n">' + (g.used ? 'المحافظات المظلّلة هي اللي فيها ' + E(g.coverage) + '% من أوردراتك الفعلية — اتعلّم عليها تلقائي. ' : '') + '<b>علّم ✓ على أي محافظة عايزها (أو شيل العلامة) والاستهداف بيتغيّر فورًا — ولو مفيش ولا علامة بيفضل مصر كلها.</b> ' + 'المصدر: أوردرات Easy Orders الفعلية للمنتج (مش تقدير). المحافظة اللي تسليمها ضعيف بشكل مثبت (⚠️) مبتتختارش حتى لو أوردراتها كتير.</p></details>';
}
function smartEnsure() {
  if (!launchState.targeting.interests) launchState.targeting.interests = [];
  if (!launchState.smart || launchState.smart.productId !== launchState.productId) launchState.smart = { status: 'idle', productId: launchState.productId, result: null, applied: false, error: null };
  if (launchState.smart.status === 'ready' && launchState.smart.result && !(launchState.smart.result.govV >= 3)) { launchState.smart.status = 'idle'; launchState.smart._auto = false; } // a proposal saved in the draft BEFORE the governorate table existed is re-analysed once, so the table shows
  if (launchState.smart.status === 'loading' && smartBusy !== launchState.smart) { launchState.smart.status = 'idle'; launchState.smart._auto = false; }
}
function smartPanelHtml() {
  smartEnsure(); const t = launchState.targeting; const sm = launchState.smart;
  if (!launchState.productId) return '<div class="lp-note">اختار المنتج الأول (خطوة المنتج) عشان الـ AI يقدر يحلله.</div>';
  const head = '<div class="sm-head"><span class="sm-spark">✨</span><span><b>AI Smart Targeting</b><small>تحليل المنتج + تحقق من Meta نفسها — وأنت اللي بتوافق وتعدّل.</small></span></div>';
  if (sm.status === 'loading') return '<div class="sm-box">' + head + '<div class="sm-loading"><div class="lp-spin"></div><div><b>بحلل المنتج وبتأكد من الاهتمامات على Meta…</b><small>غالبًا ثواني قليلة.</small></div></div></div>';
  if (sm.status === 'error') return '<div class="sm-box">' + head + '<div class="lp-note" style="border-color:#ef4444;color:#b91c1c">' + E(sm.error || 'تعذّر التحليل.') + '</div><button type="button" class="amb-btn primary" id="smRun">حاول تاني</button></div>';
  if (sm.status !== 'ready' || !sm.result) return '<div class="sm-box">' + head + '<p class="sm-p">هيقترح لك: النوع، السن، أفضل 5 اهتمامات موجودة فعلًا على Meta، المواضع، والمحافظات — مع سبب كل اختيار.</p><button type="button" class="amb-btn primary" id="smRun">✨ حلّل المنتج واقترح الاستهداف</button></div>';
  const r = sm.result; const src = SM_SOURCE[r.source] || ['—', 'blue'];
  const originOf = (i) => (r.interests || []).find((x) => x.id === i.id)?.origin || null;
  const ints = (t.interests || []).map((i, ix) => { const o = SM_ORIGIN[originOf(i)]; return '<span class="sm-chip" title="' + E(i.why || '') + '"><b>' + E(i.name) + '</b>' + (o ? '<em class="sm-org ' + o[1] + '">' + o[0] + '</em>' : '') + (i.audienceUpper ? '<small>' + E(smAud(i.audienceUpper)) + '</small>' : '') + '<button type="button" data-sm-rm="' + ix + '" aria-label="إزالة">×</button></span>'; }).join('');
  const why = [['النوع', r.reasons?.gender], ['السن', r.reasons?.age], ['الاهتمامات', r.reasons?.interests], ['المحافظات', r.locations?.reason], ['المواضع', r.placements?.reason]].filter((x) => x[1]).map((x) => '<li><b>' + x[0] + ':</b> ' + E(x[1]) + '</li>').join('');
  const intWhy = (r.interests || []).filter((i) => i.why).map((i) => '<li><b>' + E(i.name) + (i.requested ? ' <em>(أقرب اسم في Meta لـ«' + E(i.requested) + '»)</em>' : '') + ':</b> ' + E(i.why) + '</li>').join('');
  return '<div class="sm-box">' + head + '<div class="sm-top"><span class="sm-badge ' + src[1] + '">' + E(src[0]) + '</span><span class="sm-prod">' + E(r.product?.name || launchState.productName || '') + '</span><button type="button" class="sm-link" id="smRun">إعادة التحليل</button></div>'
    + smMemoryHtml(r)
    + '<div class="sm-grid">'
    + '<div class="sm-f"><label>النوع</label><div class="sm-seg">' + SM_GENDERS.map(([v, l]) => '<button type="button" data-sm-gender="' + v + '" class="' + (t.genders === v ? 'on' : '') + '">' + l + '</button>').join('') + '</div></div>'
    + '<div class="sm-f"><label>السن (من — إلى)</label><div class="sm-age"><input class="amb-input" type="number" min="18" max="65" id="smAgeMin" value="' + E(t.ageMin) + '"><span>—</span><input class="amb-input" type="number" min="18" max="65" id="smAgeMax" value="' + E(t.ageMax) + '"></div>' + (r.alternatives?.age ? '<button type="button" class="sm-link" id="smUseSalesAge" title="السن اللي مبيعاتك الفعلية بتقول عليه">استخدم سن مبيعاتك (' + E(r.alternatives.age.ageMin) + '–' + E(r.alternatives.age.ageMax) + ')</button>' : '') + '</div>'
    + '<div class="sm-f"><label>المواضع</label><select class="amb-input" id="smPlacements"><option value="AUTOMATIC" ' + (t.placementsMode === 'AUTOMATIC' ? 'selected' : '') + '>تلقائي (Advantage+)</option><option value="FEED_ONLY" ' + (t.placementsMode === 'FEED_ONLY' ? 'selected' : '') + '>الفيد فقط</option></select></div></div>'
    + smEvidenceHtml(r)
    + smGovHtml(r)
    + '<div class="sm-f"><label>أفضل الاهتمامات <small>(كلها ليها ID حقيقي في Meta)</small></label><div class="sm-chips" id="smChips">' + (ints || '<span class="sm-none">مفيش اهتمامات متحقق منها — ضيف من البحث تحت.</span>') + '</div>'
    + '<div class="sm-add"><input class="amb-input" id="smIntQ" type="search" placeholder="ضيف اهتمام (ابحث بالإنجليزي: Cooking, Gym…)" autocomplete="off"><div class="sm-results" id="smIntRes" hidden></div></div></div>'
    + '<div class="sm-f"><label>المحافظات</label><div class="sm-loc" id="smLoc">' + ((t.geoRegions || []).length ? t.geoRegions.map((g) => E(g.name)).join(' + ') : 'مصر بالكامل') + ' <small>— عدّلها من الكوكب على الشمال</small></div></div>'
    + '<details class="sm-why" open><summary>ليه الاختيار ده؟</summary><ul>' + why + intWhy + '</ul></details>'
    + ((r.notes || []).length ? '<ul class="sm-notes">' + r.notes.map((n) => '<li>' + E(n) + '</li>').join('') + '</ul>' : '')
    + (r.advantage ? '<div class="sm-adv">ℹ️ ' + E(r.advantage.text) + '</div>' : '')
    + '<div class="sm-apply">' + (sm.applied ? '<span class="sm-ok">✅ اتطبّق — أي تعديل بتعمله دلوقتي بيتحفظ لوحده</span>' : '<button type="button" class="amb-btn primary" id="smApply">تطبيق الاستهداف</button><small>مش هيتبعت لـ Meta غير لما تنشر الكامبين، وتقدر تعدّل أي حاجة قبلها.</small>') + '</div></div>';
}
async function smartRun() {
  smartEnsure(); const sm = launchState.smart; sm.status = 'loading'; sm.applied = false; sm.error = null; smartBusy = sm; renderLaunchStep();
  const ask = () => api.post('/api/ai-media-buyer/launch/smart-targeting', { productId: launchState.productId });
  try {
    let r; try { r = await ask(); } catch (e) { if (e && !e.status) { await new Promise((res) => setTimeout(res, 1500)); r = await ask(); } else throw e; } // a dropped connection (no HTTP answer at all) gets ONE automatic retry — the heavy parts are cached by then
    if (launchState.smart !== sm) return; // the product changed meanwhile
    sm.result = r; sm.status = 'ready';
    Object.assign(launchState.targeting, { mode: 'SMART', genders: r.gender, ageMin: r.ageMin, ageMax: r.ageMax, placementsMode: r.placements?.mode || 'AUTOMATIC', interests: (r.interests || []).map((i) => ({ id: i.id, name: i.name, why: i.why, audienceUpper: i.audienceUpper })), geoRegions: (r.locations?.regions || []).map((g) => ({ key: g.key, name: g.name })) });
  } catch (e) { sm.status = 'error'; sm.error = (e && !e.status) ? 'الاتصال بالسيرفر اتقطع أثناء التحليل (ممكن يكون السيرفر بيعيد التشغيل أو النت ضعيف). اضغط «حاول تاني».' : (e.message || 'تعذّر تحليل المنتج.'); }
  if (smartBusy === sm) smartBusy = null;
  saveLaunchSnapshot(); renderLaunchStep();
}
function wireSmartPanel(body) {
  const sm = launchState.smart; const t = launchState.targeting; const touch = () => saveLaunchSnapshot();
  const run = $('smRun'); if (run) run.onclick = smartRun;
  if (sm.status === 'idle' && launchState.productId && !sm._auto) { sm._auto = true; smartRun(); return; } // choosing the mode runs the analysis once
  if (sm.status !== 'ready') return;
  body.querySelectorAll('[data-sm-gender]').forEach((b) => { b.onclick = () => { t.genders = b.dataset.smGender; body.querySelectorAll('[data-sm-gender]').forEach((x) => x.classList.toggle('on', x === b)); touch(); }; });
  $('smAgeMin').onchange = (e) => { t.ageMin = Math.min(65, Math.max(18, Number(e.target.value) || 18)); if (t.ageMin > t.ageMax) t.ageMax = t.ageMin; $('smAgeMax').value = t.ageMax; e.target.value = t.ageMin; touch(); };
  $('smAgeMax').onchange = (e) => { t.ageMax = Math.min(65, Math.max(18, Number(e.target.value) || 65)); if (t.ageMax < t.ageMin) t.ageMin = t.ageMax; $('smAgeMin').value = t.ageMin; e.target.value = t.ageMax; touch(); };
  const locText = () => { const el = $('smLoc'); if (el) el.innerHTML = ((t.geoRegions || []).length ? t.geoRegions.map((g) => E(g.name)).join(' + ') : 'مصر بالكامل') + ' <small>— عدّلها من الكوكب على الشمال</small>'; };
  body.querySelectorAll('[data-sm-gov]').forEach((cb) => { cb.onchange = async () => { const row = sm.result.evidence.governorates.rows[Number(cb.dataset.smGov)]; if (!row?.en) return; const en = row.en;
    if (!cb.checked) { t.geoRegions = (t.geoRegions || []).filter((r) => !(/governorate/i.test(r.name || '') && (smSq(r.name).startsWith(smSq(en)) || smSq(r.name).startsWith('al' + smSq(en))))); touch(); locText(); return; }
    cb.disabled = true;
    try { const { results } = await api.get('/api/ai-media-buyer/launch/geo-search', { q: en }); const hit = (results || []).find((r) => /governorate/i.test(r.name || '') && (smSq(r.name).startsWith(smSq(en)) || smSq(r.name).startsWith('al' + smSq(en))));
      if (!hit?.key) { cb.checked = false; UI.toast('Meta ملقيتش «' + row.segment + '» — جرّب من الكوكب.', 'error'); } else { if (!(t.geoRegions || []).some((r) => String(r.key) === String(hit.key))) t.geoRegions = [...(t.geoRegions || []), { key: String(hit.key), name: hit.name }]; touch(); locText(); }
    } catch (e) { cb.checked = false; UI.toast('تعذّر البحث في Meta: ' + (e.message || ''), 'error'); } finally { cb.disabled = false; } }; });
  const useAge = $('smUseSalesAge'); if (useAge) useAge.onclick = () => { const a = sm.result.alternatives.age; t.ageMin = a.ageMin; t.ageMax = a.ageMax; touch(); renderLaunchStep(); };
  $('smPlacements').onchange = (e) => { t.placementsMode = e.target.value; touch(); };
  body.querySelectorAll('[data-sm-rm]').forEach((b) => { b.onclick = () => { t.interests.splice(Number(b.dataset.smRm), 1); touch(); renderLaunchStep(); }; });
  const ap = $('smApply'); if (ap) ap.onclick = () => { if (!(t.interests || []).length && !window.confirm('مفيش ولا اهتمام متحقق منه — هيتطبق النوع والسن فقط. تكمّل؟')) return; sm.applied = true; saveLaunchSnapshot(); UI.toast('اتطبّق الاستهداف الذكي — راجعه وعدّل براحتك.', 'success'); renderLaunchStep(); };
  const q = $('smIntQ'); const res = $('smIntRes'); let timer = null; let seq = 0;
  q.oninput = () => { clearTimeout(timer); const term = q.value.trim(); if (term.length < 2) { res.hidden = true; return; } timer = setTimeout(async () => {
    const my = ++seq; res.hidden = false; res.innerHTML = '<div class="sm-r-msg">بدوّر في Meta…</div>';
    try { const { results } = await api.get('/api/ai-media-buyer/launch/interest-search', { q: term }); if (my !== seq) return;
      res.innerHTML = (results || []).length ? results.map((x, i) => '<button type="button" data-sm-add="' + i + '"><b>' + E(x.name) + '</b><small>' + E(smAud(x.audienceUpper) || '') + (x.path ? ' · ' + E(x.path) : '') + '</small></button>').join('') : '<div class="sm-r-msg">Meta مرجّعتش نتيجة.</div>';
      res.querySelectorAll('[data-sm-add]').forEach((b) => { b.onclick = () => { const it = results[Number(b.dataset.smAdd)]; if ((t.interests || []).some((i) => i.id === it.id)) { UI.toast('الاهتمام ده مضاف.', 'error'); return; } if ((t.interests || []).length >= 10) { UI.toast('أقصى 10 اهتمامات.', 'error'); return; } t.interests.push({ id: it.id, name: it.name, why: 'أضفته بإيدك', audienceUpper: it.audienceUpper }); touch(); renderLaunchStep(); }; });
    } catch (e) { if (my === seq) res.innerHTML = '<div class="sm-r-msg">تعذّر البحث في Meta: ' + E(e.message || '') + '</div>'; }
  }, 350); };
}

/**
 * The globe card's search + quick cities + chips + zoom buttons. Targeting changes ONLY through the same Meta region search the wizard always used (/launch/geo-search) and only in «تخصيص الجمهور»;
 * a country picked from the search flies the camera there for DISPLAY and changes nothing. Updates happen in place (no re-render), so the planet is never rebuilt.
 */
function wireLaunchGeoPanel(body, custom) {
  const input = $('ambLaunchGeoSearch'); const box = $('ambLaunchGeoResults'); const ctl = () => launchGlobe.ctl;
  const wireRemove = () => body.querySelectorAll('[data-geo-remove]').forEach((el) => { el.onclick = () => { launchState.targeting.geoRegions.splice(Number(el.dataset.geoRemove), 1); refresh(); }; });
  const refresh = () => {
    const regions = launchState.targeting.geoRegions || [];
    $('ambLaunchGeoChips').innerHTML = regions.map((r, i) => `<button type="button" class="lp-chip" data-geo-remove="${i}" title="إزالة">${E(r.name)} ${lucide('x', 12)}</button>`).join('');
    body.querySelectorAll('[data-quick]').forEach((b) => b.classList.toggle('on', regions.some((r) => lpNorm(r.name).includes(lpNorm(b.dataset.quick)))));
    const hint = $('lpGeoHint'); if (hint) hint.textContent = custom ? (regions.length ? '' : 'لو مفيش محافظة مختارة، هيفضل الاستهداف الجغرافي مصر بالكامل.') : 'فعّل «تخصيص الجمهور» عشان تختار محافظات.';
    ctl()?.setRegions(regions); wireRemove(); saveLaunchSnapshot(); // a region change is kept right away (it used to be kept by the re-render that followed)
  };
  const addRegion = (key, name) => { if (!launchState.targeting.geoRegions.some((r) => r.key === key)) { launchState.targeting.geoRegions.push({ key, name }); const c = LG.coordsOfRegion(name); if (c) ctl()?.flyToLatLng(c[0], c[1], 1.25); } refresh(); };
  wireRemove();
  // zoom / reset (no targeting effect)
  $('lpZoomIn').onclick = () => ctl()?.zoom(1); $('lpZoomOut').onclick = () => ctl()?.zoom(-1); $('lpToEgypt').onclick = () => ctl()?.flyToEgypt();
  // quick cities: resolve the REAL Meta key first, then toggle
  body.querySelectorAll('[data-quick]').forEach((b) => { b.onclick = async () => {
    if (!custom) return; const q = b.dataset.quick; const regions = launchState.targeting.geoRegions;
    const idx = regions.findIndex((r) => lpNorm(r.name).includes(lpNorm(q))); if (idx >= 0) { regions.splice(idx, 1); refresh(); return; }
    b.disabled = true;
    try { const { results } = await api.get('/api/ai-media-buyer/launch/geo-search', { q }); const hit = (results || []).find((r) => lpNorm(r.name) === lpNorm(q)) || (results || []).find((r) => lpNorm(r.name).includes(lpNorm(q)));
      if (!hit) UI.toast('Meta مرجّعتش معرّف لـ«' + q + '» — جرّب البحث.', 'error'); else addRegion(hit.key, hit.name);
    } catch { UI.toast('تعذّر التحقق من المحافظة على Meta — حاول تاني.', 'error'); }
    b.disabled = !custom;
  }; });
  // search: countries (display only, local list) + Meta regions (targeting, custom mode only)
  let timer = null; let countries = null;
  const loadCountries = async () => { if (!countries) countries = (await LG.loadGlobeData()).countries; return countries; };
  if (!input) return;
  input.oninput = () => {
    clearTimeout(timer); const q = input.value.trim(); if (!q) { box.hidden = true; box.innerHTML = ''; return; }
    timer = setTimeout(async () => {
      const parts = [];
      try { const list = await loadCountries(); const nq = lpNorm(q);
        list.map((c) => ({ ...c, ar: LG.countryNameAr(c.c) })).filter((c) => lpNorm(c.ar).includes(nq) || c.n.toLowerCase().includes(nq)).slice(0, 4).forEach((c) => parts.push(`<div class="lp-res" role="option" tabindex="0" data-country="${E(c.c)}" data-lat="${c.ll[0]}" data-lng="${c.ll[1]}">${lucide('globe', 14)}<span>${E(c.ar)}</span><small>${c.c === 'EG' ? 'الاستهداف الحالي' : 'عرض فقط'}</small></div>`));
      } catch { /* the country list is optional */ }
      if (custom) { try { const { results } = await api.get('/api/ai-media-buyer/launch/geo-search', { q }); (results || []).slice(0, 6).forEach((r) => parts.push(`<div class="lp-res" role="option" tabindex="0" data-geo-key="${E(r.key)}" data-geo-name="${E(r.name)}">${lucide('mapPin', 14)}<span>${E(r.name)}</span><small>إضافة للاستهداف</small></div>`)); } catch { /* shown as «no results» below */ } }
      box.innerHTML = parts.length ? parts.join('') : '<div class="lp-res-empty">لا توجد نتائج</div>'; box.hidden = false;
      box.querySelectorAll('[data-geo-key]').forEach((el) => { el.onclick = () => { addRegion(el.dataset.geoKey, el.dataset.geoName); input.value = ''; box.hidden = true; }; });
      box.querySelectorAll('[data-country]').forEach((el) => { el.onclick = () => { // DISPLAY ONLY: the camera moves, the targeting does not
        const code = el.dataset.country; const note = $('lpCountryNote');
        if (code === 'EG') ctl()?.flyToEgypt(); else { ctl()?.flyToLatLng(Number(el.dataset.lat), Number(el.dataset.lng), 1.7); if (note) note.textContent = 'الدولة دي للعرض على الكوكب فقط — الاستهداف في النظام لمصر فقط ولم يتغيّر.'; }
        box.hidden = true; input.blur(); }; });
    }, 300);
  };
}

// ---- Step 6 · VIDEOS (Phase E — real upload: browser -> this backend, streaming -> Meta resumable upload) ----

// Verified directly against Meta's own Business Help Center (2026-09) — never
// invented. Format list: "Supported video formats for ads". Size/duration:
// "Troubleshoot video ad uploads" (4GB max, 15s-240min across placements).
// Duration ceiling: "Video length specifications across placements" (Feed/
// Marketplace 241 min is the most permissive of any placement). Min width:
// same troubleshooting page ("minimum width of 600 pixels").
const META_VIDEO_EXTENSIONS = ['3g2', '3gp', '3gpp', 'asf', 'avi', 'dat', 'divx', 'dv', 'f4v', 'flv', 'gif', 'm2ts', 'm4v', 'mkv', 'mod', 'mov', 'mp4', 'mpe', 'mpeg', 'mpeg4', 'mpg', 'mts', 'nsv', 'ogm', 'ogv', 'qt', 'tod', 'ts', 'vob', 'wmv'];
const META_MAX_VIDEO_BYTES = 4 * 1024 * 1024 * 1024;
const META_MIN_DURATION_SEC = 1;
const META_MAX_DURATION_SEC = 241 * 60;
const META_MIN_WIDTH = 600;
const LAUNCH_MAX_VIDEOS = 300;
// Bounded concurrency for the upload queue — at 300 videos, the previous
// strictly-sequential (concurrency=1) queue would take far too long.
// Kept modest (never unbounded) so a large batch never opens hundreds of
// simultaneous connections against this backend/Meta's resumable-upload
// endpoint at once.
const LAUNCH_UPLOAD_CONCURRENCY = 3;

function naturalCompare(a, b) { return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }); }
function launchExtOf(filename) { const m = /\.([a-z0-9]+)$/i.exec(filename || ''); return m ? m[1].toLowerCase() : ''; }

/** Loads just enough of the file (metadata + one seeked frame) to get real duration/dimensions and a thumbnail — never reads the full file into JS memory. Rejects (a real corruption signal) if the browser can't decode it at all. */
function probeLaunchVideo(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.preload = 'metadata'; v.muted = true; v.src = url;
    const done = (fn) => { clearTimeout(timer); URL.revokeObjectURL(url); fn(); };
    const timer = setTimeout(() => done(() => reject(new Error('timeout'))), 15000);
    v.onloadedmetadata = () => { try { v.currentTime = Math.min(0.5, (v.duration || 1) / 2); } catch { done(() => resolve({ duration: v.duration, width: v.videoWidth, height: v.videoHeight, thumbnailUrl: null })); } };
    v.onseeked = () => {
      let thumbnailUrl = null;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 160; canvas.height = Math.max(1, Math.round(160 * ((v.videoHeight || 120) / (v.videoWidth || 160))));
        canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
        thumbnailUrl = canvas.toDataURL('image/jpeg', 0.6);
      } catch { /* best-effort only */ }
      done(() => resolve({ duration: v.duration, width: v.videoWidth, height: v.videoHeight, thumbnailUrl }));
    };
    v.onerror = () => done(() => reject(new Error('decode error')));
  });
}

async function validateLaunchVideoFile(file) {
  const ext = launchExtOf(file.name);
  if (!META_VIDEO_EXTENSIONS.includes(ext)) return { ok: false, reason: `صيغة الملف (.${ext || '?'}) مش من صيغ الفيديو المدعومة من Meta.` };
  if (!(file.size > 0)) return { ok: false, reason: 'الملف فارغ.' };
  if (file.size > META_MAX_VIDEO_BYTES) return { ok: false, reason: 'حجم الملف أكبر من حد Meta الأقصى (4 جيجابايت).' };
  let meta;
  try { meta = await probeLaunchVideo(file); } catch { return { ok: false, reason: 'تعذّر قراءة الفيديو — الملف قد يكون تالفًا أو صيغته غير مدعومة من المتصفح.' }; }
  if (!Number.isFinite(meta.duration) || meta.duration <= 0) return { ok: false, reason: 'تعذّر قراءة مدة الفيديو — الملف قد يكون تالفًا.' };
  if (meta.duration < META_MIN_DURATION_SEC) return { ok: false, reason: 'الفيديو قصير جدًا.' };
  if (meta.duration > META_MAX_DURATION_SEC) return { ok: false, reason: 'الفيديو أطول من أقصى مدة يقبلها أي موضع إعلاني عند Meta (241 دقيقة).' };
  const warning = meta.width && meta.width < META_MIN_WIDTH ? `عرض الفيديو (${meta.width}px) أقل من حد Meta الأدنى الموصى به (600px) — ممكن يظهر بجودة رديئة.` : null;
  return { ok: true, duration: meta.duration, width: meta.width, height: meta.height, thumbnailUrl: meta.thumbnailUrl, warning };
}

// Verified against Meta's own Business Help Center (2026-09): "Image ad
// specs" — JPG/PNG, recommended minimum 600x600px, this backend's own
// /adimages upload caps a single image at 8MB (metaGraphClient.js's
// uploadAdImageBuffer) so that's enforced here too, fast-failing in the
// browser instead of letting a doomed upload attempt reach the server.
const META_IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png'];
const META_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const META_MIN_IMAGE_DIM = 600;

/** Mirrors probeLaunchVideo — real width/height via a decoded <img>, never trusted from the file alone. Deliberately does NOT revoke the object URL (unlike video's throwaway decode URL) — it's kept as the actual thumbnail shown in the card, valid for the life of this tab. */
function probeLaunchImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight, thumbnailUrl: url });
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode error')); };
    img.src = url;
  });
}

async function validateLaunchImageFile(file) {
  const ext = launchExtOf(file.name);
  if (!META_IMAGE_EXTENSIONS.includes(ext)) return { ok: false, reason: `صيغة الملف (.${ext || '?'}) مش من صيغ الصور المدعومة (JPG/PNG فقط).` };
  if (!(file.size > 0)) return { ok: false, reason: 'الملف فارغ.' };
  if (file.size > META_MAX_IMAGE_BYTES) return { ok: false, reason: 'حجم الملف أكبر من الحد الأقصى (8 ميجابايت).' };
  let meta;
  try { meta = await probeLaunchImage(file); } catch { return { ok: false, reason: 'تعذّر قراءة الصورة — الملف قد يكون تالفًا أو صيغته غير مدعومة من المتصفح.' }; }
  const warning = (meta.width && meta.width < META_MIN_IMAGE_DIM) || (meta.height && meta.height < META_MIN_IMAGE_DIM)
    ? `مقاس الصورة (${meta.width}×${meta.height}px) أقل من الحد الأدنى الموصى به من Meta (600×600px) — ممكن تظهر بجودة رديئة.` : null;
  return { ok: true, width: meta.width, height: meta.height, thumbnailUrl: meta.thumbnailUrl, warning };
}

/** A practical dedup fingerprint (first 4MB + total size) — never reads a whole multi-GB file into browser memory just to hash it. */
async function computeLaunchContentHash(file) {
  try {
    const buf = await file.slice(0, 4 * 1024 * 1024).arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex}:${file.size}`;
  } catch { return null; }
}

// Videos use "C1".."Cn" (unchanged), images use "I1".."In" — own namespace
// matching the backend's separate amb_launch_image_assets table/slot_key
// uniqueness, so a video and an image can never collide on the same key.
function nextLaunchSlotKeys(count, kind = 'video') {
  const prefix = kind === 'image' ? 'I' : 'C';
  const used = new Set(launchState.videos.filter((v) => (v.kind || 'video') === kind).map((v) => v.slotKey));
  const keys = [];
  for (let n = 1; keys.length < count; n++) { const k = `${prefix}${n}`; if (!used.has(k)) keys.push(k); }
  return keys;
}
function launchVideoSortKey(v) {
  const kind = v.kind || 'video';
  const num = Number(v.slotKey.slice(1)) || 0;
  return kind === 'image' ? 1_000_000 + num : num; // images always sort after every video, matching the publish engine's own round-robin pool order (videos first, then images)
}

/** Real overall progress across every selected file — not just a per-card bar. Sums each entry's own progress.sent/total (already tracked per-file for the individual bars), so this is never a guess from file count alone (a handful of huge files vs many small ones progress very differently by count). */
function updateLaunchProgressSummary() {
  const el = $('ambLaunchProgressSummary');
  if (!el) return;
  const videos = launchState.videos;
  if (!videos.length) { el.innerHTML = ''; return; }
  const uploaded = videos.filter((v) => v.status === 'UPLOADED').length;
  const failed = videos.filter((v) => v.status === 'FAILED').length;
  const totalBytes = videos.reduce((s, v) => s + (v.progress?.total || v.size || 0), 0);
  const sentBytes = videos.reduce((s, v) => s + (v.status === 'UPLOADED' ? (v.progress?.total || v.size || 0) : (v.progress?.sent || 0)), 0);
  const pct = totalBytes ? Math.round((sentBytes / totalBytes) * 100) : 0;
  const videoCount = videos.filter((v) => (v.kind || 'video') === 'video').length;
  const imageCount = videos.filter((v) => v.kind === 'image').length;
  el.innerHTML = `
    <div class="lp-sumline"><span>تم اختيار <b>${videos.length}</b> / ${LAUNCH_MAX_VIDEOS} (${videoCount} فيديو، ${imageCount} صورة) · ${uploaded} تم رفعهم${failed ? ` · <b class="lp-bad">${failed} فشل</b>` : ''}</span><em>${pct}%</em></div>
    <div class="lp-bar"><i style="width:${pct}%"></i></div>`;
}

function launchVideoStatusBadge(entry) {
  if (entry.status === 'VALIDATING') return '<span class="lp-status wait">جارِ الفحص</span>';
  if (entry.status === 'FAILED') return `<span class="lp-status bad" title="${E(entry.error || 'فشل')}">فشل</span>`; // the reason is printed under the file name (.lp-merr) so a long message wraps inside the card instead of pushing the buttons out
  if (entry.status === 'PENDING') return '<span class="lp-status wait">في الانتظار</span>';
  if (entry.status === 'UPLOADING') { const t = entry.progress?.total || 0; const pct = t ? Math.round((entry.progress.sent / t) * 100) : 0; return `<span class="lp-status info">جارِ الرفع ${pct}%</span>`; }
  if (entry.status === 'UPLOADED') return '<span class="lp-status ok">جاهز</span>';
  return '';
}
function launchVideoCardHtml(entry) {
  const isImage = entry.kind === 'image';
  const total = entry.progress?.total || entry.size || 0;
  const pct = entry.status === 'UPLOADED' ? 100 : (total ? Math.round((entry.progress.sent / total) * 100) : 0);
  const showBar = entry.status === 'UPLOADING' || entry.status === 'UPLOADED';
  const serverImage = isImage && !entry.thumbnailUrl && !entry.file && launchState.jobId && (Number(String(entry.slotKey).slice(1)) || 0) >= 101; // made by the media tools: its picture lives on the server
  return `
  <div class="lp-mcard" id="ambLaunchVid-${E(entry.slotKey)}" data-kind="${isImage ? 'image' : 'video'}">
    <div class="lp-mthumb">
      ${entry.thumbnailUrl ? `<img src="${entry.thumbnailUrl}" alt="" />` : serverImage ? `<img loading="lazy" src="${E(imagePreviewUrl(launchState.jobId, entry.slotKey))}" alt="" onerror="this.remove()" />` : lucide(isImage ? 'image' : 'video', 28)}
      <span class="lp-mkind">${lucide(isImage ? 'image' : 'video', 12)}</span>
    </div>
    <div class="lp-mbody">
      <div class="lp-mname"><b>${E(entry.slotKey)}</b><span>${E(entry.name)}</span></div>
      <div class="lp-mmeta">${isImage ? (entry.width && entry.height ? `${entry.width}×${entry.height}` : '—') : (Number.isFinite(entry.duration) ? fmtNum(entry.duration, 1) + ' ث' : '—')} · ${((entry.size || 0) / 1024 / 1024).toFixed(1)} MB${entry.dedupSlot ? ` · 🔁 نفس ${isImage ? 'صورة' : 'فيديو'} ${E(entry.dedupSlot)}` : ''}${entry.warning ? ` · ⚠️ ${E(entry.warning)}` : ''}${entry.restored ? ' · (من جلسة سابقة)' : ''}</div>
      ${entry.status === 'FAILED' ? `<div class="lp-merr">${E(entry.error || 'فشل الرفع')}</div>` : ''}
      ${showBar ? `<div class="lp-bar sm"><i style="width:${pct}%"></i></div>` : ''}
    </div>
    <div class="lp-mstate">${launchVideoStatusBadge(entry)}</div>
    <div class="lp-mact">
      ${entry.status === 'FAILED' && entry.file ? `<button class="amb-btn ghost sm" data-vid-retry="${E(entry.slotKey)}">إعادة المحاولة</button>` : ''}
      ${entry.status === 'FAILED' && !entry.file ? `<button class="amb-btn ghost sm" data-vid-reselect="${E(entry.slotKey)}">🔁 اختر ${isImage ? 'الصورة' : 'الفيديو'} تاني</button><input type="file" data-vid-reselect-input="${E(entry.slotKey)}" accept="${isImage ? 'image/*' : 'video/*'}" style="display:none;" />` : ''}
      ${isImage && (entry.thumbnailUrl || serverImage) ? `<button class="amb-btn ghost sm" data-img-view="${E(entry.slotKey)}" title="معاينة بحجم كبير">🔍 معاينة</button>` : ''}
      ${!isImage && entry.status === 'UPLOADED' && entry.metaVideoId ? `<button class="amb-btn ghost sm" data-vid-watch="${E(entry.slotKey)}" title="شاهد الفيديو">▶ شاهد</button>` : ''}
      ${entry.status !== 'UPLOADING' ? `<button class="lp-xbtn static" data-vid-remove="${E(entry.slotKey)}" title="إزالة">${lucide('x', 14)}</button>` : ''}
    </div>
  </div>`;
}
/**
 * A FAILED entry restored from the backend (page refresh mid-upload, or a
 * failed slot from an earlier session/tab) has no live File object in
 * memory — the browser never keeps file bytes across a reload — so the
 * plain "إعادة المحاولة" retry (which just re-sends entry.file) has
 * nothing to send. Reported live: the button/text was there but clicking
 * did nothing for exactly this reason. This picks a fresh file for the
 * SAME slotKey (never a new one), so the backend's idempotent
 * registerVideoSlot()/markVideoResult() overwrite the same row instead of
 * leaving an orphaned FAILED row the Review step's backend re-sync would
 * otherwise keep resurrecting even after the entry is removed client-side.
 */
async function reselectLaunchVideoFile(entry, file) {
  const isImage = entry.kind === 'image';
  entry.file = file; entry.name = file.name; entry.size = file.size;
  entry.status = 'VALIDATING'; entry.error = null; entry.duration = null; entry.thumbnailUrl = null; entry.contentHash = null;
  entry.progress = { sent: 0, total: file.size };
  renderLaunchVideoCard(entry);
  const [validation, hash] = await Promise.all([
    isImage ? validateLaunchImageFile(file) : validateLaunchVideoFile(file),
    computeLaunchContentHash(file),
  ]);
  entry.contentHash = hash;
  if (!validation.ok) {
    entry.status = 'FAILED'; entry.error = validation.reason;
  } else {
    if (!isImage) entry.duration = validation.duration;
    else { entry.width = validation.width; entry.height = validation.height; }
    entry.thumbnailUrl = validation.thumbnailUrl; entry.warning = validation.warning || null;
    entry.status = 'PENDING';
  }
  renderLaunchVideoCard(entry);
  if (entry.status === 'PENDING') processLaunchUploadQueue();
}
function wireLaunchVideoCard(entry) {
  const el = $(`ambLaunchVid-${entry.slotKey}`);
  if (!el) return;
  const retry = el.querySelector('[data-vid-retry]');
  if (retry) retry.onclick = () => { entry.status = 'PENDING'; entry.error = null; renderLaunchVideoCard(entry); processLaunchUploadQueue(); };
  const reselectBtn = el.querySelector('[data-vid-reselect]');
  const reselectInput = el.querySelector('[data-vid-reselect-input]');
  if (reselectBtn && reselectInput) {
    reselectBtn.onclick = () => reselectInput.click();
    reselectInput.onchange = () => { const f = reselectInput.files?.[0]; if (f) reselectLaunchVideoFile(entry, f); };
  }
  const watch = el.querySelector('[data-vid-watch]');
  if (watch) watch.onclick = () => launchWatchVideo(entry);
  const imgView = el.querySelector('[data-img-view]');
  if (imgView) imgView.onclick = () => openImageViewer(entry.thumbnailUrl || imagePreviewUrl(launchState.jobId, entry.slotKey), `${entry.slotKey} · ${entry.name || ''}`);
  const thumbEl = el.querySelector('.lp-mthumb');
  if (thumbEl && imgView) { thumbEl.style.cursor = 'zoom-in'; thumbEl.onclick = () => imgView.click(); }
  const remove = el.querySelector('[data-vid-remove]');
  if (remove) remove.onclick = async () => {
    // Deletes the backend row FIRST (when one could exist) — otherwise the
    // Review step's forced re-sync would just re-add this exact slot back
    // from the database moments later, making "remove" look like it did
    // nothing (reported live for the plain-retry bug; same class of issue).
    const kindPath = entry.kind === 'image' ? 'images' : 'videos';
    if (launchState.jobId) { try { await api.delete(`/api/ai-media-buyer/launch/jobs/${launchState.jobId}/${kindPath}/${entry.slotKey}`); } catch { /* slot may never have reached the server (e.g. still VALIDATING) — nothing to delete, safe to ignore */ } }
    launchState.videos = launchState.videos.filter((v) => v.slotKey !== entry.slotKey);
    renderLaunchStep();
  };
}
/** «▶ شاهد»: plays Meta's own copy of an uploaded video in a viewer. Mounted on <html> (the page body has a transform, which would pin a fixed overlay mid-page). */
async function launchWatchVideo(entry) {
  try {
    const r = await api.get(`/api/amb-media/video-preview?launchJobId=${encodeURIComponent(launchState.jobId)}&slotKey=${encodeURIComponent(entry.slotKey)}`);
    if (!r.source) throw new Error(r.status && r.status !== 'ready' ? 'Meta لسه بتجهّز الفيديو — جرّب بعد دقيقة.' : 'Meta ما رجّعتش رابط معاينة للفيديو ده.');
    const ov = document.createElement('div');
    ov.className = 'amt-viewer';
    ov.innerHTML = `<div class="amt-viewer-box"><button type="button" class="amt-viewer-x" aria-label="إغلاق">✕</button><video controls autoplay playsinline ${r.picture ? `poster="${E(r.picture)}"` : ''} src="${E(r.source)}"></video><small>${E(entry.name || entry.slotKey)} · نسخة المعاينة من Meta (جودتها أقل من الأصل)</small></div>`;
    const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    ov.onclick = (e) => { if (e.target === ov) close(); };
    ov.querySelector('.amt-viewer-x').onclick = close;
    document.addEventListener('keydown', onKey);
    document.documentElement.appendChild(ov);
  } catch (e) { UI.toast(e.message || 'تعذّر فتح الفيديو.', 'error'); }
}

/** Updates just ONE card's DOM in place — keeps large (up to 300-video) lists smooth under frequent progress polling instead of re-rendering the whole list. */
function renderLaunchVideoCard(entry) {
  const el = $(`ambLaunchVid-${entry.slotKey}`);
  if (!el) { renderLaunchStep(); return; }
  el.outerHTML = launchVideoCardHtml(entry);
  wireLaunchVideoCard(entry);
  updateLaunchProgressSummary();
}

/** True for a real image file (JPG/PNG) — everything else is routed through the video path. */
function isLaunchImageFile(file) {
  if (file.type) return file.type.startsWith('image/');
  return META_IMAGE_EXTENSIONS.includes(launchExtOf(file.name));
}

// Same dropzone accepts both videos and images (explicit request — mixed
// creative pool, not a separate step); each dropped/selected file is routed
// to its own validator/slot-namespace/upload-route by isLaunchImageFile().
async function addLaunchVideoFiles(fileList) {
  const incoming = [...fileList].sort((a, b) => naturalCompare(a.name, b.name));
  const room = LAUNCH_MAX_VIDEOS - launchState.videos.length;
  if (room <= 0) { UI.toast(`وصلت للحد الأقصى (${LAUNCH_MAX_VIDEOS}) — مفيش مكان لإضافة ملفات جديدة.`, 'error'); return; }
  const toAdd = incoming.slice(0, room);
  // The rejection (if any) happens HERE, before a single byte of the excess
  // files is ever uploaded — toAdd is already capped to `room`, so nothing
  // past the limit is added to launchState.videos, let alone uploaded.
  if (incoming.length > toAdd.length) UI.toast(`تم اختيار ${toAdd.length} ملف فقط من ${incoming.length} — وصلت للحد الأقصى (${LAUNCH_MAX_VIDEOS}). باقي الملفات (${incoming.length - toAdd.length}) لم تُضَف ولم تُرفع.`, 'error');

  const videoFiles = toAdd.filter((f) => !isLaunchImageFile(f));
  const imageFiles = toAdd.filter(isLaunchImageFile);
  const videoSlotKeys = nextLaunchSlotKeys(videoFiles.length, 'video');
  const imageSlotKeys = nextLaunchSlotKeys(imageFiles.length, 'image');
  const added = [
    ...videoFiles.map((file, i) => ({ slotKey: videoSlotKeys[i], kind: 'video', file, name: file.name, size: file.size, duration: null, thumbnailUrl: null, contentHash: null, status: 'VALIDATING', progress: { sent: 0, total: file.size }, error: null, warning: null, dedupSlot: null, metaVideoId: null })),
    ...imageFiles.map((file, i) => ({ slotKey: imageSlotKeys[i], kind: 'image', file, name: file.name, size: file.size, width: null, height: null, thumbnailUrl: null, contentHash: null, status: 'VALIDATING', progress: { sent: 0, total: file.size }, error: null, warning: null, dedupSlot: null, metaImageHash: null })),
  ];
  launchState.videos.push(...added);
  launchState.videos.sort((a, b) => launchVideoSortKey(a) - launchVideoSortKey(b));
  renderLaunchStep();

  for (const entry of added) {
    const isImage = entry.kind === 'image';
    const [validation, hash] = await Promise.all([
      isImage ? validateLaunchImageFile(entry.file) : validateLaunchVideoFile(entry.file),
      computeLaunchContentHash(entry.file),
    ]);
    entry.contentHash = hash;
    if (!validation.ok) {
      entry.status = 'FAILED'; entry.error = validation.reason;
    } else {
      if (!isImage) entry.duration = validation.duration;
      else { entry.width = validation.width; entry.height = validation.height; }
      entry.thumbnailUrl = validation.thumbnailUrl; entry.warning = validation.warning || null;
      const dup = launchState.videos.find((v) => v !== entry && v.kind === entry.kind && v.contentHash === hash && v.status !== 'FAILED');
      if (dup) entry.dedupSlot = dup.slotKey;
      entry.status = 'PENDING';
    }
    renderLaunchVideoCard(entry);
  }
  processLaunchUploadQueue();
}

let launchUploadQueueRunning = false;
/**
 * Bounded-concurrency upload queue (up to LAUNCH_UPLOAD_CONCURRENCY workers
 * in parallel, never unbounded — matches this codebase's own runBounded()
 * convention used for ad/campaign creation, applied here to video upload
 * for the first time now that 300 videos makes strictly-sequential
 * uploading impractical). Each worker's `while` loop claims the next
 * PENDING entry by calling uploadLaunchVideo(), which sets the entry's
 * status to UPLOADING synchronously before its first real await — safe
 * without extra locking, since JS's single-threaded event loop guarantees
 * one worker's synchronous claim always completes before the next worker
 * (started immediately after, in the same synchronous Array.from call)
 * gets a chance to run its own find(). A failed entry simply stops that
 * worker's current iteration; the worker moves on to the next PENDING
 * entry and every OTHER worker is unaffected — one failure never blocks
 * or cancels the rest of the batch. Retrying a single failed entry
 * (wireLaunchVideoCard's retry handler) only ever resets THAT entry back
 * to PENDING, so this same queue naturally re-uploads just that one file,
 * never anything already UPLOADED.
 */
async function processLaunchUploadQueue() {
  if (launchUploadQueueRunning) return;
  launchUploadQueueRunning = true;
  try {
    const workerCount = Math.min(LAUNCH_UPLOAD_CONCURRENCY, Math.max(1, launchState.videos.filter((v) => v.status === 'PENDING').length));
    const workers = Array.from({ length: workerCount }, () => (async () => {
      let next;
      while ((next = launchState.videos.find((v) => v.status === 'PENDING'))) {
        await uploadLaunchVideo(next);
      }
    })());
    await Promise.all(workers);
  } finally {
    launchUploadQueueRunning = false;
  }
}

async function ensureLaunchJobStarted() {
  if (!launchState.jobId) launchState.jobId = launchUUID();
  if (!launchState.jobStarted) {
    await api.post(`/api/ai-media-buyer/launch/jobs/${launchState.jobId}/start`, { adAccountId: launchState.adAccountId, adAccountName: launchState.adAccountName, productId: launchState.productId });
    launchState.jobStarted = true;
  }
  saveLaunchSnapshot(); // jobId is now real on the server — persist it immediately so a refresh mid-upload can still find this job's videos/images
}

async function uploadLaunchVideo(entry) {
  if (entry.kind === 'image') return uploadLaunchImage(entry);
  entry.status = 'UPLOADING'; entry.error = null; entry.progress = { sent: 0, total: entry.size };
  renderLaunchVideoCard(entry);
  let pollTimer = null;
  try {
    await ensureLaunchJobStarted();
    pollTimer = setInterval(async () => {
      try {
        const p = await api.get(`/api/ai-media-buyer/launch/jobs/${launchState.jobId}/videos/${entry.slotKey}/progress`);
        if (p.totalBytes) { entry.progress = { sent: p.bytesSent, total: p.totalBytes }; renderLaunchVideoCard(entry); }
      } catch { /* transient poll miss — the main request below is still authoritative */ }
    }, 700);

    const res = await fetch(`/api/ai-media-buyer/launch/jobs/${launchState.jobId}/videos/${entry.slotKey}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': entry.file.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(entry.file.name), 'X-Content-Hash': entry.contentHash || '', 'X-Duration-Seconds': Number.isFinite(entry.duration) ? String(entry.duration) : '' },
      body: entry.file,
    });
    const text = await res.text();
    const lines = text.trim().split('\n').filter(Boolean);
    let last = null;
    for (const line of lines) { try { last = JSON.parse(line); } catch { /* ignore a malformed line, keep the last valid one */ } }
    if (!res.ok || !last || last.type === 'error') throw new Error(last?.message || `فشل رفع الفيديو (HTTP ${res.status}).`);
    entry.status = 'UPLOADED'; entry.metaVideoId = last.videoId; entry.progress = { sent: entry.size, total: entry.size };
  } catch (e) {
    entry.status = 'FAILED'; entry.error = e.message;
  } finally {
    if (pollTimer) clearInterval(pollTimer);
    renderLaunchVideoCard(entry);
  }
}

/** Image counterpart — much simpler than the video path: Meta's /adimages call is one real POST with no resumable phases, so this is a single fetch with no progress polling (an image this small finishes before a poll tick would even matter). */
async function uploadLaunchImage(entry) {
  entry.status = 'UPLOADING'; entry.error = null; entry.progress = { sent: 0, total: entry.size };
  renderLaunchVideoCard(entry);
  try {
    await ensureLaunchJobStarted();
    const res = await fetch(`/api/ai-media-buyer/launch/jobs/${launchState.jobId}/images/${entry.slotKey}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': entry.file.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(entry.file.name), 'X-Content-Hash': entry.contentHash || '', 'X-Width': Number.isFinite(entry.width) ? String(entry.width) : '', 'X-Height': Number.isFinite(entry.height) ? String(entry.height) : '' },
      body: entry.file,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.imageHash) throw new Error(data?.message || `فشل رفع الصورة (HTTP ${res.status}).`);
    entry.status = 'UPLOADED'; entry.metaImageHash = data.imageHash; entry.progress = { sent: entry.size, total: entry.size };
  } catch (e) {
    entry.status = 'FAILED'; entry.error = e.message;
  } finally {
    renderLaunchVideoCard(entry);
  }
}

/**
 * The ONE place that reloads this job's video rows from the backend —
 * amb_launch_video_assets, scoped to launchState.jobId (never a different/
 * older job's rows, since the API route itself only ever returns the rows
 * whose job_id matches the :jobId in the URL). Used by both the videos step
 * (restore-on-refresh, once) and the Review step (always force-reloads, so
 * Review can never show stale/placeholder readiness — this was the actual
 * bug: Review never called this at all and just showed a hardcoded
 * "not implemented yet" line even after Phase E shipped real uploads).
 * Merges into launchState.videos by slot_key: an entry that still has its
 * live File object (this session uploaded it) keeps that reference and
 * just gets its status/error refreshed from the server; an entry with no
 * local File (a slot uploaded in an earlier session/tab) is added
 * read-only with restored:true.
 */
async function syncLaunchVideosFromBackend({ force = false } = {}) {
  if (!launchState.jobId) return { job: null, videos: [] };
  if (launchState.videosRestored && !force) return { job: null, videos: launchState.videos };
  let job = null;
  try {
    job = await api.get(`/api/ai-media-buyer/launch/jobs/${launchState.jobId}`);
    for (const v of job.videos || []) {
      const existing = launchState.videos.find((x) => x.slotKey === v.slot_key && (x.kind || 'video') === 'video');
      if (existing) {
        existing.status = v.status;
        existing.error = v.error;
        existing.metaVideoId = v.meta_video_id;
        if (!existing.duration && v.duration_seconds) existing.duration = v.duration_seconds;
      } else {
        launchState.videos.push({ slotKey: v.slot_key, kind: 'video', file: null, name: v.original_filename, size: v.size_bytes || 0, duration: v.duration_seconds, thumbnailUrl: null, contentHash: v.content_hash, status: v.status, progress: { sent: v.size_bytes || 0, total: v.size_bytes || 0 }, error: v.error, warning: null, dedupSlot: null, metaVideoId: v.meta_video_id, restored: true });
      }
    }
    for (const im of job.images || []) {
      const existing = launchState.videos.find((x) => x.slotKey === im.slot_key && x.kind === 'image');
      if (existing) {
        existing.status = im.status;
        existing.error = im.error;
        existing.metaImageHash = im.meta_image_hash;
        if (!existing.width && im.width) existing.width = im.width;
        if (!existing.height && im.height) existing.height = im.height;
      } else {
        launchState.videos.push({ slotKey: im.slot_key, kind: 'image', file: null, name: im.original_filename, size: im.size_bytes || 0, width: im.width, height: im.height, thumbnailUrl: null, contentHash: im.content_hash, status: im.status, progress: { sent: im.size_bytes || 0, total: im.size_bytes || 0 }, error: im.error, warning: null, dedupSlot: null, metaImageHash: im.meta_image_hash, restored: true });
      }
    }
    launchState.videos.sort((a, b) => launchVideoSortKey(a) - launchVideoSortKey(b));
    launchState.jobStarted = true;
  } catch { /* no shell job yet on the server, or a transient network miss — caller keeps whatever it already has in memory */ }
  launchState.videosRestored = true;
  return { job, videos: launchState.videos };
}

/** READY | PROCESSING | FAILED classification for one persisted video row, plus an aggregate summary for the Review checklist. Never trusts frontend-only memory — call sites pass backend-sourced entries (via syncLaunchVideosFromBackend). */
function launchVideoReadiness(entry) {
  if (entry.status === 'UPLOADED') return 'READY';
  if (entry.status === 'FAILED') return 'FAILED';
  return 'PROCESSING'; // PENDING | VALIDATING | UPLOADING
}
function summarizeLaunchVideoReadiness(videos) {
  const total = videos.length;
  const ready = videos.filter((v) => launchVideoReadiness(v) === 'READY').length;
  const failed = videos.filter((v) => launchVideoReadiness(v) === 'FAILED').length;
  const processing = total - ready - failed;
  return { total, ready, failed, processing };
}

async function renderLaunchVideos(body) {
  // Pull back any already-registered slots from a previous session (page refresh) — shown read-only since we no longer hold their original File bytes to retry with.
  await syncLaunchVideosFromBackend({ force: false });

  body.innerHTML = `
    ${launchStepper()}
    ${launchStepHead(6)}
    <section class="lp-card amt-box" id="ambMediaTools"></section>
    <section class="lp-card">
      <div id="ambLaunchDrop" class="lp-drop" tabindex="0" role="button">
        <span class="lp-dropico">${lucide('upload', 30)}</span>
        <b>اسحب وأسقط الفيديوهات أو الصور هنا أو اضغط للاختيار</b>
        <span>حتى ${LAUNCH_MAX_VIDEOS} ملف</span>
        <small>فيديو: MP4, MOV, AVI, WMV, FLV, GIF وغيرها — حتى 4 جيجابايت، مدة حتى 241 دقيقة. صورة: JPG/PNG — حتى 8 ميجابايت.</small>
      </div>
      <input type="file" id="ambLaunchFileInput" accept="video/*,image/jpeg,image/png,.3g2,.3gp,.3gpp,.asf,.avi,.dat,.divx,.dv,.f4v,.flv,.gif,.m2ts,.m4v,.mkv,.mod,.mov,.mpe,.mpeg,.mpg,.mts,.nsv,.ogm,.ogv,.qt,.tod,.ts,.vob,.wmv,.jpg,.jpeg,.png" multiple style="display:none;" />
      <div id="ambLaunchProgressSummary" class="lp-progress"></div>
      <div class="lp-chiprow" id="ambLaunchMediaFilters">
        ${[['ALL', 'الكل'], ['video', 'فيديو'], ['image', 'صور']].map(([k, l]) => `<button type="button" class="lp-fchip ${k === 'ALL' ? 'on' : ''}" data-mf="${k}">${l}</button>`).join('')}
      </div>
      <div id="ambLaunchVideoList" class="lp-mlist">${launchState.videos.map(launchVideoCardHtml).join('')}</div>
    </section>
    ${launchNav(5, 'التالي: عدد الكامبينات', true)}`;

  mountMediaTools($('ambMediaTools'), {
    toast: (m, t) => UI.toast(m, t),
    getJobId: () => launchState.jobId || null,
    getProductId: () => launchState.productId || null,
    ensureJob: async () => { await ensureLaunchJobStarted(); return launchState.jobStarted ? launchState.jobId : null; },
    // a server-made asset is already a row on the job: pull it into the pool and repaint ONLY the list (the tools panel keeps its state)
    onRemove: (slotKey) => {
      launchState.videos = launchState.videos.filter((v) => v.slotKey !== slotKey);
      const list = $('ambLaunchVideoList');
      if (list) { list.innerHTML = launchState.videos.map(launchVideoCardHtml).join(''); for (const v of launchState.videos) wireLaunchVideoCard(v); updateLaunchProgressSummary(); }
    },
    onAdded: async () => {
      await syncLaunchVideosFromBackend({ force: true });
      const list = $('ambLaunchVideoList');
      if (list) { list.innerHTML = launchState.videos.map(launchVideoCardHtml).join(''); for (const v of launchState.videos) wireLaunchVideoCard(v); updateLaunchProgressSummary(); }
    },
  });
  const drop = $('ambLaunchDrop');
  const input = $('ambLaunchFileInput');
  drop.onclick = () => input.click();
  drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } };
  input.onchange = (e) => { addLaunchVideoFiles(e.target.files); input.value = ''; };
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => { drop.classList.remove('over'); };
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer?.files?.length) addLaunchVideoFiles(e.dataTransfer.files); };
  // Display-only filter: hides cards by kind, never touches launchState.videos.
  const applyMediaFilter = (k) => { body.querySelectorAll('#ambLaunchVideoList [data-kind]').forEach((c) => { c.hidden = k !== 'ALL' && c.dataset.kind !== k; }); };
  body.querySelectorAll('[data-mf]').forEach((b) => { b.onclick = () => { body.querySelectorAll('[data-mf]').forEach((x) => x.classList.toggle('on', x === b)); applyMediaFilter(b.dataset.mf); }; });
  for (const v of launchState.videos) wireLaunchVideoCard(v);
  updateLaunchProgressSummary();
  processLaunchUploadQueue();

  wireLaunchNav(5, () => { launchState.step = 7; renderLaunchStep(); });
}

// ---- Step 7 · CAMPAIGN COUNT ----
async function renderLaunchCount(body) {
  body.innerHTML = `
    ${launchStepper()}
    ${launchStepHead(7)}
    <section class="lp-card">
      <h3 class="lp-card-h"><span class="lp-hico">${lucide('megaphone', 18)}</span>عايز تعمل كام Campaign؟</h3>
      <div class="lp-counts" role="radiogroup" aria-label="عدد الكامبينات">
        ${Array.from({ length: 10 }, (_, i) => i + 1).map((n) => `<button type="button" role="radio" aria-checked="${launchState.campaignCount === n}" class="lp-count-card ${launchState.campaignCount === n ? 'sel' : ''}" data-cc="${n}"><b>${n}</b><small>${n === 1 ? 'كامبين' : 'كامبينات'}</small></button>`).join('')}
      </div>
      <div class="lp-note" style="margin-top:12px">كل كامبين هياخد نسخة من نفس إعدادات الميزانية والـ Ad Sets، وهتقدر تعدّل الاسم والنصوص لكل واحد في الخطوة الجاية.</div>
    </section>
    ${launchNav(6, 'التالي: النصوص والروابط', true)}`;
  body.querySelectorAll('[data-cc]').forEach((b) => { b.onclick = () => { launchState.campaignCount = Number(b.dataset.cc); renderLaunchStep(); }; });
  wireLaunchNav(6, () => { syncLaunchCampaigns(); launchState.step = 8; renderLaunchStep(); });
}

// ---- Step 8 · COPY (per campaign) ----
async function renderLaunchCopy(body) {
  syncLaunchCampaigns();
  const assets = launchCurrentAssets();
  const multi = launchState.campaigns.length > 1;

  body.innerHTML = `
    ${launchStepper()}
    ${launchStepHead(8)}
    <section class="lp-card">
      <h3 class="lp-card-h"><span class="lp-hico">${lucide('pointer', 18)}</span>Call to Action</h3>
      <div class="lp-cta"><span class="lp-chip on">${lucide('cart', 14)} Order Now</span><small>الزر الوحيد المدعوم حاليًا في المعالج</small><input class="amb-input" value="Order Now" disabled style="display:none" /></div>
    </section>
    ${multi ? `
    <section class="lp-card">
      <h3 class="lp-card-h"><span class="lp-hico">${lucide('copy', 18)}</span>هل تريد نص مختلف لكل Campaign؟</h3>
      <div class="lp-modes">
        <button type="button" class="lp-mode lp-modebtn ${launchState.copyMode === 'SAME' ? 'sel' : ''}" data-cm="SAME"><span><b>نفس النص لكل الحملات</b><small>تعديل واحد ينطبق على الجميع</small></span><span class="lp-pcheck">${lucide('check', 14)}</span></button>
        <button type="button" class="lp-mode lp-modebtn ${launchState.copyMode === 'DIFFERENT' ? 'sel' : ''}" data-cm="DIFFERENT"><span><b>نص مختلف لكل Campaign</b><small>اسم ونص ورابط مستقل لكل كامبين</small></span><span class="lp-pcheck">${lucide('check', 14)}</span></button>
      </div>
      <label class="lp-checkline" style="margin-top:12px">
        <input type="checkbox" id="ambLaunchPerCampPixel" ${launchState.perCampaignPixel ? 'checked' : ''} />
        <span>استخدام بيكسل مختلف لكل Campaign</span>
      </label>
    </section>` : ''}
    <div id="ambLaunchCopyCards"></div>
    ${launchNav(7, 'التالي: مراجعة', true)}`;

  body.querySelectorAll('[data-cm]').forEach((b) => { b.onclick = () => { launchState.copyMode = b.dataset.cm; renderLaunchStep(); }; });
  const ppx = $('ambLaunchPerCampPixel'); if (ppx) ppx.onchange = (e) => { launchState.perCampaignPixel = e.target.checked; renderLaunchStep(); };

  const cardsForRender = (launchState.copyMode === 'SAME' && multi) ? [launchState.campaigns[0]] : launchState.campaigns;
  const cardsHost = $('ambLaunchCopyCards');
  cardsHost.innerHTML = cardsForRender.map((c, idx) => {
    const i = (launchState.copyMode === 'SAME' && multi) ? 0 : idx;
    return `
    <section class="lp-card">
      <h3 class="lp-card-h"><span class="lp-hico">${lucide('fileText', 18)}</span>${multi && launchState.copyMode === 'DIFFERENT' ? `Campaign ${idx + 1}` : (multi ? 'ينطبق على كل الحملات' : 'نصوص الإعلان')}</h3>
      <div class="lp-copygrid">
        ${launchState.copyMode === 'DIFFERENT' || !multi ? `<div class="lp-field full"><label>اسم الكامبين</label><input class="amb-input" data-cf="name" data-i="${i}" value="${E(c.name)}" /></div>` : ''}
        <div class="lp-field full"><label>Primary Text</label><textarea class="amb-input" rows="3" data-cf="primaryText" data-i="${i}">${E(c.primaryText)}</textarea></div>
        <div class="lp-field"><label>Headline</label><input class="amb-input" data-cf="headline" data-i="${i}" value="${E(c.headline)}" /></div>
        <div class="lp-field"><label>Website URL *</label><input class="amb-input" dir="ltr" data-cf="websiteUrl" data-i="${i}" value="${E(c.websiteUrl)}" placeholder="https://" /></div>
        ${launchState.perCampaignPixel ? `
        <div class="lp-field">
          <label>Pixel</label>
          <select class="amb-input" data-cf="pixelId" data-i="${i}">
            <option value="">— اختر —</option>
            ${(assets?.pixels || []).map((p) => `<option value="${E(p.id)}" ${c.pixelId === p.id ? 'selected' : ''}>${E(p.name)}</option>`).join('')}
          </select>
        </div>` : ''}
      </div>
    </section>`;
  }).join('');

  cardsHost.querySelectorAll('[data-cf]').forEach((inp) => {
    inp.oninput = inp.tagName === 'SELECT' ? null : (e) => applyLaunchCopyField(e, multi);
    if (inp.tagName === 'SELECT') inp.onchange = (e) => applyLaunchCopyField(e, multi);
  });

  wireLaunchNav(7, () => {
    for (const [idx, c] of launchState.campaigns.entries()) {
      if (!c.name?.trim()) { UI.toast(`اسم الكامبين رقم ${idx + 1} مطلوب.`, 'error'); return; }
      if (!c.websiteUrl?.trim()) { UI.toast(`رابط الموقع للكامبين "${c.name}" مطلوب.`, 'error'); return; }
      try { const u = new URL(c.websiteUrl); if (!/^https?:$/.test(u.protocol)) throw 0; } catch { UI.toast(`رابط الموقع للكامبين "${c.name}" غير صالح.`, 'error'); return; }
      if (launchState.perCampaignPixel && !c.pixelId) { UI.toast(`لازم تختار Pixel للكامبين "${c.name}".`, 'error'); return; }
    }
    launchState.step = 9; renderLaunchStep();
  });
}
function applyLaunchCopyField(e, multi) {
  const field = e.target.dataset.cf;
  const i = Number(e.target.dataset.i);
  const val = e.target.value;
  if (launchState.copyMode === 'SAME' && multi && field !== 'name') {
    for (const c of launchState.campaigns) c[field] = val;
  } else {
    launchState.campaigns[i][field] = val;
  }
}

// ---- Step 9 · REVIEW (only real action: save draft) ----
// Self-healing engine's queue-phase vocabulary (backend: campaignPhase() in
// launchPublish.js) — computed server-side from the real persisted status +
// human_action_required + next_retry_at, never guessed on the frontend.
const LAUNCH_PHASE_AR = {
  QUEUED: ['بالانتظار', 'gray'],
  PUBLISHING: ['قيد الإنشاء على Meta…', 'blue'],
  WAITING_FOR_META: ['⏳ Meta لسه بيعالج الفيديو', 'blue'],
  RETRY_SCHEDULED: ['🔁 هيُعاد المحاولة تلقائيًا', 'blue'],
  ACTION_REQUIRED: ['🟠 محتاج تدخل منك', 'orange'],
  FAILED_TERMINAL: ['🔴 فشل نهائي', 'red'],
  COMPLETE: ['✅ اكتمل', 'green'],
  CANCELLED: ['أُلغي', 'gray'],
};
const LAUNCH_CLASSIFICATION_AR = {
  PROCESSING_WAIT: 'الفيديو لسه بيتعالج على Meta',
  TRANSIENT_RETRYABLE: 'انقطاع مؤقت في الشبكة',
  RATE_LIMITED: 'Meta وصلت لحد الطلبات المسموح بيه مؤقتًا',
  PROVIDER_ERROR: 'مشكلة مؤقتة في سيرفرات Meta',
  DATABASE_TRANSIENT: 'مشكلة اتصال مؤقتة بقاعدة البيانات',
  DUPLICATE_OR_ALREADY_CREATED: 'جاري التحقق من عنصر موجود بالفعل',
  AUTH_REFRESH_REQUIRED: 'اتصال Meta يحتاج إعادة ربط',
  CONFIGURATION_REQUIRED: 'مشكلة في إعدادات الحساب/الصفحة/البيكسل',
  PERMISSION_ERROR: 'التوكن مالوش صلاحية كافية',
  VALIDATION_ERROR: 'مشكلة في البيانات المُدخلة',
  TERMINAL: 'خطأ غير معروف محتاج مراجعة',
};

/** Pure render of the queue's real persisted progress — called both on first paint and on every poll tick, never re-fetches video sync or anything else. */
function launchQueueProgressHtml(progress) {
  if (!progress) return '';
  const rows = progress.campaigns.map((c, i) => {
    const prev = progress.campaigns[i - 1];
    const waitingOnPrev = c.phase === 'QUEUED' && prev && !['COMPLETE', 'CANCELLED'].includes(prev.status);
    let [label, tone] = LAUNCH_PHASE_AR[c.phase] || [c.phase, 'gray'];
    if (waitingOnPrev) label = prev.status === 'COMPLETE' ? 'بالانتظار — هيبدأ بعد اكتمال الكامبين السابق + 5 دقايق' : 'بالانتظار — لسه دور الكامبين اللي قبله';
    else if (c.phase === 'WAITING_FOR_META' || c.phase === 'RETRY_SCHEDULED') label += c.errorClassification === 'RATE_LIMITED' ? ' — حد مؤقت من Meta' : ` (محاولة ${c.transientRetryCount || 1}/20)`; // a Meta throttle is a wait, not a counted failure

    const waitNote = waitingOnPrev && prev.status === 'COMPLETE' && progress.nextCampaignAt && new Date(progress.nextCampaignAt).getTime() > Date.now()
      ? `<div class="faint" style="font-size:11px;">⏳ هيبدأ الساعة ${new Date(progress.nextCampaignAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}</div>` : '';
    const throttleNote = (c.phase === 'WAITING_FOR_META' || c.phase === 'RETRY_SCHEDULED') && c.errorClassification === 'RATE_LIMITED'
      ? `<div class="faint" style="font-size:11px;">Meta قفلت الطلبات مؤقتًا (حد الاستخدام) — النشر بيكمّل لوحده${c.nextRetryAt ? ' الساعة ' + new Date(c.nextRetryAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : ''} وكل الحملات بتستنى معاه، ومش هيعيد إنشاء أي حاجة اتعملت. مفيش حاجة تدوس عليها.</div>` : '';
    const retryNote = (c.phase === 'WAITING_FOR_META' || c.phase === 'RETRY_SCHEDULED') && c.nextRetryAt && c.errorClassification !== 'RATE_LIMITED'
      ? `<div class="faint" style="font-size:11px;">إعادة المحاولة القادمة الساعة ${new Date(c.nextRetryAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })} — من غير ما يعيد إنشاء أي حاجة اتعملت
          <button class="amb-btn sm ghost" data-retry-now="${c.index}" style="margin-inline-start:6px;">إعادة المحاولة الآن</button></div>` : '';
    const actionNote = c.phase === 'ACTION_REQUIRED'
      ? `<div class="bad" style="font-size:11.5px;">${LAUNCH_CLASSIFICATION_AR[c.errorClassification] || 'محتاج مراجعة'}: ${E(c.error || '')}<br>صحّح المشكلة يدويًا ثم اضغط "استئناف النشر" تحت — العناصر اللي اتعملت فعلاً مش هتتكرر.</div>` : '';
    const classificationTag = c.phase !== 'ACTION_REQUIRED' && c.errorClassification && c.error
      ? `<div class="faint" style="font-size:11px;">${E(LAUNCH_CLASSIFICATION_AR[c.errorClassification] || c.errorClassification)}</div>` : '';
    // Native-scheduling status (§5): a SCHEDULED-mode campaign that finished
    // COMPLETE was flipped ACTIVE the moment its structure was verified, but
    // Meta withholds all delivery until the real requested start_at — make
    // that distinction explicit so "الحالة: مجدول" is never confused with
    // "already delivering".
    const scheduleArmedNote = progress.launchMode === 'SCHEDULED' && c.nativelyActivatedAt && progress.startAt
      ? `<div class="ok" style="font-size:11.5px;">تم الإنشاء على Meta ✅ — الحالة: مجدول (Scheduled) — سيبدأ تلقائيًا: ${new Date(progress.startAt).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo', dateStyle: 'medium', timeStyle: 'short' })} (القاهرة)</div>`
      : '';

    return `<div class="amb-obj-row ${tone === 'green' ? 'ok' : tone === 'red' || tone === 'orange' ? 'bad' : ''}" style="flex-direction:column; align-items:flex-start; gap:2px;">
      <div style="display:flex; justify-content:space-between; width:100%;">
        <span><b>كامبين ${i + 1}</b> — ${E(c.name)}</span>
        <span>${E(label)}</span>
      </div>
      <div class="faint" style="font-size:12px;">${c.adSetsCreated}/${c.adSetsTotal} Ad Sets — ${c.adsCreated}/${c.adsTotal} إعلان${c.metaCampaignId ? ` — <code>${E(c.metaCampaignId)}</code>` : ''}</div>
      ${classificationTag}
      ${actionNote}
      ${c.phase === 'FAILED_TERMINAL' && c.error ? `<div class="bad" style="font-size:11.5px;">${E(c.error)}</div>` : ''}
      ${retryNote}${throttleNote}
      ${waitNote}
      ${scheduleArmedNote}
    </div>`;
  }).join('');
  return `<div class="section-title" style="margin-top:18px;">حالة النشر الفعلي على Meta</div><div class="amb-derived">${rows}</div>`;
}

function launchWireQueueProgressControls(container) {
  if (!container) return;
  container.querySelectorAll('[data-retry-now]').forEach((btn) => {
    btn.onclick = async () => {
      btn.disabled = true; btn.textContent = '…';
      try {
        await api.post(`/api/ai-media-buyer/launch/jobs/${launchState.jobId}/campaigns/${btn.dataset.retryNow}/retry-now`, {});
        UI.toast('✅ هتتم إعادة المحاولة خلال ثواني.');
      } catch (e) { UI.toast(e.message, 'error'); btn.disabled = false; btn.textContent = 'إعادة المحاولة الآن'; }
    };
  });
}

function launchStopQueuePolling() {
  if (launchState.queuePoll) { clearInterval(launchState.queuePoll); launchState.queuePoll = null; }
}
function launchStartQueuePolling() {
  launchStopQueuePolling();
  launchState.queuePoll = setInterval(async () => {
    if (state.tab !== 'launch' || launchState.step !== 9 || !launchState.jobId) { launchStopQueuePolling(); return; }
    try {
      const fresh = await api.get(`/api/ai-media-buyer/launch/jobs/${launchState.jobId}/queue-status`);
      launchState.queueProgress = fresh;
      const holder = $('ambLaunchQueueProgress');
      if (holder) { holder.innerHTML = launchQueueProgressHtml(fresh); launchWireQueueProgressControls(holder); }
      if (fresh.jobStatus !== 'PUBLISHING') { launchStopQueuePolling(); renderLaunchStep(); } // final state (COMPLETE/PARTIAL/FAILED) — re-render once to fix up the button
    } catch { /* transient — keep polling */ }
  }, 5000);
}

async function renderLaunchReview(body) {
  const assets = launchCurrentAssets() || { pages: [], instagram: [], pixels: [] };
  const platformsArr = Object.entries(launchState.platforms).filter(([, v]) => v).map(([k]) => k);
  const exposure = launchState.budgetMode === 'CBO'
    ? (Number(launchState.cboDailyBudget) || 0) * launchState.campaigns.length
    : launchState.aboBudgets.reduce((s, a) => s + (Number(a.dailyBudget) || 0), 0) * launchState.campaigns.length;

  // Always reload from amb_launch_video_assets for THIS job_id — never trust
  // frontend memory alone here (that was the actual bug: this step never
  // reloaded at all and just showed a permanent placeholder). force:true so
  // a video that finished processing since Step 5 was last open still shows
  // up-to-date, and so a browser refresh landing straight on Review still
  // shows the real persisted state.
  await syncLaunchVideosFromBackend({ force: true });

  // Same rule applied to the job itself: launchState.savedJob was only ever
  // set in-memory by a "حفظ كمسودة" click in THIS browser session, never
  // persisted (deliberately — it can be a large object) and never reloaded
  // on refresh/revisit. That left the publish button permanently disabled
  // after any reload even for a fully finalized, fully valid real draft —
  // exactly the same class of bug as the earlier video-readiness one. Now
  // self-healing: whenever we have a jobId, re-confirm against the real
  // backend row whether it's actually been finalized (has real campaigns),
  // and treat THAT as the source of truth instead of the ephemeral flag.
  if (launchState.jobId && !launchState.savedJob) {
    try {
      const real = await api.get(`/api/ai-media-buyer/launch/jobs/${launchState.jobId}`);
      if (real && Array.isArray(real.campaigns) && real.campaigns.length > 0) launchState.savedJob = real;
    } catch { /* job may not exist yet (still on an earlier step's shell) — leave savedJob null, save-draft button stays the way forward */ }
  }

  const videoStats = summarizeLaunchVideoReadiness(launchState.videos);
  const videoReady = videoStats.total > 0 && videoStats.ready === videoStats.total;
  const videoLine = videoStats.total === 0
    ? '🔴 لسه معملتش رفع أي فيديو أو صورة'
    : videoStats.failed > 0
      ? `🔴 ${videoStats.ready}/${videoStats.total} جاهزة — ${videoStats.failed} فشل`
      : videoReady
        ? `🟢 ${videoStats.ready}/${videoStats.total} جاهزة`
        : `🟡 ${videoStats.ready}/${videoStats.total} جاهزة — ${videoStats.processing} لسه بيترفع/يتعالج`;

  // Three permanent post-mortem checks (real production discrepancies found
  // live in Ads Manager, now fixed at the payload-builder root cause and
  // re-verified here on every Review render so they can never silently
  // regress): customer lifecycle strategy, Facebook+Instagram placement
  // with a real identity, and the exact requested schedule.
  const igOk = !launchState.platforms.instagram || !!launchState.instagramId;
  const igLine = !launchState.platforms.instagram
    ? 'غير مفعّل ضمن المنصات'
    : launchState.instagramId
      ? (launchState.instagramKind === 'PAGE_BACKED' ? `🟦 إنستجرام الصفحة (${launchState.instagramUsername || launchState.instagramId})` : `🟢 @${launchState.instagramUsername || launchState.instagramId}`)
      : '🔴 لازم حساب إنستجرام حقيقي متصل بالصفحة';

  const launchModeLabel = { NOW: '🟢 تشغيل الآن (يتبني فورًا، يفضل PAUSED للتفعيل اليدوي)', PAUSED_REVIEW: '🟡 إنشاء متوقف للمراجعة (يفضل PAUSED للتفعيل اليدوي)', SCHEDULED: null }[launchState.launchMode];
  let scheduleLine = launchState.startMode === 'NOW' ? launchModeLabel : '🔴 لسه معملتش تحديد تاريخ/وقت';
  let scheduleOk = launchState.startMode === 'NOW' || !!launchState.startDate;
  if (launchState.startMode === 'SCHEDULED' && launchState.startDate) {
    const tz = launchState.adAccountTimezoneName || 'Africa/Cairo';
    const resolvedUtc = launchLocalToUtcDate(launchState.startDate, launchState.startTime, tz);
    if (resolvedUtc) {
      const requestedText = `${launchState.startDate} ${launchState.startTime} (${tz})`;
      const resolvedText = resolvedUtc.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
      if (resolvedUtc.getTime() <= Date.now()) {
        // Confirmed live against real Meta: a past start_time is never honored — Meta
        // substitutes the actual creation moment instead, no matter what we send.
        scheduleLine = `🔴 الموعد فات بالفعل (${requestedText}) — Meta هيبدأ فورًا مش في الموعد ده. عدّل الموعد أو اختار وضع تشغيل تاني.`;
        scheduleOk = false;
      } else {
        scheduleLine = `🟢 هيتبني قبل الموعد ويبقى ظاهر على Meta فورًا، ويبدأ تلقائيًا بالظبط الساعة: ${requestedText} (Meta UTC: ${resolvedText}) — من غير أي تفعيل يدوي.`;
        scheduleOk = true;
      }
    } else { scheduleLine = '🔴 منطقة توقيت غير معروفة — تعذّر حساب الموعد'; scheduleOk = false; }
  }
  const biddingLine = launchState.biddingMode === 'BID_CAP'
    ? `🟡 Bid Cap يدوي: ${E(launchState.bidCapAmount)} جنيه`
    : '🟢 تلقائي (Highest Volume) — بدون حد أقصى للمزايدة';

  const checklist = [
    ['المنتج', !!launchState.productId || !!launchState._productSkipped],
    ['الحساب الإعلاني', !!launchState.adAccountId],
    ['Facebook Page', !!launchState.pageId],
    ['Instagram placement + identity', igLine],
    ['Meta Pixel', !!launchState.pixelId],
    ['حدث التحويل', !!launchState.conversionEvent],
    ['المنصات', platformsArr.length > 0],
    ['الميزانية', launchState.budgetMode === 'CBO' ? egpToMinor(launchState.cboDailyBudget) > 0 : launchState.aboBudgets.every((a) => egpToMinor(a.dailyBudget) > 0)],
    ['استراتيجية عرض السعر', biddingLine],
    ['وضع التشغيل والجدولة', scheduleLine],
    ['Customer lifecycle', '🟢 All audiences (existing_customer_budget_percentage: 100)'],
    ['نصوص وروابط الحملات', launchState.campaigns.every((c) => c.name?.trim() && c.websiteUrl?.trim())],
    ['الفيديوهات والصور', videoLine],
  ];
  // Draft-saving never required videos (a draft can be saved incrementally
  // before any upload finishes) — only the non-video fields gate "حفظ
  // كمسودة". Full readiness (including videos) is the separate allReady
  // signal below, which is what an eventual Publish step will gate on.
  // Plain boolean rows gate normally; the string-rendered rows (videos,
  // Instagram identity, schedule, lifecycle) carry their own explicit
  // pass/fail booleans (videoReady/igOk/scheduleOk) ANDed in separately —
  // lifecycle has no gate since this wizard has no UI that could ever set
  // existing_customer_budget_percentage to anything but 100.
  const savable = checklist.filter(([, v]) => typeof v === 'boolean').every(([, v]) => v === true) && igOk && scheduleOk;
  const allReady = savable && videoReady;

  // Real persisted queue state, not frontend memory — the same rule the
  // Review video-readiness fix already established. A cheap single GET;
  // only becomes an ongoing poll once the queue is actually PUBLISHING.
  let queueProgress = null;
  if (launchState.savedJob && launchState.jobId) {
    try { queueProgress = await api.get(`/api/ai-media-buyer/launch/jobs/${launchState.jobId}/queue-status`); }
    catch { /* job might not exist yet server-side in some edge case — treat as no queue activity */ }
  }
  launchState.queueProgress = queueProgress;
  const jobStatus = queueProgress?.jobStatus || null;
  const isPublishing = jobStatus === 'PUBLISHING';
  const isComplete = jobStatus === 'COMPLETE';
  const isPartial = jobStatus === 'PARTIAL';
  const totalAdSets = launchState.campaigns.length * launchState.adSetsPerCampaign;
  const totalAds = totalAdSets * launchState.adsPerAdSet;

  let publishBtnLabel = '🚀 نشر الحملات';
  // Only gates on allReady now — a ready-but-not-yet-saved draft is auto-saved
  // the instant Publish is clicked (see the handler below), so a fully green
  // checklist is never blocked purely by forgetting to press "حفظ كمسودة" first.
  let publishBtnDisabled = !allReady || launchState.busy;
  if (isComplete) { publishBtnLabel = '✅ اكتمل النشر'; publishBtnDisabled = true; }
  else if (isPublishing) { publishBtnLabel = '⏳ جاري النشر…'; publishBtnDisabled = true; }
  else if (isPartial) { publishBtnLabel = '🔁 استئناف النشر'; publishBtnDisabled = !allReady || launchState.busy; }

  const rrow = (l, v, strong) => `<div><span class="rl">${l}</span><span class="rv"${strong ? ' style="font-weight:800;"' : ''}>${v}</span></div>`;
  const rcard = (icon, title, rows) => `<section class="lp-card lp-rcard"><h3 class="lp-card-h"><span class="lp-hico">${lucide(icon, 18)}</span>${title}</h3><div class="lp-rgrid">${rows.join('')}</div></section>`;
  const okCount = checklist.filter(([, v]) => (typeof v === 'boolean' ? v : !String(v).includes('🔴'))).length;
  body.innerHTML = `
    ${launchStepper()}
    ${launchStepHead(9)}
    <div class="lp-review amb-review">
      <div class="lp-rtop">
        ${rcard('package', 'المنتج والحساب', [
    rrow('المنتج', `${E(launchState.productName || (launchState._productSkipped ? 'هيتربط لاحقًا يدويًا' : '—'))}${launchState.storeName ? ` · ${E(launchState.storeName)}` : ''}`),
    rrow('الحساب الإعلاني', E(launchState.adAccountName || launchState.adAccountId)),
  ])}
        ${rcard('sliders', 'الكامبين والميزانية', [
    rrow('عدد الكامبينات', launchState.campaigns.length),
    rrow('نوع الميزانية', E(launchState.budgetMode)),
    rrow('Ad Sets لكل كامبين', launchState.adSetsPerCampaign),
    rrow('إعلانات لكل Ad Set', launchState.adsPerAdSet),
    rrow('إجمالي العناصر المتوقعة', `${launchState.campaigns.length} كامبين · ${launchState.campaigns.length * launchState.adSetsPerCampaign} Ad Set · ${launchState.campaigns.length * launchState.adSetsPerCampaign * launchState.adsPerAdSet} إعلان`),
    rrow('استراتيجية عرض السعر', launchState.biddingMode === 'BID_CAP' ? `Bid Cap — ${E(launchState.bidCapAmount)} جنيه` : 'تلقائي (بدون حد أقصى)'),
    rrow('إجمالي الميزانية اليومية المحددة', fmtEGP(exposure), true),
  ])}
        ${rcard('globe', 'المنصات والجمهور', [
    rrow('المنصات', platformsArr.map((p) => (p === 'facebook' ? 'فيسبوك' : 'إنستجرام')).join(' + ') || '—'),
    rrow('Facebook Page', E(launchState.pageName || '—')),
    rrow('Instagram', launchState.instagramId ? (launchState.instagramKind === 'PAGE_BACKED' ? '🟦 إنستجرام الصفحة نفسها (' + E(launchState.instagramUsername) + ')' : '@' + E(launchState.instagramUsername)) : (launchState.platforms.instagram ? '⚠️ بدون حساب مخصص (هوية الصفحة فقط)' : '—')),
    rrow('Meta Pixel', E(launchState.pixelName || '—')),
    rrow('حدث التحويل', E(LAUNCH_CONVERSION_EVENTS.find((c) => c.v === launchState.conversionEvent)?.l || launchState.conversionEvent)),
    ...(isAudienceMode(launchState.targeting.mode) ? [rrow('الجمهور', reviewText(launchState).mode), rrow('المستهدفين', reviewText(launchState).include), rrow('المستبعدين', reviewText(launchState).exclude), rrow('نوع الاستهداف', reviewText(launchState).kind)] : []),
    ...(isAudienceMode(launchState.targeting.mode) ? [] : [rrow('الجمهور', ['CUSTOM', 'SMART'].includes(launchState.targeting.mode) ? `${launchState.targeting.mode === 'SMART' ? '✨ ' : ''}${{ ALL: 'الكل', MALE: 'رجال', FEMALE: 'نساء' }[launchState.targeting.genders]} · ${launchState.targeting.ageMin}-${launchState.targeting.ageMax}` : 'Broad')]),
    ...(launchState.targeting.mode === 'SMART' && (launchState.targeting.interests || []).length ? [rrow('الاهتمامات', launchState.targeting.interests.map((i) => E(i.name)).join(' · '))] : []),
    rrow('المحافظات', (isAudienceMode(launchState.targeting.mode) || ['CUSTOM', 'SMART'].includes(launchState.targeting.mode)) && launchState.targeting.geoRegions?.length ? launchState.targeting.geoRegions.map((r) => E(r.name)).join(' + ') : 'مصر بالكامل'),
    rrow('المواضع', (isAudienceMode(launchState.targeting.mode) || ['CUSTOM', 'SMART'].includes(launchState.targeting.mode)) && launchState.targeting.placementsMode === 'FEED_ONLY' ? 'الفيد فقط' : 'تلقائي (Advantage+)'),
  ])}
        ${rcard('clock', 'التشغيل والنصوص', [
    rrow('وضع التشغيل', { NOW: 'تشغيل الآن', PAUSED_REVIEW: 'إنشاء متوقف للمراجعة', SCHEDULED: 'تشغيل في موعد محدد' }[launchState.launchMode]),
    rrow('البداية', launchState.startMode === 'NOW' ? 'فورًا (يفضل PAUSED)' : `${E(launchState.startDate)} ${E(launchState.startTime)} (القاهرة) — تفعيل تلقائي`),
    rrow('CTA', 'Order Now'),
    rrow('الفيديوهات والصور', E(videoLine)),
  ])}
      </div>

      <section class="lp-card">
        <h3 class="lp-card-h"><span class="lp-hico">${lucide('clipboard', 18)}</span>قائمة التحقق قبل النشر <small class="lp-badge ${allReady ? 'ok' : ''}">${okCount}/${checklist.length}</small></h3>
        <div class="lp-checklist">
          ${checklist.map(([label, v]) => { const pass = typeof v === 'boolean' ? v : !String(v).includes('🔴'); return `<div class="amb-derived-row lp-chk ${pass ? 'ok' : 'bad'}"><span class="lp-chkico">${lucide(pass ? 'check' : 'x', 13)}</span><span>${E(label)}</span><b>${typeof v === 'string' ? E(v) : (v ? '🟢' : '🔴')}</b></div>`; }).join('')}
        </div>
        <div class="lp-note ${allReady ? 'ok' : ''}" style="margin-top:12px">${allReady ? '✅ كل حاجة جاهزة — الطلب مكتمل الإعداد.' : '⏳ لسه في حاجات ناقصة قبل ما يبقى جاهز بالكامل (شوف القائمة فوق).'}</div>

        ${launchState.savedJob && !queueProgress ? `<div class="lp-note ok" style="margin-top:12px"><span>✅ اتحفظت المسودة بنجاح — رقم الطلب: <code>${E(launchState.savedJob.job_id)}</code> — الحالة: DRAFT</span></div>` : ''}

        <div id="ambLaunchQueueProgress">${launchQueueProgressHtml(queueProgress)}</div>

        ${isComplete ? `<div class="lp-note ok" style="margin-top:12px; display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
          <span>✅ اكتمل نشر هذا الطلب بالكامل. عايز تبدأ كامبين جديد مستقل؟</span>
          <button class="amb-btn primary sm" id="ambLaunchNewFromComplete">➕ إنشاء كامبين جديد</button>
        </div>` : ''}
      </section>

      <div class="amb-wizard-nav lp-nav">
        <button class="amb-btn ghost" id="ambLaunchBack">${lucide('arrowRight', 16)}<span>رجوع وتعديل</span></button>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="amb-btn primary" id="ambLaunchSaveDraft" ${savable && !launchState.busy && !jobStatus ? '' : 'disabled'}>💾 حفظ كمسودة</button>
          <button class="amb-btn ${isComplete ? '' : 'danger'}" id="ambLaunchPublish" ${publishBtnDisabled ? 'disabled' : ''} ${allReady || jobStatus ? '' : 'title="لازم كل عناصر قائمة التحقق تبقى 🟢 الأول"'}>${publishBtnLabel}</button>
        </div>
      </div>
    </div>`;

  launchWireQueueProgressControls($('ambLaunchQueueProgress'));
  const newFromComplete = $('ambLaunchNewFromComplete'); if (newFromComplete) newFromComplete.onclick = () => launchConfirmAndStartNew();
  $('ambLaunchBack').onclick = () => { launchStopQueuePolling(); launchState.step = 8; renderLaunchStep(); };
  const buildDraftPayload = () => ({
    jobId: launchState.jobId,
    productId: launchState.productId,
    adAccountId: launchState.adAccountId,
    adAccountName: launchState.adAccountName,
    pageId: launchState.pageId,
    pageName: launchState.pageName,
    instagramId: launchState.instagramId,
    instagramUsername: launchState.instagramUsername,
    instagramKind: launchState.instagramKind || null,
    objective: 'OUTCOME_SALES',
    budgetMode: launchState.budgetMode,
    pixelId: launchState.pixelId,
    pixelName: launchState.pixelName,
    conversionEvent: launchState.conversionEvent,
    perCampaignPixel: launchState.perCampaignPixel,
    platforms: platformsArr,
    adSetsPerCampaign: launchState.adSetsPerCampaign,
    adsPerAdSet: launchState.adsPerAdSet,
    campaignCount: launchState.campaigns.length,
    startMode: launchState.startMode,
    // Raw local date/time + the real ad account's own IANA timezone —
    // never a pre-converted UTC value. The backend is the sole
    // authoritative place this becomes a UTC instant (launchBuilder.js:
    // localWallClockToUtcDate), so a stale/wrong frontend conversion can
    // never reach Meta.
    startDate: launchState.startMode === 'SCHEDULED' ? launchState.startDate : null,
    startTime: launchState.startMode === 'SCHEDULED' ? launchState.startTime : null,
    timezone: launchState.adAccountTimezoneName || 'Africa/Cairo',
    launchMode: launchState.launchMode,
    bidding: launchState.biddingMode === 'BID_CAP'
      ? { mode: 'BID_CAP', bidCapMinor: egpToMinor(launchState.bidCapAmount) }
      : { mode: 'AUTOMATIC' },
    targeting: launchState.targeting,
    cta: 'ORDER_NOW',
    budget: launchState.budgetMode === 'CBO'
      ? { cbo: { dailyBudgetMinor: egpToMinor(launchState.cboDailyBudget) } }
      : { abo: { adSets: launchState.aboBudgets.map((a) => ({ dailyBudgetMinor: egpToMinor(a.dailyBudget) })) } },
    campaigns: launchState.campaigns.map((c) => ({ name: c.name, primaryText: c.primaryText, headline: c.headline, websiteUrl: c.websiteUrl, pixelId: launchState.perCampaignPixel ? c.pixelId : null })),
  });

  $('ambLaunchSaveDraft').onclick = async () => {
    if (!launchState.jobId) launchState.jobId = launchUUID();
    launchState.busy = true; renderLaunchStep();
    try {
      const job = await api.post('/api/ai-media-buyer/launch/jobs', buildDraftPayload());
      launchState.savedJob = job;
      UI.toast('✅ اتحفظت المسودة بنجاح.');
    } catch (e) {
      UI.toast(e.message, 'error');
    } finally {
      launchState.busy = false; renderLaunchStep();
    }
  };

  const publishBtn = $('ambLaunchPublish');
  if (publishBtn) publishBtn.onclick = async () => {
    // A fully green checklist is publishable even if "حفظ كمسودة" was never
    // pressed — the draft is saved automatically right here first (same
    // payload, same idempotent createDraftJob on the backend) so a real job
    // exists for /publish to act on. This was the actual bug behind
    // "why isn't Publish working" — allReady was true but savedJob was
    // still null, and the button gave no clue why it was disabled.
    if (!launchState.jobId) launchState.jobId = launchUUID();
    if (!launchState.savedJob) {
      launchState.busy = true; renderLaunchStep();
      try {
        launchState.savedJob = await api.post('/api/ai-media-buyer/launch/jobs', buildDraftPayload());
      } catch (e) {
        UI.toast(e.message, 'error');
        launchState.busy = false; renderLaunchStep();
        return;
      }
      launchState.busy = false;
    }
    const resuming = isPartial;
    const ok = await UI.confirmModal({
      title: resuming ? 'استئناف النشر' : 'تأكيد نشر الحملات',
      message: `${resuming ? 'هيتم استئناف النشر من حيث ما وصل، من غير ما يعيد إنشاء أي حاجة اتعملت فعلاً.<br>' : ''}
        هيتم إنشاء <b>${launchState.campaigns.length}</b> كامبين، <b>${totalAdSets}</b> Ad Set، <b>${totalAds}</b> إعلان — كلها <b>متوقفة (PAUSED)</b> على الحساب الإعلاني الحقيقي (${E(launchState.adAccountName || launchState.adAccountId)}).<br>
        الميزانية اليومية الإجمالية المُهيّأة: <b>${fmtEGP(exposure)}</b>.<br>
        ${launchState.campaigns.length > 1 ? 'كل كامبين هيبدأ بعد اكتمال اللي قبله بـ 5 دقايق تلقائيًا — تلقائي بالكامل من السيرفر، مش محتاج متابعة يدوية.<br>' : ''}
        الكامبينات لن تُفعَّل تلقائيًا — هتفضل PAUSED لحد ما تفعّلها إنت بنفسك من Meta Ads Manager. متابعة؟`,
      confirmLabel: resuming ? 'استئناف' : 'نشر الآن',
      danger: true,
    });
    if (!ok) return;
    launchState.busy = true; renderLaunchStep();
    try {
      await api.post(`/api/ai-media-buyer/launch/jobs/${launchState.jobId}/publish`, {});
      UI.toast(resuming ? '🔁 استؤنف طابور النشر.' : '🚀 بدأ طابور النشر — هتلاقي التقدم الفعلي هنا لحظة بلحظة.');
      launchStartQueuePolling();
    } catch (e) {
      UI.toast(e.message, 'error');
    } finally {
      launchState.busy = false; renderLaunchStep();
    }
  };

  if (isPublishing) launchStartQueuePolling(); else launchStopQueuePolling();
}

init();
