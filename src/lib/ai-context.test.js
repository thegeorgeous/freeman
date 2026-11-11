import { describe, it, expect } from 'vitest';
import { endpointAiContext, workflowAiContext } from './ai-context.js';

describe('bounded AI result context', () => {
  it('reports deterministic outcomes and dependencies without request or response contents', () => {
    const secret = 'PRIVATE_SENTINEL';
    const collection = { info: { name: secret }, variable: [{ key: 'token', value: secret }], item: [{ id: secret, name: secret, request: { method: 'POST', url: `https://${secret}.test/?token=${secret}`, header: [{ key: 'Authorization', value: secret }], body: { raw: secret } } }] };
    const workflow = { name: secret, steps: [{ id: 'first', requestId: secret }, { id: 'second', requestId: secret, bindings: [{ name: secret, source: 'body', selector: `/${secret}`, stepId: 'first' }] }] };
    const result = { stepId: 'first', name: secret, status: 'failed', error: secret, response: { status: 201, body: secret, headers: [['Set-Cookie', secret]], elapsedMs: 20, size: 99, truncated: false }, checks: [{ id: secret, source: 'body', selector: `/${secret}`, operator: 'equals', expected: secret, actual: secret, passed: false, message: secret }] };
    const context = workflowAiContext(collection, workflow, [result, { stepId: 'second', status: 'blocked', error: secret }]);
    expect(JSON.stringify(context)).not.toContain(secret);
    expect(context.steps[0]).toMatchObject({ step: 1, method: 'POST', state: 'failed', response: { status: 201 }, checks: [{ passed: false, expectedType: 'string', actualType: 'string', expectedStatus: null }] });
    expect(context.steps[1]).toMatchObject({ state: 'blocked', inputs: [{ input: 1, source: 'body', fromStep: 1 }] });
  });
  it('includes explicit expected HTTP status and types without emitting check values', () => {
    const context = workflowAiContext({ item: [] }, { steps: [{ id: 'one' }] }, [{ stepId: 'one', status: 'failed', checks: [{ source: 'status', operator: 'equals', expected: 200, actual: 401, passed: false }, { source: 'body', operator: 'type', expected: 'number', actual: 'private-value', passed: false }] }]);
    expect(context.steps[0].checks[0]).toMatchObject({ expectedStatus: 200, actualType: 'number' });
    expect(context.steps[0].checks[1]).toMatchObject({ expectedType: 'number', actualType: 'string' });
    expect(JSON.stringify(context)).not.toContain('private-value');
  });
  it('treats endpoint responses as observations and omits raw transport errors', () => {
    const context = endpointAiContext({ method: 'GET', auth: { password: 'PRIVATE_SENTINEL' } }, { status: 404, body: 'PRIVATE_SENTINEL', elapsedMs: 3, size: 12 });
    expect(context.steps[0]).toMatchObject({ state: 'completed', response: { status: 404 }, checks: [] });
    expect(JSON.stringify(endpointAiContext(null, null, 'PRIVATE_SENTINEL'))).not.toContain('PRIVATE_SENTINEL');
  });
  it('bounds counts and rejects arbitrary strings in scalar metadata', () => {
    const context = endpointAiContext({ method: 'PRIVATE_SENTINEL' }, { status: 'PRIVATE_SENTINEL', elapsedMs: Infinity, size: -1 });
    expect(context.steps[0]).toMatchObject({ method: 'OTHER', response: { status: null, elapsedMs: null, bytes: null } });
    expect(JSON.stringify(context)).not.toContain('PRIVATE_SENTINEL');
  });
  it('shares only the failure category and causal step, keeping the exact error local', () => {
    const collection = { item: [{ id: 'one', request: { method: 'POST', url: 'https://PRIVATE_SENTINEL.test' } }] };
    const workflow = { steps: [{ id: 'first', requestId: 'one' }, { id: 'second', requestId: 'one' }] };
    const context = workflowAiContext(collection, workflow, [{ stepId: 'first', status: 'failed', failureKind: 'connection', error: 'PRIVATE_SENTINEL' }, { stepId: 'second', status: 'blocked', blockedByStep: 1, error: 'PRIVATE_SENTINEL' }]);
    expect(context.steps).toMatchObject([{ failureKind: 'connection', blockedByStep: null }, { failureKind: null, blockedByStep: 1 }]);
    expect(JSON.stringify(context)).not.toContain('PRIVATE_SENTINEL');
  });
});
