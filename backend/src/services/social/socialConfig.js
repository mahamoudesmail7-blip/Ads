// socialConfig.js — the owner's controls for AI Social Media. Everything is validated and clamped on the server:
// the browser can never push an unbounded number of posts or an invalid time into the plan.
import crypto from 'node:crypto';
import { mutateRow, readOnly, bad } from './socialStore.js';

const ROW = 'social-config';
export const KINDS = ['post', 'story', 'reel'];
export const KIND_AR = { post: 'بوست', story: 'استوري', reel: 'Reel' };
export const LIMITS = { post: 10, story: 10, reel: 5 }; // per Page per day. Reels: Meta allows 30 API-published per 24 h per Page — we stay far below
export const MODES = ['SIMULATION', 'LIVE'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const URL_HTTPS = /^https:\/\/[^\s]{4,500}$/i;

export const DEFAULT_CONFIG = () => ({
  enabled: false, // the automation master switch — OFF until the owner turns it on
  mode: 'SIMULATION', // SIMULATION: plans + previews + a dry-run «publish» that sends NOTHING to Meta. LIVE needs SOCIAL_LIVE_PUBLISH=1 on the server AND the owner's switch.
  autoPlan: true, planAheadDays: 2, window: { start: '09:00', end: '23:00' }, maxAiPerRun: 30, lateToleranceMinutes: 90,
  pages: {}, products: {}, updatedAt: null,
});
export const DEFAULT_PAGE = () => ({ enabled: false, counts: { post: 2, story: 2, reel: 0 }, times: { post: [], story: [], reel: [] }, productIds: [] });

const int = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
export function normTimes(list) {
  const out = [...new Set((Array.isArray(list) ? list : []).map((t) => String(t).trim()).filter((t) => HHMM.test(t)))].sort();
  return out.slice(0, 12);
}
export function normPage(p = {}, prev = DEFAULT_PAGE()) {
  const counts = { ...prev.counts }; const times = { ...prev.times };
  for (const k of KINDS) {
    if (p.counts && p.counts[k] !== undefined) counts[k] = int(p.counts[k], 0, LIMITS[k], prev.counts[k]);
    if (p.times && p.times[k] !== undefined) times[k] = normTimes(p.times[k]);
  }
  const productIds = p.productIds !== undefined ? [...new Set((Array.isArray(p.productIds) ? p.productIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 500) : prev.productIds;
  return { enabled: p.enabled !== undefined ? p.enabled === true : prev.enabled, counts, times, productIds };
}
export function normProduct(p = {}, prev = {}) {
  const s = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
  const link = p.link !== undefined ? s(p.link, 500) : prev.link || '';
  if (link && !URL_HTTPS.test(link)) throw bad('اللينك لازم يبدأ بـ https://');
  return { offer: p.offer !== undefined ? s(p.offer, 140) : prev.offer || '', note: p.note !== undefined ? s(p.note, 240) : prev.note || '', link, excluded: p.excluded !== undefined ? p.excluded === true : !!prev.excluded };
}

export async function getConfig() {
  const c = await readOnly(ROW, DEFAULT_CONFIG);
  return { ...DEFAULT_CONFIG(), ...c, window: { ...DEFAULT_CONFIG().window, ...(c.window || {}) }, pages: c.pages || {}, products: c.products || {} };
}
export const pageCfg = (cfg, pageId) => ({ ...DEFAULT_PAGE(), ...(cfg.pages?.[String(pageId)] || {}) });

/** Whitelisted patch: only these keys are ever taken from the client. */
export async function saveConfig(patch = {}) {
  return mutateRow(ROW, DEFAULT_CONFIG, (c) => {
    const d = DEFAULT_CONFIG();
    if (patch.enabled !== undefined) c.enabled = patch.enabled === true;
    if (patch.mode !== undefined) { if (!MODES.includes(patch.mode)) throw bad('الوضع لازم SIMULATION أو LIVE.'); c.mode = patch.mode; }
    if (patch.autoPlan !== undefined) c.autoPlan = patch.autoPlan === true;
    if (patch.planAheadDays !== undefined) c.planAheadDays = int(patch.planAheadDays, 1, 7, d.planAheadDays);
    if (patch.maxAiPerRun !== undefined) c.maxAiPerRun = int(patch.maxAiPerRun, 0, 100, d.maxAiPerRun);
    if (patch.lateToleranceMinutes !== undefined) c.lateToleranceMinutes = int(patch.lateToleranceMinutes, 10, 720, d.lateToleranceMinutes);
    if (patch.window) {
      const w = { ...(c.window || d.window) };
      if (patch.window.start !== undefined) { if (!HHMM.test(patch.window.start)) throw bad('بداية الوقت غير صحيحة (HH:MM).'); w.start = patch.window.start; }
      if (patch.window.end !== undefined) { if (!HHMM.test(patch.window.end)) throw bad('نهاية الوقت غير صحيحة (HH:MM).'); w.end = patch.window.end; }
      if (w.start >= w.end) throw bad('بداية الوقت لازم تكون قبل النهاية.');
      c.window = w;
    }
    c.pages = c.pages || {}; c.products = c.products || {};
    for (const [id, p] of Object.entries(patch.pages || {})) { if (!/^\d{3,25}$/.test(id)) throw bad('معرّف صفحة غير صالح.'); c.pages[id] = normPage(p, { ...DEFAULT_PAGE(), ...(c.pages[id] || {}) }); }
    for (const [id, p] of Object.entries(patch.products || {})) { if (!/^\d{1,9}$/.test(id)) throw bad('معرّف منتج غير صالح.'); c.products[id] = normProduct(p, c.products[id]); }
    c.updatedAt = new Date().toISOString();
    return c;
  });
}

/** The times of day (HH:MM) for `count` items of a kind: the owner's own times first, the rest spread evenly through the window.
 *  Each Page gets a small deterministic stagger so 30 Pages never fire in the same minute (gentle on Meta). */
export function slotTimes({ pageId, kind, page, window }) {
  const n = page.counts?.[kind] || 0; if (!n) return [];
  const own = normTimes(page.times?.[kind]).slice(0, n);
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const fmt = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const stagger = parseInt(crypto.createHash('md5').update(`${pageId}|${kind}`).digest('hex').slice(0, 4), 16) % 23;
  const s = toMin(window.start), e = toMin(window.end);
  const out = [...own];
  if (out.length < n) {
    const free = n - out.length; const span = e - s;
    for (let i = 0; i < free; i += 1) {
      let m = Math.min(e, s + Math.round((span * (i + 0.5)) / free) + stagger);
      let t = fmt(m); let guard = 0; while (out.includes(t) && guard++ < 60) { m = Math.min(e, m + 1); t = fmt(m); }
      out.push(t);
    }
  }
  return [...new Set(out)].sort().slice(0, n);
}
