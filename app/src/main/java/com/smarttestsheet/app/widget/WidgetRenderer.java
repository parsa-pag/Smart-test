package com.smarttestsheet.app.widget;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.widget.RemoteViews;

import com.smarttestsheet.app.R;

/**
 * Renders native RemoteViews for Timer, Countdown, Stats, Streak, and legacy Summary widgets
 * with responsive size adaptation (2x1, 2x2, 4x2, 4x4), all 41 themes, RTL Persian typography,
 * and lock-screen privacy enforcement.
 */
public final class WidgetRenderer {

    public enum SizeBucket {
        COMPACT_2X1,
        SMALL_2X2,
        MEDIUM_4X2,
        LARGE_4X4
    }

    private WidgetRenderer() {}

    public static SizeBucket resolveSizeBucket(Bundle options, SizeBucket fallback) {
        if (options == null) return fallback;
        int minW = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0);
        int minH = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 0);
        if (minW <= 0 && minH <= 0) return fallback;
        if (minH >= 210 && minW >= 200) return SizeBucket.LARGE_4X4;
        if (minW >= 200) return SizeBucket.MEDIUM_4X2;
        if (minH <= 85) return SizeBucket.COMPACT_2X1;
        return SizeBucket.SMALL_2X2;
    }

    public static boolean isLockScreenHost(Bundle options) {
        if (options == null) return false;
        int category = options.getInt(AppWidgetManager.OPTION_APPWIDGET_HOST_CATEGORY,
                AppWidgetProviderInfo.WIDGET_CATEGORY_HOME_SCREEN);
        return category == AppWidgetProviderInfo.WIDGET_CATEGORY_KEYGUARD;
    }

    static void applyCardBackground(RemoteViews rv, WidgetThemePalette.ResolvedPalette p, SizeBucket size) {
        int w;
        int h;
        float r;
        switch (size) {
            case COMPACT_2X1:
                w = 240; h = 96; r = 24f; break;
            case SMALL_2X2:
                w = 220; h = 220; r = 28f; break;
            case LARGE_4X4:
                w = 420; h = 320; r = 30f; break;
            case MEDIUM_4X2:
            default:
                w = 420; h = 190; r = 28f; break;
        }
        Bitmap bg = WidgetThemePalette.createCardBackground(p, w, h, r);
        rv.setImageViewBitmap(R.id.wBgImage, bg);
    }

    static void applyProgressTint(RemoteViews rv, int progressBarId, int color) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            rv.setColorStateList(progressBarId, "setProgressTintList", ColorStateList.valueOf(color));
        }
    }

    static int reqCode(int appWidgetId, int slot) {
        return 10000 + (Math.abs(appWidgetId) % 2000) * 20 + slot;
    }

    static String resolveSubjectLabel(WidgetSnapshot snap, WidgetConfigStore.WidgetConfig cfg) {
        if (snap.timerState == WidgetSnapshot.TimerState.RUNNING || snap.timerState == WidgetSnapshot.TimerState.PAUSED) {
            if (!snap.activeSubjectName.isEmpty() && !snap.activeTaskTitle.isEmpty()) {
                return snap.activeSubjectName + " • " + snap.activeTaskTitle;
            }
            if (!snap.activeTaskTitle.isEmpty()) return snap.activeTaskTitle;
            return "در حال مطالعه";
        }
        if (snap.timerState == WidgetSnapshot.TimerState.BREAK) {
            return "استراحت کوتاه";
        }
        if (!cfg.defaultSubjectId.isEmpty()) {
            for (WidgetSnapshot.SubjectItem s : snap.subjects) {
                if (cfg.defaultSubjectId.equals(s.id)) return s.name;
            }
        }
        if (snap.nextTask != null) {
            return snap.nextTask.subjectName.isEmpty()
                    ? snap.nextTask.title
                    : snap.nextTask.subjectName + " • " + snap.nextTask.title;
        }
        return "مطالعه آزاد";
    }

    static void bindTimerChronoOrText(
            RemoteViews rv, int textId, int chronoId,
            WidgetSnapshot snap, long nowMs, int color
    ) {
        if (snap.timerState == WidgetSnapshot.TimerState.RUNNING) {
            long baseMs = SystemClock.elapsedRealtime() - Math.max(0L, snap.activeElapsedSec) * 1000L;
            rv.setViewVisibility(textId, View.GONE);
            rv.setViewVisibility(chronoId, View.VISIBLE);
            rv.setChronometer(chronoId, baseMs, null, true);
            rv.setTextColor(chronoId, color);
        } else if (snap.timerState == WidgetSnapshot.TimerState.BREAK && snap.activePomEndMs > nowMs) {
            long baseMs = SystemClock.elapsedRealtime() + (snap.activePomEndMs - nowMs);
            rv.setViewVisibility(textId, View.GONE);
            rv.setViewVisibility(chronoId, View.VISIBLE);
            rv.setChronometer(chronoId, baseMs, null, true);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                rv.setChronometerCountDown(chronoId, true);
            }
            rv.setTextColor(chronoId, color);
        } else {
            rv.setViewVisibility(chronoId, View.GONE);
            rv.setViewVisibility(textId, View.VISIBLE);
            rv.setTextViewText(textId, WidgetFormatters.formatHMS(snap.activeElapsedSec));
            rv.setTextColor(textId, color);
        }
    }

    public static RemoteViews renderTimer(
            Context context, int appWidgetId, Bundle options,
            WidgetSnapshot snap, WidgetConfigStore.WidgetConfig cfg
    ) {
        SizeBucket size = resolveSizeBucket(options, SizeBucket.MEDIUM_4X2);
        if (size == SizeBucket.LARGE_4X4) size = SizeBucket.MEDIUM_4X2;
        WidgetThemePalette.ResolvedPalette p = WidgetThemePalette.resolve(snap.themeId, cfg.appearanceMode, cfg.transparencyPct);
        boolean masked = isLockScreenHost(options) && !cfg.showOnLockScreen;

        int layoutId = size == SizeBucket.COMPACT_2X1
                ? R.layout.widget_timer_2x1
                : (size == SizeBucket.SMALL_2X2 ? R.layout.widget_timer_2x2 : R.layout.widget_timer_4x2);
        RemoteViews rv = new RemoteViews(context.getPackageName(), layoutId);
        applyCardBackground(rv, p, size);

        String stateLabel;
        int stateColor;
        String primaryAction;
        String primaryText;
        int primaryIcon;
        boolean showStop;

        switch (snap.timerState) {
            case RUNNING:
                stateLabel = "در حال مطالعه";
                stateColor = p.success;
                primaryAction = WidgetActionReceiver.ACTION_TIMER_PAUSE;
                primaryText = "⏸ مکث";
                primaryIcon = R.drawable.ic_w_pause;
                showStop = true;
                break;
            case PAUSED:
                stateLabel = "متوقف شده";
                stateColor = p.warning;
                primaryAction = WidgetActionReceiver.ACTION_TIMER_RESUME;
                primaryText = "▶ ادامه";
                primaryIcon = R.drawable.ic_w_play;
                showStop = true;
                break;
            case BREAK:
                stateLabel = "استراحت کوتاه";
                stateColor = p.accent;
                primaryAction = WidgetActionReceiver.ACTION_TIMER_STOP;
                primaryText = "پایان استراحت";
                primaryIcon = R.drawable.ic_w_stop;
                showStop = false;
                break;
            case IDLE:
            default:
                stateLabel = "آماده مطالعه";
                stateColor = p.accent;
                primaryAction = WidgetActionReceiver.ACTION_TIMER_START;
                primaryText = "▶ شروع";
                primaryIcon = R.drawable.ic_w_play;
                showStop = false;
                break;
        }

        rv.setTextViewText(R.id.wTimerState, stateLabel);
        rv.setTextColor(R.id.wTimerState, stateColor);
        bindTimerChronoOrText(rv, R.id.wTimerElapsedText, R.id.wTimerChrono, snap, snap.snapshotTsMs, p.textPrimary);

        PendingIntent primaryPi = WidgetDeepLink.createActionPendingIntent(
                context, reqCode(appWidgetId, 1), primaryAction, appWidgetId,
                snap.activeSessionId, cfg.defaultTaskId, cfg.defaultSubjectId
        );
        rv.setOnClickPendingIntent(R.id.wBtnPrimary, primaryPi);

        if (size == SizeBucket.COMPACT_2X1) {
            rv.setImageViewResource(R.id.wBtnPrimary, primaryIcon);
            rv.setInt(R.id.wBtnPrimary, "setColorFilter", p.accent);
        } else {
            rv.setImageViewResource(R.id.wHeaderIcon, R.drawable.ic_w_timer);
            rv.setInt(R.id.wHeaderIcon, "setColorFilter", stateColor);
            rv.setTextViewText(R.id.wTimerTaskTitle, WidgetFormatters.truncate(resolveSubjectLabel(snap, cfg), 38));
            rv.setTextColor(R.id.wTimerTaskTitle, p.textSecondary);
            rv.setTextViewText(R.id.wBtnPrimary, primaryText);
            rv.setTextColor(R.id.wBtnPrimary, p.textPrimary);

            String todayTxt = masked
                    ? "آمار در صفحه قفل پنهان است"
                    : ("مجموع امروز: " + WidgetFormatters.formatDurationCompact(snap.todayStudySec));
            rv.setTextViewText(R.id.wTimerTodayTotal, todayTxt);
            rv.setTextColor(R.id.wTimerTodayTotal, p.textMuted);

            if (size == SizeBucket.MEDIUM_4X2) {
                String dateBadge = snap.timerState != WidgetSnapshot.TimerState.IDLE && !snap.activeStudyDateKey.isEmpty()
                        && !snap.activeStudyDateKey.equals(snap.todayDateKey)
                        ? ("شروع: " + WidgetFormatters.toPersianDigits(snap.activeStudyDateKey))
                        : snap.todayJalaliLabel;
                rv.setTextViewText(R.id.wTimerDateBadge, dateBadge);
                rv.setTextColor(R.id.wTimerDateBadge, p.textMuted);
            }

            rv.setViewVisibility(R.id.wBtnStop, showStop ? View.VISIBLE : View.GONE);
            if (showStop) {
                rv.setInt(R.id.wBtnStop, "setColorFilter", p.danger);
                rv.setOnClickPendingIntent(R.id.wBtnStop, WidgetDeepLink.createActionPendingIntent(
                        context, reqCode(appWidgetId, 2), WidgetActionReceiver.ACTION_TIMER_STOP,
                        appWidgetId, snap.activeSessionId, "", ""
                ));
            }
        }

        rv.setOnClickPendingIntent(R.id.widgetRoot,
                WidgetDeepLink.createAppPendingIntent(context, reqCode(appWidgetId, 0), WidgetDeepLink.ROUTE_TODAY, ""));
        return rv;
    }

    public static RemoteViews renderCountdown(
            Context context, int appWidgetId, Bundle options,
            WidgetSnapshot snap, WidgetConfigStore.WidgetConfig cfg
    ) {
        SizeBucket size = resolveSizeBucket(options, SizeBucket.SMALL_2X2);
        if (size == SizeBucket.LARGE_4X4) size = SizeBucket.MEDIUM_4X2;
        WidgetThemePalette.ResolvedPalette p = WidgetThemePalette.resolve(snap.themeId, cfg.appearanceMode, cfg.transparencyPct);

        int layoutId = size == SizeBucket.COMPACT_2X1
                ? R.layout.widget_countdown_2x1
                : (size == SizeBucket.SMALL_2X2 ? R.layout.widget_countdown_2x2 : R.layout.widget_countdown_4x2);
        RemoteViews rv = new RemoteViews(context.getPackageName(), layoutId);
        applyCardBackground(rv, p, size);
        rv.setInt(R.id.wHeaderIcon, "setColorFilter", p.accent);

        String numText;
        String labelText;
        String dateText;
        int numColor = p.textPrimary;

        switch (snap.countdownState) {
            case UPCOMING:
                numText = WidgetFormatters.fa(snap.daysUntilExam);
                labelText = size == SizeBucket.COMPACT_2X1 ? "روز تا کنکور" : "روز باقی‌مانده تا کنکور";
                dateText = "تاریخ کنکور: " + snap.examJalaliLabel;
                break;
            case TODAY:
                numText = "۰";
                labelText = "امروز روز کنکور است!";
                dateText = snap.examJalaliLabel;
                numColor = p.success;
                break;
            case PAST:
                numText = "✓";
                labelText = "تاریخ کنکور گذشته است";
                dateText = snap.examJalaliLabel;
                numColor = p.warning;
                break;
            case UNSET:
            default:
                numText = "—";
                labelText = "تاریخ کنکور تنظیم نشده";
                dateText = "برای تنظیم ضربه بزنید";
                numColor = p.textMuted;
                break;
        }

        rv.setTextViewText(R.id.wCountNumber, numText);
        rv.setTextColor(R.id.wCountNumber, numColor);
        rv.setTextViewText(R.id.wCountLabel, labelText);
        rv.setTextColor(R.id.wCountLabel, p.textSecondary);

        if (size != SizeBucket.COMPACT_2X1) {
            rv.setTextViewText(R.id.wCountDate, dateText);
            rv.setTextColor(R.id.wCountDate, p.textMuted);
        }
        if (size == SizeBucket.MEDIUM_4X2) {
            rv.setTextViewText(R.id.wCountUnit, snap.countdownState == WidgetSnapshot.CountdownState.UPCOMING ? "روز مانده" : "کنکور");
            rv.setTextColor(R.id.wCountUnit, p.accent);
            boolean masked = isLockScreenHost(options) && !cfg.showOnLockScreen;
            rv.setTextViewText(R.id.wCountStudyHint,
                    masked ? "آمار در صفحه قفل پنهان است" : ("مطالعه امروز: " + WidgetFormatters.formatDurationCompact(snap.todayStudySec)));
            rv.setTextColor(R.id.wCountStudyHint, p.textMuted);
        }

        rv.setOnClickPendingIntent(R.id.widgetRoot,
                WidgetDeepLink.createAppPendingIntent(context, reqCode(appWidgetId, 0), WidgetDeepLink.ROUTE_SETTINGS_EXAM, ""));
        return rv;
    }

    public static RemoteViews renderStats(
            Context context, int appWidgetId, Bundle options,
            WidgetSnapshot snap, WidgetConfigStore.WidgetConfig cfg
    ) {
        SizeBucket size = resolveSizeBucket(options, SizeBucket.MEDIUM_4X2);
        if (size == SizeBucket.LARGE_4X4) size = SizeBucket.MEDIUM_4X2;
        WidgetThemePalette.ResolvedPalette p = WidgetThemePalette.resolve(snap.themeId, cfg.appearanceMode, cfg.transparencyPct);
        boolean masked = isLockScreenHost(options) && !cfg.showOnLockScreen;

        int layoutId = size == SizeBucket.COMPACT_2X1
                ? R.layout.widget_stats_2x1
                : (size == SizeBucket.SMALL_2X2 ? R.layout.widget_stats_2x2 : R.layout.widget_stats_4x2);
        RemoteViews rv = new RemoteViews(context.getPackageName(), layoutId);
        applyCardBackground(rv, p, size);

        int pct = masked ? 0 : snap.dailyGoalPct;
        rv.setProgressBar(R.id.wStatsProgressBar, 100, pct, false);
        applyProgressTint(rv, R.id.wStatsProgressBar, p.accent);
        rv.setTextViewText(R.id.wStatsGoalPct, masked ? "—" : WidgetFormatters.formatPercent(pct));
        rv.setTextColor(R.id.wStatsGoalPct, p.accent);

        if (size == SizeBucket.COMPACT_2X1) {
            rv.setTextViewText(R.id.wStatsToday, masked ? "🔒 پنهان" : WidgetFormatters.formatDurationCompact(snap.todayStudySec));
            rv.setTextColor(R.id.wStatsToday, p.textPrimary);
        } else if (size == SizeBucket.SMALL_2X2) {
            rv.setInt(R.id.wHeaderIcon, "setColorFilter", p.accent);
            rv.setTextColor(R.id.wHeaderTitle, p.textSecondary);
            rv.setTextViewText(R.id.wStatsToday, masked ? "🔒 پنهان" : WidgetFormatters.formatDurationCompact(snap.todayStudySec));
            rv.setTextColor(R.id.wStatsToday, p.textPrimary);
            rv.setTextViewText(R.id.wStatsWeek, masked ? "هفته: —" : ("این هفته: " + WidgetFormatters.formatDurationCompact(snap.weekStudySec)));
            rv.setTextColor(R.id.wStatsWeek, p.textSecondary);
            rv.setTextViewText(R.id.wStatsStreakRem, masked
                    ? "آمار در صفحه قفل پنهان است"
                    : ("استمرار: " + WidgetFormatters.fa(snap.streakDays) + " روز • باقیمانده: " + WidgetFormatters.fa(snap.remainingTodayTasks)));
            rv.setTextColor(R.id.wStatsStreakRem, p.textMuted);
        } else {
            rv.setInt(R.id.wHeaderIcon, "setColorFilter", p.accent);
            rv.setTextColor(R.id.wHeaderTitle, p.textPrimary);
            rv.setTextViewText(R.id.wStatsTargetLabel,
                    cfg.showTarget && !masked
                            ? ("هدف روزانه: " + WidgetFormatters.formatDurationCompact(snap.dailyGoalSec))
                            : (snap.officialExamCount > 0 && !masked ? ("آزمون رسمی: " + WidgetFormatters.fa(snap.officialExamCount)) : snap.todayJalaliLabel));
            rv.setTextColor(R.id.wStatsTargetLabel, p.textMuted);

            rv.setTextViewText(R.id.wStatsToday, masked ? "—" : WidgetFormatters.formatHoursMinutes(snap.todayStudySec));
            rv.setTextViewText(R.id.wStatsWeek, masked ? "—" : WidgetFormatters.formatHoursMinutes(snap.weekStudySec));
            rv.setTextViewText(R.id.wStatsStreak, masked ? "—" : WidgetFormatters.fa(snap.streakDays));
            rv.setTextViewText(R.id.wStatsRemaining, masked ? "—" : WidgetFormatters.fa(snap.remainingTodayTasks));

            rv.setTextColor(R.id.wStatsToday, p.textPrimary);
            rv.setTextColor(R.id.wStatsWeek, p.textPrimary);
            rv.setTextColor(R.id.wStatsStreak, p.warning);
            rv.setTextColor(R.id.wStatsRemaining, p.textPrimary);
            rv.setTextColor(R.id.wStatsTodayLbl, p.textMuted);
            rv.setTextColor(R.id.wStatsWeekLbl, p.textMuted);
            rv.setTextColor(R.id.wStatsStreakLbl, p.textMuted);
            rv.setTextColor(R.id.wStatsRemLbl, p.textMuted);
        }

        rv.setOnClickPendingIntent(R.id.widgetRoot,
                WidgetDeepLink.createAppPendingIntent(context, reqCode(appWidgetId, 0), WidgetDeepLink.ROUTE_STATS, ""));
        return rv;
    }

    public static RemoteViews renderStreak(
            Context context, int appWidgetId, Bundle options,
            WidgetSnapshot snap, WidgetConfigStore.WidgetConfig cfg
    ) {
        SizeBucket size = resolveSizeBucket(options, SizeBucket.MEDIUM_4X2);
        WidgetThemePalette.ResolvedPalette p = WidgetThemePalette.resolve(snap.themeId, cfg.appearanceMode, cfg.transparencyPct);
        boolean masked = isLockScreenHost(options) && !cfg.showOnLockScreen;
        boolean compact = (size == SizeBucket.COMPACT_2X1 || size == SizeBucket.SMALL_2X2);

        RemoteViews rv = new RemoteViews(context.getPackageName(),
                compact ? R.layout.widget_streak_2x2 : R.layout.widget_streak_4x2);
        applyCardBackground(rv, p, compact ? SizeBucket.SMALL_2X2 : SizeBucket.MEDIUM_4X2);
        rv.setInt(R.id.wHeaderIcon, "setColorFilter", p.warning);

        if (compact) {
            rv.setTextViewText(R.id.wStreakCount, masked ? "—" : WidgetFormatters.fa(snap.streakDays));
            rv.setTextColor(R.id.wStreakCount, p.textPrimary);
            rv.setTextColor(R.id.wStreakLabel, p.textSecondary);
            StringBuilder dots = new StringBuilder();
            for (WidgetSnapshot.DayActivity d : snap.weekCalendar) {
                if (masked) dots.append('○');
                else if (d.goalMet) dots.append('●');
                else if (d.isActive) dots.append('◐');
                else if (d.isToday) dots.append('◎');
                else dots.append('○');
            }
            rv.setTextViewText(R.id.wStreakMiniDots, dots.toString());
            rv.setTextColor(R.id.wStreakMiniDots, p.success);
        } else {
            rv.setTextViewText(R.id.wStreakCount,
                    masked ? "استمرار مطالعه" : (WidgetFormatters.fa(snap.streakDays) + " روز استمرار"));
            rv.setTextColor(R.id.wStreakCount, p.textPrimary);
            rv.setTextViewText(R.id.wStreakWeekSum,
                    masked ? "🔒 پنهان" : ("هفته: " + WidgetFormatters.formatDurationCompact(snap.weekStudySec)));
            rv.setTextColor(R.id.wStreakWeekSum, p.textSecondary);
            rv.setTextColor(R.id.wStreakLegend, p.textMuted);

            int[] badgeIds = {
                    R.id.wDayBadge0, R.id.wDayBadge1, R.id.wDayBadge2,
                    R.id.wDayBadge3, R.id.wDayBadge4, R.id.wDayBadge5, R.id.wDayBadge6
            };
            int[] markIds = {
                    R.id.wDayMark0, R.id.wDayMark1, R.id.wDayMark2,
                    R.id.wDayMark3, R.id.wDayMark4, R.id.wDayMark5, R.id.wDayMark6
            };
            for (int i = 0; i < 7 && i < snap.weekCalendar.size(); i++) {
                WidgetSnapshot.DayActivity d = snap.weekCalendar.get(i);
                rv.setTextViewText(badgeIds[i], d.shortLabel);
                int fill;
                int txtColor;
                String mark;
                int markColor;

                if (!masked && d.goalMet) {
                    fill = p.success;
                    txtColor = WidgetThemePalette.isColorLight(p.success) ? 0xFF090F24 : 0xFFFFFFFF;
                    mark = "●";
                    markColor = p.success;
                } else if (!masked && d.isActive) {
                    fill = WidgetThemePalette.withAlpha(p.accent, 140);
                    txtColor = p.textPrimary;
                    mark = "◐";
                    markColor = p.accent;
                } else if (d.isToday) {
                    fill = WidgetThemePalette.withAlpha(p.accent, 48);
                    txtColor = p.accent;
                    mark = "امروز";
                    markColor = p.accent;
                } else {
                    fill = p.surfaceCard;
                    txtColor = p.textMuted;
                    mark = "○";
                    markColor = p.textMuted;
                }
                rv.setTextColor(badgeIds[i], txtColor);
                rv.setInt(badgeIds[i], "setBackgroundColor", fill);
                rv.setTextViewText(markIds[i], mark);
                rv.setTextColor(markIds[i], markColor);
            }
        }

        rv.setOnClickPendingIntent(R.id.widgetRoot,
                WidgetDeepLink.createAppPendingIntent(context, reqCode(appWidgetId, 0), WidgetDeepLink.ROUTE_STREAK, ""));
        return rv;
    }

    public static RemoteViews renderLegacySummary(
            Context context, int appWidgetId, Bundle options,
            WidgetSnapshot snap, WidgetConfigStore.WidgetConfig cfg
    ) {
        WidgetThemePalette.ResolvedPalette p = WidgetThemePalette.resolve(snap.themeId, cfg.appearanceMode, cfg.transparencyPct);
        boolean masked = isLockScreenHost(options) && !cfg.showOnLockScreen;
        RemoteViews rv = new RemoteViews(context.getPackageName(), R.layout.widget_study_summary);
        applyCardBackground(rv, p, SizeBucket.MEDIUM_4X2);

        rv.setTextViewText(R.id.widgetAppTitle, snap.appName);
        rv.setTextColor(R.id.widgetAppTitle, p.textPrimary);
        rv.setTextViewText(R.id.widgetStudyHours, masked ? "—" : WidgetFormatters.formatHMS(snap.todayStudySec));
        rv.setTextColor(R.id.widgetStudyHours, p.success);
        rv.setProgressBar(R.id.widgetProgressBar, 100, masked ? 0 : snap.taskCompletionPct, false);
        applyProgressTint(rv, R.id.widgetProgressBar, p.accent);
        rv.setTextViewText(R.id.widgetPercentText, masked ? "—" : WidgetFormatters.formatPercent(snap.taskCompletionPct));
        rv.setTextColor(R.id.widgetPercentText, p.textPrimary);
        rv.setTextViewText(R.id.widgetTaskCountText, masked ? "خصوصی" : (WidgetFormatters.fa(snap.doneTodayTasks) + "/" + WidgetFormatters.fa(snap.totalTodayTasks) + " کار"));
        rv.setTextColor(R.id.widgetTaskCountText, p.textMuted);

        StringBuilder lines = new StringBuilder();
        if (!masked) {
            for (int i = 0; i < Math.min(4, snap.todayTasks.size()); i++) {
                WidgetSnapshot.TaskItem t = snap.todayTasks.get(i);
                if (lines.length() > 0) lines.append("\n");
                lines.append(t.done ? "✓ " : "○ ").append(t.title);
            }
        }
        if (lines.length() == 0) {
            lines.append(masked ? "آمار مطالعه در صفحه قفل پنهان است" : "برای مشاهده برنامه امروز ضربه بزنید");
        }
        rv.setTextViewText(R.id.widgetTasksList, lines.toString());
        rv.setTextColor(R.id.widgetTasksList, p.textSecondary);

        rv.setOnClickPendingIntent(R.id.widgetRoot,
                WidgetDeepLink.createAppPendingIntent(context, reqCode(appWidgetId, 0), WidgetDeepLink.ROUTE_TODAY, ""));
        return rv;
    }
}
