package com.smarttestsheet.app.widget;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Immutable read-only snapshot of PAG Smart Sheet state for home screen widgets.
 * Contains zero API keys, secrets, or private profile identifiers.
 */
public final class WidgetSnapshot {

    public enum TimerState {
        IDLE, RUNNING, PAUSED, BREAK
    }

    public enum CountdownState {
        UNSET, UPCOMING, TODAY, PAST
    }

    public static final class SubjectItem {
        public final String id;
        public final String name;
        public final String colorHex;

        public SubjectItem(String id, String name, String colorHex) {
            this.id = id;
            this.name = name;
            this.colorHex = colorHex;
        }
    }

    public static final class TaskItem {
        public final String id;
        public final String title;
        public final String subjectName;
        public final String subjectColorHex;
        public final String mode; // "time" | "live"
        public final String fromTime;
        public final String toTime;
        public final long durationSec;
        public final boolean done;
        public final boolean excludeFromStats;
        public final boolean excludeFromStudyTime;
        public final String dateKey;
        public final boolean isNextUpcoming;

        public TaskItem(
                String id, String title, String subjectName, String subjectColorHex,
                String mode, String fromTime, String toTime, long durationSec,
                boolean done, boolean excludeFromStats, boolean excludeFromStudyTime,
                String dateKey, boolean isNextUpcoming
        ) {
            this.id = id;
            this.title = title;
            this.subjectName = subjectName;
            this.subjectColorHex = subjectColorHex;
            this.mode = mode;
            this.fromTime = fromTime;
            this.toTime = toTime;
            this.durationSec = durationSec;
            this.done = done;
            this.excludeFromStats = excludeFromStats;
            this.excludeFromStudyTime = excludeFromStudyTime;
            this.dateKey = dateKey;
            this.isNextUpcoming = isNextUpcoming;
        }
    }

    public static final class DayActivity {
        public final String dateKey;
        public final String shortLabel;
        public final long studySec;
        public final boolean isToday;
        public final boolean isActive;
        public final boolean goalMet;

        public DayActivity(String dateKey, String shortLabel, long studySec, boolean isToday, boolean isActive, boolean goalMet) {
            this.dateKey = dateKey;
            this.shortLabel = shortLabel;
            this.studySec = studySec;
            this.isToday = isToday;
            this.isActive = isActive;
            this.goalMet = goalMet;
        }
    }

    public final String appName;
    public final String themeId;
    public final String todayDateKey;
    public final String todayJalaliLabel;
    public final long snapshotTsMs;
    public final boolean fromFallbackCache;

    // Timer state
    public final TimerState timerState;
    public final String activeSessionId;
    public final String activeStudyDateKey;
    public final String activeTaskId;
    public final String activeTaskTitle;
    public final String activeSubjectName;
    public final long activeElapsedSec;
    public final long activeSegmentStartMs;
    public final long activePomEndMs;
    public final boolean activeIsPom;

    // Official study statistics
    public final long todayStudySec;
    public final long dailyGoalSec;
    public final int dailyGoalPct;
    public final long weekStudySec;
    public final int streakDays;
    public final int totalTodayTasks;
    public final int doneTodayTasks;
    public final int remainingTodayTasks;
    public final int taskCompletionPct;
    public final int officialExamCount;

    // Konkur countdown
    public final CountdownState countdownState;
    public final String examDateKey;
    public final String examJalaliLabel;
    public final int daysUntilExam; // meaningful when UPCOMING/TODAY/PAST

    // Schedule & calendar
    public final List<TaskItem> todayTasks;
    public final TaskItem nextTask;
    public final List<DayActivity> weekCalendar;
    public final List<SubjectItem> subjects;

    // AI readiness (no secrets, no auto network calls)
    public final boolean aiOfflineReady;
    public final String aiSuggestion;
    public final boolean profileIsPrivate;

    public WidgetSnapshot(
            String appName, String themeId, String todayDateKey, String todayJalaliLabel,
            long snapshotTsMs, boolean fromFallbackCache,
            TimerState timerState, String activeSessionId, String activeStudyDateKey,
            String activeTaskId, String activeTaskTitle, String activeSubjectName,
            long activeElapsedSec, long activeSegmentStartMs, long activePomEndMs, boolean activeIsPom,
            long todayStudySec, long dailyGoalSec, int dailyGoalPct, long weekStudySec,
            int streakDays, int totalTodayTasks, int doneTodayTasks, int remainingTodayTasks,
            int taskCompletionPct, int officialExamCount,
            CountdownState countdownState, String examDateKey, String examJalaliLabel, int daysUntilExam,
            List<TaskItem> todayTasks, TaskItem nextTask, List<DayActivity> weekCalendar,
            List<SubjectItem> subjects,
            boolean aiOfflineReady, String aiSuggestion, boolean profileIsPrivate
    ) {
        this.appName = appName;
        this.themeId = themeId;
        this.todayDateKey = todayDateKey;
        this.todayJalaliLabel = todayJalaliLabel;
        this.snapshotTsMs = snapshotTsMs;
        this.fromFallbackCache = fromFallbackCache;
        this.timerState = timerState;
        this.activeSessionId = activeSessionId;
        this.activeStudyDateKey = activeStudyDateKey;
        this.activeTaskId = activeTaskId;
        this.activeTaskTitle = activeTaskTitle;
        this.activeSubjectName = activeSubjectName;
        this.activeElapsedSec = activeElapsedSec;
        this.activeSegmentStartMs = activeSegmentStartMs;
        this.activePomEndMs = activePomEndMs;
        this.activeIsPom = activeIsPom;
        this.todayStudySec = todayStudySec;
        this.dailyGoalSec = dailyGoalSec;
        this.dailyGoalPct = dailyGoalPct;
        this.weekStudySec = weekStudySec;
        this.streakDays = streakDays;
        this.totalTodayTasks = totalTodayTasks;
        this.doneTodayTasks = doneTodayTasks;
        this.remainingTodayTasks = remainingTodayTasks;
        this.taskCompletionPct = taskCompletionPct;
        this.officialExamCount = officialExamCount;
        this.countdownState = countdownState;
        this.examDateKey = examDateKey;
        this.examJalaliLabel = examJalaliLabel;
        this.daysUntilExam = daysUntilExam;
        this.todayTasks = Collections.unmodifiableList(todayTasks != null ? new ArrayList<>(todayTasks) : Collections.emptyList());
        this.nextTask = nextTask;
        this.weekCalendar = Collections.unmodifiableList(weekCalendar != null ? new ArrayList<>(weekCalendar) : Collections.emptyList());
        this.subjects = Collections.unmodifiableList(subjects != null ? new ArrayList<>(subjects) : Collections.emptyList());
        this.aiOfflineReady = aiOfflineReady;
        this.aiSuggestion = aiSuggestion != null ? aiSuggestion : "";
        this.profileIsPrivate = profileIsPrivate;
    }
}
