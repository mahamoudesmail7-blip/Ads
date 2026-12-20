// socialCatalog.js — what AI Social Media may talk about: real products with their real price + stock, and the real media the
// system already has (Easy Orders images, the creative library, the product-page projects' video links).
// Nothing is invented: a price is only used if the system has one, an offer only if the owner wrote one for that product.
import { prisma } from '../../prisma.js';

const HTTPS = /^https:\/\/[^\s]{4,800}$/i;
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
export const LOW_STOCK_DEFAULT = 5;

/** Pure: stock state of a product row. OUT blocks posting; LOW is allowed (and shown); UNKNOWN = no stock tracked (allowed). */
export function stockState(p) {
  const s = p.current_stock;
  if (s === null || s === undefined) return 'UNKNOWN';
  if (Number(s) <= 0) return 'OUT';
  const min = p.minimum_stock === null || p.minimum_stock === undefined ? LOW_STOCK_DEFAULT : Number(p.minimum_stock);
  return Number(s) <= min ? 'LOW' : 'OK';
}
/** Pure: the price the system really charges. The owner's manual price (AmbProduct.actual_selling_price) wins over the catalog price. */
export function effectivePrice(p, amb) {
  const v = amb?.actual_selling_price > 0 ? amb.actual_selling_price : p.selling_price > 0 ? p.selling_price : null;
  return v ? Math.round(v * 100) / 100 : null;
}

/**
 * Pure: the price a CUSTOMER pays — used in public text only when we are SURE of it:
 *  - the owner's manual selling price (AmbProduct.actual_selling_price) that agrees with the catalog price, or stands alone (the catalog has none);
 *  - never the catalog price alone (can be a stale/cost-like import), never a price at or under a recorded cost, never when the two sources disagree.
 * null → the text simply doesn't mention a price.
 */
export function confirmedPrice(p, amb) {
  const cat = p.selling_price > 0 ? p.selling_price : null; const man = amb?.actual_selling_price > 0 ? amb.actual_selling_price : null;
  let v = null;
  if (man && cat) v = Math.abs(man - cat) <= 0.5 ? man : null; else if (man) v = man;
  if (v && p.product_cost > 0 && v <= p.product_cost) v = null;
  return v ? Math.round(v * 100) / 100 : null;
}

export async function loadProducts({ cfg = {}, ids = null } = {}) {
  const where = { active: true, is_demo: false, ...(ids ? { id: { in: ids } } : {}) };
  const rows = await prisma.product.findMany({ where, orderBy: { id: 'asc' }, take: 2000 });
  const ambs = rows.length ? await prisma.ambProduct.findMany({ where: { product_id: { in: rows.map((r) => r.id) } } }) : [];
  const ambBy = new Map(ambs.map((a) => [a.product_id, a]));
  return rows.map((p) => {
    const amb = ambBy.get(p.id); const meta = cfg.products?.[String(p.id)] || {};
    const st = stockState(p);
    return { id: p.id, name: p.product_name, category: p.category || null, price: confirmedPrice(p, amb), priceSource: confirmedPrice(p, amb) ? 'CONFIRMED' : (effectivePrice(p, amb) ? 'UNCONFIRMED' : 'NONE'), storeId: p.store_id || null, eoUuid: p.easy_orders_uuid || null, stock: p.current_stock ?? null, stockState: st, offer: meta.offer || '', note: meta.note || '', link: meta.link || '', excluded: !!meta.excluded, eligible: st !== 'OUT' && !meta.excluded, ambId: amb?.id || null, image: HTTPS.test(amb?.image_url || '') ? amb.image_url : null };
  });
}

/** All product-page projects, parsed once (the planner passes them to mediaFor so a 300-product catalog does not re-read them 300 times). */
const BLOBREF = /^blob:pp\/[A-Za-z0-9_-]{3,60}\/(?:img|vid)_[0-9a-f]{8}$/;
export async function loadProjects() {
  const rows = await prisma.settings.findMany({ where: { id: { startsWith: 'pp:' } } }).catch(() => []);
  const out = []; for (const r of rows) { try { const p = JSON.parse(r.data); if (p?.id) out.push(p); } catch { /* skip */ } }
  return out;
}

/** Media for one product: { images:[{url,source}], videos:[{url,source,title}] } — https URLs only (Meta fetches them itself). */
export async function mediaFor(product, { projects = null } = {}) {
  const images = []; const videos = []; const seen = new Set();
  const add = (list, o) => { if (o.url && (HTTPS.test(o.url) || BLOBREF.test(o.url)) && !seen.has(o.url)) { seen.add(o.url); list.push(o); } };
  if (product.image) add(images, { url: product.image, source: 'product' });
  const or = [{ product_id: product.id }]; if (product.ambId) or.push({ amb_product_id: product.ambId });
  const assets = await prisma.mediaLibraryAsset.findMany({ where: { OR: or }, orderBy: { last_seen_at: 'desc' }, take: 20 }).catch(() => []);
  for (const a of assets) if (a.thumbnail_url) add(images, { url: a.thumbnail_url, source: 'library', assetId: a.id });
  // product-page projects (same product name): the Easy Orders photos + the video links the team added
  for (const p of projects || await loadProjects()) {
    if (norm(p.name) !== norm(product.name)) continue;
    for (const im of p.images || []) if (im.status === 'READY') add(images, { url: `blob:pp/${p.id}/${im.id}`, source: 'designed', title: im.headline || '' });
    for (const u of p.eo?.images || []) add(images, { url: u, source: 'page' });
    for (const v of p.videos || []) if (v.kind === 'AI' && /^vid_[0-9a-f]{8}$/.test(v.id)) add(videos, { url: `blob:pp/${p.id}/${v.id}`, source: 'ai', title: v.title || '' });
    for (const v of p.videos || []) if (v.url) add(videos, { url: v.url, source: 'page', title: v.title || '' });
  }
  return { images: images.slice(0, 12), videos: videos.slice(0, 8) };
}

// ---- the product's BUY link: the owner's own link wins; otherwise the store page (store domain + Easy Orders slug) — only when both are really known.
const LINK_TTL_MS = 6 * 3600_000; const linkCache = new Map();
export const _resetLinkCache = () => linkCache.clear();
export async function buyLinkFor(product, { deps = {}, now = Date.now() } = {}) {
  if (product?.link && HTTPS.test(product.link)) return product.link;
  if (!product?.storeId || !product?.eoUuid) return null;
  const hit = linkCache.get(product.id); if (hit && now - hit.at < LINK_TTL_MS) return hit.url;
  let url = null;
  try {
    const ctx = await (deps.getContext || (async (id) => (await import('../amb/productStrategy/engine.js')).getContext(id)))(product.id);
    const u = String(ctx?.storeUrl || ''); url = HTTPS.test(u) && !/\s/.test(u) ? u : null;
  } catch { url = null; }
  linkCache.set(product.id, { url, at: now });
  return url;
}
