package com.smarttestsheet.app.widget;

import android.content.Context;
import android.util.Log;

import com.smarttestsheet.app.MainActivity;
import com.smarttestsheet.app.NotificationHelper;
import com.smarttestsheet.app.SmartTestDatabase;
import com.smarttestsheet.app.applock.FocusAppLockManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.ZoneId;
import java.util.UUID;

/**
 * Thread-safe, atomic native timer controller for home screen widgets.
 * Prevents duplicate timer sessions and conflicting concurrent transitions,
 * locks overnight studyDateKey to the session's original start date, and writes
 * directly to SmartTestDatabase (sts_v5_db).
 */
public final class WidgetTimerController {
    private static final String TAG = "WidgetTimerController";
    private static final Object TIMER_LOCK = new Object();
    private static final long MIN_COMMIT_SEC = 1L;
    private static final long MAX_SESSION_SEC = WidgetDataRepository.TIMER_MAX_SESSION_SEC;

    public static final class ActionResult {
        public final boolean ok;
        public final String reason;
        public final String sessionId;
        public final String studyDateKey;
        public final long elapsedSec;

        ActionResult(boolean ok, String reason, String sessionId, String studyDateKey, long elapsedSec) {
            this.ok = ok;
            this.reason = reason;
            this.sessionId = sessionId;
            this.studyDateKey = studyDateKey;
            this.elapsedSec = elapsedSec;
        }
    }

    private WidgetTimerController() {}

    public static ActionResult handleStart(Context context, String taskId, String subjectId) {
        return handleStart(context, SmartTestDatabase.getInstance(context), taskId, subjectId, System.currentTimeMillis(), ZoneId.systemDefault(), true);
    }

    public static ActionResult handlePause(Context context, String expectedSessionId) {
        return handlePause(context, SmartTestDatabase.getInstance(context), expectedSessionId, System.currentTimeMillis(), ZoneId.systemDefault(), true);
    }

    public static ActionResult handleResume(Context context, String expectedSessionId) {
        return handleResume(context, SmartTestDatabase.getInstance(context), expectedSessionId, System.currentTimeMillis(), ZoneId.systemDefault(), true);
    }

    public static ActionResult handleStop(Context context, String expectedSessionId) {
        return handleStop(context, SmartTestDatabase.getInstance(context), expectedSessionId, System.currentTimeMillis(), ZoneId.systemDefault(), true);
    }

    // --- Testable package-accessible entrypoints ---

    static ActionResult handleStart(
            Context context, SmartTestDatabase db, String taskId, String subjectId,
            long nowMs, ZoneId zone, boolean notifySystem
    ) {
        synchronized (TIMER_LOCK) {
            try {
                JSONObject root = loadOrEmptyRoot(db);
                JSONObject existingFocus = root.optJSONObject("focus");
                if (existingFocus != null && "work".equals(existingFocus.optString("phase", ""))) {
                    // Reject duplicate start if a study session is already active (running or paused)
                    return new ActionResult(false, "already_running",
                            existingFocus.optString("sessionId", ""),
                            WidgetDataRepository.resolveFocusStudyDateKey(existingFocus, zone),
                            WidgetDataRepository.computeFocusElapsedSec(existingFocus, nowMs));
                }

                String cleanTaskId = WidgetDeepLink.sanitizeTaskId(taskId);
                long catId = parsePositiveLong(subjectId);
                Object storedTaskId = 0;

                if (!cleanTaskId.isEmpty()) {
                    JSONObject task = findTaskById(root.optJSONArray("tasks"), cleanTaskId);
                    if (task != null) {
                        storedTaskId = task.opt("id");
                        long tCat = task.optLong("catId", 0L);
                        if (tCat > 0L) catId = tCat;
                    }
                }

                String sessionId = "ses_w_" + Long.toString(nowMs, 36) + "_" + UUID.randomUUID().toString().substring(0, 6);
                String studyDateKey = WidgetFormatters.currentDateKey(nowMs, zone);
                JSONObject settings = root.optJSONObject("settings");
                long idleHours = settings != null ? Math.max(1L, settings.optLong("idleHours", 3L)) : 3L;

                JSONObject seg = new JSONObject();
                seg.put("startTs", nowMs);
                seg.put("endTs", 0L);
                JSONArray segs = new JSONArray();
                segs.put(seg);

                JSONObject focus = new JSONObject();
                focus.put("phase", "work");
                focus.put("state", "running");
                focus.put("sessionId", sessionId);
                focus.put("studyDateKey", studyDateKey);
                focus.put("taskId", storedTaskId);
                focus.put("catId", catId);
                focus.put("isPom", false);
                focus.put("startedAt", nowMs);
                focus.put("originStartedAt", nowMs);
                focus.put("endAt", 0L);
                focus.put("cycle", 0);
                focus.put("pausedElapsedSec", 0.0);
                focus.put("isPaused", false);
                focus.put("segments", segs);
                focus.put("idleWarnSec", idleHours * 3600L);
                focus.put("updatedAt", nowMs);

                root.put("focus", focus);
                touchMetaUpdatedAt(root, nowMs);

                if (!db.putKv("sts_v5_db", root.toString())) {
                    return new ActionResult(false, "persist_failed", "", studyDateKey, 0L);
                }

                if (notifySystem && context != null) {
                    NotificationHelper.cancelBreakAlarm(context);
                    syncRunningNotification(context, root, focus, nowMs);
                    MainActivity.notifyDatabaseReloadFromNative();
                }
                return new ActionResult(true, "started", sessionId, studyDateKey, 0L);
            } catch (Exception e) {
                Log.e(TAG, "handleStart failed", e);
                return new ActionResult(false, "error", "", "", 0L);
            }
        }
    }

    static ActionResult handlePause(
            Context context, SmartTestDatabase db, String expectedSessionId,
            long nowMs, ZoneId zone, boolean notifySystem
    ) {
        synchronized (TIMER_LOCK) {
            try {
                JSONObject root = loadOrEmptyRoot(db);
                JSONObject focus = root.optJSONObject("focus");
                if (focus == null || !"work".equals(focus.optString("phase", ""))) {
                    return new ActionResult(false, "not_running", "", "", 0L);
                }
                String curSid = focus.optString("sessionId", "").trim();
                if (!matchesExpectedSession(expectedSessionId, curSid)) {
                    return new ActionResult(false, "session_mismatch", curSid, "", 0L);
                }
                if (focus.optBoolean("isPaused", false)) {
                    return new ActionResult(false, "already_paused", curSid,
                            WidgetDataRepository.resolveFocusStudyDateKey(focus, zone),
                            WidgetDataRepository.computeFocusElapsedSec(focus, nowMs));
                }

                String studyDateKey = WidgetDataRepository.resolveFocusStudyDateKey(focus, zone);
                if (studyDateKey.isEmpty()) {
                    studyDateKey = WidgetFormatters.currentDateKey(nowMs, zone);
                }
                JSONArray segs = ensureSegmentsArray(focus);
                closeOpenSegment(segs, focus.optLong("startedAt", nowMs), nowMs);
                long elapsedSec = computeClosedSegmentsSec(segs);

                focus.put("studyDateKey", studyDateKey);
                focus.put("segments", segs);
                focus.put("pausedElapsedSec", (double) elapsedSec);
                if (focus.optBoolean("isPom", false) && focus.optLong("endAt", 0L) > 0L) {
                    focus.put("pomRemainingMs", Math.max(1000L, focus.optLong("endAt", 0L) - nowMs));
                }
                focus.put("isPaused", true);
                focus.put("state", "paused");
                focus.put("updatedAt", nowMs);

                touchMetaUpdatedAt(root, nowMs);
                if (!db.putKv("sts_v5_db", root.toString())) {
                    return new ActionResult(false, "persist_failed", curSid, studyDateKey, elapsedSec);
                }

                if (notifySystem && context != null) {
                    NotificationHelper.clearTimerNotification(context);
                    FocusAppLockManager.onSessionPausedChanged(context, curSid, true, focus.optLong("endAt", 0L));
                    MainActivity.notifyDatabaseReloadFromNative();
                }
                return new ActionResult(true, "paused", curSid, studyDateKey, elapsedSec);
            } catch (Exception e) {
                Log.e(TAG, "handlePause failed", e);
                return new ActionResult(false, "error", "", "", 0L);
            }
        }
    }

    static ActionResult handleResume(
            Context context, SmartTestDatabase db, String expectedSessionId,
            long nowMs, ZoneId zone, boolean notifySystem
    ) {
        synchronized (TIMER_LOCK) {
            try {
                JSONObject root = loadOrEmptyRoot(db);
                JSONObject focus = root.optJSONObject("focus");
                if (focus == null || !"work".equals(focus.optString("phase", ""))) {
                    return new ActionResult(false, "not_running", "", "", 0L);
                }
                String curSid = focus.optString("sessionId", "").trim();
                if (!matchesExpectedSession(expectedSessionId, curSid)) {
                    return new ActionResult(false, "session_mismatch", curSid, "", 0L);
                }
                if (!focus.optBoolean("isPaused", false)) {
                    return new ActionResult(false, "already_running", curSid,
                            WidgetDataRepository.resolveFocusStudyDateKey(focus, zone),
                            WidgetDataRepository.computeFocusElapsedSec(focus, nowMs));
                }

                // Preserve original overnight studyDateKey and originStartedAt!
                String studyDateKey = WidgetDataRepository.resolveFocusStudyDateKey(focus, zone);
                if (studyDateKey.isEmpty()) {
                    studyDateKey = WidgetFormatters.currentDateKey(nowMs, zone);
                }
                JSONArray segs = ensureClosedSegmentsOnly(focus);
                JSONObject openSeg = new JSONObject();
                openSeg.put("startTs", nowMs);
                openSeg.put("endTs", 0L);
                segs.put(openSeg);

                focus.put("studyDateKey", studyDateKey);
                focus.put("segments", segs);
                focus.put("startedAt", nowMs);
                if (focus.optBoolean("isPom", false)) {
                    long rem = Math.max(1000L, focus.optLong("pomRemainingMs", 25L * 60_000L));
                    focus.put("endAt", nowMs + rem);
                }
                focus.put("isPaused", false);
                focus.put("state", "running");
                focus.put("updatedAt", nowMs);

                touchMetaUpdatedAt(root, nowMs);
                if (!db.putKv("sts_v5_db", root.toString())) {
                    return new ActionResult(false, "persist_failed", curSid, studyDateKey, 0L);
                }

                long elapsed = WidgetDataRepository.computeFocusElapsedSec(focus, nowMs);
                if (notifySystem && context != null) {
                    syncRunningNotification(context, root, focus, nowMs);
                    FocusAppLockManager.onSessionPausedChanged(context, curSid, false, focus.optLong("endAt", 0L));
                    MainActivity.notifyDatabaseReloadFromNative();
                }
                return new ActionResult(true, "resumed", curSid, studyDateKey, elapsed);
            } catch (Exception e) {
                Log.e(TAG, "handleResume failed", e);
                return new ActionResult(false, "error", "", "", 0L);
            }
        }
    }

    static ActionResult handleStop(
            Context context, SmartTestDatabase db, String expectedSessionId,
            long nowMs, ZoneId zone, boolean notifySystem
    ) {
        synchronized (TIMER_LOCK) {
            try {
                JSONObject root = loadOrEmptyRoot(db);
                JSONObject focus = root.optJSONObject("focus");
                if (focus == null) {
                    return new ActionResult(false, "idle", "", "", 0L);
                }
                String phase = focus.optString("phase", "work");
                String curSid = focus.optString("sessionId", "").trim();
                if ("work".equals(phase) && !matchesExpectedSession(expectedSessionId, curSid)) {
                    return new ActionResult(false, "session_mismatch", curSid, "", 0L);
                }

                String studyDateKey = "";
                long committedSec = 0L;

                if ("work".equals(phase)) {
                    studyDateKey = WidgetDataRepository.resolveFocusStudyDateKey(focus, zone);
                    if (studyDateKey.isEmpty()) {
                        studyDateKey = WidgetFormatters.currentDateKey(nowMs, zone);
                    }
                    long originStartedAt = focus.optLong("originStartedAt", 0L);
                    if (originStartedAt <= 0L) {
                        originStartedAt = focus.optLong("startedAt", nowMs);
                    }

                    JSONArray segs = ensureSegmentsArray(focus);
                    if (!focus.optBoolean("isPaused", false)) {
                        closeOpenSegment(segs, focus.optLong("startedAt", nowMs), nowMs);
                    }
                    committedSec = computeClosedSegmentsSec(segs);
                    if (committedSec >= MIN_COMMIT_SEC) {
                        appendSessionIfNotDuplicate(root, focus, curSid, studyDateKey, originStartedAt, nowMs, segs, committedSec);
                        incrementLinkedTaskSpent(root, focus.opt("taskId"), committedSec, nowMs);
                    }
                }

                if (!curSid.isEmpty()) {
                    markFocusSessionCompleted(root, curSid, nowMs);
                }
                root.put("focus", JSONObject.NULL);
                touchMetaUpdatedAt(root, nowMs);

                if (!db.putKv("sts_v5_db", root.toString())) {
                    return new ActionResult(false, "persist_failed", curSid, studyDateKey, 0L);
                }

                if (notifySystem && context != null) {
                    NotificationHelper.cancelBreakAlarm(context);
                    NotificationHelper.clearTimerNotification(context);
                    FocusAppLockManager.onSessionEndedOrCancelled(context, curSid);
                    MainActivity.notifyDatabaseReloadFromNative();
                }
                return new ActionResult(true, "work".equals(phase) ? "stopped" : "break_cancelled", curSid, studyDateKey, committedSec);
            } catch (Exception e) {
                Log.e(TAG, "handleStop failed", e);
                return new ActionResult(false, "error", "", "", 0L);
            }
        }
    }

    private static void appendSessionIfNotDuplicate(
            JSONObject root, JSONObject focus, String sessionId, String studyDateKey,
            long originStartedAt, long endMs, JSONArray segs, long durationSec
    ) throws Exception {
        JSONArray sessions = root.optJSONArray("sessions");
        if (sessions == null) {
            sessions = new JSONArray();
            root.put("sessions", sessions);
        }
        if (!sessionId.isEmpty()) {
            for (int i = 0; i < sessions.length(); i++) {
                JSONObject s = sessions.optJSONObject(i);
                if (s != null && sessionId.equals(s.optString("focusSessionId", "").trim())) {
                    return; // Duplicate stop guard
                }
            }
        }
        JSONObject rec = new JSONObject();
        rec.put("id", !sessionId.isEmpty() ? sessionId : ("ses_w_" + nowId()));
        rec.put("focusSessionId", sessionId);
        rec.put("studyDateKey", studyDateKey);
        rec.put("originStartedAt", originStartedAt);
        rec.put("startTs", originStartedAt);
        rec.put("endTs", Math.max(originStartedAt, endMs));
        rec.put("segments", segs);
        rec.put("durationSec", Math.min(MAX_SESSION_SEC, durationSec));
        rec.put("catId", focus.optLong("catId", 0L));
        rec.put("taskId", focus.opt("taskId") != null ? focus.opt("taskId") : 0);
        rec.put("mode", focus.optBoolean("isPom", false) ? "pom" : "free");
        rec.put("updatedAt", endMs);
        sessions.put(rec);
    }

    private static void incrementLinkedTaskSpent(JSONObject root, Object taskIdObj, long addSec, long nowMs) throws Exception {
        String tid = (taskIdObj != null && !JSONObject.NULL.equals(taskIdObj)) ? String.valueOf(taskIdObj).trim() : "";
        if (tid.isEmpty() || "0".equals(tid) || addSec <= 0L) return;
        JSONObject task = findTaskById(root.optJSONArray("tasks"), tid);
        if (task == null) return;
        long prev = Math.max(0L, Math.round(task.optDouble("spent", 0.0)));
        task.put("spent", Math.min(MAX_SESSION_SEC, prev + addSec));
        task.put("spentUpdatedAt", nowMs);
        task.put("updatedAt", nowMs);
    }

    private static void markFocusSessionCompleted(JSONObject root, String sessionId, long nowMs) throws Exception {
        JSONObject meta = root.optJSONObject("meta");
        if (meta == null) {
            meta = new JSONObject();
            root.put("meta", meta);
        }
        JSONObject map = meta.optJSONObject("completedFocusSessions");
        if (map == null) {
            map = new JSONObject();
            meta.put("completedFocusSessions", map);
        }
        map.put(sessionId, nowMs);
    }

    private static void touchMetaUpdatedAt(JSONObject root, long nowMs) throws Exception {
        JSONObject meta = root.optJSONObject("meta");
        if (meta == null) {
            meta = new JSONObject();
            root.put("meta", meta);
        }
        long prev = meta.optLong("updatedAt", 0L);
        meta.put("updatedAt", Math.max(nowMs, prev + 1L));
    }

    private static JSONObject loadOrEmptyRoot(SmartTestDatabase db) throws Exception {
        String raw = db.getKv("sts_v5_db");
        if (raw != null && raw.trim().startsWith("{")) {
            return new JSONObject(raw);
        }
        JSONObject empty = new JSONObject();
        empty.put("version", 5);
        empty.put("settings", new JSONObject());
        empty.put("categories", new JSONArray());
        empty.put("tasks", new JSONArray());
        empty.put("sessions", new JSONArray());
        empty.put("studyAdjustments", new JSONArray());
        empty.put("exams", new JSONArray());
        empty.put("cards", new JSONArray());
        empty.put("notes", new JSONArray());
        empty.put("legacyLog", new JSONObject());
        empty.put("meta", new JSONObject());
        return empty;
    }

    private static JSONArray ensureSegmentsArray(JSONObject focus) throws Exception {
        JSONArray segs = focus.optJSONArray("segments");
        if (segs != null && segs.length() > 0) return new JSONArray(segs.toString());
        JSONArray fresh = new JSONArray();
        long st = focus.optLong("startedAt", 0L);
        if (st > 0L) {
            JSONObject s = new JSONObject();
            s.put("startTs", st);
            s.put("endTs", 0L);
            fresh.put(s);
        }
        return fresh;
    }

    private static JSONArray ensureClosedSegmentsOnly(JSONObject focus) throws Exception {
        JSONArray src = focus.optJSONArray("segments");
        JSONArray out = new JSONArray();
        if (src != null) {
            for (int i = 0; i < src.length(); i++) {
                JSONObject s = src.optJSONObject(i);
                if (s != null && s.optLong("startTs", 0L) > 0L && s.optLong("endTs", 0L) > s.optLong("startTs", 0L)) {
                    out.put(new JSONObject(s.toString()));
                }
            }
        }
        return out;
    }

    private static void closeOpenSegment(JSONArray segs, long fallbackStartMs, long nowMs) throws Exception {
        boolean closed = false;
        for (int i = 0; i < segs.length(); i++) {
            JSONObject s = segs.optJSONObject(i);
            if (s == null) continue;
            long st = s.optLong("startTs", 0L);
            long en = s.optLong("endTs", 0L);
            if (st > 0L && en <= 0L) {
                s.put("endTs", Math.max(st, nowMs));
                closed = true;
            }
        }
        if (!closed && fallbackStartMs > 0L) {
            JSONObject s = new JSONObject();
            s.put("startTs", fallbackStartMs);
            s.put("endTs", Math.max(fallbackStartMs, nowMs));
            segs.put(s);
        }
    }

    private static long computeClosedSegmentsSec(JSONArray segs) {
        double totalMs = 0.0;
        for (int i = 0; i < segs.length(); i++) {
            JSONObject s = segs.optJSONObject(i);
            if (s == null) continue;
            long st = s.optLong("startTs", 0L);
            long en = s.optLong("endTs", 0L);
            if (st > 0L && en > st) {
                totalMs += (en - st);
            }
        }
        return Math.min(MAX_SESSION_SEC, Math.max(0L, Math.round(totalMs / 1000.0)));
    }

    private static JSONObject findTaskById(JSONArray tasks, String id) {
        if (tasks == null || id == null || id.isEmpty()) return null;
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.optJSONObject(i);
            if (t == null) continue;
            String cur = t.has("id") && !t.isNull("id") ? String.valueOf(t.opt("id")).trim() : "";
            if (id.equals(cur)) return t;
        }
        return null;
    }

    private static boolean matchesExpectedSession(String expected, String actual) {
        if (expected == null || expected.trim().isEmpty()) return true;
        if (actual == null || actual.trim().isEmpty()) return true;
        return expected.trim().equals(actual.trim());
    }

    private static void syncRunningNotification(Context context, JSONObject root, JSONObject focus, long nowMs) {
        try {
            String title = "مطالعه آزاد";
            Object taskIdObj = focus.opt("taskId");
            String tid = (taskIdObj != null && !JSONObject.NULL.equals(taskIdObj)) ? String.valueOf(taskIdObj).trim() : "";
            if (!tid.isEmpty() && !"0".equals(tid)) {
                JSONObject t = findTaskById(root.optJSONArray("tasks"), tid);
                if (t != null) {
                    String tt = t.optString("title", "").trim();
                    if (!tt.isEmpty()) title = tt;
                }
            }
            long elapsedSec = WidgetDataRepository.computeFocusElapsedSec(focus, nowMs);
            JSONObject payload = new JSONObject();
            payload.put("ph", "w");
            payload.put("title", title);
            payload.put("start", nowMs - elapsedSec * 1000L);
            payload.put("end", focus.optBoolean("isPom", false) ? focus.optLong("endAt", 0L) : 0L);
            payload.put("brk", 5);
            payload.put("sid", focus.optString("sessionId", ""));
            NotificationHelper.showTimerNotification(context, payload.toString());
        } catch (Exception ignored) {
        }
    }

    private static long parsePositiveLong(String raw) {
        if (raw == null || raw.trim().isEmpty()) return 0L;
        try {
            long v = Long.parseLong(raw.trim());
            return v > 0L ? v : 0L;
        } catch (Exception e) {
            return 0L;
        }
    }

    private static String nowId() {
        return UUID.randomUUID().toString().replace("-", "").substring(0, 10);
    }
}
