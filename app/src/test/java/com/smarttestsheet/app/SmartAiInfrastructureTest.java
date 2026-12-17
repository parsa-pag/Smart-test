package com.smarttestsheet.app;

import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.webkit.JavascriptInterface;

import androidx.test.core.app.ApplicationProvider;

import com.smarttestsheet.app.ai.AiBridgeRouter;
import com.smarttestsheet.app.ai.SecureAiKeyStore;
import com.smarttestsheet.app.ai.SmartAiDatabase;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.lang.reflect.Method;
import java.util.Map;
import java.util.UUID;

import static org.junit.Assert.*;

/**
 * Phase 1 verification tests for Smart AI Assistant core infrastructure:
 * - SmartTestDatabase v5 -> v6 migration preserving all existing user data
 * - exam_details table isolated from sts_v5_db & mirror prefs
 * - Separate smart_ai_assistant.db lifecycle (all 5 tables, cascade delete, consent, secret blocking)
 * - SecureAiKeyStore AES-GCM roundtrip (native-only), masked metadata only, no plaintext leakage
 * - MainActivity.AndroidBridge exposes NO raw API key getter
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class SmartAiInfrastructureTest {

    private Context context;
    private String mainDbName;
    private String mainPrefsName;
    private String aiDbName;
    private String aiKeyPrefsName;

    private SmartTestDatabase mainDb;
    private SmartAiDatabase aiDb;

    @Before
    public void setUp() {
        context = ApplicationProvider.getApplicationContext();
        String suffix = UUID.randomUUID().toString().replace("-", "");
        mainDbName = "test_main_v6_" + suffix + ".db";
        mainPrefsName = "test_main_prefs_" + suffix;
        aiDbName = "test_smart_ai_" + suffix + ".db";
        aiKeyPrefsName = "test_ai_keys_" + suffix;

        mainDb = SmartTestDatabase.createForTests(context, mainDbName, mainPrefsName);
        aiDb = SmartAiDatabase.createForTests(context, aiDbName);
    }

    @After
    public void tearDown() {
        try { mainDb.close(); } catch (Exception ignored) {}
        try { aiDb.close(); } catch (Exception ignored) {}
        try { context.deleteDatabase(mainDbName); } catch (Exception ignored) {}
        try { context.deleteDatabase(aiDbName); } catch (Exception ignored) {}
        try { context.getSharedPreferences(mainPrefsName, Context.MODE_PRIVATE).edit().clear().commit(); } catch (Exception ignored) {}
        try { SecureAiKeyStore.clearAllKeys(context); } catch (Exception ignored) {}
    }

    private static String makeSampleMainDbJson(int taskCount) throws Exception {
        JSONArray tasks = new JSONArray();
        for (int i = 0; i < taskCount; i++) {
            tasks.put(new JSONObject()
                    .put("id", 500L + i)
                    .put("kind", "day")
                    .put("date", "2026-12-16")
                    .put("title", "مرور فصل " + (i + 1))
                    .put("done", false));
        }
        return new JSONObject()
                .put("version", 5)
                .put("meta", new JSONObject().put("updatedAt", 10000L))
                .put("settings", new JSONObject().put("theme", "midnight").put("dailyGoalHours", 5))
                .put("profile", new JSONObject().put("displayName", "دانش‌آموز").put("registered", true))
                .put("categories", new JSONArray())
                .put("tasks", tasks)
                .put("sessions", new JSONArray().put(new JSONObject()
                        .put("id", "ses_v5_1")
                        .put("startTs", 1700000000000L)
                        .put("durationSec", 2400)))
                .put("exams", new JSONArray().put(new JSONObject()
                        .put("id", "ex_legacy_1")
                        .put("title", "آزمون قبلی")
                        .put("percent", 72.5)))
                .put("cards", new JSONArray())
                .put("notes", new JSONArray())
                .toString();
    }

    @Test
    public void mainDb_upgradesV5ToV6_preservingAllExistingDataAndAddingExamDetails() throws Exception {
        assertEquals(6, new JSONObject(mainDb.getDatabaseStatsJson()).getInt("dbVersion"));

        // Simulate a v5 database on disk with populated app_kv, tasks, study_sessions, flashcards
        String v5DbName = "test_real_v5_mig_" + UUID.randomUUID().toString().replace("-", "") + ".db";
        String v5PrefsName = "test_real_v5_prefs_" + UUID.randomUUID().toString().replace("-", "");
        String savedPayload = makeSampleMainDbJson(2);
        try {
            SQLiteDatabase raw = context.openOrCreateDatabase(v5DbName, Context.MODE_PRIVATE, null);
            raw.execSQL("CREATE TABLE app_kv (k TEXT PRIMARY KEY, v TEXT, updated_at INTEGER)");
            raw.execSQL("CREATE TABLE study_sessions (id TEXT PRIMARY KEY, start_ts INTEGER, end_ts INTEGER, duration_sec INTEGER, subject TEXT, task_id TEXT)");
            raw.execSQL("CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT, task_date TEXT, completed INTEGER, updated_at INTEGER)");
            raw.execSQL("CREATE TABLE flashcards (id TEXT PRIMARY KEY, front TEXT, back TEXT, box INTEGER, next_review INTEGER)");
            raw.execSQL("CREATE TABLE exams (id TEXT PRIMARY KEY, title TEXT, exam_date TEXT, score REAL, details_json TEXT)");
            raw.execSQL("CREATE TABLE sync_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT, payload TEXT, created_at INTEGER)");

            ContentValues kv = new ContentValues();
            kv.put("k", SmartTestDatabase.PRIMARY_DB_KEY);
            kv.put("v", savedPayload);
            kv.put("updated_at", 10000L);
            raw.insert("app_kv", null, kv);

            ContentValues ex = new ContentValues();
            ex.put("id", "ex_legacy_1");
            ex.put("title", "آزمون قبلی");
            ex.put("exam_date", "2026-12-01");
            ex.put("score", 72.5);
            ex.put("details_json", "{}");
            raw.insert("exams", null, ex);

            raw.setVersion(5);
            raw.close();

            // Open through SmartTestDatabase (must trigger non-destructive v5 -> v6 upgrade)
            SmartTestDatabase upgraded = SmartTestDatabase.createForTests(context, v5DbName, v5PrefsName);
            try {
                assertEquals(savedPayload, upgraded.getKv(SmartTestDatabase.PRIMARY_DB_KEY));
                assertFalse("Legacy exam must not fabricate details", upgraded.hasExamDetail("ex_legacy_1"));
                JSONObject legacyGet = new JSONObject(upgraded.getExamDetailJson("ex_legacy_1"));
                assertTrue(legacyGet.getBoolean("ok"));
                assertFalse(legacyGet.getBoolean("found"));
                assertEquals("unavailable_legacy", legacyGet.getString("detailsStatus"));

                // exam_details table exists and accepts writes without touching sts_v5_db
                String detailJson = new JSONObject()
                        .put("schemaVersion", 1)
                        .put("examId", "ex_new_2")
                        .put("count", 2)
                        .put("questions", new JSONArray())
                        .toString();
                JSONObject putRes = new JSONObject(upgraded.putExamDetail("ex_new_2", detailJson));
                assertTrue(putRes.getBoolean("ok"));
                assertTrue(upgraded.hasExamDetail("ex_new_2"));
                assertEquals(savedPayload, upgraded.getKv(SmartTestDatabase.PRIMARY_DB_KEY));

                // Verify legacy exams row survived untouched
                try (Cursor c = upgraded.getReadableDatabase().rawQuery("SELECT title, score FROM exams WHERE id = ?", new String[]{"ex_legacy_1"})) {
                    assertTrue(c.moveToFirst());
                    assertEquals("آزمون قبلی", c.getString(0));
                    assertEquals(72.5, c.getDouble(1), 0.001);
                }

                // Database stats expose v6 & examDetails count
                JSONObject stats = new JSONObject(upgraded.getDatabaseStatsJson());
                assertEquals(6, stats.getInt("dbVersion"));
                assertEquals(1, stats.getInt("examDetails"));
            } finally {
                upgraded.close();
            }
        } finally {
            context.deleteDatabase(v5DbName);
            context.getSharedPreferences(v5PrefsName, Context.MODE_PRIVATE).edit().clear().commit();
        }
    }

    @Test
    public void examDetails_isolatedFromMainStsV5DbAndRejectsInvalidInputs() throws Exception {
        String baseDb = makeSampleMainDbJson(1);
        assertTrue(mainDb.putKv(SmartTestDatabase.PRIMARY_DB_KEY, baseDb));
        int baseLen = mainDb.getKv(SmartTestDatabase.PRIMARY_DB_KEY).length();

        String detail = new JSONObject()
                .put("schemaVersion", 1)
                .put("examId", "ex_100")
                .put("count", 1)
                .put("questions", new JSONArray().put(new JSONObject()
                        .put("q", 1).put("userAns", 2).put("keyAns", 2).put("status", "correct").put("timeSec", JSONObject.NULL)))
                .toString();
        assertTrue(new JSONObject(mainDb.putExamDetail("ex_100", detail)).getBoolean("ok"));
        assertTrue(mainDb.hasExamDetail("ex_100"));

        // sts_v5_db size and content MUST remain untouched
        assertEquals(baseLen, mainDb.getKv(SmartTestDatabase.PRIMARY_DB_KEY).length());
        assertFalse(mainDb.getAllKvJson().contains("ex_100_detail"));
        assertFalse(context.getSharedPreferences(mainPrefsName, Context.MODE_PRIVATE).contains("ex_100"));

        // Invalid exam ID / non-JSON rejected cleanly
        assertFalse(new JSONObject(mainDb.putExamDetail("../bad", detail)).getBoolean("ok"));
        assertFalse(new JSONObject(mainDb.putExamDetail("ex_bad", "not-json")).getBoolean("ok"));

        // List & delete
        JSONArray ids = new JSONObject(mainDb.listExamDetailIdsJson()).getJSONArray("ids");
        assertEquals(1, ids.length());
        assertEquals("ex_100", ids.getString(0));
        assertTrue(new JSONObject(mainDb.deleteExamDetail("ex_100")).getBoolean("ok"));
        assertFalse(mainDb.hasExamDetail("ex_100"));
    }

    @Test
    public void aiDatabase_isCompletelySeparateAndHandlesAllFiveTablesSafely() throws Exception {
        String mainPayload = makeSampleMainDbJson(1);
        assertTrue(mainDb.putKv(SmartTestDatabase.PRIMARY_DB_KEY, mainPayload));
        int mainLenBefore = mainDb.getKv(SmartTestDatabase.PRIMARY_DB_KEY).length();

        // 1. Conversations lifecycle: create, rename, softDelete, restore, purge (cascades messages)
        JSONObject created = new JSONObject(aiDb.createConversation(new JSONObject()
                .put("id", "aic_test_1")
                .put("title", "تحلیل زیست")
                .put("provider", "local")
                .toString()));
        assertTrue(created.getBoolean("ok"));

        JSONObject msg1 = new JSONObject(aiDb.appendMessage(new JSONObject()
                .put("id", "aim_1")
                .put("conversationId", "aic_test_1")
                .put("role", "user")
                .put("content", "این هفته روی چه مبحثی تمرکز کنم؟")
                .toString()));
        assertTrue(msg1.getBoolean("ok"));

        // Secret-like content must be rejected in messages
        JSONObject badMsg = new JSONObject(aiDb.appendMessage(new JSONObject()
                .put("id", "aim_bad")
                .put("conversationId", "aic_test_1")
                .put("role", "user")
                .put("content", "my key is sk-1234567890abcdefghijklmnop")
                .toString()));
        assertFalse(badMsg.getBoolean("ok"));
        assertEquals("SECRET_REJECTED", badMsg.getString("code"));

        assertTrue(new JSONObject(aiDb.renameConversation("aic_test_1", "برنامه زیست و شیمی")).getBoolean("ok"));
        assertTrue(new JSONObject(aiDb.softDeleteConversation("aic_test_1")).getBoolean("ok"));
        assertEquals(0, new JSONObject(aiDb.listConversations(false)).getJSONArray("conversations").length());
        assertEquals(1, new JSONObject(aiDb.listConversations(true)).getJSONArray("conversations").length());

        assertTrue(new JSONObject(aiDb.restoreConversation("aic_test_1")).getBoolean("ok"));
        assertEquals(1, new JSONObject(aiDb.listConversations(false)).getJSONArray("conversations").length());
        assertEquals(1, new JSONObject(aiDb.listMessages("aic_test_1", 50)).getJSONArray("messages").length());

        // 2. Consent-gated memory (separate from conversations)
        JSONObject noConsent = new JSONObject(aiDb.upsertMemory(new JSONObject()
                .put("id", "mem_1")
                .put("category", "study_goal")
                .put("content", "رتبه زیر ۵۰۰ کنکور تجربی")
                .put("consentGranted", false)
                .toString()));
        assertFalse(noConsent.getBoolean("ok"));
        assertEquals("CONSENT_REQUIRED", noConsent.getString("code"));

        JSONObject secretMem = new JSONObject(aiDb.upsertMemory(new JSONObject()
                .put("id", "mem_sec")
                .put("category", "study_goal")
                .put("memoryKey", "openai_api_key")
                .put("content", "something")
                .put("consentGranted", true)
                .toString()));
        assertFalse(secretMem.getBoolean("ok"));

        JSONObject okMem = new JSONObject(aiDb.upsertMemory(new JSONObject()
                .put("id", "mem_1")
                .put("category", "study_goal")
                .put("memoryKey", "target_rank")
                .put("content", "هدف قبولی پزشکی")
                .put("consentGranted", true)
                .toString()));
        assertTrue(okMem.getBoolean("ok"));
        assertEquals(1, new JSONObject(aiDb.listMemories("", true)).getJSONArray("memories").length());

        // 3. Plan batches & undo metadata
        JSONObject batchRes = new JSONObject(aiDb.savePlanBatch(new JSONObject()
                .put("id", "aip_1")
                .put("conversationId", "aic_test_1")
                .put("title", "برنامه شنبه")
                .put("status", "proposed")
                .put("proposedTasks", new JSONArray().put(new JSONObject().put("title", "فیزیک").put("date", "2026-12-19")))
                .toString()));
        assertTrue(batchRes.getBoolean("ok"));
        assertTrue(new JSONObject(aiDb.updatePlanBatchStatus("aip_1", "applied", "[\"t_1\"]", "[]")).getBoolean("ok"));
        assertTrue(new JSONObject(aiDb.updatePlanBatchStatus("aip_1", "undone", null, null)).getBoolean("ok"));
        JSONArray batches = new JSONObject(aiDb.listPlanBatches(10)).getJSONArray("batches");
        assertEquals("undone", batches.getJSONObject(0).getString("status"));

        // 4. Preferences reject sensitive keys and secrets
        assertFalse(new JSONObject(aiDb.setPreference("api_key", "\"abc\"")).getBoolean("ok"));
        assertFalse(new JSONObject(aiDb.setPreference("note", "\"AIzaSyD12345678901234567890123456\"")).getBoolean("ok"));
        assertTrue(new JSONObject(aiDb.setPreference("preferred_tone", "\"concise\"")).getBoolean("ok"));
        assertTrue(new JSONObject(aiDb.getPreference("preferred_tone")).getBoolean("found"));

        // 5. Purge cascades messages & keeps memory separate
        assertTrue(new JSONObject(aiDb.purgeConversation("aic_test_1")).getBoolean("ok"));
        assertEquals(0, new JSONObject(aiDb.listMessages("aic_test_1", 50)).getJSONArray("messages").length());
        assertEquals(1, new JSONObject(aiDb.listMemories("", true)).getJSONArray("memories").length());

        // 6. Main sts_v5_db completely unaffected by AI database operations
        assertEquals(mainLenBefore, mainDb.getKv(SmartTestDatabase.PRIMARY_DB_KEY).length());
        assertNotEquals("smart_test_sheet.db", SmartAiDatabase.DB_NAME);

        // 7. Wipe all AI data cleanly
        assertTrue(new JSONObject(aiDb.deleteAllAiData()).getBoolean("ok"));
        JSONObject statusAfter = new JSONObject(aiDb.getStatusJson());
        assertEquals(0, statusAfter.getLong("conversations"));
        assertEquals(0, statusAfter.getLong("messages"));
        assertEquals(0, statusAfter.getLong("memories"));
        assertEquals(0, statusAfter.getLong("planBatches"));
        assertEquals(0, statusAfter.getLong("preferences"));
    }

    @Test
    public void secureAiKeyStore_encryptsKeysAndNeverLeaksPlaintext() throws Exception {
        String fakeKey = "sk-test-vault-9876543210-ABCD";
        JSONObject stored = new JSONObject(SecureAiKeyStore.storeApiKey(context, "openai", fakeKey));
        assertTrue(stored.getBoolean("ok"));
        assertTrue(stored.getBoolean("hasKey"));
        assertEquals("••••ABCD", stored.getString("keyHint"));
        assertFalse("Returned status must never contain raw key", stored.toString().contains(fakeKey));

        // Raw prefs XML must NEVER contain plaintext key
        SharedPreferences prefs = context.getSharedPreferences("sts_secure_ai_keys_prefs", Context.MODE_PRIVATE);
        for (Map.Entry<String, ?> entry : prefs.getAll().entrySet()) {
            assertFalse("Encrypted prefs leaked plaintext key!", String.valueOf(entry.getValue()).contains(fakeKey));
        }

        // Metadata APIs expose only masked hint
        JSONObject status = new JSONObject(SecureAiKeyStore.getKeyStatusJson(context, "openai"));
        assertTrue(status.getBoolean("hasKey"));
        assertFalse(status.toString().contains(fakeKey));

        // Listed providers also never leak plaintext
        JSONObject list = new JSONObject(SecureAiKeyStore.listConfiguredProvidersJson(context));
        assertFalse(list.toString().contains(fakeKey));
        assertEquals(1, list.getJSONArray("providers").length());

        // Validation rejects bad provider/key
        assertFalse(new JSONObject(SecureAiKeyStore.storeApiKey(context, "BAD PROVIDER!", fakeKey)).getBoolean("ok"));
        assertFalse(new JSONObject(SecureAiKeyStore.storeApiKey(context, "openai", "short")).getBoolean("ok"));
        assertFalse(new JSONObject(SecureAiKeyStore.storeApiKey(context, "openai", "has space key123")).getBoolean("ok"));

        // Delete removes key & metadata cleanly
        assertTrue(new JSONObject(SecureAiKeyStore.deleteApiKey(context, "openai")).getBoolean("ok"));
        assertFalse(new JSONObject(SecureAiKeyStore.getKeyStatusJson(context, "openai")).getBoolean("hasKey"));
    }

    @Test
    public void jsBridgeAndRouter_exposeZeroRawApiKeyGetters() {
        // Verify MainActivity.AndroidBridge has NO @JavascriptInterface method returning a raw AI API key
        Class<?> bridgeClass = null;
        for (Class<?> inner : MainActivity.class.getDeclaredClasses()) {
            if ("AndroidBridge".equals(inner.getSimpleName())) {
                bridgeClass = inner;
                break;
            }
        }
        assertNotNull("MainActivity.AndroidBridge must exist", bridgeClass);
        for (Method m : bridgeClass.getDeclaredMethods()) {
            if (m.isAnnotationPresent(JavascriptInterface.class)) {
                String name = m.getName().toLowerCase();
                assertFalse("AndroidBridge must NOT expose raw key getter: " + m.getName(),
                        name.contains("aikeyget") || name.contains("readapikey") || name.contains("getrawapikey"));
            }
        }
        for (Method m : AiBridgeRouter.class.getDeclaredMethods()) {
            String name = m.getName().toLowerCase();
            assertFalse("AiBridgeRouter must NOT expose raw key getter: " + m.getName(),
                    name.contains("getapikey") && !name.contains("status"));
        }
    }

    @Test
    public void aiDatabase_persistsLargeLearningPreferencesAboveLegacy16KbCap() throws Exception {
        JSONArray largeQuizHistory = new JSONArray();
        for (int i = 0; i < 260; i++) {
            largeQuizHistory.put(new JSONObject()
                    .put("id", "quiz_" + i)
                    .put("title", "آزمون تمرینی زیست و فیزیک شماره " + i)
                    .put("totalQuestions", 10)
                    .put("answeredCount", 9)
                    .put("elapsedSec", 240));
        }
        String payload = largeQuizHistory.toString();
        assertTrue("Test payload must exceed legacy 16_384 cap", payload.length() > 16_384);
        JSONObject setRes = new JSONObject(aiDb.setPreference("ai_quiz_history_v1", payload));
        assertTrue(setRes.getBoolean("ok"));
        JSONObject getRes = new JSONObject(aiDb.getPreference("ai_quiz_history_v1"));
        assertTrue(getRes.getBoolean("found"));
        assertEquals(payload, getRes.getString("valueJson"));
    }
}
