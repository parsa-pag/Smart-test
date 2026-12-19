import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const coreMod = require(path.join(root, 'app', 'src', 'main', 'assets', 'smart_ai_core.js'));
const provMod = require(path.join(root, 'app', 'src', 'main', 'assets', 'smart_ai_providers.js'));
const pwaProvMod = require(path.join(root, 'pwa', 'smart_ai_providers.js'));

function makeSseResponse(chunks, status = 200) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(encoder.encode(c));
      }
      controller.close();
    }
  });
  return {
    status,
    headers: new Headers({ 'content-type': 'text/event-stream; charset=utf-8' }),
    body: stream,
    text: async () => ''
  };
}

function makeJsonResponse(obj, status = 200, extraHeaders = {}) {
  return {
    status,
    headers: new Headers({ 'content-type': 'application/json', ...extraHeaders }),
    body: null,
    text: async () => JSON.stringify(obj)
  };
}

function makeTestEnv(fetchFn) {
  const aiCore = coreMod.createSmartAiCore({
    storageAdapter: coreMod.createMemoryStorageAdapter(),
    env: { fetch: fetchFn }
  });
  const engine = provMod.createProviderEngine({
    aiCore,
    env: { fetch: fetchFn },
    fetchFn,
    sleepFn: async () => {}
  });
  return { aiCore, engine };
}

test('All 7 online provider presets (incl. gemini) plus offline_local virtual preset exist and PWA copy matches Android', () => {
  const ids = Object.keys(provMod.PROVIDER_PRESETS).sort();
  assert.deepEqual(ids, ['custom', 'deepseek', 'gemini', 'groq', 'offline_local', 'openai', 'openrouter', 'together']);
  assert.deepEqual(Object.keys(pwaProvMod.PROVIDER_PRESETS).sort(), ids);
  const onlineIds = ids.filter(k => provMod.PROVIDER_PRESETS[k].kind !== 'local');
  assert.deepEqual(onlineIds, ['custom', 'deepseek', 'gemini', 'groq', 'openai', 'openrouter', 'together']);
  assert.equal(provMod.PROVIDER_PRESETS.offline_local.kind, 'local');
  assert.equal(provMod.PROVIDER_PRESETS.gemini.authScheme, 'x-goog-api-key');
  assert.equal(provMod.PROVIDER_PRESETS.gemini.apiFormat, 'gemini_interactions');
  assert.equal(provMod.PROVIDER_PRESETS.gemini.defaultModel, 'gemini-2.5-flash');
  assert.equal(provMod.PROVIDER_PRESETS.openai.defaultModel, '');
  assert.equal(provMod.PROVIDER_PRESETS.custom.baseUrl, '');
});

test('HTTPS enforcement and unsafe URL/private-host rejection work cleanly', async () => {
  const { engine } = makeTestEnv(async () => { throw new Error('Should not hit network'); });

  assert.equal(engine.validateHttpsEndpoint('http://api.openai.com/v1').code, 'HTTPS_REQUIRED');
  assert.equal(engine.validateHttpsEndpoint('ftp://api.openai.com/v1').code, 'HTTPS_REQUIRED');
  assert.equal(engine.validateHttpsEndpoint('javascript:alert(1)').code, 'HTTPS_REQUIRED');
  assert.equal(engine.validateHttpsEndpoint('data:text/plain,hi').code, 'HTTPS_REQUIRED');
  assert.equal(engine.validateHttpsEndpoint('https://user:pass@api.openai.com/v1').code, 'INVALID_ENDPOINT');
  assert.equal(engine.validateHttpsEndpoint('https://api.openai.com/v1?token=abc').code, 'INVALID_ENDPOINT');
  assert.equal(engine.validateHttpsEndpoint('https://localhost:8443/v1').code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(engine.validateHttpsEndpoint('https://127.0.0.1/v1').code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(engine.validateHttpsEndpoint('https://10.0.0.1/v1').code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(engine.validateHttpsEndpoint('https://172.16.2.3/v1').code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(engine.validateHttpsEndpoint('https://192.168.1.50/v1').code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(engine.validateHttpsEndpoint('https://169.254.169.254/latest').code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(engine.validateHttpsEndpoint('https://mybox.local/v1').code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(engine.validateHttpsEndpoint('https://custom-llm.example.com/openai/v1/').normalized, 'https://custom-llm.example.com/openai/v1');

  const badSave = await engine.configs.save({ id: 'custom', baseUrl: 'http://insecure.example.com/v1', model: 'm1' });
  assert.equal(badSave.ok, false);
  assert.equal(badSave.code, 'HTTPS_REQUIRED');
});

test('Provider config persistence, secret rejection, model selection, and switching work cleanly', async () => {
  const { aiCore, engine } = makeTestEnv(async () => makeJsonResponse({ choices: [{ message: { content: 'ok' } }] }));

  // Reject embedding API key inside config object
  const leaked = await engine.configs.save({ id: 'openai', model: 'm-alpha', apiKey: 'sk-should-not-store' });
  assert.equal(leaked.ok, false);
  assert.equal(leaked.code, 'SECRET_REJECTED');

  assert.equal((await engine.configs.save({ id: 'openai', preset: 'openai', model: 'model-a' })).ok, true);
  assert.equal((await engine.configs.save({ id: 'groq', preset: 'groq', model: 'model-b' })).ok, true);
  assert.equal((await engine.configs.save({
    id: 'mycustom',
    preset: 'custom',
    label: 'Custom Lab',
    baseUrl: 'https://llm.example.org/v1',
    model: 'custom-model-1'
  })).ok, true);

  assert.equal((await engine.configs.list()).length, 3);
  assert.equal((await engine.configs.setActive('groq')).activeProviderId, 'groq');
  assert.equal((await engine.configs.selectModel('groq', 'model-b-v2')).config.model, 'model-b-v2');
  assert.equal(aiCore.providers.list().length, 3);

  assert.equal((await engine.configs.remove('mycustom')).ok, true);
  assert.equal((await engine.configs.list()).length, 2);
});

test('All 6 providers send unified chat requests with auth isolation and redacted errors', async () => {
  const seenCalls = [];
  const { engine } = makeTestEnv(async (url, opts) => {
    seenCalls.push({ url, auth: opts.headers.Authorization, redirect: opts.redirect, body: JSON.parse(opts.body) });
    return makeJsonResponse({
      model: 'test-model',
      choices: [{ message: { content: 'پاسخ موفق' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5 }
    });
  });

  const endpoints = [
    ['openai', 'https://api.openai.com/v1'],
    ['openrouter', 'https://openrouter.ai/api/v1'],
    ['groq', 'https://api.groq.com/openai/v1'],
    ['together', 'https://api.together.xyz/v1'],
    ['deepseek', 'https://api.deepseek.com/v1'],
    ['custom', 'https://api.custom-provider.example/v1']
  ];

  for (const [id, baseUrl] of endpoints) {
    const key = `sk-${id}-mocked-9876543210-ABCD`;
    assert.equal((await engine.configs.save({ id, preset: id, baseUrl, model: 'test-model', proxyDisclosureAccepted: id === 'custom' })).ok, true);
    const keyRes = await engine.keys.set(id, key);
    assert.equal(keyRes.ok, true);
    assert.equal(keyRes.securityLevel, 'session_memory_only');
    assert.ok(keyRes.notice.includes('حافظه موقت'));
    assert.equal(keyRes.key, undefined);
    assert.equal((await engine.keys.status(id)).keyHint, '••••ABCD');

    const res = await engine.sendChatCompletion({
      providerId: id,
      messages: [{ role: 'user', content: 'سلام' }],
      temperature: 0.2,
      maxTokens: 128
    });
    assert.equal(res.ok, true);
    assert.equal(res.assistantText, 'پاسخ موفق');
    assert.equal(res.providerId, id);
  }
  assert.equal(seenCalls.length, 6);
  for (const c of seenCalls) {
    assert.equal(c.redirect, 'manual');
    assert.ok(c.url.endsWith('/chat/completions'));
    assert.ok(c.auth.startsWith('Bearer sk-'));
  }
});

test('Error classification covers every required case and never retries auth or invalid requests', async () => {
  const cases = [
    { status: 401, body: { error: { message: 'Incorrect API key sk-leak-1234567890123456' } }, expected: 'INVALID_API_KEY', expectedAttempts: 1 },
    { status: 402, body: { error: { code: 'insufficient_quota', message: 'Quota exceeded' } }, expected: 'INSUFFICIENT_CREDITS', expectedAttempts: 1 },
    { status: 403, body: { error: { message: 'Forbidden' } }, expected: 'FORBIDDEN', expectedAttempts: 1 },
    { status: 404, body: { error: { code: 'model_not_found', message: 'Unknown model' } }, expected: 'UNSUPPORTED_MODEL', expectedAttempts: 1 },
    { status: 400, body: { error: { message: 'Invalid parameter foo' } }, expected: 'INVALID_REQUEST', expectedAttempts: 1 },
    { status: 302, body: {}, expected: 'INVALID_ENDPOINT', expectedAttempts: 1 },
    { status: 429, body: { error: { message: 'Rate limit' } }, expected: 'RATE_LIMIT', expectedAttempts: 3 },
    { status: 503, body: { error: { message: 'Overloaded' } }, expected: 'SERVER_ERROR', expectedAttempts: 3 }
  ];

  for (const tc of cases) {
    let calls = 0;
    const { engine } = makeTestEnv(async () => {
      calls++;
      return makeJsonResponse(tc.body, tc.status);
    });
    await engine.configs.save({ id: 'openai', preset: 'openai', model: 'm1' });
    await engine.keys.set('openai', 'sk-leak-1234567890123456');

    const res = await engine.sendChatCompletion({
      providerId: 'openai',
      messages: [{ role: 'user', content: 'hi' }],
      maxRetries: 2
    });
    assert.equal(res.ok, false, `Expected failure for ${tc.status}`);
    assert.equal(res.code, tc.expected, `Wrong error code for ${tc.status}`);
    assert.equal(calls, tc.expectedAttempts, `Wrong retry count for ${tc.status}`);
    assert.equal(JSON.stringify(res).includes('sk-leak-1234567890123456'), false);
  }
});

test('SSE streaming collects deltas and falls back cleanly when streaming is unsupported', async () => {
  // 1. Working SSE stream
  const { engine: streamEngine } = makeTestEnv(async () => makeSseResponse([
    'data: {"model":"m-s","choices":[{"delta":{"content":"سلام "}}]}\n\n',
    'data: {"model":"m-s","choices":[{"delta":{"content":"دوست من"},"finish_reason":"stop"}],"usage":{"total_tokens":12}}\n\n',
    'data: [DONE]\n\n'
  ]));
  await streamEngine.configs.save({ id: 'openai', preset: 'openai', model: 'm-s' });
  await streamEngine.keys.set('openai', 'sk-stream-test-99998888');
  const deltas = [];
  const sRes = await streamEngine.sendChatCompletion({
    providerId: 'openai',
    messages: [{ role: 'user', content: 'hi' }],
    stream: true,
    onDelta: (d) => deltas.push(d)
  });
  assert.equal(sRes.ok, true);
  assert.equal(sRes.streamed, true);
  assert.equal(sRes.assistantText, 'سلام دوست من');
  assert.deepEqual(deltas, ['سلام ', 'دوست من']);

  // 2. Streaming unsupported -> automatic non-streaming fallback
  let reqNum = 0;
  const { engine: fallbackEngine } = makeTestEnv(async (_url, opts) => {
    reqNum++;
    const body = JSON.parse(opts.body);
    if (body.stream === true) {
      return makeJsonResponse({ error: { message: 'stream parameter is not supported for this model' } }, 400);
    }
    return makeJsonResponse({ model: 'm-f', choices: [{ message: { content: 'fallback ok' } }] });
  });
  await fallbackEngine.configs.save({ id: 'groq', preset: 'groq', model: 'm-f' });
  await fallbackEngine.keys.set('groq', 'sk-fallback-test-99998888');
  const fRes = await fallbackEngine.sendChatCompletion({
    providerId: 'groq',
    messages: [{ role: 'user', content: 'hi' }],
    stream: true,
    onDelta: () => {}
  });
  assert.equal(fRes.ok, true);
  assert.equal(fRes.fellBackFromStream, true);
  assert.equal(fRes.assistantText, 'fallback ok');
  assert.equal(reqNum, 2);
});

test('Timeout, cancellation, and malformed responses are classified safely', async () => {
  // Abort cancellation
  const ctrl = new AbortController();
  const { engine: cancelEngine } = makeTestEnv(async (_url, opts) => {
    return await new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  });
  await cancelEngine.configs.save({ id: 'openai', preset: 'openai', model: 'm1' });
  await cancelEngine.keys.set('openai', 'sk-cancel-test-99998888');
  const pending = cancelEngine.sendChatCompletion({
    providerId: 'openai',
    messages: [{ role: 'user', content: 'hi' }],
    signal: ctrl.signal
  });
  setTimeout(() => ctrl.abort(), 15);
  const cRes = await pending;
  assert.equal(cRes.ok, false);
  assert.equal(cRes.code, 'CANCELLED');

  // Malformed JSON body
  const { engine: badEngine } = makeTestEnv(async () => ({
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    body: null,
    text: async () => '{not valid json'
  }));
  await badEngine.configs.save({ id: 'openai', preset: 'openai', model: 'm1' });
  await badEngine.keys.set('openai', 'sk-malformed-test-99998888');
  const mRes = await badEngine.sendChatCompletion({
    providerId: 'openai',
    messages: [{ role: 'user', content: 'hi' }]
  });
  assert.equal(mRes.ok, false);
  assert.equal(mRes.code, 'MALFORMED_RESPONSE');
});

test('Untrusted response validation separates assistant text from proposed tasks and enforces JSON schema', async () => {
  const payload = {
    assistantMessage: 'این برنامه پیشنهادی شما است',
    proposedTasks: [
      { title: 'زیست‌شناسی', date: '2026-12-20', from: '15:00', to: '16:30', actType: 'study' }
    ]
  };
  const { engine } = makeTestEnv(async () => makeJsonResponse({
    model: 'm1',
    choices: [{ message: { content: '```json\n' + JSON.stringify(payload) + '\n```' } }]
  }));
  await engine.configs.save({ id: 'openai', preset: 'openai', model: 'm1' });
  await engine.keys.set('openai', 'sk-schema-test-99998888');

  const schema = {
    type: 'object',
    required: ['assistantMessage', 'proposedTasks'],
    properties: {
      assistantMessage: { type: 'string', minLength: 1 },
      proposedTasks: { type: 'array', minItems: 1 }
    },
    additionalProperties: false
  };
  const okRes = await engine.sendChatCompletion({
    providerId: 'openai',
    messages: [{ role: 'user', content: 'برنامه بده' }],
    responseSchema: schema
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.assistantText, 'این برنامه پیشنهادی شما است');
  assert.equal(okRes.proposedPlan.valid, true);
  assert.equal(okRes.proposedPlan.requiresUserConfirmation, true);
  assert.equal(okRes.proposedPlan.tasks.length, 1);

  // Schema violation rejected
  const badRes = await engine.sendChatCompletion({
    providerId: 'openai',
    messages: [{ role: 'user', content: 'برنامه بده' }],
    responseSchema: { type: 'object', required: ['nonExistentField'] }
  });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.code, 'SCHEMA_VALIDATION_FAILED');
});

test('Context minimization respects isPrivate, excludes hidden tasks, and keeps incomplete exam keys null', async () => {
  let sentMessages = null;
  const { aiCore, engine } = makeTestEnv(async (_url, opts) => {
    sentMessages = JSON.parse(opts.body).messages;
    return makeJsonResponse({ model: 'm1', choices: [{ message: { content: 'ok' } }] });
  });
  await aiCore.memory.save({ id: 'm_ctx_1', category: 'study_goal', content: 'کنکور ریاضی', consentGranted: true });
  aiCore.bindHost({
    readProfile: () => ({ displayName: 'نام محرمانه', isPrivate: true, goal: 'رتبه خوب', dailyGoalHours: 5 }),
    readStudySummary: () => ({ todaySec: 1800, weekSec: 5400, totalSec: 9000 }),
    readWeeklySchedule: () => ({
      weekDays: ['2026-12-19'],
      tasks: [
        { id: 't_vis', title: 'ریاضی', date: '2026-12-19', excludeFromStats: false },
        { id: 't_priv', title: 'کار خصوصی', date: '2026-12-19', excludeFromStats: true }
      ]
    }),
    readExamHistory: () => [{ id: 'ex_inc', title: 'آزمون ناقص', missingKey: 2, incompleteKey: true, percent: 91 }],
    readSubjectPerformance: () => [{ catId: 1, name: 'ریاضی', totalSec: 3600 }],
    readFlashcardsSummary: () => [{ id: 'fc1', front: 'Q', back: 'A' }],
    readNotesSummary: () => [{ id: 'n1', title: 'Note' }]
  });
  await engine.configs.save({ id: 'openai', preset: 'openai', model: 'm1' });
  await engine.keys.set('openai', 'sk-ctx-test-99998888');

  const res = await engine.sendChatCompletion({
    providerId: 'openai',
    includeContext: true,
    contextOptions: {
      redactPii: false, // profile.isPrivate MUST override this!
      includeSubjectPerformance: true,
      includeFlashcards: false,
      includeNotes: false
    },
    messages: [{ role: 'user', content: 'تحلیل بده' }]
  });
  assert.equal(res.ok, true);
  const sysContent = sentMessages[0].content;
  assert.equal(sysContent.includes('نام محرمانه'), false);
  assert.equal(sysContent.includes('کار خصوصی'), false);
  assert.equal(sysContent.includes('"flashcards"'), false);
  assert.equal(sysContent.includes('"notes"'), false);
  assert.equal(sysContent.includes('"subjectPerformance"'), true);
  assert.equal(sysContent.includes('"percent":null'), true);
  assert.equal(sysContent.includes('"detailsStatus":"unavailable_legacy"'), true);
});

test('Model discovery and connection test behave accurately per provider capability', async () => {
  const { engine } = makeTestEnv(async (url) => {
    if (url.endsWith('/models')) {
      return makeJsonResponse({
        data: [
          { id: 'model-x', owned_by: 'lab' },
          { id: 'model-y', owned_by: 'lab' }
        ]
      });
    }
    return makeJsonResponse({ model: 'model-x', choices: [{ message: { content: 'pong' } }] });
  });
  await engine.configs.save({ id: 'openai', preset: 'openai', model: 'model-x' });
  await engine.keys.set('openai', 'sk-disc-test-99998888');

  const disc = await engine.discoverModels('openai');
  assert.equal(disc.ok, true);
  assert.equal(disc.models.length, 2);

  const testRes = await engine.testConnection('openai');
  assert.equal(testRes.ok, true);
  assert.equal(testRes.method, 'models_discovery');
  assert.equal(testRes.modelCount, 2);

  // Provider without discovery falls back to chat ping
  await engine.configs.save({ id: 'custom', preset: 'custom', baseUrl: 'https://nodisc.example/v1', model: 'model-x', supportsModelDiscovery: false, proxyDisclosureAccepted: true });
  await engine.keys.set('custom', 'sk-nodisc-test-99998888');
  const nodisc = await engine.discoverModels('custom');
  assert.equal(nodisc.supported, false);
  const ping = await engine.testConnection('custom');
  assert.equal(ping.ok, true);
  assert.equal(ping.method, 'chat_ping');
});

test('Android and Desktop bridge routing never sends raw API keys to JS', async () => {
  // Mock Android bridge
  let androidReqPayload = null;
  const androidEnv = {
    AndroidBridge: {
      aiStoreStatus: () => JSON.stringify({ ok: true }),
      aiSetPreference: () => JSON.stringify({ ok: true }),
      aiGetPreference: () => JSON.stringify({ ok: true, found: true, valueJson: JSON.stringify({ openai: { id: 'openai', preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'm1', enabled: true, supportsStreaming: true, chatPath: '/chat/completions', modelsPath: '/models', extraHeaders: {} } }) }),
      aiKeyStatus: () => JSON.stringify({ ok: true, hasKey: true, keyHint: '••••ABCD', securityLevel: 'android_keystore_aes256_gcm' }),
      aiHttpRequest: (reqId, specJson, cbId) => {
        androidReqPayload = JSON.parse(specJson);
        queueMicrotask(() => {
          androidEnv.__smartAiHttpCallback(cbId, JSON.stringify({
            type: 'done',
            requestId: reqId,
            ok: true,
            status: 200,
            body: JSON.stringify({ model: 'm1', choices: [{ message: { content: 'native android ok' } }] })
          }));
        });
        return JSON.stringify({ ok: true, started: true });
      },
      aiHttpCancel: () => true
    }
  };
  const aCore = coreMod.createSmartAiCore({ env: androidEnv });
  const aEngine = provMod.createProviderEngine({ aiCore: aCore, env: androidEnv });
  const aRes = await aEngine.sendChatCompletion({ providerId: 'openai', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(aRes.ok, true);
  assert.equal(aRes.assistantText, 'native android ok');
  assert.equal(androidReqPayload.apiKey, undefined);
  assert.equal(androidReqPayload.headers.Authorization, undefined);

  // Check index.html script ordering
  const html = fs.readFileSync(path.join(root, 'app', 'src', 'main', 'assets', 'index.html'), 'utf8');
  const coreIdx = html.indexOf('<script src="smart_ai_core.js"></script>');
  const provIdx = html.indexOf('<script src="smart_ai_providers.js"></script>');
  const mainIdx = html.indexOf('<script>\n\n(function(){');
  assert.ok(coreIdx > 0 && provIdx > coreIdx && provIdx < mainIdx);
});

test('Phase 2.5: trailing-dot/multicast/IPv4-mapped hosts blocked and PWA CORS/proxy disclosure enforced', async () => {
  const { engine } = makeTestEnv(async () => makeJsonResponse({ choices: [{ message: { content: 'ok' } }] }));

  assert.equal(engine.validateHttpsEndpoint('https://localhost./v1').code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(engine.validateHttpsEndpoint('https://metadata.google.internal./v1').code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(engine.validateHttpsEndpoint('https://224.0.0.1/v1').code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(engine.validateHttpsEndpoint('https://[::ffff:127.0.0.1]/v1').code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(engine.validateHttpsEndpoint('https://[::ffff:7f00:1]/v1').code, 'PRIVATE_HOST_BLOCKED');
  assert.equal(engine.validateHttpsEndpoint('https://[ff02::1]/v1').code, 'PRIVATE_HOST_BLOCKED');

  // Honest CORS metadata per preset
  assert.equal(engine.getPlatformTransportInfo('openrouter').corsStatus, 'direct_often_supported');
  assert.equal(engine.getPlatformTransportInfo('openai').corsStatus, 'proxy_recommended');
  assert.equal(engine.getPlatformTransportInfo('groq').corsStatus, 'proxy_recommended');
  assert.equal(engine.getPlatformTransportInfo('together').corsStatus, 'proxy_recommended');
  assert.equal(engine.getPlatformTransportInfo('deepseek').corsStatus, 'proxy_recommended');
  assert.equal(engine.getPlatformTransportInfo('custom').requiresProxyDisclosure, true);

  // Unacknowledged custom proxy endpoint is blocked on PWA direct-browser mode
  await engine.configs.save({ id: 'custom', preset: 'custom', baseUrl: 'https://proxy.example.org/v1', model: 'm1' });
  await engine.keys.set('custom', 'sk-proxy-test-99998888');
  const blocked = await engine.sendChatCompletion({ providerId: 'custom', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'PROXY_DISCLOSURE_REQUIRED');

  // Once explicitly acknowledged, request proceeds
  await engine.configs.save({ id: 'custom', preset: 'custom', baseUrl: 'https://proxy.example.org/v1', model: 'm1', proxyDisclosureAccepted: true });
  const allowed = await engine.sendChatCompletion({ providerId: 'custom', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(allowed.ok, true);
});

test('Phase 2.5: long Persian SSE chunk stays untruncated, split UTF-8 decodes cleanly, and oversize cancels reader', async () => {
  const rawKey = 'sk-utf8-stream-999988887777-KEY';
  const longPersian = 'روش مطالعه فعال زیست‌شناسی '.repeat(50);
  const sseText = `data: {"model":"m-u","choices":[{"delta":{"content":"${longPersian} ${rawKey}"}}]}\n\ndata: [DONE]\n\n`;
  const bytes = new TextEncoder().encode(sseText);
  // Split right in the middle of the first Persian 2-byte UTF-8 character
  const wordStart = sseText.indexOf('روش');
  const prefixLen = new TextEncoder().encode(sseText.slice(0, wordStart)).byteLength + 1;

  const { engine } = makeTestEnv(async () => ({
    status: 200,
    headers: new Headers({ 'content-type': 'text/event-stream; charset=utf-8' }),
    body: new ReadableStream({
      start(c) {
        c.enqueue(bytes.subarray(0, prefixLen));
        c.enqueue(bytes.subarray(prefixLen));
        c.close();
      }
    }),
    text: async () => ''
  }));
  await engine.configs.save({ id: 'openrouter', preset: 'openrouter', model: 'm-u' });
  await engine.keys.set('openrouter', rawKey);

  const deltas = [];
  const res = await engine.sendChatCompletion({
    providerId: 'openrouter',
    messages: [{ role: 'user', content: 'hi' }],
    stream: true,
    onDelta: d => deltas.push(d)
  });
  assert.equal(res.ok, true);
  assert.equal(res.streamed, true);
  assert.ok(res.assistantText.length > 1000, 'Long Persian SSE chunk must not be truncated');
  assert.equal(res.assistantText.includes('\uFFFD'), false, 'Multi-byte UTF-8 split must not produce replacement chars');
  assert.equal(res.assistantText.includes('روش مطالعه فعال زیست‌شناسی'), true);
  assert.equal(res.assistantText.includes(rawKey), false);
  assert.equal(res.assistantText.includes('[REDACTED]'), true);
  assert.equal(engine.getActiveRequestCount(), 0);

  // Oversize stream cancels reader and returns MALFORMED_RESPONSE
  let cancelled = false;
  const big = new Uint8Array(2 * 1024 * 1024 + 32);
  const { engine: bigEngine } = makeTestEnv(async () => ({
    status: 200,
    headers: new Headers({ 'content-type': 'text/event-stream' }),
    body: {
      getReader() {
        let sent = false;
        return {
          read: async () => sent ? { done: true, value: undefined } : (sent = true, { done: false, value: big }),
          cancel: async () => { cancelled = true; }
        };
      }
    },
    text: async () => ''
  }));
  await bigEngine.configs.save({ id: 'openrouter', preset: 'openrouter', model: 'm-u' });
  await bigEngine.keys.set('openrouter', 'sk-big-test-99998888');
  const bRes = await bigEngine.sendChatCompletion({
    providerId: 'openrouter',
    messages: [{ role: 'user', content: 'hi' }],
    stream: true,
    onDelta: () => {}
  });
  assert.equal(bRes.ok, false);
  assert.equal(bRes.code, 'MALFORMED_RESPONSE');
  assert.equal(cancelled, true);
  assert.equal(bigEngine.getActiveRequestCount(), 0);
});

test('Phase 4A: offline_local blocks on PWA/Desktop with honest Persian message and streams via AndroidBridge with zero cloud fallback', async () => {
  // 1) PWA: unsupported and zero fetch calls (no silent cloud fallback!)
  let cloudFetchCalled = false;
  const pwaAiCore = coreMod.createSmartAiCore({
    storageAdapter: coreMod.createMemoryStorageAdapter(),
    platform: 'pwa',
    env: { fetch: async () => { cloudFetchCalled = true; throw new Error('Must never fall back to cloud'); } }
  });
  const pwaEngine = provMod.createProviderEngine({
    aiCore: pwaAiCore,
    env: { fetch: async () => { cloudFetchCalled = true; throw new Error('Must never fall back to cloud'); } },
    sleepFn: async () => {}
  });
  const pwaSt = pwaEngine.getOfflineModelStatus();
  assert.equal(pwaSt.supported, false);
  assert.equal(pwaSt.message, 'در این نسخه پشتیبانی نمی‌شود');
  const pwaRes = await pwaEngine.sendChatCompletion({
    providerId: 'offline_local',
    messages: [{ role: 'user', content: 'سلام' }]
  });
  assert.equal(pwaRes.ok, false);
  assert.equal(pwaRes.code, 'UNSUPPORTED_PLATFORM');
  assert.equal(cloudFetchCalled, false);
  assert.equal(pwaEngine.offline.getStatus().expectedBytes, 613722264);
  assert.equal(pwaEngine.offline.getStatus().modelLicense, 'Apache-2.0');

  // 2) Android bridge ready + streaming + abort + captured compact Persian educational prompt
  let offState = {
    ok: true,
    supported: true,
    modelId: 'qwen3-0.6b-litertlm',
    modelName: 'Qwen3-0.6B (LiteRT-LM)',
    state: 'idle',
    expectedBytes: 613722264,
    downloadedBytes: 0,
    speedBytesPerSec: 0,
    progressPct: 0,
    downloaded: false,
    verified: false,
    backend: 'cpu',
    abiSupported: true,
    totalRamMb: 4096,
    availRamMb: 1800,
    isLowMemory: false
  };
  let cancelledReqId = '';
  let capturedOfflineSpec = null;
  const androidEnv = {
    fetch: async () => { cloudFetchCalled = true; throw new Error('Offline mode must never hit cloud fetch'); },
    AndroidBridge: {
      aiStoreStatus: () => '{}',
      aiDbStatus: () => '{}',
      aiKeyList: () => '{}',
      aiKeyStatus: () => '{"configured":false}',
      aiHttpRequest: () => '{"ok":false}',
      aiHttpCancel: () => false,
      offlineAiGetStatus: () => JSON.stringify(offState),
      offlineAiStartDownload: () => {
        offState = { ...offState, state: 'ready', downloaded: true, verified: true, downloadedBytes: 613722264, speedBytesPerSec: 0, progressPct: 100 };
        if (androidEnv.__smartAiOfflineDownloadCallback) {
          androidEnv.__smartAiOfflineDownloadCallback(JSON.stringify(offState));
        }
        return JSON.stringify({ ok: true, ...offState });
      },
      offlineAiPauseDownload: () => JSON.stringify({ ok: true, ...offState }),
      offlineAiCancelDownload: () => JSON.stringify({ ok: true, ...offState }),
      offlineAiDeleteModel: () => {
        offState = { ...offState, state: 'idle', downloaded: false, verified: false, downloadedBytes: 0, speedBytesPerSec: 0, progressPct: 0 };
        return JSON.stringify({ ok: true, ...offState });
      },
      offlineAiSetBackend: (b) => {
        offState = { ...offState, backend: b };
        return JSON.stringify({ ok: true, ...offState });
      },
      offlineAiChatStart: (reqId, specJson, cbId) => {
        capturedOfflineSpec = JSON.parse(specJson);
        setTimeout(() => {
          androidEnv.__smartAiHttpCallback(cbId, JSON.stringify({ type: 'chunk', delta: 'پاسخ ', accumulated: 'پاسخ ' }));
          androidEnv.__smartAiHttpCallback(cbId, JSON.stringify({ type: 'done', ok: true, text: 'پاسخ آفلاین کامل', backendUsed: offState.backend, fallbackNote: '' }));
        }, 5);
        return '{"ok":true}';
      },
      offlineAiChatCancel: (reqId) => {
        cancelledReqId = reqId;
        return true;
      }
    }
  };
  const andCore = coreMod.createSmartAiCore({
    storageAdapter: coreMod.createMemoryStorageAdapter(),
    platform: 'android',
    env: androidEnv
  });
  const andEngine = provMod.createProviderEngine({
    aiCore: andCore,
    env: androidEnv,
    sleepFn: async () => {}
  });

  // Not downloaded yet -> returns MODEL_NOT_DOWNLOADED and never falls back to cloud
  const notDlRes = await andEngine.sendChatCompletion({
    providerId: 'offline_local',
    messages: [{ role: 'user', content: 'سلام' }]
  });
  assert.equal(notDlRes.ok, false);
  assert.equal(notDlRes.code, 'MODEL_NOT_DOWNLOADED');
  assert.equal(cloudFetchCalled, false);

  // Trigger download via engine.offline -> becomes ready -> activates -> streams response
  let seenEvent = null;
  const unsub = andEngine.offline.subscribe(e => { seenEvent = e; });
  const dlRes = andEngine.offline.startDownload();
  assert.equal(dlRes.ok, true);
  assert.equal(seenEvent.state, 'ready');
  unsub();

  await andEngine.configs.setActive('offline_local');
  const deltas = [];
  const chatRes = await andEngine.sendChatCompletion({
    messages: [{ role: 'user', content: 'برنامه فردا چطور باشد؟' }],
    stream: true,
    onDelta: d => deltas.push(d)
  });
  assert.equal(chatRes.ok, true);
  assert.equal(chatRes.offline, true);
  assert.equal(chatRes.assistantText, 'پاسخ آفلاین کامل');
  assert.equal(deltas[0], 'پاسخ ');
  assert.equal(cloudFetchCalled, false);
  assert.ok(capturedOfflineSpec && capturedOfflineSpec.systemPrompt.includes('معلم و مشاور تحصیلی فارسی‌زبان'));
  assert.ok(capturedOfflineSpec.userPrompt.includes('دانش‌آموز: برنامه فردا چطور باشد؟'));

  // Test abort cancels native inference cleanly
  androidEnv.AndroidBridge.offlineAiChatStart = () => '{"ok":true}';
  const ac = new AbortController();
  const pendingAbort = andEngine.sendChatCompletion({
    providerId: 'offline_local',
    requestId: 'req_off_abort_1',
    messages: [{ role: 'user', content: 'تست لغو' }],
    signal: ac.signal
  });
  await new Promise(r => setTimeout(r, 5));
  ac.abort();
  const abortRes = await pendingAbort;
  assert.equal(abortRes.ok, false);
  assert.equal(abortRes.code, 'CANCELLED');
  assert.equal(cancelledReqId, 'req_off_abort_1');
});

test('Gemini Native Interactions API: x-goog-api-key auth, model discovery, SSE streaming, tool loop, and key redaction', async () => {
  const calls = [];
  const rawKey = 'AIzaSyFakeGeminiKeyForTests987654321';
  const { engine } = makeTestEnv(async (url, opts) => {
    const headers = opts.headers || {};
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ url, headers, body, method: opts.method });

    if (url.includes('/models')) {
      return makeJsonResponse({
        models: [
          { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/text-embedding-004', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] }
        ]
      });
    }

    if (url.includes('/interactions?alt=sse') && body && body.stream === true) {
      return makeSseResponse([
        'data: ' + JSON.stringify({ event_type: 'interaction.start', interaction: { id: 'int_stream_1' } }) + '\n\n',
        'data: ' + JSON.stringify({ event_type: 'content.delta', delta: { type: 'text', text: 'سلام ' } }) + '\n\n',
        'data: ' + JSON.stringify({ event_type: 'content.delta', delta: { type: 'text', text: 'دانش‌آموز!' } }) + '\n\n',
        'data: ' + JSON.stringify({ event_type: 'interaction.complete', interaction: { id: 'int_stream_1', status: 'completed', usage: { total_tokens: 22 } } }) + '\n\n'
      ]);
    }

    // Round 1 of tool calling returns a function_call
    if (body && Array.isArray(body.tools) && !body.previous_interaction_id) {
      return makeJsonResponse({
        id: 'int_tool_1',
        status: 'requires_action',
        outputs: [
          { type: 'function_call', id: 'fc_1', name: 'get_free_busy_slots', arguments: { date: '2026-12-18' } }
        ]
      });
    }

    // Round 2 receives previous_interaction_id and function_result
    if (body && body.previous_interaction_id === 'int_tool_1') {
      return makeJsonResponse({
        id: 'int_tool_2',
        status: 'completed',
        outputs: [
          { type: 'text', text: 'فردا ساعت ۱۶:۰۰ تا ۱۸:۰۰ زمان خالی داری.' }
        ],
        usage: { total_output_tokens: 18 }
      });
    }

    return makeJsonResponse({ id: 'int_fallback', status: 'completed', outputs: [{ type: 'text', text: 'ok' }] });
  });

  await engine.configs.save({ id: 'gemini', preset: 'gemini', model: 'gemini-2.5-flash' });
  await engine.keys.set('gemini', rawKey);

  // 1) Model discovery normalizes models/... and filters non-generation models
  const disc = await engine.discoverModels('gemini');
  assert.equal(disc.ok, true);
  assert.deepEqual(disc.models.map(m => m.id), ['gemini-2.5-flash', 'gemini-2.5-pro']);
  assert.equal(calls[0].headers['x-goog-api-key'], rawKey);
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.ok(calls[0].url.includes('/v1beta/models?pageSize=100'));

  // 2) SSE streaming parses Gemini content.delta & interaction.complete
  const deltas = [];
  const streamRes = await engine.sendChatCompletion({
    providerId: 'gemini',
    systemPrompt: 'تو دستیار درسی هستی.',
    messages: [{ role: 'user', content: 'سلام' }],
    stream: true,
    onDelta: d => deltas.push(d)
  });
  assert.equal(streamRes.ok, true);
  assert.equal(streamRes.streamed, true);
  assert.equal(streamRes.assistantText, 'سلام دانش‌آموز!');
  assert.equal(streamRes.interactionId, 'int_stream_1');
  assert.deepEqual(deltas, ['سلام ', 'دانش‌آموز!']);
  assert.equal(calls[1].headers['x-goog-api-key'], rawKey);
  assert.equal(calls[1].headers.Authorization, undefined);
  assert.equal(calls[1].body.system_instruction, 'تو دستیار درسی هستی.');

  // 3) Function calling round-trip via previous_interaction_id + function_result
  const toolRes = await engine.sendChatCompletion({
    providerId: 'gemini',
    messages: [{ role: 'user', content: 'فردا چه ساعتی وقتم خالیه؟' }],
    tools: [{ type: 'function', name: 'get_free_busy_slots', description: 'slots', parameters: { type: 'object', properties: { date: { type: 'string' } } } }],
    toolExecutor: async (fc) => {
      assert.equal(fc.name, 'get_free_busy_slots');
      return { ok: true, freeSlots: [{ from: '16:00', to: '18:00' }] };
    },
    stream: false
  });
  assert.equal(toolRes.ok, true);
  assert.equal(toolRes.assistantText, 'فردا ساعت ۱۶:۰۰ تا ۱۸:۰۰ زمان خالی داری.');
  assert.equal(toolRes.toolsUsed.length, 1);
  assert.equal(toolRes.toolsUsed[0].name, 'get_free_busy_slots');
  const secondRoundReq = calls[calls.length - 1];
  assert.equal(secondRoundReq.body.previous_interaction_id, 'int_tool_1');
  assert.equal(secondRoundReq.body.input[0].type, 'function_result');
  assert.equal(secondRoundReq.body.input[0].call_id, 'fc_1');

  // 4) Error redaction must scrub AIzaSy... keys
  assert.equal(engine.redactText(`Bad key x-goog-api-key: ${rawKey}`).includes(rawKey), false);
});


