import { expect, it } from 'vitest';
import { nativeSchema, sameNativeSchema, isNative, nativeId, publicId } from './aistudio-native';

it('adapts types only, including nested arrays and a property actually named type', () => {
  const given = { type: 'object', properties: { type: { type: 'string', enum: ['Shot', 'CUT'] },
    edits: { type: 'array', items: { type: 'integer' } } }, required: ['type'] };
  const converted = nativeSchema(given, '{"type":"OBJECT"}');
  expect(converted).toEqual({ type: 'OBJECT', properties: { type: { type: 'STRING', enum: ['Shot', 'CUT'] },
    edits: { type: 'ARRAY', items: { type: 'INTEGER' } } }, required: ['type'] });
  expect(sameNativeSchema(given, JSON.stringify({ required: given.required, properties: converted.properties, type: 'OBJECT' }))).toBe(true);
  expect(sameNativeSchema(given, JSON.stringify({ ...converted, required: [] }))).toBe(false);
  expect(sameNativeSchema(given, 'invalid')).toBe(false);
  expect(sameNativeSchema(given, '{"type":"object","properties":{"response":{"type":"string"}}}')).toBe(false);
});
it('accepts reordered requirements but never drops or adds one', () => {
  const given = { type: 'object', properties: { b: { type: 'integer' }, a: { type: 'string' } }, required: ['b', 'a'] };
  expect(sameNativeSchema(given, JSON.stringify({ ...given, required: ['a', 'b'], propertyOrdering: ['a', 'b'] }))).toBe(true);
  expect(sameNativeSchema(given, JSON.stringify({ ...given, required: ['a'] }))).toBe(false);
  expect(sameNativeSchema(given, JSON.stringify({ ...given, required: ['a', 'b', 'c'] }))).toBe(false);
});
it('separates ids even if a different client uses the same wire id', () => {
  expect(isNative('vider-123')).toBe(false);
  expect(isNative(nativeId('vider-123'))).toBe(true);
  expect(publicId(nativeId('vider-123'))).toBe('vider-123');
});
