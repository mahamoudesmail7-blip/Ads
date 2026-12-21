// AMB «AI Social Media» — connect the Pages, control each Page on its own, plan + preview + edit the content, switch automatic publishing on/off, follow the results.
// Safe by default: the mode is SIMULATION (a dry run that sends NOTHING to Meta) until the server's LIVE gate AND the owner's switch are both on.
import { api } from './api-client.js';
import { mountCampaigns } from './amb-social-campaigns.js';

const B = '/api/social';
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FN = [['post', 'بوست'], ['photo', 'صورة'], ['video', 'فيديو'], ['story', 'Story'], ['reel', 'Reel']];
const KIND = { post: 'بوست', story: 'استوري', reel: 'Reel' };
const ST = { READY_UNTESTED: ['جاهز — لسه ماتجرّبش', 'warn'], NEEDS_PERMISSION: ['ناقص صلاحية', 'bad'], NO_ROLE: ['مفيش صلاحية على الصفحة', 'bad'], NO_PAGE_TOKEN: ['مفيش توكن للصفحة', 'bad'], UNAVAILABLE: ['مش متاحة', 'bad'] };
const IST = { PLANNED: ['مجدول', ''], NEEDS_MEDIA: ['محتاج ميديا', 'warn'], EXCLUDED: ['مستبعد', ''], PUBLISHING: ['بيتنشر…', 'warn'], PUBLISHED: ['اتنشر ✓', 'ok'], SIMULATED: ['محاكاة ✓', 'ok'], FAILED: ['فشل', 'bad'], SKIPPED: ['اتخطّى', 'warn'], UNKNOWN: ['مش معروف — راجع الصفحة', 'bad'] };
const EDITABLE = new Set(['PLANNED', 'NEEDS_MEDIA', 'EXCLUDED', 'SKIPPED', 'FAILED']);
const TABS = [['overview', 'النظرة العامة'], ['pages', 'الصفحات والربط'], ['content', 'المحتوى والخطة'], ['products', 'المنتجات والعروض'], ['campaigns', 'حملات نشر المنتجات'], ['results', 'النتائج']];
const fmt = (iso) => { try { return new Date(iso).toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' }); } catch { return iso || '—'; } };
const chip = (t, k = '') => `<span class="so-chip ${k}">${esc(t)}</span>`;

export async function mountSocial(panel, opts = {}) {
  const toast = opts.toast || (() => {});
  const S = { tab: 'overview', st: null, ov: null, cfg: null, limits: null, items: null, products: null, results: null, range: 'today', fPage: '', fStatus: '', busy: false, msg: null, openPage: null };
  panel.classList.add('so');
  panel.innerHTML = '<div class="so-card"><div class="so-cbody"><b>بجهّز قسم AI Social Media…</b></div></div>';
  const say = (text, kind = 'ok') => { S.msg = { text, kind }; };
  const guard = async (label, fn) => { if (S.busy) return; S.busy = true; say(label, 'warn'); render(); try { const r = await fn(); S.busy = false; return r; } catch (e) { S.busy = false; say(e.message || 'حصل خطأ', 'bad'); render(); } };

  async function loadBase() {
    const [st, ov, c] = await Promise.all([api.get(`${B}/status`).catch((e) => { say(e.message, 'bad'); return null; }), api.get(`${B}/overview`).catch(() => null), api.get(`${B}/config`).catch(() => null)]);
    S.st = st; S.ov = ov; S.cfg = c?.config || null; S.limits = c?.limits || null;
  }
  async function loadTab() {
    if (S.tab === 'content') { const today = new Date(); const to = new Date(today.getTime() + (S.range === 'week' ? 6 : 0) * 86400000); const f = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
      S.items = await api.get(`${B}/items`, { from: f(today), to: f(to), ...(S.fPage ? { pageId: S.fPage } : {}), ...(S.fStatus ? { status: S.fStatus } : {}) }).catch((e) => { say(e.message, 'bad'); return { items: [] }; }); }
    if (S.tab === 'pages') S.storage = await api.get(`${B}/storage`).catch(() => null);
    if (S.tab === 'products' && !S.products) S.products = (await api.get(`${B}/products`).catch(() => ({ products: [] }))).products;
    if (S.tab === 'results') S.results = await api.get(`${B}/results`, { days: 7 }).catch(() => null);
  }
  async function refresh() { await loadBase(); await loadTab(); render(); }

  // ------------------------------------------------------------------ rendering
  const msgBox = () => (S.msg ? `<div class="so-msg ${S.msg.kind}">${esc(S.msg.text)}</div>` : '');
  function header() {
    const st = S.st; const on = !!S.ov?.config?.enabled; const mode = S.ov?.config?.mode || 'SIMULATION';
    return `<div class="so-head"><div><div class="so-title"><span class="so-logo">f</span>AI Social Media</div><div class="so-sub">نشر تلقائي على صفحات الفيسبوك — بوستات واستوري وReels بالمصري، من منتجاتك وكرياتيفاتك.</div></div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">${chip(mode === 'LIVE' ? 'نشر حقيقي' : 'وضع المحاكاة (مفيش نشر فعلي)', mode === 'LIVE' ? 'bad' : 'warn')}
      <button class="so-btn ${on ? '' : 'primary'}" data-act="auto" ${S.busy || !st?.connected ? 'disabled' : ''}>${on ? '⏸ إيقاف النشر الأوتوماتيك' : '▶ تشغيل النشر الأوتوماتيك'}</button></div></div>
      <div class="so-tabs">${TABS.map(([k, l]) => `<button class="so-tab ${S.tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}</div>`;
  }
  function overview() {
    const o = S.ov; if (!o) return '<div class="so-msg bad">مش قادر أقرأ الحالة.</div>';
    const t = o.today.byStatus; const n = (k) => t[k] || 0;
    const alerts = (o.alerts || []).map((a) => `<div class="so-msg ${a.severity === 'error' ? 'bad' : a.severity === 'info' ? '' : 'warn'}" style="display:flex;justify-content:space-between;gap:8px;"><span>${esc(a.message)}${a.count > 1 ? ` (×${a.count})` : ''}</span>${a.campaignId ? `<button class="so-btn sm primary" data-gocamp>افتح حملات النشر</button>` : ''}<button class="so-btn sm" data-ack="${esc(a.id)}">تمام</button></div>`).join('');
    return `<div class="so-card"><div class="so-chead"><span>النهارده (${esc(o.today.date)})</span><small>آخر دورة: ${o.lastTickAt ? esc(fmt(o.lastTickAt)) : 'لسه'}</small></div><div class="so-cbody"><div class="so-grid">
      <div class="so-kv">كل المحتوى<b>${o.today.total}</b></div><div class="so-kv">مجدول<b>${n('PLANNED')}</b></div><div class="so-kv">اتنشر<b>${n('PUBLISHED')}</b></div><div class="so-kv">محاكاة<b>${n('SIMULATED')}</b></div><div class="so-kv">فشل / مش معروف<b>${n('FAILED') + n('UNKNOWN')}</b></div><div class="so-kv">الأسبوع الجاي<b>${o.week.total}</b></div></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;"><button class="so-btn primary" data-plan="1" ${S.busy ? 'disabled' : ''}>جهّز خطة اليوم</button><button class="so-btn" data-plan="7" ${S.busy ? 'disabled' : ''}>جهّز خطة الأسبوع</button><button class="so-btn" data-act="tick" ${S.busy ? 'disabled' : ''}>شغّل دورة دلوقتي</button></div>
      ${o.aiConfigured ? '' : '<div class="so-msg warn">الذكاء الاصطناعي مش متاح دلوقتي (مفتاح أو رصيد OpenAI) — بنكتب بقوالب مصرية جاهزة لحد ما يرجع.</div>'}
      ${o.throttle?.coolingDown ? `<div class="so-msg warn">ميتا طلبت نهدّى (${esc(o.throttle.reason)}) — النشر مستني. الإعلانات مش متأثرة.</div>` : ''}
      ${o.config.mode === 'SIMULATION' ? `<div class="so-msg">وضع المحاكاة: بنجهّز الخطة وبنعمل «نشر تجريبي» بيبني الطلبات بس — <b>مفيش حاجة بتتبعت لفيسبوك</b>. ${o.liveAllowed ? '' : 'النشر الحقيقي لسه مقفول على السيرفر.'}</div>` : ''}</div></div>
      ${alerts ? `<div class="so-card"><div class="so-chead"><span>التنبيهات</span><button class="so-btn sm" data-ackall="1">تمام للكل</button></div><div class="so-cbody">${alerts}</div></div>` : ''}`;
  }

  function connection() {
    const st = S.st; if (!st) return '<div class="so-card"><div class="so-cbody">مش قادر أقرأ حالة الربط.</div></div>'; const c = st.connection;
    const last = st.last ? (st.last.ok ? `<div class="so-msg ok">✅ آخر ربط: ${st.last.pages} صفحة${st.last.missingScopes?.length ? ' — ناقص صلاحيات: ' + esc(st.last.missingScopes.join('، ')) : ''}.</div>` : `<div class="so-msg bad">❌ الربط فشل: ${esc(st.last.message)}</div>`) : '';
    const setup = !st.connected ? `<div class="so-card"><div class="so-chead">قبل ما تدوس «ربط صفحات الفيسبوك»</div><div class="so-cbody"><ol><li>في Meta Developers (التطبيق Ads) ← Facebook Login for Business ← Settings: ضيف العنوان ده في <b>Valid OAuth Redirect URIs</b>:<br>${st.redirectUri ? `<span class="so-code">${esc(st.redirectUri)}</span>` : chip('مش متحدد — اضبط BACKEND_URL أو META_SOCIAL_REDIRECT_URI', 'bad')}</li><li>الـ Configuration: <span class="so-code">${esc(st.configId)}</span> (Page Publishing).</li><li>ادخل بنفس حساب صاحب الصفحات واختار <b>كل الصفحات</b>.</li></ol></div></div>` : '';
    const info = st.connected && c ? `<div class="so-card"><div class="so-chead"><span>حالة الربط ${chip('متصل', 'ok')}</span><small>آخر ربط: ${esc(fmt(c.connectedAt))}</small></div><div class="so-cbody"><div class="so-grid"><div class="so-kv">نوع التوكن<b>${esc(c.tokenType || '—')}</b></div><div class="so-kv">الصلاحية<b>${c.neverExpires ? 'مفتوحة المدة' : esc(fmt(c.expiresAt))}</b></div><div class="so-kv">الصفحات<b>${st.pages.length}</b></div><div class="so-kv">آخر 4 من التوكن<b dir="ltr">…${esc(c.tokenLast4 || '')}</b></div></div>
      ${c.pagesPending ? `<div class="so-msg warn">الربط اتحفظ ✅ — بس جلب قايمة الصفحات متأجّل لأن ميتا مشغولة دلوقتي (الإعلانات مش متأثرة). هيتجرّب لوحده كل 15 دقيقة، أو دوس «جلب الصفحات الآن» بعد شوية. <button class="so-btn sm" data-act="refreshpages" ${S.busy ? 'disabled' : ''}>جلب الصفحات الآن</button></div>` : ''}<div>${st.required.map((s) => chip(s, c.scopes.includes(s) ? 'ok' : 'bad')).join(' ')}</div>${c.missingScopes.length ? `<div class="so-msg bad">ناقص صلاحيات: ${esc(c.missingScopes.join('، '))} — اعمل «إعادة ربط» ووافق عليها.</div>` : ''}
      ${st.lastCheck ? `<small>آخر فحص: ${esc(fmt(st.lastCheck.at))} — ${st.lastCheck.checked} صفحة${st.lastCheck.stoppedBy ? ' — اتوقف: ' + esc(st.lastCheck.stoppedBy) : ''}</small>` : ''}</div></div>` : '';
    return `${last}${setup}<div style="display:flex;gap:8px;flex-wrap:wrap;"><a class="so-btn primary" target="_top" href="${B}/connect${st.connected ? '?reauth=1' : ''}">${st.connected ? 'إعادة ربط صفحات الفيسبوك' : 'ربط صفحات الفيسبوك'}</a><a class="so-btn" target="_top" href="${B}/connect?mode=user${st.connected ? '&reauth=1' : ''}" title="لو الربط العادي بيطلّع خطأ (مثلًا WhatsApp)">ربط بديل (حساب فيسبوك عادي)</a>${st.connected ? `<button class="so-btn" data-act="refreshpages" ${S.busy ? 'disabled' : ''}>تحديث قايمة الصفحات</button><button class="so-btn" data-act="verify" ${S.busy ? 'disabled' : ''}>فحص كل الصفحات</button><button class="so-btn" data-act="disconnect">فصل ربط النشر</button>` : ''}</div>${info}`;
  }
  function pageCard(p) {
    const c = (S.cfg?.pages || {})[p.id] || { enabled: false, counts: { post: 2, story: 2, reel: 0 }, times: { post: [], story: [], reel: [] }, productIds: [] };
    const cap = ST[p.capability] || [p.capability, '']; const open = S.openPage === p.id; const lim = S.limits || { post: 10, story: 10, reel: 5 };
    const fns = FN.map(([k, l]) => { const f = p.functions[k]; const s = ST[f.status] || [f.status, '']; return `<span class="so-chip ${s[1]}" title="${esc(f.why)}">${l}</span>`; }).join('');
    const body = open ? `<div class="so-cbody" style="border-top:1px solid var(--so-border)"><div class="so-grid">${['post', 'story', 'reel'].map((k) => `<label class="so-f"><span>${KIND[k]} يوميًا (0–${lim[k]})</span><input class="so-in" type="number" min="0" max="${lim[k]}" data-pc="${esc(p.id)}" data-k="${k}" value="${c.counts[k]}"></label><label class="so-f"><span>مواعيد ${KIND[k]} (اختياري، مثال 10:00, 19:30)</span><input class="so-in" dir="ltr" data-pt="${esc(p.id)}" data-k="${k}" value="${esc((c.times[k] || []).join(', '))}" placeholder="تلقائي"></label>`).join('')}</div>
      <label class="so-f"><span>منتجات الصفحة (فاضي = كل المنتجات المتاحة)</span><select class="so-in" multiple size="6" data-pp="${esc(p.id)}">${(S.products || []).map((x) => `<option value="${x.id}" ${c.productIds.includes(x.id) ? 'selected' : ''} ${x.eligible ? '' : 'disabled'}>${esc(x.name)}${x.eligible ? '' : ' (نفد/مستبعد)'}</option>`).join('')}</select></label>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end;"><button class="so-btn primary sm" data-savepage="${esc(p.id)}" ${S.busy ? 'disabled' : ''}>حفظ إعدادات الصفحة</button> <button class="so-btn sm" data-deep="${esc(p.id)}" ${S.busy || !p.hasToken ? 'disabled' : ''}>فحص معمّق</button></div>
      <div class="so-card" style="margin:0"><div class="so-cbody"><b>تجربة نشر: بوست + استوري + Reel</b><small>بتتبعت للصفحة دي بس، لمنتج واحد. ${S.ov?.config?.mode === 'LIVE' ? '<b>الوضع «نشر حقيقي» — هتتنشر فعلًا على الصفحة.</b>' : 'الوضع «محاكاة» — بيبني الطلبات ويجهّز صورة الاستوري ومفيش حاجة بتتبعت لفيسبوك.'}</small><div style="display:flex;gap:8px;flex-wrap:wrap;"><select class="so-in" style="max-width:320px" data-trialprod="${esc(p.id)}"><option value="">اختار منتج…</option>${(S.products || []).filter((x) => x.eligible).map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select><button class="so-btn sm" data-trial="${esc(p.id)}" ${S.busy ? 'disabled' : ''}>جرّب</button></div></div></div></div></div>` : '';
    return `<div class="so-card"><div class="so-chead"><span><label style="cursor:pointer"><input type="checkbox" data-en="${esc(p.id)}" ${c.enabled ? 'checked' : ''} ${p.hasToken ? '' : 'disabled'}> <b>${esc(p.name)}</b></label> ${chip(cap[0], cap[1])}</span>
      <span style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;"><span class="so-fn">${fns}</span><small>${c.enabled ? `${c.counts.post} بوست · ${c.counts.story} استوري · ${c.counts.reel} Reel` : 'متوقفة'}</small><button class="so-btn sm" data-open="${esc(p.id)}">${open ? 'إغلاق' : 'التحكم'}</button></span></div>${body}</div>`;
  }
  function storageCard() {
    const g = S.storage; if (!g) return '';
    const ok = g.configured; const lc = g.lastCheck;
    const chipK = !ok ? chip('مش متوصّل', 'bad') : lc ? (lc.ok ? chip('متوصّل ✓', 'ok') : chip('الفحص فشل', 'bad')) : chip('مظبوط — لسه ماتفحصش', 'warn');
    return `<div class="so-card"><div class="so-chead"><span>تخزين الفيديوهات (Cloudflare R2) ${chipK}${g.test ? ' ' + chip('تجريبي', 'warn') : ''}</span><small>خاص · لينكات مؤقتة · بيانات الفيديو بس في Neon</small></div><div class="so-cbody">
      ${ok ? `<div>Bucket: <b>${esc(g.bucket)}</b> · ${esc(g.endpointHost || '')} · الحد الأقصى للفيديو ${g.maxVideoMb} ميجا${lc ? ` · آخر فحص: ${esc(fmt(lc.at))} (${lc.ms}ms)${lc.ok ? '' : ' — ' + esc(lc.error || '')}` : ''}</div>` : `<div class="so-msg bad">التخزين مش متوصّل — <b>رفع الفيديوهات الجديدة متوقف</b> (مش بنخزّنها في Neon). الفيديوهات القديمة الموجودة في Neon شغالة عادي.<br>ناقص على السيرفر: <code>${esc((g.missing || []).join(' · ') || '—')}</code></div>`}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;"><button class="so-btn sm primary" data-act="storcheck" ${ok && !S.busy ? '' : 'disabled'}>فحص الاتصال (بيكتب ملف صغير ويمسحه)</button></div>
      <details style="margin-top:10px;"><summary>إعداد CORS المطلوب على الـ Bucket (للرفع المباشر من المتصفح)</summary><pre dir="ltr" style="white-space:pre-wrap;font-size:12px;">${esc(g.corsHint || '')}</pre></details></div></div>`;
  }
  function pagesTab() { return `${storageCard()}${connection()}${S.st?.connected ? S.st.pages.map(pageCard).join('') : ''}`; }

  function itemCard(i) {
    const s = IST[i.status] || [i.status, '']; const editable = EDITABLE.has(i.status);
    const mUrl = i.media?.url ? (i.media.url.startsWith('blob:') ? `${B}/blob?ref=${encodeURIComponent(i.media.url)}` : i.media.url) : '';
    const media = i.media?.url ? (i.media.type === 'image' ? `<img src="${esc(mUrl)}" alt="" style="width:84px;height:84px;object-fit:cover;border-radius:10px;" loading="lazy">` : `<div class="so-kv" style="width:84px;text-align:center;">🎬<b>فيديو</b></div>`) : `<div class="so-kv" style="width:84px;text-align:center;">${i.kind === 'post' ? 'نص بس' : '—'}</div>`;
    const m = i.metrics ? `<small>👍 ${i.metrics.reactions} · 💬 ${i.metrics.comments} · ↗ ${i.metrics.shares}</small>` : '';
    const acts = `${editable && i.status !== 'EXCLUDED' ? `<button class="so-btn sm primary" data-isave="${esc(i.id)}">حفظ التعديل</button><button class="so-btn sm" data-iregen="${esc(i.id)}">أعد الكتابة</button><button class="so-btn sm" data-iex="${esc(i.id)}">استبعد</button>` : ''}${['EXCLUDED', 'SKIPPED', 'FAILED'].includes(i.status) ? `<button class="so-btn sm" data-irest="${esc(i.id)}">استرجاع</button>` : ''}${['PLANNED', 'FAILED', 'SKIPPED'].includes(i.status) ? `<button class="so-btn sm" data-ipub="${esc(i.id)}">${S.ov?.config?.mode === 'LIVE' ? 'انشر دلوقتي' : 'جرّب النشر (محاكاة)'}</button>` : ''}${i.status === 'UNKNOWN' ? `<button class="so-btn sm" data-iconf="${esc(i.id)}|published">اتنشر فعلًا</button><button class="so-btn sm" data-iconf="${esc(i.id)}|retry">أعد المحاولة</button><button class="so-btn sm" data-iconf="${esc(i.id)}|drop">شيله</button>` : ''}`;
    return `<div class="so-card" data-item="${esc(i.id)}"><div class="so-cbody" style="grid-template-columns:auto 1fr;align-items:start;"><div>${media}</div><div style="display:grid;gap:8px;">
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;"><b>${esc(i.time)}</b>${chip(KIND[i.kind])}${chip(i.pageName)}${chip(i.productName)}${chip(s[0], s[1])}${i.source ? chip(i.source === 'AI' ? 'AI' : i.source === 'MANUAL' ? 'معدّل' : 'قالب') : ''}</div>
      ${i.kind === 'story' ? '<small>📝 نص الاستوري بيتكتب على الصورة نفسها (فيسبوك مبيعرضش نص لوحده مع الاستوري).</small>' : ''}${editable ? `<textarea class="so-in" rows="3" data-itext="${esc(i.id)}">${esc(i.text)}</textarea><div style="display:flex;gap:8px;align-items:center;"><small>الوقت</small><input class="so-in" style="max-width:110px" dir="ltr" data-itime="${esc(i.id)}" value="${esc(i.time)}"></div>` : `<div style="white-space:pre-wrap;font-size:13.5px;line-height:1.8;">${esc(i.text)}</div>`}
      ${i.note ? `<small>${esc(i.note)}</small>` : ''}${i.error ? `<div class="so-msg bad">${esc(i.error)}</div>` : ''}${i.requests ? `<small>اتبنى ${i.requests.length} طلب لميتا${i.composed ? ' + صورة الاستوري بالنص عليها' : ''} (محاكاة — مفيش حاجة اتبعتت).</small>` : ''}${m}
      <div style="display:flex;gap:6px;flex-wrap:wrap;">${acts}</div></div></div></div>`;
  }
  function contentTab() {
    const pages = S.st?.pages || []; const items = S.items?.items || [];
    return `<div class="so-card"><div class="so-cbody" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));align-items:end;">
      <label class="so-f"><span>المدى</span><select class="so-in" data-f="range"><option value="today" ${S.range === 'today' ? 'selected' : ''}>النهارده</option><option value="week" ${S.range === 'week' ? 'selected' : ''}>7 أيام</option></select></label>
      <label class="so-f"><span>الصفحة</span><select class="so-in" data-f="page"><option value="">الكل</option>${pages.map((p) => `<option value="${esc(p.id)}" ${S.fPage === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      <label class="so-f"><span>الحالة</span><select class="so-in" data-f="status"><option value="">الكل</option>${Object.entries(IST).map(([k, v]) => `<option value="${k}" ${S.fStatus === k ? 'selected' : ''}>${v[0]}</option>`).join('')}</select></label>
      <div style="display:flex;gap:6px;"><button class="so-btn primary sm" data-plan="1">خطة اليوم</button><button class="so-btn sm" data-plan="7">خطة الأسبوع</button></div></div></div>
      ${items.length ? items.map(itemCard).join('') : '<div class="so-card"><div class="so-cbody">مفيش محتوى في المدى ده. دوس «خطة اليوم» أو «خطة الأسبوع» (لازم صفحة متفعّلة).</div></div>'}`;
  }
  function productsTab() {
    const rows = (S.products || []).map((p) => `<tr><td><b>${esc(p.name)}</b></td><td>${p.price ?? '—'}</td><td>${chip(p.stockState === 'OUT' ? 'نفد' : p.stockState === 'LOW' ? 'قليل' : p.stockState === 'UNKNOWN' ? 'غير متتبّع' : 'متاح', p.stockState === 'OUT' ? 'bad' : p.stockState === 'LOW' ? 'warn' : 'ok')} ${p.stock ?? ''}</td>
      <td><input class="so-in" data-po="${p.id}" value="${esc(p.offer)}" placeholder="عرض حقيقي بس (اختياري)"></td><td><input class="so-in" dir="ltr" data-pl="${p.id}" value="${esc(p.link)}" placeholder="https://… لينك الطلب"></td><td><label><input type="checkbox" data-px="${p.id}" ${p.excluded ? 'checked' : ''}> استبعد</label></td><td><button class="so-btn sm" data-psave="${p.id}">حفظ</button></td></tr>`).join('');
    return `<div class="so-card"><div class="so-chead">المنتجات (السعر والمخزون من السيستم — العرض بتكتبه إنت)</div><div class="so-cbody" style="overflow:auto;"><table class="so-tbl"><thead><tr><th>المنتج</th><th>السعر</th><th>المخزون</th><th>العرض</th><th>لينك</th><th></th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="7">مفيش منتجات.</td></tr>'}</tbody></table><small>المنتج اللي مخزونه صفر بيتوقف نشره تلقائيًا، والذكاء الاصطناعي مبيكتبش سعر أو خصم مش مسجّل هنا.</small></div></div>`;
  }
  function resultsTab() {
    const r = S.results; if (!r) return '<div class="so-card"><div class="so-cbody">مفيش نتائج.</div></div>';
    const rows = r.pages.map((p) => `<tr><td><b>${esc(p.pageName)}</b></td><td>${p.published}</td><td>${p.simulated}</td><td>${p.failed}</td><td>${p.skipped}</td><td>👍 ${p.reactions} · 💬 ${p.comments} · ↗ ${p.shares}</td></tr>`).join('');
    const top = r.top.map((t) => `<tr><td>${esc(t.pageName)}</td><td>${esc(t.productName)}</td><td>${esc(t.text)}</td><td>${t.score}</td></tr>`).join('');
    const errs = r.errors.map((e) => `<tr><td>${esc(e.date)}</td><td>${esc(e.pageName)}</td><td>${esc(e.productName)}</td><td>${esc(e.error || '')}</td></tr>`).join('');
    return `<div class="so-card"><div class="so-chead">آخر ${r.days} أيام — اتنشر ${r.byKind.post} بوست · ${r.byKind.story} استوري · ${r.byKind.reel} Reel</div><div class="so-cbody" style="overflow:auto;"><table class="so-tbl"><thead><tr><th>الصفحة</th><th>اتنشر</th><th>محاكاة</th><th>فشل</th><th>اتخطّى</th><th>التفاعل</th></tr></thead><tbody>${rows || '<tr><td colspan="6">لسه مفيش.</td></tr>'}</tbody></table></div></div>
      ${top ? `<div class="so-card"><div class="so-chead">أحسن بوستات</div><div class="so-cbody" style="overflow:auto;"><table class="so-tbl"><tbody>${top}</tbody></table></div></div>` : ''}${errs ? `<div class="so-card"><div class="so-chead">الأخطاء</div><div class="so-cbody" style="overflow:auto;"><table class="so-tbl"><tbody>${errs}</tbody></table></div></div>` : ''}<small>التفاعل بيتجمع للبوستات والصور والفيديو العادي. الاستوري والـ Reels محتاجين صلاحية إحصائيات إضافية.</small>`;
  }

  function render() {
    const body = S.tab === 'campaigns' ? '<div data-camphost></div>' : { overview, pages: pagesTab, content: contentTab, products: productsTab, results: resultsTab }[S.tab]();
    panel.innerHTML = `${S.tab === 'campaigns' ? header() : header() + msgBox()}${body}`; wire();
    if (S.tab === 'campaigns') { // the campaigns tab keeps its own state: one persistent element that is moved into the page (not rebuilt) on every render
      if (!S.campEl) { S.campEl = document.createElement('div'); S.camp = mountCampaigns(S.campEl, { pages: () => S.st?.pages || [], goTab: async (t) => { S.tab = t; S.msg = null; if (t === 'pages' && !S.products) S.products = (await api.get(`${B}/products`).catch(() => ({ products: [] }))).products; await loadTab(); render(); } }); } else S.camp?.refresh?.();
      panel.querySelector('[data-camphost]')?.appendChild(S.campEl);
    }
  }

  // ------------------------------------------------------------------ wiring
  const $$ = (sel, fn) => panel.querySelectorAll(sel).forEach(fn);
  function wire() {
    $$('[data-tab]', (b) => b.addEventListener('click', async () => { S.tab = b.dataset.tab; S.msg = null; if (S.tab === 'pages' && !S.products) S.products = (await api.get(`${B}/products`).catch(() => ({ products: [] }))).products; await loadTab(); render(); }));
    panel.querySelector('[data-act="storcheck"]')?.addEventListener('click', () => guard('بفحص التخزين…', async () => { S.storage = await api.post(`${B}/storage/check`, {}); say(S.storage.lastCheck?.ok ? 'التخزين شغال ✅ (كتابة وقراءة ولينك مؤقت).' : `الفحص فشل: ${S.storage.lastCheck?.error || ''}`, S.storage.lastCheck?.ok ? 'ok' : 'bad'); render(); }));
    panel.querySelector('[data-act="auto"]')?.addEventListener('click', () => guard('بغيّر حالة النشر الأوتوماتيك…', async () => { const on = !S.ov.config.enabled; await api.post(`${B}/automation`, { enabled: on }); say(on ? 'النشر الأوتوماتيك اشتغل (محاكاة لو الوضع محاكاة).' : 'النشر الأوتوماتيك اتوقف.'); await refresh(); }));
    $$('[data-plan]', (b) => b.addEventListener('click', () => guard('بجهّز الخطة (بيكتب المحتوى بالمصري)…', async () => { const r = await api.post(`${B}/plan`, { days: Number(b.dataset.plan) }); say(`اتجهّز ${r.created} عنصر${r.notes?.length ? ' — ' + r.notes.join(' | ') : ''}`, r.created ? 'ok' : 'warn'); await refresh(); })));
    panel.querySelector('[data-act="tick"]')?.addEventListener('click', () => guard('بشغّل دورة…', async () => { const r = await api.post(`${B}/tick`, {}); say(`الدورة خلصت: ${r.planned || 0} اتخطط · ${r.simulated || 0} محاكاة · ${r.published || 0} اتنشر${r.skipped ? ' — ' + r.skipped : ''}`); await refresh(); }));
    $$('[data-gocamp]', (b) => b.addEventListener('click', () => { S.tab = 'campaigns'; S.msg = null; render(); }));
    $$('[data-ack]', (b) => b.addEventListener('click', async () => { await api.post(`${B}/alerts/ack`, { id: b.dataset.ack }).catch(() => {}); await refresh(); }));
    panel.querySelector('[data-ackall]')?.addEventListener('click', async () => { await api.post(`${B}/alerts/ack`, { all: true }).catch(() => {}); await refresh(); });
    panel.querySelector('[data-act="verify"]')?.addEventListener('click', () => guard('بفحص الصفحات (قراءة بس)…', async () => { const r = await api.post(`${B}/verify`, { deep: false }); say(r.stoppedBy ? `الفحص وقف: ${r.stoppedBy}` : `تم فحص ${r.checked} صفحة (قراءة بس).`, r.stoppedBy ? 'warn' : 'ok'); await refresh(); }));
    $$('[data-deep]', (b) => b.addEventListener('click', () => guard('بفحص الصفحة بعمق…', async () => { const r = await api.post(`${B}/verify`, { deep: true, pageId: b.dataset.deep }); say(r.stoppedBy ? `الفحص وقف: ${r.stoppedBy}` : 'تم الفحص المعمّق (قراءة بس).', r.stoppedBy ? 'warn' : 'ok'); await refresh(); })));
    $$('[data-act="refreshpages"]', (b) => b.addEventListener('click', () => guard('بجيب الصفحات…', async () => { const r = await api.post(`${B}/refresh-pages`, {}); say(r.pending ? `لسه متأجّل: ${r.reason || 'ميتا مشغولة'}` : `اتجابت ${r.pages} صفحة.`, r.pending ? 'warn' : 'ok'); await refresh(); })));
    panel.querySelector('[data-act="disconnect"]')?.addEventListener('click', async () => { if (!confirm('تفصل ربط النشر؟ هنمسح توكنات النشر عندنا بس. ربط الإعلانات مش هيتأثر.')) return; try { await api.post(`${B}/disconnect`, {}); say('اتفصل ربط النشر. ربط الإعلانات زي ما هو.'); } catch (e) { say(e.message, 'bad'); } await refresh(); });
    // pages
    $$('[data-open]', (b) => b.addEventListener('click', async () => { S.openPage = S.openPage === b.dataset.open ? null : b.dataset.open; if (S.openPage && !S.products) S.products = (await api.get(`${B}/products`).catch(() => ({ products: [] }))).products; render(); }));
    $$('[data-en]', (c) => c.addEventListener('change', () => guard('بحفظ…', async () => { await api.put(`${B}/config`, { pages: { [c.dataset.en]: { enabled: c.checked } } }); say(c.checked ? 'الصفحة اتفعّلت.' : 'الصفحة اتوقفت.'); await refresh(); })));
    $$('[data-savepage]', (b) => b.addEventListener('click', () => guard('بحفظ إعدادات الصفحة…', async () => {
      const id = b.dataset.savepage; const counts = {}; const times = {};
      panel.querySelectorAll(`[data-pc="${id}"]`).forEach((i) => { counts[i.dataset.k] = Number(i.value); });
      panel.querySelectorAll(`[data-pt="${id}"]`).forEach((i) => { times[i.dataset.k] = i.value.split(/[,،\s]+/).filter(Boolean); });
      const productIds = [...(panel.querySelector(`[data-pp="${id}"]`)?.selectedOptions || [])].map((o) => Number(o.value));
      await api.put(`${B}/config`, { pages: { [id]: { counts, times, productIds } } }); say('اتحفظت إعدادات الصفحة.'); await refresh();
    })));
    $$('[data-trial]', (b) => b.addEventListener('click', () => {
      const pid = b.dataset.trial; const productId = Number(panel.querySelector(`[data-trialprod="${pid}"]`)?.value); // read BEFORE guard() re-renders the panel
      if (!productId) { say('اختار منتج الأول.', 'warn'); render(); return; }
      const live = S.ov?.config?.mode === 'LIVE';
      if (live && !confirm('الوضع نشر حقيقي — هيتنشر بوست واستوري وReel فعلًا على الصفحة. تكمّل؟')) return;
      guard('بجرّب النشر (بوست + استوري + Reel)…', async () => {
        const r = await api.post(`${B}/trial`, { pageId: pid, productId, ...(live ? { confirm: 'PUBLISH' } : {}) });
        say(`تجربة (${r.mode === 'LIVE' ? 'حقيقي' : 'محاكاة'}): ` + r.results.map((x) => `${KIND[x.kind]}: ${(IST[x.status] || [x.status])[0]}${x.reason ? ' — ' + x.reason : ''}`).join(' | '), r.results.every((x) => ['SIMULATED', 'PUBLISHED'].includes(x.status)) ? 'ok' : 'warn'); await refresh();
      });
    }));
    // content
    $$('[data-f]', (s) => s.addEventListener('change', async () => { if (s.dataset.f === 'range') S.range = s.value; if (s.dataset.f === 'page') S.fPage = s.value; if (s.dataset.f === 'status') S.fStatus = s.value; await loadTab(); render(); }));
    const act = (sel, label, fn) => $$(sel, (b) => b.addEventListener('click', () => guard(label, async () => { await fn(b); await refresh(); })));
    act('[data-isave]', 'بحفظ التعديل…', async (b) => { const id = b.dataset.isave; const text = panel.querySelector(`[data-itext="${id}"]`).value; const time = panel.querySelector(`[data-itime="${id}"]`).value.trim(); await api.patch(`${B}/items/${id}`, { text, time }); say('اتحفظ التعديل.'); });
    act('[data-iregen]', 'بكتب نص جديد…', async (b) => { await api.post(`${B}/items/${b.dataset.iregen}/regenerate`, {}); say('اتكتب نص جديد.'); });
    act('[data-iex]', 'بستبعد…', async (b) => { await api.post(`${B}/items/${b.dataset.iex}/exclude`, {}); say('اتستبعد.'); });
    act('[data-irest]', 'برجّع…', async (b) => { await api.post(`${B}/items/${b.dataset.irest}/restore`, {}); say('اترجّع.'); });
    act('[data-ipub]', 'بنفّذ…', async (b) => { const r = await api.post(`${B}/items/${b.dataset.ipub}/publish`, {}); say(r.result.deferred ? `اتأجّل: ${r.result.reason}` : `النتيجة: ${(IST[r.result.status] || [r.result.status])[0]}`, r.result.deferred ? 'warn' : 'ok'); });
    act('[data-iconf]', 'بسجّل…', async (b) => { const [id, action] = b.dataset.iconf.split('|'); await api.post(`${B}/items/${id}/confirm`, { action }); say('اتسجّل.'); });
    // products
    $$('[data-psave]', (b) => b.addEventListener('click', () => guard('بحفظ المنتج…', async () => {
      const id = b.dataset.psave; await api.put(`${B}/config`, { products: { [id]: { offer: panel.querySelector(`[data-po="${id}"]`).value, link: panel.querySelector(`[data-pl="${id}"]`).value, excluded: panel.querySelector(`[data-px="${id}"]`).checked } } });
      S.products = null; say('اتحفظ.'); await refresh();
    })));
  }

  await refresh();
}
