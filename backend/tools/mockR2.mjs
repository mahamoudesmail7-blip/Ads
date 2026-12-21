// A tiny in-memory S3 / R2 look-alike for LOCAL work and tests only (no network, no real bucket): path-style PUT / GET (Range) / HEAD / DELETE.
// Presigned URLs are checked for shape + expiry + method (X-Amz-* present, not expired); header-signed SDK calls just need an Authorization header.
//   import { startMockR2 } from './mockR2.mjs';  const m = await startMockR2({ bucket: 'test-bucket' });  process.env.R2_ENDPOINT = m.url; …
import http from 'node:http';
import crypto from 'node:crypto';

export async function startMockR2({ bucket = 'test-bucket', port = 0, cors = true } = {}) {
  const objects = new Map(); const log = [];
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'); const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const corsH = cors ? { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'PUT,GET,HEAD,DELETE', 'Access-Control-Allow-Headers': '*', 'Access-Control-Expose-Headers': 'ETag' } : {};
    const send = (code, body = '', h = {}) => { res.writeHead(code, { ...corsH, ...h }); res.end(body); };
    if (req.method === 'OPTIONS') return send(204);
    const chunks = []; for await (const c of req) chunks.push(c); const body = Buffer.concat(chunks);
    const entry = { method: req.method, path: u.pathname, presigned: u.searchParams.has('X-Amz-Signature'), bytes: body.length }; log.push(entry);
    if (parts[0] !== bucket || parts.length < 2) return send(404, '<Error><Code>NoSuchBucket</Code></Error>', { 'content-type': 'application/xml' });
    if (entry.presigned) {
      const amz = u.searchParams.get('X-Amz-Date') || ''; const exp = Number(u.searchParams.get('X-Amz-Expires') || 0);
      const t = Date.parse(`${amz.slice(0, 4)}-${amz.slice(4, 6)}-${amz.slice(6, 8)}T${amz.slice(9, 11)}:${amz.slice(11, 13)}:${amz.slice(13, 15)}Z`);
      if (u.searchParams.get('X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256' || !u.searchParams.get('X-Amz-Credential') || !(exp > 0) || !(Date.now() < t + exp * 1000 + 1000)) return send(403, '<Error><Code>AccessDenied</Code></Error>', { 'content-type': 'application/xml' });
    } else if (!req.headers.authorization) return send(403, '<Error><Code>AccessDenied</Code></Error>', { 'content-type': 'application/xml' });
    const key = parts.slice(1).join('/');
    if (req.method === 'PUT') { const etag = crypto.createHash('md5').update(body).digest('hex'); objects.set(key, { data: body, mime: req.headers['content-type'] || 'application/octet-stream', etag }); return send(200, '', { ETag: `"${etag}"` }); }
    if (req.method === 'DELETE') { objects.delete(key); return send(204); }
    const o = objects.get(key); if (!o) return send(404, '<Error><Code>NoSuchKey</Code></Error>', { 'content-type': 'application/xml' });
    const base = { 'Content-Type': o.mime, ETag: `"${o.etag}"`, 'Accept-Ranges': 'bytes' };
    if (req.method === 'HEAD') return send(200, '', { ...base, 'Content-Length': String(o.data.length) });
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
    if (m && (m[1] || m[2])) { const a = m[1] === '' ? Math.max(0, o.data.length - Number(m[2])) : Number(m[1]); const b = m[1] === '' || m[2] === '' ? o.data.length - 1 : Math.min(Number(m[2]), o.data.length - 1); if (a > b) return send(416); return send(206, o.data.subarray(a, b + 1), { ...base, 'Content-Range': `bytes ${a}-${b}/${o.data.length}`, 'Content-Length': String(b - a + 1) }); }
    return send(200, o.data, { ...base, 'Content-Length': String(o.data.length) });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, bucket, objects, log, close: () => new Promise((r) => server.close(r)) };
}
