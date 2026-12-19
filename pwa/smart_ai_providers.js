/**
 * Smart AI Assistant — Phase 2: Modular OpenAI-Compatible AI Provider Engine
 *
 * Reuses Phase 1 infrastructure (`SMART_AI.platform`, `SMART_AI.storage`,
 * `SMART_AI.security`, `SMART_AI.context`, `SMART_AI.plans`, `SMART_AI.providers`).
 *
 * Security boundaries:
 *   - Android: raw API keys stay in Android Keystore; requests go through AndroidBridge.aiHttpRequest.
 *   - Desktop: raw API keys stay in Electron safeStorage; requests go through SMART_AI_DESKTOP IPC.
 *   - PWA/Web: raw API keys stay strictly inside a private closure Map in volatile session memory
 *     (NEVER localStorage, IndexedDB, service worker caches, or backups). Refreshing/closing removes them.
 *   - All endpoints MUST use public HTTPS (no http/file/javascript/data, no credentials, no private hosts).
 *   - All model outputs are treated as untrusted text/JSON; never eval'd or written directly to app DB.
 */
(function (global) {
  'use strict';

  var PREF_CONFIGS_KEY = 'provider_configs_v1';
  var PREF_ACTIVE_KEY = 'active_provider_id_v1';
  var SAFE_PROVIDER_ID_RE = /^[a-z0-9_-]{2,32}$/;
  var SAFE_MODEL_ID_RE = /^[A-Za-z0-9._:/+-]{1,128}$/;
  var SECRET_REDACT_RE = /(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{16,}|ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\s+[A-Za-z0-9._~+/-]{8,}=*|x-goog-api-key\s*[:=]\s*[A-Za-z0-9._~+/-]{8,})/gi;

  var DEFAULT_TIMEOUT_MS = 30000;
  var MIN_TIMEOUT_MS = 3000;
  var MAX_TIMEOUT_MS = 120000;
  var DEFAULT_MAX_RETRIES = 2;
  var MAX_ALLOWED_RETRIES = 3;
  var MAX_RESPONSE_CHARS = 2 * 1024 * 1024;
  var MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
  var MAX_TOOL_ROUNDS = 4;
  var PWA_VOLATILE_KEY_NOTICE = 'کلید API در نسخه وب/PWA فقط در حافظه موقت جلسه نگهداری می‌شود و با تازه‌سازی یا بستن صفحه پاک خواهد شد.';
  var PWA_CORS_NOTICE = 'در نسخه وب/PWA به دلیل محدودیت CORS مرورگر، برخی ارائه‌دهندگان (مثل OpenAI، Groq، Together و DeepSeek) ممکن است درخواست مستقیم را مسدود کنند؛ برای اتصال پایدار در مرورگر از Android/Desktop یا یک درگاه HTTPS مورد اعتماد خودتان استفاده کنید.';
  var PWA_PROXY_DISCLOSURE_NOTICE = 'در نسخه وب/PWA هنگام استفاده از نشانی سفارشی یا Proxy، تمام پیام‌ها و کلید API جلسه به سرور HTTPS انتخاب‌شده توسط شما ارسال می‌شوند و آن سرور می‌تواند محتوای درخواست را مشاهده کند. پیش از ادامه باید این مورد را صراحتاً تأیید کنید.';

  var PROVIDER_PRESETS = Object.freeze({
    gemini: Object.freeze({
      id: 'gemini',
      label: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      defaultModel: 'gemini-2.5-flash',
      authScheme: 'x-goog-api-key',
      apiFormat: 'gemini_interactions',
      supportsStreaming: true,
      supportsModelDiscovery: true,
      supportsJsonMode: true,
      supportsTools: true,
      corsSupport: 'direct_often_supported',
      chatPath: '/interactions',
      modelsPath: '/models',
      extraHeaders: {}
    }),
    openai: Object.freeze({
      id: 'openai',
      label: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      defaultModel: '',
      authScheme: 'bearer',
      apiFormat: 'openai_chat',
      supportsStreaming: true,
      supportsModelDiscovery: true,
      supportsJsonMode: true,
      supportsTools: true,
      corsSupport: 'proxy_recommended',
      chatPath: '/chat/completions',
      modelsPath: '/models',
      extraHeaders: {}
    }),
    openrouter: Object.freeze({
      id: 'openrouter',
      label: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      defaultModel: '',
      supportsStreaming: true,
      supportsModelDiscovery: true,
      supportsJsonMode: true,
      corsSupport: 'direct_often_supported',
      chatPath: '/chat/completions',
      modelsPath: '/models',
      extraHeaders: { 'X-Title': 'PAG Smart Sheet' }
    }),
    groq: Object.freeze({
      id: 'groq',
      label: 'Groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      defaultModel: '',
      supportsStreaming: true,
      supportsModelDiscovery: true,
      supportsJsonMode: true,
      corsSupport: 'proxy_recommended',
      chatPath: '/chat/completions',
      modelsPath: '/models',
      extraHeaders: {}
    }),
    together: Object.freeze({
      id: 'together',
      label: 'Together AI',
      baseUrl: 'https://api.together.xyz/v1',
      defaultModel: '',
      supportsStreaming: true,
      supportsModelDiscovery: true,
      supportsJsonMode: false,
      corsSupport: 'proxy_recommended',
      chatPath: '/chat/completions',
      modelsPath: '/models',
      extraHeaders: {}
    }),
    deepseek: Object.freeze({
      id: 'deepseek',
      label: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      defaultModel: '',
      supportsStreaming: true,
      supportsModelDiscovery: true,
      supportsJsonMode: true,
      corsSupport: 'proxy_recommended',
      chatPath: '/chat/completions',
      modelsPath: '/models',
      extraHeaders: {}
    }),
    custom: Object.freeze({
      id: 'custom',
      label: 'Custom OpenAI-Compatible',
      baseUrl: '',
      defaultModel: '',
      supportsStreaming: true,
      supportsModelDiscovery: true,
      supportsJsonMode: false,
      corsSupport: 'depends_on_server',
      chatPath: '/chat/completions',
      modelsPath: '/models',
      extraHeaders: {}
    }),
    offline_local: Object.freeze({
      id: 'offline_local',
      kind: 'local',
      label: 'مدل آفلاین دستگاه (Qwen3-0.6B)',
      baseUrl: '',
      defaultModel: 'qwen3-0.6b-litertlm',
      requiresAuth: false,
      supportsStreaming: true,
      supportsModelDiscovery: false,
      supportsJsonMode: false,
      corsSupport: 'not_applicable',
      chatPath: '',
      modelsPath: '',
      extraHeaders: {}
    })
  });

  var OFFLINE_UNSUPPORTED_MSG = 'در این نسخه پشتیبانی نمی‌شود';
  var OFFLINE_MODEL_ID = 'qwen3-0.6b-litertlm';
  var OFFLINE_MODEL_NAME = 'Qwen3-0.6B (LiteRT-LM)';
  var OFFLINE_MODEL_BYTES = 613722264;
  var OFFLINE_MODEL_LICENSE = 'Apache-2.0';
  var OFFLINE_MODEL_REPO = 'litert-community/Qwen3-0.6B';

  var RETRYABLE_CODES = {
    RATE_LIMIT: true,
    SERVER_ERROR: true,
    NETWORK_UNAVAILABLE: true
  };

  var ALLOWED_ROLES = { system: true, user: true, assistant: true };

  function cleanStr(v, maxLen) {
    return String(v == null ? '' : v).trim().slice(0, maxLen);
  }

  function makeReqId(prefix) {
    var rnd = '';
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      var arr = new Uint8Array(6);
      crypto.getRandomValues(arr);
      for (var i = 0; i < arr.length; i++) rnd += arr[i].toString(16).padStart(2, '0');
    } else {
      rnd = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
    }
    return prefix + '_' + Date.now().toString(36) + '_' + rnd;
  }

  function redactTextUnlimited(text, rawKey) {
    var out = String(text == null ? '' : text);
    if (rawKey && rawKey.length >= 4) {
      out = out.split(rawKey).join('[REDACTED]');
    }
    out = out.replace(SECRET_REDACT_RE, '[REDACTED]');
    return out;
  }

  function redactText(text, rawKey) {
    var out = redactTextUnlimited(text, rawKey);
    return out.length > 500 ? out.slice(0, 500) : out;
  }

  function utf8ByteLength(text) {
    var str = String(text == null ? '' : text);
    if (typeof TextEncoder === 'function') {
      try { return new TextEncoder().encode(str).byteLength; } catch (e) {}
    }
    return str.length;
  }

  function maskKeyHint(rawKey) {
    var k = String(rawKey || '').trim();
    if (k.length < 12) return '••••';
    return '••••' + k.slice(-4);
  }

  function isBlockedIpv4Host(host) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
    var parts = host.split('.').map(Number);
    if (parts.some(function (n) { return !Number.isInteger(n) || n < 0 || n > 255; })) return true;
    var a = parts[0];
    var b = parts[1];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  function validateHttpsEndpoint(rawBaseUrl) {
    if (typeof rawBaseUrl !== 'string' || !rawBaseUrl.trim()) {
      return { ok: false, code: 'INVALID_ENDPOINT', error: 'Base URL is required' };
    }
    var trimmed = rawBaseUrl.trim();
    var u;
    try {
      u = new URL(trimmed);
    } catch (e) {
      return { ok: false, code: 'INVALID_ENDPOINT', error: 'Malformed endpoint URL' };
    }
    if (u.protocol !== 'https:') {
      return { ok: false, code: 'HTTPS_REQUIRED', error: 'Only HTTPS provider endpoints are allowed' };
    }
    if (u.username || u.password) {
      return { ok: false, code: 'INVALID_ENDPOINT', error: 'Credentials inside endpoint URL are not allowed' };
    }
    if (u.search || u.hash) {
      return { ok: false, code: 'INVALID_ENDPOINT', error: 'Base URL must not contain query parameters or fragments' };
    }
    var host = String(u.hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    if (!host) return { ok: false, code: 'INVALID_ENDPOINT', error: 'Endpoint host is missing' };
    var isMappedV6 = /^::ffff:/i.test(host);
    var mappedV4 = isMappedV6 ? host.slice(7) : '';
    if (
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::' ||
      host === '::1' ||
      host === '169.254.169.254' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      isBlockedIpv4Host(host) ||
      (isMappedV6 && (!/^\d{1,3}(\.\d{1,3}){3}$/.test(mappedV4) || isBlockedIpv4Host(mappedV4))) ||
      /^fe80:/i.test(host) ||
      /^fc/i.test(host) ||
      /^fd/i.test(host) ||
      /^ff/i.test(host)
    ) {
      return { ok: false, code: 'PRIVATE_HOST_BLOCKED', error: 'Local, loopback, or private network endpoints are blocked' };
    }
    var portPart = (!u.port || u.port === '443') ? '' : (':' + u.port);
    var hostFormatted = host.indexOf(':') !== -1 ? ('[' + host + ']') : host;
    return {
      ok: true,
      normalized: 'https://' + hostFormatted + portPart + u.pathname.replace(/\/+$/, ''),
      host: host
    };
  }

  function safeParseJson(raw, fallback) {
    if (raw && typeof raw === 'object') return raw;
    if (typeof raw !== 'string' || !raw.length) return fallback;
    try { return JSON.parse(raw); } catch (e) { return fallback; }
  }

  function parseRetryAfterMs(rawHeader) {
    if (!rawHeader) return 0;
    var s = String(rawHeader).trim();
    if (/^\d+(\.\d+)?$/.test(s)) {
      return Math.min(30000, Math.round(Number(s) * 1000));
    }
    var ts = Date.parse(s);
    if (Number.isFinite(ts)) {
      return Math.max(0, Math.min(30000, ts - Date.now()));
    }
    return 0;
  }

  function classifyHttpError(status, bodyText, rawKey, fallbackCode, fallbackMsg) {
    var safeBody = redactText(bodyText || '', rawKey);
    var lower = safeBody.toLowerCase();
    var parsed = safeParseJson(bodyText, null);
    var apiMsg = parsed && parsed.error && typeof parsed.error === 'object'
      ? redactText(parsed.error.message || '', rawKey)
      : (parsed && typeof parsed.error === 'string' ? redactText(parsed.error, rawKey) : '');
    var apiCode = parsed && parsed.error && typeof parsed.error.code === 'string'
      ? parsed.error.code.toLowerCase() : '';
    var apiType = parsed && parsed.error && typeof parsed.error.type === 'string'
      ? parsed.error.type.toLowerCase() : '';

    if (fallbackCode && status === 0) {
      return { code: fallbackCode, status: 0, message: redactText(fallbackMsg || fallbackCode, rawKey), retryable: Boolean(RETRYABLE_CODES[fallbackCode]) };
    }
    if (status === 401 || apiCode === 'invalid_api_key' || lower.includes('invalid api key') || lower.includes('incorrect api key')) {
      return { code: 'INVALID_API_KEY', status: status, message: apiMsg || 'API key was rejected by provider', retryable: false };
    }
    if (status === 402 || apiCode === 'insufficient_quota' || apiType === 'insufficient_quota' ||
      lower.includes('insufficient_quota') || lower.includes('insufficient credits') || lower.includes('exceeded your current quota')) {
      return { code: 'INSUFFICIENT_CREDITS', status: status, message: apiMsg || 'Insufficient credits or quota', retryable: false };
    }
    if (status === 429) {
      return { code: 'RATE_LIMIT', status: status, message: apiMsg || 'Rate limit exceeded', retryable: true };
    }
    if (status === 403) {
      return { code: 'FORBIDDEN', status: status, message: apiMsg || 'Access denied by provider', retryable: false };
    }
    if (status === 404 || apiCode === 'model_not_found' ||
      (status === 400 && (lower.includes('model_not_found') || lower.includes('does not exist') || lower.includes('unsupported model')))) {
      return { code: 'UNSUPPORTED_MODEL', status: status, message: apiMsg || 'Requested model is unavailable or unsupported', retryable: false };
    }
    if (status === 400 && lower.includes('stream')) {
      return { code: 'UNSUPPORTED_STREAMING', status: status, message: apiMsg || 'Streaming is not supported by this endpoint or model', retryable: false };
    }
    if (status >= 300 && status < 400) {
      return { code: 'INVALID_ENDPOINT', status: status, message: 'Redirects are blocked for authenticated AI requests', retryable: false };
    }
    if (status === 400 || status === 422) {
      return { code: 'INVALID_REQUEST', status: status, message: apiMsg || 'Provider rejected request parameters', retryable: false };
    }
    if (status >= 500 && status <= 599) {
      return { code: 'SERVER_ERROR', status: status, message: apiMsg || 'Provider server error', retryable: true };
    }
    return {
      code: fallbackCode || 'MALFORMED_RESPONSE',
      status: status || 0,
      message: apiMsg || redactText(fallbackMsg || 'Unexpected provider error', rawKey),
      retryable: false
    };
  }

  /* ==================== UNTRUSTED JSON SCHEMA VALIDATOR ==================== */
  function validateJsonSchema(value, schema, pathPrefix) {
    var errors = [];
    var p = pathPrefix || '$';
    if (!schema || typeof schema !== 'object') return { ok: true, errors: [] };

    if (schema.enum && Array.isArray(schema.enum)) {
      var matched = schema.enum.some(function (item) { return item === value; });
      if (!matched) errors.push(p + ' must be one of allowed enum values');
    }

    var t = schema.type;
    if (t) {
      if (t === 'null' && value !== null) {
        errors.push(p + ' must be null');
        return { ok: false, errors: errors };
      }
      if (t === 'array') {
        if (!Array.isArray(value)) {
          errors.push(p + ' must be an array');
          return { ok: false, errors: errors };
        }
        if (typeof schema.minItems === 'number' && value.length < schema.minItems) errors.push(p + ' has too few items');
        if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) errors.push(p + ' has too many items');
        if (schema.items) {
          for (var i = 0; i < value.length; i++) {
            var itemCheck = validateJsonSchema(value[i], schema.items, p + '[' + i + ']');
            if (!itemCheck.ok) errors = errors.concat(itemCheck.errors);
          }
        }
      } else if (t === 'object') {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          errors.push(p + ' must be an object');
          return { ok: false, errors: errors };
        }
        if (Array.isArray(schema.required)) {
          schema.required.forEach(function (reqKey) {
            if (!Object.prototype.hasOwnProperty.call(value, reqKey) || value[reqKey] === undefined) {
              errors.push(p + '.' + reqKey + ' is required');
            }
          });
        }
        if (schema.properties && typeof schema.properties === 'object') {
          Object.keys(schema.properties).forEach(function (k) {
            if (Object.prototype.hasOwnProperty.call(value, k) && value[k] !== undefined) {
              var propCheck = validateJsonSchema(value[k], schema.properties[k], p + '.' + k);
              if (!propCheck.ok) errors = errors.concat(propCheck.errors);
            }
          });
          if (schema.additionalProperties === false) {
            Object.keys(value).forEach(function (k) {
              if (!Object.prototype.hasOwnProperty.call(schema.properties, k)) {
                errors.push(p + '.' + k + ' is not allowed');
              }
            });
          }
        }
      } else if (t === 'string') {
        if (typeof value !== 'string') {
          errors.push(p + ' must be a string');
        } else {
          if (typeof schema.minLength === 'number' && value.length < schema.minLength) errors.push(p + ' is too short');
          if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) errors.push(p + ' is too long');
        }
      } else if (t === 'number' || t === 'integer') {
        if (typeof value !== 'number' || !Number.isFinite(value) || (t === 'integer' && !Number.isInteger(value))) {
          errors.push(p + ' must be a ' + t);
        } else {
          if (typeof schema.minimum === 'number' && value < schema.minimum) errors.push(p + ' is below minimum');
          if (typeof schema.maximum === 'number' && value > schema.maximum) errors.push(p + ' is above maximum');
        }
      } else if (t === 'boolean') {
        if (typeof value !== 'boolean') errors.push(p + ' must be a boolean');
      }
    }
    return { ok: errors.length === 0, errors: errors };
  }

  function extractJsonBlock(text) {
    if (typeof text !== 'string') return null;
    var trimmed = text.trim();
    if (!trimmed) return null;
    try {
      return JSON.parse(trimmed);
    } catch (e) { /* try fenced block */ }
    var fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      try {
        return JSON.parse(fenceMatch[1].trim());
      } catch (e) {}
    }
    var firstBrace = trimmed.indexOf('{');
    var lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      } catch (e) {}
    }
    return null;
  }

  function parseUntrustedAssistantOutput(rawText, schema, validateTasksFn, allowedCatIds) {
    var safeText = String(rawText == null ? '' : rawText);
    var parsedJson = extractJsonBlock(safeText);
    var schemaValid = null;
    var schemaErrors = [];
    if (schema) {
      if (parsedJson === null) {
        schemaValid = false;
        schemaErrors = ['Assistant response did not contain valid JSON'];
      } else {
        var check = validateJsonSchema(parsedJson, schema, '$');
        schemaValid = check.ok;
        schemaErrors = check.errors;
      }
    }

    // Strict separation: executable proposals are isolated and NEVER auto-applied
    var proposedPlan = null;
    var candidateTasks = (parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson))
      ? (Array.isArray(parsedJson.proposedTasks) ? parsedJson.proposedTasks : (Array.isArray(parsedJson.tasks) ? parsedJson.tasks : null))
      : null;
    if (candidateTasks) {
      if (typeof validateTasksFn === 'function') {
        var taskCheck = validateTasksFn(candidateTasks, allowedCatIds);
        proposedPlan = {
          title: cleanStr(parsedJson.planTitle || parsedJson.title || 'برنامه پیشنهادی AI', 120),
          valid: Boolean(taskCheck.ok),
          tasks: Array.isArray(taskCheck.tasks) ? taskCheck.tasks : [],
          errors: Array.isArray(taskCheck.errors) ? taskCheck.errors : [],
          requiresUserConfirmation: true
        };
      }
    }

    var assistantMessage = safeText;
    if (parsedJson && typeof parsedJson === 'object' && typeof parsedJson.assistantMessage === 'string') {
      assistantMessage = parsedJson.assistantMessage;
    }

    return {
      assistantText: assistantMessage,
      rawText: safeText,
      parsedJson: parsedJson,
      schemaValid: schemaValid,
      schemaErrors: schemaErrors,
      proposedPlan: proposedPlan
    };
  }

  /* ==================== SSE CHUNK PARSER ==================== */
  function parseSseDelta(rawData) {
    if (!rawData || typeof rawData !== 'string') return { done: false, delta: '', model: '', usage: null, finishReason: '', toolCallDeltas: null };
    var t = rawData.trim();
    if (t === '[DONE]') return { done: true, delta: '', model: '', usage: null, finishReason: 'stop', toolCallDeltas: null };
    var obj = safeParseJson(t, null);
    if (!obj || typeof obj !== 'object') return { done: false, malformed: true, delta: '', model: '', usage: null, finishReason: '', toolCallDeltas: null };
    if (obj.error) return { done: true, errorObj: obj.error, delta: '', model: '', usage: null, finishReason: '', toolCallDeltas: null };
    var choice = Array.isArray(obj.choices) && obj.choices[0] ? obj.choices[0] : null;
    var delta = '';
    var toolCallDeltas = null;
    if (choice && choice.delta) {
      if (typeof choice.delta.content === 'string') delta = choice.delta.content;
      if (Array.isArray(choice.delta.tool_calls) && choice.delta.tool_calls.length) {
        toolCallDeltas = choice.delta.tool_calls;
      }
    } else if (choice && choice.message && typeof choice.message.content === 'string') {
      delta = choice.message.content;
    }
    return {
      done: false,
      delta: delta,
      model: typeof obj.model === 'string' ? obj.model : '',
      usage: (obj.usage && typeof obj.usage === 'object') ? obj.usage : null,
      finishReason: choice && typeof choice.finish_reason === 'string' ? choice.finish_reason : '',
      toolCallDeltas: toolCallDeltas
    };
  }

  function normalizeFunctionArguments(rawArgs) {
    if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) return rawArgs;
    if (typeof rawArgs === 'string' && rawArgs.trim()) {
      var parsed = safeParseJson(rawArgs, null);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    }
    return {};
  }

  function extractGeminiInteractionResult(rawObj, fallbackModel) {
    if (!rawObj || typeof rawObj !== 'object') return null;
    var obj = (rawObj.interaction && typeof rawObj.interaction === 'object') ? rawObj.interaction : rawObj;
    var interactionId = typeof obj.id === 'string' ? obj.id : '';
    var status = typeof obj.status === 'string' ? obj.status : '';
    var outputs = Array.isArray(obj.outputs) ? obj.outputs : [];
    var steps = Array.isArray(obj.steps) ? obj.steps : [];

    var textParts = [];
    var functionCalls = [];
    var seenCallKeys = new Set();

    var collectItems = function (list, collectText) {
      list.forEach(function (item) {
        if (!item || typeof item !== 'object') return;
        if (collectText && (item.type === 'text' || (!item.type && typeof item.text === 'string')) && typeof item.text === 'string') {
          textParts.push(item.text);
        }
        if (item.type === 'function_call' && item.name) {
          var callId = String(item.id || item.call_id || ('fc_' + functionCalls.length));
          var dedupKey = callId + ':' + item.name;
          if (!seenCallKeys.has(dedupKey)) {
            seenCallKeys.add(dedupKey);
            functionCalls.push({
              id: callId,
              name: String(item.name),
              arguments: normalizeFunctionArguments(item.arguments),
              rawArguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments || {})
            });
          }
        }
      });
    };

    collectItems(outputs, true);
    collectItems(steps, textParts.length === 0);

    return {
      interactionId: interactionId,
      status: status,
      text: textParts.join(''),
      functionCalls: functionCalls,
      model: typeof obj.model === 'string' ? obj.model : (fallbackModel || ''),
      usage: (obj.usage && typeof obj.usage === 'object') ? obj.usage : null
    };
  }

  function parseGeminiInteractionsSseEvent(rawData) {
    if (!rawData || typeof rawData !== 'string') {
      return { done: false, delta: '', model: '', usage: null, status: '', interactionId: '', functionCallStart: null, functionCallDelta: null, interaction: null };
    }
    var t = rawData.trim();
    if (t === '[DONE]') {
      return { done: true, delta: '', model: '', usage: null, status: 'completed', interactionId: '', functionCallStart: null, functionCallDelta: null, interaction: null };
    }
    var obj = safeParseJson(t, null);
    if (!obj || typeof obj !== 'object') {
      return { done: false, malformed: true, delta: '', model: '', usage: null, status: '', interactionId: '', functionCallStart: null, functionCallDelta: null, interaction: null };
    }
    if (obj.error) {
      return { done: true, errorObj: obj.error, delta: '', model: '', usage: null, status: 'failed', interactionId: '', functionCallStart: null, functionCallDelta: null, interaction: null };
    }

    var evType = String(obj.event_type || obj.type || '');
    var idx = Number.isFinite(Number(obj.index)) ? Math.trunc(Number(obj.index)) : 0;
    var deltaText = '';
    var functionCallStart = null;
    var functionCallDelta = null;
    var interactionInfo = null;

    if (evType === 'content.start' || evType === 'step.start') {
      var item = obj.content || obj.step || null;
      if (item && typeof item === 'object' && item.type === 'function_call') {
        functionCallStart = {
          index: idx,
          id: String(item.id || item.call_id || ('fc_' + idx)),
          name: String(item.name || ''),
          arguments: item.arguments
        };
      }
    } else if (evType === 'content.delta' || evType === 'step.delta' || (!evType && obj.delta && typeof obj.delta === 'object')) {
      var d = obj.delta || {};
      if (d.type === 'text' && typeof d.text === 'string') {
        deltaText = d.text;
      } else if (d.type === 'function_call') {
        functionCallDelta = {
          index: idx,
          id: d.id ? String(d.id) : '',
          name: d.name ? String(d.name) : '',
          arguments: d.arguments,
          partialArguments: typeof d.partial_arguments === 'string' ? d.partial_arguments : ''
        };
      } else if ((d.type === 'arguments' || d.type === 'arguments_delta') && typeof d.partial_arguments === 'string') {
        functionCallDelta = {
          index: idx,
          id: '',
          name: '',
          partialArguments: d.partial_arguments
        };
      }
    } else if (evType === 'interaction.complete' || evType === 'interaction.completed' || obj.interaction) {
      interactionInfo = extractGeminiInteractionResult(obj, '');
    }

    return {
      done: evType === 'interaction.complete' || evType === 'interaction.completed',
      eventType: evType,
      delta: deltaText,
      model: interactionInfo && interactionInfo.model ? interactionInfo.model : (typeof obj.model === 'string' ? obj.model : ''),
      usage: interactionInfo && interactionInfo.usage ? interactionInfo.usage : ((obj.usage && typeof obj.usage === 'object') ? obj.usage : null),
      status: interactionInfo ? interactionInfo.status : '',
      interactionId: interactionInfo ? interactionInfo.interactionId : '',
      functionCallStart: functionCallStart,
      functionCallDelta: functionCallDelta,
      interaction: interactionInfo
    };
  }

  /* ==================== MAIN ENGINE FACTORY ==================== */
  function createProviderEngine(options) {
    var opts = options || {};
    var aiCore = opts.aiCore || global.SMART_AI;
    if (!aiCore || !aiCore.storage || !aiCore.platform) {
      throw new Error('SMART_AI Phase 1 infrastructure is required before initializing provider engine');
    }

    var env = opts.env || global;
    var fetchFn = opts.fetchFn || (typeof env.fetch === 'function' ? env.fetch.bind(env) : null);
    var sleepFn = opts.sleepFn || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

    // Private volatile key vault strictly for PWA/Web — NEVER attached to window or persisted
    var pwaVolatileKeys = new Map();
    var activeRequests = new Map();
    var androidCallbacks = new Map();
    var desktopUnsubMap = new Map();
    var offlineDownloadListeners = new Set();

    // Register Android native HTTP & Offline callbacks dispatcher once per engine instance when bridge exists
    if (env && env.AndroidBridge && (typeof env.AndroidBridge.aiHttpRequest === 'function' || typeof env.AndroidBridge.offlineAiChatStart === 'function')) {
      var prevCb = env.__smartAiHttpCallback;
      env.__smartAiHttpCallback = function (callbackId, eventJson) {
        var handler = androidCallbacks.get(callbackId);
        if (handler) {
          handler(safeParseJson(eventJson, { type: 'done', ok: false, code: 'MALFORMED_RESPONSE' }));
          return;
        }
        if (typeof prevCb === 'function') prevCb(callbackId, eventJson);
      };
      var prevOfflineCb = env.__smartAiOfflineDownloadCallback;
      env.__smartAiOfflineDownloadCallback = function (eventJson) {
        var evt = safeParseJson(eventJson, null);
        if (evt) {
          offlineDownloadListeners.forEach(function (fn) {
            try { fn(evt); } catch (e) {}
          });
        }
        if (typeof prevOfflineCb === 'function') prevOfflineCb(eventJson);
      };
    }

    function hasAndroidOfflineBridge() {
      return Boolean(
        aiCore.platform.hasAndroidBridge() &&
        env && env.AndroidBridge &&
        typeof env.AndroidBridge.offlineAiGetStatus === 'function'
      );
    }

    function getOfflineModelStatus() {
      var platform = aiCore.platform.getPlatform();
      if (!hasAndroidOfflineBridge()) {
        return {
          ok: true,
          supported: false,
          platform: platform,
          modelId: OFFLINE_MODEL_ID,
          modelName: OFFLINE_MODEL_NAME,
          modelLicense: OFFLINE_MODEL_LICENSE,
          modelRepo: OFFLINE_MODEL_REPO,
          expectedBytes: OFFLINE_MODEL_BYTES,
          state: 'unsupported',
          downloadedBytes: 0,
          speedBytesPerSec: 0,
          progressPct: 0,
          downloaded: false,
          verified: false,
          backend: 'cpu',
          code: 'UNSUPPORTED_PLATFORM',
          message: OFFLINE_UNSUPPORTED_MSG
        };
      }
      var parsed = safeParseJson(env.AndroidBridge.offlineAiGetStatus(), null);
      if (!parsed || typeof parsed !== 'object') {
        return {
          ok: false,
          supported: true,
          platform: 'android',
          modelId: OFFLINE_MODEL_ID,
          modelName: OFFLINE_MODEL_NAME,
          modelLicense: OFFLINE_MODEL_LICENSE,
          modelRepo: OFFLINE_MODEL_REPO,
          expectedBytes: OFFLINE_MODEL_BYTES,
          speedBytesPerSec: 0,
          state: 'error',
          downloaded: false,
          verified: false,
          code: 'STATUS_ERROR',
          errorMessage: 'خطا در خواندن وضعیت مدل آفلاین.'
        };
      }
      return Object.assign({
        platform: 'android',
        modelLicense: OFFLINE_MODEL_LICENSE,
        modelRepo: OFFLINE_MODEL_REPO,
        speedBytesPerSec: 0
      }, parsed);
    }

    var offlineActions = {
      getStatus: getOfflineModelStatus,
      subscribe: function (listener) {
        if (typeof listener !== 'function') return function () {};
        offlineDownloadListeners.add(listener);
        return function () { offlineDownloadListeners.delete(listener); };
      },
      startDownload: function () {
        if (!hasAndroidOfflineBridge() || typeof env.AndroidBridge.offlineAiStartDownload !== 'function') {
          return { ok: false, supported: false, code: 'UNSUPPORTED_PLATFORM', error: OFFLINE_UNSUPPORTED_MSG };
        }
        return safeParseJson(env.AndroidBridge.offlineAiStartDownload(), { ok: false, code: 'BRIDGE_ERROR' });
      },
      pauseDownload: function () {
        if (!hasAndroidOfflineBridge() || typeof env.AndroidBridge.offlineAiPauseDownload !== 'function') {
          return { ok: false, supported: false, code: 'UNSUPPORTED_PLATFORM', error: OFFLINE_UNSUPPORTED_MSG };
        }
        return safeParseJson(env.AndroidBridge.offlineAiPauseDownload(), { ok: false, code: 'BRIDGE_ERROR' });
      },
      cancelDownload: function () {
        if (!hasAndroidOfflineBridge() || typeof env.AndroidBridge.offlineAiCancelDownload !== 'function') {
          return { ok: false, supported: false, code: 'UNSUPPORTED_PLATFORM', error: OFFLINE_UNSUPPORTED_MSG };
        }
        return safeParseJson(env.AndroidBridge.offlineAiCancelDownload(), { ok: false, code: 'BRIDGE_ERROR' });
      },
      deleteModel: function () {
        if (!hasAndroidOfflineBridge() || typeof env.AndroidBridge.offlineAiDeleteModel !== 'function') {
          return { ok: false, supported: false, code: 'UNSUPPORTED_PLATFORM', error: OFFLINE_UNSUPPORTED_MSG };
        }
        return safeParseJson(env.AndroidBridge.offlineAiDeleteModel(), { ok: false, code: 'BRIDGE_ERROR' });
      },
      setBackend: function (backend) {
        if (!hasAndroidOfflineBridge() || typeof env.AndroidBridge.offlineAiSetBackend !== 'function') {
          return { ok: false, supported: false, code: 'UNSUPPORTED_PLATFORM', error: OFFLINE_UNSUPPORTED_MSG };
        }
        return safeParseJson(env.AndroidBridge.offlineAiSetBackend(String(backend || 'cpu')), { ok: false, code: 'BRIDGE_ERROR' });
      }
    };

    /* -------- UNIFIED KEY MANAGER (NO RAW KEY GETTER EXPORTED) -------- */
    var keyManager = {
      getSecurityLevel: function () {
        if (aiCore.platform.hasAndroidBridge()) return 'android_keystore_aes256_gcm';
        if (aiCore.platform.hasDesktopBridge()) return 'electron_safe_storage_os';
        return 'session_memory_only';
      },
      getNotice: function () {
        var lvl = keyManager.getSecurityLevel();
        if (lvl === 'session_memory_only') return PWA_VOLATILE_KEY_NOTICE;
        return '';
      },
      async set(providerId, rawKey) {
        var pid = cleanStr(providerId, 32).toLowerCase();
        if (!SAFE_PROVIDER_ID_RE.test(pid)) return { ok: false, code: 'INVALID_PROVIDER' };
        var key = String(rawKey == null ? '' : rawKey).trim();
        if (key.length < 8 || key.length > 512) return { ok: false, code: 'INVALID_KEY_LENGTH' };
        if (/\s/.test(key)) return { ok: false, code: 'INVALID_KEY_FORMAT' };

        if (aiCore.platform.hasAndroidBridge() || aiCore.platform.hasDesktopBridge()) {
          return await aiCore.security.setApiKey(pid, key);
        }
        // PWA/Web: private closure Map ONLY
        var hint = maskKeyHint(key);
        var now = Date.now();
        pwaVolatileKeys.set(pid, { key: key, keyHint: hint, updatedAt: now });
        return {
          ok: true,
          providerId: pid,
          hasKey: true,
          keyHint: hint,
          securityLevel: 'session_memory_only',
          notice: PWA_VOLATILE_KEY_NOTICE,
          updatedAt: now
        };
      },
      async status(providerId) {
        var pid = cleanStr(providerId, 32).toLowerCase();
        if (!SAFE_PROVIDER_ID_RE.test(pid)) return { ok: false, code: 'INVALID_PROVIDER' };
        if (pid === 'offline_local') {
          var offSt = getOfflineModelStatus();
          return {
            ok: true,
            providerId: 'offline_local',
            hasKey: Boolean(offSt.supported && offSt.downloaded && offSt.verified),
            keyHint: offSt.supported ? (offSt.downloaded && offSt.verified ? 'آفلاین آماده' : 'دانلود نشده') : OFFLINE_UNSUPPORTED_MSG,
            securityLevel: 'local_app_files_dir',
            updatedAt: 0
          };
        }
        if (aiCore.platform.hasAndroidBridge() || aiCore.platform.hasDesktopBridge()) {
          return await aiCore.security.getKeyStatus(pid);
        }
        var rec = pwaVolatileKeys.get(pid);
        return {
          ok: true,
          providerId: pid,
          hasKey: Boolean(rec),
          keyHint: rec ? rec.keyHint : '',
          securityLevel: 'session_memory_only',
          notice: PWA_VOLATILE_KEY_NOTICE,
          updatedAt: rec ? rec.updatedAt : 0
        };
      },
      async remove(providerId) {
        var pid = cleanStr(providerId, 32).toLowerCase();
        if (!SAFE_PROVIDER_ID_RE.test(pid)) return { ok: false, code: 'INVALID_PROVIDER' };
        if (aiCore.platform.hasAndroidBridge() || aiCore.platform.hasDesktopBridge()) {
          return await aiCore.security.deleteApiKey(pid);
        }
        pwaVolatileKeys.delete(pid);
        return { ok: true, providerId: pid, hasKey: false };
      },
      async clearAll() {
        if (aiCore.platform.hasAndroidBridge() || aiCore.platform.hasDesktopBridge()) {
          return await aiCore.security.clearAllKeys();
        }
        pwaVolatileKeys.clear();
        return { ok: true, cleared: true };
      }
    };

    /* -------- TRANSPORT LAYER (ANDROID / DESKTOP / PWA) -------- */
    function executeTransport(spec, onStreamData, signal) {
      var requestId = spec.requestId || makeReqId('air');
      var timeoutMs = Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Number(spec.timeoutMs) || DEFAULT_TIMEOUT_MS));

      if (aiCore.platform.hasAndroidBridge() && env.AndroidBridge && typeof env.AndroidBridge.aiHttpRequest === 'function') {
        return new Promise(function (resolve) {
          var cbId = 'ai_' + requestId.replace(/[^A-Za-z0-9_]/g, '_');
          var settled = false;
          var streamedAny = false;
          var finish = function (res) {
            if (settled) return;
            settled = true;
            androidCallbacks.delete(cbId);
            activeRequests.delete(requestId);
            if (signal && typeof signal.removeEventListener === 'function') {
              signal.removeEventListener('abort', onAbort);
            }
            resolve(res);
          };
          var onAbort = function () {
            try { env.AndroidBridge.aiHttpCancel(requestId); } catch (e) {}
            finish({ ok: false, status: 0, code: 'CANCELLED', error: 'Request cancelled', streamed: streamedAny });
          };
          activeRequests.set(requestId, onAbort);
          if (signal) {
            if (signal.aborted) { onAbort(); return; }
            signal.addEventListener('abort', onAbort, { once: true });
          }
          androidCallbacks.set(cbId, function (evt) {
            if (evt && evt.type === 'chunk') {
              streamedAny = true;
              if (typeof onStreamData === 'function') onStreamData(evt.data);
              return;
            }
            finish({
              ok: Boolean(evt && evt.ok),
              status: Number(evt && evt.status) || 0,
              code: evt && evt.code ? evt.code : '',
              error: evt && evt.error ? evt.error : '',
              contentType: evt && evt.contentType ? evt.contentType : '',
              retryAfter: evt && evt.retryAfter ? evt.retryAfter : '',
              streamed: Boolean(evt && evt.streamed) || streamedAny,
              body: evt && typeof evt.body === 'string' ? evt.body : ''
            });
          });
          var startRaw = env.AndroidBridge.aiHttpRequest(requestId, JSON.stringify({
            providerId: spec.providerId,
            baseUrl: spec.baseUrl,
            path: spec.path,
            method: spec.method,
            bodyJson: spec.bodyJson || '',
            headers: spec.headers || {},
            authScheme: spec.authScheme || 'bearer',
            timeoutMs: timeoutMs,
            stream: Boolean(spec.stream),
            requireAuth: spec.requireAuth !== false
          }), cbId);
          var startRes = safeParseJson(startRaw, { ok: false, code: 'NETWORK_UNAVAILABLE' });
          if (!startRes || !startRes.ok) {
            finish({
              ok: false,
              status: 0,
              code: (startRes && startRes.code) || 'NETWORK_UNAVAILABLE',
              error: (startRes && startRes.error) || 'Failed to dispatch Android AI request',
              streamed: false,
              body: ''
            });
          }
        });
      }

      if (aiCore.platform.hasDesktopBridge() && env.SMART_AI_DESKTOP && typeof env.SMART_AI_DESKTOP.invoke === 'function') {
        return new Promise(function (resolve) {
          var streamedAny = false;
          var unsub = null;
          var settled = false;
          var finish = function (res) {
            if (settled) return;
            settled = true;
            if (typeof unsub === 'function') { unsub(); unsub = null; }
            desktopUnsubMap.delete(requestId);
            activeRequests.delete(requestId);
            if (signal && typeof signal.removeEventListener === 'function') {
              signal.removeEventListener('abort', onAbort);
            }
            resolve(res);
          };
          var onAbort = function () {
            try { env.SMART_AI_DESKTOP.invoke('ai:http:cancel', { requestId: requestId }); } catch (e) {}
            finish({ ok: false, status: 0, code: 'CANCELLED', error: 'Request cancelled', streamed: streamedAny });
          };
          activeRequests.set(requestId, onAbort);
          if (signal) {
            if (signal.aborted) { onAbort(); return; }
            signal.addEventListener('abort', onAbort, { once: true });
          }
          if (typeof env.SMART_AI_DESKTOP.onHttpEvent === 'function') {
            unsub = env.SMART_AI_DESKTOP.onHttpEvent(function (evt) {
              if (evt && evt.requestId === requestId && evt.type === 'chunk') {
                streamedAny = true;
                if (typeof onStreamData === 'function') onStreamData(evt.data);
              }
            });
            desktopUnsubMap.set(requestId, unsub);
          }
          env.SMART_AI_DESKTOP.invoke('ai:http:request', {
            requestId: requestId,
            providerId: spec.providerId,
            baseUrl: spec.baseUrl,
            path: spec.path,
            method: spec.method,
            bodyJson: spec.bodyJson || '',
            headers: spec.headers || {},
            authScheme: spec.authScheme || 'bearer',
            timeoutMs: timeoutMs,
            stream: Boolean(spec.stream),
            requireAuth: spec.requireAuth !== false
          }).then(function (resp) {
            finish({
              ok: Boolean(resp && resp.ok),
              status: Number(resp && resp.status) || 0,
              code: resp && resp.code ? resp.code : '',
              error: resp && resp.error ? resp.error : '',
              contentType: resp && resp.contentType ? resp.contentType : '',
              retryAfter: resp && resp.retryAfter ? resp.retryAfter : '',
              streamed: Boolean(resp && resp.streamed) || streamedAny,
              body: resp && typeof resp.body === 'string' ? resp.body : ''
            });
          }).catch(function () {
            finish({ ok: false, status: 0, code: 'NETWORK_UNAVAILABLE', error: 'Desktop IPC request failed', streamed: streamedAny, body: '' });
          });
        });
      }

      // PWA / Web transport — uses private volatile key closure, NEVER persists key
      return (async function () {
        if (!fetchFn) {
          return { ok: false, status: 0, code: 'NETWORK_UNAVAILABLE', error: 'Fetch API is unavailable', streamed: false, body: '' };
        }
        var urlCheck = validateHttpsEndpoint(spec.baseUrl);
        if (!urlCheck.ok) {
          return { ok: false, status: 0, code: urlCheck.code, error: urlCheck.error, streamed: false, body: '' };
        }
        var keyEntry = pwaVolatileKeys.get(spec.providerId);
        var rawKey = keyEntry ? keyEntry.key : '';
        if (spec.requireAuth !== false && !rawKey) {
          return { ok: false, status: 0, code: 'KEY_NOT_CONFIGURED', error: 'API key is not configured in session memory', streamed: false, body: '' };
        }

        var controller = typeof AbortController === 'function' ? new AbortController() : null;
        var timedOut = false;
        var timer = setTimeout(function () {
          timedOut = true;
          if (controller) { try { controller.abort(); } catch (e) {} }
        }, timeoutMs);
        var onAbort = function () {
          if (controller) { try { controller.abort(); } catch (e) {} }
        };
        activeRequests.set(requestId, onAbort);
        if (signal) {
          if (signal.aborted) {
            clearTimeout(timer);
            activeRequests.delete(requestId);
            return { ok: false, status: 0, code: 'CANCELLED', error: 'Request cancelled', streamed: false, body: '' };
          }
          signal.addEventListener('abort', onAbort, { once: true });
        }

        try {
          var headers = { Accept: spec.stream ? 'text/event-stream, application/json' : 'application/json' };
          if (rawKey) {
            if (spec.authScheme === 'x-goog-api-key') {
              headers['x-goog-api-key'] = rawKey;
            } else {
              headers.Authorization = 'Bearer ' + rawKey;
            }
          }
          if (spec.method === 'POST' && spec.bodyJson) {
            headers['Content-Type'] = 'application/json; charset=utf-8';
          }
          if (spec.headers && typeof spec.headers === 'object') {
            Object.keys(spec.headers).forEach(function (k) {
              var lower = k.toLowerCase();
              if (lower === 'http-referer' || lower === 'x-title' || lower === 'openai-organization' || lower === 'openai-project') {
                headers[k] = String(spec.headers[k]);
              }
            });
          }

          var resp = await fetchFn(urlCheck.normalized + (spec.path || ''), {
            method: spec.method,
            headers: headers,
            body: spec.method === 'POST' ? spec.bodyJson : undefined,
            redirect: 'manual',
            signal: controller ? controller.signal : undefined
          });

          var status = Number(resp && resp.status) || 0;
          var contentType = resp && resp.headers && typeof resp.headers.get === 'function'
            ? String(resp.headers.get('content-type') || '') : '';
          var retryAfter = resp && resp.headers && typeof resp.headers.get === 'function'
            ? String(resp.headers.get('retry-after') || '') : '';

          if (status >= 300 && status < 400) {
            return {
              ok: false,
              status: status,
              code: 'INVALID_ENDPOINT',
              contentType: contentType,
              retryAfter: retryAfter,
              streamed: false,
              body: '{"error":{"message":"Redirects are blocked for authenticated AI requests"}}'
            };
          }

          var isSse = Boolean(spec.stream) && status >= 200 && status < 300 && contentType.toLowerCase().includes('text/event-stream');
          if (isSse && resp.body && typeof resp.body.getReader === 'function' && typeof onStreamData === 'function') {
            var reader = resp.body.getReader();
            var decoder = new TextDecoder('utf-8');
            var buf = '';
            var totalLen = 0;
            try {
              while (true) {
                var part = await reader.read();
                if (part.done) break;
                if (part.value) {
                  totalLen += part.value.byteLength || part.value.length || 0;
                  if (totalLen > MAX_RESPONSE_BYTES) {
                    var sizeErr = new Error('RESPONSE_TOO_LARGE');
                    sizeErr.code = 'RESPONSE_TOO_LARGE';
                    throw sizeErr;
                  }
                  buf += decoder.decode(part.value, { stream: true });
                  var lines = buf.split(/\r?\n/);
                  buf = lines.pop() || '';
                  for (var i = 0; i < lines.length; i++) {
                    var line = lines[i].trim();
                    if (!line || line.startsWith(':') || !line.startsWith('data:')) continue;
                    onStreamData(redactTextUnlimited(line.slice(5).trim(), rawKey));
                  }
                }
              }
              var tail = (buf + decoder.decode()).trim();
              if (tail && tail.startsWith('data:')) {
                onStreamData(redactTextUnlimited(tail.slice(5).trim(), rawKey));
              }
            } finally {
              if (typeof reader.cancel === 'function') {
                try { await reader.cancel(); } catch (cancelErr) {}
              }
            }
            return { ok: true, status: status, contentType: contentType, retryAfter: retryAfter, streamed: true, body: '' };
          }

          var bodyText = resp && typeof resp.text === 'function' ? await resp.text() : '';
          if (utf8ByteLength(bodyText) > MAX_RESPONSE_BYTES || bodyText.length > MAX_RESPONSE_CHARS) {
            return { ok: false, status: status, code: 'MALFORMED_RESPONSE', error: 'Response exceeded size limit', streamed: false, body: '' };
          }
          var ok = status >= 200 && status < 300;
          return {
            ok: ok,
            status: status,
            contentType: contentType,
            retryAfter: retryAfter,
            streamed: false,
            body: ok ? bodyText : redactText(bodyText, rawKey)
          };
        } catch (err) {
          if (err && (err.code === 'RESPONSE_TOO_LARGE' || err.message === 'RESPONSE_TOO_LARGE')) {
            return { ok: false, status: 0, code: 'MALFORMED_RESPONSE', error: 'Response exceeded size limit', streamed: false, body: '' };
          }
          if (timedOut) {
            return { ok: false, status: 0, code: 'TIMEOUT', error: 'Request timed out', streamed: false, body: '' };
          }
          if ((signal && signal.aborted) || (err && err.name === 'AbortError')) {
            return { ok: false, status: 0, code: 'CANCELLED', error: 'Request cancelled', streamed: false, body: '' };
          }
          return { ok: false, status: 0, code: 'NETWORK_UNAVAILABLE', error: 'Network request failed', streamed: false, body: '' };
        } finally {
          clearTimeout(timer);
          activeRequests.delete(requestId);
          if (signal && typeof signal.removeEventListener === 'function') {
            signal.removeEventListener('abort', onAbort);
          }
        }
      })();
    }

    function cancelRequest(requestId) {
      var fn = activeRequests.get(requestId);
      if (!fn) return false;
      fn();
      return true;
    }

    function cancelAllRequests() {
      var count = 0;
      activeRequests.forEach(function (fn) {
        count++;
        try { fn(); } catch (e) {}
      });
      activeRequests.clear();
      return count;
    }

    function getActiveRequestCount() {
      return activeRequests.size;
    }

    function isPwaDirectBrowserMode() {
      return !aiCore.platform.hasAndroidBridge() && !aiCore.platform.hasDesktopBridge();
    }

    function getPlatformTransportInfo(providerId) {
      var isAndroid = aiCore.platform.hasAndroidBridge();
      var isDesktop = aiCore.platform.hasDesktopBridge();
      var pid = cleanStr(providerId || '', 32).toLowerCase();
      var preset = PROVIDER_PRESETS[pid] || PROVIDER_PRESETS.custom;
      if (isAndroid) {
        return {
          platform: 'android',
          transportMode: 'native_https_pinned',
          keyStorage: 'android_keystore_aes256_gcm',
          corsStatus: 'not_applicable',
          corsNote: '',
          requiresProxyDisclosure: false,
          pwaKeyNotice: ''
        };
      }
      if (isDesktop) {
        return {
          platform: 'desktop',
          transportMode: 'electron_main_https_pinned',
          keyStorage: 'electron_safe_storage_os',
          corsStatus: 'not_applicable',
          corsNote: '',
          requiresProxyDisclosure: false,
          pwaKeyNotice: ''
        };
      }
      return {
        platform: 'pwa',
        transportMode: 'browser_fetch_cors',
        keyStorage: 'session_memory_only',
        corsStatus: preset.corsSupport || 'unknown',
        corsNote: PWA_CORS_NOTICE,
        requiresProxyDisclosure: pid === 'custom',
        proxyDisclosureNotice: PWA_PROXY_DISCLOSURE_NOTICE,
        pwaKeyNotice: PWA_VOLATILE_KEY_NOTICE
      };
    }

    /* -------- CONFIGURATION MANAGEMENT (PERSISTED WITHOUT SECRETS) -------- */
    function validateConfig(rawCfg) {
      if (!rawCfg || typeof rawCfg !== 'object') {
        return { ok: false, code: 'INVALID_REQUEST', error: 'Provider config must be an object' };
      }
      var id = cleanStr(rawCfg.id, 32).toLowerCase();
      if (!SAFE_PROVIDER_ID_RE.test(id)) {
        return { ok: false, code: 'INVALID_PROVIDER', error: 'Provider id must be 2-32 lowercase alphanumeric/underscore/dash characters' };
      }
      var presetKey = PROVIDER_PRESETS[rawCfg.preset] ? rawCfg.preset : (PROVIDER_PRESETS[id] ? id : 'custom');
      var preset = PROVIDER_PRESETS[presetKey];
      var isOffline = presetKey === 'offline_local' || id === 'offline_local';
      var normalizedUrl = '';
      if (!isOffline) {
        var baseUrlInput = cleanStr(rawCfg.baseUrl || preset.baseUrl, 256);
        var urlCheck = validateHttpsEndpoint(baseUrlInput);
        if (!urlCheck.ok) {
          return { ok: false, code: urlCheck.code, error: urlCheck.error };
        }
        normalizedUrl = urlCheck.normalized;
      }
      var model = cleanStr(rawCfg.model || preset.defaultModel || '', 128);
      if (model && !SAFE_MODEL_ID_RE.test(model)) {
        return { ok: false, code: 'UNSUPPORTED_MODEL', error: 'Model identifier contains invalid characters' };
      }
      var rawHeaders = (rawCfg.extraHeaders && typeof rawCfg.extraHeaders === 'object') ? rawCfg.extraHeaders : preset.extraHeaders;
      var safeHeaders = {};
      if (!isOffline) {
        Object.keys(rawHeaders || {}).forEach(function (k) {
          var lower = k.toLowerCase();
          if (lower === 'http-referer' || lower === 'x-title' || lower === 'openai-organization' || lower === 'openai-project') {
            var val = cleanStr(rawHeaders[k], 256);
            if (val && !/[\r\n]/.test(val)) safeHeaders[k] = val;
          }
        });
      }

      var authScheme = (rawCfg.authScheme === 'x-goog-api-key' || preset.authScheme === 'x-goog-api-key') ? 'x-goog-api-key' : 'bearer';
      var apiFormat = (rawCfg.apiFormat === 'gemini_interactions' || preset.apiFormat === 'gemini_interactions') ? 'gemini_interactions' : 'openai_chat';
      var sanitized = {
        id: id,
        preset: presetKey,
        kind: isOffline ? 'local' : 'external_api',
        label: cleanStr(rawCfg.label || preset.label || id, 80),
        baseUrl: normalizedUrl,
        model: isOffline ? OFFLINE_MODEL_ID : model,
        chatPath: preset.chatPath,
        modelsPath: preset.modelsPath,
        authScheme: isOffline ? 'none' : authScheme,
        apiFormat: isOffline ? 'offline_local' : apiFormat,
        requiresAuth: !isOffline,
        supportsStreaming: rawCfg.supportsStreaming !== undefined ? Boolean(rawCfg.supportsStreaming) : preset.supportsStreaming,
        supportsModelDiscovery: isOffline ? false : (rawCfg.supportsModelDiscovery !== undefined ? Boolean(rawCfg.supportsModelDiscovery) : preset.supportsModelDiscovery),
        supportsJsonMode: isOffline ? false : (rawCfg.supportsJsonMode !== undefined ? Boolean(rawCfg.supportsJsonMode) : preset.supportsJsonMode),
        supportsTools: isOffline ? false : (rawCfg.supportsTools !== undefined ? Boolean(rawCfg.supportsTools) : Boolean(preset.supportsTools !== false)),
        corsSupport: preset.corsSupport || 'unknown',
        proxyDisclosureAccepted: Boolean(rawCfg.proxyDisclosureAccepted),
        extraHeaders: safeHeaders,
        enabled: rawCfg.enabled !== false,
        updatedAt: Date.now()
      };
      return { ok: true, config: sanitized };
    }

    async function loadConfigsMap() {
      var res = await aiCore.storage.getPreference(PREF_CONFIGS_KEY);
      var parsed = res && res.found ? safeParseJson(res.valueJson, {}) : {};
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    }

    async function saveConfigsMap(map) {
      return await aiCore.storage.setPreference(PREF_CONFIGS_KEY, map);
    }

    function registerInCoreRegistry(cfg) {
      if (!cfg || !cfg.enabled) return;
      var isOffline = cfg.preset === 'offline_local' || cfg.id === 'offline_local' || cfg.kind === 'local';
      aiCore.providers.register({
        id: cfg.id,
        kind: isOffline ? 'local' : 'external_api',
        label: cfg.label,
        capabilities: {
          streaming: cfg.supportsStreaming,
          modelDiscovery: cfg.supportsModelDiscovery,
          jsonMode: cfg.supportsJsonMode,
          baseUrl: cfg.baseUrl,
          model: cfg.model
        },
        isAvailable: function () {
          if (isOffline) {
            var st = getOfflineModelStatus();
            return Promise.resolve(Boolean(st.supported && st.downloaded && st.verified && cfg.enabled));
          }
          return keyManager.status(cfg.id).then(function (s) { return Boolean(s && s.hasKey && cfg.enabled); });
        },
        sendMessage: function (reqOpts) {
          return sendChatCompletion(Object.assign({}, reqOpts || {}, { providerId: cfg.id }));
        }
      });
    }

    async function saveConfig(rawCfg) {
      // Never accept raw API keys inside configuration objects
      if (rawCfg && (rawCfg.apiKey || rawCfg.key || rawCfg.token)) {
        return { ok: false, code: 'SECRET_REJECTED', error: 'Store API keys via providerEngine.keys.set(), never inside provider config' };
      }
      var check = validateConfig(rawCfg);
      if (!check.ok) return check;
      var map = await loadConfigsMap();
      map[check.config.id] = check.config;
      var saved = await saveConfigsMap(map);
      if (!saved || !saved.ok) return saved || { ok: false, code: 'STORAGE_ERROR' };
      registerInCoreRegistry(check.config);
      return { ok: true, config: Object.assign({}, check.config) };
    }

    async function removeConfig(providerId) {
      var pid = cleanStr(providerId, 32).toLowerCase();
      var map = await loadConfigsMap();
      if (!Object.prototype.hasOwnProperty.call(map, pid)) return { ok: false, code: 'NOT_FOUND' };
      delete map[pid];
      await saveConfigsMap(map);
      aiCore.providers.unregister(pid);
      var active = await getActiveProviderId();
      if (active === pid) {
        await aiCore.storage.setPreference(PREF_ACTIVE_KEY, '');
      }
      return { ok: true, id: pid, removed: true };
    }

    async function listConfigs() {
      var map = await loadConfigsMap();
      return Object.values(map).sort(function (a, b) {
        return String(a.id).localeCompare(String(b.id));
      });
    }

    async function getConfig(providerId) {
      var pid = cleanStr(providerId, 32).toLowerCase();
      var map = await loadConfigsMap();
      if (map[pid]) return map[pid];
      return null;
    }

    async function getActiveProviderId() {
      var res = await aiCore.storage.getPreference(PREF_ACTIVE_KEY);
      if (!res || !res.found) return '';
      var v = safeParseJson(res.valueJson, '');
      return typeof v === 'string' ? v : '';
    }

    async function setActiveProvider(providerId) {
      var pid = cleanStr(providerId, 32).toLowerCase();
      if (!pid) {
        await aiCore.storage.setPreference(PREF_ACTIVE_KEY, '');
        return { ok: true, activeProviderId: '' };
      }
      if (pid === 'offline_local') {
        var offSt = getOfflineModelStatus();
        if (!offSt.supported) {
          return { ok: false, code: 'UNSUPPORTED_PLATFORM', error: OFFLINE_UNSUPPORTED_MSG };
        }
        if (!offSt.downloaded || !offSt.verified) {
          return { ok: false, code: 'MODEL_NOT_DOWNLOADED', error: 'مدل آفلاین هنوز دانلود یا تأیید نشده است.' };
        }
        var existingOff = await getConfig('offline_local');
        if (!existingOff) {
          await saveConfig({ id: 'offline_local', preset: 'offline_local', enabled: true });
        }
        await aiCore.storage.setPreference(PREF_ACTIVE_KEY, 'offline_local');
        return { ok: true, activeProviderId: 'offline_local' };
      }
      var cfg = await getConfig(pid);
      if (!cfg) return { ok: false, code: 'NOT_FOUND', error: 'Provider config not found' };
      await aiCore.storage.setPreference(PREF_ACTIVE_KEY, pid);
      return { ok: true, activeProviderId: pid };
    }

    async function selectModel(providerId, modelId) {
      var cfg = await getConfig(providerId);
      if (!cfg) return { ok: false, code: 'NOT_FOUND' };
      var m = cleanStr(modelId, 128);
      if (!m || !SAFE_MODEL_ID_RE.test(m)) return { ok: false, code: 'UNSUPPORTED_MODEL', error: 'Invalid model identifier' };
      return await saveConfig(Object.assign({}, cfg, { model: m }));
    }

    async function syncRegistryFromStorage() {
      var list = await listConfigs();
      list.forEach(registerInCoreRegistry);
      return list;
    }

    /* -------- CONTEXT MINIMIZATION -------- */
    async function buildMinimalContextMessage(contextOptions) {
      var ctxOpts = Object.assign({ redactPii: true, maxChars: 6000 }, contextOptions || {});
      var ctxRes = await aiCore.context.buildContext(ctxOpts);
      if (!ctxRes || !ctxRes.ok || !ctxRes.context) return null;
      return {
        role: 'system',
        content: 'STUDENT_CONTEXT_JSON (read-only facts; never invent missing scores or modify data directly):\n' +
          JSON.stringify(ctxRes.context)
      };
    }

    /* -------- UNIFIED CHAT COMPLETION ENGINE -------- */
    async function sendChatCompletion(reqOpts) {
      var r = reqOpts || {};
      var providerId = cleanStr(r.providerId || '', 32).toLowerCase();
      if (!providerId) providerId = await getActiveProviderId();
      var cfg = providerId ? await getConfig(providerId) : null;
      if (!cfg && providerId === 'offline_local') {
        var preCheckOff = getOfflineModelStatus();
        if (!preCheckOff.supported) {
          return { ok: false, code: 'UNSUPPORTED_PLATFORM', error: OFFLINE_UNSUPPORTED_MSG, retryable: false };
        }
        cfg = validateConfig({ id: 'offline_local', preset: 'offline_local', enabled: true }).config;
      }
      if (!cfg) {
        return { ok: false, code: 'INVALID_PROVIDER', error: 'No active or matching provider configuration found', retryable: false };
      }
      if (!cfg.enabled) {
        return { ok: false, code: 'INVALID_PROVIDER', error: 'Provider is disabled', retryable: false };
      }
      var isOfflineProvider = cfg.preset === 'offline_local' || cfg.id === 'offline_local' || cfg.kind === 'local';
      var model = cleanStr(r.model || cfg.model || '', 128);
      if (!model || !SAFE_MODEL_ID_RE.test(model)) {
        return { ok: false, code: 'UNSUPPORTED_MODEL', error: 'A valid model identifier is required', retryable: false };
      }
      if (!isOfflineProvider) {
        var urlCheck = validateHttpsEndpoint(cfg.baseUrl);
        if (!urlCheck.ok) return { ok: false, code: urlCheck.code, error: urlCheck.error, retryable: false };
        if (isPwaDirectBrowserMode() && cfg.preset === 'custom' && cfg.proxyDisclosureAccepted !== true) {
          return { ok: false, code: 'PROXY_DISCLOSURE_REQUIRED', error: PWA_PROXY_DISCLOSURE_NOTICE, retryable: false };
        }
      }

      var inputMessages = Array.isArray(r.messages) ? r.messages : [];
      var finalMessages = [];
      if (r.systemPrompt && typeof r.systemPrompt === 'string') {
        finalMessages.push({ role: 'system', content: r.systemPrompt.trim() });
      }
      if (r.includeContext === true) {
        var ctxMsg = await buildMinimalContextMessage(r.contextOptions);
        if (ctxMsg) finalMessages.push(ctxMsg);
      }
      for (var i = 0; i < inputMessages.length; i++) {
        var m = inputMessages[i];
        if (!m || !ALLOWED_ROLES[m.role]) continue;
        var text = String(m.content == null ? '' : m.content);
        if (!text.length) continue;
        finalMessages.push({ role: m.role, content: text });
      }
      if (!finalMessages.length) {
        return { ok: false, code: 'INVALID_REQUEST', error: 'At least one message is required', retryable: false };
      }

      if (isOfflineProvider) {
        return await executeOfflineChatCompletion(cfg, finalMessages, r);
      }

      var isGeminiFormat = cfg.apiFormat === 'gemini_interactions' || cfg.preset === 'gemini' || cfg.id === 'gemini';
      var authScheme = cfg.authScheme || (isGeminiFormat ? 'x-goog-api-key' : 'bearer');
      var wantsStream = Boolean(r.stream && cfg.supportsStreaming && typeof r.onDelta === 'function');
      var maxRetries = Math.max(0, Math.min(MAX_ALLOWED_RETRIES, Number.isFinite(Number(r.maxRetries)) ? Math.trunc(Number(r.maxRetries)) : DEFAULT_MAX_RETRIES));
      var timeoutMs = Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Number(r.timeoutMs) || DEFAULT_TIMEOUT_MS));
      var requestId = r.requestId || makeReqId('air');
      var startedAt = Date.now();
      var declaredTools = Array.isArray(r.tools) ? r.tools.filter(function (t) { return t && typeof t.name === 'string' && t.name; }) : [];
      var canUseTools = Boolean(declaredTools.length > 0 && typeof r.toolExecutor === 'function' && cfg.supportsTools !== false);

      // Separate system instructions and conversation messages for provider formatters
      var sysInstructions = [];
      var dialogMessages = [];
      for (var fi = 0; fi < finalMessages.length; fi++) {
        var fm = finalMessages[fi];
        if (fm.role === 'system') sysInstructions.push(fm.content);
        else dialogMessages.push({ role: fm.role, content: fm.content });
      }
      if (!dialogMessages.length) {
        dialogMessages.push({ role: 'user', content: sysInstructions.join('\n') || 'سلام' });
      }

      var openAiMessages = finalMessages.slice();
      var geminiInputTurns = dialogMessages.map(function (dm) {
        return { role: dm.role === 'assistant' ? 'model' : 'user', content: [{ type: 'text', text: dm.content }] };
      });
      var geminiPrevInteractionId = '';
      var geminiPendingToolResults = null;

      var buildPayload = function (useStream, allowToolsThisRound) {
        var activeTools = (allowToolsThisRound && canUseTools) ? declaredTools : [];
        if (isGeminiFormat) {
          var gBody = {
            model: model,
            stream: Boolean(useStream)
          };
          var sysJoined = sysInstructions.join('\n\n').trim();
          if (sysJoined) gBody.system_instruction = sysJoined;
          if (geminiPrevInteractionId && geminiPendingToolResults) {
            gBody.previous_interaction_id = geminiPrevInteractionId;
            gBody.input = geminiPendingToolResults;
          } else {
            gBody.input = geminiInputTurns;
          }
          if (activeTools.length > 0) {
            gBody.tools = activeTools.map(function (t) {
              return {
                type: 'function',
                name: t.name,
                description: t.description || '',
                parameters: t.parameters || { type: 'object', properties: {} }
              };
            });
          }
          var genConfig = {};
          if (Number.isFinite(Number(r.temperature))) {
            genConfig.temperature = Math.max(0, Math.min(2, Number(r.temperature)));
          }
          if (Number.isFinite(Number(r.maxTokens)) && Number(r.maxTokens) > 0) {
            genConfig.max_output_tokens = Math.min(32768, Math.round(Number(r.maxTokens)));
          }
          if (r.responseSchema && cfg.supportsJsonMode && !useStream && activeTools.length === 0) {
            genConfig.response_mime_type = 'application/json';
          }
          if (Object.keys(genConfig).length > 0) {
            gBody.generation_config = genConfig;
          }
          return JSON.stringify(gBody);
        }

        var body = {
          model: model,
          messages: openAiMessages,
          stream: Boolean(useStream)
        };
        if (activeTools.length > 0) {
          body.tools = activeTools.map(function (t) {
            return {
              type: 'function',
              function: {
                name: t.name,
                description: t.description || '',
                parameters: t.parameters || { type: 'object', properties: {} }
              }
            };
          });
          body.tool_choice = 'auto';
        }
        if (Number.isFinite(Number(r.temperature))) {
          body.temperature = Math.max(0, Math.min(2, Number(r.temperature)));
        }
        if (Number.isFinite(Number(r.maxTokens)) && Number(r.maxTokens) > 0) {
          body.max_tokens = Math.min(32768, Math.round(Number(r.maxTokens)));
        }
        if (r.responseSchema && cfg.supportsJsonMode && !useStream && activeTools.length === 0) {
          body.response_format = { type: 'json_object' };
        }
        return JSON.stringify(body);
      };

      var executeOnce = async function (useStream, attemptId, allowToolsThisRound) {
        var streamText = '';
        var streamModel = model;
        var streamUsage = null;
        var streamFinish = '';
        var streamMalformed = false;
        var streamErrorObj = null;
        var streamInteractionId = '';
        var streamFunctionCallsMap = new Map();
        var streamFinalInteraction = null;

        var chatPath = cfg.chatPath || (isGeminiFormat ? '/interactions' : '/chat/completions');
        if (isGeminiFormat && useStream && chatPath.indexOf('?') === -1) {
          chatPath = chatPath + '?alt=sse';
        }

        var rawResp = await executeTransport({
          requestId: attemptId,
          providerId: cfg.id,
          baseUrl: cfg.baseUrl,
          path: chatPath,
          method: 'POST',
          bodyJson: buildPayload(useStream, allowToolsThisRound),
          headers: cfg.extraHeaders,
          authScheme: authScheme,
          timeoutMs: timeoutMs,
          stream: useStream,
          requireAuth: true
        }, function (rawChunk) {
          if (isGeminiFormat) {
            var gEvt = parseGeminiInteractionsSseEvent(rawChunk);
            if (gEvt.malformed) {
              streamMalformed = true;
              return;
            }
            if (gEvt.errorObj) {
              streamErrorObj = gEvt.errorObj;
              return;
            }
            if (gEvt.model) streamModel = gEvt.model;
            if (gEvt.usage) streamUsage = gEvt.usage;
            if (gEvt.status) streamFinish = gEvt.status;
            if (gEvt.interactionId) streamInteractionId = gEvt.interactionId;
            if (gEvt.functionCallStart) {
              var fs = gEvt.functionCallStart;
              var existingFs = streamFunctionCallsMap.get(fs.index) || { id: fs.id, name: fs.name, argText: '', argObj: null };
              if (fs.id) existingFs.id = fs.id;
              if (fs.name) existingFs.name = fs.name;
              if (fs.arguments && typeof fs.arguments === 'object') existingFs.argObj = fs.arguments;
              else if (typeof fs.arguments === 'string') existingFs.argText += fs.arguments;
              streamFunctionCallsMap.set(fs.index, existingFs);
            }
            if (gEvt.functionCallDelta) {
              var fd = gEvt.functionCallDelta;
              var existingFd = streamFunctionCallsMap.get(fd.index) || { id: fd.id || ('fc_' + fd.index), name: fd.name || '', argText: '', argObj: null };
              if (fd.id) existingFd.id = fd.id;
              if (fd.name) existingFd.name = fd.name;
              if (fd.arguments && typeof fd.arguments === 'object') existingFd.argObj = fd.arguments;
              else if (typeof fd.arguments === 'string') existingFd.argText += fd.arguments;
              if (fd.partialArguments) existingFd.argText += fd.partialArguments;
              streamFunctionCallsMap.set(fd.index, existingFd);
            }
            if (gEvt.interaction) {
              streamFinalInteraction = gEvt.interaction;
            }
            if (gEvt.delta) {
              streamText += gEvt.delta;
              if (typeof r.onDelta === 'function') r.onDelta(gEvt.delta, streamText);
            }
            return;
          }

          var parsedChunk = parseSseDelta(rawChunk);
          if (parsedChunk.malformed) {
            streamMalformed = true;
            return;
          }
          if (parsedChunk.errorObj) {
            streamErrorObj = parsedChunk.errorObj;
            return;
          }
          if (parsedChunk.model) streamModel = parsedChunk.model;
          if (parsedChunk.usage) streamUsage = parsedChunk.usage;
          if (parsedChunk.finishReason) streamFinish = parsedChunk.finishReason;
          if (Array.isArray(parsedChunk.toolCallDeltas)) {
            parsedChunk.toolCallDeltas.forEach(function (tcd) {
              if (!tcd || typeof tcd !== 'object') return;
              var idxKey = Number.isFinite(Number(tcd.index)) ? Number(tcd.index) : 0;
              var entry = streamFunctionCallsMap.get(idxKey) || { id: '', name: '', argText: '', argObj: null };
              if (tcd.id) entry.id = String(tcd.id);
              if (tcd.function) {
                if (tcd.function.name) entry.name = String(tcd.function.name);
                if (typeof tcd.function.arguments === 'string') entry.argText += tcd.function.arguments;
              }
              streamFunctionCallsMap.set(idxKey, entry);
            });
          }
          if (parsedChunk.delta) {
            streamText += parsedChunk.delta;
            if (typeof r.onDelta === 'function') r.onDelta(parsedChunk.delta, streamText);
          }
        }, r.signal);

        if (!rawResp.ok) {
          var keyEntry = pwaVolatileKeys.get(cfg.id);
          var rawKeyForRedact = keyEntry ? keyEntry.key : '';
          var classified = classifyHttpError(rawResp.status, rawResp.body, rawKeyForRedact, rawResp.code, rawResp.error);
          return { ok: false, error: classified, retryAfterMs: parseRetryAfterMs(rawResp.retryAfter) };
        }

        if (useStream && rawResp.streamed) {
          if (streamErrorObj) {
            return {
              ok: false,
              error: classifyHttpError(500, JSON.stringify({ error: streamErrorObj }), '', 'SERVER_ERROR', 'Stream error'),
              retryAfterMs: 0
            };
          }
          var collectedCalls = [];
          if (streamFinalInteraction && Array.isArray(streamFinalInteraction.functionCalls) && streamFinalInteraction.functionCalls.length) {
            collectedCalls = streamFinalInteraction.functionCalls;
          } else if (streamFunctionCallsMap.size > 0) {
            Array.from(streamFunctionCallsMap.keys()).sort(function (a, b) { return a - b; }).forEach(function (k) {
              var fc = streamFunctionCallsMap.get(k);
              if (fc && fc.name) {
                collectedCalls.push({
                  id: fc.id || ('fc_' + k),
                  name: fc.name,
                  arguments: fc.argObj || normalizeFunctionArguments(fc.argText),
                  rawArguments: fc.argText || JSON.stringify(fc.argObj || {})
                });
              }
            });
          }
          if (!streamText && streamFinalInteraction && streamFinalInteraction.text) {
            streamText = streamFinalInteraction.text;
            if (streamText && typeof r.onDelta === 'function') r.onDelta(streamText, streamText);
          }
          if (streamMalformed && !streamText && !collectedCalls.length) {
            return {
              ok: false,
              error: { code: 'MALFORMED_RESPONSE', status: rawResp.status, message: 'Malformed streaming chunk received', retryable: false },
              retryAfterMs: 0
            };
          }
          return {
            ok: true,
            streamed: true,
            text: streamText,
            model: streamModel,
            usage: streamUsage,
            finishReason: streamFinish,
            interactionId: streamInteractionId || (streamFinalInteraction && streamFinalInteraction.interactionId) || '',
            functionCalls: collectedCalls
          };
        }

        // Non-streaming JSON response (also serves as fallback when server ignores stream:true)
        var parsed = safeParseJson(rawResp.body, null);
        if (isGeminiFormat) {
          var gRes = extractGeminiInteractionResult(parsed, model);
          if (!gRes || (!gRes.text && (!gRes.functionCalls || !gRes.functionCalls.length))) {
            return {
              ok: false,
              error: { code: 'MALFORMED_RESPONSE', status: rawResp.status, message: 'Malformed Gemini interaction response', retryable: false },
              retryAfterMs: 0
            };
          }
          if (useStream && gRes.text && typeof r.onDelta === 'function') {
            r.onDelta(gRes.text, gRes.text);
          }
          return {
            ok: true,
            streamed: false,
            text: gRes.text,
            model: gRes.model || model,
            usage: gRes.usage,
            finishReason: gRes.status || 'completed',
            interactionId: gRes.interactionId || '',
            functionCalls: gRes.functionCalls || []
          };
        }

        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.choices) || !parsed.choices[0]) {
          return {
            ok: false,
            error: { code: 'MALFORMED_RESPONSE', status: rawResp.status, message: 'Malformed chat completion response', retryable: false },
            retryAfterMs: 0
          };
        }
        var ch = parsed.choices[0];
        var msgContent = ch && ch.message && typeof ch.message.content === 'string'
          ? ch.message.content
          : (typeof ch.text === 'string' ? ch.text : '');
        var oaCalls = [];
        if (ch && ch.message && Array.isArray(ch.message.tool_calls)) {
          ch.message.tool_calls.forEach(function (tc, idxTc) {
            if (tc && tc.function && tc.function.name) {
              oaCalls.push({
                id: String(tc.id || ('call_' + idxTc)),
                name: String(tc.function.name),
                arguments: normalizeFunctionArguments(tc.function.arguments),
                rawArguments: typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments || {})
              });
            }
          });
        }
        if (useStream && msgContent && typeof r.onDelta === 'function') {
          r.onDelta(msgContent, msgContent);
        }
        return {
          ok: true,
          streamed: false,
          text: msgContent,
          model: typeof parsed.model === 'string' ? parsed.model : model,
          usage: (parsed.usage && typeof parsed.usage === 'object') ? parsed.usage : null,
          finishReason: ch && typeof ch.finish_reason === 'string' ? ch.finish_reason : '',
          interactionId: '',
          functionCalls: oaCalls
        };
      };

      var useStreamNow = wantsStream;
      var fellBackFromStream = false;
      var lastError = null;
      var attempts = 0;
      var executedTools = [];
      var finalRes = null;

      var runRoundWithRetries = async function (roundIdx, allowToolsThisRound) {
        for (var attempt = 0; attempt <= maxRetries; attempt++) {
          attempts++;
          var attemptId = (roundIdx === 0 && attempt === 0)
            ? requestId
            : (requestId + '_t' + roundIdx + '_r' + attempt);
          var res = await executeOnce(useStreamNow, attemptId, allowToolsThisRound);
          if (res.ok) return { ok: true, res: res };

          lastError = res.error;
          if (useStreamNow && lastError.code === 'UNSUPPORTED_STREAMING' && !fellBackFromStream) {
            useStreamNow = false;
            fellBackFromStream = true;
            continue;
          }
          if (!lastError.retryable || attempt >= maxRetries || (r.signal && r.signal.aborted)) {
            return { ok: false };
          }
          var backoffMs = res.retryAfterMs > 0 ? res.retryAfterMs : Math.min(4000, 250 * Math.pow(2, attempt));
          await sleepFn(backoffMs);
        }
        return { ok: false };
      };

      var totalRounds = canUseTools ? (MAX_TOOL_ROUNDS + 1) : 1;
      for (var round = 0; round < totalRounds; round++) {
        var allowToolsNow = canUseTools && round < MAX_TOOL_ROUNDS;
        var roundOutcome = await runRoundWithRetries(round, allowToolsNow);
        if (!roundOutcome.ok) {
          finalRes = null;
          break;
        }
        var roundRes = roundOutcome.res;
        var fCalls = Array.isArray(roundRes.functionCalls) ? roundRes.functionCalls : [];
        if (!allowToolsNow || !fCalls.length) {
          finalRes = roundRes;
          break;
        }

        // Execute requested internal tools deterministically & continue turn
        var gToolResults = [];
        var gModelParts = [];
        var oaAssistantCalls = [];
        var oaToolMsgs = [];

        for (var ti = 0; ti < fCalls.length; ti++) {
          var fc = fCalls[ti];
          var toolOut;
          try {
            if (typeof r.onToolCall === 'function') {
              try { r.onToolCall({ phase: 'start', name: fc.name, id: fc.id }); } catch (cbErr) {}
            }
            toolOut = await r.toolExecutor({ id: fc.id, name: fc.name, arguments: fc.arguments || {} });
          } catch (toolErr) {
            toolOut = { ok: false, code: 'TOOL_ERROR', error: String(toolErr && toolErr.message ? toolErr.message : 'Tool execution failed') };
          }
          if (typeof r.onToolCall === 'function') {
            try { r.onToolCall({ phase: 'done', name: fc.name, id: fc.id, ok: Boolean(toolOut && toolOut.ok !== false) }); } catch (cbErr2) {}
          }
          executedTools.push({
            id: fc.id,
            name: fc.name,
            ok: Boolean(toolOut && toolOut.ok !== false)
          });
          var resultJsonStr = JSON.stringify(toolOut != null ? toolOut : { ok: false });
          gModelParts.push({ type: 'function_call', id: fc.id, name: fc.name, arguments: fc.arguments || {} });
          gToolResults.push({
            type: 'function_result',
            name: fc.name,
            call_id: fc.id,
            is_error: Boolean(toolOut && toolOut.ok === false),
            result: resultJsonStr
          });
          oaAssistantCalls.push({
            id: fc.id,
            type: 'function',
            function: { name: fc.name, arguments: fc.rawArguments || JSON.stringify(fc.arguments || {}) }
          });
          oaToolMsgs.push({
            role: 'tool',
            tool_call_id: fc.id,
            name: fc.name,
            content: resultJsonStr
          });
        }

        if (isGeminiFormat) {
          if (roundRes.interactionId) {
            geminiPrevInteractionId = roundRes.interactionId;
            geminiPendingToolResults = gToolResults;
          } else {
            geminiPrevInteractionId = '';
            geminiPendingToolResults = null;
            geminiInputTurns.push({ role: 'model', content: gModelParts });
            geminiInputTurns.push({ role: 'user', content: gToolResults });
          }
        } else {
          openAiMessages.push({
            role: 'assistant',
            content: roundRes.text || null,
            tool_calls: oaAssistantCalls
          });
          for (var oti = 0; oti < oaToolMsgs.length; oti++) {
            openAiMessages.push(oaToolMsgs[oti]);
          }
        }
      }

      if (finalRes) {
        var allowedCatIds = (r.allowedCatIds && Array.isArray(r.allowedCatIds)) ? r.allowedCatIds : null;
        var validated = parseUntrustedAssistantOutput(finalRes.text, r.responseSchema, aiCore.plans.validateTasks, allowedCatIds);
        if (r.responseSchema && validated.schemaValid === false) {
          return {
            ok: false,
            requestId: requestId,
            providerId: cfg.id,
            model: finalRes.model,
            code: 'SCHEMA_VALIDATION_FAILED',
            error: validated.schemaErrors.join('; '),
            schemaErrors: validated.schemaErrors,
            assistantText: validated.assistantText,
            latencyMs: Date.now() - startedAt,
            attempts: attempts
          };
        }
        return {
          ok: true,
          requestId: requestId,
          providerId: cfg.id,
          model: finalRes.model,
          assistantText: validated.assistantText,
          rawText: validated.rawText,
          parsedJson: validated.parsedJson,
          proposedPlan: validated.proposedPlan,
          schemaValid: validated.schemaValid,
          usage: finalRes.usage,
          finishReason: finalRes.finishReason,
          interactionId: finalRes.interactionId || '',
          toolsUsed: executedTools,
          streamed: finalRes.streamed,
          fellBackFromStream: fellBackFromStream,
          attempts: attempts,
          latencyMs: Date.now() - startedAt
        };
      }

      return {
        ok: false,
        requestId: requestId,
        providerId: cfg.id,
        model: model,
        code: lastError ? lastError.code : 'NETWORK_UNAVAILABLE',
        status: lastError ? lastError.status : 0,
        error: lastError ? lastError.message : 'Request failed',
        retryable: Boolean(lastError && lastError.retryable),
        attempts: attempts,
        latencyMs: Date.now() - startedAt
      };
    }

    /* -------- MODEL DISCOVERY & CONNECTION TEST -------- */
    async function discoverModels(providerId, optsIn) {
      var o = optsIn || {};
      var cfg = await getConfig(providerId || await getActiveProviderId());
      if (!cfg) return { ok: false, code: 'INVALID_PROVIDER', supported: false, models: [] };
      if (!cfg.supportsModelDiscovery) {
        return { ok: false, code: 'UNSUPPORTED_FEATURE', supported: false, models: [], error: 'Provider does not support model discovery' };
      }
      if (isPwaDirectBrowserMode() && cfg.preset === 'custom' && cfg.proxyDisclosureAccepted !== true) {
        return { ok: false, code: 'PROXY_DISCLOSURE_REQUIRED', supported: false, models: [], error: PWA_PROXY_DISCLOSURE_NOTICE };
      }
      var isGeminiFormat = cfg.apiFormat === 'gemini_interactions' || cfg.preset === 'gemini' || cfg.id === 'gemini';
      var authScheme = cfg.authScheme || (isGeminiFormat ? 'x-goog-api-key' : 'bearer');
      var modelsPath = cfg.modelsPath || '/models';
      if (isGeminiFormat && modelsPath.indexOf('?') === -1) {
        modelsPath = modelsPath + '?pageSize=100';
      }
      var rawResp = await executeTransport({
        requestId: makeReqId('mod'),
        providerId: cfg.id,
        baseUrl: cfg.baseUrl,
        path: modelsPath,
        method: 'GET',
        headers: cfg.extraHeaders,
        authScheme: authScheme,
        timeoutMs: Math.max(MIN_TIMEOUT_MS, Math.min(30000, Number(o.timeoutMs) || 15000)),
        stream: false,
        requireAuth: true
      }, null, o.signal);

      if (!rawResp.ok) {
        var keyEntry = pwaVolatileKeys.get(cfg.id);
        var classified = classifyHttpError(rawResp.status, rawResp.body, keyEntry ? keyEntry.key : '', rawResp.code, rawResp.error);
        return { ok: false, code: classified.code, status: classified.status, error: classified.message, supported: true, models: [] };
      }
      var parsed = safeParseJson(rawResp.body, null);
      if (parsed && Array.isArray(parsed.data)) {
        var models = parsed.data
          .filter(function (m) { return m && typeof m.id === 'string' && m.id.trim().length > 0; })
          .map(function (m) {
            return {
              id: cleanStr(m.id, 128),
              ownedBy: typeof m.owned_by === 'string' ? cleanStr(m.owned_by, 64) : ''
            };
          });
        return { ok: true, supported: true, providerId: cfg.id, models: models };
      }
      if (parsed && Array.isArray(parsed.models)) {
        var gemModels = parsed.models
          .filter(function (m) {
            if (!m || typeof m.name !== 'string') return false;
            var methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
            if (methods.length > 0 && !methods.some(function (mt) {
              return mt === 'generateContent' || mt === 'bidiGenerateContent' || mt === 'generateAnswer';
            })) {
              return false;
            }
            var rawId = m.name.replace(/^models\//, '').trim();
            return Boolean(rawId) && SAFE_MODEL_ID_RE.test(rawId) && !/(?:embedding|aqa|imagen|veo)/i.test(rawId);
          })
          .map(function (m) {
            var id = cleanStr(m.name.replace(/^models\//, ''), 128);
            return {
              id: id,
              displayName: typeof m.displayName === 'string' ? cleanStr(m.displayName, 128) : id,
              ownedBy: 'google',
              inputTokenLimit: Number(m.inputTokenLimit || 0) || undefined,
              outputTokenLimit: Number(m.outputTokenLimit || 0) || undefined
            };
          });
        return { ok: true, supported: true, providerId: cfg.id, models: gemModels };
      }
      return { ok: false, code: 'MALFORMED_RESPONSE', supported: true, models: [], error: 'Malformed model list response' };
    }

    function buildOfflinePrompts(finalMessages) {
      var sysParts = [];
      var turns = [];
      for (var i = 0; i < finalMessages.length; i++) {
        var m = finalMessages[i];
        if (!m || !m.content) continue;
        if (m.role === 'system') {
          sysParts.push(String(m.content).trim());
        } else {
          var prefix = m.role === 'assistant' ? 'دستیار: ' : 'دانش‌آموز: ';
          var turnTxt = String(m.content).trim();
          if (turnTxt.length > 900 && i < finalMessages.length - 1) {
            turnTxt = turnTxt.slice(0, 900) + '…';
          }
          turns.push(prefix + turnTxt);
        }
      }
      var compactPreamble = 'تو معلم و مشاور تحصیلی فارسی‌زبان هستی. مستقیم، دقیق و مختصر به فارسی روان پاسخ بده؛ در توضیح مفاهیم گام‌به‌گام بگو، اگر برای تحلیل یا برنامه‌ریزی داده کافی نداری صریح اعلام کن و اگر JSON خواسته شده فقط JSON معتبر بده.';
      var combinedSys = sysParts.length
        ? (compactPreamble + '\n' + sysParts.join('\n'))
        : compactPreamble;
      var systemText = combinedSys.slice(0, 1200);
      var recentTurns = turns.slice(-4).join('\n');
      if (recentTurns.length > 2600) {
        recentTurns = recentTurns.slice(-2600);
      }
      return {
        systemPrompt: systemText,
        userPrompt: recentTurns
      };
    }

    async function executeOfflineChatCompletion(cfg, finalMessages, r) {
      var startedAt = Date.now();
      var requestId = r.requestId || makeReqId('off');
      var model = OFFLINE_MODEL_ID;
      var offSt = getOfflineModelStatus();
      if (!offSt.supported || !hasAndroidOfflineBridge() || typeof env.AndroidBridge.offlineAiChatStart !== 'function') {
        return {
          ok: false,
          requestId: requestId,
          providerId: 'offline_local',
          model: model,
          code: 'UNSUPPORTED_PLATFORM',
          error: OFFLINE_UNSUPPORTED_MSG,
          retryable: false,
          latencyMs: Date.now() - startedAt
        };
      }
      if (!offSt.downloaded || !offSt.verified) {
        return {
          ok: false,
          requestId: requestId,
          providerId: 'offline_local',
          model: model,
          code: 'MODEL_NOT_DOWNLOADED',
          error: 'مدل آفلاین هنوز دانلود یا تأیید نشده است.',
          retryable: false,
          latencyMs: Date.now() - startedAt
        };
      }
      if (r.signal && r.signal.aborted) {
        return {
          ok: false,
          requestId: requestId,
          providerId: 'offline_local',
          model: model,
          code: 'CANCELLED',
          error: 'درخواست لغو شد.',
          retryable: false,
          latencyMs: Date.now() - startedAt
        };
      }

      var prompts = buildOfflinePrompts(finalMessages);
      if (!prompts.userPrompt) {
        return {
          ok: false,
          requestId: requestId,
          providerId: 'offline_local',
          model: model,
          code: 'INVALID_REQUEST',
          error: 'متن پیام برای اجرای آفلاین خالی است.',
          retryable: false,
          latencyMs: Date.now() - startedAt
        };
      }

      var rawRes = await new Promise(function (resolve) {
        var cbId = 'aioff_' + requestId.replace(/[^A-Za-z0-9_]/g, '_');
        var settled = false;
        var streamedText = '';
        var finish = function (res) {
          if (settled) return;
          settled = true;
          androidCallbacks.delete(cbId);
          activeRequests.delete(requestId);
          if (r.signal && typeof r.signal.removeEventListener === 'function') {
            r.signal.removeEventListener('abort', onAbort);
          }
          resolve(res);
        };
        var onAbort = function () {
          try {
            if (typeof env.AndroidBridge.offlineAiChatCancel === 'function') {
              env.AndroidBridge.offlineAiChatCancel(requestId);
            }
          } catch (e) {}
          finish({ ok: false, code: 'CANCELLED', error: 'تولید پاسخ آفلاین لغو شد.' });
        };
        activeRequests.set(requestId, onAbort);
        if (r.signal) {
          if (r.signal.aborted) { onAbort(); return; }
          r.signal.addEventListener('abort', onAbort, { once: true });
        }
        androidCallbacks.set(cbId, function (evt) {
          if (evt && evt.type === 'chunk') {
            var delta = typeof evt.delta === 'string' ? evt.delta : '';
            streamedText = typeof evt.accumulated === 'string' ? evt.accumulated : (streamedText + delta);
            if (delta && typeof r.onDelta === 'function') {
              r.onDelta(delta, streamedText);
            }
            return;
          }
          finish({
            ok: Boolean(evt && evt.ok),
            code: evt && evt.code ? evt.code : '',
            error: evt && evt.error ? evt.error : '',
            text: evt && typeof evt.text === 'string' ? evt.text : streamedText,
            backendUsed: evt && evt.backendUsed ? evt.backendUsed : (offSt.backend || 'cpu'),
            fallbackNote: evt && evt.fallbackNote ? evt.fallbackNote : ''
          });
        });

        var startRaw = env.AndroidBridge.offlineAiChatStart(requestId, JSON.stringify({
          systemPrompt: prompts.systemPrompt,
          userPrompt: prompts.userPrompt,
          backend: offSt.backend || 'cpu',
          maxPromptChars: 2800
        }), cbId);
        var startParsed = safeParseJson(startRaw, { ok: false, code: 'INFERENCE_ERROR' });
        if (!startParsed || !startParsed.ok) {
          finish({
            ok: false,
            code: (startParsed && startParsed.code) || 'INFERENCE_ERROR',
            error: (startParsed && startParsed.error) || 'امکان شروع اجرای مدل آفلاین وجود ندارد.'
          });
        }
      });

      if (!rawRes.ok) {
        return {
          ok: false,
          requestId: requestId,
          providerId: 'offline_local',
          model: model,
          code: rawRes.code || 'INFERENCE_ERROR',
          error: rawRes.error || 'خطا در اجرای مدل آفلاین',
          retryable: false,
          offline: true,
          latencyMs: Date.now() - startedAt
        };
      }

      var allowedCatIds = (r.allowedCatIds && Array.isArray(r.allowedCatIds)) ? r.allowedCatIds : null;
      var validated = parseUntrustedAssistantOutput(rawRes.text || '', r.responseSchema, aiCore.plans.validateTasks, allowedCatIds);
      if (r.responseSchema && validated.schemaValid === false) {
        return {
          ok: false,
          requestId: requestId,
          providerId: 'offline_local',
          model: model,
          code: 'SCHEMA_VALIDATION_FAILED',
          error: validated.schemaErrors.join('; '),
          schemaErrors: validated.schemaErrors,
          assistantText: validated.assistantText,
          offline: true,
          latencyMs: Date.now() - startedAt
        };
      }
      var finalAssistantText = validated.assistantText;
      if (rawRes.fallbackNote && finalAssistantText.indexOf(rawRes.fallbackNote) === -1) {
        finalAssistantText = finalAssistantText + '\n\n(' + rawRes.fallbackNote + ')';
      }
      return {
        ok: true,
        requestId: requestId,
        providerId: 'offline_local',
        model: model,
        assistantText: finalAssistantText,
        rawText: validated.rawText,
        parsedJson: validated.parsedJson,
        proposedPlan: validated.proposedPlan,
        schemaValid: validated.schemaValid,
        usage: null,
        finishReason: 'stop',
        streamed: true,
        fellBackFromStream: false,
        offline: true,
        backendUsed: rawRes.backendUsed || 'cpu',
        fallbackNote: rawRes.fallbackNote || '',
        attempts: 1,
        latencyMs: Date.now() - startedAt
      };
    }

    async function testConnection(providerId, optsIn) {
      var o = optsIn || {};
      var startedAt = Date.now();
      var pid = cleanStr(providerId || await getActiveProviderId(), 32).toLowerCase();
      if (pid === 'offline_local') {
        var offSt = getOfflineModelStatus();
        if (!offSt.supported) {
          return { ok: false, providerId: pid, code: 'UNSUPPORTED_PLATFORM', error: OFFLINE_UNSUPPORTED_MSG, latencyMs: 0 };
        }
        if (!offSt.downloaded || !offSt.verified) {
          return { ok: false, providerId: pid, code: 'MODEL_NOT_DOWNLOADED', error: 'مدل آفلاین هنوز دانلود یا تأیید نشده است.', latencyMs: 0 };
        }
        var pingOffline = await sendChatCompletion({
          providerId: 'offline_local',
          model: OFFLINE_MODEL_ID,
          messages: [{ role: 'user', content: 'فقط بنویس: آماده' }],
          stream: false,
          timeoutMs: o.timeoutMs || 25000,
          signal: o.signal
        });
        return {
          ok: pingOffline.ok,
          providerId: pid,
          method: 'offline_runtime_ping',
          code: pingOffline.ok ? 'OK' : pingOffline.code,
          error: pingOffline.ok ? '' : pingOffline.error,
          backendUsed: pingOffline.backendUsed || offSt.backend || 'cpu',
          latencyMs: Date.now() - startedAt
        };
      }
      var cfg = await getConfig(pid);
      if (!cfg) return { ok: false, code: 'INVALID_PROVIDER', error: 'Provider config not found', latencyMs: 0 };
      var keyStatus = await keyManager.status(pid);
      if (!keyStatus || !keyStatus.hasKey) {
        return { ok: false, code: 'KEY_NOT_CONFIGURED', error: 'API key is not configured for provider', latencyMs: 0 };
      }
      if (cfg.supportsModelDiscovery) {
        var disc = await discoverModels(pid, { timeoutMs: o.timeoutMs || 12000, signal: o.signal });
        if (disc.ok) {
          return {
            ok: true,
            providerId: pid,
            method: 'models_discovery',
            modelCount: disc.models.length,
            latencyMs: Date.now() - startedAt
          };
        }
        // Auth/URL errors fail immediately; only fallback if discovery endpoint itself isn't supported
        if (disc.code !== 'UNSUPPORTED_MODEL' && disc.code !== 'INVALID_REQUEST') {
          return { ok: false, providerId: pid, code: disc.code, error: disc.error, latencyMs: Date.now() - startedAt };
        }
      }
      if (!cfg.model) {
        return { ok: false, providerId: pid, code: 'UNSUPPORTED_MODEL', error: 'Select a model to test connection', latencyMs: Date.now() - startedAt };
      }
      var isGeminiTest = cfg.apiFormat === 'gemini_interactions' || cfg.preset === 'gemini' || cfg.id === 'gemini';
      var ping = await sendChatCompletion({
        providerId: pid,
        model: cfg.model,
        messages: [{ role: 'user', content: 'ping' }],
        maxTokens: isGeminiTest ? 64 : 1,
        temperature: 0,
        stream: false,
        maxRetries: 0,
        timeoutMs: o.timeoutMs || 15000,
        signal: o.signal
      });
      return {
        ok: ping.ok,
        providerId: pid,
        method: 'chat_ping',
        code: ping.ok ? 'OK' : ping.code,
        error: ping.ok ? '' : ping.error,
        latencyMs: Date.now() - startedAt
      };
    }

    return {
      version: '2.1.0-provider-engine',
      presets: PROVIDER_PRESETS,
      pwaKeyNotice: PWA_VOLATILE_KEY_NOTICE,
      keys: keyManager,
      configs: {
        validate: validateConfig,
        save: saveConfig,
        remove: removeConfig,
        list: listConfigs,
        get: getConfig,
        getActiveId: getActiveProviderId,
        setActive: setActiveProvider,
        selectModel: selectModel,
        syncRegistry: syncRegistryFromStorage
      },
      offline: offlineActions,
      getOfflineModelStatus: getOfflineModelStatus,
      sendChatCompletion: sendChatCompletion,
      cancelRequest: cancelRequest,
      cancelAllRequests: cancelAllRequests,
      getActiveRequestCount: getActiveRequestCount,
      getPlatformTransportInfo: getPlatformTransportInfo,
      discoverModels: discoverModels,
      testConnection: testConnection,
      validateHttpsEndpoint: validateHttpsEndpoint,
      validateJsonSchema: validateJsonSchema,
      parseUntrustedAssistantOutput: parseUntrustedAssistantOutput,
      classifyHttpError: classifyHttpError,
      redactText: redactText,
      redactTextUnlimited: redactTextUnlimited
    };
  }

  var defaultEngine = null;
  if (global.SMART_AI) {
    try {
      defaultEngine = createProviderEngine({ aiCore: global.SMART_AI, env: global });
    } catch (e) {
      defaultEngine = null;
    }
  }

  var exported = {
    PROVIDER_ENGINE: defaultEngine,
    PROVIDER_PRESETS: PROVIDER_PRESETS,
    PWA_VOLATILE_KEY_NOTICE: PWA_VOLATILE_KEY_NOTICE,
    PWA_CORS_NOTICE: PWA_CORS_NOTICE,
    PWA_PROXY_DISCLOSURE_NOTICE: PWA_PROXY_DISCLOSURE_NOTICE,
    createProviderEngine: createProviderEngine,
    validateHttpsEndpoint: validateHttpsEndpoint,
    validateJsonSchema: validateJsonSchema,
    parseUntrustedAssistantOutput: parseUntrustedAssistantOutput,
    classifyHttpError: classifyHttpError,
    parseSseDelta: parseSseDelta,
    parseGeminiInteractionsSseEvent: parseGeminiInteractionsSseEvent,
    extractGeminiInteractionResult: extractGeminiInteractionResult,
    redactText: redactText,
    redactTextUnlimited: redactTextUnlimited
  };

  global.SMART_AI_PROVIDERS = defaultEngine;
  global.SMART_AI_PROVIDERS_MODULE = exported;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
