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

test('re-queue after failure is capped: oldest rows drop, counter counts (RISK-003)', async () => {
  let fail = true;
  const inserted: string[][] = [];
  const buf = new LogBuffer(
    {
      insert: async (o: { values: { message: string }[] }) => {
        if (fail) throw new Error('clickhouse down');
        inserted.push(o.values.map((v) => v.message));
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
    { maxSize: 3, flushIntervalMs: 10_000, maxQueueSize: 3 },
  );
  buf.add(row(1));
  buf.add(row(2));
  buf.add(row(3)); // hits maxSize -> flush starts, batch [1,2,3] in flight
  buf.add(row(4)); // arrive in the fresh queue while the insert is failing
  buf.add(row(5));
  await assert.rejects(() => buf.flush());
  // Re-queue puts [1..5] back; cap 3 keeps the three newest.
  assert.equal(buf.pending, 3);
  assert.equal(buf.dropped, 2);
  fail = false;
  await buf.flush();
  // Oldest (m1,m2) gave way; order of the survivors is preserved.
  assert.equal(inserted[0].join(','), 'm3,m4,m5');
  buf.stop();
});

test('adds during a sustained outage stay capped (RISK-003)', async () => {
  const buf = new LogBuffer(
    {
      insert: async () => {
        throw new Error('clickhouse down');
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
    { maxSize: 4, flushIntervalMs: 10_000, maxQueueSize: 4 },
  );
  // Producer outruns the dead sink: the queue must never exceed the cap and
  // loss must be accounted for (inserts never succeed, so the only way rows
  // disappear past the cap is the drop counter).
  for (let i = 1; i <= 20; i++) buf.add(row(i));
  await new Promise((r) => setImmediate(r)); // let failing re-queues settle
  assert.ok(buf.pending <= 4, `pending ${buf.pending} exceeds cap`);
  assert.ok(buf.dropped >= 1, 'overflow must be counted, not silently kept');
  assert.equal(buf.pending + buf.dropped, 20);
  buf.stop();
});
