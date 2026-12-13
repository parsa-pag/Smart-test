import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import worker, {
  rankLeaderboardUsers,
  resolveUserDailyStudySec,
  sanitizeProfilePayload,
  resetRateLimitsForTests
} from '../backend/cloudflare-worker/worker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function localKey(ts = Date.now()) {
  const dt = new Date(ts);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function createMockD1() {
  const sqlite = new DatabaseSync(':memory:');
  return {
    sqlite,
    prepare(sql) {
      let args = [];
      const stmt = sqlite.prepare(sql);
      return {
        bind(...a) { args = a; return this; },
        async first() { const r = stmt.get(...args); return r ? { ...r } : null; },
        async all() { return { success: true, results: stmt.all(...args).map(r => ({ ...r })) }; },
        async run() {
          const info = stmt.run(...args);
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

function createAppHarness(initialStorage = {}, fetchOverride = null) {
  const html = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1])
    .filter(s => s.trim().length > 0);
  let appScript = scripts[scripts.length - 1];
  const lastIifeIdx = appScript.lastIndexOf('})();');
  appScript =
    appScript.slice(0, lastIifeIdx) +
    `\nwindow.__STS_TEST_API = {
      COMMUNITY, UI, DB, THEME_REGISTRY, DEFAULT_THEME_ID,
      splitIntervalByLocalDay, allStudyEvents, liveFocusSec, dayStudySec,
      startFocusSession, stopFocusSession, applyTheme, saveDB,
      renderUsersTab, renderUsersListInner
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
  ['styleInject', 'appMain', 'appNav', 'brandLogo', 'brandTitle', 'modalBg', 'modalBody', 'drawerBg', 'drawer', 'toastHost', 'themePreviewHost', 'themeFullscreenHost', 'topLivePill', 'topLiveDot', 'topLiveText', 'moreBadge']
    .forEach(id => els.set(id, makeEl(id)));
  const metaTheme = makeEl('meta-theme-color');
  metaTheme.setAttribute('content', '#090f24');

  const sandbox = {
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    Math, Date, JSON, Number, String, Boolean, Array, Object, Set, Map, RegExp, Intl, Error, Promise,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
    crypto: webcrypto,
    navigator: {},
    location: { protocol: 'https:', hostname: 'smart-test-sheet.pages.dev' },
    fetch: fetchOverride || (() => Promise.resolve({ ok: false, status: 503, text: async () => '' })),
    scrollY: 0, innerWidth: 390, innerHeight: 844, scrollTo: () => {},
    addEventListener: () => {},
    requestAnimationFrame: cb => { if (cb) cb(); },
    localStorage: {
      getItem: k => storageMap.has(k) ? storageMap.get(k) : null,
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: k => storageMap.delete(k)
    },
    AndroidBridge: {
      dbGet: k => storageMap.has(k) ? storageMap.get(k) : null,
      dbPut: (k, v) => storageMap.set(k, String(v)),
      dbRemove: k => storageMap.delete(k),
      setSystemBars: () => {},
      widget: () => {},
      timer: () => {},
      clearTimer: () => {}
    },
    document: {
      title: 'PAG Smart Sheet',
      hidden: false,
      activeElement: null,
      documentElement: { style: { setProperty() {} } },
      body: {
        get className() { return bodyClass; },
        set className(v) { bodyClass = String(v || ''); },
        classList: makeClassList(() => bodyClass, v => { bodyClass = v; }),
        appendChild() {}
      },
      head: { appendChild() {} },
      createElement: tag => makeEl('dyn-' + tag),
      querySelector(sel) {
        if (sel === 'meta[name="theme-color"]') return metaTheme;
        if (sel && sel.startsWith('#')) return els.get(sel.slice(1)) || null;
        return null;
      },
      querySelectorAll: () => [],
      addEventListener: () => {}
    }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(appScript, sandbox, { filename: 'index.html' });

  return {
    api: sandbox.__STS_TEST_API,
    APP: sandbox.APP,
    appMain: els.get('appMain'),
    storageMap,
    get bodyClass() { return bodyClass; },
    get metaThemeColor() { return metaTheme.getAttribute('content'); }
  };
}

test('Worker daily ranking sorts by today study time descending (never lifetime total), handles ties (1,1,3), zero-study unranked, stale dates, and privacy', () => {
  const today = '2026-12-13';
  const yesterday = '2026-12-12';
  const users = [
    // B has huge lifetime total (1000h) but studied 3h today
    {
      userId: 'u_b_hist', displayName: 'کاربر B', updatedAt: 200,
      stats: { totalStudySec: 3600000, weekStudySec: 10800, todayStudySec: 10800 },
      schedule: { todayDate: today },
      studyStyle: { daily7: [{ d: today, sec: 10800 }, { d: yesterday, sec: 18000 }] }
    },
    // A studied 5h today (less lifetime total) -> MUST rank #1!
    {
      userId: 'u_a_today', displayName: 'کاربر A', updatedAt: 100,
      stats: { totalStudySec: 18000, weekStudySec: 18000, todayStudySec: 18000 },
      schedule: { todayDate: today },
      studyStyle: { daily7: [{ d: today, sec: 18000 }, { d: yesterday, sec: 3600 }] }
    },
    // C tied with B at 3h today -> shares rank #2!
    {
      userId: 'u_c_tie', displayName: 'کاربر C', updatedAt: 300,
      stats: { totalStudySec: 3600, weekStudySec: 10800, todayStudySec: 10800 },
      schedule: { todayDate: today },
      studyStyle: { daily7: [{ d: today, sec: 10800 }] }
    },
    // D studied 1h today -> standard competition rank #4 (1, 2, 2, 4)!
    {
      userId: 'u_d_low', displayName: 'کاربر D', updatedAt: 150,
      stats: { totalStudySec: 50000, weekStudySec: 3600, todayStudySec: 3600 },
      schedule: { todayDate: today }
    },
    // E only has yesterday's 8h (stale!) -> counts as 0 today, unranked!
    {
      userId: 'u_e_stale', displayName: 'کاربر E قدیمی', updatedAt: 50,
      stats: { totalStudySec: 28800, weekStudySec: 28800, todayStudySec: 28800 },
      schedule: { todayDate: yesterday }
    },
    // F is private -> redacted, no stats, rank null, sorted after public users
    {
      userId: 'u_f_priv', displayName: 'کاربر F خصوصی', isPrivate: true, updatedAt: 999,
      stats: { totalStudySec: 999999, todayStudySec: 86400 }
    }
  ];

  const ranked = rankLeaderboardUsers(users, { targetDateKey: today, sortMode: 'today' });
  assert.deepEqual(
    ranked.map(u => [u.userId, u.dailyStudySec, u.rank]),
    [
      ['u_a_today', 18000, 1],
      ['u_c_tie', 10800, 2],   // same daily sec as B, newer updatedAt tie-breaker for display order
      ['u_b_hist', 10800, 2],  // shares rank 2 despite 1000h lifetime total
      ['u_d_low', 3600, 4],    // standard competition rank skips 3 -> 4
      ['u_e_stale', 0, null],  // stale yesterday study never bleeds into today
      ['u_f_priv', null, null] // private redacted
    ]
  );
  assert.equal(ranked.find(u => u.userId === 'u_f_priv').stats, undefined);

  // Yesterday historical view uses REAL daily7 entries only (no fabrication from totalStudySec!)
  const yRanked = rankLeaderboardUsers(users, { targetDateKey: yesterday, sortMode: 'today', isHistorical: true });
  const yMap = new Map(yRanked.map(u => [u.userId, u.dailyStudySec]));
  assert.equal(yMap.get('u_e_stale'), 28800);
  assert.equal(yMap.get('u_b_hist'), 18000);
  assert.equal(yMap.get('u_a_today'), 3600);
  assert.equal(yMap.get('u_d_low'), null); // no real record for yesterday -> null, NOT estimated!
  assert.equal(resolveUserDailyStudySec({ isPrivate: true, stats: { todayStudySec: 5000 } }, today), null);
});

test('Worker sanitizeProfilePayload rejects negative/invalid durations, deduplicates daily7, and reconciles todayStudySec', () => {
  const res = sanitizeProfilePayload('u_val_1', {
    displayName: 'تست اعتبار',
    tzOffsetMin: 210,
    schedule: { todayDate: '2026-12-13' },
    stats: { todayStudySec: 99999, weekStudySec: 12000, totalStudySec: 20000 },
    studyStyle: {
      daily7: [
        { d: '2026-12-13', name: 'یکشنبه', sec: 7200 },
        { d: '2026-12-13', name: 'یکشنبه تکراری', sec: 9999 },
        { d: '2026-12-12', name: 'شنبه', sec: -500 }
      ]
    }
  }, 'hash_1', Date.now());
  assert.equal(res.error, undefined);
  assert.equal(res.data.studyStyle.daily7.length, 2);
  assert.equal(res.data.stats.todayStudySec, 7200);
  assert.equal(res.data.studyStyle.daily7.find(x => x.d === '2026-12-12').sec, 0);
});

test('Worker D1 daily_study_snapshots persists daily history and immediately redacts on privacy toggle', async () => {
  resetRateLimitsForTests();
  const d1 = createMockD1();
  const store = new Map();
  const mockFetch = async (url, init = {}) => {
    const s = String(url);
    if (s.includes('_index.json') && s.includes('raw.githubusercontent.com')) {
      const users = [...store.values()].map(v => JSON.parse(Buffer.from(v.content, 'base64').toString('utf8')));
      return new Response(JSON.stringify({ users }), { status: 200 });
    }
    const m = s.match(/\/contents\/community_users\/(u_[A-Za-z0-9_-]+)\.json/);
    if (m) {
      if ((init.method || 'GET') === 'GET') {
        const item = store.get(m[1]);
        return item ? new Response(JSON.stringify({ sha: item.sha, content: item.content }), { status: 200 }) : new Response('Not Found', { status: 404 });
      }
      const body = JSON.parse(init.body);
      store.set(m[1], { sha: 's1', content: body.content });
      return new Response(JSON.stringify({ content: { sha: 's1' } }), { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  };
  const env = { DB: d1, AUTH_SERVER_PEPPER: 'pep_daily', GITHUB_SYNC_TOKEN: 'gh_tok', __FETCH__: mockFetch };

  // Register user and publish today's study time
  const authSalt = Buffer.from(webcrypto.getRandomValues(new Uint8Array(16))).toString('base64');
  const encSalt = Buffer.from(webcrypto.getRandomValues(new Uint8Array(16))).toString('base64');
  const baseKey = await webcrypto.subtle.importKey('raw', new TextEncoder().encode('DailyPass!2026'), 'PBKDF2', false, ['deriveBits']);
  const authBits = await webcrypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(`sts-auth:${authSalt}`), iterations: 60000, hash: 'SHA-256' }, baseKey, 256);
  const regRes = await worker.fetch(new Request('https://proxy.example/v1/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '9.9.9.1' },
    body: JSON.stringify({
      username: 'daily_user_1', authSalt, authProof: Buffer.from(new Uint8Array(authBits)).toString('base64'),
      encryptionSalt: encSalt, kdfIterations: 60000,
      wrappedDek: Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64'),
      wrappedDekNonce: Buffer.from(webcrypto.getRandomValues(new Uint8Array(12))).toString('base64'),
      deviceId: 'dev_d1', platform: 'android'
    })
  }), env);
  assert.ok(regRes.status === 200 || regRes.status === 201, `Expected register 200/201, got ${regRes.status}`);
  const reg = await regRes.json();
  const pubId = reg.account?.publicUserId || 'u_daily_user_1';

  const putRes = await worker.fetch(new Request(`https://proxy.example/v1/users/${pubId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.sessionToken}`, 'CF-Connecting-IP': '9.9.9.1' },
    body: JSON.stringify({
      displayName: 'علی روزانه',
      tzOffsetMin: 210,
      schedule: { todayDate: '2026-12-13' },
      stats: { totalStudySec: 36000, weekStudySec: 18000, todayStudySec: 14400 },
      studyStyle: { daily7: [{ d: '2026-12-13', name: 'یکشنبه', sec: 14400 }, { d: '2026-12-12', name: 'شنبه', sec: 7200 }] }
    })
  }), env);
  assert.equal(putRes.status, 200);

  // Confirm historical date 2026-12-12 is returned with real value (7200s) and listed in availableDates
  const histLb = await (await worker.fetch(new Request('https://proxy.example/v1/leaderboard?date=2026-12-12&tzOffset=210'), env)).json();
  assert.equal(histLb.historyAvailable, true);
  assert.ok(histLb.availableDates.includes('2026-12-12'));
  assert.equal(histLb.users[0].dailyStudySec, 7200);

  // Toggle privacy ON -> daily_study_snapshots MUST be immediately redacted to 0 / is_private=1
  const privRes = await worker.fetch(new Request('https://proxy.example/v1/auth/privacy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.sessionToken}` },
    body: JSON.stringify({ isPrivate: true })
  }), env);
  assert.equal(privRes.status, 200);
  const snapRow = await d1.prepare('SELECT study_sec, is_private FROM daily_study_snapshots WHERE public_user_id = ? AND day_key = ?').bind(pubId, '2026-12-13').first();
  assert.equal(snapRow.is_private, 1);
  assert.equal(snapRow.study_sec, 0);

  const histAfterPriv = await (await worker.fetch(new Request('https://proxy.example/v1/leaderboard?date=2026-12-12&tzOffset=210'), env)).json();
  assert.equal(histAfterPriv.users[0].isPrivate, true);
  assert.equal(histAfterPriv.users[0].dailyStudySec, null);
  assert.equal(histAfterPriv.users[0].stats, undefined);
});

test('midnight-crossing study sessions split accurately across dates, prevent double counting, and deduplicate session IDs', () => {
  const day1 = new Date(2026, 11, 12, 23, 30, 0, 0); // Dec 12 23:30 local
  const day1Key = localKey(day1.getTime());
  const day2Key = localKey(new Date(2026, 11, 13, 0, 0, 0, 0).getTime());

  const h = createAppHarness({
    sts_v5_db: JSON.stringify({
      version: 5,
      categories: [{ id: 1, name: 'ریاضی', color: '#38bdf8' }],
      tasks: [
        // Scheduled time task (1h) WITH a recorded stopwatch session linked to same task.id -> MUST NOT double count!
        { id: 77, kind: 'day', date: day2Key, doneDay: day2Key, done: true, mode: 'time', from: '10:00', to: '11:00', catId: 1, excludeFromStats: false, excludeFromStudyTime: false },
        // Excluded task -> must not count
        { id: 88, kind: 'day', date: day2Key, doneDay: day2Key, done: true, mode: 'live', catId: 1, excludeFromStats: true, excludeFromStudyTime: false }
      ],
      sessions: [
        // 90-minute session crossing midnight: 30m on day1, 60m on day2
        { id: 's_cross', startTs: day1.getTime(), durationSec: 5400, catId: 1, taskId: 0, mode: 'free' },
        // Duplicate session ID -> ignored!
        { id: 's_cross', startTs: day1.getTime(), durationSec: 5400, catId: 1, taskId: 0, mode: 'free' },
        // Linked session for task 77 (45m) -> overrides scheduled 60m, no double counting!
        { id: 's_linked', startTs: new Date(2026, 11, 13, 10, 0, 0, 0).getTime(), durationSec: 2700, catId: 1, taskId: 77, mode: 'free' },
        // Excluded task session -> ignored!
        { id: 's_excl', startTs: new Date(2026, 11, 13, 12, 0, 0, 0).getTime(), durationSec: 3600, catId: 1, taskId: 88, mode: 'free' },
        // Negative/invalid session -> ignored!
        { id: 's_bad', startTs: new Date(2026, 11, 13, 14, 0, 0, 0).getTime(), durationSec: -1200, catId: 1, taskId: 0, mode: 'free' }
      ],
      exams: []
    })
  });

  const parts = h.api.splitIntervalByLocalDay(day1.getTime(), 5400);
  assert.equal(parts.length, 2);
  assert.equal(parts[0].d, day1Key);
  assert.equal(Math.round(parts[0].sec), 1800);
  assert.equal(parts[1].d, day2Key);
  assert.equal(Math.round(parts[1].sec), 3600);

  assert.equal(Math.round(h.api.dayStudySec(day1Key)), 1800);
  assert.equal(Math.round(h.api.dayStudySec(day2Key)), 3600 + 2700);
});

test('Users tab defaults to daily ranking, renders gap-to-leader & live timer state, keeps offline cache, and preserves original midnight + new midnight-blue theme', () => {
  const todayK = localKey();
  const h1 = createAppHarness({
    sts_v5_db: JSON.stringify({
      version: 5,
      profile: { registered: true, userId: 'u_test_me', displayName: 'منِ تستی', isPrivate: false },
      settings: { theme: 'midnight', dailyGoalHours: 4 },
      sessions: [{ id: 'sm1', startTs: Date.now() - 3600_000, durationSec: 3600, catId: 0, taskId: 0, mode: 'free' }],
      tasks: [],
      exams: [],
      communityCache: {
        updatedAt: Date.now() - 60_000,
        users: [
          {
            userId: 'u_top', displayName: 'رتبه اول', updatedAt: Date.now(),
            stats: { totalStudySec: 7200, weekStudySec: 7200, todayStudySec: 7200 },
            schedule: { todayDate: todayK },
            studyStyle: { daily7: [{ d: todayK, sec: 7200 }] }
          },
          {
            userId: 'u_vet', displayName: 'قدیمی کم‌مطالعه امروز', updatedAt: Date.now(),
            stats: { totalStudySec: 360000, weekStudySec: 1800, todayStudySec: 1800 },
            schedule: { todayDate: todayK },
            studyStyle: { daily7: [{ d: todayK, sec: 1800 }] }
          }
        ]
      }
    })
  });

  // Default sort is strictly 'today'
  assert.equal(h1.api.UI.usersSort, 'today');
  h1.APP.goTab('users');
  const html = h1.appMain.innerHTML;
  assert.match(html, /رتبه‌بندی روزانه کاربران/);
  assert.match(html, /فاصله تا نفر بالاتر/);
  assert.match(html, /data-live-my-today="1"/);
  const merged = h1.api.COMMUNITY.getMergedUsers();
  assert.deepEqual(merged.map(u => [u.userId, u.rank]), [['u_top', 1], ['u_test_me', 2], ['u_vet', 3]]);

  // Original default theme 'midnight' preserved untouched!
  assert.equal(h1.api.DEFAULT_THEME_ID, 'midnight');
  assert.equal(h1.api.DB.settings.theme, 'midnight');
  assert.equal(h1.metaThemeColor, '#090f24');

  // Switch to independent 'midnight-blue', save, and reload -> persists without mutating 'midnight'
  h1.APP.selectTheme('midnight-blue');
  assert.equal(h1.api.DB.settings.theme, 'midnight-blue');
  assert.equal(h1.metaThemeColor, '#040a1a');
  assert.match(h1.bodyClass, /\btheme-midnight-blue\b/);

  const savedSnap = Object.fromEntries(h1.storageMap.entries());
  const h2 = createAppHarness(savedSnap);
  assert.equal(h2.api.DB.settings.theme, 'midnight-blue');
  assert.equal(h2.api.THEME_REGISTRY.midnight.solid, '#090f24');
  assert.equal(h2.api.THEME_REGISTRY['midnight-blue'].solid, '#040a1a');
});
