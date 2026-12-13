// Easy Orders webhooks of ONE customer workspace: /api/webhooks/w/<workspace-webhook-token>/easyorders[/<storeId>].
// The token (random, per workspace, rotatable) is the ONLY thing that selects the workspace — the handlers then run inside it, so the secrets that are tried,
// the store that is credited and the database the order is written to are all that customer's. The original bare /api/webhooks/easyorders URLs keep serving the
// platform owner's workspace only (nothing sets a workspace there), so a customer's secret can never reach — or be matched against — another customer's data.
import { Router } from 'express';
import { getWorkspaceByWebhookToken } from '../tenancy/platform.js';
import { runInWorkspace } from '../tenancy/context.js';
import { ensureWorkspaceStoresLoaded } from '../services/easyOrdersDbStores.js';
import { createWebhooksRouter } from './webhooks.js';

export function createWorkspaceWebhooksRouter(overrides = {}) {
  const router = Router({ mergeParams: true });
  router.use(async (req, res, next) => {
    try {
      const ws = await getWorkspaceByWebhookToken(req.params.token);
      if (!ws || ws.status !== 'ACTIVE') return res.status(404).json({ error: 'NOT_FOUND' }); // same answer for "no such token" and "suspended" — nothing to probe
      return runInWorkspace(ws, async () => { await ensureWorkspaceStoresLoaded(); next(); });
    } catch (e) { return next(e); }
  });
  router.use(createWebhooksRouter(overrides));
  return router;
}
export default createWorkspaceWebhooksRouter();
