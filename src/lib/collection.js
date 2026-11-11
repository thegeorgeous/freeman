export const SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
export const clone = (value) => JSON.parse(JSON.stringify(value));
export const uid = () => crypto.randomUUID();

export function newCollection(name = 'Untitled collection') {
  return { info: { name, schema: SCHEMA }, item: [] };
}

export function endpoints(collection) {
  const result = [];
  function visit(items, path = [], parents = []) {
    for (const [index, item] of (items ?? []).entries()) {
      const next = [...path, index];
      if (Array.isArray(item.item)) visit(item.item, next, [...parents, item]);
      else if (item.request != null) result.push({ item, path: next, parents, label: [...parents.map((p) => p.name), item.name ?? 'Untitled request'].join(' / ') });
    }
  }
  visit(collection?.item);
  return result;
}

export function itemAt(collection, path) {
  let items = collection.item;
  let item;
  for (const index of path) { item = items[index]; items = item.item; }
  return item;
}

export function requestObject(item) {
  return typeof item.request === 'string' ? { method: 'GET', url: item.request } : item.request ?? {};
}

export function urlText(request) {
  const url = request?.url;
  if (typeof url === 'string') return url;
  if (!url) return '';
  if (url.raw) return url.raw;
  const host = Array.isArray(url.host) ? url.host.join('.') : url.host ?? '';
  const path = Array.isArray(url.path) ? url.path.join('/') : url.path ?? '';
  const query = (url.query ?? []).filter((p) => !p.disabled).map((p) => `${p.key}${p.value == null ? '' : `=${p.value}`}`).join('&');
  return `${url.protocol ? `${url.protocol}://` : ''}${host}${url.port ? `:${url.port}` : ''}${path ? `/${path}` : ''}${query ? `?${query}` : ''}${url.hash ? `#${url.hash}` : ''}`;
}

// Keep URL annotations while updating the standard components with the edited raw URL.
export function editedUrl(original, raw) {
  if (!original || typeof original === 'string') return raw;
  const match = raw.match(/^([a-z][a-z\d+.-]*):\/\/([^/?#]+)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i);
  if (!match) throw new Error('Use an absolute URL (variables such as {{baseUrl}} are supported in a string URL). Edit the URL object in Native request for other shapes.');
  const [, protocol, authority, path, query, hash] = match;
  const hostMatch = authority.match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/);
  if (!hostMatch) throw new Error('URL credentials are not supported here. Use the Authorization section.');
  const next = { ...original, raw, protocol, host: hostMatch[1].split('.'), path: path.replace(/^\//, '').split('/').filter(Boolean) };
  if (hostMatch[2]) next.port = hostMatch[2]; else delete next.port;
  if (hash !== undefined) next.hash = hash; else delete next.hash;
  const previous = [...(original.query ?? [])];
  next.query = query === undefined || query === '' ? [] : query.split('&').map((pair) => {
    const split = pair.indexOf('=');
    const key = split < 0 ? pair : pair.slice(0, split);
    const index = previous.findIndex((p) => p.key === key && !p.disabled);
    const old = index < 0 ? {} : previous.splice(index, 1)[0];
    return { ...old, key, value: split < 0 ? null : pair.slice(split + 1) };
  });
  next.query.push(...previous.filter((p) => p.disabled));
  return next;
}

export function extension(collection) {
  const ext = collection?.['x-freeman'];
  if (ext === undefined) return { version: 1, workflows: [] };
  if (!ext || ext.version !== 1 || !Array.isArray(ext.workflows)) throw new Error('Unsupported Freeman workflow extension. It will be preserved, but workflows cannot be edited or run.');
  const named = (value) => value && typeof value === 'object' && typeof value.id === 'string' && value.id.length > 0;
  if (ext.workflows.some((w) => !named(w) || typeof w.name !== 'string' || !Array.isArray(w.steps) || w.steps.some((s) => !named(s) || typeof s.requestId !== 'string' || !Array.isArray(s.bindings ?? []) || !Array.isArray(s.checks ?? []) || (s.bindings ?? []).some((b) => !named(b)) || (s.checks ?? []).some((c) => !named(c))))) throw new Error('Malformed Freeman workflow definitions. The extension is preserved; repair its structure before editing workflows.');
  const unique = (values) => new Set(values.map((value) => value.id)).size === values.length;
  if (!unique(ext.workflows) || ext.workflows.some((w) => !unique(w.steps) || w.steps.some((s) => !unique(s.bindings ?? []) || !unique(s.checks ?? [])))) throw new Error('Workflow, step, input, and check IDs must be unique within their scope. The extension is preserved.');
  return ext;
}

export function setWorkflows(collection, workflows) {
  const next = clone(collection);
  next['x-freeman'] = { ...extension(next), workflows };
  return next;
}

export function ensureRequestIds(collection) {
  const next = clone(collection);
  const used = new Set();
  for (const { item } of endpoints(next)) {
    if (item.id !== undefined && (typeof item.id !== 'string' || !item.id)) throw new Error('Endpoint IDs must be non-empty strings before workflows can reference them.');
    if (item.id && used.has(item.id)) throw new Error(`Duplicate endpoint ID: ${item.id}. Fix it before creating workflows.`);
    if (item.id) used.add(item.id);
  }
  for (const { item } of endpoints(next)) if (!item.id) { item.id = uid(); used.add(item.id); }
  return next;
}

export function workflowsUsing(collection, requestId) {
  if (!requestId) return [];
  return extension(collection).workflows.flatMap((workflow) => {
    const occurrences = workflow.steps.filter((s) => s.requestId === requestId);
    return occurrences.length ? [{ workflow, occurrences }] : [];
  });
}

export function postmanExport(collection) {
  const result = clone(collection);
  delete result['x-freeman'];
  return result;
}

export function inheritedAuth(collection, path, includeRequest = true) {
  let auth = collection.auth;
  let items = collection.item;
  let scripted = (collection.event ?? []).some((e) => e.disabled !== true);
  for (const index of path) {
    const item = items[index];
    if (item.auth != null) auth = item.auth;
    scripted ||= (item.event ?? []).some((e) => e.disabled !== true);
    if (item.request && typeof item.request === 'object') {
      if (includeRequest && item.request.auth != null) auth = item.request.auth;
      scripted ||= (item.request.event ?? []).some((e) => e.disabled !== true);
    }
    items = item.item;
  }
  return { auth, scripted };
}

export function scriptEventsFor(collection, path) {
  const events = [];
  function collect(owner, value, source) {
    for (const [index, event] of (value?.event ?? []).entries()) if (event.disabled !== true) events.push({ owner, index, event, source });
  }
  collect('collection', collection, 'collection.bru');
  let items = collection.item;
  const current = [];
  for (const index of path) {
    current.push(index);
    const item = items[index];
    const owner = current.join('.');
    collect(owner, item, item._bruno?.source);
    if (item.request && typeof item.request === 'object') collect(`${owner}:request`, item.request, item._bruno?.source);
    items = item.item;
  }
  return events;
}
