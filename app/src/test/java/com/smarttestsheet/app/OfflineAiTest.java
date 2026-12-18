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

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SNIHostName;
import javax.net.ssl.SNIMatcher;
import javax.net.ssl.SNIServerName;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLHandshakeException;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLPeerUnverifiedException;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.StandardConstants;
import javax.net.ssl.TrustManagerFactory;

import static org.junit.Assert.*;

/**
 * Phase 4A Robolectric unit & mocked integration tests for Android Offline AI:
 *  - Download URL HTTPS & SSRF/redirect validation (including signed CDN query strings)
 *  - StatFs space check, Range resume, SHA-256 + byte verification, corrupt cleanup, and delete reclaim
 *  - OfflineLlmRuntime guards & lifecycle
 *  - MainActivity.AndroidBridge offlineAi* surface & zero bundled model assets check
 *
 * Uses mocked HTTP connections and small synthetic payloads (never runs real 614MB download or LiteRT C++ inference).
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class OfflineAiTest {

    private Context context;
    private File tempBaseDir;

    @Before
    public void setUp() {
        context = ApplicationProvider.getApplicationContext();
        tempBaseDir = new File(context.getCacheDir(), "offline_ai_test_" + UUID.randomUUID().toString().replace("-", ""));
        tempBaseDir.mkdirs();
    }

    @After
    public void tearDown() {
        deleteRecursive(tempBaseDir);
    }

    private static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        File[] children = f.listFiles();
        if (children != null) {
            for (File c : children) deleteRecursive(c);
        }
        f.delete();
    }

    private static String sha256Hex(byte[] data) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] hash = md.digest(data);
        StringBuilder sb = new StringBuilder();
        for (byte b : hash) sb.append(String.format(Locale.ROOT, "%02x", b & 0xFF));
        return sb.toString();
    }

    private static OfflineModelManager.DownloadConnection mockResponse(
            int status, String locationHeader, byte[] body
    ) {
        return mockResponse(status, locationHeader, null, body);
    }

    private static OfflineModelManager.DownloadConnection mockResponse(
            int status, String locationHeader, String contentRangeHeader, byte[] body
    ) {
        return new OfflineModelManager.DownloadConnection() {
            @Override public int getResponseCode() { return status; }
            @Override public String getHeaderField(String name) {
                if ("Location".equalsIgnoreCase(name)) return locationHeader;
                if ("Content-Range".equalsIgnoreCase(name)) return contentRangeHeader;
                return null;
            }
            @Override public long getContentLengthLong() { return body != null ? body.length : -1L; }
            @Override public InputStream getInputStream() {
                return new ByteArrayInputStream(body != null ? body : new byte[0]);
            }
            @Override public InputStream getErrorStream() { return null; }
            @Override public void disconnect() {}
        };
    }

    @Test
    public void downloadUrlSecurity_allowsSignedCdnQueriesWhileBlockingHttpAndPrivateSsrf() {
        assertTrue(AiProviderSecurity.validateDownloadUrl(OfflineModelManager.MODEL_URL, false).ok);
        assertTrue(AiProviderSecurity.validateDownloadUrl(
                "https://cas-bridge.xethub.hf.co/xet-bridge-us/abc123?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeef",
                false
        ).ok);

        assertEquals("HTTPS_REQUIRED", AiProviderSecurity.validateDownloadUrl("http://huggingface.co/model.litertlm", false).code);
        assertEquals("HTTPS_REQUIRED", AiProviderSecurity.validateDownloadUrl("file:///sdcard/model.litertlm", false).code);
        assertEquals("INVALID_ENDPOINT", AiProviderSecurity.validateDownloadUrl("https://user:pass@huggingface.co/model.litertlm", false).code);
        assertEquals("INVALID_ENDPOINT", AiProviderSecurity.validateDownloadUrl("https://huggingface.co/model.litertlm#frag", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateDownloadUrl("https://127.0.0.1/model.litertlm", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateDownloadUrl("https://192.168.1.2/model.litertlm", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateDownloadUrl("https://169.254.169.254/latest/meta-data", false).code);
        assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateDownloadUrl("https://nas.local/model.litertlm", false).code);
    }

    @Test
    public void modelManager_supportsRedirectSignedCdnRangeResumeSha256VerifyAndDelete() throws Exception {
        byte[] payload = "QWEN3-0.6B-LITERTLM-SYNTHETIC-MODEL-PAYLOAD-1234567890".getBytes(StandardCharsets.UTF_8);
        String expectedHash = sha256Hex(payload);

        // Pre-write first 16 bytes into .part so startDownload exercises HTTP Range resume
        File part = new File(tempBaseDir, "model.litertlm.part");
        try (FileOutputStream fos = new FileOutputStream(part)) {
            fos.write(Arrays.copyOfRange(payload, 0, 16));
        }

        List<String> requestedUrls = Collections.synchronizedList(new ArrayList<>());
        List<Long> requestedOffsets = Collections.synchronizedList(new ArrayList<>());
        ExecutorService exec = Executors.newSingleThreadExecutor();

        OfflineModelManager.DownloadConnectionFactory factory = (url, rangeStart) -> {
            requestedUrls.add(url);
            requestedOffsets.add(rangeStart);
            if (url.startsWith("https://huggingface.co/")) {
                return mockResponse(
                        302,
                        "https://cdn-lfs.hf.co/obj/model.litertlm?Signature=signed123&Expires=999999",
                        null
                );
            }
            byte[] tail = Arrays.copyOfRange(payload, (int) rangeStart, payload.length);
            return mockResponse(
                    206,
                    null,
                    "bytes " + rangeStart + "-" + (payload.length - 1) + "/" + payload.length,
                    tail
            );
        };

        OfflineModelManager mgr = new OfflineModelManager(
                tempBaseDir,
                OfflineModelManager.MODEL_URL,
                payload.length,
                expectedHash,
                64L,
                false,
                factory,
                dir -> 1024L * 1024L * 1024L,
                exec
        );

        try {
            CountDownLatch readyLatch = new CountDownLatch(1);
            mgr.setStatusListener(jsonStr -> {
                try {
                    JSONObject st = new JSONObject(jsonStr);
                    if ("ready".equals(st.optString("state"))) {
                        readyLatch.countDown();
                    }
                } catch (Exception ignored) {
                }
            });

            JSONObject preSt = new JSONObject(mgr.getStatusJsonString());
            assertEquals("idle", preSt.getString("state"));
            assertTrue(preSt.getBoolean("hasEnoughSpace"));

            JSONObject startRes = new JSONObject(mgr.startDownload(null));
            assertTrue(startRes.getBoolean("ok"));
            assertTrue("Model download should verify and become ready", readyLatch.await(5, TimeUnit.SECONDS));

            assertEquals(2, requestedUrls.size());
            assertTrue(requestedUrls.get(1).contains("Signature=signed123"));
            assertEquals(16L, requestedOffsets.get(0).longValue());
            assertTrue(mgr.isReady());
            assertTrue(mgr.getModelFile().exists());
            assertFalse(part.exists());

            JSONObject readySt = new JSONObject(mgr.getStatusJsonString());
            assertEquals("ready", readySt.getString("state"));
            assertTrue(readySt.getBoolean("downloaded"));
            assertTrue(readySt.getBoolean("verified"));
            assertEquals(100, readySt.getInt("progressPct"));

            // Backend selection persists across reload
            JSONObject gpuRes = new JSONObject(mgr.setBackend("gpu", null));
            assertEquals("gpu", gpuRes.getString("backend"));
            OfflineModelManager reloaded = new OfflineModelManager(
                    tempBaseDir, OfflineModelManager.MODEL_URL, payload.length, expectedHash,
                    64L, false, factory, dir -> 1024L * 1024L, Executors.newSingleThreadExecutor()
            );
            assertTrue(reloaded.isReady());
            assertEquals("gpu", reloaded.getBackend());
            reloaded.shutdown();

            // Delete removes file and resets status
            JSONObject delRes = new JSONObject(mgr.deleteModel(null));
            assertTrue(delRes.getBoolean("ok"));
            assertFalse(mgr.isReady());
            assertFalse(mgr.getModelFile().exists());
            assertEquals("idle", delRes.getString("state"));
            assertEquals(0L, delRes.getLong("downloadedBytes"));
        } finally {
            mgr.shutdown();
        }
    }

    @Test
    public void modelManager_blocksInsufficientSpaceSsrfRedirectAndSha256Mismatch() throws Exception {
        byte[] payload = "VALID-PAYLOAD".getBytes(StandardCharsets.UTF_8);

        // 1) Insufficient disk space rejected before opening connection
        OfflineModelManager lowSpaceMgr = new OfflineModelManager(
                tempBaseDir,
                OfflineModelManager.MODEL_URL,
                OfflineModelManager.EXPECTED_BYTES,
                OfflineModelManager.EXPECTED_SHA256,
                OfflineModelManager.REQUIRED_FREE_HEADROOM_BYTES,
                false,
                (u, r) -> { fail("Network must not run when space is insufficient"); return null; },
                dir -> 50L * 1024L * 1024L,
                Executors.newSingleThreadExecutor()
        );
        JSONObject spaceErr = new JSONObject(lowSpaceMgr.startDownload(null));
        assertFalse(spaceErr.getBoolean("ok"));
        assertEquals("INSUFFICIENT_STORAGE", spaceErr.getString("code"));
        lowSpaceMgr.shutdown();

        // 2) Redirect to private IPv4 metadata target blocked immediately
        CountDownLatch ssrfLatch = new CountDownLatch(1);
        AtomicReference<JSONObject> ssrfErr = new AtomicReference<>();
        OfflineModelManager ssrfMgr = new OfflineModelManager(
                new File(tempBaseDir, "ssrf"),
                OfflineModelManager.MODEL_URL,
                payload.length,
                sha256Hex(payload),
                64L,
                false,
                (u, r) -> mockResponse(302, "https://169.254.169.254/latest/secret", null),
                dir -> 1024L * 1024L * 1024L,
                Executors.newSingleThreadExecutor()
        );
        ssrfMgr.setStatusListener(s -> {
            try {
                JSONObject o = new JSONObject(s);
                if ("error".equals(o.optString("state"))) {
                    ssrfErr.set(o);
                    ssrfLatch.countDown();
                }
            } catch (Exception ignored) {}
        });
        ssrfMgr.startDownload(null);
        assertTrue(ssrfLatch.await(5, TimeUnit.SECONDS));
        assertEquals("PRIVATE_HOST_BLOCKED", ssrfErr.get().getString("code"));
        ssrfMgr.shutdown();

        // 3) SHA-256 mismatch rejects promotion and deletes corrupted .part file
        File shaDir = new File(tempBaseDir, "sha");
        CountDownLatch shaLatch = new CountDownLatch(1);
        AtomicReference<JSONObject> shaErr = new AtomicReference<>();
        OfflineModelManager shaMgr = new OfflineModelManager(
                shaDir,
                OfflineModelManager.MODEL_URL,
                payload.length,
                "0000000000000000000000000000000000000000000000000000000000000000",
                64L,
                false,
                (u, r) -> mockResponse(200, null, payload),
                dir -> 1024L * 1024L * 1024L,
                Executors.newSingleThreadExecutor()
        );
        shaMgr.setStatusListener(s -> {
            try {
                JSONObject o = new JSONObject(s);
                if ("error".equals(o.optString("state"))) {
                    shaErr.set(o);
                    shaLatch.countDown();
                }
            } catch (Exception ignored) {}
        });
        shaMgr.startDownload(null);
        assertTrue(shaLatch.await(5, TimeUnit.SECONDS));
        assertEquals("CHECKSUM_MISMATCH", shaErr.get().getString("code"));
        assertFalse(new File(shaDir, "model.litertlm").exists());
        assertFalse(new File(shaDir, "model.litertlm.part").exists());
        shaMgr.shutdown();
    }

    @Test
    public void runtimeAndBridge_guardMissingModelExposeAllBridgeMethodsAndHaveZeroBundledModelsInAssets() {
        OfflineLlmRuntime rt = new OfflineLlmRuntime(context);
        JSONObject rtStatus = rt.getStatusJson();
        assertFalse(rtStatus.optBoolean("loaded"));
        assertTrue(rtStatus.has("abiSupported"));
        assertTrue(rtStatus.has("totalRamMb"));

        AtomicReference<String> errCode = new AtomicReference<>("");
        rt.startChat(
                "req_missing_1",
                new File(tempBaseDir, "nonexistent.litertlm"),
                tempBaseDir,
                "cpu",
                "system",
                "hello",
                1000,
                new OfflineLlmRuntime.StreamListener() {
                    @Override public void onChunk(String delta, String accumulated) {}
                    @Override public void onComplete(String fullText, String backendUsed, String fallbackNote) {
                        fail("Missing model must not complete");
                    }
                    @Override public void onError(String code, String message) {
                        errCode.set(code);
                    }
                }
        );
        assertEquals("MODEL_NOT_DOWNLOADED", errCode.get());
        rt.close();

        // AndroidBridge exposes all 8 offlineAi* methods
        Class<?> bridgeClass = null;
        for (Class<?> inner : MainActivity.class.getDeclaredClasses()) {
            if ("AndroidBridge".equals(inner.getSimpleName())) {
                bridgeClass = inner;
                break;
            }
        }
        assertNotNull(bridgeClass);
        List<String> expectedMethods = Arrays.asList(
                "offlineAiGetStatus",
                "offlineAiStartDownload",
                "offlineAiPauseDownload",
                "offlineAiCancelDownload",
                "offlineAiDeleteModel",
                "offlineAiSetBackend",
                "offlineAiChatStart",
                "offlineAiChatCancel"
        );
        List<String> foundMethods = new ArrayList<>();
        for (Method m : bridgeClass.getDeclaredMethods()) {
            if (m.isAnnotationPresent(JavascriptInterface.class)) {
                foundMethods.add(m.getName());
            }
        }
        for (String name : expectedMethods) {
            assertTrue("Missing @JavascriptInterface method: " + name, foundMethods.contains(name));
        }

        // Verify NO .litertlm or model binary is bundled inside app/src/main/assets
        File assetsDir = new File("src/main/assets");
        if (!assetsDir.exists()) {
            assetsDir = new File("app/src/main/assets");
        }
        assertTrue("Assets directory should exist", assetsDir.exists());
        File[] files = assetsDir.listFiles();
        assertNotNull(files);
        for (File f : files) {
            String low = f.getName().toLowerCase(Locale.ROOT);
            assertFalse("Model binary must NEVER be bundled in assets: " + f.getName(),
                    low.endsWith(".litertlm") || low.endsWith(".tflite") || low.endsWith(".task"));
        }
    }

    @Test
    public void phase4b_verifiedHuggingFaceMetadataSpeedReportingAndOvernightJavaSync() throws Exception {
        // 1) Exact verified Hugging Face Qwen3-0.6B.litertlm metadata
        assertEquals(613722264L, OfflineModelManager.EXPECTED_BYTES);
        assertEquals("c5f39b4191926786c3e6668b62af4d6eb15248dfc7a5348252a9b406f33f2108", OfflineModelManager.EXPECTED_SHA256);
        assertEquals("Apache-2.0", OfflineModelManager.MODEL_LICENSE);
        assertEquals(1500L, OfflineModelManager.MIN_TOTAL_RAM_MB);

        // 2) Live download emits speedBytesPerSec and resets to 0 on completion
        byte[] chunk = new byte[128 * 1024];
        Arrays.fill(chunk, (byte) 0x41);
        String chunkHash = sha256Hex(chunk);
        List<Long> observedSpeeds = Collections.synchronizedList(new ArrayList<>());
        CountDownLatch doneLatch = new CountDownLatch(1);
        OfflineModelManager spdMgr = new OfflineModelManager(
                new File(tempBaseDir, "spd"),
                OfflineModelManager.MODEL_URL,
                chunk.length,
                chunkHash,
                64L,
                false,
                (u, r) -> mockResponse(200, null, chunk),
                dir -> 1024L * 1024L * 1024L,
                Executors.newSingleThreadExecutor()
        );
        spdMgr.setStatusListener(s -> {
            try {
                JSONObject o = new JSONObject(s);
                if ("downloading".equals(o.optString("state")) && o.has("speedBytesPerSec")) {
                    observedSpeeds.add(o.optLong("speedBytesPerSec", 0L));
                } else if ("ready".equals(o.optString("state"))) {
                    doneLatch.countDown();
                }
            } catch (Exception ignored) {}
        });
        assertTrue(new JSONObject(spdMgr.startDownload(null)).getBoolean("ok"));
        assertTrue(doneLatch.await(5, TimeUnit.SECONDS));
        assertFalse("Expected speedBytesPerSec updates while downloading", observedSpeeds.isEmpty());
        assertEquals(0L, new JSONObject(spdMgr.getStatusJsonString()).optLong("speedBytesPerSec", -1L));
        spdMgr.shutdown();

        // 3) Android Java background sync attributes 100% of overnight focus session to start day without midnight splitting
        Class<?> syncClass = Class.forName("com.smarttestsheet.app.GitHubCommunitySync");
        Method resolveDate = syncClass.getDeclaredMethod("resolveFocusStudyDateKey", JSONObject.class);
        resolveDate.setAccessible(true);
        Method dayElapsed = syncClass.getDeclaredMethod("computeFocusDayElapsedSec", JSONObject.class, long.class, String.class, long.class);
        dayElapsed.setAccessible(true);

        long startMs = new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US)
                .parse("2026-12-17 23:45:00").getTime();
        long pauseMs = new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US)
                .parse("2026-12-18 00:05:00").getTime(); // 20m active before pause
        long resumeMs = new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US)
                .parse("2026-12-18 00:15:00").getTime();
        long checkMs = new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US)
                .parse("2026-12-18 00:40:00").getTime(); // +25m = 45m total active

        org.json.JSONArray segs = new org.json.JSONArray();
        segs.put(new JSONObject().put("startTs", startMs).put("endTs", pauseMs));
        segs.put(new JSONObject().put("startTs", resumeMs).put("endTs", 0L));
        JSONObject overnightFocus = new JSONObject()
                .put("phase", "work")
                .put("isPaused", false)
                .put("originStartedAt", startMs)
                .put("startedAt", startMs)
                .put("studyDateKey", "2026-12-17")
                .put("segments", segs);

        assertEquals("2026-12-17", resolveDate.invoke(null, overnightFocus));
        long day1Sec = (Long) dayElapsed.invoke(null, overnightFocus, checkMs, "2026-12-17", 7L * 86400L);
        long day2Sec = (Long) dayElapsed.invoke(null, overnightFocus, checkMs, "2026-12-18", 7L * 86400L);
        assertEquals(45L * 60L, day1Sec);
        assertEquals(0L, day2Sec);
    }

    private static KeyStore createTestPkcs12Keystore(File targetFile, String dnsHost) throws Exception {
        if (targetFile.exists()) {
            targetFile.delete();
        }
        String keytoolPath = System.getProperty("java.home") + File.separator + "bin" + File.separator + "keytool";
        if (!new File(keytoolPath).exists()) {
            keytoolPath = "keytool";
        }
        Process proc = new ProcessBuilder(
                keytoolPath,
                "-genkeypair",
                "-alias", "testcert",
                "-keyalg", "RSA",
                "-keysize", "2048",
                "-validity", "30",
                "-storetype", "PKCS12",
                "-keystore", targetFile.getAbsolutePath(),
                "-storepass", "changeit",
                "-keypass", "changeit",
                "-dname", "CN=" + dnsHost + ", O=Test, C=US",
                "-ext", "SAN=dns:" + dnsHost
        ).redirectErrorStream(true).start();
        String out = new String(proc.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        int exit = proc.waitFor();
        assertEquals("keytool failed: " + out, 0, exit);
        KeyStore ks = KeyStore.getInstance("PKCS12");
        try (FileInputStream fis = new FileInputStream(targetFile)) {
            ks.load(fis, "changeit".toCharArray());
        }
        return ks;
    }

    private interface ThrowingRunnable {
        void run() throws Exception;
    }

    private static void withJdkTlsProvider(ThrowingRunnable block) throws Exception {
        java.security.Provider conscrypt = java.security.Security.getProvider("Conscrypt");
        int origPos = -1;
        if (conscrypt != null) {
            java.security.Provider[] all = java.security.Security.getProviders();
            for (int i = 0; i < all.length; i++) {
                if (all[i] == conscrypt) {
                    origPos = i + 1;
                    break;
                }
            }
            java.security.Security.removeProvider("Conscrypt");
        }
        try {
            block.run();
        } finally {
            if (conscrypt != null && origPos > 0) {
                java.security.Security.insertProviderAt(conscrypt, origPos);
            }
        }
    }

    private static SSLContext createSslContextFromKeystore(KeyStore serverKeyStore, KeyStore clientTrustStore) throws Exception {
        KeyManagerFactory kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        if (serverKeyStore != null) {
            kmf.init(serverKeyStore, "changeit".toCharArray());
        }
        TrustManagerFactory tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        tmf.init(clientTrustStore);
        SSLContext ctx = java.security.Security.getProvider("SunJSSE") != null
                ? SSLContext.getInstance("TLS", "SunJSSE")
                : SSLContext.getInstance("TLS");
        ctx.init(serverKeyStore != null ? kmf.getKeyManagers() : null, clientTrustStore != null ? tmf.getTrustManagers() : null, null);
        return ctx;
    }

    @Test
    public void phase4c_defaultFactoryPinsActualConnectedSocketIpPreservesSniAndEnforcesTlsVerification() throws Exception {
        withJdkTlsProvider(() -> runDefaultFactoryPinnedSocketTest());
    }

    private void runDefaultFactoryPinnedSocketTest() throws Exception {
        KeyStore validKs = createTestPkcs12Keystore(new File(tempBaseDir, "valid.p12"), "cdn-test.example.com");
        KeyStore wrongKs = createTestPkcs12Keystore(new File(tempBaseDir, "wrong.p12"), "wrong-host.example.com");

        SSLContext serverCtx = createSslContextFromKeystore(validKs, null);
        SSLContext clientTrustedCtx = createSslContextFromKeystore(null, validKs);
        SSLContext wrongServerCtx = createSslContextFromKeystore(wrongKs, null);
        SSLContext trustBothCtx = KeyStore.getInstance("PKCS12") != null ? null : null;
        KeyStore wrongTrustKs = KeyStore.getInstance("PKCS12");
        wrongTrustKs.load(null, null);
        wrongTrustKs.setCertificateEntry("wrong", wrongKs.getCertificate("testcert"));
        trustBothCtx = createSslContextFromKeystore(null, wrongTrustKs);

        byte[] payload = "PINNED-TLS-MODEL-BYTES-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ".getBytes(StandardCharsets.UTF_8);
        String expectedSha = sha256Hex(payload);

        InetAddress ip1 = InetAddress.getByAddress("cdn-test.example.com", new byte[]{127, 0, 0, 1});
        InetAddress ip2 = InetAddress.getByAddress("cdn-test.example.com", new byte[]{127, 0, 0, 2});

        // Bind Server 1 on 127.0.0.1 and decoy Server 2 on 127.0.0.2 on the exact same port!
        SSLServerSocket server1 = (SSLServerSocket) serverCtx.getServerSocketFactory().createServerSocket();
        server1.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0));
        int port = server1.getLocalPort();

        SSLServerSocket decoyServer2 = (SSLServerSocket) serverCtx.getServerSocketFactory().createServerSocket();
        boolean decoyBoundSamePort = false;
        try {
            decoyServer2.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.2"), port));
            decoyBoundSamePort = true;
        } catch (IOException e) {
            decoyServer2.close();
            decoyServer2 = (SSLServerSocket) serverCtx.getServerSocketFactory().createServerSocket();
            decoyServer2.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0));
        }
        final SSLServerSocket finalDecoy = decoyServer2;

        AtomicReference<String> observedSni = new AtomicReference<>("");
        AtomicReference<String> observedHostHeader = new AtomicReference<>("");
        AtomicReference<InetAddress> serverLocalAddr = new AtomicReference<>();
        AtomicInteger decoyHits = new AtomicInteger(0);

        Thread decoyThread = new Thread(() -> {
            try (Socket s = finalDecoy.accept()) {
                decoyHits.incrementAndGet();
            } catch (IOException ignored) {
            }
        });
        decoyThread.setDaemon(true);
        decoyThread.start();

        SSLParameters srvParams = server1.getSSLParameters();
        srvParams.setSNIMatchers(Collections.singletonList(new SNIMatcher(StandardConstants.SNI_HOST_NAME) {
            @Override
            public boolean matches(SNIServerName serverName) {
                if (serverName instanceof SNIHostName) {
                    observedSni.set(((SNIHostName) serverName).getAsciiName());
                }
                return true;
            }
        }));
        server1.setSSLParameters(srvParams);

        AtomicReference<Throwable> srv1Err = new AtomicReference<>();
        Thread srv1Thread = new Thread(() -> {
            try (SSLSocket s = (SSLSocket) server1.accept()) {
                s.startHandshake();
                serverLocalAddr.set(s.getLocalAddress());
                BufferedReader r = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.ISO_8859_1));
                String line;
                while ((line = r.readLine()) != null && !line.isEmpty()) {
                    if (line.toLowerCase(Locale.ROOT).startsWith("host:")) {
                        observedHostHeader.set(line.substring(5).trim());
                    }
                }
                OutputStream os = s.getOutputStream();
                String hdr = "HTTP/1.1 200 OK\r\n"
                        + "Content-Length: " + payload.length + "\r\n"
                        + "Connection: close\r\n\r\n";
                os.write(hdr.getBytes(StandardCharsets.ISO_8859_1));
                os.write(payload);
                os.flush();
            } catch (Throwable t) {
                srv1Err.set(t);
            }
        });
        srv1Thread.setDaemon(true);
        srv1Thread.start();

        AtomicInteger dnsLookupCount = new AtomicInteger(0);
        // Poisoned DNS resolver: 1st lookup returns 127.0.0.1; ANY 2nd lookup flips to 127.0.0.2!
        AiProviderSecurity.DnsResolver poisonedResolver = host -> {
            int n = dnsLookupCount.incrementAndGet();
            return new InetAddress[]{n == 1 ? ip1 : ip2};
        };

        OfflineModelManager.DefaultDownloadConnectionFactory factory =
                new OfflineModelManager.DefaultDownloadConnectionFactory(
                        clientTrustedCtx.getSocketFactory(),
                        HttpsURLConnection.getDefaultHostnameVerifier(),
                        true
                );

        OfflineModelManager mgr = new OfflineModelManager(
                new File(tempBaseDir, "real_tls"),
                "https://cdn-test.example.com:" + port + "/qwen3/model.litertlm?Sig=1",
                payload.length,
                expectedSha,
                64L,
                true,
                factory,
                dir -> 1024L * 1024L * 1024L,
                Executors.newSingleThreadExecutor(),
                poisonedResolver,
                true
        );

        try {
            CountDownLatch readyLatch = new CountDownLatch(1);
            AtomicReference<JSONObject> lastErr = new AtomicReference<>();
            mgr.setStatusListener(s -> {
                try {
                    JSONObject o = new JSONObject(s);
                    if ("ready".equals(o.optString("state"))) {
                        readyLatch.countDown();
                    } else if ("error".equals(o.optString("state"))) {
                        lastErr.set(o);
                        readyLatch.countDown();
                    }
                } catch (Exception ignored) {}
            });
            assertTrue(new JSONObject(mgr.startDownload(null)).getBoolean("ok"));
            assertTrue(readyLatch.await(5, TimeUnit.SECONDS));
            if (srv1Err.get() != null) {
                throw new AssertionError("Server thread error", srv1Err.get());
            }
            assertNull("Unexpected download error: " + lastErr.get(), lastErr.get());
            assertTrue(mgr.isReady());

            // Proof: DNS resolved ONCE; socket connected to 127.0.0.1 (never flipped to 127.0.0.2 decoy)
            assertEquals(1, dnsLookupCount.get());
            if (decoyBoundSamePort) {
                assertEquals(0, decoyHits.get());
            }
            assertEquals(InetAddress.getByName("127.0.0.1"), serverLocalAddr.get());
            assertEquals("cdn-test.example.com", observedSni.get());
            assertEquals("cdn-test.example.com:" + port, observedHostHeader.get());
        } finally {
            mgr.shutdown();
            server1.close();
            finalDecoy.close();
        }

        // Verify direct openPinned on a mismatched-hostname TLS cert MUST fail HostnameVerifier / HTTPS endpoint check
        SSLServerSocket wrongSrv = (SSLServerSocket) wrongServerCtx.getServerSocketFactory().createServerSocket();
        wrongSrv.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0));
        int wrongPort = wrongSrv.getLocalPort();
        Thread wrongThread = new Thread(() -> {
            while (!wrongSrv.isClosed()) {
                try (SSLSocket s = (SSLSocket) wrongSrv.accept()) {
                    s.startHandshake();
                } catch (Exception ignored) {
                }
            }
        });
        wrongThread.setDaemon(true);
        wrongThread.start();
        try {
            // Also verify direct getConnectedAddress() on a valid pinned connection
            try (SSLServerSocket obsSrv = (SSLServerSocket) serverCtx.getServerSocketFactory().createServerSocket()) {
                obsSrv.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0));
                int obsPort = obsSrv.getLocalPort();
                Thread obsThread = new Thread(() -> {
                    try {
                        // Connection 1: valid 200 OK
                        try (SSLSocket s = (SSLSocket) obsSrv.accept()) {
                            BufferedReader r = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.ISO_8859_1));
                            String l;
                            while ((l = r.readLine()) != null && !l.isEmpty()) {}
                            s.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Length: " + payload.length + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
                            s.getOutputStream().write(payload);
                            s.getOutputStream().flush();
                        }
                        // Connection 2: declares Content-Length: 100 but truncates after 20 bytes
                        try (SSLSocket s = (SSLSocket) obsSrv.accept()) {
                            BufferedReader r = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.ISO_8859_1));
                            String l;
                            while ((l = r.readLine()) != null && !l.isEmpty()) {}
                            s.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n".getBytes(StandardCharsets.ISO_8859_1));
                            s.getOutputStream().write(Arrays.copyOfRange(payload, 0, 20));
                            s.getOutputStream().flush();
                        }
                    } catch (Exception ignored) {
                    }
                });
                obsThread.setDaemon(true);
                obsThread.start();

                OfflineModelManager.DownloadConnection directConn = factory.openPinned(
                        "https://cdn-test.example.com:" + obsPort + "/direct.litertlm",
                        InetAddress.getByName("127.0.0.1"),
                        0L
                );
                try {
                    assertEquals(200, directConn.getResponseCode());
                    assertEquals(InetAddress.getByName("127.0.0.1"), directConn.getConnectedAddress());
                    assertEquals(payload.length, directConn.getInputStream().readAllBytes().length);
                } finally {
                    directConn.disconnect();
                }

                // Truncated Content-Length must throw EOFException/IOException instead of silent partial read
                OfflineModelManager.DownloadConnection truncConn = factory.openPinned(
                        "https://cdn-test.example.com:" + obsPort + "/trunc.litertlm",
                        InetAddress.getByName("127.0.0.1"),
                        0L
                );
                try {
                    truncConn.getInputStream().readAllBytes();
                    fail("Truncated Content-Length stream must throw IOException on premature EOF");
                } catch (IOException expected) {
                    // Expected ExactLengthInputStream EOFException
                } finally {
                    truncConn.disconnect();
                }
            }

            OfflineModelManager.DefaultDownloadConnectionFactory trustedWrongCaFactory =
                    new OfflineModelManager.DefaultDownloadConnectionFactory(
                            trustBothCtx.getSocketFactory(),
                            HttpsURLConnection.getDefaultHostnameVerifier(),
                            true
                    );
            try {
                trustedWrongCaFactory.openPinned(
                        "https://cdn-test.example.com:" + wrongPort + "/model.litertlm",
                        InetAddress.getByName("127.0.0.1"),
                        0L
                );
                fail("Hostname mismatch certificate must be rejected even with pinned IP");
            } catch (SSLPeerUnverifiedException | SSLHandshakeException expected) {
                // Expected: strict hostname verification preserved when dialing pinned IP
            }

            // Default system TrustManager MUST reject untrusted cert
            OfflineModelManager.DefaultDownloadConnectionFactory systemTrustFactory =
                    new OfflineModelManager.DefaultDownloadConnectionFactory(
                            (SSLSocketFactory) SSLSocketFactory.getDefault(),
                            HttpsURLConnection.getDefaultHostnameVerifier(),
                            true
                    );
            try {
                systemTrustFactory.openPinned(
                        "https://cdn-test.example.com:" + wrongPort + "/model.litertlm",
                        InetAddress.getByName("127.0.0.1"),
                        0L
                );
                fail("Untrusted server certificate must fail system TrustManager validation");
            } catch (SSLHandshakeException expected) {
                // Expected
            }
        } finally {
            wrongSrv.close();
        }
    }

    @Test
    public void phase4c_realTlsServerRedirectAndHttp416ChunkedRecovery() throws Exception {
        withJdkTlsProvider(() -> runRealTlsRedirectAnd416Test());
    }

    private void runRealTlsRedirectAnd416Test() throws Exception {
        KeyStore ks1 = createTestPkcs12Keystore(new File(tempBaseDir, "hop1.p12"), "hf-origin.example.com");
        KeyStore ks2 = createTestPkcs12Keystore(new File(tempBaseDir, "hop2.p12"), "cdn-edge.example.com");
        KeyStore combinedTrust = KeyStore.getInstance("PKCS12");
        combinedTrust.load(null, null);
        combinedTrust.setCertificateEntry("h1", ks1.getCertificate("testcert"));
        combinedTrust.setCertificateEntry("h2", ks2.getCertificate("testcert"));

        SSLContext srvCtx1 = createSslContextFromKeystore(ks1, null);
        SSLContext srvCtx2 = createSslContextFromKeystore(ks2, null);
        SSLContext clientCtx = createSslContextFromKeystore(null, combinedTrust);

        byte[] payload = "RECOVERED-AFTER-302-AND-416-WITH-CHUNKED-TRANSFER-OK".getBytes(StandardCharsets.UTF_8);
        String expectedSha = sha256Hex(payload);

        File partDir = new File(tempBaseDir, "http416_real");
        partDir.mkdirs();
        File partFile = new File(partDir, "model.litertlm.part");
        try (FileOutputStream fos = new FileOutputStream(partFile)) {
            fos.write("STALE-PART-DATA".getBytes(StandardCharsets.UTF_8));
        }

        SSLServerSocket srv1 = (SSLServerSocket) srvCtx1.getServerSocketFactory().createServerSocket();
        srv1.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0));
        int port1 = srv1.getLocalPort();

        SSLServerSocket srv2 = (SSLServerSocket) srvCtx2.getServerSocketFactory().createServerSocket();
        srv2.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0));
        int port2 = srv2.getLocalPort();

        AtomicBoolean sawRangeOn416 = new AtomicBoolean(false);
        AtomicBoolean sawZeroRangeOnRetry = new AtomicBoolean(false);

        AtomicReference<Throwable> t1Err = new AtomicReference<>();
        Thread t1 = new Thread(() -> {
            try (SSLSocket s = (SSLSocket) srv1.accept()) {
                BufferedReader r = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.ISO_8859_1));
                String line;
                while ((line = r.readLine()) != null && !line.isEmpty()) {}
                String resp = "HTTP/1.1 302 Found\r\n"
                        + "Location: https://cdn-edge.example.com:" + port2 + "/cdn/model.litertlm?X-Amz-Signature=ok\r\n"
                        + "Content-Length: 0\r\n"
                        + "Connection: close\r\n\r\n";
                s.getOutputStream().write(resp.getBytes(StandardCharsets.ISO_8859_1));
                s.getOutputStream().flush();
            } catch (Throwable t) {
                t1Err.set(t);
            }
        });
        t1.setDaemon(true);
        t1.start();

        AtomicReference<Throwable> t2Err = new AtomicReference<>();
        Thread t2 = new Thread(() -> {
            try {
                // First request hits CDN with stale Range -> returns 416
                try (SSLSocket s = (SSLSocket) srv2.accept()) {
                    BufferedReader r = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.ISO_8859_1));
                    String line;
                    while ((line = r.readLine()) != null && !line.isEmpty()) {
                        if (line.toLowerCase(Locale.ROOT).startsWith("range:")) {
                            sawRangeOn416.set(true);
                        }
                    }
                    String resp416 = "HTTP/1.1 416 Range Not Satisfiable\r\n"
                            + "Content-Range: bytes */" + payload.length + "\r\n"
                            + "Content-Length: 0\r\n"
                            + "Connection: close\r\n\r\n";
                    s.getOutputStream().write(resp416.getBytes(StandardCharsets.ISO_8859_1));
                    s.getOutputStream().flush();
                }
                // Second request is full GET retry (no Range) -> streams chunked 200 OK
                try (SSLSocket s = (SSLSocket) srv2.accept()) {
                    BufferedReader r = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.ISO_8859_1));
                    boolean hasRange = false;
                    String line;
                    while ((line = r.readLine()) != null && !line.isEmpty()) {
                        if (line.toLowerCase(Locale.ROOT).startsWith("range:")) {
                            hasRange = true;
                        }
                    }
                    sawZeroRangeOnRetry.set(!hasRange);
                    OutputStream os = s.getOutputStream();
                    String hdr = "HTTP/1.1 200 OK\r\n"
                            + "Transfer-Encoding: chunked\r\n"
                            + "Connection: close\r\n\r\n";
                    os.write(hdr.getBytes(StandardCharsets.ISO_8859_1));
                    int split = 18;
                    byte[] c1 = Arrays.copyOfRange(payload, 0, split);
                    byte[] c2 = Arrays.copyOfRange(payload, split, payload.length);
                    os.write((Integer.toHexString(c1.length) + "\r\n").getBytes(StandardCharsets.ISO_8859_1));
                    os.write(c1);
                    os.write("\r\n".getBytes(StandardCharsets.ISO_8859_1));
                    os.write((Integer.toHexString(c2.length) + "\r\n").getBytes(StandardCharsets.ISO_8859_1));
                    os.write(c2);
                    os.write("\r\n0\r\n\r\n".getBytes(StandardCharsets.ISO_8859_1));
                    os.flush();
                }
            } catch (Throwable t) {
                t2Err.set(t);
            }
        });
        t2.setDaemon(true);
        t2.start();

        AtomicInteger hop1Lookups = new AtomicInteger(0);
        AtomicInteger hop2Lookups = new AtomicInteger(0);
        AiProviderSecurity.DnsResolver resolver = host -> {
            if ("hf-origin.example.com".equals(host)) {
                hop1Lookups.incrementAndGet();
                return new InetAddress[]{InetAddress.getByName("127.0.0.1")};
            }
            hop2Lookups.incrementAndGet();
            return new InetAddress[]{InetAddress.getByName("127.0.0.1")};
        };

        OfflineModelManager mgr = new OfflineModelManager(
                partDir,
                "https://hf-origin.example.com:" + port1 + "/resolve/main/model.litertlm",
                payload.length,
                expectedSha,
                64L,
                true,
                new OfflineModelManager.DefaultDownloadConnectionFactory(
                        clientCtx.getSocketFactory(),
                        HttpsURLConnection.getDefaultHostnameVerifier(),
                        true
                ),
                dir -> 1024L * 1024L * 1024L,
                Executors.newSingleThreadExecutor(),
                resolver,
                true
        );

        try {
            CountDownLatch readyLatch = new CountDownLatch(1);
            AtomicReference<JSONObject> err = new AtomicReference<>();
            mgr.setStatusListener(s -> {
                try {
                    JSONObject o = new JSONObject(s);
                    if ("ready".equals(o.optString("state"))) {
                        readyLatch.countDown();
                    } else if ("error".equals(o.optString("state"))) {
                        err.set(o);
                        readyLatch.countDown();
                    }
                } catch (Exception ignored) {}
            });
            mgr.startDownload(null);
            assertTrue(readyLatch.await(5, TimeUnit.SECONDS));
            if (t1Err.get() != null) {
                throw new AssertionError("Server t1 error", t1Err.get());
            }
            if (t2Err.get() != null) {
                throw new AssertionError("Server t2 error", t2Err.get());
            }
            assertNull("Unexpected error: " + err.get(), err.get());
            assertTrue(mgr.isReady());
            assertTrue(sawRangeOn416.get());
            assertTrue(sawZeroRangeOnRetry.get());
            // hop2 was resolved twice: once for the initial 416 attempt, and once when re-entering validation on retry
            assertEquals(1, hop1Lookups.get());
            assertEquals(2, hop2Lookups.get());
        } finally {
            mgr.shutdown();
            srv1.close();
            srv2.close();
        }
    }

    @Test
    public void phase4c_strictProductionPolicyBlocksMixedDnsRebinding416BypassAndRangeMismatch() throws Exception {
        byte[] payload = "STRICT-POLICY-PAYLOAD-BYTES-123456".getBytes(StandardCharsets.UTF_8);
        String expectedSha = sha256Hex(payload);

        // 1) Mixed public + private DNS records MUST be rejected before any socket connect
        List<InetAddress[]> mixedRecords = Arrays.asList(
                new InetAddress[]{InetAddress.getByAddress(new byte[]{(byte) 93, (byte) 184, (byte) 216, 34}), InetAddress.getByName("127.0.0.1")},
                new InetAddress[]{InetAddress.getByAddress(new byte[]{(byte) 93, (byte) 184, (byte) 216, 34}), InetAddress.getByName("fe80::1")},
                new InetAddress[]{InetAddress.getByAddress(new byte[]{(byte) 93, (byte) 184, (byte) 216, 34}), InetAddress.getByName("10.0.0.5")},
                new InetAddress[]{InetAddress.getByAddress(new byte[]{(byte) 93, (byte) 184, (byte) 216, 34}), InetAddress.getByName("fc00::1")}
        );
        for (int i = 0; i < mixedRecords.size(); i++) {
            final InetAddress[] addrs = mixedRecords.get(i);
            CountDownLatch failLatch = new CountDownLatch(1);
            AtomicReference<JSONObject> err = new AtomicReference<>();
            OfflineModelManager mixedMgr = new OfflineModelManager(
                    new File(tempBaseDir, "mixed_" + i),
                    "https://public-cdn.example.com/model.litertlm",
                    payload.length,
                    expectedSha,
                    64L,
                    true,
                    new OfflineModelManager.PinnedDownloadConnectionFactory() {
                        @Override
                        public OfflineModelManager.DownloadConnection openPinned(String u, InetAddress p, long r) {
                            fail("openPinned must never be called when any DNS record is private/loopback");
                            return null;
                        }
                        @Override
                        public OfflineModelManager.DownloadConnection open(String u, long r) {
                            fail("open must never be called when any DNS record is private/loopback");
                            return null;
                        }
                    },
                    dir -> 1024L * 1024L * 1024L,
                    Executors.newSingleThreadExecutor(),
                    host -> addrs,
                    false
            );
            mixedMgr.setStatusListener(s -> {
                try {
                    JSONObject o = new JSONObject(s);
                    if ("error".equals(o.optString("state"))) {
                        err.set(o);
                        failLatch.countDown();
                    }
                } catch (Exception ignored) {}
            });
            mixedMgr.startDownload(null);
            assertTrue(failLatch.await(5, TimeUnit.SECONDS));
            assertEquals("PRIVATE_HOST_BLOCKED", err.get().getString("code"));
            mixedMgr.shutdown();
        }

        // 2) Simulated TTL=0 DNS flip across redirect chain: each hop resolves ONCE and pins exact public IP
        InetAddress hop1PublicIp = InetAddress.getByAddress("huggingface.co", new byte[]{(byte) 151, (byte) 101, 1, 69});
        InetAddress hop2PublicIp = InetAddress.getByAddress("cdn-lfs.hf.co", new byte[]{104, 16, (byte) 132, (byte) 229});
        InetAddress rebindLoopback = InetAddress.getByName("127.0.0.1");

        AtomicInteger hop1Calls = new AtomicInteger(0);
        AtomicInteger hop2Calls = new AtomicInteger(0);
        List<InetAddress> openedPinnedIps = Collections.synchronizedList(new ArrayList<>());

        OfflineModelManager.PinnedDownloadConnectionFactory pinnedRecorder = new OfflineModelManager.PinnedDownloadConnectionFactory() {
            @Override
            public OfflineModelManager.DownloadConnection openPinned(String u, InetAddress pinnedIp, long r) {
                openedPinnedIps.add(pinnedIp);
                assertFalse("Loopback IP must NEVER reach openPinned", pinnedIp.isLoopbackAddress());
                if (u.contains("huggingface.co")) {
                    return mockResponse(302, "https://cdn-lfs.hf.co/object.litertlm?Signature=abc", null);
                }
                return mockResponse(200, null, payload);
            }
            @Override
            public OfflineModelManager.DownloadConnection open(String u, long r) {
                fail("Unpinned open() must not be used when PinnedDownloadConnectionFactory is provided");
                return null;
            }
        };

        OfflineModelManager redirectMgr = new OfflineModelManager(
                new File(tempBaseDir, "ttl0_redirect"),
                OfflineModelManager.MODEL_URL,
                payload.length,
                expectedSha,
                64L,
                true,
                pinnedRecorder,
                dir -> 1024L * 1024L * 1024L,
                Executors.newSingleThreadExecutor(),
                host -> {
                    if ("huggingface.co".equals(host)) {
                        return new InetAddress[]{hop1Calls.incrementAndGet() == 1 ? hop1PublicIp : rebindLoopback};
                    }
                    return new InetAddress[]{hop2Calls.incrementAndGet() == 1 ? hop2PublicIp : rebindLoopback};
                },
                false
        );
        CountDownLatch redirLatch = new CountDownLatch(1);
        redirectMgr.setStatusListener(s -> {
            try {
                if ("ready".equals(new JSONObject(s).optString("state"))) redirLatch.countDown();
            } catch (Exception ignored) {}
        });
        redirectMgr.startDownload(null);
        assertTrue(redirLatch.await(5, TimeUnit.SECONDS));
        assertTrue(redirectMgr.isReady());
        assertEquals(1, hop1Calls.get());
        assertEquals(1, hop2Calls.get());
        assertEquals(Arrays.asList(hop1PublicIp, hop2PublicIp), openedPinnedIps);
        redirectMgr.shutdown();

        // 3) HTTP 416 recovery MUST re-validate DNS and block if CDN rebinds to loopback after 416
        File dir416 = new File(tempBaseDir, "rebind_on_416");
        dir416.mkdirs();
        try (FileOutputStream fos = new FileOutputStream(new File(dir416, "model.litertlm.part"))) {
            fos.write(Arrays.copyOfRange(payload, 0, 8));
        }
        AtomicInteger calls416 = new AtomicInteger(0);
        AtomicInteger openPinnedAfter416 = new AtomicInteger(0);
        OfflineModelManager rebind416Mgr = new OfflineModelManager(
                dir416,
                "https://cdn-lfs.hf.co/model.litertlm",
                payload.length,
                expectedSha,
                64L,
                true,
                new OfflineModelManager.PinnedDownloadConnectionFactory() {
                    @Override
                    public OfflineModelManager.DownloadConnection openPinned(String u, InetAddress p, long r) {
                        openPinnedAfter416.incrementAndGet();
                        return mockResponse(416, null, null);
                    }
                    @Override
                    public OfflineModelManager.DownloadConnection open(String u, long r) { return null; }
                },
                dir -> 1024L * 1024L * 1024L,
                Executors.newSingleThreadExecutor(),
                host -> new InetAddress[]{calls416.incrementAndGet() == 1 ? hop2PublicIp : rebindLoopback},
                false
        );
        CountDownLatch latch416 = new CountDownLatch(1);
        AtomicReference<JSONObject> err416 = new AtomicReference<>();
        rebind416Mgr.setStatusListener(s -> {
            try {
                JSONObject o = new JSONObject(s);
                if ("error".equals(o.optString("state"))) {
                    err416.set(o);
                    latch416.countDown();
                }
            } catch (Exception ignored) {}
        });
        rebind416Mgr.startDownload(null);
        assertTrue(latch416.await(5, TimeUnit.SECONDS));
        assertEquals("PRIVATE_HOST_BLOCKED", err416.get().getString("code"));
        assertEquals(2, calls416.get());
        assertEquals(1, openPinnedAfter416.get()); // Second call never opened a socket!
        rebind416Mgr.shutdown();

        // 4) Strict DefaultDownloadConnectionFactory directly rejects private/loopback pinned IPs even if invoked directly
        OfflineModelManager.DefaultDownloadConnectionFactory strictFactory =
                new OfflineModelManager.DefaultDownloadConnectionFactory();
        try {
            strictFactory.openPinned("https://cdn.example.com/model.litertlm", InetAddress.getByName("127.0.0.1"), 0L);
            fail("Strict DefaultDownloadConnectionFactory must block 127.0.0.1");
        } catch (SecurityException se) {
            assertEquals("PRIVATE_HOST_BLOCKED", se.getMessage());
        }

        // 5) Content-Range validation rejects spoofed/mismatched/overflow 206 ranges strictly
        assertTrue(OfflineModelManager.isValidContentRange("bytes 16-33/34", 16L, 34L));
        assertFalse(OfflineModelManager.isValidContentRange("bytes 16-33/*", 16L, 34L));
        assertFalse(OfflineModelManager.isValidContentRange("bytes 16-25/34", 16L, 34L));
        assertFalse(OfflineModelManager.isValidContentRange("bytes 0-33/34", 16L, 34L));
        assertFalse(OfflineModelManager.isValidContentRange("bytes 16-33/999", 16L, 34L));
        assertFalse(OfflineModelManager.isValidContentRange("bytes */34", 16L, 34L));
        assertFalse(OfflineModelManager.isValidContentRange("bytes 0-9223372036854775807/9223372036854775807", 0L, Long.MAX_VALUE));
        assertFalse(OfflineModelManager.isValidContentRange("bytes 16-9223372036854775808/34", 16L, 34L));
    }

    @Test
    public void phase4c_strictHttp206ValidationRejectsMissingDuplicateMalformedContradictoryAndTruncated() throws Exception {
        withJdkTlsProvider(() -> runStrictHttp206AndFramingTests());
    }

    private void runStrictHttp206AndFramingTests() throws Exception {
        byte[] payload = "0123456789ABCDEF_REMAINING_MODEL_BYTES_FOR_206_TESTS".getBytes(StandardCharsets.UTF_8);
        String expectedSha = sha256Hex(payload);
        long resumeOffset = 16L;
        byte[] validTail = Arrays.copyOfRange(payload, (int) resumeOffset, payload.length);

        KeyStore ks = createTestPkcs12Keystore(new File(tempBaseDir, "http206.p12"), "cdn206-test.example.com");
        SSLContext srvCtx = createSslContextFromKeystore(ks, null);
        SSLContext cliCtx = createSslContextFromKeystore(null, ks);

        // Helper to spin up single-shot real TLS response cases and assert failure
        List<String[]> bad206Responses = Arrays.asList(
                new String[]{
                        "missing_content_range",
                        "RANGE_MISMATCH",
                        "HTTP/1.1 206 Partial Content\r\nContent-Length: " + validTail.length + "\r\nConnection: close\r\n\r\n"
                },
                new String[]{
                        "duplicate_content_range",
                        "RANGE_MISMATCH",
                        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-" + (payload.length - 1) + "/" + payload.length
                                + "\r\nContent-Range: bytes " + resumeOffset + "-" + (payload.length - 1) + "/" + payload.length
                                + "\r\nContent-Length: " + validTail.length + "\r\nConnection: close\r\n\r\n"
                },
                new String[]{
                        "malformed_wildcard_total",
                        "RANGE_MISMATCH",
                        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes " + resumeOffset + "-" + (payload.length - 1) + "/*"
                                + "\r\nContent-Length: " + validTail.length + "\r\nConnection: close\r\n\r\n"
                },
                new String[]{
                        "malformed_plus_sign",
                        "RANGE_MISMATCH",
                        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes +" + resumeOffset + "-" + (payload.length - 1) + "/" + payload.length
                                + "\r\nContent-Length: " + validTail.length + "\r\nConnection: close\r\n\r\n"
                },
                new String[]{
                        "wrong_total",
                        "RANGE_MISMATCH",
                        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes " + resumeOffset + "-" + (payload.length - 1) + "/" + (payload.length + 10)
                                + "\r\nContent-Length: " + validTail.length + "\r\nConnection: close\r\n\r\n"
                },
                new String[]{
                        "wrong_start_boundary",
                        "RANGE_MISMATCH",
                        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 15-" + (payload.length - 1) + "/" + payload.length
                                + "\r\nContent-Length: " + validTail.length + "\r\nConnection: close\r\n\r\n"
                },
                new String[]{
                        "wrong_end_subrange",
                        "RANGE_MISMATCH",
                        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes " + resumeOffset + "-" + (payload.length - 2) + "/" + payload.length
                                + "\r\nContent-Length: " + (validTail.length - 1) + "\r\nConnection: close\r\n\r\n"
                },
                new String[]{
                        "out_of_bounds_end",
                        "RANGE_MISMATCH",
                        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes " + resumeOffset + "-" + payload.length + "/" + payload.length
                                + "\r\nContent-Length: " + validTail.length + "\r\nConnection: close\r\n\r\n"
                },
                new String[]{
                        "overflow_total",
                        "RANGE_MISMATCH",
                        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes " + resumeOffset + "-" + (payload.length - 1) + "/9223372036854775808"
                                + "\r\nContent-Length: " + validTail.length + "\r\nConnection: close\r\n\r\n"
                },
                new String[]{
                        "contradictory_content_length",
                        "SIZE_MISMATCH",
                        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes " + resumeOffset + "-" + (payload.length - 1) + "/" + payload.length
                                + "\r\nContent-Length: " + (validTail.length - 4) + "\r\nConnection: close\r\n\r\n"
                },
                new String[]{
                        "ambiguous_duplicate_content_length",
                        "DOWNLOAD_FAILED",
                        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes " + resumeOffset + "-" + (payload.length - 1) + "/" + payload.length
                                + "\r\nContent-Length: " + validTail.length + "\r\nContent-Length: " + (validTail.length + 1) + "\r\nConnection: close\r\n\r\n"
                },
                new String[]{
                        "ambiguous_te_and_cl",
                        "DOWNLOAD_FAILED",
                        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes " + resumeOffset + "-" + (payload.length - 1) + "/" + payload.length
                                + "\r\nContent-Length: " + validTail.length + "\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
                },
                new String[]{
                        "ambiguous_header_whitespace_before_colon",
                        "DOWNLOAD_FAILED",
                        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes " + resumeOffset + "-" + (payload.length - 1) + "/" + payload.length
                                + "\r\nContent-Length : " + validTail.length + "\r\nConnection: close\r\n\r\n"
                },
                new String[]{
                        "unexpected_200_with_content_range",
                        "RANGE_MISMATCH",
                        "HTTP/1.1 200 OK\r\nContent-Range: bytes 0-" + (payload.length - 1) + "/" + payload.length
                                + "\r\nContent-Length: " + payload.length + "\r\nConnection: close\r\n\r\n"
                }
        );

        for (String[] testCase : bad206Responses) {
            String label = testCase[0];
            String expectedCode = testCase[1];
            String rawHeaders = testCase[2];

            File caseDir = new File(tempBaseDir, "case_" + label);
            caseDir.mkdirs();
            File part = new File(caseDir, "model.litertlm.part");
            try (FileOutputStream fos = new FileOutputStream(part)) {
                fos.write(Arrays.copyOfRange(payload, 0, (int) resumeOffset));
            }

            try (SSLServerSocket srv = (SSLServerSocket) srvCtx.getServerSocketFactory().createServerSocket()) {
                srv.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0));
                int port = srv.getLocalPort();
                Thread t = new Thread(() -> {
                    try (SSLSocket s = (SSLSocket) srv.accept()) {
                        BufferedReader r = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.ISO_8859_1));
                        String l;
                        while ((l = r.readLine()) != null && !l.isEmpty()) {}
                        OutputStream os = s.getOutputStream();
                        os.write(rawHeaders.getBytes(StandardCharsets.ISO_8859_1));
                        os.write(validTail);
                        os.flush();
                    } catch (Exception ignored) {}
                });
                t.setDaemon(true);
                t.start();

                OfflineModelManager mgr = new OfflineModelManager(
                        caseDir,
                        "https://cdn206-test.example.com:" + port + "/model.litertlm",
                        payload.length,
                        expectedSha,
                        64L,
                        true,
                        new OfflineModelManager.DefaultDownloadConnectionFactory(
                                cliCtx.getSocketFactory(),
                                HttpsURLConnection.getDefaultHostnameVerifier(),
                                true
                        ),
                        dir -> 1024L * 1024L * 1024L,
                        Executors.newSingleThreadExecutor(),
                        host -> new InetAddress[]{InetAddress.getByName("127.0.0.1")},
                        true
                );
                CountDownLatch errLatch = new CountDownLatch(1);
                AtomicReference<JSONObject> err = new AtomicReference<>();
                mgr.setStatusListener(s -> {
                    try {
                        JSONObject o = new JSONObject(s);
                        if ("error".equals(o.optString("state")) || "ready".equals(o.optString("state"))) {
                            err.set(o);
                            errLatch.countDown();
                        }
                    } catch (Exception ignored) {}
                });
                mgr.startDownload(null);
                assertTrue("Timed out on " + label, errLatch.await(5, TimeUnit.SECONDS));
                assertNotNull("Expected error object on " + label, err.get());
                assertEquals("Wrong state for " + label + ": " + err.get(), "error", err.get().getString("state"));
                assertEquals("Wrong error code for " + label, expectedCode, err.get().getString("code"));
                assertFalse("Corrupt/rejected 206 must not become ready: " + label, mgr.isReady());
                assertFalse("Model file must never be promoted on rejected response: " + label, mgr.getModelFile().exists());
                if (!"DOWNLOAD_FAILED".equals(expectedCode)) {
                    assertFalse(".part must be cleaned on invalid 206 metadata: " + label, part.exists());
                }
                mgr.shutdown();
            }
        }

        // Truncated 206 body over real TLS socket (valid headers, stream cuts off early) MUST fail & never promote
        File truncDir = new File(tempBaseDir, "case_truncated_206_body");
        truncDir.mkdirs();
        try (FileOutputStream fos = new FileOutputStream(new File(truncDir, "model.litertlm.part"))) {
            fos.write(Arrays.copyOfRange(payload, 0, (int) resumeOffset));
        }
        try (SSLServerSocket srv = (SSLServerSocket) srvCtx.getServerSocketFactory().createServerSocket()) {
            srv.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0));
            int port = srv.getLocalPort();
            Thread t = new Thread(() -> {
                try (SSLSocket s = (SSLSocket) srv.accept()) {
                    BufferedReader r = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.ISO_8859_1));
                    String l;
                    while ((l = r.readLine()) != null && !l.isEmpty()) {}
                    OutputStream os = s.getOutputStream();
                    String hdr = "HTTP/1.1 206 Partial Content\r\n"
                            + "Content-Range: bytes " + resumeOffset + "-" + (payload.length - 1) + "/" + payload.length + "\r\n"
                            + "Content-Length: " + validTail.length + "\r\n"
                            + "Connection: close\r\n\r\n";
                    os.write(hdr.getBytes(StandardCharsets.ISO_8859_1));
                    // Send only 6 bytes and close TLS socket prematurely
                    os.write(Arrays.copyOfRange(validTail, 0, 6));
                    os.flush();
                } catch (Exception ignored) {}
            });
            t.setDaemon(true);
            t.start();

            OfflineModelManager mgr = new OfflineModelManager(
                    truncDir,
                    "https://cdn206-test.example.com:" + port + "/model.litertlm",
                    payload.length,
                    expectedSha,
                    64L,
                    true,
                    new OfflineModelManager.DefaultDownloadConnectionFactory(
                            cliCtx.getSocketFactory(),
                            HttpsURLConnection.getDefaultHostnameVerifier(),
                            true
                    ),
                    dir -> 1024L * 1024L * 1024L,
                    Executors.newSingleThreadExecutor(),
                    host -> new InetAddress[]{InetAddress.getByName("127.0.0.1")},
                    true
            );
            CountDownLatch errLatch = new CountDownLatch(1);
            AtomicReference<JSONObject> err = new AtomicReference<>();
            mgr.setStatusListener(s -> {
                try {
                    JSONObject o = new JSONObject(s);
                    if ("error".equals(o.optString("state")) || "ready".equals(o.optString("state"))) {
                        err.set(o);
                        errLatch.countDown();
                    }
                } catch (Exception ignored) {}
            });
            mgr.startDownload(null);
            assertTrue(errLatch.await(5, TimeUnit.SECONDS));
            assertEquals("error", err.get().getString("state"));
            assertEquals("DOWNLOAD_FAILED", err.get().getString("code"));
            assertFalse(mgr.isReady());
            assertFalse(mgr.getModelFile().exists());
            mgr.shutdown();
        }
    }

    @Test
    public void phase4c_comprehensivePublicIpValidationTableTest() throws Exception {
        // Legitimate globally routable IPv4 CDN/DNS addresses MUST be allowed
        String[] allowedIpv4 = new String[]{
                "1.1.1.1",
                "8.8.8.8",
                "93.184.216.34",
                "104.16.132.229",
                "151.101.1.69",
                "52.84.12.1",
                "172.64.0.1",
                "192.0.1.1",
                "192.88.98.1",
                "198.20.0.1"
        };
        for (String ip : allowedIpv4) {
            InetAddress addr = InetAddress.getByName(ip);
            assertFalse("Expected globally routable IPv4 to be allowed: " + ip, AiProviderSecurity.isBlockedAddress(addr));
            assertTrue("Expected literal global IPv4 URL to be allowed: " + ip,
                    AiProviderSecurity.validateDownloadUrl("https://" + ip + "/model.litertlm", false).ok);
        }

        // Legitimate globally routable IPv6 CDN addresses MUST be allowed
        String[] allowedIpv6 = new String[]{
                "2001:4860:4860::8888",
                "2606:4700:4700::1111",
                "2600:1f18:2000::1",
                "2a04:4e42::644"
        };
        for (String ip : allowedIpv6) {
            InetAddress addr = InetAddress.getByName(ip);
            assertFalse("Expected globally routable IPv6 to be allowed: " + ip, AiProviderSecurity.isBlockedAddress(addr));
            assertTrue("Expected literal global IPv6 URL to be allowed: " + ip,
                    AiProviderSecurity.validateDownloadUrl("https://[" + ip + "]/model.litertlm", false).ok);
        }

        // Non-globally-routable IPv4 special-purpose/private/reserved/documentation/benchmarking ranges MUST be rejected
        String[] blockedIpv4 = new String[]{
                "0.0.0.0", "0.10.20.30",
                "10.0.0.1", "10.255.255.254",
                "100.64.0.1", "100.127.255.254",
                "127.0.0.1", "127.0.0.2",
                "169.254.0.1", "169.254.169.254",
                "172.16.0.1", "172.31.255.254",
                "192.0.0.1", "192.0.0.254",
                "192.0.2.1", "192.0.2.254",
                "192.88.99.1",
                "192.168.0.1", "192.168.255.254",
                "198.18.0.1", "198.19.255.254",
                "198.51.100.1",
                "203.0.113.10",
                "224.0.0.1", "239.255.255.250",
                "240.0.0.1", "255.255.255.255"
        };
        for (String ip : blockedIpv4) {
            InetAddress addr = InetAddress.getByName(ip);
            assertTrue("Expected special/non-global IPv4 to be blocked: " + ip, AiProviderSecurity.isBlockedAddress(addr));
            assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateDownloadUrl("https://" + ip + "/m.litertlm", false).code);
        }

        // Non-globally-routable IPv6 ranges MUST be rejected
        String[] blockedIpv6 = new String[]{
                "::",
                "::1",
                "64:ff9b::9765:145",
                "64:ff9b:1::1",
                "100::1",
                "2001::1",
                "2001:2::1",
                "2001:3::1",
                "2001:4:112::1",
                "2001:10::1",
                "2001:20::1",
                "2001:30::1",
                "2001:db8::1",
                "2002:7f00:1::1",
                "2002:0101:0101::1",
                "3fff::1",
                "3fff:0fff:ffff::1",
                "5f00::1",
                "fc00::1",
                "fd12:3456:789a::1",
                "fe80::1",
                "fec0::1",
                "ff02::1",
                "8000::1"
        };
        for (String ip : blockedIpv6) {
            InetAddress addr = InetAddress.getByName(ip);
            assertTrue("Expected non-global IPv6 to be blocked: " + ip, AiProviderSecurity.isBlockedAddress(addr));
            assertEquals("PRIVATE_HOST_BLOCKED", AiProviderSecurity.validateDownloadUrl("https://[" + ip + "]/m.litertlm", false).code);
        }

        // Explicit 16-byte raw IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96) checks:
        // Note: JDK InetAddress.getByAddress unwraps 16-byte ::ffff:a.b.c.d into Inet4Address(a.b.c.d),
        // while keeping ::/96 as Inet6Address. Both private/special mapped targets and all ::/96 are blocked,
        // and ALL IPv4-mapped literals (even global IPs like [::ffff:1.1.1.1]) are blocked at literal validation.
        InetAddress rawMappedPrivate = InetAddress.getByAddress("mapped-priv.test", new byte[]{
                0, 0, 0, 0, 0, 0, 0, 0, 0, 0, (byte) 0xff, (byte) 0xff, 127, 0, 0, 1
        });
        InetAddress rawMappedBenchmark = InetAddress.getByAddress("mapped-bench.test", new byte[]{
                0, 0, 0, 0, 0, 0, 0, 0, 0, 0, (byte) 0xff, (byte) 0xff, (byte) 198, 18, 0, 1
        });
        InetAddress rawMappedPublic = InetAddress.getByAddress("mapped-pub.test", new byte[]{
                0, 0, 0, 0, 0, 0, 0, 0, 0, 0, (byte) 0xff, (byte) 0xff, 1, 1, 1, 1
        });
        InetAddress rawCompatibleLoopback = InetAddress.getByAddress("compat.test", new byte[]{
                0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 127, 0, 0, 1
        });
        InetAddress rawCompatiblePublic = InetAddress.getByAddress("compat-pub.test", new byte[]{
                0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 8, 8, 8
        });
        assertTrue(AiProviderSecurity.isBlockedAddress(rawMappedPrivate));
        assertTrue(AiProviderSecurity.isBlockedAddress(rawMappedBenchmark));
        assertTrue("JDK unwraps ::ffff:1.1.1.1 into Inet4Address(1.1.1.1)",
                rawMappedPublic instanceof java.net.Inet4Address);
        assertFalse(AiProviderSecurity.isBlockedAddress(rawMappedPublic));
        assertTrue(AiProviderSecurity.isBlockedAddress(rawCompatibleLoopback));
        assertTrue(AiProviderSecurity.isBlockedAddress(rawCompatiblePublic));

        // Obfuscated literal hostnames (IPv4-mapped, zone IDs, octal/integer/hex IPv4) MUST be blocked
        String[] blockedLiterals = new String[]{
                "https://[::ffff:127.0.0.1]/model.litertlm",
                "https://[::ffff:8.8.8.8]/model.litertlm",
                "https://[0:0:0:0:0:ffff:7f00:1]/model.litertlm",
                "https://[fe80::1%25eth0]/model.litertlm",
                "https://0177.0.0.1/model.litertlm",
                "https://2130706433/model.litertlm",
                "https://0x7f000001/model.litertlm",
                "https://localhost./model.litertlm",
                "https://metadata.internal./model.litertlm"
        };
        for (String url : blockedLiterals) {
            AiProviderSecurity.UrlCheckResult res = AiProviderSecurity.validateDownloadUrl(url, false);
            assertFalse("Expected literal URL to be rejected: " + url, res.ok);
        }

        // resolveAndVerifyPublicAddresses accepts pure global IPv4+IPv6 pair and rejects any mixed pair
        InetAddress cdn4 = InetAddress.getByName("151.101.1.69");
        InetAddress cdn6 = InetAddress.getByName("2a04:4e42::644");
        InetAddress[] okAddrs = AiProviderSecurity.resolveAndVerifyPublicAddresses(
                "cdn.example.com",
                h -> new InetAddress[]{cdn4, cdn6}
        );
        assertEquals(2, okAddrs.length);

        for (String badMixedIp : Arrays.asList("198.18.0.1", "192.0.2.1", "2001:db8::1", "2002:0101:0101::1", "64:ff9b::101:101")) {
            try {
                AiProviderSecurity.resolveAndVerifyPublicAddresses(
                        "mixed.example.com",
                        h -> new InetAddress[]{cdn4, InetAddress.getByName(badMixedIp)}
                );
                fail("Mixed DNS answer with " + badMixedIp + " must throw SecurityException");
            } catch (SecurityException se) {
                assertEquals("PRIVATE_HOST_BLOCKED", se.getMessage());
            }
        }
    }
}
