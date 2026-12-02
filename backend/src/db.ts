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
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BackendConfig {
  // RETENTION_DAYS is interpolated into DDL, so it must be a safe integer.
  const rawRetention = Number.parseInt(env.RETENTION_DAYS ?? '90', 10);
  const retentionDays =
    Number.isFinite(rawRetention) && rawRetention > 0 && rawRetention <= 3650
      ? rawRetention
      : 90;
  return {
    port: Number.parseInt(env.PORT ?? '3000', 10),
    chUrl: env.CH_URL ?? 'http://localhost:8123',
    chDb: env.CH_DB ?? 'logs_db',
    chUser: env.CH_USER ?? 'logger',
    chPassword: env.CH_PASSWORD ?? 'secret_password',
    apiKey: env.LOG_API_KEY ?? 'dev-api-key',
    retentionDays,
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
 * startup idempotent. TTL lives directly on the MergeTree table.
 */
export async function initSchema(client: ClickHouseClient, retentionDays: number): Promise<void> {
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
}
