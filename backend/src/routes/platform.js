// «لوحة مالك المنصة» (Super Admin) — customers, plans, limits, AI switches and usage, service connection status, event log.
// ONLY the founding owner of the platform owner's workspace (requirePlatformAdmin). It shows COUNTS and STATES — never a customer's keys, tokens, webhook
// tokens, join codes, order/customer data or full e-mail address.
import { signupMode } from '../tenancy/signup.js';
import { healthSnapshot } from '../tenancy/monitoring.js';
import { mailStatus } from '../services/mailer.js';
import { Router } from 'express';
import { requireAuth, requirePlatformAdmin } from '../middleware/auth.js';
import { asyncRoute } from '../middleware/errorHandler.js';
import { prisma } from '../prisma.js';
import { runInWorkspace } from '../tenancy/context.js';
import { FEATURE_KEYS, featureOn } from '../tenancy/platform.js';
import { schedulerStats } from '../tenancy/scheduling.js';
import { inviteCreate, inviteList, inviteRevoke, tenantLocks, errorSummary, listWorkspaces, updateWorkspace, getWorkspace, aiUsageAll, listEvents, recordEvent, PLANS, ensurePlatformSchema } from '../tenancy/platform.js';
import { destroyWorkspace } from '../tenancy/workspaces.js';
import { listDbStores } from '../services/easyOrdersDbStores.js';
import * as metaAuth from '../services/metaAuth.js';
import { isAiConfigured } from '../services/aiGateway/index.js';

const router = Router();
router.use(requireAuth, requirePlatformAdmin);

const maskEmail = (e) => { const [u = '', d = ''] = String(e || '').split('@'); return `${u.slice(0, 2)}***@${d.slice(0, 1)}***${d.includes('.') ? d.slice(d.lastIndexOf('.')) : ''}`; };
const safe = async (fn, fallback) => { try { return await fn(); } catch { return fallback; } };

/** Counts + states of one workspace, read INSIDE that workspace's own schema. No business data leaves. */
async function workspaceFacts(ctx) {
  return runInWorkspace(ctx, async () => {
    const [users, pending, products, orders, stores, meta, owner] = await Promise.all([
      safe(() => prisma.user.count(), null), safe(() => prisma.user.count({ where: { status: 'PENDING' } }), null),
      safe(() => prisma.product.count(), null), safe(() => prisma.easyOrdersOrder.count(), null),
      safe(() => listDbStores(), []), safe(() => metaAuth.getStatus(), null),
      safe(() => prisma.user.findFirst({ where: { is_owner: true }, select: { name: true, email: true } }), null),
    ]);
    return { users, pendingUsers: pending, products, orders, services: { easyorders: (stores || []).filter((s) => s.hasApiKey).length, metaConnected: !!meta?.connected }, owner: owner ? { name: owner.name, email: maskEmail(owner.email) } : null };
  });
}
async function inChunks(items, n, fn) { const out = []; for (let i = 0; i < items.length; i += n) out.push(...(await Promise.all(items.slice(i, i + n).map(fn)))); return out; }

router.get('/plans', asyncRoute(async (req, res) => { res.json({ plans: Object.entries(PLANS).map(([code, p]) => ({ code, ...p })) }); }));

router.get('/workspaces', asyncRoute(async (req, res) => {
  const [list, usage] = await Promise.all([listWorkspaces(), aiUsageAll()]);
  const byWs = new Map(usage.map((u) => [u.workspace_id, u]));
  const rows = await inChunks(list, 4, async (w) => {
    const facts = w.status === 'PROVISIONING' ? {} : await workspaceFacts(w).catch(() => ({}));
    const u = byWs.get(w.id);
    return {
      id: w.id, name: w.name, plan: w.plan, status: w.status, isOwnerWorkspace: w.isOwner, createdAt: w.createdAt, notes: w.notes,
      limits: w.limits, overrides: w.overrides,
      features: Object.fromEntries(FEATURE_KEYS.map((k) => [k, featureOn(w, k)])), featureLocks: w.isOwner ? {} : tenantLocks(),
      ai: { enabled: w.ai.enabled, dailyUsd: w.ai.dailyUsd, monthlyUsd: w.ai.monthlyUsd, monthCostUsd: u?.cost_usd || 0, todayCostUsd: u?.today_usd || 0, monthCalls: u?.calls || 0, monthInputTokens: u?.input_tokens || 0, monthOutputTokens: u?.output_tokens || 0 },
      ...facts,
    };
  });
  res.json({ workspaces: rows });
}));

router.get('/overview', asyncRoute(async (req, res) => {
  const [list, usage, events] = await Promise.all([listWorkspaces(), aiUsageAll(), listEvents({ limit: 15 })]);
  const customers = list.filter((w) => !w.isOwner);
  res.json({
    totals: { workspaces: customers.length, active: customers.filter((w) => w.status === 'ACTIVE').length, suspended: customers.filter((w) => w.status === 'SUSPENDED').length, aiMonthCostUsd: Math.round(usage.reduce((a, u) => a + (u.cost_usd || 0), 0) * 100) / 100, aiMonthCalls: usage.reduce((a, u) => a + (u.calls || 0), 0) },
    central: { openaiConfigured: !!(await safe(() => isAiConfigured(), false)) }, // a yes/no — the key itself never leaves the server
    events,
  });
}));

/** Change plan / status / AI switch / limits / name / notes of ONE workspace. */
router.patch('/workspaces/:id', asyncRoute(async (req, res) => {
  const id = Number(req.params.id); if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'رقم غير صحيح.' });
  const before = await getWorkspace(id); if (!before) return res.status(404).json({ error: 'NOT_FOUND', message: 'المساحة مش موجودة.' });
  const b = req.body || {}; const patch = {};
  for (const k of ['name', 'plan', 'status', 'ai_enabled', 'ai_daily_usd', 'ai_monthly_usd', 'max_users', 'max_ad_accounts', 'max_stores', 'notes', 'features']) if (k in b) patch[k] = b[k];
  if (before.isOwner && ('status' in patch || 'plan' in patch)) return res.status(403).json({ error: 'FORBIDDEN', message: 'مساحة مالك المنصة مينفعش توقفها أو تغيّر باقتها.' });
  try { await updateWorkspace(id, patch); } catch (e) { return res.status(e.status || 500).json({ error: 'BAD_REQUEST', message: e.message }); }
  await recordEvent(id, 'admin.updated', `تعديل من لوحة المنصة: ${Object.keys(patch).join('، ')}`, { meta: { by: req.user.id, fields: Object.keys(patch) } });
  res.json({ ok: true });
}));

router.delete('/workspaces/:id', asyncRoute(async (req, res) => {
  const id = Number(req.params.id); const w = await getWorkspace(id); if (!w) return res.status(404).json({ error: 'NOT_FOUND', message: 'المساحة مش موجودة.' });
  if (String(req.body?.confirm || '') !== `DELETE ${w.name}`) return res.status(400).json({ error: 'CONFIRM_REQUIRED', message: `للتأكيد ابعت confirm = "DELETE ${w.name}" — الحذف نهائي ومفيش رجوع.` });
  try { await destroyWorkspace(id); } catch (e) { return res.status(e.status || 500).json({ error: e.error || 'ERROR', message: e.message }); }
  res.json({ ok: true });
}));

/** Background-scheduler activity per job name (when its last customer pass ran, how many workspaces, errors) — no workspace data. */
router.get('/schedulers', asyncRoute(async (req, res) => { res.json({ schedulers: [...schedulerStats.entries()].map(([name, v]) => ({ name, ...v })) }); }));

/** Mail setup health (provider, sender domain verified in Resend?) — yes/no + problems, never the API key. */
router.get('/mail-status', asyncRoute(async (req, res) => { res.json(await mailStatus()); }));

/** One-screen health: database, scheduler leader, jobs, pending sign-ups, errors in 24 h. */
router.get('/health', asyncRoute(async (req, res) => { res.json(await healthSnapshot()); }));
router.get('/errors', asyncRoute(async (req, res) => { res.json(await errorSummary(Number(req.query.hours) || 24)); }));

/** Invitations (closed trial). The code is returned ONCE, at creation; the list never shows codes. */
router.post('/invites', asyncRoute(async (req, res) => {
  try { const b = req.body || {}; const inv = await inviteCreate({ email: b.email || null, plan: b.plan || 'FREE', note: b.note || null, ttlDays: b.ttlDays });
    await recordEvent(null, 'invite.created', `دعوة جديدة (${b.plan || 'FREE'})${b.email ? ' مربوطة بإيميل' : ''}`, { meta: { by: req.user.id } });
    const base = String(process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    res.status(201).json({ id: inv.id, code: inv.code, link: `${base}/register.html?invite=${inv.code}`, expiresAt: inv.expiresAt, note: 'احفظ الرابط دلوقتي — مش هيتعرض تاني.' });
  } catch (e) { res.status(e.status || 500).json({ error: 'BAD_REQUEST', message: e.message }); }
}));
router.get('/invites', asyncRoute(async (req, res) => { res.json({ signupMode: signupMode(), invites: await inviteList() }); }));
router.delete('/invites/:id', asyncRoute(async (req, res) => { const ok = await inviteRevoke(req.params.id); if (ok) await recordEvent(null, 'invite.revoked', `اتلغت دعوة #${req.params.id}`, { level: 'warn' }); res.status(ok ? 200 : 404).json({ ok }); }));

router.get('/events', asyncRoute(async (req, res) => { await ensurePlatformSchema(); res.json({ events: await listEvents({ workspaceId: req.query.workspace ? Number(req.query.workspace) : null, limit: Number(req.query.limit) || 100 }) }); }));

export default router;
