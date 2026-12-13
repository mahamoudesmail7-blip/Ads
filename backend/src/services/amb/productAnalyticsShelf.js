// A slow answer kept ready. The last one is shown at once and recalculated behind it; with none yet, the caller waits a little and is then told
// it is still being calculated, so a page never sits on an unanswered request. A failed recalculation keeps the previous answer.
import { logger } from '../../logger.js';

export function createShelf({ freshMs = 5 * 60_000, waitMs = 15_000, retryMs = 60_000, max = 40, buckets = new Map() } = {}) {
  const answer = (e) => ({ ...e.data, computedAt: new Date(e.at).toISOString(), refreshing: !!e.job, refreshFailed: !e.job && !!e.error });
  return {
    /** Something the answers depend on changed: recalculate on the next request. */
    markStale() { for (const e of buckets.values()) e.stale = true; },
    /** build() makes the answer; load() / save() keep it over restarts; matches(data) says whether an answer is still for the asked period. */
    async get(key, { build, load, save, matches = () => true }) {
      let e = buckets.get(key);
      if (!e) { e = {}; buckets.set(key, e); if (buckets.size > max) buckets.delete(buckets.keys().next().value); }
      if (!e.data && load) {
        const saved = await load().catch(() => null);
        if (saved?.data && !e.data) { e.data = saved.data; e.at = saved.at; }
      }
      if (e.data && !e.stale && !e.error && Date.now() - e.at < freshMs && matches(e.data)) return answer(e);
      const backingOff = e.data && e.error && Date.now() - e.failedAt < retryMs;
      if (!e.job && !backingOff) {
        e.startedAt = Date.now(); e.stale = false; e.error = null;
        e.job = (async () => {
          try {
            e.data = await build(); e.at = Date.now();
            if (save) await save({ data: e.data, at: e.at }).catch((err) => logger.warn('[productAnalytics] answer not saved', { message: err.message }));
          } catch (err) { e.error = err; e.failedAt = Date.now(); logger.error('[productAnalytics] calculation failed', { message: err.message }); }
          finally { e.job = null; }
        })();
      }
      if (e.data) return answer(e);
      let timer;
      const done = await Promise.race([e.job.then(() => true), new Promise((resolve) => { timer = setTimeout(() => resolve(false), waitMs); })]);
      clearTimeout(timer);
      if (!done) return { pending: true, startedAt: new Date(e.startedAt).toISOString() };
      if (e.data) return answer(e);
      throw e.error;
    },
  };
}
