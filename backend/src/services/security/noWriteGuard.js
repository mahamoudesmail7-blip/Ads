// A network guard for the owner's read-only tools: this PROCESS can read, and can send no write at all. It depends on nothing, so it can be installed before anything that talks to Meta is loaded.
const refuse = (why) => Object.assign(new Error(`اتمنع (${why}): العملية دي قراءة بس.`), { status: 403, guard: true });

/** A fetch that lets plain reads through and refuses everything else — also a write disguised as a read. */
export function readsOnlyFetch(realFetch) {
  const guard = async (input, init = {}) => {
    const request = typeof input === 'object' && input && !(input instanceof URL) ? input : null; // a Request object
    const method = String(init.method || request?.method || 'GET').toUpperCase();
    const url = new URL(request ? request.url : String(input));
    const headers = new Headers(init.headers || request?.headers || {});
    if (headers.has('x-http-method-override') || headers.has('x-http-method')) throw refuse('method override header');
    if (method !== 'GET' && method !== 'HEAD') throw refuse(`${method} request`);
    if ([...url.searchParams.keys()].some((k) => k.toLowerCase() === 'method')) throw refuse('method override'); // Graph accepts ?method=post|delete on a GET
    if (init.body !== undefined && init.body !== null) throw refuse('a read with a body');
    return realFetch(input, init);
  };
  guard.readsOnly = true;
  return guard;
}

/** Puts the guard on this process's fetch. `permanent` (the tools) makes it impossible to replace for the life of the process; tests get an undo instead. */
export function installNoWriteGuard({ permanent = false } = {}) {
  const before = globalThis.fetch; const guard = readsOnlyFetch(before);
  if (permanent) { Object.defineProperty(globalThis, 'fetch', { value: guard, writable: false, configurable: false, enumerable: true }); return null; }
  globalThis.fetch = guard;
  return () => { globalThis.fetch = before; };
}
