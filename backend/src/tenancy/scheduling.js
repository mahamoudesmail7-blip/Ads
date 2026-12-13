// MULTI-TENANT — tenant-aware background schedulers.
//
// `tenantInterval(name, kind, fn, ms)` is a drop-in for `setInterval(fn, ms)`:
//   • the OWNER workspace pass is EXACTLY what ran before (same function, same cadence, outside any workspace context) — the platform owner's account is untouched;
//   • then, in multi-tenant mode only, the same `fn` is run INSIDE each eligible customer workspace (runInWorkspace), so every prisma call, cache, store, AI limit and
//     operator config it touches is that workspace's own. Nothing is shared: module-level gates in the schedulers are per-workspace (TenantSlot/TenantMap).
//
// kind decides who is eligible (platform admin switches, per workspace — see platform.FEATURE_DEFAULTS):
//   'sync'       read-only pulls from Meta / Easy Orders                     → on by default (a customer's data must refresh)
//   'internal'   DB-only jobs (analysis, plans-as-suggestions, tasks, queues) → on by default
//   'automation' jobs that can act on ad accounts (operator, budget, clone, launch, scheduled plans) → OFF until the platform admin enables it for that workspace
// Even when 'automation' is on, every Meta write still passes the per-workspace write gate (default LOCKED), the money guards and the workspace's own limits.
//
// Fairness / safety: tenants are walked round-robin in bounded batches, at most once per TENANT_TICK_MIN_MS; one workspace's failure or slowness (per-run timeout) never
// stops another; the same (scheduler, workspace) is never run twice at once.
import { logger } from '../logger.js';
import { multiTenantEnabled, runInWorkspace } from './context.js';
import { listSchedulableWorkspaces, featureOn } from './platform.js';
import { schedulerMayRun } from './leader.js';

const num = (n, d) => { const v = Number(n); return Number.isFinite(v) && v > 0 ? v : d; };
const batchSize = () => num(process.env.TENANT_TICK_BATCH, 10);
const minGapMs = () => num(process.env.TENANT_TICK_MIN_MS, 5 * 60_000);
const runTimeoutMs = () => num(process.env.TENANT_TICK_TIMEOUT_MS, 120_000);

const busy = new Set(); // `${scheduler}:${workspaceId}` currently running
const passRunning = new Set(); // scheduler names whose tenant pass is in flight
const cursor = new Map(); // scheduler -> last workspace id processed
const lastPassAt = new Map(); // scheduler -> ms
export const schedulerStats = new Map(); // scheduler -> { kind, lastPassAt, workspaces, errors, lastError }

const withTimeout = (p, ms) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`tenant tick timed out after ${ms}ms`)), ms); })]).finally(() => clearTimeout(t)); };
export const eligible = (ws, kind) => featureOn(ws, kind === 'automation' ? 'automation' : kind === 'sync' ? 'sync' : 'internal');

/** One bounded round-robin pass over the customer workspaces for scheduler `name`. Exported for tests (pass `force` to ignore the min-gap). */
export async function runTenantPass(name, kind, fn, { force = false, now = Date.now() } = {}) {
  if (!multiTenantEnabled()) return { skipped: 'NOT_MULTI_TENANT' };
  if (passRunning.has(name)) return { skipped: 'PASS_RUNNING' };
  if (!force && now - (lastPassAt.get(name) || 0) < minGapMs()) return { skipped: 'TOO_SOON' };
  passRunning.add(name); lastPassAt.set(name, now);
  const stat = schedulerStats.get(name) || { kind, lastPassAt: null, workspaces: 0, errors: 0, lastError: null }; schedulerStats.set(name, stat);
  const ran = [];
  try {
    const all = (await listSchedulableWorkspaces()).filter((w) => eligible(w, kind));
    if (!all.length) { stat.lastPassAt = new Date(now).toISOString(); return { ran }; }
    const after = cursor.get(name) || 0;
    const ordered = [...all.filter((w) => w.id > after), ...all.filter((w) => w.id <= after)];
    for (const ws of ordered.slice(0, batchSize())) {
      const key = `${name}:${ws.id}`; if (busy.has(key)) continue;
      busy.add(key);
      try { await withTimeout(Promise.resolve(runInWorkspace(ws, () => fn())), runTimeoutMs()); ran.push(ws.id); }
      catch (e) { stat.errors++; stat.lastError = String(e.message).slice(0, 160); logger.warn('TENANT_SCHEDULER_FAILED', { scheduler: name, workspace: ws.id, message: e.message }); import('./monitoring.js').then((m) => m.recordServerError({ workspace: ws, where: `scheduler ${name}`, error: e, kind: 'error.scheduler' })).catch(() => {}); }
      finally { busy.delete(key); cursor.set(name, ws.id); }
    }
    stat.workspaces = ran.length; stat.lastPassAt = new Date(now).toISOString();
    return { ran };
  } catch (e) { logger.error('TENANT_SCHEDULER_PASS_FAILED', { scheduler: name, message: e.message }); return { error: e.message }; }
  finally { passRunning.delete(name); }
}

/** setInterval for a scheduler tick: owner pass unchanged, then the customer workspaces (multi-tenant mode only). Returns the timer. */
export function tenantInterval(name, kind, fn, ms) {
  return setInterval(() => {
    if (!schedulerMayRun()) return; // RUN_SCHEDULERS=0 (web replica) or not the lease holder: this instance runs no background jobs
    let owner;
    try { owner = Promise.resolve(fn()); } catch (e) { owner = Promise.reject(e); }
    owner.catch(() => {}); // the owner's pass keeps its own error handling inside `fn`, exactly as before
    if (!multiTenantEnabled()) return;
    owner.finally(() => runTenantPass(name, kind, fn).catch(() => {}));
  }, ms);
}

/** One-shot delayed run (the startup `setTimeout(tick, …)` calls) — owner only, as before. */
export const resetSchedulingForTests = () => { busy.clear(); passRunning.clear(); cursor.clear(); lastPassAt.clear(); schedulerStats.clear(); };
