import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FixedWindowRateLimiter } from './rate-limit.js';

test('allows up to max requests, blocks the next with retry-after', () => {
  const limiter = new FixedWindowRateLimiter({ max: 2, windowMs: 1_000 });
  const now = 1_000_000;
  assert.equal(limiter.allow('10.0.0.1', now).allowed, true);
  assert.equal(limiter.allow('10.0.0.1', now + 10).allowed, true);
  const blocked = limiter.allow('10.0.0.1', now + 20);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);
  limiter.stop();
});

test('counters are per key', () => {
  const limiter = new FixedWindowRateLimiter({ max: 1, windowMs: 1_000 });
  const now = 1_000_000;
  assert.equal(limiter.allow('a', now).allowed, true);
  assert.equal(limiter.allow('b', now).allowed, true);
  assert.equal(limiter.allow('a', now).allowed, false);
  limiter.stop();
});

test('window expiry resets the counter', () => {
  const limiter = new FixedWindowRateLimiter({ max: 1, windowMs: 1_000 });
  assert.equal(limiter.allow('a', 1_000_000).allowed, true);
  assert.equal(limiter.allow('a', 1_000_500).allowed, false);
  assert.equal(limiter.allow('a', 1_001_001).allowed, true);
  limiter.stop();
});

test('max=0 disables limiting entirely', () => {
  const limiter = new FixedWindowRateLimiter({ max: 0, windowMs: 1_000 });
  assert.equal(limiter.enabled, false);
  for (let i = 0; i < 50; i++) {
    assert.equal(limiter.allow('a', 1_000_000).allowed, true);
  }
  limiter.stop();
});
