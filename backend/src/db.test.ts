import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initSchema, loadConfig } from './db.js';

function stubClient() {
  const commands: string[] = [];
  return {
    commands,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    client: { command: async (opts: { query: string }) => void commands.push(opts.query) } as any,
  };
}

test('initSchema creates the table and re-applies the TTL (RISK-004)', async () => {
  const { commands, client } = stubClient();
  await initSchema(client, 30);
  assert.equal(commands.length, 2);
  assert.match(commands[0], /CREATE TABLE IF NOT EXISTS logs/);
  assert.match(commands[1], /ALTER TABLE logs MODIFY TTL toDateTime\(timestamp\) \+ INTERVAL 30 DAY/);
});

test('initSchema refuses retention values that are not safe integers', async () => {
  const { client } = stubClient();
  await assert.rejects(() => initSchema(client, 1.5), RangeError);
  await assert.rejects(() => initSchema(client, 0), RangeError);
  await assert.rejects(() => initSchema(client, 9999), RangeError);
});

test('loadConfig validates the new hardening env vars', () => {
  const defaults = loadConfig({});
  assert.equal(defaults.bufferMaxQueue, 50_000);
  assert.equal(defaults.rateLimitMax, 600);
  assert.equal(defaults.rateLimitWindowMs, 60_000);

  const tuned = loadConfig({
    BUFFER_MAX_QUEUE: '100000',
    RATE_LIMIT_MAX: '0',
    RATE_LIMIT_WINDOW_MS: '120000',
  });
  assert.equal(tuned.bufferMaxQueue, 100_000);
  assert.equal(tuned.rateLimitMax, 0); // 0 = limiter disabled
  assert.equal(tuned.rateLimitWindowMs, 120_000);

  const junk = loadConfig({
    BUFFER_MAX_QUEUE: 'abc',
    RATE_LIMIT_MAX: '-5',
    RATE_LIMIT_WINDOW_MS: '10',
  });
  assert.equal(junk.bufferMaxQueue, 50_000);
  assert.equal(junk.rateLimitMax, 600);
  assert.equal(junk.rateLimitWindowMs, 60_000);
});
