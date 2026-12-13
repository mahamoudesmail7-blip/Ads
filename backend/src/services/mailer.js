// System e-mail (the password-reset link). The provider and its key are SERVER settings the owner puts in the host's variables:
//   MAIL_PROVIDER=brevo   MAIL_API_KEY=…   MAIL_FROM="AI Media Buyer <you@gmail.com>"       → https://brevo.com (one verified sender address is enough, no domain needed)
//   MAIL_PROVIDER=resend  MAIL_API_KEY=…   MAIL_FROM="AI Media Buyer <no-reply@yourdomain>" → https://resend.com (needs a verified domain)
//   MAIL_PROVIDER=outbox                                                                    → kept in memory (development / tests ONLY)
// Both providers are called over HTTPS (hosts such as Railway block the SMTP ports). The key is never logged or returned.
import { logger } from '../logger.js';
import { multiTenantEnabled } from '../tenancy/context.js';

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
  if (provider === 'outbox') {
    outbox.push({ to, subject, text, html }); if (outbox.length > 50) outbox.shift();
    if (multiTenantEnabled()) await (await import('../tenancy/platform.js')).outboxAdd(to, subject, text); // the platform keeps local test mails in the database too
    return { provider, delivered: true };
  }
  const key = env('MAIL_API_KEY');
  const request = provider === 'brevo'
    ? ['https://api.brevo.com/v3/smtp/email', { 'api-key': key }, { sender: parseSender(env('MAIL_FROM')), to: [{ email: to }], subject, textContent: text, htmlContent: html }]
    : ['https://api.resend.com/emails', { Authorization: `Bearer ${key}` }, { from: env('MAIL_FROM'), to: [to], subject, text, html }];
  const [url, auth, body] = request;
  const res = await fetchImpl(url, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  if (!res.ok) { logger.error('MAIL_SEND_FAILED', { provider, status: res.status }); throw Object.assign(new Error(`mail provider error ${res.status}`), { code: 'MAIL_SEND_FAILED' }); }
  return { provider, delivered: true };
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
  if (provider === 'brevo') { // one verified sender address is enough; nothing more can be checked without sending
    if (!env('MAIL_API_KEY')) problems.push('MAIL_API_KEY is missing'); if (!from) problems.push('MAIL_FROM is missing');
    out.configured = !problems.length; return out;
  }
  if (provider !== 'resend') { problems.push('no mail provider: set MAIL_PROVIDER=resend (or brevo) + MAIL_API_KEY + MAIL_FROM'); return out; }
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
