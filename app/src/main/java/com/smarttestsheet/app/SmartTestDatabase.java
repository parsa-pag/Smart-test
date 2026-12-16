package com.smarttestsheet.app;

import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.DatabaseUtils;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

public class SmartTestDatabase extends SQLiteOpenHelper {
    private static final String TAG = "SmartTestDatabase";
    private static final String DB_NAME = "smart_test_sheet.db";
    private static final int DB_VERSION = 6;
    private static final String BACKUP_PREFS = "sts_kv_mirror_prefs";
    static final String PRIMARY_DB_KEY = "sts_v5_db";
    static final String LAST_GOOD_DB_KEY = "sts_v5_db_last_good";

    // Keep direct Cursor reads well below Android's ~2MB CursorWindow limit even for 4-byte UTF-8
    static final int DIRECT_READ_MAX_CHARS = 256 * 1024;
    // Chunked substr() reads stay under ~256KB even if every character is a 4-byte emoji
    static final int CHUNK_READ_CODEPOINTS = 65536;
    private static final int MAX_CHUNK_ITERATIONS = 4096;
    // Avoid bloating SharedPreferences XML heap with multi-megabyte JSON snapshots
    static final int MAX_MIRROR_PREFS_CHARS = 512 * 1024;

    private static final String[] DB_ARRAY_KEYS = {
            "categories", "tasks", "sessions", "studyAdjustments",
            "exams", "cards", "flashcards", "notes"
    };
    private static final String[] DB_OBJECT_KEYS = {
            "meta", "settings", "profile", "legacyLog",
            "activeExam", "ui", "communityCache"
    };

    enum CacheLoadState {
        UNLOADED,
        LOADED,
        FAILED
    }

    /** Optional fault-injection seam for Robolectric unit tests (null in production). */
    interface TestFaultHooks {
        default void beforeQueryAppKv() {}
        default void onReadRow(String key, int index) {}
        default boolean forceDirectReadOverflow(String key) { return false; }
        default boolean forcePrimaryWriteFailure(String key) { return false; }
        default boolean forceLastGoodWriteFailure() { return false; }
    }

    private static SmartTestDatabase instance;
    private final Context appContext;
    private final SharedPreferences mirrorPrefs;
    private final ExecutorService dbExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "sts-sqlite-worker");
        t.setDaemon(true);
        return t;
    });
    private final Object dbLock = new Object();
    private final ConcurrentHashMap<String, String> kvCache = new ConcurrentHashMap<>();
    private final AtomicReference<String> pendingV5Payload = new AtomicReference<>(null);
    private final AtomicBoolean v5SyncScheduled = new AtomicBoolean(false);
    private volatile boolean cacheLoaded = false;
    private volatile CacheLoadState loadState = CacheLoadState.UNLOADED;
    private volatile String lastLoadError = null;
    private volatile boolean primaryExplicitlyRemoved = false;
    private volatile TestFaultHooks testHooks = null;

    public static synchronized SmartTestDatabase getInstance(Context context) {
        if (instance == null) {
            instance = new SmartTestDatabase(context.getApplicationContext());
        }
        return instance;
    }

    /** Isolated helper factory for unit tests without replacing the app singleton. */
    static SmartTestDatabase createForTests(Context context, String dbName, String prefsName) {
        return new SmartTestDatabase(context.getApplicationContext(), dbName, prefsName);
    }

    void setTestFaultHooks(TestFaultHooks hooks) {
        this.testHooks = hooks;
    }

    boolean isCacheLoadedForTests() {
        return cacheLoaded;
    }

    CacheLoadState getLoadStateForTests() {
        return loadState;
    }

    String getLastLoadErrorForTests() {
        return lastLoadError;
    }

    private SmartTestDatabase(Context context) {
        this(context, DB_NAME, BACKUP_PREFS);
    }

    private SmartTestDatabase(Context context, String dbName, String prefsName) {
        super(context, dbName, null, DB_VERSION);
        this.appContext = context.getApplicationContext();
        this.mirrorPrefs = this.appContext.getSharedPreferences(prefsName, Context.MODE_PRIVATE);
    }

    @Override
    public void onConfigure(SQLiteDatabase db) {
        super.onConfigure(db);
        db.enableWriteAheadLogging();
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL(
                "CREATE TABLE IF NOT EXISTS app_kv (" +
                        "k TEXT PRIMARY KEY, " +
                        "v TEXT NOT NULL, " +
                        "updated_at INTEGER NOT NULL)"
        );

        db.execSQL(
                "CREATE TABLE IF NOT EXISTS categories (" +
                        "id INTEGER PRIMARY KEY, " +
                        "name TEXT NOT NULL, " +
                        "color TEXT NOT NULL)"
        );

        db.execSQL(
                "CREATE TABLE IF NOT EXISTS exam_history (" +
                        "id TEXT PRIMARY KEY, " +
                        "category_id INTEGER NOT NULL DEFAULT 0, " +
                        "title TEXT, " +
                        "question_count INTEGER NOT NULL DEFAULT 0, " +
                        "start_number INTEGER NOT NULL DEFAULT 1, " +
                        "correct_count INTEGER NOT NULL DEFAULT 0, " +
                        "wrong_count INTEGER NOT NULL DEFAULT 0, " +
                        "blank_count INTEGER NOT NULL DEFAULT 0, " +
                        "percent REAL NOT NULL DEFAULT 0, " +
                        "avg_q_time REAL NOT NULL DEFAULT 0, " +
                        "reasons_json TEXT, " +
                        "timestamp INTEGER NOT NULL)"
        );

        db.execSQL(
                "CREATE TABLE IF NOT EXISTS hard_questions (" +
                        "exam_id TEXT NOT NULL, " +
                        "question_num INTEGER NOT NULL, " +
                        "level TEXT NOT NULL, " +
                        "note TEXT, " +
                        "user_ans INTEGER NOT NULL DEFAULT 0, " +
                        "key_ans INTEGER NOT NULL DEFAULT 0, " +
                        "rev_box INTEGER NOT NULL DEFAULT 0, " +
                        "next_review INTEGER NOT NULL DEFAULT 0, " +
                        "graduated INTEGER NOT NULL DEFAULT 0, " +
                        "PRIMARY KEY (exam_id, question_num))"
        );

        db.execSQL(
                "CREATE TABLE IF NOT EXISTS tasks (" +
                        "id INTEGER PRIMARY KEY, " +
                        "kind TEXT, " +
                        "date_key TEXT, " +
                        "title TEXT NOT NULL, " +
                        "description TEXT, " +
                        "mode TEXT, " +
                        "activity_type TEXT, " +
                        "category_id INTEGER NOT NULL DEFAULT 0, " +
                        "test_count INTEGER NOT NULL DEFAULT 0, " +
                        "repeat_weekly INTEGER NOT NULL DEFAULT 0, " +
                        "from_time TEXT, " +
                        "to_time TEXT, " +
                        "done INTEGER NOT NULL DEFAULT 0, " +
                        "done_day TEXT, " +
                        "spent_seconds INTEGER NOT NULL DEFAULT 0, " +
                        "exclude_from_stats INTEGER NOT NULL DEFAULT 0, " +
                        "exclude_from_study_time INTEGER NOT NULL DEFAULT 0)"
        );

        db.execSQL(
                "CREATE TABLE IF NOT EXISTS study_sessions (" +
                        "started_at INTEGER PRIMARY KEY, " +
                        "duration_seconds INTEGER NOT NULL DEFAULT 0, " +
                        "category_id INTEGER NOT NULL DEFAULT 0, " +
                        "task_id INTEGER NOT NULL DEFAULT 0)"
        );

        db.execSQL(
                "CREATE TABLE IF NOT EXISTS flashcards (" +
                        "id INTEGER PRIMARY KEY, " +
                        "front_text TEXT NOT NULL, " +
                        "back_text TEXT NOT NULL, " +
                        "category_id INTEGER NOT NULL DEFAULT 0, " +
                        "box INTEGER NOT NULL DEFAULT 0, " +
                        "next_review INTEGER NOT NULL DEFAULT 0, " +
                        "front_image_ref TEXT NOT NULL DEFAULT '', " +
                        "back_image_ref TEXT NOT NULL DEFAULT '', " +
                        "updated_at INTEGER NOT NULL DEFAULT 0)"
        );

        db.execSQL(
                "CREATE TABLE IF NOT EXISTS notes (" +
                        "id TEXT PRIMARY KEY, " +
                        "subject_id INTEGER NOT NULL DEFAULT 0, " +
                        "title TEXT NOT NULL, " +
                        "description TEXT NOT NULL DEFAULT '', " +
                        "answer TEXT NOT NULL DEFAULT '', " +
                        "importance TEXT NOT NULL DEFAULT 'normal', " +
                        "difficulty TEXT NOT NULL DEFAULT 'easy', " +
                        "is_pinned INTEGER NOT NULL DEFAULT 0, " +
                        "image_ref TEXT NOT NULL DEFAULT '', " +
                        "created_at INTEGER NOT NULL DEFAULT 0, " +
                        "updated_at INTEGER NOT NULL DEFAULT 0)"
        );

        db.execSQL(
                "CREATE TABLE IF NOT EXISTS exam_details (" +
                        "exam_id TEXT PRIMARY KEY, " +
                        "schema_version INTEGER NOT NULL DEFAULT 1, " +
                        "details_json TEXT NOT NULL, " +
                        "key_complete INTEGER NOT NULL DEFAULT 0, " +
                        "question_count INTEGER NOT NULL DEFAULT 0, " +
                        "captured_at INTEGER NOT NULL DEFAULT 0, " +
                        "updated_at INTEGER NOT NULL DEFAULT 0)"
        );
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        onCreate(db);
        if (oldVersion < 2) {
            try {
                db.execSQL("ALTER TABLE flashcards ADD COLUMN category_id INTEGER NOT NULL DEFAULT 0");
            } catch (Exception e) {
                Log.w(TAG, "onUpgrade v2 flashcards.category_id failed", e);
            }
        }
        if (oldVersion < 4) {
            ensureColumnExists(db, "tasks", "exclude_from_stats", "INTEGER NOT NULL DEFAULT 0");
            ensureColumnExists(db, "tasks", "exclude_from_study_time", "INTEGER NOT NULL DEFAULT 0");
        }
        if (oldVersion < 5) {
            ensureColumnExists(db, "flashcards", "front_image_ref", "TEXT NOT NULL DEFAULT ''");
            ensureColumnExists(db, "flashcards", "back_image_ref", "TEXT NOT NULL DEFAULT ''");
            ensureColumnExists(db, "flashcards", "updated_at", "INTEGER NOT NULL DEFAULT 0");
        }
        if (oldVersion < 6) {
            db.execSQL(
                    "CREATE TABLE IF NOT EXISTS exam_details (" +
                            "exam_id TEXT PRIMARY KEY, " +
                            "schema_version INTEGER NOT NULL DEFAULT 1, " +
                            "details_json TEXT NOT NULL, " +
                            "key_complete INTEGER NOT NULL DEFAULT 0, " +
                            "question_count INTEGER NOT NULL DEFAULT 0, " +
                            "captured_at INTEGER NOT NULL DEFAULT 0, " +
                            "updated_at INTEGER NOT NULL DEFAULT 0)"
            );
        }
    }

    private static void ensureColumnExists(SQLiteDatabase db, String table, String col, String sqlType) {
        boolean found = false;
        try (Cursor c = db.rawQuery("PRAGMA table_info(" + table + ")", null)) {
            int nameIdx = c.getColumnIndex("name");
            while (c.moveToNext()) {
                if (nameIdx >= 0 && col.equalsIgnoreCase(c.getString(nameIdx))) {
                    found = true;
                    break;
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "PRAGMA table_info failed for " + table, e);
        }
        if (!found) {
            try {
                db.execSQL("ALTER TABLE " + table + " ADD COLUMN " + col + " " + sqlType);
            } catch (Exception e) {
                Log.w(TAG, "ALTER TABLE failed for " + table + "." + col, e);
            }
        }
    }

    private String readKvValueFromSqlite(SQLiteDatabase db, String key, long sqlCodePointLen) {
        if (sqlCodePointLen == 0L) return "";
        TestFaultHooks hooks = this.testHooks;
        boolean skipDirect = sqlCodePointLen > DIRECT_READ_MAX_CHARS
                || (hooks != null && hooks.forceDirectReadOverflow(key));
        if (!skipDirect) {
            try (Cursor vc = db.rawQuery("SELECT v FROM app_kv WHERE k = ?", new String[]{key})) {
                if (!vc.moveToFirst()) {
                    throw new IllegalStateException("Row disappeared while reading key=" + key);
                }
                String v = vc.getString(0);
                if (v == null) {
                    throw new IllegalStateException("Null value returned for non-null key=" + key);
                }
                return v;
            } catch (RuntimeException e) {
                Log.w(TAG, "Direct SQLite read failed for key=" + key + ", falling back to chunked read", e);
            }
        }
        return readKvValueChunked(db, key, sqlCodePointLen);
    }

    private String readKvValueChunked(SQLiteDatabase db, String key, long expectedCodePoints) {
        StringBuilder sb = new StringBuilder(expectedCodePoints > 0 && expectedCodePoints < Integer.MAX_VALUE
                ? (int) Math.min(expectedCodePoints, 8 * 1024 * 1024) : 1024);
        long offset = 1L; // SQLite substr() is 1-indexed by Unicode codepoints
        long readCodePoints = 0L;
        for (int iter = 0; iter < MAX_CHUNK_ITERATIONS; iter++) {
            String chunk = null;
            try (Cursor cc = db.rawQuery(
                    "SELECT substr(v, ?, ?) FROM app_kv WHERE k = ?",
                    new String[]{String.valueOf(offset), String.valueOf(CHUNK_READ_CODEPOINTS), key})) {
                if (!cc.moveToFirst()) {
                    throw new IllegalStateException("Row disappeared during chunked read for key=" + key);
                }
                chunk = cc.getString(0);
            }
            if (chunk == null || chunk.isEmpty()) {
                break;
            }
            int cpCount = chunk.codePointCount(0, chunk.length());
            sb.append(chunk);
            readCodePoints += cpCount;
            offset += cpCount;
            if (expectedCodePoints > 0L && readCodePoints >= expectedCodePoints) {
                break;
            }
            if (cpCount == 0) {
                break;
            }
        }
        if (expectedCodePoints > 0L && readCodePoints < expectedCodePoints) {
            throw new IllegalStateException(
                    "Truncated chunked SQLite read for key=" + key + " got=" + readCodePoints + " expected=" + expectedCodePoints);
        }
        return sb.toString();
    }

    private void ensureCacheLoaded() {
        if (cacheLoaded) return;
        synchronized (dbLock) {
            if (cacheLoaded) return;

            Map<String, String> mirrorMap = new HashMap<>();
            boolean mirrorReadOk = true;
            try {
                Map<String, ?> allPrefs = mirrorPrefs.getAll();
                if (allPrefs != null) {
                    for (Map.Entry<String, ?> entry : allPrefs.entrySet()) {
                        if (entry.getKey() != null && entry.getValue() instanceof String) {
                            mirrorMap.put(entry.getKey(), (String) entry.getValue());
                        }
                    }
                }
            } catch (Exception e) {
                mirrorReadOk = false;
                Log.e(TAG, "Failed to read mirrorPrefs during cache load", e);
            }

            Map<String, String> sqliteMap = new HashMap<>();
            boolean sqliteReadOk = false;
            try {
                TestFaultHooks hooks = this.testHooks;
                if (hooks != null) hooks.beforeQueryAppKv();

                SQLiteDatabase db = getReadableDatabase();
                Map<String, Long> keyLengths = new HashMap<>();
                try (Cursor c = db.rawQuery("SELECT k, length(v) FROM app_kv", null)) {
                    while (c.moveToNext()) {
                        String k = c.getString(0);
                        long len = c.isNull(1) ? -1L : c.getLong(1);
                        if (k != null) {
                            keyLengths.put(k, len);
                        }
                    }
                }

                int idx = 0;
                for (Map.Entry<String, Long> entry : keyLengths.entrySet()) {
                    String k = entry.getKey();
                    if (hooks != null) hooks.onReadRow(k, idx);
                    String v = readKvValueFromSqlite(db, k, entry.getValue());
                    sqliteMap.put(k, v);
                    idx++;
                }
                sqliteReadOk = true;
            } catch (Exception e) {
                sqliteReadOk = false;
                lastLoadError = e.getClass().getSimpleName() + ": " + e.getMessage();
                loadState = CacheLoadState.FAILED;
                Log.e(TAG, "SQLite cache load failed; refusing to mark cacheLoaded=true", e);
            }

            if (!sqliteReadOk) {
                // Preserve any existing valid cache entries; do NOT treat failed/partial read as empty DB
                for (Map.Entry<String, String> me : mirrorMap.entrySet()) {
                    String k = me.getKey();
                    String mv = me.getValue();
                    if (isDbSnapshotKey(k) && !isValidPrimaryDbJson(mv)) continue;
                    kvCache.putIfAbsent(k, mv);
                }
                return;
            }

            // Reconcile mirrorMap and sqliteMap safely without overwriting newer or valid snapshots
            Set<String> allKeys = new HashSet<>();
            allKeys.addAll(mirrorMap.keySet());
            allKeys.addAll(sqliteMap.keySet());

            Map<String, String> reconciled = new HashMap<>();
            Map<String, String> sqliteBackfill = new HashMap<>();
            Map<String, String> mirrorBackfill = new HashMap<>();

            for (String k : allKeys) {
                String mv = mirrorMap.get(k);
                String sv = sqliteMap.get(k);
                String chosen;

                if (isDbSnapshotKey(k)) {
                    boolean mValid = isValidPrimaryDbJson(mv);
                    boolean sValid = isValidPrimaryDbJson(sv);
                    if (mValid && sValid) {
                        long mTs = extractDbUpdatedAt(mv);
                        long sTs = extractDbUpdatedAt(sv);
                        chosen = (mTs > sTs) ? mv : sv;
                    } else if (mValid) {
                        chosen = mv;
                        Log.w(TAG, "Recovering invalid SQLite snapshot for key=" + k + " from mirrorPrefs");
                    } else if (sValid) {
                        chosen = sv;
                    } else {
                        chosen = (sv != null) ? sv : mv;
                    }

                    if (isValidPrimaryDbJson(chosen)) {
                        if (!chosen.equals(sv)) {
                            sqliteBackfill.put(k, chosen);
                        }
                        if (mirrorReadOk && chosen.length() <= MAX_MIRROR_PREFS_CHARS && !chosen.equals(mv)) {
                            mirrorBackfill.put(k, chosen);
                        }
                    }
                } else {
                    chosen = (sv != null) ? sv : mv;
                    if (chosen != null) {
                        if (sv == null) {
                            sqliteBackfill.put(k, chosen);
                        }
                        if (mirrorReadOk && chosen.length() <= MAX_MIRROR_PREFS_CHARS && mv == null) {
                            mirrorBackfill.put(k, chosen);
                        }
                    }
                }

                if (chosen != null) {
                    reconciled.put(k, chosen);
                }
            }

            // Heal corrupt/missing primary DB from valid last_good inside the reconciled snapshot
            String primaryVal = reconciled.get(PRIMARY_DB_KEY);
            String lastGoodVal = reconciled.get(LAST_GOOD_DB_KEY);
            if (((primaryVal == null && !primaryExplicitlyRemoved)
                    || (primaryVal != null && !isValidPrimaryDbJson(primaryVal)))
                    && isValidPrimaryDbJson(lastGoodVal)) {
                Log.w(TAG, "Primary DB missing or invalid at boot; recovering from " + LAST_GOOD_DB_KEY);
                reconciled.put(PRIMARY_DB_KEY, lastGoodVal);
                sqliteBackfill.put(PRIMARY_DB_KEY, lastGoodVal);
                if (mirrorReadOk && lastGoodVal.length() <= MAX_MIRROR_PREFS_CHARS) {
                    mirrorBackfill.put(PRIMARY_DB_KEY, lastGoodVal);
                }
            }

            // Write back ONLY keys that actually need repair/backfill (no unnecessary full DB writes)
            if (!sqliteBackfill.isEmpty()) {
                try {
                    SQLiteDatabase db = getWritableDatabase();
                    long now = System.currentTimeMillis();
                    db.beginTransaction();
                    try {
                        for (Map.Entry<String, String> e : sqliteBackfill.entrySet()) {
                            ContentValues cv = new ContentValues();
                            cv.put("k", e.getKey());
                            cv.put("v", e.getValue());
                            cv.put("updated_at", now);
                            long rowId = db.insertWithOnConflict("app_kv", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                            if (rowId == -1L) {
                                throw new IllegalStateException("Failed to backfill app_kv row for key=" + e.getKey());
                            }
                        }
                        db.setTransactionSuccessful();
                    } finally {
                        db.endTransaction();
                    }
                } catch (Exception e) {
                    Log.w(TAG, "SQLite reconciliation backfill failed", e);
                }
            }

            if (!mirrorBackfill.isEmpty()) {
                try {
                    SharedPreferences.Editor editor = mirrorPrefs.edit();
                    for (Map.Entry<String, String> e : mirrorBackfill.entrySet()) {
                        editor.putString(e.getKey(), e.getValue());
                    }
                    if (!editor.commit()) {
                        Log.w(TAG, "mirrorPrefs reconciliation backfill commit returned false");
                    }
                } catch (Exception e) {
                    Log.w(TAG, "mirrorPrefs reconciliation backfill failed", e);
                }
            }

            kvCache.clear();
            kvCache.putAll(reconciled);
            lastLoadError = null;
            loadState = CacheLoadState.LOADED;
            cacheLoaded = true;
        }
    }

    private static boolean isDbSnapshotKey(String key) {
        return PRIMARY_DB_KEY.equals(key) || LAST_GOOD_DB_KEY.equals(key);
    }

    static long extractDbUpdatedAt(String raw) {
        if (raw == null || raw.isEmpty()) return 0L;
        try {
            JSONObject obj = new JSONObject(raw);
            JSONObject meta = obj.optJSONObject("meta");
            if (meta != null) {
                long ts = meta.optLong("updatedAt", 0L);
                if (ts > 0L) return ts;
            }
            return obj.optLong("updatedAt", 0L);
        } catch (Exception e) {
            return 0L;
        }
    }

    static boolean isValidPrimaryDbJson(String raw) {
        if (raw == null) return false;
        String trimmed = raw.trim();
        if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return false;
        try {
            JSONObject obj = new JSONObject(trimmed);
            if (obj.length() == 0) return false;

            int recognizedKeys = 0;
            for (String k : DB_ARRAY_KEYS) {
                if (obj.has(k) && !obj.isNull(k)) {
                    if (!(obj.get(k) instanceof JSONArray)) return false;
                    recognizedKeys++;
                }
            }
            for (String k : DB_OBJECT_KEYS) {
                if (obj.has(k) && !obj.isNull(k)) {
                    if (!(obj.get(k) instanceof JSONObject)) return false;
                    recognizedKeys++;
                }
            }
            if (obj.has("focus")) {
                if (!obj.isNull("focus") && !(obj.get("focus") instanceof JSONObject)) return false;
                recognizedKeys++;
            }
            if (obj.has("version") && !obj.isNull("version")) {
                if (!(obj.get("version") instanceof Number)) return false;
                recognizedKeys++;
            }
            return recognizedKeys >= 2;
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean hasUserAuthoredRecords(JSONObject obj) {
        for (String k : new String[]{"tasks", "sessions", "exams", "cards", "flashcards", "notes", "categories", "studyAdjustments"}) {
            JSONArray arr = obj.optJSONArray(k);
            if (arr != null && arr.length() > 0) return true;
        }
        JSONObject legacyLog = obj.optJSONObject("legacyLog");
        if (legacyLog != null && legacyLog.length() > 0) return true;
        JSONObject profile = obj.optJSONObject("profile");
        if (profile != null && profile.optBoolean("registered", false)) return true;
        return false;
    }

    private static boolean hasDeletionTombstones(JSONObject obj) {
        JSONObject meta = obj.optJSONObject("meta");
        if (meta == null) return false;
        for (String k : new String[]{"taskDeletions", "sessionDeletions", "noteDeletions", "cardDeletions", "taskSeriesStops"}) {
            JSONObject map = meta.optJSONObject(k);
            if (map != null && map.length() > 0) return true;
        }
        return false;
    }

    private static boolean isUnintendedEmptyOverwrite(String existingRaw, String candidateRaw) {
        if (!isValidPrimaryDbJson(existingRaw) || !isValidPrimaryDbJson(candidateRaw)) return false;
        try {
            JSONObject existing = new JSONObject(existingRaw);
            JSONObject candidate = new JSONObject(candidateRaw);
            long existingTs = extractDbUpdatedAt(existingRaw);
            long candidateTs = extractDbUpdatedAt(candidateRaw);
            // Legitimate deletions always carry a strictly advancing updatedAt or deletion tombstones
            if (candidateTs > 0L && candidateTs >= existingTs) return false;
            if (hasDeletionTombstones(candidate)) return false;
            return existingTs > 0L
                    && candidateTs == 0L
                    && hasUserAuthoredRecords(existing)
                    && !hasUserAuthoredRecords(candidate);
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean shouldPromoteLastGood(String existingLastGood, String newPrimary) {
        if (!isValidPrimaryDbJson(newPrimary)) return false;
        if (!isValidPrimaryDbJson(existingLastGood)) return true;
        if (isUnintendedEmptyOverwrite(existingLastGood, newPrimary)) return false;
        long existingTs = extractDbUpdatedAt(existingLastGood);
        long newTs = extractDbUpdatedAt(newPrimary);
        if (existingTs > 0L && newTs > 0L && newTs < existingTs) {
            return false;
        }
        return true;
    }

    public String getKv(String key) {
        if (key == null || key.isEmpty()) return null;
        ensureCacheLoaded();
        String val = kvCache.get(key);
        if (val == null) {
            try {
                val = mirrorPrefs.getString(key, null);
            } catch (Exception e) {
                Log.w(TAG, "mirrorPrefs fallback read failed for key=" + key, e);
            }
        }
        // Auto-recover from independent last-known-good snapshot if primary DB is missing or invalid
        if (PRIMARY_DB_KEY.equals(key)
                && ((val == null && !primaryExplicitlyRemoved) || (val != null && !isValidPrimaryDbJson(val)))) {
            String backup = kvCache.get(LAST_GOOD_DB_KEY);
            if (backup == null) {
                try {
                    backup = mirrorPrefs.getString(LAST_GOOD_DB_KEY, null);
                } catch (Exception e) {
                    Log.w(TAG, "mirrorPrefs last_good read failed", e);
                }
            }
            if (isValidPrimaryDbJson(backup)) {
                Log.w(TAG, "Returning recovered " + LAST_GOOD_DB_KEY + " for " + PRIMARY_DB_KEY);
                return backup;
            }
        }
        return val;
    }

    public String getAllKvJson() {
        ensureCacheLoaded();
        JSONObject obj = new JSONObject();
        for (Map.Entry<String, String> entry : kvCache.entrySet()) {
            try {
                if (LAST_GOOD_DB_KEY.equals(entry.getKey())) continue;
                String v = PRIMARY_DB_KEY.equals(entry.getKey()) ? getKv(PRIMARY_DB_KEY) : entry.getValue();
                if (v != null) obj.put(entry.getKey(), v);
            } catch (Exception e) {
                Log.w(TAG, "Failed serializing kv entry key=" + entry.getKey(), e);
            }
        }
        if (!obj.has(PRIMARY_DB_KEY) && !primaryExplicitlyRemoved) {
            String recovered = getKv(PRIMARY_DB_KEY);
            if (isValidPrimaryDbJson(recovered)) {
                try {
                    obj.put(PRIMARY_DB_KEY, recovered);
                } catch (Exception e) {
                    Log.w(TAG, "Failed attaching recovered primary DB to getAllKvJson", e);
                }
            }
        }
        return obj.toString();
    }

    public boolean putKv(final String key, final String value) {
        if (key == null || key.isEmpty() || value == null) return false;
        ensureCacheLoaded();

        // Never allow writes to overwrite unread SQLite rows after a failed/partial load
        if (!cacheLoaded) {
            Log.e(TAG, "Refusing putKv for key=" + key + " because SQLite cache load failed: " + lastLoadError);
            return false;
        }

        if (PRIMARY_DB_KEY.equals(key)) {
            if (!isValidPrimaryDbJson(value)) {
                Log.w(TAG, "Rejected structurally invalid JSON write to " + PRIMARY_DB_KEY);
                return false;
            }
            String currentPrimary = kvCache.get(PRIMARY_DB_KEY);
            if (isUnintendedEmptyOverwrite(currentPrimary, value)) {
                Log.w(TAG, "Rejected unintended empty shell overwrite of populated " + PRIMARY_DB_KEY);
                return false;
            }
            if (value.equals(currentPrimary)) {
                // Ensure last_good exists without rewriting primary needlessly
                if (!isValidPrimaryDbJson(kvCache.get(LAST_GOOD_DB_KEY))) {
                    promoteLastGoodIndependently(value);
                }
                return true;
            }
        } else {
            String existing = kvCache.get(key);
            if (value.equals(existing)) return true;
        }

        // Phase 1: Write ONLY the target key atomically to SQLite first (keep last_good untouched during write)
        boolean sqliteOk = false;
        synchronized (dbLock) {
            try {
                TestFaultHooks hooks = this.testHooks;
                if (hooks != null && hooks.forcePrimaryWriteFailure(key)) {
                    throw new IllegalStateException("Injected primary write failure for key=" + key);
                }
                SQLiteDatabase db = getWritableDatabase();
                long now = System.currentTimeMillis();
                db.beginTransaction();
                try {
                    ContentValues cv = new ContentValues();
                    cv.put("k", key);
                    cv.put("v", value);
                    cv.put("updated_at", now);
                    long rowId = db.insertWithOnConflict("app_kv", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                    if (rowId == -1L) {
                        throw new IllegalStateException("SQLite insertWithOnConflict returned -1 for key=" + key);
                    }
                    db.setTransactionSuccessful();
                    sqliteOk = true;
                } finally {
                    db.endTransaction();
                }
            } catch (Exception e) {
                Log.e(TAG, "SQLite write failed for key=" + key, e);
            }
        }

        if (!sqliteOk) {
            return false;
        }

        // Mirror to SharedPreferences only when size is safe for XML heap loading
        if (value.length() <= MAX_MIRROR_PREFS_CHARS) {
            try {
                boolean committed = mirrorPrefs.edit().putString(key, value).commit();
                if (!committed) {
                    Log.w(TAG, "mirrorPrefs commit returned false for key=" + key + " (SQLite write succeeded)");
                }
            } catch (Exception e) {
                Log.w(TAG, "mirrorPrefs write failed for key=" + key + " (SQLite write succeeded)", e);
            }
        }

        String prev = kvCache.put(key, value);
        if (PRIMARY_DB_KEY.equals(key)) {
            primaryExplicitlyRemoved = false;
            // Phase 2: Promote last_good in an independent transaction AFTER primary succeeded
            promoteLastGoodIndependently(value);
        }

        if (value.equals(prev)) return true;

        if (PRIMARY_DB_KEY.equals(key)) {
            // Coalesce rapid successive writes into a single normalized SQLite update
            pendingV5Payload.set(value);
            if (v5SyncScheduled.compareAndSet(false, true)) {
                dbExecutor.execute(() -> {
                    try {
                        String latest;
                        while ((latest = pendingV5Payload.getAndSet(null)) != null) {
                            syncV5NormalizedTables(latest);
                        }
                    } finally {
                        v5SyncScheduled.set(false);
                        if (pendingV5Payload.get() != null && v5SyncScheduled.compareAndSet(false, true)) {
                            dbExecutor.execute(() -> {
                                try {
                                    String extra = pendingV5Payload.getAndSet(null);
                                    if (extra != null) syncV5NormalizedTables(extra);
                                } finally {
                                    v5SyncScheduled.set(false);
                                }
                            });
                        }
                    }
                });
            }
        } else if ("sts_cat_v1".equals(key) || "sts_hist_v1".equals(key)
                || "sts_pl_v1".equals(key) || "sts_m3_v1".equals(key)) {
            dbExecutor.execute(() -> syncNormalizedTable(key, value));
        }
        return true;
    }

    private void promoteLastGoodIndependently(final String validatedPrimary) {
        String existingLastGood = kvCache.get(LAST_GOOD_DB_KEY);
        if (!shouldPromoteLastGood(existingLastGood, validatedPrimary)) {
            return;
        }
        if (validatedPrimary.equals(existingLastGood)) {
            return;
        }

        boolean backupSqliteOk = false;
        synchronized (dbLock) {
            try {
                TestFaultHooks hooks = this.testHooks;
                if (hooks != null && hooks.forceLastGoodWriteFailure()) {
                    throw new IllegalStateException("Injected last_good write failure");
                }
                SQLiteDatabase db = getWritableDatabase();
                long now = System.currentTimeMillis();
                db.beginTransaction();
                try {
                    ContentValues bcv = new ContentValues();
                    bcv.put("k", LAST_GOOD_DB_KEY);
                    bcv.put("v", validatedPrimary);
                    bcv.put("updated_at", now);
                    long rowId = db.insertWithOnConflict("app_kv", null, bcv, SQLiteDatabase.CONFLICT_REPLACE);
                    if (rowId == -1L) {
                        throw new IllegalStateException("SQLite insertWithOnConflict returned -1 for " + LAST_GOOD_DB_KEY);
                    }
                    db.setTransactionSuccessful();
                    backupSqliteOk = true;
                } finally {
                    db.endTransaction();
                }
            } catch (Exception e) {
                Log.w(TAG, "Independent promotion of " + LAST_GOOD_DB_KEY + " failed; keeping previous backup", e);
            }
        }

        if (!backupSqliteOk) return;

        if (validatedPrimary.length() <= MAX_MIRROR_PREFS_CHARS) {
            try {
                if (!mirrorPrefs.edit().putString(LAST_GOOD_DB_KEY, validatedPrimary).commit()) {
                    Log.w(TAG, "mirrorPrefs commit returned false for " + LAST_GOOD_DB_KEY);
                }
            } catch (Exception e) {
                Log.w(TAG, "mirrorPrefs backup write failed for " + LAST_GOOD_DB_KEY, e);
            }
        }
        kvCache.put(LAST_GOOD_DB_KEY, validatedPrimary);
    }

    public void removeKv(final String key) {
        if (key == null) return;
        ensureCacheLoaded();
        if (!cacheLoaded) {
            Log.e(TAG, "Refusing removeKv for key=" + key + " because SQLite cache load failed");
            return;
        }
        boolean removed = false;
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getWritableDatabase();
                db.beginTransaction();
                try {
                    db.delete("app_kv", "k = ?", new String[]{key});
                    if (PRIMARY_DB_KEY.equals(key)) {
                        db.delete("app_kv", "k = ?", new String[]{LAST_GOOD_DB_KEY});
                    }
                    db.setTransactionSuccessful();
                    removed = true;
                } finally {
                    db.endTransaction();
                }
            } catch (Exception e) {
                Log.e(TAG, "Failed to remove key=" + key + " from SQLite", e);
            }
        }
        if (!removed) return;

        kvCache.remove(key);
        if (PRIMARY_DB_KEY.equals(key)) {
            primaryExplicitlyRemoved = true;
            kvCache.remove(LAST_GOOD_DB_KEY);
        }
        try {
            SharedPreferences.Editor ed = mirrorPrefs.edit().remove(key);
            if (PRIMARY_DB_KEY.equals(key)) ed.remove(LAST_GOOD_DB_KEY);
            ed.commit();
        } catch (Exception e) {
            Log.w(TAG, "Failed to remove key=" + key + " from mirrorPrefs", e);
        }

        dbExecutor.execute(() -> clearNormalizedForKey(key));
    }

    public void clearAll() {
        ensureCacheLoaded();
        if (!cacheLoaded) {
            Log.e(TAG, "Refusing clearAll because SQLite cache load failed");
            return;
        }
        boolean cleared = false;
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getWritableDatabase();
                db.beginTransaction();
                try {
                    db.delete("app_kv", null, null);
                    db.delete("categories", null, null);
                    db.delete("exam_history", null, null);
                    db.delete("hard_questions", null, null);
                    db.delete("tasks", null, null);
                    db.delete("study_sessions", null, null);
                    db.delete("flashcards", null, null);
                    db.delete("notes", null, null);
                    db.delete("exam_details", null, null);
                    db.setTransactionSuccessful();
                    cleared = true;
                } finally {
                    db.endTransaction();
                }
            } catch (Exception e) {
                Log.e(TAG, "Failed to clear SQLite database", e);
            }
        }
        if (!cleared) return;

        kvCache.clear();
        primaryExplicitlyRemoved = true;
        try {
            mirrorPrefs.edit().clear().commit();
        } catch (Exception e) {
            Log.w(TAG, "Failed to clear mirrorPrefs", e);
        }
    }

    public void flush() {
        try {
            Future<?> barrier = dbExecutor.submit(() -> {});
            barrier.get(800, TimeUnit.MILLISECONDS);
        } catch (Exception e) {
            Log.w(TAG, "flush barrier interrupted or timed out", e);
        }
    }

    public String optimizeDatabase() {
        flush();
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getWritableDatabase();
                try (Cursor c = db.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null)) {
                    c.moveToFirst();
                }
                db.execSQL("VACUUM");
            } catch (Exception e) {
                Log.w(TAG, "optimizeDatabase failed", e);
            }
        }
        return getDatabaseStatsJson();
    }

    public String getDatabaseStatsJson() {
        flush();
        JSONObject obj = new JSONObject();
        synchronized (dbLock) {
            SQLiteDatabase db = getReadableDatabase();
            try {
                obj.put("kv", DatabaseUtils.queryNumEntries(db, "app_kv"));
                obj.put("categories", DatabaseUtils.queryNumEntries(db, "categories"));
                obj.put("exams", DatabaseUtils.queryNumEntries(db, "exam_history"));
                obj.put("hardQuestions", DatabaseUtils.queryNumEntries(db, "hard_questions"));
                obj.put("tasks", DatabaseUtils.queryNumEntries(db, "tasks"));
                obj.put("sessions", DatabaseUtils.queryNumEntries(db, "study_sessions"));
                obj.put("flashcards", DatabaseUtils.queryNumEntries(db, "flashcards"));
                obj.put("examDetails", DatabaseUtils.queryNumEntries(db, "exam_details"));
                obj.put("dbVersion", DB_VERSION);
                File dbFile = appContext.getDatabasePath(DB_NAME);
                long size = dbFile.exists() ? dbFile.length() : 0L;
                File walFile = new File(dbFile.getPath() + "-wal");
                if (walFile.exists()) size += walFile.length();
                obj.put("sizeBytes", size);
            } catch (Exception e) {
                Log.w(TAG, "getDatabaseStatsJson failed", e);
            }
        }
        return obj.toString();
    }

    private void syncV5NormalizedTables(String jsonValue) {
        synchronized (dbLock) {
            SQLiteDatabase db = getWritableDatabase();
            db.beginTransaction();
            try {
                JSONObject root = new JSONObject(jsonValue);

                db.delete("categories", null, null);
                JSONArray cats = root.optJSONArray("categories");
                if (cats != null) {
                    for (int i = 0; i < cats.length(); i++) {
                        JSONObject item = cats.optJSONObject(i);
                        if (item == null) continue;
                        ContentValues cv = new ContentValues();
                        cv.put("id", item.optLong("id"));
                        cv.put("name", item.optString("name", ""));
                        cv.put("color", item.optString("color", "#3b82f6"));
                        db.insertWithOnConflict("categories", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                    }
                }

                db.delete("exam_history", null, null);
                db.delete("hard_questions", null, null);
                JSONArray exams = root.optJSONArray("exams");
                if (exams != null) {
                    for (int i = 0; i < exams.length(); i++) {
                        JSONObject item = exams.optJSONObject(i);
                        if (item == null) continue;
                        String examId = item.optString("id", "");
                        if (examId.isEmpty()) continue;

                        ContentValues cv = new ContentValues();
                        cv.put("id", examId);
                        cv.put("category_id", item.optLong("catId", 0));
                        cv.put("title", item.optString("title", ""));
                        cv.put("question_count", item.optInt("count", 0));
                        cv.put("start_number", item.optInt("startNum", 1));
                        cv.put("correct_count", item.optInt("correct", 0));
                        cv.put("wrong_count", item.optInt("wrong", 0));
                        cv.put("blank_count", item.optInt("blank", 0));
                        cv.put("percent", item.optDouble("percent", 0.0));
                        cv.put("avg_q_time", item.optDouble("avgQSec", 0.0));
                        JSONObject reasons = item.optJSONObject("reasons");
                        cv.put("reasons_json", reasons != null ? reasons.toString() : "{}");
                        cv.put("timestamp", item.optLong("ts", 0));
                        db.insertWithOnConflict("exam_history", null, cv, SQLiteDatabase.CONFLICT_REPLACE);

                        JSONArray hardArr = item.optJSONArray("hardMarks");
                        if (hardArr != null) {
                            for (int j = 0; j < hardArr.length(); j++) {
                                JSONObject h = hardArr.optJSONObject(j);
                                if (h == null) continue;
                                ContentValues hcv = new ContentValues();
                                hcv.put("exam_id", examId);
                                hcv.put("question_num", h.optInt("q", 0));
                                hcv.put("level", h.optString("level", "hard"));
                                hcv.put("note", h.optString("note", ""));
                                hcv.put("user_ans", h.optInt("userAns", 0));
                                hcv.put("key_ans", h.optInt("keyAns", 0));
                                hcv.put("rev_box", h.optInt("reviewBox", 0));
                                hcv.put("next_review", h.optLong("nextReviewTs", 0));
                                hcv.put("graduated", h.optBoolean("mastered", false) ? 1 : 0);
                                db.insertWithOnConflict("hard_questions", null, hcv, SQLiteDatabase.CONFLICT_REPLACE);
                            }
                        }
                    }
                }

                db.delete("tasks", null, null);
                JSONArray tasksArr = root.optJSONArray("tasks");
                if (tasksArr != null) {
                    for (int i = 0; i < tasksArr.length(); i++) {
                        JSONObject t = tasksArr.optJSONObject(i);
                        if (t == null) continue;
                        long numericTaskId = t.optLong("id", -1L);
                        if (numericTaskId <= 0L) continue;
                        ContentValues cv = new ContentValues();
                        cv.put("id", numericTaskId);
                        cv.put("kind", t.optString("kind", "day"));
                        cv.put("date_key", t.optString("date", ""));
                        cv.put("title", t.optString("title", ""));
                        cv.put("description", t.optString("desc", ""));
                        cv.put("mode", t.optString("mode", "time"));
                        cv.put("activity_type", t.optString("actType", "study"));
                        cv.put("category_id", t.optLong("catId", 0));
                        cv.put("test_count", t.optInt("testCount", 0));
                        cv.put("repeat_weekly", t.optBoolean("repeatWeekly", false) ? 1 : 0);
                        cv.put("from_time", t.optString("from", "15:00"));
                        cv.put("to_time", t.optString("to", "16:00"));
                        cv.put("done", t.optBoolean("done", false) ? 1 : 0);
                        cv.put("done_day", t.isNull("doneDay") ? null : t.optString("doneDay", null));
                        cv.put("spent_seconds", t.optLong("spent", 0));
                        cv.put("exclude_from_stats", t.optBoolean("excludeFromStats", false) ? 1 : 0);
                        cv.put("exclude_from_study_time", t.optBoolean("excludeFromStudyTime", false) ? 1 : 0);
                        db.insertWithOnConflict("tasks", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                    }
                }

                db.delete("study_sessions", null, null);
                JSONArray ssArr = root.optJSONArray("sessions");
                if (ssArr != null) {
                    java.util.HashSet<Long> usedStartKeys = new java.util.HashSet<>();
                    for (int i = 0; i < ssArr.length(); i++) {
                        JSONObject s = ssArr.optJSONObject(i);
                        if (s == null) continue;
                        long startedAt = s.optLong("startTs", s.optLong("id", System.currentTimeMillis() + i));
                        while (!usedStartKeys.add(startedAt)) {
                            startedAt++;
                        }
                        ContentValues cv = new ContentValues();
                        cv.put("started_at", startedAt);
                        cv.put("duration_seconds", s.optLong("durationSec", 0));
                        cv.put("category_id", s.optLong("catId", 0));
                        cv.put("task_id", s.optLong("taskId", 0));
                        db.insertWithOnConflict("study_sessions", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                    }
                }

                db.delete("flashcards", null, null);
                JSONArray cards = root.optJSONArray("cards");
                if (cards != null) {
                    for (int i = 0; i < cards.length(); i++) {
                        JSONObject c = cards.optJSONObject(i);
                        if (c == null) continue;
                        ContentValues cv = new ContentValues();
                        cv.put("id", c.optLong("id"));
                        cv.put("front_text", c.optString("front", ""));
                        cv.put("back_text", c.optString("back", ""));
                        cv.put("category_id", c.optLong("catId", 0));
                        cv.put("box", c.optInt("box", 0));
                        cv.put("next_review", c.optLong("nextTs", 0));
                        cv.put("front_image_ref", c.optString("frontImageReference", ""));
                        cv.put("back_image_ref", c.optString("backImageReference", ""));
                        cv.put("updated_at", c.optLong("updatedAt", c.optLong("createdTs", 0)));
                        db.insertWithOnConflict("flashcards", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                    }
                }

                db.delete("notes", null, null);
                JSONArray notes = root.optJSONArray("notes");
                if (notes != null) {
                    for (int i = 0; i < notes.length(); i++) {
                        JSONObject n = notes.optJSONObject(i);
                        if (n == null) continue;
                        String nid = n.optString("id", "").trim();
                        if (nid.isEmpty()) continue;
                        ContentValues cv = new ContentValues();
                        cv.put("id", nid);
                        cv.put("subject_id", n.optLong("subjectId", 0));
                        cv.put("title", n.optString("title", ""));
                        cv.put("description", n.optString("description", ""));
                        cv.put("answer", n.optString("answer", ""));
                        cv.put("importance", n.optString("importance", "normal"));
                        cv.put("difficulty", n.optString("difficulty", "easy"));
                        cv.put("is_pinned", n.optBoolean("isPinned", false) ? 1 : 0);
                        cv.put("image_ref", n.optString("imageReference", ""));
                        cv.put("created_at", n.optLong("createdAt", 0));
                        cv.put("updated_at", n.optLong("updatedAt", n.optLong("createdAt", 0)));
                        db.insertWithOnConflict("notes", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                    }
                }

                db.setTransactionSuccessful();
            } catch (Exception e) {
                Log.e(TAG, "syncV5NormalizedTables failed", e);
            } finally {
                db.endTransaction();
            }
        }
    }

    private void clearNormalizedForKey(String key) {
        synchronized (dbLock) {
            SQLiteDatabase db = getWritableDatabase();
            db.beginTransaction();
            try {
                if ("sts_cat_v1".equals(key)) {
                    db.delete("categories", null, null);
                } else if ("sts_hist_v1".equals(key)) {
                    db.delete("exam_history", null, null);
                    db.delete("hard_questions", null, null);
                } else if ("sts_pl_v1".equals(key)) {
                    db.delete("tasks", null, null);
                    db.delete("study_sessions", null, null);
                } else if ("sts_m3_v1".equals(key)) {
                    db.delete("flashcards", null, null);
                }
                db.setTransactionSuccessful();
            } catch (Exception e) {
                Log.e(TAG, "clearNormalizedForKey failed for key=" + key, e);
            } finally {
                db.endTransaction();
            }
        }
    }

    private void syncNormalizedTable(String key, String jsonValue) {
        synchronized (dbLock) {
            SQLiteDatabase db = getWritableDatabase();
            db.beginTransaction();
            try {
                if ("sts_cat_v1".equals(key)) {
                    db.delete("categories", null, null);
                    JSONArray arr = new JSONArray(jsonValue);
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject item = arr.optJSONObject(i);
                        if (item == null) continue;
                        ContentValues cv = new ContentValues();
                        cv.put("id", item.optLong("id"));
                        cv.put("name", item.optString("n", ""));
                        cv.put("color", item.optString("c", "#94a3b8"));
                        db.insertWithOnConflict("categories", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                    }
                } else if ("sts_hist_v1".equals(key)) {
                    db.delete("exam_history", null, null);
                    db.delete("hard_questions", null, null);
                    JSONArray arr = new JSONArray(jsonValue);
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject item = arr.optJSONObject(i);
                        if (item == null) continue;
                        String examId = item.optString("id", "");
                        if (examId.isEmpty()) continue;

                        ContentValues cv = new ContentValues();
                        cv.put("id", examId);
                        cv.put("category_id", item.optLong("cat", 0));
                        cv.put("title", item.optString("title", ""));
                        cv.put("question_count", item.optInt("n", 0));
                        cv.put("start_number", item.optInt("s", 1));
                        cv.put("correct_count", item.optInt("c", 0));
                        cv.put("wrong_count", item.optInt("w", 0));
                        cv.put("blank_count", item.optInt("b", 0));
                        cv.put("percent", item.optDouble("p", 0.0));
                        cv.put("avg_q_time", item.optDouble("qa", 0.0));
                        JSONObject reasons = item.optJSONObject("rs");
                        cv.put("reasons_json", reasons != null ? reasons.toString() : "{}");
                        cv.put("timestamp", item.optLong("ts", 0));
                        db.insertWithOnConflict("exam_history", null, cv, SQLiteDatabase.CONFLICT_REPLACE);

                        JSONArray hardArr = item.optJSONArray("hard");
                        if (hardArr != null) {
                            for (int j = 0; j < hardArr.length(); j++) {
                                JSONObject h = hardArr.optJSONObject(j);
                                if (h == null) continue;
                                ContentValues hcv = new ContentValues();
                                hcv.put("exam_id", examId);
                                hcv.put("question_num", h.optInt("q", 0));
                                hcv.put("level", h.optString("l", "hard"));
                                hcv.put("note", h.optString("note", ""));
                                hcv.put("user_ans", h.optInt("u", 0));
                                hcv.put("key_ans", h.optInt("k", 0));
                                JSONObject rv = h.optJSONObject("rv");
                                hcv.put("rev_box", rv != null ? rv.optInt("b", 0) : 0);
                                hcv.put("next_review", rv != null ? rv.optLong("n", 0) : 0);
                                hcv.put("graduated", h.optInt("g", 0));
                                db.insertWithOnConflict("hard_questions", null, hcv, SQLiteDatabase.CONFLICT_REPLACE);
                            }
                        }
                    }
                } else if ("sts_pl_v1".equals(key)) {
                    db.delete("tasks", null, null);
                    db.delete("study_sessions", null, null);
                    JSONObject root = new JSONObject(jsonValue);

                    JSONArray tasksArr = root.optJSONArray("tasks");
                    if (tasksArr != null) {
                        for (int i = 0; i < tasksArr.length(); i++) {
                            JSONObject t = tasksArr.optJSONObject(i);
                            if (t == null) continue;
                            ContentValues cv = new ContentValues();
                            cv.put("id", t.optLong("id"));
                            cv.put("kind", t.optString("kind", "day"));
                            cv.put("date_key", t.optString("date", ""));
                            cv.put("title", t.optString("title", ""));
                            cv.put("description", t.optString("desc", ""));
                            cv.put("mode", t.optString("mode", "time"));
                            cv.put("activity_type", t.optString("type", "study"));
                            cv.put("category_id", t.optLong("cat", 0));
                            cv.put("test_count", t.optInt("tests", 0));
                            cv.put("repeat_weekly", t.optInt("rep", 0));
                            cv.put("from_time", t.optString("from", "00:00"));
                            cv.put("to_time", t.optString("to", "00:00"));
                            cv.put("done", t.optBoolean("done", false) ? 1 : 0);
                            cv.put("done_day", t.isNull("doneDay") ? null : t.optString("doneDay", null));
                            cv.put("spent_seconds", t.optLong("spent", 0));
                            cv.put("exclude_from_stats", t.optBoolean("excludeFromStats", false) ? 1 : 0);
                            cv.put("exclude_from_study_time", t.optBoolean("excludeFromStudyTime", false) ? 1 : 0);
                            db.insertWithOnConflict("tasks", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                        }
                    }

                    JSONArray ssArr = root.optJSONArray("ss");
                    if (ssArr != null) {
                        for (int i = 0; i < ssArr.length(); i++) {
                            JSONObject s = ssArr.optJSONObject(i);
                            if (s == null) continue;
                            ContentValues cv = new ContentValues();
                            cv.put("started_at", s.optLong("t"));
                            cv.put("duration_seconds", s.optLong("s", 0));
                            cv.put("category_id", s.optLong("c", 0));
                            cv.put("task_id", s.optLong("k", 0));
                            db.insertWithOnConflict("study_sessions", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                        }
                    }
                } else if ("sts_m3_v1".equals(key)) {
                    db.delete("flashcards", null, null);
                    JSONObject root = new JSONObject(jsonValue);
                    JSONArray cards = root.optJSONArray("cards");
                    if (cards != null) {
                        for (int i = 0; i < cards.length(); i++) {
                            JSONObject c = cards.optJSONObject(i);
                            if (c == null) continue;
                            ContentValues cv = new ContentValues();
                            cv.put("id", c.optLong("id"));
                            cv.put("front_text", c.optString("f", ""));
                            cv.put("back_text", c.optString("b", ""));
                            cv.put("category_id", c.optLong("c", 0));
                            cv.put("box", c.optInt("bx", 0));
                            cv.put("next_review", c.optLong("n", 0));
                            db.insertWithOnConflict("flashcards", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                        }
                    }
                }
                db.setTransactionSuccessful();
            } catch (Exception e) {
                Log.e(TAG, "syncNormalizedTable failed for key=" + key, e);
            } finally {
                db.endTransaction();
            }
        }
    }

    // ==================== EXAM DETAILS (v6, ISOLATED FROM sts_v5_db) ====================

    private static final int MAX_EXAM_DETAIL_CHARS = 512 * 1024;
    private static final java.util.regex.Pattern SAFE_EXAM_DETAIL_ID =
            java.util.regex.Pattern.compile("^[A-Za-z0-9_.-]{2,80}$");

    private static boolean isValidExamDetailId(String examId) {
        return examId != null && SAFE_EXAM_DETAIL_ID.matcher(examId).matches();
    }

    public String putExamDetail(String examId, String detailJson) {
        try {
            if (!isValidExamDetailId(examId)) {
                return new JSONObject().put("ok", false).put("code", "INVALID_EXAM_ID").toString();
            }
            if (detailJson == null || detailJson.isEmpty() || detailJson.length() > MAX_EXAM_DETAIL_CHARS) {
                return new JSONObject().put("ok", false).put("code", "INVALID_PAYLOAD").toString();
            }
            JSONObject obj = new JSONObject(detailJson);
            int schemaVersion = Math.max(1, obj.optInt("schemaVersion", 1));
            JSONObject keyStatus = obj.optJSONObject("keyStatus");
            boolean keyComplete = keyStatus != null && keyStatus.optBoolean("complete", false);
            int questionCount = Math.max(0, Math.min(2000, obj.optInt("count", 0)));
            long now = System.currentTimeMillis();
            long capturedAt = obj.optLong("capturedAt", now);
            if (capturedAt <= 0L) capturedAt = now;

            synchronized (dbLock) {
                SQLiteDatabase db = getWritableDatabase();
                ContentValues cv = new ContentValues();
                cv.put("exam_id", examId);
                cv.put("schema_version", schemaVersion);
                cv.put("details_json", obj.toString());
                cv.put("key_complete", keyComplete ? 1 : 0);
                cv.put("question_count", questionCount);
                cv.put("captured_at", capturedAt);
                cv.put("updated_at", now);
                long rowId = db.insertWithOnConflict("exam_details", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                if (rowId == -1L) {
                    return new JSONObject().put("ok", false).put("code", "DB_WRITE_FAILED").toString();
                }
            }
            return new JSONObject()
                    .put("ok", true)
                    .put("examId", examId)
                    .put("schemaVersion", schemaVersion)
                    .put("keyComplete", keyComplete)
                    .put("updatedAt", now)
                    .toString();
        } catch (Exception e) {
            Log.w(TAG, "putExamDetail failed", e);
            return "{\"ok\":false,\"code\":\"EXAM_DETAIL_ERROR\"}";
        }
    }

    public String getExamDetailJson(String examId) {
        try {
            if (!isValidExamDetailId(examId)) {
                return new JSONObject().put("ok", false).put("code", "INVALID_EXAM_ID").toString();
            }
            synchronized (dbLock) {
                SQLiteDatabase db = getReadableDatabase();
                try (Cursor c = db.rawQuery(
                        "SELECT details_json, schema_version, key_complete, question_count, captured_at, updated_at " +
                                "FROM exam_details WHERE exam_id = ?",
                        new String[]{examId}
                )) {
                    if (c.moveToFirst()) {
                        return new JSONObject()
                                .put("ok", true)
                                .put("found", true)
                                .put("examId", examId)
                                .put("schemaVersion", c.getInt(1))
                                .put("keyComplete", c.getInt(2) != 0)
                                .put("questionCount", c.getInt(3))
                                .put("capturedAt", c.getLong(4))
                                .put("updatedAt", c.getLong(5))
                                .put("detail", new JSONObject(c.getString(0)))
                                .toString();
                    }
                    return new JSONObject()
                            .put("ok", true)
                            .put("found", false)
                            .put("examId", examId)
                            .put("detailsStatus", "unavailable_legacy")
                            .toString();
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "getExamDetailJson failed", e);
            return "{\"ok\":false,\"code\":\"EXAM_DETAIL_ERROR\"}";
        }
    }

    public boolean hasExamDetail(String examId) {
        if (!isValidExamDetailId(examId)) return false;
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getReadableDatabase();
                try (Cursor c = db.rawQuery(
                        "SELECT 1 FROM exam_details WHERE exam_id = ? LIMIT 1",
                        new String[]{examId}
                )) {
                    return c.moveToFirst();
                }
            } catch (Exception e) {
                Log.w(TAG, "hasExamDetail failed", e);
                return false;
            }
        }
    }

    public String deleteExamDetail(String examId) {
        try {
            if (!isValidExamDetailId(examId)) {
                return new JSONObject().put("ok", false).put("code", "INVALID_EXAM_ID").toString();
            }
            synchronized (dbLock) {
                SQLiteDatabase db = getWritableDatabase();
                int rows = db.delete("exam_details", "exam_id = ?", new String[]{examId});
                return new JSONObject()
                        .put("ok", true)
                        .put("examId", examId)
                        .put("deleted", rows > 0)
                        .toString();
            }
        } catch (Exception e) {
            Log.w(TAG, "deleteExamDetail failed", e);
            return "{\"ok\":false,\"code\":\"EXAM_DETAIL_ERROR\"}";
        }
    }

    public String listExamDetailIdsJson() {
        JSONArray ids = new JSONArray();
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getReadableDatabase();
                try (Cursor c = db.rawQuery(
                        "SELECT exam_id FROM exam_details ORDER BY updated_at DESC",
                        null
                )) {
                    while (c.moveToNext()) {
                        ids.put(c.getString(0));
                    }
                }
                return new JSONObject().put("ok", true).put("ids", ids).toString();
            } catch (Exception e) {
                Log.w(TAG, "listExamDetailIdsJson failed", e);
                return "{\"ok\":false,\"code\":\"EXAM_DETAIL_ERROR\"}";
            }
        }
    }
}

