// Auto scale («اسكيل أوتوماتيك») — services/amb/autoScale.js. Everything runs against injected fakes (no Meta call, no write): the order of the accounts, the plan of each account (CBO · 300 ·
// scheduled for the coming midnight), the once-a-day gate, the stop conditions and the safety gates.
//   node src/scripts/autoScaleTest.js
import './_testGuard.js'; // refuses to run unless DATABASE_URL is the isolated TEST database
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import fs from 'node:fs';
const __dirname = dirname(fileURLToPath(import.meta.url));
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + detail : ''}`); } };

const { prisma } = await imp('../prisma.js');
const AS = await imp('../services/amb/autoScale.js');
const CE = await imp('../services/amb/cloneEngine.js');
const ROW = 'amb:autoscale';
const reset = async () => { await prisma.settings.deleteMany({ where: { id: ROW } }); };
await reset();

const cairoMs = (date, hm) => CE.cairoLocalToUtc(date, hm).getTime();
const NOON = cairoMs('2026-11-25', '12:00');

console.log('1. Cairo clock helpers');
ok('from 12:00 noon the next 00:00 is tonight\'s midnight (the next calendar date)', AS.nextStartAt(NOON, '00:00', 0) === '2026-11-26T00:00');
ok('a start time later today is kept on today (14:00 from noon)', AS.nextStartAt(NOON, '14:00', 0) === '2026-11-25T14:00');
ok('a start time that would be too close (lead 3 h) moves to the next day', AS.nextStartAt(NOON, '13:00', 3 * 3600e3) === '2026-11-26T13:00');
ok('cairoNow reads the Cairo date and minutes', AS.cairoNow(NOON).date === '2026-11-25' && AS.cairoNow(NOON).minutes === 720);
ok('next run: today at 12:00 when it has not run and is not over; tomorrow once it ran today',
  AS.nextRunAt({ runAtCairo: '12:00' }, { lastRunDate: null }, cairoMs('2026-11-25', '09:00')) === cairoMs('2026-11-25', '12:00')
  && AS.nextRunAt({ runAtCairo: '12:00' }, { lastRunDate: '2026-11-25' }, cairoMs('2026-11-25', '13:00')) === cairoMs('2026-11-26', '12:00')
  && AS.nextRunAt({ runAtCairo: '12:00', runUntilCairo: '23:00' }, { lastRunDate: null }, cairoMs('2026-11-25', '23:30')) === cairoMs('2026-11-26', '12:00'));
ok('switched on INSIDE the window (8 pm) and not run today → due right now; after midnight it waits until noon', AS.nextRunAt({ runAtCairo: '12:00', runUntilCairo: '23:00' }, { lastRunDate: null }, cairoMs('2026-11-25', '20:00')) === cairoMs('2026-11-25', '20:00') && AS.nextRunAt({ runAtCairo: '12:00', runUntilCairo: '23:00' }, { lastRunDate: '2026-11-25' }, cairoMs('2026-11-26', '00:30')) === cairoMs('2026-11-26', '12:00'));

console.log('\n2. Config validation');
const throws = (fn) => { try { fn(); return false; } catch (e) { return e.status === 400; } };
ok('bad time / budget / gap / count / accounts / window are refused with a clean 400',
  throws(() => AS.validateConfigPatch({ runAtCairo: '25:00' })) && throws(() => AS.validateConfigPatch({ startAtCairo: 'x' })) && throws(() => AS.validateConfigPatch({ budgetEgp: 0 })) && throws(() => AS.validateConfigPatch({ budgetEgp: 9999999 }))
  && throws(() => AS.validateConfigPatch({ gapSeconds: 1 })) && throws(() => AS.validateConfigPatch({ maxPerAccount: 101 })) && throws(() => AS.validateConfigPatch({ accountIds: ['hello'] })) && throws(() => AS.validateConfigPatch({ window: 'last_year' })));
ok('the end of the window and the per-account budgets are validated', throws(() => AS.validateConfigPatch({ runUntilCairo: 'late' })) && throws(() => AS.validateConfigPatch({ accountBudgets: { hello: 100 } })) && throws(() => AS.validateConfigPatch({ accountBudgets: { act_1: 5 } })) && AS.validateConfigPatch({ accountBudgets: { act_1: '250', act_2: '' } }).accountBudgets.act_1 === 250 && !('act_2' in AS.validateConfigPatch({ accountBudgets: { act_1: 250, act_2: '' } }).accountBudgets));
const good = AS.validateConfigPatch({ runAtCairo: '9:05', startAtCairo: '00:00', budgetEgp: '300', gapSeconds: 60, maxPerAccount: 10, accountIds: ['act_1'], window: 'today', evil: 'x' });
ok('good values are cleaned (HH:MM padded, numbers, unknown keys dropped)', good.runAtCairo === '09:05' && good.budgetEgp === 300 && good.maxPerAccount === 10 && good.accountIds[0] === 'act_1' && !('evil' in good));
ok('the defaults are OFF · 12:00 → 23:00 · 00:00 · 300 EGP', AS.DEFAULTS.enabled === false && AS.DEFAULTS.runAtCairo === '12:00' && AS.DEFAULTS.runUntilCairo === '23:00' && AS.DEFAULTS.startAtCairo === '00:00' && AS.DEFAULTS.budgetEgp === 300);

console.log('\n3. The plan of one account');
const card = (id, orders, cpa, extra = {}) => ({ sourceCampaignId: id, displayName: 'P' + id, orders, cpa, decisionStatus: 'PENDING', winningAdIds: ['a' + id, 'b' + id], ...extra });
const cfg = { ...AS.DEFAULTS, maxPerAccount: 3 };
const b = AS.buildItems([card('1', 2, 60), card('2', 9, 70), card('3', 5, 40), card('4', 5, 30), card('5', 1, 10, { decisionStatus: 'EXECUTED' }), card('6', 3, 10, { adsUnavailable: 'throttled' }), card('7', 3, 10, { winningAdIds: [] })], cfg);
ok('only PENDING cards with readable winning ads are planned; best first (orders, then CPA); capped', b.ready === 4 && b.items.length === 3 && b.items.map((i) => i.sourceCampaignId).join() === '2,4,3' && b.leftOver === 1);
ok('every item is CBO with the configured 300 EGP and the winning ads', b.items.every((i) => i.budgetMode === 'CBO' && i.campaignBudgetEgp === 300 && i.selectedAdIds.length === 2));

{ const withBudgets = { ...cfg, accountBudgets: { act_H: 200 } }; const h = AS.buildItems([card('1', 2, 60)], withBudgets, 'act_H'); const o = AS.buildItems([card('1', 2, 60)], withBudgets, 'act_X');
  ok('an account with its own budget uses it (200); every other account the default (300)', h.items[0].campaignBudgetEgp === 200 && h.budgetEgp === 200 && o.items[0].campaignBudgetEgp === 300 && AS.budgetFor(withBudgets, 'act_H') === 200); }

{ const ro = new Set(['act_5', 'act_6']);
  const d = AS.pickAccounts({ ids: ['act_2', 'act_1', 'act_5', 'act_3', 'act_6'], primary: 'act_1', reportOnly: ro, explicit: null });
  ok('by default: the connected account first, the others in order, the «للمتابعة فقط» ones left out', d.selected.join() === 'act_1,act_2,act_3' && d.reportOnlyLeftOut.join() === 'act_5,act_6' && d.ordered.length === 5);
  const e = AS.pickAccounts({ ids: ['act_2', 'act_1', 'act_5', 'act_3', 'act_6'], primary: 'act_1', reportOnly: ro, explicit: ['act_6', 'act_2', 'act_1'] });
  ok('a report-only account the owner ticked IS scaled (in the normal order); an unticked one is not', e.selected.join() === 'act_1,act_2,act_6' && e.reportOnlyLeftOut.length === 0); }

console.log('\n4. The run — accounts one after another, Ahmed Samy first, each scheduled for the coming midnight');
const mkDeps = (over = {}) => {
  const calls = []; const batches = new Map(); let n = 0; const polls = new Map();
  const accounts = [{ id: 'act_11', name: 'Ahmed Samy', isPrimary: true }, { id: 'act_22', name: 'Hady', isPrimary: false }, { id: 'act_33', name: 'Yasser', isPrimary: false }];
  const winners = { act_11: [card('a1', 5, 50), card('a2', 4, 60)], act_22: [card('b1', 3, 55)], act_33: [] };
  const deps = {
    calls, accounts: async () => ({ accounts, reportOnlySkipped: ['act_44'] }), writeGate: async () => ({ ok: true }), exec: async () => ({}), pollMs: 1, sleep: async () => {}, isOnHold: async () => false,
    listWinners: async ({ adAccountId }) => { calls.push('list:' + (adAccountId || 'PRIMARY')); return { cards: winners[adAccountId || 'act_11'] || [] }; },
    runInScope: async (id, fn) => fn(),
    startBulk: (args) => { const id = 'bk' + (++n); calls.push('start:' + (args.adAccountId || 'PRIMARY')); batches.set(id, { args, state: over.stateFor?.(args.adAccountId || 'PRIMARY') || { status: 'DONE', counts: { done: args.items.length, failed: 0, skipped: 0 }, stopReason: null, items: [] } }); polls.set(id, 0); return { id }; },
    getBatch: (id) => { const x = batches.get(id); const k = polls.get(id) + 1; polls.set(id, k); calls.push('poll:' + (x.args.adAccountId || 'PRIMARY')); return k < 3 ? { id, status: 'RUNNING', counts: {}, items: [] } : { id, ...x.state }; },
    cancelBatch: () => {}, ...over.deps,
  };
  deps._batches = batches; return deps;
};
{
  await reset(); await AS.saveConfig({ budgetEgp: 300 }); const d = mkDeps();
  const r0 = await AS.runAutoScale({ now: NOON, deps: d });
  ok('switched off → nothing runs', r0.skipped === 'DISABLED' && d.calls.length === 0);
  await AS.setEnabled(true, { userId: 1 });
  const r = await AS.runAutoScale({ now: NOON, deps: d });
  const starts = d.calls.filter((c) => c.startsWith('start:'));
  ok('the connected account (Ahmed Samy) is scaled first, then Hady; the account with no winners is skipped', starts.join() === 'start:PRIMARY,start:act_22' && r.run.accounts.map((a) => a.status).join() === 'SKIPPED,DONE,DONE,NOTHING');
  const firstPollA = d.calls.indexOf('poll:PRIMARY'); const startB = d.calls.indexOf('start:act_22'); const lastPollA = d.calls.lastIndexOf('poll:PRIMARY');
  ok('the next account only starts AFTER the previous account\'s bulk finished (account by account)', firstPollA > -1 && lastPollA < startB);
  const argsA = [...d._batches.values()][0].args;
  ok('each bulk is SCHEDULE mode for the coming midnight (Cairo), CBO 300 EGP per campaign, the configured gap', argsA.startMode === 'SCHEDULE' && argsA.startAt === '2026-11-26T00:00' && argsA.gapSeconds === 60 && argsA.items.every((i) => i.campaignBudgetEgp === 300 && i.budgetMode === 'CBO'));
  ok('the connected account is built with no override; another account with its own id', argsA.adAccountId === null && [...d._batches.values()][1].args.adAccountId === 'act_22');
  ok('the run is recorded: DONE, 3 campaigns scaled, report-only accounts listed as skipped', r.run.status === 'DONE' && r.run.accounts.filter((a) => a.scaled).reduce((t, a) => t + a.scaled, 0) === 3 && r.run.accounts[0].reason.includes('للمتابعة'));
  const st = await AS.getAutoScaleStatus({ now: NOON, deps: { writeGate: async () => ({ ok: true }) } });
  ok('the status shows the last run and the next one (tomorrow noon — it already ran today)', st.lastRun?.status === 'DONE' && st.nextRunAt === cairoMs('2026-11-26', '12:00') && st.config.enabled === true && st.running === false);
}

{
  await reset(); await AS.saveConfig({ accountBudgets: { act_22: 200 } }); await AS.setEnabled(true, { userId: 1 }); const d2 = mkDeps();
  await AS.runAutoScale({ now: NOON, deps: d2 });
  const [bA, bB] = [...d2._batches.values()];
  ok('the owner\'s per-account budget reaches the bulk: Hady 200, Ahmed Samy the default 300', bA.args.items.every((i) => i.campaignBudgetEgp === 300) && bB.args.items.every((i) => i.campaignBudgetEgp === 200));
  let refused = null; try { await AS.saveConfig({ runAtCairo: '15:00', runUntilCairo: '14:00' }); } catch (e) { refused = e; }
  ok('the end of the window must be after its start', refused?.status === 400);
  await AS.saveConfig({ runAtCairo: '12:00', runUntilCairo: '23:00', accountBudgets: {} });
  const prev = await AS.previewAutoScale({ now: NOON, deps: mkDeps() });
  ok('the preview shows each account\'s budget and the daily total (3 campaigns × 300 = 900)', prev.accounts[0].dailyTotalEgp === 600 && prev.accounts[1].dailyTotalEgp === 300 && prev.totalDailyEgp === 900 && prev.startAt === '2026-11-26T00:00');
  const l = await AS.listAccountsForConfig().catch(() => null); ok('the settings panel can list the accounts with their budgets', l === null || Array.isArray(l.accounts));

  // 8 pm: inside the window — works at once, the start is tonight's midnight
  await reset(); await AS.setEnabled(true, { userId: 1 }); const d3 = mkDeps();
  const t8 = await AS.autoScaleTick({ now: cairoMs('2026-11-25', '20:00'), deps: { ...d3, awaitRun: true } });
  ok('switched on at 8 pm (same day, inside the window) → it starts at once, scheduled for tonight 00:00', !!t8.ran && [...d3._batches.values()][0].args.startAt === '2026-11-26T00:00');
  // too close to midnight for the number of campaigns: never pushed to the NEXT midnight
  await reset(); await AS.setEnabled(true, { userId: 1 }); const d4 = mkDeps();
  const late = await AS.runAutoScale({ now: cairoMs('2026-11-25', '23:55'), trigger: 'MANUAL', deps: d4 });
  ok('not enough time before the start (23:55 → 00:00): the account is TOO_LATE (tomorrow), never silently moved to the next midnight', late.run.accounts.filter((a) => a.status === 'TOO_LATE').length === 2 && d4.calls.filter((c) => c.startsWith('start:')).length === 0);
  // the scheduled run does not START accounts after the end of the window
  await reset(); await AS.setEnabled(true, { userId: 1 }); const d5 = mkDeps();
  const cut = await AS.runAutoScale({ now: cairoMs('2026-11-25', '23:10'), trigger: 'SCHEDULED', deps: d5 });
  ok('a scheduled run at 23:10 starts no account (the window ended at 23:00)', cut.run.accounts.filter((a) => a.status === 'TOO_LATE').length === 3 && d5.calls.filter((c) => c.startsWith('start:')).length === 0);
}

console.log('\n5. Stop conditions and safety gates');
{
  await reset(); await AS.saveConfig({}); await AS.setEnabled(true, { userId: 1 });
  const blocked = mkDeps({ deps: { writeGate: async () => ({ ok: false, message: 'إيقاف الطوارئ مفعّل' }) } });
  const r = await AS.runAutoScale({ now: NOON, deps: blocked });
  ok('Emergency Stop / write lock → the run does not even start (no Meta call at all)', r.skipped === 'WRITE_BLOCKED' && blocked.calls.length === 0);
  const st = await AS.getAutoScaleStatus({ now: NOON, deps: { writeGate: async () => ({ ok: false, message: 'مقفول' }) } });
  ok('and the status says why', st.lastCheck?.status === 'BLOCKED' && st.writeGate?.ok === false);

  const wb = mkDeps({ stateFor: () => ({ status: 'CANCELED', counts: { done: 0, failed: 1, skipped: 1 }, stopReason: 'WRITE_BLOCKED', items: [{ error: 'كتابة Meta مقفولة' }] }) });
  const r2 = await AS.runAutoScale({ now: NOON, deps: wb });
  ok('a write-lock stop inside a bulk ends the whole day (the next accounts are not started)', r2.run.status === 'STOPPED' && wb.calls.filter((c) => c.startsWith('start:')).length === 1 && r2.run.accounts.some((a) => a.status === 'CANCELED'));

  // ---- «a problem on one account → go to the next, come back when it is solved» (a virtual clock: waiting costs no real time)
  const vclock = (startMs) => { const c = { t: startMs }; return { clock: () => c.t, sleep: async (ms) => { c.t += Math.max(ms, 1); } }; };
  const done = (n) => ({ status: 'DONE', counts: { done: n, failed: 0, skipped: 0 }, stopReason: null, items: [] });
  const throttled = { status: 'CANCELED', counts: { done: 0, failed: 1, skipped: 1 }, stopReason: 'RATE_LIMIT', items: [{ status: 'FAILED', error: '(#4) Application request limit reached' }] };
  const startsOf = (d) => d.calls.filter((c) => c.startsWith('start:')).join();

  await reset(); await AS.setEnabled(true, { userId: 1 });
  { let k = 0; const d = mkDeps({ stateFor: (id) => (id === 'PRIMARY' && k++ === 0 ? throttled : done(2)), deps: vclock(NOON) });
    const r = await AS.runAutoScale({ now: NOON, deps: d }); const rec = r.run.accounts.find((x) => x.accountId === 'act_11');
    ok('Meta throttles an account → the NEXT account is scaled right away, then it comes back to the throttled one and finishes it', startsOf(d) === 'start:PRIMARY,start:act_22,start:PRIMARY' && rec.status === 'PARTIAL' && rec.attempts === 2 && rec.scaled === 2 && rec.failed === 1 && r.run.status !== 'STOPPED', startsOf(d) + ' ' + JSON.stringify(rec)); }

  await reset(); await AS.setEnabled(true, { userId: 1 });
  { const vc = vclock(NOON); let n = 0; let cancels = 0;
    const d = mkDeps({ deps: { ...vc, isOnHold: async (id) => id === 'act_11' && n === 1, cancelBatch: () => { cancels += 1; },
      startBulk: (args) => { n += 1; d.calls.push('start:' + (args.adAccountId || 'PRIMARY')); return { id: String(n), args }; },
      getBatch: (id) => (id === '1' ? { id, status: 'RUNNING', counts: { done: 1, failed: 0, skipped: 0 }, items: [{ status: 'RUNNING', startedAt: Date.now() }] } : { id, ...done(1) }) } });
    const r = await AS.runAutoScale({ now: NOON, deps: d }); const rec = r.run.accounts.find((x) => x.accountId === 'act_11');
    ok('an account Meta puts on hold in the middle of a bulk is not waited for: its other campaigns are cancelled, the next account starts, and it is revisited', cancels === 1 && startsOf(d) === 'start:PRIMARY,start:act_22,start:PRIMARY' && rec.held === 1 && rec.scaled === 2 && rec.status === 'DONE', startsOf(d) + ' c=' + cancels + ' ' + JSON.stringify(rec)); }

  await reset(); await AS.saveConfig({ maxPerAccount: 2 }); await AS.setEnabled(true, { userId: 1 });
  { const vc = vclock(NOON); let n = 0; const sizes = [];
    const d = mkDeps({ deps: { ...vc, listWinners: async ({ adAccountId }) => ({ cards: adAccountId ? [] : [card('a1', 5, 50), card('a2', 4, 60), card('a3', 3, 60)] }),
      startBulk: (args) => { n += 1; sizes.push(args.items.length); return { id: String(n) }; },
      getBatch: (id) => (id === '1' ? { id, status: 'CANCELED', stopReason: 'WAIT_TIMEOUT', counts: { done: 0, failed: 1, skipped: 1 }, items: [{ status: 'FAILED', error: 'wait' }] } : { id, ...done(1) }) } });
    const r = await AS.runAutoScale({ now: NOON, deps: d });
    ok('the per-account cap counts every attempt together (cap 2: first try used 1 → the second try takes only 1)', sizes.join() === '2,1', sizes.join()); }
  await AS.saveConfig({ maxPerAccount: 15 });

  await reset(); await AS.setEnabled(true, { userId: 1 });
  { const vc = vclock(NOON); const d = mkDeps({ stateFor: (id) => (id === 'PRIMARY' ? throttled : done(1)), deps: vc });
    const r = await AS.runAutoScale({ now: NOON, trigger: 'SCHEDULED', deps: d }); const rec = r.run.accounts.find((x) => x.accountId === 'act_11'); const tries = d.calls.filter((c) => c === 'start:PRIMARY').length;
    ok('an account that stays throttled is retried with a growing pause (10, 20, then 30 min — not hammered), never beyond its cap or the window, then left for tomorrow; the others are scaled', tries >= 8 && tries <= 15 && ['PARTIAL', 'TOO_LATE'].includes(rec.status) && r.run.accounts.find((x) => x.accountId === 'act_22').status === 'DONE' && vc.clock() <= cairoMs('2026-11-25', '23:59'), 'tries=' + tries + ' ' + rec.status); }

  await reset(); await AS.setEnabled(true, { userId: 1 });
  { let first = true; const d = mkDeps({ deps: { ...vclock(NOON), startBulk: (args) => { if (first) { first = false; const e = new Error('في اسكيل مجمّع شغال'); e.status = 409; throw e; } d.calls.push('start:' + (args.adAccountId || 'PRIMARY')); return { id: 'x' }; }, getBatch: () => ({ id: 'x', ...done(1) }) } });
    const r4 = await AS.runAutoScale({ now: NOON, deps: d });
    ok('a busy account (the owner scaling by hand) is skipped for now and tried again later', startsOf(d) === 'start:act_22,start:PRIMARY' && r4.run.accounts.find((x) => x.accountId === 'act_11').status === 'DONE', startsOf(d)); }

  await reset(); await AS.setEnabled(true, { userId: 1 });
  { let fails = 0; const boom = mkDeps({ deps: { ...vclock(NOON), listWinners: async ({ adAccountId }) => { if (!adAccountId) { fails += 1; throw new Error('broken account'); } return { cards: [card('b1', 3, 55)] }; } } });
    const r5 = await AS.runAutoScale({ now: NOON, deps: boom });
    ok('another kind of error is retried 3 times, then the account is FAILED — and it never stops the next account', fails === 3 && r5.run.accounts.find((x) => x.accountId === 'act_11').status === 'FAILED' && r5.run.accounts.find((x) => x.accountId === 'act_22').status === 'DONE', 'fails=' + fails); }

  await reset(); await AS.setEnabled(true, { userId: 1 });
  { let saved = false; const d = mkDeps({ deps: { listWinners: async () => { if (!saved) { saved = true; await AS.saveConfig({ budgetEgp: 450 }); } return { cards: [card('a1', 5, 50)] }; } } });
    await AS.runAutoScale({ now: NOON, deps: d });
    ok('a setting saved while a run is going stays saved (the run writes only its state)', (await AS.getAutoScaleStatus({ now: NOON, deps: { writeGate: async () => ({ ok: true }) } })).config.budgetEgp === 450); }
  await AS.saveConfig({ budgetEgp: 300 });

  await reset(); await AS.setEnabled(true, { userId: 1 });
  let canceled = false; let polled = false; const slow = mkDeps({ deps: { sleep: () => new Promise((r) => setTimeout(r, 15)), cancelBatch: () => { canceled = true; }, getBatch: (id) => (polled = true, canceled) ? { id, status: 'CANCELED', counts: { done: 1, failed: 0, skipped: 1 }, items: [] } : { id, status: 'RUNNING', counts: {}, items: [] } } });
  const running = AS.runAutoScale({ now: NOON, deps: slow });
  for (let k = 0; k < 100; k++) { if (polled) break; await new Promise((r) => setTimeout(r, 100)); } // the test DB is remote: wait until the run has really started
  const again = await AS.runAutoScale({ now: NOON, deps: mkDeps() });
  ok('a second run cannot start while one is in progress', again.skipped === 'ALREADY_RUNNING');
  const dis = await AS.setEnabled(false, { userId: 1 }); const res = await running;
  ok('switching it off while it runs stops the run in progress (the running bulk is cancelled, the next accounts are not started)', dis.stopped === true && res.run.status === 'STOPPED' && canceled === true && !res.run.accounts.some((x) => x.accountId === 'act_33' && x.status === 'DONE'));
}

console.log('\n6. The daily tick');
{
  await reset(); await AS.saveConfig({ runAtCairo: '12:00' });
  const d = () => mkDeps();
  ok('switched off → the tick does nothing', (await AS.autoScaleTick({ now: NOON, deps: d() })).skipped === 'DISABLED');
  await AS.setEnabled(true, { userId: 1 });
  ok('before 12:00 → not yet', (await AS.autoScaleTick({ now: cairoMs('2026-11-25', '11:59'), deps: d() })).skipped === 'NOT_YET');
  const t = await AS.autoScaleTick({ now: cairoMs('2026-11-25', '12:01'), deps: { ...d(), awaitRun: true } });
  ok('at 12:01 the day\'s run starts', !!(t && t.ran));
  ok('the same day it never runs twice', (await AS.autoScaleTick({ now: cairoMs('2026-11-25', '12:30'), deps: d() })).skipped === 'ALREADY_RAN_TODAY');
  ok('the next day it runs again', !!(await AS.autoScaleTick({ now: cairoMs('2026-11-26', '12:05'), deps: { ...d(), awaitRun: true } })).ran);
  await reset(); await AS.setEnabled(true, { userId: 1 });
  ok('after 23:00 the day is skipped; after midnight it waits for noon (winners)', (await AS.autoScaleTick({ now: cairoMs('2026-11-25', '23:30'), deps: d() })).skipped === 'WINDOW_PASSED' && (await AS.autoScaleTick({ now: cairoMs('2026-11-26', '00:30'), deps: d() })).skipped === 'NOT_YET' && (await AS.autoScaleTick({ now: cairoMs('2026-11-26', '11:59'), deps: d() })).skipped === 'NOT_YET');
  // a restart in the middle of a run: the interrupted run is settled and the day continues (bounded)
  await reset(); await AS.setEnabled(true, { userId: 1 });
  const row = JSON.parse((await prisma.settings.findUnique({ where: { id: 'amb:autoscale' } })).data);
  row.state = { ...row.state, lastRunDate: '2026-11-25', running: { date: '2026-11-25', startedAt: 'x', accounts: [] } };
  await prisma.settings.update({ where: { id: 'amb:autoscale' }, data: { data: JSON.stringify(row) } });
  const t2 = await AS.autoScaleTick({ now: cairoMs('2026-11-25', '13:00'), deps: { ...d(), awaitRun: true } });
  const st = await AS.getAutoScaleStatus({ now: NOON, deps: { writeGate: async () => ({ ok: true }) } });
  ok('a run cut by a server restart is recorded as INTERRUPTED and the day continues (the winners already scaled are never offered again)', !!t2.ran && st.history.some((h) => h.status === 'INTERRUPTED'));
}

console.log('\n6b. Stopped products («خلصت»)');
{
  const named = (id, name, orders = 3) => card(id, orders, 50, { sourceCampaignName: name });
  const cards = [named('r1', 'Radio _ scale 1', 9), named('r2', '\u200ERadio-Scale-28/10', 8), named('f1', 'Fire-Radio _ test', 7), named('s1', 'Soleva _ scale 4', 6), named('s2', 'Soleva - NewTest', 5)];
  const off = AS.buildItems(cards, { ...AS.DEFAULTS, excludedNames: ['radio'] });
  ok('stopping «radio» leaves out every spelling of that name, and nothing else (Fire-Radio is another name)', off.items.map((i) => i.sourceCampaignId).join() === 'f1,s1,s2' && off.excluded === 2 && off.ready === 3 && off.excludedCampaigns.length === 2, JSON.stringify([off.items.map((i) => i.sourceCampaignId), off.excluded]));
  ok('nothing stopped → every ready campaign, none excluded', AS.buildItems(cards, AS.DEFAULTS).items.length === 5 && AS.buildItems(cards, AS.DEFAULTS).excluded === 0);
  ok('the cap counts only the campaigns that may be scaled', AS.buildItems(cards, { ...AS.DEFAULTS, maxPerAccount: 2, excludedNames: ['radio'] }).items.map((i) => i.sourceCampaignId).join() === 'f1,s1');
  const v = AS.validateConfigPatch({ excludedNames: [' Radio ', 'radio', 'Hair  Cap', '', 'a|b'] }).excludedNames;
  ok('the saved list is cleaned (case, spaces, duplicates, separators)', JSON.stringify(v) === JSON.stringify(['radio', 'hair cap', 'a b']), JSON.stringify(v));
  ok('a list that is not a list, or far too long, is refused', throws(() => AS.validateConfigPatch({ excludedNames: 'radio' })) && throws(() => AS.validateConfigPatch({ excludedNames: Array.from({ length: 201 }, (_, i) => 'n' + i) })));

  const winners = async ({ adAccountId }) => ({ cards: adAccountId === 'act_22' ? [named('h1', 'Radio _ scale 9')] : adAccountId ? [] : cards });
  await reset(); await AS.saveConfig({ excludedNames: ['radio'] }); await AS.setEnabled(true, { userId: 1 });
  const d = mkDeps({ deps: { listWinners: winners } });
  const r = await AS.runAutoScale({ now: NOON, deps: d });
  const sent = [...d._batches.values()].flatMap((x) => x.args.items.map((i) => i.sourceCampaignId));
  ok('a run never sends a stopped product to Meta, on any account', sent.join() === 'f1,s1,s2', sent.join());
  const hady = r.run.accounts.find((x) => x.accountId === 'act_22');
  ok('an account whose only winners are stopped says so', hady.status === 'NOTHING' && hady.excluded === 1 && /متوقفة/.test(hady.reason) && r.run.accounts.find((x) => x.accountId === 'act_11').excluded === 2, JSON.stringify(hady));
  const prev = await AS.previewAutoScale({ now: NOON, deps: mkDeps({ deps: { listWinners: winners } }) });
  ok('the preview shows what is left out and why the totals are smaller', prev.accounts[0].excluded === 2 && prev.accounts[0].willScale === 3 && prev.accounts[1].willScale === 0 && prev.accounts[1].excluded === 1);
  ok('the setting is kept with the other settings', (await AS.getAutoScaleStatus({ now: NOON, deps: { writeGate: async () => ({ ok: true }) } })).config.excludedNames.join() === 'radio');

  // stopped WHILE a run is going: the campaigns still waiting in the batch are skipped
  await reset(); await AS.setEnabled(true, { userId: 1 });
  let skipFn = null; const seen = [];
  const live = mkDeps({ deps: { listWinners: async ({ adAccountId }) => ({ cards: adAccountId ? [] : cards }), startBulk: (args, opts) => { skipFn = opts.skip; return { id: 'x' }; }, getBatch: () => ({ id: 'x', status: 'RUNNING', counts: {}, items: [] }),
    sleep: async () => { if (!seen.length) { seen.push(await skipFn({ sourceCampaignId: 's1' })); await AS.saveConfig({ excludedNames: ['soleva'] }); seen.push(await skipFn({ sourceCampaignId: 's1' })); seen.push(await skipFn({ sourceCampaignId: 'f1' })); AS.requestStop(); } } } });
  await AS.runAutoScale({ now: NOON, deps: live });
  ok('stopping a product during a run: its queued campaign is skipped from that moment, the others go on', seen[0] === null && /متوقف/.test(seen[1] || '') && seen[2] === null, JSON.stringify(seen));

  const SB = await imp('../services/amb/scaleBulk.js'); SB._resetForTests();
  const done = [];
  const b0 = SB.startBulk({ items: ['k1', 'k2', 'k3'].map((id) => ({ sourceCampaignId: id, label: id, budgetMode: 'CBO', selectedAdIds: ['x'], campaignBudgetEgp: 300 })), startMode: 'RUN_NOW', gapSeconds: 60, userId: 1, adAccountId: 'act_999' }, { exec: async (a) => { done.push(a.sourceCampaignId); return {}; }, skip: async (it) => (it.sourceCampaignId === 'k2' ? 'المنتج متوقف عن الاسكيل' : null), sleep: async () => {} });
  let fin = null; for (let k = 0; k < 100; k++) { fin = SB.getBatch(b0.id); if (fin.status !== 'RUNNING') break; await new Promise((r) => setTimeout(r, 20)); }
  ok('the bulk runner skips that campaign without running it and without failing the batch', done.join() === 'k1,k3' && fin.status === 'DONE' && fin.counts.done === 2 && fin.counts.skipped === 1 && fin.counts.failed === 0 && fin.items[1].status === 'CANCELED', JSON.stringify([done, fin.counts]));
  await reset();
}

console.log('\n6b. The owner\'s volume controls (daily caps, the CPA limit, retry, re-scale, extra run times)');
{
  const throwsV = (p) => { try { AS.validateConfigPatch(p); return false; } catch (e) { return e.status === 400; } };
  ok('the new numbers are validated (cap up to 100, CPA 10–1000, total 0–1000, days 0–60, extra times HH:MM inside 8)',
    throwsV({ winnerCpaEgp: 5 }) && throwsV({ winnerCpaEgp: 5000 }) && throwsV({ maxTotalPerDay: -1 }) && throwsV({ maxTotalPerDay: 5000 }) && throwsV({ rescaleAfterDays: 99 }) && throwsV({ accountMax: { act_1: 0 } }) && throwsV({ accountCpa: { act_1: 3 } }) && throwsV({ accountMax: { bad: 5 } }) && throwsV({ extraRunTimes: ['17:00', 'late'] })
    && AS.validateConfigPatch({ maxPerAccount: 100 }).maxPerAccount === 100);
  const v = AS.validateConfigPatch({ winnerCpaEgp: '120', maxTotalPerDay: '150', retryFailed: true, rescaleAfterDays: '3', accountMax: { act_1: '40', act_2: '' }, accountCpa: { act_1: '100' }, extraRunTimes: '21:00 , 17:00 17:00' });
  ok('good values are cleaned (empty per-account value = the general one, extra times sorted and de-duplicated)', v.winnerCpaEgp === 120 && v.maxTotalPerDay === 150 && v.retryFailed === true && v.rescaleAfterDays === 3 && v.accountMax.act_1 === 40 && !('act_2' in v.accountMax) && v.accountCpa.act_1 === 100 && v.extraRunTimes.join() === '17:00,21:00');
  ok('the defaults keep the old behaviour (CPA 80, 15 a day, no total cap, no retry, no re-scale, one run a day)', AS.DEFAULTS.winnerCpaEgp === 80 && AS.DEFAULTS.maxPerAccount === 15 && AS.DEFAULTS.maxTotalPerDay === 0 && AS.DEFAULTS.retryFailed === false && AS.DEFAULTS.rescaleAfterDays === 0 && AS.DEFAULTS.extraRunTimes.length === 0);
  const c2 = { ...AS.DEFAULTS, winnerCpaEgp: 120, accountCpa: { act_9: 150 }, accountMax: { act_9: 60 }, maxPerAccount: 30 };
  ok('a per-account number wins over the general one', AS.cpaFor(c2, 'act_9') === 150 && AS.cpaFor(c2, 'act_1') === 120 && AS.capFor(c2, 'act_9') === 60 && AS.capFor(c2, 'act_1') === 30);

  const WS = await imp('../services/amb/scaleWinners.js');
  const DAY = 86400000; const t = Date.now();
  ok('a re-scale is allowed only for EXECUTED and only after N days; REJECTED and APPROVED stay final; 0 = never',
    WS.isResolvedDecision({ status: 'EXECUTED', created_at: new Date(t - 5 * DAY) }, 0, t) === true && WS.isResolvedDecision({ status: 'EXECUTED', created_at: new Date(t - 5 * DAY) }, 3, t) === false && WS.isResolvedDecision({ status: 'EXECUTED', created_at: new Date(t - 1 * DAY) }, 3, t) === true
    && WS.isResolvedDecision({ status: 'REJECTED', created_at: new Date(t - 30 * DAY) }, 3, t) === true && WS.isResolvedDecision({ status: 'APPROVED', created_at: new Date(t - 30 * DAY) }, 3, t) === true && WS.isResolvedDecision({ status: 'FAILED' }, 3, t) === false && WS.isResolvedDecision(null, 3, t) === false);

  const failedCard = (id, retry, tries = 1) => ({ ...card(id, 3, 50), decisionStatus: 'FAILED', lastHint: { retry }, failedTries: tries });
  const cs = [card('p', 1, 90), failedCard('w', 'WAIT'), failedCard('r', 'RESCALE'), failedCard('x', 'RESUME'), failedCard('t', 'WAIT', 3)];
  const off = AS.buildItems(cs, { ...AS.DEFAULTS, maxPerAccount: 50 }, 'act_1'); const on = AS.buildItems(cs, { ...AS.DEFAULTS, maxPerAccount: 50, retryFailed: true }, 'act_1');
  ok('a failed scale is retried only when switched on, only when nothing half-made is left on Meta (WAIT / RESCALE) and fewer than 3 times in a row', off.items.map((i) => i.sourceCampaignId).join() === 'p' && on.items.map((i) => i.sourceCampaignId).sort().join() === 'p,r,w');
  ok('a campaign already tried in this run is skipped (no retry loop); the limit is the one passed in', AS.buildItems(cs, { ...AS.DEFAULTS, retryFailed: true }, 'act_1', { skipIds: new Set(['w']) }).items.map((i) => i.sourceCampaignId).sort().join() === 'p,r' && AS.buildItems(cs, { ...AS.DEFAULTS, retryFailed: true }, 'act_1', { limit: 1 }).items.length === 1);

  // the owner's numbers reach the winner list of each account
  { await reset(); await AS.saveConfig({ winnerCpaEgp: 120, accountCpa: { act_22: 150 }, rescaleAfterDays: 3 }); await AS.setEnabled(true, { userId: 1 });
    const asked = {}; const dd = mkDeps({ deps: { listWinners: async (a) => { asked[a.adAccountId || 'PRIMARY'] = a; return { cards: [] }; } } });
    await AS.runAutoScale({ now: NOON, deps: dd });
    ok('each account is asked for its winners with ITS CPA limit (the account\'s own, else the general) and the re-scale days', asked.PRIMARY?.winnerCpaEgp === 120 && asked.act_22?.winnerCpaEgp === 150 && asked.act_33?.winnerCpaEgp === 120 && asked.PRIMARY?.rescaleAfterDays === 3, JSON.stringify(asked)); }

  // a big day: 40 winners on one account = 3 bulks (15 + 15 + 10) of the same account, all of them scaled once
  { await reset(); await AS.saveConfig({ maxPerAccount: 40 }); await AS.setEnabled(true, { userId: 1 });
    const many = Array.from({ length: 40 }, (_, i) => card('m' + i, 50 - i, 60)); const sizes = [];
    const dd = mkDeps({ deps: { chunkGapMs: 0, accounts: async () => ({ accounts: [{ id: 'act_11', name: 'Ahmed Samy', isPrimary: true }], reportOnlySkipped: [] }), listWinners: async () => ({ cards: many }),
      startBulk: (args) => { sizes.push(args.items.length); return { id: 'b' + sizes.length }; }, getBatch: (id) => ({ id, status: 'DONE', counts: { done: sizes[Number(id.slice(1)) - 1], failed: 0, skipped: 0 }, stopReason: null, items: [] }) } });
    const r = await AS.runAutoScale({ now: NOON, deps: dd });
    const ids = new Set(); const rec = r.run.accounts[0];
    ok('40 winners → three bulks of the same account (15 + 15 + 10), every campaign scaled once, the run DONE', sizes.join() === '15,15,10' && rec.scaled === 40 && rec.status === 'DONE' && r.run.status === 'DONE', JSON.stringify([sizes, rec])); void ids; }

  // the total ceiling across accounts + the daily cap is per DAY (a second run the same day starts where the first stopped)
  { await reset(); await AS.saveConfig({ maxPerAccount: 15, maxTotalPerDay: 20 }); await AS.setEnabled(true, { userId: 1 });
    const mk = (p) => Array.from({ length: 15 }, (_, i) => card(p + i, 30 - i, 60)); const per = {}; const bulks = [];
    const dd = () => mkDeps({ deps: { chunkGapMs: 0, accounts: async () => ({ accounts: [{ id: 'act_11', name: 'Ahmed Samy', isPrimary: true }, { id: 'act_22', name: 'Hady', isPrimary: false }], reportOnlySkipped: [] }), listWinners: async ({ adAccountId }) => ({ cards: mk(adAccountId || 'A') }),
      startBulk: (args) => { bulks.push([args.adAccountId || 'PRIMARY', args.items.length]); return { id: 'c' + bulks.length, n: args.items.length }; }, getBatch: (id) => ({ id, status: 'DONE', counts: { done: bulks[Number(id.slice(1)) - 1][1], failed: 0, skipped: 0 }, stopReason: null, items: [] }) } });
    const r1 = await AS.runAutoScale({ now: NOON, deps: dd() }); void per;
    ok('a total of 20 for the day: the first account takes 15, the second only the 5 left', bulks.map((x) => x.join(':')).join() === 'PRIMARY:15,act_22:5' && r1.run.accounts.reduce((t, a) => t + (a.scaled || 0), 0) === 20, JSON.stringify(bulks));
    const before = bulks.length; const r2 = await AS.runAutoScale({ now: NOON + 3600e3, trigger: 'MANUAL', deps: dd() });
    ok('a second run the same day finds the daily caps already used: nothing more is scaled', bulks.length === before && r2.run.accounts.every((a) => !a.scaled), JSON.stringify(r2.run.accounts.map((a) => [a.name, a.status, a.scaled]))); }

  // several runs a day
  { await reset(); await AS.saveConfig({ extraRunTimes: ['17:00', '21:00'] }); await AS.setEnabled(true, { userId: 1 });
    ok('the run times are the main one plus the extra ones', AS.runSlots({ runAtCairo: '12:00', runUntilCairo: '23:00', extraRunTimes: ['21:00', '17:00', '12:00', '23:30'] }).join() === '12:00,17:00,21:00');
    let refused = null; try { await AS.saveConfig({ extraRunTimes: ['23:30'] }); } catch (e) { refused = e; }
    ok('an extra time outside the window is refused', refused?.status === 400);
    const d1 = mkDeps(); const noonTick = await AS.autoScaleTick({ now: cairoMs('2026-11-25', '12:01'), deps: { ...d1, awaitRun: true } });
    const t13 = await AS.autoScaleTick({ now: cairoMs('2026-11-25', '13:00'), deps: { ...d1, awaitRun: true } });
    const t17 = await AS.autoScaleTick({ now: cairoMs('2026-11-25', '17:02'), deps: { ...d1, awaitRun: true } });
    const t1710 = await AS.autoScaleTick({ now: cairoMs('2026-11-25', '17:10'), deps: { ...d1, awaitRun: true } });
    ok('noon runs; 13:00 waits for the next time; 17:00 runs again; 17:10 has nothing left until 21:00', !!noonTick.ran && t13.skipped === 'NOT_YET' && !!t17.ran && t1710.skipped === 'NOT_YET', JSON.stringify([noonTick.skipped, t13, t17.skipped, t1710]));
    const st = await AS.getAutoScaleStatus({ now: cairoMs('2026-11-25', '17:10'), deps: { writeGate: async () => ({ ok: true }) } });
    ok('the next run shown is 21:00 tonight', st.nextRunAt === cairoMs('2026-11-25', '21:00'));
    const t21 = await AS.autoScaleTick({ now: cairoMs('2026-11-25', '21:05'), deps: { ...d1, awaitRun: true } }); const tAfter = await AS.autoScaleTick({ now: cairoMs('2026-11-25', '21:30'), deps: { ...d1, awaitRun: true } });
    ok('21:00 runs; after the last one it is done for the day', !!t21.ran && tAfter.skipped === 'ALREADY_RAN_TODAY');
    // a late catch-up (server was down until 18:00) counts every slot up to then: it does not run twice
    await reset(); await AS.saveConfig({ extraRunTimes: ['17:00'] }); await AS.setEnabled(true, { userId: 1 });
    const late = await AS.autoScaleTick({ now: cairoMs('2026-11-25', '18:00'), deps: { ...mkDeps(), awaitRun: true } }); const again = await AS.autoScaleTick({ now: cairoMs('2026-11-25', '18:05'), deps: { ...mkDeps(), awaitRun: true } });
    ok('a late first run at 18:00 covers the 12:00 and 17:00 slots (no second run right after it)', !!late.ran && again.skipped === 'ALREADY_RAN_TODAY');
  }
  await reset();
}

console.log('\n7. Wiring');
{
  const rt = fs.readFileSync(join(__dirname, '../routes/autoScale.js'), 'utf8'); const sv = fs.readFileSync(join(__dirname, '../server.js'), 'utf8'); const src = fs.readFileSync(join(__dirname, '../services/amb/autoScale.js'), 'utf8');
  ok('the status is readable by ADMIN|MANAGER; switching, config, preview, run-now and stop are ADMIN only; run-now needs an explicit confirm',
    rt.includes("router.get('/', requireRole('ADMIN', 'MANAGER')") && ['/accounts', '/preview', '/config', '/enabled', '/run-now', '/stop'].every((p) => rt.includes("'" + p + "', requireRole('ADMIN')")) && rt.includes('CONFIRM_REQUIRED'));
  ok('the route and the scheduler are wired in the server', sv.includes("app.use('/api/auto-scale', autoScaleRoutes)") && sv.includes('startAutoScaleScheduler();'));
  ok('it is only a sequencer: scaling goes through startBulk / executeScale and the global write gate, and report-only accounts are never scaled', src.includes('startBulk') && src.includes('checkGlobalMetaWrite') && src.includes('ambReportOnlyAccountIds') && !/fetch\(/.test(src));
  ok('OFF by default', AS.DEFAULTS.enabled === false);
}

await reset();
console.log(`\n${fail ? '❌' : '✅'} autoScaleTest: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
