import { parse } from 'acorn';

const pointerToken = (value) => String(value).replace(/~/g, '~0').replace(/\//g, '~1');
const member = (node) => node?.type === 'MemberExpression' && !node.optional
  ? (!node.computed && node.property.type === 'Identifier' ? node.property.name : node.computed && node.property.type === 'Literal' && ['string', 'number'].includes(typeof node.property.value) ? String(node.property.value) : null) : null;
function name(node) {
  if (node?.type === 'Identifier') return node.name;
  const key = member(node);
  return key !== null && name(node.object) ? `${name(node.object)}.${key}` : null;
}
function literal(node) {
  if (node?.type === 'Literal' && !node.regex && !node.bigint && !(typeof node.value === 'number' && !Number.isFinite(node.value))) {
    if (typeof node.value === 'string' && /\{\{[^{}]+\}\}/u.test(node.value)) throw new Error('Literal template text cannot be preserved as a workflow expression.');
    return node.value;
  }
  if (node?.type === 'UnaryExpression' && ['-', '+'].includes(node.operator) && typeof literal(node.argument) === 'number') return node.operator === '-' ? -literal(node.argument) : literal(node.argument);
  if (node?.type === 'ArrayExpression' && node.elements.every(Boolean)) return node.elements.map(literal);
  if (node?.type === 'ObjectExpression') {
    const entries = node.properties.map((property) => {
      if (property.type !== 'Property' || property.kind !== 'init' || property.method || property.computed || property.shorthand) throw new Error('Only literal JSON object values can be converted.');
      const key = property.key.type === 'Identifier' ? property.key.name : String(literal(property.key));
      if (key === '__proto__') throw new Error('Prototype-changing object literals are not supported.');
      return [key, literal(property.value)];
    });
    return Object.fromEntries(entries);
  }
  throw new Error('This expression is not a literal JSON value.');
}
function fixedString(node) {
  const value = literal(node);
  if (typeof value !== 'string' || !value || /[{}]/u.test(value)) throw new Error('Use a fixed, non-empty variable or header name.');
  return value;
}
export function scriptText(event) {
  const exec = event?.script?.exec;
  if (Array.isArray(exec) && exec.every((line) => typeof line === 'string')) return exec.join('\n');
  if (typeof exec === 'string') return exec;
  throw new Error('Script source must be JavaScript text.');
}

// This reads a deliberately small syntax subset. It never evaluates source,
// calls a sandbox API, follows control flow, or invokes user functions.
export function analyzeScript(event) {
  const assignments = [], checks = [], diagnostics = [];
  try {
    const source = scriptText(event);
    if (event.script?.type && event.script.type !== 'text/javascript') throw new Error('Only JavaScript source can be analyzed.');
    if (!['test', 'prerequest'].includes(event.listen)) throw new Error('Unknown script timing.');
    if (source.length > 65536) throw new Error('Script exceeds the 64 KiB conversion limit.');
    const ast = parse(source, { ecmaVersion: 2022, sourceType: 'script', locations: true });
    const aliases = new Map();
    const written = new Map();
    const fail = (node, message) => { throw new Error(`Line ${node?.loc?.start.line ?? 1}: ${message}`); };
    function value(node, depth = 0) {
      if (depth > 64) fail(node, 'Expression nesting exceeds the conversion limit.');
      if (node?.type === 'Identifier' && aliases.has(node.name)) return structuredClone(aliases.get(node.name));
      if (name(node) === 'pm.response.code' || name(node) === 'res.status') return response({ source: 'status', selector: '' }, node);
      if (name(node) === 'res.body') return response({ source: 'body', selector: '' }, node);
      if (node?.type === 'CallExpression' && !node.optional) {
        const method = name(node.callee);
        if (['pm.response.json', 'res.getBody'].includes(method) && !node.arguments.length) return response({ source: 'body', selector: '' }, node);
        if (method === 'res.getStatus' && !node.arguments.length) return response({ source: 'status', selector: '' }, node);
        if (['pm.response.headers.get', 'res.getHeader'].includes(method) && node.arguments.length === 1) return response({ source: 'header', selector: fixedString(node.arguments[0]) }, node);
        if (['pm.environment.get', 'bru.getVar'].includes(method) && node.arguments.length === 1) {
          const key = fixedString(node.arguments[0]);
          return structuredClone(written.get(key) ?? { source: 'variable', variable: key });
        }
      }
      const key = member(node);
      if (key !== null) {
        const parent = value(node.object, depth + 1);
        if (parent.source === 'body') return { ...parent, selector: `${parent.selector}/${pointerToken(key)}` };
      }
      return { source: 'literal', value: literal(node) };
    }
    function response(result, node) {
      if (event.listen !== 'test') fail(node, 'Pre-request scripts cannot read a response.');
      return result;
    }
    function assertion(expression, label) {
      if (event.listen !== 'test') fail(expression, 'Response assertions require a post-response script.');
      if (expression.type !== 'CallExpression' || expression.optional) fail(expression, 'Unsupported assertion.');
      if (name(expression.callee) === 'pm.response.to.have.status' && expression.arguments.length === 1) {
        const expected = literal(expression.arguments[0]);
        if (!Number.isInteger(expected) || expected < 100 || expected > 599) fail(expression, 'Expected a literal HTTP status code.');
        checks.push({ name: label, source: 'status', selector: '', operator: 'equals', expected }); return;
      }
      const method = member(expression.callee);
      let chain = expression.callee.object;
      const modifiers = [];
      while (chain?.type === 'MemberExpression') { modifiers.unshift(member(chain)); chain = chain.object; }
      if (chain?.type !== 'CallExpression' || !['pm.expect', 'expect'].includes(name(chain.callee)) || chain.arguments.length !== 1 || chain.optional) fail(expression, 'Unsupported assertion; use an explicit response status, field equality, existence, or type check.');
      const actual = value(chain.arguments[0]);
      if (actual.source === 'literal') fail(expression, 'Only response values can be checked.');
      const signature = [...modifiers, method].join('.');
      if (['to.equal', 'to.eql', 'to.deep.equal'].includes(signature) && expression.arguments.length === 1) {
        const expected = literal(expression.arguments[0]);
        if (signature === 'to.equal' && expected !== null && typeof expected === 'object') fail(expression, 'Object identity assertions cannot become JSON equality checks; use explicit deep equality.');
        checks.push({ name: label, ...actual, operator: 'equals', expected }); return;
      }
      if (['to.be.a', 'to.be.an'].includes(signature) && expression.arguments.length === 1) {
        const expected = literal(expression.arguments[0]);
        if (!['string', 'number', 'boolean', 'object', 'array', 'null'].includes(expected)) fail(expression, 'Unsupported response type assertion.');
        checks.push({ name: label, ...actual, operator: 'type', expected }); return;
      }
      if (signature === 'to.have.property' && expression.arguments.length === 1 && actual.source === 'body') {
        checks.push({ name: label, ...actual, selector: `${actual.selector}/${pointerToken(fixedString(expression.arguments[0]))}`, operator: 'exists' }); return;
      }
      fail(expression, 'Unsupported assertion chain.');
    }
    function statement(node, inTest = false, label = '') {
      if (node.type === 'EmptyStatement') return;
      if (node.type === 'VariableDeclaration' && !inTest) {
        for (const declaration of node.declarations) {
          if (declaration.id.type !== 'Identifier' || ['pm', 'bru', 'res', 'expect', 'test', 'JSON', 'undefined'].includes(declaration.id.name)) fail(declaration, 'Unsupported or reserved local variable name.');
          if (aliases.has(declaration.id.name)) fail(declaration, 'Redeclared local variables are not supported.');
          aliases.set(declaration.id.name, value(declaration.init));
        }
        return;
      }
      if (node.type !== 'ExpressionStatement' || node.expression.type !== 'CallExpression' || node.expression.optional) fail(node, 'Only recognized variable declarations, variable writes, and response assertions can be converted.');
      const call = node.expression, method = name(call.callee);
      if (['pm.test', 'test'].includes(method) && !inTest) {
        if (call.arguments.length !== 2 || typeof literal(call.arguments[0]) !== 'string') fail(call, 'A test needs a literal name and callback.');
        const callback = call.arguments[1];
        if (!['ArrowFunctionExpression', 'FunctionExpression'].includes(callback.type) || callback.params.length || callback.async || callback.generator) fail(callback, 'Only synchronous test callbacks without parameters can be converted.');
        const testLabel = literal(call.arguments[0]);
        if (callback.body.type === 'BlockStatement') for (const child of callback.body.body) statement(child, true, testLabel);
        else assertion(callback.body, testLabel);
        return;
      }
      if (['pm.environment.set', 'bru.setVar'].includes(method) && !inTest) {
        if (call.arguments.length !== 2) fail(call, 'Variable writes need a fixed name and supported value.');
        const key = fixedString(call.arguments[0]), result = value(call.arguments[1]);
        assignments.push({ name: key, ...result }); written.set(key, result); return;
      }
      assertion(call, label);
    }
    for (const node of ast.body) statement(node);
  } catch (error) { diagnostics.push(error.message); }
  // No partial conversion: one unknown statement keeps the whole script active.
  return { supported: !diagnostics.length, assignments: diagnostics.length ? [] : assignments, checks: diagnostics.length ? [] : checks, diagnostics };
}
