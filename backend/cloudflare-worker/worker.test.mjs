import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import worker, { resetRateLimitsForTests } from './worker.js';

/**
 * In-memory D1 wrapper backed by genuine SQLite (`node:sqlite`), implementing
 * `.prepare(sql).bind(...).first() / .all() / .run()` and `.batch()`.
 */
function createMockD1(seedSql = '') {
  const sqlite = new DatabaseSync(':memory:');
  if (seedSql) {
    sqlite.exec(seedSql);
  }
  return {
    sqlite,
    prepare(sql) {
      let boundArgs = [];
      const stmt = sqlite.prepare(sql);
      return {
        bind(...args) {
          boundArgs = args;
          return this;
        },
        async first(colName) {
          const row = stmt.get(...boundArgs);
          if (!row) return null;
          if (colName) return row[colName] ?? null;
          return { ...row };
        },
        async all() {
          const results = stmt.all(...boundArgs).map(r => ({ ...r }));
          return { success: true, results };
        },
        async run() {
          const info = stmt.run(...boundArgs);
          return {
            success: true,
            meta: {
              changes: Number(info.changes || 0),
              last_row_id: Number(info.lastInsertRowid || 0)
            }
          };
        }
      };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) {
        out.push(await s.run());
      }
      return out;
    }
  };
}

function createMockGitHubFetch(options = {}) {
  const store = new Map();
  let conflictOnce = Boolean(options.conflictOnce);
  let rateLimitMode = Boolean(options.rateLimitMode);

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

// Client-side WebCrypto helpers matching PWA / Android WebView exactly
function bytesToB64(bytes) {
  return Buffer.from(bytes).toString('base64');
}
function b64ToBytes(b64) {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

async function deriveAuthAndKek(password, authSalt, encryptionSalt, iterations = 60000) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits', 'deriveKey']);
  const authBits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(`sts-auth:${authSalt}`), iterations, hash: 'SHA-256' },
    baseKey,
    256
  );
  const kek = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode(`sts-enc:${encryptionSalt}`), iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  return { authProof: bytesToB64(new Uint8Array(authBits)), kek };
}

async function createWrappedDek(kek) {
  const dekRaw = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode('sts-master-dek-v1') },
    kek,
    dekRaw
  );
  return {
    dekRaw,
    wrappedDek: bytesToB64(new Uint8Array(ct)),
    wrappedDekNonce: bytesToB64(iv)
  };
}

async function unwrapDek(kek, wrappedDek, wrappedDekNonce) {
  const enc = new TextEncoder();
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64ToBytes(wrappedDekNonce), additionalData: enc.encode('sts-master-dek-v1') },
    kek,
    b64ToBytes(wrappedDek)
  );
  return new Uint8Array(pt);
}

async function rewrapDek(kek, dekRaw) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode('sts-master-dek-v1') },
    kek,
    dekRaw
  );
  return { wrappedDek: bytesToB64(new Uint8Array(ct)), wrappedDekNonce: bytesToB64(iv) };
}

async function encryptSyncDoc(dekRaw, accountId, docId, revision, obj) {
  const key = await crypto.subtle.importKey('raw', dekRaw, { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const aad = enc.encode(`${accountId}:${docId}:${revision}`);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    enc.encode(JSON.stringify(obj))
  );
  return { ciphertext: bytesToB64(new Uint8Array(ct)), nonce: bytesToB64(iv) };
}

async function decryptSyncDoc(dekRaw, accountId, docId, revision, ciphertext, nonce) {
  const key = await crypto.subtle.importKey('raw', dekRaw, { name: 'AES-GCM' }, false, ['decrypt']);
  const enc = new TextEncoder();
  const aad = enc.encode(`${accountId}:${docId}:${revision}`);
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64ToBytes(nonce), additionalData: aad },
    key,
    b64ToBytes(ciphertext)
  );
  return JSON.parse(new TextDecoder().decode(pt));
}

async function registerTestAccount(env, username, password, deviceId = 'dev_android_001', platform = 'android') {
  const authSalt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const encryptionSalt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const kdfIterations = 60000;
  const { authProof, kek } = await deriveAuthAndKek(password, authSalt, encryptionSalt, kdfIterations);
  const { dekRaw, wrappedDek, wrappedDekNonce } = await createWrappedDek(kek);

  const res = await worker.fetch(new Request('https://proxy.example/v1/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({
      username,
      authSalt,
      authProof,
      encryptionSalt,
      kdfIterations,
      wrappedDek,
      wrappedDekNonce,
      deviceId,
      deviceName: platform === 'ios' ? 'iPhone Safari' : 'Android Phone',
      platform,
      appVersion: '5.2'
    })
  }), env);
  const json = await res.json();
  return { res, json, dekRaw, authSalt, encryptionSalt, kdfIterations };
}

test('full cross-platform register, login, E2EE sync, password change preserving E2EE data, and username update', async () => {
  resetRateLimitsForTests();
  const d1 = createMockD1();
  const env = {
    DB: d1,
    AUTH_SERVER_PEPPER: 'test-pepper-secret',
    GITHUB_SYNC_TOKEN: 'test-gh-token',
    __FETCH__: createMockGitHubFetch().fetch
  };

  // 1. Register on Android
  const reg = await registerTestAccount(env, 'AliReza_99', 'Str0ngPass!2026', 'dev_android_a1', 'android');
  assert.equal(reg.res.status, 201);
  assert.equal(reg.json.ok, true);
  assert.equal(reg.json.account.role, 'user');
  const accountId = reg.json.account.accountId;

  // Verify duplicate username (case-insensitive) is rejected
  const dup = await registerTestAccount(env, 'alireza_99', 'OtherPass!2026', 'dev_ios_1', 'ios');
  assert.equal(dup.res.status, 409);
  assert.equal(dup.json.code, 'USERNAME_TAKEN');

  // 2. Encrypt local study data on Android and push revision 0 -> 1
  const studyPayload = { exams: [{ id: 'ex_1', title: 'فیزیک', percent: 82.5 }], tasks: [{ id: 101, title: 'تست دینامیک' }] };
  const enc1 = await encryptSyncDoc(reg.dekRaw, accountId, 'main', 1, studyPayload);
  const putRes = await worker.fetch(new Request('https://proxy.example/v1/sync/documents/main', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.json.sessionToken}` },
    body: JSON.stringify({ baseRevision: 0, ...enc1, payloadHash: 'hash1' })
  }), env);
  assert.equal(putRes.status, 200);
  const putJson = await putRes.json();
  assert.equal(putJson.revision, 1);

  // Verify server D1 never stores plaintext study data
  const rawDbRow = await d1.prepare('SELECT ciphertext FROM sync_documents WHERE account_id = ?').bind(accountId).first();
  assert.equal(rawDbRow.ciphertext.includes('فیزیک'), false);
  assert.equal(rawDbRow.ciphertext.includes('دینامیک'), false);

  // 3. Login from iPhone PWA with same account, unwrap DEK, decrypt study data
  const paramsRes = await worker.fetch(new Request('https://proxy.example/v1/auth/params', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://smart-test-sheet.pages.dev' },
    body: JSON.stringify({ username: 'alireza_99' })
  }), env);
  assert.equal(paramsRes.status, 200);
  assert.equal(paramsRes.headers.get('Access-Control-Allow-Origin'), 'https://smart-test-sheet.pages.dev');
  const params = await paramsRes.json();

  const iosDerived = await deriveAuthAndKek('Str0ngPass!2026', params.authSalt, params.encryptionSalt, params.kdfIterations);
  const loginRes = await worker.fetch(new Request('https://proxy.example/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://smart-test-sheet.pages.dev' },
    body: JSON.stringify({
      username: 'alireza_99',
      authProof: iosDerived.authProof,
      deviceId: 'dev_ios_safari_99',
      deviceName: 'iPhone 15 Safari',
      platform: 'ios'
    })
  }), env);
  assert.equal(loginRes.status, 200);
  const loginJson = await loginRes.json();
  const iosToken = loginJson.sessionToken;
  const iosDek = await unwrapDek(iosDerived.kek, loginJson.account.wrappedDek, loginJson.account.wrappedDekNonce);
  assert.deepEqual(iosDek, reg.dekRaw);

  const getDocRes = await worker.fetch(new Request('https://proxy.example/v1/sync/documents/main', {
    method: 'GET',
    headers: { Authorization: `Bearer ${iosToken}` }
  }), env);
  const getDocJson = await getDocRes.json();
  assert.equal(getDocJson.exists, true);
  assert.equal(getDocJson.revision, 1);
  const decryptedOnIos = await decryptSyncDoc(iosDek, accountId, 'main', getDocJson.revision, getDocJson.ciphertext, getDocJson.nonce);
  assert.deepEqual(decryptedOnIos, studyPayload);

  // 4. Stale revision PUT triggers 409 REVISION_CONFLICT
  const enc2 = await encryptSyncDoc(iosDek, accountId, 'main', 2, { ...studyPayload, extra: 'from_ios' });
  const put2 = await worker.fetch(new Request('https://proxy.example/v1/sync/documents/main', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${iosToken}` },
    body: JSON.stringify({ baseRevision: 1, ...enc2 })
  }), env);
  assert.equal((await put2.json()).revision, 2);

  const staleAndroidPut = await worker.fetch(new Request('https://proxy.example/v1/sync/documents/main', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.json.sessionToken}` },
    body: JSON.stringify({ baseRevision: 1, ...enc1 })
  }), env);
  assert.equal(staleAndroidPut.status, 409);
  const conflictJson = await staleAndroidPut.json();
  assert.equal(conflictJson.code, 'REVISION_CONFLICT');
  assert.equal(conflictJson.serverRevision, 2);

  // 5. Change password (re-wraps SAME masterDek) and verify existing revision-2 ciphertext STILL decrypts!
  const newAuthSalt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const newEncSalt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const newDerived = await deriveAuthAndKek('NewStrongPass!999', newAuthSalt, newEncSalt, 60000);
  const rewrapped = await rewrapDek(newDerived.kek, iosDek);

  const chPwdRes = await worker.fetch(new Request('https://proxy.example/v1/auth/password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${iosToken}` },
    body: JSON.stringify({
      currentAuthProof: iosDerived.authProof,
      authSalt: newAuthSalt,
      authProof: newDerived.authProof,
      encryptionSalt: newEncSalt,
      kdfIterations: 60000,
      wrappedDek: rewrapped.wrappedDek,
      wrappedDekNonce: rewrapped.wrappedDekNonce,
      revokeOtherDevices: true
    })
  }), env);
  assert.equal(chPwdRes.status, 200);

  // Android session was revoked by revokeOtherDevices: true
  const androidAfterRevoke = await worker.fetch(new Request('https://proxy.example/v1/auth/me', {
    headers: { Authorization: `Bearer ${reg.json.sessionToken}` }
  }), env);
  assert.equal(androidAfterRevoke.status, 401);

  // Change username cleanly
  const chUserRes = await worker.fetch(new Request('https://proxy.example/v1/auth/username', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${iosToken}` },
    body: JSON.stringify({
      currentAuthProof: newDerived.authProof,
      newUsername: 'AliReza_Pro'
    })
  }), env);
  assert.equal(chUserRes.status, 200);
  assert.equal((await chUserRes.json()).account.username, 'AliReza_Pro');

  // Re-login with new username + new password decrypts existing cloud data!
  const p2 = await (await worker.fetch(new Request('https://proxy.example/v1/auth/params', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'AliReza_Pro' })
  }), env)).json();
  const reDerived = await deriveAuthAndKek('NewStrongPass!999', p2.authSalt, p2.encryptionSalt, p2.kdfIterations);
  const reLogin = await (await worker.fetch(new Request('https://proxy.example/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'AliReza_Pro',
      authProof: reDerived.authProof,
      deviceId: 'dev_android_a1',
      deviceName: 'Android Re-auth',
      platform: 'android'
    })
  }), env)).json();
  const recoveredDek = await unwrapDek(reDerived.kek, reLogin.account.wrappedDek, reLogin.account.wrappedDekNonce);
  const fetchAgain = await (await worker.fetch(new Request('https://proxy.example/v1/sync/documents/main', {
    headers: { Authorization: `Bearer ${reLogin.sessionToken}` }
  }), env)).json();
  const decryptedAfterPwdChange = await decryptSyncDoc(recoveredDek, accountId, 'main', fetchAgain.revision, fetchAgain.ciphertext, fetchAgain.nonce);
  assert.equal(decryptedAfterPwdChange.extra, 'from_ios');
});

test('non-destructive migration works on pre-existing production D1 schema without losing rows', async () => {
  resetRateLimitsForTests();
  // Simulate pre-existing D1 schema where sync_documents has account_id as single PK and accounts lacks role/wrapped_dek
  const legacyD1 = createMockD1(`
    CREATE TABLE accounts (
      account_id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      auth_salt TEXT NOT NULL,
      auth_verifier TEXT NOT NULL,
      encryption_salt TEXT NOT NULL,
      kdf_iterations INTEGER NOT NULL DEFAULT 100000
    );
    CREATE TABLE devices (
      device_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL
    );
    CREATE TABLE device_pair_codes (
      code_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL
    );
    CREATE TABLE sync_documents (
      account_id TEXT PRIMARY KEY,
      ciphertext TEXT NOT NULL,
      nonce TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE sync_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      revision INTEGER NOT NULL
    );
    INSERT INTO accounts (account_id, username, auth_salt, auth_verifier, encryption_salt, kdf_iterations)
      VALUES ('acc_legacy_1', 'parsa_pag', 'legacySalt12345678', 'legacyVerifier', 'legacyEncSalt123456', 100000);
    INSERT INTO sync_documents (account_id, ciphertext, nonce, revision)
      VALUES ('acc_legacy_1', 'legacy_cipher_payload_blob', 'legacy_nonce_12', 4);
  `);

  const env = { DB: legacyD1, GITHUB_SYNC_TOKEN: 't' };
  const healthRes = await worker.fetch(new Request('https://proxy.example/health'), env);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.accountsConfigured, true);

  // Verify existing legacy rows are untouched AND parsa_pag role was promoted to 'admin'
  const legacyAcc = await legacyD1.prepare('SELECT * FROM accounts WHERE account_id = ?').bind('acc_legacy_1').first();
  assert.equal(legacyAcc.role, 'admin');
  assert.equal(legacyAcc.username_lower, 'parsa_pag');

  const legacyDoc = await legacyD1.prepare('SELECT * FROM sync_documents WHERE account_id = ?').bind('acc_legacy_1').first();
  assert.equal(legacyDoc.ciphertext, 'legacy_cipher_payload_blob');
  assert.equal(legacyDoc.revision, 4);

  // Register a new user and verify backup_pre_merge works cleanly alongside single-PK sync_documents
  const reg = await registerTestAccount(env, 'sara_study', 'SaraPass!2026', 'dev_sara_1', 'ios');
  assert.equal(reg.res.status, 201);
  const encMain = await encryptSyncDoc(reg.dekRaw, reg.json.account.accountId, 'main', 1, { exams: [1] });
  const putMain = await worker.fetch(new Request('https://proxy.example/v1/sync/documents/main', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.json.sessionToken}` },
    body: JSON.stringify({ baseRevision: 0, ...encMain })
  }), env);
  assert.equal(putMain.status, 200);

  const encBak = await encryptSyncDoc(reg.dekRaw, reg.json.account.accountId, 'backup_pre_merge', 1, { backup: true });
  const putBak = await worker.fetch(new Request('https://proxy.example/v1/sync/documents/backup_pre_merge', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.json.sessionToken}` },
    body: JSON.stringify({ baseRevision: 1, ...encBak })
  }), env);
  assert.equal(putBak.status, 200);
});

test('enforces parsa_pag primary admin authorization, account recovery, device revoke, and blocks deleting parsa_pag', async () => {
  resetRateLimitsForTests();
  const d1 = createMockD1();
  const env = {
    DB: d1,
    AUTH_SERVER_PEPPER: 'pepper-admin-test',
    ADMIN_BOOTSTRAP_SECRET: 'bootstrap_one_time_token_9911'
  };

  // Normal user cannot register reserved 'parsa_pag'
  const hijackAttempt = await registerTestAccount(env, 'parsa_pag', 'BadPass!123', 'dev_x', 'web');
  assert.equal(hijackAttempt.res.status, 403);
  assert.equal(hijackAttempt.json.code, 'RESERVED_USERNAME');

  // Register normal student user
  const student = await registerTestAccount(env, 'student_one', 'StudPass!123', 'dev_stud_1', 'android');
  assert.equal(student.res.status, 201);

  // Student CANNOT access admin endpoints
  const studentAdminTry = await worker.fetch(new Request('https://proxy.example/v1/admin/accounts', {
    headers: { Authorization: `Bearer ${student.json.sessionToken}` }
  }), env);
  assert.equal(studentAdminTry.status, 403);
  assert.equal((await studentAdminTry.json()).code, 'ADMIN_REQUIRED');

  // Wrong bootstrap secret is rejected
  const authSalt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const encryptionSalt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const { authProof, kek } = await deriveAuthAndKek('AdminInitial!2026', authSalt, encryptionSalt, 60000);
  const { wrappedDek, wrappedDekNonce } = await createWrappedDek(kek);

  const badBoot = await worker.fetch(new Request('https://proxy.example/v1/admin/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bootstrapSecret: 'wrong_secret',
      authSalt,
      authProof,
      encryptionSalt,
      kdfIterations: 60000,
      wrappedDek,
      wrappedDekNonce,
      deviceId: 'dev_admin_mac',
      platform: 'web'
    })
  }), env);
  assert.equal(badBoot.status, 403);

  // Valid bootstrap initializes primary admin parsa_pag
  const okBoot = await worker.fetch(new Request('https://proxy.example/v1/admin/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bootstrapSecret: 'bootstrap_one_time_token_9911',
      authSalt,
      authProof,
      encryptionSalt,
      kdfIterations: 60000,
      wrappedDek,
      wrappedDekNonce,
      deviceId: 'dev_admin_mac',
      deviceName: 'Admin Console',
      platform: 'web'
    })
  }), env);
  assert.equal(okBoot.status, 200);
  const adminJson = await okBoot.json();
  assert.equal(adminJson.account.username, 'parsa_pag');
  assert.equal(adminJson.account.role, 'admin');
  assert.equal(adminJson.account.mustChangePassword, true);
  const adminToken = adminJson.sessionToken;

  // Admin lists & searches accounts
  const listRes = await worker.fetch(new Request('https://proxy.example/v1/admin/accounts?q=student', {
    headers: { Authorization: `Bearer ${adminToken}` }
  }), env);
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.accounts.length, 1);
  assert.equal(listJson.accounts[0].username, 'student_one');

  // Cannot delete primary admin parsa_pag
  const delSelf = await worker.fetch(new Request(`https://proxy.example/v1/admin/accounts/${adminJson.account.accountId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` }
  }), env);
  assert.equal(delSelf.status, 400);
  assert.equal((await delSelf.json()).code, 'CANNOT_DELETE_PRIMARY_ADMIN');

  // Admin issues recovery reset token for student_one (without seeing any password)
  const resetRes = await worker.fetch(new Request(`https://proxy.example/v1/admin/accounts/${student.json.account.accountId}/reset-token`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` }
  }), env);
  const resetJson = await resetRes.json();
  assert.equal(resetRes.status, 200);
  assert.ok(resetJson.recoveryCode);

  // Student confirms recovery & sets new password
  const sAuthSalt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const sEncSalt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const sNew = await deriveAuthAndKek('Recovered!2026', sAuthSalt, sEncSalt, 60000);
  const sWrap = await createWrappedDek(sNew.kek);
  const confirmRec = await worker.fetch(new Request('https://proxy.example/v1/auth/recovery/confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'student_one',
      recoveryCode: resetJson.recoveryCode,
      authSalt: sAuthSalt,
      authProof: sNew.authProof,
      encryptionSalt: sEncSalt,
      kdfIterations: 60000,
      wrappedDek: sWrap.wrappedDek,
      wrappedDekNonce: sWrap.wrappedDekNonce,
      deviceId: 'dev_stud_2',
      platform: 'ios'
    })
  }), env);
  assert.equal(confirmRec.status, 200);
  assert.equal((await confirmRec.json()).ok, true);

  // Admin revokes student devices
  const revRes = await worker.fetch(new Request(`https://proxy.example/v1/admin/accounts/${student.json.account.accountId}/revoke-devices`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` }
  }), env);
  assert.equal(revRes.status, 200);

  // Admin deletes student account
  const delRes = await worker.fetch(new Request(`https://proxy.example/v1/admin/accounts/${student.json.account.accountId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` }
  }), env);
  assert.equal(delRes.status, 200);
});

test('enforces strict privacy isolation, device pairing code one-time redemption, and authenticated leaderboard publishing', async () => {
  resetRateLimitsForTests();
  const d1 = createMockD1();
  const mock = createMockGitHubFetch();
  const env = { DB: d1, GITHUB_SYNC_TOKEN: 'test-server-secret', __FETCH__: mock.fetch };

  const alice = await registerTestAccount(env, 'alice_user', 'AlicePass!2026', 'dev_alice_1', 'android');
  const bob = await registerTestAccount(env, 'bob_user', 'BobPass!2026', 'dev_bob_1', 'ios');

  // Alice writes encrypted sync doc
  const encA = await encryptSyncDoc(alice.dekRaw, alice.json.account.accountId, 'main', 1, { secret: 'alice-only' });
  await worker.fetch(new Request('https://proxy.example/v1/sync/documents/main', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.json.sessionToken}` },
    body: JSON.stringify({ baseRevision: 0, ...encA })
  }), env);

  // Bob's sync endpoint NEVER returns Alice's doc
  const bobSync = await (await worker.fetch(new Request('https://proxy.example/v1/sync/documents/main', {
    headers: { Authorization: `Bearer ${bob.json.sessionToken}` }
  }), env)).json();
  assert.equal(bobSync.exists, false);

  // Device pairing code: one-time create & redeem
  const pairCreate = await worker.fetch(new Request('https://proxy.example/v1/devices/pair/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.json.sessionToken}` },
    body: JSON.stringify({
      pairCode: 'PAIR-AB12-CD34',
      encryptedDekBundle: 'sealed_bundle_b64_payload_xyz',
      bundleNonce: 'bundle_nonce_123456'
    })
  }), env);
  assert.equal(pairCreate.status, 201);

  const pairRedeem1 = await worker.fetch(new Request('https://proxy.example/v1/devices/pair/redeem', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.json.sessionToken}` },
    body: JSON.stringify({ pairCode: 'PAIR-AB12-CD34' })
  }), env);
  assert.equal(pairRedeem1.status, 200);

  // Second redeem fails
  const pairRedeem2 = await worker.fetch(new Request('https://proxy.example/v1/devices/pair/redeem', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.json.sessionToken}` },
    body: JSON.stringify({ pairCode: 'PAIR-AB12-CD34' })
  }), env);
  assert.equal(pairRedeem2.status, 404);

  // Unauthenticated leaderboard publishing MUST fail with 401 when D1 accounts are enabled
  const unauthPut = await worker.fetch(new Request('https://proxy.example/v1/users/u_alice_pub', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-User-Key': 'device_secret_key_alpha_123456', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({ displayName: 'آلیس', stats: { totalStudySec: 3600 } })
  }), env);
  assert.equal(unauthPut.status, 401);
  assert.equal((await unauthPut.json()).code, 'ACCOUNT_AUTH_REQUIRED');

  // Authenticated Alice publishes leaderboard profile cleanly
  const authPut = await worker.fetch(new Request('https://proxy.example/v1/users/u_alice_pub', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${alice.json.sessionToken}`,
      'X-User-Key': 'device_secret_key_alpha_123456',
      'CF-Connecting-IP': '1.2.3.4'
    },
    body: JSON.stringify({ displayName: 'آلیس', bio: 'private bio stripped', stats: { totalStudySec: 7200, weekStudySec: 3600, todayStudySec: 1800 } })
  }), env);
  assert.equal(authPut.status, 200);
  const savedJson = JSON.parse(Buffer.from(mock.store.get('u_alice_pub').content, 'base64').toString('utf8'));
  assert.equal(savedJson.bio, undefined);

  // Bob cannot overwrite Alice's bound public leaderboard userId
  const bobHijack = await worker.fetch(new Request('https://proxy.example/v1/users/u_alice_pub', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bob.json.sessionToken}`,
      'X-User-Key': 'device_secret_key_alpha_123456',
      'CF-Connecting-IP': '5.6.7.8'
    },
    body: JSON.stringify({ displayName: 'باب', stats: { totalStudySec: 999999 } })
  }), env);
  assert.equal(bobHijack.status, 403);
});

test('retries safely on GitHub 409 SHA conflict and enforces rate limiting on authenticated PUT', async () => {
  resetRateLimitsForTests();
  const d1 = createMockD1();
  const mock = createMockGitHubFetch({ conflictOnce: true });
  const env = { DB: d1, GITHUB_SYNC_TOKEN: 'test-server-secret', __FETCH__: mock.fetch };
  const sara = await registerTestAccount(env, 'sara_conflict', 'SaraPass!2026', 'dev_sara_c', 'android');

  const res = await worker.fetch(new Request('https://proxy.example/v1/users/u_conflict_user', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sara.json.sessionToken}`,
      'X-User-Key': 'key_conflict_test_12345678',
      'CF-Connecting-IP': '9.9.9.9'
    },
    body: JSON.stringify({ displayName: 'سارا', stats: { totalStudySec: 3600 } })
  }), env);
  assert.equal(res.status, 200);

  let got429 = false;
  for (let i = 0; i < 10; i++) {
    const r = await worker.fetch(new Request('https://proxy.example/v1/users/u_conflict_user', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sara.json.sessionToken}`,
        'X-User-Key': 'key_conflict_test_12345678',
        'CF-Connecting-IP': '9.9.9.9'
      },
      body: JSON.stringify({ displayName: 'سارا', stats: { totalStudySec: 3600 + i } })
    }), env);
    if (r.status === 429) {
      got429 = true;
      break;
    }
  }
  assert.equal(got429, true);
});

test('preserves upstream GitHub HTTP status & sanitized error messages without leaking secrets', async () => {
  const secretToken = 'github_pat_SUPER_SECRET_SHOULD_NEVER_LEAK';
  const deviceKey = 'device_key_secret_should_never_leak';

  const scenarios = [
    {
      name: 'GET 401 authentication failure',
      handler: async () => new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 }),
      expectedHttp: 502,
      expectedCode: 'UPSTREAM_UNAUTHORIZED',
      expectedUpstream: 401,
      expectedMsg: 'Bad credentials'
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
      expectedMsg: 'Resource not accessible by personal access token'
    },
    {
      name: 'GET/PUT 404 failure',
      handler: async () => new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 }),
      expectedHttp: 502,
      expectedCode: 'UPSTREAM_NOT_FOUND',
      expectedUpstream: 404,
      expectedMsg: 'Not Found'
    }
  ];

  for (let i = 0; i < scenarios.length; i++) {
    resetRateLimitsForTests();
    const d1 = createMockD1();
    const sc = scenarios[i];
    const env = { DB: d1, GITHUB_SYNC_TOKEN: secretToken, __FETCH__: sc.handler };
    const u = await registerTestAccount(env, `err_user_${i}`, 'ErrPass!2026', `dev_err_${i}`, 'android');

    const res = await worker.fetch(new Request(`https://proxy.example/v1/users/u_err_case_${i}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${u.json.sessionToken}`,
        'X-User-Key': deviceKey,
        'CF-Connecting-IP': `10.0.0.${i + 10}`
      },
      body: JSON.stringify({ displayName: 'تست خطا', bio: 'PRIVATE_BIO_MUST_NOT_APPEAR', stats: { totalStudySec: 1200 } })
    }), env);

    const rawText = await res.text();
    assert.equal(res.status, sc.expectedHttp, sc.name);
    assert.equal(rawText.includes(secretToken), false);
    assert.equal(rawText.includes(deviceKey), false);
    assert.equal(rawText.includes('PRIVATE_BIO_MUST_NOT_APPEAR'), false);
    const body = JSON.parse(rawText);
    assert.equal(body.code, sc.expectedCode);
    assert.equal(body.upstreamStatus, sc.expectedUpstream);
    assert.ok(body.upstreamMessage.includes(sc.expectedMsg));
  }
});

test('prevents stealing another account publicUserId at register, blocks wrong password & revoked device, and handles GET /v1/users for 0, 1, and multiple users', async () => {
  resetRateLimitsForTests();
  const d1 = createMockD1();
  const mock = createMockGitHubFetch();
  let leaderboardUsers = [];
  const fullFetch = async (url, init = {}) => {
    const s = String(url);
    if (s.includes('/community_users/_index.json') && s.includes('raw.githubusercontent.com')) {
      return new Response(JSON.stringify({ updatedAt: Date.now(), users: leaderboardUsers }), { status: 200 });
    }
    return mock.fetch(url, init);
  };
  const env = { DB: d1, GITHUB_SYNC_TOKEN: 'test-gh', ADMIN_BOOTSTRAP_SECRET: 'adm_secret_1234', __FETCH__: fullFetch };

  // Leaderboard GET /v1/users works without login with 0, 1, and multiple users (stripping bio & ownerHash)
  let lb0 = await (await worker.fetch(new Request('https://proxy.example/v1/users'), env)).json();
  assert.equal(lb0.ok, true);
  assert.deepEqual(lb0.users, []);

  leaderboardUsers = [{ userId: 'u_first', displayName: 'کاربر اول', ownerHash: 'secret', bio: 'private' }];
  let lb1 = await (await worker.fetch(new Request('https://proxy.example/v1/users'), env)).json();
  assert.equal(lb1.users.length, 1);
  assert.equal(lb1.users[0].ownerHash, undefined);
  assert.equal(lb1.users[0].bio, undefined);

  leaderboardUsers.push({ userId: 'u_second', displayName: 'کاربر دوم' });
  let lb2 = await (await worker.fetch(new Request('https://proxy.example/v1/users'), env)).json();
  assert.equal(lb2.users.length, 2);

  // Register first owner with publicUserId 'u_claimed_1'
  const aAuthSalt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const aEncSalt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const aDerived = await deriveAuthAndKek('OwnerPass!2026', aAuthSalt, aEncSalt, 60000);
  const aWrap = await createWrappedDek(aDerived.kek);
  const ownerRes = await worker.fetch(new Request('https://proxy.example/v1/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '2.2.2.2' },
    body: JSON.stringify({
      username: 'owner_one',
      authSalt: aAuthSalt,
      authProof: aDerived.authProof,
      encryptionSalt: aEncSalt,
      kdfIterations: 60000,
      wrappedDek: aWrap.wrappedDek,
      wrappedDekNonce: aWrap.wrappedDekNonce,
      publicUserId: 'u_claimed_1',
      deviceId: 'dev_owner_1',
      platform: 'android'
    })
  }), env);
  assert.equal(ownerRes.status, 201);
  const ownerJson = await ownerRes.json();
  assert.equal(ownerJson.account.publicUserId, 'u_claimed_1');

  // Second registration trying to pass same publicUserId 'u_claimed_1' does NOT hijack ownership
  const bAuthSalt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const bEncSalt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const bDerived = await deriveAuthAndKek('ThiefPass!2026', bAuthSalt, bEncSalt, 60000);
  const bWrap = await createWrappedDek(bDerived.kek);
  const attackerRes = await worker.fetch(new Request('https://proxy.example/v1/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '3.3.3.3' },
    body: JSON.stringify({
      username: 'attacker_two',
      authSalt: bAuthSalt,
      authProof: bDerived.authProof,
      encryptionSalt: bEncSalt,
      kdfIterations: 60000,
      wrappedDek: bWrap.wrappedDek,
      wrappedDekNonce: bWrap.wrappedDekNonce,
      publicUserId: 'u_claimed_1',
      deviceId: 'dev_attacker_1',
      platform: 'ios'
    })
  }), env);
  assert.equal(attackerRes.status, 201);
  const attackerJson = await attackerRes.json();
  assert.equal(attackerJson.account.publicUserId, '');

  const hijackPut = await worker.fetch(new Request('https://proxy.example/v1/users/u_claimed_1', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${attackerJson.sessionToken}`,
      'CF-Connecting-IP': '3.3.3.3'
    },
    body: JSON.stringify({ displayName: 'هکر', stats: { totalStudySec: 999 } })
  }), env);
  assert.equal(hijackPut.status, 403);
  assert.equal((await hijackPut.json()).code, 'OWNERSHIP_MISMATCH');

  // Wrong password login fails with 401
  const badDerived = await deriveAuthAndKek('WrongPassword!1', aAuthSalt, aEncSalt, 60000);
  const badLogin = await worker.fetch(new Request('https://proxy.example/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '2.2.2.2' },
    body: JSON.stringify({
      username: 'owner_one',
      authProof: badDerived.authProof,
      deviceId: 'dev_owner_2',
      platform: 'ios'
    })
  }), env);
  assert.equal(badLogin.status, 401);

  // Admin parsa_pag cannot rename username away from parsa_pag
  const admSalt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const admEnc = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const admDerived = await deriveAuthAndKek('AdminSecret!2026', admSalt, admEnc, 60000);
  const admWrap = await createWrappedDek(admDerived.kek);
  const admBoot = await (await worker.fetch(new Request('https://proxy.example/v1/admin/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bootstrapSecret: 'adm_secret_1234',
      authSalt: admSalt,
      authProof: admDerived.authProof,
      encryptionSalt: admEnc,
      kdfIterations: 60000,
      wrappedDek: admWrap.wrappedDek,
      wrappedDekNonce: admWrap.wrappedDekNonce,
      deviceId: 'dev_adm',
      platform: 'web'
    })
  }), env)).json();

  const renameAdminRes = await worker.fetch(new Request('https://proxy.example/v1/auth/username', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admBoot.sessionToken}` },
    body: JSON.stringify({ currentAuthProof: admDerived.authProof, newUsername: 'someone_else' })
  }), env);
  assert.equal(renameAdminRes.status, 403);
  assert.equal((await renameAdminRes.json()).code, 'ADMIN_USERNAME_LOCKED');
});

test('migrates pre-existing anonymous Android profile cleanly on parsa_pag admin bootstrap without losing leaderboard identity', async () => {
  resetRateLimitsForTests();
  const d1 = createMockD1();
  const mock = createMockGitHubFetch();

  // Seed existing anonymous Android leaderboard profile (matching u_mxbqsxau_f82hr8 ownership hash)
  const legacyDeviceKey = 'android_legacy_secret_device_key_9988';
  const digestBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`u_mxbqsxau_f82hr8:${legacyDeviceKey}`));
  const legacyOwnerHash = Array.from(new Uint8Array(digestBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
  mock.store.set('u_mxbqsxau_f82hr8', {
    sha: 'sha_existing_legacy_1',
    content: Buffer.from(JSON.stringify({
      schemaVersion: 2,
      userId: 'u_mxbqsxau_f82hr8',
      ownerHash: legacyOwnerHash,
      displayName: 'parsa_pag',
      stats: { totalStudySec: 10419 }
    }), 'utf8').toString('base64')
  });

  const env = { DB: d1, GITHUB_SYNC_TOKEN: 'test-gh', ADMIN_BOOTSTRAP_SECRET: 'boot_secret_parsa_99', __FETCH__: mock.fetch };

  // Bootstrap parsa_pag from Android with existing anonymous profile userId
  const admSalt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const admEnc = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const admDerived = await deriveAuthAndKek('ParsaAdmin!2026', admSalt, admEnc, 60000);
  const admWrap = await createWrappedDek(admDerived.kek);
  const bootRes = await worker.fetch(new Request('https://proxy.example/v1/admin/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bootstrapSecret: 'boot_secret_parsa_99',
      authSalt: admSalt,
      authProof: admDerived.authProof,
      encryptionSalt: admEnc,
      kdfIterations: 60000,
      wrappedDek: admWrap.wrappedDek,
      wrappedDekNonce: admWrap.wrappedDekNonce,
      publicUserId: 'u_mxbqsxau_f82hr8',
      deviceId: 'dev_parsa_android',
      platform: 'android'
    })
  }), env);
  assert.equal(bootRes.status, 200);
  const bootJson = await bootRes.json();
  assert.equal(bootJson.account.username, 'parsa_pag');
  assert.equal(bootJson.account.publicUserId, 'u_mxbqsxau_f82hr8');

  // Migrated Android device updates leaderboard profile seamlessly via legacyKeyHash and upgrades ownerHash to accountId
  const migPut = await worker.fetch(new Request('https://proxy.example/v1/users/u_mxbqsxau_f82hr8', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bootJson.sessionToken}`,
      'X-User-Key': legacyDeviceKey,
      'CF-Connecting-IP': '4.4.4.4'
    },
    body: JSON.stringify({ displayName: 'parsa_pag', stats: { totalStudySec: 12000 } })
  }), env);
  assert.equal(migPut.status, 200);

  // Another user registering with u_mxbqsxau_f82hr8 cannot steal parsa_pag's bound profile
  const stranger = await registerTestAccount(env, 'stranger_user', 'StrangerPass!2026', 'dev_stranger', 'ios');
  const stealRes = await worker.fetch(new Request('https://proxy.example/v1/users/u_mxbqsxau_f82hr8', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${stranger.json.sessionToken}`,
      'CF-Connecting-IP': '5.5.5.5'
    },
    body: JSON.stringify({ displayName: 'stolen', stats: { totalStudySec: 999 } })
  }), env);
  assert.equal(stealRes.status, 403);
});

test('enforces user profile privacy across D1 auth, PUT /v1/users/:id, GET /v1/users, GET /v1/leaderboard, and GET /v1/users/:id', async () => {
  resetRateLimitsForTests();
  const d1 = createMockD1();
  const mock = createMockGitHubFetch();
  const fullFetch = async (url, init = {}) => {
    const s = String(url);
    if (s.includes('/community_users/_index.json') && s.includes('raw.githubusercontent.com')) {
      const users = [...mock.store.values()].map(v => JSON.parse(Buffer.from(v.content, 'base64').toString('utf8')));
      return new Response(JSON.stringify({ version: 2, updatedAt: Date.now(), users }), { status: 200 });
    }
    if (s.includes('/community_users/') && s.includes('raw.githubusercontent.com')) {
      const m = s.match(/\/community_users\/(u_[A-Za-z0-9_-]+)\.json/);
      if (m && mock.store.has(m[1])) {
        const rawJson = Buffer.from(mock.store.get(m[1]).content, 'base64').toString('utf8');
        return new Response(rawJson, { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    }
    return mock.fetch(url, init);
  };

  const env = { DB: d1, AUTH_SERVER_PEPPER: 'priv-pepper', GITHUB_SYNC_TOKEN: 'test-gh-priv', __FETCH__: fullFetch };

  // Unauthenticated POST /v1/auth/privacy rejected
  const unauthPriv = await worker.fetch(new Request('https://proxy.example/v1/auth/privacy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ isPrivate: true })
  }), env);
  assert.equal(unauthPriv.status, 401);

  const sara = await registerTestAccount(env, 'sara_priv', 'SaraPriv!2026', 'dev_sara_p', 'android');
  const ali = await registerTestAccount(env, 'ali_pub', 'AliPub!2026', 'dev_ali_p', 'ios');

  // Ali publishes public profile with lower study sec (1800)
  const aliPut = await worker.fetch(new Request('https://proxy.example/v1/users/u_ali_pub', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ali.json.sessionToken}`,
      'CF-Connecting-IP': '10.1.1.1'
    },
    body: JSON.stringify({
      isPrivate: false,
      displayName: 'علی عمومی',
      goal: 'پزشکی',
      avatar: '🚀',
      studyingNow: true,
      studyingTitle: 'فیزیک',
      stats: { totalStudySec: 1800, weekStudySec: 1800, todayStudySec: 1800 },
      schedule: {
        todayDate: '2026-12-09',
        todayTasks: [
          { title: 'فیزیک عادی', spent: 1800, excludeFromStats: false, excludeFromStudyTime: false },
          { title: 'کار مخفی از آمار', spent: 3600, excludeFromStats: true, excludeFromStudyTime: true },
          { title: 'کار فقط بدون ساعت', spent: 2400, excludeFromStats: false, excludeFromStudyTime: true }
        ]
      }
    })
  }), env);
  assert.equal(aliPut.status, 200);

  // Verify sanitizeProfilePayload excluded excludeFromStats and zeroed spent for excludeFromStudyTime
  const aliStored = JSON.parse(Buffer.from(mock.store.get('u_ali_pub').content, 'base64').toString('utf8'));
  assert.equal(aliStored.schedule.todayTasks.length, 2);
  assert.equal(aliStored.schedule.todayTasks.some(t => t.title === 'کار مخفی از آمار'), false);
  const noTimeTask = aliStored.schedule.todayTasks.find(t => t.title === 'کار فقط بدون ساعت');
  assert.ok(noTimeTask);
  assert.equal(noTimeTask.spent, 0);
  assert.equal(noTimeTask.excludeFromStudyTime, true);

  // Sara toggles D1 privacy on via POST /v1/auth/privacy & confirms persisted in /v1/auth/me
  const privOn = await worker.fetch(new Request('https://proxy.example/v1/auth/privacy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sara.json.sessionToken}` },
    body: JSON.stringify({ isPrivate: true })
  }), env);
  assert.equal(privOn.status, 200);
  const privOnJson = await privOn.json();
  assert.equal(privOnJson.isPrivate, true);
  assert.equal(privOnJson.account.isPrivate, true);

  const meRes = await (await worker.fetch(new Request('https://proxy.example/v1/auth/me', {
    headers: { Authorization: `Bearer ${sara.json.sessionToken}` }
  }), env)).json();
  assert.equal(meRes.account.isPrivate, true);

  // Sara publishes with isPrivate: true even if stats are passed -> PUT redacts everything
  const saraPutPriv = await worker.fetch(new Request('https://proxy.example/v1/users/u_sara_priv', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sara.json.sessionToken}`,
      'CF-Connecting-IP': '10.1.1.2'
    },
    body: JSON.stringify({
      isPrivate: true,
      displayName: 'سارا خصوصی',
      goal: 'باید پنهان شود',
      avatar: '🔒',
      studyingNow: true,
      studyingTitle: 'شیمی',
      stats: { totalStudySec: 99999, weekStudySec: 50000, todayStudySec: 20000 },
      studyStyle: { subjects: [{ name: 'شیمی', sec: 99999 }] },
      schedule: { todayDate: '2026-12-09', todayTasks: [{ title: 'تست', spent: 3600 }] },
      recentExams: [{ title: 'آزمون', percent: 95 }]
    })
  }), env);
  assert.equal(saraPutPriv.status, 200);
  assert.equal((await saraPutPriv.json()).isPrivate, true);

  const saraStored = JSON.parse(Buffer.from(mock.store.get('u_sara_priv').content, 'base64').toString('utf8'));
  assert.equal(saraStored.isPrivate, true);
  assert.equal(saraStored.displayName, 'سارا خصوصی');
  assert.equal(saraStored.stats, undefined);
  assert.equal(saraStored.studyStyle, undefined);
  assert.equal(saraStored.schedule, undefined);
  assert.equal(saraStored.recentExams, undefined);
  assert.equal(saraStored.goal, undefined);
  assert.equal(saraStored.studyingNow, undefined);

  // GET /v1/users, /v1/leaderboard, and /v1/users/:id sort private user AFTER public user & redact stats
  for (const endpoint of ['/v1/users', '/v1/leaderboard']) {
    const lb = await (await worker.fetch(new Request(`https://proxy.example${endpoint}`), env)).json();
    assert.equal(lb.users.length, 2);
    assert.equal(lb.users[0].userId, 'u_ali_pub');
    assert.equal(lb.users[1].userId, 'u_sara_priv');
    assert.equal(lb.users[1].isPrivate, true);
    assert.equal(lb.users[1].stats, undefined);
  }

  // Even if D1 marks u_ali_pub private before GitHub snapshot catches up, GET routes enforce D1 privacy immediately!
  await worker.fetch(new Request('https://proxy.example/v1/auth/privacy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ali.json.sessionToken}` },
    body: JSON.stringify({ isPrivate: true })
  }), env);

  const aliDetailPriv = await (await worker.fetch(new Request('https://proxy.example/v1/users/u_ali_pub'), env)).json();
  assert.equal(aliDetailPriv.user.isPrivate, true);
  assert.equal(aliDetailPriv.user.stats, undefined);
  assert.equal(aliDetailPriv.user.schedule, undefined);

  const lbBothPriv = await (await worker.fetch(new Request('https://proxy.example/v1/users'), env)).json();
  assert.equal(lbBothPriv.users.every(u => u.isPrivate === true && u.stats === undefined), true);

  // Toggling Sara back to public restores full stats publishing
  const saraPutPub = await worker.fetch(new Request('https://proxy.example/v1/users/u_sara_priv', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sara.json.sessionToken}`,
      'CF-Connecting-IP': '10.1.1.3'
    },
    body: JSON.stringify({
      isPrivate: false,
      displayName: 'سارا خصوصی',
      stats: { totalStudySec: 7200, weekStudySec: 3600, todayStudySec: 1800 }
    })
  }), env);
  assert.equal(saraPutPub.status, 200);
  const saraAfterPub = await (await worker.fetch(new Request('https://proxy.example/v1/users/u_sara_priv'), env)).json();
  assert.equal(saraAfterPub.user.isPrivate, false);
  assert.equal(saraAfterPub.user.stats.totalStudySec, 7200);
});



