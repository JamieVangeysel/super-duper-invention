import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LogBuffer } from './buffer.js';
import type { NormalizedLogRow } from './db.js';

function fakeClient() {
  const inserts: NormalizedLogRow[][] = [];
  return {
    inserts,
    client: {
      insert: async (opts: { values: NormalizedLogRow[] }) => {
        inserts.push(opts.values);
      },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
  };
}

function row(i: number): NormalizedLogRow {
  return {
    timestamp: new Date(1735689600000 + i).toISOString(),
    log_level: 'INFO',
    service_name: 'svc',
    service_environment: 'test',
    host_name: '',
    trace_id: '',
    span_id: '',
    http_method: '',
    http_status_code: 0,
    url_path: '',
    message: `m${i}`,
    error_type: '',
    error_message: '',
    error_stack_trace: '',
    raw_ecs: '{}',
  };
}

test('flushes when maxSize is reached', async () => {
  const { inserts, client } = fakeClient();
  const buf = new LogBuffer(client, { maxSize: 3, flushIntervalMs: 10_000 });
  for (let i = 0; i < 3; i++) buf.add(row(i));
  // add() flushes asynchronously; await a microtask chain.
  await new Promise((r) => setImmediate(r));
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0].length, 3);
  assert.equal(buf.pending, 0);
  buf.stop();
});

test('flush() drains the queue and is safe when empty', async () => {
  const { inserts, client } = fakeClient();
  const buf = new LogBuffer(client, { maxSize: 100, flushIntervalMs: 10_000 });
  await buf.flush(); // empty: no-op
  buf.add(row(1));
  await buf.flush();
  assert.equal(inserts.length, 1);
  assert.equal(buf.pending, 0);
  buf.stop();
});

test('failed insert re-queues rows', async () => {
  let fail = true;
  const buf = new LogBuffer(
    {
      insert: async () => {
        if (fail) throw new Error('clickhouse down');
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
    { maxSize: 100, flushIntervalMs: 10_000 },
  );
  buf.add(row(1));
  await assert.rejects(() => buf.flush());
  assert.equal(buf.pending, 1);
  fail = false;
  await buf.flush();
  assert.equal(buf.pending, 0);
  buf.stop();
});
