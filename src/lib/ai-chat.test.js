import { it, expect } from 'vitest';
import { chatCatalog, normalizeAiPlan, endpointInputs } from './ai-chat.js';
import { ensureRequestIds } from './collection.js';
import { workflowIssues } from './workflows.js';
import fs from 'node:fs';
const source = () => JSON.parse(fs.readFileSync(new URL('../../tests/fixtures/orders.freeman.json', import.meta.url)));

it('shares declaration labels and input availability without URLs, values or script source', () => {
  const collection = source(); collection.variable.push({key:'token',value:'PRIVATE_SENTINEL'});
  collection.item[0].event=[{script:{exec:['PRIVATE_SENTINEL']}}];
  collection.item[0].request.url='https://PRIVATE_SENTINEL.test/login';
  const catalog=chatCatalog(collection,[1]);
  expect(catalog.selectedEndpoint).toBe(2); expect(catalog.endpoints[1].availableInputs).toContain('token');
  expect(catalog.endpoints[1].editableInputs).not.toContain('token');
  expect(JSON.stringify(catalog)).not.toContain('PRIVATE_SENTINEL');
});
it('protects server and authorization inputs while allowing path/body test data', () => {
  const collection=source(), entry={item:collection.item[3],path:[3]};
  expect(endpointInputs(collection,entry)).toEqual({inputs:['baseUrl','orderId','token'],editableInputs:['orderId']});
});
it('does not let AI override designated secrets used outside authorization fields', () => {
  const collection=source(); collection.item[0].request.body={mode:'raw',raw:'{"password":"{{credential}}"}'};
  const environment=[{key:'credential',type:'secret',value:''}];
  expect(chatCatalog(collection,null,null,environment).endpoints[0].editableInputs).not.toContain('credential');
  expect(()=>normalizeAiPlan(collection,{name:'Bad',steps:[{endpoint:1,bindings:[{name:'credential',source:'literal',value:'new'}],checks:[]}]},environment)).toThrow('cannot override');
});
it('creates editable declared plans without mutating shared endpoints', () => {
  const collection=ensureRequestIds(source()), original=JSON.stringify(collection);
  const plan=normalizeAiPlan(collection,{name:'Read a specific order',steps:[{endpoint:4,bindings:[{name:'orderId',source:'literal',value:4}],checks:[{source:'status',selector:'',operator:'equals',expected:200}]}]});
  expect(plan.steps[0].requestId).toBe('get'); expect(plan.steps[0].bindings[0].value).toBe(4);
  expect(workflowIssues(collection,plan,[{key:'token',value:'local'}])).toEqual([]);
  expect(JSON.stringify(collection)).toBe(original);
});
it('rejects invented requests, request overrides, protected inputs and forward references', () => {
  const collection=source();
  for(const step of [
    {endpoint:999,bindings:[],checks:[]},
    {endpoint:1,url:'https://unexpected.test',bindings:[],checks:[]},
    {endpoint:1,bindings:[{name:'baseUrl',source:'literal',value:'https://unexpected.test'}],checks:[]},
    {endpoint:4,bindings:[{name:'orderId',source:'body',fromStep:1,selector:'/id'}],checks:[]},
  ]) expect(()=>normalizeAiPlan(collection,{name:'Bad',steps:[step]})).toThrow();
});
it('reuses an existing declared workflow without losing bindings, checks or unknown metadata', () => {
  const collection=source();collection['x-freeman'].workflows[0].steps[0].future={keep:true};
  const plan=normalizeAiPlan(collection,{name:'Order test',workflow:1,steps:[]});
  expect(plan.steps).toEqual(collection['x-freeman'].workflows[0].steps);
  expect(plan.id).not.toBe(collection['x-freeman'].workflows[0].id);
  expect(()=>normalizeAiPlan(collection,{name:'Bad',workflow:1,steps:[{endpoint:1}]})).toThrow();
});
it('bounds catalog size rather than silently hiding endpoints from the model', () => {
  const collection=source();collection.item=Array.from({length:101},(_,i)=>({...collection.item[0],id:String(i)}));
  expect(()=>chatCatalog(collection)).toThrow('100 endpoints');
});

it('refreshes the current editor focus and sends scoped variable metadata and request structure', () => {
  const collection = source();
  collection.item = [{ name: 'Orders folder', variable: [{ key: 'orderId', value: 7 }], item: collection.item }];
  const environment = [{ key: 'orderId', value: 12 }, { key: 'token', type: 'secret', value: 'PRIVATE_SENTINEL' }];
  const catalog = chatCatalog(collection, [0, 1], null, environment, { view: 'endpoint', section: 'Headers', environment: 'Development', unappliedDraft: true });
  expect(catalog.workspace).toEqual({ collection: 'Orders demo', view: 'endpoint', section: 'Headers', environment: 'Development', unappliedDraft: true });
  expect(catalog.selectedEndpoint).toBe(2);
  expect(catalog.endpoints[1]).toMatchObject({ folder: 'Orders folder', request: { bodyMode: 'raw', fields: expect.arrayContaining([{ path: '/product', type: 'string', location: 'body', variables: [] }]) }, variables: expect.arrayContaining([{ name: 'orderId', type: 'number', source: 'environment', available: true, sensitive: false }, { name: 'token', type: 'secret', source: 'environment', available: true, sensitive: true }]) });
  expect(catalog.workflows[0].steps[2].bindings[1]).toEqual({ name: 'orderId', source: 'body', fromStep: 2, selector: '/id' });
  expect(JSON.stringify(catalog)).not.toContain('PRIVATE_SENTINEL');
  expect(JSON.stringify(catalog)).not.toContain('demo-token');
  expect(chatCatalog(collection, null, 'existing-flow', environment, { view: 'workflow', section: 'Workflow' })).toMatchObject({ selectedEndpoint: null, selectedWorkflow: 2 });
});

it('distinguishes missing variables, bounds body structure and never shares literal field values', () => {
  const collection = source();
  collection.item[0].request.url = '{{baseUrl}}/login?search={{search}}&password=PRIVATE_SENTINEL';
  collection.item[0].request.body = { mode: 'raw', raw: JSON.stringify({ password: 'PRIVATE_SENTINEL', payload: { order: '{{orderId}}' }, array: [{ id: 1 }] }) };
  const endpoint = chatCatalog(collection, [0]).endpoints[0];
  expect(endpoint.variables.find((variable) => variable.name === 'search')).toMatchObject({ available: false, source: 'missing' });
  expect(endpoint.request.fields).toContainEqual({ path: '/payload/order', type: 'string', location: 'body', variables: ['orderId'] });
  expect(endpoint.request.fields).toContainEqual({ path: 'search', type: 'string', location: 'query', variables: ['search'] });
  expect(JSON.stringify(endpoint)).not.toContain('PRIVATE_SENTINEL');
  collection.item[0].request.body = { mode: 'raw', raw: JSON.stringify(Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`field${index}`, index]))) };
  expect(chatCatalog(collection).endpoints[0].request).toMatchObject({ truncated: true, fields: expect.any(Array) });
  expect(chatCatalog(collection).endpoints[0].request.fields.length).toBe(100);
  collection.item[0].request.body = { mode: 'file', file: { src: '/PRIVATE_SENTINEL' } };
  expect(chatCatalog(collection).endpoints[0].request.fields.every((field) => field.location !== 'body')).toBe(true);
  expect(JSON.stringify(chatCatalog(collection))).not.toContain('PRIVATE_SENTINEL');
});
