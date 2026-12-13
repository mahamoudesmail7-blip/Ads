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
import { Router } from 'express';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { prisma } from '../prisma.js';
import { requireAuth, passwordStamp } from '../middleware/auth.js';
import { sendMail, mailerConfigured } from '../services/mailer.js';
import { logger } from '../logger.js';
import { asyncRoute } from '../middleware/errorHandler.js';

const router = Router();
const JWT_SECRET = process.env.JWT_SECRET;
const IS_PROD = process.env.NODE_ENV === 'production';

// Brute-force protection: 20 FAILED attempts per 15 minutes per client. A successful login does not use up the allowance. When it IS reached the answer is JSON (it used to be plain text, which the login page read as «the server is down»).
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true,
  handler: (req, res) => { const secs = Math.max(1, Math.ceil(((req.rateLimit?.resetTime ? new Date(req.rateLimit.resetTime).getTime() : Date.now() + 15 * 60 * 1000) - Date.now()) / 1000)); res.status(429).json({ error: 'TOO_MANY_ATTEMPTS', message: `محاولات دخول كتير — استنى ${Math.ceil(secs / 60)} دقيقة وجرّب تاني. (السيرفر شغال)`, retryAfterSeconds: secs }); },
});

const newPassword = z
  .string()
  .min(8, 'كلمة المرور لازم تكون 8 أحرف على الأقل.')
  .regex(/[a-zA-Z]/, 'كلمة المرور لازم تحتوي على حرف واحد على الأقل.')
  .regex(/[0-9]/, 'كلمة المرور لازم تحتوي على رقم واحد على الأقل.');

const registerSchema = z
  .object({
    name: z.string().trim().min(1, 'الاسم مطلوب.'),
    email: z.string().trim().email('صيغة البريد الإلكتروني غير صحيحة.'),
    password: newPassword,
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

function setSessionCookie(res, user) {
  const token = jwt.sign({ id: user.id, email: user.email, name: user.name, role: user.role, pv: passwordStamp(user) }, JWT_SECRET, { expiresIn: '7d' });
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
    res.json({ hasUsers: count > 0 });
  })
);

// Public self-registration. Always PENDING/EMPLOYEE/no-permissions — never
// trusts role/status/permissions from the request body. No session cookie
// is issued here; the account has zero access until an Admin approves it.
router.post(
  '/register',
  authLimiter,
  asyncRoute(async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return res.status(400).json({ error: 'VALIDATION_ERROR', message: first.message, details: parsed.error.issues });
    }
    const { name, email, password, date_of_birth } = parsed.data;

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
    const user = await prisma.user.findUnique({ where: { email: body.email } });
    if (!user) {
      return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'الإيميل أو الباسورد غلط.' });
    }
    const ok = await bcrypt.compare(body.password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'الإيميل أو الباسورد غلط.' });

    if (user.status !== 'ACTIVE') {
      return res.status(403).json({ error: `ACCOUNT_${user.status}`, message: STATUS_MESSAGES[user.status] || 'الحساب مش متاح حاليًا.' });
    }

    setSessionCookie(res, user);
    res.json(publicUser(user));
  })
);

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
    res.json(publicUser(user));
  })
);

// ───────────── نسيت كلمة السر / تغيير كلمة السر ─────────────
const CODE_MINUTES = 10; // the e-mailed code, and then the time to type the new password
const RESET_SECRET = `${JWT_SECRET}:password-reset`; // its own secret: a reset ticket can never be used as a session
const RESEND_GAP_MS = 60_000; const CODES_PER_HOUR = 5; const TRIES_PER_CODE = 5; // 6 digits: at most 25 guesses an hour per account
const resetCodes = new Map(); // user id -> { hash, pv, expires, tries } — in memory on purpose: after a restart the user simply asks for a new code
const sentTimes = new Map(); // user id -> times a code was mailed in the last hour
const SENT_MESSAGE = 'لو الإيميل ده مسجل عندنا، هيوصلك كود من 6 أرقام خلال دقيقة. بص في Spam كمان.'; // the same answer whether the account exists or not
const BAD_CODE = 'الكود غلط أو انتهى. لو اتكرر، اطلب كود جديد.';
const resetLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false, handler: (req, res) => res.status(429).json({ error: 'TOO_MANY', message: 'طلبات كتير — استنى ربع ساعة وجرّب تاني.' }) });

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const westernDigits = (s) => String(s ?? '').replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x6f0).replace(/\s+/g, ''); // an Arabic keyboard types ١٢٣
const codeHash = (userId, code) => crypto.createHmac('sha256', RESET_SECRET).update(`${userId}:${code}`).digest();
const emailSchema = z.string().trim().email();
const passwordsSchema = z.object({ password: newPassword, confirmPassword: z.string() }).refine((d) => d.password === d.confirmPassword, { message: 'كلمة المرور وتأكيدها مش متطابقين.', path: ['confirmPassword'] });
const badRequest = (res, message, error = 'VALIDATION_ERROR') => res.status(400).json({ error, message });

async function findActiveByEmail(email) {
  let user = await prisma.user.findUnique({ where: { email } });
  if (!user) user = (await prisma.user.findMany({ where: { email: { equals: email, mode: 'insensitive' } }, take: 5 })).find((u) => u.email.toLowerCase() === email.toLowerCase()) || null;
  return user?.status === 'ACTIVE' ? user : null;
}

async function mailResetCode(email) {
  const user = await findActiveByEmail(email);
  if (!user) return;
  const recent = (sentTimes.get(user.id) || []).filter((t) => Date.now() - t < 60 * 60 * 1000);
  if (recent.length >= CODES_PER_HOUR || Date.now() - (recent.at(-1) || 0) < RESEND_GAP_MS) return;
  sentTimes.set(user.id, [...recent, Date.now()]);
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  resetCodes.set(user.id, { hash: codeHash(user.id, code), pv: passwordStamp(user), expires: Date.now() + CODE_MINUTES * 60 * 1000, tries: 0 }); // a newer code replaces the older one
  await sendMail({
    to: user.email,
    subject: 'كود استرجاع كلمة السر — AI Media Buyer',
    text: `أهلاً ${user.name}،\nالكود بتاعك: ${code}\nاكتبه في صفحة استرجاع كلمة السر. شغال ${CODE_MINUTES} دقايق.\n\nلو إنت ماطلبتش ده، سيب الرسالة ومفيش حاجة هتتغير. وماتديش الكود لحد.`,
    html: `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;line-height:1.8"><p>أهلاً ${esc(user.name)}،</p><p>ده الكود بتاعك. اكتبه في صفحة استرجاع كلمة السر، وهو شغال ${CODE_MINUTES} دقايق.</p><p dir="ltr" style="font-size:34px;font-weight:bold;letter-spacing:8px;background:#f3eefe;color:#5b14d6;border-radius:12px;padding:14px;text-align:center">${code}</p><p style="color:#777;font-size:13px">لو إنت ماطلبتش ده، سيب الرسالة ومفيش حاجة هتتغير. وماتديش الكود لحد.</p></div>`,
  });
}

router.post(
  '/forgot-password',
  resetLimiter,
  asyncRoute(async (req, res) => {
    if (!mailerConfigured()) return res.status(503).json({ error: 'MAIL_NOT_CONFIGURED', message: 'استرجاع كلمة السر بالإيميل لسه مش متفعّل — كلّم مدير النظام.' });
    const email = emailSchema.safeParse(req.body?.email);
    if (!email.success) return badRequest(res, 'صيغة البريد الإلكتروني غير صحيحة.');
    res.json({ ok: true, message: SENT_MESSAGE }); // answered before the lookup, so the timing says nothing either
    mailResetCode(email.data).catch((e) => logger.error('PASSWORD_RESET_MAIL_FAILED', { code: e.code, message: e.message }));
  })
);

// The right code is exchanged once for a short-lived ticket, which the next step spends on the new password.
router.post(
  '/verify-code',
  authLimiter,
  asyncRoute(async (req, res) => {
    const email = emailSchema.safeParse(req.body?.email);
    const code = westernDigits(req.body?.code);
    if (!email.success || !/^\d{6}$/.test(code)) return badRequest(res, 'اكتب الكود المكون من 6 أرقام.');
    const user = await findActiveByEmail(email.data);
    const entry = user && resetCodes.get(user.id);
    if (!entry || entry.expires < Date.now() || entry.pv !== passwordStamp(user) || entry.tries >= TRIES_PER_CODE) return badRequest(res, BAD_CODE, 'RESET_CODE_INVALID');
    entry.tries += 1;
    if (!crypto.timingSafeEqual(entry.hash, codeHash(user.id, code))) return badRequest(res, BAD_CODE, 'RESET_CODE_INVALID');
    resetCodes.delete(user.id);
    res.json({ ok: true, token: jwt.sign({ id: user.id, pv: entry.pv }, RESET_SECRET, { expiresIn: `${CODE_MINUTES}m` }) });
  })
);

router.post(
  '/reset-password',
  authLimiter,
  asyncRoute(async (req, res) => {
    const expired = 'الوقت انتهى — اطلب كود جديد.';
    let ticket; try { ticket = jwt.verify(String(req.body?.token || ''), RESET_SECRET); } catch { return badRequest(res, expired, 'RESET_LINK_INVALID'); }
    const user = await prisma.user.findUnique({ where: { id: ticket.id } });
    if (!user || user.status !== 'ACTIVE' || ticket.pv !== passwordStamp(user)) return badRequest(res, expired, 'RESET_LINK_INVALID');
    const parsed = passwordsSchema.safeParse(req.body);
    if (!parsed.success) return badRequest(res, parsed.error.issues[0].message);
    const hash = await bcrypt.hash(parsed.data.password, 12);
    const done = await prisma.user.updateMany({ where: { id: user.id, password_hash: user.password_hash }, data: { password_hash: hash } }); // two clicks on one ticket: only the first counts
    if (!done.count) return badRequest(res, expired, 'RESET_LINK_INVALID');
    res.clearCookie('token');
    res.json({ ok: true, message: 'اتغيرت كلمة السر ✅ سجل دخول بيها دلوقتي.' });
  })
);

router.post(
  '/change-password',
  requireAuth,
  authLimiter,
  asyncRoute(async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    const current = String(req.body?.current_password || '');
    if (!current || !(await bcrypt.compare(current, user.password_hash))) return badRequest(res, 'كلمة السر الحالية غلط.', 'WRONG_PASSWORD'); // 400, not 401: a typo must not sign the user out
    const parsed = passwordsSchema.safeParse(req.body);
    if (!parsed.success) return badRequest(res, parsed.error.issues[0].message);
    if (parsed.data.password === current) return badRequest(res, 'كلمة السر الجديدة لازم تكون مختلفة عن الحالية.');
    const updated = await prisma.user.update({ where: { id: user.id }, data: { password_hash: await bcrypt.hash(parsed.data.password, 12) } });
    setSessionCookie(res, updated); // this device stays in; every other one is signed out
    res.json({ ok: true, message: 'اتغيرت كلمة السر ✅ وأي جهاز تاني على حسابك خرج.' });
  })
);

export default router;
