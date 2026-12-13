// MULTI-TENANT — which server instance runs the background jobs.
// With ONE instance nothing changes. With several instances sharing one database, exactly ONE of them (the lease holder) runs the schedulers; the others only serve requests.
//   RUN_SCHEDULERS=0   this instance NEVER runs background jobs (a pure web replica) — the simplest, recommended way: one worker instance (RUN_SCHEDULERS=1) + N web replicas (RUN_SCHEDULERS=0).
//   several instances with RUN_SCHEDULERS=1 (default) in multi-tenant mode → they compete for the `schedulers` lease in platform.leases (60 s TTL, renewed every 20 s); a crashed leader is replaced within a minute.
// Non-multi-tenant mode (today's production) needs no lease: it keeps running its schedulers exactly as before (set RUN_SCHEDULERS=0 on replicas if you ever add some).
import os from 'node:os';
import crypto from 'node:crypto';
import { logger } from '../logger.js';
import { multiTenantEnabled } from './context.js';
import { leaseAcquire, leaseRelease } from './platform.js';

export const LEASE_NAME = 'schedulers';
export const schedulersEnabled = () => String(process.env.RUN_SCHEDULERS ?? '1').trim() !== '0';
export const holderId = `${os.hostname()}:${process.pid}:${crypto.randomBytes(3).toString('hex')}`;
let leader = false; let timer = null;
/** May background jobs run on THIS instance right now? */
export const schedulerMayRun = () => schedulersEnabled() && (!multiTenantEnabled() || leader);
export const isLeader = () => leader;
/** Wrap a one-shot startup timer callback so it only runs where background jobs may run. */
export const schedulerGate = (fn) => (...a) => (schedulerMayRun() ? fn(...a) : undefined);

async function beat() { try { const was = leader; leader = await leaseAcquire(LEASE_NAME, holderId, 60); if (leader !== was) logger.info(leader ? 'SCHEDULER_LEADER_ACQUIRED' : 'SCHEDULER_LEADER_LOST', { holder: holderId }); } catch (e) { leader = false; logger.warn('SCHEDULER_LEASE_FAILED', { message: e.message }); } }
export async function startLeadership() {
  if (!multiTenantEnabled() || !schedulersEnabled() || timer) return;
  await beat(); timer = setInterval(beat, 20_000); timer.unref?.();
  const bye = () => { leader = false; leaseRelease(LEASE_NAME, holderId).catch(() => {}); };
  process.once('SIGTERM', bye); process.once('SIGINT', bye);
}
export async function stopLeadershipForTests() { if (timer) clearInterval(timer); timer = null; if (leader) await leaseRelease(LEASE_NAME, holderId).catch(() => {}); leader = false; }
