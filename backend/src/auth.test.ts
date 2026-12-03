import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyEquals } from './auth.js';

test('keyEquals accepts the exact key', () => {
  assert.equal(keyEquals('s3cret-key', 's3cret-key'), true);
});

test('keyEquals rejects wrong keys of the same length', () => {
  assert.equal(keyEquals('s3cret-kay', 's3cret-key'), false);
});

test('keyEquals rejects keys of different length without throwing', () => {
  // Plain timingSafeEqual throws on length mismatch — the digest step must
  // keep this a safe boolean comparison.
  assert.equal(keyEquals('short', 's3cret-key'), false);
  assert.equal(keyEquals('', 's3cret-key'), false);
});

test('keyEquals rejects missing/array header values', () => {
  assert.equal(keyEquals(undefined, 's3cret-key'), false);
  assert.equal(keyEquals(['s3cret-key', 's3cret-key'], 's3cret-key'), false);
});
