package com.smarttestsheet.app.widget;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import com.smarttestsheet.app.R;
import com.smarttestsheet.app.SmartTestDatabase;
import com.smarttestsheet.app.ai.OfflineModelManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Shared native read-only repository powering all PAG Smart Sheet home screen widgets.
 * Reads directly from the single-source-of-truth SmartTestDatabase (sts_v5_db),
 * never creates a duplicate database, and never fabricates demo data.
 */
public final class WidgetDataRepository {
    private static final String TAG = "WidgetDataRepository";
    private static final String PREFS_CACHE = "sts_widget_prefs";
    private static final String KEY_LEGACY_WIDGET_JSON = "widget_json";
    private static final String KEY_LAST_VALID_DB_JSON = "last_valid_widget_db_json";
    static final long TIMER_MAX_SESSION_SEC = 16L * 3600L; // 57600s cap matching index.html
    private static final long MIN_SYNC_ACTIVE_SEC = 1L;

    private WidgetDataRepository() {}

    public static WidgetSnapshot load(Context context) {
        return load(context, System.currentTimeMillis(), ZoneId.systemDefault());
    }

    public static WidgetSnapshot load(Context context, long nowMs, ZoneId zone) {
        Context appCtx = context.getApplicationContext();
        String fallbackAppName = safeAppName(appCtx);
        boolean aiOfflineReady = checkOfflineAiReadySafely(appCtx);

        String dbJson = null;
        boolean usedFallbackCache = false;
        try {
            dbJson = SmartTestDatabase.getInstance(appCtx).getKv("sts_v5_db");
        } catch (Exception e) {
            Log.w(TAG, "Failed reading sts_v5_db for widgets", e);
        }

        if (isUsableJsonObject(dbJson)) {
            cacheLastValidDbJson(appCtx, dbJson);
        } else {
            SharedPreferences prefs = appCtx.getSharedPreferences(PREFS_CACHE, Context.MODE_PRIVATE);
            String cached = prefs.getString(KEY_LAST_VALID_DB_JSON, null);
            if (isUsableJsonObject(cached)) {
                dbJson = cached;
                usedFallbackCache = true;
            }
        }

        if (isUsableJsonObject(dbJson)) {
            try {
                return parseSnapshot(dbJson, fallbackAppName, nowMs, zone, usedFallbackCache, aiOfflineReady);
            } catch (Exception e) {
                Log.w(TAG, "Failed parsing widget DB snapshot", e);
            }
        }

        // Legacy widget_json fallback ONLY for already-pinned summary info before first DB write
        String legacyRaw = appCtx.getSharedPreferences(PREFS_CACHE, Context.MODE_PRIVATE)
                .getString(KEY_LEGACY_WIDGET_JSON, "");
        return buildMinimalEmptyOrLegacySnapshot(fallbackAppName, legacyRaw, nowMs, zone, aiOfflineReady);
    }

    /** Public test seam: parses any sts_v5_db JSON string directly without Android DB singleton. */
    public static WidgetSnapshot parseSnapshot(
            String dbJson,
            String fallbackAppName,
            long nowMs,
            ZoneId zone,
            boolean fromFallbackCache,
            boolean aiOfflineReady
    ) {
        ZoneId safeZone = zone != null ? zone : ZoneId.systemDefault();
        LocalDate todayDate = Instant.ofEpochMilli(nowMs).atZone(safeZone).toLocalDate();
        String todayKey = todayDate.toString();
        String todayJalali = WidgetFormatters.formatJalaliShort(todayDate);

        JSONObject root;
        try {
            root = new JSONObject(dbJson != null ? dbJson : "{}");
        } catch (Exception e) {
            return buildMinimalEmptyOrLegacySnapshot(fallbackAppName, "", nowMs, safeZone, aiOfflineReady);
        }

        JSONObject settings = root.optJSONObject("settings");
        JSONObject meta = root.optJSONObject("meta");
        JSONObject profile = root.optJSONObject("profile");
        boolean profileIsPrivate = profile != null && profile.optBoolean("isPrivate", false);

        String appName = settings != null ? nonEmpty(settings.optString("name", ""), fallbackAppName) : fallbackAppName;
        String themeId = settings != null ? nonEmpty(settings.optString("theme", "midnight"), "midnight") : "midnight";
        double dailyGoalHours = settings != null ? settings.optDouble("dailyGoalHours", 4.0) : 4.0;
        if (!Double.isFinite(dailyGoalHours) || dailyGoalHours <= 0.0) dailyGoalHours = 4.0;
        dailyGoalHours = Math.max(0.5, Math.min(24.0, dailyGoalHours));
        long dailyGoalSec = Math.round(dailyGoalHours * 3600.0);

        // Categories / Subjects
        Map<String, WidgetSnapshot.SubjectItem> subjectMap = new HashMap<>();
        List<WidgetSnapshot.SubjectItem> subjects = new ArrayList<>();
        JSONArray catsArr = root.optJSONArray("categories");
        if (catsArr != null) {
            for (int i = 0; i < catsArr.length(); i++) {
                JSONObject c = catsArr.optJSONObject(i);
                if (c == null) continue;
                String cid = normalizeId(c.opt("id"));
                if (cid.isEmpty()) continue;
                String cname = c.optString("name", "").trim();
                if (cname.isEmpty()) continue;
                String ccolor = sanitizeHexColor(c.optString("color", "#38bdf8"));
                WidgetSnapshot.SubjectItem si = new WidgetSnapshot.SubjectItem(cid, cname, ccolor);
                subjectMap.put(cid, si);
                subjects.add(si);
            }
        }

        // Tasks indexing + deletion check
        JSONArray tasksArr = root.optJSONArray("tasks");
        Map<String, JSONObject> taskById = new HashMap<>();
        if (tasksArr != null) {
            for (int i = 0; i < tasksArr.length(); i++) {
                JSONObject t = tasksArr.optJSONObject(i);
                if (t == null) continue;
                String tid = normalizeId(t.opt("id"));
                if (!tid.isEmpty()) taskById.put(tid, t);
            }
        }

        // Deduplicated sessions (matching index.html focusSessionId/id rules)
        List<JSONObject> dedupedSessions = deduplicateSessions(root.optJSONArray("sessions"));
        Set<String> sessionTaskIds = new HashSet<>();
        Map<String, Long> rawSecByDay = new HashMap<>();

        for (JSONObject s : dedupedSessions) {
            if (isSessionExcluded(s, taskById)) continue;
            double durD = s.optDouble("durationSec", 0.0);
            if (!Double.isFinite(durD) || durD <= 0.0 || durD > TIMER_MAX_SESSION_SEC) continue;
            long dur = Math.round(durD);
            String tid = normalizeId(s.opt("taskId"));
            if (!tid.isEmpty()) sessionTaskIds.add(tid);
            String sDay = resolveSessionStudyDateKey(s, safeZone);
            if (sDay.isEmpty()) continue;
            rawSecByDay.put(sDay, rawSecByDay.getOrDefault(sDay, 0L) + dur);
        }

        // Completed mode:'time' tasks attributed strictly to task.date (kind:'day') or doneDay (goal)
        if (tasksArr != null) {
            for (int i = 0; i < tasksArr.length(); i++) {
                JSONObject t = tasksArr.optJSONObject(i);
                if (t == null) continue;
                if (isTaskTimeExcluded(t)) continue;
                String tid = normalizeId(t.opt("id"));
                if (!tid.isEmpty() && sessionTaskIds.contains(tid)) continue;
                if (t.optBoolean("done", false) && "time".equals(t.optString("mode", ""))) {
                    String kind = t.optString("kind", "day");
                    String tDate = WidgetFormatters.normalizeDateKey(t.optString("date", ""));
                    String doneDay = WidgetFormatters.normalizeDateKey(t.optString("doneDay", ""));
                    String attrDay = ("day".equals(kind) && !tDate.isEmpty()) ? tDate : doneDay;
                    if (!attrDay.isEmpty()) {
                        long dur = WidgetFormatters.taskDurationSec(
                                t.optString("from", ""),
                                t.optString("to", "")
                        );
                        if (dur > 0L) {
                            rawSecByDay.put(attrDay, rawSecByDay.getOrDefault(attrDay, 0L) + dur);
                        }
                    }
                }
            }
        }

        // legacyLog
        JSONObject legacyLog = root.optJSONObject("legacyLog");
        if (legacyLog != null) {
            Iterator<String> keys = legacyLog.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                double v = legacyLog.optDouble(k, 0.0);
                if (!Double.isFinite(v) || v <= 0.0 || v > 86400.0) continue;
                String dk = WidgetFormatters.normalizeDateKey(k);
                if (!dk.isEmpty()) {
                    rawSecByDay.put(dk, rawSecByDay.getOrDefault(dk, 0L) + Math.round(v));
                }
            }
        }

        // Active focus timer (overnight start-date attribution!)
        WidgetSnapshot.TimerState timerState = WidgetSnapshot.TimerState.IDLE;
        String activeSessionId = "";
        String activeStudyDateKey = "";
        String activeTaskId = "";
        String activeTaskTitle = "";
        String activeSubjectName = "";
        long activeElapsedSec = 0L;
        long activeSegmentStartMs = 0L;
        long activePomEndMs = 0L;
        boolean activeIsPom = false;

        JSONObject focus = root.optJSONObject("focus");
        if (focus != null) {
            String phase = focus.optString("phase", "work");
            if ("work".equals(phase)) {
                boolean isPaused = focus.optBoolean("isPaused", false);
                timerState = isPaused ? WidgetSnapshot.TimerState.PAUSED : WidgetSnapshot.TimerState.RUNNING;
                activeSessionId = focus.optString("sessionId", "").trim();
                activeStudyDateKey = resolveFocusStudyDateKey(focus, safeZone);
                activeTaskId = normalizeId(focus.opt("taskId"));
                activeIsPom = focus.optBoolean("isPom", false);
                activePomEndMs = focus.optLong("endAt", 0L);

                JSONObject linkedTask = !activeTaskId.isEmpty() ? taskById.get(activeTaskId) : null;
                String catId = normalizeId(focus.opt("catId"));
                if (catId.isEmpty() && linkedTask != null) {
                    catId = normalizeId(linkedTask.opt("catId"));
                }
                WidgetSnapshot.SubjectItem subj = !catId.isEmpty() ? subjectMap.get(catId) : null;
                activeSubjectName = subj != null ? subj.name : "";
                activeTaskTitle = linkedTask != null ? linkedTask.optString("title", "").trim() : "مطالعه آزاد";

                activeElapsedSec = computeFocusElapsedSec(focus, nowMs);
                activeSegmentStartMs = resolveCurrentRunningSegmentStartMs(focus, nowMs);

                // Attribute live focus strictly to its original studyDateKey (unless task excluded)
                if (!activeStudyDateKey.isEmpty() && activeElapsedSec > 0L) {
                    boolean excl = linkedTask != null && isTaskTimeExcluded(linkedTask);
                    if (!excl) {
                        rawSecByDay.put(
                                activeStudyDateKey,
                                rawSecByDay.getOrDefault(activeStudyDateKey, 0L) + activeElapsedSec
                        );
                    }
                }
            } else if ("break".equals(phase)) {
                timerState = WidgetSnapshot.TimerState.BREAK;
                activeSessionId = focus.optString("sessionId", "").trim();
                activePomEndMs = focus.optLong("endAt", 0L);
                activeTaskTitle = "استراحت کوتاه";
            }
        }

        // Day-scoped studyAdjustments ONLY (never subtract scope='total' from daily/weekly!)
        Map<String, Long> dayAdjustments = computeDayScopedAdjustments(root.optJSONArray("studyAdjustments"));

        long todayStudySec = Math.max(0L, rawSecByDay.getOrDefault(todayKey, 0L) - dayAdjustments.getOrDefault(todayKey, 0L));
        int dailyGoalPct = dailyGoalSec > 0L
                ? (int) Math.min(100L, Math.round(todayStudySec * 100.0 / dailyGoalSec))
                : 0;

        // Current Persian Saturday-start week calendar & weekly total
        LocalDate weekStart = WidgetFormatters.weekStartSaturday(todayDate);
        List<WidgetSnapshot.DayActivity> weekCalendar = new ArrayList<>(7);
        long weekStudySec = 0L;
        for (int i = 0; i < 7; i++) {
            LocalDate d = weekStart.plusDays(i);
            String dk = d.toString();
            long daySec = Math.max(0L, rawSecByDay.getOrDefault(dk, 0L) - dayAdjustments.getOrDefault(dk, 0L));
            weekStudySec += daySec;
            weekCalendar.add(new WidgetSnapshot.DayActivity(
                    dk,
                    WidgetFormatters.shortWeekdayLabelSatIndex(i),
                    daySec,
                    dk.equals(todayKey),
                    daySec >= MIN_SYNC_ACTIVE_SEC,
                    daySec >= dailyGoalSec
            ));
        }

        // Official streak calculation (matches calcStreak() in index.html)
        int streak = calculateStreak(todayDate, dailyGoalSec, rawSecByDay, dayAdjustments);

        // Today's schedule tasks (sorted by start time for time-based tasks, then live tasks)
        List<JSONObject> rawTodayTasks = new ArrayList<>();
        if (tasksArr != null) {
            for (int i = 0; i < tasksArr.length(); i++) {
                JSONObject t = tasksArr.optJSONObject(i);
                if (t == null) continue;
                if (!"day".equals(t.optString("kind", "day"))) continue;
                String td = WidgetFormatters.normalizeDateKey(t.optString("date", ""));
                if (todayKey.equals(td)) {
                    rawTodayTasks.add(t);
                }
            }
        }
        Collections.sort(rawTodayTasks, Comparator.comparingInt((JSONObject t) -> {
            String mode = t.optString("mode", "time");
            if ("time".equals(mode)) {
                int m = WidgetFormatters.parseTimeMinutes(t.optString("from", ""));
                return m >= 0 ? m : 1500;
            }
            return 2000;
        }).thenComparing(t -> t.optString("title", "")));

        List<WidgetSnapshot.TaskItem> todayTasks = new ArrayList<>();
        int statVisibleTotal = 0;
        int statVisibleDone = 0;
        WidgetSnapshot.TaskItem nextTask = null;
        int nowMin = Instant.ofEpochMilli(nowMs).atZone(safeZone).getHour() * 60
                + Instant.ofEpochMilli(nowMs).atZone(safeZone).getMinute();

        // Pick next upcoming undone task (preferring earliest undone time task >= now-15m, else first undone)
        int nextTaskIdx = -1;
        for (int i = 0; i < rawTodayTasks.size(); i++) {
            JSONObject t = rawTodayTasks.get(i);
            if (t.optBoolean("done", false)) continue;
            if ("time".equals(t.optString("mode", "time"))) {
                int toMin = WidgetFormatters.parseTimeMinutes(t.optString("to", ""));
                if (toMin < 0 || toMin >= nowMin) {
                    nextTaskIdx = i;
                    break;
                }
            }
        }
        if (nextTaskIdx < 0) {
            for (int i = 0; i < rawTodayTasks.size(); i++) {
                if (!rawTodayTasks.get(i).optBoolean("done", false)) {
                    nextTaskIdx = i;
                    break;
                }
            }
        }

        for (int i = 0; i < rawTodayTasks.size(); i++) {
            JSONObject t = rawTodayTasks.get(i);
            String tid = normalizeId(t.opt("id"));
            String title = t.optString("title", "").trim();
            if (title.isEmpty()) title = "بدون عنوان";
            String cid = normalizeId(t.opt("catId"));
            WidgetSnapshot.SubjectItem subj = !cid.isEmpty() ? subjectMap.get(cid) : null;
            String subjName = subj != null ? subj.name : "";
            String subjColor = subj != null ? subj.colorHex : "#38bdf8";
            String mode = t.optString("mode", "time");
            String fromTime = t.optString("from", "");
            String toTime = t.optString("to", "");
            long durSec = "time".equals(mode)
                    ? WidgetFormatters.taskDurationSec(fromTime, toTime)
                    : Math.max(0L, Math.round(t.optDouble("spent", 0.0)));
            boolean done = t.optBoolean("done", false);
            boolean exStats = t.optBoolean("excludeFromStats", false);
            boolean exTime = t.optBoolean("excludeFromStudyTime", false);
            boolean isNext = (i == nextTaskIdx);

            WidgetSnapshot.TaskItem item = new WidgetSnapshot.TaskItem(
                    tid, title, subjName, subjColor, mode, fromTime, toTime,
                    durSec, done, exStats, exTime, todayKey, isNext
            );
            todayTasks.add(item);
            if (isNext) nextTask = item;
            if (!exStats) {
                statVisibleTotal++;
                if (done) statVisibleDone++;
            }
        }

        int remainingTasks = Math.max(0, statVisibleTotal - statVisibleDone);
        int taskCompletionPct = statVisibleTotal > 0
                ? Math.min(100, Math.round(statVisibleDone * 100f / statVisibleTotal))
                : 0;

        // Official exams only (NEVER count AI practice exams!)
        int officialExamCount = 0;
        JSONArray examsArr = root.optJSONArray("exams");
        if (examsArr != null) {
            for (int i = 0; i < examsArr.length(); i++) {
                JSONObject ex = examsArr.optJSONObject(i);
                if (ex == null) continue;
                if (ex.optBoolean("excludeFromOfficialStats", false)) continue;
                if ("ai_practice".equals(ex.optString("sourceType", ""))) continue;
                officialExamCount++;
            }
        }

        // Konkur countdown (exact Gregorian calendar days using LocalDate)
        String rawExamDate = settings != null ? settings.optString("examDate", "") : "";
        String normExamDate = WidgetFormatters.normalizeDateKey(rawExamDate);
        WidgetSnapshot.CountdownState countdownState = WidgetSnapshot.CountdownState.UNSET;
        String examJalaliLabel = "";
        int daysUntilExam = 0;
        if (!normExamDate.isEmpty()) {
            Integer diff = WidgetFormatters.calendarDaysBetween(todayKey, normExamDate);
            LocalDate examLd = WidgetFormatters.parseLocalDate(normExamDate);
            if (diff != null && examLd != null) {
                daysUntilExam = diff;
                examJalaliLabel = WidgetFormatters.formatJalaliFull(examLd);
                if (diff > 0) countdownState = WidgetSnapshot.CountdownState.UPCOMING;
                else if (diff == 0) countdownState = WidgetSnapshot.CountdownState.TODAY;
                else countdownState = WidgetSnapshot.CountdownState.PAST;
            }
        }

        // Optional local daily AI suggestion (strictly passive read, never triggers network calls!)
        String aiSuggestion = "";
        if (meta != null) {
            String tip = meta.optString("dailyAiSuggestion", "").trim();
            if (!tip.isEmpty() && tip.length() <= 160) {
                aiSuggestion = tip;
            }
        }

        return new WidgetSnapshot(
                appName, themeId, todayKey, todayJalali,
                nowMs, fromFallbackCache,
                timerState, activeSessionId, activeStudyDateKey,
                activeTaskId, activeTaskTitle, activeSubjectName,
                activeElapsedSec, activeSegmentStartMs, activePomEndMs, activeIsPom,
                todayStudySec, dailyGoalSec, dailyGoalPct, weekStudySec,
                streak, statVisibleTotal, statVisibleDone, remainingTasks,
                taskCompletionPct, officialExamCount,
                countdownState, normExamDate, examJalaliLabel, daysUntilExam,
                todayTasks, nextTask, weekCalendar, subjects,
                aiOfflineReady, aiSuggestion, profileIsPrivate
        );
    }

    static List<JSONObject> deduplicateSessions(JSONArray rawSessions) {
        if (rawSessions == null || rawSessions.length() == 0) return Collections.emptyList();
        Map<String, JSONObject> byKey = new LinkedHashMap<>();
        for (int i = 0; i < rawSessions.length(); i++) {
            JSONObject s = rawSessions.optJSONObject(i);
            if (s == null) continue;
            String fsid = s.optString("focusSessionId", "").trim();
            String id = s.optString("id", "").trim();
            String key = !fsid.isEmpty() ? ("fs:" + fsid) : (!id.isEmpty() ? ("id:" + id) : ("idx:" + i));
            JSONObject prev = byKey.get(key);
            if (prev == null) {
                byKey.put(key, s);
            } else {
                long prevUpd = prev.optLong("updatedAt", 0L);
                long curUpd = s.optLong("updatedAt", 0L);
                if (curUpd >= prevUpd) {
                    byKey.put(key, s);
                }
            }
        }
        return new ArrayList<>(byKey.values());
    }

    static String resolveSessionStudyDateKey(JSONObject session, ZoneId zone) {
        if (session == null) return "";
        String explicit = WidgetFormatters.normalizeDateKey(session.optString("studyDateKey", ""));
        if (!explicit.isEmpty()) return explicit;
        long anchorMs = session.optLong("originStartedAt", 0L);
        if (anchorMs <= 0L) {
            JSONArray segs = session.optJSONArray("segments");
            if (segs != null && segs.length() > 0) {
                JSONObject first = segs.optJSONObject(0);
                if (first != null) anchorMs = first.optLong("startTs", 0L);
            }
        }
        if (anchorMs <= 0L) {
            anchorMs = session.optLong("startTs", 0L);
        }
        return anchorMs > 0L ? WidgetFormatters.currentDateKey(anchorMs, zone) : "";
    }

    static String resolveFocusStudyDateKey(JSONObject focus, ZoneId zone) {
        if (focus == null) return "";
        String explicit = WidgetFormatters.normalizeDateKey(focus.optString("studyDateKey", ""));
        if (!explicit.isEmpty()) return explicit;
        long originMs = focus.optLong("originStartedAt", 0L);
        if (originMs <= 0L) {
            originMs = focus.optLong("startedAt", 0L);
        }
        return originMs > 0L ? WidgetFormatters.currentDateKey(originMs, zone) : "";
    }

    static long computeFocusElapsedSec(JSONObject focus, long nowMs) {
        if (focus == null || !"work".equals(focus.optString("phase", ""))) return 0L;
        boolean isPaused = focus.optBoolean("isPaused", false);
        JSONArray segs = focus.optJSONArray("segments");
        double totalMs = 0.0;
        if (segs != null && segs.length() > 0) {
            for (int i = 0; i < segs.length(); i++) {
                JSONObject seg = segs.optJSONObject(i);
                if (seg == null) continue;
                long st = seg.optLong("startTs", 0L);
                if (st <= 0L) continue;
                long en = seg.optLong("endTs", 0L);
                if (en > st) {
                    totalMs += (en - st);
                } else if (!isPaused && en <= 0L) {
                    totalMs += Math.max(0L, nowMs - st);
                }
            }
        } else {
            double paused = Math.max(0.0, focus.optDouble("pausedElapsedSec", 0.0));
            long startedAt = focus.optLong("startedAt", 0L);
            totalMs = paused * 1000.0;
            if (!isPaused && startedAt > 0L) {
                totalMs += Math.max(0L, nowMs - startedAt);
            }
        }
        return Math.min(TIMER_MAX_SESSION_SEC, Math.max(0L, Math.round(totalMs / 1000.0)));
    }

    private static long resolveCurrentRunningSegmentStartMs(JSONObject focus, long nowMs) {
        if (focus == null || focus.optBoolean("isPaused", false)) return 0L;
        JSONArray segs = focus.optJSONArray("segments");
        if (segs != null) {
            for (int i = segs.length() - 1; i >= 0; i--) {
                JSONObject seg = segs.optJSONObject(i);
                if (seg != null && seg.optLong("startTs", 0L) > 0L && seg.optLong("endTs", 0L) <= 0L) {
                    return seg.optLong("startTs", 0L);
                }
            }
        }
        long startedAt = focus.optLong("startedAt", 0L);
        return startedAt > 0L ? startedAt : nowMs;
    }

    static Map<String, Long> computeDayScopedAdjustments(JSONArray adjs) {
        Map<String, Long> out = new HashMap<>();
        if (adjs == null) return out;
        Set<String> seenIds = new HashSet<>();
        for (int i = 0; i < adjs.length(); i++) {
            JSONObject a = adjs.optJSONObject(i);
            if (a == null) continue;
            String id = a.optString("id", "").trim();
            if (!id.isEmpty() && !seenIds.add(id)) continue;
            String dk = WidgetFormatters.normalizeDateKey(a.optString("dateKey", ""));
            String scope = a.optString("scope", "").trim();
            boolean isDay = "day".equals(scope) || (scope.isEmpty() && !dk.isEmpty());
            if (!isDay || dk.isEmpty()) continue;
            double secD = a.optDouble("deductedSec", 0.0);
            if (!Double.isFinite(secD) || secD <= 0.0 || secD > 86400.0) continue;
            long sec = Math.round(secD);
            out.put(dk, out.getOrDefault(dk, 0L) + sec);
        }
        return out;
    }

    private static int calculateStreak(
            LocalDate todayDate, long dailyGoalSec,
            Map<String, Long> rawSecByDay, Map<String, Long> dayAdjustments
    ) {
        LocalDate cur = todayDate;
        long curSec = Math.max(0L, rawSecByDay.getOrDefault(cur.toString(), 0L)
                - dayAdjustments.getOrDefault(cur.toString(), 0L));
        if (curSec < dailyGoalSec) {
            cur = cur.minusDays(1);
        }
        int streak = 0;
        while (streak < 999) {
            String k = cur.toString();
            long s = Math.max(0L, rawSecByDay.getOrDefault(k, 0L) - dayAdjustments.getOrDefault(k, 0L));
            if (s < dailyGoalSec) break;
            streak++;
            cur = cur.minusDays(1);
        }
        return streak;
    }

    private static boolean isTaskTimeExcluded(JSONObject t) {
        return t != null && (t.optBoolean("excludeFromStats", false) || t.optBoolean("excludeFromStudyTime", false));
    }

    private static boolean isSessionExcluded(JSONObject s, Map<String, JSONObject> taskById) {
        if (s == null) return false;
        if (s.optBoolean("excludeFromStudyTime", false) || s.optBoolean("excludeFromStats", false)) return true;
        String tid = normalizeId(s.opt("taskId"));
        if (!tid.isEmpty()) {
            JSONObject t = taskById.get(tid);
            if (t != null && isTaskTimeExcluded(t)) return true;
        }
        return false;
    }

    private static String normalizeId(Object raw) {
        if (raw == null || JSONObject.NULL.equals(raw)) return "";
        String s = String.valueOf(raw).trim();
        if (s.isEmpty() || "0".equals(s) || "null".equalsIgnoreCase(s)) return "";
        return s;
    }

    private static String sanitizeHexColor(String raw) {
        if (raw != null && raw.trim().matches("^#[0-9a-fA-F]{6}$")) return raw.trim();
        return "#38bdf8";
    }

    private static String nonEmpty(String value, String fallback) {
        if (value == null || value.trim().isEmpty()) return fallback;
        return value.trim();
    }

    private static boolean isUsableJsonObject(String raw) {
        if (raw == null) return false;
        String t = raw.trim();
        return t.startsWith("{") && t.endsWith("}") && t.length() > 2;
    }

    private static void cacheLastValidDbJson(Context context, String json) {
        if (json == null || json.length() > 512 * 1024) return;
        try {
            context.getSharedPreferences(PREFS_CACHE, Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_LAST_VALID_DB_JSON, json)
                    .apply();
        } catch (Exception ignored) {
        }
    }

    private static boolean checkOfflineAiReadySafely(Context context) {
        try {
            return new OfflineModelManager(context).isReady();
        } catch (Exception ignored) {
            return false;
        }
    }

    private static String safeAppName(Context context) {
        try {
            return context.getString(R.string.app_name);
        } catch (Exception e) {
            return "PAG Smart Sheet";
        }
    }

    private static WidgetSnapshot buildMinimalEmptyOrLegacySnapshot(
            String fallbackAppName, String legacyJson, long nowMs, ZoneId zone, boolean aiOfflineReady
    ) {
        LocalDate todayDate = Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate();
        String todayKey = todayDate.toString();
        String appName = fallbackAppName;
        int pct = 0;
        if (isUsableJsonObject(legacyJson)) {
            try {
                JSONObject o = new JSONObject(legacyJson);
                appName = nonEmpty(o.optString("n", ""), fallbackAppName);
                pct = Math.max(0, Math.min(100, o.optInt("p", 0)));
            } catch (Exception ignored) {
            }
        }
        LocalDate weekStart = WidgetFormatters.weekStartSaturday(todayDate);
        List<WidgetSnapshot.DayActivity> cal = new ArrayList<>(7);
        for (int i = 0; i < 7; i++) {
            LocalDate d = weekStart.plusDays(i);
            String dk = d.toString();
            cal.add(new WidgetSnapshot.DayActivity(dk, WidgetFormatters.shortWeekdayLabelSatIndex(i), 0L, dk.equals(todayKey), false, false));
        }
        return new WidgetSnapshot(
                appName, "midnight", todayKey, WidgetFormatters.formatJalaliShort(todayDate),
                nowMs, !isUsableJsonObject(legacyJson),
                WidgetSnapshot.TimerState.IDLE, "", "", "", "", "", 0L, 0L, 0L, false,
                0L, 4L * 3600L, 0, 0L, 0, 0, 0, 0, pct, 0,
                WidgetSnapshot.CountdownState.UNSET, "", "", 0,
                Collections.emptyList(), null, cal, Collections.emptyList(),
                aiOfflineReady, "", false
        );
    }

    /** Public helper for saving legacy widget_json payload from AndroidBridge.widget(). */
    public static void saveLegacyWidgetPayload(Context context, String jsonPayload) {
        if (context == null || jsonPayload == null || jsonPayload.length() > 16384) return;
        context.getSharedPreferences(PREFS_CACHE, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_LEGACY_WIDGET_JSON, jsonPayload)
                .apply();
    }

    public static String getLegacyWidgetPayload(Context context) {
        if (context == null) return "";
        return context.getSharedPreferences(PREFS_CACHE, Context.MODE_PRIVATE)
                .getString(KEY_LEGACY_WIDGET_JSON, "");
    }
}
