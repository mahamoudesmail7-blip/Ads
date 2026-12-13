// Platform admin panel — page controller for platform-admin.html. Platform-owner only (the API refuses anyone else). It shows counts and states per customer
// workspace; it never receives or displays a customer's keys, tokens, webhook addresses, join codes, business data or full e-mail address.
import * as UI from './ui-common.js';
import { api } from './api-client.js';

const E = (s) => UI.escapeHtml(String(s ?? ''));
const $ = (id) => document.getElementById(id);
const usd = (n) => `$${(Number(n) || 0).toFixed(2)}`;
const STATUS = { ACTIVE: ['green', 'نشط'], SUSPENDED: ['red', 'موقوف'], PROVISIONING: ['gray', 'قيد التجهيز'] };
let plans = []; let rows = []; let overview = null; let events = []; let open = null; let inv = { invites: [], signupMode: '?' }; let health = null; let errs = { total: 0, rows: [] }; let newLink = null;

async function init() { await UI.renderSidebar('platformadmin'); await load(); }

async function load() {
  const body = $('paBody');
  try {
    [overview, { workspaces: rows }, { plans }, { events }, inv, health, errs] = await Promise.all([api.get('/api/platform/overview'), api.get('/api/platform/workspaces'), api.get('/api/platform/plans'), api.get('/api/platform/events?limit=40'), api.get('/api/platform/invites').catch(() => ({ invites: [], signupMode: '?' })), api.get('/api/platform/health').catch(() => null), api.get('/api/platform/errors').catch(() => ({ total: 0, rows: [] }))]);
  } catch (e) { body.innerHTML = `<div class="card"><p class="muted">⚠️ ${E(e.message)}</p></div>`; return; }
  render(body);
}

function tile(label, value, sub = '') { return `<div class="card" style="padding:12px;"><div class="faint" style="font-size:11.5px;">${E(label)}</div><div style="font-size:20px;font-weight:700;">${E(value)}</div>${sub ? `<div class="faint" style="font-size:11px;">${E(sub)}</div>` : ''}</div>`; }

function editHtml(w) {
  const o = w.overrides || {}; const val = (v) => (v == null ? '' : v);
  return `<tr><td colspan="9"><div class="card" style="margin:6px 0;">
    <div class="pa-edit">
      <div><label>اسم الشركة</label><input id="e-name" value="${E(w.name)}" /></div>
      <div><label>الباقة</label><select id="e-plan">${plans.map((p) => `<option value="${E(p.code)}" ${p.code === w.plan ? 'selected' : ''}>${E(p.name)} — $${p.price_usd}</option>`).join('')}</select></div>
      <div><label>الذكاء الاصطناعي</label><select id="e-ai"><option value="1" ${w.ai.enabled ? 'selected' : ''}>شغّال</option><option value="0" ${!w.ai.enabled ? 'selected' : ''}>متوقف</option></select></div>
      <div><label>حد AI يومي ($) — فاضي = حسب الباقة</label><input id="e-aid" type="number" step="0.1" min="0" value="${val(o.ai_daily_usd)}" /></div>
      <div><label>حد AI شهري ($)</label><input id="e-aim" type="number" step="1" min="0" value="${val(o.ai_monthly_usd)}" /></div>
      <div><label>أقصى مستخدمين</label><input id="e-mu" type="number" min="0" value="${val(o.max_users)}" placeholder="${val(w.limits.maxUsers)}" /></div>
      <div><label>أقصى متاجر</label><input id="e-ms" type="number" min="0" value="${val(o.max_stores)}" placeholder="${val(w.limits.maxStores)}" /></div>
      <div><label>أقصى حسابات إعلانية</label><input id="e-ma" type="number" min="0" value="${val(o.max_ad_accounts)}" placeholder="${val(w.limits.maxAdAccounts)}" /></div>
    </div>
    <div class="pa-edit" style="align-items:end;">
      ${[['sync', 'مزامنة القراءة (Meta/Easy Orders)'], ['internal', 'مهام داخلية (تحليل/تاسكات/إشعارات)'], ['automation', 'أتمتة قد تؤثر على الإعلانات'], ['metaWrites', 'السماح بكتابة Meta']].map(([k, l]) => `<label style="display:flex;gap:6px;align-items:center;font-size:12px;opacity:1;"><input type="checkbox" id="e-f-${k}" ${w.features && w.features[k] ? 'checked' : ''} ${(w.featureLocks || {})[k] ? 'disabled' : ''} style="width:auto;" /> ${l}${(w.featureLocks || {})[k] ? ' <span class="badge gray">🔒 مقفول على مستوى النشر</span>' : ''}</label>`).join('')}
    </div>
    <div class="pa-edit"><div style="grid-column:1/-1;"><label>ملاحظات (داخلية)</label><input id="e-notes" value="${E(w.notes || '')}" /></div></div>
    <div class="sw-actions">
      <button class="btn small" data-save="${w.id}">💾 حفظ</button>
      ${w.status === 'SUSPENDED' ? `<button class="btn secondary small" data-act="ACTIVE" data-id="${w.id}">▶️ تفعيل</button>` : `<button class="btn secondary small" data-act="SUSPENDED" data-id="${w.id}">⏸️ إيقاف</button>`}
      <button class="btn secondary small" data-del="${w.id}" style="color:#e5484d;">🗑️ حذف نهائي</button>
    </div><div class="sw-msg" id="pa-msg"></div></div></td></tr>`;
}

function render(body) {
  const t = overview.totals;
  body.innerHTML = `
    <div class="pa-grid">
      ${tile('العملاء', t.workspaces, `${t.active} نشط · ${t.suspended} موقوف`)}
      ${tile('استهلاك AI الشهر ده', usd(t.aiMonthCostUsd), `${t.aiMonthCalls.toLocaleString('en-US')} طلب`)}
      ${tile('مفتاح OpenAI المركزي', overview.central.openaiConfigured ? '✅ متظبط' : '❌ غير متظبط', 'على السيرفر فقط')}
    </div>
    <div class="card pa-table-wrap">
      <table class="pa-table"><thead><tr><th>الشركة</th><th>المالك</th><th>الباقة</th><th>الحالة</th><th>المستخدمين</th><th>منتجات / أوردرات</th><th>الربط</th><th>AI (اليوم / الشهر)</th><th></th></tr></thead><tbody>
      ${rows.map((w) => { const st = STATUS[w.status] || ['gray', w.status]; return `<tr>
        <td><b>${E(w.name)}</b>${w.isOwnerWorkspace ? ' <span class="badge gray">مساحتك</span>' : ''}<div class="faint" style="font-size:11px;">#${w.id}</div></td>
        <td>${w.owner ? `${E(w.owner.name)}<div class="faint" style="font-size:11px;">${E(w.owner.email)}</div>` : '—'}</td>
        <td>${E(w.plan)}</td><td><span class="badge ${st[0]}">${st[1]}</span></td>
        <td>${w.users ?? '—'}${w.pendingUsers ? ` <span class="badge gray">+${w.pendingUsers} معلّق</span>` : ''}${w.limits?.maxUsers ? `<div class="faint" style="font-size:11px;">من ${w.limits.maxUsers}</div>` : ''}</td>
        <td>${w.products ?? '—'} / ${w.orders ?? '—'}</td>
        <td>${w.services ? `Easy Orders: ${w.services.easyorders}<br/>Meta: ${w.services.metaConnected ? '✅' : '—'}` : '—'}</td>
        <td>${usd(w.ai.todayCostUsd)} / ${usd(w.ai.monthCostUsd)}<div class="faint" style="font-size:11px;">${w.ai.enabled ? 'AI شغّال' : '⛔ AI متوقف'}${w.ai.monthlyUsd != null ? ` · حد ${usd(w.ai.monthlyUsd)}` : ''}</div></td>
        <td><button class="btn secondary small" data-open="${w.id}">${open === w.id ? 'إغلاق' : 'إدارة'}</button></td></tr>${open === w.id ? editHtml(w) : ''}`; }).join('')}
      </tbody></table>
    </div>
    <div class="card" style="margin-top:14px;"><div class="section-title" style="margin-top:0;">🩺 الصحة والأخطاء (آخر 24 ساعة)</div>
      ${health ? `<div class="pa-grid">${tile('قاعدة البيانات', health.database.ok ? `✅ ${health.database.ms}ms` : '❌ لا ترد')}${tile('المجدولات', health.scheduler.enabled ? (health.scheduler.leader ? '✅ هذه النسخة القائد' : '⏸️ مش القائد') : '⏹️ متوقفة (RUN_SCHEDULERS=0)')}${tile('تسجيلات معلّقة', health.signups.pending ?? '—')}${tile('أخطاء السيرفر', errs.total, errs.total ? 'راجع الجدول' : 'مفيش')}</div>` : '<p class="muted">مفيش بيانات صحة.</p>'}
      ${errs.rows.length ? `<table class="pa-table"><tbody>${errs.rows.map((r) => `<tr><td>${r.workspaceId ?? '—'}</td><td><span class="badge red">${E(r.kind)}</span> × ${r.count}</td><td>${E(r.lastMessage)}</td></tr>`).join('')}</tbody></table>` : ''}
    </div>
    <div class="card" style="margin-top:14px;"><div class="section-title" style="margin-top:0;">✉️ دعوات التسجيل <span class="badge ${inv.signupMode === 'invite' ? 'green' : 'red'}">${inv.signupMode === 'invite' ? 'بدعوة فقط' : 'تسجيل مفتوح'}</span></div>
      <div class="pa-edit"><div><label>إيميل (اختياري — يربط الدعوة بإيميل واحد)</label><input id="iv-email" type="email" /></div><div><label>الباقة</label><select id="iv-plan">${plans.map((p) => `<option value="${E(p.code)}">${E(p.name)}</option>`).join('')}</select></div><div><label>صالحة (أيام)</label><input id="iv-ttl" type="number" min="1" max="90" value="14" /></div><div><label>ملاحظة</label><input id="iv-note" /></div></div>
      <div class="sw-actions"><button class="btn small" id="ivCreate">➕ إنشاء دعوة</button></div>
      ${newLink ? `<div class="sw-ready" style="margin-top:10px;">احفظ الرابط دلوقتي (مش هيتعرض تاني):<br/><span class="sw-code">${E(newLink)}</span> <button class="btn secondary small" data-copy="${E(newLink)}">📋 نسخ</button></div>` : ''}
      ${inv.invites.length ? `<table class="pa-table" style="margin-top:10px;"><thead><tr><th>#</th><th>الحالة</th><th>الباقة</th><th>إيميل</th><th>ملاحظة</th><th>تنتهي</th><th></th></tr></thead><tbody>${inv.invites.map((v) => `<tr><td>${v.id}</td><td><span class="badge ${v.status === 'OPEN' ? 'green' : 'gray'}">${E(v.status)}</span></td><td>${E(v.plan)}</td><td>${E(v.email || '—')}</td><td>${E(v.note || '')}</td><td>${new Date(v.expires_at).toLocaleDateString('ar-EG')}</td><td>${v.status === 'OPEN' ? `<button class="btn secondary small" data-revoke="${v.id}">إلغاء</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">مفيش دعوات لسه.</p>'}
    </div>
    <div class="card" style="margin-top:14px;"><div class="section-title" style="margin-top:0;">📜 آخر الأحداث</div>
      ${events.length ? `<table class="pa-table"><tbody>${events.map((e) => `<tr><td class="faint" style="white-space:nowrap;">${new Date(e.created_at).toLocaleString('ar-EG')}</td><td>${e.workspace_id ?? '—'}</td><td><span class="badge ${e.level === 'warn' ? 'red' : 'gray'}">${E(e.kind)}</span></td><td>${E(e.message)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">مفيش أحداث لسه.</p>'}
    </div>`;
  wire(body);
}

function wire(body) {
  const ivc = $('ivCreate'); if (ivc) ivc.onclick = async () => { try { const r = await fetch('/api/platform/invites', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: $('iv-email').value.trim() || null, plan: $('iv-plan').value, ttlDays: Number($('iv-ttl').value) || 14, note: $('iv-note').value.trim() || null }) }); const j = await r.json(); if (!r.ok) throw new Error(j.message || 'خطأ'); newLink = j.link; await load(); } catch (e) { UI.toast(e.message, 'error'); } };
  body.querySelectorAll('[data-revoke]').forEach((b) => { b.onclick = async () => { if (!confirm('تلغي الدعوة دي؟')) return; await fetch('/api/platform/invites/' + b.dataset.revoke, { method: 'DELETE', credentials: 'include' }); newLink = null; await load(); }; });
  body.querySelectorAll('[data-copy]').forEach((b) => { b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.copy); UI.toast('تم النسخ', 'success'); } catch { UI.toast('انسخ يدويًا', 'error'); } }; });
  const msg = (h) => { const m = $('pa-msg'); if (m) m.innerHTML = h; };
  body.querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => { open = open === Number(b.dataset.open) ? null : Number(b.dataset.open); render($('paBody')); }; });
  const num = (id) => { const v = ($(id)?.value ?? '').trim(); return v === '' ? null : Number(v); };
  body.querySelectorAll('[data-save]').forEach((b) => { b.onclick = async () => {
    try { await patch(Number(b.dataset.save), { name: $('e-name').value.trim(), plan: $('e-plan').value, ai_enabled: $('e-ai').value === '1', ai_daily_usd: num('e-aid'), ai_monthly_usd: num('e-aim'), max_users: num('e-mu'), max_stores: num('e-ms'), max_ad_accounts: num('e-ma'), notes: $('e-notes').value.trim(), features: { sync: $('e-f-sync').checked, internal: $('e-f-internal').checked, automation: $('e-f-automation').checked, metaWrites: $('e-f-metaWrites').checked } }); UI.toast('اتحفظ', 'success'); await load(); }
    catch (e) { msg(`<span class="badge red">${E(e.message)}</span>`); }
  }; });
  body.querySelectorAll('[data-act]').forEach((b) => { b.onclick = async () => {
    const st = b.dataset.act; if (!confirm(st === 'SUSPENDED' ? 'توقف الشركة دي؟ المستخدمين هيتفصلوا فورًا والـ Webhook هيقف.' : 'تفعّل الشركة؟')) return;
    try { await patch(Number(b.dataset.id), { status: st }); UI.toast('تم', 'success'); await load(); } catch (e) { msg(`<span class="badge red">${E(e.message)}</span>`); }
  }; });
  body.querySelectorAll('[data-del]').forEach((b) => { b.onclick = async () => {
    const w = rows.find((r) => r.id === Number(b.dataset.del)); const typed = prompt(`الحذف نهائي ومفيش رجوع — كل بيانات "${w.name}" هتتمسح.\nللتأكيد اكتب اسم الشركة بالظبط:`);
    if (typed === null) return; if (typed !== w.name) { UI.toast('الاسم مش مطابق — اتلغى', 'error'); return; }
    try { await del(w.id, `DELETE ${w.name}`); UI.toast('اتحذف', 'success'); open = null; await load(); } catch (e) { msg(`<span class="badge red">${E(e.message)}</span>`); }
  }; });
}

async function patch(id, body) {
  const r = await fetch(`/api/platform/workspaces/${id}`, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.message || `خطأ ${r.status}`); return j;
}
async function del(id, confirmText) {
  const r = await fetch(`/api/platform/workspaces/${id}`, { method: 'DELETE', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: confirmText }) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.message || `خطأ ${r.status}`); return j;
}
init();
