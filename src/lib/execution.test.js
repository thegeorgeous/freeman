import { describe, expect, it } from 'vitest';
import { prepareRequest, resolveValue, responseValue } from './execution.js';

const collection = (request, extra = {}) => ({ info: { name: 'C' }, item: [{ request }], ...extra });

describe('request preparation', () => {
  it('uses environment precedence, inherited auth, disabled headers and typed JSON bindings', () => {
    const value = collection({ method: 'POST', url: '{{base}}/orders', header: [{ key: 'Off', value: '{{missing}}', disabled: true }], body: { mode: 'raw', raw: '{"customer":"{{customerId}}","note":"{{note}}"}', options: { raw: { language: 'json' } } } }, { variable: [{ key: 'base', value: 'https://wrong.test' }], auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}' }] } });
    const request = prepareRequest(value, [0], [{ key: 'base', value: 'http://localhost:3000' }, { key: 'token', value: 'secret' }], { customerId: 42, note: 'with "quotes"' });
    expect(request.url).toBe('http://localhost:3000/orders');
    expect(request.headers).toEqual([['Authorization', 'Bearer secret'], ['Content-Type', 'application/json']]);
    expect(JSON.parse(request.body)).toEqual({ customer: 42, note: 'with "quotes"' });
  });
  it('uses structured URL path variables and excludes disabled query values', () => {
    const value = collection({ url: { raw: 'https://example.test/orders/:id?old=1', query: [{ key: 'q', value: '{{query}}' }, { key: 'off', value: '{{missing}}', disabled: true }], variable: [{ key: 'id', value: 7 }] } });
    expect(prepareRequest(value, [0], [], { query: 'one & two' }).url).toBe('https://example.test/orders/7?q=one+%26+two');
  });
  it('supports basic auth and an explicit noauth override', () => {
    const value = collection({ url: 'https://example.test', auth: { type: 'basic', basic: [{ key: 'username', value: 'a' }, { key: 'password', value: 'b' }] } });
    expect(prepareRequest(value, [0]).headers).toContainEqual(['Authorization', 'Basic YTpi']);
    value.item[0].request.auth = { type: 'noauth' }; value.auth = { type: 'bearer' };
    expect(prepareRequest(value, [0]).headers).toEqual([]);
  });
  it('inherits parent auth when a step explicitly removes the shared request auth', () => {
    const value = collection({ url: 'https://example.test', auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{requestToken}}' }] } }, { auth: { type: 'apikey', apikey: [{ key: 'key', value: 'X-Key' }, { key: 'value', value: 'parent-key' }] } });
    expect(prepareRequest(value, [0], [], {}, { auth: null }).headers).toContainEqual(['X-Key', 'parent-key']);
  });
  it('reports missing inputs, unsupported scripts and body types before sending', () => {
    expect(() => prepareRequest(collection({ url: '{{base}}' }), [0])).toThrow('Missing input: base');
    expect(() => prepareRequest(collection({ url: 'https://example.test' }, { event: [{ script: { exec: ['x'] } }] }), [0])).toThrow('Scripts are preserved');
    expect(() => prepareRequest(collection({ url: 'https://example.test', body: { mode: 'file' } }), [0])).toThrow('not supported');
  });
  it('resolves nested variable references and detects cycles', () => {
    expect(resolveValue('{{base}}/x', { base: 'https://{{host}}', host: 'example.test' })).toBe('https://example.test/x');
    expect(() => resolveValue('{{a}}', { a: '{{b}}', b: '{{a}}' })).toThrow('Cyclic');
    expect(resolveValue('{{object}}', { object: { a: 1 } })).toEqual({ a: 1 });
  });
});

describe('response fields', () => {
  const response = { status: 201, headers: [['X-ID', '7']], body: '{"a/b":{"~id":0},"list":[{"id":8}],"nullable":null}', truncated: false };
  it('extracts typed values using JSON Pointers, arrays, escaped keys, headers and status', () => {
    expect(responseValue(response, 'body', '/a~1b/~0id')).toBe(0);
    expect(responseValue(response, 'body', '/list/0/id')).toBe(8);
    expect(responseValue(response, 'body', '/nullable')).toBeNull();
    expect(responseValue(response, 'header', 'x-id')).toBe('7');
    expect(responseValue(response, 'status', '')).toBe(201);
  });
  it('rejects missing fields, malformed pointers, and truncated data', () => {
    expect(() => responseValue(response, 'body', '/missing')).toThrow('missing');
    expect(() => responseValue(response, 'body', 'list')).toThrow('JSON Pointer');
    expect(() => responseValue(response, 'body', '/list/length')).toThrow('missing');
    expect(() => responseValue({ ...response, truncated: true }, 'body', '')).toThrow('truncated');
  });
});
