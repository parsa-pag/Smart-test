'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createDesktopAiStore } = require('./ai_local_store.cjs');
const { createDesktopAiHttpGateway, validateEndpointUrl, isBlockedIp } = require('./ai_provider_gateway.cjs');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pag-ai-gw-'));
}

function makeFakeSafeStorage() {
  const key = crypto.randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString: (str) => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ct]);
    },
    decryptString: (buf) => {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
      decipher.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
    }
  };
}

test('Desktop gateway enforces HTTPS, blocks private/loopback/DNS-rebinding hosts', async () => {
  assert.equal((await validateEndpointUrl('http://api.openai.com/v1', '/models', false)).code, 'HTTPS_REQUIRED');
  assert.equal((await validateEndpointUrl('https://user:pass@api.openai.com/v1', '/models', false)).code, 'INVALID_ENDPOINT');
  assert.equal((await validateEndpointUrl('https://127.0.0.1/v1', '/models', false)).code, 'PRIVATE_HOST_BLOCKED');
  assert.equal((await validateEndpointUrl('https://169.254.169.254/latest', '', false)).code, 'PRIVATE_HOST_BLOCKED');
  assert.equal((await validateEndpointUrl('https://local.internal/v1', '/models', false)).code, 'PRIVATE_HOST_BLOCKED');

  // DNS lookup returning private IP must be blocked
  const rebind = await validateEndpointUrl(
    'https://evil.example.com/v1',
    '/models',
    true,
    async () => [{ address: '10.0.0.8' }]
  );
  assert.equal(rebind.ok, false);
  assert.equal(rebind.code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(isBlockedIp('::ffff:192.168.1.5'), true);
  assert.equal(isBlockedIp('8.8.8.8'), false);
});

test('Desktop gateway attaches safeStorage key in main process, blocks redirects, and redacts errors', async () => {
  const dir = makeTempDir();
  try {
    const aiStore = createDesktopAiStore({ userDataDir: dir, safeStorage: makeFakeSafeStorage() });
    const rawKey = 'sk-desk-gw-999988887777-SECRET';
    aiStore.handle('ai:key:set', { providerId: 'openai', rawKey });

    let seenAuth = '';
    let seenRedirect = '';
    const gw = createDesktopAiHttpGateway({
      aiStore,
      resolveDns: false,
      fetchFn: async (_url, opts) => {
        seenAuth = opts.headers.Authorization;
        seenRedirect = opts.redirect;
        return {
          status: 401,
          headers: new Headers({ 'content-type': 'application/json' }),
          text: async () => `{"error":{"message":"Bad key ${rawKey}"}}`
        };
      }
    });

    const res = await gw.executeRequest({
      requestId: 'dgw_1',
      providerId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      path: '/chat/completions',
      method: 'POST',
      bodyJson: '{}'
    });
    assert.equal(seenAuth, `Bearer ${rawKey}`);
    assert.equal(seenRedirect, 'manual');
    assert.equal(res.ok, false);
    assert.equal(res.status, 401);
    assert.equal(JSON.stringify(res).includes(rawKey), false);
    assert.equal(res.body.includes('[REDACTED]'), true);

    // Redirect 302 must be blocked
    const redirectGw = createDesktopAiHttpGateway({
      aiStore,
      resolveDns: false,
      fetchFn: async () => ({
        status: 302,
        headers: new Headers({ location: 'http://127.0.0.1/steal' }),
        text: async () => ''
      })
    });
    const rRes = await redirectGw.executeRequest({
      requestId: 'dgw_redir',
      providerId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      path: '/chat/completions',
      method: 'POST',
      bodyJson: '{}'
    });
    assert.equal(rRes.ok, false);
    assert.equal(rRes.code, 'INVALID_ENDPOINT');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Desktop gateway supports SSE streaming and redacts secrets in chunks', async () => {
  const dir = makeTempDir();
  try {
    const aiStore = createDesktopAiStore({ userDataDir: dir, safeStorage: makeFakeSafeStorage() });
    const rawKey = 'sk-desk-stream-111122223333-KEY';
    aiStore.handle('ai:key:set', { providerId: 'groq', rawKey });

    const encoder = new TextEncoder();
    const gw = createDesktopAiHttpGateway({
      aiStore,
      resolveDns: false,
      fetchFn: async () => ({
        status: 200,
        headers: new Headers({ 'content-type': 'text/event-stream' }),
        body: new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
            c.enqueue(encoder.encode(`data: leak ${rawKey}\n\n`));
            c.enqueue(encoder.encode('data: [DONE]\n\n'));
            c.close();
          }
        })
      })
    });
    const events = [];
    const res = await gw.executeRequest({
      requestId: 'dgw_stream',
      providerId: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      path: '/chat/completions',
      method: 'POST',
      stream: true,
      bodyJson: '{"stream":true}'
    }, (evt) => events.push(evt));
    assert.equal(res.ok, true);
    assert.equal(res.streamed, true);
    assert.equal(events.length, 3);
    for (const evt of events) {
      assert.equal(JSON.stringify(evt).includes(rawKey), false);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Desktop preload and main.cjs allowlist HTTP IPC with sender origin validation', () => {
  const preload = fs.readFileSync(path.join(__dirname, 'ai_storage_preload.cjs'), 'utf8');
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  assert.match(preload, /'ai:http:request'/);
  assert.match(preload, /'ai:http:cancel'/);
  assert.match(preload, /onHttpEvent/);
  assert.match(preload, /ai:http:event/);
  assert.match(main, /ipcMain\.handle\('ai:http:request'/);
  assert.match(main, /isTrustedAppSender\(event\)/);
  assert.match(main, /event\.senderFrame !== event\.sender\.mainFrame/);
  assert.match(main, /isTrustedWebContents\(event\.sender\)/);
});

test('Desktop gateway blocks trailing-dot/multicast hosts and pins DNS inside lookup', async () => {
  const { createPinnedLookup } = require('./ai_provider_gateway.cjs');
  assert.equal((await validateEndpointUrl('https://localhost./v1', '/models', false)).code, 'PRIVATE_HOST_BLOCKED');
  assert.equal((await validateEndpointUrl('https://local.internal./v1', '/models', false)).code, 'PRIVATE_HOST_BLOCKED');
  assert.equal((await validateEndpointUrl('https://224.0.0.1/v1', '/models', false)).code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(isBlockedIp('::ffff:127.0.0.1'), true);
  assert.equal(isBlockedIp('::ffff:7f00:1'), true);
  assert.equal(isBlockedIp('ff02::1'), true);

  // Pinned lookup blocks mixed DNS response containing private IP
  const badLookup = createPinnedLookup(async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '127.0.0.1', family: 4 }
  ]);
  const badErr = await new Promise(resolve => {
    badLookup('rebind.example.com', {}, err => resolve(err));
  });
  assert.ok(badErr && badErr.code === 'PRIVATE_HOST_BLOCKED');

  // Pinned lookup returns validated public IP directly (single-address & all:true)
  const goodLookup = createPinnedLookup(async () => [{ address: '93.184.216.34', family: 4 }]);
  const singleRes = await new Promise((resolve, reject) => {
    goodLookup('public.example.com', {}, (err, addr, fam) => err ? reject(err) : resolve({ addr, fam }));
  });
  assert.deepEqual(singleRes, { addr: '93.184.216.34', fam: 4 });
  const allRes = await new Promise((resolve, reject) => {
    goodLookup('public.example.com', { all: true }, (err, list) => err ? reject(err) : resolve(list));
  });
  assert.deepEqual(allRes, [{ address: '93.184.216.34', family: 4 }]);
});

test('Desktop gateway preserves long Persian SSE chunks and reassembles split UTF-8 bytes cleanly', async () => {
  const { EventEmitter } = require('node:events');
  const dir = makeTempDir();
  try {
    const aiStore = createDesktopAiStore({ userDataDir: dir, safeStorage: makeFakeSafeStorage() });
    const rawKey = 'sk-desk-long-utf8-1234567890-TEST';
    aiStore.handle('ai:key:set', { providerId: 'openai', rawKey });

    const longPersian = 'آزمون زیست‌شناسی و ریاضی '.repeat(60);
    const ssePayload = `data: {"choices":[{"delta":{"content":"${longPersian}${rawKey}"}}]}\n\ndata: [DONE]\n\n`;
    const fullBuf = Buffer.from(ssePayload, 'utf8');
    // Split right inside a 2-byte Persian UTF-8 character
    const splitIdx = fullBuf.indexOf(Buffer.from('آزمون', 'utf8')) + 1;

    let seenOpts = null;
    const gw = createDesktopAiHttpGateway({
      aiStore,
      resolveDns: true,
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      httpsRequestFn: (opts, cb) => {
        seenOpts = opts;
        const req = new EventEmitter();
        req.write = () => {};
        req.destroy = () => {};
        req.end = () => {
          const res = new EventEmitter();
          res.statusCode = 200;
          res.headers = { 'content-type': 'text/event-stream; charset=utf-8' };
          res.destroy = () => {};
          cb(res);
          queueMicrotask(() => {
            res.emit('data', fullBuf.subarray(0, splitIdx));
            res.emit('data', fullBuf.subarray(splitIdx));
            res.emit('end');
          });
        };
        return req;
      }
    });

    const events = [];
    const res = await gw.executeRequest({
      requestId: 'dgw_pinned_utf8',
      providerId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      path: '/chat/completions',
      method: 'POST',
      stream: true,
      bodyJson: '{"stream":true}'
    }, evt => events.push(evt));

    assert.equal(res.ok, true);
    assert.equal(res.streamed, true);
    assert.equal(typeof seenOpts.lookup, 'function');
    assert.equal(seenOpts.servername, 'api.openai.com');
    assert.equal(seenOpts.rejectUnauthorized, true);
    assert.equal(gw.activeRequestCount(), 0);
    assert.equal(events.length, 2);
    assert.ok(events[0].data.length > 1000, 'Long SSE chunk must not be truncated');
    assert.equal(events[0].data.includes('\uFFFD'), false, 'Split Persian UTF-8 must decode cleanly');
    assert.equal(events[0].data.includes(rawKey), false);
    assert.equal(events[0].data.includes('[REDACTED]'), true);
    assert.equal(events[0].data.includes('آزمون'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Desktop gateway cancels SSE reader and returns MALFORMED_RESPONSE on oversize stream', async () => {
  const dir = makeTempDir();
  try {
    const aiStore = createDesktopAiStore({ userDataDir: dir, safeStorage: makeFakeSafeStorage() });
    aiStore.handle('ai:key:set', { providerId: 'openai', rawKey: 'sk-desk-big-1234567890-TEST' });

    let readerCancelled = false;
    const bigChunk = new Uint8Array(2 * 1024 * 1024 + 64);
    const gw = createDesktopAiHttpGateway({
      aiStore,
      resolveDns: false,
      fetchFn: async () => ({
        status: 200,
        headers: new Headers({ 'content-type': 'text/event-stream' }),
        body: {
          getReader() {
            let sent = false;
            return {
              read: async () => {
                if (sent) return { done: true, value: undefined };
                sent = true;
                return { done: false, value: bigChunk };
              },
              cancel: async () => { readerCancelled = true; }
            };
          }
        }
      })
    });

    const res = await gw.executeRequest({
      requestId: 'dgw_oversize',
      providerId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      path: '/chat/completions',
      method: 'POST',
      stream: true,
      bodyJson: '{}'
    }, () => {});

    assert.equal(res.ok, false);
    assert.equal(res.code, 'MALFORMED_RESPONSE');
    assert.equal(readerCancelled, true);
    assert.equal(gw.activeRequestCount(), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Desktop gateway supports x-goog-api-key authScheme, safe query params, and redacts Gemini keys', async () => {
  const dir = makeTempDir();
  try {
    const aiStore = createDesktopAiStore({ userDataDir: dir, safeStorage: makeFakeSafeStorage() });
    const rawKey = 'AIzaSyDesktopGeminiKeySecret12345678';
    aiStore.handle('ai:key:set', { providerId: 'gemini', rawKey });

    // Safe query paths are permitted; ?key= query auth is rejected
    assert.equal((await validateEndpointUrl('https://generativelanguage.googleapis.com/v1beta', '/interactions?alt=sse', false)).ok, true);
    assert.equal((await validateEndpointUrl('https://generativelanguage.googleapis.com/v1beta', '/models?pageSize=100', false)).ok, true);
    assert.equal((await validateEndpointUrl('https://generativelanguage.googleapis.com/v1beta', '/models?key=secret', false)).code, 'INVALID_ENDPOINT');

    let seenHeaders = null;
    const gw = createDesktopAiHttpGateway({
      aiStore,
      resolveDns: false,
      fetchFn: async (_url, opts) => {
        seenHeaders = opts.headers;
        return {
          status: 400,
          headers: new Headers({ 'content-type': 'application/json' }),
          text: async () => JSON.stringify({ error: { message: `Invalid x-goog-api-key: ${rawKey}` } })
        };
      }
    });

    const res = await gw.executeRequest({
      requestId: 'dgw_gem_1',
      providerId: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      path: '/interactions',
      authScheme: 'x-goog-api-key',
      method: 'POST',
      bodyJson: '{"model":"gemini-2.5-flash","input":"سلام"}'
    });

    assert.equal(seenHeaders['x-goog-api-key'], rawKey);
    assert.equal(seenHeaders.Authorization, undefined);
    assert.equal(JSON.stringify(res).includes(rawKey), false);
    assert.equal(res.body.includes('[REDACTED]'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

