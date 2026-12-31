import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  GitHubApiError,
  createGitHubApiClient,
  parseNextLink,
  parseRepoSlug,
} from '../src/index.mjs';

function makeMockResponse({ status = 200, statusText = 'OK', headers = {}, body = null }) {
  const headerMap = new Map(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)])
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    headers: {
      get(name) {
        return headerMap.get(name.toLowerCase()) ?? null;
      },
    },
    async text() {
      if (body === null || body === undefined) {
        return '';
      }
      return typeof body === 'string' ? body : JSON.stringify(body);
    },
  };
}

describe('parseRepoSlug & parseNextLink', () => {
  it('validates owner/repo slugs and rejects traversal/malformed strings', () => {
    assert.deepEqual(parseRepoSlug('acme/web-app'), {
      owner: 'acme',
      repo: 'web-app',
      fullName: 'acme/web-app',
    });
    assert.throws(() => parseRepoSlug('just-one-part'), TypeError);
    assert.throws(() => parseRepoSlug('../etc'), TypeError);
    assert.throws(() => parseRepoSlug('a/b/c'), TypeError);
  });

  it('extracts rel="next" URL from RFC 5988 Link header', () => {
    const link =
      '<https://api.github.com/repos/acme/app/actions/caches?per_page=100&page=2>; rel="next", ' +
      '<https://api.github.com/repos/acme/app/actions/caches?per_page=100&page=5>; rel="last"';
    assert.equal(
      parseNextLink(link),
      'https://api.github.com/repos/acme/app/actions/caches?per_page=100&page=2'
    );
    assert.equal(
      parseNextLink('<https://api.github.com/repos/acme/app/actions/caches?page=1>; rel="prev"'),
      null
    );
  });
});

describe('createGitHubApiClient with injectable fetchImpl', () => {
  it('fetches cache usage, paginates caches via Link headers, deduplicates IDs, and sends Bearer auth', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers });

      if (url.endsWith('/actions/cache/usage')) {
        return makeMockResponse({
          body: {
            full_name: 'acme/app',
            active_caches_size_in_bytes: 3000,
            active_caches_count: 3,
          },
        });
      }

      if (url.includes('page=1')) {
        return makeMockResponse({
          headers: {
            Link: '<https://api.github.com/repos/acme/app/actions/caches?per_page=2&page=2>; rel="next"',
          },
          body: {
            total_count: 3,
            actions_caches: [
              { id: 1, key: 'k1', ref: 'refs/heads/main', size_in_bytes: 1000 },
              { id: 2, key: 'k2', ref: 'refs/pull/1/merge', size_in_bytes: 1000 },
            ],
          },
        });
      }

      if (url.includes('page=2')) {
        return makeMockResponse({
          headers: {
            Link: '<https://api.github.com/repos/acme/app/actions/caches?per_page=2&page=1>; rel="prev"',
          },
          body: {
            total_count: 3,
            actions_caches: [
              // Duplicate id 2 should be deduplicated
              { id: 2, key: 'k2', ref: 'refs/pull/1/merge', size_in_bytes: 1000 },
              { id: 3, key: 'k3', ref: 'refs/pull/2/merge', size_in_bytes: 1000 },
            ],
          },
        });
      }

      if (init.method === 'DELETE' && url.endsWith('/actions/caches/2')) {
        return makeMockResponse({ status: 204, statusText: 'No Content' });
      }

      throw new Error(`Unexpected request: ${init.method} ${url}`);
    };

    const client = createGitHubApiClient({
      repo: 'acme/app',
      token: 'ghp_test_token_123',
      fetchImpl,
    });

    const usage = await client.getCacheUsage();
    assert.equal(usage.active_caches_size_in_bytes, 3000);
    assert.equal(usage.active_caches_count, 3);

    const listed = await client.listCaches({ perPage: 2 });
    assert.equal(listed.total_count, 3);
    assert.deepEqual(
      listed.actions_caches.map((c) => c.id),
      [1, 2, 3]
    );

    const del = await client.deleteCache(2);
    assert.deepEqual(del, { deleted: true, id: 2, status: 204 });

    assert.equal(calls[0].headers.Authorization, 'Bearer ghp_test_token_123');
    assert.equal(calls[0].headers.Accept, 'application/vnd.github+json');
    assert.equal(calls[calls.length - 1].method, 'DELETE');
  });

  it('reports actionable GitHubApiError for 401, 403 rate-limit, 403 permission, and 404', async () => {
    const scenarios = [
      {
        status: 401,
        headers: {},
        body: { message: 'Bad credentials' },
        expectedCode: 'UNAUTHORIZED',
        pattern: /401.*GITHUB_TOKEN/i,
      },
      {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1773576000' },
        body: { message: 'API rate limit exceeded' },
        expectedCode: 'RATE_LIMITED',
        pattern: /rate limit exceeded.*Resets at/i,
      },
      {
        status: 403,
        headers: { 'x-ratelimit-remaining': '4999' },
        body: { message: 'Resource not accessible by integration' },
        expectedCode: 'FORBIDDEN',
        pattern: /actions: read/i,
      },
      {
        status: 404,
        headers: {},
        body: { message: 'Not Found' },
        expectedCode: 'NOT_FOUND',
        pattern: /404.*Verify repository/i,
      },
    ];

    for (const scenario of scenarios) {
      const client = createGitHubApiClient({
        repo: 'acme/app',
        token: 'tok',
        fetchImpl: async () =>
          makeMockResponse({
            status: scenario.status,
            headers: scenario.headers,
            body: scenario.body,
          }),
      });

      await assert.rejects(client.getCacheUsage(), (err) => {
        assert.ok(err instanceof GitHubApiError);
        assert.equal(err.status, scenario.status);
        assert.equal(err.code, scenario.expectedCode);
        assert.match(err.message, scenario.pattern);
        return true;
      });
    }
  });

  it('supports fallback page pagination without Link headers and reports 403 write guidance on DELETE', async () => {
    const requestedUrls = [];
    const client = createGitHubApiClient({
      repo: 'acme/app',
      token: 'tok',
      fetchImpl: async (url, init) => {
        requestedUrls.push(`${init.method} ${url}`);
        if (init.method === 'DELETE') {
          return makeMockResponse({
            status: 403,
            body: { message: 'Resource not accessible by integration' },
          });
        }
        if (url.includes('page=1')) {
          return makeMockResponse({
            body: {
              total_count: 3,
              actions_caches: [
                { id: 10, key: 'a', ref: 'refs/heads/main', size_in_bytes: 100 },
                { id: 11, key: 'b', ref: 'refs/pull/1/merge', size_in_bytes: 100 },
              ],
            },
          });
        }
        return makeMockResponse({
          body: {
            total_count: 3,
            actions_caches: [
              { id: 12, key: 'c', ref: 'refs/pull/2/merge', size_in_bytes: 100 },
            ],
          },
        });
      },
    });

    const listed = await client.listCaches({ perPage: 2 });
    assert.deepEqual(
      listed.actions_caches.map((c) => c.id),
      [10, 11, 12]
    );
    assert.equal(requestedUrls.length, 2);

    await assert.rejects(client.deleteCache(11), (err) => {
      assert.ok(err instanceof GitHubApiError);
      assert.equal(err.status, 403);
      assert.equal(err.code, 'FORBIDDEN');
      assert.match(err.message, /actions: write/i);
      return true;
    });
  });
});
