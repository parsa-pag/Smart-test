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
}
