export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type RefClass = 'default/protected' | 'pull_request' | 'other_branch';

export interface GitHubCacheItem {
  id: number;
  ref?: string;
  key: string;
  version?: string;
  last_accessed_at?: string;
  created_at?: string;
  size_in_bytes: number;
}

export interface GitHubCacheUsage {
  full_name?: string;
  active_caches_size_in_bytes: number;
  active_caches_count: number;
}

export interface GitHubCacheListResponse {
  total_count: number;
  actions_caches: GitHubCacheItem[];
}

export interface DeleteCacheResult {
  deleted: true;
  id: number;
  status: number;
}

export interface ParsedRepoSlug {
  owner: string;
  repo: string;
  fullName: string;
}

export interface GitHubApiClientOptions {
  repo: string;
  owner?: string;
  token?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  userAgent?: string;
  perPage?: number;
  maxPages?: number;
}

export interface ListCachesOptions {
  perPage?: number;
  maxPages?: number;
  sort?: 'created_at' | 'last_accessed_at' | 'size_in_bytes';
  direction?: 'asc' | 'desc';
}

export interface GitHubApiClient {
  readonly owner: string;
  readonly repo: string;
  readonly fullName: string;
  getCacheUsage(): Promise<GitHubCacheUsage>;
  listCaches(options?: ListCachesOptions): Promise<GitHubCacheListResponse>;
  deleteCache(cacheId: number): Promise<DeleteCacheResult>;
}

export declare class GitHubApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly url: string;
  readonly rateLimitRemaining: number | null;
  readonly rateLimitReset: string | null;
  readonly body: unknown;
  constructor(
    message: string,
    details: {
      status: number;
      code: string;
      url: string;
      rateLimitRemaining?: number | null;
      rateLimitReset?: string | null;
      body?: unknown;
    }
  );
}

export interface AnalyzeCachesOptions {
  caches?: GitHubCacheItem[];
  usage?: GitHubCacheUsage | null;
  repo?: string | null;
  now?: Date | string | number;
  quotaGb?: number;
  zombieHours?: number;
  protectRefs?: string[];
  explosionMinCount?: number;
  explosionMinDynamicKeys?: number;
}

export interface AnalyzedCacheEntry {
  id: number;
  key: string;
  ref: string;
  version: string | null;
  sizeInBytes: number;
  createdAt: string | null;
  lastAccessedAt: string | null;
  normalizedPrefix: string;
  refClass: RefClass;
  isProtected: boolean;
  ageHours: number;
  neverReused: boolean;
  isZombie: boolean;
}

export interface PrefixGroup {
  prefix: string;
  count: number;
  uniqueKeyCount: number;
  totalBytes: number;
  sharePct: number;
  zombieCount: number;
  zombieBytes: number;
  hasDynamicToken: boolean;
  isExplosion: boolean;
  explosionReason: string | null;
  sampleKeys: string[];
  refClasses: RefClass[];
}

export interface RefClassMetrics {
  count: number;
  totalBytes: number;
  sharePct: number;
  zombieCount: number;
  zombieBytes: number;
}

export type RefBreakdown = Record<RefClass, RefClassMetrics>;

export interface AnalysisSummary {
  totalBytes: number;
  listedBytes: number;
  activeCacheCount: number;
  listedCacheCount: number;
  quotaGb: number;
  quotaBytes: number;
  quotaPct: number;
  riskLevel: RiskLevel;
  prefixGroupCount: number;
  explosionCount: number;
  zombieCount: number;
  zombieBytes: number;
  protectedZombieCount: number;
  protectedZombieBytes: number;
  reclaimableZombieCount: number;
  reclaimableBytes: number;
}

export interface CacheAnalysis {
  repo: string | null;
  generatedAt: string;
  config: {
    quotaGb: number;
    zombieHours: number;
    protectRefs: string[];
    explosionMinCount: number;
    explosionMinDynamicKeys: number;
  };
  summary: AnalysisSummary;
  prefixGroups: PrefixGroup[];
  explosions: PrefixGroup[];
  refBreakdown: RefBreakdown;
  entries: AnalyzedCacheEntry[];
  zombies: AnalyzedCacheEntry[];
  reclaimableZombies: AnalyzedCacheEntry[];
  recommendations: string[];
}

export interface PlanPruneOptions {
  protectRefs?: string[];
  maxDelete?: number | null;
}

export interface PrunePlan {
  protectRefs: string[];
  maxDelete: number | null;
  totalEligibleCount: number;
  totalEligibleBytes: number;
  candidates: AnalyzedCacheEntry[];
  candidateCount: number;
  reclaimableBytes: number;
  skippedProtected: AnalyzedCacheEntry[];
  skippedProtectedCount: number;
  skippedProtectedBytes: number;
  skippedByLimitCount: number;
}

export interface ExecutePruneOptions {
  dryRun?: boolean;
}

export interface PruneDeletedEntry {
  id: number;
  key: string;
  ref: string;
  sizeInBytes: number;
}

export interface PruneFailedEntry extends PruneDeletedEntry {
  error: string;
}

export interface PruneExecutionResult {
  dryRun: boolean;
  plannedCount: number;
  deletedCount: number;
  failedCount: number;
  reclaimedBytes: number;
  wouldReclaimBytes: number;
  deleted: PruneDeletedEntry[];
  failed: PruneFailedEntry[];
}

export interface ReportFormatOptions {
  topPrefixes?: number;
  maxCandidates?: number;
}

export declare const BYTES_PER_GB: number;
export declare const DEFAULT_QUOTA_GB: number;
export declare const DEFAULT_ZOMBIE_HOURS: number;
export declare const DEFAULT_PROTECT_REFS: readonly string[];

export declare function parseRepoSlug(repoSlug: string): ParsedRepoSlug;
export declare function parseNextLink(linkHeader: string | null | undefined): string | null;
export declare function createGitHubApiClient(options: GitHubApiClientOptions): GitHubApiClient;

export declare function normalizeKeyPrefix(key: string): string;
export declare function matchesRefPattern(ref: string, pattern: string): boolean;
export declare function isProtectedRef(ref: string, protectRefs?: readonly string[]): boolean;
export declare function classifyRef(ref: string, protectRefs?: readonly string[]): RefClass;
export declare function scoreLruRisk(quotaPct: number): RiskLevel;
export declare function analyzeCaches(options?: AnalyzeCachesOptions): CacheAnalysis;

export declare function planPrune(analysis: CacheAnalysis, options?: PlanPruneOptions): PrunePlan;
export declare function executePrune(
  plan: PrunePlan,
  apiClient?: Pick<GitHubApiClient, 'deleteCache'> | null,
  options?: ExecutePruneOptions
): Promise<PruneExecutionResult>;

export declare function formatBytes(bytes: number): string;
export declare function renderProgressBar(
  pct: number,
  options?: { width?: number; unicode?: boolean }
): string;
export declare function formatTextReport(
  analysis: CacheAnalysis,
  prunePlan?: PrunePlan | null,
  pruneResult?: PruneExecutionResult | null,
  options?: ReportFormatOptions
): string;
export declare function formatJsonReport(
  analysis: CacheAnalysis,
  prunePlan?: PrunePlan | null,
  pruneResult?: PruneExecutionResult | null
): string;
export declare function formatMarkdownReport(
  analysis: CacheAnalysis,
  prunePlan?: PrunePlan | null,
  pruneResult?: PruneExecutionResult | null,
  options?: ReportFormatOptions
): string;
