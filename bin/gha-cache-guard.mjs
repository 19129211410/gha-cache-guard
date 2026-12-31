#!/usr/bin/env node
import { appendFileSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_PROTECT_REFS,
  DEFAULT_QUOTA_GB,
  DEFAULT_ZOMBIE_HOURS,
  analyzeCaches,
  createGitHubApiClient,
  executePrune,
  formatJsonReport,
  formatMarkdownReport,
  formatTextReport,
  planPrune,
} from '../src/index.mjs';

export const VERSION = '0.1.0';

export function getHelpText() {
  return `gha-cache-guard v${VERSION}
Audit GitHub Actions 10 GB cache usage, key explosions, zombie caches, LRU risk, and safe pruning.

Usage:
  gha-cache-guard [options]

Options:
  --repo <owner/repo>       Target repository (defaults to $GITHUB_REPOSITORY)
  --fixture <file.json>     Run offline audit from an exported JSON cache fixture
  --token <token>           GitHub API token (defaults to $GITHUB_TOKEN or $GH_TOKEN)
  --api-base-url <url>      GitHub REST API base URL (defaults to $GITHUB_API_URL or https://api.github.com)
  --quota-gb <N>            Repository cache quota in GB (default: ${DEFAULT_QUOTA_GB})
  --zombie-hours <N>        Minimum age in hours for never-reused zombie caches (default: ${DEFAULT_ZOMBIE_HOURS})
  --protect-refs <csv>      Comma-separated refs/globs to never prune (default: ${DEFAULT_PROTECT_REFS.join(',')})
  --prune-dry-run           Plan safe pruning without deleting caches (default)
  --prune                   Permanently delete eligible non-protected zombie caches
  --max-delete <N>          Maximum number of zombie caches to select/delete
  --fail-over-pct <N>       Exit with code 2 when cache utilization exceeds N%
  --format <fmt>            Output format: text | json | markdown (default: text)
  --step-summary            Append Markdown report to $GITHUB_STEP_SUMMARY
  --github-output           Write Action outputs to $GITHUB_OUTPUT
  --now <iso-date>          Override current timestamp (ISO 8601) for reproducible audits
  -h, --help                Show this help message
  -v, --version             Show version number
`;
}

function readNextValue(argv, index, flagName) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Missing value for ${flagName}.`);
  }
  return value;
}

function parseNumberFlag(rawValue, flagName, { min = 0, allowZero = true, integer = false } = {}) {
  const num = Number(rawValue);
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid numeric value "${rawValue}" for ${flagName}.`);
  }
  if (integer && !Number.isInteger(num)) {
    throw new Error(`${flagName} must be an integer, received "${rawValue}".`);
  }
  if (allowZero ? num < min : num <= min) {
    throw new Error(
      `${flagName} must be ${allowZero ? '>=' : '>'} ${min}, received "${rawValue}".`
    );
  }
  return num;
}

export function parseArgs(argv, env = process.env) {
  const parsed = {
    repo: env.GITHUB_REPOSITORY || null,
    fixture: null,
    token: env.GITHUB_TOKEN || env.GH_TOKEN || null,
    apiBaseUrl: env.GITHUB_API_URL || 'https://api.github.com',
    quotaGb: DEFAULT_QUOTA_GB,
    zombieHours: DEFAULT_ZOMBIE_HOURS,
    protectRefs: null,
    prune: false,
    pruneDryRun: true,
    maxDelete: null,
    failOverPct: null,
    format: 'text',
    stepSummary: false,
    githubOutput: false,
    now: null,
    help: false,
    version: false,
  };

  const explicitProtectRefs = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      parsed.help = true;
      continue;
    }
    if (token === '-v' || token === '--version') {
      parsed.version = true;
      continue;
    }

    let flag = token;
    let inlineValue = null;
    const eqIndex = token.indexOf('=');
    if (token.startsWith('--') && eqIndex !== -1) {
      flag = token.slice(0, eqIndex);
      inlineValue = token.slice(eqIndex + 1);
    }

    const consumeValue = () => {
      if (inlineValue !== null) {
        return inlineValue;
      }
      const val = readNextValue(argv, i, flag);
      i += 1;
      return val;
    };

    switch (flag) {
      case '--repo':
        parsed.repo = consumeValue();
        break;
      case '--fixture':
        parsed.fixture = consumeValue();
        break;
      case '--token':
        parsed.token = consumeValue();
        break;
      case '--api-base-url':
        parsed.apiBaseUrl = consumeValue();
        break;
      case '--quota-gb':
        parsed.quotaGb = parseNumberFlag(consumeValue(), '--quota-gb', {
          min: 0,
          allowZero: false,
        });
        break;
      case '--zombie-hours':
        parsed.zombieHours = parseNumberFlag(consumeValue(), '--zombie-hours', {
          min: 0,
          allowZero: true,
        });
        break;
      case '--protect-refs': {
        const csv = consumeValue();
        for (const item of csv.split(',')) {
          const trimmed = item.trim();
          if (trimmed) {
            explicitProtectRefs.push(trimmed);
          }
        }
        break;
      }
      case '--prune-dry-run':
        parsed.prune = false;
        parsed.pruneDryRun = true;
        break;
      case '--prune':
        parsed.prune = true;
        parsed.pruneDryRun = false;
        break;
      case '--max-delete':
        parsed.maxDelete = parseNumberFlag(consumeValue(), '--max-delete', {
          min: 0,
          allowZero: true,
          integer: true,
        });
        break;
      case '--fail-over-pct':
        parsed.failOverPct = parseNumberFlag(consumeValue(), '--fail-over-pct', {
          min: 0,
          allowZero: true,
        });
        break;
      case '--format': {
        const fmt = consumeValue().toLowerCase();
        if (!['text', 'json', 'markdown'].includes(fmt)) {
          throw new Error(
            `Invalid --format "${fmt}". Expected one of: text, json, markdown.`
          );
        }
        parsed.format = fmt;
        break;
      }
      case '--step-summary':
        parsed.stepSummary = true;
        break;
      case '--github-output':
        parsed.githubOutput = true;
        break;
      case '--now':
        parsed.now = consumeValue();
        break;
      default:
        throw new Error(`Unknown option: ${token}. Run with --help for usage.`);
    }
  }

  parsed.protectRefs =
    explicitProtectRefs.length > 0 ? explicitProtectRefs : [...DEFAULT_PROTECT_REFS];

  return parsed;
}

function loadFixtureData(fixturePath) {
  let rawText;
  try {
    rawText = readFileSync(fixturePath, 'utf8');
  } catch (error) {
    throw new Error(
      `Failed to read fixture file "${fixturePath}": ${error instanceof Error ? error.message : String(error)}`
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new Error(
      `Failed to parse JSON fixture "${fixturePath}": ${error instanceof Error ? error.message : String(error)}`
    );
  }

  if (Array.isArray(parsed)) {
    return { caches: parsed, usage: null, repo: null, now: null };
  }

  if (parsed && typeof parsed === 'object') {
    const caches = Array.isArray(parsed.actions_caches)
      ? parsed.actions_caches
      : Array.isArray(parsed.caches)
        ? parsed.caches
        : null;

    if (!caches) {
      throw new Error(
        `Fixture "${fixturePath}" must be an array or an object containing "actions_caches" or "caches".`
      );
    }

    return {
      caches,
      usage: parsed.usage ?? null,
      repo: parsed.repo ?? parsed.usage?.full_name ?? null,
      now: parsed.now ?? parsed.generated_at ?? null,
    };
  }

  throw new Error(`Invalid fixture structure in "${fixturePath}".`);
}

function writeGitHubOutputs(outputPath, analysis, pruneResult) {
  const lines = [
    `usage-bytes=${analysis.summary.totalBytes}`,
    `quota-pct=${analysis.summary.quotaPct.toFixed(2)}`,
    `risk-level=${analysis.summary.riskLevel}`,
    `zombie-count=${analysis.summary.zombieCount}`,
    `reclaimable-bytes=${analysis.summary.reclaimableBytes}`,
    `pruned-count=${pruneResult ? pruneResult.deletedCount : 0}`,
  ];
  appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
}

export async function runCli(
  argv,
  {
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
    fetchImpl = globalThis.fetch,
  } = {}
) {
  let args;
  try {
    args = parseArgs(argv, env);
  } catch (error) {
    stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  if (args.help) {
    stdout.write(getHelpText());
    return 0;
  }

  if (args.version) {
    stdout.write(`${VERSION}\n`);
    return 0;
  }

  try {
    let caches;
    let usage = null;
    let repoName = args.repo;
    let nowOverride = args.now;
    let apiClient = null;

    if (args.fixture) {
      if (args.prune) {
        throw new Error(
          'Cannot use --prune (live delete) with --fixture. Remove --prune to run in dry-run mode.'
        );
      }
      const fixtureData = loadFixtureData(args.fixture);
      caches = fixtureData.caches;
      usage = fixtureData.usage;
      repoName = args.repo || fixtureData.repo;
      nowOverride = args.now || fixtureData.now;
    } else {
      if (!args.repo) {
        throw new Error(
          'Missing target repository. Pass --repo owner/repo, set $GITHUB_REPOSITORY, or use --fixture <file.json>.'
        );
      }
      if (!args.token) {
        throw new Error(
          'Missing GitHub token. Set $GITHUB_TOKEN (or pass --token) to query the GitHub Actions Cache API.'
        );
      }
      apiClient = createGitHubApiClient({
        repo: args.repo,
        token: args.token,
        baseUrl: args.apiBaseUrl,
        fetchImpl,
      });

      const [usageResp, listResp] = await Promise.all([
        apiClient.getCacheUsage(),
        apiClient.listCaches(),
      ]);
      usage = usageResp;
      caches = listResp.actions_caches;
      repoName = usageResp.full_name || apiClient.fullName;
    }

    const analysis = analyzeCaches({
      caches,
      usage,
      repo: repoName,
      now: nowOverride ?? undefined,
      quotaGb: args.quotaGb,
      zombieHours: args.zombieHours,
      protectRefs: args.protectRefs,
    });

    const prunePlan = planPrune(analysis, {
      protectRefs: args.protectRefs,
      maxDelete: args.maxDelete,
    });

    const pruneResult = await executePrune(prunePlan, apiClient, {
      dryRun: !args.prune,
    });

    let formattedOutput;
    if (args.format === 'json') {
      formattedOutput = formatJsonReport(analysis, prunePlan, pruneResult);
    } else if (args.format === 'markdown') {
      formattedOutput = formatMarkdownReport(analysis, prunePlan, pruneResult);
    } else {
      formattedOutput = formatTextReport(analysis, prunePlan, pruneResult);
    }
    stdout.write(formattedOutput);

    if (args.stepSummary) {
      const summaryPath = env.GITHUB_STEP_SUMMARY;
      if (summaryPath) {
        const markdown = formatMarkdownReport(analysis, prunePlan, pruneResult);
        appendFileSync(summaryPath, `${markdown}\n`, 'utf8');
      } else {
        stderr.write(
          'Notice: --step-summary was set, but $GITHUB_STEP_SUMMARY is not defined.\n'
        );
      }
    }

    if (args.githubOutput && env.GITHUB_OUTPUT) {
      writeGitHubOutputs(env.GITHUB_OUTPUT, analysis, pruneResult);
    }

    if (pruneResult.failedCount > 0) {
      stderr.write(
        `Error: ${pruneResult.failedCount} cache deletion(s) failed during --prune.\n`
      );
      return 1;
    }

    if (
      args.failOverPct !== null &&
      analysis.summary.quotaPct > args.failOverPct
    ) {
      stderr.write(
        `Threshold exceeded: cache utilization ${analysis.summary.quotaPct.toFixed(2)}% > --fail-over-pct ${args.failOverPct}%.\n`
      );
      return 2;
    }

    return 0;
  } catch (error) {
    stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

function isExecutedDirectly() {
  if (!process.argv[1]) {
    return false;
  }
  const modulePath = fileURLToPath(import.meta.url);
  try {
    return realpathSync(process.argv[1]) === realpathSync(modulePath);
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(modulePath);
  }
}

if (isExecutedDirectly()) {
  const exitCode = await runCli(process.argv.slice(2));
  process.exitCode = exitCode;
}
