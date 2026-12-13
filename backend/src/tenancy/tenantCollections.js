// Map / Set that keep a SEPARATE bucket per workspace. The system has many module-level caches and in-process locks keyed by ids that two workspaces
// can both have (store "default", product 5, month "2026-11", batch 3 …). Swapping `new Map()` for `new TenantMap()` makes them workspace-safe without
// touching a single call site (same API). For the owner workspace (today's production) it behaves exactly like a plain Map.
import { wsKey } from './context.js';

export class TenantMap {
  constructor() { this._m = new Map(); }
  _b() { const k = wsKey(); let b = this._m.get(k); if (!b) { b = new Map(); this._m.set(k, b); } return b; }
  get(k) { return this._b().get(k); }
  set(k, v) { this._b().set(k, v); return this; }
  has(k) { return this._b().has(k); }
  delete(k) { return this._b().delete(k); }
  clear() { this._b().clear(); }
  get size() { return this._b().size; }
  keys() { return this._b().keys(); }
  values() { return this._b().values(); }
  entries() { return this._b().entries(); }
  forEach(fn, t) { return this._b().forEach(fn, t); }
  [Symbol.iterator]() { return this._b()[Symbol.iterator](); }
}

export class TenantSet {
  constructor() { this._m = new Map(); }
  _b() { const k = wsKey(); let b = this._m.get(k); if (!b) { b = new Set(); this._m.set(k, b); } return b; }
  add(v) { this._b().add(v); return this; }
  has(v) { return this._b().has(v); }
  delete(v) { return this._b().delete(v); }
  clear() { this._b().clear(); }
  get size() { return this._b().size; }
  values() { return this._b().values(); }
  keys() { return this._b().keys(); }
  forEach(fn, t) { return this._b().forEach(fn, t); }
  [Symbol.iterator]() { return this._b()[Symbol.iterator](); }
}

/** A single cached value, kept SEPARATELY per workspace (for `let cache = null` style module state). get() / set(v) / clear(). */
export class TenantSlot {
  constructor() { this._m = new Map(); }
  get() { const v = this._m.get(wsKey()); return v === undefined ? null : v; }
  set(v) { this._m.set(wsKey(), v); return v; }
  clear() { this._m.delete(wsKey()); }
}

/** A plain object whose properties live SEPARATELY per workspace (module-level `export const stats = {…}` that code mutates in place). `init()` builds each workspace's fresh copy. */
export function tenantObject(init) {
  const by = new Map();
  const cur = () => { const k = wsKey(); let o = by.get(k); if (!o) { o = init(); by.set(k, o); } return o; };
  return new Proxy({}, {
    get: (_t, p) => cur()[p], set: (_t, p, v) => { cur()[p] = v; return true; },
    has: (_t, p) => p in cur(), ownKeys: () => Reflect.ownKeys(cur()), getOwnPropertyDescriptor: (_t, p) => (p in cur() ? { enumerable: true, configurable: true, value: cur()[p] } : undefined),
  });
}
