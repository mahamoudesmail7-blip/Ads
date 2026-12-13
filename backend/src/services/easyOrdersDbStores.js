// Easy Orders stores connected FROM THE UI (instead of Railway env vars) — for a separate installation whose owner has no access to server
// variables. Credentials are AES-256-GCM encrypted (metaCrypto) inside ONE settings row `eo:stores`; the decrypted copy lives only in memory
// (easyOrdersStores.setDbStores). Nothing here ever returns a credential value to a caller that is not the store module itself.
//
// Production (stores configured by env) is untouched: with no row the list is empty and easyOrdersStores behaves exactly as before.
import { prisma } from '../prisma.js';
import { logger } from '../logger.js';
import { encrypt, decrypt } from './metaCrypto.js';
import { setDbStores, listStores, DEFAULT_STORE_ID } from './easyOrdersStores.js';
import { wsKey, currentWorkspace } from '../tenancy/context.js';

const ROW_ID = 'eo:stores';
export const MAX_DB_STORES = 10;
const SLUG = /^[a-z0-9][a-z0-9-]{1,39}$/;

async function readRaw() {
  const row = await prisma.settings.findUnique({ where: { id: ROW_ID } });
  if (!row) return [];
  try { const v = JSON.parse(row.data); return Array.isArray(v) ? v : []; } catch { return []; }
}
async function writeRaw(list) {
  const data = JSON.stringify(list);
  await prisma.settings.upsert({ where: { id: ROW_ID }, update: { data }, create: { id: ROW_ID, data } });
}
const dec = (v) => { if (!v) return null; try { return decrypt(v); } catch (e) { logger.warn('EO_DB_STORE_DECRYPT_FAILED', { message: e.message }); return null; } };

/** Decrypt every stored store into the in-memory list used by the store module. Call at boot and after every change. */
const loadedAt = new Map(); // workspace key -> ms of the last load (each workspace has its own list)
export async function loadDbStores() {
  const raw = await readRaw();
  loadedAt.set(wsKey(), Date.now());
  setDbStores(raw.map((s) => ({ id: s.id, name: s.name, domain: s.domain || null, enabled: s.enabled !== false, apiKey: dec(s.apiKeyEnc), orderSecret: dec(s.orderSecretEnc), statusSecret: dec(s.statusSecretEnc) })));
  return raw.length;
}

/** Multi-tenant: make sure THIS workspace's stores are in memory (called once per authenticated request; reloads at most every minute). */
export async function ensureWorkspaceStoresLoaded() {
  const t = loadedAt.get(wsKey());
  if (t && Date.now() - t < 60_000) return;
  await loadDbStores().catch((e) => logger.warn('EO_DB_STORES_LOAD_FAILED', { message: e.message }));
}

/** Public, secret-free view of the UI-connected stores. */
export async function listDbStores() {
  return (await readRaw()).map((s) => ({ id: s.id, name: s.name, domain: s.domain || null, enabled: s.enabled !== false, hasApiKey: !!s.apiKeyEnc, hasOrderSecret: !!s.orderSecretEnc, hasStatusSecret: !!s.statusSecretEnc, createdAt: s.createdAt || null, updatedAt: s.updatedAt || null }));
}

const slugify = (name) => String(name || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const clean = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Create or update a store. A blank secret/key on UPDATE keeps the stored value. */
export async function saveDbStore(input = {}, { id: existingId = null } = {}) {
  const raw = await readRaw();
  const now = new Date().toISOString();
  const name = clean(input.name, 80);
  const domain = clean(input.domain, 200).replace(/^https?:\/\//i, '').replace(/\/+$/, '') || null;
  const apiKey = clean(input.apiKey, 500);
  const orderSecret = clean(input.orderWebhookSecret, 500);
  const statusSecret = clean(input.statusWebhookSecret, 500);
  if (existingId) {
    const i = raw.findIndex((s) => s.id === existingId);
    if (i < 0) { const e = new Error('المتجر ده مش موجود.'); e.status = 404; throw e; }
    const cur = raw[i];
    raw[i] = { ...cur, name: name || cur.name, domain: input.domain !== undefined ? domain : cur.domain, enabled: input.enabled === undefined ? cur.enabled !== false : !!input.enabled,
      apiKeyEnc: apiKey ? encrypt(apiKey) : cur.apiKeyEnc, orderSecretEnc: orderSecret ? encrypt(orderSecret) : cur.orderSecretEnc, statusSecretEnc: statusSecret ? encrypt(statusSecret) : cur.statusSecretEnc, updatedAt: now };
    await writeRaw(raw); await loadDbStores();
    return raw[i].id;
  }
  if (!name || name.length < 2) { const e = new Error('اسم المتجر مطلوب.'); e.status = 400; throw e; }
  if (!apiKey || apiKey.length < 8) { const e = new Error('مفتاح الـ API بتاع Easy Orders مطلوب.'); e.status = 400; throw e; }
  const planMax = currentWorkspace()?.limits?.maxStores;
  if (planMax != null && raw.length >= planMax) { const e = new Error(`وصلت للحد الأقصى لعدد المتاجر في باقتك (${planMax}).`); e.status = 403; throw e; }
  if (raw.length >= MAX_DB_STORES) { const e = new Error(`أقصى عدد متاجر ${MAX_DB_STORES}.`); e.status = 400; throw e; }
  // the FIRST store of an installation that has no other store takes the id "default" — a lot of the system's fallbacks (orders without a store, the home view) assume it
  const taken = new Set([...raw.map((s) => s.id), ...listStores().map((s) => s.id)]);
  let id = clean(input.id, 40).toLowerCase();
  if (!id) id = taken.has(DEFAULT_STORE_ID) ? (slugify(name) || 'store') : DEFAULT_STORE_ID;
  if (!SLUG.test(id) && id !== DEFAULT_STORE_ID) { const e = new Error('معرّف المتجر لازم حروف إنجليزي صغيرة وأرقام وشرطة (2–40).'); e.status = 400; throw e; }
  let n = 2; const base = id; while (taken.has(id)) id = `${base.slice(0, 36)}-${n++}`;
  raw.push({ id, name, domain, enabled: true, apiKeyEnc: encrypt(apiKey), orderSecretEnc: orderSecret ? encrypt(orderSecret) : null, statusSecretEnc: statusSecret ? encrypt(statusSecret) : null, createdAt: now, updatedAt: now });
  await writeRaw(raw); await loadDbStores();
  return id;
}

export async function removeDbStore(id) {
  const raw = await readRaw();
  const next = raw.filter((s) => s.id !== id);
  if (next.length === raw.length) { const e = new Error('المتجر ده مش مربوط من الشاشة (ممكن يكون متظبط من إعدادات السيرفر).'); e.status = 404; throw e; }
  await writeRaw(next); await loadDbStores();
}

/** Live check of an API key against Easy Orders (one tiny read-only request). Never throws; never echoes the key. */
export async function testApiKey(apiKey, { fetchImpl = fetch, base = 'https://api.easy-orders.net/api/v1/external-apps' } = {}) {
  if (!apiKey) return { ok: false, reason: 'NO_KEY', message: 'مفيش مفتاح API متسجّل للمتجر ده.' };
  try {
    const res = await fetchImpl(`${base}/products?page=1&limit=1`, { headers: { 'Api-Key': apiKey }, signal: AbortSignal.timeout(15000) });
    if ([400, 401, 403].includes(res.status)) return { ok: false, reason: 'REJECTED', message: 'Easy Orders رفض المفتاح — اتأكد إنه مفتاح الـ API الصحيح للمتجر.' };
    if (!res.ok) return { ok: false, reason: `HTTP_${res.status}`, message: `Easy Orders رجّع خطأ ${res.status}.` };
    return { ok: true, message: 'المفتاح شغّال وEasy Orders رد بنجاح.' };
  } catch (e) {
    return { ok: false, reason: 'NETWORK', message: 'مقدرتش أوصل لـ Easy Orders دلوقتي — جرّب تاني.' };
  }
}
