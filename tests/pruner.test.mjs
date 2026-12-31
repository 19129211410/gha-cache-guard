import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { analyzeCaches, executePrune, planPrune } from '../src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures', 'sample-caches.json'), 'utf8')
);

describe('planPrune protected-branch safety guarantees', () => {
  it('NEVER selects refs/heads/main or refs/heads/master even when they are zombie caches', () => {
    const analysis = analyzeCaches({
      caches: fixture.actions_caches,
      usage: fixture.usage,
      now: fixture.generated_at,
    });

    const plan = planPrune(analysis);

    assert.equal(plan.skippedProtectedCount, 2);
    assert.deepEqual(
      plan.skippedProtected.map((c) => c.id).sort((a, b) => a - b),
      [1002, 1003]
    );

    const candidateRefs = plan.candidates.map((c) => c.ref);
    assert.equal(candidateRefs.includes('refs/heads/main'), false);
    assert.equal(candidateRefs.includes('refs/heads/master'), false);

    // Every candidate must be a zombie and must never be a fresh (<24h) or warm reused cache
    assert.equal(plan.candidateCount, 11);
    assert.equal(plan.candidates.some((c) => c.id === 1001), false); // warm main
    assert.equal(plan.candidates.some((c) => c.id === 2006), false); // fresh 3h PR cache
    assert.equal(plan.candidates.some((c) => c.id === 4002), false); // warm feature branch

    // Pull request zombies are prioritized ahead of other_branch zombies, largest first
    assert.equal(plan.candidates[0].refClass, 'pull_request');
    assert.equal(plan.candidates[0].id, 2004); // 730 MiB largest PR zombie
    assert.equal(plan.candidates[plan.candidates.length - 1].refClass, 'other_branch');
  });

  it('supports custom --protect-refs globs and --max-delete caps', () => {
    const analysis = analyzeCaches({
      caches: fixture.actions_caches,
      usage: fixture.usage,
      now: fixture.generated_at,
    });

    const plan = planPrune(analysis, {
      protectRefs: ['refs/heads/main', 'refs/heads/master', 'refs/heads/feat/*'],
      maxDelete: 3,
    });

    // 2 main/master + 2 feat/* zombies protected = 4 skipped
    assert.equal(plan.skippedProtectedCount, 4);
    assert.equal(plan.totalEligibleCount, 9);
    assert.equal(plan.candidateCount, 3);
    assert.equal(plan.skippedByLimitCount, 6);
    for (const candidate of plan.candidates) {
      assert.ok(!candidate.ref.startsWith('refs/heads/feat/'));
      assert.notEqual(candidate.ref, 'refs/heads/main');
      assert.notEqual(candidate.ref, 'refs/heads/master');
    }
  });

  it('falls back to default protected refs when empty protectRefs array is supplied', () => {
    const analysis = analyzeCaches({
      caches: fixture.actions_caches,
      usage: fixture.usage,
      now: fixture.generated_at,
    });
    const plan = planPrune(analysis, { protectRefs: [] });
    assert.equal(plan.candidates.some((c) => c.ref === 'refs/heads/main'), false);
    assert.equal(plan.candidates.some((c) => c.ref === 'refs/heads/master'), false);
  });
});

describe('executePrune dry-run default vs live-mock delete', () => {
  it('defaults strictly to dryRun: true and never calls deleteCache', async () => {
    const analysis = analyzeCaches({
      caches: fixture.actions_caches,
      usage: fixture.usage,
      now: fixture.generated_at,
    });
    const plan = planPrune(analysis, { maxDelete: 4 });

    let deleteCalls = 0;
    const mockClient = {
      async deleteCache() {
        deleteCalls += 1;
        return { deleted: true, id: 0, status: 204 };
      },
    };

    const resultDefault = await executePrune(plan, mockClient);
    assert.equal(resultDefault.dryRun, true);
    assert.equal(resultDefault.plannedCount, 4);
    assert.equal(resultDefault.deletedCount, 0);
    assert.equal(resultDefault.reclaimedBytes, 0);
    assert.equal(resultDefault.wouldReclaimBytes, plan.reclaimableBytes);
    assert.equal(deleteCalls, 0);
  });

  it('deletes only planned candidates when dryRun: false and records partial failures cleanly', async () => {
    const analysis = analyzeCaches({
      caches: fixture.actions_caches,
      usage: fixture.usage,
      now: fixture.generated_at,
    });
    const plan = planPrune(analysis, { maxDelete: 3 });

    const deletedIds = [];
    const mockClient = {
      async deleteCache(id) {
        if (id === plan.candidates[1].id) {
          throw new Error('Mock 404 already evicted');
        }
        deletedIds.push(id);
        return { deleted: true, id, status: 204 };
      },
    };

    const result = await executePrune(plan, mockClient, { dryRun: false });
    assert.equal(result.dryRun, false);
    assert.equal(result.plannedCount, 3);
    assert.equal(result.deletedCount, 2);
    assert.equal(result.failedCount, 1);
    assert.deepEqual(deletedIds, [plan.candidates[0].id, plan.candidates[2].id]);
    assert.equal(
      result.reclaimedBytes,
      plan.candidates[0].sizeInBytes + plan.candidates[2].sizeInBytes
    );
    assert.equal(result.failed[0].id, plan.candidates[1].id);
    assert.match(result.failed[0].error, /already evicted/);
  });

  it('defense-in-depth refuses to delete a tampered plan containing refs/heads/main', async () => {
    let deleteCalled = false;
    const tamperedPlan = {
      protectRefs: ['refs/heads/main', 'refs/heads/master'],
      candidates: [
        {
          id: 1002,
          ref: 'refs/heads/main',
          key: 'cargo-target-linux-9f8e7d6c5b4a3210',
          sizeInBytes: 775946240,
        },
      ],
    };

    await assert.rejects(
      executePrune(
        tamperedPlan,
        {
          async deleteCache() {
            deleteCalled = true;
            return { deleted: true, id: 1002, status: 204 };
          },
        },
        { dryRun: false }
      ),
      /Safety guard refused prune/
    );
    assert.equal(deleteCalled, false);
  });
});
