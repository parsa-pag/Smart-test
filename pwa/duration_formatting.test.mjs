import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function createHarness(initialStorage = {}, relativeHtmlPath = 'app/src/main/assets/index.html') {
  const html = fs.readFileSync(path.join(rootDir, relativeHtmlPath), 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1])
    .filter(s => s.trim().length > 0);
  let appScript = scripts[scripts.length - 1];
  const lastIifeIdx = appScript.lastIndexOf('})();');
  if (lastIifeIdx >= 0) {
    appScript =
      appScript.slice(0, lastIifeIdx) +
      '\nwindow.__STS_TEST_API = { durationParts, formatDurationShort, formatDurationLong, fmtHours, fmtHMS, weekDays, dayStudySec, buildWeeklyReportPaperHtml };\n' +
      appScript.slice(lastIifeIdx);
  }

  const storageMap = new Map(Object.entries(initialStorage));
  const elementsById = new Map();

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
      readOnly: !!attrs.readonly,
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

  const sandbox = {
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    Math,
    Date,
    JSON,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    Intl,
    Error,
    Promise,
    crypto: webcrypto,
    location: { protocol: 'http:', hostname: 'localhost' },
    navigator: {},
    localStorage: {
      getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
      setItem(k, v) { storageMap.set(k, String(v)); },
      removeItem(k) { storageMap.delete(k); }
    },
    document: {
      head: { appendChild() {} },
      body: createEl('body', 'body'),
      documentElement: { style: { setProperty() {} } },
      hidden: false,
      activeElement: null,
      addEventListener() {},
      getElementById(id) { return elementsById.get(id) || null; },
      querySelector(sel) {
        if (sel && sel.startsWith('#')) return elementsById.get(sel.slice(1)) || null;
        return null;
      },
      querySelectorAll() { return []; },
      createElement(tag) { return createEl('', tag); }
    },
    addEventListener() {},
    fetch: () => Promise.resolve({ ok: false, status: 503, text: async () => '' }),
    scrollTo: () => {},
    requestAnimationFrame(cb) { if (cb) cb(); }
  };
  sandbox.window = sandbox;

  vm.runInNewContext(appScript, sandbox, { filename: relativeHtmlPath });

  return {
    window: sandbox,
    api: sandbox.__STS_TEST_API,
    el: id => elementsById.get(id) || null,
    getDB: () => JSON.parse(storageMap.get('sts_v5_db') || '{}'),
    getModalHTML: () => elementsById.get('modalBg').innerHTML
  };
}

function localKey(ts) {
  const dt = new Date(ts);
  return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
}

function extractDayPillMap(html) {
  const map = new Map();
  const re = /data-day-key="([^"]+)"[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>\s*<\/span>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    map.set(m[1], m[2].trim());
  }
  return map;
}

test('duration formatting helpers: exact seconds-to-minutes precision, edge cases, and legacy fmtHours parity', () => {
  const h = createHarness();
  const { formatDurationShort, formatDurationLong, durationParts, fmtHours, fmtHMS } = h.api;

  const cases = [
    [0, '۰:۰۰', '۰ دقیقه'],
    [29, '۰:۰۰', '۰ دقیقه'],
    [30, '۰:۰۱', '۱ دقیقه'],
    [2700, '۰:۴۵', '۴۵ دقیقه'],
    [3600, '۱:۰۰', '۱ ساعت'],
    [3900, '۱:۰۵', '۱ ساعت و ۵ دقیقه'],
    [11400, '۳:۱۰', '۳ ساعت و ۱۰ دقیقه'],
    [28440, '۷:۵۴', '۷ ساعت و ۵۴ دقیقه'],
    [31980, '۸:۵۳', '۸ ساعت و ۵۳ دقیقه'],
    [100000 * 60, '۱۶۶۶:۴۰', '۱۶۶۶ ساعت و ۴۰ دقیقه'],
    [-500, '۰:۰۰', '۰ دقیقه'],
    [NaN, '۰:۰۰', '۰ دقیقه'],
    [undefined, '۰:۰۰', '۰ دقیقه'],
    [Infinity, '۰:۰۰', '۰ دقیقه']
  ];

  for (const [sec, expectedShort, expectedLong] of cases) {
    assert.equal(formatDurationShort(sec), expectedShort, `short(${sec})`);
    assert.equal(fmtHours(sec), expectedShort, `fmtHours(${sec})`);
    assert.equal(formatDurationLong(sec), expectedLong, `long(${sec})`);
    assert.ok(!expectedShort.includes('NaN') && !expectedLong.includes('undefined'));
  }

  assert.equal(durationParts(3900).hours, 1);
  assert.equal(durationParts(3900).minutes, 5);
  assert.equal(fmtHMS(3905), '۱:۰۵:۰۵');
});

test('weekly planner displays accurate recorded study duration next to all 7 weekdays, updates live, and excludes uncompleted scheduled tasks', () => {
  const now = new Date();
  now.setHours(10, 0, 0, 0);
  const todayTs = now.getTime();
  const todayKey = localKey(todayTs);

  const hBoot = createHarness();
  const currentWeekKeys = hBoot.api.weekDays(0);
  const prevWeekKeys = hBoot.api.weekDays(-1);
  const satKey = currentWeekKeys[0];
  const sunKey = currentWeekKeys[1];
  const monKey = currentWeekKeys[2];
  const prevWeekSatKey = prevWeekKeys[0];

  const [sy, sm, sd] = satKey.split('-').map(Number);
  const satTs = new Date(sy, sm - 1, sd, 9, 0, 0).getTime();
  const [py, pm, pd] = prevWeekSatKey.split('-').map(Number);
  const prevSatTs = new Date(py, pm - 1, pd, 9, 0, 0).getTime();

  const seed = {
    version: 5,
    categories: [{ id: 1, name: 'ریاضی', color: '#3b82f6' }],
    tasks: [
      // Uncompleted scheduled 3-hour block on Monday — MUST NOT count as study time
      { id: 11, kind: 'day', date: monKey, title: 'برنامه زمان‌بندی‌شده بدون مطالعه', mode: 'time', from: '08:00', to: '11:00', done: false, spent: 0, catId: 1 },
      // Completed scheduled 1-hour block on Sunday (legacy completed time task) -> 60m = ۱ ساعت
      { id: 12, kind: 'day', date: sunKey, title: 'کار انجام‌شده زمان‌بندی', mode: 'time', from: '12:00', to: '13:00', done: true, doneDay: sunKey, spent: 0, catId: 1 },
      // Manual live task today with 2700s -> ۴۵ دقیقه
      { id: 13, kind: 'day', date: todayKey, title: 'تمرین امروز', mode: 'live', from: '15:00', to: '16:00', done: false, spent: 2700, catId: 1 }
    ],
    sessions: [
      // Multiple sessions on Saturday: 90m + 45m = 135m -> ۲ ساعت و ۱۵ دقیقه
      { id: 201, startTs: satTs, durationSec: 5400, catId: 1, taskId: 0, mode: 'free' },
      { id: 202, startTs: satTs + 7200000, durationSec: 2700, catId: 1, taskId: 0, mode: 'pom' },
      // Today's session matching task 13: 2700s -> ۴۵ دقیقه
      { id: 203, startTs: todayTs, durationSec: 2700, catId: 1, taskId: 13, mode: 'free' },
      // Last week Saturday session: 31980s (8h 53m) -> ۸ ساعت و ۵۳ دقیقه
      { id: 204, startTs: prevSatTs, durationSec: 31980, catId: 1, taskId: 0, mode: 'free' }
    ]
  };

  const h = createHarness({ sts_v5_db: JSON.stringify(seed) });
  h.window.APP.goTab('plan');
  const htmlCurrent = h.el('appMain').innerHTML;
  const pillsCurrent = extractDayPillMap(htmlCurrent);

  assert.equal(pillsCurrent.size, 7, 'All 7 weekdays must render a duration pill');
  for (const k of currentWeekKeys) {
    assert.ok(pillsCurrent.has(k), `Missing weekday duration pill for ${k}`);
  }
  assert.equal(pillsCurrent.get(satKey), todayKey === satKey ? '۳ ساعت' : '۲ ساعت و ۱۵ دقیقه');
  assert.equal(pillsCurrent.get(sunKey), todayKey === sunKey ? '۱ ساعت و ۴۵ دقیقه' : '۱ ساعت');
  if (monKey !== todayKey) {
    assert.equal(pillsCurrent.get(monKey), '۰ دقیقه', 'Uncompleted scheduled task must not add study duration');
  }
  if (todayKey !== satKey && todayKey !== sunKey) {
    assert.equal(pillsCurrent.get(todayKey), '۴۵ دقیقه');
  }

  // Navigating to previous week shows historical study durations cleanly
  h.window.APP.shiftWeek(-1);
  const pillsPrev = extractDayPillMap(h.el('appMain').innerHTML);
  assert.equal(pillsPrev.size, 7);
  assert.equal(pillsPrev.get(prevWeekSatKey), '۸ ساعت و ۵۳ دقیقه');
  assert.equal(pillsPrev.get(prevWeekKeys[1]), '۰ دقیقه');

  // Navigating back to current week + active running timer keeps dayStudySec == rendered today pill without double counting
  h.window.APP.resetWeek();
  const activeTodaySecBefore = h.api.dayStudySec(todayKey);
  h.window.APP.startTaskFocus(13);
  const dbAfterStart = h.getDB();
  assert.equal(dbAfterStart.focus.phase, 'work');
  h.window.APP.goTab('plan');
  const pillsRunning = extractDayPillMap(h.el('appMain').innerHTML);
  assert.equal(pillsRunning.get(todayKey), h.api.formatDurationLong(h.api.dayStudySec(todayKey), '۰ دقیقه'));
  assert.ok(h.api.dayStudySec(todayKey) >= activeTodaySecBefore);
});

test('stats tab, 7-day SVG chart, weekly report PDF, daily summary modal, community leaderboard, and synced PWA avoid decimal study hours', () => {
  const now = new Date();
  now.setHours(11, 0, 0, 0);
  const todayTs = now.getTime();
  const todayKey = localKey(todayTs);

  const seed = {
    version: 5,
    categories: [{ id: 1, name: 'ریاضی', color: '#3b82f6' }],
    tasks: [],
    sessions: [
      { id: 301, startTs: todayTs, durationSec: 28440, catId: 1, taskId: 0, mode: 'free' } // 7h 54m (old format would be ۷.۹ ساعت)
    ],
    exams: [
      { id: 401, ts: todayTs, catId: 1, title: 'آزمون ریاضی', count: 20, correct: 17, wrong: 2, blank: 1, percent: 81.7 }
    ],
    communityCache: {
      updatedAt: todayTs,
      users: [
        {
          userId: 'u_test_1',
          displayName: 'علی',
          avatar: '🎓',
          updatedAt: todayTs,
          stats: { todayStudySec: 3900, weekStudySec: 11400, totalStudySec: 28440, examCount: 1, streak: 3, dailyGoalHours: 4, weekTaskPct: 80 },
          studyStyle: {
            daily7: [{ d: todayKey, name: 'امروز', sec: 3900 }],
            todaySubjects: [{ name: 'ریاضی', color: '#3b82f6', sec: 3900 }],
            weekSubjects: [{ name: 'ریاضی', color: '#3b82f6', sec: 11400, avgPct: 82 }]
          },
          schedule: { todayDate: todayKey, todayTasks: [], weekDays: [], weekGoals: [] },
          recentExams: []
        }
      ]
    }
  };

  // Run verification against BOTH Android index.html AND synced pwa/index.html
  for (const targetHtml of ['app/src/main/assets/index.html', 'pwa/index.html']) {
    const h = createHarness({ sts_v5_db: JSON.stringify(seed) }, targetHtml);

    // Stats tab + SVG 7-day chart + subject breakdown
    h.window.APP.goTab('stats');
    const statsHtml = h.el('appMain').innerHTML;
    assert.match(statsHtml, /۷:۵۴/, `${targetHtml}: stats boxes & chart must show ۷:۵۴`);
    assert.match(statsHtml, /۷ ساعت و ۵۴ دقیقه/, `${targetHtml}: 7-day summary header must show long duration`);
    assert.doesNotMatch(statsHtml, /۷\.۹/, `${targetHtml}: deprecated decimal hour ۷.۹ must not appear`);
    assert.match(statsHtml, /۸۱\.۷٪/, `${targetHtml}: exam percentage decimal must stay intact`);

    // Weekly report HTML
    const reportHtml = h.api.buildWeeklyReportPaperHtml(0);
    assert.match(reportHtml, /۷ ساعت و ۵۴ دقیقه/);
    assert.match(reportHtml, /۷:۵۴/);
    assert.doesNotMatch(reportHtml, /۷\.۹/);
    assert.match(reportHtml, /۸۱\.۷٪/);

    // Daily summary modal
    h.window.APP.openDaySummary();
    const dayModal = h.getModalHTML();
    assert.match(dayModal, /۷ ساعت و ۵۴ دقیقه/);
    assert.doesNotMatch(dayModal, /۷\.۹/);
    h.window.APP.closeModal();

    // Community leaderboard + detail views (today & week)
    h.window.APP.goTab('users');
    const usersHtml = h.el('appMain').innerHTML;
    assert.match(usersHtml, /۱:۰۵/);
    assert.match(usersHtml, /۳:۱۰/);
    assert.doesNotMatch(usersHtml, /۱\.۱\s*س/);

    h.window.APP.openUserDetail('u_test_1');
    assert.match(h.el('appMain').innerHTML, /۱:۰۵/);
    h.window.APP.setUserDetailRange('week');
    assert.match(h.el('appMain').innerHTML, /۳:۱۰/);
    assert.match(h.el('appMain').innerHTML, /۳ ساعت و ۱۰ دقیقه/);
  }
});
