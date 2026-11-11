// Called by the Rust importer test with the actual edited, saved and reloaded
// collection on stdin. No duplicated converter or mocked HTTP transport.
import assert from 'node:assert/strict';
import { createDemoServer } from '../../scripts/demo-server.mjs';
import { endpoints } from '../../src/lib/collection.js';
import { prepareRequest } from '../../src/lib/execution.js';

const payload = JSON.parse(await Bun.stdin.text());
const collection = payload.collection ?? payload;
const server = createDemoServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
try {
  const environment = [
    ...(payload.environment ?? []),
    { key: 'baseUrl', value: `http://127.0.0.1:${server.address().port}` },
    // The imported folder's orderId=1 must beat this competing environment value.
    { key: 'orderId', value: 999 },
  ];
  const calls = [];
  for (const endpoint of endpoints(collection)) {
    const request = prepareRequest(collection, endpoint.path, environment);
    const response = await fetch(request.url, { method: request.method, headers: request.headers, body: request.body });
    const body = await response.json();
    calls.push(endpoint.item.name);
    if (endpoint.item.name === 'Login') {
      assert.equal(response.status, 200);
      assert.equal(body.access_token, 'demo-token');
      assert.equal(request.headers.some(([name]) => name === 'Authorization'), false);
    } else {
      assert.deepEqual(request.headers.find(([name]) => name === 'Authorization'), ['Authorization', 'Bearer demo-token']);
      if (endpoint.item.name === 'Create order') {
        assert.equal(response.status, 201);
        assert.deepEqual(body, { id: 2, product: 'edited', quantity: 3 });
        assert.deepEqual(request.headers.find(([name]) => name === 'X-Override'), ['X-Override', 'request']);
        assert.equal(request.headers.some(([name]) => name === 'X-Collection'), false);
      } else {
        assert.equal(response.status, 200);
        assert.equal(body.id, 1);
        assert.equal(new URL(request.url).search, '?include=details');
      }
    }
  }
  assert.deepEqual(calls, ['Login', 'Create order', 'Get order']);
} finally { await new Promise((resolve) => server.close(resolve)); }
