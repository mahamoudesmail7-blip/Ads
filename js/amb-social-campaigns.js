// AMB «AI Social Media» → تبويب «حملات نشر المنتجات» (Product Publishing Campaigns).
// One campaign = one product + Pages + kinds (Reels from uploaded videos / daily posts / stories) + a schedule. The backend turns it into ordinary
// content items, so publishing, SIMULATION / LIVE gates and Meta limits are the existing ones. This module only draws the tab and talks to /api/social/campaigns.
import { api } from './api-client.js';

const B = '/api/social/campaigns';
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KIND = { reel: 'Reel', post: 'بوست', story: 'استوري' };
const ST_CHIP = { DRAFT: ['مسودة', ''], ACTIVE: ['جاري النشر', 'ok'], PAUSED: ['متوقفة', 'warn'], AWAITING_DECISION: ['اكتملت — مستنية قرارك', 'warn'], ENDED: ['منتهية', ''] };
const IT_CHIP = { PLANNED: ['مجدول', ''], PENDING_REVIEW: ['مستني مراجعتك', 'warn'], NEEDS_MEDIA: ['محتاج ميديا', 'warn'], PUBLISHING: ['بيتنشر…', 'warn'], PUBLISHED: ['اتنشر ✓', 'ok'], SIMULATED: ['محاكاة ✓', 'ok'], FAILED: ['فشل', 'bad'], SKIPPED: ['اتخطّى', 'warn'], UNKNOWN: ['مش معروف', 'bad'], EXCLUDED: ['مستبعد', ''] };
const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const isEnding = (c) => c.status === 'ACTIVE' && !!c.notice?.warned;
const chip = (t, k = '') => `<span class="so-chip ${k}">${esc(t)}</span>`;
const ap = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); if (Number.isNaN(h)) return hhmm; const s = h < 12 ? 'صباحًا' : h < 17 ? 'ظهرًا' : 'مساءً'; return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${s}`; };
const fdate = (d) => { try { return new Date(`${d}T00:00:00`).toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' }); } catch { return d || '—'; } };
const mb = (b) => `${(b / 1048576).toFixed(1)} MB`;
const dur = (s) => (s ? `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : '—');
const cairoToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });

export function mountCampaigns(root, ctx = {}) {
  const V = { fq: '', fs: '', view: 'list', list: null, id: null, det: null, products: null, pick: false, q: '', up: [], cal: { mode: 'week', items: null, day: null }, msg: null, busy: false, republish: false,
    utab: 'reel', ctab: 'post', ptab: 'reel', pidx: { reel: 0, post: 0, story: 0 }, pcache: {}, ready: null, modal: null, zoom: null, prodOpen: false, pq: '', stab: 'day', showExc: false, gen: {}, angle: '', mt: { post: [], story: [], reel: [] }, mtId: null, step: 's1', saved: false };
  const say = (text, kind = 'ok') => { V.msg = { text, kind }; };
  let timer = null;

  async function load() {
    const r = await api.get(B).catch((e) => { say(e.message, 'bad'); return null; }); if (r) V.list = r;
    if (V.view === 'edit' && V.id) { V.det = await api.get(`${B}/${V.id}`).catch((e) => { say(e.message, 'bad'); return V.det; }); V.ready = await api.get(`${B}/${V.id}/readiness`).catch(() => V.ready); }
    if (V.view === 'list') V.cal.items = (await api.get(`${B}/calendar`, { from: cairoToday(), days: 7 }).catch(() => ({ items: [] }))).items;
  }
  async function refresh() { await load(); render(); }
  const guard = async (label, fn) => { if (V.busy) return; V.busy = true; say(label, 'warn'); render(); try { await fn(); } catch (e) { say(e.message || 'حصل خطأ', 'bad'); } V.busy = false; await load().catch(() => {}); render(); };

  // ================================================================== LIST
  function msgBox() { return V.msg ? `<div class="so-msg ${V.msg.kind}">${esc(V.msg.text)}</div>` : ''; }
  function notices() {
    const L = V.list; if (!L) return '';
    const warn = []; const sg = L.storage;
    if (sg && !sg.configured) warn.push('<b>تخزين الفيديوهات (Cloudflare R2) مش متوصّل</b> — رفع الفيديوهات الجديدة متوقف، والفيديوهات القديمة شغالة. الربط من «الصفحات والربط» ← تخزين الفيديوهات.');
    else if (sg?.lastCheck && !sg.lastCheck.ok) warn.push(`آخر فحص لتخزين الفيديوهات فشل: ${esc(sg.lastCheck.error || '')}`);
    if (!L.automation) warn.push('النشر الأوتوماتيك <b>مقفول</b> — الحملات بتتجهّز وبتتجدول بس، ومفيش حاجة هتتنشر لحد ما تشغّله من فوق.');
    if (L.mode !== 'LIVE') warn.push('الوضع <b>محاكاة</b>: الجدولة بتتنفّذ كمحاكاة ومفيش حاجة بتروح فيسبوك.');
    const floatCards = []; const alerts = (L.alerts || []).filter((a) => { const cc = (L.campaigns || []).find((x) => x.id === a.campaignId); return !(a.code === 'CAMPAIGN_DONE' && cc && cc.status === 'AWAITING_DECISION'); }).map((a) => {
      const c = (L.campaigns || []).find((x) => x.id === a.campaignId);
      const done = a.code === 'CAMPAIGN_DONE' && c && c.status === 'AWAITING_DECISION';
      return `<div class="cp-alert ${done ? 'big' : ''}"><div class="cp-alert-h"><span class="cp-bell">🔔</span><b>${done ? 'تنبيه مهم' : 'تنبيه'}</b><button class="cp-x" data-ack="${esc(a.id)}" title="إخفاء">×</button></div>
        <div class="cp-alert-t">${esc(a.message)}</div>
        ${done ? `<div class="cp-alert-q">تحب تعمل إيه الآن؟</div><div class="cp-actions"><button class="so-btn primary" data-decide="ADD_VIDEOS" data-cid="${esc(c.id)}">⬆ إضافة فيديوهات جديدة</button><button class="so-btn" data-decide="REPUBLISH" data-cid="${esc(c.id)}">↻ إعادة نشر الفيديوهات</button><button class="so-btn" data-decide="END" data-cid="${esc(c.id)}">⊘ إنهاء الحملة</button></div>` : (c ? `<div class="cp-actions"><button class="so-btn sm" data-edit="${esc(c.id)}">فتح الحملة</button></div>` : '')}</div>`;
    }).join('');
    for (const a of (L.alerts || [])) {
      const cc = (L.campaigns || []).find((x) => x.id === a.campaignId); if (!(a.code === 'CAMPAIGN_DONE' && cc && cc.status === 'AWAITING_DECISION')) continue;
      floatCards.push(`<div class="cp-float" role="alertdialog"><div class="cp-alert-h"><span class="cp-bell">🔔</span><b>تنبيه مهم</b><button class="cp-x" data-ack="${esc(a.id)}" title="إخفاء">×</button></div>
        <div class="cp-alert-t">${esc(a.message)}</div><div class="cp-alert-q">تحب تعمل إيه الآن؟</div>
        <button class="so-btn primary cp-full" data-decide="ADD_VIDEOS" data-cid="${esc(cc.id)}">⬆ إضافة فيديوهات جديدة</button><button class="so-btn cp-full" data-decide="REPUBLISH" data-cid="${esc(cc.id)}">↻ إعادة نشر الفيديوهات</button><button class="so-btn cp-full" data-decide="END" data-cid="${esc(cc.id)}">⊘ إنهاء الحملة</button></div>`);
    }
    return `${warn.map((w) => `<div class="so-msg warn">${w}</div>`).join('')}${alerts ? `<div class="cp-alerts">${alerts}</div>` : ''}${floatCards.length ? `<div class="cp-floats">${floatCards.join('')}</div>` : ''}`;
  }
  function topbar() {
    const L = V.list || {}; const live = L.mode === 'LIVE'; const auto = !!L.automation;
    const sw = (label, on, note) => `<span class="cp-sw" title="${esc(note)}"><i class="${on ? 'on' : ''}"></i>${label}</span>`;
    return `<div class="cp-tools">${chip(live ? 'نشر حقيقي' : 'محاكاة (مقفول)', live ? 'bad' : 'warn')}${sw('النشر الحقيقي', live, 'بيتغيّر من إعدادات السيرفر + مفتاحك — مقفول')}${sw('النشر التلقائي', auto, 'بيتغيّر من الزرار اللي فوق في الهيدر')}<button class="so-btn sm" data-gotab="pages">▶ تجربة نشر</button><button class="so-btn sm" data-gotab="content">✎ إنشاء بوست</button></div>`;
  }
  function summary() {
    const c = V.list?.campaigns || []; const act = c.filter((x) => x.status === 'ACTIVE').length; const wait = c.filter((x) => x.status === 'AWAITING_DECISION').length;
    const pub = c.reduce((n, x) => n + (x.stats?.videos?.published || 0), 0); const tot = c.reduce((n, x) => n + (x.stats?.videos?.total || 0), 0); const fail = c.reduce((n, x) => n + (x.stats?.failedAll || 0), 0);
    const k = (l, v, cls = '') => `<div class="cp-kpi ${cls}"><div class="cp-kv">${v}</div><div class="cp-kl">${l}</div></div>`;
    return `<div class="cp-kpis">${k('حملات شغّالة', act)}${k('مستنية قرارك', wait, wait ? 'warn' : '')}${k('فيديوهات اتنشرت', `${pub}<small>/${tot}</small>`)}${k('عناصر فاشلة', fail, fail ? 'bad' : '')}</div>`;
  }
  function row(c) {
    const s = c.stats || {}; const ch = isEnding(c) ? ['قرب الانتهاء', 'warn'] : (ST_CHIP[c.status] || [c.status, '']); const kinds = ['reel', 'post', 'story'].filter((k) => c.kinds[k]).map((k) => KIND[k]).join(' + ') || '—';
    const pages = (c.pageIds || []).map((id) => (ctx.pages?.() || []).find((p) => p.id === id)?.name || id);
    const v = s.videos || { total: 0, published: 0, remaining: 0, failed: 0 };
    return `<tr><td><div class="cp-prod"><img src="${B}/product-image/${c.productId}" alt="" onerror="this.style.visibility='hidden'"><div><b>${esc(c.productName)}</b><div class="cp-mut">${esc(c.name)}</div></div></div></td>
      <td>${pages.slice(0, 2).map((n) => `<span class="cp-pg">${esc(n)}</span>`).join('')}${pages.length > 2 ? `<span class="cp-pg">+${pages.length - 2}</span>` : ''}</td>
      <td>${esc(kinds)}</td>
      <td><div class="cp-bar"><i style="width:${s.progressPct || 0}%"></i></div><div class="cp-mut">${s.progressPct || 0}% · ${c.kinds.reel ? `${v.published}/${v.total} فيديو` : `${s.posts?.published || 0} بوست`}${v.failed ? ` · <span class="cp-badtxt">${v.failed} فشل</span>` : ''}</div></td>
      <td>${s.next ? `<div>${fdate(s.next.local.slice(0, 10))}</div><div class="cp-mut">${ap(s.next.local.slice(11))} · ${KIND[s.next.kind]}</div>` : '<span class="cp-mut">—</span>'}</td>
      <td>${fdate(s.endDate)}</td><td>${chip(ch[0], ch[1])}</td>
      <td class="cp-row-act">${c.status === 'ACTIVE' ? `<button class="so-btn sm" data-pause="${esc(c.id)}" title="إيقاف مؤقت">⏸</button>` : ''}${c.status === 'PAUSED' ? `<button class="so-btn sm primary" data-resume="${esc(c.id)}" title="استكمال">▶</button>` : ''}${c.status === 'AWAITING_DECISION' ? `<button class="so-btn sm primary" data-edit="${esc(c.id)}">قرار</button>` : ''}<button class="so-btn sm" data-edit="${esc(c.id)}" title="تعديل">✎</button>${['ACTIVE', 'PAUSED', 'AWAITING_DECISION'].includes(c.status) ? `<button class="so-btn sm" data-end="${esc(c.id)}" title="إنهاء">⊘</button>` : ''}${['DRAFT', 'ENDED'].includes(c.status) ? `<button class="so-btn sm" data-del="${esc(c.id)}" title="حذف">🗑</button>` : ''}</td></tr>`;
  }
  function calendar() {
    const items = V.cal.items || []; const from = cairoToday(); const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(`${from}T00:00:00`); d.setDate(d.getDate() + i); return d.toLocaleDateString('en-CA'); });
    const toggle = `<div class="cp-seg"><button class="${V.cal.mode === 'week' ? 'on' : ''}" data-calmode="week">أسبوعي</button><button class="${V.cal.mode === 'day' ? 'on' : ''}" data-calmode="day">يومي</button></div>`;
    let body = '';
    if (V.cal.mode === 'week') {
      body = `<div class="cp-week">${days.map((d) => { const it = items.filter((i) => i.date === d); const cnt = (k) => it.filter((i) => i.kind === k).length; const dn = DAYS[new Date(`${d}T00:00:00`).getDay()];
        return `<button class="cp-day ${V.cal.day === d ? 'on' : ''}" data-calday="${d}"><b>${dn}</b><span>${fdate(d)}</span>${it.length ? `<div>${cnt('reel') ? chip(`${cnt('reel')} Reel`, 'ok') : ''}${cnt('post') ? chip(`${cnt('post')} بوست`) : ''}${cnt('story') ? chip(`${cnt('story')} استوري`) : ''}</div>` : '<small class="cp-mut">فاضي</small>'}</button>`; }).join('')}</div>`;
    }
    const dsel = V.cal.mode === 'day' ? (V.cal.day || from) : V.cal.day;
    const list = dsel ? items.filter((i) => i.date === dsel) : [];
    const dayList = dsel ? `<div class="cp-daylist"><div class="cp-mut" style="margin:8px 0;">${DAYS[new Date(`${dsel}T00:00:00`).getDay()]} ${fdate(dsel)}</div>${list.length ? list.map((i) => `<div class="cp-li"><b>${ap(i.time)}</b><span>${esc(i.productName)}</span><span>${esc(i.pageName)}</span>${chip(KIND[i.kind])}${chip((IT_CHIP[i.status] || [i.status])[0], (IT_CHIP[i.status] || [])[1] || '')}</div>`).join('') : '<div class="cp-mut">مفيش نشر في اليوم ده.</div>'}</div>` : '';
    return `<div class="so-card"><div class="so-chead"><span>تقويم النشر</span>${toggle}</div><div class="so-cbody">${body}${dayList}</div></div>`;
  }
  function listView() {
    const L = V.list; const all = (L?.campaigns || []); const fq = V.fq.trim().toLowerCase();
    const rows = all.filter((c) => (!V.fs || (V.fs === 'ENDING' ? isEnding(c) : c.status === V.fs)) && (!fq || `${c.productName} ${c.name}`.toLowerCase().includes(fq)));
    return `<div class="cp-top"><div><div class="cp-h">حملات نشر المنتجات</div><div class="cp-mut">Product Publishing Campaigns — لكل منتج حملة مستقلة بفيديوهاتها وبوستاتها وجدولها.</div></div><button class="so-btn primary cp-new" data-new>＋ إنشاء حملة نشر منتج</button></div>
      ${topbar()}${msgBox()}${notices()}${V.pick ? pickerCard() : ''}${summary()}
      <div class="so-card"><div class="so-chead"><span>حملات النشر الحالية (${rows.length})</span><div class="cp-filters"><select class="so-in" data-fs><option value="">الكل</option>${[['ACTIVE', 'جاري النشر'], ['ENDING', 'قرب الانتهاء'], ['PAUSED', 'متوقفة'], ['AWAITING_DECISION', 'مستنية قرارك'], ['DRAFT', 'مسودة'], ['ENDED', 'منتهية']].map(([v, l]) => `<option value="${v}" ${V.fs === v ? 'selected' : ''}>${l}</option>`).join('')}</select><input class="so-in" data-fq placeholder="ابحث عن حملة أو منتج…" value="${esc(V.fq)}"></div></div>${rows.length ? `<div class="so-cbody" style="overflow:auto;padding:0;"><table class="so-tbl cp-table"><thead><tr><th>المنتج</th><th>الصفحات</th><th>النوع</th><th>التقدم</th><th>النشر الجاي</th><th>الانتهاء</th><th>الحالة</th><th>إجراءات</th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>` : '<div class="so-cbody cp-empty">لسه مفيش حملات. دوس «إنشاء حملة نشر منتج» وابدأ بمنتج ورفع فيديوهاته.</div>'}</div>
      ${calendar()}`;
  }
  function pickerCard() {
    const q = V.q.trim().toLowerCase(); const list = (V.products || []).filter((p) => p.eligible && (!q || p.name.toLowerCase().includes(q))).slice(0, 40);
    return `<div class="so-card cp-pick"><div class="so-chead"><span>اختار المنتج</span><button class="cp-x" data-pickclose>×</button></div><div class="so-cbody"><input class="so-in" data-pq placeholder="ابحث باسم المنتج…" value="${esc(V.q)}" style="width:100%;margin-bottom:8px;">
      <div class="cp-picklist">${V.products ? (list.length ? list.map((p) => `<button class="cp-pickrow" data-pickid="${p.id}"><b>${esc(p.name)}</b><span class="cp-mut">${p.price ? `${p.price} جنيه` : 'بدون سعر مؤكد'}${p.stockState === 'UNKNOWN' ? '' : ` · مخزون ${p.stock ?? '—'}`}</span></button>`).join('') : '<div class="cp-mut">مفيش منتجات مطابقة.</div>') : '<div class="cp-mut">بحمّل المنتجات…</div>'}</div></div></div>`;
  }

  // ================================================================== EDITOR — one screen, 8 linked sections (reference design)
  const pagesAll = () => (ctx.pages?.() || []).filter((p) => p.hasToken && !p.fetchError);
  const STEPS = [['s1', 'بيانات الحملة'], ['s2', 'أنواع المحتوى'], ['s3', 'رفع المحتوى'], ['s4', 'كتابة المحتوى'], ['s5', 'الجدولة'], ['s6', 'المعاينة والتفعيل']];
  const KICON = { reel: '▶', post: '▤', story: '◔' };
  const ANGLES = [['', 'تلقائي'], ['problem', 'المشكلة والحل'], ['benefits', 'المميزات'], ['occasion', 'مناسبات واستخدام'], ['trust', 'ثقة ودفع عند الاستلام'], ['curiosity', 'فضول وسؤال']];
  const MAXC = { post: 3000, story: 110, reel: 2000 };
  const mFile = (c, type, id) => `${B}/${c.id}/${type === 'images' ? 'images' : 'videos'}/${id}/file`;
  const spacedC = (first, gap, n, max) => { const out = []; if (!/^\d\d:\d\d$/.test(first || '')) return out; const g = Math.max(30, Math.round((Number(gap) || 3) * 60)); for (let k = 0; k < Math.min(n, max); k += 1) { const m = Number(first.slice(0, 2)) * 60 + Number(first.slice(3)) + k * g; if (m > 1410) break; out.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`); } return out; };
  const timesOf = (o, max) => ((o.times || []).length ? o.times : spacedC(o.firstTime, o.gapHours, Number(o.perDay) || 0, max));
  const reelVids = (c) => (c.videos || []).filter((v) => (v.round || 1) === c.round && v.purpose !== 'story');
  const storyVids = (c) => (c.videos || []).filter((v) => v.purpose === 'story');
  const syncMt = () => { const c = V.det?.campaign; if (!c || V.mtId === c.id) return; V.mtId = c.id; V.mt = { post: [...(c.posts?.manualTexts || [])], story: [...(c.stories?.manualTexts || [])], reel: [...(c.reels?.manualTexts || [])] }; };

  /** The campaign as the form shows it RIGHT NOW (unsaved edits included) — feeds the live preview + summary. */
  function eff() {
    const c = V.det?.campaign; if (!c) return null; let b = {}; try { if (V.domReady) b = gather(); } catch { b = {}; }
    const e = { ...c, kinds: b.kinds || c.kinds, pageIds: b.pageIds || c.pageIds, notes: b.notes ?? c.notes, name: b.name || c.name, buyLink: b.buyLink ?? c.buyLink, appendLink: b.appendLink ?? c.appendLink };
    e.posts = { ...c.posts, ...(b.posts || {}) }; e.stories = { ...c.stories, ...(b.stories || {}) }; e.reels = { ...(c.reels || {}), ...(b.reels || {}) }; e.videoPlan = { ...c.videoPlan, ...(b.videoPlan || {}) };
    if (b.startDate) e.startDate = b.startDate; if (b.durationDays) e.durationDays = b.durationDays; return e;
  }

  // ---------------------------------------------------------------- 1. بيانات الحملة
  /** Pages as a searchable multi-select dropdown (the checkboxes keep data-pg, so gather()/autosave work unchanged). */
  function pagesMulti(c, pages, editable) {
    if (!pages.length) return '<div class="cp-mut">مفيش صفحات مربوطة. اربطها من «الصفحات والربط».</div>';
    const sel = new Set(c.pageIds || []); const chosen = pages.filter((p) => sel.has(p.id)); const dis = editable ? '' : 'disabled';
    const chips = chosen.slice(0, 4).map((p) => `<span class="cpx-ms-chip"><span class="cpx-av">f</span>${esc(p.name)}${editable ? `<em data-msrm="${esc(p.id)}" title="شيل">×</em>` : ''}</span>`).join('') + (chosen.length > 4 ? `<span class="cpx-ms-more">+${chosen.length - 4}</span>` : '');
    return `<div class="cpx-ms ${V.pgOpen ? 'open' : ''}" data-ms><div class="cpx-ms-box" data-msopen>${chips || '<span class="cpx-ms-ph">اختار صفحة أو أكتر…</span>'}<span class="cpx-ms-caret">▾</span></div>
      <div class="cpx-ms-panel" ${V.pgOpen ? '' : 'hidden'}><input class="so-in" data-msq placeholder="ابحث عن صفحة بالاسم…" autocomplete="off">
        <div class="cpx-ms-act"><button type="button" class="so-btn sm" data-msall="1" ${dis}>تحديد الكل</button><button type="button" class="so-btn sm" data-msall="0" ${dis}>مسح الكل</button><span data-mscount>${chosen.length} / ${pages.length}</span></div>
        <div class="cpx-ms-list">${pages.map((p) => `<label class="cpx-ms-row ${sel.has(p.id) ? 'on' : ''}" data-msname="${esc(p.name.toLowerCase())}"><input type="checkbox" data-pg="${esc(p.id)}" ${sel.has(p.id) ? 'checked' : ''} ${dis}><span class="cpx-av">f</span>${esc(p.name)}</label>`).join('')}<div class="cpx-ms-none" hidden>مفيش صفحة بالاسم ده.</div></div></div></div>`;
  }
  function secData(c, editable) {
    const pages = pagesAll(); const q = V.pq.trim().toLowerCase(); const list = (V.products || []).filter((p) => p.eligible && (!q || p.name.toLowerCase().includes(q) || String(p.id) === q)).slice(0, 30);
    return `<div class="cpx-card" id="s1"><div class="cpx-h"><b>1</b><span>بيانات الحملة</span></div><div class="cpx-b">
      <label class="cpx-f"><span>اسم الحملة <i>*</i></span><input class="so-in" data-f="name" value="${esc(c.name)}" placeholder="مثال: كشاف حفلات Bee Eye" ${editable ? '' : 'disabled'}></label>
      <div class="cpx-f"><span>المنتج <i>*</i></span><div class="cpx-prod"><img src="${B}/product-image/${c.productId}" alt="" onerror="this.style.visibility='hidden'"><div><b>${esc(c.productName)}</b><small>ID: ${c.productId}</small></div>${c.status === 'DRAFT' ? '<button class="so-btn sm" data-prodtoggle>تغيير</button>' : ''}</div>
        ${V.prodOpen ? `<div class="cpx-plist"><input class="so-in" data-pq2 placeholder="ابحث باسم المنتج أو الـ ID…" value="${esc(V.pq)}">${V.products ? (list.length ? list.map((p) => `<button class="cp-pickrow" data-prodpick="${p.id}"><b>${esc(p.name)}</b><span class="cp-mut">ID ${p.id} · ${p.price ? `${p.price} جنيه` : 'بدون سعر مؤكد'}</span></button>`).join('') : '<div class="cp-mut">مفيش منتجات مطابقة.</div>') : '<div class="cp-mut">بحمّل المنتجات…</div>'}</div>` : ''}</div>
      <div class="cpx-f"><span>الصفحات <i>*</i> <small>(${(c.pageIds || []).length} مختارة من ${pages.length})</small></span>${pagesMulti(c, pages, editable)}</div>
      <label class="cpx-f"><span>ملاحظات الحملة</span><textarea class="so-in" rows="2" data-f="notes" placeholder="ملاحظات داخلية (مش بتتنشر)">${esc(c.notes || '')}</textarea></label></div></div>`;
  }
  // ---------------------------------------------------------------- 2. أنواع المحتوى
  function secKinds(c, editable) {
    const card = (k, label, sub) => `<label class="cpx-kind ${c.kinds[k] ? 'on' : ''}"><input type="checkbox" data-f="k_${k}" ${c.kinds[k] ? 'checked' : ''} ${editable ? '' : 'disabled'}><span class="cpx-ki">${KICON[k]}</span><b>${label}</b><small>${sub}</small></label>`;
    return `<div class="cpx-card" id="s2"><div class="cpx-h"><b>2</b><span>أنواع المحتوى المطلوب نشرها</span></div><div class="cpx-b cpx-kinds">${card('reel', 'Reels', 'فيديو قصير')}${card('post', 'بوستات', 'نص / صور')}${card('story', 'Stories', 'استوري')}</div></div>`;
  }
  // ---------------------------------------------------------------- 3. رفع المحتوى
  const tile = (c, type, m, idx, total, editable) => {
    const vid = type === 'videos'; const th = vid ? (m.poster ? `<img src="${B}/${c.id}/videos/${m.id}/poster" alt="">` : '<span>🎬</span>') : `<img src="${mFile(c, 'images', m.id)}" alt="" loading="lazy">`;
    return `<div class="cpx-tile ${m.excluded ? 'off' : ''}"><div class="cpx-th" data-zoom="${type}:${esc(m.id)}">${th}${vid ? `<em>${dur(m.durationSec)}</em><b>▶</b>` : ''}</div><div class="cpx-tt" title="${esc(m.title)}">${esc(m.title)}</div>
      <div class="cpx-ta">${editable ? `<button title="قدّم" data-mmv="${type}:${esc(m.id)}:-1" ${idx === 0 ? 'disabled' : ''}>▶</button><button title="أخّر" data-mmv="${type}:${esc(m.id)}:1" ${idx === total - 1 ? 'disabled' : ''}>◀</button><button title="${m.excluded ? 'رجّعه' : 'استبعد'}" data-mex="${type}:${esc(m.id)}:${m.excluded ? 0 : 1}">${m.excluded ? '👁' : '🚫'}</button><button class="del" title="مسح" data-mdel="${type}:${esc(m.id)}">🗑</button>` : ''}</div></div>`;
  };
  const dropzone = (label, sub, attr, accept, ok) => `<div class="cpx-drop ${ok ? '' : 'dis'}" data-drop="${attr}"><span>⬆</span><b>${label}</b><small>${sub}</small><input type="file" data-up="${attr}" accept="${accept}" multiple hidden></div>`;
  function secUpload(c, editable) {
    const ok = storageOk() && editable; const t = V.utab; const rv = reelVids(c); const sv = storyVids(c); const im = c.images || [];
    const tab = (k, l, n) => `<button class="cpx-tab ${t === k ? 'on' : ''}" data-utab="${k}">${l} <em>${n}</em></button>`;
    const grid = (type, arr) => (arr.length ? `<div class="cpx-tiles">${arr.map((m, i) => tile(c, type, m, i, arr.length, editable)).join('')}</div>` : '<div class="cp-mut" style="padding:6px 2px;">لسه مفيش ملفات هنا.</div>');
    const body = t === 'reel' ? `${dropzone('رفع فيديوهات Reels', `MP4 · MOV — حتى ${V.list?.limits?.maxVideoMb || 300} ميجا`, 'reel', 'video/mp4,video/quicktime,.mp4,.mov', ok)}${grid('videos', rv)}`
      : t === 'post' ? `${dropzone('رفع صور البوستات', 'JPG · PNG — حتى 10 ميجا', 'post', 'image/jpeg,image/png,.jpg,.jpeg,.png', ok)}${grid('images', im)}<div class="cp-mut">الصور دي بتتوزّع على البوستات والاستوري بالترتيب. تقدر تختار صورة لكل منشور لوحده من الجدول.</div>`
      : `<div class="cpx-two">${dropzone('رفع صور الاستوري', 'JPG · PNG — حتى 10 ميجا', 'story-img', 'image/jpeg,image/png,.jpg,.jpeg,.png', ok)}${dropzone('رفع فيديوهات الاستوري', 'MP4 · MOV — لحد 60 ثانية', 'story-vid', 'video/mp4,video/quicktime,.mp4,.mov', ok)}</div>${grid('images', im)}${sv.length ? `<div class="cp-mut" style="margin-top:6px;">فيديوهات الاستوري</div>${grid('videos', sv)}` : ''}`;
    const ups = V.up;
    return `<div class="cpx-card" id="s3"><div class="cpx-h"><b>3</b><span>رفع المحتوى (صور / فيديوهات)</span></div><div class="cpx-b">
      ${storageOk() ? '' : '<div class="so-msg warn">تخزين الملفات (Cloudflare R2) مش متوصّل — رفع الملفات الجديدة متوقف.</div>'}
      <div class="cpx-tabs">${tab('story', 'صور الاستوري', im.length + sv.length)}${tab('post', 'صور البوستات', im.length)}${tab('reel', 'فيديوهات Reels', rv.length)}</div>${body}<div class="cp-ups" data-ups>${upsHtml(ups)}</div></div></div>`;
  }
  const upsHtml = (ups) => {
    if (!ups.length) return '';
    const tot = ups.reduce((a, u) => a + u.f.size, 0) || 1; const got = ups.reduce((a, u) => a + u.f.size * (u.status === 'done' ? 1 : (u.pct || 0)), 0); const pct = Math.round((got / tot) * 100);
    const n = (s) => ups.filter((u) => s.includes(u.status)).length; const bad = ups.filter((u) => u.status === 'error'); const retryable = bad.filter((u) => !u.final).length;
    const head = `<div class="cp-upsum"><b>الإجمالي ${pct}%</b><span>${n(['done'])} من ${ups.length} اترفع</span>${n(['up', 'retry']) ? `<span>${n(['up', 'retry'])} بيترفع</span>` : ''}${n(['wait']) ? `<span>${n(['wait'])} في الانتظار</span>` : ''}${bad.length ? `<span class="cp-badtxt">${bad.length} فشل</span>` : ''}${retryable ? `<button class="so-btn" data-upretry>↻ إعادة محاولة الفاشل (${retryable})</button>` : ''}</div><div class="cp-bar cp-bartot"><i style="width:${pct}%"></i></div>`;
    const rows = ups.map((u, i) => ({ u, i })).filter(({ u }) => ['up', 'retry', 'error'].includes(u.status)).map(({ u, i }) => `<div class="cp-up ${u.status}"><span class="cp-upn">${esc(u.name)}</span><div class="cp-bar"><i style="width:${Math.round((u.pct || 0) * 100)}%"></i></div><small>${u.status === 'error' ? `<button class="cp-x" data-updis="${i}" title="شيل من القايمة">×</button>` : `${Math.round((u.pct || 0) * 100)}%`}</small>${u.status === 'error' ? `<div class="cp-badtxt cp-uperr">${esc(u.error)}${u.tries > 1 ? ` (بعد ${u.tries} محاولات)` : ''}</div>` : u.note ? `<div class="cp-mut cp-uperr">${esc(u.note)}${u.error ? ` — ${esc(u.error)}` : ''}</div>` : ''}</div>`).join('');
    return head + rows;
  };

  // ---------------------------------------------------------------- 4. كتابة المحتوى
  function secContent(c, editable) {
    const t = V.ctab; const e = eff() || c; const mode = t === 'post' ? e.posts.mode : t === 'story' ? e.stories.mode || 'AI' : e.reels?.mode || 'AI'; const name = { post: 'pm', story: 'sm', reel: 'rm' }[t];
    const tab = (k, l) => `<button class="cpx-tab ${t === k ? 'on' : ''}" data-ctab="${k}">${l}</button>`;
    const opt = (v, l, sub) => `<label class="cpx-opt ${mode === v ? 'on' : ''}"><input type="radio" name="${name}" data-f="${name}" value="${v}" ${mode === v ? 'checked' : ''} ${editable ? '' : 'disabled'}><span><b>${l}</b><small>${sub}</small></span></label>`;
    const list = V.mt[t] || []; const boxes = list.map((x, i) => `<div class="cpx-mt"><div class="cpx-mth"><b>${t === 'post' ? `بوست ${i + 1}` : t === 'story' ? `استوري ${i + 1}` : `وصف ${i + 1}`}</b><span><button class="so-btn sm" data-regen="${t}:${i}" title="إعادة توليد بالذكاء الاصطناعي">↻ توليد</button><button class="so-btn sm" data-mtdel="${t}:${i}">🗑</button></span></div><textarea class="so-in" rows="${t === 'story' ? 2 : 6}" data-mt="${t}" data-i="${i}" maxlength="${MAXC[t]}" placeholder="${t === 'post' ? 'اكتب البوست بالكامل — الأسطر المتعددة بتتحفظ كبوست واحد' : t === 'story' ? 'نص قصير يظهر على الاستوري' : 'وصف الـ Reel'}">${esc(x)}</textarea><div class="cpx-cc"><span data-cc>${x.length} / ${MAXC[t]}</span><span class="cpx-okc ${x.length && x.length <= MAXC[t] ? '' : 'bad'}">${x.length ? 'مناسب للنشر' : 'فاضي'}</span></div></div>`).join('');
    const manual = mode === 'MANUAL';
    const gen = V.gen[t] ? `<div class="cp-gen"><div class="cpx-pre">${esc(V.gen[t].text)}</div><div class="cp-mut">${V.gen[t].source === 'AI' ? 'كتبه الذكاء الاصطناعي' : 'من قوالب جاهزة'}${V.gen[t].price ? ` · السعر المؤكد ${V.gen[t].price} جنيه` : ' · بدون سعر (السعر مش مؤكد)'}</div><button class="so-btn sm primary" data-usegen="${t}">＋ استخدمه كنص يدوي</button></div>` : '';
    return `<div class="cpx-card" id="s4"><div class="cpx-h"><b>4</b><span>كتابة المحتوى</span></div><div class="cpx-b">
      <div class="cpx-tabs">${tab('reel', 'وصف الـ Reel')}${tab('story', 'نص الاستوري')}${tab('post', 'نص البوست')}</div>
      <div class="cpx-opts">${opt('MANUAL', 'Manual', 'أكتب بنفسي')}${opt('AI', 'AI Automatic', 'تلقائي')}${opt('AI_REVIEW', 'AI With Approval', 'تلقائي + أعتمد')}</div>
      ${manual ? `<div data-mlist="${t}">${boxes || '<div class="cp-mut">لسه مفيش نصوص. دوس «إضافة نص».</div>'}</div><div class="cpx-row"><button class="so-btn sm" data-mtadd="${t}" ${editable ? '' : 'disabled'}>＋ ${t === 'post' ? 'إضافة بوست منفصل' : 'إضافة نص'}</button><span class="cp-mut">${t === 'post' ? 'كل مربع = بوست مستقل، وبيتوزّعوا بالتتابع على الأيام.' : 'بيتوزّعوا بالتتابع.'}</span></div>`
        : `<div class="cp-mut">${mode === 'AI' ? 'هيتكتب تلقائيًا بالمصري من بيانات المنتج (بدون اختراع سعر أو عرض) وهيتنشر في ميعاده.' : 'هيتكتب تلقائيًا وانت بتعتمده قبل النشر.'}</div>`}
      <div class="cpx-row"><label class="cpx-f inl"><span>الزاوية التسويقية</span><select class="so-in" data-angle>${ANGLES.map(([v, l]) => `<option value="${v}" ${V.angle === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label><button class="so-btn primary" data-genpost="${t}">✨ إنشاء محتوى تلقائي</button></div>${gen}
      ${t === 'post' ? `<div class="cpx-row"><label class="cpx-f inl grow"><span>رابط الشراء</span><input class="so-in" data-f="buyLink" value="${esc(c.buyLink || '')}" placeholder="https://… (اختياري)" dir="ltr"></label><label class="cp-chk"><input type="checkbox" data-f="appendLink" ${c.appendLink ? 'checked' : ''}> ضيف الرابط آخر كل بوست يدوي</label></div>` : ''}
      </div></div>`;
  }

  // ---------------------------------------------------------------- 5. الجدولة
  const schedRow = (c, it) => {
    const late = ['PLANNED', 'PENDING_REVIEW'].includes(it.status) && Date.parse(it.at) < Date.now(); const editable = ['PLANNED', 'PENDING_REVIEW', 'NEEDS_MEDIA'].includes(it.status);
    const mt = it.mediaType === 'video' ? '🎬 فيديو' : it.mediaType === 'image' ? '🖼 صورة' : '—';
    return `<tr class="${it.status === 'EXCLUDED' ? 'off' : ''}"><td>${editable ? `<input class="so-in cpx-time" type="time" value="${esc(it.time)}" data-itime="${esc(it.id)}">` : ap(it.time)}</td><td>${KIND[it.kind]}</td><td>${esc(it.pageName)}</td><td>${mt}${it.mediaTitle ? `<div class="cp-mut">${esc(it.mediaTitle.slice(0, 22))}</div>` : ''}</td><td>${chip((IT_CHIP[it.status] || [it.status])[0], (IT_CHIP[it.status] || [])[1] || '')}${late ? chip('فات ميعاده', 'warn') : ''}${it.error ? `<div class="cp-badtxt">${esc(it.error)}</div>` : ''}</td>
      <td class="cpx-ra"><button class="so-btn sm" data-iopen="${esc(it.id)}" title="معاينة وتعديل">👁</button>${editable ? `<button class="so-btn sm" data-iexc="${esc(it.id)}" title="استبعاد">🗑</button>` : ''}${it.status === 'EXCLUDED' ? `<button class="so-btn sm" data-ires="${esc(it.id)}" title="استرجاع">↺</button>` : ''}</td></tr>`;
  };
  function schedTable(c, items) {
    if (!items.length) return `<div class="cp-mut" style="padding:8px 0;">${c.status === 'DRAFT' ? 'الجدول بيتبني أول ما تفعّل الحملة — معاينة المواعيد المتوقعة تحت.' : 'مفيش عناصر مجدولة.'}</div>`;
    const groups = new Map(); for (const it of items) { const k = V.stab === 'week' ? `${DAYS[new Date(`${it.date}T00:00:00`).getDay()]} ${fdate(it.date)}` : it.date; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(it); }
    return `<div class="cpx-sched">${[...groups.entries()].slice(0, 40).map(([k, arr]) => `<div class="cpx-day"><div class="cpx-dayh">${V.stab === 'week' ? esc(k) : `${DAYS[new Date(`${k}T00:00:00`).getDay()]} ${fdate(k)}`} <small>${arr.length} عنصر</small></div><table class="so-tbl"><tbody>${arr.map((it) => schedRow(c, it)).join('')}</tbody></table></div>`).join('')}</div>`;
  }
  function timeFields(prefix, o, label, max, min = 0) {
    return `<div class="cpx-trow"><b>${label}</b><label><small>عدد يوميًا</small><select class="so-in" data-f="${prefix}perDay">${Array.from({ length: max + 1 - min }, (_, n) => n + min).map((n) => `<option value="${n}" ${Number(o.perDay) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label><label><small>أول ميعاد</small><input class="so-in" type="time" data-f="${prefix}first" value="${esc(o.firstTime || '')}"></label><label><small>الفاصل (ساعات)</small><select class="so-in" data-f="${prefix}gap">${[1, 2, 3, 4, 5, 6, 8].map((n) => `<option value="${n}" ${Number(o.gapHours) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label><label class="wide"><small>أو مواعيد يدوية (10:00, 14:00)</small><input class="so-in" data-f="${prefix}times" value="${esc((o.manualTimes || o.times || []).join(', '))}" placeholder="سيبها فاضية للحساب التلقائي"></label></div>`;
  }
  function schedDyn(c) {
    const dt = V.det; const e = eff() || c; const stats = dt.stats; const dist = dt.distribution; const items = (dt.items || []).filter((i) => i.status !== 'EXCLUDED' || V.showExc); const rv = reelVids(c).filter((v) => !v.excluded);
    const preview = c.status === 'DRAFT' ? `<div class="cp-sched-h">المواعيد المتوقعة يوميًا</div><div class="cp-sched">${[...(c.kinds.reel ? (dt.slotTimes || []).map((t) => `${KICON.reel} ${ap(t)}`) : []), ...(c.kinds.post ? timesOf(e.posts, 5).map((t) => `${KICON.post} ${ap(t)}`) : []), ...(c.kinds.story ? timesOf(e.stories, 5).map((t) => `${KICON.story} ${ap(t)}`) : [])].map((x) => `<div class="cp-slot"><i>${x}</i></div>`).join('') || '<span class="cp-mut">حدد مواعيد صالحة.</span>'}</div>` : '';
    return `<div class="cp-strip"><div><small>من</small><b>${fdate(c.startDate)}</b></div><div><small>إلى</small><b>${fdate(stats.endDate)}</b></div>${c.kinds.reel ? `<div><small>فيديوهات Reels</small><b>${rv.length}</b></div><div><small>مدة نشرها</small><b>${dist.days} يوم</b></div>` : ''}</div>
      ${preview}
      <div class="cpx-rowh"><b>جدول النشر</b><div class="cp-seg"><button class="${V.stab === 'day' ? 'on' : ''}" data-stab="day">يومي</button><button class="${V.stab === 'week' ? 'on' : ''}" data-stab="week">أسبوعي</button></div><label class="cp-chk"><input type="checkbox" data-showexc ${V.showExc ? 'checked' : ''}> أظهر المستبعد</label></div>
      ${schedTable(c, items)}
      <div class="cp-mut">أي ميعاد فات وقته بيتنقل لأقرب ميعاد جاي (الفيديوهات) — مفيش محتوى بيتفقد. السيستم بيمنع ميعادين لنفس الصفحة في أقل من 4 دقايق، وبيلتزم بحدود النشر اليومية.</div>`;
  }
  function secSched(c) {
    const wd = c.videoPlan.weekdays;
    return `<div class="cpx-card" id="s5"><div class="cpx-h"><b>5</b><span>الجدولة وخطة النشر</span></div><div class="cpx-b">
      <div class="cpx-two"><label class="cpx-f"><span>تاريخ البداية <i>*</i></span><input class="so-in" type="date" data-f="startDate" value="${esc(c.startDate)}" min="${cairoToday()}"></label><label class="cpx-f"><span>مدة الحملة (أيام)</span><input class="so-in" type="number" min="1" max="120" data-f="durationDays" value="${c.durationDays}"></label></div>
      ${c.kinds.reel ? timeFields('', c.videoPlan, 'الفيديوهات', 5, 1) : ''}${c.kinds.post ? timeFields('p', { ...c.posts, manualTimes: c.posts.times }, 'البوستات', 5) : ''}${c.kinds.story ? timeFields('s', { ...c.stories, manualTimes: c.stories.times }, 'الاستوري', 5) : ''}
      ${c.kinds.reel ? `<div class="cp-dist"><label><input type="radio" name="dist" data-f="distribute" value="perDay" ${c.distribute !== 'duration' ? 'checked' : ''}> احسب المدة من عدد الفيديوهات يوميًا</label><label><input type="radio" name="dist" data-f="distribute" value="duration" ${c.distribute === 'duration' ? 'checked' : ''}> احسب عدد الفيديوهات يوميًا من المدة</label></div><div class="cp-wd">${DAYS.map((d, i) => `<label class="${!wd || wd.includes(i) ? 'on' : ''}"><input type="checkbox" data-wd="${i}" ${!wd || wd.includes(i) ? 'checked' : ''}>${d}</label>`).join('')}</div>` : ''}
      <div data-dyn="sched">${schedDyn(c)}</div></div></div>`;
  }

  // ---------------------------------------------------------------- 6. إعدادات النشر
  function secSettings(c) {
    const L = V.list || {}; const live = L.mode === 'LIVE'; const lock = (t, sub) => `<div class="cpx-lock"><span>✓</span><div><b>${t}</b><small>${sub}</small></div></div>`;
    return `<div class="cpx-card" id="s6"><div class="cpx-h"><b>6</b><span>إعدادات النشر</span></div><div class="cpx-b">
      <div class="cpx-mode"><span class="${live ? '' : 'on'}">⚗ محاكاة (تجربة)</span><span class="${live ? 'on live' : ''}">● حقيقي (فيسبوك)</span></div><div class="cp-mut">الوضع ده عام للسيستم — تفعيل الحملة <b>مبيغيّرهوش</b>. ${live && L.liveAllowed ? 'النشر الحقيقي مفتوح.' : 'النشر الحقيقي مقفول حاليًا.'}</div>
      <div class="cpx-switch"><span>النشر الأوتوماتيك (تنفيذ الجدولة تلقائيًا)</span><i class="${L.automation ? 'on' : ''}"></i><small>${L.automation ? 'شغّال' : 'مقفول'} — بيتغيّر من الهيدر فقط</small></div>
      <label class="cpx-switch"><span>إشعار عند نجاح كل نشر</span><input type="checkbox" data-f="notifySuccess" ${c.notifySuccess ? 'checked' : ''}><small>تنبيه داخل السيستم لكل منشور بيتنشر من الحملة دي</small></label>
      ${lock('إشعار عند الفشل', 'دايمًا مفعّل — أي فشل بيظهر كتنبيه')}${lock('إعادة المحاولة الآمنة', 'محاولات محدودة بفاصل متزايد، ومفيش نشر مرتين لنفس العنصر حتى بعد Restart')}${lock('منع التكرار', 'نفس الفيديو مرة واحدة لكل صفحة في الجولة، ونفس النص ما بيتكررش')}${lock('حماية المخزون وحدود ميتا', 'بيوقف نشر منتج خلص، وبيهدّى لما ميتا تطلب كده، وبيسيب أولوية للإعلانات')}
      <div class="cpx-sep"></div><b>عند انتهاء الفيديوهات</b><div class="cp-mut">تنبيه قبل آخر نشر بـ 3 أيام، وبعدها نشر الفيديوهات بيقف وبيستنى قرارك — مفيش تكرار تلقائي.</div>
      ${[['ASK', 'إرسال تنبيه وسؤالي عن الخطوة التالية', 'أضيف فيديوهات جديدة أو أعيد جدولة القديمة أو أنهي الحملة.'], ['WAIT', 'انتظار فيديوهات جديدة ثم الاستكمال', 'النشر يقف، ويكمّل لما أرفع فيديوهات.'], ['STOP', 'إيقاف نشر الفيديوهات نهائيًا', 'الحملة تنتهي بعد آخر فيديو.']].map(([v, l, s]) => `<label class="cpx-opt ${c.onVideosEnd === v ? 'on' : ''}"><input type="radio" name="oe" data-f="onEnd" value="${v}" ${c.onVideosEnd === v ? 'checked' : ''}><span><b>${l}</b><small>${s}</small></span></label>`).join('')}
      <label class="cp-chk"><input type="checkbox" data-f="pvid" ${c.posts.withVideo ? 'checked' : ''}> البوست ينزل بفيديو (من فيديوهات الحملة) بدل ما ينزل كلام أو صورة بس</label>
      <label class="cp-chk"><input type="checkbox" data-f="cont" ${c.posts.continueAfterVideos ? 'checked' : ''}> كمّل البوستات والاستوري بعد ما الفيديوهات تخلص</label></div></div>`;
  }

  // ---------------------------------------------------------------- 7. المعاينة النهائية (phone)
  function phoneHtml(p) {
    if (!p || p.failed) return `<div class="cpx-phone"><div class="cpx-scr empty">${p?.failed ? 'مقدرتش أحمّل المعاينة.' : 'مفيش محتوى للمعاينة لسه.'}</div></div>`;
    const m = p.media || { type: 'none' }; const vid = m.type === 'video' && m.url; const img = m.type === 'image' && m.url;
    const media = vid ? `<video src="${esc(m.url)}" controls playsinline preload="metadata"></video>` : img ? `<img src="${esc(m.url)}" alt="">` : '';
    const pn = esc(p.pageName || 'الصفحة'); const av = `<span class="cpx-av">${pn.slice(0, 1)}</span>`;
    let inner;
    if (p.kind === 'post') inner = `<div class="cpx-fb"><div class="cpx-fbh">${av}<div><b>${pn}</b><small>${p.time ? `${ap(p.time)} · ` : ''}🌐 ${p.draft ? 'معاينة تقديرية' : ''}</small></div></div><div class="cpx-fbt">${esc(p.text || '')}</div>${media ? `<div class="cpx-fbm">${media}</div>` : ''}<div class="cpx-fba"><span>👍 أعجبني</span><span>💬 تعليق</span><span>↪ مشاركة</span></div></div>`;
    else if (p.kind === 'story') inner = `<div class="cpx-scr story">${media || '<div class="cpx-nomedia">محتاج صورة</div>'}<div class="cpx-sbar"><i></i></div><div class="cpx-top">${av}<b>${pn}</b></div>${p.overlay || p.text ? `<div class="cpx-ov">${esc(p.overlay || p.text)}</div>` : ''}</div>`;
    else inner = `<div class="cpx-scr reel">${media || '<div class="cpx-nomedia">مفيش فيديو</div>'}<div class="cpx-top">${av}<b>${pn}</b></div>${p.text ? `<div class="cpx-cap">${esc(p.text.slice(0, 140))}</div>` : ''}</div>`;
    return `<div class="cpx-phone"><div class="cpx-notch"></div>${inner}</div>`;
  }
  /** What to show in the phone for a kind: the REAL scheduled items when they exist, else an estimate built from the draft. */
  function previewList(c, kind) {
    const items = (V.det?.items || []).filter((i) => i.kind === kind && i.status !== 'EXCLUDED'); if (items.length) return items.map((i) => ({ real: true, id: i.id }));
    const e = eff() || c; const pg = pagesAll().find((p) => (e.pageIds || [])[0] === p.id)?.name || 'الصفحة';
    if (!e.kinds[kind]) return [];
    if (kind === 'reel') { const v = reelVids(c).find((x) => !x.excluded); return [{ draft: true, p: { kind, draft: true, pageName: pg, text: (V.mt.reel || [])[0] || '', media: v ? { type: 'video', url: mFile(c, 'videos', v.id) } : { type: 'none' } } }]; }
    const im = (c.images || []).find((x) => !x.excluded); const sv = storyVids(c).find((x) => !x.excluded);
    const media = im ? { type: 'image', url: mFile(c, 'images', im.id) } : kind === 'story' && sv ? { type: 'video', url: mFile(c, 'videos', sv.id) } : { type: 'image', url: `${B}/product-image/${c.productId}` };
    const text = kind === 'post' ? ((V.mt.post || [])[0] || V.gen.post?.text || 'نص البوست هيتكتب تلقائيًا من بيانات المنتج.') : ((V.mt.story || [])[0] || V.gen.story?.text || 'نص الاستوري');
    return [{ draft: true, p: { kind, draft: true, pageName: pg, text, overlay: kind === 'story' ? text : '', media } }];
  }
  async function loadPreview(c, id) {
    if (V.pcache[id]) return V.pcache[id]; const r = await api.get(`${B}/${c.id}/items/${encodeURIComponent(id)}/preview`).catch(() => null); V.pcache[id] = r?.item ? { ...r.item, draft: false } : { failed: true }; return V.pcache[id];
  }
  function secPreview(c) {
    const kinds = ['reel', 'post', 'story']; const ee = eff() || c; const k = ee.kinds[V.ptab] ? V.ptab : (kinds.find((x) => ee.kinds[x]) || V.ptab); const list = previewList(c, k); const i = Math.min(V.pidx[k] || 0, Math.max(0, list.length - 1)); const cur = list[i]; let ph = null; let loading = false;
    if (cur?.draft) ph = cur.p; else if (cur?.real) { ph = V.pcache[cur.id] || null; if (!ph) { loading = true; loadPreview(c, cur.id).then(() => paintSide()); } }
    return `<div class="cpx-card" id="s7"><div class="cpx-h"><b>7</b><span>المعاينة النهائية</span></div><div class="cpx-b">
      <div class="cpx-tabs">${kinds.map((x) => `<button class="cpx-tab ${k === x ? 'on' : ''}" data-ptab="${x}">${KICON[x]} ${KIND[x]}</button>`).join('')}</div>
      <div class="cpx-pv"><button class="cpx-nav" data-pnav="1" ${i >= list.length - 1 ? 'disabled' : ''}>‹</button>${loading ? '<div class="cpx-phone"><div class="cpx-scr empty">بحمّل…</div></div>' : phoneHtml(ph)}<button class="cpx-nav" data-pnav="-1" ${i <= 0 ? 'disabled' : ''}>›</button></div>
      <div class="cpx-dots">${list.slice(0, 12).map((_, n) => `<i class="${n === i ? 'on' : ''}"></i>`).join('')}</div><div class="cp-mut" style="text-align:center;">${list.length ? `<bdi dir="ltr">${i + 1} / ${list.length}</bdi>${cur?.draft ? ' — معاينة تقديرية قبل التفعيل' : ''}` : 'النوع ده مش مفعّل في الحملة.'}</div>
      ${cur?.real ? `<button class="so-btn sm" data-iopen="${esc(cur.id)}">⛶ فتح المعاينة الكاملة والتعديل</button>` : ''}</div></div>`;
  }
  // ---------------------------------------------------------------- 8. ملخص الحملة
  function problemsOf(c, e) {
    const P = []; const W = []; const R = V.ready || { problems: [], warnings: [] };
    if (!(e.pageIds || []).length) P.push('اختار صفحة واحدة على الأقل.'); if (!e.kinds.reel && !e.kinds.post && !e.kinds.story) P.push('اختار نوع محتوى واحد على الأقل.');
    if (e.kinds.reel && !reelVids(c).filter((v) => !v.excluded).length) P.push('ارفع فيديو واحد على الأقل للـ Reels (أو شيل Reels).');
    if (e.kinds.story && !(c.images || []).some((m) => !m.excluded) && !storyVids(c).length) P.push('الاستوري محتاج صورة أو فيديو مرفوع.');
    if (e.kinds.post && e.posts.mode === 'MANUAL' && !(V.mt.post || []).some((x) => x.trim())) P.push('اكتب نص البوست (أو غيّر الطريقة لتلقائي).');
    if (e.kinds.story && e.stories.mode === 'MANUAL' && !(V.mt.story || []).some((x) => x.trim())) P.push('اكتب نص الاستوري (أو غيّر الطريقة).');
    if (e.kinds.reel && e.reels?.mode === 'MANUAL' && !(V.mt.reel || []).some((x) => x.trim())) P.push('اكتب وصف الـ Reel (أو غيّر الطريقة).');
    for (const x of R.problems || []) if (!P.includes(x)) P.push(x); for (const x of R.warnings || []) W.push(x);
    return { P, W };
  }
  function secSummary(c) {
    const e = eff() || c; const dt = V.det; const { P, W } = problemsOf(c, e); const pages = (e.pageIds || []).map((id) => pagesAll().find((p) => p.id === id)?.name || id);
    const rv = reelVids(c).filter((v) => !v.excluded).length; const im = (c.images || []).filter((m) => !m.excluded).length; const sv = storyVids(c).filter((v) => !v.excluded).length;
    const kinds = ['reel', 'post', 'story'].filter((k) => e.kinds[k]).map((k) => KIND[k]).join(' + ') || '—'; const L = V.list || {};
    const per = [e.kinds.reel ? `${(dt.slotTimes || []).length} فيديو` : '', e.kinds.post ? `${timesOf(e.posts, 5).length} بوست` : '', e.kinds.story ? `${timesOf(e.stories, 5).length} استوري` : ''].filter(Boolean).join(' · ') || '—';
    const row = (l, v) => `<div class="cpx-sr"><span>${l}</span><b>${v}</b></div>`; const alerts = (L.alerts || []).filter((a) => a.campaignId === c.id);
    return `<div class="cpx-card" id="s8"><div class="cpx-h"><b>8</b><span>ملخص الحملة</span></div><div class="cpx-b">
      ${row('المنتج', esc(c.productName))}${row('الصفحات', esc(pages.join('، ') || '—'))}${row('أنواع المحتوى', kinds)}${row('فيديوهات Reels', rv)}${row('صور', im)}${row('فيديوهات استوري', sv)}${row('النشر اليومي', per)}${row('المدة', `${fdate(e.startDate)} ← ${fdate(dt.stats.endDate)}`)}${row('الوضع الحالي', L.mode === 'LIVE' ? chip('حقيقي', 'bad') : chip('محاكاة (تجربة)', 'warn'))}
      ${P.length ? `<div class="so-msg bad"><b>لازم تتصلّح قبل التفعيل:</b><ul>${P.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : (c.status === 'DRAFT' || c.status === 'PAUSED' ? '<div class="so-msg ok">الحملة جاهزة للتفعيل ✓</div>' : '')}
      ${W.length ? `<div class="so-msg warn"><ul>${W.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}${alerts.length ? `<div class="so-msg warn"><b>تنبيهات:</b><ul>${alerts.map((a) => `<li>${esc(a.message)}</li>`).join('')}</ul></div>` : ''}
    </div></div>`;
  }
  function secFoot(c) {
    const { P } = problemsOf(c, eff() || c); const ready = !P.length;
    return `<div class="cpx-foot"><button class="so-btn danger" data-cancel>${c.status === 'DRAFT' ? '🗑 إلغاء الحملة' : '⊘ إنهاء الحملة'}</button><button class="so-btn" data-savedraft>💾 حفظ كمسودة</button><button class="so-btn" data-fullprev>👁 معاينة شاملة</button>
      ${c.status === 'ACTIVE' ? `<button class="so-btn" data-pause="${esc(c.id)}">⏸ إيقاف مؤقت</button>` : ''}${c.status === 'DRAFT' ? `<button class="so-btn primary big" data-activate ${ready ? '' : 'disabled title="كمّل الناقص الأول"'}>▶ تفعيل الحملة وبدء الجدولة</button>` : ''}${c.status === 'PAUSED' ? `<button class="so-btn primary big" data-resume="${esc(c.id)}" ${ready ? '' : 'disabled'}>▶ استكمال</button>` : ''}
      ${c.status === 'AWAITING_DECISION' ? decisionPanel(c) : ''}</div>`;
  }
  function decisionPanel(c) {
    return `<div class="cp-decision"><b>الفيديوهات خلصت — اختار:</b> <button class="so-btn sm primary" data-gou>⬆ إضافة فيديوهات جديدة</button> <button class="so-btn sm" data-republish>↻ إعادة جدولة الفيديوهات السابقة</button> <button class="so-btn sm" data-end="${esc(c.id)}">⊘ إنهاء</button>
      ${V.republish ? `<div class="cp-repub"><div class="cp-fields"><label class="cp-f"><span>تاريخ البداية</span><input class="so-in" type="date" data-r="start" value="${cairoToday()}"></label><label class="cp-f"><span>فيديوهات يوميًا</span><input class="so-in" type="number" min="1" max="5" data-r="perDay" value="${c.videoPlan.perDay}"></label><label class="cp-f"><span>ميعاد أول فيديو</span><input class="so-in" type="time" data-r="first" value="${esc(c.videoPlan.firstTime)}"></label><label class="cp-f"><span>الفاصل (ساعات)</span><input class="so-in" type="number" min="1" max="12" data-r="gap" value="${c.videoPlan.gapHours}"></label></div><label class="cp-chk"><input type="checkbox" data-r="ok"> أوافق على إعادة نشر الفيديوهات السابقة على نفس الصفحات.</label> <button class="so-btn primary sm" data-republish-go>تأكيد إعادة الجدولة</button></div>` : ''}</div>`;
  }

  // ---------------------------------------------------------------- the item modal (full preview + edit + per-item media + the single trial)
  function modalHtml(c) {
    const M = V.modal; if (!M) return ''; const cur = M.list[M.i]; let body = '';
    if (!cur) body = '<div class="cp-mut">مفيش عناصر للمعاينة.</div>';
    else if (cur.draft) body = `<div class="cpx-mgrid">${phoneHtml(cur.p)}<div class="cpx-mside"><div class="so-msg warn">دي معاينة تقديرية قبل التفعيل — العناصر الحقيقية بتتبني بعد ما تفعّل الحملة.</div></div></div>`;
    else {
      const p = V.pcache[cur.id]; if (!p) { loadPreview(c, cur.id).then(() => paintModal()); body = '<div class="cp-mut" style="padding:30px;text-align:center;">بحمّل…</div>'; }
      else {
        const L = V.list || {}; const real = L.mode === 'LIVE' && L.liveAllowed; const media = [...(c.images || []).filter((m) => !m.excluded).map((m) => ({ type: 'image', id: m.id, th: mFile(c, 'images', m.id), t: m.title })), ...(p.kind === 'reel' ? [] : [...storyVids(c), ...reelVids(c)].filter((v) => !v.excluded).map((v) => ({ type: 'video', id: v.id, th: v.poster ? `${B}/${c.id}/videos/${v.id}/poster` : '', t: v.title })))];
        body = `<div class="cpx-mgrid">${phoneHtml({ ...p, kind: p.kind })}<div class="cpx-mside">
          <div class="cpx-mrow">${chip(KIND[p.kind])} ${chip((IT_CHIP[p.status] || [p.status])[0], (IT_CHIP[p.status] || [])[1] || '')} <b>${esc(p.pageName)}</b> <span class="cp-mut">${fdate(p.date)} · ${ap(p.time)}</span></div>
          ${p.error ? `<div class="so-msg bad">${esc(p.error)}</div>` : ''}${p.note ? `<div class="so-msg warn">${esc(p.note)}</div>` : ''}
          <label class="cpx-f"><span>النص (${p.kind === 'story' ? 'بيظهر على الصورة' : p.kind === 'reel' ? 'وصف الـ Reel' : 'نص البوست'})</span><textarea class="so-in" rows="${p.kind === 'post' ? 8 : 3}" data-mtext maxlength="${MAXC[p.kind]}" ${p.editable ? '' : 'disabled'}>${esc(p.text)}</textarea></label>
          ${p.editable ? '<div><button class="so-btn sm primary" data-msave>💾 حفظ النص</button></div>' : ''}
          ${p.kind !== 'reel' && p.editable ? `<div class="cpx-f"><span>ميديا المنشور ده</span><div class="cpx-pick">${p.kind === 'post' ? `<button class="cpx-pk ${p.media.type === 'none' ? 'on' : ''}" data-mpick="none:">نص فقط</button>` : ''}${media.map((m) => `<button class="cpx-pk ${p.media.mediaId === m.id ? 'on' : ''}" data-mpick="${m.type}:${esc(m.id)}" title="${esc(m.t)}">${m.th ? `<img src="${m.th}" alt="">` : '🎬'}${m.type === 'video' ? '<em>▶</em>' : ''}</button>`).join('') || '<span class="cp-mut">ارفع صور أو فيديوهات الأول (قسم 3).</span>'}</div></div>` : ''}
          <div class="cpx-mact">${p.status === 'PENDING_REVIEW' ? '<button class="so-btn primary" data-mapprove>✓ اعتمد</button>' : ''}${p.status === 'PLANNED' && c.status === 'ACTIVE' ? `<button class="so-btn ${real ? 'danger' : ''}" data-mnow>${real ? '⚠ نشر الآن (حقيقي)' : '⚗ نشر الآن (محاكاة)'}</button>` : ''}</div>
          <div class="cp-mut">${real ? 'النشر الحقيقي مفتوح — «نشر الآن» هينشر العنصر ده بس على الصفحة فعليًا بعد تأكيدك.' : 'النشر الحقيقي مقفول: «نشر الآن» بيعمل محاكاة بس ومفيش حاجة بتروح فيسبوك.'}</div></div></div>`;
      }
    }
    return `<div class="cpx-modal" data-mclose><div class="cpx-mbox"><div class="cpx-mhead"><b>معاينة المنشور</b><span><button class="so-btn sm" data-mnav="1" ${M.i >= M.list.length - 1 ? 'disabled' : ''}>‹ التالي</button> <span class="cp-mut"><bdi dir="ltr">${M.list.length ? M.i + 1 : 0} / ${M.list.length}</bdi></span> <button class="so-btn sm" data-mnav="-1" ${M.i <= 0 ? 'disabled' : ''}>السابق ›</button> <button class="so-btn sm" data-mx>✕</button></span></div>${body}</div></div>`;
  }
  function zoomHtml(c) {
    const Z = V.zoom; if (!Z) return ''; const [type, id] = Z.split(':'); const src = mFile(c, type, id);
    return `<div class="cpx-modal" data-zclose><div class="cpx-zbox">${type === 'videos' ? `<video src="${src}" controls autoplay playsinline></video>` : `<img src="${src}" alt="">`}<button class="so-btn sm" data-zx>إغلاق</button></div></div>`;
  }

  function editor() {
    const dt = V.det; if (!dt) return '<div class="so-msg warn">بحمّل الحملة…</div>'; syncMt();
    const c = dt.campaign; const editable = c.status !== 'ENDED';
    return `<div class="cp-top"><div><button class="so-btn sm" data-back>→ رجوع</button></div><div class="cp-h">${c.status === 'DRAFT' ? 'إنشاء حملة نشر منتج' : 'تعديل حملة نشر منتج'} ${chip((ST_CHIP[c.status] || [c.status])[0], (ST_CHIP[c.status] || [])[1] || '')}</div><span class="cpx-saved" data-saved>${V.saved ? '✓ اتحفظ' : ''}</span></div>${msgBox()}
      <div class="cpx-steps">${STEPS.map(([id, l], n) => `<button class="cpx-step ${V.step === id ? 'on' : ''}" data-step="${id}"><i>${n + 1}</i>${l}</button>`).join('')}</div>
      <div class="cpx-grid">
        <div class="cpx-col">${secData(c, editable)}${secKinds(c, editable)}${secUpload(c, editable)}${secContent(c, editable)}</div>
        <div class="cpx-col">${secSched(c)}${secSettings(c)}</div>
        <div class="cpx-col"><div class="cpx-sticky" data-dyn="side">${secPreview(c)}${secSummary(c)}</div></div>
      </div>
      <div data-dyn="foot">${secFoot(c)}</div><div data-dyn="modal">${modalHtml(c)}${zoomHtml(c)}</div>`;
  }

  // ================================================================== render + wiring
  function render() {
    const y = window.scrollY; V.domReady = false; root.innerHTML = `<div class="cp ${V.view === 'edit' ? 'cpx' : ''}">${V.view === 'edit' ? editor() : listView()}</div>`; V.domReady = V.view === 'edit' && !!V.det; wire(root); window.scrollTo(0, y);
  }
  /** Re-draw only the parts that depend on server data (keeps the form focus / scroll while editing). */
  function repaint(names) { const c = V.det?.campaign; if (!c) return; const fn = { sched: () => schedDyn(c), side: () => secPreview(c) + secSummary(c), foot: () => secFoot(c), modal: () => modalHtml(c) + zoomHtml(c) }; for (const n of names) { const el = q1(`[data-dyn="${n}"]`); if (!el || !fn[n]) continue; el.innerHTML = fn[n](); wire(el); } }
  const paintSide = () => repaint(['side', 'foot']); const paintModal = () => repaint(['modal']);
  const q1 = (sel) => root.querySelector(sel);
  const gather = () => {
    const v = (n) => q1(`[data-f="${n}"]`); const has = (n) => !!v(n);
    const split = (s) => String(s || '').split(/[,،\s]+/).filter(Boolean);
    const body = { pageIds: [...root.querySelectorAll('[data-pg]:checked')].map((i) => i.dataset.pg) };
    if (has('name')) body.name = v('name').value; if (has('notes')) body.notes = v('notes').value;
    body.kinds = { reel: !!v('k_reel')?.checked, post: !!v('k_post')?.checked, story: !!v('k_story')?.checked };
    if (has('startDate')) body.startDate = v('startDate').value || undefined; if (has('durationDays')) body.durationDays = Number(v('durationDays').value);
    const dist = q1('[data-f="distribute"]:checked')?.value; if (dist) body.distribute = dist;
    if (has('perDay')) body.videoPlan = { perDay: Number(v('perDay').value), firstTime: v('first').value, gapHours: Number(v('gap').value), manualTimes: split(v('times').value), weekdays: (() => { const on = [...root.querySelectorAll('[data-wd]:checked')].map((i) => Number(i.dataset.wd)); return on.length === 7 || !on.length ? null : on; })() };
    const posts = {}; const stories = {}; const reels = {};
    if (has('pperDay')) { posts.perDay = Number(v('pperDay').value); posts.firstTime = v('pfirst').value || undefined; posts.gapHours = Number(v('pgap').value); posts.times = split(v('ptimes').value); }
    if (has('sperDay')) { stories.perDay = Number(v('sperDay').value); stories.firstTime = v('sfirst').value || undefined; stories.gapHours = Number(v('sgap').value); stories.times = split(v('stimes').value); }
    const pm = q1('[data-f="pm"]:checked')?.value; if (pm) posts.mode = pm; const sm = q1('[data-f="sm"]:checked')?.value; if (sm) stories.mode = sm; const rm = q1('[data-f="rm"]:checked')?.value; if (rm) reels.mode = rm;
    if (V.mt) { posts.manualTexts = (V.mt.post || []).filter((x) => x.trim()); stories.manualTexts = (V.mt.story || []).filter((x) => x.trim()); reels.manualTexts = (V.mt.reel || []).filter((x) => x.trim()); }
    if (has('cont')) posts.continueAfterVideos = !!v('cont').checked;
    if (has('pvid')) posts.withVideo = !!v('pvid').checked;
    if (Object.keys(posts).length) body.posts = posts; if (Object.keys(stories).length) body.stories = stories; if (Object.keys(reels).length) body.reels = reels;
    if (has('buyLink')) { body.buyLink = v('buyLink').value; body.appendLink = !!v('appendLink')?.checked; } if (has('notifySuccess')) body.notifySuccess = !!v('notifySuccess').checked;
    const oe = q1('[data-f="onEnd"]:checked')?.value; if (oe) body.onVideosEnd = oe;
    return body;
  };
  // Auto-save on every change, serialised. `full` = redraw the whole form (kinds / modes / pages changed), otherwise only the server-derived parts.
  let saving = false; let again = false; let wantFull = false;
  async function autoSave(full = false) {
    wantFull = wantFull || full; if (saving) { again = true; return; } saving = true;
    try { do { again = false; await api.patch(`${B}/${V.id}`, gather()); } while (again); V.saved = true; V.msg = null; } catch (e) { say(e.message || 'مقدرتش أحفظ', 'bad'); wantFull = true; }
    saving = false; await load().catch(() => {}); V.pcache = {}; const f = wantFull; wantFull = false;
    if (f) render(); else { repaint(['sched', 'side', 'foot']); const s = q1('[data-saved]'); if (s) s.textContent = V.saved ? '✓ اتحفظ' : ''; }
  }
  const openEdit = async (id) => { V.view = 'edit'; V.id = id; V.msg = null; V.det = null; V.up = []; V.gen = {}; V.republish = false; V.mtId = null; V.pcache = {}; V.modal = null; V.zoom = null; V.saved = false; render(); await refresh(); };

  // Reads the length from the browser. It must NEVER hang: a file the browser cannot decode (H.265 / odd MOV) fires neither event → the upload used to sit at 0% for ever, so we give up after 8 s and upload without the length / cover picture.
  function readDuration(file) { return new Promise((res) => { const v = document.createElement('video'); const url = URL.createObjectURL(file); let fin = false; const end = (o) => { if (fin) return; fin = true; clearTimeout(tm); res(o); }; const tm = setTimeout(() => { try { URL.revokeObjectURL(url); v.removeAttribute('src'); v.load(); } catch { /* ignore */ } end({ d: 0, v: null, url: null }); }, 8000); v.preload = 'metadata'; v.muted = true; v.onloadedmetadata = () => { const d = v.duration; end({ d: Number.isFinite(d) ? d : 0, v, url }); }; v.onerror = () => { URL.revokeObjectURL(url); end({ d: 0, v: null, url: null }); }; v.src = url; }); }
  async function poster(v, url, d) {
    if (!v) return null; try { v.currentTime = Math.min(1, Math.max(0.1, d / 3)); await new Promise((r) => { v.onseeked = r; setTimeout(r, 1500); }); const w = 320; const h = Math.round((v.videoHeight || 180) * (w / (v.videoWidth || 320))); const cv = document.createElement('canvas'); cv.width = w; cv.height = h; cv.getContext('2d').drawImage(v, 0, 0, w, h); return await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.7)); } catch { return null; } finally { URL.revokeObjectURL(url); }
  }
  function xhrUpload(url, blob, headers) { return new Promise((res, rej) => { const x = new XMLHttpRequest(); x.open('POST', url); x.withCredentials = true; for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v); x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch { /* empty */ } x.status < 300 ? res(j) : rej(new Error(j.message || `فشل الرفع (${x.status})`)); }; x.onerror = () => rej(new Error('انقطع الاتصال أثناء الرفع.')); x.send(blob); }); }
  // ---- uploads: up to 100 files, 3 at a time, automatic retries (max 3 tries, fresh link when needed), real error reasons, per-file + total progress
  const UP_PAR = 3, UP_TRIES = 3; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const mbf = (n) => `${Math.round(n / 1048576)} ميجا`;
  /** Direct browser → R2 with a short-lived presigned PUT (no cookies, no server in the middle) — the progress bar is the real upload. Rejects with the REAL reason. */
  function xhrPut(url, blob, headers, onProg, u) {
    return new Promise((res, rej) => {
      const x = new XMLHttpRequest(); if (u) u.xhr = x; x.open('PUT', url); x.timeout = 25 * 60_000; for (const [k, v] of Object.entries(headers || {})) x.setRequestHeader(k, v);
      let frac = 0; x.upload.onprogress = (e) => { if (e.lengthComputable) { frac = e.loaded / e.total; onProg?.(frac); } };
      const fail = (m, st) => { const e = new Error(m); e.status = st; e.net = !st; rej(e); };
      x.onload = () => {
        if (x.status < 300) return res();
        if (x.status === 403) return fail('رابط الرفع انتهت صلاحيته أو التخزين رفضه (403).', 403);
        if (x.status === 400) return fail('التخزين رفض الطلب (400) — الملف أو الرابط غير صالح.', 400);
        if (x.status === 429 || x.status >= 500) return fail(`التخزين مشغول أو مش متاح مؤقتًا (${x.status}).`, x.status);
        fail(`التخزين رفض الملف (${x.status}).`, x.status);
      };
      x.onerror = () => fail(navigator.onLine === false ? 'مفيش اتصال بالإنترنت.' : frac > 0 ? `انقطع الاتصال أثناء الرفع (وصل ${Math.round(frac * 100)}%).` : 'تعذّر الاتصال بالتخزين — الشبكة أو إعداد CORS للـ Bucket.');
      x.ontimeout = () => fail('انتهت مهلة الرفع (الاتصال بطيء جدًا).');
      x.onabort = () => { const e = new Error('الرفع اتلغى.'); e.aborted = true; rej(e); };
      x.send(blob);
    });
  }
  const upBytes = (u) => u.f.size;
  const upRetryable = (e) => !(e.aborted || [413, 415].includes(e.status) || (e.status === 409 && /اتضاف قبل كده|الحد الأقصى/.test(e.message)) || e.status === 404 && /مش موجودة/.test(e.message));
  const waitOnline = async () => { for (let i = 0; i < 90 && navigator.onLine === false; i += 1) await sleep(1000); };
  const titleOfName = (n) => String(n || '').replace(/\.[a-z0-9]{2,4}$/i, '').trim().slice(0, 80);
  async function uploadOne(u) {
    const img = u.type === 'image'; const id = u.cid;
    if (!img && u.dsec === undefined) { const m = await readDuration(u.f); u.dsec = Math.round(m.d || 0); u.media = m; }
    for (let attempt = (u.tries || 0) + 1; attempt <= UP_TRIES; attempt += 1) {
      u.tries = attempt; u.status = 'up'; u.error = null; u.note = attempt > 1 ? `محاولة ${attempt} من ${UP_TRIES}` : null; if (!u.putDone) u.pct = 0; paintUps();
      try {
        if (!u.putDone) {
          let up;
          if (img) { const init = await api.post(`${B}/${id}/images/init`, { name: u.f.name, size: u.f.size, mime: u.f.type || 'image/jpeg' }); u.imageId = init.imageId; up = init.upload; }
          else if (!u.videoId) { const init = await api.post(`${B}/${id}/videos/init`, { name: u.f.name, size: u.f.size, mime: u.f.type || 'video/mp4', durationSec: u.dsec, purpose: u.purpose }); u.videoId = init.videoId; up = init.upload; }
          else { const r = await api.post(`${B}/${id}/videos/${u.videoId}/renew`, {}); if (r.done) { u.status = 'done'; u.pct = 1; return; } up = r.upload; } // same reservation, fresh link
          await xhrPut(up.url, u.f, up.headers, (p) => { u.pct = p * 0.97; paintUps(); }, u); u.putDone = true; u.pct = 0.97; paintUps();
        }
        if (img) await api.post(`${B}/${id}/images/${u.imageId}/complete`, {});
        else { const r = await api.post(`${B}/${id}/videos/${u.videoId}/complete`, { durationSec: u.dsec }); const m = u.media; const jpg = await poster(m?.v, m?.url, m?.d || u.dsec).catch(() => null); if (jpg && r.video?.id) await xhrUpload(`${B}/${id}/videos/${r.video.id}/poster`, jpg, { 'Content-Type': 'image/jpeg' }).catch(() => {}); }
        u.status = 'done'; u.pct = 1; u.error = null; u.note = null; return;
      } catch (e) {
        u.error = e.message || 'فشل الرفع'; u.xhr = null;
        if (e.status === 409 && /ماوصلش/.test(e.message)) u.putDone = false; // the file did not reach the storage → upload it again
        if (e.status === 422 || e.status === 415) { u.videoId = null; u.imageId = null; u.putDone = false; } // the server dropped the bad object
        if (e.status === 403) u.putDone = false;
        if (!upRetryable(e) || attempt >= UP_TRIES) { u.status = 'error'; u.final = !upRetryable(e); return; }
        u.status = 'retry'; u.note = `هيعيد المحاولة (${attempt + 1} من ${UP_TRIES})…`; paintUps(); await sleep(1500 * attempt * attempt); await waitOnline();
      }
    }
  }
  let upPaintQ = false;
  const paintUps = () => { if (upPaintQ) return; upPaintQ = true; requestAnimationFrame(() => { upPaintQ = false; const el = q1('[data-ups]'); if (el) el.innerHTML = upsHtml(V.up); }); };
  const upActiveN = () => V.up.filter((u) => ['wait', 'up', 'retry'].includes(u.status)).length;
  function upPump() {
    while ((V.upActive || 0) < UP_PAR) {
      const u = V.up.find((x) => x.status === 'wait'); if (!u) break; V.upActive = (V.upActive || 0) + 1; u.status = 'up';
      uploadOne(u).catch((e) => { u.status = 'error'; u.error = e.message || 'فشل الرفع'; }).finally(() => { if (u.media?.url) { try { URL.revokeObjectURL(u.media.url); } catch { /* ignore */ } } if (u.status === 'done') u.media = null; V.upActive -= 1; paintUps(); upPump(); upIdle(); });
    }
  }
  async function upIdle() {
    if (upActiveN() || (V.upActive || 0) > 0) return; const done = V.up.filter((u) => u.status === 'done'); if (!done.length && !V.up.length) return;
    const bad = V.up.filter((u) => u.status === 'error').length; const sameCamp = done.some((u) => u.cid === V.id) || V.up.some((u) => u.cid === V.id);
    V.up = V.up.filter((u) => u.status === 'error');
    if (done.length) say(bad ? `اترفع ${done.length} ملف، و${bad} فشل — اضغط «إعادة محاولة الفاشل».` : `اترفع ${done.length} ملف.`, bad ? 'warn' : 'ok'); else if (bad) say(`${bad} ملف فشل — شوف السبب تحت.`, 'warn');
    if (sameCamp) await refresh();
  }
  const storageOk = () => !!V.list?.storage?.canUpload;
  async function uploadFiles(files, type, purpose = 'reel') {
    if (!storageOk()) { say('تخزين الملفات (R2) مش متوصّل — الرفع متوقف.', 'bad'); render(); return; }
    const img = type === 'image'; const maxMb = img ? 10 : (V.list?.limits?.maxVideoMb || 300); const max = maxMb * 1048576; const id = V.id; const cc = V.det?.campaign;
    const capV = V.list?.limits?.maxVideos || 100; let room = img ? 1e9 : capV - (cc?.videos?.length || 0) - V.up.filter((u) => u.type === 'video' && u.cid === id && u.status !== 'error').length;
    const known = new Set([...(img ? (cc?.images || []) : (cc?.videos || [])).map((m) => `${titleOfName(m.title)}|${m.bytes}`), ...V.up.filter((u) => u.type === type && u.cid === id && u.status !== 'error').map((u) => `${titleOfName(u.name)}|${u.f.size}`)]);
    let skipped = 0, over = 0; const add = [];
    for (const f of files) {
      const key = `${titleOfName(f.name)}|${f.size}`; if (known.has(key)) { skipped += 1; continue; } // never upload the same file twice
      const u = { f, name: f.name, type, purpose, cid: id, pct: 0, status: 'wait', error: null, tries: 0 };
      if (f.size > max) { u.status = 'error'; u.final = true; u.error = `أكبر من ${mbf(max)}.`; }
      else if (!img && !/^video\/(mp4|quicktime)$/i.test(f.type) && !/\.(mp4|mov)$/i.test(f.name)) { u.status = 'error'; u.final = true; u.error = 'لازم MP4 أو MOV.'; }
      else if (!img && room <= 0) { over += 1; continue; } else if (!img) room -= 1;
      known.add(key); add.push(u);
    }
    V.up.push(...add); if (skipped || over) say(`${over ? `الحد الأقصى ${capV} فيديو للحملة — ${over} ملف اتخطّى. ` : ''}${skipped ? `${skipped} ملف اترفع قبل كده أو مكرر — اتخطّى.` : ''}`.trim(), 'warn');
    if (skipped || over) render(); else paintUps(); upPump();
  }
  const upRetryAll = () => { const bad = V.up.filter((u) => u.status === 'error' && !u.final); if (!bad.length) return; for (const u of bad) { u.status = 'wait'; u.tries = 0; u.error = null; u.note = null; } paintUps(); upPump(); }; // done files are never touched
  async function upDismiss(i) {
    const u = V.up[i]; if (!u || u.status !== 'error') return; V.up.splice(i, 1); paintUps();
    if (u.type === 'video' && u.videoId) api.delete(`${B}/${u.cid}/videos/${u.videoId}/pending`).catch(() => {}); // drop the half-uploaded object + its reservation
  }
  window.addEventListener('beforeunload', (e) => { if (V.up.some((u) => ['wait', 'up', 'retry'].includes(u.status))) { e.preventDefault(); e.returnValue = ''; } });
  const itemApi = (id) => `/api/social/items/${encodeURIComponent(id)}`;
  function openModal(list, i = 0) { V.modal = { list, i }; paintModal(); }
  const allItemsList = (c) => { const r = (V.det?.items || []).filter((x) => x.status !== 'EXCLUDED').map((x) => ({ real: true, id: x.id })); if (r.length) return r; return ['reel', 'post', 'story'].flatMap((k) => previewList(c, k)); };

  function wire(sc) {
    const $$ = (sel, fn) => sc.querySelectorAll(sel).forEach(fn); const q = (sel) => sc.querySelector(sel);
    const c = () => V.det?.campaign;
    // ---- list view
    $$('[data-new]', (b) => b.addEventListener('click', async () => { V.pick = true; render(); if (!V.products) { V.products = (await api.get('/api/social/products').catch(() => ({ products: [] }))).products; render(); } }));
    $$('[data-gotab]', (b) => b.addEventListener('click', () => ctx.goTab?.(b.dataset.gotab)));
    q('[data-fs]')?.addEventListener('change', (e) => { V.fs = e.target.value; render(); });
    q('[data-fq]')?.addEventListener('input', (e) => { V.fq = e.target.value; const pos = e.target.selectionStart; render(); const n = q1('[data-fq]'); n?.focus(); n?.setSelectionRange(pos, pos); });
    $$('[data-pickclose]', (b) => b.addEventListener('click', () => { V.pick = false; render(); }));
    q('[data-pq]')?.addEventListener('input', (e) => { V.q = e.target.value; const pos = e.target.selectionStart; render(); const n = q1('[data-pq]'); n?.focus(); n?.setSelectionRange(pos, pos); });
    $$('[data-pickid]', (b) => b.addEventListener('click', () => guard('بجهّز الحملة…', async () => { const r = await api.post(B, { productId: Number(b.dataset.pickid) }); V.pick = false; await openEdit(r.campaign.id); })));
    $$('[data-edit]', (b) => b.addEventListener('click', () => openEdit(b.dataset.edit)));
    $$('[data-back]', (b) => b.addEventListener('click', async () => { V.view = 'list'; V.id = null; V.det = null; V.msg = null; V.modal = null; await refresh(); }));
    $$('[data-ack]', (b) => b.addEventListener('click', async () => { await api.post('/api/social/alerts/ack', { id: b.dataset.ack }).catch(() => {}); await refresh(); }));
    $$('[data-pause]', (b) => b.addEventListener('click', () => guard('بوقّف الحملة…', async () => { const r = await api.post(`${B}/${b.dataset.pause}/pause`, {}); say(`الحملة اتوقفت (اتشال ${r.removed} عنصر مجدول — هيتجدولوا تاني عند الاستكمال).`); })));
    $$('[data-resume]', (b) => b.addEventListener('click', () => guard('باستكمل الحملة…', async () => { const r = await api.post(`${B}/${b.dataset.resume}/resume`, {}); say(`الحملة كمّلت: اتجدول ${r.plan?.created ?? 0} عنصر.`); })));
    $$('[data-end]', (b) => b.addEventListener('click', () => { if (!confirm('تنهي الحملة؟ هتتشال العناصر المجدولة اللي لسه ماتنشرتش. اللي اتنشر فعلًا مش هيتأثر.')) return; guard('بنهي الحملة…', async () => { await api.post(`${B}/${b.dataset.end}/end`, {}); say('الحملة اتنهت.'); }); }));
    $$('[data-del]', (b) => b.addEventListener('click', () => { if (!confirm('تمسح الحملة وملفاتها نهائيًا؟')) return; guard('بمسح…', async () => { await api.delete(`${B}/${b.dataset.del}`); say('اتمسحت.'); }); }));
    $$('[data-decide]', (b) => b.addEventListener('click', async () => {
      const a = b.dataset.decide; const id = b.dataset.cid;
      if (a === 'END') { if (!confirm('تنهي الحملة؟')) return; return guard('بنهي الحملة…', async () => { await api.post(`${B}/${id}/decision`, { action: 'END' }); say('الحملة اتنهت.'); }); }
      await openEdit(id); if (a === 'REPUBLISH') { V.republish = true; render(); }
    }));
    $$('[data-calmode]', (b) => b.addEventListener('click', () => { V.cal.mode = b.dataset.calmode; V.cal.day = V.cal.day || cairoToday(); render(); }));
    $$('[data-calday]', (b) => b.addEventListener('click', () => { V.cal.day = V.cal.day === b.dataset.calday ? null : b.dataset.calday; render(); }));
    if (V.view !== 'edit') return;

    // ---- editor: stepper
    $$('[data-step]', (b) => b.addEventListener('click', () => { V.step = b.dataset.step; document.getElementById(V.step)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); $$('[data-step]', (x) => x.classList.toggle('on', x.dataset.step === V.step)); }));
    // ---- editor: fields (save on change, live preview on input)
    const FULL = new Set(['k_reel', 'k_post', 'k_story', 'pm', 'sm', 'rm']);
    const pgSave = () => { if (c()?.status === 'ACTIVE' && V.pgOpen) { V.pgDirty = true; const n = root.querySelectorAll('[data-pg]:checked').length; const t = q1('[data-mscount]'); if (t) t.textContent = `${n} / ${root.querySelectorAll('[data-pg]').length}`; $$('[data-msname]', (r) => r.classList.toggle('on', !!r.querySelector('[data-pg]:checked'))); } else autoSave(true); };
    $$('[data-f],[data-wd]', (el) => el.addEventListener('change', () => { if (c()?.status === 'ENDED') return; autoSave(FULL.has(el.dataset.f) || el.dataset.f === 'distribute'); }));
    $$('[data-pg]', (el) => el.addEventListener('change', () => { if (c()?.status === 'ENDED') return; pgSave(); }));
    $$('[data-f]', (el) => { if (el.tagName === 'INPUT' && ['text', 'time', 'number', 'date'].includes(el.type) || el.tagName === 'TEXTAREA') el.addEventListener('input', () => paintSide()); });
    $$('[data-mt]', (el) => { el.addEventListener('input', () => { const k = el.dataset.mt; V.mt[k][Number(el.dataset.i)] = el.value; const cc = el.parentElement.querySelector('[data-cc]'); if (cc) cc.textContent = `${el.value.length} / ${MAXC[k]}`; paintSide(); }); el.addEventListener('change', () => autoSave(false)); });
    $$('[data-mtadd]', (b) => b.addEventListener('click', () => { const k = b.dataset.mtadd; V.mt[k].push(''); render(); }));
    $$('[data-mtdel]', (b) => b.addEventListener('click', () => { const [k, i] = b.dataset.mtdel.split(':'); V.mt[k].splice(Number(i), 1); autoSave(true); }));
    $$('[data-utab]', (b) => b.addEventListener('click', () => { V.utab = b.dataset.utab; render(); }));
    $$('[data-ctab]', (b) => b.addEventListener('click', () => { V.ctab = b.dataset.ctab; render(); }));
    $$('[data-ptab]', (b) => b.addEventListener('click', () => { V.ptab = b.dataset.ptab; paintSide(); }));
    $$('[data-pnav]', (b) => b.addEventListener('click', () => { const k = V.ptab; V.pidx[k] = Math.max(0, (V.pidx[k] || 0) + Number(b.dataset.pnav)); paintSide(); }));
    q('[data-angle]')?.addEventListener('change', (e) => { V.angle = e.target.value; });
    // pages multi-select (search, select all, remove chip, close on outside click)
    const msPanel = () => q1('.cpx-ms-panel'); const msSet = (open) => { const was = V.pgOpen; V.pgOpen = open; if (was && !open && V.pgDirty) { V.pgDirty = false; autoSave(true); } const p = msPanel(); if (p) p.hidden = !open; q1('[data-ms]')?.classList.toggle('open', open); if (open) setTimeout(() => q1('[data-msq]')?.focus(), 0); };
    q('[data-msopen]')?.addEventListener('click', (e) => { if (e.target.closest('[data-msrm]')) return; msSet(!V.pgOpen); });
    q('[data-msq]')?.addEventListener('input', (e) => { const t = e.target.value.trim().toLowerCase(); let n = 0; $$('[data-msname]', (r) => { const hit = !t || r.dataset.msname.includes(t); r.hidden = !hit; if (hit) n++; }); const none = q1('.cpx-ms-none'); if (none) none.hidden = n > 0; });
    $$('[data-msall]', (b) => b.addEventListener('click', () => { const on = b.dataset.msall === '1'; $$('[data-msname]', (r) => { if (r.hidden) return; const cb = r.querySelector('[data-pg]'); if (cb && !cb.disabled) cb.checked = on; }); pgSave(); }));
    $$('[data-msrm]', (x) => x.addEventListener('click', (e) => { e.stopPropagation(); const cb = q1(`[data-pg="${x.dataset.msrm}"]`); if (cb) { cb.checked = false; pgSave(); } }));
    V.msClose = () => msSet(false);
    if (!V.msBound) { V.msBound = true; document.addEventListener('click', (e) => { if (V.pgOpen && document.contains(e.target) && !e.target.closest('[data-ms]')) V.msClose?.(); }); }
    // product picker
    q('[data-prodtoggle]')?.addEventListener('click', async () => { V.prodOpen = !V.prodOpen; render(); if (V.prodOpen && !V.products) { V.products = (await api.get('/api/social/products').catch(() => ({ products: [] }))).products; render(); } });
    q('[data-pq2]')?.addEventListener('input', (e) => { V.pq = e.target.value; const pos = e.target.selectionStart; render(); const n = q1('[data-pq2]'); n?.focus(); n?.setSelectionRange(pos, pos); });
    $$('[data-prodpick]', (b) => b.addEventListener('click', () => guard('بغيّر المنتج…', async () => { await api.patch(`${B}/${V.id}`, { productId: Number(b.dataset.prodpick) }); V.prodOpen = false; V.pq = ''; say('المنتج اتغيّر.'); })));
    // uploads + drag & drop
    const pick = (attr, files) => { const fl = [...files]; if (!fl.length) return; if (attr === 'reel') uploadFiles(fl, 'video', 'reel'); else if (attr === 'story-vid') uploadFiles(fl, 'video', 'story'); else uploadFiles(fl, 'image'); };
    $$('[data-drop]', (d) => { const a = d.dataset.drop; d.addEventListener('click', (e) => { if (!d.classList.contains('dis') && e.target.tagName !== 'INPUT') d.querySelector('input').click(); }); d.addEventListener('dragover', (e) => { e.preventDefault(); d.classList.add('over'); }); d.addEventListener('dragleave', () => d.classList.remove('over')); d.addEventListener('drop', (e) => { e.preventDefault(); d.classList.remove('over'); if (!d.classList.contains('dis')) pick(a, e.dataTransfer.files); }); });
    $$('[data-ups]', (el) => { if (el._upBound) return; el._upBound = true; el.addEventListener('click', (e) => { if (e.target.closest('[data-upretry]')) upRetryAll(); const d = e.target.closest('[data-updis]'); if (d) upDismiss(Number(d.dataset.updis)); }); });
    $$('[data-up]', (inp) => inp.addEventListener('change', () => { const fl = [...inp.files]; inp.value = ''; pick(inp.dataset.up, fl); }));
    $$('[data-zoom]', (b) => b.addEventListener('click', () => { V.zoom = b.dataset.zoom; paintModal(); }));
    q('[data-zx]')?.addEventListener('click', () => { V.zoom = null; paintModal(); }); q('[data-zclose]')?.addEventListener('click', (e) => { if (e.target.hasAttribute('data-zclose')) { V.zoom = null; paintModal(); } });
    $$('[data-mdel]', (b) => b.addEventListener('click', () => { const [type, id] = b.dataset.mdel.split(':'); if (!confirm('تمسح الملف ده؟')) return; guard('بمسح الملف…', async () => { await api.delete(`${B}/${V.id}/${type === 'images' ? 'images' : 'videos'}/${id}`); say('اتمسح.'); }); }));
    $$('[data-mex]', (b) => b.addEventListener('click', () => { const [type, id, x] = b.dataset.mex.split(':'); guard('بحدّث…', async () => { await api.post(`${B}/${V.id}/media-exclude`, { list: type, mediaId: id, excluded: x === '1' }); say(x === '1' ? 'اتستبعد ومش هيتنشر.' : 'اترجّع.'); }); }));
    $$('[data-mmv]', (b) => b.addEventListener('click', () => { const [type, id, d] = b.dataset.mmv.split(':'); const cc = c(); const same = (type === 'images' ? cc.images : cc.videos).map((m) => m.id); const i = same.indexOf(id); const j = i + Number(d); if (i < 0 || j < 0 || j >= same.length) return; [same[i], same[j]] = [same[j], same[i]]; guard('بغيّر الترتيب…', async () => { await api.put(`${B}/${V.id}/media-order`, { list: type, ids: same }); say('الترتيب اتغيّر.'); }); }));
    // generate / use generated text
    $$('[data-genpost]', (b) => b.addEventListener('click', () => { const k = b.dataset.genpost; guard('بكتب محتوى من بيانات المنتج…', async () => { V.gen[k] = await api.post(`${B}/${V.id}/preview-post`, { kind: k, angle: V.angle || '', recent: V.gen[k] ? [V.gen[k].text] : [] }); say('ده مجرد معاينة — مش هيتنشر إلا لو استخدمته واعتمدته.'); }); }));
    $$('[data-usegen]', (b) => b.addEventListener('click', () => { const k = b.dataset.usegen; V.mt[k].push(V.gen[k].text); V.gen[k] = null; guard('بحفظ النص…', async () => { await api.patch(`${B}/${V.id}`, { ...(k === 'post' ? { posts: { mode: 'MANUAL', manualTexts: V.mt.post.filter((x) => x.trim()) } } : k === 'story' ? { stories: { mode: 'MANUAL', manualTexts: V.mt.story.filter((x) => x.trim()) } } : { reels: { mode: 'MANUAL', manualTexts: V.mt.reel.filter((x) => x.trim()) } }) }); say('اتضاف للنصوص اليدوية.'); }); }));
    $$('[data-regen]', (b) => b.addEventListener('click', () => { const [k, i] = b.dataset.regen.split(':'); guard('بعيد التوليد…', async () => { const r = await api.post(`${B}/${V.id}/preview-post`, { kind: k, angle: V.angle || '', recent: [V.mt[k][Number(i)] || ''] }); V.mt[k][Number(i)] = r.text; await api.patch(`${B}/${V.id}`, gather()); say('اتولّد نص جديد — راجعه.'); }); }));
    // schedule table
    $$('[data-stab]', (b) => b.addEventListener('click', () => { V.stab = b.dataset.stab; repaint(['sched']); }));
    q('[data-showexc]')?.addEventListener('change', (e) => { V.showExc = e.target.checked; repaint(['sched']); });
    $$('[data-itime]', (inp) => inp.addEventListener('change', () => guard('بغيّر الميعاد…', async () => { await api.patch(itemApi(inp.dataset.itime), { time: inp.value }); say('الميعاد اتغيّر.'); })));
    $$('[data-iexc]', (b) => b.addEventListener('click', () => { if (!confirm('تستبعد العنصر ده من الجدول؟ (ممكن ترجّعه)')) return; guard('باستبعد…', async () => { await api.post(`${itemApi(b.dataset.iexc)}/exclude`, {}); say('اتستبعد.'); }); }));
    $$('[data-ires]', (b) => b.addEventListener('click', () => guard('برجّع…', async () => { await api.post(`${itemApi(b.dataset.ires)}/restore`, {}); say('اترجّع.'); })));
    $$('[data-iopen]', (b) => b.addEventListener('click', () => { const cc = c(); const list = allItemsList(cc); const i = Math.max(0, list.findIndex((x) => x.id === b.dataset.iopen)); openModal(list, i); }));
    // footer
    q('[data-fullprev]')?.addEventListener('click', () => openModal(allItemsList(c()), 0));
    q('[data-savedraft]')?.addEventListener('click', () => guard('بحفظ المسودة…', async () => { await api.patch(`${B}/${V.id}`, gather()); V.saved = true; say('المسودة اتحفظت.'); }));
    q('[data-cancel]')?.addEventListener('click', () => { const cc = c(); if (cc.status === 'DRAFT') { if (!confirm('تلغي الحملة وتمسح مسودتها وملفاتها؟')) return; guard('بمسح المسودة…', async () => { await api.delete(`${B}/${V.id}`); V.view = 'list'; V.id = null; V.det = null; say('الحملة اتلغت.'); }); } else if (confirm('تنهي الحملة؟ هتتشال العناصر المجدولة اللي لسه ماتنشرتش.')) guard('بنهي الحملة…', async () => { await api.post(`${B}/${V.id}/end`, {}); say('الحملة اتنهت.'); }); });
    q('[data-activate]')?.addEventListener('click', () => { if (saving) { say('استنى لحظة — بيحفظ التعديلات…', 'warn'); render(); return; } guard('بفعّل الحملة وبجدول…', async () => { await api.patch(`${B}/${V.id}`, gather()); const r = await api.post(`${B}/${V.id}/activate`, {}); say(`الحملة اتفعّلت: اتجدول ${r.plan.created} عنصر (${r.plan.videos} فيديو · ${r.plan.posts} بوست · ${r.plan.stories} استوري).${r.plan.notes?.length ? ' — ' + r.plan.notes.join(' ') : ''}`, r.plan.created ? 'ok' : 'warn'); }); });
    q('[data-gou]')?.addEventListener('click', () => { V.utab = 'reel'; render(); document.getElementById('s3')?.scrollIntoView({ behavior: 'smooth' }); });
    q('[data-republish]')?.addEventListener('click', () => { V.republish = !V.republish; render(); });
    q('[data-republish-go]')?.addEventListener('click', () => {
      const g = (n) => q1(`[data-r="${n}"]`); if (!g('ok')?.checked) { say('لازم توافق صراحةً على إعادة النشر.', 'warn'); render(); return; }
      const body = { action: 'REPUBLISH', confirm: true, startDate: g('start').value, distribute: 'perDay', videoPlan: { perDay: Number(g('perDay').value), firstTime: g('first').value, gapHours: Number(g('gap').value), manualTimes: [] } };
      guard('بجدول إعادة النشر…', async () => { const r = await api.post(`${B}/${V.id}/decision`, body); V.republish = false; say(`إعادة النشر اتجدولت: ${r.plan?.created ?? 0} عنصر.`); });
    });
    // ---- item modal
    q('[data-mx]')?.addEventListener('click', () => { V.modal = null; paintModal(); });
    q('[data-mclose]')?.addEventListener('click', (e) => { if (e.target.hasAttribute('data-mclose')) { V.modal = null; paintModal(); } });
    $$('[data-mnav]', (b) => b.addEventListener('click', () => { V.modal.i = Math.max(0, Math.min(V.modal.list.length - 1, V.modal.i + Number(b.dataset.mnav))); paintModal(); }));
    const cur = () => V.modal?.list[V.modal.i]; const refreshItem = async (id) => { delete V.pcache[id]; await load().catch(() => {}); await loadPreview(c(), id); paintModal(); repaint(['sched', 'side', 'foot']); };
    q('[data-msave]')?.addEventListener('click', async () => { const it = cur(); const t = q1('[data-mtext]')?.value; try { await api.patch(itemApi(it.id), { text: t }); say('النص اتحفظ.'); } catch (e) { say(e.message, 'bad'); render(); return; } await refreshItem(it.id); });
    $$('[data-mpick]', (b) => b.addEventListener('click', async () => { const it = cur(); const [type, id] = b.dataset.mpick.split(':'); try { await api.patch(`${B}/${V.id}/items/${encodeURIComponent(it.id)}/media`, { type, mediaId: id || undefined }); } catch (e) { alert(e.message); return; } await refreshItem(it.id); }));
    q('[data-mapprove]')?.addEventListener('click', async () => { const it = cur(); const t = q1('[data-mtext]')?.value; try { await api.post(`${B}/${V.id}/items/${encodeURIComponent(it.id)}/approve`, { text: t }); say('اتعتمد وهيتنشر في ميعاده.'); } catch (e) { alert(e.message); return; } await refreshItem(it.id); });
    q('[data-mnow]')?.addEventListener('click', async () => {
      const it = cur(); const p = V.pcache[it.id]; const L = V.list || {}; const real = L.mode === 'LIVE' && L.liveAllowed;
      if (!confirm(real ? `⚠ ده نشر حقيقي: هينزل ${KIND[p.kind]} على صفحة «${p.pageName}» فعليًا دلوقتي، ومينفعش تتراجع عنه من هنا. أكمّل؟` : `النشر الحقيقي مقفول — ده هيعمل محاكاة بس للعنصر ده (مفيش حاجة هتروح فيسبوك). أكمّل؟`)) return;
      try { const r = await api.post(`${B}/${V.id}/items/${encodeURIComponent(it.id)}/publish-now`, { confirm: true }); say(r.real ? `اتنشر: ${r.item.status}` : 'اتعملت محاكاة للعنصر ده بس.', r.item.status === 'FAILED' ? 'bad' : 'ok'); } catch (e) { alert(e.message); }
      await refreshItem(it.id);
    });
  }

  // ================================================================== lifecycle
  render(); refresh();
  timer = setInterval(() => { if (!root.isConnected) return; if (V.busy || V.modal || V.zoom || V.up.some((u) => ['up', 'wait', 'retry'].includes(u.status)) || document.activeElement?.closest?.('.cp input, .cp textarea, .cp select')) return; load().then(render).catch(() => {}); }, 30000);
  return { refresh, destroy() { clearInterval(timer); } };
}
