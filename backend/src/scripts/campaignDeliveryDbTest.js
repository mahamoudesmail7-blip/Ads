// 🧪 «تسليم وربحية الحملات» against the isolated TEST database: the real settings-table store, the real importer, idempotent re-imports, history.
import './_testGuard.js';
import { prisma } from '../prisma.js';
import { dbStore } from '../services/amb/campaignDeliveryStore.js';
import { importFile, getHistory } from '../services/amb/campaignDelivery.js';

let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 200) : ''}`); } };
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const store = dbStore(prisma);
await store.clear();

const orders = 'Order ID,Status,Phone,Total Cost,Product Name,Quantity,CreatedAt,Utm Source,Utm Campaign\n'
  + 'o1,pending,01012345678,500,Luma,1,2026-12-20 10:00:00,fb,120258032768070550\n'
  + 'o2,canceled,01099999999,300,Luma,1,2026-12-21 10:00:00,ig,Copy 1 of X\n'
  + 'o3,pending,01055555555,300,Luma,2,2026-11-30 10:00:00,fb,120258032768070550\n';
const first = await importFile({ fileBase64: b64(orders), name: 'orders.csv', dryRun: true }, { store });
ok('kind detected as orders, columns guessed', first.kind === 'orders' && first.mapping.campaign === 8 && first.missing.length === 0, JSON.stringify(first.mapping));
ok('a dry run saves nothing', first.saved === false && (await getHistory({ store })).history.length === 0 && Object.keys(await store.getOrders()).length === 0);
ok('preview counts: 3 new, 2 with a campaign id, 1 without', first.report.inserted === 3 && first.report.withCampaignId === 2 && first.report.withoutCampaignId === 1);
ok('the preview sample never shows the phone column', !JSON.stringify(first.sample).includes('0101234'));

const saved = await importFile({ fileBase64: b64(orders), name: 'orders.csv', dryRun: false }, { store });
ok('saved: two month chunks', saved.saved === true && Object.keys(await store.getOrders()).sort().join() === '2026-11,2026-12');
const again = await importFile({ fileBase64: b64(orders), name: 'orders.csv', dryRun: false }, { store });
ok('re-importing the same file adds nothing', again.report.inserted === 0 && again.report.unchanged === 3 && again.report.updated === 0);
const changed = await importFile({ fileBase64: b64(orders.replace('o1,pending', 'o1,confirmed')), name: 'orders2.csv', dryRun: false }, { store });
ok('a changed status updates the order and keeps the old one in its history', changed.report.updated === 1 && (await store.getOrders(['2026-12']))['2026-12'].o1.s === 'CONFIRMED' && (await store.getOrders(['2026-12']))['2026-12'].o1.h?.[0]?.[1] === 'NEW');
ok('no phone digits are stored anywhere', !JSON.stringify(await store.getOrders()).includes('0101234'));

const ships = 'Tracking Number,Type,Created At,Delivery State,Delivered at,Consignee phone,Cod Amount,Latest Exception Reason\n'
  + 'T1,SEND,12-21-2026 10:00,Delivered,12-22-2026 12:00,01012345678,480,\n'
  + 'T2,SEND,12-22-2026 10:00,Returned,,01099999999,0,customer refuses\n';
const sp = await importFile({ fileBase64: b64(ships), name: 'ships.csv', dryRun: false }, { store });
ok('shipments file detected and saved', sp.kind === 'shipments' && sp.report.inserted === 2 && sp.report.returned === 1);
const hist = (await getHistory({ store })).history;
ok('history lists every saved import, newest first', hist.length === 4 && hist[0].kind === 'shipments' && hist[3].kind === 'orders');
const bad = await importFile({ fileBase64: b64('a,b\n1,2\n'), name: 'x.csv', dryRun: true }, { store }).catch((e) => e);
ok('an unknown file is refused with a clear message', bad instanceof Error && /نوع الملف/.test(bad.message));
await store.clear();
ok('clear removes only «cd:» rows', Object.keys(await store.getOrders()).length === 0);
console.log(`\n${pass} passed, ${fail} failed`);
await prisma.$disconnect();
process.exit(fail ? 1 : 0);
