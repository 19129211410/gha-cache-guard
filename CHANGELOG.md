# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-31

### Added
- Zero-dependency Node.js (>=20) ESM library (`src/index.mjs`) with TypeScript definitions (`types/index.d.ts`).
- Paginated GitHub Actions Cache REST API client (`src/github-api.mjs`) using native `fetch` with Bearer auth, `Link`-header pagination, structured rate-limit/401/403/404 error reporting, opt-in cache deletion, and injectable `fetchImpl`.
- Cache observability analyzer (`src/analyzer.mjs`) featuring:
  - `normalizeKeyPrefix()` collapsing hex hashes (`>=8` chars), UUIDs, run/attempt numbers, and ISO dates into `<hash>`, `<uuid>`, `<run>`, and `<date>` prefix buckets.
  - Quota utilization & deterministic LRU eviction risk scoring (`LOW`, `MEDIUM`, `HIGH`, `CRITICAL`).
  - Key-explosion detection across normalized prefix groups.
  - Usage segmentation by ref class (`default/protected`, `pull_request`, `other_branch`).
  - Never-reused zombie cache detection (`created_at === last_accessed_at` and age `>= zombieHours`).
- Protected-branch-safe pruner (`src/pruner.mjs`) with hard protected-ref guards (`refs/heads/main`, `refs/heads/master`, and custom globs) and strict `dryRun: true` default.
- Text, JSON, and GitHub `$GITHUB_STEP_SUMMARY` Markdown report formatters (`src/report.mjs`).
- CLI (`bin/gha-cache-guard.mjs`) supporting live GitHub audits, `--fixture` offline audits, `--prune-dry-run` / `--prune`, `--max-delete`, `--fail-over-pct`, `--step-summary`, and `--github-output`.
- Composite GitHub Action (`action.yml`) writing step summaries and action outputs (`usage-bytes`, `quota-pct`, `risk-level`, `zombie-count`, `reclaimable-bytes`, `pruned-count`).
- Unit and CLI integration test suite (`tests/`) built on `node:test` with a realistic near-10 GB fixture.
