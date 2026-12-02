# super-duper-invention — ECS & Pino-native log platform

In-house, Dockerized log management: **ClickHouse** storage with TTL, a
**Fastify** ingest/query API that normalizes Pino + ECS payloads, a reusable
**pino-clickhouse-transport**, and an **Angular SSR** log explorer.
Spec: [`notes.md`](notes.md) · Plan: [`IMPLEMENTATION_PLAN.md`](IMPLEMENTATION_PLAN.md) ·
Rules: [`AGENTS.md`](AGENTS.md) · Accepted risks: [`RISK.md`](RISK.md)

## Quickstart

```bash
cp .env.example .env          # REQUIRED: compose refuses to start without it
docker compose up -d --build  # clickhouse -> backend:3000 -> frontend:4000
```

`.env` is the single configuration source (see `.env.example`). The secrets
`CLICKHOUSE_PASSWORD` and `LOG_API_KEY` are **required** — compose hard-fails
instead of silently starting on RISK-001 dev defaults. Check the wiring
without building: `docker compose config`.

Ingest a raw Pino line and an ECS line, then query (spec §5 acceptance):

```bash
curl -s -X POST localhost:3000/api/logs \
  -H "x-api-key: dev-api-key" -H "content-type: application/x-ndjson" --data-binary \
'{"level":50,"time":1735689600000,"pid":1,"hostname":"api-1","name":"billing","msg":"Payment failed","err":{"type":"Error","message":"Card declined","stack":"Error: Card declined\n  at charge"}}'

curl -s -X POST localhost:3000/api/logs \
  -H "x-api-key: dev-api-key" -H "content-type: application/json" --data-binary \
'{"@timestamp":"2026-12-02T14:00:00.000Z","log":{"level":"info"},"service":{"name":"auth"},"trace":{"id":"abc-123"},"message":"User signed in"}'

curl -s localhost:3000/api/logs -H "x-api-key: dev-api-key" | jq '.[].message'
curl -s "localhost:3000/api/logs?traceId=abc-123" -H "x-api-key: dev-api-key"
```

The Angular SSR console proxies `/api/*` to the backend on the same origin:
<http://localhost:4000> (paste the API key into the auth bar). The SSR server
rejects any other `Host` with HTTP 400 (anti-SSRF) — when you expose the stack,
add its hostname to `NG_ALLOWED_HOSTS` in `.env` (comma-separated, no port).

Ship logs from any Fastify app with [`pino-clickhouse-transport`](pino-transport/README.md).

## Dev per package

```bash
cd backend       && npm ci && npm test && npm run build
cd pino-transport && npm ci && npm test
cd frontend      && npm ci && npx ng build
```
