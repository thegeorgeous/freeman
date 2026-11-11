import http from 'node:http';
import { pathToFileURL } from 'node:url';

export function createDemoServer() {
  const orders = new Map([[1, { id: 1, product: 'existing demo order' }]]);
  let nextId = 2;
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
    if (url.pathname === '/login' && req.method === 'POST') return send(200, { access_token: 'demo-token' });
    if (req.headers.authorization !== 'Bearer demo-token') return send(401, { error: 'Unauthorized' });
    if (url.pathname === '/orders' && req.method === 'GET') return send(200, [...orders.values()]);
    if (url.pathname === '/orders' && req.method === 'POST') {
      let data = ''; for await (const chunk of req) { data += chunk; if (data.length > 65536) return send(413, { error: 'Body too large' }); }
      let body; try { body = JSON.parse(data || '{}'); } catch { return send(400, { error: 'Invalid JSON' }); }
      const order = { ...body, id: nextId++ }; orders.set(order.id, order); return send(201, order);
    }
    const id = Number(url.pathname.match(/^\/orders\/(\d+)$/)?.[1]);
    if (req.method === 'GET' && orders.has(id)) return send(200, orders.get(id));
    send(404, { error: 'Not found' });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createDemoServer().listen(3001, '127.0.0.1', () => console.log('Demo API: http://127.0.0.1:3001 · See examples/README.md for Postman and Bruno collections'));
}
