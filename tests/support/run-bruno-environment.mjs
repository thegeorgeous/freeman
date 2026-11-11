import assert from 'node:assert/strict';
import { createDemoServer } from '../../scripts/demo-server.mjs';
import { prepareRequest, variablesFor } from '../../src/lib/execution.js';
import { endpoints } from '../../src/lib/collection.js';

const { collection, environment } = JSON.parse(await Bun.stdin.text());
assert.equal(environment.find((row) => row.key === 'quantity').value, 2);
assert.equal(environment.find((row) => row.key === 'dryRun').value, false);
assert.deepEqual(environment.find((row) => row.key === 'metadata').value, { tag: 'local', labels: ['bruno', 'freeman'] });
assert.equal(environment.some((row) => row.key === 'unusedPin'), false, 'disabled parent secrets are not inherited');
const server = createDemoServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
try {
  const rows = environment.map((row) => row.key === 'baseUrl' ? { ...row, value: `http://127.0.0.1:${server.address().port}` } : row);
  const create = endpoints(collection).find((entry) => entry.item.name === 'Create order');
  create.item.request.body = { mode: 'raw', raw: '{"product":"coffee beans","quantity":"{{quantity}}","dryRun":"{{dryRun}}","metadata":"{{metadata}}"}', options: { raw: { language: 'json' } } };
  for (const endpoint of endpoints(collection)) {
    const request = prepareRequest(collection, endpoint.path, rows);
    const response = await fetch(request.url, { method: request.method, headers: request.headers, body: request.body, signal: AbortSignal.timeout(5000) });
    const body = await response.json();
    assert.equal(response.status, endpoint.item.name === 'Unauthorized order' ? 401 : endpoint.item.name === 'Create order' ? 201 : 200);
    if (endpoint.item.name === 'Create order') {
      assert.deepEqual(body, { id: 2, product: 'coffee beans', quantity: 2, dryRun: false, metadata: { tag: 'local', labels: ['bruno', 'freeman'] } });
      assert.deepEqual(request.headers.find(([name]) => name === 'Authorization'), ['Authorization', 'Bearer demo-token']);
    }
    assert.equal(Object.hasOwn(variablesFor(collection, endpoint.path, rows), 'unused'), false);
  }
} finally { await new Promise((resolve) => server.close(resolve)); }
