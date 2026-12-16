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
});
