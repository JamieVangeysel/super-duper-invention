import type { NormalizedLogRow } from './db.js';
import { ECS_VERSION } from './db.js';

const PINO_LEVELS: Record<number, string> = {
  10: 'TRACE',
  20: 'DEBUG',
  30: 'INFO',
  40: 'WARN',
  50: 'ERROR',
  60: 'FATAL',
};

function firstNonEmpty(...values: unknown[]): string {
  for (const v of values) {
    if (v !== undefined && v !== null && v !== '') return String(v);
  }
  return '';
}

function toIsoString(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Pino emits `time` as epoch milliseconds.
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  }
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function normalizeLevel(raw: Record<string, any>): string {
  const candidate = raw.log?.level ?? raw.level;
  if (typeof candidate === 'number' && PINO_LEVELS[candidate]) {
    return PINO_LEVELS[candidate];
  }
  if (typeof candidate === 'string' && candidate.trim() !== '') {
    return candidate.trim().toUpperCase();
  }
  return 'INFO';
}

function toStatusNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 65535 ? Math.trunc(n) : 0;
}

/**
 * Normalizes standard Pino, `@elastic/ecs-pino-format`-decorated Pino, and
 * raw ECS JSON payloads into one row shape (notes.md section 2).
 */
export function normalizeLogEntry(raw: Record<string, any>): NormalizedLogRow {
  const timestamp =
    toIsoString(raw['@timestamp']) ??
    toIsoString(raw.timestamp) ??
    toIsoString(raw.time) ??
    new Date().toISOString();

  const log_level = normalizeLevel(raw);

  const service_name = firstNonEmpty(
    raw.service?.name,
    typeof raw.service === 'string' ? raw.service : undefined,
    raw.name,
    'unknown-service',
  );
  const service_environment = firstNonEmpty(
    raw.service?.environment,
    raw.env,
    'production',
  );
  const host_name = firstNonEmpty(raw.host?.hostname, raw.host?.name, raw.hostname);

  const trace_id = firstNonEmpty(raw.trace?.id, raw['trace.id'], raw.traceId);
  const span_id = firstNonEmpty(raw.span?.id, raw['span.id'], raw.spanId);

  const http_method = firstNonEmpty(raw.http?.request?.method, raw.req?.method);
  const http_status_code = toStatusNumber(
    raw.http?.response?.status_code ?? raw.res?.statusCode,
  );
  const url_path = firstNonEmpty(raw.url?.path, raw.req?.url);

  const message = firstNonEmpty(raw.message, raw.msg);
  const error_type = firstNonEmpty(raw.error?.type, raw.err?.type, raw.err?.name);
  const error_message = firstNonEmpty(raw.error?.message, raw.err?.message);
  const error_stack_trace = firstNonEmpty(raw.error?.stack_trace, raw.err?.stack);

  // Reconstruct a clean, ECS-compliant document that keeps ALL original
  // fields (spec section 2.6): ECS canonical keys take precedence, the raw
  // payload is spread underneath so nothing is lost from the JSON view.
  const ecsDocument: Record<string, unknown> = {
    ...raw,
    '@timestamp': timestamp,
    ecs: { version: ECS_VERSION },
    log: { ...raw.log, level: log_level },
    service: {
      ...typeof raw.service === 'object' ? raw.service : {},
      name: service_name,
      environment: service_environment,
    },
    host: {
      ...typeof raw.host === 'object' ? raw.host : {},
      hostname: host_name || undefined,
    },
    message,
  };
  if (trace_id) ecsDocument.trace = { ...raw.trace, id: trace_id };
  if (span_id) ecsDocument.span = { ...raw.span, id: span_id };
  if (http_method || http_status_code || url_path) {
    ecsDocument.http = {
      request: { ...raw.http?.request, method: http_method || undefined },
      response: {
        ...raw.http?.response,
        status_code: http_status_code || undefined,
      },
    };
  }
  if (error_type || error_message || error_stack_trace) {
    ecsDocument.error = {
      type: error_type || undefined,
      message: error_message || undefined,
      stack_trace: error_stack_trace || undefined,
    };
  }

  return {
    timestamp,
    log_level,
    service_name,
    service_environment,
    host_name,
    trace_id,
    span_id,
    http_method,
    http_status_code,
    url_path,
    message,
    error_type,
    error_message,
    error_stack_trace,
    raw_ecs: JSON.stringify(ecsDocument),
  };
}
