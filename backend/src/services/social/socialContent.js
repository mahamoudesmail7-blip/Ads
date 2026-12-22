// socialContent.js — the text of a post / story / reel. Egyptian Arabic, from REAL facts only (name, price, stock, the owner's offer).
// OpenAI writes it through the central gateway; if OpenAI is unavailable (no key, no credit, bad output) a deterministic Egyptian
// template is used instead, so the plan never stops — the item is marked source: AI | TEMPLATE. A text that mentions a price or a discount
// that is not in the facts is rejected (never reaches a Page).
import crypto from 'node:crypto';

export const MAX_LEN = { post: 600, story: 110, reel: 300 };
/** A short, natural product name for posts/stories: cut at the first separator (– - | : ، مع), then at most 5 words / 38 characters. */
export function shortName(name, { maxWords = 5, maxChars = 38 } = {}) {
  let n = String(name || '').replace(/\s+/g, ' ').trim();
  const cut = n.search(/\s[–—\-|:]\s|[،,:|]|\sمع\s|\sبتصميم\s|\sمزود\s/); if (cut > 6) n = n.slice(0, cut).trim();
  let words = n.split(' ');
  if (words.length > maxWords) { words = words.slice(0, maxWords); n = words.join(' '); }
  // never end on a dangling connector / lone number ("… تثبت على", "… بدون", "… وأجهزة", "… 3")
  while (words.length > 2 && /^(على|بدون|مع|في|من|الى|إلى|عن|ب|ل|و\S*|\d+|[0-9٠-٩]+)$/.test(words[words.length - 1])) words.pop();
  n = words.join(' ');
  if (n.length > maxChars) { n = n.slice(0, maxChars); n = n.slice(0, Math.max(n.lastIndexOf(' '), 8)); }
  return n.replace(/[\s–—\-|:،,]+$/, '').trim() || String(name || '').slice(0, maxChars);
}
const BANNED = /(يعالج|بيعالج|شفاء|مضمون 100|بدون آثار جانبية|اضمن|garantee|guarantee|cure|treat)/i; // no medical / absolute-claim wording
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const toLatin = (s) => String(s).replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
export const normText = (s) => toLatin(s).toLowerCase().replace(/[\u064B-\u065F\u0670]/g, '').replace(/[إأآا]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
export const fingerprint = (s) => crypto.createHash('sha1').update(normText(s)).digest('hex').slice(0, 16);
const shingles = (s) => { const w = normText(s).split(' ').filter(Boolean); const out = new Set(); for (let i = 0; i + 2 < w.length; i += 1) out.add(w.slice(i, i + 3).join(' ')); if (!out.size) for (const x of w) out.add(x); return out; };
export function similarity(a, b) { const A = shingles(a), B = shingles(b); if (!A.size || !B.size) return 0; let inter = 0; for (const x of A) if (B.has(x)) inter += 1; return inter / (A.size + B.size - inter); }
/** True when `text` repeats (or nearly repeats, ≥ 0.8 shingle overlap) any text in `recent`. */
export const isDuplicate = (text, recent = []) => { const fp = fingerprint(text); return recent.some((r) => fingerprint(r) === fp || similarity(text, r) >= 0.8); };

const priceStr = (n) => (Number.isInteger(n) ? String(n) : String(n).replace(/\.0+$/, ''));
/** Every number the text mentions next to a currency word must equal the real price (or appear in the owner's offer). */
export function factCheck(text, { price, offer }) {
  const t = toLatin(text);
  if (BANNED.test(t)) return 'عبارة ممنوعة (ادّعاء طبي أو ضمان مطلق).';
  const allowed = new Set([...(price ? [priceStr(price)] : []), ...(toLatin(offer || '').match(/\d+(?:\.\d+)?/g) || [])]);
  for (const m of t.matchAll(/(\d+(?:[.,]\d+)?)\s*(جنيه|ج\.?م|egp|le\b|£)/gi)) if (!allowed.has(m[1].replace(',', '.'))) return `رقم سعر مش من بيانات المنتج (${m[1]}).`;
  if (!/(الكمية|قطع)/.test(offer || '') && /(قبل ما الكمي[ةه]|الكمي[ةه] (?:محدود|هتخلص|تخلص|على وشك)|اخر قطع|آخر قطع|اخر قطعه|لفترة محدودة|كمية محدودة)/.test(t)) return 'ادّعاء ندرة/كمية محدودة مش مسجّل في بيانات المنتج.';
  if (!offer && /(خصم|تخفيض|عرض خاص|sale|%)/i.test(t)) return 'ذكر خصم/عرض ومفيش عرض مسجّل للمنتج.';
  return null;
}

// ---- deterministic Egyptian templates (the fallback; also what the tests use). Each kind has several, picked by a stable hash + a variation index.
const T = {
  // No availability claim unless the stock is KNOWN (a = true), no scarcity, no "original"/"best price" claims, no price unless confirmed (p).
  post: [
    ({ n, p, o }) => `✨ ${n}\n${p ? `السعر: ${p} جنيه.` : 'اسأل عن السعر والتفاصيل في الرسايل.'}${o ? `\n🎁 ${o}` : ''}\nاطلبه والشحن لحد باب البيت 🚚 والدفع عند الاستلام.`,
    ({ n, p, o }) => `بتدوّر على ${n}؟ 👀\n${p ? `عندنا بـ ${p} جنيه.` : 'ابعتلنا نعرّفك بالسعر والتفاصيل.'}${o ? `\n🔥 ${o}` : ''}\nكلمنا واطلب.`,
    ({ n, p, o, a }) => `${a ? `${n} متاح دلوقتي 🎉` : `تعرّف على ${n} 🎉`}\n${p ? `بس ${p} جنيه.` : 'اسأل عن السعر.'}${o ? ` ${o}` : ''}\nاطلب من هنا وادفع لما تستلم 👌`,
    ({ n, p, o }) => `جرّب ${n} وإنت مطمّن 💪\n${p ? `${p} جنيه بس` : 'اسأل عن السعر'} والدفع عند الاستلام.${o ? `\n${o}` : ''}\nابعتلنا رسالة وهنساعدك.`,
    ({ n, p, o }) => `عايز ${n}؟ هو ده 😍\n${p ? `السعر ${p} جنيه.` : ''}${o ? ` ${o}` : ''}\nالتوصيل لكل المحافظات — اطلب دلوقتي.`,
  ],
  story: [({ n, p }) => `${n}${p ? ` — ${p} جنيه` : ''} 🔥 اطلب دلوقتي`, ({ n, p }) => `${n} ✨${p ? ` ${p} ج` : ''}`, ({ n, a }) => `${n} ${a ? 'متاح دلوقتي ' : ''}👆 ابعتلنا رسالة`, ({ n, p }) => `${n}${p ? ` بـ ${p} جنيه` : ''} 💥 اطلب من هنا`],
  reel: [
    ({ n, p }) => `شوف ${n} 😍${p ? ` بـ ${p} جنيه بس` : ''}! اطلبه والدفع عند الاستلام 🚚`,
    ({ n, p }) => `${n} — التجربة أحسن من الكلام 🎬${p ? ` السعر ${p} جنيه.` : ''} كلمنا واطلب.`,
    ({ n }) => `لو محتاج ${n} ده الفيديو اللي لازم تشوفه 👀 اطلب من الصفحة.`,
  ],
};
const CLOSERS = { post: ['الدفع عند الاستلام 🚚', 'التوصيل لكل المحافظات 📦', 'ابعتلنا رسالة وهنرد عليك 📩', 'اسأل عن أي تفاصيل في الرسايل 💬'], story: ['📩', '👆 ابعتلنا رسالة', '🚚 دفع عند الاستلام'], reel: ['الدفع عند الاستلام 🚚', 'ابعتلنا رسالة 📩'] };
const pick = (arr, seed, i = 0) => arr[(parseInt(crypto.createHash('md5').update(seed).digest('hex').slice(0, 6), 16) + i) % arr.length];

const isAvail = (p) => p.stockState === 'OK' || p.stockState === 'LOW';
export function templateCopy({ product, kind, seed = '', variant = 0 }) {
  const f = pick(T[kind] || T.post, `${product.id}|${kind}|${seed}`, variant);
  return f({ n: shortName(product.name), p: product.price ? priceStr(product.price) : '', o: product.offer || '', a: isAvail(product) }).slice(0, MAX_LEN[kind]).trim();
}

const SYSTEM = `أنت كاتب محتوى سوشيال ميديا مصري لمتجر إلكتروني. اكتب بالعامية المصرية الطبيعية (مش فصحى) وبأسلوب بيع مباشر ومحترم.
قواعد صارمة: استخدم فقط المعلومات المعطاة. ممنوع تخترع سعر أو خصم أو ضمان أو خصائص. اذكر السعر فقط لو معطى، واذكر العرض فقط لو معطى بنفس صياغته. ممنوع تقول متاح/متوفر/موجود/وصل إلا لو available=true. ممنوع أي عبارة ندرة أو استعجال (الكمية محدودة/آخر قطع/قبل ما تخلص). ممنوع كلمة "الأصلي" و"أحسن سعر".
ممنوع الادّعاءات الطبية (يعالج/شفاء/بدون آثار جانبية) وممنوع "مضمون 100%". لا تكرر الجمل المذكورة في recent.
الرد JSON فقط: {"text": "..."} والنص لا يتعدى الحد المعطى في maxLen.`;

/** @returns {{text:string, source:'AI'|'TEMPLATE', note?:string}} never throws. `deps.generate` replaces the gateway in tests. */
export async function writeCopy(args) {
  const out = await writeCopyBody(args);
  const { product, kind, deps = {} } = args; if (kind !== 'post') return out;
  let link = null; try { link = product.link || await (deps.buyLink || (async (p) => (await import('./socialCatalog.js')).buyLinkFor(p)))(product); } catch { link = null; }
  if (!link) return out;
  const tail = `\n🛒 اطلب من هنا: ${link}`; const body = out.text.slice(0, Math.max(0, MAX_LEN.post - tail.length)).trim();
  return { ...out, text: body + tail, link };
}
const ANGLES = { problem: 'ابدأ بالمشكلة اللي بيحلّها المنتج', benefits: 'ركّز على المميزات والاستخدامات', occasion: 'اربطه بمناسبة أو استخدام (حفلات، هدايا…)', trust: 'ركّز على الثقة: الدفع عند الاستلام والشحن لحد البيت', curiosity: 'ابدأ بسؤال أو جملة تثير الفضول' };
export const ANGLE_KEYS = Object.keys(ANGLES);
async function writeCopyBody({ product, kind, pageName = '', seed = '', recent = [], aiAllowed = true, deps = {}, angle = '' }) {
  let note = null;
  if (aiAllowed) {
    try {
      const generate = deps.generate || (await import('../aiGateway/index.js')).generateText;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const r = await generate({ feature: 'social_content', system: SYSTEM, jsonMode: true, maxTokens: 400, force: attempt > 0, promptVersion: 'social-1', productId: product.id,
          messages: [{ role: 'user', content: JSON.stringify({ kind, maxLen: MAX_LEN[kind], ...(ANGLES[angle] ? { angle: ANGLES[angle] } : {}), page: pageName, product: { name: shortName(product.name), available: isAvail(product), price: product.price ? priceStr(product.price) + ' جنيه' : null, offer: product.offer || null, note: product.note || null, stock: product.stockState === 'LOW' ? 'الكمية قليلة' : null }, recent: recent.slice(0, 6), variation: attempt }) }] });
        let text = ''; try { const j = JSON.parse(String(r.text).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); text = String(j.text || '').trim(); } catch { text = ''; }
        if (!text) { note = 'رد الذكاء الاصطناعي مش بصيغة صحيحة'; continue; }
        text = text.slice(0, MAX_LEN[kind]);
        const bad = factCheck(text, { price: product.price, offer: product.offer });
        if (bad) { note = `اترفض: ${bad}`; continue; }
        if (isDuplicate(text, recent)) { note = 'مكرر'; continue; }
        return { text, source: 'AI' };
      }
    } catch (e) { note = e?.errorType === 'NOT_CONFIGURED' ? 'مفتاح OpenAI مش متظبط' : 'الذكاء الاصطناعي مش متاح دلوقتي (رصيد أو شبكة)'; }
  }
  for (let v = 0; v < T[kind].length + 2; v += 1) { // a template that is not a repeat of anything recent
    const text = templateCopy({ product, kind, seed, variant: v });
    if (!isDuplicate(text, recent)) return { text, source: 'TEMPLATE', note };
  }
  // every template was already used recently: vary with a natural closing line (only facts the templates already state) — never a number/tag
  for (let v = 0; v < T[kind].length; v += 1) for (const c of CLOSERS[kind] || []) {
    const text = `${templateCopy({ product, kind, seed, variant: v })} ${c}`.slice(0, MAX_LEN[kind]).trim();
    if (!isDuplicate(text, recent)) return { text, source: 'TEMPLATE', note };
  }
  return { text: templateCopy({ product, kind, seed, variant: 0 }), source: 'TEMPLATE', note: 'نص مكرر — محتاج منتجات أكتر عشان يتنوّع' };
}
