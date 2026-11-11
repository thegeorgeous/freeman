import { clone, endpoints, scriptEventsFor, uid } from './collection.js';
import { analyzeScript } from './script-analysis.js';

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
export function scriptCoverage(collection, path, approvals = []) {
  const events = scriptEventsFor(collection, path);
  const covered = (entry) => Array.isArray(approvals) && approvals.some((approval) => approval?.owner === entry.owner && approval.index === entry.index && same(approval.event, entry.event)) && analyzeScript(entry.event).supported;
  const unconverted = events.filter((entry) => !covered(entry));
  const sources = new Set(events.map((entry) => entry.source).filter(Boolean));
  for (const entry of unconverted) sources.delete(entry.source);
  const stale = Array.isArray(approvals) ? approvals.filter((approval) => !events.some((entry) => approval?.owner === entry.owner && approval.index === entry.index && same(approval.event, entry.event))) : [];
  return { unconverted, stale, convertedSources: sources };
}

// Request IDs/order come only from the user's explicit sequence. Nothing chooses
// a producer endpoint, executes JavaScript, or changes shared script events.
export function previewScriptConversion(collection, requestIds, name = 'Converted workflow') {
  if (typeof name !== 'string' || !name.trim()) throw new Error('Give the converted workflow a name.');
  if (!Array.isArray(requestIds) || !requestIds.length || requestIds.length > 100) throw new Error('Choose between 1 and 100 endpoint occurrences in execution order.');
  const available = endpoints(collection);
  const seen = new Set();
  for (const endpoint of available) {
    if (!endpoint.item.id) continue;
    if (seen.has(endpoint.item.id)) throw new Error('Endpoint IDs must be unique before conversion.');
    seen.add(endpoint.item.id);
  }
  const workflow = { id: uid(), name, steps: [] };
  const diagnostics = [], reports = [];
  const values = new Map();
  for (const [position, requestId] of requestIds.entries()) {
    const endpoint = available.find((entry) => entry.item.id === requestId);
    if (!endpoint) throw new Error('A selected endpoint no longer exists.');
    const step = { id: uid(), requestId, bindings: [], checks: [], convertedScripts: [] };
    const events = scriptEventsFor(collection, endpoint.path);
    const runScripts = (timing) => {
      for (const entry of events.filter((entry) => entry.event.listen === timing || (timing === 'prerequest' && !['test', 'prerequest'].includes(entry.event.listen)))) {
        const result = analyzeScript(entry.event);
        reports.push({ step: position + 1, endpoint: endpoint.label, owner: entry.owner, index: entry.index, event: clone(entry.event), ...result });
        if (!result.supported) {
          diagnostics.push(...result.diagnostics.map((message) => `Step ${position + 1} · ${endpoint.label}: ${message}`));
          continue;
        }
        step.convertedScripts.push({ owner: entry.owner, index: entry.index, event: clone(entry.event) });
        step.checks.push(...result.checks.map((check) => ({ id: uid(), ...check })));
        // Getters which occurred before this event's writes read this snapshot.
        const before = new Map(values);
        for (const assignment of result.assignments) {
          const { name: variable, ...source } = assignment;
          let binding;
          if (source.source === 'variable') binding = clone(before.get(source.variable) ?? { source: 'literal', value: `{{${source.variable}}}` });
          else if (source.source === 'literal') binding = source;
          else binding = { ...source, stepId: step.id };
          values.set(variable, binding);
        }
      }
    };
    runScripts('prerequest');
    step.bindings = [...values].map(([variable, binding]) => ({ id: uid(), name: variable, ...clone(binding) }));
    runScripts('test');
    workflow.steps.push(step);
  }
  return { workflow, diagnostics: [...new Set(diagnostics)], reports, convertible: !diagnostics.length };
}
