// Auth middleware — reads the JWT from the httpOnly `token` cookie (never
// from a header the frontend would have to store itself), verifies it, then
// re-checks the user's CURRENT status in the database (not just what the
// token claims) before attaching req.user. This matters because a JWT is
// stateless: without this DB check, an Admin disabling a user mid-session
// would have no effect until that user's token naturally expired (up to 7
// days) — re-checking status on every request closes that gap.
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { prisma } from '../prisma.js';
import { multiTenantEnabled, runInWorkspace, OWNER_WORKSPACE_ID } from '../tenancy/context.js';
import { getWorkspace } from '../tenancy/platform.js';
import { ensureWorkspaceStoresLoaded } from '../services/easyOrdersDbStores.js';
import { checkRequest } from '../services/access/access.js';

const JWT_SECRET = process.env.JWT_SECRET;

/** A short stamp of the CURRENT password. It travels inside the session (and the reset link), so changing the password ends every other session and spends the link. */
export const passwordStamp = (user) => crypto.createHmac('sha256', String(process.env.JWT_SECRET)).update(String(user.password_hash)).digest('base64url').slice(0, 16);

// A sign-in carries the e-mail; one without the stamp is from before the stamp existed and ends here, once.
const staleSession = (payload, user) => (payload.pv ? payload.pv !== passwordStamp(user) : !!payload.email);

export async function requireAuth(req, res, next) {
  const token = req.cookies?.token;
  if (!token) return res.status(401).json({ error: 'AUTH_REQUIRED', message: 'لازم تسجل دخول أولاً.' });

  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
  } catch (err) {
    const expired = err.name === 'TokenExpiredError';
    return res.status(401).json({ error: expired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN', message: expired ? 'انتهت صلاحية الجلسة، سجل دخول تاني.' : 'جلسة غير صالحة.' });
  }

  // MULTI-TENANT: the workspace comes ONLY from the server-signed token (`ws`; tokens issued before multi-tenancy have none = the owner workspace) — never from a header,
  // query or body. From here on everything this request touches (prisma, caches, stores, AI limits) runs inside that workspace.
  if (multiTenantEnabled()) {
    let ws;
    try { ws = await getWorkspace(payload.ws ?? OWNER_WORKSPACE_ID); } catch (err) { return next(err); }
    if (!ws) return res.status(401).json({ error: 'INVALID_TOKEN', message: 'جلسة غير صالحة — سجل دخول تاني.' });
    if (ws.status !== 'ACTIVE') return res.status(403).json({ error: 'WORKSPACE_SUSPENDED', message: 'مساحة العمل دي موقوفة — تواصل مع إدارة المنصة.' });
    return runInWorkspace(ws, () => loadUser(payload, req, res, next, ws));
  }
  return loadUser(payload, req, res, next, null);
}

// Wrapped explicitly: this is mounted directly (`router.use(requireAuth)`) rather than through asyncRoute() everywhere it's used, and Express 4 does not
// auto-forward a rejected promise from middleware to the error handler.
async function loadUser(payload, req, res, next, ws) {
  try {
    const user = await prisma.user.findUnique({ where: { id: payload.id } });
    if (!user || user.status !== 'ACTIVE') {
      return res.status(401).json({ error: 'ACCOUNT_NOT_ACTIVE', message: 'الحساب مش متاح حاليًا — سجل دخول تاني.' });
    }
    if (ws && user.email.toLowerCase() !== String(payload.email || '').toLowerCase()) {
      return res.status(401).json({ error: 'INVALID_TOKEN', message: 'جلسة غير صالحة — سجل دخول تاني.' }); // a token of another account that happens to share a numeric id
    }
    if (staleSession(payload, user)) return res.status(401).json({ error: 'SESSION_ENDED', message: 'انتهت الجلسة — سجل دخول تاني.' });
    req.user = { id: user.id, email: user.email, name: user.name, role: user.role, is_owner: user.is_owner, permissions: JSON.parse(user.permissions || '{}') };
    // «صلاحيات التابات»: what the owner hid / made view-only for this account (the owner and unedited accounts are never affected)
    const denied = checkRequest(req.user, req.method, String(req.originalUrl || '').split('?')[0]);
    if (denied) return res.status(403).json({ error: denied.code, message: denied.message });
    if (ws) { req.workspace = ws; await ensureWorkspaceStoresLoaded(); }
    next();
  } catch (err) {
    next(err);
  }
}

/** Platform administration (customers, plans, AI switches): ONLY the founding owner of the platform owner's own workspace. */
export function requirePlatformAdmin(req, res, next) {
  if (!multiTenantEnabled()) return res.status(404).json({ error: 'NOT_FOUND', message: 'غير متاح.' });
  if (!req.user?.is_owner || !req.workspace?.isOwner) return res.status(403).json({ error: 'FORBIDDEN', message: 'لوحة إدارة المنصة متاحة لمالك المنصة بس.' });
  next();
}

/** requireRole('ADMIN') or requireRole('ADMIN', 'MANAGER') — any listed role passes. is_owner always passes regardless of role list. */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'AUTH_REQUIRED', message: 'لازم تسجل دخول أولاً.' });
    if (req.user.is_owner || roles.includes(req.user.role)) return next();
    return res.status(403).json({ error: 'FORBIDDEN', message: 'مفيش صلاحية كافية لعمل ده.' });
  };
}
