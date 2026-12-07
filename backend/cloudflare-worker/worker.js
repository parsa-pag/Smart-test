/**
 * Smart Test Sheet — Lightweight Secure Community Sync Proxy (Cloudflare Worker)
 *
 * Keeps GITHUB_SYNC_TOKEN strictly server-side (never inside the Android APK),
 * enforces per-user ownership via SHA-256 X-User-Key verification, validates and
 * minimizes public profile payloads, applies per-IP / per-user rate limiting,
 * handles GitHub Contents API SHA conflicts safely, and targets parsa-pag/Smart-test.
 */

const SAFE_USER_ID = /^u_[A-Za-z0-9_-]{3,48}$/;
const SAFE_COLOR = /^#[0-9a-fA-F]{3,8}$/;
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
}

function clampNum(v, min, max, fallback = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function cleanText(v, maxLen) {
  return String(v ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, maxLen);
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

/**
 * Validates and minimizes a user profile payload so only public leaderboard &
 * daily/weekly study statistics are persisted (strips private bio/descriptions/extra keys).
 */
export function sanitizeProfilePayload(userId, raw, ownerHash, now) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'ساختار JSON پروفایل نامعتبر است' };
  }
  const displayName = cleanText(raw.displayName, 48);
  if (displayName.length < 2) {
    return { error: 'نام نمایشی باید حداقل ۲ کاراکتر باشد' };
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
      ? arr.slice(0, 15).map(t => ({
          title: cleanText(t?.title, 70),
          catName: cleanText(t?.catName, 30),
          catColor: cleanColor(t?.catColor, '#94a3b8'),
          actType: cleanText(t?.actType, 16) || 'study',
          mode: t?.mode === 'live' ? 'live' : 'time',
          from: cleanText(t?.from, 10),
          to: cleanText(t?.to, 10),
          spent: Math.round(clampNum(t?.spent, 0, 86400, 0)),
          testCount: Math.round(clampNum(t?.testCount, 0, 5000, 0)),
          done: Boolean(t?.done),
          date: cleanText(t?.date, 16)
        }))
      : [];

  const daily7 = Array.isArray(st.daily7)
    ? st.daily7.slice(0, 7).map(d => ({
        d: cleanText(d?.d, 16),
        name: cleanText(d?.name, 20),
        sec: Math.round(clampNum(d?.sec, 0, 86400, 0))
      }))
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

  const todayStudySec = Math.round(clampNum(s.todayStudySec, 0, 86400, 0));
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
        todayDate: cleanText(sch.todayDate, 16),
        todayTasks: mapTask(sch.todayTasks),
        weekDays,
        weekGoals: mapTask(sch.weekGoals).slice(0, 12)
      },
      recentExams
    }
  };
}

function jsonResp(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders
    }
  });
}

function githubHeaders(token) {
  const headers = {
    'User-Agent': 'SmartTestSheet-SyncProxy/1.0',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const owner = env.GITHUB_REPO_OWNER || 'parsa-pag';
    const repo = env.GITHUB_REPO_NAME || 'Smart-test';
    const branch = env.GITHUB_DATA_BRANCH || 'main';
    const dir = env.GITHUB_USERS_DIR || 'community_users';
    const token = (env.GITHUB_SYNC_TOKEN || '').trim();
    const fetchImpl = env.__FETCH__ || fetch;

    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      return jsonResp(200, {
        ok: true,
        service: 'smart-test-sync-proxy',
        owner,
        repo,
        branch,
        dir,
        writeConfigured: Boolean(token)
      });
    }

    if (request.method === 'GET' && (url.pathname === '/v1/leaderboard' || url.pathname === '/v1/users')) {
      const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${dir}/_index.json?t=${Date.now()}`;
      const res = await fetchImpl(rawUrl, { headers: { 'User-Agent': 'SmartTestSheet-SyncProxy/1.0' } });
      if (res.status === 404) {
        return jsonResp(200, { ok: true, writeEnabled: Boolean(token), updatedAt: Date.now(), users: [] });
      }
      if (!res.ok) {
        return jsonResp(502, { ok: false, error: 'دریافت جدول رتبه‌بندی از گیت‌هاب ناموفق بود' });
      }
      const data = await res.json();
      const users = Array.isArray(data?.users) ? data.users.map(u => {
        const copy = { ...u };
        delete copy.ownerHash;
        delete copy.bio;
        return copy;
      }) : [];
      return jsonResp(200, { ok: true, writeEnabled: Boolean(token), updatedAt: Date.now(), users });
    }

    const match = url.pathname.match(/^\/v1\/users\/(u_[A-Za-z0-9_-]{3,48})$/);
    if (request.method === 'GET' && match) {
      const userId = match[1];
      const rawUserUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${dir}/${userId}.json?t=${Date.now()}`;
      const res = await fetchImpl(rawUserUrl, { headers: { 'User-Agent': 'SmartTestSheet-SyncProxy/1.0' } });
      if (res.status === 404) {
        return jsonResp(404, { ok: false, code: 'USER_NOT_FOUND', error: 'کاربر یافت نشد' });
      }
      if (!res.ok) {
        return jsonResp(502, { ok: false, code: `UPSTREAM_${res.status}`, error: 'دریافت پروفایل کاربر ناموفق بود' });
      }
      const userObj = await res.json();
      const copy = userObj && typeof userObj === 'object' ? { ...userObj } : {};
      delete copy.ownerHash;
      delete copy.bio;
      return jsonResp(200, { ok: true, user: copy });
    }

    if (request.method === 'PUT' && match) {
      if (!token) {
        return jsonResp(503, { ok: false, code: 'SERVER_NO_TOKEN', error: 'توکن سرور تنظیم نشده است' });
      }

      const userId = match[1];
      if (!SAFE_USER_ID.test(userId)) {
        return jsonResp(400, { ok: false, code: 'INVALID_ID', error: 'شناسه کاربر نامعتبر است' });
      }

      const userKey = (request.headers.get('X-User-Key') || '').trim();
      if (userKey.length < 16 || userKey.length > 128) {
        return jsonResp(401, { ok: false, code: 'MISSING_USER_KEY', error: 'کلید احراز هویت دستگاه نامعتبر است' });
      }

      const now = Date.now();
      const clientIp = (request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown').split(',')[0].trim();
      const ipLim = checkRateLimit(ipBuckets, clientIp, MAX_WRITES_PER_IP_WINDOW, now);
      if (!ipLim.allowed) {
        return jsonResp(429, { ok: false, code: 'RATE_LIMIT', retryAfterSec: ipLim.retryAfterSec, error: 'تعداد درخواست‌ها بیش از حد مجاز است' }, { 'Retry-After': String(ipLim.retryAfterSec) });
      }
      const userLim = checkRateLimit(userBuckets, userId, MAX_WRITES_PER_USER_WINDOW, now);
      if (!userLim.allowed) {
        return jsonResp(429, { ok: false, code: 'RATE_LIMIT', retryAfterSec: userLim.retryAfterSec, error: 'کمی صبر کن و دوباره تلاش کن' }, { 'Retry-After': String(userLim.retryAfterSec) });
      }

      const rawText = await request.text();
      if (!rawText || new TextEncoder().encode(rawText).length > MAX_BODY_BYTES) {
        return jsonResp(413, { ok: false, code: 'TOO_LARGE', error: 'حجم اطلاعات پروفایل بیش از حد مجاز است' });
      }

      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return jsonResp(400, { ok: false, code: 'INVALID_JSON', error: 'فرمت JSON نامعتبر است' });
      }

      const ownerHash = await sha256Hex(`${userId}:${userKey}`);
      const sanitized = sanitizeProfilePayload(userId, parsed, ownerHash, now);
      if (sanitized.error) {
        return jsonResp(400, { ok: false, code: 'INVALID_PAYLOAD', error: sanitized.error });
      }

      const fileUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${dir}/${userId}.json`;
      const base64Content = encodeBase64Utf8(JSON.stringify(sanitized.data));

      for (let attempt = 0; attempt < 3; attempt++) {
        let existingSha = null;
        const getRes = await fetchImpl(`${fileUrl}?ref=${encodeURIComponent(branch)}`, {
          method: 'GET',
          headers: githubHeaders(token)
        });

        if (getRes.status === 401 || getRes.status === 403) {
          const remaining = getRes.headers.get('X-RateLimit-Remaining');
          if (remaining === '0') {
            return jsonResp(429, { ok: false, code: 'RATE_LIMIT', error: 'سهمیه موقت گیت‌هاب تکمیل شده است' });
          }
          return jsonResp(502, { ok: false, code: 'UPSTREAM_AUTH', error: 'خطای احراز هویت سرور با گیت‌هاب' });
        }

        if (getRes.ok) {
          const meta = await getRes.json();
          existingSha = meta?.sha || null;
          if (meta?.content) {
            try {
              const existingObj = JSON.parse(decodeBase64Utf8(meta.content));
              if (existingObj?.ownerHash && existingObj.ownerHash !== ownerHash) {
                return jsonResp(403, { ok: false, code: 'OWNERSHIP_MISMATCH', error: 'اجازه ویرایش پروفایل کاربر دیگر را نداری' });
              }
            } catch {
              // Existing file had legacy/corrupt JSON; allow recovery only if no ownerHash existed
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

        if (putRes.ok) {
          const putJson = await putRes.json();
          const committedSha = putJson?.content?.sha || '';
          return jsonResp(200, { ok: true, userId, sha: committedSha, syncedAt: Date.now() });
        }

        if (putRes.status === 409 && attempt < 2) {
          continue;
        }
        if (putRes.status === 429 || (putRes.status === 403 && putRes.headers.get('X-RateLimit-Remaining') === '0')) {
          return jsonResp(429, { ok: false, code: 'RATE_LIMIT', error: 'سهمیه موقت گیت‌هاب تکمیل شده است' });
        }
        return jsonResp(502, { ok: false, code: `UPSTREAM_${putRes.status}`, error: 'ثبت پروفایل در گیت‌هاب ناموفق بود' });
      }
    }

    return jsonResp(404, { ok: false, error: 'Not Found' });
  }
};
