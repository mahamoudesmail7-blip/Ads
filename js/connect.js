// connect.js — the guided «link your accounts» page a new customer lands on after signing up: Meta → Easy Orders → TikTok → team, one step at a time.
// Everything is the caller's OWN workspace (the server takes it from the session); every step can be skipped and finished later from «إعداد الشركة والربط».
import { api } from './api-client.js';

const $ = (id) => document.getElementById(id);
const E = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const STEPS = [{ key: 'meta', label: 'إعلانات Meta' }, { key: 'store', label: 'المتجر' }, { key: 'tiktok', label: 'تيك توك' }, { key: 'team', label: 'فريقك' }];
const s = { me: null, overview: null, meta: null, tree: null, treeError: null, stores: [], hooks: [], invite: null, step: 'meta', changing: false, notice: null };

const get = (path, fallback) => api.get(path).catch(() => fallback);

async function load() {
  const [overview, meta, stores] = await Promise.all([api.get('/api/workspace/overview'), get('/api/meta/status', { connected: false }), get('/api/store-setup', { stores: [] })]);
  s.overview = overview; s.meta = meta; s.stores = stores.stores || [];
  s.hooks = s.stores.length && overview.multiTenant ? (await get('/api/workspace/webhooks', { stores: [] })).stores : [];
  s.invite = overview.isOwner && overview.multiTenant ? await get('/api/workspace/team-invite', null) : null;
}

async function loadTree(force) {
  s.treeError = null;
  try { s.tree = await api.get(`/api/meta/businesses${force ? '?force=1' : ''}`); }
  catch (e) { s.tree = null; s.treeError = e.message; }
}

const isDone = (key) => ({
  meta: !!s.meta?.selectedAdAccount,
  store: s.stores.some((x) => x.hasApiKey),
  tiktok: s.overview?.connections?.tiktok?.state === 'CONNECTED',
  team: (s.overview?.team?.users || 1) > 1,
}[key]);

function go(step) { s.step = step; s.changing = false; s.notice = null; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
const next = () => { const i = STEPS.findIndex((x) => x.key === s.step); go(i < STEPS.length - 1 ? STEPS[i + 1].key : 'done'); };

function footer({ optional } = {}) {
  const i = STEPS.findIndex((x) => x.key === s.step); const done = isDone(s.step);
  return `<div class="row">
    ${i > 0 ? '<button class="btn ghost" data-back>رجوع</button>' : '<span></span>'}
    <button class="btn ${done ? '' : 'ghost'}" data-next>${done ? 'التالي' : optional ? 'تخطّي' : 'هربطه بعدين'}</button>
  </div>`;
}

// ---- step 1: Meta ----
function metaStep() {
  const head = `<h2>اربط حساب إعلانات Meta</h2><p class="lead">سجّل دخول بفيسبوك، وبعدها اختار البزنس بورتفوليو والحساب الإعلاني اللي هتشتغل عليه.</p>`;
  const notice = s.notice ? `<div class="${s.notice.bad ? 'err' : 'ok-box'}">${E(s.notice.text)}</div>` : '';
  if (!s.meta?.connected) {
    return `${head}<a class="btn wide" href="/api/meta/connect?from=connect">اربط بحساب فيسبوك</a>
      <div class="note">هتتفتح صفحة فيسبوك نفسها: وافق على الصلاحيات واختار البورتفوليو بتاعك، وهترجع هنا تلقائي. إحنا مش بنشوف كلمة سرك.</div>${notice}${footer()}`;
  }
  if (s.meta.selectedAdAccount && !s.changing) {
    const b = s.meta.selectedBusiness;
    return `${head}<div class="ok-box">✅ مربوط باسم <b>${E(s.meta.metaUserName)}</b><br />
      ${b ? `البزنس بورتفوليو: <b>${E(b.name || b.id)}</b><br />` : ''}الحساب الإعلاني: <b>${E(s.meta.selectedAdAccount.name || s.meta.selectedAdAccount.id)}</b></div>
      <div class="row"><button class="btn ghost" data-change>غيّر الاختيار</button></div>${notice}${footer()}`;
  }
  if (s.treeError) return `${head}<div class="err">${E(s.treeError)}</div><div class="row"><button class="btn ghost" data-reload>جرّب تاني</button><a class="btn" href="/api/meta/connect?from=connect&reauth=1">اربط من جديد</a></div>${footer()}`;
  if (!s.tree) return `${head}<div class="note">⏳ بنجيب البزنس بورتفوليو والحسابات من Meta…</div>${footer()}`;
  const list = (s.tree.businesses || []).filter((b) => b.adAccounts?.length);
  if (!list.length) return `${head}<div class="err">مفيش حساب إعلاني ظاهر. اربط من جديد ووافق على البورتفوليو اللي فيه حسابك.</div><a class="btn wide" href="/api/meta/connect?from=connect&reauth=1">اربط من جديد</a>${footer()}`;
  return `${head}<div class="ok-box">✅ دخلت باسم <b>${E(s.meta.metaUserName)}</b> — فاضل تختار.</div>
    <label for="biz">البزنس بورتفوليو</label><select id="biz">${list.map((b, i) => `<option value="${i}">${E(b.name)}</option>`).join('')}</select>
    <div class="chips" id="bizAssets"></div>
    <label for="acc">الحساب الإعلاني</label><select id="acc"></select>
    <button class="btn wide" id="saveAccount">استخدم الحساب ده</button>${notice}${footer()}`;
}

function wireMeta() {
  const list = (s.tree?.businesses || []).filter((b) => b.adAccounts?.length);
  const biz = $('biz'); if (!biz) return;
  const fill = () => {
    const b = list[Number(biz.value)];
    $('acc').innerHTML = b.adAccounts.map((a, i) => `<option value="${i}">${E(a.name)}${a.currency ? ` — ${E(a.currency)}` : ''}</option>`).join('');
    $('bizAssets').innerHTML = `<span>${b.adAccounts.length} حساب إعلاني</span><span>${b.pages?.length || 0} صفحة</span><span>${b.pixels?.length || 0} بيكسل</span>`;
  };
  biz.onchange = fill; fill();
  $('saveAccount').onclick = async () => {
    const b = list[Number(biz.value)]; const a = b.adAccounts[Number($('acc').value)];
    $('saveAccount').disabled = true;
    try {
      await api.post('/api/meta/select-ad-account', { adAccountId: a.id, adAccountName: a.name, businessId: b.id, businessName: b.id ? b.name : null });
      await load(); go('meta');
    } catch (e) { s.notice = { bad: true, text: e.message }; render(); }
  };
}

// ---- step 2: the Easy Orders store ----
function storeStep() {
  const head = `<h2>اربط متجرك على Easy Orders</h2><p class="lead">عشان المنتجات والأوردرات توصلك هنا، والسيستم يعرف أنهي إعلان بيجيب أوردرات.</p>`;
  const notice = s.notice ? `<div class="${s.notice.bad ? 'err' : 'ok-box'}">${E(s.notice.text)}</div>` : '';
  const store = s.stores.find((x) => x.hasApiKey);
  if (!store || s.changing) {
    return `${head}
      <label for="storeName">اسم المتجر</label><input id="storeName" maxlength="80" placeholder="مثال: متجر النور" value="${E(store?.name || '')}" />
      <label for="storeKey">مفتاح الـ API</label><input id="storeKey" class="ltr" type="password" autocomplete="off" placeholder="الصق المفتاح هنا" />
      <details><summary>منين أجيب المفتاح؟</summary><ol><li>افتح لوحة Easy Orders بتاعتك.</li><li>روح لإعدادات «Public API».</li><li>اعمل مفتاح جديد وانسخه، والصقه هنا.</li></ol></details>
      <button class="btn wide" id="saveStore">اربط وجرّب</button>${notice}${footer()}`;
  }
  const hook = s.hooks.find((h) => h.id === store.id)?.url || store.webhookUrl;
  return `${head}<div class="ok-box">✅ المتجر <b>${E(store.name)}</b> متربط.</div>
    <label>عشان الأوردرات الجديدة توصل لوحدها</label>
    <div class="note">انسخ الرابط ده، وفي Easy Orders من صفحة Webhooks اعمل Webhook للأوردرات بيه.
      <div class="copy"><code id="hookUrl">${E(hook)}</code><button class="btn" id="copyHook">نسخ</button></div></div>
    ${store.hasOrderSecret ? '<div class="ok-box">✅ سر الـ Webhook محفوظ.</div>' : `
    <label for="hookSecret">بعد ما تعمله، الصق هنا الـ Secret اللي Easy Orders هيديهولك</label><input id="hookSecret" class="ltr" type="password" autocomplete="off" placeholder="Webhook secret" />
    <button class="btn wide" id="saveSecret">احفظ السر</button>`}
    <div class="row"><button class="btn ghost" data-change>غيّر المفتاح</button></div>${notice}${footer()}`;
}

function wireStore() {
  const store = s.stores.find((x) => x.hasApiKey);
  const save = $('saveStore');
  if (save) save.onclick = async () => {
    const name = $('storeName').value.trim(); const apiKey = $('storeKey').value.trim();
    if (name.length < 2 || apiKey.length < 8) { s.notice = { bad: true, text: 'اكتب اسم المتجر والصق المفتاح كامل.' }; render(); $('storeName').value = name; return; }
    save.disabled = true; save.textContent = 'بنجرّب المفتاح…';
    try {
      // check the key BEFORE keeping it, so a wrong paste never shows as «متربط»
      const r = store ? await api.put(`/api/store-setup/${encodeURIComponent(store.id)}`, { name, apiKey }) : await api.post('/api/store-setup', { name, apiKey });
      const test = r.test || await api.post(`/api/store-setup/${encodeURIComponent(r.id)}/test`, {});
      if (!test.ok) {
        if (!store) await api.delete(`/api/store-setup/${encodeURIComponent(r.id)}`);
        await load(); s.notice = { bad: true, text: `المفتاح ما اشتغلش: ${test.message || 'راجع إنك نسخته كامل.'}` }; s.changing = !!store; render(); return;
      }
      await load(); go('store');
    } catch (e) { s.notice = { bad: true, text: e.message }; render(); }
  };
  const copy = $('copyHook');
  if (copy) copy.onclick = async () => { try { await navigator.clipboard.writeText($('hookUrl').textContent); copy.textContent = 'اتنسخ ✓'; } catch { copy.textContent = 'انسخه يدوي'; } };
  const sec = $('saveSecret');
  if (sec) sec.onclick = async () => {
    const value = $('hookSecret').value.trim(); if (!value) return;
    sec.disabled = true;
    try { await api.put(`/api/store-setup/${encodeURIComponent(store.id)}`, { orderWebhookSecret: value }); await load(); s.notice = { text: 'اتحفظ.' }; render(); }
    catch (e) { s.notice = { bad: true, text: e.message }; render(); }
  };
}

// ---- steps 3 and 4: optional ----
function tiktokStep() {
  return `<h2>تيك توك <span class="tag">اختياري</span></h2><p class="lead">لو بتعلن على تيك توك، اربط حسابك. ولو لأ، تخطّى الخطوة دي.</p>
    ${isDone('tiktok') ? '<div class="ok-box">✅ تيك توك متربط.</div>' : '<a class="btn wide" href="app.html#/ai-media-buyer.html#tiktok">اربط تيك توك</a>'}${footer({ optional: true })}`;
}

function teamStep() {
  return `<h2>ضيف فريقك <span class="tag">اختياري</span></h2><p class="lead">ابعت الرابط ده لأي حد شغال معاك. هيعمل حسابه، وإنت توافق عليه وتحدد يشوف إيه.</p>
    ${s.invite ? `<div class="copy"><code id="inviteUrl">${E(s.invite.joinUrl)}</code><button class="btn" id="copyInvite">نسخ</button></div>` : '<div class="note">دعوة الفريق بتكون من صاحب الحساب.</div>'}
    ${footer({ optional: true })}`;
}

function doneStep() {
  const row = (label, key) => `<li><span>${label}</span><span class="${isDone(key) ? 'yes' : 'no'}">${isDone(key) ? '✅ متربط' : 'لسه'}</span></li>`;
  const ready = isDone('meta') && isDone('store');
  return `<div class="done-all"><div class="big">${ready ? '🎉' : '👍'}</div>
    <h2>${ready ? 'كل حاجة جاهزة' : 'تقدر تبدأ، وتكمّل الربط بعدين'}</h2>
    <ul class="summary">${row('إعلانات Meta', 'meta')}${row('متجر Easy Orders', 'store')}${row('تيك توك (اختياري)', 'tiktok')}${row('الفريق (اختياري)', 'team')}</ul>
    <a class="btn wide" href="app.html">ابدأ الشغل</a>
    ${isDone('store') ? '<div class="row" style="justify-content:center"><a class="btn ghost" href="app.html#/easyorders-catalog-sync.html">استورد منتجاتي من Easy Orders</a></div>' : ''}
    <div class="row" style="justify-content:center"><button class="btn ghost" data-go="meta">راجع الخطوات</button></div></div>`;
}

const VIEWS = { meta: metaStep, store: storeStep, tiktok: tiktokStep, team: teamStep, done: doneStep };

function render() {
  $('steps').innerHTML = STEPS.map((x, i) => `<li class="${s.step === x.key ? 'now' : ''} ${isDone(x.key) ? 'done' : ''}"><button data-go="${x.key}"><i>${isDone(x.key) ? '✓' : i + 1}</i>${x.label}</button></li>`).join('');
  const card = $('card'); card.innerHTML = VIEWS[s.step]();
  document.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => go(b.dataset.go); });
  card.querySelector('[data-next]')?.addEventListener('click', next);
  card.querySelector('[data-back]')?.addEventListener('click', () => go(STEPS[STEPS.findIndex((x) => x.key === s.step) - 1].key));
  card.querySelector('[data-change]')?.addEventListener('click', () => { s.changing = true; render(); if (s.step === 'meta' && !s.tree) loadTree().then(render); });
  card.querySelector('[data-reload]')?.addEventListener('click', () => { s.treeError = null; render(); loadTree(true).then(render); });
  if (s.step === 'meta') wireMeta();
  if (s.step === 'store') wireStore();
  const inv = $('copyInvite');
  if (inv) inv.onclick = async () => { try { await navigator.clipboard.writeText($('inviteUrl').textContent); inv.textContent = 'اتنسخ ✓'; } catch { inv.textContent = 'انسخه يدوي'; } };
}

async function init() {
  const q = new URLSearchParams(location.search);
  try { await load(); } catch (e) { $('card').innerHTML = `<div class="err">${E(e.message)}</div>`; return; }
  const me = await get('/api/auth/me', null);
  const name = me?.user?.name || me?.name || '';
  $('hello').textContent = name ? `أهلاً ${name.split(' ')[0]} 👋` : 'أهلاً بيك 👋';
  // start where the work is: the first required step that is not done yet
  s.step = !isDone('meta') ? 'meta' : !isDone('store') ? 'store' : 'done';
  if (q.get('meta')) {
    s.step = 'meta';
    if (q.get('meta') === 'error') s.notice = { bad: true, text: q.get('reason') || 'الربط ما تمّش، جرّب تاني.' };
    history.replaceState(null, '', location.pathname);
  }
  render();
  if (s.meta?.connected && !s.meta.selectedAdAccount) { await loadTree(); if (s.step === 'meta') render(); }
}

init();
