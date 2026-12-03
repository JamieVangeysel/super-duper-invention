import { createClient, type ClickHouseClient } from '@clickhouse/client';

export const ECS_VERSION = '8.11.0';

export interface NormalizedLogRow {
  timestamp: string;
  log_level: string;
  service_name: string;
  service_environment: string;
  host_name: string;
  trace_id: string;
  span_id: string;
  http_method: string;
  http_status_code: number;
  url_path: string;
  message: string;
  error_type: string;
  error_message: string;
  error_stack_trace: string;
  raw_ecs: string;
}

export interface BackendConfig {
  port: number;
  chUrl: string;
  chDb: string;
  chUser: string;
  chPassword: string;
  apiKey: string;
  retentionDays: number;
  /** LogBuffer queue ceiling (BUFFER_MAX_QUEUE env, RISK-003). */
  bufferMaxQueue: number;
  /** Requests per window per client IP on /api/*; 0 disables (P4). */
  rateLimitMax: number;
  rateLimitWindowMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BackendConfig {
  // RETENTION_DAYS is interpolated into DDL, so it must be a safe integer.
  const rawRetention = Number.parseInt(env.RETENTION_DAYS ?? '90', 10);
  const retentionDays =
    Number.isFinite(rawRetention) && rawRetention > 0 && rawRetention <= 3650
      ? rawRetention
      : 90;
  // P4/RISK-003: the queue ceiling gets the same validated-integer treatment
  // as RETENTION_DAYS, so an env typo can never produce a NaN or absurd cap.
  const rawMaxQueue = Number.parseInt(env.BUFFER_MAX_QUEUE ?? '50000', 10);
  const bufferMaxQueue =
    Number.isFinite(rawMaxQueue) && rawMaxQueue >= 1_000 && rawMaxQueue <= 5_000_000
      ? rawMaxQueue
      : 50_000;
  const rawRateMax = Number.parseInt(env.RATE_LIMIT_MAX ?? '600', 10);
  const rateLimitMax = Number.isFinite(rawRateMax) && rawRateMax >= 0 ? rawRateMax : 600;
  const rawWindowMs = Number.parseInt(env.RATE_LIMIT_WINDOW_MS ?? '60000', 10);
  const rateLimitWindowMs =
    Number.isFinite(rawWindowMs) && rawWindowMs >= 1_000 && rawWindowMs <= 3_600_000
      ? rawWindowMs
      : 60_000;
  return {
    port: Number.parseInt(env.PORT ?? '3000', 10),
    chUrl: env.CH_URL ?? 'http://localhost:8123',
    chDb: env.CH_DB ?? 'logs_db',
    chUser: env.CH_USER ?? 'logger',
    chPassword: env.CH_PASSWORD ?? 'secret_password',
    apiKey: env.LOG_API_KEY ?? 'dev-api-key',
    retentionDays,
    bufferMaxQueue,
    rateLimitMax,
    rateLimitWindowMs,
  };
}

export function createDb(config: BackendConfig): ClickHouseClient {
  return createClient({
    url: config.chUrl,
    username: config.chUser,
    password: config.chPassword,
    database: config.chDb,
    request_timeout: 30_000,
  });
}

/**
 * Creates the ECS table from notes.md section 2. IF-NOT-EXISTS makes
 * startup idempotent. The TTL lives on the MergeTree table itself, and is
 * additionally re-applied with ALTER MODIFY TTL on every startup so a later
 * RETENTION_DAYS change also reaches an already-existing table (RISK-004).
 */
export async function initSchema(client: ClickHouseClient, retentionDays: number): Promise<void> {
  // Belt-and-braces: loadConfig clamps, but the value is interpolated into
  // SQL, so the DDL path itself refuses anything that is not a safe integer.
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
    throw new RangeError(`retentionDays must be an integer in 1..3650, got ${retentionDays}`);
  }
  const ddl = `
CREATE TABLE IF NOT EXISTS logs (
    timestamp DateTime64(3, 'UTC'),
    log_level LowCardinality(String),
    service_name LowCardinality(String),
    service_environment LowCardinality(String),
    host_name LowCardinality(String),
    trace_id String,
    span_id String,
    http_method LowCardinality(String),
    http_status_code UInt16,
    url_path String,
    message String,
    error_type LowCardinality(String),
    error_message String,
    error_stack_trace String,
    raw_ecs String,
    INDEX idx_msg message TYPE tokenbf_v1(32768, 3, 0) GRANULARITY 4,
    INDEX idx_raw raw_ecs TYPE tokenbf_v1(32768, 3, 0) GRANULARITY 4,
    INDEX idx_trace trace_id TYPE bloom_filter(0.01) GRANULARITY 4
)
ENGINE = MergeTree()
PARTITION BY toYYYYMM(timestamp)
ORDER BY (service_name, log_level, timestamp)
TTL toDateTime(timestamp) + INTERVAL ${retentionDays} DAY DELETE
SETTINGS index_granularity = 8192;`;
  await client.command({ query: ddl });
  // RISK-004: CREATE TABLE IF NOT EXISTS only bakes the TTL in at table
  // creation, so changing RETENTION_DAYS later would silently not apply to
  // an existing table. ALTER ... MODIFY TTL is metadata-only and idempotent;
  // running it on every startup makes the configured retention authoritative.
  await client.command({
    query: `ALTER TABLE logs MODIFY TTL toDateTime(timestamp) + INTERVAL ${retentionDays} DAY`,
  });
}
