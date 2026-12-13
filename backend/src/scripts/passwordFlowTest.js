// «نسيت كلمة السر» + «تغيير كلمة السر»: the real auth routes and middleware on the local test database; mail goes to the in-memory outbox.
import './_testGuard.js';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../prisma.js';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.MAIL_PROVIDER = 'outbox'; process.env.PUBLIC_BASE_URL = 'https://shop.example.test/';
const { default: authRoutes } = await import('../routes/auth.js');
const MAIL = await import('../services/mailer.js');

let pass = 0; let fail = 0;
const ok = (cond, name, extra = '') => { if (cond) pass++; else { fail++; console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const app = express(); app.set('trust proxy', 1); app.use(cookieParser()); app.use(express.json()); app.use('/api/auth', authRoutes);
const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}/api/auth`;
let ip = 0; // each call comes from its own address unless the test is about the limiter
const call = async (path, { body, cookie, from, method = body ? 'POST' : 'GET', headers = {} } = {}) => {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': from || `10.0.${(++ip) % 200}.${ip % 250}`, ...(cookie ? { cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null), cookie: (res.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('token=') && c.length > 6) || null };
};

const stamp = Date.now(); const email = `pw_${stamp}@test.local`; const made = [];
try {
  const user = await prisma.user.create({ data: { name: 'Pw User', email, password_hash: await bcrypt.hash('oldpass11', 4), status: 'ACTIVE', role: 'MANAGER' } }); made.push(user.id);
  const off = await prisma.user.create({ data: { name: 'Off', email: `off_${stamp}@test.local`, password_hash: 'x', status: 'DISABLED' } }); made.push(off.id);

  const laptop = (await call('/login', { body: { email, password: 'oldpass11' } })).cookie;
  const phone = (await call('/login', { body: { email, password: 'oldpass11' } })).cookie;
  ok(!!laptop && !!phone && (await call('/me', { cookie: laptop })).status === 200 && (await call('/me', { cookie: phone })).status === 200, 'two devices signed in');
  const old = `token=${jwt.sign({ id: user.id, email, name: 'Pw User', role: 'MANAGER' }, process.env.JWT_SECRET, { expiresIn: '7d' })}`;
  ok((await call('/me', { cookie: old })).status === 401, 'a sign-in from before the stamp ends');

  // change password
  const wrong = await call('/change-password', { cookie: laptop, body: { current_password: 'nope1234', password: 'newpass22', confirmPassword: 'newpass22' } });
  ok(wrong.status === 400 && wrong.data.error === 'WRONG_PASSWORD', 'wrong current password is refused without signing out');
  ok((await call('/change-password', { body: { current_password: 'oldpass11', password: 'newpass22', confirmPassword: 'newpass22' } })).status === 401, 'change needs a session');
  ok((await call('/change-password', { cookie: laptop, body: { current_password: 'oldpass11', password: 'short', confirmPassword: 'short' } })).status === 400, 'weak password refused');
  ok((await call('/change-password', { cookie: laptop, body: { current_password: 'oldpass11', password: 'newpass22', confirmPassword: 'newpass23' } })).status === 400, 'mismatch refused');
  const changed = await call('/change-password', { cookie: laptop, body: { current_password: 'oldpass11', password: 'newpass22', confirmPassword: 'newpass22' } });
  ok(changed.status === 200 && !!changed.cookie, 'changed, and this device gets a new session');
  ok((await call('/me', { cookie: changed.cookie })).status === 200, 'this device stays in');
  ok((await call('/me', { cookie: phone })).status === 401 && (await call('/me', { cookie: laptop })).status === 401, 'every other session is signed out');
  ok((await call('/login', { body: { email, password: 'oldpass11' } })).status === 401 && (await call('/login', { body: { email, password: 'newpass22' } })).status === 200, 'only the new password works');

  // forgot password
  const unknown = await call('/forgot-password', { body: { email: `nobody_${stamp}@test.local` } });
  const disabled = await call('/forgot-password', { body: { email: off.email } });
  await wait(300);
  ok(unknown.status === 200 && disabled.status === 200 && MAIL.outbox.length === 0, 'unknown / disabled accounts get the same answer and no mail');
  const asked = await call('/forgot-password', { body: { email: email.toUpperCase() }, headers: { host: 'evil.example' } });
  for (let i = 0; i < 50 && !MAIL.outbox.length; i++) await wait(50);
  const mail = MAIL.outbox[0];
  ok(asked.status === 200 && asked.data.message === unknown.data.message && MAIL.outbox.length === 1 && mail.to === email, 'one mail, to the stored address');
  const link = /(https:\/\/\S+)/.exec(mail?.text || '')?.[1] || '';
  ok(link.startsWith('https://shop.example.test/reset-password.html#token='), 'the link uses the server setting, not the request host', link.slice(0, 60));
  await call('/forgot-password', { body: { email } }); await wait(300);
  ok(MAIL.outbox.length === 1, 'a second request inside a minute sends nothing');
  const token = link.split('#token=')[1];
  ok((await call('/me', { cookie: `token=${token}` })).status === 401, 'a reset link is not a session');
  ok((await call('/reset-password', { body: { token: token + 'x', password: 'third333', confirmPassword: 'third333' } })).status === 400, 'a tampered link is refused');
  ok((await call('/reset-password', { body: { token, password: 'weak', confirmPassword: 'weak' } })).status === 400, 'weak password refused on reset');
  const reset = await call('/reset-password', { body: { token, password: 'third333', confirmPassword: 'third333' } });
  ok(reset.status === 200, 'reset works');
  ok((await call('/me', { cookie: changed.cookie })).status === 401, 'reset signs every session out');
  ok((await call('/reset-password', { body: { token, password: 'fourth444', confirmPassword: 'fourth444' } })).data?.error === 'RESET_LINK_INVALID', 'the link works once');
  ok((await call('/login', { body: { email, password: 'third333' } })).status === 200, 'login with the reset password');

  // abuse and configuration
  let last; for (let i = 0; i < 6; i++) last = await call('/forgot-password', { from: '10.9.9.9', body: { email: `x_${i}@test.local` } });
  ok(last.status === 429, 'one address cannot ask without end');
  process.env.NODE_ENV = 'production'; delete process.env.MAIL_PROVIDER;
  const none = await call('/forgot-password', { body: { email } });
  ok(none.status === 503 && none.data.error === 'MAIL_NOT_CONFIGURED', 'with no mail provider it says so');
  process.env.MAIL_PROVIDER = 'brevo'; process.env.MAIL_API_KEY = 'k_TEST_123'; process.env.MAIL_FROM = 'AI Media Buyer <me@example.test>';
  let sent = null;
  await MAIL.sendMail({ to: 'a@b.test', subject: 'S', text: 'T', html: '<p>T</p>', fetchImpl: async (url, o) => { sent = { url, h: o.headers, b: JSON.parse(o.body) }; return { ok: true, status: 201 }; } });
  ok(sent.url === 'https://api.brevo.com/v3/smtp/email' && sent.h['api-key'] === 'k_TEST_123' && sent.b.sender.email === 'me@example.test' && sent.b.to[0].email === 'a@b.test', 'brevo request shape');
  let err = null; try { await MAIL.sendMail({ to: 'a@b.test', subject: 'S', text: 'T', fetchImpl: async () => ({ ok: false, status: 401 }) }); } catch (e) { err = e; }
  ok(err?.code === 'MAIL_SEND_FAILED' && !String(err.message).includes('k_TEST'), 'a provider error never carries the key');
} finally {
  process.env.NODE_ENV = 'test';
  await prisma.user.deleteMany({ where: { id: { in: made } } });
  srv.close(); await prisma.$disconnect();
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
