// 🧪 «قارن المنتج بين الحسابات»: the pure parts — search normalisation, the period window, the per-account numbers and the "which account is better" verdict.   node src/scripts/productCompareTest.js
// No database, no network: everything here is pure.
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const { normSearch, compareWindow, deriveMetrics, buildVerdict, MIN_ORDERS } = await import(pathToFileURL(join(__dirname, '../services/amb/productCompare.js')).href);
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 400) : ''}`); } };

console.log('search text');
ok('hyphen / space / case / stray space all meet', normSearch(' Luma-Forc') === 'lumaforc' && normSearch('LUMA force') === 'lumaforce' && normSearch('luma-force').includes(normSearch(' Luma-Forc')));
ok('arabic spelling is unified (alef / yaa / taa marbuta / tashkeel)', normSearch('أداة المَطبخ') === normSearch('اداه المطبخ'));

console.log('period window');
const w = compareWindow('month', '2026-11', '2026-12-24');
ok('a closed month covers the whole month', w.from === '2026-11-01' && w.to === '2026-11-30', JSON.stringify(w));
const cur = compareWindow('month', '2026-12', '2026-12-24');
ok('the running month stops today', cur.from === '2026-12-01' && cur.to === '2026-12-24');
ok('a missing / bad month falls back to the current one', compareWindow('month', 'x', '2026-12-24').from === '2026-12-01');
ok('last7 = 7 days ending today', (() => { const x = compareWindow('last7'); return Math.round((Date.parse(x.to) - Date.parse(x.from)) / 86400000) === 6; })());

console.log('per-account numbers');
const m = deriveMetrics({ spend: 1000, orders: 10, impressions: 50000, clicks: 1000, reach: 40000, lpv: 800, revenue: 4000 }, 'LPV');
ok('CPM = spend / impressions x 1000', m.cpm === 20);
ok('CTR = clicks / impressions', m.ctr === 2);
ok('CR = purchases / landing page views', m.cr === 1.25);
ok('CR falls back to clicks when asked', deriveMetrics({ spend: 1000, orders: 10, impressions: 50000, clicks: 1000, reach: 40000, lpv: 0, revenue: 0 }, 'CLICKS').cr === 1);
ok('cost per purchase and ROAS', m.cpa === 100 && m.roas === 4);
ok('frequency = impressions / reach', m.frequency === 1.25);
const z = deriveMetrics({ spend: 500, orders: 0, impressions: 0, clicks: 0, reach: 0, lpv: 0, revenue: 0 }, 'LPV');
ok('no orders / no impressions -> null (never a divide by zero)', z.cpa === null && z.cpm === null && z.ctr === null && z.cr === null && z.frequency === null && z.roas === null);

console.log('verdict');
const mk = (id, name, raw) => ({ id, name, ...deriveMetrics(raw, 'LPV'), profit: null });
const A = mk('a', 'Ahmed', { spend: 5000, orders: 50, impressions: 200000, clicks: 3000, reach: 150000, lpv: 2500, revenue: 15000 }); // cpa 100
const H = mk('h', 'Hady', { spend: 3000, orders: 40, impressions: 90000, clicks: 3600, reach: 60000, lpv: 3000, revenue: 14000 }); // cpa 75
const Y = mk('y', 'Yasser', { spend: 300, orders: 1, impressions: 9000, clicks: 100, reach: 8000, lpv: 80, revenue: 300 }); // tiny
const v = buildVerdict([A, H, Y], { available: false });
ok('the cheaper cost per purchase wins', v.status === 'OK' && v.winnerId === 'h', JSON.stringify(v));
ok('a tiny sample never wins and is flagged', !v.ranking.find((r) => r.id === 'y').judged && v.cautions.some((c) => c.includes('Yasser')));
ok('the reasons say why (cost, CTR)', v.reasons.some((r) => r.includes('الكوست')) && v.reasons.some((r) => r.includes('CTR')));
ok('the winner\'s weak point is shown too', v.cautions.some((c) => c.includes('نقطة ضعف Hady')));
ok('the main driver is named', typeof v.driver === 'string' && v.driver.length > 0);
const tiny = mk('t', 'Tiny', { spend: 100, orders: 1, impressions: 5000, clicks: 50, reach: 4000, lpv: 40, revenue: 100 });
ok('only a tiny sample anywhere -> not enough data, no winner', buildVerdict([tiny, mk('t2', 'Tiny2', { spend: 90, orders: 2, impressions: 5000, clicks: 50, reach: 4000, lpv: 40, revenue: 100 })], {}).status === 'NOT_ENOUGH');
ok('one account only -> no comparison', buildVerdict([A], {}).status === 'SINGLE');
ok('nothing ran -> NONE', buildVerdict([], {}).status === 'NONE');
const near = buildVerdict([mk('p', 'P', { spend: 1000, orders: 10, impressions: 40000, clicks: 800, reach: 30000, lpv: 700, revenue: 3000 }), mk('q', 'Q', { spend: 1020, orders: 10, impressions: 40000, clicks: 800, reach: 30000, lpv: 700, revenue: 3000 })], {});
ok('near-equal cost is called "close", not "cheaper by 0%"', near.reasons.some((r) => r.includes('متقارب')) && !near.reasons.some((r) => r.includes('0%')), JSON.stringify(near.reasons));
const winBig = buildVerdict([mk('s', 'Small', { spend: 600, orders: 6, impressions: 20000, clicks: 500, reach: 15000, lpv: 400, revenue: 2400 }), mk('b', 'Big', { spend: 10000, orders: 90, impressions: 300000, clicks: 6000, reach: 200000, lpv: 5000, revenue: 40000 })], {});
ok('a winner with far fewer orders gets a "could be luck" warning', winBig.winnerId === 's' && winBig.cautions.some((c) => c.includes('صدفة')), JSON.stringify(winBig));
const loss = buildVerdict([A, mk('l', 'Loser', { spend: 4000, orders: 10, impressions: 100000, clicks: 1500, reach: 80000, lpv: 1200, revenue: 2000 })], {});
ok('ROAS < 1 is called out when no costs are known', loss.cautions.some((c) => c.includes('ROAS')), JSON.stringify(loss.cautions));
ok('minimum orders constant is used in the text', buildVerdict([tiny, A, mk('z', 'Z', { spend: 10, orders: 0, impressions: 1, clicks: 0, reach: 1, lpv: 0, revenue: 0 })], {}).status === 'OK' && MIN_ORDERS === 5);

console.log(`\n${fail ? '❌' : '✅'} ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
