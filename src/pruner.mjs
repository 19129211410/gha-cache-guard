import { DEFAULT_PROTECT_REFS, isProtectedRef } from './analyzer.mjs';

function resolveProtectRefs(analysis, protectRefsOption) {
  if (Array.isArray(protectRefsOption)) {
    const cleaned = protectRefsOption.map((ref) => String(ref).trim()).filter(Boolean);
    if (cleaned.length > 0) {
      return cleaned;
    }
  }
  if (Array.isArray(analysis?.config?.protectRefs) && analysis.config.protectRefs.length > 0) {
    return [...analysis.config.protectRefs];
  }
  return [...DEFAULT_PROTECT_REFS];
}

function normalizeMaxDelete(maxDelete) {
  if (maxDelete === undefined || maxDelete === null || maxDelete === '') {
    return null;
  }
  const value = Number(maxDelete);
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(
      `maxDelete must be a non-negative integer, received "${maxDelete}".`
    );
  }
  return value;
}

function refPriority(refClass) {
  if (refClass === 'pull_request') {
    return 0;
  }
  if (refClass === 'other_branch') {
    return 1;
  }
  return 2;
}

export function planPrune(analysis, options = {}) {
  if (!analysis || typeof analysis !== 'object' || !Array.isArray(analysis.entries)) {
    throw new TypeError('planPrune requires a valid analysis result from analyzeCaches().');
  }

  const protectRefs = resolveProtectRefs(analysis, options.protectRefs);
  const maxDelete = normalizeMaxDelete(options.maxDelete);

  const eligible = [];
  const skippedProtected = [];
  let skippedProtectedBytes = 0;

  for (const entry of analysis.entries) {
    if (!entry || !entry.isZombie) {
      continue;
    }

    // Hard protected-branch guard: re-evaluated directly against entry.ref.
    if (isProtectedRef(entry.ref, protectRefs)) {
      skippedProtected.push(entry);
      skippedProtectedBytes += entry.sizeInBytes;
      continue;
    }

    // Skip entries without a valid numeric cache ID (cannot be safely deleted via REST API).
    if (!Number.isInteger(Number(entry.id)) || Number(entry.id) <= 0) {
      continue;
    }

    eligible.push(entry);
  }

  eligible.sort((a, b) => {
    const prioDiff = refPriority(a.refClass) - refPriority(b.refClass);
    if (prioDiff !== 0) {
      return prioDiff;
    }
    if (b.sizeInBytes !== a.sizeInBytes) {
      return b.sizeInBytes - a.sizeInBytes;
    }
    if (b.ageHours !== a.ageHours) {
      return b.ageHours - a.ageHours;
    }
    return Number(a.id) - Number(b.id);
  });

  const totalEligibleBytes = eligible.reduce((sum, item) => sum + item.sizeInBytes, 0);
  const candidates = maxDelete === null ? eligible : eligible.slice(0, maxDelete);
  const reclaimableBytes = candidates.reduce((sum, item) => sum + item.sizeInBytes, 0);

  return {
    protectRefs,
    maxDelete,
    totalEligibleCount: eligible.length,
    totalEligibleBytes,
    candidates,
    candidateCount: candidates.length,
    reclaimableBytes,
    skippedProtected,
    skippedProtectedCount: skippedProtected.length,
    skippedProtectedBytes,
    skippedByLimitCount: Math.max(0, eligible.length - candidates.length),
  };
}

export async function executePrune(plan, apiClient = null, options = {}) {
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.candidates)) {
    throw new TypeError('executePrune requires a valid prune plan from planPrune().');
  }

  // Strictly defaults to dry-run unless caller explicitly opts into { dryRun: false }.
  const dryRun = options?.dryRun !== false;
  const protectRefs =
    Array.isArray(plan.protectRefs) && plan.protectRefs.length > 0
      ? plan.protectRefs
      : [...DEFAULT_PROTECT_REFS];

  // Defense-in-depth guard: refuse to proceed if any candidate matches a protected ref.
  for (const candidate of plan.candidates) {
    if (isProtectedRef(candidate?.ref, protectRefs)) {
      throw new Error(
        `Safety guard refused prune: cache #${candidate.id} on protected ref "${candidate.ref}" cannot be deleted.`
      );
    }
  }

  const wouldReclaimBytes = plan.candidates.reduce(
    (sum, item) => sum + (Number(item.sizeInBytes) || 0),
    0
  );

  if (dryRun) {
    return {
      dryRun: true,
      plannedCount: plan.candidates.length,
      deletedCount: 0,
      failedCount: 0,
      reclaimedBytes: 0,
      wouldReclaimBytes,
      deleted: [],
      failed: [],
    };
  }

  if (!apiClient || typeof apiClient.deleteCache !== 'function') {
    throw new Error(
      'Live pruning (--prune / dryRun: false) requires a configured GitHub API client with deleteCache().'
    );
  }

  const deleted = [];
  const failed = [];
  let reclaimedBytes = 0;

  for (const candidate of plan.candidates) {
    const record = {
      id: candidate.id,
      key: candidate.key,
      ref: candidate.ref,
      sizeInBytes: candidate.sizeInBytes,
    };

    try {
      await apiClient.deleteCache(candidate.id);
      deleted.push(record);
      reclaimedBytes += candidate.sizeInBytes;
    } catch (error) {
      failed.push({
        ...record,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    dryRun: false,
    plannedCount: plan.candidates.length,
    deletedCount: deleted.length,
    failedCount: failed.length,
    reclaimedBytes,
    wouldReclaimBytes,
    deleted,
    failed,
  };
}
