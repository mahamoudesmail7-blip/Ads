// Resend / mail setup check — run by the platform owner (the API key stays on this machine, it is never printed).
//   node src/scripts/mailCheck.mjs                       read-only: provider, sender, is the sender DOMAIN verified in Resend? (GET /domains — no mail is sent)
//   node src/scripts/mailCheck.mjs --send you@example.com   additionally sends ONE real test message to that address (use an address you own)
// Env (backend/.env or DOTENV_CONFIG_PATH=...): MAIL_PROVIDER=resend · MAIL_API_KEY=re_… · MAIL_FROM="AI Media Buyer <no-reply@yourdomain.com>" · PUBLIC_BASE_URL=https://…
import 'dotenv/config';
import { mailStatus, sendMail, mailProvider } from '../services/mailer.js';

const sendIdx = process.argv.indexOf('--send'); const to = sendIdx > 0 ? process.argv[sendIdx + 1] : null;
const s = await mailStatus();
console.log('\nMail setup');
console.log('  provider           :', s.provider);
console.log('  sender (MAIL_FROM) :', s.from || '— not set —');
console.log('  sender domain      :', s.fromDomain || '—');
if (s.provider === 'resend') {
  console.log('  domains in Resend  :', s.domains.length ? s.domains.map((d) => `${d.name} (${d.status})`).join(', ') : '—');
  console.log('  sender verified    :', s.fromDomainVerified === null ? 'unknown' : s.fromDomainVerified ? 'YES ✅' : 'NO ❌');
}
console.log('  READY to send      :', s.configured ? 'YES ✅' : 'NO ❌');
for (const p of s.problems) console.log('   ⚠️ ', p);
if (to) {
  if (mailProvider() !== 'resend') { console.log('\n--send needs MAIL_PROVIDER=resend (refusing to "send" through the development outbox).'); process.exit(1); }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { console.log('\nnot a valid address:', to); process.exit(1); }
  if (!s.configured) { console.log('\nNot sending: fix the problems above first.'); process.exit(1); }
  try { await sendMail({ to, subject: 'AI Media Buyer — mail test', text: 'If you can read this, the platform can send verification e-mails.' }); console.log(`\n✅ test message accepted by Resend for ${to} — check the inbox (and spam).`); }
  catch (e) { console.log('\n❌ sending failed:', e.code || '', e.message); process.exit(1); }
}
process.exit(s.configured ? 0 : 1);
