// Public (no login) media links for AI Social Media — Meta's servers fetch photos / videos / Story pictures from here.
// Authorisation = the HMAC-signed, expiring token in the URL (services/social/socialMedia.js): it names ONE blob key and ONE workspace, can only point
// under "pp/" or "social/", and is read inside that workspace. Anything wrong (tampered, expired, unknown, suspended workspace) gets the SAME 404.
import { Router } from 'express';
import { verifyMediaToken, readBlob } from '../services/social/socialMedia.js';
import { multiTenantEnabled, runInWorkspace, OWNER_WORKSPACE_ID } from '../tenancy/context.js';
import { getWorkspace } from '../tenancy/platform.js';

const router = Router();
const nf = (res) => res.status(404).type('text/plain').send('Not found');

router.get('/:token', async (req, res, next) => {
  try {
    const t = verifyMediaToken(req.params.token); if (!t) return nf(res);
    let work = (fn) => fn();
    if (t.workspaceId !== OWNER_WORKSPACE_ID) {
      if (!multiTenantEnabled()) return nf(res);
      const ws = await getWorkspace(t.workspaceId); if (!ws || ws.status !== 'ACTIVE') return nf(res);
      work = (fn) => runInWorkspace(ws, fn);
    }
    const blob = await work(() => readBlob(t.key)); if (!blob) return nf(res);
    const total = blob.data.length; res.set({ 'Content-Type': blob.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' });
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
    if (m && (m[1] || m[2])) {
      let a = m[1] === '' ? Math.max(0, total - Number(m[2])) : Number(m[1]); let b = m[1] === '' || m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
      if (a > b || a >= total) { res.set('Content-Range', `bytes */${total}`); return res.status(416).end(); }
      res.status(206).set({ 'Content-Range': `bytes ${a}-${b}/${total}`, 'Content-Length': String(b - a + 1) }); return res.end(blob.data.subarray(a, b + 1));
    }
    res.set('Content-Length', String(total)); return res.end(blob.data);
  } catch (e) { return next(e); }
});
export default router;
