import assert from 'node:assert/strict';
import { endpoints } from '../../src/lib/collection.js';
import { prepareRequest } from '../../src/lib/execution.js';
const collection = await Bun.file(new URL('../../examples/postman/dummyjson.postman_collection.json', import.meta.url)).json();
for (const entry of endpoints(collection)) {
  const request=prepareRequest(collection,entry.path);
  // Public verification is read-only. The simulated POST remains available to try manually.
  if(request.method!=='GET') continue;
  const response=await fetch(request.url,{signal:AbortSignal.timeout(15000)});
  assert.equal(response.status,200,entry.item.name);
  const body=await response.json();
  if(entry.item.id==='dummy-test') assert.equal(body.status,'ok');
  if(entry.item.id==='dummy-product' || entry.item.id==='dummy-user') assert.equal(body.id,1);
  if(['dummy-products','dummy-search'].includes(entry.item.id)) assert.ok(Array.isArray(body.products));
  if(entry.item.id==='dummy-categories') assert.ok(Array.isArray(body));
  if(entry.item.id==='dummy-todos') assert.ok(Array.isArray(body.todos));
  console.log(`${response.status} ${entry.item.name}`);
}
