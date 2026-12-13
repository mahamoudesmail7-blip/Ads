// Setup wizard — page controller for setup.html. Everything it shows comes from /api/workspace/* and is the caller's OWN workspace (the server decides which
// one from the signed session). Each service has: a connect button, its state, a connection test, disconnect / reconnect. No credential is ever displayed.
import * as UI from './ui-common.js';
import { api } from './api-client.js';

const E = (s) => UI.escapeHtml(String(s ?? ''));
const $ = (id) => document.getElementById(id);
const badge = (ok, yes, no, optional) => ok ? `<span class="badge green">✅ ${E(yes)}</span>` : `<span class="badge ${optional ? 'gray' : 'red'}">${optional ? '⚪' : '❌'} ${E(no)}</span>`;
let state = null; let invite = null; let hooks = null; let ai = null;

async function init() {
  await UI.renderSidebar('setup');
  await load();
}

async function load() {
  const body = $('setupBody');
  try { state = await api.get('/api/workspace/overview'); }
  catch (e) { body.innerHTML = `<div class="card"><p class="muted">⚠️ ${E(e.message)}</p></div>`; return; }
  invite = null; hooks = null;
  if (state.isOwner && state.multiTenant) {
    invite = await api.get('/api/workspace/team-invite').catch(() => null);
    hooks = await api.get('/api/workspace/webhooks').catch(() => null);
  }
  ai = await api.get('/api/workspace/ai').catch(() => null);
  render(body);
}

const svc = (k) => state.connections[k];

function stepHtml(n, step, inner) {
  return `<div class="card sw-step ${step.done ? 'done' : ''}">
    <div class="sw-num">${step.done ? '✓' : n}</div>
    <div class="sw-body">
      <div class="sw-title">${E(step.title)} ${step.optional ? '<span class="badge gray">اختياري</span>' : ''}</div>
      <div class="sw-detail">${E(step.detail || '')}</div>
      ${inner || ''}
    </div>
  </div>`;
}

function connectionButtons(key, extra = '') {
  return `<div class="sw-actions">${extra}
    <button class="btn secondary small" data-test="${key}">🧪 اختبار الاتصال</button>
    <button class="btn secondary small" data-disc="${key}">🔌 فصل</button>
  </div><div class="sw-msg" id="msg-${key}"></div>`;
}

function render(body) {
  const steps = state.steps; const req = steps.filter((s) => !s.optional); const done = req.filter((s) => s.done).length; const pct = Math.round((done / Math.max(1, req.length)) * 100);
  const by = Object.fromEntries(steps.map((s) => [s.key, s]));
  const meta = svc('meta'), eo = svc('easyorders'), tt = svc('tiktok'), wal = svc('wallets');
  const t = state.team;
  body.innerHTML = `
    ${state.ready ? `<div class="sw-ready">🎉 <b>شركتك جاهزة.</b> الخدمات الأساسية متربطة — تقدر تبدأ تستخدم النظام. <a class="btn small" href="index.html" style="margin-inline-start:8px;">ابدأ الاستخدام</a></div>` : ''}
    <div class="card" style="margin-bottom:14px;">
      <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;"><b>🏢 ${E(state.workspace?.name || '')}</b><span class="faint">الباقة: ${E(state.workspace?.plan || '')}</span></div>
      <div class="sw-progress"><i style="width:${pct}%"></i></div>
      <div class="faint" style="font-size:12px;">${done} من ${req.length} خطوات أساسية خلصت (${pct}%)</div>
    </div>

    ${stepHtml(1, by.company, state.isOwner ? `<div class="sw-actions"><input id="companyName" value="${E(state.workspace?.name || '')}" style="max-width:260px;" maxlength="80" /><button class="btn small" id="btnCompany">💾 حفظ الاسم</button></div><div class="sw-msg" id="msg-company"></div>` : '')}

    ${stepHtml(2, by.easyorders, `
      ${badge(eo.state === 'CONNECTED', 'مربوط', 'غير مربوط')}
      <div class="sw-actions"><a class="btn small" href="store-connections.html">${eo.state === 'CONNECTED' ? '➕ إضافة / تعديل متجر' : '🔗 اربط متجرك'}</a></div>
      ${eo.state === 'CONNECTED' ? connectionButtons('easyorders') : ''}
      ${hooks && hooks.stores?.length ? `<div class="sw-detail" style="margin-top:12px;"><b>رابط الـ Webhook</b> (الصقه في إعدادات Webhooks لكل متجر في Easy Orders عشان الأوردرات توصل تلقائي):
        ${hooks.stores.map((s) => `<div style="margin-top:6px;">${E(s.name)}<br/><span class="sw-code">${E(s.url)}</span> <button class="btn secondary small" data-copy="${E(s.url)}">📋 نسخ</button></div>`).join('')}
        <div class="sw-actions"><button class="btn secondary small" id="btnRotateHook">♻️ غيّر الرابط (لو اتسرّب)</button></div></div>` : ''}`)}

    ${stepHtml(3, by.meta, `
      ${badge(meta.state === 'CONNECTED', 'مربوط', 'غير مربوط')}
      <div class="sw-actions">
        <a class="btn small" href="${E(meta.connectUrl || '/api/meta/connect')}" target="_top">${meta.state === 'CONNECTED' ? '🔄 إعادة الربط' : '🔗 اربط حسابك الإعلاني'}</a>
        <a class="btn secondary small" href="ai-intelligence.html">⚙️ اختيار الحساب الإعلاني</a>
      </div>
      ${meta.state === 'CONNECTED' ? connectionButtons('meta') : ''}
      <div class="sw-detail">حساباتك الإعلانية بتظهر بعد تسجيل الدخول بـ Meta ومنح الصلاحيات — مفيش حاجة بتتعمل على إعلاناتك من غير موافقتك.</div>`)}

    ${stepHtml(4, by.tiktok, `
      ${badge(tt.state === 'CONNECTED', 'مربوط', 'غير مربوط', true)}
      <div class="sw-actions"><a class="btn secondary small" href="ai-media-buyer.html#tiktok">🔗 ${tt.state === 'CONNECTED' ? 'إدارة الربط' : 'اربط TikTok'}</a></div>
      ${tt.state === 'CONNECTED' ? connectionButtons('tiktok') : ''}`)}

    ${stepHtml(5, { title: 'المحافظ والرصيد', done: wal.state === 'CONNECTED', optional: true, detail: wal.detail }, `${badge(wal.state === 'CONNECTED', 'شغّال', 'بعد ربط Meta', true)}`)}

    ${stepHtml(6, by.team, `
      <div class="sw-detail">${t.limit ? `المسموح في باقتك: ${t.limit} مستخدم · ` : ''}الحاليين: ${t.users}${t.pending ? ` · <b>${t.pending} في انتظار موافقتك</b>` : ''}</div>
      ${invite ? `<div class="sw-detail" style="margin-top:8px;">ابعت الرابط ده لموظفك:<br/><span class="sw-code">${E(invite.joinUrl)}</span> <button class="btn secondary small" data-copy="${E(invite.joinUrl)}">📋 نسخ</button></div>
        <div class="sw-actions"><a class="btn small" href="users.html">👥 المستخدمين والصلاحيات</a><button class="btn secondary small" id="btnRotateInvite">♻️ كود جديد</button></div>` : ''}`)}

    ${stepHtml(7, by.products, `<div class="sw-actions">${eo.state === 'CONNECTED' ? '<a class="btn small" href="easyorders-catalog-sync.html">📦 استورد منتجاتك من Easy Orders</a>' : '<span class="faint" style="font-size:12px;">اربط متجرك الأول (الخطوة 2) وبعدها استورد منتجاتك.</span>'}</div>`)}

    ${ai ? `<div class="card" style="margin-top:6px;">
      <div class="section-title" style="margin-top:0;">🤖 الذكاء الاصطناعي (جاهز لشركتك — مش محتاج مفتاح)</div>
      ${ai.enabled === false ? '<div class="badge red">متوقف على مساحة العمل دي — تواصل مع إدارة المنصة</div>' : ''}
      <div class="sw-ai">
        <div>النهارده<b>$${(ai.usage?.today?.costUsd ?? 0).toFixed(2)}</b><span class="faint" style="font-size:11px;">من $${ai.limits?.dailyUsd ?? '—'}</span></div>
        <div>الشهر ده<b>$${(ai.usage?.month?.costUsd ?? 0).toFixed(2)}</b><span class="faint" style="font-size:11px;">من $${ai.limits?.monthlyUsd ?? '—'}</span></div>
        <div>عدد الطلبات<b>${(ai.usage?.month?.calls ?? 0).toLocaleString('en-US')}</b></div>
        <div>Tokens<b>${Math.round(((ai.usage?.month?.inputTokens ?? 0) + (ai.usage?.month?.outputTokens ?? 0)) / 1000).toLocaleString('en-US')}K</b></div>
      </div></div>` : ''}`;
  wire(body);
}

function wire(body) {
  const msg = (k, html) => { const el = $('msg-' + k); if (el) el.innerHTML = html; };
  body.querySelectorAll('[data-copy]').forEach((b) => { b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.copy); UI.toast('تم النسخ', 'success'); } catch { UI.toast('انسخ يدويًا', 'error'); } }; });
  body.querySelectorAll('[data-test]').forEach((b) => { b.onclick = async () => {
    const k = b.dataset.test; msg(k, '<span class="muted">⏳ بنختبر…</span>');
    try { const r = await api.post(`/api/workspace/connections/${k}/test`, {}); msg(k, `<span class="badge ${r.ok ? 'green' : 'red'}">${r.ok ? '✅' : '❌'} ${E(r.message)}</span>${(r.results || []).map((x) => `<div class="faint" style="font-size:12px;">${x.ok ? '✅' : '❌'} ${E(x.name)} — ${E(x.message)}</div>`).join('')}`); }
    catch (e) { msg(k, `<span class="badge red">❌ ${E(e.message)}</span>`); }
  }; });
  body.querySelectorAll('[data-disc]').forEach((b) => { b.onclick = async () => {
    const k = b.dataset.disc; if (!confirm('تفصل الخدمة دي؟ تقدر تربطها تاني في أي وقت. بياناتك المسجّلة قبل كده مش هتتمسح.')) return;
    try { await api.post(`/api/workspace/connections/${k}/disconnect`, {}); UI.toast('اتفصلت', 'success'); await load(); } catch (e) { UI.toast(e.message, 'error'); }
  }; });
  const c = $('btnCompany'); if (c) c.onclick = async () => { try { await api.put('/api/workspace/company', { name: $('companyName').value.trim() }); UI.toast('اتحفظ', 'success'); await load(); } catch (e) { msg('company', `<span class="badge red">${E(e.message)}</span>`); } };
  const ri = $('btnRotateInvite'); if (ri) ri.onclick = async () => { if (!confirm('الكود القديم هيبطل يشتغل. تكمل؟')) return; try { await api.post('/api/workspace/team-invite/rotate', {}); await load(); } catch (e) { UI.toast(e.message, 'error'); } };
  const rh = $('btnRotateHook'); if (rh) rh.onclick = async () => { if (!confirm('الرابط القديم هيبطل يستقبل أوردرات لحد ما تحدّث الجديد في Easy Orders. تكمل؟')) return; try { await api.post('/api/workspace/webhooks/rotate', {}); UI.toast('اتغيّر — حدّث الرابط في Easy Orders', 'success'); await load(); } catch (e) { UI.toast(e.message, 'error'); } };
}

init();
