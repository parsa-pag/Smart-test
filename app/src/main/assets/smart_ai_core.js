/**
 * Smart AI Assistant — Core Cross-Platform Infrastructure (Phase 1)
 *
 * Pure architectural foundation — NO chat UI and NO live LLM/model calls are wired here.
 * Works identically across:
 *   - Android WebView  (isolated SQLite: smart_ai_assistant.db + AndroidKeyStore vault)
 *   - PWA / Web        (isolated IndexedDB: smart_ai_assistant_idb + session-memory-only key contract)
 *   - Electron Desktop (isolated userData store via optional preload IPC + safeStorage contract)
 *
 * Strict separation:
 *   - AI data NEVER enters sts_v5_db, SharedPreferences mirrors, or E2EE cloud sync payloads.
 *   - Raw API keys NEVER enter localStorage, IndexedDB, sts_v5_db, logs, or Android JS returns.
 */
(function (global) {
  'use strict';

  var IDB_NAME = 'smart_ai_assistant_idb';
  var IDB_VERSION = 1;
  var SAFE_ID_RE = /^[A-Za-z0-9_.-]{2,80}$/;
  var SAFE_PROVIDER_RE = /^[a-z0-9_-]{2,32}$/;
  var SAFE_PREF_KEY_RE = /^[A-Za-z0-9_.-]{2,64}$/;
  var SAFE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  var SAFE_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

  var ALLOWED_ROLES = ['user', 'assistant', 'system', 'tool'];
  var ALLOWED_MEMORY_CATEGORIES = [
    'study_goal',
    'free_hours',
    'schedule_pref',
    'favorite_subject',
    'subject_priority',
    'study_method',
    'time_constraint',
    'short_term_goal',
    'long_term_goal'
  ];
  var ALLOWED_PLAN_STATUSES = ['proposed', 'applied', 'undone', 'rejected', 'failed'];
  var ALLOWED_ACT_TYPES = ['study', 'test', 'review', 'exam', 'sum'];
  var ALLOWED_TASK_MODES = ['time', 'live'];
  var ALLOWED_PRIORITIES = ['high', 'medium', 'low'];

  var SECRET_LIKE_RE = /(sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\s+[A-Za-z0-9._-]{20,})/i;
  var SENSITIVE_KEY_RE = /(apikey|api_key|secret|password|token|authorization|private_key)/i;

  var MAX_MESSAGE_CHARS = 32000;
  var MAX_MEMORY_CHARS = 2000;
  var MAX_PLAN_BATCH_TASKS = 40;
  var MAX_EXAM_DETAIL_QUESTIONS = 2000;

  function safeJsonParse(raw, fallback) {
    if (raw && typeof raw === 'object') return raw;
    if (typeof raw !== 'string' || !raw.length) return fallback;
    try { return JSON.parse(raw); } catch (e) { return fallback; }
  }

  function makeId(prefix) {
    var rnd = '';
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      var arr = new Uint8Array(6);
      crypto.getRandomValues(arr);
      for (var i = 0; i < arr.length; i++) rnd += arr[i].toString(16).padStart(2, '0');
    } else {
      rnd = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
    }
    return prefix + '_' + Date.now().toString(36) + '_' + rnd;
  }

  function cleanText(val, maxLen) {
    return String(val == null ? '' : val).trim().slice(0, maxLen);
  }

  function containsSecretLikeText(text) {
    return typeof text === 'string' && SECRET_LIKE_RE.test(text);
  }

  function isValidHttpsBaseUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return { ok: false, error: 'INVALID_URL' };
    var trimmed = rawUrl.trim();
    if (!trimmed) return { ok: false, error: 'INVALID_URL' };
    try {
      var u = new URL(trimmed);
      if (u.protocol !== 'https:') return { ok: false, error: 'HTTPS_REQUIRED' };
      var host = String(u.hostname || '').toLowerCase();
      if (!host) return { ok: false, error: 'INVALID_HOST' };
      if (
        host === 'localhost' ||
        host === '::1' ||
        host === '[::1]' ||
        host === '0.0.0.0' ||
        host === '169.254.169.254' ||
        host.endsWith('.local') ||
        /^127\./.test(host) ||
        /^10\./.test(host) ||
        /^192\.168\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
      ) {
        return { ok: false, error: 'PRIVATE_HOST_BLOCKED' };
      }
      return { ok: true, normalized: u.origin + u.pathname.replace(/\/+$/, '') };
    } catch (e) {
      return { ok: false, error: 'INVALID_URL' };
    }
  }

  function maskKeyHint(rawKey) {
    var k = String(rawKey || '').trim();
    if (k.length < 12) return '••••';
    return '••••' + k.slice(-4);
  }

  /* ==================== 1. AI PLATFORM ADAPTER ==================== */
  function createPlatformAdapter(envOverride) {
    var env = envOverride || global;
    var androidBridge = env && env.AndroidBridge && typeof env.AndroidBridge.aiStoreStatus === 'function'
      ? env.AndroidBridge
      : null;
    var desktopBridge = env && env.SMART_AI_DESKTOP && typeof env.SMART_AI_DESKTOP.invoke === 'function'
      ? env.SMART_AI_DESKTOP
      : null;

    var platform = 'pwa';
    if (androidBridge) platform = 'android';
    else if (desktopBridge) platform = 'desktop';

    return {
      getPlatform: function () { return platform; },
      hasAndroidBridge: function () { return Boolean(androidBridge); },
      hasDesktopBridge: function () { return Boolean(desktopBridge); },
      getCapabilities: function () {
        return {
          platform: platform,
          storageBackend: platform === 'android'
            ? 'android_sqlite_isolated'
            : (platform === 'desktop' ? 'electron_userdata_store' : 'indexeddb_isolated'),
          keyVaultLevel: platform === 'android'
            ? 'android_keystore_aes256_gcm'
            : (platform === 'desktop' ? 'electron_safe_storage_contract' : 'session_memory_only'),
          supportsHardwareKeystore: platform === 'android',
          supportsLocalAiRuntime: platform === 'android',
          supportsIndexedDb: typeof env.indexedDB !== 'undefined' && env.indexedDB !== null
        };
      },
      callAndroid: function (method) {
        if (!androidBridge || typeof androidBridge[method] !== 'function') return null;
        var args = Array.prototype.slice.call(arguments, 1);
        try {
          return androidBridge[method].apply(androidBridge, args);
        } catch (e) {
          return JSON.stringify({ ok: false, code: 'BRIDGE_ERROR' });
        }
      },
      callDesktop: async function (channel, payload) {
        if (!desktopBridge) return { ok: false, code: 'DESKTOP_BRIDGE_UNAVAILABLE' };
        try {
          return await desktopBridge.invoke(channel, payload);
        } catch (e) {
          return { ok: false, code: 'DESKTOP_IPC_ERROR' };
        }
      }
    };
  }

  /* ==================== 2. AI STORAGE ADAPTERS ==================== */
  function createMemoryStorageAdapter() {
    var conversations = new Map();
    var messages = new Map();
    var memories = new Map();
    var planBatches = new Map();
    var prefs = new Map();
    var examDetails = new Map();

    return {
      backend: 'memory',
      async getStatus() {
        return {
          ok: true,
          backend: 'memory',
          conversations: conversations.size,
          messages: messages.size,
          memories: memories.size,
          planBatches: planBatches.size,
          preferences: prefs.size,
          examDetails: examDetails.size
        };
      },
      async deleteAllAiData() {
        conversations.clear();
        messages.clear();
        memories.clear();
        planBatches.clear();
        prefs.clear();
        return { ok: true, cleared: true };
      },
      async createConversation(input) {
        var inObj = input || {};
        var id = cleanText(inObj.id, 80) || makeId('aic');
        if (!SAFE_ID_RE.test(id)) return { ok: false, code: 'INVALID_ID' };
        if (conversations.has(id)) return { ok: false, code: 'DUPLICATE_ID' };
        var title = cleanText(inObj.title || 'گفتگوی جدید', 120) || 'گفتگوی جدید';
        var summary = cleanText(inObj.summary || '', 1000);
        if (containsSecretLikeText(title) || containsSecretLikeText(summary)) {
          return { ok: false, code: 'SECRET_REJECTED' };
        }
        var now = Date.now();
        var conv = {
          id: id,
          title: title,
          provider: cleanText(inObj.provider || '', 48),
          modelId: cleanText(inObj.modelId || '', 96),
          summary: summary,
          isArchived: false,
          isDeleted: false,
          deletedAt: 0,
          createdAt: now,
          updatedAt: now
        };
        conversations.set(id, conv);
        return { ok: true, conversation: Object.assign({}, conv) };
      },
      async listConversations(includeDeleted) {
        var arr = Array.from(conversations.values())
          .filter(function (c) { return includeDeleted || !c.isDeleted; })
          .sort(function (a, b) { return b.updatedAt - a.updatedAt; })
          .map(function (c) { return Object.assign({}, c); });
        return { ok: true, conversations: arr };
      },
      async renameConversation(id, newTitle) {
        var conv = conversations.get(id);
        if (!conv) return { ok: false, code: 'NOT_FOUND' };
        var title = cleanText(newTitle, 120);
        if (!title) return { ok: false, code: 'INVALID_TITLE' };
        if (containsSecretLikeText(title)) return { ok: false, code: 'SECRET_REJECTED' };
        conv.title = title;
        conv.updatedAt = Date.now();
        return { ok: true, id: id, title: title, updatedAt: conv.updatedAt };
      },
      async deleteConversation(id) {
        var conv = conversations.get(id);
        if (!conv) return { ok: false, code: 'NOT_FOUND' };
        var now = Date.now();
        conv.isDeleted = true;
        conv.deletedAt = now;
        conv.updatedAt = now;
        return { ok: true, id: id, isDeleted: true, deletedAt: now };
      },
      async restoreConversation(id) {
        var conv = conversations.get(id);
        if (!conv) return { ok: false, code: 'NOT_FOUND' };
        conv.isDeleted = false;
        conv.deletedAt = 0;
        conv.updatedAt = Date.now();
        return { ok: true, id: id, isDeleted: false, updatedAt: conv.updatedAt };
      },
      async purgeConversation(id) {
        if (!conversations.has(id)) return { ok: false, code: 'NOT_FOUND' };
        conversations.delete(id);
        Array.from(messages.keys()).forEach(function (mk) {
          var m = messages.get(mk);
          if (m && m.conversationId === id) messages.delete(mk);
        });
        return { ok: true, id: id, purged: true };
      },
      async appendMessage(input) {
        var inObj = input || {};
        var conv = conversations.get(inObj.conversationId);
        if (!conv) return { ok: false, code: 'NOT_FOUND' };
        var role = cleanText(inObj.role, 16).toLowerCase();
        if (ALLOWED_ROLES.indexOf(role) < 0) return { ok: false, code: 'INVALID_ROLE' };
        var content = String(inObj.content == null ? '' : inObj.content);
        if (content.length > MAX_MESSAGE_CHARS) return { ok: false, code: 'TOO_LARGE' };
        if (containsSecretLikeText(content)) return { ok: false, code: 'SECRET_REJECTED' };
        var id = cleanText(inObj.id, 80) || makeId('aim');
        if (!SAFE_ID_RE.test(id)) return { ok: false, code: 'INVALID_ID' };
        if (messages.has(id)) return { ok: false, code: 'DUPLICATE_ID' };
        var now = Date.now();
        var msg = {
          id: id,
          conversationId: conv.id,
          role: role,
          content: content,
          provider: cleanText(inObj.provider || '', 48),
          modelId: cleanText(inObj.modelId || '', 96),
          metadata: (inObj.metadata && typeof inObj.metadata === 'object' && !Array.isArray(inObj.metadata))
            ? JSON.parse(JSON.stringify(inObj.metadata)) : {},
          createdAt: now,
          updatedAt: now
        };
        messages.set(id, msg);
        conv.updatedAt = now;
        return { ok: true, message: Object.assign({}, msg) };
      },
      async listMessages(conversationId, limit) {
        var safeLim = Math.max(1, Math.min(500, Number(limit) || 100));
        var arr = Array.from(messages.values())
          .filter(function (m) { return m.conversationId === conversationId; })
          .sort(function (a, b) { return a.createdAt - b.createdAt; })
          .slice(0, safeLim)
          .map(function (m) { return Object.assign({}, m); });
        return { ok: true, messages: arr };
      },
      async upsertMemory(input) {
        var inObj = input || {};
        if (!inObj.consentGranted) return { ok: false, code: 'CONSENT_REQUIRED' };
        var category = cleanText(inObj.category, 40).toLowerCase();
        if (ALLOWED_MEMORY_CATEGORIES.indexOf(category) < 0) return { ok: false, code: 'INVALID_CATEGORY' };
        var memoryKey = cleanText(inObj.memoryKey || '', 64);
        var content = cleanText(inObj.content || '', MAX_MEMORY_CHARS);
        if (!content) return { ok: false, code: 'INVALID_CONTENT' };
        if (containsSecretLikeText(content) || containsSecretLikeText(memoryKey) || SENSITIVE_KEY_RE.test(memoryKey)) {
          return { ok: false, code: 'SECRET_REJECTED' };
        }
        var id = cleanText(inObj.id, 80) || makeId('mem');
        if (!SAFE_ID_RE.test(id)) return { ok: false, code: 'INVALID_ID' };
        var now = Date.now();
        var prev = memories.get(id);
        var entry = {
          id: id,
          category: category,
          memoryKey: memoryKey,
          content: content,
          source: inObj.source === 'assistant_confirmed' ? 'assistant_confirmed' : 'user',
          consentGranted: true,
          isActive: inObj.isActive !== false,
          createdAt: prev ? prev.createdAt : now,
          updatedAt: now
        };
        memories.set(id, entry);
        return { ok: true, memory: Object.assign({}, entry) };
      },
      async listMemories(categoryFilter, activeOnly) {
        var cat = cleanText(categoryFilter || '', 40).toLowerCase();
        var arr = Array.from(memories.values())
          .filter(function (m) {
            if (cat && m.category !== cat) return false;
            if (activeOnly && !m.isActive) return false;
            return true;
          })
          .sort(function (a, b) { return b.updatedAt - a.updatedAt; })
          .map(function (m) { return Object.assign({}, m); });
        return { ok: true, memories: arr };
      },
      async deleteMemory(id) {
        if (!memories.delete(id)) return { ok: false, code: 'NOT_FOUND' };
        return { ok: true, id: id, deleted: true };
      },
      async savePlanBatch(input) {
        var inObj = input || {};
        var id = cleanText(inObj.id, 80) || makeId('aip');
        if (!SAFE_ID_RE.test(id)) return { ok: false, code: 'INVALID_ID' };
        var status = cleanText(inObj.status || 'proposed', 24).toLowerCase();
        if (ALLOWED_PLAN_STATUSES.indexOf(status) < 0) return { ok: false, code: 'INVALID_STATUS' };
        var now = Date.now();
        var prev = planBatches.get(id);
        var batch = {
          id: id,
          conversationId: cleanText(inObj.conversationId || '', 80),
          title: cleanText(inObj.title || 'برنامه پیشنهادی AI', 120),
          status: status,
          proposedTasks: Array.isArray(inObj.proposedTasks) ? JSON.parse(JSON.stringify(inObj.proposedTasks)) : [],
          appliedTaskIds: Array.isArray(inObj.appliedTaskIds) ? inObj.appliedTaskIds.slice() : [],
          previousTasksSnapshot: Array.isArray(inObj.previousTasksSnapshot) ? JSON.parse(JSON.stringify(inObj.previousTasksSnapshot)) : [],
          appliedAt: Number(inObj.appliedAt || (status === 'applied' ? now : 0)),
          undoneAt: Number(inObj.undoneAt || (status === 'undone' ? now : 0)),
          createdAt: prev ? prev.createdAt : now,
          updatedAt: now
        };
        planBatches.set(id, batch);
        return { ok: true, batch: JSON.parse(JSON.stringify(batch)) };
      },
      async updatePlanBatchStatus(id, status, appliedTaskIds, previousSnapshot) {
        var batch = planBatches.get(id);
        if (!batch) return { ok: false, code: 'NOT_FOUND' };
        var safeStatus = cleanText(status, 24).toLowerCase();
        if (ALLOWED_PLAN_STATUSES.indexOf(safeStatus) < 0) return { ok: false, code: 'INVALID_STATUS' };
        var now = Date.now();
        batch.status = safeStatus;
        batch.updatedAt = now;
        if (Array.isArray(appliedTaskIds)) batch.appliedTaskIds = appliedTaskIds.slice();
        if (Array.isArray(previousSnapshot)) batch.previousTasksSnapshot = JSON.parse(JSON.stringify(previousSnapshot));
        if (safeStatus === 'applied') batch.appliedAt = now;
        if (safeStatus === 'undone') batch.undoneAt = now;
        return { ok: true, id: id, status: safeStatus, updatedAt: now };
      },
      async listPlanBatches(limit) {
        var safeLim = Math.max(1, Math.min(200, Number(limit) || 50));
        var arr = Array.from(planBatches.values())
          .sort(function (a, b) { return b.updatedAt - a.updatedAt; })
          .slice(0, safeLim)
          .map(function (b) { return JSON.parse(JSON.stringify(b)); });
        return { ok: true, batches: arr };
      },
      async setPreference(key, value) {
        if (!SAFE_PREF_KEY_RE.test(String(key || ''))) return { ok: false, code: 'INVALID_KEY' };
        if (SENSITIVE_KEY_RE.test(key)) return { ok: false, code: 'SECRET_REJECTED' };
        var json = JSON.stringify(value === undefined ? null : value);
        if (containsSecretLikeText(json)) return { ok: false, code: 'SECRET_REJECTED' };
        var now = Date.now();
        prefs.set(key, { key: key, valueJson: json, updatedAt: now });
        return { ok: true, key: key, updatedAt: now };
      },
      async getPreference(key) {
        if (!SAFE_PREF_KEY_RE.test(String(key || ''))) return { ok: false, code: 'INVALID_KEY' };
        var rec = prefs.get(key);
        if (!rec) return { ok: true, found: false, key: key };
        return { ok: true, found: true, key: key, valueJson: rec.valueJson, updatedAt: rec.updatedAt };
      },
      async putExamDetail(examId, detail) {
        if (!SAFE_ID_RE.test(String(examId || ''))) return { ok: false, code: 'INVALID_EXAM_ID' };
        var now = Date.now();
        var cloned = JSON.parse(JSON.stringify(detail || {}));
        examDetails.set(examId, { examId: examId, detail: cloned, updatedAt: now });
        return { ok: true, examId: examId, updatedAt: now };
      },
      async getExamDetail(examId) {
        if (!SAFE_ID_RE.test(String(examId || ''))) return { ok: false, code: 'INVALID_EXAM_ID' };
        var rec = examDetails.get(examId);
        if (!rec) return { ok: true, found: false, examId: examId, detailsStatus: 'unavailable_legacy' };
        return { ok: true, found: true, examId: examId, detail: JSON.parse(JSON.stringify(rec.detail)), updatedAt: rec.updatedAt };
      },
      async hasExamDetail(examId) {
        return examDetails.has(String(examId || ''));
      },
      async deleteExamDetail(examId) {
        var deleted = examDetails.delete(String(examId || ''));
        return { ok: true, examId: examId, deleted: deleted };
      },
      async listExamDetailIds() {
        return { ok: true, ids: Array.from(examDetails.keys()) };
      }
    };
  }

  function createAndroidStorageAdapter(platformAdapter) {
    function parse(raw) {
      return safeJsonParse(raw, { ok: false, code: 'PARSE_ERROR' });
    }
    return {
      backend: 'android_sqlite_isolated',
      async getStatus() { return parse(platformAdapter.callAndroid('aiStoreStatus')); },
      async deleteAllAiData() { return parse(platformAdapter.callAndroid('aiDeleteAllData')); },
      async createConversation(input) { return parse(platformAdapter.callAndroid('aiCreateConversation', JSON.stringify(input || {}))); },
      async listConversations(includeDeleted) { return parse(platformAdapter.callAndroid('aiListConversations', Boolean(includeDeleted))); },
      async renameConversation(id, newTitle) { return parse(platformAdapter.callAndroid('aiRenameConversation', String(id || ''), String(newTitle || ''))); },
      async deleteConversation(id) { return parse(platformAdapter.callAndroid('aiDeleteConversation', String(id || ''))); },
      async restoreConversation(id) { return parse(platformAdapter.callAndroid('aiRestoreConversation', String(id || ''))); },
      async purgeConversation(id) { return parse(platformAdapter.callAndroid('aiPurgeConversation', String(id || ''))); },
      async appendMessage(input) { return parse(platformAdapter.callAndroid('aiAppendMessage', JSON.stringify(input || {}))); },
      async listMessages(conversationId, limit) { return parse(platformAdapter.callAndroid('aiListMessages', String(conversationId || ''), Number(limit) || 100)); },
      async upsertMemory(input) { return parse(platformAdapter.callAndroid('aiUpsertMemory', JSON.stringify(input || {}))); },
      async listMemories(categoryFilter, activeOnly) { return parse(platformAdapter.callAndroid('aiListMemories', String(categoryFilter || ''), Boolean(activeOnly))); },
      async deleteMemory(id) { return parse(platformAdapter.callAndroid('aiDeleteMemory', String(id || ''))); },
      async savePlanBatch(input) { return parse(platformAdapter.callAndroid('aiSavePlanBatch', JSON.stringify(input || {}))); },
      async updatePlanBatchStatus(id, status, appliedTaskIds, previousSnapshot) {
        return parse(platformAdapter.callAndroid(
          'aiUpdatePlanBatchStatus',
          String(id || ''),
          String(status || ''),
          Array.isArray(appliedTaskIds) ? JSON.stringify(appliedTaskIds) : '',
          Array.isArray(previousSnapshot) ? JSON.stringify(previousSnapshot) : ''
        ));
      },
      async listPlanBatches(limit) { return parse(platformAdapter.callAndroid('aiListPlanBatches', Number(limit) || 50)); },
      async setPreference(key, value) {
        if (SENSITIVE_KEY_RE.test(String(key || ''))) return { ok: false, code: 'SECRET_REJECTED' };
        return parse(platformAdapter.callAndroid('aiSetPreference', String(key || ''), JSON.stringify(value === undefined ? null : value)));
      },
      async getPreference(key) { return parse(platformAdapter.callAndroid('aiGetPreference', String(key || ''))); },
      async putExamDetail(examId, detail) { return parse(platformAdapter.callAndroid('examDetailPut', String(examId || ''), JSON.stringify(detail || {}))); },
      async getExamDetail(examId) { return parse(platformAdapter.callAndroid('examDetailGet', String(examId || ''))); },
      async hasExamDetail(examId) { return Boolean(platformAdapter.callAndroid('examDetailHas', String(examId || ''))); },
      async deleteExamDetail(examId) { return parse(platformAdapter.callAndroid('examDetailDelete', String(examId || ''))); },
      async listExamDetailIds() { return parse(platformAdapter.callAndroid('examDetailListIds')); }
    };
  }

  function createIndexedDbStorageAdapter(idbFactory) {
    var dbPromise = null;

    function openDb() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise(function (resolve, reject) {
        if (!idbFactory || typeof idbFactory.open !== 'function') {
          reject(new Error('INDEXEDDB_UNAVAILABLE'));
          return;
        }
        var req = idbFactory.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains('ai_conversations')) {
            db.createObjectStore('ai_conversations', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('ai_messages')) {
            var ms = db.createObjectStore('ai_messages', { keyPath: 'id' });
            ms.createIndex('conversationId', 'conversationId', { unique: false });
          }
          if (!db.objectStoreNames.contains('ai_memory')) {
            db.createObjectStore('ai_memory', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('ai_plan_batches')) {
            db.createObjectStore('ai_plan_batches', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('ai_user_preferences')) {
            db.createObjectStore('ai_user_preferences', { keyPath: 'key' });
          }
          if (!db.objectStoreNames.contains('exam_details')) {
            db.createObjectStore('exam_details', { keyPath: 'examId' });
          }
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error || new Error('INDEXEDDB_OPEN_FAILED')); };
      });
      return dbPromise;
    }

    async function runTx(storeName, mode, fn) {
      var db = await openDb();
      return await new Promise(function (resolve, reject) {
        var tx = db.transaction(storeName, mode);
        var store = tx.objectStore(storeName);
        var resVal;
        try {
          resVal = fn(store, resolve, reject);
        } catch (err) {
          reject(err);
          return;
        }
        if (resVal && typeof resVal.onsuccess !== 'undefined') {
          resVal.onsuccess = function () { resolve(resVal.result); };
          resVal.onerror = function () { reject(resVal.error || new Error('IDB_OP_FAILED')); };
        }
      });
    }

    function getAll(storeName) {
      return runTx(storeName, 'readonly', function (store) { return store.getAll(); }).then(function (r) {
        return Array.isArray(r) ? r : [];
      });
    }

    function getOne(storeName, key) {
      return runTx(storeName, 'readonly', function (store) { return store.get(key); });
    }

    function putOne(storeName, record) {
      return runTx(storeName, 'readwrite', function (store) { return store.put(record); });
    }

    function deleteOne(storeName, key) {
      return runTx(storeName, 'readwrite', function (store) { return store.delete(key); });
    }

    function clearStore(storeName) {
      return runTx(storeName, 'readwrite', function (store) { return store.clear(); });
    }

    return {
      backend: 'indexeddb_isolated',
      async getStatus() {
        try {
          var counts = await Promise.all([
            getAll('ai_conversations'),
            getAll('ai_messages'),
            getAll('ai_memory'),
            getAll('ai_plan_batches'),
            getAll('ai_user_preferences'),
            getAll('exam_details')
          ]);
          return {
            ok: true,
            backend: 'indexeddb_isolated',
            dbName: IDB_NAME,
            dbVersion: IDB_VERSION,
            conversations: counts[0].length,
            messages: counts[1].length,
            memories: counts[2].length,
            planBatches: counts[3].length,
            preferences: counts[4].length,
            examDetails: counts[5].length
          };
        } catch (e) {
          return { ok: false, code: 'IDB_ERROR' };
        }
      },
      async deleteAllAiData() {
        try {
          await Promise.all([
            clearStore('ai_messages'),
            clearStore('ai_conversations'),
            clearStore('ai_memory'),
            clearStore('ai_plan_batches'),
            clearStore('ai_user_preferences')
          ]);
          return { ok: true, cleared: true };
        } catch (e) {
          return { ok: false, code: 'IDB_ERROR' };
        }
      },
      async createConversation(input) {
        var inObj = input || {};
        var id = cleanText(inObj.id, 80) || makeId('aic');
        if (!SAFE_ID_RE.test(id)) return { ok: false, code: 'INVALID_ID' };
        var existing = await getOne('ai_conversations', id);
        if (existing) return { ok: false, code: 'DUPLICATE_ID' };
        var title = cleanText(inObj.title || 'گفتگوی جدید', 120) || 'گفتگوی جدید';
        var summary = cleanText(inObj.summary || '', 1000);
        if (containsSecretLikeText(title) || containsSecretLikeText(summary)) {
          return { ok: false, code: 'SECRET_REJECTED' };
        }
        var now = Date.now();
        var conv = {
          id: id,
          title: title,
          provider: cleanText(inObj.provider || '', 48),
          modelId: cleanText(inObj.modelId || '', 96),
          summary: summary,
          isArchived: false,
          isDeleted: false,
          deletedAt: 0,
          createdAt: now,
          updatedAt: now
        };
        await putOne('ai_conversations', conv);
        return { ok: true, conversation: conv };
      },
      async listConversations(includeDeleted) {
        var all = await getAll('ai_conversations');
        return {
          ok: true,
          conversations: all
            .filter(function (c) { return includeDeleted || !c.isDeleted; })
            .sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); })
        };
      },
      async renameConversation(id, newTitle) {
        var conv = await getOne('ai_conversations', id);
        if (!conv) return { ok: false, code: 'NOT_FOUND' };
        var title = cleanText(newTitle, 120);
        if (!title) return { ok: false, code: 'INVALID_TITLE' };
        if (containsSecretLikeText(title)) return { ok: false, code: 'SECRET_REJECTED' };
        conv.title = title;
        conv.updatedAt = Date.now();
        await putOne('ai_conversations', conv);
        return { ok: true, id: id, title: title, updatedAt: conv.updatedAt };
      },
      async deleteConversation(id) {
        var conv = await getOne('ai_conversations', id);
        if (!conv) return { ok: false, code: 'NOT_FOUND' };
        var now = Date.now();
        conv.isDeleted = true;
        conv.deletedAt = now;
        conv.updatedAt = now;
        await putOne('ai_conversations', conv);
        return { ok: true, id: id, isDeleted: true, deletedAt: now };
      },
      async restoreConversation(id) {
        var conv = await getOne('ai_conversations', id);
        if (!conv) return { ok: false, code: 'NOT_FOUND' };
        conv.isDeleted = false;
        conv.deletedAt = 0;
        conv.updatedAt = Date.now();
        await putOne('ai_conversations', conv);
        return { ok: true, id: id, isDeleted: false, updatedAt: conv.updatedAt };
      },
      async purgeConversation(id) {
        var conv = await getOne('ai_conversations', id);
        if (!conv) return { ok: false, code: 'NOT_FOUND' };
        var msgs = await getAll('ai_messages');
        for (var i = 0; i < msgs.length; i++) {
          if (msgs[i].conversationId === id) await deleteOne('ai_messages', msgs[i].id);
        }
        await deleteOne('ai_conversations', id);
        return { ok: true, id: id, purged: true };
      },
      async appendMessage(input) {
        var inObj = input || {};
        var conv = await getOne('ai_conversations', inObj.conversationId);
        if (!conv) return { ok: false, code: 'NOT_FOUND' };
        var role = cleanText(inObj.role, 16).toLowerCase();
        if (ALLOWED_ROLES.indexOf(role) < 0) return { ok: false, code: 'INVALID_ROLE' };
        var content = String(inObj.content == null ? '' : inObj.content);
        if (content.length > MAX_MESSAGE_CHARS) return { ok: false, code: 'TOO_LARGE' };
        if (containsSecretLikeText(content)) return { ok: false, code: 'SECRET_REJECTED' };
        var id = cleanText(inObj.id, 80) || makeId('aim');
        if (!SAFE_ID_RE.test(id)) return { ok: false, code: 'INVALID_ID' };
        var existing = await getOne('ai_messages', id);
        if (existing) return { ok: false, code: 'DUPLICATE_ID' };
        var now = Date.now();
        var msg = {
          id: id,
          conversationId: conv.id,
          role: role,
          content: content,
          provider: cleanText(inObj.provider || '', 48),
          modelId: cleanText(inObj.modelId || '', 96),
          metadata: (inObj.metadata && typeof inObj.metadata === 'object' && !Array.isArray(inObj.metadata))
            ? inObj.metadata : {},
          createdAt: now,
          updatedAt: now
        };
        await putOne('ai_messages', msg);
        conv.updatedAt = now;
        await putOne('ai_conversations', conv);
        return { ok: true, message: msg };
      },
      async listMessages(conversationId, limit) {
        var safeLim = Math.max(1, Math.min(500, Number(limit) || 100));
        var all = await getAll('ai_messages');
        return {
          ok: true,
          messages: all
            .filter(function (m) { return m.conversationId === conversationId; })
            .sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); })
            .slice(0, safeLim)
        };
      },
      async upsertMemory(input) {
        var inObj = input || {};
        if (!inObj.consentGranted) return { ok: false, code: 'CONSENT_REQUIRED' };
        var category = cleanText(inObj.category, 40).toLowerCase();
        if (ALLOWED_MEMORY_CATEGORIES.indexOf(category) < 0) return { ok: false, code: 'INVALID_CATEGORY' };
        var memoryKey = cleanText(inObj.memoryKey || '', 64);
        var content = cleanText(inObj.content || '', MAX_MEMORY_CHARS);
        if (!content) return { ok: false, code: 'INVALID_CONTENT' };
        if (containsSecretLikeText(content) || containsSecretLikeText(memoryKey) || SENSITIVE_KEY_RE.test(memoryKey)) {
          return { ok: false, code: 'SECRET_REJECTED' };
        }
        var id = cleanText(inObj.id, 80) || makeId('mem');
        if (!SAFE_ID_RE.test(id)) return { ok: false, code: 'INVALID_ID' };
        var prev = await getOne('ai_memory', id);
        var now = Date.now();
        var entry = {
          id: id,
          category: category,
          memoryKey: memoryKey,
          content: content,
          source: inObj.source === 'assistant_confirmed' ? 'assistant_confirmed' : 'user',
          consentGranted: true,
          isActive: inObj.isActive !== false,
          createdAt: prev ? prev.createdAt : now,
          updatedAt: now
        };
        await putOne('ai_memory', entry);
        return { ok: true, memory: entry };
      },
      async listMemories(categoryFilter, activeOnly) {
        var cat = cleanText(categoryFilter || '', 40).toLowerCase();
        var all = await getAll('ai_memory');
        return {
          ok: true,
          memories: all
            .filter(function (m) {
              if (cat && m.category !== cat) return false;
              if (activeOnly && !m.isActive) return false;
              return true;
            })
            .sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); })
        };
      },
      async deleteMemory(id) {
        var prev = await getOne('ai_memory', id);
        if (!prev) return { ok: false, code: 'NOT_FOUND' };
        await deleteOne('ai_memory', id);
        return { ok: true, id: id, deleted: true };
      },
      async savePlanBatch(input) {
        var inObj = input || {};
        var id = cleanText(inObj.id, 80) || makeId('aip');
        if (!SAFE_ID_RE.test(id)) return { ok: false, code: 'INVALID_ID' };
        var status = cleanText(inObj.status || 'proposed', 24).toLowerCase();
        if (ALLOWED_PLAN_STATUSES.indexOf(status) < 0) return { ok: false, code: 'INVALID_STATUS' };
        var prev = await getOne('ai_plan_batches', id);
        var now = Date.now();
        var batch = {
          id: id,
          conversationId: cleanText(inObj.conversationId || '', 80),
          title: cleanText(inObj.title || 'برنامه پیشنهادی AI', 120),
          status: status,
          proposedTasks: Array.isArray(inObj.proposedTasks) ? inObj.proposedTasks : [],
          appliedTaskIds: Array.isArray(inObj.appliedTaskIds) ? inObj.appliedTaskIds : [],
          previousTasksSnapshot: Array.isArray(inObj.previousTasksSnapshot) ? inObj.previousTasksSnapshot : [],
          appliedAt: Number(inObj.appliedAt || (status === 'applied' ? now : 0)),
          undoneAt: Number(inObj.undoneAt || (status === 'undone' ? now : 0)),
          createdAt: prev ? prev.createdAt : now,
          updatedAt: now
        };
        await putOne('ai_plan_batches', batch);
        return { ok: true, batch: batch };
      },
      async updatePlanBatchStatus(id, status, appliedTaskIds, previousSnapshot) {
        var batch = await getOne('ai_plan_batches', id);
        if (!batch) return { ok: false, code: 'NOT_FOUND' };
        var safeStatus = cleanText(status, 24).toLowerCase();
        if (ALLOWED_PLAN_STATUSES.indexOf(safeStatus) < 0) return { ok: false, code: 'INVALID_STATUS' };
        var now = Date.now();
        batch.status = safeStatus;
        batch.updatedAt = now;
        if (Array.isArray(appliedTaskIds)) batch.appliedTaskIds = appliedTaskIds;
        if (Array.isArray(previousSnapshot)) batch.previousTasksSnapshot = previousSnapshot;
        if (safeStatus === 'applied') batch.appliedAt = now;
        if (safeStatus === 'undone') batch.undoneAt = now;
        await putOne('ai_plan_batches', batch);
        return { ok: true, id: id, status: safeStatus, updatedAt: now };
      },
      async listPlanBatches(limit) {
        var safeLim = Math.max(1, Math.min(200, Number(limit) || 50));
        var all = await getAll('ai_plan_batches');
        return {
          ok: true,
          batches: all
            .sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); })
            .slice(0, safeLim)
        };
      },
      async setPreference(key, value) {
        if (!SAFE_PREF_KEY_RE.test(String(key || ''))) return { ok: false, code: 'INVALID_KEY' };
        if (SENSITIVE_KEY_RE.test(key)) return { ok: false, code: 'SECRET_REJECTED' };
        var json = JSON.stringify(value === undefined ? null : value);
        if (containsSecretLikeText(json)) return { ok: false, code: 'SECRET_REJECTED' };
        var now = Date.now();
        await putOne('ai_user_preferences', { key: key, valueJson: json, updatedAt: now });
        return { ok: true, key: key, updatedAt: now };
      },
      async getPreference(key) {
        if (!SAFE_PREF_KEY_RE.test(String(key || ''))) return { ok: false, code: 'INVALID_KEY' };
        var rec = await getOne('ai_user_preferences', key);
        if (!rec) return { ok: true, found: false, key: key };
        return { ok: true, found: true, key: key, valueJson: rec.valueJson, updatedAt: rec.updatedAt };
      },
      async putExamDetail(examId, detail) {
        if (!SAFE_ID_RE.test(String(examId || ''))) return { ok: false, code: 'INVALID_EXAM_ID' };
        var now = Date.now();
        await putOne('exam_details', { examId: examId, detail: detail || {}, updatedAt: now });
        return { ok: true, examId: examId, updatedAt: now };
      },
      async getExamDetail(examId) {
        if (!SAFE_ID_RE.test(String(examId || ''))) return { ok: false, code: 'INVALID_EXAM_ID' };
        var rec = await getOne('exam_details', examId);
        if (!rec) return { ok: true, found: false, examId: examId, detailsStatus: 'unavailable_legacy' };
        return { ok: true, found: true, examId: examId, detail: rec.detail, updatedAt: rec.updatedAt };
      },
      async hasExamDetail(examId) {
        var rec = await getOne('exam_details', String(examId || ''));
        return Boolean(rec);
      },
      async deleteExamDetail(examId) {
        var rec = await getOne('exam_details', String(examId || ''));
        if (!rec) return { ok: true, examId: examId, deleted: false };
        await deleteOne('exam_details', String(examId || ''));
        return { ok: true, examId: examId, deleted: true };
      },
      async listExamDetailIds() {
        var all = await getAll('exam_details');
        return { ok: true, ids: all.map(function (r) { return r.examId; }) };
      }
    };
  }

  function createDesktopStorageAdapter(platformAdapter) {
    return {
      backend: 'electron_userdata_store',
      getStatus: function () { return platformAdapter.callDesktop('ai:storage:status', {}); },
      deleteAllAiData: function () { return platformAdapter.callDesktop('ai:storage:wipe', {}); },
      createConversation: function (input) { return platformAdapter.callDesktop('ai:conv:create', input || {}); },
      listConversations: function (includeDeleted) { return platformAdapter.callDesktop('ai:conv:list', { includeDeleted: Boolean(includeDeleted) }); },
      renameConversation: function (id, newTitle) { return platformAdapter.callDesktop('ai:conv:rename', { id: id, newTitle: newTitle }); },
      deleteConversation: function (id) { return platformAdapter.callDesktop('ai:conv:delete', { id: id }); },
      restoreConversation: function (id) { return platformAdapter.callDesktop('ai:conv:restore', { id: id }); },
      purgeConversation: function (id) { return platformAdapter.callDesktop('ai:conv:purge', { id: id }); },
      appendMessage: function (input) { return platformAdapter.callDesktop('ai:msg:append', input || {}); },
      listMessages: function (conversationId, limit) { return platformAdapter.callDesktop('ai:msg:list', { conversationId: conversationId, limit: limit }); },
      upsertMemory: function (input) { return platformAdapter.callDesktop('ai:mem:upsert', input || {}); },
      listMemories: function (categoryFilter, activeOnly) { return platformAdapter.callDesktop('ai:mem:list', { categoryFilter: categoryFilter, activeOnly: Boolean(activeOnly) }); },
      deleteMemory: function (id) { return platformAdapter.callDesktop('ai:mem:delete', { id: id }); },
      savePlanBatch: function (input) { return platformAdapter.callDesktop('ai:plan:save', input || {}); },
      updatePlanBatchStatus: function (id, status, appliedTaskIds, previousSnapshot) {
        return platformAdapter.callDesktop('ai:plan:status', { id: id, status: status, appliedTaskIds: appliedTaskIds, previousSnapshot: previousSnapshot });
      },
      listPlanBatches: function (limit) { return platformAdapter.callDesktop('ai:plan:list', { limit: limit }); },
      setPreference: function (key, value) { return platformAdapter.callDesktop('ai:pref:set', { key: key, value: value }); },
      getPreference: function (key) { return platformAdapter.callDesktop('ai:pref:get', { key: key }); },
      putExamDetail: function (examId, detail) { return platformAdapter.callDesktop('ai:examDetail:put', { examId: examId, detail: detail }); },
      getExamDetail: function (examId) { return platformAdapter.callDesktop('ai:examDetail:get', { examId: examId }); },
      hasExamDetail: function (examId) {
        return platformAdapter.callDesktop('ai:examDetail:has', { examId: examId }).then(function (r) { return Boolean(r && r.has); });
      },
      deleteExamDetail: function (examId) { return platformAdapter.callDesktop('ai:examDetail:delete', { examId: examId }); },
      listExamDetailIds: function () { return platformAdapter.callDesktop('ai:examDetail:listIds', {}); }
    };
  }

  function createStorageAdapter(platformAdapter, customAdapter) {
    if (customAdapter) return customAdapter;
    if (platformAdapter.hasAndroidBridge()) return createAndroidStorageAdapter(platformAdapter);
    if (platformAdapter.hasDesktopBridge()) return createDesktopStorageAdapter(platformAdapter);
    if (typeof global.indexedDB !== 'undefined' && global.indexedDB !== null) {
      return createIndexedDbStorageAdapter(global.indexedDB);
    }
    return createMemoryStorageAdapter();
  }

  /* ==================== 3. AI SECURITY MANAGER ==================== */
  function createSecurityManager(platformAdapter) {
    // Non-Android fallback keeps keys strictly in volatile JS memory (NEVER localStorage/IndexedDB)
    var sessionMemoryKeys = new Map();

    return {
      getSecurityLevel: function () {
        if (platformAdapter.hasAndroidBridge()) return 'android_keystore_aes256_gcm';
        if (platformAdapter.hasDesktopBridge()) return 'electron_safe_storage_contract';
        return 'session_memory_only';
      },
      validateBaseUrl: isValidHttpsBaseUrl,
      containsSecretLikeText: containsSecretLikeText,
      async setApiKey(providerId, rawKey) {
        var pid = cleanText(providerId, 32).toLowerCase();
        if (!SAFE_PROVIDER_RE.test(pid)) return { ok: false, code: 'INVALID_PROVIDER' };
        var key = String(rawKey == null ? '' : rawKey).trim();
        if (key.length < 8 || key.length > 512) return { ok: false, code: 'INVALID_KEY_LENGTH' };
        if (/\s/.test(key)) return { ok: false, code: 'INVALID_KEY_FORMAT' };

        if (platformAdapter.hasAndroidBridge()) {
          return safeJsonParse(platformAdapter.callAndroid('aiKeySet', pid, key), { ok: false, code: 'KEYSTORE_ERROR' });
        }
        if (platformAdapter.hasDesktopBridge()) {
          return await platformAdapter.callDesktop('ai:key:set', { providerId: pid, rawKey: key });
        }
        // Web/PWA: volatile memory only — honestly reports lack of hardware Keystore
        var hint = maskKeyHint(key);
        var now = Date.now();
        sessionMemoryKeys.set(pid, { keyHint: hint, updatedAt: now, key: key });
        return { ok: true, providerId: pid, hasKey: true, keyHint: hint, securityLevel: 'session_memory_only', updatedAt: now };
      },
      async getKeyStatus(providerId) {
        var pid = cleanText(providerId, 32).toLowerCase();
        if (!SAFE_PROVIDER_RE.test(pid)) return { ok: false, code: 'INVALID_PROVIDER' };
        if (platformAdapter.hasAndroidBridge()) {
          return safeJsonParse(platformAdapter.callAndroid('aiKeyStatus', pid), { ok: false, code: 'KEYSTORE_ERROR' });
        }
        if (platformAdapter.hasDesktopBridge()) {
          return await platformAdapter.callDesktop('ai:key:status', { providerId: pid });
        }
        var rec = sessionMemoryKeys.get(pid);
        return {
          ok: true,
          providerId: pid,
          hasKey: Boolean(rec),
          keyHint: rec ? rec.keyHint : '',
          securityLevel: 'session_memory_only',
          updatedAt: rec ? rec.updatedAt : 0
        };
      },
      async deleteApiKey(providerId) {
        var pid = cleanText(providerId, 32).toLowerCase();
        if (!SAFE_PROVIDER_RE.test(pid)) return { ok: false, code: 'INVALID_PROVIDER' };
        if (platformAdapter.hasAndroidBridge()) {
          return safeJsonParse(platformAdapter.callAndroid('aiKeyDelete', pid), { ok: false, code: 'KEYSTORE_ERROR' });
        }
        if (platformAdapter.hasDesktopBridge()) {
          return await platformAdapter.callDesktop('ai:key:delete', { providerId: pid });
        }
        sessionMemoryKeys.delete(pid);
        return { ok: true, providerId: pid, hasKey: false };
      },
      async clearAllKeys() {
        if (platformAdapter.hasAndroidBridge()) {
          return safeJsonParse(platformAdapter.callAndroid('aiKeyClearAll'), { ok: false, code: 'KEYSTORE_ERROR' });
        }
        if (platformAdapter.hasDesktopBridge()) {
          return await platformAdapter.callDesktop('ai:key:clearAll', {});
        }
        sessionMemoryKeys.clear();
        return { ok: true, cleared: true };
      }
    };
  }

  /* ==================== 4. CONVERSATION MANAGER ==================== */
  function createConversationManager(storage) {
    return {
      create: function (opts) { return storage.createConversation(opts || {}); },
      list: function (includeDeleted) { return storage.listConversations(Boolean(includeDeleted)); },
      rename: function (id, title) { return storage.renameConversation(id, title); },
      softDelete: function (id) { return storage.deleteConversation(id); },
      restore: function (id) { return storage.restoreConversation(id); },
      purge: function (id) { return storage.purgeConversation(id); },
      appendMessage: function (msg) { return storage.appendMessage(msg); },
      getMessages: function (conversationId, limit) { return storage.listMessages(conversationId, limit || 100); }
    };
  }

  /* ==================== 5. MEMORY MANAGER ==================== */
  function createMemoryManager(storage) {
    return {
      categories: ALLOWED_MEMORY_CATEGORIES.slice(),
      list: function (categoryFilter, activeOnly) {
        return storage.listMemories(categoryFilter || '', activeOnly !== false);
      },
      listAll: function (categoryFilter) {
        return storage.listMemories(categoryFilter || '', false);
      },
      save: function (entry) {
        var obj = entry || {};
        if (obj.consentGranted !== true) {
          return Promise.resolve({ ok: false, code: 'CONSENT_REQUIRED' });
        }
        return storage.upsertMemory(obj);
      },
      update: function (id, patch) {
        var obj = Object.assign({}, patch || {}, { id: id, consentGranted: true });
        return storage.upsertMemory(obj);
      },
      remove: function (id) {
        return storage.deleteMemory(id);
      }
    };
  }

  /* ==================== 6. EXAM DETAILS MANAGER ==================== */
  function buildExamDetailRecord(activeExam, metrics, options) {
    if (!activeExam || typeof activeExam !== 'object') return null;
    var opts = options || {};
    var count = Number.isInteger(Number(activeExam.count))
      ? Math.max(0, Math.min(MAX_EXAM_DETAIL_QUESTIONS, Number(activeExam.count)))
      : 0;
    var startNum = Number.isInteger(Number(activeExam.startNum)) && Number(activeExam.startNum) >= 1
      ? Number(activeExam.startNum) : 1;
    var ansMap = (activeExam.answers && typeof activeExam.answers === 'object') ? activeExam.answers : {};
    var keyMap = (activeExam.key && typeof activeExam.key === 'object') ? activeExam.key : {};
    var qTimes = (activeExam.qTimes && typeof activeExam.qTimes === 'object') ? activeExam.qTimes : {};
    var flags = (activeExam.flags && typeof activeExam.flags === 'object') ? activeExam.flags : {};
    var hardMarks = (activeExam.hardMarks && typeof activeExam.hardMarks === 'object') ? activeExam.hardMarks : {};
    var reasons = (activeExam.reasons && typeof activeExam.reasons === 'object') ? activeExam.reasons : {};

    var questions = [];
    var order = [];
    var missingQuestions = [];
    var deletedCount = 0;
    var answeredKeyCount = 0;

    for (var q = 1; q <= count; q++) {
      order.push(q);
      var rawU = ansMap[q];
      var userAns = (rawU === undefined || rawU === null || rawU === '' || rawU === 0) ? null : Number(rawU);
      var rawK = keyMap[q];
      var keyAns = (rawK === undefined || rawK === null || rawK === '') ? null : (rawK === 'deleted' ? 'deleted' : Number(rawK));
      var status = 'blank';
      if (keyAns === null) {
        status = 'missing_key';
        missingQuestions.push(q);
      } else if (keyAns === 'deleted') {
        status = 'deleted';
        deletedCount++;
      } else {
        answeredKeyCount++;
        if (userAns === null) status = 'blank';
        else if (userAns === keyAns) status = 'correct';
        else status = 'wrong';
      }
      var hasTime = qTimes[q] !== undefined && qTimes[q] !== null && Number.isFinite(Number(qTimes[q])) && Number(qTimes[q]) >= 0;
      questions.push({
        q: q,
        displayNum: startNum + q - 1,
        userAns: userAns,
        keyAns: keyAns,
        status: status,
        timeSec: hasTime ? Math.round(Number(qTimes[q])) : null,
        flagged: Boolean(flags[q]),
        hardLevel: hardMarks[q] === 'very' ? 'very' : (hardMarks[q] ? 'hard' : null),
        reason: (reasons[q] === 'k' || reasons[q] === 'c' || reasons[q] === 't') ? reasons[q] : null
      });
    }

    var keyComplete = count > 0 && missingQuestions.length === 0;
    var now = Number(opts.capturedAt) > 0 ? Number(opts.capturedAt) : Date.now();
    return {
      schemaVersion: 1,
      examId: cleanText(opts.examId || activeExam.id || '', 80),
      title: cleanText(activeExam.title || '', 120),
      catId: Number.isFinite(Number(activeExam.catId)) ? Number(activeExam.catId) : 0,
      startNum: startNum,
      count: count,
      negMarking: Boolean(activeExam.negMarking),
      elapsedSec: Math.max(0, Math.round(Number(activeExam.elapsedSec) || 0)),
      avgQSec: metrics && Number.isFinite(Number(metrics.avgQSec)) ? Math.round(Number(metrics.avgQSec)) : 0,
      keyStatus: {
        complete: keyComplete,
        totalCount: count,
        answeredKeyCount: answeredKeyCount,
        deletedCount: deletedCount,
        missingKeyCount: missingQuestions.length,
        missingQuestions: missingQuestions
      },
      order: order,
      questions: questions,
      capturedAt: now
    };
  }

  function createExamDetailsManager(storage) {
    return {
      buildRecord: buildExamDetailRecord,
      async saveSafely(examId, activeExam, metrics) {
        try {
          if (!examId || !SAFE_ID_RE.test(String(examId))) return { ok: false, code: 'INVALID_EXAM_ID' };
          var record = buildExamDetailRecord(activeExam, metrics, { examId: examId });
          if (!record) return { ok: false, code: 'EMPTY_EXAM' };
          return await storage.putExamDetail(String(examId), record);
        } catch (e) {
          return { ok: false, code: 'EXAM_DETAIL_SAVE_FAILED' };
        }
      },
      async get(examId) {
        try {
          return await storage.getExamDetail(String(examId || ''));
        } catch (e) {
          return { ok: false, found: false, detailsStatus: 'unavailable_legacy' };
        }
      },
      async annotateExamSummary(summary) {
        if (!summary || typeof summary !== 'object') return null;
        var res = await this.get(summary.id);
        if (!res || !res.found || !res.detail) {
          return {
            summary: summary,
            hasDetails: false,
            detailsStatus: 'unavailable_legacy',
            detail: null
          };
        }
        return {
          summary: summary,
          hasDetails: true,
          detailsStatus: res.detail.keyStatus && res.detail.keyStatus.complete ? 'complete' : 'incomplete_key',
          detail: res.detail
        };
      }
    };
  }

  /* ==================== 7. AI PLAN MANAGER (SAFE VALIDATION + UNDO) ==================== */
  function isValidCalendarDate(dateStr) {
    if (!SAFE_DATE_RE.test(dateStr)) return false;
    var p = dateStr.split('-').map(Number);
    var d = new Date(p[0], p[1] - 1, p[2]);
    return d.getFullYear() === p[0] && (d.getMonth() + 1) === p[1] && d.getDate() === p[2];
  }

  function normalizeClockStr(raw) {
    var s = cleanText(raw, 8).trim();
    var m = s.match(/^(\d{1,2}):(\d{1,2})$/);
    if (!m) return '';
    var hh = Number(m[1]);
    var mm = Number(m[2]);
    if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
    return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
  }

  function normalizePriorityValue(raw) {
    var s = cleanText(raw || '', 24).toLowerCase();
    if (!s || s === 'medium' || s === 'normal' || s === 'متوسط' || s === 'عادی') return 'medium';
    if (s === 'high' || s === 'urgent' || s === 'بالا' || s === 'زیاد' || s === 'فوری') return 'high';
    if (s === 'low' || s === 'کم' || s === 'پایین') return 'low';
    return 'medium';
  }

  function validateProposedTasks(rawTasks, allowedCatIds) {
    if (!Array.isArray(rawTasks)) return { ok: false, code: 'INVALID_LIST', tasks: [], errors: ['proposedTasks must be an array'] };
    if (rawTasks.length > MAX_PLAN_BATCH_TASKS) {
      return { ok: false, code: 'TOO_MANY_TASKS', tasks: [], errors: ['Too many tasks in a single batch'] };
    }
    var catSet = Array.isArray(allowedCatIds) ? new Set(allowedCatIds.map(Number)) : null;
    var valid = [];
    var errors = [];
    for (var i = 0; i < rawTasks.length; i++) {
      var t = rawTasks[i];
      if (!t || typeof t !== 'object' || Array.isArray(t)) {
        errors.push('task[' + i + '] is not an object');
        continue;
      }
      var title = cleanText(t.title, 100);
      if (!title) { errors.push('task[' + i + '] missing title'); continue; }
      var topic = cleanText(t.topic || '', 120);
      var desc = cleanText(t.desc || '', 300);
      if (containsSecretLikeText(title) || containsSecretLikeText(topic) || containsSecretLikeText(desc)) {
        errors.push('task[' + i + '] rejected sensitive text');
        continue;
      }
      var date = cleanText(t.date, 16);
      if (!isValidCalendarDate(date)) { errors.push('task[' + i + '] invalid date'); continue; }
      var from = normalizeClockStr(t.from || '15:00');
      var to = normalizeClockStr(t.to || '');
      if (!to && from && Number.isFinite(Number(t.durationMin)) && Number(t.durationMin) > 0) {
        var fp = from.split(':').map(Number);
        var endTotal = fp[0] * 60 + fp[1] + Math.round(Number(t.durationMin));
        if (endTotal <= 23 * 60 + 59) {
          to = String(Math.floor(endTotal / 60)).padStart(2, '0') + ':' + String(endTotal % 60).padStart(2, '0');
        }
      }
      if (!to) to = normalizeClockStr('16:00');
      if (!SAFE_TIME_RE.test(from) || !SAFE_TIME_RE.test(to) || from >= to) {
        errors.push('task[' + i + '] invalid time range');
        continue;
      }
      var actType = cleanText(t.actType || 'study', 16).toLowerCase();
      if (ALLOWED_ACT_TYPES.indexOf(actType) < 0) actType = 'study';
      var mode = ALLOWED_TASK_MODES.indexOf(t.mode) >= 0 ? t.mode : 'time';
      var catId = Number(t.catId || 0);
      if (!Number.isFinite(catId) || catId < 0) catId = 0;
      if (catSet && catId !== 0 && !catSet.has(catId)) catId = 0;
      var testCount = Math.max(0, Math.min(2000, Math.round(Number(t.testCount) || 0)));
      var priority = ALLOWED_PRIORITIES.indexOf(t.priority) >= 0 ? t.priority : normalizePriorityValue(t.priority);
      valid.push({
        title: title,
        topic: topic,
        desc: desc,
        date: date,
        from: from,
        to: to,
        actType: actType,
        mode: mode,
        catId: catId,
        priority: priority,
        testCount: testCount,
        repeatWeekly: Boolean(t.repeatWeekly)
      });
    }
    return {
      ok: errors.length === 0 && valid.length > 0,
      code: errors.length === 0 ? (valid.length ? 'OK' : 'EMPTY') : 'VALIDATION_FAILED',
      tasks: valid,
      errors: errors
    };
  }

  function createPlanManager(storage) {
    return {
      validateTasks: validateProposedTasks,
      listBatches: function (limit) { return storage.listPlanBatches(limit || 50); },
      async proposeBatch(opts, allowedCatIds) {
        var o = opts || {};
        var check = validateProposedTasks(o.proposedTasks, allowedCatIds);
        if (!check.ok) return { ok: false, code: check.code, errors: check.errors };
        return await storage.savePlanBatch({
          id: o.id,
          conversationId: o.conversationId || '',
          title: cleanText(o.title || 'برنامه پیشنهادی AI', 120),
          status: 'proposed',
          proposedTasks: check.tasks,
          appliedTaskIds: [],
          previousTasksSnapshot: []
        });
      },
      markApplied: function (batchId, appliedTaskIds, previousSnapshot) {
        return storage.updatePlanBatchStatus(batchId, 'applied', appliedTaskIds || [], previousSnapshot || []);
      },
      markUndone: function (batchId) {
        return storage.updatePlanBatchStatus(batchId, 'undone', null, null);
      },
      markRejected: function (batchId) {
        return storage.updatePlanBatchStatus(batchId, 'rejected', null, null);
      }
    };
  }

  /* ==================== 8. AI CONTEXT BUILDER ==================== */
  function createContextBuilder(getHostHooks, memoryManager, examDetailsManager) {
    return {
      async buildContext(options) {
        var opts = options || {};
        var hooks = getHostHooks() || {};
        var profile = typeof hooks.readProfile === 'function' ? hooks.readProfile() : null;
        var isPrivate = Boolean(profile && profile.isPrivate);
        // Privacy setting always forces PII redaction regardless of caller override
        var redactPii = isPrivate || opts.redactPii !== false;
        var maxChars = Math.max(1000, Math.min(24000, Number(opts.maxChars) || 8000));

        var includeStudy = opts.includeStudy !== false;
        var includeSchedule = opts.includeSchedule !== false;
        var includeExams = opts.includeExams !== false;
        var includeMemories = opts.includeMemories !== false;
        var includeSubjectPerformance = opts.includeSubjectPerformance === true;
        var includeFlashcards = opts.includeFlashcards === true;
        var includeNotes = opts.includeNotes === true;

        var study = (includeStudy && typeof hooks.readStudySummary === 'function') ? hooks.readStudySummary() : null;
        var rawSchedule = (includeSchedule && typeof hooks.readWeeklySchedule === 'function') ? hooks.readWeeklySchedule(opts.scheduleOptions) : null;
        var schedule = null;
        if (rawSchedule && typeof rawSchedule === 'object') {
          var rawTasks = Array.isArray(rawSchedule.tasks) ? rawSchedule.tasks : [];
          schedule = {
            weekDays: Array.isArray(rawSchedule.weekDays) ? rawSchedule.weekDays : [],
            tasks: rawTasks.filter(function (t) { return t && !t.excludeFromStats; }).map(function (t) {
              if (!t.excludeFromStudyTime) return t;
              return Object.assign({}, t, { excludeFromStudyTime: true });
            })
          };
        }

        var rawExams = (includeExams && typeof hooks.readExamHistory === 'function') ? hooks.readExamHistory() : [];
        var memRes = includeMemories ? await memoryManager.list('', true) : { memories: [] };
        var memories = memRes && Array.isArray(memRes.memories)
          ? memRes.memories.map(function (m) {
              return { category: m.category, key: m.memoryKey, content: m.content };
            })
          : [];

        var exams = [];
        if (includeExams) {
          var limit = Math.max(1, Math.min(30, Number(opts.maxExams) || 12));
          for (var i = 0; i < Math.min(rawExams.length, limit); i++) {
            var ex = rawExams[i];
            if (!ex) continue;
            var hasDet = examDetailsManager ? (await examDetailsManager.get(ex.id)).found : false;
            exams.push({
              id: ex.id,
              title: cleanText(ex.title || '', 80),
              catId: Number(ex.catId || 0),
              ts: Number(ex.ts || 0),
              count: Number(ex.count || 0),
              correct: Number(ex.correct || 0),
              wrong: Number(ex.wrong || 0),
              blank: Number(ex.blank || 0),
              deleted: Number(ex.deleted || 0),
              missingKey: Number(ex.missingKey || 0),
              incompleteKey: Boolean(ex.incompleteKey || Number(ex.missingKey || 0) > 0),
              // Never surface a misleading numeric score for an incomplete key
              percent: (ex.incompleteKey || Number(ex.missingKey || 0) > 0) ? null : ex.percent,
              elapsedSec: Number(ex.elapsedSec || 0),
              avgQSec: Number(ex.avgQSec || 0),
              detailsStatus: hasDet ? 'available' : 'unavailable_legacy'
            });
          }
        }

        var safeProfile = null;
        if (profile && !redactPii) {
          safeProfile = {
            displayName: profile.displayName || '',
            goal: profile.goal || '',
            examGoalName: profile.examGoalName || '',
            examDate: profile.examDate || '',
            dailyGoalHours: Number(profile.dailyGoalHours || 0)
          };
        } else if (profile) {
          safeProfile = {
            goal: profile.goal || '',
            examGoalName: profile.examGoalName || '',
            dailyGoalHours: Number(profile.dailyGoalHours || 0)
          };
        }

        var payload = {
          generatedAt: Date.now(),
          redactPii: redactPii,
          profile: safeProfile,
          study: study,
          schedule: schedule,
          exams: exams,
          memories: memories
        };

        if (includeSubjectPerformance && typeof hooks.readSubjectPerformance === 'function') {
          payload.subjectPerformance = hooks.readSubjectPerformance(opts);
        }
        if (includeFlashcards && typeof hooks.readFlashcardsSummary === 'function') {
          var maxCards = Math.max(1, Math.min(30, Number(opts.maxFlashcards) || 10));
          payload.flashcards = hooks.readFlashcardsSummary({ limit: maxCards, subjectId: opts.subjectId });
        }
        if (includeNotes && typeof hooks.readNotesSummary === 'function') {
          var maxNotes = Math.max(1, Math.min(20, Number(opts.maxNotes) || 8));
          payload.notes = hooks.readNotesSummary({ limit: maxNotes, subjectId: opts.subjectId });
        }

        var serialized = JSON.stringify(payload);
        if (serialized.length > maxChars) {
          if (payload.notes) payload.notes = payload.notes.slice(0, Math.min(3, payload.notes.length));
          if (payload.flashcards) payload.flashcards = payload.flashcards.slice(0, Math.min(4, payload.flashcards.length));
          payload.exams = payload.exams.slice(0, Math.min(5, payload.exams.length));
          payload.truncated = true;
          serialized = JSON.stringify(payload);
        }
        return { ok: true, approxTokens: Math.ceil(serialized.length / 4), context: payload };
      }
    };
  }

  /* ==================== 9. AI PROVIDER REGISTRY (INTERFACE ONLY) ==================== */
  function createProviderRegistry() {
    var providers = new Map();
    return {
      register: function (adapter) {
        if (!adapter || !SAFE_PROVIDER_RE.test(String(adapter.id || ''))) {
          return { ok: false, code: 'INVALID_PROVIDER' };
        }
        if (adapter.kind !== 'external_api' && adapter.kind !== 'local') {
          return { ok: false, code: 'INVALID_PROVIDER_KIND' };
        }
        if (typeof adapter.isAvailable !== 'function' || typeof adapter.sendMessage !== 'function') {
          return { ok: false, code: 'INVALID_PROVIDER_INTERFACE' };
        }
        providers.set(adapter.id, adapter);
        return { ok: true, id: adapter.id };
      },
      unregister: function (id) { return providers.delete(String(id || '')); },
      get: function (id) { return providers.get(String(id || '')) || null; },
      list: function () {
        return Array.from(providers.values()).map(function (p) {
          return {
            id: p.id,
            kind: p.kind,
            label: p.label || p.id,
            capabilities: p.capabilities || {}
          };
        });
      }
    };
  }

  /* ==================== 10. SAFE HOST GATEWAY ==================== */
  function createSafeHostGateway(getHostHooks, planManager, contextBuilder) {
    return {
      readProfile: function () {
        var hooks = getHostHooks();
        return (hooks && typeof hooks.readProfile === 'function') ? hooks.readProfile() : null;
      },
      readCategories: function () {
        var hooks = getHostHooks();
        return (hooks && typeof hooks.readCategories === 'function') ? hooks.readCategories() : [];
      },
      readStudySummary: function (opts) {
        var hooks = getHostHooks();
        return (hooks && typeof hooks.readStudySummary === 'function') ? hooks.readStudySummary(opts) : null;
      },
      readExamHistory: function (opts) {
        var hooks = getHostHooks();
        return (hooks && typeof hooks.readExamHistory === 'function') ? hooks.readExamHistory(opts) : [];
      },
      readWeeklySchedule: function (opts) {
        var hooks = getHostHooks();
        return (hooks && typeof hooks.readWeeklySchedule === 'function') ? hooks.readWeeklySchedule(opts) : null;
      },
      readScheduleRange: function (startDate, endDate) {
        var hooks = getHostHooks();
        return (hooks && typeof hooks.readScheduleRange === 'function') ? hooks.readScheduleRange(startDate, endDate) : null;
      },
      readPlanningState: function () {
        var hooks = getHostHooks();
        return (hooks && typeof hooks.readPlanningState === 'function') ? hooks.readPlanningState() : null;
      },
      readSubjectPerformance: function (opts) {
        var hooks = getHostHooks();
        return (hooks && typeof hooks.readSubjectPerformance === 'function') ? hooks.readSubjectPerformance(opts) : [];
      },
      readFlashcardsSummary: function (opts) {
        var hooks = getHostHooks();
        return (hooks && typeof hooks.readFlashcardsSummary === 'function') ? hooks.readFlashcardsSummary(opts) : [];
      },
      readNotesSummary: function (opts) {
        var hooks = getHostHooks();
        return (hooks && typeof hooks.readNotesSummary === 'function') ? hooks.readNotesSummary(opts) : [];
      },
      buildReportData: function (opts) {
        return contextBuilder.buildContext(opts);
      },
      proposePlanBatch: function (batchInput) {
        var hooks = getHostHooks();
        var catIds = (hooks && typeof hooks.readCategoryIds === 'function') ? hooks.readCategoryIds() : null;
        return planManager.proposeBatch(batchInput, catIds);
      },
      async editProposedPlanBatch(batchId, updatedTasks) {
        var hooks = getHostHooks();
        var catIds = (hooks && typeof hooks.readCategoryIds === 'function') ? hooks.readCategoryIds() : null;
        var listRes = await planManager.listBatches(200);
        var batch = (listRes.batches || []).find(function (b) { return b.id === batchId; });
        if (!batch) return { ok: false, code: 'NOT_FOUND' };
        if (batch.status !== 'proposed') return { ok: false, code: 'INVALID_BATCH_STATE' };
        var check = planManager.validateTasks(updatedTasks, catIds);
        if (!check.ok) return { ok: false, code: check.code, errors: check.errors };
        return await planManager.proposeBatch({
          id: batch.id,
          conversationId: batch.conversationId,
          title: batch.title,
          proposedTasks: check.tasks
        }, catIds);
      },
      async rejectPlanBatch(batchId) {
        var listRes = await planManager.listBatches(200);
        var batch = (listRes.batches || []).find(function (b) { return b.id === batchId; });
        if (!batch) return { ok: false, code: 'NOT_FOUND' };
        if (batch.status !== 'proposed') return { ok: false, code: 'INVALID_BATCH_STATE' };
        return await planManager.markRejected(batchId);
      },
      async applyApprovedPlanBatch(batchId, userApproved, opts) {
        if (userApproved !== true) return { ok: false, code: 'USER_CONFIRMATION_REQUIRED' };
        var hooks = getHostHooks();
        var listRes = await planManager.listBatches(200);
        var batch = (listRes.batches || []).find(function (b) { return b.id === batchId; });
        if (!batch) return { ok: false, code: 'NOT_FOUND' };
        if (batch.status !== 'proposed') return { ok: false, code: 'INVALID_BATCH_STATE' };
        var replaceExisting = Boolean(opts && opts.replaceExisting === true);
        var res;
        if (replaceExisting) {
          if (!hooks || typeof hooks.replaceTasksForDates !== 'function') {
            return { ok: false, code: 'HOST_REPLACE_UNAVAILABLE' };
          }
          var targetDates = Array.from(new Set((batch.proposedTasks || []).map(function (t) { return t.date; }).filter(Boolean)));
          res = await hooks.replaceTasksForDates(targetDates, batch.proposedTasks);
        } else {
          if (!hooks || typeof hooks.applyTasks !== 'function') return { ok: false, code: 'HOST_WRITE_UNAVAILABLE' };
          res = await hooks.applyTasks(batch.proposedTasks);
        }
        if (!res || !res.ok) return { ok: false, code: 'APPLY_FAILED' };
        await planManager.markApplied(batchId, res.appliedTaskIds || [], res.previousSnapshot || []);
        return {
          ok: true,
          batchId: batchId,
          mode: replaceExisting ? 'replace' : 'add',
          appliedTaskIds: res.appliedTaskIds || [],
          replacedCount: Array.isArray(res.previousSnapshot) ? res.previousSnapshot.length : 0
        };
      },
      async undoPlanBatch(batchId, userApproved) {
        if (userApproved !== true) return { ok: false, code: 'USER_CONFIRMATION_REQUIRED' };
        var hooks = getHostHooks();
        if (!hooks) return { ok: false, code: 'HOST_UNDO_UNAVAILABLE' };
        var listRes = await planManager.listBatches(200);
        var batch = (listRes.batches || []).find(function (b) { return b.id === batchId; });
        if (!batch) return { ok: false, code: 'NOT_FOUND' };
        if (batch.status !== 'applied') return { ok: false, code: 'INVALID_BATCH_STATE' };
        var hadSnapshot = Array.isArray(batch.previousTasksSnapshot) && batch.previousTasksSnapshot.length > 0;
        var res;
        if (hadSnapshot && typeof hooks.restoreTasksSnapshot === 'function') {
          res = await hooks.restoreTasksSnapshot(batch.previousTasksSnapshot, batch.appliedTaskIds || []);
        } else if (typeof hooks.removeTasksByIds === 'function') {
          res = await hooks.removeTasksByIds(batch.appliedTaskIds || []);
        } else {
          return { ok: false, code: 'HOST_UNDO_UNAVAILABLE' };
        }
        if (!res || !res.ok) return { ok: false, code: 'UNDO_FAILED' };
        await planManager.markUndone(batchId);
        return {
          ok: true,
          batchId: batchId,
          undoneCount: (batch.appliedTaskIds || []).length,
          restoredCount: hadSnapshot ? batch.previousTasksSnapshot.length : 0
        };
      }
    };
  }

  /* ==================== FACTORY ==================== */
  function createSmartAiCore(options) {
    var opts = options || {};
    var hostHooks = null;
    var platform = createPlatformAdapter(opts.env);
    var storage = createStorageAdapter(platform, opts.storageAdapter);
    var security = createSecurityManager(platform);
    var conversations = createConversationManager(storage);
    var memory = createMemoryManager(storage);
    var examDetails = createExamDetailsManager(storage);
    var plans = createPlanManager(storage);
    var context = createContextBuilder(function () { return hostHooks; }, memory, examDetails);
    var providers = createProviderRegistry();
    var gateway = createSafeHostGateway(function () { return hostHooks; }, plans, context);

    return {
      version: '1.0.0-infra',
      constants: {
        IDB_NAME: IDB_NAME,
        IDB_VERSION: IDB_VERSION,
        ALLOWED_MEMORY_CATEGORIES: ALLOWED_MEMORY_CATEGORIES.slice(),
        ALLOWED_ROLES: ALLOWED_ROLES.slice(),
        ALLOWED_PLAN_STATUSES: ALLOWED_PLAN_STATUSES.slice()
      },
      platform: platform,
      storage: storage,
      security: security,
      conversations: conversations,
      memory: memory,
      examDetails: examDetails,
      plans: plans,
      context: context,
      providers: providers,
      gateway: gateway,
      bindHost: function (hooks) {
        hostHooks = hooks && typeof hooks === 'object' ? hooks : null;
      },
      getStatus: function () { return storage.getStatus(); },
      deleteAllAiData: function () { return storage.deleteAllAiData(); },
      preferences: {
        get: function (key) { return storage.getPreference(key); },
        set: function (key, value) { return storage.setPreference(key, value); }
      }
    };
  }

  var defaultInstance = createSmartAiCore({});
  var exported = {
    SMART_AI: defaultInstance,
    createSmartAiCore: createSmartAiCore,
    createMemoryStorageAdapter: createMemoryStorageAdapter,
    createIndexedDbStorageAdapter: createIndexedDbStorageAdapter,
    createAndroidStorageAdapter: createAndroidStorageAdapter,
    createDesktopStorageAdapter: createDesktopStorageAdapter,
    createPlatformAdapter: createPlatformAdapter,
    buildExamDetailRecord: buildExamDetailRecord,
    validateProposedTasks: validateProposedTasks,
    isValidHttpsBaseUrl: isValidHttpsBaseUrl,
    containsSecretLikeText: containsSecretLikeText
  };

  global.SMART_AI = defaultInstance;
  global.SMART_AI_MODULE = exported;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
