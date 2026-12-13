// 🔑 Token rotation safety net — the no-write guard, the connection check (reads only) and the reversible copy of the stored connection. LOCAL Meta mock + isolated test database.
//   node src/scripts/runTests.mjs metaRotationTest
import './_testGuard.js';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const imp = (rel) => import(pathToFileURL(join(__dirname, rel)).href);
let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => { if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ' — ' + String(detail).slice(0, 500) : ''}`); } };
const throws = async (fn) => { try { await fn(); return false; } catch (e) { return e.status === 409; } };

const { startMetaReadMock, IDS } = await imp('../../tools/metaReadMock.mjs');
const mock = await startMetaReadMock();
process.env.META_GRAPH_MOCK = '1'; process.env.META_GRAPH_MOCK_URL = mock.url; process.env.OPERATOR_ALLOW_META_WRITES = 'true'; // writes unlocked on purpose (loopback mock only): the guard must still stop them
const { prisma } = await imp('../prisma.js');
const { encrypt } = await imp('../services/metaCrypto.js');
const MA = await imp('../services/metaAuth.js');
const MC = await imp('../services/metaGraphClient.js');
const R = await imp('../services/metaRotation.js');
const G = await imp('../services/security/noWriteGuard.js');

let prev = null;
try {
  prev = await prisma.metaConnection.findUnique({ where: { id: 'default' } });
  await prisma.metaConnection.deleteMany({ where: { id: 'backup' } });
  const conn = { status: 'CONNECTED', access_token_enc: encrypt('old-token'), token_expires_at: null, meta_user_id: '100000000000001', selected_ad_account_id: IDS.account, selected_ad_account_name: 'Mock' };
  await prisma.metaConnection.upsert({ where: { id: 'default' }, create: { id: 'default', connected_by_id: 1, ...conn }, update: conn });

  console.log('1. The tools can send no write at all, even with the write lock open');
  const realFetch = globalThis.fetch; const undo = G.installNoWriteGuard();
  try {
    const attempts = { publish: () => MC.setEntityStatus('t', '123456', 'ACTIVE'), budget: () => MC.setEntityBudget('t', '123456', { dailyBudgetMinor: 100 }), schedule: () => MC.setAdSetSchedule('t', '123456', { startTime: '2027-01-01T00:00:00+0200' }), campaign: () => MC.createCampaign('t', IDS.account, { name: 'x' }), adSet: () => MC.createAdSet('t', IDS.account, { name: 'x' }), ad: () => MC.createAd('t', IDS.account, { name: 'x' }), creative: () => MC.createAdCreative('t', IDS.account, { name: 'x' }), image: () => MC.uploadAdImageBuffer('t', IDS.account, Buffer.from('x')), video: () => MC.uploadAdVideoFromUrl('t', IDS.account, 'https://example.invalid/v.mp4'), raw: () => MC.graphPost('/123456', { status: 'DELETED' }, 't') };
    const leaked = [];
    for (const [name, fn] of Object.entries(attempts)) { try { await fn(); leaked.push(name); } catch (e) { if (!e.guard) leaked.push(`${name}: ${e.message}`); } }
    ok(`status, budget, schedule, campaign, ad set, ad, creative and upload writes (${Object.keys(attempts).length}) are all stopped`, !leaked.length && mock.writes.length === 0, JSON.stringify(leaked));
    const tricks = [[`${mock.url}/v21.0/1`, { method: 'DELETE' }], [`${mock.url}/v21.0/1?method=delete`, {}], [`${mock.url}/v21.0/1`, { headers: { 'X-HTTP-Method-Override': 'DELETE' } }], [`${mock.url}/v21.0/1`, { body: 'x' }], [new Request(`${mock.url}/v21.0/1`, { method: 'POST', body: 'x' }), undefined]];
    const through = []; for (const [u, i] of tricks) { try { await globalThis.fetch(u, i); through.push(String(u.url || u)); } catch (e) { if (!e.guard) through.push(`${u.url || u}: ${e.message}`); } }
    ok('disguised writes are stopped too (method override, a read with a body, a Request object)', !through.length && mock.writes.length === 0, JSON.stringify(through));
  } finally { undo(); }
  ok('the guard is gone afterwards', globalThis.fetch === realFetch);
  const probe = spawnSync(process.execPath, ['--input-type=module', '-e', `import { installNoWriteGuard } from ${JSON.stringify(pathToFileURL(join(__dirname, '../services/security/noWriteGuard.js')).href)}; installNoWriteGuard({ permanent: true }); let replaced = false; try { globalThis.fetch = () => 1; replaced = globalThis.fetch.readsOnly !== true; } catch {} try { Object.defineProperty(globalThis, 'fetch', { value: () => 1 }); replaced = true; } catch {} process.stdout.write(String(replaced));`], { encoding: 'utf8' });
  ok('once permanent, the guard cannot be replaced in that process', probe.stdout === 'false', probe.stdout + probe.stderr);
  const tools = ['metaConnectionCheck.mjs', 'metaConnectionBackup.mjs'].map((f) => readFileSync(join(__dirname, '../../tools', f), 'utf8'));
  ok('both rotation tools install it permanently, before anything else is loaded', tools.every((t) => t.indexOf('installNoWriteGuard({ permanent: true });') > 0 && t.indexOf('installNoWriteGuard({ permanent: true });') < t.indexOf("await import('dotenv/config')") && (t.match(/^import .*$/gm) || []).every((l) => l.includes('noWriteGuard.js'))));

  console.log('\n2. What a connection reaches (reads only)');
  const off = G.installNoWriteGuard();
  let base;
  try { base = await R.connectionFacts('old-token', { pixelId: IDS.pixel }); } finally { off(); }
  ok('token validity, scopes, ad accounts, pages and pixel are read with GET only', base.token.isValid && base.token.scopes.includes('ads_management') && base.adAccounts.length === 2 && base.pages.length === 1 && base.pixel.id === IDS.pixel && mock.writes.length === 0, JSON.stringify(base).slice(0, 400));
  ok('no token is part of the saved facts', !JSON.stringify(base).includes('old-token'));
  ok('the same connection compares clean', R.compareFacts(base, await R.connectionFacts('new-token', { pixelId: IDS.pixel })).ok);
  mock.config.adAccounts = [IDS.account]; mock.config.deny = ['pages_manage_ads'];
  const less = R.compareFacts(base, await R.connectionFacts('new-token', { pixelId: IDS.pixel }));
  ok('a new login that lost an ad account or a permission is refused', !less.ok && less.problems.some((p) => /act_222/.test(p)) && less.problems.some((p) => /pages_manage_ads/.test(p)), JSON.stringify(less));
  mock.config.adAccounts = null; mock.config.deny = []; mock.config.invalidToken = true;
  ok('an invalid token is refused', !R.compareFacts(base, await R.connectionFacts('x', { pixelId: IDS.pixel })).ok);
  mock.config.invalidToken = false; mock.config.failOnce = 'GET /me/accounts';
  const unread = await R.connectionFacts('new-token', { pixelId: IDS.pixel });
  ok('a part that cannot be read is «unreadable», never «none»', unread.pages === null && !!unread.unreadable.pages && !R.compareFacts(base, unread).ok);

  console.log('\n3. Reversible copy of the stored connection');
  ok('a rehearsal writes nothing', (await R.backupConnection()).applied === false && (await prisma.metaConnection.findUnique({ where: { id: 'backup' } })) === null);
  ok('restore without a copy is refused', await throws(() => R.restoreConnection({ apply: true })));
  await R.backupConnection({ apply: true });
  ok('the copy keeps the token encrypted and does not change the connection in use', (await prisma.metaConnection.findUnique({ where: { id: 'backup' } })).access_token_enc !== 'old-token' && (await MA.getDecryptedToken()) === 'old-token' && (await R.backupStatus()).sameToken === true);
  ok('a second copy never silently replaces the first', await throws(() => R.backupConnection({ apply: true })));
  const before = (await prisma.metaConnection.findUnique({ where: { id: 'default' } })).access_token_enc;
  await prisma.metaConnection.update({ where: { id: 'default' }, data: { access_token_enc: encrypt('old-token') } }); // a new login that handed back the SAME token
  ok('a reconnect that returned the same token is reported as the same (the leaked one would still be in use)', (await prisma.metaConnection.findUnique({ where: { id: 'default' } })).access_token_enc !== before && (await R.backupStatus()).sameToken === true);
  await prisma.metaConnection.update({ where: { id: 'default' }, data: { access_token_enc: encrypt('new-token'), selected_ad_account_id: 'act_222' } }); // what a reconnect does
  ok('after a reconnect the system uses the new token and the copy still holds the old one', (await MA.getDecryptedToken()) === 'new-token' && (await R.backupStatus()).sameToken === false);
  await R.restoreConnection({ apply: true });
  ok('restore puts the old connection back, with its selected account', (await MA.getDecryptedToken()) === 'old-token' && (await MA.getConnection()).selected_ad_account_id === IDS.account);
  ok('no result ever carries a token', !JSON.stringify([await R.backupStatus(), await R.restoreConnection(), await R.forgetBackup()]).match(/old-token|new-token|access_token/));
  await R.forgetBackup({ apply: true });
  ok('forgetting removes only the copy', (await prisma.metaConnection.findUnique({ where: { id: 'backup' } })) === null && (await MA.getDecryptedToken()) === 'old-token');
  ok('nothing was ever written to Meta', mock.writes.length === 0);
} catch (e) { fail++; console.log('  ✗ crashed', e.stack?.slice(0, 1200) || e.message); }
finally {
  await prisma.metaConnection.deleteMany({ where: { id: 'backup' } }).catch(() => {});
  if (prev) await prisma.metaConnection.update({ where: { id: 'default' }, data: { status: prev.status, access_token_enc: prev.access_token_enc, selected_ad_account_id: prev.selected_ad_account_id, selected_ad_account_name: prev.selected_ad_account_name, token_expires_at: prev.token_expires_at, meta_user_id: prev.meta_user_id } }).catch(() => {});
  else await prisma.metaConnection.deleteMany({ where: { id: 'default' } }).catch(() => {});
  await mock.close(); await prisma.$disconnect();
}
console.log(`\n${fail ? '❌' : '✅'} metaRotationTest: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
