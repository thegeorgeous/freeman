import { describe, expect, it } from 'vitest';
import { clone, editedUrl, endpoints, ensureRequestIds, inheritedAuth, postmanExport, setWorkflows, workflowsUsing } from './collection.js';

describe('collection editing and portability', () => {
  it('retains URL annotations and disabled query entries while editing a structured URL', () => {
    const original = { raw: 'https://old.test/a?q=1', host: ['old', 'test'], port: '80', hash: 'old', query: [{ key: 'q', value: '1', description: 'keep' }, { key: 'off', disabled: true, value: '2' }], variable: [{ key: 'id' }], vendor: { keep: true } };
    const next = editedUrl(original, 'https://new.test/orders?q=3');
    expect(next).toMatchObject({ raw: 'https://new.test/orders?q=3', host: ['new', 'test'], path: ['orders'], vendor: { keep: true }, variable: original.variable });
    expect(next.query).toEqual([{ key: 'q', value: '3', description: 'keep' }, { key: 'off', disabled: true, value: '2' }]);
    expect(next.port).toBeUndefined(); expect(next.hash).toBeUndefined();
    expect(original.query[0].value).toBe('1');
  });
  it('assigns stable request IDs without changing existing IDs or unknown metadata', () => {
    const source = { info: { name: 'C' }, item: [{ name: 'Folder', item: [{ request: 'https://example.test', custom: null }, { id: 'existing', request: {} }] }] };
    const next = ensureRequestIds(source);
    expect(endpoints(next)[0].item.id).toBeTruthy();
    expect(endpoints(next)[1].item.id).toBe('existing');
    expect(ensureRequestIds(next)).toEqual(next);
    expect(endpoints(next)[0].item.custom).toBeNull();
    expect(endpoints(source)[0].item.id).toBeUndefined();
  });
  it('counts workflows independently of repeated endpoint occurrences and exports without mutating native data', () => {
    const collection = { info: { name: 'C' }, item: [{ id: 'r', request: {} }], vendor: true, 'x-freeman': { version: 1, future: true, workflows: [{ id: 'a', name: 'A', steps: [{ id: 's1', requestId: 'r' }, { id: 's2', requestId: 'r' }] }, { id: 'b', name: 'B', steps: [{ id: 's3', requestId: 'r' }] }] } };
    expect(workflowsUsing(collection, 'r')).toHaveLength(2);
    expect(workflowsUsing(collection, 'r')[0].occurrences).toHaveLength(2);
    const next = setWorkflows(collection, []);
    expect(next['x-freeman'].future).toBe(true);
    expect(postmanExport(collection)).toEqual({ info: collection.info, item: collection.item, vendor: true });
    expect(collection['x-freeman'].workflows).toHaveLength(2);
  });
  it('preserves unsupported extensions and refuses workflow modification', () => {
    const source = { item: [], 'x-freeman': { version: 99, workflows: [] } };
    expect(() => setWorkflows(source, [])).toThrow('Unsupported');
    expect(clone(source)).toEqual(source);
  });
  it('blocks duplicate step IDs without losing the malformed extension', () => {
    const source = { item: [], 'x-freeman': { version: 1, workflows: [{ id: 'w', name: 'W', steps: [{ id: 's', requestId: 'r' }, { id: 's', requestId: 'r' }] }] } };
    expect(() => setWorkflows(source, [])).toThrow('unique');
    expect(source['x-freeman'].workflows[0].steps).toHaveLength(2);
  });
  it('resolves noauth as an explicit override and detects scripts on ancestor items', () => {
    const collection = { auth: { type: 'bearer' }, event: [{ script: { exec: ['x'] } }], item: [{ auth: { type: 'basic' }, item: [{ request: { auth: { type: 'noauth' } } }] }] };
    expect(inheritedAuth(collection, [0, 0])).toEqual({ auth: { type: 'noauth' }, scripted: true });
  });
});
