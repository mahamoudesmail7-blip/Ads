// Product ownership: one media buyer answers for a product from A to Z. One settings row `dtk:owners` = { "<product name key>": memberId }.
// The product list and its numbers are the ones «تحليل المنتجات» already computes; nothing here writes to Meta or to the orders.
import { prisma } from '../../prisma.js';
import { logger } from '../../logger.js';
import * as C from './core.js';
import * as S from './store.js';
import { TenantMap } from '../../tenancy/tenantCollections.js';

const PERIODS = ['today', 'last7', 'last30'];
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const storeOf = async () => (await import('../amb/productAnalyticsStore.js')).dbStore(prisma);
const lookupOf = async (deps, opts) => (deps.lookup ? deps.lookup(opts) : (await import('../amb/productAnalytics.js')).productLookup({ store: await storeOf(), ...opts }));
const overviewOf = async (deps, preset) => (deps.overview ? deps.overview(preset) : (await import('../amb/productAnalytics.js')).getOverview({ preset, store: await storeOf() }));

/** Owners by the product's CURRENT key (names the owner merged later count as one product; the main name's entry wins). */
function canonical(owners, canon) {
  const out = new Map();
  for (const [k, m] of Object.entries(owners)) if (!out.has(canon(k)) || canon(k) === k) out.set(canon(k), m);
  return out;
}

/**
 * Give each buyer the number of products asked for. `keys` = the products on screen, biggest spend first. What a buyer already has stays (their smallest ones are
 * released if the number went down); free products are handed out one at a time to whoever is furthest from their number, so the big ones are spread. Pure.
 */
export function splitByCounts({ keys, owners, counts }) {
  const next = { ...owners };
  const want = new Map(Object.entries(counts || {}).filter(([, n]) => Number.isInteger(n) && n >= 0));
  const held = new Map([...want.keys()].map((m) => [m, []]));
  for (const k of keys) if (held.has(next[k])) held.get(next[k]).push(k);
  for (const [m, list] of held) for (const k of list.splice(want.get(m))) delete next[k];
  for (const k of keys) {
    if (next[k]) continue;
    let pick = null, best = 0;
    for (const [m, n] of want) { const left = n - held.get(m).length; if (left > 0 && left / n > best) { best = left / n; pick = m; } }
    if (!pick) break;
    next[k] = pick; held.get(pick).push(k);
  }
  return next;
}

/** (task) -> the member who owns its product, or null. A task is placed by its campaign first, then by its exact product name. */
export async function ownerResolver(deps = {}) {
  const owners = await S.loadOwners();
  if (!Object.keys(owners).length) { const none = () => null; none.any = false; return none; }
  const lk = await lookupOf(deps, { campaigns: true });
  const by = canonical(owners, lk.canon);
  const resolve = (t) => by.get(lk.keyOfCampaign.get(t.campaignId || t.tech?.campaignId) || lk.keyOfName(t.product?.name)) || null;
  resolve.any = true; // product owners exist: automatic distribution then follows them and nothing else
  return resolve;
}

/**
 * Mark every open task with its product's owner and give the owner the ones nobody has. `reassign` (the manager just changed ownership) also moves not-started
 * automatic tasks away from someone else. Mutates the tasks; returns [{ task, from }] for the ones that changed hands.
 */
export function applyOwners(tasks, resolve, members, { reassign = false } = {}) {
  const here = new Set(members.map((m) => m.id)), moved = [];
  for (const t of tasks) {
    if (!C.isOpen(t)) continue;
    const owner = resolve(t);
    if (owner) t.ownerId = owner; else delete t.ownerId;
    if (!owner || !here.has(owner) || t.status !== 'PENDING' || t.assigneeId === owner) continue;
    if (t.assigneeId && (!reassign || t.source === 'MANUAL')) continue;
    moved.push({ task: t, from: t.assigneeId || null }); t.assigneeId = owner;
  }
  return moved;
}

export async function applyToDay(date, actor, deps = {}) {
  if (!(await S.loadDay(date))) return 0;
  const resolve = await ownerResolver(deps);
  const members = C.availableMembers((await S.loadConfig()).team, date);
  let n = 0;
  await S.updateDay(date, (day) => {
    for (const { task, from } of applyOwners(day.tasks, resolve, members, { reassign: true })) {
      n += 1; S.logEntry(day, { action: from ? 'REASSIGNED' : 'ASSIGNED', taskId: task.id, taskTitle: task.title, memberId: task.assigneeId, fromMemberId: from || undefined, actorName: actor?.name || 'السيستم', text: 'راحت لصاحب المنتج' });
    }
    return day;
  });
  return n;
}

/** The products screen: the owner account sees every product; a media buyer sees only the ones they own. */
export async function productsView(user, { preset = 'last30', deps = {} } = {}) {
  const cfg = await S.loadConfig();
  const admin = C.seesAll(user);
  const me = cfg.team.find((m) => m.userId && user && m.userId === user.id) || null;
  const period = PERIODS.includes(preset) ? preset : 'last30';
  const head = { admin, linked: !!me, preset: period };
  if (!admin && !me) return { ...head, members: [], rows: [] };
  const overview = await overviewOf(deps, period);
  if (overview.pending) return { ...head, pending: true, members: [], rows: [] };
  const lk = await lookupOf(deps, { campaigns: false });
  const team = cfg.team.filter((m) => m.active !== false);
  const known = new Set(team.map((m) => m.id));
  const owners = canonical(await S.loadOwners(), lk.canon);
  const gone = new Set((await S.loadOut()).map(lk.canon)); // taken out of the distribution
  const ownerOf = (key) => (!gone.has(key) && known.has(owners.get(key)) ? owners.get(key) : null);
  let rows = overview.rows.map((r) => ({ key: r.key, id: r.id, name: r.name, spend: r.spend, orders: r.orders, cpa: r.cpa, activeCampaigns: r.activeCampaigns, ownerId: ownerOf(r.key), out: gone.has(r.key) }));
  const seen = new Set(rows.map((r) => r.key));
  // a product with no movement in this period still belongs to its owner (and a taken-out one must stay reachable to bring back)
  for (const key of new Set([...owners.keys(), ...gone])) if (!seen.has(key) && (ownerOf(key) || gone.has(key)) && lk.has(key)) rows.push({ key, id: lk.idOf(key), name: lk.nameOf(key), spend: 0, orders: 0, cpa: null, activeCampaigns: overview.activeKnown ? 0 : null, ownerId: ownerOf(key), out: gone.has(key) });
  if (!admin) rows = rows.filter((r) => r.ownerId === me.id);
  const view = (m) => ({ id: m.id, name: m.name, linked: !!m.userId });
  return { ...head, me: me?.id || null, window: overview.window, activeKnown: !!overview.activeKnown, members: (admin ? team : [me]).map(view), rows };
}

async function knownKeys(keys, deps) {
  const lk = await lookupOf(deps, { campaigns: false });
  const list = [...new Set((Array.isArray(keys) ? keys : []).map((k) => lk.canon(String(k))))].filter((k) => lk.has(k));
  if (!list.length) throw bad('مفيش منتجات مختارة.');
  return { lk, list };
}
async function checkMember(memberId) {
  const m = (await S.loadConfig()).team.find((x) => x.id === memberId && x.active !== false);
  if (!m) throw bad('الميديا باير مش موجود.', 404);
  return m;
}

export async function setOwner({ keys, memberId }, { deps = {} } = {}) {
  if (memberId) await checkMember(memberId);
  const { lk, list } = await knownKeys(keys, deps);
  await S.updateOwners((owners) => {
    for (const old of Object.keys(owners)) if (list.includes(lk.canon(old))) delete owners[old];
    if (memberId) for (const k of list) owners[k] = memberId;
    return owners;
  });
  if (memberId) await S.updateOut((out) => out.filter((k) => !list.includes(lk.canon(k)))); // handing it to someone brings it back
  return { ok: true, changed: list.length };
}

/** «خلصت»: the product leaves the distribution (and its owner) until the manager brings it back. */
export async function setOut({ keys, out }, { deps = {} } = {}) {
  const { lk, list } = await knownKeys(keys, deps);
  await S.updateOut((cur) => { const rest = cur.filter((k) => !list.includes(lk.canon(k))); return out ? [...rest, ...list] : rest; });
  if (out) await S.updateOwners((owners) => { for (const old of Object.keys(owners)) if (list.includes(lk.canon(old))) delete owners[old]; return owners; });
  return { ok: true, changed: list.length };
}

/** `exclude` given = the manager ticked `keys` as THE products to hand out: those come back if they were out, and the excluded ones leave the distribution. */
export async function splitProducts({ keys, counts, exclude }, { deps = {} } = {}) {
  const want = {};
  for (const [id, n] of Object.entries(counts || {})) {
    const num = Number(n);
    if (n === '' || n === null) continue;
    if (!Number.isInteger(num) || num < 0 || num > 2000) throw bad('عدد المنتجات لازم يكون رقم صحيح.');
    await checkMember(id); want[id] = num;
  }
  if (!Object.keys(want).length) throw bad('اكتب عدد المنتجات لكل ميديا باير.');
  const { lk, list: asked } = await knownKeys(keys, deps);
  const chosen = Array.isArray(exclude);
  const rest = chosen ? [...new Set(exclude.map((k) => lk.canon(String(k))))].filter((k) => lk.has(k) && !asked.includes(k)) : [];
  if (chosen) {
    await S.updateOut((cur) => [...cur.filter((k) => !asked.includes(lk.canon(k)) && !rest.includes(lk.canon(k))), ...rest]);
    await S.updateOwners((owners) => { for (const old of Object.keys(owners)) if (rest.includes(lk.canon(old))) delete owners[old]; return owners; });
  }
  const gone = new Set((await S.loadOut()).map(lk.canon));
  const list = asked.filter((k) => !gone.has(k));
  let result = {};
  await S.updateOwners((owners) => {
    const now = Object.fromEntries(canonical(owners, lk.canon));
    result = splitByCounts({ keys: list, owners: now, counts: want });
    return result;
  });
  return { ok: true, assigned: list.filter((k) => result[k]).length, left: list.filter((k) => !result[k]).length, excluded: rest.length };
}

// today's tasks follow a little after the LAST change: deleting many products one by one must not rebuild the day once per click
const waiting = new TenantMap();
export const applySoon = (date, actor) => {
  clearTimeout(waiting.get(date));
  waiting.set(date, setTimeout(() => { waiting.delete(date); applyToDay(date, actor).catch((e) => logger.warn('[dailyTasks] owners not applied to the day', { message: e.message })); }, 20_000));
};
