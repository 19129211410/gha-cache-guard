const DEFAULT_BASE_URL = 'https://api.github.com';
const DEFAULT_USER_AGENT = 'gha-cache-guard/0.1.0';
const DEFAULT_PER_PAGE = 100;
const DEFAULT_MAX_PAGES = 100;
const API_VERSION = '2022-11-28';

export class GitHubApiError extends Error {
  constructor(
    message,
    { status, code, url, rateLimitRemaining = null, rateLimitReset = null, body = null }
  ) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
    this.code = code;
    this.url = url;
    this.rateLimitRemaining = rateLimitRemaining;
    this.rateLimitReset = rateLimitReset;
    this.body = body;
  }
}

export function parseRepoSlug(repoSlug) {
  if (typeof repoSlug !== 'string') {
    throw new TypeError('Repository must be a non-empty "owner/repo" string.');
  }
  const trimmed = repoSlug.trim();
  const parts = trimmed.split('/');
  if (parts.length !== 2) {
    throw new TypeError(`Invalid repository "${repoSlug}". Expected "owner/repo" format.`);
  }
  const [owner, repo] = parts;
  const validSegment = /^[A-Za-z0-9._-]+$/;
  if (
    !owner ||
    !repo ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..' ||
    !validSegment.test(owner) ||
    !validSegment.test(repo)
  ) {
    throw new TypeError(`Invalid repository "${repoSlug}". Expected "owner/repo" format.`);
  }
  return { owner, repo, fullName: `${owner}/${repo}` };
}

export function parseNextLink(linkHeader) {
  if (typeof linkHeader !== 'string' || !linkHeader.trim()) {
    return null;
  }
  const segments = linkHeader.split(',');
  for (const segment of segments) {
    const match = segment.match(/<([^>]+)>\s*;\s*rel="([^"]+)"/i);
    if (match && match[2].toLowerCase() === 'next') {
      return match[1];
    }
  }
  return null;
}

function getHeader(headers, name) {
  if (!headers) {
    return null;
  }
  if (typeof headers.get === 'function') {
    return headers.get(name);
  }
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return value == null ? null : String(value);
    }
  }
  return null;
}

function parseRateLimitHeaders(headers) {
  const remainingRaw = getHeader(headers, 'x-ratelimit-remaining');
  const resetRaw = getHeader(headers, 'x-ratelimit-reset');
  const remaining =
    remainingRaw !== null && remainingRaw !== '' && Number.isFinite(Number(remainingRaw))
      ? Number(remainingRaw)
      : null;
  let resetIso = null;
  if (resetRaw !== null && resetRaw !== '' && Number.isFinite(Number(resetRaw))) {
    resetIso = new Date(Number(resetRaw) * 1000).toISOString();
  }
  return { rateLimitRemaining: remaining, rateLimitReset: resetIso };
}

async function readResponseBody(response) {
  if (response.status === 204) {
    return null;
  }
  const text = typeof response.text === 'function' ? await response.text() : '';
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function buildApiError({ status, statusText, url, headers, body, method }) {
  const { rateLimitRemaining, rateLimitReset } = parseRateLimitHeaders(headers);
  const apiMessage =
    body && typeof body === 'object' && typeof body.message === 'string'
      ? body.message
      : typeof body === 'string' && body.trim()
        ? body.trim()
        : statusText || 'Unknown GitHub API error';

  const isRateLimited =
    status === 429 ||
    (status === 403 &&
      (rateLimitRemaining === 0 || /rate limit/i.test(apiMessage)));

  if (status === 401) {
    return new GitHubApiError(
      `GitHub API authentication failed (401): ${apiMessage}. Verify GITHUB_TOKEN is valid and not expired.`,
      { status, code: 'UNAUTHORIZED', url, rateLimitRemaining, rateLimitReset, body }
    );
  }

  if (isRateLimited) {
    const resetHint = rateLimitReset ? ` Resets at ${rateLimitReset}.` : '';
    return new GitHubApiError(
      `GitHub API rate limit exceeded (${status}): ${apiMessage}.${resetHint}`,
      { status, code: 'RATE_LIMITED', url, rateLimitRemaining, rateLimitReset, body }
    );
  }

  if (status === 403) {
    const permHint =
      method === 'DELETE'
        ? 'Deleting caches requires "actions: write" permission.'
        : 'Reading cache metadata requires "actions: read" permission.';
    return new GitHubApiError(
      `GitHub API permission denied (403): ${apiMessage}. ${permHint}`,
      { status, code: 'FORBIDDEN', url, rateLimitRemaining, rateLimitReset, body }
    );
  }

  if (status === 404) {
    return new GitHubApiError(
      `GitHub API resource not found (404): ${apiMessage}. Verify repository name, cache ID, and token access.`,
      { status, code: 'NOT_FOUND', url, rateLimitRemaining, rateLimitReset, body }
    );
  }

  return new GitHubApiError(
    `GitHub API request failed (${status}): ${apiMessage}`,
    { status, code: 'HTTP_ERROR', url, rateLimitRemaining, rateLimitReset, body }
  );
}

export function createGitHubApiClient(options = {}) {
  if (!options || typeof options !== 'object') {
    throw new TypeError('createGitHubApiClient requires an options object.');
  }

  let owner;
  let repo;
  if (options.owner) {
    const parsed = parseRepoSlug(`${options.owner}/${options.repo ?? ''}`);
    owner = parsed.owner;
    repo = parsed.repo;
  } else {
    const parsed = parseRepoSlug(options.repo);
    owner = parsed.owner;
    repo = parsed.repo;
  }

  const baseUrl = String(options.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const token = options.token ? String(options.token).trim() : '';
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const userAgent = options.userAgent || DEFAULT_USER_AGENT;
  const defaultPerPage = Math.min(100, Math.max(1, Number(options.perPage ?? DEFAULT_PER_PAGE)));
  const defaultMaxPages = Math.max(1, Number(options.maxPages ?? DEFAULT_MAX_PAGES));

  if (typeof fetchImpl !== 'function') {
    throw new TypeError('A valid fetch implementation is required.');
  }

  const encodedOwner = encodeURIComponent(owner);
  const encodedRepo = encodeURIComponent(repo);
  const repoPrefix = `${baseUrl}/repos/${encodedOwner}/${encodedRepo}`;

  function buildHeaders() {
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': API_VERSION,
      'User-Agent': userAgent,
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }

  async function requestJson(url, method = 'GET') {
    const response = await fetchImpl(url, {
      method,
      headers: buildHeaders(),
    });
    const body = await readResponseBody(response);
    if (!response.ok) {
      throw buildApiError({
        status: response.status,
        statusText: response.statusText,
        url,
        headers: response.headers,
        body,
        method,
      });
    }
    return { status: response.status, headers: response.headers, body };
  }

  async function getCacheUsage() {
    const url = `${repoPrefix}/actions/cache/usage`;
    const { body } = await requestJson(url, 'GET');
    if (!body || typeof body !== 'object') {
      throw new Error('Unexpected empty response from GitHub cache usage endpoint.');
    }
    return {
      full_name: body.full_name ?? `${owner}/${repo}`,
      active_caches_size_in_bytes: Number(body.active_caches_size_in_bytes ?? 0),
      active_caches_count: Number(body.active_caches_count ?? 0),
    };
  }

  async function listCaches(listOptions = {}) {
    const perPage = Math.min(
      100,
      Math.max(1, Math.trunc(Number(listOptions.perPage ?? defaultPerPage)))
    );
    const maxPages = Math.max(1, Math.trunc(Number(listOptions.maxPages ?? defaultMaxPages)));

    const initialParams = new URLSearchParams({
      per_page: String(perPage),
      page: '1',
    });
    if (listOptions.sort) {
      initialParams.set('sort', String(listOptions.sort));
    }
    if (listOptions.direction) {
      initialParams.set('direction', String(listOptions.direction));
    }

    let nextUrl = `${repoPrefix}/actions/caches?${initialParams.toString()}`;
    let page = 1;
    let totalCount = null;
    const seenIds = new Set();
    const allCaches = [];

    while (nextUrl && page <= maxPages) {
      const { headers, body } = await requestJson(nextUrl, 'GET');
      if (!body || typeof body !== 'object' || !Array.isArray(body.actions_caches)) {
        throw new Error('Unexpected response payload from GitHub actions caches endpoint.');
      }

      if (typeof body.total_count === 'number') {
        totalCount = body.total_count;
      }

      const batch = body.actions_caches;
      for (const item of batch) {
        if (item && item.id != null) {
          if (seenIds.has(item.id)) {
            continue;
          }
          seenIds.add(item.id);
        }
        allCaches.push(item);
      }

      const linkHeader = getHeader(headers, 'link');
      if (linkHeader !== null) {
        nextUrl = parseNextLink(linkHeader);
        page += 1;
        continue;
      }

      const hasMoreByCount =
        batch.length === perPage && (totalCount === null || allCaches.length < totalCount);
      if (hasMoreByCount) {
        page += 1;
        const pageParams = new URLSearchParams(initialParams);
        pageParams.set('page', String(page));
        nextUrl = `${repoPrefix}/actions/caches?${pageParams.toString()}`;
      } else {
        nextUrl = null;
      }
    }

    return {
      total_count: totalCount ?? allCaches.length,
      actions_caches: allCaches,
    };
  }

  async function deleteCache(cacheId) {
    const id = Number(cacheId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new TypeError(`Invalid cache ID "${cacheId}". Expected a positive integer.`);
    }
    const url = `${repoPrefix}/actions/caches/${encodeURIComponent(String(id))}`;
    const { status } = await requestJson(url, 'DELETE');
    return {
      deleted: true,
      id,
      status,
    };
  }

  return {
    owner,
    repo,
    fullName: `${owner}/${repo}`,
    getCacheUsage,
    listCaches,
    deleteCache,
  };
}
