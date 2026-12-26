// Per-account access control («صلاحيات التابات») — the owner decides, for every other account, what each tab / part of a tab shows.
// Stored in User.permissions.access = { tabs: { <tabKey>: 'hidden' | 'view' } }. A tab that is not listed is «full» (= exactly what the account could do before),
// so an account nobody has edited is not affected at all. This layer only RESTRICTS: the role rules (requireRole) still apply on top of it.
// The owner is never restricted.

export const LEVELS = ['full', 'view', 'hidden'];

const t = (key, label, extra = {}) => ({ key, label, ...extra });
const MANAGERS = ['ADMIN', 'MANAGER'];
const ADMINS = ['ADMIN'];

/** The tabs the owner can control, in menu order. `roles` = which roles the system already requires for the tab (shown in the panel as a note). `parts` = blocks inside a tab. */
export const TAB_GROUPS = [
  { label: 'الرئيسية', tabs: [
    t('dashboard', 'نظرة سريعة', { parts: [
      t('dashboard.accounts', 'الحسابات الإعلانية (الصرف والكوست والرصيد)', { noView: true }),
      t('dashboard.total', '📊 الإجمالي لكل الحسابات (الصرف والأوردرات والكوست)', { noView: true }),
      t('dashboard.orders', 'أوردرات كل يوم', { noView: true }),
      t('dashboard.compare', '🔎 قارن منتج بين الحسابات', { noView: true }),
      t('dashboard.buyers', 'اللي اتعمل — حسب الميديا باير', { noView: true }),
      t('dashboard.profit', 'كسبان ولا خسران؟ (الأرباح)', { noView: true }),
    ] }),
    t('tasks', 'تاسكات اليوم'),
  ] },
  { label: 'الأوردرات والعملاء', tabs: [
    t('entry', 'إدخال الأوردرات'), t('easyorders', 'Easy Orders'), t('lostorders', 'الأوردرات المفقودة'),
    t('storeconnections', 'ربط المتاجر', { roles: ADMINS }), t('customers', 'قاعدة العملاء', { roles: MANAGERS }),
  ] },
  { label: 'المنتجات والمخزون', tabs: [
    t('products', 'المنتجات'), t('productanalytics', 'تحليل المنتجات (بتتقفل لو الأرباح أو الإجمالي مخفيين)', { roles: MANAGERS }), t('campaigndelivery', 'تسليم وربحية الحملات (بتتقفل لو الأرباح أو الإجمالي مخفيين)', { roles: MANAGERS }), t('inventory', 'إدارة المخزون'), t('compare', 'مقارنة المنتجات'), t('ranking', 'ترتيب الربحية'), t('productresearch', 'بحث المنتجات', { roles: MANAGERS }),
  ] },
  { label: 'الإعلانات والذكاء الاصطناعي', tabs: [
    t('aimediabuyer', 'AI Media Buyer', { roles: MANAGERS, parts: [
      t('amb:home', 'الرئيسية'), t('amb:campaigns', 'أداء الإعلانات'), t('amb:products', 'منتجات الإعلانات'), t('amb:plan', 'القرارات الذكية'),
      t('amb:decisions', 'AI Targeting & Creative'), t('amb:scale', 'مركز التوسّع'), t('amb:operator', 'AI Operator'), t('amb:winners', 'الأبطال'),
      t('amb:medialib', 'مكتبة الكرياتيفات'), t('amb:clone', 'استنساخ وجدولة'), t('amb:launch', 'رفع الكامبين'), t('amb:smart', 'Smart Campaign'),
      t('amb:tiktok', 'تيك توك'), t('amb:pages', 'صفحة المنتج'), t('amb:tasks', 'مهام الإعلانات'), t('amb:history', 'التقارير'), t('amb:settings', 'إعدادات الإعلانات'),
    ] }),
    t('aiintel', 'AI Intelligence', { roles: MANAGERS }), t('pmc', 'مركز التسويق الذكي', { roles: MANAGERS }), t('creativefactory', 'مصنع الكرياتيف', { roles: MANAGERS }),
  ] },
  { label: 'الفريق والإدارة', tabs: [t('work', 'الشغل اللي هيتعمل', { roles: MANAGERS }), t('manager', 'تحكم المدير', { roles: MANAGERS })] },
  { label: 'النظام', tabs: [
    t('settings', 'الإعدادات', { roles: ADMINS }), t('backuprecovery', 'النسخ الاحتياطي', { roles: ADMINS }), t('aiusage', 'استهلاك الذكاء الاصطناعي', { roles: ADMINS }), t('test', 'صفحة الاختبار'),
  ] },
];

const ALL = TAB_GROUPS.flatMap((g) => g.tabs.flatMap((x) => [x, ...(x.parts || []).map((p) => ({ ...p, parent: x.key, roles: x.roles }))]));
export const TAB_KEYS = new Set(ALL.map((x) => x.key));
const ROLES_OF = new Map(ALL.filter((x) => x.roles).map((x) => [x.key, x.roles]));
const PARENT = new Map(ALL.filter((x) => x.parent).map((x) => [x.key, x.parent]));

/** Keeps only known tabs with a restricting level. Anything else (unknown key, «full», junk) is dropped. */
export function sanitizeAccess(input) {
  const tabs = {};
  const src = input && typeof input === 'object' && input.tabs && typeof input.tabs === 'object' ? input.tabs : {};
  for (const [k, v] of Object.entries(src)) if (TAB_KEYS.has(k) && (v === 'hidden' || v === 'view')) tabs[k] = v;
  return { tabs };
}

// a page that repeats numbers the owner can hide elsewhere is closed with them: it must never be a way around that choice
const CLOSED_WITH = { productanalytics: ['dashboard.profit', 'dashboard.orders', 'dashboard.total'], campaigndelivery: ['dashboard.profit', 'dashboard.orders', 'dashboard.total'] };

/** 'full' | 'view' | 'hidden' for one tab of one account. A part is never more open than its tab. */
export function levelFor(user, key) {
  if (!user || user.is_owner) return 'full';
  const tabs = user.permissions?.access?.tabs || {};
  if (CLOSED_WITH[key]?.some((k) => levelFor(user, k) === 'hidden')) return 'hidden';
  const own = tabs[key] || 'full';
  const up = PARENT.has(key) ? (tabs[PARENT.get(key)] || 'full') : 'full';
  const rank = { full: 0, view: 1, hidden: 2 };
  return rank[own] >= rank[up] ? own : up;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Which tabs each API belongs to. A request passes when AT LEAST ONE of its tabs allows it. The first matching row wins. Paths that match no row are shared
// infrastructure (login, the basic product / order data every page reads, …) and are left alone.
//   read: true  → reading is restricted too.   read: false → only writing is restricted (the data is shared between several screens).
const AMB_ALL = ['amb:home', 'amb:campaigns', 'amb:products', 'amb:plan', 'amb:decisions', 'amb:scale', 'amb:operator', 'amb:winners', 'amb:medialib', 'amb:clone', 'amb:launch', 'amb:smart', 'amb:tiktok', 'amb:pages', 'amb:tasks', 'amb:history', 'amb:settings'];
const amb = (path, tabs, read = true) => ({ re: new RegExp(`^/api/ai-media-buyer/${path}(/|$)`), tabs, read });
const api = (path, tabs, read = true) => ({ re: new RegExp(`^/api/${path}(/|$)`), tabs, read });

export const API_RULES = [
  // the home page's own cards
  amb('accounts-today', ['dashboard.accounts']),
  amb('orders-by-day', ['dashboard.orders']),
  amb('product-compare', ['dashboard.compare']),
  amb('buyer-activity', ['dashboard.buyers']),
  amb('(product-profit|top-products-today)', ['dashboard.profit']),
  // AI Media Buyer sections
  amb('(launch|targeting)', ['amb:launch', 'amb:smart']),
  amb('(clone|schedules)', ['amb:clone']),
  amb('media-library', ['amb:medialib', 'amb:launch']),
  amb('scale', ['amb:scale']),
  amb('winners', ['amb:winners', 'amb:scale', 'amb:home']),
  amb('(decision-center|recommendations|product-decision)', ['amb:plan', 'amb:home', 'amb:products', 'amb:campaigns']),
  amb('creative-analysis', ['amb:decisions', 'amb:winners', 'amb:products']),
  amb('execution-history', ['amb:history', 'amb:home']),
  amb('mapping', ['amb:products', 'amb:settings']),
  amb('settings', ['amb:settings'], false),
  amb('(view-accounts|product-images|catalog-products)', AMB_ALL, false),
  amb('(overview|alerts|sync|hierarchy|campaigns|products)', AMB_ALL),
  api('ai-media-buyer', AMB_ALL),
  api('operator-v2', ['amb:operator']),
  api('operator', ['amb:operator']),
  api('(scale-center|auto-scale)', ['amb:scale']),
  api('amb-tiktok', ['amb:tiktok']),
  api('amb-media/pages', ['amb:pages']),
  api('amb-media/keys', ['settings', 'amb:settings', 'amb:launch']),
  api('amb-media', ['amb:launch', 'amb:smart', 'amb:pages']),
  api('product-strategy', ['amb:decisions', 'amb:smart', 'amb:launch']),
  // other tabs
  api('lost-orders/new-count', ['lostorders'], false),
  api('lost-orders', ['lostorders']),
  api('customers', ['customers']),
  api('easyorders/import', ['storeconnections', 'easyorders']),
  api('easyorders', ['easyorders', 'storeconnections']),
  api('product-marketing', ['pmc', 'easyorders', 'storeconnections']),
  api('(product-research|winner-products)', ['productresearch']),
  api('creative-factory', ['creativefactory']),
  api('product-analytics', ['productanalytics']),
  api('campaign-delivery', ['campaigndelivery']),
  api('ai-intelligence', ['aiintel', 'manager', 'work']),
  api('daily-tasks', ['tasks']),
  api('ai-usage', ['aiusage']),
  api('backup-status', ['backuprecovery']),
  api('admin', ['settings']),
  api('meta', ['aiintel', 'aimediabuyer'], false),
  // shared basic data: every screen reads it, so only changing it is restricted
  api('orders', ['entry'], false), // changing them belongs to the screen that owns them
  api('products', ['products'], false),
  api('inventory', ['inventory'], false),
  api('tasks', ['tasks', 'manager', 'work'], false),
  api('settings', ['settings'], false),
];

const ARABIC_HIDDEN = 'الصفحة دي مش متاحة لحسابك. كلّم صاحب النظام لو محتاجها.';
const ARABIC_VIEW = 'حسابك «مشاهدة بس» في الجزء ده — مينفعش تعدّل أو تنفّذ.';

/** null = allowed, otherwise { code, message }. `path` is the URL path without the query string. */
export function checkRequest(user, method, path) {
  if (!user || user.is_owner) return null;
  const tabs = user.permissions?.access?.tabs;
  if (!tabs || !Object.keys(tabs).length) return null; // nobody restricted this account
  const clean = String(path || '').toLowerCase().replace(/\/{2,}/g, '/'); // Express routes are case-insensitive
  const rule = API_RULES.find((r) => r.re.test(clean));
  if (!rule) return null;
  const reading = ['GET', 'HEAD', 'OPTIONS'].includes(String(method).toUpperCase());
  // a tab this role can never open must not be the one that lets the request through
  const usable = rule.tabs.filter((k) => !ROLES_OF.has(k) || ROLES_OF.get(k).includes(user.role));
  const levels = (usable.length ? usable : rule.tabs).map((k) => levelFor(user, k));
  if (reading) return !rule.read || levels.some((l) => l !== 'hidden') ? null : { code: 'TAB_HIDDEN', message: ARABIC_HIDDEN };
  if (levels.some((l) => l === 'full')) return null;
  return levels.some((l) => l === 'view') ? { code: 'VIEW_ONLY', message: ARABIC_VIEW } : { code: 'TAB_HIDDEN', message: ARABIC_HIDDEN };
}

/** The «الإجمالي» bar of the home page: when the owner hid it, its numbers are removed from the answer itself (the input is not modified). The account cards stay. */
export function redactTotals(user, data) {
  if (levelFor(user, 'dashboard.total') !== 'hidden' || !data?.total) return data;
  return { ...data, total: { ...data.total, spend: null, orders: null, cpa: null }, hiddenTotals: ['spend', 'orders', 'cpa'] };
}
