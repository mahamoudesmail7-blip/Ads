// System e-mail (the password-reset link). The provider and its key are SERVER settings the owner puts in the host's variables:
//   MAIL_PROVIDER=brevo   MAIL_API_KEY=…   MAIL_FROM="AI Media Buyer <you@gmail.com>"       → https://brevo.com (one verified sender address is enough, no domain needed)
//   MAIL_PROVIDER=resend  MAIL_API_KEY=…   MAIL_FROM="AI Media Buyer <no-reply@yourdomain>" → https://resend.com (needs a verified domain)
//   MAIL_PROVIDER=outbox                                                                    → kept in memory (development / tests ONLY)
// Both providers are called over HTTPS (hosts such as Railway block the SMTP ports). The key is never logged or returned.
import { logger } from '../logger.js';

export const outbox = []; // development / tests only

const env = (name) => String(process.env[name] || '').trim();
export const mailProvider = () => env('MAIL_PROVIDER').toLowerCase() || (process.env.NODE_ENV === 'production' ? 'none' : 'outbox');
export function mailerConfigured() {
  const p = mailProvider();
  if (p === 'outbox') return process.env.NODE_ENV !== 'production';
  return (p === 'brevo' || p === 'resend') && !!env('MAIL_API_KEY') && !!env('MAIL_FROM');
}

/** «Name <a@b.com>» or «a@b.com» → { name, email }. Pure. */
export function parseSender(from) {
  const m = /^\s*(.*?)\s*<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/.exec(String(from || ''));
  if (m) return { name: m[1].replace(/^"|"$/g, '') || 'AI Media Buyer', email: m[2] };
  return { name: 'AI Media Buyer', email: String(from || '').trim() };
}

export async function sendMail({ to, subject, text, html, fetchImpl = fetch }) {
  const provider = mailProvider();
  if (!mailerConfigured()) throw Object.assign(new Error('no mail provider configured'), { code: 'MAIL_NOT_CONFIGURED' });
  if (provider === 'outbox') { outbox.push({ to, subject, text, html }); if (outbox.length > 50) outbox.shift(); return { provider, delivered: true }; }
  const key = env('MAIL_API_KEY');
  const request = provider === 'brevo'
    ? ['https://api.brevo.com/v3/smtp/email', { 'api-key': key }, { sender: parseSender(env('MAIL_FROM')), to: [{ email: to }], subject, textContent: text, htmlContent: html }]
    : ['https://api.resend.com/emails', { Authorization: `Bearer ${key}` }, { from: env('MAIL_FROM'), to: [to], subject, text, html }];
  const [url, auth, body] = request;
  const res = await fetchImpl(url, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  if (!res.ok) { logger.error('MAIL_SEND_FAILED', { provider, status: res.status }); throw Object.assign(new Error(`mail provider error ${res.status}`), { code: 'MAIL_SEND_FAILED' }); }
  return { provider, delivered: true };
}
