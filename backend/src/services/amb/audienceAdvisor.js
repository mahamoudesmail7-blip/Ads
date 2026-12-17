// «مساعد الجمهور الذكي» — recommendations from verified data only (pixel totals, Meta's audience list, the saved campaign numbers, Easy Orders).
// It proposes and prepares; it never creates an audience, changes a campaign or publishes anything.
import { prisma } from '../../prisma.js';
import { logger } from '../../logger.js';
import { listAudiences, verifyProduct, pixelEvents, productIdentity, realDeps } from './audiences.js';
import { sourceEligibility, EVENT_AR } from './audienceRules.js';

const r2 = (n) => Math.round(n * 100) / 100;
const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const div = (a, b, m = 1) => (b > 0 ? r2((a / b) * m) : null);

/** Audiences that are about this product: their rule carries one of its catalogue ids. */
export function productAudiences(audiences, contentIds, pixelId) {
  return audiences.map((a) => {
    const [pixel, event, days, ids] = String(a.signature || '').split('|');
    if (!ids || (pixelId && pixel !== String(pixelId)) || !ids.split(',').some((id) => contentIds.includes(id))) return null;
    return { ...a, event, days: Number(days) };
  }).filter(Boolean);
}

export function performanceOf(rows, today) {
  if (!rows.length) return null;
  const sum = (list) => list.reduce((t, r) => { for (const k of Object.keys(t)) t[k] += r[k] || 0; return t; }, { spend: 0, impressions: 0, reach: 0, linkClicks: 0, lpv: 0, purchases: 0 });
  const metrics = (t) => ({ spend: Math.round(t.spend), purchases: t.purchases, cpa: div(t.spend, t.purchases), ctr: div(t.linkClicks, t.impressions, 100), cpm: div(t.spend, t.impressions, 1000), cr: div(t.purchases, t.lpv, 100), frequency: div(t.impressions, t.reach) });
  const day = (n) => new Date(Date.parse(today + 'T00:00:00Z') - n * 86400000).toISOString().slice(0, 10);
  return { last30: metrics(sum(rows)), last7: metrics(sum(rows.filter((r) => r.date > day(7)))), prev7: metrics(sum(rows.filter((r) => r.date > day(14) && r.date <= day(7)))) };
}

/** Pure. Every item says what, why, on which numbers, how sure, what it cannot tell, and the next step. */
export function recommend({ product, verification, events, audiences, performance: perf, orders30, selection = {}, budgetDaily = null }) {
  const out = [];
  const add = (x) => out.push({ data: [], limits: '', confidence: 'متوسطة', action: null, ...x });
  if (!product) { add({ id: 'no-product', type: 'info', title: 'اختار المنتج علشان أقدر أحلل', why: 'من غير منتج مفيش أوردرات ولا حملات أبني عليها.', confidence: 'عالية', next: 'ارجع لخطوة «المنتج».' }); return out; }
  const mine = verification?.verified ? productAudiences(audiences, verification.contentIds) : [];
  const include = selection.include || [], exclude = selection.exclude || [];
  const purchasers = mine.filter((a) => a.event === 'Purchase');

  if (verification && !verification.verified) add({ id: 'tracking', type: 'tracking', title: 'تتبّع المنتج على الـ Pixel مش متأكدين منه', why: verification.reasons.join(' '), confidence: 'عالية', limits: 'من غير التأكيد ده مش هعمل جمهور باسم المنتج، ولا أقترح استبعاد مشترينه.', next: 'اختار الـ Pixel الصح أو الصق رابط صفحة المنتج واضغط «تحقّق».' });
  if (events) {
    const missing = ['ViewContent', 'InitiateCheckout', 'Purchase'].filter((e) => !events[e]);
    if (missing.length) add({ id: 'pixel', type: 'tracking', title: 'فيه أحداث مش بتوصل للـ Pixel', why: `مفيش أي ${missing.join(' / ')} في آخر 7 أيام.`, confidence: 'عالية', data: Object.entries(events).map(([k, v]) => `${k}: ${num(v)}`), limits: 'الأرقام دي لكل المنتجات على الـ Pixel.', next: 'راجع إعدادات الـ Pixel في المتجر.' });
  }

  if (mine.length) add({ id: 'reuse', type: 'reuse', title: 'عندك جمهور جاهز للمنتج — استخدمه بدل ما تعمل واحد جديد', why: 'Meta عندها جماهير قاعدتها على نفس رقم المنتج.', confidence: 'عالية', data: mine.slice(0, 4).map((a) => `${a.name} — ${EVENT_AR[a.event] || a.event} ${a.days} يوم — ${a.sizeLow ? `~${num(a.sizeLow)}` : 'الحجم لسه غير متاح'}`), next: 'ضيفه للـ Ad Set أو استبعده.', action: { kind: 'use', ids: mine.map((a) => ({ id: a.id, name: a.name, event: a.event })) } });

  const warm = events ? (events.AddToCart || 0) + (events.InitiateCheckout || 0) : 0;
  if (verification?.verified && orders30 > 0 && (!events || warm > 0 || events.ViewContent > 0)) {
    const behavior = events && events.InitiateCheckout >= Math.max(100, events.AddToCart) ? 'InitiateCheckout' : events && events.AddToCart >= 100 ? 'AddToCart' : 'ViewContent';
    const days = behavior === 'ViewContent' ? 30 : 14;
    if (!mine.some((a) => a.event === behavior)) add({ id: 'remarketing', type: 'remarketing', title: `فرصة لاختبار Remarketing للناس اللي ${EVENT_AR[behavior]} وماشتروش`, why: 'دول شافوا المنتج أو بدأوا الشراء، فاستهدافهم مع استبعاد المشترين اختبار منطقي.', confidence: orders30 >= 50 ? 'متوسطة' : 'منخفضة', data: [`أوردرات المنتج آخر 30 يوم: ${num(orders30)}`, ...(events ? [`على الـ Pixel آخر 7 أيام (كل المنتجات): ${behavior} ${num(events[behavior])}`] : [])], limits: 'حجم جمهور المنتج لوحده مش معروف غير بعد ما يتعمل. ومفيش ضمان إن النتيجة هتكون أحسن من Broad.', next: `جهّز جمهور ${days} يوم واستبعد مشتري المنتج.`, action: { kind: 'remarketing', event: behavior, days, excludePurchasers: true } });
  }

  const eligible = purchasers.find((a) => sourceEligibility(a).ok) || mine.find((a) => sourceEligibility(a).ok);
  if (eligible) add({ id: 'lookalike', type: 'lookalike', title: 'عندك جمهور مصدر ينفع لعمل Lookalike في مصر', why: 'المصدر فيه العدد اللي Meta بتطلبه (100 على الأقل).', confidence: 'متوسطة', data: [`${eligible.name} — ~${num(eligible.sizeLow)}`], limits: 'الأفضل تختبره في Ad Set لوحدها علشان تعرف تقارنه.', next: 'اعمل Lookalike 1% وقارنه بالـ Broad.', action: { kind: 'lookalike', sourceId: eligible.id, ratio: 1 } });
  else if (verification?.verified && orders30 >= 150 && !purchasers.length) add({ id: 'purchasers', type: 'custom', title: 'اعمل جمهور مشترين المنتج', why: 'ينفع للاستبعاد، ولو وصل 100 شخص ينفع مصدر لـ Lookalike.', confidence: 'متوسطة', data: [`أوردرات آخر 30 يوم: ${num(orders30)}`], limits: 'Meta بتحسب اللي الـ Pixel عرف يطابقهم بس، فالعدد هيبقى أقل من الأوردرات.', next: 'جهّز جمهور Purchase لآخر 180 يوم.', action: { kind: 'purchasers', days: 180 } });

  if (include.length && !exclude.some((x) => purchasers.some((p) => p.id === x.id)) && selection.mode === 'REMARKETING') add({ id: 'exclusion', type: 'warning', title: 'مشتري المنتج مش مستبعدين', why: 'من غير الاستبعاد ممكن تدفع على ناس اشترت خلاص.', confidence: purchasers.length ? 'عالية' : 'متوسطة', next: purchasers.length ? 'ضيف جمهور المشترين للاستبعاد.' : 'اعمل جمهور Purchase للمنتج واستبعده.', action: purchasers.length ? { kind: 'exclude', ids: purchasers.map((a) => ({ id: a.id, name: a.name, event: a.event })) } : { kind: 'purchasers', days: 180 } });

  const picked = audiences.filter((a) => include.some((x) => x.id === a.id));
  const small = picked.filter((a) => a.sizeHigh && a.sizeHigh < 1000);
  if (small.length) add({ id: 'small', type: 'warning', title: 'جمهور مختار صغير', why: 'الجمهور الصغير ممكن مايصرفش الميزانية ويتكرر بسرعة.', confidence: 'متوسطة', data: small.map((a) => `${a.name}: أقل من ${num(a.sizeHigh)}${budgetDaily ? ` — الميزانية اليومية ${num(budgetDaily)} ج` : ''}`), next: 'وسّع المدة أو ادمج أكتر من جمهور في نفس الـ Ad Set.' });
  const dup = new Map();
  for (const a of audiences) if (a.signature) dup.set(a.signature, [...(dup.get(a.signature) || []), a]);
  const twins = [...dup.values()].find((l) => l.length > 1 && l.some((a) => mine.some((m) => m.id === a.id)));
  if (twins) add({ id: 'duplicate', type: 'info', title: 'فيه جماهير مكررة للمنتج', why: 'نفس القاعدة بالظبط بأكتر من اسم.', confidence: 'عالية', data: twins.map((a) => a.name), next: 'استخدم واحد منهم بس.' });

  if (perf?.last7.cpa && perf.prev7.cpa && perf.prev7.purchases >= 10 && perf.last7.cpa > perf.prev7.cpa * 1.3) add({ id: 'decline', type: 'warning', title: 'تكلفة الأوردر على المنتج زادت الأسبوع ده', why: 'قبل ما تغيّر الجمهور راجع الإعلان وصفحة المنتج.', confidence: 'متوسطة', data: [`CPA آخر 7 أيام ${num(perf.last7.cpa)} ج — قبلها ${num(perf.prev7.cpa)} ج`, `CTR ${num(perf.last7.ctr)}% ← ${num(perf.prev7.ctr)}%`], limits: 'أرقام الحساب الإعلاني المختار بس.', next: 'جرّب كرييتف جديد أو جمهور في Ad Set منفصلة.' });
  if (perf?.last7.frequency && perf.last7.frequency > 2) add({ id: 'frequency', type: 'warning', title: 'التكرار عالي', why: 'نفس الناس بتشوف الإعلان كتير.', confidence: 'متوسطة', data: [`متوسط التكرار اليومي آخر 7 أيام: ${num(perf.last7.frequency)}`], next: 'وسّع الجمهور أو غيّر الإعلانات.' });

  if (orders30 < 50 || !out.some((x) => ['remarketing', 'lookalike', 'reuse'].includes(x.type))) add({ id: 'broad', type: 'broad', title: orders30 < 50 ? 'البيانات لسه قليلة — ابدأ Broad' : 'Broad هو الاختيار الآمن دلوقتي', why: orders30 < 50 ? 'مع أوردرات قليلة، تقسيم الجمهور بيصغّره من غير دليل إنه أحسن.' : 'مفيش جمهور للمنتج متأكدين منه يبرر التضييق.', confidence: orders30 < 50 ? 'متوسطة' : 'منخفضة', data: [`أوردرات المنتج آخر 30 يوم: ${num(orders30)}`], next: 'سيب الاستهداف Broad واجمع بيانات.', action: { kind: 'broad' } });
  return out;
}

async function productRows(identity, adAccountId) {
  const { productLookup } = await import('./productAnalytics.js');
  const { dbStore } = await import('./productAnalyticsStore.js');
  const { actionsOf } = await import('./productAnalyticsMath.js');
  const look = await productLookup({ store: dbStore(prisma), campaigns: true });
  const key = look.keyOfName(identity.name);
  const ids = [...look.keyOfCampaign].filter(([, k]) => k === key).map(([id]) => id);
  if (!ids.length) return [];
  const since = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
  const rows = await prisma.$queryRaw`SELECT DISTINCT ON (campaign_id, date_start) date_start, spend, impressions, reach, meta_purchases, landing_page_views, actions_json FROM "meta_performance_snapshots"
    WHERE ad_account_id = ${adAccountId} AND level = 'campaign' AND campaign_id = ANY(${ids}) AND date_start >= ${since} ORDER BY campaign_id, date_start, snapshot_at DESC`;
  return rows.map((r) => ({ date: r.date_start, spend: Number(r.spend) || 0, impressions: r.impressions || 0, reach: r.reach || 0, purchases: r.meta_purchases || 0, lpv: r.landing_page_views || 0, linkClicks: actionsOf(r.actions_json).linkClicks }));
}

export async function adviseAudience({ adAccountId, productId, pixelId, url, selection, budgetDaily }, deps = realDeps) {
  const notes = [];
  const soft = async (label, fn, fallback) => { try { return await fn(); } catch (err) { logger.warn(`[audienceAdvisor] ${label}`, { message: err.message }); notes.push(`${label}: ${err.status ? err.message : 'مش متاح دلوقتي'}`); return fallback; } };
  const audiences = await soft('قايمة الجماهير', () => listAudiences(adAccountId, { deps }), []);
  const identity = productId ? await soft('المنتج', () => productIdentity(productId), null) : null;
  const [verification, events, rows, orders30] = await Promise.all([
    identity && pixelId ? soft('التحقق من المنتج', () => verifyProduct({ productId, pixelId, url }, { ...deps, identity: async () => identity }), null) : null,
    pixelId ? pixelEvents(pixelId, deps) : null,
    identity ? soft('أرقام الحملات', () => productRows(identity, adAccountId), []) : [],
    identity ? soft('الأوردرات', async () => (await prisma.easyOrdersOrder.findMany({ where: { product_id: { in: identity.ids }, date: { gte: new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10) } }, distinct: ['order_id'], select: { order_id: true } })).length, 0) : 0,
  ]);
  const perf = performanceOf(rows, new Date().toISOString().slice(0, 10));
  const product = identity ? { id: identity.productId, name: identity.name } : null;
  return {
    product, verification, events, performance: perf, orders30, notes,
    recommendations: recommend({ product, verification, events, audiences, performance: perf, orders30, selection, budgetDaily }),
  };
}
