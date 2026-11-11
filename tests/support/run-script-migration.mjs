import assert from 'node:assert/strict';
import { ensureRequestIds, endpoints, extension, setWorkflows } from '../../src/lib/collection.js';
import { previewScriptConversion } from '../../src/lib/script-conversion.js';
import { prepareRequest } from '../../src/lib/execution.js';
import { runWorkflow, workflowIssues } from '../../src/lib/workflows.js';
import { createDemoServer } from '../../scripts/demo-server.mjs';

export function convert(collection) {
  const draft = ensureRequestIds(collection);
  const list = endpoints(draft);
  const requestId = (name) => { const endpoint = list.find((entry) => entry.item.name === name); assert.ok(endpoint, name); return endpoint.item.id; };
  const sequences = [ ['Login', 'Create order', 'Get order'], ['Login', 'List orders', 'Get order'], ['Unauthorized order'] ];
  const workflows = sequences.map((sequence) => {
    const preview = previewScriptConversion(draft, sequence.map(requestId), sequence.join(' → '));
    assert.deepEqual(preview.diagnostics, []);
    assert.ok(preview.reports.length > 0);
    return preview.workflow;
  });
  return setWorkflows(draft, [...extension(draft).workflows, ...workflows]);
}

export async function execute(collection) {
  const server = createDemoServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const environment = [{ key: 'baseUrl', value: `http://127.0.0.1:${server.address().port}` }];
    const calls = [];
    const send = async (request) => {
      calls.push([request.method, new URL(request.url).pathname]);
      const response = await fetch(request.url, { method: request.method, headers: request.headers, body: request.body, redirect: 'manual' });
      return { status: response.status, headers: [...response.headers], body: await response.text(), truncated: false };
    };
    const [created, existing, negative] = extension(collection).workflows;
    const first = await runWorkflow(collection, created, environment, { send });
    assert.deepEqual(first.map((result) => result.status), ['passed', 'passed', 'passed']);
    assert.equal(JSON.parse(first[2].response.body).id, 2);
    assert.deepEqual(calls, [['POST', '/login'], ['POST', '/orders'], ['GET', '/orders/2']]);
    calls.length = 0;
    const second = await runWorkflow(collection, existing, environment, { send });
    assert.deepEqual(second.map((result) => result.status), ['passed', 'passed', 'passed']);
    assert.equal(JSON.parse(second[2].response.body).id, 1);
    assert.deepEqual(calls, [['POST', '/login'], ['GET', '/orders'], ['GET', '/orders/1']]);
    assert.equal((await runWorkflow(collection, negative, environment, { send }))[0].status, 'passed');
    const login = endpoints(collection).find((entry) => entry.item.name === 'Login');
    assert.throws(() => prepareRequest(collection, login.path, environment), /Scripts are preserved|Import review required/);
    assert.equal(environment.length, 1, 'workflow outputs never mutate the selected environment');
    // Removing source invalidates stored approval just as editing it does.
    delete login.item.event;
    assert.ok(workflowIssues(collection, created, environment).some((issue) => /scripts are present or changed/.test(issue)));
    const before = calls.length;
    await assert.rejects(runWorkflow(collection, created, environment, { send }), /scripts are present or changed/);
    assert.equal(calls.length, before, 'stale conversions must stop before HTTP');
  } finally { await new Promise((resolve) => server.close(resolve)); }
}

if (import.meta.main) {
  const collection = JSON.parse(await Bun.stdin.text());
  if (Bun.argv[2] === 'convert') process.stdout.write(JSON.stringify(convert(collection)));
  else if (Bun.argv[2] === 'execute') await execute(collection);
  else throw new Error('Choose convert or execute');
}
