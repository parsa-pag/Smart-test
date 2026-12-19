package com.smarttestsheet.app.ai;

import android.content.Context;
import android.webkit.JavascriptInterface;

import androidx.test.core.app.ApplicationProvider;

import com.smarttestsheet.app.MainActivity;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.lang.reflect.Method;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.*;

/**
 * Phase 2 Robolectric tests for Android native AI HTTPS gateway & security rules.
 * Uses strictly mocked transports — zero external network calls or real API keys.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class SmartAiProviderGatewayTest {

    private Context context;
    private String keyPrefsName;

    @Before
    public void setUp() {
        context = ApplicationProvider.getApplicationContext();
        keyPrefsName = "test_ai_gw_keys_" + UUID.randomUUID().toString().replace("-", "");
        SecureAiKeyStore.resetFallbackKeyForTests();
    }

    @After
    public void tearDown() {
        try {
            context.getSharedPreferences(keyPrefsName, Context.MODE_PRIVATE).edit().clear().commit();
        } catch (Exception ignored) {}
    }

    @Test
    public void endpointSecurity_enforcesHttpsAndBlocksPrivateLoopbackMetadataHosts() throws Exception {
        assertTrue(AiProviderSecurity.validateEndpointUrl("https://api.openai.com/v1", "/chat/completions", false).ok);
        assertTrue(AiProviderSecurity.validateEndpointUrl("https://openrouter.ai/api/v1/", "/models", false).ok);
        assertEquals("HTTPS_REQUIRED", AiProviderSecurity.validateEndpointUrl("http://api.openai.com/v1", "/models", false).code);
        assertEquals("HTTPS_REQUIRED", AiProviderSecurity.validateEndpointUrl("file:///etc/passwd", "", false).code);
        assertEquals("HTTPS_REQUIRED", AiProviderSecurity.validateEndpointUrl("javascript:alert(1)", "", false).code);
        assertEquals("INVALID_ENDPOINT", AiProviderSecurity.validateEndpointUrl("https://user:pass@api.openai.com/v1", "/models", false).code);
        assertEquals("INVALID_ENDPOINT", AiProviderSecurity.validateEndpointUrl("https://api.openai.com/v1?x=1", "/models", false).code);
        assertEquals("INVALID_ENDPOINT", AiProviderSecurity.validateEndpointUrl("https://api.openai.com/v1", "/../admin", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateEndpointUrl("https://localhost:8443/v1", "/models", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateEndpointUrl("https://127.0.0.1/v1", "/models", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateEndpointUrl("https://10.0.0.5/v1", "/models", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateEndpointUrl("https://172.16.4.2/v1", "/models", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateEndpointUrl("https://192.168.1.10/v1", "/models", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateEndpointUrl("https://169.254.169.254/latest", "", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateEndpointUrl("https://internal.local/v1", "/models", false).code);

        // IP address checks including IPv4-mapped IPv6
        assertTrue(AiProviderSecurity.isBlockedAddress(InetAddress.getByName("127.0.0.1")));
        assertTrue(AiProviderSecurity.isBlockedAddress(InetAddress.getByName("192.168.0.1")));
        assertTrue(AiProviderSecurity.isBlockedAddress(InetAddress.getByName("::ffff:10.0.0.1")));
        assertFalse(AiProviderSecurity.isBlockedAddress(InetAddress.getByName("8.8.8.8")));
    }

    @Test
    public void gateway_attachesKeyNativelyAndNeverLeaksKeyToCallbacksOrErrors() throws Exception {
        String rawKey = "sk-native-only-9876543210-SECURE";
        SecureAiKeyStore.storeApiKey(context, keyPrefsName, "openai", rawKey);

        AtomicReference<String> seenAuthHeader = new AtomicReference<>("");
        AiProviderHttpGateway gw = new AiProviderHttpGateway(
                context,
                keyPrefsName,
                false,
                (req, cancelled, streamEmitter) -> {
                    seenAuthHeader.set(req.authHeader);
                    return new AiProviderHttpGateway.Response(
                            401,
                            "application/json",
                            "",
                            "{\"error\":{\"message\":\"Invalid key " + rawKey + " Bearer " + rawKey + "\"}}",
                            false
                    );
                },
                Executors.newSingleThreadExecutor()
        );
        try {
            CountDownLatch latch = new CountDownLatch(1);
            List<String> events = Collections.synchronizedList(new ArrayList<>());
            String spec = new JSONObject()
                    .put("providerId", "openai")
                    .put("baseUrl", "https://api.openai.com/v1")
                    .put("path", "/chat/completions")
                    .put("method", "POST")
                    .put("bodyJson", "{\"model\":\"gpt-test\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}")
                    .toString();

            JSONObject start = new JSONObject(gw.startRequest("req_auth_1", spec, evt -> {
                events.add(evt);
                latch.countDown();
            }));
            assertTrue(start.getBoolean("ok"));
            assertTrue(latch.await(5, TimeUnit.SECONDS));

            assertEquals("Bearer " + rawKey, seenAuthHeader.get());
            assertEquals(1, events.size());
            String doneStr = events.get(0);
            assertFalse("Callback must NEVER contain raw API key", doneStr.contains(rawKey));
            JSONObject done = new JSONObject(doneStr);
            assertFalse(done.getBoolean("ok"));
            assertEquals(401, done.getInt("status"));
            assertTrue(done.getString("body").contains("[REDACTED]"));
        } finally {
            gw.shutdown();
        }
    }

    @Test
    public void gateway_emitsStreamChunksAndRedactsSecretsInChunks() throws Exception {
        String rawKey = "sk-stream-secret-111122223333-ZZZZ";
        SecureAiKeyStore.storeApiKey(context, keyPrefsName, "openrouter", rawKey);

        AiProviderHttpGateway gw = new AiProviderHttpGateway(
                context,
                keyPrefsName,
                false,
                (req, cancelled, streamEmitter) -> {
                    streamEmitter.emit("{\"type\":\"chunk\",\"requestId\":\"" + req.requestId + "\",\"data\":\"{\\\"choices\\\":[{\\\"delta\\\":{\\\"content\\\":\\\"سلام\\\"}}]}\"}");
                    streamEmitter.emit("{\"type\":\"chunk\",\"requestId\":\"" + req.requestId + "\",\"data\":\"leak " + rawKey + "\"}");
                    return new AiProviderHttpGateway.Response(200, "text/event-stream", "", "", true);
                },
                Executors.newSingleThreadExecutor()
        );
        try {
            CountDownLatch latch = new CountDownLatch(3);
            List<String> events = Collections.synchronizedList(new ArrayList<>());
            String spec = new JSONObject()
                    .put("providerId", "openrouter")
                    .put("baseUrl", "https://openrouter.ai/api/v1")
                    .put("path", "/chat/completions")
                    .put("method", "POST")
                    .put("stream", true)
                    .put("bodyJson", "{\"stream\":true}")
                    .toString();

            assertTrue(new JSONObject(gw.startRequest("req_stream_1", spec, evt -> {
                events.add(evt);
                latch.countDown();
            })).getBoolean("ok"));
            assertTrue(latch.await(5, TimeUnit.SECONDS));

            for (String e : events) {
                assertFalse("Stream chunk must never leak raw API key", e.contains(rawKey));
            }
            JSONObject done = new JSONObject(events.get(events.size() - 1));
            assertTrue(done.getBoolean("ok"));
            assertTrue(done.getBoolean("streamed"));
        } finally {
            gw.shutdown();
        }
    }

    @Test
    public void gateway_handlesTimeoutCancellationMissingKeyAndInsecureEndpoints() throws Exception {
        AiProviderHttpGateway gw = new AiProviderHttpGateway(
                context,
                keyPrefsName,
                false,
                (req, cancelled, streamEmitter) -> {
                    if ("req_timeout".equals(req.requestId)) {
                        throw new SocketTimeoutException("read timeout");
                    }
                    Thread.sleep(500);
                    return new AiProviderHttpGateway.Response(200, "application/json", "", "{}", false);
                },
                Executors.newCachedThreadPool()
        );
        try {
            // Missing key fails before hitting transport
            JSONObject noKey = new JSONObject(gw.startRequest("req_nokey", new JSONObject()
                    .put("providerId", "groq")
                    .put("baseUrl", "https://api.groq.com/openai/v1")
                    .put("path", "/models")
                    .put("method", "GET")
                    .toString(), evt -> {}));
            assertFalse(noKey.getBoolean("ok"));
            assertEquals("KEY_NOT_CONFIGURED", noKey.getString("code"));

            // HTTP endpoint rejected
            JSONObject httpDenied = new JSONObject(gw.startRequest("req_http", new JSONObject()
                    .put("providerId", "custom")
                    .put("baseUrl", "http://example.com/v1")
                    .put("path", "/models")
                    .put("method", "GET")
                    .toString(), evt -> {}));
            assertFalse(httpDenied.getBoolean("ok"));
            assertEquals("HTTPS_REQUIRED", httpDenied.getString("code"));

            // Timeout classified cleanly
            SecureAiKeyStore.storeApiKey(context, keyPrefsName, "groq", "sk-groq-timeout-99998888");
            CountDownLatch tLatch = new CountDownLatch(1);
            AtomicReference<JSONObject> timeoutDone = new AtomicReference<>();
            gw.startRequest("req_timeout", new JSONObject()
                    .put("providerId", "groq")
                    .put("baseUrl", "https://api.groq.com/openai/v1")
                    .put("path", "/chat/completions")
                    .put("method", "POST")
                    .put("timeoutMs", 3000)
                    .put("bodyJson", "{}")
                    .toString(), evt -> {
                try { timeoutDone.set(new JSONObject(evt)); } catch (Exception ignored) {}
                tLatch.countDown();
            });
            assertTrue(tLatch.await(5, TimeUnit.SECONDS));
            assertEquals("TIMEOUT", timeoutDone.get().getString("code"));

            // Cancellation stops request safely
            CountDownLatch cLatch = new CountDownLatch(1);
            AtomicReference<JSONObject> cancelDone = new AtomicReference<>();
            gw.startRequest("req_cancel", new JSONObject()
                    .put("providerId", "groq")
                    .put("baseUrl", "https://api.groq.com/openai/v1")
                    .put("path", "/chat/completions")
                    .put("method", "POST")
                    .put("bodyJson", "{}")
                    .toString(), evt -> {
                try { cancelDone.set(new JSONObject(evt)); } catch (Exception ignored) {}
                cLatch.countDown();
            });
            assertTrue(gw.cancel("req_cancel"));
            assertTrue(cLatch.await(5, TimeUnit.SECONDS));
            assertEquals("CANCELLED", cancelDone.get().getString("code"));
        } finally {
            gw.shutdown();
        }
    }

    @Test
    public void androidBridge_stillExposesZeroRawApiKeyGettersAfterPhase2() {
        Class<?> bridgeClass = null;
        for (Class<?> inner : MainActivity.class.getDeclaredClasses()) {
            if ("AndroidBridge".equals(inner.getSimpleName())) {
                bridgeClass = inner;
                break;
            }
        }
        assertNotNull(bridgeClass);
        boolean hasHttpReq = false;
        boolean hasHttpCancel = false;
        for (Method m : bridgeClass.getDeclaredMethods()) {
            if (!m.isAnnotationPresent(JavascriptInterface.class)) continue;
            String name = m.getName();
            if ("aiHttpRequest".equals(name)) hasHttpReq = true;
            if ("aiHttpCancel".equals(name)) hasHttpCancel = true;
            String low = name.toLowerCase();
            assertFalse("Raw key getter exposed: " + name,
                    low.contains("aikeyget") || low.contains("readapikey") || low.contains("getrawapikey"));
        }
        assertTrue("Expected aiHttpRequest on AndroidBridge", hasHttpReq);
        assertTrue("Expected aiHttpCancel on AndroidBridge", hasHttpCancel);
    }

    @Test
    public void endpointSecurity_blocksTrailingDotsMulticastAndMappedIpv6Literals() throws Exception {
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateEndpointUrl("https://localhost./v1", "/models", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateEndpointUrl("https://metadata.google.internal./v1", "", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateEndpointUrl("https://224.0.0.1/v1", "/models", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateEndpointUrl("https://[::ffff:127.0.0.1]/v1", "/models", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateEndpointUrl("https://[::ffff:7f00:1]/v1", "/models", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateEndpointUrl("https://[ff02::1]/v1", "/models", false).code);
        assertTrue(AiProviderSecurity.isBlockedAddress(InetAddress.getByName("224.0.0.1")));
        assertTrue(AiProviderSecurity.isBlockedAddress(InetAddress.getByName("::ffff:100.64.0.1")));

        // Pinned DNS verifier rejects mixed public + private answer (DNS rebinding protection)
        boolean blocked = false;
        try {
            AiProviderSecurity.resolveAndVerifyPublicAddress("rebind.example.com", host -> new InetAddress[]{
                    InetAddress.getByName("8.8.8.8"),
                    InetAddress.getByName("127.0.0.1")
            });
        } catch (SecurityException expected) {
            blocked = true;
        }
        assertTrue("Mixed DNS answer containing loopback must be rejected", blocked);

        InetAddress safe = AiProviderSecurity.resolveAndVerifyPublicAddress("public.example.com", host -> new InetAddress[]{
                InetAddress.getByName("93.184.216.34")
        });
        assertEquals("93.184.216.34", safe.getHostAddress());
    }

    @Test
    public void gateway_preservesLongPersianSseChunkWithoutTruncationAndRedactsSecret() throws Exception {
        String rawKey = "sk-long-sse-secret-1234567890-ABCD";
        SecureAiKeyStore.storeApiKey(context, keyPrefsName, "openrouter", rawKey);

        StringBuilder longPersian = new StringBuilder();
        for (int i = 0; i < 60; i++) {
            longPersian.append("برنامه مطالعاتی زیست‌شناسی و شیمی ");
        }
        String chunkJson = new JSONObject()
                .put("type", "chunk")
                .put("requestId", "req_long_sse")
                .put("data", "{\"choices\":[{\"delta\":{\"content\":\"" + longPersian + " " + rawKey + "\"}}]}")
                .toString();
        assertTrue("Test chunk must exceed legacy 600-char limit", chunkJson.length() > 1200);

        AiProviderHttpGateway gw = new AiProviderHttpGateway(
                context,
                keyPrefsName,
                false,
                (req, cancelled, streamEmitter) -> {
                    streamEmitter.emit(chunkJson);
                    return new AiProviderHttpGateway.Response(200, "text/event-stream", "", "", true);
                },
                Executors.newSingleThreadExecutor()
        );
        try {
            CountDownLatch latch = new CountDownLatch(2);
            List<String> events = Collections.synchronizedList(new ArrayList<>());
            String spec = new JSONObject()
                    .put("providerId", "openrouter")
                    .put("baseUrl", "https://openrouter.ai/api/v1")
                    .put("path", "/chat/completions")
                    .put("method", "POST")
                    .put("stream", true)
                    .put("bodyJson", "{\"stream\":true}")
                    .toString();

            assertTrue(new JSONObject(gw.startRequest("req_long_sse", spec, evt -> {
                events.add(evt);
                latch.countDown();
            })).getBoolean("ok"));
            assertTrue(latch.await(5, TimeUnit.SECONDS));

            String receivedChunk = events.get(0);
            assertTrue("Long SSE chunk must NOT be truncated at 600 chars", receivedChunk.length() > 1200);
            assertFalse("Secret must be redacted from long SSE chunk", receivedChunk.contains(rawKey));
            assertTrue("Redaction marker expected", receivedChunk.contains("[REDACTED]"));
            JSONObject parsedChunk = new JSONObject(receivedChunk);
            assertEquals("chunk", parsedChunk.getString("type"));
            assertEquals(0, gw.activeRequestCount());
        } finally {
            gw.shutdown();
        }
    }

    @Test
    public void gateway_classifiesOversizeResponseAsMalformedAndCountsUtf8Bytes() throws Exception {
        String rawKey = "sk-oversize-secret-1234567890-WXYZ";
        SecureAiKeyStore.storeApiKey(context, keyPrefsName, "openai", rawKey);

        // CountingInputStream must count raw UTF-8 bytes (2 bytes per Persian char), not char count
        byte[] persianBytes = "سلام".getBytes(java.nio.charset.StandardCharsets.UTF_8);
        assertEquals(8, persianBytes.length);
        boolean threwOnBytes = false;
        try (AiProviderHttpGateway.CountingInputStream cis =
                     new AiProviderHttpGateway.CountingInputStream(new java.io.ByteArrayInputStream(persianBytes), 6)) {
            byte[] buf = new byte[16];
            cis.read(buf);
        } catch (AiProviderHttpGateway.ResponseTooLargeException expected) {
            threwOnBytes = true;
        }
        assertTrue("CountingInputStream must enforce UTF-8 byte cap", threwOnBytes);

        AiProviderHttpGateway gw = new AiProviderHttpGateway(
                context,
                keyPrefsName,
                false,
                (req, cancelled, streamEmitter) -> {
                    throw new AiProviderHttpGateway.ResponseTooLargeException("too big");
                },
                Executors.newSingleThreadExecutor()
        );
        try {
            CountDownLatch latch = new CountDownLatch(1);
            AtomicReference<JSONObject> done = new AtomicReference<>();
            String spec = new JSONObject()
                    .put("providerId", "openai")
                    .put("baseUrl", "https://api.openai.com/v1")
                    .put("path", "/chat/completions")
                    .put("method", "POST")
                    .put("bodyJson", "{}")
                    .toString();
            gw.startRequest("req_big_1", spec, evt -> {
                try { done.set(new JSONObject(evt)); } catch (Exception ignored) {}
                latch.countDown();
            });
            assertTrue(latch.await(5, TimeUnit.SECONDS));
            assertFalse(done.get().getBoolean("ok"));
            assertEquals("MALFORMED_RESPONSE", done.get().getString("code"));
            assertEquals(0, gw.activeRequestCount());
        } finally {
            gw.shutdown();
        }
    }

    @Test
    public void gateway_returnsCleanErrorWhenStartedAfterShutdown() throws Exception {
        String rawKey = "sk-shutdown-secret-1234567890-ABCD";
        SecureAiKeyStore.storeApiKey(context, keyPrefsName, "openai", rawKey);

        AiProviderHttpGateway gw = new AiProviderHttpGateway(
                context,
                keyPrefsName,
                false,
                (req, cancelled, streamEmitter) -> new AiProviderHttpGateway.Response(200, "application/json", "", "{}", false),
                Executors.newSingleThreadExecutor()
        );
        gw.shutdown();

        String spec = new JSONObject()
                .put("providerId", "openai")
                .put("baseUrl", "https://api.openai.com/v1")
                .put("path", "/chat/completions")
                .put("method", "POST")
                .put("bodyJson", "{}")
                .toString();
        JSONObject res = new JSONObject(gw.startRequest("req_after_shutdown", spec, evt -> {}));
        assertFalse(res.getBoolean("ok"));
        assertEquals("GATEWAY_SHUTDOWN", res.getString("code"));
        assertEquals(0, gw.activeRequestCount());
    }

    @Test
    public void gateway_supportsGeminiXGoogApiKeyAuthSafeQueriesAndRedactsKey() throws Exception {
        // Safe query suffix allowed; query-based secret rejected
        assertTrue(AiProviderSecurity.validateEndpointUrl(
                "https://generativelanguage.googleapis.com/v1beta", "/interactions?alt=sse", false).ok);
        assertTrue(AiProviderSecurity.validateEndpointUrl(
                "https://generativelanguage.googleapis.com/v1beta", "/models?pageSize=100", false).ok);
        assertEquals("INVALID_ENDPOINT", AiProviderSecurity.validateEndpointUrl(
                "https://generativelanguage.googleapis.com/v1beta", "/models?key=leaked", false).code);

        String rawKey = "AIzaSyAndroidGeminiSecretKey987654321";
        SecureAiKeyStore.storeApiKey(context, keyPrefsName, "gemini", rawKey);

        AtomicReference<String> seenHeaderName = new AtomicReference<>("");
        AtomicReference<String> seenHeaderValue = new AtomicReference<>("");
        AtomicReference<String> seenPath = new AtomicReference<>("");
        AiProviderHttpGateway gw = new AiProviderHttpGateway(
                context,
                keyPrefsName,
                false,
                (req, cancelled, streamEmitter) -> {
                    seenHeaderName.set(req.authHeaderName);
                    seenHeaderValue.set(req.authHeader);
                    seenPath.set(req.url);
                    return new AiProviderHttpGateway.Response(
                            401,
                            "application/json",
                            "",
                            "{\"error\":{\"message\":\"Bad x-goog-api-key: " + rawKey + "\"}}",
                            false
                    );
                },
                Executors.newSingleThreadExecutor()
        );
        try {
            CountDownLatch latch = new CountDownLatch(1);
            List<String> events = Collections.synchronizedList(new ArrayList<>());
            String spec = new JSONObject()
                    .put("providerId", "gemini")
                    .put("baseUrl", "https://generativelanguage.googleapis.com/v1beta")
                    .put("path", "/interactions?alt=sse")
                    .put("authScheme", "x-goog-api-key")
                    .put("method", "POST")
                    .put("bodyJson", "{\"model\":\"gemini-2.5-flash\",\"input\":\"سلام\"}")
                    .toString();

            JSONObject start = new JSONObject(gw.startRequest("req_gem_1", spec, evt -> {
                events.add(evt);
                latch.countDown();
            }));
            assertTrue(start.getBoolean("ok"));
            assertTrue(latch.await(5, TimeUnit.SECONDS));

            assertEquals("x-goog-api-key", seenHeaderName.get());
            assertEquals(rawKey, seenHeaderValue.get());
            assertEquals("https://generativelanguage.googleapis.com/v1beta/interactions?alt=sse", seenPath.get());
            assertEquals(1, events.size());
            assertFalse("Callback must never leak raw Gemini API key", events.get(0).contains(rawKey));
            assertTrue(events.get(0).contains("[REDACTED]"));
        } finally {
            gw.shutdown();
        }
    }
}

