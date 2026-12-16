package com.smarttestsheet.app.ai;

import android.content.Context;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Trusted native HTTPS request gateway for Smart AI Assistant on Android.
 *
 * Security boundaries:
 *  - Reads API keys strictly from SecureAiKeyStore.readApiKeyForNativeOnly() inside Java.
 *  - Never exposes raw API keys or Authorization headers to WebView, JS callbacks, or logs.
 *  - Enforces HTTPS, blocks private/loopback hosts (including DNS resolution), disables redirects.
 *  - Supports cancellation, connect/read timeouts, bounded payloads, and SSE streaming events.
 */
public final class AiProviderHttpGateway {
    private static final int DEFAULT_TIMEOUT_MS = 30_000;
    private static final int MIN_TIMEOUT_MS = 3_000;
    private static final int MAX_TIMEOUT_MS = 120_000;
    private static final int MAX_BODY_CHARS = 512_000;
    private static final int MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
    private static final Set<String> ALLOWED_EXTRA_HEADERS = Set.of(
            "http-referer",
            "x-title",
            "anthropic-version",
            "openai-organization",
            "openai-project"
    );

    public interface EventEmitter {
        void emit(String eventJson);
    }

    public interface Transport {
        Response execute(Request request, AtomicBoolean cancelled, EventEmitter streamEmitter) throws Exception;
    }

    public static final class Request {
        public final String requestId;
        public final String providerId;
        public final String method;
        public final String url;
        public final String bodyJson;
        public final String authHeader; // Native-only; never emit or log
        public final Map<String, String> extraHeaders;
        public final int timeoutMs;
        public final boolean stream;

        public Request(
                String requestId,
                String providerId,
                String method,
                String url,
                String bodyJson,
                String authHeader,
                Map<String, String> extraHeaders,
                int timeoutMs,
                boolean stream
        ) {
            this.requestId = requestId;
            this.providerId = providerId;
            this.method = method;
            this.url = url;
            this.bodyJson = bodyJson;
            this.authHeader = authHeader;
            this.extraHeaders = extraHeaders;
            this.timeoutMs = timeoutMs;
            this.stream = stream;
        }
    }

    public static final class Response {
        public final int status;
        public final String contentType;
        public final String retryAfter;
        public final String body;
        public final boolean streamed;

        public Response(int status, String contentType, String retryAfter, String body, boolean streamed) {
            this.status = status;
            this.contentType = contentType != null ? contentType : "";
            this.retryAfter = retryAfter != null ? retryAfter : "";
            this.body = body != null ? body : "";
            this.streamed = streamed;
        }
    }

    private final Context appContext;
    private final String keyPrefsName;
    private final boolean resolveDns;
    private final Transport transport;
    private final ExecutorService executor;
    private final ConcurrentHashMap<String, ActiveRequest> activeRequests = new ConcurrentHashMap<>();

    private static final class ActiveRequest {
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        volatile HttpURLConnection connection;
    }

    public AiProviderHttpGateway(Context context) {
        this(context, SecureAiKeyStore.DEFAULT_PREFS_NAME, true, null, Executors.newCachedThreadPool());
    }

    AiProviderHttpGateway(Context context, String keyPrefsName, boolean resolveDns, Transport customTransport, ExecutorService executor) {
        this.appContext = context.getApplicationContext();
        this.keyPrefsName = keyPrefsName;
        this.resolveDns = resolveDns;
        this.transport = customTransport != null ? customTransport : this::executeHttpUrlConnection;
        this.executor = executor;
    }

    public void shutdown() {
        for (ActiveRequest ar : activeRequests.values()) {
            ar.cancelled.set(true);
            closeQuietly(ar.connection);
        }
        activeRequests.clear();
        executor.shutdownNow();
    }

    public boolean cancel(String requestId) {
        if (!AiProviderSecurity.isValidRequestId(requestId)) return false;
        ActiveRequest ar = activeRequests.get(requestId);
        if (ar == null) return false;
        ar.cancelled.set(true);
        closeQuietly(ar.connection);
        return true;
    }

    public String startRequest(String requestId, String specJson, EventEmitter emitter) {
        if (!AiProviderSecurity.isValidRequestId(requestId)) {
            return errJson(requestId, "INVALID_REQUEST", "Invalid request identifier", 0, "");
        }
        if (emitter == null) {
            return errJson(requestId, "INVALID_REQUEST", "Event emitter missing", 0, "");
        }
        JSONObject spec;
        try {
            spec = new JSONObject(specJson != null ? specJson : "{}");
        } catch (Exception e) {
            return errJson(requestId, "INVALID_REQUEST", "Malformed request payload", 0, "");
        }

        String providerId = spec.optString("providerId", "").trim().toLowerCase(Locale.ROOT);
        if (!AiProviderSecurity.isValidProviderId(providerId)) {
            return errJson(requestId, "INVALID_PROVIDER", "Invalid provider identifier", 0, "");
        }
        String baseUrl = spec.optString("baseUrl", "").trim();
        String path = spec.optString("path", "").trim();
        String method = spec.optString("method", "POST").trim().toUpperCase(Locale.ROOT);
        if (!"POST".equals(method) && !"GET".equals(method)) {
            return errJson(requestId, "INVALID_REQUEST", "Unsupported HTTP method", 0, "");
        }
        boolean stream = spec.optBoolean("stream", false);
        int timeoutMs = clampTimeout(spec.optInt("timeoutMs", DEFAULT_TIMEOUT_MS));
        String bodyJson = spec.optString("bodyJson", "");
        if (bodyJson.length() > MAX_BODY_CHARS) {
            return errJson(requestId, "INVALID_REQUEST", "Request payload exceeds limit", 0, "");
        }
        boolean requireAuth = spec.optBoolean("requireAuth", true);

        AiProviderSecurity.UrlCheckResult urlCheck = AiProviderSecurity.validateEndpointUrl(baseUrl, path, resolveDns);
        if (!urlCheck.ok) {
            return errJson(requestId, urlCheck.code, urlCheck.message, 0, "");
        }

        String rawKey = SecureAiKeyStore.readApiKeyForNativeOnly(appContext, keyPrefsName, providerId);
        if (requireAuth && (rawKey == null || rawKey.isEmpty())) {
            return errJson(requestId, "KEY_NOT_CONFIGURED", "API key is not configured for provider", 0, "");
        }
        String authHeader = (rawKey != null && !rawKey.isEmpty()) ? ("Bearer " + rawKey) : "";

        Map<String, String> extraHeaders = new ConcurrentHashMap<>();
        JSONObject hdrObj = spec.optJSONObject("headers");
        if (hdrObj != null) {
            Iterator<String> keys = hdrObj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                if (k == null) continue;
                String lower = k.trim().toLowerCase(Locale.ROOT);
                if (!ALLOWED_EXTRA_HEADERS.contains(lower)) continue;
                String v = hdrObj.optString(k, "").trim();
                if (!v.isEmpty() && v.length() <= 256 && !v.contains("\r") && !v.contains("\n")) {
                    extraHeaders.put(k.trim(), v);
                }
            }
        }

        ActiveRequest active = new ActiveRequest();
        if (activeRequests.putIfAbsent(requestId, active) != null) {
            return errJson(requestId, "DUPLICATE_REQUEST", "Request ID already active", 0, "");
        }

        Request req = new Request(
                requestId,
                providerId,
                method,
                urlCheck.normalizedUrl,
                bodyJson,
                authHeader,
                extraHeaders,
                timeoutMs,
                stream
        );

        final String secretForRedaction = rawKey;
        executor.execute(() -> {
            try {
                if (active.cancelled.get()) {
                    emitDone(emitter, errJson(requestId, "CANCELLED", "Request cancelled", 0, ""));
                    return;
                }
                Response resp = transport.execute(req, active.cancelled, eventJson -> {
                    String safeEvent = AiProviderSecurity.redactSecrets(eventJson, secretForRedaction);
                    emitter.emit(safeEvent);
                });
                if (active.cancelled.get()) {
                    emitDone(emitter, errJson(requestId, "CANCELLED", "Request cancelled", 0, ""));
                    return;
                }
                String safeBody = resp.streamed ? "" : resp.body;
                JSONObject done = new JSONObject()
                        .put("type", "done")
                        .put("requestId", requestId)
                        .put("ok", resp.status >= 200 && resp.status < 300)
                        .put("status", resp.status)
                        .put("contentType", resp.contentType)
                        .put("retryAfter", resp.retryAfter)
                        .put("streamed", resp.streamed)
                        .put("body", resp.status >= 200 && resp.status < 300
                                ? safeBody
                                : AiProviderSecurity.redactSecrets(safeBody, secretForRedaction));
                emitDone(emitter, done.toString());
            } catch (SocketTimeoutException te) {
                emitDone(emitter, errJson(requestId, "TIMEOUT", "Request timed out", 0, ""));
            } catch (Exception e) {
                if (active.cancelled.get()) {
                    emitDone(emitter, errJson(requestId, "CANCELLED", "Request cancelled", 0, ""));
                } else {
                    emitDone(emitter, errJson(requestId, "NETWORK_UNAVAILABLE", "Network request failed", 0, ""));
                }
            } finally {
                activeRequests.remove(requestId);
                closeQuietly(active.connection);
            }
        });

        try {
            return new JSONObject().put("ok", true).put("requestId", requestId).put("started", true).toString();
        } catch (Exception e) {
            return "{\"ok\":true,\"started\":true}";
        }
    }

    private Response executeHttpUrlConnection(Request req, AtomicBoolean cancelled, EventEmitter streamEmitter) throws Exception {
        ActiveRequest active = activeRequests.get(req.requestId);
        URL targetUrl = new URL(req.url);
        HttpURLConnection conn = (HttpURLConnection) targetUrl.openConnection();
        if (active != null) {
            active.connection = conn;
        }
        try {
            // Never automatically follow redirects with Authorization headers
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod(req.method);
            conn.setConnectTimeout(Math.min(req.timeoutMs, 15_000));
            conn.setReadTimeout(req.timeoutMs);
            conn.setUseCaches(false);
            conn.setRequestProperty("Accept", req.stream ? "text/event-stream, application/json" : "application/json");
            if (req.authHeader != null && !req.authHeader.isEmpty()) {
                conn.setRequestProperty("Authorization", req.authHeader);
            }
            for (Map.Entry<String, String> entry : req.extraHeaders.entrySet()) {
                conn.setRequestProperty(entry.getKey(), entry.getValue());
            }

            if ("POST".equals(req.method) && req.bodyJson != null && !req.bodyJson.isEmpty()) {
                byte[] bytes = req.bodyJson.getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }
            }

            int status = conn.getResponseCode();
            String contentType = conn.getContentType() != null ? conn.getContentType() : "";
            String retryAfter = conn.getHeaderField("Retry-After");

            if (status >= 300 && status < 400) {
                return new Response(status, contentType, retryAfter, "{\"error\":{\"message\":\"Redirects are blocked for authenticated AI requests\"}}", false);
            }

            InputStream stream = (status >= 200 && status < 300) ? conn.getInputStream() : conn.getErrorStream();
            if (stream == null) {
                return new Response(status, contentType, retryAfter, "", false);
            }

            boolean isSse = req.stream
                    && status >= 200 && status < 300
                    && contentType.toLowerCase(Locale.ROOT).contains("text/event-stream");

            if (isSse) {
                int totalChars = 0;
                try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        if (cancelled.get()) break;
                        totalChars += line.length();
                        if (totalChars > MAX_RESPONSE_BYTES) {
                            throw new IllegalStateException("Stream response exceeded size limit");
                        }
                        String trimmed = line.trim();
                        if (trimmed.isEmpty() || trimmed.startsWith(":")) continue;
                        if (trimmed.startsWith("data:")) {
                            String data = trimmed.substring(5).trim();
                            JSONObject chunk = new JSONObject()
                                    .put("type", "chunk")
                                    .put("requestId", req.requestId)
                                    .put("data", data);
                            streamEmitter.emit(chunk.toString());
                        }
                    }
                }
                return new Response(status, contentType, retryAfter, "", true);
            }

            String body = readBounded(stream, MAX_RESPONSE_BYTES, cancelled);
            return new Response(status, contentType, retryAfter, body, false);
        } finally {
            if (active != null) active.connection = null;
            conn.disconnect();
        }
    }

    private static String readBounded(InputStream is, int maxBytes, AtomicBoolean cancelled) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int total = 0;
        int n;
        try (InputStream in = is) {
            while ((n = in.read(buf)) != -1) {
                if (cancelled.get()) break;
                total += n;
                if (total > maxBytes) {
                    throw new IllegalStateException("Response exceeded size limit");
                }
                bos.write(buf, 0, n);
            }
        }
        return bos.toString(StandardCharsets.UTF_8.name());
    }

    private static int clampTimeout(int ms) {
        if (ms <= 0) return DEFAULT_TIMEOUT_MS;
        return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, ms));
    }

    private static void closeQuietly(HttpURLConnection conn) {
        if (conn != null) {
            try { conn.disconnect(); } catch (Exception ignored) {}
        }
    }

    private static void emitDone(EventEmitter emitter, String json) {
        try {
            emitter.emit(json);
        } catch (Exception ignored) {}
    }

    private static String errJson(String requestId, String code, String message, int status, String retryAfter) {
        try {
            return new JSONObject()
                    .put("type", "done")
                    .put("requestId", requestId != null ? requestId : "")
                    .put("ok", false)
                    .put("code", code)
                    .put("error", message)
                    .put("status", status)
                    .put("retryAfter", retryAfter != null ? retryAfter : "")
                    .toString();
        } catch (Exception e) {
            return "{\"type\":\"done\",\"ok\":false,\"code\":\"ERROR\"}";
        }
    }
}
