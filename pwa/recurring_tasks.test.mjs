import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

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

function createHarness(options = {}) {
  const relHtml = options.relHtml || 'app/src/main/assets/index.html';
  const startClock = options.now ? new Date(options.now).getTime() : new Date(2026, 11, 14, 10, 0, 0).getTime(); // Mon 2026-12-14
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
    `\nwindow.__STS_P1B = {
      APP, makeDefaultDB, loadDB, saveDB, flushDB,
      normalizeLoadedDB, ensureWeeklyRepeats,
      taskWeekdayIndex, getTaskSeriesKey, getTaskSeriesStopKey, isSameRecurringSeries, isRecurringDayTask,
      renderTodayTab, renderPlanTab, renderAll,
      getDB: () => DB,
      getUI: () => UI,
      getTaskFormState: () => taskFormState,
      setDB: v => { DB = v; }
    };\n` +
    appScript.slice(lastIifeIdx);

  const storageMap = options.storageMap || new Map(Object.entries(options.initialStorage || {}));
  const elementsById = new Map();
  const toasts = [];
  let confirmCallback = null;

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
      contains(c) { return set.has(c); }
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
    setItem(k, v) { storageMap.set(k, String(v)); },
    removeItem(k) { storageMap.delete(k); },
    clear() { storageMap.clear(); }
  };

  const sandbox = {
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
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
  sandbox.Storage.prototype.setItem = (k, v) => localStorageMock.setItem(k, v);
  sandbox.Storage.prototype.removeItem = k => localStorageMock.removeItem(k);
  sandbox.Storage.prototype.clear = () => localStorageMock.clear();
  Object.setPrototypeOf(localStorageMock, sandbox.Storage.prototype);
  sandbox.window = sandbox;

  vm.runInNewContext(appScript, sandbox, { filename: relHtml });

  return {
    api: sandbox.__STS_P1B,
    storageMap,
    ensureEl,
    el: id => elementsById.get(id) || null,
    setNow: dt => { currentNowMs = new RealDate(dt).getTime(); },
    advanceNowMs: ms => { currentNowMs += ms; },
    getStoredDB: () => JSON.parse(storageMap.get('sts_v5_db') || '{}'),
    getToasts: () => toasts.slice(),
    setConfirmHook: fn => { confirmCallback = fn; },
    runConfirm: () => { if (confirmCallback) confirmCallback(); }
  };
}

function seedMonWedSatSeries(h, opts = {}) {
  const db = h.api.getDB();
  const baseTs = opts.baseTs || new Date(2026, 11, 1, 8, 0, 0).getTime();
  // Week 1: Mon 2026-12-07 (past completed w/ duration & session), Wed 2026-12-09, Sat 2026-12-12
  // Week 2: Mon 2026-12-14 (selected), Wed 2026-12-16, Sat 2026-12-19
  // Week 3: Mon 2026-12-21 (future), Wed 2026-12-23, Sat 2026-12-26
  db.tasks = [
    { id: 100, kind: 'day', date: '2026-12-07', title: 'ریاضی', desc: 'فصل ۱', catId: 1, actType: 'study', testCount: 20, mode: 'live', from: '10:00', to: '11:00', done: true, doneDay: '2026-12-07', spent: 2700, spentUpdatedAt: baseTs, repeatWeekly: true, srcId: null, excludeFromStats: false, excludeFromStudyTime: false, updatedAt: baseTs },
    { id: 101, kind: 'day', date: '2026-12-14', title: 'ریاضی', desc: 'فصل ۱', catId: 1, actType: 'study', testCount: 20, mode: 'live', from: '10:00', to: '11:00', done: false, doneDay: null, spent: 600, spentUpdatedAt: baseTs, repeatWeekly: true, srcId: 100, excludeFromStats: false, excludeFromStudyTime: false, updatedAt: baseTs },
    { id: 102, kind: 'day', date: '2026-12-21', title: 'ریاضی', desc: 'فصل ۱', catId: 1, actType: 'study', testCount: 20, mode: 'live', from: '10:00', to: '11:00', done: false, doneDay: null, spent: 0, repeatWeekly: true, srcId: 100, excludeFromStats: false, excludeFromStudyTime: false, updatedAt: baseTs },

    { id: 200, kind: 'day', date: '2026-12-09', title: 'ریاضی', desc: 'فصل ۱', catId: 1, actType: 'study', testCount: 20, mode: 'time', from: '10:00', to: '11:00', done: true, doneDay: '2026-12-09', spent: 0, repeatWeekly: true, srcId: null, excludeFromStats: false, excludeFromStudyTime: false, updatedAt: baseTs },
    { id: 201, kind: 'day', date: '2026-12-16', title: 'ریاضی', desc: 'فصل ۱', catId: 1, actType: 'study', testCount: 20, mode: 'time', from: '10:00', to: '11:00', done: false, doneDay: null, spent: 0, repeatWeekly: true, srcId: 200, excludeFromStats: false, excludeFromStudyTime: false, updatedAt: baseTs },
    { id: 202, kind: 'day', date: '2026-12-23', title: 'ریاضی', desc: 'فصل ۱', catId: 1, actType: 'study', testCount: 20, mode: 'time', from: '10:00', to: '11:00', done: false, doneDay: null, spent: 0, repeatWeekly: true, srcId: 200, excludeFromStats: false, excludeFromStudyTime: false, updatedAt: baseTs },

    { id: 300, kind: 'day', date: '2026-12-12', title: 'ریاضی', desc: 'فصل ۱', catId: 1, actType: 'study', testCount: 20, mode: 'time', from: '10:00', to: '11:00', done: false, doneDay: null, spent: 0, repeatWeekly: true, srcId: null, excludeFromStats: false, excludeFromStudyTime: false, updatedAt: baseTs },
    { id: 301, kind: 'day', date: '2026-12-19', title: 'ریاضی', desc: 'فصل ۱', catId: 1, actType: 'study', testCount: 20, mode: 'time', from: '10:00', to: '11:00', done: false, doneDay: null, spent: 0, repeatWeekly: true, srcId: 300, excludeFromStats: false, excludeFromStudyTime: false, updatedAt: baseTs },
    { id: 302, kind: 'day', date: '2026-12-26', title: 'ریاضی', desc: 'فصل ۱', catId: 1, actType: 'study', testCount: 20, mode: 'time', from: '10:00', to: '11:00', done: false, doneDay: null, spent: 0, repeatWeekly: true, srcId: 300, excludeFromStats: false, excludeFromStudyTime: false, updatedAt: baseTs }
  ];
  db.sessions = [
    { id: 9001, startTs: new Date(2026, 11, 7, 10, 0, 0).getTime(), durationSec: 2700, catId: 1, taskId: 100, mode: 'live', updatedAt: baseTs },
    { id: 9002, startTs: new Date(2026, 11, 14, 10, 0, 0).getTime(), durationSec: 600, catId: 1, taskId: 101, mode: 'live', updatedAt: baseTs }
  ];
  h.api.saveDB();
}

for (const relHtml of ['app/src/main/assets/index.html', 'pwa/index.html']) {
  test(`[${relHtml}] Scenarios 1-4 & 11-12: editing Monday updates selected & future Mondays only, preserving past Mondays, Wed/Sat, completion, durations, and sessions`, () => {
    const h = createHarness({ relHtml, now: new Date(2026, 11, 14, 10, 0, 0) });
    seedMonWedSatSeries(h);

    h.api.APP.openTaskModal('2026-12-14', 101);
    h.ensureEl('tfTitle').value = 'ریاضی پیشرفته دوشنبه';
    h.ensureEl('tfDesc').value = 'فصل ۳ و تست‌های منتخب';
    h.ensureEl('tfTests').value = '40';
    h.ensureEl('tfFrom').value = '14:00';
    h.ensureEl('tfTo').value = '15:30';
    h.ensureEl('tfRep').checked = true;
    h.api.getTaskFormState().mode = 'live';
    h.ensureEl('tfLiveDur').value = '10'; // unchanged duration (600s)
    assert.equal(h.api.APP.saveTask(101, 0, '2026-12-14'), true);

    const db = h.getStoredDB();
    // Past Monday completely unchanged (title, desc, done, doneDay, spent, sessions)
    const pastMon = db.tasks.find(t => t.id === 100);
    assert.equal(pastMon.title, 'ریاضی');
    assert.equal(pastMon.desc, 'فصل ۱');
    assert.equal(pastMon.testCount, 20);
    assert.equal(pastMon.done, true);
    assert.equal(pastMon.doneDay, '2026-12-07');
    assert.equal(pastMon.spent, 2700);

    // Selected Monday & future Monday updated, preserving their own IDs, dates, srcId, spent
    const selMon = db.tasks.find(t => t.id === 101);
    assert.equal(selMon.title, 'ریاضی پیشرفته دوشنبه');
    assert.equal(selMon.desc, 'فصل ۳ و تست‌های منتخب');
    assert.equal(selMon.testCount, 40);
    assert.equal(selMon.spent, 600);
    assert.equal(selMon.srcId, 100);

    const futMon = db.tasks.find(t => t.id === 102);
    assert.equal(futMon.title, 'ریاضی پیشرفته دوشنبه');
    assert.equal(futMon.desc, 'فصل ۳ و تست‌های منتخب');
    assert.equal(futMon.testCount, 40);
    assert.equal(futMon.spent, 0);
    assert.equal(futMon.date, '2026-12-21');
    assert.equal(futMon.srcId, 100);

    // Next generated Monday (2026-12-28) inherits NEW edited title, NOT old title from past Monday 100!
    h.setNow(new Date(2026, 11, 21, 10, 0, 0));
    h.api.ensureWeeklyRepeats();
    const monDec28 = h.api.getDB().tasks.find(t => t.date === '2026-12-28' && String(t.srcId) === '100');
    assert.ok(monDec28, 'New future Monday should be generated');
    assert.equal(monDec28.title, 'ریاضی پیشرفته دوشنبه', 'Generated Monday must inherit latest edited occurrence, not past superseded occurrence');
    assert.equal(monDec28.done, false);
    assert.equal(monDec28.spent, 0);

    // Wednesday & Saturday series remain completely unchanged
    [200, 201, 202, 300, 301, 302].forEach(id => {
      const other = db.tasks.find(t => t.id === id);
      assert.equal(other.title, 'ریاضی');
      assert.equal(other.desc, 'فصل ۱');
      assert.equal(other.testCount, 20);
    });

    // Historical sessions intact
    assert.equal(db.sessions.find(s => s.id === 9001).durationSec, 2700);
    assert.equal(db.sessions.find(s => s.id === 9002).durationSec, 600);
  });

  test(`[${relHtml}] Scenarios 5-8 & 11-12 & 14: deleting Monday removes selected & future Mondays only, keeps past Monday & Wed/Sat, never regenerates after restart, and prevents duplicates`, () => {
    const sharedStorage = new Map();
    const h = createHarness({ relHtml, storageMap: sharedStorage, now: new Date(2026, 11, 14, 10, 0, 0) });
    seedMonWedSatSeries(h);

    h.api.APP.deleteSingleTask(101);

    const dbAfterDel = h.getStoredDB();
    // Past Monday preserved completely
    const pastMon = dbAfterDel.tasks.find(t => t.id === 100);
    assert.ok(pastMon, 'Past Monday must remain accessible');
    assert.equal(pastMon.done, true);
    assert.equal(pastMon.spent, 2700);

    // Selected & future Mondays deleted
    assert.equal(dbAfterDel.tasks.find(t => t.id === 101), undefined);
    assert.equal(dbAfterDel.tasks.find(t => t.id === 102), undefined);

    // Wednesday & Saturday untouched
    [200, 201, 202, 300, 301, 302].forEach(id => {
      assert.ok(dbAfterDel.tasks.find(t => t.id === id), `Task ${id} on Wed/Sat must remain intact`);
    });

    // Sessions untouched
    assert.equal(dbAfterDel.sessions.length, 2);
    assert.equal(dbAfterDel.sessions.find(s => s.id === 9001).durationSec, 2700);
    assert.equal(dbAfterDel.sessions.find(s => s.id === 9002).durationSec, 600);

    // Deletion markers persisted
    assert.ok(dbAfterDel.meta.taskDeletions['101'] > 0);
    assert.ok(dbAfterDel.meta.taskDeletions['102'] > 0);
    assert.equal(dbAfterDel.meta.taskSeriesStops['100|1'].cutoffDate, '2026-12-14');

    // Restart app 3 weeks later and run planner + ensureWeeklyRepeats repeatedly
    const hRestart = createHarness({ relHtml, storageMap: sharedStorage, now: new Date(2027, 0, 4, 10, 0, 0) });
    hRestart.api.APP.goTab('plan');
    hRestart.api.ensureWeeklyRepeats();
    hRestart.api.ensureWeeklyRepeats();

    const tasksAfterRestart = hRestart.getStoredDB().tasks;
    // NO Monday >= 2026-12-14 regenerated!
    const resurrectedMons = tasksAfterRestart.filter(t => String(t.srcId || t.id) === '100' && t.date >= '2026-12-14');
    assert.equal(resurrectedMons.length, 0, 'Deleted Monday series must NEVER regenerate after restart');
    assert.ok(tasksAfterRestart.find(t => t.id === 100), 'Past Monday must remain after restart');

    // Wednesday & Saturday DID generate future occurrences without duplicates
    const wedKeys = tasksAfterRestart.filter(t => String(t.srcId || t.id) === '200').map(t => t.date);
    assert.equal(new Set(wedKeys).size, wedKeys.length, 'No duplicate Wednesday occurrences');
    assert.ok(wedKeys.includes('2027-01-06'), 'Wednesday series must continue generating independently');

    const satKeys = tasksAfterRestart.filter(t => String(t.srcId || t.id) === '300').map(t => t.date);
    assert.equal(new Set(satKeys).size, satKeys.length, 'No duplicate Saturday occurrences');
    assert.ok(satKeys.includes('2027-01-09'), 'Saturday series must continue generating independently');
  });

  test(`[${relHtml}] Scenario 13: legacy records sharing the same srcId across Mon/Wed/Sat stay independent per weekday`, () => {
    const h = createHarness({ relHtml, now: new Date(2026, 11, 14, 10, 0, 0) });
    const db = h.api.getDB();
    db.tasks = [
      { id: 'leg_mon_1', kind: 'day', date: '2026-12-07', title: 'لگاسی مشترک', repeatWeekly: true, srcId: 'shared_50', done: true, doneDay: '2026-12-07', spent: 1200, updatedAt: 1000 },
      { id: 'leg_mon_2', kind: 'day', date: '2026-12-14', title: 'لگاسی مشترک', repeatWeekly: true, srcId: 'shared_50', done: false, spent: 0, updatedAt: 1000 },
      { id: 'leg_mon_3', kind: 'day', date: '2026-12-21', title: 'لگاسی مشترک', repeatWeekly: true, srcId: 'shared_50', done: false, spent: 0, updatedAt: 1000 },
      { id: 'leg_wed_1', kind: 'day', date: '2026-12-09', title: 'لگاسی مشترک', repeatWeekly: true, srcId: 'shared_50', done: false, spent: 0, updatedAt: 1000 },
      { id: 'leg_sat_1', kind: 'day', date: '2026-12-12', title: 'لگاسی مشترک', repeatWeekly: true, srcId: 'shared_50', done: false, spent: 0, updatedAt: 1000 }
    ];
    h.api.saveDB();

    // Edit legacy Monday occurrence (string ID) -> only Monday >= Dec 14 updates
    h.api.APP.openTaskModal('2026-12-14', 'leg_mon_2');
    h.ensureEl('tfTitle').value = 'فقط دوشنبه لگاسی';
    h.ensureEl('tfDesc').value = '';
    h.ensureEl('tfTests').value = '0';
    h.ensureEl('tfFrom').value = '09:00';
    h.ensureEl('tfTo').value = '10:00';
    h.api.getTaskFormState().mode = 'time';
    h.ensureEl('tfRep').checked = true;
    assert.equal(h.api.APP.saveTask('leg_mon_2', 0, '2026-12-14'), true);

    let afterEdit = h.api.getDB().tasks;
    assert.equal(afterEdit.find(t => t.id === 'leg_mon_1').title, 'لگاسی مشترک');
    assert.equal(afterEdit.find(t => t.id === 'leg_mon_2').title, 'فقط دوشنبه لگاسی');
    assert.equal(afterEdit.find(t => t.id === 'leg_mon_3').title, 'فقط دوشنبه لگاسی');
    assert.equal(afterEdit.find(t => t.id === 'leg_wed_1').title, 'لگاسی مشترک');
    assert.equal(afterEdit.find(t => t.id === 'leg_sat_1').title, 'لگاسی مشترک');

    // Delete legacy Monday occurrence -> Wed & Sat & past Mon stay untouched!
    h.api.APP.deleteSingleTask('leg_mon_2');
    h.api.ensureWeeklyRepeats();
    const afterDel = h.api.getDB().tasks;
    assert.ok(afterDel.find(t => t.id === 'leg_mon_1'), 'Past legacy Monday must remain');
    assert.equal(afterDel.find(t => t.id === 'leg_mon_2'), undefined);
    assert.equal(afterDel.find(t => t.id === 'leg_mon_3'), undefined);
    assert.ok(afterDel.find(t => t.id === 'leg_wed_1'), 'Legacy Wednesday with shared srcId must remain');
    assert.ok(afterDel.find(t => t.id === 'leg_sat_1'), 'Legacy Saturday with shared srcId must remain');
    assert.ok(afterDel.some(t => t.date === '2026-12-16' && t.srcId === 'shared_50'), 'Legacy Wednesday must keep generating');
    assert.equal(afterDel.some(t => t.date === '2026-12-28' && t.srcId === 'shared_50'), false, 'Deleted legacy Monday must not regenerate');
  });

  test(`[${relHtml}] Scenario 15: manual study-time correction button has exact Persian label, appears once, and sits at absolute bottom of Today screen in all 4 focus states`, () => {
    const h = createHarness({ relHtml, now: new Date(2026, 11, 14, 10, 0, 0) });
    const db = h.api.getDB();
    db.tasks.push({ id: 501, kind: 'day', date: '2026-12-14', title: 'درس نمونه امروز', desc: '', catId: 0, actType: 'study', testCount: 0, mode: 'time', from: '10:00', to: '11:00', done: false, doneDay: null, spent: 0, repeatWeekly: false, srcId: null });
    const exactLabel = 'کم کردن ساعت مطالعه (در صورت باگ یا مشکل)';
    const states = [
      null,
      { phase: 'work', state: 'running', sessionId: 'fs_p1b', taskId: 0, catId: 0, isPom: false, startedAt: Date.now(), originStartedAt: Date.now(), endAt: 0, cycle: 0, pausedElapsedSec: 0, isPaused: false, segments: [{ startTs: Date.now(), endTs: 0 }] },
      { phase: 'break', state: 'idle', sessionId: '', taskId: 0, catId: 0, isPom: false, startedAt: Date.now(), endAt: Date.now() + 60000, cycle: 1, pausedElapsedSec: 0, isPaused: false, segments: [] },
      { phase: 'breakDone', state: 'idle', sessionId: '', taskId: 0, catId: 0, isPom: false, startedAt: Date.now(), endAt: Date.now(), cycle: 1, pausedElapsedSec: 0, isPaused: false, segments: [] }
    ];

    states.forEach((focusState, idx) => {
      db.focus = focusState;
      const html = h.api.renderTodayTab();
      const matches = html.match(/data-testid="quick_total_adjust_btn"/g) || [];
      assert.equal(matches.length, 1, `State ${idx}: manual correction button must appear exactly once`);
      assert.ok(html.includes(`>${exactLabel}</button>`), `State ${idx}: button must use exact requested Persian label`);
      assert.ok(!html.includes('کم کردن زمان از مجموع مطالعه'), `State ${idx}: old label must not remain`);

      const btnPos = html.indexOf('data-testid="quick_total_adjust_btn"');
      const todayTasksPos = html.indexOf('درس نمونه امروز');
      assert.ok(todayTasksPos >= 0 && btnPos > todayTasksPos, `State ${idx}: button must appear at the bottom below the Today task list`);
      assert.equal(html.trim().endsWith('</button>'), true, `State ${idx}: button must be at the absolute bottom of renderTodayTab`);
    });
  });
}

test('Scenarios 9-10: offline deletion + reconnect cloud sync via SMART_MERGE prevents deleted recurring occurrences from returning while protecting past & other weekday tasks', () => {
  const SMART_MERGE = loadSmartMerge();
  const baseTs = 1000;
  const delTs = 5000;

  // Device A goes offline, deletes Monday Dec 14 (101) and Dec 21 (102), records taskDeletions + taskSeriesStops
  const deviceA = {
    version: 5,
    tasks: [
      { id: 100, kind: 'day', date: '2026-12-07', title: 'ریاضی', repeatWeekly: true, srcId: null, done: true, doneDay: '2026-12-07', spent: 2700, updatedAt: baseTs },
      { id: 200, kind: 'day', date: '2026-12-09', title: 'ریاضی', repeatWeekly: true, srcId: null, done: true, doneDay: '2026-12-09', spent: 0, updatedAt: baseTs },
      { id: 201, kind: 'day', date: '2026-12-16', title: 'ریاضی', repeatWeekly: true, srcId: 200, done: false, spent: 0, updatedAt: baseTs },
      { id: 301, kind: 'day', date: '2026-12-19', title: 'ریاضی', repeatWeekly: true, srcId: 300, done: false, spent: 0, updatedAt: baseTs }
    ],
    sessions: [
      { id: 9001, startTs: 100, durationSec: 2700, catId: 1, taskId: 100, mode: 'live', updatedAt: baseTs }
    ],
    exams: [], categories: [], cards: [], notes: [],
    meta: {
      updatedAt: delTs,
      taskDeletions: { '101': delTs, '102': delTs },
      taskSeriesStops: { '100|1': { cutoffDate: '2026-12-14', deletedAt: delTs } }
    }
  };

  // Remote cloud / Device B still has 101, 102, AND an offline auto-generated Monday Dec 28 (id: 8888, srcId: 100)
  const remoteCloud = {
    version: 5,
    tasks: [
      { id: 100, kind: 'day', date: '2026-12-07', title: 'ریاضی', repeatWeekly: true, srcId: null, done: true, doneDay: '2026-12-07', spent: 2700, updatedAt: baseTs },
      { id: 101, kind: 'day', date: '2026-12-14', title: 'ریاضی', repeatWeekly: true, srcId: 100, done: false, spent: 0, updatedAt: baseTs },
      { id: 102, kind: 'day', date: '2026-12-21', title: 'ریاضی', repeatWeekly: true, srcId: 100, done: false, spent: 0, updatedAt: baseTs },
      { id: 8888, kind: 'day', date: '2026-12-28', title: 'ریاضی', repeatWeekly: true, srcId: 100, done: false, spent: 0, updatedAt: baseTs },
      { id: 200, kind: 'day', date: '2026-12-09', title: 'ریاضی', repeatWeekly: true, srcId: null, done: true, doneDay: '2026-12-09', spent: 0, updatedAt: baseTs },
      { id: 201, kind: 'day', date: '2026-12-16', title: 'ریاضی', repeatWeekly: true, srcId: 200, done: false, spent: 0, updatedAt: baseTs },
      { id: 301, kind: 'day', date: '2026-12-19', title: 'ریاضی', repeatWeekly: true, srcId: 300, done: false, spent: 0, updatedAt: baseTs }
    ],
    sessions: [
      { id: 9001, startTs: 100, durationSec: 2700, catId: 1, taskId: 100, mode: 'live', updatedAt: baseTs }
    ],
    exams: [], categories: [], cards: [], notes: [],
    meta: { updatedAt: 2000 }
  };

  // Merge in BOTH directions (Device A pulls cloud AND Device B pulls Device A)
  for (const merged of [SMART_MERGE.mergeDb(deviceA, remoteCloud), SMART_MERGE.mergeDb(remoteCloud, deviceA)]) {
    assert.ok(merged.tasks.find(t => t.id === 100), 'Past Monday must survive sync');
    assert.equal(merged.tasks.find(t => t.id === 101), undefined, 'Deleted Monday Dec 14 must not return');
    assert.equal(merged.tasks.find(t => t.id === 102), undefined, 'Deleted Monday Dec 21 must not return');
    assert.equal(merged.tasks.find(t => t.id === 8888), undefined, 'Offline-generated Monday Dec 28 must be blocked by taskSeriesStops');
    assert.ok(merged.tasks.find(t => t.id === 200) && merged.tasks.find(t => t.id === 201), 'Wednesday series must survive sync');
    assert.ok(merged.tasks.find(t => t.id === 301), 'Saturday series must survive sync');
    assert.equal(merged.sessions.length, 1);
    assert.equal(merged.sessions[0].durationSec, 2700);
    assert.equal(merged.meta.taskSeriesStops['100|1'].cutoffDate, '2026-12-14');
    assert.equal(merged.meta.taskDeletions['101'], delTs);
  }
});

test('Bounded deletion markers: SMART_MERGE prunes taskDeletions to 500 and taskSeriesStops to 300 without unbounded growth', () => {
  const SMART_MERGE = loadSmartMerge();
  const manyDel = {};
  for (let i = 1; i <= 650; i++) manyDel[`t_${i}`] = i * 10;
  const manyStops = {};
  for (let i = 1; i <= 400; i++) manyStops[`s_${i}|1`] = { cutoffDate: '2026-12-14', deletedAt: i * 10 };

  const merged = SMART_MERGE.mergeDb(
    { version: 5, tasks: [], sessions: [], exams: [], categories: [], cards: [], notes: [], meta: { taskDeletions: manyDel, taskSeriesStops: manyStops } },
    { version: 5, tasks: [], sessions: [], exams: [], categories: [], cards: [], notes: [], meta: {} }
  );
  assert.equal(Object.keys(merged.meta.taskDeletions).length, 500);
  assert.equal(merged.meta.taskDeletions['t_650'], 6500);
  assert.equal(merged.meta.taskDeletions['t_1'], undefined);

  assert.equal(Object.keys(merged.meta.taskSeriesStops).length, 300);
  assert.equal(merged.meta.taskSeriesStops['s_400|1'].deletedAt, 4000);
  assert.equal(merged.meta.taskSeriesStops['s_1|1'], undefined);
});
