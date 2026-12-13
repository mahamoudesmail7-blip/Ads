// MULTI-TENANT — create / drop a tenant's Postgres schema. The table definitions come from prisma/tenant_schema.sql (generated from prisma/schema.prisma by
// src/scripts/genTenantSchema.mjs); a hash in its first line makes provisioning REFUSE to run from a stale file (a new customer must never get an old schema).
// One round trip: a single DO block creates the schema, points search_path at it (transaction-local) and executes the whole definition — all-or-nothing.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { basePrisma } from '../prisma.js';
import { isValidTenantSchema } from './clients.js';

const BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DDL_FILE = path.join(BACKEND, 'prisma/tenant_schema.sql');
const SCHEMA_FILE = path.join(BACKEND, 'prisma/schema.prisma');
const currentHash = () => crypto.createHash('sha256').update(fs.readFileSync(SCHEMA_FILE)).digest('hex').slice(0, 16);

let ddlCache = null;
export function tenantDdl() {
  if (ddlCache) return ddlCache;
  const text = fs.readFileSync(DDL_FILE, 'utf8');
  const m = /^-- schema-sha256: ([a-f0-9]{16})/.exec(text);
  if (!m) throw new Error('prisma/tenant_schema.sql has no hash header — run: node src/scripts/genTenantSchema.mjs');
  if (m[1] !== currentHash()) throw new Error('prisma/tenant_schema.sql is OUT OF DATE (prisma/schema.prisma changed) — run: node src/scripts/genTenantSchema.mjs');
  if (text.includes('$prov$') || text.includes('$ddl$')) throw new Error('tenant DDL contains a reserved dollar-quote tag');
  ddlCache = text; return text;
}
export const tenantDdlIsFresh = () => { try { tenantDdl(); return true; } catch { return false; } };

export async function provisionWorkspaceSchema(schema) {
  if (!isValidTenantSchema(schema)) throw new Error(`invalid tenant schema name: ${schema}`); // the only value ever interpolated into SQL below — whitelisted by regex
  const ddl = tenantDdl();
  await basePrisma.$executeRawUnsafe(`DO $prov$ BEGIN CREATE SCHEMA ${schema}; PERFORM set_config('search_path', '${schema}', true); EXECUTE $ddl$${ddl}$ddl$; END $prov$`);
}
export async function dropWorkspaceSchema(schema) {
  if (!isValidTenantSchema(schema)) throw new Error(`invalid tenant schema name: ${schema}`);
  await basePrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
}
export async function schemaExists(schema) {
  if (!isValidTenantSchema(schema)) return false;
  const r = await basePrisma.$queryRawUnsafe('SELECT 1 FROM information_schema.schemata WHERE schema_name = $1', schema); return r.length > 0;
}
