// «صلاحيات التابات»: the rules (pure) + the real middleware and /api/access routes on the local test database.
import './_testGuard.js';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { prisma } from '../prisma.js';
import { checkRequest, levelFor, sanitizeAccess, redactTotals } from '../services/access/access.js';

let pass = 0; let fail = 0;
const ok = (cond, name) => { if (cond) pass++; else { fail++; console.log('  ✗ ' + name); } };
const u = (tabs, extra = {}) => ({ role: 'MANAGER', is_owner: false, permissions: { access: { tabs } }, ...extra });

// 1) the rules
ok(checkRequest(u({}), 'POST', '/api/customers') === null, 'unedited account is unaffected');
ok(checkRequest(u({ customers: 'hidden' }, { is_owner: true }), 'GET', '/api/customers') === null, 'owner is never restricted');
ok(checkRequest(u({ customers: 'hidden' }), 'GET', '/api/customers')?.code === 'TAB_HIDDEN', 'hidden tab: read refused');
ok(checkRequest(u({ customers: 'hidden' }), 'GET', '/API/Customers/5')?.code === 'TAB_HIDDEN', 'path case does not bypass');
ok(checkRequest(u({ customers: 'view' }), 'GET', '/api/customers') === null, 'view: read allowed');
ok(checkRequest(u({ customers: 'view' }), 'POST', '/api/customers')?.code === 'VIEW_ONLY', 'view: write refused');
ok(checkRequest(u({ 'dashboard.profit': 'hidden' }), 'GET', '/api/ai-media-buyer/product-profit/products')?.code === 'TAB_HIDDEN', 'profit block hidden');
ok(checkRequest(u({ 'dashboard.profit': 'hidden' }), 'GET', '/api/ai-media-buyer/accounts-today') === null, 'other home blocks still open');
ok(checkRequest(u({ 'dashboard.compare': 'hidden' }), 'GET', '/api/ai-media-buyer/product-compare')?.code === 'TAB_HIDDEN', 'compare block hidden on its own');
ok(checkRequest(u({ 'dashboard.compare': 'hidden' }), 'GET', '/api/ai-media-buyer/product-compare/search?q=lu')?.code === 'TAB_HIDDEN', 'compare search hidden too');
ok(checkRequest(u({ 'dashboard.compare': 'hidden' }), 'GET', '/api/ai-media-buyer/orders-by-day') === null, 'hiding compare leaves the orders block open');
ok(checkRequest(u({ 'dashboard.orders': 'hidden' }), 'GET', '/api/ai-media-buyer/product-compare') === null, 'hiding orders leaves compare open (separate switch)');
ok(checkRequest(u({ dashboard: 'hidden' }), 'GET', '/api/ai-media-buyer/accounts-today')?.code === 'TAB_HIDDEN', 'hiding the tab hides its blocks');
ok(checkRequest(u({ aimediabuyer: 'view' }), 'POST', '/api/ai-media-buyer/launch/jobs/x/publish')?.code === 'VIEW_ONLY', 'view on AMB blocks publishing');
ok(checkRequest(u({ aimediabuyer: 'view' }), 'POST', '/api/auto-scale/run-now')?.code === 'VIEW_ONLY', 'view on AMB blocks auto scale');
ok(checkRequest(u({ aimediabuyer: 'hidden' }), 'GET', '/api/ai-media-buyer/overview')?.code === 'TAB_HIDDEN', 'AMB hidden: overview refused');
ok(checkRequest(u({ 'amb:scale': 'hidden' }), 'POST', '/api/ai-media-buyer/scale/bulk')?.code === 'TAB_HIDDEN', 'one section hidden');
ok(checkRequest(u({ 'amb:scale': 'hidden' }), 'GET', '/api/ai-media-buyer/overview') === null, 'the rest of AMB still open');
ok(checkRequest(u({ products: 'view' }), 'POST', '/api/products')?.code === 'VIEW_ONLY', 'view products blocks product writes');
ok(checkRequest(u({ products: 'hidden' }), 'GET', '/api/products') === null, 'shared product data stays readable');
ok(checkRequest(u({ customers: 'hidden' }), 'GET', '/api/auth/me') === null, 'login/me never restricted');
ok(levelFor(u({ aimediabuyer: 'view', 'amb:scale': 'full' }), 'amb:scale') === 'view', 'a part is never more open than its tab');
ok(JSON.stringify(sanitizeAccess({ tabs: { customers: 'hidden', nope: 'hidden', entry: 'full', products: 'x' } })) === '{"tabs":{"customers":"hidden"}}', 'sanitize keeps only real restrictions');

const day = { total: { spend: 100, orders: 4, cpa: 25 }, accounts: [] };
const cut = redactTotals(u({ 'dashboard.total': 'hidden' }), day);
ok(cut.total.spend === null && cut.total.orders === null && cut.total.cpa === null && cut.hiddenTotals.length === 3, 'a hidden total is not sent');
ok(checkRequest(u({ 'dashboard.total': 'hidden' }), 'GET', '/api/ai-media-buyer/accounts-today') === null, 'the account cards stay');
ok(day.total.spend === 100 && redactTotals(u({}), day) === day, 'other accounts get the same answer, unchanged');
ok(redactTotals(u({ dashboard: 'hidden' }), day).hiddenTotals.length === 3, 'hiding the tab hides the total');
ok(redactTotals(u({ 'dashboard.total': 'hidden' }, { is_owner: true }), day) === day, 'the owner sees the total');

// 2) middleware + routes
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const { requireAuth } = await import('../middleware/auth.js');
const { default: accessRoutes } = await import('../routes/access.js');
const { default: usersRoutes } = await import('../routes/users.js');
const app = express(); app.use(cookieParser()); app.use(express.json());
app.use('/api/access', accessRoutes); app.use('/api/users', usersRoutes);
const r = express.Router(); r.use(requireAuth); r.all('*', (req, res) => res.json({ ok: true })); app.use('/api/customers', r);
const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
const stamp = Date.now(); const made = [];
const mk = async (name, data) => { const x = await prisma.user.create({ data: { name, email: `${name}-${stamp}@test.local`, password_hash: 'x', status: 'ACTIVE', ...data } }); made.push(x.id); return x; };
try {
  const owner = await mk('owner', { is_owner: true, role: 'ADMIN' });
  const staff = await mk('staff', { role: 'MANAGER', permissions: JSON.stringify({ 'operator.approve': true }) });
  const call = async (who, method, path, body) => { const token = jwt.sign({ id: who.id }, process.env.JWT_SECRET); const res = await fetch(base + path, { method, headers: { cookie: `token=${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: res.status, body: await res.json().catch(() => null) }; };
  ok((await call(staff, 'GET', '/api/access')).status === 403, 'only the owner reads the table');
  ok((await call(staff, 'PUT', '/api/access', { changes: [{ userId: staff.id, access: { tabs: {} } }] })).status === 403, 'only the owner writes it');
  ok((await call(staff, 'POST', '/api/customers')).status === 200, 'before any change: allowed');
  const put = await call(owner, 'PUT', '/api/access', { changes: [{ userId: staff.id, access: { tabs: { customers: 'view' } } }] });
  ok(put.status === 200 && put.body.users[0].access.tabs.customers === 'view', 'owner saves');
  ok((await call(staff, 'GET', '/api/customers')).status === 200, 'view: GET ok through the real middleware');
  const w = await call(staff, 'POST', '/api/customers');
  ok(w.status === 403 && w.body.error === 'VIEW_ONLY', 'view: POST refused at once (no re-login needed)');
  const listed = (await call(owner, 'GET', '/api/access')).body;
  ok(Array.isArray(listed.groups) && listed.users.some((x) => x.id === staff.id), 'table lists tabs and accounts');
  await call(owner, 'PATCH', `/api/users/${staff.id}/permissions`, { permissions: { 'orders.view': true } });
  const after = JSON.parse((await prisma.user.findUnique({ where: { id: staff.id } })).permissions);
  ok(after.access?.tabs?.customers === 'view' && after['operator.approve'] === true && after['orders.view'] === true, 'the old checkbox screen keeps tab access and other grants');
  ok((await call(owner, 'PUT', '/api/access', { changes: [{ userId: owner.id, access: { tabs: { customers: 'hidden' } } }] })).status === 403, 'the owner can never be restricted');
  const bad = await call(owner, 'PUT', '/api/access', { changes: [{ userId: staff.id, access: { tabs: {} } }, { userId: staff.id, role: 'BOSS' }] });
  ok(bad.status === 400 && JSON.parse((await prisma.user.findUnique({ where: { id: staff.id } })).permissions).access.tabs.customers === 'view', 'a bad batch changes nothing');
} finally {
  await prisma.user.deleteMany({ where: { id: { in: made } } });
  srv.close(); await prisma.$disconnect();
}
console.log(`accessControlTest: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
