// AI Media Buyer — AUTO SCALE («اسكيل أوتوماتيك»). A media buyer sits and scales the winners of every ad account by hand; this does the same ROUTINE by itself, once a day:
//
//   at `runAtCairo` (default 12:00 noon, Cairo) it walks the ad accounts ONE AFTER ANOTHER — the connected one (Ahmed Samy) first, then every other switchable account (Hady …) —
//   and for each account scales every campaign that is «جاهزة للاسكيل» (the SAME rule the page uses: ≥ 1 order and CPA ≤ 80 EGP) as a normal bulk scale:
//   CBO, `budgetEgp` (300) per campaign, the winning ads, SCHEDULED to start at `startAtCairo` (default 00:00 = the coming midnight). An account is finished (all its scales done) before the next starts.
//
// It is only a sequencer around the EXISTING pieces — listScaleWinners (what is ready), scaleBulk.startBulk (one campaign at a time, the gap between them, the stop on a Meta throttle) and executeScale
// (validation, clone engine, decision row, PAUSED+proof verification). So every guard of a hand-made scale applies unchanged: the Emergency Stop / the Meta write lock (checked before anything
// starts, and again by every executeScale), a campaign already scaled is not offered again (its decision row), report-only accounts are never scaled.
//
// OFF by default. The owner switches it on (and off) from the scale page; switching it off also stops the run in progress (what was already created stays — it is real and recorded).
// No AI, nothing guessed: every number comes from the saved config.
import { prisma } from '../../prisma.js';
import { logger } from '../../logger.js';
import { TenantSlot } from '../../tenancy/tenantCollections.js';
import { tenantInterval } from '../../tenancy/scheduling.js';
import { getConnectionUnscoped, accountScope } from '../metaAuth.js';
import { getAmbSettings } from './settings.js';
import { getViewAccountIds } from './snapshotSync.js';
import { checkGlobalMetaWrite } from './writeGate.js';
import { familyOf } from './productCampaignSet.js';
import { cairoLocalToUtc } from './cloneEngine.js';
import { startBulk, getBatch, cancelBatch, MAX_ITEMS, MIN_GAP_S, MAX_GAP_S, META_THROTTLE_RE } from './scaleBulk.js';
import { WINNER_CPA_EGP } from './scaleWinners.js';

const CFG_ID = 'amb:autoscale';
const TZ = 'Africa/Cairo';
export const DEFAULTS = Object.freeze({
  enabled: false, runAtCairo: '12:00', runUntilCairo: '23:00', startAtCairo: '00:00', budgetEgp: 300, accountBudgets: {}, window: 'today', gapSeconds: 60, maxPerAccount: MAX_ITEMS, accountIds: null, excludedNames: [], enabledBy: null, enabledAt: null,
  // The owner's volume controls — every default keeps the behaviour from before they existed (one run a day, CPA ≤ 80, 15 per account, a scaled campaign never again, a failed one never retried).
  winnerCpaEgp: WINNER_CPA_EGP, accountCpa: {}, accountMax: {}, minOrders: 1, accountMinOrders: {}, maxTotalPerDay: 0, retryFailed: false, rescaleAfterDays: 0, extraRunTimes: [],
});
/** The most one account may be scaled in a day (the bulk itself still runs MAX_ITEMS campaigns at a time — a bigger count is simply several bulks, one after another). */
export const MAX_PER_ACCOUNT = 100;
export const MAX_TOTAL_PER_DAY = 1000;
const MAX_FAILED_TRIES = 3; // a failed scale is retried this many times in a row, then left for the owner
/** The daily window is [runAtCairo, runUntilCairo] (default 12:00 → 23:00): the system works inside it (switching it on at 8 pm scales at once), stops starting new accounts at the end, and — because the scale is scheduled for the coming midnight — waits after 00:00 until noon, when the day has winners again. */
const MAX_RESUMES = 2;
const WINDOWS = ['today', 'yesterday'];

function bad(msg, status = 400) { const e = new Error(msg); e.status = status; return e; }
const HM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const normHM = (v) => { const m = HM.exec(String(v || '').trim()); return m ? `${String(m[1]).padStart(2, '0')}:${m[2]}` : null; };

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Cairo clock helpers (pure)
// ---------------------------------------------------------------------------------------------------------------------------------------------------
/** { date: 'YYYY-MM-DD', minutes: minutes since Cairo midnight } of an instant. */
export function cairoNow(ms = Date.now()) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
export function addDays(dateStr, n) { const d = new Date(`${dateStr}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const hmToMin = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };

/**
 * The next Cairo wall-clock `startAtCairo` that is at least `leadMs` ahead of `ms` → 'YYYY-MM-DDTHH:MM' (the format startBulk / executeScale take).
 * 12:00 noon + 00:00 → tonight's midnight («بكرة 00:00» on the calendar).
 */
export function nextStartAt(ms, startAtCairo, leadMs = 0) {
  const hm = normHM(startAtCairo); if (!hm) throw bad('موعد البدء لازم يكون بصيغة HH:MM.');
  const today = cairoNow(ms).date;
  for (let k = 0; k <= 2; k++) {
    const date = addDays(today, k); const at = cairoLocalToUtc(date, hm);
    if (at && at.getTime() >= ms + leadMs) return `${date}T${hm}`;
  }
  return `${addDays(today, 3)}T${hm}`;
}
/** The times of day the system runs (Cairo): the main one + the owner's extra ones, inside the window, sorted. One entry (the main time) = the old once-a-day behaviour. */
export function runSlots(cfg) {
  const hm = normHM(cfg.runAtCairo); const until = normHM(cfg.runUntilCairo || DEFAULTS.runUntilCairo); if (!hm) return [];
  const extra = (cfg.extraRunTimes || []).map(normHM).filter((t) => t && t !== hm && (!until || hmToMin(t) < hmToMin(until)));
  return [hm, ...new Set(extra)].sort();
}
/** Which of today's slots already ran. A run that started at 17:30 counts every slot up to then (a late catch-up never runs twice); an old state with only the date counts the main slot. */
export function slotsDone(state, date, slots) {
  if (state?.doneSlots?.date === date) return state.doneSlots.list || [];
  return state?.lastRunDate === date ? slots.slice(0, 1) : [];
}
/** When the next run is due (ms), or null: right now when a slot is due and we are inside the window; else the next slot of today that has not run; else tomorrow's first. */
export function nextRunAt(cfg, state, ms = Date.now()) {
  const hm = normHM(cfg.runAtCairo); const until = normHM(cfg.runUntilCairo || DEFAULTS.runUntilCairo); if (!hm || !until) return null;
  const now = cairoNow(ms); const slots = runSlots(cfg); const done = slotsDone(state, now.date, slots); const endMin = hmToMin(until);
  if (slots.some((s) => !done.includes(s) && hmToMin(s) <= now.minutes) && now.minutes < endMin) return ms;
  const ahead = slots.find((s) => !done.includes(s) && hmToMin(s) > now.minutes);
  return cairoLocalToUtc(ahead ? now.date : addDays(now.date, 1), ahead || hm)?.getTime() ?? null;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Config + state (one settings row; own validation, independent of the AMB settings schema)
// ---------------------------------------------------------------------------------------------------------------------------------------------------
/** Pure: validate a config patch (only known keys) and return the cleaned fields. Throws a clean 400. */
export function validateConfigPatch(patch = {}) {
  const out = {};
  if ('runAtCairo' in patch) { const v = normHM(patch.runAtCairo); if (!v) throw bad('وقت التشغيل لازم يكون بصيغة HH:MM (مثلًا 12:00).'); out.runAtCairo = v; }
  if ('runUntilCairo' in patch) { const v = normHM(patch.runUntilCairo); if (!v) throw bad('وقت الانتهاء لازم يكون بصيغة HH:MM (مثلًا 23:00).'); out.runUntilCairo = v; }
  if ('accountBudgets' in patch) {
    const o = patch.accountBudgets && typeof patch.accountBudgets === 'object' ? patch.accountBudgets : {}; const clean = {};
    for (const [k, val] of Object.entries(o)) { if (val === '' || val == null) continue; if (!/^act_\d+$/.test(k)) throw bad('حساب غير صالح في ميزانيات الحسابات.'); const n = Number(val); if (!(n >= 10 && n <= 100000)) throw bad('ميزانية كل حساب لازم تكون بين 10 و 100000 جنيه.'); clean[k] = Math.round(n * 100) / 100; }
    out.accountBudgets = clean;
  }
  if ('startAtCairo' in patch) { const v = normHM(patch.startAtCairo); if (!v) throw bad('موعد بداية الكامبينات لازم يكون بصيغة HH:MM (مثلًا 00:00).'); out.startAtCairo = v; }
  if ('budgetEgp' in patch) { const v = Number(patch.budgetEgp); if (!(v >= 10 && v <= 100000)) throw bad('ميزانية الكامبين لازم تكون بين 10 و 100000 جنيه.'); out.budgetEgp = Math.round(v * 100) / 100; }
  if ('window' in patch) { if (!WINDOWS.includes(patch.window)) throw bad('فترة الاختيار لازم تكون today أو yesterday.'); out.window = patch.window; }
  if ('gapSeconds' in patch) { const v = Math.round(Number(patch.gapSeconds)); if (!(v >= MIN_GAP_S && v <= MAX_GAP_S)) throw bad(`الفاصل بين الكامبينات لازم بين ${MIN_GAP_S} و ${MAX_GAP_S} ثانية.`); out.gapSeconds = v; }
  if ('maxPerAccount' in patch) { const v = Math.round(Number(patch.maxPerAccount)); if (!(v >= 1 && v <= MAX_PER_ACCOUNT)) throw bad(`أقصى عدد كامبينات للحساب في اليوم بين 1 و ${MAX_PER_ACCOUNT}.`); out.maxPerAccount = v; }
  if ('winnerCpaEgp' in patch) { const v = Number(patch.winnerCpaEgp); if (!(v >= 10 && v <= 1000)) throw bad('حد تكلفة الأوردر لازم يكون بين 10 و 1000 جنيه.'); out.winnerCpaEgp = Math.round(v * 10) / 10; }
  if ('minOrders' in patch) { const v = Math.round(Number(patch.minOrders)); if (!(v >= 1 && v <= 100)) throw bad('أقل عدد أوردرات للكامبين الفايز بين 1 و 100.'); out.minOrders = v; }
  if ('maxTotalPerDay' in patch) { const v = Math.round(Number(patch.maxTotalPerDay)); if (!(v >= 0 && v <= MAX_TOTAL_PER_DAY)) throw bad(`أقصى عدد إجمالي في اليوم بين 0 (من غير حد) و ${MAX_TOTAL_PER_DAY}.`); out.maxTotalPerDay = v; }
  if ('retryFailed' in patch) out.retryFailed = patch.retryFailed === true || patch.retryFailed === 'true';
  if ('rescaleAfterDays' in patch) { const v = Math.round(Number(patch.rescaleAfterDays)); if (!(v >= 0 && v <= 60)) throw bad('عدد الأيام قبل ما الفايز يتسكّل تاني بين 0 (أبدًا) و 60.'); out.rescaleAfterDays = v; }
  for (const [key, label, lo, hi] of [['accountCpa', 'حد تكلفة الحساب', 10, 1000], ['accountMax', 'أقصى عدد للحساب', 1, MAX_PER_ACCOUNT], ['accountMinOrders', 'أقل عدد أوردرات للحساب', 1, 100]]) {
    if (!(key in patch)) continue;
    const o = patch[key] && typeof patch[key] === 'object' ? patch[key] : {}; const clean = {};
    for (const [k, val] of Object.entries(o)) { if (val === '' || val == null) continue; if (!/^act_\d+$/.test(k)) throw bad('حساب غير صالح في ' + label + '.'); const n = Number(val); if (!(n >= lo && n <= hi)) throw bad(label + ' لازم يكون بين ' + lo + ' و ' + hi + '.'); clean[k] = key === 'accountCpa' ? Math.round(n * 10) / 10 : Math.round(n); }
    out[key] = clean;
  }
  if ('extraRunTimes' in patch) {
    const arr = Array.isArray(patch.extraRunTimes) ? patch.extraRunTimes : String(patch.extraRunTimes || '').split(/[\s,،;]+/).filter(Boolean);
    const times = arr.map((x) => normHM(x)); if (times.some((x) => !x) || times.length > 8) throw bad('أوقات التشغيل الإضافية لازم تكون HH:MM (مثلًا 17:00 و 21:00) — حد أقصى 8.');
    out.extraRunTimes = [...new Set(times)].sort();
  }
  if ('accountIds' in patch) {
    if (patch.accountIds === null) out.accountIds = null;
    else { const ids = Array.isArray(patch.accountIds) ? patch.accountIds.map(String) : []; if (!ids.length || ids.some((x) => !/^act_\d+$/.test(x))) throw bad('الحسابات لازم تكون act_… أو الكل.'); out.accountIds = [...new Set(ids)]; }
  }
  if ('excludedNames' in patch) {
    if (!Array.isArray(patch.excludedNames)) throw bad('قايمة المنتجات المتوقفة لازم تكون قايمة.');
    const clean = [...new Set(patch.excludedNames.map(cleanNameKey).filter(Boolean))];
    if (clean.length > MAX_EXCLUDED || clean.some((x) => x.length > 120)) throw bad('قايمة المنتجات المتوقفة طويلة زيادة.');
    out.excludedNames = clean;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Stopped products («خلصت»): kept as campaign NAME FAMILIES ("radio", "hair cap"), so every campaign of the product in every account is covered, the ones made later included.
// ---------------------------------------------------------------------------------------------------------------------------------------------------
const MAX_EXCLUDED = 200;
const cleanNameKey = (v) => String(v ?? '').replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').replace(/[\s|]+/g, ' ').trim().toLowerCase();
/** Pure: is this campaign one of a stopped product? */
export function isExcludedCampaign(campaignName, excludedNames) {
  if (!excludedNames?.length) return false;
  const key = familyOf(campaignName).key;
  return !!key && excludedNames.includes(key);
}
const excludedReason = 'المنتج متوقف عن الاسكيل';

async function loadAll() {
  let row = null; try { row = await prisma.settings.findUnique({ where: { id: CFG_ID } }); } catch { /* empty */ }
  let v = {}; try { v = JSON.parse(row?.data || '{}'); } catch { v = {}; }
  return { config: { ...DEFAULTS, ...(v.config || {}) }, state: { lastRunDate: null, lastRun: null, running: null, history: [], resumes: 0, lastCheck: null, ...(v.state || {}) } };
}
async function saveAll(all) { const data = JSON.stringify({ config: all.config, state: all.state }); await prisma.settings.upsert({ where: { id: CFG_ID }, create: { id: CFG_ID, data }, update: { data } }); }

export async function saveConfig(patch, { userId = null } = {}) {
  const clean = validateConfigPatch(patch || {}); const all = await loadAll();
  const next = { ...all.config, ...clean }; if (hmToMin(next.runUntilCairo) <= hmToMin(next.runAtCairo)) throw bad('وقت الانتهاء لازم يكون بعد وقت البداية في نفس اليوم.');
  if ((next.extraRunTimes || []).some((t) => hmToMin(t) <= hmToMin(next.runAtCairo) || hmToMin(t) >= hmToMin(next.runUntilCairo))) throw bad('أوقات التشغيل الإضافية لازم تكون بعد وقت البداية وقبل وقت الانتهاء.');
  all.config = next; await saveAll(all);
  logger.info('[autoScale] config saved', { userId, keys: Object.keys(clean) });
  return all.config;
}

const runSlot = new TenantSlot(); // per workspace: { stop: boolean, batchId: string|null }

/** Switch the daily auto scale on / off. Off also stops the run in progress. */
export async function setEnabled(on, { userId = null } = {}) {
  const all = await loadAll();
  all.config.enabled = !!on; all.config.enabledBy = on ? (userId ?? all.config.enabledBy ?? null) : all.config.enabledBy; all.config.enabledAt = on ? new Date().toISOString() : all.config.enabledAt;
  await saveAll(all);
  let stopped = false; if (!on) stopped = requestStop();
  logger.info('[autoScale] ' + (on ? 'ENABLED' : 'DISABLED'), { userId, stopped });
  return { enabled: all.config.enabled, stopped };
}

/** Stop the run in progress (cancels the bulk that is running; campaigns already created stay). */
export function requestStop() {
  const s = runSlot.get(); if (!s) return false;
  s.stop = true; if (s.batchId) { try { cancelBatch(s.batchId); } catch { /* already finished */ } }
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Accounts + plan
// ---------------------------------------------------------------------------------------------------------------------------------------------------
/** The accounts to scale, in order: the connected account first, then the other switchable ones; report-only accounts are never scaled. */
/** Pure: which accounts a run scales, in order. The connected account first. «للمتابعة فقط» accounts are left out UNLESS the owner ticked them in the settings (`explicit` = the saved list; null = never chosen → every account except the report-only ones). */
export function pickAccounts({ ids, primary, reportOnly, explicit }) {
  const ordered = primary ? [primary, ...ids.filter((id) => id !== primary)] : [...ids];
  const chosen = Array.isArray(explicit) ? new Set(explicit) : null;
  return { ordered, selected: ordered.filter((id) => (chosen ? chosen.has(id) : !reportOnly.has(id))), reportOnlyLeftOut: chosen ? [] : ordered.filter((id) => reportOnly.has(id)) };
}
export async function defaultAccounts(cfg, { all = false } = {}) {
  const conn = await getConnectionUnscoped(); const settings = await getAmbSettings();
  const reportOnly = new Set((settings.ambReportOnlyAccountIds || []).map(String));
  const primary = conn?.status === 'CONNECTED' ? conn.selected_ad_account_id || null : null;
  const picked = pickAccounts({ ids: await getViewAccountIds(), primary, reportOnly, explicit: Array.isArray(cfg.accountIds) ? cfg.accountIds : null });
  const ids = all ? picked.ordered : picked.selected; const skipped = picked.reportOnlyLeftOut;
  let names = new Map();
  try { const { listViewAccounts } = await import('./viewAccounts.js'); names = new Map((await listViewAccounts()).accounts.map((a) => [a.id, a.name])); } catch { /* names are cosmetic */ }
  return { accounts: ids.map((id) => ({ id, name: names.get(id) || (id === primary ? conn?.selected_ad_account_name : null) || id, isPrimary: id === primary, reportOnly: reportOnly.has(id) })), reportOnlySkipped: skipped };
}

/** Pure: the cards of one account → the bulk items (CBO, the configured budget, the winning ads), best first, capped. */
export const budgetFor = (cfg, accountId) => Number(cfg.accountBudgets?.[accountId]) > 0 ? Number(cfg.accountBudgets[accountId]) : cfg.budgetEgp;
/** The owner's numbers for ONE account (its own, else the general one). */
export const capFor = (cfg, accountId) => (Number(cfg.accountMax?.[accountId]) > 0 ? Math.round(Number(cfg.accountMax[accountId])) : cfg.maxPerAccount);
/** The fewest orders a campaign must have to be a winner: the account's own number, else the general one (never below 1). */
export const minOrdersFor = (cfg, accountId) => { const a = Math.round(Number(cfg.accountMinOrders?.[accountId])); const g = Math.round(Number(cfg.minOrders)); return a >= 1 ? a : g >= 1 ? g : 1; };
export const cpaFor = (cfg, accountId) => (Number(cfg.accountCpa?.[accountId]) > 0 ? Number(cfg.accountCpa[accountId]) : (Number(cfg.winnerCpaEgp) > 0 ? Number(cfg.winnerCpaEgp) : WINNER_CPA_EGP));
/** Pure: a FAILED card the auto scale may try again — only when nothing was written to Meta (or Meta only throttled it), so a new scale cannot duplicate — and fewer than MAX_FAILED_TRIES times in a row. A half-made campaign (retry «كمّل الناقص») is never retried here. */
export const isRetryable = (c) => !!c && c.decisionStatus === 'FAILED' && ['WAIT', 'RESCALE'].includes(c.lastHint?.retry) && (c.failedTries || 1) < MAX_FAILED_TRIES;
export function buildItems(cards, cfg, accountId = null, { limit = capFor(cfg, accountId), skipIds = null } = {}) {
  const budget = budgetFor(cfg, accountId);
  const eligible = (cards || []).filter((c) => c && (c.decisionStatus === 'PENDING' || (cfg.retryFailed && isRetryable(c))) && !c.adsUnavailable && Array.isArray(c.winningAdIds) && c.winningAdIds.length && !(skipIds && skipIds.has(c.sourceCampaignId)));
  const nameOf = (c) => c.sourceCampaignName || c.displayName;
  const stopped = eligible.filter((c) => isExcludedCampaign(nameOf(c), cfg.excludedNames));
  const ready = eligible.filter((c) => !stopped.includes(c));
  ready.sort((a, b) => ((b.orders || 0) - (a.orders || 0)) || ((a.cpa ?? 1e9) - (b.cpa ?? 1e9)));
  const picked = ready.slice(0, Math.max(0, limit));
  return { items: picked.map((c) => ({ sourceCampaignId: c.sourceCampaignId, label: c.displayName || c.sourceCampaignName || c.sourceCampaignId, budgetMode: 'CBO', selectedAdIds: c.winningAdIds, campaignBudgetEgp: budget })), budgetEgp: budget, ready: ready.length, leftOver: Math.max(0, ready.length - picked.length), excluded: stopped.length, excludedCampaigns: stopped.map(nameOf) };
}

async function listWinnersFor(account, cfg, deps) {
  const run = async () => (deps.listWinners || (async (a) => (await import('./scaleWinners.js')).listScaleWinners(a)))({ windowName: cfg.window, adAccountId: account.isPrimary ? null : account.id, winnerCpaEgp: cpaFor(cfg, account.id), minOrders: minOrdersFor(cfg, account.id), rescaleAfterDays: cfg.rescaleAfterDays || 0 });
  return account.isPrimary ? run() : (deps.runInScope ? deps.runInScope(account.id, run) : accountScope.run({ adAccountId: account.id }, run));
}

/** For the settings panel: every account the system could scale (connected first), whether it is included and its own budget (null = the default one). */
export async function listAccountsForConfig() {
  const { config } = await loadAll();
  const { accounts, reportOnlySkipped } = await defaultAccounts({ ...config, accountIds: null }, { all: true });
  return { defaultBudgetEgp: config.budgetEgp, defaultMaxPerDay: config.maxPerAccount, defaultWinnerCpaEgp: cpaFor(config, null), reportOnly: reportOnlySkipped, accounts: accounts.map((a) => ({ id: a.id, name: a.name, isPrimary: a.isPrimary, reportOnly: !!a.reportOnly, included: Array.isArray(config.accountIds) ? config.accountIds.includes(a.id) : !a.reportOnly, budgetEgp: Number(config.accountBudgets?.[a.id]) > 0 ? Number(config.accountBudgets[a.id]) : null, effectiveBudgetEgp: budgetFor(config, a.id), maxPerDay: Number(config.accountMax?.[a.id]) > 0 ? Number(config.accountMax[a.id]) : null, effectiveMaxPerDay: capFor(config, a.id), winnerCpaEgp: Number(config.accountCpa?.[a.id]) > 0 ? Number(config.accountCpa[a.id]) : null, effectiveWinnerCpaEgp: cpaFor(config, a.id), minOrders: Number(config.accountMinOrders?.[a.id]) >= 1 ? Number(config.accountMinOrders[a.id]) : null, effectiveMinOrders: minOrdersFor(config, a.id) })) };
}

/** Read-only: what a run would do right now (which campaigns on which account, the budget, the start time). Calls Meta only to READ. */
export async function previewAutoScale({ now = Date.now(), deps = {} } = {}) {
  const { config } = await loadAll();
  const { accounts, reportOnlySkipped } = await (deps.accounts || defaultAccounts)(config);
  const startAt = nextStartAt(now, config.startAtCairo, 0);
  const out = []; let remaining = config.maxTotalPerDay > 0 ? config.maxTotalPerDay : Infinity; // the same total ceiling the run applies, account by account in the same order
  for (const a of accounts) {
    try { const cards = (await listWinnersFor(a, config, deps)).cards || []; const b = buildItems(cards, config, a.id, { limit: Math.min(capFor(config, a.id), remaining) }); remaining -= b.items.length; out.push({ accountId: a.id, name: a.name, isPrimary: a.isPrimary, ready: b.ready, willScale: b.items.length, cap: capFor(config, a.id), winnerCpaEgp: cpaFor(config, a.id), leftOver: b.leftOver, budgetEgp: b.budgetEgp, dailyTotalEgp: Math.round(b.items.length * b.budgetEgp), campaigns: b.items.map((i) => i.label), excluded: b.excluded, excludedCampaigns: b.excludedCampaigns }); }
    catch (e) { out.push({ accountId: a.id, name: a.name, isPrimary: a.isPrimary, error: String(e.message || e).slice(0, 200) }); }
  }
  return { startAt, budgetEgp: config.budgetEgp, window: config.window, accounts: out, totalWillScale: out.reduce((t, a) => t + (a.willScale || 0), 0), maxTotalPerDay: config.maxTotalPerDay || 0, runTimes: runSlots(config), totalDailyEgp: out.reduce((t, a) => t + (a.dailyTotalEgp || 0), 0), reportOnlySkipped };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const RETRY_AFTER_MS = 10 * 60_000; // a held account is tried again this long after it was set aside
export const STUCK_AFTER_MS = 6 * 60_000; // one campaign running longer than this = Meta is slow on that account
const MAX_HARD_ERRORS = 3; // an error that is not «Meta is busy» is retried this many times, then the account is left as failed

/** Has Meta put this ad account on hold since `sinceMs`? The clone engine writes THROTTLE_WAIT while it waits for an account's quota. */
async function accountOnHold(accountId, sinceMs) {
  const hit = await prisma.ambCloneAudit.findFirst({ where: { event: 'THROTTLE_WAIT', created_at: { gte: new Date(sinceMs) }, batch: { destination_account_ids_json: { contains: accountId } } }, select: { id: true } }).catch(() => null);
  return !!hit;
}

/**
 * Waits for one account's bulk. When Meta holds the account (quota wait, or one campaign stuck too long) the rest of ITS campaigns are cancelled and the call returns at once with `held`:
 * the run goes on to the next account instead of standing behind this one. The campaign already being created finishes by itself when Meta releases the account.
 */
async function waitForBatch(id, slot, deps, { accountId, sinceMs }) {
  const poll = deps.pollMs ?? 4000;
  const onHold = deps.isOnHold || accountOnHold;
  for (;;) {
    const b = (deps.getBatch || getBatch)(id); if (!b) return { fin: null };
    if (b.status !== 'RUNNING') return { fin: b };
    if (slot.stop) { try { (deps.cancelBatch || cancelBatch)(id); } catch { /* done */ } return { fin: (deps.getBatch || getBatch)(id) || b }; } // «إيقاف» returns at once, even if the campaign in hand is held by Meta
    else {
      const cur = (b.items || []).find((x) => x.status === 'RUNNING');
      const stuck = cur?.startedAt && (deps.now || Date.now)() - cur.startedAt > STUCK_AFTER_MS;
      if (stuck || await onHold(accountId, sinceMs)) {
        try { (deps.cancelBatch || cancelBatch)(id); } catch { /* done */ }
        return { fin: (deps.getBatch || getBatch)(id) || b, held: stuck ? 'كامبين بياخد وقت طويل على ميتا' : 'ميتا حاجزة الحساب مؤقتًا (حد الطلبات)' };
      }
    }
    await (deps.sleep || sleep)(poll);
  }
}

/** Write the run state without touching the config: a setting the owner changes while a run is going must stay as they saved it. */
async function saveState(patch) { const fresh = await loadAll(); Object.assign(fresh.state, patch); await saveAll(fresh); }

/**
 * The whole day's pass over every account. `force` runs even when switched off (the owner's «شغّل دلوقتي»).
 * Accounts are worked one at a time. When one has a problem (Meta quota wait, a stuck campaign, a busy account, a temporary error) it is set aside («مستني») and the next one starts;
 * the run comes back to it after RETRY_AFTER_MS (longer each time it is still held, up to 3×) until its winners are done or the time before the start runs out. A campaign already scaled is never offered again (its decision row), and the
 * per-account cap counts every attempt together.
 */
export async function runAutoScale({ now = Date.now(), force = false, trigger = 'SCHEDULED', userId = null, deps = {} } = {}) {
  const all = await loadAll(); const cfg = all.config;
  if (!force && !cfg.enabled) return { skipped: 'DISABLED' };
  if (runSlot.get()) return { skipped: 'ALREADY_RUNNING' };
  const gate = await (deps.writeGate || ((a) => checkGlobalMetaWrite(a)))({ source: 'autoscale:run', userId });
  if (!gate.ok) { await saveState({ lastCheck: { at: new Date(now).toISOString(), status: 'BLOCKED', reason: gate.message || gate.code || 'WRITE_BLOCKED' } }); return { skipped: 'WRITE_BLOCKED', reason: gate.message || gate.code }; }
  const slot = { stop: false, batchId: null }; runSlot.set(slot);
  const t0 = Date.now(); const clock = deps.clock || (() => now + (Date.now() - t0)); // the run's own clock (tests pass their own)
  const today = cairoNow(now).date;
  const run = { date: today, trigger, startedAt: new Date(now).toISOString(), finishedAt: null, status: 'RUNNING', startAt: null, budgetEgp: cfg.budgetEgp, accounts: [] };
  const slots = runSlots(cfg); const nowMin = cairoNow(now).minutes; const reached = slots.filter((x) => hmToMin(x) <= nowMin);
  const doneList = [...new Set([...slotsDone(all.state, today, slots), ...(reached.length ? reached : slots.slice(0, 1))])]; // a run counts every slot up to now: a late run never runs twice
  const usedToday = new Map(); // what the earlier runs of TODAY already used, per account: the daily caps are per day, not per run
  for (const r of all.state.history || []) if (r?.date === today) for (const x of r.accounts || []) usedToday.set(x.accountId, (usedToday.get(x.accountId) || 0) + (x.scaled || 0) + (x.failed || 0) + (x.held || 0));
  let totalUsed = [...usedToday.values()].reduce((t, v) => t + v, 0);
  await saveState({ lastRunDate: today, doneSlots: { date: today, list: doneList }, running: run });
  try {
    const { accounts, reportOnlySkipped } = await (deps.accounts || defaultAccounts)(cfg);
    if ((reportOnlySkipped || []).length) run.accounts.push({ accountId: reportOnlySkipped[0], name: reportOnlySkipped.length > 1 ? reportOnlySkipped.length + ' حساب «للمتابعة فقط»' : reportOnlySkipped[0], status: 'SKIPPED', reason: 'حسابات «للمتابعة فقط» — مش بتتسكيل إلا لو علّمتها من الإعدادات.' });
    const actor = userId ?? cfg.enabledBy ?? null;
    const startAt = nextStartAt(now, cfg.startAtCairo, 0); const startMs = cairoLocalToUtc(startAt.slice(0, 10), startAt.slice(11)).getTime(); // ONE start time for the whole run: never pushed to the next day's midnight
    const windowOver = () => trigger === 'SCHEDULED' && (cairoNow(clock()).date !== today || cairoNow(clock()).minutes >= hmToMin(cfg.runUntilCairo));
    const needMs = (n) => 5 * 60_000 + n * cfg.gapSeconds * 1000 + 120_000; // the campaigns must still be created before the start time
    const queue = accounts.map((a) => ({ a, rec: null, nextAt: 0, used: usedToday.get(a.id) || 0, errors: 0, tried: new Set() }));
    const lateReason = (q) => (q.rec?.status === 'WAITING' ? 'فضل محجوز من ميتا لحد ما الوقت خلص — هيتسكيّل بكرة ' + cfg.runAtCairo + '.' : 'عدّى وقت الانتهاء (' + cfg.runUntilCairo + ') — هيتسكيّل بكرة ' + cfg.runAtCairo + '.');
    const recOf = (q) => { if (!q.rec) { q.rec = { accountId: q.a.id, name: q.a.name, status: 'RUNNING', ready: 0, scaled: 0, failed: 0, skipped: 0, held: 0, leftOver: 0, attempts: 0, reason: null, startedAt: new Date(clock()).toISOString() }; run.accounts.push(q.rec); } return q.rec; };
    const close = (q, status, reason) => { const rec = recOf(q); rec.status = status; if (reason !== undefined) rec.reason = reason; rec.retryAt = null; rec.finishedAt = new Date(clock()).toISOString(); };
    const defer = (q, why) => { const rec = recOf(q); q.holds = (q.holds || 0) + 1; q.nextAt = clock() + (deps.retryAfterMs ?? RETRY_AFTER_MS) * Math.min(q.holds, 3); /* 10, 20, then every 30 min while it stays held */ rec.status = 'WAITING'; rec.reason = String(why).slice(0, 220) + ' — هنرجعله تلقائي.'; rec.retryAt = new Date(q.nextAt).toISOString(); queue.push(q); };

    while (queue.length && !slot.stop) {
      const i = queue.findIndex((q) => q.nextAt <= clock()); // new accounts first (they are ahead in the queue), then the held ones whose wait is over
      if (i < 0) {
        const soonest = Math.min(...queue.map((q) => q.nextAt));
        if (windowOver() || soonest + needMs(1) > startMs) { for (const q of queue.splice(0)) close(q, q.used ? 'PARTIAL' : 'TOO_LATE', lateReason(q)); break; }
        await (deps.sleep || sleep)(Math.max(1000, Math.min(15_000, soonest - clock()))); continue;
      }
      const q = queue.splice(i, 1)[0]; const a = q.a;
      if (windowOver()) { close(q, q.used ? 'PARTIAL' : 'TOO_LATE', lateReason(q)); continue; }
      const rec = recOf(q); rec.status = 'RUNNING'; rec.retryAt = null; rec.attempts += 1; await saveState({ running: run });
      try {
        const capLeft = capFor(cfg, a.id) - q.used; const totalLeft = cfg.maxTotalPerDay > 0 ? cfg.maxTotalPerDay - totalUsed : Infinity; const left = Math.min(capLeft, totalLeft);
        if (left <= 0) { close(q, rec.failed ? 'PARTIAL' : 'DONE', capLeft <= 0 ? null : 'وصل للحد الإجمالي اليومي (' + cfg.maxTotalPerDay + ').'); continue; }
        const cards = (await listWinnersFor(a, cfg, deps)).cards || [];
        const stoppedNow = async () => (await loadAll()).config.excludedNames; // read again every time: a product stopped DURING a run is respected at once
        const b = buildItems(cards, { ...cfg, excludedNames: await stoppedNow() }, a.id, { limit: left, skipIds: q.tried }); rec.ready = Math.max(rec.ready, b.ready + q.used); rec.leftOver = b.leftOver; rec.budgetEgp = b.budgetEgp; rec.excluded = b.excluded;
        if (!b.items.length) { close(q, q.used ? (rec.failed ? 'PARTIAL' : 'DONE') : 'NOTHING', q.used ? null : (b.excluded ? 'الجاهز كله لمنتجات متوقفة عن الاسكيل (' + b.excluded + ').' : 'مفيش كامبينات جاهزة للاسكيل.')); continue; }
        const nameById = new Map(cards.map((c) => [c.sourceCampaignId, c.sourceCampaignName || c.displayName]));
        const skip = async (item) => (isExcludedCampaign(nameById.get(item.sourceCampaignId), await stoppedNow()) ? excludedReason : null);
        if (startMs - clock() < needMs(Math.min(b.items.length, 1))) { close(q, q.used ? 'PARTIAL' : 'TOO_LATE', 'الوقت مش كفاية قبل موعد البدء (' + cfg.startAtCairo + ') — هيتسكيّل بكرة.'); continue; }
        const fits = Math.max(1, Math.floor((startMs - clock() - needMs(0)) / (cfg.gapSeconds * 1000))); const items = b.items.slice(0, Math.min(fits, MAX_ITEMS)); // a bulk holds at most MAX_ITEMS campaigns: a bigger day is several bulks of the same account, one after the other
        run.startAt = startAt;
        const exec = deps.exec || (await import('./scaleWinners.js')).executeScale;
        const start = () => (deps.startBulk || startBulk)({ items, startMode: 'SCHEDULE', startAt, gapSeconds: cfg.gapSeconds, windowName: cfg.window, userId: actor, adAccountId: a.isPrimary ? null : a.id }, { exec, skip, toUtc: cairoLocalToUtc });
        const sinceMs = Date.now();
        const batch0 = a.isPrimary ? start() : (deps.runInScope ? await deps.runInScope(a.id, async () => start()) : await accountScope.run({ adAccountId: a.id }, async () => start()));
        slot.batchId = batch0.id;
        const { fin, held } = await waitForBatch(batch0.id, slot, deps, { accountId: a.id, sinceMs }); slot.batchId = null;
        if (fin) { // what was really attempted is never offered again in THIS run (a failed one is not retried in a loop); a campaign cancelled before it started (a Meta hold) stays available for the comeback
          const tried = (fin.items || []).filter((x) => ['DONE', 'FAILED', 'RUNNING'].includes(x.status)).map((x) => x.sourceCampaignId);
          for (const id of (fin.items?.length ? tried : items.slice(0, (fin.counts?.done || 0) + (fin.counts?.failed || 0)).map((x) => x.sourceCampaignId))) q.tried.add(id);
        }
        if (!fin) { close(q, 'UNKNOWN', 'ملقتش نتيجة الطلب (السيرفر اتعمله restart؟).'); continue; }
        const done = fin.counts.done || 0; const failed = fin.counts.failed || 0; const inFlight = held ? (fin.items || []).filter((x) => x.status === 'RUNNING').length : 0;
        rec.scaled += done; rec.failed += failed; rec.skipped += fin.counts.skipped || 0; rec.held += inFlight; q.used += done + failed + inFlight; totalUsed += done + failed + inFlight; if (done) q.holds = 0;
        const errs = (fin.items || []).filter((x) => x.error).map((x) => x.error);
        if (fin.stopReason === 'WRITE_BLOCKED') { close(q, 'STOPPED_WRITE_BLOCKED', errs[0] ? String(errs[0]).slice(0, 220) : null); run.stopReason = 'WRITE_BLOCKED'; slot.stop = true; continue; }
        if (slot.stop) { close(q, 'CANCELED', 'اتوقف.'); continue; }
        if (held) { defer(q, held); continue; }
        if (fin.stopReason === 'RATE_LIMIT' || fin.stopReason === 'WAIT_TIMEOUT') { defer(q, fin.stopReason === 'RATE_LIMIT' ? 'ميتا حاجزة الحساب مؤقتًا (حد الطلبات)' : 'ميتا بطيئة على الحساب'); continue; }
        if (b.items.length > items.length && done > 0 && fin.status !== 'CANCELED') { q.nextAt = clock() + (deps.chunkGapMs ?? cfg.gapSeconds * 1000); rec.status = 'RUNNING'; rec.reason = null; queue.unshift(q); continue; } // more of this account's winners are waiting → the next bulk, after the same gap
        close(q, fin.status === 'CANCELED' ? 'CANCELED' : (rec.failed ? 'PARTIAL' : 'DONE'), errs[0] ? String(errs[0]).slice(0, 220) : null);
      } catch (e) {
        const msg = String(e.message || e).slice(0, 220); logger.warn('[autoScale] account failed', { accountId: a.id, message: msg });
        const busy = e.status === 409 || META_THROTTLE_RE.test(msg);
        if (!busy) q.errors += 1;
        if (slot.stop) close(q, 'CANCELED', 'اتوقف.');
        else if (busy || q.errors < MAX_HARD_ERRORS) defer(q, busy ? (e.status === 409 ? 'الحساب عليه اسكيل لسه شغال' : 'ميتا حاجزة الحساب مؤقتًا (حد الطلبات)') : msg);
        else close(q, 'FAILED', msg);
      } finally { await saveState({ running: run }); }
    }
    for (const q of queue.splice(0)) close(q, 'CANCELED', 'اتوقف.');
    const anyBad = run.accounts.some((r) => ['FAILED', 'PARTIAL', 'UNKNOWN'].includes(r.status) || String(r.status).startsWith('STOPPED'));
    run.status = slot.stop ? 'STOPPED' : (anyBad ? 'PARTIAL' : 'DONE');
  } catch (e) { run.status = 'FAILED'; run.reason = String(e.message || e).slice(0, 220); logger.error('[autoScale] run failed', { message: run.reason }); }
  finally {
    run.finishedAt = new Date().toISOString(); runSlot.clear();
    const fresh = await loadAll(); // the owner may have changed the config while it ran: keep THEIR config, only write the state
    fresh.state.running = null; fresh.state.lastRun = run; fresh.state.history = [run, ...(fresh.state.history || [])].slice(0, 14); fresh.state.resumes = 0; fresh.state.lastCheck = null; await saveAll(fresh);
  }
  return { ran: true, run };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------------------------------------------------------------------------------
/** One 60-second tick: starts the day's run when it is due. The run itself continues in the background (it takes as long as the scaling takes). */
export async function autoScaleTick({ now = Date.now(), deps = {} } = {}) {
  const all = await loadAll(); const { config: cfg, state } = all;
  if (!cfg.enabled) return { skipped: 'DISABLED' };
  if (runSlot.get()) return { skipped: 'ALREADY_RUNNING' };
  const c = cairoNow(now); const hm = normHM(cfg.runAtCairo); if (!hm) return { skipped: 'BAD_CONFIG' };
  if (state.running) { // the server restarted in the middle of a run: settle it; the winners already scaled have their decision rows (never offered again), so the same day may continue (bounded)
    const prev = { ...state.running, status: 'INTERRUPTED', finishedAt: new Date(now).toISOString() };
    state.lastRun = prev; state.history = [prev, ...(state.history || [])].slice(0, 14); state.running = null;
    if ((state.resumes || 0) < MAX_RESUMES) { state.resumes = (state.resumes || 0) + 1; state.lastRunDate = null; state.doneSlots = null; } await saveAll(all);
  }
  const slots = runSlots(cfg); const done = slotsDone(state, c.date, slots);
  if (slots.every((x) => done.includes(x))) return { skipped: 'ALREADY_RAN_TODAY' };
  if (!slots.some((x) => !done.includes(x) && hmToMin(x) <= c.minutes)) return { skipped: 'NOT_YET' };
  if (c.minutes >= hmToMin(cfg.runUntilCairo || DEFAULTS.runUntilCairo)) return { skipped: 'WINDOW_PASSED' };
  const p = runAutoScale({ now, deps }).catch((e) => logger.error('[autoScale] tick run failed', { message: e.message }));
  if (deps.awaitRun) return p; return { started: true };
}

let timer = null;
export function startAutoScaleScheduler() {
  if (timer) return;
  timer = tenantInterval('autoScale', 'automation', () => autoScaleTick({ now: Date.now() }).catch((e) => logger.error('[autoScale] tick failed', { message: e.message })), 60_000);
  timer.unref?.(); logger.info('Auto scale scheduler started (60s tick; OFF until the owner switches it on)');
}

/** For the screen: config, last run, the run in progress, when the next one is due, and whether the write lock would refuse it. */
export async function getAutoScaleStatus({ now = Date.now(), deps = {} } = {}) {
  const { config, state } = await loadAll();
  const gate = await (deps.writeGate || ((a) => checkGlobalMetaWrite({ ...a, deps: { audit: false } })))({ source: 'autoscale:status' }).catch(() => null);
  const live = runSlot.get();
  return { config, running: !!live, run: state.running, lastRun: state.lastRun, history: state.history || [], lastCheck: state.lastCheck || null, nextRunAt: config.enabled ? nextRunAt(config, state, now) : null, nextStartAt: nextStartAt(now, config.startAtCairo), writeGate: gate ? { ok: !!gate.ok, message: gate.message || null, code: gate.code || null } : null };
}
