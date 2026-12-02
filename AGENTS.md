# AGENTS.md — Working rules for agents on this repository

<!-- NOTE: this file is authored per issue #1; its creation was blocked locally by an
     agent-side protected-file guard and will be committed once approved. If you are
     reading this in the repo, the guard was cleared and the note can be removed. -->

These rules are binding for every agent (human or AI) contributing here. They were
requested in issue #1; rationale is expanded in `IMPLEMENTATION_PLAN.md` / the
notes.md appendix.

## 1. Versioning — use SemVer
All versioned artifacts follow Semantic Versioning 2.0.0 (https://semver.org/):

- **MAJOR** — breaking changes (transport public API, ingestion payload contract,
  query API response shape, non-migration-safe ClickHouse schema changes).
- **MINOR** — backwards-compatible functionality (new optional transport option,
  new query parameter, additive ECS field mappings).
- **PATCH** — backwards-compatible fixes (normalizer bugfix, docs, dependency bumps).

Practical rules:
- `pino-clickhouse-transport` is the externally consumed artifact → explicit
  `version` in `package.json` + CHANGELOG from its first release.
- Backend/frontend ship via docker tags; tag releases as `vX.Y.Z`.
- Never bump MAJOR to fix a bug; if a fix seems to require it, the contract was
  ambiguous — document the decision.

## 2. Branches & PRs — never commit into master
- Every change goes on a new branch (`feat/...`, `fix/...`, `docs/...`,
  `chore/...`, `refactor/...`) opened as a Pull Request against `master`.
- Direct pushes to `master` are forbidden, including "tiny" fixes.
- Agents never merge their own PRs unless explicitly told to.

## 3. Issues ↔ PRs — link, don't duplicate
- If an issue maps to an **already-open PR**, push the fix into that PR's branch
  instead of opening a new one.
- PRs that fully resolve an issue carry a closing keyword on its own line in the
  body: `Closes #N` (or `Fixes`/`Resolves`). A bare "(see #N)" does not close.
- Partial/incremental delivery references the issue WITHOUT a closing keyword
  (e.g. `Issue: #1`) so the issue stays open until full scope lands.

## 4. Deliberate security risks → RISK.md
Any security risk knowingly accepted, deferred, or worked around must be recorded in
`RISK.md` at the repo root the moment the code ships (entry format defined there:
id, date, description, impact, mitigation, revisit-by). Includes placeholder
credentials, disabled auth paths, TLS termination choices, trusted-input shortcuts.
Resolved risks move to `Status: Resolved` — history is never deleted.

## 5. Commits — verbose messages, signed
- Verbose messages: `type(scope): summary` subject (≤72 chars) + body explaining
  *what* and *why*, referencing the issue/PR (`Issue: #123`). One logical change
  per commit.
- Commits must be **signed** with a signature that verifies on GitHub.
  - Human contributors: GPG / ssh-based signing (or GitHub web-signing).
  - ⚠️ GitHub App/bot identities (e.g. `vangeysel-bot`) **cannot produce verified
    signatures** — commit signing is tied to user keys, not App installations.
    Until signing is arranged for bot work (maintainer decision, see issue #1),
    bot commits are unsigned; the gap is tracked in `RISK.md` (RISK-002).
