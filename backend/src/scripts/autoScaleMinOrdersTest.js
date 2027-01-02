// Auto scale: the owner's «أقل عدد أوردرات» (general + per ad account) and the picking window — offline.
//   node src/scripts/runIsolatedSuites.mjs autoScaleMinOrdersTest
import './_testGuard.js';
import 'dotenv/config';
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);
const read = (rel) => fs.readFileSync(join(__dirname, rel), 'utf8');
let pass = 0, fail = 0; const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n); } else { fail++; console.log('  ✗', n, x); } };
const { DEFAULTS, validateConfigPatch, minOrdersFor } = await imp('../services/amb/autoScale.js');
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

console.log('1. Setting + validation');
ok('default is 1 order (today\'s behaviour is unchanged) and no per-account numbers', DEFAULTS.minOrders === 1 && Object.keys(DEFAULTS.accountMinOrders).length === 0);
ok('a general number is saved (whole number, 1..100)', validateConfigPatch({ minOrders: 3 }).minOrders === 3 && validateConfigPatch({ minOrders: '2' }).minOrders === 2);
ok('0, negative, >100 and junk are refused', throws(() => validateConfigPatch({ minOrders: 0 })) && throws(() => validateConfigPatch({ minOrders: -1 })) && throws(() => validateConfigPatch({ minOrders: 101 })) && throws(() => validateConfigPatch({ minOrders: 'x' })));
ok('per-account numbers are saved; empty ones are skipped', (() => { const o = validateConfigPatch({ accountMinOrders: { act_1: 4, act_2: '', act_3: '2' } }).accountMinOrders; return o.act_1 === 4 && o.act_3 === 2 && !('act_2' in o); })());
ok('a bad account id / a number below 1 is refused', throws(() => validateConfigPatch({ accountMinOrders: { foo: 3 } })) && throws(() => validateConfigPatch({ accountMinOrders: { act_1: 0 } })));
ok('the other per-account numbers still behave (CPA keeps its decimal, max stays whole)', validateConfigPatch({ accountCpa: { act_1: 99.44 } }).accountCpa.act_1 === 99.4 && validateConfigPatch({ accountMax: { act_1: 7.6 } }).accountMax.act_1 === 8);
ok('the picking window accepts today / yesterday only', validateConfigPatch({ window: 'yesterday' }).window === 'yesterday' && throws(() => validateConfigPatch({ window: 'last7' })));

console.log('2. Which number applies');
const cfg = { minOrders: 3, accountMinOrders: { act_7: 5 } };
ok('the account\'s own number wins', minOrdersFor(cfg, 'act_7') === 5);
ok('else the general one', minOrdersFor(cfg, 'act_8') === 3);
ok('nothing set / junk → 1', minOrdersFor({}, 'act_8') === 1 && minOrdersFor({ minOrders: 0 }, null) === 1);

console.log('3. Wiring');
const as = read('../services/amb/autoScale.js'); const sw = read('../services/amb/scaleWinners.js'); const ui = read('../../../js/ai-media-buyer.js');
ok('the auto scale hands the account\'s number to the winner list', /minOrders: minOrdersFor\(cfg, account\.id\)/.test(as));
ok('winner list: a campaign under the number is not a winner (campaign rule + the light-account pre-filter)', /orders < minOrd \|\|/.test(sw) && /o >= minOrd && cp != null/.test(sw) && /minOrders: minOrd,/.test(sw));
ok('the form has the general field, the window choice and a per-account column, and saves them', /id="asMin"/.test(ui) && /id="asWindow"/.test(ui) && /data-as-min=/.test(ui) && /accountMinOrders: perAcct\('data-as-min'\)/.test(ui));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
