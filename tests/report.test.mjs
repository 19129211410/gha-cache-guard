import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  analyzeCaches,
  executePrune,
  formatBytes,
  formatJsonReport,
  formatMarkdownReport,
  formatTextReport,
  planPrune,
  renderProgressBar,
} from '../src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures', 'sample-caches.json'), 'utf8')
);

describe('report formatting (text, json, markdown)', () => {
  it('formats byte sizes and progress bars accurately', () => {
    assert.equal(formatBytes(0), '0 B');
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(1024), '1.00 KB');
    assert.equal(formatBytes(10 * 1024 ** 3), '10.00 GB');
    assert.equal(renderProgressBar(50, { width: 10, unicode: false }), '[#####-----] 50.0%');
    assert.match(renderProgressBar(91.6, { width: 10, unicode: true }), /91\.6%/);
  });

  it('renders crisp text, json, and GitHub Step Summary Markdown reports', async () => {
    const analysis = analyzeCaches({
      caches: fixture.actions_caches,
      usage: fixture.usage,
      now: fixture.generated_at,
    });
    const plan = planPrune(analysis);
    const result = await executePrune(plan, null, { dryRun: true });

    const text = formatTextReport(analysis, plan, result);
    assert.match(text, /gha-cache-guard v0\.1\.0 \(acme\/web-monorepo\)/);
    assert.match(text, /LRU Risk\s*:\s*CRITICAL/);
    assert.match(text, /nextjs-build-<hash>/);
    assert.match(text, /EXPLOSION/);
    assert.match(text, /DRY-RUN PRUNE PLAN/);
    assert.match(text, /Protected zombies spared\s*:\s*2/);

    const md = formatMarkdownReport(analysis, plan, result);
    assert.match(md, /^## gha-cache-guard Audit — `acme\/web-monorepo`/);
    assert.match(md, /`CRITICAL`/);
    assert.match(md, /### Top Cache Key Prefixes/);
    assert.match(md, /\*\*EXPLOSION\*\*/);
    assert.match(md, /### Usage by Ref Class/);
    assert.match(md, /### Safe Prune Summary \(Dry-Run\)/);
    assert.match(md, /Protected refs \(hard-guarded\)/);

    const json = JSON.parse(formatJsonReport(analysis, plan, result));
    assert.equal(json.version, '0.1.0');
    assert.equal(json.repo, 'acme/web-monorepo');
    assert.equal(json.summary.riskLevel, 'CRITICAL');
    assert.equal(json.explosions.length, 2);
    assert.equal(json.prune.plan.candidateCount, 11);
    assert.equal(json.prune.result.dryRun, true);
    assert.equal(json.prune.result.deletedCount, 0);
  });

  it('escapes pipe characters and backticks in Markdown tables', () => {
    const analysis = analyzeCaches({
      caches: [
        {
          id: 99,
          ref: 'refs/pull/7/merge',
          key: 'weird|key`with|pipes-a1b2c3d4',
          created_at: '2026-03-10T00:00:00Z',
          last_accessed_at: '2026-03-10T00:00:00Z',
          size_in_bytes: 1048576,
        },
      ],
      now: '2026-03-15T12:00:00Z',
    });
    const md = formatMarkdownReport(analysis);
    assert.ok(md.includes("weird\\|key'with\\|pipes-<hash>"));
  });
});
