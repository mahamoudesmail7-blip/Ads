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
const core = new Function(`${coreSrc.replace(/export /g, '')}\nreturn { MODES, modeName, easyState, taskCounts, winName, openRuleText, pauseRuleText, scaleRuleText, reduceRuleText, checkOpenForm, checkPauseForm, checkBudgetForm, rowNumbers, rowVerdict, lockReasons, decisionSentence };`)();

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
const posts = [...easy.matchAll(/api\.(post|put|delete)\(\s*[`'"]([^`'"]+)/g)].map((m) => m[2].replace(/\$\{API\}/g, '/api/operator/daily-plan').replace(/\$\{[^}]+\}/g, ':id'));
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

console.log(`\n${fail ? '❌' : '✅'} ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
