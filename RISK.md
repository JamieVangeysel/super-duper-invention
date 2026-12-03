# RISK.md — Deliberately accepted / deferred security risks

Per AGENTS.md rule 4, any security risk knowingly accepted or deferred is logged
here the moment the code ships. Resolved entries move to `Status: Resolved`
(history is kept, never deleted).

Entry format: `RISK-NNN — title` with fields: Status, Date, Description, Impact,
Mitigation, Revisit by.

---

## RISK-001 — Placeholder credentials and single shared API key
- **Status:** Accepted (local/dev scope)
- **Date:** 2026-12-02
- **Description:** `.env.example` and `docker-compose.yml` defaults ship known
  dev credentials (`secret_password`, `dev-api-key`). The ingest/query API has one
  shared static key (`x-api-key`) for all clients — no per-service keys, no
  rotation, no rate limiting.
- **Impact:** Anyone on the compose network (or holding the dev key) can ingest
  arbitrary logs and read all logs across services.
- **Mitigation:** `.env` is gitignored; compose keeps ClickHouse unpublished to
  the host. Backend compares the key with Fastify header lookup — move to a
  constant-time compare and per-tenant keys before any multi-team use.
- **Revisit by:** first deployment outside localhost.
- **Update (2026-12-03, branch `fix/backend-hardening-p4`):** the constant-time
  compare is done (`auth.ts`, SHA-256 digests + `timingSafeEqual`), and /api/*
  now has a per-client-IP fixed-window rate limit (`RATE_LIMIT_MAX`, default
  600/min, `0` disables). Still open in this entry: per-tenant keys, rotation.

## RISK-002 — Bot commits cannot be cryptographically signed
- **Status:** Open (maintainer decision pending, issue #1)
- **Date:** 2026-12-02
- **Description:** AGENTS.md rule 5 requires signed commits. GitHub App
  identities (vangeysel-bot) cannot produce verified signatures — signing is tied
  to user keys, not App installations.
- **Impact:** Bot-authored commits show "Unverified" on GitHub; supply-chain
  guarantee of rule 5 is incomplete for agent work.
- **Mitigation:** Options for the maintainer: (a) exclude the bot identity from a
  "require signed commits" branch-protection rule, (b) give agents a signing key
  bound to a machine user, (c) require signed merge commits only. Decision to be
  recorded in issue #1.
- **Revisit by:** before this repo gains external consumers.

## RISK-003 — Buffer re-queue on ClickHouse failure is unbounded
- **Status:** Resolved (2026-12-03, branch `fix/backend-hardening-p4`)
- **Date:** 2026-12-02
- **Description:** `LogBuffer` prepends failed batches back onto the queue
  (no silent drops), but the queue has no ceiling while ClickHouse stays down.
- **Impact:** Sustained ClickHouse outage grows backend memory until OOM; logs
  are lost in that crash anyway.
- **Mitigation:** Add a max-queue policy (drop-oldest + counter metric) before
  production use.
- **Revisit by:** backend hardening phase (IMPLEMENTATION_PLAN.md P4).
- **Resolution:** `LogBuffer` now caps its queue (`BUFFER_MAX_QUEUE`, default
  50 000 rows). Overflow drops the oldest rows and increments a visible
  `buffer.dropped` counter (one-time stderr warning). The residual loss
  trade-off is tracked as RISK-007.

## RISK-004 — RETENTION_DAYS only applies to freshly created tables
- **Status:** Resolved (2026-12-03, branch `fix/backend-hardening-p4`)
- **Date:** 2026-12-02
- **Description:** Schema uses `CREATE TABLE IF NOT EXISTS` with the TTL baked
  into DDL; changing `RETENTION_DAYS` later does not alter an existing table.
- **Impact:** Operators may believe data expires under a newer retention setting
  while old partitions still carry the original TTL.
- **Mitigation:** On startup, additionally run
  `ALTER TABLE logs MODIFY TTL toDateTime(timestamp) + INTERVAL N DAY` (idempotent),
  or document the manual step. Tracked in IMPLEMENTATION_PLAN.md P4.
- **Revisit by:** before retention guarantees matter (compliance/PII logs).
- **Resolution:** `initSchema()` now additionally runs
  `ALTER TABLE logs MODIFY TTL toDateTime(timestamp) + INTERVAL N DAY` on every
  startup (metadata-only, idempotent), so `RETENTION_DAYS` is authoritative for
  existing tables too. The interpolated value is range-validated in
  `initSchema()` itself, not just `loadConfig()`.

## RISK-005 — No TLS and no origin restriction for the ingest/query API
- **Status:** Accepted (compose LAN scope)
- **Date:** 2026-12-02
- **Description:** Backend serves plain HTTP on `0.0.0.0:3000` and registers CORS
  with `origin: true` (reflect-any).
- **Impact:** API key + log payloads travel in cleartext; any browser origin can
  call the API if it can reach the port and knows the key.
- **Mitigation:** Terminate TLS at a reverse proxy, pin allowed origins, or bind
  the published port to 127.0.0.1 when not in use.
- **Revisit by:** any network exposure beyond localhost/LAN.

## RISK-006 — ClickHouse kept off the host network (control)
- **Status:** Control in place
- **Date:** 2026-12-02
- **Description:** The spec listed no ports for ClickHouse; we deliberately do not
  publish 8123/9000 to the host so only the backend (same compose network) can
  reach the database with the shared `logger` credentials.
- **Impact:** None — reduces RISK-001 blast radius.
- **Mitigation:** N/A (this entry exists so the omission is visible, not silent).
- **Revisit by:** n/a.

## RISK-007 — Buffer drops oldest rows during a sustained ClickHouse outage
- **Status:** Accepted (bounded-loss policy)
- **Date:** 2026-12-03
- **Description:** The RISK-003 fix bounds the queue by dropping the OLDEST
  buffered rows once `BUFFER_MAX_QUEUE` is reached while inserts keep failing.
  This is deliberately lossy: unbounded buffering traded an OOM crash (which
  loses everything, including already-ingested data integrity work) for
  bounded, counted loss of the least-recent rows.
- **Impact:** During an outage longer than the cap allows to buffer, the
  oldest not-yet-inserted log rows are lost. The loss is never silent:
  `buffer.dropped` counts it and a stderr warning fires on first occurrence.
- **Mitigation:** Raise `BUFFER_MAX_QUEUE` if the host can afford it; the
  transport already warns on its own drop path; alert on a non-zero
  `dropped` counter once metrics exist. Same trade-off class as decision 7
  in IMPLEMENTATION_PLAN.md (transport drops batches on upstream failure).
- **Revisit by:** disk-backed spill buffer, if log completeness becomes a
  requirement.
