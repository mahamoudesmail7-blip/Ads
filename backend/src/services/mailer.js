// Platform mailer (verification e-mails). The provider and its key are SERVER configuration the platform owner enters himself — never anything a customer sends.
//   MAIL_PROVIDER=resend   MAIL_API_KEY=…   MAIL_FROM="AI Media Buyer <no-reply@yourdomain>"     → https://resend.com HTTP API
//   MAIL_PROVIDER=outbox                                                                         → messages are stored in platform.outbox (local development / tests ONLY)
//   (unset in production)                                                                        → sending is impossible, so sign-up is closed with a clear message
// No provider is ever called with a customer's data other than the address + the one-time link being delivered to that very address.
import { logger } from '../logger.js';
import { outboxAdd } from '../tenancy/platform.js';

export const mailProvider = () => {
  const p = String(process.env.MAIL_PROVIDER || '').trim().toLowerCase();
  if (p) return p;
  return process.env.NODE_ENV === 'production' ? 'none' : 'outbox';
};
export const mailerConfigured = () => ['resend', 'outbox'].includes(mailProvider()) && (mailProvider() !== 'resend' || (!!String(process.env.MAIL_API_KEY || '').trim() && !!String(process.env.MAIL_FROM || '').trim())); // Resend needs BOTH the key and an explicit sender — no silent fallback to the sandbox sender

export async function sendMail({ to, subject, text, fetchImpl = fetch }) {
  const provider = mailProvider();
  if (provider === 'outbox') { await outboxAdd(to, subject, text); return { provider, delivered: true }; }
  if (provider === 'resend') {
    const key = String(process.env.MAIL_API_KEY || '').trim(); if (!key) throw Object.assign(new Error('MAIL_API_KEY missing'), { code: 'MAIL_NOT_CONFIGURED' });
    const res = await fetchImpl('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: process.env.MAIL_FROM || 'AI Media Buyer <onboarding@resend.dev>', to: [to], subject, text }), signal: AbortSignal.timeout(15000) });
    if (!res.ok) { logger.error('MAIL_SEND_FAILED', { status: res.status }); throw Object.assign(new Error(`mail provider error ${res.status}`), { code: 'MAIL_SEND_FAILED' }); }
    return { provider, delivered: true };
  }
  throw Object.assign(new Error('no mail provider configured'), { code: 'MAIL_NOT_CONFIGURED' });
}

const fromAddress = () => String(process.env.MAIL_FROM || '').trim();
export const fromDomain = (from = fromAddress()) => { const m = /<?([^<>\s@]+@([^<>\s@]+))>?\s*$/.exec(from); return m ? m[2].toLowerCase() : ''; };

/**
 * Safe status of the mail setup for the platform admin / preflight script: provider, whether it is complete, the sender domain, and — for Resend — whether that
 * domain is VERIFIED in the Resend account. Never returns the API key. A read-only call (GET /domains); no mail is sent.
 */
export async function mailStatus({ fetchImpl = fetch } = {}) {
  const provider = mailProvider(); const from = fromAddress(); const domain = fromDomain(from); const problems = [];
  const out = { provider, configured: false, from: from || null, fromDomain: domain || null, domains: [], fromDomainVerified: null, problems };
  if (provider === 'outbox') { problems.push(process.env.NODE_ENV === 'production' ? 'MAIL_PROVIDER=outbox stores mails in the database instead of sending them — never use it in production (set MAIL_PROVIDER=resend + MAIL_API_KEY + MAIL_FROM)' : 'development outbox: mails are stored in platform.outbox, nothing is sent'); out.configured = process.env.NODE_ENV !== 'production'; return out; }
  if (provider !== 'resend') { problems.push('no mail provider: set MAIL_PROVIDER=resend + MAIL_API_KEY + MAIL_FROM'); return out; }
  const key = String(process.env.MAIL_API_KEY || '').trim();
  if (!key) problems.push('MAIL_API_KEY is missing');
  if (!from) problems.push('MAIL_FROM is missing (e.g. "AI Media Buyer <no-reply@yourdomain.com>")');
  else if (domain === 'resend.dev') problems.push('MAIL_FROM uses the Resend sandbox sender (resend.dev): it can only deliver to the Resend account owner\'s own address — verify your own domain and use it');
  if (!key) return out;
  try {
    const res = await fetchImpl('https://api.resend.com/domains', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
    if (res.status === 401 || res.status === 403) problems.push('Resend rejected the API key (invalid, or a key restricted to "sending" only cannot list domains — use a full-access key just for this check, or verify the domain in the dashboard)');
    else if (!res.ok) problems.push(`Resend answered ${res.status} when listing domains`);
    else {
      const list = ((await res.json().catch(() => ({}))).data || []).map((d) => ({ name: String(d.name || '').toLowerCase(), status: d.status || 'unknown' }));
      out.domains = list;
      if (domain) {
        const hit = list.find((d) => domain === d.name || domain.endsWith(`.${d.name}`));
        out.fromDomainVerified = !!hit && hit.status === 'verified';
        if (!hit) problems.push(`the sender domain "${domain}" is not added to your Resend account`);
        else if (hit.status !== 'verified') problems.push(`the sender domain "${hit.name}" is "${hit.status}" in Resend — finish the DNS records (SPF + DKIM) and click Verify`);
      }
    }
  } catch (e) { problems.push('could not reach Resend: ' + e.message); }
  out.configured = !!key && !!from && out.fromDomainVerified === true && domain !== 'resend.dev';
  return out;
}
