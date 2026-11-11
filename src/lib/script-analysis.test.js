import { expect, it } from 'vitest';
import { analyzeScript } from './script-analysis.js';
const event = (source, listen = 'test') => ({ listen, script: { type: 'text/javascript', exec: source.split('\n') } });

it('extracts Postman response fields and assertions without evaluating script source', () => {
  const result = analyzeScript(event(`const data = pm.response.json();
pm.environment.set('token', data.access_token);
pm.environment.set('orderId', data.orders[0]['id']);
pm.test('created', () => { pm.response.to.have.status(201); });
pm.test('id type', function () { pm.expect(data.orders[0].id).to.be.a('number'); });
pm.test('has token', () => pm.expect(data).to.have.property('access_token'));
pm.test('name', () => pm.expect(data.name).to.eql('demo'));`));
  expect(result.diagnostics).toEqual([]);
  expect(result.assignments).toEqual([{ name: 'token', source: 'body', selector: '/access_token' }, { name: 'orderId', source: 'body', selector: '/orders/0/id' }]);
  expect(result.checks).toMatchObject([{ name: 'created', source: 'status', operator: 'equals', expected: 201 }, { source: 'body', selector: '/orders/0/id', operator: 'type', expected: 'number' }, { operator: 'exists', selector: '/access_token' }, { operator: 'equals', expected: 'demo' }]);
});

it('extracts Bruno body, status and headers and escapes JSON Pointer keys', () => {
  const result = analyzeScript(event(`const body = res.getBody();
bru.setVar('token', body['a/b']['~key']);
bru.setVar('requestId', res.getHeader('X-ID'));
test('status', () => { expect(res.getStatus()).to.equal(200); });`));
  expect(result.supported).toBe(true);
  expect(result.assignments).toEqual([{ name: 'token', source: 'body', selector: '/a~1b/~0key' }, { name: 'requestId', source: 'header', selector: 'X-ID' }]);
  expect(result.checks[0]).toMatchObject({ source: 'status', expected: 200 });
});

it('preserves assignment order and snapshots local aliases rather than reading later writes', () => {
  const result = analyzeScript(event(`const before = pm.environment.get('token');
pm.environment.set('token', pm.response.json().token);
pm.environment.set('copy', pm.environment.get('token'));
pm.environment.set('original', before);`));
  expect(result.supported).toBe(true);
  expect(result.assignments).toEqual([{ name: 'token', source: 'body', selector: '/token' }, { name: 'copy', source: 'body', selector: '/token' }, { name: 'original', source: 'variable', variable: 'token' }]);
});

it('supports literal pre-request inputs but refuses response reads and response checks before send', () => {
  const result = analyzeScript(event(`pm.environment.set('quantity', 2); bru.setVar('settings', { enabled: true, ids: [1, 2] });`, 'prerequest'));
  expect(result.assignments).toEqual([{ name: 'quantity', source: 'literal', value: 2 }, { name: 'settings', source: 'literal', value: { enabled: true, ids: [1, 2] } }]);
  expect(analyzeScript(event(`pm.environment.set('token', pm.response.json().token);`, 'prerequest')).supported).toBe(false);
});

it.each([
  `pm.environment.set('token', pm.response.json().token); if (true) { bru.setVar('x', 1); }`,
  `pm.sendRequest('http://example.test', () => {});`,
  `for (const value of []) { bru.setVar('value', value); }`,
  `const pm = {}; pm.environment.set('x', 1);`,
  `pm.test('async', async () => { pm.response.to.have.status(200); });`,
  `const data = pm.response.json(); data.id = 1;`,
  `pm.expect(pm.response.json().id).to.equal('{{token}}');`,
  `pm.expect(pm.response.json()).to.equal({ id: 1 });`,
  `bru.setVar('number', 1e999);`,
  `bru.setVar('object', { __proto__: { changed: true } });`,
])('rejects the entire script when behavior cannot be represented: %s', (source) => {
  const result = analyzeScript(event(source));
  expect(result.supported).toBe(false);
  expect(result.assignments).toEqual([]);
  expect(result.checks).toEqual([]);
  expect(result.diagnostics.length).toBeGreaterThan(0);
});

it('never executes unknown source and rejects malformed/oversized input', () => {
  globalThis.__freemanScriptExecuted = false;
  expect(analyzeScript(event('globalThis.__freemanScriptExecuted = true;')).supported).toBe(false);
  expect(globalThis.__freemanScriptExecuted).toBe(false);
  delete globalThis.__freemanScriptExecuted;
  expect(analyzeScript(event('broken(')).supported).toBe(false);
  expect(analyzeScript(event(' '.repeat(65537))).diagnostics[0]).toContain('64 KiB');
});
