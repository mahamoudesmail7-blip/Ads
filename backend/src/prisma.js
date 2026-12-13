// The Prisma client every route/service imports — never create another one (that would exhaust the DB connection pool).
//
// MULTI-TENANT: `prisma` is a thin proxy. Inside a workspace context (tenancy/context.js — set by the authenticated session, a workspace webhook token, or
// provisioning code) it forwards to THAT workspace's own client (its own Postgres schema). Outside any context — and for the owner's workspace — it is the
// original client on the `public` schema, exactly as before. With MULTI_TENANT off nothing ever sets a context, so this file changes nothing.
import { PrismaClient } from '@prisma/client';
import { currentWorkspace } from './tenancy/context.js';
import { tenantClient } from './tenancy/clients.js';

// Interactive transactions (daily-plan versioning, policy supersede…) must survive a slow round trip to a remote Postgres (Neon): the default 5 s window made a merely SLOW commit fail as "transaction already closed"; 20 s is comfortably above any real commit.
export const basePrisma = new PrismaClient({ transactionOptions: { maxWait: 10_000, timeout: 20_000 } });

function clientForContext() {
  const ws = currentWorkspace();
  if (!ws || ws.isOwner) return basePrisma;
  return tenantClient(ws.schema);
}

export const prisma = new Proxy(basePrisma, {
  get(_target, prop) {
    const c = clientForContext();
    const v = c[prop];
    return typeof v === 'function' ? v.bind(c) : v;
  },
});
