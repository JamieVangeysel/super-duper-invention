# super-duper-invention — ECS & Pino-native log platform

In-house, Dockerized log management: **ClickHouse** storage with TTL, a
**Fastify** ingest/query API that normalizes Pino + ECS payloads, a reusable
**pino-clickhouse-transport**, and an **Angular SSR** log explorer.
Spec: [`notes.md`](notes.md) · Plan: [`IMPLEMENTATION_PLAN.md`](IMPLEMENTATION_PLAN.md) ·
Rules: [`AGENTS.md`](AGENTS.md) · Accepted risks: [`RISK.md`](RISK.md)

## Quickstart

```bash
cp .env.example .env          # dev defaults; change before any real use
docker compose up -d --build  # clickhouse -> backend:3000 -> frontend:4000
```

Ingest a raw Pino line and an ECS line:

```bash
curl -s -X POST localhost:3000/api/logs \
  -H "x-api-key: dev-api-key" -H "content-type: application/x-ndjson" --data-binary \
'{"level":50,"time":1735689600000,"pid":1,"hostname":"api-1","name":"billing","msg":"Payment failed","err":{"type":"Error","message":"Card declined","stack":"Error: Card declined\n  at charge"}}'

curl -s localhost:3000/api/logs -H "x-api-key: dev-api-key" | jq '.[].message'
```

Ship logs from any Fastify app with [`pino-clickhouse-transport`](pino-transport/README.md).

## Dev per package

```bash
cd backend       && npm ci && npm test && npm run build
cd pino-transport && npm ci && npm test
cd frontend      && npm ci && npx ng build
```
