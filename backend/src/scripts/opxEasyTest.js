// 🧪 AI Operator — the SIMPLE interface: the pure helpers that decide what the owner reads (state, rule sentences, row verdicts, lock reasons), the form checks,
// and tripwires proving the simple UI is presentation only (same endpoints, same confirmations, no hidden execution).
//   node src/scripts/opxEasyTest.js        (no database needed)
import './_testGuard.js'; // the isolated-test-database guard must be the FIRST import (see testGuardTest)
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(join(__dirname, rel), 'utf8');
let pass = 0, fail = 0;
const ok = (label, cond) => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}`); } };

const coreSrc = read('../../../js/opx-easy-core.js');
ok('the helpers file has no imports (so it can be evaluated and tested without a browser)', !/^import /m.test(coreSrc));
const core = new Function(`${coreSrc.replace(/export /g, '')}\nreturn { MODES, modeName, easyState, taskCounts, winName, openRuleText, pauseRuleText, scaleRuleText, reduceRuleText, checkOpenForm, checkPauseForm, checkBudgetForm, rowNumbers, rowVerdict, lockReasons, decisionSentence, ALL_ACCOUNTS, operableAccounts, resolveAccountChoice, accountsOf, mergeOverviews, mergeStatus, planBrief, pickPlan, planChoices };`)();

console.log('\n1. the one sentence on top');
ok('emergency stop → red and says nothing can change', core.easyState({ emergencyStop: true }).tone === 'red' && /مفيش أي فتح/.test(core.easyState({ emergencyStop: true }).text));
ok('approval + writes open → green; writes locked → amber and honest', core.easyState({ mode: 'APPROVAL', writesLocked: false }).tone === 'green' && core.easyState({ mode: 'APPROVAL', writesLocked: true }).tone === 'amber' && /مقفول/.test(core.easyState({ mode: 'APPROVAL', writesLocked: true }).title));
ok('automatic is green only with writes open', core.easyState({ mode: 'AUTOPILOT', writesLocked: false }).tone === 'green' && core.easyState({ mode: 'AUTOPILOT', writesLocked: true }).tone === 'amber');
ok('manual → blue, shadow → amber (named «تجريبي»), nothing loaded → gray', core.easyState({ mode: 'OFF' }).tone === 'blue' && core.easyState({ mode: 'SHADOW' }).title === 'تجريبي' && core.easyState(null).tone === 'gray');
ok('no English jargon in any state sentence', ['OFF', 'SHADOW', 'APPROVAL', 'AUTOPILOT'].every((m) => !/[A-Za-z]{3,}/.test(core.easyState({ mode: m }).title + core.easyState({ mode: m }).text)));
ok('three modes only, plain names, one recommended', core.MODES.map((m) => m.title).join() === 'يدوي,بموافقتي,تلقائي' && core.MODES.filter((m) => m.rec).length === 1 && core.MODES.find((m) => m.rec).key === 'APPROVAL');

console.log('\n2. counts are real counts');
const tc = core.taskCounts({ kpis: { readyToOpen: 4, proposedPause: '2', scaleOpportunities: 1, actionsToday: 7, monitored: 90 } }, { pendingApprovals: 3, importantAlerts: 1 });
ok('mapped from the overview + status bar', tc.open === 4 && tc.pause === 2 && tc.budget === 1 && tc.approvals === 3 && tc.alerts === 1 && tc.actionsToday === 7 && tc.monitored === 90);
ok('missing data → zeros, never NaN', JSON.stringify(core.taskCounts(null, null)) === JSON.stringify({ open: 0, pause: 0, budget: 0, approvals: 0, alerts: 0, actionsToday: 0, monitored: 0 }));

console.log('\n3. the rule in one plain sentence');
ok('open rule', /هتفتح/.test(core.openRuleText({ minCpa: 0, maxCpa: 90, minPurchases: 3, window: '7' })) && /90/.test(core.openRuleText({ maxCpa: 90, minPurchases: 3, window: '7' })) && /آخر 7 أيام/.test(core.openRuleText({ maxCpa: 90, window: '7' })));
ok('open rule with no max says it is not set yet', /لسه مفيش قاعدة/.test(core.openRuleText({ window: '7' })));
ok('pause rule', /150/.test(core.pauseRuleText({ limit: 150, checkTime: '13:00' })) && /13:00/.test(core.pauseRuleText({ limit: 150, checkTime: '13:00' })) && /صفر أوردر/.test(core.pauseRuleText({ limit: 150, checkTime: '13:00' })));
ok('scale / reduce rules', /زوّد/.test(core.scaleRuleText({ maxCpa: 80, minPurchases: 5, pct: 20 })) && /قلّل/.test(core.reduceRuleText({ minCpa: 150, maxCpa: 200, pct: 25 })));
ok('window names are plain', core.winName('today') === 'النهارده' && core.winName(7) === 'آخر 7 أيام' && core.winName('30') === 'آخر 30 يوم');

console.log('\n4. forms: immediate plain answers (the server validates again)');
ok('open: max required and > 0, min < max, orders integer ≥ 1', core.checkOpenForm({ maxCpa: null, minPurchases: 3 }).length === 1 && core.checkOpenForm({ minCpa: 100, maxCpa: 90, minPurchases: 3 }).length === 1 && core.checkOpenForm({ minCpa: 0, maxCpa: 90, minPurchases: 1.5 }).length === 1 && core.checkOpenForm({ minCpa: 0, maxCpa: 90, minPurchases: 3 }).length === 0);
ok('pause: limit > 0 and a real HH:MM time', core.checkPauseForm({ limit: 0, checkTime: '13:00' }).length === 1 && core.checkPauseForm({ limit: 150, checkTime: '25:00' }).length === 1 && core.checkPauseForm({ limit: 150, checkTime: '13:00' }).length === 0);
ok('budget: percent 1..100; reduce band must be increasing', core.checkBudgetForm('scale', { maxCpa: 80, minPurchases: 5, pct: 150 }).length === 1 && core.checkBudgetForm('reduce', { minCpa: 200, maxCpa: 150, pct: 20 }).length === 1 && core.checkBudgetForm('scale', { maxCpa: 80, minPurchases: 5, pct: 20 }).length === 0 && core.checkBudgetForm('reduce', { minCpa: 150, maxCpa: 200, pct: 20 }).length === 0);
ok('every message is Arabic, no code names', [...core.checkOpenForm({}), ...core.checkPauseForm({}), ...core.checkBudgetForm('scale', {})].every((m) => /[؀-ۿ]/.test(m) && !/[A-Z_]{4,}/.test(m)));

console.log('\n5. one campaign row');
const item = { eligibility: 'ELIGIBLE', evidence: { recommended: true, policyPause: false, budget: 500, m7: { spend: 900, purchases: 10 }, today: { spend: 120, purchases: 0 } } };
const rn = core.rowNumbers(item);
ok('numbers: cpa from spend/orders, today spend, budget', rn.cpa7 === 90 && rn.orders7 === 10 && rn.spendToday === 120 && rn.ordersToday === 0 && rn.budget === 500);
ok('open: recommended → green «بيرشّحها»; not recommended → gray «ممكن تختارها بنفسك»', core.rowVerdict(item, 'OPEN').tone === 'green' && core.rowVerdict({ ...item, evidence: { recommended: false } }, 'OPEN').tone === 'gray');
ok('pause: policyPause drives the verdict, not recommended', core.rowVerdict({ ...item, evidence: { recommended: true, policyPause: false } }, 'PAUSE').tone === 'gray' && core.rowVerdict({ ...item, evidence: { policyPause: true } }, 'PAUSE').tone === 'green');
ok('blocked / protected / needs-special are never green', ['BLOCKED', 'PROTECTED', 'NEEDS_SPECIAL_APPROVAL'].every((e) => core.rowVerdict({ ...item, eligibility: e }, 'OPEN').tone !== 'green'));

console.log('\n6. what stands between «اعتمد» and a real change on Meta');
ok('nothing in the way → empty', core.lockReasons({ mode: 'APPROVAL', allowOpen: true }, 'allowOpen').length === 0);
ok('each lock is named in plain words', core.lockReasons({ mode: 'APPROVAL', writesLocked: true, emergencyStop: true, halted: true }, 'allowOpen').length === 4 && core.lockReasons({ mode: 'SHADOW' }, null).some((r) => /التجريبي/.test(r)) && core.lockReasons({ mode: 'OFF' }, null).some((r) => /اليدوي/.test(r)));
ok('a decision is one sentence with before ← after', core.decisionSentence({ action: 'SCALE_UP', campaign: 'حملة', before: { kind: 'BUDGET', value: 300 }, after: { kind: 'BUDGET', value: 360 } }) === 'زوّد ميزانية «حملة» (300 ج ← 360 ج)');

console.log('\n7. the simple UI is presentation only');
const easy = read('../../../js/opx-easy.js'); const op = read('../../../js/ai-operator.js'); const shell = read('../../../js/opx-shell.js'); const html = read('../../../ai-media-buyer.html');
const posts = [...easy.matchAll(/(?:api|apiFor\([^)]*\))\.(post|put|delete)\(\s*[`'"]([^`'"]+)/g)].map((m) => m[2].replace(/\$\{API\}/g, '/api/operator/daily-plan').replace(/\$\{[^}]+\}/g, ':id'));
ok('every write goes to an EXISTING operator route (nothing new, no Meta, no direct executor call)', posts.length >= 10 && posts.every((p) => p.startsWith('/api/operator/')) && !/graph\.facebook|\/api\/meta|\/api\/ads\b|executor/i.test(easy));
const server = read('../routes/operator.js');
ok('…and each of those routes really exists on the server', [...new Set(posts)].every((p) => { const tail = p.replace('/api/operator', '').replace(/:id/g, ':x'); const probe = tail.replace(/\/:x\/?/g, '/:'); return server.includes(probe.split('/:')[0]); }));
ok('approving a plan sends the exact confirmation body (count, exposedBudget, sorted campaignIds, planVersion, policyVersion) after a confirm dialog', /confirm: confirmBody/.test(easy) && /campaignIds[^}]*\.sort\(\)/.test(easy) && /planVersion: p\.version/.test(easy) && /await confirmModal\(\{ title: `اعتماد/.test(easy));
ok('when a lock stands in the way the click only explains it (no request is sent)', /showLockNotice\(\{ what: `اعتماد خطة/.test(easy) && /return; \} \/\/ an intentional lock/.test(easy));
ok('emergency stop, resume, mode change and AUTOPILOT all keep their confirmation (AUTOPILOT goes through the existing gate)', (easy.match(/await confirmModal/g) || []).length >= 9 && /legacy\.showGate/.test(easy) && !/mode, \{ mode: 'AUTOPILOT'/.test(easy) && /api\.put\('\/api\/operator\/mode', \{ mode \}\)/.test(easy));
ok('saving a rule never approves a plan: «احفظ» handlers do not call /approve', !/saveOpenRule[\s\S]{0,1800}\/approve`/.test(easy.split('async function savePauseRule')[0]));
ok('double-click guard on approving + busy button helper', /K\.approving/.test(easy) && /const spin = async/.test(easy));
ok('everything the owner sees is escaped (E) — no raw interpolation of server strings', !/\$\{(?:it|d|x|r|p)\.(?:campaignName|productName|reason)\}/.test(easy));
ok('read-only roles cannot edit: inputs disabled and action buttons not rendered without admin', /\$\{S\.isAdmin \? '' : 'disabled'\}/.test(easy) && /S\.isAdmin \? `<div class="opxe-actions">/.test(easy));
ok('the easy UI is the default, the old UI stays one click away both ways', /localStorage\.getItem\('opx\.easy'\) !== '0'/.test(op) && /opx\.easy', '0'/.test(easy) && /id="opxEasy"/.test(shell) && /openEasy/.test(op));
ok('legacy / v2 flags still win over the easy UI', op.indexOf('legacyMode') < op.indexOf("import('./opx-easy.js')") && op.indexOf('if (v2 && !legacyMode') < op.indexOf("import('./opx-easy.js')"));
ok('the stylesheet is linked and scoped under .opx.opxe', /css\/opx-easy\.css/.test(html) && !/^\s*\.(?!opx)[a-z]/m.test(read('../../../css/opx-easy.css').replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{/g, '')));

console.log('\n8. ad-account picker («الكل» or one account) — pure helpers');
const raw = { primaryId: 'act_1', accounts: [{ id: 'act_2', name: 'Hady' }, { id: 'act_1', name: 'Ahmed', isPrimary: true }, { id: 'act_3', name: 'Watch', reportOnly: true }, { id: 'act_4', name: 'Yasser' }] };
const oa = core.operableAccounts(raw);
ok('connected account first, report-only (watched, never operated) accounts left out', oa.accounts.map((a) => a.id).join() === 'act_1,act_2,act_4' && oa.primaryId === 'act_1' && oa.accounts[0].isPrimary);
ok('a saved choice survives only while it still exists; «الكل» needs 2+ accounts; otherwise the connected account', core.resolveAccountChoice('act_4', oa) === 'act_4' && core.resolveAccountChoice('act_9', oa) === 'act_1' && core.resolveAccountChoice(core.ALL_ACCOUNTS, oa) === core.ALL_ACCOUNTS && core.resolveAccountChoice(core.ALL_ACCOUNTS, core.operableAccounts({ primaryId: 'act_1', accounts: [{ id: 'act_1', name: 'A', isPrimary: true }] })) === 'act_1' && core.resolveAccountChoice(null, oa) === 'act_1');
ok('a choice stands for one account, or for all of them', core.accountsOf('act_2', oa).length === 1 && core.accountsOf(core.ALL_ACCOUNTS, oa).length === 3 && core.accountsOf('act_9', oa).length === 0);
const mo = core.mergeOverviews([{ mode: 'APPROVAL', writesLocked: true, kpis: { monitored: 10, readyToOpen: 2, proposedPause: 1, scaleOpportunities: 0, actionsToday: 3 } }, null, { mode: 'SHADOW', kpis: { monitored: 5, readyToOpen: 4, proposedPause: '2', scaleOpportunities: 1, actionsToday: 1 } }]);
ok('«الكل» home counters are added up; mode and locks are the first account\'s (they are global)', mo.mode === 'APPROVAL' && mo.writesLocked === true && mo.kpis.monitored === 15 && mo.kpis.readyToOpen === 6 && mo.kpis.proposedPause === 3 && mo.kpis.scaleOpportunities === 1 && mo.kpis.actionsToday === 4 && core.mergeOverviews([]) === null);
const ms = core.mergeStatus([{ pendingApprovals: 2, scheduledPlans: 1, activeCampaigns: 7, importantAlerts: 3 }, { pendingApprovals: 1, scheduledPlans: 2, activeCampaigns: 5, importantAlerts: 3 }]);
ok('approvals/plans are summed, alerts are ONE system-wide list (never doubled), unknown active count stays unknown', ms.pendingApprovals === 3 && ms.scheduledPlans === 3 && ms.activeCampaigns === 12 && ms.importantAlerts === 3 && core.mergeStatus([{ activeCampaigns: null, importantAlerts: 0 }, { activeCampaigns: 4, importantAlerts: 0 }]).activeCampaigns === null);
const pb = core.planBrief({ status: 'PREPARED', exposure: { exposedBudget: 900 }, items: [{ selected: true }, { selected: false }, { selected: true }] });
ok('an account card says how many are picked and the daily budget; no plan / finished plan are told apart', pb.state === 'READY' && pb.selected === 2 && pb.total === 3 && pb.budget === 900 && core.planBrief(null).state === 'NONE' && core.planBrief({ status: 'COMPLETED', items: [] }).state === 'DONE');

const P = (id, status, key, type = 'OPEN') => ({ id, status, key, type, items: [] });
const ov1 = { plans: { OPEN: P(1, 'COMPLETED', 'OPEN|2026-12-08'), PAUSE: null }, oneOffPlans: [P(5, 'PREPARED', 'OPEN|2026-12-08|T-a'), P(4, 'PREPARED', 'OPEN|2026-12-08|T-old'), P(6, 'PREPARED', 'OPEN|2026-12-08|P-slot'), P(7, 'PREPARED', 'PAUSE|2026-12-08|T-p', 'PAUSE')] };
ok('the owner\'s newest one-off plan waiting for approval is the one shown (it used to be invisible), a product-slot plan never is', core.pickPlan(ov1, 'OPEN').id === 5 && core.planChoices(ov1, 'OPEN').length === 3 && core.pickPlan(ov1, 'PAUSE').id === 7);
ok('no one-off → the standard plan; nothing at all → null; a running plan beats a finished one', core.pickPlan({ plans: { OPEN: P(1, 'PREPARED', 'k') } }, 'OPEN').id === 1 && core.pickPlan({ plans: {} }, 'OPEN') === null && core.pickPlan(null, 'OPEN') === null && core.pickPlan({ plans: { OPEN: P(1, 'COMPLETED', 'k') }, oneOffPlans: [P(2, 'RUNNING', 'k|T-x')] }, 'OPEN').id === 2 && core.pickPlan({ plans: { OPEN: P(1, 'COMPLETED', 'k') }, oneOffPlans: [P(2, 'CANCELLED', 'k|T-x')] }, 'OPEN').id === 1);

console.log('\n9. the account picker adds no new way to write, and the simple screen is faster');
const apiClient = read('../../../js/api-client.js'); const dp = read('../services/amb/dailyPlans.js');
ok('every request names its OWN account (explicit header), never the page-wide leftover of another screen', /opts\?\.account/.test(apiClient) && /override !== undefined/.test(apiClient) && /const optOf = \(id\) =>/.test(easy) && !/window\.__ambAccount/.test(easy));
ok('only the validated account list can be picked (server resolves X-Amb-Account against it, 400 otherwise)', /resolveViewAccountId/.test(read('../services/amb/accountScopeMiddleware.js')) && /router\.use\(ambAccountScopeAll\)/.test(server));
ok('«اعتمد الكل» approves one account at a time, each plan with ITS OWN confirmation body, after one dialog listing every account', /for \(const \{ a, p \} of ready\)/.test(easy) && /apiFor\(a\.id\)\.post\(`\$\{API\}\/\$\{p\.id\}\/approve`, \{ confirm: confirmBodyOf\(p\) \}\)/.test(easy) && /title: `اعتماد \$\{m\.verb\} الحملات — كل الحسابات`/.test(easy) && /showLockNotice\(\{ what: `اعتماد خطة \$\{m\.verb\} الحملات`, gates: gatesFor\(c, m\.permKey, m\.verb\) \}\); return; \} \/\/ an intentional lock/.test(easy));
ok('the screen asks for the LIGHT open-rule (no live evaluation of every plan item) and loads its parts together', /open-cpa`, \{ lite: 1 \}/.test(easy) && /lite = false/.test(dp) && /!lite && complete && plan/.test(dp) && /lite: req\.query\.lite === '1'/.test(server) && /Promise\.all\(ids\.map\(\(id\) => apiFor\(id\)\.get\(`\$\{API\}\/overview`, \{ lite: 1 \}\)/.test(easy));
const DPm = await import('../services/amb/dailyPlans.js');
const bigEv = { budget: 300, recommended: true, policyPause: false, pausedBy: 'MANUAL', m7: { spend: 900, purchases: 10, cpa: 90, daily: new Array(60).fill({ d: 'x', s: 1 }) }, today: { spend: 10, purchases: 1, hourly: new Array(24).fill(1) }, history: new Array(200).fill('long evidence text that the simple screen never reads'), stock: { status: 'OK' } };
const planRow = { id: 1, plan_key: 'OPEN|2026-12-08', type: 'OPEN', plan_date: '2026-12-08', version: 1, status: 'PREPARED', summary_json: '{}', evidence_json: '{"openCpa":{"version":3}}' };
const itemRows = Array.from({ length: 50 }, (_, i) => ({ id: i, campaign_id: 'c' + i, campaign_name: 'n' + i, rank: i + 1, selected: i < 3, selectable: true, eligibility: 'ELIGIBLE', block_codes_json: '[]', evidence_json: JSON.stringify(bigEv) }));
const full = DPm.shapePlan(planRow, itemRows); const lite = DPm.shapePlan(planRow, itemRows, { lite: true });
const need = lite.items[0].evidence;
ok('«lite» plan: same campaigns, same selection, same exposure numbers the confirmation uses — but each campaign carries only what the simple screen reads (a fraction of the size)', lite.items.length === 50 && lite.items.filter((i) => i.selected).length === 3 && JSON.stringify(lite.exposure) === JSON.stringify(full.exposure) && lite.evidence.openCpa.version === 3 && JSON.stringify(lite).length < JSON.stringify(full).length / 5);
ok('…and nothing the screen shows is lost: budget, 7-day and today numbers, recommendation, who paused it', need.budget === 300 && need.recommended === true && need.policyPause === false && need.pausedBy === 'MANUAL' && need.m7.spend === 900 && need.m7.purchases === 10 && need.today.spend === 10 && need.today.purchases === 1 && need.history === undefined && need.stock === undefined && full.items[0].evidence.history.length === 200);
ok('the simple screen asks for lite everywhere it can (overview, selection saves, rule), the full interface is untouched', /overview`, \{ lite: 1 \}/.test(easy) && (easy.match(/selection\?lite=1/g) || []).length === 2 && (server.match(/lite: req\.query\.lite === '1'/g) || []).length >= 3);
ok('the monitored-campaigns count is cached, the account list endpoint hides nothing but report-only flags', /monitoredCache/.test(server) && /router\.get\('\/accounts'/.test(server));

console.log(`\n${fail ? '❌' : '✅'} ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
