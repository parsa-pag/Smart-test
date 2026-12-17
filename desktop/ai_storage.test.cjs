'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createDesktopAiStore, ALLOWED_IPC_CHANNELS } = require('./ai_local_store.cjs');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pag-ai-desktop-'));
}

function makeFakeSafeStorage(available) {
  const key = crypto.randomBytes(32);
  return {
    isEncryptionAvailable: () => Boolean(available),
    encryptString: (str) => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, ct]);
    },
    decryptString: (buf) => {
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const ct = buf.subarray(28);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    }
  };
}

test('Desktop AI store isolates data in userData/smart_ai and handles full lifecycle', () => {
  const dir = makeTempDir();
  try {
    const store = createDesktopAiStore({ userDataDir: dir, safeStorage: makeFakeSafeStorage(true) });
    assert.ok(store.storePath.startsWith(path.join(dir, 'smart_ai')));

    const c = store.handle('ai:conv:create', { id: 'dc_1', title: 'برنامه دسکتاپ' });
    assert.equal(c.ok, true);
    assert.equal(store.handle('ai:msg:append', { id: 'dm_1', conversationId: 'dc_1', role: 'user', content: 'سلام' }).ok, true);
    assert.equal(store.handle('ai:msg:append', { id: 'dm_sec', conversationId: 'dc_1', role: 'user', content: 'sk-1234567890abcdefghijklmnop' }).code, 'SECRET_REJECTED');

    assert.equal(store.handle('ai:mem:upsert', { id: 'dmem_1', category: 'study_goal', content: 'هدف', consentGranted: false }).code, 'CONSENT_REQUIRED');
    assert.equal(store.handle('ai:mem:upsert', { id: 'dmem_1', category: 'study_goal', content: 'هدف', consentGranted: true }).ok, true);

    assert.equal(store.handle('ai:examDetail:put', { examId: 'ex_desk_1', detail: { schemaVersion: 1, count: 1 } }).ok, true);
    assert.equal(store.handle('ai:examDetail:has', { examId: 'ex_desk_1' }).has, true);

    assert.equal(store.handle('ai:conv:delete', { id: 'dc_1' }).ok, true);
    assert.equal(store.handle('ai:conv:list', { includeDeleted: false }).conversations.length, 0);
    assert.equal(store.handle('ai:conv:restore', { id: 'dc_1' }).ok, true);
    assert.equal(store.handle('ai:conv:purge', { id: 'dc_1' }).ok, true);
    assert.equal(store.handle('ai:msg:list', { conversationId: 'dc_1' }).messages.length, 0);

    // Wipe AI data preserves exam_details
    assert.equal(store.handle('ai:storage:wipe', {}).ok, true);
    assert.equal(store.handle('ai:mem:list', {}).memories.length, 0);
    assert.equal(store.handle('ai:examDetail:has', { examId: 'ex_desk_1' }).has, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Desktop safeStorage encrypts API keys, fails closed if unavailable, and never exposes raw getter IPC', () => {
  const dir = makeTempDir();
  try {
    const rawKey = 'sk-desktop-secret-9876543210-WXYZ';

    // When OS encryption unavailable: MUST fail closed without writing plaintext
    const unencrypted = createDesktopAiStore({ userDataDir: dir, safeStorage: makeFakeSafeStorage(false) });
    const denied = unencrypted.handle('ai:key:set', { providerId: 'openai', rawKey });
    assert.equal(denied.ok, false);
    assert.equal(denied.code, 'ENCRYPTION_UNAVAILABLE');
    assert.equal(fs.existsSync(unencrypted.keysPath), false);

    // When OS encryption available: encrypts to disk, never leaks plaintext
    const encrypted = createDesktopAiStore({ userDataDir: dir, safeStorage: makeFakeSafeStorage(true) });
    const setRes = encrypted.handle('ai:key:set', { providerId: 'openai', rawKey });
    assert.equal(setRes.ok, true);
    assert.equal(setRes.keyHint, '••••WXYZ');
    assert.equal(JSON.stringify(setRes).includes(rawKey), false);
    assert.equal(fs.readFileSync(encrypted.keysPath, 'utf8').includes(rawKey), false);
    assert.equal(encrypted.readApiKeyForMainProcessOnly('openai'), rawKey);

    // Confirm no raw key read channel exists in ALLOWED_IPC_CHANNELS
    assert.equal(ALLOWED_IPC_CHANNELS.some(ch => ch.includes('key:get') || ch.includes('rawKey')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Desktop preload is sandbox-safe and main.cjs enforces origin check on IPC handlers', () => {
  const preload = fs.readFileSync(path.join(__dirname, 'ai_storage_preload.cjs'), 'utf8');
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  assert.doesNotMatch(preload, /require\(['"](node:)?(fs|path|child_process|os)['"]\)/);
  assert.match(preload, /ALLOWED_CHANNELS/);
  assert.match(main, /function isTrustedAppSender/);
  assert.match(main, /parsed\.origin === APP_ORIGIN && parsed\.pathname\.startsWith\(APP_PATH_PREFIX\)/);
  assert.match(main, /ai_storage_preload\.cjs/);
  assert.match(main, /safeStorage/);
});

test('Desktop AI store preserves last_good backup and recovers cleanly when ai_store.json is corrupted', () => {
  const dir = makeTempDir();
  try {
    const store1 = createDesktopAiStore({ userDataDir: dir, safeStorage: makeFakeSafeStorage(true) });
    assert.equal(store1.handle('ai:conv:create', { id: 'dc_rec_1', title: 'گفتگوی پایدار' }).ok, true);
    assert.equal(store1.handle('ai:pref:set', { key: 'ai_quiz_history_v1', value: [{ id: 'q1', totalQuestions: 5 }] }).ok, true);
    assert.equal(fs.existsSync(store1.storeLastGoodPath), true);

    // Corrupt primary ai_store.json cleanly
    fs.writeFileSync(store1.storePath, '{corrupted_json: [', 'utf8');

    const store2 = createDesktopAiStore({ userDataDir: dir, safeStorage: makeFakeSafeStorage(true) });
    const listRes = store2.handle('ai:conv:list', {});
    assert.equal(listRes.ok, true);
    assert.equal(listRes.conversations.length, 1);
    assert.equal(listRes.conversations[0].id, 'dc_rec_1');

    const prefRes = store2.handle('ai:pref:get', { key: 'ai_quiz_history_v1' });
    assert.equal(prefRes.found, true);

    const statusRes = store2.handle('ai:storage:status', {});
    assert.equal(statusRes.recoveredFromLastGood, true);

    const smartAiFiles = fs.readdirSync(store2.baseDir);
    assert.ok(smartAiFiles.some(f => f.startsWith('ai_store.corrupt.')), 'Corrupt primary store should be archived for forensics');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
