package com.smarttestsheet.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.net.Uri;
import android.util.Base64;

import androidx.test.core.app.ApplicationProvider;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.*;

/**
 * Comprehensive 25-scenario audit, regression, and security test suite for Smart Test Sheet.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class SmartTestAuditTest {

    private Context context;

    @Before
    public void setUp() {
        context = ApplicationProvider.getApplicationContext();
        GitHubCommunitySync.resetForTests();
        context.getSharedPreferences("sts_community_sync_cache", Context.MODE_PRIVATE).edit().clear().commit();
        context.getSharedPreferences("sts_sync_device_key", Context.MODE_PRIVATE).edit().clear().commit();
        context.getSharedPreferences("sts_kv_mirror_prefs", Context.MODE_PRIVATE).edit().clear().commit();
    }

    @After
    public void tearDown() {
        GitHubCommunitySync.resetForTests();
    }

    private static JSONObject sampleProfile(String uid, String name, long totalSec, long weekSec, long todaySec) throws Exception {
        JSONObject p = new JSONObject();
        p.put("schemaVersion", 1);
        p.put("userId", uid);
        p.put("displayName", name);
        p.put("goal", "کنکور تجربی");
        p.put("bio", "SECRET_PRIVATE_BIO_SHOULD_BE_STRIPPED");
        p.put("avatar", "🎓");
        p.put("registeredAt", 1700000000000L);
        p.put("updatedAt", System.currentTimeMillis());
        p.put("studyingNow", false);
        p.put("studyingTitle", "");

        JSONObject stats = new JSONObject();
        stats.put("totalStudySec", totalSec);
        stats.put("weekStudySec", weekSec);
        stats.put("todayStudySec", todaySec);
        stats.put("dailyGoalHours", 6);
        stats.put("streak", 5);
        stats.put("level", 4);
        stats.put("xp", 1200);
        stats.put("examCount", 3);
        stats.put("avgExamPct", 78);
        stats.put("bestExamPct", 88);
        p.put("stats", stats);

        JSONObject schedule = new JSONObject();
        JSONArray todayTasks = new JSONArray();
        JSONObject task = new JSONObject();
        task.put("title", "فیزیک فصل ۲");
        task.put("desc", "PRIVATE_NOTE_MUST_NOT_LEAK");
        task.put("spent", 1800);
        todayTasks.put(task);
        schedule.put("todayDate", new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date()));
        schedule.put("todayTasks", todayTasks);
        p.put("schedule", schedule);

        return p;
    }

    private static String b64(String text) {
        return Base64.encodeToString(text.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
    }

    // =========================================================================
    // 1. Unified Repository Config & Security Controls
    // =========================================================================

    @Test
    public void testUnifiedRepoConfigAlwaysPointsToSmartTest() {
        assertEquals("parsa-pag", SyncConfig.owner());
        assertEquals("Smart-test", SyncConfig.repo());
        assertEquals("main", SyncConfig.branch());
        assertEquals("community_users", SyncConfig.usersDir());
        assertTrue(SyncConfig.apiUserFileUrl("u_test123")
                .startsWith("https://api.github.com/repos/parsa-pag/Smart-test/contents/community_users/u_test123.json"));
        assertTrue(SyncConfig.apiLatestReleaseUrl()
                .equals("https://api.github.com/repos/parsa-pag/Smart-test/releases/latest"));
        assertTrue(SyncConfig.rawIndexUrl(123L)
                .startsWith("https://raw.githubusercontent.com/parsa-pag/Smart-test/main/community_users/_index.json"));
        assertTrue(SyncConfig.isAllowedReleaseDownloadUrl(
                "https://github.com/parsa-pag/Smart-test/releases/download/v5.3/SmartTestSheet-v5.3-universal.apk"));
        assertFalse(SyncConfig.isAllowedReleaseDownloadUrl(
                "https://github.com/parsa-pag/Advanced-test-sheet/releases/download/v5.3/app.apk"));
        assertFalse(SyncConfig.isAllowedReleaseDownloadUrl("https://evil.example/app.apk"));
    }

    @Test
    public void testBackendUrlValidationBlocksHttpAndSsrf() {
        assertEquals("https://sync.example.workers.dev",
                SyncConfig.normalizeHttpsBackendUrl("https://sync.example.workers.dev/"));
        assertEquals("", SyncConfig.normalizeHttpsBackendUrl("http://sync.example.workers.dev"));
        assertEquals("", SyncConfig.normalizeHttpsBackendUrl("https://localhost/api"));
        assertEquals("", SyncConfig.normalizeHttpsBackendUrl("https://127.0.0.1/api"));
        assertEquals("", SyncConfig.normalizeHttpsBackendUrl("https://169.254.169.254/latest/meta-data"));
        assertEquals("", SyncConfig.normalizeHttpsBackendUrl("https://10.0.0.1/sync"));
        assertEquals("", SyncConfig.normalizeHttpsBackendUrl("https://192.168.1.5/sync"));
        assertEquals("", SyncConfig.normalizeHttpsBackendUrl("SYNC_BACKEND_URL_DEFAULT_VALUE"));
    }

    @Test
    public void testDefaultSyncBackendUrlInjectedIntoReleaseWithoutPat() {
        assertEquals("https://smart-test-sync-proxy.parsagharib0.workers.dev", SyncConfig.backendBaseUrl());
        assertEquals("", SyncConfig.resolveDevOnlyGitHubToken(false));
        assertEquals("backend", SyncConfig.syncMode(false));
    }

    @Test
    public void testReleaseBuildRefusesEmbeddedGitHubPat() throws Exception {
        // Release build (isDebug = false), no backend URL, even if a dev token exists
        GitHubCommunitySync.setConfigOverridesForTests("", "ghp_SHOULD_NEVER_BE_USED_IN_RELEASE", false);
        AtomicInteger networkCalls = new AtomicInteger(0);
        GitHubCommunitySync.setTransportForTests((method, url, headers, body) -> {
            networkCalls.incrementAndGet();
            return new GitHubCommunitySync.HttpResp(200, "{}", null);
        });

        String resStr = GitHubCommunitySync.publishUserProfileBlocking(
                context, "u_rel_user", sampleProfile("u_rel_user", "سارا", 3600, 3600, 1200).toString());
        JSONObject res = new JSONObject(resStr);

        assertFalse(res.getBoolean("ok"));
        assertEquals("BACKEND_REQUIRED", res.getString("code"));
        assertTrue(res.getBoolean("queued"));
        assertEquals(0, networkCalls.get());
        assertTrue(GitHubCommunitySync.hasPendingSync(context));
    }

    // =========================================================================
    // 2. Scenarios 1-5: Register, Update, No Duplicates, 409 Retry, Privacy
    // =========================================================================

    @Test
    public void testScenario1And2And3_NewUserRegisterAndUpdateWithShaViaBackend() throws Exception {
        GitHubCommunitySync.setConfigOverridesForTests("https://sync.smarttest.workers.dev", "", false);
        AtomicReference<String> lastUrl = new AtomicReference<>();
        AtomicReference<String> lastBody = new AtomicReference<>();
        AtomicReference<String> lastUserKey = new AtomicReference<>();

        GitHubCommunitySync.setTransportForTests((method, url, headers, body) -> {
            lastUrl.set(url);
            lastBody.set(body);
            lastUserKey.set(headers.get("X-User-Key"));
            return new GitHubCommunitySync.HttpResp(200,
                    "{\"ok\":true,\"userId\":\"u_parsa_01\",\"sha\":\"abc123sha\",\"syncedAt\":1700001000000}", null);
        });

        JSONObject profile = sampleProfile("u_parsa_01", "پارسا", 7200, 3600, 1800);
        JSONObject res = new JSONObject(GitHubCommunitySync.publishUserProfileBlocking(context, "u_parsa_01", profile.toString()));

        assertTrue(res.getBoolean("ok"));
        assertEquals("abc123sha", res.getString("sha"));
        assertEquals("https://sync.smarttest.workers.dev/v1/users/u_parsa_01", lastUrl.get());
        assertNotNull(lastUserKey.get());
        assertTrue(lastUserKey.get().length() >= 32);
        // Privacy check: bio and private task desc MUST be stripped before upload
        assertFalse(lastBody.get().contains("SECRET_PRIVATE_BIO_SHOULD_BE_STRIPPED"));
        assertFalse(lastBody.get().contains("PRIVATE_NOTE_MUST_NOT_LEAK"));
        assertFalse(GitHubCommunitySync.hasPendingSync(context));
    }

    @Test
    public void testScenario4And5_Concurrent409ConflictRetriesAndSucceeds() throws Exception {
        GitHubCommunitySync.setConfigOverridesForTests("", "ghp_debug_test_token", true);
        AtomicInteger putCount = new AtomicInteger(0);
        AtomicInteger getCount = new AtomicInteger(0);

        GitHubCommunitySync.setTransportForTests((method, url, headers, body) -> {
            assertTrue(url.contains("/repos/parsa-pag/Smart-test/contents/community_users/u_conflict_1.json"));
            if ("GET".equals(method)) {
                int g = getCount.incrementAndGet();
                String sha = g == 1 ? "stale_sha_1" : "fresh_sha_2";
                String content = b64("{\"userId\":\"u_conflict_1\",\"displayName\":\"علی\"}");
                return new GitHubCommunitySync.HttpResp(200,
                        "{\"sha\":\"" + sha + "\",\"content\":\"" + content + "\"}", null);
            }
            if ("PUT".equals(method)) {
                int p = putCount.incrementAndGet();
                if (p == 1) {
                    return new GitHubCommunitySync.HttpResp(409, "{\"message\":\"sha does not match\"}", null);
                }
                assertTrue(body.contains("\"sha\":\"fresh_sha_2\""));
                return new GitHubCommunitySync.HttpResp(200,
                        "{\"content\":{\"sha\":\"committed_sha_3\"}}", null);
            }
            return new GitHubCommunitySync.HttpResp(500, "", null);
        });

        JSONObject profile = sampleProfile("u_conflict_1", "علی", 5000, 2000, 1000);
        JSONObject res = new JSONObject(GitHubCommunitySync.publishUserProfileBlocking(context, "u_conflict_1", profile.toString()));

        assertTrue(res.getBoolean("ok"));
        assertEquals("committed_sha_3", res.getString("sha"));
        assertEquals(2, getCount.get());
        assertEquals(2, putCount.get());
    }

    @Test
    public void testOwnershipMismatchBlockedInDirectAndBackendModes() throws Exception {
        // Direct mode: existing remote file has another device's ownerHash
        GitHubCommunitySync.setConfigOverridesForTests("", "ghp_debug_test_token", true);
        GitHubCommunitySync.setTransportForTests((method, url, headers, body) -> {
            if ("GET".equals(method)) {
                String existing = b64("{\"userId\":\"u_victim_99\",\"displayName\":\"مریم\",\"ownerHash\":\"deadbeef000011112222\"}");
                return new GitHubCommunitySync.HttpResp(200, "{\"sha\":\"sha1\",\"content\":\"" + existing + "\"}", null);
            }
            fail("PUT must NEVER be called when ownerHash mismatches");
            return new GitHubCommunitySync.HttpResp(500, "", null);
        });

        JSONObject res = new JSONObject(GitHubCommunitySync.publishUserProfileBlocking(
                context, "u_victim_99", sampleProfile("u_victim_99", "مهاجم", 99999, 99999, 99999).toString()));
        assertFalse(res.getBoolean("ok"));
        assertEquals("OWNERSHIP_MISMATCH", res.getString("code"));
    }

    // =========================================================================
    // 3. Scenarios 6-11: Offline Queue, Reconnect, Auth/Perm/Repo/RateLimit, Validation
    // =========================================================================

    @Test
    public void testScenario6And7_OfflineFailureQueuesAndRetriesOnReconnect() throws Exception {
        GitHubCommunitySync.setConfigOverridesForTests("https://sync.smarttest.workers.dev", "", false);
        AtomicInteger phase = new AtomicInteger(0); // 0 = offline, 1 = online

        GitHubCommunitySync.setTransportForTests((method, url, headers, body) -> {
            if (phase.get() == 0) {
                return new GitHubCommunitySync.HttpResp(0, "", "No network");
            }
            return new GitHubCommunitySync.HttpResp(200,
                    "{\"ok\":true,\"userId\":\"u_offline_1\",\"sha\":\"recovered_sha\",\"syncedAt\":1700002000000}", null);
        });

        JSONObject failRes = new JSONObject(GitHubCommunitySync.publishUserProfileBlocking(
                context, "u_offline_1", sampleProfile("u_offline_1", "رضا", 4000, 1500, 600).toString()));
        assertFalse(failRes.getBoolean("ok"));
        assertEquals("NETWORK_ERROR", failRes.getString("code"));
        assertTrue(failRes.getBoolean("queued"));
        assertTrue(GitHubCommunitySync.hasPendingSync(context));

        // Now network comes back
        phase.set(1);
        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<String> retryResRef = new AtomicReference<>();
        GitHubCommunitySync.retryPendingSyncIfNeeded(context, result -> {
            retryResRef.set(result);
            latch.countDown();
        });
        assertTrue(latch.await(5, TimeUnit.SECONDS));

        JSONObject okRes = new JSONObject(retryResRef.get());
        assertTrue(okRes.getBoolean("ok"));
        assertEquals("recovered_sha", okRes.getString("sha"));
        assertFalse(GitHubCommunitySync.hasPendingSync(context));
    }

    @Test
    public void testScenario8_9_10_11_TokenErrorsRepoNotFoundAndRateLimit() throws Exception {
        GitHubCommunitySync.setConfigOverridesForTests("", "ghp_bad_token", true);
        String profileStr = sampleProfile("u_err_case", "زهرا", 1000, 1000, 500).toString();

        // 401 Invalid Token
        GitHubCommunitySync.setTransportForTests((m, u, h, b) -> new GitHubCommunitySync.HttpResp(401, "", null));
        assertEquals("AUTH_ERROR", new JSONObject(
                GitHubCommunitySync.publishUserProfileBlocking(context, "u_err_case", profileStr)).getString("code"));

        // 403 Missing Write Permission
        GitHubCommunitySync.setTransportForTests((m, u, h, b) -> new GitHubCommunitySync.HttpResp(403, "", null));
        assertEquals("PERMISSION_DENIED", new JSONObject(
                GitHubCommunitySync.publishUserProfileBlocking(context, "u_err_case", profileStr)).getString("code"));

        // 404 Repo Not Found on PUT
        GitHubCommunitySync.setTransportForTests((m, u, h, b) -> {
            if ("GET".equals(m)) return new GitHubCommunitySync.HttpResp(404, "", null);
            return new GitHubCommunitySync.HttpResp(404, "{\"message\":\"Not Found\"}", null);
        });
        assertEquals("REPO_NOT_FOUND", new JSONObject(
                GitHubCommunitySync.publishUserProfileBlocking(context, "u_err_case", profileStr)).getString("code"));

        // 429 Rate Limit with Retry-After queues cleanly and sets cooldown
        Map<String, String> rlHeaders = new HashMap<>();
        rlHeaders.put("Retry-After", "60");
        GitHubCommunitySync.setTransportForTests((m, u, h, b) ->
                new GitHubCommunitySync.HttpResp(429, "{\"message\":\"rate limit\"}", null, rlHeaders));
        JSONObject rlRes = new JSONObject(GitHubCommunitySync.publishUserProfileBlocking(context, "u_err_case", profileStr));
        assertEquals("RATE_LIMIT", rlRes.getString("code"));
        assertTrue(rlRes.getBoolean("queued"));
    }

    @Test
    public void testInvalidProfileInputsRejectedBeforeNetwork() throws Exception {
        GitHubCommunitySync.setConfigOverridesForTests("https://sync.smarttest.workers.dev", "", false);
        AtomicInteger calls = new AtomicInteger(0);
        GitHubCommunitySync.setTransportForTests((m, u, h, b) -> {
            calls.incrementAndGet();
            return new GitHubCommunitySync.HttpResp(200, "{}", null);
        });

        assertEquals("INVALID_ID", new JSONObject(
                GitHubCommunitySync.publishUserProfileBlocking(context, "../etc/passwd", "{}")).getString("code"));
        assertEquals("INVALID_JSON", new JSONObject(
                GitHubCommunitySync.publishUserProfileBlocking(context, "u_valid_1", "{corrupt")).getString("code"));
        assertEquals("INVALID_NAME", new JSONObject(
                GitHubCommunitySync.publishUserProfileBlocking(context, "u_valid_1", "{\"displayName\":\"A\"}")).getString("code"));
        assertEquals(0, calls.get());
    }

    // =========================================================================
    // 4. Scenarios 12-16: Scalable Leaderboard (>50 users), Corrupt Index, Corrupt User
    // =========================================================================

    @Test
    public void testScenario12To16_ScalableLeaderboard60UsersShaDiffAndCorruptFallback() throws Exception {
        GitHubCommunitySync.setConfigOverridesForTests("", "", false);

        // Build 60 indexed users with _sha + 2 new delta users + 1 corrupt user file
        JSONArray indexUsers = new JSONArray();
        JSONArray dirEntries = new JSONArray();

        for (int i = 1; i <= 60; i++) {
            String uid = "u_student_" + String.format(Locale.US, "%03d", i);
            String sha = "sha_" + i;
            JSONObject u = sampleProfile(uid, "کاربر " + i, i * 1000L, i * 500L, i * 100L);
            u.put("_sha", sha);
            indexUsers.put(u);

            JSONObject d = new JSONObject();
            d.put("name", uid + ".json");
            d.put("sha", sha); // Matches index -> MUST NOT be re-downloaded!
            dirEntries.put(d);
        }

        // User 61 is new (not in _index.json yet) -> MUST be fetched via delta
        JSONObject d61 = new JSONObject();
        d61.put("name", "u_new_top.json");
        d61.put("sha", "sha_new_top");
        dirEntries.put(d61);

        // User 62 is malformed JSON -> MUST be skipped gracefully without breaking leaderboard
        JSONObject d62 = new JSONObject();
        d62.put("name", "u_corrupt_99.json");
        d62.put("sha", "sha_corrupt");
        dirEntries.put(d62);

        JSONObject indexObj = new JSONObject();
        indexObj.put("version", 2);
        indexObj.put("users", indexUsers);

        AtomicInteger individualFetches = new AtomicInteger(0);
        GitHubCommunitySync.setTransportForTests((method, url, headers, body) -> {
            assertTrue("All URLs must target Smart-test: " + url, url.contains("parsa-pag/Smart-test"));
            if (url.contains("_index.json")) {
                return new GitHubCommunitySync.HttpResp(200, indexObj.toString(), null);
            }
            if (url.contains("/contents/community_users")) {
                return new GitHubCommunitySync.HttpResp(200, dirEntries.toString(), null);
            }
            individualFetches.incrementAndGet();
            if (url.contains("u_new_top.json")) {
                try {
                    return new GitHubCommunitySync.HttpResp(200,
                            sampleProfile("u_new_top", "نفر اول جدید", 999999L, 50000L, 10000L).toString(), null);
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            }
            if (url.contains("u_corrupt_99.json")) {
                return new GitHubCommunitySync.HttpResp(200, "{INVALID_JSON_TRUNCATED", null);
            }
            return new GitHubCommunitySync.HttpResp(404, "", null);
        });

        JSONObject res = new JSONObject(GitHubCommunitySync.fetchLeaderboardBlocking());
        assertTrue(res.getBoolean("ok"));
        JSONArray users = res.getJSONArray("users");

        // All 60 indexed users + 1 valid delta user = 61 (proves >40 cap removed!)
        assertEquals(61, users.length());
        // Only the 2 delta files (u_new_top + u_corrupt_99) were fetched, NOT the 60 unchanged users!
        assertEquals(2, individualFetches.get());
        // Deterministic sorting: u_new_top has highest totalStudySec (999999), followed by u_student_060 (60000)
        assertEquals("u_new_top", users.getJSONObject(0).getString("userId"));
        assertEquals("u_student_060", users.getJSONObject(1).getString("userId"));
        assertEquals("u_student_001", users.getJSONObject(60).getString("userId"));
    }

    @Test
    public void testCorruptIndexJsonFallsBackToDirectoryFetch() throws Exception {
        GitHubCommunitySync.setConfigOverridesForTests("", "", false);
        JSONArray dirEntries = new JSONArray();
        JSONObject d1 = new JSONObject();
        d1.put("name", "u_fallback_1.json");
        d1.put("sha", "sha_fb1");
        dirEntries.put(d1);

        GitHubCommunitySync.setTransportForTests((method, url, headers, body) -> {
            if (url.contains("_index.json")) {
                return new GitHubCommunitySync.HttpResp(200, "NOT_VALID_JSON{{{{", null);
            }
            if (url.contains("/contents/community_users")) {
                return new GitHubCommunitySync.HttpResp(200, dirEntries.toString(), null);
            }
            if (url.contains("u_fallback_1.json")) {
                try {
                    return new GitHubCommunitySync.HttpResp(200,
                            sampleProfile("u_fallback_1", "کاربر بازیابی", 4500L, 4500L, 1200L).toString(), null);
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            }
            return new GitHubCommunitySync.HttpResp(404, "", null);
        });

        JSONObject res = new JSONObject(GitHubCommunitySync.fetchLeaderboardBlocking());
        assertTrue(res.getBoolean("ok"));
        assertEquals(1, res.getJSONArray("users").length());
        assertEquals("u_fallback_1", res.getJSONArray("users").getJSONObject(0).getString("userId"));
    }

    // =========================================================================
    // 5. Scenarios 17-19: Release Update Check (Universal APK, No Downgrade, SHA-256)
    // =========================================================================

    @Test
    public void testScenario17To19_ReleaseCheckSelectsUniversalApkAndBlocksDowngrade() throws Exception {
        String fakeSha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

        // Newer release with debug APK + universal APK + trusted Smart-test URL + SHA-256
        JSONObject newerRelease = new JSONObject();
        newerRelease.put("tag_name", "v9.9");
        newerRelease.put("name", "Release v9.9");
        newerRelease.put("html_url", "https://github.com/parsa-pag/Smart-test/releases/tag/v9.9");
        newerRelease.put("body", "Build 999\nSHA-256: " + fakeSha256);

        JSONArray assets = new JSONArray();
        JSONObject debugApk = new JSONObject();
        debugApk.put("name", "app-debug.apk");
        debugApk.put("browser_download_url", "https://github.com/parsa-pag/Smart-test/releases/download/v9.9/app-debug.apk");
        assets.put(debugApk);

        JSONObject untrustedApk = new JSONObject();
        untrustedApk.put("name", "SmartTestSheet-v9.9-universal.apk");
        untrustedApk.put("browser_download_url", "https://evil.example/SmartTestSheet-v9.9-universal.apk");
        assets.put(untrustedApk);

        JSONObject validUniversal = new JSONObject();
        validUniversal.put("name", "SmartTestSheet-v9.9-universal.apk");
        validUniversal.put("size", 2500000L);
        validUniversal.put("browser_download_url", "https://github.com/parsa-pag/Smart-test/releases/download/v9.9/SmartTestSheet-v9.9-universal.apk");
        assets.put(validUniversal);
        newerRelease.put("assets", assets);

        GitHubCommunitySync.setTransportForTests((m, u, h, b) -> {
            assertEquals("https://api.github.com/repos/parsa-pag/Smart-test/releases/latest", u);
            return new GitHubCommunitySync.HttpResp(200, newerRelease.toString(), null);
        });

        JSONObject res = new JSONObject(GitHubCommunitySync.checkLatestReleaseBlocking());
        assertTrue(res.getBoolean("ok"));
        assertTrue(res.getBoolean("hasUpdate"));
        assertEquals("SmartTestSheet-v9.9-universal.apk", res.getString("apkName"));
        assertEquals("https://github.com/parsa-pag/Smart-test/releases/download/v9.9/SmartTestSheet-v9.9-universal.apk",
                res.getString("apkUrl"));
        assertEquals(fakeSha256, res.getString("expectedSha256"));
        assertEquals(999, res.getInt("latestVersionCode"));

        // Older release MUST NOT trigger update (blocks downgrade)
        JSONObject olderRelease = new JSONObject();
        olderRelease.put("tag_name", "v1.0");
        olderRelease.put("body", "Build 1");
        olderRelease.put("assets", assets);
        GitHubCommunitySync.setTransportForTests((m, u, h, b) ->
                new GitHubCommunitySync.HttpResp(200, olderRelease.toString(), null));

        JSONObject olderRes = new JSONObject(GitHubCommunitySync.checkLatestReleaseBlocking());
        assertTrue(olderRes.getBoolean("ok"));
        assertFalse(olderRes.getBoolean("hasUpdate"));
    }

    // =========================================================================
    // 6. Scenarios 20-23: SQLite Integrity, Corrupt Recovery, Backup, Idempotent Timer
    // =========================================================================

    @Test
    public void testScenario20To22_SqlitePersistenceCorruptRejectionAndRecovery() throws Exception {
        SmartTestDatabase db = SmartTestDatabase.getInstance(context);
        JSONObject validDb = new JSONObject();
        validDb.put("profile", new JSONObject().put("displayName", "پارسا").put("registered", true));
        validDb.put("tasks", new JSONArray());
        validDb.put("exams", new JSONArray());
        validDb.put("sessions", new JSONArray());
        validDb.put("categories", new JSONArray());
        validDb.put("flashcards", new JSONArray());

        String validJson = validDb.toString();
        db.putKv("sts_v5_db", validJson);
        assertEquals(validJson, db.getKv("sts_v5_db"));

        // Corrupt JSON write MUST be rejected without overwriting valid data
        db.putKv("sts_v5_db", "{CORRUPTED_TRUNCATED_JSON");
        assertEquals(validJson, db.getKv("sts_v5_db"));

        // Last-good mirror exists for crash recovery
        assertEquals(validJson, db.getKv("sts_v5_db_last_good"));
    }

    @Test
    public void testScenario23_BackgroundTimerSyncIsIdempotentAndNeverDoubleCounts() throws Exception {
        GitHubCommunitySync.setConfigOverridesForTests("https://sync.smarttest.workers.dev", "", false);
        long startedAt = System.currentTimeMillis() - (20 * 60 * 1000L); // 20 minutes ago (1200s)
        String todayKey = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());

        // Store running focus session in SQLite
        JSONObject dbJson = new JSONObject();
        dbJson.put("profile", new JSONObject()
                .put("registered", true)
                .put("userId", "u_timer_1")
                .put("displayName", "امیر"));
        dbJson.put("focus", new JSONObject()
                .put("phase", "work")
                .put("isPaused", false)
                .put("startedAt", startedAt)
                .put("pausedElapsedSec", 0));
        SmartTestDatabase.getInstance(context).putKv("sts_v5_db", dbJson.toString());

        // Initial publish snapshot when timer had already run 20 minutes:
        // Base (completed before timer) = 3600s, so initial snapshot with live 1200s = 4800s.
        JSONObject initialSnap = sampleProfile("u_timer_1", "امیر", 4800, 4800, 4800);
        JSONArray daily7 = new JSONArray();
        daily7.put(new JSONObject().put("d", todayKey).put("sec", 4800));
        initialSnap.put("studyStyle", new JSONObject().put("daily7", daily7));

        AtomicReference<Long> lastUploadedTotal = new AtomicReference<>(0L);
        GitHubCommunitySync.setTransportForTests((m, u, h, body) -> {
            try {
                JSONObject sent = new JSONObject(body);
                lastUploadedTotal.set(sent.getJSONObject("stats").getLong("totalStudySec"));
            } catch (Exception ignored) {}
            return new GitHubCommunitySync.HttpResp(200,
                    "{\"ok\":true,\"userId\":\"u_timer_1\",\"sha\":\"sha_t\",\"syncedAt\":" + System.currentTimeMillis() + "}", null);
        });

        // Initial publish records immutable baseTotal = 4800 - 1200 = 3600
        JSONObject pubRes = new JSONObject(GitHubCommunitySync.publishUserProfileBlocking(context, "u_timer_1", initialSnap.toString()));
        assertTrue(pubRes.getBoolean("ok"));

        // Trigger TWO consecutive background timer ticks immediately
        CountDownLatch latch1 = new CountDownLatch(1);
        GitHubCommunitySync.syncBackgroundTimerTick(context, latch1::countDown);
        assertTrue(latch1.await(5, TimeUnit.SECONDS));
        long totalAfterTick1 = lastUploadedTotal.get();

        CountDownLatch latch2 = new CountDownLatch(1);
        GitHubCommunitySync.syncBackgroundTimerTick(context, latch2::countDown);
        assertTrue(latch2.await(5, TimeUnit.SECONDS));
        long totalAfterTick2 = lastUploadedTotal.get();

        // Both ticks must report ~4800s (base 3600 + elapsed ~1200), NEVER 6000s or 7200s!
        assertTrue("Expected ~4800s, got " + totalAfterTick1, Math.abs(totalAfterTick1 - 4800L) <= 5L);
        assertTrue("Repeated tick must not double-count! Tick1=" + totalAfterTick1 + " Tick2=" + totalAfterTick2,
                Math.abs(totalAfterTick2 - totalAfterTick1) <= 5L);
    }

    // =========================================================================
    // 7. Scenarios 24-25: WebView Virtual Asset Security & Input Sanitization
    // =========================================================================

    @Test
    public void testScenario24And25_WebViewAssetPathTraversalBlockedAndFilenameSanitized() {
        assertEquals("index.html", MainActivity.resolveSafeAssetPath(
                Uri.parse("https://appassets.androidplatform.net/assets/index.html")));
        assertNull(MainActivity.resolveSafeAssetPath(
                Uri.parse("https://appassets.androidplatform.net/assets/../AndroidManifest.xml")));
        assertNull(MainActivity.resolveSafeAssetPath(
                Uri.parse("https://appassets.androidplatform.net/assets/..%2Fsecret.txt")));
        assertNull(MainActivity.resolveSafeAssetPath(
                Uri.parse("file:///android_asset/index.html")));
        assertNull(MainActivity.resolveSafeAssetPath(
                Uri.parse("https://evil.example/assets/index.html")));

        assertEquals("backup_2026.json", MainActivity.sanitizeFilename("backup_2026.json", "default.json"));
        assertFalse(MainActivity.sanitizeFilename("../../etc/passwd", "default.json").contains("/"));
        assertEquals("default.json", MainActivity.sanitizeFilename("   ", "default.json"));
    }

    // =========================================================================
    // 8. Manual Sync 404 Diagnostic & Zero / One / Multi-User Bidirectional Flow
    // =========================================================================

    @Test
    public void testManualSyncLogsAndClassifiesCloudflare404Error1042() throws Exception {
        GitHubCommunitySync.setConfigOverridesForTests(
                "https://smart-test-sync-proxy.parsagharib0.workers.dev", "", false);

        String cf1042Body = "{\"title\":\"Error 1042: Cloudflare Error\",\"status\":404,"
                + "\"detail\":\"No Workers script was found for this host on workers.dev.\","
                + "\"error_code\":1042,\"error_name\":\"workers_dev_script_not_found\"}";

        GitHubCommunitySync.setTransportForTests((method, url, headers, body) -> {
            assertEquals("PUT", method);
            assertEquals("https://smart-test-sync-proxy.parsagharib0.workers.dev/v1/users/u_probe_404", url);
            assertNotNull(headers.get("X-User-Key"));
            return new GitHubCommunitySync.HttpResp(404, cf1042Body, null);
        });

        JSONObject profile = sampleProfile("u_probe_404", "پارسا", 3600, 3600, 1800);
        JSONObject res = new JSONObject(GitHubCommunitySync.publishUserProfileBlocking(
                context, "u_probe_404", profile.toString()));

        assertFalse(res.getBoolean("ok"));
        assertEquals("BACKEND_NOT_DEPLOYED", res.getString("code"));
        assertTrue(res.getBoolean("queued"));
        assertEquals("PUT", res.getString("httpMethod"));
        assertEquals(404, res.getInt("httpStatus"));
        assertEquals("https://smart-test-sync-proxy.parsagharib0.workers.dev/v1/users/u_probe_404",
                res.getString("failedUrl"));
        assertTrue(res.getString("responseSnippet").contains("workers_dev_script_not_found"));
        assertTrue(res.getString("error").contains("1042"));

        GitHubCommunitySync.HttpDiagnostic diag = GitHubCommunitySync.getLastHttpDiagnostic();
        assertNotNull(diag);
        assertEquals("PUT", diag.method);
        assertEquals(404, diag.statusCode);
        assertEquals("https://smart-test-sync-proxy.parsagharib0.workers.dev/v1/users/u_probe_404", diag.url);
        assertTrue(diag.bodySnippet.contains("1042"));
    }

    @Test
    public void testManualSyncWithZeroOneAndMultipleUsersWithoutDuplicates() throws Exception {
        GitHubCommunitySync.setConfigOverridesForTests(
                "https://smart-test-sync-proxy.parsagharib0.workers.dev", "", false);

        // Stateful simulated backend + GitHub _index/contents store
        final Map<String, JSONObject> remoteUsers = new HashMap<>();

        GitHubCommunitySync.setTransportForTests((method, url, headers, body) -> {
            try {
                if ("GET".equals(method) && url.contains("_index.json")) {
                    JSONArray arr = new JSONArray();
                    for (JSONObject u : remoteUsers.values()) {
                        arr.put(new JSONObject(u.toString()));
                    }
                    return new GitHubCommunitySync.HttpResp(200,
                            new JSONObject().put("version", 2).put("users", arr).toString(), null);
                }
                if ("GET".equals(method) && url.contains("/contents/community_users")) {
                    JSONArray dir = new JSONArray();
                    for (Map.Entry<String, JSONObject> e : remoteUsers.entrySet()) {
                        dir.put(new JSONObject()
                                .put("name", e.getKey() + ".json")
                                .put("sha", e.getValue().optString("_sha", "sha_" + e.getKey())));
                    }
                    return new GitHubCommunitySync.HttpResp(200, dir.toString(), null);
                }
                if ("PUT".equals(method) && url.startsWith("https://smart-test-sync-proxy.parsagharib0.workers.dev/v1/users/")) {
                    String uid = url.substring(url.lastIndexOf('/') + 1);
                    String userKey = headers.get("X-User-Key");
                    String ownerHash = GitHubCommunitySync.sha256Hex(uid + ":" + userKey);
                    JSONObject existing = remoteUsers.get(uid);
                    if (existing != null && !ownerHash.equals(existing.optString("ownerHash", ""))) {
                        return new GitHubCommunitySync.HttpResp(403,
                                "{\"ok\":false,\"code\":\"OWNERSHIP_MISMATCH\"}", null);
                    }
                    JSONObject stored = new JSONObject(body);
                    stored.put("ownerHash", ownerHash);
                    String nextSha = "sha_" + uid + "_" + System.nanoTime();
                    stored.put("_sha", nextSha);
                    remoteUsers.put(uid, stored);
                    return new GitHubCommunitySync.HttpResp(200,
                            new JSONObject()
                                    .put("ok", true)
                                    .put("userId", uid)
                                    .put("sha", nextSha)
                                    .put("syncedAt", System.currentTimeMillis())
                                    .toString(),
                            null);
                }
                return new GitHubCommunitySync.HttpResp(404, "", null);
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });

        // Case 1: 0 registered users
        JSONObject zeroRes = new JSONObject(GitHubCommunitySync.fetchLeaderboardBlocking());
        assertTrue(zeroRes.getBoolean("ok"));
        assertEquals(0, zeroRes.getJSONArray("users").length());

        // Case 2: 1 registered user (publish + fetch, studyStyle.preferredMode preserved)
        JSONObject u1 = sampleProfile("u_user_one", "سارا", 3600, 1800, 900);
        u1.put("studyStyle", new JSONObject().put("preferredMode", "pom").put("pomWork", 50).put("pomBreak", 10));
        JSONObject pub1 = new JSONObject(GitHubCommunitySync.publishUserProfileBlocking(context, "u_user_one", u1.toString()));
        assertTrue(pub1.getBoolean("ok"));

        JSONObject oneRes = new JSONObject(GitHubCommunitySync.fetchLeaderboardBlocking());
        assertTrue(oneRes.getBoolean("ok"));
        assertEquals(1, oneRes.getJSONArray("users").length());
        JSONObject fetchedOne = oneRes.getJSONArray("users").getJSONObject(0);
        assertEquals("u_user_one", fetchedOne.getString("userId"));
        assertEquals("pom", fetchedOne.getJSONObject("studyStyle").getString("preferredMode"));
        assertFalse(fetchedOne.has("ownerHash"));

        // Case 3: Re-publish updated u_user_one + add multiple remote users -> zero duplicates & bidirectional
        JSONObject u1Updated = sampleProfile("u_user_one", "سارا جدید", 9000, 4000, 2000);
        assertTrue(new JSONObject(GitHubCommunitySync.publishUserProfileBlocking(
                context, "u_user_one", u1Updated.toString())).getBoolean("ok"));

        JSONObject u2 = sampleProfile("u_user_two", "علی", 15000, 6000, 3000);
        u2.put("ownerHash", GitHubCommunitySync.sha256Hex("u_user_two:other_device_secret_key_99999999"));
        remoteUsers.put("u_user_two", u2);

        JSONObject u3 = sampleProfile("u_user_three", "نگار", 4000, 2000, 1000);
        u3.put("ownerHash", GitHubCommunitySync.sha256Hex("u_user_three:third_device_secret_key_88888888"));
        remoteUsers.put("u_user_three", u3);

        JSONObject multiRes = new JSONObject(GitHubCommunitySync.fetchLeaderboardBlocking());
        assertTrue(multiRes.getBoolean("ok"));
        JSONArray list = multiRes.getJSONArray("users");
        assertEquals(3, list.length());
        assertEquals("u_user_two", list.getJSONObject(0).getString("userId"));
        assertEquals("u_user_one", list.getJSONObject(1).getString("userId"));
        assertEquals("سارا جدید", list.getJSONObject(1).getString("displayName"));
        assertEquals("u_user_three", list.getJSONObject(2).getString("userId"));

        // Attempt by this device to overwrite u_user_two MUST fail with 403 OWNERSHIP_MISMATCH
        JSONObject hijackAttempt = new JSONObject(GitHubCommunitySync.publishUserProfileBlocking(
                context, "u_user_two", sampleProfile("u_user_two", "هکر", 999999, 999999, 999999).toString()));
        assertFalse(hijackAttempt.getBoolean("ok"));
        assertEquals("OWNERSHIP_MISMATCH", hijackAttempt.getString("code"));
        assertEquals(15000L, remoteUsers.get("u_user_two").getJSONObject("stats").getLong("totalStudySec"));
    }

    // =========================================================================
    // 3. Shared Account SecureAccountStore & Bearer Auth Sync Integration
    // =========================================================================

    @Test
    public void testSecureAccountStoreSealsSessionBackupQueueAndDeviceId() throws Exception {
        SecureAccountStore.resetFallbackKeyForTests();
        SecureAccountStore.clearSession(context);
        SecureAccountStore.clearCloudSync(context);

        String dev1 = SecureAccountStore.getOrCreateDeviceId(context);
        String dev2 = SecureAccountStore.getOrCreateDeviceId(context);
        assertTrue(dev1.startsWith("dev_and_"));
        assertEquals(dev1, dev2);

        JSONObject sess = new JSONObject()
                .put("sessionToken", "sts_sample_token_1234567890abcdef1234567890")
                .put("expiresAt", System.currentTimeMillis() + 3600_000L)
                .put("rawDekB64", "dGVzdF9kZWtfYmFzZTY0X3NlY3JldF9rZXk=")
                .put("account", new JSONObject().put("accountId", "acc_123").put("username", "parsa_pag").put("role", "admin"));

        assertTrue(SecureAccountStore.storeSessionJson(context, sess.toString()));
        assertEquals("sts_sample_token_1234567890abcdef1234567890", SecureAccountStore.loadSessionToken(context));
        JSONObject loaded = new JSONObject(SecureAccountStore.loadSessionJson(context));
        assertEquals("parsa_pag", loaded.getJSONObject("account").getString("username"));

        // Raw token must NOT appear in plaintext SharedPreferences
        SharedPreferences rawPrefs = context.getSharedPreferences("sts_secure_account_prefs", Context.MODE_PRIVATE);
        String storedSealed = rawPrefs.getString("sealed_session_v1", "");
        assertFalse(storedSealed.isEmpty());
        assertFalse(storedSealed.contains("sts_sample_token_1234567890"));
        assertFalse(storedSealed.contains("parsa_pag"));

        // Pre-migration backup & offline queue persistence
        SecureAccountStore.savePreMigrationBackup(context, "{\"backup\":true}");
        assertEquals("{\"backup\":true}", SecureAccountStore.loadPreMigrationBackup(context));

        SecureAccountStore.enqueueCloudSync(context, "{\"baseRevision\":2}");
        assertEquals("{\"baseRevision\":2}", SecureAccountStore.peekCloudSync(context));
        SecureAccountStore.clearCloudSync(context);
        assertEquals("", SecureAccountStore.peekCloudSync(context));

        SecureAccountStore.clearSession(context);
        assertEquals("", SecureAccountStore.loadSessionJson(context));
        assertEquals("", SecureAccountStore.loadSessionToken(context));
    }

    @Test
    public void testBackendPublishAttachesBearerTokenAndHandles401WithoutQueueing() throws Exception {
        SecureAccountStore.resetFallbackKeyForTests();
        SecureAccountStore.clearSession(context);
        GitHubCommunitySync.setConfigOverridesForTests("https://smart-test-sync-proxy.parsagharib0.workers.dev", "", false);

        JSONObject sess = new JSONObject()
                .put("sessionToken", "sts_bearer_test_abcdef1234567890")
                .put("account", new JSONObject().put("accountId", "acc_u1").put("username", "ali_user"));
        assertTrue(SecureAccountStore.storeSessionJson(context, sess.toString()));

        AtomicReference<String> seenAuth = new AtomicReference<>("");
        GitHubCommunitySync.setTransportForTests((method, url, headers, body) -> {
            seenAuth.set(headers.get("Authorization"));
            return new GitHubCommunitySync.HttpResp(200,
                    "{\"ok\":true,\"userId\":\"u_ali\",\"sha\":\"sha_ok\",\"syncedAt\":1700005000000}", null);
        });

        JSONObject okRes = new JSONObject(GitHubCommunitySync.publishUserProfileBlocking(
                context, "u_ali", sampleProfile("u_ali", "علی", 7200, 3600, 1800).toString()));
        assertTrue(okRes.getBoolean("ok"));
        assertEquals("Bearer sts_bearer_test_abcdef1234567890", seenAuth.get());

        // When backend returns 401 ACCOUNT_AUTH_REQUIRED, must fail cleanly without queueing infinite retries
        GitHubCommunitySync.setTransportForTests((method, url, headers, body) ->
                new GitHubCommunitySync.HttpResp(401, "{\"ok\":false,\"code\":\"ACCOUNT_AUTH_REQUIRED\"}", null));

        JSONObject unauthRes = new JSONObject(GitHubCommunitySync.publishUserProfileBlocking(
                context, "u_ali", sampleProfile("u_ali", "علی", 7200, 3600, 1800).toString()));
        assertFalse(unauthRes.getBoolean("ok"));
        assertEquals("ACCOUNT_AUTH_REQUIRED", unauthRes.getString("code"));
        assertFalse(unauthRes.getBoolean("queued"));
        assertFalse(GitHubCommunitySync.hasPendingSync(context));

        SecureAccountStore.clearSession(context);
    }

    @Test
    public void testBrandingIsPagSmartSheetAndDbV4PersistsTaskExclusionFlags() throws Exception {
        assertEquals("PAG Smart Sheet", context.getString(R.string.app_name));

        // Verify v4 relational tasks table contains exclude_from_stats & exclude_from_study_time
        SmartTestDatabase dbHelper = SmartTestDatabase.getInstance(context);
        JSONObject v5Db = new JSONObject();
        v5Db.put("profile", new JSONObject()
                .put("registered", true)
                .put("displayName", "پارسا")
                .put("isPrivate", true));
        JSONArray tasks = new JSONArray();
        tasks.put(new JSONObject()
                .put("id", 701L)
                .put("kind", "day")
                .put("date", "2026-12-09")
                .put("title", "مرور خصوصی")
                .put("mode", "live")
                .put("actType", "study")
                .put("catId", 0)
                .put("spent", 1800)
                .put("excludeFromStats", true)
                .put("excludeFromStudyTime", true));
        v5Db.put("tasks", tasks);
        v5Db.put("sessions", new JSONArray());
        v5Db.put("exams", new JSONArray());
        v5Db.put("categories", new JSONArray());
        v5Db.put("flashcards", new JSONArray());

        dbHelper.putKv("sts_v5_db", v5Db.toString());
        // Wait briefly for single-thread relational mirror flush
        Thread.sleep(250);

        SQLiteDatabase readable = dbHelper.getReadableDatabase();
        try (Cursor c = readable.rawQuery("SELECT exclude_from_stats, exclude_from_study_time FROM tasks WHERE id = 701", null)) {
            assertTrue("Task 701 should be mirrored in SQLite tasks table", c.moveToFirst());
            assertEquals(1, c.getInt(0));
            assertEquals(1, c.getInt(1));
        }

        // Verify onUpgrade from v3 -> v4 adds columns non-destructively while keeping existing rows
        try (SQLiteDatabase memDb = SQLiteDatabase.create(null)) {
            memDb.execSQL("CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, spent_seconds INTEGER NOT NULL DEFAULT 0)");
            memDb.execSQL("INSERT INTO tasks (id, title, spent_seconds) VALUES (1, 'کار قدیمی', 1200)");
            dbHelper.onUpgrade(memDb, 3, 4);
            try (Cursor c = memDb.rawQuery("SELECT title, spent_seconds, exclude_from_stats, exclude_from_study_time FROM tasks WHERE id = 1", null)) {
                assertTrue(c.moveToFirst());
                assertEquals("کار قدیمی", c.getString(0));
                assertEquals(1200, c.getInt(1));
                assertEquals(0, c.getInt(2));
                assertEquals(0, c.getInt(3));
            }
        }
    }

    @Test
    public void testSanitizeOutboundProfileRedactsPrivateProfilesAndExcludedTasksAndSkipsBackgroundSync() throws Exception {
        // 1. Public profile: excludes excludeFromStats tasks and zeroes spent on excludeFromStudyTime tasks
        JSONObject pub = sampleProfile("u_pub_1", "علی", 7200, 3600, 1800);
        JSONArray todayTasks = new JSONArray();
        todayTasks.put(new JSONObject().put("title", "عادی").put("spent", 1800).put("excludeFromStats", false).put("excludeFromStudyTime", false));
        todayTasks.put(new JSONObject().put("title", "مخفی").put("spent", 3600).put("excludeFromStats", true).put("excludeFromStudyTime", false));
        todayTasks.put(new JSONObject().put("title", "بدون زمان").put("spent", 2400).put("excludeFromStats", false).put("excludeFromStudyTime", true));
        pub.getJSONObject("schedule").put("todayTasks", todayTasks);

        JSONObject cleanPub = GitHubCommunitySync.sanitizeOutboundProfile("u_pub_1", pub);
        assertFalse(cleanPub.getBoolean("isPrivate"));
        JSONArray cleanTasks = cleanPub.getJSONObject("schedule").getJSONArray("todayTasks");
        assertEquals(2, cleanTasks.length());
        assertEquals("عادی", cleanTasks.getJSONObject(0).getString("title"));
        assertEquals(1800, cleanTasks.getJSONObject(0).getLong("spent"));
        assertEquals("بدون زمان", cleanTasks.getJSONObject(1).getString("title"));
        assertEquals(0L, cleanTasks.getJSONObject(1).getLong("spent"));
        assertTrue(cleanTasks.getJSONObject(1).getBoolean("excludeFromStudyTime"));

        // 2. Private profile: strips all stats, schedule, studyStyle, exams, goal, studyingNow
        JSONObject priv = sampleProfile("u_priv_1", "سارا", 99999, 50000, 10000);
        priv.put("isPrivate", true);
        priv.put("studyingNow", true);
        priv.put("studyingTitle", "فیزیک");
        JSONObject cleanPriv = GitHubCommunitySync.sanitizeOutboundProfile("u_priv_1", priv);
        assertTrue(cleanPriv.getBoolean("isPrivate"));
        assertEquals("سارا", cleanPriv.getString("displayName"));
        assertFalse(cleanPriv.has("stats"));
        assertFalse(cleanPriv.has("schedule"));
        assertFalse(cleanPriv.has("studyStyle"));
        assertFalse(cleanPriv.has("recentExams"));
        assertFalse(cleanPriv.has("goal"));
        assertFalse(cleanPriv.has("studyingNow"));

        // 3. Background timer tick MUST NOT upload anything when profile.isPrivate=true or active task is excluded
        GitHubCommunitySync.setConfigOverridesForTests("https://smart-test-sync-proxy.parsagharib0.workers.dev", "", false);
        AtomicInteger bgCalls = new AtomicInteger(0);
        GitHubCommunitySync.setTransportForTests((m, u, h, b) -> {
            bgCalls.incrementAndGet();
            return new GitHubCommunitySync.HttpResp(200, "{\"ok\":true}", null);
        });

        JSONObject dbJson = new JSONObject();
        dbJson.put("profile", new JSONObject().put("registered", true).put("userId", "u_priv_1").put("displayName", "سارا").put("isPrivate", true));
        dbJson.put("focus", new JSONObject().put("phase", "work").put("isPaused", false).put("startedAt", System.currentTimeMillis() - 600_000L).put("taskId", 10L));
        dbJson.put("tasks", new JSONArray().put(new JSONObject().put("id", 10L).put("excludeFromStats", false).put("excludeFromStudyTime", false)));
        SmartTestDatabase.getInstance(context).putKv("sts_v5_db", dbJson.toString());

        CountDownLatch latchPriv = new CountDownLatch(1);
        GitHubCommunitySync.syncBackgroundTimerTick(context, latchPriv::countDown);
        assertTrue(latchPriv.await(5, TimeUnit.SECONDS));
        assertEquals(0, bgCalls.get());

        // Public profile with excludeFromStudyTime active focus task MUST ALSO skip background upload
        dbJson.put("profile", new JSONObject().put("registered", true).put("userId", "u_pub_1").put("displayName", "علی").put("isPrivate", false));
        dbJson.put("tasks", new JSONArray().put(new JSONObject().put("id", 10L).put("excludeFromStats", false).put("excludeFromStudyTime", true)));
        SmartTestDatabase.getInstance(context).putKv("sts_v5_db", dbJson.toString());

        CountDownLatch latchExcl = new CountDownLatch(1);
        GitHubCommunitySync.syncBackgroundTimerTick(context, latchExcl::countDown);
        assertTrue(latchExcl.await(5, TimeUnit.SECONDS));
        assertEquals(0, bgCalls.get());
    }

    @Test
    public void testNotificationHelperQueueDedupAndSupersedeAtRuntime() throws Exception {
        NotificationHelper.drainPendingEvents(context);

        // Enqueue break then duplicate break -> only 1 break
        NotificationHelper.enqueuePendingEvent(context, "brk", 1000L, 5, "ses_rt_1");
        NotificationHelper.enqueuePendingEvent(context, "brk", 1001L, 5, "ses_rt_1");
        JSONArray afterDupBrk = new JSONArray(NotificationHelper.drainPendingEvents(context));
        assertEquals(1, afterDupBrk.length());
        assertEquals("brk", afterDupBrk.getJSONObject(0).getString("a"));

        // Enqueue break then stop for same sessionId -> stop supersedes break
        NotificationHelper.enqueuePendingEvent(context, "brk", 2000L, 5, "ses_rt_2");
        NotificationHelper.enqueuePendingEvent(context, "stop", 2050L, 0, "ses_rt_2");
        // Duplicate stop and late break after stop must be ignored
        NotificationHelper.enqueuePendingEvent(context, "stop", 2060L, 0, "ses_rt_2");
        NotificationHelper.enqueuePendingEvent(context, "brk", 2070L, 5, "ses_rt_2");

        JSONArray drained = new JSONArray(NotificationHelper.drainPendingEvents(context));
        assertEquals(1, drained.length());
        assertEquals("stop", drained.getJSONObject(0).getString("a"));
        assertEquals("ses_rt_2", drained.getJSONObject(0).getString("sid"));
    }

    @Test
    public void testSmartTestDatabaseTimestampHelperAndDuplicateStartTsMirror() throws Exception {
        JSONObject older = new JSONObject().put("meta", new JSONObject().put("updatedAt", 1000L));
        JSONObject newer = new JSONObject().put("meta", new JSONObject().put("updatedAt", 5000L));
        assertEquals(1000L, SmartTestDatabase.extractDbUpdatedAt(older.toString()));
        assertEquals(5000L, SmartTestDatabase.extractDbUpdatedAt(newer.toString()));
        assertEquals(0L, SmartTestDatabase.extractDbUpdatedAt("{invalid"));

        SmartTestDatabase dbHelper = SmartTestDatabase.getInstance(context);
        long sameStart = 1700000000000L;
        JSONArray sessions = new JSONArray()
                .put(new JSONObject().put("id", "s_dup_1").put("startTs", sameStart).put("durationSec", 1200).put("catId", 1).put("taskId", 10))
                .put(new JSONObject().put("id", "s_dup_2").put("startTs", sameStart).put("durationSec", 1800).put("catId", 1).put("taskId", 11));
        JSONObject v5 = new JSONObject()
                .put("meta", new JSONObject().put("updatedAt", 9000L))
                .put("tasks", new JSONArray())
                .put("sessions", sessions)
                .put("exams", new JSONArray())
                .put("categories", new JSONArray())
                .put("cards", new JSONArray());

        dbHelper.putKv("sts_v5_db", v5.toString());
        dbHelper.flush();

        SQLiteDatabase readable = dbHelper.getReadableDatabase();
        try (Cursor c = readable.rawQuery("SELECT COUNT(*), SUM(duration_seconds) FROM study_sessions", null)) {
            assertTrue(c.moveToFirst());
            assertEquals(2, c.getInt(0));
            assertEquals(3000L, c.getLong(1));
        }
    }

    @Test
    public void testBackgroundTimerTickIgnoresStoppingState() throws Exception {
        GitHubCommunitySync.setConfigOverridesForTests("https://smart-test-sync-proxy.parsagharib0.workers.dev", "", false);
        AtomicInteger bgCalls = new AtomicInteger(0);
        GitHubCommunitySync.setTransportForTests((m, u, h, b) -> {
            bgCalls.incrementAndGet();
            return new GitHubCommunitySync.HttpResp(200, "{\"ok\":true}", null);
        });

        JSONObject dbJson = new JSONObject();
        dbJson.put("profile", new JSONObject().put("registered", true).put("userId", "u_stop_1").put("displayName", "امیر").put("isPrivate", false));
        dbJson.put("focus", new JSONObject().put("phase", "work").put("state", "stopping").put("isPaused", false).put("startedAt", System.currentTimeMillis() - 600_000L).put("taskId", 0L));
        SmartTestDatabase.getInstance(context).putKv("sts_v5_db", dbJson.toString());

        CountDownLatch latch = new CountDownLatch(1);
        GitHubCommunitySync.syncBackgroundTimerTick(context, latch::countDown);
        assertTrue(latch.await(5, TimeUnit.SECONDS));
        assertEquals(0, bgCalls.get());
    }
}


