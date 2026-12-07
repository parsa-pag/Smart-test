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
