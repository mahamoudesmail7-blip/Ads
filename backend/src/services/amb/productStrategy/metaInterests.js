// AI Product Targeting & Creative Strategy — verifying suggested interests against META ITSELF (read-only: Marketing API «targeting search», type=adinterest). Nothing is written to Meta.
// An interest is shown as verified only when Meta returned an exact-name match; everything else stays a suggestion that needs review. When Meta is not connected / the call fails, the status is
// UNAVAILABLE — never «verified». Results are cached for 7 days (the same persistent cache the AI gateway uses) so re-opening a product never re-queries Meta.
import { graphFetch } from '../../metaGraphClient.js';
import { getDecryptedToken } from '../../metaAuth.js';
import { requestHash, cacheGet, cacheSet } from '../../aiGateway/cache.js';
import { matchInterest } from './schema.js';

const TTL_MS = 7 * 24 * 3_600_000;
const MAX_TERMS = 30;

export async function searchAdInterest(token, q) {
  const data = await graphFetch('/search', { type: 'adinterest', q, limit: 10, locale: 'en_US' }, token);
  return Array.isArray(data?.data) ? data.data : [];
}

/**
 * «Do these interests REALLY exist on Meta right now?» Every interest is searched LIVE on Meta by its name (read only, no cache — the 7-day cache is exactly how a stale id used to survive) and kept only when Meta returns the SAME id.
 *  - the id is no longer there but Meta has the same interest under a new id (same name, ignoring a «(…)» suffix) → remapped to the current id;
 *  - Meta has nothing like it any more → removed (it would make Meta reject the whole ad set: «Interests with ID … is invalid»);
 *  - Meta cannot be asked (network / throttle) → the interest is LEFT as chosen, never dropped on a guess.
 * @returns {Promise<{ keep: object[], removed: object[], remapped: {from:string,to:string,name:string,now:string}[] }>}
 */
export async function resolveLiveInterests(token, interests, deps = {}) {
  const search = deps.search || searchAdInterest;
  const norm = (s) => String(s || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9؀-ۿ]+/g, ' ').trim();
  const keep = []; const removed = []; const remapped = []; const seen = new Set();
  const push = (item) => { if (seen.has(String(item.id))) return; seen.add(String(item.id)); keep.push(item); };
  for (const it of interests || []) {
    if (!it?.id || !it?.name) continue;
    let list = null;
    try {
      list = await search(token, it.name);
      if (!list.some((r) => String(r.id) === String(it.id)) && /\(/.test(it.name)) list = [...list, ...(await search(token, String(it.name).replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim()))];
    } catch { list = null; }
    if (!list) { push(it); continue; }
    const same = list.find((r) => String(r.id) === String(it.id));
    if (same) { push(it); continue; }
    const alt = list.find((r) => r?.id && norm(r.name) === norm(it.name));
    if (alt) { remapped.push({ from: String(it.id), to: String(alt.id), name: it.name, now: alt.name }); push({ ...it, id: String(alt.id), name: alt.name || it.name }); continue; }
    removed.push(it);
  }
  return { keep, removed, remapped };
}

/**
 * @param {string[]} names   interest names exactly as suggested
 * @param {{ getToken?:()=>Promise<string>, search?:Function, cache?:{get:Function,set:Function}, now?:()=>Date }} deps  injectable for tests
 * @returns {Promise<{ results: Map<string, object>, available: boolean, reason: string|null }>}
 */
export async function verifyInterests(names, deps = {}) {
  const getToken = deps.getToken || getDecryptedToken; const search = deps.search || searchAdInterest;
  const cache = deps.cache || { get: (k) => cacheGet(k), set: (k, v) => cacheSet({ cacheKey: k, feature: 'meta.adinterest', promptVersion: 'v1', data: v, ttlMs: TTL_MS }) };
  const terms = [...new Set((names || []).map((n) => String(n || '').trim()).filter(Boolean))].slice(0, MAX_TERMS);
  const results = new Map(); const checkedAt = (deps.now || (() => new Date()))().toISOString();
  if (!terms.length) return { results, available: true, reason: null };
  let token = null;
  try { token = await getToken(); } catch (e) { for (const t of terms) results.set(t, { status: 'UNAVAILABLE', match: null, alternatives: [], checkedAt, reason: 'Meta مش متصل' }); return { results, available: false, reason: e.message || 'Meta مش متصل' }; }
  let failed = 0; let reason = null; let i = 0;
  const worker = async () => {
    while (i < terms.length) {
      const t = terms[i++]; const key = requestHash({ feature: 'meta.adinterest', promptVersion: 'v1', parts: { q: t.toLowerCase() } });
      try {
        let list = await cache.get(key);
        if (!Array.isArray(list)) { list = await search(token, t); await cache.set(key, list); }
        results.set(t, { ...matchInterest(t, list), checkedAt });
      } catch (e) { failed++; reason = e.message || 'تعذّر البحث في Meta'; results.set(t, { status: 'UNAVAILABLE', match: null, alternatives: [], checkedAt, reason }); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, terms.length) }, worker));
  return { results, available: failed < terms.length, reason };
}
