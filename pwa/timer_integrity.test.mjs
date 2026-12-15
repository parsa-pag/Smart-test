import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function localKey(ts) {
  const dt = new Date(ts);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function createClockHarness(initialNow = new Date(2026, 5, 10, 14, 0, 0, 0).getTime()) {
  let nowMs = initialNow;
  const FakeDate = class extends Date {
    constructor(...args) {
      if (args.length === 0) super(nowMs);
      else super(...args);
    }
    static now() { return nowMs; }
    static parse(s) { return Date.parse(s); }
    static UTC(...a) { return Date.UTC(...a); }
  };
  return {
    FakeDate,
    getNow: () => nowMs,
    setNow: (ms) => { nowMs = ms; },
    advanceSec: (s) => { nowMs += s * 1000; },
    advanceMin: (m) => { nowMs += m * 60 * 1000; }
  };
}

function createAppHarness(initialStorage = {}, options = {}) {
  const clock = options.clock || createClockHarness();
  const androidPendingEvents = options.pendingEvents || [];
  const syncedTimers = [];
  const html = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1])
    .filter(s => s.trim().length > 0);
  let appScript = scripts[scripts.length - 1];
  const lastIifeIdx = appScript.lastIndexOf('})();');
  appScript =
    appScript.slice(0, lastIifeIdx) +
    `\nwindow.__STS_TIMER_API = {
      APP, COMMUNITY, UI, DB, NATIVE, NB,
      dateKey, addDays, fmtHMS, formatDurationLong,
      allStudyEvents, liveFocusSec, activeTaskElapsedSec, dayStudySec, weekSummary,
      totalStudyAdjustmentsSec, grossTotalStudySec, netTotalStudySec, applyTotalStudyAdjustment,
      getTaskRecordedSessionSec, getTaskSessions, reconcileTaskStudyDuration, deduplicateSessions, normalizeStudyAdjustments,
      normalizeFocusState, normalizeLoadedDB, loadDB, readRawKV, saveDB, flushDB,
      startFocusSession, toggleFocusPause, stopFocusSession, startBreakSession, finishBreakSession,
      calcGamification, calcStreak,
      renderTodayTab, renderPlanTab, renderStatsTab, renderSettingsView, buildWeeklyReportPaperHtml,
      openModal, closeModal, renderAll,
      replaceDB: (nextDb) => { DB = nextDb; },
      getDB: () => DB,
      getFocus: () => DB.focus
    };\n` +
    appScript.slice(lastIifeIdx);

  const storageMap = new Map(Object.entries(initialStorage));
  const els = new Map();
  let bodyClass = 'theme-midnight';

  function makeClassList(getFn, setFn) {
    const getSet = () => new Set(String(getFn() || '').split(/\s+/).filter(Boolean));
    return {
      add(...c) { const s = getSet(); c.forEach(x => s.add(x)); setFn([...s].join(' ')); },
      remove(...c) { const s = getSet(); c.forEach(x => s.delete(x)); setFn([...s].join(' ')); },
      toggle(c, force) {
        const s = getSet();
        const next = force === undefined ? !s.has(c) : !!force;
        if (next) s.add(c); else s.delete(c);
        setFn([...s].join(' '));
        return next;
      },
      contains(c) { return getSet().has(c); }
    };
  }
  function makeEl(id) {
    let cls = '';
    return {
      id,
      innerHTML: '',
      textContent: '',
      value: '',
      disabled: false,
      style: { display: '' },
      attributes: {},
      children: [],
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] ?? null; },
      classList: makeClassList(() => cls, v => { cls = v; }),
      appendChild(c) { this.children.push(c); return c; },
      remove() {}
    };
  }
  [
    'styleInject', 'appMain', 'appNav', 'brandLogo', 'brandTitle', 'modalBg', 'modalBody',
    'drawerBg', 'drawer', 'toastHost', 'themePreviewHost', 'themeFullscreenHost',
    'topLivePill', 'topLiveDot', 'topLiveText', 'moreBadge',
    'adjHoursIn', 'adjMinsIn', 'adjPreviewBox', 'adjErrorBox', 'adjConfirmBtn',
    'focusClock', 'focusSub', 'nextTaskSelect'
  ].forEach(id => els.set(id, makeEl(id)));

  const metaTheme = makeEl('meta-theme-color');
  metaTheme.setAttribute('content', '#090f24');

  const visibilityListeners = [];
  const doc = {
    title: 'PAG Smart Sheet',
    activeElement: null,
    head: makeEl('head'),
    body: {
      classList: makeClassList(() => bodyClass, v => { bodyClass = v; }),
      get className() { return bodyClass; },
      set className(v) { bodyClass = String(v || ''); },
      style: {},
      dataset: {},
      appendChild() {}
    },
    documentElement: { style: { setProperty() {}, removeProperty() {} }, dataset: {}, lang: 'fa', dir: 'rtl' },
    visibilityState: 'visible',
    hidden: false,
    getElementById(id) { return els.get(id) || null; },
    querySelector(sel) {
      if (sel === 'meta[name="theme-color"]') return metaTheme;
      if (sel && sel.startsWith('#')) return els.get(sel.slice(1)) || null;
      return null;
    },
    querySelectorAll() { return []; },
    createElement(tag) { return makeEl(tag); },
    addEventListener(type, fn) {
      if (type === 'visibilitychange') visibilityListeners.push(fn);
    }
  };

  const ab = {
    dbGet: k => options.nativeDbGet ? options.nativeDbGet(k) : (storageMap.has(k) ? storageMap.get(k) : null),
    dbPut: (k, v) => { if (!options.nativeDbGet) storageMap.set(k, String(v)); },
    dbRemove: k => storageMap.delete(k),
    setSystemBars: () => {},
    pending() {
      const out = androidPendingEvents.splice(0, androidPendingEvents.length);
      return JSON.stringify(out);
    },
    timer(json) { syncedTimers.push(json ? JSON.parse(json) : null); },
    clearTimer() { syncedTimers.push(null); },
    cancelBreak() {},
    scheduleBreak() {},
    widget() {},
    notify() {},
    haptic() {}
  };

  const sandbox = {
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: cb => { if (cb) cb(); },
    Math, JSON, Number, String, Boolean, Array, Object, Set, Map, RegExp, Intl, Error, Promise,
    Date: clock.FakeDate,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
    crypto: webcrypto,
    navigator: {},
    location: { protocol: 'https:', hostname: 'smart-test-sheet.pages.dev' },
    fetch: () => Promise.resolve({ ok: false, status: 503, text: async () => '' }),
    scrollY: 0, innerWidth: 390, innerHeight: 844, scrollTo: () => {},
    addEventListener: () => {},
    document: doc,
    AndroidBridge: options.withAndroidBridge ? ab : undefined,
    localStorage: {
      getItem: k => storageMap.has(k) ? storageMap.get(k) : null,
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: k => storageMap.delete(k),
      key: i => [...storageMap.keys()][i] || null,
      get length() { return storageMap.size; }
    },
    alert: () => {},
    confirm: () => true
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(appScript, sandbox);

  return {
    api: sandbox.__STS_TIMER_API,
    sandbox,
    clock,
    storageMap,
    els,
    syncedTimers,
    doc,
    triggerVisibility(state) {
      doc.visibilityState = state;
      doc.hidden = state !== 'visible';
      visibilityListeners.forEach(fn => fn());
    }
  };
}

function createAccountSyncHarness() {
  const code = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/account_sync.js'), 'utf8');
  const sandbox = {
    console,
    Math, Date, JSON, Number, String, Boolean, Array, Object, Set, Map, RegExp, Error, Promise,
    setTimeout: () => 1,
    clearTimeout: () => {},
    crypto: webcrypto,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    TextEncoder,
    TextDecoder,
    localStorage: {
      _m: new Map(),
      getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
      setItem(k, v) { this._m.set(k, String(v)); },
      removeItem(k) { this._m.delete(k); }
    },
    location: { protocol: 'https:', hostname: 'smart-test-sheet.pages.dev' },
    navigator: {}
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox.SMART_MERGE;
}

function addLessonTask(api, id, title, dateStr) {
  const db = api.getDB();
  const task = {
    id,
    title,
    catId: 1,
    date: dateStr,
    plannedMin: 60,
    spent: 0,
    done: false,
    countInStats: true,
    showInChart: true,
    updatedAt: Date.now()
  };
  db.tasks.push(task);
  return task;
}

test('1. Global study timer records exact timestamp-based elapsed time without setInterval drift', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const startRes = h.api.startFocusSession(0);
  assert.equal(startRes.ok, true);
  assert.ok(startRes.sessionId && startRes.sessionId.length >= 6);

  // Advance clock directly by 37 minutes and 42 seconds (zero setInterval ticks)
  clock.advanceSec(37 * 60 + 42);
  assert.equal(h.api.liveFocusSec(), 37 * 60 + 42);

  const stopRes = h.api.stopFocusSession();
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.sec, 37 * 60 + 42);
  assert.equal(h.api.getFocus(), null);
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.getDB().sessions[0].focusSessionId, startRes.sessionId);
  assert.equal(h.api.getDB().sessions[0].durationSec, 37 * 60 + 42);
  assert.equal(h.api.netTotalStudySec(), 37 * 60 + 42);
});

test('2. Repeated Stop and Finish calls on the same session never register study time twice', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const startRes = h.api.startFocusSession(0);
  clock.advanceMin(25);

  const stop1 = h.api.stopFocusSession();
  const stop2 = h.api.stopFocusSession();
  const stop3 = h.api.APP.stopFocus();
  const stop4 = h.api.stopFocusSession(clock.getNow(), { expectedSessionId: startRes.sessionId });

  assert.equal(stop1.ok, true);
  assert.equal(stop1.sec, 25 * 60);
  assert.equal(stop2.ok, false);
  assert.equal(stop2.sec, 0);
  assert.equal(stop3, undefined);
  assert.equal(stop4.ok, false);
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.netTotalStudySec(), 25 * 60);
  assert.ok(h.api.getDB().meta.completedFocusSessions[startRes.sessionId]);
});

test('3. Rapid Start/Stop cycles create distinct sessionIds and exact cumulative duration', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const ids = new Set();
  for (let i = 0; i < 5; i++) {
    const r = h.api.startFocusSession(0);
    assert.equal(r.ok, true);
    assert.equal(ids.has(r.sessionId), false);
    ids.add(r.sessionId);
    clock.advanceSec(120 + i * 15);
    const s = h.api.stopFocusSession();
    assert.equal(s.ok, true);
  }
  const expected = 120 + 135 + 150 + 165 + 180;
  assert.equal(h.api.getDB().sessions.length, 5);
  assert.equal(h.api.netTotalStudySec(), expected);
});

test('4. Stale expectedSessionId never stops or corrupts a newly started session', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const s1 = h.api.startFocusSession(0);
  clock.advanceMin(10);
  h.api.stopFocusSession();

  const s2 = h.api.startFocusSession(0);
  assert.notEqual(s1.sessionId, s2.sessionId);
  clock.advanceMin(15);

  // Stale stop event referencing old s1
  const staleStop = h.api.stopFocusSession(clock.getNow(), { expectedSessionId: s1.sessionId });
  assert.equal(staleStop.ok, false);
  assert.equal(staleStop.reason, 'session_mismatch');
  assert.equal(h.api.getFocus().sessionId, s2.sessionId);

  // Stale break event referencing old s1
  const staleBreak = h.api.startBreakSession(5, clock.getNow(), { expectedSessionId: s1.sessionId });
  assert.equal(staleBreak.ok, false);
  assert.equal(staleBreak.reason, 'session_mismatch');
  assert.equal(h.api.getFocus().phase, 'work');

  // Legitimate stop for s2
  const okStop = h.api.stopFocusSession(clock.getNow(), { expectedSessionId: s2.sessionId });
  assert.equal(okStop.ok, true);
  assert.equal(okStop.sec, 15 * 60);
  assert.equal(h.api.netTotalStudySec(), 25 * 60);
});

test('5. Navigating across tabs while timer is running does not stop, reset, or double-count', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const s = h.api.startFocusSession(0);
  clock.advanceMin(12);
  const nav = (t) => { h.api.UI.tab = t; h.api.renderAll(true); };
  nav('plan');
  clock.advanceMin(8);
  nav('stats');
  clock.advanceMin(5);
  nav('settings');
  clock.advanceMin(5);
  nav('today');

  assert.equal(h.api.getFocus().sessionId, s.sessionId);
  assert.equal(h.api.liveFocusSec(), 30 * 60);
  const stop = h.api.stopFocusSession();
  assert.equal(stop.sec, 30 * 60);
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.netTotalStudySec(), 30 * 60);
});

test('6. Closing and reopening app while timer is running restores exact elapsed time and sessionId', () => {
  const clock = createClockHarness();
  const h1 = createAppHarness({}, { clock });
  const s = h1.api.startFocusSession(0);
  clock.advanceMin(20);
  h1.api.saveDB();

  // Simulate process kill and reopen 15 minutes later
  const persisted = Object.fromEntries(h1.storageMap.entries());
  clock.advanceMin(15);
  const h2 = createAppHarness(persisted, { clock });

  assert.ok(h2.api.getFocus());
  assert.equal(h2.api.getFocus().sessionId, s.sessionId);
  assert.equal(h2.api.getFocus().state, 'running');
  assert.equal(h2.api.liveFocusSec(), 35 * 60);

  const stop = h2.api.stopFocusSession();
  assert.equal(stop.sec, 35 * 60);
  assert.equal(h2.api.getDB().sessions.length, 1);
  assert.equal(h2.api.netTotalStudySec(), 35 * 60);
});

test('7. Background/visibility restore and idle trim commit exact capped duration once', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  h.api.startFocusSession(0);
  h.triggerVisibility('hidden');
  clock.advanceMin(240); // 4 hours while locked/background
  h.triggerVisibility('visible');

  // User chooses to trim idle focus to 90 minutes (5400s)
  h.api.APP.trimIdleFocus(5400);
  assert.equal(h.api.getFocus(), null);
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.getDB().sessions[0].durationSec, 5400);
  assert.equal(h.api.netTotalStudySec(), 5400);

  // Calling trimIdleFocus again is a complete no-op
  h.api.APP.trimIdleFocus(5400);
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.netTotalStudySec(), 5400);
});

test('8. Pause and resume across midnight splits exact timestamp segments per day', () => {
  const start = new Date(2026, 5, 10, 23, 30, 0, 0).getTime();
  const clock = createClockHarness(start);
  const h = createAppHarness({}, { clock });
  const day1 = localKey(start);
  const day2 = localKey(start + 2 * 3600 * 1000);

  h.api.startFocusSession(0);
  clock.advanceMin(20); // 23:50 (20m studied on day1)
  h.api.toggleFocusPause();
  clock.advanceMin(30); // 00:20 (paused across midnight)
  h.api.toggleFocusPause();
  clock.advanceMin(25); // 00:45 (25m studied on day2)

  // Live split before stopping
  assert.equal(h.api.liveFocusSec(day1), 20 * 60);
  assert.equal(h.api.liveFocusSec(day2), 25 * 60);

  const stop = h.api.stopFocusSession();
  assert.equal(stop.sec, 45 * 60);
  assert.equal(h.api.dayStudySec(day1), 20 * 60);
  assert.equal(h.api.dayStudySec(day2), 25 * 60);
  assert.equal(h.api.netTotalStudySec(), 45 * 60);
});

test('9. Individual lesson timer tracks task independently and reconciles task.spent from sessions ledger', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const tk = h.api.dateKey();
  const math = addLessonTask(h.api, 101, 'ریاضی', tk);
  const phys = addLessonTask(h.api, 102, 'فیزیک', tk);

  h.api.APP.startTaskFocus(math.id);
  clock.advanceMin(40);
  assert.equal(h.api.activeTaskElapsedSec(), 40 * 60);
  h.api.stopFocusSession();

  assert.equal(math.spent, 40 * 60);
  assert.equal(phys.spent, 0);
  assert.equal(h.api.getTaskRecordedSessionSec(math.id), 40 * 60);
  assert.equal(h.api.getTaskRecordedSessionSec(phys.id), 0);
  assert.equal(h.api.netTotalStudySec(), 40 * 60);
});

test('10. Switching from Lesson A to Lesson B commits Lesson A once and starts Lesson B with fresh sessionId', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const tk = h.api.dateKey();
  const math = addLessonTask(h.api, 201, 'ریاضی', tk);
  const chem = addLessonTask(h.api, 202, 'شیمی', tk);

  h.api.APP.startTaskFocus(math.id);
  const sidA = h.api.getFocus().sessionId;
  clock.advanceMin(30);

  // Switch directly to Lesson B without manual stop first
  h.api.APP.startTaskFocus(chem.id);
  const sidB = h.api.getFocus().sessionId;
  assert.notEqual(sidA, sidB);
  assert.equal(h.api.getFocus().taskId, chem.id);
  assert.equal(math.spent, 30 * 60);
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.getDB().sessions[0].focusSessionId, sidA);

  clock.advanceMin(20);
  h.api.stopFocusSession();
  assert.equal(math.spent, 30 * 60);
  assert.equal(chem.spent, 20 * 60);
  assert.equal(h.api.getDB().sessions.length, 2);
  assert.equal(h.api.netTotalStudySec(), 50 * 60);
});

test('11. Repeated Stop on lesson timer never inflates task.spent or global total', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const tk = h.api.dateKey();
  const bio = addLessonTask(h.api, 301, 'زیست', tk);

  h.api.APP.startTaskFocus(bio.id);
  clock.advanceMin(18);
  h.api.stopFocusSession();
  h.api.stopFocusSession();
  h.api.stopFocusSession();

  assert.equal(bio.spent, 18 * 60);
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.netTotalStudySec(), 18 * 60);
});

test('12. No double-counting between individual lesson sessions and global study statistics', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const tk = h.api.dateKey();
  const t1 = addLessonTask(h.api, 401, 'ادبیات', tk);

  // One lesson-bound session (45m) + one global session (30m)
  h.api.APP.startTaskFocus(t1.id);
  clock.advanceMin(45);
  h.api.stopFocusSession();

  h.api.startFocusSession(0);
  clock.advanceMin(30);
  h.api.stopFocusSession();

  assert.equal(t1.spent, 45 * 60);
  assert.equal(h.api.grossTotalStudySec(), 75 * 60);
  assert.equal(h.api.netTotalStudySec(), 75 * 60);
  assert.equal(h.api.dayStudySec(tk), 75 * 60);
  assert.equal(h.api.weekSummary(0).totalSec, 75 * 60);
});

test('13. Manual total study time correction: 45h 30m - 2h 15m = 43h 15m without altering lesson records', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const tk = h.api.dateKey();
  const math = addLessonTask(h.api, 501, 'ریاضی جامع', tk);
  const startBase = clock.getNow() - 50 * 3600 * 1000;
  const total45h30m = 45 * 3600 + 30 * 60;
  h.api.getDB().sessions.push({
    id: 'sess_big_1',
    focusSessionId: 'sess_big_1',
    startTs: startBase,
    endTs: startBase + total45h30m * 1000,
    durationSec: total45h30m,
    catId: 1,
    taskId: math.id,
    mode: 'free',
    updatedAt: startBase + total45h30m * 1000
  });
  math.spent = total45h30m;
  assert.equal(h.api.netTotalStudySec(), total45h30m);

  // Use UI modal workflow with Persian digits
  h.api.APP.openTotalAdjustModal();
  h.els.get('adjHoursIn').value = '۲';
  h.els.get('adjMinsIn').value = '۱۵';
  h.api.APP.updateTotalAdjustPreview();
  h.api.APP.requestConfirmTotalAdjust();
  h.api.APP.confirmTotalAdjust();

  const expected43h15m = 43 * 3600 + 15 * 60;
  assert.equal(h.api.grossTotalStudySec(), total45h30m);
  assert.equal(h.api.totalStudyAdjustmentsSec(), 2 * 3600 + 15 * 60);
  assert.equal(h.api.netTotalStudySec(), expected43h15m);
  // Lesson record MUST remain untouched
  assert.equal(math.spent, total45h30m);
  assert.equal(h.api.getDB().sessions[0].durationSec, total45h30m);
});

test('14. Manual total study time correction rejects over-deduction, negative, NaN, empty, decimal, invalid mins, and zero', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const now = clock.getNow();
  h.api.getDB().sessions.push({
    id: 's_1h',
    focusSessionId: 's_1h',
    startTs: now - 3600 * 1000,
    endTs: now,
    durationSec: 3600,
    catId: 1,
    taskId: 0,
    mode: 'free',
    updatedAt: now
  });

  // Direct API guards
  assert.equal(h.api.applyTotalStudyAdjustment({ deductedSec: 0 }).ok, false);
  assert.equal(h.api.applyTotalStudyAdjustment({ deductedSec: -60 }).ok, false);
  assert.equal(h.api.applyTotalStudyAdjustment({ deductedSec: NaN }).ok, false);
  assert.equal(h.api.applyTotalStudyAdjustment({ deductedSec: 3601 }).ok, false);
  assert.equal(h.api.applyTotalStudyAdjustment({ deductedSec: 10001 * 3600 }).ok, false);

  // Form parser guards
  h.api.APP.openTotalAdjustModal();
  const cases = [
    ['', ''],
    ['0', '0'],
    ['-1', '0'],
    ['1.5', '0'],
    ['abc', '10'],
    ['0', '60'],
    ['10001', '0'],
    ['2', '0'] // > 1h total
  ];
  for (const [hh, mm] of cases) {
    h.els.get('adjHoursIn').value = hh;
    h.els.get('adjMinsIn').value = mm;
    const p = h.api.APP._parseTotalAdjustInputs();
    assert.equal(p.ok, false, `Expected failure for h=${hh}, m=${mm}`);
  }
  assert.equal(h.api.getDB().studyAdjustments.length, 0);
  assert.equal(h.api.netTotalStudySec(), 3600);
});

test('15. Duplicate manual total adjustment ID is rejected idempotently', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const now = clock.getNow();
  h.api.getDB().sessions.push({
    id: 's_10h',
    focusSessionId: 's_10h',
    startTs: now - 10 * 3600 * 1000,
    endTs: now,
    durationSec: 10 * 3600,
    catId: 1,
    taskId: 0,
    mode: 'free',
    updatedAt: now
  });

  const r1 = h.api.applyTotalStudyAdjustment({ id: 'adj_fixed_001', deductedSec: 3600, reason: 'تست' });
  const r2 = h.api.applyTotalStudyAdjustment({ id: 'adj_fixed_001', deductedSec: 3600, reason: 'تست تکراری' });

  assert.equal(r1.ok, true);
  assert.equal(r2.ok, false);
  assert.equal(r2.duplicate, true);
  assert.equal(h.api.getDB().studyAdjustments.length, 1);
  assert.equal(h.api.netTotalStudySec(), 9 * 3600);
});

test('16. Corrected net total persists across reload and flows into Stats, Settings, Gamification, Ranking snapshot, and Weekly PDF', () => {
  const clock = createClockHarness();
  const h1 = createAppHarness({}, { clock });
  const now = clock.getNow();
  h1.api.getDB().sessions.push({
    id: 's_persist_1',
    focusSessionId: 's_persist_1',
    startTs: now - 10 * 3600 * 1000,
    endTs: now,
    durationSec: 10 * 3600,
    catId: 1,
    taskId: 0,
    mode: 'free',
    updatedAt: now
  });
  h1.api.applyTotalStudyAdjustment({ id: 'adj_persist_1', deductedSec: 2 * 3600, reason: 'اصلاح' });
  h1.api.saveDB();

  const h2 = createAppHarness(Object.fromEntries(h1.storageMap.entries()), { clock });
  assert.equal(h2.api.netTotalStudySec(), 8 * 3600);
  assert.equal(h2.api.calcGamification().totalSec, 8 * 3600);
  assert.equal(h2.api.COMMUNITY.buildMySnapshot().stats.totalStudySec, 8 * 3600);

  const statsHtml = h2.api.renderStatsTab();
  assert.ok(statsHtml.includes('open_total_adjust_btn'));
  assert.ok(statsHtml.includes('۸ ساعت'));
  assert.ok(statsHtml.includes('stats_adjustment_notice'));

  const settingsHtml = h2.api.renderSettingsView();
  assert.ok(settingsHtml.includes('settings_total_adjust_btn'));
  assert.ok(settingsHtml.includes('۸ ساعت'));

  const pdfHtml = h2.api.buildWeeklyReportPaperHtml(0);
  assert.ok(pdfHtml.includes('۸ ساعت'));
});

test('17. SMART_MERGE merges studyAdjustments uniquely by id across two devices without double deduction', () => {
  const sync = createAccountSyncHarness();
  const adjA = { id: 'adj_shared_1', deductedSec: 7200, ts: 1000, createdAt: 1000, reason: 'اصلاح', prevTotalSec: 36000, newTotalSec: 28800 };
  const adjB = { id: 'adj_dev_b_2', deductedSec: 1800, ts: 2000, createdAt: 2000, reason: 'اصلاح دوم', prevTotalSec: 28800, newTotalSec: 27000 };

  const localDb = {
    tasks: [], exams: [], reviewItems: [], flashcards: [],
    sessions: [{ id: 's1', focusSessionId: 's1', startTs: 100, endTs: 36100, durationSec: 36000, updatedAt: 1000 }],
    studyAdjustments: [adjA],
    meta: { completedFocusSessions: {} }
  };
  const remoteDb = {
    tasks: [], exams: [], reviewItems: [], flashcards: [],
    sessions: [{ id: 's1', focusSessionId: 's1', startTs: 100, endTs: 36100, durationSec: 36000, updatedAt: 1000 }],
    studyAdjustments: [{ ...adjA }, adjB],
    meta: { completedFocusSessions: {} }
  };

  const merged = sync.mergeDb(localDb, remoteDb);
  assert.equal(merged.studyAdjustments.length, 2);
  const totalAdj = merged.studyAdjustments.reduce((s, a) => s + a.deductedSec, 0);
  assert.equal(totalAdj, 9000);
});

test('18. SMART_MERGE blocks resurrecting stopped focus sessions and deduplicates by focusSessionId', () => {
  const sync = createAccountSyncHarness();
  const sid = 'fs_unique_abc';
  const localDb = {
    tasks: [], exams: [], reviewItems: [], flashcards: [],
    sessions: [
      { id: 'sess_1', focusSessionId: sid, startTs: 1000, endTs: 1801000, durationSec: 1800, updatedAt: 2000 }
    ],
    focus: null,
    studyAdjustments: [],
    meta: { completedFocusSessions: { [sid]: 2000 } }
  };
  const remoteDb = {
    tasks: [], exams: [], reviewItems: [], flashcards: [],
    // Duplicate session with different row id but SAME focusSessionId
    sessions: [
      { id: 'sess_dup_2', focusSessionId: sid, startTs: 1000, endTs: 1801000, durationSec: 1800, updatedAt: 2001 }
    ],
    // Stale running focus timer from before stop propagated!
    focus: { phase: 'work', state: 'running', sessionId: sid, startedAt: 1000, isPaused: false, segments: [{ startTs: 1000, endTs: 0 }] },
    studyAdjustments: [],
    meta: { completedFocusSessions: {} }
  };

  const merged = sync.mergeDb(localDb, remoteDb);
  assert.equal(merged.sessions.length, 1);
  assert.equal(merged.focus, null, 'Stopped focus timer must NEVER resurrect after SMART_MERGE');
  assert.equal(merged.meta.completedFocusSessions[sid], 2000);
});

test('19. Legacy sessions without focusSessionId stay intact and legacy focus migrates or drops safely', () => {
  const clock = createClockHarness();
  const now = clock.getNow();
  const legacyDb = {
    tasks: [{ id: 1, title: 'درس قدیمی', catId: 1, date: localKey(now), plannedMin: 60, spent: 3600, done: true }],
    sessions: [
      { id: 'legacy_row_1', startTs: now - 7200 * 1000, endTs: now - 3600 * 1000, durationSec: 3600, catId: 1, taskId: 1, mode: 'free' }
    ],
    exams: [],
    reviewItems: [],
    flashcards: [],
    focus: { phase: 'work', taskId: 1, catId: 1, isPom: false, startedAt: now - 600 * 1000, isPaused: false },
    meta: {}
  };
  const h = createAppHarness({ sts_v5_db: JSON.stringify(legacyDb) }, { clock });
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.getDB().sessions[0].id, 'legacy_row_1');
  assert.ok(h.api.getFocus().sessionId, 'Legacy focus should migrate with a generated sessionId');
  assert.equal(h.api.getFocus().state, 'running');
  assert.equal(h.api.liveFocusSec(), 600);
  const stop = h.api.stopFocusSession();
  assert.equal(stop.sec, 600);
  assert.equal(h.api.getDB().sessions.length, 2);
  assert.equal(h.api.netTotalStudySec(), 4200);

  // Stale focus referencing a sessionId already present in sessions must be dropped on load
  const staleDb = {
    ...legacyDb,
    sessions: [{ id: 'fs_done_99', focusSessionId: 'fs_done_99', startTs: now - 1800 * 1000, endTs: now - 600 * 1000, durationSec: 1200, catId: 1, taskId: 1, mode: 'free' }],
    focus: { phase: 'work', state: 'running', sessionId: 'fs_done_99', taskId: 1, catId: 1, startedAt: now - 1800 * 1000, isPaused: false, segments: [{ startTs: now - 1800 * 1000, endTs: 0 }] },
    meta: {}
  };
  const hStale = createAppHarness({ sts_v5_db: JSON.stringify(staleDb) }, { clock });
  assert.equal(hStale.api.getFocus(), null);
  assert.equal(hStale.api.getDB().sessions.length, 1);
  assert.equal(hStale.api.netTotalStudySec(), 1200);
});

test('20. Android notification events bind sessionId, reject stale stops, and deduplicate queued events', () => {
  const clock = createClockHarness();
  const pendingEvents = [];
  const h = createAppHarness({}, { clock, withAndroidBridge: true, pendingEvents });

  const s1 = h.api.startFocusSession(0);
  assert.equal(h.syncedTimers[h.syncedTimers.length - 1].sid, s1.sessionId);
  clock.advanceMin(15);

  // Two duplicate stop events + one stale event for a different sid arrive
  pendingEvents.push(
    { a: 'stop', t: clock.getNow(), sid: 'fs_old_stale' },
    { a: 'stop', t: clock.getNow(), sid: s1.sessionId },
    { a: 'stop', t: clock.getNow(), sid: s1.sessionId }
  );
  h.api.NATIVE.poll();

  assert.equal(h.api.getFocus(), null);
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.netTotalStudySec(), 15 * 60);

  // Verify Java notification handler wires EXTRA_SESSION_ID end-to-end
  const nh = fs.readFileSync(path.join(rootDir, 'app/src/main/java/com/smarttestsheet/app/NotificationHelper.java'), 'utf8');
  const sr = fs.readFileSync(path.join(rootDir, 'app/src/main/java/com/smarttestsheet/app/StudyReceiver.java'), 'utf8');
  assert.ok(nh.includes('EXTRA_SESSION_ID'));
  assert.ok(nh.includes('"sid"'));
  assert.ok(sr.includes('EXTRA_SESSION_ID'));
});

test('21. Transitive deduplication in app and SMART_MERGE collapses linked id/focusSessionId records', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const sync = createAccountSyncHarness();
  const recs = [
    { id: 'row_A', focusSessionId: 'fs_1', startTs: 1000, durationSec: 600, updatedAt: 100 },
    { id: 'fs_1', focusSessionId: 'fs_2', startTs: 1000, durationSec: 600, updatedAt: 200 },
    { id: 'row_C', focusSessionId: 'fs_2', startTs: 1000, durationSec: 600, updatedAt: 300 }
  ];
  const dedupedApp = h.api.deduplicateSessions(recs, {});
  assert.equal(dedupedApp.length, 1);
  assert.equal(dedupedApp[0].updatedAt, 300);

  const merged = sync.mergeDb(
    { tasks: [], exams: [], reviewItems: [], flashcards: [], sessions: [recs[0], recs[1]], studyAdjustments: [], meta: {} },
    { tasks: [], exams: [], reviewItems: [], flashcards: [], sessions: [recs[2]], studyAdjustments: [], meta: {} }
  );
  assert.equal(merged.sessions.length, 1);
  assert.equal(merged.sessions[0].updatedAt, 300);
});

test('22. COMMUNITY.buildMySnapshot deduplicates session counts and splits live midnight timer accurately', () => {
  const start = new Date(2026, 5, 10, 23, 40, 0, 0).getTime();
  const clock = createClockHarness(start);
  const h = createAppHarness({}, { clock });
  const db = h.api.getDB();
  db.categories.push({ id: 7, name: 'ریاضی', color: '#38bdf8' });
  db.sessions.push(
    { id: 's_a', focusSessionId: 'fs_dup', startTs: start - 3600 * 1000, durationSec: 1800, catId: 7, taskId: 0, mode: 'pom', updatedAt: 100 },
    { id: 's_b', focusSessionId: 'fs_dup', startTs: start - 3600 * 1000, durationSec: 1800, catId: 7, taskId: 0, mode: 'pom', updatedAt: 101 }
  );
  h.api.startFocusSession(0);
  h.api.getFocus().catId = 7;
  clock.advanceMin(35); // 20m before midnight, 15m after midnight

  const snap = h.api.COMMUNITY.buildMySnapshot();
  assert.equal(snap.stats.sessionsCount, 1);
  assert.equal(snap.stats.forestTrees, 1);
  assert.equal(snap.studyStyle.preferredMode, 'pom');
  assert.equal(snap.studyStyle.avgSessionMin, 30);
  // Today (day 2) should only include the 15m studied after midnight, NOT the full 35m
  assert.equal(snap.stats.todayStudySec, 15 * 60);
  assert.equal(snap.studyStyle.todaySubjects[0].sec, 15 * 60);
  assert.equal(snap.stats.totalStudySec, 1800 + 35 * 60);
  assert.equal(snap.studyStyle.subjects[0].sec, 1800 + 35 * 60);
});

test('23. Closing the total study adjustment modal clears draft so stale confirm cannot run', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const now = clock.getNow();
  h.api.getDB().sessions.push({
    id: 's_modal_1', focusSessionId: 's_modal_1', startTs: now - 10 * 3600 * 1000,
    endTs: now, durationSec: 10 * 3600, catId: 1, taskId: 0, mode: 'free', updatedAt: now
  });
  h.api.APP.openTotalAdjustModal();
  h.els.get('adjHoursIn').value = '2';
  h.els.get('adjMinsIn').value = '0';
  h.api.APP.requestConfirmTotalAdjust();
  // User dismisses modal via Escape / backdrop / Cancel
  h.api.closeModal();
  assert.equal(h.api.UI.totalAdjustDraft, null);
  h.api.APP.confirmTotalAdjust();
  assert.equal(h.api.getDB().studyAdjustments.length, 0);
  assert.equal(h.api.netTotalStudySec(), 10 * 3600);
});

test('24. Manual task deletion tombstones focusSessionId too so deleted session cannot resurrect on sync', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const sync = createAccountSyncHarness();
  const tk = h.api.dateKey();
  const task = addLessonTask(h.api, 901, 'فیزیک', tk);
  const now = clock.getNow();
  h.api.getDB().sessions.push(
    { id: 'row_local_1', focusSessionId: 'fs_del_901', startTs: now - 3600 * 1000, endTs: now, durationSec: 3600, catId: 1, taskId: task.id, mode: 'free', segments: [{ startTs: now - 3600 * 1000, endTs: now }], updatedAt: now - 1000 }
  );
  h.api.getDB().tasks = [task];
  h.api.reconcileTaskStudyDuration(task, 0, now);
  assert.equal(h.api.getDB().sessions.length, 0);
  assert.ok(h.api.getDB().meta.sessionDeletions.row_local_1 > 0);
  assert.ok(h.api.getDB().meta.sessionDeletions.fs_del_901 > 0);

  // Remote device still has the old session under a different row id but same focusSessionId
  const remoteDb = {
    tasks: [], exams: [], reviewItems: [], flashcards: [],
    sessions: [{ id: 'row_remote_2', focusSessionId: 'fs_del_901', startTs: now - 3600 * 1000, durationSec: 3600, catId: 1, taskId: task.id, updatedAt: now - 1000 }],
    studyAdjustments: [],
    meta: {}
  };
  const merged = sync.mergeDb(h.api.getDB(), remoteDb);
  assert.equal(merged.sessions.length, 0);
});

test('25. startBreakSession rejects expectedSessionId when idle and NATIVE.poll ignores stale break next during active work', () => {
  const clock = createClockHarness();
  const pendingEvents = [];
  const h = createAppHarness({}, { clock, withAndroidBridge: true, pendingEvents });

  // Idle: stale expectedSessionId must NOT start an orphaned break
  const badBrk = h.api.startBreakSession(5, clock.getNow(), { expectedSessionId: 'fs_stale_001' });
  assert.equal(badBrk.ok, false);
  assert.equal(badBrk.reason, 'session_mismatch');
  assert.equal(h.api.getFocus(), null);

  // Active work session must NOT be stopped by a stale queued 'next' event
  const s = h.api.startFocusSession(0);
  clock.advanceMin(12);
  pendingEvents.push({ a: 'next', t: clock.getNow() - 60000 });
  h.api.NATIVE.poll();
  assert.equal(h.api.getFocus().sessionId, s.sessionId);
  assert.equal(h.api.getDB().sessions.length, 0);
});

test('26. SMART_MERGE compares focus.updatedAt before startedAt and caps extreme adjustment values', () => {
  const sync = createAccountSyncHarness();
  const localDb = {
    tasks: [], exams: [], reviewItems: [], flashcards: [], sessions: [],
    focus: { phase: 'work', state: 'running', sessionId: 'fs_live_1', startedAt: 1000, updatedAt: 1000, isPaused: false, segments: [{ startTs: 1000, endTs: 0 }] },
    studyAdjustments: [{ id: 'adj_bad', deductedSec: 999999 * 3600, ts: 1000 }],
    meta: {}
  };
  const remoteDb = {
    tasks: [], exams: [], reviewItems: [], flashcards: [], sessions: [],
    focus: { phase: 'work', state: 'paused', sessionId: 'fs_live_1', startedAt: 1000, updatedAt: 5000, isPaused: true, segments: [{ startTs: 1000, endTs: 5000 }] },
    studyAdjustments: [{ id: 'adj_ok', deductedSec: 3600, ts: 2000 }],
    meta: {}
  };
  const merged = sync.mergeDb(localDb, remoteDb);
  assert.equal(merged.focus.state, 'paused');
  assert.equal(merged.focus.isPaused, true);
  assert.equal(merged.studyAdjustments.length, 1);
  assert.equal(merged.studyAdjustments[0].id, 'adj_ok');
});

test('27. NotificationHelper supersedes queued break with stop for the same sessionId', () => {
  const nh = fs.readFileSync(path.join(rootDir, 'app/src/main/java/com/smarttestsheet/app/NotificationHelper.java'), 'utf8');
  assert.ok(nh.includes('"brk".equals(action) && "stop".equals(exAction)'));
  assert.ok(nh.includes('"stop".equals(action) && "brk".equals(exAction)'));
});

test('28. Quick manual total-time correction button appears in all 4 Today timer states and works idempotently', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const db = h.api.getDB();
  const now = clock.getNow();
  db.sessions.push({
    id: 'ses_quick_ui_1',
    focusSessionId: 'ses_quick_ui_1',
    startTs: now - 3 * 3600 * 1000,
    endTs: now,
    durationSec: 3 * 3600,
    catId: 0,
    taskId: 0,
    mode: 'free'
  });
  h.api.saveDB();

  // State 1: idle
  db.focus = null;
  let html = h.api.renderTodayTab();
  assert.ok(html.includes('data-testid="quick_total_adjust_btn"'));
  assert.ok(html.includes('کم کردن ساعت مطالعه (در صورت باگ یا مشکل)'));
  assert.ok(html.includes('APP.openTotalAdjustModal()'));

  // State 2: work (running)
  db.focus = { phase: 'work', state: 'running', sessionId: 'fs_ui_2', taskId: 0, catId: 0, isPom: false, startedAt: now, originStartedAt: now, endAt: 0, cycle: 0, pausedElapsedSec: 0, isPaused: false, segments: [{ startTs: now, endTs: 0 }] };
  html = h.api.renderTodayTab();
  assert.ok(html.includes('data-testid="quick_total_adjust_btn"'));
  assert.ok(html.includes('کم کردن ساعت مطالعه (در صورت باگ یا مشکل)'));

  // State 3: break
  db.focus = { phase: 'break', state: 'idle', sessionId: '', taskId: 0, catId: 0, isPom: false, startedAt: now, endAt: now + 300000, cycle: 1, pausedElapsedSec: 0, isPaused: false, segments: [] };
  html = h.api.renderTodayTab();
  assert.ok(html.includes('data-testid="quick_total_adjust_btn"'));
  assert.ok(html.includes('کم کردن ساعت مطالعه (در صورت باگ یا مشکل)'));

  // State 4: breakDone
  db.focus = { phase: 'breakDone', state: 'idle', sessionId: '', taskId: 0, catId: 0, isPom: false, startedAt: now, endAt: now, cycle: 1, pausedElapsedSec: 0, isPaused: false, segments: [] };
  html = h.api.renderTodayTab();
  assert.ok(html.includes('data-testid="quick_total_adjust_btn"'));
  assert.ok(html.includes('کم کردن ساعت مطالعه (در صورت باگ یا مشکل)'));

  // Open modal via the button handler and deduct 1h30m using Persian digits; repeated confirm must be idempotent
  h.api.APP.openTotalAdjustModal();
  h.els.get('adjHoursIn').value = '۱';
  h.els.get('adjMinsIn').value = '۳۰';
  h.api.APP.requestConfirmTotalAdjust();
  const beforeDay = h.api.dayStudySec(localKey(now));
  h.api.APP.confirmTotalAdjust();
  h.api.APP.confirmTotalAdjust();
  assert.equal(Math.round(h.api.netTotalStudySec()), 90 * 60);
  assert.equal(Math.round(h.api.dayStudySec(localKey(now))), Math.round(beforeDay));
  assert.equal(db.sessions[0].durationSec, 3 * 3600);
});

test('29. APP.flushDB persists dirty state without bumping updatedAt or triggering cloud sync', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  let syncCalls = 0;
  h.sandbox.ACCOUNT_SYNC = { onLocalDbChanged: () => { syncCalls++; } };

  h.api.saveDB();
  assert.equal(syncCalls, 1);
  const tsAfterSave = h.api.getDB().meta.updatedAt;

  // Unchanged state: flushDB must be a no-op
  clock.advanceMin(5);
  h.api.APP.flushDB();
  assert.equal(h.api.getDB().meta.updatedAt, tsAfterSave);
  assert.equal(syncCalls, 1);

  // Dirty in-memory mutation: flushDB persists it without bumping updatedAt or triggering cloud sync
  h.api.getDB().profile.goal = 'هدف جدید آزمایشی';
  h.api.APP.flushDB();
  assert.equal(h.api.getDB().meta.updatedAt, tsAfterSave);
  assert.equal(syncCalls, 1);
  const persisted = JSON.parse(h.storageMap.get('sts_v5_db'));
  assert.equal(persisted.profile.goal, 'هدف جدید آزمایشی');
});

test('30. readRawKV reconciles native SQLite and localStorage by meta.updatedAt', () => {
  const newerLocal = JSON.stringify({ meta: { updatedAt: 2000 }, tasks: [], sessions: [], studyAdjustments: [] });
  const olderNative = JSON.stringify({ meta: { updatedAt: 1000 }, tasks: [], sessions: [], studyAdjustments: [] });

  const h1 = createAppHarness(
    { sts_v5_db: newerLocal },
    { withAndroidBridge: true, nativeDbGet: () => olderNative }
  );
  assert.equal(h1.api.readRawKV('sts_v5_db'), newerLocal);

  // When native is newer, native wins
  const h2 = createAppHarness(
    { sts_v5_db: olderNative },
    { withAndroidBridge: true, nativeDbGet: () => newerLocal }
  );
  assert.equal(h2.api.readRawKV('sts_v5_db'), newerLocal);

  // When native is corrupt, valid localStorage wins
  const h3 = createAppHarness(
    { sts_v5_db: newerLocal },
    { withAndroidBridge: true, nativeDbGet: () => '{CORRUPT' }
  );
  assert.equal(h3.api.readRawKV('sts_v5_db'), newerLocal);
});

