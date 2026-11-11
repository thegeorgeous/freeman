import { describe, it, expect } from 'vitest';
import { isFolder, methodOf } from './tree-utils.js';

describe('isFolder', () => {
  it('is true when the item has an item array', () => {
    expect(isFolder({ name: 'Auth', item: [] })).toBe(true);
  });

  it('is false for a request item', () => {
    expect(isFolder({ name: 'Login', request: { method: 'POST' } })).toBe(false);
  });
});

describe('methodOf', () => {
  it('reads the method from a full request object', () => {
    expect(methodOf({ request: { method: 'POST' } })).toBe('POST');
  });

  it('defaults a shorthand string request to GET', () => {
    expect(methodOf({ request: 'https://example.com' })).toBe('GET');
  });

  it('defaults a methodless request to GET', () => {
    expect(methodOf({ request: {} })).toBe('GET');
  });
});
