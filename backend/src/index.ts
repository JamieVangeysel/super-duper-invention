import Fastify from 'fastify';
import cors from '@fastify/cors';
import { createDb, initSchema, loadConfig } from './db.js';
import { LogBuffer } from './buffer.js';
import { registerAuthHook, registerRoutes } from './routes.js';
import { FixedWindowRateLimiter, registerRateLimitHook } from './rate-limit.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const client = createDb(config);

  await initSchema(client, config.retentionDays);

  const app = Fastify({
    logger: true,
    // Cap ingestion body size; oversized NDJSON bursts are rejected 413.
    bodyLimit: 32 * 1024 * 1024,
  });
  await app.register(cors, { origin: true });

  // NDJSON / text/plain parser so Pino transports, Vector, Fluent Bit etc.
  // can stream newline-delimited JSON straight into POST /api/logs.
  app.addContentTypeParser(
    ['application/x-ndjson', 'application/json-lines', 'text/plain'],
    { parseAs: 'string' },
    (_req, body, done) => {
      try {
        const lines = String(body)
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l.length > 0);
        done(null, lines.map((l) => JSON.parse(l)));
      } catch (err) {
        done(err as Error, undefined);
      }
    },
  );

  const buffer = new LogBuffer(client, { maxQueueSize: config.bufferMaxQueue });
  buffer.start();

  // Rate-limit BEFORE auth so over-limit clients never reach the key
  // comparison (P4; RATE_LIMIT_MAX=0 disables for trusted LANs).
  const limiter = new FixedWindowRateLimiter({
    max: config.rateLimitMax,
    windowMs: config.rateLimitWindowMs,
  });
  registerRateLimitHook(app, limiter);

  registerAuthHook(app, config);
  registerRoutes(app, client, buffer);

  const shutdown = async (signal: string) => {
    app.log.info?.(`received ${signal}, flushing buffer (${buffer.pending} rows)...`);
    buffer.stop();
    limiter.stop();
    try {
      await buffer.flush();
    } catch (err) {
      app.log.error?.(err);
    }
    await app.close();
    await client.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.port, host: '0.0.0.0' });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
