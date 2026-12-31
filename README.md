English | [简体中文](./README.zh-CN.md)

# gha-cache-guard

**Stop GitHub Actions 10 GB cache LRU thrashing before it silently doubles your CI times.**

`gha-cache-guard` is a zero-dependency Node.js (ESM) CLI and Composite GitHub Action that audits your repository's GitHub Actions cache footprint, diagnoses key-explosion bugs, finds never-reused zombie caches, scores LRU eviction risk, and safely prunes stale PR/branch caches while hard-guarding protected refs (`refs/heads/main`, `refs/heads/master`, and custom patterns).

## Why?

GitHub Actions gives every repository a 10 GB cache quota by default (`github/roadmap#1029`). Once concurrent PR builds push total usage past 10 GB, GitHub's background LRU sweeper evicts entries—often knocking out your warm `main` dependency caches right when a noisy PR key-explosion bug fills the quota with single-use entries.

`gha-cache-guard` gives you instant visibility in `$GITHUB_STEP_SUMMARY` and your terminal:

- **Quota & LRU Risk Scoring**: `LOW` (<50%), `MEDIUM` (50–74.9%), `HIGH` (75–89.9%), `CRITICAL` (>=90%).
- **Key-Explosion Diagnostics**: Automatically collapses hex hashes (`>=8` chars), UUIDs, run/attempt numbers, and ISO dates into normalized prefix buckets (`<hash>`, `<uuid>`, `<run>`, `<date>`) so runaway key patterns stand out immediately.
- **Zombie Cache Detection**: Flags caches where `created_at === last_accessed_at` and age `>= 24h` (configurable) that were written once and never hit.
- **Protected-Branch-Safe Pruning**: Strictly **dry-run by default**. Even when `--prune` is enabled, protected refs (`refs/heads/main`, `refs/heads/master`, and `--protect-refs` globs) are hard-guarded in both planning and execution and are **never** deleted.
- **Zero Runtime Dependencies**: Pure Node.js >=20 ESM using native `fetch` and `node:test`.

## 10-Line Scheduled GitHub Action

Drop this workflow into `.github/workflows/cache-guard.yml` to get a daily audit in your Actions job summary (read-only dry-run by default):

```yaml
name: Cache Guard
on:
  schedule:
    - cron: '0 6 * * *'
  workflow_dispatch:
permissions:
  actions: read # change to actions: write only if prune: 'true'
jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: 19129211410/gha-cache-guard@v0.1.0
        with:
          fail-over-pct: '90'
```

To enable safe pruning of non-protected PR/branch zombie caches (while keeping `refs/heads/main`, `refs/heads/master`, and `refs/heads/release/*` untouched):

```yaml
permissions:
  actions: write
jobs:
  prune:
    runs-on: ubuntu-latest
    steps:
      - uses: 19129211410/gha-cache-guard@v0.1.0
        with:
          protect-refs: 'refs/heads/main,refs/heads/master,refs/heads/release/*'
          prune: 'true'
          max-delete: '25'
```

### Action Outputs

| Output | Description |
| --- | --- |
| `usage-bytes` | Total active cache usage in bytes |
| `quota-pct` | Cache quota utilization percentage |
| `risk-level` | `LOW`, `MEDIUM`, `HIGH`, or `CRITICAL` |
| `zombie-count` | Total detected zombie caches |
| `reclaimable-bytes` | Bytes safely reclaimable from non-protected zombie caches |
| `pruned-count` | Number of caches deleted (`0` in dry-run mode) |

## CLI Usage

### Live Repository Audit (Dry-Run Default)

```bash
export GITHUB_TOKEN="ghp_..."
npx gha-cache-guard --repo owner/repo
```

Or run directly with Node.js (zero install / zero dependencies):

```bash
node ./bin/gha-cache-guard.mjs --repo owner/repo --format text
```

### Offline Audit from Exported JSON Fixture

```bash
node ./bin/gha-cache-guard.mjs \
  --fixture ./tests/fixtures/sample-caches.json \
  --format text
```

Generate a GitHub Step Summary Markdown report or machine-readable JSON:

```bash
node ./bin/gha-cache-guard.mjs --fixture ./tests/fixtures/sample-caches.json --format markdown
node ./bin/gha-cache-guard.mjs --fixture ./tests/fixtures/sample-caches.json --format json
```

### Dry-Run vs. Explicit Live Pruning

Pruning is **always dry-run** unless you explicitly pass `--prune`:

```bash
# 1. Inspect candidates first (safe, read-only)
node ./bin/gha-cache-guard.mjs --repo owner/repo --prune-dry-run --protect-refs refs/heads/main,refs/heads/release/*

# 2. Permanently delete ONLY non-protected zombie caches (requires actions:write token)
node ./bin/gha-cache-guard.mjs --repo owner/repo --prune --max-delete 20 --protect-refs refs/heads/main,refs/heads/release/*
```

### CLI Options

| Flag | Default | Description |
| --- | --- | --- |
| `--repo <owner/repo>` | `$GITHUB_REPOSITORY` | Target repository |
| `--fixture <file.json>` | — | Offline audit from an exported JSON cache fixture |
| `--token <token>` | `$GITHUB_TOKEN` | GitHub API Bearer token (`$GH_TOKEN` fallback) |
| `--api-base-url <url>` | `https://api.github.com` | GitHub REST API base URL (supports GHES) |
| `--quota-gb <N>` | `10` | Repository cache quota in GB (1024-base GiB) |
| `--zombie-hours <N>` | `24` | Age threshold in hours for never-reused caches |
| `--protect-refs <csv>` | `refs/heads/main,refs/heads/master` | Comma-separated refs/globs that can never be pruned |
| `--prune-dry-run` | `true` | Plan safe pruning without issuing `DELETE` requests |
| `--prune` | `false` | Opt-in live deletion of eligible non-protected zombie caches |
| `--max-delete <N>` | unlimited | Cap the number of selected/deleted zombie caches |
| `--fail-over-pct <N>` | disabled | Exit with code `2` when utilization exceeds `N%` |
| `--format <fmt>` | `text` | Output format: `text`, `json`, or `markdown` |
| `--step-summary` | `false` | Append Markdown report to `$GITHUB_STEP_SUMMARY` |
| `--github-output` | `false` | Write Action outputs to `$GITHUB_OUTPUT` |
| `--now <iso-date>` | current time | Override timestamp for reproducible offline audits |
| `-h, --help` | — | Print help message |
| `-v, --version` | — | Print version (`0.1.0`) |

### Exit Codes

- `0`: Audit completed within configured thresholds.
- `1`: Usage error, missing auth/fixture, GitHub API failure, or delete failure.
- `2`: Cache quota utilization exceeded `--fail-over-pct`.

## Programmatic ESM API

```js
import {
  createGitHubApiClient,
  analyzeCaches,
  planPrune,
  executePrune,
  formatMarkdownReport,
} from 'gha-cache-guard';

const client = createGitHubApiClient({
  repo: '19129211410/my-repo',
  token: process.env.GITHUB_TOKEN,
});

const [usage, { actions_caches: caches }] = await Promise.all([
  client.getCacheUsage(),
  client.listCaches(),
]);

const analysis = analyzeCaches({ caches, usage, quotaGb: 10, zombieHours: 24 });
const plan = planPrune(analysis, { protectRefs: ['refs/heads/main', 'refs/heads/release/*'] });
const result = await executePrune(plan, client, { dryRun: true });

console.log(formatMarkdownReport(analysis, plan, result));
```

TypeScript declarations ship in [`types/index.d.ts`](./types/index.d.ts).

## Development & Testing

Requires Node.js >= 20 (zero dependencies to install):

```bash
node --test
```

## Security & Privacy

- Tokens are sent only to `--api-base-url` via `Authorization: Bearer` headers and are never printed to stdout, stderr, or reports.
- Read-only audits require only `actions: read`. Live pruning (`--prune`) is strictly opt-in and requires `actions: write`.
- Protected refs are verified both in `planPrune()` and again as a defense-in-depth refusal check inside `executePrune()`.
- See [SECURITY.md](./SECURITY.md) for vulnerability reporting.

## License

[MIT](./LICENSE)
