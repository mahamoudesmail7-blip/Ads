// MULTI-TENANT (SaaS) — the per-request / per-job "which workspace am I working for" context.
//
// The workspace is NEVER taken from anything the browser sends. It comes from the server-signed session (middleware/auth.js), from the secret
// webhook token of a workspace (routes/webhooks), or it is set explicitly by server code (provisioning, tests). Everything below this line —
// prisma, caches, Easy Orders stores, AI limits — reads it from here.
//
// With MULTI_TENANT off (today's production) nothing ever calls runInWorkspace(), so every function here answers "the owner workspace" and the
// system behaves exactly as before.
import { AsyncLocalStorage } from 'node:async_hooks';

const als = new AsyncLocalStorage();

export const OWNER_WORKSPACE_ID = 1;
export const OWNER_KEY = 'owner';
/** The platform owner's own workspace = the existing `public` schema (all today's data). Never moved, never copied. */
export const OWNER_WORKSPACE = Object.freeze({ id: OWNER_WORKSPACE_ID, key: OWNER_KEY, schema: 'public', isOwner: true, name: 'owner', status: 'ACTIVE' });

export const multiTenantEnabled = () => /^(1|true|yes|on)$/i.test(String(process.env.MULTI_TENANT || '').trim());

/** Run `fn` (sync or async) for one workspace. Everything it awaits / schedules keeps that workspace. */
export function runInWorkspace(ws, fn) { return als.run(ws, fn); }
/** The workspace of the current request/job, or null when nothing set one (= the owner workspace). */
export function currentWorkspace() { return als.getStore() || null; }
export function currentWorkspaceOrOwner() { return als.getStore() || OWNER_WORKSPACE; }
export const wsKey = () => (als.getStore()?.key || OWNER_KEY);
/** true for the platform owner's workspace (also when nothing set a workspace). */
export const isOwnerWorkspace = () => { const w = als.getStore(); return !w || w.isOwner === true; };
/** process.env for the owner workspace; an EMPTY object for every other workspace — a tenant must never inherit the platform owner's keys, accounts or stores. */
export const envForWorkspace = () => (isOwnerWorkspace() ? process.env : {});
