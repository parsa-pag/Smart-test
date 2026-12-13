/**
 * Smart Test Sheet — Unified Cloud Accounts, E2EE Sync & GitHub Community Proxy (Cloudflare Worker)
 *
 * Security & Architecture:
 *  - Keeps GITHUB_SYNC_TOKEN and AUTH_SERVER_PEPPER / ADMIN_BOOTSTRAP_SECRET strictly server-side
 *  - Zero-knowledge PBKDF2 auth verifier + client-side AES-256-GCM E2EE encrypted sync documents (D1)
 *  - Server-enforced primary admin role ("parsa_pag")
 *  - Authenticated personal publishing to GitHub leaderboard (community_users/{userId}.json)
 *  - Strict origin allowlist CORS for Android WebView (appassets.androidplatform.net) & HTTPS iOS PWA
 */

import { ensureD1Schema } from './d1_schema.js';
import {
  apiJson,
  authenticateSession,
  buildCorsHeaders,
  cleanText,
  handleAccountRequest,
  resetAccountRateLimitsForTests,
  resolveAllowedOrigin
} from './accounts_api.js';

const SAFE_USER_ID = /^u_[A-Za-z0-9_-]{3,48}$/;
const SAFE_COLOR = /^#[0-9a-fA-F]{3,8}$/;
const SAFE_DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_TZ_OFFSET_MIN = 210; // Asia/Tehran (+03:30)
const MAX_BODY_BYTES = 96 * 1024;
const RATE_WINDOW_MS = 60 * 1000;
const MAX_WRITES_PER_IP_WINDOW = 15;
const MAX_WRITES_PER_USER_WINDOW = 8;

const ipBuckets = new Map();
const userBuckets = new Map();

function checkRateLimit(map, key, limit, now) {
  const rec = map.get(key);
  if (!rec || now - rec.start >= RATE_WINDOW_MS) {
    map.set(key, { start: now, count: 1 });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (rec.count >= limit) {
    const retryAfterSec = Math.max(1, Math.ceil((rec.start + RATE_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  rec.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

export function resetRateLimitsForTests() {
  ipBuckets.clear();
  userBuckets.clear();
  resetAccountRateLimitsForTests();
}

function clampNum(v, min, max, fallback = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function cleanColor(v, fallback = '#38bdf8') {
  const s = String(v ?? '').trim();
  return SAFE_COLOR.test(s) ? s : fallback;
}

async function sha256Hex(str) {
  const bytes = new TextEncoder().encode(str);
  const hashBuf = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hashBuf))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function decodeBase64Utf8(b64) {
  const bin = atob(String(b64 || '').replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function formatDateKeyWithOffset(ms, tzOffsetMin = DEFAULT_TZ_OFFSET_MIN) {
  const safeOffset = Math.round(clampNum(tzOffsetMin, -720, 840, DEFAULT_TZ_OFFSET_MIN));
  const shifted = new Date(Number(ms) + safeOffset * 60_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function resolveUserDailyStudySec(userObj, targetDateKey, snapshotEntry = null) {
  if (!userObj || typeof userObj !== 'object' || userObj.isPrivate) return null;
  if (snapshotEntry && typeof snapshotEntry.study_sec === 'number' && !snapshotEntry.is_private) {
    return Math.round(clampNum(snapshotEntry.study_sec, 0, 86400, 0));
  }
  const daily7 = userObj?.studyStyle?.daily7;
  if (Array.isArray(daily7) && SAFE_DAY_KEY.test(String(targetDateKey || ''))) {
    const match = daily7.find(x => x && x.d === targetDateKey);
    if (match) {
      return Math.round(clampNum(match.sec, 0, 86400, 0));
    }
  }
  const profileToday = userObj?.schedule?.todayDate;
  if (profileToday && profileToday === targetDateKey) {
    return Math.round(clampNum(userObj?.stats?.todayStudySec, 0, 86400, 0));
  }
  return null;
}

export function rankLeaderboardUsers(users, options = {}) {
  const targetDateKey = SAFE_DAY_KEY.test(String(options.targetDateKey || ''))
    ? String(options.targetDateKey)
    : formatDateKeyWithOffset(Date.now(), DEFAULT_TZ_OFFSET_MIN);
  const sortMode = ['today', 'week', 'total', 'exam'].includes(options.sortMode) ? options.sortMode : 'today';
  const snapshotMap = options.snapshotMap instanceof Map ? options.snapshotMap : null;
  const prevRankMap = options.prevRankMap instanceof Map ? options.prevRankMap : null;
  const isHistorical = Boolean(options.isHistorical);

  const mapped = (Array.isArray(users) ? users : []).map(u => {
    if (!u || typeof u !== 'object') return null;
    if (u.isPrivate) {
      return {
        ...redactPrivatePublicProfile(u, true),
        dailyDateKey: targetDateKey,
        dailyStudySec: null,
        rank: null,
        prevRank: null,
        rankDelta: null
      };
    }
    const snap = snapshotMap ? snapshotMap.get(u.userId) : null;
    const rawDaily = resolveUserDailyStudySec(u, targetDateKey, snap);
    const dailyStudySec = rawDaily !== null ? rawDaily : (isHistorical ? null : 0);
    const stats = u.stats && typeof u.stats === 'object' ? { ...u.stats } : {};
    if (!isHistorical && dailyStudySec !== null) {
      stats.todayStudySec = dailyStudySec;
    }
    const prevRank = prevRankMap && prevRankMap.has(u.userId) ? prevRankMap.get(u.userId) : null;
    return {
      ...u,
      stats,
      dailyDateKey: targetDateKey,
      dailyStudySec,
      rank: null,
      prevRank: typeof prevRank === 'number' && prevRank > 0 ? prevRank : null,
      rankDelta: null
    };
  }).filter(Boolean);

  const metricFor = u => {
    if (u.isPrivate) return -1;
    if (sortMode === 'week') return Math.round(clampNum(u?.stats?.weekStudySec, 0, 7 * 86400, 0));
    if (sortMode === 'total') return Math.round(clampNum(u?.stats?.totalStudySec, 0, 100_000_000, 0));
    if (sortMode === 'exam') {
      const avg = u?.stats?.avgExamPct;
      return avg !== null && avg !== undefined && Number.isFinite(Number(avg)) ? Number(avg) : -999;
    }
    return u.dailyStudySec === null ? -1 : u.dailyStudySec;
  };

  mapped.sort((a, b) => {
    const pa = a.isPrivate ? 1 : 0;
    const pb = b.isPrivate ? 1 : 0;
    if (pa !== pb) return pa - pb;
    const dm = metricFor(b) - metricFor(a);
    if (dm !== 0) return dm;
    // Stable, transparent tie-breaker (never uses lifetime totalStudySec to override daily rank!)
    const dUp = Number(b.updatedAt || 0) - Number(a.updatedAt || 0);
    if (dUp !== 0) return dUp;
    return String(a.userId || '').localeCompare(String(b.userId || ''));
  });

  // Standard competition ranking (1, 1, 3) only for users with positive metric in selected mode
  let seenPublic = 0;
  let lastMetric = null;
  let lastRank = 0;
  for (const u of mapped) {
    if (u.isPrivate) continue;
    const m = metricFor(u);
    const hasPositive = sortMode === 'exam' ? m > -999 : m > 0;
    if (!hasPositive) {
      u.rank = null;
      u.rankDelta = null;
      continue;
    }
    seenPublic += 1;
    if (lastMetric !== null && m === lastMetric) {
      u.rank = lastRank;
    } else {
      u.rank = seenPublic;
      lastRank = seenPublic;
      lastMetric = m;
    }
    u.rankDelta = (u.prevRank && u.prevRank > 0) ? (u.prevRank - u.rank) : null;
  }

  return mapped;
}

export function redactPrivatePublicProfile(userObj, forcedPrivate = false) {
  if (!userObj || typeof userObj !== 'object') return userObj;
  const isPrivate = Boolean(forcedPrivate || userObj.isPrivate);
  if (isPrivate) {
    return {
      schemaVersion: Number(userObj.schemaVersion || 2),
      userId: cleanText(userObj.userId, 48),
      isPrivate: true,
      displayName: cleanText(userObj.displayName, 48) || 'کاربر',
      avatar: cleanText(userObj.avatar, 6) || '🎓',
      registeredAt: Number(userObj.registeredAt || 0),
      updatedAt: Number(userObj.updatedAt || 0)
    };
  }
  const copy = { ...userObj, isPrivate: false };
  delete copy.ownerHash;
  delete copy.bio;
  return copy;
}

/**
 * Validates and minimizes a user profile payload so only public leaderboard &
 * daily/weekly study statistics are persisted (strips private bio/descriptions/extra keys).
 * When `raw.isPrivate` is true, strips all stats, schedules, subjects, and exams.
 */
export function sanitizeProfilePayload(userId, raw, ownerHash, now) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'ساختار JSON پروفایل نامعتبر است' };
  }
  const displayName = cleanText(raw.displayName, 48);
  if (displayName.length < 2) {
    return { error: 'نام نمایشی باید حداقل ۲ کاراکتر باشد' };
  }

  const isPrivate = Boolean(raw.isPrivate);
  if (isPrivate) {
    return {
      data: {
        schemaVersion: 2,
        userId,
        ownerHash,
        isPrivate: true,
        displayName,
        avatar: cleanText(raw.avatar, 6) || '🎓',
        registeredAt: Math.round(clampNum(raw.registeredAt, 0, now, now)),
        updatedAt: now
      }
    };
  }

  const s = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
  const st = raw.studyStyle && typeof raw.studyStyle === 'object' ? raw.studyStyle : {};
  const sch = raw.schedule && typeof raw.schedule === 'object' ? raw.schedule : {};

  const mapSubj = arr =>
    Array.isArray(arr)
      ? arr.slice(0, 12).map(x => ({
          name: cleanText(x?.name, 40) || 'درس',
          color: cleanColor(x?.color, '#38bdf8'),
          sec: Math.round(clampNum(x?.sec, 0, 50_000_000, 0)),
          examCount: Math.round(clampNum(x?.examCount, 0, 100_000, 0)),
          avgPct: x?.avgPct === null || x?.avgPct === undefined ? null : Math.round(clampNum(x.avgPct, -35, 100, 0))
        }))
      : [];

  const mapTask = arr =>
    Array.isArray(arr)
      ? arr
          .filter(t => t && typeof t === 'object' && !t.excludeFromStats)
          .slice(0, 15)
          .map(t => ({
            title: cleanText(t?.title, 70),
            catName: cleanText(t?.catName, 30),
            catColor: cleanColor(t?.catColor, '#94a3b8'),
            actType: cleanText(t?.actType, 16) || 'study',
            mode: t?.mode === 'live' ? 'live' : 'time',
            from: cleanText(t?.from, 10),
            to: cleanText(t?.to, 10),
            spent: t?.excludeFromStudyTime ? 0 : Math.round(clampNum(t?.spent, 0, 86400, 0)),
            excludeFromStudyTime: Boolean(t?.excludeFromStudyTime),
            testCount: Math.round(clampNum(t?.testCount, 0, 5000, 0)),
            done: Boolean(t?.done),
            date: cleanText(t?.date, 16)
          }))
      : [];

  const daily7Seen = new Set();
  const daily7 = Array.isArray(st.daily7)
    ? st.daily7.slice(0, 7).reduce((acc, d) => {
        const dk = cleanText(d?.d, 16);
        if (!SAFE_DAY_KEY.test(dk) || daily7Seen.has(dk)) return acc;
        daily7Seen.add(dk);
        acc.push({
          d: dk,
          name: cleanText(d?.name, 20),
          sec: Math.round(clampNum(d?.sec, 0, 86400, 0))
        });
        return acc;
      }, [])
    : [];

  const weekDays = Array.isArray(sch.weekDays)
    ? sch.weekDays.slice(0, 7).map(day => ({
        date: cleanText(day?.date, 16),
        dayName: cleanText(day?.dayName, 20),
        tasks: mapTask(day?.tasks).slice(0, 8)
      }))
    : [];

  const recentExams = Array.isArray(raw.recentExams)
    ? raw.recentExams.slice(0, 10).map(ex => ({
        title: cleanText(ex?.title, 60) || 'آزمون',
        catName: cleanText(ex?.catName, 30),
        catColor: cleanColor(ex?.catColor, '#38bdf8'),
        percent: Math.round(clampNum(ex?.percent, -35, 100, 0) * 10) / 10,
        correct: Math.round(clampNum(ex?.correct, 0, 1000, 0)),
        wrong: Math.round(clampNum(ex?.wrong, 0, 1000, 0)),
        blank: Math.round(clampNum(ex?.blank, 0, 1000, 0)),
        count: Math.round(clampNum(ex?.count, 0, 1000, 0)),
        ts: Math.round(clampNum(ex?.ts, 0, now + 86400000, now))
      }))
    : [];

  const tzOffsetMin = Math.round(clampNum(raw.tzOffsetMin, -720, 840, DEFAULT_TZ_OFFSET_MIN));
  const rawTodayDate = cleanText(sch.todayDate, 16);
  const effectiveTodayDate = SAFE_DAY_KEY.test(rawTodayDate) ? rawTodayDate : formatDateKeyWithOffset(now, tzOffsetMin);

  let todayStudySec = Math.round(clampNum(s.todayStudySec, 0, 86400, 0));
  const matchingDailyToday = daily7.find(x => x.d === effectiveTodayDate);
  if (matchingDailyToday) {
    // Reconcile against authoritative daily7 entry to avoid client-side drift or double counting
    todayStudySec = Math.min(todayStudySec, matchingDailyToday.sec);
  }
  const weekStudySec = Math.max(todayStudySec, Math.round(clampNum(s.weekStudySec, 0, 7 * 86400, 0)));
  const totalStudySec = Math.max(weekStudySec, Math.round(clampNum(s.totalStudySec, 0, 100_000_000, 0)));

  const peakHours = Array.isArray(st.peakHours)
    ? st.peakHours.slice(0, 4).map(h => Math.round(clampNum(h, 0, 23, 0)))
    : [];

  const actCounts = {};
  if (st.actCounts && typeof st.actCounts === 'object' && !Array.isArray(st.actCounts)) {
    Object.keys(st.actCounts).slice(0, 10).forEach(k => {
      const ck = cleanText(k, 20);
      if (ck) actCounts[ck] = Math.round(clampNum(st.actCounts[k], 0, 100_000, 0));
    });
  }

  return {
    data: {
      schemaVersion: 2,
      userId,
      ownerHash,
      isPrivate: false,
      displayName,
      goal: cleanText(raw.goal, 56),
      avatar: cleanText(raw.avatar, 6) || '🎓',
      registeredAt: Math.round(clampNum(raw.registeredAt, 0, now, now)),
      updatedAt: now,
      studyingNow: Boolean(raw.studyingNow),
      studyingTitle: raw.studyingNow ? cleanText(raw.studyingTitle, 48) : '',
      stats: {
        totalStudySec,
        weekStudySec,
        todayStudySec,
        dailyGoalHours: clampNum(s.dailyGoalHours, 0.5, 24, 4),
        streak: Math.round(clampNum(s.streak, 0, 3650, 0)),
        level: Math.round(clampNum(s.level, 1, 1000, 1)),
        xp: Math.round(clampNum(s.xp, 0, 100_000_000, 0)),
        examCount: Math.round(clampNum(s.examCount, 0, 100_000, 0)),
        avgExamPct: s.avgExamPct === null || s.avgExamPct === undefined ? null : Math.round(clampNum(s.avgExamPct, -35, 100, 0)),
        weekTaskPct: Math.round(clampNum(s.weekTaskPct, 0, 100, 0)),
        doneTasks: Math.round(clampNum(s.doneTasks, 0, 100_000, 0)),
        totalTasks: Math.round(clampNum(s.totalTasks, 0, 100_000, 0))
      },
      studyStyle: {
        preferredMode: st.preferredMode === 'pom' ? 'pom' : 'free',
        pomWork: Math.round(clampNum(st.pomWork, 1, 180, 25)),
        pomBreak: Math.round(clampNum(st.pomBreak, 1, 60, 5)),
        avgSessionMin: Math.round(clampNum(st.avgSessionMin, 0, 1440, 0)),
        peakHours,
        actCounts,
        subjects: mapSubj(st.subjects),
        todaySubjects: mapSubj(st.todaySubjects),
        weekSubjects: mapSubj(st.weekSubjects),
        daily7
      },
      schedule: {
        todayDate: effectiveTodayDate,
        todayTasks: mapTask(sch.todayTasks),
        weekDays,
        weekGoals: mapTask(sch.weekGoals).slice(0, 12)
      },
      tzOffsetMin,
      recentExams
    }
  };
}

function cleanToken(raw) {
  let s = String(raw ?? '').trim();
  while ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    if (s.length <= 2) return '';
    s = s.slice(1, -1).trim();
  }
  if (/^Bearer\s+/i.test(s)) {
    s = s.replace(/^Bearer\s+/i, '').trim();
  }
  return s;
}

function githubHeaders(token) {
  const headers = {
    'User-Agent': 'SmartTestSheet-SyncProxy/2.0',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function readSanitizedGitHubError(res) {
  let raw = '';
  try {
    raw = await res.text();
  } catch {
    raw = '';
  }
  let parsed = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  const msg = parsed && typeof parsed.message === 'string'
    ? cleanText(parsed.message, 200)
    : cleanText(raw, 160);
  const docUrl = parsed && typeof parsed.documentation_url === 'string' && parsed.documentation_url.startsWith('https://docs.github.com/')
    ? cleanText(parsed.documentation_url, 120)
    : '';
  return { upstreamMessage: msg || `HTTP ${res.status}`, documentationUrl: docUrl };
}

function logGitHubOp(level, details) {
  const safe = {
    ts: new Date().toISOString(),
    op: details.op,
    method: details.method,
    target: details.target,
    branch: details.branch,
    status: details.status,
    rateRemaining: details.rateRemaining ?? null,
    hasSha: details.hasSha ?? null,
    upstreamCode: details.upstreamCode ?? null,
    upstreamMessage: details.upstreamMessage ? cleanText(details.upstreamMessage, 160) : null
  };
  if (level === 'error') console.error('[SmartTestSync]', JSON.stringify(safe));
  else if (level === 'warn') console.warn('[SmartTestSync]', JSON.stringify(safe));
  else console.log('[SmartTestSync]', JSON.stringify(safe));
}

function buildGitHubFailureResponse(request, env, operation, res, parsedErr) {
  const status = res.status;
  const remaining = res.headers?.get ? res.headers.get('X-RateLimit-Remaining') : null;
  const retryAfter = res.headers?.get ? res.headers.get('Retry-After') : null;
  const msg = parsedErr?.upstreamMessage || `HTTP ${status}`;

  if (status === 429 || (status === 403 && (remaining === '0' || /rate limit/i.test(msg)))) {
    const retryAfterSec = Math.max(1, Number.parseInt(retryAfter || '60', 10) || 60);
    return apiJson(request, env, 429, {
      ok: false,
      code: 'RATE_LIMIT',
      operation,
      upstreamStatus: status,
      upstreamCode: 'GITHUB_RATE_LIMIT',
      upstreamMessage: msg,
      retryAfterSec,
      error: 'سهمیه موقت گیت‌هاب تکمیل شده است'
    }, { 'Retry-After': String(retryAfterSec) });
  }

  if (status === 401) {
    return apiJson(request, env, 502, {
      ok: false,
      code: 'UPSTREAM_UNAUTHORIZED',
      operation,
      upstreamStatus: 401,
      upstreamCode: 'GITHUB_401_UNAUTHORIZED',
      upstreamMessage: msg,
      error: 'احراز هویت سرور با گیت‌هاب ناموفق بود (کد 401)'
    });
  }

  if (status === 403) {
    return apiJson(request, env, 502, {
      ok: false,
      code: 'UPSTREAM_FORBIDDEN',
      operation,
      upstreamStatus: 403,
      upstreamCode: 'GITHUB_403_FORBIDDEN',
      upstreamMessage: msg,
      error: 'توکن سرور مجوز نوشتن در مخزن گیت‌هاب را ندارد (کد 403)'
    });
  }

  if (status === 404) {
    return apiJson(request, env, 502, {
      ok: false,
      code: 'UPSTREAM_NOT_FOUND',
      operation,
      upstreamStatus: 404,
      upstreamCode: 'GITHUB_404_NOT_FOUND',
      upstreamMessage: msg,
      error: 'مخزن، شاخه یا دسترسی مسیر در گیت‌هاب پیدا نشد (کد 404)'
    });
  }

  if (status === 409) {
    return apiJson(request, env, 409, {
      ok: false,
      code: 'UPSTREAM_CONFLICT',
      operation,
      upstreamStatus: 409,
      upstreamCode: 'GITHUB_409_CONFLICT',
      upstreamMessage: msg,
      error: 'تداخل هم‌زمان در ثبت فایل گیت‌هاب؛ دوباره تلاش کن (کد 409)'
    });
  }

  if (status === 422) {
    return apiJson(request, env, 502, {
      ok: false,
      code: 'UPSTREAM_VALIDATION_ERROR',
      operation,
      upstreamStatus: 422,
      upstreamCode: 'GITHUB_422_UNPROCESSABLE',
      upstreamMessage: msg,
      error: 'خطای اعتبارسنجی درخواست در گیت‌هاب (کد 422)'
    });
  }

  return apiJson(request, env, 502, {
    ok: false,
    code: `UPSTREAM_${status}`,
    operation,
    upstreamStatus: status,
    upstreamCode: `GITHUB_${status}`,
    upstreamMessage: msg,
    error: `ثبت پروفایل در گیت‌هاب ناموفق بود (کد ${status})`
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const owner = (env.GITHUB_REPO_OWNER || 'parsa-pag').trim();
    const repo = (env.GITHUB_REPO_NAME || 'Smart-test').trim();
    const branch = (env.GITHUB_DATA_BRANCH || 'main').trim();
    const dir = (env.GITHUB_USERS_DIR || 'community_users').trim();
    const token = cleanToken(env.GITHUB_SYNC_TOKEN);
    const fetchImpl = env.__FETCH__ || fetch;

    if (request.method === 'OPTIONS') {
      const origin = (request.headers.get('Origin') || '').trim();
      if (origin && !resolveAllowedOrigin(request, env)) {
        return new Response(null, { status: 403, headers: { Vary: 'Origin' } });
      }
      return new Response(null, {
        status: 204,
        headers: buildCorsHeaders(request, env, false)
      });
    }

    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      const checkGitHub = url.searchParams.get('check') === 'github';
      const d1Configured = Boolean(env.DB);
      if (d1Configured) {
        try {
          await ensureD1Schema(env.DB);
        } catch {
          // Reported cleanly in health
        }
      }

      if (!checkGitHub) {
        return apiJson(request, env, 200, {
          ok: true,
          service: 'smart-test-sync-proxy',
          owner,
          repo,
          branch,
          dir,
          writeConfigured: Boolean(token),
          accountsConfigured: d1Configured,
          e2eeSyncEnabled: d1Configured,
          adminBootstrapConfigured: Boolean(String(env.ADMIN_BOOTSTRAP_SECRET || '').trim().length >= 8)
        }, {}, true);
      }

      if (!token) {
        return apiJson(request, env, 200, {
          ok: false,
          service: 'smart-test-sync-proxy',
          owner,
          repo,
          branch,
          dir,
          writeConfigured: false,
          accountsConfigured: d1Configured,
          githubCheck: { ok: false, code: 'SERVER_NO_TOKEN' }
        }, {}, true);
      }

      const repoRes = await fetchImpl(`https://api.github.com/repos/${owner}/${repo}`, {
        method: 'GET',
        headers: githubHeaders(token)
      });
      const repoBodyText = await repoRes.text().catch(() => '');
      let repoMeta = null;
      try {
        repoMeta = repoBodyText ? JSON.parse(repoBodyText) : null;
      } catch {
        repoMeta = null;
      }

      const indexApiRes = await fetchImpl(
        `https://api.github.com/repos/${owner}/${repo}/contents/${dir}/_index.json?ref=${encodeURIComponent(branch)}`,
        { method: 'GET', headers: githubHeaders(token) }
      );

      logGitHubOp(repoRes.ok && (indexApiRes.ok || indexApiRes.status === 404) ? 'info' : 'warn', {
        op: 'health_github_check',
        method: 'GET',
        target: `${owner}/${repo}/${dir}/_index.json`,
        branch,
        status: `${repoRes.status}/${indexApiRes.status}`,
        rateRemaining: repoRes.headers?.get ? repoRes.headers.get('X-RateLimit-Remaining') : null,
        upstreamMessage: repoMeta?.message || null
      });

      return apiJson(request, env, 200, {
        ok: repoRes.ok && (indexApiRes.ok || indexApiRes.status === 404),
        service: 'smart-test-sync-proxy',
        owner,
        repo,
        branch,
        dir,
        writeConfigured: Boolean(token),
        accountsConfigured: d1Configured,
        githubCheck: {
          repoStatus: repoRes.status,
          contentsStatus: indexApiRes.status,
          canPush: Boolean(repoMeta?.permissions?.push),
          rateLimitRemaining: repoRes.headers?.get ? repoRes.headers.get('X-RateLimit-Remaining') : null,
          upstreamMessage: repoRes.ok ? 'OK' : cleanText(repoMeta?.message || repoBodyText, 160)
        }
      }, {}, true);
    }

    // Account, Auth, Devices, Pairing, E2EE Sync & Primary Admin APIs
    if (
      url.pathname.startsWith('/v1/auth/') ||
      url.pathname.startsWith('/v1/devices') ||
      url.pathname.startsWith('/v1/sync/') ||
      url.pathname.startsWith('/v1/admin/')
    ) {
      const accountRes = await handleAccountRequest(request, env, url);
      if (accountRes) return accountRes;
    }

    // Public Leaderboard Read Routes (Daily Ranking Default + Real Historical Snapshots + Server-Side Privacy)
    if (request.method === 'GET' && (url.pathname === '/v1/leaderboard' || url.pathname === '/v1/users')) {
      const serverTime = Date.now();
      const tzParam = url.searchParams.get('tzOffset');
      const tzOffsetMin = tzParam !== null
        ? Math.round(clampNum(tzParam, -720, 840, DEFAULT_TZ_OFFSET_MIN))
        : DEFAULT_TZ_OFFSET_MIN;
      const todayKey = formatDateKeyWithOffset(serverTime, tzOffsetMin);
      const reqDate = cleanText(url.searchParams.get('date') || '', 16);
      const targetDateKey = SAFE_DAY_KEY.test(reqDate) ? reqDate : todayKey;
      const isHistorical = targetDateKey !== todayKey;
      const reqSort = cleanText(url.searchParams.get('sort') || 'today', 16);
      const sortMode = ['today', 'week', 'total', 'exam'].includes(reqSort) ? reqSort : 'today';

      const privateMap = new Map();
      const snapshotMap = new Map();
      const prevRankMap = new Map();
      const availableDateSet = new Set();

      if (env.DB) {
        try {
          await ensureD1Schema(env.DB);
          const privRows = await env.DB
            .prepare(`SELECT public_user_id, is_private FROM accounts WHERE public_user_id != '' AND COALESCE(is_deleted, 0) = 0`)
            .all();
          for (const r of privRows?.results || []) {
            if (r?.public_user_id) {
              privateMap.set(String(r.public_user_id), Boolean(r.is_private));
            }
          }
          const snapRows = await env.DB
            .prepare(`SELECT public_user_id, study_sec, is_private, prev_rank, updated_at FROM daily_study_snapshots WHERE day_key = ?`)
            .bind(targetDateKey)
            .all();
          for (const sr of snapRows?.results || []) {
            const uid = String(sr?.public_user_id || '');
            if (!uid) continue;
            if (!Boolean(sr.is_private) && !Boolean(privateMap.get(uid))) {
              snapshotMap.set(uid, sr);
              if (sr.prev_rank !== null && sr.prev_rank !== undefined && Number(sr.prev_rank) > 0) {
                prevRankMap.set(uid, Number(sr.prev_rank));
              }
            }
          }
          const dateRows = await env.DB
            .prepare(`SELECT DISTINCT day_key FROM daily_study_snapshots WHERE is_private = 0 AND study_sec > 0 ORDER BY day_key DESC LIMIT 60`)
            .all();
          for (const dr of dateRows?.results || []) {
            if (dr?.day_key && SAFE_DAY_KEY.test(String(dr.day_key))) {
              availableDateSet.add(String(dr.day_key));
            }
          }
        } catch {
          // Best-effort D1 privacy & daily snapshot lookup
        }
      }

      const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${dir}/_index.json?t=${serverTime}`;
      const res = await fetchImpl(rawUrl, { headers: { 'User-Agent': 'PAGSmartSheet-SyncProxy/2.0' } });
      if (res.status === 404) {
        return apiJson(request, env, 200, {
          ok: true,
          writeEnabled: Boolean(token),
          updatedAt: serverTime,
          serverTime,
          dateKey: targetDateKey,
          todayKey,
          isHistorical,
          historyAvailable: snapshotMap.size > 0,
          availableDates: Array.from(availableDateSet).sort().reverse(),
          sortMode,
          timezoneOffsetMin: tzOffsetMin,
          users: []
        }, {}, true);
      }
      if (!res.ok) {
        return apiJson(request, env, 502, { ok: false, error: 'دریافت جدول رتبه‌بندی از گیت‌هاب ناموفق بود' }, {}, true);
      }
      const data = await res.json();
      const rawUsers = (Array.isArray(data?.users) ? data.users : [])
        .map(u => {
          const cleaned = redactPrivatePublicProfile(u, Boolean(privateMap.get(u?.userId)));
          if (!cleaned.isPrivate && Array.isArray(cleaned?.studyStyle?.daily7)) {
            cleaned.studyStyle.daily7.forEach(entry => {
              if (entry && SAFE_DAY_KEY.test(String(entry.d || '')) && Number(entry.sec || 0) > 0) {
                availableDateSet.add(String(entry.d));
              }
            });
          }
          return cleaned;
        });

      const users = rankLeaderboardUsers(rawUsers, {
        targetDateKey,
        sortMode,
        snapshotMap,
        prevRankMap,
        isHistorical
      });
      const historyAvailable = snapshotMap.size > 0 || rawUsers.some(u => !u.isPrivate && resolveUserDailyStudySec(u, targetDateKey, null) !== null);
      const availableDates = Array.from(availableDateSet).sort().reverse().slice(0, 60);

      return apiJson(request, env, 200, {
        ok: true,
        writeEnabled: Boolean(token),
        updatedAt: serverTime,
        serverTime,
        dateKey: targetDateKey,
        todayKey,
        isHistorical,
        historyAvailable,
        availableDates,
        sortMode,
        timezoneOffsetMin: tzOffsetMin,
        users
      }, {}, true);
    }

    const match = url.pathname.match(/^\/v1\/users\/(u_[A-Za-z0-9_-]{3,48})$/);
    if (request.method === 'GET' && match) {
      const userId = match[1];
      let forcedPrivate = false;
      if (env.DB) {
        try {
          await ensureD1Schema(env.DB);
          const accPriv = await env.DB
            .prepare(`SELECT is_private FROM accounts WHERE public_user_id = ? AND COALESCE(is_deleted, 0) = 0`)
            .bind(userId)
            .first();
          if (accPriv) forcedPrivate = Boolean(accPriv.is_private);
        } catch {
          // Best-effort D1 privacy lookup
        }
      }

      const rawUserUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${dir}/${userId}.json?t=${Date.now()}`;
      const res = await fetchImpl(rawUserUrl, { headers: { 'User-Agent': 'PAGSmartSheet-SyncProxy/2.0' } });
      if (res.status === 404) {
        return apiJson(request, env, 404, { ok: false, code: 'USER_NOT_FOUND', error: 'کاربر یافت نشد' }, {}, true);
      }
      if (!res.ok) {
        return apiJson(request, env, 502, { ok: false, code: `UPSTREAM_${res.status}`, error: 'دریافت پروفایل کاربر ناموفق بود' }, {}, true);
      }
      const userObj = await res.json();
      const copy = redactPrivatePublicProfile(userObj && typeof userObj === 'object' ? userObj : {}, forcedPrivate);
      return apiJson(request, env, 200, { ok: true, user: copy }, {}, true);
    }

    // Authenticated Public Profile Publishing (PUT /v1/users/:userId)
    if (request.method === 'PUT' && match) {
      if (!token) {
        return apiJson(request, env, 503, { ok: false, code: 'SERVER_NO_TOKEN', error: 'توکن سرور تنظیم نشده است' });
      }

      const userId = match[1];
      if (!SAFE_USER_ID.test(userId)) {
        return apiJson(request, env, 400, { ok: false, code: 'INVALID_ID', error: 'شناسه کاربر نامعتبر است' });
      }

      // Require authenticated shared account when D1 is configured (strict privacy & ownership)
      let authedAccount = null;
      if (env.DB) {
        await ensureD1Schema(env.DB);
        authedAccount = await authenticateSession(request, env.DB);
        if (!authedAccount) {
          return apiJson(request, env, 401, {
            ok: false,
            code: 'ACCOUNT_AUTH_REQUIRED',
            error: 'برای انتشار پروفایل در جدول رتبه‌بندی، ابتدا وارد حساب کاربری شو'
          });
        }

        const boundPublicId = authedAccount.account.publicUserId || '';
        if (boundPublicId && boundPublicId !== userId) {
          return apiJson(request, env, 403, {
            ok: false,
            code: 'PUBLIC_ID_BOUND_OTHER',
            error: 'این حساب کاربری قبلاً به شناسه پروفایل دیگری متصل شده است',
            expectedUserId: boundPublicId
          });
        }

        const claimedByOther = await env.DB
          .prepare(`SELECT account_id FROM accounts WHERE public_user_id = ? AND account_id != ? AND COALESCE(is_deleted, 0) = 0`)
          .bind(userId, authedAccount.accountId)
          .first();
        if (claimedByOther) {
          return apiJson(request, env, 403, {
            ok: false,
            code: 'OWNERSHIP_MISMATCH',
            error: 'این شناسه عمومی متعلق به حساب کاربری دیگری است'
          });
        }
      }

      const userKey = (request.headers.get('X-User-Key') || '').trim();
      const effectiveOwnerSecret = authedAccount ? authedAccount.accountId : userKey;
      if (!authedAccount && (userKey.length < 16 || userKey.length > 128)) {
        return apiJson(request, env, 401, { ok: false, code: 'MISSING_USER_KEY', error: 'کلید احراز هویت دستگاه نامعتبر است' });
      }

      const now = Date.now();
      const clientIp = (request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown').split(',')[0].trim();
      const ipLim = checkRateLimit(ipBuckets, clientIp, MAX_WRITES_PER_IP_WINDOW, now);
      if (!ipLim.allowed) {
        return apiJson(request, env, 429, { ok: false, code: 'RATE_LIMIT', retryAfterSec: ipLim.retryAfterSec, error: 'تعداد درخواست‌ها بیش از حد مجاز است' }, { 'Retry-After': String(ipLim.retryAfterSec) });
      }
      const userLim = checkRateLimit(userBuckets, userId, MAX_WRITES_PER_USER_WINDOW, now);
      if (!userLim.allowed) {
        return apiJson(request, env, 429, { ok: false, code: 'RATE_LIMIT', retryAfterSec: userLim.retryAfterSec, error: 'کمی صبر کن و دوباره تلاش کن' }, { 'Retry-After': String(userLim.retryAfterSec) });
      }

      const rawText = await request.text();
      if (!rawText || new TextEncoder().encode(rawText).length > MAX_BODY_BYTES) {
        return apiJson(request, env, 413, { ok: false, code: 'TOO_LARGE', error: 'حجم اطلاعات پروفایل بیش از حد مجاز است' });
      }

      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return apiJson(request, env, 400, { ok: false, code: 'INVALID_JSON', error: 'فرمت JSON نامعتبر است' });
      }

      const ownerHash = await sha256Hex(`${userId}:${effectiveOwnerSecret}`);
      const legacyKeyHash = userKey.length >= 16 ? await sha256Hex(`${userId}:${userKey}`) : '';
      const sanitized = sanitizeProfilePayload(userId, parsed, ownerHash, now);
      if (sanitized.error) {
        return apiJson(request, env, 400, { ok: false, code: 'INVALID_PAYLOAD', error: sanitized.error });
      }

      const targetPath = `${owner}/${repo}/${dir}/${userId}.json`;
      const fileUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${dir}/${userId}.json`;
      const base64Content = encodeBase64Utf8(JSON.stringify(sanitized.data));

      for (let attempt = 0; attempt < 3; attempt++) {
        let existingSha = null;
        const getRes = await fetchImpl(`${fileUrl}?ref=${encodeURIComponent(branch)}`, {
          method: 'GET',
          headers: githubHeaders(token)
        });
        const getRateRemaining = getRes.headers?.get ? getRes.headers.get('X-RateLimit-Remaining') : null;

        if (getRes.status === 404) {
          logGitHubOp('info', {
            op: 'github_get_contents',
            method: 'GET',
            target: targetPath,
            branch,
            status: 404,
            rateRemaining: getRateRemaining,
            hasSha: false,
            upstreamCode: 'NEW_FILE',
            upstreamMessage: 'File does not exist yet; creating new file'
          });
        } else if (!getRes.ok) {
          const getErr = await readSanitizedGitHubError(getRes);
          logGitHubOp('warn', {
            op: 'github_get_contents',
            method: 'GET',
            target: targetPath,
            branch,
            status: getRes.status,
            rateRemaining: getRateRemaining,
            upstreamCode: `GITHUB_${getRes.status}`,
            upstreamMessage: getErr.upstreamMessage
          });
          return buildGitHubFailureResponse(request, env, 'github_get_contents', getRes, getErr);
        } else {
          const meta = await getRes.json();
          existingSha = meta?.sha || null;
          logGitHubOp('info', {
            op: 'github_get_contents',
            method: 'GET',
            target: targetPath,
            branch,
            status: getRes.status,
            rateRemaining: getRateRemaining,
            hasSha: Boolean(existingSha)
          });
          if (meta?.content) {
            try {
              const existingObj = JSON.parse(decodeBase64Utf8(meta.content));
              if (
                existingObj?.ownerHash &&
                existingObj.ownerHash !== ownerHash &&
                (!legacyKeyHash || existingObj.ownerHash !== legacyKeyHash)
              ) {
                logGitHubOp('warn', {
                  op: 'ownership_check',
                  method: 'PUT',
                  target: targetPath,
                  branch,
                  status: 403,
                  upstreamCode: 'OWNERSHIP_MISMATCH',
                  upstreamMessage: 'Profile ownerHash mismatch'
                });
                return apiJson(request, env, 403, { ok: false, code: 'OWNERSHIP_MISMATCH', error: 'اجازه ویرایش پروفایل کاربر دیگر را نداری' });
              }
            } catch {
              // Ignore corrupt legacy JSON
            }
          }
        }

        const putPayload = {
          message: `sync(community): update ${userId}`,
          content: base64Content,
          branch
        };
        if (existingSha) putPayload.sha = existingSha;

        const putRes = await fetchImpl(fileUrl, {
          method: 'PUT',
          headers: { ...githubHeaders(token), 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify(putPayload)
        });
        const putRateRemaining = putRes.headers?.get ? putRes.headers.get('X-RateLimit-Remaining') : null;

        if (putRes.ok) {
          const putJson = await putRes.json();
          const committedSha = putJson?.content?.sha || '';
          if (env.DB && authedAccount) {
            const syncTs = Date.now();
            await env.DB
              .prepare(
                `UPDATE accounts
                 SET public_user_id = CASE WHEN COALESCE(public_user_id, '') = '' THEN ? ELSE public_user_id END,
                     is_private = ?,
                     updated_at = ?
                 WHERE account_id = ?`
              )
              .bind(userId, sanitized.data.isPrivate ? 1 : 0, syncTs, authedAccount.accountId)
              .run();

            if (sanitized.data.isPrivate) {
              await env.DB
                .prepare(
                  `UPDATE daily_study_snapshots
                   SET is_private = 1, study_sec = 0, studying_now = 0, studying_title = '', prev_rank = NULL, updated_at = ?
                   WHERE public_user_id = ?`
                )
                .bind(syncTs, userId)
                .run();
            } else {
              const entriesToSave = new Map();
              const todayDateKey = sanitized.data?.schedule?.todayDate;
              if (SAFE_DAY_KEY.test(String(todayDateKey || ''))) {
                entriesToSave.set(todayDateKey, Math.round(clampNum(sanitized.data?.stats?.todayStudySec, 0, 86400, 0)));
              }
              if (Array.isArray(sanitized.data?.studyStyle?.daily7)) {
                sanitized.data.studyStyle.daily7.forEach(d => {
                  if (d && SAFE_DAY_KEY.test(String(d.d || ''))) {
                    entriesToSave.set(d.d, Math.round(clampNum(d.sec, 0, 86400, 0)));
                  }
                });
              }
              for (const [dayKey, studySec] of entriesToSave.entries()) {
                let prevRankVal = null;
                if (dayKey === todayDateKey && studySec > 0) {
                  const higher = await env.DB
                    .prepare(
                      `SELECT COUNT(*) AS cnt FROM daily_study_snapshots
                       WHERE day_key = ? AND is_private = 0 AND public_user_id != ? AND study_sec > ?`
                    )
                    .bind(dayKey, userId, studySec)
                    .first();
                  const existingSnap = await env.DB
                    .prepare(`SELECT study_sec, prev_rank FROM daily_study_snapshots WHERE day_key = ? AND public_user_id = ?`)
                    .bind(dayKey, userId)
                    .first();
                  if (existingSnap && Number(existingSnap.study_sec || 0) > 0) {
                    const prevHigher = await env.DB
                      .prepare(
                        `SELECT COUNT(*) AS cnt FROM daily_study_snapshots
                         WHERE day_key = ? AND is_private = 0 AND public_user_id != ? AND study_sec > ?`
                      )
                      .bind(dayKey, userId, Number(existingSnap.study_sec || 0))
                      .first();
                    prevRankVal = Number(prevHigher?.cnt || 0) + 1;
                  } else if (higher) {
                    prevRankVal = null;
                  }
                }
                await env.DB
                  .prepare(
                    `INSERT INTO daily_study_snapshots
                       (day_key, public_user_id, study_sec, is_private, display_name, avatar, studying_now, studying_title, prev_rank, updated_at)
                     VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
                     ON CONFLICT(day_key, public_user_id) DO UPDATE SET
                       study_sec = excluded.study_sec,
                       is_private = 0,
                       display_name = excluded.display_name,
                       avatar = excluded.avatar,
                       studying_now = excluded.studying_now,
                       studying_title = excluded.studying_title,
                       prev_rank = COALESCE(excluded.prev_rank, daily_study_snapshots.prev_rank),
                       updated_at = excluded.updated_at`
                  )
                  .bind(
                    dayKey,
                    userId,
                    studySec,
                    sanitized.data.displayName,
                    sanitized.data.avatar,
                    dayKey === todayDateKey && sanitized.data.studyingNow ? 1 : 0,
                    dayKey === todayDateKey && sanitized.data.studyingNow ? (sanitized.data.studyingTitle || '') : '',
                    prevRankVal,
                    syncTs
                  )
                  .run();
              }
            }
          }
          logGitHubOp('info', {
            op: 'github_put_contents',
            method: 'PUT',
            target: targetPath,
            branch,
            status: putRes.status,
            rateRemaining: putRateRemaining,
            hasSha: Boolean(committedSha)
          });
          return apiJson(request, env, 200, {
            ok: true,
            userId,
            isPrivate: Boolean(sanitized.data.isPrivate),
            sha: committedSha,
            syncedAt: Date.now()
          });
        }

        const putErr = await readSanitizedGitHubError(putRes);
        logGitHubOp('warn', {
          op: 'github_put_contents',
          method: 'PUT',
          target: targetPath,
          branch,
          status: putRes.status,
          rateRemaining: putRateRemaining,
          hasSha: Boolean(existingSha),
          upstreamCode: `GITHUB_${putRes.status}`,
          upstreamMessage: putErr.upstreamMessage
        });

        if (putRes.status === 409 && attempt < 2) {
          continue;
        }
        return buildGitHubFailureResponse(request, env, 'github_put_contents', putRes, putErr);
      }
    }

    return apiJson(request, env, 404, { ok: false, error: 'Not Found' });
  }
};
