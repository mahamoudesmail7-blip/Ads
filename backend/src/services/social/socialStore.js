// socialStore.js — AI Social Media storage: settings, per-day content items, alerts/state. All rows live in the `settings`
// table (no schema change, no migration), so they follow the workspace isolation every settings row already has
// (each workspace has its own settings table: one workspace can never read or publish another's plan).
//   social-config           the owner's controls (automation switch, mode, per-page limits/times/products, per-product offer/link)
//   social-items:YYYY-MM-DD one row per Cairo day holding that day's content items (plan, status, result)  ← small rows, restart-safe
//   social-state            alerts + scheduler bookkeeping
import crypto from 'node:crypto';
import { prisma } from '../../prisma.js';
import { addDays, cairoDate } from '../amb/dailyPlanTime.js';

const parse = (s) => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
export const bad = (message, status = 400) => Object.assign(new Error(message), { status });

// every read-modify-write of one row is serialised (two ticks / two clicks can never interleave)
const chains = new Map();
export function lockedRow(id, fn) {
  const prev = chains.get(id) || Promise.resolve();
  const run = prev.then(fn, fn); chains.set(id, run.catch(() => {})); return run;
}
async function readRow(id) { const r = await prisma.settings.findUnique({ where: { id } }); return r ? parse(r.data) : null; }
async function writeRow(id, o) { const data = JSON.stringify(o); await prisma.settings.upsert({ where: { id }, create: { id, data }, update: { data } }); }
export const mutateRow = (id, fallback, fn) => lockedRow(id, async () => { const cur = (await readRow(id)) || fallback(); const r = await fn(cur); await writeRow(id, cur); return r; });
export const readOnly = async (id, fallback) => (await readRow(id)) || fallback();

// ---- items
export const DAY_ROW = (date) => `social-items:${date}`;
const ITEM_ID_RE = /^(\d{4}-\d{2}-\d{2})~[a-f0-9]{8}$/;
export const itemDate = (id) => (ITEM_ID_RE.exec(String(id)) || [])[1] || null;
export const newItemId = (date) => `${date}~${crypto.randomBytes(4).toString('hex')}`;
export async function dayItems(date) { return (await readOnly(DAY_ROW(date), () => ({ items: [] }))).items || []; }
export async function rangeItems(from, to) {
  const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(...await dayItems(d));
  return out;
}
export const mutateDay = (date, fn) => mutateRow(DAY_ROW(date), () => ({ items: [] }), (row) => { row.items = row.items || []; return fn(row.items); });
export async function getItem(id) { const d = itemDate(id); if (!d) return null; return (await dayItems(d)).find((i) => i.id === id) || null; }
/** Applies fn(item) to ONE item under the day lock; fn may mutate and/or return a value. Throws 404 if missing. */
export async function updateItem(id, fn) {
  const d = itemDate(id); if (!d) throw bad('معرّف المحتوى غير صالح.');
  return mutateDay(d, (items) => { const it = items.find((i) => i.id === id); if (!it) throw bad('المحتوى مش موجود.', 404); it.updatedAt = new Date().toISOString(); return fn(it); });
}
export async function addItems(date, list) { return mutateDay(date, (items) => { for (const it of list) items.push(it); return list.length; }); }
/** Today's Cairo date + the days that can still hold due items (yesterday's stragglers, today). */
export const recentDates = (now = new Date()) => { const t = cairoDate(now); return [addDays(t, -1), t]; };

// ---- state + alerts
const STATE_ROW = 'social-state';
const stateFallback = () => ({ alerts: [], lastTickAt: null, lastPlanAt: null, lastMetricsAt: null, lastPublishAt: null });
export const getState = () => readOnly(STATE_ROW, stateFallback);
export const mutateState = (fn) => mutateRow(STATE_ROW, stateFallback, fn);
/** severity: info | warn | error. Repeated identical alerts within 6 h are merged (count++), so one failing page cannot flood the list. */
export function pushAlert({ severity = 'warn', code, message, pageId = null, itemId = null, campaignId = null }) {
  return mutateState((s) => {
    const now = Date.now(); s.alerts = (s.alerts || []).slice(-199);
    const same = s.alerts.find((a) => !a.ack && a.code === code && a.pageId === pageId && (a.campaignId || null) === campaignId && now - Date.parse(a.at) < 6 * 3600_000);
    if (same) { same.count = (same.count || 1) + 1; same.at = new Date(now).toISOString(); same.message = message; return same; }
    const a = { id: crypto.randomBytes(4).toString('hex'), severity, code, message: String(message).slice(0, 300), pageId, itemId, campaignId, at: new Date(now).toISOString(), count: 1, ack: false };
    s.alerts.push(a); return a;
  });
}
export const ackAlert = (id) => mutateState((s) => { const a = (s.alerts || []).find((x) => x.id === id); if (a) a.ack = true; return !!a; });
export const ackAllAlerts = () => mutateState((s) => { for (const a of s.alerts || []) a.ack = true; return true; });
