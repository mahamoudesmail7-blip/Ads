// OWNER-RUN ONLY, during a token rotation. A reversible copy of the stored Meta connection (token stays encrypted, same database table). Nothing is sent to Meta.
//   node --use-system-ca tools/metaConnectionBackup.mjs status
//   node --use-system-ca tools/metaConnectionBackup.mjs backup  [--apply] [--replace]
//   node --use-system-ca tools/metaConnectionBackup.mjs restore [--apply]      only helps while the saved token has not been revoked
//   node --use-system-ca tools/metaConnectionBackup.mjs forget  [--apply]      do this once the new connection is proven
// Without --apply nothing is written (a rehearsal).
import { installNoWriteGuard } from '../src/services/security/noWriteGuard.js';
installNoWriteGuard({ permanent: true }); // every write to the network is refused

process.env.MULTI_TENANT = 'false';
await import('dotenv/config');
process.env.MULTI_TENANT = 'false';
const [cmd, ...flags] = process.argv.slice(2);
if (!['status', 'backup', 'restore', 'forget'].includes(cmd)) { console.log('usage: node tools/metaConnectionBackup.mjs status|backup|restore|forget [--apply]'); process.exit(2); }
const R = await import('../src/services/metaRotation.js');
const { prisma } = await import('../src/prisma.js');
const apply = flags.includes('--apply');
try {
  const out = cmd === 'status' ? await R.backupStatus() : cmd === 'backup' ? await R.backupConnection({ apply, replace: flags.includes('--replace') }) : cmd === 'restore' ? await R.restoreConnection({ apply }) : await R.forgetBackup({ apply });
  console.log(JSON.stringify(out, null, 2));
  if (cmd !== 'status' && !apply) console.log('تجربة بس — مفيش حاجة اتكتبت. أضف --apply للتنفيذ.');
} catch (e) { console.log(`❌ ${String(e.message).split('\n').pop().slice(0, 200)}`); process.exitCode = 1; } finally { await prisma.$disconnect(); }
