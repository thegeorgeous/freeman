import { clone, endpoints, inheritedAuth, requestObject, urlText } from './collection.js';
import { importBlockingIssues, isBrunoImport } from './imports.js';
import { scriptCoverage } from './script-conversion.js';

const TOKEN = /\{\{([^{}]+)\}\}/g;
const has = (object, key) => Object.hasOwn(object, key);

export function variablesFor(collection, path, environment = []) {
  const values = Object.create(null);
  const rows = [...(collection.variable ?? [])];
  const bruno = isBrunoImport(collection);
  // Bruno: collection < environment < folder (outer to inner) < request.
  // Explicit workflow inputs are applied by the caller after this merge.
  if (bruno) rows.push(...environment);
  let items = collection.item;
  for (const index of path) { const item = items[index]; rows.push(...(item.variable ?? [])); items = item.item; }
  if (!bruno) rows.push(...environment);
  for (const row of rows) if (!row.disabled && row.enabled !== false && row.key) values[row.key] = row.value ?? '';
  return values;
}

export function resolveValue(value, variables, trail = []) {
  if (typeof value === 'string') {
    function lookup(key) {
      if (!has(variables, key)) throw new Error(`Missing input: ${key}`);
      if (trail.includes(key) || trail.length >= 32) throw new Error(`Cyclic variable reference: ${[...trail, key].join(' → ')}`);
      return resolveValue(variables[key], variables, [...trail, key]);
    }
    const full = value.match(/^\{\{([^{}]+)\}\}$/);
    if (full) return clone(lookup(full[1].trim()));
    return value.replace(TOKEN, (_, key) => text(lookup(key.trim())));
  }
  if (Array.isArray(value)) return value.map((v) => resolveValue(v, variables, trail));
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, resolveValue(v, variables, trail)]));
  return value;
}
function text(value) { return typeof value === 'string' ? value : JSON.stringify(value); }
const stringValue = (value, variables) => text(resolveValue(value ?? '', variables));

export function prepareRequest(collection, path, environment = [], inputs = {}, overrides = {}, convertedScripts = []) {
  const endpoint = endpoints(collection).find((e) => e.path.join('.') === path.join('.'));
  if (!endpoint) throw new Error('Endpoint not found');
  const importIssues = importBlockingIssues(collection, path, convertedScripts);
  if (importIssues.length) throw new Error(importIssues.join('\n'));
  const original = requestObject(endpoint.item);
  const request = { ...clone(original), ...clone(overrides) };
  const inherited = inheritedAuth(collection, path, false);
  const coverage = scriptCoverage(collection, path, convertedScripts);
  if (coverage.unconverted.length || coverage.stale.length || overrides.event?.some((event) => event.disabled !== true)) throw new Error('Scripts are preserved but not executed. This request has scripts or a conversion whose source changed. Use a fresh converted workflow, or remove or disable unconverted scripts explicitly. Changed or removed scripts require a new conversion preview.');
  const variables = { ...variablesFor(collection, path, environment), ...inputs };
  const rawUrl = request.url && typeof request.url === 'object' && Array.isArray(request.url.query)
    ? urlText(request).replace(/\?[^#]*/, '') : urlText(request);
  let url = stringValue(rawUrl, variables);
  if (request.url && typeof request.url === 'object') {
    for (const v of request.url.variable ?? []) if (!v.disabled) {
      const resolved = has(inputs, v.key) || has(variables, v.key) ? stringValue(`{{${v.key}}}`, variables) : stringValue(v.value, variables);
      url = url.replace(new RegExp(`:${v.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=/|[?#]|$)`, 'g'), encodeURIComponent(resolved));
    }
  }
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('Use an absolute HTTP or HTTPS URL; check your URL variables.'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only HTTP and HTTPS URLs can be sent.');
  if (request.url && typeof request.url === 'object' && Array.isArray(request.url.query)) {
    parsed.search = '';
    for (const p of request.url.query) if (!p.disabled) parsed.searchParams.append(stringValue(p.key, variables), stringValue(p.value, variables));
  }
  const headers = [];
  if (typeof request.header === 'string') {
    for (const line of request.header.split(/\r?\n/).filter((s) => s.trim())) {
      const i = line.indexOf(':'); if (i < 1) throw new Error('Malformed text header');
      headers.push([line.slice(0, i).trim(), stringValue(line.slice(i + 1).trim(), variables)]);
    }
  } else for (const h of request.header ?? []) if (!h.disabled && h.key) headers.push([stringValue(h.key, variables), stringValue(h.value, variables)]);
  const auth = has(request, 'auth') && request.auth != null ? request.auth : inherited.auth;
  const kind = auth?.type ?? 'noauth';
  const entries = auth?.[kind] ?? [];
  const authValue = (key) => stringValue(entries.find((p) => p.key === key)?.value, variables);
  const setHeader = (key, value) => {
    const old = headers.findIndex(([name]) => name.toLowerCase() === key.toLowerCase());
    if (old >= 0) headers.splice(old, 1);
    headers.push([key, value]);
  };
  if (kind === 'bearer') setHeader('Authorization', `Bearer ${authValue('token')}`);
  else if (kind === 'basic') {
    const credentials = new TextEncoder().encode(`${authValue('username')}:${authValue('password')}`);
    setHeader('Authorization', `Basic ${btoa(Array.from(credentials, (b) => String.fromCharCode(b)).join(''))}`);
  } else if (kind === 'apikey') {
    if (!authValue('key')) throw new Error('API key name is required');
    if (authValue('in') === 'query') parsed.searchParams.set(authValue('key'), authValue('value'));
    else setHeader(authValue('key'), authValue('value'));
  } else if (kind !== 'noauth') throw new Error(`Authorization type ${kind} is not supported yet.`);
  let body = null;
  if (!request.body?.disabled && request.body?.mode) {
    if (request.body.mode === 'raw') {
      const raw = request.body.raw ?? '';
      try { body = JSON.stringify(resolveValue(JSON.parse(raw), variables)); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; body = stringValue(raw, variables); }
      if (request.body.options?.raw?.language === 'json' && !headers.some(([key]) => key.toLowerCase() === 'content-type')) headers.push(['Content-Type', 'application/json']);
    } else if (request.body.mode === 'urlencoded') {
      const params = new URLSearchParams();
      for (const row of request.body.urlencoded ?? []) if (!row.disabled) params.append(stringValue(row.key, variables), stringValue(row.value, variables));
      body = params.toString();
      if (!headers.some(([key]) => key.toLowerCase() === 'content-type')) headers.push(['Content-Type', 'application/x-www-form-urlencoded']);
    } else throw new Error(`Body format ${request.body.mode} is not supported yet. Use raw or URL-encoded data.`);
  }
  return { method: stringValue(request.method ?? 'GET', variables).toUpperCase(), url: parsed.toString(), headers, body, timeoutMs: 30000 };
}

export function responseValue(response, source, selector) {
  if (source === 'status') return response.status;
  if (source === 'header') {
    const values = response.headers.filter(([key]) => key.toLowerCase() === selector.toLowerCase());
    if (!values.length) throw new Error(`Required response header missing: ${selector}`);
    return values.map(([, value]) => value).join(', ');
  }
  if (source !== 'body') throw new Error(`Unknown response source: ${source}`);
  if (response.truncated) throw new Error('Response was truncated; body fields cannot be extracted reliably.');
  let value;
  try { value = JSON.parse(response.body); } catch { throw new Error('Response body is not valid JSON.'); }
  if (selector === '') return value;
  if (!selector.startsWith('/') || /~(?![01])/u.test(selector)) throw new Error('Use a JSON Pointer such as /data/id.');
  for (const token of selector.slice(1).split('/')) {
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
    if (value === null || typeof value !== 'object' || (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key)) || !has(value, key)) throw new Error(`Required response field missing: ${selector}`);
    value = value[key];
  }
  return value;
}
