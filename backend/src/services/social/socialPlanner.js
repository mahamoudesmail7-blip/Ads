// socialPlanner.js — builds the daily / weekly content plan: for every enabled Page, every kind (post / story / reel) and every time slot,
// one item = (product + media + Egyptian text + exact Cairo time). Planning is IDEMPOTENT: a slot that already has an item is never planned
// again (so a restart, a double click or the auto-planner can never duplicate content), and an item the owner edited or excluded is never touched.
import { getConfig, pageCfg, slotTimes, KINDS } from './socialConfig.js';
import { loadProducts, mediaFor, loadProjects } from './socialCatalog.js';
import { writeCopy, fingerprint, MAX_LEN } from './socialContent.js';
import { rangeItems, addItems, newItemId } from './socialStore.js';
import { getStatusLite } from './socialAuth.js';
import { addDays, cairoDate, dueAtTime } from '../amb/dailyPlanTime.js';

const ACTIVE = new Set(['PLANNED', 'PENDING_REVIEW', 'NEEDS_MEDIA', 'PUBLISHING', 'PUBLISHED', 'SIMULATED', 'UNKNOWN', 'EXCLUDED', 'SKIPPED', 'FAILED']);
export const slotKey = (i) => `${i.pageId}|${i.kind}|${String(i.scheduledAtLocal)}`;
const hash = (s) => parseInt(fingerprint(s).slice(0, 8), 16);

/** Product rotation for one Page: least-used first (last 14 days), then not-used-today, then a stable shuffle — so 30 Pages don't all push the same product. */
export function rankProducts({ products, pageId, history, date, kind }) {
  const cut = addDays(date, -14);
  const used = new Map(); const today = new Set();
  for (const h of history) {
    if (h.pageId !== pageId || ['EXCLUDED', 'SKIPPED'].includes(h.status) || h.date < cut) continue;
    used.set(h.productId, (used.get(h.productId) || 0) + 1);
    if (h.date === date && h.kind === kind) today.add(h.productId);
  }
  return [...products].sort((a, b) => (today.has(a.id) - today.has(b.id)) || ((used.get(a.id) || 0) - (used.get(b.id) || 0)) || (hash(`${pageId}|${date}|${a.id}`) - hash(`${pageId}|${date}|${b.id}`)));
}

/** Pure: which media a kind uses. reel needs a video; story needs an image or a video; post uses an image (or a video, or none → text/link post). */
export function chooseMedia({ kind, media, seed }) {
  const pickOne = (arr) => (arr.length ? arr[hash(seed) % arr.length] : null);
  if (kind === 'reel') { const v = pickOne(media.videos); return v ? { type: 'video', url: v.url, source: v.source } : null; }
  if (kind === 'story') { const v = media.videos.length && hash(seed) % 4 === 0 ? pickOne(media.videos) : null; if (v) return { type: 'video', url: v.url, source: v.source }; const i = pickOne(media.images); return i ? { type: 'image', url: i.url, source: i.source } : (pickOne(media.videos) ? { type: 'video', url: pickOne(media.videos).url, source: 'page' } : null); }
  const i = pickOne(media.images); return i ? { type: 'image', url: i.url, source: i.source } : { type: 'none', url: null, source: null };
}

/**
 * @param {{from?:string, days?:number, pageId?:string, now?:Date, deps?:object}} o
 * @returns {{created:number, skipped:number, byDay:Object, notes:string[]}}
 */
export async function planRange({ from, days = 1, pageId = null, now = new Date(), deps = {} } = {}) {
  const cfg = await getConfig(); const status = await getStatusLite();
  const notes = []; const summary = { created: 0, skipped: 0, byDay: {}, notes };
  if (!status.connected) { notes.push('مفيش ربط للنشر — اربط الصفحات الأول.'); return summary; }
  const start = from || cairoDate(now); const end = addDays(start, Math.max(1, Math.min(14, days)) - 1);
  const pages = status.pages.filter((p) => p.hasToken && !p.fetchError && pageCfg(cfg, p.id).enabled && (!pageId || p.id === String(pageId)));
  if (!pages.length) { notes.push('مفيش صفحات متفعّلة للنشر — فعّل صفحة واحدة على الأقل.'); return summary; }
  const products = (await loadProducts({ cfg })).filter((p) => p.eligible);
  if (!products.length) { notes.push('مفيش منتجات متاحة (كلها نافدة أو مستبعدة).'); return summary; }
  const mediaCache = new Map(); const projects = await loadProjects();
  const mediaOf = async (p) => { if (!mediaCache.has(p.id)) mediaCache.set(p.id, await mediaFor(p, { projects })); return mediaCache.get(p.id); };
  const history = (await rangeItems(addDays(start, -30), end)).map((i) => ({ ...i, date: i.date }));
  const recentTexts = new Map(); const textsOf = (pid) => { if (!recentTexts.has(pid)) recentTexts.set(pid, history.filter((h) => h.pageId === pid && h.text && h.status !== 'EXCLUDED').map((h) => h.text)); return recentTexts.get(pid); };
  let aiBudget = cfg.maxAiPerRun; const nowMs = now.getTime();

  for (let date = start; date <= end; date = addDays(date, 1)) {
    const todays = history.filter((h) => h.date === date); const day = []; // items to add for this day
    for (const pg of pages) {
      const pc = pageCfg(cfg, pg.id); const seenNames = new Set(); const pool = (pc.productIds.length ? products.filter((p) => pc.productIds.includes(p.id)) : products).filter((p) => { const k = String(p.name || '').trim().toLowerCase().replace(/\s+/g, ' '); if (seenNames.has(k)) return false; seenNames.add(k); return true; }); // one listing per product name: two catalog rows with the same name are not two products
      if (!pool.length) { notes.push(`صفحة «${pg.name}»: مفيش منتجات متاحة من اللي اخترتها.`); continue; }
      for (const kind of KINDS) {
        const times = slotTimes({ pageId: pg.id, kind, page: pc, window: cfg.window });
        for (const hhmm of times) {
          const at = dueAtTime(date, hhmm);
          if (at.getTime() < nowMs + 5 * 60_000) { summary.skipped += 1; continue; } // a slot that is already (almost) past is not planned
          const key = `${pg.id}|${kind}|${date} ${hhmm}`;
          if (todays.some((i) => slotKey(i) === key) || day.some((i) => slotKey(i) === key)) continue; // idempotent
          const ranked = rankProducts({ products: pool, pageId: pg.id, history: [...history, ...day], date, kind });
          let chosen = null; let media = null;
          for (const prod of ranked.slice(0, 12)) { const m = chooseMedia({ kind, media: await mediaOf(prod), seed: `${pg.id}|${date}|${hhmm}|${prod.id}` }); if (m) { chosen = prod; media = m; break; } }
          const base = { id: newItemId(date), date, pageId: pg.id, pageName: pg.name, kind, scheduledAt: at.toISOString(), scheduledAtLocal: `${date} ${hhmm}`, createdAt: new Date().toISOString(), attempts: 0, edited: false, error: null, postId: null, metrics: null };
          if (!chosen) { // no product has the media this kind needs
            const prod = ranked[0]; day.push({ ...base, status: 'NEEDS_MEDIA', productId: prod.id, productName: prod.name, text: '', media: null, source: null, note: kind === 'reel' ? 'مفيش فيديو لأي منتج متاح — ضيف فيديو لصفحة المنتج.' : 'مفيش صورة أو فيديو للمنتج.', facts: { price: prod.price } }); continue;
          }
          const recent = textsOf(pg.id);
          const out = await writeCopy({ product: chosen, kind, pageName: pg.name, seed: `${pg.id}|${date}|${hhmm}`, recent, aiAllowed: aiBudget > 0, deps });
          if (out.source === 'AI') aiBudget -= 1;
          recent.push(out.text);
          day.push({ ...base, status: 'PLANNED', productId: chosen.id, productName: chosen.name, text: out.text, source: out.source, note: out.note || null, media, link: out.link || chosen.link || null, facts: { price: chosen.price, offer: chosen.offer || '', stockState: chosen.stockState }, fingerprint: fingerprint(out.text) });
        }
      }
    }
    if (day.length) { await addItems(date, day); summary.created += day.length; summary.byDay[date] = day.length; history.push(...day); }
  }
  if (summary.created === 0 && !notes.length) notes.push('الخطة كاملة بالفعل — مفيش مواعيد جديدة.');
  return summary;
}

export { ACTIVE, MAX_LEN };
