# Smart AI Assistant — Manual Real-Provider Integration Test Plan

> **Safety Rule:** NEVER paste, commit, screenshot, or log real API keys inside this repository, automated tests, GitHub issues, or chat logs. Enter keys strictly through the runtime key storage flow (`Android Keystore`, `Electron safeStorage`, or volatile `PWA session memory`) during manual testing.

This document defines the manual verification checklist to run against **real OpenAI-compatible HTTPS endpoints** (using your own test API key and quota) before shipping Phase 3 UI. Automated unit/Robolectric tests in this repo only validate mocked transports and security boundaries; they do **not** establish live-provider compatibility.

## Prerequisites

- A valid HTTPS OpenAI-compatible API key with minimal spend cap enabled (e.g., OpenRouter, OpenAI, Groq, Together AI, DeepSeek, or a self-hosted HTTPS gateway).
- Built Android APK (`app/build/outputs/apk/debug/app-debug.apk`), Electron Desktop build, and/or served PWA (`pwa/`).
- Optional: Network inspector on a test device only (never share raw `Authorization` headers in captures).

## Platform Matrix

Run each scenario on **all relevant targets**:

- **Android (WebView + native `AiProviderHttpGateway`)**: pinned DNS TLS socket factory, Android Keystore AES-256-GCM key storage.
- **Electron Desktop (Renderer + main-process `ai_provider_gateway.cjs`)**: pinned `node:https` lookup, OS `safeStorage` key storage.
- **PWA / Browser (`fetch`)**: volatile session-memory-only key storage; note browser CORS restrictions documented below.

### Known PWA CORS Expectations (Verify Manually)

| Provider | Expected Direct Browser Fetch (CORS) | Recommended PWA Strategy |
| --- | --- | --- |
| OpenRouter | Often permitted (may depend on headers like `X-Title`) | Test direct first; confirm preflight succeeds |
| OpenAI | Typically blocked by browser CORS | Use Android/Desktop or a trusted user-hosted HTTPS proxy |
| Groq | Not guaranteed for arbitrary browser origins | Use Android/Desktop or a trusted user-hosted HTTPS proxy |
| Together AI | Not guaranteed for arbitrary browser origins | Use Android/Desktop or a trusted user-hosted HTTPS proxy |
| DeepSeek | Not guaranteed for arbitrary browser origins | Use Android/Desktop or a trusted user-hosted HTTPS proxy |
| Custom HTTPS Endpoint | Depends on server `Access-Control-Allow-*` headers | Requires explicit user acknowledgment (`proxyDisclosureAccepted: true`) |

---

## 9 Required Manual Integration Scenarios

### 1. Configuring an OpenAI-Compatible Provider
- [ ] Save config (`id`, `preset`, `baseUrl`, `model`) **without** embedding `apiKey` inside config.
- [ ] Store API key via `SMART_AI_PROVIDERS.keys.set(providerId, '<YOUR_KEY>')`.
- [ ] Verify `keys.status(providerId)` returns `hasKey: true` and only a masked `keyHint` (last 4 chars).
- [ ] **Android:** Force-stop and reopen app; verify key status persists (`hasKey: true`).
- [ ] **Desktop:** Quit and reopen Electron; verify key status persists (`hasKey: true`).
- [ ] **PWA:** Reload page; verify key is **cleared** from volatile memory (`hasKey: false`).
- [ ] **Security check:** Inspect `localStorage`, IndexedDB, and `smart_ai_assistant.db` to confirm no raw API key appears anywhere.

### 2. Connection Validation (`testConnection` / `discoverModels`)
- [ ] Call `await SMART_AI_PROVIDERS.testConnection(providerId)`.
- [ ] Record whether the provider succeeded via `models_discovery` or `chat_ping`.
- [ ] Confirm returned `modelCount` (if discovery supported) and `latencyMs > 0`.
- [ ] On PWA with `custom` endpoint, confirm call fails with `PROXY_DISCLOSURE_REQUIRED` until `proxyDisclosureAccepted: true` is saved.

### 3. Normal (Non-Streaming) Completion
- [ ] Send `sendChatCompletion({ providerId, model, messages: [{ role: 'user', content: 'Reply with OK' }], stream: false, maxTokens: 32 })`.
- [ ] Confirm `ok: true`, `streamed: false`, non-empty `assistantText`, `usage` (if provider returns it), and `latencyMs`.

### 4. Streaming Response (SSE)
- [ ] Send `sendChatCompletion({ providerId, model, messages: [{ role: 'user', content: 'Write 6 short sentences explaining photosynthesis.' }], stream: true, onDelta: (d) => console.log(d.length) })`.
- [ ] Confirm incremental `onDelta` callbacks arrive in order before promise resolution.
- [ ] Confirm `ok: true`, `streamed: true`, and full concatenated text matches server output without dropped or truncated JSON chunks (including chunks > 600 chars).
- [ ] Confirm `SMART_AI_PROVIDERS.getActiveRequestCount() === 0` after completion.

### 5. Persian (Multi-Byte UTF-8) Response
- [ ] Send a prompt requesting a detailed Persian study tip (`یک پاراگراف فارسی درباره روش مطالعه فعال زیست‌شناسی بنویس.`).
- [ ] Test **both** `stream: false` and `stream: true`.
- [ ] Verify Persian text, ZWNJ (`\u200c`), and punctuation render cleanly with zero replacement characters (`` / `\uFFFD`) and zero clipped lines.

### 6. Cancellation Mid-Stream
- [ ] Start a long streaming request with an `AbortController` (or capture `requestId` and call `SMART_AI_PROVIDERS.cancelRequest(requestId)`).
- [ ] Abort after the first 2–3 deltas arrive.
- [ ] Confirm promise settles cleanly with `ok: false`, `code: 'CANCELLED'`, and no further deltas arrive.
- [ ] Confirm `SMART_AI_PROVIDERS.getActiveRequestCount() === 0` after cancellation.
- [ ] Confirm subsequent requests still succeed normally.

### 7. Invalid API Key Handling
- [ ] Temporarily configure a fake key (e.g., `sk-invalid-test-key-0000000000`).
- [ ] Call `sendChatCompletion(...)` with `maxRetries: 2`.
- [ ] Confirm `ok: false`, `code: 'INVALID_API_KEY'`, `attempts: 1` (must **not** retry auth failures).
- [ ] Confirm the returned error object does **not** echo the invalid key string.

### 8. Rate-Limit (`429`) Handling
- [ ] Trigger a rate limit using a low-RPM test key or provider sandbox (if available).
- [ ] Confirm `code: 'RATE_LIMIT'`, retry behavior respects `Retry-After` (capped at 30s) or exponential backoff up to `maxRetries`.
- [ ] Confirm error message contains no secrets and UI remains responsive.

### 9. Provider Switching
- [ ] Configure two providers (e.g., `openrouter` and a second provider or `custom` HTTPS gateway).
- [ ] Call `configs.setActive(providerA)`, send a short completion, confirm `res.providerId === providerA`.
- [ ] Call `configs.setActive(providerB)`, send a short completion, confirm `res.providerId === providerB` and `providerA`'s key/headers are never sent to `providerB`.

## Recording Results (Template — No Secrets)

| Date | Platform | Provider | Scenario (1–9) | Result (PASS/FAIL/BLOCKED) | Notes (no keys/tokens) |
| --- | --- | --- | --- | --- | --- |
| YYYY-MM-DD | Android / Desktop / PWA | e.g. OpenRouter | 1–9 | Untested | Record CORS / latency / truncation observations |
