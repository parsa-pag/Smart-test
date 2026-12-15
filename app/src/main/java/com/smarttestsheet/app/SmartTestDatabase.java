package com.smarttestsheet.app;

import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.DatabaseUtils;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

public class SmartTestDatabase extends SQLiteOpenHelper {
    private static final String DB_NAME = "smart_test_sheet.db";
    private static final int DB_VERSION = 5;
    private static final String BACKUP_PREFS = "sts_kv_mirror_prefs";
    static final String PRIMARY_DB_KEY = "sts_v5_db";
    static final String LAST_GOOD_DB_KEY = "sts_v5_db_last_good";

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

    public static synchronized SmartTestDatabase getInstance(Context context) {
        if (instance == null) {
            instance = new SmartTestDatabase(context.getApplicationContext());
        }
        return instance;
    }

    private SmartTestDatabase(Context context) {
        super(context, DB_NAME, null, DB_VERSION);
        this.appContext = context.getApplicationContext();
        this.mirrorPrefs = this.appContext.getSharedPreferences(BACKUP_PREFS, Context.MODE_PRIVATE);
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
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        onCreate(db);
        if (oldVersion < 2) {
            try {
                db.execSQL("ALTER TABLE flashcards ADD COLUMN category_id INTEGER NOT NULL DEFAULT 0");
            } catch (Exception ignored) {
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
        } catch (Exception ignored) {
        }
        if (!found) {
            try {
                db.execSQL("ALTER TABLE " + table + " ADD COLUMN " + col + " " + sqlType);
            } catch (Exception ignored) {
            }
        }
    }

    private void ensureCacheLoaded() {
        if (cacheLoaded) return;
        synchronized (dbLock) {
            if (cacheLoaded) return;
            try {
                Map<String, ?> allPrefs = mirrorPrefs.getAll();
                if (allPrefs != null) {
                    for (Map.Entry<String, ?> entry : allPrefs.entrySet()) {
                        if (entry.getKey() != null && entry.getValue() instanceof String) {
                            kvCache.put(entry.getKey(), (String) entry.getValue());
                        }
                    }
                }
            } catch (Exception ignored) {
            }

            try {
                SQLiteDatabase db = getReadableDatabase();
                try (Cursor c = db.rawQuery("SELECT k, v FROM app_kv", null)) {
                    while (c.moveToNext()) {
                        String k = c.getString(0);
                        String v = c.getString(1);
                        if (k != null && v != null) {
                            if (PRIMARY_DB_KEY.equals(k)) {
                                String mirrorVal = kvCache.get(k);
                                boolean mirrorValid = isValidJsonObject(mirrorVal);
                                boolean sqliteValid = isValidJsonObject(v);
                                if (mirrorValid && !sqliteValid) {
                                    // Never overwrite a valid mirror snapshot with corrupt SQLite JSON
                                    continue;
                                }
                                if (mirrorValid && sqliteValid) {
                                    long mirrorTs = extractDbUpdatedAt(mirrorVal);
                                    long sqliteTs = extractDbUpdatedAt(v);
                                    if (mirrorTs > sqliteTs) {
                                        // Keep newer mirrorPrefs snapshot instead of resurrecting stale SQLite state
                                        continue;
                                    }
                                }
                            }
                            kvCache.put(k, v);
                        }
                    }
                }
            } catch (Exception ignored) {
            }

            // Ensure mirrorPrefs and SQLite are mutually synced in a single fast transaction
            try {
                SharedPreferences.Editor editor = mirrorPrefs.edit();
                SQLiteDatabase db = getWritableDatabase();
                long now = System.currentTimeMillis();
                db.beginTransaction();
                try {
                    for (Map.Entry<String, String> e : kvCache.entrySet()) {
                        if (PRIMARY_DB_KEY.equals(e.getKey()) && !isValidJsonObject(e.getValue())) {
                            continue;
                        }
                        editor.putString(e.getKey(), e.getValue());
                        ContentValues cv = new ContentValues();
                        cv.put("k", e.getKey());
                        cv.put("v", e.getValue());
                        cv.put("updated_at", now);
                        db.insertWithOnConflict("app_kv", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                    }
                    db.setTransactionSuccessful();
                } finally {
                    db.endTransaction();
                }
                editor.apply();
            } catch (Exception ignored) {
            }

            cacheLoaded = true;
        }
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

    private static boolean isValidJsonObject(String raw) {
        if (raw == null) return false;
        String trimmed = raw.trim();
        if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return false;
        try {
            new JSONObject(trimmed);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    public String getKv(String key) {
        if (key == null || key.isEmpty()) return null;
        ensureCacheLoaded();
        String val = kvCache.get(key);
        if (val == null) {
            val = mirrorPrefs.getString(key, null);
        }
        // Auto-recover from rolling last-known-good snapshot if primary DB JSON was ever corrupted
        if (PRIMARY_DB_KEY.equals(key) && val != null && !isValidJsonObject(val)) {
            String backup = kvCache.get(LAST_GOOD_DB_KEY);
            if (backup == null) backup = mirrorPrefs.getString(LAST_GOOD_DB_KEY, null);
            if (isValidJsonObject(backup)) {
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
            } catch (Exception ignored) {
            }
        }
        return obj.toString();
    }

    public boolean putKv(final String key, final String value) {
        if (key == null || value == null) return false;
        ensureCacheLoaded();

        // Reject corrupt/truncated JSON writes to primary DB so good user data is never destroyed
        if (PRIMARY_DB_KEY.equals(key) && !isValidJsonObject(value)) {
            return false;
        }

        boolean mirrorOk = false;
        boolean sqliteOk = false;

        // Synchronous mirror to SharedPreferences + SQLite app_kv so data is NEVER lost on immediate app exit
        try {
            SharedPreferences.Editor ed = mirrorPrefs.edit().putString(key, value);
            if (PRIMARY_DB_KEY.equals(key)) {
                ed.putString(LAST_GOOD_DB_KEY, value);
            }
            mirrorOk = ed.commit();
        } catch (Exception ignored) {
        }

        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getWritableDatabase();
                long now = System.currentTimeMillis();
                db.beginTransaction();
                try {
                    ContentValues cv = new ContentValues();
                    cv.put("k", key);
                    cv.put("v", value);
                    cv.put("updated_at", now);
                    db.insertWithOnConflict("app_kv", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                    if (PRIMARY_DB_KEY.equals(key)) {
                        ContentValues bcv = new ContentValues();
                        bcv.put("k", LAST_GOOD_DB_KEY);
                        bcv.put("v", value);
                        bcv.put("updated_at", now);
                        db.insertWithOnConflict("app_kv", null, bcv, SQLiteDatabase.CONFLICT_REPLACE);
                    }
                    db.setTransactionSuccessful();
                    sqliteOk = true;
                } finally {
                    db.endTransaction();
                }
            } catch (Exception ignored) {
            }
        }

        if (!mirrorOk && !sqliteOk) {
            return false;
        }

        String prev = kvCache.put(key, value);
        if (PRIMARY_DB_KEY.equals(key)) {
            kvCache.put(LAST_GOOD_DB_KEY, value);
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

    public void removeKv(final String key) {
        if (key == null) return;
        ensureCacheLoaded();
        kvCache.remove(key);
        try {
            mirrorPrefs.edit().remove(key).commit();
        } catch (Exception ignored) {
        }

        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getWritableDatabase();
                db.delete("app_kv", "k = ?", new String[]{key});
            } catch (Exception ignored) {
            }
        }

        dbExecutor.execute(() -> clearNormalizedForKey(key));
    }

    public void clearAll() {
        ensureCacheLoaded();
        kvCache.clear();
        try {
            mirrorPrefs.edit().clear().commit();
        } catch (Exception ignored) {
        }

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
                    db.setTransactionSuccessful();
                } finally {
                    db.endTransaction();
                }
            } catch (Exception ignored) {
            }
        }
    }

    public void flush() {
        try {
            Future<?> barrier = dbExecutor.submit(() -> {});
            barrier.get(800, TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {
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
            } catch (Exception ignored) {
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
                File dbFile = appContext.getDatabasePath(DB_NAME);
                long size = dbFile.exists() ? dbFile.length() : 0L;
                File walFile = new File(dbFile.getPath() + "-wal");
                if (walFile.exists()) size += walFile.length();
                obj.put("sizeBytes", size);
            } catch (Exception ignored) {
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
            } catch (Exception ignored) {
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
            } catch (Exception ignored) {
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
            } catch (Exception ignored) {
            } finally {
                db.endTransaction();
            }
        }
    }
}
