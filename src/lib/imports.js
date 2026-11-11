import { clone, endpoints } from './collection.js';
import { scriptCoverage } from './script-conversion.js';

export function isBrunoImport(collection) {
  const report = collection?.['x-freeman']?.import;
  return report?.format === 'bruno' && report.version === 1;
}

// Source references survive endpoint/folder renames and native save/reopen.
// Collection scope notices affect every endpoint; local notices follow the
// original request or ancestor folder, including newly added descendants.
export function importWarningsFor(collection, path, convertedScripts = []) {
  if (!isBrunoImport(collection)) return [];
  const endpoint = endpoints(collection).find((entry) => entry.path.join('.') === path.join('.'));
  if (!endpoint) return [];
  const sources = new Set([ 'collection.bru', 'bruno.json', ...endpoint.parents.map((item) => item._bruno?.source), endpoint.item._bruno?.source ]);
  sources.delete(undefined);
  const { convertedSources } = scriptCoverage(collection, path, convertedScripts);
  return (collection['x-freeman'].import.warnings ?? []).filter((warning) => warning.runtime === true && warning.reviewed !== true && sources.has(warning.path)
    && !(['script:pre-request', 'script:post-response', 'tests'].includes(warning.block) && convertedSources.has(warning.path)));
}

export function importBlockingIssues(collection, path, convertedScripts = []) {
  return importWarningsFor(collection, path, convertedScripts).map((warning) => `Import review required: ${warning.path}${warning.block ? ` · ${warning.block}` : ''}. ${warning.message} Review and handle this notice in the Bruno import report before running.`);
}

export function reviewImportWarning(collection, index, reviewed) {
  if (!isBrunoImport(collection) || !collection['x-freeman'].import.warnings?.[index]) throw new Error('Import notice not found');
  const next = clone(collection);
  next['x-freeman'].import.warnings[index].reviewed = reviewed;
  return next;
}
