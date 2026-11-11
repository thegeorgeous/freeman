import { expect, it } from 'vitest';
import { environmentValueKind, environmentValueText, parseEnvironmentValue } from './environment-values.js';

it('keeps imported types through editable text without coercing strings or losing false/zero', () => {
  for (const [kind, value] of [['number', 0], ['number', 2.5], ['boolean', false], ['object', { ids: [1, 2] }], ['object', [false, 0]], ['string', 'false']]) {
    const row = { value, 'x-freeman-valueType': kind };
    expect(environmentValueKind(row)).toBe(kind);
    expect(parseEnvironmentValue(environmentValueText(value), kind)).toEqual(value);
  }
  expect(environmentValueKind({ value: 4 })).toBe('number');
  expect(environmentValueKind({ value: false })).toBe('boolean');
  expect(environmentValueKind({ type: 'secret', value: '', 'x-freeman-valueType': 'number' })).toBe('number');
});

it.each([['', 'number'], ['1oops', 'number'], ['1e999', 'number'], ['"3"', 'number'], ['0', 'boolean'], ['False', 'boolean'], ['null', 'object'], ['1', 'object'], ['{broken', 'object']])('rejects invalid %s input as %s without including its contents in errors', (raw, kind) => {
  expect(() => parseEnvironmentValue(raw, kind)).toThrow(`Enter a valid JSON ${kind} value.`);
});
