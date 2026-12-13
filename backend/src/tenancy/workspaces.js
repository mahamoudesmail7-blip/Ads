// MULTI-TENANT — creating a customer's workspace (self-service sign-up) and adding people to it. Everything a new customer gets is EMPTY: no products, orders,
// ad accounts, stores or keys of anyone else, and nothing is inherited from the platform owner's environment.
import { prisma } from '../prisma.js';
import { logger } from '../logger.js';
import { runInWorkspace } from './context.js';
import {
  createWorkspaceRow, setWorkspaceStatus, deleteWorkspaceRow, toContext, getWorkspaceRow, findWorkspaceIdByEmail, mapEmail, unmapEmail, recordEvent, ensurePlatformSchema,
} from './platform.js';
import { provisionWorkspaceSchema, dropWorkspaceSchema } from './provision.js';
import { disconnectTenant } from './clients.js';

const fail = (message, status = 400, error = 'BAD_REQUEST') => Object.assign(new Error(message), { status, error });
export const maxWorkspaces = () => Math.max(1, Number(process.env.MAX_WORKSPACES) || 200);

async function countWorkspaces() {
  const { basePrisma } = await import('../prisma.js');
  const r = await basePrisma.$queryRawUnsafe('SELECT count(*)::int n FROM platform.workspaces WHERE is_owner_ws = false'); return r[0].n;
}

/** Self-service sign-up: a new workspace (own schema) + its owner account. Throws {status,error,message} for the caller to relay. */
export async function signupWorkspace({ companyName, name, email, passwordHash, dateOfBirth, plan = 'FREE' }) {
  await ensurePlatformSchema();
  const mail = String(email).trim().toLowerCase();
  if (await findWorkspaceIdByEmail(mail)) throw fail('الإيميل ده مسجّل قبل كده — سجّل دخول بدل ما تعمل حساب جديد.', 409, 'EMAIL_TAKEN');
  if ((await countWorkspaces()) >= maxWorkspaces()) throw fail('التسجيل متوقف مؤقتًا — تواصل مع إدارة المنصة.', 503, 'SIGNUP_CLOSED');
  const row = await createWorkspaceRow({ name: companyName, plan });
  let ctx = null;
  try {
    await provisionWorkspaceSchema(row.schema_name);
    await setWorkspaceStatus(row.id, 'ACTIVE');
    ctx = toContext({ ...row, status: 'ACTIVE' });
    const owner = await runInWorkspace(ctx, () => prisma.user.create({ data: { email: mail, name, date_of_birth: dateOfBirth || null, role: 'ADMIN', status: 'ACTIVE', is_owner: true, permissions: '{}', password_hash: passwordHash } }));
    if (!(await mapEmail(mail, row.id))) throw fail('الإيميل ده اتسجّل في نفس اللحظة — جرّب تسجّل دخول.', 409, 'EMAIL_TAKEN');
    await recordEvent(row.id, 'workspace.created', `تم إنشاء مساحة عمل «${companyName}»`, { meta: { plan } });
    return { workspace: ctx, user: owner };
  } catch (e) {
    // all-or-nothing: no half-created customer is left behind
    await disconnectTenant(row.schema_name).catch(() => {});
    await dropWorkspaceSchema(row.schema_name).catch(() => {});
    await unmapEmail(mail, row.id).catch(() => {});
    await deleteWorkspaceRow(row.id).catch(() => {});
    logger.error('WORKSPACE_SIGNUP_FAILED', { message: e.message });
    throw e;
  }
}

/** Employee signs up with the workspace's join code: PENDING until that workspace's owner approves (same approval screen as always). */
export async function joinWorkspace({ ctx, name, email, passwordHash, dateOfBirth }) {
  const mail = String(email).trim().toLowerCase();
  if (await findWorkspaceIdByEmail(mail)) throw fail('الإيميل ده مسجّل قبل كده.', 409, 'EMAIL_TAKEN');
  return runInWorkspace(ctx, async () => {
    const total = await prisma.user.count();
    const max = ctx.limits?.maxUsers;
    if (max != null && total >= max) throw fail(`وصلت للحد الأقصى لعدد المستخدمين في باقتك (${max}).`, 403, 'PLAN_LIMIT');
    const u = await prisma.user.create({ data: { email: mail, name, date_of_birth: dateOfBirth || null, role: 'EMPLOYEE', status: 'PENDING', permissions: '{}', password_hash: passwordHash } });
    if (!(await mapEmail(mail, ctx.id))) { await prisma.user.delete({ where: { id: u.id } }).catch(() => {}); throw fail('الإيميل ده اتسجّل في نفس اللحظة.', 409, 'EMAIL_TAKEN'); }
    await recordEvent(ctx.id, 'user.joined', 'موظف جديد طلب الانضمام', {});
    return u;
  });
}

/** Hard delete of a customer (super admin only): the schema and everything in it is dropped. Refuses the owner workspace. */
export async function destroyWorkspace(id) {
  const row = await getWorkspaceRow(id);
  if (!row) throw fail('المساحة مش موجودة.', 404, 'NOT_FOUND');
  if (row.is_owner_ws) throw fail('مينفعش تحذف مساحة مالك المنصة.', 403, 'FORBIDDEN');
  await disconnectTenant(row.schema_name).catch(() => {});
  await dropWorkspaceSchema(row.schema_name);
  await deleteWorkspaceRow(id);
  await recordEvent(null, 'workspace.deleted', `اتحذفت مساحة عمل #${id}`, { level: 'warn' });
}
