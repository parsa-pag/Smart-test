import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function createHarness(options = {}) {
  const relHtml = options.relHtml || 'app/src/main/assets/index.html';
  const initialStorage = options.initialStorage || {};
  const startClock = options.now ? new Date(options.now).getTime() : new Date(2026, 11, 15, 10, 0, 0).getTime();
  let currentNowMs = startClock;

  const html = fs.readFileSync(path.join(rootDir, relHtml), 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1])
    .filter(s => s.trim().length > 0);
  let appScript = scripts[scripts.length - 1];
  const lastIifeIdx = appScript.lastIndexOf('})();');
  assert.ok(lastIifeIdx >= 0);

  appScript =
    appScript.slice(0, lastIifeIdx) +
    `\nwindow.__STS_P1A = {
      APP, COMMUNITY, makeDefaultDB, loadDB, saveDB, flushDB,
      normalizeLoadedDB, normalizeLoadedTask, normalizeDateKeyStr,
      dateKey, parseKey, addDays, weekStartKey, weekDays, fmtJalali,
      dayTasks, weekGoals, weekAllTasks, ensureWeeklyRepeats,
      renderTodayTab, renderPlanTab, renderAll,
      getDB: () => DB,
      getUI: () => UI,
      getTaskFormState: () => taskFormState,
      setDB: v => { DB = v; }
    };\n` +
    appScript.slice(lastIifeIdx);

  const storageMap = options.storageMap || new Map(Object.entries(initialStorage));
  const elementsById = new Map();
  const toasts = [];
  let intervalCb = null;
  let failStorage = false;
  let failBridge = false;
  let bridgeWriteCount = 0;

  // Deterministic fake Date so we can simulate tomorrow, next month, next year, and midnight rollovers cleanly
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(currentNowMs);
      else super(...args);
    }
    static now() { return currentNowMs; }
    static parse(s) { return RealDate.parse(s); }
    static UTC(...args) { return RealDate.UTC(...args); }
  }

  function makeClassList(initial = '') {
    const set = new Set(String(initial).split(/\s+/).filter(Boolean));
    return {
      add(...cls) { cls.forEach(c => set.add(c)); },
      remove(...cls) { cls.forEach(c => set.delete(c)); },
      toggle(c, force) {
        if (force === undefined) {
          if (set.has(c)) { set.delete(c); return false; }
          set.add(c); return true;
        }
        if (force) set.add(c); else set.delete(c);
        return !!force;
      },
      contains(c) { return set.has(c); },
      toString() { return [...set].join(' '); }
    };
  }

  function createEl(id, tag = 'div', attrs = {}) {
    const el = {
      id,
      tagName: tag.toUpperCase(),
      value: attrs.value !== undefined ? attrs.value : '',
      checked: !!attrs.checked,
      disabled: !!attrs.disabled,
      style: { display: '' },
      classList: makeClassList(attrs.className || ''),
      attributes: { ...attrs },
      textContent: '',
      children: [],
      _innerHTML: '',
      parentNode: { querySelectorAll() { return []; } },
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] !== undefined ? this.attributes[k] : null; },
      querySelectorAll() { return []; },
      appendChild(c) { this.children.push(c); return c; },
      remove() {},
      scrollIntoView() {}
    };
    Object.defineProperty(el, 'innerHTML', {
      get() { return this._innerHTML; },
      set(val) { this._innerHTML = String(val || ''); }
    });
    return el;
  }

  ['styleInject', 'appMain', 'appNav', 'brandLogo', 'brandTitle', 'modalBg', 'modalBody', 'drawerBg', 'drawer', 'toastHost']
    .forEach(id => elementsById.set(id, createEl(id)));
  elementsById.get('toastHost').appendChild = node => { toasts.push(node.textContent || ''); return node; };

  function ensureEl(id) {
    if (!elementsById.has(id)) elementsById.set(id, createEl(id));
    return elementsById.get(id);
  }

  const localStorageMock = {
    getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
    setItem(k, v) {
      if (failStorage) throw new Error('QuotaExceededError');
      storageMap.set(k, String(v));
    },
    removeItem(k) { storageMap.delete(k); },
    clear() { storageMap.clear(); }
  };

  const sandbox = {
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: fn => { intervalCb = fn; return 1; },
    clearInterval: () => {},
    Math,
    Date: FakeDate,
    JSON, Number, String, Array, Object, Set, Map, RegExp, Intl, Error, Promise,
    crypto: webcrypto,
    location: { protocol: 'http:', hostname: 'localhost' },
    navigator: {},
    localStorage: localStorageMock,
    Storage: function Storage() {},
    document: {
      head: { appendChild() {} },
      body: createEl('body', 'body'),
      documentElement: { style: { setProperty() {} } },
      hidden: false,
      activeElement: null,
      title: 'PAG Smart Sheet',
      addEventListener() {},
      getElementById(id) { return elementsById.get(id) || null; },
      querySelector(sel) { return (sel && sel.startsWith('#')) ? (elementsById.get(sel.slice(1)) || null) : null; },
      querySelectorAll() { return []; },
      createElement(tag) { return createEl('', tag); }
    },
    addEventListener() {},
    fetch: () => Promise.resolve({ ok: false, status: 503, text: async () => '' }),
    scrollTo: () => {},
    requestAnimationFrame(cb) { if (cb) cb(); }
  };
  sandbox.Storage.prototype.setItem = function(k, v) { localStorageMock.setItem(k, v); };
  sandbox.Storage.prototype.removeItem = function(k) { localStorageMock.removeItem(k); };
  sandbox.Storage.prototype.clear = function() { localStorageMock.clear(); };
  Object.setPrototypeOf(localStorageMock, sandbox.Storage.prototype);

  if (options.withAndroidBridge) {
    sandbox.AndroidBridge = {
      dbLoadAll() {
        const obj = {};
        for (const [k, v] of storageMap.entries()) obj[k] = v;
        return JSON.stringify(obj);
      },
      dbGet(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
      dbPut(k, v) {
        bridgeWriteCount++;
        if (failBridge) throw new Error('SQLite disk full');
        storageMap.set(k, String(v));
      },
      dbRemove(k) { storageMap.delete(k); },
      widget() {}
    };
  }
  sandbox.window = sandbox;

  vm.runInNewContext(appScript, sandbox, { filename: relHtml });

  return {
    api: sandbox.__STS_P1A,
    storageMap,
    el: id => elementsById.get(id) || null,
    ensureEl,
    setNow: dt => { currentNowMs = new RealDate(dt).getTime(); },
    tick: () => { if (intervalCb) intervalCb(); },
    setFailStorage: flag => { failStorage = Boolean(flag); },
    setFailBridge: flag => { failBridge = Boolean(flag); },
    getBridgeWriteCount: () => bridgeWriteCount,
    getStoredDB: () => JSON.parse(storageMap.get('sts_v5_db') || '{}'),
    getToasts: () => toasts.slice(),
    clearToasts: () => { toasts.length = 0; }
  };
}

function loadSmartMerge() {
  const accountJs = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/account_sync.js'), 'utf8');
  const storage = new Map();
  const sandbox = {
    console, Math, Date, JSON, Number, String, Array, Object, Set, Map, RegExp, Error, Promise,
    TextEncoder, TextDecoder, Uint8Array,
    crypto: webcrypto,
    location: { protocol: 'https:', hostname: 'smart-test-sheet.pages.dev' },
    navigator: {},
    localStorage: {
      getItem: k => storage.get(k) || null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k)
    },
    addEventListener() {},
    fetch: () => Promise.resolve({ ok: false, status: 503 })
  };
  sandbox.window = sandbox;
  vm.runInNewContext(accountJs, sandbox, { filename: 'account_sync.js' });
  return sandbox.SMART_MERGE;
}

for (const relHtml of ['app/src/main/assets/index.html', 'pwa/index.html']) {
  test(`[${relHtml}] Scenarios 1-8: future task survives tomorrow -> today -> past, restart, and week navigation`, () => {
    const sharedStorage = new Map();
    const h = createHarness({
      relHtml,
      storageMap: sharedStorage,
      now: new Date(2026, 11, 15, 21, 0, 0) // 2026-12-15 21:00 local
    });

    const today = h.api.dateKey();
    const tomorrow = h.api.addDays(today, 1);
    assert.equal(today, '2026-12-15');
    assert.equal(tomorrow, '2026-12-16');

    // 1. Create a task for tomorrow with rich metadata (completed=false) and another completed historical task
    h.ensureEl('tfTitle').value = 'زیست فصل ۳ فردا';
    h.ensureEl('tfDesc').value = 'صفحه ۴۰ تا ۶۰';
    h.ensureEl('tfTests').value = '35';
    h.ensureEl('tfFrom').value = '09:00';
    h.ensureEl('tfTo').value = '10:30';
    h.api.getTaskFormState().mode = 'time';
    h.api.getTaskFormState().catId = 0;
    h.api.getTaskFormState().actType = 'study';
    h.api.getTaskFormState().days = new Set([tomorrow]);
    assert.equal(h.api.APP.saveTask(0, 0, tomorrow), true);

    const created = h.getStoredDB().tasks.find(t => t.date === tomorrow);
    assert.ok(created, 'Tomorrow task must be persisted in storage');
    assert.equal(created.title, 'زیست فصل ۳ فردا');
    assert.equal(created.desc, 'صفحه ۴۰ تا ۶۰');
    assert.equal(created.testCount, 35);

    // 2. Simulate midnight crossing: tomorrow becomes today (2026-12-16)
    h.setNow(new Date(2026, 11, 16, 0, 5, 0));
    h.api.APP.goTab('today');
    h.tick();
    assert.equal(h.api.dateKey(), '2026-12-16');
    assert.equal(h.api.dayTasks('2026-12-16').some(t => t.id === created.id), true);
    assert.ok(h.el('appMain').innerHTML.includes('زیست فصل ۳ فردا'));

    // 3. Simulate today becoming a past date (2026-12-17) and even 25 weeks later!
    h.setNow(new Date(2026, 11, 17, 10, 0, 0));
    assert.equal(h.api.dayTasks('2026-12-16').some(t => t.id === created.id), true);

    // 4. Mark task completed and verify completed + incomplete tasks remain after reload
    const incompletePastId = (() => {
      h.ensureEl('tfTitle').value = 'شیمی ناتمام گذشته';
      h.api.getTaskFormState().days = new Set(['2026-12-14']);
      assert.equal(h.api.APP.saveTask(0, 0, '2026-12-14'), true);
      return h.getStoredDB().tasks.find(t => t.title === 'شیمی ناتمام گذشته').id;
    })();
    h.api.APP.toggleTaskDone(created.id);

    // 5. Simulate app restart by building a brand-new harness from persisted storage
    const hRestart = createHarness({
      relHtml,
      storageMap: sharedStorage,
      now: new Date(2027, 5, 10, 12, 0, 0) // ~25 weeks in the future (> old 16-week cap!)
    });
    const storedAfterRestart = hRestart.getStoredDB().tasks;
    const foundDone = storedAfterRestart.find(t => t.id === created.id);
    const foundIncomplete = storedAfterRestart.find(t => t.id === incompletePastId);
    assert.ok(foundDone, 'Completed historical task must survive restart 25 weeks later');
    assert.equal(foundDone.date, '2026-12-16');
    assert.equal(foundDone.done, true);
    assert.equal(foundDone.doneDay, '2026-12-16'); // attributed to task's scheduled date, not click date '2026-12-17'
    assert.equal(foundDone.desc, 'صفحه ۴۰ تا ۶۰');
    assert.ok(foundIncomplete, 'Incomplete historical task must survive restart 25 weeks later');
    assert.equal(foundIncomplete.date, '2026-12-14');
    assert.equal(foundIncomplete.done, false);

    // 6-8. Navigate 25 weeks backwards & 12 weeks forward and verify Planner reaches both
    hRestart.api.APP.goTab('plan');
    hRestart.api.APP.shiftWeek(-25);
    assert.equal(hRestart.api.getUI().weekOffset, -25, 'Old -16 week cap must be lifted');
    assert.ok(hRestart.api.weekAllTasks(-25).some(t => t.id === created.id), 'Task from 25 weeks ago must appear in weekAllTasks(-25)');

    hRestart.api.APP.shiftWeek(37); // +12 weeks ahead
    assert.equal(hRestart.api.getUI().weekOffset, 12, 'Old +4 week cap must be lifted');

    // Original historical records remain unchanged after week navigation
    const verify = hRestart.getStoredDB().tasks;
    assert.equal(verify.find(t => t.id === created.id).date, '2026-12-16');
    assert.equal(verify.find(t => t.id === incompletePastId).date, '2026-12-14');
  });

  test(`[${relHtml}] Scenarios 9-12: weekly repeat persistence, Android single-write, rollback on write failure, date boundaries, and invalid date safety`, () => {
    const sharedStorage = new Map();
    const h = createHarness({
      relHtml,
      storageMap: sharedStorage,
      withAndroidBridge: true,
      now: new Date(2026, 11, 29, 23, 55, 0) // Year boundary approaching (2026-12-29)
    });

    // Month & year boundaries without UTC shift
    assert.equal(h.api.addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(h.api.addDays('2027-01-01', -1), '2026-12-31');
    assert.equal(h.api.addDays('2028-02-28', 1), '2028-02-29'); // leap year
    assert.equal(h.api.addDays('2028-02-29', 1), '2028-03-01');
    assert.equal(h.api.normalizeDateKeyStr('2026/5/3'), '2026-05-03');
    assert.equal(h.api.normalizeDateKeyStr('۲۰۲۶-۱۲-۰۹'), '2026-12-09');
    assert.equal(h.api.normalizeDateKeyStr('2026-12-16T23:59:59.000Z'), '2026-12-16');
    assert.equal(h.api.normalizeDateKeyStr('not-a-date'), '');

    // Single native SQLite write per saveDB() (no redundant double dbPut)
    const writesBefore = h.getBridgeWriteCount();
    assert.equal(h.api.saveDB(), true);
    assert.equal(h.getBridgeWriteCount(), writesBefore + 1, 'saveDB must write to AndroidBridge.dbPut exactly once');

    // Invalid / string ID / legacy metadata tasks must NOT vanish or silently shift to today
    const db = h.api.getDB();
    db.tasks.push(
      { id: 't_legacy_abc', kind: 'day', date: '2026/11/5', title: 'تسک با شناسه رشته‌ای', imageRef: 'img_01', spent: 900, done: true, doneDay: '2026-11-05T18:00:00Z' },
      { id: 777001, kind: 'day', date: 'bad-date-99', title: 'تسک با تاریخ خراب', desc: 'حفظ شود', done: false },
      { id: 777002, kind: 'day', date: '2026-12-26', title: 'مرور هفتگی', repeatWeekly: true, srcId: null, done: false }
    );
    const normalized = h.api.normalizeLoadedDB(db, h.api.makeDefaultDB());
    const strTask = normalized.tasks.find(t => t.id === 't_legacy_abc');
    assert.ok(strTask, 'Task with string ID must survive normalizeLoadedDB');
    assert.equal(strTask.date, '2026-11-05');
    assert.equal(strTask.doneDay, '2026-11-05');
    assert.equal(strTask.imageRef, 'img_01');
    assert.equal(strTask.spent, 900);

    const badDateTask = normalized.tasks.find(t => t.id === 777001);
    assert.ok(badDateTask, 'Task with unparseable date must be preserved');
    assert.equal(badDateTask.date, '', 'Invalid date must NOT be silently moved to today');
    assert.equal(badDateTask.legacyInvalidDate, 'bad-date-99');

    // ensureWeeklyRepeats persists generated occurrences immediately and avoids duplicate IDs
    h.api.setDB(normalized);
    h.api.APP.goTab('plan');
    assert.ok(h.el('appMain').innerHTML.includes('تسک با تاریخ خراب'), 'Planner must surface unscheduled legacy tasks so nothing disappears');
    const persistedAfterPlan = h.getStoredDB().tasks;
    const spawned = persistedAfterPlan.filter(t => t.srcId === 777002);
    assert.ok(spawned.length >= 1, 'Weekly repeat occurrences must be persisted immediately');
    const idSet = new Set(persistedAfterPlan.map(t => String(t.id)));
    assert.equal(idSet.size, persistedAfterPlan.length, 'All persisted task IDs must be unique');

    // Rollback on persistence failure in saveTask()
    const countBeforeFail = h.api.getDB().tasks.length;
    h.setFailBridge(true);
    h.setFailStorage(true);
    h.clearToasts();
    h.ensureEl('tfTitle').value = 'تسک شکست‌خورده';
    h.ensureEl('tfDesc').value = '';
    h.ensureEl('tfTests').value = '0';
    h.ensureEl('tfFrom').value = '09:00';
    h.ensureEl('tfTo').value = '10:00';
    h.api.getTaskFormState().mode = 'time';
    h.api.getTaskFormState().days = new Set(['2026-12-30']);
    assert.equal(h.api.APP.saveTask(0, 0, '2026-12-30'), false);
    assert.equal(h.api.getDB().tasks.length, countBeforeFail, 'In-memory DB.tasks must roll back when storage write fails');
    assert.ok(h.getToasts().some(t => t.includes('خطا در ذخیره‌سازی')));
    h.setFailBridge(false);
    h.setFailStorage(false);
  });
}

test('Scenario 9: SMART_MERGE preserves historical, future, string-ID, and offline tasks during cloud sync', () => {
  const SMART_MERGE = loadSmartMerge();
  const localDb = {
    version: 5,
    tasks: [
      { id: 101, kind: 'day', date: '2026-12-16', title: 'تسک فردای آفلاین', done: false, spent: 0, updatedAt: 2000 },
      { id: 't_str_1', kind: 'day', date: '2026-08-01', title: 'تسک تاریخی رشته‌ای', done: true, doneDay: '2026-08-01', spent: 1800, updatedAt: 1500 }
    ],
    sessions: [],
    exams: [],
    categories: [],
    cards: [],
    notes: [],
    meta: { updatedAt: 2000 }
  };
  const remoteDb = {
    version: 5,
    tasks: [
      { id: 202, kind: 'day', date: '2026-12-20', title: 'تسک ابری هفته بعد', done: false, spent: 0, updatedAt: 2500 },
      { id: 101, kind: 'day', date: '2026-12-16', title: 'تسک فردای آفلاین', done: true, doneDay: '2026-12-16', spent: 600, updatedAt: 1900 }
    ],
    sessions: [],
    exams: [],
    categories: [],
    cards: [],
    notes: [],
    meta: { updatedAt: 2500 }
  };
  const merged = SMART_MERGE.mergeDb(localDb, remoteDb);
  assert.equal(merged.tasks.length, 3, 'Cloud merge must keep all local, remote, and string-ID tasks');
  const t101 = merged.tasks.find(t => t.id === 101);
  assert.equal(t101.date, '2026-12-16');
  assert.equal(t101.done, true);
  assert.equal(t101.spent, 600);
  assert.ok(merged.tasks.find(t => t.id === 't_str_1'));
  assert.ok(merged.tasks.find(t => t.id === 202));
});
