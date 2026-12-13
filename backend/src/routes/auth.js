// Auth routes. Password hashing via bcrypt, session via a JWT in an
// httpOnly SameSite cookie (never readable by frontend JS — safer against
// XSS than storing the token in localStorage).
//
// Registration is PUBLIC — anyone can create an account — but a new account
// starts with status: PENDING and gets NO session cookie and NO access
// until the Owner/an Admin approves it via /api/users/:id/approve. role and
// status are always hard-coded server-side here (EMPLOYEE / PENDING),
// regardless of what the request body contains — a self-registering caller
// must never be able to grant themselves a role, a status, or permissions.
import { requestSignup, verifySignup, resendVerification, emailVerificationRequired, signupMode } from '../tenancy/signup.js';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { prisma } from '../prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncRoute } from '../middleware/errorHandler.js';
import { multiTenantEnabled, runInWorkspace, OWNER_WORKSPACE_ID } from '../tenancy/context.js';
import { getWorkspace, getWorkspaceByJoinCode, findWorkspaceIdByEmail } from '../tenancy/platform.js';
import { signupWorkspace, joinWorkspace } from '../tenancy/workspaces.js';

const router = Router();
const publicBase = (req) => String(process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
export const signupLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: Number(process.env.SIGNUP_BURST_LIMIT) || 30, standardHeaders: true, legacyHeaders: false, handler: (req, res) => res.status(429).json({ error: 'SIGNUP_RATE_LIMITED', message: 'محاولات كتير — استنى شوية وجرّب تاني.' }) }); // per-IP burst limit in front of the DB-backed per-IP / per-e-mail / global limits
const JWT_SECRET = process.env.JWT_SECRET;
const IS_PROD = process.env.NODE_ENV === 'production';

// Brute-force protection: 20 FAILED attempts per 15 minutes per client. A successful login does not use up the allowance. When it IS reached the answer is JSON (it used to be plain text, which the login page read as «the server is down»).
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: Number(process.env.AUTH_FAILED_LIMIT) || 20, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true,
  handler: (req, res) => { const secs = Math.max(1, Math.ceil(((req.rateLimit?.resetTime ? new Date(req.rateLimit.resetTime).getTime() : Date.now() + 15 * 60 * 1000) - Date.now()) / 1000)); res.status(429).json({ error: 'TOO_MANY_ATTEMPTS', message: `محاولات دخول كتير — استنى ${Math.ceil(secs / 60)} دقيقة وجرّب تاني. (السيرفر شغال)`, retryAfterSeconds: secs }); },
});

const registerSchema = z
  .object({
    name: z.string().trim().min(1, 'الاسم مطلوب.'),
    email: z.string().trim().email('صيغة البريد الإلكتروني غير صحيحة.'),
    password: z
      .string()
      .min(8, 'كلمة المرور لازم تكون 8 أحرف على الأقل.')
      .regex(/[a-zA-Z]/, 'كلمة المرور لازم تحتوي على حرف واحد على الأقل.')
      .regex(/[0-9]/, 'كلمة المرور لازم تحتوي على رقم واحد على الأقل.'),
    confirmPassword: z.string(),
    date_of_birth: z
      .string()
      .refine((v) => !Number.isNaN(new Date(v).getTime()), 'تاريخ الميلاد غير صحيح.')
      .refine((v) => new Date(v).getTime() <= Date.now(), 'تاريخ الميلاد مينفعش يكون في المستقبل.'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'كلمة المرور وتأكيدها مش متطابقين.',
    path: ['confirmPassword'],
  });

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

function setSessionCookie(res, user, ws = null) {
  const token = jwt.sign({ id: user.id, email: user.email, name: user.name, role: user.role, ...(ws ? { ws: ws.id } : {}) }, JWT_SECRET, { expiresIn: '7d' });
  res.cookie('token', token, {
    httpOnly: true,
    secure: IS_PROD,
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

function publicUser(u) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    status: u.status,
    is_owner: u.is_owner,
    permissions: JSON.parse(u.permissions || '{}'),
  };
}

/** The workspace summary the browser needs (never join codes / webhook tokens / platform internals). */
function workspaceView(ws, user) {
  if (!ws) return undefined;
  return { id: ws.id, name: ws.name, plan: ws.plan, isOwnerWorkspace: ws.isOwner, limits: ws.limits, aiEnabled: ws.ai?.enabled !== false, platformAdmin: !!(ws.isOwner && user?.is_owner) };
}

const STATUS_MESSAGES = {
  PENDING: 'تم إنشاء حسابك بنجاح وهو الآن في انتظار موافقة إدارة النظام.',
  REJECTED: 'تم رفض طلب انضمامك. تواصل مع إدارة النظام لمزيد من التفاصيل.',
  DISABLED: 'حسابك معطّل حاليًا. تواصل مع إدارة النظام.',
};

// Public — the login page needs to know whether to show first-time setup
// before anyone can log in. Never exposes anything about specific accounts.
router.get(
  '/bootstrap-status',
  asyncRoute(async (req, res) => {
    const count = await prisma.user.count();
    // `needsSetup` = a brand-new, EMPTY installation: the first account created becomes its owner (see /register below).
    res.json({ multiTenant: multiTenantEnabled(), signupMode: multiTenantEnabled() ? signupMode() : null, hasUsers: count > 0, needsSetup: count === 0, setupCodeRequired: count === 0 && (multiTenantEnabled() || !!String(process.env.SETUP_CODE || '').trim()) });
  })
);

// Public self-registration. Always PENDING/EMPLOYEE/no-permissions — never
// trusts role/status/permissions from the request body. No session cookie
// is issued here; the account has zero access until an Admin approves it.
router.post(
  '/register',
  signupLimiter,
  authLimiter,
  asyncRoute(async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return res.status(400).json({ error: 'VALIDATION_ERROR', message: first.message, details: parsed.error.issues });
    }
    const { name, email, password, date_of_birth } = parsed.data;

    // MULTI-TENANT: every sign-up is a NEW COMPANY (own empty workspace, the person becomes its owner) — or an employee joining a workspace with its join code.
    if (multiTenantEnabled() && (await prisma.user.count()) > 0) {
      try {
        const passwordHash = await bcrypt.hash(password, 12);
        // PROTECTED SIGN-UP: nothing is created until the e-mail is verified (see tenancy/signup.js). The answer is the same whether or not the address is already registered.
        if (emailVerificationRequired()) {
          const joinCode0 = String(req.body?.joinCode || '').trim(); const company0 = String(req.body?.companyName || '').trim();
          if (!joinCode0 && (company0.length < 2 || company0.length > 80)) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'اكتب اسم الشركة (حرفين على الأقل).' });
          const r0 = await requestSignup({ kind: joinCode0 ? 'JOIN' : 'COMPANY', name, email, passwordHash, dob: date_of_birth, company: company0, joinCode: joinCode0 || null, inviteCode: String(req.body?.inviteCode || '').trim() || null, ip: req.ip, honeypot: req.body?.website, turnstileToken: req.body?.turnstileToken, baseUrl: publicBase(req) });
          return res.status(202).json({ status: 'VERIFY_EMAIL', verify: true, message: r0.message });
        }
        const joinCode = String(req.body?.joinCode || '').trim();
        if (joinCode) {
          const ctx = await getWorkspaceByJoinCode(joinCode);
          if (!ctx || ctx.status !== 'ACTIVE') return res.status(404).json({ error: 'JOIN_CODE_INVALID', message: 'كود الانضمام غلط أو منتهي — اطلب كود جديد من صاحب الشركة.' });
          await joinWorkspace({ ctx, name, email, passwordHash, dateOfBirth: date_of_birth });
          return res.status(201).json({ status: 'PENDING', message: 'طلب انضمامك اتبعت لصاحب الشركة — هيتفعّل أول ما يوافق عليه.' });
        }
        const companyName = String(req.body?.companyName || '').trim();
        if (companyName.length < 2 || companyName.length > 80) return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'اكتب اسم الشركة (حرفين على الأقل).' });
        const { workspace, user } = await signupWorkspace({ companyName, name, email, passwordHash, dateOfBirth: date_of_birth });
        setSessionCookie(res, user, workspace);
        return res.status(201).json({ status: 'ACTIVE', owner: true, workspace: workspaceView(workspace, user), redirect: 'connect.html', message: 'تم إنشاء مساحة العمل بتاعتك — خلّينا نجهّزها.' });
      } catch (e) {
        if (e.status) return res.status(e.status).json({ error: e.error || 'BAD_REQUEST', message: e.message });
        throw e;
      }
    }

    // FIRST-RUN SETUP (a brand-new installation with ZERO users, e.g. a friend's own copy of the system): the first account created becomes the
    // OWNER (ADMIN, ACTIVE, is_owner) and is signed in straight away. It can NEVER happen on a system that already has a user — then the normal
    // PENDING flow below applies. If SETUP_CODE is set on the server, the first signup must present it (so nobody who finds a fresh URL first can take it).
    if ((await prisma.user.count()) === 0) {
      const code = String(process.env.SETUP_CODE || '').trim();
      if (multiTenantEnabled() && !code) return res.status(503).json({ error: 'SETUP_CODE_NOT_CONFIGURED', message: 'السيرفر محتاج SETUP_CODE متظبط قبل إنشاء حساب مالك المنصة.' });
      if (code && String(req.body?.setupCode || '').trim() !== code) {
        return res.status(403).json({ error: 'SETUP_CODE_REQUIRED', message: 'كود الإعداد غلط أو ناقص — اطلبه من اللي جهّز لك النسخة.' });
      }
      const owner = await prisma.user.create({
        data: { email, name, date_of_birth, role: 'ADMIN', status: 'ACTIVE', is_owner: true, permissions: '{}', password_hash: await bcrypt.hash(password, 12) },
      });
      // two simultaneous first signups: only the lowest id may stay the owner
      const first = await prisma.user.findFirst({ orderBy: { id: 'asc' } });
      if (first && first.id !== owner.id) {
        await prisma.user.update({ where: { id: owner.id }, data: { role: 'EMPLOYEE', status: 'PENDING', is_owner: false, permissions: '{}' } });
        return res.status(201).json({ status: 'PENDING', message: STATUS_MESSAGES.PENDING });
      }
      if (multiTenantEnabled()) { const { mapEmail } = await import('../tenancy/platform.js'); await mapEmail(owner.email, OWNER_WORKSPACE_ID).catch(() => {}); } // the platform owner logs in through the same e-mail map
      setSessionCookie(res, owner);
      return res.status(201).json({ status: 'ACTIVE', owner: true, message: 'تم إنشاء حساب المالك — هتتحوّل للنظام دلوقتي.' });
    }

    const created = await prisma.user.create({
      data: {
        email,
        name,
        date_of_birth,
        role: 'EMPLOYEE',
        status: 'PENDING',
        permissions: '{}',
        password_hash: await bcrypt.hash(password, 12),
      },
    });

    res.status(201).json({ status: created.status, message: STATUS_MESSAGES.PENDING });
  })
);

router.post(
  '/login',
  authLimiter,
  asyncRoute(async (req, res) => {
    const body = loginSchema.parse(req.body);
    // MULTI-TENANT: the e-mail decides which workspace to look in (server-side map) — the browser never names one.
    let ws = null;
    if (multiTenantEnabled()) {
      const wsId = (await findWorkspaceIdByEmail(body.email)) ?? OWNER_WORKSPACE_ID;
      ws = await getWorkspace(wsId);
      if (!ws) return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'الإيميل أو الباسورد غلط.' });
    }
    const user = await (ws ? runInWorkspace(ws, () => prisma.user.findUnique({ where: { email: body.email } })) : prisma.user.findUnique({ where: { email: body.email } }));
    if (!user) {
      return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'الإيميل أو الباسورد غلط.' });
    }
    const ok = await bcrypt.compare(body.password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'الإيميل أو الباسورد غلط.' });

    if (user.status !== 'ACTIVE') {
      return res.status(403).json({ error: `ACCOUNT_${user.status}`, message: STATUS_MESSAGES[user.status] || 'الحساب مش متاح حاليًا.' });
    }

    if (ws && ws.status !== 'ACTIVE') return res.status(403).json({ error: 'WORKSPACE_SUSPENDED', message: 'مساحة العمل دي موقوفة — تواصل مع إدارة المنصة.' });
    setSessionCookie(res, user, ws);
    res.json({ ...publicUser(user), workspace: workspaceView(ws, user) });
  })
);

// One-time e-mail verification link (GET from the mail, POST for API clients). Creates the workspace / join request, then signs the new owner in.
async function finishVerification(req, res, token) {
  try {
    const r = await verifySignup(token);
    if (r.kind === 'COMPANY') { setSessionCookie(res, r.user, r.workspace); return { redirect: '/connect.html', status: 'ACTIVE', owner: true, workspace: workspaceView(r.workspace, r.user) }; }
    return { redirect: '/login.html?joined=1', status: 'PENDING', message: 'اتأكد الإيميل — طلب انضمامك اتبعت لصاحب الشركة وهيتفعّل أول ما يوافق عليه.' };
  } catch (e) { if (e.status) { const err = new Error(e.message); err.status = e.status; err.error = e.error; throw err; } throw e; }
}
router.get('/verify-email', signupLimiter, asyncRoute(async (req, res) => {
  try { const out = await finishVerification(req, res, req.query.token); return res.redirect(302, out.redirect); }
  catch (e) { return res.status(e.status || 400).type('html').send('<!doctype html><meta charset="utf-8"><body dir="rtl" style="font-family:sans-serif;padding:40px;text-align:center"><h3>' + String(e.message).replace(/[<>&]/g, '') + '</h3><p><a href="/register.html">رجوع للتسجيل</a> · <a href="/login.html">تسجيل الدخول</a></p></body>'); }
}));
router.post('/verify-email', signupLimiter, asyncRoute(async (req, res) => {
  try { res.json(await finishVerification(req, res, req.body?.token)); } catch (e) { res.status(e.status || 400).json({ error: e.error || 'BAD_REQUEST', message: e.message }); }
}));
router.post('/resend-verification', signupLimiter, asyncRoute(async (req, res) => {
  try { res.status(202).json(await resendVerification({ email: req.body?.email, ip: req.ip, baseUrl: publicBase(req) })); } catch (e) { res.status(e.status || 400).json({ error: e.error || 'BAD_REQUEST', message: e.message }); }
}));

router.post('/logout', (req, res) => {
  res.clearCookie('token');
  res.json({ ok: true });
});

router.get(
  '/me',
  requireAuth,
  asyncRoute(async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!user) return res.status(401).json({ error: 'AUTH_REQUIRED' });
    res.json({ ...publicUser(user), workspace: workspaceView(req.workspace || null, user) });
  })
);

export default router;
