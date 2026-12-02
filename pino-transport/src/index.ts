import build from 'pino-abstract-transport';

export interface ClickhouseTransportOptions {
  /** Base URL of the log platform backend, e.g. http://localhost:3000 */
  url: string;
  /** Value sent as X-API-Key on every ingest request. */
  apiKey?: string;
  /** Overrides/sets service.name on every shipped line. */
  serviceName?: string;
  /** Sets service.environment when the log line doesn't already have one. */
  environment?: string;
  /** Lines per POST (default 25). */
  batchSize?: number;
  /** Max age of a partial batch in ms (default 1000). */
  flushIntervalMs?: number;
}

function warn(msg: string): void {
  process.stderr.write(`[pino-clickhouse-transport] ${msg}\n`);
}

/**
 * Pino worker transport (notes.md section 3). Runs on pino's worker thread,
 * so batching/POSTing never touches the application's main event loop.
 */
export default async function clickhouseTransport(opts: ClickhouseTransportOptions) {
  const endpoint = `${String(opts.url ?? 'http://localhost:3000').replace(/\/+$/, '')}/api/logs`;
  const batchSize = Number.isFinite(opts.batchSize) && Number(opts.batchSize) > 0
    ? Number(opts.batchSize)
    : 25;
  const flushIntervalMs = Number.isFinite(opts.flushIntervalMs) && Number(opts.flushIntervalMs) > 0
    ? Number(opts.flushIntervalMs)
    : 1000;
  const injectService = Boolean(opts.serviceName || opts.environment);

  const headers: Record<string, string> = { 'content-type': 'application/x-ndjson' };
  if (opts.apiKey) headers['x-api-key'] = opts.apiKey;

  let batch: string[] = [];
  let inflight: Promise<void> = Promise.resolve();

  const timer = setInterval(() => {
    inflight = inflight.then(flush, flush);
  }, flushIntervalMs);
  timer.unref?.();

  async function flush(): Promise<void> {
    if (batch.length === 0) return;
    const payload = batch.join('\n');
    const count = batch.length;
    batch = [];
    try {
      const res = await fetch(endpoint, { method: 'POST', headers, body: payload });
      if (!res.ok) {
        warn(`POST ${endpoint} -> HTTP ${res.status}; dropped ${count} line(s)`);
      }
    } catch (err) {
      warn(`POST ${endpoint} failed (${(err as Error).message}); dropped ${count} line(s)`);
    }
  }

  /** Hot path: optionally stamp service fields, otherwise pass the line through untouched. */
  function prepare(chunk: string): string {
    if (!injectService) return chunk;
    try {
      const obj = JSON.parse(chunk) as Record<string, any>;
      const service = typeof obj.service === 'object' && obj.service !== null ? obj.service : {};
      obj.service = {
        ...service,
        name: opts.serviceName ?? service.name ?? obj.name ?? 'unknown-service',
        environment: service.environment ?? opts.environment,
      };
      return JSON.stringify(obj);
    } catch {
      return chunk; // non-JSON line: forward as-is, backend will skip or store raw
    }
  }

  // parse:'lines' keeps raw JSON strings (no double parse); we parse only
  // when service stamping is requested.
  const stream = await build(
    async function (source: AsyncIterable<string>) {
      for await (const chunk of source) {
        batch.push(prepare(chunk));
        if (batch.length >= batchSize) {
          inflight = inflight.then(flush, flush);
        }
      }
      await inflight.catch(() => undefined);
      await flush();
    },
    { parse: 'lines' },
  );
  return stream;
}
