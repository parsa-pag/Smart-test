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
      dateKey, addDays, fmtHMS, formatDurationLong, fmtJalali,
      splitIntervalByLocalDay, sumSecForDays, weekDays,
      allStudyEvents, liveFocusSec, activeTaskElapsedSec, dayStudySec, weekSummary,
      dayStudyAdjustmentsSec, totalStudyAdjustmentsSec, grossTotalStudySec, netTotalStudySec,
      rawDayStudySec, applyDailyStudyAdjustment, applyTotalStudyAdjustment,
      getTaskRecordedSessionSec, getTaskSessions, reconcileTaskStudyDuration, deduplicateSessions, normalizeStudyAdjustments,
      normalizeFocusState, normalizeLoadedDB, loadDB, readRawKV, saveDB, flushDB,
      startFocusSession, toggleFocusPause, stopFocusSession, startBreakSession, finishBreakSession,
      calcGamification, calcStreak, getKonkurCountdownInfo, calendarDaysBetween,
      THEMES, THEME_ENGINE, applyTheme,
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
    'focusClock', 'focusSub', 'nextTaskSelect',
    'tfTitle', 'tfDesc', 'tfTests', 'tfFrom', 'tfTo', 'tfLiveDur', 'tfLiveDurWrap',
    'tfLiveDurPreview', 'tfTimeWrap', 'tfMdTime', 'tfMdLive', 'tfRep',
    'tfExcludeStats', 'tfExcludeStudyTime', 'tfCatChips', 'tfActChips',
    'adjDateIn', 'adjDayPreviewBox', 'adjDayErrorBox', 'adjDayConfirmBtn'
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
    documentElement: {
      style: {
        _vars: {},
        setProperty(k, v) { this._vars[k] = String(v); },
        removeProperty(k) { delete this._vars[k]; }
      },
      dataset: {}, lang: 'fa', dir: 'rtl'
    },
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

  const ackedIds = [];
  let intervalCount = 0;
  let globalTickFn = null;
  const ab = {
    dbGet: k => options.nativeDbGet ? options.nativeDbGet(k) : (storageMap.has(k) ? storageMap.get(k) : null),
    dbPut: (k, v) => {
      if (options.nativeDbPut) return options.nativeDbPut(k, v);
      if (!options.nativeDbGet) storageMap.set(k, String(v));
      return true;
    },
    dbRemove: k => storageMap.delete(k),
    setSystemBars: () => {},
    pending() {
      const out = androidPendingEvents.splice(0, androidPendingEvents.length);
      return JSON.stringify(out);
    },
    peekPending: options.useAckBridge ? () => JSON.stringify(androidPendingEvents.slice()) : undefined,
    ackPending: options.useAckBridge ? (idsJson) => {
      const ids = JSON.parse(idsJson || '[]');
      ids.forEach(id => ackedIds.push(id));
      for (let i = androidPendingEvents.length - 1; i >= 0; i--) {
        if (androidPendingEvents[i] && ids.includes(androidPendingEvents[i].id)) {
          androidPendingEvents.splice(i, 1);
        }
      }
    } : undefined,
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
    setInterval: (fn, ms) => {
      intervalCount++;
      if (ms === 1000) globalTickFn = fn;
      return intervalCount;
    },
    clearInterval: () => {},
    requestAnimationFrame: cb => { if (cb) cb(); },
    Math, JSON, Number, String, Boolean, Array, Object, Set, Map, RegExp, Intl, Error, Promise,
    Date: clock.FakeDate,
    performance: options.performance || undefined,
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
      setItem: (k, v) => {
        if (options.localStorageSetItem) return options.localStorageSetItem(k, v, storageMap);
        storageMap.set(k, String(v));
      },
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
    ackedIds,
    getIntervalCount: () => intervalCount,
    runGlobalTick: () => { if (globalTickFn) globalTickFn(); },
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

test('8. Pause and resume across midnight attributes 100% of active duration to session start day', () => {
  const start = new Date(2026, 5, 10, 23, 30, 0, 0).getTime();
  const clock = createClockHarness(start);
  const h = createAppHarness({}, { clock });
  const day1 = localKey(start);
  const day2 = localKey(start + 2 * 3600 * 1000);

  h.api.startFocusSession(0);
  clock.advanceMin(20); // 23:50 (20m studied)
  h.api.toggleFocusPause();
  clock.advanceMin(30); // 00:20 (paused across midnight)
  h.api.toggleFocusPause();
  clock.advanceMin(25); // 00:45 (25m more studied after midnight)

  // Live attribution stays 100% on start day (day1)
  assert.equal(h.api.liveFocusSec(day1), 45 * 60);
  assert.equal(h.api.liveFocusSec(day2), 0);

  const stop = h.api.stopFocusSession();
  assert.equal(stop.sec, 45 * 60);
  assert.equal(h.api.dayStudySec(day1), 45 * 60);
  assert.equal(h.api.dayStudySec(day2), 0);
  assert.equal(h.api.netTotalStudySec(), 45 * 60);
  const savedSess = h.api.getDB().sessions[h.api.getDB().sessions.length - 1];
  assert.equal(savedSess.studyDateKey, day1);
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

test('22. COMMUNITY.buildMySnapshot deduplicates session counts and attributes overnight live timer to start date', () => {
  const start = new Date(2026, 5, 10, 23, 40, 0, 0).getTime();
  const day1 = localKey(start);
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
  clock.advanceMin(35); // 23:40 -> 00:15 (all 35m belong to day 1 start date)

  const snap = h.api.COMMUNITY.buildMySnapshot();
  assert.equal(snap.stats.sessionsCount, 1);
  assert.equal(snap.stats.forestTrees, 1);
  assert.equal(snap.studyStyle.preferredMode, 'pom');
  assert.equal(snap.studyStyle.avgSessionMin, 30);
  // Day 2 (today) is 0 because overnight live session belongs 100% to day 1 (yesterday)
  assert.equal(snap.stats.todayStudySec, 0);
  assert.equal(snap.studyStyle.todaySubjects.length, 0);
  const day1Entry = snap.studyStyle.daily7.find(d => d.d === day1);
  assert.ok(day1Entry);
  assert.equal(day1Entry.sec, 1800 + 35 * 60);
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
  assert.ok(html.includes('APP.openDailyAdjustModal()'));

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

  // Open daily modal via Home button handler and deduct 1h30m using Persian digits; repeated confirm must be idempotent
  // Only today's study time decreases; lifetime total and underlying session remain intact.
  const beforeTotal = Math.round(h.api.netTotalStudySec());
  h.api.APP.openDailyAdjustModal();
  h.els.get('adjHoursIn').value = '۱';
  h.els.get('adjMinsIn').value = '۳۰';
  h.api.APP.requestConfirmDailyAdjust();
  h.api.APP.confirmDailyAdjust();
  h.api.APP.confirmDailyAdjust();
  assert.equal(Math.round(h.api.dayStudySec(localKey(now))), 90 * 60);
  assert.equal(Math.round(h.api.netTotalStudySec()), beforeTotal);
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

/* ==================== PHASE 1C.2 RELIABILITY REGRESSION TESTS ==================== */

test('31. Rapid repeated Start clicks keep a single session, single interval, and single sessionId', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const initialIntervals = h.getIntervalCount();

  const r1 = h.api.startFocusSession(0);
  const r2 = h.api.startFocusSession(0);
  const r3 = h.api.startFocusSession(0);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'already_running');
  assert.equal(r3.ok, false);
  assert.equal(h.api.getFocus().sessionId, r1.sessionId);
  assert.equal(h.getIntervalCount(), initialIntervals);

  clock.advanceMin(10);
  const stop = h.api.stopFocusSession();
  assert.equal(stop.ok, true);
  assert.equal(stop.sec, 600);
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.getDB().sessions[0].durationSec, 600);
});

test('32. Rapid repeated Stop and double Finish clicks finalize exactly once', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const s = h.api.startFocusSession(0);
  clock.advanceMin(15);

  const stops = [
    h.api.stopFocusSession(clock.getNow()),
    h.api.stopFocusSession(clock.getNow()),
    h.api.stopFocusSession(clock.getNow())
  ];
  assert.equal(stops[0].ok, true);
  assert.equal(stops[0].sec, 900);
  assert.equal(stops[1].ok, false);
  assert.equal(stops[1].reason, 'idle');
  assert.equal(stops[2].ok, false);

  const persisted = JSON.parse(h.storageMap.get('sts_v5_db'));
  assert.equal(persisted.sessions.length, 1);
  assert.equal(persisted.sessions[0].id, s.sessionId);
  assert.equal(persisted.sessions[0].durationSec, 900);
});

test('33. Stop while paused records exact active duration and excludes paused time', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  h.api.startFocusSession(0);
  clock.advanceMin(12);
  const p = h.api.toggleFocusPause(clock.getNow());
  assert.equal(p.ok, true);
  assert.equal(p.state, 'paused');

  // Sit paused for 45 minutes — must NEVER be counted
  clock.advanceMin(45);
  const stop = h.api.stopFocusSession(clock.getNow());
  assert.equal(stop.ok, true);
  assert.equal(stop.sec, 12 * 60);
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.getDB().sessions[0].durationSec, 12 * 60);
});

test('34. Resume after pause and repeated pause/resume preserve exact cumulative elapsed duration', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  h.api.startFocusSession(0);
  clock.advanceMin(10);

  // Explicit targetState prevents double-pause
  assert.equal(h.api.toggleFocusPause(clock.getNow(), { targetState: 'paused' }).ok, true);
  const dblPause = h.api.toggleFocusPause(clock.getNow(), { targetState: 'paused' });
  assert.equal(dblPause.ok, false);
  assert.equal(dblPause.reason, 'invalid_transition');

  clock.advanceMin(20); // paused
  assert.equal(h.api.toggleFocusPause(clock.getNow(), { targetState: 'running' }).ok, true);
  const dblResume = h.api.toggleFocusPause(clock.getNow(), { targetState: 'running' });
  assert.equal(dblResume.ok, false);
  assert.equal(dblResume.reason, 'invalid_transition');

  clock.advanceMin(5);
  const stop = h.api.stopFocusSession(clock.getNow());
  assert.equal(stop.ok, true);
  assert.equal(stop.sec, 15 * 60);
  assert.equal(h.api.getDB().sessions.length, 1);
});

test('35. Restart during active session restores running state, sessionId, and exact duration', () => {
  const clock = createClockHarness();
  const h1 = createAppHarness({}, { clock });
  const s = h1.api.startFocusSession(0);
  clock.advanceMin(10);
  h1.api.flushDB();
  const saved = h1.storageMap.get('sts_v5_db');

  // App closed for 15 more minutes while session active
  clock.advanceMin(15);
  const h2 = createAppHarness({ sts_v5_db: saved }, { clock });
  assert.equal(h2.api.getFocus().phase, 'work');
  assert.equal(h2.api.getFocus().state, 'running');
  assert.equal(h2.api.getFocus().sessionId, s.sessionId);
  assert.equal(Math.round(h2.api.activeTaskElapsedSec()), 25 * 60);

  const stop = h2.api.stopFocusSession(clock.getNow());
  assert.equal(stop.ok, true);
  assert.equal(stop.sec, 25 * 60);
  assert.equal(h2.api.getDB().sessions.length, 1);
});

test('36. Restart during paused session preserves paused state and does not count offline pause gap', () => {
  const clock = createClockHarness();
  const h1 = createAppHarness({}, { clock });
  const s = h1.api.startFocusSession(0);
  clock.advanceMin(8);
  h1.api.toggleFocusPause(clock.getNow());
  const saved = h1.storageMap.get('sts_v5_db');

  clock.advanceMin(120); // 2 hours closed while paused
  const h2 = createAppHarness({ sts_v5_db: saved }, { clock });
  assert.equal(h2.api.getFocus().sessionId, s.sessionId);
  assert.equal(h2.api.getFocus().isPaused, true);
  assert.equal(h2.api.getFocus().state, 'paused');
  assert.equal(Math.round(h2.api.activeTaskElapsedSec()), 8 * 60);

  // Resume for 7 more minutes then stop
  h2.api.toggleFocusPause(clock.getNow());
  clock.advanceMin(7);
  const stop = h2.api.stopFocusSession(clock.getNow());
  assert.equal(stop.ok, true);
  assert.equal(stop.sec, 15 * 60);
  assert.equal(h2.api.getDB().sessions.length, 1);
});

test('37. Background/foreground transitions and delayed timer callback calculate exact duration without drift', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  h.api.UI.focusMode = 'pom';
  h.api.getDB().settings.pomWork = 25;
  h.api.getDB().settings.pomBreak = 5;
  h.api.startFocusSession(0, { mode: 'pom' });

  h.triggerVisibility('hidden');
  // Delayed callback fires 40 minutes late (15 minutes past Pomodoro end)
  clock.advanceMin(40);
  h.triggerVisibility('visible');
  h.runGlobalTick();

  const db = h.api.getDB();
  assert.equal(db.sessions.length, 1);
  assert.equal(db.sessions[0].durationSec, 25 * 60);
  assert.equal(db.focus.phase, 'break');
});

test('38. Backward system clock jump uses monotonic anchor so elapsed time never goes negative or freezes', () => {
  const clock = createClockHarness();
  let monoMs = 1000;
  const fakePerf = { now: () => monoMs };
  const h = createAppHarness({}, { clock, performance: fakePerf });

  h.api.startFocusSession(0);
  // 5 real minutes pass on both clocks
  monoMs += 5 * 60 * 1000;
  clock.advanceMin(5);
  assert.equal(Math.round(h.api.activeTaskElapsedSec()), 5 * 60);

  // System clock jumps backward by 10 minutes (now BEFORE startTs!)
  clock.advanceMin(-10);
  assert.equal(Math.round(h.api.activeTaskElapsedSec()), 5 * 60);

  // 2 more monotonic minutes elapse while wall clock is still behind startTs
  monoMs += 2 * 60 * 1000;
  clock.advanceMin(2);
  const stop = h.api.stopFocusSession(clock.getNow());
  assert.equal(stop.ok, true);
  assert.equal(stop.sec, 7 * 60);
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.getDB().sessions[0].durationSec, 7 * 60);
});

test('39. Persistence failure on native dbPut returning false rolls back stopFocusSession safely without losing session', () => {
  const clock = createClockHarness();
  let failWrite = false;
  const h = createAppHarness({}, {
    clock,
    withAndroidBridge: true,
    nativeDbPut: (k, v) => {
      if (failWrite) return false;
      h.storageMap.set(k, String(v));
      return true;
    }
  });
  const s = h.api.startFocusSession(0);
  clock.advanceMin(20);

  // Simulate rejected persistence write
  failWrite = true;
  const failedStop = h.api.stopFocusSession(clock.getNow());
  assert.equal(failedStop.ok, false);
  assert.equal(failedStop.reason, 'persist_failed');
  // Session MUST stay active and NOT marked completed or silently dropped
  assert.ok(h.api.getFocus() !== null);
  assert.equal(h.api.getFocus().sessionId, s.sessionId);
  assert.equal(h.api.getFocus().state, 'running');
  assert.equal(h.api.getDB().sessions.length, 0);
  assert.equal(Boolean(h.api.getDB().meta.completedFocusSessions && h.api.getDB().meta.completedFocusSessions[s.sessionId]), false);

  // Once storage recovers, retrying Stop saves the session exactly once
  failWrite = false;
  const okStop = h.api.stopFocusSession(clock.getNow());
  assert.equal(okStop.ok, true);
  assert.equal(okStop.sec, 20 * 60);
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.getFocus(), null);
});

test('40. Persistence failure in PWA localStorage rolls back start, pause, and stop transitions safely', () => {
  const clock = createClockHarness();
  let failLocal = false;
  const h = createAppHarness({}, {
    clock,
    localStorageSetItem: (k, v, map) => {
      if (failLocal) throw new Error('QuotaExceededError');
      map.set(k, String(v));
    }
  });

  failLocal = true;
  const badStart = h.api.startFocusSession(0);
  assert.equal(badStart.ok, false);
  assert.equal(badStart.reason, 'persist_failed');
  assert.equal(h.api.getFocus(), null);

  failLocal = false;
  const s = h.api.startFocusSession(0);
  clock.advanceMin(6);

  failLocal = true;
  const badPause = h.api.toggleFocusPause(clock.getNow());
  assert.equal(badPause.ok, false);
  assert.equal(badPause.reason, 'persist_failed');
  assert.equal(h.api.getFocus().isPaused, false);
  assert.equal(h.api.getFocus().sessionId, s.sessionId);
});

test('41. trimIdleFocus preserves real pause/resume gaps and rolls back if persistence fails', () => {
  const clock = createClockHarness();
  let failWrite = false;
  const h = createAppHarness({}, {
    clock,
    withAndroidBridge: true,
    nativeDbPut: (k, v) => {
      if (failWrite) return false;
      h.storageMap.set(k, String(v));
      return true;
    }
  });

  const t0 = clock.getNow();
  h.api.startFocusSession(0);
  clock.advanceMin(30); // [t0, t0+30m]
  h.api.toggleFocusPause(clock.getNow());
  clock.advanceMin(60); // 60m real pause gap
  h.api.toggleFocusPause(clock.getNow());
  clock.advanceMin(180); // [t0+90m, t0+270m] -> total active 210m

  // Trim to 120m (2h) while persistence fails first
  failWrite = true;
  const failRes = h.api.APP.trimIdleFocus(120 * 60);
  assert.equal(failRes.ok, false);
  assert.equal(failRes.reason, 'persist_failed');
  assert.equal(h.api.getFocus().phase, 'work');
  assert.equal(h.api.getFocus().isPaused, false);
  assert.equal(h.api.getDB().sessions.length, 0);

  // Now allow save and trim to 120m
  failWrite = false;
  const okRes = h.api.APP.trimIdleFocus(120 * 60);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.sec, 120 * 60);
  assert.equal(h.api.getDB().sessions.length, 1);
  const segs = h.api.getDB().sessions[0].segments;
  assert.equal(segs.length, 2);
  assert.equal(segs[0].startTs, t0);
  assert.equal(segs[0].endTs, t0 + 30 * 60 * 1000);
  assert.equal(segs[1].startTs, t0 + 90 * 60 * 1000);
  assert.equal(segs[1].endTs, t0 + 180 * 60 * 1000);
});

test('42. Android peekPending/ackPending retains notification stop event when persistence fails and acks after success', () => {
  const clock = createClockHarness();
  let failWrite = true;
  const pendingEvents = [];
  const h = createAppHarness({}, {
    clock,
    withAndroidBridge: true,
    useAckBridge: true,
    pendingEvents,
    nativeDbPut: (k, v) => {
      if (failWrite) return false;
      h.storageMap.set(k, String(v));
      return true;
    }
  });
  failWrite = false;
  const s = h.api.startFocusSession(0);
  clock.advanceMin(15);

  pendingEvents.push({ id: 'ev_101', a: 'stop', t: clock.getNow(), sid: s.sessionId });
  failWrite = true;
  h.api.NATIVE.poll();

  // Event MUST remain queued and NOT acknowledged when persistence failed
  assert.equal(pendingEvents.length, 1);
  assert.equal(h.ackedIds.length, 0);
  assert.equal(h.api.getFocus().sessionId, s.sessionId);
  assert.equal(h.api.getDB().sessions.length, 0);

  // Storage recovers -> retry poll commits once and acknowledges event
  failWrite = false;
  h.api.NATIVE.poll();
  assert.equal(pendingEvents.length, 0);
  assert.deepEqual(h.ackedIds, ['ev_101']);
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.getDB().sessions[0].durationSec, 15 * 60);
});

test('43. Legacy string task IDs are preserved across lesson timer start, stop, stats, and auto-switch', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const db = h.api.getDB();
  db.categories.push({ id: 1, name: 'زیست', color: '#22c55e' });
  db.tasks.push(
    { id: 'task_str_a', title: 'فصل ۱ زیست', catId: 1, kind: 'day', date: localKey(clock.getNow()), mode: 'live', spent: 0, done: false },
    { id: 'task_str_b', title: 'فصل ۲ زیست', catId: 1, kind: 'day', date: localKey(clock.getNow()), mode: 'live', spent: 0, done: false }
  );
  h.api.saveDB();

  const s1 = h.api.startFocusSession('task_str_a');
  assert.equal(s1.ok, true);
  assert.equal(s1.taskId, 'task_str_a');
  clock.advanceMin(10);

  // Switch from A to B automatically finalizes A once and starts B cleanly
  const s2 = h.api.startFocusSession('task_str_b', { autoSwitch: true });
  assert.equal(s2.ok, true);
  assert.equal(s2.taskId, 'task_str_b');
  clock.advanceMin(20);
  h.api.stopFocusSession(clock.getNow());

  assert.equal(db.sessions.length, 2);
  assert.equal(db.tasks.find(t => t.id === 'task_str_a').spent, 10 * 60);
  assert.equal(db.tasks.find(t => t.id === 'task_str_b').spent, 20 * 60);
  assert.equal(Math.round(h.api.netTotalStudySec()), 30 * 60);
});

test('44. Live focus appears consistently in weekSummary.byCat and renderStatsTab totals', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const db = h.api.getDB();
  db.categories.push({ id: 7, name: 'فیزیک', color: '#38bdf8' });
  db.tasks.push({ id: 701, title: 'موج', catId: 7, kind: 'day', date: localKey(clock.getNow()), mode: 'live', spent: 0, done: false });
  h.api.saveDB();

  h.api.startFocusSession(701);
  clock.advanceMin(15);

  const ws = h.api.weekSummary(0);
  assert.equal(Math.round(ws.totalSec), 15 * 60);
  assert.equal(Math.round(ws.byCat[7] || 0), 15 * 60);
  const statsHtml = h.api.renderStatsTab();
  assert.ok(statsHtml.includes('فیزیک'));
});

test('45. SMART_MERGE prevents resurrecting a cleared break timer over a newer null-focus state', () => {
  const sync = createAccountSyncHarness();
  const localDb = {
    tasks: [], exams: [], reviewItems: [], flashcards: [], sessions: [],
    focus: null,
    meta: { updatedAt: 9000 }
  };
  const remoteDb = {
    tasks: [], exams: [], reviewItems: [], flashcards: [], sessions: [],
    focus: { phase: 'break', state: 'idle', sessionId: '', startedAt: 5000, updatedAt: 5000, endAt: 8000 },
    meta: { updatedAt: 5000 }
  };
  const merged = sync.mergeDb(localDb, remoteDb);
  assert.equal(merged.focus, null);
});

/* ==================== PHASE 1C.3 CONSISTENCY & DATE INTEGRITY TESTS ==================== */

test('46. Daily, weekly, monthly, and total totals stay consistent across sessions, non-overlapping time tasks, and normalized legacyLog keys', () => {
  const now = new Date(2026, 5, 10, 15, 0, 0, 0).getTime(); // Wed 2026-06-10
  const clock = createClockHarness(now);
  const h = createAppHarness({}, { clock });
  const db = h.api.getDB();
  const today = localKey(now);
  const yesterday = h.api.addDays(today, -1);

  db.categories.push({ id: 1, name: 'شیمی', color: '#f59e0b' });
  // Stopwatch session today (30m) + duplicate record that MUST be deduplicated
  db.sessions.push(
    { id: 'ses_c1', focusSessionId: 'fs_c1', startTs: now - 3600000, endTs: now - 1800000, durationSec: 1800, catId: 1, taskId: 10, mode: 'free', updatedAt: 100 },
    { id: 'ses_c1_dup', focusSessionId: 'fs_c1', startTs: now - 3600000, endTs: now - 1800000, durationSec: 1800, catId: 1, taskId: 10, mode: 'free', updatedAt: 90 }
  );
  // Task 10 is mode:'time' but HAS a session -> MUST NOT double count
  db.tasks.push({ id: 10, title: 'شیمی فصل ۱', catId: 1, kind: 'day', date: today, mode: 'time', from: '10:00', to: '11:00', done: true, doneDay: today, spent: 1800 });
  // Task 11 is mode:'time' with NO session -> MUST count (45m = 2700s)
  db.tasks.push({ id: 11, title: 'شیمی فصل ۲', catId: 1, kind: 'day', date: today, mode: 'time', from: '11:00', to: '11:45', done: true, doneDay: today, spent: 0 });
  // Legacy log with unpadded date key '2026-6-9' -> MUST normalize to '2026-06-09' (1h = 3600s)
  db.legacyLog = { '2026-6-9': 3600 };
  h.api.saveDB();

  assert.equal(Math.round(h.api.dayStudySec(today)), 1800 + 2700);
  assert.equal(Math.round(h.api.dayStudySec(yesterday)), 3600);
  const wd0 = h.api.weekDays(0);
  assert.equal(Math.round(h.api.sumSecForDays(wd0)), 1800 + 2700 + 3600);
  assert.equal(Math.round(h.api.weekSummary(0).totalSec), 1800 + 2700 + 3600);
  const d30 = [...Array(30)].map((_, i) => h.api.addDays(today, i - 29));
  assert.equal(Math.round(h.api.sumSecForDays(d30)), 1800 + 2700 + 3600);
  assert.equal(Math.round(h.api.netTotalStudySec()), 1800 + 2700 + 3600);
});

test('47. Manual study-time subtraction rolls back cleanly on persistence failure and persists across restart', () => {
  const clock = createClockHarness();
  let failWrite = false;
  const h1 = createAppHarness({}, {
    clock,
    withAndroidBridge: true,
    nativeDbPut: (k, v) => {
      if (failWrite) return false;
      h1.storageMap.set(k, String(v));
      return true;
    }
  });
  const db = h1.api.getDB();
  const now = clock.getNow();
  db.sessions.push({ id: 'ses_adj_1', focusSessionId: 'ses_adj_1', startTs: now - 10800000, endTs: now, durationSec: 10800, catId: 0, taskId: 0, mode: 'free' });
  h1.api.saveDB();

  failWrite = true;
  const failed = h1.api.applyTotalStudyAdjustment({ id: 'adj_fail_1', deductedSec: 3600, reason: 'تست خطا' });
  assert.equal(failed.ok, false);
  assert.equal(db.studyAdjustments.length, 0);
  assert.equal(Math.round(h1.api.netTotalStudySec()), 10800);

  failWrite = false;
  const ok = h1.api.applyTotalStudyAdjustment({ id: 'adj_ok_1', deductedSec: 3600, reason: 'اصلاح' });
  assert.equal(ok.ok, true);
  assert.equal(Math.round(h1.api.netTotalStudySec()), 7200);
  assert.equal(db.sessions[0].durationSec, 10800); // lesson/session untouched

  // Simulate full restart
  const saved = h1.storageMap.get('sts_v5_db');
  const h2 = createAppHarness({ sts_v5_db: saved }, { clock });
  assert.equal(Math.round(h2.api.netTotalStudySec()), 7200);
  assert.equal(Math.round(h2.api.totalStudyAdjustmentsSec()), 3600);
  assert.equal(h2.api.getDB().sessions[0].durationSec, 10800);
});

test('48. Manual subtraction button keeps exact Persian label and never produces negative totals', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const db = h.api.getDB();
  const now = clock.getNow();
  db.sessions.push({ id: 'ses_lbl_1', focusSessionId: 'ses_lbl_1', startTs: now - 1800000, endTs: now, durationSec: 1800, catId: 0, taskId: 0, mode: 'free' });
  h.api.saveDB();

  const html = h.api.renderTodayTab();
  assert.ok(html.includes('کم کردن ساعت مطالعه (در صورت باگ یا مشکل)'));
  assert.equal((html.match(/data-testid="quick_total_adjust_btn"/g) || []).length, 1);

  const over = h.api.applyTotalStudyAdjustment({ id: 'adj_over', deductedSec: 3600 });
  assert.equal(over.ok, false);
  assert.equal(Math.round(h.api.netTotalStudySec()), 1800);
});

test('49. Midnight crossing across month and year boundaries uses local dates without UTC shift', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });

  // Month boundary: 2026-06-30 23:45 -> 2026-07-01 00:25 (40m)
  const juneStart = new Date(2026, 5, 30, 23, 45, 0, 0).getTime();
  const juneParts = h.api.splitIntervalByLocalDay(juneStart, 40 * 60);
  assert.equal(juneParts.length, 2);
  assert.equal(juneParts[0].d, '2026-06-30');
  assert.equal(Math.round(juneParts[0].sec), 15 * 60);
  assert.equal(juneParts[1].d, '2026-07-01');
  assert.equal(Math.round(juneParts[1].sec), 25 * 60);

  // Year boundary: 2026-12-31 23:50 -> 2027-01-01 00:20 (30m)
  const yearStart = new Date(2026, 11, 31, 23, 50, 0, 0).getTime();
  const yearParts = h.api.splitIntervalByLocalDay(yearStart, 30 * 60);
  assert.equal(yearParts.length, 2);
  assert.equal(yearParts[0].d, '2026-12-31');
  assert.equal(Math.round(yearParts[0].sec), 10 * 60);
  assert.equal(yearParts[1].d, '2027-01-01');
  assert.equal(Math.round(yearParts[1].sec), 20 * 60);
  assert.equal(h.api.addDays('2026-12-31', 1), '2027-01-01');
  assert.ok(h.api.fmtJalali('2027-01-01').length > 0);
});

test('50. Global free-study and individual task sessions stay distinct without double counting', () => {
  const clock = createClockHarness();
  const h = createAppHarness({}, { clock });
  const db = h.api.getDB();
  db.categories.push({ id: 3, name: 'ریاضی', color: '#3b82f6' });
  db.tasks.push({ id: 301, title: 'انتگرال', catId: 3, kind: 'day', date: localKey(clock.getNow()), mode: 'live', spent: 0, done: false });
  h.api.saveDB();

  // 15m free study
  h.api.startFocusSession(0);
  clock.advanceMin(15);
  h.api.stopFocusSession(clock.getNow());

  // 25m individual task study
  h.api.startFocusSession(301);
  clock.advanceMin(25);
  h.api.stopFocusSession(clock.getNow());

  assert.equal(db.sessions.length, 2);
  assert.equal(db.tasks[0].spent, 25 * 60);
  assert.equal(Math.round(h.api.dayStudySec(localKey(clock.getNow()))), 40 * 60);
  assert.equal(Math.round(h.api.netTotalStudySec()), 40 * 60);
});

test('51. COMMUNITY.buildMySnapshot reflects single-instant net total, daily7 start-date attribution, week, and subject breakdown consistently', () => {
  const now = new Date(2026, 5, 10, 23, 50, 0, 0).getTime();
  const clock = createClockHarness(now);
  const h = createAppHarness({}, { clock });
  const db = h.api.getDB();
  db.profile = { registered: true, userId: 'u_test_1', displayName: 'پارسا', avatar: '🎓', isPrivate: false };
  db.categories.push({ id: 5, name: 'ادبیات', color: '#a855f7' });
  db.sessions.push({
    id: 'ses_comm_1', focusSessionId: 'ses_comm_1',
    startTs: now - 7200 * 1000, endTs: now - 3600 * 1000,
    durationSec: 3600, catId: 5, taskId: 0, mode: 'free'
  });
  h.api.applyTotalStudyAdjustment({ id: 'adj_comm_1', deductedSec: 600, ts: now });

  // Active 20m session started before midnight on 2026-06-10 and running into 2026-06-11
  h.api.startFocusSession(0);
  clock.advanceMin(20); // 2026-06-11 00:10

  const snap = h.api.COMMUNITY.buildMySnapshot();
  assert.equal(snap.stats.totalStudySec, 3600 - 600 + 1200);
  assert.equal(snap.stats.todayStudySec, 0); // Day 2 (2026-06-11) has 0; entire session belongs to 2026-06-10
  const dailyStart = snap.studyStyle.daily7.find(d => d.d === '2026-06-10');
  assert.ok(dailyStart);
  assert.equal(dailyStart.sec, 3600 + 1200);
  const dailyToday = snap.studyStyle.daily7.find(d => d.d === '2026-06-11');
  assert.ok(dailyToday);
  assert.equal(dailyToday.sec, 0);
});

test('52. SMART_MERGE preserves legacyLog max, unique studyAdjustments, and deduplicated sessions across devices', () => {
  const sync = createAccountSyncHarness();
  const localDb = {
    tasks: [], exams: [], reviewItems: [], flashcards: [],
    sessions: [{ id: 's1', focusSessionId: 'fs_1', startTs: 1000, endTs: 2800000, durationSec: 1800, catId: 1, taskId: 0, updatedAt: 10 }],
    studyAdjustments: [{ id: 'adj_1', deductedSec: 600, ts: 1000 }],
    legacyLog: { '2026-05-01': 1200, '2026-05-02': 3000 },
    meta: { updatedAt: 2000 }
  };
  const remoteDb = {
    tasks: [], exams: [], reviewItems: [], flashcards: [],
    sessions: [{ id: 's1_copy', focusSessionId: 'fs_1', startTs: 1000, endTs: 2800000, durationSec: 1800, catId: 1, taskId: 0, updatedAt: 12 }],
    studyAdjustments: [
      { id: 'adj_1', deductedSec: 600, ts: 1000 },
      { id: 'adj_2', deductedSec: 300, ts: 2000 }
    ],
    legacyLog: { '2026-05-01': 2400, '2026-05-03': 900 },
    meta: { updatedAt: 2500 }
  };
  const merged = sync.mergeDb(localDb, remoteDb);
  assert.equal(merged.sessions.length, 1);
  assert.equal(merged.studyAdjustments.length, 2);
  assert.equal(merged.studyAdjustments.reduce((a, x) => a + x.deductedSec, 0), 900);
  assert.equal(merged.legacyLog['2026-05-01'], 2400);
  assert.equal(merged.legacyLog['2026-05-02'], 3000);
  assert.equal(merged.legacyLog['2026-05-03'], 900);
});

test('53. Delayed Pomodoro with active monotonic clock clamps to f.endAt and NATIVE.poll retains brkend on persistence failure', () => {
  const clock = createClockHarness();
  let monoMs = 1000;
  let failWrite = false;
  const pendingEvents = [];
  const h = createAppHarness({}, {
    clock,
    performance: { now: () => monoMs },
    withAndroidBridge: true,
    useAckBridge: true,
    pendingEvents,
    nativeDbPut: (k, v) => {
      if (failWrite) return false;
      h.storageMap.set(k, String(v));
      return true;
    }
  });
  h.api.getDB().settings.pomWork = 25;
  h.api.getDB().settings.pomBreak = 5;
  h.api.startFocusSession(0, { mode: 'pom' });

  // Both wall and monotonic clocks advance 40m (15m past 25m Pomodoro end)
  monoMs += 40 * 60 * 1000;
  clock.advanceMin(40);
  h.runGlobalTick();

  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.getDB().sessions[0].durationSec, 25 * 60);
  assert.equal(h.api.getFocus().phase, 'break');

  // Now simulate brkend arriving while persistence fails -> event MUST remain queued
  pendingEvents.push({ id: 'ev_brk_1', a: 'brkend', t: clock.getNow() });
  failWrite = true;
  h.api.NATIVE.poll();
  assert.equal(pendingEvents.length, 1);
  assert.equal(h.ackedIds.length, 0);
  assert.equal(h.api.getFocus().phase, 'break');

  // Storage recovers -> retry transitions to breakDone and acks event
  failWrite = false;
  h.api.NATIVE.poll();
  assert.equal(pendingEvents.length, 0);
  assert.deepEqual(h.ackedIds, ['ev_brk_1']);
  assert.equal(h.api.getFocus().phase, 'breakDone');
});

test('54. Overnight 23:59->00:10 and 22:00->01:30 sessions credit 100% to start date across stops, duplicate stops, stats, and streak', () => {
  // Scenario A: 23:59 -> 00:10
  const s1Start = new Date(2026, 7, 14, 23, 59, 0, 0).getTime();
  const c1 = createClockHarness(s1Start);
  const h1 = createAppHarness({}, { clock: c1 });
  const dayA1 = localKey(s1Start);
  const dayA2 = localKey(s1Start + 2 * 3600 * 1000);
  h1.api.startFocusSession(0);
  c1.advanceMin(11); // 00:10
  const stop1 = h1.api.stopFocusSession();
  const dupStop = h1.api.stopFocusSession(); // Duplicate stop must be no-op
  assert.equal(stop1.sec, 11 * 60);
  assert.equal(dupStop.ok, false);
  assert.equal(dupStop.sec, 0);
  assert.equal(h1.api.dayStudySec(dayA1), 11 * 60);
  assert.equal(h1.api.dayStudySec(dayA2), 0);
  assert.equal(h1.api.getDB().sessions[0].studyDateKey, dayA1);

  // Scenario B: 22:00 -> 01:30 with pause/resume
  const s2Start = new Date(2026, 7, 20, 22, 0, 0, 0).getTime();
  const c2 = createClockHarness(s2Start);
  const h2 = createAppHarness({}, { clock: c2 });
  const dayB1 = localKey(s2Start);
  const dayB2 = localKey(s2Start + 5 * 3600 * 1000);
  h2.api.startFocusSession(0);
  c2.advanceMin(90); // 23:30
  h2.api.toggleFocusPause();
  c2.advanceMin(45); // 00:15 (paused)
  h2.api.toggleFocusPause();
  c2.advanceMin(75); // 01:30 (total active = 165m)
  h2.api.stopFocusSession();
  assert.equal(h2.api.dayStudySec(dayB1), 165 * 60);
  assert.equal(h2.api.dayStudySec(dayB2), 0);
  assert.equal(h2.api.netTotalStudySec(), 165 * 60);
});

test('55. App kill and reopen after midnight preserves overnight studyDateKey without splitting or shifting to stop day', () => {
  const start = new Date(2026, 8, 5, 23, 50, 0, 0).getTime();
  const c1 = createClockHarness(start);
  const h1 = createAppHarness({}, { clock: c1 });
  const day1 = localKey(start);
  const day2 = localKey(start + 3 * 3600 * 1000);
  h1.api.startFocusSession(0);
  assert.equal(h1.api.getFocus().studyDateKey, day1);

  // Advance clock across midnight and simulate reopen from persisted sts_v5_db
  c1.advanceMin(35); // 00:25 next day
  const savedJson = h1.storageMap.get('sts_v5_db');
  const h2 = createAppHarness({ sts_v5_db: savedJson }, { clock: c1 });
  assert.equal(h2.api.getFocus().studyDateKey, day1);
  assert.equal(h2.api.liveFocusSec(day1), 35 * 60);
  assert.equal(h2.api.liveFocusSec(day2), 0);

  const stopped = h2.api.stopFocusSession();
  assert.equal(stopped.sec, 35 * 60);
  assert.equal(h2.api.dayStudySec(day1), 35 * 60);
  assert.equal(h2.api.dayStudySec(day2), 0);
});

test('56. Manual session reconciliation and DST/month boundary always attribute whole duration to startDate', () => {
  const clock = createClockHarness(new Date(2026, 2, 21, 23, 40, 0, 0).getTime());
  const h = createAppHarness({}, { clock });
  const startTs = new Date(2026, 2, 21, 23, 40, 0, 0).getTime();
  const endTs = new Date(2026, 2, 22, 1, 15, 0, 0).getTime();

  h.api.getDB().sessions.push({
    id: 'ses_overnight_rec',
    focusSessionId: 'ses_overnight_rec',
    startTs,
    endTs,
    durationSec: 95 * 60,
    catId: 0,
    taskId: 0,
    mode: 'free'
  });
  assert.equal(h.api.dayStudySec('2026-03-21'), 95 * 60);
  assert.equal(h.api.dayStudySec('2026-03-22'), 0);
});

test('57. Konkur countdown computes exact integer calendar days across DST, renders Home pill, and clears in Settings', () => {
  const clock = createClockHarness(new Date(2026, 5, 10, 23, 55, 0, 0).getTime()); // 2026-06-10 23:55
  const h = createAppHarness({}, { clock });
  const db = h.api.getDB();

  // Unset -> set:false and omitted from Today header
  assert.equal(h.api.getKonkurCountdownInfo().set, false);
  assert.ok(!h.api.renderTodayTab().includes('data-testid="konkur_countdown_badge"'));

  // Future date (10 calendar days ahead even at 23:55!)
  db.settings.examDate = '2026-06-20';
  const futureInfo = h.api.getKonkurCountdownInfo('2026-06-10');
  assert.equal(futureInfo.set, true);
  assert.equal(futureInfo.daysLeft, 10);
  assert.equal(futureInfo.state, 'upcoming');
  const todayHtml = h.api.renderTodayTab();
  assert.ok(todayHtml.includes('data-testid="konkur_countdown_badge"'));
  assert.ok(todayHtml.includes('۱۰ روز تا کنکور'));

  // Today == Konkur date
  db.settings.examDate = '2026-06-10';
  const todayInfo = h.api.getKonkurCountdownInfo('2026-06-10');
  assert.equal(todayInfo.daysLeft, 0);
  assert.equal(todayInfo.state, 'today');
  assert.ok(todayInfo.label.includes('امروز روز کنکور است'));

  // Past date
  db.settings.examDate = '2026-06-05';
  const pastInfo = h.api.getKonkurCountdownInfo('2026-06-10');
  assert.equal(pastInfo.daysLeft, -5);
  assert.equal(pastInfo.state, 'past');
  assert.ok(pastInfo.label.includes('تاریخ کنکور گذشته است'));

  // Integer day diff across DST spring-forward boundary
  assert.equal(h.api.calendarDaysBetween('2026-03-20', '2026-03-25'), 5);

  // Settings tab renders input & clear controls, and clearing hides badge
  const settingsHtml = h.api.renderSettingsView();
  assert.ok(settingsHtml.includes('data-testid="settings_exam_date_input"'));
  assert.ok(settingsHtml.includes('data-testid="clear_exam_date_btn"'));
  assert.ok(settingsHtml.includes('تاریخ برگزاری کنکور'));
  h.api.APP.setSetting('examDate', '');
  assert.equal(h.api.getKonkurCountdownInfo().set, false);
  assert.ok(!h.api.renderTodayTab().includes('data-testid="konkur_countdown_badge"'));
});

test('58. Konkur countdown handles leap years, month boundaries, Persian digits/ZWNJ, and all 41 theme CSS definitions', () => {
  const clock = createClockHarness(new Date(2024, 1, 28, 23, 50, 0, 0).getTime());
  const h = createAppHarness({}, { clock });
  const db = h.api.getDB();

  // Leap year Feb 28 -> Mar 1 is exact 2 calendar days (includes Feb 29)
  assert.equal(h.api.calendarDaysBetween('2024-02-28', '2024-03-01'), 2);
  // Non-leap year Feb 28 -> Mar 1 is exact 1 calendar day
  assert.equal(h.api.calendarDaysBetween('2026-02-28', '2026-03-01'), 1);

  // Persian digits + ZWNJ + slash separators normalize cleanly across year boundary
  db.settings.examDate = '۲۰۲۷/\u200C01/02';
  const yrInfo = h.api.getKonkurCountdownInfo('2026-12-30');
  assert.equal(yrInfo.set, true);
  assert.equal(yrInfo.examDate, '2027-01-02');
  assert.equal(yrInfo.daysLeft, 3);

  // Verify all 41+ themes apply cleanly and define CSS tokens used by Konkur pill & AI UI
  const themeIds = Object.keys(h.api.THEMES || {});
  assert.ok(themeIds.length >= 41, `Expected at least 41 themes in THEME_REGISTRY, found ${themeIds.length}`);
  const fullThemeCss = h.api.THEME_ENGINE.buildCSS();
  for (const tid of themeIds) {
    const spec = h.api.applyTheme(tid, { skipSave: true, skipStamp: true });
    const vars = (spec && spec.vars) || {};
    const clsKey = tid.replace(/[^a-zA-Z0-9_-]/g, '-');
    assert.ok(h.doc.body.className.includes(`theme-${clsKey}`), `Body class missing theme-${clsKey}`);
    assert.ok(fullThemeCss.includes(`body.theme-${clsKey}{`), `buildCSS missing rule for ${tid}`);
    assert.ok(vars['--accent'], `Theme ${tid} must define --accent`);
    assert.ok(vars['--accent-soft'], `Theme ${tid} must define --accent-soft`);
    assert.ok(vars['--text'], `Theme ${tid} must define --text`);
    assert.ok(vars['--ok-soft'] && vars['--ok-text'], `Theme ${tid} must define --ok-* tokens`);
    assert.ok(vars['--warn-soft'] && vars['--warn-text'], `Theme ${tid} must define --warn-* tokens`);
    assert.ok(vars['--surface'] && vars['--surface-2'], `Theme ${tid} must define --surface tokens`);
  }
  const indexHtml = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/index.html'), 'utf8');
  const styleBlock = indexHtml.slice(indexHtml.indexOf('<style>'), indexHtml.indexOf('</style>'));
  assert.ok(styleBlock.includes('.konkur-pill{') || styleBlock.includes('.konkur-pill {'));
});

test('59. Daily timer correction reduces ONLY target day without changing lifetime total or other dates, rejects over-deduction & duplicates', () => {
  const todayTs = new Date(2026, 11, 19, 15, 0, 0, 0).getTime(); // 2026-12-19
  const yestTs = new Date(2026, 11, 18, 12, 0, 0, 0).getTime();  // 2026-12-18
  const prevTs = new Date(2026, 11, 17, 12, 0, 0, 0).getTime();  // 2026-12-17
  const clock = createClockHarness(todayTs);
  const h = createAppHarness({}, { clock });
  const db = h.api.getDB();
  db.settings.dailyGoalHours = 2;
  db.profile = { registered: true, userId: 'u_daily_1', displayName: 'پارسا', avatar: '🎓', isPrivate: false };
  db.sessions.push(
    { id: 's_17', focusSessionId: 's_17', studyDateKey: '2026-12-17', startTs: prevTs, endTs: prevTs + 7200 * 1000, durationSec: 7200, catId: 1, taskId: 0, mode: 'free' },
    { id: 's_18', focusSessionId: 's_18', studyDateKey: '2026-12-18', startTs: yestTs, endTs: yestTs + 7200 * 1000, durationSec: 7200, catId: 1, taskId: 0, mode: 'free' },
    { id: 's_19', focusSessionId: 's_19', studyDateKey: '2026-12-19', startTs: todayTs - 3 * 3600 * 1000, endTs: todayTs, durationSec: 3 * 3600, catId: 1, taskId: 0, mode: 'free' }
  );
  assert.equal(h.api.netTotalStudySec(todayTs), 7 * 3600);
  assert.equal(h.api.calcStreak(todayTs), 3);

  // Reject invalid / over-deduction
  assert.equal(h.api.applyDailyStudyAdjustment({ dateKey: '2026-12-19', deductedSec: 0 }).ok, false);
  assert.equal(h.api.applyDailyStudyAdjustment({ dateKey: '2026-12-19', deductedSec: -60 }).ok, false);
  assert.equal(h.api.applyDailyStudyAdjustment({ dateKey: '2026-12-19', deductedSec: 4 * 3600 }).ok, false);
  assert.equal(h.api.applyDailyStudyAdjustment({ dateKey: 'invalid-date', deductedSec: 60 }).ok, false);

  // Deduct 90m from today (2026-12-19) -> today drops 3h -> 1h30m, streak drops 3 -> 2, lifetime stays 7h!
  const r1 = h.api.applyDailyStudyAdjustment({ id: 'd_adj_1', dateKey: '2026-12-19', deductedSec: 90 * 60, ts: todayTs });
  assert.equal(r1.ok, true);
  assert.equal(r1.newDaySec, 90 * 60);

  // Duplicate ID must be rejected idempotently
  const rDup = h.api.applyDailyStudyAdjustment({ id: 'd_adj_1', dateKey: '2026-12-19', deductedSec: 90 * 60, ts: todayTs });
  assert.equal(rDup.ok, false);
  assert.equal(rDup.duplicate, true);

  assert.equal(Math.round(h.api.dayStudySec('2026-12-19', todayTs)), 90 * 60);
  assert.equal(Math.round(h.api.dayStudySec('2026-12-18', todayTs)), 2 * 3600);
  assert.equal(Math.round(h.api.dayStudySec('2026-12-17', todayTs)), 2 * 3600);
  assert.equal(Math.round(h.api.netTotalStudySec(todayTs)), 7 * 3600);
  assert.equal(Math.round(h.api.totalStudyAdjustmentsSec()), 0);
  assert.equal(Math.round(h.api.dayStudyAdjustmentsSec('2026-12-19')), 90 * 60);
  assert.equal(h.api.calcStreak(todayTs), 2);
  assert.equal(db.sessions[2].durationSec, 3 * 3600);

  const ws = h.api.weekSummary(0, todayTs);
  const dec19Row = ws.days.find(d => d.key === '2026-12-19');
  assert.equal(dec19Row.sec, 90 * 60);
  assert.equal(ws.totalSec, 90 * 60); // 2026-12-19 is Saturday (start of new week)

  const snap = h.api.COMMUNITY.buildMySnapshot();
  assert.equal(snap.stats.todayStudySec, 90 * 60);
  assert.equal(snap.stats.totalStudySec, 7 * 3600);
  assert.equal(snap.stats.weekStudySec, 90 * 60);

  const statsHtml = h.api.renderStatsTab();
  assert.ok(statsHtml.includes('۷ ساعت')); // lifetime total unchanged
  assert.ok(statsHtml.includes('۱:۳۰'));   // today reduced cleanly
});

test('60. Reducing a historical day leaves today and other dates untouched and persists across reload', () => {
  const todayTs = new Date(2026, 11, 19, 15, 0, 0, 0).getTime();
  const yestTs = new Date(2026, 11, 18, 12, 0, 0, 0).getTime();
  const clock = createClockHarness(todayTs);
  const h1 = createAppHarness({}, { clock });
  const db = h1.api.getDB();
  db.sessions.push(
    { id: 's_h_18', focusSessionId: 's_h_18', studyDateKey: '2026-12-18', startTs: yestTs, endTs: yestTs + 5400 * 1000, durationSec: 5400, catId: 1, taskId: 0, mode: 'free' },
    { id: 's_h_19', focusSessionId: 's_h_19', studyDateKey: '2026-12-19', startTs: todayTs - 3600 * 1000, endTs: todayTs, durationSec: 3600, catId: 1, taskId: 0, mode: 'free' }
  );
  h1.api.APP.openDailyAdjustModal('2026-12-18');
  h1.els.get('adjHoursIn').value = '0';
  h1.els.get('adjMinsIn').value = '30';
  h1.api.APP.requestConfirmDailyAdjust();
  h1.api.APP.confirmDailyAdjust();
  h1.api.saveDB();

  const h2 = createAppHarness(Object.fromEntries(h1.storageMap.entries()), { clock });
  assert.equal(Math.round(h2.api.dayStudySec('2026-12-18', todayTs)), 3600);
  assert.equal(Math.round(h2.api.dayStudySec('2026-12-19', todayTs)), 3600);
  assert.equal(Math.round(h2.api.netTotalStudySec(todayTs)), 9000);
  assert.equal(h2.api.getDB().sessions[0].durationSec, 5400);
  const prevWeek = h2.api.weekSummary(-1, todayTs);
  const fri = prevWeek.days.find(d => d.key === '2026-12-18');
  assert.equal(fri.sec, 3600);
});

test('61. Backdated missed study entry (time task completion AND manual live task) credits Dec 18, NOT Dec 19', () => {
  const todayTs = new Date(2026, 11, 19, 14, 0, 0, 0).getTime(); // 2026-12-19
  const clock = createClockHarness(todayTs);
  const h = createAppHarness({}, { clock });
  const db = h.api.getDB();
  db.settings.dailyGoalHours = 1;
  db.profile = { registered: true, userId: 'u_back_1', displayName: 'پارسا', avatar: '🎓', isPrivate: false };
  db.categories.push({ id: 1, name: 'فیزیک', color: '#3b82f6' });

  // 1) Time-based task created for Dec 18 (90m) and completed today (Dec 19)
  db.tasks.push({
    id: 701, kind: 'day', date: '2026-12-18', title: 'فیزیک دیروز', mode: 'time',
    from: '10:00', to: '11:30', catId: 1, done: false, doneDay: null, spent: 0
  });
  h.api.APP.toggleTaskDone(701);
  assert.equal(db.tasks[0].done, true);
  assert.equal(db.tasks[0].doneDay, '2026-12-18');
  assert.equal(Math.round(h.api.dayStudySec('2026-12-18', todayTs)), 90 * 60);
  assert.equal(Math.round(h.api.dayStudySec('2026-12-19', todayTs)), 0);

  // 2) Live task created directly on Dec 18 via saveTask with 30m duration
  h.api.APP.openTaskModal('2026-12-18', 0);
  h.els.get('tfTitle').value = 'تست جبرانی دیروز';
  h.api.APP.tfSetMode('live');
  h.els.get('tfLiveDur').value = '30';
  h.api.APP.saveTask(0, 0, '2026-12-18');
  assert.equal(Math.round(h.api.dayStudySec('2026-12-18', todayTs)), 120 * 60);
  assert.equal(Math.round(h.api.dayStudySec('2026-12-19', todayTs)), 0);

  // Legacy polluted doneDay pointing to Dec 19 on a Dec 18 time task must still credit Dec 18
  db.tasks.push({
    id: 702, kind: 'day', date: '2026-12-18', title: 'تکمیل‌شده قدیمی', mode: 'time',
    from: '14:00', to: '14:30', catId: 1, done: true, doneDay: '2026-12-19', spent: 0
  });
  assert.equal(Math.round(h.api.dayStudySec('2026-12-18', todayTs)), 150 * 60);
  assert.equal(Math.round(h.api.dayStudySec('2026-12-19', todayTs)), 0);
  assert.equal(h.api.calcStreak(todayTs), 1); // Dec 18 satisfies 1h goal
  const snap = h.api.COMMUNITY.buildMySnapshot();
  assert.equal(snap.stats.todayStudySec, 0);
  assert.equal(snap.stats.totalStudySec, 150 * 60);
});

test('62. Editing stopwatch-based task from yesterday on today credits added 30m to original study date (same-day & mismatched session)', () => {
  const todayTs = new Date(2026, 11, 19, 10, 0, 0, 0).getTime(); // 2026-12-19
  const yestTs = new Date(2026, 11, 18, 16, 0, 0, 0).getTime();  // 2026-12-18
  const clock = createClockHarness(todayTs);
  const h = createAppHarness({}, { clock });
  const db = h.api.getDB();

  // Case A: Dec 18 task with Dec 18 stopwatch session (40m) -> edited today to 70m (+30m)
  const taskA = { id: 801, kind: 'day', date: '2026-12-18', title: 'ریاضی دیروز', mode: 'live', catId: 1, done: true, doneDay: '2026-12-18', spent: 40 * 60 };
  db.tasks.push(taskA);
  db.sessions.push({
    id: 'sw_yest_1', focusSessionId: 'sw_yest_1', studyDateKey: '2026-12-18',
    originStartedAt: yestTs, startTs: yestTs, endTs: yestTs + 40 * 60000,
    segments: [{ startTs: yestTs, endTs: yestTs + 40 * 60000 }],
    durationSec: 40 * 60, catId: 1, taskId: 801, mode: 'free', updatedAt: yestTs
  });

  h.api.APP.openTaskModal('2026-12-18', 801);
  h.els.get('tfTitle').value = 'ریاضی دیروز';
  h.els.get('tfLiveDur').value = '70';
  h.api.APP.saveTask(801, 0, '2026-12-18');

  assert.equal(taskA.spent, 70 * 60);
  assert.equal(db.sessions[0].studyDateKey, '2026-12-18');
  assert.equal(db.sessions[0].originStartedAt, yestTs);
  assert.equal(Math.round(h.api.dayStudySec('2026-12-18', todayTs)), 70 * 60);
  assert.equal(Math.round(h.api.dayStudySec('2026-12-19', todayTs)), 0);

  // Repeated save without changing duration produces zero duplicate accounting
  h.api.APP.openTaskModal('2026-12-18', 801);
  h.api.APP.saveTask(801, 0, '2026-12-18');
  assert.equal(Math.round(h.api.dayStudySec('2026-12-18', todayTs)), 70 * 60);
  assert.equal(Math.round(h.api.dayStudySec('2026-12-19', todayTs)), 0);

  // Case B: Dec 18 task whose stopwatch session was actually started Dec 19 (20m) -> edited to 50m (+30m)
  // Stopwatch session stays on Dec 19 (20m); manually added 30m goes to Dec 18 (task's original date)!
  const taskB = { id: 802, kind: 'day', date: '2026-12-18', title: 'شیمی دیروز', mode: 'live', catId: 1, done: false, spent: 20 * 60 };
  db.tasks.push(taskB);
  db.sessions.push({
    id: 'sw_today_on_yest', focusSessionId: 'sw_today_on_yest', studyDateKey: '2026-12-19',
    originStartedAt: todayTs - 20 * 60000, startTs: todayTs - 20 * 60000, endTs: todayTs,
    durationSec: 20 * 60, catId: 1, taskId: 802, mode: 'free', updatedAt: todayTs
  });

  h.api.APP.openTaskModal('2026-12-18', 802);
  h.els.get('tfTitle').value = 'شیمی دیروز';
  h.els.get('tfLiveDur').value = '50';
  h.api.APP.saveTask(802, 0, '2026-12-18');

  assert.equal(taskB.spent, 50 * 60);
  assert.equal(Math.round(h.api.dayStudySec('2026-12-18', todayTs)), 100 * 60); // 70m (A) + 30m manual (B)
  assert.equal(Math.round(h.api.dayStudySec('2026-12-19', todayTs)), 20 * 60);  // actual stopwatch start date preserved
  assert.equal(Math.round(h.api.netTotalStudySec(todayTs)), 120 * 60);
});

test('63. Editing legacy string-ID older task and today task keeps distinct dates with no duplicate accounting', () => {
  const todayTs = new Date(2026, 11, 19, 12, 0, 0, 0).getTime();
  const oldTs = new Date(2026, 11, 10, 15, 0, 0, 0).getTime();
  const clock = createClockHarness(todayTs);
  const h = createAppHarness({}, { clock });
  const db = h.api.getDB();

  const oldTask = { id: 'legacy_old_1', kind: 'day', date: '2026-12-10', title: 'ادبیات قدیمی', mode: 'live', catId: 1, spent: 1800 };
  const todayTask = { id: 'today_live_1', kind: 'day', date: '2026-12-19', title: 'زیست امروز', mode: 'live', catId: 1, spent: 1200 };
  db.tasks.push(oldTask, todayTask);
  db.sessions.push(
    { id: 's_old_leg', startTs: oldTs, durationSec: 1800, catId: 1, taskId: 'legacy_old_1', mode: 'free', updatedAt: oldTs },
    { id: 's_tod_leg', startTs: todayTs - 1200000, durationSec: 1200, catId: 1, taskId: 'today_live_1', mode: 'free', updatedAt: todayTs }
  );

  h.api.reconcileTaskStudyDuration(oldTask, 3600, todayTs);
  h.api.reconcileTaskStudyDuration(oldTask, 3600, todayTs + 1000); // repeat edit
  h.api.reconcileTaskStudyDuration(todayTask, 2400, todayTs);
  h.api.reconcileTaskStudyDuration(todayTask, 2400, todayTs + 1000); // repeat edit

  assert.equal(db.sessions.length, 2);
  assert.equal(db.sessions[0].studyDateKey, '2026-12-10');
  assert.equal(db.sessions[0].durationSec, 3600);
  assert.equal(db.sessions[1].studyDateKey, '2026-12-19');
  assert.equal(db.sessions[1].durationSec, 2400);
  assert.equal(Math.round(h.api.dayStudySec('2026-12-10', todayTs)), 3600);
  assert.equal(Math.round(h.api.dayStudySec('2026-12-19', todayTs)), 2400);
  assert.equal(Math.round(h.api.netTotalStudySec(todayTs)), 6000);
});

test('64. Overnight session with pause/resume, app restart, and next-day edit stays 100% attributed to start date', () => {
  const startTs = new Date(2026, 11, 18, 23, 30, 0, 0).getTime(); // 2026-12-18 23:30
  const clock = createClockHarness(startTs);
  const h1 = createAppHarness({}, { clock });
  const t = { id: 950, kind: 'day', date: '2026-12-18', title: 'شب‌خوانی', mode: 'live', catId: 1, spent: 0, done: false };
  h1.api.getDB().tasks.push(t);
  h1.api.saveDB();

  h1.api.startFocusSession(950, { nowTs: startTs });
  clock.advanceMin(20); // 23:50
  h1.api.toggleFocusPause(clock.getNow());
  clock.advanceMin(25); // 2026-12-19 00:15 (paused across midnight)
  h1.api.saveDB();

  // Simulate app kill/reopen after midnight
  const h2 = createAppHarness(Object.fromEntries(h1.storageMap.entries()), { clock });
  assert.equal(h2.api.getFocus().studyDateKey, '2026-12-18');
  h2.api.toggleFocusPause(clock.getNow()); // resume at 00:15
  clock.advanceMin(15); // 00:30
  h2.api.stopFocusSession(clock.getNow());

  // Total recorded: 20m + 15m = 35m, 100% on 2026-12-18
  assert.equal(Math.round(h2.api.dayStudySec('2026-12-18', clock.getNow())), 35 * 60);
  assert.equal(Math.round(h2.api.dayStudySec('2026-12-19', clock.getNow())), 0);

  // Edit task on 2026-12-19 to add +30m (35m -> 65m) -> still 100% on 2026-12-18!
  const t2 = h2.api.getDB().tasks[0];
  h2.api.reconcileTaskStudyDuration(t2, 65 * 60, clock.getNow());
  assert.equal(Math.round(h2.api.dayStudySec('2026-12-18', clock.getNow())), 65 * 60);
  assert.equal(Math.round(h2.api.dayStudySec('2026-12-19', clock.getNow())), 0);
  assert.equal(h2.api.getDB().sessions[0].studyDateKey, '2026-12-18');
});

test('65. SMART_MERGE syncs day-scoped studyAdjustments uniquely and anchors backdated day task doneDay to task.date', () => {
  const sync = createAccountSyncHarness();
  const localDb = {
    tasks: [{ id: 50, kind: 'day', date: '2026-12-18', mode: 'time', from: '10:00', to: '11:30', done: true, doneDay: '2026-12-19', updatedAt: 2000 }],
    sessions: [{ id: 's50', focusSessionId: 'fs50', studyDateKey: '2026-12-18', startTs: 1000, durationSec: 3600, updatedAt: 2000 }],
    studyAdjustments: [
      { id: 'd_adj_1', scope: 'day', dateKey: '2026-12-18', deductedSec: 900, ts: 1000 },
      { id: 'd_adj_bad', scope: 'day', dateKey: 'not-a-date', deductedSec: 600, ts: 1500 }
    ],
    exams: [], reviewItems: [], flashcards: [], meta: {}
  };
  const remoteDb = {
    tasks: [{ id: 50, kind: 'day', date: '2026-12-18', mode: 'time', from: '10:00', to: '11:30', done: false, doneDay: null, updatedAt: 1000 }],
    sessions: [{ id: 's50', focusSessionId: 'fs50', studyDateKey: '2026-12-18', startTs: 1000, durationSec: 3600, updatedAt: 1500 }],
    studyAdjustments: [
      { id: 'd_adj_1', scope: 'day', dateKey: '2026-12-18', deductedSec: 900, ts: 1000 },
      { id: 'd_adj_2', scope: 'day', dateKey: '2026-12-19', deductedSec: 300, ts: 2500 }
    ],
    exams: [], reviewItems: [], flashcards: [], meta: {}
  };
  const merged = sync.mergeDb(localDb, remoteDb);
  assert.equal(merged.tasks[0].done, true);
  assert.equal(merged.tasks[0].doneDay, '2026-12-18'); // anchored to actual task date, not completion day
  assert.equal(merged.studyAdjustments.length, 2);
  assert.equal(merged.studyAdjustments[0].scope, 'day');
  assert.equal(merged.studyAdjustments[0].dateKey, '2026-12-18');
  assert.equal(merged.studyAdjustments[1].dateKey, '2026-12-19');
});

test('66. Atomic rollback restores studyAdjustments and task/session/deletion tombstones when saveDB fails', () => {
  const todayTs = new Date(2026, 11, 19, 12, 0, 0, 0).getTime();
  const clock = createClockHarness(todayTs);
  let failWrite = false;
  const h = createAppHarness({}, {
    clock,
    withAndroidBridge: true,
    nativeDbPut: (k, v) => {
      if (failWrite) return false;
      h.storageMap.set(k, String(v));
      return true;
    }
  });
  const db = h.api.getDB();
  db.tasks.push({ id: 999, kind: 'day', date: '2026-12-18', title: 'آزمون بازگشت', mode: 'live', catId: 1, spent: 1800 });
  db.sessions.push({ id: 's_rb_1', focusSessionId: 's_rb_1', studyDateKey: '2026-12-18', startTs: todayTs - 86400000, durationSec: 1800, catId: 1, taskId: 999, mode: 'free', updatedAt: todayTs - 86400000 });
  h.api.saveDB();

  failWrite = true;
  const failAdj = h.api.applyDailyStudyAdjustment({ id: 'adj_rb', dateKey: '2026-12-18', deductedSec: 600, ts: todayTs });
  assert.equal(failAdj.ok, false);
  assert.equal(db.studyAdjustments.length, 0);

  h.api.APP.openTaskModal('2026-12-18', 999);
  h.els.get('tfTitle').value = 'تغییر ناموفق';
  h.els.get('tfLiveDur').value = '0';
  const saved = h.api.APP.saveTask(999, 0, '2026-12-18');
  assert.equal(saved, false);
  assert.equal(h.api.getDB().sessions.length, 1);
  assert.equal(h.api.getDB().tasks[0].spent, 1800);
  assert.equal((h.api.getDB().meta.sessionDeletions || {}).s_rb_1, undefined);
});

