import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const smartAiCoreMod = require(path.join(rootDir, 'app/src/main/assets/smart_ai_core.js'));
const smartAiProvidersMod = require(path.join(rootDir, 'app/src/main/assets/smart_ai_providers.js'));
const smartAiIntelMod = require(path.join(rootDir, 'app/src/main/assets/smart_ai_intelligence.js'));
const smartAiUi = require(path.join(rootDir, 'app/src/main/assets/smart_ai_ui.js'));

function makeTestHarness({ platform = 'pwa', fetchImpl = null, prefillStorage = null } = {}) {
  const storage = prefillStorage || smartAiCoreMod.createMemoryStorageAdapter();
  const env = {
    fetch: fetchImpl || (async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      body: null,
      text: async () => JSON.stringify({ choices: [{ message: { content: 'پاسخ آزمایشی' }, finish_reason: 'stop' }] })
    }))
  };
  if (platform === 'android') {
    env.AndroidBridge = {};
    const secureKeys = new Map();
    env.AndroidBridge.aiKeySet = (pid, key) => {
      secureKeys.set(pid, key);
      return JSON.stringify({ ok: true, providerId: pid, hasKey: true, keyHint: '••••' + key.slice(-4), storageLevel: 'android_keystore' });
    };
    env.AndroidBridge.aiKeyStatus = (pid) => {
      const k = secureKeys.get(pid);
      return JSON.stringify(k ? { ok: true, providerId: pid, hasKey: true, keyHint: '••••' + k.slice(-4), storageLevel: 'android_keystore' } : { ok: true, providerId: pid, hasKey: false, keyHint: '' });
    };
    env.AndroidBridge.aiKeyRemove = (pid) => {
      secureKeys.delete(pid);
      return JSON.stringify({ ok: true, providerId: pid, hasKey: false });
    };
    env.AndroidBridge.aiKeyClearAll = () => {
      secureKeys.clear();
      return JSON.stringify({ ok: true });
    };
    env.__testSecureKeys = secureKeys;
  }

  const aiCore = smartAiCoreMod.createSmartAiCore({
    storageAdapter: storage,
    env
  });
  // Override platform reporter cleanly for tests without altering production code
  const origGetPlatform = aiCore.platform.getPlatform;
  aiCore.platform.getPlatform = () => platform;
  aiCore.platform.hasAndroidBridge = () => platform === 'android';
  aiCore.platform.hasDesktopBridge = () => platform === 'desktop';
  if (platform === 'pwa') {
    aiCore.platform.getPlatform = origGetPlatform;
  }

  const providers = smartAiProvidersMod.createProviderEngine({
    aiCore,
    env,
    sleepFn: async () => {}
  });

  const toasts = [];
  const streamChunks = [];
  let changeCount = 0;

  const ctrl = smartAiUi.createAiUiController({
    aiCore,
    providers,
    onChange: () => { changeCount++; },
    onStreamDelta: (full) => { streamChunks.push(full); },
    onToast: (msg, type) => { toasts.push({ msg, type }); }
  });

  return { storage, env, aiCore, providers, ctrl, toasts, streamChunks, getChangeCount: () => changeCount };
}

test('renderSafeMarkdown formats safe syntax and strictly neutralizes XSS payloads', () => {
  const md = [
    '# عنوان اصلی',
    'این یک متن **پررنگ** و *کج* و ~~خط‌خورده~~ با `inline()` است.',
    '- مورد اول',
    '- مورد دوم',
    '> نقل قول آموزشی',
    '---',
    '```js',
    'const x = "<script>alert(1)</script>";',
    '```',
    '[لینک امن](https://example.com/study)',
    '[لینک خطرناک](javascript:alert(1))',
    '[داده خطرناک](data:text/html,<script>alert(1)</script>)',
    '<img src=x onerror="alert(1)">',
    '<script>window.pwned = true;</script>'
  ].join('\n');

  const html = smartAiUi.renderSafeMarkdown(md);
  assert.ok(html.includes('<h3 class="sai-md-h sai-md-h1">عنوان اصلی</h3>'));
  assert.ok(html.includes('<strong>پررنگ</strong>'));
  assert.ok(html.includes('<em>کج</em>'));
  assert.ok(html.includes('<del>خط‌خورده</del>'));
  assert.ok(html.includes('<code class="sai-inline-code" dir="ltr">inline()</code>'));
  assert.ok(html.includes('<ul class="sai-md-list">'));
  assert.ok(html.includes('<blockquote class="sai-md-bq">'));
  assert.ok(html.includes('<hr class="sai-md-hr">'));
  assert.ok(html.includes('class="sai-code-block" dir="ltr"'));
  assert.ok(html.includes('data-sai-action="copy-code"'));
  assert.ok(html.includes('href="https://example.com/study"'));
  assert.ok(html.includes('rel="noopener noreferrer"'));

  // XSS strictly blocked/escaped
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img '));
  assert.ok(!html.includes('javascript:alert'));
  assert.ok(!html.includes('data:text/html'));
  assert.ok(html.includes('&lt;script&gt;window.pwned = true;&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'));
});

test('mapErrorPresentation covers all required error codes with actionable Persian messages', () => {
  const codes = [
    'NO_PROVIDER', 'INVALID_PROVIDER', 'NO_MODEL', 'UNSUPPORTED_MODEL',
    'KEY_NOT_CONFIGURED', 'INVALID_API_KEY', 'FORBIDDEN', 'INSUFFICIENT_CREDITS',
    'RATE_LIMIT', 'PROXY_DISCLOSURE_REQUIRED', 'CORS_BLOCKED', 'NETWORK_UNAVAILABLE',
    'TIMEOUT', 'SERVER_ERROR', 'CANCELLED', 'UNSUPPORTED_STREAMING',
    'UNSUPPORTED_FEATURE', 'SECRET_REJECTED', 'CONSENT_REQUIRED', 'HTTPS_REQUIRED',
    'PRIVATE_HOST_BLOCKED', 'INVALID_ENDPOINT', 'MALFORMED_RESPONSE'
  ];
  for (const code of codes) {
    const info = smartAiUi.mapErrorPresentation(code, 'raw error', { platform: 'pwa' });
    assert.ok(info.title && info.title.length > 4, `missing title for ${code}`);
    assert.ok(info.detail && info.detail.length > 8, `missing detail for ${code}`);
    assert.ok(info.actionLabel && info.actionType, `missing action for ${code}`);
  }
  const pwaKey = smartAiUi.mapErrorPresentation('KEY_NOT_CONFIGURED', '', { platform: 'pwa' });
  assert.ok(pwaKey.detail.includes('حافظه موقت'));
  const pwaNet = smartAiUi.mapErrorPresentation('NETWORK_UNAVAILABLE', '', { platform: 'pwa' });
  assert.ok(pwaNet.detail.includes('CORS'));
});

test('conversation CRUD, search, persistence across restart, and secret rejection', async () => {
  const sharedStorage = smartAiCoreMod.createMemoryStorageAdapter();
  const h1 = makeTestHarness({ prefillStorage: sharedStorage });
  await h1.ctrl.init();

  const c1 = await h1.ctrl.createConversation('تحلیل فیزیک هفته');
  const c2 = await h1.ctrl.createConversation('برنامه ریاضی');
  assert.ok(c1 && c2);
  assert.equal(h1.ctrl.state.conversations.length, 2);

  h1.ctrl.setSearchQuery('فیزیک');
  assert.equal(h1.ctrl.getFilteredConversations().length, 1);
  assert.equal(h1.ctrl.getFilteredConversations()[0].id, c1.id);
  h1.ctrl.setSearchQuery('');

  const renameRes = await h1.ctrl.renameConversation(c1.id, 'جمع‌بندی فیزیک دوازدهم');
  assert.equal(renameRes.ok, true);

  await h1.ctrl.selectConversation(c1.id);
  // Secret-like chat message must be rejected before sending
  const secretRes = await h1.ctrl.sendMessage('my key is sk-proj-1234567890abcdefghijklmnop');
  assert.equal(secretRes.ok, false);
  assert.equal(secretRes.code, 'SECRET_REJECTED');

  // Re-create controller on same backing storage to simulate app restart
  const h2 = makeTestHarness({ prefillStorage: sharedStorage });
  await h2.ctrl.init();
  assert.equal(h2.ctrl.state.activeConversationId, c1.id);
  assert.equal(h2.ctrl.state.conversations.find(c => c.id === c1.id).title, 'جمع‌بندی فیزیک دوازدهم');

  const delRes = await h2.ctrl.deleteConversation(c2.id);
  assert.equal(delRes.ok, true);
  assert.equal(h2.ctrl.state.conversations.length, 1);
});

test('provider settings: all 6 presets, preset switch clears model, no raw key in state, PWA proxy disclosure guard', async () => {
  const allPresets = ['openai', 'openrouter', 'groq', 'together', 'deepseek', 'custom'];
  const h = makeTestHarness({ platform: 'pwa' });
  await h.ctrl.init();

  for (const pk of allPresets) {
    assert.ok(h.providers.presets[pk], `missing preset ${pk}`);
  }

  // Switching preset clears model so models are never assumed interchangeable
  h.ctrl.openProviderForm('openai');
  h.ctrl.state.providerForm.model = 'custom-openai-model';
  h.ctrl.changeProviderPreset('groq');
  assert.equal(h.ctrl.state.providerForm.model, '');
  assert.equal(h.ctrl.state.providerForm.preset, 'groq');

  // Raw API key is never kept inside config or controller state
  const secretKey = 'sk-test-secret-key-9876543210abcdef';
  const saved = await h.ctrl.saveProviderForm({
    id: 'custom',
    preset: 'custom',
    label: 'Custom Proxy',
    baseUrl: 'https://proxy.example.com/v1',
    model: 'proxy-model-1',
    proxyDisclosureAccepted: false
  }, secretKey);
  assert.equal(saved.ok, true);
  assert.equal(JSON.stringify(h.ctrl.state).includes(secretKey), false);
  const storedCfg = await h.providers.configs.get('custom');
  assert.equal(JSON.stringify(storedCfg).includes(secretKey), false);
  assert.ok(h.ctrl.state.keyStatuses.custom.hasKey);
  assert.ok(h.ctrl.state.keyStatuses.custom.keyHint.includes('cdef'));

  // PWA custom endpoint blocks send until proxyDisclosureAccepted is true
  const blocked = await h.ctrl.sendMessage('سلام دستیار');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'PROXY_DISCLOSURE_REQUIRED');

  // Once acknowledged, send proceeds
  await h.ctrl.saveProviderForm({
    id: 'custom',
    preset: 'custom',
    label: 'Custom Proxy',
    baseUrl: 'https://proxy.example.com/v1',
    model: 'proxy-model-1',
    proxyDisclosureAccepted: true
  }, '');
  const okSend = await h.ctrl.sendMessage('سلام دستیار');
  assert.equal(okSend.ok, true);
  assert.equal(okSend.text, 'پاسخ آزمایشی');
  assert.equal(h.ctrl.state.messages.length, 2);
});

test('model discovery success and error fallback without hardcoded models', async () => {
  let mode = 'ok';
  const h = makeTestHarness({
    platform: 'pwa',
    fetchImpl: async () => {
      if (mode === 'ok') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          body: null,
          text: async () => JSON.stringify({ data: [{ id: 'model-alpha', owned_by: 'test' }, { id: 'model-beta' }] })
        };
      }
      return {
        ok: false,
        status: 404,
        headers: { get: () => 'application/json' },
        body: null,
        text: async () => JSON.stringify({ error: { message: 'Models endpoint missing' } })
      };
    }
  });
  await h.ctrl.init();
  await h.ctrl.saveProviderForm({
    id: 'openrouter',
    preset: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: ''
  }, 'sk-or-v1-testkey1234567890abcd');

  const discOk = await h.ctrl.discoverModelsFor('openrouter');
  assert.equal(discOk.ok, true);
  assert.equal(h.ctrl.state.discoveredModels.length, 2);

  mode = 'fail';
  const discFail = await h.ctrl.discoverModelsFor('openrouter');
  assert.equal(discFail.ok, false);
  assert.ok(h.ctrl.state.discoverError && h.ctrl.state.discoverError.title);
});

test('streaming progression, stop cancellation saves once, and retry excludes failed stub', async () => {
  const capturedBodies = [];
  let shouldFail = true;
  let resolveSlow = null;

  const h = makeTestHarness({
    platform: 'pwa',
    fetchImpl: async (url, init) => {
      if (init && init.body) capturedBodies.push(JSON.parse(init.body));
      if (shouldFail === 'stream-abort') {
        return new Promise((resolve, reject) => {
          resolveSlow = resolve;
          if (init && init.signal) {
            init.signal.addEventListener('abort', () => {
              const e = new Error('aborted');
              e.name = 'AbortError';
              reject(e);
            });
          }
        });
      }
      if (shouldFail) {
        return {
          ok: false,
          status: 500,
          headers: { get: () => 'application/json' },
          body: null,
          text: async () => JSON.stringify({ error: { message: 'upstream down' } })
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        body: null,
        text: async () => JSON.stringify({ choices: [{ message: { content: 'پاسخ موفق بعد از تلاش مجدد' }, finish_reason: 'stop' }] })
      };
    }
  });
  await h.ctrl.init();
  await h.ctrl.saveProviderForm({
    id: 'openrouter',
    preset: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'test-model'
  }, 'sk-or-v1-testkey1234567890abcd');

  // 1) Failed message is persisted and retryable without duplicating user message
  const failRes = await h.ctrl.sendMessage('برنامه فردا را بررسی کن');
  assert.equal(failRes.ok, false);
  const failedAssistant = h.ctrl.state.messages.find(m => m.role === 'assistant');
  assert.ok(failedAssistant);
  assert.equal(failedAssistant.metadata.status, 'failed');

  // 2) Retry succeeds and does NOT duplicate user message or include failed assistant stub in payload
  shouldFail = false;
  capturedBodies.length = 0;
  const retryRes = await h.ctrl.retryMessage(failedAssistant.id);
  assert.equal(retryRes.ok, true);
  assert.equal(h.ctrl.state.messages.filter(m => m.role === 'user').length, 1);
  assert.ok(capturedBodies.length === 1);
  const sentUserMsgs = capturedBodies[0].messages.filter(m => m.role === 'user');
  assert.equal(sentUserMsgs.length, 1);
  assert.equal(capturedBodies[0].messages.filter(m => m.role === 'assistant').length, 0);

  // 3) Cancel mid-flight saves interrupted outcome exactly once
  shouldFail = 'stream-abort';
  const inflight = h.ctrl.sendMessage('یک سؤال طولانی');
  await new Promise(r => setTimeout(r, 15));
  assert.equal(h.ctrl.state.streaming, true);
  h.ctrl.onAppHidden();
  h.ctrl.cancelStream('user');
  const cancelRes = await inflight;
  assert.equal(cancelRes.ok, false);
  assert.equal(cancelRes.code, 'CANCELLED');
  const interrupted = h.ctrl.state.messages.filter(m => m.metadata && m.metadata.status === 'interrupted');
  assert.equal(interrupted.length, 1);
  assert.equal(interrupted[0].metadata.backgroundInterrupted, true);
  if (resolveSlow) resolveSlow({ ok: true, status: 200, text: async () => '{}' });
});

test('memory management: consent required, secret rejection, global toggle, strict separation from conversations', async () => {
  const capturedContextCalls = [];
  const h = makeTestHarness({ platform: 'pwa' });
  const origBuild = h.aiCore.context.buildContext.bind(h.aiCore.context);
  h.aiCore.context.buildContext = async (opts) => {
    capturedContextCalls.push(opts);
    return origBuild(opts);
  };
  await h.ctrl.init();
  await h.ctrl.saveProviderForm({
    id: 'openrouter',
    preset: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'test-model'
  }, 'sk-or-v1-testkey1234567890abcd');

  const conv = await h.ctrl.createConversation('گفتگوی جدا از حافظه');

  // Consent required
  h.ctrl.openMemoryForm('');
  const noConsent = await h.ctrl.saveMemoryForm({ category: 'study_goal', content: 'رتبه برتر', consentGranted: false });
  assert.equal(noConsent.ok, false);
  assert.equal(noConsent.code, 'CONSENT_REQUIRED');

  // Secret rejected
  const badMem = await h.ctrl.saveMemoryForm({ category: 'study_goal', content: 'token: sk-proj-9999999999999999999999', consentGranted: true });
  assert.equal(badMem.ok, false);
  assert.equal(badMem.code, 'SECRET_REJECTED');

  // Save valid memory
  const okMem = await h.ctrl.saveMemoryForm({ category: 'free_hours', memoryKey: 'عصرها', content: 'ساعت ۱۷ تا ۲۰ آزادم', consentGranted: true });
  assert.equal(okMem.ok, true);
  assert.equal(h.ctrl.state.memories.length, 1);

  // Conversations are never auto-saved as memory
  await h.ctrl.sendMessage('سلام');
  assert.equal(h.ctrl.state.memories.length, 1);
  assert.equal(capturedContextCalls[0].includeMemories, true);

  // Global disable toggle passes includeMemories: false
  await h.ctrl.setMemoryEnabled(false);
  await h.ctrl.sendMessage('دوباره سلام');
  assert.equal(capturedContextCalls[1].includeMemories, false);

  // Clear all memories keeps conversations untouched
  const cleared = await h.ctrl.clearAllMemories();
  assert.equal(cleared.ok, true);
  assert.equal(h.ctrl.state.memories.length, 0);
  assert.ok(h.ctrl.state.conversations.some(c => c.id === conv.id));
});

test('theme-aware CSS, index.html hooks, service worker APP_SHELL, and PWA sync parity', () => {
  // CSS uses existing theme variables (no hardcoded dark background override)
  assert.ok(smartAiUi.AI_UI_CSS.includes('var(--surface'));
  assert.ok(smartAiUi.AI_UI_CSS.includes('var(--text'));
  assert.ok(smartAiUi.AI_UI_CSS.includes('var(--accent'));
  assert.ok(smartAiUi.AI_UI_CSS.includes('prefers-reduced-motion'));
  assert.ok(!smartAiUi.AI_UI_CSS.includes('#0f172a'));
  assert.ok(!smartAiUi.AI_UI_CSS.includes('#0b1120'));

  const indexHtml = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/index.html'), 'utf8');
  assert.ok(indexHtml.includes('<script src="smart_ai_ui.js"></script>'));
  assert.ok(indexHtml.indexOf('smart_ai_providers.js') < indexHtml.indexOf('smart_ai_ui.js'));
  assert.ok(indexHtml.includes('data-testid="topbar_ai_btn"'));
  assert.ok(indexHtml.includes('data-testid="drawer_ai_btn"'));
  assert.ok(indexHtml.includes('data-testid="more_ai_tile"'));
  assert.ok(indexHtml.includes("if (UI.moreSub === 'ai' && window.SMART_AI_UI)"));
  assert.ok(indexHtml.includes('window.SMART_AI_UI.handleBack()'));
  assert.ok(indexHtml.includes('window.SMART_AI_UI.onAppHidden()'));
  assert.ok(indexHtml.includes('window.SMART_AI_UI.onAppResume()'));
  assert.ok(indexHtml.includes('window.SMART_AI_UI.init('));

  const swJs = fs.readFileSync(path.join(rootDir, 'pwa/sw.js'), 'utf8');
  assert.ok(swJs.includes("const CACHE_NAME = 'pag-smart-sheet-pwa-v5.6.0';"));
  assert.ok(swJs.includes("'./smart_ai_ui.js'"));

  const androidAsset = fs.readFileSync(path.join(rootDir, 'app/src/main/assets/smart_ai_ui.js'), 'utf8');
  const pwaAssetPath = path.join(rootDir, 'pwa/smart_ai_ui.js');
  if (fs.existsSync(pwaAssetPath)) {
    const pwaAsset = fs.readFileSync(pwaAssetPath, 'utf8');
    assert.equal(pwaAsset, androidAsset, 'pwa/smart_ai_ui.js must stay synced with Android asset');
  }
});

test('Phase 4A UI: compact chat chrome & single-row teacher chips, next-week one-action apply/conflict/dedup/undo/jump, and offline card', async () => {
  // 1) Compact CSS & single-row horizontal teacher chips
  assert.ok(smartAiUi.AI_UI_CSS.includes('.sai-teacher-chips'));
  assert.ok(smartAiUi.AI_UI_CSS.includes('overflow-x:auto'));
  assert.ok(smartAiUi.AI_UI_CSS.includes('white-space:nowrap'));
  assert.ok(smartAiUi.AI_UI_CSS.includes('.sai-offline-card'));
  assert.ok(smartAiUi.AI_UI_CSS.includes('.sai-plan-card'));

  // Next week days starting Saturday 2026-12-19..2026-12-25 for today 2026-12-17
  let hostTasks = [
    { id: 'existing_next', title: 'مرور موجود', date: '2026-12-19', from: '16:00', to: '17:00', catId: 1, done: false }
  ];
  let scheduledWeekOffset = null;
  let seq = 1;
  const planPayload = {
    tasks: [
      { title: 'تست ریاضی هفته آینده', date: '2026-12-19', from: '16:30', to: '17:30', catId: 1 },
      { title: 'مرور فیزیک هفته آینده', date: '2026-12-20', from: '18:00', to: '19:00', catId: 2 }
    ]
  };
  const env = {
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify({
        choices: [{
          message: {
            content: 'برنامه هفته آینده آماده شد:\n```json\n' + JSON.stringify(planPayload) + '\n```'
          },
          finish_reason: 'stop'
        }]
      })
    })
  };
  const storage = smartAiCoreMod.createMemoryStorageAdapter();
  const aiCore = smartAiCoreMod.createSmartAiCore({ storageAdapter: storage, env });
  aiCore.bindHost({
    readSnapshot: () => ({
      tasks: hostTasks.map(x => ({ ...x })),
      exams: [],
      sessions: [],
      categories: [{ id: 1, name: 'ریاضی' }, { id: 2, name: 'فیزیک' }],
      todayKey: '2026-12-17',
      tomorrowKey: '2026-12-18'
    }),
    readCategoryIds: () => [1, 2],
    applyTasks: (items) => {
      const ids = [];
      items.forEach((item) => {
        const id = 'ai_t_' + (seq++);
        hostTasks.push({ id, ...item });
        ids.push(id);
      });
      return { ok: true, appliedTaskIds: ids, previousSnapshot: [] };
    },
    removeTasksByIds: (ids) => {
      const set = new Set(ids);
      hostTasks = hostTasks.filter(t => !set.has(t.id));
      return { ok: true };
    },
    replaceTasksForDates: (dates, items) => {
      const dateSet = new Set(dates);
      const removed = hostTasks.filter(t => dateSet.has(t.date));
      hostTasks = hostTasks.filter(t => !dateSet.has(t.date));
      const ids = [];
      items.forEach((item) => {
        const id = 'ai_rep_' + (seq++);
        hostTasks.push({ id, ...item });
        ids.push(id);
      });
      return { ok: true, appliedTaskIds: ids, previousSnapshot: removed };
    },
    restoreTasksSnapshot: (prev, addedIds) => {
      const aSet = new Set(addedIds || []);
      hostTasks = hostTasks.filter(t => !aSet.has(t.id));
      (prev || []).forEach(t => hostTasks.push(t));
      return { ok: true };
    },
    openScheduledWeek: (offset) => {
      scheduledWeekOffset = offset;
    }
  });
  const providers = smartAiProvidersMod.createProviderEngine({
    aiCore,
    env,
    sleepFn: async () => {}
  });

  const prevGlobals = {
    SMART_AI: globalThis.SMART_AI,
    SMART_AI_PROVIDERS: globalThis.SMART_AI_PROVIDERS,
    SMART_AI_INTELLIGENCE: globalThis.SMART_AI_INTELLIGENCE
  };
  globalThis.SMART_AI = aiCore;
  globalThis.SMART_AI_PROVIDERS = providers;
  globalThis.SMART_AI_INTELLIGENCE = smartAiIntelMod;

  try {
    const ctrl = smartAiUi.init({
      getIntelligenceInput: () => ({
        today: '2026-12-17',
        existingTasks: hostTasks.map(x => ({ ...x })),
        events: [],
        exams: [],
        categories: [{ id: 1, name: 'ریاضی' }, { id: 2, name: 'فیزیک' }],
        dailyGoalHours: 3
      }),
      toast: () => {},
      openScheduledWeek: (offset) => {
        scheduledWeekOffset = offset;
      }
    });
    await ctrl.init();
    await ctrl.saveProviderForm({
      id: 'openrouter',
      preset: 'openrouter',
      label: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'test-model'
    }, 'sk-or-v1-testkey1234567890abcd');

    // Render Providers on PWA -> shows unsupported offline badge
    ctrl.setSubView('providers');
    const pwaProvHtml = smartAiUi.render();
    assert.ok(pwaProvHtml.includes('data-testid="sai_offline_model_card"'));
    assert.ok(pwaProvHtml.includes('در این نسخه پشتیبانی نمی‌شود'));

    // Send message returning next-week JSON plan
    ctrl.setSubView('chat');
    const sendRes = await ctrl.sendMessage('برنامه هفته آینده برایم بساز');
    assert.equal(sendRes.ok, true);
    const assistantMsg = ctrl.state.messages.find(m => m.role === 'assistant');
    assert.ok(assistantMsg && assistantMsg.metadata && assistantMsg.metadata.proposedPlan);
    assert.equal(assistantMsg.metadata.proposedPlan.valid, true);

    const chatHtml = smartAiUi.render();
    assert.ok(chatHtml.includes('وارد کردن برنامه به برنامه‌های درسی'));

    // 2) First click detects conflict on 2026-12-19 and prompts merge/replace without mutating schedule
    const msgKey = assistantMsg.id;
    const conflictPrompt = await ctrl.applyChatPlanToNextWeek(msgKey);
    assert.equal(conflictPrompt.ok, false);
    assert.equal(conflictPrompt.code, 'CONFLICT_CONFIRM_REQUIRED');
    assert.equal(hostTasks.length, 1);

    // 3) Confirm merge adds the 2 next-week tasks, sets banner + duplicate lock
    const applied = await ctrl.applyChatPlanToNextWeek(msgKey, 'add');
    assert.equal(applied.ok, true);
    assert.equal(hostTasks.length, 3);
    assert.ok(ctrl.state.lastAppliedPlanBanner);
    assert.equal(ctrl.state.lastAppliedPlanBanner.text, 'برنامه با موفقیت به هفته آینده اضافه شد.');

    // 4) Duplicate click on same plan signature is blocked cleanly
    const dup = await ctrl.applyChatPlanToNextWeek(msgKey);
    assert.equal(dup.ok, false);
    assert.equal(dup.code, 'ALREADY_APPLIED');
    assert.equal(hostTasks.length, 3);

    // 5) Jump to Week Schedule opens offset +1
    ctrl.openNextWeekSchedule();
    assert.equal(scheduledWeekOffset, 1);

    // 6) Undo removes applied batch and restores pre-apply state
    const undone = await ctrl.undoPlanBatch(applied.batchId, true);
    assert.equal(undone.ok, true);
    assert.equal(hostTasks.length, 1);
    assert.equal(hostTasks[0].id, 'existing_next');
  } finally {
    globalThis.SMART_AI = prevGlobals.SMART_AI;
    globalThis.SMART_AI_PROVIDERS = prevGlobals.SMART_AI_PROVIDERS;
    globalThis.SMART_AI_INTELLIGENCE = prevGlobals.SMART_AI_INTELLIGENCE;
  }
});

test('Phase 4B UI QA: mobile keyboard CSS, offline speed/license card, replace conflict, metadata preservation, and restart dedup', async () => {
  // 1) Compact CSS keeps composer visible on short soft-keyboard viewports
  assert.ok(smartAiUi.AI_UI_CSS.includes('min-height:240px'));
  assert.ok(smartAiUi.AI_UI_CSS.includes('@media (max-height: 520px)'));
  assert.ok(smartAiUi.AI_UI_CSS.includes('.sai-textarea{max-height:76px'));

  let hostTasks = [
    { id: 'old_sat', title: 'برنامه قبلی شنبه', date: '2026-12-19', from: '09:00', to: '10:00', catId: 1, done: false }
  ];
  let seq = 1;
  const planPayload = {
    tasks: [
      { title: 'جمع‌بندی حسابان', date: '2026-12-19', from: '16:00', to: '17:30', catId: 1, actType: 'test', testCount: 25, desc: 'فصل مشتق', repeatWeekly: true },
      { title: 'مرور حرکت', date: '2026-12-20', from: '18:00', to: '19:00', catId: 2, actType: 'review', desc: 'تست زمان‌دار' }
    ]
  };
  let hasMockKey = false;
  let env;
  const androidBridgeMock = {
    aiStoreStatus: () => '{}',
    aiDbStatus: () => '{}',
    aiKeyList: () => '{}',
    aiKeySet: () => {
      hasMockKey = true;
      return JSON.stringify({ ok: true, hasKey: true, hint: '••••cdef' });
    },
    aiKeyStatus: () => JSON.stringify({ ok: true, hasKey: hasMockKey, hint: hasMockKey ? '••••cdef' : '' }),
    aiHttpRequest: (reqId, _specJson, cbId) => {
      queueMicrotask(() => {
        env.__smartAiHttpCallback(cbId, JSON.stringify({
          type: 'done',
          requestId: reqId,
          ok: true,
          status: 200,
          body: JSON.stringify({
            choices: [{ message: { content: '```json\n' + JSON.stringify(planPayload) + '\n```' }, finish_reason: 'stop' }]
          })
        }));
      });
      return JSON.stringify({ ok: true, started: true });
    },
    aiHttpCancel: () => true,
    offlineAiGetStatus: () => JSON.stringify({
      ok: true,
      supported: true,
      modelId: 'qwen3-0.6b-litertlm',
      modelName: 'Qwen3-0.6B (LiteRT-LM)',
      modelLicense: 'Apache-2.0',
      state: 'downloading',
      expectedBytes: 613722264,
      downloadedBytes: 250 * 1024 * 1024,
      speedBytesPerSec: 3.5 * 1024 * 1024,
      progressPct: 43,
      downloaded: false,
      verified: false,
      backend: 'cpu',
      abiSupported: true,
      hasEnoughSpace: true,
      totalRamMb: 4096,
      availRamMb: 2048
    }),
    offlineAiChatStart: () => '{"ok":true}',
    offlineAiChatCancel: () => true
  };
  env = {
    AndroidBridge: androidBridgeMock,
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify({
        choices: [{ message: { content: '```json\n' + JSON.stringify(planPayload) + '\n```' }, finish_reason: 'stop' }]
      })
    })
  };
  const storage = smartAiCoreMod.createMemoryStorageAdapter();
  const bindHostFns = (core) => {
    core.bindHost({
      readSnapshot: () => ({
        tasks: hostTasks.map(x => ({ ...x })),
        exams: [],
        sessions: [],
        categories: [{ id: 1, name: 'ریاضی' }, { id: 2, name: 'فیزیک' }],
        todayKey: '2026-12-17',
        tomorrowKey: '2026-12-18'
      }),
      readCategoryIds: () => [1, 2],
      applyTasks: (items) => {
        const ids = [];
        items.forEach((item) => {
          const id = 'ai_m_' + (seq++);
          hostTasks.push({ id, ...item });
          ids.push(id);
        });
        return { ok: true, appliedTaskIds: ids, previousSnapshot: [] };
      },
      replaceTasksForDates: (dates, items) => {
        const dateSet = new Set(dates);
        const removed = hostTasks.filter(t => dateSet.has(t.date));
        hostTasks = hostTasks.filter(t => !dateSet.has(t.date));
        const ids = [];
        items.forEach((item) => {
          const id = 'ai_r_' + (seq++);
          hostTasks.push({ id, ...item });
          ids.push(id);
        });
        return { ok: true, appliedTaskIds: ids, previousSnapshot: removed };
      },
      restoreTasksSnapshot: (prev, addedIds) => {
        const aSet = new Set(addedIds || []);
        hostTasks = hostTasks.filter(t => !aSet.has(t.id));
        (prev || []).forEach(t => hostTasks.push(t));
        return { ok: true };
      }
    });
  };
  const aiCore1 = smartAiCoreMod.createSmartAiCore({ storageAdapter: storage, platform: 'android', env });
  bindHostFns(aiCore1);
  const prov1 = smartAiProvidersMod.createProviderEngine({ aiCore: aiCore1, env, sleepFn: async () => {} });

  const prevGlobals = {
    SMART_AI: globalThis.SMART_AI,
    SMART_AI_PROVIDERS: globalThis.SMART_AI_PROVIDERS,
    SMART_AI_INTELLIGENCE: globalThis.SMART_AI_INTELLIGENCE
  };
  globalThis.SMART_AI = aiCore1;
  globalThis.SMART_AI_PROVIDERS = prov1;
  globalThis.SMART_AI_INTELLIGENCE = smartAiIntelMod;

  try {
    const ctrl1 = smartAiUi.init({
      reset: true,
      getIntelligenceInput: () => ({ today: '2026-12-17', existingTasks: hostTasks.map(x => ({ ...x })), events: [], exams: [], categories: [{ id: 1, name: 'ریاضی' }, { id: 2, name: 'فیزیک' }] }),
      toast: () => {}
    });
    await ctrl1.init();

    // 2) Providers view renders downloading speed, required storage ~713 MB, Apache-2.0, and experimental GPU label
    ctrl1.setSubView('providers');
    const offHtml = smartAiUi.render();
    assert.ok(offHtml.includes('مگابایت/ثانیه'));
    assert.ok(offHtml.includes('Apache-2.0'));
    assert.ok(offHtml.includes('GPU (آزمایشی'));

    await ctrl1.saveProviderForm({ id: 'openai', preset: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' }, 'sk-test1234567890abcdef');
    ctrl1.setSubView('chat');
    const sendRes = await ctrl1.sendMessage('برنامه هفته بعد');
    assert.equal(sendRes.ok, true);
    const aMsg = ctrl1.state.messages.find(m => m.role === 'assistant');

    // 3) Confirm 'replace' replaces conflicting 2026-12-19 task and preserves all metadata fields
    const rep = await ctrl1.applyChatPlanToNextWeek(aMsg.id, 'replace');
    assert.equal(rep.ok, true);
    assert.equal(hostTasks.length, 2);
    assert.equal(hostTasks[0].title, 'جمع‌بندی حسابان');
    assert.equal(hostTasks[0].actType, 'test');
    assert.equal(hostTasks[0].testCount, 25);
    assert.equal(hostTasks[0].desc, 'فصل مشتق');
    assert.equal(hostTasks[0].repeatWeekly, true);

    // 4) Re-init controller on same persisted storage -> duplicate apply remains blocked!
    const aiCore2 = smartAiCoreMod.createSmartAiCore({ storageAdapter: storage, platform: 'android', env });
    bindHostFns(aiCore2);
    const prov2 = smartAiProvidersMod.createProviderEngine({ aiCore: aiCore2, env, sleepFn: async () => {} });
    globalThis.SMART_AI = aiCore2;
    globalThis.SMART_AI_PROVIDERS = prov2;
    const ctrl2 = smartAiUi.createAiUiController({
      aiCore: aiCore2,
      providers: prov2,
      intelligence: smartAiIntelMod,
      getIntelligenceInput: () => ({ today: '2026-12-17', existingTasks: hostTasks.map(x => ({ ...x })), events: [], exams: [], categories: [{ id: 1, name: 'ریاضی' }, { id: 2, name: 'فیزیک' }] })
    });
    await ctrl2.init();
    const dupAfterRestart = await ctrl2.applyChatPlanToNextWeek(aMsg.id, 'add');
    assert.equal(dupAfterRestart.ok, false);
    assert.equal(dupAfterRestart.code, 'ALREADY_APPLIED');
    assert.equal(hostTasks.length, 2);

    // 5) Undo restores the original pre-replace task
    const undone = await ctrl2.undoPlanBatch(rep.batchId, true);
    assert.equal(undone.ok, true);
    assert.equal(hostTasks.length, 1);
    assert.equal(hostTasks[0].id, 'old_sat');
  } finally {
    globalThis.SMART_AI = prevGlobals.SMART_AI;
    globalThis.SMART_AI_PROVIDERS = prevGlobals.SMART_AI_PROVIDERS;
    globalThis.SMART_AI_INTELLIGENCE = prevGlobals.SMART_AI_INTELLIGENCE;
  }
});

test('Gemini preset UI, tool calling in sendMessage, generalized multi-date import with topic/priority, dedup, and Undo', async () => {
  let hostTasks = [
    { id: 'ex_today', title: 'مرور ریاضی', date: '2026-12-17', from: '15:00', to: '16:00', catId: 1, actType: 'review', done: false }
  ];
  let seq = 1;
  let scheduledWeekOffset = null;
  let callNum = 0;

  const env = {
    fetch: async (url, opts) => {
      callNum++;
      const body = opts.body ? JSON.parse(opts.body) : {};
      if (callNum === 1) {
        assert.equal(opts.headers['x-goog-api-key'], 'AIzaSyTestUiFlowKey1234567890');
        assert.equal(opts.headers.Authorization, undefined);
        return {
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          text: async () => JSON.stringify({
            id: 'int_ui_1',
            status: 'requires_action',
            outputs: [{ type: 'function_call', id: 'fc_ui_1', name: 'get_free_busy_slots', arguments: { startDate: '2026-12-17', endDate: '2026-12-17' } }]
          })
        };
      }
      assert.equal(body.previous_interaction_id, 'int_ui_1');
      assert.equal(body.input[0].type, 'function_result');
      const freeResult = JSON.parse(body.input[0].result);
      assert.equal(freeResult.ok, true);
      assert.ok(Array.isArray(freeResult.days) && freeResult.days.length === 1);
      assert.ok(Array.isArray(freeResult.days[0].busySlots) && freeResult.days[0].busySlots.length === 1);

      const payload = {
        planTitle: 'برنامه فردا و پس‌فردا',
        proposedTasks: [
          { title: 'مرور ریاضی', date: '2026-12-17', from: '15:00', to: '16:00', catName: 'ریاضی', actType: 'review' }, // exact duplicate
          { title: 'تست الکتریسیته', topic: 'مدار تک‌حلقه', date: '2026-12-18', from: '17:00', to: '18:30', catName: 'فیزیک', actType: 'تست', priority: 'high', testCount: 20, desc: 'سوالات علامت‌دار' },
          { title: 'تاریخ نامعتبر', date: '2026-02-31', from: '09:00', to: '10:00' } // partial invalid
        ]
      };
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify({
          id: 'int_ui_2',
          status: 'completed',
          outputs: [{ type: 'text', text: 'برنامه بر اساس زمان‌های خالی شما آماده شد:\n```json\n' + JSON.stringify(payload) + '\n```' }]
        })
      };
    }
  };

  const storage = smartAiCoreMod.createMemoryStorageAdapter();
  const aiCore = smartAiCoreMod.createSmartAiCore({ storageAdapter: storage, platform: 'pwa', env });
  aiCore.bindHost({
    readSnapshot: () => ({ tasks: hostTasks.map(x => ({ ...x })), categories: [{ id: 1, name: 'ریاضی' }, { id: 2, name: 'فیزیک' }], todayKey: '2026-12-17', tomorrowKey: '2026-12-18' }),
    readCategoryIds: () => [1, 2],
    applyTasks: (items) => {
      const ids = [];
      items.forEach(item => { const id = 'ai_g_' + (seq++); hostTasks.push({ id, ...item }); ids.push(id); });
      return { ok: true, appliedTaskIds: ids, previousSnapshot: [] };
    },
    replaceTasksForDates: (dates, items) => {
      const dSet = new Set(dates);
      const removed = hostTasks.filter(t => dSet.has(t.date));
      hostTasks = hostTasks.filter(t => !dSet.has(t.date));
      const ids = [];
      items.forEach(item => { const id = 'ai_gr_' + (seq++); hostTasks.push({ id, ...item }); ids.push(id); });
      return { ok: true, appliedTaskIds: ids, previousSnapshot: removed };
    },
    restoreTasksSnapshot: (prev, addedIds) => {
      const aSet = new Set(addedIds || []);
      hostTasks = hostTasks.filter(t => !aSet.has(t.id));
      (prev || []).forEach(t => hostTasks.push(t));
      return { ok: true };
    },
    removeTasksByIds: (ids) => {
      const rSet = new Set(ids || []);
      hostTasks = hostTasks.filter(t => !rSet.has(t.id));
      return { ok: true };
    },
    openScheduledWeek: (off) => { scheduledWeekOffset = off; }
  });
  const providers = smartAiProvidersMod.createProviderEngine({ aiCore, env, sleepFn: async () => {} });
  const prevGlobals = { SMART_AI: globalThis.SMART_AI, SMART_AI_PROVIDERS: globalThis.SMART_AI_PROVIDERS, SMART_AI_INTELLIGENCE: globalThis.SMART_AI_INTELLIGENCE };
  globalThis.SMART_AI = aiCore;
  globalThis.SMART_AI_PROVIDERS = providers;
  globalThis.SMART_AI_INTELLIGENCE = smartAiIntelMod;

  try {
    const ctrl = smartAiUi.init({
      reset: true,
      getIntelligenceInput: () => ({
        today: '2026-12-17',
        tomorrowKey: '2026-12-18',
        existingTasks: hostTasks.map(x => ({ ...x })),
        categories: [{ id: 1, name: 'ریاضی' }, { id: 2, name: 'فیزیک' }],
        dailyGoalHours: 3
      }),
      toast: () => {},
      openScheduledWeek: (off) => { scheduledWeekOffset = off; }
    });
    await ctrl.init();

    // Open Gemini preset -> defaults to gemini-2.5-flash & x-goog-api-key
    ctrl.openProviderForm('gemini');
    assert.equal(ctrl.state.providerForm.model, 'gemini-2.5-flash');
    assert.equal(ctrl.state.providerForm.authScheme, 'x-goog-api-key');

    await ctrl.saveProviderForm({}, 'AIzaSyTestUiFlowKey1234567890');
    ctrl.setSubView('providers');
    const provHtml = smartAiUi.render();
    assert.ok(provHtml.includes('Gemini Native'));
    assert.ok(provHtml.includes('gemini-2.5-flash'));

    // Send chat message triggering tool call + current-week date plan (2026-12-18 = Friday of current week -> offset 0!)
    ctrl.setSubView('chat');
    const sRes = await ctrl.sendMessage('برای فردا برنامه‌ریزی کن');
    assert.equal(sRes.ok, true);
    assert.equal(sRes.toolsUsed.length, 1);
    assert.ok(sRes.proposedPlan && sRes.proposedPlan.valid);
    assert.equal(sRes.proposedPlan.tasks.length, 1); // duplicate filtered
    assert.equal(sRes.proposedPlan.duplicateCount, 1);
    assert.equal(sRes.proposedPlan.skippedInvalid.length, 1);
    assert.equal(sRes.proposedPlan.targetWeekOffset, 0);

    const chatHtml = smartAiUi.render();
    assert.ok(chatHtml.includes('وارد کردن برنامه به برنامه‌های درسی'));
    assert.ok(chatHtml.includes('مدار تک‌حلقه'));
    assert.ok(chatHtml.includes('اولویت بالا'));

    // Apply generalized plan -> adds 1 non-duplicate task to host, reports skipped counts & jumps to week offset 0
    const aMsg = ctrl.state.messages.find(m => m.role === 'assistant');
    const impRes = await ctrl.applyChatPlan(aMsg.id);
    assert.equal(impRes.ok, true);
    assert.equal(impRes.appliedCount, 1);
    assert.equal(impRes.duplicateSkipped, 1);
    assert.equal(impRes.invalidSkipped, 1);
    assert.equal(impRes.targetWeekOffset, 0);
    assert.equal(hostTasks.length, 2);
    assert.equal(hostTasks[1].topic, 'مدار تک‌حلقه');
    assert.equal(hostTasks[1].priority, 'high');

    ctrl.openNextWeekSchedule();
    assert.equal(scheduledWeekOffset, 0);

    // Undo restores exact prior state
    const uRes = await ctrl.undoPlanBatch(impRes.batchId, true);
    assert.equal(uRes.ok, true);
    assert.equal(hostTasks.length, 1);
  } finally {
    globalThis.SMART_AI = prevGlobals.SMART_AI;
    globalThis.SMART_AI_PROVIDERS = prevGlobals.SMART_AI_PROVIDERS;
    globalThis.SMART_AI_INTELLIGENCE = prevGlobals.SMART_AI_INTELLIGENCE;
  }
});


