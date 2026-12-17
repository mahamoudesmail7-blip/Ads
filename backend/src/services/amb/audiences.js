// «الجمهور والاستهداف» — Meta custom / remarketing / lookalike audiences for the launch wizard.
// Reads are cached. The ONLY writes are createWebsiteAudience and createLookalike: they need confirm=true and go through graphPost (the central Meta-write gate).
// Meta's own list is the source of truth for audiences and their status; nothing is kept locally except a log of what was created from here.
import { prisma } from '../../prisma.js';
import { logger } from '../../logger.js';
import { getDecryptedToken } from '../metaAuth.js';
import { graphList, graphPost, getAllAccessibleAdAccounts } from '../metaGraphClient.js';
import { cachedMetaFetch, invalidateKey } from '../metaAssetCache.js';
import { sameProductKey } from './productCampaignSet.js';
import { buildWebsiteRule, ruleSignature, sourceEligibility, defaultName, cleanName, retentionDays, fail, EVENTS, LOOKALIKE_RATIOS, LOOKALIKE_COUNTRIES } from './audienceRules.js';

const FIELDS = 'id,name,subtype,approximate_count_lower_bound,approximate_count_upper_bound,delivery_status,operation_status,retention_days,rule,lookalike_spec,time_created';

export const realDeps = {
  token: getDecryptedToken,
  accounts: async () => getAllAccessibleAdAccounts(await getDecryptedToken()), // the same accounts the launch wizard offers (cached)
  list: graphList,
  post: graphPost,
  fetchPage: async (url) => {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20_000), headers: { 'user-agent': 'Mozilla/5.0' } });
    return { ok: res.ok, url: res.url || url, html: (await res.text()).slice(0, 2_000_000) };
  },
  now: () => Date.now(),
};

export async function assertAccount(adAccountId, deps = realDeps) {
  if (!/^act_\d+$/.test(String(adAccountId || ''))) fail('اختار الحساب الإعلاني الأول.');
  const accounts = await deps.accounts();
  if (!accounts.some((a) => a.id === adAccountId)) fail('الحساب الإعلاني ده مش من حساباتك المربوطة.', 403);
  return adAccountId;
}

// while Meta is still filling an audience (operation 441) it answers with a placeholder size (20 / 1000): that is not a size
const filling = (a) => a.operation_status?.code === 441 && !(Number(a.approximate_count_upper_bound) > 1000);
export const mapAudience = (a) => ({
  populating: filling(a),
  id: String(a.id), name: a.name || a.id, subtype: a.subtype || null,
  sizeLow: !filling(a) && Number(a.approximate_count_lower_bound) > 0 ? Number(a.approximate_count_lower_bound) : null,
  sizeHigh: !filling(a) && Number(a.approximate_count_upper_bound) > 0 ? Number(a.approximate_count_upper_bound) : null,
  ready: a.delivery_status?.code === 200, statusText: a.delivery_status?.description || null,
  opCode: a.operation_status?.code || null, opText: a.operation_status?.description || null,
  retentionDays: a.retention_days || null, signature: a.rule ? ruleSignature(a.rule) : null,
  lookalike: a.lookalike_spec ? { ratio: a.lookalike_spec.ratio ?? null, country: a.lookalike_spec.country || null, origin: (a.lookalike_spec.origin || []).map((o) => String(o.id)) } : null,
});

export async function listAudiences(adAccountId, { force = false, deps = realDeps } = {}) {
  await assertAccount(adAccountId, deps);
  const rows = await cachedMetaFetch(`audiences:${adAccountId}`, async () => deps.list(`/${adAccountId}/customaudiences`, { fields: FIELDS, limit: '200' }, await deps.token(), { maxPages: 5 }), { ttlMs: 3 * 60_000, force });
  return rows.map(mapAudience);
}

/** Launch validation: every chosen audience must exist on the launching account right now. */
export async function assertAudiencesExist(adAccountId, ids, deps = realDeps) {
  let have = new Set((await listAudiences(adAccountId, { deps })).map((a) => a.id));
  if (ids.some((id) => !have.has(id))) have = new Set((await listAudiences(adAccountId, { deps, force: true })).map((a) => a.id));
  const missing = ids.filter((id) => !have.has(id));
  if (missing.length) fail(`${missing.length} جمهور مختار مش موجود على الحساب الإعلاني ده — ارجع لخطوة الجمهور واختاره تاني.`);
}

/** Everything known about a product without asking Meta: its Easy Orders catalogue ids (= the pixel's content_ids) and the pages it was advertised with. */
export async function productIdentity(productId) {
  const product = await prisma.product.findUnique({ where: { id: Number(productId) || 0 }, select: { id: true, product_name: true } });
  if (!product) fail('المنتج مش موجود.', 404);
  const key = sameProductKey(product.product_name);
  const ids = (await prisma.product.findMany({ select: { id: true, product_name: true } })).filter((p) => sameProductKey(p.product_name) === key).map((p) => p.id);
  const [byUuid, launched] = await Promise.all([
    prisma.easyOrdersOrder.groupBy({ by: ['easy_orders_product_uuid'], where: { product_id: { in: ids }, easy_orders_product_uuid: { not: null } }, _count: { _all: true } }),
    prisma.ambLaunchCampaign.findMany({ where: { website_url: { not: null }, job: { product_id: { in: ids } } }, select: { website_url: true }, orderBy: { id: 'desc' }, take: 60 }),
  ]);
  const total = byUuid.reduce((s, r) => s + r._count._all, 0);
  const uuids = byUuid.map((r) => ({ id: r.easy_orders_product_uuid, orders: r._count._all })).filter((r) => r.orders >= Math.max(1, total * 0.05)).sort((a, b) => b.orders - a.orders).slice(0, 5);
  const urls = [...new Set(launched.map((r) => String(r.website_url).split('?')[0].trim()))].slice(0, 5);
  return { productId: product.id, name: product.product_name, ids, uuids, urls };
}

/** Only the owner's store pages are ever fetched (Easy Orders hosts, or a host already used by a launched campaign). */
export async function storeHosts() {
  const rows = await prisma.ambLaunchCampaign.findMany({ where: { website_url: { not: null } }, select: { website_url: true }, orderBy: { id: 'desc' }, take: 2000 });
  const hosts = new Set();
  for (const r of rows) { try { const u = new URL(r.website_url); if (u.protocol === 'https:') hosts.add(u.hostname.toLowerCase()); } catch { /* a broken old url */ } }
  return hosts;
}
export function allowedStoreUrl(url, hosts) {
  let u; try { u = new URL(String(url)); } catch { return false; }
  const h = u.hostname.toLowerCase();
  return u.protocol === 'https:' && !u.port && !u.username && (h.endsWith('.myeasyorders.com') || hosts.has(h)) && /^\/products\/[^/]+\/?$/.test(u.pathname);
}
export function parseStorePage(html) {
  const m = String(html).match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!m) return null;
  let p; try { p = JSON.parse(m[1]).props.pageProps; } catch { return null; }
  if (!p?.product?.id) return null;
  return { productUuid: String(p.product.id), name: p.product.name || null, pixels: String(p.appSettings?.fb_pixel || '').split(/[\s,]+/).filter((x) => /^\d{5,25}$/.test(x)) };
}

/**
 * May an audience be called «this product»? Only when the product's own store page says so:
 * the page's catalogue id is the one its orders carry (or the page is one this product was launched with) AND the chosen pixel is installed on that store.
 */
export async function verifyProduct({ productId, pixelId, url }, deps = realDeps) {
  const identity = await (deps.identity || productIdentity)(productId);
  const chosen = String(url || identity.urls[0] || '').trim();
  const out = { verified: false, productName: identity.name, url: chosen || null, urls: identity.urls, contentIds: [], reasons: [], pageName: null };
  if (!chosen) { out.reasons.push('مفيش رابط صفحة محفوظ للمنتج ده — الصق رابط صفحة المنتج.'); return out; }
  if (!allowedStoreUrl(chosen, await (deps.hosts || storeHosts)())) { out.reasons.push('الرابط لازم يكون صفحة منتج على متجرك (https://…/products/…).'); return out; }
  let page = null;
  try {
    const got = await cachedMetaFetch(`storePage:${chosen}`, () => deps.fetchPage(chosen), { ttlMs: 10 * 60_000 });
    if (got.ok) page = parseStorePage(got.html);
  } catch (err) { logger.warn('[audiences] store page not read', { message: err.message }); }
  if (!page) { out.reasons.push('معرفتش أقرا صفحة المنتج — اتأكد من الرابط وجرّب تاني.'); return out; }
  out.pageName = page.name;
  const inOrders = identity.uuids.some((u) => u.id === page.productUuid);
  const launchedWith = identity.urls.includes(chosen.replace(/\/$/, '')) || identity.urls.includes(chosen);
  if (!inOrders && !launchedWith) out.reasons.push(`صفحة الرابط لمنتج تاني («${page.name || '—'}») مش «${identity.name}».`);
  if (!page.pixels.includes(String(pixelId || ''))) out.reasons.push('الـ Pixel المختار مش مركّب على المتجر ده.');
  if (!out.reasons.length) { out.verified = true; out.contentIds = [...new Set([page.productUuid, ...identity.uuids.map((u) => u.id)])]; }
  return out;
}

/** What would be created for one website audience, and whether an identical one already exists on the account. No writes. */
export async function planAudience(input, deps = realDeps) {
  const { adAccountId, pixelId, event, scope = 'PRODUCT' } = input;
  const days = retentionDays(input.days);
  if (!EVENTS.includes(event)) fail('الحدث ده مش مدعوم.');
  let verification = null, contentIds = [], label = 'All';
  if (scope === 'PRODUCT') {
    verification = await verifyProduct(input, deps);
    if (!verification.verified) return { blocked: true, reasons: verification.reasons, verification };
    contentIds = verification.contentIds;
    label = (verification.url && decodeURIComponent(new URL(verification.url).pathname.split('/').filter(Boolean).pop() || '')) || verification.productName;
  }
  const rule = buildWebsiteRule({ pixelId, event, days, contentIds });
  const signature = ruleSignature(rule);
  const existing = (await listAudiences(adAccountId, { deps })).find((a) => a.signature === signature) || null;
  return { blocked: false, scope, event, days, name: input.name ? cleanName(input.name) : defaultName(label, event, days), rule, contentIds, existing, verification };
}

async function logCreated(entry, deps) {
  try {
    if (deps.log) return await deps.log(entry);
    await prisma.settings.create({ data: { id: `aud:log:${deps.now()}:${entry.audienceId}`, data: JSON.stringify(entry) } });
  } catch (err) { logger.warn('[audiences] creation not logged', { message: err.message, audienceId: entry.audienceId }); }
}

export async function createWebsiteAudience(input, actor, deps = realDeps) {
  if (input.confirm !== true) fail('لازم تأكيد صريح قبل إنشاء الجمهور على Meta.');
  const plan = await planAudience(input, deps);
  if (plan.blocked) fail(plan.reasons.join(' '));
  if (plan.existing) return { reused: true, audience: plan.existing };
  const res = await deps.post(`/${input.adAccountId}/customaudiences`, { name: plan.name, rule: plan.rule, prefill: true }, await deps.token());
  if (!res?.id) fail('Meta مرجّعتش معرّف للجمهور.', 502);
  invalidateKey(`audiences:${input.adAccountId}`);
  await logCreated({ at: new Date(deps.now()).toISOString(), actorId: actor?.id ?? null, adAccountId: input.adAccountId, kind: 'WEBSITE', audienceId: String(res.id), name: plan.name, event: plan.event, days: plan.days, scope: plan.scope, productId: Number(input.productId) || null, pixelId: String(input.pixelId), contentIds: plan.contentIds }, deps);
  return { reused: false, audience: { id: String(res.id), name: plan.name, subtype: 'WEBSITE', sizeLow: null, ready: false, statusText: 'Meta بتجهّز الجمهور', signature: ruleSignature(plan.rule) } };
}

export async function createLookalike(input, actor, deps = realDeps) {
  if (input.confirm !== true) fail('لازم تأكيد صريح قبل إنشاء الجمهور على Meta.');
  const ratio = Number(input.ratio), country = String(input.country || 'EG');
  if (!LOOKALIKE_RATIOS.includes(ratio)) fail('نسبة التشابه دي مش مدعومة.');
  if (!LOOKALIKE_COUNTRIES.includes(country)) fail('البلد المدعومة حاليًا مصر بس.');
  const all = await listAudiences(input.adAccountId, { deps, force: true });
  const source = all.find((a) => a.id === String(input.sourceId));
  const check = sourceEligibility(source);
  if (!check.ok) fail(check.reason);
  const same = all.find((a) => a.lookalike && a.lookalike.origin.includes(source.id) && a.lookalike.country === country && Math.round(Number(a.lookalike.ratio) * 100) === ratio);
  if (same) return { reused: true, audience: same };
  const name = cleanName(input.name || `LAL-${ratio}%-${country} | ${source.name}`.slice(0, 100));
  const res = await deps.post(`/${input.adAccountId}/customaudiences`, { name, subtype: 'LOOKALIKE', origin_audience_id: source.id, lookalike_spec: { type: 'similarity', ratio: ratio / 100, country } }, await deps.token());
  if (!res?.id) fail('Meta مرجّعتش معرّف للجمهور.', 502);
  invalidateKey(`audiences:${input.adAccountId}`);
  await logCreated({ at: new Date(deps.now()).toISOString(), actorId: actor?.id ?? null, adAccountId: input.adAccountId, kind: 'LOOKALIKE', audienceId: String(res.id), name, sourceId: source.id, ratio, country }, deps);
  return { reused: false, audience: { id: String(res.id), name, subtype: 'LOOKALIKE', sizeLow: null, ready: false, statusText: 'Meta بتجهّز الجمهور' } };
}

/** Weekly event totals of the pixel (every product on it). Null when Meta does not answer. */
export async function pixelEvents(pixelId, deps = realDeps) {
  if (!/^\d{5,25}$/.test(String(pixelId || ''))) return null;
  try {
    return await cachedMetaFetch(`pixelEvents:${pixelId}`, async () => {
      const end = Math.floor(deps.now() / 1000);
      const blocks = await deps.list(`/${pixelId}/stats`, { aggregation: 'event', start_time: String(end - 7 * 86400), end_time: String(end) }, await deps.token(), { maxPages: 2 });
      const totals = Object.fromEntries(EVENTS.map((e) => [e, 0]));
      for (const b of blocks) for (const d of b.data || []) if (d.value in totals) totals[d.value] += Number(d.count) || 0;
      return totals;
    }, { ttlMs: 30 * 60_000 });
  } catch (err) { logger.warn('[audiences] pixel events not read', { message: err.message }); return null; }
}
