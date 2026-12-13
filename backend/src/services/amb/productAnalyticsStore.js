// Where the things the owner adds are kept: product costs, confirmed «same product» names and imported courier results.
// dbStore (the system) keeps them in the settings table under «pa:» keys — per workspace, no schema change. fileStore (the local preview) keeps a JSON file.
// Shipment events are only ever APPENDED (an audit trail of every status an order went through); re-importing the same line adds nothing.
import fs from 'node:fs/promises';
import path from 'node:path';

const sig = (e) => [e.status, e.raw, e.date, e.reason, e.collected, e.shipFee, e.returnFee, e.tracking].join('|');
/** Adds only events that are not there yet. Pure: returns the new record. */
export function appendEvents(record, events, at) {
  const list = [...(record?.events || [])];
  const seen = new Set(list.map(sig));
  for (const e of events) if (!seen.has(sig(e))) { list.push({ ...e, at }); seen.add(sig(e)); }
  return { events: list, importedAt: at };
}
function aliasChange(aliases, other, main) {
  if (!main) { delete aliases[other]; return; }
  const target = aliases[main] || main;
  if (target === other) return;
  for (const [k, v] of Object.entries(aliases)) if (v === other) aliases[k] = target; // no chains
  aliases[other] = target;
}

const COST = 'pa:cost:', SHIP = 'pa:ship:', ALIASES = 'pa:aliases', VIEW = 'pa:view:';
const parse = (row) => { try { return row ? JSON.parse(row.data) : null; } catch { return null; } };
export function dbStore(prisma) {
  const put = (id, value) => prisma.settings.upsert({ where: { id }, create: { id, data: JSON.stringify(value) }, update: { data: JSON.stringify(value) } });
  const rows = (prefix) => prisma.settings.findMany({ where: { id: { startsWith: prefix } } });
  const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
  return {
    getCosts: async () => Object.fromEntries((await rows(COST)).map((r) => [r.id.slice(COST.length), parse(r) || {}])),
    saveCosts: (key, costs) => put(COST + key, costs),
    getAliases: async () => parse(await prisma.settings.findUnique({ where: { id: ALIASES } })) || {},
    saveAlias: async (other, main) => {
      const aliases = parse(await prisma.settings.findUnique({ where: { id: ALIASES } })) || {};
      aliasChange(aliases, other, main);
      await put(ALIASES, aliases);
    },
    getShipments: async () => Object.fromEntries((await rows(SHIP)).map((r) => [r.id.slice(SHIP.length), parse(r) || { events: [] }])),
    addShipmentEvents: async (byOrder) => {
      const at = new Date().toISOString();
      for (const part of chunks(Object.entries(byOrder), 500)) {
        const old = new Map((await prisma.settings.findMany({ where: { id: { in: part.map(([id]) => SHIP + id) } } })).map((r) => [r.id, parse(r)]));
        const fresh = part.filter(([id]) => !old.has(SHIP + id));
        if (fresh.length) await prisma.settings.createMany({ data: fresh.map(([id, ev]) => ({ id: SHIP + id, data: JSON.stringify(appendEvents(null, ev, at)) })), skipDuplicates: true });
        const known = part.filter(([id]) => old.has(SHIP + id));
        for (const some of chunks(known, 25)) await Promise.all(some.map(([id, ev]) => put(SHIP + id, appendEvents(old.get(SHIP + id), ev, at))));
      }
    },
    clearShipments: () => prisma.settings.deleteMany({ where: { id: { startsWith: SHIP } } }),
    getView: async (key) => parse(await prisma.settings.findUnique({ where: { id: VIEW + key } })),
    saveView: (key, answer) => put(VIEW + key, answer),
  };
}

export function fileStore(file) {
  let chain = Promise.resolve();
  const read = async () => {
    try { const d = JSON.parse(await fs.readFile(file, 'utf8')); return { costs: d.costs || {}, shipments: d.shipments || {}, aliases: d.aliases || {}, views: d.views || {} }; }
    catch (err) { if (err.code === 'ENOENT') return { costs: {}, shipments: {}, aliases: {}, views: {} }; throw err; } // a damaged file must not be silently overwritten
  };
  const write = (change) => (chain = chain.catch(() => {}).then(async () => {
    const data = await read();
    change(data);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(`${file}.tmp`, JSON.stringify(data));
    await fs.rename(`${file}.tmp`, file);
  }));
  return {
    getView: async (key) => (await read()).views[key] || null,
    saveView: (key, answer) => write((d) => { d.views[key] = answer; }),
    getCosts: async () => (await read()).costs,
    saveCosts: (key, costs) => write((d) => { d.costs[key] = costs; }),
    getShipments: async () => (await read()).shipments,
    // «the same product under two names» — only what the owner confirmed: { otherNameKey: mainNameKey }
    getAliases: async () => (await read()).aliases,
    saveAlias: (other, main) => write((d) => aliasChange(d.aliases, other, main)),
    addShipmentEvents: (byOrder) => write((d) => {
      const at = new Date().toISOString();
      for (const [orderId, events] of Object.entries(byOrder)) d.shipments[orderId] = appendEvents(d.shipments[orderId], events, at);
    }),
    clearShipments: () => write((d) => { d.shipments = {}; }),
  };
}
