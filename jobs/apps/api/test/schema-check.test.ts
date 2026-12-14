// The bridge's small JSON schema check (docs/design/aistudio-swap-plan.md 2.5) and its JSON finder.
import { describe, expect, it } from 'vitest';
import { jsonIn, schemaMismatch } from '../src/schema-check.js';

const ENVELOPE = {
  type: 'object', required: ['say', 'calls', 'answer'], propertyOrdering: ['say', 'calls', 'answer'],
  properties: {
    say: { type: 'string' },
    calls: { type: 'array', maxItems: 2, items: { type: 'object', required: ['name', 'arguments'], properties: { name: { type: 'string', enum: ['read_file', 'write_file'] }, arguments: { type: 'string' } } } },
    answer: { type: 'string' },
  },
};

describe('schemaMismatch', () => {
  it('passes a fitting value, ignoring keywords it does not check', () => {
    expect(schemaMismatch({ say: '', calls: [{ name: 'read_file', arguments: '{"path":"a"}' }], answer: '' }, ENVELOPE)).toBeNull();
    expect(schemaMismatch(3, { type: 'number', description: 'x', format: 'int' })).toBeNull();
    expect(schemaMismatch(null, { type: 'string', nullable: true })).toBeNull();
    expect(schemaMismatch(1, { anyOf: [{ type: 'string' }, { type: 'integer' }] })).toBeNull();
    expect(schemaMismatch('a', { type: ['string', 'null'] })).toBeNull();
  });
  it('names the first misfit with its path', () => {
    expect(schemaMismatch({ say: '', answer: '' }, ENVELOPE)).toBe('$.calls is required');
    expect(schemaMismatch({ say: 1, calls: [], answer: '' }, ENVELOPE)).toBe('$.say is integer, not string');
    expect(schemaMismatch({ say: '', calls: [{ name: 'rm', arguments: '' }], answer: '' }, ENVELOPE)).toBe('$.calls[0].name is not one of "read_file", "write_file"');
    expect(schemaMismatch({ say: '', calls: [{}, {}, {}], answer: '' }, ENVELOPE)).toBe('$.calls has 3 items, more than 2');
    expect(schemaMismatch([], { type: 'object' })).toBe('$ is array, not object');
    expect(schemaMismatch(1.5, { type: 'integer' })).toBe('$ is number, not integer');
    expect(schemaMismatch(true, { anyOf: [{ type: 'string' }, { type: 'integer' }] })).toMatch(/fits none of anyOf/);
  });
});

describe('jsonIn', () => {
  it('reads the whole text, a fenced block, or the first balanced object that parses', () => {
    expect(jsonIn(' {"a":1} ')).toEqual({ a: 1 });
    expect(jsonIn('Here:\n```json\n{"a":[1,2]}\n```\nDone.')).toEqual({ a: [1, 2] });
    expect(jsonIn('So {not json} then {"b":"}{"} end')).toEqual({ b: '}{' });
    expect(jsonIn('no json here')).toBeUndefined();
  });
});
