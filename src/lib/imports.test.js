import { expect, it } from 'vitest';
import { importBlockingIssues, reviewImportWarning } from './imports.js';
import { prepareRequest, variablesFor } from './execution.js';
import { runWorkflow, workflowIssues } from './workflows.js';

function imported() {
  return {
    info: { name: 'Imported' },
    variable: [{ key: 'scope', value: 'collection' }, { key: 'base', value: 'https://example.test' }],
    item: [
      { name: 'Orders', _bruno: { source: 'Orders/folder.bru' }, variable: [{ key: 'scope', value: 'folder' }], item: [
        { id: 'good', name: 'Good', _bruno: { source: 'Orders/good.bru' }, request: { url: '{{base}}/good' } },
        { name: 'Nested', _bruno: { source: 'Orders/Nested/folder.bru' }, variable: [{ key: 'scope', value: 'nested' }], item: [
          { id: 'bad', name: 'Bad', _bruno: { source: 'Orders/Nested/bad.bru' }, variable: [{ key: 'scope', value: 'request' }], request: { url: '{{base}}/{{scope}}' } },
        ] },
      ] },
      { id: 'other', name: 'Other', _bruno: { source: 'other.bru' }, request: { url: '{{base}}/other' } },
    ],
    'x-freeman': { version: 1, workflows: [], import: { version: 1, format: 'bruno', sources: [], warnings: [
      { path: 'Orders/Nested/bad.bru', block: 'settings', message: 'Settings were not translated.', runtime: true },
      { path: 'environments', block: 'environment', message: 'Environment archived.', runtime: false },
    ] } },
  };
}
const badPath = [0, 1, 0];

it('blocks only affected requests, following source references through renames and folder changes', () => {
  const collection = imported();
  collection.item[0].name = 'Renamed folder';
  collection.item[0].item[1].item[0].name = 'Renamed request';
  expect(() => prepareRequest(collection, badPath)).toThrow('Import review required: Orders/Nested/bad.bru · settings');
  expect(prepareRequest(collection, [0, 0]).url).toBe('https://example.test/good');
  expect(prepareRequest(collection, [1]).url).toBe('https://example.test/other');
  collection['x-freeman'].import.warnings.push({ path: 'Orders/folder.bru', block: 'assert', message: 'Assertions untranslated.', runtime: true });
  expect(importBlockingIssues(collection, [0, 0])).toHaveLength(1);
  expect(importBlockingIssues(collection, badPath)).toHaveLength(2);
  expect(importBlockingIssues(collection, [1])).toEqual([]);
  collection['x-freeman'].import.warnings.push({ path: 'collection.bru', block: 'settings', message: 'Collection settings untranslated.', runtime: true });
  expect(importBlockingIssues(collection, [1])).toHaveLength(1);
});

it('persists individual reviews, supports revoking them, and retains native execution restrictions', () => {
  const original = imported();
  const reviewed = JSON.parse(JSON.stringify(reviewImportWarning(original, 0, true)));
  expect(original['x-freeman'].import.warnings[0].reviewed).toBeUndefined();
  expect(prepareRequest(reviewed, badPath).url).toBe('https://example.test/request');
  expect(() => prepareRequest(reviewImportWarning(reviewed, 0, false), badPath)).toThrow('Import review required');
  reviewed.item[0].item[1].item[0].event = [{ script: { exec: ['run()'] } }];
  expect(() => prepareRequest(reviewed, badPath)).toThrow('Scripts are preserved');
  delete reviewed.item[0].item[1].item[0].event;
  reviewed.item[0].item[1].item[0].request.auth = { type: 'oauth2' };
  expect(() => prepareRequest(reviewed, badPath)).toThrow('Authorization type oauth2 is not supported');
});

it('rejects a workflow before sending any steps if a later step needs import review', async () => {
  const collection = imported();
  const workflow = { id: 'flow', name: 'Flow', steps: [{ id: 'first', requestId: 'other' }, { id: 'second', requestId: 'bad' }] };
  expect(workflowIssues(collection, workflow)).toContainEqual(expect.stringContaining('Step 2: Import review required'));
  let sends = 0;
  await expect(runWorkflow(collection, workflow, [], { send: async () => { sends++; } })).rejects.toThrow('Import review required');
  expect(sends).toBe(0);
});

it('uses Bruno precedence through nested scopes and workflow inputs, leaving Postman behavior intact', async () => {
  const collection = reviewImportWarning(imported(), 0, true);
  const environment = [{ key: 'scope', value: 'environment' }, { key: 'base', value: 'https://environment.test' }];
  expect(variablesFor(collection, [1], environment).scope).toBe('environment');
  expect(variablesFor(collection, [0, 0], environment).scope).toBe('folder');
  expect(variablesFor(collection, badPath, environment).scope).toBe('request');
  collection.item[0].item[1].item[0].variable[0].disabled = true;
  expect(variablesFor(collection, badPath, environment).scope).toBe('nested');
  collection.item[0].item[1].variable[0].enabled = false;
  expect(variablesFor(collection, badPath, environment).scope).toBe('folder');
  expect(prepareRequest(collection, badPath, environment, { scope: 'workflow' }).url).toBe('https://environment.test/workflow');
  const workflow = { id: 'flow', name: 'Flow', steps: [{ id: 'step', requestId: 'bad', bindings: [{ id: 'input', name: 'scope', source: 'literal', value: '{{scope}}' }], checks: [{ source: 'body', operator: 'equals', expected: '{{scope}}', selector: '/scope' }] }] };
  const results = await runWorkflow(collection, workflow, environment, { send: async (request) => {
    expect(request.url).toBe('https://environment.test/folder');
    return { status: 200, headers: [], body: '{"scope":"folder"}' };
  } });
  expect(results[0].status).toBe('passed');
  delete collection['x-freeman'].import;
  expect(variablesFor(collection, badPath, environment).scope).toBe('environment');
});
