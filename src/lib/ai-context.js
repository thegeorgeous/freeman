import { endpoints, requestObject } from './collection.js';

const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT']);
const states = new Set(['passed', 'completed', 'failed', 'blocked', 'cancelled', 'pending', 'running']);
const failures = new Set(['missing-input', 'input-binding', 'request-preparation', 'connection', 'timeout', 'transport', 'http-status', 'check-evaluation', 'check-failed', 'cancelled']);
const sources = new Set(['body', 'header', 'status']);
const operators = new Set(['equals', 'exists', 'type']);
const types = new Set(['string', 'number', 'boolean', 'object', 'array', 'null']);
const typeOf = (value) => value === undefined ? 'unavailable' : value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
const status = (value) => Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
const count = (value) => Number.isFinite(value) && value >= 0 ? Math.min(Math.round(value), Number.MAX_SAFE_INTEGER) : null;

// Deliberately allowlist scalar facts. No user-authored names, URLs, selectors,
// literals, raw errors, headers, bodies, variables, credentials or source text.
// Ordinals map model explanations to the complete results kept in the local UI.
function stepContext(index, method, result = {}, bindings = [], earlier = new Map()) {
  return {
    step: index + 1,
    method: methods.has(method) ? method : 'OTHER',
    state: states.has(result.status) ? result.status : 'failed',
    failureKind: failures.has(result.failureKind) ? result.failureKind : null,
    blockedByStep: Number.isInteger(result.blockedByStep) && result.blockedByStep > 0 && result.blockedByStep <= index ? result.blockedByStep : null,
    response: result.response ? {
      status: status(result.response.status),
      elapsedMs: count(result.response.elapsedMs),
      bytes: count(result.response.size),
      truncated: result.response.truncated === true,
    } : null,
    inputs: bindings.slice(0, 100).map((binding, i) => ({
      input: i + 1,
      source: binding.source === 'literal' ? 'literal' : sources.has(binding.source) ? binding.source : 'unknown',
      fromStep: binding.source === 'literal' ? null : earlier.get(binding.stepId) ?? null,
    })),
    checks: (result.checks ?? []).slice(0, 100).map((check, i) => ({
      check: i + 1,
      source: sources.has(check.source) ? check.source : 'unknown',
      operator: operators.has(check.operator) ? check.operator : 'unknown',
      passed: check.passed === true,
      expectedType: check.operator === 'type' && types.has(check.expected) ? check.expected : typeOf(check.expected),
      actualType: typeOf(check.actual),
      expectedStatus: check.source === 'status' && check.operator === 'equals' ? status(check.expected) : null,
    })),
  };
}

export function workflowAiContext(collection, workflow, results) {
  const list = endpoints(collection), earlier = new Map();
  const steps = workflow.steps.slice(0, 100).map((step, index) => {
    const endpoint = list.find((entry) => entry.item.id === step.requestId);
    const method = step.overrides?.method ?? (endpoint ? requestObject(endpoint.item).method : undefined) ?? 'GET';
    const result = results.find((entry) => entry.stepId === step.id);
    const summary = stepContext(index, method, result, step.bindings ?? [], earlier);
    earlier.set(step.id, index + 1);
    return summary;
  });
  return { version: 1, scope: 'workflow', steps };
}

export function endpointAiContext(request, response, error = null) {
  return { version: 1, scope: 'endpoint', steps: [stepContext(0, request?.method ?? 'GET', {
    status: error ? 'failed' : response ? 'completed' : 'failed', response,
  })] };
}
