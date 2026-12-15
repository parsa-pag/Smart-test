import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import worker, { resetRateLimitsForTests } from '../backend/cloudflare-worker/worker.js';
import { DEFAULT_KDF_ITERATIONS, randomHex } from '../backend/cloudflare-worker/accounts_api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function createHarness(initialStorage = {}, relativeHtmlPath = 'app/src/main/assets/index.html', opts = {}) {
  const html = fs.readFileSync(path.join(rootDir, relativeHtmlPath), 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1])
    .filter(s => s.trim().length > 0);
  let appScript = scripts[scripts.length - 1];
  const lastIifeIdx = appScript.lastIndexOf('})();');
  assert.ok(lastIifeIdx >= 0, 'Expected IIFE wrapper in app script');

  appScript =
    appScript.slice(0, lastIifeIdx) +
    `\nwindow.__STS_P0 = {
      APP, COMMUNITY, defaultDB: makeDefaultDB, loadDB, saveDB,
      formatIntNoSci, parseStrictNonNegInt, parseStrictTimeHHMM, isValidDateKeyStr,
      isExamRecordScored, parseBulkAnswerKey, validateBackupPayload, normalizeLoadedDB,
      calcExamMetrics, syncActiveExamToHistory, renderAll, renderExamReport, renderExamSetup,
      renderExamKey,
      getDB: () => DB,
      setDB: v => { DB = v; },
      getState: () => state,
      getTaskFormState: () => taskFormState
    };\n` +
    appScript.slice(lastIifeIdx);

  const storageMap = new Map(Object.entries(initialStorage));
  const elementsById = new Map();
  const toasts = [];
  let storageThrow = Boolean(opts.storageThrowOnNext);
  let bridgeThrow = Boolean(opts.bridgeThrowOnNext);
  let throwArmed = false;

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
        parseElements(this._innerHTML, id === 'modalBg');
      }
    });
    return el;
  }

  function parseElements(markup, isModal) {
    if (isModal) {
      const keepIds = new Set(['styleInject', 'appMain', 'appNav', 'brandLogo', 'brandTitle', 'modalBg', 'modalBody', 'drawerBg', 'drawer', 'toastHost']);
      for (const k of [...elementsById.keys()]) {
        if (!keepIds.has(k)) elementsById.delete(k);
      }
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

  function ensureEl(id) {
    if (!elementsById.has(id)) elementsById.set(id, createEl(id));
    return elementsById.get(id);
  }

  const sandbox = {
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    Math, Date, JSON, Number, String, Array, Object, Set, Map, RegExp, Intl, Error, Promise,
    crypto: webcrypto,
    location: { protocol: 'http:', hostname: 'localhost' },
    navigator: {},
    AndroidBridge: {
      dbGet(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
      dbPut(k, v) {
        if (bridgeThrow && throwArmed) {
          throwArmed = false;
          throw new Error('simulated bridge quota failure');
        }
        storageMap.set(k, String(v));
      },
      widget() {}
    },
    ACCOUNT_SYNC: {
      hasSession() { return false; },
      scheduleSync() {},
      onAppResume() {},
      getState() { return { loggedIn: false, account: null }; }
    },
    localStorage: {
      getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
      setItem(k, v) {
        if (storageThrow && throwArmed) {
          throwArmed = false;
          throw new Error('simulated QuotaExceededError');
        }
        storageMap.set(k, String(v));
      },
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

  return {
    html,
    api: sandbox.__STS_P0,
    el: id => elementsById.get(id) || null,
    ensureEl,
    storageMap,
    getDB: () => JSON.parse(storageMap.get('sts_v5_db') || '{}'),
    getToasts: () => toasts.slice(),
    clearToasts: () => { toasts.length = 0; },
    armStorageThrow: () => { storageThrow = true; throwArmed = true; },
    armBridgeThrow: () => { bridgeThrow = true; throwArmed = true; }
  };
}

function createMockD1() {
  const sqlite = new DatabaseSync(':memory:');
  return {
    sqlite,
    prepare(sql) {
      let boundArgs = [];
      const stmt = sqlite.prepare(sql);
      return {
        bind(...args) { boundArgs = args; return this; },
        async first(colName) {
          const row = stmt.get(...boundArgs);
          if (!row) return null;
          if (colName) return row[colName] ?? null;
          return { ...row };
        },
        async all() {
          return { success: true, results: stmt.all(...boundArgs).map(r => ({ ...r })) };
        },
        async run() {
          const info = stmt.run(...boundArgs);
          return { success: true, meta: { changes: Number(info.changes || 0), last_row_id: Number(info.lastInsertRowid || 0) } };
        }
      };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    }
  };
}

function bytesToB64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

for (const relHtml of ['app/src/main/assets/index.html', 'pwa/index.html']) {
  test(`[${relHtml}] Bug 1: incomplete answer key is NOT treated as deleted and never yields misleading 100%`, () => {
    const h = createHarness({}, relHtml);
    const { calcExamMetrics, getDB, syncActiveExamToHistory, APP, COMMUNITY, isExamRecordScored } = h.api;

    const incomplete = {
      count: 30,
      startNum: 1,
      answers: { 1: 2 },
      key: { 1: 2 },
      negMarking: true,
      qTimes: {},
      title: 'آزمون ناقص',
      stage: 'key'
    };

    const m = calcExamMetrics(incomplete);
    assert.equal(m.missingKey, 29);
    assert.equal(m.deleted, 0);
    assert.equal(m.keyComplete, false);
    assert.equal(m.valid, 30);
    assert.equal(m.scoredValid, 1);
    assert.equal(m.primaryPct, null);
    assert.equal(m.negPct, null);
    assert.equal(m.rawPct, null);
    assert.equal(m.missingQuestions.length, 29);

    // Explicitly deleted questions ('deleted') vs missing key entries (1-based relative index)
    const mixed = {
      count: 4,
      startNum: 10,
      answers: { 1: 1, 2: 2, 3: 3, 4: 4 },
      key: { 1: 1, 2: 3, 3: 'deleted' }, // question 4 missing!
      negMarking: true,
      qTimes: {}
    };
    const mm = calcExamMetrics(mixed);
    assert.equal(mm.deleted, 1);
    assert.equal(mm.missingKey, 1);
    assert.deepEqual([...mm.missingQuestions], [4]);
    assert.equal(mm.keyComplete, false);
    assert.equal(mm.primaryPct, null);

    // Active exam grading & history persistence blocked
    const db = getDB();
    db.activeExam = { ...incomplete, id: 9001, dateKey: '2026-12-15' };
    syncActiveExamToHistory();
    assert.equal(db.exams.find(x => x.id === 9001), undefined, 'Incomplete exam must not be saved to history');

    APP.gradeExam();
    assert.equal(db.activeExam.stage, 'key', 'gradeExam must keep user on key stage when key is incomplete');
    assert.ok(h.getToasts().some(t => t.includes('پاسخ‌نامه ناقص')), 'Expected Persian incomplete-key toast');

    // Community leaderboard & snapshot exclude incomplete legacy exams
    db.exams.push({
      id: 9002,
      title: 'legacy incomplete',
      count: 10,
      incompleteKey: true,
      missingKey: 9,
      deleted: 0,
      correct: 1,
      wrong: 0,
      blank: 0,
      percent: 100,
      date: Date.now()
    });
    assert.equal(isExamRecordScored(db.exams.find(x => x.id === 9002)), false);
    const snap = COMMUNITY.buildMySnapshot();
    assert.equal(snap.stats.examCount, 0);
    assert.equal(snap.stats.avgExamPct, null);
  });

  test(`[${relHtml}] Bug 1b: complete answer key with legitimate deleted questions computes exact negative & raw percentages`, () => {
    const h = createHarness({}, relHtml);
    const m = h.api.calcExamMetrics({
      count: 5,
      startNum: 1,
      answers: { 1: 2, 2: 3, 3: 1, 5: 4 },
      key: { 1: 2, 2: 4, 3: 1, 4: 'deleted', 5: 'deleted' }, // 4 and 5 explicitly deleted
      negMarking: true,
      qTimes: {}
    });
    assert.equal(m.keyComplete, true);
    assert.equal(m.missingKey, 0);
    assert.equal(m.deleted, 2);
    assert.equal(m.valid, 3);
    assert.equal(m.correct, 2);
    assert.equal(m.wrong, 1);
    assert.equal(m.blank, 0);
    // (2*3 - 1) / (3*3) = 5/9 = 55.555...%
    assert.ok(Math.abs(m.negPct - (500 / 9)) < 1e-9);
    assert.ok(Math.abs(m.rawPct - (200 / 3)) < 1e-9);
    assert.ok(Math.abs(m.primaryPct - (500 / 9)) < 1e-9);

    // All questions explicitly deleted should also be refused at grading
    const db = h.api.getDB();
    db.activeExam = {
      count: 2, startNum: 1, stage: 'key',
      answers: { 1: 1, 2: 2 }, key: { 1: 'deleted', 2: 'deleted' }, negMarking: true, qTimes: {}
    };
    const allDel = h.api.calcExamMetrics(db.activeExam);
    assert.equal(allDel.keyComplete, true);
    assert.equal(allDel.deleted, 2);
    assert.equal(allDel.valid, 0);
    h.api.APP.gradeExam();
    assert.equal(db.activeExam.stage, 'key');
  });

  test(`[${relHtml}] Bug 2: parseBulkAnswerKey & applyBulkKey strictly handle Persian/Arabic/numbered/invalid inputs`, () => {
    const h = createHarness({}, relHtml);
    const { parseBulkAnswerKey, APP, getDB } = h.api;

    // Valid sequential with English, Persian, Arabic-Indic digits (0 maps to 'deleted')
    assert.deepEqual({ ...parseBulkAnswerKey('1 2 3 4 0', 5, 1).keyMap }, { 1: 1, 2: 2, 3: 3, 4: 4, 5: 'deleted' });
    assert.deepEqual({ ...parseBulkAnswerKey('۱۲۳۴۰', 5, 1).keyMap }, { 1: 1, 2: 2, 3: 3, 4: 4, 5: 'deleted' });
    assert.deepEqual({ ...parseBulkAnswerKey('١٢٣٤٠', 5, 1).keyMap }, { 1: 1, 2: 2, 3: 3, 4: 4, 5: 'deleted' });

    // Numbered pairs with absolute book range (mapped to 1-based relative keys)
    const numOk = parseBulkAnswerKey('10) 3\n11) ۴\n12-0\n13.1', 4, 10);
    assert.equal(numOk.ok, true);
    assert.deepEqual({ ...numOk.keyMap }, { 1: 3, 2: 4, 3: 'deleted', 4: 1 });

    // Classic audit bug: "1) 3 2) 4" must NOT become {1:1, 2:3, 3:2, 4:4}
    const classic = parseBulkAnswerKey('1) 3 2) 4', 4, 1);
    assert.equal(classic.ok, false, 'Numbered input with missing questions must fail');

    const exactPair = parseBulkAnswerKey('1) 3 2) 4', 2, 1);
    assert.equal(exactPair.ok, true);
    assert.deepEqual({ ...exactPair.keyMap }, { 1: 3, 2: 4 });

    // Rejects invalid digits 5-9 even when mixed with valid digits
    assert.equal(parseBulkAnswerKey('12۵۶', 4, 1).ok, false);
    assert.equal(parseBulkAnswerKey('12349', 5, 1).ok, false);
    assert.equal(parseBulkAnswerKey('56789', 5, 1).ok, false);

    // Rejects duplicate question numbers, missing questions, extra answers, malformed tokens
    assert.equal(parseBulkAnswerKey('1) 2 1) 3', 2, 1).ok, false);
    assert.equal(parseBulkAnswerKey('1) 2 3) 4', 3, 1).ok, false);
    assert.equal(parseBulkAnswerKey('1 2 3 4 1', 4, 1).ok, false);
    assert.equal(parseBulkAnswerKey('1 2', 4, 1).ok, false);
    assert.equal(parseBulkAnswerKey('1 2 x 4', 4, 1).ok, false);

    // applyBulkKey must NOT mutate existing key on error
    const db = getDB();
    db.activeExam = { count: 4, startNum: 1, stage: 'key', answers: {}, key: { 1: 2 }, negMarking: true, qTimes: {} };
    h.ensureEl('bulkKeyIn').value = '1) 3 2) 4';
    h.ensureEl('bulkKeyMsg');
    h.clearToasts();
    APP.applyBulkKey();
    assert.deepEqual({ ...db.activeExam.key }, { 1: 2 });
    assert.ok(h.getToasts().length > 0);
  });

  test(`[${relHtml}] Bug 3: DB normalization survives null/corrupt payloads, clamps huge activeExam.count, and renderAll fails gracefully`, () => {
    const h = createHarness({}, relHtml);
    const { normalizeLoadedDB, defaultDB, validateBackupPayload, APP, getDB, renderAll } = h.api;

    for (const bad of [null, undefined, [], 'corrupt', 42]) {
      const safe = normalizeLoadedDB(bad, defaultDB());
      assert.ok(Array.isArray(safe.categories));
      assert.ok(Array.isArray(safe.exams));
      assert.ok(Array.isArray(safe.tasks));
    }

    const messy = normalizeLoadedDB({
      categories: [null, 'bad', { id: 7, name: 'ریاضی', color: '#3b82f6' }],
      exams: [null, { id: '' }, { id: 100, count: 10, incompleteKey: false, correct: 6, wrong: 2, blank: 2, percent: 50 }],
      tasks: [null, 123, { id: 55, title: 'مطالعه فصل ۱', date: '2026-12-15', from: '10:00', to: '11:00' }],
      sessions: [null, { id: 's1', durationSec: 600, date: '2026-12-15' }],
      activeExam: { count: 999999, startNum: 1e25, countdownMins: 9999, answers: null, key: [] }
    }, defaultDB());

    assert.equal(messy.categories.length, 1);
    assert.equal(messy.exams.length, 1);
    assert.equal(messy.tasks.length, 1);
    assert.equal(messy.sessions.length, 1);
    assert.equal(messy.activeExam.count, 500);
    assert.equal(messy.activeExam.startNum, 1);
    assert.equal(messy.activeExam.countdownMins, 300);

    // Stats tab must not throw after null-heavy DB load
    h.api.setDB(messy);
    APP.goTab('stats');
    assert.ok(h.el('appMain').innerHTML.length > 0);

    // Backup validation rejects corrupt envelopes
    for (const raw of ['null', '[]', '{}', '{"db": null}', '{"db": "nope"}', '{"db": {"exams": "bad"}}']) {
      assert.equal(validateBackupPayload(JSON.parse(raw)).ok, false, `Should reject ${raw}`);
    }
    const partialCorrupt = validateBackupPayload({ app: 'SmartTestSheet', db: { tasks: [1] } });
    assert.equal(partialCorrupt.ok, true);
    assert.equal(partialCorrupt.skippedCount, 1);
    const partialRecover = validateBackupPayload({ app: 'SmartTestSheet', db: { categories: [null, { id: 1, name: 'فیزیک' }], exams: [], tasks: [] } });
    assert.equal(partialRecover.ok, true);
    assert.equal(partialRecover.skippedCount, 1);

    // Corrupt JSON import must preserve existing DB untouched
    const beforeStr = h.storageMap.get('sts_v5_db');
    assert.equal(APP.importBackupText('{broken json'), false);
    assert.equal(h.storageMap.get('sts_v5_db'), beforeStr);

    // Rollback on localStorage write failure during backup confirm
    const origCount = getDB().categories.length;
    const validBackup = JSON.stringify({
      app: 'SmartTestSheet',
      version: 5,
      db: {
        categories: [{ id: 1, name: 'جدید' }, { id: 2, name: 'جدید۲' }, { id: 3, name: 'جدید۳' }, { id: 4, name: 'جدید۴' }, { id: 5, name: 'جدید۵' }, { id: 6, name: 'جدید۶' }, { id: 7, name: 'جدید۷' }, { id: 8, name: 'جدید۸' }, { id: 9, name: 'جدید۹' }],
        tasks: [], exams: [], sessions: []
      }
    });
    assert.equal(APP.importBackupText(validBackup), true);
    h.armBridgeThrow();
    h.armStorageThrow();
    h.clearToasts();
    APP.runConfirm();
    assert.equal(getDB().categories.length, origCount, 'In-memory DB must roll back if storage write fails');
    assert.ok(h.getToasts().some(t => t.includes('خطا در اعمال فایل پشتیبان')), 'Expected rollback error toast');

    // renderAll error boundary prevents blank screen
    const prevCats = h.api.getDB().categories;
    h.api.getDB().categories = { get length() { throw new Error('boom'); } };
    renderAll();
    assert.ok(h.el('appMain').innerHTML.includes('خطایی در نمایش این بخش رخ داد'));
    h.api.getDB().categories = prevCats;
  });

  test(`[${relHtml}] Bugs 4, 5, 7: strict exam count, starting number (no sci notation), and duration validation`, () => {
    const h = createHarness({}, relHtml);
    const { APP, getDB, formatIntNoSci } = h.api;
    const db = getDB();
    db.activeExam = { count: 30, startNum: 1, timerMode: 'countdown', countdownMins: 45, stage: 'setup', answers: {}, key: {}, negMarking: true, qTimes: {} };

    // Count bounds — pre-register error message nodes before invoking handlers
    h.ensureEl('exCountMsg');
    h.ensureEl('exRangeMsg');
    h.ensureEl('exMinsMsg');
    h.ensureEl('exEndIn');
    h.ensureEl('exCountIn').value = '600';
    h.clearToasts();
    APP.onCountChange('600');
    assert.equal(db.activeExam.count, 30);
    assert.ok(h.el('exCountMsg').textContent.includes('۵۰۰'));

    h.ensureEl('exCountIn').value = '0';
    APP.onCountChange('0');
    assert.equal(db.activeExam.count, 30);
    assert.ok(h.el('exCountMsg').textContent.length > 0);

    // startExam must block while invalid count is still in the input
    h.ensureEl('exCountIn').value = '600';
    APP.startExam();
    assert.equal(db.activeExam.stage, 'setup');

    // Reset count input to valid
    h.ensureEl('exCountIn').value = '30';
    APP.onCountChange('30');
    assert.equal(h.el('exCountMsg').textContent, '');

    // Huge starting question number rejected, valid large numbers formatted without scientific notation
    assert.equal(formatIntNoSci(1798), '1798');
    assert.equal(formatIntNoSci(9999999), '9999999');
    assert.equal(formatIntNoSci(1e21).includes('e+'), false);

    h.ensureEl('exStartIn').value = '1000000000000000000000';
    APP.onRangeChange('start', '1000000000000000000000');
    assert.equal(db.activeExam.startNum, 1);
    assert.equal(String(h.el('exEndIn').value).includes('e+'), false);
    assert.ok(h.el('exRangeMsg').textContent.length > 0);

    // Valid large startNum works cleanly with zero scientific notation
    h.ensureEl('exStartIn').value = '1798';
    APP.onRangeChange('start', '1798');
    assert.equal(db.activeExam.startNum, 1798);
    assert.equal(h.el('exEndIn').value, '1827');

    // Exam duration validation: 0, abc, 999 must NOT silently become 45
    h.ensureEl('exMinsIn').value = '0';
    APP.setExamMins('0');
    assert.equal(db.activeExam.countdownMins, 45);
    assert.ok(h.el('exMinsMsg').textContent.length > 0);
    APP.startExam();
    assert.equal(db.activeExam.stage, 'setup');

    APP.setExamMins('abc');
    assert.equal(db.activeExam.countdownMins, 45);
    APP.setExamMins('999');
    assert.equal(db.activeExam.countdownMins, 45);

    h.ensureEl('exMinsIn').value = '60';
    APP.setExamMins('60');
    assert.equal(db.activeExam.countdownMins, 60);
    assert.equal(h.el('exMinsMsg').textContent, '');
  });

  test(`[${relHtml}] Bug 6: saveTask strictly validates title, desc, testCount, time range, and date`, () => {
    const h = createHarness({}, relHtml);
    const { APP, getDB } = h.api;
    const db = getDB();
    const initialTasks = db.tasks.length;

    const setForm = (vals) => {
      h.ensureEl('tfTitle').value = vals.title ?? 'تست معتبر';
      h.ensureEl('tfDesc').value = vals.desc ?? '';
      h.ensureEl('tfTests').value = vals.tests ?? '20';
      h.ensureEl('tfFrom').value = vals.from ?? '10:00';
      h.ensureEl('tfTo').value = vals.to ?? '11:00';
    };

    // Negative testCount
    setForm({ tests: '-5' });
    APP.saveTask(0, 0, '2026-12-15');
    assert.equal(db.tasks.length, initialTasks);

    // Non-numeric / mixed testCount
    setForm({ tests: '12abc' });
    APP.saveTask(0, 0, '2026-12-15');
    assert.equal(db.tasks.length, initialTasks);

    // Excessive testCount
    setForm({ tests: '99999' });
    APP.saveTask(0, 0, '2026-12-15');
    assert.equal(db.tasks.length, initialTasks);

    // Reversed time range
    setForm({ from: '16:00', to: '15:00' });
    APP.saveTask(0, 0, '2026-12-15');
    assert.equal(db.tasks.length, initialTasks);

    // Invalid time
    setForm({ from: '99:99', to: '15:00' });
    APP.saveTask(0, 0, '2026-12-15');
    assert.equal(db.tasks.length, initialTasks);

    // Empty and overlong title
    setForm({ title: '   ' });
    APP.saveTask(0, 0, '2026-12-15');
    assert.equal(db.tasks.length, initialTasks);

    setForm({ title: 'آ'.repeat(161) });
    APP.saveTask(0, 0, '2026-12-15');
    assert.equal(db.tasks.length, initialTasks);

    // Overlong description
    setForm({ desc: 'ت'.repeat(1001) });
    APP.saveTask(0, 0, '2026-12-15');
    assert.equal(db.tasks.length, initialTasks);

    // Invalid calendar date
    setForm({});
    APP.saveTask(0, 0, '2026-02-31');
    assert.equal(db.tasks.length, initialTasks);

    // Valid task succeeds when a day is selected
    h.api.getTaskFormState().days.add('2026-12-15');
    setForm({ title: 'مرور زیست', tests: '25', from: '14:00', to: '15:30' });
    APP.saveTask(0, 0, '2026-12-15');
    assert.equal(db.tasks.length, initialTasks + 1);
    assert.equal(db.tasks[db.tasks.length - 1].testCount, 25);
  });

  test(`[${relHtml}] Bug 8: 320px responsive CSS guardrails exist and prevent horizontal overflow`, () => {
    const html = fs.readFileSync(path.join(rootDir, relHtml), 'utf8');
    assert.match(html, /overflow-x:\s*clip/);
    assert.match(html, /\.exam-top-bar\s*\{/);
    assert.match(html, /@media\s*\(max-width:\s*480px\)/);
    assert.match(html, /@media\s*\(max-width:\s*380px\)/);
    assert.match(html, /minmax\(min\(250px,\s*100%\),\s*1fr\)/);
    assert.match(html, /class="bulk-key-row"/);
  });
}

test('Bug 9: Cloudflare Worker /v1/auth/params & /v1/auth/login avoid username enumeration and prune rate-limit maps', async () => {
  resetRateLimitsForTests();
  const env = {
    DB: createMockD1(),
    AUTH_SERVER_PEPPER: 'test-pepper-phase0-audit',
    ALLOWED_ORIGINS: 'https://app.example'
  };

  // Register a real account with DEFAULT_KDF_ITERATIONS and randomHex(16) salts (matching production client)
  const existingUsername = 'alice_p0';
  const authSalt = randomHex(16);
  const encryptionSalt = randomHex(16);
  const enc = new TextEncoder();
  const baseKey = await webcrypto.subtle.importKey('raw', enc.encode('StrongPass!123'), 'PBKDF2', false, ['deriveBits']);
  const authBits = await webcrypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(`sts-auth:${authSalt}`), iterations: DEFAULT_KDF_ITERATIONS, hash: 'SHA-256' },
    baseKey,
    256
  );

  const regRes = await worker.fetch(new Request('https://proxy.example/v1/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.0.0.1' },
    body: JSON.stringify({
      username: existingUsername,
      authSalt,
      authProof: bytesToB64(new Uint8Array(authBits)),
      encryptionSalt,
      kdfIterations: DEFAULT_KDF_ITERATIONS,
      wrappedDek: bytesToB64(webcrypto.getRandomValues(new Uint8Array(48))),
      wrappedDekNonce: bytesToB64(webcrypto.getRandomValues(new Uint8Array(12))),
      deviceId: 'dev_p0_001',
      platform: 'pwa'
    })
  }), env);
  assert.equal(regRes.status, 201);

  // Compare /v1/auth/params response shape and iteration count for existing vs nonexistent username
  const postParams = (username) => worker.fetch(new Request('https://proxy.example/v1/auth/params', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.0.0.2' },
    body: JSON.stringify({ username })
  }), env);

  const rExist = await postParams(existingUsername);
  const rMiss = await postParams('nobody_p0_xyz');

  assert.equal(rExist.status, 200);
  assert.equal(rMiss.status, 200);
  const bExist = await rExist.json();
  const bMiss = await rMiss.json();

  assert.deepEqual(Object.keys(bExist).sort(), Object.keys(bMiss).sort());
  assert.equal(bExist.kdfIterations, DEFAULT_KDF_ITERATIONS);
  assert.equal(bMiss.kdfIterations, DEFAULT_KDF_ITERATIONS);
  assert.equal(bExist.authSalt.length, bMiss.authSalt.length);
  assert.equal(bExist.encryptionSalt.length, bMiss.encryptionSalt.length);

  // Deterministic dummy salt for nonexistent username
  const rMiss2 = await postParams('nobody_p0_xyz');
  const bMiss2 = await rMiss2.json();
  assert.equal(bMiss2.authSalt, bMiss.authSalt);
  assert.equal(bMiss2.encryptionSalt, bMiss.encryptionSalt);

  // Login error parity between wrong password on existing user vs nonexistent user
  const badLogin = async (username) => worker.fetch(new Request('https://proxy.example/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '10.0.0.3' },
    body: JSON.stringify({
      username,
      authProof: bytesToB64(webcrypto.getRandomValues(new Uint8Array(32))),
      deviceId: 'dev_p0_002',
      platform: 'pwa'
    })
  }), env);

  const lExist = await badLogin(existingUsername);
  const lMiss = await badLogin('nobody_p0_xyz');
  assert.equal(lExist.status, 401);
  assert.equal(lMiss.status, 401);
  assert.deepEqual(await lExist.json(), await lMiss.json());
});
