// «الجمهور والاستهداف» — the pure rules of Meta audiences: website rule, reuse signature, lookalike eligibility, launch targeting. No database, no network.

export const EVENTS = ['ViewContent', 'AddToCart', 'InitiateCheckout', 'Purchase'];
export const EVENT_CODE = { ViewContent: 'VC', AddToCart: 'ATC', InitiateCheckout: 'IC', Purchase: 'PUR' };
export const EVENT_AR = { ViewContent: 'شافوا المنتج', AddToCart: 'أضافوا للسلة', InitiateCheckout: 'بدأوا الشراء', Purchase: 'اشتروا' };
export const MAX_RETENTION = 180; // Meta's limit for website audiences
export const LOOKALIKE_RATIOS = [1, 2, 3, 5, 10];
export const LOOKALIKE_COUNTRIES = ['EG'];
export const LOOKALIKE_MIN_SOURCE = 100; // Meta needs at least 100 people from one country in the source
export const AUDIENCE_MODES = ['CUSTOM_AUDIENCE', 'REMARKETING', 'LOOKALIKE'];
const MAX_PICKED = 10;

export function fail(message, status = 400) { const e = new Error(message); e.status = status; throw e; }
const clean = (s) => String(s ?? '').replace(/[​-‏؜]/g, '').replace(/\s+/g, ' ').trim();
export const cleanName = (s) => { const n = clean(s); if (n.length < 3 || n.length > 100) fail('اسم الجمهور لازم يكون من 3 لـ 100 حرف.'); return n; };
export const retentionDays = (d) => { const n = Number(d); if (!Number.isInteger(n) || n < 1 || n > MAX_RETENTION) fail(`مدة الاحتفاظ لازم تكون من 1 لـ ${MAX_RETENTION} يوم.`); return n; };
const contentList = (ids) => [...new Set((ids || []).map((x) => String(x).trim()).filter((x) => /^[\w-]{6,64}$/.test(x)))].sort();

export function defaultName(label, event, days) {
  const short = clean(label).replace(/[^\p{L}\p{N}\- ]+/gu, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'All';
  return `${short}-${EVENT_CODE[event] || event}-${days}D`;
}

/** Meta's website-audience rule. contentIds empty = every product on the pixel (the caller must say so to the user). */
export function buildWebsiteRule({ pixelId, event, days, contentIds = [] }) {
  if (!/^\d{5,25}$/.test(String(pixelId || ''))) fail('اختار الـ Pixel الأول.');
  if (!EVENTS.includes(event)) fail('الحدث ده مش مدعوم.');
  const ids = contentList(contentIds);
  const filters = [{ field: 'event', operator: 'eq', value: event }];
  if (ids.length) filters.push({ operator: 'or', filters: ids.map((id) => ({ field: 'content_ids', operator: 'i_contains', value: id })) });
  return { inclusions: { operator: 'or', rules: [{ event_sources: [{ type: 'pixel', id: String(pixelId) }], retention_seconds: retentionDays(days) * 86400, filter: { operator: 'and', filters } }] } };
}

/** «pixel|event|days|ids» of a rule, or null for anything more complex than what we build (never treated as a match). */
export function ruleSignature(rule) {
  let r = rule;
  if (typeof r === 'string') { try { r = JSON.parse(r); } catch { return null; } }
  const rules = r?.inclusions?.rules;
  if (!Array.isArray(rules) || rules.length !== 1 || r.exclusions?.rules?.length) return null;
  const one = rules[0];
  const pixel = one.event_sources?.length === 1 ? String(one.event_sources[0].id) : null;
  const days = Number(one.retention_seconds) / 86400;
  let event = null, bad = false;
  const ids = [];
  const walk = (f, joinedByOr) => {
    if (!f) return;
    if (Array.isArray(f.filters)) { if (f.operator === 'or' && !f.filters.every((x) => x.field === 'content_ids')) bad = bad || f.filters.length > 1; for (const x of f.filters) walk(x, f.operator === 'or'); return; }
    if (f.field === 'event' && (f.operator === 'eq' || f.operator === '=')) event = f.value;
    else if (f.field === 'content_ids' && f.operator === 'i_contains') ids.push(String(f.value));
    else bad = true;
  };
  walk(one.filter, false);
  if (bad || !pixel || !event || !Number.isInteger(days)) return null;
  return `${pixel}|${event}|${days}|${contentList(ids).join(',')}`;
}

/** Can this audience be the source of a lookalike? Only what Meta itself reports. */
export function sourceEligibility(a) {
  if (!a) return { ok: false, reason: 'الجمهور مش موجود على الحساب.' };
  if (a.subtype === 'LOOKALIKE') return { ok: false, reason: 'مينفعش تعمل Lookalike من Lookalike.' };
  if (a.opCode && a.opCode !== 200 && a.opCode !== 441) return { ok: false, reason: a.opText || 'Meta موقفة استخدام الجمهور ده.' };
  if (!(a.sizeLow >= LOOKALIKE_MIN_SOURCE)) return { ok: false, reason: a.sizeLow > 0 ? `حجمه تقريبًا ${a.sizeLow} — محتاج ${LOOKALIKE_MIN_SOURCE} على الأقل من نفس البلد.` : 'Meta لسه مش مديّة حجم كفاية للجمهور ده (بيتجهّز أو صغير).' };
  return { ok: true, reason: null };
}

/** The audiences chosen in the launch wizard → what may be sent to Meta. Throws on anything technically invalid. */
export function cleanAudienceSelection(mode, a = {}) {
  const pick = (list) => {
    const seen = new Map();
    for (const x of Array.isArray(list) ? list : []) {
      const id = String(x?.id ?? '').trim();
      if (!/^\d{5,25}$/.test(id)) fail('فيه جمهور بمعرّف غير صالح.');
      if (!seen.has(id)) seen.set(id, { id, name: clean(x.name).slice(0, 120) || id });
    }
    if (seen.size > MAX_PICKED) fail(`أقصى عدد ${MAX_PICKED} جماهير في كل قايمة.`);
    return [...seen.values()];
  };
  const include = pick(a.include), exclude = pick(a.exclude);
  const both = include.filter((x) => exclude.some((y) => y.id === x.id));
  if (both.length) fail(`الجمهور «${both[0].name}» مختار للإضافة والاستبعاد مع بعض.`);
  if (mode === 'CUSTOM_AUDIENCE' && !include.length && !exclude.length) fail('اختار جمهور واحد على الأقل (إضافة أو استبعاد).');
  if (mode !== 'CUSTOM_AUDIENCE' && !include.length) fail(mode === 'LOOKALIKE' ? 'اختار أو اعمل Lookalike الأول.' : 'جهّز جمهور الـ Remarketing الأول.');
  return { type: mode, include, exclude, suggest: a.suggest === true };
}
