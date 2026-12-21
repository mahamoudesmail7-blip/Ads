// socialScheduler.js — the always-on part of AI Social Media: a 60-second tick that (1) recovers items a restart interrupted, (2) auto-plans
// the next days, (3) publishes what is due — a few at a time, ads first — and (4) collects reactions/comments/shares for published posts.
// Everything it needs lives in the database (items, config, state), so a restart loses nothing and a second tick can never double-post
// (items are claimed by state, serialised per day row). Runs per workspace through tenantInterval (same as every other scheduler).
import { tenantInterval } from '../../tenancy/scheduling.js';
import { logger } from '../../logger.js';
import { getConfig } from './socialConfig.js';
import { recentDates, dayItems, updateItem, getState, mutateState, pushAlert, rangeItems } from './socialStore.js';
import { planRange } from './socialPlanner.js';
import { publishItem, recoverStuck } from './socialPublisher.js';
import { getStatusLite, adsQuotaHot, getPageToken, pagesRetryDue, refreshPages } from './socialAuth.js';
import { sgGet, throttleState, startRun } from './socialGraph.js';
import { addDays, cairoDate } from '../amb/dailyPlanTime.js';
import { purgeComposed } from './socialMedia.js';
import { campaignTick } from './socialCampaigns.js';

export const TICK_MS = 60_000;
export const MAX_PUBLISH_PER_TICK = 3;
export const PLAN_EVERY_MS = 30 * 60_000;
export const METRICS_EVERY_MS = 30 * 60_000;
export const METRICS_PER_PASS = 15;
let running = false; let timer = null;

/** One pass. `deps` and `now` exist so the tests can drive it deterministically. */
export async function runSocialTick({ now = new Date(), deps = {} } = {}) {
  if (running) return { skipped: 'busy' }; running = true;
  const out = { recovered: 0, planned: 0, published: 0, simulated: 0, deferred: 0, failed: 0, late: 0, metrics: 0 };
  try {
    const cfg = await getConfig(); const st = await getStatusLite();
    await mutateState((s) => { s.lastTickAt = now.toISOString(); });
    if (!st.connected) return { ...out, skipped: 'not-connected' };
    try { if (await pagesRetryDue(now.getTime())) await refreshPages({ auto: true, now: now.getTime() }); } catch { /* recorded; never blocks the tick */ }
    out.recovered = await recoverStuck({ now });
    try { await campaignTick({ now }); } catch (e) { logger.error('SOCIAL_CAMPAIGN_TICK_FAILED', { message: e.message }); } // ending warning / completion → alert + wait for the owner (local bookkeeping, no Meta call)
    if (!cfg.enabled) return { ...out, skipped: 'automation-off' };
    const state = await getState();

    // auto plan (at most every 30 min; idempotent)
    if (cfg.autoPlan && (!state.lastPlanAt || now.getTime() - Date.parse(state.lastPlanAt) >= PLAN_EVERY_MS)) {
      const r = await planRange({ from: cairoDate(now), days: cfg.planAheadDays, now, deps });
      out.planned = r.created; await mutateState((s) => { s.lastPlanAt = now.toISOString(); });
    }

    // due items — oldest first, a few per tick, never while ads/sync/scale need the quota
    const due = [];
    for (const date of recentDates(now)) for (const it of await dayItems(date)) if (it.status === 'PLANNED' || (it.status === 'FAILED' && it.retryAfter && it.attempts < 3)) if (Date.parse(it.scheduledAt) <= now.getTime()) due.push(it);
    due.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
    const lateMs = cfg.lateToleranceMinutes * 60_000;
    for (const it of due) {
      if (it.status === 'PLANNED' && now.getTime() - Date.parse(it.scheduledAt) > lateMs) { await updateItem(it.id, (i) => { if (i.status === 'PLANNED') { i.status = 'SKIPPED'; i.error = 'فات ميعاده (السيرفر كان واقف أو ميتا كانت مشغولة).'; } }); out.late += 1; continue; }
      if (out.published + out.simulated >= MAX_PUBLISH_PER_TICK) break;
      if (adsQuotaHot() || throttleState(now.getTime()).coolingDown) { out.deferred += 1; break; }
      const r = await publishItem(it.id, { now, deps });
      if (r.status === 'PUBLISHED') out.published += 1; else if (r.status === 'SIMULATED') out.simulated += 1; else if (r.deferred) { out.deferred += 1; break; } else if (r.status === 'FAILED') out.failed += 1;
    }
    if (out.published) await mutateState((s) => { s.lastPublishAt = now.toISOString(); });
    if (out.late) await pushAlert({ severity: 'warn', code: 'LATE', message: `${out.late} عنصر فات ميعاده ولم يُنشر.` });

    // results (reactions / comments / shares of published posts)
    const s2 = await getState();
    if (!s2.lastMetricsAt || now.getTime() - Date.parse(s2.lastMetricsAt) >= METRICS_EVERY_MS) { out.metrics = await collectMetrics({ now }); await mutateState((s) => { s.lastMetricsAt = now.toISOString(); }); }
    return out;
  } catch (e) { logger.error('SOCIAL_TICK_FAILED', { message: e.message }); return { ...out, error: e.message }; }
  finally { running = false; }
}

/** Reads reactions/comments/shares of posts published in the last 7 days (feed posts + photos + videos). Stories/Reels need extra insight permissions → not collected. */
export async function collectMetrics({ now = new Date(), limit = METRICS_PER_PASS } = {}) {
  await purgeComposed(now.getTime()).catch(() => {}); // local housekeeping: composed Story pictures older than 3 days
  if (adsQuotaHot() || throttleState(now.getTime()).coolingDown) return 0;
  const items = (await rangeItems(addDays(cairoDate(now), -7), cairoDate(now))).filter((i) => i.status === 'PUBLISHED' && i.postId && i.kind === 'post')
    .sort((a, b) => String(a.metrics?.at || '').localeCompare(String(b.metrics?.at || ''))).slice(0, limit);
  let n = 0; startRun();
  for (const it of items) {
    try {
      const token = await getPageToken(it.pageId);
      const r = await sgGet(`/${it.postId}`, { fields: 'reactions.summary(true).limit(0),comments.summary(true).limit(0),shares' }, token);
      await updateItem(it.id, (i) => { i.metrics = { at: new Date().toISOString(), reactions: r?.reactions?.summary?.total_count ?? 0, comments: r?.comments?.summary?.total_count ?? 0, shares: r?.shares?.count ?? 0 }; });
      n += 1;
    } catch (e) { if (e.throttled) break; }
  }
  return n;
}

export function startSocialScheduler() {
  if (timer) return;
  timer = tenantInterval('social', 'automation', () => runSocialTick(), TICK_MS);
  logger.info('AI Social Media scheduler started (60s tick; plan + publish + results; SIMULATION by default)');
}
export const _resetForTests = () => { running = false; };
