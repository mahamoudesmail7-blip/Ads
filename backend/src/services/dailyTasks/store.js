// Daily Tasks storage — settings rows only (no schema change): `dtk:cfg` = team + options, `dtk:day:YYYY-MM-DD` = that day's tasks + activity log.
// Every read-modify-write of a day goes through `withLock` (one chain per key) so two clicks / the scheduler can never overwrite each other.
import { prisma } from '../../prisma.js';
import { DEFAULT_CONFIG, validDate, newId } from './core.js';
import { TenantMap } from '../../tenancy/tenantCollections.js';

const CFG = 'dtk:cfg'; const DAY = 'dtk:day:';
const parse = (s) => { try { return JSON.parse(s || 'null'); } catch { return null; } };
const chains = new TenantMap();
export function withLock(key, fn) {
  const prev = chains.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  chains.set(key, run.catch(() => {}));
  return run;
}

// the old built-in minimums (scale 15 / problem 4 / test 2 / mix 3) can no longer be met by real work once scale needs a cost ≤ 80: they are replaced by the single «at least N tasks per person» floor
const oldQuota = (q) => !!q && q.SCALE === 15 && q.PROBLEM === 4 && q.TEST === 2 && q.MIX === 3;
const mergeCfg = (c) => ({ team: Array.isArray(c?.team) ? c.team : [], options: { ...DEFAULT_CONFIG, ...(c?.options || {}), quota: oldQuota(c?.options?.quota) ? { ...DEFAULT_CONFIG.quota } : { ...DEFAULT_CONFIG.quota, ...(c?.options?.quota || {}) }, types: { ...DEFAULT_CONFIG.types, ...(c?.options?.types || {}) }, routines: Array.isArray(c?.options?.routines) ? c.options.routines : [] }, seeded: !!c?.seeded, updatedAt: c?.updatedAt || null });

export async function loadConfig() { const row = await prisma.settings.findUnique({ where: { id: CFG } }); return mergeCfg(parse(row?.data)); }
export async function saveConfig(cfg) { const c = { ...cfg, updatedAt: new Date().toISOString() }; const data = JSON.stringify(c); await prisma.settings.upsert({ where: { id: CFG }, create: { id: CFG, data }, update: { data } }); return mergeCfg(c); }
/** Read-modify-write of the config under the lock. */
export const updateConfig = (fn) => withLock(CFG, async () => { const cur = await loadConfig(); const next = (await fn(cur)) || cur; return saveConfig(next); });

export async function loadDay(date) {
  if (!validDate(date)) return null;
  const row = await prisma.settings.findUnique({ where: { id: DAY + date } });
  const d = parse(row?.data); return d && Array.isArray(d.tasks) ? d : null;
}
export async function saveDay(day) { const data = JSON.stringify(day); await prisma.settings.upsert({ where: { id: DAY + day.date }, create: { id: DAY + day.date, data }, update: { data } }); return day; }
export const emptyDay = (date) => ({ date, generatedAt: null, tasks: [], log: [], notes: { carriedIn: 0, generator: {} } });
/** Read-modify-write of a day under its lock. `fn(day)` may mutate and return nothing / return a replacement. */
export const updateDay = (date, fn) => withLock(DAY + date, async () => { const day = (await loadDay(date)) || emptyDay(date); const out = (await fn(day)) || day; await saveDay(out); return out; });
export async function loadRange(from, to) {
  const rows = await prisma.settings.findMany({ where: { id: { gte: DAY + from, lte: DAY + to } } });
  return rows.map((r) => parse(r.data)).filter((d) => d && validDate(d.date) && d.date >= from && d.date <= to).sort((a, b) => a.date.localeCompare(b.date));
}
export const logEntry = (day, e) => { day.log.push({ id: newId('l'), at: new Date().toISOString(), ...e }); if (day.log.length > 800) day.log.splice(0, day.log.length - 800); };

// Product ownership (`dtk:owners` = { productKey: memberId }) — see owners.js.
const OWNERS = 'dtk:owners';
export async function loadOwners() { const row = await prisma.settings.findUnique({ where: { id: OWNERS } }); const v = parse(row?.data); return v && typeof v === 'object' ? v : {}; }
export const updateOwners = (fn) => withLock(OWNERS, async () => { const next = fn(await loadOwners()); const data = JSON.stringify(next); await prisma.settings.upsert({ where: { id: OWNERS }, create: { id: OWNERS, data }, update: { data } }); return next; });

// Products the manager took out of the distribution (sold out…): `dtk:out` = [productKey]
const OUT = 'dtk:out';
export async function loadOut() { const row = await prisma.settings.findUnique({ where: { id: OUT } }); const v = parse(row?.data); return Array.isArray(v) ? v : []; }
export const updateOut = (fn) => withLock(OUT, async () => { const next = fn(await loadOut()); const data = JSON.stringify(next); await prisma.settings.upsert({ where: { id: OUT }, create: { id: OUT, data }, update: { data } }); return next; });

// Proof images: one settings row per task (`dtk:proof:<taskId>` = [{ name, type, data(base64) }]) so the day row never grows by megabytes.
const PROOF = 'dtk:proof:';
export async function saveProofFiles(taskId, files) { const data = JSON.stringify(files); await prisma.settings.upsert({ where: { id: PROOF + taskId }, create: { id: PROOF + taskId, data }, update: { data } }); }
export async function loadProofFiles(taskId) { const row = await prisma.settings.findUnique({ where: { id: PROOF + taskId } }); const v = parse(row?.data); return Array.isArray(v) ? v : []; }
