import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const aiCore = require(path.join(root, 'app', 'src', 'main', 'assets', 'smart_ai_core.js'));
const pwaAiCore = require(path.join(root, 'pwa', 'smart_ai_core.js'));

function createMockIndexedDb() {
  const stores = new Map();
  const makeReq = (result) => {
    const req = { result, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => { if (typeof req.onsuccess === 'function') req.onsuccess(); });
    return req;
  };
  return {
    open() {
      const db = {
        objectStoreNames: {
          contains: (name) => stores.has(name)
        },
        createObjectStore(name) {
          if (!stores.has(name)) stores.set(name, new Map());
          return { createIndex() {} };
        },
        transaction(storeName) {
          if (!stores.has(storeName)) stores.set(storeName, new Map());
          const map = stores.get(storeName);
          const getKey = (rec) => {
            if (storeName === 'ai_user_preferences') return rec.key;
            if (storeName === 'exam_details') return rec.examId;
            return rec.id;
          };
          return {
            objectStore() {
              return {
                getAll: () => makeReq(Array.from(map.values()).map(v => structuredClone(v))),
                get: (k) => makeReq(map.has(k) ? structuredClone(map.get(k)) : undefined),
                put: (rec) => { map.set(getKey(rec), structuredClone(rec)); return makeReq(getKey(rec)); },
                delete: (k) => { map.delete(k); return makeReq(undefined); },
                clear: () => { map.clear(); return makeReq(undefined); }
              };
            }
          };
        }
      };
      const openReq = { result: db, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        if (typeof openReq.onupgradeneeded === 'function') openReq.onupgradeneeded();
        if (typeof openReq.onsuccess === 'function') openReq.onsuccess();
      });
      return openReq;
    }
  };
}

test('PWA and Android smart_ai_core.js are identical exports', () => {
  assert.equal(typeof aiCore.createSmartAiCore, 'function');
  assert.equal(typeof pwaAiCore.createSmartAiCore, 'function');
  assert.equal(aiCore.SMART_AI.version, pwaAiCore.SMART_AI.version);
});

test('ConversationManager handles create, rename, soft delete, restore, purge and rejects secrets', async () => {
  const ai = aiCore.createSmartAiCore({ storageAdapter: aiCore.createMemoryStorageAdapter() });

  const c1 = await ai.conversations.create({ id: 'aic_1', title: 'برنامه‌ریزی هفته اول' });
  assert.equal(c1.ok, true);

  const m1 = await ai.conversations.appendMessage({ id: 'aim_1', conversationId: 'aic_1', role: 'user', content: 'سلام' });
  assert.equal(m1.ok, true);

  const badMsg = await ai.conversations.appendMessage({
    id: 'aim_bad',
    conversationId: 'aic_1',
    role: 'user',
    content: 'key sk-1234567890abcdefghijklmnop'
  });
  assert.equal(badMsg.ok, false);
  assert.equal(badMsg.code, 'SECRET_REJECTED');

  assert.equal((await ai.conversations.rename('aic_1', 'تحلیل آزمون دی')).ok, true);
  assert.equal((await ai.conversations.softDelete('aic_1')).ok, true);
  assert.equal((await ai.conversations.list(false)).conversations.length, 0);
  assert.equal((await ai.conversations.list(true)).conversations.length, 1);

  assert.equal((await ai.conversations.restore('aic_1')).ok, true);
  assert.equal((await ai.conversations.list(false)).conversations.length, 1);

  assert.equal((await ai.conversations.purge('aic_1')).ok, true);
  assert.equal((await ai.conversations.getMessages('aic_1')).messages.length, 0);
});

test('MemoryManager enforces consent, blocks secrets, and stays separate from conversations', async () => {
  const ai = aiCore.createSmartAiCore({ storageAdapter: aiCore.createMemoryStorageAdapter() });
  await ai.conversations.create({ id: 'aic_sep', title: 'گفتگو' });

  const denied = await ai.memory.save({ id: 'mem_0', category: 'study_goal', content: 'هدف پزشکی' });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'CONSENT_REQUIRED');

  const blocked = await ai.memory.save({
    id: 'mem_sec',
    category: 'study_goal',
    memoryKey: 'api_key',
    content: 'something',
    consentGranted: true
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'SECRET_REJECTED');

  const saved = await ai.memory.save({
    id: 'mem_1',
    category: 'favorite_subject',
    content: 'زیست‌شناسی',
    consentGranted: true
  });
  assert.equal(saved.ok, true);

  await ai.conversations.purge('aic_sep');
  const stillThere = await ai.memory.list('', true);
  assert.equal(stillThere.memories.length, 1);
});

test('ExamDetailsManager preserves complete vs incomplete_key vs unavailable_legacy without guessing', async () => {
  const ai = aiCore.createSmartAiCore({ storageAdapter: aiCore.createMemoryStorageAdapter() });

  // Legacy exam without details -> unavailable_legacy
  const legacy = await ai.examDetails.annotateExamSummary({ id: 'ex_old', percent: 70 });
  assert.equal(legacy.hasDetails, false);
  assert.equal(legacy.detailsStatus, 'unavailable_legacy');
  assert.equal(legacy.detail, null);

  // Incomplete key exam -> records missing_key and timeSec=null when absent
  const partialRes = await ai.examDetails.saveSafely('ex_partial', {
    id: 'ex_partial',
    title: 'آزمون ناقص',
    count: 3,
    answers: { 1: 2, 2: 1 },
    key: { 1: 2, 2: 'deleted' }, // q=3 missing key
    qTimes: { 1: 42 } // q=2,3 missing -> must be null
  }, { avgQSec: 42 });
  assert.equal(partialRes.ok, true);

  const ann = await ai.examDetails.annotateExamSummary({ id: 'ex_partial', percent: null, incompleteKey: true });
  assert.equal(ann.detailsStatus, 'incomplete_key');
  assert.equal(ann.detail.questions[0].status, 'correct');
  assert.equal(ann.detail.questions[0].timeSec, 42);
  assert.equal(ann.detail.questions[1].status, 'deleted');
  assert.equal(ann.detail.questions[1].timeSec, null);
  assert.equal(ann.detail.questions[2].status, 'missing_key');
  assert.equal(ann.detail.questions[2].timeSec, null);

  // Non-blocking save failure must NOT throw
  const failingStorage = Object.assign(aiCore.createMemoryStorageAdapter(), {
    putExamDetail: async () => { throw new Error('disk full'); }
  });
  const aiFail = aiCore.createSmartAiCore({ storageAdapter: failingStorage });
  const failRes = await aiFail.examDetails.saveSafely('ex_fail', { count: 1, answers: { 1: 1 }, key: { 1: 1 } }, {});
  assert.equal(failRes.ok, false);
  assert.equal(failRes.code, 'EXAM_DETAIL_SAVE_FAILED');
});

test('ContextBuilder redacts PII by default and nulls percentages for incomplete keys', async () => {
  const ai = aiCore.createSmartAiCore({ storageAdapter: aiCore.createMemoryStorageAdapter() });
  await ai.memory.save({ id: 'mem_c', category: 'short_term_goal', content: 'اتمام فصل ۴', consentGranted: true });
  ai.bindHost({
    readProfile: () => ({ displayName: 'نام محرمانه', goal: 'کنکور تجربی' }),
    readStudySummary: () => ({ todaySec: 3600, weekSec: 7200, totalSec: 18000, streakDays: 3 }),
    readWeeklySchedule: () => ({ weekDays: ['2026-12-12'], tasks: [] }),
    readExamHistory: () => [
      { id: 'ex_inc', title: 'آزمون ناقص', missingKey: 2, incompleteKey: true, percent: 88 }
    ]
  });

  const ctxRes = await ai.context.buildContext({});
  assert.equal(ctxRes.ok, true);
  assert.equal(ctxRes.context.redactPii, true);
  assert.equal(ctxRes.context.profile.displayName, undefined);
  assert.equal(ctxRes.context.exams[0].percent, null);
  assert.equal(ctxRes.context.exams[0].detailsStatus, 'unavailable_legacy');
  assert.equal(ctxRes.context.memories.length, 1);
});

test('SafeHostGateway validates proposed tasks and requires confirmation for apply & undo', async () => {
  const hostTasks = [];
  const ai = aiCore.createSmartAiCore({ storageAdapter: aiCore.createMemoryStorageAdapter() });
  ai.bindHost({
    readCategoryIds: () => [1, 2],
    applyTasks: async (tasks) => {
      const ids = [];
      for (const t of tasks) {
        const id = 'tk_' + (hostTasks.length + 1);
        hostTasks.push({ id, ...t });
        ids.push(id);
      }
      return { ok: true, appliedTaskIds: ids, previousSnapshot: [] };
    },
    removeTasksByIds: async (ids) => {
      const set = new Set(ids);
      for (let i = hostTasks.length - 1; i >= 0; i--) {
        if (set.has(hostTasks[i].id)) hostTasks.splice(i, 1);
      }
      return { ok: true };
    }
  });

  // Invalid time range rejected
  const bad = await ai.gateway.proposePlanBatch({
    title: 'بد',
    proposedTasks: [{ title: 'ریاضی', date: '2026-12-19', from: '16:00', to: '15:00' }]
  });
  assert.equal(bad.ok, false);

  const prop = await ai.gateway.proposePlanBatch({
    id: 'aip_ok',
    title: 'برنامه پیشنهادی',
    proposedTasks: [{ title: 'فیزیک', date: '2026-12-19', from: '14:00', to: '15:30', catId: 999 }]
  });
  assert.equal(prop.ok, true);
  assert.equal(prop.batch.proposedTasks[0].catId, 0); // unknown category clamped safely

  // Applying without explicit confirmation MUST fail
  const blockedApply = await ai.gateway.applyApprovedPlanBatch('aip_ok', false);
  assert.equal(blockedApply.ok, false);
  assert.equal(blockedApply.code, 'USER_CONFIRMATION_REQUIRED');
  assert.equal(hostTasks.length, 0);

  const applied = await ai.gateway.applyApprovedPlanBatch('aip_ok', true);
  assert.equal(applied.ok, true);
  assert.equal(hostTasks.length, 1);

  const blockedUndo = await ai.gateway.undoPlanBatch('aip_ok', false);
  assert.equal(blockedUndo.ok, false);
  const undone = await ai.gateway.undoPlanBatch('aip_ok', true);
  assert.equal(undone.ok, true);
  assert.equal(hostTasks.length, 0);
});

test('SecurityManager enforces HTTPS-only public base URLs and keeps web keys out of localStorage', async () => {
  const ai = aiCore.createSmartAiCore({ storageAdapter: aiCore.createMemoryStorageAdapter() });

  assert.equal(ai.security.validateBaseUrl('http://api.openai.com/v1').ok, false);
  assert.equal(ai.security.validateBaseUrl('https://localhost:8080/v1').ok, false);
  assert.equal(ai.security.validateBaseUrl('https://127.0.0.1/v1').ok, false);
  assert.equal(ai.security.validateBaseUrl('https://192.168.1.10/v1').ok, false);
  assert.equal(ai.security.validateBaseUrl('https://169.254.169.254/latest').ok, false);
  assert.equal(ai.security.validateBaseUrl('https://api.openai.com/v1/').normalized, 'https://api.openai.com/v1');

  const keyRes = await ai.security.setApiKey('openai', 'sk-web-volatile-9876543210-XYZW');
  assert.equal(keyRes.ok, true);
  assert.equal(keyRes.securityLevel, 'session_memory_only');
  assert.equal(keyRes.keyHint, '••••XYZW');
  assert.equal(keyRes.key, undefined);
});

test('IndexedDbStorageAdapter and Desktop/Android platform adapters share unified contract', async () => {
  // IndexedDB mock
  const idbAdapter = aiCore.createIndexedDbStorageAdapter(createMockIndexedDb());
  assert.equal((await idbAdapter.createConversation({ id: 'idb_c1', title: 'تست IDB' })).ok, true);
  assert.equal((await idbAdapter.appendMessage({ id: 'idb_m1', conversationId: 'idb_c1', role: 'user', content: 'سلام' })).ok, true);
  assert.equal((await idbAdapter.putExamDetail('ex_idb_1', { schemaVersion: 1, count: 1 })).ok, true);
  const idbStatus = await idbAdapter.getStatus();
  assert.equal(idbStatus.backend, 'indexeddb_isolated');
  assert.equal(idbStatus.conversations, 1);
  assert.equal(idbStatus.examDetails, 1);

  // Android adapter detection
  const androidAi = aiCore.createSmartAiCore({
    env: {
      AndroidBridge: {
        aiStoreStatus: () => JSON.stringify({ ok: true, dbName: 'smart_ai_assistant.db' }),
        aiKeyStatus: (p) => JSON.stringify({ ok: true, providerId: p, hasKey: false, securityLevel: 'android_keystore_aes256_gcm' })
      }
    }
  });
  assert.equal(androidAi.platform.getPlatform(), 'android');
  assert.equal(androidAi.platform.getCapabilities().storageBackend, 'android_sqlite_isolated');
  assert.equal((await androidAi.getStatus()).dbName, 'smart_ai_assistant.db');

  // Desktop adapter detection
  const desktopAi = aiCore.createSmartAiCore({
    env: {
      SMART_AI_DESKTOP: {
        invoke: async (ch) => ({ ok: true, channel: ch, backend: 'electron_userdata_store' })
      }
    }
  });
  assert.equal(desktopAi.platform.getPlatform(), 'desktop');
  assert.equal(desktopAi.platform.getCapabilities().storageBackend, 'electron_userdata_store');
  assert.equal((await desktopAi.getStatus()).channel, 'ai:storage:status');
});

test('ProviderRegistry registers interface-compliant providers only', () => {
  const ai = aiCore.createSmartAiCore({ storageAdapter: aiCore.createMemoryStorageAdapter() });
  assert.equal(ai.providers.register({ id: 'bad', kind: 'unknown' }).ok, false);
  assert.equal(ai.providers.register({ id: 'local_1', kind: 'local', label: 'Local', isAvailable: () => false, sendMessage: async () => ({}) }).ok, true);
  assert.equal(ai.providers.list().length, 1);
});

test('index.html loads smart_ai_core.js before main inline script and hooks syncActiveExamToHistory non-blockingly', () => {
  const html = fs.readFileSync(path.join(root, 'app', 'src', 'main', 'assets', 'index.html'), 'utf8');
  const syncIdx = html.indexOf('<script src="account_sync.js"></script>');
  const aiIdx = html.indexOf('<script src="smart_ai_core.js"></script>');
  const mainScriptIdx = html.indexOf('<script>\n\n(function(){');
  assert.ok(syncIdx > 0 && aiIdx > syncIdx && aiIdx < mainScriptIdx);
  assert.match(html, /SMART_AI\.examDetails\.saveSafely\(rec\.id,\s*ex,\s*m\)/);
  assert.match(html, /SMART_AI\.bindHost\(/);
});
