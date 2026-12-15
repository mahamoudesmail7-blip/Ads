// Daily Tasks (تاسكات اليوم) — mounted at /api/daily-tasks. Everyone signed in can READ the board; managers/admins manage; an employee can only act on tasks assigned to them
// (their account is linked to a team member in the «الفريق» tab). Never writes to Meta.
import { Router } from 'express';
import { prisma } from '../prisma.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { asyncRoute } from '../middleware/errorHandler.js';
import * as E from '../services/dailyTasks/engine.js';
import * as C from '../services/dailyTasks/core.js';
import * as O from '../services/dailyTasks/owners.js';
import { cairoDate } from '../services/amb/dailyPlanTime.js';
import { TenantMap } from '../tenancy/tenantCollections.js';

const router = Router();
router.use(requireAuth);
// only the owner account (Mahmoud Esmail) manages and sees everyone in «تاسكات اليوم»; every other account keeps its normal access to the rest of the app but sees only its OWN tasks here
const mgr = (req, res, next) => (C.seesAll(req.user) ? next() : res.status(403).json({ error: 'FORBIDDEN', message: 'مفيش صلاحية كافية لعمل ده.' }));
const building = new TenantMap(); // dates whose first build is running in the background
const dateOf = (req) => { const d = String(req.query.date || req.body?.date || cairoDate()); if (!C.validDate(d)) { const e = new Error('تاريخ غير صالح.'); e.status = 400; throw e; } return d; };

router.get('/day', asyncRoute(async (req, res) => {
  const date = dateOf(req);
  // today's board is always ready: if the scheduler has not built it yet (first visit, restart) it is built now
  const view = await E.getDayView(date, req.user);
  if (!view.exists && date === cairoDate()) {
    if (!building.has(date)) { building.set(date, true); E.generateDay(date, { actor: req.user }).catch(() => {}).finally(() => building.delete(date)); }
    return res.json({ ...view, building: true });
  }
  res.json({ ...view, building: building.has(date) });
}));

// product ownership: everyone reads (a buyer gets only their own products); only the owner account changes it, and today's not-started tasks follow
router.get('/products', asyncRoute(async (req, res) => res.json(await O.productsView(req.user, { preset: String(req.query.preset || '') }))));
router.post('/products/owner', mgr, asyncRoute(async (req, res) => { const out = await O.setOwner(req.body || {}); O.applySoon(cairoDate(), req.user); res.json(out); }));
router.post('/products/out', mgr, asyncRoute(async (req, res) => { const out = await O.setOut(req.body || {}); O.applySoon(cairoDate(), req.user); res.json(out); }));
router.post('/products/split', mgr, asyncRoute(async (req, res) => { const out = await O.splitProducts(req.body || {}); O.applySoon(cairoDate(), req.user); res.json(out); }));

router.post('/generate', mgr, asyncRoute(async (req, res) => {
  const date = dateOf(req);
  // the build can take minutes (it reads every ad account): run it in the background and answer with the board as soon as it finishes — or, after 25s, with «بيتجهّز» so the screen keeps polling
  if (!building.has(date)) { building.set(date, true); const run = E.generateDay(date, { actor: req.user }); run.catch(() => {}).finally(() => building.delete(date)); await Promise.race([run.catch(() => {}), new Promise((r) => setTimeout(r, 25_000))]); }
  const view = await E.getDayView(date, req.user);
  res.json({ ...view, refreshing: building.has(date) });
}));
router.get('/rebalance/preview', mgr, asyncRoute(async (req, res) => res.json(await E.previewRebalance(dateOf(req)))));
router.post('/reset', mgr, asyncRoute(async (req, res) => { const date = dateOf(req); await E.resetDay(date, req.user); res.json(await E.getDayView(date, req.user)); }));
router.post('/rebalance', mgr, asyncRoute(async (req, res) => { const date = dateOf(req); await E.rebalance(date, req.user); res.json(await E.getDayView(date, req.user)); }));
router.post('/tasks', mgr, asyncRoute(async (req, res) => { const date = dateOf(req); await E.addManualTask(date, req.body || {}, req.user); res.status(201).json(await E.getDayView(date, req.user)); }));
router.post('/tasks/:id/:action', asyncRoute(async (req, res) => { const date = dateOf(req); await E.actOnTask(date, req.params.id, req.params.action, req.body || {}, req.user); res.json(await E.getDayView(date, req.user)); }));

// one proof image of a task (the manager or the assignee only)
router.get('/proof/:taskId/:idx', asyncRoute(async (req, res) => { const f = await E.getProofFile(dateOf(req), String(req.params.taskId), Number(req.params.idx) || 0, req.user); const buf = Buffer.from(String(f.data).split(',')[1] || '', 'base64'); res.set({ 'Content-Type': f.type, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' }); res.send(buf); }));
router.get('/report', asyncRoute(async (req, res) => { const to = String(req.query.to || cairoDate()); const from = String(req.query.from || C.addDays(to, -6)); res.json(await E.getReport(from, to, req.user)); }));
router.get('/eod', mgr, asyncRoute(async (req, res) => res.json({ text: await E.getEodText(dateOf(req)) })));

router.get('/team', mgr, asyncRoute(async (req, res) => {
  const cfg = await E.getConfig();
  const users = await prisma.user.findMany({ where: { status: 'ACTIVE' }, select: { id: true, name: true, role: true }, orderBy: { name: 'asc' } });
  res.json({ team: cfg.team, users, options: cfg.options });
}));
router.post('/team', mgr, asyncRoute(async (req, res) => res.status(201).json(await E.addMember(req.body || {}))));
router.patch('/team/:id', mgr, asyncRoute(async (req, res) => res.json(await E.updateMember(req.params.id, req.body || {}))));
router.post('/team/:id/day-off', mgr, asyncRoute(async (req, res) => res.json(await E.setDayOff(req.params.id, dateOf(req), req.body?.off !== false, req.user))));
router.delete('/team/:id', mgr, asyncRoute(async (req, res) => res.json(await E.removeMember(req.params.id, req.user))));
router.put('/options', mgr, asyncRoute(async (req, res) => res.json(await E.saveOptions(req.body || {}))));

export default router;
