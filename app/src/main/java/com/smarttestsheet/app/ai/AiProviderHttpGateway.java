package com.smarttestsheet.app.ai;

import android.content.Context;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SNIHostName;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLPeerUnverifiedException;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * Trusted native HTTPS request gateway for Smart AI Assistant on Android.
 *
 * Security boundaries:
 *  - Reads API keys strictly from SecureAiKeyStore.readApiKeyForNativeOnly() inside Java.
 *  - Never exposes raw API keys or Authorization headers to WebView, JS callbacks, or logs.
 *  - Enforces HTTPS, blocks private/loopback/multicast hosts, disables redirects.
 *  - Pins DNS resolution directly to the TLS socket connection (no TOCTOU rebinding gap)
 *    while preserving TLS SNI and strict hostname verification.
 *  - Runs DNS resolution off the WebView bridge thread.
 *  - Enforces raw UTF-8 byte limits on both streaming and non-streaming responses.
 *  - Redacts secrets on SSE streaming chunks without truncating valid long JSON/Persian deltas.
 */
public final class AiProviderHttpGateway {
    private static final int DEFAULT_TIMEOUT_MS = 30_000;
    private static final int MIN_TIMEOUT_MS = 3_000;
    private static final int MAX_TIMEOUT_MS = 120_000;
    private static final int MAX_BODY_CHARS = 512_000;
    private static final int MAX_BODY_BYTES = 2 * 1024 * 1024;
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

    static final class ResponseTooLargeException extends IOException {
        ResponseTooLargeException(String message) {
            super(message);
        }
    }

    static final class BlockedHostException extends IOException {
        BlockedHostException(String message) {
            super(message);
        }
    }

    static final class CountingInputStream extends FilterInputStream {
        private final int maxBytes;
        private int totalBytes = 0;

        CountingInputStream(InputStream in, int maxBytes) {
            super(in);
            this.maxBytes = maxBytes;
        }

        private void account(int count) throws IOException {
            if (count <= 0) return;
            totalBytes += count;
            if (totalBytes > maxBytes) {
                throw new ResponseTooLargeException("Response exceeded byte size limit");
            }
        }

        @Override
        public int read() throws IOException {
            int b = super.read();
            if (b != -1) account(1);
            return b;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            int n = super.read(b, off, len);
            if (n > 0) account(n);
            return n;
        }
    }

    /**
     * SSLSocketFactory that resolves DNS exactly once, rejects any private/loopback/restricted
     * address, connects directly to the validated IP, preserves TLS SNI for the original hostname,
     * and enforces certificate hostname verification against the original hostname.
     */
    static final class PinnedDnsSslSocketFactory extends SSLSocketFactory {
        private final SSLSocketFactory delegate;
        private final String expectedHost;
        private final int connectTimeoutMs;
        private final AiProviderSecurity.DnsResolver dnsResolver;
        private final HostnameVerifier hostnameVerifier;

        PinnedDnsSslSocketFactory(
                SSLSocketFactory delegate,
                String expectedHost,
                int connectTimeoutMs,
                AiProviderSecurity.DnsResolver dnsResolver,
                HostnameVerifier hostnameVerifier
        ) {
            this.delegate = delegate != null ? delegate : (SSLSocketFactory) SSLSocketFactory.getDefault();
            this.expectedHost = AiProviderSecurity.normalizeHost(expectedHost);
            this.connectTimeoutMs = connectTimeoutMs;
            this.dnsResolver = dnsResolver;
            this.hostnameVerifier = hostnameVerifier != null
                    ? hostnameVerifier
                    : HttpsURLConnection.getDefaultHostnameVerifier();
        }

        private InetAddress resolveSafe(String host) throws IOException {
            try {
                return AiProviderSecurity.resolveAndVerifyPublicAddress(host, dnsResolver);
            } catch (SecurityException se) {
                throw new BlockedHostException("Endpoint resolves to a private or restricted IP address");
            } catch (IOException ioe) {
                throw ioe;
            } catch (Exception e) {
                throw new IOException("Unable to resolve provider host", e);
            }
        }

        private SSLSocket wrapAndVerify(Socket rawSocket, String host, int port, boolean autoClose) throws IOException {
            String targetHost = (host != null && !host.isEmpty()) ? AiProviderSecurity.normalizeHost(host) : expectedHost;
            SSLSocket ssl = (SSLSocket) delegate.createSocket(rawSocket, targetHost, port, autoClose);
            // Preserve TLS SNI for domain names (skip numeric IP literals)
            if (!targetHost.isEmpty() && !targetHost.contains(":") && !targetHost.matches("^\\d{1,3}(\\.\\d{1,3}){3}$")) {
                try {
                    SSLParameters params = ssl.getSSLParameters();
                    params.setServerNames(Collections.singletonList(new SNIHostName(targetHost)));
                    params.setEndpointIdentificationAlgorithm("HTTPS");
                    ssl.setSSLParameters(params);
                } catch (Exception ignored) {
                    // Fallback verification immediately below still enforces hostname matching
                }
            }
            ssl.startHandshake();
            if (!hostnameVerifier.verify(targetHost, ssl.getSession())) {
                try { ssl.close(); } catch (Exception ignored) {}
                throw new SSLPeerUnverifiedException("Hostname verification failed for " + targetHost);
            }
            return ssl;
        }

        @Override
        public String[] getDefaultCipherSuites() {
            return delegate.getDefaultCipherSuites();
        }

        @Override
        public String[] getSupportedCipherSuites() {
            return delegate.getSupportedCipherSuites();
        }

        @Override
        public Socket createSocket(Socket s, String host, int port, boolean autoClose) throws IOException {
            return wrapAndVerify(s, host, port, autoClose);
        }

        @Override
        public Socket createSocket(String host, int port) throws IOException {
            InetAddress safeIp = resolveSafe(host);
            Socket raw = new Socket();
            raw.connect(new InetSocketAddress(safeIp, port), connectTimeoutMs);
            return wrapAndVerify(raw, host, port, true);
        }

        @Override
        public Socket createSocket(String host, int port, InetAddress localHost, int localPort) throws IOException {
            InetAddress safeIp = resolveSafe(host);
            Socket raw = new Socket();
            raw.bind(new InetSocketAddress(localHost, localPort));
            raw.connect(new InetSocketAddress(safeIp, port), connectTimeoutMs);
            return wrapAndVerify(raw, host, port, true);
        }

        @Override
        public Socket createSocket(InetAddress address, int port) throws IOException {
            if (AiProviderSecurity.isBlockedAddress(address)) {
                throw new BlockedHostException("Endpoint resolves to a private or restricted IP address");
            }
            Socket raw = new Socket();
            raw.connect(new InetSocketAddress(address, port), connectTimeoutMs);
            return wrapAndVerify(raw, expectedHost, port, true);
        }

        @Override
        public Socket createSocket(InetAddress address, int port, InetAddress localAddress, int localPort) throws IOException {
            if (AiProviderSecurity.isBlockedAddress(address)) {
                throw new BlockedHostException("Endpoint resolves to a private or restricted IP address");
            }
            Socket raw = new Socket();
            raw.bind(new InetSocketAddress(localAddress, localPort));
            raw.connect(new InetSocketAddress(address, port), connectTimeoutMs);
            return wrapAndVerify(raw, expectedHost, port, true);
        }
    }

    public static final class Request {
        public final String requestId;
        public final String providerId;
        public final String method;
        public final String url;
        public final String bodyJson;
        public final String authHeaderName; // Native-only; never emit or log
        public final String authHeader;     // Native-only; never emit or log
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
            this(requestId, providerId, method, url, bodyJson, "Authorization", authHeader, extraHeaders, timeoutMs, stream);
        }

        public Request(
                String requestId,
                String providerId,
                String method,
                String url,
                String bodyJson,
                String authHeaderName,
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
            this.authHeaderName = (authHeaderName != null && !authHeaderName.isEmpty()) ? authHeaderName : "Authorization";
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
    private final AiProviderSecurity.DnsResolver dnsResolver;
    private final boolean isDefaultTransport;
    private final Transport transport;
    private final ExecutorService executor;
    private final ConcurrentHashMap<String, ActiveRequest> activeRequests = new ConcurrentHashMap<>();

    private static final class ActiveRequest {
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        volatile HttpURLConnection connection;
    }

    public AiProviderHttpGateway(Context context) {
        this(context, SecureAiKeyStore.DEFAULT_PREFS_NAME, true, InetAddress::getAllByName, null, Executors.newCachedThreadPool());
    }

    AiProviderHttpGateway(Context context, String keyPrefsName, boolean resolveDns, Transport customTransport, ExecutorService executor) {
        this(context, keyPrefsName, resolveDns, InetAddress::getAllByName, customTransport, executor);
    }

    AiProviderHttpGateway(
            Context context,
            String keyPrefsName,
            boolean resolveDns,
            AiProviderSecurity.DnsResolver dnsResolver,
            Transport customTransport,
            ExecutorService executor
    ) {
        this.appContext = context.getApplicationContext();
        this.keyPrefsName = keyPrefsName;
        this.resolveDns = resolveDns;
        this.dnsResolver = dnsResolver != null ? dnsResolver : InetAddress::getAllByName;
        this.isDefaultTransport = (customTransport == null);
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

    int activeRequestCount() {
        return activeRequests.size();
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
        if (bodyJson.length() > MAX_BODY_CHARS || bodyJson.getBytes(StandardCharsets.UTF_8).length > MAX_BODY_BYTES) {
            return errJson(requestId, "INVALID_REQUEST", "Request payload exceeds limit", 0, "");
        }
        boolean requireAuth = spec.optBoolean("requireAuth", true);
        String authScheme = spec.optString("authScheme", "bearer").trim().toLowerCase(Locale.ROOT);
        if (authScheme.isEmpty()) authScheme = "bearer";
        if (!"bearer".equals(authScheme) && !"x-goog-api-key".equals(authScheme)) {
            return errJson(requestId, "INVALID_REQUEST", "Unsupported auth scheme", 0, "");
        }

        // Synchronous syntax & literal host validation only; DNS runs asynchronously inside executor
        // so WebView bridge threads never block on slow/unreachable DNS lookups.
        AiProviderSecurity.UrlCheckResult urlCheck = AiProviderSecurity.validateEndpointUrl(baseUrl, path, false);
        if (!urlCheck.ok) {
            return errJson(requestId, urlCheck.code, urlCheck.message, 0, "");
        }

        String rawKey = SecureAiKeyStore.readApiKeyForNativeOnly(appContext, keyPrefsName, providerId);
        if (requireAuth && (rawKey == null || rawKey.isEmpty())) {
            return errJson(requestId, "KEY_NOT_CONFIGURED", "API key is not configured for provider", 0, "");
        }
        String authHeaderName = "x-goog-api-key".equals(authScheme) ? "x-goog-api-key" : "Authorization";
        String authHeader = "";
        if (rawKey != null && !rawKey.isEmpty()) {
            authHeader = "x-goog-api-key".equals(authScheme) ? rawKey : ("Bearer " + rawKey);
        }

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
                authHeaderName,
                authHeader,
                extraHeaders,
                timeoutMs,
                stream
        );

        final String secretForRedaction = rawKey;
        final String targetHost = urlCheck.host;
        try {
            executor.execute(() -> {
                try {
                    if (active.cancelled.get()) {
                        emitDone(emitter, errJson(requestId, "CANCELLED", "Request cancelled", 0, ""));
                        return;
                    }
                    // For custom test transports, perform DNS check here on the worker thread.
                    // For production HttpURLConnection, PinnedDnsSslSocketFactory resolves & validates
                    // DNS strictly once directly inside socket connect().
                    if (resolveDns && !isDefaultTransport) {
                        AiProviderSecurity.resolveAndVerifyPublicAddress(targetHost, dnsResolver);
                    }
                    if (active.cancelled.get()) {
                        emitDone(emitter, errJson(requestId, "CANCELLED", "Request cancelled", 0, ""));
                        return;
                    }
                    Response resp = transport.execute(req, active.cancelled, eventJson -> {
                        String safeEvent = AiProviderSecurity.redactSecretsUnlimited(eventJson, secretForRedaction);
                        emitter.emit(safeEvent);
                    });
                    if (active.cancelled.get()) {
                        emitDone(emitter, errJson(requestId, "CANCELLED", "Request cancelled", 0, ""));
                        return;
                    }
                    String safeBody = resp.streamed ? "" : resp.body;
                    boolean ok = resp.status >= 200 && resp.status < 300;
                    JSONObject done = new JSONObject()
                            .put("type", "done")
                            .put("requestId", requestId)
                            .put("ok", ok)
                            .put("status", resp.status)
                            .put("contentType", resp.contentType)
                            .put("retryAfter", resp.retryAfter)
                            .put("streamed", resp.streamed)
                            .put("body", ok
                                    ? safeBody
                                    : AiProviderSecurity.redactSecrets(safeBody, secretForRedaction));
                    emitDone(emitter, done.toString());
                } catch (BlockedHostException | SecurityException se) {
                    emitDone(emitter, errJson(requestId, "PRIVATE_HOST_BLOCKED", "Endpoint resolves to a private or restricted IP address", 0, ""));
                } catch (ResponseTooLargeException rtle) {
                    emitDone(emitter, errJson(requestId, "MALFORMED_RESPONSE", "Response exceeded size limit", 0, ""));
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
        } catch (java.util.concurrent.RejectedExecutionException ree) {
            activeRequests.remove(requestId);
            return errJson(requestId, "GATEWAY_SHUTDOWN", "HTTP gateway is shutting down", 0, "");
        }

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
            int connectTimeout = Math.min(req.timeoutMs, 15_000);
            if (resolveDns && conn instanceof HttpsURLConnection) {
                HttpsURLConnection httpsConn = (HttpsURLConnection) conn;
                httpsConn.setSSLSocketFactory(new PinnedDnsSslSocketFactory(
                        httpsConn.getSSLSocketFactory(),
                        targetUrl.getHost(),
                        connectTimeout,
                        dnsResolver,
                        HttpsURLConnection.getDefaultHostnameVerifier()
                ));
            }
            // Never automatically follow redirects with Authorization headers
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod(req.method);
            conn.setConnectTimeout(connectTimeout);
            conn.setReadTimeout(req.timeoutMs);
            conn.setUseCaches(false);
            conn.setRequestProperty("Accept", req.stream ? "text/event-stream, application/json" : "application/json");
            if (req.authHeader != null && !req.authHeader.isEmpty()) {
                conn.setRequestProperty(req.authHeaderName, req.authHeader);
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
                try (CountingInputStream counted = new CountingInputStream(stream, MAX_RESPONSE_BYTES);
                     BufferedReader reader = new BufferedReader(new InputStreamReader(counted, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        if (cancelled.get()) break;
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
                    throw new ResponseTooLargeException("Response exceeded size limit");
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
