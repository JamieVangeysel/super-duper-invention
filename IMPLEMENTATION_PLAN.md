# IMPLEMENTATION_PLAN.md — ECS/Pino Log Platform (issue #1)

Dated: 2026-12-02 · Source spec: `notes.md` (appendix at the bottom holds the
bot's reasoning) · Repo rules: `AGENTS.md` · Accepted risks: `RISK.md`

This issue is delivered **incrementally** (AGENTS.md rule 3: partial deliveries
reference the issue without a closing keyword). This PR is phase P0+P1-partial.

## Monorepo layout (issue bullets: one subdirectory per independent target)

```
super-duper-invention/
├── docker-compose.yml      # clickhouse + backend + frontend on one bridge net
├── .env.example            # dev defaults, every secret has a RISK entry
├── AGENTS.md               # the five working rules requested in the issue
├── RISK.md                 # accepted/deferred security risks (rule 4)
├── backend/                # Fastify ingest & query API (TypeScript, strict)
│   ├── Dockerfile          # node:22-alpine, multi-stage, non-root
│   └── src/                # db.ts, normalizer.ts, buffer.ts, routes.ts, index.ts
│       └── *.test.ts       # node:test suites (7 passing)
├── pino-transport/         # pino-clickhouse-transport worker package
│   └── src/index.ts        # + test/smoke.mjs (real pino -> HTTP sink)
└── frontend/               # Angular 22 standalone + Signals, SSR enabled
    └── src/                # app shell, log-api.service.ts, server.ts API proxy
```

Decided against wrapping everything in a `log-platform/` parent dir (as the spec
sketch shows): the repo *is* the platform; an extra level would nest the whole
history one floor down for no benefit.

## Phases

| Phase | Scope | Status |
|---|---|---|
| P0 | Repo rules (AGENTS.md), risk register, plan, monorepo scaffold | **this PR** |
| P1 | Backend: ClickHouse schema+TTL, Pino/ECS normalizer, batch buffer, NDJSON/JSON ingest, query/services/health endpoints, API-key auth | **this PR** (unit-tested; not yet run against live ClickHouse) |
| P1b | pino-clickhouse-transport package (worker transport, NDJSON batches, service stamping) | **this PR** (smoke-tested end to end) |
| P1c | Frontend: Angular 22 SSR scaffold, API proxy in server.ts, `log-api.service.ts` typed client | **this PR** (builds clean; UI features pending) |
| P2 | Frontend log console: auth bar (localStorage + `isPlatformBrowser`), filter toolbar (debounced search, level pills, service dropdown, trace-id chip), live tail (2.5s poll, pause on inspect), dark table (#0d1117), row drawer with stack-trace block + ECS/raw tabs + copy JSON | **this PR** (styled + full structured-fields tab; unit tests added, 14/14 green; visual pass pending maintainer) |
| P3 | Docker orchestration verification: `docker compose up -d --build`, spec's acceptance curls (raw-Pino NDJSON + ECS JSON ingest → GET round-trip → SSR render) | next PR — **this host has no Docker**, see Open items |
| P4 | Hardening: buffer max-queue (RISK-003), `ALTER TABLE MODIFY TTL` on startup (RISK-004), constant-time key compare, body-size/rate limits, CI (typecheck+test+build per package) | follow-up |
| P5 | Optional spec follow-ups section 6: `@elastic/ecs-pino-format` inside the transport; Fastify request hooks injecting `trace.id` (W3C traceparent) + `http.*` ECS fields | awaiting maintainer pick |

## Verification done in this PR (2026-12-02, Node 26 host) — P0/P1 (PR #2)

- `backend`: `npm test` → 7/7 pass (normalizer: raw-Pino/ECS/dot-notation/fallbacks;
  buffer: size-flush, drain, failed-insert re-queue). `npm run build` (tsc strict) clean.
- `pino-transport`: `npm test` → build + smoke: real `pino` logger through the
  worker transport into a local HTTP sink — NDJSON framing, `X-API-Key`, batch
  sizes, service stamping, nested-field preservation all asserted.
- `frontend`: `npx ng build` → browser + server bundles generated, no errors.
- Not verified here (honest gap): the compose stack and the spec's four
  acceptance criteria need Docker, which is absent on this machine — tracked as
  the Open-items question on issue #1.

## Verification done in the P2 PR (2026-12-03, same host) — log console

- `npx ng build` clean; component CSS inside the 4 kB warn / 8 kB error budget;
  dark-theme tokens confirmed present in the production bundle
  (`#0d1117` in `styles-*.css`, level palette + `color-mix` in component styles).
- Frontend unit-test harness **added in this PR**: `@angular/build:unit-test`
  (vitest, jsdom via `vitest.config.ts` runnerConfig — no system browser needed).
  The project previously had no `test` target at all; `vitest`+`jsdom` are new
  devDependencies.
- `npm test` → **14/14** across 2 files: `LogApiService` contract (exact routes,
  `x-api-key` header, empty filters never sent) and console behavior (key
  restore from localStorage, no-key guard, 401→actionable message, services
  fetch failure cannot hide loaded rows, key change re-populates services,
  300 ms search debounce, 2.5 s tail poll with pause-while-inspecting,
  raw_ecs flattened to sorted dot-notation with depth/size guards, pretty JSON
  + clipboard feedback, level/http-4xx/5xx badge classes, stack + drawer keys).
- Not verified here (honest gap, unchanged): real-browser *visual* pass — the
  system Chromium on this host can't start (missing `libatk`), so styling was
  verified by bundle inspection + unit-level class/DOM assertions, not pixels.
  Compose acceptance is still the maintainer's Docker gate (Open items 1).

## Key decision reasoning (full version: appendix in notes.md)

1. **`RETENTION_DAYS` is validated, not interpolated blindly** — it is parsed as
   an integer in `loadConfig()` and clamped to 1..3650 before reaching DDL, so
   the env var can never inject SQL (`db.ts`).
2. **`http_status_code` is UInt16-safe by construction** — the normalizer clamps
   to 0..65535 and NaN→0 (`toStatusNumber`), because ClickHouse rejects rows
   outside the column domain and one bad log line must not poison a batch.
3. **Failed inserts re-queue instead of dropping** (buffer.ts) — losing logs
   silently is worse than back-pressure at POC scale; the missing ceiling is
   explicitly recorded as RISK-003 rather than hidden.
4. **`LowCardinality(String)` kept on `error_type`** as specced, even though
   custom error names can be high-cardinality; noted in the appendix with the
   alternative (`String`) if cardinality monitoring complains.
5. **Frontend uses the Angular 22 SSR server entry** (`AngularNodeAppEngine` +
   `createNodeRequestHandler`) rather than the legacy `server.ts` express
   template the spec references — same behaviour (API proxy on the same origin),
   current API surface.
6. **Auth is a global `onRequest` hook scoped to `/api/`** so `/health` stays
   public for the compose healthcheck story, matching the spec's table.
7. **Transport drops batches on upstream failure (stderr warning)** — a logging
   pipeline that blocks or grows unboundedly when its sink is down takes the app
   down with it; lossy-but-bounded is the deliberate choice at this stage.

## Open items / maintainer questions (also posted on issue #1)

1. **Docker verification host** — this build box has no Docker, so compose
   acceptance (spec §5) can't be run by the bot. OK to keep it as your manual
   gate, or point me at a box with Docker?
2. **Commit signing for bot work** (RISK-002) — pick (a) exclude bot from the
   signed-commits rule, (b) issue a signing key, or (c) sign merge commits only.
3. **Spec §6 follow-ups** — pick which of the two extensions lands first (P5).
4. **Frontend depth** — is Angular 22 correct as "latest stable" target, and is
   a separate UI PR (P2) the right granularity vs one mega PR?

