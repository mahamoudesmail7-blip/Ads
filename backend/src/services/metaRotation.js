// Safety net for rotating the Meta access token: what a connection can reach (reads only), a comparison before / after, and a reversible copy of the stored connection.
// Nothing here writes to Meta. A token is never returned, printed or put in a saved file.
import { prisma } from '../prisma.js';
import { decrypt } from './metaCrypto.js';
import { graphFetch, getTokenDebug } from './metaGraphClient.js';

const err = (message, status = 409) => Object.assign(new Error(message), { status });
const clean = (m) => String(m || '').replace(/(access_token|input_token)=[^&\s"']+/g, '$1=…').replace(/EAA[A-Za-z0-9]{20,}/g, '…').slice(0, 200);

async function all(path, params, token, maxPages = 20) {
  const out = []; let after = null;
  for (let i = 0; i < maxPages; i++) {
    const r = await graphFetch(path, { ...params, limit: 100, ...(after ? { after } : {}) }, token);
    out.push(...(r.data || [])); after = r.paging?.next ? r.paging?.cursors?.after : null;
    if (!after) return out;
  }
  throw err('القايمة أطول من المسموح — النتيجة ناقصة.');
}

/** Everything the system depends on, as this token sees it. A part that cannot be read is recorded as unreadable, never as empty. */
export async function connectionFacts(token, { pixelId } = {}) {
  const facts = { at: new Date().toISOString(), unreadable: {} };
  const part = async (key, fn) => { try { facts[key] = await fn(); } catch (e) { facts[key] = null; facts.unreadable[key] = clean(e.message); } };
  await part('token', async () => { const d = await getTokenDebug(token); return { type: d.type, appId: d.appId, isValid: d.isValid, expiresAt: d.expiresAt, dataAccessExpiresAt: d.dataAccessExpiresAt, scopes: [...d.scopes].sort() }; });
  await part('userId', async () => (await graphFetch('/me', { fields: 'id' }, token)).id);
  await part('adAccounts', async () => (await all('/me/adaccounts', { fields: 'id,account_status' }, token)).map((a) => a.id).sort());
  await part('pages', async () => (await all('/me/accounts', { fields: 'id' }, token)).map((p) => p.id).sort());
  if (pixelId) await part('pixel', async () => { const p = await graphFetch(`/${pixelId}`, { fields: 'id,last_fired_time' }, token); return { id: p.id, lastFired: p.last_fired_time || null }; });
  return facts;
}

/** -> { ok, problems (the new connection does less than the saved one — do not continue), notes } */
export function compareFacts(before, after) {
  const problems = []; const notes = [];
  if (!after?.token?.isValid) problems.push('المفتاح مش صالح.');
  for (const key of ['token', 'userId', 'adAccounts', 'pages', 'pixel']) if (before?.[key] != null && after?.[key] == null) problems.push(`تعذّرت قراءة ${key}: ${after?.unreadable?.[key] || 'غير متاح'}`);
  const lost = (a, b) => (a || []).filter((x) => !(b || []).includes(x));
  if (before?.token && after?.token) {
    const s = lost(before.token.scopes, after.token.scopes); if (s.length) problems.push(`صلاحيات ناقصة: ${s.join('، ')}`);
    const g = lost(after.token.scopes, before.token.scopes); if (g.length) notes.push(`صلاحيات جديدة: ${g.join('، ')}`);
    if (before.token.type !== after.token.type) notes.push(`نوع المفتاح اتغير: ${before.token.type} ← ${after.token.type}`);
    notes.push(`الوصول للبيانات لحد: ${after.token.dataAccessExpiresAt || 'غير محدد'}`);
  }
  if (before?.userId && after?.userId && before.userId !== after.userId) notes.push('المستخدم مختلف عن الأول.');
  for (const [key, label] of [['adAccounts', 'حسابات إعلانية'], ['pages', 'صفحات']]) {
    if (!before?.[key] || !after?.[key]) continue;
    const gone = lost(before[key], after[key]); if (gone.length) problems.push(`${label} مش ظاهرة بعد التغيير (${gone.length}): ${gone.slice(0, 10).join('، ')}`);
    const added = lost(after[key], before[key]); if (added.length) notes.push(`${label} جديدة: ${added.length}`);
  }
  return { ok: !problems.length, problems, notes };
}

// ------------------------------------------------------------------ reversible copy of the stored connection (the token stays encrypted, in the same table)
const BACKUP_ID = 'backup';
const FIELDS = ['status', 'connected_by_id', 'access_token_enc', 'token_expires_at', 'meta_user_id', 'meta_user_name', 'selected_business_id', 'selected_business_name', 'selected_ad_account_id', 'selected_ad_account_name', 'connected_at', 'disconnected_at'];
const pick = (row) => Object.fromEntries(FIELDS.filter((f) => f in row).map((f) => [f, row[f]]));
const summary = (row) => (row ? { status: row.status, account: row.selected_ad_account_id || null, connectedAt: row.connected_at || null, hasToken: !!row.access_token_enc } : null);
const read = (id) => prisma.metaConnection.findUnique({ where: { id } });

/** true / false, or null when it cannot be known. The stored values are compared after decryption: the same token encrypts differently every time, and Facebook may hand back the same token on a new login. */
function sameStoredToken(a, b) {
  if (!a?.access_token_enc || !b?.access_token_enc) return null;
  try { return decrypt(a.access_token_enc) === decrypt(b.access_token_enc); } catch { return null; }
}
export async function backupStatus() {
  const [now, saved] = await Promise.all([read('default'), read(BACKUP_ID)]);
  return { current: summary(now), backup: summary(saved), sameToken: sameStoredToken(now, saved) };
}
export async function backupConnection({ apply = false, replace = false } = {}) {
  const [now, saved] = await Promise.all([read('default'), read(BACKUP_ID)]);
  if (!now?.access_token_enc || now.status !== 'CONNECTED') throw err('مفيش ربط شغال يتعمل له نسخة.');
  if (saved && !replace) throw err('فيه نسخة محفوظة بالفعل — امسحها الأول أو استخدم --replace.');
  if (apply) { const data = pick(now); await prisma.metaConnection.upsert({ where: { id: BACKUP_ID }, create: { id: BACKUP_ID, ...data }, update: data }); }
  return { applied: apply, saved: summary(now) };
}
/** Puts the saved connection back. Useful ONLY while the saved token has not been revoked at Meta. */
export async function restoreConnection({ apply = false } = {}) {
  const saved = await read(BACKUP_ID);
  if (!saved?.access_token_enc) throw err('مفيش نسخة محفوظة.');
  if (apply) await prisma.metaConnection.update({ where: { id: 'default' }, data: pick(saved) });
  return { applied: apply, restored: summary(saved) };
}
export async function forgetBackup({ apply = false } = {}) {
  const saved = await read(BACKUP_ID);
  if (apply && saved) await prisma.metaConnection.delete({ where: { id: BACKUP_ID } });
  return { applied: apply, removed: summary(saved) };
}
