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
const net = require('node:net');

const SAFE_PROVIDER_RE = /^[a-z0-9_-]{2,32}$/;
const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9_.-]{3,80}$/;
const SAFE_PATH_RE = /^\/[A-Za-z0-9._~:/@!$&'()*+,;=%-]{0,160}$/;
const ALLOWED_EXTRA_HEADERS = new Set([
  'http-referer',
  'x-title',
  'anthropic-version',
  'openai-organization',
  'openai-project'
]);
const BEARER_REDACT_RE = /(bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi;
const KEY_REDACT_RE = /(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{16,}|ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})/g;

const DEFAULT_TIMEOUT_MS = 30000;
const MIN_TIMEOUT_MS = 3000;
const MAX_TIMEOUT_MS = 120000;
const MAX_BODY_CHARS = 512000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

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
  const clean = addr.toLowerCase().trim().replace(/^\[|\]$/g, '');
  const fam = net.isIP(clean);
  if (fam === 4) return isBlockedIpv4(clean);
  if (fam === 6) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('ff')) return true;
    const mappedMatch = clean.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mappedMatch) return isBlockedIpv4(mappedMatch[1]);
    return false;
  }
  return false;
}

function isBlockedHostname(hostLower) {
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

async function validateEndpointUrl(rawBaseUrl, rawPath, resolveDns = true, lookupFn = dns.lookup) {
  if (typeof rawBaseUrl !== 'string' || !rawBaseUrl.trim()) {
    return { ok: false, code: 'INVALID_ENDPOINT', error: 'Endpoint URL is required' };
  }
  const pathStr = (typeof rawPath === 'string' && rawPath.trim()) ? rawPath.trim() : '';
  if (pathStr && (!SAFE_PATH_RE.test(pathStr) || pathStr.includes('..') || pathStr.includes('//'))) {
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

  const hostLower = String(parsed.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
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
  const normalizedUrl = parsed.origin + basePath + pathStr;
  return { ok: true, normalizedUrl, host: hostLower };
}

function redactSecrets(text, rawKey) {
  let out = String(text == null ? '' : text);
  if (rawKey && rawKey.length >= 4) {
    out = out.split(rawKey).join('[REDACTED]');
  }
  out = out.replace(BEARER_REDACT_RE, '$1[REDACTED]');
  out = out.replace(KEY_REDACT_RE, '[REDACTED]');
  if (out.length > 600) out = out.slice(0, 600);
  return out;
}

function clampTimeout(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.round(n)));
}

function createDesktopAiHttpGateway(options) {
  const opts = options || {};
  const aiStore = opts.aiStore;
  const fetchFn = opts.fetchFn || globalThis.fetch;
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
    const bodyJson = typeof p.bodyJson === 'string' ? p.bodyJson : '';
    if (bodyJson.length > MAX_BODY_CHARS) {
      return { ok: false, code: 'INVALID_REQUEST', error: 'Request payload exceeds limit', status: 0 };
    }

    const urlCheck = await validateEndpointUrl(p.baseUrl, p.path, resolveDns, lookupFn);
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
    if (rawKey) headers.Authorization = `Bearer ${rawKey}`;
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
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            totalBytes += value.byteLength || value.length || 0;
            if (totalBytes > MAX_RESPONSE_BYTES) {
              throw new Error('RESPONSE_TOO_LARGE');
            }
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() || '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed || trimmed.startsWith(':') || !trimmed.startsWith('data:')) continue;
              const data = redactSecrets(trimmed.slice(5).trim(), rawKey);
              emitEvent({ type: 'chunk', requestId, data });
            }
          }
        }
        const rem = (buffer + decoder.decode()).trim();
        if (rem && rem.startsWith('data:')) {
          emitEvent({ type: 'chunk', requestId, data: redactSecrets(rem.slice(5).trim(), rawKey) });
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
      if (timedOut) {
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
  validateEndpointUrl,
  redactSecrets,
  isBlockedIp,
  isBlockedHostname,
  HTTP_IPC_CHANNELS
};
