// 🧪 FIRST-TRIAL-CUSTOMER READINESS: Resend mail setup, scheduler leadership (several server instances), DB connection budget, read-only Meta scopes, the owner-run check
// scripts (mail / OpenAI central key / preflight), and the fresh-customer guidance. Isolated TEST database only. node src/scripts/firstCustomerPrepTest.js
import './_testGuard.js';
import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url)); const BACKEND = join(__dirname, '../..');
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 240) : ''}`); } };

process.env.MULTI_TENANT = '1'; process.env.META_TOKEN_ENCRYPTION_KEY = process.env.META_TOKEN_ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex'); process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const { basePrisma } = await imp('../prisma.js'); const PLAT = await imp('../tenancy/platform.js'); const LEAD = await imp('../tenancy/leader.js'); const SCH = await imp('../tenancy/scheduling.js'); const CL = await imp('../tenancy/clients.js'); const MAIL = await imp('../services/mailer.js'); const CTX = await imp('../tenancy/context.js');
const KEEP = { ...process.env }; const createdWs = [];
const resetEnv = () => { for (const k of Object.keys(process.env)) if (!(k in KEEP)) delete process.env[k]; Object.assign(process.env, KEEP); };
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

try {
  console.log('\n1. Resend mail setup: provider, sender domain verification, no secrets');
  { process.env.NODE_ENV = 'test'; delete process.env.MAIL_PROVIDER; delete process.env.MAIL_API_KEY; delete process.env.MAIL_FROM;
    const dev = await MAIL.mailStatus(); ok('development default = the outbox (nothing is sent) and it says so', dev.provider === 'outbox' && dev.configured === true && /outbox/.test(dev.problems[0]));
    process.env.NODE_ENV = 'production'; const prodNone = await MAIL.mailStatus(); ok('production with no provider = NOT configured, clear instruction', prodNone.provider === 'none' && prodNone.configured === false && /MAIL_PROVIDER=resend/.test(prodNone.problems.join()) && MAIL.mailerConfigured() === false);
    process.env.MAIL_PROVIDER = 'outbox'; const prodOutbox = await MAIL.mailStatus(); ok('production must never use the outbox (mails would not be delivered)', prodOutbox.configured === false && /never use it in production/.test(prodOutbox.problems.join())); process.env.NODE_ENV = 'test';
    process.env.MAIL_PROVIDER = 'resend'; const noKey = await MAIL.mailStatus(); ok('resend without a key: missing key reported, not configured', !noKey.configured && noKey.problems.some((p) => /MAIL_API_KEY/.test(p)) && MAIL.mailerConfigured() === false);
    process.env.MAIL_API_KEY = 're_TEST_SECRET_KEY_1234567890'; ok('resend needs an explicit sender too (no silent fallback to the sandbox sender)', MAIL.mailerConfigured() === false);
    process.env.MAIL_FROM = 'AI Media Buyer <onboarding@resend.dev>'; const sandbox = await MAIL.mailStatus({ fetchImpl: async () => json({ data: [] }) }); ok('the Resend sandbox sender is flagged (it only delivers to the account owner)', sandbox.configured === false && sandbox.problems.some((p) => /sandbox/.test(p)));
    process.env.MAIL_FROM = 'AI Media Buyer <no-reply@mail.example.com>'; const calls = [];
    const f = (data, status = 200) => async (url, opts) => { calls.push({ url, auth: opts?.headers?.Authorization }); return json(data, status); };
    const verified = await MAIL.mailStatus({ fetchImpl: f({ data: [{ name: 'mail.example.com', status: 'verified' }] }) }); ok('sender domain verified in Resend → configured; the check is a read-only GET /domains with the key as Bearer', verified.configured === true && verified.fromDomainVerified === true && calls[0].url === 'https://api.resend.com/domains' && calls[0].auth === 'Bearer re_TEST_SECRET_KEY_1234567890');
    const parent = await MAIL.mailStatus({ fetchImpl: f({ data: [{ name: 'example.com', status: 'verified' }] }) }); ok('a sub-domain sender is covered by its verified parent domain', parent.configured === true);
    const pending = await MAIL.mailStatus({ fetchImpl: f({ data: [{ name: 'mail.example.com', status: 'pending' }] }) }); ok('a domain still "pending" is not ready, and the fix (SPF + DKIM, then Verify) is stated', pending.configured === false && /SPF \+ DKIM/.test(pending.problems.join()));
    const missing = await MAIL.mailStatus({ fetchImpl: f({ data: [{ name: 'other.com', status: 'verified' }] }) }); ok('a sender domain that is not in the account is reported', missing.configured === false && /not added/.test(missing.problems.join()));
    const denied = await MAIL.mailStatus({ fetchImpl: f({}, 401) }); ok('a rejected / send-only key is explained', denied.configured === false && /rejected the API key/.test(denied.problems.join()));
    const net = await MAIL.mailStatus({ fetchImpl: async () => { throw new Error('ECONNRESET'); } }); ok('a network failure is reported, never thrown', net.configured === false && /could not reach Resend/.test(net.problems.join()));
    ok('the status never contains the API key', ![verified, pending, missing, denied, net, sandbox].some((s) => JSON.stringify(s).includes('re_TEST_SECRET')));
    let sent = null; const r = await MAIL.sendMail({ to: 'new@customer.test', subject: 'S', text: 'T', fetchImpl: async (url, opts) => { sent = { url, opts, body: JSON.parse(opts.body) }; return json({ id: 'x' }); } });
    ok('sendMail posts to Resend with the explicit sender, ONE recipient, the key only in the header', r.delivered && sent.url === 'https://api.resend.com/emails' && sent.body.from === process.env.MAIL_FROM && sent.body.to.length === 1 && sent.body.to[0] === 'new@customer.test' && !sent.opts.body.includes('re_TEST_SECRET') && sent.opts.headers.Authorization === 'Bearer re_TEST_SECRET_KEY_1234567890');
    let err = null; try { await MAIL.sendMail({ to: 'a@b.test', subject: 'S', text: 'T', fetchImpl: async () => json({}, 422) }); } catch (e) { err = e; } ok('a provider error becomes MAIL_SEND_FAILED (sign-up then answers 503 without storing anything)', err && err.code === 'MAIL_SEND_FAILED' && !String(err.message).includes('re_TEST'));
    ok('fromDomain parses "Name <a@b.c>" and bare addresses', MAIL.fromDomain('X <a@b.example.com>') === 'b.example.com' && MAIL.fromDomain('a@b.example.com') === 'b.example.com' && MAIL.fromDomain('') === ''); resetEnv(); }

  console.log('\n2. Several server instances: only ONE runs the background jobs');
  { await PLAT.ensurePlatformSchema(); await basePrisma.$executeRawUnsafe("delete from platform.leases");
    ok('a free lease is taken by the first instance', (await PLAT.leaseAcquire('schedulers', 'A', 60)) === true);
    ok('a second instance cannot take a live lease', (await PLAT.leaseAcquire('schedulers', 'B', 60)) === false);
    ok('the holder renews its own lease', (await PLAT.leaseAcquire('schedulers', 'A', 60)) === true && (await PLAT.leaseInfo('schedulers')).holder === 'A');
    await basePrisma.$executeRawUnsafe("update platform.leases set expires_at = now() - interval '1 second' where name = 'schedulers'");
    ok('a crashed leader\'s expired lease is taken over by the next instance', (await PLAT.leaseAcquire('schedulers', 'B', 60)) === true && (await PLAT.leaseInfo('schedulers')).holder === 'B' && (await PLAT.leaseAcquire('schedulers', 'A', 60)) === false);
    await PLAT.leaseRelease('schedulers', 'A'); ok('only the holder can release (A cannot release B\'s lease)', (await PLAT.leaseInfo('schedulers'))?.holder === 'B');
    await PLAT.leaseRelease('schedulers', 'B'); ok('a released lease is free again', (await PLAT.leaseInfo('schedulers')) === null && (await PLAT.leaseAcquire('schedulers', 'C', 60)) === true); await PLAT.leaseRelease('schedulers', 'C');
    // the gate itself
    process.env.RUN_SCHEDULERS = '0'; ok('RUN_SCHEDULERS=0 (a web replica): no background job may run', LEAD.schedulerMayRun() === false && LEAD.schedulersEnabled() === false);
    delete process.env.RUN_SCHEDULERS; process.env.MULTI_TENANT = ''; ok('single-owner mode (today\'s production) needs no lease: jobs run exactly as before', LEAD.schedulerMayRun() === true);
    process.env.MULTI_TENANT = '1'; ok('multi-tenant mode: an instance that has not won the lease runs nothing', LEAD.schedulerMayRun() === false);
    await LEAD.startLeadership(); ok('after winning the lease this instance runs the jobs', LEAD.isLeader() === true && LEAD.schedulerMayRun() === true);
    const ticks = []; const t = SCH.tenantInterval('prep-gate', 'sync', () => { ticks.push(CTX.currentWorkspace()?.id ?? 'owner'); }, 25); await new Promise((r) => setTimeout(r, 140));
    process.env.RUN_SCHEDULERS = '0'; const n = ticks.length; await new Promise((r) => setTimeout(r, 140)); clearInterval(t); delete process.env.RUN_SCHEDULERS;
    ok('tenantInterval ticks while allowed and goes silent the moment RUN_SCHEDULERS=0', n >= 2 && ticks.length === n, `${n} -> ${ticks.length}`);
    let ran = 0; process.env.RUN_SCHEDULERS = '0'; LEAD.schedulerGate(() => { ran++; })(); delete process.env.RUN_SCHEDULERS; LEAD.schedulerGate(() => { ran++; })(); ok('one-shot startup jobs obey the same gate (run once, only where allowed)', ran === 1);
    await LEAD.stopLeadershipForTests(); ok('stopping releases the lease so another instance can take over at once', (await PLAT.leaseInfo('schedulers')) === null);
    ok('a brand-new workspace gets syncs + internal jobs ON and automation + Meta writes OFF', (() => { const w = { isOwner: false, features: {} }; return PLAT.featureOn(w, 'sync') && PLAT.featureOn(w, 'internal') && !PLAT.featureOn(w, 'automation') && !PLAT.featureOn(w, 'metaWrites'); })()); }

  console.log('\n3. Database connection budget');
  { const p1 = CL.connectionPlan({ DATABASE_URL: 'postgresql://u:p@host/db?connection_limit=10', TENANT_CLIENT_MAX: '20', TENANT_CONNECTION_LIMIT: '3', INSTANCES: '1', DB_MAX_CONNECTIONS: '100' });
    ok('1 instance: 10 base + 20×3 = 70 worst case; 70 ≤ 80 % of 100 → OK', p1.perInstance === 70 && p1.total === 70 && p1.ok === true, JSON.stringify(p1));
    const p2 = CL.connectionPlan({ DATABASE_URL: 'postgresql://u:p@host/db?connection_limit=10', INSTANCES: '3', DB_MAX_CONNECTIONS: '100' });
    ok('3 instances: 210 worst case > 100 → flagged with the fix', p2.total === 210 && p2.ok === false && /lower TENANT_CLIENT_MAX/.test(p2.problems.join()));
    const p3 = CL.connectionPlan({ DATABASE_URL: 'postgresql://u:p@host/db?connection_limit=10', INSTANCES: '3', DB_MAX_CONNECTIONS: '100', TENANT_CLIENT_MAX: '4', TENANT_CONNECTION_LIMIT: '2' }); ok('lowering the tenant client pool brings 3 instances back inside the limit (3×18 = 54)', p3.total === 54 && p3.ok === true);
    ok('an undeclared database limit is reported (the check cannot protect you without it)', /DB_MAX_CONNECTIONS is not set/.test(CL.connectionPlan({ DATABASE_URL: 'postgresql://u:p@h/d' }).problems.join()));
    ok('a pgbouncer / pooler URL is flagged for customer schemas', CL.connectionPlan({ DATABASE_URL: 'postgresql://u:p@ep-x-pooler.eu.aws.neon.tech/d', DB_MAX_CONNECTIONS: '100' }).pooler === true && CL.connectionPlan({ DATABASE_URL: 'postgresql://u:p@ep-x-pooler.eu.aws.neon.tech/d', TENANT_DATABASE_URL: 'postgresql://u:p@ep-x.eu.aws.neon.tech/d', DB_MAX_CONNECTIONS: '100' }).pooler === false);
    ok('customer clients prefer TENANT_DATABASE_URL, then DIRECT_DATABASE_URL, then DATABASE_URL, and only ever change ?schema=', CL.tenantUrl('ws_aaaaaaaa', 'postgresql://u:p@h/d?x=1').includes('schema=ws_aaaaaaaa') && /schema=ws_aaaaaaaa/.test(CL.tenantUrl('ws_aaaaaaaa', 'postgresql://u:p@h/d')) && !/;|drop/i.test(CL.tenantUrl('ws_aaaaaaaa', 'postgresql://u:p@h/d')));
    let bad = null; try { CL.tenantUrl('ws_a; DROP SCHEMA public', 'postgresql://u:p@h/d'); } catch (e) { bad = e; } ok('a schema name that is not ws_<hex> is refused (no SQL / URL injection)', !!bad); }

  console.log('\n4. Meta OAuth scopes for the trial phase (read-only)');
  { const MA = await imp('../services/metaAuth.js'); process.env.META_APP_ID = '1234567890'; process.env.META_APP_SECRET = 'app-secret'; process.env.META_REDIRECT_URI = 'http://localhost:3000/api/meta/callback'; process.env.META_CONFIG_ID = '999';
    delete process.env.META_OAUTH_SCOPES; const defUrl = MA.buildAuthUrl('state1', { mode: 'classic' }); ok('default scopes include ads_management (a token able to write)', /ads_management/.test(decodeURIComponent(defUrl)));
    process.env.META_OAUTH_SCOPES = 'ads_read,business_management'; const roUrl = decodeURIComponent(MA.buildAuthUrl('state1', { mode: 'classic' })); ok('META_OAUTH_SCOPES=ads_read,business_management → the login asks for read access only (no ads_management)', /ads_read/.test(roUrl) && /business_management/.test(roUrl) && !/ads_management/.test(roUrl), roUrl.slice(0, 200));
    ok('the platform app id + redirect URI are the ONLY identity in the URL (no customer data, no secret)', /client_id=1234567890/.test(roUrl) && !/app-secret/.test(roUrl)); resetEnv(); }

  console.log('\n5. The owner-run check scripts');
  { const run = (script, args = [], env = {}, input = null) => spawnSync(process.execPath, [join(__dirname, script), ...args], { cwd: BACKEND, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 240_000 });
    const tmp = fs.mkdtempSync(join(os.tmpdir(), 'preflight-')); const envFile = (obj) => { const p = join(tmp, `e${Math.random().toString(36).slice(2, 6)}.env`); fs.writeFileSync(p, Object.entries(obj).map(([k, v]) => `${k}=${v}`).join('\n')); return p; };
    const SECRET_JWT = 'j'.repeat(48), SECRET_KEY = 'ab'.repeat(32), OAI = 'sk-PREFLIGHT-SECRET-0001', MKEY = 're_PREFLIGHT_SECRET_0002';
    const base = { NODE_ENV: 'production', MULTI_TENANT: '1', JWT_SECRET: SECRET_JWT, META_TOKEN_ENCRYPTION_KEY: SECRET_KEY, DATABASE_URL: 'postgresql://u:p@ep-x.eu-central-1.aws.neon.tech/db', TENANT_DATABASE_URL: 'postgresql://u:p@ep-x.eu-central-1.aws.neon.tech/db', DB_MAX_CONNECTIONS: '100', OPENAI_API_KEY: OAI, META_APP_ID: '1', META_APP_SECRET: 's', META_REDIRECT_URI: 'https://app.example.com/api/meta/callback', META_CONFIG_ID: '2', META_OAUTH_SCOPES: 'ads_read,business_management', PUBLIC_BASE_URL: 'https://app.example.com', MAIL_PROVIDER: 'outbox', MAX_WORKSPACES: '5' };
    const wipe = { DIRECT_DATABASE_URL: '', MAIL_API_KEY: '', MAIL_FROM: '', TURNSTILE_SECRET: '', OPERATOR_ALLOW_META_WRITES: '', RUN_SCHEDULERS: '', INSTANCES: '', TENANT_CLIENT_MAX: '', TENANT_CONNECTION_LIMIT: '' };
    const good = run('saasPreflight.mjs', [], { ...wipe, DOTENV_CONFIG_PATH: envFile(base), NODE_ENV: 'production', ...base });
    ok('preflight: with production + the outbox mail provider it FAILS (sign-up mail would never be delivered) and says how to fix it', good.status === 1 && /Sign-up mail/.test(good.stdout) && /MAIL_PROVIDER=resend/.test(good.stdout), good.stdout.slice(-300));
    const ready = run('saasPreflight.mjs', [], { ...wipe, ...base, MAIL_PROVIDER: 'resend', MAIL_API_KEY: '', MAIL_FROM: '' });
    ok('preflight: resend without key/sender fails', ready.status === 1 && /MAIL_API_KEY is missing/.test(ready.stdout));
    const noJwt = run('saasPreflight.mjs', [], { ...wipe, ...base, JWT_SECRET: 'short' }); ok('preflight: a short JWT_SECRET fails', noJwt.status === 1 && /JWT_SECRET/.test(noJwt.stdout));
    const pooled = run('saasPreflight.mjs', [], { ...wipe, ...base, TENANT_DATABASE_URL: '', DATABASE_URL: 'postgresql://u:p@ep-x-pooler.eu-central-1.aws.neon.tech/db' }); ok('preflight: customer schemas on a pooler URL fail with the fix', pooled.status === 1 && /DIRECT \(non-pooler\)/.test(pooled.stdout) && /TENANT_DATABASE_URL/.test(pooled.stdout));
    const writes = run('saasPreflight.mjs', [], { ...wipe, ...base, OPERATOR_ALLOW_META_WRITES: 'true' }); ok('preflight: an open deployment write-lock is called out', /OPERATOR_ALLOW_META_WRITES is TRUE/.test(writes.stdout));
    const writeScope = run('saasPreflight.mjs', [], { ...wipe, ...base, META_OAUTH_SCOPES: '' }); ok('preflight: default Meta scopes / login mode able to write are warned about for the trial', /Meta login mode/.test(writeScope.stdout) && /META_LOGIN_MODE=classic/.test(writeScope.stdout));
    const multi = run('saasPreflight.mjs', [], { ...wipe, ...base, INSTANCES: '3', DB_MAX_CONNECTIONS: '100' }); ok('preflight: 3 instances over the connection limit + the scheduler plan are reported', /worst case \d+ connections = 3 instance/.test(multi.stdout) && /RUN_SCHEDULERS=0/.test(multi.stdout), multi.stdout.split('\n').filter((l) => /connections|RUN_SCHEDULERS|instance/.test(l)).join(' | '));
    const all = [good, ready, noJwt, pooled, writes, writeScope, multi].map((r) => r.stdout + r.stderr).join('\n');
    ok('preflight never prints a secret value (JWT / encryption key / OpenAI key)', ![SECRET_JWT, SECRET_KEY, OAI, 'p@ep-x'].some((s) => all.includes(s)));
    const mc = run('mailCheck.mjs', [], { MAIL_PROVIDER: 'resend', MAIL_API_KEY: '', MAIL_FROM: '', NODE_ENV: 'test' }); ok('mailCheck: reports NOT READY with the reason and exits 1', mc.status === 1 && /READY to send\s+: NO/.test(mc.stdout) && /MAIL_API_KEY is missing/.test(mc.stdout));
    const mcSend = run('mailCheck.mjs', ['--send', 'me@example.com'], { MAIL_PROVIDER: 'outbox', NODE_ENV: 'test' }); ok('mailCheck --send refuses to "send" through the development outbox', mcSend.status === 1 && /needs MAIL_PROVIDER=resend/.test(mcSend.stdout));
    const mcKey = run('mailCheck.mjs', [], { MAIL_PROVIDER: 'resend', MAIL_API_KEY: MKEY, MAIL_FROM: '', NODE_ENV: 'test' }); ok('mailCheck never prints the key', !(mcKey.stdout + mcKey.stderr).includes(MKEY));
    const ai = run('realOpenAiCheck.mjs', [], { NODE_ENV: 'test' }); ok('OpenAI central-key check (DRY RUN, no cost): isolated local DB, own limits, call through the gateway, cap refuses before any request, kill switch, no key in rows', ai.status === 0 && /all checks passed/.test(ai.stdout) && !/sk-[A-Za-z0-9]/.test(ai.stdout.replace(/sk-…/g, '')), (ai.stdout + ai.stderr).slice(-400));
    const aiLive = run('realOpenAiCheck.mjs', ['--live'], { OPENAI_API_KEY: '', CONFIRM_REAL_OPENAI: '' }); ok('the LIVE mode refuses without the key, and refuses again without the explicit confirmation', aiLive.status === 1 && /needs OPENAI_API_KEY/.test(aiLive.stderr));
    const aiLive2 = run('realOpenAiCheck.mjs', ['--live'], { OPENAI_API_KEY: 'sk-not-used', CONFIRM_REAL_OPENAI: '' }); ok('…the confirmation is a separate, explicit step (it spends real money)', aiLive2.status === 1 && /CONFIRM_REAL_OPENAI=yes/.test(aiLive2.stderr) && !(aiLive2.stdout + aiLive2.stderr).includes('sk-not-used'));
    const mv = run('metaOAuthVerify.mjs', ['nobody@example.invalid'], { DATABASE_URL: 'postgresql://u:p@ep-prod.neon.tech/db' }); ok('the Meta verification script refuses a non-local database (and never touches the owner workspace)', mv.status === 1 && /not a local database/.test(mv.stderr));
    fs.rmSync(tmp, { recursive: true, force: true }); }

  console.log('\n7. Closed trial: sign-up by invitation only');
  { const SG = await imp('../tenancy/signup.js'); await PLAT.ensurePlatformSchema(); process.env.MAIL_PROVIDER = 'outbox'; process.env.SIGNUP_PER_IP_HOUR = '1000'; process.env.SIGNUP_PER_EMAIL_DAY = '1000'; process.env.SIGNUP_GLOBAL_PER_MIN = '1000';
    const req = (o) => SG.requestSignup({ kind: 'COMPANY', name: 'N', passwordHash: '$2a$12$' + 'x'.repeat(53), dob: '1990-01-01', company: 'Trial Co', ip: '1.2.3.4', baseUrl: 'http://localhost:4200', ...o });
    const code = (r) => r && r.error; const stored = async (e) => (await basePrisma.$queryRawUnsafe('select count(*)::int n from platform.pending_signups where email = $1', e))[0].n;
    delete process.env.SIGNUP_MODE; ok('the default sign-up mode is "invite" (closed)', SG.signupMode() === 'invite');
    const e1 = await req({ email: 'a1@trial.test' }).catch((e) => e); ok('1) no invitation → refused (403 INVITE_REQUIRED) and NOTHING is stored or mailed', code(e1) === 'INVITE_REQUIRED' && e1.status === 403 && (await stored('a1@trial.test')) === 0 && (await PLAT.outboxList('a1@trial.test', 5)).length === 0);
    const e2 = await req({ email: 'a2@trial.test', inviteCode: 'f'.repeat(24) }).catch((e) => e); const e2b = await req({ email: 'a2@trial.test', inviteCode: 'not-a-code' }).catch((e) => e); ok('2) a made-up / malformed code is refused', code(e2) === 'INVITE_REQUIRED' && code(e2b) === 'INVITE_REQUIRED');
    const inv = await PLAT.inviteCreate({ plan: 'PRO', note: 'first friend' }); ok('3) the platform admin creates an invitation: a 24-hex code, shown once, stored only as a hash', /^[a-f0-9]{24}$/.test(inv.code) && !JSON.stringify(await PLAT.inviteList()).includes(inv.code) && !JSON.stringify(await basePrisma.$queryRawUnsafe('select * from platform.invites')).includes(inv.code));
    const ok1 = await req({ email: 'a3@trial.test', inviteCode: inv.code }); const pend = (await basePrisma.$queryRawUnsafe("select * from platform.pending_signups where email = 'a3@trial.test'"))[0];
    ok('4) with a valid invitation the verification mail is sent; the pending row carries the invite HASH and the plan, never the code', !!ok1.message && pend && pend.invite_hash && pend.plan_hint === 'PRO' && !JSON.stringify(pend).includes(inv.code) && (await PLAT.outboxList('a3@trial.test', 5)).length === 1);
    const t3 = /token=([a-f0-9]{64})/.exec((await PLAT.outboxList('a3@trial.test', 1))[0].body)[1];
    // a second person tries the SAME invitation before the first verified
    const ok2 = await req({ email: 'a4@trial.test', inviteCode: inv.code }); const t4 = /token=([a-f0-9]{64})/.exec((await PLAT.outboxList('a4@trial.test', 1))[0].body)[1];
    const [v3, v4] = await Promise.allSettled([SG.verifySignup(t3), SG.verifySignup(t4)]);
    ok('5) one invitation = ONE workspace, even if two people verify at the same moment (atomic claim): exactly one succeeds, the other is refused and creates nothing', [v3.status, v4.status].sort().join() === 'fulfilled,rejected' && (v3.status === 'rejected' ? v3.reason : v4.reason).error === 'INVITE_REQUIRED', JSON.stringify([v3.status, v4.status]));
    const winner = v3.status === 'fulfilled' ? v3.value : v4.value; ok('6) the workspace got the invitation\'s plan (PRO) and the invitation is marked USED by it', winner.workspace.plan === 'PRO' && (await PLAT.inviteList()).find((i) => i.id === inv.id).status === 'USED' && Number((await PLAT.inviteList()).find((i) => i.id === inv.id).used_workspace_id) === winner.workspace.id);
    const e5 = await req({ email: 'a5@trial.test', inviteCode: inv.code }).catch((e) => e); ok('7) a used invitation cannot be used again', code(e5) === 'INVITE_REQUIRED');
    const bound = await PLAT.inviteCreate({ email: 'only@trial.test' }); const e6 = await req({ email: 'other@trial.test', inviteCode: bound.code }).catch((e) => e); const okBound = await req({ email: 'ONLY@trial.test', inviteCode: bound.code }).catch((e) => e);
    ok('8) an invitation bound to an e-mail only works for that address (case-insensitive)', code(e6) === 'INVITE_REQUIRED' && !!okBound.message);
    const rev = await PLAT.inviteCreate({}); await PLAT.inviteRevoke(rev.id); const e7 = await req({ email: 'a6@trial.test', inviteCode: rev.code }).catch((e) => e); ok('9) a revoked invitation is refused', code(e7) === 'INVITE_REQUIRED');
    const old = await PLAT.inviteCreate({}); await basePrisma.$executeRawUnsafe("update platform.invites set expires_at = now() - interval '1 minute' where id = $1", old.id); const e8 = await req({ email: 'a7@trial.test', inviteCode: old.code }).catch((e) => e); ok('10) an expired invitation is refused', code(e8) === 'INVITE_REQUIRED');
    // the invitation is consumed at VERIFY time: revoking between sign-up and verify blocks it
    const late = await PLAT.inviteCreate({}); await req({ email: 'a8@trial.test', inviteCode: late.code }); const t8 = /token=([a-f0-9]{64})/.exec((await PLAT.outboxList('a8@trial.test', 1))[0].body)[1]; await PLAT.inviteRevoke(late.id);
    const v8 = await SG.verifySignup(t8).catch((e) => e); ok('11) revoking an invitation after the sign-up form but before the e-mail link still blocks the workspace', code(v8) === 'INVITE_REQUIRED' && (await PLAT.findWorkspaceIdByEmail('a8@trial.test')) === null);
    process.env.SIGNUP_MODE = 'open'; const open = await req({ email: 'a9@trial.test' }); ok('12) SIGNUP_MODE=open removes the invitation requirement (still e-mail-verified and rate-limited)', !!open.message && SG.signupMode() === 'open'); delete process.env.SIGNUP_MODE;
    ok('13) employees joining an EXISTING workspace with its join code are not blocked by the closed mode', await (async () => { const ws = winner.workspace; const sec = await PLAT.getWorkspaceSecrets(ws.id); const r = await SG.requestSignup({ kind: 'JOIN', name: 'Emp', email: 'emp@trial.test', passwordHash: '$2a$12$' + 'y'.repeat(53), dob: '1995-01-01', joinCode: sec.joinCode, ip: '1.2.3.4', baseUrl: 'http://localhost:4200' }).catch((e) => e); return !!r.message; })());
    createdWs.push(winner.workspace.schema); }

  console.log('\n8. Deployment hard locks: customer automation and Meta writes stay OFF whatever the admin switches say');
  { const F = (features) => ({ isOwner: false, features });
    delete process.env.ALLOW_TENANT_AUTOMATION; delete process.env.ALLOW_TENANT_META_WRITES;
    ok('1) by default a customer workspace can never run automation or write to Meta, even with both admin switches ON', PLAT.featureOn(F({ automation: true, metaWrites: true }), 'automation') === false && PLAT.featureOn(F({ automation: true, metaWrites: true }), 'metaWrites') === false && PLAT.tenantLocks().automation === true && PLAT.tenantLocks().metaWrites === true);
    ok('2) read-only syncs and internal jobs are unaffected by the locks', PLAT.featureOn(F({}), 'sync') === true && PLAT.featureOn(F({}), 'internal') === true);
    const SCH2 = await imp('../tenancy/scheduling.js'); ok('3) the schedulers therefore never treat a customer as eligible for "automation" jobs', SCH2.eligible(F({ automation: true }), 'automation') === false && SCH2.eligible(F({}), 'sync') === true);
    const OPS = await imp('../services/amb/operatorStore.js'); process.env.OPERATOR_ALLOW_META_WRITES = 'true';
    ok('4) even with the deployment write-unlock open AND the admin switch on, a customer\'s Meta writes stay locked', CTX.runInWorkspace({ id: 77, key: 'w_lock', schema: 'ws_aaaaaaaa', isOwner: false, features: { metaWrites: true } }, () => OPS.metaWritesLocked()) === true && OPS.metaWritesLocked() === false);
    process.env.ALLOW_TENANT_META_WRITES = 'true'; ok('5) only the deployment opt-in (ALLOW_TENANT_META_WRITES=true) PLUS the admin switch opens them for that workspace', CTX.runInWorkspace({ id: 77, key: 'w_lock', schema: 'ws_aaaaaaaa', isOwner: false, features: { metaWrites: true } }, () => OPS.metaWritesLocked()) === false && CTX.runInWorkspace({ id: 78, key: 'w_lock2', schema: 'ws_bbbbbbbb', isOwner: false, features: {} }, () => OPS.metaWritesLocked()) === true);
    delete process.env.ALLOW_TENANT_META_WRITES; delete process.env.OPERATOR_ALLOW_META_WRITES;
    ok('6) the platform owner workspace is never affected by these locks', PLAT.featureOn({ isOwner: true, features: {} }, 'automation') === true && PLAT.featureOn({ isOwner: true, features: {} }, 'metaWrites') === true); }

  console.log('\n9. Monitoring: per-workspace error events, scrubbed and de-duplicated');
  { const MON = await imp('../tenancy/monitoring.js'); const EH = await imp('../middleware/errorHandler.js'); const express = (await import('express')).default; const http = await import('node:http');
    const dirty = 'connect failed postgresql://neondb_owner:SuperSecretPw@ep-x.neon.tech/db with key sk-ABCDEF1234567890XYZ and Bearer abcdefghijklmnop1234 token EAAGm0PX4ZCpsBOa1234567890abcdefghij and ' + 'Z'.repeat(60);
    const clean = MON.scrub(dirty); ok('1) scrub removes connection strings, API keys, bearer tokens and long opaque strings', !/SuperSecretPw|ABCDEF1234567890|abcdefghijklmnop|EAAGm0|Z{20}/.test(clean) && /postgres:\/\/…/.test(clean), clean);
    await PLAT.ensurePlatformSchema(); await basePrisma.$executeRawUnsafe("delete from platform.events where kind like 'error.%'");
    const ws = { id: 1, key: 'owner', schema: 'public', isOwner: true };
    MON.recordServerError({ workspace: ws, where: 'GET /api/x', error: new Error(dirty) }); MON.recordServerError({ workspace: ws, where: 'GET /api/x', error: new Error(dirty) }); await new Promise((r) => setTimeout(r, 400));
    let sum = await PLAT.errorSummary(24); ok('2) an error is recorded once per workspace+route+message per 5 minutes (a retry storm cannot flood the log) and carries no secret', sum.total === 1 && sum.rows[0].count === 1 && !/SuperSecretPw|ABCDEF1234567890/.test(JSON.stringify(sum)), JSON.stringify(sum));
    MON.recordServerError({ workspace: { id: 1, key: 'owner' }, where: 'GET /api/y', error: new Error('different') }); await new Promise((r) => setTimeout(r, 300)); sum = await PLAT.errorSummary(24); ok('3) a different route / message is a separate event', sum.total === 2);
    // through the real error handler
    const app = express(); app.get('/boom', (req, res, next) => { req.workspace = { id: 1, key: 'owner' }; next(new Error('handler failure ' + 'sk-LIVEKEY1234567890ABCD')); }); app.use(EH.errorHandler); const srv = http.createServer(app); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const rr = await fetch(`http://127.0.0.1:${srv.address().port}/boom`); const bodyText = await rr.text(); await new Promise((r) => setTimeout(r, 500)); srv.close();
    ok('4) the real error handler answers a generic 500 (no internals) AND records a workspace-tagged event with the key scrubbed', rr.status === 500 && !/LIVEKEY|handler failure/.test(bodyText) && !JSON.stringify(await PLAT.errorSummary(24)).includes('LIVEKEY1234567890ABCD') && (await PLAT.errorSummary(24)).total === 3);
    const health = await MON.healthSnapshot(); ok('5) the health snapshot answers database, scheduler role, pending sign-ups and the error count', health.database.ok === true && typeof health.scheduler.enabled === 'boolean' && health.signups.pending !== null && health.errors.last24h === 3 && !JSON.stringify(health).includes('postgres://') && !/password/i.test(JSON.stringify(health)));
    await basePrisma.$executeRawUnsafe("delete from platform.events where kind like 'error.%'"); }

  console.log('\n6. Fresh-customer guidance (the setup wizard)');
  { const wiz = fs.readFileSync(join(BACKEND, '../js/setup-wizard.js'), 'utf8');
    ok('the wizard sends the customer to the page that really has the Meta ad-account picker (ai-intelligence.html), not a settings page', /ai-intelligence\.html/.test(wiz) && !/settings\.html/.test(wiz));
    ok('after the store is connected the wizard offers the product import (easyorders-catalog-sync.html)', /easyorders-catalog-sync\.html/.test(wiz));
    const notes = fs.readFileSync(join(BACKEND, 'src/routes/notes.js'), 'utf8'); ok('/api/notes without a product id answers 400 (it used to crash with 500 for a fresh workspace)', /VALIDATION_ERROR/.test(notes)); }
} finally {
  for (const s of createdWs) await basePrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${s}" CASCADE`).catch(() => {});
  await basePrisma.$executeRawUnsafe('DROP SCHEMA IF EXISTS platform CASCADE').catch(() => {}); await CL.disconnectAllTenants().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
