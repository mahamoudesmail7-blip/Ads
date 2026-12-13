// «مساحة العمل» — the customer-facing side of multi-tenancy: the setup wizard's data (what is connected, what is next), connection tests / disconnects,
// the team join code, this workspace's own webhook address and its own AI usage. Everything here is scoped to the workspace of the SESSION (middleware/auth.js);
// there is no workspace id in any URL or body, so a customer cannot name another one.
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { asyncRoute } from '../middleware/errorHandler.js';
import { prisma } from '../prisma.js';
import { logger } from '../logger.js';
import { multiTenantEnabled } from '../tenancy/context.js';
import { updateWorkspace, getWorkspaceSecrets, rotateJoinCode, rotateWebhookToken, aiUsageFor, recordEvent, listEvents } from '../tenancy/platform.js';
import { listDbStores, removeDbStore, testApiKey } from '../services/easyOrdersDbStores.js';
import { getStoreApiKey, listStores } from '../services/easyOrdersStores.js';
import * as metaAuth from '../services/metaAuth.js';
import * as tiktokKeys from '../services/amb/tiktok/keys.js';
import { checkBudget } from '../services/aiGateway/index.js';

const router = Router();
router.use(requireAuth);
const adminOnly = requireRole('ADMIN');
const ownerOnly = (req, res, next) => (req.user?.is_owner ? next() : res.status(403).json({ error: 'FORBIDDEN', message: 'الإجراء ده لصاحب الشركة بس.' }));
const safe = async (fn, fallback = null) => { try { return await fn(); } catch (e) { logger.warn('WORKSPACE_OVERVIEW_PART_FAILED', { message: e.message }); return fallback; } };
const baseUrl = (req) => `${req.protocol}://${req.get('host')}`;

/** One row per service the wizard shows: state = CONNECTED | NOT_CONNECTED | ERROR | NA. Never a credential value. */
async function connectionsStatus() {
  const [stores, meta, tiktok] = await Promise.all([
    safe(() => listDbStores(), []),
    safe(() => metaAuth.getStatus(), null),
    safe(() => tiktokKeys.getStatus(), null),
  ]);
  const withKey = (stores || []).filter((s) => s.hasApiKey);
  return {
    easyorders: { key: 'easyorders', title: 'Easy Orders (المتاجر)', state: withKey.length ? 'CONNECTED' : 'NOT_CONNECTED', detail: withKey.length ? `${withKey.length} متجر مربوط` : 'اربط متجرك بمفتاح الـ API', count: withKey.length, page: 'store-connections.html' },
    meta: { key: 'meta', title: 'Meta Ads (الحسابات الإعلانية)', state: meta?.connected ? 'CONNECTED' : 'NOT_CONNECTED', detail: meta?.connected ? (meta.selectedAdAccount?.name || meta.metaUserName || 'مربوط') : 'سجّل دخول Meta واختار حسابك الإعلاني', page: 'meta-settings.html', connectUrl: '/api/meta/connect' },
    tiktok: { key: 'tiktok', title: 'TikTok Ads', state: tiktok?.mode === 'REAL' ? 'CONNECTED' : 'NOT_CONNECTED', detail: tiktok?.mode === 'REAL' ? 'مربوط' : 'اختياري — اربطه لو بتعلن على تيك توك', optional: true },
    wallets: { key: 'wallets', title: 'المحافظ والرصيد', state: meta?.connected ? 'CONNECTED' : 'NA', detail: meta?.connected ? 'متابعة رصيد الحساب الإعلاني شغالة تلقائي من Meta' : 'بتشتغل تلقائي أول ما تربط Meta' },
  };
}

router.get('/overview', asyncRoute(async (req, res) => {
  const ws = req.workspace || null;
  const [connections, users, pending, products, orders] = await Promise.all([
    connectionsStatus(),
    safe(() => prisma.user.count(), 0), safe(() => prisma.user.count({ where: { status: 'PENDING' } }), 0),
    safe(() => prisma.product.count(), 0), safe(() => prisma.easyOrdersOrder.count(), 0),
  ]);
  const limits = ws?.limits || {};
  const steps = [
    { key: 'company', title: 'بيانات الشركة', done: true, detail: ws?.name || '—' },
    { key: 'easyorders', title: 'ربط المتجر (Easy Orders)', done: connections.easyorders.state === 'CONNECTED', detail: connections.easyorders.detail },
    { key: 'meta', title: 'ربط Meta Ads', done: connections.meta.state === 'CONNECTED', detail: connections.meta.detail },
    { key: 'tiktok', title: 'ربط TikTok Ads (اختياري)', done: connections.tiktok.state === 'CONNECTED', optional: true, detail: connections.tiktok.detail },
    { key: 'team', title: 'الموظفين والصلاحيات', done: users > 1, optional: true, detail: users > 1 ? `${users} مستخدم` : 'اختياري — ادعُ فريقك بكود الانضمام' },
    { key: 'products', title: 'المنتجات والأوردرات', done: products > 0 || orders > 0, detail: products > 0 || orders > 0 ? `${products} منتج · ${orders} أوردر` : 'هتظهر هنا أول ما المتجر يتربط وتوصل أوردرات' },
  ];
  const required = steps.filter((s) => !s.optional);
  res.json({
    workspace: ws && { id: ws.id, name: ws.name, plan: ws.plan, isOwnerWorkspace: ws.isOwner, limits },
    multiTenant: multiTenantEnabled(),
    steps, ready: required.every((s) => s.done), connections,
    team: { users, pending, limit: limits.maxUsers ?? null },
    counts: { products, orders },
    isOwner: !!req.user.is_owner,
  });
}));

router.get('/connections', adminOnly, asyncRoute(async (req, res) => { res.json({ connections: await connectionsStatus() }); }));

/** Live test of one service. Never echoes a credential. */
router.post('/connections/:service/test', adminOnly, asyncRoute(async (req, res) => {
  const svc = String(req.params.service);
  if (svc === 'easyorders') {
    const stores = await listDbStores();
    if (!stores.length) return res.json({ ok: false, message: 'مفيش متجر مربوط لسه.' });
    const results = [];
    for (const s of stores) { const t = await testApiKey(getStoreApiKey(s.id)); results.push({ id: s.id, name: s.name, ok: t.ok, message: t.message }); }
    return res.json({ ok: results.every((r) => r.ok), results, message: results.every((r) => r.ok) ? 'كل المتاجر شغّالة.' : 'في متجر مفتاحه مش شغّال.' });
  }
  if (svc === 'meta') {
    const st = await safe(() => metaAuth.getStatus(), null);
    if (!st?.connected) return res.json({ ok: false, message: 'Meta مش مربوط.' });
    try { await metaAuth.getDecryptedToken(); return res.json({ ok: true, message: st.selectedAdAccount?.name ? `مربوط — الحساب: ${st.selectedAdAccount.name}` : 'مربوط — اختار حسابك الإعلاني.' }); }
    catch (e) { return res.json({ ok: false, message: e.message || 'التوكن مش صالح — أعد الربط.' }); }
  }
  if (svc === 'tiktok') {
    const st = await safe(() => tiktokKeys.getStatus(), null);
    return res.json({ ok: st?.mode === 'REAL', message: st?.mode === 'REAL' ? 'TikTok مربوط.' : 'TikTok مش مربوط.' });
  }
  return res.status(404).json({ error: 'NOT_FOUND', message: 'خدمة غير معروفة.' });
}));

/** Disconnect one service (re-connecting is the normal connect flow again). */
router.post('/connections/:service/disconnect', adminOnly, asyncRoute(async (req, res) => {
  const svc = String(req.params.service);
  if (svc === 'easyorders') { for (const s of await listDbStores()) await removeDbStore(s.id); }
  else if (svc === 'meta') await metaAuth.disconnect();
  else if (svc === 'tiktok') await tiktokKeys.clearCredentials();
  else return res.status(404).json({ error: 'NOT_FOUND', message: 'خدمة غير معروفة.' });
  if (req.workspace) await recordEvent(req.workspace.id, 'service.disconnected', `تم فصل ${svc}`, {});
  res.json({ ok: true });
}));

router.put('/company', ownerOnly, asyncRoute(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (name.length < 2 || name.length > 80) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'اسم الشركة 2–80 حرف.' });
  if (!req.workspace) return res.status(400).json({ error: 'NOT_MULTI_TENANT', message: 'غير متاح.' });
  await updateWorkspace(req.workspace.id, { name });
  res.json({ ok: true, name });
}));

// ---- the team join code + this workspace's own webhook address (secrets of THIS workspace, shown to its owner only) ----
router.get('/team-invite', ownerOnly, asyncRoute(async (req, res) => {
  if (!req.workspace) return res.status(400).json({ error: 'NOT_MULTI_TENANT', message: 'غير متاح.' });
  const sec = await getWorkspaceSecrets(req.workspace.id);
  res.json({ joinCode: sec.joinCode, joinUrl: `${baseUrl(req)}/register.html?join=${sec.joinCode}`, note: 'ابعت الرابط لموظفك — هيعمل حسابه وهيستنى موافقتك في «المستخدمين» وتحدد صلاحياته.' });
}));
router.post('/team-invite/rotate', ownerOnly, asyncRoute(async (req, res) => {
  if (!req.workspace) return res.status(400).json({ error: 'NOT_MULTI_TENANT', message: 'غير متاح.' });
  const joinCode = await rotateJoinCode(req.workspace.id); await recordEvent(req.workspace.id, 'invite.rotated', 'تم تغيير كود الانضمام');
  res.json({ joinCode, joinUrl: `${baseUrl(req)}/register.html?join=${joinCode}` });
}));
router.get('/webhooks', ownerOnly, asyncRoute(async (req, res) => {
  if (!req.workspace) return res.status(400).json({ error: 'NOT_MULTI_TENANT', message: 'غير متاح.' });
  const sec = await getWorkspaceSecrets(req.workspace.id);
  const stores = listStores().map((s) => ({ id: s.id, name: s.name, url: `${baseUrl(req)}/api/webhooks/w/${sec.webhookToken}/easyorders/${s.id}` }));
  res.json({ stores, note: 'الرابط ده خاص بشركتك — الصقه في إعدادات Webhooks في Easy Orders للمتجر المقابل.' });
}));
router.post('/webhooks/rotate', ownerOnly, asyncRoute(async (req, res) => {
  if (!req.workspace) return res.status(400).json({ error: 'NOT_MULTI_TENANT', message: 'غير متاح.' });
  await rotateWebhookToken(req.workspace.id); await recordEvent(req.workspace.id, 'webhook.rotated', 'تم تغيير رابط الـ Webhook', { level: 'warn' });
  res.json({ ok: true, message: 'اتغيّر — حدّث الرابط الجديد في Easy Orders.' });
}));

/** This workspace's own AI usage + limits (never another workspace's). */
router.get('/ai', asyncRoute(async (req, res) => {
  const budget = await safe(() => checkBudget(), null);
  const usage = req.workspace ? await safe(() => aiUsageFor(req.workspace.id), null) : null;
  res.json({ enabled: req.workspace?.ai?.enabled !== false, limits: req.workspace ? { dailyUsd: req.workspace.ai?.dailyUsd, monthlyUsd: req.workspace.ai?.monthlyUsd } : null, budget, usage });
}));

router.get('/events', ownerOnly, asyncRoute(async (req, res) => {
  if (!req.workspace) return res.json({ events: [] });
  res.json({ events: await listEvents({ workspaceId: req.workspace.id, limit: 50 }) });
}));

export default router;
