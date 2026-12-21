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
  const V = { fq: '', fs: '', view: 'list', list: null, id: null, det: null, products: null, pick: false, q: '', up: [], cal: { mode: 'week', items: null, day: null }, msg: null, busy: false, republish: false, preview: null, vidOpen: null };
  const say = (text, kind = 'ok') => { V.msg = { text, kind }; };
  let timer = null;

  async function load() {
    const r = await api.get(B).catch((e) => { say(e.message, 'bad'); return null; }); if (r) V.list = r;
    if (V.view === 'edit' && V.id) V.det = await api.get(`${B}/${V.id}`).catch((e) => { say(e.message, 'bad'); return V.det; });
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

  // ================================================================== EDITOR
  const pagesAll = () => (ctx.pages?.() || []).filter((p) => p.hasToken && !p.fetchError);
  function libraryCard(c, d) {
    const vids = (c.videos || []).filter((v) => (v.round || 1) === c.round);
    const tiles = vids.map((v) => `<div class="cp-vid"><div class="cp-th" data-play="${esc(v.id)}">${v.poster ? `<img src="${B}/${c.id}/videos/${v.id}/poster" alt="">` : '<span>🎬</span>'}<em>${dur(v.durationSec)}</em><b>▶</b></div><div class="cp-vt" title="${esc(v.title)}">${esc(v.title)}</div><div class="cp-mut">${mb(v.bytes)}</div>${['DRAFT', 'PAUSED', 'AWAITING_DECISION', 'ACTIVE'].includes(c.status) ? `<button class="cp-x" data-vdel="${esc(v.id)}" title="مسح">×</button>` : ''}</div>`).join('');
    const ups = V.up.filter((u) => u.status !== 'done');
    return `<div class="so-card"><div class="so-chead"><span>مكتبة فيديوهات المنتج (${vids.length})</span><div><button class="so-btn primary sm" data-upbtn ${storageOk() ? '' : 'disabled title="التخزين مش متوصّل"'}>⬆ رفع فيديوهات متعددة</button><input type="file" data-upfile accept="video/mp4,video/quicktime,.mp4,.mov" multiple hidden></div></div>
      <div class="so-cbody"><div class="cp-vids ${V.allVids ? 'all' : 'strip'}">${tiles || '<div class="cp-mut">لسه مفيش فيديوهات. ارفع حتى 100 فيديو (MP4/MOV، حتى ${d?.maxMb || 120} ميجا للفيديو) دفعة واحدة.</div>'}</div>
      ${vids.length > 3 ? `<button class="cp-link" data-allvids>${V.allVids ? 'عرض أقل' : `عرض كل الفيديوهات (${vids.length})`}</button>` : ''}
      <div class="cp-ups" data-ups>${upsHtml(ups)}</div>
      ${V.preview ? `<div class="cp-modal" data-closeprev><div class="cp-mbody"><video src="${B}/${c.id}/videos/${V.preview}/file" controls autoplay playsinline></video><button class="so-btn sm">إغلاق</button></div></div>` : ''}</div></div>`;
  }
  const upsHtml = (ups) => ups.map((u) => `<div class="cp-up ${u.status}"><span class="cp-upn">${esc(u.name)}</span><div class="cp-bar"><i style="width:${Math.round((u.pct || 0) * 100)}%"></i></div><small>${u.status === 'error' ? `<span class="cp-badtxt">${esc(u.error)}</span>` : u.status === 'wait' ? 'في الانتظار' : `${Math.round((u.pct || 0) * 100)}%`}</small></div>`).join('');
  function editor() {
    const dt = V.det; if (!dt) return '<div class="so-msg warn">بحمّل الحملة…</div>';
    const c = dt.campaign; const dist = dt.distribution; const times = dt.slotTimes || []; const stats = dt.stats; const editable = c.status !== 'ENDED'; const pages = pagesAll();
    const f = (n, l, inner) => `<label class="cp-f"><span>${l}</span>${inner}</label>`;
    const sel = (n, opts, cur) => `<select class="so-in" data-f="${n}">${opts.map(([v, l]) => `<option value="${v}" ${String(cur) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    const kindCard = (k, icon, label, sub) => `<label class="cp-kind ${c.kinds[k] ? 'on' : ''}"><input type="checkbox" data-f="k_${k}" ${c.kinds[k] ? 'checked' : ''} ${editable ? '' : 'disabled'}><span class="cp-ki">${icon}</span><b>${label}</b><small>${sub}</small></label>`;
    const wd = c.videoPlan.weekdays;
    const slots = times.slice(0, 5).map((t, i) => `<div class="cp-slot"><span>🎬</span><b>الفيديو ${i + 1}</b><i>${ap(t)}</i></div>`).join('<span class="cp-arrow">←</span>');
    const needsReview = (dt.items || []).filter((i) => i.status === 'PENDING_REVIEW');
    const manual = c.posts.mode === 'MANUAL';
    return `<div class="cp-top"><div><button class="so-btn sm" data-back>→ العودة للحملات</button></div><div class="cp-h">${c.status === 'DRAFT' ? 'إنشاء حملة نشر منتج' : esc(c.name)} ${chip((ST_CHIP[c.status] || [c.status])[0], (ST_CHIP[c.status] || [])[1] || '')}</div></div>${msgBox()}
      <div class="cp-grid">
        <div class="cp-main">
          <div class="so-card"><div class="so-chead"><span>المنتج المختار</span></div><div class="so-cbody cp-prodcard"><img src="${B}/product-image/${c.productId}" alt="" onerror="this.style.visibility='hidden'"><div><b>${esc(c.productName)}</b><div class="cp-mut">${esc(c.name)}</div>${editable ? `<input class="so-in" data-f="name" value="${esc(c.name)}" placeholder="اسم الحملة" style="margin-top:8px;">` : ''}</div></div></div>
          <div class="so-card"><div class="so-chead"><span>نوع المحتوى المطلوب نشره</span></div><div class="so-cbody cp-kinds">${kindCard('reel', '▶', 'Reels', 'فيديوهات قصيرة')}${kindCard('post', '▤', 'بوستات', 'صور / نص')}${kindCard('story', '◔', 'Stories', 'استوري')}</div></div>
          <div class="so-card"><div class="so-chead"><span>اختيار صفحات النشر</span><small class="cp-mut">${(c.pageIds || []).length} مختارة</small></div><div class="so-cbody cp-pages">${pages.length ? pages.map((p) => `<label class="cp-pgc"><input type="checkbox" data-pg="${esc(p.id)}" ${(c.pageIds || []).includes(p.id) ? 'checked' : ''} ${editable ? '' : 'disabled'}><span>${esc(p.name)}</span></label>`).join('') : '<div class="cp-mut">مفيش صفحات مربوطة. اربط الصفحات من «الصفحات والربط».</div>'}</div></div>
          ${c.kinds.reel ? `<div class="so-card"><div class="so-chead"><span>إعدادات النشر والتوزيع</span></div><div class="so-cbody">
            <div class="cp-fields">
              ${f('startDate', 'تاريخ بداية الحملة', `<input class="so-in" type="date" data-f="startDate" value="${esc(c.startDate)}" min="${cairoToday()}">`)}
              ${f('perDay', 'عدد الفيديوهات يوميًا', sel('perDay', [1, 2, 3, 4, 5].map((n) => [n, n]), c.videoPlan.perDay))}
              ${f('durationDays', 'مدة النشر (أيام)', `<input class="so-in" type="number" min="1" max="120" data-f="durationDays" value="${c.durationDays}">`)}
              ${f('firstTime', 'ميعاد أول فيديو', `<input class="so-in" type="time" data-f="firstTime" value="${esc(c.videoPlan.firstTime)}">`)}
              ${f('gapHours', 'الفاصل بين الفيديوهات (ساعات)', sel('gapHours', [1, 2, 3, 4, 5, 6, 8].map((n) => [n, `${n} ساعات`]), c.videoPlan.gapHours))}
              ${f('manualTimes', 'أو مواعيد يدوية (10:00, 14:00, 18:00)', `<input class="so-in" data-f="manualTimes" value="${esc((c.videoPlan.manualTimes || []).join(', '))}" placeholder="سيبها فاضية للحساب التلقائي">`)}
            </div>
            <div class="cp-dist"><label><input type="radio" name="dist" data-f="distribute" value="perDay" ${c.distribute !== 'duration' ? 'checked' : ''}> احسب المدة من عدد الفيديوهات يوميًا</label><label><input type="radio" name="dist" data-f="distribute" value="duration" ${c.distribute === 'duration' ? 'checked' : ''}> احسب عدد الفيديوهات يوميًا من المدة</label></div>
            <div class="cp-wd">${DAYS.map((d, i) => `<label class="${!wd || wd.includes(i) ? 'on' : ''}"><input type="checkbox" data-wd="${i}" ${!wd || wd.includes(i) ? 'checked' : ''}>${d}</label>`).join('')}</div>
            <div class="cp-strip"><div><small>من</small><b>${fdate(c.startDate)}</b></div><div><small>إلى</small><b>${fdate(stats.endDate)}</b></div><div><small>النشر اليومي</small><b>${times.length} فيديو</b></div><div><small>إجمالي الفيديوهات</small><b>${(c.videos || []).filter((v) => (v.round || 1) === c.round).length}</b></div><div><small>مدة الحملة</small><b>${dist.days} أيام</b></div></div>
            <div class="cp-sched-h">جدول النشر اليومي (مثال)</div><div class="cp-sched">${slots || '<span class="cp-mut">حدد مواعيد صالحة.</span>'}</div>
          </div></div>` : ''}
          ${(dt.items || []).length ? `<div class="so-card"><div class="so-chead"><span>جدول الحملة (${dt.items.length})</span></div><div class="so-cbody" style="padding:0;max-height:340px;overflow:auto;"><table class="so-tbl"><thead><tr><th>الميعاد</th><th>الصفحة</th><th>النوع</th><th>الحالة</th><th>النص</th><th></th></tr></thead><tbody>${dt.items.slice(0, 120).map((i) => `<tr><td>${fdate(i.date)} · ${ap(i.time)}</td><td>${esc(i.pageName)}</td><td>${KIND[i.kind]}</td><td>${chip((IT_CHIP[i.status] || [i.status])[0], (IT_CHIP[i.status] || [])[1] || '')}${i.error ? `<div class="cp-badtxt">${esc(i.error)}</div>` : ''}</td><td class="cp-txt">${i.status === 'PENDING_REVIEW' ? `<textarea class="so-in" data-itxt="${esc(i.id)}" rows="3">${esc(i.text)}</textarea>` : esc(i.text.slice(0, 90))}</td><td>${i.status === 'PENDING_REVIEW' ? `<button class="so-btn sm primary" data-approve="${esc(i.id)}">✓ اعتمد</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>` : ''}
        </div>
        <div class="cp-side">
          ${c.kinds.reel ? libraryCard(c, { maxMb: V.list?.limits?.maxVideoMb }) : ''}
          ${c.kinds.post ? `<div class="so-card"><div class="so-chead"><span>إعدادات البوستات اليومية</span></div><div class="so-cbody cp-posts">
            <label class="cp-opt"><input type="radio" name="pm" data-f="pmode" value="AI" ${c.posts.mode === 'AI' ? 'checked' : ''}><span><b>إنشاء تلقائي بالذكاء الاصطناعي</b><small>كتابة بوست جديد تلقائيًا من بيانات المنتج (بدون اختراع سعر أو عرض).</small></span></label>
            <label class="cp-opt"><input type="radio" name="pm" data-f="pmode" value="MANUAL" ${manual ? 'checked' : ''}><span><b>إضافة البوست بنفسي</b><small>اكتب النصوص — بتتوزّع بالتتابع على الأيام.</small></span></label>
            <label class="cp-opt"><input type="radio" name="pm" data-f="pmode" value="AI_REVIEW" ${c.posts.mode === 'AI_REVIEW' ? 'checked' : ''}><span><b>إنشاء تلقائي مع المراجعة</b><small>يتكتب البوست وانت بتعتمده قبل النشر.</small></span></label>
            ${manual ? `<textarea class="so-in" rows="5" data-f="manualTexts" placeholder="نص بوست في كل سطر…">${esc((c.posts.manualTexts || []).join('\n'))}</textarea>` : ''}
            <div class="cp-fields">${f('ppd', 'عدد البوستات يوميًا', sel('ppd', [0, 1, 2, 3, 4, 5].map((n) => [n, n]), c.posts.perDay))}${f('ptimes', 'مواعيد البوستات (اختياري)', `<input class="so-in" data-f="ptimes" value="${esc((c.posts.times || []).join(', '))}" placeholder="12:00, 18:00">`)}</div>
            <button class="so-btn" data-genpost>✨ إنشاء بوست تلقائي</button>${V.preview === null && V.genText ? '' : ''}
            ${V.genText ? `<div class="cp-gen"><div>${esc(V.genText.text)}</div><div class="cp-mut">${V.genText.source === 'AI' ? 'كتبه الذكاء الاصطناعي' : 'من قوالب جاهزة'}${V.genText.price ? '' : ' · بدون سعر (السعر مش مؤكد)'}</div><button class="so-btn sm" data-usegen>استخدمه كنص يدوي</button> <button class="so-btn sm" data-genpost>↻ إعادة توليد</button></div>` : ''}
            <label class="cp-chk"><input type="checkbox" data-f="cont" ${c.posts.continueAfterVideos ? 'checked' : ''}> كمّل البوستات بعد ما الفيديوهات تخلص</label></div></div>` : ''}
          ${c.kinds.story ? `<div class="so-card"><div class="so-chead"><span>الاستوري اليومي</span></div><div class="so-cbody"><div class="cp-fields">${f('spd', 'عدد الاستوري يوميًا', sel('spd', [0, 1, 2, 3, 4, 5].map((n) => [n, n]), c.stories.perDay))}${f('stimes', 'مواعيد (اختياري)', `<input class="so-in" data-f="stimes" value="${esc((c.stories.times || []).join(', '))}" placeholder="13:00, 19:00">`)}</div><div class="cp-mut">صورة المنتج مع النص مكتوب عليها.</div></div></div>` : ''}
          <div class="so-card"><div class="so-chead"><span>عند انتهاء الفيديوهات</span></div><div class="so-cbody cp-posts">
            <label class="cp-opt"><input type="radio" name="oe" data-f="onEnd" value="ASK" ${c.onVideosEnd === 'ASK' ? 'checked' : ''}><span><b>إرسال تنبيه وسؤالي عن الخطوة التالية</b><small>أضيف فيديوهات جديدة أو أعيد نشرها أو أنهي الحملة.</small></span></label>
            <label class="cp-opt"><input type="radio" name="oe" data-f="onEnd" value="WAIT" ${c.onVideosEnd === 'WAIT' ? 'checked' : ''}><span><b>انتظار رفع فيديوهات جديدة ثم الاستكمال</b><small>النشر يقف، ويكمّل لوحده أول ما أرفع فيديوهات.</small></span></label>
            <label class="cp-opt"><input type="radio" name="oe" data-f="onEnd" value="STOP" ${c.onVideosEnd === 'STOP' ? 'checked' : ''}><span><b>إيقاف نشر الفيديوهات نهائيًا</b><small>الحملة تنتهي بعد آخر فيديو.</small></span></label>
            <div class="cp-mut">إعادة نشر الفيديوهات السابقة بتحصل <b>بس بموافقتك الصريحة</b> — مفيش إعادة نشر تلقائي.</div></div></div>
        </div>
      </div>
      <div class="cp-foot">
        ${c.status === 'DRAFT' ? '<button class="so-btn primary" data-activate>▶ تفعيل الحملة وبدء الجدولة</button>' : ''}
        ${c.status === 'ACTIVE' ? '<button class="so-btn" data-pause="' + esc(c.id) + '">⏸ إيقاف مؤقت</button>' : ''}
        ${c.status === 'PAUSED' ? '<button class="so-btn primary" data-resume="' + esc(c.id) + '">▶ استكمال</button>' : ''}
        ${['ACTIVE', 'PAUSED', 'AWAITING_DECISION'].includes(c.status) ? '<button class="so-btn" data-end="' + esc(c.id) + '">⊘ إنهاء الحملة</button>' : ''}
        ${c.status === 'AWAITING_DECISION' ? decisionPanel(c) : ''}
        <span class="cp-mut">${needsReview.length ? `${needsReview.length} بوست مستني اعتمادك` : ''}</span>
      </div>`;
  }
  function decisionPanel(c) {
    return `<div class="cp-decision"><b>الفيديوهات خلصت — اختار:</b> <button class="so-btn sm primary" data-upbtn2 ${storageOk() ? '' : 'disabled'}>⬆ إضافة فيديوهات جديدة</button> <button class="so-btn sm" data-republish>↻ إعادة نشر الفيديوهات السابقة</button> <button class="so-btn sm" data-end="${esc(c.id)}">⊘ إنهاء</button>
      ${V.republish ? `<div class="cp-repub"><div class="cp-fields"><label class="cp-f"><span>تاريخ البداية</span><input class="so-in" type="date" data-r="start" value="${cairoToday()}"></label><label class="cp-f"><span>فيديوهات يوميًا</span><input class="so-in" type="number" min="1" max="5" data-r="perDay" value="${c.videoPlan.perDay}"></label><label class="cp-f"><span>ميعاد أول فيديو</span><input class="so-in" type="time" data-r="first" value="${esc(c.videoPlan.firstTime)}"></label><label class="cp-f"><span>الفاصل (ساعات)</span><input class="so-in" type="number" min="1" max="12" data-r="gap" value="${c.videoPlan.gapHours}"></label></div><label class="cp-chk"><input type="checkbox" data-r="ok"> أوافق على إعادة نشر الفيديوهات السابقة على نفس الصفحات.</label> <button class="so-btn primary sm" data-republish-go>تأكيد إعادة النشر</button></div>` : ''}</div>`;
  }

  // ================================================================== render + wiring
  function render() {
    root.innerHTML = `<div class="cp">${V.view === 'edit' ? editor() : listView()}</div>`; wire();
  }
  const $$ = (sel, fn) => root.querySelectorAll(sel).forEach(fn);
  const q1 = (sel) => root.querySelector(sel);
  const gather = () => {
    const v = (n) => q1(`[data-f="${n}"]`); const has = (n) => !!v(n);
    const split = (s) => String(s || '').split(/[,،\s]+/).filter(Boolean);
    const body = { pageIds: [...root.querySelectorAll('[data-pg]:checked')].map((i) => i.dataset.pg) };
    if (has('name')) body.name = v('name').value;
    body.kinds = { reel: !!v('k_reel')?.checked, post: !!v('k_post')?.checked, story: !!v('k_story')?.checked };
    if (has('startDate')) { body.startDate = v('startDate').value || undefined; body.durationDays = Number(v('durationDays').value); body.distribute = q1('[data-f="distribute"]:checked')?.value; body.videoPlan = { perDay: Number(v('perDay').value), firstTime: v('firstTime').value, gapHours: Number(v('gapHours').value), manualTimes: split(v('manualTimes').value), weekdays: (() => { const on = [...root.querySelectorAll('[data-wd]:checked')].map((i) => Number(i.dataset.wd)); return on.length === 7 || !on.length ? null : on; })() }; }
    if (has('ppd')) { body.posts = { perDay: Number(v('ppd').value), times: split(v('ptimes').value), mode: q1('[data-f="pmode"]:checked')?.value, continueAfterVideos: !!v('cont')?.checked }; if (has('manualTexts')) body.posts.manualTexts = v('manualTexts').value.split('\n').map((x) => x.trim()).filter(Boolean); }
    if (has('spd')) body.stories = { perDay: Number(v('spd').value), times: split(v('stimes').value) };
    const oe = q1('[data-f="onEnd"]:checked')?.value; if (oe) body.onVideosEnd = oe;
    return body;
  }
  // Auto-save on every change, serialised: edits made while a save is in flight are never dropped, and the form is only re-drawn once nothing is pending.
  let saving = false; let again = false;
  async function autoSave() {
    if (saving) { again = true; return; }
    saving = true;
    try { do { again = false; await api.patch(`${B}/${V.id}`, gather()); } while (again); say('اتحفظت.'); } catch (e) { say(e.message || 'مقدرتش أحفظ', 'bad'); }
    saving = false; await load().catch(() => {}); render();
  }
  const openEdit = async (id) => { V.view = 'edit'; V.id = id; V.msg = null; V.det = null; V.up = []; V.genText = null; V.republish = false; render(); await refresh(); };

  function readDuration(file) { return new Promise((res) => { const v = document.createElement('video'); const url = URL.createObjectURL(file); v.preload = 'metadata'; v.muted = true; v.onloadedmetadata = () => { const d = v.duration; res({ d: Number.isFinite(d) ? d : 0, v, url }); }; v.onerror = () => { URL.revokeObjectURL(url); res({ d: 0, v: null, url: null }); }; v.src = url; }); }
  async function poster(v, url, d) { // one small JPEG frame (client side) so the library shows a real thumbnail
    if (!v) return null; try { v.currentTime = Math.min(1, Math.max(0.1, d / 3)); await new Promise((r) => { v.onseeked = r; setTimeout(r, 1500); }); const w = 320; const h = Math.round((v.videoHeight || 180) * (w / (v.videoWidth || 320))); const cv = document.createElement('canvas'); cv.width = w; cv.height = h; cv.getContext('2d').drawImage(v, 0, 0, w, h); return await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.7)); } catch { return null; } finally { URL.revokeObjectURL(url); }
  }
  function xhrUpload(url, blob, headers, onProg) { return new Promise((res, rej) => { const x = new XMLHttpRequest(); x.open('POST', url); x.withCredentials = true; for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v); if (onProg) x.upload.onprogress = (e) => e.lengthComputable && onProg(e.loaded / e.total); x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch { /* empty */ } x.status < 300 ? res(j) : rej(new Error(j.message || `فشل الرفع (${x.status})`)); }; x.onerror = () => rej(new Error('انقطع الاتصال أثناء الرفع.')); x.send(blob); }); }
  /** The video goes browser → R2 with a short-lived presigned PUT (no cookies, no server in the middle) — the progress bar is the real upload. */
  function xhrPut(url, blob, headers, onProg) { return new Promise((res, rej) => { const x = new XMLHttpRequest(); x.open('PUT', url); for (const [k, v] of Object.entries(headers || {})) x.setRequestHeader(k, v); if (onProg) x.upload.onprogress = (e) => e.lengthComputable && onProg(e.loaded / e.total); x.onload = () => (x.status < 300 ? res() : rej(new Error(`التخزين رفض الملف (${x.status}).`))); x.onerror = () => rej(new Error('الرفع للتخزين فشل — اتأكد من إعداد CORS للـ Bucket (موجود في إعدادات AI Social Media).')); x.onabort = () => rej(new Error('الرفع اتلغى.')); x.send(blob); }); }
  const paintUps = () => { const el = q1('[data-ups]'); if (el) el.innerHTML = upsHtml(V.up.filter((u) => u.status !== 'done')); };
  const storageOk = () => !!V.list?.storage?.canUpload;
  async function uploadFiles(files) {
    if (!storageOk()) { say('تخزين الفيديوهات (R2) مش متوصّل — رفع الفيديوهات متوقف. اربطه من تبويب «الصفحات والربط» ← تخزين الفيديوهات.', 'bad'); render(); return; }
    const max = (V.list?.limits?.maxVideoMb || 300) * 1048576; const id = V.id;
    const queue = [...files].map((f) => ({ f, name: f.name, pct: 0, status: 'wait', error: null })); V.up.push(...queue); paintUps();
    for (const u of queue) {
      if (u.f.size > max) { u.status = 'error'; u.error = `أكبر من ${Math.round(max / 1048576)} ميجا`; paintUps(); continue; }
      u.status = 'up'; paintUps();
      try {
        const m = await readDuration(u.f); const dsec = Math.round(m.d || 0);
        const init = await api.post(`${B}/${id}/videos/init`, { name: u.f.name, size: u.f.size, mime: u.f.type || 'video/mp4', durationSec: dsec });
        await xhrPut(init.upload.url, u.f, init.upload.headers, (p) => { u.pct = p * 0.97; paintUps(); });
        const r = await api.post(`${B}/${id}/videos/${init.videoId}/complete`, { durationSec: dsec });
        const jpg = await poster(m.v, m.url, m.d); if (jpg && r.video?.id) await xhrUpload(`${B}/${id}/videos/${r.video.id}/poster`, jpg, { 'Content-Type': 'image/jpeg' }).catch(() => {});
        u.status = 'done'; u.pct = 1;
      } catch (e) { u.status = 'error'; u.error = e.message; }
      paintUps();
    }
    V.up = V.up.filter((u) => u.status === 'error'); say(queue.some((u) => u.status === 'error') ? 'بعض الفيديوهات ماترفعتش — شوف الأخطاء تحت المكتبة.' : `اترفع ${queue.length} فيديو.`, queue.some((u) => u.status === 'error') ? 'warn' : 'ok');
    await refresh();
  }

  function wire() {
    $$('[data-new]', (b) => b.addEventListener('click', async () => { V.pick = true; render(); if (!V.products) { V.products = (await api.get('/api/social/products').catch(() => ({ products: [] }))).products; render(); } }));
    $$('[data-gotab]', (b) => b.addEventListener('click', () => ctx.goTab?.(b.dataset.gotab)));
    q1('[data-fs]')?.addEventListener('change', (e) => { V.fs = e.target.value; render(); });
    q1('[data-fq]')?.addEventListener('input', (e) => { V.fq = e.target.value; const pos = e.target.selectionStart; render(); const n = q1('[data-fq]'); n?.focus(); n?.setSelectionRange(pos, pos); });
    $$('[data-pickclose]', (b) => b.addEventListener('click', () => { V.pick = false; render(); }));
    q1('[data-pq]')?.addEventListener('input', (e) => { V.q = e.target.value; const pos = e.target.selectionStart; render(); const n = q1('[data-pq]'); n?.focus(); n?.setSelectionRange(pos, pos); });
    $$('[data-pickid]', (b) => b.addEventListener('click', () => guard('بجهّز الحملة…', async () => { const r = await api.post(B, { productId: Number(b.dataset.pickid) }); V.pick = false; await openEdit(r.campaign.id); })));
    $$('[data-edit]', (b) => b.addEventListener('click', () => openEdit(b.dataset.edit)));
    $$('[data-back]', (b) => b.addEventListener('click', async () => { V.view = 'list'; V.id = null; V.det = null; V.msg = null; await refresh(); }));
    $$('[data-ack]', (b) => b.addEventListener('click', async () => { await api.post('/api/social/alerts/ack', { id: b.dataset.ack }).catch(() => {}); await refresh(); }));
    $$('[data-pause]', (b) => b.addEventListener('click', () => guard('بوقّف الحملة…', async () => { const r = await api.post(`${B}/${b.dataset.pause}/pause`, {}); say(`الحملة اتوقفت (اتشال ${r.removed} عنصر مجدول — هيتجدولوا تاني عند الاستكمال).`); })));
    $$('[data-resume]', (b) => b.addEventListener('click', () => guard('باستكمل الحملة…', async () => { const r = await api.post(`${B}/${b.dataset.resume}/resume`, {}); say(`الحملة كمّلت: اتجدول ${r.plan?.created ?? 0} عنصر.`); })));
    $$('[data-end]', (b) => b.addEventListener('click', () => { if (!confirm('تنهي الحملة؟ هتتشال العناصر المجدولة اللي لسه ماتنشرتش. اللي اتنشر فعلًا مش هيتأثر.')) return; guard('بنهي الحملة…', async () => { await api.post(`${B}/${b.dataset.end}/end`, {}); say('الحملة اتنهت.'); }); }));
    $$('[data-del]', (b) => b.addEventListener('click', () => { if (!confirm('تمسح الحملة وفيديوهاتها نهائيًا؟')) return; guard('بمسح…', async () => { await api.del(`${B}/${b.dataset.del}`); say('اتمسحت.'); }); }));
    $$('[data-decide]', (b) => b.addEventListener('click', async () => {
      const a = b.dataset.decide; const id = b.dataset.cid;
      if (a === 'END') { if (!confirm('تنهي الحملة؟')) return; return guard('بنهي الحملة…', async () => { await api.post(`${B}/${id}/decision`, { action: 'END' }); say('الحملة اتنهت.'); }); }
      await openEdit(id); if (a === 'REPUBLISH') { V.republish = true; render(); }
    }));
    $$('[data-calmode]', (b) => b.addEventListener('click', () => { V.cal.mode = b.dataset.calmode; V.cal.day = V.cal.day || cairoToday(); render(); }));
    $$('[data-calday]', (b) => b.addEventListener('click', () => { V.cal.day = V.cal.day === b.dataset.calday ? null : b.dataset.calday; render(); }));

    // ---- editor
    $$('[data-f],[data-pg],[data-wd]', (el) => el.addEventListener('change', () => { if (V.det?.campaign.status === 'ENDED') return; autoSave(); }));
    q1('[data-activate]')?.addEventListener('click', () => { if (saving) { say('استنى لحظة — بيحفظ التعديلات…', 'warn'); render(); return; } guard('بفعّل الحملة وبجدول…', async () => { await api.patch(`${B}/${V.id}`, gather()); const r = await api.post(`${B}/${V.id}/activate`, {}); say(`الحملة اتفعّلت: اتجدول ${r.plan.created} عنصر (${r.plan.videos} فيديو · ${r.plan.posts} بوست · ${r.plan.stories} استوري).${r.plan.notes?.length ? ' — ' + r.plan.notes.join(' ') : ''}`, r.plan.created ? 'ok' : 'warn'); }); });
    const fileIn = q1('[data-upfile]');
    $$('[data-upbtn],[data-upbtn2]', (b) => b.addEventListener('click', () => { (q1('[data-upfile]') || fileIn)?.click(); }));
    fileIn?.addEventListener('change', () => { const fl = [...fileIn.files]; fileIn.value = ''; if (fl.length) uploadFiles(fl); });
    q1('[data-allvids]')?.addEventListener('click', () => { V.allVids = !V.allVids; render(); });
    $$('[data-play]', (b) => b.addEventListener('click', () => { V.preview = b.dataset.play; render(); }));
    q1('[data-closeprev]')?.addEventListener('click', (e) => { if (e.target.closest('video')) return; V.preview = null; render(); });
    $$('[data-vdel]', (b) => b.addEventListener('click', () => { if (!confirm('تمسح الفيديو ده؟')) return; guard('بمسح الفيديو…', async () => { await api.del(`${B}/${V.id}/videos/${b.dataset.vdel}`); say('الفيديو اتمسح.'); }); }));
    $$('[data-approve]', (b) => b.addEventListener('click', () => { const id = b.dataset.approve; const text = q1(`[data-itxt="${id}"]`)?.value; guard('باعتمد البوست…', async () => { await api.post(`${B}/${V.id}/items/${id}/approve`, { text }); say('البوست اتعتمد وهيتنشر في ميعاده.'); }); }));
    $$('[data-genpost]', (b) => b.addEventListener('click', () => guard('بكتب بوست من بيانات المنتج…', async () => { V.genText = await api.post(`${B}/${V.id}/preview-post`, { recent: V.genText ? [V.genText.text] : [] }); say('ده مجرد معاينة — مش هيتنشر إلا لو اعتمدته.'); })));
    q1('[data-usegen]')?.addEventListener('click', () => guard('بحفظ النص…', async () => { const cur = V.det.campaign.posts.manualTexts || []; await api.patch(`${B}/${V.id}`, { posts: { mode: 'MANUAL', manualTexts: [...cur, V.genText.text] } }); V.genText = null; say('اتضاف للنصوص اليدوية.'); }));
    q1('[data-republish]')?.addEventListener('click', () => { V.republish = !V.republish; render(); });
    q1('[data-republish-go]')?.addEventListener('click', () => {
      const g = (n) => q1(`[data-r="${n}"]`); if (!g('ok')?.checked) { say('لازم توافق صراحةً على إعادة النشر.', 'warn'); render(); return; }
      const body = { action: 'REPUBLISH', confirm: true, startDate: g('start').value, distribute: 'perDay', videoPlan: { perDay: Number(g('perDay').value), firstTime: g('first').value, gapHours: Number(g('gap').value), manualTimes: [] } };
      guard('بجدول إعادة النشر…', async () => { const r = await api.post(`${B}/${V.id}/decision`, body); V.republish = false; say(`إعادة النشر اتجدولت: ${r.plan?.created ?? 0} عنصر.`); });
    });
  }

  // ================================================================== lifecycle
  render(); refresh();
  timer = setInterval(() => { if (!root.isConnected) return; if (V.busy || V.up.some((u) => u.status === 'up' || u.status === 'wait') || document.activeElement?.closest?.('.cp input, .cp textarea, .cp select')) return; load().then(render).catch(() => {}); }, 30000);
  return { refresh, destroy() { clearInterval(timer); } };
}
