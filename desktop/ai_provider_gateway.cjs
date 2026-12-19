'use strict';

/**
 * Trusted main-process HTTPS gateway for Smart AI Assistant on Electron Desktop.
 *
 * Security boundaries:
 *  - Reads API keys strictly via `aiStore.readApiKeyForMainProcessOnly(providerId)`.
 *  - Never exposes raw API keys or Authorization headers to the renderer process.
 *  - Enforces HTTPS, rejects credentials in URLs, blocks loopback/private/link-local
 *    addresses (literal + DNS check), and disables automatic HTTP redirects.
 *  - Supports AbortController cancellation, timeouts, bounded bodies, and SSE streaming.
 */

const dns = require('node:dns').promises;
const https = require('node:https');
const net = require('node:net');

const SAFE_PROVIDER_RE = /^[a-z0-9_-]{2,32}$/;
const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9_.-]{3,80}$/;
const SAFE_PATH_RE = /^\/[A-Za-z0-9._~:/@!$&'()*+,;=%-]{0,160}(?:\?[A-Za-z0-9._~=&-]{1,80})?$/;
const FORBIDDEN_PATH_QUERY_RE = /(?:\?|&)(?:key|api_key|apikey|token|access_token)=/i;
const ALLOWED_EXTRA_HEADERS = new Set([
  'http-referer',
  'x-title',
  'anthropic-version',
  'openai-organization',
  'openai-project'
]);
const BEARER_REDACT_RE = /(bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi;
const X_GOOG_KEY_REDACT_RE = /(x-goog-api-key\s*[:=]\s*)[A-Za-z0-9._~+/-]{8,}/gi;
const KEY_REDACT_RE = /(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{16,}|ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})/g;

const DEFAULT_TIMEOUT_MS = 30000;
const MIN_TIMEOUT_MS = 3000;
const MAX_TIMEOUT_MS = 120000;
const MAX_BODY_CHARS = 512000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function normalizeHost(rawHost) {
  return String(rawHost || '')
    .toLowerCase()
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
}

function isBlockedIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isBlockedIp(addr) {
  if (!addr || typeof addr !== 'string') return true;
  const clean = normalizeHost(addr);
  const fam = net.isIP(clean);
  if (fam === 4) return isBlockedIpv4(clean);
  if (fam === 6) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('ff')) return true;
    const mappedMatch = clean.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mappedMatch) return isBlockedIpv4(mappedMatch[1]);
    if (clean.startsWith('::ffff:')) return true;
    return false;
  }
  return false;
}

function isBlockedHostname(rawHost) {
  const hostLower = normalizeHost(rawHost);
  if (!hostLower) return true;
  if (
    hostLower === 'localhost' ||
    hostLower === '0.0.0.0' ||
    hostLower === '::' ||
    hostLower === '::1' ||
    hostLower === '169.254.169.254' ||
    hostLower.endsWith('.localhost') ||
    hostLower.endsWith('.local') ||
    hostLower.endsWith('.internal')
  ) {
    return true;
  }
  if (net.isIP(hostLower)) {
    return isBlockedIp(hostLower);
  }
  return false;
}

function createPinnedLookup(lookupFn) {
  const resolver = typeof lookupFn === 'function' ? lookupFn : dns.lookup;
  return function pinnedLookup(hostname, options, callback) {
    const cb = typeof options === 'function' ? options : callback;
    const wantsAll = Boolean(options && typeof options === 'object' && options.all);
    const cleanHost = normalizeHost(hostname);
    if (isBlockedHostname(cleanHost)) {
      const blockedErr = new Error('PRIVATE_HOST_BLOCKED');
      blockedErr.code = 'PRIVATE_HOST_BLOCKED';
      cb(blockedErr);
      return;
    }
    Promise.resolve()
      .then(() => resolver(cleanHost, { all: true }))
      .then(results => {
        if (!Array.isArray(results) || results.length === 0) {
          const emptyErr = new Error('Endpoint host could not be resolved');
          emptyErr.code = 'ENOTFOUND';
          cb(emptyErr);
          return;
        }
        const safe = [];
        for (const entry of results) {
          if (!entry || !entry.address || isBlockedIp(entry.address)) {
            const blockedErr = new Error('PRIVATE_HOST_BLOCKED');
            blockedErr.code = 'PRIVATE_HOST_BLOCKED';
            cb(blockedErr);
            return;
          }
          const fam = entry.family || net.isIP(entry.address) || 4;
          safe.push({ address: entry.address, family: fam });
        }
        if (wantsAll) {
          cb(null, safe);
        } else {
          cb(null, safe[0].address, safe[0].family);
        }
      })
      .catch(err => cb(err));
  };
}

async function validateEndpointUrl(rawBaseUrl, rawPath, resolveDns = true, lookupFn = dns.lookup) {
  if (typeof rawBaseUrl !== 'string' || !rawBaseUrl.trim()) {
    return { ok: false, code: 'INVALID_ENDPOINT', error: 'Endpoint URL is required' };
  }
  const pathStr = (typeof rawPath === 'string' && rawPath.trim()) ? rawPath.trim() : '';
  if (pathStr && (!SAFE_PATH_RE.test(pathStr) || pathStr.includes('..') || pathStr.includes('//') || FORBIDDEN_PATH_QUERY_RE.test(pathStr))) {
    return { ok: false, code: 'INVALID_ENDPOINT', error: 'Endpoint path is invalid' };
  }

  let parsed;
  try {
    parsed = new URL(rawBaseUrl.trim());
  } catch {
    return { ok: false, code: 'INVALID_ENDPOINT', error: 'Malformed endpoint URL' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, code: 'HTTPS_REQUIRED', error: 'Only HTTPS provider endpoints are allowed' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, code: 'INVALID_ENDPOINT', error: 'Credentials inside endpoint URL are not allowed' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, code: 'INVALID_ENDPOINT', error: 'Base URL must not contain query parameters or fragments' };
  }

  const hostLower = normalizeHost(parsed.hostname);
  if (!hostLower || isBlockedHostname(hostLower)) {
    return { ok: false, code: 'PRIVATE_HOST_BLOCKED', error: 'Local, loopback, or private network endpoints are blocked' };
  }

  if (resolveDns && !net.isIP(hostLower)) {
    try {
      const results = await lookupFn(hostLower, { all: true });
      if (!Array.isArray(results) || results.length === 0) {
        return { ok: false, code: 'INVALID_ENDPOINT', error: 'Endpoint host could not be resolved' };
      }
      for (const entry of results) {
        if (!entry || isBlockedIp(entry.address)) {
          return { ok: false, code: 'PRIVATE_HOST_BLOCKED', error: 'Endpoint resolves to a private or restricted IP address' };
        }
      }
    } catch {
      return { ok: false, code: 'NETWORK_UNAVAILABLE', error: 'Unable to resolve provider host' };
    }
  }

  const basePath = parsed.pathname.replace(/\/+$/, '');
  const portPart = (!parsed.port || parsed.port === '443') ? '' : `:${parsed.port}`;
  const hostFormatted = hostLower.includes(':') ? `[${hostLower}]` : hostLower;
  const normalizedUrl = `https://${hostFormatted}${portPart}${basePath}${pathStr}`;
  return { ok: true, normalizedUrl, host: hostLower };
}

/**
 * Redacts secrets WITHOUT truncating length.
 * Used for SSE streaming chunks so long valid JSON/Persian deltas stay intact.
 */
function redactSecretsUnlimited(text, rawKey) {
  let out = String(text == null ? '' : text);
  if (rawKey && rawKey.length >= 4) {
    out = out.split(rawKey).join('[REDACTED]');
  }
  out = out.replace(BEARER_REDACT_RE, '$1[REDACTED]');
  out = out.replace(X_GOOG_KEY_REDACT_RE, '$1[REDACTED]');
  out = out.replace(KEY_REDACT_RE, '[REDACTED]');
  return out;
}

/**
 * Redacts secrets AND truncates to 600 chars for error messages/diagnostic bodies.
 */
function redactSecrets(text, rawKey) {
  const out = redactSecretsUnlimited(text, rawKey);
  if (out.length > 600) return out.slice(0, 600);
  return out;
}

function clampTimeout(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.round(n)));
}

function executePinnedHttpsRequest({
  url,
  method,
  headers,
  bodyJson,
  stream,
  rawKey,
  requestId,
  timeoutMs,
  signal,
  resolveDns,
  lookupFn,
  httpsRequestFn,
  emitEvent
}) {
  const reqImpl = httpsRequestFn || https.request;
  const parsed = new URL(url);
  const hostClean = normalizeHost(parsed.hostname);
  const reqHeaders = Object.assign({}, headers);
  const bodyBuf = (method === 'POST' && bodyJson) ? Buffer.from(bodyJson, 'utf8') : null;
  if (bodyBuf) {
    reqHeaders['Content-Length'] = String(bodyBuf.length);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let activeRes = null;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      if (err) reject(err);
      else resolve(val);
    };

    const reqOpts = {
      protocol: 'https:',
      hostname: hostClean,
      port: parsed.port ? Number(parsed.port) : 443,
      path: parsed.pathname + parsed.search,
      method,
      headers: reqHeaders,
      timeout: timeoutMs,
      rejectUnauthorized: true,
      servername: net.isIP(hostClean) ? undefined : hostClean
    };
    if (resolveDns && !net.isIP(hostClean)) {
      reqOpts.lookup = createPinnedLookup(lookupFn);
    }

    const req = reqImpl(reqOpts, res => {
      activeRes = res;
      const status = Number(res && res.statusCode) || 0;
      const resHeaders = (res && res.headers) || {};
      const contentType = String(resHeaders['content-type'] || '');
      const retryAfter = String(resHeaders['retry-after'] || '');

      if (status >= 300 && status < 400) {
        try { res.destroy(); } catch { /* ignore */ }
        finish(null, {
          ok: false,
          requestId,
          status,
          code: 'INVALID_ENDPOINT',
          retryAfter,
          contentType,
          streamed: false,
          body: '{"error":{"message":"Redirects are blocked for authenticated AI requests"}}'
        });
        return;
      }

      const isSse = stream && status >= 200 && status < 300 &&
        contentType.toLowerCase().includes('text/event-stream') &&
        typeof emitEvent === 'function';

      let totalBytes = 0;
      if (isSse) {
        const decoder = new TextDecoder('utf-8');
        let lineBuf = '';
        res.on('data', chunk => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes > MAX_RESPONSE_BYTES) {
            try { res.destroy(); } catch { /* ignore */ }
            const err = new Error('RESPONSE_TOO_LARGE');
            err.code = 'RESPONSE_TOO_LARGE';
            finish(err);
            return;
          }
          lineBuf += decoder.decode(buf, { stream: true });
          const lines = lineBuf.split(/\r?\n/);
          lineBuf = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith(':') || !trimmed.startsWith('data:')) continue;
            const data = redactSecretsUnlimited(trimmed.slice(5).trim(), rawKey);
            emitEvent({ type: 'chunk', requestId, data });
          }
        });
        res.on('end', () => {
          if (settled) return;
          const rem = (lineBuf + decoder.decode()).trim();
          if (rem && rem.startsWith('data:')) {
            emitEvent({ type: 'chunk', requestId, data: redactSecretsUnlimited(rem.slice(5).trim(), rawKey) });
          }
          finish(null, { ok: true, requestId, status, contentType, retryAfter, streamed: true, body: '' });
        });
        res.on('error', err => finish(err));
        return;
      }

      const chunks = [];
      res.on('data', chunk => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          try { res.destroy(); } catch { /* ignore */ }
          const err = new Error('RESPONSE_TOO_LARGE');
          err.code = 'RESPONSE_TOO_LARGE';
          finish(err);
          return;
        }
        chunks.push(buf);
      });
      res.on('end', () => {
        if (settled) return;
        const rawText = Buffer.concat(chunks).toString('utf8');
        const ok = status >= 200 && status < 300;
        finish(null, {
          ok,
          requestId,
          status,
          contentType,
          retryAfter,
          streamed: false,
          body: ok ? rawText : redactSecrets(rawText, rawKey)
        });
      });
      res.on('error', err => finish(err));
    });

    const onAbort = () => {
      try { if (activeRes) activeRes.destroy(); } catch { /* ignore */ }
      try { req.destroy(); } catch { /* ignore */ }
      const abortErr = new Error('Request cancelled');
      abortErr.name = 'AbortError';
      finish(abortErr);
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    req.on('timeout', () => {
      const timeoutErr = new Error('Request timed out');
      timeoutErr.code = 'ETIMEDOUT';
      try { req.destroy(timeoutErr); } catch { /* ignore */ }
      finish(timeoutErr);
    });
    req.on('error', err => finish(err));

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function createDesktopAiHttpGateway(options) {
  const opts = options || {};
  const aiStore = opts.aiStore;
  const fetchFn = opts.fetchFn || null;
  const httpsRequestFn = opts.httpsRequestFn || null;
  const resolveDns = opts.resolveDns !== false;
  const lookupFn = opts.lookupFn || dns.lookup;
  const activeControllers = new Map();

  function cancel(requestId) {
    if (typeof requestId !== 'string' || !SAFE_REQUEST_ID_RE.test(requestId)) {
      return { ok: false, cancelled: false };
    }
    const ctrl = activeControllers.get(requestId);
    if (!ctrl) return { ok: true, cancelled: false };
    try { ctrl.abort(); } catch { /* ignore */ }
    activeControllers.delete(requestId);
    return { ok: true, cancelled: true };
  }

  async function executeRequest(payload, emitEvent) {
    const p = (payload && typeof payload === 'object' && !Array.isArray(payload)) ? payload : {};
    const requestId = String(p.requestId || '');
    if (!SAFE_REQUEST_ID_RE.test(requestId)) {
      return { ok: false, code: 'INVALID_REQUEST', error: 'Invalid request identifier', status: 0 };
    }
    if (activeControllers.has(requestId)) {
      return { ok: false, code: 'DUPLICATE_REQUEST', error: 'Request ID already active', status: 0 };
    }

    const providerId = String(p.providerId || '').trim().toLowerCase();
    if (!SAFE_PROVIDER_RE.test(providerId)) {
      return { ok: false, code: 'INVALID_PROVIDER', error: 'Invalid provider identifier', status: 0 };
    }

    const method = String(p.method || 'POST').trim().toUpperCase();
    if (method !== 'POST' && method !== 'GET') {
      return { ok: false, code: 'INVALID_REQUEST', error: 'Unsupported HTTP method', status: 0 };
    }

    const stream = Boolean(p.stream);
    const timeoutMs = clampTimeout(p.timeoutMs);
    const requireAuth = p.requireAuth !== false;
    const rawAuthScheme = typeof p.authScheme === 'string' ? p.authScheme.trim().toLowerCase() : 'bearer';
    const authScheme = rawAuthScheme || 'bearer';
    if (authScheme !== 'bearer' && authScheme !== 'x-goog-api-key') {
      return { ok: false, code: 'INVALID_REQUEST', error: 'Unsupported auth scheme', status: 0 };
    }
    const bodyJson = typeof p.bodyJson === 'string' ? p.bodyJson : '';
    if (bodyJson.length > MAX_BODY_CHARS || Buffer.byteLength(bodyJson, 'utf8') > MAX_BODY_BYTES) {
      return { ok: false, code: 'INVALID_REQUEST', error: 'Request payload exceeds limit', status: 0 };
    }

    // In production (pinned node:https path), skip separate pre-check DNS lookup so DNS is
    // resolved & validated exactly once inside createPinnedLookup right at socket connect().
    const precheckDns = Boolean(fetchFn) && resolveDns;
    const urlCheck = await validateEndpointUrl(p.baseUrl, p.path, precheckDns, lookupFn);
    if (!urlCheck.ok) {
      return { ok: false, code: urlCheck.code, error: urlCheck.error, status: 0 };
    }

    const rawKey = aiStore && typeof aiStore.readApiKeyForMainProcessOnly === 'function'
      ? aiStore.readApiKeyForMainProcessOnly(providerId)
      : null;
    if (requireAuth && !rawKey) {
      return { ok: false, code: 'KEY_NOT_CONFIGURED', error: 'API key is not configured for provider', status: 0 };
    }

    const headers = {
      Accept: stream ? 'text/event-stream, application/json' : 'application/json'
    };
    if (rawKey) {
      if (authScheme === 'x-goog-api-key') {
        headers['x-goog-api-key'] = rawKey;
      } else {
        headers.Authorization = `Bearer ${rawKey}`;
      }
    }
    if (method === 'POST' && bodyJson) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
    }
    if (p.headers && typeof p.headers === 'object' && !Array.isArray(p.headers)) {
      for (const [k, v] of Object.entries(p.headers)) {
        const lower = String(k || '').trim().toLowerCase();
        if (!ALLOWED_EXTRA_HEADERS.has(lower)) continue;
        const val = String(v == null ? '' : v).trim();
        if (val && val.length <= 256 && !val.includes('\r') && !val.includes('\n')) {
          headers[k.trim()] = val;
        }
      }
    }

    const controller = new AbortController();
    activeControllers.set(requestId, controller);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { controller.abort(); } catch { /* ignore */ }
    }, timeoutMs);

    try {
      // Production default: pinned node:https transport eliminates DNS rebinding TOCTOU.
      if (!fetchFn) {
        return await executePinnedHttpsRequest({
          url: urlCheck.normalizedUrl,
          method,
          headers,
          bodyJson,
          stream,
          rawKey,
          requestId,
          timeoutMs,
          signal: controller.signal,
          resolveDns,
          lookupFn,
          httpsRequestFn,
          emitEvent
        });
      }

      // Injectable fetchFn path (strictly for unit tests mocking Fetch Response objects)
      const fetchOpts = {
        method,
        headers,
        redirect: 'manual',
        signal: controller.signal
      };
      if (method === 'POST' && bodyJson) {
        fetchOpts.body = bodyJson;
      }

      const resp = await fetchFn(urlCheck.normalizedUrl, fetchOpts);
      const status = Number(resp && resp.status) || 0;
      const contentType = resp && resp.headers && typeof resp.headers.get === 'function'
        ? String(resp.headers.get('content-type') || '')
        : '';
      const retryAfter = resp && resp.headers && typeof resp.headers.get === 'function'
        ? String(resp.headers.get('retry-after') || '')
        : '';

      if (status >= 300 && status < 400) {
        return {
          ok: false,
          requestId,
          status,
          code: 'INVALID_ENDPOINT',
          retryAfter,
          contentType,
          streamed: false,
          body: '{"error":{"message":"Redirects are blocked for authenticated AI requests"}}'
        };
      }

      const isSse = stream && status >= 200 && status < 300 && contentType.toLowerCase().includes('text/event-stream');
      if (isSse && resp.body && typeof resp.body.getReader === 'function' && typeof emitEvent === 'function') {
        const reader = resp.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let totalBytes = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              totalBytes += value.byteLength || value.length || 0;
              if (totalBytes > MAX_RESPONSE_BYTES) {
                const sizeErr = new Error('RESPONSE_TOO_LARGE');
                sizeErr.code = 'RESPONSE_TOO_LARGE';
                throw sizeErr;
              }
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split(/\r?\n/);
              buffer = lines.pop() || '';
              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed || trimmed.startsWith(':') || !trimmed.startsWith('data:')) continue;
                const data = redactSecretsUnlimited(trimmed.slice(5).trim(), rawKey);
                emitEvent({ type: 'chunk', requestId, data });
              }
            }
          }
          const rem = (buffer + decoder.decode()).trim();
          if (rem && rem.startsWith('data:')) {
            emitEvent({ type: 'chunk', requestId, data: redactSecretsUnlimited(rem.slice(5).trim(), rawKey) });
          }
        } finally {
          try { await reader.cancel(); } catch { /* stream already closed */ }
        }
        return {
          ok: true,
          requestId,
          status,
          contentType,
          retryAfter,
          streamed: true,
          body: ''
        };
      }

      const rawText = resp && typeof resp.text === 'function' ? await resp.text() : '';
      if (Buffer.byteLength(rawText, 'utf8') > MAX_RESPONSE_BYTES) {
        return {
          ok: false,
          requestId,
          status,
          code: 'MALFORMED_RESPONSE',
          error: 'Response exceeded size limit',
          retryAfter
        };
      }
      const ok = status >= 200 && status < 300;
      return {
        ok,
        requestId,
        status,
        contentType,
        retryAfter,
        streamed: false,
        body: ok ? rawText : redactSecrets(rawText, rawKey)
      };
    } catch (err) {
      if (err && (err.code === 'PRIVATE_HOST_BLOCKED' || err.message === 'PRIVATE_HOST_BLOCKED')) {
        return { ok: false, requestId, code: 'PRIVATE_HOST_BLOCKED', error: 'Endpoint resolves to a private or restricted IP address', status: 0 };
      }
      if (err && (err.code === 'RESPONSE_TOO_LARGE' || err.message === 'RESPONSE_TOO_LARGE')) {
        return { ok: false, requestId, code: 'MALFORMED_RESPONSE', error: 'Response exceeded size limit', status: 0 };
      }
      if (timedOut || (err && err.code === 'ETIMEDOUT')) {
        return { ok: false, requestId, code: 'TIMEOUT', error: 'Request timed out', status: 0 };
      }
      if (controller.signal.aborted || (err && err.name === 'AbortError')) {
        return { ok: false, requestId, code: 'CANCELLED', error: 'Request cancelled', status: 0 };
      }
      return { ok: false, requestId, code: 'NETWORK_UNAVAILABLE', error: 'Network request failed', status: 0 };
    } finally {
      clearTimeout(timer);
      activeControllers.delete(requestId);
    }
  }

  return {
    executeRequest,
    cancel,
    activeRequestCount() {
      return activeControllers.size;
    },
    shutdown() {
      for (const ctrl of activeControllers.values()) {
        try { ctrl.abort(); } catch { /* ignore */ }
      }
      activeControllers.clear();
    }
  };
}

const HTTP_IPC_CHANNELS = Object.freeze([
  'ai:http:request',
  'ai:http:cancel'
]);

module.exports = {
  createDesktopAiHttpGateway,
  createPinnedLookup,
  validateEndpointUrl,
  redactSecrets,
  redactSecretsUnlimited,
  isBlockedIp,
  isBlockedHostname,
  HTTP_IPC_CHANNELS
};
