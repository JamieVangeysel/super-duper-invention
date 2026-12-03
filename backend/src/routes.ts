import type { FastifyInstance } from 'fastify';
import type { ClickHouseClient } from '@clickhouse/client';
import type { BackendConfig, NormalizedLogRow } from './db.js';
import type { LogBuffer } from './buffer.js';
import { normalizeLogEntry } from './normalizer.js';
import { keyEquals } from './auth.js';

interface QueryParams {
  q?: string;
  level?: string;
  service?: string;
  traceId?: string;
  from?: string;
  to?: string;
  limit?: string;
}

/** Register API key auth for every /api/* route (health stays public).
 *  The comparison is constant-time over SHA-256 digests (P4, RISK-001). */
export function registerAuthHook(app: FastifyInstance, config: BackendConfig): void {
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return;
    if (!keyEquals(request.headers['x-api-key'], config.apiKey)) {
      await reply.code(401).send({ error: 'Unauthorized' });
    }
  });
}

/** Normalize + enqueue one raw log record. Returns accepted count. */
function ingest(body: unknown, buffer: LogBuffer): number {
  const items: Record<string, any>[] = Array.isArray(body)
    ? (body as Record<string, any>[])
    : [body as Record<string, any>];
  let queued = 0;
  for (const item of items) {
    if (item === null || typeof item !== 'object') continue;
    buffer.add(normalizeLogEntry(item));
    queued++;
  }
  return queued;
}

export function registerRoutes(
  app: FastifyInstance,
  client: ClickHouseClient,
  buffer: LogBuffer,
): void {
  app.get('/health', async () => {
    await client.query({ query: 'SELECT 1', format: 'JSONEachRow' });
    return { status: 'ok' };
  });

  app.post('/api/logs', async (request, reply) => {
    // request.body is: an array for JSON object/array bodies, or a
    // Record[] parsed by the NDJSON content-type parser (see index.ts).
    const queued = ingest(request.body, buffer);
    if (queued === 0) {
      return reply.code(400).send({ error: 'No valid log records in payload' });
    }
    return reply.code(202).send({ queued });
  });

  app.get('/api/logs', async (request) => {
    const { q, level, service, traceId, from, to, limit } = request.query as QueryParams;

    const where: string[] = [];
    const query_params: Record<string, string | number> = {};
    if (q) {
      where.push('(message ILIKE {q:String} OR error_message ILIKE {q:String} OR raw_ecs ILIKE {q:String})');
      query_params.q = `%${q}%`;
    }
    if (level) {
      where.push('log_level = {level:String}');
      query_params.level = level.toUpperCase();
    }
    if (service) {
      where.push('service_name = {service:String}');
      query_params.service = service;
    }
    if (traceId) {
      where.push('trace_id = {traceId:String}');
      query_params.traceId = traceId;
    }
    if (from) {
      where.push('timestamp >= {from:DateTime64(3)}');
      query_params.from = new Date(from).toISOString().replace('T', ' ').slice(0, 23);
    }
    if (to) {
      where.push('timestamp <= {to:DateTime64(3)}');
      query_params.to = new Date(to).toISOString().replace('T', ' ').slice(0, 23);
    }
    const rawLimit = Number.parseInt(limit ?? '100', 10);
    const maxLimit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 1000) : 100;

    const rows = await client
      .query({
        query: `SELECT * FROM logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                ORDER BY timestamp DESC LIMIT {limit:UInt16}`,
        query_params: { ...query_params, limit: maxLimit },
        format: 'JSONEachRow',
      })
      .then(async (rs) => (await rs.json<NormalizedLogRow>()).map((row) => ({
        ...row,
        raw_ecs: safeParseJson(row.raw_ecs),
      })));

    return rows;
  });

  app.get('/api/services', async () => {
    const rows = await client
      .query({
        query: 'SELECT DISTINCT service_name FROM logs ORDER BY service_name ASC',
        format: 'JSONEachRow',
      })
      .then(async (rs) => (await rs.json<{ service_name: string }>()).map((r) => r.service_name));
    return rows;
  });
}

function safeParseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
