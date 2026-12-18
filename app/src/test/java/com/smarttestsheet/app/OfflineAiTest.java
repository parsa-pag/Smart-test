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

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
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
import java.util.concurrent.atomic.AtomicReference;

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
        return new OfflineModelManager.DownloadConnection() {
            @Override public int getResponseCode() { return status; }
            @Override public String getHeaderField(String name) {
                return "Location".equalsIgnoreCase(name) ? locationHeader : null;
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
            return mockResponse(206, null, tail);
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
}
