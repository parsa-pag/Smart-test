import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function createClockHarness(initialNow = new Date(2026, 5, 10, 23, 50, 0, 0).getTime()) {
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
    advanceSec: (s) => { nowMs += s * 1000; },
    advanceMin: (m) => { nowMs += m * 60 * 1000; }
  };
}

function createHarness(options = {}) {
  const clock = options.clock || createClockHarness();
  const calls = {
    cancelled: [],
    ended: [],
    paused: [],
    theme: [],
    savedWhitelist: [],
    setEnabled: []
  };
  let saveShouldFail = false;

  const html = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1])
    .filter(s => s.trim().length > 0);
  let appScript = scripts[scripts.length - 1];
  const lastIifeIdx = appScript.lastIndexOf('})();');
  appScript =
    appScript.slice(0, lastIifeIdx) +
    `\nwindow.__STS_4D = {
      APP, UI, DB, NB, FOCUS_APP_LOCK, THEMES,
      startFocusSession, toggleFocusPause, stopFocusSession, cancelFocusSession,
      dayStudySec, rawDayStudySec, netTotalStudySec, grossTotalStudySec, weekSummary,
      dateKey, addDays, renderTodayTab, openModal, closeModal,
      setSaveFail: (v) => { window.__FORCE_SAVE_FAIL = !!v; },
      getDB: () => DB,
      getFocus: () => DB.focus
    };\n` +
    appScript.slice(lastIifeIdx);

  const storageMap = new Map();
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
      scrollTop: 0,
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
    'focusClock', 'focusSub', 'nextTaskSelect', 'appLockModalBody', 'appLockSearchIn', 'appLockAppsList'
  ].forEach(id => els.set(id, makeEl(id)));

  const metaTheme = makeEl('meta-theme-color');
  const documentMock = {
    hidden: false,
    activeElement: null,
    head: makeEl('head'),
    body: {
      classList: makeClassList(() => bodyClass, v => { bodyClass = v; }),
      get className() { return bodyClass; },
      set className(v) { bodyClass = v; }
    },
    getElementById: id => els.get(id) || null,
    querySelector: sel => sel.startsWith('#') ? (els.get(sel.slice(1)) || null) : (sel === 'meta[name="theme-color"]' ? metaTheme : null),
    querySelectorAll: () => [],
    createElement: () => makeEl('dyn'),
    addEventListener: () => {},
    documentElement: { style: { setProperty: () => {} } }
  };

  let mockWhitelist = ['com.example.calc'];
  let mockLockActive = false;
  let mockLockSid = '';
  let mockPerms = options.perms || { supported: true, platform: 'android', usageAccess: true, overlay: true, notifications: true, allRequiredGranted: true };

  const androidBridge = options.android ? {
    getKv: (k) => storageMap.get(k) || '',
    putKv: (k, v) => {
      if (saveShouldFail || windowMock.__FORCE_SAVE_FAIL) return false;
      storageMap.set(k, String(v));
      return true;
    },
    dbGet: (k) => storageMap.has(k) ? storageMap.get(k) : '',
    dbPut: (k, v) => {
      if (saveShouldFail || windowMock.__FORCE_SAVE_FAIL) return false;
      storageMap.set(k, String(v));
      return true;
    },
    getPendingTimerEvents: () => '[]',
    syncTimerNotification: () => {},
    cancelBreakAlarm: () => {},
    scheduleBreakAlarm: () => {},
    updateWidget: () => {},
    timer: () => {},
    clearTimer: () => {},
    cancelBreak: () => {},
    scheduleBreak: () => {},
    widget: () => {},
    notify: () => {},
    haptic: () => {},
    appLockGetStatus: () => JSON.stringify({
      supported: true,
      platform: 'android',
      active: mockLockActive,
      serviceRunning: mockLockActive,
      sessionId: mockLockActive ? mockLockSid : '',
      whitelistCount: mockWhitelist.length,
      permissions: mockPerms,
      emergency: { emergencyUnlockUsed: false, emergencyUnlockState: 'NONE' }
    }),
    appLockGetWhitelist: () => JSON.stringify(mockWhitelist),
    appLockSaveWhitelist: (json) => {
      calls.savedWhitelist.push(json);
      mockWhitelist = JSON.parse(json);
      return true;
    },
    appLockGetInstalledApps: (cbId) => {
      const sample = options.installedApps || [
        { packageName: 'com.example.calc', label: 'ماشین حساب', icon: '' },
        { packageName: 'com.example.dict', label: 'دیکشنری انگلیسی', icon: '' },
        { packageName: 'org.telegram.messenger', label: 'Telegram', icon: '' }
      ];
      if (typeof windowMock.__appLockAppsCallback === 'function') {
        windowMock.__appLockAppsCallback(cbId, JSON.stringify(sample));
      }
    },
    appLockSetEnabled: (enabled, sid, themeId, pomEndAt) => {
      calls.setEnabled.push({ enabled, sid, themeId, pomEndAt });
      if (enabled && (!mockPerms.usageAccess || !mockPerms.overlay)) {
        const missing = [];
        if (!mockPerms.usageAccess) missing.push('usageAccess');
        if (!mockPerms.overlay) missing.push('overlay');
        return JSON.stringify({ ok: false, error: 'missing_permissions', missingPermissions: missing });
      }
      mockLockActive = !!enabled;
      mockLockSid = enabled ? sid : '';
      return JSON.stringify({ ok: true, active: mockLockActive, sessionId: mockLockSid });
    },
    appLockOpenUsageSettings: () => true,
    appLockOpenOverlaySettings: () => true,
    appLockRequestNotifPermission: () => {},
    appLockUpdateTheme: (t) => { calls.theme.push(t); },
    appLockOnSessionPaused: (sid, paused, pom) => { calls.paused.push({ sid, paused, pom }); },
    appLockOnSessionEnded: (sid) => { calls.ended.push(sid); mockLockActive = false; mockLockSid = ''; },
    appLockOnSessionCancelled: (sid) => { calls.cancelled.push(sid); mockLockActive = false; mockLockSid = ''; }
  } : undefined;

  const localStorageMock = {
    getItem: k => storageMap.has(k) ? storageMap.get(k) : null,
    setItem: (k, v) => {
      if (saveShouldFail || windowMock.__FORCE_SAVE_FAIL) throw new Error('quota');
      storageMap.set(k, String(v));
    },
    removeItem: k => storageMap.delete(k)
  };

  const windowMock = {
    document: documentMock,
    localStorage: localStorageMock,
    AndroidBridge: androidBridge,
    STS_DESKTOP_AI: options.desktop ? {} : undefined,
    crypto: webcrypto,
    Date: clock.FakeDate,
    console: { log: () => {}, warn: () => {}, error: () => {} },
    location: { href: 'https://example.local/', protocol: 'https:', hostname: 'example.local', reload: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: cb => cb(),
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    scrollTo: () => {},
    scrollY: 0,
    innerWidth: 390,
    innerHeight: 844,
    navigator: { userAgent: options.desktop ? 'Mozilla/5.0 Electron/36' : 'Mozilla/5.0 TestBrowser' },
    __FORCE_SAVE_FAIL: false
  };
  windowMock.window = windowMock;
  windowMock.globalThis = windowMock;

  vm.createContext(windowMock);
  vm.runInContext(appScript, windowMock, { filename: 'index.html' });

  return {
    api: windowMock.__STS_4D,
    els,
    calls,
    clock,
    html,
    setPerms: (p) => { mockPerms = p; },
    setLockActive: (a, s) => { mockLockActive = a; mockLockSid = s || ''; },
    setSaveFail: (v) => { saveShouldFail = v; windowMock.__FORCE_SAVE_FAIL = v; }
  };
}

test('Two-step cancel modal copy, dismiss safety, and atomic discard with zero stats added', () => {
  const h = createHarness({ android: true });
  const { api, els, calls, clock } = h;

  // Seed a prior completed session so we can prove it is untouched
  const priorDate = api.dateKey(clock.getNow() - 86_400_000);
  api.getDB().sessions.push({
    id: 'prior_1',
    taskId: 't_prev',
    studyDateKey: priorDate,
    startAt: clock.getNow() - 86_400_000,
    endAt: clock.getNow() - 86_400_000 + 1_800_000,
    durationSec: 1800
  });
  const beforeDay = api.dayStudySec(api.dateKey(clock.getNow()));
  const beforeTotal = api.netTotalStudySec();
  const beforeCount = api.getDB().sessions.length;

  // Start an active session and advance 25 minutes across midnight!
  const startRes = api.startFocusSession('t_today', { autoSwitch: true });
  assert.equal(startRes.ok, true);
  const startDateKey = api.getFocus().studyDateKey;
  const sid = api.getFocus().sessionId;
  h.setLockActive(true, sid);

  // Advance 25 minutes (crosses midnight from 23:50 to 00:15)
  clock.advanceMin(25);
  const nextDateKey = api.dateKey(clock.getNow());
  assert.notEqual(startDateKey, nextDateKey);

  // Step 1 modal copy
  api.APP.openCancelFocusStep1();
  assert.match(els.get('modalBg').innerHTML, /لغو جلسه مطالعه؟/);
  assert.match(els.get('modalBg').innerHTML, /با لغو این جلسه، زمان ثبت‌نشده آن به آمار مطالعه اضافه نمی‌شود\./);
  assert.match(els.get('modalBg').innerHTML, /بازگشت/);
  assert.match(els.get('modalBg').innerHTML, /ادامه لغو/);

  // Dismiss Step 1 -> session stays untouched
  api.APP.closeModal();
  assert.ok(api.getFocus());
  assert.equal(api.getFocus().sessionId, sid);
  assert.equal(calls.cancelled.length, 0);

  // Open Step 1 -> Step 2, verify exact Persian copy
  api.APP.openCancelFocusStep1();
  api.APP.openCancelFocusStep2();
  assert.match(els.get('modalBg').innerHTML, /مطمئنی می‌خوای این جلسه رو کاملاً لغو کنی؟/);
  assert.match(els.get('modalBg').innerHTML, /خیر، برگرد/);
  assert.match(els.get('modalBg').innerHTML, /بله، لغو کامل جلسه/);

  // Dismiss Step 2 -> session stays untouched
  api.APP.closeModal();
  assert.ok(api.getFocus());
  assert.equal(api.getFocus().sessionId, sid);
  assert.equal(calls.cancelled.length, 0);

  // Complete both steps -> session completely discarded
  api.APP.openCancelFocusStep1();
  api.APP.openCancelFocusStep2();
  api.APP.confirmCancelFocus();

  assert.equal(api.getFocus(), null);
  assert.equal(api.getDB().sessions.length, beforeCount);
  assert.equal(api.dayStudySec(startDateKey), beforeDay);
  assert.equal(api.dayStudySec(nextDateKey), 0);
  assert.equal(api.netTotalStudySec(), beforeTotal);
  assert.equal(api.getDB().sessions[0].id, 'prior_1');
  assert.equal(api.getDB().sessions[0].durationSec, 1800);
  assert.deepEqual(calls.cancelled, [sid]);

  // Double cancel / delayed stop after cancel must be no-ops and add 0s
  const dupCancel = api.cancelFocusSession({ expectedSessionId: sid });
  assert.equal(dupCancel.ok, false);
  const delayedStop = api.stopFocusSession({ expectedSessionId: sid });
  assert.equal(delayedStop.ok, false);
  assert.equal(api.getDB().sessions.length, beforeCount);
  assert.equal(api.netTotalStudySec(), beforeTotal);
});

test('Cancel rejects stale modal session mismatch and rolls back on saveDB failure', () => {
  const h = createHarness({ android: true });
  const { api, calls } = h;

  api.startFocusSession('t_a', { autoSwitch: true });
  const firstSid = api.getFocus().sessionId;
  const mismatch = api.cancelFocusSession({ expectedSessionId: 'stale_other_session' });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.reason, 'session_mismatch');
  assert.equal(api.getFocus().sessionId, firstSid);

  // Simulate persistence failure -> must roll back and NOT tear down active session
  h.setSaveFail(true);
  const failed = api.cancelFocusSession({ expectedSessionId: firstSid });
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'persist_failed');
  assert.ok(api.getFocus());
  assert.equal(api.getFocus().sessionId, firstSid);
  assert.equal(calls.cancelled.length, 0);
});

test('Active stopwatch renders compact App Lock and Cancel buttons alongside existing controls', () => {
  const h = createHarness({ android: true });
  const { api } = h;
  api.startFocusSession('t_today', { autoSwitch: true });
  const html = api.renderTodayTab();
  assert.match(html, /data-testid="focus_applock_btn"/);
  assert.match(html, /قفل برنامه‌ها/);
  assert.match(html, /data-testid="focus_cancel_btn"/);
  assert.match(html, /لغو کرنومتر/);
  assert.match(html, /مکث|ادامه/);
  assert.match(html, /استراحت/);
  assert.match(html, /پایان/);
});

test('PWA and Electron Desktop display honest unsupported message instead of fake locking', () => {
  const pwa = createHarness({ android: false, desktop: false });
  const pwaStatus = pwa.api.FOCUS_APP_LOCK.getStatus();
  assert.equal(pwaStatus.supported, false);
  assert.equal(pwaStatus.platform, 'pwa');
  assert.equal(pwaStatus.active, false);
  const pwaHtml = pwa.api.FOCUS_APP_LOCK.buildModalHtml();
  assert.match(pwaHtml, /پشتیبانی مخصوص اندروید/);
  assert.match(pwaHtml, /PWA/);

  const desk = createHarness({ android: false, desktop: true });
  const deskStatus = desk.api.FOCUS_APP_LOCK.getStatus();
  assert.equal(deskStatus.supported, false);
  assert.equal(deskStatus.platform, 'desktop');
  const deskHtml = desk.api.FOCUS_APP_LOCK.buildModalHtml();
  assert.match(deskHtml, /دسکتاپ/);
  assert.equal(desk.api.FOCUS_APP_LOCK.setEnabled(true), false);
});

test('FOCUS_APP_LOCK handles permissions, Persian/English search, Select/Deselect All, whitelist, and theme sync', () => {
  const h = createHarness({
    android: true,
    perms: { supported: true, platform: 'android', usageAccess: false, overlay: false, notifications: false, allRequiredGranted: false },
    installedApps: [
      { packageName: 'com.example.calc', label: 'ماشین‌حساب', icon: '' },
      { packageName: 'com.example.dict', label: 'ديكشنري انگليسي', icon: '' },
      { packageName: 'org.telegram.messenger', label: 'Telegram', icon: '' }
    ]
  });
  const { api, calls } = h;

  api.startFocusSession('t_today', { autoSwitch: true });
  api.FOCUS_APP_LOCK.openModal();

  // Missing permissions -> honest refusal
  assert.equal(api.FOCUS_APP_LOCK.setEnabled(true), false);
  assert.equal(api.FOCUS_APP_LOCK.isActiveForCurrentSession(), false);
  const htmlNoPerms = api.FOCUS_APP_LOCK.buildModalHtml();
  assert.match(htmlNoPerms, /دسترسی به آمار استفاده/);
  assert.match(htmlNoPerms, /نمایش روی سایر برنامه‌ها/);

  // Grant permissions -> succeeds
  h.setPerms({ supported: true, platform: 'android', usageAccess: true, overlay: true, notifications: true, allRequiredGranted: true });
  assert.equal(api.FOCUS_APP_LOCK.setEnabled(true), true);
  assert.equal(api.FOCUS_APP_LOCK.isActiveForCurrentSession(), true);

  // Persian search normalization (Arabic ي/ك + ZWNJ)
  api.FOCUS_APP_LOCK.setSearch('ماشین حساب');
  assert.equal(api.FOCUS_APP_LOCK.filteredApps().length, 1);
  assert.equal(api.FOCUS_APP_LOCK.filteredApps()[0].packageName, 'com.example.calc');

  api.FOCUS_APP_LOCK.setSearch('دیکشنری');
  assert.equal(api.FOCUS_APP_LOCK.filteredApps().length, 1);
  assert.equal(api.FOCUS_APP_LOCK.filteredApps()[0].packageName, 'com.example.dict');

  // English search
  api.FOCUS_APP_LOCK.setSearch('tele');
  assert.equal(api.FOCUS_APP_LOCK.filteredApps().length, 1);
  assert.equal(api.FOCUS_APP_LOCK.filteredApps()[0].packageName, 'org.telegram.messenger');

  // Select all / deselect all visible
  api.FOCUS_APP_LOCK.setSearch('');
  api.FOCUS_APP_LOCK.selectAllVisible();
  assert.equal(api.UI.appLockWhitelist.size, 3);
  api.FOCUS_APP_LOCK.deselectAllVisible();
  assert.equal(api.UI.appLockWhitelist.size, 0);
  assert.ok(calls.savedWhitelist.length >= 2);

  // Theme sync called when switching themes (initial bootstrap also syncs 'midnight')
  api.FOCUS_APP_LOCK.syncTheme('cyberpunk');
  assert.equal(calls.theme[calls.theme.length - 1], 'cyberpunk');

  // Phase 4D CSS uses theme variables (no broken hardcoded light/dark overrides)
  const cssStart = h.html.indexOf('.focus-secondary-row');
  assert.ok(cssStart > 0);
  const cssBlock = h.html.slice(cssStart, cssStart + 2500);
  assert.match(cssBlock, /var\(--/);
});

test('window.FOCUS_APP_LOCK is exposed globally for MainActivity.onResume() refresh', () => {
  const h = createHarness({
    android: true,
    perms: { supported: true, platform: 'android', usageAccess: false, overlay: false, notifications: false, allRequiredGranted: false }
  });
  // Must be reachable via window.FOCUS_APP_LOCK (previously trapped inside IIFE!)
  assert.equal(typeof h.api.FOCUS_APP_LOCK.onNativeResume, 'function');
  assert.match(h.html, /window\.FOCUS_APP_LOCK\s*=\s*FOCUS_APP_LOCK;/);

  h.api.startFocusSession('t_resume', { autoSwitch: true });
  h.api.FOCUS_APP_LOCK.openModal();
  assert.equal(h.api.UI.appLockOpen, true);
  assert.match(h.els.get('appLockModalBody').innerHTML, /دسترسی به آمار استفاده/);

  // Simulate returning from Android Settings after granting permissions
  h.setPerms({ supported: true, platform: 'android', usageAccess: true, overlay: true, notifications: true, allRequiredGranted: true });
  h.api.FOCUS_APP_LOCK.onNativeResume();
  assert.doesNotMatch(h.els.get('appLockModalBody').innerHTML, /دسترسی به آمار استفاده/);
});

test('All five active stopwatch buttons work, have type=button, stay clickable after modal close, and finish registers once while cancel registers zero', () => {
  const h = createHarness({ android: true });
  const { api, clock, calls } = h;

  const totalBeforeStart = api.netTotalStudySec();
  const sessionsBefore = api.getDB().sessions.length;
  const start = api.startFocusSession('t_all_btns', { autoSwitch: true });
  assert.equal(start.ok, true);
  const sid = api.getFocus().sessionId;
  const html = api.renderTodayTab();

  // Every active control must be type="button", have its exact handler, and NOT be disabled when idle
  const testIds = [
    ['focus_pause_btn', 'APP.toggleFocusPause()'],
    ['focus_break_btn', 'APP.openBreakModal()'],
    ['focus_stop_btn', 'APP.stopFocus()'],
    ['focus_applock_btn', 'APP.openFocusAppLockModal()'],
    ['focus_cancel_btn', 'APP.openCancelFocusStep1()']
  ];
  for (const [tid, handler] of testIds) {
    const m = html.match(new RegExp(`<button[^>]*data-testid="${tid}"[^>]*>`));
    assert.ok(m, `Missing button ${tid}`);
    assert.match(m[0], /type="button"/);
    assert.ok(m[0].includes(handler), `Handler mismatch for ${tid}`);
    assert.doesNotMatch(m[0], /\bdisabled\b/);
  }

  // Open & close App Lock modal -> stopwatch still running and controls intact
  api.APP.openFocusAppLockModal();
  assert.equal(api.UI.appLockOpen, true);
  api.APP.closeModal();
  assert.equal(api.UI.appLockOpen, false);
  assert.equal(api.getFocus().sessionId, sid);

  // Pause & Resume toggle cleanly
  clock.advanceSec(120);
  const paused = api.toggleFocusPause();
  assert.equal(paused.ok, true);
  assert.equal(api.getFocus().isPaused, true);
  assert.match(api.renderTodayTab(), /▶ ادامه/);
  const resumed = api.toggleFocusPause();
  assert.equal(resumed.ok, true);
  assert.equal(api.getFocus().isPaused, false);
  assert.match(api.renderTodayTab(), /⏸ مکث/);

  // Break modal opens cleanly and resets UI.appLockOpen to prevent stale async overwrite
  api.APP.openFocusAppLockModal();
  assert.equal(api.UI.appLockOpen, true);
  api.openModal('<div>other modal</div>');
  assert.equal(api.UI.appLockOpen, false);
  api.APP.closeModal();

  // Finish registers exactly once (live focus transitions to persisted session with zero double counting)
  clock.advanceSec(180);
  const totalWithLive = api.netTotalStudySec();
  assert.equal(totalWithLive - totalBeforeStart, 300);
  const fin = api.stopFocusSession();
  assert.equal(fin.ok, true);
  assert.equal(fin.sec, 300);
  assert.equal(api.getFocus(), null);
  assert.equal(api.getDB().sessions.length, sessionsBefore + 1);
  assert.equal(api.netTotalStudySec() - totalBeforeStart, 300);
  assert.deepEqual(calls.ended, [sid]);
  const dupFin = api.stopFocusSession();
  assert.equal(dupFin.ok, false);
  assert.equal(api.getDB().sessions.length, sessionsBefore + 1);
  assert.equal(api.netTotalStudySec() - totalBeforeStart, 300);
});

test('Throwing Focus App Lock bridge never breaks stopwatch rendering or timer controls', () => {
  const h = createHarness({ android: true });
  const { api, clock } = h;

  // Force every appLock* method on FOCUS_APP_LOCK's backing bridge to throw via monkey-patching
  const origIsActive = api.FOCUS_APP_LOCK.isActiveForCurrentSession;
  const origOnPaused = api.FOCUS_APP_LOCK.onSessionPaused;
  const origOnEnded = api.FOCUS_APP_LOCK.onSessionEnded;
  api.FOCUS_APP_LOCK.isActiveForCurrentSession = () => { throw new Error('bridge crash'); };
  api.FOCUS_APP_LOCK.onSessionPaused = () => { throw new Error('bridge crash'); };
  api.FOCUS_APP_LOCK.onSessionEnded = () => { throw new Error('bridge crash'); };

  api.startFocusSession('t_safe', { autoSwitch: true });
  const rendered = api.renderTodayTab();
  assert.match(rendered, /data-testid="focus_pause_btn"/);
  assert.match(rendered, /data-testid="focus_applock_btn"/);
  assert.match(rendered, /data-testid="focus_cancel_btn"/);

  clock.advanceSec(60);
  assert.equal(api.toggleFocusPause().ok, true);
  assert.equal(api.toggleFocusPause().ok, true);
  assert.equal(api.stopFocusSession().ok, true);
  assert.equal(api.getFocus(), null);

  api.FOCUS_APP_LOCK.isActiveForCurrentSession = origIsActive;
  api.FOCUS_APP_LOCK.onSessionPaused = origOnPaused;
  api.FOCUS_APP_LOCK.onSessionEnded = origOnEnded;
});

test('Narrow-screen stopwatch CSS enforces minmax grids, 48dp touch targets, valid theme tokens, and color-mix fallbacks', () => {
  const h = createHarness({ android: true });
  const start = h.html.indexOf('/* ==================== PHASE 4D: FOCUS APP LOCK & SAFE CANCEL ==================== */');
  const end = h.html.indexOf('</style>', start);
  assert.ok(start > 0 && end > start);
  const css = h.html.slice(start, end);

  assert.match(css, /\.focus-primary-row\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /\.focus-secondary-row\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /\.focus-primary-row\s+\.btn\s*\{[^}]*min-width:\s*0/);
  assert.match(css, /\.focus-primary-row\s+\.btn\s*\{[^}]*min-height:\s*48px/);
  assert.match(css, /\.focus-secondary-row\s+\.btn\s*\{[^}]*min-width:\s*0/);
  assert.match(css, /\.focus-secondary-row\s+\.btn\s*\{[^}]*min-height:\s*48px/);
  assert.doesNotMatch(css, /var\(--muted\)/, 'Phase 4D CSS must not reference undefined --muted token');
  assert.match(css, /@media\s*\(max-width:\s*360px\)/);
  // Every color-mix declaration in Phase 4D CSS has a solid fallback immediately preceding it
  assert.match(css, /background:\s*var\(--bad-soft\);\s*\n\s*background:\s*color-mix/);
  assert.match(css, /border-color:\s*var\(--ok\);\s*\n\s*border-color:\s*color-mix/);
});

