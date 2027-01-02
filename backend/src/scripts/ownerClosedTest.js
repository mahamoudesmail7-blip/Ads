// "What the owner closed stays closed" + "a stopped product («خلصت») is never scaled" — offline (pure verdicts, source wiring, the name-family matcher).
//   node src/scripts/runIsolatedSuites.mjs ownerClosedTest
import './_testGuard.js';
import 'dotenv/config';
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);
const read = (rel) => fs.readFileSync(join(__dirname, rel), 'utf8');
let pass = 0, fail = 0; const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n); } else { fail++; console.log('  ✗', n, x); } };
const { pausedEntityVerdict, OWNER_CLOSED_MSG } = await imp('../services/amb/cloneEngine.js');
const { isExcludedCampaign } = await imp('../services/amb/autoScale.js');
const { familyOf } = await imp('../services/amb/productCampaignSet.js');
const e = (id, s) => ({ id, configuredStatus: s });

console.log('1. A scheduled copy that somebody paused is respected');
ok('nothing paused → nothing to do', pausedEntityVerdict('SCHEDULED_NATIVE', { campaign: e('c', 'ACTIVE'), adsets: [e('a', 'ACTIVE')], ads: [e('d', 'ACTIVE')] }).action === 'NONE');
ok('the CAMPAIGN is paused on a finished native activation → OWNER_CLOSED (stop watching, never re-open)', pausedEntityVerdict('SCHEDULED_NATIVE', { campaign: e('c', 'PAUSED'), adsets: [e('a', 'ACTIVE')], ads: [] }).action === 'OWNER_CLOSED');
ok('lower-case status is read the same', pausedEntityVerdict('SCHEDULED_NATIVE', { campaign: e('c', 'paused'), adsets: [], ads: [] }).action === 'OWNER_CLOSED');
ok('only an ad set / ad paused → RESPECT (left closed, the rest keeps its schedule)', pausedEntityVerdict('SCHEDULED_NATIVE', { campaign: e('c', 'ACTIVE'), adsets: [e('a', 'PAUSED')], ads: [e('d', 'PAUSED')] }).action === 'RESPECT');
ok('our OWN partial activation failure is still repaired (REPAIR lists the paused ones)', (() => { const v = pausedEntityVerdict('ACTIVATION_FAILED', { campaign: e('c', 'ACTIVE'), adsets: [e('a', 'PAUSED')], ads: [e('d', 'PAUSED')] }); return v.action === 'REPAIR' && v.paused.length === 2; })());
ok('a missing / empty live state is harmless', pausedEntityVerdict('SCHEDULED_NATIVE', null).action === 'NONE' && pausedEntityVerdict('SCHEDULED_NATIVE', {}).action === 'NONE');
ok('the message tells the owner it will not be re-opened', /مش هيفتحها تاني/.test(OWNER_CLOSED_MSG));

console.log('2. Wiring (no path flips an owner-closed copy back ACTIVE)');
const ce = read('../services/amb/cloneEngine.js');
ok('clone reconcile: only REPAIR feeds the re-activation loop', /const strays = verdict\.action === 'REPAIR' \? verdict\.paused : \[\];/.test(ce));
ok('clone reconcile: OWNER_CLOSED cancels the job and stops watching (continue)', /verdict\.action === 'OWNER_CLOSED'[\s\S]{0,400}status: 'CANCELLED'[\s\S]{0,400}continue;/.test(ce));
const lp = read('../services/amb/launchPublish.js');
ok('launch reconcile: a paused entity is recorded as SCHEDULE_OWNER_PAUSED and the campaign is not watched again', /SCHEDULE_OWNER_PAUSED`?[\s\S]{0,200}continue;/.test(lp) && /event: \{ in: \['SCHEDULE_CONFIRMED_DELIVERING', 'SCHEDULE_OWNER_PAUSED'\] \}/.test(lp));
ok('launch reconcile no longer calls setEntityStatus(... ACTIVE) in its net', !/AMB launch native reconcile re-activate failed/.test(lp));

console.log('3. A stopped product is never scaled, by any path');
const sw = read('../services/amb/scaleWinners.js');
ok('executeScale (the one function every scale path goes through) refuses a stopped product', /isExcludedCampaign\(entry\.camp\.name, stopped\)[\s\S]{0,120}throw bad\(/.test(sw) && /import\('\.\/autoScale\.js'\)/.test(sw));
const name = 'Luma-Force - Target'; const key = familyOf(name).key;
ok('a campaign of a stopped family is excluded', isExcludedCampaign(name, [key]) === true);
ok('another product is not', isExcludedCampaign('Smart-Ring - Test 1', [key]) === false);
ok('an empty list excludes nothing', isExcludedCampaign(name, []) === false);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
