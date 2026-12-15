import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function createHarness(initialLocal = {}, options = {}) {
  const localMap = new Map(Object.entries(initialLocal));
  const nativeMap = new Map(Object.entries(options.initialNative || {}));
  let nativePutCount = 0;

  const html = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1])
    .filter(s => s.trim().length > 0);
  let appScript = scripts[scripts.length - 1];
  const lastIifeIdx = appScript.lastIndexOf('})();');
  appScript =
    appScript.slice(0, lastIifeIdx) +
    `\nwindow.__STS_DB_API = {
      isValidDbObject, safeParseValidDb, getDbTimestamp, isUnintendedEmptyDbOverwrite,
      readRawKV, loadDB, saveDB, flushDB, writeDbRawSafe, makeDefaultDB,
      getDB: () => DB,
      replaceDB: d => { DB = d; },
      getLastPersistedRaw: () => _lastPersistedRaw
    };\n` +
    appScript.slice(lastIifeIdx);

  const els = new Map();
  function makeClassList() {
    const s = new Set();
    return { add: (...c) => c.forEach(x => s.add(x)), remove: (...c) => c.forEach(x => s.delete(x)), toggle: (c, f) => (f === undefined ? (s.has(c) ? (s.delete(c), false) : (s.add(c), true)) : (f ? s.add(c) : s.delete(c), !!f)), contains: c => s.has(c) };
  }
  function makeEl(id) {
    return {
      id, innerHTML: '', textContent: '', value: '', style: { setProperty() {}, removeProperty() {} },
      dataset: {}, classList: makeClassList(),
      addEventListener() {}, removeEventListener() {}, setAttribute() {}, getAttribute() { return ''; },
      querySelector() { return null; }, querySelectorAll() { return []; }, appendChild() {}, removeChild() {},
      closest() { return null; }, focus() {}, blur() {}, scrollIntoView() {}, getBoundingClientRect() { return { top: 0, left: 0, width: 0, height: 0 }; }
    };
  }

  class MockStorage {
    getItem(k) { return localMap.has(String(k)) ? localMap.get(String(k)) : null; }
    setItem(k, v) {
      if (options.failLocalSet && options.failLocalSet(String(k), String(v))) {
        throw new Error('QuotaExceededError');
      }
      localMap.set(String(k), String(v));
    }
    removeItem(k) { localMap.delete(String(k)); }
    clear() { localMap.clear(); }
    get length() { return localMap.size; }
    key(i) { return [...localMap.keys()][i] ?? null; }
  }
  const localStorage = new MockStorage();

  const androidBridge = options.withAndroidBridge ? {
    dbLoadAll() {
      if (options.rawDbLoadAll !== undefined) return options.rawDbLoadAll;
      return JSON.stringify(Object.fromEntries(nativeMap.entries()));
    },
    dbGet(k) { return nativeMap.has(String(k)) ? nativeMap.get(String(k)) : null; },
    dbPut(k, v) {
      nativePutCount++;
      if (options.failNativePut && options.failNativePut(String(k), String(v))) {
        return options.nativeFailMode === 'throw'
          ? (() => { throw new Error('native SQLite write failed'); })()
          : false;
      }
      nativeMap.set(String(k), String(v));
      return true;
    },
    dbRemove(k) { nativeMap.delete(String(k)); },
    dbClear() { nativeMap.clear(); },
    pending() { return '[]'; },
    peekPending() { return '[]'; },
    ackPending() {},
    setSystemBars() {}, setBarColor() {}, setReminders() {}, updateWidget() {}, updateTimer() {}, requestNotif() {}, notify() {}
  } : null;

  const sandbox = {
    console,
    crypto: webcrypto,
    Storage: MockStorage,
    localStorage,
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {}, clear() {} },
    AndroidBridge: androidBridge,
    navigator: { userAgent: 'node-test', onLine: true, clipboard: { writeText: async () => {} } },
    location: { protocol: 'https:', hostname: 'localhost', href: 'https://localhost/' },
    document: {
      hidden: false,
      body: makeEl('body'),
      documentElement: makeEl('html'),
      activeElement: makeEl('body'),
      getElementById(id) { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); },
      querySelector() { return makeEl('qs'); },
      querySelectorAll() { return []; },
      createElement: makeEl,
      addEventListener() {}, removeEventListener() {}
    },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: cb => { cb(); return 1; },
    cancelAnimationFrame() {},
    addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    alert() {}, confirm: () => true, prompt: () => null, scrollTo() {},
    URL: { createObjectURL: () => '', revokeObjectURL() {} },
    fetch: async () => ({ ok: false, status: 503, json: async () => ({}) })
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(appScript, sandbox);

  return {
    api: sandbox.__STS_DB_API,
    localMap,
    nativeMap,
    getNativePutCount: () => nativePutCount
  };
}

function makeDbObj(updatedAt, tasks = [], sessions = []) {
  return {
    version: 5,
    meta: { updatedAt, taskDeletions: {}, sessionDeletions: {}, noteDeletions: {}, cardDeletions: {} },
    settings: { theme: 'midnight', dailyGoalHours: 6 },
    profile: { displayName: 'پارسا', registered: tasks.length > 0 },
    categories: [],
    tasks,
    sessions,
    exams: [],
    cards: [],
    notes: []
  };
}

test('DB-1. isValidDbObject rejects corrupt/empty/wrong-typed objects and accepts legitimate empty deletions', () => {
  const h = createHarness();
  assert.equal(h.api.isValidDbObject(null), false);
  assert.equal(h.api.isValidDbObject([]), false);
  assert.equal(h.api.isValidDbObject({}), false);
  assert.equal(h.api.isValidDbObject({ version: 5 }), false);
  assert.equal(h.api.isValidDbObject({ tasks: 'bad', sessions: [] }), false);
  assert.equal(h.api.isValidDbObject({ meta: 'oops', tasks: [] }), false);
  assert.equal(h.api.isValidDbObject({ focus: 'not-an-object', tasks: [] }), false);

  const emptyAfterUserDelete = makeDbObj(5000, [], []);
  assert.equal(h.api.isValidDbObject(emptyAfterUserDelete), true);
  assert.equal(h.api.isValidDbObject(makeDbObj(5000, [{ id: 1, title: 'a', date: '2026-12-15' }], [])), true);
});

test('DB-2. syncNativeSqliteAtBoot never overwrites valid localStorage with corrupt or stale native SQLite JSON', () => {
  const validLocal = JSON.stringify(makeDbObj(9000, [{ id: 1, kind: 'day', date: '2026-12-15', title: 'ریاضی' }], []));

  // Corrupt native JSON must NOT clobber valid localStorage
  const hCorrupt = createHarness(
    { sts_v5_db: validLocal },
    { withAndroidBridge: true, initialNative: { sts_v5_db: '{CORRUPTED' } }
  );
  assert.equal(hCorrupt.localMap.get('sts_v5_db'), validLocal);
  assert.equal(hCorrupt.api.getDB().tasks.length, 1);

  // Stale native JSON must NOT clobber newer localStorage
  const staleNative = JSON.stringify(makeDbObj(2000, [], []));
  const hStale = createHarness(
    { sts_v5_db: validLocal },
    { withAndroidBridge: true, initialNative: { sts_v5_db: staleNative } }
  );
  assert.equal(hStale.localMap.get('sts_v5_db'), validLocal);
  assert.equal(hStale.api.getDB().tasks.length, 1);
});

test('DB-3. loadDB recovers from sts_v5_db_last_good and never overwrites corrupt primary with empty default shell', () => {
  const validBackup = JSON.stringify(makeDbObj(7000, [{ id: 42, kind: 'day', date: '2026-12-15', title: 'فیزیک' }], []));
  const hRecover = createHarness({
    sts_v5_db: '{CORRUPT_PRIMARY',
    sts_v5_db_last_good: validBackup
  });
  assert.equal(hRecover.api.getDB().tasks.length, 1);
  assert.equal(hRecover.api.getDB().tasks[0].title, 'فیزیک');

  // Corrupt primary WITHOUT backup must NOT be overwritten with an empty makeDefaultDB()
  const hNoBackup = createHarness({ sts_v5_db: '{CORRUPT_NO_BACKUP' });
  assert.equal(hNoBackup.localMap.get('sts_v5_db'), '{CORRUPT_NO_BACKUP');
  assert.equal(hNoBackup.api.getDB().tasks.length, 0);
});

test('DB-4. Native-first atomic writeDbRawSafe prevents localStorage divergence and rolls back updatedAt on failure', () => {
  const seed = JSON.stringify(makeDbObj(1000, [{ id: 10, kind: 'day', date: '2026-12-15', title: 'شیمی' }], []));
  let failNative = true;
  const h = createHarness(
    { sts_v5_db: seed },
    {
      withAndroidBridge: true,
      initialNative: { sts_v5_db: seed },
      failNativePut: () => failNative
    }
  );

  const prevUpdatedAt = h.api.getDB().meta.updatedAt;
  h.api.getDB().tasks.push({ id: 11, kind: 'day', date: '2026-12-15', title: 'ادبیات' });
  assert.equal(h.api.saveDB(), false);
  // localStorage MUST remain identical to native (not polluted with failed newer write)
  assert.equal(h.localMap.get('sts_v5_db'), seed);
  assert.equal(h.nativeMap.get('sts_v5_db'), seed);
  assert.equal(h.api.getDB().meta.updatedAt, prevUpdatedAt);

  // Recovery: once native write succeeds again, both native and local persist cleanly
  failNative = false;
  assert.equal(h.api.saveDB(), true);
  const persistedNative = JSON.parse(h.nativeMap.get('sts_v5_db'));
  const persistedLocal = JSON.parse(h.localMap.get('sts_v5_db'));
  assert.equal(persistedNative.tasks.length, 2);
  assert.equal(persistedLocal.tasks.length, 2);
  assert.equal(h.nativeMap.get('sts_v5_db'), h.localMap.get('sts_v5_db'));
});

test('DB-5. PWA mode promotes independent sts_v5_db_last_good and survives backup quota failure or primary failure', () => {
  let failKey = '';
  const seed = JSON.stringify(makeDbObj(1000, [{ id: 1, kind: 'day', date: '2026-12-15', title: 'زیست' }], []));
  const h = createHarness(
    { sts_v5_db: seed },
    { failLocalSet: (k) => k === failKey }
  );

  // Failed primary write must leave last_good untouched
  h.api.getDB().tasks.push({ id: 2, kind: 'day', date: '2026-12-15', title: 'عربی' });
  assert.equal(h.api.saveDB(), true);
  const goodAfterSave = h.localMap.get('sts_v5_db_last_good');
  assert.equal(JSON.parse(goodAfterSave).tasks.length, 2);

  failKey = 'sts_v5_db';
  h.api.getDB().tasks.push({ id: 3, kind: 'day', date: '2026-12-15', title: 'زبان' });
  assert.equal(h.api.saveDB(), false);
  assert.equal(h.localMap.get('sts_v5_db_last_good'), goodAfterSave);

  // Failed last_good write (quota tight) must NOT fail the primary save
  failKey = 'sts_v5_db_last_good';
  assert.equal(h.api.saveDB(), true);
  assert.equal(JSON.parse(h.localMap.get('sts_v5_db')).tasks.length, 3);
  assert.equal(h.localMap.get('sts_v5_db_last_good'), goodAfterSave);
});

test('DB-6. Legitimate deletion of all tasks/sessions and legacy migration stay consistent across Android/PWA', () => {
  const populated = JSON.stringify(makeDbObj(
    3000,
    [{ id: 50, kind: 'day', date: '2026-12-15', title: 'تکلیف ۱' }],
    [{ id: 's50', startTs: 1700000000000, durationSec: 1200, catId: 0, taskId: 50 }]
  ));
  const h = createHarness(
    { sts_v5_db: populated },
    { withAndroidBridge: true, initialNative: { sts_v5_db: populated } }
  );
  const db = h.api.getDB();
  db.tasks = [];
  db.sessions = [];
  db.meta.taskDeletions = { '50': Date.now() };
  db.meta.sessionDeletions = { s50: Date.now() };
  const writesBefore = h.getNativePutCount();
  assert.equal(h.api.saveDB(), true);
  assert.equal(h.getNativePutCount(), writesBefore + 1);

  // Restart with persisted state confirms deletions survived
  const hReload = createHarness(
    { sts_v5_db: h.nativeMap.get('sts_v5_db') },
    { withAndroidBridge: true, initialNative: { sts_v5_db: h.nativeMap.get('sts_v5_db') } }
  );
  assert.equal(hReload.api.getDB().tasks.length, 0);
  assert.equal(hReload.api.getDB().sessions.length, 0);

  // Legacy migration happens once without double dbPut
  const hLegacy = createHarness(
    { sts_cat_v1: JSON.stringify([{ id: 7, n: 'فلسفه', c: '#22c55e' }]) },
    { withAndroidBridge: true }
  );
  assert.equal(hLegacy.api.getDB().categories.length, 1);
  assert.equal(hLegacy.api.getDB().categories[0].name, 'فلسفه');
  assert.equal(hLegacy.getNativePutCount(), 1);
});
