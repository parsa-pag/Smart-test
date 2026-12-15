/**
 * Smart Test Sheet — Shared Accounts, Zero-Knowledge Auth, Admin & E2EE Sync API
 */

import { ensureD1Schema } from './d1_schema.js';

export const ADMIN_USERNAME_LOWER = 'parsa_pag';
export const SAFE_USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;
export const SAFE_ID_RE = /^[A-Za-z0-9_:-]{6,80}$/;
export const SAFE_DOC_ID_RE = /^(main|backup_pre_merge)$/;
export const SAFE_MEDIA_ID_RE = /^img_[A-Za-z0-9_-]{4,64}$/;
export const MIN_KDF_ITERATIONS = 50000;
export const MAX_KDF_ITERATIONS = 600000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const PAIR_CODE_TTL_MS = 10 * 60 * 1000;
export const RECOVERY_CODE_TTL_MS = 30 * 60 * 1000;
export const MAX_SYNC_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_AUTH_BODY_BYTES = 32 * 1024;

export const DEFAULT_KDF_ITERATIONS = 120000;
const RATE_WINDOW_MS = 60 * 1000;
const MAX_RATE_BUCKETS = 5000;
const authIpBuckets = new Map();
const authUserBuckets = new Map();
const syncAccountBuckets = new Map();

export function resetAccountRateLimitsForTests() {
  authIpBuckets.clear();
  authUserBuckets.clear();
  syncAccountBuckets.clear();
}

function pruneBucketMap(map, now) {
  if (map.size < MAX_RATE_BUCKETS) return;
  for (const [k, rec] of map) {
    if (!rec || now - rec.start >= RATE_WINDOW_MS) {
      map.delete(k);
    }
  }
  while (map.size >= MAX_RATE_BUCKETS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

function checkBucket(map, key, limit, now) {
  const rec = map.get(key);
  if (!rec || now - rec.start >= RATE_WINDOW_MS) {
    pruneBucketMap(map, now);
    map.set(key, { start: now, count: 1 });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (rec.count >= limit) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((rec.start + RATE_WINDOW_MS - now) / 1000))
    };
  }
  rec.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

function getClientIp(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For') ||
    'unknown'
  )
    .split(',')[0]
    .trim();
}

export function cleanText(v, maxLen) {
  return String(v ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function epochMs(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return 0;
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum)) return asNum;
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input ?? ''));
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(buf))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

export function constantTimeEqual(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (sa.length === 0 || sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

export function randomHex(numBytes = 16) {
  const bytes = new Uint8Array(numBytes);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

function randomHumanCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    if (i > 0 && i % 4 === 0) out += '-';
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

const DEFAULT_ALLOWED_ORIGINS = new Set([
  'https://appassets.androidplatform.net',
  'https://smart-test-sync-proxy.parsagharib0.workers.dev',
  'https://smart-test-sheet.pages.dev',
  'https://smart-test.pages.dev',
  'https://parsa-pag.github.io'
]);

export function resolveAllowedOrigin(request, env) {
  const origin = (request.headers.get('Origin') || '').trim();
  if (!origin) return '';
  if (DEFAULT_ALLOWED_ORIGINS.has(origin)) return origin;

  const extra = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (extra.includes(origin)) return origin;

  // Allow same-origin and localhost dev origins strictly on http(s)://localhost or 127.0.0.1
  try {
    const reqOrigin = new URL(request.url).origin;
    if (origin === reqOrigin) return origin;
    const oUrl = new URL(origin);
    if (
      (oUrl.protocol === 'http:' || oUrl.protocol === 'https:') &&
      (oUrl.hostname === 'localhost' || oUrl.hostname === '127.0.0.1')
    ) {
      return origin;
    }
    // Allow HTTPS Cloudflare Pages preview/production subdomains for smart-test-* when deployed by owner
    if (
      oUrl.protocol === 'https:' &&
      /^([a-z0-9-]+\.)?smart-test(-[a-z0-9-]+)?\.pages\.dev$/i.test(oUrl.hostname)
    ) {
      return origin;
    }
  } catch {
    return '';
  }
  return '';
}

export function buildCorsHeaders(request, env, isPublicRead = false) {
  const allowed = resolveAllowedOrigin(request, env);
  const headers = {
    Vary: 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  };
  if (allowed) {
    headers['Access-Control-Allow-Origin'] = allowed;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, DELETE, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-User-Key, X-Device-Id';
    headers['Access-Control-Max-Age'] = '86400';
  } else if (isPublicRead) {
    const rawOrigin = (request.headers.get('Origin') || '').trim();
    if (rawOrigin) {
      headers['Access-Control-Allow-Origin'] = '*';
    }
  }
  return headers;
}

export function apiJson(request, env, status, body, extraHeaders = {}, isPublicRead = false) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...buildCorsHeaders(request, env, isPublicRead),
      ...extraHeaders
    }
  });
}

async function readJsonBody(request, maxBytes) {
  const raw = await request.text();
  if (!raw) return { error: 'BAD_EMPTY_BODY', message: 'بدنه درخواست خالی است' };
  const byteLen = new TextEncoder().encode(raw).length;
  if (byteLen > maxBytes) {
    return { error: 'TOO_LARGE', status: 413, message: 'حجم درخواست بیش از حد مجاز است' };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { error: 'INVALID_JSON', message: 'ساختار JSON معتبر نیست' };
    }
    return { data: parsed };
  } catch {
    return { error: 'INVALID_JSON', message: 'فرمت JSON نامعتبر است' };
  }
}

function serverPepper(env) {
  return String(env.AUTH_SERVER_PEPPER || env.GITHUB_SYNC_TOKEN || 'sts-d1-pepper-v1').trim();
}

async function computeAuthVerifier(env, accountId, authSalt, authProof) {
  return sha256Hex(`v1:${accountId}:${authSalt}:${serverPepper(env)}:${authProof}`);
}

function validateCryptoEnvelope(body, requireWrappedDek = true) {
  const authSalt = cleanText(body.authSalt, 128);
  const encryptionSalt = cleanText(body.encryptionSalt, 128);
  const authProof = cleanText(body.authProof, 256);
  const kdfIterations = Number(body.kdfIterations);
  const wrappedDek = cleanText(body.wrappedDek, 1024);
  const wrappedDekNonce = cleanText(body.wrappedDekNonce, 128);

  if (authSalt.length < 16 || encryptionSalt.length < 16) {
    return { error: 'مقادیر نمک رمزنگاری (Salt) معتبر نیست' };
  }
  if (authProof.length < 32) {
    return { error: 'کلید احراز هویت معتبر نیست' };
  }
  if (!Number.isInteger(kdfIterations) || kdfIterations < MIN_KDF_ITERATIONS || kdfIterations > MAX_KDF_ITERATIONS) {
    return { error: 'تعداد تکرار KDF در محدوده مجاز نیست' };
  }
  if (requireWrappedDek && (wrappedDek.length < 16 || wrappedDekNonce.length < 12)) {
    return { error: 'کلید رمزگذاری اختصاصی (DEK) نامعتبر است' };
  }
  return { authSalt, encryptionSalt, authProof, kdfIterations, wrappedDek, wrappedDekNonce };
}

function sanitizeDeviceMeta(body) {
  const deviceId = cleanText(body.deviceId, 80);
  if (!SAFE_ID_RE.test(deviceId)) {
    return { error: 'شناسه دستگاه معتبر نیست' };
  }
  const deviceName = cleanText(body.deviceName, 64) || 'دستگاه ناشناس';
  const rawPlatform = cleanText(body.platform, 24).toLowerCase();
  const platform = ['android', 'ios', 'web', 'desktop'].includes(rawPlatform) ? rawPlatform : 'web';
  const appVersion = cleanText(body.appVersion, 24) || '5.3';
  return { deviceId, deviceName, platform, appVersion };
}

async function upsertDevice(db, accountId, devMeta, now) {
  await db
    .prepare(
      `INSERT INTO devices (device_id, account_id, device_name, platform, app_version, revoked, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(device_id) DO UPDATE SET
         account_id = excluded.account_id,
         device_name = excluded.device_name,
         platform = excluded.platform,
         app_version = excluded.app_version,
         revoked = 0,
         last_seen_at = excluded.last_seen_at`
    )
    .bind(devMeta.deviceId, accountId, devMeta.deviceName, devMeta.platform, devMeta.appVersion, now, now)
    .run();
}

async function issueSession(db, accountId, deviceId, now) {
  const rawToken = `sts_${randomHex(32)}`;
  const tokenHash = await sha256Hex(rawToken);
  const sessionId = `ses_${randomHex(16)}`;
  const expiresAt = now + SESSION_TTL_MS;
  await db
    .prepare(
      `INSERT INTO sessions (session_id, account_id, device_id, token_hash, expires_at, revoked_at, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
    )
    .bind(sessionId, accountId, deviceId, tokenHash, expiresAt, now, now)
    .run();
  return { sessionToken: rawToken, sessionId, expiresAt };
}

async function recordSyncEvent(db, schemaInfo, { accountId, deviceId, docId = 'main', revision = 0, eventType = 'sync', details = '', now }) {
  const safeDetails = cleanText(details, 200);
  const eventId = `ev_${randomHex(12)}`;
  if (schemaInfo?.eventPkIsIntegerId) {
    await db
      .prepare(
        `INSERT INTO sync_events (account_id, device_id, doc_id, revision, event_type, details, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(accountId, deviceId || '', docId, revision, eventType, safeDetails, now)
      .run();
  } else if (schemaInfo?.eventHasLegacyRevisionCols) {
    // Older production schema requires base_revision/new_revision with no defaults.
    // Populate both while retaining the richer event fields added by the additive migration.
    await db
      .prepare(
        `INSERT INTO sync_events (event_id, account_id, device_id, doc_id, revision, event_type, details, base_revision, new_revision, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(eventId, accountId, deviceId || '', docId, revision, eventType, safeDetails, Math.max(0, revision - 1), revision, now)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO sync_events (event_id, account_id, device_id, doc_id, revision, event_type, details, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(eventId, accountId, deviceId || '', docId, revision, eventType, safeDetails, now)
      .run();
  }
}

function serializeAccount(row) {
  if (!row) return null;
  const usernameLower = String(row.username_lower || row.username || '').trim().toLowerCase();
  const role = usernameLower === ADMIN_USERNAME_LOWER && row.role === 'admin' ? 'admin' : 'user';
  return {
    accountId: row.account_id,
    username: row.username,
    role,
    mustChangePassword: Boolean(row.must_change_password),
    encryptionSalt: row.encryption_salt,
    kdfIterations: Number(row.kdf_iterations || 100000),
    wrappedDek: row.wrapped_dek || '',
    wrappedDekNonce: row.wrapped_dek_nonce || '',
    publicUserId: row.public_user_id || '',
    isPrivate: Boolean(row.is_private),
    createdAt: epochMs(row.created_at),
    updatedAt: epochMs(row.updated_at),
    lastSyncAt: epochMs(row.last_sync_at)
  };
}

export async function authenticateSession(request, db) {
  const authHeader = (request.headers.get('Authorization') || '').trim();
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  if (token.length < 24 || token.length > 256) {
    return null;
  }
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const row = await db
    .prepare(
      `SELECT s.session_id, s.account_id, s.device_id, s.expires_at, s.revoked_at,
              a.username, a.username_lower, a.role, a.auth_salt, a.auth_verifier,
              a.encryption_salt, a.kdf_iterations, a.wrapped_dek, a.wrapped_dek_nonce,
              a.public_user_id, a.is_private, a.is_deleted, a.must_change_password,
              a.created_at, a.updated_at, a.last_sync_at,
              d.revoked AS device_revoked
       FROM sessions s
       JOIN accounts a ON a.account_id = s.account_id
       LEFT JOIN devices d ON d.device_id = s.device_id
       WHERE s.token_hash = ?`
    )
    .bind(tokenHash)
    .first();

  if (!row) return null;
  if (Number(row.revoked_at || 0) > 0) return null;
  if (Number(row.is_deleted || 0) > 0) return null;
  if (Number(row.device_revoked || 0) > 0) return null;
  if (Number(row.expires_at || 0) <= now) return null;

  await db
    .prepare(`UPDATE sessions SET last_used_at = ? WHERE session_id = ?`)
    .bind(now, row.session_id)
    .run();
  await db
    .prepare(`UPDATE devices SET last_seen_at = ? WHERE device_id = ? AND account_id = ?`)
    .bind(now, row.device_id, row.account_id)
    .run();

  return {
    sessionId: row.session_id,
    deviceId: row.device_id,
    accountId: row.account_id,
    usernameLower: String(row.username_lower || row.username || '').trim().toLowerCase(),
    accountRow: row,
    account: serializeAccount(row)
  };
}

function isPrimaryAdminSession(auth) {
  return Boolean(
    auth &&
      auth.account &&
      auth.account.role === 'admin' &&
      auth.usernameLower === ADMIN_USERNAME_LOWER
  );
}

export async function handleAccountRequest(request, env, url) {
  const db = env.DB;
  if (!db) {
    return apiJson(request, env, 503, {
      ok: false,
      code: 'D1_NOT_CONFIGURED',
      error: 'پایگاه داده ابری D1 به سرویس متصل نیست'
    });
  }

  const schemaInfo = await ensureD1Schema(db);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const now = Date.now();
  const clientIp = getClientIp(request);

  // Strict CORS check for browser origins on account/sync/admin routes
  const reqOrigin = (request.headers.get('Origin') || '').trim();
  if (reqOrigin && !resolveAllowedOrigin(request, env)) {
    return apiJson(request, env, 403, {
      ok: false,
      code: 'ORIGIN_NOT_ALLOWED',
      error: 'دامنه مبدأ مجاز نیست'
    });
  }

  // ==================== 1. AUTH PARAMS (SALTS) ====================
  if (method === 'POST' && path === '/v1/auth/params') {
    const lim = checkBucket(authIpBuckets, `params:${clientIp}`, 30, now);
    if (!lim.allowed) {
      return apiJson(request, env, 429, { ok: false, code: 'RATE_LIMIT', error: 'تعداد درخواست زیاد است؛ کمی صبر کن' }, { 'Retry-After': String(lim.retryAfterSec) });
    }
    const parsed = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    if (parsed.error) return apiJson(request, env, parsed.status || 400, { ok: false, code: parsed.error, error: parsed.message });

    const username = cleanText(parsed.data.username, 32);
    const usernameLower = username.toLowerCase();
    if (!SAFE_USERNAME_RE.test(username)) {
      return apiJson(request, env, 400, { ok: false, code: 'INVALID_USERNAME', error: 'نام کاربری نامعتبر است' });
    }

    const row = await db
      .prepare(`SELECT auth_salt, encryption_salt, kdf_iterations FROM accounts WHERE username_lower = ? AND COALESCE(is_deleted, 0) = 0`)
      .bind(usernameLower)
      .first();

    // Always compute deterministic dummy salts for timing symmetry & identical response shape
    const pepper = serverPepper(env);
    const [dummyA, dummyE] = await Promise.all([
      sha256Hex(`dummy-auth:${pepper}:${usernameLower}`),
      sha256Hex(`dummy-enc:${pepper}:${usernameLower}`)
    ]);

    if (row) {
      return apiJson(request, env, 200, {
        ok: true,
        authSalt: row.auth_salt,
        encryptionSalt: row.encryption_salt,
        kdfIterations: Number(row.kdf_iterations || DEFAULT_KDF_ITERATIONS)
      });
    }

    return apiJson(request, env, 200, {
      ok: true,
      authSalt: dummyA.slice(0, 32),
      encryptionSalt: dummyE.slice(0, 32),
      kdfIterations: DEFAULT_KDF_ITERATIONS
    });
  }

  // ==================== 2. REGISTER ====================
  if (method === 'POST' && path === '/v1/auth/register') {
    const lim = checkBucket(authIpBuckets, `reg:${clientIp}`, 10, now);
    if (!lim.allowed) {
      return apiJson(request, env, 429, { ok: false, code: 'RATE_LIMIT', error: 'تعداد ثبت‌نام بیش از حد مجاز است؛ کمی صبر کن' }, { 'Retry-After': String(lim.retryAfterSec) });
    }
    const parsed = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    if (parsed.error) return apiJson(request, env, parsed.status || 400, { ok: false, code: parsed.error, error: parsed.message });

    const username = cleanText(parsed.data.username, 32);
    const usernameLower = username.toLowerCase();
    if (!SAFE_USERNAME_RE.test(username)) {
      return apiJson(request, env, 400, {
        ok: false,
        code: 'INVALID_USERNAME',
        error: 'نام کاربری باید ۳ تا ۳۲ کاراکتر (حروف انگلیسی، اعداد، _ یا - یا .) باشد'
      });
    }
    if (usernameLower === ADMIN_USERNAME_LOWER) {
      return apiJson(request, env, 403, {
        ok: false,
        code: 'RESERVED_USERNAME',
        error: 'این نام کاربری رزرو شده است'
      });
    }

    const cryptoCheck = validateCryptoEnvelope(parsed.data, true);
    if (cryptoCheck.error) {
      return apiJson(request, env, 400, { ok: false, code: 'INVALID_CRYPTO', error: cryptoCheck.error });
    }
    const devMeta = sanitizeDeviceMeta(parsed.data);
    if (devMeta.error) {
      return apiJson(request, env, 400, { ok: false, code: 'INVALID_DEVICE', error: devMeta.error });
    }

    const existing = await db
      .prepare(`SELECT account_id FROM accounts WHERE username_lower = ? AND COALESCE(is_deleted, 0) = 0`)
      .bind(usernameLower)
      .first();
    if (existing) {
      return apiJson(request, env, 409, {
        ok: false,
        code: 'USERNAME_TAKEN',
        error: 'این نام کاربری قبلاً ثبت شده است'
      });
    }

    const accountId = `acc_${randomHex(16)}`;
    const authVerifier = await computeAuthVerifier(env, accountId, cryptoCheck.authSalt, cryptoCheck.authProof);
    const rawPublicUserId = cleanText(parsed.data.publicUserId, 48);
    let safePublicUserId = /^u_[A-Za-z0-9_-]{3,48}$/.test(rawPublicUserId) ? rawPublicUserId : '';
    if (safePublicUserId) {
      const claimed = await db
        .prepare(`SELECT account_id FROM accounts WHERE public_user_id = ? AND COALESCE(is_deleted, 0) = 0`)
        .bind(safePublicUserId)
        .first();
      if (claimed) {
        safePublicUserId = '';
      }
    }

    const isPrivateInt = parsed.data.isPrivate ? 1 : 0;
    try {
      await db
        .prepare(
          `INSERT INTO accounts (
            account_id, username, username_lower, auth_salt, auth_verifier,
            encryption_salt, kdf_iterations, role, wrapped_dek, wrapped_dek_nonce,
            public_user_id, is_private, is_deleted, must_change_password, created_at, updated_at, last_sync_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'user', ?, ?, ?, ?, 0, 0, ?, ?, 0)`
        )
        .bind(
          accountId,
          username,
          usernameLower,
          cryptoCheck.authSalt,
          authVerifier,
          cryptoCheck.encryptionSalt,
          cryptoCheck.kdfIterations,
          cryptoCheck.wrappedDek,
          cryptoCheck.wrappedDekNonce,
          safePublicUserId,
          isPrivateInt,
          now,
          now
        )
        .run();
    } catch {
      return apiJson(request, env, 409, {
        ok: false,
        code: 'USERNAME_TAKEN',
        error: 'این نام کاربری قبلاً ثبت شده است'
      });
    }

    await upsertDevice(db, accountId, devMeta, now);
    const session = await issueSession(db, accountId, devMeta.deviceId, now);
    await recordSyncEvent(db, schemaInfo, {
      accountId,
      deviceId: devMeta.deviceId,
      eventType: 'account_register',
      details: `platform=${devMeta.platform}`,
      now
    });

    const accRow = await db.prepare(`SELECT * FROM accounts WHERE account_id = ?`).bind(accountId).first();
    return apiJson(request, env, 201, {
      ok: true,
      sessionToken: session.sessionToken,
      expiresAt: session.expiresAt,
      account: serializeAccount(accRow),
      device: devMeta
    });
  }

  // ==================== 3. LOGIN ====================
  if (method === 'POST' && path === '/v1/auth/login') {
    const limIp = checkBucket(authIpBuckets, `login:${clientIp}`, 20, now);
    if (!limIp.allowed) {
      return apiJson(request, env, 429, { ok: false, code: 'RATE_LIMIT', error: 'تلاش بیش از حد؛ یک دقیقه صبر کن' }, { 'Retry-After': String(limIp.retryAfterSec) });
    }
    const parsed = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    if (parsed.error) return apiJson(request, env, parsed.status || 400, { ok: false, code: parsed.error, error: parsed.message });

    const username = cleanText(parsed.data.username, 32);
    const usernameLower = username.toLowerCase();
    const authProof = cleanText(parsed.data.authProof, 256);
    if (!SAFE_USERNAME_RE.test(username) || authProof.length < 16) {
      return apiJson(request, env, 401, { ok: false, code: 'INVALID_CREDENTIALS', error: 'نام کاربری یا رمز عبور نادرست است' });
    }

    const limUsr = checkBucket(authUserBuckets, `login:${usernameLower}`, 12, now);
    if (!limUsr.allowed) {
      return apiJson(request, env, 429, { ok: false, code: 'RATE_LIMIT', error: 'تلاش‌های ناموفق زیاد؛ یک دقیقه صبر کن' }, { 'Retry-After': String(limUsr.retryAfterSec) });
    }

    const devMeta = sanitizeDeviceMeta(parsed.data);
    if (devMeta.error) {
      return apiJson(request, env, 400, { ok: false, code: 'INVALID_DEVICE', error: devMeta.error });
    }

    const accRow = await db
      .prepare(`SELECT * FROM accounts WHERE username_lower = ? AND COALESCE(is_deleted, 0) = 0`)
      .bind(usernameLower)
      .first();

    if (!accRow) {
      // Equalize verification work to reduce timing side-channel differences
      const dummySalt = (await sha256Hex(`dummy-auth:${serverPepper(env)}:${usernameLower}`)).slice(0, 32);
      const dummyVerifier = await computeAuthVerifier(env, 'acc_dummy_000000000000000000000000', dummySalt, authProof);
      constantTimeEqual(dummyVerifier, '0'.repeat(dummyVerifier.length));
      return apiJson(request, env, 401, { ok: false, code: 'INVALID_CREDENTIALS', error: 'نام کاربری یا رمز عبور نادرست است' });
    }

    const expectedVerifier = await computeAuthVerifier(env, accRow.account_id, accRow.auth_salt, authProof);
    if (!constantTimeEqual(accRow.auth_verifier, expectedVerifier)) {
      return apiJson(request, env, 401, { ok: false, code: 'INVALID_CREDENTIALS', error: 'نام کاربری یا رمز عبور نادرست است' });
    }

    await upsertDevice(db, accRow.account_id, devMeta, now);
    const session = await issueSession(db, accRow.account_id, devMeta.deviceId, now);
    await recordSyncEvent(db, schemaInfo, {
      accountId: accRow.account_id,
      deviceId: devMeta.deviceId,
      eventType: 'account_login',
      details: `platform=${devMeta.platform}`,
      now
    });

    return apiJson(request, env, 200, {
      ok: true,
      sessionToken: session.sessionToken,
      expiresAt: session.expiresAt,
      account: serializeAccount(accRow),
      device: devMeta
    });
  }

  // ==================== 4. ADMIN ONE-TIME BOOTSTRAP ====================
  if (method === 'POST' && path === '/v1/admin/bootstrap') {
    const lim = checkBucket(authIpBuckets, `admin_boot:${clientIp}`, 5, now);
    if (!lim.allowed) {
      return apiJson(request, env, 429, { ok: false, code: 'RATE_LIMIT', error: 'تعداد درخواست بیش از حد مجاز است' }, { 'Retry-After': String(lim.retryAfterSec) });
    }
    const configuredSecret = String(env.ADMIN_BOOTSTRAP_SECRET || '').trim();
    if (configuredSecret.length < 8) {
      return apiJson(request, env, 503, {
        ok: false,
        code: 'ADMIN_BOOTSTRAP_NOT_CONFIGURED',
        error: 'راه‌اندازی مدیر روی سرور فعال نشده است (ADMIN_BOOTSTRAP_SECRET تنظیم نشده)'
      });
    }

    const parsed = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    if (parsed.error) return apiJson(request, env, parsed.status || 400, { ok: false, code: parsed.error, error: parsed.message });

    const presentedSecret = String(parsed.data.bootstrapSecret || '').trim();
    const [hPresented, hExpected] = await Promise.all([
      sha256Hex(presentedSecret),
      sha256Hex(configuredSecret)
    ]);
    if (!presentedSecret || !constantTimeEqual(hPresented, hExpected)) {
      return apiJson(request, env, 403, {
        ok: false,
        code: 'INVALID_BOOTSTRAP_SECRET',
        error: 'کد راه‌اندازی مدیر نادرست است'
      });
    }

    const cryptoCheck = validateCryptoEnvelope(parsed.data, true);
    if (cryptoCheck.error) {
      return apiJson(request, env, 400, { ok: false, code: 'INVALID_CRYPTO', error: cryptoCheck.error });
    }
    const devMeta = sanitizeDeviceMeta(parsed.data);
    if (devMeta.error) {
      return apiJson(request, env, 400, { ok: false, code: 'INVALID_DEVICE', error: devMeta.error });
    }

    const existingAdmin = await db
      .prepare(`SELECT account_id, public_user_id FROM accounts WHERE username_lower = ?`)
      .bind(ADMIN_USERNAME_LOWER)
      .first();

    let accountId = existingAdmin ? existingAdmin.account_id : `acc_${randomHex(16)}`;
    const rawPublicUserId = cleanText(parsed.data.publicUserId, 48);
    let safePublicUserId = /^u_[A-Za-z0-9_-]{3,48}$/.test(rawPublicUserId) ? rawPublicUserId : '';
    if (safePublicUserId) {
      const claimed = await db
        .prepare(`SELECT account_id FROM accounts WHERE public_user_id = ? AND account_id != ? AND COALESCE(is_deleted, 0) = 0`)
        .bind(safePublicUserId, accountId)
        .first();
      if (claimed) {
        safePublicUserId = '';
      }
    }

    if (existingAdmin) {
      const authVerifier = await computeAuthVerifier(env, accountId, cryptoCheck.authSalt, cryptoCheck.authProof);
      await db
        .prepare(
          `UPDATE accounts SET
             username = 'parsa_pag',
             username_lower = 'parsa_pag',
             auth_salt = ?,
             auth_verifier = ?,
             encryption_salt = ?,
             kdf_iterations = ?,
             role = 'admin',
             wrapped_dek = ?,
             wrapped_dek_nonce = ?,
             public_user_id = CASE WHEN COALESCE(public_user_id, '') = '' THEN ? ELSE public_user_id END,
             is_deleted = 0,
             must_change_password = 1,
             updated_at = ?
           WHERE account_id = ?`
        )
        .bind(
          cryptoCheck.authSalt,
          authVerifier,
          cryptoCheck.encryptionSalt,
          cryptoCheck.kdfIterations,
          cryptoCheck.wrappedDek,
          cryptoCheck.wrappedDekNonce,
          safePublicUserId,
          now,
          accountId
        )
        .run();
      await db
        .prepare(`UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at = 0`)
        .bind(now, accountId)
        .run();
    } else {
      const authVerifier = await computeAuthVerifier(env, accountId, cryptoCheck.authSalt, cryptoCheck.authProof);
      await db
        .prepare(
          `INSERT INTO accounts (
            account_id, username, username_lower, auth_salt, auth_verifier,
            encryption_salt, kdf_iterations, role, wrapped_dek, wrapped_dek_nonce,
            public_user_id, is_deleted, must_change_password, created_at, updated_at, last_sync_at
          ) VALUES (?, 'parsa_pag', 'parsa_pag', ?, ?, ?, ?, 'admin', ?, ?, ?, 0, 1, ?, ?, 0)`
        )
        .bind(
          accountId,
          cryptoCheck.authSalt,
          authVerifier,
          cryptoCheck.encryptionSalt,
          cryptoCheck.kdfIterations,
          cryptoCheck.wrappedDek,
          cryptoCheck.wrappedDekNonce,
          safePublicUserId,
          now,
          now
        )
        .run();
    }

    await upsertDevice(db, accountId, devMeta, now);
    const session = await issueSession(db, accountId, devMeta.deviceId, now);
    await recordSyncEvent(db, schemaInfo, {
      accountId,
      deviceId: devMeta.deviceId,
      eventType: 'admin_bootstrap',
      details: 'parsa_pag initialized',
      now
    });

    const accRow = await db.prepare(`SELECT * FROM accounts WHERE account_id = ?`).bind(accountId).first();
    return apiJson(request, env, 200, {
      ok: true,
      sessionToken: session.sessionToken,
      expiresAt: session.expiresAt,
      account: serializeAccount(accRow),
      device: devMeta
    });
  }

  // ==================== 5. RECOVERY CONFIRM (WITH ADMIN TOKEN) ====================
  if (method === 'POST' && path === '/v1/auth/recovery/confirm') {
    const lim = checkBucket(authIpBuckets, `rec_conf:${clientIp}`, 10, now);
    if (!lim.allowed) {
      return apiJson(request, env, 429, { ok: false, code: 'RATE_LIMIT', error: 'تلاش بیش از حد مجاز؛ کمی صبر کن' }, { 'Retry-After': String(lim.retryAfterSec) });
    }
    const parsed = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    if (parsed.error) return apiJson(request, env, parsed.status || 400, { ok: false, code: parsed.error, error: parsed.message });

    const username = cleanText(parsed.data.username, 32);
    const usernameLower = username.toLowerCase();
    const recoveryCode = cleanText(parsed.data.recoveryCode, 40).toUpperCase();
    if (!SAFE_USERNAME_RE.test(username) || recoveryCode.length < 8) {
      return apiJson(request, env, 400, { ok: false, code: 'INVALID_RECOVERY', error: 'نام کاربری یا کد بازیابی معتبر نیست' });
    }

    const cryptoCheck = validateCryptoEnvelope(parsed.data, true);
    if (cryptoCheck.error) {
      return apiJson(request, env, 400, { ok: false, code: 'INVALID_CRYPTO', error: cryptoCheck.error });
    }
    const devMeta = sanitizeDeviceMeta(parsed.data);
    if (devMeta.error) {
      return apiJson(request, env, 400, { ok: false, code: 'INVALID_DEVICE', error: devMeta.error });
    }

    const accRow = await db
      .prepare(`SELECT * FROM accounts WHERE username_lower = ? AND COALESCE(is_deleted, 0) = 0`)
      .bind(usernameLower)
      .first();
    if (!accRow) {
      return apiJson(request, env, 401, { ok: false, code: 'INVALID_RECOVERY_CODE', error: 'کد بازیابی نامعتبر یا منقضی شده است' });
    }

    const codeHash = await sha256Hex(`${accRow.account_id}:${recoveryCode}`);
    const ticket = await db
      .prepare(
        `SELECT ticket_id, expires_at, used_at FROM recovery_tickets
         WHERE account_id = ? AND code_hash = ? AND used_at = 0 AND expires_at > ?
         ORDER BY created_at DESC LIMIT 1`
      )
      .bind(accRow.account_id, codeHash, now)
      .first();
    if (!ticket) {
      return apiJson(request, env, 401, { ok: false, code: 'INVALID_RECOVERY_CODE', error: 'کد بازیابی نامعتبر یا منقضی شده است' });
    }

    const consumeRes = await db
      .prepare(`UPDATE recovery_tickets SET used_at = ? WHERE ticket_id = ? AND used_at = 0`)
      .bind(now, ticket.ticket_id)
      .run();
    if (!consumeRes?.meta || Number(consumeRes.meta.changes || 0) !== 1) {
      return apiJson(request, env, 409, { ok: false, code: 'TICKET_ALREADY_USED', error: 'این کد قبلاً استفاده شده است' });
    }

    const newVerifier = await computeAuthVerifier(env, accRow.account_id, cryptoCheck.authSalt, cryptoCheck.authProof);
    await db
      .prepare(
        `UPDATE accounts SET
           auth_salt = ?, auth_verifier = ?, encryption_salt = ?, kdf_iterations = ?,
           wrapped_dek = ?, wrapped_dek_nonce = ?, must_change_password = 0, updated_at = ?
         WHERE account_id = ?`
      )
      .bind(
        cryptoCheck.authSalt,
        newVerifier,
        cryptoCheck.encryptionSalt,
        cryptoCheck.kdfIterations,
        cryptoCheck.wrappedDek,
        cryptoCheck.wrappedDekNonce,
        now,
        accRow.account_id
      )
      .run();

    // Revoke all old sessions after password reset
    await db
      .prepare(`UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at = 0`)
      .bind(now, accRow.account_id)
      .run();

    await upsertDevice(db, accRow.account_id, devMeta, now);
    const session = await issueSession(db, accRow.account_id, devMeta.deviceId, now);
    await recordSyncEvent(db, schemaInfo, {
      accountId: accRow.account_id,
      deviceId: devMeta.deviceId,
      eventType: 'password_recovery',
      details: 'recovery ticket redeemed',
      now
    });

    const updatedAcc = await db.prepare(`SELECT * FROM accounts WHERE account_id = ?`).bind(accRow.account_id).first();
    return apiJson(request, env, 200, {
      ok: true,
      sessionToken: session.sessionToken,
      expiresAt: session.expiresAt,
      account: serializeAccount(updatedAcc),
      device: devMeta
    });
  }

  // ==================== AUTHENTICATED ROUTES BELOW ====================
  const auth = await authenticateSession(request, db);
  if (!auth) {
    return apiJson(request, env, 401, {
      ok: false,
      code: 'UNAUTHORIZED',
      error: 'نشست کاربری معتبر نیست؛ لطفاً دوباره وارد حساب شو'
    });
  }

  // GET /v1/auth/me
  if (method === 'GET' && path === '/v1/auth/me') {
    return apiJson(request, env, 200, {
      ok: true,
      account: auth.account,
      deviceId: auth.deviceId,
      isPrimaryAdmin: isPrimaryAdminSession(auth)
    });
  }

  // POST /v1/auth/logout
  if (method === 'POST' && path === '/v1/auth/logout') {
    await db.prepare(`UPDATE sessions SET revoked_at = ? WHERE session_id = ?`).bind(now, auth.sessionId).run();
    return apiJson(request, env, 200, { ok: true });
  }

  // POST /v1/auth/privacy
  if (method === 'POST' && path === '/v1/auth/privacy') {
    const parsed = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    if (parsed.error) return apiJson(request, env, parsed.status || 400, { ok: false, code: parsed.error, error: parsed.message });
    const isPrivate = Boolean(parsed.data.isPrivate);
    await db
      .prepare(`UPDATE accounts SET is_private = ?, updated_at = ? WHERE account_id = ?`)
      .bind(isPrivate ? 1 : 0, now, auth.accountId)
      .run();
    const updated = await db.prepare(`SELECT * FROM accounts WHERE account_id = ?`).bind(auth.accountId).first();
    if (updated && updated.public_user_id) {
      if (isPrivate) {
        await db
          .prepare(
            `UPDATE daily_study_snapshots
             SET is_private = 1, study_sec = 0, studying_now = 0, studying_title = '', prev_rank = NULL, updated_at = ?
             WHERE public_user_id = ?`
          )
          .bind(now, String(updated.public_user_id))
          .run();
      } else {
        await db
          .prepare(
            `UPDATE daily_study_snapshots SET is_private = 0, updated_at = ? WHERE public_user_id = ?`
          )
          .bind(now, String(updated.public_user_id))
          .run();
      }
    }
    await recordSyncEvent(db, schemaInfo, {
      accountId: auth.accountId,
      deviceId: auth.deviceId,
      eventType: 'privacy_changed',
      details: `isPrivate=${isPrivate ? 1 : 0}`,
      now
    });
    return apiJson(request, env, 200, { ok: true, isPrivate, account: serializeAccount(updated) });
  }

  // POST /v1/auth/logout-other-devices
  if (method === 'POST' && path === '/v1/auth/logout-other-devices') {
    await db
      .prepare(`UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND session_id != ? AND revoked_at = 0`)
      .bind(now, auth.accountId, auth.sessionId)
      .run();
    await db
      .prepare(`UPDATE devices SET revoked = 1 WHERE account_id = ? AND device_id != ?`)
      .bind(auth.accountId, auth.deviceId)
      .run();
    await recordSyncEvent(db, schemaInfo, {
      accountId: auth.accountId,
      deviceId: auth.deviceId,
      eventType: 'logout_other_devices',
      now
    });
    return apiJson(request, env, 200, { ok: true });
  }

  // POST /v1/auth/username
  if (method === 'POST' && path === '/v1/auth/username') {
    const parsed = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    if (parsed.error) return apiJson(request, env, parsed.status || 400, { ok: false, code: parsed.error, error: parsed.message });

    const currentAuthProof = cleanText(parsed.data.currentAuthProof, 256);
    const expectedVerifier = await computeAuthVerifier(env, auth.accountId, auth.accountRow.auth_salt, currentAuthProof);
    if (!constantTimeEqual(auth.accountRow.auth_verifier, expectedVerifier)) {
      return apiJson(request, env, 401, { ok: false, code: 'INVALID_PASSWORD', error: 'رمز عبور فعلی نادرست است' });
    }

    if (auth.usernameLower === ADMIN_USERNAME_LOWER) {
      return apiJson(request, env, 403, {
        ok: false,
        code: 'ADMIN_USERNAME_LOCKED',
        error: 'نام کاربری مدیر اصلی قابل تغییر نیست'
      });
    }

    const newUsername = cleanText(parsed.data.newUsername, 32);
    const newLower = newUsername.toLowerCase();
    if (!SAFE_USERNAME_RE.test(newUsername)) {
      return apiJson(request, env, 400, {
        ok: false,
        code: 'INVALID_USERNAME',
        error: 'نام کاربری جدید باید ۳ تا ۳۲ کاراکتر مجاز باشد'
      });
    }
    if (newLower === ADMIN_USERNAME_LOWER) {
      return apiJson(request, env, 403, { ok: false, code: 'RESERVED_USERNAME', error: 'این نام کاربری رزرو شده است' });
    }

    const conflict = await db
      .prepare(`SELECT account_id FROM accounts WHERE username_lower = ? AND account_id != ? AND COALESCE(is_deleted, 0) = 0`)
      .bind(newLower, auth.accountId)
      .first();
    if (conflict) {
      return apiJson(request, env, 409, { ok: false, code: 'USERNAME_TAKEN', error: 'این نام کاربری قبلاً انتخاب شده است' });
    }

    await db
      .prepare(`UPDATE accounts SET username = ?, username_lower = ?, updated_at = ? WHERE account_id = ?`)
      .bind(newUsername, newLower, now, auth.accountId)
      .run();
    await recordSyncEvent(db, schemaInfo, {
      accountId: auth.accountId,
      deviceId: auth.deviceId,
      eventType: 'username_changed',
      now
    });

    const updated = await db.prepare(`SELECT * FROM accounts WHERE account_id = ?`).bind(auth.accountId).first();
    return apiJson(request, env, 200, { ok: true, account: serializeAccount(updated) });
  }

  // POST /v1/auth/password (re-auth + DEK re-wrapping preserves all E2EE data)
  if (method === 'POST' && path === '/v1/auth/password') {
    const parsed = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    if (parsed.error) return apiJson(request, env, parsed.status || 400, { ok: false, code: parsed.error, error: parsed.message });

    const currentAuthProof = cleanText(parsed.data.currentAuthProof, 256);
    const expectedVerifier = await computeAuthVerifier(env, auth.accountId, auth.accountRow.auth_salt, currentAuthProof);
    if (!constantTimeEqual(auth.accountRow.auth_verifier, expectedVerifier)) {
      return apiJson(request, env, 401, { ok: false, code: 'INVALID_PASSWORD', error: 'رمز عبور فعلی نادرست است' });
    }

    const cryptoCheck = validateCryptoEnvelope(parsed.data, true);
    if (cryptoCheck.error) {
      return apiJson(request, env, 400, { ok: false, code: 'INVALID_CRYPTO', error: cryptoCheck.error });
    }

    const newVerifier = await computeAuthVerifier(env, auth.accountId, cryptoCheck.authSalt, cryptoCheck.authProof);
    await db
      .prepare(
        `UPDATE accounts SET
           auth_salt = ?, auth_verifier = ?, encryption_salt = ?, kdf_iterations = ?,
           wrapped_dek = ?, wrapped_dek_nonce = ?, must_change_password = 0, updated_at = ?
         WHERE account_id = ?`
      )
      .bind(
        cryptoCheck.authSalt,
        newVerifier,
        cryptoCheck.encryptionSalt,
        cryptoCheck.kdfIterations,
        cryptoCheck.wrappedDek,
        cryptoCheck.wrappedDekNonce,
        now,
        auth.accountId
      )
      .run();

    if (parsed.data.revokeOtherDevices !== false) {
      await db
        .prepare(`UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND session_id != ? AND revoked_at = 0`)
        .bind(now, auth.accountId, auth.sessionId)
        .run();
    }

    await recordSyncEvent(db, schemaInfo, {
      accountId: auth.accountId,
      deviceId: auth.deviceId,
      eventType: 'password_changed',
      now
    });

    const updated = await db.prepare(`SELECT * FROM accounts WHERE account_id = ?`).bind(auth.accountId).first();
    return apiJson(request, env, 200, { ok: true, account: serializeAccount(updated) });
  }

  // ==================== DEVICES & PAIRING ====================
  if (method === 'GET' && path === '/v1/devices') {
    const res = await db
      .prepare(
        `SELECT d.device_id, d.device_name, d.platform, d.app_version, d.revoked, d.created_at, d.last_seen_at,
                EXISTS(
                  SELECT 1 FROM sessions s
                  WHERE s.account_id = d.account_id AND s.device_id = d.device_id
                    AND s.revoked_at = 0 AND s.expires_at > ?
                ) AS active_session
         FROM devices d
         WHERE d.account_id = ?
         ORDER BY d.last_seen_at DESC`
      )
      .bind(now, auth.accountId)
      .all();

    const devices = (res?.results || []).map(d => ({
      deviceId: d.device_id,
      deviceName: d.device_name || 'دستگاه',
      platform: d.platform || 'web',
      appVersion: d.app_version || '',
      revoked: Boolean(d.revoked),
      activeSession: Boolean(d.active_session),
      isCurrent: d.device_id === auth.deviceId,
      createdAt: epochMs(d.created_at),
      lastSeenAt: epochMs(d.last_seen_at)
    }));
    return apiJson(request, env, 200, { ok: true, devices });
  }

  const devRevokeMatch = path.match(/^\/v1\/devices\/([A-Za-z0-9_:-]{6,80})\/revoke$/);
  if (method === 'POST' && devRevokeMatch) {
    const targetDeviceId = devRevokeMatch[1];
    const owned = await db
      .prepare(`SELECT device_id FROM devices WHERE device_id = ? AND account_id = ?`)
      .bind(targetDeviceId, auth.accountId)
      .first();
    if (!owned) {
      return apiJson(request, env, 404, { ok: false, code: 'DEVICE_NOT_FOUND', error: 'دستگاه پیدا نشد' });
    }
    await db
      .prepare(`UPDATE devices SET revoked = 1 WHERE device_id = ? AND account_id = ?`)
      .bind(targetDeviceId, auth.accountId)
      .run();
    await db
      .prepare(`UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND device_id = ? AND revoked_at = 0`)
      .bind(now, auth.accountId, targetDeviceId)
      .run();
    await recordSyncEvent(db, schemaInfo, {
      accountId: auth.accountId,
      deviceId: auth.deviceId,
      eventType: 'device_revoked',
      details: `target=${targetDeviceId}`,
      now
    });
    return apiJson(request, env, 200, { ok: true, revokedDeviceId: targetDeviceId });
  }

  if (method === 'POST' && path === '/v1/devices/pair/create') {
    const parsed = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    if (parsed.error) return apiJson(request, env, parsed.status || 400, { ok: false, code: parsed.error, error: parsed.message });

    const encryptedDekBundle = cleanText(parsed.data.encryptedDekBundle, 2048);
    const bundleNonce = cleanText(parsed.data.bundleNonce, 128);
    const pairCode = cleanText(parsed.data.pairCode, 32).toUpperCase();
    if (encryptedDekBundle.length < 16 || bundleNonce.length < 12 || pairCode.length < 8) {
      return apiJson(request, env, 400, { ok: false, code: 'INVALID_PAIR_PAYLOAD', error: 'اطلاعات جفت‌سازی دستگاه نامعتبر است' });
    }

    const codeId = `pair_${randomHex(12)}`;
    const pairCodeHash = await sha256Hex(`pair:${pairCode}`);
    const expiresAt = now + PAIR_CODE_TTL_MS;

    if (schemaInfo?.pairPkCol === 'code_hash') {
      // Legacy D1 schema has code_hash as a NOT NULL primary key. Supply it as
      // well as the new fields added by the additive compatibility migration.
      await db
        .prepare(
          `INSERT INTO device_pair_codes (
            code_hash, code_id, account_id, device_id, pair_code_hash, encrypted_dek_bundle, bundle_nonce,
            expires_at, redeemed_at, redeemed_device_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, '', ?)`
        )
        .bind(pairCodeHash, codeId, auth.accountId, auth.deviceId, pairCodeHash, encryptedDekBundle, bundleNonce, expiresAt, now)
        .run();
    } else {
      await db
        .prepare(
          `INSERT INTO device_pair_codes (
            code_id, account_id, device_id, pair_code_hash, encrypted_dek_bundle, bundle_nonce,
            expires_at, redeemed_at, redeemed_device_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, '', ?)`
        )
        .bind(codeId, auth.accountId, auth.deviceId, pairCodeHash, encryptedDekBundle, bundleNonce, expiresAt, now)
        .run();
    }

    return apiJson(request, env, 201, { ok: true, codeId, expiresAt });
  }

  if (method === 'POST' && path === '/v1/devices/pair/redeem') {
    const parsed = await readJsonBody(request, MAX_AUTH_BODY_BYTES);
    if (parsed.error) return apiJson(request, env, parsed.status || 400, { ok: false, code: parsed.error, error: parsed.message });

    const pairCode = cleanText(parsed.data.pairCode, 32).toUpperCase();
    if (pairCode.length < 8) {
      return apiJson(request, env, 400, { ok: false, code: 'INVALID_PAIR_CODE', error: 'کد جفت‌سازی نامعتبر است' });
    }
    const pairCodeHash = await sha256Hex(`pair:${pairCode}`);
    const row = await db
      .prepare(
        `SELECT code_id, encrypted_dek_bundle, bundle_nonce, expires_at
         FROM device_pair_codes
         WHERE account_id = ? AND pair_code_hash = ? AND redeemed_at = 0 AND expires_at > ?
         ORDER BY created_at DESC LIMIT 1`
      )
      .bind(auth.accountId, pairCodeHash, now)
      .first();

    if (!row) {
      return apiJson(request, env, 404, { ok: false, code: 'PAIR_CODE_NOT_FOUND', error: 'کد جفت‌سازی نامعتبر یا منقضی شده است' });
    }

    const mark = await db
      .prepare(`UPDATE device_pair_codes SET redeemed_at = ?, redeemed_device_id = ? WHERE code_id = ? AND redeemed_at = 0`)
      .bind(now, auth.deviceId, row.code_id)
      .run();
    if (!mark?.meta || Number(mark.meta.changes || 0) !== 1) {
      return apiJson(request, env, 409, { ok: false, code: 'PAIR_CODE_USED', error: 'این کد جفت‌سازی قبلاً استفاده شده است' });
    }

    return apiJson(request, env, 200, {
      ok: true,
      encryptedDekBundle: row.encrypted_dek_bundle,
      bundleNonce: row.bundle_nonce
    });
  }

  // ==================== ENCRYPTED E2EE SYNC DOCUMENTS ====================
  const docMatch = path.match(/^\/v1\/sync\/documents\/([A-Za-z0-9_-]{2,32})$/);
  if (docMatch) {
    const docId = docMatch[1];
    if (!SAFE_DOC_ID_RE.test(docId)) {
      return apiJson(request, env, 400, { ok: false, code: 'INVALID_DOC_ID', error: 'شناسه سند نامعتبر است' });
    }

    const useBackupTable = docId === 'backup_pre_merge' || (!schemaInfo.syncSupportsMultiDocs && docId !== 'main');

    if (method === 'GET') {
      if (useBackupTable) {
        const bRow = await db
          .prepare(
            `SELECT backup_id, doc_id, ciphertext, nonce, source_revision, updated_by_device, created_at
             FROM sync_backup_snapshots
             WHERE account_id = ? AND doc_id = ?
             ORDER BY created_at DESC LIMIT 1`
          )
          .bind(auth.accountId, docId)
          .first();
        if (!bRow) {
          return apiJson(request, env, 200, { ok: true, exists: false, docId, revision: 0 });
        }
        return apiJson(request, env, 200, {
          ok: true,
          exists: true,
          docId,
          revision: Number(bRow.source_revision || 1),
          ciphertext: bRow.ciphertext,
          nonce: bRow.nonce,
          updatedByDevice: bRow.updated_by_device || '',
          updatedAt: epochMs(bRow.created_at)
        });
      }

      const row = schemaInfo.syncSupportsMultiDocs
        ? await db
            .prepare(`SELECT doc_id, ciphertext, nonce, revision, payload_hash, updated_by_device, updated_at FROM sync_documents WHERE account_id = ? AND doc_id = ?`)
            .bind(auth.accountId, docId)
            .first()
        : await db
            .prepare(`SELECT ciphertext, nonce, revision, payload_hash, updated_by_device, updated_at FROM sync_documents WHERE account_id = ?`)
            .bind(auth.accountId)
            .first();

      if (!row) {
        return apiJson(request, env, 200, { ok: true, exists: false, docId, revision: 0 });
      }
      return apiJson(request, env, 200, {
        ok: true,
        exists: true,
        docId,
        revision: Number(row.revision || 0),
        ciphertext: row.ciphertext,
        nonce: row.nonce,
        payloadHash: row.payload_hash || '',
        updatedByDevice: row.updated_by_device || '',
        updatedAt: epochMs(row.updated_at)
      });
    }

    if (method === 'PUT') {
      const lim = checkBucket(syncAccountBuckets, `sync:${auth.accountId}`, 30, now);
      if (!lim.allowed) {
        return apiJson(request, env, 429, { ok: false, code: 'RATE_LIMIT', error: 'تعداد درخواست همگام‌سازی زیاد است' }, { 'Retry-After': String(lim.retryAfterSec) });
      }

      const parsed = await readJsonBody(request, MAX_SYNC_BODY_BYTES);
      if (parsed.error) return apiJson(request, env, parsed.status || 400, { ok: false, code: parsed.error, error: parsed.message });

      const ciphertext = String(parsed.data.ciphertext || '').trim();
      const nonce = cleanText(parsed.data.nonce, 128);
      const payloadHash = cleanText(parsed.data.payloadHash, 128);
      const baseRevision = Number(parsed.data.baseRevision ?? 0);

      if (ciphertext.length < 16 || nonce.length < 12) {
        return apiJson(request, env, 400, { ok: false, code: 'INVALID_CIPHERTEXT', error: 'داده رمزنگاری‌شده نامعتبر است' });
      }
      if (!Number.isInteger(baseRevision) || baseRevision < 0) {
        return apiJson(request, env, 400, { ok: false, code: 'INVALID_REVISION', error: 'شماره نسخه سند نامعتبر است' });
      }

      if (useBackupTable) {
        const backupId = `bkp_${randomHex(12)}`;
        await db
          .prepare(
            `INSERT INTO sync_backup_snapshots (backup_id, account_id, doc_id, ciphertext, nonce, source_revision, updated_by_device, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(backupId, auth.accountId, docId, ciphertext, nonce, baseRevision, auth.deviceId, now)
          .run();
        await recordSyncEvent(db, schemaInfo, {
          accountId: auth.accountId,
          deviceId: auth.deviceId,
          docId,
          revision: baseRevision,
          eventType: 'backup_snapshot',
          now
        });
        return apiJson(request, env, 200, { ok: true, docId, backupId, updatedAt: now });
      }

      const existing = schemaInfo.syncSupportsMultiDocs
        ? await db
            .prepare(`SELECT revision, ciphertext, nonce, payload_hash, updated_by_device, updated_at FROM sync_documents WHERE account_id = ? AND doc_id = ?`)
            .bind(auth.accountId, docId)
            .first()
        : await db
            .prepare(`SELECT revision, ciphertext, nonce, payload_hash, updated_by_device, updated_at FROM sync_documents WHERE account_id = ?`)
            .bind(auth.accountId)
            .first();

      if (!existing) {
        if (baseRevision !== 0) {
          return apiJson(request, env, 409, {
            ok: false,
            code: 'REVISION_CONFLICT',
            error: 'وضعیت سند ابری تغییر کرده است',
            serverRevision: 0,
            exists: false
          });
        }
        try {
          await db
            .prepare(
              `INSERT INTO sync_documents (account_id, doc_id, ciphertext, nonce, revision, payload_hash, updated_by_device, updated_at)
               VALUES (?, ?, ?, ?, 1, ?, ?, ?)`
            )
            .bind(auth.accountId, docId, ciphertext, nonce, payloadHash, auth.deviceId, now)
            .run();
        } catch {
          const latest = schemaInfo.syncSupportsMultiDocs
            ? await db
                .prepare(`SELECT revision, ciphertext, nonce, payload_hash, updated_by_device, updated_at FROM sync_documents WHERE account_id = ? AND doc_id = ?`)
                .bind(auth.accountId, docId)
                .first()
            : await db
                .prepare(`SELECT revision, ciphertext, nonce, payload_hash, updated_by_device, updated_at FROM sync_documents WHERE account_id = ?`)
                .bind(auth.accountId)
                .first();
          return apiJson(request, env, 409, {
            ok: false,
            code: 'REVISION_CONFLICT',
            error: 'تداخل هم‌زمان در ثبت داده‌های ابری',
            exists: Boolean(latest),
            serverRevision: Number(latest?.revision || 0),
            ciphertext: latest?.ciphertext || '',
            nonce: latest?.nonce || '',
            updatedByDevice: latest?.updated_by_device || '',
            updatedAt: epochMs(latest?.updated_at)
          });
        }

        await db.prepare(`UPDATE accounts SET last_sync_at = ?, updated_at = ? WHERE account_id = ?`).bind(now, now, auth.accountId).run();
        await recordSyncEvent(db, schemaInfo, {
          accountId: auth.accountId,
          deviceId: auth.deviceId,
          docId,
          revision: 1,
          eventType: 'sync_create',
          now
        });
        return apiJson(request, env, 200, { ok: true, docId, revision: 1, updatedAt: now });
      }

      const curRev = Number(existing.revision || 0);
      if (baseRevision !== curRev) {
        return apiJson(request, env, 409, {
          ok: false,
          code: 'REVISION_CONFLICT',
          error: 'نسخه جدیدتری در ابر وجود دارد؛ ادغام امن انجام می‌شود',
          exists: true,
          serverRevision: curRev,
          ciphertext: existing.ciphertext,
          nonce: existing.nonce,
          payloadHash: existing.payload_hash || '',
          updatedByDevice: existing.updated_by_device || '',
          updatedAt: epochMs(existing.updated_at)
        });
      }

      const upd = schemaInfo.syncSupportsMultiDocs
        ? await db
            .prepare(
              `UPDATE sync_documents
               SET ciphertext = ?, nonce = ?, revision = revision + 1, payload_hash = ?, updated_by_device = ?, updated_at = ?
               WHERE account_id = ? AND doc_id = ? AND revision = ?`
            )
            .bind(ciphertext, nonce, payloadHash, auth.deviceId, now, auth.accountId, docId, curRev)
            .run()
        : await db
            .prepare(
              `UPDATE sync_documents
               SET doc_id = ?, ciphertext = ?, nonce = ?, revision = revision + 1, payload_hash = ?, updated_by_device = ?, updated_at = ?
               WHERE account_id = ? AND revision = ?`
            )
            .bind(docId, ciphertext, nonce, payloadHash, auth.deviceId, now, auth.accountId, curRev)
            .run();

      if (!upd?.meta || Number(upd.meta.changes || 0) !== 1) {
        const latest = schemaInfo.syncSupportsMultiDocs
          ? await db
              .prepare(`SELECT revision, ciphertext, nonce, payload_hash, updated_by_device, updated_at FROM sync_documents WHERE account_id = ? AND doc_id = ?`)
              .bind(auth.accountId, docId)
              .first()
          : await db
              .prepare(`SELECT revision, ciphertext, nonce, payload_hash, updated_by_device, updated_at FROM sync_documents WHERE account_id = ?`)
              .bind(auth.accountId)
              .first();
        return apiJson(request, env, 409, {
          ok: false,
          code: 'REVISION_CONFLICT',
          error: 'تداخل هم‌زمان در همگام‌سازی؛ نسخه جدیدتر دریافت شد',
          exists: Boolean(latest),
          serverRevision: Number(latest?.revision || curRev),
          ciphertext: latest?.ciphertext || '',
          nonce: latest?.nonce || '',
          payloadHash: latest?.payload_hash || '',
          updatedByDevice: latest?.updated_by_device || '',
          updatedAt: epochMs(latest?.updated_at)
        });
      }

      const nextRev = curRev + 1;
      await db.prepare(`UPDATE accounts SET last_sync_at = ?, updated_at = ? WHERE account_id = ?`).bind(now, now, auth.accountId).run();
      await recordSyncEvent(db, schemaInfo, {
        accountId: auth.accountId,
        deviceId: auth.deviceId,
        docId,
        revision: nextRev,
        eventType: 'sync_update',
        now
      });
      return apiJson(request, env, 200, { ok: true, docId, revision: nextRev, updatedAt: now });
    }
  }

  // ==================== ENCRYPTED E2EE SYNC MEDIA BLOBS (PRIVATE PER ACCOUNT) ====================
  const mediaMatch = path.match(/^\/v1\/sync\/media\/([A-Za-z0-9_-]{4,70})$/);
  if (mediaMatch) {
    const mediaId = mediaMatch[1];
    if (!SAFE_MEDIA_ID_RE.test(mediaId)) {
      return apiJson(request, env, 400, { ok: false, code: 'INVALID_MEDIA_ID', error: 'شناسه تصویر نامعتبر است' });
    }

    if (method === 'GET') {
      const row = await db
        .prepare(
          `SELECT media_id, ciphertext, nonce, payload_hash, updated_by_device, updated_at
           FROM sync_media
           WHERE account_id = ? AND media_id = ?`
        )
        .bind(auth.accountId, mediaId)
        .first();
      if (!row) {
        return apiJson(request, env, 404, { ok: false, code: 'MEDIA_NOT_FOUND', error: 'تصویر یافت نشد' });
      }
      return apiJson(request, env, 200, {
        ok: true,
        mediaId: row.media_id,
        ciphertext: row.ciphertext,
        nonce: row.nonce,
        payloadHash: row.payload_hash || '',
        updatedByDevice: row.updated_by_device || '',
        updatedAt: epochMs(row.updated_at)
      });
    }

    if (method === 'PUT') {
      const lim = checkBucket(syncAccountBuckets, `media:${auth.accountId}`, 40, now);
      if (!lim.allowed) {
        return apiJson(request, env, 429, { ok: false, code: 'RATE_LIMIT', error: 'تعداد درخواست بارگذاری تصویر زیاد است' }, { 'Retry-After': String(lim.retryAfterSec) });
      }
      const parsed = await readJsonBody(request, MAX_SYNC_BODY_BYTES);
      if (parsed.error) return apiJson(request, env, parsed.status || 400, { ok: false, code: parsed.error, error: parsed.message });

      const ciphertext = String(parsed.data.ciphertext || '').trim();
      const nonce = cleanText(parsed.data.nonce, 128);
      const payloadHash = cleanText(parsed.data.payloadHash, 128);
      if (ciphertext.length < 16 || nonce.length < 12) {
        return apiJson(request, env, 400, { ok: false, code: 'INVALID_CIPHERTEXT', error: 'داده رمزنگاری‌شده تصویر نامعتبر است' });
      }
      await db
        .prepare(
          `INSERT INTO sync_media (account_id, media_id, ciphertext, nonce, payload_hash, updated_by_device, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(account_id, media_id) DO UPDATE SET
             ciphertext = excluded.ciphertext,
             nonce = excluded.nonce,
             payload_hash = excluded.payload_hash,
             updated_by_device = excluded.updated_by_device,
             updated_at = excluded.updated_at`
        )
        .bind(auth.accountId, mediaId, ciphertext, nonce, payloadHash, auth.deviceId, now)
        .run();
      return apiJson(request, env, 200, { ok: true, mediaId, updatedAt: now });
    }

    if (method === 'DELETE') {
      await db
        .prepare(`DELETE FROM sync_media WHERE account_id = ? AND media_id = ?`)
        .bind(auth.accountId, mediaId)
        .run();
      return apiJson(request, env, 200, { ok: true, mediaId, deleted: true });
    }
  }

  // ==================== PRIMARY ADMIN PANEL ROUTES (parsa_pag ONLY) ====================
  if (path.startsWith('/v1/admin/')) {
    if (!isPrimaryAdminSession(auth)) {
      return apiJson(request, env, 403, {
        ok: false,
        code: 'ADMIN_REQUIRED',
        error: 'فقط مدیر اصلی سیستم (parsa_pag) به این بخش دسترسی دارد'
      });
    }

    // GET /v1/admin/accounts?q=...
    if (method === 'GET' && path === '/v1/admin/accounts') {
      const q = cleanText(url.searchParams.get('q') || '', 64).toLowerCase();
      const rowsRes = q
        ? await db
            .prepare(
              `SELECT a.account_id, a.username, a.username_lower, a.role, a.public_user_id,
                      a.is_private, a.must_change_password, a.created_at, a.updated_at, a.last_sync_at,
                      (SELECT COUNT(*) FROM devices d WHERE d.account_id = a.account_id AND d.revoked = 0) AS device_count,
                      (SELECT COUNT(*) FROM sessions s WHERE s.account_id = a.account_id AND s.revoked_at = 0 AND s.expires_at > ?) AS active_sessions
               FROM accounts a
               WHERE COALESCE(a.is_deleted, 0) = 0
                 AND (a.username_lower LIKE ? OR a.account_id LIKE ? OR a.public_user_id LIKE ?)
               ORDER BY a.created_at DESC
               LIMIT 200`
            )
            .bind(now, `%${q}%`, `%${q}%`, `%${q}%`)
            .all()
        : await db
            .prepare(
              `SELECT a.account_id, a.username, a.username_lower, a.role, a.public_user_id,
                      a.is_private, a.must_change_password, a.created_at, a.updated_at, a.last_sync_at,
                      (SELECT COUNT(*) FROM devices d WHERE d.account_id = a.account_id AND d.revoked = 0) AS device_count,
                      (SELECT COUNT(*) FROM sessions s WHERE s.account_id = a.account_id AND s.revoked_at = 0 AND s.expires_at > ?) AS active_sessions
               FROM accounts a
               WHERE COALESCE(a.is_deleted, 0) = 0
               ORDER BY a.created_at DESC
               LIMIT 200`
            )
            .bind(now)
            .all();

      const accounts = (rowsRes?.results || []).map(a => ({
        accountId: a.account_id,
        username: a.username,
        role: String(a.username_lower || '') === ADMIN_USERNAME_LOWER && a.role === 'admin' ? 'admin' : 'user',
        publicUserId: a.public_user_id || '',
        isPrivate: Boolean(a.is_private),
        mustChangePassword: Boolean(a.must_change_password),
        deviceCount: Number(a.device_count || 0),
        activeSessions: Number(a.active_sessions || 0),
        createdAt: epochMs(a.created_at),
        updatedAt: epochMs(a.updated_at),
        lastSyncAt: epochMs(a.last_sync_at)
      }));
      return apiJson(request, env, 200, { ok: true, count: accounts.length, accounts });
    }

    const adminAccMatch = path.match(/^\/v1\/admin\/accounts\/(acc_[A-Za-z0-9_-]{6,64})$/);
    if (method === 'DELETE' && adminAccMatch) {
      const targetId = adminAccMatch[1];
      const target = await db
        .prepare(`SELECT account_id, username_lower, role FROM accounts WHERE account_id = ? AND COALESCE(is_deleted, 0) = 0`)
        .bind(targetId)
        .first();
      if (!target) {
        return apiJson(request, env, 404, { ok: false, code: 'ACCOUNT_NOT_FOUND', error: 'حساب کاربری پیدا نشد' });
      }
      if (String(target.username_lower || '').toLowerCase() === ADMIN_USERNAME_LOWER || targetId === auth.accountId) {
        return apiJson(request, env, 400, {
          ok: false,
          code: 'CANNOT_DELETE_PRIMARY_ADMIN',
          error: 'امکان حذف حساب مدیر اصلی (parsa_pag) وجود ندارد'
        });
      }

      await db.prepare(`UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at = 0`).bind(now, targetId).run();
      await db.prepare(`DELETE FROM devices WHERE account_id = ?`).bind(targetId).run();
      await db.prepare(`DELETE FROM device_pair_codes WHERE account_id = ?`).bind(targetId).run();
      await db.prepare(`DELETE FROM recovery_tickets WHERE account_id = ?`).bind(targetId).run();
      await db.prepare(`DELETE FROM sync_documents WHERE account_id = ?`).bind(targetId).run();
      await db.prepare(`DELETE FROM sync_media WHERE account_id = ?`).bind(targetId).run();
      await db.prepare(`DELETE FROM sync_backup_snapshots WHERE account_id = ?`).bind(targetId).run();
      await db
        .prepare(
          `UPDATE accounts SET
             is_deleted = 1,
             username_lower = NULL,
             auth_verifier = '',
             wrapped_dek = '',
             wrapped_dek_nonce = '',
             public_user_id = '',
             updated_at = ?
           WHERE account_id = ?`
        )
        .bind(now, targetId)
        .run();

      await recordSyncEvent(db, schemaInfo, {
        accountId: auth.accountId,
        deviceId: auth.deviceId,
        eventType: 'admin_delete_account',
        details: `deleted=${targetId}`,
        now
      });
      return apiJson(request, env, 200, { ok: true, deletedAccountId: targetId });
    }

    const adminRevokeMatch = path.match(/^\/v1\/admin\/accounts\/(acc_[A-Za-z0-9_-]{6,64})\/revoke-devices$/);
    if (method === 'POST' && adminRevokeMatch) {
      const targetId = adminRevokeMatch[1];
      const target = await db
        .prepare(`SELECT account_id FROM accounts WHERE account_id = ? AND COALESCE(is_deleted, 0) = 0`)
        .bind(targetId)
        .first();
      if (!target) {
        return apiJson(request, env, 404, { ok: false, code: 'ACCOUNT_NOT_FOUND', error: 'حساب کاربری پیدا نشد' });
      }
      if (targetId === auth.accountId) {
        await db
          .prepare(`UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND session_id != ? AND revoked_at = 0`)
          .bind(now, targetId, auth.sessionId)
          .run();
        await db
          .prepare(`UPDATE devices SET revoked = 1 WHERE account_id = ? AND device_id != ?`)
          .bind(targetId, auth.deviceId)
          .run();
      } else {
        await db
          .prepare(`UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at = 0`)
          .bind(now, targetId)
          .run();
        await db
          .prepare(`UPDATE devices SET revoked = 1 WHERE account_id = ?`)
          .bind(targetId)
          .run();
      }
      await recordSyncEvent(db, schemaInfo, {
        accountId: auth.accountId,
        deviceId: auth.deviceId,
        eventType: 'admin_revoke_devices',
        details: `target=${targetId}`,
        now
      });
      return apiJson(request, env, 200, { ok: true, targetAccountId: targetId });
    }

    const adminResetMatch = path.match(/^\/v1\/admin\/accounts\/(acc_[A-Za-z0-9_-]{6,64})\/reset-token$/);
    if (method === 'POST' && adminResetMatch) {
      const targetId = adminResetMatch[1];
      const target = await db
        .prepare(`SELECT account_id, username FROM accounts WHERE account_id = ? AND COALESCE(is_deleted, 0) = 0`)
        .bind(targetId)
        .first();
      if (!target) {
        return apiJson(request, env, 404, { ok: false, code: 'ACCOUNT_NOT_FOUND', error: 'حساب کاربری پیدا نشد' });
      }

      const recoveryCode = randomHumanCode();
      const codeHash = await sha256Hex(`${targetId}:${recoveryCode}`);
      const ticketId = `rec_${randomHex(12)}`;
      const expiresAt = now + RECOVERY_CODE_TTL_MS;

      await db
        .prepare(`UPDATE recovery_tickets SET used_at = ? WHERE account_id = ? AND used_at = 0`)
        .bind(now, targetId)
        .run();
      await db
        .prepare(
          `INSERT INTO recovery_tickets (ticket_id, account_id, code_hash, issued_by, expires_at, used_at, created_at)
           VALUES (?, ?, ?, ?, ?, 0, ?)`
        )
        .bind(ticketId, targetId, codeHash, auth.accountId, expiresAt, now)
        .run();

      await recordSyncEvent(db, schemaInfo, {
        accountId: auth.accountId,
        deviceId: auth.deviceId,
        eventType: 'admin_issue_reset_token',
        details: `target=${targetId}`,
        now
      });

      return apiJson(request, env, 200, {
        ok: true,
        targetAccountId: targetId,
        username: target.username,
        recoveryCode,
        expiresAt
      });
    }
  }

  return null;
}
