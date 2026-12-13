// MULTI-TENANT — protected sign-up: nothing is created (no workspace, no schema, no user) until the e-mail address is verified.
//   requestSignup()  validates + rate-limits + stores a PENDING sign-up + e-mails a one-time link
//   verifySignup()   consumes the link: creates the company workspace (or the employee's pending join) and returns what the route needs to sign the person in
//   resendVerification()  a new link (rate-limited)
// Spam protection: honeypot field, optional Cloudflare Turnstile, disposable-domain block-list, per-IP / per-e-mail / global DB-backed rate limits, a cap on pending sign-ups,
// 24-hour single-use links stored only as a hash. The answer never reveals whether an e-mail is already registered.
import crypto from 'node:crypto';
import { logger } from '../logger.js';
import { sendMail, mailerConfigured } from '../services/mailer.js';
import { inviteLookup, inviteClaim, inviteUnclaim, inviteSetWorkspace, findWorkspaceIdByEmail, rateHit, pendingUpsert, pendingByHash, pendingByEmail, pendingRetoken, pendingDelete, pendingCount, pendingPurgeExpired, getWorkspaceByJoinCode, recordEvent } from './platform.js';
import { signupWorkspace, joinWorkspace } from './workspaces.js';

const fail = (status, error, message) => Object.assign(new Error(message), { status, error });
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const DISPOSABLE = new Set(['mailinator.com', 'guerrillamail.com', '10minutemail.com', 'tempmail.com', 'temp-mail.org', 'yopmail.com', 'trashmail.com', 'getnada.com', 'sharklasers.com', 'dispostable.com', 'throwawaymail.com', 'maildrop.cc', 'fakeinbox.com', 'mintemail.com', 'emailondeck.com', 'mohmal.com']);
/** SIGNUP_MODE: `invite` (default — a platform-admin invitation is required to open a workspace) | `open` (anyone, still e-mail-verified and rate-limited). */
export const signupMode = () => (String(process.env.SIGNUP_MODE || 'invite').trim().toLowerCase() === 'open' ? 'open' : 'invite');
export const emailVerificationRequired = () => !/^(0|false|off|no)$/i.test(String(process.env.SIGNUP_EMAIL_VERIFICATION ?? '1').trim());
const blockedDomain = (email) => { const d = String(email).split('@')[1]?.toLowerCase() || ''; const extra = String(process.env.BLOCKED_EMAIL_DOMAINS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean); return DISPOSABLE.has(d) || extra.includes(d); };
const num = (n, d) => { const v = Number(n); return Number.isFinite(v) && v > 0 ? v : d; };
const SIGNUP_MSG = 'لو الإيميل صالح هتوصلك رسالة فيها رابط التفعيل (صالح 24 ساعة). افحص الـSpam كمان.';

async function turnstileOk(token, ip, fetchImpl = fetch) {
  const secret = String(process.env.TURNSTILE_SECRET || '').trim(); if (!secret) return true; // optional: enabled when the platform owner sets the secret
  if (!token) return false;
  try { const r = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ secret, response: String(token), ...(ip ? { remoteip: ip } : {}) }), signal: AbortSignal.timeout(8000) }); return !!(await r.json()).success; } catch { return false; }
}

function verifyLink(baseUrl, token) { return `${baseUrl.replace(/\/+$/, '')}/api/auth/verify-email?token=${token}`; }
async function mailLink({ to, name, token, kind, baseUrl }) {
  const link = verifyLink(baseUrl, token);
  await sendMail({ to, subject: kind === 'JOIN' ? 'تأكيد طلب الانضمام — AI Media Buyer' : 'فعّل حسابك — AI Media Buyer', text: `أهلاً ${name}،\n\nاضغط الرابط ده لتأكيد الإيميل ${kind === 'JOIN' ? 'وإرسال طلب الانضمام' : 'وفتح مساحة العمل بتاعتك'} (صالح 24 ساعة، ويشتغل مرة واحدة):\n${link}\n\nلو ماطلبتش ده تجاهل الرسالة.` });
}

export async function requestSignup({ kind, name, email, passwordHash, dob, company = null, joinCode = null, inviteCode = null, ip = null, honeypot = '', turnstileToken = null, baseUrl, fetchImpl = fetch }) {
  const mail = String(email).trim().toLowerCase();
  if (String(honeypot || '').trim()) return { message: SIGNUP_MSG, bot: true }; // a bot filled the hidden field: answer the same, do nothing
  if (!mailerConfigured()) throw fail(503, 'SIGNUP_CLOSED', 'التسجيل مقفول مؤقتًا — خدمة الإيميل مش متظبطة. تواصل مع إدارة المنصة.');
  if (blockedDomain(mail)) throw fail(400, 'EMAIL_DOMAIN_BLOCKED', 'استخدم إيميل شغل أو شخصي حقيقي — الإيميلات المؤقتة مش مقبولة.');
  if (!(await turnstileOk(turnstileToken, ip, fetchImpl))) throw fail(400, 'CAPTCHA_FAILED', 'فشل التحقق من إنك مش روبوت — جرّب تاني.');
  await pendingPurgeExpired();
  if ((await pendingCount()) >= num(process.env.MAX_PENDING_SIGNUPS, 500)) throw fail(503, 'SIGNUP_BUSY', 'عدد طلبات التسجيل كبير دلوقتي — جرّب بعد شوية.');
  const limits = [[`signup:ip:${ip || 'unknown'}`, num(process.env.SIGNUP_PER_IP_HOUR, 5), 3600], [`signup:mail:${mail}`, num(process.env.SIGNUP_PER_EMAIL_DAY, 3), 86400], ['signup:global', num(process.env.SIGNUP_GLOBAL_PER_MIN, 60), 60]];
  for (const [key, max, win] of limits) if (!(await rateHit(key, max, win)).ok) throw fail(429, 'SIGNUP_RATE_LIMITED', 'محاولات تسجيل كتير — استنى شوية وجرّب تاني.');
  let invite = null;
  if (kind === 'COMPANY' && signupMode() === 'invite') {
    invite = await inviteLookup(inviteCode, mail);
    if (!invite) throw fail(403, 'INVITE_REQUIRED', 'التسجيل حاليًا بدعوة فقط. اطلب رابط دعوة من إدارة المنصة (الرابط صالح مرة واحدة).');
  }
  if (kind === 'JOIN') { const ws = await getWorkspaceByJoinCode(joinCode); if (!ws || ws.status !== 'ACTIVE') throw fail(404, 'JOIN_CODE_INVALID', 'كود الانضمام غلط أو منتهي — اطلب كود جديد من صاحب الشركة.'); }
  if (await findWorkspaceIdByEmail(mail)) { await recordEvent(null, 'signup.duplicate', 'محاولة تسجيل بإيميل مسجّل', { level: 'info' }); return { message: SIGNUP_MSG }; } // same answer as a fresh address
  const token = crypto.randomBytes(32).toString('hex');
  await pendingUpsert({ kind, email: mail, name, company, passwordHash, dob, joinCode, tokenHash: sha(token), ip, inviteHash: invite?.hash || null, planHint: invite?.plan || null });
  try { await mailLink({ to: mail, name, token, kind, baseUrl }); }
  catch (e) { logger.error('SIGNUP_MAIL_FAILED', { code: e.code, message: e.message }); throw fail(503, 'MAIL_FAILED', 'مقدرناش نبعت رسالة التفعيل دلوقتي — جرّب بعد شوية.'); }
  return { message: SIGNUP_MSG };
}

/** Consumes a verification link. Returns { kind:'COMPANY', workspace, user } | { kind:'JOIN' } — or throws. The link is single-use. */
export async function verifySignup(token) {
  const t = String(token || ''); if (!/^[a-f0-9]{64}$/.test(t)) throw fail(400, 'LINK_INVALID', 'الرابط غير صالح.');
  const p = await pendingByHash(sha(t)); if (!p) throw fail(400, 'LINK_EXPIRED', 'الرابط منتهي أو اتستخدم قبل كده — اطلب رابط جديد.');
  if (!(await pendingDelete(p.id))) throw fail(400, 'LINK_EXPIRED', 'الرابط منتهي أو اتستخدم قبل كده — اطلب رابط جديد.'); // single use: the atomic delete is won by exactly ONE request (a double-click / replay cannot create two workspaces)
  if (await findWorkspaceIdByEmail(p.email)) throw fail(409, 'EMAIL_TAKEN', 'الإيميل ده اتفعّل قبل كده — سجّل دخول.');
  if (p.kind === 'JOIN') {
    const ctx = await getWorkspaceByJoinCode(p.join_code); if (!ctx || ctx.status !== 'ACTIVE') throw fail(404, 'JOIN_CODE_INVALID', 'كود الانضمام اتغيّر أو مساحة العمل موقوفة.');
    await joinWorkspace({ ctx, name: p.name, email: p.email, passwordHash: p.password_hash, dateOfBirth: p.dob });
    return { kind: 'JOIN' };
  }
  if (p.invite_hash) { if (!(await inviteClaim(p.invite_hash))) throw fail(403, 'INVITE_REQUIRED', 'الدعوة اتستخدمت أو اتلغت أو انتهت — اطلب دعوة جديدة.'); } // consumed atomically, once
  else if (signupMode() === 'invite') throw fail(403, 'INVITE_REQUIRED', 'التسجيل بدعوة فقط.');
  try {
    const { workspace, user } = await signupWorkspace({ companyName: p.company, name: p.name, email: p.email, passwordHash: p.password_hash, dateOfBirth: p.dob, plan: p.plan_hint || 'FREE' });
    if (p.invite_hash) await inviteSetWorkspace(p.invite_hash, workspace.id).catch(() => {});
    return { kind: 'COMPANY', workspace, user };
  } catch (e) { if (p.invite_hash) await inviteUnclaim(p.invite_hash).catch(() => {}); throw e; } // a failed creation gives the invitation back
}

export async function resendVerification({ email, ip = null, baseUrl }) {
  const mail = String(email || '').trim().toLowerCase(); const generic = { message: SIGNUP_MSG };
  if (!mail || !mailerConfigured()) return generic;
  for (const [key, max, win] of [[`resend:ip:${ip || 'unknown'}`, 10, 3600], [`resend:mail:${mail}`, 3, 86400]]) if (!(await rateHit(key, max, win)).ok) throw fail(429, 'SIGNUP_RATE_LIMITED', 'طلبات كتير — استنى شوية.');
  const p = await pendingByEmail(mail); if (!p) return generic; // nothing pending (or already registered): same answer, nothing sent
  if (Date.now() - new Date(p.last_sent_at).getTime() < 60_000) throw fail(429, 'TOO_SOON', 'استنى دقيقة قبل ما تطلب رسالة جديدة.');
  const token = crypto.randomBytes(32).toString('hex'); await pendingRetoken(mail, sha(token));
  try { await mailLink({ to: mail, name: p.name, token, kind: p.kind, baseUrl }); } catch { throw fail(503, 'MAIL_FAILED', 'مقدرناش نبعت الرسالة دلوقتي — جرّب بعد شوية.'); }
  return generic;
}
