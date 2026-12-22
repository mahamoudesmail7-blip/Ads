// socialMedia.js — makes product media PUBLISHABLE and builds the Story image with its text burned in.
//
// Meta fetches photos / videos / reels itself from a public https URL. Some of our media lives only in the database (designed page images, AI videos, cf_blobs),
// and Stories cannot carry a caption — so the Story text is drawn ON the picture (1080x1920, Egyptian-Arabic text, bundled OFL font).
//   • blob refs:  "blob:pp/<projectId>/<img_xxxxxxxx|vid_xxxxxxxx>"  → a signed, expiring public link to /api/social-media/<token>
//   • signed link: token = base64url({k: blob key, w: workspace id, e: expiry}) + "." + HMAC-SHA256 (own HKDF key, not the ads key, not the token key).
//     Only keys under "pp/" and "social/" can ever be signed; a link is bound to ONE workspace and is read inside it, so nothing crosses workspaces.
//   • remote images are fetched with an SSRF guard (https only, public IPs only, size + time limits).
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { prisma } from '../../prisma.js';
import { currentWorkspaceOrOwner, OWNER_WORKSPACE_ID } from '../../tenancy/context.js';
import { r2KeyOf, presignGet, getObject as r2Get } from './socialStorage.js';

const CONTEXT = 'ai-social-media/media-link/v1';
const nodeRequire = createRequire(import.meta.url);
/** Loaded on first use: if the native renderer is missing on a host, only Story pictures fail (clear message) — the server still boots. */
let ResvgCls = null;
const loadResvg = () => { if (!ResvgCls) { try { ResvgCls = nodeRequire('@resvg/resvg-js').Resvg; } catch { throw new Error('مكتبة رسم صورة الاستوري مش متاحة على السيرفر.'); } } return ResvgCls; };
const FONT_URL = new URL('../../../assets/fonts/Tajawal-Bold.ttf', import.meta.url);
const FONT = fs.existsSync(FONT_URL) ? fileURLToPath(FONT_URL) : null;
export const BLOB_RE = /^blob:pp\/([A-Za-z0-9_-]{3,60})\/((?:img|vid)_[0-9a-f]{8})$/;
const KEY_OK = /^(pp\/[A-Za-z0-9_-]{3,60}\/(?:ref|img_[0-9a-f]{8}|vid_[0-9a-f]{8})|social\/[0-9a-f]{40}\.png)$/;
export const LINK_TTL_MS = 2 * 24 * 3600_000;
export const MAX_REMOTE_BYTES = 15 * 1024 * 1024;
export const STORY_W = 1080; export const STORY_H = 1920;

function hmacKey() {
  const hex = process.env.SOCIAL_TOKEN_ENCRYPTION_KEY || process.env.META_TOKEN_ENCRYPTION_KEY;
  const master = Buffer.from(String(hex || '').trim(), 'hex');
  if (master.length !== 32) throw new Error('META_TOKEN_ENCRYPTION_KEY مش متظبط — مش قادر أوقّع لينكات الميديا.');
  return Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), CONTEXT, 32));
}
const b64u = (b) => Buffer.from(b).toString('base64url');
const mac = (payload) => crypto.createHmac('sha256', hmacKey()).update(payload).digest('base64url');

/** The server's PUBLIC https base (what Meta can reach). null when none is configured / it is a local address. */
export function publicBase() {
  const rail = String(process.env.RAILWAY_PUBLIC_DOMAIN || '').trim();
  const raw = String(process.env.SOCIAL_MEDIA_BASE_URL || process.env.BACKEND_URL || (rail ? `https://${rail}` : '')).trim().replace(/\/+$/, '');
  if (!/^https:\/\//i.test(raw)) return null;
  try { const h = new URL(raw).hostname; if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.localhost') || h.endsWith('.test')) return null; } catch { return null; }
  return raw;
}

/** @returns {{url:string, public:boolean}} public=false → the link is well-formed but Meta cannot reach this server (fine for SIMULATION, refused for LIVE). */
export function signMediaUrl(blobKey, { now = Date.now(), ttlMs = LINK_TTL_MS, workspaceId } = {}) {
  if (!KEY_OK.test(String(blobKey))) throw new Error('مفتاح ميديا غير مسموح.');
  const w = workspaceId ?? currentWorkspaceOrOwner().id ?? OWNER_WORKSPACE_ID;
  const payload = b64u(JSON.stringify({ k: blobKey, w, e: now + ttlMs }));
  const base = publicBase();
  return { url: `${base || 'https://server-not-public.invalid'}/api/social-media/${payload}.${mac(payload)}`, public: !!base };
}
/** @returns {{key:string, workspaceId:number}|null} null for anything tampered / expired / not allowed — the caller answers the same 404 for all of them. */
export function verifyMediaToken(token, { now = Date.now() } = {}) {
  try {
    const [payload, sig] = String(token).split('.'); if (!payload || !sig) return null;
    const a = Buffer.from(sig); const b = Buffer.from(mac(payload)); if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const o = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!KEY_OK.test(String(o.k)) || !(o.e > now) || !Number.isInteger(o.w)) return null;
    return { key: o.k, workspaceId: o.w };
  } catch { return null; }
}

// ---- blobs (cf_blobs rows; the prisma proxy already points at the current workspace's schema)
export async function readBlob(key) {
  if (!KEY_OK.test(String(key))) return null;
  const r = await prisma.cfBlob.findUnique({ where: { key } }); return r ? { data: Buffer.from(r.data), mime: r.mime } : null;
}
export async function putBlob(key, buffer, mime) {
  if (!KEY_OK.test(String(key))) throw new Error('مفتاح ميديا غير مسموح.');
  await prisma.cfBlob.upsert({ where: { key }, create: { key, data: buffer, mime, bytes: buffer.length }, update: { data: buffer, mime, bytes: buffer.length } });
}
/** Composed Story pictures are only needed while Meta fetches them — drop the ones older than 3 days. */
export async function purgeComposed(now = Date.now()) {
  const r = await prisma.cfBlob.deleteMany({ where: { key: { startsWith: 'social/' }, created_at: { lt: new Date(now - 3 * 24 * 3600_000) } } }).catch(() => ({ count: 0 })); return r.count;
}
export const blobKeyOf = (ref) => { const m = BLOB_RE.exec(String(ref || '')); return m ? `pp/${m[1]}/${m[2]}` : null; };

// ---- remote image fetch (SSRF-guarded)
const isPrivateIp = (ip) => {
  if (net.isIPv4(ip)) { const [a, b] = ip.split('.').map(Number); return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224; }
  const x = ip.toLowerCase(); return x === '::1' || x === '::' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe80') || x.startsWith('::ffff:');
};
export async function assertPublicHttps(u) {
  let url; try { url = new URL(u); } catch { throw new Error('رابط الصورة غير صالح.'); }
  if (url.protocol !== 'https:') throw new Error('رابط الصورة لازم يكون https.');
  const ips = net.isIP(url.hostname) ? [url.hostname] : (await dns.lookup(url.hostname, { all: true })).map((x) => x.address);
  if (!ips.length || ips.some(isPrivateIp)) throw new Error('رابط الصورة بيشاور على عنوان داخلي — مرفوض.');
  return url;
}
export async function fetchRemoteImage(u, { timeoutMs = 15000 } = {}) {
  let cur = u;
  for (let hop = 0; hop < 4; hop += 1) {
    const url = await assertPublicHttps(cur);
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'image/*' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { cur = new URL(res.headers.get('location'), url).toString(); continue; }
    if (!res.ok) throw new Error(`مقدرتش أنزّل الصورة (HTTP ${res.status}).`);
    const len = Number(res.headers.get('content-length') || 0); if (len > MAX_REMOTE_BYTES) throw new Error('الصورة أكبر من 15MB.');
    const buf = Buffer.from(await res.arrayBuffer()); if (buf.length > MAX_REMOTE_BYTES) throw new Error('الصورة أكبر من 15MB.');
    return buf;
  }
  throw new Error('الرابط بيحوّل كتير.');
}

// ---- Story picture with the text on it
const sniff = (b) => (b.length > 12 && b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP' ? 'image/webp' : b.slice(0, 3).toString() === 'GIF' ? 'image/gif' : null);
const xml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
/** The overlay font has no emoji glyphs — drop them (and variation selectors) so no empty boxes get drawn. */
export const overlayText = (t) => String(t || '').replace(/[\p{Extended_Pictographic}\u200d\ufe0f\u20e3]/gu, '').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, ' ').trim();
export function wrapLines(text, maxChars = 22, maxLines = 5) {
  const lines = []; let cur = '';
  for (const w of overlayText(text).split(' ').filter(Boolean)) {
    if (cur && (cur + ' ' + w).length > maxChars) { lines.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] += '…'; }
  return lines;
}
/** @returns {Buffer} 1080x1920 PNG: blurred copy of the photo as the background, the photo in the middle, the text in the safe area under it. */
export function composeStoryPng({ image, text }) {
  const mime = sniff(image); if (!mime) throw new Error('صيغة الصورة مش مدعومة (لازم PNG أو JPG أو WEBP).');
  if (!FONT) throw new Error('خط الكتابة مش موجود على السيرفر.');
  const lines = wrapLines(text, 22, 5); const size = lines.length > 3 ? 56 : 66; const lh = Math.round(size * 1.45);
  const y0 = 1360; const href = `data:${mime};base64,${image.toString('base64')}`;
  const tspans = lines.map((l, i) => `<text x="540" y="${y0 + i * lh}" text-anchor="middle" font-family="Tajawal" font-weight="700" font-size="${size}" fill="#ffffff" stroke="#000000" stroke-opacity=".35" stroke-width="2" paint-order="stroke">${xml(l)}</text>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${STORY_W}" height="${STORY_H}" viewBox="0 0 ${STORY_W} ${STORY_H}">
<defs><filter id="b" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="38"/></filter>
<linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".78"/></linearGradient>
<clipPath id="c"><rect x="60" y="260" width="960" height="960" rx="44"/></clipPath></defs>
<rect width="${STORY_W}" height="${STORY_H}" fill="#101828"/>
<image xlink:href="${href}" x="-80" y="-80" width="${STORY_W + 160}" height="${STORY_H + 160}" preserveAspectRatio="xMidYMid slice" filter="url(#b)"/>
<rect width="${STORY_W}" height="${STORY_H}" fill="#000" fill-opacity=".35"/>
<rect y="1100" width="${STORY_W}" height="820" fill="url(#g)"/>
<g clip-path="url(#c)"><rect x="60" y="260" width="960" height="960" fill="#ffffff" fill-opacity=".06"/><image xlink:href="${href}" x="60" y="260" width="960" height="960" preserveAspectRatio="xMidYMid meet"/></g>
${tspans}</svg>`;
  const Resvg = loadResvg();
  return Buffer.from(new Resvg(svg, { fitTo: { mode: 'original' }, font: { fontFiles: [FONT], loadSystemFonts: false, defaultFontFamily: 'Tajawal' } }).render().asPng());
}

/**
 * What goes to Meta for this item: blob refs become signed public links; a Story photo with text becomes the composed picture.
 * @returns {Promise<{media:object, composed?:{key:string,bytes:number}, publicLink:boolean}>}
 */
export async function resolveMedia(item, { deps = {} } = {}) {
  const m = item.media || { type: 'none' }; if (m.type === 'none' || !m.url) return { media: m, publicLink: true };
  const r2key = r2KeyOf(m.url); // a campaign video in the private bucket: Meta gets a short-lived presigned link straight to R2 (no bytes through this server)
  if (r2key && item.kind === 'story' && m.type === 'image' && overlayText(item.text)) { // a Story picture from the private bucket with text on it: compose the PNG, then Meta gets our signed link
    const o = await r2Get(r2key); if (!o) throw new Error('الصورة مش موجودة في التخزين.');
    const png = composeStoryPng({ image: o.data, text: item.text });
    const key = `social/${crypto.createHash('sha1').update(`${m.url}|${overlayText(item.text)}`).digest('hex')}.png`;
    await putBlob(key, png, 'image/png');
    const s = signMediaUrl(key); return { media: { ...m, url: s.url }, composed: { key, bytes: png.length }, publicLink: s.public };
  }
  if (r2key) { const s = presignGet(r2key, { ttlSec: 24 * 3600 }); return { media: { ...m, url: s.url }, publicLink: true }; }
  const ref = blobKeyOf(m.url);
  const loadSource = async () => {
    if (ref) { const b = await readBlob(ref); if (!b) throw new Error('الصورة مش موجودة في المخزن.'); return b.data; }
    return (deps.fetchImage || fetchRemoteImage)(m.url);
  };
  if (item.kind === 'story' && m.type === 'image' && overlayText(item.text)) {
    const png = composeStoryPng({ image: await loadSource(), text: item.text });
    const key = `social/${crypto.createHash('sha1').update(`${m.url}|${overlayText(item.text)}`).digest('hex')}.png`;
    await putBlob(key, png, 'image/png');
    const s = signMediaUrl(key); return { media: { ...m, url: s.url }, composed: { key, bytes: png.length }, publicLink: s.public };
  }
  if (ref) { const s = signMediaUrl(ref); return { media: { ...m, url: s.url }, publicLink: s.public }; }
  return { media: m, publicLink: true };
}
