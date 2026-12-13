// Prepare a SEPARATE installation of the system for a friend / another business owner: its own empty database, its own secrets, nothing shared with the main one.
//
//   node src/scripts/newInstance.mjs local <name> [port]    LOCAL: creates the empty database `inst_<name>` on the local throw-away PostgreSQL (loopback only),
//                                                           applies the schema, and writes backend/instances/<name>.env (git-ignored). Prints the start command.
//   node src/scripts/newInstance.mjs env <name>             PRODUCTION TEMPLATE: prints the environment variables to paste into a NEW Railway service that has its OWN
//                                                           PostgreSQL (random secrets generated here; the DATABASE_URL line is left for the owner to fill in).
//
// Nothing here can touch the main installation: `local` only ever connects to 127.0.0.1 and refuses any other host; `env` prints text and connects to nothing.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const here = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.resolve(here, '../..');
const INSTANCES = path.join(BACKEND, 'instances');
const LOCALPG = path.join(BACKEND, 'tools/localpg/localPg.mjs');

const [mode, rawName, rawPort] = process.argv.slice(2);
const NAME = /^[a-z][a-z0-9]{1,19}$/;
const hex = (n) => randomBytes(n).toString('hex');
const usage = () => { console.error('usage: node src/scripts/newInstance.mjs local <name> [port]  |  env <name>\n  <name> = 2–20 lowercase letters/digits, starting with a letter'); process.exit(1); };
if (!['local', 'env'].includes(mode) || !NAME.test(rawName || '')) usage();

function sharedVars({ port, databaseUrl, nodeEnv }) {
  return [
    ['NODE_ENV', nodeEnv], ...(port ? [['PORT', String(port)]] : []),
    ['DATABASE_URL', databaseUrl],
    ['JWT_SECRET', hex(32)],
    ['META_TOKEN_ENCRYPTION_KEY', hex(32)],
    ['SETUP_CODE', hex(5)], // the first signup must present it — nobody who stumbles on a fresh URL can claim the owner account
    ['DAILY_TASKS_ADMIN_EMAILS', 'nobody@instance.invalid'], // the main installation's default owner e-mail must NOT have special access here (the founding owner always does)
    // ---- left empty ON PURPOSE: each installation uses ITS OWN accounts/keys — never the main installation's ----
    ['OPENAI_API_KEY', ''], ['META_APP_ID', ''], ['META_APP_SECRET', ''], ['META_REDIRECT_URI', ''], ['META_CONFIG_ID', ''],
    // Meta writes stay locked until the owner of this installation deliberately enables them
    ['OPERATOR_ALLOW_META_WRITES', 'false'],
  ];
}
const render = (vars) => vars.map(([k, v]) => `${k}=${v}`).join('\n') + '\n';

if (mode === 'env') {
  const vars = sharedVars({ port: null, databaseUrl: '<PASTE the new Railway PostgreSQL URL here>', nodeEnv: 'production' });
  console.log(`# ===== environment for the NEW service "${rawName}" (its own database — never the main one) =====\n` + render(vars));
  console.log('# After the first deploy the owner opens the site, creates the owner account (needs SETUP_CODE) and connects Meta + Easy Orders from inside the system.');
  process.exit(0);
}

// ---- local ----
const port = Number(rawPort || 4100);
if (!Number.isInteger(port) || port < 1024 || port > 65535) usage();
const { PORT: PGPORT, USER, PASSWORD, isUp, pgModuleUrl } = await import(pathToFileURL(LOCALPG).href);
if (!(await isUp())) {
  const child = spawn(process.execPath, [LOCALPG, 'serve'], { cwd: BACKEND, detached: true, stdio: 'ignore', windowsHide: true }); child.unref();
  for (let i = 0; i < 180 && !(await isUp()); i++) await sleep(500);
  if (!(await isUp())) { console.error('local PostgreSQL did not start'); process.exit(1); }
}
const dbName = `inst_${rawName}`;
const url = `postgresql://${USER}:${PASSWORD}@127.0.0.1:${PGPORT}/${dbName}?connection_limit=10&pool_timeout=30&connect_timeout=15`;
if (!/@127\.0\.0\.1:/.test(url)) { console.error('refusing: not a loopback database'); process.exit(1); }
const pg = (await import(pgModuleUrl())).default;
const admin = new pg.Client({ host: '127.0.0.1', port: PGPORT, user: USER, password: PASSWORD, database: 'postgres' });
await admin.connect();
try {
  if ((await admin.query('select 1 from pg_database where datname = $1', [dbName])).rowCount === 0) { await admin.query(`CREATE DATABASE "${dbName}"`); console.log(`created empty database ${dbName}`); }
  else console.log(`database ${dbName} already exists — keeping its data`);
} finally { await admin.end(); }

const r = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['prisma', 'db', 'push', '--skip-generate'], { cwd: BACKEND, env: { ...process.env, DATABASE_URL: url }, stdio: 'inherit', shell: process.platform === 'win32' });
if (r.status !== 0) { console.error('schema push failed'); process.exit(1); }

fs.mkdirSync(INSTANCES, { recursive: true });
const file = path.join(INSTANCES, `${rawName}.env`);
if (fs.existsSync(file)) console.log(`${file} already exists — keeping it (secrets unchanged)`);
else {
  const vars = sharedVars({ port, databaseUrl: url, nodeEnv: 'development' });
  // LOCAL ONLY: blank every variable the main installation's backend/.env defines (its OpenAI / Easy Orders / Meta / Anthropic … keys), so this instance can never run with the owner's real accounts by accident.
  try {
    const have = new Set(vars.map(([k]) => k));
    for (const line of fs.readFileSync(path.join(BACKEND, '.env'), 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(line);
      if (m && !have.has(m[1])) { vars.push([m[1], '']); have.add(m[1]); }
    }
  } catch { /* no main .env to blank */ }
  fs.writeFileSync(file, render(vars)); console.log(`wrote ${file}`);
}
console.log(`\nstart it:\n  cd backend && DOTENV_CONFIG_PATH=instances/${rawName}.env node src/server.js\nthen open http://localhost:${port}/register.html (the first account becomes the owner; SETUP_CODE is in ${path.relative(BACKEND, file)})`);
