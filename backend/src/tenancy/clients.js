import os from 'node:os';
// MULTI-TENANT — one Prisma client per tenant SCHEMA (url …?schema=ws_xxxx). Every workspace except the owner's lives in its own Postgres schema holding the
// full set of tables, so a query that runs on a tenant's client physically cannot see another tenant's rows (different tables, not a WHERE filter).
// The owner's workspace is the existing `public` schema, served by the original client in prisma.js — untouched.
//
// Connections: each client keeps a tiny pool; at most TENANT_CLIENT_MAX clients stay open (least-recently-used ones are disconnected and re-created on demand).
import { PrismaClient } from '@prisma/client';

const SCHEMA_RE = /^ws_[a-f0-9]{8,24}$/;
export const isValidTenantSchema = (s) => SCHEMA_RE.test(String(s || ''));

const MAX = Math.max(2, Number(process.env.TENANT_CLIENT_MAX) || 20);
const pool = new Map(); // schema -> { client, at }

/** The base URL tenants connect with: TENANT_DATABASE_URL (a DIRECT, non-pooler URL is recommended) or DATABASE_URL. `schema` is replaced. */
export function tenantUrl(schema, base = process.env.TENANT_DATABASE_URL || process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL) {
  if (!isValidTenantSchema(schema)) throw new Error(`invalid tenant schema name: ${schema}`);
  if (!base) throw new Error('DATABASE_URL is not set');
  const u = new URL(base);
  u.searchParams.set('schema', schema);
  if (!u.searchParams.has('connection_limit')) u.searchParams.set('connection_limit', String(Number(process.env.TENANT_CONNECTION_LIMIT) || 3));
  if (!u.searchParams.has('pool_timeout')) u.searchParams.set('pool_timeout', '30');
  return u.toString();
}

export function tenantClient(schema) {
  const hit = pool.get(schema);
  if (hit) { hit.at = Date.now(); return hit.client; }
  const client = new PrismaClient({ datasources: { db: { url: tenantUrl(schema) } }, transactionOptions: { maxWait: 10_000, timeout: 20_000 } });
  pool.set(schema, { client, at: Date.now() });
  if (pool.size > MAX) {
    const oldest = [...pool.entries()].filter(([k]) => k !== schema).sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) { pool.delete(oldest[0]); oldest[1].client.$disconnect().catch(() => {}); }
  }
  return client;
}

export async function disconnectTenant(schema) { const h = pool.get(schema); if (h) { pool.delete(schema); await h.client.$disconnect().catch(() => {}); } }
export async function disconnectAllTenants() { for (const k of [...pool.keys()]) await disconnectTenant(k); }
export const openTenantClients = () => pool.size;

/**
 * Worst-case database connections a deployment can open (pure — reads only env, so it can run before the database is reachable).
 *   one instance  = base Prisma pool (connection_limit of DATABASE_URL, default 2×CPU+1)  +  TENANT_CLIENT_MAX × TENANT_CONNECTION_LIMIT  (customer clients, LRU-evicted)
 *   deployment    = instances × that   — compare with the database's real limit (DB_MAX_CONNECTIONS; Neon: use the DIRECT endpoint's limit, tenants must not use the pgbouncer endpoint).
 */
export function connectionPlan(env = process.env) {
  const n = (v, d) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? Math.floor(x) : d; };
  let base = 0;
  try { const l = new URL(env.DATABASE_URL || 'postgresql://x@x/x').searchParams.get('connection_limit'); base = n(l, 0); } catch { /* not a URL */ }
  if (!base) base = 2 * (os.cpus()?.length || 2) + 1;
  const tenantClients = Math.max(2, n(env.TENANT_CLIENT_MAX, 20)); const perTenant = n(env.TENANT_CONNECTION_LIMIT, 3);
  const instances = n(env.INSTANCES, 1); const perInstance = base + tenantClients * perTenant; const total = instances * perInstance;
  const limit = n(env.DB_MAX_CONNECTIONS, 0);
  const url = env.TENANT_DATABASE_URL || env.DIRECT_DATABASE_URL || env.DATABASE_URL || '';
  const pooler = /-pooler\.|pgbouncer=true/i.test(url);
  const problems = [];
  if (limit && total > limit * 0.8) problems.push(`worst case ${total} connections > 80% of the database limit (${limit}) — lower TENANT_CLIENT_MAX / TENANT_CONNECTION_LIMIT or INSTANCES, or raise the database plan`);
  if (!limit) problems.push('DB_MAX_CONNECTIONS is not set — set it to the database plan\'s real connection limit so this check can protect you');
  if (pooler) problems.push('the tenant database URL goes through a pooler (pgbouncer): customer schemas need a DIRECT connection (set TENANT_DATABASE_URL to the direct, non-pooler URL)');
  return { ok: problems.length === 0, base, tenantClients, perTenant, instances, perInstance, total, dbLimit: limit || null, pooler, problems };
}
