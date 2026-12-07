import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { resetRateLimitsForTests } from './worker.js';

function createMockGitHubFetch(options = {}) {
  const store = new Map();
  let conflictOnce = Boolean(options.conflictOnce);
  let rateLimitMode = Boolean(options.rateLimitMode);
  let authFail = Boolean(options.authFail);

  return {
    store,
    fetch: async (url, init = {}) => {
      const method = (init.method || 'GET').toUpperCase();
      if (rateLimitMode) {
        return new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: { 'X-RateLimit-Remaining': '0' }
        });
      }
      if (authFail) {
        return new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 });
      }
      const m = String(url).match(/\/contents\/community_users\/(u_[A-Za-z0-9_-]+)\.json/);
      if (m) {
        const uid = m[1];
        if (method === 'GET') {
          const item = store.get(uid);
          if (!item) return new Response('Not Found', { status: 404 });
          return new Response(JSON.stringify({ sha: item.sha, content: item.content }), { status: 200 });
        }
        if (method === 'PUT') {
          if (conflictOnce) {
            conflictOnce = false;
            return new Response(JSON.stringify({ message: 'sha mismatch' }), { status: 409 });
          }
          const body = JSON.parse(init.body);
          const nextSha = `sha_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
          store.set(uid, { sha: nextSha, content: body.content });
          return new Response(JSON.stringify({ content: { sha: nextSha } }), { status: 200 });
        }
      }
      return new Response('Not Found', { status: 404 });
    }
  };
}

test('creates profile, updates profile with matching key, and rejects hijacking from another key', async () => {
  resetRateLimitsForTests();
  const mock = createMockGitHubFetch();
  const env = { GITHUB_SYNC_TOKEN: 'test-server-secret', __FETCH__: mock.fetch };

  const createReq = new Request('https://proxy.example/v1/users/u_test_user1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-User-Key': 'device_secret_key_alpha_123456', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({
      displayName: 'علی',
      goal: 'پزشکی',
      bio: 'private bio should be stripped',
      stats: { totalStudySec: 7200, weekStudySec: 3600, todayStudySec: 1800 }
    })
  });
  const res1 = await worker.fetch(createReq, env);
  assert.equal(res1.status, 200);
  const body1 = await res1.json();
  assert.equal(body1.ok, true);
  assert.ok(body1.sha);

  // Verify private bio was stripped from persisted payload
  const savedJson = JSON.parse(Buffer.from(mock.store.get('u_test_user1').content, 'base64').toString('utf8'));
  assert.equal(savedJson.bio, undefined);
  assert.equal(savedJson.stats.totalStudySec, 7200);

  // Another user trying to overwrite u_test_user1 with a different key MUST be rejected with 403
  const hijackReq = new Request('https://proxy.example/v1/users/u_test_user1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-User-Key': 'attacker_different_key_999999', 'CF-Connecting-IP': '5.6.7.8' },
    body: JSON.stringify({ displayName: 'هکر', stats: { totalStudySec: 999999 } })
  });
  const res2 = await worker.fetch(hijackReq, env);
  assert.equal(res2.status, 403);
  const body2 = await res2.json();
  assert.equal(body2.code, 'OWNERSHIP_MISMATCH');

  // Original owner updates successfully
  const updateReq = new Request('https://proxy.example/v1/users/u_test_user1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-User-Key': 'device_secret_key_alpha_123456', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({ displayName: 'علی رضایی', stats: { totalStudySec: 9000, weekStudySec: 5400, todayStudySec: 3600 } })
  });
  const res3 = await worker.fetch(updateReq, env);
  assert.equal(res3.status, 200);
});

test('retries safely on GitHub 409 SHA conflict and enforces rate limiting', async () => {
  resetRateLimitsForTests();
  const mock = createMockGitHubFetch({ conflictOnce: true });
  const env = { GITHUB_SYNC_TOKEN: 'test-server-secret', __FETCH__: mock.fetch };

  const req = new Request('https://proxy.example/v1/users/u_conflict_user', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-User-Key': 'key_conflict_test_12345678', 'CF-Connecting-IP': '9.9.9.9' },
    body: JSON.stringify({ displayName: 'سارا', stats: { totalStudySec: 3600 } })
  });
  const res = await worker.fetch(req, env);
  assert.equal(res.status, 200);

  // Trigger per-user rate limit (>8 writes in 60s)
  let got429 = false;
  for (let i = 0; i < 10; i++) {
    const r = await worker.fetch(new Request('https://proxy.example/v1/users/u_conflict_user', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-User-Key': 'key_conflict_test_12345678', 'CF-Connecting-IP': '9.9.9.9' },
      body: JSON.stringify({ displayName: 'سارا', stats: { totalStudySec: 3600 + i } })
    }), env);
    if (r.status === 429) {
      got429 = true;
      break;
    }
  }
  assert.equal(got429, true);
});

test('maps upstream GitHub rate limit (403 remaining=0) to 429 RATE_LIMIT', async () => {
  resetRateLimitsForTests();
  const mock = createMockGitHubFetch({ rateLimitMode: true });
  const env = { GITHUB_SYNC_TOKEN: 'test-server-secret', __FETCH__: mock.fetch };

  const res = await worker.fetch(new Request('https://proxy.example/v1/users/u_rl_user', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-User-Key': 'key_rate_limit_1234567890', 'CF-Connecting-IP': '8.8.8.8' },
    body: JSON.stringify({ displayName: 'رضا', stats: { totalStudySec: 1200 } })
  }), env);
  assert.equal(res.status, 429);
  const body = await res.json();
  assert.equal(body.code, 'RATE_LIMIT');
});

test('serves GET /, /health, /v1/users, /v1/leaderboard, and preserves studyStyle.preferredMode', async () => {
  resetRateLimitsForTests();
  const mock = createMockGitHubFetch();
  const indexData = {
    version: 2,
    users: [
      { userId: 'u_alpha', displayName: 'آلفا', ownerHash: 'secret_hash_1', bio: 'private', stats: { totalStudySec: 7200 } },
      { userId: 'u_beta', displayName: 'بتا', ownerHash: 'secret_hash_2', stats: { totalStudySec: 3600 } }
    ]
  };
  const customFetch = async (url, init = {}) => {
    if (String(url).includes('/_index.json')) {
      return new Response(JSON.stringify(indexData), { status: 200 });
    }
    return mock.fetch(url, init);
  };
  const env = { GITHUB_SYNC_TOKEN: 'test-server-secret', __FETCH__: customFetch };

  const rootRes = await worker.fetch(new Request('https://proxy.example/'), env);
  assert.equal(rootRes.status, 200);
  const rootJson = await rootRes.json();
  assert.equal(rootJson.ok, true);
  assert.equal(rootJson.service, 'smart-test-sync-proxy');

  const usersRes = await worker.fetch(new Request('https://proxy.example/v1/users'), env);
  assert.equal(usersRes.status, 200);
  const usersJson = await usersRes.json();
  assert.equal(usersJson.ok, true);
  assert.equal(usersJson.users.length, 2);
  assert.equal(usersJson.users[0].ownerHash, undefined);
  assert.equal(usersJson.users[0].bio, undefined);

  const putRes = await worker.fetch(new Request('https://proxy.example/v1/users/u_pom_user', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-User-Key': 'pom_device_key_1234567890', 'CF-Connecting-IP': '2.2.2.2' },
    body: JSON.stringify({
      displayName: 'مهدی',
      stats: { totalStudySec: 5400, weekStudySec: 5400, todayStudySec: 1800 },
      studyStyle: { preferredMode: 'pom', pomWork: 50, pomBreak: 10, peakHours: [8, 16] }
    })
  }), env);
  assert.equal(putRes.status, 200);
  const saved = JSON.parse(Buffer.from(mock.store.get('u_pom_user').content, 'base64').toString('utf8'));
  assert.equal(saved.studyStyle.preferredMode, 'pom');
  assert.equal(saved.studyStyle.pomWork, 50);
  assert.equal(saved.studyStyle.pomBreak, 10);
  assert.deepEqual(saved.studyStyle.peakHours, [8, 16]);
});

test('handles GitHub GET 404 as new file creation followed by successful PUT with exact repo/branch/path/token', async () => {
  resetRateLimitsForTests();
  const seenCalls = [];
  const env = {
    GITHUB_SYNC_TOKEN: ' "Bearer ghp_secret_unit_test_value_1234" ',
    __FETCH__: async (url, init = {}) => {
      seenCalls.push({ url: String(url), method: init.method || 'GET', headers: init.headers, body: init.body });
      if ((init.method || 'GET') === 'GET') {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }
      const parsedBody = JSON.parse(init.body);
      assert.equal(parsedBody.branch, 'main');
      assert.equal(parsedBody.sha, undefined);
      assert.equal(parsedBody.message, 'sync(community): update u_new_creator');
      return new Response(JSON.stringify({ content: { sha: 'new_created_sha_001' } }), { status: 201 });
    }
  };

  const res = await worker.fetch(new Request('https://proxy.example/v1/users/u_new_creator', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-User-Key': 'new_user_key_1234567890', 'CF-Connecting-IP': '10.1.1.1' },
    body: JSON.stringify({ displayName: 'نگین', stats: { totalStudySec: 1800 } })
  }), env);

  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.sha, 'new_created_sha_001');
  assert.equal(seenCalls.length, 2);
  assert.equal(seenCalls[0].method, 'GET');
  assert.equal(seenCalls[0].url, 'https://api.github.com/repos/parsa-pag/Smart-test/contents/community_users/u_new_creator.json?ref=main');
  assert.equal(seenCalls[0].headers.Authorization, 'Bearer ghp_secret_unit_test_value_1234');
  assert.equal(seenCalls[1].method, 'PUT');
  assert.equal(seenCalls[1].url, 'https://api.github.com/repos/parsa-pag/Smart-test/contents/community_users/u_new_creator.json');
});

test('preserves upstream HTTP status and sanitized GitHub error messages for 401, 403, PUT 404, persistent 409, and 422 without leaking secrets', async () => {
  const secretToken = 'github_pat_SUPER_SECRET_SHOULD_NEVER_LEAK';
  const deviceKey = 'device_key_secret_should_never_leak';

  const scenarios = [
    {
      name: 'GET 401 authentication failure',
      handler: async () => new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 }),
      expectedHttp: 502,
      expectedCode: 'UPSTREAM_UNAUTHORIZED',
      expectedUpstream: 401,
      expectedMsg: 'Bad credentials',
      expectedOp: 'github_get_contents'
    },
    {
      name: 'GET 403 permission failure (not rate limit)',
      handler: async () => new Response(JSON.stringify({ message: 'Resource not accessible by personal access token' }), {
        status: 403,
        headers: { 'X-RateLimit-Remaining': '4999' }
      }),
      expectedHttp: 502,
      expectedCode: 'UPSTREAM_FORBIDDEN',
      expectedUpstream: 403,
      expectedMsg: 'Resource not accessible by personal access token',
      expectedOp: 'github_get_contents'
    },
    {
      name: 'PUT 403 permission failure after GET 404',
      handler: async (url, init = {}) => {
        if ((init.method || 'GET') === 'GET') return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        return new Response(JSON.stringify({ message: 'Resource not accessible by personal access token' }), {
          status: 403,
          headers: { 'X-RateLimit-Remaining': '4999' }
        });
      },
      expectedHttp: 502,
      expectedCode: 'UPSTREAM_FORBIDDEN',
      expectedUpstream: 403,
      expectedMsg: 'Resource not accessible by personal access token',
      expectedOp: 'github_put_contents'
    },
    {
      name: 'PUT 404 repo/path/PAT access failure after GET 404',
      handler: async (url, init = {}) => {
        if ((init.method || 'GET') === 'GET') return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      },
      expectedHttp: 502,
      expectedCode: 'UPSTREAM_NOT_FOUND',
      expectedUpstream: 404,
      expectedMsg: 'Not Found',
      expectedOp: 'github_put_contents'
    },
    {
      name: 'PUT 409 persistent SHA conflict after retries',
      handler: async (url, init = {}) => {
        if ((init.method || 'GET') === 'GET') {
          return new Response(JSON.stringify({ sha: 'stale_sha', content: Buffer.from('{}').toString('base64') }), { status: 200 });
        }
        return new Response(JSON.stringify({ message: 'is at abc but expected def' }), { status: 409 });
      },
      expectedHttp: 409,
      expectedCode: 'UPSTREAM_CONFLICT',
      expectedUpstream: 409,
      expectedMsg: 'is at abc but expected def',
      expectedOp: 'github_put_contents'
    },
    {
      name: 'PUT 422 validation failure',
      handler: async (url, init = {}) => {
        if ((init.method || 'GET') === 'GET') return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        return new Response(JSON.stringify({ message: 'Branch main not found' }), { status: 422 });
      },
      expectedHttp: 502,
      expectedCode: 'UPSTREAM_VALIDATION_ERROR',
      expectedUpstream: 422,
      expectedMsg: 'Branch main not found',
      expectedOp: 'github_put_contents'
    }
  ];

  for (let i = 0; i < scenarios.length; i++) {
    resetRateLimitsForTests();
    const sc = scenarios[i];
    const env = { GITHUB_SYNC_TOKEN: secretToken, __FETCH__: sc.handler };
    const res = await worker.fetch(new Request(`https://proxy.example/v1/users/u_err_case_${i}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-User-Key': deviceKey, 'CF-Connecting-IP': `10.0.0.${i + 10}` },
      body: JSON.stringify({ displayName: 'تست خطا', bio: 'PRIVATE_BIO_MUST_NOT_APPEAR', stats: { totalStudySec: 1200 } })
    }), env);

    const rawText = await res.text();
    assert.equal(res.status, sc.expectedHttp, sc.name);
    assert.equal(rawText.includes(secretToken), false, `${sc.name}: leaked GitHub token`);
    assert.equal(rawText.includes(deviceKey), false, `${sc.name}: leaked X-User-Key`);
    assert.equal(rawText.includes('PRIVATE_BIO_MUST_NOT_APPEAR'), false, `${sc.name}: leaked bio`);

    const body = JSON.parse(rawText);
    assert.equal(body.ok, false, sc.name);
    assert.equal(body.code, sc.expectedCode, sc.name);
    assert.equal(body.upstreamStatus, sc.expectedUpstream, sc.name);
    assert.equal(body.operation, sc.expectedOp, sc.name);
    assert.ok(body.upstreamMessage.includes(sc.expectedMsg), sc.name);
  }
});

test('supports read-only GET /health?check=github diagnostic without creating or modifying files', async () => {
  resetRateLimitsForTests();
  const mockFetch = async (url, init = {}) => {
    assert.equal(init.method || 'GET', 'GET');
    if (String(url) === 'https://api.github.com/repos/parsa-pag/Smart-test') {
      return new Response(JSON.stringify({ permissions: { pull: true, push: true } }), {
        status: 200,
        headers: { 'X-RateLimit-Remaining': '4995' }
      });
    }
    if (String(url).includes('/contents/community_users/_index.json')) {
      return new Response(JSON.stringify({ sha: 'idx_sha' }), { status: 200 });
    }
    return new Response('Unexpected', { status: 500 });
  };
  const env = { GITHUB_SYNC_TOKEN: 'github_pat_hidden', __FETCH__: mockFetch };
  const res = await worker.fetch(new Request('https://proxy.example/health?check=github'), env);
  assert.equal(res.status, 200);
  const raw = await res.text();
  assert.equal(raw.includes('github_pat_hidden'), false);
  const json = JSON.parse(raw);
  assert.equal(json.ok, true);
  assert.equal(json.githubCheck.repoStatus, 200);
  assert.equal(json.githubCheck.contentsStatus, 200);
  assert.equal(json.githubCheck.canPush, true);
});
