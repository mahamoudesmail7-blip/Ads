// «ربط متجر Easy Orders من الشاشة» — ADMIN only. Lets the owner of a separate installation connect his own stores (API key + webhook secrets) without any
// server access. Secrets are written ENCRYPTED and are NEVER returned. Stores configured by server env vars (the main installation) are not editable here.
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { asyncRoute } from '../middleware/errorHandler.js';
import { listDbStores, saveDbStore, removeDbStore, testApiKey } from '../services/easyOrdersDbStores.js';
import { getStoreApiKey } from '../services/easyOrdersStores.js';

const router = Router();
router.use(requireAuth, requireRole('ADMIN'));

const baseUrl = (req) => `${req.protocol}://${req.get('host')}`;
const withUrls = (req, s) => ({ ...s, webhookUrl: `${baseUrl(req)}/api/webhooks/easyorders/${s.id}` });
const fail = (res, e) => res.status(e.status || 500).json({ error: e.status ? 'BAD_REQUEST' : 'SERVER_ERROR', message: e.message });

router.get('/', asyncRoute(async (req, res) => {
  const stores = (await listDbStores()).map((s) => withUrls(req, s));
  res.json({ stores, note: 'المفاتيح مخزّنة مشفّرة ومش بتتعرض تاني. لو سبت خانة المفتاح فاضية عند التعديل بيفضل القديم.' });
}));

router.post('/', asyncRoute(async (req, res) => {
  try {
    const id = await saveDbStore(req.body || {});
    const test = await testApiKey(getStoreApiKey(id));
    res.status(201).json({ ok: true, id, test, webhookUrl: `${baseUrl(req)}/api/webhooks/easyorders/${id}` });
  } catch (e) { fail(res, e); }
}));

router.put('/:id', asyncRoute(async (req, res) => {
  try {
    const id = await saveDbStore(req.body || {}, { id: String(req.params.id) });
    res.json({ ok: true, id });
  } catch (e) { fail(res, e); }
}));

router.post('/:id/test', asyncRoute(async (req, res) => {
  const key = getStoreApiKey(String(req.params.id));
  res.json(await testApiKey(key));
}));

router.delete('/:id', asyncRoute(async (req, res) => {
  try { await removeDbStore(String(req.params.id)); res.json({ ok: true }); } catch (e) { fail(res, e); }
}));

export default router;
