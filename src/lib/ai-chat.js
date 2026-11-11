import { clone, endpoints, extension, inheritedAuth, requestObject, uid, urlText } from './collection.js';
import { variablesFor } from './execution.js';
import { isBrunoImport } from './imports.js';

const vars = (value) => [...JSON.stringify(value ?? '').matchAll(/\{\{([^{}]+)\}\}/g)].map((match) => match[1].trim());
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const keys = (value, allowed) => { if (!object(value) || Object.keys(value).some((key) => !allowed.includes(key))) throw new Error('AI proposed unsupported plan fields. No requests were sent.'); };
const short = (value, max = 160) => [...String(value ?? '')].slice(0, max).join('');
const kind = (value) => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
const sensitive = (key) => /authorization|cookie|password|passwd|secret|token|api[-_]?key|credential/i.test(key);

function variableRows(collection, entry, environment) {
  const scopes = [{ name: 'collection', rows: collection.variable ?? [] }];
  if (isBrunoImport(collection)) scopes.push({ name: 'environment', rows: environment });
  for (const [index, item] of [...entry.parents, entry.item].entries()) scopes.push({ name: index === entry.parents.length ? 'request' : `folder: ${short(item.name)}`, rows: item.variable ?? [] });
  if (!isBrunoImport(collection)) scopes.push({ name: 'environment', rows: environment });
  const effective = new Map();
  for (const scope of scopes) for (const row of scope.rows) if (row.key && !row.disabled && row.enabled !== false) effective.set(row.key, { row, source: scope.name });
  return effective;
}

function requestStructure(request) {
  const fields = [], add = (path, value, location) => {
    if (fields.length < 100) fields.push({ path: short(path, 256), type: kind(value), location, variables: [...new Set(vars(value))].slice(0, 100).map((name) => short(name, 128)) });
  };
  let truncated = false;
  function visit(value, path = '', depth = 0) {
    if (fields.length >= 100 || depth > 6) { truncated = true; return; }
    add(path || '/', value, 'body');
    if (object(value)) for (const [key, child] of Object.entries(value)) visit(child, `${path}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`, depth + 1);
    else if (Array.isArray(value) && value.length) visit(value[0], `${path}/0`, depth + 1);
  }
  const url = urlText(request), query = typeof request.url === 'object' && Array.isArray(request.url.query) ? request.url.query.filter((row) => !row.disabled) : [...new URLSearchParams(url.split('?')[1]?.split('#')[0] ?? '')].map(([key, value]) => ({ key, value }));
  for (const row of query) add(row.key, row.value, 'query');
  for (const row of Array.isArray(request.header) ? request.header.filter((row) => !row.disabled && !sensitive(row.key)) : []) add(row.key, row.value, 'header');
  if (request.body?.mode === 'raw') { try { visit(JSON.parse(request.body.raw)); } catch { add('/', request.body.raw ?? '', 'body'); } }
  else for (const row of Array.isArray(request.body?.[request.body.mode]) ? request.body[request.body.mode] : []) if (!row.disabled) add(row.key, row.value, 'body');
  return { bodyMode: short(request.body?.mode ?? 'none', 32), fields, truncated };
}

export function endpointInputs(collection, entry, environment = []) {
  const request = requestObject(entry.item), url = urlText(request);
  const start = url.indexOf('://'), end = url.indexOf('/', start < 0 ? 0 : start + 3);
  const origin = url.slice(0, end < 0 ? url.length : end);
  const protectedNames = new Set([...vars(origin), ...vars(request.auth ?? inheritedAuth(collection, entry.path, false).auth), ...vars(Array.isArray(request.header) ? request.header.filter((row) => /authorization|cookie|api[-_]?key/i.test(row.key)) : request.header)]);
  for (const [name, { row }] of variableRows(collection, { ...entry, parents: entry.parents ?? [] }, environment)) if (row.type === 'secret' || sensitive(name)) protectedNames.add(name);
  const inputs = [...new Set(vars({ url: request.url, header: request.header, auth: request.auth ?? inheritedAuth(collection, entry.path, false).auth, body: request.body }))].slice(0, 100);
  return { inputs, editableInputs: inputs.filter((name) => !protectedNames.has(name)) };
}

export function chatCatalog(collection, selected = null, workflowId = null, environment = [], workspace = {}) {
  const list = endpoints(collection);
  if (list.length > 100) throw new Error('Chat supports up to 100 endpoints per collection. Choose a smaller collection.');
  const workflows = extension(collection).workflows;
  if (workflows.length > 100) throw new Error('Chat supports up to 100 workflows per collection.');
  return {
    version: 1,
    selectedEndpoint: selected ? list.findIndex((entry) => entry.path.join('.') === selected.join('.')) + 1 || null : null,
    selectedWorkflow: workflows.findIndex((workflow) => workflow.id === workflowId) + 1 || null,
    workspace: { collection: short(collection.info?.name ?? 'Collection'), view: workspace.view ?? (workflowId ? 'workflow' : selected ? 'endpoint' : 'collection'), section: workspace.section ?? 'Body', environment: short(workspace.environment ?? 'Session'), unappliedDraft: !!workspace.unappliedDraft },
    endpoints: list.map((entry, index) => {
      const inputs = endpointInputs(collection, entry, environment), request = requestObject(entry.item);
      const available = variablesFor(collection, entry.path, environment), rows = variableRows(collection, entry, environment);
      const names = [...new Set([...rows.keys(), ...inputs.inputs])];
      if (names.length > 100) throw new Error('Chat supports up to 100 scoped variables per endpoint.');
      return {
        endpoint: index + 1, name: short(entry.item.name ?? `Endpoint ${index + 1}`), folder: short(entry.parents.map((parent) => parent.name).join(' / ')),
        method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE', 'CONNECT'].includes(request.method ?? 'GET') ? request.method ?? 'GET' : 'OTHER',
        ...inputs, availableInputs: inputs.inputs.filter((name) => Object.hasOwn(available, name)),
        variables: names.map((name) => { const declared = rows.get(name), credential = sensitive(name) || declared?.row.type === 'secret' || (inputs.inputs.includes(name) && !inputs.editableInputs.includes(name) && vars(request.auth ?? inheritedAuth(collection, entry.path, false).auth).includes(name)); return { name: short(name, 128), type: declared ? declared.row['x-freeman-valueType'] ?? (credential ? 'secret' : kind(declared.row.value)) : 'unknown', source: declared?.source ?? 'missing', available: Object.hasOwn(available, name), sensitive: credential }; }),
        request: requestStructure(request),
      };
    }),
    workflows: workflows.map((workflow, index) => ({ workflow: index + 1, name: short(workflow.name), endpoints: workflow.steps.map((step) => list.findIndex((entry) => entry.item.id === step.requestId) + 1 || null), steps: workflow.steps.map((step) => ({ bindings: (step.bindings ?? []).map((binding) => ({ name: short(binding.name, 128), source: binding.source, fromStep: workflow.steps.findIndex((source) => source.id === binding.stepId) + 1 || null, selector: short(binding.selector ?? '', 256) })), checks: (step.checks ?? []).map((check) => ({ source: check.source, operator: check.operator, selector: short(check.selector ?? '', 256) })) })) })),
  };
}

export function normalizeAiPlan(collection, proposal, environment = []) {
  keys(proposal, ['name', 'workflow', 'steps']);
  if (typeof proposal.name !== 'string' || !proposal.name.trim() || proposal.name.length > 160) throw new Error('AI plan needs a short name.');
  if (proposal.workflow != null) {
    const workflow = extension(collection).workflows[proposal.workflow - 1];
    if (!Number.isInteger(proposal.workflow) || !workflow || proposal.steps?.length) throw new Error('AI referenced an unavailable workflow or tried to modify it implicitly.');
    return { ...clone(workflow), id: uid(), name: proposal.name };
  }
  if (!Array.isArray(proposal.steps) || !proposal.steps.length || proposal.steps.length > 100) throw new Error('AI plans require 1–100 explicitly listed steps.');
  const list = endpoints(collection), ids = proposal.steps.map(() => uid());
  const steps = proposal.steps.map((step, index) => {
    keys(step, ['endpoint', 'bindings', 'checks']);
    const entry = list[step.endpoint - 1];
    if (!Number.isInteger(step.endpoint) || !entry?.item.id) throw new Error('AI referenced an endpoint outside this collection.');
    const { editableInputs } = endpointInputs(collection, entry, environment);
    if (!Array.isArray(step.bindings) || step.bindings.length > 100 || !Array.isArray(step.checks) || step.checks.length > 100) throw new Error('AI inputs and checks must be bounded lists.');
    const bindings = step.bindings.map((binding) => {
      keys(binding, ['name', 'source', 'value', 'fromStep', 'selector']);
      if (!editableInputs.includes(binding.name)) throw new Error(`AI cannot override input ${binding.name}; server addresses and credentials stay in the environment.`);
      if (binding.source === 'literal') {
        if (!Object.hasOwn(binding, 'value')) throw new Error('Literal AI inputs require a value.');
        return { id: uid(), name: binding.name, source: 'literal', value: clone(binding.value) };
      }
      if (!['body', 'header', 'status'].includes(binding.source) || !Number.isInteger(binding.fromStep) || binding.fromStep < 1 || binding.fromStep > index) throw new Error('AI input must reference an earlier declared step.');
      return { id: uid(), name: binding.name, source: binding.source, selector: binding.selector ?? '', stepId: ids[binding.fromStep - 1] };
    });
    const checks = step.checks.map((check) => { keys(check, ['source', 'selector', 'operator', 'expected']); return { ...clone(check), id: uid() }; });
    return { id: ids[index], requestId: entry.item.id, bindings, checks };
  });
  return { id: uid(), name: proposal.name, steps };
}
