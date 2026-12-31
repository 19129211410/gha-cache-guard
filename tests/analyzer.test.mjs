import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  BYTES_PER_GB,
  analyzeCaches,
  classifyRef,
  isProtectedRef,
  normalizeKeyPrefix,
  scoreLruRisk,
} from '../src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.join(__dirname, 'fixtures', 'sample-caches.json');
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));

describe('normalizeKeyPrefix', () => {
  it('collapses hex hashes (>=8 chars), UUIDs, ISO dates, and run/attempt numbers', () => {
    assert.equal(
      normalizeKeyPrefix('Linux-node-modules-e3b0c44298fc1c149afbf4c8996fb924'),
      'Linux-node-modules-<hash>'
    );
    assert.equal(
      normalizeKeyPrefix('npm-linux-a1b2c3d4'),
      'npm-linux-<hash>'
    );
    assert.equal(
      normalizeKeyPrefix('playwright-550e8400-e29b-41d4-a716-446655440000'),
      'playwright-<uuid>'
    );
    assert.equal(
      normalizeKeyPrefix('build-cache-2026-03-15'),
      'build-cache-<date>'
    );
    assert.equal(
      normalizeKeyPrefix('build-cache-2026-03-15T14:22:10Z'),
      'build-cache-<date>'
    );
    assert.equal(
      normalizeKeyPrefix('snapshot-20260315-deadbeef'),
      'snapshot-<date>-<hash>'
    );
    assert.equal(
      normalizeKeyPrefix('docker-layer-2026-03-10-run-104210-attempt-2'),
      'docker-layer-<date>-run-<run>-attempt-<run>'
    );
    assert.equal(
      normalizeKeyPrefix('cargo-13579246801-2'),
      'cargo-<run>'
    );
  });

  it('preserves stable version/platform tokens and handles empty keys', () => {
    assert.equal(
      normalizeKeyPrefix('node-20-ubuntu-24.04-x64-v2'),
      'node-20-ubuntu-24.04-x64-v2'
    );
    assert.equal(normalizeKeyPrefix(''), '<empty>');
    assert.equal(normalizeKeyPrefix('   '), '<empty>');
  });
});

describe('scoreLruRisk', () => {
  it('scores deterministic LOW, MEDIUM, HIGH, and CRITICAL boundaries', () => {
    assert.equal(scoreLruRisk(0), 'LOW');
    assert.equal(scoreLruRisk(49.99), 'LOW');
    assert.equal(scoreLruRisk(50), 'MEDIUM');
    assert.equal(scoreLruRisk(74.99), 'MEDIUM');
    assert.equal(scoreLruRisk(75), 'HIGH');
    assert.equal(scoreLruRisk(89.99), 'HIGH');
    assert.equal(scoreLruRisk(90), 'CRITICAL');
    assert.equal(scoreLruRisk(104.5), 'CRITICAL');
  });
});

describe('ref classification and protection globs', () => {
  it('matches exact refs, short branch names, and wildcard globs', () => {
    assert.equal(isProtectedRef('refs/heads/main'), true);
    assert.equal(isProtectedRef('refs/heads/master'), true);
    assert.equal(isProtectedRef('refs/pull/42/merge'), false);
    assert.equal(
      isProtectedRef('refs/heads/release/2026.03', ['refs/heads/main', 'refs/heads/release/*']),
      true
    );
    assert.equal(isProtectedRef('refs/heads/production', ['production']), true);
  });

  it('classifies default/protected, pull_request, and other_branch', () => {
    assert.equal(classifyRef('refs/heads/main'), 'default/protected');
    assert.equal(classifyRef('refs/pull/412/merge'), 'pull_request');
    assert.equal(classifyRef('refs/pull/412/head'), 'pull_request');
    assert.equal(classifyRef('refs/heads/feat/billing-v2'), 'other_branch');
  });
});

describe('analyzeCaches', () => {
  it('computes accurate metrics, explosions, ref breakdown, and zombies on the near-10 GB fixture', () => {
    const analysis = analyzeCaches({
      caches: fixture.actions_caches,
      usage: fixture.usage,
      now: fixture.generated_at,
      quotaGb: 10,
      zombieHours: 24,
    });

    assert.equal(analysis.repo, 'acme/web-monorepo');
    assert.equal(analysis.summary.activeCacheCount, 16);
    assert.equal(analysis.summary.listedCacheCount, 16);
    assert.equal(analysis.summary.totalBytes, 9835642880);
    assert.equal(analysis.summary.quotaBytes, 10 * BYTES_PER_GB);
    assert.equal(analysis.summary.quotaPct, 91.6);
    assert.equal(analysis.summary.riskLevel, 'CRITICAL');

    // Key explosions: nextjs-build-<hash> (6 entries) and docker-layer-<date>-run-<run> (5 entries)
    assert.equal(analysis.summary.explosionCount, 2);
    const explosionPrefixes = analysis.explosions.map((g) => g.prefix);
    assert.deepEqual(explosionPrefixes, [
      'nextjs-build-<hash>',
      'docker-layer-<date>-run-<run>',
    ]);

    const nextjsGroup = analysis.prefixGroups.find((g) => g.prefix === 'nextjs-build-<hash>');
    assert.ok(nextjsGroup);
    assert.equal(nextjsGroup.count, 6);
    assert.equal(nextjsGroup.uniqueKeyCount, 6);
    assert.equal(nextjsGroup.zombieCount, 5); // id 2006 is only 3h old
    assert.equal(nextjsGroup.isExplosion, true);

    // Ref breakdown
    assert.equal(analysis.refBreakdown['default/protected'].count, 3);
    assert.equal(analysis.refBreakdown['default/protected'].zombieCount, 2);
    assert.equal(analysis.refBreakdown.pull_request.count, 10);
    assert.equal(analysis.refBreakdown.pull_request.zombieCount, 9);
    assert.equal(analysis.refBreakdown.other_branch.count, 3);
    assert.equal(analysis.refBreakdown.other_branch.zombieCount, 2);

    // Zombies: 13 total (2 protected on main/master + 11 safe reclaimable)
    assert.equal(analysis.summary.zombieCount, 13);
    assert.equal(analysis.summary.protectedZombieCount, 2);
    assert.equal(analysis.summary.reclaimableZombieCount, 11);
    assert.equal(analysis.summary.reclaimableBytes, 5800 * 1024 * 1024);
  });

  it('respects custom zombieHours and handles empty caches cleanly', () => {
    const empty = analyzeCaches({ caches: [], now: '2026-03-15T12:00:00Z' });
    assert.equal(empty.summary.totalBytes, 0);
    assert.equal(empty.summary.quotaPct, 0);
    assert.equal(empty.summary.riskLevel, 'LOW');
    assert.equal(empty.prefixGroups.length, 0);

    const stricter = analyzeCaches({
      caches: fixture.actions_caches,
      usage: fixture.usage,
      now: fixture.generated_at,
      zombieHours: 60,
    });
    // Only zombies aged >= 60h should be flagged (ids 1002=72h, 1003=96h, 2001=60h, 3001=120h, 3002=96h, 3003=72h)
    assert.equal(stricter.summary.zombieCount, 6);
    assert.equal(stricter.summary.protectedZombieCount, 2);
    assert.equal(stricter.summary.reclaimableZombieCount, 4);
  });
});
