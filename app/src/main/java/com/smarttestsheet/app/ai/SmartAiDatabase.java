package com.smarttestsheet.app.ai;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.DatabaseUtils;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * Completely isolated SQLite database for Smart AI Assistant state.
 * Kept strictly separate from smart_test_sheet.db, sts_v5_db, SharedPreferences mirrors,
 * E2EE cloud sync payloads, and Android Auto Backup allowlists.
 *
 * Never stores raw API keys or credentials.
 */
public class SmartAiDatabase extends SQLiteOpenHelper {
    private static final String TAG = "SmartAiDatabase";
    public static final String DB_NAME = "smart_ai_assistant.db";
    public static final int DB_VERSION = 1;

    static final int MAX_TITLE_CHARS = 120;
    static final int MAX_MESSAGE_CHARS = 32_000;
    static final int MAX_MEMORY_CHARS = 2_000;
    static final int MAX_PREF_CHARS = 262_144;
    static final int MAX_PLAN_JSON_CHARS = 256_000;
    static final int MAX_METADATA_JSON_CHARS = 32_768;

    private static final Pattern SAFE_ID = Pattern.compile("^[A-Za-z0-9_.-]{3,80}$");
    private static final Pattern SAFE_PREF_KEY = Pattern.compile("^[A-Za-z0-9_.-]{2,64}$");

    private static final Set<String> ALLOWED_ROLES = Collections.unmodifiableSet(new HashSet<>(
            Arrays.asList("user", "assistant", "system", "tool")
    ));

    private static final Set<String> ALLOWED_MEMORY_CATEGORIES = Collections.unmodifiableSet(new HashSet<>(
            Arrays.asList(
                    "study_goal",
                    "free_hours",
                    "schedule_pref",
                    "favorite_subject",
                    "subject_priority",
                    "study_method",
                    "time_constraint",
                    "short_term_goal",
                    "long_term_goal"
            )
    ));

    private static final Set<String> ALLOWED_PLAN_STATUSES = Collections.unmodifiableSet(new HashSet<>(
            Arrays.asList("proposed", "applied", "undone", "rejected", "failed")
    ));

    // Heuristic guard to keep accidental secrets/API keys out of AI memory, messages, or preferences
    private static final Pattern SECRET_LIKE_PATTERN = Pattern.compile(
            "(?i)(sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\\s+[A-Za-z0-9._-]{20,})"
    );
    private static final Pattern SENSITIVE_PREF_KEY_PATTERN = Pattern.compile(
            "(?i)(apikey|api_key|secret|password|token|authorization|private_key)"
    );

    private static volatile SmartAiDatabase instance;

    private final Context appContext;
    private final String activeDbName;
    private final Object dbLock = new Object();

    public static SmartAiDatabase getInstance(Context context) {
        if (instance == null) {
            synchronized (SmartAiDatabase.class) {
                if (instance == null) {
                    instance = new SmartAiDatabase(context.getApplicationContext(), DB_NAME);
                }
            }
        }
        return instance;
    }

    public static SmartAiDatabase createForTests(Context context, String dbName) {
        return new SmartAiDatabase(context.getApplicationContext(), dbName);
    }

    private SmartAiDatabase(Context context, String dbName) {
        super(context, dbName, null, DB_VERSION);
        this.appContext = context.getApplicationContext();
        this.activeDbName = dbName;
    }

    @Override
    public void onConfigure(SQLiteDatabase db) {
        super.onConfigure(db);
        try {
            db.setForeignKeyConstraintsEnabled(true);
        } catch (Exception e) {
            Log.w(TAG, "Failed to enable foreign keys on AI database", e);
        }
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL(
                "CREATE TABLE IF NOT EXISTS ai_conversations (" +
                        "id TEXT PRIMARY KEY, " +
                        "title TEXT NOT NULL, " +
                        "provider TEXT NOT NULL DEFAULT '', " +
                        "model_id TEXT NOT NULL DEFAULT '', " +
                        "summary TEXT NOT NULL DEFAULT '', " +
                        "is_archived INTEGER NOT NULL DEFAULT 0, " +
                        "is_deleted INTEGER NOT NULL DEFAULT 0, " +
                        "deleted_at INTEGER NOT NULL DEFAULT 0, " +
                        "created_at INTEGER NOT NULL, " +
                        "updated_at INTEGER NOT NULL)"
        );

        db.execSQL(
                "CREATE TABLE IF NOT EXISTS ai_messages (" +
                        "id TEXT PRIMARY KEY, " +
                        "conversation_id TEXT NOT NULL, " +
                        "role TEXT NOT NULL, " +
                        "content TEXT NOT NULL, " +
                        "provider TEXT NOT NULL DEFAULT '', " +
                        "model_id TEXT NOT NULL DEFAULT '', " +
                        "metadata_json TEXT NOT NULL DEFAULT '{}', " +
                        "is_deleted INTEGER NOT NULL DEFAULT 0, " +
                        "created_at INTEGER NOT NULL, " +
                        "updated_at INTEGER NOT NULL, " +
                        "FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE)"
        );
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_ai_messages_conv ON ai_messages(conversation_id, created_at)");

        db.execSQL(
                "CREATE TABLE IF NOT EXISTS ai_memory (" +
                        "id TEXT PRIMARY KEY, " +
                        "category TEXT NOT NULL, " +
                        "memory_key TEXT NOT NULL DEFAULT '', " +
                        "content TEXT NOT NULL, " +
                        "source TEXT NOT NULL DEFAULT 'user', " +
                        "consent_granted INTEGER NOT NULL DEFAULT 0, " +
                        "is_active INTEGER NOT NULL DEFAULT 1, " +
                        "created_at INTEGER NOT NULL, " +
                        "updated_at INTEGER NOT NULL)"
        );
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_ai_memory_cat ON ai_memory(category, is_active)");

        db.execSQL(
                "CREATE TABLE IF NOT EXISTS ai_plan_batches (" +
                        "id TEXT PRIMARY KEY, " +
                        "conversation_id TEXT NOT NULL DEFAULT '', " +
                        "title TEXT NOT NULL DEFAULT '', " +
                        "status TEXT NOT NULL DEFAULT 'proposed', " +
                        "proposed_tasks_json TEXT NOT NULL DEFAULT '[]', " +
                        "applied_task_ids_json TEXT NOT NULL DEFAULT '[]', " +
                        "previous_tasks_snapshot_json TEXT NOT NULL DEFAULT '[]', " +
                        "applied_at INTEGER NOT NULL DEFAULT 0, " +
                        "undone_at INTEGER NOT NULL DEFAULT 0, " +
                        "created_at INTEGER NOT NULL, " +
                        "updated_at INTEGER NOT NULL)"
        );
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_ai_plan_status ON ai_plan_batches(status, updated_at DESC)");

        db.execSQL(
                "CREATE TABLE IF NOT EXISTS ai_user_preferences (" +
                        "pref_key TEXT PRIMARY KEY, " +
                        "pref_value_json TEXT NOT NULL, " +
                        "updated_at INTEGER NOT NULL)"
        );
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        onCreate(db);
    }

    static boolean containsSecretLikeText(String text) {
        return text != null && SECRET_LIKE_PATTERN.matcher(text).find();
    }

    private static String newId(String prefix) {
        return prefix + "_" + Long.toString(System.currentTimeMillis(), 36) + "_"
                + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
    }

    private static String cleanStr(String v, int maxLen) {
        if (v == null) return "";
        String s = v.trim();
        return s.length() > maxLen ? s.substring(0, maxLen) : s;
    }

    private static boolean isValidId(String id) {
        return id != null && SAFE_ID.matcher(id).matches();
    }

    private static String jsonErr(String code, String msg) {
        try {
            return new JSONObject().put("ok", false).put("code", code).put("error", msg).toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"code\":\"ERROR\"}";
        }
    }

    private static String jsonOk(JSONObject extra) {
        try {
            JSONObject obj = extra != null ? extra : new JSONObject();
            obj.put("ok", true);
            return obj.toString();
        } catch (Exception e) {
            return "{\"ok\":true}";
        }
    }

    // ==================== STATUS & FULL WIPE ====================

    public String getStatusJson() {
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getReadableDatabase();
                File dbFile = appContext.getDatabasePath(activeDbName);
                long size = dbFile.exists() ? dbFile.length() : 0L;
                File walFile = new File(dbFile.getPath() + "-wal");
                if (walFile.exists()) size += walFile.length();
                return jsonOk(new JSONObject()
                        .put("dbName", activeDbName)
                        .put("dbVersion", DB_VERSION)
                        .put("conversations", DatabaseUtils.queryNumEntries(db, "ai_conversations"))
                        .put("messages", DatabaseUtils.queryNumEntries(db, "ai_messages"))
                        .put("memories", DatabaseUtils.queryNumEntries(db, "ai_memory"))
                        .put("planBatches", DatabaseUtils.queryNumEntries(db, "ai_plan_batches"))
                        .put("preferences", DatabaseUtils.queryNumEntries(db, "ai_user_preferences"))
                        .put("sizeBytes", size));
            } catch (Exception e) {
                Log.w(TAG, "getStatusJson failed", e);
                return jsonErr("DB_ERROR", "Failed to read AI database status");
            }
        }
    }

    public String deleteAllAiData() {
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getWritableDatabase();
                db.beginTransaction();
                try {
                    db.delete("ai_messages", null, null);
                    db.delete("ai_conversations", null, null);
                    db.delete("ai_memory", null, null);
                    db.delete("ai_plan_batches", null, null);
                    db.delete("ai_user_preferences", null, null);
                    db.setTransactionSuccessful();
                } finally {
                    db.endTransaction();
                }
                return jsonOk(new JSONObject().put("cleared", true));
            } catch (Exception e) {
                Log.e(TAG, "deleteAllAiData failed", e);
                return jsonErr("DB_ERROR", "Failed to wipe AI database");
            }
        }
    }

    // ==================== 1. CONVERSATIONS ====================

    public String createConversation(String payloadJson) {
        try {
            JSONObject in = (payloadJson != null && !payloadJson.isEmpty()) ? new JSONObject(payloadJson) : new JSONObject();
            String id = cleanStr(in.optString("id", ""), 80);
            if (id.isEmpty()) id = newId("aic");
            if (!isValidId(id)) return jsonErr("INVALID_ID", "Invalid conversation ID");
            String title = cleanStr(in.optString("title", "گفتگوی جدید"), MAX_TITLE_CHARS);
            if (title.isEmpty()) title = "گفتگوی جدید";
            String provider = cleanStr(in.optString("provider", ""), 48);
            String modelId = cleanStr(in.optString("modelId", ""), 96);
            String summary = cleanStr(in.optString("summary", ""), 1000);
            if (containsSecretLikeText(title) || containsSecretLikeText(summary)) {
                return jsonErr("SECRET_REJECTED", "Credential-like content is not allowed");
            }
            long now = System.currentTimeMillis();
            synchronized (dbLock) {
                SQLiteDatabase db = getWritableDatabase();
                ContentValues cv = new ContentValues();
                cv.put("id", id);
                cv.put("title", title);
                cv.put("provider", provider);
                cv.put("model_id", modelId);
                cv.put("summary", summary);
                cv.put("is_archived", 0);
                cv.put("is_deleted", 0);
                cv.put("deleted_at", 0);
                cv.put("created_at", now);
                cv.put("updated_at", now);
                long rowId = db.insertWithOnConflict("ai_conversations", null, cv, SQLiteDatabase.CONFLICT_ABORT);
                if (rowId == -1L) return jsonErr("DUPLICATE_ID", "Conversation already exists");
            }
            JSONObject conv = new JSONObject()
                    .put("id", id)
                    .put("title", title)
                    .put("provider", provider)
                    .put("modelId", modelId)
                    .put("summary", summary)
                    .put("isArchived", false)
                    .put("isDeleted", false)
                    .put("deletedAt", 0)
                    .put("createdAt", now)
                    .put("updatedAt", now);
            return jsonOk(new JSONObject().put("conversation", conv));
        } catch (Exception e) {
            return jsonErr("CREATE_FAILED", "Failed to create conversation");
        }
    }

    public String listConversations(boolean includeDeleted) {
        JSONArray arr = new JSONArray();
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getReadableDatabase();
                String sql = includeDeleted
                        ? "SELECT id, title, provider, model_id, summary, is_archived, is_deleted, deleted_at, created_at, updated_at FROM ai_conversations ORDER BY updated_at DESC"
                        : "SELECT id, title, provider, model_id, summary, is_archived, is_deleted, deleted_at, created_at, updated_at FROM ai_conversations WHERE is_deleted = 0 ORDER BY updated_at DESC";
                try (Cursor c = db.rawQuery(sql, null)) {
                    while (c.moveToNext()) {
                        arr.put(new JSONObject()
                                .put("id", c.getString(0))
                                .put("title", c.getString(1))
                                .put("provider", c.getString(2))
                                .put("modelId", c.getString(3))
                                .put("summary", c.getString(4))
                                .put("isArchived", c.getInt(5) != 0)
                                .put("isDeleted", c.getInt(6) != 0)
                                .put("deletedAt", c.getLong(7))
                                .put("createdAt", c.getLong(8))
                                .put("updatedAt", c.getLong(9)));
                    }
                }
                return jsonOk(new JSONObject().put("conversations", arr));
            } catch (Exception e) {
                return jsonErr("LIST_FAILED", "Failed to list conversations");
            }
        }
    }

    public String renameConversation(String id, String newTitle) {
        if (!isValidId(id)) return jsonErr("INVALID_ID", "Invalid conversation ID");
        String title = cleanStr(newTitle, MAX_TITLE_CHARS);
        if (title.isEmpty()) return jsonErr("INVALID_TITLE", "Conversation title cannot be empty");
        if (containsSecretLikeText(title)) return jsonErr("SECRET_REJECTED", "Credential-like content is not allowed");
        long now = System.currentTimeMillis();
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getWritableDatabase();
                ContentValues cv = new ContentValues();
                cv.put("title", title);
                cv.put("updated_at", now);
                int rows = db.update("ai_conversations", cv, "id = ?", new String[]{id});
                if (rows == 0) return jsonErr("NOT_FOUND", "Conversation not found");
                return jsonOk(new JSONObject().put("id", id).put("title", title).put("updatedAt", now));
            } catch (Exception e) {
                return jsonErr("UPDATE_FAILED", "Failed to rename conversation");
            }
        }
    }

    public String softDeleteConversation(String id) {
        if (!isValidId(id)) return jsonErr("INVALID_ID", "Invalid conversation ID");
        long now = System.currentTimeMillis();
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getWritableDatabase();
                ContentValues cv = new ContentValues();
                cv.put("is_deleted", 1);
                cv.put("deleted_at", now);
                cv.put("updated_at", now);
                int rows = db.update("ai_conversations", cv, "id = ?", new String[]{id});
                if (rows == 0) return jsonErr("NOT_FOUND", "Conversation not found");
                return jsonOk(new JSONObject().put("id", id).put("isDeleted", true).put("deletedAt", now));
            } catch (Exception e) {
                return jsonErr("DELETE_FAILED", "Failed to delete conversation");
            }
        }
    }

    public String restoreConversation(String id) {
        if (!isValidId(id)) return jsonErr("INVALID_ID", "Invalid conversation ID");
        long now = System.currentTimeMillis();
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getWritableDatabase();
                ContentValues cv = new ContentValues();
                cv.put("is_deleted", 0);
                cv.put("deleted_at", 0);
                cv.put("updated_at", now);
                int rows = db.update("ai_conversations", cv, "id = ?", new String[]{id});
                if (rows == 0) return jsonErr("NOT_FOUND", "Conversation not found");
                return jsonOk(new JSONObject().put("id", id).put("isDeleted", false).put("updatedAt", now));
            } catch (Exception e) {
                return jsonErr("RESTORE_FAILED", "Failed to restore conversation");
            }
        }
    }

    public String purgeConversation(String id) {
        if (!isValidId(id)) return jsonErr("INVALID_ID", "Invalid conversation ID");
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getWritableDatabase();
                db.beginTransaction();
                try {
                    db.delete("ai_messages", "conversation_id = ?", new String[]{id});
                    int rows = db.delete("ai_conversations", "id = ?", new String[]{id});
                    db.setTransactionSuccessful();
                    if (rows == 0) return jsonErr("NOT_FOUND", "Conversation not found");
                } finally {
                    db.endTransaction();
                }
                return jsonOk(new JSONObject().put("id", id).put("purged", true));
            } catch (Exception e) {
                return jsonErr("PURGE_FAILED", "Failed to permanently delete conversation");
            }
        }
    }

    // ==================== 2. MESSAGES ====================

    public String appendMessage(String payloadJson) {
        try {
            if (payloadJson == null || payloadJson.isEmpty()) return jsonErr("INVALID_PAYLOAD", "Empty message payload");
            JSONObject in = new JSONObject(payloadJson);
            String convId = cleanStr(in.optString("conversationId", ""), 80);
            if (!isValidId(convId)) return jsonErr("INVALID_CONVERSATION", "Invalid conversation ID");
            String role = cleanStr(in.optString("role", ""), 16).toLowerCase();
            if (!ALLOWED_ROLES.contains(role)) return jsonErr("INVALID_ROLE", "Unsupported message role");
            String content = in.optString("content", "");
            if (content.length() > MAX_MESSAGE_CHARS) {
                return jsonErr("TOO_LARGE", "Message exceeds maximum allowed length");
            }
            if (containsSecretLikeText(content)) {
                return jsonErr("SECRET_REJECTED", "Credential-like content is not allowed in messages");
            }
            String id = cleanStr(in.optString("id", ""), 80);
            if (id.isEmpty()) id = newId("aim");
            if (!isValidId(id)) return jsonErr("INVALID_ID", "Invalid message ID");
            String provider = cleanStr(in.optString("provider", ""), 48);
            String modelId = cleanStr(in.optString("modelId", ""), 96);
            JSONObject meta = in.optJSONObject("metadata");
            String metaJson = meta != null ? meta.toString() : "{}";
            if (metaJson.length() > MAX_METADATA_JSON_CHARS) metaJson = "{}";
            long now = System.currentTimeMillis();

            synchronized (dbLock) {
                SQLiteDatabase db = getWritableDatabase();
                db.beginTransaction();
                try {
                    try (Cursor check = db.rawQuery("SELECT id FROM ai_conversations WHERE id = ?", new String[]{convId})) {
                        if (!check.moveToFirst()) {
                            return jsonErr("NOT_FOUND", "Conversation not found");
                        }
                    }
                    ContentValues cv = new ContentValues();
                    cv.put("id", id);
                    cv.put("conversation_id", convId);
                    cv.put("role", role);
                    cv.put("content", content);
                    cv.put("provider", provider);
                    cv.put("model_id", modelId);
                    cv.put("metadata_json", metaJson);
                    cv.put("is_deleted", 0);
                    cv.put("created_at", now);
                    cv.put("updated_at", now);
                    long rowId = db.insertWithOnConflict("ai_messages", null, cv, SQLiteDatabase.CONFLICT_ABORT);
                    if (rowId == -1L) return jsonErr("DUPLICATE_ID", "Message already exists");

                    ContentValues ucv = new ContentValues();
                    ucv.put("updated_at", now);
                    db.update("ai_conversations", ucv, "id = ?", new String[]{convId});
                    db.setTransactionSuccessful();
                } finally {
                    db.endTransaction();
                }
            }
            JSONObject msg = new JSONObject()
                    .put("id", id)
                    .put("conversationId", convId)
                    .put("role", role)
                    .put("content", content)
                    .put("provider", provider)
                    .put("modelId", modelId)
                    .put("metadata", new JSONObject(metaJson))
                    .put("createdAt", now)
                    .put("updatedAt", now);
            return jsonOk(new JSONObject().put("message", msg));
        } catch (Exception e) {
            return jsonErr("APPEND_FAILED", "Failed to save message");
        }
    }

    public String listMessages(String conversationId, int limit) {
        if (!isValidId(conversationId)) return jsonErr("INVALID_CONVERSATION", "Invalid conversation ID");
        int safeLimit = Math.max(1, Math.min(500, limit <= 0 ? 100 : limit));
        JSONArray arr = new JSONArray();
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getReadableDatabase();
                try (Cursor c = db.rawQuery(
                        "SELECT id, conversation_id, role, content, provider, model_id, metadata_json, created_at, updated_at " +
                                "FROM ai_messages WHERE conversation_id = ? AND is_deleted = 0 " +
                                "ORDER BY created_at ASC LIMIT ?",
                        new String[]{conversationId, String.valueOf(safeLimit)}
                )) {
                    while (c.moveToNext()) {
                        JSONObject meta;
                        try {
                            meta = new JSONObject(c.getString(6));
                        } catch (Exception ignored) {
                            meta = new JSONObject();
                        }
                        arr.put(new JSONObject()
                                .put("id", c.getString(0))
                                .put("conversationId", c.getString(1))
                                .put("role", c.getString(2))
                                .put("content", c.getString(3))
                                .put("provider", c.getString(4))
                                .put("modelId", c.getString(5))
                                .put("metadata", meta)
                                .put("createdAt", c.getLong(7))
                                .put("updatedAt", c.getLong(8)));
                    }
                }
                return jsonOk(new JSONObject().put("messages", arr));
            } catch (Exception e) {
                return jsonErr("LIST_FAILED", "Failed to list messages");
            }
        }
    }

    // ==================== 3. EDUCATIONAL MEMORY (CONSENT-GATED) ====================

    public String upsertMemory(String payloadJson) {
        try {
            if (payloadJson == null || payloadJson.isEmpty()) return jsonErr("INVALID_PAYLOAD", "Empty memory payload");
            JSONObject in = new JSONObject(payloadJson);
            boolean consentGranted = in.optBoolean("consentGranted", false);
            if (!consentGranted) {
                return jsonErr("CONSENT_REQUIRED", "Explicit user consent is required before saving memory");
            }
            String category = cleanStr(in.optString("category", ""), 40).toLowerCase();
            if (!ALLOWED_MEMORY_CATEGORIES.contains(category)) {
                return jsonErr("INVALID_CATEGORY", "Unsupported memory category");
            }
            String memoryKey = cleanStr(in.optString("memoryKey", ""), 64);
            String content = cleanStr(in.optString("content", ""), MAX_MEMORY_CHARS);
            if (content.isEmpty()) {
                return jsonErr("INVALID_CONTENT", "Memory content cannot be empty");
            }
            if (containsSecretLikeText(content) || containsSecretLikeText(memoryKey)
                    || SENSITIVE_PREF_KEY_PATTERN.matcher(memoryKey).find()) {
                return jsonErr("SECRET_REJECTED", "Sensitive or credential-like data cannot be stored in AI memory");
            }
            String source = cleanStr(in.optString("source", "user"), 24);
            if (!"user".equals(source) && !"assistant_confirmed".equals(source)) {
                source = "user";
            }
            boolean isActive = in.optBoolean("isActive", true);
            String id = cleanStr(in.optString("id", ""), 80);
            if (id.isEmpty()) id = newId("mem");
            if (!isValidId(id)) return jsonErr("INVALID_ID", "Invalid memory ID");
            long now = System.currentTimeMillis();
            long createdAt = now;

            synchronized (dbLock) {
                SQLiteDatabase db = getWritableDatabase();
                try (Cursor c = db.rawQuery("SELECT created_at FROM ai_memory WHERE id = ?", new String[]{id})) {
                    if (c.moveToFirst()) createdAt = c.getLong(0);
                }
                ContentValues cv = new ContentValues();
                cv.put("id", id);
                cv.put("category", category);
                cv.put("memory_key", memoryKey);
                cv.put("content", content);
                cv.put("source", source);
                cv.put("consent_granted", 1);
                cv.put("is_active", isActive ? 1 : 0);
                cv.put("created_at", createdAt);
                cv.put("updated_at", now);
                long rowId = db.insertWithOnConflict("ai_memory", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                if (rowId == -1L) return jsonErr("SAVE_FAILED", "Failed to persist memory entry");
            }
            JSONObject mem = new JSONObject()
                    .put("id", id)
                    .put("category", category)
                    .put("memoryKey", memoryKey)
                    .put("content", content)
                    .put("source", source)
                    .put("consentGranted", true)
                    .put("isActive", isActive)
                    .put("createdAt", createdAt)
                    .put("updatedAt", now);
            return jsonOk(new JSONObject().put("memory", mem));
        } catch (Exception e) {
            return jsonErr("SAVE_FAILED", "Failed to save memory");
        }
    }

    public String listMemories(String categoryFilter, boolean activeOnly) {
        JSONArray arr = new JSONArray();
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getReadableDatabase();
                String cleanCat = cleanStr(categoryFilter, 40).toLowerCase();
                boolean hasCat = !cleanCat.isEmpty() && ALLOWED_MEMORY_CATEGORIES.contains(cleanCat);
                String sql;
                String[] args;
                if (hasCat && activeOnly) {
                    sql = "SELECT id, category, memory_key, content, source, consent_granted, is_active, created_at, updated_at FROM ai_memory WHERE category = ? AND is_active = 1 ORDER BY updated_at DESC";
                    args = new String[]{cleanCat};
                } else if (hasCat) {
                    sql = "SELECT id, category, memory_key, content, source, consent_granted, is_active, created_at, updated_at FROM ai_memory WHERE category = ? ORDER BY updated_at DESC";
                    args = new String[]{cleanCat};
                } else if (activeOnly) {
                    sql = "SELECT id, category, memory_key, content, source, consent_granted, is_active, created_at, updated_at FROM ai_memory WHERE is_active = 1 ORDER BY updated_at DESC";
                    args = null;
                } else {
                    sql = "SELECT id, category, memory_key, content, source, consent_granted, is_active, created_at, updated_at FROM ai_memory ORDER BY updated_at DESC";
                    args = null;
                }
                try (Cursor c = db.rawQuery(sql, args)) {
                    while (c.moveToNext()) {
                        arr.put(new JSONObject()
                                .put("id", c.getString(0))
                                .put("category", c.getString(1))
                                .put("memoryKey", c.getString(2))
                                .put("content", c.getString(3))
                                .put("source", c.getString(4))
                                .put("consentGranted", c.getInt(5) != 0)
                                .put("isActive", c.getInt(6) != 0)
                                .put("createdAt", c.getLong(7))
                                .put("updatedAt", c.getLong(8)));
                    }
                }
                return jsonOk(new JSONObject().put("memories", arr));
            } catch (Exception e) {
                return jsonErr("LIST_FAILED", "Failed to list memories");
            }
        }
    }

    public String deleteMemory(String id) {
        if (!isValidId(id)) return jsonErr("INVALID_ID", "Invalid memory ID");
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getWritableDatabase();
                int rows = db.delete("ai_memory", "id = ?", new String[]{id});
                if (rows == 0) return jsonErr("NOT_FOUND", "Memory entry not found");
                return jsonOk(new JSONObject().put("id", id).put("deleted", true));
            } catch (Exception e) {
                return jsonErr("DELETE_FAILED", "Failed to delete memory");
            }
        }
    }

    // ==================== 4. PLAN BATCHES (UNDO SUPPORT) ====================

    public String savePlanBatch(String payloadJson) {
        try {
            if (payloadJson == null || payloadJson.isEmpty() || payloadJson.length() > MAX_PLAN_JSON_CHARS) {
                return jsonErr("INVALID_PAYLOAD", "Invalid plan batch payload");
            }
            JSONObject in = new JSONObject(payloadJson);
            String id = cleanStr(in.optString("id", ""), 80);
            if (id.isEmpty()) id = newId("aip");
            if (!isValidId(id)) return jsonErr("INVALID_ID", "Invalid plan batch ID");
            String convId = cleanStr(in.optString("conversationId", ""), 80);
            String title = cleanStr(in.optString("title", "برنامه پیشنهادی AI"), MAX_TITLE_CHARS);
            String status = cleanStr(in.optString("status", "proposed"), 24).toLowerCase();
            if (!ALLOWED_PLAN_STATUSES.contains(status)) {
                return jsonErr("INVALID_STATUS", "Unsupported plan batch status");
            }
            JSONArray proposed = in.optJSONArray("proposedTasks");
            JSONArray appliedIds = in.optJSONArray("appliedTaskIds");
            JSONArray prevSnap = in.optJSONArray("previousTasksSnapshot");
            String proposedJson = proposed != null ? proposed.toString() : "[]";
            String appliedJson = appliedIds != null ? appliedIds.toString() : "[]";
            String prevJson = prevSnap != null ? prevSnap.toString() : "[]";
            if (proposedJson.length() > MAX_PLAN_JSON_CHARS || prevJson.length() > MAX_PLAN_JSON_CHARS) {
                return jsonErr("TOO_LARGE", "Plan batch JSON exceeds limit");
            }
            long now = System.currentTimeMillis();
            long createdAt = now;
            long appliedAt = in.optLong("appliedAt", "applied".equals(status) ? now : 0L);
            long undoneAt = in.optLong("undoneAt", "undone".equals(status) ? now : 0L);

            synchronized (dbLock) {
                SQLiteDatabase db = getWritableDatabase();
                try (Cursor c = db.rawQuery("SELECT created_at FROM ai_plan_batches WHERE id = ?", new String[]{id})) {
                    if (c.moveToFirst()) createdAt = c.getLong(0);
                }
                ContentValues cv = new ContentValues();
                cv.put("id", id);
                cv.put("conversation_id", convId);
                cv.put("title", title);
                cv.put("status", status);
                cv.put("proposed_tasks_json", proposedJson);
                cv.put("applied_task_ids_json", appliedJson);
                cv.put("previous_tasks_snapshot_json", prevJson);
                cv.put("applied_at", appliedAt);
                cv.put("undone_at", undoneAt);
                cv.put("created_at", createdAt);
                cv.put("updated_at", now);
                long rowId = db.insertWithOnConflict("ai_plan_batches", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                if (rowId == -1L) return jsonErr("SAVE_FAILED", "Failed to persist plan batch");
            }
            return jsonOk(new JSONObject().put("batch", new JSONObject()
                    .put("id", id)
                    .put("conversationId", convId)
                    .put("title", title)
                    .put("status", status)
                    .put("proposedTasks", new JSONArray(proposedJson))
                    .put("appliedTaskIds", new JSONArray(appliedJson))
                    .put("previousTasksSnapshot", new JSONArray(prevJson))
                    .put("appliedAt", appliedAt)
                    .put("undoneAt", undoneAt)
                    .put("createdAt", createdAt)
                    .put("updatedAt", now)));
        } catch (Exception e) {
            return jsonErr("SAVE_FAILED", "Failed to save plan batch");
        }
    }

    public String updatePlanBatchStatus(String id, String status, String appliedTaskIdsJson, String previousSnapshotJson) {
        if (!isValidId(id)) return jsonErr("INVALID_ID", "Invalid plan batch ID");
        String safeStatus = cleanStr(status, 24).toLowerCase();
        if (!ALLOWED_PLAN_STATUSES.contains(safeStatus)) {
            return jsonErr("INVALID_STATUS", "Unsupported plan batch status");
        }
        long now = System.currentTimeMillis();
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getWritableDatabase();
                ContentValues cv = new ContentValues();
                cv.put("status", safeStatus);
                cv.put("updated_at", now);
                if (appliedTaskIdsJson != null && !appliedTaskIdsJson.isEmpty()) {
                    cv.put("applied_task_ids_json", new JSONArray(appliedTaskIdsJson).toString());
                }
                if (previousSnapshotJson != null && !previousSnapshotJson.isEmpty()) {
                    String safePrev = new JSONArray(previousSnapshotJson).toString();
                    if (safePrev.length() <= MAX_PLAN_JSON_CHARS) {
                        cv.put("previous_tasks_snapshot_json", safePrev);
                    }
                }
                if ("applied".equals(safeStatus)) cv.put("applied_at", now);
                if ("undone".equals(safeStatus)) cv.put("undone_at", now);
                int rows = db.update("ai_plan_batches", cv, "id = ?", new String[]{id});
                if (rows == 0) return jsonErr("NOT_FOUND", "Plan batch not found");
                return jsonOk(new JSONObject().put("id", id).put("status", safeStatus).put("updatedAt", now));
            } catch (Exception e) {
                return jsonErr("UPDATE_FAILED", "Failed to update plan batch status");
            }
        }
    }

    public String listPlanBatches(int limit) {
        int safeLimit = Math.max(1, Math.min(200, limit <= 0 ? 50 : limit));
        JSONArray arr = new JSONArray();
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getReadableDatabase();
                try (Cursor c = db.rawQuery(
                        "SELECT id, conversation_id, title, status, proposed_tasks_json, applied_task_ids_json, " +
                                "previous_tasks_snapshot_json, applied_at, undone_at, created_at, updated_at " +
                                "FROM ai_plan_batches ORDER BY updated_at DESC LIMIT ?",
                        new String[]{String.valueOf(safeLimit)}
                )) {
                    while (c.moveToNext()) {
                        arr.put(new JSONObject()
                                .put("id", c.getString(0))
                                .put("conversationId", c.getString(1))
                                .put("title", c.getString(2))
                                .put("status", c.getString(3))
                                .put("proposedTasks", safeJsonArray(c.getString(4)))
                                .put("appliedTaskIds", safeJsonArray(c.getString(5)))
                                .put("previousTasksSnapshot", safeJsonArray(c.getString(6)))
                                .put("appliedAt", c.getLong(7))
                                .put("undoneAt", c.getLong(8))
                                .put("createdAt", c.getLong(9))
                                .put("updatedAt", c.getLong(10)));
                    }
                }
                return jsonOk(new JSONObject().put("batches", arr));
            } catch (Exception e) {
                return jsonErr("LIST_FAILED", "Failed to list plan batches");
            }
        }
    }

    private static JSONArray safeJsonArray(String raw) {
        try {
            return (raw != null && !raw.isEmpty()) ? new JSONArray(raw) : new JSONArray();
        } catch (Exception ignored) {
            return new JSONArray();
        }
    }

    // ==================== 5. USER PREFERENCES (NO SECRETS) ====================

    public String setPreference(String prefKey, String valueJson) {
        if (prefKey == null || !SAFE_PREF_KEY.matcher(prefKey).matches()) {
            return jsonErr("INVALID_KEY", "Invalid AI preference key");
        }
        if (SENSITIVE_PREF_KEY_PATTERN.matcher(prefKey).find()) {
            return jsonErr("SECRET_REJECTED", "Secrets and API keys must use SecureAiKeyStore");
        }
        if (valueJson == null || valueJson.length() > MAX_PREF_CHARS) {
            return jsonErr("INVALID_VALUE", "Invalid AI preference value");
        }
        if (containsSecretLikeText(valueJson)) {
            return jsonErr("SECRET_REJECTED", "Credential-like values are not allowed in AI preferences");
        }
        long now = System.currentTimeMillis();
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getWritableDatabase();
                ContentValues cv = new ContentValues();
                cv.put("pref_key", prefKey);
                cv.put("pref_value_json", valueJson);
                cv.put("updated_at", now);
                long rowId = db.insertWithOnConflict("ai_user_preferences", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
                if (rowId == -1L) return jsonErr("SAVE_FAILED", "Failed to persist preference");
                return jsonOk(new JSONObject().put("key", prefKey).put("updatedAt", now));
            } catch (Exception e) {
                return jsonErr("SAVE_FAILED", "Failed to save preference");
            }
        }
    }

    public String getPreference(String prefKey) {
        if (prefKey == null || !SAFE_PREF_KEY.matcher(prefKey).matches()) {
            return jsonErr("INVALID_KEY", "Invalid AI preference key");
        }
        synchronized (dbLock) {
            try {
                SQLiteDatabase db = getReadableDatabase();
                try (Cursor c = db.rawQuery(
                        "SELECT pref_value_json, updated_at FROM ai_user_preferences WHERE pref_key = ?",
                        new String[]{prefKey}
                )) {
                    if (c.moveToFirst()) {
                        return jsonOk(new JSONObject()
                                .put("found", true)
                                .put("key", prefKey)
                                .put("valueJson", c.getString(0))
                                .put("updatedAt", c.getLong(1)));
                    }
                    return jsonOk(new JSONObject().put("found", false).put("key", prefKey));
                }
            } catch (Exception e) {
                return jsonErr("READ_FAILED", "Failed to read preference");
            }
        }
    }
}
