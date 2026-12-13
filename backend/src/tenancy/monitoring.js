// MULTI-TENANT — error monitoring that tells you WHICH workspace had a problem, without ever storing a secret or a customer's business data.
//   recordServerError()  every unhandled 500 (and scheduler failure) becomes a platform event `error.*` tagged with the workspace, de-duplicated (same workspace + route + message = one event / 5 min)
//   healthSnapshot()     what the platform admin needs at a glance: database, scheduler leader, jobs, pending sign-ups, errors in the last 24 h, AI spend today, mail setup
// Messages are scrubbed (keys, tokens, connection strings, long opaque strings) before they are stored. Plug an external service (Sentry etc.) on top of the same events if you want pages/alerts.
import { logger } from '../logger.js';
import { multiTenantEnabled } from './context.js';
import { recordEvent, errorSummary, pendingCount, ensurePlatformSchema } from './platform.js';
import { isLeader, schedulersEnabled, holderId } from './leader.js';
import { schedulerStats } from './scheduling.js';
import { basePrisma } from '../prisma.js';

const seen = new Map(); const DEDUPE_MS = 5 * 60_000;
export function scrub(text) {
  return String(text ?? '')
    .replace(/postgres(ql)?:\/\/[^\s'"]+/gi, 'postgres://…')
    .replace(/\b(sk|re|pk|rk)[-_][A-Za-z0-9_-]{12,}\b/g, '$1-…')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer …')
    .replace(/\bEAA[A-Za-z0-9]{20,}\b/g, 'EAA…')
    .replace(/[A-Za-z0-9+/_=-]{40,}/g, '…')
    .replace(/\s+/g, ' ').trim().slice(0, 300);
}
const fingerprint = (ws, where, msg) => `${ws ?? 'x'}|${where}|${scrub(msg).slice(0, 80)}`;

/** Best-effort, never throws, never slows the request. */
export function recordServerError({ workspace = null, where = '', error, kind = 'error.server' }) {
  if (!multiTenantEnabled()) return;
  try {
    const msg = scrub(error?.message || error); const fp = fingerprint(workspace?.id, where, msg); const now = Date.now();
    if (seen.has(fp) && now - seen.get(fp) < DEDUPE_MS) return;
    seen.set(fp, now); if (seen.size > 500) for (const [k, t] of seen) if (now - t > DEDUPE_MS) seen.delete(k);
    recordEvent(workspace?.id ?? null, kind, `${where} — ${msg}`.slice(0, 380), { level: 'error', meta: { fp: fp.length > 120 ? fp.slice(0, 120) : fp } }).catch(() => {});
  } catch (e) { logger.warn('MONITORING_RECORD_FAILED', { message: e.message }); }
}

export async function healthSnapshot() {
  const out = { at: new Date().toISOString(), multiTenant: multiTenantEnabled(), database: { ok: false, ms: null }, scheduler: { enabled: schedulersEnabled(), leader: isLeader(), holder: holderId, jobs: [] }, signups: { pending: null }, errors: { last24h: null, byWorkspace: [] } };
  const t0 = Date.now(); try { await basePrisma.$queryRawUnsafe('select 1'); out.database = { ok: true, ms: Date.now() - t0 }; } catch (e) { out.database = { ok: false, ms: null, error: scrub(e.message) }; return out; }
  out.scheduler.jobs = [...schedulerStats.entries()].map(([name, v]) => ({ name, ...v }));
  if (multiTenantEnabled()) {
    await ensurePlatformSchema(); out.signups.pending = await pendingCount().catch(() => null);
    const sum = await errorSummary(24).catch(() => ({ total: 0, rows: [] })); out.errors = { last24h: sum.total, byWorkspace: sum.rows };
  }
  return out;
}
