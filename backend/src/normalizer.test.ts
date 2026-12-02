import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLogEntry } from './normalizer.js';

test('raw Pino entry: numeric level, epoch ms time, err.* error fields', () => {
  const row = normalizeLogEntry({
    level: 50,
    time: 1735689600000,
    pid: 1,
    hostname: 'api-1',
    name: 'billing',
    msg: 'Payment failed',
    err: { type: 'Error', message: 'Card declined', stack: 'Error: Card declined\n at charge' },
  });
  assert.equal(row.timestamp, '2025-01-01T00:00:00.000Z');
  assert.equal(row.log_level, 'ERROR');
  assert.equal(row.service_name, 'billing');
  assert.equal(row.host_name, 'api-1');
  assert.equal(row.message, 'Payment failed');
  assert.equal(row.error_type, 'Error');
  assert.equal(row.error_message, 'Card declined');
  assert.match(row.error_stack_trace, /Card declined/);
  const ecs = JSON.parse(row.raw_ecs);
  assert.equal(ecs['@timestamp'], '2025-01-01T00:00:00.000Z');
  assert.equal(ecs.ecs.version, '8.11.0');
  assert.equal(ecs.log.level, 'ERROR'); // normalized level wins in the ECS doc
});

test('ECS entry: nested log.level, service.name, trace.id', () => {
  const row = normalizeLogEntry({
    '@timestamp': '2026-12-02T14:00:00.000Z',
    log: { level: 'info' },
    service: { name: 'auth' },
    trace: { id: 'abc-123' },
    message: 'User signed in',
  });
  assert.equal(row.timestamp, '2026-12-02T14:00:00.000Z');
  assert.equal(row.log_level, 'INFO');
  assert.equal(row.service_name, 'auth');
  assert.equal(row.trace_id, 'abc-123');
  assert.equal(row.message, 'User signed in');
});

test('dot-notation ECS fields (trace.id / http.request.method) are understood', () => {
  const row = normalizeLogEntry({
    timestamp: '2026-01-01T00:00:00Z',
    level: 'warn',
    service: 'gateway',
    'trace.id': 't-9',
    'span.id': 's-1',
    http: { request: { method: 'POST' }, response: { status_code: 500 } },
    message: 'boom',
  });
  assert.equal(row.log_level, 'WARN');
  assert.equal(row.service_name, 'gateway');
  assert.equal(row.trace_id, 't-9');
  assert.equal(row.span_id, 's-1');
  assert.equal(row.http_method, 'POST');
  assert.equal(row.http_status_code, 500);
});

test('missing level and time fall back to INFO and ingestion time', () => {
  const before = Date.now();
  const row = normalizeLogEntry({ message: 'orphan' });
  assert.equal(row.log_level, 'INFO');
  assert.equal(row.service_name, 'unknown-service');
  assert.ok(Date.parse(row.timestamp) >= before - 1000);
});
