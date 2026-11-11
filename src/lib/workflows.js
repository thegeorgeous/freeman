import { clone, endpoints, extension, inheritedAuth, requestObject, uid, urlText } from './collection.js';
import { prepareRequest, resolveValue, responseValue, variablesFor } from './execution.js';
import { importBlockingIssues } from './imports.js';
import { scriptCoverage } from './script-conversion.js';

export function newWorkflow() { return { id: uid(), name: 'New workflow', steps: [] }; }
export function newStep(requestId) { return { id: uid(), requestId, bindings: [], checks: [] }; }
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const pointer = (value) => typeof value === 'string' && (value === '' || (value.startsWith('/') && !/~(?![01])/u.test(value)));
const validName = (value) => typeof value === 'string' && value.trim() === value && value.length > 0 && !/[{}]/u.test(value);
const responseSource = (field) => ['body', 'header', 'status'].includes(field.source) && (field.source === 'status' || (field.source === 'header' ? typeof field.selector === 'string' && field.selector.length > 0 : pointer(field.selector)));
function failureKind(row, phase) {
  if (row.status === 'cancelled') return 'cancelled';
  if (row.response) return phase === 'checks' ? 'check-evaluation' : row.checks.some((check) => !check.passed) ? 'check-failed' : 'http-status';
  if (row.error.startsWith('Missing input:')) return 'missing-input';
  if (phase === 'inputs') return 'input-binding';
  if (phase === 'preparation') return 'request-preparation';
  if (row.error === 'Request timed out') return 'timeout';
  if (row.error.startsWith('Could not connect to the server')) return 'connection';
  return 'transport';
}

export function workflowIssues(collection, workflow, environment = []) {
  const issues = [];
  try { extension(collection); } catch (e) { return [e.message]; }
  if (!object(workflow) || typeof workflow.id !== 'string' || !workflow.id || typeof workflow.name !== 'string' || !workflow.name.trim() || !Array.isArray(workflow.steps)) return ['Workflow requires an ID, a name, and a step list.'];
  if (!workflow.steps.length) issues.push('Add at least one endpoint to the workflow.');
  if (workflow.steps.length > 100) issues.push('A workflow can contain at most 100 steps.');
  const list = endpoints(collection);
  const requestIds = new Map();
  for (const endpoint of list) {
    if (!endpoint.item.id) continue;
    if (requestIds.has(endpoint.item.id)) issues.push(`Duplicate endpoint ID: ${endpoint.item.id}`);
    requestIds.set(endpoint.item.id, endpoint);
  }
  const workflowIds = extension(collection).workflows.map((w) => w?.id);
  if (new Set(workflowIds).size !== workflowIds.length) issues.push('Workflow IDs must be unique.');
  const previous = new Set();
  for (const [index, step] of workflow.steps.entries()) {
    const label = `Step ${index + 1}`;
    if (!object(step)) { issues.push(`${label}: invalid step.`); continue; }
    if (typeof step.id !== 'string' || !step.id || previous.has(step.id)) issues.push(`${label}: step ID must be unique.`);
    const endpoint = requestIds.get(step.requestId);
    if (!endpoint) issues.push(`${label}: referenced endpoint no longer exists.`);
    if (!Array.isArray(step.bindings ?? [])) { issues.push(`${label}: bindings must be a list.`); previous.add(step.id); continue; }
    if (!Array.isArray(step.checks ?? [])) { issues.push(`${label}: checks must be a list.`); previous.add(step.id); continue; }
    if (!object(step.overrides ?? {})) issues.push(`${label}: request overrides must be an object.`);
    const variables = endpoint ? variablesFor(collection, endpoint.path, environment) : {};
    const names = new Set();
    for (const binding of step.bindings ?? []) {
      if (!object(binding) || !validName(binding.name)) { issues.push(`${label}: every input needs a valid variable name.`); continue; }
      if (names.has(binding.name)) issues.push(`${label}: duplicate input ${binding.name}.`);
      names.add(binding.name);
      if (binding.source === 'literal') {
        try { resolveValue(binding.value, variables); } catch (e) { issues.push(`${label}, input ${binding.name}: ${e.message}`); }
      } else {
        if (!previous.has(binding.stepId)) issues.push(`${label}, input ${binding.name}: choose an earlier source step (cycles and forward references are not allowed).`);
        if (!responseSource(binding)) issues.push(`${label}, input ${binding.name}: choose a response field with a valid selector.`);
      }
    }
    for (const check of step.checks ?? []) {
      if (!object(check) || !responseSource(check) || !['equals', 'exists', 'type'].includes(check.operator)) issues.push(`${label}: invalid response check.`);
      else {
        if (check.operator === 'type' && !['string', 'number', 'boolean', 'object', 'array', 'null'].includes(check.expected)) issues.push(`${label}: unsupported check type.`);
        if (check.operator === 'equals' && !Object.hasOwn(check, 'expected')) issues.push(`${label}: equality check requires an expected value.`);
        if (check.operator === 'equals') { try { resolveValue(check.expected, { ...variables, ...Object.fromEntries([...names].map((name) => [name, 'declared input'])) }); } catch (e) { issues.push(`${label}: ${e.message}`); } }
      }
    }
    if (endpoint) {
      issues.push(...importBlockingIssues(collection, endpoint.path, step.convertedScripts).map((issue) => `${label}: ${issue}`));
      if (step.convertedScripts !== undefined && !Array.isArray(step.convertedScripts)) issues.push(`${label}: converted script references must be a list.`);
      const overrides = object(step.overrides) ? step.overrides : {};
      for (const key of Object.keys(overrides)) if (!['method', 'url', 'header', 'body', 'auth'].includes(key)) issues.push(`${label}: unsupported request override ${key}.`);
      const request = { ...requestObject(endpoint.item), ...overrides };
      const context = inheritedAuth(collection, endpoint.path, false);
      const coverage = scriptCoverage(collection, endpoint.path, step.convertedScripts);
      if (coverage.unconverted.length || coverage.stale.length) issues.push(`${label}: scripts are present or changed; create a fresh conversion preview or remove/disable unconverted scripts explicitly.`);
      if (request.body?.mode && !request.body.disabled && !['raw', 'urlencoded'].includes(request.body.mode)) issues.push(`${label}: unsupported body format ${request.body.mode}.`);
      const auth = request.auth ?? context.auth;
      if (auth?.type && !['noauth', 'bearer', 'basic', 'apikey'].includes(auth.type)) issues.push(`${label}: unsupported authorization ${auth.type}.`);
      let rawUrl = urlText(request);
      if (object(request.url) && Array.isArray(request.url.query)) rawUrl = rawUrl.replace(/\?[^#]*/, '');
      const templates = [rawUrl, request.method ?? 'GET'];
      if (Array.isArray(request.header)) templates.push(...request.header.filter((h) => !h.disabled).flatMap((h) => [h.key ?? '', h.value ?? '']));
      else if (typeof request.header === 'string') templates.push(request.header);
      if (!request.body?.disabled) {
        if (request.body?.mode === 'raw') templates.push(request.body.raw ?? '');
        else if (request.body?.mode === 'urlencoded') templates.push(...(request.body.urlencoded ?? []).filter((p) => !p.disabled).flatMap((p) => [p.key ?? '', p.value ?? '']));
      }
      if (object(request.url)) {
        templates.push(...(request.url.query ?? []).filter((p) => !p.disabled).flatMap((p) => [p.key ?? '', p.value ?? '']));
        templates.push(...(request.url.variable ?? []).filter((p) => !p.disabled && !names.has(p.key) && !Object.hasOwn(variables, p.key)).map((p) => p.value ?? ''));
      }
      if (auth && auth.type !== 'noauth') templates.push(...(auth[auth.type] ?? []).map((p) => p.value ?? ''));
      const declared = { ...variables, ...Object.fromEntries([...names].map((name) => [name, 'declared input'])) };
      for (const template of templates) {
        try { resolveValue(template, declared); } catch (e) { issues.push(`${label}: ${e.message}`); }
      }
    }
    previous.add(step.id);
  }
  return [...new Set(issues)];
}

export function evaluateChecks(response, checks = [], variables = {}) {
  return checks.map((check) => {
    const expected = check.operator === 'equals' ? resolveValue(check.expected, variables) : check.expected;
    try {
      const actual = responseValue(response, check.source, check.selector ?? '');
      const type = actual === null ? 'null' : Array.isArray(actual) ? 'array' : typeof actual;
      const passed = check.operator === 'exists' || (check.operator === 'type' ? type === expected : equal(actual, expected));
      return { ...check, expected, actual, passed, message: passed ? 'Passed' : `Expected ${check.operator === 'type' ? `type ${expected}` : JSON.stringify(expected)}, received ${JSON.stringify(actual)}` };
    } catch (e) { return { ...check, expected, passed: false, message: e.message }; }
  });
}
function equal(a, b) {
  if (a === b) return true;
  if (!object(a) && !Array.isArray(a)) return false;
  if (a === null || b === null || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && equal(a[key], b[key]));
}

// The application executes the declared list. No inference, alternative paths or model calls.
export async function runWorkflow(collection, workflow, environment, { send, signal, onprogress = () => {} }) {
  const snapshot = clone(collection), plan = clone(workflow), env = clone(environment);
  const issues = workflowIssues(snapshot, plan, env);
  if (issues.length) throw new Error(issues.join('\n'));
  const list = endpoints(snapshot);
  const results = [];
  const completed = new Map();
  let stopped = '';
  let stoppedAt = null;
  for (const [stepIndex, step] of plan.steps.entries()) {
    const endpoint = list.find((e) => e.item.id === step.requestId);
    const row = { stepId: step.id, requestId: step.requestId, name: step.name || endpoint.item.name || 'Request', status: 'pending', checks: [] };
    if (signal?.aborted || stopped) {
      row.status = signal?.aborted ? 'cancelled' : 'blocked'; row.error = stopped || 'Run cancelled'; row.blockedByStep = stoppedAt; results.push(row); onprogress(clone(results)); continue;
    }
    row.status = 'running'; results.push(row); onprogress(clone(results));
    let phase = 'inputs';
    try {
      const inputs = Object.create(null);
      const base = variablesFor(snapshot, endpoint.path, env);
      for (const binding of step.bindings ?? []) {
        inputs[binding.name] = binding.source === 'literal' ? resolveValue(binding.value, base) : responseValue(completed.get(binding.stepId), binding.source, binding.selector ?? '');
      }
      phase = 'preparation';
      const request = prepareRequest(snapshot, endpoint.path, env, inputs, step.overrides ?? {}, step.convertedScripts ?? []);
      if (signal?.aborted) throw new Error('Run cancelled');
      phase = 'transport';
      const response = await send(request, step);
      if (signal?.aborted) throw new Error('Run cancelled');
      row.response = response;
      phase = 'checks';
      row.checks = evaluateChecks(response, step.checks ?? [], { ...base, ...inputs });
      phase = 'status';
      const failedChecks = row.checks.some((check) => !check.passed);
      // With no explicit status check, a non-2xx response is a failed step.
      // An explicit status check allows intentional 401/404/etc. negative tests.
      const implicitFailure = !(step.checks ?? []).some((check) => check.source === 'status' && check.operator === 'equals') && (response.status < 200 || response.status >= 300);
      if (failedChecks || implicitFailure) throw new Error(failedChecks ? 'Declared response check failed' : `HTTP ${response.status}; declare an explicit status check for an expected non-2xx response.`);
      completed.set(step.id, response); row.status = row.checks.length ? 'passed' : 'completed';
    } catch (e) {
      row.status = signal?.aborted ? 'cancelled' : 'failed'; row.error = e.message ?? String(e);
      row.failureKind = failureKind(row, phase);
      stopped = `${row.name}: ${row.error}`;
      stoppedAt = stepIndex + 1;
    }
    onprogress(clone(results));
  }
  return results;
}
