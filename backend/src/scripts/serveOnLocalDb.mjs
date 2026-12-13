// Starts the real server on a THROW-AWAY LOCAL PostgreSQL (127.0.0.1, optest_* database) with the UI fixtures — for reviewing screens on localhost without Neon and without production.
//   node src/scripts/serveOnLocalDb.mjs        (login: test-owner@example.invalid / the documented test password in testDb.mjs)
// Safety: the database name must start with optest_ and the host is loopback — _testGuard.js (TEST_DB_TARGET=local) refuses anything else. Meta calls go to a dead loopback port.
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const here = dirname(fileURLToPath(import.meta.url));
const imp = (r) => import(pathToFileURL(join(here, r)).href);
const { ensureLocalPg, ensureBaseDb, cloneDb, dropDb, localUrl } = await imp('./testEnv.mjs');
const NAME = 'optest_ui';
await ensureLocalPg();
await ensureBaseDb({ log: (m) => console.log('[localdb]', m) });
await dropDb(NAME).catch(() => {});
await cloneDb(NAME);
process.env.TEST_DB_TARGET = 'local';
process.env.LOCAL_TEST_DATABASE_URL = localUrl(NAME);
console.log('[localdb] seeding the UI fixtures on', NAME);
await imp('./seedUiFixtures.mjs');
await imp('./serveOnTestDb.js');
