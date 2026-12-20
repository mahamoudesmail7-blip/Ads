// socialContent.js — the text of a post / story / reel. Egyptian Arabic, from REAL facts only (name, price, stock, the owner's offer).
// OpenAI writes it through the central gateway; if OpenAI is unavailable (no key, no credit, bad output) a deterministic Egyptian
// template is used instead, so the plan never stops — the item is marked source: AI | TEMPLATE. A text that mentions a price or a discount
// that is not in the facts is rejected (never reaches a Page).
import crypto from 'node:crypto';

export const MAX_LEN = { post: 600, story: 110, reel: 300 };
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
  if (!offer && /(خصم|تخفيض|عرض خاص|sale|%)/i.test(t)) return 'ذكر خصم/عرض ومفيش عرض مسجّل للمنتج.';
  return null;
}

// ---- deterministic Egyptian templates (the fallback; also what the tests use). Each kind has several, picked by a stable hash + a variation index.
const T = {
  post: [
    ({ n, p, o }) => `✨ ${n}\n${p ? `السعر: ${p} جنيه بس.` : 'متاح دلوقتي.'}${o ? `\n🎁 ${o}` : ''}\nاطلبه دلوقتي والشحن لحد باب البيت 🚚 والدفع عند الاستلام.`,
    ({ n, p, o }) => `بتدوّر على ${n}؟ 👀\nعندنا الأصلي ${p ? `بـ ${p} جنيه` : 'بأحسن سعر'}.${o ? `\n🔥 ${o}` : ''}\nكلمنا دلوقتي واطلب قبل ما الكمية تخلص.`,
    ({ n, p, o }) => `${n} وصل 🎉\n${p ? `بس ${p} جنيه.` : 'اسأل عن السعر.'}${o ? ` ${o}` : ''}\nاطلب من هنا وهيوصلك في أسرع وقت، ادفع لما تستلم 👌`,
    ({ n, p, o }) => `جرّب ${n} وإنت مطمّن 💪\n${p ? `${p} جنيه بس` : 'سعر مميّز'} والدفع عند الاستلام.${o ? `\n${o}` : ''}\nابعتلنا رسالة وهنساعدك.`,
    ({ n, p, o }) => `عايز ${n}؟ هو ده 😍\n${p ? `السعر ${p} جنيه.` : ''}${o ? ` ${o}` : ''}\nالتوصيل لكل المحافظات — اطلب دلوقتي.`,
  ],
  story: [({ n, p }) => `${n}${p ? ` — ${p} جنيه` : ''} 🔥 اطلب دلوقتي`, ({ n, p }) => `جديد: ${n} ✨${p ? ` ${p} ج` : ''}`, ({ n }) => `${n} متاح دلوقتي 👆 ابعتلنا رسالة`, ({ n, p }) => `لسه ${n} موجود${p ? ` بـ ${p} جنيه` : ''} 💥`],
  reel: [
    ({ n, p }) => `شوف ${n} 😍${p ? ` بـ ${p} جنيه بس` : ''}! اطلبه دلوقتي والدفع عند الاستلام 🚚`,
    ({ n, p }) => `${n} — التجربة أحسن من الكلام 🎬${p ? ` السعر ${p} جنيه.` : ''} كلمنا واطلب.`,
    ({ n }) => `لو محتاج ${n} ده الفيديو اللي لازم تشوفه 👀 اطلب من الصفحة دلوقتي.`,
  ],
};
const pick = (arr, seed, i = 0) => arr[(parseInt(crypto.createHash('md5').update(seed).digest('hex').slice(0, 6), 16) + i) % arr.length];

export function templateCopy({ product, kind, seed = '', variant = 0 }) {
  const f = pick(T[kind] || T.post, `${product.id}|${kind}|${seed}`, variant);
  return f({ n: product.name, p: product.price ? priceStr(product.price) : '', o: product.offer || '' }).slice(0, MAX_LEN[kind]).trim();
}

const SYSTEM = `أنت كاتب محتوى سوشيال ميديا مصري لمتجر إلكتروني. اكتب بالعامية المصرية الطبيعية (مش فصحى) وبأسلوب بيع مباشر ومحترم.
قواعد صارمة: استخدم فقط المعلومات المعطاة. ممنوع تخترع سعر أو خصم أو ضمان أو خصائص. اذكر السعر فقط لو معطى، واذكر العرض فقط لو معطى بنفس صياغته.
ممنوع الادّعاءات الطبية (يعالج/شفاء/بدون آثار جانبية) وممنوع "مضمون 100%". لا تكرر الجمل المذكورة في recent.
الرد JSON فقط: {"text": "..."} والنص لا يتعدى الحد المعطى في maxLen.`;

/** @returns {{text:string, source:'AI'|'TEMPLATE', note?:string}} never throws. `deps.generate` replaces the gateway in tests. */
export async function writeCopy({ product, kind, pageName = '', seed = '', recent = [], aiAllowed = true, deps = {} }) {
  let note = null;
  if (aiAllowed) {
    try {
      const generate = deps.generate || (await import('../aiGateway/index.js')).generateText;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const r = await generate({ feature: 'social_content', system: SYSTEM, jsonMode: true, maxTokens: 400, force: attempt > 0, promptVersion: 'social-1', productId: product.id,
          messages: [{ role: 'user', content: JSON.stringify({ kind, maxLen: MAX_LEN[kind], page: pageName, product: { name: product.name, price: product.price ? priceStr(product.price) + ' جنيه' : null, offer: product.offer || null, note: product.note || null, stock: product.stockState === 'LOW' ? 'الكمية قليلة' : null }, recent: recent.slice(0, 6), variation: attempt }) }] });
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
  return { text: `${templateCopy({ product, kind, seed, variant: 0 })} #${normText(seed).slice(-4) || '1'}`.slice(0, MAX_LEN[kind]), source: 'TEMPLATE', note };
}
