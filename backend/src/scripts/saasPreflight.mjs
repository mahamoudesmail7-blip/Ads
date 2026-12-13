// SaaS pre-deploy / pre-trial checklist. READ-ONLY and secret-safe: it inspects the ENVIRONMENT of the server you run it for and prints PASS / WARN / FAIL with the exact fix.
// It never prints a key, never connects to a database unless you pass --db, and never sends mail (mail domain check is a read-only GET /domains).
//   node src/scripts/saasPreflight.mjs                      uses backend/.env  (or DOTENV_CONFIG_PATH=path/to/railway-vars.env to check the variables you intend to deploy)
//   node src/scripts/saasPreflight.mjs --db                 also checks the platform schema + tenant DDL freshness + latest local backup
// Exit code 1 when any FAIL (so it can gate a deploy script).
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)); const BACKEND = path.resolve(here, '../..');
const env = process.env; const rows = []; const add = (level, area, text, fix = '') => rows.push({ level, area, text, fix });
const has = (k) => !!String(env[k] || '').trim(); const on = (k) => /^(1|true|yes|on)$/i.test(String(env[k] || '').trim());
const isProd = env.NODE_ENV === 'production';

// ---- core secrets ----
add(has('JWT_SECRET') && env.JWT_SECRET.length >= 32 ? 'PASS' : 'FAIL', 'Security', 'JWT_SECRET is set and long enough (≥ 32 chars)', 'set a random 48+ char JWT_SECRET');
add(/^[a-f0-9]{64}$/i.test(String(env.META_TOKEN_ENCRYPTION_KEY || '')) ? 'PASS' : 'FAIL', 'Security', 'META_TOKEN_ENCRYPTION_KEY is 64 hex chars (encrypts every customer\'s Meta / store tokens)', 'generate with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))" — NEVER change it after customers connect (their tokens become unreadable)');
// ---- multi tenant switch ----
add(on('MULTI_TENANT') ? 'INFO' : 'WARN', 'Mode', on('MULTI_TENANT') ? 'MULTI_TENANT is ON' : 'MULTI_TENANT is OFF — the system runs exactly as the single-owner system (correct for the FIRST deploy)', on('MULTI_TENANT') ? '' : 'turn it on only after the checklist below passes and you approve');
// ---- database ----
const dbUrl = String(env.TENANT_DATABASE_URL || env.DATABASE_URL || ''); let host = '';
try { host = new URL(dbUrl).hostname; } catch { /* */ }
add(host ? 'PASS' : 'FAIL', 'Database', `database host: ${host || '— not set —'}`, 'set DATABASE_URL (and TENANT_DATABASE_URL = the DIRECT endpoint)');
add(!/-pooler\.|pgbouncer=true/i.test(dbUrl) ? 'PASS' : (on('MULTI_TENANT') ? 'FAIL' : 'WARN'), 'Database', 'customer schemas use a DIRECT (non-pooler) connection', 'set TENANT_DATABASE_URL to the direct Neon endpoint (no "-pooler" in the host): Prisma needs a stable search_path');
add(has('DB_MAX_CONNECTIONS') ? 'PASS' : 'WARN', 'Database', 'DB_MAX_CONNECTIONS (the plan\'s real connection limit) is declared', 'set it so the connection budget below can protect you');
// ---- connection budget ----
const { connectionPlan } = await import('../tenancy/clients.js'); const cp = connectionPlan(env);
add(cp.ok ? 'PASS' : 'WARN', 'Connections', `worst case ${cp.total} connections = ${cp.instances} instance(s) × (${cp.base} base + ${cp.tenantClients} tenant clients × ${cp.perTenant}) · database limit ${cp.dbLimit ?? '?'}`, cp.problems.join(' | '));
// ---- schedulers ----
const instances = Number(env.INSTANCES) || 1; const runSched = String(env.RUN_SCHEDULERS ?? '1').trim() !== '0';
add(instances <= 1 ? 'PASS' : (runSched ? 'WARN' : 'PASS'), 'Schedulers', instances <= 1 ? 'one server instance: its schedulers are the only ones' : `${instances} instances: ${runSched ? 'this one runs schedulers (multi-tenant mode elects ONE leader through a database lease; in single-owner mode run schedulers on ONE instance only)' : 'this instance is a web replica (RUN_SCHEDULERS=0)'}`, instances > 1 ? 'recommended: one worker instance with RUN_SCHEDULERS=1 and the web replicas with RUN_SCHEDULERS=0' : '');
add(!on('OPERATOR_ALLOW_META_WRITES') ? 'PASS' : 'WARN', 'Money safety', on('OPERATOR_ALLOW_META_WRITES') ? 'OPERATOR_ALLOW_META_WRITES is TRUE: the deployment write-lock is open (customers still need their own per-workspace switch)' : 'OPERATOR_ALLOW_META_WRITES is not "true": Meta writes are locked for everybody', on('OPERATOR_ALLOW_META_WRITES') ? 'keep it unset for the trial customer phase' : '');
// ---- closed trial locks ----
const signupMode = String(env.SIGNUP_MODE || 'invite').trim().toLowerCase();
add(signupMode !== 'open' ? 'PASS' : 'WARN', 'Closed trial', signupMode !== 'open' ? 'sign-up is INVITATION-ONLY (SIGNUP_MODE is "invite"/unset): nobody can open a workspace without an invitation from the platform admin' : 'SIGNUP_MODE=open — anyone with an e-mail can open a workspace', signupMode === 'open' ? 'for the closed trial keep it unset or "invite"' : '');
add(!on('ALLOW_TENANT_AUTOMATION') ? 'PASS' : 'WARN', 'Closed trial', on('ALLOW_TENANT_AUTOMATION') ? 'ALLOW_TENANT_AUTOMATION=true — customer automation can be switched on by the admin' : 'customer automation is hard-locked OFF by the deployment', on('ALLOW_TENANT_AUTOMATION') ? 'leave it unset during the trial' : '');
add(!on('ALLOW_TENANT_META_WRITES') ? 'PASS' : 'WARN', 'Closed trial', on('ALLOW_TENANT_META_WRITES') ? 'ALLOW_TENANT_META_WRITES=true — customer Meta writes can be opened per workspace' : 'customer Meta writes are hard-locked OFF by the deployment', on('ALLOW_TENANT_META_WRITES') ? 'leave it unset during the trial' : '');
add('INFO', 'Monitoring', 'every unhandled error / scheduler failure is stored as a platform event tagged with the workspace (scrubbed, de-duplicated) — see the platform panel «الصحة والأخطاء»; an external service (Sentry etc.) is NOT connected', 'optional: forward the events to Sentry / a Slack webhook when you want pages or push alerts');
// ---- mail ----
const { mailStatus } = await import('../services/mailer.js'); const ms = await mailStatus().catch((e) => ({ configured: false, problems: [e.message], provider: 'error' }));
add(ms.configured ? 'PASS' : (isProd || on('MULTI_TENANT') ? 'FAIL' : 'WARN'), 'Sign-up mail', `mail provider ${ms.provider} · sender ${ms.from || '—'} · domain verified: ${ms.fromDomainVerified === null ? 'n/a' : ms.fromDomainVerified}`, ms.problems.join(' | ') || 'MAIL_PROVIDER=resend, MAIL_API_KEY, MAIL_FROM on a verified domain');
add(has('PUBLIC_BASE_URL') && /^https:\/\//.test(env.PUBLIC_BASE_URL) ? 'PASS' : (isProd ? 'FAIL' : 'WARN'), 'Sign-up mail', 'PUBLIC_BASE_URL is the public https address (used inside the verification link)', 'e.g. PUBLIC_BASE_URL=https://app.yourdomain.com');
add(has('TURNSTILE_SECRET') ? 'PASS' : 'WARN', 'Spam', has('TURNSTILE_SECRET') ? 'CAPTCHA (Cloudflare Turnstile) is enabled' : 'CAPTCHA is not enabled (honeypot + rate limits + e-mail verification still protect sign-up)', 'optional: create a Turnstile widget and set TURNSTILE_SECRET (+ add the site key to register.html when you decide to)');
add(Number(env.MAX_WORKSPACES) > 0 ? 'PASS' : 'WARN', 'Spam', `workspace cap MAX_WORKSPACES = ${env.MAX_WORKSPACES || '200 (default)'}`, 'set an explicit cap for the trial phase (e.g. 5)');
// ---- OpenAI ----
add(has('OPENAI_API_KEY') ? 'PASS' : 'FAIL', 'OpenAI', 'the platform\'s central OPENAI_API_KEY is set (server-side only)', 'set it on the SERVER; customers never enter a key');
const priced = ['ROUTINE', 'BALANCED', 'ADVANCED'].every((t) => has(`AI_PRICE_${t}_INPUT_PER_1M`) && has(`AI_PRICE_${t}_OUTPUT_PER_1M`));
add(priced ? 'PASS' : 'WARN', 'OpenAI', 'per-token prices are configured for all 3 tiers (real cost in the dashboards)', 'set AI_PRICE_{ROUTINE,BALANCED,ADVANCED}_{INPUT,OUTPUT}_PER_1M from OpenAI\'s current price list; until then limits use a conservative per-call allowance');
// ---- Meta app ----
const metaOk = ['META_APP_ID', 'META_APP_SECRET', 'META_REDIRECT_URI', 'META_CONFIG_ID'].every(has);
add(metaOk ? 'PASS' : 'FAIL', 'Meta', 'the PLATFORM Meta app variables are set (META_APP_ID / META_APP_SECRET / META_REDIRECT_URI / META_CONFIG_ID)', 'one Meta app serves every customer; each customer\'s token is stored in his own workspace');
add(!has('META_REDIRECT_URI') || /^https:\/\//.test(env.META_REDIRECT_URI) || /localhost|127\.0\.0\.1/.test(env.META_REDIRECT_URI) ? 'PASS' : 'FAIL', 'Meta', 'META_REDIRECT_URI is https (or localhost for local tests) and must ALSO be listed in the Meta app\'s "Valid OAuth Redirect URIs"', 'add the exact URI in Meta for Developers → Facebook Login → Settings');
const scopes = String(env.META_OAUTH_SCOPES || '').split(',').map((x) => x.trim()).filter(Boolean); const classic = String(env.META_LOGIN_MODE || '').trim().toLowerCase() === 'classic';
add(classic && scopes.length && !scopes.includes('ads_management') ? 'PASS' : 'WARN', 'Meta', classic ? `Meta login mode: classic, scopes ${scopes.join(', ') || '(default — includes ads_management)'}` : 'Meta login mode: Facebook-Login-for-Business configuration (META_CONFIG_ID) — the permissions are whatever that configuration in Meta contains', 'for the TRIAL phase either set META_LOGIN_MODE=classic + META_OAUTH_SCOPES=ads_read,business_management, or point META_CONFIG_ID at a configuration that contains read-only permissions only (the platform default configuration may include ads_management)');
// ---- optional DB checks ----
if (process.argv.includes('--db')) {
  try {
    const { tenantDdlIsFresh } = await import('../tenancy/provision.js'); add(tenantDdlIsFresh() ? 'PASS' : 'FAIL', 'Database', 'prisma/tenant_schema.sql matches prisma/schema.prisma', 'run: node src/scripts/genTenantSchema.mjs');
    const { basePrisma } = await import('../prisma.js'); await basePrisma.$queryRawUnsafe('select 1'); add('PASS', 'Database', 'the database answers', '');
    const t = await basePrisma.$queryRawUnsafe("select count(*)::int n from information_schema.schemata where schema_name = 'platform'"); add('INFO', 'Database', t[0].n ? 'platform schema exists' : 'platform schema does not exist yet (created automatically at first multi-tenant boot)', '');
    await basePrisma.$disconnect();
  } catch (e) { add('FAIL', 'Database', `database check failed: ${e.message.split('\n').pop().slice(0, 120)}`, 'check DATABASE_URL'); }
}
const bdir = path.join(BACKEND, 'backups'); let newest = 0; try { for (const f of fs.readdirSync(bdir)) newest = Math.max(newest, fs.statSync(path.join(bdir, f)).mtimeMs); } catch { /* none */ }
add(newest && Date.now() - newest < 24 * 3600_000 ? 'PASS' : 'WARN', 'Backup', newest ? `latest local logical backup: ${Math.round((Date.now() - newest) / 3600_000)} h ago` : 'no local logical backup found', 'before ANY deploy: npm run backup:logical  AND take a Neon branch / snapshot, and keep the restore steps from docs/FIRST_CUSTOMER_PLAYBOOK.md');

const icon = { PASS: '✅', WARN: '⚠️ ', FAIL: '❌', INFO: 'ℹ️ ' }; let area = '';
for (const r of rows) { if (r.area !== area) { area = r.area; console.log(`\n${area}`); } console.log(`  ${icon[r.level]} ${r.text}`); if (r.fix && r.level !== 'PASS') console.log(`       → ${r.fix}`); }
const f = rows.filter((r) => r.level === 'FAIL').length, w = rows.filter((r) => r.level === 'WARN').length;
console.log(`\n${f ? '❌' : '✅'} ${rows.filter((r) => r.level === 'PASS').length} passed · ${w} warnings · ${f} failed`); process.exit(f ? 1 : 0);
