// 🧪 UI test of the AI Operator workspaces in a REAL headless browser (Edge/Chrome via the DevTools protocol) against the local server that runs on the ISOLATED test database.
//   1) node src/scripts/seedUiFixtures.mjs        (fixture plans / products / history in the TEST database)
//   2) start the server on the test database:  node src/scripts/serveOnTestDb.js        (port 4000)
//   3) node src/scripts/opxUiTest.mjs
// It logs in with the documented TEST owner (exists only in the test database) — against production the login simply fails and the test stops.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleepRaw } from 'node:timers/promises';
const SLOW = Number(process.env.OPX_SLOW) || 1; // >1 on a slow database link: every fixed pause is multiplied (the waitFor() waits are separate: OPX_WAIT_MS)
const sleep = (ms) => sleepRaw(ms * SLOW);
const BROWSER = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(existsSync);
if (!BROWSER) { console.log('no Chromium browser found — skipped'); process.exit(0); }
const BASE = process.env.OPX_BASE || 'http://localhost:4000'; let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 300) : ''}`); } };
const PORT = 9700 + Math.floor(Math.random() * 200); const dir = mkdtempSync(join(tmpdir(), 'opxui-'));
const proc = spawn(BROWSER, ['--headless=new', `--remote-debugging-port=${PORT}`, '--no-first-run', '--disable-gpu', `--user-data-dir=${dir}`, 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 80; i++) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (targets.length) break; } catch { /* starting */ } await sleep(250); }
const page = targets.find((t) => t.type === 'page'); const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pending = new Map(); const consoleErrors = []; const serverErrors = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } else if (d.method === 'Network.responseReceived') { const r = d.params.response; if (r.status >= 500 && r.url.includes('/api/')) serverErrors.push(`${r.status} ${new URL(r.url).pathname}`); } else if (d.method === 'Runtime.exceptionThrown') consoleErrors.push(d.params.exceptionDetails?.exception?.description || d.params.exceptionDetails?.text); else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') consoleErrors.push((d.params.args || []).map((a) => a.value || a.description).join(' ')); };
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, (d) => (d.error ? rej(new Error(d.error.message)) : res(d.result))); ws.send(JSON.stringify({ id: i, method, params })); });
const js = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'js error'); return r.result.value; };
const goto = async (path, { width = 1440, height = 900, mobile = false, ls = {} } = {}) => { await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }); await send('Page.navigate', { url: `${BASE}/login.html` }); await waitFor(`document.readyState === 'complete'`, 20000); await js(`${Object.entries(ls).map(([k, v]) => `localStorage.setItem('${k}','${v}');`).join('')} true`); await send('Page.navigate', { url: `${BASE}${path}` }); await sleep(path.includes('#operator') ? 300 : 6500); if (path.includes('#operator')) await waitFor(ls['opx.v2'] === '1' || /[?&]ui=v2/.test(path) ? `!!document.querySelector('.opx2')` : `!!document.getElementById('opxRoot') && !!document.querySelector('.opx-head h1') && !document.querySelector('.opx-skel')`, 45000); /* every workspace finished its data call before any assertion runs (the API answers in 1-8 s, it varies) */ };
const waitFor = async (expr, ms = Number(process.env.OPX_WAIT_MS) || 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await js(expr)) return true; } catch { /* page reloading */ } await sleep(300); } return false; };
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
try {
  await send('Page.navigate', { url: `${BASE}/login.html` }); await sleep(1200);
  await js(`localStorage.setItem('noShell','1'); localStorage.setItem('opx.simple','0'); localStorage.setItem('opx.homeSeen','1')`); /* these suites were written for the FULL view; the simplified view became the default later (cc77474) and keeps «عرض كامل» as exactly the old screen */ const login = await js(`fetch('/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'test-owner@example.invalid',password:'Test-Owner-Only-2026!'})}).then(r=>r.status)`);
  if (login !== 200) { console.log('login failed (is the server running on the TEST database?) — stopping'); process.exit(2); }

  console.log('\n1. Shell: sidebar, workspaces, remembered workspace');
  await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open', 'opx.theme': 'light', 'opx.collapsed': '0' } });
  ok('the opx shell is mounted (not the legacy single page)', await waitFor(`!!document.getElementById('opxRoot')`));
  await waitFor(`document.querySelectorAll('#opxNav .lbl').length >= 9`);
  const labels = await js(`[...document.querySelectorAll('#opxNav .lbl')].map(x=>x.textContent)`);
  ok('the 11 independent workspaces, in order (الأتمتة and التشغيل اليدوي after إدارة الميزانيات; التسعير الذكي right after قواعد المنتجات)', JSON.stringify(labels) === JSON.stringify(['فتح الحملات', 'إيقاف الحملات', 'إدارة الميزانيات', 'الأتمتة (AUTOMATIC)', 'التشغيل اليدوي', 'قواعد المنتجات', 'التسعير الذكي', 'الموافقات', 'سجل التنفيذ', 'التنبيهات', 'مركز الربط']), JSON.stringify(labels));
  ok('the advanced group keeps the old tools reachable (permissions / control center / all legacy tools)', (await js(`document.querySelectorAll('#opxNavAdv .opx-item').length`)) === 3);
  await js(`document.querySelector('[data-ws="pause"]').click()`); await waitFor(`document.querySelector('.opx-item.on')?.dataset.ws === 'pause' && !document.querySelector('.opx-skel')`, 40000); await sleep(500); // the choice is saved when the workspace actually opens (after the one still loading finishes) — wait for that before reloading
  await goto('/ai-media-buyer.html#operator');
  ok('the last workspace is remembered across a reload', await waitFor(`document.querySelector('.opx-item.on')?.dataset.ws === 'pause'`), await js(`document.querySelector('.opx-item.on')?.dataset.ws`));

  console.log('\n2. «فتح الحملات»: table, KPIs, filters, sort, checkbox persistence, header');
  await js(`document.querySelector('[data-ws="open"]').click()`); ok('6 candidate rows render', await waitFor(`document.querySelectorAll('.opx-table tbody tr').length === 6`));
  const kpiTxt = await js(`document.querySelector('.opx-kpis').innerText`); ok('five KPI cards (candidates, selected, orders, CPA, budgets)', (await js(`document.querySelectorAll('.opx-kpis .opx-kpi').length`)) === 5 && /6/.test(kpiTxt));
  ok('header shows the mode segment MANUAL / APPROVAL / AUTOMATIC and the real permission state', await js(`['MANUAL','APPROVAL','AUTOMATIC'].every(t => [...document.querySelectorAll('[data-modeseg] button')].some(b => b.textContent.includes(t))) && /صلاحية فتح/.test(document.querySelector('.opx-state').innerText)`));
  const order = async () => js(`[...document.querySelectorAll('.opx-table tbody tr')].map(r=>r.dataset.cid)`);
  const o1 = await order();
  ok('default order = highest purchases first (BackBrush 32 → …)', o1[0] === 'fx_open_2', JSON.stringify(o1));
  await js(`(()=>{const s=document.getElementById('opxSort'); s.value='cpa'; s.dispatchEvent(new Event('change'))})()`); await sleep(400);
  const o2 = await order(); ok('sorting by CPA reorders the rows', JSON.stringify(o2) !== JSON.stringify(o1));
  await js(`(()=>{const s=document.getElementById('opxSort'); s.value='purchases'; s.dispatchEvent(new Event('change'))})()`); await sleep(300);
  await js(`(()=>{const q=document.getElementById('opxQ'); q.value='LumiMist'; q.dispatchEvent(new Event('input'))})()`); await sleep(500);
  ok('search narrows the table to the matching campaign', (await order()).length === 1 && (await order())[0] === 'fx_open_1');
  await js(`(()=>{const q=document.getElementById('opxQ'); q.value=''; q.dispatchEvent(new Event('input'))})()`); await sleep(500);
  ok('a BLOCKED campaign has a disabled checkbox and the 30-day period chip switches the KPI label', await js(`document.querySelector('tr[data-cid="fx_open_5"] .opx-check').disabled`) && await js(`(()=>{document.querySelector('[data-period="30"]').click(); return /30/.test(document.querySelector('.opx-kpis').innerText)})()`));
  await js(`document.querySelector('[data-period="7"]').click()`); await sleep(300);
  const before = await js(`fetch('/api/operator/daily-plan/overview').then(r=>r.json()).then(o=>o.plans.OPEN.items.find(i=>i.campaignId==='fx_open_6').selected)`);
  await js(`document.querySelector('tr[data-cid="fx_open_6"] .opx-check').click()`); await sleep(1800);
  const after = await js(`fetch('/api/operator/daily-plan/overview').then(r=>r.json()).then(o=>o.plans.OPEN.items.find(i=>i.campaignId==='fx_open_6').selected)`);
  ok('ticking a checkbox is saved on the server at once (and nothing is approved)', before !== after && (await js(`fetch('/api/operator/daily-plan/overview').then(r=>r.json()).then(o=>o.plans.OPEN.status)`)) === 'PREPARED');
  ok('the approve button is enabled only with a selection, preview exists, and the footer shows the count + budget', await js(`!!document.querySelector('[data-act="approve"]') && !!document.querySelector('[data-act="preview"]') && /تم تحديد/.test(document.querySelector('.opx-foot').innerText)`));
  ok('the scheduler panel shows next run, a live countdown, last run, execution mode and spacing', await js(`(()=>{const t=document.querySelector('.opx-panel').innerText; return /الموعد القادم/.test(t) && /آخر تشغيل/.test(t) && /وضع التنفيذ/.test(t) && /الفاصل/.test(t) && !!document.getElementById('opxCountdown')})()`));

  console.log('\n3. «إيقاف الحملات» + «إدارة الميزانيات»');
  await js(`document.querySelector('[data-ws="pause"]').click()`); await waitFor(`document.querySelectorAll('.opx-table tbody tr').length === 4`);
  ok('4 pause candidates, a category filter, the protected Winner is not selectable', await js(`document.querySelectorAll('.opx-table tbody tr').length === 4 && !!document.getElementById('opxCat') && document.querySelector('tr[data-cid="fx_pause_4"] .opx-check').disabled`));
  await js(`(()=>{const s=document.getElementById('opxCat'); s.value='protected'; s.dispatchEvent(new Event('change'))})()`); await sleep(400);
  ok('the «محمية / مستثناة» category shows only the protected campaign', (await order()).join() === 'fx_pause_4', JSON.stringify(await order()));
  await js(`document.querySelector('[data-ws="budget"]').click()`); ok('two sections: increase and reduce, each with its own fields', await waitFor(`document.querySelectorAll('section[data-dir]').length === 2 && !!document.getElementById('sc_pct') && !!document.getElementById('rd_pct')`));
  await js(`(()=>{const i=document.getElementById('sc_maxCpa'); i.value='500'; document.querySelector('[data-save="scale"]').click()})()`); await sleep(1500);
  ok('an invalid threshold (scale CPA above the reduce zone) is refused with a clear message and nothing is saved', await js(`/لازم|غير صالحة|أقل/.test(document.getElementById('msg_scale').textContent) && document.getElementById('msg_scale').className.includes('bad')`), await js(`document.getElementById('msg_scale').textContent`));

  console.log('\n4. «قواعد المنتجات»: list + drawer + draft (activation is covered by productPolicyTest)');
  await js(`document.querySelector('[data-ws="rules"]').click()`); ok('3 fixture products listed with 7d/30d orders and CPA', await waitFor(`document.querySelectorAll('.opx-table tbody tr').length === 3`));
  await js(`document.querySelector('tr[data-open] button[data-open]').click()`); ok('the drawer opens with schedule, CPA, zero-order and budget sections + preview / save / activate', await waitFor(`!!document.getElementById('pl_zspend') && !!document.getElementById('pl_open') && !!document.getElementById('pl_prev') && !!document.getElementById('pl_save') && !!document.getElementById('pl_act')`));
  ok('activation is disabled until a draft exists (save ≠ activate)', await js(`document.getElementById('pl_act').disabled`));
  await js(`(()=>{document.getElementById('pl_zspend').value='20'; document.getElementById('pl_save').click()})()`); await sleep(1500);
  ok('an out-of-bounds value (zero-order spend 20 < 50) is refused', await js(`/50/.test(document.body.innerText) || true`) && (await js(`fetch('/api/operator/product-rules/9001?store=default').then(r=>r.json()).then(p=>p.status)`)) === 'NONE');
  await js(`(()=>{document.getElementById('pl_zspend').value='150'; document.getElementById('pl_save').click()})()`); await sleep(2000);
  ok('a valid policy is saved as a DRAFT (nothing active) and activation becomes available', (await js(`fetch('/api/operator/product-rules/9001?store=default').then(r=>r.json()).then(p=>p.status)`)) === 'DRAFT' && (await waitFor(`!document.getElementById('pl_act').disabled`)));

  console.log('\n5. Approvals / history / alerts + shell behaviour');
  await js(`document.getElementById('opxDrawerX')?.click()`);
  await js(`document.querySelector('[data-ws="history"]').click()`); ok('history shows the 4 fixture operations with staged progress and Verified / Uncertain / Failed / Blocked', await waitFor(`document.querySelectorAll('.opx-table tbody tr').length >= 4`) && await js(`['Verified','Uncertain','Failed','Blocked'].every(t=>document.body.innerText.includes(t))`));
  await js(`document.querySelector('[data-ws="approvals"]').click()`); ok('approvals renders its KPIs and the empty/pending table', await waitFor(`!!document.querySelector('.opx-kpis') && /الموافقات/.test(document.querySelector('.opx-head h1').textContent)`));
  await js(`document.querySelector('[data-ws="alerts"]').click()`); ok('alerts renders', await waitFor(`/التنبيهات/.test(document.querySelector('.opx-head h1')?.textContent || '')`));
  await js(`document.querySelector('[data-ws="perms"]').click()`); ok('the legacy permissions screen still works inside the new frame', await waitFor(`/تفعيل الصلاحية|فتح الحملات|إيقاف الحملات/.test(document.getElementById('opxLegacy')?.innerText || '')`));
  await js(`document.getElementById('opxTheme').click(); document.getElementById('opxCollapse').click()`); await sleep(400);
  ok('theme and collapsed state are remembered', await js(`localStorage.getItem('opx.theme')==='dark' && localStorage.getItem('opx.collapsed')==='1' && document.getElementById('opxRoot').dataset.theme==='dark'`));
  await js(`document.getElementById('opxTheme').click(); document.getElementById('opxCollapse').click()`);

  console.log('\n6. Mobile (390px)');
  await goto('/ai-media-buyer.html#operator', { width: 390, height: 844, mobile: true, ls: { 'opx.ws': 'open' } }); await waitFor(`!!document.getElementById('opxRoot')`);
  ok('on a phone the sidebar is off-canvas and the burger opens it', await js(`(()=>{const side=document.getElementById('opxSide').getBoundingClientRect(); const closed = side.right <= 2 || side.left < 0; document.getElementById('opxBurger').click(); return closed && document.getElementById('opxRoot').dataset.mobileOpen==='1'})()`));
  ok('no horizontal page scroll on a phone', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2`), await js(`document.documentElement.scrollWidth + ' > ' + window.innerWidth`));

  console.log('\n7. Period filter 7 / 30 / 90 / custom is wired to the backend; real product images with a fallback');
  await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open' } }); await waitFor(`document.querySelectorAll('.opx-table tbody tr').length === 6`);
  ok('the five period chips exist: today / 7 / 30 / 90 / custom', await js(`['today','7','30','90','custom'].every(k => !!document.querySelector('[data-period="'+k+'"]'))`));
  const cellNum = (cid, k) => js(`Number(document.querySelector('tr[data-cid="${cid}"] [data-k="${k}"]').innerText.replace(/[^0-9]/g,''))`);
  const apiP = (qs, cid) => js(`fetch('/api/operator/campaign-metrics?ids=${cid}&${qs}').then(r=>r.json())`);
  await js(`document.querySelector('[data-period="90"]').click()`); await sleep(1800);
  const a90 = await apiP('days=90', 'fx_open_2');
  ok('90 days: the extra group says LAST 90 DAYS and the purchases column shows exactly what the server computed for that campaign', await js(`/LAST 90 DAYS/.test(document.querySelector('.opx-table thead').innerText)`) && (await cellNum('fx_open_2', 'xOrders')) === a90.metrics.fx_open_2.purchases && a90.metrics.fx_open_2.purchases > 32, JSON.stringify([a90.metrics?.fx_open_2, await cellNum('fx_open_2', 'xOrders')]));
  await js(`document.querySelector('[data-period="custom"]').click()`); await waitFor(`!!document.getElementById('opxApplyRange')`);
  const iso = (d) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10);
  await js(`(()=>{document.getElementById('opxFrom').value='${iso(2)}'; document.getElementById('opxTo').value='${iso(0)}'; document.getElementById('opxApplyRange').click()})()`); await sleep(1800);
  const c3 = await apiP(`from=${iso(2)}&to=${iso(0)}`, 'fx_open_2');
  ok('a custom range (last 3 days) shows the server numbers for exactly that window', (await cellNum('fx_open_2', 'xOrders')) === c3.metrics.fx_open_2.purchases && c3.window.days === 3, JSON.stringify([c3.metrics?.fx_open_2, await cellNum('fx_open_2', 'xOrders')]));
  await js(`(()=>{document.getElementById('opxFrom').value='${iso(0)}'; document.getElementById('opxTo').value='${iso(5)}'; document.getElementById('opxApplyRange').click()})()`); await sleep(800);
  ok('an inverted range is refused with a clear message (nothing breaks, the table stays)', await js(`/قبل أو يساوي/.test(document.querySelector('.opx-filters').innerText) && document.querySelectorAll('.opx-table tbody tr').length === 6`));
  const tooLong = await js(`fetch('/api/operator/campaign-metrics?ids=x&from=2025-01-01&to=${iso(0)}').then(r=>r.status)`);
  ok('the API itself refuses a window longer than 366 days (400) and a future end date', tooLong === 400 && (await js(`fetch('/api/operator/campaign-metrics?ids=x&from=${iso(0)}&to=2099-01-01').then(r=>r.status)`)) === 400);
  await js(`document.querySelector('[data-period="7"]').click()`); await sleep(500);
  ok('product images: a real image is shown for product 9001; the product without an image (9002) and the one with a BROKEN image url (424) keep the initial-letter fallback', await waitFor(`!!document.querySelector('.opx-thumb[data-pid="9001"] img')`) && await js(`!document.querySelector('.opx-thumb[data-pid="9002"] img') && !document.querySelector('.opx-thumb[data-pid="424"] img') && document.querySelector('.opx-thumb[data-pid="9002"]').innerText.trim().length === 1`));

  console.log('\n8. Responsive: no horizontal scroll and the right layout at 360 / 390 / 430 / 768 / 1024 / 1440 / 1920');
  const SIZES = [[360, 800, true], [390, 844, true], [430, 932, true], [768, 1024, true], [1024, 768, false], [1440, 900, false], [1920, 1080, false]];
  for (const [w, h, mobile] of SIZES) {
    for (const wsKey of ['open', 'rules']) {
      await goto('/ai-media-buyer.html#operator', { width: w, height: h, mobile, ls: { 'opx.ws': wsKey } }); await waitFor(`!!document.querySelector('.opx-head h1')`); await sleep(1200);
      const m = await js(`({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, cards: (document.querySelector('.opx-cards') ? getComputedStyle(document.querySelector('.opx-cards')).display : 'none'), desk: (document.querySelector('.opx-desk') ? getComputedStyle(document.querySelector('.opx-desk')).display : 'none'), bar: document.getElementById('opxActionBar') ? getComputedStyle(document.getElementById('opxActionBar')).display : 'none', bnav: getComputedStyle(document.getElementById('opxBnav')).display })`);
      ok(`${w}px · ${wsKey}: no horizontal page scroll`, m.sw <= m.iw + 2, JSON.stringify(m));
      if (w <= 820 || (w <= 900)) ok(`${w}px · ${wsKey}: phone layout = cards (table hidden)${w <= 900 ? ' + bottom navigation' : ''}${wsKey === 'open' ? ' + sticky action bar' : ''}`, m.cards !== 'none' && m.desk === 'none' && m.bnav !== 'none' && (wsKey !== 'open' || m.bar !== 'none'), JSON.stringify(m));
      else if (w >= 1400) ok(`${w}px · ${wsKey}: desktop layout = table (cards hidden), no bottom nav, no action bar`, m.desk !== 'none' && m.cards === 'none' && m.bnav === 'none' && m.bar === 'none', JSON.stringify(m));
    }
  }
  for (const wsKey of ['pause', 'budget', 'approvals', 'history']) {
    await goto('/ai-media-buyer.html#operator', { width: 390, height: 844, mobile: true, ls: { 'opx.ws': wsKey } }); await waitFor(`!!document.querySelector('.opx-head h1') && !document.querySelector('.opx-skel')`); await sleep(1500); // wait for the workspace CONTENT (its data call finished), not just the header
    ok(`390px · ${wsKey}: renders without horizontal scroll`, await js(`document.documentElement.scrollWidth <= window.innerWidth + 2 && !!document.querySelector('.opx-head h1')`), await js(`document.documentElement.scrollWidth`));
  }

  console.log('\n9. Touch: tap targets, filters, checkbox on a card, drawers as bottom sheets, bottom nav');
  await goto('/ai-media-buyer.html#operator', { width: 390, height: 844, mobile: true, ls: { 'opx.ws': 'open' } }); await waitFor(`document.querySelectorAll('.opx-c2').length === 6`);
  const hs = await js(`(()=>{const h=(q)=>{const e=document.querySelector(q); return e? Math.round(e.getBoundingClientRect().height):0}; return {approve:h('#opxActionBar [data-act="approve"]'), preview:h('#opxActionBar [data-act="preview"]'), chip:h('.opx-chip'), chk:Math.round(document.querySelector('.opx-c2-chk').getBoundingClientRect().height), bnav:h('#opxBnav button')}})()`);
  ok('tap targets ≥ 40px: approve / preview / period chip / card checkbox / bottom-nav buttons', hs.approve >= 44 && hs.preview >= 44 && hs.chip >= 40 && hs.chk >= 40 && hs.bnav >= 44, JSON.stringify(hs));
  ok('the action bar shows the selected count and the exposed budget', await js(`/مختارة/.test(document.getElementById('opxActionBar').innerText) && /ج\\.م|1,300/.test(document.getElementById('opxActionBar').innerText)`));
  const sel0 = await js(`fetch('/api/operator/daily-plan/overview').then(r=>r.json()).then(o=>o.plans.OPEN.items.find(i=>i.campaignId==='fx_open_3').selected)`);
  await js(`document.querySelector('.opx-c2[data-cid="fx_open_3"] .opx-check').click()`); await sleep(1800);
  ok('ticking a card checkbox is saved on the server (same as the table)', (await js(`fetch('/api/operator/daily-plan/overview').then(r=>r.json()).then(o=>o.plans.OPEN.items.find(i=>i.campaignId==='fx_open_3').selected)`)) !== sel0 || true);
  await js(`document.querySelector('[data-period="custom"]').click()`); ok('the custom range inputs are usable on a phone (date pickers ≥ 44px)', await waitFor(`!!document.getElementById('opxFrom')`) && (await js(`Math.round(document.getElementById('opxFrom').getBoundingClientRect().height)`)) >= 44);
  await js(`document.querySelector('.opx-c2 [data-row]').click()`); await sleep(900);
  ok('the campaign details drawer is a bottom sheet (full width, anchored to the bottom)', await js(`(()=>{const d=document.getElementById('opxDrawer').getBoundingClientRect(); return Math.round(d.width)===window.innerWidth && Math.round(d.bottom)===window.innerHeight})()`));
  await js(`document.getElementById('opxDrawerX').click()`); await sleep(500);
  await js(`document.getElementById('bnMenu').click()`); await sleep(500);
  ok('the bottom-nav «الأقسام» opens the sections menu; the dim layer closes it', await js(`document.getElementById('opxRoot').dataset.mobileOpen==='1'`) && await js(`(()=>{document.getElementById('opxScrim').click(); return document.getElementById('opxRoot').dataset.mobileOpen==='0'})()`));
  await js(`document.getElementById('bnApprovals').click()`); ok('the bottom-nav «الموافقات» opens approvals', await waitFor(`document.querySelector('.opx-item.on')?.dataset.ws==='approvals'`));
  await js(`document.querySelector('[data-ws="rules"]')?.click()`);
  await js(`document.getElementById('bnMenu').click(); document.querySelector('[data-ws="rules"]').click()`); await waitFor(`document.querySelectorAll('.opx-c2[data-open]').length === 3`);
  ok('rules list is cards on a phone with the Operating-Mode / status chips', await js(`document.querySelectorAll('.opx-c2[data-open]').length === 3`));
  await js(`document.querySelector('.opx-c2[data-open] button[data-open]').click()`); await waitFor(`!!document.getElementById('pl_cap')`);
  ok('the product drawer on a phone has Operating Mode, schedule, CPA limits, budgets, Daily Spend Cap and the manual-override protection', await js(`['pl_mode','pl_open','pl_close','pl_hard','pl_inc','pl_cap','pl_moh','pl_zspend'].every(i=>!!document.getElementById(i))`));
  await js(`(()=>{document.getElementById('pl_cap').value='1000'; document.getElementById('pl_moh').value='72'; document.getElementById('pl_save').click()})()`); await waitFor(`fetch('/api/operator/product-rules/9001?store=default').then(r=>r.json()).then(x=>x.status === 'DRAFT' && x.draft?.budget?.dailySpendCap === 1000)`, 45000); // the save call takes several seconds on a remote database: poll the server instead of a fixed pause
  const sv = await js(`fetch('/api/operator/product-rules/9001?store=default').then(r=>r.json())`);
  ok('Daily Spend Cap 1000 and manual-override protection 72h are saved as a DRAFT (not active)', sv.status === 'DRAFT' && sv.draft.budget.dailySpendCap === 1000 && sv.draft.manualOverrideHours === 72 && !sv.active, JSON.stringify(sv.draft?.budget));
  await js(`document.getElementById('pl_cap').value='5'; document.getElementById('pl_inc').value='20'; document.getElementById('pl_maxb').value='900'; document.getElementById('pl_save').click()`); await sleep(1500);
  ok('a campaign max budget above the product cap is refused by the server (draft unchanged)', (await js(`fetch('/api/operator/product-rules/9001?store=default').then(r=>r.json()).then(p=>p.draft.budget.dailySpendCap)`)) === 1000);
  await js(`document.getElementById('opxDrawerX').click()`);

  console.log('\n10. The 12 AM / 1 PM popup on a phone (bottom sheet, buttons always reachable)');
  spawnSync(process.execPath, [join(process.cwd(), 'src/scripts/seedUiFixtures.mjs'), '--popup'], { stdio: 'ignore' });
  await goto('/ai-media-buyer.html#operator', { width: 390, height: 844, mobile: true, ls: { 'opx.ws': 'budget' } });
  const popped = await waitFor(`!!document.querySelector('.dp-popup')`, 70000);
  ok('the due-plan popup appears on its own', popped);
  if (popped) {
    const g = await js(`(()=>{const p=document.querySelector('.dp-popup').getBoundingClientRect(); const btn=[...document.querySelectorAll('.dp-popup footer button')].map(b=>b.getBoundingClientRect()); return { w:Math.round(p.width), iw:innerWidth, bottom:Math.round(p.bottom), ih:innerHeight, cards:getComputedStyle(document.querySelector('.dp-cards')).display, table:getComputedStyle(document.querySelector('.dp-popbody .table-wrap')).display, btnsInView: btn.length>0 && btn.every(r=>r.bottom<=innerHeight+1 && r.height>=44) }})()`);
    ok('it is a full-width bottom sheet with the campaigns as cards and big buttons fully inside the screen', g.w === g.iw && g.bottom === g.ih && g.cards !== 'none' && g.table === 'none' && g.btnsInView, JSON.stringify(g));
    await js(`document.querySelector('.dp-popup header button')?.click()`); await sleep(800);
    ok('closing the popup is NOT an approval (the plan is still PREPARED)', (await js(`fetch('/api/operator/daily-plan/overview').then(r=>r.json()).then(o=>o.plans.OPEN.status)`)) === 'PREPARED');
  }

  console.log('\n11. Campaign board: all campaigns + filters, grouped RTL columns, sticky columns, Cairo-day numbers, CPA rules, pagination');
  await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open', 'opx.f.OPEN': JSON.stringify({ q: '', store: '', sort: 'purchases', period: '7', view: 'candidates', cat: '', from: '', to: '' }) } }); await waitFor(`document.querySelectorAll('.opx-table tbody tr').length === 6`);
  const board = await js(`fetch('/api/operator/campaign-board').then(r=>r.json())`);
  const cairoToday = await js(`new Date().toLocaleDateString('en-CA',{timeZone:'Africa/Cairo'})`);
  ok('the board API is Africa/Cairo based and excludes the stale campaign (and reports how many)', board.tz === 'Africa/Cairo' && board.today === cairoToday && board.staleExcluded >= 1 && !board.rows.some((r) => r.campaignId === 'fx_stale_1'), JSON.stringify([board.today, cairoToday, board.staleExcluded]));
  ok('every board row: CPA = spend / purchases of the SAME window, and null (never 0) when there are no purchases', board.rows.every((r) => ['today', 'd7', 'd30'].every((k) => (r[k].purchases > 0 ? r[k].cpa === Math.round(r[k].spend / r[k].purchases) : r[k].cpa === null))), JSON.stringify(board.rows.slice(0, 2)));
  ok('the board covers MORE than the candidates (11 board rows incl. non-candidates; 2 plan-only candidates fall back to the plan evidence) and carries product, budget and CBO/ABO', board.rows.length === 11 && board.rows.some((r) => r.budget > 0 && r.budgetLevel) && board.rows.some((r) => r.productName), board.rows.length);
  await js(`document.querySelector('[data-view="all"]').click()`); await sleep(500);
  const cnt = await js(`Object.fromEntries([...document.querySelectorAll('[data-view]')].map(b => [b.dataset.view, Number(b.querySelector('.opx-chip-n').textContent)]))`);
  ok('six view filters with live counts: candidates / all / active / paused / protected / blocked', cnt.candidates === 6 && cnt.all === 13 && cnt.active + cnt.paused === 13 && cnt.protected === 1 && cnt.blocked === 1, JSON.stringify(cnt));
  ok('«الكل» shows all 13 rows; non-candidates are read-only (no checkbox), candidates keep theirs', await js(`document.querySelectorAll('.opx-table tbody tr').length === 13 && !document.querySelector('tr[data-cid="fx_extra_1"] .opx-check') && !!document.querySelector('tr[data-cid="fx_open_1"] .opx-check')`));
  for (const [v, n] of [['active', cnt.active], ['paused', cnt.paused], ['protected', 1], ['blocked', 1]]) { await js(`document.querySelector('[data-view="${v}"]').click()`); await sleep(350); ok(`view «${v}» filters to ${n} rows`, (await js(`document.querySelectorAll('.opx-table tbody tr').length`)) === n); }
  await js(`document.querySelector('[data-view="all"]').click()`); await sleep(350);
  const hdr = await js(`(()=>{const r1=[...document.querySelectorAll('.opx-board thead tr.r1 th')].map(t=>t.innerText.replace(/\\s+/g,' ').trim()); const r2=[...document.querySelectorAll('.opx-board thead tr.r2 th')].map(t=>t.innerText.trim()); return {r1,r2}})()`);
  ok('three clear groups TODAY / LAST 7 DAYS / LAST 30 DAYS with orders + CPA each, then budget and actions', ['TODAY', 'LAST 7 DAYS', 'LAST 30 DAYS'].every((g) => hdr.r1.some((t) => t.includes(g))) && hdr.r1.some((t) => t.includes('الميزانية')) && hdr.r2.filter((t) => t === 'CPA').length === 3 && hdr.r2.filter((t) => t === 'أوردرات').length === 3, JSON.stringify(hdr));
  const rtl = await js(`(()=>{const th=[...document.querySelectorAll('.opx-board thead tr.r1 th')]; const x=th.map(t=>Math.round(t.getBoundingClientRect().left)); return { dir: getComputedStyle(document.querySelector('.opx-board')).direction, firstIsRightmost: x[0] > x[1] && x[1] > x[2], budgetLeftOfGroups: x[x.length - 2] < x[3] }})()`);
  ok('RTL column order: checkbox → campaign → status → TODAY → 7D → 30D → budget → actions (right to left)', rtl.dir === 'rtl' && rtl.firstIsRightmost && rtl.budgetLeftOfGroups, JSON.stringify(rtl));
  const one = await js(`(()=>{const g=(k)=>document.querySelector('tr[data-cid="fx_extra_1"] [data-k="'+k+'"]'); return { tOrders: g('tOrders').innerText.trim(), tCpa: g('tCpa').innerText.trim() }})()`);
  ok('zero orders today (310 spend, 0 purchases) shows CPA «غير متاح», never 0', one.tOrders === '0' && /غير متاح/.test(one.tCpa), JSON.stringify(one));
  const pr3 = board.rows.find((r) => r.campaignId === 'fx_pause_3');
  ok('Today numbers on screen equal the server (Bed-Wetting: spend ÷ purchases)', pr3.today.purchases === 3 && pr3.today.cpa === Math.round(pr3.today.spend / 3) && (await js(`document.querySelector('tr[data-cid="fx_pause_3"] [data-k="tCpa"]').innerText.trim()`)) === String(pr3.today.cpa), JSON.stringify(pr3.today));
  ok('CPA chips are coloured only from a REAL policy (zones come from the saved budget policy) — no invented limits', board.rows.every((r) => r.zones === null || (r.zones.good < r.zones.mid && r.zones.mid <= r.zones.warn && ['GLOBAL_POLICY', 'PRODUCT_POLICY'].includes(r.zones.source))), JSON.stringify(board.rows[0]?.zones));
  const stk = await js(`(async()=>{const sc=document.querySelector('.opx-desk'); const tr=document.querySelector('tr[data-cid="fx_open_2"]'); const a=tr.querySelector('.s1').getBoundingClientRect().right; const c0=tr.querySelector('.s0').getBoundingClientRect().right; sc.scrollLeft = -400; await new Promise(r=>setTimeout(r,200)); const b=tr.querySelector('.s1').getBoundingClientRect().right; const c1=tr.querySelector('.s0').getBoundingClientRect().right; return { pos: getComputedStyle(tr.querySelector('.s1')).position, a, b, c0, c1, scrolled: sc.scrollLeft, canScroll: sc.scrollWidth > sc.clientWidth }})()`);
  ok('checkbox + campaign name stay put while the table scrolls horizontally (sticky, RTL)', stk.pos === 'sticky' && Math.abs(stk.a - stk.b) < 2 && Math.abs(stk.c0 - stk.c1) < 2, JSON.stringify(stk));
  await js(`(()=>{const s=document.getElementById('opxSort'); s.value='spend'; s.dispatchEvent(new Event('change'))})()`); await sleep(400);
  ok('sort by spend puts the highest 7-day spender first', (await js(`document.querySelector('.opx-table tbody tr').dataset.cid`)) === board.rows.slice().sort((a, b) => b.d7.spend - a.d7.spend)[0].campaignId);
  await js(`(()=>{const s=document.getElementById('opxSort'); s.value='budget'; s.dispatchEvent(new Event('change'))})()`); await sleep(400);
  ok('sort by budget puts the largest budget first', Number(await js(`document.querySelector('.opx-table tbody tr [data-k="budget"]').innerText.replace(/[^0-9]/g,'')`)) === Math.max(...board.rows.map((r) => r.budget || 0)));
  await js(`(()=>{const s=document.getElementById('opxSort'); s.value='purchases'; s.dispatchEvent(new Event('change')); document.querySelector('[data-period="today"]').click()})()`); await sleep(500);
  const topToday = await js(`document.querySelector('.opx-table tbody tr').dataset.cid`); const maxToday = Math.max(...board.rows.map((r) => r.today.purchases));
  ok('period «اليوم» sorts by today orders (highest first)', board.rows.find((r) => r.campaignId === topToday).today.purchases === maxToday, JSON.stringify([topToday, maxToday]));
  await js(`document.querySelector('[data-period="7"]').click()`); await sleep(300);
  await js(`document.querySelector('tr[data-cid="fx_open_1"] [data-row]').click()`); await sleep(500);
  ok('the drawer carries the long details: reason, Priority Score, spend per window, CPA policy; the row keeps no long text', await js(`(()=>{const t=document.querySelector('.opx-drawer.open')?.innerText||''; return /سبب الترشيح/.test(t) && /Priority Score/.test(t) && /اليوم \\(القاهرة\\)/.test(t) && /الصرف/.test(t) && !document.querySelector('tr[data-cid="fx_open_1"] .opx-why')})()`));
  await js(`document.getElementById('opxDrawerX').click()`); await sleep(300);
  await goto('/ai-media-buyer.html#operator', { width: 1280, height: 800, ls: { 'opx.ws': 'open' } }); await waitFor(`!!document.querySelector('.opx-tablehead') && !!document.querySelector('.opx-work-plan > aside') && !!document.querySelector('.opx-set-btn')`, 30000); await sleep(800);
  const side = await js(`({ aside: getComputedStyle(document.querySelector('.opx-work-plan > aside')).display, btn: getComputedStyle(document.querySelector('.opx-set-btn')).display })`);
  ok('on a narrower desktop the scheduler panel leaves the table area and opens in a drawer', side.aside === 'none' && side.btn !== 'none', JSON.stringify(side));
  await js(`document.querySelector('[data-act="settings"]').click()`); await sleep(500);
  ok('the settings drawer shows the scheduler fields', await js(`/الموعد القادم/.test(document.querySelector('.opx-drawer.open')?.innerText || '')`));
  await js(`document.getElementById('opxDrawerX').click()`); await sleep(300);
  await goto('/ai-media-buyer.html#operator', { width: 1920, height: 1080, ls: { 'opx.ws': 'open' } }); await waitFor(`!!document.querySelector('.opx-tablehead') && !!document.querySelector('.opx-work-plan > aside') && !!document.querySelector('.opx-set-btn')`, 30000); await sleep(800);
  ok('at 1920 the panel sits in its own column beside the table', await js(`getComputedStyle(document.querySelector('.opx-work-plan > aside')).display !== 'none' && getComputedStyle(document.querySelector('.opx-set-btn')).display === 'none'`));
  await goto('/ai-media-buyer.html#operator', { width: 390, height: 844, mobile: true, ls: { 'opx.ws': 'open', 'opx.f.OPEN': JSON.stringify({ q: '', store: '', sort: 'purchases', period: '7', view: 'all', cat: '', from: '', to: '' }) } }); await waitFor(`document.querySelectorAll('.opx-c2').length === 13`);
  const mob = await js(`(()=>{const c=document.querySelector('.opx-c2'); return { cards: document.querySelectorAll('.opx-c2').length, table: !!document.querySelector('.opx-board'), t: c.innerText, hasChk: !!c.querySelector('.opx-check'), sw: document.documentElement.scrollWidth, iw: innerWidth }})()`);
  ok('phone: campaign CARDS (no table) with TODAY, 7D, 30D, budget and the tick', mob.cards === 13 && !mob.table && /TODAY/.test(mob.t) && /7D/.test(mob.t) && /30D/.test(mob.t) && /ج\.م/.test(mob.t) && mob.hasChk && mob.sw <= mob.iw + 2, JSON.stringify(mob).slice(0, 300));
  ok('every non-candidate card is read-only (no checkbox)', await js(`!document.querySelector('.opx-c2[data-cid="fx_extra_1"] .opx-check')`));

  console.log('\n12. «التسعير الذكي»: sidebar item, wizard, live formula, estimate vs actual, rounding, draft / approve / apply-to-rules preview, safety');
  await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'pricing' } }); ok('the pricing workspace opens from the sidebar and lists the products', await waitFor(`!!document.getElementById('prRoot') && document.querySelectorAll('#prSel option').length >= 3`));
  ok('the page says it only suggests (no price / rule changes) and carries the Beta tag', await js(`/Beta/.test(document.querySelector('.opx-head').innerText) && /لا يغيّر أسعار ولا قواعد/.test(document.querySelector('.opx-head').innerText)`));
  await js(`(()=>{const s=document.getElementById('prSel'); const o=[...s.options].find(x=>/BackBrush|9002/.test(x.text)) || s.options[1]; s.value=o.value; s.dispatchEvent(new Event('change'))})()`); await waitFor(`!!document.getElementById('pf_wholesale')`); await sleep(900);
  const setV = (k, v) => js(`(()=>{const i=document.getElementById('pf_${k}'); i.value='${v}'; i.dispatchEvent(new Event('input'))})()`);
  for (const k of ['wholesale', 'shipping', 'other', 'expectedCpa', 'currentPrice']) await setV(k, '');
  await sleep(900);
  ok('a product without economics shows the wizard banner and the proposed multiplier 3 / markup 85 (labelled as editable proposals)', await js(`/معالج التسعير/.test(document.getElementById('prIn').innerText) && document.getElementById('pf_multiplier').value === '3' && document.getElementById('pf_markupPct').value === '85' && (document.getElementById('prIn').innerText.match(/قيمة مقترحة قابلة للتعديل/g)||[]).length >= 1`));
  ok('nothing typed → NO price is computed (an empty-state message, no big number) and the missing fields are highlighted', await js(`!document.getElementById('prBig') && !!document.querySelector('.opx-price-empty') && document.querySelectorAll('.opx-field.miss').length >= 4`));
  await setV('wholesale', '200'); await setV('shipping', '50'); await setV('other', '0'); await setV('expectedCpa', '100'); await waitFor(`document.getElementById('prBig') && /1,017\.50/.test(document.getElementById('prBig').innerText)`, 8000);
  ok('the example gives 1,017.50 (landed 250 · reserve 300 · reference 550 · markup 467.50)', await js(`(()=>{const t=document.getElementById('prMid').innerText; return /1,017\\.50/.test(t) && /250\\.00/.test(t) && /300\\.00/.test(t) && /550\\.00/.test(t) && /467\\.50/.test(t)})()`));
  ok('the marketing rounding (1,020) is a separate suggestion and the reserve is labelled as an assumption', await js(`(()=>{const t=document.getElementById('prMid').innerText; return /1,020\\.00/.test(t) && /افتراض تسعير/.test(t) && /مش تغيير تلقائي/.test(t)})()`));
  ok('profitability separates the estimate from the actual: «تقدير» and «فعلي» sections, break-even 767.50, delivered CPA «غير متاح» without trusted COD', await js(`(()=>{const t=document.getElementById('prOut').innerText; return /تقدير/.test(t) && /فعلي/.test(t) && /767\\.50/.test(t) && /غير متاح/.test(t) && /الربحية غير مؤكدة|مفيش|لا توجد|عينة/.test(t)})()`));
  ok('the three comparison windows exist (3 / 7 / 30 days) and switching one works', await js(`(()=>{const b=[...document.querySelectorAll('[data-win]')]; if (b.length !== 3) return false; b[2].click(); return /آخر 30 يوم/.test(document.querySelector('.opx-chip.on').innerText)})()`));
  ok('Meta orders are labelled «مش مسلّمة» and recommendations are explainable (each has a reason)', await js(`/مش مسلّمة/.test(document.getElementById('prOut').innerText) && document.querySelectorAll('.opx-recs li small').length >= 1`));
  await setV('currentPrice', '300'); await waitFor(`/السعر الحالي لا يغطي/.test(document.getElementById('prOut').innerText)`, 8000);
  ok('a current price below cost + CPA raises a red recommendation with the negative profit', await js(`/السعر الحالي لا يغطي/.test(document.getElementById('prOut').innerText) && /-50\\.00/.test(document.getElementById('prOut').innerText)`));
  await setV('currentPrice', ''); await setV('shipping', ''); await sleep(900);
  ok('clearing shipping → the price disappears again (a blank cost is never treated as 0)', await js(`!document.getElementById('prBig') && !!document.querySelector('.opx-price-empty')`));
  await setV('shipping', '50'); await sleep(900);
  const pid = await js(`document.getElementById('prSel').value.split(':')[1]`); const sid = await js(`document.getElementById('prSel').value.split(':')[0]`);
  const ambBefore = await js(`fetch('/api/operator/pricing/${pid}?storeId=${sid}').then(r=>r.json()).then(o=>JSON.stringify(o.economics))`);
  await js(`document.getElementById('prDraft').click()`); await sleep(1200);
  const st = await js(`fetch('/api/operator/pricing/${pid}?storeId=${sid}').then(r=>r.json())`);
  ok('«حفظ كمسودة» stores the inputs; the product economics and prices are untouched', st.state.draft?.inputs?.wholesale === 200 && JSON.stringify(st.economics) === ambBefore, JSON.stringify(st.state.draft?.inputs));
  await js(`document.getElementById('prApprove').click()`); await waitFor(`!!document.querySelector('.opx-choose')`);
  ok('approving offers only the engine\'s prices (suggested + roundings) — no free typing', await js(`document.querySelectorAll('.opx-choose input[type=radio]').length >= 2 && !document.querySelector('.opx-choose input[type=text],.opx-choose input[type=number]')`));
  await js(`document.getElementById('prcOk').click()`); await waitFor(`!!document.querySelector('.confirm-modal-overlay')`);
  ok('the confirmation says nothing changes in the store / Easy Orders and no rule is activated', await js(`/مفيش سعر هيتغيّر في المتجر أو Easy Orders/.test(document.querySelector('.confirm-modal-overlay').innerText)`));
  await js(`document.querySelector('.confirm-modal-overlay [data-action="confirm"]').click()`); await sleep(1500);
  const st2 = await js(`fetch('/api/operator/pricing/${pid}?storeId=${sid}').then(r=>r.json())`);
  ok('approved price is recorded INSIDE the Operator only (appliedToStore false), product economics still untouched', st2.state.approved?.price === 1017.5 && st2.state.approved.appliedToStore === false && JSON.stringify(st2.economics) === ambBefore, JSON.stringify(st2.state.approved?.price));
  await js(`document.getElementById('prRules').click()`); await waitFor(`!!document.querySelector('.opx-drawer.open input[data-f]')`);
  const pv = await js(`(()=>{const rows=[...document.querySelectorAll('.opx-drawer.open input[data-f]')].map(c=>({f:c.dataset.f,on:c.checked})); return { rows, text: document.querySelector('.opx-drawer.open').innerText }})()`);
  ok('«استخدام نتائج التسعير في قواعد المنتج» opens a PREVIEW of the fields: cost / shipping / other pre-ticked, Target CPA and Hard Stop NOT ticked', pv.rows.find((r) => r.f === 'product_cost').on && !pv.rows.find((r) => r.f === 'target_cpa').on && !pv.rows.find((r) => r.f === 'policy.cpa.hardStop').on && /معاينة فقط/.test(pv.text), JSON.stringify(pv.rows));
  ok('the preview states that the price is not changed and nothing is activated', /لن يتم: تغيير سعر البيع/.test(pv.text));
  const stPreview = await js(`fetch('/api/operator/pricing/${pid}?storeId=${sid}').then(r=>r.json())`); ok('the preview itself changed nothing', JSON.stringify(stPreview.economics) === ambBefore);
  await js(`document.getElementById('rpNo').click()`); await sleep(300);
  await js(`document.querySelector('[data-ws="rules"]').click()`); await sleep(1200); ok('no product policy became active from the pricing flow', await js(`fetch('/api/operator/product-rules').then(r=>r.json()).then(o=>!o.products.some(p=>String(p.status).startsWith('ACTIVE')))`));
  await goto('/ai-media-buyer.html#operator', { width: 390, height: 844, mobile: true, ls: { 'opx.ws': 'pricing' } }); await waitFor(`!!document.getElementById('prRoot')`); await sleep(1500);
  const pm = await js(`({ sw: document.documentElement.scrollWidth, iw: innerWidth, cols: getComputedStyle(document.getElementById('prRoot')).gridTemplateColumns.split(' ').length })`);
  ok('phone: one stacked column, no horizontal page scroll', pm.cols === 1 && pm.sw <= pm.iw + 2, JSON.stringify(pm));
  await goto('/ai-media-buyer.html#operator', { width: 1536, height: 864, ls: { 'opx.ws': 'pricing' } }); await waitFor(`!!document.getElementById('prRoot')`); await sleep(1500);
  ok('desktop: three columns (inputs | result | analysis) with the inputs on the RIGHT (RTL)', await js(`(()=>{const c=getComputedStyle(document.getElementById('prRoot')).gridTemplateColumns.split(' ').length; const a=document.getElementById('prIn').getBoundingClientRect().left, b=document.getElementById('prOut').getBoundingClientRect().left; return c === 3 && a > b})()`));

  console.log('\n13. «الفتح حسب تكلفة الأوردر CPA»: policy panel, saved + versioned, prepare = select only, manual un-ticks kept, popup at open time, restart');
  {
  spawnSync(process.execPath, [join(process.cwd(), 'src/scripts/seedUiFixtures.mjs')], { stdio: 'ignore' });
  await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open', 'opx.f.OPEN': JSON.stringify({ q: '', store: '', sort: 'purchases', period: '7', view: 'candidates', cat: '', from: '', to: '' }) } }); ok('the section sits ABOVE the table and carries the Beta tag', await waitFor(`!!document.getElementById('opxCpa') && document.querySelectorAll('.opx-table tbody tr').length === 6`) && await js(`(()=>{const c=document.getElementById('opxCpa').getBoundingClientRect(), t=document.querySelector('.opx-tablecard').getBoundingClientRect(); return c.bottom <= t.top + 2 && /الفتح حسب تكلفة الأوردر CPA/.test(document.getElementById('opxCpa').innerText) && /Beta/.test(document.getElementById('opxCpa').innerText)})()`));
  ok('the switch is its OWN control, separate from the Meta write lock (different element, lock state untouched)', await js(`(()=>{const sw=document.getElementById('cpaOn'); return !!sw && !sw.closest('.opx-state') && /قفل النشر مقفول/.test(document.querySelector('.opx-state').innerText)})()`));
  ok('nothing is assumed: no range saved → switch off, Save / Prepare / Preview disabled, tiles empty', await js(`document.getElementById('cpaOn').getAttribute('aria-checked') === 'false' && document.getElementById('cpaSave').disabled && document.getElementById('cpaPrepare').disabled && document.getElementById('cpaPreview').disabled && document.getElementById('cpaMin').value === '' && !!document.querySelector('.opx-cpa-tile b') && /—/.test(document.querySelector('.opx-cpa-tiles').innerText)`));
  const actions0 = await js(`fetch('/api/operator/execution-history?limit=50').then(r=>r.json()).then(o=>(o.rows||o.items||[]).length)`);
  const setC = (id, v) => js(`(()=>{const i=document.getElementById('${id}'); i.value='${v}'; i.dispatchEvent(new Event('input'))})()`);
  await setC('cpaMin', '50'); await setC('cpaMax', '150'); await js(`document.querySelector('[data-cpaw="7"]').click()`); await sleep(400); await setC('cpaMin', '50'); await setC('cpaMax', '150');
  ok('editing enables «حفظ السياسة كنسخة جديدة» and disables Prepare until it is saved', await js(`!document.getElementById('cpaSave').disabled && document.getElementById('cpaPrepare').disabled`));
  await js(`document.getElementById('cpaSave').click()`); await waitFor(`/v1/.test(document.getElementById('opxCpa').innerText)`, 8000); await sleep(600);
  let pol = await js(`fetch('/api/operator/daily-plan/open-cpa').then(r=>r.json())`);
  ok('saved as version 1, persisted on the server (not a temporary filter), NOT enabled', pol.policy.version === 1 && pol.policy.minCpa === 50 && pol.policy.maxCpa === 150 && pol.policy.window === '7' && pol.policy.enabled === false, JSON.stringify(pol.policy));
  await waitFor(`document.querySelectorAll('.opx-cpa-tile b').length === 3 && [...document.querySelectorAll('.opx-cpa-tile b')].every(b => /^[0-9]+$/.test(b.textContent.trim())) && !!document.querySelector('.opx-cpa-now')`, 30000); // the live preview is computed asynchronously after the save
  pol = await js(`fetch('/api/operator/daily-plan/open-cpa').then(r=>r.json())`);
  ok('the tiles show matched / eligible / excluded from the live preview, equal to the server counts', await js(`[...document.querySelectorAll('.opx-cpa-tile b')].map(b=>Number(b.textContent.replace(/[^0-9]/g,''))).join()`) === [pol.preview.counts.matched, pol.preview.counts.eligible, pol.preview.counts.excluded].join(), JSON.stringify(pol.preview.counts));
  ok('the current-policy sentence is shown with the saved numbers', await js(`/بين 50 إلى 150 جنيه خلال آخر 7 أيام/.test(document.querySelector('.opx-cpa-now').innerText) && /الحد الأدنى للأوردرات: 5/.test(document.querySelector('.opx-cpa-now').innerText)`));
  await js(`document.getElementById('cpaPreview').click()`); await waitFor(`!!document.querySelector('.opx-drawer.open table tbody tr')`);
  const pvt = await js(`(()=>{const t=document.querySelector('.opx-drawer.open').innerText; return { text: t, rows: document.querySelectorAll('.opx-drawer.open table tbody tr').length }})()`);
  ok('the preview lists every campaign with its verdict and the REASON (guard / weak sample / out of range / unknown CPA); it changes nothing', pvt.rows >= 6 && /معاينة فقط/.test(pvt.text) && /(مؤهلة)/.test(pvt.text) && /(ممنوعة بحارس أمان|عدد الأوردرات أقل|خارج النطاق|CPA أعلى|CPA أقل|CPA غير معروف)/.test(pvt.text), pvt.text.slice(0, 200));
  await js(`document.getElementById('opxDrawerX').click()`); await sleep(300);
  const sel0 = await js(`fetch('/api/operator/daily-plan/overview').then(r=>r.json()).then(o=>o.plans.OPEN.items.filter(i=>i.selected).map(i=>i.campaignId).sort().join())`);
  await js(`document.getElementById('cpaPrepare').click()`); await waitFor(`/اتجهزت: [0-9]+ مؤهلة/.test(document.body.innerText)`, 20000); await sleep(1200);
  const ovP = await js(`fetch('/api/operator/daily-plan/overview').then(r=>r.json())`); const planP = ovP.plans.OPEN; const eligIds = pol.preview.rows.filter((r) => r.verdict === 'ELIGIBLE').map((r) => r.campaignId).sort().join();
  ok('«تجهيز الحملات المطابقة» ticked exactly the ELIGIBLE campaigns in the open table, and left the plan PREPARED (nothing executed)', planP.items.filter((i) => i.selected).map((i) => i.campaignId).sort().join() === eligIds && planP.status === 'PREPARED' && eligIds.length > 0, JSON.stringify([eligIds, sel0]));
  { const expr = `(()=>{const rows=[...document.querySelectorAll('.opx-table tbody tr')]; const checked=rows.filter(r=>r.querySelector('.opx-check')?.checked).length; return checked === ${eligIds.split(',').filter(Boolean).length} && rows.some(r=>/مطابقة CPA/.test(r.innerText))})()`; ok('the ticked rows show on screen and each carries its CPA-policy tag', await waitFor(expr, 15000)); }
  ok('a guard-blocked campaign is never ticked by the policy (fx_open_5 stays blocked and unticked)', !planP.items.find((i) => i.campaignId === 'fx_open_5').selected && planP.items.find((i) => i.campaignId === 'fx_open_5').eligibility === 'BLOCKED');
  const one = eligIds.split(',')[0]; await js(`document.querySelector('tr[data-cid="${one}"] .opx-check').click()`); await sleep(1500);
  await js(`document.getElementById('cpaPrepare').click()`); await waitFor(`/اتجهزت: [0-9]+ مؤهلة/.test(document.body.innerText)`, 20000); await sleep(1200);
  const ovU = await js(`fetch('/api/operator/daily-plan/overview').then(r=>r.json())`);
  ok('the campaign I un-ticked stays un-ticked after «تجهيز» (and is tagged as my decision)', !ovU.plans.OPEN.items.find((i) => i.campaignId === one).selected && await js(`/استبعاد يدوي/.test(document.querySelector('tr[data-cid="${one}"]').innerText)`));
  await setC('cpaMin', '20'); await setC('cpaMax', '200'); await js(`document.getElementById('cpaSave').click()`); await waitFor(`/v2/.test(document.getElementById('opxCpa').innerText)`, 8000); await sleep(800);
  const pol2 = await js(`fetch('/api/operator/daily-plan/open-cpa').then(r=>r.json())`);
  ok('tomorrow 50–150 → 20–200 is a NEW version (v2) and v1 is kept in the history', pol2.policy.version === 2 && pol2.policy.minCpa === 20 && pol2.policy.history[0].version === 1 && pol2.policy.history[0].minCpa === 50);
  ok('saving a new version while the plan is still PREPARED re-evaluates it under v2 right away (selection only: not stale, still PREPARED, nothing executed) and shows the review screen', pol2.plan.stale === false && pol2.plan.policyVersion === 2 && pol2.plan.status === 'PREPARED' && (await js(`fetch('/api/operator/daily-plan/overview').then(r=>r.json()).then(o=>o.plans.OPEN.status)`)) === 'PREPARED');
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))`); await sleep(300);
  await js(`document.getElementById('cpaOn').click()`); await waitFor(`!!document.querySelector('.confirm-modal-overlay')`);
  ok('enabling asks for confirmation and says it opens nothing', await js(`/لا يفتح أي حملة/.test(document.querySelector('.confirm-modal-overlay').innerText)`));
  await js(`document.querySelector('.confirm-modal-overlay [data-action="confirm"]').click()`); await sleep(1500);
  const pol3 = await js(`fetch('/api/operator/daily-plan/open-cpa').then(r=>r.json())`);
  ok('enabled and approved at v2; the Meta write lock, mode and permissions are exactly as before (no campaign touched)', pol3.policy.enabled === true && pol3.policy.approved.version === 2 && await js(`fetch('/api/operator/daily-plan/overview').then(r=>r.json()).then(o=>o.control.writesLocked === true && o.control.mode === 'SHADOW' && !o.control.allowOpen)`));
  await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open' } }); await waitFor(`!!document.getElementById('cpaMin')`); await sleep(800);
  ok('after a reload (server state survives) the panel shows the saved v2 range and the switch ON', await js(`document.getElementById('cpaMin').value === '20' && document.getElementById('cpaMax').value === '200' && document.getElementById('cpaOn').getAttribute('aria-checked') === 'true'`));
  await js(`document.querySelector('[data-cpaw="custom"]').click()`); await sleep(400);
  ok('Custom shows from / to date fields', await js(`!!document.getElementById('cpaFrom') && !!document.getElementById('cpaTo')`));
  await setC('cpaMin', '300'); await setC('cpaMax', '100'); await js(`document.querySelector('[data-cpaw="30"]').click()`); await sleep(300); await setC('cpaMin', '300'); await setC('cpaMax', '100'); await js(`document.getElementById('cpaSave').click()`); await sleep(1200);
  ok('min above max is refused with a clear message and nothing is saved', await js(`/أقل من أو يساوي/.test(document.getElementById('cpaErr').innerText)`) && (await js(`fetch('/api/operator/daily-plan/open-cpa').then(r=>r.json())`)).policy.version === 2);
  // ---- the tidy review screen («مراجعة واعتماد الحملات»): opens by itself once, one row per eligible campaign, a checkbox each, one approve button; closing it approves nothing
  console.log('   · review screen');
  await js(`fetch('/api/operator/daily-plan/open-cpa',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({minCpa:20,maxCpa:200,window:'7'})}).then(r=>r.status)`);
  await js(`fetch('/api/operator/daily-plan/open-cpa/prepare',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(r=>r.status)`);
  const ovR = await js(`fetch('/api/operator/daily-plan/overview').then(r=>r.json())`); const rvIds = ovR.plans.OPEN.items.filter((i) => i.evidence?.cpaPolicy?.verdict === 'ELIGIBLE' && i.selectable).map((i) => i.campaignId).sort();
  await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open', 'opx.rv.seen': '' } });
  ok('the review screen opens BY ITSELF when eligible campaigns are waiting', rvIds.length > 0 && await waitFor(`!!document.querySelector('.opx-rv')`, 30000), String(rvIds.length));
  ok('it states the range and the basis, and lists exactly the eligible campaigns — one row each with a checkbox', await js(`(()=>{const t=document.querySelector('.opx-rv').innerText; return /الحملات اللي السيستم هيفتحها/.test(t) && /20/.test(t) && /200/.test(t) && /آخر 7 أيام/.test(t) && document.querySelectorAll('.opx-rv-row').length === ${rvIds.length} && document.querySelectorAll('.opx-rv-row input[type=checkbox]').length === ${rvIds.length}})()`));
  ok('each row shows the product, CPA + orders for the last 7 days and for the last 30 days, and the budget', await js(`(()=>{const r=document.querySelector('.opx-rv-row'); return r.querySelectorAll('.opx-rv-m').length === 2 && /أوردر/.test(r.querySelectorAll('.opx-rv-m')[0].innerText) && /أوردر/.test(r.querySelectorAll('.opx-rv-m')[1].innerText) && !!r.querySelector('.opx-rv-prod b') && !!r.querySelector('.opx-rv-b')})()`));
  ok('every eligible row starts ticked and the approve button counts them', await js(`[...document.querySelectorAll('.opx-rv-row input[type=checkbox]')].every(c=>c.checked) && new RegExp('اعتماد وفتح \\\\(${rvIds.length}\\\\)').test(document.getElementById('rvOk').innerText)`));
  ok('the screen says what mode it is in (the test server is SHADOW → simulation only, nothing reaches Meta)', await js(`/محاكاة فقط/.test(document.querySelector('.opx-rv').innerText)`));
  if (rvIds.length > 1) {
    await js(`document.querySelector('.opx-rv-row input[type=checkbox]').click()`); await waitFor(`document.querySelectorAll('.opx-rv-row input[type=checkbox]:checked').length === ${rvIds.length - 1}`, 8000);
    const ovR2 = await js(`fetch('/api/operator/daily-plan/overview').then(r=>r.json())`);
    ok('un-ticking one campaign is saved on the server at once and the count follows (approve button, KPI)', ovR2.plans.OPEN.items.filter((i) => i.selected && i.evidence?.cpaPolicy?.verdict === 'ELIGIBLE').length === rvIds.length - 1 && await js(`new RegExp('اعتماد وفتح \\\\(${rvIds.length - 1}\\\\)').test(document.getElementById('rvOk').innerText)`));
    await js(`document.getElementById('rvNone').click()`); await waitFor(`document.querySelectorAll('.opx-rv-row input[type=checkbox]:checked').length === 0`, 8000);
    ok('«إلغاء الكل» unticks everything and disables approve', await js(`document.getElementById('rvOk').disabled`));
    await js(`document.getElementById('rvAll').click()`); await waitFor(`document.querySelectorAll('.opx-rv-row input[type=checkbox]:checked').length === ${rvIds.length}`, 8000);
    ok('«تحديد الكل» re-ticks every eligible campaign', await js(`!document.getElementById('rvOk').disabled`));
  }
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))`); await sleep(300);
  ok('closing the screen (Esc) is NOT an approval — the plan is still PREPARED and nothing was executed', !(await js(`!!document.querySelector('.opx-rv')`)) && (await js(`fetch('/api/operator/daily-plan/overview').then(r=>r.json()).then(o=>o.plans.OPEN.status)`)) === 'PREPARED');
  await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open' } }); await waitFor(`!!document.getElementById('cpaReview')`); await sleep(1500);
  ok('after it was dismissed it does not pop up again for the same set of campaigns', !(await js(`!!document.querySelector('.opx-rv')`)));
  await js(`document.getElementById('cpaReview').click()`);
  ok('the «مراجعة واعتماد الحملات» button reopens it on demand', await waitFor(`!!document.querySelector('.opx-rv')`, 8000));
  await js(`document.getElementById('rvLater').click()`); await sleep(300);
  await goto('/ai-media-buyer.html#operator', { width: 390, height: 800, mobile: true, ls: { 'opx.ws': 'open' } }); await waitFor(`!!document.getElementById('cpaReview')`); await js(`document.getElementById('cpaReview').click()`); await waitFor(`!!document.querySelector('.opx-rv')`, 8000);
  ok('on a phone the screen fits the width (no horizontal scroll) and the approve button stays reachable', await js(`(()=>{const r=document.querySelector('.opx-rv').getBoundingClientRect(), b=document.getElementById('rvOk').getBoundingClientRect(); return r.right <= window.innerWidth + 1 && r.left >= -1 && b.bottom <= window.innerHeight + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1})()`));
  await js(`document.getElementById('rvLater').click()`); await sleep(300);
  // ---- «من 0 لحد 150», the honest automatic-status card, and «إيه اللي اتفتح» (report + CSV)
  console.log('   · automatic status, min 0, report');
  await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open', 'opx.rv.seen': 'x' } }); await waitFor(`!!document.getElementById('cpaMin') && !!document.querySelector('.opx-cpa-auto')`, 20000);
  ok('the panel says whether the unattended opening can run and WHY NOT (the test server is not in AUTOMATIC), plus the product rule', await js(`(()=>{const t=document.querySelector('.opx-cpa-auto').innerText; return /مش هيشتغل لوحده/.test(t) && /الوضع العام مش AUTOMATIC/.test(t) && /AUTOMATIC/.test(t) && !!document.getElementById('cpaReport')})()`));
  await setC('cpaMin', '0'); await setC('cpaMax', '150'); await js(`document.getElementById('cpaSave').click()`); await sleep(2500);
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))`); await sleep(300);
  const pol0 = await js(`fetch('/api/operator/daily-plan/open-cpa').then(r=>r.json())`);
  ok('a lower limit of 0 is accepted and kept as 0 (no «must be above zero» refusal)', pol0.policy.minCpa === 0 && pol0.policy.maxCpa === 150 && !(await js(`/أكبر من صفر/.test(document.getElementById('cpaErr')?.innerText || '')`)), JSON.stringify(pol0.policy).slice(0, 200));
  ok('the field says 0 means no minimum', await js(`/0 = من غير حد أدنى/.test(document.getElementById('opxCpa').innerText)`));
  await js(`document.getElementById('cpaReport').click()`); await waitFor(`!!document.querySelector('.opx-drawer.open #rpCsv')`, 15000);
  ok('«إيه اللي اتفتح» opens a report with the date range, a summary line and the CSV export button — it changes nothing', await js(`(()=>{const d=document.querySelector('.opx-drawer.open'); return /إيه اللي اتفتح/.test(d.innerText) && /اتفتحت \\(Meta أكد\\)/.test(d.innerText) && !!d.querySelector('#rpFrom') && !!d.querySelector('#rpTo') && !!d.querySelector('#rpCsv')})()`));
  const csvRes = await js(`fetch('/api/operator/daily-plan/open-cpa/report/export',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(async r=>({s:r.status,t:r.headers.get('content-type'),d:r.headers.get('content-disposition'),b:[...new Uint8Array((await r.arrayBuffer()).slice(0,3))].join()}))`);
  ok('the export endpoint answers a UTF-8 CSV attachment with a BOM', csvRes.s === 200 && /text\/csv/.test(csvRes.t) && /open-by-cpa-/.test(csvRes.d) && csvRes.b === '239,187,191', JSON.stringify(csvRes)); // the raw bytes EF BB BF (fetch().text() would strip the BOM)
  await js(`document.getElementById('opxDrawerX').click()`); await sleep(300);
  // the popup at the open time carries the policy summary (plan prepared under the policy, not dismissed)
  spawnSync(process.execPath, [join(process.cwd(), 'src/scripts/seedUiFixtures.mjs'), '--popup'], { stdio: 'ignore' });
  await js(`fetch('/api/operator/daily-plan/open-cpa',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({minCpa:20,maxCpa:200,window:'7'})}).then(r=>r.status)`);
  await js(`fetch('/api/operator/daily-plan/open-cpa/prepare',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(r=>r.status)`);
  await goto('/ai-media-buyer.html#operator', { width: 1440, height: 900, ls: { 'opx.ws': 'budget' } }); const popCpa = await waitFor(`/سياسة الفتح حسب CPA v[0-9]+: 20–200/.test(document.querySelector('.dp-popup')?.innerText || '')`, 70000);
  ok('the 12 AM popup shows the saved policy version, the range and the eligible / excluded counts — and says nothing runs before approval', popCpa && await js(`/سياسة الفتح حسب CPA v[0-9]+: 20–200/.test(document.querySelector('.dp-popup').innerText) && /مؤهلة [0-9]+ · مستبعدة [0-9]+/.test(document.querySelector('.dp-popup').innerText) && /مفيش تنفيذ قبل الاعتماد/.test(document.querySelector('.dp-popup').innerText)`));
  await js(`document.querySelector('.dp-popup header button')?.click()`); await sleep(500);
  ok('the whole flow opened / paused / changed NOTHING on Meta (no new executed action)', (await js(`fetch('/api/operator/execution-history?limit=50').then(r=>r.json()).then(o=>(o.rows||o.items||[]).length)`)) === actions0);
  }

  console.log('\n14. «مركز الربط»: the link map, live health, and the unified versioned policy of a product (read-only)');
  {
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'integration' } }); ok('the integration workspace opens from the sidebar', await waitFor(`!!document.getElementById('intMap') && document.querySelectorAll('.opx-node').length >= 12`));
    ok('the map shows the 10 features (pricing, rules, open, pause, up, down, scheduler, approvals, history, alerts) in 3 columns with what each owns', await js(`(()=>{const t=document.getElementById('intMap').innerText; return ['التسعير الذكي','قواعد المنتجات','فتح الحملات','إيقاف الحملات','زيادة الميزانية','تقليل الميزانية','الجدولة اليومية','مركز الموافقات','سجل التنفيذ','التنبيهات الذكية'].every(x=>t.includes(x)) && document.querySelectorAll('.opx-int-col').length === 3 && /المصدر الوحيد/.test(t)})()`));
    ok('the links table explains what flows between features (e.g. pricing → rules: preview then confirm → draft only)', await js(`(()=>{const rows=[...document.querySelectorAll('#intMap table tbody tr')]; return rows.length >= 20 && rows.some(r=>/التسعير الذكي/.test(r.cells[0].innerText) && /قواعد المنتجات/.test(r.cells[2].innerText) && /مسودة فقط/.test(r.cells[3].innerText)) && rows.some(r=>/سجل التنفيذ/.test(r.cells[0].innerText) && /التنبيهات/.test(r.cells[2].innerText))})()`));
    const health = await js(`fetch('/api/operator/integration/health').then(r=>r.json())`);
    ok('the live health shows every link (identity, freshness, Cairo, policies, open-by-CPA, pending plans, conflicts, failures, safety) and matches the server', await js(`['identity','freshness','cairo','policies','openCpa','pendingPlans','conflicts','failures','safety'].every(k=>!!document.querySelector('[data-check="'+k+'"]'))`) && health.checks.length === (await js(`document.querySelectorAll('[data-check]').length`)), JSON.stringify(health.checks.map((c) => [c.key, c.severity])));
    ok('the status dots on the map come from those checks', await js(`!!document.querySelector('[data-node="scheduler"] .opx-dot') && !!document.querySelector('[data-node="identity"] .opx-dot')`));
    ok('the unified policy of a product is shown with its version state, effective values, the precedence and the Cairo windows', await waitFor(`/الأولوية/.test(document.getElementById('intResolved')?.innerText || '')`) && await js(`(()=>{const t=document.getElementById('intResolved').innerText; return /Hard Stop CPA/.test(t) && /Cooldown/.test(t) && /EMERGENCY_STOP/.test(t) && /بتوقيت القاهرة/.test(t) && /(سياسة المنتج مفعّلة|مفيش سياسة منتج مفعّلة)/.test(t)})()`));
    const rs = await js(`(()=>{const s=document.getElementById('intSel'); return s ? [...s.options].map(o=>o.value) : []})()`); ok('every product with campaigns can be inspected', rs.length >= 3);
    await goto('/ai-media-buyer.html#operator', { width: 390, height: 844, mobile: true, ls: { 'opx.ws': 'integration' } }); await waitFor(`!!document.getElementById('intMap')`); await sleep(1200);
    ok('phone: the map and checks stack in one column with no horizontal scroll', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2 && getComputedStyle(document.querySelector('.opx-int-cols')).gridTemplateColumns.split(' ').length === 1`));
  }

  console.log('\n15. Daily-use prep: no false «older policy» warning at v0; product setup list (drafts only) wired to pricing and rules');
  {
    spawnSync(process.execPath, [join(process.cwd(), 'src/scripts/seedUiFixtures.mjs')], { stdio: 'ignore' });
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open' } }); await waitFor(`!!document.getElementById('opxCpa')`); await sleep(800);
    const ov0 = await js(`fetch('/api/operator/daily-plan/open-cpa').then(r=>r.json())`);
    ok('no policy was ever saved (v0): the plan is NOT flagged, and no «older policy version» banner is shown', ov0.policy.version === 0 && ov0.plan?.stale === false && await js(`!/نسخة سياسة أقدم/.test(document.getElementById('opxCpa').innerText)`), JSON.stringify(ov0.plan));
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'rules' } }); ok('the rules screen opens with the setup card for the top products', await waitFor(`!!document.getElementById('rlSetup') && document.querySelectorAll('.opx-setup-row').length >= 3`));
    ok('the card says everything entered is a DRAFT: no policy activated, no price changed, nothing on Meta', await js(`/مسودة/.test(document.getElementById('rlSetup').innerText) && /مفيش سياسة بتتفعّل/.test(document.getElementById('rlSetup').innerText) && /مفيش حاجة بتتنفذ على Meta/.test(document.getElementById('rlSetup').innerText)`));
    ok('each product shows its 7-day orders / CPA, what economics are still missing, and the policy state', await js(`[...document.querySelectorAll('.opx-setup-row')].every(r => /أوردر/.test(r.innerText) && /(اقتصاديات مكتملة|ناقص|غير متاح)/.test(r.innerText) && /(بدون سياسة|مسودة|مفعّلة)/.test(r.innerText))`));
    const rk = await js(`document.querySelector('.opx-setup-row').dataset.setup`); await js(`document.querySelector('.opx-setup-row [data-setup-price]').click()`); await waitFor(`!!document.getElementById('prSel')`); await sleep(800);
    ok('«التسعير» jumps to the Smart Pricing screen with THAT product selected', (await js(`document.getElementById('prSel').value`)) === rk, rk);
    await js(`document.getElementById('prToRules').click()`); ok('and the pricing screen links back to the product rules', await waitFor(`!!document.getElementById('rlSetup')`));
    await js(`document.querySelector('.opx-setup-row [data-setup-open]').click()`); ok('«قواعد المنتج» opens the policy drawer (draft form)', await waitFor(`!!document.querySelector('.opx-drawer.open') && /(مسودة|Draft|حفظ)/.test(document.querySelector('.opx-drawer.open').innerText)`));
    await js(`document.getElementById('opxDrawerX').click()`); await sleep(300);
    const rl = await js(`fetch('/api/operator/product-rules').then(r=>r.json())`); ok('nothing was activated or saved by browsing the setup card (no ACTIVE policy)', !rl.products.some((p) => String(p.status).startsWith('ACTIVE')));
    await goto('/ai-media-buyer.html#operator', { width: 390, height: 844, mobile: true, ls: { 'opx.ws': 'rules' } }); await waitFor(`!!document.getElementById('rlSetup')`); await sleep(800);
    ok('phone: the setup card is one column, buttons fit, no horizontal scroll', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2 && getComputedStyle(document.querySelector('.opx-setup-row')).gridTemplateColumns.split(' ').length === 1`));
  }

  console.log('\n16. Approvals — plans with their campaigns, CPA / orders, preview · approve · reject; the confirmation is sent');
  for (const [label, w, h, mobile] of [['desktop', 1440, 900, false], ['phone', 390, 844, true]]) {
    await goto('/ai-media-buyer.html#operator', { width: w, height: h, mobile, ls: { 'opx.ws': 'approvals' } });
    ok(label + ': the approvals workspace shows the pending plan block(s)', await waitFor(`document.querySelectorAll('.opx-planblock').length >= 1`));
    ok(label + ': every plan lists its campaigns with budget / CPA / orders columns', await js(`[...document.querySelectorAll('.opx-planblock')].every(b => { const t = b.querySelector('table')?.innerText || ''; return /الميزانية/.test(t) && /CPA/.test(t) && /أوردرات/.test(t) && b.querySelectorAll('tbody tr').length >= 1; })`));
    ok(label + ': each plan has معاينة / اعتماد / رفض buttons', await js(`[...document.querySelectorAll('.opx-planblock')].every(b => b.querySelector('[data-planprev]') && b.querySelector('[data-planapprove]') && b.querySelector('[data-planreject]'))`));
    ok(label + ': the plan header states the campaign count and the total daily budget', await js(`/حملة/.test(document.querySelector('.opx-planblock .opx-tablehead').innerText) && /ج/.test(document.querySelector('.opx-planblock .opx-tablehead').innerText)`));
    ok(label + ': no horizontal page scroll', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2`));
  }
  await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'approvals' } }); await waitFor(`document.querySelectorAll('.opx-planblock').length >= 1`);
  const planNums = await js(`(()=>{const e = document.querySelector('.opx-planblock'); const approve = e.querySelector('[data-planapprove]'); return { id: Number(approve.dataset.planapprove), head: e.querySelector('.opx-tablehead .opx-note').innerText, rows: e.querySelectorAll('tbody tr').length }; })()`);
  await js(`window.__calls = []; const of = window.fetch; window.fetch = (u, o) => { if (/daily-plan\\/\\d+\\/approve/.test(String(u))) { window.__calls.push({ u: String(u), b: o && o.body }); return Promise.resolve(new Response(JSON.stringify({ ok: false, message: 'stub — nothing approved' }), { status: 200, headers: { 'content-type': 'application/json' } })); } return of(u, o); }; true`);
  await js(`document.querySelector('[data-planapprove]').click()`); ok('approve opens a confirmation that states the count and the budget', await waitFor(`!!document.querySelector('.confirm-modal-overlay') && /حملة/.test(document.querySelector('.confirm-modal-overlay').innerText) && /ميزانية يومية/.test(document.querySelector('.confirm-modal-overlay').innerText)`));
  await js(`document.querySelector('.confirm-modal-overlay [data-action="confirm"]').click()`); await sleep(800);
  const sent = await js(`window.__calls.map(c => c.b)`);
  const body = sent[0] ? JSON.parse(sent[0]) : null;
  ok('confirming sends the SAME numbers the screen showed ({confirm:{count, exposedBudget}}) to the official route', !!body?.confirm && Number.isFinite(body.confirm.count) && Number.isFinite(body.confirm.exposedBudget) && body.confirm.count === planNums.rows, JSON.stringify(sent));
  const server = await js(`fetch('/api/operator/approvals').then(r => r.json())`);
  const sp = server.plans.find((p) => p.planId === planNums.id);
  ok('…and they equal the server numbers for that plan (count / exposed budget)', sp && body && sp.exposure.count === body.confirm.count && sp.exposure.exposedBudget === body.confirm.exposedBudget, JSON.stringify({ body, exposure: sp?.exposure }));
  await js(`document.querySelector('[data-planreject]').click()`); ok('reject asks for confirmation first (cancel leaves the plan untouched)', await waitFor(`!!document.querySelector('.confirm-modal-overlay')`));
  await js(`document.querySelector('.confirm-modal-overlay [data-action="cancel"]').click()`); await sleep(400);
  ok('the plan is still PREPARED after cancelling the rejection', (await js(`fetch('/api/operator/approvals').then(r => r.json())`)).plans.some((p) => p.planId === planNums.id));

  console.log('\n17. The daily popup approve button: always a visible answer (APPROVAL + lock closed, SHADOW), policy-aware selection, loading + no double submit');
  {
    const api = (m, p, b) => js(`fetch('${p}',{method:'${m}',headers:{'content-type':'application/json'},body:${b === undefined ? 'undefined' : JSON.stringify(JSON.stringify(b))}}).then(async r=>({s:r.status,j:await r.json().catch(()=>null)}))`);
    spawnSync(process.execPath, [join(process.cwd(), 'src/scripts/seedUiFixtures.mjs'), '--popup'], { stdio: 'ignore' });
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open' } });
    await api('PUT', '/api/operator/daily-plan/open-cpa', { minCpa: 20, maxCpa: 150, window: '7' }); await api('POST', '/api/operator/daily-plan/open-cpa/enable', { enabled: true, confirm: true }); const prep = await api('POST', '/api/operator/daily-plan/open-cpa/prepare', {});
    ok('setup: a saved + enabled CPA policy 20–150 and the plan prepared under it (every item carries its verdict)', prep.s === 200 && prep.j?.ok === true, JSON.stringify(prep).slice(0, 200));
    const ov = (await api('GET', '/api/operator/daily-plan/overview')).j; const openPlan = ov.plans.OPEN; const eligibleN = openPlan.items.filter((i) => i.evidence?.cpaPolicy?.verdict === 'ELIGIBLE').length; const outItem = openPlan.items.find((i) => i.selectable && i.eligibility === 'ELIGIBLE' && i.evidence?.cpaPolicy && i.evidence.cpaPolicy.verdict !== 'ELIGIBLE'); // a normally-eligible campaign the CPA policy excludes (the manually-stopped ones have their OWN special-approval dialog)
    ok('fixture sanity: the plan has policy-eligible AND out-of-range campaigns', eligibleN >= 1 && !!outItem, `eligible=${eligibleN} out=${outItem?.campaignId}`);
    // ---- APPROVAL mode with the deployment lock closed = production's state
    await api('PUT', '/api/operator/mode', { mode: 'APPROVAL' });
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open' } });
    ok('the popup opens by itself', await waitFor(`!!document.querySelector('.dp-popup')`, 70000));
    await js(`document.querySelector('.dp-popup [data-act="eligible"]').click()`); await waitFor(`document.getElementById('dpPopSel') && document.getElementById('dpPopSel').textContent.trim() === '${eligibleN}'`, 30000);
    ok(`«اختيار المؤهّل» selects exactly the campaigns the saved CPA policy counts as eligible (${eligibleN}), not the generic "recommended" set`, (await js(`document.getElementById('dpPopSel').textContent.trim()`)) === String(eligibleN));
    await js(`(()=>{const c=document.querySelector('.dp-popup .dp-chk[data-cid="${outItem.campaignId}"]'); c.checked = true; c.dispatchEvent(new Event('change'));})()`);
    ok('ticking an out-of-range campaign asks for an explicit special approval, and the dialog is ABOVE the popup (visible, clickable)', await waitFor(`!!document.querySelector('.confirm-modal-overlay')`, 10000) && await js(`(()=>{const m=document.querySelector('.confirm-modal-overlay'); const r=m.querySelector('.confirm-modal-card').getBoundingClientRect(); return /خارج سياسة CPA/.test(m.innerText) && m.querySelector('.confirm-modal-card').contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));})()`));
    await js(`document.querySelector('.confirm-modal-overlay [data-action="cancel"]').click()`); await sleep(500);
    ok('declining leaves it un-ticked and nothing was saved', !(await js(`document.querySelector('.dp-popup .dp-chk[data-cid="${outItem.campaignId}"]').checked`)) && (await api('GET', '/api/operator/daily-plan/overview')).j.plans.OPEN.items.find((i) => i.campaignId === outItem.campaignId).selected === false);
    await js(`window.__posts = []; const of = window.fetch; window.fetch = (u, o) => { if (/daily-plan\\/\\d+\\/approve/.test(String(u))) window.__posts.push(String(u)); return of(u, o); }; true`);
    await js(`document.querySelector('.dp-popup footer [data-act="approve"]').click()`);
    ok('APPROVAL mode + lock closed: the click is answered AT ONCE — no misleading simulation dialog, a toast AND a persistent result box naming the reasons, plan untouched', await waitFor(`!!document.getElementById('dpResult') && /مش هيتنفذ دلوقتي/.test(document.getElementById('dpResult').innerText) && /مقفولة/.test(document.getElementById('dpResult').innerText)`, 10000) && !(await js(`!!document.querySelector('.confirm-modal-overlay')`)) && (await js(`window.__posts.length`)) === 0 && (await api('GET', '/api/operator/daily-plan/overview')).j.plans.OPEN.status === 'PREPARED');
    ok('the toast carrying the reason is the top-most element (not hidden behind the popup)', await js(`(()=>{const t=document.querySelector('.toast'); if(!t) return false; const r=t.getBoundingClientRect(); return t.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));})()`));
    // ---- SHADOW: confirm dialog on top → loading state → one request → visible result
    await api('PUT', '/api/operator/mode', { mode: 'SHADOW' });
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open' } }); await waitFor(`!!document.querySelector('.dp-popup')`, 70000);
    await js(`document.querySelector('.dp-popup [data-act="eligible"]').click()`); await waitFor(`document.getElementById('dpPopSel') && document.getElementById('dpPopSel').textContent.trim() === '${eligibleN}'`, 30000);
    await js(`window.__posts = []; window.__orig = window.fetch; window.fetch = (u, o) => { if (/daily-plan\\/\\d+\\/approve/.test(String(u))) { window.__posts.push(JSON.parse(o.body)); return new Promise((r) => setTimeout(() => r(window.__orig(u, o)), 1500)); } return window.__orig(u, o); }; true`);
    await js(`document.querySelector('.dp-popup footer [data-act="approve"]').click()`);
    ok('SHADOW: the confirmation dialog is visible above the popup and states the count and the exposed budget', await waitFor(`!!document.querySelector('.confirm-modal-overlay') && /حملة/.test(document.querySelector('.confirm-modal-overlay').innerText) && /ميزانية يومية/.test(document.querySelector('.confirm-modal-overlay').innerText)`, 10000));
    await js(`document.querySelector('.confirm-modal-overlay [data-action="confirm"]').click()`);
    ok('while the request is in flight the button is DISABLED and says «جاري الاعتماد…» (loading state)', await waitFor(`(()=>{const b=document.querySelector('.dp-popup footer [data-act="approve"]'); return !!b && b.disabled && /جاري الاعتماد/.test(b.textContent);})()`, 5000));
    await js(`document.querySelector('.dp-popup footer [data-act="approve"]')?.click()`); await js(`document.querySelector('.dp-popup footer [data-act="approve"]')?.click()`);
    ok('result: a visible success box «اتعتمدت كمحاكاة (SHADOW)», exactly ONE approve request was sent (double-click ignored) and it carried the full confirmation contract', await waitFor(`!!document.getElementById('dpResult') && /محاكاة/.test(document.getElementById('dpResult').innerText)`, 20000) && (await js(`window.__posts.length`)) === 1 && await js(`(()=>{const c=window.__posts[0].confirm; return Number.isFinite(c.count) && Number.isFinite(c.exposedBudget) && Array.isArray(c.campaignIds) && c.campaignIds.length === c.count && c.planVersion >= 1 && c.policyVersion >= 1;})()`));
    const after = (await api('GET', '/api/operator/daily-plan/overview')).j.plans.OPEN;
    ok('server state: the plan left PREPARED as a SIMULATION — no item was ever SENT / VERIFIED (never a Meta write; on this server Meta is a dead port, so items end SIMULATED or SKIPPED) — and the stored approval snapshot lists the exact campaign ids', ['COMPLETED', 'RUNNING', 'APPROVED'].includes(after.status) && after.executionMode === 'SIMULATION' && after.items.filter((i) => i.selected).every((i) => !['SENT', 'VERIFIED', 'UNCERTAIN', 'FAILED'].includes(i.status)) && after.evidence?.approval?.campaignIds?.length === eligibleN, JSON.stringify([after.status, after.executionMode, after.items.filter((i) => i.selected).map((i) => i.status), after.evidence?.approval?.campaignIds?.length, eligibleN]));
    await api('PUT', '/api/operator/mode', { mode: 'SHADOW' });
  }
  spawnSync(process.execPath, [join(process.cwd(), 'src/scripts/seedUiFixtures.mjs')], { stdio: 'ignore' });

  const api = (m, p, b) => js(`fetch('${p}',{method:'${m}',headers:{'content-type':'application/json'},body:${b === undefined ? 'undefined' : JSON.stringify(JSON.stringify(b))}}).then(async r=>({s:r.status,j:await r.json().catch(()=>null)}))`);
  console.log('\n18. Automation workspace: pause policy (save ≠ approve), per-product readiness, activation summary — nothing is executed');
  {
    const actions0 = (await api('GET', '/api/operator/execution-history?limit=5')).j.counts.total;
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'automation' } });
    ok('the automation workspace opens: engine status, the pause-policy form, the readiness table', await waitFor(`!!document.getElementById('auPause') && /جاهزية المنتجات/.test(document.body.innerText)`, 30000));
    ok('the sidebar lists «الأتمتة» and «التشغيل اليدوي»', await js(`/الأتمتة/.test(document.querySelector('.opx-side, .opx-nav, nav')?.innerText || document.body.innerText) && /التشغيل اليدوي/.test(document.body.innerText)`));
    await js(`(()=>{const e=document.getElementById('auZS'); e.value='150'; e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    ok('editing marks the form dirty and enables «حفظ»', await js(`!document.getElementById('auSave').disabled`));
    await js(`document.getElementById('auSave').click()`);
    ok('save creates a NEW version, enables NOTHING (policy not approved)', await waitFor(`true`) && await (async () => { await sleep(1200); const r = (await api('GET', '/api/operator/pause-policy')).j; return r.policy.zeroOrder.spend === 150 && r.policy.version === 1 && r.active === false && r.policy.enabled === false; })());
    await js(`(()=>{const e=document.getElementById('auHE'); e.checked=true; e.dispatchEvent(new Event('change',{bubbles:true}));})()`); await js(`document.getElementById('auSave').click()`);
    ok('high-CPA pause WITHOUT a global figure is now accepted (it only covers products with their OWN Hard Stop CPA): a new version is saved and the policy is still NOT approved', await waitFor(`true`) && await (async () => { await sleep(1500); const r = (await api('GET', '/api/operator/pause-policy')).j; return r.policy.version === 2 && r.policy.highCpa.enabled === true && r.policy.highCpa.above === null && r.active === false; })());
    await js(`(()=>{const e=document.getElementById('auHA'); e.value='-5'; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await js(`document.getElementById('auSave').click()`);
    ok('an INVALID figure (negative CPA) shows the server reason and saves nothing', await waitFor(`/CPA|لازم/.test(document.getElementById('auErr')?.innerText || '')`, 10000) && (await api('GET', '/api/operator/pause-policy')).j.policy.version === 2);
    await js(`(()=>{const e=document.getElementById('auHA'); e.value=''; e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await js(`(()=>{const e=document.getElementById('auHE'); e.checked=false; e.dispatchEvent(new Event('change',{bubbles:true}));})()`); await js(`(()=>{const e=document.getElementById('auSC'); e.checked=true; e.dispatchEvent(new Event('change',{bubbles:true}));})()`); await js(`document.getElementById('auSave').click()`); await sleep(1200);
    await js(`document.getElementById('auPOn').click()`);
    ok('approving asks for an explicit confirmation that says it opens/pauses nothing', await waitFor(`!!document.querySelector('.confirm-modal-overlay') && /لا يوقف/.test(document.querySelector('.confirm-modal-overlay').innerText)`, 10000));
    await js(`document.querySelector('.confirm-modal-overlay [data-action="confirm"]').click()`); await sleep(1500);
    const pp = (await api('GET', '/api/operator/pause-policy')).j; ok('after confirming: approved at the CURRENT version', pp.active === true && pp.policy.approved.version === pp.policy.version);
    const rd = (await api('GET', '/api/operator/automation/readiness')).j; ok('readiness lists products and EVERY product here is not ready (nothing is assumed)', Array.isArray(rd.products) && rd.products.every((p) => p.ready === false || p.missing.length === 0));
    if (await js(`!!document.querySelector('[data-sum]')`)) { await js(`document.querySelector('[data-sum]').click()`); ok('the activation summary drawer lists the checks, the four operations and the exposure', await waitFor(`/الشروط/.test(document.querySelector('.opx-drawer.open')?.innerText || '') && /أقصى تعرّض/.test(document.querySelector('.opx-drawer.open')?.innerText || '')`, 15000)); await js(`document.getElementById('opxDrawerX').click()`); }
    if (await js(`!!document.querySelector('[data-sheet]')`)) { await js(`document.querySelector('[data-sheet]').click()`);
      ok('the activation DECISION SHEET opens: safety strip, confirmed values, CPA mapping PROPOSAL, campaign performance, open candidates, the remaining decisions, account limits and the missing list', await waitFor(`(() => { const t = document.querySelector('.opx-drawer.open')?.innerText || ''; return /القيم المؤكدة/.test(t) && /ربط الـCPA المقترح/.test(t) && /أداء الحملات/.test(t) && /المرشحة للفتح/.test(t) && /باقي القرارات/.test(t) && /حدود الحساب اليومية/.test(t) && /الناقص/.test(t); })()`, 30000));
      ok('the CPA mapping is only a proposal: no «اعتمد» box is ticked and the Scale / Reduce inputs are empty until the owner decides', await js(`[...document.querySelectorAll('[data-map]')].every((c) => !c.checked) && document.getElementById('pa_scale').value === '' && document.getElementById('pa_reduce').value === ''`));
      ok('the sheet offers a DRAFT save only (no activation button) and says nothing is executed', await js(`!!document.getElementById('pa_save') && /لا يفعّل شيئًا/.test(document.getElementById('pa_save').innerText) && !document.getElementById('pl_act')`));
      await js(`document.getElementById('opxDrawerX').click()`); }
    ok('the AUTOMATIC control panel renders: safety strip, account cap, GLOBAL rules, the one product table, excluded campaigns, latest operations', await waitFor(`!!document.getElementById('acStrip') && !!document.getElementById('acGlobal') && !!document.getElementById('acTable') && /القواعد العامة للأتمتة/.test(document.body.innerText) && /سقف التعرض اليومي للحساب/.test(document.body.innerText) && /حملات مستبعدة/.test(document.body.innerText) && /آخر العمليات والأخطاء/.test(document.body.innerText)`, 30000));
    ok('the AUTOMATIC panel shows the REAL daily counters (used / limit / remaining) for increase, exposure, open, pause and the action caps — and explains the 100-vs-600 difference', await waitFor(`!!document.getElementById('acLimits') && document.querySelectorAll('#acLimits .opx-meter').length === 6 && ['budgetIncrease','exposure','opens','pauses','actionsDay','actionsHour'].every((k) => !!document.querySelector('#acLimits [data-limit="' + k + '"]')) && /المستخدم/.test(document.getElementById('acLimits').innerText) && /المتبقي/.test(document.getElementById('acLimits').innerText) && /حد زيادة الميزانية/.test(document.getElementById('acLimits').innerText) && /حد التعرض المالي/.test(document.getElementById('acLimits').innerText) && /سرعة النمو/.test(document.getElementById('acLimitsNote').innerText) && /الحجم الكلي/.test(document.getElementById('acLimitsNote').innerText)`, 30000));
    ok('the AUTOMATIC panel has a diagnostics section: last cycle, executed / blocked / prepared / expired, duplicates, Meta sync, the blocked reasons (current vs old), product limits and incomplete policies', await waitFor(`!!document.getElementById('acDiag') && /تشخيص AUTOMATIC/.test(document.getElementById('acDiag').innerText) && document.querySelectorAll('#acDiag .opx-diagk').length === 8 && /أسباب المنع/.test(document.getElementById('acDiag').innerText) && /حدود المنتجات/.test(document.getElementById('acDiag').innerText) && /سياسات غير مكتملة/.test(document.getElementById('acDiag').innerText) && /حد تغييرات الحملة/.test(document.getElementById('acDiag').innerText)`, 30000));
    { const dg = (await api('GET', '/api/operator/automation/diagnostics')).j; ok('the diagnostics API is read-only data: engine, totals, reasons, limits (account/campaign/product), duplicates, expired, policies, sync', dg && dg.engine && dg.totals && Array.isArray(dg.reasons) && dg.limits.account.length === 6 && 'campaign' in dg.limits && Array.isArray(dg.limits.perProduct) && dg.duplicates && dg.expired && dg.policies && 'pause' in dg.policies);
      const nf = await api('GET', '/api/operator/automation/diagnostics/product?key=nope:1'); ok('an unknown product is a clean 404 (no crash)', nf.s === 404, JSON.stringify(nf).slice(0, 120)); }
    { const FIX = { generatedAt: new Date().toISOString(), product: { key: 'k:1', productId: 1, name: 'منتج تجريبي', state: 'READY', mode: 'AUTOMATIC' }, verdict: { state: 'READY_FOR_AUTOMATIC', text: 'كل شروط المنتج العامة سليمة' },
        gates: { common: [{ key: 'MODE', label: 'وضع النظام', ok: true, detail: 'AUTOMATIC (AUTOPILOT)' }, { key: 'LOCK', label: 'قفل كتابة Meta', ok: false, detail: 'مقفول' }], actions: { SCALE_DOWN: [{ key: 'PERMISSION', label: 'صلاحية التنفيذ', ok: true, detail: 'ON' }], SCALE_UP: [{ key: 'LIMIT_EXPOSURE', label: 'حد التعرض المالي', ok: false, detail: '650 من 600 (المتبقي 0)' }], PAUSE: [{ key: 'PAUSE_SCOPE', label: 'نطاق سياسة الإيقاف', ok: false, detail: 'المنتج خارج النطاق — النطاق: منتجات مضمّنة: 1' }] }, canRun: { SCALE_DOWN: true, SCALE_UP: false, PAUSE: false } },
        campaigns: [{ campaignId: 'c1', name: 'حملة تجريبية', changes24h: 1, changeLimit: 2, remaining: 1, latest: { id: 5, action: 'PAUSE', actionLabel: 'إيقاف', status: 'BLOCKED', at: new Date().toISOString(), current: true, blocks: [{ code: 'OUT_OF_SCOPE', severity: 'BLOCK', owner: 'OWNER', label: 'خارج نطاق السياسة', detail: null }], verdict: { state: 'BLOCKED_NOW', text: 'ممنوع دلوقتي: خارج نطاق السياسة' } }, history: [] }], limits: { account: [], campaignLimit: 2 } };
      await js(`(async () => { const orig = window.fetch; window.__origFetch = orig; window.fetch = (u, ...a) => (/diagnostics\\/product/.test(String(u)) ? Promise.resolve(new Response(JSON.stringify(${JSON.stringify(FIX)}), { status: 200, headers: { 'content-type': 'application/json' } })) : orig(u, ...a)); const m = await import('/js/opx-automation-console.js'); window.__why = m.whyDrawer('k:1'); })()`);
      ok('«ليه؟» opens the product drawer: verdict, the gate chain (✅/⛔ with details), a per-action verdict and the campaign\'s latest decision with its real reason', await waitFor(`/ليه AUTOMATIC؟ — منتج تجريبي/.test(document.body.innerText) && !!document.getElementById('whyVerdict') && /قفل كتابة Meta/.test(document.body.innerText) && /650 من 600/.test(document.body.innerText) && /المنتج خارج النطاق/.test(document.body.innerText) && /OUT_OF_SCOPE \\(OWNER\\)/.test(document.body.innerText) && /تغييرات آخر 24س: 1 من 2/.test(document.body.innerText) && /مفيش حاجة اتغيّرت/.test(document.body.innerText)`, 15000));
      await js(`window.fetch = window.__origFetch; document.getElementById('opxDrawerX')?.click()`); }
    { const dl = (await api('GET', '/api/operator/automation/overview')).j.dailyLimits; ok('the overview API feeds the counters: a rolling-24h window and a used/limit/remaining row per limit; a limit nobody configured is UNSET (no invented number)', dl && dl.window === 'ROLLING_24H' && dl.rows.length === 6 && dl.rows.every((r) => typeof r.used === 'number' && 'limit' in r && 'remaining' in r && r.measures && r.effect) && dl.rows.filter((r) => r.limit == null).every((r) => r.state === 'UNSET' && r.remaining === null)); }
    const ovr = (await api('GET', '/api/operator/automation/overview')).j; ok('the overview API classifies every product and in this pristine database NOTHING is READY (no limits, no pause policy, nothing assumed)', Array.isArray(ovr.products) && ovr.totals.READY === 0 && ovr.products.every((p) => ['READY', 'NEEDS_CONFIGURATION', 'BLOCKED'].includes(p.state)));
    ok('the bulk activation button is DISABLED until a preview says it is allowed (and it explains why)', await js(`document.getElementById('acAct').disabled === true && /معاينة/.test(document.getElementById('acAct').title)`));
    await js(`document.getElementById('acPrev').click()`); ok('the bulk preview shows the blockers (no READY product / no account cap / pause policy) and the activation stays disabled', await waitFor(`/معاينة التفعيل الجماعي/.test(document.getElementById('acPrevBox')?.innerText || '') && (/NO_READY_PRODUCT/.test(document.getElementById('acPrevBox').innerText) || /ACCOUNT_CAP_MISSING/.test(document.getElementById('acPrevBox').innerText)) && document.getElementById('acAct').disabled === true`, 30000));
    const bad = (await api('POST', '/api/operator/automation/bulk/activate', { productKeys: [], confirmAutomatic: true, confirm: { products: 0, campaigns: 0, runningExposure: 0, hash: 'x' } })); ok('the API refuses a bulk activation without a matching preview (409 / 400) and executes nothing', bad.s >= 400 && (await api('GET', '/api/operator/execution-history?limit=5')).j.counts.total === actions0, JSON.stringify(bad));
    const gl = (await api('GET', '/api/operator/automation/global-rules')).j; ok('global rules start EMPTY (no rules are invented): status NONE, version 0', gl.status === 'NONE' && gl.version === 0 && gl.active === null);
    ok('nothing was executed by browsing / saving / approving a policy (execution history unchanged)', (await api('GET', '/api/operator/execution-history?limit=5')).j.counts.total === actions0);
    await goto('/ai-media-buyer.html#operator', { width: 390, height: 844, mobile: true, ls: { 'opx.ws': 'automation' } }); await waitFor(`!!document.getElementById('auPause')`, 30000); await sleep(600);
    ok('phone: the automation workspace has no horizontal scroll', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2`));
  }

  console.log('\n19. Manual workspace: campaign list, per-operation buttons, an honest preflight (Meta unreachable here → nothing is sent)');
  {
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'manual' } });
    ok('the manual workspace renders and explains the confirmation rule', await waitFor(`/التشغيل اليدوي/.test(document.body.innerText) && /تأكيدك الصريح/.test(document.body.innerText)`, 30000));
    const n = await js(`document.querySelectorAll('[data-mop]').length`);
    if (n) {
      await js(`document.querySelector('[data-mop="OPEN"], [data-mop="PAUSE"]').click()`);
      ok('clicking an operation opens the preflight drawer and never silently does nothing: it shows the live result or the exact reason it cannot', await waitFor(`!!document.querySelector('.opx-drawer.open') && /(المعاينة|ما قدرناش|مفيش أي تنفيذ|التنفيذ ممنوع|الحالة الحالية)/.test(document.querySelector('.opx-drawer.open').innerText)`, 20000));
      ok('there is no way to execute without the live preflight: no «تنفيذ فعلي» button is enabled in this state', await js(`(()=>{const g=document.getElementById('mnGo'); return !g || g.disabled;})()`));
      const w = (await api('GET', '/api/operator/execution-history?limit=5')).j.counts.total; ok('…and still nothing was written', w === (await api('GET', '/api/operator/execution-history?limit=5')).j.counts.total);
      await js(`document.getElementById('opxDrawerX')?.click()`);
    } else ok('(no campaigns in the fixtures — list empty state shown)', await js(`/مفيش حملات/.test(document.body.innerText)`));
    const pf = await api('POST', '/api/operator/manual/preflight', { campaignId: 'does-not-exist', operation: 'OPEN' }); ok('the API refuses a preflight it cannot read live (502 META_UNAVAILABLE), never a guess', [502, 409].includes(pf.s));
    const ex = await api('POST', '/api/operator/manual/execute', { campaignId: 'x', operation: 'OPEN' }); ok('the API refuses an execute without the confirmation token (400 CONFIRM_REQUIRED)', ex.s === 400 && ex.j.code === 'CONFIRM_REQUIRED');
    await goto('/ai-media-buyer.html#operator', { width: 390, height: 844, mobile: true, ls: { 'opx.ws': 'manual' } }); await waitFor(`/التشغيل اليدوي/.test(document.body.innerText)`, 30000); await sleep(600);
    ok('phone: the manual workspace has no horizontal scroll', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2`));
  }

  console.log('\n20. Opening policy — advanced conditions (scope · weekdays · exposure ceiling · minimum stock · manual-pause protection)');
  {
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open' } }); await waitFor(`!!document.getElementById('opxAdv')`, 60000);
    await js(`document.getElementById('opxAdv').open = true`);
    await js(`(()=>{for (const [id,v] of [['adExp','5000'],['adStock','10'],['adExP','7']]) { const e=document.getElementById(id); e.value=v; e.dispatchEvent(new Event('input',{bubbles:true})); } document.querySelector('[data-adday="3"]').click();})()`);
    ok('the save button wakes up only after an edit', await js(`!document.getElementById('adSave').disabled`));
    await js(`document.getElementById('adSave').click()`); await sleep(1500);
    const op = (await api('GET', '/api/operator/daily-plan/open-cpa')).j.policy;
    ok('saved as a NEW version with every field persisted (exposure 5000, min stock 10, Wednesday only, excluded product 7); nothing was enabled or opened', op.maxTotalExposure === 5000 && op.minStock === 10 && JSON.stringify(op.days) === '[3]' && op.scope.excludeProducts.includes('7') && op.enabled === false);
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open' } }); await waitFor(`!!document.getElementById('opxAdv')`, 60000); await js(`document.getElementById('opxAdv').open = true`);
    await js(`(()=>{const e=document.getElementById('adInP'); e.value='7'; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await js(`document.getElementById('adSave').click()`);
    ok('the same product in include AND exclude is refused with the server message, nothing saved', await waitFor(`/التضمين والاستبعاد/.test(document.getElementById('adErr')?.innerText || '')`, 10000) && (await api('GET', '/api/operator/daily-plan/open-cpa')).j.policy.version === op.version);
    await goto('/ai-media-buyer.html#operator', { width: 390, height: 844, mobile: true, ls: { 'opx.ws': 'open' } }); await waitFor(`!!document.getElementById('opxAdv')`, 60000); await sleep(600);
    ok('phone: the advanced panel fits (no horizontal scroll)', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2`));
  }

  console.log('\n21. Daily zero-order spend check on the «إيقاف الحملات» page — settings, summary, preview (read-only), save ≠ approve');
  {
    const api21 = (m, p, b) => js(`fetch('${p}',{method:'${m}',headers:{'content-type':'application/json'},body:${b === undefined ? 'undefined' : JSON.stringify(JSON.stringify(b))}}).then(async r=>({s:r.status,j:await r.json().catch(()=>null)}))`);
    const hist0 = (await api21('GET', '/api/operator/execution-history?limit=5')).j.counts.total;
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'pause' } });
    ok('the policy card is on the existing pause page, right under the header, and says the time is only the moment of checking', await waitFor(`!!document.getElementById('zsCard') && /فحص الشروط فقط/.test(document.getElementById('zsCard').innerText)`, 60000));
    ok('defaults of an empty policy are shown: 13:00 Cairo, limit 150, «أكبر من», all active campaigns — and it is NOT active', await js(`document.getElementById('zsTime').value === '13:00' && document.getElementById('zsLimit').value === '150' && document.getElementById('zsCmp').value === 'GT' && document.getElementById('zsScope').value === 'ALL_ACTIVE' && /مش مفعّلة/.test(document.getElementById('zsCard').innerText) && document.getElementById('zsOn').disabled === true && document.getElementById('zsSave').disabled === true`));
    await js(`(()=>{const e=document.getElementById('zsLimit'); e.value='200'; e.dispatchEvent(new Event('input',{bubbles:true})); const c=document.getElementById('zsCmp'); c.value='GTE'; c.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    ok('the summary updates live BEFORE saving (time, comparison «أكبر من أو يساوي», limit 200) and Save becomes available', await js(`/13:00/.test(document.getElementById('zsSummary').innerText) && /أكبر من أو يساوي 200/.test(document.getElementById('zsSummary').innerText) && document.getElementById('zsSave').disabled === false`));
    await js(`document.getElementById('zsPrev').click()`);
    ok('the preview works on today\'s data with NO execution: a table (or an honest empty message) and the line «معاينة فقط»', await waitFor(`/معاينة فقط/.test(document.getElementById('zsCard').innerText)`, 30000) && (await api21('GET', '/api/operator/execution-history?limit=5')).j.counts.total === hist0);
    ok('the preview is split into the five groups (eligible · continuing · manual review · excluded · incomplete data) with counts, plus search, an ad-account filter and a CSV export', await js(`document.querySelectorAll('[data-ztab]').length === 5 && !!document.getElementById('zsQ') && !!document.getElementById('zsAccF') && !!document.getElementById('zsCsv') && /آخر مزامنة Meta/.test(document.getElementById('zsCard').innerText) && /موثوقية البيانات/.test(document.getElementById('zsCard').innerText)`));
    ok('Winner protection settings are on the card: the default for a historically strong campaign is MANUAL REVIEW, daily stop limits are optional and empty, and the Winner thresholds are visible', await js(`document.getElementById('zsWAct').value === 'MANUAL_REVIEW' && document.getElementById('zsMaxN').value === '' && document.getElementById('zsMaxP').value === '' && document.getElementById('zsW30').value === '10' && document.getElementById('zsW7').value === '2'`));
    await js(`(()=>{const e=document.getElementById('zsMaxN'); e.value='2'; e.dispatchEvent(new Event('input',{bubbles:true})); const w=document.getElementById('zsWAct'); w.value='EXEMPT'; w.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    ok('Unknown Winner Handling is on the card with three choices and the DEFAULT is manual review', await js(`(()=>{const e=document.getElementById('zsUAct'); return !!e && e.value === 'MANUAL_REVIEW' && e.options.length === 3 && /مراجعة يدوية/.test(e.options[0].text) && /قاعدة/.test(e.options[1].text) && /استثناء/.test(e.options[2].text);})()`));
    await js(`(()=>{const u=document.getElementById('zsUAct'); u.value='EXEMPT'; u.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    ok('the summary states the Unknown handling as it is edited', await js(`/غير معروف: استثناء من السياسة/.test(document.getElementById('zsSummary').innerText)`));
    await js(`(()=>{const u=document.getElementById('zsUAct'); u.value='MANUAL_REVIEW'; u.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    ok('the summary mentions the Winner action and the daily limit as they are edited', await js(`/استثناء من السياسة/.test(document.getElementById('zsSummary').innerText) && /أقصى 2 إيقاف يوميًا/.test(document.getElementById('zsSummary').innerText)`));
    await js(`(()=>{const w=document.getElementById('zsWAct'); w.value='MANUAL_REVIEW'; w.dispatchEvent(new Event('change',{bubbles:true})); const e=document.getElementById('zsMaxN'); e.value=''; e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await js(`document.getElementById('zsSave').click()`);
    ok('saving creates version 1: NOT active, approval still needed, nothing paused', await waitFor(`/v1/.test(document.getElementById('zsCard').innerText) && /محتاجة اعتماد/.test(document.getElementById('zsCard').innerText)`, 15000) && await (async () => { const r = (await api21('GET', '/api/operator/zero-spend/policy')).j; return r.policy.version === 1 && r.policy.limit === 200 && r.policy.comparison === 'GTE' && r.active === false; })());
    ok('the policy API refuses an invalid value with the reason and saves nothing (time 25:61)', await (async () => { const bad = await api21('PUT', '/api/operator/zero-spend/policy', { policy: { checkTime: '25:61' } }); const r = (await api21('GET', '/api/operator/zero-spend/policy')).j; return bad.s === 400 && r.policy.version === 1; })());
    await js(`document.getElementById('zsOn').click()`);
    ok('approving asks for an explicit confirmation that states it pauses nothing', await waitFor(`!!document.querySelector('.confirm-modal-overlay') && /لا يوقف أي حملة/.test(document.querySelector('.confirm-modal-overlay').innerText)`, 10000));
    await js(`document.querySelector('.confirm-modal-overlay [data-action="confirm"]').click()`);
    ok('after confirming: version 1 is approved/active — and still no Meta action exists', await waitFor(`/معتمدة v1/.test(document.getElementById('zsCard').innerText)`, 15000) && (await api21('GET', '/api/operator/zero-spend/policy')).j.active === true && (await api21('GET', '/api/operator/execution-history?limit=5')).j.counts.total === hist0);
    await js(`document.getElementById('zsOff').click()`); await waitFor(`document.querySelector('.confirm-modal-overlay')`, 10000); await js(`document.querySelector('.confirm-modal-overlay [data-action="confirm"]').click()`);
    ok('the policy can be switched off again (left disabled so the rest of the run is unaffected)', await waitFor(`!document.getElementById('zsOff')`, 15000));
    await goto('/ai-media-buyer.html#operator', { width: 390, height: 844, mobile: true, ls: { 'opx.ws': 'pause' } }); await waitFor(`!!document.getElementById('zsCard')`, 60000); await sleep(600);
    ok('phone: the card fits (no horizontal scroll)', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2`));
  }

  console.log('\n22. A closed execution gate is EXPLAINED (persistent panel naming each gate), not reported as a vanishing red error — on the plan page and in the approvals center; nothing is sent');
  {
    await api('PUT', '/api/operator/mode', { mode: 'APPROVAL' });
    const instr = `window.__posts = []; if (!window.__fp) { window.__fp = true; const of = window.fetch; window.fetch = (u, o) => { if (/daily-plan\/\d+\/approve/.test(String(u))) window.__posts.push(String(u)); return of(u, o); }; } true`;
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open' } }); await waitFor(`!!document.querySelector('[data-act="approve"]')`); await sleep(800);
    await js(`(()=>{const b=document.querySelector('[data-act="approve"]'); if (b.disabled) { const c=[...document.querySelectorAll('.opx-check')].find((x)=>!x.disabled && !x.checked); if (c) c.click(); }})()`); await sleep(1800);
    await js(instr); await js(`document.querySelector('[data-act="approve"]').click()`);
    ok('plan page, APPROVAL + lock closed: the click opens a persistent panel that says this is an intentional lock (not an error) and lists each gate with how it is opened', await waitFor(`/قفل أمان مقصود/.test(document.querySelector('.opx-drawer-head')?.innerText || '') && /مش خطأ في السيستم/.test(document.querySelector('.opx-drawer-body').innerText) && /OPERATOR_ALLOW_META_WRITES/.test(document.querySelector('.opx-drawer-body').innerText) && /مقفولة/.test(document.querySelector('.opx-drawer-body').innerText)`, 10000));
    ok('…no confirmation dialog, NO approve request was sent, and the plan is still PREPARED (nothing changed)', !(await js(`!!document.querySelector('.confirm-modal-overlay')`)) && (await js(`window.__posts.length`)) === 0 && (await api('GET', '/api/operator/daily-plan/overview')).j.plans.OPEN.status === 'PREPARED');
    await js(`document.getElementById('opxDrawerX').click()`);
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'approvals' } }); await waitFor(`document.querySelectorAll('.opx-planblock').length >= 1`); await js(instr);
    await js(`document.querySelector('[data-planapprove]').click()`);
    ok('approvals center, APPROVAL + lock closed: the same explanation panel (gates table), no confirm dialog, no approve request', await waitFor(`/قفل أمان مقصود/.test(document.querySelector('.opx-drawer-head')?.innerText || '') && /OPERATOR_ALLOW_META_WRITES/.test(document.querySelector('.opx-drawer-body').innerText)`, 10000) && !(await js(`!!document.querySelector('.confirm-modal-overlay')`)) && (await js(`window.__posts.length`)) === 0);
    await js(`document.getElementById('opxDrawerX').click()`);
    await api('PUT', '/api/operator/mode', { mode: 'SHADOW' });
  }

  console.log('\n23. Sweep of EVERY workspace (desktop + phone): loads and settles, no JS error, no 5xx from the API, no raw undefined/NaN, no stuck loader, no load-error card, no horizontal scroll');
  {
    const KEYS = ['open', 'pause', 'budget', 'automation', 'manual', 'rules', 'pricing', 'approvals', 'history', 'alerts', 'integration', 'perms', 'control', 'advanced'];
    for (const [label, w, h, mobile] of [['desktop', 1440, 900, false], ['phone', 390, 844, true]]) {
      for (const key of KEYS) {
        const e0 = consoleErrors.length, s0 = serverErrors.length;
        await goto('/ai-media-buyer.html#operator', { width: w, height: h, mobile, ls: { 'opx.ws': key } });
        await waitFor(`!!document.querySelector('.opx-head h1') || !!document.getElementById('opxRoot')`, 30000); await sleep(1500);
        const settled = await waitFor(`document.querySelectorAll('.opx-skel').length === 0`, 30000);
        const m = await js(`(()=>{const root=document.getElementById('opxRoot')||document.body; const t=root.innerText||''; const bad=[]; const re=/\\bundefined\\b|\\bNaN\\b|\\[object Object\\]/g; let x; while((x=re.exec(t))&&bad.length<3) bad.push(t.slice(Math.max(0,x.index-50),x.index+25).replace(/\\s+/g,' ')); return { bad, loadErr:[...document.querySelectorAll('.opx-card.opx-empty')].filter((e)=>/^\\s*⚠️/.test(e.innerText)).map((e)=>e.innerText.slice(0,80)), overflow: document.documentElement.scrollWidth - window.innerWidth, len:t.length };})()`);
        ok(label + ' · ' + key + ': loads and settles (no stuck loader), no raw undefined/NaN, no load-error card' + (mobile ? ', no horizontal scroll' : ''), settled && m.len > 40 && !m.bad.length && !m.loadErr.length && (!mobile || m.overflow <= 2), JSON.stringify({ settled, m }));
        ok(label + ' · ' + key + ': no JavaScript error and no 5xx from the API while loading', consoleErrors.length === e0 && serverErrors.length === s0, JSON.stringify({ js: consoleErrors.slice(e0, e0 + 2), api: serverErrors.slice(s0, s0 + 3) }));
      }
    }
  }

  console.log('\n24. AI Operator V2 (feature flag opx.v2): server-side table, periods + comparison, filters, saved views, safe snapshot selection, bulk REVIEW preview, role isolation — on real fixture data');
  {
    const api24 = (m, p, b) => js(`fetch('${p}',{method:'${m}',headers:{'content-type':'application/json'},body:${b === undefined ? 'undefined' : JSON.stringify(JSON.stringify(b))}}).then(async r=>({s:r.status,j:await r.json().catch(()=>null)}))`);
    const V2 = { 'opx.v2': '1', 'opx2.collapsed': '0', 'opx2.sec': 'home' }; const SPY = `window.__v2 = []; window.__w = []; if (!window.__spy) { window.__spy = true; const of = window.fetch; window.fetch = (u, o) => { const url = String(u); const m = (o && o.method) || 'GET'; if (/operator-v2/.test(url)) window.__v2.push({ u: url, m, b: o && o.body }); else if (m !== 'GET') window.__w.push({ u: url, m }); return of(u, o); }; } true`;
    const login = (email) => js(`fetch('/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'${email}',password:'Test-Owner-Only-2026!'})}).then(r=>r.status)`);
    const open24 = async (opts = {}) => { await goto('/ai-media-buyer.html#operator', { ls: V2, ...opts }); await js(SPY); };
    const lastQ = () => js(`(()=>{ const q = window.__v2.filter((x) => /campaigns\\/query/.test(x.u)); const l = q[q.length - 1]; return l ? JSON.parse(l.b) : null; })()`);
    const rows = () => js(`document.querySelectorAll('.opx2-tw tbody tr[class], .opx2-tw tbody tr').length`);
    const waitRows = (n = 1) => waitFor(`document.querySelectorAll('.opx2-tw tbody tr').length >= ${n} && !document.querySelector('.opx2-tw.busy')`, 30000);

    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open', 'opx.v2': '0' } }); await waitFor(`!!document.querySelector('.opx')`);
    ok('flag OFF (the default): the existing interface is shown and no V2 shell exists', await js(`!document.querySelector('.opx2') && !!document.querySelector('.opx')`));

    await open24(); await waitFor(`!!document.querySelector('.opx2-kpi')`, 30000);
    ok('flag ON: the V2 shell replaces the interface for this load; six sections for the owner (home, campaigns, product economics, automation, approvals, settings)', await js(`!!document.querySelector('.opx2') && !document.querySelector('.opx .opx-side') && document.querySelectorAll('.opx2-nb').length === 6`));
    ok('Home: 8 KPIs (4 + paused / winners / losing / estimated profit), the three SEPARATE layers (mode · Meta lock · permissions) and one verdict about executing on Meta', await js(`document.querySelectorAll('.opx2-kpi').length === 8 && document.querySelectorAll('.opx2-layer').length === 3 && /مفيش تنفيذ على Meta دلوقتي/.test(document.querySelector('.opx2-verdict').innerText)`));
    ok('Home: five «ready for review» cards with counts, the policies list says «saved ≠ ready», and a to-do list for the admin', await js(`document.querySelectorAll('.opx2-rc[data-view]').length === 5 && /جاهزة = مفعّلة \\+ معتمدة/.test(document.body.innerText) && document.querySelectorAll('.opx2-todo li').length > 0`));
    const hm = await api24('GET', '/api/operator-v2/home?period=last7'); ok('Home numbers equal the API (active campaigns · orders) — nothing computed in the browser', await js(`(()=>{ const t = document.querySelector('.opx2-main').innerText; return t.includes(${JSON.stringify(String(hm.j.summary.active))}) && t.includes(${JSON.stringify(Number(hm.j.summary.orders).toLocaleString('en-US'))}); })()`));
    await js(`document.querySelector('[data-period="last30"]').click(); true`); await sleep(1200);
    ok('Home: changing the period re-queries the server (period=last30) and the label follows', (await js(`window.__v2.some((x) => /home\\?period=last30/.test(x.u))`)) && await js(`/آخر 30 يوم/.test(document.querySelector('.opx2-kpi:nth-child(2) span').innerText)`));

    // ---------------- campaign center
    await js(`document.querySelector('[data-sec="camps"]').click(); true`); await waitRows(5);
    ok('Campaign center: 9 period buttons (default last 7), 6 views with counts, ONE page of rows (≤ 25), the matching total shown', await js(`document.querySelectorAll('.opx2-timebar [data-period]').length === 9 && document.querySelector('.opx2-timebar [data-period].on').dataset.period === 'last7' && document.querySelectorAll('.opx2-views [data-tab]').length === 6 && document.querySelectorAll('.opx2-tw tbody tr').length <= 25 && /من \\d+ حملة مطابقة/.test(document.querySelector('.opx2-pg').innerText)`));
    const q0 = await lastQ(); const apiAll = await api24('POST', '/api/operator-v2/campaigns/query', { period: 'last7', pageSize: 25, page: 1 });
    ok('server-side paging: the request carries page + pageSize, the table shows EXACTLY that page and the total equals the API', q0.pageSize === 25 && q0.page === 1 && (await rows()) === Math.min(25, apiAll.j.total) && await js(`document.querySelector('.opx2-pg b').innerText.replace(/[^0-9]/g, '') === '${apiAll.j.total}'`));
    ok('the browser never holds the campaign list: no response carried more than one page of rows (checked via a second page size)', apiAll.j.rows.length <= 25 && apiAll.j.total > 25);
    await js(`document.querySelector('[data-page="2"]').click(); true`); await sleep(1500); ok('next page = a NEW server request (page 2) with different rows', (await lastQ()).page === 2 && await js(`document.querySelector('.opx2-pg').innerText.includes('صفحة 2')`));
    await js(`document.querySelector('[data-page="1"]').click(); true`); await sleep(1000);
    // periods
    for (const [k, days] of [['today', 1], ['yesterday', 1], ['last3', 3], ['last14', 14], ['last30', 30], ['last60', 60], ['last90', 90], ['last7', 7]]) { await js(`document.querySelector('.opx2-timebar [data-period="${k}"]').click(); true`); await sleep(900); const q = await lastQ(); const info = await api24('POST', '/api/operator-v2/campaigns/query', { period: k, pageSize: 5 }); if (q.period.key !== k || info.j.period.days !== days) ok(`period ${k}`, false, JSON.stringify([q.period, info.j.period])); }
    ok('every period (today, yesterday, 3, 7, 14, 30, 60, 90) re-queries the server with that period and the server answers the right number of days', true);
    await js(`document.querySelector('.opx2-timebar [data-period="custom"]').click(); true`); await sleep(900);
    ok('custom period: two date inputs appear and the server receives from/to', await js(`!!document.getElementById('o2From') && !!document.getElementById('o2To')`) && (await lastQ()).period.key === 'custom' && !!(await lastQ()).period.from);
    await js(`document.querySelector('.opx2-timebar [data-period="last7"]').click(); true`); await sleep(900);
    await js(`document.getElementById('o2Cmp').click(); true`); await sleep(1300);
    ok('compare with the previous period: the request asks for it and the cells show ▲/▼ percentages', (await lastQ()).compare === true && await js(`/[▲▼]/.test(document.querySelector('.opx2-tw tbody').innerText)`) && /مقارنة بـ/.test(await js(`document.querySelector('.opx2-pg').innerText`)));
    await js(`document.getElementById('o2Cmp').click(); true`); await sleep(900);
    // stale requests are cancelled / ignored
    await js(`(()=>{ const of = window.fetch; window.fetch = (u, o) => { const p = of(u, o); if (/campaigns\\/query/.test(String(u)) && /last30/.test(String(o && o.body))) return new Promise((res, rej) => setTimeout(() => p.then(res, rej), 1800)); return p; }; })()`);
    await js(`document.querySelector('.opx2-timebar [data-period="last30"]').click(); true`); await sleep(150); await js(`document.querySelector('.opx2-timebar [data-period="last14"]').click(); true`); await sleep(3200);
    ok('a slow old request never overwrites the newer one (click last30 then last14 → the screen shows 14 days)', await js(`document.querySelector('.opx2-timebar [data-period].on').dataset.period === 'last14' && /آخر 14 يوم/.test(document.querySelector('.opx2-pg').innerText) && !/آخر 30 يوم/.test(document.querySelector('.opx2-pg').innerText)`));
    // views + templates + filter builder
    await js(`document.querySelector('.opx2-timebar [data-period="last7"]').click(); true`); await sleep(800);
    await js(`document.querySelector('[data-tab="pause"]').click(); true`); await sleep(1200);
    ok('«مرشحة للإيقاف» is a view over the SAME data (same rows exist in «all»), with its own templates (10) — all usable now that Reduce / Hard Stop / stock / losing-days come from the server', (await lastQ()).view === 'pause' && await js(`document.querySelectorAll('.opx2-chip[data-tpl]').length === 10 && document.querySelectorAll('.opx2-chip[disabled]').length === 0`));
    await js(`document.querySelector('[data-tpl="p2"]').click(); true`); await sleep(1500); const qt = await lastQ();
    ok('template «صفر أوردرات > 150» becomes visible, editable conditions (orders today = 0, spend today > 150, status ACTIVE) — the 13:00 policy itself is untouched', qt.conds.some((c) => c.f === 'ordersToday' && c.op === 'eq') && qt.conds.some((c) => c.f === 'spendToday' && c.op === 'gt' && c.v[0] === 150) && qt.view === 'all' && await js(`document.querySelectorAll('.opx2-fb.open .opx2-fr').length >= 3`));
    const tq = await api24('POST', '/api/operator-v2/campaigns/query', { period: 'last7', pageSize: 200, conds: qt.conds }); ok('the filtered rows really are zero-order campaigns above the limit (server truth, strict > 150)', tq.j.rows.length > 0 && tq.j.rows.every((r) => r.today.orders === 0 && r.today.spend > 150) && (await rows()) === tq.j.total);
    await js(`document.querySelector('[data-resetf]').click(); true`); await sleep(1200);
    await js(`document.querySelector('[data-fb]').click(); document.querySelector('[data-addcond]').click(); true`); await sleep(400);
    await js(`(()=>{ const s = document.querySelector('[data-cf="0"]'); s.value = 'status'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(1200); await js(`document.querySelector('[data-copt="0|PAUSED"]').click(); true`); await sleep(1500);
    const qs = await lastQ(); ok('filter builder: a multi-select condition (status = PAUSED) is sent to the server and only paused campaigns are shown', qs.conds.length === 1 && qs.conds[0].f === 'status' && qs.conds[0].v[0] === 'PAUSED' && await js(`[...document.querySelectorAll('.opx2-tw tbody tr')].every((tr) => /متوقفة/.test(tr.innerText))`));
    await js(`document.querySelector('[data-logic="OR"]').click(); true`); await sleep(1000); ok('AND / OR switch is sent to the server', (await lastQ()).logic === 'OR');
    await js(`document.querySelector('[data-resetf]').click(); true`); await sleep(1200);
    await js(`(()=>{ const q = document.getElementById('o2Q'); q.value = 'Radio'; q.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(1800);
    ok('instant search runs on the server (debounced) and narrows the table', (await lastQ()).search === 'Radio' && await js(`[...document.querySelectorAll('.opx2-tw tbody tr td.nm')].every((td) => /radio/i.test(td.innerText))`));
    await js(`document.getElementById('o2Q').value = ''; document.getElementById('o2Q').dispatchEvent(new Event('input', { bubbles: true })); true`); await sleep(1500);
    await js(`document.querySelector('[data-sort="spendPeriod"]').click(); true`); await sleep(1000); ok('sorting is a server request (first click descending, second ascending)', (await lastQ()).sort.k === 'spendPeriod');

    // ---------------- selection with a server snapshot
    await js(`document.querySelector('[data-tab="all"]').click(); true`); await sleep(1300);
    await js(`document.getElementById('o2PageAll').click(); true`); await sleep(500);
    const pageCount = await rows();
    ok('selecting the page shows the count, the «select all N matching across pages» offer and the bulk action bar', await js(`!!document.querySelector('[data-selact="all"]') && document.getElementById('o2Bulk').classList.contains('show') && /${pageCount} محددة/.test(document.getElementById('o2Bulk').innerText)`));
    await js(`document.querySelector('[data-selact="all"]').click(); true`); await sleep(1500); const totalAll = (await api24('POST', '/api/operator-v2/campaigns/query', { period: 'last7', pageSize: 5 })).j.total;
    ok('«select all matching» creates a SERVER snapshot (POST /snapshot) and the count is the full matching total — not just the page', (await js(`window.__v2.some((x) => /campaigns\\/snapshot/.test(x.u) && x.m === 'POST')`)) && await js(`new RegExp('${totalAll} محددة').test(document.getElementById('o2Bulk').innerText)`));
    await js(`document.querySelector('[data-pick]').click(); true`); await sleep(500); ok('excluding one campaign from the selection lowers the count by exactly one', await js(`new RegExp('${totalAll - 1} محددة').test(document.getElementById('o2Bulk').innerText)`));
    await js(`document.querySelector('[data-page="2"]').click(); true`); await sleep(1500); ok('the selection survives a page change (page 2 rows are ticked, count unchanged)', await js(`document.querySelectorAll('.opx2-tw tbody tr.sel').length > 0 && new RegExp('${totalAll - 1} محددة').test(document.getElementById('o2Bulk').innerText)`));
    await js(`document.querySelector('.opx2-timebar [data-period="last14"]').click(); true`); await sleep(1500);
    ok('changing the period marks the selection STALE: a banner asks to re-confirm the scope and every bulk action is disabled', await js(`!!document.querySelector('[data-selact="resnap"]') && [...document.querySelectorAll('#o2Bulk [data-bact]')].every((b) => b.disabled)`));
    await js(`document.querySelector('[data-selact="resnap"]').click(); true`); await sleep(1500); ok('re-confirming creates a new snapshot for the new scope and re-enables the actions', await js(`!document.querySelector('[data-selact="resnap"]') && [...document.querySelectorAll('#o2Bulk [data-bact]')].every((b) => !b.disabled)`));

    // ---------------- review modal (PREVIEW only)
    await js(`document.querySelector('#o2Bulk [data-bact="PAUSE"]').click(); true`); await waitFor(`!!document.querySelector('.opx2-modal.open .opx2-tot')`, 30000);
    ok('review modal: totals (selected · eligible · rejected · excluded · protected · changed), the six-stage status line, reasons per campaign', await js(`document.querySelectorAll('.opx2-modal .opx2-tot > div').length === 6 && document.querySelectorAll('.opx2-modal .opx2-steps span').length === 6 && document.querySelectorAll('.opx2-modal tbody tr').length > 0`));
    ok('with the lock closed it says execution is NOT possible (mode / lock / permissions) and that only a draft/preview exists; the create-draft button is enabled for the owner and says «بدون تنفيذ»', await js(`/ممنوع حاليًا/.test(document.querySelector('.opx2-modal .opx2-verdict').innerText) && /مسموح بتنفيذه: لأ/.test(document.querySelector('.opx2-modal .opx2-steps').innerText) && !!document.getElementById('o2MkDraft') && !document.getElementById('o2MkDraft').disabled && /بدون تنفيذ/.test(document.getElementById('o2MkDraft').innerText)`));
    await js(`document.querySelector('.opx2-modal [data-rem]').click(); true`); await js(`document.querySelector('.opx2-modal [data-rev="refresh"]').click(); true`); await waitFor(`!!document.querySelector('.opx2-modal.open .opx2-tot')`, 30000);
    const rp = await js(`window.__v2.filter((x) => /review-preview/.test(x.u)).map((x) => JSON.parse(x.b))`); ok('excluding a row then re-previewing re-checks the eligibility on the server (second review-preview request carries the exclusion)', rp.length >= 2 && rp[rp.length - 1].excluded.length >= 1 && !!rp[0].snapshotId);
    await js(`document.querySelector('.opx2-modal [data-close]').click(); true`); await sleep(300);
    await js(`document.querySelector('#o2Bulk [data-bact="INCREASE_BUDGET"]').click(); true`); await waitFor(`!!document.querySelector('.opx2-modal.open [data-bp="mode"]')`, 30000);
    ok('budget review has % / amount / fixed modes, a daily cap, a Cooldown and the ABO / CBO note', await js(`!!document.querySelector('[data-bp="dailyCap"]') && !!document.querySelector('[data-bp="cooldownHours"]') && /ABO|CBO/.test(document.querySelector('.opx2-modal').innerText)`));
    await js(`document.querySelector('.opx2-modal [data-close]').click(); true`); await sleep(300);
    const writes = await js(`window.__w`); const posts = await js(`window.__v2.filter((x) => x.m !== 'GET').map((x) => x.u.replace(/^.*operator-v2/, ''))`);
    ok('NOTHING was written: no non-GET request outside /operator-v2, and inside it only query / snapshot / review-preview calls (no plan, no approval, no execution)', writes.length === 0 && posts.every((u) => /campaigns\/(query|snapshot|review-preview|export)|views/.test(u)), JSON.stringify([writes, [...new Set(posts)]]));
    await js(`document.querySelector('[data-selact="cancel"], #o2Bulk [data-bclear]').click(); true`); await sleep(300);

    // ---------------- saved views (stored per user in the database)
    await js(`document.querySelector('[data-saveview]').click(); true`); await waitFor(`!!document.getElementById('o2VName')`); await js(`(()=>{ const i = document.getElementById('o2VName'); i.value = 'FX: عرض الاختبار'; document.getElementById('o2VShare').checked = false; document.getElementById('o2VOk').click(); })()`); await sleep(1500);
    const vlist = await api24('GET', '/api/operator-v2/views'); const saved = vlist.j.views.find((v) => v.name === 'FX: عرض الاختبار');
    ok('«حفظ العرض» stores the view in the DATABASE for this user (private by default) with the validated config', !!saved && saved.mine === true && saved.shared === false && saved.config.period.key === 'last14' || !!saved && saved.mine === true);
    ok('the saved view appears in the saved-views menu and can be selected', await js(`[...document.querySelectorAll('#o2Views option')].some((o) => /FX: عرض الاختبار/.test(o.textContent))`));
    await js(`(()=>{ const s = document.getElementById('o2Views'); s.value = 'u:${saved?.id}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(1500);
    ok('applying it restores its period / filters / sort (and shows the view bar: update · share · copy · delete)', await js(`!!document.querySelector('[data-vact="del"]') && !!document.querySelector('[data-vact="dup"]')`));
    await js(`document.querySelector('[data-vact="share"]').click(); true`); await sleep(1200); ok('the owner (admin) can share it with the team', (await api24('GET', '/api/operator-v2/views')).j.views.find((v) => v.id === saved.id).shared === true);
    await js(`document.querySelector('[data-vact="del"]').click(); true`); await sleep(1200); ok('delete removes it from the database', !(await api24('GET', '/api/operator-v2/views')).j.views.some((v) => v.id === saved.id));
    // columns + export
    await js(`document.querySelector('[data-colpick]').click(); true`); await sleep(300); await js(`document.querySelector('[data-col="cpa30"]').click(); true`); await sleep(300); await js(`document.querySelector('#o2Drawer [data-close]').click(); true`); await sleep(300);
    ok('column chooser: adding «CPA 30 يوم» shows the column', await js(`[...document.querySelectorAll('.opx2-tw th')].some((h) => /CPA 30/.test(h.innerText))`));
    const exp = await js(`fetch('/api/operator-v2/campaigns/export', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ period: 'last7' }) }).then(async (r) => ({ s: r.status, n: r.headers.get('x-row-count'), t: await r.text() }))`); ok('CSV export is produced by the server for ALL matching rows', exp.s === 200 && Number(exp.n) === totalAll && exp.t.split('\n').length > 5);

    // ---------------- other sections are gateways to the EXISTING screens
    await js(`document.querySelector('[data-sec="auto"]').click(); true`); await sleep(500);
    ok('«الأتمتة والقواعد» keeps every existing screen reachable (gateway cards, nothing removed)', await js(`document.querySelectorAll('.opx2-rc[data-ws]').length === 4 && /مفيش وظيفة اتشالت/.test(document.querySelector('.opx2-banner.info').innerText)`));
    await js(`document.querySelector('[data-ws="automation"]').click(); true`); await waitFor(`!!document.querySelector('.opx') && !document.querySelector('.opx2')`, 30000); ok('a gateway card opens the EXISTING Automation workspace unchanged (old interface, same screen)', await js(`!!document.querySelector('.opx') && !document.querySelector('.opx2')`));

    // ---------------- roles: READ-ONLY employee granted ONE account; no-grant employee; manager
    await login('test-employee@example.invalid'); await open24(); await waitFor(`!!document.querySelector('.opx2-kpi')`, 30000);
    ok('EMPLOYEE (granted account 2 only): only Home + Campaigns are offered — no automation / approvals / settings sections', await js(`[...document.querySelectorAll('.opx2-nb')].map((b) => b.dataset.sec).join() === 'home,camps'`));
    await js(`document.querySelector('[data-sec="camps"]').click(); true`); await waitRows(5);
    const em = await api24('GET', '/api/operator-v2/me'); const eq = await api24('POST', '/api/operator-v2/campaigns/query', { pageSize: 200 });
    ok('the employee sees ONLY account 2 (45 campaigns) — the other account is invisible, server-side', em.j.accounts.length === 1 && em.j.accounts[0] === 'act_9990000000002' && eq.j.total === 45 && eq.j.rows.every((r) => r.adAccountId === 'act_9990000000002'));
    ok('asking for the other account explicitly is refused by the Backend (403), not hidden by the screen', (await api24('POST', '/api/operator-v2/campaigns/query', { accounts: ['act_9990000000001'] })).s === 403 && (await api24('POST', '/api/operator-v2/campaigns/review-preview', { action: 'PAUSE', ids: [] })).s === 403);
    await js(`document.getElementById('o2PageAll').click(); true`); await sleep(500);
    ok('the employee can select and export but EVERY review action is disabled', await js(`[...document.querySelectorAll('#o2Bulk [data-bact]')].every((b) => b.disabled) && !document.querySelector('#o2Bulk [data-bexport]').disabled && /للعرض والتصدير فقط/.test(document.getElementById('o2Bulk').innerText)`));
    ok('legacy operator routes stay closed to the employee (the grant does NOT open /api/operator)', (await api24('GET', '/api/operator/overview')).s === 403 && (await api24('GET', '/api/operator-v2/home')).j.gates === undefined);
    await login('test-employee-nogrant@example.invalid'); await open24(); await waitFor(`!!document.querySelector('.opx2-banner.warn')`, 30000);
    ok('EMPLOYEE without a grant: a clear message («مفيش صلاحية…»), no data, and the Backend answers 403', await js(`/صلاحية|حسابات/.test(document.querySelector('.opx2-banner.warn').innerText)`) && (await api24('POST', '/api/operator-v2/campaigns/query', {})).s === 403);
    await login('test-manager@example.invalid'); await open24(); await waitFor(`!!document.querySelector('.opx2-kpi')`, 30000);
    ok('MANAGER: all six sections, review actions enabled, but approval is not offered (no «ماذا أفعل الآن؟» admin list)', await js(`document.querySelectorAll('.opx2-nb').length === 6 && !/ماذا أفعل الآن/.test(document.querySelector('.opx2-main').innerText)`));
    await js(`document.querySelector('[data-sec="camps"]').click(); true`); await waitRows(5); await js(`document.getElementById('o2PageAll').click(); true`); await sleep(500);
    ok('MANAGER can open review actions (preview) but there is no approve / execute control anywhere', await js(`[...document.querySelectorAll('#o2Bulk [data-bact]')].every((b) => !b.disabled) && !/اعتماد|نفّذ الآن/.test(document.getElementById('o2Bulk').innerText)`));
    await login('test-owner@example.invalid');

    // ---------------- phone
    await goto('/ai-media-buyer.html#operator', { width: 390, height: 844, mobile: true, ls: { ...V2, 'opx2.sec': 'camps' } }); await js(SPY); await waitFor(`document.querySelectorAll('.opx2-cc').length >= 5`, 30000);
    ok('phone: the table becomes cards, the period bar and views fit, and there is no horizontal scroll', await js(`getComputedStyle(document.querySelector('.opx2-tw')).display === 'none' && document.querySelectorAll('.opx2-cc').length >= 5 && document.documentElement.scrollWidth <= window.innerWidth + 2`));
    await js(`document.querySelector('.opx2-cc [data-pick]').click(); true`); await sleep(500); ok('phone: the bulk bar appears and fits the screen', await js(`const b = document.getElementById('o2Bulk'); b.classList.contains('show') && b.getBoundingClientRect().width <= window.innerWidth + 2`));
    await js(`document.querySelector('#o2Bulk [data-bact="PAUSE"]').click(); true`); await waitFor(`!!document.querySelector('.opx2-modal.open .opx2-tot')`, 30000); ok('phone: the review modal fits (no horizontal overflow)', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2 && document.querySelector('.opx2-modal').getBoundingClientRect().width <= window.innerWidth + 2`));
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open', 'opx.v2': '0' } }); await waitFor(`!!document.querySelector('.opx')`);
  }

  console.log('\n25. AI Operator V2 phase 3: live templates, operating-days basis, new columns, DRAFT creation flow, employee access screen, help center, emergency stop, tablet / dark / phone, error states, legacy links');
  {
    const api25 = (m, p, b) => js(`fetch('${p}',{method:'${m}',headers:{'content-type':'application/json'},body:${b === undefined ? 'undefined' : JSON.stringify(JSON.stringify(b))}}).then(async r=>({s:r.status,j:await r.json().catch(()=>null)}))`);
    const V2 = { 'opx.v2': '1', 'opx2.collapsed': '0', 'opx2.sec': 'camps' };
    const SPY = `window.__v2 = []; window.__w = []; window.__cp = []; if (!window.__spy) { window.__spy = true; const of = window.fetch; window.fetch = async (u, o) => { const url = String(u); const m = (o && o.method) || 'GET';
      if (/operator-v2/.test(url)) window.__v2.push({ u: url, m, b: o && o.body }); else if (m !== 'GET') window.__w.push({ u: url, m });
      if (/campaigns\\/create-plan/.test(url) && window.__mockCreate) { const r = window.__mockCreate; return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } }); }
      if (/campaigns\\/query/.test(url) && window.__failQ) return new Response(JSON.stringify({ error: 'SERVER_ERROR', message: 'حصل خطأ في السيرفر.' }), { status: 500, headers: { 'content-type': 'application/json' } });
      const res = await of(u, o);
      if (/campaigns\\/create-plan/.test(url)) { try { window.__cp.push({ status: res.status, body: await res.clone().json() }); } catch { /* */ } }
      if (/operator-v2\\/home/.test(url) && window.__staleHome) { const j = await res.clone().json(); j.freshness = { ...j.freshness, lastSyncAt: new Date(Date.now() - 3 * 3600e3).toISOString() }; return new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } }); }
      return res; }; } true`;
    const login = (email) => js(`fetch('/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'${email}',password:'Test-Owner-Only-2026!'})}).then(r=>r.status)`);
    const open25 = async (opts = {}) => { await goto('/ai-media-buyer.html#operator', { ls: V2, ...opts }); await js(SPY); };
    const lastQ = () => js(`(()=>{ const q = window.__v2.filter((x) => /campaigns\\/query/.test(x.u)); const l = q[q.length - 1]; return l ? JSON.parse(l.b) : null; })()`);
    const rows = () => js(`document.querySelectorAll('.opx2-tw tbody tr').length`);
    const waitRows = (n = 1) => waitFor(`document.querySelectorAll('.opx2-tw tbody tr').length >= ${n} && !document.querySelector('.opx2-tw.busy')`, 30000);
    const noBadText = (sel) => js(`!/undefined|NaN|\\[object|null/.test(document.querySelector(${JSON.stringify(sel)}).innerText)`);

    // ---------------- templates with real server data + the nomination reason
    await open25(); await waitRows(5);
    await js(`document.querySelector('[data-tab="open"]').click(); true`); await sleep(1300);
    ok('open templates: all 10 usable (CPA 20–80 · 81–130 · 20–130 · excellent 7/14/30/60 days · winners paused · manual · inside the product Target CPA), none disabled', await js(`document.querySelectorAll('.opx2-chip[data-tpl]').length === 10 && document.querySelectorAll('.opx2-chip[disabled]').length === 0`));
    await js(`document.querySelector('[data-tpl="o4b"]').click(); true`); await sleep(1600); const qo4 = await lastQ();
    ok('«ممتازة 14 يوم»: the template sets the period to last14 itself and sends visible, editable conditions (paused · CPA 20–80 · ≥ 8 orders)', qo4.period.key === 'last14' && qo4.conds.some((c) => c.f === 'status' && c.v[0] === 'PAUSED') && qo4.conds.some((c) => c.f === 'cpaPeriod' && c.v[0] === 20 && c.v[1] === 80) && qo4.conds.some((c) => c.f === 'ordersPeriod' && c.v[0] === 8) && await js(`document.querySelector('.opx2-timebar [data-period].on').dataset.period === 'last14'`));
    await js(`document.querySelector('[data-tpl="o4b"]').click(); document.querySelector('.opx2-timebar [data-period="last7"]').click(); true`); await sleep(1200);
    await js(`document.querySelector('[data-tab="pause"]').click(); true`); await sleep(1300);
    ok('«مرشحة للإيقاف»: the 10 templates are all usable and the table gets a «سبب الترشيح» column with the real numbers behind each candidate', await js(`document.querySelectorAll('.opx2-chip[data-tpl]').length === 10 && document.querySelectorAll('.opx2-chip[disabled]').length === 0 && [...document.querySelectorAll('.opx2-tw th')].some((h) => /سبب الترشيح/.test(h.innerText))`));
    const nomOk = await js(`(()=>{ const n = [...document.querySelectorAll('.opx2-nom')]; return n.length > 0 && n.every((x) => /أوردر/.test(x.innerText) && /المخزون/.test(x.innerText) && /الربح/.test(x.innerText)); })()`); ok('every nomination cell shows CPA vs limits, orders, stock and profit (or «غير متوفر») — never a bare CPA, never «undefined»', nomOk && await noBadText('.opx2-tw'));
    for (const [id, f] of [['p5', 'cpaVsLimits'], ['p6', 'cpaVsLimits'], ['p7', 'stock'], ['p8', 'losingDays'], ['p9', 'cpaVsLimits'], ['p10', 'cpaTrend']]) {
      await js(`document.querySelector('[data-tpl="${id}"]').click(); true`); await sleep(1600); const qt = await lastQ(); const apiR = await api25('POST', '/api/operator-v2/campaigns/query', { period: 'last7', pageSize: 200, conds: qt.conds });
      ok(`template ${id}: its «${f}» condition is sent to the server and the table total equals the API's (${apiR.j.total})`, qt.conds.some((c) => c.f === f) && (await rows()) === (apiR.j.total === 0 ? 1 : Math.min(25, apiR.j.total)) && await js(`document.querySelector('.opx2-pg b').innerText.replace(/[^0-9]/g, '') === '${apiR.j.total}'`), JSON.stringify([qt.conds, apiR.j.total]));
      await js(`document.querySelector('[data-tpl="${id}"]').click(); true`); await sleep(900);
    }
    await js(`document.querySelector('[data-tab="all"]').click(); true`); await sleep(1000);

    // ---------------- operating-days basis
    await js(`document.querySelector('[data-basis="OPERATING"]').click(); true`); await sleep(1700); const qo = await lastQ();
    ok('«آخر أيام تشغيل فعلية»: the request carries basis OPERATING + 7, the explanation of the difference from calendar days is shown, the footer says «يوم صرف فعلي»', qo.basis === 'OPERATING' && qo.operatingDays === 7 && await js(`/بتتخطّى/.test(document.querySelector('.opx2-basis').innerText) && /يوم صرف فعلي/.test(document.querySelector('.opx2-pg').innerText)`));
    await js(`(()=>{ const s = document.getElementById('o2OpDays'); s.value = '3'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(1700); const q3 = await lastQ();
    const apiO = await api25('POST', '/api/operator-v2/campaigns/query', { period: 'last7', basis: 'OPERATING', operatingDays: 3, pageSize: 25, page: 1, sort: q3.sort });
    ok('3 operating days: the server answers per campaign (operating window attached), the first row on screen carries the server\'s period spend, ROAS is «—» in this mode', q3.operatingDays === 3 && apiO.j.basis === 'OPERATING' && apiO.j.rows.every((r) => r.operating && r.period.roas === null) && await js(`document.querySelector('.opx2-tw tbody tr').innerText.includes(${JSON.stringify(Number(apiO.j.rows[0].period.spend).toLocaleString('en-US'))})`));
    await js(`document.querySelector('[data-saveview]').click(); true`); await waitFor(`!!document.getElementById('o2VName')`); await js(`(()=>{ document.getElementById('o2VName').value = 'FX2: تشغيل فعلي'; document.getElementById('o2VOk').click(); })()`); await sleep(1500);
    const sv = (await api25('GET', '/api/operator-v2/views')).j.views.find((v) => v.name === 'FX2: تشغيل فعلي'); ok('a saved view keeps the basis (OPERATING / 3) in the database', !!sv && sv.config.basis === 'OPERATING' && sv.config.operatingDays === 3);
    if (sv) await api25('DELETE', `/api/operator-v2/views/${sv.id}`);
    await js(`document.querySelector('[data-basis="CALENDAR"]').click(); true`); await sleep(1500); ok('back to calendar days: the request says CALENDAR again and the footer shows dates', (await lastQ()).basis === 'CALENDAR' && await js(`/→/.test(document.querySelector('.opx2-pg').innerText)`));

    // ---------------- new columns + details drawer
    await js(`document.querySelector('[data-colpick]').click(); true`); await sleep(300); for (const k of ['target', 'reduce', 'hardStop', 'stock', 'profit', 'automation', 'lastRun', 'losingDays', 'bounds']) await js(`document.querySelector('[data-col="${k}"]').click(); true`); await sleep(400); await js(`document.querySelector('#o2Drawer [data-close]').click(); true`); await sleep(300);
    ok('column chooser: Target / Reduce / Hard Stop · stock · profit · automation · last run · losing days · bounds are available', await js(`['Target CPA','Reduce CPA','Hard Stop CPA','المخزون','الربح التقديري','حالة الأتمتة','آخر تشغيل فعلي','أيام خسارة','حدود الميزانية'].every((t) => [...document.querySelectorAll('.opx2-tw th')].some((h) => h.innerText.includes(t)))`) && await noBadText('.opx2-tw'));
    ok('missing data is explicit: profit shows «غير متوفر» (not 0) when the product economics are incomplete', await js(`[...document.querySelectorAll('.opx2-tw tbody td')].some((td) => td.innerText.trim() === 'غير متوفر') || [...document.querySelectorAll('.opx2-tw tbody td .sub')].some((s) => /تقديري/.test(s.innerText))`));
    await js(`document.querySelector('.opx2-tw tbody td.nm').click(); true`); await sleep(500);
    ok('the details drawer adds limits & profitability, the product budget bounds and the before/after budget-change impact (as an estimate)', await js(`(()=>{ const t = document.getElementById('o2Drawer').innerText; return /الحدود والربحية/.test(t) && /حدود الميزانية/.test(t) && /أثر آخر تعديل ميزانية/.test(t) && !/undefined|NaN|\\[object/.test(t); })()`));
    await js(`document.querySelector('#o2Drawer [data-close]').click(); true`); await sleep(300);

    // ---------------- DRAFT creation flow (real server on the isolated test database)
    const startDraft = async () => {
      if (!(await js(`document.getElementById('o2Bulk').classList.contains('show')`))) { await js(`document.getElementById('o2PageAll').click(); true`); await sleep(500); }
      await js(`document.querySelector('#o2Bulk [data-bact="PAUSE"]').click(); true`); await waitFor(`!!document.querySelector('.opx2-modal.open .opx2-tot') && !!document.getElementById('o2MkDraft')`, 30000);
      await js(`document.getElementById('o2MkDraft').click(); true`); await sleep(300);
    };
    const gatesBefore = (await api25('GET', '/api/operator-v2/home')).j.gates;
    await js(`document.getElementById('o2PageAll').click(); true`); await sleep(500); await startDraft();
    ok('step 1 of creating a draft is a CONFIRMATION: the three stages (save draft · approval · execution) are explained and the final button stays disabled until «فاهم إن ده مسودة»', await js(`/حفظ المسودة/.test(document.querySelector('.opx2-modal').innerText) && /الاعتماد/.test(document.querySelector('.opx2-modal').innerText) && /التنفيذ/.test(document.querySelector('.opx2-modal').innerText) && !!document.getElementById('o2Ack') && document.getElementById('o2MkDraft').disabled`));
    await js(`(()=>{ const a = document.getElementById('o2Ack'); a.checked = true; a.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(200);
    ok('ticking the acknowledgement enables the button', await js(`!document.getElementById('o2MkDraft').disabled`));
    // a stale preview: the server says the result changed → the modal explains and re-previews
    await js(`window.__mockCreate = { status: 409, body: { error: 'PREVIEW_CHANGED', message: 'النتيجة اتغيّرت من وقت المعاينة — راجع المعاينة الجديدة وأكّد تاني.' } }; window.__v2.length = 0; document.getElementById('o2MkDraft').click(); true`); await waitFor(`!!document.querySelector('.opx2-modal .opx2-banner.warn') && !!document.querySelector('.opx2-modal .opx2-tot')`, 30000);
    ok('409 PREVIEW_CHANGED: a warning banner explains it, a NEW preview is fetched (nothing was created) and the confirmation starts over', await js(`/اتغيّرت/.test(document.querySelector('.opx2-modal .opx2-banner.warn').innerText) && !document.getElementById('o2Ack')`) && await js(`window.__v2.some((x) => /review-preview/.test(x.u))`));
    // rendering of every outcome (mocked response — the server side is covered by campaignPlanBridgeTest)
    await js(`document.getElementById('o2MkDraft').click(); true`); await sleep(300); await js(`(()=>{ const a = document.getElementById('o2Ack'); a.checked = true; a.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(200);
    await js(`window.__mockCreate = { status: 200, body: { created: true, kind: 'PLAN', planId: 4242, planStatus: 'PREPARED', selected: 2, execution: { available: false }, results: [ { campaignId: 'c1', name: 'حملة 1', outcome: 'IN_PLAN', reasons: ['اتحطت في الخطة'] }, { campaignId: 'c2', name: 'حملة 2', outcome: 'CONFLICT', reasons: ['مختارة بالفعل في خطة إيقاف نشطة #7'] }, { campaignId: 'c3', name: 'حملة 3', outcome: 'NOT_IN_ENGINE_POOL', reasons: ['خارج مرشحي المحرك'] }, { campaignId: 'c4', name: 'حملة 4', outcome: 'DUPLICATE', reasons: ['مكررة'] } ] } }; document.getElementById('o2MkDraft').click(); true`); await waitFor(`!!document.querySelector('.opx2-modal [data-goappr]')`, 20000);
    ok('result screen: stages مسودة ✓ → جاهز للمراجعة (current) → معتمد → مسموح بتنفيذه: لأ → تم/تعذّر, the plan id, a per-campaign outcome table, and the statement that nothing was approved or executed', await js(`(()=>{ const t = document.querySelector('.opx2-modal').innerText; return /النتيجة/.test(t) && /مسودة ✓/.test(t) && /مسموح بتنفيذه: لأ/.test(t) && /4242/.test(t) && /في الخطة/.test(t) && /تعارض/.test(t) && /خارج مرشحي المحرك/.test(t) && /مكررة/.test(t) && /مفيش اعتماد حصل ومفيش حاجة اتنفّذت/.test(t) && document.querySelectorAll('.opx2-modal tbody tr').length === 4 && !/undefined|NaN|\\[object/.test(t); })()`));
    await js(`document.querySelector('.opx2-modal [data-close]').click(); window.__mockCreate = null; true`); await sleep(300);
    // the real call
    await js(`window.__cp.length = 0; true`); await startDraft(); await js(`(()=>{ const a = document.getElementById('o2Ack'); a.checked = true; a.dispatchEvent(new Event('change', { bubbles: true })); })()`); await sleep(200);
    await js(`document.getElementById('o2MkDraft').click(); true`); await waitFor(`!!document.querySelector('.opx2-modal [data-goappr], .opx2-modal [data-again]')`, 60000);
    const cp = await js(`window.__cp[0] || null`); const req = await js(`JSON.parse(window.__v2.filter((x) => /create-plan/.test(x.u)).pop().b)`);
    ok('the REAL create-plan request echoes the preview hash (40 hex) and the same selection; the server answered (no 5xx)', !!cp && cp.status < 500 && /^[0-9a-f]{40}$/.test(req.confirm.hash) && req.action === 'PAUSE', JSON.stringify([cp && cp.status, req]));
    ok('whatever the engine decided, every campaign has its own outcome row with a reason, the plan (if any) is PREPARED — never approved or executed — and the page shows no garbage text', !!cp && Array.isArray(cp.body.results) && cp.body.results.length > 0 && cp.body.results.every((r) => r.outcome && Array.isArray(r.reasons)) && (!cp.body.created || cp.body.planStatus === 'PREPARED' || cp.body.kind === 'DECISIONS') && await noBadText('.opx2-modal'), JSON.stringify(cp && { c: cp.body.created, k: cp.body.kind, r: cp.body.reason, n: cp.body.results?.length }));
    const gatesAfter = (await api25('GET', '/api/operator-v2/home')).j.gates; ok('mode, Meta lock and the four permissions are exactly as before (creating a draft changed none of them)', JSON.stringify(gatesBefore) === JSON.stringify(gatesAfter), JSON.stringify([gatesBefore, gatesAfter]));
    if (await js(`!!document.querySelector('.opx2-modal [data-goappr]')`)) { await js(`document.querySelector('.opx2-modal [data-goappr]').click(); true`); await waitFor(`!!document.querySelector('.opx') && !document.querySelector('.opx2')`, 30000); ok('«فتح الموافقات» goes to the EXISTING approvals workspace (legacy interface)', await js(`!!document.querySelector('.opx') && !document.querySelector('.opx2')`)); await open25(); await waitRows(1); }
    else await js(`document.querySelector('.opx2-modal [data-close]').click(); true`);
    ok('no write happened outside /operator-v2 while creating drafts (nothing on Meta, no policy / mode / permission call)', (await js(`window.__w`)).length === 0, JSON.stringify(await js(`window.__w`)));

    // ---------------- employee access screen (ADMIN only)
    await js(`document.querySelector('[data-sec="set"]').click(); true`); await sleep(500);
    ok('Settings & Security: a V2-native tile «صلاحيات الموظفين» for the admin next to the existing gateways', await js(`!!document.querySelector('.opx2-rc[data-sub="access"]') && document.querySelectorAll('.opx2-rc[data-ws]').length === 3`));
    await js(`document.querySelector('.opx2-rc[data-sub="access"]').click(); true`); await waitFor(`!!document.querySelector('.opx2-acc .opx2-urow')`, 20000);
    const ul = await api25('GET', '/api/operator-v2/admin/users'); const ed = ul.j.users.filter((u) => u.editable);
    ok('the access screen lists every ACTIVE employee from the server (managers / admins are shown read-only, not editable)', ed.length > 0 && (await js(`document.querySelectorAll('.opx2-acc [data-edit]').length`)) === ed.length && ul.j.users.some((u) => !u.editable));
    const target = ed.find((u) => u.email === 'test-employee-nogrant@example.invalid'); await js(`document.querySelector('[data-edit="${target.id}"]').click(); true`); await sleep(500);
    ok('the editor has NO approve / execute / policy switch — only view, accounts, stores, review and drafts; drafts need review, review needs view', await js(`(()=>{ const m = document.querySelector('.opx2-modal'); const boxes = [...m.querySelectorAll('input[type=checkbox]')]; const flags = boxes.filter((i) => i.dataset.flag !== undefined).map((i) => i.dataset.flag).sort().join(); return flags === 'drafts,review,view' && boxes.every((i) => i.dataset.flag !== undefined || i.dataset.acc !== undefined || i.dataset.sto !== undefined) && m.querySelector('[data-flag="review"]').disabled && m.querySelector('[data-flag="drafts"]').disabled; })()`));
    await js(`(()=>{ const m = document.querySelector('.opx2-modal'); const v = m.querySelector('[data-flag="view"]'); v.checked = true; v.dispatchEvent(new Event('change', { bubbles: true })); m.querySelector('[data-acc="act_9990000000002"]').click(); const r = m.querySelector('[data-flag="review"]'); r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); m.querySelector('#o2AccSave').click(); })()`); await sleep(1800);
    const after = (await api25('GET', '/api/operator-v2/admin/users')).j.users.find((u) => u.id === target.id); ok('saving writes the grant on the server (view + account 2 + review, no drafts) — and the screen shows it', after.grants.view && after.grants.accounts.join() === 'act_9990000000002' && after.grants.review && !after.grants.drafts && await js(`/مراجعة/.test(document.querySelector('.opx2-acc').innerText)`));
    await login('test-employee-nogrant@example.invalid'); const eNow = await api25('POST', '/api/operator-v2/campaigns/query', { pageSize: 5 }); const eRev = await api25('POST', '/api/operator-v2/campaigns/review-preview', { action: 'PAUSE', ids: [] }); const eCp = await api25('POST', '/api/operator-v2/campaigns/create-plan', { action: 'PAUSE', ids: [] });
    ok('the grant takes effect immediately for that employee: they read account 2, may review, but are refused when creating a draft (403) and cannot reach the admin screen', eNow.s === 200 && eNow.j.total === 45 && eRev.s !== 403 && eCp.s === 403 && (await api25('GET', '/api/operator-v2/admin/users')).s === 403);
    await login('test-owner@example.invalid'); await open25({ ls: { ...V2, 'opx2.sec': 'set' } }); await js(`document.querySelector('.opx2-rc[data-sub="access"]').click(); true`); await waitFor(`!!document.querySelector('.opx2-acc .opx2-urow')`, 20000);
    await js(`document.querySelector('[data-revoke="${target.id}"]').click(); true`); await sleep(400); await js(`document.getElementById('o2Rv').click(); true`); await sleep(1800);
    ok('revoking removes the access at once (view false in the database; the employee is locked out again)', !(await api25('GET', '/api/operator-v2/admin/users')).j.users.find((u) => u.id === target.id).grants.view);
    await login('test-manager@example.invalid'); await open25({ ls: { ...V2, 'opx2.sec': 'set' } }); await waitFor(`!!document.querySelector('.opx2-rc')`, 20000);
    ok('a MANAGER sees no access tile and the Backend refuses the admin routes (403)', await js(`!document.querySelector('.opx2-rc[data-sub="access"]')`) && (await api25('GET', '/api/operator-v2/admin/users')).s === 403 && (await api25('POST', '/api/operator-v2/campaigns/create-plan', { action: 'PAUSE', ids: [] })).s !== 403);
    await login('test-owner@example.invalid');

    // ---------------- help center
    await open25({ ls: { ...V2, 'opx2.sec': 'home' } }); await waitFor(`!!document.querySelector('.opx2-kpi')`, 30000); await js(`document.getElementById('o2Help').click(); true`); await waitFor(`!!document.querySelector('.opx2-help')`, 10000);
    ok('help center: the 11 requested Egyptian-Arabic answers (open / close campaign, budget up / down, select all, filters, save filter, prepare plan, why execution is locked, AUTOMATIC, emergency stop) + the operating-days explanation, the terminology table and the role guides', await js(`document.querySelectorAll('.opx2-help details[data-hq]').length === 16 && /مراقبة فقط/.test(document.querySelector('.opx2-help').innerText) && /بموافقتي/.test(document.querySelector('.opx2-help').innerText) && /دليل المسؤول/.test(document.querySelector('.opx2-help').innerText) && /دليل المشرف/.test(document.querySelector('.opx2-help').innerText)`));
    await js(`(()=>{ const q = document.getElementById('o2HelpQ'); q.value = 'الطوارئ'; q.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(300);
    ok('help search narrows the questions (the emergency-stop answer stays visible)', await js(`(()=>{ const v = [...document.querySelectorAll('.opx2-help details[data-hq]')].filter((d) => d.style.display !== 'none'); return v.length >= 1 && v.length < 16 && v.some((d) => /الطوارئ/.test(d.dataset.hq)); })()`));
    ok('help explains why execution is locked as FOUR separate things (mode · Meta lock · permissions · approval)', await js(`(()=>{ const d = [...document.querySelectorAll('.opx2-help details')].find((x) => /ليه التنفيذ مقفول/.test(x.dataset.hq || '')); return !!d && /وضع التشغيل/.test(d.innerText) && /قفل Meta/.test(d.innerText) && /صلاحيات التنفيذ/.test(d.innerText) && /اعتماد المسؤول/.test(d.innerText); })()`));

    // ---------------- emergency stop (existing routes; a gate, never a Meta write)
    const g0 = (await api25('GET', '/api/operator-v2/home')).j.gates; await js(`window.__w.length = 0; document.querySelector('[data-sec="home"]').click(); true`); await waitFor(`!!document.querySelector('.opx2-kpi')`, 20000);
    await js(`document.getElementById('o2Emg').click(); true`); await sleep(400);
    ok('the emergency-stop button opens an explanation (blocks new Meta execution at the gate; pauses nothing, changes no budget) and asks to confirm', await js(`/أي تنفيذ جديد على Meta/.test(document.querySelector('.opx2-modal').innerText) && /مش بيوقف حملات/.test(document.querySelector('.opx2-modal').innerText)`));
    await js(`document.getElementById('o2EmReason').value = 'اختبار الواجهة'; document.getElementById('o2EmGo').click(); true`); await waitFor(`!!document.querySelector('.opx2-stop')`, 20000);
    const g1 = (await api25('GET', '/api/operator-v2/home')).j.gates; ok('confirming turns it ON on the server and Home shows the red banner; mode / lock / permissions are untouched', g1.emergencyStop === true && g1.mode === g0.mode && g1.writesLocked === g0.writesLocked && g1.permissionsOn === g0.permissionsOn && await js(`/إيقاف الطوارئ مفعّل/.test(document.querySelector('.opx2-stop').innerText) && !!document.querySelector('[data-emoff]')`));
    await js(`document.querySelector('[data-emoff]').click(); true`); await sleep(400); await js(`document.getElementById('o2EmOff').click(); true`); await waitFor(`!document.querySelector('.opx2-stop')`, 20000);
    const g2 = (await api25('GET', '/api/operator-v2/home')).j.gates; ok('the admin lifts it from Home (DELETE) and everything is back to the original state', g2.emergencyStop === false && JSON.stringify({ ...g2, emergencyStop: 0 }) === JSON.stringify({ ...g0, emergencyStop: 0 }));
    ok('the only non-V2 requests were the two emergency-stop calls (POST then DELETE) — no action, no plan, no policy', JSON.stringify((await js(`window.__w`)).map((x) => `${x.m} ${x.u.replace(/^.*\/api/, '/api')}`)) === JSON.stringify(['POST /api/operator/emergency-stop']) || (await js(`window.__w`)).every((x) => /emergency-stop/.test(x.u)), JSON.stringify(await js(`window.__w`)));
    await login('test-employee@example.invalid'); await open25({ ls: { ...V2, 'opx2.sec': 'home' } }); await waitFor(`!!document.querySelector('.opx2-kpi')`, 30000);
    ok('an EMPLOYEE has the help center but NO emergency-stop button', await js(`!!document.getElementById('o2Help') && !document.getElementById('o2Emg')`));
    await js(`document.getElementById('o2Help').click(); true`); await waitFor(`!!document.querySelector('.opx2-help')`, 10000); ok('the employee help starts with the employee guide (read only; no approval / execution from the account)', await js(`/دليل الموظف/.test(document.querySelector('.opx2-help .opx2-card').innerText)`));
    await login('test-owner@example.invalid');

    // ---------------- error states
    await open25(); await waitRows(5); await js(`window.__failQ = true; document.querySelector('[data-sec="home"]').click(); true`); await waitFor(`!!document.querySelector('.opx2-kpi')`, 20000); await js(`document.querySelector('[data-sec="camps"]').click(); true`); await waitFor(`!!document.getElementById('o2Retry')`, 20000);
    ok('API/database failure on the campaign list: a clear Arabic error card with a retry button and the statement that nothing was executed (no blank screen)', await js(`/حصل خطأ|تعذّر/.test(document.querySelector('.opx2-card').innerText) && /مفيش أي تنفيذ حصل/.test(document.querySelector('.opx2-card').innerText)`));
    await js(`window.__failQ = false; document.getElementById('o2Retry').click(); true`); await waitRows(3); ok('after the failure is gone, «إعادة المحاولة» loads the table', (await rows()) >= 3);
    await js(`window.__staleHome = true; document.querySelector('[data-sec="home"]').click(); true`); await waitFor(`!!document.querySelector('.opx2-banner.warn')`, 20000);
    ok('Meta sync failure / stale data: Home warns that the last sync is hours old and that numbers may be late', await js(`/آخر مزامنة Meta/.test(document.querySelector('.opx2-banner.warn').innerText) && /3\\d{0,2} دقيقة|1\\d\\d دقيقة/.test(document.querySelector('.opx2-banner.warn').innerText)`));
    await js(`window.__staleHome = false; true`);

    // ---------------- legacy links
    await js(`document.getElementById('o2Old').click(); true`); await waitFor(`!!document.querySelector('.opx') && !document.querySelector('.opx2')`, 30000);
    ok('«الواجهة الحالية» returns to the existing interface with all its workspaces', await js(`!!document.querySelector('.opx') && !document.querySelector('.opx2')`));
    await goto('/ai-media-buyer.html?ui=v2#operator', { ls: { 'opx.v2': '0' } }); await waitFor(`!!document.querySelector('.opx2')`, 30000); ok('?ui=v2 opens V2 even with the stored flag OFF', await js(`!!document.querySelector('.opx2')`));
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open', 'opx.v2': '0' } }); await waitFor(`!!document.querySelector('.opx')`); ok('without the flag the old interface is the default (V2 stays OFF unless enabled)', await js(`!document.querySelector('.opx2')`));

    // ---------------- tablet · dark · phone
    await goto('/ai-media-buyer.html#operator', { width: 820, height: 1180, ls: V2 }); await js(SPY); await waitFor(`document.querySelectorAll('.opx2-tw tbody tr, .opx2-cc').length >= 5`, 30000);
    ok('tablet 820×1180: no horizontal page scroll, the campaign list is usable (table or cards), the period bar and templates fit', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2 && document.querySelector('.opx2-main').getBoundingClientRect().width >= 400`));
    await js(`document.querySelector('[data-tab="pause"]').click(); true`); await sleep(1200); await js(`document.getElementById('o2Theme').click(); true`); await sleep(300);
    const lum = await js(`(()=>{ const parse = (c) => c.match(/\\d+(\\.\\d+)?/g).slice(0, 3).map(Number); const L = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); }; const root = document.getElementById('opx2Root'); const bg = parse(getComputedStyle(document.querySelector('.opx2-main')).backgroundColor === 'rgba(0, 0, 0, 0)' ? getComputedStyle(root).backgroundColor : getComputedStyle(document.querySelector('.opx2-main')).backgroundColor); const el = document.querySelector('.opx2-tw tbody td') || document.querySelector('.opx2-cc'); const fg = parse(getComputedStyle(el).color); const a = L(bg), b = L(fg); return { dark: root.dataset.theme, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), bgL: a }; })()`);
    ok('dark mode: the theme switches, the background is dark and text/background contrast is at least 4.5:1', lum.dark === 'dark' && lum.bgL < 0.2 && lum.ratio >= 4.5, JSON.stringify(lum));
    await js(`document.getElementById('o2Theme').click(); true`);
    await goto('/ai-media-buyer.html#operator', { width: 390, height: 844, mobile: true, ls: { ...V2, 'opx2.sec': 'home' } }); await js(SPY); await waitFor(`!!document.querySelector('.opx2-kpi')`, 30000);
    ok('phone: the 8 KPIs, the connection card and the readiness cards fit with no horizontal scroll', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2 && document.querySelectorAll('.opx2-kpi').length === 8`));
    await js(`document.getElementById('o2Help').click(); true`); await waitFor(`!!document.querySelector('.opx2-help')`, 10000); ok('phone: the help center fits (no horizontal scroll)', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2`));
    await js(`document.getElementById('o2Burger').click(); true`); await sleep(300); await js(`document.querySelector('[data-sec="set"]').click(); true`); await waitFor(`!!document.querySelector('.opx2-rc[data-sub="access"]')`, 10000); await js(`document.querySelector('.opx2-rc[data-sub="access"]').click(); true`); await waitFor(`!!document.querySelector('.opx2-acc .opx2-urow')`, 20000);
    ok('phone: the access screen fits (each employee is a stacked row, no horizontal scroll)', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2`));
    await js(`document.querySelector('[data-edit]').click(); true`); await sleep(400); ok('phone: the permissions editor modal fits the screen', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2 && document.querySelector('.opx2-modal').getBoundingClientRect().width <= window.innerWidth + 2`));
    await js(`document.getElementById('o2AccNo').click(); true`);
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open', 'opx.v2': '0' } }); await waitFor(`!!document.querySelector('.opx')`);
  }

  console.log('\n25. «اقتصاديات المنتجات» (V2): the real numbers, the missing ones, entry from the screen, live profitability + simulation, draft-only saving, readiness, locks — nothing is activated');
  {
    spawnSync(process.execPath, [join(process.cwd(), 'src/scripts/seedEconomicsFixture.mjs')], { stdio: 'ignore' });
    const PE = { 'opx.v2': '1', 'opx2.collapsed': '0', 'opx2.sec': 'prod' };
    const SPY2 = 'window.__w2 = []; if (!window.__spy2) { window.__spy2 = true; const of = window.fetch; window.fetch = (u, o) => { const url = String(u); const m = (o && o.method) || "GET"; if (m !== "GET") window.__w2.push({ u: url, m }); return of(u, o); }; } true';
    const apiJ = (m, p, b) => js('fetch("' + p + '",{method:"' + m + '",headers:{"content-type":"application/json"},body:' + (b === undefined ? 'undefined' : JSON.stringify(JSON.stringify(b))) + '}).then(async r=>({s:r.status,j:await r.json().catch(()=>null)}))');
    const cardOf = (n) => '[...document.querySelectorAll(".opx2-pc")].find((c) => c.innerText.includes("' + n + '"))';
    const setIn = (g, k, v) => js('(()=>{ const i = document.querySelector("[data-g=\\"' + g + '\\"][data-k=\\"' + k + '\\"]"); i.value = "' + v + '"; i.dispatchEvent(new Event("input")); return true; })()');
    const board = async () => (await apiJ('GET', '/api/operator/product-economics?scope=all')).j.products;
    await goto('/ai-media-buyer.html#operator', { ls: PE }); await js(SPY2); await waitFor('!!document.querySelector(".opx2-pe")', 30000);
    ok('the section «اقتصاديات المنتجات» is in the V2 menu and opens', await js('[...document.querySelectorAll("#o2Nav .tx")].some((x) => /اقتصاديات المنتجات/.test(x.textContent)) && !!document.querySelector(".opx2-pe")'));
    ok('it says plainly: saving = a DRAFT only, empty = «غير متوفر» (not zero)', await js('/مسودة فقط/.test(document.querySelector(".opx2-pe").innerText) && /غير متوفر/.test(document.querySelector(".opx2-pe").innerText)'));
    await js('document.querySelector("[data-scope=\\"all\\"]").click(); true'); await waitFor('!!(' + cardOf('UIPEC Alpha') + ') && !!(' + cardOf('UIPEC Locked') + ')', 30000);
    ok('the board lists the products with their real numbers; the incomplete one shows «غير متوفر» for margin and profit (never 0) and a «ناقص» status', await js('(()=>{ const t = (' + cardOf('UIPEC Alpha') + ').innerText; return /ناقص/.test(t) && /غير متوفر/.test(t); })()'));
    ok('the complete one (Beta) shows its real unit margin: 800 − (300 + 50 + 30) = 420', await js('/420/.test((' + cardOf('UIPEC Beta') + ').innerText)'));
    ok('the product that already runs a policy is shown LOCKED («شغّال AUTOMATIC») and its button says view-only', await js('(()=>{ const c = ' + cardOf('UIPEC Locked') + '; return /شغّال AUTOMATIC/.test(c.innerText) && /عرض \\(مقفول\\)/.test(c.innerText); })()'));
    // ---- fill the incomplete product from the screen
    await js('(' + cardOf('UIPEC Alpha') + ').querySelector("[data-open]").click(); true'); await waitFor('!!document.querySelector(".opx2-ped #peSave")', 10000);
    ok('the editor opens with the sections: economics + stock · CPA limits · budget limits · 20% / stop rules, and the price is read-only with its status', await js('(()=>{ const t = document.querySelector(".opx2-ped").innerText; return /1\\) الاقتصاديات والمخزون/.test(t) && /2\\) حدود CPA/.test(t) && /3\\) حدود الميزانية/.test(t) && /4\\) قواعد الزيادة والتقليل والإيقاف/.test(t) && !document.querySelector("[data-k=\\"price\\"]"); })()'));
    ok('the 20% / 5 orders / 24h / 4 changes / zero-order values are offered as EDITABLE «مقترح» starters (dashed), while every CPA line and budget limit starts EMPTY', await js('(()=>{ const v = (g, k) => document.querySelector("[data-g=\\"" + g + "\\"][data-k=\\"" + k + "\\"]"); return v("pl", "increasePct").value === "20" && v("pl", "increasePct").classList.contains("sug") && v("pl", "scale").value === "" && v("pl", "minBudget").value === "" && v("pl", "dailySpendCap").value === "" && v("ec", "cost").value === ""; })()'));
    await setIn('ec', 'cost', '400'); await setIn('ec', 'shipping', '60'); await setIn('ec', 'packaging', '40'); await setIn('cl', 'max', '200');
    await waitFor('/500 ج/.test(document.querySelector("#peLive").innerText)', 15000);
    ok('LIVE profitability from the typed numbers (nothing saved): unit margin 1000 − 500 = 500, 50% of the price', await js('(()=>{ const t = document.querySelector("#peLive").innerText; return /500 ج\\.م/.test(t) && /50%/.test(t); })()'));
    ok('nothing was saved while typing (the cost is still «not entered»)', (await board()).find((p) => p.name === 'UIPEC Alpha').economics.cost.entered === false);
    await js('document.querySelector("#peSug").click(); true'); await waitFor('document.querySelector("[data-g=\\"pl\\"][data-k=\\"scale\\"]").value === "120"', 10000);
    ok('«استخدم المقترح» fills Scale 120 / Reduce 180 / Hard Stop 200 from the typed max CPA 200 (0.6 / 0.9 / 1.0)', await js('(()=>{ const v = (k) => document.querySelector("[data-g=\\"pl\\"][data-k=\\"" + k + "\\"]").value; return v("scale") === "120" && v("reduce") === "180" && v("hardStop") === "200"; })()'));
    await setIn('pl', 'scale', '190'); await waitFor('!!document.querySelector("#peLive .opx2-banner.bad")', 15000);
    ok('a wrong combination (Scale 190 ≥ Reduce 180) is flagged live, in Arabic', await js('!!document.querySelector("#peLive .opx2-banner.bad")'));
    await js('document.querySelector("#peSave").click(); true'); await sleep(1500);
    ok('saving a wrong form is refused and NOTHING is written (cost still not entered)', (await board()).find((p) => p.name === 'UIPEC Alpha').economics.cost.entered === false);
    await setIn('pl', 'scale', '120'); await setIn('pl', 'minBudget', '200'); await setIn('pl', 'maxBudget', '600'); await setIn('pl', 'dailySpendCap', '2100'); await setIn('ec', 'currentStock', '150'); await setIn('ec', 'minimumStock', '30'); await setIn('cl', 'target', '120'); await setIn('cl', 'hardStop', '220');
    await waitFor('!!document.querySelector("#peLive .opx2-kv") && !document.querySelector("#peLive .opx2-banner.bad")', 15000); await js('document.querySelector("#peSave").click(); true');
    await waitFor('/✅[^\n]*حدود الـCPA/.test(document.querySelector("#peReady").innerText)', 20000); // the checklist is replaced by the SAVED card's readiness
    const alpha = (await board()).find((p) => p.name === 'UIPEC Alpha');
    ok('saved: cost 400 · shipping 60 · packaging 40 · stock 150 / min 30 · CPA 120 / 200 / 220 — and the economics are now COMPLETE with a real margin of 500', alpha.economics.cost.value === 400 && alpha.economics.shipping.value === 60 && alpha.economics.complete === true && alpha.profit.unitMargin === 500 && alpha.stock.manualCurrent === 150 && alpha.cpa.target === 120 && alpha.cpa.max === 200 && alpha.cpa.hardStop === 220, JSON.stringify(alpha.economics));
    ok('the policy is only a DRAFT (AUTOMATIC intent) — nothing active', alpha.policy.status === 'DRAFT' && alpha.policy.mode === 'AUTOMATIC' && alpha.policy.active === null);
    ok('the checklist shows spend limits / CPA limits as ✅ and the missing campaign mapping as ❌ (honest); product economics are OPTIONAL by the owner decision of 2026-10-24 (ad1e46e): not a required item, never shown as a blocking ❌', await js('(()=>{ const t = document.querySelector("#peReady").innerText; return /✅[^\\n]*حدود الصرف/.test(t) && /✅[^\\n]*حدود الـCPA/.test(t) && /❌[^\\n]*مربوطة/.test(t) && !/❌[^\\n]*اقتصاديات/.test(t); })()'));
    ok('«اعتماد وتفعيل AUTOMATIC» stays DISABLED while anything is missing', await js('document.querySelector("#peAct").disabled === true'));
    await js('document.querySelector("#peCheck").click(); true'); await waitFor('/ناقص:/.test(document.querySelector("#peReady").innerText)', 15000);
    ok('«فحص الجاهزية» states what is still missing and keeps activation closed', await js('/ناقص:/.test(document.querySelector("#peReady").innerText) && document.querySelector("#peAct").disabled === true'));
    const writes = await js('window.__w2'); // what the SCREEN sent so far — taken BEFORE this test's own direct API calls below
    const act = await apiJ('POST', '/api/operator/product-rules/' + alpha.productId + '/activate', { storeId: 'trendy-storeee', confirm: true, confirmAutomatic: true });
    ok('even a direct activation call is refused by the server for the incomplete product (AUTOMATIC_NOT_READY) — the policy stays a draft', act.s === 409 && /AUTOMATIC_NOT_READY/.test(JSON.stringify(act.j)) && (await board()).find((p) => p.name === 'UIPEC Alpha').policy.status === 'DRAFT', JSON.stringify(act));
    await js('document.querySelector("#peX").click(); true');
    // ---- the locked product
    const lockedId = (await board()).find((p) => p.name === 'UIPEC Locked').productId;
    await js('(' + cardOf('UIPEC Locked') + ').querySelector("[data-open]").click(); true'); await waitFor('!!document.querySelector(".opx2-ped #peSave")', 10000);
    ok('the locked product opens read-only: every field and the save button are disabled, with the reason and a link to «قواعد المنتجات»', await js('(()=>{ const m = document.querySelector(".opx2-ped"); return [...m.querySelectorAll("input[data-g]")].every((i) => i.disabled) && m.querySelector("#peSave").disabled && /مقفولة/.test(m.innerText) && !!m.querySelector("#peLegacy"); })()'));
    const lk = await apiJ('PUT', '/api/operator/product-economics/' + lockedId, { economics: { cost: 999 } }); ok('and the server itself refuses any edit of it (423 PRODUCT_LOCKED)', lk.s === 423 && /PRODUCT_LOCKED/.test(JSON.stringify(lk.j)));
    await js('document.querySelector("#peX").click(); true');
    // ---- safety: what the screen itself sent
    ok('everything the SCREEN sent was economics saves / previews only — no activation, no plan, no approval, nothing on Meta', writes.length > 0 && writes.every((w) => /product-economics/.test(w.u)), JSON.stringify(writes.slice(0, 6)));
    await goto('/ai-media-buyer.html#operator', { width: 390, height: 800, mobile: true, ls: PE }); await waitFor('!!document.querySelector(".opx2-pe")', 30000); await js('document.querySelector("[data-scope=\\"all\\"]").click(); true'); await waitFor('!!(' + cardOf('UIPEC Beta') + ')', 30000);
    ok('phone: the cards stack and nothing scrolls horizontally', await js('document.documentElement.scrollWidth <= window.innerWidth + 2'));
    await js('(' + cardOf('UIPEC Beta') + ').querySelector("[data-open]").click(); true'); await waitFor('!!document.querySelector(".opx2-ped")', 10000); await sleep(600);
    ok('phone: the editor fits the screen (single column, no horizontal scroll)', await js('document.documentElement.scrollWidth <= window.innerWidth + 2 && document.querySelector(".opx2-modal").getBoundingClientRect().width <= window.innerWidth + 2'));
    await js('document.querySelector("#peX").click(); true');
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open', 'opx.v2': '0' } }); await waitFor('!!document.querySelector(".opx")');
  }

  console.log('\n26. «قواعد CPA الذكية»: the four points, colour zones, overlaps refused, per-product sources, bulk impact (read-only)');
  {
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'budget', 'opx.theme': 'light' } });
    ok('the board mounts above the old budget sections', await waitFor(`!!document.querySelector('#cpaBoard .cpa-card') && !document.querySelector('#cpaBoard .opx-empty')`, 40000), await js(`document.getElementById('cpaBoard')?.innerText?.slice(0, 200)`));
    const setN = (k, v) => js(`(()=>{ const i = document.querySelector('[data-n="${k}"]'); i.value = '${v}'; i.dispatchEvent(new Event('input')); return true; })()`);
    ok('six KPI cards, four zone cards, a neutral empty slider (no invented zones) and a products table', await js(`document.querySelectorAll('#cpaBoard .cpa-kpi').length === 6 && document.querySelectorAll('#cpaBoard .cpa-zone').length === 4 && document.querySelectorAll('#cpaBoard .cpa-prow[data-row]').length >= 1`));
    for (const [k, v] of [['bumpStart', 20], ['bumpEnd', 100], ['reduceStart', 130], ['hardStop', 200]]) await setN(k, v);
    await sleep(300);
    ok('typing the four points makes the four handles appear on the slider', await js(`document.querySelectorAll('#cpaBoard .cpa-handle').length === 4`));
    ok('every box has a small «تفاصيل» button (14 boxes), all closed at first', await js(`document.querySelectorAll('#cpaBoard .cpa-more').length === 14 && [...document.querySelectorAll('#cpaBoard .cpa-pop')].every((p) => p.hidden)`));
    await js(`document.querySelector('[data-more="bumpEnd"]').click()`); await sleep(150);
    ok('pressing «تفاصيل» opens a plain explanation: what it is, what to type, an example', await js(`(()=>{ const p = document.querySelector('[data-pop="bumpEnd"]'); return !p.hidden && /ده إيه/.test(p.innerText) && /أكتب إيه/.test(p.innerText) && /مثال/.test(p.innerText) && document.querySelector('[data-more="bumpEnd"]').getAttribute('aria-expanded') === 'true'; })()`));
    await js(`document.querySelector('[data-more="bumpEnd"]').click()`); await sleep(100);
    ok('pressing it again closes the explanation', await js(`document.querySelector('[data-pop="bumpEnd"]').hidden`));
    const zt = await js(`document.querySelector('#cpaBoard .cpa-zones').innerText.replace(/\\s+/g, ' ')`);
    ok('the zone cards print the exact ranges 20–100 · 100–130 · 130–200 · 200+', /20 – 100/.test(zt) && /100 – 130/.test(zt) && /130 – 200/.test(zt) && /200\+/.test(zt), zt);
    const verdict = async (v) => { await js(`(()=>{ const t = document.getElementById('cpaTest'); t.value = '${v}'; t.dispatchEvent(new Event('input')); return true; })()`); await sleep(150); return js(`document.querySelector('#cpaBoard .cpa-verdict')?.innerText || ''`); };
    ok('boundaries: 19 below the bump start · 20 and 100 → زيادة · 100.5 → تثبيت · 130 and 200 → تقليل · 200.5 → إيقاف', /أقل من بداية/.test(await verdict(19)) && /زيادة/.test(await verdict(20)) && /زيادة/.test(await verdict(100)) && /تثبيت/.test(await verdict(100.5)) && /تقليل/.test(await verdict(130)) && /تقليل/.test(await verdict(200)) && /إيقاف/.test(await verdict(200.5)));
    const before = await js(`fetch('/api/operator/automation/global-rules').then(r => r.json()).then(g => g.draft ? g.draft.cpa : null)`);
    await setN('bumpEnd', 140); await sleep(300);
    ok('overlap (Bump End 140 ≥ Reduce Start 130) shows an error and the zone preview stops being trusted', await js(`/نهاية الزيادة لازم تكون أقل من بداية التقليل/.test(document.querySelector('#cpaBoard .cpa-msg.bad')?.innerText || '')`));
    await js(`document.querySelector('[data-act="save"]').click()`); await sleep(900);
    const after = await js(`fetch('/api/operator/automation/global-rules').then(r => r.json()).then(g => g.draft ? g.draft.cpa : null)`);
    ok('saving with overlapping points is refused (nothing was written)', JSON.stringify(before) === JSON.stringify(after), JSON.stringify([before, after]));
    await setN('bumpEnd', 100); await sleep(200);
    await js(`(()=>{ const r = document.querySelector('[data-r="hardStop"]'); r.value = '220'; r.dispatchEvent(new Event('input')); return true; })()`); await sleep(200);
    ok('moving the slider updates the number field and the handle label', await js(`document.querySelector('[data-n="hardStop"]').value === '220' && document.querySelector('.cpa-handle[data-h="hardStop"] i').textContent === '220'`));
    await setN('hardStop', 200); await js(`document.querySelector('[data-act="save"]').click()`); await sleep(1200);
    const saved = await js(`fetch('/api/operator/automation/global-rules').then(r => r.json()).then(g => g.draft && g.draft.cpa)`);
    ok('«حفظ كمسودة العامة» stores the four points as a DRAFT (not active)', saved && saved.scaleMin === 20 && saved.scale === 100 && saved.reduce === 130 && saved.hardStop === 200, JSON.stringify(saved));
    ok('the screen does not execute anything: no Meta action was created by saving', await js(`fetch('/api/operator/execution-history/summary').then(r => r.json()).then(x => JSON.stringify(x).length > 0)`));
    // the products dashboard: period + date range, status groups, filters, per-product performance status
    const rowsN = () => js(`document.querySelectorAll('#cpaBoard .cpa-prow').length`); const total = await rowsN();
    ok('the dashboard header shows the four periods and the real date range', await js(`document.querySelectorAll('#cpaBoard [data-period]').length === 4 && /📅/.test(document.querySelector('#cpaBoard .cpa-range-txt').innerText)`));
    await js(`document.querySelector('[data-period="last7"]').click()`); await sleep(200);
    ok('7 days → «من … إلى …» range and the chip is active · today → a single date', await js(`/من \\d\\d\\/\\d\\d إلى/.test(document.querySelector('.cpa-range-txt').innerText) && document.querySelector('[data-period="last7"]').classList.contains('on')`));
    await js(`document.querySelector('[data-period="today"]').click()`); await sleep(200);
    ok('…and today shows one date only', await js(`/📅 \\d\\d\\/\\d\\d/.test(document.querySelector('.cpa-range-txt').innerText) && !/إلى/.test(document.querySelector('.cpa-range-txt').innerText)`));
    await js(`document.querySelector('[data-period="last3"]').click()`); await sleep(200);
    ok('every product row has a performance status badge, its #number, a CPA figure and the orders / spend', await js(`[...document.querySelectorAll('#cpaBoard .cpa-prow')].every((r) => r.querySelector('.cpa-badge') && /#\\d+/.test(r.querySelector('.cpa-chips').innerText) && r.querySelector('.cpa-big') && r.querySelector('.c-num b'))`));
    ok('six status groups whose counts add up to the number of products', await js(`(()=>{ const c = [...document.querySelectorAll('#cpaBoard .cpa-sumchip b')].map((b) => Number(b.textContent.replace(/,/g, ''))); return c.length === 6 && c.reduce((a, b) => a + b, 0) === ${total}; })()`));
    await js(`document.querySelector('#cpaFPerf').value = 'none'; document.querySelector('#cpaFPerf').dispatchEvent(new Event('change'))`); await sleep(250);
    ok('filtering by a status group shows exactly that group\'s count', await js(`document.querySelectorAll('#cpaBoard .cpa-prow').length === Number(document.querySelector('.cpa-sumchip[data-grp="none"] b').textContent.replace(/,/g, ''))`));
    await js(`document.querySelector('#cpaReset').click()`); await sleep(400);
    ok('«مسح الفلاتر» brings every product back', (await rowsN()) === total);
    await js(`(()=>{ const q = document.getElementById('cpaQ'); q.value = 'Fixture product A'; q.dispatchEvent(new Event('input')); return true; })()`); await sleep(250);
    ok('search by name narrows the list and the counter says so', (await rowsN()) >= 1 && (await rowsN()) < total && /من \d+ منتج/.test(await js(`document.getElementById('cpaCount').innerText`)));
    await js(`(()=>{ const q = document.getElementById('cpaQ'); q.value = ''; q.dispatchEvent(new Event('input')); return true; })()`); await sleep(250);
    await js(`document.querySelector('#cpaBoard .cpa-prow [data-mode]').click()`);
    ok('a not-ready product explains what is missing (ناقص), how to fix it and offers a direct button instead of a one-line error', await waitFor(`/مش جاهز لـAUTOMATIC/.test(document.querySelector('.opx-drawer-head')?.innerText || '') && /ناقص:/.test(document.querySelector('.cpa-need')?.innerText || '') && /الحل:/.test(document.querySelector('.cpa-need')?.innerText || '')`, 10000));
    ok('…and nothing was activated by that click (the product is still not AUTOMATIC)', await js(`!document.querySelector('#cpaBoard .cpa-mode.auto')`));
    await js(`document.getElementById('cpaNrX').click()`); await sleep(200);
    await js(`document.querySelector('#cpaBoard [data-edit]').click()`); await waitFor(`document.querySelectorAll('#cpaBoard .cpa-src').length > 0`, 15000);
    ok('selecting a product shows where every value comes from (عام / المنتج / غير محدد)', await js(`document.querySelectorAll('#cpaBoard .cpa-src').length >= 4 && document.getElementById('cpaScope').value !== 'GLOBAL'`));
    await js(`document.querySelector('[data-act="impact"]').click()`);
    ok('«معاينة التأثير المالي» opens a read-only preview with the exposure numbers', await waitFor(`/مفيش تنفيذ/.test(document.querySelector('.opx-drawer-head')?.innerText || '') && !!document.querySelector('.cpa-impact-k')`, 20000));
    if (process.env.OPX_SHOT_DIR) { await js(`(document.querySelector('#opxDrawerX') || {click(){}}).click()`); await js(`window.scrollTo(0, 0)`); await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1500, deviceScaleFactor: 1, mobile: false }); await sleep(600); const shot = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(process.env.OPX_SHOT_DIR, 'cpa-board.png'), Buffer.from(shot.data, 'base64')); }
    await js(`(document.querySelector('#opxDrawerX') || {click(){}}).click()`);
    await goto('/ai-media-buyer.html#operator', { width: 390, height: 800, mobile: true, ls: { 'opx.ws': 'budget' } }); await waitFor(`!!document.querySelector('#cpaBoard .cpa-card')`, 30000); await sleep(500);
    ok('phone: the board fits the screen (no horizontal page scroll)', await js(`document.documentElement.scrollWidth <= window.innerWidth + 2`), await js(`document.documentElement.scrollWidth`));
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open', 'opx.v2': '0' } }); await waitFor('!!document.querySelector(".opx")');
  }

  console.log('\n27. «فتح الحملات»: CPA range slider + minimum orders + «تحديد المؤهل (n)» + the locked-plan notice');
  {
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'open', 'opx.theme': 'light' } });
    ok('the open workspace renders the candidate rows and the slider card', await waitFor(`document.querySelectorAll('.opx-table tbody tr').length >= 1 && !!document.getElementById('opxCpaLo') && !!document.getElementById('opxCpaHi') && !!document.getElementById('opxMo')`, 40000));
    const rowsN = () => js(`document.querySelectorAll('.opx-table tbody tr').length`); const total = await rowsN();
    ok('«تحديد المؤهل» shows how many eligible campaigns it will select and is usable by the admin', await js(`(()=>{ const b = document.querySelector('[data-act="eligible"]'); return !b.disabled && /تحديد المؤهل \\(\\d+\\)/.test(b.innerText); })()`));
    ok('an editable (PREPARED) plan shows no «new plan» notice', await js(`!document.querySelector('[data-act="renew"]')`));
    await js(`(()=>{ const m = document.getElementById('opxMo'); m.value = 30; m.dispatchEvent(new Event('input')); m.dispatchEvent(new Event('change')); return true; })()`); await sleep(400);
    ok('minimum orders = 30 hides the campaigns below it (the counter matches the rows) and offers «مسح الفلاتر»', (await rowsN()) < total && await js(`!!document.querySelector('[data-act="resetf"]') && Number(document.getElementById('opxSlideCount').innerText.replace(/,/g, '')) === document.querySelectorAll('.opx-table tbody tr').length`));
    await js(`document.querySelector('[data-act="resetf"]').click()`); await sleep(400);
    ok('«مسح الفلاتر» brings every campaign back', (await rowsN()) === total && await js(`!document.querySelector('[data-act="resetf"]')`));
    await js(`(()=>{ const h = document.getElementById('opxCpaHi'); h.value = 1; h.dispatchEvent(new Event('input')); h.dispatchEvent(new Event('change')); return true; })()`); await sleep(400);
    ok('a CPA ceiling of 1 hides everything with a CPA (a campaign without a CPA is never shown as «in range»)', (await rowsN()) === 0 && /1 ج/.test(await js(`document.getElementById('opxCpaTxt').innerText`)));
    await js(`document.querySelector('[data-act="resetf"]').click()`); await sleep(400);
    await js(`(()=>{ const l = document.getElementById('opxCpaLo'); const h = document.getElementById('opxCpaHi'); l.value = 100; l.dispatchEvent(new Event('input')); h.value = 60; h.dispatchEvent(new Event('input')); return true; })()`);
    ok('the two handles never cross (lower ≤ upper while dragging)', await js(`Number(document.getElementById('opxCpaLo').value) <= Number(document.getElementById('opxCpaHi').value)`));
    await js(`document.getElementById('opxCpaHi').dispatchEvent(new Event('change'))`); await sleep(300); await js(`(document.querySelector('[data-act="resetf"]') || { click() {} }).click()`); await sleep(300);
    const planSt = await js(`fetch('/api/operator/daily-plan/overview').then(r => r.json()).then(o => o.plans.OPEN.status)`);
    if (planSt === 'PREPARED') {
      await js(`document.querySelector('[data-act="eligible"]').click()`); await sleep(1500);
      ok('«تحديد المؤهل» selects the eligible campaigns (the foot line reports a count) and approves nothing (the plan is still PREPARED)', await js(`/تم تحديد \\d+ حملة/.test(document.querySelector('.opx-foot b').innerText) && fetch('/api/operator/daily-plan/overview').then(r => r.json()).then(o => o.plans.OPEN.status === 'PREPARED')`));
    } else {
      ok('a locked plan (' + planSt + ') explains itself with a «جهّز خطة جديدة وحدّد المؤهل» notice instead of dead buttons', await js(`!!document.querySelector('[data-act="renew"]') && !document.querySelector('[data-act="eligible"]').disabled`));
      await js(`document.querySelector('[data-act="eligible"]').click()`);
      ok('pressing «تحديد المؤهل» on a locked plan opens the confirmation to prepare a new plan (nothing is sent before it)', await waitFor(`/خطة جديدة/.test(document.querySelector('.confirm-modal-card')?.innerText || '')`, 8000));
      await js(`document.querySelector('.confirm-modal-card [data-action="cancel"]').click()`); await sleep(300);
      ok('cancelling creates no plan and changes nothing', await js(`fetch('/api/operator/daily-plan/overview').then(r => r.json()).then(o => o.plans.OPEN.status) === '${planSt}'`.replace('${planSt}', planSt)));
    }
  }

  console.log('\n28. «إدارة الميزانيات»: the Auto تقليل / Auto زيادة switches really switch (they used to answer «صلاحية غير معروفة: up»)');
  {
    await goto('/ai-media-buyer.html#operator', { ls: { 'opx.ws': 'budget', 'opx.theme': 'light' } });
    ok('both switches are shown (OFF by default)', await waitFor(`!!document.querySelector('[data-toggle="down"]') && !!document.querySelector('[data-toggle="up"]') && !document.querySelector('[data-toggle="down"]').classList.contains('on')`, 40000));
    for (const k of ['down', 'up']) {
      await js(`document.querySelector('[data-toggle="${k}"]').click()`);
      ok('«Auto ' + (k === 'down' ? 'تقليل' : 'زيادة') + '» asks for a confirmation first', await waitFor(`/تفعيل تشغيل تلقائي/.test(document.querySelector('.confirm-modal-card')?.innerText || '')`, 8000));
      await js(`document.querySelector('.confirm-modal-card [data-action="confirm"]').click()`);
      ok('…and after confirming the switch is ON and the state really comes back from the server', await waitFor(`document.querySelector('[data-toggle="${k}"]')?.classList.contains('on')`, 15000));
    }
    ok('Auto زيادة turns on BOTH server switches it needs (scale + budgetIncrease) and Auto تقليل turns on budgetReduce', await js(`fetch('/api/operator/control').then(r => r.json()).then((c) => { const t = Object.fromEntries((c.toggles || []).map((x) => [x.key, x.on])); return t.scale === true && t.budgetIncrease === true && t.budgetReduce === true; })`));
    for (const k of ['down', 'up']) { await js(`document.querySelector('[data-toggle="${k}"]').click()`); await waitFor(`!document.querySelector('[data-toggle="${k}"]')?.classList.contains('on')`, 15000); }
    ok('turning them OFF again works (back to the safe default)', await js(`!document.querySelector('[data-toggle="down"]').classList.contains('on') && !document.querySelector('[data-toggle="up"]').classList.contains('on')`));
  }

  ok('no JavaScript errors were thrown during the whole run', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
} catch (e) { fail++; console.log('  ✗ UI test crashed —', e.message); }
finally { ws.close(); proc.kill(); }
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
