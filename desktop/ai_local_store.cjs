'use strict';

/**
 * Isolated Electron local storage for Smart AI Assistant (Phase 1).
 *
 * - Stores AI data strictly inside `<userData>/smart_ai/ai_store.json`,
 *   completely separated from renderer localStorage and `sts_v5_db`.
 * - Stores external API keys strictly inside `<userData>/smart_ai/ai_keys.json`
 *   encrypted via Electron `safeStorage`. If OS encryption is unavailable,
 *   writes fail closed with `ENCRYPTION_UNAVAILABLE` (never plaintext).
 * - Never exposes raw API keys over IPC to the renderer.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SAFE_ID_RE = /^[A-Za-z0-9_.-]{2,80}$/;
const SAFE_PROVIDER_RE = /^[a-z0-9_-]{2,32}$/;
const SAFE_PREF_KEY_RE = /^[A-Za-z0-9_.-]{2,64}$/;
const ALLOWED_ROLES = new Set(['user', 'assistant', 'system', 'tool']);
const ALLOWED_MEMORY_CATEGORIES = new Set([
  'study_goal',
  'free_hours',
  'schedule_pref',
  'favorite_subject',
  'subject_priority',
  'study_method',
  'time_constraint',
  'short_term_goal',
  'long_term_goal'
]);
const ALLOWED_PLAN_STATUSES = new Set(['proposed', 'applied', 'undone', 'rejected', 'failed']);
const SECRET_LIKE_RE = /(sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\s+[A-Za-z0-9._-]{20,})/i;
const SENSITIVE_KEY_RE = /(apikey|api_key|secret|password|token|authorization|private_key)/i;

const MAX_MESSAGE_CHARS = 32000;
const MAX_MEMORY_CHARS = 2000;
const MAX_EXAM_DETAIL_BYTES = 512 * 1024;
const MAX_STORE_JSON_BYTES = 16 * 1024 * 1024;

function cleanText(val, maxLen) {
  return String(val == null ? '' : val).trim().slice(0, maxLen);
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
}

function containsSecretLikeText(text) {
  return typeof text === 'string' && SECRET_LIKE_RE.test(text);
}

function maskKeyHint(rawKey) {
  const k = String(rawKey || '').trim();
  if (k.length < 12) return '••••';
  return '••••' + k.slice(-4);
}

function emptyStoreData() {
  return {
    schemaVersion: 1,
    conversations: {},
    messages: {},
    memories: {},
    planBatches: {},
    preferences: {},
    examDetails: {}
  };
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const serialized = JSON.stringify(data, null, 2);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_STORE_JSON_BYTES) {
    throw new Error('STORE_SIZE_LIMIT_EXCEEDED');
  }
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function isValidStoreShape(parsed) {
  return Boolean(
    isPlainObject(parsed) &&
    isPlainObject(parsed.conversations) &&
    isPlainObject(parsed.messages) &&
    isPlainObject(parsed.memories) &&
    isPlainObject(parsed.planBatches) &&
    isPlainObject(parsed.preferences) &&
    isPlainObject(parsed.examDetails)
  );
}

function normalizeStoreShape(raw) {
  return {
    schemaVersion: 1,
    conversations: isPlainObject(raw && raw.conversations) ? raw.conversations : {},
    messages: isPlainObject(raw && raw.messages) ? raw.messages : {},
    memories: isPlainObject(raw && raw.memories) ? raw.memories : {},
    planBatches: isPlainObject(raw && raw.planBatches) ? raw.planBatches : {},
    preferences: isPlainObject(raw && raw.preferences) ? raw.preferences : {},
    examDetails: isPlainObject(raw && raw.examDetails) ? raw.examDetails : {}
  };
}

function safeReadValidatedStore(filePath) {
  try {
    if (!fs.existsSync(filePath)) return { ok: false, missing: true };
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw || !raw.trim()) return { ok: false, corrupt: true };
    const parsed = JSON.parse(raw);
    if (!isValidStoreShape(parsed)) return { ok: false, corrupt: true };
    return { ok: true, data: normalizeStoreShape(parsed) };
  } catch {
    return { ok: false, corrupt: true };
  }
}

function safeReadJson(filePath, fallbackFactory) {
  try {
    if (!fs.existsSync(filePath)) return fallbackFactory();
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw || !raw.trim()) return fallbackFactory();
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : fallbackFactory();
  } catch {
    return fallbackFactory();
  }
}

function createDesktopAiStore(options) {
  const opts = options || {};
  if (!opts.userDataDir || typeof opts.userDataDir !== 'string') {
    throw new Error('userDataDir is required');
  }
  const baseDir = path.join(opts.userDataDir, 'smart_ai');
  const storePath = path.join(baseDir, 'ai_store.json');
  const storeLastGoodPath = path.join(baseDir, 'ai_store.last_good.json');
  const keysPath = path.join(baseDir, 'ai_keys.json');
  const safeStorage = opts.safeStorage || null;
  let lastRecoveryInfo = null;

  function preserveCorruptFile(corruptSrcPath) {
    try {
      if (!fs.existsSync(corruptSrcPath)) return '';
      const dest = path.join(baseDir, `ai_store.corrupt.${Date.now()}.json`);
      fs.copyFileSync(corruptSrcPath, dest);
      return dest;
    } catch {
      return '';
    }
  }

  function loadStore() {
    const primary = safeReadValidatedStore(storePath);
    if (primary.ok) return primary.data;
    if (primary.corrupt) {
      const backupFile = preserveCorruptFile(storePath);
      const recovered = safeReadValidatedStore(storeLastGoodPath);
      if (recovered.ok) {
        lastRecoveryInfo = {
          recoveredAt: Date.now(),
          corruptBackupPath: backupFile,
          source: 'last_good'
        };
        atomicWriteJson(storePath, recovered.data);
        return recovered.data;
      }
    }
    return emptyStoreData();
  }

  function saveStore(data) {
    const normalized = normalizeStoreShape(data);
    if (!isValidStoreShape(normalized)) {
      throw new Error('INVALID_STORE_SHAPE');
    }
    atomicWriteJson(storePath, normalized);
    atomicWriteJson(storeLastGoodPath, normalized);
  }

  function isEncryptionAvailable() {
    try {
      return Boolean(
        safeStorage &&
        typeof safeStorage.isEncryptionAvailable === 'function' &&
        safeStorage.isEncryptionAvailable() === true &&
        typeof safeStorage.encryptString === 'function' &&
        typeof safeStorage.decryptString === 'function'
      );
    } catch {
      return false;
    }
  }

  function loadKeys() {
    const raw = safeReadJson(keysPath, () => ({ schemaVersion: 1, keys: {} }));
    return {
      schemaVersion: 1,
      keys: (raw.keys && typeof raw.keys === 'object' && !Array.isArray(raw.keys)) ? raw.keys : {}
    };
  }

  function saveKeys(data) {
    atomicWriteJson(keysPath, data);
  }

  function handle(channel, payload) {
    const p = (payload && typeof payload === 'object' && !Array.isArray(payload)) ? payload : {};
    switch (channel) {
      case 'ai:storage:status': {
        const s = loadStore();
        return {
          ok: true,
          backend: 'electron_userdata_store',
          keyVaultLevel: isEncryptionAvailable() ? 'electron_safe_storage_os' : 'encryption_unavailable',
          encryptionAvailable: isEncryptionAvailable(),
          conversations: Object.keys(s.conversations).length,
          messages: Object.keys(s.messages).length,
          memories: Object.keys(s.memories).length,
          planBatches: Object.keys(s.planBatches).length,
          preferences: Object.keys(s.preferences).length,
          examDetails: Object.keys(s.examDetails).length,
          recoveredFromLastGood: Boolean(lastRecoveryInfo)
        };
      }
      case 'ai:storage:wipe': {
        const s = loadStore();
        // Keep exam_details intact (belongs to user exam records), clear only AI assistant tables
        s.conversations = {};
        s.messages = {};
        s.memories = {};
        s.planBatches = {};
        s.preferences = {};
        saveStore(s);
        return { ok: true, cleared: true };
      }
      case 'ai:conv:create': {
        const s = loadStore();
        const id = cleanText(p.id, 80) || makeId('aic');
        if (!SAFE_ID_RE.test(id)) return { ok: false, code: 'INVALID_ID' };
        if (Object.prototype.hasOwnProperty.call(s.conversations, id)) return { ok: false, code: 'DUPLICATE_ID' };
        const title = cleanText(p.title || 'گفتگوی جدید', 120) || 'گفتگوی جدید';
        const summary = cleanText(p.summary || '', 1000);
        if (containsSecretLikeText(title) || containsSecretLikeText(summary)) return { ok: false, code: 'SECRET_REJECTED' };
        const now = Date.now();
        const conv = {
          id,
          title,
          provider: cleanText(p.provider || '', 48),
          modelId: cleanText(p.modelId || '', 96),
          summary,
          isArchived: false,
          isDeleted: false,
          deletedAt: 0,
          createdAt: now,
          updatedAt: now
        };
        s.conversations[id] = conv;
        saveStore(s);
        return { ok: true, conversation: conv };
      }
      case 'ai:conv:list': {
        const s = loadStore();
        const includeDeleted = Boolean(p.includeDeleted);
        const list = Object.values(s.conversations)
          .filter(c => includeDeleted || !c.isDeleted)
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        return { ok: true, conversations: list };
      }
      case 'ai:conv:rename': {
        const s = loadStore();
        const id = cleanText(p.id, 80);
        const conv = s.conversations[id];
        if (!conv) return { ok: false, code: 'NOT_FOUND' };
        const title = cleanText(p.newTitle, 120);
        if (!title) return { ok: false, code: 'INVALID_TITLE' };
        if (containsSecretLikeText(title)) return { ok: false, code: 'SECRET_REJECTED' };
        conv.title = title;
        conv.updatedAt = Date.now();
        saveStore(s);
        return { ok: true, id, title, updatedAt: conv.updatedAt };
      }
      case 'ai:conv:delete': {
        const s = loadStore();
        const id = cleanText(p.id, 80);
        const conv = s.conversations[id];
        if (!conv) return { ok: false, code: 'NOT_FOUND' };
        const now = Date.now();
        conv.isDeleted = true;
        conv.deletedAt = now;
        conv.updatedAt = now;
        saveStore(s);
        return { ok: true, id, isDeleted: true, deletedAt: now };
      }
      case 'ai:conv:restore': {
        const s = loadStore();
        const id = cleanText(p.id, 80);
        const conv = s.conversations[id];
        if (!conv) return { ok: false, code: 'NOT_FOUND' };
        conv.isDeleted = false;
        conv.deletedAt = 0;
        conv.updatedAt = Date.now();
        saveStore(s);
        return { ok: true, id, isDeleted: false, updatedAt: conv.updatedAt };
      }
      case 'ai:conv:purge': {
        const s = loadStore();
        const id = cleanText(p.id, 80);
        if (!Object.prototype.hasOwnProperty.call(s.conversations, id)) return { ok: false, code: 'NOT_FOUND' };
        delete s.conversations[id];
        for (const msgId of Object.keys(s.messages)) {
          if (s.messages[msgId] && s.messages[msgId].conversationId === id) {
            delete s.messages[msgId];
          }
        }
        saveStore(s);
        return { ok: true, id, purged: true };
      }
      case 'ai:msg:append': {
        const s = loadStore();
        const convId = cleanText(p.conversationId, 80);
        const conv = s.conversations[convId];
        if (!conv) return { ok: false, code: 'NOT_FOUND' };
        const role = cleanText(p.role, 16).toLowerCase();
        if (!ALLOWED_ROLES.has(role)) return { ok: false, code: 'INVALID_ROLE' };
        const content = String(p.content == null ? '' : p.content);
        if (content.length > MAX_MESSAGE_CHARS) return { ok: false, code: 'TOO_LARGE' };
        if (containsSecretLikeText(content)) return { ok: false, code: 'SECRET_REJECTED' };
        const id = cleanText(p.id, 80) || makeId('aim');
        if (!SAFE_ID_RE.test(id)) return { ok: false, code: 'INVALID_ID' };
        if (Object.prototype.hasOwnProperty.call(s.messages, id)) return { ok: false, code: 'DUPLICATE_ID' };
        const now = Date.now();
        const msg = {
          id,
          conversationId: convId,
          role,
          content,
          provider: cleanText(p.provider || '', 48),
          modelId: cleanText(p.modelId || '', 96),
          metadata: (p.metadata && typeof p.metadata === 'object' && !Array.isArray(p.metadata)) ? p.metadata : {},
          createdAt: now,
          updatedAt: now
        };
        s.messages[id] = msg;
        conv.updatedAt = now;
        saveStore(s);
        return { ok: true, message: msg };
      }
      case 'ai:msg:list': {
        const s = loadStore();
        const convId = cleanText(p.conversationId, 80);
        const lim = Math.max(1, Math.min(500, Number(p.limit) || 100));
        const list = Object.values(s.messages)
          .filter(m => m && m.conversationId === convId)
          .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
          .slice(0, lim);
        return { ok: true, messages: list };
      }
      case 'ai:mem:upsert': {
        if (p.consentGranted !== true) return { ok: false, code: 'CONSENT_REQUIRED' };
        const category = cleanText(p.category, 40).toLowerCase();
        if (!ALLOWED_MEMORY_CATEGORIES.has(category)) return { ok: false, code: 'INVALID_CATEGORY' };
        const memoryKey = cleanText(p.memoryKey || '', 64);
        const content = cleanText(p.content || '', MAX_MEMORY_CHARS);
        if (!content) return { ok: false, code: 'INVALID_CONTENT' };
        if (containsSecretLikeText(content) || containsSecretLikeText(memoryKey) || SENSITIVE_KEY_RE.test(memoryKey)) {
          return { ok: false, code: 'SECRET_REJECTED' };
        }
        const id = cleanText(p.id, 80) || makeId('mem');
        if (!SAFE_ID_RE.test(id)) return { ok: false, code: 'INVALID_ID' };
        const s = loadStore();
        const prev = s.memories[id];
        const now = Date.now();
        const entry = {
          id,
          category,
          memoryKey,
          content,
          source: p.source === 'assistant_confirmed' ? 'assistant_confirmed' : 'user',
          consentGranted: true,
          isActive: p.isActive !== false,
          createdAt: prev ? prev.createdAt : now,
          updatedAt: now
        };
        s.memories[id] = entry;
        saveStore(s);
        return { ok: true, memory: entry };
      }
      case 'ai:mem:list': {
        const s = loadStore();
        const cat = cleanText(p.categoryFilter || '', 40).toLowerCase();
        const activeOnly = Boolean(p.activeOnly);
        const list = Object.values(s.memories)
          .filter(m => {
            if (!m) return false;
            if (cat && m.category !== cat) return false;
            if (activeOnly && !m.isActive) return false;
            return true;
          })
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        return { ok: true, memories: list };
      }
      case 'ai:mem:delete': {
        const s = loadStore();
        const id = cleanText(p.id, 80);
        if (!Object.prototype.hasOwnProperty.call(s.memories, id)) return { ok: false, code: 'NOT_FOUND' };
        delete s.memories[id];
        saveStore(s);
        return { ok: true, id, deleted: true };
      }
      case 'ai:plan:save': {
        const id = cleanText(p.id, 80) || makeId('aip');
        if (!SAFE_ID_RE.test(id)) return { ok: false, code: 'INVALID_ID' };
        const status = cleanText(p.status || 'proposed', 24).toLowerCase();
        if (!ALLOWED_PLAN_STATUSES.has(status)) return { ok: false, code: 'INVALID_STATUS' };
        const s = loadStore();
        const prev = s.planBatches[id];
        const now = Date.now();
        const batch = {
          id,
          conversationId: cleanText(p.conversationId || '', 80),
          title: cleanText(p.title || 'برنامه پیشنهادی AI', 120),
          status,
          proposedTasks: Array.isArray(p.proposedTasks) ? p.proposedTasks : [],
          appliedTaskIds: Array.isArray(p.appliedTaskIds) ? p.appliedTaskIds : [],
          previousTasksSnapshot: Array.isArray(p.previousTasksSnapshot) ? p.previousTasksSnapshot : [],
          appliedAt: Number(p.appliedAt || (status === 'applied' ? now : 0)),
          undoneAt: Number(p.undoneAt || (status === 'undone' ? now : 0)),
          createdAt: prev ? prev.createdAt : now,
          updatedAt: now
        };
        s.planBatches[id] = batch;
        saveStore(s);
        return { ok: true, batch };
      }
      case 'ai:plan:status': {
        const s = loadStore();
        const id = cleanText(p.id, 80);
        const batch = s.planBatches[id];
        if (!batch) return { ok: false, code: 'NOT_FOUND' };
        const status = cleanText(p.status, 24).toLowerCase();
        if (!ALLOWED_PLAN_STATUSES.has(status)) return { ok: false, code: 'INVALID_STATUS' };
        const now = Date.now();
        batch.status = status;
        batch.updatedAt = now;
        if (Array.isArray(p.appliedTaskIds)) batch.appliedTaskIds = p.appliedTaskIds;
        if (Array.isArray(p.previousSnapshot)) batch.previousTasksSnapshot = p.previousSnapshot;
        if (status === 'applied') batch.appliedAt = now;
        if (status === 'undone') batch.undoneAt = now;
        saveStore(s);
        return { ok: true, id, status, updatedAt: now };
      }
      case 'ai:plan:list': {
        const s = loadStore();
        const lim = Math.max(1, Math.min(200, Number(p.limit) || 50));
        const list = Object.values(s.planBatches)
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
          .slice(0, lim);
        return { ok: true, batches: list };
      }
      case 'ai:pref:set': {
        const key = String(p.key || '');
        if (!SAFE_PREF_KEY_RE.test(key)) return { ok: false, code: 'INVALID_KEY' };
        if (SENSITIVE_KEY_RE.test(key)) return { ok: false, code: 'SECRET_REJECTED' };
        const valueJson = JSON.stringify(p.value === undefined ? null : p.value);
        if (containsSecretLikeText(valueJson)) return { ok: false, code: 'SECRET_REJECTED' };
        const s = loadStore();
        const now = Date.now();
        s.preferences[key] = { key, valueJson, updatedAt: now };
        saveStore(s);
        return { ok: true, key, updatedAt: now };
      }
      case 'ai:pref:get': {
        const key = String(p.key || '');
        if (!SAFE_PREF_KEY_RE.test(key)) return { ok: false, code: 'INVALID_KEY' };
        const s = loadStore();
        const rec = s.preferences[key];
        if (!rec) return { ok: true, found: false, key };
        return { ok: true, found: true, key, valueJson: rec.valueJson, updatedAt: rec.updatedAt };
      }
      case 'ai:examDetail:put': {
        const examId = String(p.examId || '');
        if (!SAFE_ID_RE.test(examId)) return { ok: false, code: 'INVALID_EXAM_ID' };
        const detail = (p.detail && typeof p.detail === 'object' && !Array.isArray(p.detail)) ? p.detail : {};
        if (Buffer.byteLength(JSON.stringify(detail), 'utf8') > MAX_EXAM_DETAIL_BYTES) {
          return { ok: false, code: 'TOO_LARGE' };
        }
        const s = loadStore();
        const now = Date.now();
        s.examDetails[examId] = { examId, detail, updatedAt: now };
        saveStore(s);
        return { ok: true, examId, updatedAt: now };
      }
      case 'ai:examDetail:get': {
        const examId = String(p.examId || '');
        if (!SAFE_ID_RE.test(examId)) return { ok: false, code: 'INVALID_EXAM_ID' };
        const s = loadStore();
        const rec = s.examDetails[examId];
        if (!rec) return { ok: true, found: false, examId, detailsStatus: 'unavailable_legacy' };
        return { ok: true, found: true, examId, detail: rec.detail, updatedAt: rec.updatedAt };
      }
      case 'ai:examDetail:has': {
        const examId = String(p.examId || '');
        if (!SAFE_ID_RE.test(examId)) return { ok: true, has: false };
        const s = loadStore();
        return { ok: true, has: Object.prototype.hasOwnProperty.call(s.examDetails, examId) };
      }
      case 'ai:examDetail:delete': {
        const examId = String(p.examId || '');
        if (!SAFE_ID_RE.test(examId)) return { ok: false, code: 'INVALID_EXAM_ID' };
        const s = loadStore();
        const deleted = Object.prototype.hasOwnProperty.call(s.examDetails, examId);
        if (deleted) {
          delete s.examDetails[examId];
          saveStore(s);
        }
        return { ok: true, examId, deleted };
      }
      case 'ai:examDetail:listIds': {
        const s = loadStore();
        return { ok: true, ids: Object.keys(s.examDetails) };
      }
      case 'ai:key:set': {
        const pid = cleanText(p.providerId, 32).toLowerCase();
        if (!SAFE_PROVIDER_RE.test(pid)) return { ok: false, code: 'INVALID_PROVIDER' };
        const rawKey = String(p.rawKey == null ? '' : p.rawKey).trim();
        if (rawKey.length < 8 || rawKey.length > 512) return { ok: false, code: 'INVALID_KEY_LENGTH' };
        if (/\s/.test(rawKey)) return { ok: false, code: 'INVALID_KEY_FORMAT' };
        // Fail closed when OS encryption is unavailable — never store plaintext
        if (!isEncryptionAvailable()) {
          return { ok: false, code: 'ENCRYPTION_UNAVAILABLE', securityLevel: 'encryption_unavailable' };
        }
        const encrypted = safeStorage.encryptString(rawKey).toString('base64');
        const keyHint = maskKeyHint(rawKey);
        const now = Date.now();
        const kStore = loadKeys();
        kStore.keys[pid] = { encryptedBase64: encrypted, keyHint, updatedAt: now };
        saveKeys(kStore);
        return { ok: true, providerId: pid, hasKey: true, keyHint, securityLevel: 'electron_safe_storage_os', updatedAt: now };
      }
      case 'ai:key:status': {
        const pid = cleanText(p.providerId, 32).toLowerCase();
        if (!SAFE_PROVIDER_RE.test(pid)) return { ok: false, code: 'INVALID_PROVIDER' };
        const kStore = loadKeys();
        const rec = kStore.keys[pid];
        return {
          ok: true,
          providerId: pid,
          hasKey: Boolean(rec && rec.encryptedBase64),
          keyHint: rec ? String(rec.keyHint || '') : '',
          securityLevel: isEncryptionAvailable() ? 'electron_safe_storage_os' : 'encryption_unavailable',
          updatedAt: rec ? Number(rec.updatedAt || 0) : 0
        };
      }
      case 'ai:key:listConfigured': {
        const kStore = loadKeys();
        const providers = Object.keys(kStore.keys).map(pid => ({
          providerId: pid,
          hasKey: true,
          keyHint: String(kStore.keys[pid].keyHint || ''),
          updatedAt: Number(kStore.keys[pid].updatedAt || 0)
        }));
        return {
          ok: true,
          securityLevel: isEncryptionAvailable() ? 'electron_safe_storage_os' : 'encryption_unavailable',
          providers
        };
      }
      case 'ai:key:delete': {
        const pid = cleanText(p.providerId, 32).toLowerCase();
        if (!SAFE_PROVIDER_RE.test(pid)) return { ok: false, code: 'INVALID_PROVIDER' };
        const kStore = loadKeys();
        const deleted = Object.prototype.hasOwnProperty.call(kStore.keys, pid);
        if (deleted) {
          delete kStore.keys[pid];
          saveKeys(kStore);
        }
        return { ok: true, providerId: pid, hasKey: false, deleted };
      }
      case 'ai:key:clearAll': {
        saveKeys({ schemaVersion: 1, keys: {} });
        return { ok: true, cleared: true };
      }
      default:
        return { ok: false, code: 'UNKNOWN_CHANNEL' };
    }
  }

  /**
   * Main-process-only helper (NEVER exposed over IPC) for future Phase 2 native API calls.
   */
  function readApiKeyForMainProcessOnly(providerId) {
    const pid = cleanText(providerId, 32).toLowerCase();
    if (!SAFE_PROVIDER_RE.test(pid) || !isEncryptionAvailable()) return null;
    const kStore = loadKeys();
    const rec = kStore.keys[pid];
    if (!rec || !rec.encryptedBase64) return null;
    try {
      return safeStorage.decryptString(Buffer.from(rec.encryptedBase64, 'base64'));
    } catch {
      return null;
    }
  }

  return {
    baseDir,
    storePath,
    storeLastGoodPath,
    keysPath,
    handle,
    readApiKeyForMainProcessOnly,
    isEncryptionAvailable
  };
}

const ALLOWED_IPC_CHANNELS = Object.freeze([
  'ai:storage:status',
  'ai:storage:wipe',
  'ai:conv:create',
  'ai:conv:list',
  'ai:conv:rename',
  'ai:conv:delete',
  'ai:conv:restore',
  'ai:conv:purge',
  'ai:msg:append',
  'ai:msg:list',
  'ai:mem:upsert',
  'ai:mem:list',
  'ai:mem:delete',
  'ai:plan:save',
  'ai:plan:status',
  'ai:plan:list',
  'ai:pref:set',
  'ai:pref:get',
  'ai:examDetail:put',
  'ai:examDetail:get',
  'ai:examDetail:has',
  'ai:examDetail:delete',
  'ai:examDetail:listIds',
  'ai:key:set',
  'ai:key:status',
  'ai:key:listConfigured',
  'ai:key:delete',
  'ai:key:clearAll'
]);

module.exports = {
  createDesktopAiStore,
  ALLOWED_IPC_CHANNELS
};
