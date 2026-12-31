# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` | Yes |

## Security Model

- **Zero runtime dependencies**: `gha-cache-guard` uses only Node.js built-in modules (`node:fs`, `node:path`, `node:url`) and native `fetch`.
- **Dry-run by default**: Cache deletion requires explicit `--prune` (CLI) or `prune: 'true'` (Action) and `actions: write` permission.
- **Protected-ref defense in depth**: `refs/heads/main`, `refs/heads/master`, and configured `--protect-refs` globs are enforced both when planning candidates and before any `DELETE` call is issued.
- **No secret logging**: GitHub tokens are never echoed into terminal, JSON, or `$GITHUB_STEP_SUMMARY` reports.
- **Action input safety**: `action.yml` passes all user inputs via `env:` variables rather than direct shell interpolation.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately through GitHub Security Advisories at https://github.com/19129211410/gha-cache-guard/security/advisories/new.

Please include:

1. A clear description of the vulnerability and potential impact.
2. Steps to reproduce or a minimal proof of concept.
3. Affected version(s) and Node.js runtime version.

We aim to acknowledge reports within 72 hours and provide a remediation timeline once verified.
