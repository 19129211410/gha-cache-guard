export const BYTES_PER_GB = 1024 ** 3;
export const DEFAULT_QUOTA_GB = 10;
export const DEFAULT_ZOMBIE_HOURS = 24;
export const DEFAULT_PROTECT_REFS = Object.freeze([
  'refs/heads/main',
  'refs/heads/master',
]);

const DEFAULT_EXPLOSION_MIN_COUNT = 5;
const DEFAULT_EXPLOSION_MIN_DYNAMIC_KEYS = 4;

const UUID_REGEX =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const ISO_DATE_REGEX =
  /(?<=^|[-_/.:@])\d{4}-\d{2}-\d{2}(?:[T_ ]\d{2}[:_-]\d{2}(?:[:_-]\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?(?=$|[-_/.:@])/g;
const COMPACT_DATE_REGEX =
  /(?<=^|[-_/.:@])(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?=$|[-_/.:@])/g;
const LABELED_RUN_REGEX =
  /(?<=^|[-_/.:@])(run|attempt|job|build)([-_:]?)\d+(?=$|[-_/.:@])/gi;
const RUN_ATTEMPT_PAIR_REGEX =
  /(?<=^|[-_/.:@])\d{6,14}[-_]\d{1,3}(?=$|[-_/.:@])/g;
const SHORT_SHA_REGEX =
  /(?<=^|[-_/.:@])(sha|commit|git)([-_:]?)[0-9a-f]{7,64}(?=$|[-_/.:@])/gi;
const HEX_HASH_REGEX =
  /(?<=^|[-_/.:@])[0-9a-f]{8,}(?=$|[-_/.:@])/gi;

const DYNAMIC_TOKEN_REGEX = /<(?:hash|uuid|date|run)>/;
const PULL_REQUEST_REF_REGEX = /^refs\/pull\/\d+\/(?:merge|head)$/;

export function normalizeKeyPrefix(key) {
  if (typeof key !== 'string' || !key.trim()) {
    return '<empty>';
  }

  return key
    .trim()
    .replace(UUID_REGEX, '<uuid>')
    .replace(ISO_DATE_REGEX, '<date>')
    .replace(COMPACT_DATE_REGEX, '<date>')
    .replace(LABELED_RUN_REGEX, (_match, label, sep) => `${label.toLowerCase()}${sep || '-'}<run>`)
    .replace(RUN_ATTEMPT_PAIR_REGEX, '<run>')
    .replace(SHORT_SHA_REGEX, (_match, label, sep) => `${label.toLowerCase()}${sep || '-'}<hash>`)
    .replace(HEX_HASH_REGEX, '<hash>');
}

function globToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regexBody = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${regexBody}$`);
}

export function matchesRefPattern(ref, pattern) {
  if (typeof ref !== 'string' || typeof pattern !== 'string') {
    return false;
  }
  const cleanRef = ref.trim();
  const cleanPattern = pattern.trim();
  if (!cleanRef || !cleanPattern) {
    return false;
  }

  if (globToRegExp(cleanPattern).test(cleanRef)) {
    return true;
  }

  if (!cleanPattern.startsWith('refs/')) {
    return globToRegExp(`refs/heads/${cleanPattern}`).test(cleanRef);
  }

  return false;
}

export function isProtectedRef(ref, protectRefs = DEFAULT_PROTECT_REFS) {
  if (typeof ref !== 'string' || !ref.trim()) {
    return false;
  }
  const patterns =
    Array.isArray(protectRefs) && protectRefs.length > 0
      ? protectRefs
      : DEFAULT_PROTECT_REFS;

  for (const pattern of patterns) {
    if (matchesRefPattern(ref, pattern)) {
      return true;
    }
  }
  return false;
}

export function classifyRef(ref, protectRefs = DEFAULT_PROTECT_REFS) {
  if (isProtectedRef(ref, protectRefs)) {
    return 'default/protected';
  }
  if (typeof ref === 'string' && PULL_REQUEST_REF_REGEX.test(ref.trim())) {
    return 'pull_request';
  }
  return 'other_branch';
}

export function scoreLruRisk(quotaPct) {
  const pct = Number(quotaPct);
  if (!Number.isFinite(pct) || pct < 50) {
    return 'LOW';
  }
  if (pct < 75) {
    return 'MEDIUM';
  }
  if (pct < 90) {
    return 'HIGH';
  }
  return 'CRITICAL';
}

function resolveNowMs(now) {
  if (now instanceof Date) {
    const ms = now.getTime();
    if (!Number.isFinite(ms)) {
      throw new TypeError('Invalid Date passed to analyzeCaches({ now }).');
    }
    return ms;
  }
  if (typeof now === 'number') {
    if (!Number.isFinite(now)) {
      throw new TypeError('Invalid timestamp passed to analyzeCaches({ now }).');
    }
    return now;
  }
  if (typeof now === 'string' && now.trim()) {
    const ms = Date.parse(now);
    if (!Number.isFinite(ms)) {
      throw new TypeError(`Invalid ISO timestamp "${now}" passed to analyzeCaches({ now }).`);
    }
    return ms;
  }
  return Date.now();
}

function createEmptyRefMetrics() {
  return {
    count: 0,
    totalBytes: 0,
    sharePct: 0,
    zombieCount: 0,
    zombieBytes: 0,
  };
}

function roundPct(value) {
  return Math.round(value * 100) / 100;
}

function buildRecommendations({
  summary,
  explosions,
  refBreakdown,
  protectRefs,
}) {
  const recommendations = [];

  if (summary.riskLevel === 'CRITICAL') {
    recommendations.push(
      `Cache utilization is ${summary.quotaPct.toFixed(1)}% (${summary.riskLevel}): GitHub Actions LRU eviction thrashing is imminent or active above ${summary.quotaGb} GB.`
    );
  } else if (summary.riskLevel === 'HIGH') {
    recommendations.push(
      `Cache utilization is ${summary.quotaPct.toFixed(1)}% (${summary.riskLevel}): parallel PR builds may push total usage past the ${summary.quotaGb} GB quota.`
    );
  }

  if (explosions.length > 0) {
    const top = explosions[0];
    recommendations.push(
      `Key explosion detected in "${top.prefix}" (${top.count} caches, ${top.uniqueKeyCount} distinct keys, ${top.sharePct.toFixed(1)}% of listed size). Stabilize the cache key using lockfile hashes instead of per-run/per-commit values.`
    );
  }

  if (summary.reclaimableZombieCount > 0) {
    recommendations.push(
      `${summary.reclaimableZombieCount} non-protected zombie cache(s) have never been reused after creation; review dry-run plan and run with --prune to reclaim space safely while protecting [${protectRefs.join(', ')}].`
    );
  }

  if (refBreakdown.pull_request.sharePct >= 50) {
    recommendations.push(
      `Pull request caches consume ${refBreakdown.pull_request.sharePct.toFixed(1)}% of listed cache storage. Consider scoping heavy caches to default branches or scheduling cleanup on PR close.`
    );
  }

  if (recommendations.length === 0) {
    recommendations.push(
      'Cache health looks good: utilization is well below quota with no key-explosion anomalies detected.'
    );
  }

  return recommendations;
}

export function analyzeCaches(options = {}) {
  const caches = Array.isArray(options.caches) ? options.caches : [];
  const usage = options.usage ?? null;
  const quotaGb = Number(options.quotaGb ?? DEFAULT_QUOTA_GB);
  const zombieHours = Number(options.zombieHours ?? DEFAULT_ZOMBIE_HOURS);
  const explosionMinCount = Number(
    options.explosionMinCount ?? DEFAULT_EXPLOSION_MIN_COUNT
  );
  const explosionMinDynamicKeys = Number(
    options.explosionMinDynamicKeys ?? DEFAULT_EXPLOSION_MIN_DYNAMIC_KEYS
  );

  if (!Number.isFinite(quotaGb) || quotaGb <= 0) {
    throw new RangeError(`quotaGb must be a positive number, received "${options.quotaGb}".`);
  }
  if (!Number.isFinite(zombieHours) || zombieHours < 0) {
    throw new RangeError(
      `zombieHours must be a non-negative number, received "${options.zombieHours}".`
    );
  }

  const protectRefs =
    Array.isArray(options.protectRefs) && options.protectRefs.length > 0
      ? options.protectRefs.map((ref) => String(ref).trim()).filter(Boolean)
      : [...DEFAULT_PROTECT_REFS];

  const effectiveProtectRefs =
    protectRefs.length > 0 ? protectRefs : [...DEFAULT_PROTECT_REFS];

  const nowMs = resolveNowMs(options.now);
  const quotaBytes = quotaGb * BYTES_PER_GB;

  const refBreakdown = {
    'default/protected': createEmptyRefMetrics(),
    pull_request: createEmptyRefMetrics(),
    other_branch: createEmptyRefMetrics(),
  };

  const prefixMap = new Map();
  const entries = [];
  const zombies = [];
  const reclaimableZombies = [];

  let listedBytes = 0;
  let zombieBytes = 0;
  let protectedZombieCount = 0;
  let protectedZombieBytes = 0;
  let reclaimableBytes = 0;

  for (const cache of caches) {
    if (!cache || typeof cache !== 'object') {
      continue;
    }

    const key = typeof cache.key === 'string' ? cache.key : '';
    const ref = typeof cache.ref === 'string' ? cache.ref : '';
    const sizeInBytes = Math.max(0, Number(cache.size_in_bytes ?? 0) || 0);
    const createdAt = typeof cache.created_at === 'string' ? cache.created_at : null;
    const lastAccessedAt =
      typeof cache.last_accessed_at === 'string' ? cache.last_accessed_at : null;

    const createdMs = createdAt ? Date.parse(createdAt) : Number.NaN;
    const lastAccessedMs = lastAccessedAt ? Date.parse(lastAccessedAt) : Number.NaN;
    const ageHours = Number.isFinite(createdMs)
      ? Math.max(0, (nowMs - createdMs) / 3_600_000)
      : 0;

    const neverReused = Boolean(
      createdAt &&
        lastAccessedAt &&
        (createdAt === lastAccessedAt ||
          (Number.isFinite(createdMs) &&
            Number.isFinite(lastAccessedMs) &&
            createdMs === lastAccessedMs))
    );
    const isZombie = neverReused && ageHours >= zombieHours;

    const normalizedPrefix = normalizeKeyPrefix(key);
    const isProtected = isProtectedRef(ref, effectiveProtectRefs);
    const refClass = classifyRef(ref, effectiveProtectRefs);

    const entry = {
      id: cache.id,
      key,
      ref,
      version: typeof cache.version === 'string' ? cache.version : null,
      sizeInBytes,
      createdAt,
      lastAccessedAt,
      normalizedPrefix,
      refClass,
      isProtected,
      ageHours: Math.round(ageHours * 100) / 100,
      neverReused,
      isZombie,
    };

    entries.push(entry);
    listedBytes += sizeInBytes;

    const refStats = refBreakdown[refClass];
    refStats.count += 1;
    refStats.totalBytes += sizeInBytes;

    if (isZombie) {
      zombies.push(entry);
      zombieBytes += sizeInBytes;
      refStats.zombieCount += 1;
      refStats.zombieBytes += sizeInBytes;

      if (isProtected) {
        protectedZombieCount += 1;
        protectedZombieBytes += sizeInBytes;
      } else {
        reclaimableZombies.push(entry);
        reclaimableBytes += sizeInBytes;
      }
    }

    let bucket = prefixMap.get(normalizedPrefix);
    if (!bucket) {
      bucket = {
        prefix: normalizedPrefix,
        count: 0,
        uniqueKeys: new Set(),
        totalBytes: 0,
        zombieCount: 0,
        zombieBytes: 0,
        sampleKeys: [],
        refClasses: new Set(),
      };
      prefixMap.set(normalizedPrefix, bucket);
    }

    bucket.count += 1;
    bucket.uniqueKeys.add(key);
    bucket.totalBytes += sizeInBytes;
    bucket.refClasses.add(refClass);
    if (bucket.sampleKeys.length < 3 && key && !bucket.sampleKeys.includes(key)) {
      bucket.sampleKeys.push(key);
    }
    if (isZombie) {
      bucket.zombieCount += 1;
      bucket.zombieBytes += sizeInBytes;
    }
  }

  const shareDenominator = listedBytes > 0 ? listedBytes : 1;

  for (const refClass of Object.keys(refBreakdown)) {
    const metrics = refBreakdown[refClass];
    metrics.sharePct = listedBytes > 0 ? roundPct((metrics.totalBytes / shareDenominator) * 100) : 0;
  }

  const prefixGroups = Array.from(prefixMap.values())
    .map((bucket) => {
      const uniqueKeyCount = bucket.uniqueKeys.size;
      const hasDynamicToken = DYNAMIC_TOKEN_REGEX.test(bucket.prefix);
      const sharePct =
        listedBytes > 0 ? roundPct((bucket.totalBytes / shareDenominator) * 100) : 0;

      let explosionReason = null;
      if (hasDynamicToken && uniqueKeyCount >= explosionMinDynamicKeys) {
        explosionReason = `${uniqueKeyCount} distinct keys under dynamic prefix (${bucket.count} entries)`;
      } else if (bucket.count >= explosionMinCount && uniqueKeyCount >= 3) {
        explosionReason = `${bucket.count} entries across ${uniqueKeyCount} distinct keys`;
      } else if (bucket.count >= explosionMinCount * 2) {
        explosionReason = `${bucket.count} entries sharing one prefix`;
      }

      return {
        prefix: bucket.prefix,
        count: bucket.count,
        uniqueKeyCount,
        totalBytes: bucket.totalBytes,
        sharePct,
        zombieCount: bucket.zombieCount,
        zombieBytes: bucket.zombieBytes,
        hasDynamicToken,
        isExplosion: explosionReason !== null,
        explosionReason,
        sampleKeys: bucket.sampleKeys,
        refClasses: Array.from(bucket.refClasses).sort(),
      };
    })
    .sort((a, b) => {
      if (b.totalBytes !== a.totalBytes) {
        return b.totalBytes - a.totalBytes;
      }
      if (b.count !== a.count) {
        return b.count - a.count;
      }
      return a.prefix.localeCompare(b.prefix);
    });

  const explosions = prefixGroups.filter((group) => group.isExplosion);

  const hasUsageBytes =
    usage && typeof usage.active_caches_size_in_bytes === 'number' && Number.isFinite(usage.active_caches_size_in_bytes);
  const hasUsageCount =
    usage && typeof usage.active_caches_count === 'number' && Number.isFinite(usage.active_caches_count);

  const totalBytes = hasUsageBytes ? usage.active_caches_size_in_bytes : listedBytes;
  const activeCacheCount = hasUsageCount ? usage.active_caches_count : entries.length;
  const quotaPct = quotaBytes > 0 ? roundPct((totalBytes / quotaBytes) * 100) : 0;
  const riskLevel = scoreLruRisk(quotaPct);

  const summary = {
    totalBytes,
    listedBytes,
    activeCacheCount,
    listedCacheCount: entries.length,
    quotaGb,
    quotaBytes,
    quotaPct,
    riskLevel,
    prefixGroupCount: prefixGroups.length,
    explosionCount: explosions.length,
    zombieCount: zombies.length,
    zombieBytes,
    protectedZombieCount,
    protectedZombieBytes,
    reclaimableZombieCount: reclaimableZombies.length,
    reclaimableBytes,
  };

  const recommendations = buildRecommendations({
    summary,
    explosions,
    refBreakdown,
    protectRefs: effectiveProtectRefs,
  });

  return {
    repo: options.repo ?? usage?.full_name ?? null,
    generatedAt: new Date(nowMs).toISOString(),
    config: {
      quotaGb,
      zombieHours,
      protectRefs: effectiveProtectRefs,
      explosionMinCount,
      explosionMinDynamicKeys,
    },
    summary,
    prefixGroups,
    explosions,
    refBreakdown,
    entries,
    zombies,
    reclaimableZombies,
    recommendations,
  };
}
