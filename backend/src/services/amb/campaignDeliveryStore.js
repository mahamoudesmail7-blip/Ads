// Where «تسليم وربحية الحملات» keeps what the owner imports. No schema change: compact JSON rows in the settings table (dbStore, per workspace)
// or one JSON file (fileStore, the local preview). Orders and shipments are kept per MONTH so a re-import only rewrites the months it touches.
//   cd:o:YYYY-MM  → { [orderId]: order }       cd:s:YYYY-MM → { [tracking]: shipment }       cd:h → [import history, newest first]
// Personal data is never kept: phones are one-way hashes, names/addresses are never read.
import fs from 'node:fs/promises';
import path from 'node:path';

const O = 'cd:o:', S = 'cd:s:', H = 'cd:h';
const parse = (row) => { try { return row ? JSON.parse(row.data) : null; } catch { return null; } };
export const HISTORY_MAX = 60;

export function dbStore(prisma) {
  const put = (id, value) => prisma.settings.upsert({ where: { id }, create: { id, data: JSON.stringify(value) }, update: { data: JSON.stringify(value) } });
  const read = async (prefix, months) => {
    const rows = await prisma.settings.findMany({ where: months ? { id: { in: months.map((m) => prefix + m) } } : { id: { startsWith: prefix } } });
    return Object.fromEntries(rows.map((r) => [r.id.slice(prefix.length), parse(r) || {}]));
  };
  return {
    getOrders: (months) => read(O, months),
    putOrders: (month, map) => put(O + month, map),
    getShips: (months) => read(S, months),
    putShips: (month, map) => put(S + month, map),
    getHistory: async () => parse(await prisma.settings.findUnique({ where: { id: H } })) || [],
    addHistory: async (entry) => { const list = parse(await prisma.settings.findUnique({ where: { id: H } })) || []; await put(H, [entry, ...list].slice(0, HISTORY_MAX)); },
    version: async () => String((parse(await prisma.settings.findUnique({ where: { id: H } })) || [])[0]?.at || ''), // every import writes a history line, so its time is the data's version
    clear: () => prisma.settings.deleteMany({ where: { id: { startsWith: 'cd:' } } }),
  };
}

export function fileStore(file) {
  let chain = Promise.resolve();
  let mem = null, stamp = 0;
  const load = async () => {
    if (mem) return mem;
    try { mem = JSON.parse(await fs.readFile(file, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') throw err; mem = { o: {}, s: {}, h: [] }; } // a damaged file must not be silently replaced
    return mem;
  };
  let queued = false;
  // the change is applied to memory at once; the file is rewritten once for however many changes arrived meanwhile
  const save = async (change) => {
    const d = await load();
    change(d); stamp += 1;
    if (!queued) {
      queued = true;
      chain = chain.catch(() => {}).then(async () => {
        queued = false;
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(`${file}.tmp`, JSON.stringify(d));
        await fs.rename(`${file}.tmp`, file);
      });
    }
    return chain;
  };
  const pickMonths = (obj, months) => (months ? Object.fromEntries(months.filter((m) => obj[m]).map((m) => [m, obj[m]])) : { ...obj });
  return {
    getOrders: async (months) => pickMonths((await load()).o, months),
    putOrders: (month, map) => save((d) => { d.o[month] = map; }),
    getShips: async (months) => pickMonths((await load()).s, months),
    putShips: (month, map) => save((d) => { d.s[month] = map; }),
    getHistory: async () => (await load()).h,
    addHistory: (entry) => save((d) => { d.h = [entry, ...d.h].slice(0, HISTORY_MAX); }),
    version: async () => String(stamp),
    clear: () => save((d) => { d.o = {}; d.s = {}; d.h = []; }),
  };
}
