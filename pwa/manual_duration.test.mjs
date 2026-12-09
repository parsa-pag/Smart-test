import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const { SMART_MERGE } = require(path.join(rootDir, 'app', 'src', 'main', 'assets', 'account_sync.js'));

function createMockAppHarness(initialStorage = {}) {
  const html = fs.readFileSync(path.join(rootDir, 'app', 'src', 'main', 'assets', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1])
    .filter(s => s.trim().length > 0);
  const appScript = scripts[scripts.length - 1];

  const storageMap = new Map(Object.entries(initialStorage));
  const toasts = [];
  let elementsById = new Map();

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
      style: { display: attrs.display || '' },
      classList: makeClassList(attrs.className || ''),
      attributes: { ...attrs },
      textContent: attrs.textContent || '',
      scrollTop: 0,
      children: [],
      _innerHTML: '',
      parentNode: {
        querySelectorAll() { return []; }
      },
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

  function decodeHtmlEntities(s) {
    return String(s || '')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  function parseModalInputs(markup) {
    // Rebuild modal child elements deterministically from rendered HTML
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
      const ariaHiddenMatch = attrStr.match(/\baria-hidden="([^"]*)"/);
      const el = createEl(elId, tag, {
        className: clsMatch ? clsMatch[1] : '',
        value: valMatch ? decodeHtmlEntities(valMatch[1]) : '',
        checked: /\bchecked\b/.test(attrStr),
        disabled: /\bdisabled\b/.test(attrStr),
        readonly: /\breadonly\b/.test(attrStr),
        display: dispMatch ? dispMatch[1].trim() : ''
      });
      if (ariaHiddenMatch) el.setAttribute('aria-hidden', ariaHiddenMatch[1]);
      if (tag === 'textarea') {
        const after = markup.slice(m.index + m[0].length);
        const endIdx = after.indexOf('</textarea>');
        if (endIdx >= 0) el.value = decodeHtmlEntities(after.slice(0, endIdx));
      }
      elementsById.set(elId, el);
    }
    const toastRe = /<!--dummy-->/;
    void toastRe;
  }

  const staticIds = ['styleInject', 'appMain', 'appNav', 'brandLogo', 'brandTitle', 'modalBg', 'modalBody', 'drawerBg', 'drawer', 'toastHost'];
  staticIds.forEach(id => elementsById.set(id, createEl(id)));

  // Capture toasts via toastHost.appendChild
  const toastHost = elementsById.get('toastHost');
  toastHost.appendChild = node => {
    toasts.push(node.textContent || '');
    return node;
  };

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
    scrollTo: () => {},
    requestAnimationFrame(cb) { if (cb) cb(); }
  };
  sandbox.window = sandbox;

  vm.runInNewContext(appScript, sandbox, { filename: 'index.html#main' });

  // Wait Wait - let's check if setInterval replacement matched accurately
  return {
    window: sandbox,
    el: id => elementsById.get(id) || null,
    getDB: () => JSON.parse(storageMap.get('sts_v5_db') || '{}'),
    getRawDB: () => storageMap.get('sts_v5_db'),
    getToasts: () => toasts.slice(),
    clearToasts: () => { toasts.length = 0; },
    isModalOpen: () => elementsById.get('modalBg').classList.contains('on'),
    getModalHTML: () => elementsById.get('modalBg').innerHTML
  };
}

function addTodayLiveTask(h, opts = {}) {
  const dbBefore = h.getDB();
  const prevIds = new Set((dbBefore.tasks || []).map(t => t.id));
  const today = (() => {
    const dt = new Date();
    return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
  })();
  const targetDate = opts.date || today;
  h.window.APP.openTaskModal(targetDate, 0);
  h.el('tfTitle').value = opts.title || 'ریاضی — مشتق';
  if (opts.desc !== undefined) h.el('tfDesc').value = opts.desc;
  h.window.APP.tfSetMode('live');
  if (opts.minutes !== undefined) {
    h.el('tfLiveDur').value = String(opts.minutes);
    h.window.APP.onLiveDurInput(String(opts.minutes));
  }
  if (opts.repeatWeekly) h.el('tfRep').checked = true;
  h.window.APP.saveTask(0, 0, targetDate);
  const dbAfter = h.getDB();
  return dbAfter.tasks.find(t => !prevIds.has(t.id));
}

test('manual study duration: 120m -> 45m decreases session total and stats cleanly without duplication', () => {
  const h = createMockAppHarness();
  const task = addTodayLiveTask(h, { title: 'ریاضی', minutes: 120 });
  assert.ok(task);
  assert.equal(task.spent, 7200);
  assert.equal(h.getDB().sessions.filter(s => s.taskId === task.id).length, 1);

  // Reopen edit modal and confirm initial value is 120 directly below live selector
  h.window.APP.openTaskModal(task.date, task.id);
  const modalHtml = h.getModalHTML();
  assert.match(modalHtml, /id="tfMdLive"[\s\S]*id="tfLiveDurWrap"[\s\S]*id="tfTimeWrap"/);
  assert.match(modalHtml, /مدت مطالعه ثبت‌شده/);
  assert.match(modalHtml, /اگر زمان‌سنج را اشتباهی روشن گذاشتی/);
  assert.match(modalHtml, /چند دقیقه مطالعه کردی؟/);
  assert.equal(h.el('tfLiveDur').value, '120');
  assert.ok(h.el('tfLiveDurWrap').classList.contains('open'));

  // Change 120 -> 45 and save
  h.el('tfLiveDur').value = '45';
  h.window.APP.saveTask(task.id, 0, task.date);
  assert.equal(h.isModalOpen(), false);

  const db = h.getDB();
  const updatedTask = db.tasks.find(t => t.id === task.id);
  const taskSessions = db.sessions.filter(s => s.taskId === task.id);
  assert.equal(updatedTask.spent, 2700);
  assert.equal(taskSessions.length, 1);
  assert.equal(taskSessions[0].durationSec, 2700);

  // Verify stats UI displays 0:45 (2700s -> 45m, no decimal hours) and hero shows 0:45:00
  h.window.APP.goTab('stats');
  assert.match(h.el('appMain').innerHTML, /۰:۴۵/);
  assert.doesNotMatch(h.el('appMain').innerHTML, /۰\.۸/);
  h.window.APP.goTab('today');
  assert.match(h.el('appMain').innerHTML, /۰:۴۵:۰۰/);
});

test('manual study duration: increasing, unchanged reopen-save, multiple sessions trimming, zeroing, Persian digits & decimals', () => {
  const h = createMockAppHarness();
  const task = addTodayLiveTask(h, { title: 'فیزیک', minutes: 30 });
  const initialSessions = h.getDB().sessions.filter(s => s.taskId === task.id);
  assert.equal(initialSessions.length, 1);
  const firstSessionId = initialSessions[0].id;

  // Increase 30 -> 90m
  h.window.APP.openTaskModal(task.date, task.id);
  h.el('tfLiveDur').value = '90';
  h.window.APP.saveTask(task.id, 0, task.date);
  let db = h.getDB();
  assert.equal(db.tasks.find(t => t.id === task.id).spent, 5400);
  assert.equal(db.sessions.filter(s => s.taskId === task.id).length, 1);
  assert.equal(db.sessions[0].id, firstSessionId);

  // Open & save repeatedly WITHOUT editing duration -> no duplicate adjustment sessions
  h.window.APP.openTaskModal(task.date, task.id);
  h.window.APP.saveTask(task.id, 0, task.date);
  h.window.APP.openTaskModal(task.date, task.id);
  h.window.APP.saveTask(task.id, 0, task.date);
  db = h.getDB();
  assert.equal(db.sessions.filter(s => s.taskId === task.id).length, 1);
  assert.equal(db.sessions[0].durationSec, 5400);

  // Persian numerals with decimal: ۴۵٫۵ minutes -> 2730 seconds
  h.window.APP.openTaskModal(task.date, task.id);
  h.el('tfLiveDur').value = '۴۵٫۵';
  h.window.APP.saveTask(task.id, 0, task.date);
  db = h.getDB();
  assert.equal(db.tasks.find(t => t.id === task.id).spent, 2730);
  assert.equal(db.sessions[0].durationSec, 2730);

  // Zeroing removes empty sessions cleanly and tracks deletion tombstone
  h.window.APP.openTaskModal(task.date, task.id);
  h.el('tfLiveDur').value = '۰';
  h.window.APP.saveTask(task.id, 0, task.date);
  db = h.getDB();
  assert.equal(db.tasks.find(t => t.id === task.id).spent, 0);
  assert.equal(db.sessions.filter(s => s.taskId === task.id).length, 0);
  assert.ok(db.meta.sessionDeletions && db.meta.sessionDeletions[String(firstSessionId)] > 0);
});

test('manual study duration: multi-session reduction trims newest sessions first and preserves older session metadata', () => {
  const now = Date.now();
  const dt = new Date(now);
  const today = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
  const seed = {
    version: 5,
    categories: [{ id: 7, name: 'زیست', color: '#22c55e' }],
    tasks: [{ id: 100, kind: 'day', date: today, title: 'زیست فصل ۱', desc: '', catId: 7, actType: 'study', testCount: 0, mode: 'live', from: '15:00', to: '16:00', done: false, doneDay: null, spent: 7200, repeatWeekly: false, srcId: null }],
    sessions: [
      { id: 1001, startTs: now - 3600000, durationSec: 1800, catId: 7, taskId: 100, mode: 'free' },
      { id: 1002, startTs: now - 1000000, durationSec: 5400, catId: 7, taskId: 100, mode: 'pom' }
    ]
  };
  const h = createMockAppHarness({ sts_v5_db: JSON.stringify(seed) });

  // Reduce 120m (1800 + 5400) -> 45m (2700s): older 1800 untouched, newer 5400 -> 900
  h.window.APP.openTaskModal(today, 100);
  h.el('tfLiveDur').value = '45';
  h.window.APP.saveTask(100, 0, today);
  let db = h.getDB();
  let list = db.sessions.filter(s => s.taskId === 100).sort((a, b) => a.startTs - b.startTs);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 1001);
  assert.equal(list[0].durationSec, 1800);
  assert.equal(list[1].id, 1002);
  assert.equal(list[1].durationSec, 900);
  assert.equal(list[1].mode, 'pom');

  // Reduce further 45m -> 20m (1200s): newer 900 removed & tombstoned, older 1800 trimmed -> 1200
  h.window.APP.openTaskModal(today, 100);
  h.el('tfLiveDur').value = '20';
  h.window.APP.saveTask(100, 0, today);
  db = h.getDB();
  list = db.sessions.filter(s => s.taskId === 100);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 1001);
  assert.equal(list[0].durationSec, 1200);
  assert.equal(list[0].catId, 7);
  assert.equal(db.tasks.find(t => t.id === 100).spent, 1200);
  assert.ok(db.meta.sessionDeletions['1002'] > 0);
});

test('manual study duration: validation rejects negative/invalid/empty, cancel discards, and mode toggle preserves entered minutes', () => {
  const h = createMockAppHarness();
  const task = addTodayLiveTask(h, { title: 'شیمی', desc: 'توضیح اصلی', minutes: 60 });

  h.window.APP.openTaskModal(task.date, task.id);
  for (const bad of ['-5', 'abc', '']) {
    h.clearToasts();
    h.el('tfLiveDur').value = bad;
    h.window.APP.saveTask(task.id, 0, task.date);
    assert.equal(h.isModalOpen(), true, `Modal should stay open for invalid input "${bad}"`);
    assert.ok(h.getToasts().length >= 1, `Toast should explain error for "${bad}"`);
    assert.equal(h.getDB().tasks.find(t => t.id === task.id).spent, 3600);
  }

  // Cancel discards edits
  h.el('tfLiveDur').value = '15';
  h.window.APP.closeModal();
  assert.equal(h.getDB().tasks.find(t => t.id === task.id).spent, 3600);

  // Toggle live -> time -> live preserves input value and toggles classes cleanly
  h.window.APP.openTaskModal(task.date, task.id);
  h.el('tfLiveDur').value = '75';
  h.el('tfTitle').value = 'شیمی آلی';
  h.window.APP.tfSetMode('time');
  assert.equal(h.el('tfLiveDurWrap').classList.contains('open'), false);
  assert.equal(h.el('tfTimeWrap').style.display, 'grid');
  assert.equal(h.el('tfTitle').value, 'شیمی آلی');

  h.window.APP.tfSetMode('live');
  assert.equal(h.el('tfLiveDurWrap').classList.contains('open'), true);
  assert.equal(h.el('tfTimeWrap').style.display, 'none');
  assert.equal(h.el('tfLiveDur').value, '75');
  h.window.APP.saveTask(task.id, 0, task.date);
  const updated = h.getDB().tasks.find(t => t.id === task.id);
  assert.equal(updated.title, 'شیمی آلی');
  assert.equal(updated.spent, 4500);
});

test('active timer protection blocks editing duration on running task while allowing edits to title and other tasks', () => {
  const h = createMockAppHarness();
  const taskA = addTodayLiveTask(h, { title: 'تسک اول', minutes: 60 });
  const taskB = addTodayLiveTask(h, { title: 'تسک دوم', minutes: 120 });

  // Start stopwatch on taskA
  h.window.APP.startTaskFocus(taskA.id);
  let db = h.getDB();
  assert.ok(db.focus && db.focus.phase === 'work' && db.focus.taskId === taskA.id);

  // Opening taskA modal shows active timer warning & disabled input & blocks switching mode to time
  h.window.APP.openTaskModal(taskA.date, taskA.id);
  assert.ok(h.el('tfLiveDurTimerWarn'), 'Active timer notice must appear');
  assert.equal(h.el('tfLiveDur').disabled, true);
  h.clearToasts();
  h.window.APP.tfSetMode('time');
  assert.ok(h.getToasts().some(t => t.includes('زمان‌سنج')), 'Blocking mode switch toast expected');

  // Editing title ONLY on taskA works cleanly without stopping DB.focus
  h.el('tfTitle').value = 'تسک اول ویرایش‌شده';
  h.window.APP.saveTask(taskA.id, 0, taskA.date);
  db = h.getDB();
  assert.equal(db.tasks.find(t => t.id === taskA.id).title, 'تسک اول ویرایش‌شده');
  assert.ok(db.focus && db.focus.phase === 'work' && db.focus.taskId === taskA.id, 'Running timer must remain intact');

  // Programmatic attempt to alter duration while timer runs is blocked
  h.window.APP.openTaskModal(taskA.date, taskA.id);
  h.el('tfLiveDur').value = '10';
  h.clearToasts();
  h.window.APP.saveTask(taskA.id, 0, taskA.date);
  assert.equal(h.isModalOpen(), true);
  assert.ok(h.getToasts().some(t => t.includes('متوقف کن')));
  h.window.APP.closeModal();

  // Editing taskB (different task) succeeds normally while taskA timer keeps running
  h.window.APP.openTaskModal(taskB.date, taskB.id);
  assert.equal(h.el('tfLiveDurTimerWarn'), null);
  assert.equal(h.el('tfLiveDur').disabled, false);
  h.el('tfLiveDur').value = '45';
  h.window.APP.saveTask(taskB.id, 0, taskB.date);
  db = h.getDB();
  assert.equal(db.tasks.find(t => t.id === taskB.id).spent, 2700);
  assert.ok(db.focus && db.focus.phase === 'work' && db.focus.taskId === taskA.id);
});

test('persistence across reload, previous date anchoring, weekly repeats, legacy data, and two-device E2EE sync merge', () => {
  // Previous date anchoring + zero existing sessions
  const h = createMockAppHarness();
  const prevDate = '2026-12-01';
  const prevTask = addTodayLiveTask(h, { date: prevDate, title: 'تاریخ قبلی', minutes: 45, repeatWeekly: true });
  let db = h.getDB();
  assert.equal(prevTask.spent, 2700);
  const prevSession = db.sessions.find(s => s.taskId === prevTask.id);
  const pDt = new Date(prevSession.startTs);
  const pKey = pDt.getFullYear() + '-' + String(pDt.getMonth() + 1).padStart(2, '0') + '-' + String(pDt.getDate()).padStart(2, '0');
  assert.equal(pKey, prevDate, 'New session for previous date must anchor to that exact date');

  // Render planner to spawn weekly repeats, flush to storage, and verify cloned weekly repeat stays independent (spent = 0)
  h.window.APP.goTab('plan');
  h.window.APP.flushDB();
  db = h.getDB();
  const clones = db.tasks.filter(t => t.srcId === prevTask.id);
  assert.ok(clones.length >= 1);
  clones.forEach(c => assert.equal(c.spent, 0));

  // Edit repeated clone manual duration without altering original past-date task
  const clone = clones[0];
  h.window.APP.openTaskModal(clone.date, clone.id);
  h.el('tfLiveDur').value = '30';
  h.window.APP.saveTask(clone.id, 0, clone.date);
  db = h.getDB();
  assert.equal(db.tasks.find(t => t.id === clone.id).spent, 1800);
  assert.equal(db.tasks.find(t => t.id === prevTask.id).spent, 2700);

  // Reload persistence in fresh instance using saved localStorage JSON
  const savedRaw = h.getRawDB();
  const hReload = createMockAppHarness({ sts_v5_db: savedRaw });
  const reloadedTask = hReload.getDB().tasks.find(t => t.id === prevTask.id);
  assert.equal(reloadedTask.spent, 2700);

  // Legacy task with spent=3600 and 0 sessions: open & save unchanged keeps legacy state; changing creates session
  const legId = 9999;
  const legacyDb = hReload.getDB();
  legacyDb.tasks.push({ id: legId, kind: 'day', date: prevDate, title: 'لگاسی', desc: '', catId: 0, actType: 'study', testCount: 0, mode: 'live', from: '15:00', to: '16:00', done: false, doneDay: null, spent: 3600, repeatWeekly: false, srcId: null });
  const hLeg = createMockAppHarness({ sts_v5_db: JSON.stringify(legacyDb) });
  hLeg.window.APP.openTaskModal(prevDate, legId);
  assert.equal(hLeg.el('tfLiveDur').value, '60');
  hLeg.window.APP.saveTask(legId, 0, prevDate);
  assert.equal(hLeg.getDB().sessions.filter(s => s.taskId === legId).length, 0);
  hLeg.window.APP.openTaskModal(prevDate, legId);
  hLeg.el('tfLiveDur').value = '45';
  hLeg.window.APP.saveTask(legId, 0, prevDate);
  assert.equal(hLeg.getDB().sessions.filter(s => s.taskId === legId).length, 1);
  assert.equal(hLeg.getDB().tasks.find(t => t.id === legId).spent, 2700);

  // Two-device E2EE merge after decreasing 120m -> 45m and zeroing a session on Device B
  const deviceA = {
    version: 5,
    tasks: [{ id: 50, kind: 'day', date: prevDate, title: 'فیزیک', mode: 'live', spent: 7200, updatedAt: 1000 }],
    sessions: [
      { id: 501, startTs: 1000, durationSec: 1800, catId: 1, taskId: 50, mode: 'free' },
      { id: 502, startTs: 2000, durationSec: 5400, catId: 1, taskId: 50, mode: 'free' }
    ],
    meta: { updatedAt: 1000 }
  };
  const deviceB = {
    version: 5,
    tasks: [{ id: 50, kind: 'day', date: prevDate, title: 'فیزیک', mode: 'live', spent: 1200, spentUpdatedAt: 5000, updatedAt: 5000 }],
    sessions: [
      { id: 501, startTs: 1000, durationSec: 1200, catId: 1, taskId: 50, mode: 'free', updatedAt: 5000 }
    ],
    meta: { updatedAt: 5000, sessionDeletions: { '502': 5000 } }
  };
  const merged = SMART_MERGE.mergeDb(deviceA, deviceB);
  assert.equal(merged.sessions.length, 1);
  assert.equal(merged.sessions[0].id, 501);
  assert.equal(merged.sessions[0].durationSec, 1200);
  assert.equal(merged.tasks[0].spent, 1200);

  const mergedReverse = SMART_MERGE.mergeDb(deviceB, deviceA);
  assert.equal(mergedReverse.sessions.length, 1);
  assert.equal(mergedReverse.tasks[0].spent, 1200);
});
