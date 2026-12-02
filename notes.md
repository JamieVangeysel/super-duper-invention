# Agent Implementation Spec: ECS & Pino-Native Logging Platform (ClickHouse + Fastify + Angular SSR)

## Objective
Build a complete, Dockerized in-house log management platform natively compatible with **Pino** and **Elastic Common Schema (ECS)**:
1. **Database:** ClickHouse with automatic `TTL` expiration, first-class ECS columns (`@timestamp`, `log.level`, `service.name`, `trace.id`, `span.id`, `error.stack_trace`), and a full JSON/String payload store for arbitrary ECS/Pino fields.
2. **Backend API:** TypeScript + Fastify ingestion and query service (`@clickhouse/client`) accepting both **JSON arrays** and **NDJSON streams** (`application/x-ndjson`), normalizing raw Pino logs and ECS-formatted logs into a unified ClickHouse schema via an in-memory batch buffer.
3. **Pino Transport Package/Module:** A reusable `pino-clickhouse-transport` worker module using `pino-abstract-transport` so any Fastify/Node.js backend can ship logs asynchronously off the main event loop.
4. **Frontend UI:** Angular (latest stable, standalone components, Signals, SSR enabled) dark-mode ECS log explorer with trace correlation filtering, stack trace formatting, live tailing, and full ECS JSON inspection.
5. **Orchestration:** A root `docker-compose.yml` linking ClickHouse, the Fastify API, and the Angular SSR server.

---

## Monorepo Directory Structure

```text
log-platform/
├── docker-compose.yml
├── .env.example
├── backend/
│   ├── Dockerfile
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts
│       ├── db.ts
│       ├── normalizer.ts
│       ├── buffer.ts
│       └── routes.ts
├── pino-transport/
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       └── index.ts
└── frontend/
    ├── Dockerfile
    ├── package.json
    └── ... (Angular CLI SSR workspace)
```

---

## 1. Environment & Docker Orchestration

### `.env.example` & `docker-compose.yml`
Configure three services on an internal bridge network:
- **`clickhouse`**:
  - Image: `clickhouse/clickhouse-server:24.8-alpine`
  - Env: `CLICKHOUSE_DB=logs_db`, `CLICKHOUSE_USER=logger`, `CLICKHOUSE_PASSWORD=secret_password`, `CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT=1`
  - Named volume: `clickhouse_data:/var/lib/clickhouse`
  - Healthcheck: `wget --spider -q http://localhost:8123/ping`
  - `ulimits.nofile`: `262144`
- **`backend`**:
  - Build context: `./backend`
  - Port: `3000:3000`
  - Depends on `clickhouse` (`condition: service_healthy`)
  - Env: `PORT=3000`, `CH_URL=http://clickhouse:8123`, `CH_DB=logs_db`, `CH_USER=logger`, `CH_PASSWORD=secret_password`, `LOG_API_KEY=dev-api-key`, `RETENTION_DAYS=90`
- **`frontend`**:
  - Build context: `./frontend`
  - Port: `4000:4000`
  - Depends on `backend`
  - Env: `PORT=4000`, `API_INTERNAL_URL=http://backend:3000`

---

## 2. Backend Specification (`backend/`)

### Dependencies & Tooling
- **Runtime:** Node.js 22 LTS, TypeScript (`strict: true`).
- **Packages:** `fastify`, `@fastify/cors`, `@clickhouse/client`.
- **Dev Packages:** `typescript`, `tsx`, `@types/node`.
- Register a custom Fastify content-type parser for `application/x-ndjson` (and `text/plain`) so Pino transports and log shippers (Vector/Fluent Bit) can stream newline-delimited JSON directly to `POST /api/logs`.

### ClickHouse ECS Schema (`src/db.ts`)
On server startup, initialize `@clickhouse/client` and execute:
```sql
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
TTL toDateTime(timestamp) + INTERVAL \${RETENTION_DAYS} DAY DELETE
SETTINGS index_granularity = 8192;
```

### Pino & ECS Payload Normalizer (`src/normalizer.ts`)
Create a normalization function `normalizeLogEntry(raw: Record<string, any>): NormalizedLogRow` that gracefully handles **standard Pino**, **Pino with `@elastic/ecs-pino-format`**, and **raw ECS JSON**:

1. **Timestamp (`timestamp`):**
   - Check `raw['@timestamp']` (ISO-8601 string) -> `raw.timestamp` -> `raw.time` (Pino epoch milliseconds `number` or ISO string) -> fallback to `new Date().toISOString()`.
2. **Log Level (`log_level`):**
   - Check `raw.log?.level` -> `raw.level`.
   - Map Pino numeric levels if `typeof level === 'number'`:
     - `10` -> `'TRACE'`
     - `20` -> `'DEBUG'`
     - `30` -> `'INFO'`
     - `40` -> `'WARN'`
     - `50` -> `'ERROR'`
     - `60` -> `'FATAL'`
   - Otherwise uppercase string (default `'INFO'`).
3. **Service & Host:**
   - `service_name`: `raw.service?.name ?? raw.service ?? raw.name ?? 'unknown-service'`
   - `service_environment`: `raw.service?.environment ?? raw.env ?? 'production'`
   - `host_name`: `raw.host?.hostname ?? raw.host?.name ?? raw.hostname ?? ''`
4. **Tracing & HTTP (ECS nested or dot-notation):**
   - `trace_id`: `raw.trace?.id ?? raw['trace.id'] ?? raw.traceId ?? ''`
   - `span_id`: `raw.span?.id ?? raw['span.id'] ?? raw.spanId ?? ''`
   - `http_method`: `raw.http?.request?.method ?? raw.req?.method ?? ''`
   - `http_status_code`: Number(`raw.http?.response?.status_code ?? raw.res?.statusCode ?? 0`)
   - `url_path`: `raw.url?.path ?? raw.req?.url ?? ''`
5. **Message & Errors:**
   - `message`: `raw.message ?? raw.msg ?? ''`
   - `error_type`: `raw.error?.type ?? raw.err?.type ?? raw.err?.name ?? ''`
   - `error_message`: `raw.error?.message ?? raw.err?.message ?? ''`
   - `error_stack_trace`: `raw.error?.stack_trace ?? raw.err?.stack ?? ''`
6. **Full ECS Document (`raw_ecs`):**
   - Reconstruct a clean ECS-compliant JSON object (ensuring `@timestamp`, `ecs: { version: '8.11.0' }`, `log: { level }`, `service: { name, environment }`, `message`, plus all original fields) and `JSON.stringify` it into `raw_ecs`.

### Write Buffer (`src/buffer.ts`)
- Buffer normalized rows in memory.
- Flush when buffer reaches **500 entries** OR every **1000ms** (whichever occurs first) via `client.insert({ table: 'logs', values: batch, format: 'JSONEachRow' })`.
- Flush remaining items on `SIGINT` / `SIGTERM` before process exit.

### API Endpoints (`src/routes.ts`)
Protect all `/api/*` routes with an `onRequest` hook verifying `x-api-key === process.env.LOG_API_KEY` (`401 Unauthorized` if invalid).

1. **`GET /health`** (Public): Pings ClickHouse, returns `{ status: 'ok' }`.
2. **`POST /api/logs`**:
   - Accepts a single JSON object, a JSON array of objects, or newline-delimited JSON (`application/x-ndjson`).
   - Passes each item through `normalizeLogEntry`, pushes to the buffer, and returns `202 Accepted` `{ queued: number }`.
3. **`GET /api/logs`**:
   - Query params:
     - `q?: string` — case-insensitive search across `message`, `error_message`, and `raw_ecs` using ClickHouse parameterized queries.
     - `level?: string` — exact match on `log_level`.
     - `service?: string` — exact match on `service_name`.
     - `traceId?: string` — exact match on `trace_id` (enables one-click distributed trace filtering).
     - `from?: string` / `to?: string` — ISO-8601 timestamp bounds.
     - `limit?: number` — default `100`, max `1000`.
   - Orders by `timestamp DESC` and returns rows with parsed `raw_ecs` JSON.
4. **`GET /api/services`**:
   - Returns `SELECT DISTINCT service_name FROM logs ORDER BY service_name ASC` as `string[]`.

---

## 3. Reusable Pino Transport (`pino-transport/`)

Create a clean, zero-overhead Pino worker transport package (`pino-clickhouse-transport`) using `pino-abstract-transport` and native Node `fetch`:
- Accepts options: `{ url: string, apiKey: string, serviceName?: string, environment?: string, batchSize?: number, flushIntervalMs?: number }`.
- Batches log lines emitted by Pino's worker thread and POSTs them as `application/x-ndjson` with header `X-API-Key` to `${url}/api/logs`.
- Include a `README.md` inside `pino-transport/` showing how any Fastify app configures it:
  ```ts
  import Fastify from 'fastify';

  const app = Fastify({
    logger: {
      level: 'info',
      transport: {
        target: 'pino-clickhouse-transport',
        options: {
          url: process.env.LOG_PLATFORM_URL,
          apiKey: process.env.LOG_API_KEY,
          serviceName: 'orders-api',
          environment: process.env.NODE_ENV,
        },
      },
    },
  });
  ```

---

## 4. Frontend Specification (`frontend/`)

### Setup & Architecture
- Scaffold a new Angular application with **SSR enabled** (`ng new frontend --ssr --style=css --standalone`).
- Use Angular **Signals** (`signal`, `computed`, `effect`) and `HttpClient` (`withFetch()`).
- Proxy `/api/*` requests in `server.ts` to `API_INTERNAL_URL` so SSR and browser requests share the same origin without CORS issues.

### UI & Features
Build a dark-mode ECS developer log console (`#0d1117` background, monospace log table):
1. **Auth Bar:** `API Key` input saved in `localStorage` (guarded with `isPlatformBrowser`).
2. **Filter Toolbar:**
   - Full-text search input (debounced 300ms + instant on `Enter`).
   - Level filter pills (`ALL`, `FATAL`, `ERROR`, `WARN`, `INFO`, `DEBUG`, `TRACE`).
   - Service dropdown populated via `GET /api/services`.
   - Active `trace.id` filter chip (appears when user clicks a trace ID in a log row; clears filter on click).
   - Live Tail toggle (polls GET `/api/logs` every 2.5s; auto-pauses when inspecting a row).
3. **ECS Log Stream Table**:
	• Columns: @timestamp (UTC), log.level (color-coded badge), service.name, HTTP (optional badge e.g. POST 500), trace.id (clickable short hash to filter by trace), and message.
	• Expandable Row Drawer:
		• Formatted red stack trace block if error.stack_trace is present.
		• Tabs to toggle between Structured ECS Fields and Raw ECS JSON with a "Copy JSON" button.

## 5. Verification & Acceptance Criteria

### Before finishing, verify the following:
1. Run docker compose up -d --build and confirm clickhouse, backend, and frontend start cleanly.
2. Test raw Pino NDJSON ingestion ({"level":50,"time":1735689600000,"pid":1,"hostname":"api-1","name":"billing","msg":"Payment failed","err":{"type":"Error","message":"Card declined","stack":"Error: Card declined\n at charge..."}}) via curl -H "Content-Type: application/x-ndjson" to POST http://localhost:3000/api/logs.
3. Test ECS JSON ingestion ({"@timestamp":"2026-12-02T14:00:00.000Z","log":{"level":"info"},"service":{"name":"auth"},"trace":{"id":"abc-123"},"message":"User signed in"}) to POST http://localhost:3000/api/logs.
4. Confirm GET http://localhost:3000/api/logs returns both normalized logs and http://localhost:4000 renders them via Angular SSR with working trace filtering and stack trace drawers.

## 6. FollowUp
If you want to extend this spec further before handing it to your agent, let me know if you'd like:
**Official `@elastic/ecs-pino-format` integration** added directly into the `pino-transport` wrapper so all local stdout logs in your Fastify services also emit pure ECS JSON
**Automatic Fastify request/response hooks** (`onRequest` / `onResponse`) snippet for injecting `trace.id` (`x-request-id` / W3C `traceparent`) and `http.request.*` / `http.response.*` ECS fields into every Pino log

---

## Appendix — Bot thoughts & decision reasoning (vangeysel-bot, 2026-12-02, issue #1)

### Scope split
The issue asks for a "first implementation plan and/or POC". I split it: this PR
lands the plan + rules + a **working** backend core, transport package and SSR
scaffold (all unit/smoke/build verified), while the full log-console UI (P2) and
the Docker acceptance run (P3) follow as separate PRs. Rationale: each increment
is independently reviewable, and the risky part (ingestion correctness against
the ECS mapping table) is testable without any UI.

### Ingestion & storage
- **Timestamp precedence `@timestamp > timestamp > time > now`** exactly as
  spec'd; epoch-number `time` is treated as milliseconds (Pino's contract).
  Parsed values are normalised to UTC ISO with milliseconds so the DateTime64(3)
  column never sees mixed precision.
- **Level mapping** covers numeric Pino levels 10–60 and string levels
  (uppercased); unknown/missing → `INFO`. The ECS doc rewrite stores the
  *normalised* level so downstream filters (`level=ERROR`) can't miss rows whose
  source said `error`/`50`.
- **UInt16 guard on `http_status_code`**: ClickHouse inserts reject NaN or
  out-of-range values and would fail the whole 500-row batch, so the normalizer
  clamps to 0..65535 — a single malformed field must cost one column value, not
  499 other rows.
- **`raw_ecs` keeps everything**: original payload is spread *under* the
  canonical ECS keys, so custom fields (pino `pid`, user keys) survive the JSON
  view while `@timestamp`/`ecs.version`/`log.level`/`service.*` are guaranteed.
- **Buffer flush contract (500 rows / 1000 ms, SIGINT/SIGTERM drain)** with
  in-flight coalescing so a timer tick and a size-trigger can't double-insert.
  Failed flushes prepend the batch back (no silent loss); the unbounded-queue
  consequence is an explicit RISK-003, not an accident.
- **`RETENTION_DAYS` → DDL is the one string-into-SQL seam in the system**, so it
  is validated as an integer (default 90, clamped 1..3650) before interpolation.
  Follow-up: `ALTER TABLE ... MODIFY TTL` at startup so retention changes apply
  to existing tables (RISK-004).
- **Indexes**: kept `tokenbf_v1` on message/raw_ecs and `bloom_filter` on
  trace_id. Note for expectations: tokenburst filters only materialise once parts
  exceed `index_granularity`/min-bytes thresholds — tiny dev datasets will table
  scan; correctness unaffected, don't benchmark TTL/indexes on toy data.
- **`error_type` stays `LowCardinality(String)`** per spec; if custom exception
  names push dictionary cardinality high, the fix is plain `String`, cheap in a
  later migration.

### Transport package
- Runs on pino's worker thread (`pino-abstract-transport`, `parse:'lines'`), so
  serialisation/batching never blocks the main loop; service stamping only
  re-parses lines when `serviceName`/`environment` are actually configured.
- **Deliberately lossy when the sink is down** (stderr warning + drop): a logger
  that blocks or buffers unboundedly on a dead platform takes the emitting
  service down with it. Bounded loss is the correct trade for an in-house log
  pipeline; retries/backpressure belong in pino's own level controls.
- Published name `pino-clickhouse-transport` + README example = drop-in for any
  Fastify app; semver starts at 0.1.0 (pre-1.0 = contract may still move).

### Frontend
- Angular **22** standalone + Signals + SSR (`outputMode: server`); the spec's
  "server.ts proxy" role is filled by the Angular-22 server entry
  (`AngularNodeAppEngine` + express middleware) forwarding `/api/*` to
  `API_INTERNAL_URL` with `x-api-key` passthrough — one origin, no CORS.
- API key lives in `localStorage` behind `isPlatformBrowser` (SSR-safe) per spec;
  XSS-readable by design for an in-house dev console — flagged, not hidden.
- `log-api.service.ts` centralises query-param building so the P2 UI (pills,
  trace chip, live tail) is view code only.

### Ops
- ClickHouse is **not** port-published to the host (only the backend reaches it
  on the bridge network) — reduces the blast radius of the shared dev
  credentials; recorded as control RISK-006.
- Compose healthcheck uses the spec's `wget --spider` ping; backend starts only
  after `service_healthy`.
