// ui-common.js — shared UI helpers: sidebar nav, formatting, badges, toasts,
// AND the Arabic translation layer for the whole app.
//
// IMPORTANT — why translation lives here and not in the logic files:
// analytics.js / profit.js / inventory.js / recommendation-engine.js return
// English status codes ('UP', 'CRITICAL', 'PROFITABLE'...) and a small set
// of English reason SENTENCES (e.g. "Health Score: 24/100"). Those exact
// strings are asserted on by the existing test suite (test-analytics.js,
// test-recommendation-engine.js), so changing them there would break
// tests that have nothing to do with language — and section 25 of the
// localization brief explicitly says internal code names may stay English.
// Every one of those codes/sentences is translated to Arabic ONLY here, at
// the point of rendering. No business-logic file is touched by this file.

// Minimal stroke-based line icons (Feather/Lucide-style), embedded inline —
// no external icon font/CDN, matching this project's zero-dependency rule.
// Purely decorative replacements for the old emoji icons; NAV_ITEMS' key/
// href/label are untouched, so nothing that reads them (role filtering,
// active-state matching, routing) is affected.
const ICON_PATHS = {
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/>',
  tasks: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  work: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  manager: '<path d="M2 20h20"/><path d="M4 20l1.5-11L9 14l3-9 3 9 3.5-5L20 20"/>',
  inventory: '<path d="M21 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v2"/><path d="M3 8l1.4 11.2A2 2 0 0 0 6.38 21h11.24a2 2 0 0 0 1.98-1.8L21 8"/><path d="M9 12h6"/>',
  productanalytics: '<path d="M3 3v18h18"/><rect x="7" y="11" width="3" height="6" rx="1"/><rect x="12" y="7" width="3" height="10" rx="1"/><rect x="17" y="13" width="3" height="4" rx="1"/>',
  campaigndelivery: '<path d="M3 17h2l3-8 4 6 3-10 3 12h3"/><path d="M3 21h18"/>',
  products: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
  entry: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/>',
  alerts: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  compare: '<path d="M8 3L4 7l4 4"/><path d="M4 7h16"/><path d="M16 21l4-4-4-4"/><path d="M20 17H4"/>',
  ranking: '<path d="M3 3v18h18"/><path d="M18.7 8l-5.1 5.2-3.4-3.4L4.5 15.6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.7.36 1.51.55 1.51 1.51z"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  test: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  easyorders: '<circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/>',
  lostorders: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M9 9l6 6M15 9l-6 6"/>',
  aiintel: '<path d="M12 2a4 4 0 0 0-4 4c0 1.5.8 2.8 2 3.5V12H8a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h1v2a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2v-2h1a2 2 0 0 0 2-2v-2a2 2 0 0 0-2-2h-2V9.5c1.2-.7 2-2 2-3.5a4 4 0 0 0-4-4z"/><circle cx="9" cy="14" r="0.5"/><circle cx="15" cy="14" r="0.5"/>',
  aimediabuyer: '<path d="M3 3v18h18"/><path d="M7 15l3-4 3 3 5-7"/><circle cx="7" cy="15" r="1.4"/><circle cx="21" cy="7" r="1.4"/>',
  productresearch: '<circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/>',
  customers: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  backuprecovery: '<path d="M12 2L4 6v6c0 5 3.5 9 8 10 4.5-1 8-5 8-10V6l-8-4z"/><path d="M9 12l2 2 4-4"/>',
  storeconnections: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
};

function navIcon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[name] || ''}</svg>`;
}

// Every page opens INSIDE the app shell (app.html), so a standalone page's own sidebar links go there too.
export const shellHref = (href) => `app.html#/${href}`;

export const NAV_ITEMS = [
  { key: 'dashboard', href: 'index.html', label: 'نظرة سريعة', icon: navIcon('dashboard') },
  { key: 'tasks', href: 'tasks.html', label: 'تاسكات اليوم', icon: navIcon('tasks') },
  { key: 'work', href: 'work.html', label: 'الشغل اللي هيتعمل', icon: navIcon('work') },
  { key: 'manager', href: 'manager.html', label: 'تحكم المدير', icon: navIcon('manager') },
  { key: 'inventory', href: 'inventory.html', label: 'إدارة المخزون', icon: navIcon('inventory') },
  { key: 'products', href: 'products.html', label: 'المنتجات', icon: navIcon('products') },
  { key: 'productanalytics', href: 'product-analytics.html', label: 'تحليل المنتجات', icon: navIcon('productanalytics') },
  { key: 'campaigndelivery', href: 'campaign-delivery.html', label: 'تسليم وربحية الحملات', icon: navIcon('campaigndelivery') },
  { key: 'entry', href: 'entry.html', label: 'إدخال الأوردرات', icon: navIcon('entry') },
  { key: 'easyorders', href: 'easy-orders.html', label: 'Easy Orders', icon: navIcon('easyorders') },
  { key: 'storeconnections', href: 'store-connections.html', label: 'ربط المتاجر', icon: navIcon('storeconnections') },
  { key: 'lostorders', href: 'lost-orders.html', label: 'الأوردرات المفقودة', icon: navIcon('lostorders'), badgeId: 'navLostOrdersBadge' },
  { key: 'customers', href: 'customers.html', label: 'قاعدة العملاء', icon: navIcon('customers') },
  { key: 'aiintel', href: 'ai-intelligence.html', label: 'AI Intelligence', icon: navIcon('aiintel') },
  { key: 'aimediabuyer', href: 'ai-media-buyer.html', label: 'AI Media Buyer', icon: navIcon('aimediabuyer') },
  { key: 'scalecenter', href: 'ai-media-buyer.html#scale', label: 'مركز التوسّع', icon: navIcon('ranking') }, // was a link to a page that does not exist (scale-center.html) — it is a section of AI Media Buyer
  { key: 'creativefactory', href: 'creative-factory.html', label: 'مصنع الكرياتيفات', icon: navIcon('aimediabuyer') },
  { key: 'productresearch', href: 'product-research.html', label: 'بحث المنتجات', icon: navIcon('productresearch') },
  { key: 'compare', href: 'compare.html', label: 'مقارنة المنتجات', icon: navIcon('compare') },
  { key: 'ranking', href: 'ranking.html', label: 'ترتيب الربحية', icon: navIcon('ranking') },
  { key: 'settings', href: 'settings.html', label: 'إعدادات النظام', icon: navIcon('settings') },
  { key: 'backuprecovery', href: 'backup-recovery.html', label: 'النسخ الاحتياطي والاسترجاع', icon: navIcon('backuprecovery') },
  { key: 'users', href: 'users.html', label: 'إدارة المستخدمين', icon: navIcon('users') },
  { key: 'setup', href: 'setup.html', label: 'إعداد الشركة والربط', icon: navIcon('settings') }, // multi-tenant: the setup wizard (shown only when the system runs as a platform)
  { key: 'platformadmin', href: 'platform-admin.html', label: 'إدارة المنصة', icon: navIcon('users') }, // platform owner only
  { key: 'test', href: 'test.html', label: 'اختبارات النظام', icon: navIcon('test') },
];

// Nav items hidden per role — 'manager'/'work' need MANAGER or ADMIN,
// 'settings' (holds the data-migration + integration controls) needs ADMIN.
const NAV_ROLE_REQUIREMENT = {
  productanalytics: ['ADMIN', 'MANAGER'],
  campaigndelivery: ['ADMIN', 'MANAGER'],
  manager: ['ADMIN', 'MANAGER'],
  work: ['ADMIN', 'MANAGER'],
  settings: ['ADMIN'],
  aiintel: ['ADMIN', 'MANAGER'],
  aimediabuyer: ['ADMIN', 'MANAGER'],
  creativefactory: ['ADMIN', 'MANAGER'],
  productresearch: ['ADMIN', 'MANAGER'],
  customers: ['ADMIN', 'MANAGER'],
  backuprecovery: ['ADMIN'],
  storeconnections: ['ADMIN'],
};

// 'users' (the approval queue + permissions editor) is stricter still —
// Owner-only, same as the backend's requireOwner gate in routes/users.js —
// a promoted-but-not-owner ADMIN should not see it either.
const OWNER_ONLY_NAV = new Set(['users']);

const ROLE_LABELS_AR = { ADMIN: 'مدير النظام', MANAGER: 'مدير', EMPLOYEE: 'موظف' };

/**
 * The brand + nav list + user footer markup — the ONE source of truth for
 * both the desktop `#sidebar` and the mobile nav drawer (built inside
 * `mountMobileChrome()` below), so the two can never drift out of sync.
 * `idSuffix` keeps element ids unique between the two renders (e.g.
 * `sidebarLogout` vs `sidebarLogout--drawer`) — badges use a
 * `data-badge-key` attribute instead of an id so a single lookup can update
 * both copies at once (see the `data-badge-key` query below).
 */
const COLLAPSE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>';

// The collapse toggle only makes sense on the real desktop sidebar — the
// mobile drawer (idSuffix === '--drawer') always shows fully when open, so
// it's omitted there rather than rendering a control with no effect.
function brandRowHtml(idSuffix) {
  const brand = `<div class="brand"><span>AI Media Buyer</span><small>مركز التحكم بالتجارة الإلكترونية</small></div>`;
  if (idSuffix) return brand;
  return `<div class="brand-row">${brand}<button type="button" id="sidebarCollapseToggle" class="sidebar-collapse-btn" aria-label="طي/فتح القائمة الجانبية" title="طي/فتح القائمة الجانبية">${COLLAPSE_ICON}</button></div>`;
}

function navBodyHtml(items, activeKey, user, idSuffix = '') {
  const navLinks = items
    .map(
      (i) =>
        `<a href="${shellHref(i.href)}" class="${i.key === activeKey ? 'active' : ''}">${i.icon} <span>${i.label}</span>${i.badgeId ? `<span class="nav-badge" data-badge-key="${i.badgeId}" style="display:none;"></span>` : ''}</a>`
    )
    .join('');

  if (!user) {
    return `
      ${brandRowHtml(idSuffix)}
      <nav>${navLinks}</nav>
    `;
  }

  return `
    ${brandRowHtml(idSuffix)}
    <nav>${navLinks}</nav>
    <div class="sidebar-user">
      <div class="sidebar-user-name">${escapeHtml(user.name)}</div>
      <div class="sidebar-user-role">${ROLE_LABELS_AR[user.role] || user.role}</div>
      <button type="button" id="sidebarLogout${idSuffix}" class="sidebar-logout-btn">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
        <span>تسجيل الخروج</span>
      </button>
    </div>
  `;
}

const SIDEBAR_COLLAPSE_KEY = 'sidebarCollapsed';

function wireSidebarCollapse() {
  const sidebar = document.getElementById('sidebar');
  const btn = document.getElementById('sidebarCollapseToggle');
  if (!sidebar || !btn) return;
  let collapsed = false;
  try { collapsed = localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === '1'; } catch { /* private-browsing guard */ }
  sidebar.classList.toggle('collapsed', collapsed);
  btn.onclick = () => {
    collapsed = !sidebar.classList.contains('collapsed');
    sidebar.classList.toggle('collapsed', collapsed);
    try { localStorage.setItem(SIDEBAR_COLLAPSE_KEY, collapsed ? '1' : '0'); } catch { /* private-browsing guard */ }
  };
}

const MORE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>';
const HAMBURGER_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg>';

// Bottom-nav short labels — only used in the condensed 5-slot mobile bar;
// the drawer/desktop sidebar keep each item's full existing label.
const BOTTOM_NAV_KEYS = ['dashboard', 'tasks', 'aiintel'];
const BOTTOM_NAV_LABELS = { dashboard: 'الرئيسية', tasks: 'تاسكات', aiintel: 'AI' };

function openMobileDrawer() {
  document.getElementById('mobileNavOverlay')?.classList.add('open');
}
function closeMobileDrawer() {
  document.getElementById('mobileNavOverlay')?.classList.remove('open');
}

/**
 * Mounts the mobile-only header, nav drawer, and bottom nav once per page
 * load (idempotent — same pattern as theme.js's mountThemeToggle: checks
 * for an existing element before creating). All three are inert on desktop
 * (see css/style.css's `.mobile-header`/`.mobile-bottom-nav { display:none }`
 * base rules) and only actually show up under the max-width:768px query.
 */
function mountMobileChrome(items, activeKey, user) {
  if (!document.getElementById('mobileHeader')) {
    document.body.insertAdjacentHTML(
      'beforeend',
      `<div class="mobile-header" id="mobileHeader">
        <div class="mobile-header-title">AI Media Buyer</div>
        <button type="button" class="mobile-hamburger-btn" id="mobileHamburgerBtn" aria-label="القائمة">${HAMBURGER_ICON}</button>
      </div>
      <div class="drawer-overlay" id="mobileNavOverlay">
        <div class="drawer-panel" id="mobileNavPanel">
          <div class="drawer-header">
            <div class="drawer-title">القائمة</div>
            <button type="button" class="drawer-close" id="mobileNavCloseBtn">✕</button>
          </div>
          <div class="sidebar mobile-nav-inner" id="mobileNavBody"></div>
        </div>
      </div>
      <nav class="mobile-bottom-nav" id="mobileBottomNav"></nav>`
    );

    document.getElementById('mobileHamburgerBtn').addEventListener('click', openMobileDrawer);
    document.getElementById('mobileNavCloseBtn').addEventListener('click', closeMobileDrawer);
    document.getElementById('mobileNavOverlay').addEventListener('click', (e) => {
      if (e.target.id === 'mobileNavOverlay') closeMobileDrawer();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeMobileDrawer();
    });
  }

  document.getElementById('mobileNavBody').innerHTML = navBodyHtml(items, activeKey, user, '--drawer');
  document.getElementById('mobileNavPanel').querySelector('#sidebarLogout--drawer')?.addEventListener('click', logout);

  const bottomItems = BOTTOM_NAV_KEYS.map((key) => items.find((i) => i.key === key)).filter(Boolean);
  const isOnBottomItem = bottomItems.some((i) => i.key === activeKey);
  document.getElementById('mobileBottomNav').innerHTML =
    bottomItems
      .map((i) => `<a href="${shellHref(i.href)}" class="mobile-bottom-nav-item ${i.key === activeKey ? 'active' : ''}">${i.icon}<span>${BOTTOM_NAV_LABELS[i.key]}</span></a>`)
      .join('') +
    `<button type="button" class="mobile-bottom-nav-item ${!isOnBottomItem ? 'active' : ''}" id="mobileMoreBtn">${MORE_ICON}<span>المزيد</span></button>`;
  document.getElementById('mobileMoreBtn').addEventListener('click', openMobileDrawer);
}

/**
 * Mobile-only hamburger header + off-canvas drawer for pages that use their
 * OWN sidebar element instead of NAV_ITEMS/renderSidebar — the "AMB family"
 * (#ambNav: AI Media Buyer, Product Marketing Center, Easy Orders Catalog
 * Sync) and Creative Factory (#cfNav), which each style their own sidebar
 * class differently (css/amb.css / css/creative-factory.css) but all need
 * the identical mobile trigger. Reuses the EXISTING .mobile-header/
 * .mobile-hamburger-btn CSS classes (already defined in css/style.css,
 * already loaded by every one of these pages) — no new header CSS needed.
 * The nav element itself becomes the drawer panel via that page's own CSS
 * (a `#<navId>.open { transform: translateX(0) }` rule); this function only
 * toggles the open state. Idempotent (safe to call once per page load).
 * Deliberately uses its OWN overlay id (#ambNavOverlay) rather than
 * #ambDrawerOverlay/#cfDrawerOverlay, which ai-media-buyer.js/
 * creative-factory.js already use for a real, unrelated detail-drawer
 * feature — reusing either would conflict with that.
 */
export function mountAmbMobileNav(title, navId = 'ambNav') {
  if (!document.getElementById('ambMobileHeader')) {
    document.body.insertAdjacentHTML(
      'beforeend',
      `<div class="mobile-header" id="ambMobileHeader">
        <div class="mobile-header-title" id="ambMobileHeaderTitle"></div>
        <button type="button" class="mobile-hamburger-btn" id="ambHamburgerBtn" aria-label="القائمة">${HAMBURGER_ICON}</button>
      </div>
      <div class="drawer-overlay" id="ambNavOverlay"></div>`
    );
  }
  document.getElementById('ambMobileHeaderTitle').textContent = title;
  const nav = document.getElementById(navId);
  const overlay = document.getElementById('ambNavOverlay');
  const open = () => { nav?.classList.add('open'); overlay.classList.add('open'); };
  const close = () => { nav?.classList.remove('open'); overlay.classList.remove('open'); };
  const hamburger = document.getElementById('ambHamburgerBtn');
  hamburger.onclick = open; // reassign rather than addEventListener — safe if this is ever called twice on the same page
  overlay.onclick = close;
  nav?.addEventListener('click', (e) => { if (e.target.closest('a, button')) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  mountAssistantBubble();
}

/**
 * Renders the sidebar nav AND fetches the current logged-in user (async —
 * callers don't need to await it, the sidebar just fills in a moment
 * later). This is also what keeps every page protected: if nobody is
 * logged in, the /api/auth/me call 401s and api-client.js's global
 * 401-handler redirects to login.html automatically — no separate
 * per-page auth guard needed.
 */
export async function renderSidebar(activeKey) {
  const el = document.getElementById('sidebar');
  if (!el) return;

  const { api } = await import('./api-client.js');
  let user;
  try {
    user = await api.get('/api/auth/me');
  } catch {
    // No backend reachable from this origin (e.g. a legacy static-only page
    // opened just for its own local tools) — never let this become an
    // unhandled rejection that blocks the calling page's init(); just show
    // every nav item with no user footer instead of crashing.
    el.innerHTML = navBodyHtml(NAV_ITEMS, activeKey, null);
    mountMobileChrome(NAV_ITEMS, activeKey, null);
    wireSidebarCollapse();
    const { mountThemeToggle } = await import('./theme.js');
    mountThemeToggle();
    mountAssistantBubble();
    return;
  }

  const visibleItems = NAV_ITEMS.filter((i) => {
    if (OWNER_ONLY_NAV.has(i.key)) return !!user.is_owner;
    if (i.key === 'setup') return !!user.workspace && user.role === 'ADMIN';
    if (i.key === 'platformadmin') return !!user.workspace?.platformAdmin;
    const allowedRoles = NAV_ROLE_REQUIREMENT[i.key];
    return !allowedRoles || allowedRoles.includes(user.role);
  });

  el.innerHTML = navBodyHtml(visibleItems, activeKey, user);
  mountMobileChrome(visibleItems, activeKey, user);
  wireSidebarCollapse();
  const { mountThemeToggle } = await import('./theme.js');
  mountThemeToggle();

  document.getElementById('sidebarLogout')?.addEventListener('click', logout);

  if (visibleItems.some((i) => i.badgeId === 'navLostOrdersBadge')) {
    try {
      const { count } = await api.get('/api/lost-orders/new-count');
      const badges = document.querySelectorAll('[data-badge-key="navLostOrdersBadge"]');
      if (count > 0) {
        badges.forEach((badge) => {
          badge.textContent = count;
          badge.style.display = '';
        });
      }
    } catch {
      // Non-critical — the sidebar itself already rendered successfully; a failed badge count just stays hidden.
    }
  }

  mountAssistantBubble();
}

/**
 * Small themed yes/no dialog (dynamically mounted — no per-page HTML
 * needed, unlike the existing inline task/permissions modals). Resolves
 * `true` on confirm, `false` on cancel/Escape/backdrop click.
 */
/** Dialog text is escaped, except the bare formatting tags callers write (<b>, <strong>, <code>, <br> — no attributes). A value a caller already escaped is not escaped twice. */
const modalHtml = (message) => escapeHtml(message)
  .replace(/&lt;(\/?(?:b|strong|code)|br\s*\/?)&gt;/g, '<$1>')
  .replace(/&amp;(amp|lt|gt|quot|#39);/g, '&$1;');
export function confirmModal({ title = '', message = '', confirmLabel = 'تأكيد', cancelLabel = 'إلغاء', danger = false } = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-modal-overlay';
    overlay.innerHTML = `
      <div class="card confirm-modal-card">
        ${title ? `<div class="section-title" style="margin-top:0;">${escapeHtml(title)}</div>` : ''}
        <p class="muted" style="margin:0 0 18px;white-space:pre-line;">${modalHtml(message)}</p>
        <div class="toolbar" style="justify-content:flex-end;">
          <button type="button" class="btn secondary" data-action="cancel">${escapeHtml(cancelLabel)}</button>
          <button type="button" class="btn ${danger ? 'danger' : ''}" data-action="confirm">${escapeHtml(confirmLabel)}</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    const close = (result) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    function onKey(e) {
      if (e.key === 'Escape') close(false);
    }
    overlay.querySelector('[data-action="cancel"]').onclick = () => close(false);
    overlay.querySelector('[data-action="confirm"]').onclick = () => close(true);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(false); });
    document.addEventListener('keydown', onKey);
  });
}

/**
 * The one place logout actually happens — called from the sidebar button
 * AND the Settings → الحساب section, so both stay in sync automatically.
 * Confirms first (spec: "Confirmation Dialog قبل الخروج"), then hits the
 * real /api/auth/logout endpoint (clears the httpOnly session cookie
 * server-side) before redirecting — never just a client-side redirect.
 */
export async function logout() {
  const ok = await confirmModal({
    title: '🚪 تسجيل الخروج',
    message: 'هل أنت متأكد أنك تريد تسجيل الخروج؟',
    confirmLabel: 'تسجيل الخروج',
    cancelLabel: 'إلغاء',
    danger: true,
  });
  if (!ok) return;
  const { api } = await import('./api-client.js');
  await api.post('/api/auth/logout');
  location.href = 'login.html';
}

// ---------------------------------------------------------------------------
// Stat tiles — one shared renderer for the `.stat-tile` cards used across
// manager.js/work.js/inventory-page.js/product-details.js/tasks.js. Most of
// those labels already carry a hand-chosen leading emoji (e.g. "⏳ متبقي") —
// this pulls that same emoji into the new `.stat-tile-icon` box instead of
// inventing a new icon-lookup table, so the icon is still 100% real,
// already-existing information, just repositioned. Labels with no leading
// emoji simply render without an icon box (never a fabricated one).
// ---------------------------------------------------------------------------

const LEADING_EMOJI_RE = /^(\p{Extended_Pictographic}️?)\s*/u;

/** @param {string} label @param {string|number} value @param {{colorClass?:string, fontSize?:string}} [opts] */
export function statTile(label, value, opts = {}) {
  const match = label.match(LEADING_EMOJI_RE);
  const icon = match ? match[1] : null;
  const text = match ? label.slice(match[0].length) : label;
  const valueStyle = opts.fontSize ? ` style="font-size:${opts.fontSize}"` : '';
  return `<div class="stat-tile">
    ${icon ? `<div class="stat-tile-icon">${icon}</div>` : ''}
    <div class="label">${text}</div>
    <div class="value${opts.colorClass ? ' ' + opts.colorClass : ''}"${valueStyle}>${value}</div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function fmtNum(n, decimals = 0) {
  if (n === null || n === undefined || Number.isNaN(n)) return '<span class="no-data">لا توجد بيانات كافية</span>';
  return n.toFixed(decimals);
}

export function fmtAvg(n) {
  if (n === null || n === undefined) return '<span class="no-data">—</span>';
  return n.toFixed(1);
}

export function fmtPct(n, decimals = 1) {
  if (n === null || n === undefined || Number.isNaN(n)) return '<span class="faint">—</span>';
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toFixed(decimals)}%`;
}

export function fmtChangeAbs(n) {
  if (n === null || n === undefined) return '—';
  if (n > 0) return `+${n}`;
  return `${n}`;
}

/** Money amounts, always with the جنيه unit so a bare number is never ambiguous. */
export function fmtCurrency(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return '<span class="no-data">البيانات غير متوفرة</span>';
  const sign = n < 0 ? '-' : '';
  return `${sign}${Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 0 })} جنيه`;
}

export function escapeHtml(s) {
  const div = document.createElement('div');
  div.textContent = s ?? '';
  return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;'); // quotes too: the result is also used inside HTML attributes (href / value / title)
}

// ---------------------------------------------------------------------------
// 🤖 مساعد الميديا باير — thin re-exports so every page can reach the
// floating assistant bubble (js/assistant.js) through the same ui-common.js
// import it already has, without every page needing its own import of
// assistant.js. Dynamically imported (like theme.js above) so a page that
// never calls these never pays for the extra module.
// ---------------------------------------------------------------------------
export async function setAssistantContext(ctx) {
  const mod = await import('./assistant.js');
  mod.setAssistantContext(ctx);
}
export async function getAssistantContext() {
  const mod = await import('./assistant.js');
  return mod.getAssistantContext();
}
export async function openAssistant(opts) {
  const mod = await import('./assistant.js');
  mod.openAssistant(opts);
}
export async function mountAssistantBubble() {
  const mod = await import('./assistant.js');
  mod.mountAssistantBubble();
}

// ---------------------------------------------------------------------------
// Status / Recommendation / Health visuals — Arabic display text, English
// `status`/`type` code kept as the CSS class so styling stays keyed off the
// stable internal code even though the visible label is Arabic.
// ---------------------------------------------------------------------------

const STATUS_LABELS = {
  UP: { text: '🟢 أداء جيد', color: 'green' },
  STABLE: { text: '➖ مستقر', color: 'gray' },
  DOWN: { text: '🟡 يحتاج متابعة', color: 'yellow' },
  CRITICAL: { text: '🚨 يحتاج تدخل عاجل', color: 'red' },
  NEW: { text: '🆕 منتج جديد', color: 'gray' },
  NO_DATA: { text: 'لا توجد بيانات كافية', color: 'gray' },
};

export function statusBadge(status) {
  const meta = STATUS_LABELS[status] || STATUS_LABELS.NO_DATA;
  return `<span class="badge ${meta.color}">${meta.text}</span>`;
}

const REC_LABELS = {
  KEEP: '🟢 أداء جيد',
  NORMAL: '🟢 أداء جيد',
  WATCH: '🟡 يحتاج متابعة',
  SCALE: '🔥 فرصة للتوسع',
  FIX: '🔧 يحتاج تحسين',
  EXIT: '⛔ مرشح للإيقاف',
  RESTOCK: '📦 يحتاج إعادة طلب',
  NEW: '🆕 منتج جديد',
};

export function recPill(type) {
  return `<span class="rec-pill ${type}">${REC_LABELS[type] || type}</span>`;
}

/** Free-text recommendation call-to-action, one per V2 recommendation type. */
export function recActionText(type) {
  const texts = {
    SCALE: 'فكّر في زيادة الميزانية الإعلانية تدريجيًا.',
    WATCH: 'تابع الأداء خلال الـ24–48 ساعة القادمة.',
    FIX: 'راجع المحتوى الإعلاني والعرض والجمهور المستهدف قبل زيادة الإنفاق.',
    EXIT: 'فكّر في إيقاف هذا المنتج.',
    RESTOCK: 'أعد طلب المخزون فورًا.',
    NORMAL: 'الأداء طبيعي — استمر في المتابعة الدورية.',
    NEW: 'منتج جديد — لسه مبقاش عنده بيانات كافية لقرار واضح.',
  };
  return texts[type] || '';
}

export function cpaStatusBadge(status) {
  if (status === 'PROFITABLE') return '<span class="badge green">🟢 تكلفة الأوردر مناسبة</span>';
  if (status === 'UNPROFITABLE') return '<span class="badge red">🔴 تكلفة الأوردر مرتفعة جدًا</span>';
  return '<span class="badge gray">البيانات غير متوفرة</span>';
}

export function stockStatusBadge(status, daysRemaining) {
  const days = daysRemaining !== null && daysRemaining !== undefined ? `(${daysRemaining.toFixed(1)} يوم متبقي)` : '';
  if (status === 'CRITICAL') return `<span class="badge red">🚨 يحتاج إعادة طلب فورًا ${days}</span>`;
  if (status === 'LOW') return `<span class="badge yellow">⚠️ مخزون منخفض ${days}</span>`;
  if (status === 'OK') return `<span class="badge green">🟢 المخزون كافٍ ${days}</span>`;
  return '<span class="badge gray">غير متتبَّع</span>';
}

export function healthColor(score) {
  if (score >= 80) return 'green';
  if (score >= 60) return 'green';
  if (score >= 40) return 'yellow';
  return 'red';
}

export function healthBar(score) {
  const color = healthColor(score);
  const varColor = color === 'green' ? 'var(--green)' : color === 'yellow' ? 'var(--yellow)' : 'var(--red)';
  return `<span class="health-bar-track"><span class="health-bar-fill" style="width:${score}%; background:${varColor}"></span></span> <span class="mono">${score}</span>`;
}

/** Translates analytics.js's health.label / recommendation-engine.js's productScore label ('Excellent', '🔥 Excellent', 'Good', ...) to Arabic. */
const SCORE_LABELS_AR = {
  Excellent: '🔥 ممتاز',
  Good: '🟢 جيد',
  Watch: '🟡 يحتاج متابعة',
  Danger: '🔴 خطر',
  'Exit Candidate': '⛔ مرشح للإيقاف',
};

export function scoreLabelAr(label) {
  const stripped = (label || '').replace(/^[^\p{L}]*/u, '').trim(); // drop any leading emoji
  return SCORE_LABELS_AR[stripped] || label;
}

const TREND_LABELS_AR = {
  STRONG_UP: '📈 اتجاه صاعد بقوة',
  STRONG_DOWN: '📉 اتجاه هابط بقوة',
  VOLATILE: '↔️ أداء متذبذب',
  STABLE: '➖ مستقر',
  INSUFFICIENT: '🆕 لا توجد بيانات كافية',
};

export function trendLabel(trend) {
  return TREND_LABELS_AR[trend.code] || `${trend.icon} ${trend.label}`;
}

/**
 * Translates the finite, known set of English reason sentences produced by
 * analytics.js's recommend() and recommendation-engine.js's
 * buildRecommendationV2() into natural Arabic, preserving embedded numbers.
 * Anything unrecognized is returned as-is rather than silently dropped —
 * that closed set is fully covered below and exercised by the test data,
 * so the fallback should never actually trigger in practice.
 */
export function translateReason(text) {
  const rules = [
    [/^Not enough data for reliable trend analysis\.$/, () => 'لا توجد بيانات كافية لتحليل الأداء بشكل موثوق.'],
    [/^(\d+) days declining$/, (m) => `الأداء بيتراجع من ${m[1]} يوم متتالي`],
    [/^(\d+)D performance: (-?[\d.]+)%$/, (m) => `الأداء خلال آخر ${m[1]} أيام: ${m[2]}% عن المعدل الطبيعي`],
    [/^Health Score: (\d+)\/100$/, (m) => `تقييم حالة المنتج: ${m[1]} من 100`],
    [/^Orders below normal$/, () => 'عدد الأوردرات أقل من الطبيعي'],
    [/^Strong upward trend$/, () => 'اتجاه صاعد بقوة'],
    [/^Orders above baseline$/, () => 'الأوردرات أعلى من المعدل الطبيعي'],
    [/^Consistent performance$/, () => 'أداء ثابت ومستقر'],
    [/^Performance below normal — monitor closely$/, () => 'الأداء أقل من الطبيعي — يحتاج متابعة عن قرب'],
    [/^Performance within normal range$/, () => 'الأداء ضمن المعدل الطبيعي'],
    [/^Losing (-?[\d.]+) per order at current CPA/, (m) => `المنتج بيخسر ${Math.abs(m[1])} جنيه في كل أوردر عند تكلفة الأوردر الحالية — راجع الربحية قبل زيادة الميزانية`],
    [/^Profitable: \+?(-?[\d.]+) per order$/, (m) => `المنتج مربح: +${m[1]} جنيه لكل أوردر`],
    [/^Currently unprofitable: (-?[\d.]+) per order at current CPA$/, (m) => `المنتج غير مربح حاليًا: خسارة ${Math.abs(m[1])} جنيه لكل أوردر عند تكلفة الأوردر الحالية`],
    [/^Still profitable despite the decline — review before exiting$/, () => 'لا يزال مربحًا رغم التراجع — راجعه قبل اتخاذ قرار الإيقاف'],
    [/^Profit: Negative$/, () => 'الربح: خسارة'],
    [/^Profit: \+?(-?[\d.]+)\/order$/, (m) => `الربح: ${Number(m[1]) >= 0 ? '+' : ''}${m[1]} جنيه لكل أوردر`],
    [/^Only ([\d.]+) days of stock left$/, (m) => `متبقٍ ${m[1]} يوم فقط من المخزون`],
  ];
  for (const [pattern, toArabic] of rules) {
    const m = text.match(pattern);
    if (m) return toArabic(m);
  }
  return text;
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

export function toast(message, type = 'success') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

/**
 * Product Score circle (spec sections 1-2) — `result` is a
 * calculateProductScore() (product-score.js) return value. Click target
 * only; the caller wires the actual click handler (see score-modal.js).
 */
export function scoreCircleHtml(result, size = 'md') {
  const dim = size === 'sm' ? 34 : 56;
  const fontSize = size === 'sm' ? 12 : 18;
  const display = result.score === null ? '—' : result.score;
  return `
    <div class="score-circle-wrap" data-score-trigger>
      <div class="score-circle ${result.color}" style="width:${dim}px; height:${dim}px; font-size:${fontSize}px;">${display}</div>
      ${size === 'sm' ? '' : `<div class="score-circle-label">${result.label}</div>`}
    </div>`;
}

export function productLink(id) {
  return `product.html?id=${id}`;
}

export function qs(name) {
  return new URLSearchParams(window.location.search).get(name);
}
