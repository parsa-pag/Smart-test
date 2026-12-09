import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function localKey(ts = Date.now()) {
  const dt = new Date(ts);
  return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
}

function createFullMockHarness(initialStorage = {}, relativeHtmlPath = 'app/src/main/assets/index.html') {
  const html = fs.readFileSync(path.join(rootDir, relativeHtmlPath), 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1])
    .filter(s => s.trim().length > 0);
  let appScript = scripts[scripts.length - 1];
  const lastIifeIdx = appScript.lastIndexOf('})();');
  if (lastIifeIdx >= 0) {
    appScript =
      appScript.slice(0, lastIifeIdx) +
      `\nwindow.__STS_TEST_API = {
        durationParts, formatDurationShort, formatDurationLong, fmtHours, fmtHMS,
        weekDays, dayStudySec, weekSummary, calcStreak, calcGamification, getForgottenSubjects,
        allStudyEvents, sumSecForDays, buildWeeklyReportPaperHtml, COMMUNITY,
        getStatVisibleTasks, isTaskExcludedFromStats, isTaskExcludedFromStudyTime,
        liveFocusSec, activeTaskElapsedSec
      };\n` +
      appScript.slice(lastIifeIdx);
  }

  const storageMap = new Map(Object.entries(initialStorage));
  const elementsById = new Map();
  const toasts = [];
  let intervalCb = null;
  let lastWidgetJson = '';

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

  function decodeHtmlEntities(s) {
    return String(s || '')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  function createEl(id, tag = 'div', attrs = {}) {
    const el = {
      id,
      tagName: tag.toUpperCase(),
      value: attrs.value !== undefined ? attrs.value : '',
      checked: !!attrs.checked,
      disabled: !!attrs.disabled,
      readOnly: !!attrs.readonly,
      src: attrs.src || '',
      style: { display: attrs.display || '' },
      classList: makeClassList(attrs.className || ''),
      attributes: { ...attrs },
      textContent: attrs.textContent || '',
      scrollTop: 0,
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
      set(val) {
        this._innerHTML = String(val || '');
        if (id === 'modalBg') {
          parseModalInputs(this._innerHTML);
        }
      }
    });
    return el;
  }

  function parseModalInputs(markup) {
    const keepIds = new Set(['styleInject', 'appMain', 'appNav', 'brandLogo', 'brandTitle', 'modalBg', 'modalBody', 'drawerBg', 'drawer', 'toastHost']);
    for (const key of [...elementsById.keys()]) {
      if (!keepIds.has(key)) elementsById.delete(key);
    }
    const idTagRe = /<(input|textarea|select|button|div|span)\b([^>]*)>/gi;
    let m;
    while ((m = idTagRe.exec(markup)) !== null) {
      const tag = m[1].toLowerCase();
      const attrStr = m[2];
      const idMatch = attrStr.match(/\bid="([^"]+)"/);
      if (!idMatch) continue;
      const elId = idMatch[1];
      const clsMatch = attrStr.match(/\bclass="([^"]*)"/);
      const valMatch = attrStr.match(/\bvalue="([^"]*)"/);
      const dispMatch = attrStr.match(/\bstyle="[^"]*display:\s*([^;"]+)/);
      const el = createEl(elId, tag, {
        className: clsMatch ? clsMatch[1] : '',
        value: valMatch ? decodeHtmlEntities(valMatch[1]) : '',
        checked: /\bchecked\b/.test(attrStr),
        disabled: /\bdisabled\b/.test(attrStr),
        readonly: /\breadonly\b/.test(attrStr),
        display: dispMatch ? dispMatch[1].trim() : ''
      });
      if (tag === 'textarea') {
        const after = markup.slice(m.index + m[0].length);
        const endIdx = after.indexOf('</textarea>');
        if (endIdx >= 0) el.value = decodeHtmlEntities(after.slice(0, endIdx));
      }
      elementsById.set(elId, el);
    }
  }

  ['styleInject', 'appMain', 'appNav', 'brandLogo', 'brandTitle', 'modalBg', 'modalBody', 'drawerBg', 'drawer', 'toastHost']
    .forEach(id => elementsById.set(id, createEl(id)));

  elementsById.get('toastHost').appendChild = node => {
    toasts.push(node.textContent || '');
    return node;
  };

  let privacyCalls = [];
  let syncMineCalls = 0;

  const sandbox = {
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: fn => { intervalCb = fn; return 1; },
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
    AndroidBridge: {
      dbGet(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
      dbPut(k, v) { storageMap.set(k, String(v)); },
      widget(j) { lastWidgetJson = j; }
    },
    ACCOUNT_SYNC: {
      hasSession() { return true; },
      scheduleSync() {},
      onAppResume() {},
      getState() { return { loggedIn: true, account: { username: 'parsa_pag', role: 'admin', isPrivate: false } }; },
      setPrivacy(flag) {
        privacyCalls.push(Boolean(flag));
        return Promise.resolve({ ok: true, isPrivate: Boolean(flag) });
      }
    },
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
      title: 'PAG Smart Sheet',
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

  // Hook syncMine to count invocations cleanly
  const origSyncMine = sandbox.__STS_TEST_API.COMMUNITY.syncMine.bind(sandbox.__STS_TEST_API.COMMUNITY);
  sandbox.__STS_TEST_API.COMMUNITY.syncMine = (...args) => {
    syncMineCalls++;
    return origSyncMine(...args);
  };

  return {
    window: sandbox,
    api: sandbox.__STS_TEST_API,
    el: id => elementsById.get(id) || null,
    getDB: () => JSON.parse(storageMap.get('sts_v5_db') || '{}'),
    getPrivacyCalls: () => privacyCalls.slice(),
    getSyncMineCalls: () => syncMineCalls,
    getLastWidget: () => lastWidgetJson ? JSON.parse(lastWidgetJson) : null,
    tickInterval: () => { if (intervalCb) intervalCb(); },
    getToasts: () => toasts.slice(),
    getModalHTML: () => elementsById.get('modalBg').innerHTML
  };
}

test('per-task checkboxes: all 4 combinations across Today, Plan, Stats, Weekly Report, Day Summary, Widget, Leaderboard, and retroactive toggle', () => {
  const now = new Date();
  now.setHours(10, 0, 0, 0);
  const todayTs = now.getTime();
  const todayKey = localKey(todayTs);

  for (const rel of ['app/src/main/assets/index.html', 'pwa/index.html']) {
    const seed = {
      version: 5,
      categories: [
        { id: 1, name: 'ریاضی', color: '#3b82f6' },
        { id: 2, name: 'ادبیات', color: '#f59e0b' },
        { id: 3, name: 'فیلم آموزشی', color: '#ec4899' },
        { id: 4, name: 'کار جانبی', color: '#64748b' }
      ],
      profile: {
        registered: true,
        userId: 'u_test_tasks',
        displayName: 'دانش‌آموز تست',
        isPrivate: false
      },
      tasks: [
        // 1) Normal [0,0]: 60m (3600s) -> included everywhere
        { id: 101, kind: 'day', date: todayKey, title: 'تست ریاضی', catId: 1, actType: 'test', testCount: 40, mode: 'live', spent: 3600, done: true, doneDay: todayKey, excludeFromStats: false, excludeFromStudyTime: false },
        // 2) Exclude from study time ONLY [0,1]: 90m (5400s), done=true -> task count & testCount stay in stats, time = 0!
        { id: 102, kind: 'day', date: todayKey, title: 'تست ادبیات بدون زمان', catId: 2, actType: 'test', testCount: 30, mode: 'live', spent: 5400, done: true, doneDay: todayKey, excludeFromStats: false, excludeFromStudyTime: true },
        // 3) Exclude from stats ONLY [1,0]: 120m (7200s) -> totally excluded from stats & study time, visible in plan/today!
        { id: 103, kind: 'day', date: todayKey, title: 'فیلم فقط برنامه‌ریزی', catId: 3, actType: 'class', testCount: 0, mode: 'live', spent: 7200, done: true, doneDay: todayKey, excludeFromStats: true, excludeFromStudyTime: false },
        // 4) Both checked [1,1]: 30m (1800s) -> totally excluded from stats & study time, visible in plan/today!
        { id: 104, kind: 'day', date: todayKey, title: 'استراحت ساختاریافته', catId: 4, actType: 'review', testCount: 0, mode: 'time', from: '12:00', to: '12:30', spent: 0, done: true, doneDay: todayKey, excludeFromStats: true, excludeFromStudyTime: true }
      ],
      sessions: [
        { id: 501, startTs: todayTs, durationSec: 3600, catId: 1, taskId: 101, mode: 'free' },
        { id: 502, startTs: todayTs + 4000000, durationSec: 5400, catId: 2, taskId: 102, mode: 'free' },
        { id: 503, startTs: todayTs + 10000000, durationSec: 7200, catId: 3, taskId: 103, mode: 'free' }
      ],
      exams: []
    };

    const h = createFullMockHarness({ sts_v5_db: JSON.stringify(seed) }, rel);

    // 1. Only task 101's 3600s counts toward dayStudySec & weekStudySec!
    assert.equal(h.api.dayStudySec(todayKey), 3600, `${rel}: dayStudySec must count only task 101`);
    assert.equal(h.api.weekSummary(0).totalSec, 3600);
    // Stat-visible tasks: 101 and 102 (2 tasks done out of 2 -> 100%)
    assert.equal(h.api.getStatVisibleTasks(h.getDB().tasks).length, 2);
    assert.equal(h.api.weekSummary(0).doneCount, 2);
    assert.equal(h.api.weekSummary(0).tasks.length, 2);

    // 2. Plan tab keeps ALL 4 tasks visible and displays their badges & 1-hour total pill
    h.window.APP.goTab('plan');
    const planHtml = h.el('appMain').innerHTML;
    assert.match(planHtml, /تست ریاضی/);
    assert.match(planHtml, /تست ادبیات بدون زمان/);
    assert.match(planHtml, /فیلم فقط برنامه‌ریزی/);
    assert.match(planHtml, /استراحت ساختاریافته/);
    assert.match(planHtml, /🚫 بدون آمار/);
    assert.match(planHtml, /⏱ بدون احتساب زمان/);
    assert.match(planHtml, new RegExp(`data-day-key="${todayKey}"[\\s\\S]*?>۱ ساعت<`));

    // 3. Today tab keeps all tasks visible while header count is (2/2) and hero time is 1:00:00
    h.window.APP.goTab('today');
    const todayHtml = h.el('appMain').innerHTML;
    assert.match(todayHtml, /۱:۰۰:۰۰/);
    assert.match(todayHtml, /کارهای امروز[\s\S]*\(۲\/۲\)/);
    assert.match(todayHtml, /فیلم فقط برنامه‌ریزی/);

    // 4. Stats tab excludes 103 & 104 from subject study breakdown, excludes 102 duration, keeps 102 actType test counts
    h.window.APP.goTab('stats');
    const statsHtml = h.el('appMain').innerHTML;
    assert.match(statsHtml, /۱:۰۰/);
    const statsBreakdownSection = statsHtml.split('درس‌های فراموش‌شده')[0];
    assert.doesNotMatch(statsBreakdownSection, /فیلم آموزشی/);
    assert.doesNotMatch(statsBreakdownSection, /کار جانبی/);
    assert.match(statsHtml, /فیلم آموزشی[\s\S]*اصلاً خوانده نشده/);

    // 5. Weekly PDF Report & Day Summary match strictly 1h study & exclude stat-excluded tasks
    const reportHtml = h.api.buildWeeklyReportPaperHtml(0);
    assert.match(reportHtml, /۱ ساعت/);
    assert.doesNotMatch(reportHtml, /فیلم فقط برنامه‌ریزی/);

    h.window.APP.openDaySummary();
    const daySummaryHtml = h.getModalHTML();
    assert.match(daySummaryHtml, /۱ ساعت/);
    h.window.APP.closeModal();

    // 6. Native Widget payload gets 1:00:00 study time and stat-visible done count = 2/2 (excluding 103 & 104)
    const w = h.getLastWidget();
    assert.ok(w);
    assert.equal(w.n, 'PAG Smart Sheet');
    assert.equal(w.h, '۱:۰۰:۰۰');
    assert.equal(w.ds, '۲/۲ کار امروز');
    assert.equal(w.l.length, 2);

    // 7. Public snapshot keeps task 102 with spent=0, drops 103 & 104, and totals = 3600s
    const snap = h.api.COMMUNITY.buildMySnapshot();
    assert.equal(snap.stats.todayStudySec, 3600);
    assert.equal(snap.stats.weekStudySec, 3600);
    assert.equal(snap.stats.doneTasks, 2);
    assert.equal(snap.stats.totalTasks, 2);
    assert.equal(snap.schedule.todayTasks.length, 2);
    assert.equal(snap.schedule.todayTasks.some(t => t.title === 'فیلم فقط برنامه‌ریزی'), false);
    const snap102 = snap.schedule.todayTasks.find(t => t.title === 'تست ادبیات بدون زمان');
    assert.equal(snap102.spent, 0);
    assert.equal(snap102.excludeFromStudyTime, true);

    // 8. Live stopwatch on excluded task 103 ticks task's own elapsed display without inflating hero dayStudySec
    h.window.APP.startTaskFocus(103);
    assert.equal(h.api.liveFocusSec(), 0, 'liveFocusSec must stay 0 for excluded task');
    assert.equal(h.api.dayStudySec(todayKey), 3600);
    h.window.APP.stopFocus();

    // 9. Open task modal, verify checkboxes render, and toggle 103 back into stats & study time retroactively
    h.window.APP.openTaskModal(todayKey, 103);
    const mHtml = h.getModalHTML();
    assert.match(mHtml, /در آمار نمایش داده نشود/);
    assert.match(mHtml, /جزو ساعت مطالعه حساب نشود/);
    assert.equal(h.el('tfExcludeStats').checked, true);
    assert.equal(h.el('tfExcludeStudyTime').checked, false);

    // Edit manual duration cleanly on excluded task too (7200s -> 60m = 3600s) and uncheck excludeFromStats
    h.el('tfExcludeStats').checked = false;
    h.el('tfLiveDur').value = '60';
    h.window.APP.saveTask(103, 0, todayKey);

    assert.equal(h.api.dayStudySec(todayKey), 7200, 'Retroactively unchecking excludeFromStats adds task time back');
    assert.equal(h.api.getStatVisibleTasks().length, 3);
  }
});

test('user profile privacy toggle, lock screen when viewing private user, private user keeps personal stats, and legacy DB rebrand migration', async () => {
  const now = Date.now();
  const todayKey = localKey(now);

  // Legacy DB with old brand name 'برگه تست هوشمند' & no isPrivate field
  const legacyDb = {
    version: 5,
    categories: [{ id: 1, name: 'فیزیک', color: '#38bdf8' }],
    tasks: [],
    sessions: [{ id: 1, startTs: now - 10000, durationSec: 5400, catId: 1, taskId: 0, mode: 'free' }],
    exams: [{ id: 'ex1', ts: now, catId: 1, title: 'آزمون', count: 10, correct: 8, wrong: 2, blank: 0, percent: 73.3 }],
    profile: {
      registered: true,
      userId: 'u_me_legacy',
      displayName: 'امیرحسین',
      goal: 'مهندسی کامپیوتر',
      avatar: '🎓'
    },
    settings: {
      name: 'برگه تست هوشمند',
      dailyGoalHours: 5
    },
    communityCache: {
      updatedAt: now,
      users: [
        {
          userId: 'u_other_priv',
          isPrivate: true,
          displayName: 'نگار خصوصی',
          avatar: '🔒',
          updatedAt: now
        },
        {
          userId: 'u_other_pub',
          isPrivate: false,
          displayName: 'مهدی عمومی',
          avatar: '🎓',
          updatedAt: now,
          stats: { todayStudySec: 3600, weekStudySec: 7200, totalStudySec: 18000, examCount: 2, avgExamPct: 80, streak: 4, dailyGoalHours: 5, weekTaskPct: 90 }
        }
      ]
    }
  };

  for (const rel of ['app/src/main/assets/index.html', 'pwa/index.html']) {
    const h = createFullMockHarness({ sts_v5_db: JSON.stringify(legacyDb) }, rel);
    h.window.APP.flushDB();

    // Rebrand auto-migration + default isPrivate=false
    const dbAfterBoot = h.getDB();
    assert.equal(dbAfterBoot.settings.name, 'PAG Smart Sheet', `${rel}: legacy default brand must migrate to PAG Smart Sheet`);
    assert.equal(h.el('brandTitle').textContent, 'PAG Smart Sheet');
    assert.equal(dbAfterBoot.profile.isPrivate, false, `${rel}: legacy profile defaults to public`);

    // Viewing another private user renders strict privacy lock card & hides all charts/stats
    h.window.APP.goTab('users');
    const usersListHtml = h.el('appMain').innerHTML;
    assert.match(usersListHtml, /صفحه این کاربر خصوصی است/);
    assert.match(usersListHtml, /مهدی عمومی/);

    h.window.APP.openUserDetail('u_other_priv');
    const privDetailHtml = h.el('appMain').innerHTML;
    assert.match(privDetailHtml, /صفحه این کاربر خصوصی است/);
    assert.match(privDetailHtml, /نگار خصوصی/);
    assert.doesNotMatch(privDetailHtml, /عملکرد آزمون/);

    // Toggle own profile to private -> builds minimal snapshot, triggers setPrivacy(true) and syncMine
    h.window.APP.goTab('users');
    await h.window.APP.toggleProfilePrivacy(true);
    const dbPriv = h.getDB();
    assert.equal(dbPriv.profile.isPrivate, true);
    assert.ok(dbPriv.profile.isPrivateUpdatedAt > 0);
    assert.deepEqual(h.getPrivacyCalls(), [true]);
    assert.ok(h.getSyncMineCalls() >= 1);

    const privSnap = h.api.COMMUNITY.buildMySnapshot();
    assert.equal(privSnap.isPrivate, true);
    assert.equal(privSnap.displayName, 'امیرحسین');
    assert.equal(privSnap.stats, undefined);
    assert.equal(privSnap.schedule, undefined);
    assert.equal(privSnap.studyStyle, undefined);
    assert.equal(privSnap.recentExams, undefined);
    assert.equal(privSnap.goal, undefined);

    // Own personal stats, Today hero, and Weekly Report MUST remain 100% functional while private!
    assert.equal(h.api.dayStudySec(todayKey), 5400);
    h.window.APP.goTab('stats');
    assert.match(h.el('appMain').innerHTML, /۱:۳۰/);
    assert.match(h.el('appMain').innerHTML, /۷۳\.۳٪/);

    // Toggle back to public in Profile modal
    h.window.APP.openProfileModal();
    assert.equal(h.el('pfPrivateIn').checked, true);
    h.el('pfPrivateIn').checked = false;
    h.window.APP.saveProfileModal();
    assert.equal(h.getDB().profile.isPrivate, false);
    const pubSnap = h.api.COMMUNITY.buildMySnapshot();
    assert.equal(pubSnap.isPrivate, false);
    assert.equal(pubSnap.stats.todayStudySec, 5400);
  }

  // Custom user-defined brand name MUST be preserved during load
  const customBrandDb = { ...legacyDb, settings: { name: 'دفتر مطالعاتی پارسا', dailyGoalHours: 4 } };
  const hCustom = createFullMockHarness({ sts_v5_db: JSON.stringify(customBrandDb) });
  hCustom.window.APP.flushDB();
  assert.equal(hCustom.getDB().settings.name, 'دفتر مطالعاتی پارسا');

  // Legacy 'SmartTestSheet' JSON backup import remains accepted
  const hImp = createFullMockHarness();
  const legacyBackup = {
    app: 'SmartTestSheet',
    version: 5,
    db: {
      categories: [{ id: 10, name: 'شیمی', color: '#22c55e' }],
      tasks: [{ id: 1, kind: 'day', date: todayKey, title: 'تست پشتیبان قدیمی', spent: 1800, done: false }],
      sessions: [],
      exams: []
    }
  };
  hImp.window.APP.importBackupText(JSON.stringify(legacyBackup));
  hImp.window.APP.runConfirm();
  assert.equal(hImp.getDB().tasks.some(t => t.title === 'تست پشتیبان قدیمی'), true);
});
