// RESTORE-TEST of a logical backup (backups/prod-*.json.gz) into a THROW-AWAY LOCAL database, with a row-by-row verification.
//   node src/scripts/restoreBackupToLocal.mjs backups/prod-2026-11-14-1455.json.gz [--db inst_restore] [--keep]
// Proves the backup is restorable: it rebuilds the schema (prisma db push) in a LOCAL database (loopback only — refuses anything else), loads every row, then re-reads the restored
// database and compares, per table, the row count AND an order-independent SHA-256 over every row's full content (dates, bytes, JSON text) against the same hash computed straight
// from the backup file. Nothing is ever written to production; this script never reads production at all — only the backup file.
// With --sanitize it additionally blanks every stored credential in the LOCAL copy (Meta / TikTok tokens, Easy Orders keys, password hashes) so a server started on the copy can never
// call an external service with real credentials.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const args = process.argv.slice(2); const file = args.find((a) => !a.startsWith('--') && a !== args[args.indexOf('--db') + 1]) || '';
const dbName = args.includes('--db') ? args[args.indexOf('--db') + 1] : 'inst_restore'; const keep = args.includes('--keep'); const sanitize = args.includes('--sanitize');
if (!file || !fs.existsSync(file)) { console.error('usage: node src/scripts/restoreBackupToLocal.mjs <backup.json.gz> [--db inst_restore] [--keep] [--sanitize]'); process.exit(1); }
if (!/^inst_[a-z0-9_]+$/.test(dbName)) { console.error('the target database name must be inst_<letters/digits/_>'); process.exit(1); }
const here = path.dirname(fileURLToPath(import.meta.url)); const BACKEND = path.resolve(here, '../..');
const { PORT: PGPORT, USER, PASSWORD, isUp, pgModuleUrl } = await import(pathToFileURL(path.join(BACKEND, 'tools/localpg/localPg.mjs')).href);
if (!(await isUp())) { const c = spawn(process.execPath, [path.join(BACKEND, 'tools/localpg/localPg.mjs'), 'serve'], { cwd: BACKEND, detached: true, stdio: 'ignore', windowsHide: true }); c.unref(); for (let i = 0; i < 180 && !(await isUp()); i++) await sleep(500); }
const pg = (await import(await pgModuleUrl())).default; let admin = null;
for (let i = 0; i < 40 && !admin; i++) { const c = new pg.Client({ host: '127.0.0.1', port: PGPORT, user: USER, password: PASSWORD, database: 'postgres' }); try { await c.connect(); admin = c; } catch { await c.end().catch(() => {}); await sleep(1000); } }
if (!admin) { console.error('local PostgreSQL is not accepting connections'); process.exit(1); }
await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${dbName}`);
const url = `postgresql://${USER}:${PASSWORD}@127.0.0.1:${PGPORT}/${dbName}?connection_limit=1&pool_timeout=300`; // ONE connection: the FK-trigger switch below is per session
const push = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['prisma', 'db', 'push', '--skip-generate'], { cwd: BACKEND, env: { ...process.env, DATABASE_URL: url }, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', shell: process.platform === 'win32' });
if (push.status !== 0) { console.error('schema push failed:', String(push.stderr).slice(-300)); process.exit(1); }
process.env.DATABASE_URL = url; delete process.env.DIRECT_DATABASE_URL; delete process.env.TENANT_DATABASE_URL;
const { PrismaClient } = await import('@prisma/client'); const db = new PrismaClient({ datasources: { db: { url } }, log: [] });

// ---- normalisation shared by the backup side and the restored side ----
const isBuf = (v) => v && typeof v === 'object' && ((v.type === 'Buffer' && Array.isArray(v.data)) || v instanceof Uint8Array);
const norm = (v) => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return 'b64:' + Buffer.from(v).toString('base64');
  if (typeof v === 'object' && v.type === 'Buffer' && Array.isArray(v.data)) return 'b64:' + Buffer.from(v.data).toString('base64');
  if (typeof v === 'object' && !Array.isArray(v)) { const keys = Object.keys(v); if (keys.length && keys.every((k) => /^\d+$/.test(k))) return 'b64:' + Buffer.from(Object.values(v)).toString('base64'); const o = {}; for (const k of keys.sort()) o[k] = norm(v[k]); return o; }
  if (Array.isArray(v)) return v.map(norm);
  return v;
};
const rowHash = (row) => crypto.createHash('sha256').update(JSON.stringify(norm(row))).digest();
const xor = (acc, h) => { for (let i = 0; i < acc.length; i++) acc[i] ^= h[i]; };
const toPrisma = (row) => { const o = {}; for (const [k, v] of Object.entries(row)) o[k] = isBuf(v) || (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length && Object.keys(v).every((x) => /^\d+$/.test(x))) ? Buffer.from(Array.isArray(v?.data) ? v.data : Object.values(v)) : v; return o; };

const t0 = Date.now(); const fromBackup = {}; let meta = null; let rows = 0;
await db.$executeRawUnsafe('SET session_replication_role = replica'); // the backup is consistent as a whole: load tables in any order, no FK trigger noise (restored afterwards by closing the session)
const rl = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });
let batch = []; let batchModel = null; const flush = async () => { if (!batch.length) return; await db[batchModel].createMany({ data: batch.map(toPrisma) }); batch = []; };
for await (const line of rl) {
  if (!line) continue; const o = JSON.parse(line);
  if (o.type === 'meta') { meta = o; continue; } if (o.type === 'end') continue; if (o.type !== 'row') continue;
  const m = o.model; const st = fromBackup[m] || (fromBackup[m] = { count: 0, hash: Buffer.alloc(32) }); st.count++; xor(st.hash, rowHash(o.data)); rows++;
  if (batchModel !== m) { await flush(); batchModel = m; }
  batch.push(o.data); if (batch.length >= 500) await flush();
  if (rows % 100000 === 0) console.log(`  loaded ${rows.toLocaleString('en-US')} rows…`);
}
await flush();
console.log(`loaded ${rows.toLocaleString('en-US')} rows from the backup in ${Math.round((Date.now() - t0) / 1000)} s — verifying…`);

// sequences: the next insert must not collide with a restored id
const serial = await db.$queryRawUnsafe("select c.table_name, c.column_name from information_schema.columns c where c.table_schema = 'public' and c.column_default like 'nextval%'");
for (const s of serial) await db.$executeRawUnsafe(`select setval(pg_get_serial_sequence('"${s.table_name}"', '${s.column_name}'), greatest(coalesce((select max("${s.column_name}") from "${s.table_name}"), 1), 1))`).catch(() => {});

// ---- verify: every model, count + content hash, restored side recomputed from the database itself ----
const models = (meta?.models || Object.keys(fromBackup)); const report = []; let bad = 0;
for (const m of models) {
  const expected = fromBackup[m] || { count: 0, hash: Buffer.alloc(32) }; const hash = Buffer.alloc(32); let count = 0; let cursor;
  for (;;) {
    const page = await db[m].findMany({ take: 2000, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}), orderBy: { id: 'asc' } }).catch(async () => db[m].findMany());
    if (!page.length) break; for (const r of page) { xor(hash, rowHash(r)); count++; }
    if (page.length < 2000 || page[page.length - 1]?.id === undefined) break; cursor = page[page.length - 1].id;
  }
  const ok = count === expected.count && hash.equals(expected.hash); if (!ok) bad++;
  report.push({ model: m, backupRows: expected.count, restoredRows: count, identical: ok });
  if (!ok) console.log(`  ❌ ${m}: backup ${expected.count} rows / restored ${count} rows${count === expected.count ? ' — content differs' : ''}`);
}
const manifestPath = file.replace(/\.json\.gz$/, '.manifest.json'); let manifestOk = null;
try { const man = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); manifestOk = models.every((m) => (man.rowCountsByTable?.[m] ?? 0) === (fromBackup[m]?.count ?? 0)); } catch { /* no manifest next to the file */ }
const shaFile = file.replace(/\.json\.gz$/, '.sha256'); let shaOk = null;
try { const want = fs.readFileSync(shaFile, 'utf8').split(/\s+/)[0]; shaOk = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') === want; } catch { /* none */ }
const total = report.reduce((t, r) => t + r.restoredRows, 0);
console.log(`\nRestore verification of ${path.basename(file)}`);
console.log(`  tables: ${models.length} · rows restored: ${total.toLocaleString('en-US')} · tables identical (count + full-content hash): ${report.filter((r) => r.identical).length}/${models.length}`);
console.log(`  backup file checksum (sha256) matches its .sha256 file: ${shaOk === null ? 'n/a' : shaOk ? 'YES' : 'NO ❌'} · row counts match the manifest: ${manifestOk === null ? 'n/a' : manifestOk ? 'YES' : 'NO ❌'}`);
if (sanitize) {
  await db.$executeRawUnsafe("update meta_connections set access_token_enc = null, status = 'DISCONNECTED'"); await db.$executeRawUnsafe("update users set password_hash = 'RESTORED-COPY-NO-LOGIN'");
  await db.$executeRawUnsafe("update settings set data = regexp_replace(data, '\"(enc|secretEnc|token|accessToken)\"\\s*:\\s*\"[^\"]*\"', '\"\\1\":\"\"', 'g') where id <> 'default' and data ~ '(enc|secretEnc|accessToken)'");
  await db.$executeRawUnsafe("delete from settings where id in ('eo:stores')"); console.log('  sanitized the LOCAL copy: Meta tokens, password hashes and stored credentials blanked');
}
fs.mkdirSync(path.join(BACKEND, 'backups'), { recursive: true });
const out = path.join(BACKEND, 'backups', `restore-verify-${path.basename(file).replace(/\.json\.gz$/, '')}.json`);
fs.writeFileSync(out, JSON.stringify({ verifiedAtUtc: new Date().toISOString(), backup: path.basename(file), restoredDatabase: keep ? dbName : '(dropped)', tables: models.length, rows: total, allTablesIdentical: bad === 0, shaOk, manifestOk, perTable: report }, null, 1));
await db.$disconnect(); if (!keep) await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch(() => {}); await admin.end();
console.log(bad === 0 && shaOk !== false && manifestOk !== false ? `\n✅ the backup is fully restorable and byte-for-byte identical in content (${keep ? 'copy kept in local database ' + dbName : 'local copy dropped'})` : `\n❌ ${bad} table(s) differ — do NOT rely on this backup`);
process.exit(bad === 0 ? 0 : 1);
