// A LOCAL stand-in for the few Graph API reads the connection check makes — for tests only. Listens on 127.0.0.1; metaGraphClient accepts it only when META_GRAPH_MOCK=1 and the URL is loopback.
import http from 'node:http';

export const IDS = { pixel: '2880059225530931', account: 'act_1518142859790043', page: '111222333444555' };
const SCOPES = ['pages_show_list', 'ads_management', 'ads_read', 'business_management', 'instagram_basic', 'pages_read_engagement', 'pages_manage_ads', 'public_profile'];

export async function startMetaReadMock() {
  const config = { deny: [], adAccounts: null, invalidToken: false, failOnce: null };
  const writes = [];
  const route = (parts) => {
    const [a, b] = parts;
    const page = (data) => ({ status: 200, body: { data, paging: { cursors: { before: 'a', after: 'b' } } } });
    if (a === 'debug_token') return { status: 200, body: { data: { app_id: '2174047330127283', type: 'USER', is_valid: !config.invalidToken, expires_at: 0, data_access_expires_at: 1797724800, scopes: SCOPES.filter((s) => !config.deny.includes(s)) } } };
    if (a === 'me' && !b) return { status: 200, body: { id: '100000000000001' } };
    if (a === 'me' && b === 'adaccounts') return page((config.adAccounts || [IDS.account, 'act_222']).map((id) => ({ id, account_status: 1 })));
    if (a === 'me' && b === 'accounts') return page([{ id: IDS.page }]);
    if (a === IDS.pixel) return { status: 200, body: { id: IDS.pixel, last_fired_time: new Date().toISOString() } };
    return { status: 400, body: { error: { message: 'Unsupported request', type: 'OAuthException', code: 100 } } };
  };
  const server = http.createServer((req, res) => {
    req.resume(); req.on('end', () => {
      const parts = new URL(req.url, 'http://127.0.0.1').pathname.split('/').filter(Boolean).filter((p) => !/^v\d+\.\d+$/.test(p));
      const key = `${req.method} /${parts.join('/')}`;
      if (req.method !== 'GET') writes.push(key);
      let r = route(parts);
      if (config.failOnce === key) { config.failOnce = null; r = { status: 403, body: { error: { message: '(#200) Permissions error', type: 'OAuthException', code: 200 } } }; }
      res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(r.body));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, config, writes, close: () => new Promise((r) => server.close(r)) };
}
