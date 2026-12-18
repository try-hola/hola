// TEST FIXTURE ONLY: a STUB ext_authz responder, NOT the real Hola auth adapter.
// It maps the `x-api-key` header to a profile (`key-<profile>` → `<profile>`) and answers
// `200 {"profile","principal"}` in the shape the agreed adapter contract uses. No authentication
// claim may be made from it: the real adapter is proven in the joint suite. Never imported by
// production code. PORT (default 9001).
//
// GET /__control/log returns every decision; POST /__control/deny {"deny":true} answers 503 to all.
import http from 'node:http';

const PORT = Number(process.env.PORT ?? 9001);
const log = [];
let deny = false;

http
  .createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/__control/log') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(log));
    }
    if (url.pathname === '/__control/deny' && req.method === 'POST') {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        deny = Boolean(JSON.parse(b || '{}').deny);
        res.writeHead(200).end('{}');
      });
      return;
    }
    req.resume();
    req.on('end', () => {
      const key = String(req.headers['x-api-key'] ?? '');
      const m = /^key-([a-z][a-z0-9-]*)$/.exec(key);
      log.push({ path: url.pathname, headers: Object.keys(req.headers).sort(), decided: m ? m[1] : 'refused' });
      if (deny) {
        res.writeHead(503, { 'content-type': 'application/json' });
        return res.end('{"error":"withdrawal-pending"}');
      }
      if (!m) {
        res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': 'Bearer error="invalid_token"' });
        return res.end('{"error":"invalid_token"}');
      }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ profile: m[1], principal: `token:${m[1]}` }));
    });
  })
  .listen(PORT, '0.0.0.0');
