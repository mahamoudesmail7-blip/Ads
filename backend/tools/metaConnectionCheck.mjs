// READ-ONLY check of a Meta connection, before and after a token change. No write can leave this process.
//   node --use-system-ca tools/metaConnectionCheck.mjs save    ../docs/meta-baseline.json     what the stored connection reaches now
//   node --use-system-ca tools/metaConnectionCheck.mjs compare ../docs/meta-baseline.json     the stored connection now vs that file
// Option: --pixel=<id> (default: the store's pixel).
// To test ANOTHER token before relying on it, put it in META_CANDIDATE_TOKEN in your own terminal: it is used for these reads only, never stored, never printed.
import { installNoWriteGuard } from '../src/services/security/noWriteGuard.js';
installNoWriteGuard({ permanent: true });

process.env.MULTI_TENANT = 'false';
await import('dotenv/config');
process.env.MULTI_TENANT = 'false';
const redact = (s) => String(s).replace(/EAA[A-Za-z0-9]{20,}/g, '<token>').replace(/(access_token|input_token)=[^&\s"']+/g, '$1=<redacted>');
for (const k of ['stdout', 'stderr']) { const w = process[k].write.bind(process[k]); process[k].write = (c, ...r) => w(redact(c), ...r); }

const args = process.argv.slice(2); const [mode, file] = args.filter((a) => !a.startsWith('--'));
if (!['save', 'compare'].includes(mode) || !file) { console.log('usage: node tools/metaConnectionCheck.mjs save|compare <file.json>'); process.exit(2); }
const pixelId = args.find((a) => a.startsWith('--pixel='))?.slice(8) || '2880059225530931';
const fs = await import('node:fs');
const { connectionFacts, compareFacts } = await import('../src/services/metaRotation.js');
const { getDecryptedToken } = await import('../src/services/metaAuth.js');
const { prisma } = await import('../src/prisma.js');
try {
  const candidate = (process.env.META_CANDIDATE_TOKEN || '').trim();
  const facts = await connectionFacts(candidate || await getDecryptedToken(), { pixelId });
  console.log(candidate ? 'المفتاح المرشّح (META_CANDIDATE_TOKEN)' : 'المفتاح المتخزن في السيستم');
  console.log(`صالح: ${facts.token?.isValid} · نوع: ${facts.token?.type} · حسابات: ${facts.adAccounts?.length ?? '—'} · صفحات: ${facts.pages?.length ?? '—'}`);
  for (const [k, v] of Object.entries(facts.unreadable)) console.log(`تعذّرت قراءة ${k}: ${v}`);
  if (mode === 'save') {
    if (!facts.token?.isValid || !facts.adAccounts) { console.log('❌ مش هحفظ أساس ناقص.'); process.exitCode = 1; }
    else { fs.writeFileSync(file, JSON.stringify(facts, null, 2)); console.log(`✅ اتحفظ الأساس في ${file}`); }
  } else {
    const r = compareFacts(JSON.parse(fs.readFileSync(file, 'utf8')), facts);
    for (const n of r.notes) console.log(`• ${n}`);
    for (const p of r.problems) console.log(`✗ ${p}`);
    console.log(r.ok ? '✅ مفيش حاجة ناقصة مقارنة بالأساس.' : '❌ فيه نقص — متكملش، وارجّع النسخة المحفوظة لو لسه صالحة.');
    process.exitCode = r.ok ? 0 : 1;
  }
} catch (e) { console.log(`❌ ${redact(e.message).split('\n').pop().slice(0, 200)}`); process.exitCode = 1; } finally { await prisma.$disconnect(); }
