import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createDemoServer } from '../../scripts/demo-server.mjs';
import { runWorkflow } from '../../src/lib/workflows.js';
import { endpoints } from '../../src/lib/collection.js';
import { prepareRequest } from '../../src/lib/execution.js';

const fixture = JSON.parse(await fs.readFile(new URL('../fixtures/orders.freeman.json', import.meta.url), 'utf8'));

test('both declared inbound workflows execute against a real local API', async () => {
  const server = createDemoServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
  const environment = [{ key: 'baseUrl', value: `http://127.0.0.1:${server.address().port}` }];
  const calls = [];
  const send = async (request) => {
    calls.push([request.method, new URL(request.url).pathname]);
    const started = Date.now();
    const result = await fetch(request.url, { method: request.method, headers: request.headers, body: request.body, redirect: 'manual', signal: AbortSignal.timeout(request.timeoutMs) });
    const body = await result.text();
    return { status: result.status, headers: [...result.headers], body, elapsedMs: Date.now() - started, size: Buffer.byteLength(body), truncated: false };
  };
  const [create, existing] = fixture['x-freeman'].workflows;
  const first = await runWorkflow(fixture, create, environment, { send });
  assert.deepEqual(first.map((row) => row.status), ['passed', 'passed', 'passed']);
  assert.equal(first[2].checks[0].actual, 2);
  assert.deepEqual(calls, [['POST', '/login'], ['POST', '/orders'], ['GET', '/orders/2']]);
  calls.length = 0;
  const second = await runWorkflow(fixture, existing, environment, { send });
  assert.deepEqual(second.map((row) => row.status), ['completed', 'completed', 'passed']);
  assert.equal(second[2].checks[0].actual, 1);
  assert.deepEqual(calls, [['POST', '/login'], ['GET', '/orders'], ['GET', '/orders/1']]);
  const negative = { id: 'negative', name: 'No auth', steps: [{ id: 'unauthorized', requestId: 'get', bindings: [{ id: 'order', name: 'orderId', source: 'literal', value: 1 }], overrides: { auth: { type: 'noauth' } }, checks: [{ id: 'status', source: 'status', operator: 'equals', expected: 401 }] }] };
  assert.equal((await runWorkflow(fixture, negative, environment, { send }))[0].status, 'passed');
  assert.equal(fixture['x-freeman'].workflows.length, 2);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('the public Postman example runs against the local API with the shared environment', async () => {
  const collection = JSON.parse(await fs.readFile(new URL('../../examples/postman/orders.postman_collection.json', import.meta.url), 'utf8'));
  const environment = JSON.parse(await fs.readFile(new URL('../../examples/local.postman_environment.json', import.meta.url), 'utf8'));
  assert.equal(collection['x-freeman'], undefined);
  const server = createDemoServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const variables = environment.values.map((row) => row.key === 'baseUrl' ? { ...row, value: `http://127.0.0.1:${server.address().port}` } : row);
    const seen = [];
    for (const endpoint of endpoints(collection)) {
      const request = prepareRequest(collection, endpoint.path, variables);
      const response = await fetch(request.url, { method: request.method, headers: request.headers, body: request.body });
      const body = await response.json();
      const expected = endpoint.item.name === 'Unauthorized order' ? 401 : endpoint.item.name === 'Create order' ? 201 : 200;
      assert.equal(response.status, expected, endpoint.item.name);
      if (endpoint.item.name === 'Login') assert.equal(body.access_token, 'demo-token');
      if (endpoint.item.name === 'Create order') assert.deepEqual(body, { product: 'coffee beans', quantity: 2, id: 2 });
      if (endpoint.item.name === 'List orders') assert.equal(body.length, 2);
      if (endpoint.item.name === 'Get order') assert.equal(body.id, 1);
      seen.push(endpoint.item.name);
    }
    assert.deepEqual(seen, ['Login', 'Create order', 'List orders', 'Get order', 'Unauthorized order']);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('converts the public Postman scripts into three declared workflows and executes them without JavaScript', async () => {
  const { convert, execute } = await import('../support/run-script-migration.mjs');
  const collection = JSON.parse(await fs.readFile(new URL('../../examples/postman/orders.scripts.postman_collection.json', import.meta.url), 'utf8'));
  const converted = convert(collection);
  assert.deepEqual(converted.item[0].event, collection.item[0].event);
  await execute(converted);
});
