# Contributing to gha-cache-guard

Thank you for your interest in contributing to `gha-cache-guard`!

## Guiding Principles

1. **Zero runtime dependencies**: Keep the package self-contained using standard Node.js >=20 ESM and built-in APIs.
2. **Safety first**: Pruning must remain strictly opt-in (dry-run by default) and must never weaken protected-branch guards.
3. **Deterministic tests**: All API interactions must be mockable via `fetchImpl` so tests run offline and deterministically across Linux, macOS, and Windows.

## Local Setup

Requirements:
- Node.js `>= 20`

Run the full test suite:

```bash
node --test
```

Run offline CLI smoke checks against the bundled fixture:

```bash
node ./bin/gha-cache-guard.mjs --fixture ./tests/fixtures/sample-caches.json --format text
node ./bin/gha-cache-guard.mjs --fixture ./tests/fixtures/sample-caches.json --format markdown
node ./bin/gha-cache-guard.mjs --fixture ./tests/fixtures/sample-caches.json --format json
```

## Pull Request Checklist

- Add or update unit tests in `tests/` covering new behavior and edge cases.
- Update `types/index.d.ts` if any public export or option signature changes.
- Update `README.md` and `CHANGELOG.md` for user-facing changes.
- Keep `node --test` passing with zero warnings or failures.
- Never run destructive `DELETE` calls against live repositories during automated testing.
