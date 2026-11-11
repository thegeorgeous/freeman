import { expect, it } from 'vitest';
import { previewScriptConversion, scriptCoverage } from './script-conversion.js';
const script = (text, listen = 'test') => ({ listen, script: { type: 'text/javascript', exec: [text] } });
function source() {
  return {
    info: { name: 'Migration' },
    item: [
      { id: 'login', name: 'Login', request: { url: 'https://example.test/login' }, event: [script("pm.environment.set('token', pm.response.json().access_token);")] },
      { id: 'create', name: 'Create', request: { url: 'https://example.test/orders' }, event: [script("pm.response.to.have.status(201); pm.environment.set('orderId', pm.response.json().id);")] },
      { id: 'get', name: 'Get', request: { url: 'https://example.test/orders/{{orderId}}' }, event: [script("pm.expect(pm.response.json().id).to.be.a('number');")] },
    ],
  };
}

it('creates bindings only in an explicitly selected sequence and preserves original scripts', () => {
  const collection = source(), before = JSON.stringify(collection);
  const result = previewScriptConversion(collection, ['login', 'create', 'get']);
  expect(result.convertible).toBe(true);
  const [login, create, get] = result.workflow.steps;
  expect(create.bindings).toMatchObject([{ name: 'token', source: 'body', selector: '/access_token', stepId: login.id }]);
  expect(get.bindings).toMatchObject([{ name: 'token', stepId: login.id }, { name: 'orderId', source: 'body', selector: '/id', stepId: create.id }]);
  expect(create.checks).toMatchObject([{ source: 'status', expected: 201 }]);
  expect(get.checks).toMatchObject([{ source: 'body', selector: '/id', operator: 'type', expected: 'number' }]);
  expect(JSON.stringify(collection)).toBe(before);
  expect(() => previewScriptConversion(collection, [])).toThrow('execution order');
});

it('keeps repeated endpoint occurrences distinct and approvals fail after source changes', () => {
  const collection = source();
  const result = previewScriptConversion(collection, ['login', 'login', 'get']);
  const [first, second, last] = result.workflow.steps;
  expect(second.id).not.toBe(first.id);
  expect(last.bindings[0].stepId).toBe(second.id);
  expect(scriptCoverage(collection, [0]).unconverted).toHaveLength(1);
  expect(scriptCoverage(collection, [0], first.convertedScripts).unconverted).toEqual([]);
  collection.item[0].event[0].script.exec.push("console.log('changed');");
  expect(scriptCoverage(collection, [0], first.convertedScripts).unconverted).toHaveLength(1);
  delete collection.item[0].event;
  expect(scriptCoverage(collection, [0], first.convertedScripts).stale).toHaveLength(1);
});

it('converts shared events per occurrence without changing unrelated endpoints', () => {
  const collection = source();
  collection.event = [script('pm.response.to.have.status(200);')];
  const result = previewScriptConversion(collection, ['login']);
  const converted = result.workflow.steps[0].convertedScripts;
  expect(scriptCoverage(collection, [0], converted).unconverted).toEqual([]);
  expect(scriptCoverage(collection, [2]).unconverted.length).toBeGreaterThan(0);
  expect(collection.event[0].disabled).toBeUndefined();
});

it('reports unsupported scripts and produces no approvals for them', () => {
  const collection = source();
  collection.item[0].event[0] = script("pm.environment.set('token', pm.response.json().token); pm.sendRequest('https://example.test/setup', () => {});");
  const result = previewScriptConversion(collection, ['login', 'get']);
  expect(result.convertible).toBe(false);
  expect(result.diagnostics[0]).toContain('Step 1');
  expect(result.workflow.steps[0].convertedScripts).toEqual([]);
  expect(result.workflow.steps[1].bindings).toEqual([]);
});

it('takes alias reads before writes from the previous event snapshot', () => {
  const collection = source();
  collection.item[1].event.unshift(script("const old = pm.environment.get('token'); pm.environment.set('token', 'new'); pm.environment.set('old', old);", 'prerequest'));
  const result = previewScriptConversion(collection, ['login', 'create']);
  const [login, create] = result.workflow.steps;
  expect(create.bindings).toMatchObject([{ name: 'token', source: 'literal', value: 'new' }, { name: 'old', source: 'body', selector: '/access_token', stepId: login.id }]);
});

it('runs the converted flow with isolated outputs and refuses standalone or source-changed execution', async () => {
  const { runWorkflow, workflowIssues } = await import('./workflows.js');
  const { prepareRequest } = await import('./execution.js');
  const collection = source();
  for (const index of [1, 2]) collection.item[index].request.auth = { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}' }] };
  const { workflow } = previewScriptConversion(collection, ['login', 'create', 'get']);
  const calls = [];
  const results = await runWorkflow(collection, workflow, [], { send: async (request) => {
    calls.push(request);
    const body = calls.length === 1 ? { access_token: 'run-token' } : { id: 42 };
    return { status: calls.length === 2 ? 201 : 200, headers: [], body: JSON.stringify(body) };
  } });
  expect(results.map((row) => row.status)).toEqual(['completed', 'passed', 'passed']);
  expect(calls[2].url).toBe('https://example.test/orders/42');
  expect(calls[2].headers).toContainEqual(['Authorization', 'Bearer run-token']);
  expect(collection.variable).toBeUndefined();
  expect(() => prepareRequest(collection, [0])).toThrow('Scripts are preserved');
  collection.item[0].event[0].script.exec.push('pm.environment.set("new", 1);');
  expect(workflowIssues(collection, workflow)).toContainEqual(expect.stringContaining('scripts are present or changed'));
});

it('replaces only script notices in a converted Bruno workflow, leaving every other notice active', async () => {
  const { workflowIssues } = await import('./workflows.js');
  const { importBlockingIssues } = await import('./imports.js');
  const collection = source();
  collection.item[0]._bruno = { source: 'login.bru' };
  collection['x-freeman'] = { version: 1, workflows: [], import: { version: 1, format: 'bruno', warnings: [{ path: 'login.bru', block: 'script:post-response', runtime: true, message: 'Script preserved.' }] } };
  const { workflow } = previewScriptConversion(collection, ['login', 'create', 'get']);
  expect(workflowIssues(collection, workflow)).toEqual([]);
  expect(importBlockingIssues(collection, [0])).toHaveLength(1);
  expect(collection['x-freeman'].import.warnings[0].reviewed).toBeUndefined();
  collection['x-freeman'].import.warnings.push({ path: 'login.bru', block: 'settings', runtime: true, message: 'Settings unsupported.' });
  expect(workflowIssues(collection, workflow)).toContainEqual(expect.stringContaining('Settings unsupported'));
});
