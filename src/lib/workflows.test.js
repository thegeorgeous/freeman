import { describe, expect, it, vi } from 'vitest';
import { evaluateChecks, runWorkflow, workflowIssues } from './workflows.js';
import { extension, postmanExport, workflowsUsing } from './collection.js';

function fixture() {
  const flow = { id: 'create-flow', name: 'Create and retrieve order', steps: [
    { id: 'login-step', requestId: 'login', bindings: [], checks: [{ id: 'login-check', source: 'status', operator: 'equals', expected: 200 }] },
    { id: 'create-step', requestId: 'create', bindings: [{ id: 'token-binding', name: 'token', stepId: 'login-step', source: 'body', selector: '/access_token' }], checks: [{ id: 'create-check', source: 'status', operator: 'equals', expected: 201 }] },
    { id: 'get-step', requestId: 'get', bindings: [{ id: 'id-binding', name: 'orderId', stepId: 'create-step', source: 'body', selector: '/id' }, { id: 'get-token', name: 'token', stepId: 'login-step', source: 'body', selector: '/access_token' }], checks: [{ id: 'id-check', source: 'body', selector: '/id', operator: 'equals', expected: '{{orderId}}' }] },
  ] };
  const collection = { info: { name: 'Test' }, variable: [{ key: 'base', value: 'http://localhost:9876' }], item: [
    { id: 'login', name: 'Login', request: { method: 'POST', url: '{{base}}/login', auth: { type: 'noauth' } } },
    { id: 'create', name: 'Create order', request: { method: 'POST', url: '{{base}}/orders', auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}' }] } } },
    { id: 'get', name: 'Get order', request: { method: 'GET', url: '{{base}}/orders/{{orderId}}', auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}' }] } } },
  ], 'x-freeman': { version: 1, workflows: [flow], future: { preserved: true } } };
  return { flow, collection };
}
const response = (status, value) => ({ status, body: JSON.stringify(value), headers: [], size: 10, elapsedMs: 1, truncated: false });

it('runs declared steps, binds typed outputs and checks responses without mutating the collection', async () => {
  const { collection, flow } = fixture(); const original = JSON.stringify(collection);
  const send = vi.fn().mockResolvedValueOnce(response(200, { access_token: 'token' })).mockResolvedValueOnce(response(201, { id: 7 })).mockResolvedValueOnce(response(200, { id: 7 }));
  const result = await runWorkflow(collection, flow, [], { send });
  expect(result.map((r) => r.status)).toEqual(['passed', 'passed', 'passed']);
  expect(send.mock.calls[1][0].headers).toContainEqual(['Authorization', 'Bearer token']);
  expect(send.mock.calls[2][0].url).toBe('http://localhost:9876/orders/7');
  expect(result[2].checks[0].actual).toBe(7);
  expect(JSON.stringify(collection)).toBe(original);
});

it('stops on a missing response field and never invents a request to repair it', async () => {
  const { collection, flow } = fixture();
  const send = vi.fn().mockResolvedValue(response(200, {}));
  const result = await runWorkflow(collection, flow, [], { send });
  expect(send).toHaveBeenCalledTimes(1);
  expect(result.map((r) => r.status)).toEqual(['passed', 'failed', 'blocked']);
  expect(result[1].error).toContain('/access_token');
  expect(result[1].failureKind).toBe('input-binding');
  expect(result[2].blockedByStep).toBe(2);
});

it('records a safe failure category and the primary blocked step without losing the local error', async () => {
  const { collection, flow } = fixture();
  const send = vi.fn().mockRejectedValue(new Error('Could not connect to the server (check the URL, network, and TLS certificate)'));
  const result = await runWorkflow(collection, flow, [], { send });
  expect(result[0]).toMatchObject({ status: 'failed', failureKind: 'connection', error: expect.stringContaining('Could not connect') });
  expect(result.slice(1).map((row) => row.blockedByStep)).toEqual([1, 1]);
  expect(send).toHaveBeenCalledTimes(1);
});

it('preflights forward references, cycles and missing inputs before any request', async () => {
  const { collection, flow } = fixture();
  flow.steps[1].bindings[0].stepId = 'get-step';
  flow.steps[0].overrides = { url: '{{undeclared}}' };
  const send = vi.fn();
  const issues = workflowIssues(collection, flow);
  expect(issues.join('\n')).toContain('earlier source step');
  expect(issues.join('\n')).toContain('undeclared');
  await expect(runWorkflow(collection, flow, [], { send })).rejects.toThrow('earlier source step');
  expect(send).not.toHaveBeenCalled();
});

it('permits explicit negative status checks but blocks unexpected HTTP errors', async () => {
  const { collection, flow } = fixture(); flow.steps = [flow.steps[0]];
  flow.steps[0].checks[0].expected = 401;
  const send = vi.fn().mockResolvedValue(response(401, {}));
  expect((await runWorkflow(collection, flow, [], { send }))[0].status).toBe('passed');
  flow.steps[0].checks = [];
  expect((await runWorkflow(collection, flow, [], { send }))[0].status).toBe('failed');
});

it('keeps values isolated between runs and workflows using the same endpoint', async () => {
  const { collection, flow } = fixture();
  const other = { id: 'other', name: 'Existing order', steps: [{ id: 'existing', requestId: 'get', bindings: [{ id: 'id', name: 'orderId', source: 'literal', value: 12 }, { id: 'token', name: 'token', source: 'literal', value: '{{sessionToken}}' }], checks: [] }] };
  collection['x-freeman'].workflows.push(other);
  const send = vi.fn().mockResolvedValue(response(200, { id: 12 }));
  const env = [{ key: 'sessionToken', value: 'env-token' }];
  expect((await runWorkflow(collection, other, env, { send }))[0].status).toBe('completed');
  expect(send.mock.calls[0][0].url).toContain('/orders/12');
  expect(workflowsUsing(collection, 'get')).toHaveLength(2);
  other.steps[0].bindings = [];
  expect(workflowIssues(collection, other, env).join('\n')).toContain('orderId');
  expect(flow.steps[2].bindings[0].stepId).toBe('create-step');
});

it('runs repeated endpoints as distinct occurrences without deduplication', async () => {
  const { collection, flow } = fixture(); flow.steps = [{ id: 'one', requestId: 'login' }, { id: 'two', requestId: 'login' }];
  const send = vi.fn().mockResolvedValue(response(200, {}));
  const result = await runWorkflow(collection, flow, [], { send });
  expect(send).toHaveBeenCalledTimes(2);
  expect(result.map((r) => r.stepId)).toEqual(['one', 'two']);
  expect(workflowsUsing(collection, 'login')).toHaveLength(1);
});

it('cancels without starting subsequent steps', async () => {
  const { collection, flow } = fixture(); const controller = new AbortController();
  const send = vi.fn(async () => { controller.abort(); return response(200, { access_token: 'token' }); });
  const result = await runWorkflow(collection, flow, [], { send, signal: controller.signal });
  expect(send).toHaveBeenCalledTimes(1);
  expect(result.map((r) => r.status)).toEqual(['cancelled', 'cancelled', 'cancelled']);
});

it('uses a snapshot even if shared definitions change during a run', async () => {
  const { collection, flow } = fixture();
  const send = vi.fn(async (_, step) => {
    collection.item[2].request.url = 'http://bad.test';
    if (step.id === 'login-step') return response(200, { access_token: 'a' });
    return response(step.id === 'create-step' ? 201 : 200, { id: 5 });
  });
  const result = await runWorkflow(collection, flow, [], { send });
  expect(result[2].status).toBe('passed');
  expect(send.mock.calls[2][0].url).toBe('http://localhost:9876/orders/5');
});

it('keeps workflow extensions through native serialization and removes them only in a separate export', () => {
  const { collection } = fixture();
  const roundTrip = JSON.parse(JSON.stringify(collection));
  expect(extension(roundTrip)).toEqual(collection['x-freeman']);
  expect(postmanExport(roundTrip)['x-freeman']).toBeUndefined();
  expect(roundTrip['x-freeman'].future).toEqual({ preserved: true });
});

it('preserves per-step overrides without editing the shared request', async () => {
  const { collection, flow } = fixture(); flow.steps = [flow.steps[0]];
  flow.steps[0].overrides = { method: 'GET', url: '{{base}}/health' };
  const send = vi.fn().mockResolvedValue(response(200, {}));
  await runWorkflow(collection, flow, [], { send });
  expect(send.mock.calls[0][0]).toMatchObject({ method: 'GET', url: 'http://localhost:9876/health' });
  expect(collection.item[0].request.method).toBe('POST');
});

it('compares object values by content rather than key order and distinguishes null/missing', () => {
  expect(evaluateChecks(response(200, { a: 1, b: 2 }), [{ source: 'body', selector: '', operator: 'equals', expected: { b: 2, a: 1 } }])[0].passed).toBe(true);
  expect(evaluateChecks(response(200, { a: null }), [{ source: 'body', selector: '/a', operator: 'exists' }])[0].passed).toBe(true);
  expect(evaluateChecks(response(200, {}), [{ source: 'body', selector: '/a', operator: 'exists' }])[0].passed).toBe(false);
});
