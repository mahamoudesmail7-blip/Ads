// socialStorage.js — durable, PRIVATE object storage (Cloudflare R2, S3-compatible) for the campaign videos of AI Social Media.
//
//   • Neon keeps only the video RECORD (name, size, duration, object key). The bytes live in the bucket.
//   • The bucket is private. The browser uploads straight to R2 with a short-lived presigned PUT, previews with a short-lived presigned GET, and Meta
//     fetches the video with a presigned GET too — nothing is ever public, and the video bytes never pass through this server.
//   • Workspace isolation: every key is  ws/<workspaceId>/campaigns/<campaignId>/<vid_xxxxxxxx.mp4|pst_xxxxxxxx.jpg>.  The key is always built on the
//     server from the CURRENT workspace (never taken from the client), and every presign / read / delete re-checks that the key belongs to it.
//   • When R2 is not configured nothing is stored anywhere else: uploads of new videos are refused with a clear message (code STORAGE_NOT_CONNECTED).
//     Videos stored earlier in Neon (cf_blobs, "blob:pp/…") keep working untouched.
//   • Config (env only, never printed): R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET; optional R2_ENDPOINT (a S3-compatible test endpoint)
//     and SOCIAL_MAX_VIDEO_MB. Presigning is plain SigV4 (query string, UNSIGNED-PAYLOAD) — the same thing the AWS SDK presigner produces.
import crypto from 'node:crypto';
import { currentWorkspaceOrOwner, OWNER_WORKSPACE_ID } from '../../tenancy/context.js';
import { bad } from './socialStore.js';

export const KEY_RE = /^ws\/(\d{1,9})\/campaigns\/([A-Za-z0-9_-]{3,60})\/((?:vid|pst|img)_[0-9a-f]{8}\.(?:mp4|mov|jpg|png))$/;
export const REF_RE = /^r2:(ws\/\d{1,9}\/campaigns\/[A-Za-z0-9_-]{3,60}\/(?:vid|img)_[0-9a-f]{8}\.(?:mp4|mov|jpg|png))$/;
export const maxImageBytes = () => 10 * 1024 * 1024;
export const r2KeyOf = (ref) => { const m = REF_RE.exec(String(ref || '')); return m ? m[1] : null; };
export const MAX_PRESIGN_SEC = 7 * 24 * 3600;
export const maxVideoBytes = () => Math.max(5, Math.min(1024, Number(process.env.SOCIAL_MAX_VIDEO_MB) || 300)) * 1024 * 1024;

export class StorageNotConnected extends Error {
  constructor(msg) { super(msg || 'تخزين الفيديوهات (Cloudflare R2) مش متوصّل — رفع الفيديوهات الجديدة متوقف لحد ما تربطه من إعدادات AI Social Media.'); this.name = 'StorageNotConnected'; this.status = 503; this.code = 'STORAGE_NOT_CONNECTED'; }
}

/** @returns {null | {accountId:string, accessKeyId:string, secretAccessKey:string, bucket:string, endpoint:string, region:string, custom:boolean}} */
export function r2Config(env = process.env) {
  const accessKeyId = String(env.R2_ACCESS_KEY_ID || '').trim(); const secretAccessKey = String(env.R2_SECRET_ACCESS_KEY || '').trim();
  const bucket = String(env.R2_BUCKET || '').trim(); const accountId = String(env.R2_ACCOUNT_ID || '').trim(); const custom = String(env.R2_ENDPOINT || '').trim().replace(/\/+$/, '');
  const endpoint = custom || (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '');
  if (!accessKeyId || !secretAccessKey || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || !/^https?:\/\//i.test(endpoint)) return null;
  return { accountId, accessKeyId, secretAccessKey, bucket, endpoint, region: String(env.R2_REGION || 'auto'), custom: !!custom };
}
export const isConfigured = () => !!r2Config();
function need() { const c = r2Config(); if (!c) throw new StorageNotConnected(); return c; }

export const currentWorkspaceId = () => currentWorkspaceOrOwner().id ?? OWNER_WORKSPACE_ID;
/** Server-built key for the CURRENT workspace. */
export function keyFor(campaignId, file) {
  const key = `ws/${currentWorkspaceId()}/campaigns/${campaignId}/${file}`;
  if (!KEY_RE.test(key)) throw bad('مفتاح التخزين غير صالح.');
  return key;
}
/** Every operation goes through this: the key must be well-formed AND belong to the current workspace. */
export function assertOwnKey(key) {
  const m = KEY_RE.exec(String(key || '')); if (!m) throw bad('مفتاح التخزين غير صالح.');
  if (Number(m[1]) !== Number(currentWorkspaceId())) throw bad('الملف ده مش تبع الـ Workspace الحالي.', 403);
  return key;
}

// ---------------------------------------------------------------- SigV4 presign (query-string auth)
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
const sha = (d) => crypto.createHash('sha256').update(d).digest('hex');
/** Presigned URL for ONE object (path-style: <endpoint>/<bucket>/<key>). Signs the `host` header only, payload UNSIGNED. */
export function presign(method, key, { ttlSec = 900, now = new Date(), cfg = need(), extra = {} } = {}) {
  assertOwnKey(key);
  const expires = Math.max(1, Math.min(MAX_PRESIGN_SEC, Math.floor(ttlSec)));
  const u = new URL(cfg.endpoint); const host = u.host; const path = `${u.pathname.replace(/\/+$/, '')}/${cfg.bucket}/${key.split('/').map(enc).join('/')}`;
  const amz = now.toISOString().replace(/[:-]|\.\d{3}/g, ''); const date = amz.slice(0, 8); const scope = `${date}/${cfg.region}/s3/aws4_request`;
  const q = { ...extra, 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${cfg.accessKeyId}/${scope}`, 'X-Amz-Date': amz, 'X-Amz-Expires': String(expires), 'X-Amz-SignedHeaders': 'host' };
  const canonQuery = Object.keys(q).sort().map((k) => `${enc(k)}=${enc(q[k])}`).join('&');
  const canonical = [method, path, canonQuery, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amz, scope, sha(canonical)].join('\n');
  const kSig = hmac(hmac(hmac(hmac(`AWS4${cfg.secretAccessKey}`, date), cfg.region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSig).update(toSign).digest('hex');
  return { url: `${u.protocol}//${host}${path}?${canonQuery}&X-Amz-Signature=${signature}`, expiresInSec: expires };
}
export const presignPut = (key, o = {}) => presign('PUT', key, { ttlSec: 3600, ...o });
export const presignGet = (key, o = {}) => presign('GET', key, o);

// ---------------------------------------------------------------- server-side operations (small calls only: head / first bytes / delete / posters / probe)
let sdk = null; let client = null; let clientSig = '';
async function s3() {
  const cfg = need(); const sig = `${cfg.endpoint}|${cfg.bucket}|${cfg.accessKeyId}`;
  if (!sdk) { try { sdk = await import('@aws-sdk/client-s3'); } catch { throw new StorageNotConnected('مكتبة التخزين (@aws-sdk/client-s3) مش متثبتة على السيرفر.'); } }
  if (!client || clientSig !== sig) {
    client = new sdk.S3Client({ region: cfg.region, endpoint: cfg.endpoint, forcePathStyle: true, credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey }, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', maxAttempts: 3 });
    clientSig = sig;
  }
  return { sdk, client, cfg };
}
const readAll = async (body) => { const parts = []; for await (const c of body) parts.push(Buffer.from(c)); return Buffer.concat(parts); };
const isMissing = (e) => e?.name === 'NotFound' || e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404;

/** @returns {Promise<null | {bytes:number, etag:string, mime:string}>} null = the object does not exist. */
export async function head(key) {
  assertOwnKey(key); const { sdk: A, client: c, cfg } = await s3();
  try { const r = await c.send(new A.HeadObjectCommand({ Bucket: cfg.bucket, Key: key })); return { bytes: Number(r.ContentLength) || 0, etag: String(r.ETag || '').replace(/"/g, ''), mime: r.ContentType || '' }; } catch (e) { if (isMissing(e)) return null; throw e; }
}
/** First bytes of an object (to check it really is an MP4/MOV) — a Range request, never the whole file. */
export async function firstBytes(key, n = 64) {
  assertOwnKey(key); const { sdk: A, client: c, cfg } = await s3();
  const r = await c.send(new A.GetObjectCommand({ Bucket: cfg.bucket, Key: key, Range: `bytes=0-${Math.max(0, n - 1)}` })); return readAll(r.Body);
}
export async function getObject(key) {
  assertOwnKey(key); const { sdk: A, client: c, cfg } = await s3();
  try { const r = await c.send(new A.GetObjectCommand({ Bucket: cfg.bucket, Key: key })); return { data: await readAll(r.Body), mime: r.ContentType || 'application/octet-stream' }; } catch (e) { if (isMissing(e)) return null; throw e; }
}
export async function putObject(key, buffer, mime) {
  assertOwnKey(key); const { sdk: A, client: c, cfg } = await s3();
  const r = await c.send(new A.PutObjectCommand({ Bucket: cfg.bucket, Key: key, Body: buffer, ContentType: mime, ContentLength: buffer.length })); return { etag: String(r.ETag || '').replace(/"/g, '') };
}
export async function del(key) {
  assertOwnKey(key); const { sdk: A, client: c, cfg } = await s3();
  try { await c.send(new A.DeleteObjectCommand({ Bucket: cfg.bucket, Key: key })); return true; } catch { return false; } // best effort: a leftover object is harmless (private) and tidied by the pending sweep
}

// ---------------------------------------------------------------- status + connection check (no secrets ever leave this file)
let lastCheck = null;
export function status() {
  const c = r2Config();
  let host = null; try { host = c ? new URL(c.endpoint).host : null; } catch { /* unreadable */ }
  const missing = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'].filter((k) => !String(process.env[k] || '').trim() && !(k === 'R2_ACCOUNT_ID' && String(process.env.R2_ENDPOINT || '').trim()));
  return { provider: 'r2', configured: !!c, canUpload: !!c, test: !!c?.custom, bucket: c?.bucket || null, endpointHost: host, missing: c ? [] : missing, maxVideoMb: Math.round(maxVideoBytes() / 1048576), lastCheck, corsHint: corsHint() };
}
export const corsHint = () => JSON.stringify([{ AllowedOrigins: ['https://ads-production-360b.up.railway.app'], AllowedMethods: ['PUT', 'GET', 'HEAD'], AllowedHeaders: ['content-type', 'x-amz-*'], ExposeHeaders: ['ETag'], MaxAgeSeconds: 3600 }], null, 2);
/** Write → read → presigned read → delete of one tiny object under this workspace. Proves the keys, the bucket and the signing all work. */
export async function checkConnection() {
  const t0 = Date.now();
  try {
    need(); const key = keyFor('c_storagecheck', `pst_${crypto.randomBytes(4).toString('hex')}.jpg`); const probe = crypto.randomBytes(24);
    await putObject(key, probe, 'image/jpeg');
    const back = await getObject(key); if (!back || !back.data.equals(probe)) throw new Error('القراءة رجّعت بيانات مختلفة.');
    const s = presignGet(key, { ttlSec: 60 }); const r = await fetch(s.url, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`الرابط المؤقت ماشتغلش (HTTP ${r.status}).`);
    await del(key);
    lastCheck = { ok: true, at: new Date().toISOString(), ms: Date.now() - t0, error: null };
  } catch (e) {
    lastCheck = { ok: false, at: new Date().toISOString(), ms: Date.now() - t0, error: e instanceof StorageNotConnected ? 'مش متوصّل' : String(e.message || e).slice(0, 200) };
  }
  return status();
}
export const _resetForTests = () => { client = null; clientSig = ''; lastCheck = null; };
