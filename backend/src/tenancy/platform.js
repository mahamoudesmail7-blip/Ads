// MULTI-TENANT — the PLATFORM catalogue (who the customers are). Lives in its own Postgres schema `platform`, never inside a customer's schema, and is
// reached only through the owner's base client with fully qualified names. It holds: workspaces (+ plan/limits/AI switches), the e-mail → workspace map used
// at login, the AI usage ledger per workspace per day, and the platform event log. It never stores a customer's keys, orders or any business data.
//
// Created on demand (idempotent). Nothing here runs unless MULTI_TENANT is on.
import crypto from 'node:crypto';
import { basePrisma } from '../prisma.js';
import { OWNER_WORKSPACE_ID, OWNER_KEY } from './context.js';

const q = (sql, ...p) => basePrisma.$queryRawUnsafe(sql, ...p);
const x = (sql, ...p) => basePrisma.$executeRawUnsafe(sql, ...p);
const hex = (n) => crypto.randomBytes(n).toString('hex');
const lc = (e) => String(e || '').trim().toLowerCase();

/** Per-workspace feature switches (platform admin only). Defaults: read-only syncs ON, internal DB-only jobs ON, automation that can act on ad accounts OFF, Meta writes OFF. */
export const FEATURE_DEFAULTS = Object.freeze({ sync: true, internal: true, automation: false, metaWrites: false });
export const FEATURE_KEYS = Object.keys(FEATURE_DEFAULTS);
// DEPLOYMENT HARD LOCKS for customer workspaces: whatever the platform admin switches say, customer automation / Meta writes stay OFF unless the deployment itself opts in
// (ALLOW_TENANT_AUTOMATION=true / ALLOW_TENANT_META_WRITES=true). The owner workspace is never affected.
export const tenantLocks = () => ({ automation: String(process.env.ALLOW_TENANT_AUTOMATION || '').trim() !== 'true', metaWrites: String(process.env.ALLOW_TENANT_META_WRITES || '').trim() !== 'true' });
export const featureOn = (ctx, key) => { if (ctx?.isOwner) return true; if ((key === 'automation' || key === 'metaWrites') && tenantLocks()[key]) return false; const v = ctx?.features?.[key]; return v === undefined || v === null ? FEATURE_DEFAULTS[key] : !!v; };

export const PLANS = {
  FREE: { name: 'مجانية', max_users: 3, max_ad_accounts: 1, max_stores: 1, ai_daily_usd: 0.5, ai_monthly_usd: 5, price_usd: 0 },
  STARTER: { name: 'Starter', max_users: 5, max_ad_accounts: 3, max_stores: 2, ai_daily_usd: 2, ai_monthly_usd: 30, price_usd: 29 },
  PRO: { name: 'Pro', max_users: 15, max_ad_accounts: 10, max_stores: 6, ai_daily_usd: 8, ai_monthly_usd: 120, price_usd: 99 },
};

let ready = null;
export function ensurePlatformSchema() {
  if (ready) return ready;
  ready = (async () => {
    await x('CREATE SCHEMA IF NOT EXISTS platform');
    await x(`CREATE TABLE IF NOT EXISTS platform.workspaces (
      id SERIAL PRIMARY KEY, key TEXT UNIQUE NOT NULL, name TEXT NOT NULL, schema_name TEXT UNIQUE NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE', plan TEXT NOT NULL DEFAULT 'FREE', is_owner_ws BOOLEAN NOT NULL DEFAULT false,
      join_code TEXT UNIQUE NOT NULL, webhook_token TEXT UNIQUE NOT NULL,
      max_users INT, max_ad_accounts INT, max_stores INT,
      ai_enabled BOOLEAN NOT NULL DEFAULT true, ai_daily_usd DOUBLE PRECISION, ai_monthly_usd DOUBLE PRECISION,
      features JSONB NOT NULL DEFAULT '{}'::jsonb, notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await x(`CREATE TABLE IF NOT EXISTS platform.workspace_users (
      email TEXT PRIMARY KEY, workspace_id INT NOT NULL REFERENCES platform.workspaces(id) ON DELETE CASCADE, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await x(`CREATE TABLE IF NOT EXISTS platform.ai_usage_daily (
      workspace_id INT NOT NULL REFERENCES platform.workspaces(id) ON DELETE CASCADE, day DATE NOT NULL,
      calls INT NOT NULL DEFAULT 0, input_tokens BIGINT NOT NULL DEFAULT 0, output_tokens BIGINT NOT NULL DEFAULT 0, cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
      blocked INT NOT NULL DEFAULT 0, PRIMARY KEY (workspace_id, day))`);
    await x(`CREATE TABLE IF NOT EXISTS platform.events (
      id BIGSERIAL PRIMARY KEY, workspace_id INT, kind TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'info', message TEXT NOT NULL, meta JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await x('CREATE INDEX IF NOT EXISTS events_ws_idx ON platform.events (workspace_id, created_at DESC)');
    // sign-up protection: unverified sign-ups wait here (NO workspace / schema exists until the e-mail is verified), a DB-backed rate limiter, and the dev mail sink
    await x(`CREATE TABLE IF NOT EXISTS platform.pending_signups (
      id SERIAL PRIMARY KEY, kind TEXT NOT NULL, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, company TEXT, password_hash TEXT NOT NULL, dob TEXT, join_code TEXT,
      token_hash TEXT UNIQUE NOT NULL, ip TEXT, sent_count INT NOT NULL DEFAULT 1, last_sent_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL)`);
    await x(`CREATE TABLE IF NOT EXISTS platform.rate_events (key TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await x('CREATE INDEX IF NOT EXISTS rate_events_idx ON platform.rate_events (key, at DESC)');
    await x(`CREATE TABLE IF NOT EXISTS platform.outbox (id BIGSERIAL PRIMARY KEY, to_email TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await x('ALTER TABLE platform.pending_signups ADD COLUMN IF NOT EXISTS invite_hash TEXT');
    await x('ALTER TABLE platform.pending_signups ADD COLUMN IF NOT EXISTS plan_hint TEXT');
    await x(`CREATE TABLE IF NOT EXISTS platform.invites (id SERIAL PRIMARY KEY, code_hash TEXT UNIQUE NOT NULL, email TEXT, plan TEXT NOT NULL DEFAULT 'FREE', note TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ, used_workspace_id INT, revoked BOOLEAN NOT NULL DEFAULT false)`);
    await x(`CREATE TABLE IF NOT EXISTS platform.leases (name TEXT PRIMARY KEY, holder TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL)`);
    await ensureOwnerWorkspace();
  })().catch((e) => { ready = null; throw e; });
  return ready;
}

/** The platform owner's workspace = the existing `public` schema (all current data stays exactly where it is). Registered once; its users are mapped by e-mail. */
async function ensureOwnerWorkspace() {
  const have = await q('SELECT id FROM platform.workspaces WHERE id = $1', OWNER_WORKSPACE_ID);
  if (!have.length) {
    await x(`INSERT INTO platform.workspaces (id, key, name, schema_name, status, plan, is_owner_ws, join_code, webhook_token, ai_enabled)
             VALUES ($1, $2, $3, 'public', 'ACTIVE', 'OWNER', true, $4, $5, true) ON CONFLICT DO NOTHING`, OWNER_WORKSPACE_ID, OWNER_KEY, 'حساب مالك المنصة', hex(5), hex(12));
    await x(`SELECT setval(pg_get_serial_sequence('platform.workspaces','id'), GREATEST((SELECT max(id) FROM platform.workspaces), 1))`);
  }
  // every existing owner-workspace user must be able to log in through the e-mail map (idempotent; never changes the users table)
  await x(`INSERT INTO platform.workspace_users (email, workspace_id) SELECT lower(email), $1::int FROM public.users ON CONFLICT (email) DO NOTHING`, OWNER_WORKSPACE_ID);
}

// ---- workspace records (with a short in-process cache) ----
const cache = new Map(); const TTL = 10_000;
const bust = (id) => { if (id == null) cache.clear(); else cache.delete(Number(id)); };
const asLimits = (r) => {
  const plan = PLANS[r.plan] || {};
  const pick = (v, d) => (v === null || v === undefined ? (d ?? null) : Number(v));
  return { maxUsers: pick(r.max_users, plan.max_users), maxAdAccounts: pick(r.max_ad_accounts, plan.max_ad_accounts), maxStores: pick(r.max_stores, plan.max_stores) };
};
/** DB row -> the context object code works with. NEVER includes join_code / webhook_token (those are only returned to that workspace's owner and the platform admin). */
export function toContext(r) {
  if (!r) return null;
  const plan = PLANS[r.plan] || {};
  const isOwner = !!r.is_owner_ws;
  return Object.freeze({
    id: Number(r.id), key: r.key, schema: r.schema_name, isOwner, name: r.name, status: r.status, plan: r.plan,
    limits: isOwner ? { maxUsers: null, maxAdAccounts: null, maxStores: null } : asLimits(r),
    // the owner workspace keeps today's env-based AI budget; every other workspace has its OWN switch + daily/monthly ceilings
    ai: isOwner ? { enabled: !!r.ai_enabled, dailyUsd: null, monthlyUsd: null } : { enabled: !!r.ai_enabled, dailyUsd: r.ai_daily_usd ?? plan.ai_daily_usd ?? 0, monthlyUsd: r.ai_monthly_usd ?? plan.ai_monthly_usd ?? 0 },
    features: r.features || {},
  });
}
async function rowById(id) {
  const hit = cache.get(Number(id)); if (hit && Date.now() - hit.at < TTL) return hit.row;
  const rows = await q('SELECT * FROM platform.workspaces WHERE id = $1', Number(id));
  const row = rows[0] || null; if (row) cache.set(Number(id), { at: Date.now(), row }); return row;
}
export async function getWorkspace(id) { await ensurePlatformSchema(); return toContext(await rowById(id)); }
export async function getWorkspaceRow(id) { await ensurePlatformSchema(); return rowById(id); }
export async function getWorkspaceByWebhookToken(token) {
  await ensurePlatformSchema(); const t = String(token || ''); if (!/^[a-f0-9]{16,64}$/.test(t)) return null;
  const rows = await q('SELECT * FROM platform.workspaces WHERE webhook_token = $1', t); return toContext(rows[0] || null);
}
export async function getWorkspaceByJoinCode(code) {
  await ensurePlatformSchema(); const c = String(code || '').trim().toLowerCase(); if (!/^[a-f0-9]{6,40}$/.test(c)) return null;
  const rows = await q('SELECT * FROM platform.workspaces WHERE join_code = $1', c); return toContext(rows[0] || null);
}
export async function findWorkspaceIdByEmail(email) {
  await ensurePlatformSchema(); const rows = await q('SELECT workspace_id FROM platform.workspace_users WHERE email = $1', lc(email)); return rows[0] ? Number(rows[0].workspace_id) : null;
}
/** true if this e-mail now belongs to that workspace (false = it already belongs to another one: an e-mail address is unique across the whole platform). */
export async function mapEmail(email, workspaceId) { await ensurePlatformSchema(); const r = await q('INSERT INTO platform.workspace_users (email, workspace_id) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING RETURNING email', lc(email), Number(workspaceId)); return r.length === 1; }
export async function unmapEmail(email, workspaceId) { await ensurePlatformSchema(); await x('DELETE FROM platform.workspace_users WHERE email = $1 AND workspace_id = $2', lc(email), Number(workspaceId)); }

/** Allocate a new workspace record (status PROVISIONING until its schema exists). Returns the context + the secrets only the creator may see. */
export async function createWorkspaceRow({ name, plan = 'FREE' }) {
  await ensurePlatformSchema();
  const suffix = hex(6); const key = `w_${suffix}`; const schema = `ws_${suffix}`;
  const p = PLANS[plan] ? plan : 'FREE';
  const rows = await q(`INSERT INTO platform.workspaces (key, name, schema_name, status, plan, join_code, webhook_token, ai_enabled)
                        VALUES ($1, $2, $3, 'PROVISIONING', $4, $5, $6, true) RETURNING *`, key, String(name).trim().slice(0, 80), schema, p, hex(5), hex(16));
  return rows[0];
}
export async function setWorkspaceStatus(id, status) { await ensurePlatformSchema(); await x('UPDATE platform.workspaces SET status = $2, updated_at = now() WHERE id = $1', Number(id), status); bust(id); }
export async function deleteWorkspaceRow(id) { await ensurePlatformSchema(); await x('DELETE FROM platform.workspaces WHERE id = $1 AND is_owner_ws = false', Number(id)); bust(id); }

const PATCHABLE = { name: 'text', plan: 'text', status: 'text', ai_enabled: 'bool', ai_daily_usd: 'num', ai_monthly_usd: 'num', max_users: 'int', max_ad_accounts: 'int', max_stores: 'int', notes: 'text' };
/** Super-admin edit of a workspace. Only whitelisted columns; null clears an override (falls back to the plan). */
export async function updateWorkspace(id, patch = {}) {
  await ensurePlatformSchema(); const sets = []; const vals = [Number(id)];
  for (const [k, t] of Object.entries(PATCHABLE)) {
    if (!(k in patch)) continue; let v = patch[k];
    if (t === 'bool') v = !!v; else if (t === 'num' || t === 'int') { if (v === null || v === '') v = null; else { v = Number(v); if (!Number.isFinite(v) || v < 0) throw Object.assign(new Error(`قيمة غير صحيحة: ${k}`), { status: 400 }); if (t === 'int') v = Math.floor(v); } }
    else { v = v == null ? null : String(v).slice(0, 200); if (k === 'plan' && !PLANS[v]) throw Object.assign(new Error('باقة غير معروفة'), { status: 400 }); if (k === 'status' && !['ACTIVE', 'SUSPENDED'].includes(v)) throw Object.assign(new Error('حالة غير صحيحة'), { status: 400 }); if (k === 'name' && (!v || v.length < 2)) throw Object.assign(new Error('الاسم قصير'), { status: 400 }); }
    vals.push(v); sets.push(`${k} = $${vals.length}`);
  }
  if (patch.features && typeof patch.features === 'object') {
    const clean = {}; for (const k of FEATURE_KEYS) if (k in patch.features) clean[k] = !!patch.features[k];
    if (Object.keys(clean).length) { vals.push(JSON.stringify(clean)); sets.push(`features = features || $${vals.length}::jsonb`); }
  }
  if (!sets.length) return;
  await x(`UPDATE platform.workspaces SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, ...vals);
  bust(id);
}
/** Active customer workspaces (not the owner's) in id order — what the schedulers walk round-robin. */
export async function listSchedulableWorkspaces() {
  await ensurePlatformSchema();
  return (await q("SELECT * FROM platform.workspaces WHERE is_owner_ws = false AND status = 'ACTIVE' ORDER BY id")).map(toContext);
}
export async function listWorkspaces() {
  await ensurePlatformSchema();
  return (await q('SELECT * FROM platform.workspaces ORDER BY id')).map((r) => ({ ...toContext(r), createdAt: r.created_at, notes: r.notes, overrides: { max_users: r.max_users, max_ad_accounts: r.max_ad_accounts, max_stores: r.max_stores, ai_daily_usd: r.ai_daily_usd, ai_monthly_usd: r.ai_monthly_usd } }));
}
/** Secrets of ONE workspace's own channels — shown only to that workspace's owner (and never in the platform admin list). */
export async function getWorkspaceSecrets(id) { const r = await getWorkspaceRow(id); return r ? { joinCode: r.join_code, webhookToken: r.webhook_token } : null; }
export async function rotateWebhookToken(id) { await ensurePlatformSchema(); const t = hex(16); await x('UPDATE platform.workspaces SET webhook_token = $2, updated_at = now() WHERE id = $1', Number(id), t); bust(id); return t; }
export async function rotateJoinCode(id) { await ensurePlatformSchema(); const t = hex(5); await x('UPDATE platform.workspaces SET join_code = $2, updated_at = now() WHERE id = $1', Number(id), t); bust(id); return t; }

// ---- AI usage ledger (per workspace per UTC day) ----
const today = () => new Date().toISOString().slice(0, 10);
export async function addAiUsage(workspaceId, { calls = 1, inputTokens = 0, outputTokens = 0, costUsd = 0, blocked = 0 } = {}) {
  await ensurePlatformSchema();
  await x(`INSERT INTO platform.ai_usage_daily (workspace_id, day, calls, input_tokens, output_tokens, cost_usd, blocked) VALUES ($1, $2::date, $3, $4, $5, $6, $7)
           ON CONFLICT (workspace_id, day) DO UPDATE SET calls = platform.ai_usage_daily.calls + EXCLUDED.calls, input_tokens = platform.ai_usage_daily.input_tokens + EXCLUDED.input_tokens,
           output_tokens = platform.ai_usage_daily.output_tokens + EXCLUDED.output_tokens, cost_usd = platform.ai_usage_daily.cost_usd + EXCLUDED.cost_usd, blocked = platform.ai_usage_daily.blocked + EXCLUDED.blocked`,
    Number(workspaceId), today(), calls, Math.round(inputTokens || 0), Math.round(outputTokens || 0), Number(costUsd) || 0, blocked);
}
/** { today: {calls, costUsd}, month: {calls, inputTokens, outputTokens, costUsd} } for one workspace — from the platform ledger. */
export async function aiUsageFor(workspaceId) {
  await ensurePlatformSchema(); const m = `${today().slice(0, 7)}-01`;
  const t = (await q('SELECT calls::int, cost_usd, blocked::int FROM platform.ai_usage_daily WHERE workspace_id = $1 AND day = $2::date', Number(workspaceId), today()))[0];
  const mo = (await q('SELECT COALESCE(sum(calls),0)::int calls, COALESCE(sum(input_tokens),0)::float in_t, COALESCE(sum(output_tokens),0)::float out_t, COALESCE(sum(cost_usd),0)::float cost, COALESCE(sum(blocked),0)::int blocked FROM platform.ai_usage_daily WHERE workspace_id = $1 AND day >= $2::date', Number(workspaceId), m))[0];
  return { today: { calls: t?.calls || 0, costUsd: Number(t?.cost_usd) || 0, blocked: t?.blocked || 0 }, month: { calls: mo.calls, inputTokens: mo.in_t, outputTokens: mo.out_t, costUsd: mo.cost, blocked: mo.blocked } };
}
export async function aiUsageAll() {
  await ensurePlatformSchema(); const m = `${today().slice(0, 7)}-01`;
  return q(`SELECT workspace_id::int, COALESCE(sum(calls),0)::int calls, COALESCE(sum(input_tokens),0)::float input_tokens, COALESCE(sum(output_tokens),0)::float output_tokens, COALESCE(sum(cost_usd),0)::float cost_usd,
            COALESCE(sum(CASE WHEN day = $2::date THEN cost_usd END),0)::float today_usd FROM platform.ai_usage_daily WHERE day >= $1::date GROUP BY workspace_id`, m, today());
}

// ---- sign-up protection ----
/** Counts a hit for `key` and says whether it is within `max` per `windowSec` (DB-backed: shared by every process, survives restarts). */
export async function rateHit(key, max, windowSec) {
  await ensurePlatformSchema();
  const n = (await q("SELECT count(*)::int n FROM platform.rate_events WHERE key = $1 AND at > now() - ($2 || ' seconds')::interval", key, String(windowSec)))[0].n;
  if (n >= max) return { ok: false, count: n };
  await x('INSERT INTO platform.rate_events (key) VALUES ($1)', key);
  if (Math.random() < 0.02) await x("DELETE FROM platform.rate_events WHERE at < now() - interval '2 days'").catch(() => {});
  return { ok: true, count: n + 1 };
}
export async function pendingUpsert(p) {
  await ensurePlatformSchema();
  const r = await q(`INSERT INTO platform.pending_signups (kind, email, name, company, password_hash, dob, join_code, token_hash, ip, invite_hash, plan_hint, expires_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now() + interval '24 hours')
    ON CONFLICT (email) DO UPDATE SET kind = EXCLUDED.kind, name = EXCLUDED.name, company = EXCLUDED.company, password_hash = EXCLUDED.password_hash, dob = EXCLUDED.dob, join_code = EXCLUDED.join_code,
      token_hash = EXCLUDED.token_hash, ip = EXCLUDED.ip, invite_hash = EXCLUDED.invite_hash, plan_hint = EXCLUDED.plan_hint, sent_count = platform.pending_signups.sent_count + 1, last_sent_at = now(), expires_at = now() + interval '24 hours' RETURNING id, sent_count`,
    p.kind, lc(p.email), p.name, p.company || null, p.passwordHash, p.dob || null, p.joinCode || null, p.tokenHash, p.ip || null, p.inviteHash || null, p.planHint || null);
  return r[0];
}
export async function pendingByHash(tokenHash) { await ensurePlatformSchema(); return (await q('SELECT * FROM platform.pending_signups WHERE token_hash = $1 AND expires_at > now()', tokenHash))[0] || null; }
export async function pendingByEmail(email) { await ensurePlatformSchema(); return (await q('SELECT * FROM platform.pending_signups WHERE email = $1 AND expires_at > now()', lc(email)))[0] || null; }
export async function pendingRetoken(email, tokenHash) { await ensurePlatformSchema(); await x("UPDATE platform.pending_signups SET token_hash = $2, sent_count = sent_count + 1, last_sent_at = now(), expires_at = now() + interval '24 hours' WHERE email = $1", lc(email), tokenHash); }
/** Atomically takes the pending sign-up: true for exactly ONE caller (a double-click / replay gets false). */
export async function pendingDelete(id) { await ensurePlatformSchema(); return (await q('DELETE FROM platform.pending_signups WHERE id = $1 RETURNING id', Number(id))).length === 1; }
export async function pendingCount() { await ensurePlatformSchema(); return (await q('SELECT count(*)::int n FROM platform.pending_signups WHERE expires_at > now()'))[0].n; }
export async function pendingPurgeExpired() { await ensurePlatformSchema(); await x('DELETE FROM platform.pending_signups WHERE expires_at < now()'); }
export async function outboxAdd(to, subject, body) { await ensurePlatformSchema(); await x('INSERT INTO platform.outbox (to_email, subject, body) VALUES ($1, $2, $3)', lc(to), subject, body); }
export async function outboxList(to = null, limit = 20) { await ensurePlatformSchema(); return to ? q('SELECT id::int, to_email, subject, body, created_at FROM platform.outbox WHERE to_email = $1 ORDER BY id DESC LIMIT $2', lc(to), limit) : q('SELECT id::int, to_email, subject, body, created_at FROM platform.outbox ORDER BY id DESC LIMIT $1', limit); }

// ---- invitations (closed trial: nobody can open a workspace without one) ----
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
export async function inviteCreate({ email = null, plan = 'FREE', note = null, ttlDays = 14 } = {}) {
  await ensurePlatformSchema(); const code = hex(12); const days = Math.min(90, Math.max(1, Number(ttlDays) || 14));
  if (!PLANS[plan]) throw Object.assign(new Error('باقة غير معروفة'), { status: 400 });
  const r = await q("INSERT INTO platform.invites (code_hash, email, plan, note, expires_at) VALUES ($1, $2, $3, $4, now() + ($5 || ' days')::interval) RETURNING id, expires_at", sha(code), email ? lc(email) : null, plan, note ? String(note).slice(0, 120) : null, String(days));
  return { id: r[0].id, code, expiresAt: r[0].expires_at };
}
/** A usable invite for this code (and e-mail, when the invite is bound to one) or null. Never returns the code. */
export async function inviteLookup(code, email = null) {
  await ensurePlatformSchema(); const c = String(code || '').trim().toLowerCase(); if (!/^[a-f0-9]{24}$/.test(c)) return null;
  const r = (await q('SELECT id, email, plan, expires_at FROM platform.invites WHERE code_hash = $1 AND used_at IS NULL AND revoked = false AND expires_at > now()', sha(c)))[0];
  if (!r) return null; if (r.email && email && r.email !== lc(email)) return null; return { id: r.id, email: r.email, plan: r.plan, hash: sha(c) };
}
/** Atomically consumes an invite: true for exactly ONE caller. */
export async function inviteClaim(hash, workspaceId = null) { await ensurePlatformSchema(); return (await q('UPDATE platform.invites SET used_at = now(), used_workspace_id = $2 WHERE code_hash = $1 AND used_at IS NULL AND revoked = false AND expires_at > now() RETURNING id', hash, workspaceId)).length === 1; }
export async function inviteUnclaim(hash) { await ensurePlatformSchema(); await x('UPDATE platform.invites SET used_at = NULL, used_workspace_id = NULL WHERE code_hash = $1', hash); }
export async function inviteSetWorkspace(hash, workspaceId) { await ensurePlatformSchema(); await x('UPDATE platform.invites SET used_workspace_id = $2 WHERE code_hash = $1', hash, Number(workspaceId)); }
export async function inviteList() { await ensurePlatformSchema(); return q("SELECT id, email, plan, note, created_at, expires_at, used_at, used_workspace_id, revoked, CASE WHEN revoked THEN 'REVOKED' WHEN used_at IS NOT NULL THEN 'USED' WHEN expires_at < now() THEN 'EXPIRED' ELSE 'OPEN' END AS status FROM platform.invites ORDER BY id DESC LIMIT 200"); }
export async function inviteRevoke(id) { await ensurePlatformSchema(); return (await q('UPDATE platform.invites SET revoked = true WHERE id = $1 AND used_at IS NULL RETURNING id', Number(id))).length === 1; }

// ---- scheduler leadership lease (so only ONE server instance runs the background jobs when several instances share the database) ----
/** true when `holder` now holds lease `name` (a lease is taken when free, expired, or already ours; renewing pushes the expiry). */
export async function leaseAcquire(name, holder, ttlSec = 60) {
  await ensurePlatformSchema();
  const r = await q(`INSERT INTO platform.leases (name, holder, expires_at) VALUES ($1, $2, now() + ($3 || ' seconds')::interval)
    ON CONFLICT (name) DO UPDATE SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at WHERE platform.leases.holder = EXCLUDED.holder OR platform.leases.expires_at < now() RETURNING holder`, name, holder, String(ttlSec));
  return r.length === 1 && r[0].holder === holder;
}
export async function leaseRelease(name, holder) { await ensurePlatformSchema(); await x('DELETE FROM platform.leases WHERE name = $1 AND holder = $2', name, holder); }
export async function leaseInfo(name) { await ensurePlatformSchema(); const r = await q('SELECT holder, expires_at, (expires_at > now()) AS live FROM platform.leases WHERE name = $1', name); return r[0] || null; }

/** Errors recorded in the last `hours`: total + per workspace (kind, count, last message). Counts and scrubbed messages only. */
export async function errorSummary(hours = 24) {
  await ensurePlatformSchema();
  const rows = await q("SELECT workspace_id, kind, count(*)::int AS n, max(created_at) AS last_at, (array_agg(message ORDER BY id DESC))[1] AS last_message FROM platform.events WHERE kind LIKE 'error.%' AND created_at > now() - ($1 || ' hours')::interval GROUP BY workspace_id, kind ORDER BY n DESC LIMIT 50", String(Number(hours) || 24));
  return { total: rows.reduce((t, r) => t + r.n, 0), rows: rows.map((r) => ({ workspaceId: r.workspace_id, kind: r.kind, count: r.n, lastAt: r.last_at, lastMessage: r.last_message })) };
}

// ---- platform event log (never holds a secret or a customer's business data) ----
export async function recordEvent(workspaceId, kind, message, { level = 'info', meta = null } = {}) {
  try { await ensurePlatformSchema(); await x('INSERT INTO platform.events (workspace_id, kind, level, message, meta) VALUES ($1, $2, $3, $4, $5::jsonb)', workspaceId == null ? null : Number(workspaceId), String(kind).slice(0, 60), level, String(message).slice(0, 400), meta ? JSON.stringify(meta).slice(0, 2000) : null); } catch { /* an event must never break the action it records */ }
}
export async function listEvents({ workspaceId = null, limit = 100 } = {}) {
  await ensurePlatformSchema(); const lim = Math.min(300, Math.max(1, Number(limit) || 100));
  return workspaceId == null ? q('SELECT id::int, workspace_id, kind, level, message, created_at FROM platform.events ORDER BY id DESC LIMIT $1', lim)
    : q('SELECT id::int, workspace_id, kind, level, message, created_at FROM platform.events WHERE workspace_id = $1 ORDER BY id DESC LIMIT $2', Number(workspaceId), lim);
}
export const _resetPlatformCacheForTests = () => { cache.clear(); };
