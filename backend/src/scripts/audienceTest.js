// «الجمهور والاستهداف»: rules, product verification, confirm + write safety, launch payload and the advisor. No database, no Meta.
import { buildWebsiteRule, ruleSignature, sourceEligibility, cleanAudienceSelection, defaultName, retentionDays } from '../services/amb/audienceRules.js';
import { listAudiences, planAudience, createWebsiteAudience, createLookalike, verifyProduct, assertAudiencesExist, allowedStoreUrl, parseStorePage } from '../services/amb/audiences.js';
import { recommend, performanceOf, productAudiences } from '../services/amb/audienceAdvisor.js';
import { validateTargeting } from '../services/amb/launchBuilder.js';
import { buildTargeting } from '../services/amb/launchPublish.js';

let passed = 0, failed = 0;
const ok = (name, cond) => { if (cond) passed += 1; else { failed += 1; console.log(`FAIL ✗ ${name}`); } };
const throws = async (name, fn, part) => { try { await fn(); ok(name, false); } catch (e) { ok(name, !part || e.message.includes(part)); if (part && !e.message.includes(part)) console.log('   got:', e.message); } };

const UUID = 'b6bc54fe-4e87-4e9a-91a2-82d17d1108f4', OTHER = '11111111-2222-3333-4444-555555555555';
const PIXEL = '2880059225530931', ACT = 'act_877011384919552', URL1 = 'https://www.shop-test.com/products/Nail-clipper';
const html = (uuid = UUID, pixels = `700029929286468\n${PIXEL}`) => `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { product: { id: uuid, name: 'قصافة' }, appSettings: { fb_pixel: pixels } } } })}</script></html>`;
const identity = { productId: 7, name: 'قصافة', ids: [7], uuids: [{ id: UUID, orders: 40 }], urls: [] };
let posts = [], logs = [], meta = [], pageHtml = html(), account = 0;
const deps = () => ({
  token: async () => 'test-token', accounts: async () => [{ id: ACT }, ...Array.from({ length: 40 }, (_, i) => ({ id: `act_${i + 1}` }))],
  list: async () => meta, post: async (path, body) => { posts.push({ path, body }); return { id: '900000000000' + posts.length }; }, get: async () => null,
  fetchPage: async (url) => ({ ok: true, url, html: pageHtml }), identity: async () => identity, hosts: async () => new Set(['www.shop-test.com']), log: async (e) => logs.push(e), now: () => 1_800_000_000_000,
});
const nextAccount = () => `act_${++account}`; // every case reads a fresh (uncached) account

// ---- rules
const rule = buildWebsiteRule({ pixelId: PIXEL, event: 'AddToCart', days: 14, contentIds: [UUID] });
ok('retention in seconds', rule.inclusions.rules[0].retention_seconds === 14 * 86400);
ok('event filter and content_ids', rule.inclusions.rules[0].filter.filters[0].value === 'AddToCart' && rule.inclusions.rules[0].filter.filters[1].filters[0].field === 'content_ids');
ok('signature round trip (object and string)', ruleSignature(rule) === `${PIXEL}|AddToCart|14|${UUID}` && ruleSignature(JSON.stringify(rule)) === ruleSignature(rule));
ok('another product never matches', ruleSignature(buildWebsiteRule({ pixelId: PIXEL, event: 'AddToCart', days: 14, contentIds: [OTHER] })) !== ruleSignature(rule));
ok('a url rule is never treated as a match', ruleSignature({ inclusions: { rules: [{ event_sources: [{ id: PIXEL }], retention_seconds: 86400, filter: { operator: 'and', filters: [{ field: 'url', operator: 'i_contains', value: 'x' }] } }] } }) === null);
await throws('retention over 180', () => retentionDays(200), '180');
await throws('unknown event', () => buildWebsiteRule({ pixelId: PIXEL, event: 'Lead', days: 7 }), 'مدعوم');
ok('default name', defaultName('LumiSense', 'AddToCart', 14) === 'LumiSense-ATC-14D');

// ---- product verification
ok('parse store page', parseStorePage(html()).productUuid === UUID && parseStorePage(html()).pixels.includes(PIXEL));
ok('only store product pages are fetched', allowedStoreUrl(URL1, new Set(['www.shop-test.com'])) && !allowedStoreUrl('http://www.shop-test.com/products/x', new Set(['www.shop-test.com'])) && !allowedStoreUrl('https://169.254.169.254/products/x', new Set(['www.shop-test.com'])) && !allowedStoreUrl('https://evil.example/products/x', new Set(['www.shop-test.com'])) && !allowedStoreUrl('https://www.shop-test.com/admin', new Set(['www.shop-test.com'])));
let v = await verifyProduct({ productId: 7, pixelId: PIXEL, url: URL1 }, deps());
ok('verified by catalogue id + pixel', v.verified && v.contentIds.includes(UUID));
pageHtml = html(OTHER); v = await verifyProduct({ productId: 7, pixelId: PIXEL, url: URL1 + '-b' }, deps());
ok('another product\'s page is refused', !v.verified && v.reasons.join().includes('منتج تاني'));
pageHtml = html(UUID, '700029929286468'); v = await verifyProduct({ productId: 7, pixelId: PIXEL, url: URL1 + '-c' }, deps());
ok('pixel not installed on the store is refused', !v.verified && v.reasons.join().includes('Pixel'));
v = await verifyProduct({ productId: 7, pixelId: PIXEL }, deps());
ok('no page at all = not verified, no guess', !v.verified && v.contentIds.length === 0);
pageHtml = html();

// ---- plan / create
const base = () => ({ adAccountId: nextAccount(), productId: 7, pixelId: PIXEL, url: URL1, event: 'AddToCart', days: 14, scope: 'PRODUCT' });
let p = await planAudience(base(), deps());
ok('plan writes nothing', posts.length === 0 && !p.blocked && p.name === 'Nail-clipper-ATC-14D' && !p.existing);
await throws('no confirm, no creation', () => createWebsiteAudience(base(), { id: 1 }, deps()), 'تأكيد');
ok('still nothing sent', posts.length === 0);
let b = base(); let r = await createWebsiteAudience({ ...b, confirm: true }, { id: 1 }, deps());
ok('created on the chosen account', !r.reused && posts[0].path === `/${b.adAccountId}/customaudiences` && ruleSignature(posts[0].body.rule) === ruleSignature(rule) && posts[0].body.prefill === true);
ok('creation is logged', logs.length === 1 && logs[0].actorId === 1 && logs[0].audienceId === r.audience.id && !JSON.stringify(logs).includes('test-token'));
meta = [{ id: '777000000001', name: 'موجود', subtype: 'WEBSITE', approximate_count_lower_bound: 500, delivery_status: { code: 200 }, operation_status: { code: 200 }, rule: JSON.stringify(rule) }];
posts = []; r = await createWebsiteAudience({ ...base(), confirm: true }, { id: 1 }, deps());
ok('same rule exists → reused, nothing created', r.reused && r.audience.id === '777000000001' && posts.length === 0);
pageHtml = html(OTHER); await throws('unverified product is never created', () => createWebsiteAudience({ ...base(), url: URL1 + '-d', confirm: true }, { id: 1 }, deps()), 'منتج تاني'); pageHtml = html();
ok('nothing sent for it', posts.length === 0);
await throws('account outside the connection', () => listAudiences('act_999999', { deps: deps() }), 'مش من حساباتك');

// ---- lookalike
ok('too small', !sourceEligibility({ sizeLow: 20 }).ok && sourceEligibility({ sizeLow: 500, opCode: 200 }).ok && !sourceEligibility({ sizeLow: 500, subtype: 'LOOKALIKE' }).ok);
meta = [{ id: '777000000001', name: 'مصدر', subtype: 'WEBSITE', approximate_count_lower_bound: 500, operation_status: { code: 200 } }, { id: '777000000002', name: 'صغير', approximate_count_lower_bound: 20 }];
await throws('lookalike needs confirm', () => createLookalike({ adAccountId: nextAccount(), sourceId: '777000000001', ratio: 1 }, null, deps()), 'تأكيد');
await throws('ineligible source', () => createLookalike({ adAccountId: nextAccount(), sourceId: '777000000002', ratio: 1, confirm: true }, null, deps()), '100');
await throws('unsupported ratio', () => createLookalike({ adAccountId: nextAccount(), sourceId: '777000000001', ratio: 7, confirm: true }, null, deps()), 'مدعومة');
posts = []; r = await createLookalike({ adAccountId: nextAccount(), sourceId: '777000000001', ratio: 3, confirm: true }, { id: 1 }, deps());
ok('lookalike spec', posts[0].body.subtype === 'LOOKALIKE' && posts[0].body.origin_audience_id === '777000000001' && posts[0].body.lookalike_spec.ratio === 0.03 && posts[0].body.lookalike_spec.country === 'EG');
meta.push({ id: '777000000003', name: 'LAL', subtype: 'LOOKALIKE', lookalike_spec: { ratio: 0.03, country: 'EG', origin: [{ id: '777000000001' }] } });
posts = []; r = await createLookalike({ adAccountId: nextAccount(), sourceId: '777000000001', ratio: 3, confirm: true }, { id: 1 }, deps());
ok('existing lookalike reused', r.reused && posts.length === 0);
await assertAudiencesExist(nextAccount(), ['777000000001'], deps()); ok('known audience passes', true);
await throws('unknown audience blocks the launch', () => assertAudiencesExist(nextAccount(), ['777000000099'], deps()), 'مش موجود');

// ---- Meta still filling an audience: its placeholder is not a size
meta = [{ id: '777000000004', name: 'new', subtype: 'WEBSITE', approximate_count_lower_bound: 20, approximate_count_upper_bound: 20, delivery_status: { code: 200 }, operation_status: { code: 441, description: 'filling' } }];
const [fill] = await listAudiences(nextAccount(), { deps: deps() });
ok('filling audience has no size', fill.populating && fill.sizeLow === null && fill.sizeHigh === null);
ok('filling is not reported as a Meta block', !sourceEligibility(fill).ok && sourceEligibility(fill).reason.includes('حجم') && sourceEligibility({ sizeLow: 5000, opCode: 441 }).ok);

// ---- selection + launch payload
const inc = [{ id: '777000000001', name: 'a' }], exc = [{ id: '777000000002', name: 'b' }];
await throws('same audience both sides', () => cleanAudienceSelection('CUSTOM_AUDIENCE', { include: inc, exclude: inc }), 'مع بعض');
await throws('remarketing needs an audience', () => cleanAudienceSelection('REMARKETING', { exclude: exc }), 'Remarketing');
await throws('bad id', () => cleanAudienceSelection('CUSTOM_AUDIENCE', { include: [{ id: 'abc' }] }), 'غير صالح');
ok('exclusion alone is allowed', cleanAudienceSelection('CUSTOM_AUDIENCE', { exclude: exc }).exclude.length === 1);
const state = { mode: 'REMARKETING', genders: 'ALL', ageMin: 20, ageMax: 45, geoRegions: [], placementsMode: 'AUTOMATIC', interests: [{ id: '6003', name: 'x' }], audiences: { include: inc, exclude: exc, suggest: false } };
const job = (t) => ({ platforms_json: '["facebook"]', config_json: JSON.stringify({ targeting: validateTargeting(t) }) });
let t = buildTargeting(job(state));
ok('original: exactly these audiences', t.custom_audiences[0].id === '777000000001' && t.excluded_custom_audiences[0].id === '777000000002' && t.targeting_automation.advantage_audience === 0 && t.age_min === 20 && !t.flexible_spec);
t = buildTargeting(job({ ...state, audiences: { include: inc, exclude: exc, suggest: true } }));
ok('advantage+: suggestion, Meta limits respected', t.targeting_automation.advantage_audience === 1 && t.age_max === 65 && t.age_min === 20 && !t.genders && t.excluded_custom_audiences.length === 1);
ok('BROAD unchanged', validateTargeting({ mode: 'BROAD', audiences: { include: inc } }) === null);
const custom = validateTargeting({ mode: 'CUSTOM', genders: 'ALL', ageMin: 18, ageMax: 65, audiences: { include: inc } });
ok('CUSTOM ignores audiences left in the state', !custom.audiences && !buildTargeting({ platforms_json: '["facebook"]', config_json: JSON.stringify({ targeting: custom }) }).custom_audiences);

// ---- advisor
const mine = [{ id: '1', name: 'P-PUR', event: 'Purchase', signature: `${PIXEL}|Purchase|180|${UUID}`, sizeLow: 300, sizeHigh: 400, opCode: 200 }, { id: '2', name: 'other', signature: `${PIXEL}|Purchase|180|${OTHER}`, sizeLow: 5000 }];
ok('only this product\'s audiences', productAudiences(mine, [UUID], PIXEL).map((a) => a.id).join() === '1');
const ver = { verified: true, contentIds: [UUID], reasons: [] }, ev = { ViewContent: 900, AddToCart: 30, InitiateCheckout: 400, Purchase: 90 };
let recs = recommend({ product: { id: 7 }, verification: ver, events: ev, audiences: mine, performance: null, orders30: 200, selection: { mode: 'REMARKETING', include: [{ id: '1' }], exclude: [] } });
ok('reuse + remarketing + lookalike + purchaser exclusion', ['reuse', 'remarketing', 'lookalike', 'exclusion'].every((id) => recs.some((x) => x.id === id)));
ok('every recommendation explains itself', recs.every((x) => x.title && x.why && x.confidence && x.next && Array.isArray(x.data)));
recs = recommend({ product: { id: 7 }, verification: { verified: false, reasons: ['مش متأكدين'] }, events: ev, audiences: mine, performance: null, orders30: 3 });
ok('unverified: tracking warning + broad, never a product audience', recs.some((x) => x.id === 'tracking') && recs.some((x) => x.id === 'broad') && !recs.some((x) => ['reuse', 'remarketing', 'lookalike', 'purchasers'].includes(x.id)));
const perf = performanceOf([{ date: '2026-12-16', spend: 1000, impressions: 1000, reach: 300, linkClicks: 20, lpv: 10, purchases: 10 }, { date: '2026-12-08', spend: 500, impressions: 1000, reach: 900, linkClicks: 20, lpv: 10, purchases: 10 }], '2026-12-17');
ok('metrics', perf.last7.cpa === 100 && perf.prev7.cpa === 50 && perf.last30.cpm === 750);
recs = recommend({ product: { id: 7 }, verification: ver, events: ev, audiences: [], performance: perf, orders30: 100 });
ok('decline and frequency warnings from real numbers', recs.some((x) => x.id === 'decline') && recs.some((x) => x.id === 'frequency'));

console.log(`audienceTest: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
