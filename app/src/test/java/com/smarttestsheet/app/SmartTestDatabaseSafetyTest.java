package com.smarttestsheet.app;

import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;

import androidx.test.core.app.ApplicationProvider;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.Assert.*;

/**
 * Phase 2A regression tests for SmartTestDatabase safety, CursorWindow chunked reads,
 * cache load failure isolation, two-phase independent last_good backup, and recovery.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class SmartTestDatabaseSafetyTest {

    private Context context;
    private String dbName;
    private String prefsName;
    private SmartTestDatabase helper;

    @Before
    public void setUp() {
        context = ApplicationProvider.getApplicationContext();
        String suffix = UUID.randomUUID().toString().replace("-", "");
        dbName = "test_sts_safety_" + suffix + ".db";
        prefsName = "test_sts_prefs_" + suffix;
        helper = SmartTestDatabase.createForTests(context, dbName, prefsName);
    }

    @After
    public void tearDown() {
        try {
            helper.setTestFaultHooks(null);
            helper.close();
        } catch (Exception ignored) {
        }
        try {
            context.deleteDatabase(dbName);
        } catch (Exception ignored) {
        }
        try {
            context.getSharedPreferences(prefsName, Context.MODE_PRIVATE).edit().clear().commit();
        } catch (Exception ignored) {
        }
    }

    private SharedPreferences prefs() {
        return context.getSharedPreferences(prefsName, Context.MODE_PRIVATE);
    }

    private static JSONObject makeDb(long updatedAt, int taskCount, int sessionCount) throws Exception {
        JSONObject meta = new JSONObject();
        if (updatedAt > 0L) meta.put("updatedAt", updatedAt);
        meta.put("taskDeletions", new JSONObject());
        meta.put("sessionDeletions", new JSONObject());

        JSONArray tasks = new JSONArray();
        for (int i = 0; i < taskCount; i++) {
            tasks.put(new JSONObject()
                    .put("id", 1000L + i)
                    .put("kind", "day")
                    .put("date", "2026-12-15")
                    .put("title", "تسک " + i)
                    .put("done", false));
        }
        JSONArray sessions = new JSONArray();
        for (int i = 0; i < sessionCount; i++) {
            sessions.put(new JSONObject()
                    .put("id", "ses_" + i)
                    .put("startTs", 1700000000000L + (i * 60000L))
                    .put("durationSec", 1800)
                    .put("catId", 1)
                    .put("taskId", 1000L));
        }
        return new JSONObject()
                .put("version", 5)
                .put("meta", meta)
                .put("settings", new JSONObject().put("theme", "midnight").put("dailyGoalHours", 6))
                .put("profile", new JSONObject().put("displayName", "پارسا").put("registered", taskCount > 0))
                .put("categories", new JSONArray())
                .put("tasks", tasks)
                .put("sessions", sessions)
                .put("exams", new JSONArray())
                .put("cards", new JSONArray())
                .put("notes", new JSONArray());
    }

    private static void insertRawAppKv(SQLiteDatabase db, String key, String value, long updatedAt) {
        ContentValues cv = new ContentValues();
        cv.put("k", key);
        cv.put("v", value);
        cv.put("updated_at", updatedAt);
        db.insertWithOnConflict("app_kv", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
    }

    @Test
    public void scenario01_validCurrentDbAndValidLastGood_andNoOpWriteAvoided() throws Exception {
        String v1 = makeDb(1000L, 2, 1).toString();
        assertTrue(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, v1));
        assertEquals(SmartTestDatabase.CacheLoadState.LOADED, helper.getLoadStateForTests());
        assertEquals(v1, helper.getKv(SmartTestDatabase.PRIMARY_DB_KEY));
        assertEquals(v1, helper.getKv(SmartTestDatabase.LAST_GOOD_DB_KEY));

        // Identical write must short-circuit without failing or altering state
        AtomicInteger primaryWrites = new AtomicInteger(0);
        helper.setTestFaultHooks(new SmartTestDatabase.TestFaultHooks() {
            @Override
            public boolean forcePrimaryWriteFailure(String key) {
                primaryWrites.incrementAndGet();
                return true;
            }
        });
        assertTrue("Identical value should short-circuit before hitting SQLite",
                helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, v1));
        assertEquals(0, primaryWrites.get());
    }

    @Test
    public void scenario02_corruptedCurrentDbRecoversFromValidLastGoodOnRestart() throws Exception {
        String valid = makeDb(2000L, 3, 2).toString();
        assertTrue(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, valid));
        helper.flush();
        helper.close();

        // Corrupt primary row directly on disk in SQLite AND in mirrorPrefs, keeping valid last_good
        SmartTestDatabase rawAccess = SmartTestDatabase.createForTests(context, dbName, prefsName);
        SQLiteDatabase rawDb = rawAccess.getWritableDatabase();
        insertRawAppKv(rawDb, SmartTestDatabase.PRIMARY_DB_KEY, "{CORRUPT_TRUNCATED", 3000L);
        rawAccess.close();
        prefs().edit().putString(SmartTestDatabase.PRIMARY_DB_KEY, "{}").commit();

        // Fresh restart instance must recover primary DB from last_good in getKv and getAllKvJson
        SmartTestDatabase restarted = SmartTestDatabase.createForTests(context, dbName, prefsName);
        try {
            assertEquals(valid, restarted.getKv(SmartTestDatabase.PRIMARY_DB_KEY));
            JSONObject all = new JSONObject(restarted.getAllKvJson());
            assertEquals(valid, all.getString(SmartTestDatabase.PRIMARY_DB_KEY));
            assertFalse("getAllKvJson must not leak last_good key", all.has(SmartTestDatabase.LAST_GOOD_DB_KEY));
        } finally {
            restarted.close();
        }
    }

    @Test
    public void scenario02b_missingPrimaryRowRecoversFromLastGoodButExplicitRemoveDoesNot() throws Exception {
        String valid = makeDb(2500L, 2, 1).toString();
        assertTrue(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, valid));
        helper.flush();
        helper.close();

        // Simulate missing primary row on disk while last_good survived
        SmartTestDatabase rawAccess = SmartTestDatabase.createForTests(context, dbName, prefsName);
        rawAccess.getWritableDatabase().delete("app_kv", "k = ?", new String[]{SmartTestDatabase.PRIMARY_DB_KEY});
        rawAccess.close();
        prefs().edit().remove(SmartTestDatabase.PRIMARY_DB_KEY).commit();

        SmartTestDatabase restarted = SmartTestDatabase.createForTests(context, dbName, prefsName);
        try {
            assertEquals(valid, restarted.getKv(SmartTestDatabase.PRIMARY_DB_KEY));
            JSONObject all = new JSONObject(restarted.getAllKvJson());
            assertEquals(valid, all.getString(SmartTestDatabase.PRIMARY_DB_KEY));

            // Explicit removeKv must clear primary AND last_good without resurrecting stale data
            restarted.removeKv(SmartTestDatabase.PRIMARY_DB_KEY);
            assertNull(restarted.getKv(SmartTestDatabase.PRIMARY_DB_KEY));
            assertNull(restarted.getKv(SmartTestDatabase.LAST_GOOD_DB_KEY));
        } finally {
            restarted.close();
        }
    }

    @Test
    public void scenario03_invalidNewWritesAndEmptyShellOverwriteAreRejected() throws Exception {
        String populated = makeDb(5000L, 3, 2).toString();
        assertTrue(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, populated));

        // Corrupt JSON, empty object, wrong field types, single-key shell
        assertFalse(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, "{TRUNCATED"));
        assertFalse(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, "{}"));
        assertFalse(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, "{\"version\":5}"));
        assertFalse(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, "{\"tasks\":\"oops\",\"sessions\":[]}"));
        assertFalse(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, "{\"meta\":123,\"tasks\":[]}"));

        // Unintended timestamp-less blank shell replacing populated DB must be rejected
        String blankShell = makeDb(0L, 0, 0).toString();
        assertFalse(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, blankShell));

        assertEquals(populated, helper.getKv(SmartTestDatabase.PRIMARY_DB_KEY));
        assertEquals(populated, helper.getKv(SmartTestDatabase.LAST_GOOD_DB_KEY));
    }

    @Test
    public void scenario04_sqliteReadFailureDoesNotMarkCacheLoadedAndBlocksWrites() throws Exception {
        String existing = makeDb(4000L, 2, 1).toString();
        assertTrue(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, existing));
        helper.flush();
        helper.close();

        SmartTestDatabase failing = SmartTestDatabase.createForTests(context, dbName, prefsName);
        try {
            failing.setTestFaultHooks(new SmartTestDatabase.TestFaultHooks() {
                @Override
                public void beforeQueryAppKv() {
                    throw new RuntimeException("Simulated SQLite I/O read failure");
                }
            });

            // Read attempt fails -> cacheLoaded MUST stay false, state FAILED, error logged/recorded
            assertEquals(existing, failing.getKv(SmartTestDatabase.PRIMARY_DB_KEY)); // mirror preserves valid read
            assertFalse(failing.isCacheLoadedForTests());
            assertEquals(SmartTestDatabase.CacheLoadState.FAILED, failing.getLoadStateForTests());
            assertNotNull(failing.getLastLoadErrorForTests());

            // Subsequent writes, removes, and clearAll MUST refuse to overwrite unread SQLite rows
            String newer = makeDb(9000L, 1, 0).toString();
            assertFalse(failing.putKv(SmartTestDatabase.PRIMARY_DB_KEY, newer));
            assertFalse(failing.putKv("custom_key", "should_not_write"));
            failing.removeKv(SmartTestDatabase.PRIMARY_DB_KEY);
            failing.clearAll();

            // Clear transient error and verify unread SQLite row is completely intact
            failing.setTestFaultHooks(null);
            assertEquals(existing, failing.getKv(SmartTestDatabase.PRIMARY_DB_KEY));
            assertTrue(failing.isCacheLoadedForTests());
            assertEquals(SmartTestDatabase.CacheLoadState.LOADED, failing.getLoadStateForTests());
            assertNull(failing.getLastLoadErrorForTests());
        } finally {
            failing.close();
        }
    }

    @Test
    public void scenario05_partialCacheLoadFailurePreservesUnreadRowsAndRecoversOnRetry() throws Exception {
        String primary = makeDb(6000L, 2, 1).toString();
        assertTrue(helper.putKv("pref_alpha", "keep_me_safe"));
        assertTrue(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, primary));
        helper.flush();
        helper.close();

        // Remove mirrorPrefs copy of pref_alpha to verify it wasn't lost when SQLite failed halfway
        prefs().edit().remove("pref_alpha").commit();

        SmartTestDatabase partial = SmartTestDatabase.createForTests(context, dbName, prefsName);
        try {
            partial.setTestFaultHooks(new SmartTestDatabase.TestFaultHooks() {
                @Override
                public void onReadRow(String key, int index) {
                    if (index >= 1) {
                        throw new RuntimeException("Simulated partial Cursor read failure at row " + index);
                    }
                }
            });

            partial.getAllKvJson();
            assertFalse(partial.isCacheLoadedForTests());
            assertEquals(SmartTestDatabase.CacheLoadState.FAILED, partial.getLoadStateForTests());
            assertFalse(partial.putKv("pref_alpha", "CORRUPTED_OVERWRITE"));

            // Transient fault resolved -> retry loads ALL rows cleanly
            partial.setTestFaultHooks(null);
            assertEquals("keep_me_safe", partial.getKv("pref_alpha"));
            assertEquals(primary, partial.getKv(SmartTestDatabase.PRIMARY_DB_KEY));
            assertTrue(partial.isCacheLoadedForTests());
            assertEquals(SmartTestDatabase.CacheLoadState.LOADED, partial.getLoadStateForTests());
        } finally {
            partial.close();
        }
    }

    @Test
    public void scenario06_emptyDatabaseIsDistinguishedFromReadFailure() throws Exception {
        // Fresh DB with 0 rows succeeds cleanly and marks LOADED
        assertNull(helper.getKv(SmartTestDatabase.PRIMARY_DB_KEY));
        assertTrue(helper.isCacheLoadedForTests());
        assertEquals(SmartTestDatabase.CacheLoadState.LOADED, helper.getLoadStateForTests());
        assertNull(helper.getLastLoadErrorForTests());

        // Writing first valid DB succeeds
        String first = makeDb(1000L, 1, 0).toString();
        assertTrue(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, first));
        assertEquals(first, helper.getKv(SmartTestDatabase.PRIMARY_DB_KEY));
    }

    @Test
    public void scenario07_largeDatabaseValueWithPersianAndEmojiUsesChunkedReadAndSkipsPrefsBloat() throws Exception {
        StringBuilder noteText = new StringBuilder();
        String chunk = "مطالعه زیست‌شناسی و فیزیک کنکور 🎯📘✨ ";
        while (noteText.length() < SmartTestDatabase.MAX_MIRROR_PREFS_CHARS + 120_000) {
            noteText.append(chunk);
        }
        JSONObject largeDb = makeDb(7000L, 1, 1);
        largeDb.getJSONArray("notes").put(new JSONObject()
                .put("id", "note_large_1")
                .put("subjectId", 1)
                .put("title", "جزوه بسیار بزرگ")
                .put("description", noteText.toString())
                .put("createdAt", 7000L)
                .put("updatedAt", 7000L));
        String largeJson = largeDb.toString();
        assertTrue(largeJson.length() > SmartTestDatabase.MAX_MIRROR_PREFS_CHARS);

        assertTrue(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, largeJson));
        assertFalse("Oversized DB must NOT bloat SharedPreferences XML",
                prefs().contains(SmartTestDatabase.PRIMARY_DB_KEY));
        helper.flush();
        helper.close();

        // Restart and force chunked SQLite read path
        SmartTestDatabase restarted = SmartTestDatabase.createForTests(context, dbName, prefsName);
        try {
            restarted.setTestFaultHooks(new SmartTestDatabase.TestFaultHooks() {
                @Override
                public boolean forceDirectReadOverflow(String key) {
                    return true;
                }
            });
            String loaded = restarted.getKv(SmartTestDatabase.PRIMARY_DB_KEY);
            assertEquals(largeJson, loaded);
            assertEquals(largeJson, restarted.getKv(SmartTestDatabase.LAST_GOOD_DB_KEY));
            assertTrue(restarted.isCacheLoadedForTests());
        } finally {
            restarted.close();
        }
    }

    @Test
    public void scenario08And09_interruptedWriteKeepsIndependentLastGoodAndRecovers() throws Exception {
        String v1 = makeDb(1000L, 2, 1).toString();
        String v2 = makeDb(2000L, 3, 2).toString();
        String v3 = makeDb(3000L, 4, 3).toString();
        assertTrue(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, v1));

        // Phase 1 failure (primary write interrupted): neither primary nor last_good changes
        helper.setTestFaultHooks(new SmartTestDatabase.TestFaultHooks() {
            @Override
            public boolean forcePrimaryWriteFailure(String key) {
                return true;
            }
        });
        assertFalse(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, v2));
        assertEquals(v1, helper.getKv(SmartTestDatabase.PRIMARY_DB_KEY));
        assertEquals(v1, helper.getKv(SmartTestDatabase.LAST_GOOD_DB_KEY));

        // Phase 2 failure (primary commits v2, last_good promotion interrupted): primary=v2, last_good remains independently valid v1
        helper.setTestFaultHooks(new SmartTestDatabase.TestFaultHooks() {
            @Override
            public boolean forceLastGoodWriteFailure() {
                return true;
            }
        });
        assertTrue(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, v2));
        assertEquals(v2, helper.getKv(SmartTestDatabase.PRIMARY_DB_KEY));
        assertEquals(v1, helper.getKv(SmartTestDatabase.LAST_GOOD_DB_KEY));

        // Older snapshot must NOT downgrade last_good either
        String olderTs = makeDb(500L, 1, 0).toString();
        helper.setTestFaultHooks(null);
        assertTrue(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, olderTs));
        assertEquals("last_good must never downgrade to an older timestamp",
                v1, helper.getKv(SmartTestDatabase.LAST_GOOD_DB_KEY));

        // Subsequent newer valid write succeeds and promotes last_good cleanly
        assertTrue(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, v3));
        assertEquals(v3, helper.getKv(SmartTestDatabase.PRIMARY_DB_KEY));
        assertEquals(v3, helper.getKv(SmartTestDatabase.LAST_GOOD_DB_KEY));
    }

    @Test
    public void scenario10_legacyDatabaseCompatibility() throws Exception {
        // Legacy keys without sts_v5_db must load & persist cleanly
        String legacyCats = "[{\"id\":1,\"n\":\"ریاضی\",\"c\":\"#3b82f6\"}]";
        assertTrue(helper.putKv("sts_cat_v1", legacyCats));
        assertEquals(legacyCats, helper.getKv("sts_cat_v1"));

        // Non-destructive v4 -> v5 schema check preserves existing app_kv and flashcards
        SQLiteDatabase db = helper.getWritableDatabase();
        helper.onUpgrade(db, 4, 5);
        try (Cursor c = db.rawQuery("SELECT v FROM app_kv WHERE k = ?", new String[]{"sts_cat_v1"})) {
            assertTrue(c.moveToFirst());
            assertEquals(legacyCats, c.getString(0));
        }
    }

    @Test
    public void scenario11_legitimateDeletionOfAllTasksAndSessionsSucceeds() throws Exception {
        String populated = makeDb(10000L, 5, 4).toString();
        assertTrue(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, populated));

        // User legitimately deletes all tasks and all sessions (advancing updatedAt + tombstones)
        JSONObject deletedAll = makeDb(11000L, 0, 0);
        deletedAll.getJSONObject("meta").getJSONObject("taskDeletions").put("1000", 11000L);
        deletedAll.getJSONObject("meta").getJSONObject("sessionDeletions").put("ses_0", 11000L);
        String deletedJson = deletedAll.toString();

        assertTrue(helper.putKv(SmartTestDatabase.PRIMARY_DB_KEY, deletedJson));
        assertEquals(deletedJson, helper.getKv(SmartTestDatabase.PRIMARY_DB_KEY));
        assertEquals(deletedJson, helper.getKv(SmartTestDatabase.LAST_GOOD_DB_KEY));

        helper.flush();
        try (Cursor tc = helper.getReadableDatabase().rawQuery("SELECT COUNT(*) FROM tasks", null)) {
            assertTrue(tc.moveToFirst());
            assertEquals(0, tc.getInt(0));
        }
        try (Cursor sc = helper.getReadableDatabase().rawQuery("SELECT COUNT(*) FROM study_sessions", null)) {
            assertTrue(sc.moveToFirst());
            assertEquals(0, sc.getInt(0));
        }
    }
}
