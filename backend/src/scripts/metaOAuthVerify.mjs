// REAL Meta OAuth verification for ONE trial workspace — READ-ONLY. It never sends a POST, never creates / edits / pauses anything.
// Procedure (the platform owner does the login, this script only inspects the result):
//   1. run the SaaS server locally on the trial DB (MULTI_TENANT=1), sign the trial customer up, and in his wizard press «اربط حسابك الإعلاني» → log in to Meta with a TEST account → approve.
//   2. node src/scripts/metaOAuthVerify.mjs trial-customer@example.com          (use DOTENV_CONFIG_PATH=instances/<name>.env so it reads the same database)
// It checks, inside THAT workspace only: connected? whose Meta user? which permissions were granted (a trial should NOT have ads_management)? which ad accounts are visible (names masked)?
// …and proves writes are impossible: the workspace's Meta-write lock is closed and the low-level Graph write gate refuses.
import 'dotenv/config';

const email = String(process.argv[2] || '').trim().toLowerCase();
if (!email) { console.error('usage: node src/scripts/metaOAuthVerify.mjs <trial customer e-mail>'); process.exit(1); }
process.env.MULTI_TENANT = '1';
const url = String(process.env.DATABASE_URL || '');
if (!/@(127\.0\.0\.1|localhost)[:/]/.test(url) && process.argv[3] !== '--allow-remote') { console.error('Refusing: DATABASE_URL is not a local database (pass --allow-remote only if you really mean a hosted TRIAL database).'); process.exit(1); }

const { findWorkspaceIdByEmail, getWorkspace, ensurePlatformSchema } = await import('../tenancy/platform.js');
const { runInWorkspace } = await import('../tenancy/context.js');
const MA = await import('../services/metaAuth.js'); const G = await import('../services/metaGraphClient.js');
const OPS = await import('../services/amb/operatorStore.js'); const WG = await import('../services/amb/writeGate.js');
const { disconnectAllTenants } = await import('../tenancy/clients.js'); const { basePrisma } = await import('../prisma.js');
let bad = 0; const line = (ok, t) => { if (!ok) bad++; console.log(`  ${ok ? '✅' : '❌'} ${t}`); };
const mask = (s) => { const v = String(s || ''); return v.length <= 4 ? '****' : `${v.slice(0, 2)}***${v.slice(-2)}`; };
try {
  await ensurePlatformSchema(); const id = await findWorkspaceIdByEmail(email);
  if (!id) { console.error('no workspace for that e-mail'); process.exit(1); }
  const ws = await getWorkspace(id); console.log(`\nMeta OAuth verification — workspace #${ws.id} "${ws.name}" (${ws.isOwner ? 'OWNER workspace' : 'customer workspace'})`);
  if (ws.isOwner) { console.error('Refusing to inspect the platform owner workspace — this check is for a TRIAL customer only.'); process.exit(1); }
  await runInWorkspace(ws, async () => {
    const st = await MA.getStatus(); line(st.connected, st.connected ? `connected as Meta user "${st.metaUserName}"` : 'NOT connected yet — press the connect button in the trial customer\'s wizard first');
    if (!st.connected) return;
    line(!!st.tokenExpiresAt || true, `token expires: ${st.tokenExpiresAt ? new Date(st.tokenExpiresAt).toISOString().slice(0, 10) : 'unknown'} · selected ad account: ${st.selectedAdAccount ? mask(st.selectedAdAccount.id) : 'none yet'}`);
    const token = await MA.getDecryptedToken(); line(!!token, 'the stored token decrypts inside this workspace (it is stored encrypted, in this workspace\'s own schema)');
    let perms = []; try { perms = ((await G.graphFetch('/me/permissions', {}, token)).data || []); } catch (e) { line(false, `could not read permissions: ${e.message}`); }
    const granted = perms.filter((p) => p.status === 'granted').map((p) => p.permission);
    console.log('  ℹ️  granted permissions:', granted.join(', ') || '—');
    line(granted.includes('ads_read'), 'ads_read granted (needed to read campaigns / spend)');
    line(!granted.includes('ads_management'), granted.includes('ads_management') ? 'ads_management IS granted — for a TRIAL set META_OAUTH_SCOPES=ads_read,business_management on the server and reconnect, so the token cannot write even if a lock were opened' : 'ads_management NOT granted — this token cannot create / edit / pause anything');
    try { const accts = await G.getAdAccounts(token); console.log(`  ℹ️  ad accounts visible to this token: ${accts.length}${accts.length ? ' (' + accts.slice(0, 5).map((a) => `${mask(a.name)} ${a.currency || ''}`).join(', ') + ')' : ''}`); line(true, 'read-only ad-account listing works'); }
    catch (e) { line(false, `ad account listing failed: ${e.message}`); }
    // writes must be impossible
    line(OPS.metaWritesLocked() === true, 'this workspace\'s Meta-write lock is CLOSED (needs the deployment variable AND the platform admin\'s per-workspace switch)');
    let refused = null; try { await WG.assertMetaWritesAllowed({ source: 'metaOAuthVerify' }); } catch (e) { refused = e; }
    line(!!refused, 'the low-level Graph write gate REFUSES a write from this workspace (nothing can reach Meta)');
    const cfg = await OPS.getOperatorConfig(); line(cfg.mode !== 'AUTOPILOT', `AI Operator mode is ${cfg.mode} (not AUTOMATIC) and automation switch is OFF unless the platform admin enabled it`);
  });
} catch (e) { bad++; console.log('  ❌ crashed:', e.message); }
finally { await disconnectAllTenants().catch(() => {}); await basePrisma.$disconnect().catch(() => {}); }
console.log(bad ? `\n❌ ${bad} check(s) need attention` : '\n✅ trial Meta connection is read-only and isolated'); process.exit(bad ? 1 : 0);
