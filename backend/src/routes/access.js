// «صلاحيات التابات» — mounted at /api/access. Owner only: reads every account's tab access and changes it. The owner's own account is never changeable.
import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { asyncRoute } from '../middleware/errorHandler.js';
import { prisma } from '../prisma.js';
import { logger } from '../logger.js';
import { TAB_GROUPS, sanitizeAccess } from '../services/access/access.js';

const ROLES = ['ADMIN', 'MANAGER', 'EMPLOYEE'];
const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const row = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, status: u.status, is_owner: u.is_owner, access: sanitizeAccess(parse(u.permissions).access) });

const router = Router();
router.use(requireAuth, (req, res, next) => (req.user?.is_owner ? next() : res.status(403).json({ error: 'FORBIDDEN', message: 'الإجراء ده متاح للـ Owner بس.' })));

router.get('/', asyncRoute(async (req, res) => {
  const users = await prisma.user.findMany({ orderBy: { id: 'asc' } });
  res.json({ groups: TAB_GROUPS, users: users.map(row) });
}));

// body: { changes: [{ userId, access?: { tabs }, role? }] } — all the changes are checked first, so a bad one changes nothing.
router.put('/', asyncRoute(async (req, res) => {
  const changes = Array.isArray(req.body?.changes) ? req.body.changes : null;
  if (!changes || !changes.length || changes.length > 200) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'مفيش تغييرات للحفظ.' });
  const planned = [];
  for (const c of changes) {
    const target = await prisma.user.findUnique({ where: { id: Number(c?.userId) || 0 } });
    if (!target) return res.status(404).json({ error: 'NOT_FOUND', message: 'المستخدم مش موجود.' });
    if (target.is_owner || target.id === req.user.id) return res.status(403).json({ error: 'FORBIDDEN', message: 'حساب الـ Owner ليه كل الصلاحيات ومينفعش يتقيّد.' });
    if (c.role !== undefined && !ROLES.includes(c.role)) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'دور غير معروف.' });
    const data = {};
    if (c.role !== undefined) data.role = c.role;
    if (c.access !== undefined) data.permissions = JSON.stringify({ ...parse(target.permissions), access: sanitizeAccess(c.access) }); // other grants are kept
    planned.push({ id: target.id, data });
  }
  const updated = [];
  for (const p of planned) updated.push(await prisma.user.update({ where: { id: p.id }, data: p.data }));
  logger.info('[access] tab permissions changed', { by: req.user.id, users: planned.map((p) => p.id) });
  res.json({ users: updated.map(row) });
}));

export default router;
